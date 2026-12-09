/**
 * @jest-environment node
 */
global.Blob = global.Blob || require('buffer').Blob;
global.btoa = global.btoa || ((s) => Buffer.from(s, 'binary').toString('base64'));
import { UploadQueue, STATUS, md5Base64, remoteIndex } from '@/cloud/uploader';
import { createHash } from 'crypto';

const blob = (text) => new Blob([text]);
const md5 = (text) => createHash('md5').update(text).digest('base64');

function fakeStorage({ failFirstPuts = 0, existing = {} } = {}) {
  const objects = new Map(Object.entries(existing));
  const sessions = new Map();
  let puts = 0;
  const api = {
    startUpload: jest.fn(async ({ path, replaceGeneration }) => {
      if (objects.has(path) && !replaceGeneration) throw Object.assign(new Error('exists'), { status: 409 });
      const url = `https://storage.example/session/${sessions.size}`;
      sessions.set(url, { path, received: [] });
      return { uploadUrl: url };
    }),
    verifyUpload: jest.fn(async (path, hash) => {
      const o = objects.get(path);
      if (!o || o.md5 !== hash) throw Object.assign(new Error('mismatch'), { status: 422 });
      return { generation: o.generation };
    }),
  };
  const put = jest.fn(async (url, body, { contentRange, onProgress }) => {
    const s = sessions.get(url);
    const total = Number(contentRange.split('/')[1]);
    if (body === null) {
      const got = s.received.length;
      return got ? { status: 308, range: `bytes=0-${got - 1}` } : { status: 308, range: null };
    }
    puts++;
    if (puts <= failFirstPuts) throw Object.assign(new Error('Network error'), { retryable: true });
    const bytes = Buffer.from(await body.arrayBuffer());
    s.received.push(...bytes);
    onProgress(bytes.length);
    if (s.received.length >= total) {
      const data = Buffer.from(s.received);
      objects.set(s.path, { md5: createHash('md5').update(data).digest('base64'), generation: String(Date.now()), data });
      return { status: 200 };
    }
    return { status: 308, range: `bytes=0-${s.received.length - 1}` };
  });
  const remote = async (path) => {
    const o = objects.get(path);
    return o ? { md5: o.md5, generation: o.generation } : null;
  };
  return { api, put, remote, objects };
}

const task = (path, text) => ({ path, file: blob(text), size: Buffer.byteLength(text) });

describe('md5Base64', () => {
  it('matches the md5Hash encoding Cloud Storage reports', async () => {
    expect(await md5Base64(blob('hello world'))).toBe(md5('hello world'));
  });
});

