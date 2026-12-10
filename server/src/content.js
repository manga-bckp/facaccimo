'use strict';

// Content index: exact duplicate detection across the whole bucket.
//
// contentIndex/<sha256>   { sha256, size, md5, copies: [{ path, generation }], copyCount, updatedAt }
// contentPaths/<id(path)> { path, sha256, generation }   (which objects are already indexed)
//
// SHA-256 identifies content. Every claim is checked against the live object
// before it is trusted: its generation, MD5 and size (reported by Cloud
// Storage, never computed by the client) must match. Objects replaced, moved or
// deleted outside the app are found stale at that check and dropped from the
// index, never served from it.
const crypto = require('crypto');

const CONTENT = 'contentIndex';
const PATHS = 'contentPaths';
const SHA_RE = /^[a-f0-9]{64}$/;
const MD5_RE = /^[A-Za-z0-9+/]{22}==$/;
const pathId = (p) => crypto.createHash('sha256').update(p).digest('hex');

function firestoreContentStore(db) {
  const content = db.collection(CONTENT);
  const paths = db.collection(PATHS);
  const many = async (col, ids) => (ids.length ? (await db.getAll(...ids.map((id) => col.doc(id)))).map((s) => (s.exists ? s.data() : null)) : []);
  return {
    getMany: (shas) => many(content, shas),
    pathsMany: (list) => many(paths, list.map(pathId)),
    // fn(entry|null) -> entry|null (null deletes); runs in a transaction.
    async update(sha, fn) {
      return db.runTransaction(async (tx) => {
        const ref = content.doc(sha);
        const snap = await tx.get(ref);
        const next = fn(snap.exists ? snap.data() : null);
        const before = snap.exists ? snap.data().copies.map((c) => c.path) : [];
        const after = next ? next.copies.map((c) => c.path) : [];
        if (next) tx.set(ref, next);
        else if (snap.exists) tx.delete(ref);
        for (const p of before) if (!after.includes(p)) tx.delete(paths.doc(pathId(p)));
        for (const c of next ? next.copies : []) tx.set(paths.doc(pathId(c.path)), { path: c.path, sha256: sha, generation: String(c.generation) });
        return next;
      });
    },
    // Equality on one field ordered by document ID: no composite index needed.
    async duplicates({ after = null, limit = 100 } = {}) {
      let q = content.where('duplicate', '==', true).orderBy('__name__').limit(limit);
      if (after) q = q.startAfter(after);
      return (await q.get()).docs.map((d) => d.data());
    },
  };
}

function memoryContentStore() {
  const content = new Map();
  const paths = new Map();
  return {
    content,
    paths,
    async getMany(shas) {
      return shas.map((s) => (content.has(s) ? JSON.parse(JSON.stringify(content.get(s))) : null));
    },
    async pathsMany(list) {
      return list.map((p) => paths.get(p) || null);
    },
    async update(sha, fn) {
      const cur = content.has(sha) ? JSON.parse(JSON.stringify(content.get(sha))) : null;
      const next = fn(cur);
      for (const c of cur ? cur.copies : []) paths.delete(c.path);
      if (next) content.set(sha, next);
      else content.delete(sha);
      for (const c of next ? next.copies : []) paths.set(c.path, { path: c.path, sha256: sha, generation: String(c.generation) });
      return next;
    },
    async duplicates({ after = null, limit = 100 } = {}) {
      return [...content.values()].filter((e) => e.duplicate && (!after || e.sha256 > after)).sort((a, b) => a.sha256.localeCompare(b.sha256)).slice(0, limit);
    },
  };
}

