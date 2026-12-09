// ==UserScript==
// @name         Facaccimo private images for Cubari
// @namespace    facaccimo
// @version      1.0.0
// @description  Loads images from your private Facaccimo image gateway on cubari.moe. The access key is stored in Tampermonkey, never in this file.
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
  const MAX_BLOB_URLS = 60;
  const SIGN_BATCH_MS = 25;
  const SIGN_BATCH_MAX = 200;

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
  const key = () => GM_getValue('accessKey', '');

  GM_registerMenuCommand('Set gateway URL', () => {
    const v = prompt('Facaccimo image gateway URL (https://…run.app):', gateway);
    if (v === null) return;
    GM_setValue('gatewayUrl', v.trim());
    gateway = readGateway();
    imgPrefix = gateway ? gateway + '/img/' : '';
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

  const isGatewayUrl = (url) => !!imgPrefix && typeof url === 'string' && url.startsWith(imgPrefix);
  const objectPath = (url) => decodeURIComponent(url.slice(imgPrefix.length).split(/[?#]/)[0]);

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

  const blobUrls = new Map(); // path -> objectURL, in insertion order for LRU eviction
  const blobLoads = new Map();

  function blobUrl(path) {
    if (blobUrls.has(path)) {
      const u = blobUrls.get(path);
      blobUrls.delete(path);
      blobUrls.set(path, u);
      return Promise.resolve(u);
    }
    if (blobLoads.has(path)) return blobLoads.get(path);
    const p = request('GET', imgPrefix + path.split('/').map(encodeURIComponent).join('/'), { blob: true })
      .then((r) => {
        if (r.status !== 200) throw new Error('Gateway answered ' + r.status);
        const u = URL.createObjectURL(r.response);
        blobUrls.set(path, u);
        while (blobUrls.size > MAX_BLOB_URLS) {
          const [oldPath, oldUrl] = blobUrls.entries().next().value;
          blobUrls.delete(oldPath);
          URL.revokeObjectURL(oldUrl);
        }
        return u;
      })
      .finally(() => blobLoads.delete(path));
    blobLoads.set(path, p);
    return p;
  }

  async function resolveImage(url, force) {
    const path = objectPath(url);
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

  // Cubari's chapter download uses fetch(); answer gateway URLs from the sandbox
  // so its zip builder works without its public image proxy.
  const origFetch = page.fetch;
  page.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input && input.url;
    if (!isGatewayUrl(url)) return origFetch.call(this, input, init);
    const path = objectPath(url);
    return request('GET', imgPrefix + path.split('/').map(encodeURIComponent).join('/'), { blob: true }).then((r) => {
      if (r.status !== 200) throw new TypeError('Gateway answered ' + r.status);
      return new page.Response(r.response, { status: 200, headers: { 'Content-Type': r.response.type || 'application/octet-stream' } });
    });
  };

  if (!gateway) console.info('[facaccimo] Set the gateway URL from the Tampermonkey menu.');
})();
