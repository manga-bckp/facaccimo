'use strict';

const { IMAGE_TYPES, matchesAnyKey, bearer, safeObjectPath, FailureLimiter } = require('./security');

const MAX_JSON_BYTES = 64 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('not an object');
        }
        resolve(parsed);
      } catch (e) {
        reject(new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function corsHeaders(origin, allowed, methods) {
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function publicFile(file) {
  const m = file.metadata || {};
  return {
    path: file.name,
    size: Number(m.size || 0),
    contentType: m.contentType || null,
    updated: m.updated || null,
    md5: m.md5Hash || null,
    sha256: (m.metadata && m.metadata.sha256) || null,
    generation: m.generation ? String(m.generation) : null,
  };
}

function isPreconditionFailure(e) {
  return e && (e.code === 412 || e.code === '412');
}

function createApp({ config, bucket, verifyIdToken, log = console }) {
  const limiter = new FailureLimiter(config.authFailuresPerMinute);
  const apiMethods = 'GET, POST, DELETE, OPTIONS';

  function objectPath(value) {
    const p = safeObjectPath(value, config.imagePrefix);
    if (!p) throw new HttpError(400, 'Invalid object path');
    return p;
  }

  async function requireAdmin(req) {
    if (limiter.blocked(req)) throw new HttpError(429, 'Too many failed attempts');
    const token = bearer(req);
    if (!token) throw new HttpError(401, 'Missing ID token');
    let claims;
    try {
      claims = await verifyIdToken(token);
    } catch (e) {
      limiter.fail(req);
      throw new HttpError(401, 'Invalid or expired ID token');
    }
    const email = (claims.email || '').toLowerCase();
    const byUid = config.adminUids.includes(claims.uid);
    const byEmail = !!email && claims.email_verified === true && config.adminEmails.includes(email);
    if (!byUid && !byEmail) throw new HttpError(403, 'Account is not authorized');
    return claims;
  }

  async function gateway(req, res, rawPath) {
    const headers = {
      ...corsHeaders(req.headers.origin, config.gatewayOrigins, 'GET, HEAD, OPTIONS'),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'Method not allowed');
    }
    if (!config.imageKeys.length) throw new HttpError(503, 'Image gateway is not configured');
    if (limiter.blocked(req)) throw new HttpError(429, 'Too many failed attempts');
    if (!matchesAnyKey(bearer(req), config.imageKeys)) {
      limiter.fail(req);
      res.writeHead(401, { ...headers, 'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store' });
      return res.end();
    }

    let path;
    try {
      path = objectPath(rawPath.split('/').map(decodeURIComponent).join('/'));
    } catch (e) {
      throw new HttpError(400, 'Invalid object path');
    }
    if (path.endsWith('/')) throw new HttpError(404, 'Not found');

    const file = bucket.file(path);
    let meta;
    try {
      [meta] = await file.getMetadata();
    } catch (e) {
      if (e && (e.code === 404 || e.code === '404')) throw new HttpError(404, 'Not found');
      throw e;
    }
    // Only images are served, so nothing in the bucket can be rendered as a document.
    if (!IMAGE_TYPES.has(meta.contentType)) throw new HttpError(404, 'Not found');

    const etag = `"${meta.md5Hash || meta.generation}"`;
    const cacheHeaders = {
      ...headers,
      ETag: etag,
      'Cache-Control': `private, max-age=${config.imageCacheSeconds}`,
      'Last-Modified': new Date(meta.updated || Date.now()).toUTCString(),
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, cacheHeaders);
      return res.end();
    }
    res.writeHead(200, {
      ...cacheHeaders,
      'Content-Type': meta.contentType,
      'Content-Length': String(meta.size),
      'Content-Security-Policy': "default-src 'none'",
    });
    if (req.method === 'HEAD') return res.end();
    await new Promise((resolve) => {
      const stream = file.createReadStream({ validation: false });
      stream.on('error', (e) => {
        log.error('gateway stream failed', path, e && e.message);
        res.destroy();
        resolve();
      });
      stream.on('end', resolve);
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    });
  }

  const routes = {
    'GET /api/me': async (req, claims) => ({
      uid: claims.uid,
      email: claims.email || null,
      bucket: config.bucket,
      imagePrefix: config.imagePrefix,
      gatewayConfigured: config.imageKeys.length > 0,
      maxUploadBytes: config.maxUploadBytes,
    }),

    'GET /api/objects': async (req, claims, url) => {
      const prefix = objectPath(url.searchParams.get('prefix') || config.imagePrefix);
      if (!prefix.endsWith('/')) throw new HttpError(400, 'Prefix must end with /');
      const maxResults = Math.min(Number(url.searchParams.get('limit')) || 200, 1000);
      const pageToken = url.searchParams.get('pageToken') || undefined;
      const recursive = url.searchParams.get('recursive') === '1';
      const [files, next, raw] = await bucket.getFiles({
        prefix,
        delimiter: recursive ? undefined : '/',
        autoPaginate: false,
        maxResults,
        pageToken,
      });
      return {
        prefix,
        folders: (raw && raw.prefixes) || [],
        files: files.filter((f) => !f.name.endsWith('/')).map(publicFile),
        nextPageToken: (next && next.pageToken) || null,
      };
    },

    'GET /api/objects/meta': async (req, claims, url) => {
      const file = bucket.file(objectPath(url.searchParams.get('path')));
      const [meta] = await file.getMetadata();
      return publicFile({ name: file.name, metadata: meta });
    },

    'POST /api/uploads': async (req, claims) => {
      const body = await readJson(req);
      const path = objectPath(body.path);
      if (path.endsWith('/')) throw new HttpError(400, 'Path must name a file');
      if (!IMAGE_TYPES.has(body.contentType)) throw new HttpError(415, 'Unsupported image type');
      const size = Number(body.size);
      if (!Number.isInteger(size) || size <= 0 || size > config.maxUploadBytes) {
        throw new HttpError(413, 'File size is missing or exceeds the limit');
      }
      if (body.sha256 && !/^[a-f0-9]{64}$/.test(body.sha256)) {
        throw new HttpError(400, 'Invalid sha256');
      }
      const origin = req.headers.origin;
      if (!origin || !config.appOrigins.includes(origin)) {
        throw new HttpError(403, 'Origin not allowed');
      }
      const options = {
        origin,
        metadata: {
          contentType: body.contentType,
          metadata: { sha256: body.sha256 || '', size: String(size), uploadedBy: claims.uid },
        },
      };
      // Without an explicit overwrite, the upload fails if the object already exists.
      if (!body.overwrite) options.preconditionOpts = { ifGenerationMatch: 0 };
      const [uploadUrl] = await bucket.file(path).createResumableUpload(options);
      return { path, uploadUrl };
    },

    'POST /api/uploads/verify': async (req) => {
      const body = await readJson(req);
      const file = bucket.file(objectPath(body.path));
      const [meta] = await file.getMetadata();
      const declared = meta.metadata && meta.metadata.size;
      const bad =
        !IMAGE_TYPES.has(meta.contentType) ||
        Number(meta.size) > config.maxUploadBytes ||
        (declared && Number(declared) !== Number(meta.size));
      if (bad) {
        await file.delete({ ifGenerationMatch: meta.generation });
        throw new HttpError(422, 'Uploaded object did not match the authorized upload and was removed');
      }
      return publicFile({ name: file.name, metadata: meta });
    },

    'POST /api/objects/copy': async (req) => copyOrMove(await readJson(req), false),
    'POST /api/objects/move': async (req) => copyOrMove(await readJson(req), true),

    'DELETE /api/objects': async (req, claims, url) => {
      const path = objectPath(url.searchParams.get('path'));
      const generation = url.searchParams.get('generation');
      await bucket.file(path).delete(generation ? { ifGenerationMatch: generation } : {});
      return { deleted: path };
    },
  };

  async function copyOrMove(body, move) {
    const from = objectPath(body.from);
    const to = objectPath(body.to);
    if (from.endsWith('/') || to.endsWith('/')) throw new HttpError(400, 'Paths must name files');
    if (from === to) throw new HttpError(400, 'Source and destination are the same');
    const opts = body.overwrite ? {} : { preconditionOpts: { ifGenerationMatch: 0 } };
    const src = bucket.file(from);
    try {
      if (move) await src.move(to, opts);
      else await src.copy(bucket.file(to), opts);
    } catch (e) {
      if (isPreconditionFailure(e)) throw new HttpError(409, 'Destination already exists');
      throw e;
    }
    return { from, to };
  }

  async function api(req, res, url) {
    const headers = corsHeaders(req.headers.origin, config.appOrigins, apiMethods);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) throw new HttpError(404, 'Not found');
    const claims = await requireAdmin(req);
    send(res, 200, await handler(req, claims, url), headers);
  }

  return async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      return send(res, 400, { error: 'Bad request' });
    }
    try {
      if (url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/img/')) return await gateway(req, res, url.pathname.slice(5));
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      throw new HttpError(404, 'Not found');
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const known = e instanceof HttpError;
      if (!known && isPreconditionFailure(e)) return send(res, 409, { error: 'Object already exists or changed' });
      if (!known && (e.code === 404 || e.code === '404')) return send(res, 404, { error: 'Not found' });
      if (!known) log.error('request failed', req.method, url.pathname, e && e.message);
      const cors = url.pathname.startsWith('/api/')
        ? corsHeaders(req.headers.origin, config.appOrigins, apiMethods)
        : corsHeaders(req.headers.origin, config.gatewayOrigins, 'GET, HEAD, OPTIONS');
      send(res, known ? e.status : 500, { error: known ? e.message : 'Internal error' }, cors);
    }
  };
}

module.exports = { createApp, HttpError };
