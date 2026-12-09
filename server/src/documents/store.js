'use strict';

// Document records live in Firestore: `documents/{id}` holds the metadata and
// `documents/{id}/manifest/{chunk}` holds the page list in chunks of
// MANIFEST_CHUNK pages, keeping every Firestore document far below 1 MiB.
// No document or image bytes are stored in Firestore.

const MANIFEST_CHUNK = 1000;

function firestoreDocumentStore(db) {
  const col = db.collection('documents');
  return {
    async get(id) {
      const snap = await col.doc(id).get();
      return snap.exists ? snap.data() : null;
    },
    async findByPath(path) {
      const snap = await col.where('path', '==', path).limit(5).get();
      return snap.docs.map((d) => d.data()).filter((d) => d.status !== 'deleted');
    },
    async list(prefix, limit = 500) {
      const snap = await col.where('path', '>=', prefix).where('path', '<', prefix + '').limit(limit).get();
      return snap.docs.map((d) => d.data());
    },
    async put(record) {
      await col.doc(record.id).set(record);
    },
    async update(id, fields) {
      await col.doc(id).set(fields, { merge: true });
    },
    async putManifest(id, pages) {
      const chunks = col.doc(id).collection('manifest');
      const old = await chunks.get();
      const batch = db.batch();
      old.docs.forEach((d) => batch.delete(d.ref));
      for (let i = 0; i * MANIFEST_CHUNK < pages.length; i++) {
        batch.set(chunks.doc(String(i).padStart(4, '0')), { pages: pages.slice(i * MANIFEST_CHUNK, (i + 1) * MANIFEST_CHUNK) });
      }
      await batch.commit();
    },
    async getManifest(id) {
      const snap = await col.doc(id).collection('manifest').orderBy('__name__').get();
      return snap.docs.flatMap((d) => d.data().pages);
    },
  };
}

function memoryDocumentStore() {
  const docs = new Map();
  const manifests = new Map();
  return {
    docs,
    async get(id) {
      return docs.has(id) ? { ...docs.get(id) } : null;
    },
    async findByPath(path) {
      return [...docs.values()].filter((d) => d.path === path && d.status !== 'deleted').map((d) => ({ ...d }));
    },
    async list(prefix) {
      return [...docs.values()].filter((d) => d.path.startsWith(prefix)).map((d) => ({ ...d }));
    },
    async put(record) {
      docs.set(record.id, { ...record });
    },
    async update(id, fields) {
      docs.set(id, { ...(docs.get(id) || {}), ...fields });
    },
    async putManifest(id, pages) {
      manifests.set(id, pages.map((p) => ({ ...p })));
    },
    async getManifest(id) {
      return (manifests.get(id) || []).map((p) => ({ ...p }));
    },
  };
}

module.exports = { firestoreDocumentStore, memoryDocumentStore, MANIFEST_CHUNK };
