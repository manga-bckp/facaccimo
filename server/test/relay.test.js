'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { createRelay, RELAY_HOSTS } = require('../src/relay');

const APP = 'https://app.example';

async function start(fetchImpl, opts = {}) {
  const config = loadConfig({ IMAGE_BUCKET: 'b', ADMIN_UIDS: 'u1', APP_ORIGINS: APP });
  const tokens = { good: { uid: 'u1' }, stranger: { uid: 'u3' } };
  const handler = createApp({
    config,
    bucket: {},
    verifyIdToken: async (t) => {
      if (!tokens[t]) throw new Error('expired');
      return tokens[t];
    },
    services: { relay: createRelay({ fetchImpl, ...opts }) },
    log: { error() {} },
  });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (url, token = 'good') => fetch(`${base}/api/relay?url=${encodeURIComponent(url)}`, {
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Origin: APP, Cookie: 'session=browser' },
  });
  return { server, get };
}

function upstream(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const r = routes[url];
    if (!r) return new Response('missing', { status: 404 });
    return typeof r === 'function' ? r(init) : new Response(r.body, { status: r.status || 200, headers: r.headers || {} });
  };
  return { impl, calls };
}

test('relay is owner-only and never calls upstream for others', async (t) => {
  const { impl, calls } = upstream({});
  const { server, get } = await start(impl);
  t.after(() => server.close());
  assert.strictEqual((await get('https://api.mangabaka.org/v2/series/1', null)).status, 401);
  assert.strictEqual((await get('https://api.mangabaka.org/v2/series/1', 'stranger')).status, 403);
  assert.strictEqual(calls.length, 0);
});

test('relays provider responses without forwarding browser credentials', async (t) => {
  const { impl, calls } = upstream({
    'https://api.mangadex.org/manga?title=x': { body: '{"data":[]}', headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' } },
    'https://api.mangabaka.org/v2/series/9': { status: 429, body: '{}', headers: { 'retry-after': '7', 'content-type': 'application/json' } },
  });
  const { server, get } = await start(impl);
  t.after(() => server.close());
  const ok = await get('https://api.mangadex.org/manga?title=x');
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(await ok.json(), { data: [] });
  assert.strictEqual(ok.headers.get('access-control-allow-origin'), APP);
  assert.strictEqual(ok.headers.get('set-cookie'), null);
  assert.strictEqual(ok.headers.get('content-security-policy'), "default-src 'none'");
  const sent = calls[0].init.headers;
  assert.deepStrictEqual(Object.keys(sent).sort(), ['Accept', 'User-Agent']);
  assert.strictEqual(calls[0].init.redirect, 'manual');
  const limited = await get('https://api.mangabaka.org/v2/series/9');
  assert.strictEqual(limited.status, 429);
  assert.strictEqual(limited.headers.get('retry-after'), '7');
});

test('refuses anything but https to an allowed host', async (t) => {
  const { impl, calls } = upstream({});
  const { server, get } = await start(impl);
  t.after(() => server.close());
  for (const bad of [
    'http://api.mangadex.org/manga',
    'https://example.com/',
    'https://evil.api.mangadex.org/',
    'https://api.mangadex.org.evil.com/',
    'https://user:pw@api.mangadex.org/',
    'https://api.mangadex.org:8443/',
    'https://169.254.169.254/computeMetadata/v1/',
    'https://localhost/',
    'https://api.github.com/user',
    'https://discord.com/api/webhooks/1/x',
    'file:///etc/passwd',
    'not a url',
  ]) {
    const r = await get(bad);
    assert.ok([400, 403].includes(r.status), `${bad} -> ${r.status}`);
  }
  assert.strictEqual(calls.length, 0);
});

test('follows redirects only to allowed hosts, with a limit', async (t) => {
  const redirect = (to) => () => new Response(null, { status: 302, headers: { location: to } });
  const { impl, calls } = upstream({
    'https://drive.google.com/uc?id=1': redirect('https://drive.usercontent.google.com/download?id=1'),
    'https://drive.usercontent.google.com/download?id=1': { body: 'img', headers: { 'content-type': 'image/jpeg' } },
    'https://i.imgur.com/a.jpg': redirect('http://169.254.169.254/'),
    'https://i.redd.it/1': redirect('https://i.redd.it/2'),
    'https://i.redd.it/2': redirect('https://i.redd.it/3'),
    'https://i.redd.it/3': redirect('https://i.redd.it/4'),
    'https://i.redd.it/4': redirect('https://i.redd.it/5'),
  });
  const { server, get } = await start(impl);
  t.after(() => server.close());
  const ok = await get('https://drive.google.com/uc?id=1');
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(await ok.text(), 'img');
  assert.strictEqual((await get('https://i.imgur.com/a.jpg')).status, 403);
  assert.ok(!calls.some((c) => c.url.includes('169.254')));
  assert.strictEqual((await get('https://i.redd.it/1')).status, 502);
});

test('caps response size and time', async (t) => {
  const big = new Uint8Array(17 * 1024 * 1024);
  const { impl } = upstream({
    'https://i.imgur.com/declared.jpg': { body: 'x', headers: { 'content-length': String(64 * 1024 * 1024) } },
    'https://i.imgur.com/streamed.jpg': { body: big },
    'https://i.imgur.com/slow.jpg': (init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    }),
  });
  const { server, get } = await start(impl, { timeoutMs: 100 });
  t.after(() => server.close());
  assert.strictEqual((await get('https://i.imgur.com/declared.jpg')).status, 502);
  assert.strictEqual((await get('https://i.imgur.com/streamed.jpg')).status, 502);
  assert.strictEqual((await get('https://i.imgur.com/slow.jpg')).status, 504);
});

test('relay hosts stay within the shared CORS allowlist', () => {
  const allowed = require(path.join(__dirname, '../../allowed-hosts.json'));
  for (const h of RELAY_HOSTS) assert.ok(allowed.includes(h), h);
  for (const h of ['api.github.com', 'github.com', 'discord.com']) assert.ok(!RELAY_HOSTS.has(h), h);
});
