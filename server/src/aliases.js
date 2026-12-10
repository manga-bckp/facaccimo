'use strict';

const crypto = require('crypto');

const COLLECTION = 'imageAliases';
const CACHE_TTL_MS = 60 * 1000;
const CACHE_MAX = 5000;

const docId = (path) => crypto.createHash('sha256').update(path).digest('hex');

// Published gateway URLs name the path an image had when it was published.
// When an object moves, an alias maps every earlier path to its current path.
// Aliases are always one hop: a move repoints all aliases of the moved object,
// so lookups never follow chains and a move back to an old path removes the
// alias for that path instead of creating a cycle.
function firestoreAliasStore(db) {
  const col = db.collection(COLLECTION);
  return {
    async get(path) {
      const snap = await col.doc(docId(path)).get();
      return snap.exists ? snap.data().target : null;
    },
    async listTargeting(path) {
      const snap = await col.where('target', '==', path).get();
      return snap.docs.map((d) => d.data().from);
    },
    async recordMove(moves) {
      // Firestore allows 500 writes per transaction; callers move objects one at a time.
      return db.runTransaction(async (tx) => {
        const writes = [];
        for (const { from, to, kind, info } of moves) {
          const pointing = await tx.get(col.where('target', '==', from));
          const existing = await tx.get(col.doc(docId(to)));
          writes.push({ from, to, kind, info: info || {}, pointing, existing });
        }
        const at = new Date().toISOString();
        for (const { from, to, kind, info, pointing, existing } of writes) {
          for (const d of pointing.docs) {
            const src = d.data().from;
            if (src === to) tx.delete(d.ref);
            else tx.set(d.ref, { ...d.data(), target: to, updatedAt: at });
          }
          if (existing.exists) tx.delete(col.doc(docId(to)));
          tx.set(col.doc(docId(from)), { from, target: to, updatedAt: at, ...(kind ? { kind, ...info } : {}) });
        }
      });
    },
    async remove(paths) {
      const batch = db.batch();
      paths.forEach((p) => batch.delete(col.doc(docId(p))));
      await batch.commit();
    },
    async entry(path) {
      const snap = await col.doc(docId(path)).get();
      return snap.exists ? snap.data() : null;
    },
    // A link: `from` is a logical path that serves the object stored at
    // `target` (identical content stored once). Created only where nothing is
    // stored and no alias exists, in a transaction, so two requests cannot race.
    async recordLink({ from, target, info = {} }) {
      return db.runTransaction(async (tx) => {
        const ref = col.doc(docId(from));
        const snap = await tx.get(ref);
        if (snap.exists) return snap.data();
        const doc = { from, target, kind: 'link', ...info, updatedAt: new Date().toISOString() };
        tx.set(ref, doc);
        return doc;
      });
    },
    // Links below a folder, for listings (moved-away paths are not listed).
    async linksUnder(prefix, limit = 5000) {
      const snap = await col.where('from', '>=', prefix).where('from', '<', prefix + '\uf8ff').limit(limit).get();
      return snap.docs.map((d) => d.data()).filter((d) => d.kind === 'link');
    },
  };
}

function memoryAliasStore() {
  const map = new Map();
  const meta = new Map();
  return {
    map,
    async get(path) {
      return map.has(path) ? map.get(path) : null;
    },
    async listTargeting(path) {
      return [...map].filter(([, t]) => t === path).map(([f]) => f);
    },
    async recordMove(moves) {
      for (const { from, to, kind, info } of moves) {
        for (const [src, target] of [...map]) {
          if (target !== from) continue;
          if (src === to) {
            map.delete(src);
            meta.delete(src);
          } else map.set(src, to);
        }
        map.delete(to);
        meta.delete(to);
        map.set(from, to);
        if (kind) meta.set(from, { kind, ...(info || {}) });
        else meta.delete(from);
      }
    },
    async remove(paths) {
      paths.forEach((p) => { map.delete(p); meta.delete(p); });
    },
    async entry(path) {
      return map.has(path) ? { from: path, target: map.get(path), ...(meta.get(path) || {}) } : null;
    },
    async recordLink({ from, target, info = {} }) {
      if (map.has(from)) return this.entry(from);
      map.set(from, target);
      meta.set(from, { kind: 'link', ...info });
      return this.entry(from);
    },
    async linksUnder(prefix) {
      return [...map].filter(([f]) => f.startsWith(prefix) && (meta.get(f) || {}).kind === 'link').map(([f, t]) => ({ from: f, target: t, ...meta.get(f) }));
    },
  };
}

// Bounded, short-lived cache in front of the store. Cloud Run instances do not
// share it, so another instance can serve an old alias for up to CACHE_TTL_MS;
// the old object is only deleted after the alias is written, so the stale
// answer is a 404 retry at worst, never a wrong image.
function aliasResolver(store, now = Date.now) {
  const cache = new Map();
  return {
    store,
    async resolve(path) {
      const hit = cache.get(path);
      if (hit && hit.until > now()) return hit.target;
      const target = await store.get(path);
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(path, { target, until: now() + CACHE_TTL_MS });
      return target;
    },
    invalidate(paths) {
      paths.forEach((p) => cache.delete(p));
    },
  };
}

module.exports = { firestoreAliasStore, memoryAliasStore, aliasResolver, docId };
