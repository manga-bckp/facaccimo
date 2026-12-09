import { objectPathFromGatewayUrl } from './migrate.js';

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
    const p = objectPathFromGatewayUrl(gatewayBase, url);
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

/**
 * Analyses a full listing against references.
 * objects: [{ path, size, md5, updated }]
 * coverageComplete: the user confirmed these series are the only places referencing the bucket.
 */
export function analyse(objects, refs, { coverageComplete = false, prefix = 'manga/' } = {}) {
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
  const orphans = objects
    .filter((o) => !refs.has(o.path))
    .map((o) => ({ ...o, certain: coverageComplete }));
  const missing = [...refs.entries()].filter(([p]) => !present.has(p)).map(([path, usedBy]) => ({ path, usedBy }));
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
