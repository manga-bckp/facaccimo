import SparkMD5 from 'spark-md5';

const MiB = 1024 * 1024;

export const STATUS = {
  QUEUED: 'queued',
  HASHING: 'hashing',
  UPLOADING: 'uploading',
  VERIFYING: 'verifying',
  DONE: 'done',
  SKIPPED: 'skipped',
  CONFLICT: 'conflict',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

const FINAL = new Set([STATUS.DONE, STATUS.SKIPPED, STATUS.CONFLICT, STATUS.FAILED, STATUS.CANCELLED]);

// Base64 MD5, the same encoding Cloud Storage reports as md5Hash, so local files
// can be compared with stored objects without downloading them.
export async function md5Base64(blob) {
  const spark = new SparkMD5.ArrayBuffer();
  const step = 4 * MiB;
  for (let offset = 0; offset < blob.size; offset += step) {
    spark.append(await blob.slice(offset, offset + step).arrayBuffer());
  }
  const raw = spark.end(true);
  return btoa(raw);
}

export class UploadError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

// PUTs one byte range of a resumable session with XHR (fetch has no upload progress).
export function xhrPut(url, body, { contentRange, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    if (contentRange) xhr.setRequestHeader('Content-Range', contentRange);
    xhr.upload.onprogress = (e) => onProgress && onProgress(e.loaded);
    xhr.onload = () => resolve({ status: xhr.status, range: xhr.getResponseHeader('Range') });
    xhr.onerror = () => reject(new UploadError('Network error', { retryable: true }));
    xhr.ontimeout = () => reject(new UploadError('Timed out', { retryable: true }));
    if (signal) {
      if (signal.aborted) return reject(new UploadError('Cancelled'));
      signal.addEventListener('abort', () => xhr.abort());
      xhr.onabort = () => reject(new UploadError('Cancelled'));
    }
    xhr.send(body);
  });
}

function nextOffset(range) {
  const m = /bytes=0-(\d+)/.exec(range || '');
  return m ? Number(m[1]) + 1 : 0;
}

/**
 * Uploads files directly from the browser to Cloud Storage through resumable
 * sessions the backend authorizes. Each task: { path, file, size }.
 *
 * remote(path) -> Promise<{ md5, generation } | null> tells what is already stored;
 * identical objects are skipped, so re-running an import never re-uploads.
 */
export class UploadQueue {
  constructor({
    api,
    remote,
    put = xhrPut,
    hash = md5Base64,
    concurrency = 4,
    chunkSize = 16 * MiB,
    maxRetries = 5,
    conflictPolicy = 'skip',
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now(),
    onChange = () => {},
  }) {
    Object.assign(this, { api, remote, put, hash, chunkSize, maxRetries, conflictPolicy, sleep, now, onChange });
    this.concurrency = concurrency;
    this.tasks = [];
    this.paused = false;
    this.running = 0;
    this.controller = new AbortController();
    this.samples = [];
    this.waiters = [];
  }

  add(items) {
    for (const item of items) {
      this.tasks.push({ ...item, status: STATUS.QUEUED, sent: 0, attempts: 0, error: '', md5: null });
    }
    this.changed();
  }

  get stats() {
    const s = { total: this.tasks.length, bytesTotal: 0, bytesDone: 0 };
    for (const st of Object.values(STATUS)) s[st] = 0;
    for (const t of this.tasks) {
      s[t.status]++;
      s.bytesTotal += t.size;
      s.bytesDone += t.status === STATUS.SKIPPED || t.status === STATUS.DONE ? t.size : t.sent;
    }
    const recent = this.samples.filter((x) => this.now() - x.at < 10000);
    const bytes = recent.reduce((n, x) => n + x.bytes, 0);
    const span = recent.length ? Math.max(1, this.now() - recent[0].at) : 1;
    s.speed = recent.length ? (bytes / span) * 1000 : 0;
    const pending = s.bytesTotal - s.bytesDone;
    s.eta = s.speed > 0 ? Math.round(pending / s.speed) : null;
    s.finished = this.tasks.every((t) => FINAL.has(t.status));
    return s;
  }

  changed() {
    this.onChange(this.stats);
  }

  record(bytes) {
    this.samples.push({ at: this.now(), bytes });
    if (this.samples.length > 500) this.samples.splice(0, 250);
  }

  pause() {
    this.paused = true;
    this.changed();
  }

  resume() {
    this.paused = false;
    this.waiters.splice(0).forEach((w) => w());
    this.changed();
  }

  cancel() {
    this.controller.abort();
    for (const t of this.tasks) if (!FINAL.has(t.status)) t.status = STATUS.CANCELLED;
    this.resume();
  }

  retryFailed() {
    for (const t of this.tasks) {
      if (t.status === STATUS.FAILED) Object.assign(t, { status: STATUS.QUEUED, attempts: 0, error: '', sent: 0 });
    }
    if (this.controller.signal.aborted) this.controller = new AbortController();
    return this.run();
  }

  // Resolves a conflicting task; choice: 'replace' | 'skip'.
  resolve(task, choice) {
    if (task.status !== STATUS.CONFLICT) return;
    task.status = choice === 'replace' ? STATUS.QUEUED : STATUS.SKIPPED;
    task.forceReplace = choice === 'replace';
    this.changed();
  }

