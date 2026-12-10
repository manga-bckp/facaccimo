'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { SecretStore } = require('../src/secrets');
const { createGitHub } = require('../src/github');
const { createDiscord, validMessage } = require('../src/discord');
const { createSettings, scrub } = require('../src/settings');
const { sniffImageType, excludedPath, typeForName } = require('../src/security');

const PAT = 'ghp_' + 'a'.repeat(36);
const NEW_PAT = 'ghp_' + 'b'.repeat(36);
const APP = 'https://facaccimo-and-imgs-52763.web.app';

function fakeSecretClient() {
  const versions = [];
  return {
    versions,
    async accessSecretVersion() {
      const v = [...versions].reverse().find((x) => x.state === 'ENABLED');
      if (!v) throw Object.assign(new Error('none'), { code: 9 });
      return [{ payload: { data: v.data } }];
    },
    async addSecretVersion({ payload }) {
      const v = { name: `v${versions.length + 1}`, data: payload.data, state: 'ENABLED' };
      versions.push(v);
      return [v];
    },
    async listSecretVersions() {
      return [versions.filter((v) => v.state !== 'DESTROYED')];
    },
    async destroySecretVersion({ name }) {
      versions.find((v) => v.name === name).state = 'DESTROYED';
    },
  };
}

function memoryStore() {
  let value = null;
  return { read: async () => value, write: async (v) => { value = v; }, clear: async () => { value = null; } };
}

function githubFetch(log) {
  return async (url, opts = {}) => {
    log.push([opts.method || 'GET', url, opts.headers && opts.headers.Authorization]);
    const auth = (opts.headers && opts.headers.Authorization) || '';
    const valid = auth.includes(PAT) || auth.includes(NEW_PAT) || auth.startsWith('Basic ');
    const json = (status, body, headers = {}) => ({
      ok: status < 400,
      status,
      headers: new Headers(headers),
      json: async () => body,
      body: Readable.toWeb(Readable.from([Buffer.from(JSON.stringify(body))])),
    });
    if (!valid) return json(401, { message: 'Bad credentials' });
    if (url.endsWith('/user')) return json(200, { login: 'kana-shii', id: 12345 }, { 'x-oauth-scopes': 'repo' });
    if (url.startsWith('https://api.github.com/repos/kana-shii/local-manga')) {
      return json(200, { permissions: { pull: true, push: true } });
    }
    if (url.includes('/repos/someone/else')) return json(200, { permissions: { pull: true, push: false } });
    if (url.startsWith('https://github.com/')) return json(200, { git: true }, { 'content-type': 'application/x-git-upload-pack-advertisement' });
    return json(404, { message: 'Not Found' });
  };
}

async function start(services) {
  const config = loadConfig({ IMAGE_BUCKET: 'b', ADMIN_UIDS: 'owner', APP_ORIGINS: APP, IMAGE_ACCESS_KEY: 'k'.repeat(20) });
  const handler = createApp({
    config,
    bucket: { file: () => ({}) },
    verifyIdToken: async (t) => {
      if (t === 'owner') return { uid: 'owner' };
      if (t === 'other') return { uid: 'other', email: 'x@y.z', email_verified: true };
      throw new Error('bad');
    },
    services,
    log: { error() {} },
  });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (path, { token = 'owner', method = 'GET', body } = {}) =>
    fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, Origin: APP, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { server, req };
}

