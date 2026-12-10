'use strict';

// Durable notification idempotency shared by all instances. A key is claimed
// with a create-only write; the claim records whether the message was sent.
// Webhook delivery cannot be exactly-once: after a network error or a 5xx
// Discord may or may not have posted, so such keys are kept as 'uncertain'
// and never re-sent automatically.

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_MS = 2 * 60 * 1000;

function memoryDeliveryStore(now = Date.now) {
  const rows = new Map();
  return {
    async claim(key) {
      const r = rows.get(key);
      if (r && r.expiresAt > now() && !(r.state === 'sending' && now() - r.at > STALE_MS)) return r.state;
      rows.set(key, { state: 'sending', at: now(), expiresAt: now() + RETENTION_MS });
      return null;
    },
    async finish(key, state) {
      if (state === 'released') rows.delete(key);
      else rows.set(key, { state, at: now(), expiresAt: now() + RETENTION_MS });
    },
  };
}

function firestoreDeliveryStore(db, now = Date.now) {
  const col = db.collection('discordDeliveries');
  // Firestore document IDs cannot contain '/'.
  const ref = (key) => col.doc(Buffer.from(key).toString('base64url').slice(0, 1400));
  return {
    // Returns null when this caller now owns the key, otherwise the existing state.
    async claim(key) {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref(key));
        const r = snap.exists ? snap.data() : null;
        const t = now();
        if (r && r.expiresAt.toMillis() > t && !(r.state === 'sending' && t - r.at.toMillis() > STALE_MS)) return r.state;
        tx.set(ref(key), { state: 'sending', at: new Date(t), expiresAt: new Date(t + RETENTION_MS) });
        return null;
      });
    },
    async finish(key, state) {
      if (state === 'released') return ref(key).delete();
      return ref(key).set({ state, at: new Date(now()), expiresAt: new Date(now() + RETENTION_MS) });
    },
  };
}

module.exports = { memoryDeliveryStore, firestoreDeliveryStore, RETENTION_MS, STALE_MS };
