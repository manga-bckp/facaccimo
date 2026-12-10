'use strict';

// Native document hosting: an uploaded ZIP/CBZ, RAR/CBR, 7Z/CB7 or PDF stays
// intact in the bucket and is exposed page by page. Pages are identified by a
// stable document ID that does not depend on the object's path, so moving or
// renaming the document never changes its page URLs.

const crypto = require('crypto');
const { DocumentError } = require('./limits');
const { readCentralDirectory, readEntry } = require('./zip');
const { openRar, open7z, safeEntryName } = require('./archives');
const { PdfEngine } = require('./pdf');
const { sniffDocument, pagesFromEntries, documentTypeForName } = require('./formats');

const CACHE_VERSION = 1;
const RECORD_TTL_MS = 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{16}$/;
const DEFAULT_RENDER = Object.freeze({ mode: 'auto', format: 'png', dpi: 150, quality: 90, maxSide: 4000 });

class ByteLru {
  constructor(maxBytes) {
    this.max = maxBytes;
    this.bytes = 0;
    this.map = new Map();
  }
  get(k) {
    const v = this.map.get(k);
    if (!v) return null;
    this.map.delete(k);
    this.map.set(k, v);
    return v.value;
  }
  set(k, value, size) {
    if (size > this.max) return;
    this.delete(k);
    this.map.set(k, { value, size });
    this.bytes += size;
    while (this.bytes > this.max) this.delete(this.map.keys().next().value);
  }
  delete(k) {
    const v = this.map.get(k);
    if (!v) return;
    this.map.delete(k);
    this.bytes -= v.size;
  }
  deleteWhere(pred) {
    for (const k of [...this.map.keys()]) if (pred(k)) this.delete(k);
  }
}

// Bounded concurrency with a bounded queue: beyond it, callers get 503.
class Gate {
  constructor(concurrency, queueLimit) {
    this.free = concurrency;
    this.queue = [];
    this.queueLimit = queueLimit;
  }
  async run(fn) {
    if (this.free > 0) this.free--;
    else {
      if (this.queue.length >= this.queueLimit) throw new DocumentError('The server is busy processing pages; retry shortly', 503);
      await new Promise((r) => this.queue.push(r));
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }
}

function normalizeRender(r = {}) {
  const out = { ...DEFAULT_RENDER };
  if (['auto', 'render'].includes(r.mode)) out.mode = r.mode;
  if (['png', 'webp', 'jpeg'].includes(r.format)) out.format = r.format;
  if (Number.isInteger(r.dpi) && r.dpi >= 50 && r.dpi <= 600) out.dpi = r.dpi;
  if (Number.isInteger(r.quality) && r.quality >= 40 && r.quality <= 100) out.quality = r.quality;
  if (Number.isInteger(r.maxSide) && r.maxSide >= 500 && r.maxSide <= 10000) out.maxSide = r.maxSide;
  return out;
}

const renderHash = (r) => crypto.createHash('sha256').update(JSON.stringify(normalizeRender(r))).digest('hex').slice(0, 10);

function createDocuments({ bucket, store, limits, config, log = console, sniffImage, pdf = null }) {
  const pages = new ByteLru(limits.memoryCacheBytes);
  const buffers = new ByteLru(limits.documentCacheBytes);
  const zipDirs = new ByteLru(64 * 1024 * 1024);
  const records = new Map();
  const inflight = new Map();
  const gate = new Gate(limits.concurrency, limits.queueLimit);
  const heavy = new Gate(limits.heavyConcurrency || 1, limits.queueLimit);
  const gateFor = (format) => (format === 'zip' ? gate : heavy);
  const engine = pdf || new PdfEngine(limits);
  const cachePrefix = config.pageCachePrefix || 'facaccimo-cache/';
  const stats = { hits: 0, misses: 0, persistentHits: 0, rangeBytes: 0, fullDownloads: 0, generated: 0 };

  function once(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  async function record(id, fresh = false) {
    if (!ID_RE.test(id)) throw new DocumentError('Not found', 404);
    const hit = records.get(id);
    if (!fresh && hit && hit.until > Date.now()) return hit.value;
    const r = await store.get(id);
    if (!r || r.status === 'deleted') throw new DocumentError('Not found', 404);
    const manifest = r.status === 'ready' ? (await store.getManifest(id)).slice(0, r.pageCount) : [];
    const value = { ...r, manifest };
    records.set(id, { value, until: Date.now() + RECORD_TTL_MS });
    if (records.size > 2000) records.delete(records.keys().next().value);
    return value;
  }

  const readRange = (path, generation) => (start, end) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      bucket
        .file(path, { generation })
        .createReadStream({ start, end, validation: false })
        .on('data', (c) => chunks.push(c))
        .on('end', () => {
          const b = Buffer.concat(chunks);
          stats.rangeBytes += b.length;
          resolve(b);
        })
        .on('error', reject);
    });

