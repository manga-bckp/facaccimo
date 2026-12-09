import { objectPathFromGatewayUrl, documentIdFromUrl } from './migrate.js';
import { expandPaths } from '../cloud/operations.js';

// Default list prices (USD) for us-east1 Standard storage and Cloud Run egress.
// They are estimates: check the current Google Cloud pricing pages.
export const DEFAULT_PRICES = {
  storagePerGiBMonth: 0.02,
  classAPer1k: 0.005,
  classBPer1k: 0.0004,
  egressPerGiB: 0.12,
  freeEgressGiB: 1,
  cloudRunRequestsPerMillion: 0.4,
  freeCloudRunRequests: 2000000,
};

const GiB = 1024 ** 3;

// Collects every gateway object path referenced by the given series JSON objects.
export function collectReferences(seriesList, gatewayBase) {
  const refs = new Map();
  const add = (url, label) => {
    const doc = documentIdFromUrl(gatewayBase, url);
    const p = doc ? `doc:${doc.id}` : objectPathFromGatewayUrl(gatewayBase, url);
    if (!p) return;
    if (!refs.has(p)) refs.set(p, []);
    refs.get(p).push(label);
  };
  for (const { name, json } of seriesList) {
    if (json.cover) add(json.cover, `${name} cover`);
    for (const [key, ch] of Object.entries(json.chapters || {})) {
      for (const [group, pages] of Object.entries((ch && ch.groups) || {})) {
        if (Array.isArray(pages)) pages.forEach((u) => add(u, `${name} ch ${key}${group ? ` [${group}]` : ''}`));
      }
    }
  }
  return refs;
}

// Every URL inside a series JSON or a draft diff (cover and chapter groups).
function urlsIn(json) {
  const out = [];
  if (!json || typeof json !== 'object') return out;
  if (typeof json.cover === 'string') out.push(json.cover);
  const fields = json.fields && typeof json.fields === 'object' ? json.fields : null;
  if (fields && typeof fields.cover === 'string') out.push(fields.cover);
  for (const ch of Object.values(json.chapters || {})) {
    for (const pages of Object.values((ch && ch.groups) || {})) if (Array.isArray(pages)) out.push(...pages.filter((u) => typeof u === 'string'));
  }
  return out;
}

/**
 * Turns every source that is not published JSON into protections, and adds
 * the stored objects behind document page URLs and moved paths to `refs`.
 *  drafts: [{ key, data }] series drafts (data.diff or data.series)
 *  operations: [{ title, data }] operation checkpoints (data.pending, data.status, data.pendingTruncated)
 *  documents: [{ id, path, status }] document records
 *  aliasTargets: { earlierPath: currentPath } for referenced paths that were moved
 * Returns { protect: Map(path -> reasons[]), incomplete: [reasons coverage is not complete] }.
 */
export function referenceCoverage(refs, { drafts = [], operations = [], documents = [], aliasTargets = {}, gatewayBase }) {
  const protect = new Map();
  const incomplete = [];
  const mark = (path, reason) => {
    if (!protect.has(path)) protect.set(path, []);
    protect.get(path).push(reason);
  };
  const docPath = new Map(documents.filter((d) => d.status !== 'deleted').map((d) => [d.id, d.path]));
  const resolve = (p) => (p.startsWith('doc:') ? docPath.get(p.slice(4)) || null : aliasTargets[p] || p);

  // Published references through moved paths or document IDs reach the current object.
  for (const [p, labels] of [...refs]) {
    const target = resolve(p);
    if (target && target !== p) {
      refs.set(target, [...(refs.get(target) || []), ...labels]);
      refs.delete(p);
    }
    if (p.startsWith('doc:') && !target) incomplete.push(`document ${p.slice(4)} is referenced but has no record`);
  }
  for (const d of drafts) {
    const data = d.data || {};
    for (const u of [...urlsIn(data.diff), ...urlsIn(data.series)]) {
      const doc = documentIdFromUrl(gatewayBase, u);
      const p = doc ? docPath.get(doc.id) : objectPathFromGatewayUrl(gatewayBase, u);
      if (p) mark(resolve(p) || p, `unpublished draft ${d.key || ''}`.trim());
    }
  }
  for (const o of operations) {
    const data = o.data || {};
    if (data.status === 'done') continue;
    if (data.pendingTruncated) incomplete.push(`operation "${o.title}" has too many pending files to list`);
    for (const p of expandPaths(data.pending || {})) mark(p, `pending operation: ${o.title}`);
  }
  // An indexed document is a shared asset: its pages may be used anywhere, so
  // it is only unreferenced when no published JSON or draft uses its ID.
  for (const d of documents) {
    if (d.status === 'deleted') continue;
    if (d.status !== 'ready') mark(d.path, `document ${d.status}`);
  }
  return { protect, incomplete };
}

