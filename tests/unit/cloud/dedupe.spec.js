/**
 * @jest-environment node
 */
global.Blob = global.Blob || require('buffer').Blob;
global.btoa = global.btoa || ((s) => Buffer.from(s, 'binary').toString('base64'));
import { createHash } from 'crypto';
import { Sha256, sha256Hex } from '@/cloud/sha256';
import { UploadQueue, STATUS } from '@/cloud/uploader';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const md5 = (b) => createHash('md5').update(b).digest('base64');

describe('sha256', () => {
  it('matches Node for empty, block-boundary and multi-chunk inputs', async () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 5 * 1024 * 1024 + 3]) {
      const buf = Buffer.alloc(n, 7);
      for (let i = 0; i < n; i += 997) buf[i] = i % 251;
      const h = new Sha256();
      for (let i = 0; i < n; i += 4093) h.update(buf.subarray(i, i + 4093));
      expect(h.hex()).toBe(sha(buf));
    }
    expect(await sha256Hex(new Blob([Buffer.from('hello')]))).toBe(sha('hello'));
  });
});

// Storage with a content index and links, like the backend.
function backend({ stored = {}, legacy = false } = {}) {
  const objects = new Map(Object.entries(stored).map(([p, text]) => [p, Buffer.from(text)]));
  const links = new Map();
  const index = new Map();
  for (const [p, b] of objects) index.set(sha(b), p);
  const sessions = new Map();
  const api = {
    startUpload: jest.fn(async ({ path }) => {
      const url = `s/${sessions.size}`;
      sessions.set(url, path);
      return { uploadUrl: url };
    }),
    verifyUpload: jest.fn(async () => ({ generation: '1' })),
    contentLookup: jest.fn(async (items) => {
      if (legacy) throw Object.assign(new Error('Not found'), { status: 404 });
      const found = {};
      for (const i of items) if (index.has(i.sha256)) found[i.sha256] = { path: index.get(i.sha256) };
      return { found };
    }),
    contentRecord: jest.fn(async (items) => {
      items.forEach((i) => { if (!index.has(i.sha256)) index.set(i.sha256, i.path); });
      return { results: items.map(() => ({ ok: true })) };
    }),
    contentLink: jest.fn(async ({ to, sha256 }) => {
      if (objects.has(to)) throw Object.assign(new Error('exists'), { status: 409 });
      links.set(to, index.get(sha256));
      return { status: 'linked', target: index.get(sha256) };
    }),
  };
  const put = jest.fn(async (url, body, { onProgress }) => {
    await new Promise((r) => setTimeout(r, 5));
    const data = Buffer.from(await body.arrayBuffer());
    objects.set(sessions.get(url), data);
    onProgress(data.length);
    return { status: 200 };
  });
  const remote = async (p) => (objects.has(p) ? { md5: md5(objects.get(p)), generation: '1' } : null);
  return { api, put, remote, objects, links, index };
}
const task = (path, text) => ({ path, file: new Blob([Buffer.from(text)]), size: Buffer.byteLength(text) });