  async function whole(rec) {
    const key = `${rec.id}@${rec.generation}`;
    const hit = buffers.get(key);
    if (hit) return hit;
    if (rec.size > limits.maxBufferedDocumentBytes) {
      throw new DocumentError(`This ${rec.format.toUpperCase()} is larger than the native serving limit; import it in extracted-image mode`, 413);
    }
    return once('dl:' + key, async () => {
      const [buf] = await bucket.file(rec.path, { generation: rec.generation }).download({ validation: false });
      stats.fullDownloads++;
      buffers.set(key, buf, buf.length);
      return buf;
    });
  }

  async function zipEntries(rec) {
    const key = `${rec.id}@${rec.generation}`;
    const hit = zipDirs.get(key);
    if (hit) return hit;
    const entries = await readCentralDirectory(readRange(rec.path, rec.generation), rec.size, limits);
    const map = new Map(entries.map((e) => [e.name, e]));
    zipDirs.set(key, map, entries.length * 200);
    return map;
  }

  // Builds the page manifest for an object. No bytes are kept.
  async function analyze(path, meta, render) {
    const size = Number(meta.size);
    if (size > limits.maxDocumentBytes) throw new DocumentError('The document is larger than the size limit', 413);
    const head = await readRange(path, meta.generation)(0, Math.min(15, size - 1));
    const kind = sniffDocument(head);
    if (!kind) throw new DocumentError('Not a supported archive or PDF (checked by file signature)', 415);
    const rec = { id: null, path, size, generation: String(meta.generation), format: kind.format };
    if (kind.format === 'zip') {
      const entries = await readCentralDirectory(readRange(path, meta.generation), size, limits);
      const { pages, skipped } = pagesFromEntries(entries.map((e) => ({ ...e, rawName: e.name, name: safeEntryName(e.name), unsafe: !safeEntryName(e.name) })));
      const total = entries.reduce((n, e) => n + e.size, 0);
      if (total > limits.maxTotalBytes) throw new DocumentError('Archive expands beyond the total size limit');
      return { kind, pages: pages.map((p) => ({ entry: p.entry, name: p.name, size: p.size, fp: `z:${p.crc >>> 0}:${p.size}` })), skipped, warnings: [] };
    }
    if (size > limits.maxBufferedDocumentBytes) {
      throw new DocumentError(`${kind.format.toUpperCase()} files over ${Math.round(limits.maxBufferedDocumentBytes / 1048576)} MiB cannot be served natively; use extracted-image mode`, 413);
    }
    const [buf] = await bucket.file(path, { generation: meta.generation }).download({ validation: false });
    stats.fullDownloads++;
    if (kind.format === 'pdf') {
      const info = await engine.info(`${path}@${meta.generation}`, buf);
      const r = normalizeRender(render);
      return {
        kind,
        pages: info.pages.map((p) => ({ pdfPage: p.page, name: `page ${p.page}`, width: p.width, height: p.height, rotate: p.rotate, mode: r.mode === 'render' ? 'render' : p.mode, imageWidth: p.imageWidth, imageHeight: p.imageHeight })),
        skipped: [],
        warnings: info.pages.some((p) => p.mode === 'render') ? ['Some pages are rendered (text, vector content, rotation or several images)'] : [],
      };
    }
    const archive = kind.format === 'rar' ? await openRar(buf, limits) : await open7z(buf, limits);
    const listed = pagesFromEntries(archive.entries);
    // One verification pass: every page must decode, match its CRC and be an image.
    const bytes = await archive.extract(listed.pages.map((p) => p.entry));
    const pages = [];
    const skipped = [...listed.skipped];
    for (const p of listed.pages) {
      const b = bytes.get(p.entry);
      if (!b) skipped.push({ name: p.entry, reason: 'link or unreadable entry' });
      else if (!sniffImage(b.subarray(0, 16))) skipped.push({ name: p.entry, reason: 'not an image (file signature)' });
      else pages.push({ ...p, fp: 'h:' + crypto.createHash('sha256').update(b).digest('base64url').slice(0, 22) });
    }
    return { kind, pages, skipped, warnings: archive.solid ? ['Solid archive: the first page request decompresses the whole archive once per server instance'] : [] };
  }

  async function objectMeta(path) {
    const [meta] = await bucket.file(path).getMetadata();
    return meta;
  }

