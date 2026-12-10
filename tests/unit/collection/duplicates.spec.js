import { dHash, hamming, similarGroups, repeatedPages, duplicateReport, recoverableBytes } from '@/collection/duplicates';

// A 9x8 gradient image, optionally noisy (re-compression) or brightened.
const image = (fn) => Uint8Array.from({ length: 72 }, (_, i) => Math.max(0, Math.min(255, fn(i % 9, Math.floor(i / 9)))));

describe('visual similarity', () => {
  const base = image((x, y) => (x * 23 + y * 7) % 256);
  const recompressed = image((x, y) => ((x * 23 + y * 7) % 256) + ((x + y) % 2));
  const brighter = image((x, y) => ((x * 23 + y * 7) % 256) + 20);
  const other = image((x, y) => ((8 - x) * 29 + y * 3) % 256);

  it('gives near-identical hashes for re-encoded or brightened copies and distant ones for other pages', () => {
    expect(hamming(dHash(base), dHash(recompressed))).toBeLessThanOrEqual(6);
    expect(hamming(dHash(base), dHash(brighter))).toBeLessThanOrEqual(6);
    expect(hamming(dHash(base), dHash(other))).toBeGreaterThan(20);
  });

  it('reports visually similar, non-identical images only, never exact copies', () => {
    const items = [
      { path: 'a.jpg', hash: dHash(base), md5: 'm1', size: 10 },
      { path: 'a.webp', hash: dHash(recompressed), md5: 'm2', size: 8 },
      { path: 'copy.jpg', hash: dHash(base), md5: 'm1', size: 10 },
      { path: 'z.jpg', hash: dHash(other), md5: 'm3', size: 10 },
    ];
    const groups = similarGroups(items);
    expect(groups).toHaveLength(1);
    expect(groups[0].map((x) => x.path).sort()).toEqual(['a.jpg', 'a.webp', 'copy.jpg']);
    expect(similarGroups([items[0], items[2]])).toEqual([]);
  });
});

describe('repeated pages', () => {
  it('finds pages repeated by URL or by content and leaves the list untouched', () => {
    const urls = ['u/1.jpg', 'u/credits.jpg', 'u/2.jpg', 'u/credits.jpg', 'u/3-dup.jpg'];
    const md5 = { 'u/2.jpg': 'same', 'u/3-dup.jpg': 'same' };
    const copy = [...urls];
    const found = repeatedPages(urls, (u) => md5[u] || null);
    expect(found.map((g) => g.positions)).toEqual([[2, 4], [3, 5]]);
    expect(urls).toEqual(copy);
  });
});

describe('duplicate report', () => {
  it('counts recoverable space as every copy but one', () => {
    const g = { sha256: 'a'.repeat(64), size: 100, md5: 'x', copies: [{ path: 'manga/1/1.jpg', links: 2 }, { path: 'manga/T/1/1.jpg' }, { path: 'manga/U/1.jpg' }] };
    expect(recoverableBytes(g)).toBe(200);
    const r = duplicateReport([g], { published: new Map([['manga/1/1.jpg', ['NPC ch 1']]]) });
    expect(r).toEqual(expect.objectContaining({ groups: 1, copies: 3, recoverableBytes: 200 }));
    expect(r.items[0].copies[0]).toEqual({ path: 'manga/1/1.jpg', links: 2, published: ['NPC ch 1'], drafts: [] });
  });
});
