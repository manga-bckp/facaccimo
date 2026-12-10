#!/usr/bin/env node
// Bulk migration of a local manga collection to the private bucket.
// Complements the browser importer for very large collections: same detection,
// same storage layout, same checks. See docs/CLI.md.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { detectCollection, chapterKey } from '../src/collection/detect.js';
import { readArchive } from '../src/collection/archives.js';
import { buildSeriesJson, matchExistingSeries, parseDetails, seriesFileName } from '../src/collection/buildSeries.js';
import { planMigration, referencedRepoPaths, parseGitHubImageUrl } from '../src/collection/migrate.js';

const require = createRequire(import.meta.url);
const { sniffImageType, typeForName } = require('../server/src/security.js');
const { sniffDocument } = require('../server/src/documents/formats.js');
const { createDocuments } = require('../server/src/documents/service.js');
const { documentLimits } = require('../server/src/documents/limits.js');
const { openRar, open7z, safeEntryName } = require('../server/src/documents/archives.js');
const { pagesFromEntries } = require('../server/src/documents/formats.js');
const { PdfEngine } = require('../server/src/documents/pdf.js');
const { normalizeRender } = require('../server/src/documents/service.js');
import { restDocumentStore } from './firestoreRest.mjs';
import { parseChapterName, selectionKind } from '../src/collection/detect.js';

const STATE_VERSION = 1;
const GCS = 'https://storage.googleapis.com';

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      opts[k] = v !== undefined ? v : rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    } else opts._.push(a);
  }
  return { command, opts };
}

// Lists files under root as forward-slash relative paths, without following links.
// only: list just this subfolder of root (paths keep it as their first segment).
export async function walk(root, only = '') {
  const out = [];
  const stack = [only];
  while (stack.length) {
    const rel = stack.pop();
    const entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        // Repository metadata is never descended into.
        if (e.name === '.git' || e.name === '.github') continue;
        stack.push(r);
      } else if (e.isFile()) {
        const st = await fsp.stat(path.join(root, r));
        out.push({ path: r, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
      }
    }
  }
  return out;
}

export function md5File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('md5');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('base64'))).on('error', reject);
  });
}

export class StateFile {
  constructor(file) {
    this.file = file;
    this.data = { version: STATE_VERSION, hashes: {}, uploaded: {}, failed: {}, documents: {}, extracted: {} };
    this.dirty = 0;
  }