  // Indexes (or re-uses the index of) the document stored at `path`.
  // Published page n must keep showing the same content. A replacement that
  // changes, removes or reorders published pages (or cannot be compared, as
  // with PDFs) is refused with a per-page preview unless confirmChanges is set.
  function pageChanges(oldPages, newPages) {
    const out = [];
    oldPages.forEach((o, i) => {
      const n = newPages[i];
      if (!n) out.push({ n: i + 1, change: 'removed', was: o.name });
      else if (!o.fp || !n.fp) out.push({ n: i + 1, change: 'unverified', was: o.name, now: n.name });
      else if (o.fp !== n.fp) out.push({ n: i + 1, change: 'different', was: o.name, now: n.name });
    });
    return out;
  }

  async function index(path, { render, uploadedBy, confirmChanges = false } = {}) {
    const meta = await objectMeta(path);
    const existing = (await store.findByPath(path))[0];
    const ready = existing && existing.status === 'ready';
    if (ready && existing.generation === String(meta.generation)) {
      // Same content: only the render settings may change (they are part of the page cache key).
      if (render && JSON.stringify(normalizeRender(render)) !== JSON.stringify(existing.render)) {
        await store.update(existing.id, { render: normalizeRender(render), updatedAt: new Date().toISOString() });
        invalidate(existing.id);
        return publicRecord(await record(existing.id, true));
      }
      return publicRecord(existing);
    }
    if (ready && existing.md5 && existing.md5 === meta.md5Hash) {
      // Re-uploaded with identical bytes: same pages, keep the cache.
      await store.update(existing.id, { generation: String(meta.generation), cacheGeneration: existing.cacheGeneration || existing.generation, updatedAt: new Date().toISOString() });
      invalidate(existing.id);
      return publicRecord(await record(existing.id, true));
    }
    return once('index:' + path, async () => {
      const id = existing ? existing.id : crypto.randomBytes(12).toString('base64url');
      const base = { id, path, name: path.split('/').pop(), size: Number(meta.size), md5: meta.md5Hash || null, generation: String(meta.generation), render: normalizeRender(render), createdAt: existing ? existing.createdAt : new Date().toISOString(), updatedAt: new Date().toISOString(), uploadedBy: uploadedBy || null, history: [...((existing && existing.history) || []), { at: new Date().toISOString(), event: existing ? 'reindexed' : 'indexed', generation: String(meta.generation) }].slice(-20) };
      await store.put({ ...base, format: existing ? existing.format : null, status: 'indexing', pageCount: existing ? existing.pageCount : 0 });
      try {
        const a = await gateFor(/\.(zip|cbz)$/i.test(path) ? 'zip' : 'other').run(() => analyze(path, meta, render));
        if (!a.pages.length) throw new DocumentError('The document has no readable pages');
        if (existing && existing.pageCount && !confirmChanges) {
          const changes = pageChanges((await store.getManifest(id)).slice(0, existing.pageCount), a.pages);
          if (changes.length) {
            const err = new DocumentError(`The new content changes ${changes.length} of ${existing.pageCount} published page(s); confirm to replace them`, 409);
            err.changes = { oldPageCount: existing.pageCount, newPageCount: a.pages.length, pages: changes.slice(0, 100) };
            throw err;
          }
        }
        await store.putManifest(id, a.pages);
        const rec = { ...base, format: a.kind.format, mime: a.kind.mime, status: 'ready', pageCount: a.pages.length, skipped: a.skipped.slice(0, 200), warnings: a.warnings, error: null };
        await store.put(rec);
        invalidate(id);
        return publicRecord(rec, a.pages);
      } catch (e) {
        // A replacement waiting for confirmation keeps the previous record.
        if (e.changes) await store.put({ ...existing, status: 'changed', error: e.message, updatedAt: new Date().toISOString() });
        else await store.update(id, { status: 'failed', error: e.message, updatedAt: new Date().toISOString() });
        records.delete(id);
        throw e;
      }
    });
  }

  function publicRecord(r, manifest) {
    const out = { id: r.id, path: r.path, name: r.name, format: r.format, mime: r.mime || null, size: r.size, md5: r.md5, generation: r.generation, pageCount: r.pageCount, status: r.status, render: r.render, skipped: r.skipped || [], warnings: r.warnings || [], error: r.error || null, createdAt: r.createdAt, updatedAt: r.updatedAt, history: r.history || [] };
    if (manifest) out.pages = manifest.map((p, i) => ({ n: i + 1, name: p.name, size: p.size || null, width: p.width || null, height: p.height || null, mode: p.mode || 'original' }));
    return out;
  }

