'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { safeObjectPath, matchesAnyKey } = require('../src/security');

const KEY = 'test-image-key-0123456789';
const OLD_KEY = 'old-image-key-0123456789';
const APP = 'https://facaccimo-and-imgs-52763.web.app';

function fakeBucket(objects) {
  const calls = [];
  const notFound = () => Object.assign(new Error('nf'), { code: 404 });
  const file = (name) => ({
    name,
    async getMetadata() {
      calls.push(['getMetadata', name]);
      if (!objects[name]) throw notFound();
      return [objects[name].meta];
    },
    createReadStream() {
      return Readable.from([objects[name].body]);
    },
    async createResumableUpload(opts) {
      calls.push(['resumable', name, opts]);
      return [`https://storage.googleapis.com/upload/session/${encodeURIComponent(name)}`];
    },
    async delete(opts) {
      calls.push(['delete', name, opts]);
      if (!objects[name]) throw notFound();
      delete objects[name];
    },
    async copy(dest, opts) {
      calls.push(['copy', name, dest.name, opts]);
      if (objects[dest.name] && opts.preconditionOpts) throw Object.assign(new Error('pf'), { code: 412 });
      objects[dest.name] = objects[name];
    },
    async move(dest, opts) {
      calls.push(['move', name, dest, opts]);
      objects[dest] = objects[name];
      delete objects[name];
    },
  });
  return {
    calls,
    objects,
    file,
    async getFiles(opts) {
      calls.push(['getFiles', opts]);
      const names = Object.keys(objects).filter((n) => n.startsWith(opts.prefix));
      const folders = new Set();
      const files = [];
      for (const n of names) {
        const rest = n.slice(opts.prefix.length);
        if (opts.delimiter && rest.includes('/')) folders.add(opts.prefix + rest.split('/')[0] + '/');
        else files.push({ name: n, metadata: objects[n].meta });
      }
      return [files, null, { prefixes: [...folders] }];
    },
  };
}

function image(body, contentType = 'image/jpeg') {
  return {
    body: Buffer.from(body),
    meta: { contentType, size: String(body.length), md5Hash: 'abc', generation: '7', updated: '2026-01-01T00:00:00Z' },
  };
}

async function start(overrides = {}) {
  const config = loadConfig({
    IMAGE_BUCKET: 'b',
    IMAGE_ACCESS_KEY: KEY,
    IMAGE_ACCESS_KEY_PREVIOUS: OLD_KEY,
    ADMIN_UIDS: 'u1',
    APP_ORIGINS: APP,
    AUTH_FAILURES_PER_MINUTE: '5',
    ...overrides.env,
  });
  const bucket = fakeBucket(
    overrides.objects || {
      'manga/One/ch1/001.jpg': image('jpegdata'),
      'manga/One/ch1/page.html': image('<script>', 'text/html'),
      'private/secret.jpg': image('nope'),
    }
  );
  const tokens = {
    good: { uid: 'u1', email: 'owner@example.com', email_verified: true },
    unverified: { uid: 'u2', email: 'owner@example.com', email_verified: false },
    stranger: { uid: 'u3', email: 'x@example.com', email_verified: true },
  };
  const handler = createApp({
    config,
    bucket,
    verifyIdToken: async (t) => {
      if (!tokens[t]) throw new Error('expired');
      return tokens[t];
    },
    log: { error() {} },
  });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (path, opts = {}) => fetch(base + path, opts);
  return { server, bucket, req };
}

test('config requires keys of at least 16 characters', () => {
  assert.deepStrictEqual(loadConfig({ IMAGE_ACCESS_KEY: 'short' }).imageKeys, []);
  assert.strictEqual(loadConfig({ IMAGE_PREFIX: '/x' }).imagePrefix, 'x/');
});

test('safeObjectPath rejects traversal and paths outside the prefix', () => {
  const p = 'manga/';
  assert.strictEqual(safeObjectPath('manga/a/1.jpg', p), 'manga/a/1.jpg');
  assert.strictEqual(safeObjectPath('manga/a/', p), 'manga/a/');
  assert.strictEqual(safeObjectPath('manga/ä 漫画/1.webp', p), 'manga/ä 漫画/1.webp');
  for (const bad of ['manga/../x', 'manga/./x', 'manga//x', '/manga/x', 'other/x', 'manga\\x', 'manga/a\u0000', 'mangax/1', '', null]) {
    assert.strictEqual(safeObjectPath(bad, p), null, String(bad));
  }
});

