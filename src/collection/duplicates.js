// Duplicate analysis helpers shared by Maintenance and the chapter tools.
// Exact duplicates come from the backend's content index (SHA-256). Visual
// similarity is only ever a suggestion for manual review.

// 64-bit difference hash of a 9x8 grayscale image (row-major, 72 values).
// Robust to re-compression, format changes, resizing and metadata changes.
export function dHash(gray) {
  if (!gray || gray.length < 72) throw new Error('dHash needs 9x8 grayscale pixels');
  let hi = 0;
  let lo = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const bit = gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1 : 0;
      const n = y * 8 + x;
      if (n < 32) hi = (hi | (bit << (31 - n))) >>> 0;
      else lo = (lo | (bit << (63 - n))) >>> 0;
    }
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

function popcount(v) {
  let x = v >>> 0;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

export function hamming(a, b) {
  return popcount(parseInt(a.slice(0, 8), 16) ^ parseInt(b.slice(0, 8), 16)) + popcount(parseInt(a.slice(8), 16) ^ parseInt(b.slice(8), 16));
}

// Groups images whose hashes differ in at most `threshold` bits. Exact copies
// (same MD5 and size) are left to exact deduplication and not reported here.
// items: [{ path, hash, md5, size }]
export function similarGroups(items, threshold = 6) {
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      if (a.md5 && a.md5 === b.md5 && a.size === b.size) continue;
      if (hamming(a.hash, b.hash) <= threshold) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  items.forEach((it, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(it);
  });
  return [...groups.values()].filter((g) => g.length > 1 && new Set(g.map((x) => `${x.md5}:${x.size}`)).size > 1);
}

// Pages that appear more than once in one chapter, by identical URL or by
// identical content (keyOf(url) -> checksum, or null when unknown).
// Returns [{ key, positions: [1-based], urls }]; never changes the chapter.
export function repeatedPages(urls, keyOf = () => null) {
  const groups = new Map();
  urls.forEach((u, i) => {
    const key = keyOf(u) || `url:${u}`;
    if (!groups.has(key)) groups.set(key, { key, positions: [], urls: [] });
    const g = groups.get(key);
    g.positions.push(i + 1);
    g.urls.push(u);
  });
  return [...groups.values()].filter((g) => g.positions.length > 1 && !(g.urls[0] === '' && g.key === 'url:'));
}

export const recoverableBytes = (group) => Math.max(0, group.copies.length - 1) * (group.size || 0);

// Labels of everything that uses a stored path: published series, drafts and
// links (other logical paths served by it).
export function usesOf(path, { published = new Map(), drafts = new Map() } = {}) {
  return {
    published: published.get(path) || [],
    drafts: drafts.get(path) || [],
  };
}

// A plain, shareable report of duplicate groups.
export function duplicateReport(groups, refs = {}) {
  return {
    generatedAt: new Date().toISOString(),
    groups: groups.length,
    copies: groups.reduce((n, g) => n + g.copies.length, 0),
    recoverableBytes: groups.reduce((n, g) => n + recoverableBytes(g), 0),
    items: groups.map((g) => ({
      sha256: g.sha256,
      size: g.size,
      md5: g.md5,
      recoverableBytes: recoverableBytes(g),
      copies: g.copies.map((c) => ({ path: c.path, links: c.links || 0, ...usesOf(c.path, refs) })),
    })),
  };
}
