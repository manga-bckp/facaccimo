import Imgur from '@/Imgur';
import CorsProxy from '@/CorsProxy';

jest.mock('@/CorsProxy', () => ({
  __esModule: true,
  default: {
    get: jest.fn()
  }
}));

describe('Imgur', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('isImgurUrl', () => {
    it('returns true for valid album/gallery urls', () => {
      expect(Imgur.isImgurUrl('https://imgur.com/a/PNBfVYP')).toBe(true);
      expect(Imgur.isImgurUrl('https://imgur.com/gallery/abc123/')).toBe(true);
    });
    it('returns false for invalid urls', () => {
      expect(Imgur.isImgurUrl('https://example.com/a/PNBfVYP')).toBe(false);
      expect(Imgur.isImgurUrl('')).toBe(false);
    });
  });

  describe('getAlbumId', () => {
    it('extracts id from simple url', () => {
      expect(Imgur.getAlbumId('https://imgur.com/a/PNBfVYP')).toBe('PNBfVYP');
    });
    it('extracts id from slugged url (last segment)', () => {
      expect(Imgur.getAlbumId('https://imgur.com/a/some-title-PNBfVYP')).toBe('PNBfVYP');
    });
    it('returns null for invalid url', () => {
      expect(Imgur.getAlbumId('https://imgur.com/notanalbum/PNBfVYP')).toBeNull();
    });
  });

  describe('getImgArray', () => {
    it('returns media urls from album response', async () => {
      CorsProxy.get.mockResolvedValue({
        ok: true,
        json: async () => ({
          media: [
            { url: 'https://i.imgur.com/1.jpg' },
            { url: 'https://i.imgur.com/2.jpg' }
          ]
        })
      });
      const res = await Imgur.getImgArray('https://imgur.com/a/PNBfVYP');
      expect(res).toEqual(['https://i.imgur.com/1.jpg', 'https://i.imgur.com/2.jpg']);
      expect(CorsProxy.get).toHaveBeenCalledTimes(1);
    });

    it('throws when response not ok', async () => {
      CorsProxy.get.mockResolvedValue({ ok: false, status: 404 });
      await expect(Imgur.getImgArray('https://imgur.com/a/PNBfVYP')).rejects.toThrow('Failed to fetch imgur album: 404');
    });

    it('throws when album has no media', async () => {
      CorsProxy.get.mockResolvedValue({
        ok: true,
        json: async () => ({ media: [] })
      });
      await expect(Imgur.getImgArray('https://imgur.com/a/PNBfVYP')).rejects.toThrow('Imgur album contains no images');
    });
  });
});