/**
 * Analyses a full listing against references.
 * objects: [{ path, size, md5, updated }]
 * coverageComplete: the user confirmed these series are the only places referencing the bucket.
 */
export function analyse(objects, refs, { coverageComplete = false, prefix = 'manga/', protect = new Map(), incomplete = [] } = {}) {
  const bySeries = new Map();
  const byChapter = new Map();
  const byMd5 = new Map();
  const present = new Set();
  let bytes = 0;
  for (const o of objects) {
    present.add(o.path);
    bytes += o.size;
    const rest = o.path.slice(prefix.length).split('/');
    const series = rest[0];
    const s = bySeries.get(series) || { series, files: 0, bytes: 0 };
    s.files++;
    s.bytes += o.size;
    bySeries.set(series, s);
    const folder = rest.length > 2 ? rest.slice(0, -1).join('/') : `${series} (series folder)`;
    const c = byChapter.get(folder) || { folder, files: 0, bytes: 0 };
    c.files++;
    c.bytes += o.size;
    byChapter.set(folder, c);
    if (o.md5) {
      if (!byMd5.has(o.md5)) byMd5.set(o.md5, []);
      byMd5.get(o.md5).push(o);
    }
  }
  // Deletion is only offered as safe when the user confirmed coverage and
  // every other reference source (drafts, operations, documents) was readable.
  const certain = coverageComplete && incomplete.length === 0;
  const unreferenced = objects.filter((o) => !refs.has(o.path));
  const orphans = unreferenced.filter((o) => !protect.has(o.path)).map((o) => ({ ...o, certain, kind: /\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i.test(o.path) ? 'document' : 'image' }));
  const protectedOnly = unreferenced.filter((o) => protect.has(o.path)).map((o) => ({ ...o, reasons: protect.get(o.path) }));
  const missing = [...refs.entries()].filter(([p]) => !p.startsWith('doc:') && !present.has(p)).map(([path, usedBy]) => ({ path, usedBy }));
  // Identical bytes stored at several paths; each copy may be referenced, so nothing is removed automatically.
  const duplicates = [...byMd5.values()]
    .filter((list) => list.length > 1)
    .map((list) => ({ md5: list[0].md5, size: list[0].size, paths: list.map((o) => o.path), referenced: list.filter((o) => refs.has(o.path)).length }));
  const seriesFolders = [...bySeries.values()].map((s) => ({
    ...s,
    referenced: [...refs.keys()].some((p) => p.startsWith(`${prefix}${s.series}/`)),
  }));
  const recent = [...objects].sort((a, b) => String(b.updated).localeCompare(String(a.updated))).slice(0, 25);
  return {
    totals: { files: objects.length, bytes, series: bySeries.size, chapterFolders: byChapter.size, referenced: refs.size },
    series: seriesFolders.sort((a, b) => b.bytes - a.bytes),
    chapters: [...byChapter.values()].sort((a, b) => b.bytes - a.bytes),
    orphans,
    protectedOnly,
    incomplete,
    orphanBytes: orphans.reduce((n, o) => n + o.size, 0),
    missing,
    duplicates,
    duplicateBytes: duplicates.reduce((n, d) => n + d.size * (d.paths.length - 1), 0),
    deletedSeriesFolders: seriesFolders.filter((s) => !s.referenced),
    recent,
  };
}

// Monthly estimate in BRL. Inputs the user controls: exchange rate and expected page reads.
export function estimateCost({ bytes, files, monthlyPageReads = 2000, avgPageBytes = null, usdToBrl = 5.4, prices = DEFAULT_PRICES, signedUrls = true, monthlyUploads = 0 }) {
  const avg = avgPageBytes || (files ? bytes / files : 0);
  const storage = (bytes / GiB) * prices.storagePerGiBMonth;
  const egressGiB = (monthlyPageReads * avg) / GiB;
  const egress = Math.max(0, egressGiB - prices.freeEgressGiB) * prices.egressPerGiB;
  // Each read: one Class B get (plus one metadata get when streamed through the gateway).
  const classB = ((monthlyPageReads * (signedUrls ? 1 : 2)) / 1000) * prices.classBPer1k;
  const classA = ((monthlyUploads * 2 + Math.ceil(files / 1000)) / 1000) * prices.classAPer1k;
  const runRequests = signedUrls ? monthlyPageReads / 50 : monthlyPageReads;
  const cloudRun = (Math.max(0, runRequests - prices.freeCloudRunRequests) / 1e6) * prices.cloudRunRequestsPerMillion;
  const usd = { storage, egress, classA, classB, cloudRun };
  const total = Object.values(usd).reduce((a, b) => a + b, 0);
  const brl = Object.fromEntries(Object.entries(usd).map(([k, v]) => [k, v * usdToBrl]));
  return { usd, brl, totalUsd: total, totalBrl: total * usdToBrl, egressGiB };
}