test('sniffImageType identifies real images and rejects disguised content', () => {
  const pad = (b) => Buffer.concat([Buffer.from(b), Buffer.alloc(16)]);
  assert.strictEqual(sniffImageType(pad([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.strictEqual(sniffImageType(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.strictEqual(sniffImageType(pad(Buffer.from('GIF89a'))), 'image/gif');
  assert.strictEqual(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.strictEqual(sniffImageType(Buffer.from('\0\0\0\x1cftypavif\0\0')), 'image/avif');
  assert.strictEqual(sniffImageType(pad(Buffer.from('<html><script>'))), null);
});

test('excludedPath and typeForName', () => {
  for (const p of ['manga/.git/config', 'manga/A/.github/x.png', 'manga/A/Thumbs.db', 'manga/A/desktop.ini', 'manga/A/.noxml', 'manga/A/.DS_Store']) {
    assert.ok(excludedPath(p), p);
  }
  assert.ok(!excludedPath('manga/CRUSH3D!!/Tape 1 - Stitches!!/01.jpg'));
  assert.strictEqual(typeForName('a/01.JPG'), 'image/jpeg');
  assert.strictEqual(typeForName('a/details.json'), null);
});

test('SecretStore keeps exactly one live version', async () => {
  const client = fakeSecretClient();
  const store = new SecretStore(client, 'p', 's', { cacheMs: 0 });
  assert.strictEqual(await store.read(), null);
  await store.write({ pat: PAT });
  await store.write({ pat: NEW_PAT });
  assert.deepStrictEqual(await store.read(), { pat: NEW_PAT });
  assert.deepStrictEqual(client.versions.map((v) => v.state), ['DESTROYED', 'ENABLED']);
  await store.clear();
  assert.strictEqual(await store.read(), null);
});

test('GitHub credential management', async (t) => {
  const log = [];
  const store = memoryStore();
  const github = createGitHub({ store, fetchImpl: githubFetch(log) });
  const { server, req } = await start({ github });
  t.after(() => server.close());

  await t.test('status before saving', async () => {
    assert.deepStrictEqual(await (await req('/api/github/status')).json(), { saved: false });
  });

  await t.test('unauthorized accounts cannot save or read', async () => {
    assert.strictEqual((await req('/api/github/credential', { token: 'other', method: 'PUT', body: { username: 'kana-shii', pat: PAT } })).status, 403);
    assert.strictEqual((await req('/api/github/status', { token: 'expired' })).status, 401);
  });

  await t.test('saves a validated token and never returns it', async () => {
    const r = await req('/api/github/credential', { method: 'PUT', body: { username: 'kana-shii', pat: PAT } });
    const text = await r.text();
    assert.strictEqual(r.status, 200);
    assert.ok(!text.includes(PAT));
    const status = await (await req('/api/github/status')).text();
    assert.ok(!status.includes(PAT));
    assert.strictEqual(JSON.parse(status).valid, true);
  });

  await t.test('commit e-mail falls back to the noreply address when the token cannot read e-mails', async () => {
    // The fake answers /user/emails with 404, as GitHub does without the "Email addresses" permission.
    const r = await req('/api/github/email');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { email: '12345+kana-shii@users.noreply.github.com' });
  });

  await t.test('an invalid replacement keeps the working token', async () => {
    const r = await req('/api/github/credential', { method: 'PUT', body: { username: 'kana-shii', pat: 'ghp_' + 'z'.repeat(36) } });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await store.read()).pat, PAT);
  });

  await t.test('a token for a different account is refused', async () => {
    const r = await req('/api/github/credential', { method: 'PUT', body: { username: 'someone', pat: NEW_PAT } });
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await store.read()).pat, PAT);
  });

  await t.test('git relay only reaches the three git endpoints of accessible repos', async () => {
    const ok = await req('/git/kana-shii/local-manga.git/info/refs?service=git-upload-pack');
    assert.strictEqual(ok.status, 200);
    const relayed = log.find((l) => l[1].startsWith('https://github.com/'));
    assert.strictEqual(relayed[1], 'https://github.com/kana-shii/local-manga.git/info/refs?service=git-upload-pack');
    assert.strictEqual((await req('/git/kana-shii/local-manga.git/objects/info/packs')).status, 404);
    assert.strictEqual((await req('/git/kana-shii/local-manga.git/info/refs?service=evil')).status, 400);
    assert.strictEqual((await req('/git/..%2F..%2Fx/y.git/info/refs?service=git-upload-pack')).status, 400);
    assert.strictEqual((await req('/git/someone/else.git/git-receive-pack', { method: 'POST' })).status, 403);
    assert.strictEqual((await req('/git/kana-shii/local-manga.git/info/refs?service=git-upload-pack', { token: 'other' })).status, 403);
  });

  await t.test('a valid replacement is stored server-side and survives new sessions', async () => {
    const r = await req('/api/github/credential', { method: 'PUT', body: { username: 'kana-shii', pat: NEW_PAT } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await store.read()).pat, NEW_PAT);
    // Another browser or a cleared browser has nothing locally: the owner token alone restores it.
    const status = await (await req('/api/github/status')).json();
    assert.deepStrictEqual([status.saved, status.valid, status.login], [true, true, 'kana-shii']);
  });

  await t.test('a revoked or expired token is reported, not returned, and kept until replaced', async () => {
    const saved = await store.read();
    await store.write({ ...saved, pat: 'ghp_' + 'r'.repeat(36) });
    const text = await (await req('/api/github/status')).text();
    const status = JSON.parse(text);
    assert.deepStrictEqual([status.saved, status.valid], [true, false]);
    assert.ok(status.error && !text.includes('r'.repeat(36)));
    assert.strictEqual((await req('/api/github/repos')).status >= 400, true);
    await store.write(saved);
  });

  await t.test('removal clears the token', async () => {
    await req('/api/github/credential', { method: 'DELETE' });
    assert.strictEqual(await store.read(), null);
    assert.strictEqual((await req('/api/github/repos')).status, 412);
  });
});

test('Discord sends server-side with limits and retries', async (t) => {
  const store = memoryStore();
  const calls = [];
  let rateLimited = false;
  const fetchImpl = async (url, opts = {}) => {
    calls.push([url, opts.method]);
    if (!opts.method) return { ok: true, status: 200 };
    if (!rateLimited) {
      rateLimited = true;
      return { ok: false, status: 429, json: async () => ({ retry_after: 0.01 }) };
    }
    return { ok: true, status: 204 };
  };
  const discord = createDiscord({ store, fetchImpl, wait: async () => {} });
  const { server, req } = await start({ discord });
  t.after(() => server.close());
  const hook = 'https://discord.com/api/webhooks/123456789/' + 'x'.repeat(60);

  assert.strictEqual((await req('/api/discord/webhook', { method: 'PUT', body: { url: 'https://evil.example/api/webhooks/1/abc' } })).status, 400);
  const saved = await req('/api/discord/webhook', { method: 'PUT', body: { url: hook } });
  assert.ok(!(await saved.text()).includes('x'.repeat(60)));
  const status = await (await req('/api/discord/status')).json();
  assert.deepStrictEqual(status, { configured: true, webhookId: '123456789' });
  const r = await (await req('/api/discord/send', { method: 'POST', body: { messages: [{ embeds: [{ title: 'Chapter 1' }] }] } })).json();
  assert.deepStrictEqual([r.sent, r.failed], [1, 0]);
  assert.strictEqual(calls.filter((c) => c[1] === 'POST').length, 2);
  assert.ok(!validMessage({ embeds: [{ description: 'x'.repeat(4097) }] }));
  assert.ok(!validMessage({ embeds: Array(11).fill({ title: 'a' }) }));

  // Test message, duplicate prevention by key, unknown events refused, webhook never echoed.
  const test = await (await req('/api/discord/test', { method: 'POST' })).json();
  assert.strictEqual(test.ok, true);
  const posts = () => calls.filter((c) => c[1] === 'POST').length;
  const before = posts();
  const msg = { event: 'newChapter', dedupeKey: 'publish:Series.json:abc123', messages: [{ embeds: [{ title: 'Chapter 2' }] }] };
  assert.strictEqual((await (await req('/api/discord/send', { method: 'POST', body: msg })).json()).sent, 1);
  const again = await (await req('/api/discord/send', { method: 'POST', body: msg })).json();
  assert.strictEqual(again.duplicate, true);
  assert.strictEqual(posts(), before + 1);
  assert.strictEqual((await req('/api/discord/send', { method: 'POST', body: { ...msg, event: 'nope' } })).status, 400);
  assert.strictEqual((await req('/api/discord/webhook', { method: 'DELETE' })).status, 200);
  assert.strictEqual((await req('/api/discord/test', { method: 'POST' })).status, 412);
});

function fakeFirestore() {
  const docs = new Map();
  const ref = (path) => ({
    path,
    id: path.split('/').pop(),
    collection: (c) => ({ doc: (d) => ref(`${path}/${c}/${d}`), select: () => ({ get: async () => listUnder(`${path}/${c}/`) }) }),
    get: async () => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => docs.get(path) }),
    delete: async () => docs.delete(path),
  });
  const listUnder = (prefix) => ({
    docs: [...docs.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map((k) => ({ id: k.split('/').pop(), data: () => docs.get(k) })),
  });
  return {
    docs,
    collection: (c) => ({ doc: (d) => ref(`${c}/${d}`) }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, v) => docs.set(r.path, v) }),
  };
}

