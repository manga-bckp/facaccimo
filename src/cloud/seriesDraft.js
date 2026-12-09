import { drafts as defaultStore, draftIdFor } from './settings';

const SKIP = new Set(['__proto__', 'constructor', 'prototype']);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

// Short content hash (FNV-1a) identifying the published version a draft starts from.
export function hashJson(value) {
  let h = 0x811c9dc5;
  const s = canonical(value);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0') + s.length.toString(16);
}

/**
 * Only what changed relative to the published series: top-level fields and
 * whole chapters (null = removed). Keeps drafts small for large series.
 */
export function diffSeries(base, current) {
  const b = base || {};
  const c = current || {};
  const fields = {};
  for (const k of new Set([...Object.keys(b), ...Object.keys(c)])) {
    if (k === 'chapters' || SKIP.has(k)) continue;
    if (canonical(b[k]) !== canonical(c[k])) fields[k] = c[k] === undefined ? null : clone(c[k]);
  }
  const chapters = {};
  const bc = b.chapters || {};
  const cc = c.chapters || {};
  for (const k of new Set([...Object.keys(bc), ...Object.keys(cc)])) {
    if (SKIP.has(k)) continue;
    if (!(k in cc)) chapters[k] = null;
    else if (canonical(bc[k]) !== canonical(cc[k])) chapters[k] = clone(cc[k]);
  }
  return { fields, chapters };
}

export function isEmptyDiff(d) {
  return !Object.keys(d.fields).length && !Object.keys(d.chapters).length;
}

export function applyDiff(base, diff) {
  const out = clone(base || { chapters: {} });
  out.chapters = out.chapters || {};
  for (const [k, v] of Object.entries(diff.fields || {})) {
    if (SKIP.has(k)) continue;
    if (v === null) delete out[k];
    else out[k] = clone(v);
  }
  for (const [k, v] of Object.entries(diff.chapters || {})) {
    if (SKIP.has(k)) continue;
    if (v === null) delete out.chapters[k];
    else out.chapters[k] = clone(v);
  }
  return out;
}

export const seriesDraftId = (fileName) => draftIdFor('series', fileName);

/**
 * Saves the unpublished state of one series to the account, debounced. Writes
 * are skipped when nothing changed since the last save. A version conflict
 * means another browser saved this draft later; it is reported, not overwritten.
 */
export class DraftSync {
  constructor({ fileName, store = defaultStore, delay = 2000, onStatus = () => {} }) {
    Object.assign(this, { fileName, store, delay, onStatus, id: seriesDraftId(fileName) });
    this.status = 'saved';
    this.lastWritten = null;
    this.timer = null;
    this.chain = Promise.resolve();
    this.next = null;
  }

  setStatus(s, error = '') {
    this.status = s;
    this.error = error;
    this.onStatus(s, error);
  }

  // published: JSON as on GitHub (null for a new series); current: editor state.
  schedule(published, current, extra = {}) {
    const diff = diffSeries(published, current);
    const payload = { fileName: this.fileName, baseHash: published ? hashJson(published) : null, isNew: !published, diff, ...extra, savedAt: new Date().toISOString() };
    const key = canonical({ diff, extra });
    if (key === this.lastWritten) return;
    this.next = { payload, key, empty: isEmptyDiff(diff) && !extra.openChapter };
    this.setStatus('unsaved');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delay);
  }

  flush() {
    clearTimeout(this.timer);
    this.chain = this.chain.then(async () => {
      const job = this.next;
      if (!job) return;
      this.next = null;
      this.setStatus('saving');
      try {
        if (job.empty) {
          // Back to the published state: nothing left to keep.
          if (this.lastWritten !== null) await this.store.remove(this.id).catch((e) => { if (e.status !== 404) throw e; });
        } else {
          await this.store.save(this.id, 'series', this.fileName, job.payload.diff.fields.title || this.fileName, job.payload);
        }
        this.lastWritten = job.key;
        this.setStatus(this.next ? 'unsaved' : 'saved');
      } catch (e) {
        this.next = this.next || job;
        this.setStatus(e.status === 409 ? 'conflict' : 'failed', e.status === 409 ? 'A newer draft of this series was saved in another browser.' : e.message);
      }
    });
    return this.chain;
  }

  // Called only after publishing succeeded.
  async discard() {
    clearTimeout(this.timer);
    this.next = null;
    await this.chain;
    await this.store.remove(this.id).catch((e) => { if (e.status !== 404) throw e; });
    this.lastWritten = null;
    this.setStatus('saved');
  }
}

// Loads a saved draft for a series; tells whether GitHub changed since it began.
export async function loadSeriesDraft(fileName, published, store = defaultStore) {
  let d;
  try {
    d = await store.get(seriesDraftId(fileName));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
  const data = d.data;
  return {
    savedAt: data.savedAt || d.updatedAt,
    stale: !!published && data.baseHash !== hashJson(published),
    series: applyDiff(published || { title: '', chapters: {} }, data.diff),
    openChapter: data.openChapter || null,
    diff: data.diff,
  };
}
