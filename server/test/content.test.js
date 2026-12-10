'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp, HttpError, isCode } = require('../src/app');
const { loadConfig } = require('../src/config');
const { memoryAliasStore, aliasResolver } = require('../src/aliases');
const { createContent, memoryContentStore } = require('../src/content');
const { strictBucket } = require('./fixtures/strictBucket');

const KEY = 'test-image-key-0123456789';
const APP = 'https://facaccimo-and-imgs-52763.web.app';
const JPEG = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag.padEnd(16, '.'))]);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const md5 = (b) => crypto.createHash('md5').update(b).digest('base64');
const claim = (path, body) => ({ path, sha256: sha(body), md5: md5(body), size: body.length });

async function start({ documentsAt = async () => [] } = {}) {
  const config = loadConfig({ IMAGE_BUCKET: 'b', IMAGE_ACCESS_KEY: KEY, ADMIN_UIDS: 'owner', APP_ORIGINS: APP, SIGNED_URLS: '1', FIRESTORE_ENABLED: '1' });
  const bucket = strictBucket();
  const aliasStore = memoryAliasStore();
  const aliases = aliasResolver(aliasStore);
  const store = memoryContentStore();
  const documents = { documentsAt, index: async (p) => ({ indexed: p }), onMove: async () => {}, markDeleted: async () => {} };
  const content = createContent({ bucket, store, aliases, documents, isCode, HttpError });
  const handler = createApp({ config, bucket, aliases, documents, content, verifyIdToken: async () => ({ uid: 'owner' }), log: { error() {} } });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, { method, headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json', Origin: APP }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const img = async (p) => {
    const res = await fetch(`${base}/img/${p.split('/').map(encodeURIComponent).join('/')}`, { headers: { Authorization: `Bearer ${KEY}` } });
    return res.status === 200 ? Buffer.from(await res.arrayBuffer()).toString().slice(4) : res.status;
  };
  return { server, bucket, aliasStore, store, api, img };
}

test('identical content is stored once and served at every logical path, repeated pages included', async (t) => {
  const { server, bucket, api, img, aliasStore } = await start();
  t.after(() => server.close());
  const credits = JPEG('credits');
  bucket.put('manga/A/1/99.jpg', credits);
  // A claim that does not match the stored object is refused.
  const bad = await api('/api/content/record', 'POST', { items: [{ ...claim('manga/A/1/99.jpg', credits), md5: md5(JPEG('other')) }] });
  assert.strictEqual(bad.data.results[0].ok, false);
  assert.strictEqual((await api('/api/content/lookup', 'POST', { items: [claim('', credits)] })).data.found[sha(credits)], undefined);
  assert.strictEqual((await api('/api/content/record', 'POST', { items: [claim('manga/A/1/99.jpg', credits)] })).data.results[0].ok, true);
  const found = (await api('/api/content/lookup', 'POST', { items: [claim('', credits)] })).data.found[sha(credits)];
  assert.strictEqual(found.path, 'manga/A/1/99.jpg');
  // The same credits page in 100 chapters of another manga, under other names: one stored object.
  for (let ch = 1; ch <= 100; ch++) {
    const r = await api('/api/content/link', 'POST', { to: `manga/B/${ch}/credits-${ch}.jpg`, ...claim('', credits) });
    assert.strictEqual(r.data.status, 'linked');
  }
  assert.strictEqual([...bucket.objects.keys()].length, 1);
  assert.strictEqual(await img('manga/B/57/credits-57.jpg'), 'credits.........');
  // Linked files are listed where they were placed.
  const list = (await api('/api/objects?prefix=' + encodeURIComponent('manga/B/3/'))).data;
  assert.deepStrictEqual(list.files.map((f) => [f.path, f.link]), [['manga/B/3/credits-3.jpg', 'manga/A/1/99.jpg']]);
  assert.strictEqual((await api('/api/objects?prefix=' + encodeURIComponent('manga/B/'))).data.folders.length, 100);
  // The shared object cannot be deleted while links reach it.
  assert.strictEqual((await api('/api/objects?path=' + encodeURIComponent('manga/A/1/99.jpg'), 'DELETE')).status, 409);
  // Deleting a link removes only that logical file.
  assert.strictEqual((await api('/api/objects?path=' + encodeURIComponent('manga/B/1/credits-1.jpg'), 'DELETE')).data.link, true);
  assert.ok(bucket.objects.has('manga/A/1/99.jpg'));
  assert.strictEqual(await aliasStore.get('manga/B/1/credits-1.jpg'), null);
  // Moving a linked file links its new path and keeps the old URL working.
  assert.strictEqual((await api('/api/objects/move', 'POST', { from: 'manga/B/2/credits-2.jpg', to: 'manga/C/credits.jpg' })).data.linked, 'manga/A/1/99.jpg');
  assert.strictEqual(await img('manga/C/credits.jpg'), 'credits.........');
  assert.strictEqual(await img('manga/B/2/credits-2.jpg'), 'credits.........');
});

test('links never overwrite different content and are safe under concurrent requests', async (t) => {
  const { server, bucket, api } = await start();
  t.after(() => server.close());
  const a = JPEG('a');
  bucket.put('manga/A/1.jpg', a);
  await api('/api/content/record', 'POST', { items: [claim('manga/A/1.jpg', a)] });
  bucket.put('manga/B/1.jpg', JPEG('different'));
  assert.strictEqual((await api('/api/content/link', 'POST', { to: 'manga/B/1.jpg', ...claim('', a) })).status, 409);
  bucket.put('manga/C/1.jpg', a);
  assert.strictEqual((await api('/api/content/link', 'POST', { to: 'manga/C/1.jpg', ...claim('', a) })).data.status, 'same');
  const both = await Promise.all([1, 2, 3].map(() => api('/api/content/link', 'POST', { to: 'manga/D/1.jpg', ...claim('', a) })));
  assert.deepStrictEqual(both.map((r) => r.data.target), ['manga/A/1.jpg', 'manga/A/1.jpg', 'manga/A/1.jpg']);
  // Unknown content cannot be linked.
  assert.strictEqual((await api('/api/content/link', 'POST', { to: 'manga/E/1.jpg', ...claim('', JPEG('nope')) })).status, 404);
});