  async load() {
    try {
      const d = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      if (d.version === STATE_VERSION) this.data = { hashes: {}, uploaded: {}, failed: {}, documents: {}, extracted: {}, ...d };
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    return this;
  }

  // Unchanged files (same size and modification time) are not hashed again.
  async hash(root, f) {
    const cached = this.data.hashes[f.path];
    if (cached && cached[0] === f.size && cached[1] === f.mtimeMs) return cached[2];
    const md5 = await md5File(path.join(root, f.path));
    this.data.hashes[f.path] = [f.size, f.mtimeMs, md5];
    this.touch();
    return md5;
  }

  touch() {
    this.dirty++;
  }

  async save(force = false) {
    if (!force && this.dirty < 50) return;
    this.dirty = 0;
    const tmp = `${this.file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.data));
    await fsp.rename(tmp, this.file);
  }
}

// Access tokens come from `gcloud auth print-access-token` or the
// FACACCIMO_GCS_TOKEN variable; nothing is written to disk and no service
// account key is used.
export class Bucket {
  constructor(name, { fetchImpl = fetch, tokenSource } = {}) {
    this.name = name;
    this.fetch = fetchImpl;
    this.tokenSource = tokenSource || defaultToken;
    this.token = null;
    this.requests = 0;
  }

  async request(url, init = {}, retry = 0) {
    if (!this.token) this.token = await this.tokenSource();
    this.requests++;
    let res;
    try {
      res = await this.fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${this.token}` }, redirect: 'error' });
    } catch (e) {
      if (retry >= 4) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** retry));
      return this.request(url, init, retry + 1);
    }
    if (res.status === 401 && retry < 1) {
      this.token = await this.tokenSource(true);
      return this.request(url, init, retry + 1);
    }
    if ((res.status === 429 || res.status >= 500) && retry < 4) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** retry));
      return this.request(url, init, retry + 1);
    }
    return res;
  }

  async listAll(prefix) {
    const out = new Map();
    let pageToken = '';
    do {
      const q = new URLSearchParams({ prefix, maxResults: '1000', fields: 'items(name,md5Hash,size,generation),nextPageToken' });
      if (pageToken) q.set('pageToken', pageToken);
      const res = await this.request(`${GCS}/storage/v1/b/${encodeURIComponent(this.name)}/o?${q}`);
      if (!res.ok) throw new Error(`Listing failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
      const body = await res.json();
      for (const o of body.items || []) out.set(o.name, { md5: o.md5Hash, size: Number(o.size), generation: o.generation });
      pageToken = body.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  async metadata(objectName) {
    const res = await this.request(`${GCS}/storage/v1/b/${encodeURIComponent(this.name)}/o/${encodeURIComponent(objectName)}?fields=name,size,md5Hash,generation,contentType`);
    if (res.status === 404) throw Object.assign(new Error('Not found'), { code: 404 });
    if (!res.ok) throw new Error(`Metadata failed (${res.status})`);
    return res.json();
  }

  // Multipart upload with the expected MD5: Cloud Storage rejects the upload
  // if the stored bytes differ, and ifGenerationMatch=0 never overwrites.
  async upload(objectName, bytes, contentType, md5) {
    const boundary = `facaccimo${crypto.randomBytes(8).toString('hex')}`;
    const meta = JSON.stringify({ name: objectName, contentType, md5Hash: md5 });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`),
      bytes,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await this.request(`${GCS}/upload/storage/v1/b/${encodeURIComponent(this.name)}/o?uploadType=multipart&ifGenerationMatch=0`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    if (res.status === 412) return { conflict: true };
    if (!res.ok) throw new Error(`Upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const o = await res.json();
    if (o.md5Hash !== md5) throw new Error('Stored checksum does not match the local file');
    return { generation: o.generation };
  }
}

let cachedToken = null;
function defaultToken(refresh = false) {
  if (process.env.FACACCIMO_GCS_TOKEN && !refresh) return process.env.FACACCIMO_GCS_TOKEN;
  if (cachedToken && !refresh) return cachedToken;
  try {
    const cmd = process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud';
    cachedToken = execFileSync(cmd, ['auth', 'print-access-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' }).trim();
    return cachedToken;
  } catch (e) {
    throw new Error(refresh
      ? 'The access token expired. Set a new FACACCIMO_GCS_TOKEN and run the same command again: finished files are skipped.'
      : 'No credentials. Install the Google Cloud CLI and run "gcloud auth login", or set FACACCIMO_GCS_TOKEN (see docs/CLI.md).');
  }
}

// Every object to store for the detected collection, mirroring the browser importer.
const DOCUMENT_EXT = /\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i;

// mode 'native': archives and PDFs are uploaded intact and indexed;
// mode 'extracted': their pages are extracted locally and uploaded as images
// (keepOriginal also uploads and indexes the original file).
export function uploadPlan(detected, mode = 'native', { keepOriginal = false } = {}) {
  const files = [];
  const archives = [];
  const documents = [];
  for (const s of detected.series) {
    if (s.cover) files.push(s.cover);
    for (const c of s.chapters) if (c.kind !== 'loose') files.push(...c.pages);
    for (const a of s.archives) {
      if (mode === 'extracted') {
        archives.push(a);
        if (keepOriginal) documents.push(a.path);
      } else documents.push(a.path);
    }
  }
  return { files: [...new Set([...files, ...documents])], archives, documents };
}

// Indexes uploaded documents with the backend's own indexer, reading bytes
// from the local file (identical to the stored object: checked by MD5) and
// writing the record to Firestore with the user's credentials.
export function localIndexer({ root, bucket, prefix, project }) {
  const store = restDocumentStore({ project, request: (url, init) => bucket.request(url, init) });
  const local = (objectName) => path.join(root, objectName.slice(prefix.length));
  const shim = {
    file(objectName) {
      return {
        async getMetadata() {
          return [await bucket.metadata(objectName)];
        },
        createReadStream({ start = 0, end } = {}) {
          return fs.createReadStream(local(objectName), { start, end });
        },
        async download() {
          return [await fsp.readFile(local(objectName))];
        },
      };
    },
  };
  const docs = createDocuments({ bucket: shim, store, limits: documentLimits(process.env), config: {}, sniffImage: sniffImageType, log: { error() {} } });
  return { index: (objectName) => docs.index(objectName, { uploadedBy: 'cli' }), close: () => {} };
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

function progress(label, s, started) {
  const secs = (Date.now() - started) / 1000;
  const rate = s.bytes / Math.max(1, secs);
  const left = s.totalBytes - s.bytes;
  process.stdout.write(`\r${label}: ${s.done}/${s.total} done, ${s.skipped} unchanged, ${s.failed} failed · ${(s.bytes / 1024 ** 2).toFixed(0)} MiB · ${(rate / 1024 ** 2).toFixed(1)} MiB/s · ETA ${rate ? Math.round(left / rate / 60) : '?'} min   `);
}

// What the given folder is, decided like Import folders does: a single manga
// (its subfolders are chapters or volumes) is listed from its parent so the
// manga's own name stays the storage folder, never manga/1/, manga/2/…
export async function resolveRoot(dir, as = 'auto') {
  const abs = path.resolve(dir);
  const entries = [];
  const base = path.basename(abs);
  for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
    if (e.isDirectory()) entries.push({ path: `${base}/${e.name}/_` });
    else if (e.isFile()) entries.push({ path: `${base}/${e.name}` });
  }
  const kind = as === 'auto' ? (entries.length ? selectionKind(entries) : 'collection') : as;
  return kind === 'series' ? { root: path.dirname(abs), only: base, kind } : { root: abs, only: '', kind };
}

export async function scan(root, { only = '' } = {}) {
  const t0 = Date.now();
  const files = await walk(root, only);
  const t1 = Date.now();
  const detected = detectCollection(files.map(({ path: p, size }) => ({ path: p, size })));
  const t2 = Date.now();
  return { files, detected, timings: { walkMs: t1 - t0, detectMs: t2 - t1 } };
}

export function summary(detected) {
  return {
    totals: detected.totals,
    excluded: detected.excluded.length,
    exclusionReasons: detected.excluded.reduce((m, e) => ({ ...m, [e.reason]: (m[e.reason] || 0) + 1 }), {}),
    needsReview: detected.series.filter((s) => s.needsReview).map((s) => ({ series: s.name, notes: s.notes, chapters: s.chapters.filter((c) => c.needsReview).map((c) => ({ folder: c.folder, notes: c.notes })) })),
    series: detected.series.map((s) => ({ name: s.name, chapters: s.chapters.length, archives: s.archives.length, cover: s.cover || null, metadata: s.metadataFile || null })),
  };
}

export async function upload(root, { only = '', bucket, prefix = 'manga/', concurrency = 4, state, dryRun = false, mode = 'native', keepOriginal = false, render, indexer = null, log = console.log }) {
  const { files, detected } = await scan(root, { only });
  const byPath = new Map(files.map((f) => [f.path, f]));
  const plan = uploadPlan(detected, mode, { keepOriginal });
  log(`Listing gs://${bucket.name}/${prefix} …`);
  const remote = await bucket.listAll(prefix);
  const s = { total: plan.files.length, done: 0, skipped: 0, failed: 0, conflicts: [], bytes: 0, totalBytes: plan.files.reduce((n, p) => n + byPath.get(p).size, 0) };
  const started = Date.now();
  const tick = setInterval(() => progress(dryRun ? 'Checking' : 'Uploading', s, started), 2000);
  try {
    await pool(plan.files, concurrency, async (rel) => {
      const f = byPath.get(rel);
      const objectName = prefix + rel;
      try {
        const md5 = await state.hash(root, f);
        const existing = remote.get(objectName);
        if (existing && existing.md5 === md5) {
          s.skipped++;
          state.data.uploaded[rel] = md5;
        } else if (existing) {
          s.conflicts.push(objectName);
          state.data.failed[rel] = 'A different file is already stored at this path (not overwritten)';
          s.failed++;
        } else if (!dryRun) {
          const bytes = await fsp.readFile(path.join(root, rel));
          const doc = plan.documents.includes(rel) ? sniffDocument(bytes.subarray(0, 16)) : null;
          const type = doc ? doc.mime : sniffImageType(bytes.subarray(0, 16));
          if (!type || (!doc && type !== typeForName(rel))) throw new Error(plan.documents.includes(rel) ? 'Not a ZIP, RAR, 7Z or PDF (file signature)' : 'Not an image matching its extension');
          const r = await bucket.upload(objectName, bytes, type, md5);
          if (r.conflict) throw new Error('Appeared in storage during upload (not overwritten)');
          state.data.uploaded[rel] = md5;
          delete state.data.failed[rel];
          s.done++;
        } else s.done++;
        s.bytes += f.size;
      } catch (e) {
        s.failed++;
        state.data.failed[rel] = e.message;
      }
      state.touch();
      await state.save();
    });
    for (const a of plan.archives) await uploadArchive(root, a, { bucket, prefix, remote, state, s, dryRun, render });
    // Index uploaded documents; an unchanged, already indexed document is not indexed again.
    if (!dryRun && indexer) {
      for (const rel of plan.documents) {
        if (!state.data.uploaded[rel]) continue;
        const known = state.data.documents[rel];
        if (known && known.status === 'ready' && known.md5 === state.data.uploaded[rel]) continue;
        try {
          const d = await indexer.index(prefix + rel);
          state.data.documents[rel] = { id: d.id, pageCount: d.pageCount, status: d.status, md5: state.data.uploaded[rel], warnings: d.warnings };
          log(`Indexed ${rel}: ${d.pageCount} pages (${d.id})`);
        } catch (e) {
          state.data.documents[rel] = { status: 'failed', error: e.message };
          s.failed++;
        }
        state.touch();
      }
    }
  } finally {
    clearInterval(tick);
    progress(dryRun ? 'Checked' : 'Uploaded', s, started);
    process.stdout.write('\n');
    await state.save(true);
  }
  return { stats: s, detected, requests: bucket.requests };
}

// Chapter archives are extracted to a folder named after the archive.
// Pages of a local archive or PDF, in reading order, as [{ name, bytes }].
// Archive images keep their original bytes; PDF pages are the embedded image
// when it faithfully represents the page, otherwise a full render.
export async function documentPages(file, { render } = {}) {
  const limits = documentLimits(process.env);
  if (/\.(zip|cbz)$/i.test(file)) {
    const { images } = await readArchive(await fs.openAsBlob(file));
    return Promise.all(images.map(async (img) => ({ name: img.name, bytes: Buffer.from(await img.blob.arrayBuffer()) })));
  }
  const buf = await fsp.readFile(file);
  if (/\.pdf$/i.test(file)) {
    const engine = new PdfEngine(limits);
    try {
      const info = await engine.info(file, buf);
      const r = normalizeRender(render);
      const out = [];
      for (const p of info.pages) {
        const { bytes, contentType } = await engine.page(file, buf, p.page, r);
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[contentType] || 'png';
        out.push({ name: `${String(p.page).padStart(3, '0')}.${ext}`, bytes });
      }
      return out;
    } finally {
      engine.close();
    }
  }
  const archive = /\.(rar|cbr)$/i.test(file) ? await openRar(buf, limits) : await open7z(buf, limits);
  const { pages } = pagesFromEntries(archive.entries);
  const bytes = await archive.extract(pages.map((p) => p.entry));
  return pages.filter((p) => bytes.has(p.entry)).map((p) => ({ name: safeEntryName(p.name).split('/').pop(), bytes: bytes.get(p.entry) }));
}

// Extracted pages are stored in a folder named after the document.
async function uploadArchive(root, a, { bucket, prefix, remote, state, s, dryRun, render }) {
  const folder = a.path.replace(DOCUMENT_EXT, '');
  try {
    const pages = await documentPages(path.join(root, a.path), { render });
    const done = [];
    const names = new Set();
    for (const img of pages) {
      let name = img.name;
      for (let i = 2; names.has(name); i++) name = img.name.replace(/(\.\w+)$/, `_${i}$1`);
      names.add(name);
      const md5 = crypto.createHash('md5').update(img.bytes).digest('base64');
      const rel = `${folder}/${name}`;
      const existing = remote.get(prefix + rel);
      s.total++;
      if (existing && existing.md5 === md5) {
        s.skipped++;
        done.push(rel);
      } else if (existing) {
        s.failed++;
        state.data.failed[rel] = 'A different file is already stored at this path (not overwritten)';
      } else if (!dryRun) {
        const type = sniffImageType(img.bytes.subarray(0, 16));
        if (!type) throw new Error(`${img.name} is not an image`);
        await bucket.upload(prefix + rel, img.bytes, type, md5);
        state.data.uploaded[rel] = md5;
        s.done++;
        done.push(rel);
      } else s.done++;
    }
    if (!dryRun && done.length === pages.length) state.data.extracted[a.path] = { folder, pages: done };
  } catch (e) {
    s.failed++;
    state.data.failed[a.path] = e.message;
  }
}

// Builds series JSON for detected series from what is stored, and plans the
// URL migration of existing JSON. Writes files to `out`; never commits or pushes.
export async function buildJson(root, { only = '', bucket, prefix = 'manga/', existingDir, out, gateway, state = null, log = console.log }) {
  const { detected } = await scan(root, { only });
  // Indexed documents become chapters made of document page references.
  const docs = (state && state.data.documents) || {};
  const extracted = (state && state.data.extracted) || {};
  const ready = new Set();
  for (const s of detected.series) {
    for (const a of s.archives) {
      const x = extracted[a.path];
      if (x) {
        // Extracted pages take precedence over a kept original.
        const info = parseChapterName(a.path.split('/').pop());
        s.chapters.push({ folder: x.folder.slice(s.name.length + 1), number: a.number ?? info.number ?? (s.archives.length === 1 && !s.chapters.length ? 1 : null), volume: a.volume || '', title: a.title || '', group: '', kind: 'chapter', pages: x.pages });
        continue;
      }
      const d = docs[a.path];
      if (!d || d.status !== 'ready') continue;
      const info = parseChapterName(a.path.split('/').pop());
      const pages = Array.from({ length: d.pageCount }, (_, i) => `doc:${d.id}/${i + 1}`);
      pages.forEach((p) => ready.add(p));
      s.chapters.push({ folder: a.path.slice(s.name.length + 1), number: a.number ?? info.number ?? (s.archives.length === 1 && !s.chapters.length ? 1 : null), volume: a.volume || '', title: a.title || '', group: '', kind: 'chapter', pages, document: d.id });
    }
  }
  const remote = await bucket.listAll(prefix);
  const existing = [];
  const raw = {};
  if (existingDir) {
    for (const name of (await fsp.readdir(existingDir)).filter((n) => n.endsWith('.json'))) {
      try {
        raw[name] = JSON.parse(await fsp.readFile(path.join(existingDir, name), 'utf8'));
        existing.push({ name, title: raw[name].title });
      } catch (e) {
        log(`Skipping ${name}: ${e.message}`);
      }
    }
  }
  const sourcesOf = (json) => {
    const found = new Map();
    const add = (u) => {
      const gh = parseGitHubImageUrl(u);
      if (gh) found.set(`${gh.owner}/${gh.repo}`.toLowerCase(), { owner: gh.owner, repo: gh.repo });
    };
    if (json.cover) add(json.cover);
    for (const ch of Object.values(json.chapters || {})) for (const g of Object.values((ch && ch.groups) || {})) if (Array.isArray(g)) g.forEach(add);
    return [...found.values()];
  };
  const refs = new Map(Object.entries(raw).map(([n, j]) => [n, referencedRepoPaths(j, sourcesOf(j))]));
  await fsp.mkdir(out, { recursive: true });
  const report = { created: [], updated: [], ambiguous: [], migrations: [] };
  const taken = new Set(Object.keys(raw));
  const built = new Map();
  for (const s of detected.series) {
    const m = matchExistingSeries(s, existing, refs);
    if (m.ambiguous) {
      report.ambiguous.push({ series: s.name, candidates: m.ambiguous, how: m.how });
      continue;
    }
    const details = s.metadataFile ? parseDetails(await fsp.readFile(path.join(root, s.metadataFile), 'utf8').catch(() => '')) : null;
    const name = m.match ? m.match.name : seriesFileName(s.title, taken);
    taken.add(name);
    // Entries for the same file build on the previous result, never on a stale copy.
    const { json, report: r } = buildSeriesJson(s, { existing: built.get(name) || (m.match ? raw[name] : null), policy: 'skip', uploaded: (p) => remote.has(p) || ready.has(p), gatewayBase: gateway, storagePrefix: prefix, details });
    if (!r.added.length && !r.filled.length && !r.replaced.length && !r.appended.length) continue;
    built.set(name, json);
    await fsp.writeFile(path.join(out, name), JSON.stringify(json, null, 2));
    report[m.match ? 'updated' : 'created'].push({ file: name, series: s.name, matchedBy: m.how || null, added: r.added, incomplete: r.incomplete });
  }
  for (const [name, json] of Object.entries(raw)) {
    const plan = planMigration(json, { sources: sourcesOf(json), storagePrefix: prefix, gatewayBase: gateway, exists: (p) => remote.has(p) });
    if (!plan.stats.replaced && !plan.stats.missing) continue;
    report.migrations.push({ file: name, ...plan.stats, missing: plan.missing.slice(0, 50).map((x) => x.objectPath) });
    if (plan.stats.replaced && !plan.stats.missing) await fsp.writeFile(path.join(out, `migrated-${name}`), JSON.stringify(plan.json, null, 2));
  }
  return report;
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const root = opts._[0] && path.resolve(opts._[0]);
  const writeReport = async (name, data) => {
    const file = path.resolve(opts.report || `facaccimo-${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await fsp.writeFile(file, JSON.stringify(data, null, 2));
    console.log(`Report: ${file}`);
  };
  if (!command || command === 'help' || !root) {
    console.log(`Usage:
  node tools/facaccimo-cli.mjs scan   <collection folder>
  node tools/facaccimo-cli.mjs upload <collection or manga folder> [--as auto|collection|series] --bucket kanashii-images [--mode native|extracted] [--keep-original] [--format png|webp|jpeg] [--dpi 150] [--quality 90] [--pdf-mode auto|render] [--concurrency 4] [--dry-run] [--state file] [--project facaccimo-and-imgs]
  node tools/facaccimo-cli.mjs json   <collection or manga folder> [--as auto|collection|series] --bucket kanashii-images --gateway https://… [--existing <series json folder>] --out <folder>
See docs/CLI.md.`);
    process.exit(command ? 1 : 0);
  }
  // --as auto|collection|series: how to read the given folder (as in Import folders).
  const resolved = await resolveRoot(root, ['collection', 'series'].includes(opts.as) ? opts.as : 'auto');
  if (resolved.only) console.log(`Single manga "${resolved.only}": stored under ${opts.prefix || 'manga/'}${resolved.only}/ (use --as collection if its subfolders are separate manga)`);
  if (command === 'scan') {
    const { detected, files, timings } = await scan(resolved.root, { only: resolved.only });
    console.log(`${files.length} files: ${detected.totals.series} series, ${detected.totals.chapters} chapters, ${detected.totals.images} images, ${(detected.totals.bytes / 1024 ** 3).toFixed(2)} GiB; ${detected.excluded.length} excluded (${timings.walkMs} ms listing, ${timings.detectMs} ms detection)`);
    return writeReport('scan', summary(detected));
  }
  if (!opts.bucket) throw new Error('--bucket is required');
  const bucket = new Bucket(opts.bucket);
  const prefix = opts.prefix || 'manga/';
  if (command === 'upload') {
    const state = await new StateFile(path.resolve(opts.state || 'facaccimo-upload-state.json')).load();
    const mode = opts.mode === 'extracted' ? 'extracted' : 'native';
    const project = opts.project || process.env.GOOGLE_CLOUD_PROJECT || 'facaccimo-and-imgs';
    const indexer = localIndexer({ root: resolved.root, bucket, prefix, project });
    const render = { format: opts.format || 'png', dpi: Number(opts.dpi) || 150, quality: Number(opts.quality) || 90, mode: opts['pdf-mode'] || 'auto' };
    const r = await upload(resolved.root, { only: resolved.only, bucket, prefix, concurrency: Math.min(16, Math.max(1, Number(opts.concurrency) || 4)), state, dryRun: !!opts['dry-run'], mode, keepOriginal: !!opts['keep-original'], render, indexer });
    console.log(`${r.stats.done} ${opts['dry-run'] ? 'would upload' : 'uploaded'}, ${r.stats.skipped} already stored, ${r.stats.failed} failed, ${r.requests} storage requests.`);
    if (r.stats.failed) console.log('Run the same command again to retry failures; details are in the report.');
    return writeReport('upload', { stats: r.stats, failed: state.data.failed, summary: summary(r.detected) });
  }
  if (command === 'json') {
    if (!opts.out || !opts.gateway) throw new Error('--out and --gateway are required');
    const state = await new StateFile(path.resolve(opts.state || 'facaccimo-upload-state.json')).load();
    const report = await buildJson(resolved.root, { only: resolved.only, bucket, prefix, existingDir: opts.existing && path.resolve(opts.existing), out: path.resolve(opts.out), gateway: opts.gateway.replace(/\/$/, ''), state });
    console.log(`${report.created.length} new and ${report.updated.length} updated series files, ${report.migrations.length} migration plans, ${report.ambiguous.length} ambiguous matches. Review ${opts.out} before publishing.`);
    return writeReport('json', report);
  }
  throw new Error(`Unknown command ${command}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main().catch((e) => {
    console.error(`\nError: ${e.message}`);
    process.exit(1);
  });
}
