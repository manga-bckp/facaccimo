import { analyse, collectReferences, estimateCost } from '@/collection/maintenance';

const GW = 'https://gw.example';
const url = (p) => `${GW}/img/${p.split('/').map(encodeURIComponent).join('/')}`;

describe('maintenance analysis', () => {
  const series = [
    { name: 'A.json', json: { cover: url('manga/A/cover.jpg'), chapters: { 1: { groups: { '': [url('manga/A/1/01.jpg'), url('manga/A/1/02.jpg'), 'https://imgur.com/x.jpg'] } } } } },
    { name: 'B.json', json: { chapters: { 1: { groups: { G: [url('manga/A/1/01.jpg')] } } } } },
  ];
  const objects = [
    { path: 'manga/A/cover.jpg', size: 10, md5: 'c' },
    { path: 'manga/A/1/01.jpg', size: 100, md5: 'x' },
    { path: 'manga/A/1/copy.jpg', size: 100, md5: 'x' },
    { path: 'manga/Old/1/01.jpg', size: 50, md5: 'o' },
  ];

  it('finds orphans, missing references, duplicates and per-series usage', () => {
    const refs = collectReferences(series, GW);
    expect(refs.get('manga/A/1/01.jpg')).toEqual(['A.json ch 1', 'B.json ch 1 [G]']);
    const r = analyse(objects, refs);
    expect(r.totals).toMatchObject({ files: 4, bytes: 260, series: 2 });
    expect(r.orphans.map((o) => o.path)).toEqual(['manga/A/1/copy.jpg', 'manga/Old/1/01.jpg']);
    expect(r.orphans.every((o) => o.certain === false)).toBe(true);
    expect(r.missing).toEqual([{ path: 'manga/A/1/02.jpg', usedBy: ['A.json ch 1'] }]);
    expect(r.duplicates).toEqual([{ md5: 'x', size: 100, paths: ['manga/A/1/01.jpg', 'manga/A/1/copy.jpg'], referenced: 1 }]);
    expect(r.deletedSeriesFolders.map((s) => s.series)).toEqual(['Old']);
  });

  it('never treats shared images as orphans', () => {
    const r = analyse(objects, collectReferences(series, GW), { coverageComplete: true });
    expect(r.orphans.find((o) => o.path === 'manga/A/1/01.jpg')).toBeUndefined();
    expect(r.orphans.every((o) => o.certain)).toBe(true);
  });
});

describe('estimateCost', () => {
  it('estimates in BRL and grows with reads', () => {
    const small = estimateCost({ bytes: 16 * 1024 ** 3, files: 21774, monthlyPageReads: 1000, usdToBrl: 5 });
    expect(small.usd.storage).toBeCloseTo(0.32, 2);
    expect(small.totalBrl).toBeCloseTo(small.totalUsd * 5, 6);
    const big = estimateCost({ bytes: 16 * 1024 ** 3, files: 21774, monthlyPageReads: 100000, usdToBrl: 5 });
    expect(big.brl.egress).toBeGreaterThan(small.brl.egress);
  });
});

describe('reference coverage for safe cleanup', () => {
  const { collectReferences, referenceCoverage, analyse } = require('@/collection/maintenance');
  const GW = 'https://gw';
  const ID = 'AbCdEfGhIjKlMnOp';
  const obj = (path) => ({ path, size: 10, md5: path, updated: '' });
  const objects = ['manga/A/1.jpg', 'manga/A/moved.jpg', 'manga/A/doc.cbz', 'manga/A/draft.jpg', 'manga/A/pending.jpg', 'manga/A/orphan.jpg', 'manga/A/new.pdf'].map(obj);
  const published = [{ name: 'A.json', json: { chapters: { 1: { groups: { G: [`${GW}/img/manga/A/1.jpg`, `${GW}/img/manga/A/old.jpg`, `${GW}/doc/${ID}/2`] } } } } }];

  it('protects drafts, pending operations, moved paths and documents; only true orphans remain', () => {
    const refs = collectReferences(published, GW);
    const { protect, incomplete } = referenceCoverage(refs, {
      gatewayBase: GW,
      aliasTargets: { 'manga/A/old.jpg': 'manga/A/moved.jpg' },
      documents: [{ id: ID, path: 'manga/A/doc.cbz', status: 'ready' }, { id: 'ZZZZZZZZZZZZZZZZ', path: 'manga/A/new.pdf', status: 'indexing' }],
      drafts: [{ key: 'A.json', data: { diff: { chapters: { 2: { groups: { G: [`${GW}/img/manga/A/draft.jpg`] } } } } } }],
      operations: [{ title: 'Import', data: { status: 'running', pending: { 'manga/A/': ['pending.jpg'] } } }, { title: 'Old', data: { status: 'done', pending: { 'manga/A/': ['orphan.jpg'] } } }],
    });
    expect(incomplete).toEqual([]);
    const r = analyse(objects, refs, { coverageComplete: true, protect, incomplete });
    expect(r.orphans.map((o) => o.path)).toEqual(['manga/A/orphan.jpg']);
    expect(r.orphans[0].certain).toBe(true);
    expect(r.protectedOnly.map((o) => o.path).sort()).toEqual(['manga/A/draft.jpg', 'manga/A/new.pdf', 'manga/A/pending.jpg']);
    expect(r.missing).toEqual([]);
  });

  it('never marks deletion as certain when a reference source is incomplete', () => {
    const refs = collectReferences(published, GW);
    const { protect, incomplete } = referenceCoverage(refs, { gatewayBase: GW, documents: [], operations: [{ title: 'Big', data: { status: 'running', pending: {}, pendingTruncated: true } }] });
    expect(incomplete.length).toBe(2);
    const r = analyse(objects, refs, { coverageComplete: true, protect, incomplete });
    expect(r.orphans.every((o) => o.certain === false)).toBe(true);
  });
});
