'use strict';

// Owner-only GET relay for the metadata and import providers the browser cannot
// call directly (no CORS). It stands in for the local CORS proxy in cloud mode.
// Must stay a subset of allowed-hosts.json; GitHub and Discord go through their own services.
const RELAY_HOSTS = new Set([
  'api.mangadex.org',
  'uploads.mangadex.org',
  'api.mangabaka.org',
  'api.imgur.com',
  'i.imgur.com',
  'www.reddit.com',
  'old.reddit.com',
  'reddit.com',
  'i.redd.it',
  'preview.redd.it',
  'drive.google.com',
  'drive.usercontent.google.com',
  'docs.google.com',
  'lh3.googleusercontent.com',
  'raw.githubusercontent.com',
]);

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 20000;
const USER_AGENT = 'facaccimo/1.0 (+https://github.com/manga-bckp/facaccimo)';

class RelayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function target(raw, base) {
  let url;
  try {
    url = new URL(raw, base);
  } catch (e) {
    throw new RelayError(400, 'Invalid URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !RELAY_HOSTS.has(url.hostname)) {
    throw new RelayError(403, 'Host not allowed');
  }
  url.hash = '';
  return url;
}

async function readCapped(body) {
  const chunks = [];
  let size = 0;
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new RelayError(502, 'Upstream response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function createRelay({ fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  async function relay({ res, url, headers }) {
    let next = target(url.searchParams.get('url') || '');
    let upstream;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      for (let hops = 0; ; hops++) {
        // Nothing from the browser request (cookies, Firebase token) is forwarded.
        upstream = await fetchImpl(next.href, { redirect: 'manual', signal, headers: { 'User-Agent': USER_AGENT, Accept: '*/*' } });
        if (upstream.status < 300 || upstream.status >= 400 || !upstream.headers.get('location')) break;
        if (hops >= MAX_REDIRECTS) throw new RelayError(502, 'Too many redirects');
        next = target(upstream.headers.get('location'), next);
      }
      if (Number(upstream.headers.get('content-length')) > MAX_BYTES) throw new RelayError(502, 'Upstream response too large');
      const bytes = await readCapped(upstream.body);
      const type = upstream.headers.get('content-type') || 'application/octet-stream';
      const retryAfter = upstream.headers.get('retry-after');
      res.writeHead(upstream.status, {
        ...headers,
        'Content-Type': /^[\w.+-]+\/[\w.+-]+(;[^\r\n]*)?$/.test(type) ? type : 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        ...(retryAfter && /^\d{1,6}$/.test(retryAfter) ? { 'Retry-After': retryAfter } : {}),
      });
      res.end(bytes);
      return { handled: true };
    } catch (e) {
      if (e instanceof RelayError) throw e;
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new RelayError(504, 'Upstream timed out');
      throw new RelayError(502, 'Upstream request failed');
    }
  }

  return { routes: [['GET', '/api/relay', relay]] };
}

module.exports = { createRelay, RELAY_HOSTS };