  async waitWhilePaused() {
    while (this.paused && !this.controller.signal.aborted) await new Promise((r) => this.waiters.push(r));
  }

  async run() {
    const next = () => this.tasks.find((t) => t.status === STATUS.QUEUED && !t.claimed);
    const worker = async () => {
      for (;;) {
        await this.waitWhilePaused();
        if (this.controller.signal.aborted) return;
        const task = next();
        if (!task) return;
        task.claimed = true;
        try {
          await this.process(task);
        } finally {
          task.claimed = false;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, this.concurrency) }, worker));
    this.changed();
    return this.stats;
  }

  async process(task) {
    const signal = this.controller.signal;
    try {
      task.status = STATUS.HASHING;
      this.changed();
      task.md5 = task.md5 || (await this.hash(task.file));
      const existing = await this.remote(task.path);
      let replaceGeneration = null;
      if (existing) {
        if (existing.md5 && existing.md5 === task.md5) {
          task.status = STATUS.SKIPPED;
          task.note = 'Already uploaded';
          return this.changed();
        }
        if (!task.forceReplace && this.conflictPolicy !== 'replace') {
          task.status = this.conflictPolicy === 'ask' ? STATUS.CONFLICT : STATUS.SKIPPED;
          task.note = 'A different file already exists at this path';
          return this.changed();
        }
        replaceGeneration = existing.generation;
      }
      for (;;) {
        try {
          await this.upload(task, replaceGeneration, signal);
          break;
        } catch (e) {
          if (signal.aborted) throw e;
          if (e.status === 409 || e.status === 412) {
            task.status = STATUS.CONFLICT;
            task.note = 'The stored file changed during the upload';
            return this.changed();
          }
          task.attempts++;
          if (!e.retryable || task.attempts > this.maxRetries) throw e;
          await this.sleep(Math.min(30000, 1000 * 2 ** (task.attempts - 1)) * (0.75 + Math.random() / 2));
          await this.waitWhilePaused();
        }
      }
      task.status = STATUS.VERIFYING;
      this.changed();
      const verified = await this.api.verifyUpload(task.path, task.md5);
      task.generation = verified.generation;
      task.status = STATUS.DONE;
      task.session = null;
    } catch (e) {
      task.status = signal.aborted ? STATUS.CANCELLED : STATUS.FAILED;
      task.error = e.message || String(e);
    }
    this.changed();
  }

  async upload(task, replaceGeneration, signal) {
    if (!task.session) {
      try {
        const res = await this.api.startUpload({
          path: task.path,
          size: task.size,
          ...(replaceGeneration ? { replaceGeneration } : {}),
        });
        // A session URL authorizes writing this object: it stays in memory only.
        task.session = res.uploadUrl;
        task.sent = 0;
      } catch (e) {
        throw new UploadError(e.message, { status: e.status, retryable: !e.status || e.status >= 500 || e.status === 429 });
      }
    } else if (task.sent > 0 && task.sent < task.size) {
      const probe = await this.put(task.session, null, { contentRange: `bytes */${task.size}`, signal });
      if (probe.status === 200 || probe.status === 201) {
        task.sent = task.size;
        return;
      }
      task.sent = probe.status === 308 ? nextOffset(probe.range) : 0;
    }
    task.status = STATUS.UPLOADING;
    this.changed();
    while (task.sent < task.size) {
      const start = task.sent;
      const end = Math.min(task.size, start + this.chunkSize);
      let reported = 0;
      const res = await this.put(task.session, task.file.slice(start, end), {
        contentRange: `bytes ${start}-${end - 1}/${task.size}`,
        signal,
        onProgress: (loaded) => {
          this.record(loaded - reported);
          reported = loaded;
          task.sent = start + loaded;
          this.changed();
        },
      });
      if (res.status === 200 || res.status === 201) {
        task.sent = task.size;
        return;
      }
      if (res.status === 308) {
        task.sent = nextOffset(res.range);
        continue;
      }
      if (res.status === 404 || res.status === 410) task.session = null;
      throw new UploadError(`Storage answered ${res.status}`, {
        status: res.status,
        retryable: res.status >= 500 || res.status === 408 || res.status === 429 || res.status === 404 || res.status === 410,
      });
    }
  }
}

// Caches recursive listings per series folder so existence checks for a whole
// collection cost one paged listing per series instead of one request per file.
export function remoteIndex(list) {
  const cache = new Map();
  const load = (prefix) => {
    if (!cache.has(prefix)) {
      cache.set(prefix, (async () => {
        const map = new Map();
        let pageToken;
        do {
          const page = await list(prefix, { recursive: '1', limit: 1000, pageToken });
          for (const f of page.files) map.set(f.path, { md5: f.md5, generation: f.generation, size: f.size });
          pageToken = page.nextPageToken;
        } while (pageToken);
        return map;
      })());
    }
    return cache.get(prefix);
  };
  const seriesPrefix = (path) => path.split('/').slice(0, 2).join('/') + '/';
  return {
    lookup: async (path) => (await load(seriesPrefix(path))).get(path) || null,
    has: async (path) => (await load(seriesPrefix(path))).has(path),
    preload: (prefix) => load(prefix),
    invalidate: () => cache.clear(),
  };
}
