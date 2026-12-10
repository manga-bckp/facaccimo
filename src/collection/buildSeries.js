import { rememberFolder } from './destination.js';
import { gatewayUrl, documentPageUrl, parseDocumentRef } from './migrate.js';
import { chapterKey } from './detect.js';

export const CHAPTER_POLICIES = ['skip', 'replace', 'append', 'group'];

// A page list with at least one real URL. Placeholders such as [""] (left by
// creating chapters before their images exist) hold nothing to preserve.
export const hasPages = (list) => Array.isArray(list) && list.some((u) => typeof u === 'string' && /^https?:\/\/\S/.test(u.trim()));
export const isPopulated = (chapter) => !!(chapter && chapter.groups && typeof chapter.groups === 'object' && Object.values(chapter.groups).some(hasPages));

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
  const report = { added: [], filled: [], replaced: [], appended: [], grouped: [], skipped: [], incomplete: [] };
  // One row per chapter: what was expected and what ended up in the JSON.
  const rows = [];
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
    const row = { series: plan.name, key, label, objects: ch.pages.map((p) => (parseDocumentRef(p) ? p : storagePrefix + p)), expected: ch.pages.length, stored: ch.pages.filter(stored).length, group: null, urls: [], state: '' };
    rows.push(row);
    if (!ch.pages.length || row.stored < ch.pages.length) {
      report.incomplete.push(label);
      row.state = 'incomplete';
      continue;
    }
    const pages = ch.pages.map(url);
    let group = ch.group || defaultGroup;
    row.urls = pages;
    row.group = group;
    const current = json.chapters[key];
    if (!isPopulated(current)) {
      // New, or only placeholders: fill it whatever the policy, keeping its other fields.
      json.chapters[key] = {
        ...(current || {}),
        title: (current && current.title) || ch.title || '',
        volume: (current && current.volume) || ch.volume || '',
        last_updated: (current && current.last_updated) || String(Math.floor(now() / 1000)),
        groups: { [group]: pages },
      };
      (current ? report.filled : report.added).push(label);
      row.state = current ? 'filled' : 'added';
      continue;
    }
    const groups = current.groups;
    const has = Object.prototype.hasOwnProperty.call(groups, group) && hasPages(groups[group]);
    row.state = !has ? 'added' : policy === 'skip' ? 'skipped' : policy === 'replace' ? 'replaced' : policy === 'append' ? 'appended' : 'grouped';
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
      row.group = name;
      report.grouped.push(`${key} [${name}]`);
    } else {
      report.skipped.push(label);
    }
    // Placeholder groups go once the chapter has real pages.
    for (const g of Object.keys(groups)) if (g !== group && !hasPages(groups[g])) delete groups[g];
    if (!current.title && ch.title) current.title = ch.title;
    if (!current.volume && ch.volume) current.volume = ch.volume;
  }
  return { json, report, rows };
}

const PUBLISHED = new Set(['added', 'filled', 'replaced', 'appended', 'grouped']);

// Checks a finished series JSON against the rows that should be in it: a
// chapter counts as published only if every expected URL is in its group.
export function verifyRows(json, rows) {
  const problems = [];
  for (const r of rows) {
    const list = r.group !== null && json.chapters[r.key] && json.chapters[r.key].groups ? json.chapters[r.key].groups[r.group] : null;
    const have = new Set(Array.isArray(list) ? list : []);
    r.published = r.state === 'skipped' ? 0 : r.urls.filter((u) => have.has(u)).length;
    // 'mismatch' blocks publishing; 'incomplete' chapters can be left out knowingly.
    if (PUBLISHED.has(r.state) && r.published !== r.expected) problems.push({ kind: 'mismatch', text: `${r.series} chapter ${r.label}: ${r.published} of ${r.expected} pages in the JSON` });
    if (r.state === 'incomplete') problems.push({ kind: 'incomplete', text: `${r.series} chapter ${r.label}: ${r.stored} of ${r.expected} pages stored; not published` });
  }
  return problems;
}

/**
 * Builds every series file of an import. Plan entries that target the same
 * file are built one after another on the same JSON, so no chapter is lost to a
 * later entry built from an older copy.
 *
 * @param seriesList  included plan series, each with .target ('' for new)
 * @param opts.existing(name) -> current JSON or null
 * @param opts.taken          Set of file names already in the repository
 * @param opts.details(s)     parsed details.json or null
 */
export function buildImportResults(seriesList, { existing, taken, details = () => null, ...opts }) {
  const names = new Set(taken);
  const byName = new Map();
  for (const s of seriesList) {
    const isNew = !s.target;
    const name = isNew ? seriesFileName(s.title || s.name, names) : s.target;
    names.add(name);
    if (!byName.has(name)) byName.set(name, { name, isNew, json: isNew ? null : existing(name) || null, report: null, rows: [], sources: [] });
    const r = byName.get(name);
    const built = buildSeriesJson(s, { ...opts, existing: r.json, details: details(s) });
    r.json = built.json;
    // Remember where the series lives when all its new files are in one folder,
    // unless the JSON already names one: renaming the title never moves files.
    const own = s.chapters.filter((c) => c.include !== false).flatMap((c) => c.pages).filter((p) => !String(p).startsWith('doc:'));
    if (own.length && own.every((p) => p.startsWith(s.storagePrefix)) && !(r.json.facaccimo && r.json.facaccimo.storageFolder) && r.rows.length + built.rows.length && built.rows.some((x) => x.state !== 'incomplete')) {
      rememberFolder(r.json, s.storagePrefix);
    }
    r.rows.push(...built.rows);
    r.sources.push(s.name);
    r.report = r.report ? Object.fromEntries(Object.keys(built.report).map((k) => [k, [...r.report[k], ...built.report[k]]])) : built.report;
  }
  return [...byName.values()].map((r) => {
    const problems = verifyRows(r.json, r.rows);
    const changed = ['added', 'filled', 'replaced', 'appended', 'grouped'].some((k) => r.report[k].length);
    return { ...r, problems, changed };
  });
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
