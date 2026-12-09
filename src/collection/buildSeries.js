import { gatewayUrl, documentPageUrl, parseDocumentRef } from './migrate.js';
import { chapterKey } from './detect.js';

export const CHAPTER_POLICIES = ['skip', 'replace', 'append', 'group'];

const TACHIYOMI_STATUS = { 0: 'unknown', 1: 'ongoing', 2: 'completed', 3: 'licensed', 4: 'publishing finished', 5: 'cancelled', 6: 'on hiatus' };

// Reads a Tachiyomi/Mihon local-source details.json into series fields. Fields
// Cubari has no slot for are kept under `facaccimo`, which Cubari ignores.
export function parseDetails(text) {
  let d;
  try {
    d = JSON.parse(text);
  } catch (e) {
    return null;
  }
  if (!d || typeof d !== 'object') return null;
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const extra = {};
  if (Array.isArray(d.genre) && d.genre.length) extra.genres = d.genre.filter((g) => typeof g === 'string');
  if (d.status !== undefined && TACHIYOMI_STATUS[d.status]) extra.status = TACHIYOMI_STATUS[d.status];
  return { title: str(d.title), author: str(d.author), artist: str(d.artist), description: str(d.description), extra };
}

/**
 * Builds (or extends) Cubari series JSON for one detected series. Only chapters
 * whose every page is confirmed uploaded are written, so published JSON never
 * references missing images. The existing JSON object is not mutated.
 *
 * @param plan        detected series (detect.js), with user corrections applied
 * @param opts.existing      existing series JSON or null
 * @param opts.policy        'skip' | 'replace' | 'append' | 'group' for chapters that already exist
 * @param opts.uploaded(objectPath) -> true when the object is stored and verified
 */
export function buildSeriesJson(plan, { existing = null, policy = 'skip', uploaded, gatewayBase, storagePrefix = 'manga/', details = null, defaultGroup = '', now = () => Date.now() }) {
  const json = existing ? JSON.parse(JSON.stringify(existing)) : { title: '', description: '', artist: '', author: '', cover: '', chapters: {} };
  json.chapters = json.chapters && typeof json.chapters === 'object' ? json.chapters : {};
  const report = { added: [], replaced: [], appended: [], grouped: [], skipped: [], incomplete: [] };
  const url = (p) => {
    const doc = parseDocumentRef(p);
    return doc ? documentPageUrl(gatewayBase, doc.id, doc.page) : gatewayUrl(gatewayBase, storagePrefix + p);
  };
  const stored = (p) => (parseDocumentRef(p) ? uploaded(p) : uploaded(storagePrefix + p));

  // Never overwrite filled-in metadata; only fill blanks.
  const fill = (field, value) => {
    if (value && !json[field]) json[field] = value;
  };
  fill('title', (details && details.title) || plan.title || plan.name);
  fill('author', details && details.author);
  fill('artist', details && details.artist);
  fill('description', details && details.description);
  if (plan.cover && uploaded(storagePrefix + plan.cover)) fill('cover', url(plan.cover));
  if (details && Object.keys(details.extra).length) json.facaccimo = { ...details.extra, ...(json.facaccimo || {}) };

  for (const ch of plan.chapters) {
    if (ch.include === false) continue;
    const key = chapterKey(ch);
    const label = `${key}${ch.group ? ` [${ch.group}]` : ''}`;
    if (!ch.pages.length || !ch.pages.every(stored)) {
      report.incomplete.push(label);
      continue;
    }
    const pages = ch.pages.map(url);
    let group = ch.group || defaultGroup;
    const current = json.chapters[key];
    if (!current || !current.groups || !Object.keys(current.groups).length) {
      json.chapters[key] = {
        ...(current || {}),
        title: (current && current.title) || ch.title || '',
        volume: (current && current.volume) || ch.volume || '',
        last_updated: (current && current.last_updated) || String(Math.floor(now() / 1000)),
        groups: { [group]: pages },
      };
      report.added.push(label);
      continue;
    }
    const groups = current.groups;
    const has = Object.prototype.hasOwnProperty.call(groups, group);
    if (!has) {
      groups[group] = pages;
      report.added.push(label);
    } else if (policy === 'replace') {
      groups[group] = pages;
      report.replaced.push(label);
    } else if (policy === 'append') {
      const seen = new Set(groups[group]);
      groups[group] = [...groups[group], ...pages.filter((p) => !seen.has(p))];
      report.appended.push(label);
    } else if (policy === 'group') {
      let name = ch.group || 'Cloud';
      for (let i = 2; Object.prototype.hasOwnProperty.call(groups, name); i++) name = `${ch.group || 'Cloud'} (${i})`;
      groups[name] = pages;
      group = name;
      report.grouped.push(`${key} [${name}]`);
    } else {
      report.skipped.push(label);
    }
    if (!current.title && ch.title) current.title = ch.title;
    if (!current.volume && ch.volume) current.volume = ch.volume;
  }
  return { json, report };
}

// Picks a repository file name for a new series without overwriting another one.
export function seriesFileName(title, taken) {
  const base = [...String(title)].map((c) => (c.charCodeAt(0) < 32 ? ' ' : c)).join('').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'series';
  let name = `${base}.json`;
  for (let i = 2; taken.has(name); i++) name = `${base} (${i}).json`;
  return name;
}

// Finds the existing series a detected folder belongs to: first by repository
// image paths that live under the folder, then by title.
export function matchExistingSeries(plan, existingList, referencedPaths) {
  const prefix = plan.storagePrefix;
  const byPath = existingList.filter((s) => [...(referencedPaths.get(s.name) || [])].some((p) => p.startsWith(prefix)));
  if (byPath.length === 1) return { match: byPath[0], how: 'image paths' };
  if (byPath.length > 1) return { match: null, ambiguous: byPath.map((s) => s.name), how: 'image paths' };
  const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const byTitle = existingList.filter((s) => norm(s.title) && (norm(s.title) === norm(plan.title) || norm(s.title) === norm(plan.name)));
  if (byTitle.length === 1) return { match: byTitle[0], how: 'title' };
  if (byTitle.length > 1) return { match: null, ambiguous: byTitle.map((s) => s.name), how: 'title' };
  return { match: null };
}
