// ==UserScript==
// @name         Facaccimo private images for Cubari
// @namespace    facaccimo
// @version      1.2.1
// @description  Loads private Facaccimo images and archive/PDF pages on cubari.moe. The access key is stored in Tampermonkey, never in this file.
// @match        https://cubari.moe/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      run.app
// @noframes
// ==/UserScript==

/* global GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_deleteValue, GM_registerMenuCommand, unsafeWindow */
(function () {
  'use strict';

  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const MAX_BLOB_URLS = 200;
  const RECENT_MS = 10000;
  // Memory budget for downloaded pages (Tampermonkey value 'cacheMb', 32–1024).
  const CACHE_BYTES = Math.min(1024, Math.max(32, Number(GM_getValue('cacheMb', 192)) || 192)) * 1048576;
  const SIGN_BATCH_MS = 25;
  const SIGN_BATCH_MAX = 200;
  const MAX_PARALLEL = 4; // gateway downloads at once (document pages may be rendered on demand)

  // ---------- configuration (Tampermonkey storage) ----------

  function readGateway() {
    const raw = GM_getValue('gatewayUrl', '');
    try {
      const u = new URL(raw);
      // Only an HTTPS origin is accepted, so the key can never go over plain HTTP.
      return u.protocol === 'https:' ? u.origin : '';
    } catch (e) {
      return '';
    }
  }

  let gateway = readGateway();
  let imgPrefix = gateway ? gateway + '/img/' : '';
  let docPrefix = gateway ? gateway + '/doc/' : '';
  const key = () => GM_getValue('accessKey', '');

  GM_registerMenuCommand('Set gateway URL', () => {
    const v = prompt('Facaccimo image gateway URL (https://…run.app):', gateway);
    if (v === null) return;
    GM_setValue('gatewayUrl', v.trim());
    gateway = readGateway();
    imgPrefix = gateway ? gateway + '/img/' : '';
    docPrefix = gateway ? gateway + '/doc/' : '';
    alert(gateway ? 'Gateway set to ' + gateway : 'That is not an https:// URL; gateway cleared.');
  });
  GM_registerMenuCommand('Set access key', () => {
    const v = prompt('Read-only image access key (stored only in Tampermonkey):', '');
    if (v === null) return;
    GM_setValue('accessKey', v.trim());
    signCache.clear();
    alert('Access key saved.');
  });
  GM_registerMenuCommand('Remove access key', () => {
    GM_deleteValue('accessKey');
    signCache.clear();
    alert('Access key removed.');
  });
  GM_registerMenuCommand('Test connection', async () => {
    try {
      const r = await request('GET', gateway + '/healthz', { auth: false });
      if (r.status !== 200) throw new Error('health check answered ' + r.status);
      const probe = await request('POST', gateway + '/img-sign', { json: { paths: ['manga/__probe__.jpg'] } });
      if (probe.status === 401) throw new Error('the access key was rejected');
      alert('Gateway reachable, key accepted' + (probe.status === 501 ? ' (signed URLs disabled; using direct downloads).' : '.'));
    } catch (e) {
      alert('Test failed: ' + e.message);
    }
  });

  // Ordinary private images: /img/<path>. Archive and PDF pages: /doc/<id>/<page>.
  const DOC_RE = /^[A-Za-z0-9_-]{16}\/\d{1,6}$/;
  const isDocUrl = (url) => !!docPrefix && typeof url === 'string' && url.startsWith(docPrefix) && DOC_RE.test(url.slice(docPrefix.length).split(/[?#]/)[0]);
  const isGatewayUrl = (url) => (!!imgPrefix && typeof url === 'string' && url.startsWith(imgPrefix)) || isDocUrl(url);
  const objectPath = (url) => (isDocUrl(url) ? 'doc:' + url.slice(docPrefix.length).split(/[?#]/)[0] : decodeURIComponent(url.slice(imgPrefix.length).split(/[?#]/)[0]));
  const directUrl = (path) => (path.startsWith('doc:') ? docPrefix + path.slice(4) : imgPrefix + path.split('/').map(encodeURIComponent).join('/'));

  // Bounded parallelism for gateway downloads.
  let active = 0;
  const waiting = [];
  async function limited(fn) {
    if (active >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiting.shift();
      if (next) next();
    }
  }
  const headerType = (r) => {
    const m = /^content-type:\s*([^;\r\n]+)/im.exec(r.responseHeaders || '');
    return m ? m[1].trim() : '';
  };

  // ---------- authenticated requests (key never leaves this sandbox) ----------

  function request(method, url, { json, blob, auth = true } = {}) {
    return new Promise((resolve, reject) => {
      if (!gateway || new URL(url).origin !== gateway) return reject(new Error('Not the configured gateway'));
      const headers = {};
      if (auth) {
        const k = key();
        if (!k) return reject(new Error('No access key configured (Tampermonkey menu → Set access key)'));
        headers.Authorization = 'Bearer ' + k;
      }
      if (json) headers['Content-Type'] = 'application/json';
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        data: json ? JSON.stringify(json) : undefined,
        responseType: blob ? 'blob' : 'text',
        anonymous: true,
        redirect: 'error',
        timeout: 60000,
        onload: (r) => {
          // Defence in depth for managers that ignore redirect: 'error'.
          if (r.finalUrl && new URL(r.finalUrl).origin !== gateway) return reject(new Error('Gateway redirected; request dropped'));
          resolve(r);
        },
        onerror: () => reject(new Error('Network error')),
        ontimeout: () => reject(new Error('Timed out')),
      });
    });
  }

  // ---------- signed URL resolution, batched and cached ----------

  const signCache = new Map(); // path -> { url, expires }
  let signedSupported = true;
  let pendingPaths = new Map(); // path -> [resolve, reject][]
  let batchTimer = null;

  function flushBatch() {
    batchTimer = null;
    const batch = pendingPaths;
    pendingPaths = new Map();
    const paths = [...batch.keys()];
    for (let i = 0; i < paths.length; i += SIGN_BATCH_MAX) {
      const slice = paths.slice(i, i + SIGN_BATCH_MAX);
      request('POST', gateway + '/img-sign', { json: { paths: slice } })
        .then((r) => {
          if (r.status === 501) signedSupported = false;
          if (r.status === 401) throw new Error('Access key rejected');
          if (r.status !== 200) throw new Error('Signing failed: ' + r.status);
          const body = JSON.parse(r.responseText);
          const expires = Date.parse(body.expiresAt) - 60000;
          for (const p of slice) {
            const url = body.urls[p];
            if (url) signCache.set(p, { url, expires });
            for (const [res, rej] of batch.get(p)) url ? res(url) : rej(new Error('Not found'));
          }
        })
        .catch((e) => {
          for (const p of slice) for (const [, rej] of batch.get(p)) rej(e);
        });
    }
  }

  function signedUrl(path, force) {
    const hit = signCache.get(path);
    if (!force && hit && hit.expires > Date.now()) return Promise.resolve(hit.url);
    return new Promise((resolve, reject) => {
      if (!pendingPaths.has(path)) pendingPaths.set(path, []);
      pendingPaths.get(path).push([resolve, reject]);
      if (!batchTimer) batchTimer = setTimeout(flushBatch, SIGN_BATCH_MS);
    });
  }

  // ---------- fallback: download through the gateway into a blob URL ----------

  // path -> { url, bytes }, least recently used first. Bounded by bytes and by
  // count; an object URL still shown by an image in the page is never revoked.
  const blobUrls = new Map();
  const blobLoads = new Map();
  let cachedBytes = 0;

  function inUse() {
    const used = new Set();
    for (const el of document.querySelectorAll('img, source')) {
      const v = el.currentSrc || el.getAttribute('src') || el.getAttribute('srcset') || '';
      if (v.startsWith('blob:')) used.add(v.split(/\s/)[0]);
    }
    return used;
  }

  function drop(path) {
    const e = blobUrls.get(path);
    if (!e) return;
    blobUrls.delete(path);
    cachedBytes -= e.bytes;
    URL.revokeObjectURL(e.url);
  }

  function evict() {
    if (cachedBytes <= CACHE_BYTES && blobUrls.size <= MAX_BLOB_URLS) return;
    const used = inUse();
    for (const [path, e] of [...blobUrls]) {
      if (cachedBytes <= CACHE_BYTES && blobUrls.size <= MAX_BLOB_URLS) break;
      // Pages just handed to the reader may not be attached to an image yet.
      if (!used.has(e.url) && Date.now() - e.at > RECENT_MS) drop(path);
    }
  }

  function blobUrl(path) {
    const hit = blobUrls.get(path);
    if (hit) {
      blobUrls.delete(path);
      hit.at = Date.now();
      blobUrls.set(path, hit);
      return Promise.resolve(hit.url);
    }
    if (blobLoads.has(path)) return blobLoads.get(path);
    const p = getWithRetry(path)
      .then((r) => {
        if (r.status !== 200) throw new Error('Gateway answered ' + r.status);
        const e = { url: URL.createObjectURL(r.response), bytes: (r.response && r.response.size) || 0, at: Date.now() };
        blobUrls.set(path, e);
        cachedBytes += e.bytes;
        evict();
        return e.url;
      })
      .finally(() => blobLoads.delete(path));
    blobLoads.set(path, p);
    return p;
  }

  // Busy (503) and transient failures are retried with backoff; the key is only
  // ever sent to the configured gateway origin.
  async function getWithRetry(path) {
    let last;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        last = await limited(() => request('GET', directUrl(path), { blob: true }));
        if (last.status !== 503 && last.status !== 429 && last.status < 500) return last;
      } catch (e) {
        if (attempt === 3) throw e;
      }
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    }
    return last;
  }

  async function resolveImage(url, force) {
    const path = objectPath(url);
    // Document pages are generated by the gateway and are never signed.
    if (path.startsWith('doc:')) {
      if (force) drop(path);
      return blobUrl(path);
    }
    if (signedSupported) {
      try {
        return await signedUrl(path, force);
      } catch (e) {
        if (signedSupported) throw e;
      }
    }
    return blobUrl(path);
  }

  // ---------- hooking Cubari's image loading ----------

  const srcDesc = Object.getOwnPropertyDescriptor(page.HTMLImageElement.prototype, 'src');
  const srcsetDesc = Object.getOwnPropertyDescriptor(page.HTMLSourceElement.prototype, 'srcset');
  const origSetAttribute = page.Element.prototype.setAttribute;
  const origin = new WeakMap(); // element -> gateway URL it represents
  const generation = new WeakMap(); // element -> counter, so late results never overwrite newer src values

  function applyTo(el, gatewayUrl, setter, force) {
    const gen = (generation.get(el) || 0) + 1;
    generation.set(el, gen);
    origin.set(el, gatewayUrl);
    resolveImage(gatewayUrl, force).then(
      (real) => {
        if (generation.get(el) === gen) setter.call(el, real);
      },
      (e) => {
        if (generation.get(el) !== gen) return;
        console.warn('[facaccimo] could not load', objectPath(gatewayUrl), e.message);
        // An invalid data URL triggers Cubari's own error placeholder and retry UI.
        setter.call(el, 'data:,');
      }
    );
  }

  Object.defineProperty(page.HTMLImageElement.prototype, 'src', {
    configurable: true,
    enumerable: srcDesc.enumerable,
    get() {
      return srcDesc.get.call(this);
    },
    set(value) {
      if (isGatewayUrl(String(value))) return applyTo(this, String(value), srcDesc.set);
      generation.set(this, (generation.get(this) || 0) + 1);
      origin.delete(this);
      srcDesc.set.call(this, value);
    },
  });

  page.Element.prototype.setAttribute = function (name, value) {
    const n = String(name).toLowerCase();
    if (n === 'src' && this instanceof page.HTMLImageElement && isGatewayUrl(String(value))) {
      return applyTo(this, String(value), srcDesc.set);
    }
    if (n === 'srcset' && isGatewayUrl(String(value).trim().split(/\s+/)[0])) {
      const setter = this instanceof page.HTMLSourceElement ? srcsetDesc.set : function (v) { origSetAttribute.call(this, 'srcset', v); };
      return applyTo(this, String(value).trim().split(/\s+/)[0], setter);
    }
    return origSetAttribute.call(this, name, value);
  };

  // Expired signed URLs or transient failures: retry once with a fresh URL.
  page.addEventListener(
    'error',
    (e) => {
      const el = e.target;
      if (!(el instanceof page.HTMLImageElement) || !origin.has(el) || el.dataset.facaccimoRetried) return;
      el.dataset.facaccimoRetried = '1';
      e.stopImmediatePropagation();
      applyTo(el, origin.get(el), srcDesc.set, true);
    },
    true
  );
  page.addEventListener(
    'load',
    (e) => {
      if (e.target instanceof page.HTMLImageElement) delete e.target.dataset.facaccimoRetried;
    },
    true
  );

  // Server-rendered and innerHTML-inserted images bypass the setters above.
  function scan(node) {
    if (node.nodeType !== 1) return;
    const list = node.matches('img[src], source[srcset], img[srcset]') ? [node] : [];
    list.push(...node.querySelectorAll('img[src], source[srcset], img[srcset]'));
    for (const el of list) {
      const src = el.getAttribute('src');
      if (src && isGatewayUrl(src)) applyTo(el, src, srcDesc.set);
      const srcset = el.getAttribute('srcset');
      const first = srcset && srcset.trim().split(/\s+/)[0];
      if (first && isGatewayUrl(first)) {
        applyTo(el, first, el instanceof page.HTMLSourceElement ? srcsetDesc.set : function (v) { origSetAttribute.call(this, 'srcset', v); });
      }
    }
  }
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) scan(n);
  }).observe(document, { childList: true, subtree: true });

  // Cubari's chapter download calls fetch() on the first page and, if that
  // throws, rewrites every URL to its public image proxy. Gateway URLs are
  // therefore always answered here (never thrown), so private URLs are never
  // handed to a third party; errors become HTTP error responses instead.
  const origFetch = page.fetch;
  page.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input && input.url;
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (!isGatewayUrl(url) || method !== 'GET') return origFetch.call(this, input, init);
    return getWithRetry(objectPath(url)).then(
      (r) => new page.Response(r.status === 200 ? r.response : null, { status: r.status, headers: { 'Content-Type': (r.status === 200 && (headerType(r) || (r.response && r.response.type))) || 'application/octet-stream' } }),
      () => new page.Response(null, { status: 502 })
    );
  };

  // Release object URLs when leaving the reader (Cubari is a single-page app).
  page.addEventListener('pagehide', (e) => {
    if (e.persisted) return; // kept in the back/forward cache: its images still show these URLs
    for (const path of [...blobUrls.keys()]) drop(path);
  });

  if (!gateway) console.info('[facaccimo] Set the gateway URL from the Tampermonkey menu.');
})();