test('matchesAnyKey accepts current and previous keys only', () => {
  assert.ok(matchesAnyKey(KEY, [KEY, OLD_KEY]));
  assert.ok(matchesAnyKey(OLD_KEY, [KEY, OLD_KEY]));
  assert.ok(!matchesAnyKey('wrong', [KEY]));
  assert.ok(!matchesAnyKey('', [KEY]));
  assert.ok(!matchesAnyKey(KEY, []));
});

test('gateway', async (t) => {
  const { server, req } = await start();
  t.after(() => server.close());
  const auth = (k) => ({ headers: { Authorization: `Bearer ${k}` } });

  await t.test('serves an image with a valid key', async () => {
    const r = await req('/img/manga/One/ch1/001.jpg', auth(KEY));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-type'), 'image/jpeg');
    assert.strictEqual(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('cache-control'), /^private/);
    assert.strictEqual(await r.text(), 'jpegdata');
  });

  await t.test('accepts the previous key during rotation', async () => {
    assert.strictEqual((await req('/img/manga/One/ch1/001.jpg', auth(OLD_KEY))).status, 200);
  });

  await t.test('rejects a missing, wrong, or query-string key', async () => {
    assert.strictEqual((await req('/img/manga/One/ch1/001.jpg')).status, 401);
    assert.strictEqual((await req('/img/manga/One/ch1/001.jpg', auth('wrong-key-wrong-key'))).status, 401);
    assert.strictEqual((await req(`/img/manga/One/ch1/001.jpg?key=${KEY}`)).status, 401);
  });

  await t.test('answers 304 for a matching ETag', async () => {
    const r = await req('/img/manga/One/ch1/001.jpg', { headers: { Authorization: `Bearer ${KEY}`, 'If-None-Match': '"abc"' } });
    assert.strictEqual(r.status, 304);
  });

  await t.test('never serves non-image objects or paths outside the prefix', async () => {
    assert.strictEqual((await req('/img/manga/One/ch1/page.html', auth(KEY))).status, 404);
    assert.strictEqual((await req('/img/private/secret.jpg', auth(KEY))).status, 400);
    assert.strictEqual((await req('/img/manga/One/%2E%2E/%2E%2E/private/secret.jpg', auth(KEY))).status, 400);
    assert.strictEqual((await req('/img/manga/missing.jpg', auth(KEY))).status, 404);
  });

  await t.test('is read-only', async () => {
    assert.strictEqual((await req('/img/manga/One/ch1/001.jpg', { method: 'DELETE', ...auth(KEY) })).status, 405);
  });

  await t.test('the image key grants no management access', async () => {
    assert.strictEqual((await req('/api/me', auth(KEY))).status, 401);
  });

  await t.test('sends CORS headers only to allowed origins', async () => {
    const ok = await req('/img/manga/One/ch1/001.jpg', { headers: { Authorization: `Bearer ${KEY}`, Origin: 'https://cubari.moe' } });
    assert.strictEqual(ok.headers.get('access-control-allow-origin'), 'https://cubari.moe');
    const other = await req('/img/manga/One/ch1/001.jpg', { headers: { Authorization: `Bearer ${KEY}`, Origin: 'https://evil.example' } });
    assert.strictEqual(other.headers.get('access-control-allow-origin'), null);
  });
});

test('gateway rate-limits repeated failures', async (t) => {
  const { server, req } = await start();
  t.after(() => server.close());
  for (let i = 0; i < 5; i++) await req('/img/manga/One/ch1/001.jpg', { headers: { Authorization: 'Bearer nope-nope-nope-nope' } });
  const r = await req('/img/manga/One/ch1/001.jpg', { headers: { Authorization: `Bearer ${KEY}` } });
  assert.strictEqual(r.status, 429);
});

test('gateway answers 503 when no key is configured', async (t) => {
  const { server, req } = await start({ env: { IMAGE_ACCESS_KEY: '', IMAGE_ACCESS_KEY_PREVIOUS: '' } });
  t.after(() => server.close());
  assert.strictEqual((await req('/img/manga/One/ch1/001.jpg')).status, 503);
});

