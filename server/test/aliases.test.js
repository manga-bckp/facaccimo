'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { memoryAliasStore, aliasResolver } = require('../src/aliases');

const KEY = 'test-image-key-0123456789';
const APP = 'https://facaccimo-and-imgs-52763.web.app';
const JPEG = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag.padEnd(16, '.'))]);

// Generation-aware bucket: preconditions fail with 412 like Cloud Storage.
function strictBucket() {
  const objects = new Map();
  let gen = 100;
  const fail = { delete: 0 };
  const md5 = (b) => crypto.createHash('md5').update(b).digest('base64');
  const put = (name, body, contentType = 'image/jpeg') => {
    const g = String(++gen);
    objects.set(name, { body, meta: { contentType, size: String(body.length), md5Hash: md5(body), generation: g, updated: new Date(gen * 1000).toISOString() } });
    return g;
  };
  const pre = (name, opts) => {
    const want = opts && opts.ifGenerationMatch;
    if (want === undefined) return;
    const cur = objects.get(name);
    if (String(want) === '0' ? !!cur : !cur || cur.meta.generation !== String(want)) throw Object.assign(new Error('412'), { code: 412 });
  };
  const nf = () => Object.assign(new Error('nf'), { code: 404 });
  const file = (name) => ({
    name,
    async getMetadata() {
      if (!objects.has(name)) throw nf();
      return [{ ...objects.get(name).meta }];
    },
    createReadStream: () => Readable.from([objects.get(name).body]),
    async getSignedUrl() {
      if (!objects.has(name)) throw nf();
      return [`https://storage.example/${encodeURIComponent(name)}?sig`];
    },
    async copy(dest, { preconditionOpts: p = {} } = {}) {
      const src = objects.get(name);
      if (!src) throw nf();
      if (p.ifSourceGenerationMatch && src.meta.generation !== String(p.ifSourceGenerationMatch)) throw Object.assign(new Error('412'), { code: 412 });
      pre(dest.name, p);
      put(dest.name, src.body, src.meta.contentType);
    },
    async delete(opts) {
      if (fail.delete > 0) {
        fail.delete--;
        throw new Error('network');
      }
      if (!objects.has(name)) throw nf();
      pre(name, opts);
      objects.delete(name);
    },
    async save(body, { contentType, preconditionOpts } = {}) {
      pre(name, preconditionOpts);
      put(name, Buffer.from(body), contentType);
    },
  });
  return {
    objects,
    put,
    fail,
    file,
    async getFiles({ prefix, delimiter, maxResults = 1000, pageToken }) {
      const names = [...objects.keys()].filter((n) => n.startsWith(prefix)).sort();
      const start = pageToken ? Number(pageToken) : 0;
      const folders = new Set();
      const files = [];
      let i = start;
      for (; i < names.length && files.length < maxResults; i++) {
        const rest = names[i].slice(prefix.length);
        if (delimiter && rest.includes('/')) folders.add(prefix + rest.split('/')[0] + '/');
        else files.push({ name: names[i], metadata: objects.get(names[i]).meta });
      }
      return [files, i < names.length ? { pageToken: String(i) } : null, { prefixes: [...folders] }];
    },
  };
}

