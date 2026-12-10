'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { memoryAliasStore, aliasResolver } = require('../src/aliases');
const { createDocuments } = require('../src/documents/service');
const { memoryDocumentStore } = require('../src/documents/store');
const { documentLimits } = require('../src/documents/limits');
const { readCentralDirectory } = require('../src/documents/zip');
const { safeEntryName } = require('../src/documents/archives');
const { sniffImageType } = require('../src/security');

const KEY = 'test-image-key-0123456789';
const APP = 'https://facaccimo-and-imgs-52763.web.app';
const jpeg = (tag, n = 200) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(n, tag)]);
const png = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from(tag)]);

// Minimal ZIP writer: stored or deflated entries, raw (non-UTF-8) names, data descriptors.
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8');
    const utf8Flag = Buffer.isBuffer(e.name) ? 0 : 0x800;
    const data = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const crc = zlib.crc32(e.data) >>> 0;
    const flags = utf8Flag | (e.descriptor ? 8 : 0);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
    if (!e.descriptor) {
      lh.writeUInt32LE(crc, 14);
      lh.writeUInt32LE(data.length, 18);
      lh.writeUInt32LE(e.data.length, 22);
    }
    lh.writeUInt16LE(name.length, 26);
    const desc = e.descriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    if (e.descriptor) {
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(crc, 4);
      desc.writeUInt32LE(data.length, 8);
      desc.writeUInt32LE(e.data.length, 12);
    }
    locals.push(lh, name, data, desc);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + data.length + desc.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function docBucket() {
  const objects = new Map();
  let gen = 1000;
  const reads = { range: 0, full: 0 };
  const md5 = (b) => crypto.createHash('md5').update(b).digest('base64');
  const contentTypeFor = (name) => (/\.(zip|cbz)$/i.test(name) ? 'application/zip' : /\.pdf$/i.test(name) ? 'application/pdf' : /\.(7z|cb7)$/i.test(name) ? 'application/x-7z-compressed' : /\.(rar|cbr)$/i.test(name) ? 'application/vnd.rar' : 'image/jpeg');
  const put = (name, body) => {
    const g = String(++gen);
    objects.set(name, { body, meta: { contentType: contentTypeFor(name), size: String(body.length), md5Hash: md5(body), generation: g, updated: new Date().toISOString() } });
    return g;
  };
  const nf = () => Object.assign(new Error('nf'), { code: 404 });
  const get = (name, generation) => {
    const o = objects.get(name);
    if (!o || (generation && o.meta.generation !== String(generation))) throw nf();
    return o;
  };
  const file = (name, opts = {}) => ({
    name,
    async getMetadata() {
      return [{ ...get(name, opts.generation).meta }];
    },
    createReadStream({ start = 0, end } = {}) {
      let o;
      try {
        o = get(name, opts.generation);
      } catch (e) {
        const s = new Readable({ read() {} });
        process.nextTick(() => s.destroy(e));
        return s;
      }
      const slice = o.body.subarray(start, end === undefined ? undefined : end + 1);
      reads.range += slice.length;
      return Readable.from([slice]);
    },
    async download() {
      const o = get(name, opts.generation);
      reads.full += o.body.length;
      return [o.body];
    },
    async save(body) {
      put(name, Buffer.from(body));
    },
    async delete() {
      if (!objects.delete(name)) throw nf();
    },
    async getSignedUrl() {
      return ['https://storage.example/signed'];
    },
    async copy(dest) {
      put(dest.name, get(name).body);
    },
  });
  return {
    objects,
    reads,
    put,
    file,
    async getFiles({ prefix }) {
      return [[...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => file(k))];
    },
  };
}