  function invalidate(id) {
    records.delete(id);
    pages.deleteWhere((k) => k.startsWith(id + '|'));
    buffers.deleteWhere((k) => k.startsWith(id + '@'));
    zipDirs.deleteWhere((k) => k.startsWith(id + '@'));
  }

  // Bytes of page n (1-based). Callers must have authorized the request.
  async function page(id, n, renderOverride) {
    const rec = await record(id);
    if (rec.status !== 'ready') throw new DocumentError('The document is not indexed yet', 409);
    if (!Number.isInteger(n) || n < 1 || n > rec.manifest.length) throw new DocumentError('Not found', 404);
    const render = normalizeRender(renderOverride || rec.render);
    const contentGen = rec.cacheGeneration || rec.generation;
    const etag = `"d${CACHE_VERSION}-${rec.id}-${contentGen}-${n}-${rec.format === 'pdf' ? renderHash(render) : 'o'}"`;
    const key = `${rec.id}|${contentGen}|${n}|${etag}`;
    const cached = pages.get(key);
    if (cached) {
      stats.hits++;
      return { ...cached, etag };
    }
    stats.misses++;
    return once(key, async () => {
      const persistentName = `${cachePrefix}${rec.id}/${contentGen}/${n}-${etag.replace(/"/g, '')}`;
      if (limits.persistentCache) {
        try {
          const [buf] = await bucket.file(persistentName).download({ validation: false });
          const contentType = sniffImage(buf.subarray(0, 16));
          if (contentType) {
            stats.persistentHits++;
            pages.set(key, { bytes: buf, contentType }, buf.length);
            return { bytes: buf, contentType, etag };
          }
        } catch (e) {
          /* not cached */
        }
      }
      const out = await gateFor(rec.format).run(() => produce(rec, n, render));
      const contentType = sniffImage(out.bytes.subarray(0, 16));
      if (!contentType) throw new DocumentError('The page is not a supported image', 422);
      const value = { bytes: out.bytes, contentType };
      pages.set(key, value, out.bytes.length);
      stats.generated++;
      if (limits.persistentCache) {
        bucket.file(persistentName).save(out.bytes, { contentType, resumable: false }).catch((e) => log.error('page cache write failed', e && e.message));
      }
      return { ...value, etag };
    });
  }

  async function produce(rec, n, render) {
    const verify = async () => {
      const meta = await objectMeta(rec.path).catch(() => null);
      if (!meta || String(meta.generation) !== rec.generation) {
        invalidate(rec.id);
        throw new DocumentError('The document was replaced or removed; it must be indexed again', 409);
      }
    };
    const p = rec.manifest[n - 1];
    if (rec.format === 'zip') {
      const dir = await zipEntries(rec).catch(async (e) => {
        await verify();
        throw e;
      });
      const entry = dir.get(p.entry);
      if (!entry) throw new DocumentError('Archive entry missing', 409);
      return { bytes: await readEntry(readRange(rec.path, rec.generation), entry, limits) };
    }
    await verify();
    const buf = await whole(rec);
    if (rec.format === 'pdf') return engine.page(`${rec.id}@${rec.generation}`, buf, p.pdfPage, render);
    // RAR/7Z: decompress every page in one pass, keep them in the page cache.
    // Concurrent first requests share one decompression pass.
    const all = await once(`x:${rec.id}@${rec.generation}`, async () => {
      const archive = rec.format === 'rar' ? await openRar(buf, limits) : await open7z(buf, limits);
      return archive.extract(rec.manifest.map((m) => m.entry));
    });
    let wanted = null;
    rec.manifest.forEach((m, i) => {
      const bytes = all.get(m.entry);
      if (!bytes) return;
      if (i === n - 1) wanted = bytes;
      const ct = sniffImage(bytes.subarray(0, 16));
      if (ct && i !== n - 1) {
        const cg = rec.cacheGeneration || rec.generation;
        const etag = `"d${CACHE_VERSION}-${rec.id}-${cg}-${i + 1}-o"`;
        pages.set(`${rec.id}|${cg}|${i + 1}|${etag}`, { bytes, contentType: ct }, bytes.length);
      }
    });
    if (!wanted) throw new DocumentError('Archive entry missing', 409);
    return { bytes: wanted };
  }