async function start() {
  const config = loadConfig({ IMAGE_BUCKET: 'b', IMAGE_ACCESS_KEY: KEY, ADMIN_UIDS: 'owner', APP_ORIGINS: APP, SIGNED_URLS: '1' });
  const bucket = strictBucket();
  const store = memoryAliasStore();
  const handler = createApp({
    config,
    bucket,
    aliases: aliasResolver(store),
    verifyIdToken: async (t) => {
      if (t !== 'owner') throw new Error('bad');
      return { uid: 'owner' };
    },
    log: { error() {} },
  });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (path, method = 'GET', body) =>
    fetch(base + path, { method, headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json', Origin: APP }, body: body && JSON.stringify(body) });
  const img = (path, key = KEY) => fetch(`${base}/img/${path.split('/').map(encodeURIComponent).join('/')}`, { headers: { Authorization: `Bearer ${key}` } });
  const move = (from, to, extra = {}) => api('/api/objects/move', 'POST', { from, to, ...extra });
  return { server, bucket, store, api, img, move, base };
}

test('published URLs keep working after repeated file and folder moves', async (t) => {
  const { server, bucket, store, img, move, api, base } = await start();
  t.after(() => server.close());
  bucket.put('manga/Tusk/Chapter 1/01.jpg', JPEG('page1'));
  bucket.put('manga/Tusk/Chapter 1/02.jpg', JPEG('page2'));
  bucket.put('manga/Tusk/cover.jpg', JPEG('cover'));
  const published = ['manga/Tusk/Chapter 1/01.jpg', 'manga/Tusk/Chapter 1/02.jpg', 'manga/Tusk/cover.jpg'];
  const body = async (p) => (await (await img(p)).arrayBuffer()).byteLength && Buffer.from(await (await img(p)).arrayBuffer()).toString().slice(4);

  // Rename a page, then rename it again.
  assert.strictEqual((await move('manga/Tusk/Chapter 1/01.jpg', 'manga/Tusk/Chapter 1/001.jpg')).status, 200);
  assert.strictEqual((await move('manga/Tusk/Chapter 1/001.jpg', 'manga/Tusk/Chapter 1/0001 (2).jpg')).status, 200);
  // Rename the chapter folder, then the manga folder, object by object.
  for (const [from, to] of [
    ['manga/Tusk/Chapter 1/0001 (2).jpg', 'manga/Tusk/Ch 01/0001 (2).jpg'],
    ['manga/Tusk/Chapter 1/02.jpg', 'manga/Tusk/Ch 01/02.jpg'],
    ['manga/Tusk/Ch 01/0001 (2).jpg', 'manga/Tusk AU：オメガ/Ch 01/0001 (2).jpg'],
    ['manga/Tusk/Ch 01/02.jpg', 'manga/Tusk AU：オメガ/Ch 01/02.jpg'],
    ['manga/Tusk/cover.jpg', 'manga/Tusk AU：オメガ/cover.jpg'],
  ]) assert.strictEqual((await move(from, to)).status, 200, from);

  assert.strictEqual(await body(published[0]), 'page1...........');
  assert.strictEqual(await body(published[1]), 'page2...........');
  assert.strictEqual(await body(published[2]), 'cover...........');
  // Every alias is a single hop to the current object.
  for (const target of store.map.values()) assert.ok(bucket.objects.has(target), target);
  assert.strictEqual(store.map.get('manga/Tusk/Chapter 1/01.jpg'), 'manga/Tusk AU：オメガ/Ch 01/0001 (2).jpg');

  // Signed URLs resolve to the current object.
  const sign = await (await fetch(`${base}/img-sign`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [published[0]] }) })).json();
  assert.match(sign.urls[published[0]], /Tusk%20AU/);
  const owner = await (await api('/api/objects/sign', 'POST', { paths: [published[2]] })).json();
  assert.match(owner.urls[published[2]], /cover\.jpg/);

  // Moving back to an earlier path removes that alias instead of creating a cycle.
  assert.strictEqual((await move('manga/Tusk AU：オメガ/Ch 01/02.jpg', 'manga/Tusk/Chapter 1/02.jpg')).status, 200);
  assert.strictEqual(store.map.has('manga/Tusk/Chapter 1/02.jpg'), false);
  assert.strictEqual(store.map.get('manga/Tusk AU：オメガ/Ch 01/02.jpg'), 'manga/Tusk/Chapter 1/02.jpg');
  assert.strictEqual(await body(published[1]), 'page2...........');
  for (const [from, to] of store.map) assert.notStrictEqual(from, to);
});