describe('UploadQueue duplicate reuse', () => {
  it('reuses identical content stored under another manga, name or folder instead of uploading', async () => {
    const b = backend({ stored: { 'manga/Other/5/credits.jpg': 'CREDITS' } });
    const q = new UploadQueue({ ...b, concurrency: 3 });
    q.add([task('manga/NPC/1/99.jpg', 'CREDITS'), task('manga/NPC/1/01.jpg', 'page one')]);
    await q.run();
    expect(q.tasks.map((t) => [t.status, t.note || ''])).toEqual([[STATUS.DONE, 'Reused'], [STATUS.DONE, '']]);
    expect(b.links.get('manga/NPC/1/99.jpg')).toBe('manga/Other/5/credits.jpg');
    expect(b.api.startUpload).toHaveBeenCalledTimes(1);
    expect(b.api.contentLookup).toHaveBeenCalledTimes(1); // one batched lookup
  });

  it('uploads one physical copy for identical files in the same batch, even uploaded concurrently', async () => {
    const b = backend();
    const q = new UploadQueue({ ...b, concurrency: 6 });
    q.add([1, 2, 3, 4, 5].map((n) => task(`manga/S/${n}/credits.jpg`, 'SAME')));
    await q.run();
    expect(b.api.startUpload).toHaveBeenCalledTimes(1);
    expect(q.tasks.filter((t) => t.note === 'Reused')).toHaveLength(4);
    expect(new Set(b.links.values())).toEqual(new Set([q.tasks.find((t) => !t.note).path]));
  });

  it('keeps files with the same name but different content separate', async () => {
    const b = backend({ stored: { 'manga/A/1/001.jpg': 'A-page' } });
    const q = new UploadQueue({ ...b });
    q.add([task('manga/B/1/001.jpg', 'B-page')]);
    await q.run();
    expect(q.tasks[0]).toEqual(expect.objectContaining({ status: STATUS.DONE }));
    expect(q.tasks[0].note).toBeUndefined();
    expect(b.objects.get('manga/B/1/001.jpg').toString()).toBe('B-page');
  });

  it('never overwrites different content at the destination path', async () => {
    const b = backend({ stored: { 'manga/A/1.jpg': 'SAME', 'manga/B/1.jpg': 'DIFFERENT' } });
    const q = new UploadQueue({ ...b, conflictPolicy: 'ask' });
    q.add([task('manga/B/1.jpg', 'SAME')]);
    await q.run();
    expect(q.tasks[0].status).toBe(STATUS.CONFLICT);
    expect(b.objects.get('manga/B/1.jpg').toString()).toBe('DIFFERENT');
  });

  it('can keep separate physical copies, and falls back to uploading with an older backend', async () => {
    const b = backend({ stored: { 'manga/A/1.jpg': 'SAME' } });
    const q = new UploadQueue({ ...b, dedupe: false });
    q.add([task('manga/B/1.jpg', 'SAME')]);
    await q.run();
    expect(b.api.contentLookup).not.toHaveBeenCalled();
    expect(b.objects.has('manga/B/1.jpg')).toBe(true);
    const old = backend({ stored: { 'manga/A/1.jpg': 'SAME' }, legacy: true });
    const q2 = new UploadQueue({ ...old });
    q2.add([task('manga/B/1.jpg', 'SAME'), task('manga/B/2.jpg', 'other')]);
    await q2.run();
    expect(q2.tasks.every((t) => t.status === STATUS.DONE)).toBe(true);
    expect(old.objects.has('manga/B/1.jpg')).toBe(true);
  });

  it('records uploads in batches so later imports find them', async () => {
    const b = backend();
    const q = new UploadQueue({ ...b, concurrency: 4 });
    q.add([1, 2, 3, 4].map((n) => task(`manga/S/${n}.jpg`, `page ${n}`)));
    await q.run();
    expect(b.index.size).toBe(4);
    expect(b.api.contentRecord.mock.calls.length).toBeLessThan(4);
    const again = new UploadQueue({ ...b });
    again.add([task('manga/T/copy.jpg', 'page 3')]);
    await again.run();
    expect(again.tasks[0].note).toBe('Reused');
  });
});

describe('NPC reproduction', () => {
  it('re-importing the manga folder fills all three chapters without uploading any duplicate', async () => {
    const { normalizePaths, detectCollection } = require('@/collection/detect');
    const { buildImportResults } = require('@/collection/buildSeries');
    const NPC = require('../fixtures/NPC-series.json');
    const counts = { 1: 4, 2: 3, 3: 5 };
    const stored = {};
    const local = [];
    for (const [ch, n] of Object.entries(counts)) {
      for (let i = 1; i <= n; i++) {
        const name = `${String(i).padStart(3, '0')}.webp`;
        stored[`manga/${ch}/${name}`] = `npc ${ch}-${i}`; // left by the failed import
        local.push({ path: `NPC/${ch}/${name}`, size: Buffer.byteLength(`npc ${ch}-${i}`), text: `npc ${ch}-${i}` });
      }
    }
    const b = backend({ stored });
    const plan = detectCollection(normalizePaths(local.map(({ path, size }) => ({ path, size }))));
    const q = new UploadQueue({ ...b, concurrency: 4 });
    q.add(local.map((f) => task(`manga/${f.path}`, f.text)));
    await q.run();
    expect(b.api.startUpload).not.toHaveBeenCalled();
    expect(q.tasks.every((t) => t.status === STATUS.DONE && t.note === 'Reused')).toBe(true);
    const s = plan.series[0];
    s.target = 'NPC-series.json';
    s.chapters.forEach((c) => { c.include = true; });
    const ok = new Set(q.tasks.map((t) => t.path));
    const [r] = buildImportResults([s], {
      existing: () => JSON.parse(JSON.stringify(NPC)), taken: new Set(['NPC-series.json']), policy: 'skip',
      gatewayBase: 'https://gw', storagePrefix: 'manga/', uploaded: (p) => ok.has(p),
    });
    expect(r.report.filled).toEqual(['1', '2']);
    expect(r.json.chapters['1'].groups[''][0]).toBe('https://gw/img/manga/NPC/1/001.webp');
    expect(r.json.chapters['3']).toEqual(NPC.chapters['3']);
    expect(r.problems).toEqual([]);
  });
});
