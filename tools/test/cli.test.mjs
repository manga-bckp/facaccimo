import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { zipSync } from 'fflate';
import { Bucket, StateFile, upload, scan, buildJson, parseArgs, uploadPlan } from '../facaccimo-cli.mjs';

const JPEG = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]), Buffer.from(tag)]);
const md5 = (b) => crypto.createHash('md5').update(b).digest('base64');

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'facaccimo-cli-'));
  const put = async (rel, data) => {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), data);
  };
  await put('.git/HEAD', 'ref: x');
  await put('.gitattributes', '* text');
  await put('Transfusions/Book 1 - Chapter 1/01.jpg', JPEG('t1'));
  await put('Transfusions/Book 1 - Chapter 11-5/01.jpg', JPEG('t2'));
  await put('Transfusions/Book 2 - Chapter 1/01.jpg', JPEG('t3'));
  await put('Sacred Heart Baptism/01.jpg', JPEG('one-shot'));
  await put('Sacred Heart Baptism/02.jpg', JPEG('one-shot 2'));
  await put('Tusk/cover.jpg', JPEG('cover'));
  await put('Tusk/details.json', JSON.stringify({ title: 'Tusk AU', author: 'BloodingHeart' }));
  await put('Tusk/.noxml', '');
  await put('Tusk/Thumbs.db', 'x');
  await put('Tusk/Ch 1/01.jpg', JPEG('tusk1'));
  await put('ZipSeries/Chapter 2.zip', Buffer.from(zipSync({ '01.jpg': JPEG('zip1'), '02.jpg': JPEG('zip2'), 'ComicInfo.xml': Buffer.from('<x/>') })));
  await put('NU：カーニバル/Chapter 001/001.jpg', JPEG('jp'));
  return root;
}

// In-memory Cloud Storage JSON API: list, multipart upload with md5 and ifGenerationMatch.
function fakeGcs({ failFirst = 0 } = {}) {
  const objects = new Map();
  let gen = 1;
  let failures = failFirst;
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push([init.method || 'GET', u.pathname]);
    assert.ok(init.headers.Authorization.startsWith('Bearer '));
    if (u.pathname.includes('/upload/')) {
      if (failures-- > 0) return new Response('busy', { status: 503 });
      const body = Buffer.from(init.body);
      const boundary = /boundary=(.+)$/.exec(init.headers['Content-Type'])[1];
      const parts = body.toString('utf8').split(`--${boundary}`);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
      const headerEnd = body.indexOf('\r\n\r\n', body.indexOf(`--${boundary}`, 10)) + 4;
      const data = body.subarray(headerEnd, body.lastIndexOf(`\r\n--${boundary}--`));
      if (objects.has(meta.name)) return new Response('exists', { status: 412 });
      if (md5(data) !== meta.md5Hash) return new Response('bad md5', { status: 400 });
      objects.set(meta.name, { data, contentType: meta.contentType, generation: String(++gen) });
      return Response.json({ name: meta.name, md5Hash: md5(data), generation: String(gen) });
    }
    const prefix = u.searchParams.get('prefix');
    const items = [...objects].filter(([n]) => n.startsWith(prefix)).map(([name, o]) => ({ name, md5Hash: md5(o.data), size: String(o.data.length), generation: o.generation }));
    return Response.json({ items });
  };
  return { objects, calls, fetchImpl };
}

test('parses arguments', () => {
  assert.deepStrictEqual(parseArgs(['upload', 'C:/manga', '--bucket', 'b', '--dry-run']).opts, { _: ['C:/manga'], bucket: 'b', 'dry-run': true });
});

test('scan detects the real-collection patterns and excludes repository files', async () => {
  const root = await fixture();
  const { detected, files } = await scan(root);
  assert.ok(!files.some((f) => f.path.startsWith('.git/')));
  const names = detected.series.map((s) => s.name).sort();
  assert.deepStrictEqual(names, ['NU：カーニバル', 'Sacred Heart Baptism', 'Transfusions', 'Tusk', 'ZipSeries']);
  const t = detected.series.find((s) => s.name === 'Transfusions');
  assert.deepStrictEqual(t.chapters.map((c) => c.number).sort((a, b) => a - b), [1, 11.5, 12]);
  const plan = uploadPlan(detected, 'extracted');
  assert.ok(plan.files.includes('Tusk/cover.jpg'));
  assert.ok(!plan.files.some((p) => /details\.json|\.noxml|Thumbs\.db|\.gitattributes/.test(p)));
  assert.strictEqual(plan.archives.length, 1);
  // Native mode (default): the archive is uploaded intact as a document instead.
  const native = uploadPlan(detected);
  assert.strictEqual(native.archives.length, 0);
  assert.strictEqual(native.documents.length, 1);
  assert.ok(native.files.includes(native.documents[0]));
});

