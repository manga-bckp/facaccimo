import MangaDex from '@/model/MangaDex';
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

describe('MangaDex', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('title', () => {
    it('prefers en then ja-ro then first value then empty', () => {
      expect(MangaDex.title({ attributes: { title: { en: 'E', 'ja-ro': 'J', fr: 'F' } } })).toBe('E');
      expect(MangaDex.title({ attributes: { title: { 'ja-ro': 'J', fr: 'F' } } })).toBe('J');
      expect(MangaDex.title({ attributes: { title: { fr: 'F' } } })).toBe('F');
      expect(MangaDex.title({ attributes: {} })).toBe('');
      expect(MangaDex.title({})).toBe('');
    });
  });

  describe('toSummary', () => {
    it('maps fields and builds cover url when cover_art present', () => {
      const item = {
        id: 'manga-1',
        attributes: { status: 'ongoing', year: 2020, title: { en: 'T' } },
        relationships: [
          { type: 'author' },
          { type: 'cover_art', attributes: { fileName: 'cover.jpg' } }
        ]
      };
      const s = MangaDex.toSummary(item);
      expect(s.id).toBe('manga-1');
      expect(s.title).toBe('T');
      expect(s.status).toBe('ongoing');
      expect(s.year).toBe(2020);
      expect(s.coverUrl).toBe('https://uploads.mangadex.org/covers/manga-1/cover.jpg');
    });

    it('sets coverUrl null when no cover_art', () => {
      const item = { id: 'm2', attributes: { title: { en: 'X' } }, relationships: [] };
      const s = MangaDex.toSummary(item);
      expect(s.coverUrl).toBeNull();
    });
  });

  describe('search', () => {
    it('returns mapped summaries on ok response', async () => {
      CorsProxy.get.mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: '1', attributes: { title: { en: 'A' }, status: 'hiatus', year: 2019 }, relationships: [] }
          ]
        })
      });
      const res = await MangaDex.search('query', 5);
      expect(res).toHaveLength(1);
      expect(res[0].title).toBe('A');
      expect(CorsProxy.get).toHaveBeenCalledTimes(1);
      const url = CorsProxy.get.mock.calls[0][0];
      expect(url).toContain('/manga?title=');
      expect(url).toContain('limit=5');
    });

    it('returns empty array when body.data missing', async () => {
      CorsProxy.get.mockResolvedValue({
        ok: true,
        json: async () => ({})
      });
      const res = await MangaDex.search('q');
      expect(res).toEqual([]);
    });

    it('throws on non-ok response', async () => {
      CorsProxy.get.mockResolvedValue({ ok: false, status: 404 });
      await expect(MangaDex.search('q')).rejects.toThrow('MangaDex: not found');
    });
  });

  describe('getChapters', () => {
    it('fetches pages, dedups preferring en, maps fields', async () => {
      // First call returns data + total, second would be empty but let's keep simple: return all in one page
      CorsProxy.get.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          total: 2,
          data: [
            {
              attributes: {
                chapter: '1',
                title: 'Ch1',
                volume: '1',
                translatedLanguage: 'ja',
                publishAt: '2020-01-01T00:00:00.000Z'
              }
            },
            {
              attributes: {
                chapter: '1',
                title: 'Ch1 EN',
                volume: '1',
                translatedLanguage: 'en',
                readableAt: '2020-01-02T00:00:00.000Z'
              }
            },
            {
              attributes: {
                chapter: '2',
                title: null,
                volume: null,
                translatedLanguage: 'en'
              }
            }
          ]
        })
      });

      const res = await MangaDex.getChapters('id123');
      // dedup: chapter '1' should prefer en version
      const ch1 = res.find(r => r.number === '1');
      expect(ch1.title).toBe('Ch1 EN');
      expect(ch1.volume).toBe('1');
      expect(ch1.lastUpdated).toBeTruthy(); // from readableAt/publishAt
      const ch2 = res.find(r => r.number === '2');
      expect(ch2.title).toBe(''); // null -> ''
      expect(ch2.volume).toBe(''); // null -> ''
    });

    it('skips invalid entries and handles empty/!ok/error paths', async () => {
      // !ok
      CorsProxy.get.mockResolvedValue({ ok: false, status: 500 });
      await expect(MangaDex.getChapters('x')).rejects.toThrow('MangaDex: request failed (500)');
    });

    it('returns empty when no valid chapters', async () => {
      CorsProxy.get.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          total: 0,
          data: [
            null,
            { attributes: null },
            { attributes: { chapter: null } },
            { attributes: { chapter: '' } }
          ]
        })
      });
      const res = await MangaDex.getChapters('x');
      expect(res).toEqual([]);
    });
  });
});
