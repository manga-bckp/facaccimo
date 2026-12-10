import MangaBaka from '@/model/MangaBaka';
import CorsProxy from '@/CorsProxy';
import { clearMetaCache, retryOptions } from '@/model/metaRequest';

retryOptions.baseMs = 0;
beforeEach(() => clearMetaCache());

jest.mock('@/CorsProxy', () => ({
  __esModule: true,
  default: {
    get: jest.fn()
  }
}));

describe('MangaBaka', () => {
  it('title picks english primary', () => {
    const s = { titles: [{ language: 'ja', title: 'JP', is_primary: true }, { language: 'en', title: 'EN', is_primary: true }] };
    expect(MangaBaka.title(s)).toBe('EN');
  });

  it('title falls back to first', () => {
    expect(MangaBaka.title({ titles: [{ title: 42 }] })).toBe('42');
    expect(MangaBaka.title({})).toBe('');
  });

  it('tags filters spoilers and sorts', () => {
    const s = { tags: [{ name: 'a', weight: 'incidental', is_spoiler: false }, { name: 'b', weight: 'defining', is_spoiler: true }, { name: 'c', weight: 'defining', is_spoiler: false }] };
    expect(MangaBaka.tags(s)).toEqual(['c', 'a']);
  });

  it('applyMeta replaces tags/status lines', () => {
    const out = MangaBaka.applyMeta('Desc\nTags: old\nStatus: old', ['x', 'y'], 'Ongoing');
    expect(out).toContain('Status: Ongoing');
    expect(out).toContain('Tags: x, y');
    expect(out).not.toContain('Tags: old');
  });

  it('applyMeta returns kept when no meta', () => {
    expect(MangaBaka.applyMeta('Hello', [], null)).toBe('Hello');
  });

  it('toSummary handles missing published', () => {
    const s = MangaBaka.toSummary({ id: 1, titles: [{ language: 'en', title: 'T', is_primary: true }], type: 'manga' });
    expect(s.title).toBe('T');
    expect(s.year).toBe('');
  });

  it('search returns results and total with pagination', async () => {
    CorsProxy.get.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: 1, titles: [{ language: 'en', title: 'T', is_primary: true }], type: 'manga', status: 'ongoing', published: { start_date: '2020-01-01' } }
        ],
        pagination: { count: 42 }
      })
    });
    const res = await MangaBaka.search('test query', 5, 2);
    expect(res.total).toBe(42);
    expect(res.results).toHaveLength(1);
    expect(res.results[0].title).toBe('T');
    expect(res.results[0].year).toBe('2020');
    expect(CorsProxy.get).toHaveBeenCalledTimes(1);
    const url = CorsProxy.get.mock.calls[0][0];
    expect(url).toContain('q=test%20query');
    expect(url).toContain('limit=5');
    expect(url).toContain('page=2');
  });

  it('search throws on non-ok response with message', async () => {
    CorsProxy.get.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ message: 'boom' })
    });
    await expect(MangaBaka.search('q')).rejects.toThrow('boom');
  });

  it('search throws fallback message on non-ok malformed JSON response', async () => {
    CorsProxy.get.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => { throw new Error('bad json'); }
    });
    await expect(MangaBaka.search('q')).rejects.toThrow('request failed (503)');
  });

  it('search propagates network errors', async () => {
    CorsProxy.get.mockRejectedValue(new Error('network'));
    await expect(MangaBaka.search('q')).rejects.toThrow('network');
  });

  it('applyMeta applies partial updates (status only or tags only)', () => {
    expect(MangaBaka.applyMeta('Desc\nTags: old', [], 'Ongoing')).toBe('Desc\n\nStatus: Ongoing');
    expect(MangaBaka.applyMeta('Desc\nStatus: old', ['a', 'b'], null)).toBe('Desc\n\nTags: a, b');
  });

  it('reads string cover URLs (current API) and nested ones (older responses)', () => {
    expect(MangaBaka.coverUrl({ raw: 'https://images.mangabaka.dev/c/1', x350: 'https://cdn.mangabaka.dev/x350' })).toBe('https://images.mangabaka.dev/c/1');
    expect(MangaBaka.coverUrl({ raw: null, x350: 'https://cdn.mangabaka.dev/x350' })).toBe('https://cdn.mangabaka.dev/x350');
    expect(MangaBaka.coverUrl({ raw: { url: 'https://old/raw' } })).toBe('https://old/raw');
    expect(MangaBaka.coverUrl({ raw: 'javascript:alert(1)' })).toBe('');
    expect(MangaBaka.coverUrl(null)).toBe('');
    expect(MangaBaka.toImport({ id: 7, titles: [], cover: { raw: 'https://images.mangabaka.dev/c/7' } }).cover).toBe('https://images.mangabaka.dev/c/7');
  });

  it('takes genres from genre tags and keeps them out of tags', () => {
    const s = { tags: [
      { name: 'Action', is_genre: true, weight: 'core' },
      { name: 'Spoiler Genre', is_genre: true, is_spoiler: true },
      { name: 'Swordplay', is_genre: false, weight: 'defining' },
    ] };
    expect(MangaBaka.toImport(s).genres).toEqual(['Action']);
    expect(MangaBaka.tags(s)).toEqual(['Swordplay']);
    expect(MangaBaka.genres({ genres: ['Drama'] })).toEqual(['Drama']);
  });

  it('ranks the current tag weights core > defining > recurrent > unweighted > incidental', () => {
    const w = ['incidental', 'unweighted', 'recurrent', 'defining', 'core'];
    expect(MangaBaka.tags({ tags: w.map(weight => ({ name: weight, weight })) })).toEqual(['core', 'defining', 'recurrent', 'unweighted', 'incidental']);
  });

  it('getSeries follows a merged series to its replacement, with a hop limit', async () => {
    CorsProxy.get
        .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { id: 1, state: 'merged', merged_with: 2 } }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { id: 2, state: 'active', merged_with: null } }) });
    expect((await MangaBaka.getSeries(1)).id).toBe(2);
    expect(CorsProxy.get.mock.calls.slice(-1)[0][0]).toContain('/v2/series/2?schema=full');

    clearMetaCache();
    CorsProxy.get.mockReset();
    let n = 10;
    CorsProxy.get.mockImplementation(async () => ({ ok: true, json: async () => ({ data: { id: n, state: 'merged', merged_with: ++n } }) }));
    const last = await MangaBaka.getSeries(10);
    expect(CorsProxy.get).toHaveBeenCalledTimes(4);
    expect(last.state).toBe('merged');
  });
});