test('upload preserves paths and bytes, resumes, skips unchanged files and never overwrites', async () => {
  const root = await fixture();
  const gcs = fakeGcs({ failFirst: 1 });
  const bucket = new Bucket('kanashii-images', { fetchImpl: gcs.fetchImpl, tokenSource: async () => 'token' });
  const stateFile = path.join(root, '..', `state-${path.basename(root)}.json`);
  const state = await new StateFile(stateFile).load();
  const log = () => {};
  const first = await upload(root, { bucket, state, log, concurrency: 3, mode: 'extracted' });
  assert.strictEqual(first.stats.failed, 0, JSON.stringify(state.data.failed));
  assert.ok(gcs.objects.has('manga/NU：カーニバル/Chapter 001/001.jpg'));
  assert.ok(gcs.objects.has('manga/Sacred Heart Baptism/01.jpg'));
  assert.ok(gcs.objects.has('manga/ZipSeries/Chapter 2/02.jpg'));
  assert.ok(!gcs.objects.has('manga/ZipSeries/Chapter 2/ComicInfo.xml'));
  assert.ok(![...gcs.objects.keys()].some((k) => k.startsWith('manga/manga/') || k.includes('details.json')));
  assert.deepStrictEqual(gcs.objects.get('manga/Tusk/cover.jpg').data, JPEG('cover'));

  // A second run uploads nothing and reuses cached checksums.
  const state2 = await new StateFile(stateFile).load();
  const uploadsBefore = gcs.calls.filter(([m]) => m === 'POST').length;
  const second = await upload(root, { bucket, state: state2, log, mode: 'extracted' });
  assert.strictEqual(gcs.calls.filter(([m]) => m === 'POST').length, uploadsBefore);
  assert.strictEqual(second.stats.done, 0);
  assert.ok(second.stats.skipped >= 8);

  // A different file at an existing path is reported, not overwritten.
  await fs.writeFile(path.join(root, 'Tusk/cover.jpg'), JPEG('changed cover'));
  const third = await upload(root, { bucket, state: state2, log, mode: 'extracted' });
  assert.strictEqual(third.stats.conflicts[0], 'manga/Tusk/cover.jpg');
  assert.deepStrictEqual(gcs.objects.get('manga/Tusk/cover.jpg').data, JPEG('cover'));
});

test('json builds new series, migrates existing JSON and reports ambiguity without touching the repo', async () => {
  const root = await fixture();
  const gcs = fakeGcs();
  const bucket = new Bucket('kanashii-images', { fetchImpl: gcs.fetchImpl, tokenSource: async () => 'token' });
  const state = await new StateFile(path.join(root, '..', `s-${path.basename(root)}.json`)).load();
  await upload(root, { bucket, state, log: () => {}, mode: 'extracted' });
  const existingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'facaccimo-json-'));
  const existing = {
    title: 'Transfusions',
    extra: { keep: true },
    chapters: {
      1: { title: 'Start', volume: '1', last_updated: '1', groups: { G: ['https://raw.githubusercontent.com/manga-bckp/manga/main/Transfusions/Book%201%20-%20Chapter%201/01.jpg', 'https://drive.google.com/uc?id=x'] } },
    },
  };
  await fs.writeFile(path.join(existingDir, 'Transfusions.json'), JSON.stringify(existing));
  const out = path.join(existingDir, 'out');
  const report = await buildJson(root, { bucket, existingDir, out, gateway: 'https://gw.example' });
  assert.ok(report.created.some((c) => c.series === 'Sacred Heart Baptism'));
  const migration = report.migrations.find((m) => m.file === 'Transfusions.json');
  assert.strictEqual(migration.replaced, 1);
  const migrated = JSON.parse(await fs.readFile(path.join(out, 'migrated-Transfusions.json'), 'utf8'));
  assert.strictEqual(migrated.chapters[1].groups.G[0], 'https://gw.example/img/manga/Transfusions/Book%201%20-%20Chapter%201/01.jpg');
  assert.strictEqual(migrated.chapters[1].groups.G[1], 'https://drive.google.com/uc?id=x');
  assert.deepStrictEqual(migrated.extra, { keep: true });
  const tusk = JSON.parse(await fs.readFile(path.join(out, 'Tusk.json'), 'utf8'));
  assert.strictEqual(tusk.author, 'BloodingHeart');
  assert.strictEqual(tusk.title, 'Tusk AU');
  assert.strictEqual(JSON.parse(await fs.readFile(path.join(existingDir, 'Transfusions.json'), 'utf8')).chapters[1].groups.G[0], existing.chapters[1].groups.G[0]);
});

test('native mode uploads archives intact and indexes each unchanged document once', async () => {
  const root = await fixture();
  const gcs = fakeGcs({});
  const bucket = new Bucket('kanashii-images', { fetchImpl: gcs.fetchImpl, tokenSource: async () => 'token' });
  const state = await new StateFile(path.join(root, '..', `native-${path.basename(root)}.json`)).load();
  const indexed = [];
  const indexer = { index: async (name) => { indexed.push(name); return { id: 'AbCdEfGhIjKlMnOp', pageCount: 2, status: 'ready', warnings: [] }; } };
  const r = await upload(root, { bucket, state, log: () => {}, indexer });
  assert.strictEqual(r.stats.failed, 0, JSON.stringify(state.data.failed));
  const zip = [...gcs.objects.keys()].find((k) => /^manga\/ZipSeries\/.*\.(zip|cbz)$/i.test(k));
  assert.ok(zip, 'archive stored intact');
  assert.ok(!gcs.objects.has('manga/ZipSeries/Chapter 2/02.jpg'), 'nothing extracted');
  assert.deepStrictEqual(indexed, [zip]);
  await upload(root, { bucket, state, log: () => {}, indexer });
  assert.strictEqual(indexed.length, 1);
});
