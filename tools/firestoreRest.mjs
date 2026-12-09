// Minimal Firestore REST client for the document store, authenticated with
// the user's own gcloud token (no service account key). Implements the same
// interface as server/src/documents/store.js.

const MANIFEST_CHUNK = 1000;

export function encode(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encode(x)])) } };
}

export function decode(v) {
  if (!v || 'nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, decode(x)]));
  return null;
}

export function restDocumentStore({ project, request }) {
  const root = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents`;
  const call = async (url, init = {}) => {
    const res = await request(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}) } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Firestore ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  };
  const fromDoc = (d) => (d && d.fields ? decode({ mapValue: { fields: d.fields } }) : null);
  const write = (path, data) => call(`${root}/${path}`, { method: 'PATCH', body: JSON.stringify({ fields: encode(data).mapValue.fields }) });
  return {
    async get(id) {
      return fromDoc(await call(`${root}/documents/${encodeURIComponent(id)}`));
    },
    async findByPath(path) {
      const body = { structuredQuery: { from: [{ collectionId: 'documents' }], where: { fieldFilter: { field: { fieldPath: 'path' }, op: 'EQUAL', value: { stringValue: path } } }, limit: 5 } };
      const rows = (await call(`${root}:runQuery`, { method: 'POST', body: JSON.stringify(body) })) || [];
      return rows.filter((r) => r.document).map((r) => fromDoc(r.document)).filter((d) => d.status !== 'deleted');
    },
    async put(record) {
      await write(`documents/${encodeURIComponent(record.id)}`, record);
    },
    async update(id, fields) {
      const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      await call(`${root}/documents/${encodeURIComponent(id)}?${mask}`, { method: 'PATCH', body: JSON.stringify({ fields: encode(fields).mapValue.fields }) });
    },
    async putManifest(id, pages) {
      for (let i = 0; i * MANIFEST_CHUNK < pages.length; i++) {
        await write(`documents/${encodeURIComponent(id)}/manifest/${String(i).padStart(4, '0')}`, { pages: pages.slice(i * MANIFEST_CHUNK, (i + 1) * MANIFEST_CHUNK) });
      }
    },
    async getManifest(id) {
      const out = [];
      let token = '';
      do {
        const r = await call(`${root}/documents/${encodeURIComponent(id)}/manifest?pageSize=100${token ? `&pageToken=${token}` : ''}`);
        for (const d of (r && r.documents) || []) out.push(...fromDoc(d).pages);
        token = (r && r.nextPageToken) || '';
      } while (token);
      return out;
    },
  };
}