async function start(env = {}, limitsEnv = {}) {
  const config = loadConfig({ IMAGE_BUCKET: 'b', IMAGE_ACCESS_KEY: KEY, ADMIN_UIDS: 'owner', APP_ORIGINS: APP, ...env });
  const bucket = docBucket();
  const store = memoryDocumentStore();
  const limits = documentLimits(limitsEnv);
  const documents = createDocuments({ bucket, store, limits, config, sniffImage: sniffImageType, log: { error() {} } });
  const handler = createApp({
    config,
    bucket,
    documents,
    aliases: aliasResolver(memoryAliasStore()),
    verifyIdToken: async (t) => {
      if (t === 'owner') return { uid: 'owner' };
      if (t === 'stranger') return { uid: 'stranger' };
      throw new Error('bad');
    },
    log: { error() {} },
  });
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (path, method = 'GET', body, token = 'owner') =>
    fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: APP }, body: body && JSON.stringify(body) });
  const page = (id, n, key = KEY, headers = {}) => fetch(`${base}/doc/${id}/${n}`, { headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers } });
  const index = async (path) => {
    const r = await api('/api/documents', 'POST', { path });
    return { status: r.status, body: await r.json() };
  };
  return { server, bucket, store, documents, api, page, index, base };
}

test('ZIP/CBZ: range-read index, natural order, original bytes, Unicode and Shift_JIS names', async (t) => {
  const ctx = await start();
  t.after(() => ctx.server.close());
  const pages = { p1: jpeg(1, 50000), p2: jpeg(2), p10: png('ten'), p3: jpeg(3) };
  const big = Buffer.alloc(3 * 1024 * 1024, 7); // unrelated large entry: must not be downloaded for pages
  const zip = makeZip([
    { name: '第1話/10.png', data: pages.p10, deflate: true },
    { name: '第1話/2.jpg', data: pages.p2, descriptor: true },
    { name: Buffer.from([0x91, 0xe6, 0x31, 0x98, 0x62, 0x2f, 0x31, 0x2e, 0x6a, 0x70, 0x67]), data: pages.p1 }, // 第1話/1.jpg in Shift_JIS
    { name: '第1話/3.jpg', data: pages.p3, deflate: true },
    { name: 'extras/readme.txt', data: Buffer.from('hi') },
    { name: '__MACOSX/._1.jpg', data: Buffer.from('x') },
    { name: '../evil.jpg', data: jpeg(9) },
    { name: 'big.bin', data: big },
  ]);
  ctx.bucket.put('manga/Series/1.cbz', zip);
  const { status, body: doc } = await ctx.index('manga/Series/1.cbz');
  assert.strictEqual(status, 200, JSON.stringify(doc));
  assert.strictEqual(doc.format, 'zip');
  assert.deepStrictEqual(doc.pages.map((p) => p.name), ['../evil.jpg', '第1話/1.jpg', '第1話/2.jpg', '第1話/3.jpg', '第1話/10.png'].filter((n) => n !== '../evil.jpg'));
  assert.ok(doc.skipped.some((s) => s.name === 'extras/readme.txt'));
  assert.ok(doc.skipped.some((s) => s.name === '../evil.jpg' && s.reason === 'unsafe path'));
  assert.ok(ctx.bucket.reads.range < 100000, `index read ${ctx.bucket.reads.range} bytes`);
  assert.strictEqual(ctx.bucket.reads.full, 0);

  ctx.bucket.reads.range = 0;
  const r1 = await ctx.page(doc.id, 1);
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r1.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await r1.arrayBuffer()).equals(pages.p1));
  const r4 = await ctx.page(doc.id, 4);
  assert.strictEqual(r4.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await r4.arrayBuffer()).equals(pages.p10));
  assert.ok(ctx.bucket.reads.range < zip.length / 4, 'pages are served without downloading the archive');
  assert.strictEqual(ctx.bucket.reads.full, 0);
  assert.strictEqual((await ctx.page(doc.id, 5)).status, 404);
});

