import { reactive } from 'vue';
import { cloudRequest } from './api';

export const account = reactive({ loaded: false, version: 0, settings: {}, error: '' });

let pending = null;
let timer = null;
let saving = null;

export async function loadSettings() {
  try {
    const r = await cloudRequest('/api/settings');
    account.version = r.version;
    account.settings = r.settings || {};
    account.error = '';
  } catch (e) {
    // 503/404 mean Firestore is not set up; the app still works without sync.
    account.error = e.status === 404 ? 'Settings sync is not enabled on the backend' : e.message;
  }
  account.loaded = true;
  return account.settings;
}

function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

async function flush() {
  if (!pending) return;
  const patch = pending;
  pending = null;
  const attempt = async () => {
    const next = merge(account.settings, patch);
    const r = await cloudRequest('/api/settings', { method: 'PUT', body: { baseVersion: account.version, settings: next } });
    account.settings = next;
    account.version = r.version;
  };
  try {
    await attempt();
  } catch (e) {
    if (e.status !== 409) {
      account.error = e.message;
      return;
    }
    // Another browser saved first: reload, reapply only this change, retry once.
    await loadSettings();
    await attempt().catch((err) => {
      account.error = err.message;
    });
  }
}

// Debounced so typing or toggling does not write to Firestore on every change.
export function updateSettings(patch, delay = 1500) {
  pending = merge(pending || {}, patch);
  account.settings = merge(account.settings, patch);
  clearTimeout(timer);
  timer = setTimeout(() => {
    saving = flush();
  }, delay);
}

export async function flushSettings() {
  clearTimeout(timer);
  await (saving || Promise.resolve());
  await flush();
}

const draftVersions = new Map();

export const drafts = {
  async list() {
    return (await cloudRequest('/api/drafts')).drafts;
  },
  async get(id) {
    const d = await cloudRequest(`/api/drafts/${encodeURIComponent(id)}`);
    draftVersions.set(id, d.version);
    return d;
  },
  async save(id, kind, key, title, data) {
    try {
      const r = await cloudRequest(`/api/drafts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: { baseVersion: draftVersions.get(id) || 0, kind, key, title, data },
      });
      draftVersions.set(id, r.version);
      return r;
    } catch (e) {
      if (e.status === 409) e.message = 'This draft was changed in another browser; reload it before saving.';
      throw e;
    }
  },
  async remove(id) {
    draftVersions.delete(id);
    return cloudRequest(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};

export function draftIdFor(kind, key) {
  const safe = Array.from(new TextEncoder().encode(String(key)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 100);
  return `${kind}-${safe}`;
}