test('settings and drafts use optimistic versioning and strip secrets', async (t) => {
  const db = fakeFirestore();
  const { server, req } = await start({ settings: createSettings({ db }) });
  t.after(() => server.close());

  const first = await (await req('/api/settings', { method: 'PUT', body: { baseVersion: 0, settings: { theme: 'dark', pat: PAT, github: { token: PAT, repo: 'a/b' } } } })).json();
  assert.strictEqual(first.version, 1);
  const got = await (await req('/api/settings')).json();
  assert.deepStrictEqual(got.settings, { theme: 'dark', github: { repo: 'a/b' } });
  const stale = await req('/api/settings', { method: 'PUT', body: { baseVersion: 0, settings: { theme: 'light' } } });
  assert.strictEqual(stale.status, 409);
  assert.strictEqual((await stale.json()).version, 1);

  const d = await req('/api/drafts/series-Java_Bonds', { method: 'PUT', body: { baseVersion: 0, kind: 'series', key: 'Java Bonds.json', data: { title: 'Java Bonds' } } });
  assert.strictEqual(d.status, 200);
  assert.deepStrictEqual((await (await req('/api/drafts/series-Java_Bonds')).json()).data, { title: 'Java Bonds' });
  assert.strictEqual((await (await req('/api/drafts')).json()).drafts.length, 1);
  assert.strictEqual((await req('/api/drafts/bad%2Fid')).status, 400);
  const big = await req('/api/drafts/big', { method: 'PUT', body: { baseVersion: 0, kind: 'series', data: 'x'.repeat(950 * 1024) } });
  assert.strictEqual(big.status, 413);
  assert.deepStrictEqual(scrub(JSON.parse('{"__proto__":{"x":1},"a":1}')), { a: 1 });
});

