import { idToken } from './auth';

export const backendUrl = (process.env.VUE_APP_BACKEND_URL || '').replace(/\/+$/, '');

export class CloudApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// Calls the management API with the signed-in user's Firebase ID token.
// A 401 is retried once with a refreshed token, since tokens expire hourly.
export async function cloudRequest(path, { method = 'GET', body, query, signal } = {}) {
  const url = new URL(backendUrl + path);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await idToken(attempt > 0);
    const res = await fetch(url, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && attempt === 0) continue;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new CloudApiError(res.status, data.error || `Request failed (${res.status})`, data);
    return data;
  }
}

export function documentPageUrl(id, page) {
  return `${backendUrl}/doc/${encodeURIComponent(id)}/${page}`;
}

// Owner-only preview of a document page (thumbnails in the browser).
export async function documentPagePreview(id, page, { signal } = {}) {
  const token = await idToken();
  const res = await fetch(`${backendUrl}/api/documents/${encodeURIComponent(id)}/pages/${page}`, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!res.ok) throw new CloudApiError(res.status, `Page ${page} failed (${res.status})`);
  return res.blob();
}

export function gatewayUrl(objectPath) {
  return `${backendUrl}/img/${objectPath.split('/').map(encodeURIComponent).join('/')}`;
}

export const cloudApi = {
  me: () => cloudRequest('/api/me'),
  list: (prefix, opts = {}) => cloudRequest('/api/objects', { query: { prefix, ...opts } }),
  meta: (path) => cloudRequest('/api/objects/meta', { query: { path } }),
  startUpload: (file) => cloudRequest('/api/uploads', { method: 'POST', body: file }),
  verifyUpload: (path, md5) => cloudRequest('/api/uploads/verify', { method: 'POST', body: { path, md5 } }),
  sign: (paths) => cloudRequest('/api/objects/sign', { method: 'POST', body: { paths } }),
  copy: (from, to, opts = {}) => cloudRequest('/api/objects/copy', { method: 'POST', body: { from, to, ...opts } }),
  move: (from, to, opts = {}) => cloudRequest('/api/objects/move', { method: 'POST', body: { from, to, ...opts } }),
  remove: (path, generation, force = false) => cloudRequest('/api/objects', { method: 'DELETE', query: { path, generation, force: force ? '1' : undefined } }),
  aliases: (path) => cloudRequest('/api/aliases', { query: { path } }),
  resolveAliases: (paths) => cloudRequest('/api/aliases/resolve', { method: 'POST', body: { paths } }),
  createFolder: (path) => cloudRequest('/api/folders', { method: 'POST', body: { path } }),
  indexDocument: (path, render) => cloudRequest('/api/documents', { method: 'POST', body: { path, render } }),
  documents: (query) => cloudRequest('/api/documents', { query }),
  document: (id) => cloudRequest(`/api/documents/${encodeURIComponent(id)}`),
  reindexDocument: (id, opts = {}) => cloudRequest(`/api/documents/${encodeURIComponent(id)}/reindex`, { method: 'POST', body: opts }),
  extractDocument: (id, folder) => cloudRequest(`/api/documents/${encodeURIComponent(id)}/extract`, { method: 'POST', body: { folder } }),
  clearDocumentCache: (id) => cloudRequest(`/api/documents/${encodeURIComponent(id)}/cache`, { method: 'DELETE' }),
  originalDocument: (id) => cloudRequest(`/api/documents/${encodeURIComponent(id)}/original`),
  syncDocuments: (prefix) => cloudRequest('/api/documents/sync', { query: { prefix } }),
  documentStats: () => cloudRequest('/api/documents/stats'),
  contentLookup: (items) => cloudRequest('/api/content/lookup', { method: 'POST', body: { items } }),
  contentRecord: (items) => cloudRequest('/api/content/record', { method: 'POST', body: { items } }),
  contentLink: (link) => cloudRequest('/api/content/link', { method: 'POST', body: link }),
  contentScan: (prefix, pageToken) => cloudRequest('/api/content/scan', { method: 'POST', body: { prefix, pageToken } }),
  contentDuplicates: (after) => cloudRequest('/api/content/duplicates', { query: { after: after || undefined } }),
  contentConsolidate: (req) => cloudRequest('/api/content/consolidate', { method: 'POST', body: req }),
  search: (prefix, q, pageToken, opts = {}) => cloudRequest('/api/search', { query: { prefix, q, pageToken }, signal: opts.signal }),
};