test('an interrupted move is finished by repeating it, and nothing is lost', async (t) => {
  const { server, bucket, store, img, move } = await start();
  t.after(() => server.close());
  bucket.put('manga/A/1.jpg', JPEG('one'));
  bucket.fail.delete = 1;
  assert.strictEqual((await move('manga/A/1.jpg', 'manga/B/1.jpg')).status, 500);
  // Destination and alias exist; the source was kept.
  assert.ok(bucket.objects.has('manga/A/1.jpg') && bucket.objects.has('manga/B/1.jpg'));
  assert.strictEqual((await img('manga/A/1.jpg')).status, 200);
  const again = await move('manga/A/1.jpg', 'manga/B/1.jpg');
  assert.strictEqual(again.status, 200);
  assert.ok(!bucket.objects.has('manga/A/1.jpg'));
  const third = await (await move('manga/A/1.jpg', 'manga/B/1.jpg')).json();
  assert.strictEqual(third.resumed, true);
  assert.strictEqual(store.map.get('manga/A/1.jpg'), 'manga/B/1.jpg');
  assert.strictEqual((await img('manga/A/1.jpg')).status, 200);
});

test('moves detect conflicts and changed sources before touching anything', async (t) => {
  const { server, bucket, store, move } = await start();
  t.after(() => server.close());
  const g = bucket.put('manga/A/1.jpg', JPEG('one'));
  bucket.put('manga/B/1.jpg', JPEG('different'));
  assert.strictEqual((await move('manga/A/1.jpg', 'manga/B/1.jpg')).status, 409);
  assert.strictEqual((await move('manga/A/1.jpg', 'manga/C/1.jpg', { sourceGeneration: String(Number(g) + 50) })).status, 409);
  assert.ok(bucket.objects.has('manga/A/1.jpg'));
  assert.strictEqual(store.map.size, 0);
  assert.strictEqual((await move('manga/A/1.jpg', 'manga/B/1.jpg', { overwrite: true })).status, 200);
  assert.strictEqual(bucket.objects.get('manga/B/1.jpg').body.toString().slice(4, 7), 'one');
});

test('images reachable through earlier paths are protected from deletion', async (t) => {
  const { server, bucket, api, move } = await start();
  t.after(() => server.close());
  bucket.put('manga/A/1.jpg', JPEG('one'));
  await move('manga/A/1.jpg', 'manga/A/2.jpg');
  const info = await (await api('/api/aliases?path=' + encodeURIComponent('manga/A/2.jpg'))).json();
  assert.deepStrictEqual(info.aliases, ['manga/A/1.jpg']);
  const resolved = await (await api('/api/aliases/resolve', 'POST', { paths: ['manga/A/1.jpg', 'manga/A/9.jpg'] })).json();
  assert.deepStrictEqual(resolved.targets, { 'manga/A/1.jpg': 'manga/A/2.jpg' });
  assert.strictEqual((await api('/api/objects?path=manga/A/2.jpg', 'DELETE')).status, 409);
  assert.strictEqual((await api('/api/objects?path=manga/A/2.jpg&force=1', 'DELETE')).status, 200);
});

test('management routes reject the image key; gateway rejects owner tokens', async (t) => {
  const { server, bucket, base } = await start();
  t.after(() => server.close());
  bucket.put('manga/A/1.jpg', JPEG('one'));
  const r = await fetch(`${base}/api/aliases?path=manga/A/1.jpg`, { headers: { Authorization: `Bearer ${KEY}` } });
  assert.strictEqual(r.status, 401);
  const g = await fetch(`${base}/img/manga/A/1.jpg`, { headers: { Authorization: 'Bearer owner' } });
  assert.strictEqual(g.status, 401);
});