  // Extracted-image mode for documents uploaded intact: writes every page as an
  // ordinary image under `folder`. Archive pages keep their original bytes; PDF
  // pages use the record's render settings. Existing objects are never
  // overwritten (identical bytes count as done).
  async function extractTo(id, folder, { checkPath = async () => {} } = {}) {
    const rec = await record(id, true);
    if (rec.status !== 'ready') throw new DocumentError('The document is not indexed yet', 409);
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
    const used = new Set();
    const written = [];
    for (let n = 1; n <= rec.manifest.length; n++) {
      const { bytes, contentType } = await page(id, n);
      const m = rec.manifest[n - 1];
      let base = rec.format === 'pdf' ? String(n).padStart(3, '0') : m.name.split('/').pop().replace(/\.[^.]+$/, '');
      while (used.has(base)) base += '_';
      used.add(base);
      const name = `${folder}/${base}.${ext[contentType] || 'img'}`;
      await checkPath(name);
      const md5 = crypto.createHash('md5').update(bytes).digest('base64');
      const file = bucket.file(name);
      const [current] = await file.getMetadata().catch((e) => (e.code === 404 ? [null] : Promise.reject(e)));
      if (current && current.md5Hash !== md5) throw new DocumentError(`A different file is already stored at ${name}`, 409);
      if (!current) await file.save(bytes, { contentType, resumable: false, validation: 'md5', preconditionOpts: { ifGenerationMatch: 0 } });
      written.push(name);
    }
    return { id, folder, pages: written };
  }

  // Compares documents stored under `prefix` with their records using listing
  // metadata only (generation, MD5): nothing is downloaded or indexed here.
  async function sync(prefix) {
    const objects = new Map();
    let pageToken;
    do {
      const [batch, next] = await bucket.getFiles({ prefix, autoPaginate: false, maxResults: 1000, pageToken });
      for (const f of batch) {
        if (!documentTypeForName(f.name) || f.name.startsWith(cachePrefix)) continue;
        const meta = f.metadata && f.metadata.generation ? f.metadata : (await f.getMetadata())[0];
        objects.set(f.name, meta);
      }
      pageToken = next && next.pageToken;
    } while (pageToken);
    const records = (await store.list(prefix, 10000)).filter((r) => r.status !== 'deleted');
    const byPath = new Map(records.map((r) => [r.path, r]));
    const items = [];
    for (const [path, meta] of objects) {
      const r = byPath.get(path);
      const base = { path, size: Number(meta.size), generation: String(meta.generation) };
      if (!r) items.push({ ...base, state: 'new' });
      else if (r.status === 'failed') items.push({ ...base, state: 'failed', id: r.id, error: r.error });
      else if (r.generation === String(meta.generation) && r.status === 'ready') items.push({ ...base, state: 'unchanged', id: r.id, pageCount: r.pageCount });
      else if (r.md5 && r.md5 === meta.md5Hash) items.push({ ...base, state: 'identical', id: r.id, pageCount: r.pageCount });
      else items.push({ ...base, state: 'changed', id: r.id, pageCount: r.pageCount });
    }
    for (const r of records) if (!objects.has(r.path)) items.push({ path: r.path, state: 'missing', id: r.id, pageCount: r.pageCount });
    const counts = {};
    for (const i of items) counts[i.state] = (counts[i.state] || 0) + 1;
    return { prefix, counts, items: items.sort((a, b) => a.path.localeCompare(b.path)) };
  }

  async function clearCache(id) {
    invalidate(id);
    let removed = 0;
    const [files] = await bucket.getFiles({ prefix: `${cachePrefix}${id}/` });
    for (const f of files) {
      await f.delete().catch(() => {});
      removed++;
    }
    return { removed };
  }

  // Keeps document records pointing at the object after a move or rename.
  // The copy has a new generation but the verified same bytes (md5), so the
  // generated pages stay valid: only the location changes.
  async function onMove(from, to, destMeta) {
    for (const r of await store.findByPath(from)) {
      if (destMeta && r.md5 && destMeta.md5Hash !== r.md5) continue;
      const generation = destMeta ? String(destMeta.generation) : r.generation;
      await store.update(r.id, { path: to, generation, cacheGeneration: r.cacheGeneration || r.generation, updatedAt: new Date().toISOString(), history: [...(r.history || []), { at: new Date().toISOString(), event: 'moved', from, to }].slice(-20) });
      records.delete(r.id);
    }
  }

  async function documentsAt(path) {
    return store.findByPath(path);
  }

  async function markDeleted(path) {
    for (const r of await store.findByPath(path)) {
      await store.update(r.id, { status: 'deleted', updatedAt: new Date().toISOString() });
      await clearCache(r.id).catch(() => {});
    }
  }

  return { index, page, record, publicRecord, clearCache, extractTo, sync, onMove, documentsAt, markDeleted, invalidate, stats, store, normalizeRender, ID_RE };
}

module.exports = { createDocuments, normalizeRender, ByteLru, Gate, DEFAULT_RENDER };
