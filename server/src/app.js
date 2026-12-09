'use strict';

const { Readable } = require('stream');
const {
  IMAGE_TYPES,
  excludedPath,
  typeForName,
  sniffImageType,
  matchesAnyKey,
  bearer,
  safeObjectPath,
  FailureLimiter,
} = require('./security');

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_SIGN_BATCH = 200;

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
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
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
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
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Git-Protocol, If-None-Match',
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

const isCode = (e, code) => e && (e.code === code || e.code === String(code));

function readHead(file, bytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    file
      .createReadStream({ start: 0, end: bytes - 1, validation: false })
      .on('data', (c) => chunks.push(c))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject);
  });
}

function createApp({ config, bucket, verifyIdToken, services = {}, log = console }) {
  const limiter = new FailureLimiter(config.authFailuresPerMinute);
  const apiMethods = 'GET, POST, PUT, DELETE, OPTIONS';

  function objectPath(value) {
    const p = safeObjectPath(value, config.imagePrefix);
    if (!p) throw new HttpError(400, 'Invalid object path');
    return p;
  }

  function imagePath(value) {
    const p = objectPath(value);
    if (p.endsWith('/')) throw new HttpError(400, 'Path must name a file');
    if (excludedPath(p)) throw new HttpError(400, 'Hidden, repository and system files are not stored');
    return p;
  }

  async function requireOwner(req) {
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

  function requireImageKey(req) {
    if (!config.imageKeys.length) throw new HttpError(503, 'Image gateway is not configured');
    if (limiter.blocked(req)) throw new HttpError(429, 'Too many failed attempts');
    if (!matchesAnyKey(bearer(req), config.imageKeys)) {
      limiter.fail(req);
      throw new HttpError(401, 'Invalid image access key', { 'WWW-Authenticate': 'Bearer' });
    }
  }

  function gatewayHeaders(req) {
    return {
      ...corsHeaders(req.headers.origin, config.gatewayOrigins, 'GET, HEAD, POST, OPTIONS'),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
  }

  async function gateway(req, res, rawPath) {
    const headers = gatewayHeaders(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    requireImageKey(req);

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
      if (isCode(e, 404)) throw new HttpError(404, 'Not found');
      throw e;
    }
    // Only images are served, so nothing in the bucket can be rendered as a document.
    if (!IMAGE_TYPES.has(meta.contentType)) throw new HttpError(404, 'Not found');

    const etag = `"${meta.md5Hash || meta.generation}"`;
    const cacheHeaders = {
      ...headers,
      ETag: etag,
      // `private` keeps authenticated responses out of shared caches.
      'Cache-Control': `private, max-age=${config.imageCacheSeconds}`,
      Vary: headers.Vary ? 'Origin, Authorization' : 'Authorization',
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
        log.error('gateway stream failed', e && e.message);
        res.destroy();
        resolve();
      });
      stream.on('end', resolve);
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    });
  }

  // Resolves gateway paths to short-lived signed GCS URLs, so readers can load
  // images directly from storage without routing every byte through Cloud Run.
  async function signBatch(req, res) {
    const headers = gatewayHeaders(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
    requireImageKey(req);
    if (!config.signedUrls) throw new HttpError(501, 'Signed URLs are disabled');
    const body = await readJson(req);
    const paths = Array.isArray(body.paths) ? body.paths : [];
    if (!paths.length || paths.length > MAX_SIGN_BATCH) throw new HttpError(400, `Send 1–${MAX_SIGN_BATCH} paths`);
    const expires = Date.now() + config.signedUrlSeconds * 1000;
    const urls = {};
    await Promise.all(
      paths.map(async (raw) => {
        const p = safeObjectPath(String(raw), config.imagePrefix);
        if (!p || p.endsWith('/') || !typeForName(p)) return;
        [urls[raw]] = await bucket.file(p).getSignedUrl({ version: 'v4', action: 'read', expires });
      })
    );
    send(res, 200, { urls, expiresAt: new Date(expires).toISOString() }, headers);
  }

  async function copyOrMove(body, move) {
    const from = imagePath(body.from);
    const to = imagePath(body.to);
    if (from === to) throw new HttpError(400, 'Source and destination are the same');
    const opts = body.overwrite ? {} : { preconditionOpts: { ifGenerationMatch: 0 } };
    if (body.sourceGeneration) opts.preconditionOpts = { ...(opts.preconditionOpts || {}), ifSourceGenerationMatch: body.sourceGeneration };
    const src = bucket.file(from);
    try {
      if (move) await src.move(to, opts);
      else await src.copy(bucket.file(to), opts);
    } catch (e) {
      if (isCode(e, 412)) throw new HttpError(409, 'Destination already exists or source changed');
      throw e;
    }
    const [meta] = await bucket.file(to).getMetadata();
    return { from, to, file: publicFile({ name: to, metadata: meta }) };
  }

  const storageRoutes = [
    ['GET', '/api/me', async ({ claims }) => ({
      uid: claims.uid,
      email: claims.email || null,
      bucket: config.bucket,
      imagePrefix: config.imagePrefix,
      gatewayConfigured: config.imageKeys.length > 0,
      signedUrls: config.signedUrls,
      maxUploadBytes: config.maxUploadBytes,
    })],

    ['GET', '/api/objects', async ({ url }) => {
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
    }],

    ['GET', '/api/objects/meta', async ({ url }) => {
      const file = bucket.file(objectPath(url.searchParams.get('path')));
      const [meta] = await file.getMetadata();
      return publicFile({ name: file.name, metadata: meta });
    }],

    ['POST', '/api/uploads', async ({ req, claims, body }) => {
      const b = await body();
      const path = imagePath(b.path);
      const expected = typeForName(path);
      if (!expected) throw new HttpError(415, 'Unsupported image file extension');
      if (b.contentType && b.contentType !== expected) throw new HttpError(415, 'Content type does not match the file extension');
      const size = Number(b.size);
      if (!Number.isInteger(size) || size <= 0 || size > config.maxUploadBytes) {
        throw new HttpError(413, 'File size is missing or exceeds the limit');
      }
      if (b.sha256 && !/^[a-f0-9]{64}$/.test(b.sha256)) throw new HttpError(400, 'Invalid sha256');
      const origin = req.headers.origin;
      if (!origin || !config.appOrigins.includes(origin)) throw new HttpError(403, 'Origin not allowed');
      const options = {
        origin,
        metadata: {
          contentType: expected,
          metadata: { sha256: b.sha256 || '', size: String(size), uploadedBy: claims.uid },
        },
      };
      // Without an explicit overwrite the upload fails if the object exists; a
      // replacement names the generation it replaces, so concurrent edits conflict.
      if (b.replaceGeneration) options.preconditionOpts = { ifGenerationMatch: String(b.replaceGeneration) };
      else if (!b.overwrite) options.preconditionOpts = { ifGenerationMatch: 0 };
      const [uploadUrl] = await bucket.file(path).createResumableUpload(options);
      // The session URL is a bearer credential for this one upload: never log it.
      return { path, uploadUrl };
    }],

    ['POST', '/api/uploads/verify', async ({ body }) => {
      const b = await body();
      const file = bucket.file(objectPath(b.path));
      const [meta] = await file.getMetadata();
      const declared = meta.metadata && meta.metadata.size;
      const sniffed = sniffImageType(await readHead(file, 16));
      const bad =
        !IMAGE_TYPES.has(meta.contentType) ||
        sniffed !== meta.contentType ||
        Number(meta.size) > config.maxUploadBytes ||
        (declared && Number(declared) !== Number(meta.size)) ||
        (b.md5 && meta.md5Hash && b.md5 !== meta.md5Hash);
      if (bad) {
        // Delete exactly the generation inspected, never a newer replacement.
        await file.delete({ ifGenerationMatch: meta.generation }).catch((e) => {
          if (!isCode(e, 412) && !isCode(e, 404)) throw e;
        });
        throw new HttpError(422, 'Uploaded file is not a valid image matching the authorized upload and was removed');
      }
      return publicFile({ name: file.name, metadata: meta });
    }],

    // Short-lived read URLs for the storage browser's thumbnails and previews.
    ['POST', '/api/objects/sign', async ({ body }) => {
      const b = await body();
      const paths = Array.isArray(b.paths) ? b.paths.slice(0, MAX_SIGN_BATCH) : [];
      const expires = Date.now() + config.signedUrlSeconds * 1000;
      const urls = {};
      await Promise.all(paths.map(async (raw) => {
        const p = safeObjectPath(String(raw), config.imagePrefix);
        if (p && !p.endsWith('/')) [urls[raw]] = await bucket.file(p).getSignedUrl({ version: 'v4', action: 'read', expires });
      }));
      return { urls, expiresAt: new Date(expires).toISOString() };
    }],

    ['POST', '/api/objects/copy', async ({ body }) => copyOrMove(await body(), false)],
    ['POST', '/api/objects/move', async ({ body }) => copyOrMove(await body(), true)],

    ['DELETE', '/api/objects', async ({ url }) => {
      const path = objectPath(url.searchParams.get('path'));
      if (path.endsWith('/')) throw new HttpError(400, 'Path must name a file');
      const generation = url.searchParams.get('generation');
      await bucket.file(path).delete(generation ? { ifGenerationMatch: generation } : {});
      return { deleted: path };
    }],
  ];

  const routes = [
    ...storageRoutes,
    ...((services.github && services.github.routes) || []),
    ...((services.settings && services.settings.routes) || []),
    ...((services.discord && services.discord.routes) || []),
    ...((services.extra && services.extra.routes) || []),
  ];

  function findRoute(method, pathname) {
    return routes.find(([m, p]) => m === method && (typeof p === 'string' ? p === pathname : p.test(pathname)));
  }

  async function api(req, res, url) {
    const headers = corsHeaders(req.headers.origin, config.appOrigins, apiMethods);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    const route = findRoute(req.method, url.pathname);
    if (!route) throw new HttpError(404, 'Not found');
    const claims = await requireOwner(req);
    const result = await route[2]({ req, res, url, claims, body: () => readJson(req) });
    send(res, 200, result, headers);
  }

  async function git(req, res, url) {
    const headers = corsHeaders(req.headers.origin, config.appOrigins, 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    if (!services.github) throw new HttpError(404, 'Not found');
    await requireOwner(req);
    const upstream = await services.github.relay(req, res, url.pathname, url.search);
    res.writeHead(upstream.status, {
      ...headers,
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    if (!upstream.body) return res.end();
    await new Promise((resolve) => {
      const stream = Readable.fromWeb(upstream.body);
      stream.on('error', () => {
        res.destroy();
        resolve();
      });
      stream.on('end', resolve);
      stream.pipe(res);
    });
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
      if (url.pathname === '/img-sign') return await signBatch(req, res);
      if (url.pathname.startsWith('/img/')) return await gateway(req, res, url.pathname.slice(5));
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname.startsWith('/git/')) return await git(req, res, url);
      throw new HttpError(404, 'Not found');
    } catch (e) {
      if (res.headersSent) return res.destroy();
      let status = Number.isInteger(e && e.status) ? e.status : null;
      let message = status ? e.message : 'Internal error';
      if (!status && isCode(e, 412)) [status, message] = [409, 'Object already exists or changed'];
      if (!status && isCode(e, 404)) [status, message] = [404, 'Not found'];
      if (!status) {
        status = 500;
        log.error('request failed', req.method, url.pathname, e && e.message);
      }
      const area = url.pathname.startsWith('/img') ? gatewayHeaders(req) : corsHeaders(req.headers.origin, config.appOrigins, apiMethods);
      const extraHeaders = e instanceof HttpError && e.extra && e.extra['WWW-Authenticate'] ? e.extra : {};
      const body = { error: message };
      if (status === 409 && e.extra && e.extra.version !== undefined) body.version = e.extra.version;
      send(res, status, body, { ...area, ...extraHeaders });
    }
  };
}

module.exports = { createApp, HttpError };
