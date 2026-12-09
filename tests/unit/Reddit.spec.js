import Reddit from '@/Reddit';
import CorsProxy from '@/CorsProxy';

jest.mock('@/CorsProxy', () => ({
  __esModule: true,
  default: {
    get: jest.fn()
  }
}));

describe('Reddit', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('isRedditUrl', () => {
    it('accepts valid reddit comment urls', () => {
      expect(Reddit.isRedditUrl('https://www.reddit.com/r/sub/comments/abc123/slug/')).toBe(true);
      expect(Reddit.isRedditUrl('reddit.com/r/sub/comments/abc123/slug')).toBe(true);
    });
    it('rejects invalid urls', () => {
      expect(Reddit.isRedditUrl('https://example.com')).toBe(false);
      expect(Reddit.isRedditUrl('')).toBe(false);
    });
  });

  describe('getImgArray', () => {
    it('throws Invalid Reddit URL when any line invalid', () => {
      expect(() => Reddit.getImgArray('https://example.com')).toThrow('Invalid Reddit URL');
    });

    it('parses gallery images and decodes urls', async () => {
      const post = {
        gallery_data: { items: [{ media_id: 'm1' }] },
        media_metadata: {
          m1: { s: { u: 'https://i.redd.it/pic.jpg?123&amp;v=1' }, m: 'image/jpeg' }
        }
      };
      CorsProxy.get.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify([{ data: { children: [{ data: post }] } }])
      });
      const res = await Reddit.getImgArray('https://www.reddit.com/r/sub/comments/abc123/slug/');
      expect(res.attempted).toBe(1);
      expect(res.failures).toEqual([]);
      expect(res.urls[0]).toContain('https://i.redd.it/pic.jpg?123&v=1');
    });

    it('uses media_metadata image mime when no s.u', async () => {
      const post = {
        gallery_data: { items: [{ media_id: 'm2' }] },
        media_metadata: {
          m2: { m: 'image/png' }
        }
      };
      CorsProxy.get.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify([{ data: { children: [{ data: post }] } }])
      });
      const res = await Reddit.getImgArray('https://www.reddit.com/r/sub/comments/abc123/slug/');
      expect(res.urls).toEqual(['https://i.redd.it/m2.png']);
    });

    it('falls back to fallbackImage when no gallery images', async () => {
      const post = {
        url_overridden_by_dest: 'https://i.redd.it/fallback.jpg',
      };
      CorsProxy.get.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify([{ data: { children: [{ data: post }] } }])
      });
      const res = await Reddit.getImgArray('https://www.reddit.com/r/sub/comments/abc123/slug/');
      expect(res.urls).toEqual(['https://i.redd.it/fallback.jpg']);
    });

    it('reports failures when response not ok', async () => {
      CorsProxy.get.mockResolvedValue({ ok: false, status: 403 });
      const res = await Reddit.getImgArray('https://www.reddit.com/r/sub/comments/abc123/slug/');
      expect(res.attempted).toBe(1);
      expect(res.failures.length).toBe(1);
      expect(res.failures[0].message).toMatch(/HTTP 403/);
    });

    it('throws when json parse fails (surfaced as failure)', async () => {
      CorsProxy.get.mockResolvedValue({
        ok: true,
        text: async () => 'not json'
      });
      const res = await Reddit.getImgArray('https://www.reddit.com/r/sub/comments/abc123/slug/');
      expect(res.failures.length).toBe(1);
      expect(res.failures[0].message).toMatch(/non-JSON/);
    });
  });
});
