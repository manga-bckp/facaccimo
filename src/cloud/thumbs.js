const DB_NAME = 'facaccimo-thumbs';
const STORE = 'thumbs';
const THUMB_PX = 200;

// Small local cache of downscaled previews, keyed by path and checksum so a
// replaced image never shows an old preview. Originals are never modified and
// nothing is uploaded: the cache lives only in this browser.
function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE).createIndex('at', 'at');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export async function downscale(blob, px = THUMB_PX) {
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') return blob;
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, px / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close && bmp.close();
  return new Promise((r) => canvas.toBlob((b) => r(b || blob), 'image/webp', 0.7));
}

/**
 * Loads previews for visible items only, a few at a time. Calling `reset()`
 * when the folder changes cancels everything in flight, so a slow response can
 * never fill the new folder with images from the old one.
 */
export class ThumbLoader {
  constructor({ sign, fetchImpl = (u, o) => fetch(u, o), concurrency = 6, maxCached = 400, resize = downscale, persistMax = 20000, db = openDb() } = {}) {
    Object.assign(this, { sign, fetchImpl, concurrency, maxCached, resize, persistMax });
    this.db = db;
    this.urls = new Map();
    this.signed = new Map();
    this.waiting = [];
    this.active = 0;
    this.epoch = 0;
    this.controllers = new Set();
    this.requests = 0;
  }

  key(file) {
    return `${file.path}#${file.md5 || file.generation || ''}`;
  }

  // Returns an object URL now if cached, otherwise schedules a load.
  want(file, onReady) {
    const key = this.key(file);
    const url = this.urls.get(key);
    if (url) {
      this.urls.delete(key);
      this.urls.set(key, url);
      return url;
    }
    if (!this.waiting.some((w) => w.key === key)) this.waiting.push({ key, file, onReady, epoch: this.epoch });
    // Requests made in the same tick (one render) are signed together.
    if (!this.scheduled) {
      this.scheduled = true;
      Promise.resolve().then(() => {
        this.scheduled = false;
        this.pump();
      });
    }
    return null;
  }

  // Only items still visible should load; everything else is dropped.
  retain(keys) {
    const keep = new Set(keys);
    this.waiting = this.waiting.filter((w) => keep.has(w.key));
  }

  reset() {
    this.epoch++;
    this.waiting = [];
    this.controllers.forEach((c) => c.abort());
    this.controllers.clear();
  }

  destroy() {
    this.reset();
    this.urls.forEach((u) => URL.revokeObjectURL(u));
    this.urls.clear();
  }

  remember(key, blob) {
    this.urls.set(key, URL.createObjectURL(blob));
    while (this.urls.size > this.maxCached) {
      const [oldKey, oldUrl] = this.urls.entries().next().value;
      URL.revokeObjectURL(oldUrl);
      this.urls.delete(oldKey);
    }
    return this.urls.get(key);
  }

  async signBatch(files) {
    const now = Date.now();
    const need = files.filter((f) => !(this.signed.get(f.path) && this.signed.get(f.path).until > now));
    if (need.length) {
      this.requests++;
      const { urls, expiresAt } = await this.sign(need.map((f) => f.path));
      // Renew a minute early so a URL never expires mid-download.
      const until = (expiresAt ? Date.parse(expiresAt) : now + 5 * 60e3) - 60e3;
      for (const [p, u] of Object.entries(urls)) this.signed.set(p, { url: u, until });
      if (this.signed.size > 4000) this.signed.clear();
    }
  }

  async pump() {
    if (this.active >= this.concurrency || !this.waiting.length) return;
    const ahead = this.waiting.slice(0, 200).map((w) => w.file);
    const batch = this.waiting.splice(0, Math.max(1, this.concurrency - this.active));
    this.active += batch.length;
    const epoch = this.epoch;
    try {
      const fromDb = await Promise.all(batch.map((w) => this.readDb(w.key)));
      if (fromDb.some((b) => !b)) {
        // Sign what is queued next too, so following batches need no request.
        this.signing = this.signing || this.signBatch(ahead).catch(() => {}).finally(() => { this.signing = null; });
        await this.signing;
        await this.signBatch(batch.filter((w, i) => !fromDb[i]).map((w) => w.file)).catch(() => {});
      }
      await Promise.all(batch.map(async (w, i) => {
        if (epoch !== this.epoch) return;
        let blob = fromDb[i];
        if (!blob) blob = await this.download(w.file, epoch).catch(() => null);
        if (!blob || epoch !== this.epoch) return;
        w.onReady(this.remember(w.key, blob));
      }));
    } finally {
      this.active -= batch.length;
      this.pump();
    }
  }

  async download(file, epoch, retried = false) {
    const s = this.signed.get(file.path);
    if (!s) return null;
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const res = await this.fetchImpl(s.url, { signal: controller.signal });
      if (res.status === 400 || res.status === 403) {
        // Expired or revoked signature: sign again once.
        if (retried) return null;
        this.signed.delete(file.path);
        await this.signBatch([file]);
        return this.download(file, epoch, true);
      }
      if (!res.ok) return null;
      const small = await this.resize(await res.blob());
      if (epoch === this.epoch) this.writeDb(this.key(file), small);
      return small;
    } finally {
      this.controllers.delete(controller);
    }
  }

  async readDb(key) {
    const db = await this.db;
    if (!db) return null;
    return new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result ? req.result.blob : null);
      req.onerror = () => resolve(null);
    });
  }

  async writeDb(key, blob) {
    const db = await this.db;
    if (!db) return;
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.put({ blob, at: Date.now() }, key);
    const count = store.count();
    count.onsuccess = () => {
      if (count.result <= this.persistMax) return;
      // Evict the oldest tenth when the cache grows past its bound.
      let left = Math.ceil(this.persistMax / 10);
      store.index('at').openCursor().onsuccess = (e) => {
        const c = e.target.result;
        if (c && left-- > 0) {
          c.delete();
          c.continue();
        }
      };
    };
  }
}