test('page endpoints authorize before processing, including cached and conditional requests', async (t) => {
  const ctx = await start();
  t.after(() => ctx.server.close());
  ctx.bucket.put('manga/S/1.zip', makeZip([{ name: '1.jpg', data: jpeg(1) }]));
  const { body: doc } = await ctx.index('manga/S/1.zip');
  const ok = await ctx.page(doc.id, 1);
  const etag = ok.headers.get('etag');
  assert.match(ok.headers.get('cache-control'), /^private/);
  for (const key of [null, 'wrong-key-0123456789']) {
    const r = await ctx.page(doc.id, 1, key, { 'If-None-Match': etag });
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.headers.get('etag'), null);
  }
  assert.strictEqual((await ctx.page(doc.id, 1, KEY, { 'If-None-Match': etag })).status, 304);
  // The image key has no management rights; an owner token is not a reader key.
  assert.strictEqual((await ctx.api('/api/documents', 'POST', { path: 'manga/S/1.zip' }, KEY)).status, 401);
  assert.strictEqual((await ctx.api('/api/documents', 'POST', { path: 'manga/S/1.zip' }, 'stranger')).status, 403);
  assert.strictEqual((await ctx.api(`/api/documents/${doc.id}/pages/1`, 'GET', undefined, 'stranger')).status, 403);
  assert.strictEqual((await ctx.page(doc.id, 1, 'owner')).status, 401);
  assert.strictEqual((await ctx.page('aaaaaaaaaaaaaaaa', 1)).status, 404);
  assert.strictEqual((await ctx.page('../../etc/passwd', 1)).status, 404);
  // Documents are never served as raw objects through the image gateway.
  assert.strictEqual((await fetch(`${ctx.base}/img/manga/S/1.zip`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 404);
  // Owner preview route returns the same image.
  const prev = await ctx.api(`/api/documents/${doc.id}/pages/1`);
  assert.strictEqual(prev.status, 200);
  assert.strictEqual(prev.headers.get('content-type'), 'image/jpeg');
});

test('document IDs survive moves; replacement needs reindexing; fewer pages are refused', async (t) => {
  const ctx = await start({ FIRESTORE_ENABLED: '1' });
  t.after(() => ctx.server.close());
  ctx.bucket.put('manga/S/2.cbz', makeZip([{ name: '1.jpg', data: jpeg(1) }, { name: '2.jpg', data: jpeg(2) }]));
  const { body: doc } = await ctx.index('manga/S/2.cbz');
  assert.strictEqual((await ctx.api('/api/objects/move', 'POST', { from: 'manga/S/2.cbz', to: 'manga/T/Chapter 2.cbz' })).status, 200);
  const moved = await (await ctx.api(`/api/documents/${doc.id}`)).json();
  assert.strictEqual(moved.path, 'manga/T/Chapter 2.cbz');
  assert.strictEqual((await ctx.page(doc.id, 2)).status, 200);

  // Replace the object with different content that has fewer pages.
  ctx.bucket.put('manga/T/Chapter 2.cbz', makeZip([{ name: '1.jpg', data: jpeg(5) }]));
  ctx.documents.invalidate(doc.id);
  assert.strictEqual((await ctx.page(doc.id, 2)).status, 409);
  assert.strictEqual((await ctx.api(`/api/documents/${doc.id}/reindex`, 'POST', {})).status, 409);
  const re = await ctx.api(`/api/documents/${doc.id}/reindex`, 'POST', { allowFewerPages: true });
  assert.strictEqual(re.status, 200);
  assert.strictEqual((await re.json()).id, doc.id);
  assert.ok(Buffer.from(await (await ctx.page(doc.id, 1)).arrayBuffer()).equals(jpeg(5)));

  // Deleting a document with page URLs needs force; afterwards pages are gone.
  assert.strictEqual((await ctx.api('/api/objects?path=' + encodeURIComponent('manga/T/Chapter 2.cbz'), 'DELETE')).status, 409);
  assert.strictEqual((await ctx.api('/api/objects?path=' + encodeURIComponent('manga/T/Chapter 2.cbz') + '&force=1', 'DELETE')).status, 200);
  assert.strictEqual((await ctx.page(doc.id, 1)).status, 404);
});

test('archive safety: bombs, entry limits, corrupt data, path names', async (t) => {
  const limits = documentLimits({ MAX_ARCHIVE_ENTRIES: '3', MAX_COMPRESSION_RATIO: '50' });
  const read = (buf) => (s, e) => Promise.resolve(buf.subarray(s, e + 1));
  const many = makeZip([1, 2, 3, 4].map((i) => ({ name: `${i}.jpg`, data: jpeg(i) })));
  await assert.rejects(readCentralDirectory(read(many), many.length, limits), /entries/);
  await assert.rejects(readCentralDirectory(read(Buffer.from('not a zip at all, nothing here')), 30, limits), /not a ZIP|end record/i);

  const ctx = await start({}, { MAX_COMPRESSION_RATIO: '50' });
  t.after(() => ctx.server.close());
  const bomb = makeZip([{ name: '1.jpg', data: Buffer.concat([jpeg(1), Buffer.alloc(5 * 1024 * 1024)]), deflate: true }]);
  ctx.bucket.put('manga/B/bomb.zip', bomb);
  const { body } = await ctx.index('manga/B/bomb.zip');
  assert.strictEqual((await ctx.page(body.id, 1)).status, 422);

  const corrupt = makeZip([{ name: '1.jpg', data: jpeg(1), deflate: true }]);
  corrupt[40] ^= 0xff; // damage compressed bytes
  ctx.bucket.put('manga/B/corrupt.zip', corrupt);
  const c = await ctx.index('manga/B/corrupt.zip');
  assert.strictEqual((await ctx.page(c.body.id, 1)).status, 422);

  ctx.bucket.put('manga/B/fake.pdf', Buffer.from('<html>not a pdf</html>'));
  assert.strictEqual((await ctx.index('manga/B/fake.pdf')).status, 415);

  for (const bad of ['/abs.jpg', 'C:/x.jpg', '..\\up.jpg', 'a/../../b.jpg', 'nul\u0000.jpg']) assert.strictEqual(safeEntryName(bad), null, bad);
  assert.strictEqual(safeEntryName('a\\b/./c.jpg'), 'a/b/c.jpg');
});

test('7Z/CB7 (solid): one decompression pass serves every page', async (t) => {
  const SevenZip = require('7z-wasm');
  const sz = await (SevenZip.default || SevenZip)({ print() {}, printErr() {} });
  sz.FS.mkdir('/s');
  sz.FS.mkdir('/s/第2話');
  const pages = [1, 2, 3, 11].map((i) => jpeg(i, 3000));
  pages.forEach((b, i) => sz.FS.writeFile(`/s/第2話/${[1, 2, 3, 11][i]}.jpg`, b));
  sz.callMain(['a', '-ms=on', '/o.cb7', '/s/第2話']);
  const ctx = await start();
  t.after(() => ctx.server.close());
  ctx.bucket.put('manga/S/2.cb7', Buffer.from(sz.FS.readFile('/o.cb7')));
  const { status, body: doc } = await ctx.index('manga/S/2.cb7');
  assert.strictEqual(status, 200, JSON.stringify(doc));
  assert.deepStrictEqual(doc.pages.map((p) => p.name), ['第2話/1.jpg', '第2話/2.jpg', '第2話/3.jpg', '第2話/11.jpg']);
  const fullBefore = ctx.bucket.reads.full;
  const archiveBytes = ctx.bucket.objects.get('manga/S/2.cb7').body.length;
  for (let n = 1; n <= 4; n++) assert.ok(Buffer.from(await (await ctx.page(doc.id, n)).arrayBuffer()).equals(pages[n - 1]), `page ${n}`);
  assert.strictEqual(ctx.bucket.reads.full - fullBefore, archiveBytes, 'downloaded once for all pages');
  assert.strictEqual(ctx.documents.stats.generated, 1);
});

test('PDF: embedded JPEG returned byte-identical, other pages rendered, ranges validated', async (t) => {
  const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');
  const fs = require('node:fs');
  const path = require('node:path');
  // A real JPEG is needed for pdf-lib to embed; build one with the renderer.
  const { createCanvas } = require('@napi-rs/canvas');
  const c = createCanvas(300, 420);
  const g = c.getContext('2d');
  g.fillStyle = '#336699';
  g.fillRect(0, 0, 300, 420);
  const jpg = Buffer.from(await c.encode('jpeg', 85));
  const doc = await PDFDocument.create();
  const img = await doc.embedJpg(new Uint8Array(jpg));
  doc.addPage([150, 210]).drawImage(img, { x: 0, y: 0, width: 150, height: 210 });
  const p2 = doc.addPage([400, 600]);
  p2.drawImage(img, { x: 0, y: 0, width: 400, height: 600 });
  p2.drawText('Chapter 1', { x: 40, y: 540, size: 32, font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(1, 1, 1) });
  const p3 = doc.addPage([400, 600]);
  p3.drawImage(img, { x: 0, y: 0, width: 400, height: 600 });
  p3.setRotation(degrees(90));
  const p4 = doc.addPage([400, 600]);
  p4.drawRectangle({ x: 20, y: 20, width: 200, height: 100, color: rgb(1, 0, 0), opacity: 0.5 });
  const ctx = await start();
  t.after(() => ctx.server.close());
  ctx.bucket.put('manga/P/One Shot.pdf', Buffer.from(await doc.save()));
  const { status, body: d } = await ctx.index('manga/P/One Shot.pdf');
  assert.strictEqual(status, 200, JSON.stringify(d));
  assert.strictEqual(d.pageCount, 4);
  assert.deepStrictEqual(d.pages.map((p) => p.mode), ['embedded', 'render', 'render', 'render']);
  assert.ok(Buffer.from(await (await ctx.page(d.id, 1)).arrayBuffer()).equals(jpg), 'original JPEG bytes');
  const r3 = await ctx.page(d.id, 3);
  assert.strictEqual(r3.headers.get('content-type'), 'image/png');
  const b3 = Buffer.from(await r3.arrayBuffer());
  assert.ok(b3.readUInt32BE(16) > b3.readUInt32BE(20), 'rotated page is landscape');
  assert.strictEqual((await ctx.page(d.id, 5)).status, 404);
  assert.strictEqual((await ctx.page(d.id, 0)).status, 404);
  void fs;
  void path;
});

test('busy server answers 503 with Retry-After instead of queueing without bound', async () => {
  const { Gate } = require('../src/documents/service');
  const gate = new Gate(1, 1);
  let release;
  const first = gate.run(() => new Promise((r) => (release = r)));
  const second = gate.run(async () => 'second');
  await assert.rejects(gate.run(async () => 'third'), (e) => e.status === 503);
  release('first');
  assert.strictEqual(await first, 'first');
  assert.strictEqual(await second, 'second');
});

// RAR decoding is checked against real archives: libarchive's test fixtures
// (RAR4/RAR5, solid, compressed, Unicode/Japanese, links, encrypted, damaged)
// and stored RAR5 archives with image pages written by test/fixtures/rar/rar5writer.js.
test('RAR/CBR: real RAR4/RAR5 fixtures decode, damaged and encrypted archives are refused', async () => {
  const { openRar } = require('../src/documents/archives');
  const uu = require('./fixtures/rar/uudecode');
  const fx = (n) => uu(`${__dirname}/fixtures/rar/${n}.rar.uu`);
  const limits = documentLimits({});
  const files = async (n) => {
    const a = await openRar(fx(n), limits);
    const m = await a.extract(a.entries.map((e) => e.rawName));
    return { a, m };
  };
  // RAR4 with directories and a symlink: the link is skipped, files decode.
  const r4 = await files('rar');
  assert.deepStrictEqual([...r4.m.keys()], ['test.txt', 'testdir/test.txt']);
  assert.strictEqual(r4.m.get('test.txt').toString(), 'test text document\r\n');
  // RAR4 best compression and Japanese names in nested directories.
  assert.strictEqual((await files('rar_compress_best')).m.get('LibarchiveAddingTest.html').length, 20111);
  const jp = await files('rar_unicode');
  assert.ok([...jp.m.keys()].some((k) => k.startsWith('表だよ/') && k.includes('漢字')));
  // RAR5: compressed, solid (one pass for every entry), Unicode, symlinks.
  assert.strictEqual((await files('rar5_compressed')).m.get('test.bin').length, 1200);
  const solid = await files('rar5_multiple_files_solid');
  assert.strictEqual(solid.a.solid, true);
  assert.deepStrictEqual([...solid.m.values()].map((b) => b.length), [4096, 4096, 4096, 4096]);
  assert.ok((await files('rar5_unicode')).m.has('👋🌎.txt'));
  assert.deepStrictEqual([...(await files('rar5_symlink')).m.keys()], ['file.txt']);
  // Refused with a 422, never a crash or a short read.
  for (const [n, re] of [['rar4_encrypted', /password/], ['rar5_encrypted', /password/], ['rar4_solid_encrypted', /password/], ['rar5_bad_tables', /CRC/], ['rar5_truncated_huff', /damaged/]]) {
    await assert.rejects(files(n), (e) => e.status === 422 && re.test(e.message), n);
  }
});

test('RAR/CBR: image pages served byte-identical, ordered, cached, non-images skipped', async (t) => {
  const rar5 = require('./fixtures/rar/rar5writer');
  const pages = [1, 2, 10].map((i) => jpeg(i, 2_000_000 + i));
  const archive = rar5([['第3話/10.jpg', pages[2]], ['第3話/2.jpg', pages[1]], ['第3話/1.jpg', pages[0]], ['第3話/notes.jpg', Buffer.from('not an image')], ['../evil.jpg', pages[0]]]);
  const ctx = await start();
  t.after(() => ctx.server.close());
  ctx.bucket.put('manga/S/3.cbr', archive);
  const { status, body: doc } = await ctx.index('manga/S/3.cbr');
  assert.strictEqual(status, 200, JSON.stringify(doc));
  assert.deepStrictEqual(doc.pages.map((p) => p.name), ['第3話/1.jpg', '第3話/2.jpg', '第3話/10.jpg']);
  assert.ok(doc.skipped.some((s) => s.reason.startsWith('not an image')) && doc.skipped.some((s) => s.reason === 'unsafe path'));
  const fullBefore = ctx.bucket.reads.full;
  const got = await Promise.all([3, 1, 2].map(async (n) => [n, Buffer.from(await (await ctx.page(doc.id, n)).arrayBuffer())]));
  for (const [n, b] of got) assert.ok(b.equals(pages[n - 1]), `page ${n}`);
  for (let n = 1; n <= 3; n++) assert.strictEqual((await ctx.page(doc.id, n)).status, 200);
  assert.strictEqual(ctx.bucket.reads.full - fullBefore, archive.length, 'concurrent first reads share one download');
  const generatedOnce = ctx.documents.stats.generated;
  const after = ctx.bucket.reads.full;
  await ctx.page(doc.id, 2);
  assert.strictEqual(ctx.bucket.reads.full, after, 'cache hit');
  assert.strictEqual(ctx.documents.stats.generated, generatedOnce);
  // A corrupt copy fails indexing instead of publishing broken pages.
  const bad = Buffer.from(archive);
  bad[archive.indexOf(pages[1]) + 5000] ^= 0xff;
  ctx.bucket.put('manga/S/bad.cbr', bad);
  assert.strictEqual((await ctx.index('manga/S/bad.cbr')).status, 422);
});

test('replacement never silently changes published pages', async (t) => {
  const ctx = await start({ FIRESTORE_ENABLED: '1' });
  t.after(() => ctx.server.close());
  const zip = (...tags) => makeZip(tags.map((tag, i) => ({ name: `${String(i + 1).padStart(2, '0')}.jpg`, data: jpeg(tag) })));
  const reindex = (id, body = {}) => ctx.api(`/api/documents/${id}/reindex`, 'POST', body);
  ctx.bucket.put('manga/S/1.cbz', zip(1, 2, 3));
  const { body: doc } = await ctx.index('manga/S/1.cbz');
  const etag = (await ctx.page(doc.id, 2)).headers.get('etag');

  // Identical bytes re-uploaded: no confirmation, no regeneration, same ETag.
  ctx.bucket.put('manga/S/1.cbz', zip(1, 2, 3));
  assert.strictEqual((await reindex(doc.id)).status, 200);
  assert.strictEqual((await ctx.page(doc.id, 2)).headers.get('etag'), etag);

  // Same page count, pages reordered: refused with a per-page preview.
  ctx.bucket.put('manga/S/1.cbz', zip(2, 1, 3));
  ctx.documents.invalidate(doc.id);
  assert.strictEqual((await ctx.page(doc.id, 1)).status, 409, 'old pages are not served from new bytes');
  const refused = await reindex(doc.id);
  assert.strictEqual(refused.status, 409);
  const preview = (await refused.json()).changes;
  assert.deepStrictEqual(preview.pages.map((p) => [p.n, p.change]), [[1, 'different'], [2, 'different']]);
  assert.strictEqual((await (await ctx.api(`/api/documents/${doc.id}`)).json()).status, 'changed');

  // Extra pages appended to unchanged ones need no confirmation.
  ctx.bucket.put('manga/S/1.cbz', zip(1, 2, 3, 4));
  const grown = await reindex(doc.id);
  assert.strictEqual(grown.status, 200, JSON.stringify(await grown.clone().json()));
  assert.strictEqual((await grown.json()).pageCount, 4);

  // Renamed entries with the same bytes keep their pages; fewer pages need confirmation.
  ctx.bucket.put('manga/S/1.cbz', makeZip([1, 2].map((tag, i) => ({ name: `p${i}.jpg`, data: jpeg(tag) }))));
  const fewer = await reindex(doc.id);
  assert.deepStrictEqual((await fewer.json()).changes.pages.map((p) => [p.n, p.change]), [[3, 'removed'], [4, 'removed']]);
  assert.strictEqual((await reindex(doc.id, { confirmChanges: true })).status, 200);
  assert.ok(Buffer.from(await (await ctx.page(doc.id, 2)).arrayBuffer()).equals(jpeg(2)));

  // Changing render settings on unchanged content applies them without reindexing pages.
  const r = await (await reindex(doc.id, { render: { format: 'webp', quality: 80 } })).json();
  assert.strictEqual(r.render.format, 'webp');
});

test('extracted mode on the server: pages written as images, never overwriting', async (t) => {
  const ctx = await start({ FIRESTORE_ENABLED: '1' });
  t.after(() => ctx.server.close());
  const rar5 = require('./fixtures/rar/rar5writer');
  ctx.bucket.put('manga/S/Chapter 4.cbr', rar5([['b/02.jpg', jpeg(2)], ['a/01.jpg', jpeg(1)]]));
  const { body: doc } = await ctx.index('manga/S/Chapter 4.cbr');
  const ex = (body) => ctx.api(`/api/documents/${doc.id}/extract`, 'POST', body);
  assert.strictEqual((await ex({ folder: '../etc' })).status, 400);
  assert.strictEqual((await ctx.api(`/api/documents/${doc.id}/extract`, 'POST', { folder: 'manga/S/Chapter 4' }, 'stranger')).status, 403);
  const r = await (await ex({ folder: 'manga/S/Chapter 4' })).json();
  assert.deepStrictEqual(r.pages, ['manga/S/Chapter 4/01.jpg', 'manga/S/Chapter 4/02.jpg']);
  assert.ok(ctx.bucket.objects.get('manga/S/Chapter 4/01.jpg').body.equals(jpeg(1)));
  assert.strictEqual((await ex({ folder: 'manga/S/Chapter 4' })).status, 200, 'repeat is idempotent');
  ctx.bucket.put('manga/S/Other/01.jpg', jpeg(9));
  assert.strictEqual((await ex({ folder: 'manga/S/Other' })).status, 409, 'different existing file is not overwritten');
});

test('storage sync finds new, unchanged, re-uploaded, changed and missing documents without downloading', async (t) => {
  const ctx = await start({ FIRESTORE_ENABLED: '1' });
  t.after(() => ctx.server.close());
  const z = (tag) => makeZip([{ name: '1.jpg', data: jpeg(tag) }]);
  for (const n of ['a', 'b', 'c', 'd']) ctx.bucket.put(`manga/S/${n}.cbz`, z(n.charCodeAt(0)));
  for (const n of ['b', 'c', 'd']) await ctx.index(`manga/S/${n}.cbz`);
  ctx.bucket.put('manga/S/c.cbz', z('c'.charCodeAt(0))); // same bytes, new generation
  ctx.bucket.put('manga/S/d.cbz', z(1)); // different content
  ctx.bucket.objects.delete('manga/S/b.cbz');
  ctx.bucket.put('manga/S/x.cbz', z(2));
  ctx.bucket.put('manga/S/page.jpg', jpeg(3));
  const before = { ...ctx.bucket.reads };
  const r = await (await ctx.api('/api/documents/sync?prefix=' + encodeURIComponent('manga/S/'))).json();
  assert.deepStrictEqual(Object.fromEntries(r.items.map((i) => [i.path.split('/').pop(), i.state])), { 'a.cbz': 'new', 'b.cbz': 'missing', 'c.cbz': 'identical', 'd.cbz': 'changed', 'x.cbz': 'new' });
  assert.deepStrictEqual(ctx.bucket.reads, before, 'listing only');
  assert.strictEqual((await ctx.api('/api/documents/sync?prefix=../', 'GET', undefined)).status, 400);
  assert.strictEqual((await ctx.api('/api/documents/sync', 'GET', undefined, 'stranger')).status, 403);
});
