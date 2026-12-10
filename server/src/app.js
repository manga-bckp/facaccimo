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
const { documentTypeForName, sniffDocument, DOCUMENT_TYPES } = require('./documents/formats');

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_SIGN_BATCH = 200;
const MAX_SEARCH_SCAN = 5000;
// Zero-byte marker that keeps an empty folder visible. It starts with a dot, so
// uploads, imports and published JSON never treat it as a page.
const FOLDER_MARKER = '.facaccimo-folder';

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

function createApp({ config, bucket, verifyIdToken, services = {}, aliases = null, documents = null, content = null, log = console }) {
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
    // Only owner UIDs are authorized; e-mail addresses are not used.
    if (!config.adminUids.includes(claims.uid)) throw new HttpError(403, 'Account is not authorized', { 'X-Facaccimo-Uid': claims.uid });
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

  // Returns the stored object a path refers to. A moved-away path keeps
  // referring to the moved object, even if a new object is later stored at the
  // old path: published URLs never silently change what they show.
  async function resolveObject(path) {
    const target = aliases ? await aliases.resolve(path) : null;
    if (!target) {
      const [meta] = await bucket.file(path).getMetadata();
      return { path, meta };
    }
    try {
      const [meta] = await bucket.file(target).getMetadata();
      return { path: target, meta };
    } catch (e) {
      if (isCode(e, 404)) {
        aliases.invalidate([path]);
        throw new HttpError(404, 'Not found');
      }
      throw e;
    }
  }

  async function liveMeta(path) {
    try {
      const [meta] = await bucket.file(path).getMetadata();
      return meta;
    } catch (e) {
      if (isCode(e, 404)) return null;
      throw e;
    }
  }

  // Linked files in a folder listing: shown where they were placed, flagged
  // with the stored object they serve. Size and checksums come from the link.
  async function linkedEntries(prefix, recursive) {
    if (!aliases || !aliases.store.linksUnder) return { files: [], folders: [] };
    const links = await aliases.store.linksUnder(prefix);
    const files = [];
    const folders = new Set();
    for (const l of links) {
      const rest = l.from.slice(prefix.length);
      if (!recursive && rest.includes('/')) {
        folders.add(prefix + rest.split('/')[0] + '/');
        continue;
      }
      files.push({ path: l.from, size: Number(l.size) || 0, md5: l.md5 || '', contentType: l.contentType || '', generation: '', updated: l.updatedAt || '', link: l.target });
    }
    return { files, folders: [...folders] };
  }

  async function signedUrlFor(path, expires) {
    const { path: current } = await resolveObject(path);
    const [url] = await bucket.file(current).getSignedUrl({ version: 'v4', action: 'read', expires });
    return url;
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

    const resolved = await resolveObject(path);
    const file = bucket.file(resolved.path);
    const { meta } = resolved;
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

  function sendPage(req, res, pageOut, headers) {
    const cacheHeaders = {
      ...headers,
      ETag: pageOut.etag,
      'Cache-Control': `private, max-age=${config.imageCacheSeconds}`,
      Vary: headers.Vary ? 'Origin, Authorization' : 'Authorization',
      'X-Content-Type-Options': 'nosniff',
    };
    if (req.headers['if-none-match'] === pageOut.etag) {
      res.writeHead(304, cacheHeaders);
      return res.end();
    }
    res.writeHead(200, { ...cacheHeaders, 'Content-Type': pageOut.contentType, 'Content-Length': String(pageOut.bytes.length), 'Content-Security-Policy': "default-src 'none'" });
    res.end(req.method === 'HEAD' ? undefined : pageOut.bytes);
  }

  // Reader endpoint for document pages: /doc/{documentId}/{page}. The key is
  // checked before anything is read, decompressed or rendered, and before a
  // conditional request is answered.
  async function documentGateway(req, res, rest) {
    const headers = gatewayHeaders(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    requireImageKey(req);
    const m = /^([A-Za-z0-9_-]{16})\/(\d{1,6})(?:\.[a-z]{3,4})?$/.exec(rest);
    if (!m || !documents) throw new HttpError(404, 'Not found');
    let out;
    try {
      out = await documents.page(m[1], Number(m[2]));
    } catch (e) {
      throw docError(e);
    }
    sendPage(req, res, out, headers);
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
        try {
          urls[raw] = await signedUrlFor(p, expires);
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
        }
      })
    );
    send(res, 200, { urls, expiresAt: new Date(expires).toISOString() }, headers);
  }

  // A path that published URLs still use for a moved object is reserved. Storing
  // something new there requires `reclaim`, which deliberately repoints those
  // URLs to the new content. Moving the object back to its old path is allowed.
  async function checkReserved(path, { reclaim = false, movingFrom = null } = {}) {
    if (!aliases) return;
    const target = await aliases.store.get(path);
    if (!target || target === movingFrom) return;
    if (!reclaim) throw new HttpError(409, 'This path is reserved: published URLs for it show an image that was moved to ' + target, { reserved: target });
    await aliases.store.remove([path]);
    aliases.invalidate([path]);
  }

  // Copies, or moves by copy-verify-alias-delete. Every step is idempotent, so
  // an interrupted move is finished by sending the same request again: a
  // destination with the source's bytes counts as done, and the source is only
  // deleted (at the generation that was copied) once the alias is stored.
  async function copyOrMove(body, move) {
    const from = imagePath(body.from);
    const to = imagePath(body.to);
    if (from === to) throw new HttpError(400, 'Source and destination are the same');
    await checkReserved(to, { reclaim: body.reclaim === true, movingFrom: move ? from : null });
    const src = bucket.file(from);
    const dest = bucket.file(to);
    let srcMeta = null;
    try {
      [srcMeta] = await src.getMetadata();
    } catch (e) {
      if (!isCode(e, 404)) throw e;
    }
    const srcLink = !srcMeta && aliases ? await aliases.store.entry(from) : null;
    if (srcLink && srcLink.kind === 'link' && srcLink.target !== to) {
      // A linked file has no bytes of its own: copying or moving it links the
      // destination to the same stored object. A moved link keeps its old path
      // linked too, so published URLs for it keep working.
      if (await liveMeta(to)) throw new HttpError(409, 'Destination already exists', { conflict: true });
      await checkReserved(to, { reclaim: body.reclaim === true });
      const { from: _f, target, updatedAt: _u, ...info } = srcLink;
      await aliases.store.recordLink({ from: to, target, info });
      aliases.invalidate([to]);
      const [meta] = await bucket.file(target).getMetadata();
      return { from, to, linked: target, file: { ...publicFile({ name: to, metadata: meta }), link: target } };
    }
    if (!srcMeta) {
      // Source already gone: a finished earlier attempt of this same move.
      if (move && aliases && (await aliases.store.get(from)) === to) {
        const [meta] = await dest.getMetadata();
        return { from, to, resumed: true, file: publicFile({ name: to, metadata: meta }) };
      }
      throw new HttpError(404, 'Source not found');
    }
    if (body.sourceGeneration && String(body.sourceGeneration) !== String(srcMeta.generation)) {
      throw new HttpError(409, 'Source changed since it was listed');
    }
    let destMeta = null;
    try {
      [destMeta] = await dest.getMetadata();
    } catch (e) {
      if (!isCode(e, 404)) throw e;
    }
    const same = destMeta && destMeta.md5Hash && destMeta.md5Hash === srcMeta.md5Hash;
    if (destMeta && !same && !body.overwrite) throw new HttpError(409, 'Destination already exists', { conflict: true });
    if (!same) {
      const preconditionOpts = { ifSourceGenerationMatch: srcMeta.generation, ifGenerationMatch: destMeta ? destMeta.generation : 0 };
      try {
        await src.copy(dest, { preconditionOpts });
      } catch (e) {
        if (isCode(e, 412)) throw new HttpError(409, 'Destination already exists or source changed');
        throw e;
      }
      [destMeta] = await dest.getMetadata();
      if (destMeta.md5Hash !== srcMeta.md5Hash) throw new HttpError(500, 'Copy verification failed; the source was kept');
    }
    if (move) {
      if (!aliases) throw new HttpError(503, 'Moving needs the alias store (FIRESTORE_ENABLED=1); copy instead');
      await aliases.store.recordMove([{ from, to }]);
      aliases.invalidate([from, to, ...(await aliases.store.listTargeting(to))]);
      if (documents) await documents.onMove(from, to, destMeta);
      await src.delete({ ifGenerationMatch: srcMeta.generation }).catch((e) => {
        if (!isCode(e, 404) && !isCode(e, 412)) throw e;
      });
    } else if (documents && DOCUMENT_TYPES.has(srcMeta.contentType)) {
      // A copy is a new asset: it gets its own document ID when indexed.
    }
    return { from, to, file: publicFile({ name: to, metadata: destMeta }) };
  }

  function contentRoutes() {
    const items = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
    return [
      ['POST', '/api/content/lookup', async ({ body }) => content.lookup(items((await body()).items, 500))],
      ['POST', '/api/content/record', async ({ body }) => content.record(items((await body()).items, 200).map((i) => ({ ...i, path: imagePath(i.path) })))],
      ['POST', '/api/content/link', async ({ body }) => {
        const b = await body();
        return content.link({ to: imagePath(b.to), sha256: b.sha256, md5: b.md5, size: b.size });
      }],
      ['POST', '/api/content/scan', async ({ body }) => {
        const b = await body();
        const prefix = objectPath(b.prefix || config.imagePrefix);
        if (!prefix.endsWith('/')) throw new HttpError(400, 'Prefix must end with /');
        return content.scan({ prefix, pageToken: b.pageToken || null });
      }],
      ['GET', '/api/content/duplicates', async ({ url }) => {
        const after = url.searchParams.get('after') || null;
        if (after && !/^[a-f0-9]{64}$/.test(after)) throw new HttpError(400, 'Invalid cursor');
        return content.duplicates({ after, limit: url.searchParams.get('limit') });
      }],
      ['POST', '/api/content/consolidate', async ({ body }) => {
        const b = await body();
        return content.consolidate({ sha256: String(b.sha256 || ''), keep: imagePath(b.keep), remove: items(b.remove, 100).map(imagePath), dryRun: b.dryRun !== false });
      }],
    ];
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
      // Links are added to the first page only, so paging never repeats them.
      const linked = pageToken ? { files: [], folders: [] } : await linkedEntries(prefix, recursive);
      const stored = files.filter((f) => !f.name.endsWith('/') && !f.name.endsWith('/' + FOLDER_MARKER)).map(publicFile);
      const storedNames = new Set(stored.map((f) => f.path));
      const prefixes = (raw && raw.prefixes) || [];
      return {
        prefix,
        folders: [...new Set([...prefixes, ...linked.folders])],
        files: [...stored, ...linked.files.filter((f) => !storedNames.has(f.path))],
        markers: files.filter((f) => f.name.endsWith('/' + FOLDER_MARKER)).map((f) => f.name),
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
      const isDocument = !typeForName(path) && !!documentTypeForName(path);
      const expected = typeForName(path) || documentTypeForName(path);
      if (!expected) throw new HttpError(415, 'Unsupported file extension (images, ZIP, CBZ, RAR, CBR, 7Z, CB7 and PDF are accepted)');
      if (b.contentType && b.contentType !== expected && !isDocument) throw new HttpError(415, 'Content type does not match the file extension');
      const size = Number(b.size);
      const maxBytes = isDocument ? config.maxDocumentBytes : config.maxUploadBytes;
      if (!Number.isInteger(size) || size <= 0 || size > maxBytes) {
        throw new HttpError(413, 'File size is missing or exceeds the limit');
      }
      if (b.sha256 && !/^[a-f0-9]{64}$/.test(b.sha256)) throw new HttpError(400, 'Invalid sha256');
      const origin = req.headers.origin;
      if (!origin || !config.appOrigins.includes(origin)) throw new HttpError(403, 'Origin not allowed');
      await checkReserved(path, { reclaim: b.reclaim === true });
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
      const head = await readHead(file, 16);
      const isDocument = DOCUMENT_TYPES.has(meta.contentType);
      const sniffed = isDocument ? (sniffDocument(head) || {}).mime : sniffImageType(head);
      const bad =
        !(IMAGE_TYPES.has(meta.contentType) || isDocument) ||
        sniffed !== meta.contentType ||
        Number(meta.size) > (isDocument ? config.maxDocumentBytes : config.maxUploadBytes) ||
        (declared && Number(declared) !== Number(meta.size)) ||
        (b.md5 && meta.md5Hash && b.md5 !== meta.md5Hash);
      if (bad) {
        // Delete exactly the generation inspected, never a newer replacement.
        await file.delete({ ifGenerationMatch: meta.generation }).catch((e) => {
          if (!isCode(e, 412) && !isCode(e, 404)) throw e;
        });
        throw new HttpError(422, 'Uploaded file is not a valid image or document matching the authorized upload and was removed');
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
        if (!p || p.endsWith('/')) return;
        try {
          urls[raw] = await signedUrlFor(p, expires);
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
        }
      }));
      return { urls, expiresAt: new Date(expires).toISOString() };
    }],

    ['POST', '/api/objects/copy', async ({ body }) => copyOrMove(await body(), false)],
    ['POST', '/api/objects/move', async ({ body }) => copyOrMove(await body(), true)],

    // Earlier paths that published URLs may still use for this object.
    ['GET', '/api/aliases', async ({ url }) => {
      const path = objectPath(url.searchParams.get('path'));
      if (!aliases) return { path, aliases: [], target: null };
      return { path, aliases: await aliases.store.listTargeting(path), target: await aliases.store.get(path) };
    }],

    // Maps earlier paths to current ones for reference checks (missing paths are omitted).
    ['POST', '/api/aliases/resolve', async ({ body }) => {
      const b = await body();
      const paths = Array.isArray(b.paths) ? b.paths.slice(0, 1000) : [];
      const targets = {};
      if (aliases) {
        await Promise.all(paths.map(async (raw) => {
          const p = safeObjectPath(String(raw), config.imagePrefix);
          const t = p && (await aliases.resolve(p));
          if (t) targets[raw] = t;
        }));
      }
      return { targets };
    }],

    ['POST', '/api/folders', async ({ body }) => {
      const b = await body();
      const folder = objectPath(String(b.path || '').replace(/\/?$/, '/'));
      if (folder === config.imagePrefix || excludedPath(folder.slice(0, -1))) throw new HttpError(400, 'Invalid folder name');
      await bucket.file(folder + FOLDER_MARKER).save('', { contentType: 'application/x-empty', preconditionOpts: { ifGenerationMatch: 0 } }).catch((e) => {
        if (!isCode(e, 412)) throw e;
      });
      return { folder };
    }],

    // Recursive search under a prefix. Each call scans a bounded number of
    // objects and returns a token to continue, so nothing is silently skipped.
    ['GET', '/api/search', async ({ url }) => {
      const prefix = objectPath(url.searchParams.get('prefix') || config.imagePrefix);
      if (!prefix.endsWith('/')) throw new HttpError(400, 'Prefix must end with /');
      const q = (url.searchParams.get('q') || '').toLowerCase();
      if (!q) throw new HttpError(400, 'Missing query');
      let pageToken = url.searchParams.get('pageToken') || undefined;
      const files = [];
      const folders = new Set();
      let scanned = 0;
      do {
        const [batch, next] = await bucket.getFiles({ prefix, autoPaginate: false, maxResults: 1000, pageToken });
        for (const f of batch) {
          scanned++;
          const rel = f.name.slice(prefix.length);
          const parts = rel.split('/');
          parts.slice(0, -1).forEach((seg, i) => {
            if (seg.toLowerCase().includes(q)) folders.add(prefix + parts.slice(0, i + 1).join('/') + '/');
          });
          if (!f.name.endsWith(FOLDER_MARKER) && parts[parts.length - 1].toLowerCase().includes(q)) files.push(publicFile(f));
        }
        pageToken = (next && next.pageToken) || undefined;
      } while (pageToken && scanned < MAX_SEARCH_SCAN && files.length < 500);
      return { prefix, q, files, folders: [...folders], scanned, nextPageToken: pageToken || null };
    }],

    ['DELETE', '/api/objects', async ({ url }) => {
      const path = objectPath(url.searchParams.get('path'));
      if (path.endsWith('/')) throw new HttpError(400, 'Path must name a file');
      // Published URLs for earlier paths of this object would break; the caller must say so explicitly.
      if (aliases && url.searchParams.get('force') !== '1') {
        const earlier = await aliases.store.listTargeting(path);
        if (earlier.length) throw new HttpError(409, `Published URLs still reach this image through ${earlier.length} earlier path(s)`, { aliased: earlier.length });
      }
      const docs = documents ? await documents.documentsAt(path) : [];
      if (docs.length && url.searchParams.get('force') !== '1') {
        throw new HttpError(409, 'Published page URLs use this document (' + docs.map((d) => d.id).join(', ') + ')', { aliased: docs.length });
      }
      const generation = url.searchParams.get('generation');
      // A linked file has no bytes of its own: deleting it removes the link only.
      const link = aliases && !generation ? await aliases.store.entry(path) : null;
      if (link && link.kind === 'link' && !(await liveMeta(path))) {
        await aliases.store.remove([path]);
        aliases.invalidate([path]);
        return { deleted: path, link: true };
      }
      await bucket.file(path).delete(generation ? { ifGenerationMatch: generation } : {});
      if (docs.length) await documents.markDeleted(path);
      return { deleted: path };
    }],
    ...(content ? contentRoutes() : []),
  ];

  const docError = (e) => {
    if (e && e.status && !(e instanceof HttpError)) return new HttpError(e.status, e.message, e.changes ? { changes: e.changes } : undefined);
    return e;
  };
  const withDocs = (fn) => async (ctx) => {
    if (!documents) throw new HttpError(503, 'Document hosting needs Firestore (FIRESTORE_ENABLED=1)');
    try {
      return await fn(ctx);
    } catch (e) {
      throw docError(e);
    }
  };
  const documentRoutes = [
    // Indexes the archive or PDF stored at `path` and returns its stable ID and pages.
    ['POST', '/api/documents', withDocs(async ({ body, claims }) => {
      const b = await body();
      const path = imagePath(b.path);
      if (!documentTypeForName(path)) throw new HttpError(415, 'Not an archive or PDF');
      // A linked archive reuses the stored identical document and its index.
      const link = aliases && !(await liveMeta(path)) ? await aliases.store.entry(path) : null;
      const source = link && link.kind === 'link' ? link.target : path;
      return documents.index(source, { render: b.render, uploadedBy: claims.uid });
    })],
    ['GET', '/api/documents/sync', withDocs(async ({ url }) => documents.sync(objectPath(url.searchParams.get('prefix') || config.imagePrefix)))],
    ['GET', '/api/documents', withDocs(async ({ url }) => {
      const path = url.searchParams.get('path');
      if (path) return { documents: (await documents.documentsAt(objectPath(path))).map((r) => documents.publicRecord(r)) };
      const prefix = objectPath(url.searchParams.get('prefix') || config.imagePrefix);
      const LIMIT = 10000;
      const list = await documents.store.list(prefix, LIMIT);
      return { documents: list.map((r) => documents.publicRecord(r)), truncated: list.length >= LIMIT };
    })],
    ['GET', /^\/api\/documents\/([A-Za-z0-9_-]{16})$/, withDocs(async ({ url }) => {
      const id = url.pathname.split('/')[3];
      const r = await documents.record(id, true);
      return documents.publicRecord(r, r.manifest);
    })],
    ['POST', /^\/api\/documents\/([A-Za-z0-9_-]{16})\/reindex$/, withDocs(async ({ url, body }) => {
      const b = await body();
      const r = await documents.record(url.pathname.split('/')[3], true);
      return documents.index(r.path, { render: b.render || r.render, confirmChanges: b.confirmChanges === true || b.allowFewerPages === true });
    })],
    ['POST', /^\/api\/documents\/([A-Za-z0-9_-]{16})\/extract$/, withDocs(async ({ url, body }) => {
      const b = await body();
      const folder = objectPath(String(b.folder || '')).replace(/\/+$/, '');
      if (!folder || folder === config.imagePrefix.replace(/\/$/, '')) throw new HttpError(400, 'Choose a folder for the extracted pages');
      return documents.extractTo(url.pathname.split('/')[3], folder, { checkPath: (p) => checkReserved(p) });
    })],
    ['DELETE', /^\/api\/documents\/([A-Za-z0-9_-]{16})\/cache$/, withDocs(async ({ url }) => documents.clearCache(url.pathname.split('/')[3]))],
    ['GET', /^\/api\/documents\/([A-Za-z0-9_-]{16})\/original$/, withDocs(async ({ url }) => {
      const r = await documents.record(url.pathname.split('/')[3]);
      const expires = Date.now() + config.signedUrlSeconds * 1000;
      const [signed] = await bucket.file(r.path).getSignedUrl({ version: 'v4', action: 'read', expires, responseDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}` });
      return { url: signed, expiresAt: new Date(expires).toISOString() };
    })],
    ['GET', /^\/api\/documents\/([A-Za-z0-9_-]{16})\/pages\/(\d{1,6})$/, withDocs(async ({ url, req }) => {
      const [, , , id, , n] = url.pathname.split('/');
      return { binary: await documents.page(id, Number(n)), req };
    })],
    ['GET', '/api/documents/stats', withDocs(async () => documents.stats)],
  ].filter(([m]) => typeof m === 'string');

  const routes = [
    ...documentRoutes,
    ...storageRoutes,
    ...((services.github && services.github.routes) || []),
    ...((services.settings && services.settings.routes) || []),
    ...((services.discord && services.discord.routes) || []),
    ...((services.relay && services.relay.routes) || []),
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
    const result = await route[2]({ req, res, url, claims, headers, body: () => readJson(req) });
    if (result && result.handled) return;
    if (result && result.binary) return sendPage(req, res, result.binary, headers);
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
      // Cloud Run's front end reserves /healthz; /health reaches the container.
      if (url.pathname === '/health' || url.pathname === '/healthz') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
        return send(res, 200, { ok: true, revision: process.env.K_REVISION || null });
      }
      if (url.pathname === '/img-sign') return await signBatch(req, res);
      if (url.pathname.startsWith('/img/')) return await gateway(req, res, url.pathname.slice(5));
      if (url.pathname.startsWith('/doc/')) return await documentGateway(req, res, url.pathname.slice(5));
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname.startsWith('/git/')) return await git(req, res, url);
      throw new HttpError(404, 'Not found');
    } catch (e) {
      if (res.headersSent) return res.destroy();
      let extraHeadersRetry = {};
      let status = Number.isInteger(e && e.status) ? e.status : null;
      let message = status ? e.message : 'Internal error';
      if (!status && isCode(e, 412)) [status, message] = [409, 'Object already exists or changed'];
      if (!status && isCode(e, 404)) [status, message] = [404, 'Not found'];
      if (!status) {
        status = 500;
        log.error('request failed', req.method, url.pathname, e && e.message);
      }
      if (status === 503) extraHeadersRetry = { 'Retry-After': '5' };
      const area = url.pathname.startsWith('/img') || url.pathname.startsWith('/doc/') ? gatewayHeaders(req) : corsHeaders(req.headers.origin, config.appOrigins, apiMethods);
      const extraHeaders = e instanceof HttpError && e.extra && e.extra['WWW-Authenticate'] ? e.extra : {};
      const body = { error: message };
      if (status === 409 && e.extra && e.extra.version !== undefined) body.version = e.extra.version;
      if (status === 409 && e.extra && e.extra.changes) body.changes = e.extra.changes;
      send(res, status, body, { ...area, ...extraHeaders, ...extraHeadersRetry });
    }
  };
}

module.exports = { createApp, HttpError, isCode };