test('empty folders persist as hidden markers and search is paginated without gaps', async (t) => {
  const { server, bucket, api } = await start();
  t.after(() => server.close());
  assert.strictEqual((await api('/api/folders', 'POST', { path: 'manga/New Series' })).status, 200);
  assert.strictEqual((await api('/api/folders', 'POST', { path: 'manga/.git' })).status, 400);
  const root = await (await api('/api/objects?prefix=manga/')).json();
  assert.deepStrictEqual(root.folders, ['manga/New Series/']);
  const inside = await (await api('/api/objects?prefix=' + encodeURIComponent('manga/New Series/'))).json();
  assert.deepStrictEqual(inside.files, []);
  assert.strictEqual(inside.markers.length, 1);

  for (let s = 0; s < 61; s++) for (let p = 0; p < 100; p++) bucket.put(`manga/S${s}/Chapter ${p % 10}/${String(p).padStart(3, '0')}.jpg`, JPEG('x'));
  let token = '';
  let found = 0;
  let calls = 0;
  do {
    const r = await (await api(`/api/search?prefix=manga/&q=042.jpg${token ? '&pageToken=' + token : ''}`)).json();
    found += r.files.length;
    token = r.nextPageToken;
    calls++;
  } while (token);
  assert.strictEqual(found, 61);
  assert.ok(calls >= 2, 'large listings are split across requests');
  const folders = new Set();
  token = '';
  do {
    const r = await (await api(`/api/search?prefix=manga/&q=s60${token ? '&pageToken=' + token : ''}`)).json();
    r.folders.forEach((f) => folders.add(f));
    token = r.nextPageToken;
  } while (token);
  assert.deepStrictEqual([...folders], ['manga/S60/']);
});

test('a new object at a moved-away path never changes what the old URL shows', async (t) => {
  const { server, bucket, img, move, api } = await start();
  t.after(() => server.close());
  const text = async (p) => Buffer.from(await (await img(p)).arrayBuffer()).toString().slice(4).replace(/\.+$/, '');
  bucket.put('manga/A/01.jpg', JPEG('original'));
  assert.strictEqual((await move('manga/A/01.jpg', 'manga/B/01.jpg')).status, 200);

  // Uploading or copying something else to the old path is refused.
  const up = await api('/api/uploads', 'POST', { path: 'manga/A/01.jpg', size: 10, contentType: 'image/jpeg' });
  assert.strictEqual(up.status, 409);
  bucket.put('manga/C/other.jpg', JPEG('different'));
  assert.strictEqual((await api('/api/objects/copy', 'POST', { from: 'manga/C/other.jpg', to: 'manga/A/01.jpg' })).status, 409);
  assert.strictEqual((await move('manga/C/other.jpg', 'manga/A/01.jpg')).status, 409);

  // Even if bytes appear there by another route (e.g. a direct bucket upload),
  // the published URL keeps showing the moved image.
  bucket.put('manga/A/01.jpg', JPEG('intruder'));
  assert.strictEqual(await text('manga/A/01.jpg'), 'original');
  bucket.objects.delete('manga/A/01.jpg');

  // Explicit reclaim is the deliberate replacement: old URLs then show the new content.
  assert.strictEqual((await move('manga/C/other.jpg', 'manga/A/01.jpg', { reclaim: true })).status, 200);
  assert.strictEqual(await text('manga/A/01.jpg'), 'different');
  assert.strictEqual(await text('manga/B/01.jpg'), 'original');
});

test('moving back, concurrent moves and repeated recovery keep one consistent target', async (t) => {
  const { server, bucket, store, img, move } = await start();
  t.after(() => server.close());
  bucket.put('manga/X/1.jpg', JPEG('x'));
  assert.strictEqual((await move('manga/X/1.jpg', 'manga/Y/1.jpg')).status, 200);
  assert.strictEqual((await move('manga/Y/1.jpg', 'manga/X/1.jpg')).status, 200); // back: no reclaim needed
  assert.strictEqual(store.map.size, 1); // only Y -> X
  const results = await Promise.all([move('manga/X/1.jpg', 'manga/Z/1.jpg'), move('manga/X/1.jpg', 'manga/Z/1.jpg'), move('manga/X/1.jpg', 'manga/Z/1.jpg')]);
  assert.ok(results.every((r) => r.status === 200 || r.status === 409 || r.status === 404), results.map((r) => r.status).join());
  for (const p of ['manga/X/1.jpg', 'manga/Y/1.jpg', 'manga/Z/1.jpg']) assert.strictEqual((await img(p)).status, 200, p);
  assert.strictEqual([...bucket.objects.keys()].filter((k) => k.endsWith('1.jpg')).length, 1);
});