test('management API', async (t) => {
  const { server, bucket, req } = await start();
  t.after(() => server.close());
  const as = (token, extra = {}) => ({ ...extra, headers: { Authorization: `Bearer ${token}`, Origin: APP, 'Content-Type': 'application/json', ...(extra.headers || {}) } });

  await t.test('authorizes only allowlisted, verified accounts', async () => {
    assert.strictEqual((await req('/api/me')).status, 401);
    assert.strictEqual((await req('/api/me', as('expired'))).status, 401);
    assert.strictEqual((await req('/api/me', as('unverified'))).status, 403);
    assert.strictEqual((await req('/api/me', as('stranger'))).status, 403);
    const r = await req('/api/me', as('good'));
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).uid, 'u1');
    assert.strictEqual(r.headers.get('access-control-allow-origin'), APP);
  });

  await t.test('lists folders and files', async () => {
    const root = await (await req('/api/objects?prefix=manga/', as('good'))).json();
    assert.deepStrictEqual(root.folders, ['manga/One/']);
    const ch = await (await req('/api/objects?prefix=manga/One/ch1/', as('good'))).json();
    assert.deepStrictEqual(ch.files.map((f) => f.path).sort(), ['manga/One/ch1/001.jpg', 'manga/One/ch1/page.html']);
    assert.strictEqual((await req('/api/objects?prefix=private/', as('good'))).status, 400);
  });

  await t.test('creates a resumable upload session that refuses overwrites by default', async () => {
    const body = { path: 'manga/One/ch2/001.webp', contentType: 'image/webp', size: 1000, sha256: 'a'.repeat(64) };
    const r = await req('/api/uploads', as('good', { method: 'POST', body: JSON.stringify(body) }));
    assert.strictEqual(r.status, 200);
    assert.match((await r.json()).uploadUrl, /^https:\/\/storage\.googleapis\.com\//);
    const call = bucket.calls.find((c) => c[0] === 'resumable');
    assert.deepStrictEqual(call[2].preconditionOpts, { ifGenerationMatch: 0 });
    assert.strictEqual(call[2].origin, APP);
  });

  await t.test('rejects bad uploads', async () => {
    const post = (b, headers) => req('/api/uploads', as('good', { method: 'POST', body: JSON.stringify(b), headers }));
    assert.strictEqual((await post({ path: 'manga/x.svg', contentType: 'image/svg+xml', size: 10 })).status, 415);
    assert.strictEqual((await post({ path: 'manga/x.jpg', contentType: 'image/jpeg', size: 999999999 })).status, 413);
    assert.strictEqual((await post({ path: '../x.jpg', contentType: 'image/jpeg', size: 10 })).status, 400);
    assert.strictEqual((await post({ path: 'manga/x.jpg', contentType: 'image/jpeg', size: 10 }, { Origin: 'https://evil.example' })).status, 403);
    const bad = await req('/api/uploads', as('good', { method: 'POST', body: '[1]' }));
    assert.strictEqual(bad.status, 400);
  });

  await t.test('copy refuses to overwrite and delete removes', async () => {
    const copy = (to) => req('/api/objects/copy', as('good', { method: 'POST', body: JSON.stringify({ from: 'manga/One/ch1/001.jpg', to }) }));
    assert.strictEqual((await copy('manga/One/ch1/002.jpg')).status, 200);
    // Same bytes again is a finished copy; different bytes at the destination are a conflict.
    assert.strictEqual((await copy('manga/One/ch1/002.jpg')).status, 200);
    bucket.objects['manga/One/ch1/002.jpg'] = { ...bucket.objects['manga/One/ch1/002.jpg'], meta: { ...bucket.objects['manga/One/ch1/002.jpg'].meta, md5Hash: 'other' } };
    assert.strictEqual((await copy('manga/One/ch1/002.jpg')).status, 409);
    assert.strictEqual((await req('/api/objects?path=manga/One/ch1/002.jpg', as('good', { method: 'DELETE' }))).status, 200);
    assert.strictEqual((await req('/api/objects?path=manga/One/ch1/002.jpg', as('good', { method: 'DELETE' }))).status, 404);
  });

  await t.test('verify removes objects that do not match the authorized upload', async () => {
    const r = await req('/api/uploads/verify', as('good', { method: 'POST', body: JSON.stringify({ path: 'manga/One/ch1/page.html' }) }));
    assert.strictEqual(r.status, 422);
    assert.ok(bucket.calls.some((c) => c[0] === 'delete' && c[1] === 'manga/One/ch1/page.html'));
  });

  await t.test('answers preflight for the app origin', async () => {
    const r = await req('/api/uploads', { method: 'OPTIONS', headers: { Origin: APP } });
    assert.strictEqual(r.status, 204);
    assert.strictEqual(r.headers.get('access-control-allow-origin'), APP);
  });
});

test('health endpoint answers on /health (Cloud Run reserves /healthz) and stays uncached', async (t) => {
  const { server, req } = await start();
  t.after(() => server.close());
  process.env.K_REVISION = 'facaccimo-backend-00042-abc';
  t.after(() => { delete process.env.K_REVISION; });
  const r = await req('/health');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  assert.deepStrictEqual(await r.json(), { ok: true, revision: 'facaccimo-backend-00042-abc' });
  assert.strictEqual((await req('/healthz')).status, 200);
  assert.strictEqual((await req('/health', { method: 'POST' })).status, 405);
});