test('stale index entries are dropped when objects are replaced or deleted outside the app', async (t) => {
  const { server, bucket, api, store } = await start();
  t.after(() => server.close());
  const a = JPEG('a');
  bucket.put('manga/A/1.jpg', a);
  await api('/api/content/record', 'POST', { items: [claim('manga/A/1.jpg', a)] });
  bucket.put('manga/A/1.jpg', JPEG('replaced externally'));
  assert.deepStrictEqual((await api('/api/content/lookup', 'POST', { items: [claim('', a)] })).data.found, {});
  assert.strictEqual(store.content.has(sha(a)), false);
  bucket.put('manga/A/2.jpg', a);
  await api('/api/content/record', 'POST', { items: [claim('manga/A/2.jpg', a)] });
  bucket.objects.delete('manga/A/2.jpg');
  assert.strictEqual((await api('/api/content/link', 'POST', { to: 'manga/X/1.jpg', ...claim('', a) })).status, 404);
});

test('legacy objects are indexed incrementally and duplicates consolidated without breaking URLs', async (t) => {
  const docs = new Set(['manga/Z/book.cbz']);
  const { server, bucket, api, img, aliasStore } = await start({ documentsAt: async (p) => (docs.has(p) ? [{ id: 'DOC1' }] : []) });
  t.after(() => server.close());
  const page = JPEG('page');
  bucket.put('manga/1/001.webp', page);
  bucket.put('manga/Tensei/1/001.webp', page);
  bucket.put('manga/Tensei/1/002.webp', JPEG('unique'));
  bucket.put('manga/Z/book.cbz', JPEG('zip'));
  bucket.put('manga/Z/copy.cbz', JPEG('zip'));
  // An earlier move left an alias pointing at one copy.
  await aliasStore.recordMove([{ from: 'manga/old/001.webp', to: 'manga/1/001.webp' }]);
  let token = null;
  let hashed = 0;
  do {
    const r = (await api('/api/content/scan', 'POST', { prefix: 'manga/', pageToken: token })).data;
    hashed += r.hashed;
    token = r.nextPageToken;
  } while (token);
  assert.strictEqual(hashed, 5);
  const again = (await api('/api/content/scan', 'POST', { prefix: 'manga/' })).data;
  assert.deepStrictEqual([again.hashed, again.skipped], [0, 5]);
  const groups = (await api('/api/content/duplicates')).data.groups;
  assert.deepStrictEqual(groups.map((g) => g.copies.map((c) => c.path).sort()).sort(), [['manga/1/001.webp', 'manga/Tensei/1/001.webp'], ['manga/Z/book.cbz', 'manga/Z/copy.cbz']]);

  const g = groups.find((x) => x.copies.some((c) => c.path === 'manga/1/001.webp'));
  const dry = (await api('/api/content/consolidate', 'POST', { sha256: g.sha256, keep: 'manga/Tensei/1/001.webp', remove: ['manga/1/001.webp'] })).data;
  assert.strictEqual(dry.dryRun, true);
  assert.deepStrictEqual(dry.plan.map((p) => [p.path, p.ok, p.links]), [['manga/1/001.webp', true, 1]]);
  assert.ok(bucket.objects.has('manga/1/001.webp'));
  const real = (await api('/api/content/consolidate', 'POST', { sha256: g.sha256, keep: 'manga/Tensei/1/001.webp', remove: ['manga/1/001.webp'], dryRun: false })).data;
  assert.deepStrictEqual(real.consolidated, ['manga/1/001.webp']);
  assert.strictEqual(bucket.objects.has('manga/1/001.webp'), false);
  // Every published URL still shows the same page: the removed copy's and the older moved path.
  assert.strictEqual(await img('manga/1/001.webp'), 'page............');
  assert.strictEqual(await img('manga/old/001.webp'), 'page............');
  assert.strictEqual(await aliasStore.get('manga/old/001.webp'), 'manga/Tensei/1/001.webp');
  assert.strictEqual((await api('/api/objects?path=' + encodeURIComponent('manga/Tensei/1/001.webp'), 'DELETE')).status, 409);
  // A copy with a native document index is never consolidated away.
  const z = groups.find((x) => x.copies.some((c) => c.path === 'manga/Z/book.cbz'));
  const zr = (await api('/api/content/consolidate', 'POST', { sha256: z.sha256, keep: 'manga/Z/copy.cbz', remove: ['manga/Z/book.cbz'], dryRun: false })).data;
  assert.deepStrictEqual(zr.consolidated, []);
  assert.match(zr.plan[0].reasons[0], /native document index/);
  assert.ok(bucket.objects.has('manga/Z/book.cbz'));
  // Indexing a linked archive reuses the stored document.
  await api('/api/content/record', 'POST', { items: [claim('manga/Z/book.cbz', JPEG('zip'))] });
  await api('/api/content/link', 'POST', { to: 'manga/Y/same.cbz', ...claim('', JPEG('zip')) });
  const idx = (await api('/api/documents', 'POST', { path: 'manga/Y/same.cbz' })).data;
  assert.match(idx.indexed, /^manga\/Z\//);
});