function hashStream(stream) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    stream.on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function createContent({ bucket, store, aliases = null, documents = null, isCode, HttpError, folderMarker = '.facaccimo-folder' }) {
  const live = async (path) => {
    try {
      const [meta] = await bucket.file(path).getMetadata();
      return meta;
    } catch (e) {
      if (isCode(e, 404)) return null;
      throw e;
    }
  };
  const entryWith = (sha, size, md5, copies) => ({ sha256: sha, size: Number(size), md5, copies, copyCount: copies.length, duplicate: copies.length > 1, updatedAt: new Date().toISOString() });

  // Adds an object (already checked) to its content entry.
  async function addCopy(sha, path, meta) {
    return store.update(sha, (cur) => {
      const copies = (cur ? cur.copies : []).filter((c) => c.path !== path);
      if (cur && (cur.md5 !== meta.md5Hash || Number(cur.size) !== Number(meta.size))) {
        // Same SHA-256 with a different MD5 or size cannot be the same bytes.
        throw new HttpError(409, 'Checksum mismatch for ' + path);
      }
      copies.push({ path, generation: String(meta.generation) });
      return entryWith(sha, meta.size, meta.md5Hash, copies);
    });
  }

  async function dropCopy(sha, path) {
    return store.update(sha, (cur) => {
      if (!cur) return null;
      const copies = cur.copies.filter((c) => c.path !== path);
      return copies.length ? entryWith(sha, cur.size, cur.md5, copies) : null;
    });
  }

  // The first live copy whose generation, MD5 and size still match; stale
  // copies are removed from the index on the way.
  async function verified(entry) {
    if (!entry) return null;
    for (const c of entry.copies) {
      const meta = await live(c.path);
      if (meta && String(meta.generation) === String(c.generation) && meta.md5Hash === entry.md5 && Number(meta.size) === Number(entry.size)) {
        return { path: c.path, generation: String(meta.generation), md5: entry.md5, size: Number(entry.size), contentType: meta.contentType };
      }
      await dropCopy(entry.sha256, c.path);
    }
    return null;
  }

  // items: [{ sha256, size, md5 }] (at most 500) -> one Firestore read for all.
  async function lookup(items) {
    const list = items.slice(0, 500).filter((i) => SHA_RE.test(i.sha256));
    const entries = await store.getMany(list.map((i) => i.sha256));
    const out = {};
    await Promise.all(list.map(async (item, n) => {
      const e = entries[n];
      if (!e || Number(e.size) !== Number(item.size) || (item.md5 && e.md5 !== item.md5)) return;
      const v = await verified(e);
      if (v) out[item.sha256] = v;
    }));
    return { found: out };
  }

  // Records uploaded objects. The client's claim is accepted only if the live
  // object has the MD5 and size the client computed from the same bytes.
  async function record(items) {
    const results = [];
    for (const item of items.slice(0, 200)) {
      if (!SHA_RE.test(item.sha256) || !MD5_RE.test(item.md5 || '')) {
        results.push({ path: item.path, ok: false, error: 'invalid checksum' });
        continue;
      }
      const meta = await live(item.path);
      if (!meta || meta.md5Hash !== item.md5 || Number(meta.size) !== Number(item.size)) {
        results.push({ path: item.path, ok: false, error: 'object does not match the claimed checksum' });
        continue;
      }
      try {
        await addCopy(item.sha256, item.path, meta);
        results.push({ path: item.path, ok: true });
      } catch (e) {
        results.push({ path: item.path, ok: false, error: e.message });
      }
    }
    return { results };
  }

  // Makes `to` serve existing identical content without storing another copy.
  async function link({ to, sha256, md5, size }) {
    if (!aliases) throw new HttpError(503, 'Links need the alias store (FIRESTORE_ENABLED=1)');
    if (!SHA_RE.test(sha256 || '')) throw new HttpError(400, 'Invalid sha256');
    const [entry] = await store.getMany([sha256]);
    if (!entry || entry.md5 !== md5 || Number(entry.size) !== Number(size)) throw new HttpError(404, 'No verified identical file is stored');
    const source = await verified(entry);
    if (!source) throw new HttpError(404, 'No verified identical file is stored');
    if (source.path === to) return { status: 'same', path: to, target: to };
    const here = await live(to);
    if (here) {
      if (here.md5Hash === md5 && Number(here.size) === Number(size)) return { status: 'same', path: to, target: to };
      throw new HttpError(409, 'A different file already exists at this path', { conflict: true });
    }
    const existing = await aliases.store.entry(to);
    if (existing) {
      const t = await live(existing.target);
      if (t && t.md5Hash === md5) return { status: 'linked', path: to, target: existing.target };
      throw new HttpError(409, 'This path is reserved for other published content', { reserved: existing.target });
    }
    const doc = await aliases.store.recordLink({ from: to, target: source.path, info: { sha256, md5, size: Number(size), contentType: source.contentType } });
    aliases.invalidate([to]);
    if (doc.target !== source.path) {
      const t = await live(doc.target);
      if (!t || t.md5Hash !== md5) throw new HttpError(409, 'This path was linked to other content at the same time');
    }
    return { status: 'linked', path: to, target: doc.target };
  }

  // Indexes objects stored before the index existed (or uploaded elsewhere),
  // a bounded page at a time; objects already indexed at their current
  // generation are skipped, so a stopped scan resumes without re-reading.
  async function scan({ prefix, pageToken, maxObjects = 300, maxBytes = 256 * 1024 * 1024 }) {
    const [files, next] = await bucket.getFiles({ prefix, autoPaginate: false, maxResults: maxObjects, pageToken: pageToken || undefined });
    const objects = files.filter((f) => !f.name.endsWith('/') && !f.name.endsWith('/' + folderMarker));
    const known = await store.pathsMany(objects.map((f) => f.name));
    let bytes = 0;
    let hashed = 0;
    let skipped = 0;
    let deferred = null;
    for (const [i, f] of objects.entries()) {
      const k = known[i];
      if (k && String(k.generation) === String(f.metadata.generation)) {
        skipped++;
        continue;
      }
      if (bytes > 0 && bytes + Number(f.metadata.size) > maxBytes) {
        // Over budget: the rest of this page is done by the next call.
        deferred = f.name;
        break;
      }
      if (k) await dropCopy(k.sha256, f.name);
      const sha = await hashStream(bucket.file(f.name).createReadStream({ validation: false, generation: f.metadata.generation }));
      const meta = await live(f.name);
      if (meta && String(meta.generation) === String(f.metadata.generation)) await addCopy(sha, f.name, meta).catch(() => {});
      bytes += Number(f.metadata.size);
      hashed++;
    }
    // A deferred object restarts this page; the already-indexed ones are skipped.
    return { scanned: objects.length, hashed, skipped, bytes, nextPageToken: deferred ? pageToken || '' : (next && next.pageToken) || null, restart: !!deferred };
  }

  async function duplicates({ after, limit }) {
    const groups = await store.duplicates({ after, limit: Math.min(Number(limit) || 100, 200) });
    const out = [];
    for (const g of groups) {
      const copies = [];
      for (const c of g.copies) {
        const meta = await live(c.path);
        if (meta && String(meta.generation) === String(c.generation)) {
          copies.push({ path: c.path, generation: c.generation, contentType: meta.contentType, updated: meta.updated, links: aliases ? (await aliases.store.listTargeting(c.path)).length : 0 });
        } else await dropCopy(g.sha256, c.path);
      }
      if (copies.length > 1) out.push({ sha256: g.sha256, size: Number(g.size), md5: g.md5, copies });
    }
    const last = groups[groups.length - 1];
    return { groups: out, next: groups.length ? last.sha256 : null };
  }

  // Keeps one physical copy: every other copy becomes a link to it (its own
  // path and every alias that pointed at it keep serving the same bytes), then
  // the redundant object is deleted at the generation that was verified.
  async function consolidate({ sha256, keep, remove = [], dryRun = true }) {
    if (!aliases) throw new HttpError(503, 'Consolidation needs the alias store (FIRESTORE_ENABLED=1)');
    const [entry] = await store.getMany([sha256]);
    if (!entry) throw new HttpError(404, 'Unknown content');
    const keepMeta = await live(keep);
    if (!keepMeta || keepMeta.md5Hash !== entry.md5 || Number(keepMeta.size) !== Number(entry.size)) throw new HttpError(409, 'The copy to keep changed or is missing; scan again');
    const plan = [];
    for (const path of remove) {
      if (path === keep) continue;
      const indexed = entry.copies.find((c) => c.path === path);
      const meta = await live(path);
      const reasons = [];
      if (!indexed) reasons.push('not an indexed copy of this content');
      if (!meta) reasons.push('no longer stored');
      else if (meta.md5Hash !== entry.md5 || Number(meta.size) !== Number(entry.size) || (indexed && String(meta.generation) !== String(indexed.generation))) reasons.push('changed since it was indexed');
      const docs = documents ? await documents.documentsAt(path) : [];
      if (docs.length) reasons.push('has a native document index (' + docs.map((d) => d.id).join(', ') + '); keep it');
      const links = await aliases.store.listTargeting(path);
      plan.push({ path, generation: meta ? String(meta.generation) : null, bytes: Number(entry.size), links: links.length, ok: !reasons.length, reasons });
    }
    const saved = plan.filter((p) => p.ok).reduce((n, p) => n + p.bytes, 0);
    if (dryRun) return { dryRun: true, keep, plan, savedBytes: saved };
    const done = [];
    for (const p of plan.filter((x) => x.ok)) {
      await aliases.store.recordMove([{ from: p.path, to: keep, kind: 'link', info: { sha256, md5: entry.md5, size: Number(entry.size), contentType: keepMeta.contentType } }]);
      aliases.invalidate([p.path, keep, ...(await aliases.store.listTargeting(keep))]);
      await bucket.file(p.path).delete({ ifGenerationMatch: p.generation }).catch((e) => {
        if (!isCode(e, 404) && !isCode(e, 412)) throw e;
      });
      await dropCopy(sha256, p.path);
      done.push(p.path);
    }
    return { dryRun: false, keep, plan, consolidated: done, savedBytes: done.length * Number(entry.size) };
  }

  return { lookup, record, link, scan, duplicates, consolidate, verified, store };
}

module.exports = { createContent, firestoreContentStore, memoryContentStore, SHA_RE };
