import { proposeSeriesFields, applySeriesFields, proposeChapterMeta, applyChapterMeta, normalizeChapterNumber, parseMetadataQuery } from '@/collection/metadataMerge';
import { getJson, clearMetaCache } from '@/model/metaRequest';

describe('series metadata review', () => {
  const imported = { title: 'Tusk', altTitles: ['タスク'], description: '', author: 'BloodingHeart', artist: '', genres: ['BL'], status: 'ongoing', ids: { mangabaka: '123' } };

  it('selects only missing fields by default and never applies empty values', () => {
    const series = { title: 'My Tusk', author: '', description: 'Mine', chapters: {} };
    const rows = proposeSeriesFields(series, imported, 'MangaBaka');
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(Object.keys(byKey)).toEqual(['title', 'altTitles', 'author', 'status', 'genres', 'ids']);
    expect(byKey.title).toMatchObject({ current: 'My Tusk', imported: 'Tusk', replaces: true, selected: false, provider: 'MangaBaka' });
    expect(byKey.author.selected).toBe(true);
    applySeriesFields(series, rows);
    expect(series).toMatchObject({ title: 'My Tusk', author: 'BloodingHeart', description: 'Mine', facaccimo: { altTitles: ['タスク'], genres: ['BL'], status: 'ongoing', ids: { mangabaka: '123' } } });
  });

  it('replaces a manual value only when selected', () => {
    const series = { title: 'My Tusk', chapters: {} };
    const rows = proposeSeriesFields(series, imported, 'MangaBaka');
    rows.find((r) => r.key === 'title').selected = true;
    applySeriesFields(series, rows);
    expect(series.title).toBe('Tusk');
  });
});

describe('chapter metadata', () => {
  const chapters = {
    0: { title: '', volume: '', groups: { G: ['a'] } },
    1: { title: 'Manual', volume: '', groups: { G: ['b'] } },
    '10.5': { title: '', volume: '', groups: { G: ['c'] } },
    Extra: { title: '', volume: '', groups: {} },
  };
  const provided = [
    { number: '0', title: 'Prologue', volume: '1' },
    { number: '1', title: 'Start', volume: '1' },
    { number: '10.50', title: 'Side A', volume: '2' },
    { number: '10.5', title: 'Side B', volume: '2' },
    { number: 'extra', title: 'Bonus', volume: '' },
    { number: '99', title: 'Later', volume: '9' },
  ];

  it('normalizes decimal, zero and special chapter numbers', () => {
    expect(['001', '1.50', '0', 'Extra'].map(normalizeChapterNumber)).toEqual(['1', '1.5', '0', 'extra']);
  });

  it('matches chapters, flags ambiguous releases and never touches pages', () => {
    const { rows, unmatched } = proposeChapterMeta(chapters, provided);
    const r = Object.fromEntries(rows.map((x) => [x.key, x]));
    expect(r[0]).toMatchObject({ newTitle: 'Prologue', useTitle: true, useVolume: true });
    expect(r[1]).toMatchObject({ currentTitle: 'Manual', useTitle: false, useVolume: true });
    expect(r['10.5']).toMatchObject({ ambiguous: true, useTitle: false, titles: ['Side A', 'Side B'] });
    expect(r.Extra.newTitle).toBe('Bonus');
    expect(unmatched).toEqual(['99']);
    r['10.5'].newTitle = 'Side B';
    r['10.5'].useTitle = true;
    applyChapterMeta(chapters, rows);
    expect(chapters[1].title).toBe('Manual');
    expect(chapters['10.5'].title).toBe('Side B');
    expect(chapters[0]).toMatchObject({ title: 'Prologue', volume: '1', groups: { G: ['a'] } });
  });
});

describe('metadata query parsing', () => {
  it('recognises provider URLs and ids', () => {
    expect(parseMetadataQuery('https://mangabaka.org/series/4521')).toEqual({ provider: 'mangabaka', id: '4521' });
    expect(parseMetadataQuery('https://mangadex.org/title/0aea9f43-d4a9-4bf7-bebc-550a512f9b95/x')).toEqual({ provider: 'mangadex', id: '0aea9f43-d4a9-4bf7-bebc-550a512f9b95' });
    expect(parseMetadataQuery('Java Bonds')).toEqual({ query: 'Java Bonds' });
  });
});

describe('provider requests', () => {
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } });
  beforeEach(clearMetaCache);

  it('deduplicates, caches and retries rate limits', async () => {
    let n = 0;
    const get = jest.fn(async () => (n++ === 0 ? { ok: false, status: 429, json: async () => ({}), headers: { get: () => '0' } } : ok({ v: 1 })));
    const a = getJson('MangaDex', 'https://api/x', { get });
    const b = getJson('MangaDex', 'https://api/x', { get });
    expect(await a).toEqual({ v: 1 });
    expect(await b).toEqual({ v: 1 });
    expect(await getJson('MangaDex', 'https://api/x', { get })).toEqual({ v: 1 });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('reports clear provider errors and supports cancellation', async () => {
    const get = async () => ({ ok: false, status: 404, json: async () => ({}), headers: { get: () => null } });
    await expect(getJson('MangaBaka', 'https://api/missing', { get })).rejects.toThrow('MangaBaka: not found');
    const controller = new AbortController();
    const slow = getJson('MangaBaka', 'https://api/slow', { get: () => new Promise(() => {}), signal: controller.signal });
    controller.abort();
    await expect(slow).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Series model', () => {
  it('keeps unknown properties through a load and save', () => {
    // eslint-disable-next-line global-require
    const Series = require('@/model/Series').default;
    const s = Series.fromJson({ title: 'A', chapters: {}, facaccimo: { genres: ['BL'] }, groups: { 1: 'x' }, __proto__: { polluted: true } });
    expect(JSON.parse(JSON.stringify(s))).toMatchObject({ title: 'A', facaccimo: { genres: ['BL'] }, groups: { 1: 'x' } });
    expect({}.polluted).toBeUndefined();
  });
});
