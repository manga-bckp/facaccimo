/**
 * @jest-environment node
 */
global.Blob = global.Blob || require('buffer').Blob;
import { unzipSync } from 'fflate';
import { keepBothPath, planTransfer, runTransfer } from '@/cloud/transfer';
import { ThumbLoader } from '@/cloud/thumbs';
import { downloadZip } from '@/cloud/zipDownload';

global.URL.createObjectURL = global.URL.createObjectURL || (() => `blob:${Math.random()}`);
global.URL.revokeObjectURL = global.URL.revokeObjectURL || (() => {});

function fakeStore(initial) {
  const objects = new Map(Object.entries(initial));
  const conflict = () => Object.assign(new Error('Destination already exists'), { status: 409 });
  const api = {
    async copy(from, to, { overwrite } = {}) {
      if (objects.has(to) && !overwrite) throw conflict();
      objects.set(to, objects.get(from));
    },
    async move(from, to, opts) {
      await api.copy(from, to, opts);
      objects.delete(from);
    },
  };
  return { objects, api };
}

describe('transfers', () => {
  it('names a kept copy after the first free number', () => {
    const taken = new Set(['m/a/01 (2).jpg']);
    expect(keepBothPath('m/a/01.jpg', (p) => taken.has(p))).toBe('m/a/01 (3).jpg');
    expect(keepBothPath('m/a/README', () => false)).toBe('m/a/README (2)');
  });

  it('moves a folder keeping its structure and applies a conflict choice to all', async () => {
    const s = fakeStore({ 'manga/A/1/01.jpg': 'a', 'manga/A/1/02.jpg': 'b', 'manga/A/2/01.jpg': 'c', 'manga/B/A/1/01.jpg': 'old', 'manga/B/A/1/02.jpg': 'old2' });
    const items = planTransfer([...s.objects.keys()].filter((k) => k.startsWith('manga/A/')).map((path) => ({ path })), 'manga/A/', 'manga/B/A/');
    const ask = jest.fn(async () => ({ choice: 'keepBoth', all: true }));
    const checkpoints = [];
    const r = await runTransfer({ items, mode: 'move', api: s.api, ask, exists: (p) => s.objects.has(p), concurrency: 2, checkpoint: (st) => checkpoints.push(st.pending.length) });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(r.done).toHaveLength(3);
    expect([...s.objects.keys()].sort()).toEqual(['manga/B/A/1/01 (2).jpg', 'manga/B/A/1/01.jpg', 'manga/B/A/1/02 (2).jpg', 'manga/B/A/1/02.jpg', 'manga/B/A/2/01.jpg']);
    expect(s.objects.get('manga/B/A/1/01.jpg')).toBe('old');
    expect(checkpoints[checkpoints.length - 1]).toBe(0);
  });

  it('skips, replaces and reports failures without stopping', async () => {
    const s = fakeStore({ 'm/a.jpg': 'new', 'm/b.jpg': 'new', 'd/a.jpg': 'old' });
    s.api.copy = ((orig) => async (from, to, o) => {
      if (from === 'm/b.jpg') throw new Error('network');
      return orig(from, to, o);
    })(s.api.copy);
    const skip = await runTransfer({ items: planTransfer([{ path: 'm/a.jpg' }, { path: 'm/b.jpg' }], 'm/', 'd/'), mode: 'copy', policy: 'skip', api: s.api });
    expect([skip.skipped.length, skip.failed.length, skip.failed[0].error]).toEqual([1, 1, 'network']);
    await runTransfer({ items: planTransfer([{ path: 'm/a.jpg' }], 'm/', 'd/'), mode: 'copy', policy: 'replace', api: s.api });
    expect(s.objects.get('d/a.jpg')).toBe('new');
  });
});

describe('ThumbLoader', () => {
  const file = (n) => ({ path: `manga/A/${n}.jpg`, md5: `m${n}` });
  const okFetch = () => jest.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['x']) }));

  it('signs in batches, bounds concurrency and caches', async () => {
    let active = 0;
    let peak = 0;
    const fetchImpl = jest.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return { ok: true, status: 200, blob: async () => new Blob(['x']) };
    });
    const sign = jest.fn(async (paths) => ({ urls: Object.fromEntries(paths.map((p) => [p, `https://s/${p}`])), expiresAt: new Date(Date.now() + 600e3).toISOString() }));
    const t = new ThumbLoader({ sign, fetchImpl, concurrency: 3, resize: async (b) => b, db: Promise.resolve(null) });
    const ready = [];
    for (let i = 0; i < 12; i++) t.want(file(i), (u) => ready.push(u));
    await new Promise((r) => setTimeout(r, 60));
    expect(ready).toHaveLength(12);
    expect(peak).toBeLessThanOrEqual(3);
    expect(sign.mock.calls.length).toBeLessThanOrEqual(5);
    expect(t.want(file(0), () => {})).toMatch(/^blob:/);
  });

  it('drops stale results after navigating and re-signs expired URLs', async () => {
    let calls = 0;
    const fetchImpl = jest.fn(async () => (calls++ === 0 ? { ok: false, status: 403 } : { ok: true, status: 200, blob: async () => new Blob(['x']) }));
    const sign = jest.fn(async (paths) => ({ urls: Object.fromEntries(paths.map((p) => [p, 'https://s'])) }));
    const t = new ThumbLoader({ sign, fetchImpl, concurrency: 1, resize: async (b) => b, db: Promise.resolve(null) });
    const got = jest.fn();
    t.want(file(1), got);
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledTimes(2);

    const slow = new ThumbLoader({ sign, fetchImpl: okFetch(), concurrency: 1, resize: async (b) => b, db: Promise.resolve(null) });
    const stale = jest.fn();
    slow.want(file(2), stale);
    slow.want(file(3), stale);
    slow.reset();
    await new Promise((r) => setTimeout(r, 10));
    expect(stale).not.toHaveBeenCalled();
  });
});

describe('downloadZip', () => {
  const sign = async (paths) => ({ urls: Object.fromEntries(paths.map((p) => [p, `https://s/${encodeURIComponent(p)}`])) });
  const files = [{ path: 'manga/Tusk/Ch 1/01.jpg' }, { path: 'manga/Tusk/Ch 1/02.jpg' }, { path: 'manga/Tusk/cover.jpg' }];
  const body = (u) => new TextEncoder().encode(decodeURIComponent(u.split('/').pop()));

  it('streams files into a ZIP keeping relative paths and names', async () => {
    const chunks = [];
    const sink = { write: (c) => chunks.push(c), close: jest.fn(), abort: jest.fn() };
    const fetchImpl = async (u) => ({ ok: true, status: 200, arrayBuffer: async () => body(u).buffer });
    await downloadZip({ files, root: 'manga/', sink, sign, fetchImpl });
    const out = unzipSync(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    expect(Object.keys(out).sort()).toEqual(['Tusk/Ch 1/01.jpg', 'Tusk/Ch 1/02.jpg', 'Tusk/cover.jpg']);
    expect(sink.close).toHaveBeenCalled();
  });

  it('aborts instead of producing an incomplete archive', async () => {
    const sink = { write: jest.fn(), close: jest.fn(), abort: jest.fn() };
    const fetchImpl = async (u) => (u.includes('02') ? { ok: false, status: 404 } : { ok: true, status: 200, arrayBuffer: async () => body(u).buffer });
    await expect(downloadZip({ files, root: 'manga/', sink, sign, fetchImpl })).rejects.toThrow('02.jpg');
    expect(sink.abort).toHaveBeenCalled();
    expect(sink.close).not.toHaveBeenCalled();
  });
});
