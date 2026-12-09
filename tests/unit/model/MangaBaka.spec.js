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
});
