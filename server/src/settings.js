'use strict';

const SCHEMA_VERSION = 1;
const MAX_SETTINGS_BYTES = 200 * 1024;
// Firestore's document limit is 1 MiB; keep headroom for the other fields.
const MAX_DRAFT_BYTES = 900 * 1024;
const DRAFT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const DRAFT_KINDS = new Set(['series', 'chapter', 'import', 'operation']);
const SECRET_KEYS = /^(pat|token|password|secret|webhook|discordwebhook|accesskey|imageaccesskey)$/i;

class SettingsError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Removes credential-like keys and prototype-polluting keys at any depth.
function scrub(value, depth = 0) {
  if (depth > 20) throw new SettingsError(400, 'Settings are nested too deeply');
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || SECRET_KEYS.test(k)) continue;
    out[k] = scrub(v, depth + 1);
  }
  return out;
}

// Older settings documents are upgraded here when SCHEMA_VERSION increases.
function migrate(doc) {
  return { ...doc, schema: SCHEMA_VERSION };
}

// Per-account settings and drafts in Firestore, reachable only through this
// backend (security rules deny all client access). Writes use optimistic
// versioning so a stale browser cannot silently overwrite newer data.
function createSettings({ db }) {
  const account = (uid) => db.collection('accounts').doc(uid);

  async function versionedWrite(ref, baseVersion, build) {
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists ? snap.data() : null;
      const currentVersion = current ? current.version : 0;
      if (baseVersion !== currentVersion) {
        throw new SettingsError(409, 'Changed in another session', { version: currentVersion, current });
      }
      const next = { ...build(current), version: currentVersion + 1, updatedAt: new Date().toISOString() };
      tx.set(ref, next);
      return next;
    });
  }

  function draftId(url) {
    const id = decodeURIComponent(url.pathname.slice('/api/drafts/'.length));
    if (!DRAFT_ID_RE.test(id)) throw new SettingsError(400, 'Invalid draft id');
    return id;
  }

  const routes = [
    ['GET', '/api/settings', async ({ claims }) => {
      const snap = await account(claims.uid).get();
      if (!snap.exists) return { version: 0, schema: SCHEMA_VERSION, settings: {} };
      const doc = migrate(snap.data());
      return { version: doc.version, schema: doc.schema, settings: doc.settings || {}, updatedAt: doc.updatedAt };
    }],
    ['PUT', '/api/settings', async ({ claims, body }) => {
      const b = await body();
      if (!Number.isInteger(b.baseVersion) || !isPlainObject(b.settings)) {
        throw new SettingsError(400, 'baseVersion and settings are required');
      }
      const settings = scrub(b.settings);
      if (Buffer.byteLength(JSON.stringify(settings)) > MAX_SETTINGS_BYTES) throw new SettingsError(413, 'Settings too large');
      const next = await versionedWrite(account(claims.uid), b.baseVersion, () => ({ schema: SCHEMA_VERSION, settings }));
      return { version: next.version, updatedAt: next.updatedAt };
    }],
    ['GET', '/api/drafts', async ({ claims }) => {
      const snap = await account(claims.uid).collection('drafts').select('kind', 'key', 'title', 'version', 'updatedAt').get();
      return { drafts: snap.docs.map((d) => ({ id: d.id, ...d.data() })) };
    }],
    ['GET', /^\/api\/drafts\/[^/]+$/, async ({ claims, url }) => {
      const snap = await account(claims.uid).collection('drafts').doc(draftId(url)).get();
      if (!snap.exists) throw new SettingsError(404, 'Draft not found');
      const d = snap.data();
      return { id: snap.id, ...d, data: JSON.parse(d.data) };
    }],
    ['PUT', /^\/api\/drafts\/[^/]+$/, async ({ claims, url, body }) => {
      const id = draftId(url);
      const b = await body();
      if (!Number.isInteger(b.baseVersion) || !DRAFT_KINDS.has(b.kind)) throw new SettingsError(400, 'baseVersion and a valid kind are required');
      const data = JSON.stringify(scrub(b.data === undefined ? null : b.data));
      if (Buffer.byteLength(data) > MAX_DRAFT_BYTES) throw new SettingsError(413, 'Draft too large; save the series instead');
      const next = await versionedWrite(account(claims.uid).collection('drafts').doc(id), b.baseVersion, () => ({
        kind: b.kind,
        key: String(b.key || '').slice(0, 512),
        title: String(b.title || '').slice(0, 512),
        data,
      }));
      return { id, version: next.version, updatedAt: next.updatedAt };
    }],
    ['DELETE', /^\/api\/drafts\/[^/]+$/, async ({ claims, url }) => {
      await account(claims.uid).collection('drafts').doc(draftId(url)).delete();
      return { deleted: true };
    }],
  ];

  return { routes };
}

module.exports = { createSettings, scrub, SettingsError, SCHEMA_VERSION };
