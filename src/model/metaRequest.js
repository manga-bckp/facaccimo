import CorsProxy from '@/CorsProxy';

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 100;
const MAX_RETRIES = 3;
// Base delay between retries; tests set it to 0.
export const retryOptions = { baseMs: 500 };

const cache = new Map();
const inflight = new Map();

export class ProviderError extends Error {
  constructor(provider, message, status) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.status = status;
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => {
    clearTimeout(t);
    reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
  }, { once: true });
});

async function attempt(provider, url, headers, signal, get) {
  for (let i = 0; ; i++) {
    if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    let res;
    try {
      res = await get(url, headers);
    } catch (e) {
      if (i >= MAX_RETRIES) throw new ProviderError(provider, e.message || 'network error');
      await sleep(retryOptions.baseMs * 2 ** i, signal);
      continue;
    }
    if (res.ok) return res.json();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || i >= MAX_RETRIES) {
      const body = typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
      const msg = res.status === 429 ? 'rate limited; try again in a minute'
        : res.status === 404 ? 'not found'
          : (body && (body.message || (body.errors && body.errors[0] && body.errors[0].detail))) || `request failed (${res.status})`;
      throw new ProviderError(provider, msg, res.status);
    }
    const after = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
    await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 * Math.sign(retryOptions.baseMs) : retryOptions.baseMs * 2 * 2 ** i, signal);
  }
}

/**
 * GET JSON from a metadata provider through the CORS proxy. Identical requests
 * share one network call; results are cached for a few minutes. Cancelling a
 * caller's signal stops waiting without breaking other callers.
 */
export function getJson(provider, url, { headers, signal, get = (u, h) => CorsProxy.get(u, h), now = Date.now } = {}) {
  const hit = cache.get(url);
  if (hit && hit.until > now()) return Promise.resolve(hit.value);
  if (!inflight.has(url)) {
    const p = attempt(provider, url, headers, undefined, get)
      .then((value) => {
        if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
        cache.set(url, { value, until: now() + TTL_MS });
        return value;
      })
      .finally(() => inflight.delete(url));
    inflight.set(url, p);
  }
  const shared = inflight.get(url);
  if (!signal) return shared;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
    signal.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), { once: true });
    shared.then(resolve, reject);
  });
}

export function clearMetaCache() {
  cache.clear();
}