describe('UploadQueue', () => {
  it('uploads in chunks, verifies, and preserves the original bytes and path', async () => {
    const s = fakeStorage();
    const q = new UploadQueue({ api: s.api, put: s.put, remote: s.remote, chunkSize: 4 });
    q.add([task('manga/Sacred Heart Baptism/01.jpg', 'abcdefghij'), task('manga/NU：カーニバル/02.jpg', 'xyz')]);
    const stats = await q.run();
    expect(stats.done).toBe(2);
    expect(s.objects.get('manga/Sacred Heart Baptism/01.jpg').data.toString()).toBe('abcdefghij');
    expect(s.objects.has('manga/NU：カーニバル/02.jpg')).toBe(true);
    expect(s.put.mock.calls.filter((c) => c[1]).map((c) => c[2].contentRange)).toEqual(
      expect.arrayContaining(['bytes 0-3/10', 'bytes 4-7/10', 'bytes 8-9/10', 'bytes 0-2/3'])
    );
    expect(stats.bytesDone).toBe(13);
  });

  it('skips identical files already in storage without uploading', async () => {
    const s = fakeStorage({ existing: { 'manga/A/1.jpg': { md5: md5('same'), generation: '1' } } });
    const q = new UploadQueue({ api: s.api, put: s.put, remote: s.remote });
    q.add([task('manga/A/1.jpg', 'same')]);
    const stats = await q.run();
    expect(stats.skipped).toBe(1);
    expect(s.api.startUpload).not.toHaveBeenCalled();
  });

  it('never overwrites a different stored file unless the policy says so', async () => {
    const existing = { 'manga/A/1.jpg': { md5: md5('old'), generation: '5' } };
    const skip = fakeStorage({ existing: { ...existing } });
    const q1 = new UploadQueue({ api: skip.api, put: skip.put, remote: skip.remote, conflictPolicy: 'ask' });
    q1.add([task('manga/A/1.jpg', 'new')]);
    expect((await q1.run()).conflict).toBe(1);
    expect(skip.api.startUpload).not.toHaveBeenCalled();

    q1.resolve(q1.tasks[0], 'replace');
    await q1.run();
    expect(skip.api.startUpload).toHaveBeenCalledWith(expect.objectContaining({ replaceGeneration: '5' }));
    expect(q1.tasks[0].status).toBe(STATUS.DONE);
  });

  it('retries transient failures with backoff and resumes from the stored offset', async () => {
    const s = fakeStorage({ failFirstPuts: 2 });
    const sleep = jest.fn(async () => {});
    const q = new UploadQueue({ api: s.api, put: s.put, remote: s.remote, chunkSize: 4, sleep });
    q.add([task('manga/A/1.jpg', 'abcdefghij')]);
    const stats = await q.run();
    expect(stats.done).toBe(1);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(s.objects.get('manga/A/1.jpg').data.toString()).toBe('abcdefghij');
  });

  it('reports permanent failures and lets them be retried', async () => {
    const s = fakeStorage();
    s.api.startUpload.mockRejectedValueOnce(Object.assign(new Error('Unsupported image type'), { status: 415 }));
    const q = new UploadQueue({ api: s.api, put: s.put, remote: s.remote });
    q.add([task('manga/A/1.jpg', 'abc')]);
    expect((await q.run()).failed).toBe(1);
    expect(q.tasks[0].error).toBe('Unsupported image type');
    expect((await q.retryFailed()).done).toBe(1);
  });

  it('pauses, resumes and cancels', async () => {
    const s = fakeStorage();
    const slowPut = async (...args) => {
      await new Promise((r) => setTimeout(r, 20));
      return s.put(...args);
    };
    const q = new UploadQueue({ api: s.api, put: slowPut, remote: s.remote, concurrency: 1 });
    q.add([task('manga/A/1.jpg', 'a'), task('manga/A/2.jpg', 'b'), task('manga/A/3.jpg', 'c')]);
    q.pause();
    const running = q.run();
    await new Promise((r) => setTimeout(r, 10));
    expect(s.api.startUpload).not.toHaveBeenCalled();
    q.resume();
    await new Promise((r) => setTimeout(r, 5));
    q.cancel();
    const stats = await running;
    expect(stats.cancelled + stats.done).toBe(3);
    expect(stats.cancelled).toBeGreaterThan(0);
  });

  it('respects the concurrency limit', async () => {
    const s = fakeStorage();
    let active = 0;
    let peak = 0;
    const put = async (...args) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return s.put(...args);
    };
    const q = new UploadQueue({ api: s.api, put, remote: s.remote, concurrency: 3 });
    q.add(Array.from({ length: 12 }, (_, i) => task(`manga/A/${i}.jpg`, `p${i}`)));
    await q.run();
    expect(peak).toBe(3);
  });
});

describe('remoteIndex', () => {
  it('lists each series once, following pages', async () => {
    const list = jest.fn(async (prefix, { pageToken }) => (pageToken
      ? { files: [{ path: `${prefix}2.jpg`, md5: 'b', generation: '2' }], nextPageToken: null }
      : { files: [{ path: `${prefix}1.jpg`, md5: 'a', generation: '1' }], nextPageToken: 't' }));
    const idx = remoteIndex(list);
    expect(await idx.lookup('manga/A/2.jpg')).toEqual({ md5: 'b', generation: '2', size: undefined });
    expect(await idx.lookup('manga/A/1.jpg')).toMatchObject({ md5: 'a' });
    expect(await idx.lookup('manga/A/3.jpg')).toBe(null);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[0][0]).toBe('manga/A/');
  });
});