test('Discord idempotency is durable across instances, concurrent and retried sends', async (t) => {
  const { memoryDeliveryStore, STALE_MS } = require('../src/deliveries');
  let clock = 1_000_000;
  const deliveries = memoryDeliveryStore(() => clock); // shared, as Firestore is between instances
  let posts = 0;
  let mode = 'ok';
  const fetchImpl = async (url, opts = {}) => {
    if (!opts.method) return { ok: true, status: 200 };
    posts++;
    await new Promise((r) => setTimeout(r, 5));
    if (mode === 'down') return { ok: false, status: 400 };
    if (mode === 'flaky') throw new Error('reset');
    return { ok: true, status: 204 };
  };
  const hook = 'https://discord.com/api/webhooks/123456789/' + 'x'.repeat(60);
  const instance = async () => {
    const store = memoryStore();
    const d = createDiscord({ store, deliveries, fetchImpl, wait: async () => {}, now: () => clock });
    const s = await start({ discord: d });
    t.after(() => s.server.close());
    await s.req('/api/discord/webhook', { method: 'PUT', body: { url: hook } });
    return (key) => s.req('/api/discord/send', { method: 'POST', body: { event: 'newChapter', dedupeKey: key, messages: [{ embeds: [{ title: 'c' }] }] } }).then((r) => r.json());
  };
  const a = await instance();
  const b = await instance(); // another Cloud Run instance, or one after a restart
  const results = await Promise.all([a('publish:k1'), b('publish:k1'), a('publish:k1')]);
  assert.strictEqual(results.filter((r) => r.sent === 1).length, 1);
  assert.strictEqual(posts, 1);
  // A definite failure releases the key so a retried publish can notify.
  mode = 'down';
  assert.strictEqual((await a('publish:k2')).failed, 1);
  mode = 'ok';
  assert.strictEqual((await b('publish:k2')).sent, 1);
  // Ambiguous failures are never re-sent automatically.
  mode = 'flaky';
  assert.strictEqual((await a('publish:k3')).uncertain, true);
  mode = 'ok';
  assert.deepStrictEqual([(await b('publish:k3')).duplicate, (await b('publish:k3')).state], [true, 'uncertain']);
  // A claim left by a crashed instance is taken over once stale; records expire.
  await deliveries.claim('publish:k4');
  assert.strictEqual((await a('publish:k4')).duplicate, true);
  clock += STALE_MS + 1;
  assert.strictEqual((await a('publish:k4')).sent, 1);
  clock += 8 * 24 * 60 * 60 * 1000;
  assert.strictEqual((await a('publish:k1')).sent, 1);
});
