import PageProxy from '@/model/Proxy';

describe('PageProxy', () => {
  describe('getProxyByUrl', () => {
    it('returns null for non-string or unknown URLs', () => {
      expect(PageProxy.getProxyByUrl(null)).toBeNull();
      expect(PageProxy.getProxyByUrl(undefined)).toBeNull();
      expect(PageProxy.getProxyByUrl(123)).toBeNull();
      expect(PageProxy.getProxyByUrl({})).toBeNull();
      expect(PageProxy.getProxyByUrl('https://example.com/chapter/1')).toBeNull();
      expect(PageProxy.getProxyByUrl('')).toBeNull();
    });

    it('matches mangadex URLs', () => {
      const p = PageProxy.getProxyByUrl('https://mangadex.org/chapter/abc-123/');
      expect(p).not.toBeNull();
      expect(p.name).toBe('mangadex');
    });

    it('matches imgur URLs', () => {
      const p1 = PageProxy.getProxyByUrl('https://imgur.com/a/abc123/');
      expect(p1).not.toBeNull();
      expect(p1.name).toBe('imgur');
      const p2 = PageProxy.getProxyByUrl('https://imgur.com/gallery/xyz-9');
      expect(p2.name).toBe('imgur');
    });

    it('matches imgchest URLs', () => {
      const p = PageProxy.getProxyByUrl('https://imgchest.com/p/abc-123/');
      expect(p).not.toBeNull();
      expect(p.name).toBe('imgchest');
    });

    it('matches mangasee URLs', () => {
      const p = PageProxy.getProxyByUrl('https://mangasee123.com/read-online/some-title-page-1.html');
      expect(p).not.toBeNull();
      expect(p.name).toBe('mangasee');
    });

    it('matches mangakatana URLs', () => {
      const p = PageProxy.getProxyByUrl('https://mangakatana.com/manga/some.name/c12/');
      expect(p).not.toBeNull();
      expect(p.name).toBe('mangakatana');
    });

    it('matches dynasty URLs', () => {
      const p = PageProxy.getProxyByUrl('https://dynasty-scans.com/chapters/title_ch123');
      expect(p).not.toBeNull();
      expect(p.name).toBe('dynasty');
    });

    it('matches catbox URLs', () => {
      const p = PageProxy.getProxyByUrl('https://catbox.moe/c/AbCd1/');
      expect(p).not.toBeNull();
      expect(p.name).toBe('catbox');
    });
  });

  describe('getProxyUrl', () => {
    it('builds mangadex proxy url', () => {
      const p = PageProxy.getProxyByUrl('https://mangadex.org/chapter/abc-123/');
      expect(p.getProxyUrl('https://mangadex.org/chapter/abc-123/')).toBe('/proxy/api/mangadex/chapter/abc-123');
    });

    it('builds imgur proxy url', () => {
      const p = PageProxy.getProxyByUrl('https://imgur.com/a/abc123/');
      expect(p.getProxyUrl('https://imgur.com/a/abc123/')).toBe('/proxy/api/imgur/chapter/abc123');
    });

    it('builds imgchest proxy url', () => {
      const p = PageProxy.getProxyByUrl('https://imgchest.com/p/abc-123/');
      expect(p.getProxyUrl('https://imgchest.com/p/abc-123/')).toBe('/proxy/api/imgchest/chapter/abc-123');
    });

    it('builds mangasee proxy url', () => {
      const p = PageProxy.getProxyByUrl('https://mangasee123.com/read-online/some-title-page-1.html');
      expect(p.getProxyUrl('https://mangasee123.com/read-online/some-title-page-1.html')).toBe('/proxy/api/mangasee/chapter/some-title');
    });

    it('builds mangakatana proxy url with base64 constructor', () => {
      const url = 'https://mangakatana.com/manga/some.name/c12/';
      const p = PageProxy.getProxyByUrl(url);
      expect(p).not.toBeNull();
      const proxyUrl = p.getProxyUrl(url);
      // constructor: encodes String(exec[0]) with trailing slash removed, base64 of UTF-8 bytes
      const raw = url.replace(/\/+$/, '');
      const bytes = new TextEncoder().encode(raw);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const expectedB64 = btoa(binary);
      expect(proxyUrl).toBe('/proxy/api/mangakatana/chapter/' + expectedB64 + '/');
    });

    it('builds dynasty proxy url', () => {
      const url = 'https://dynasty-scans.com/chapters/title_ch123';
      const p = PageProxy.getProxyByUrl(url);
      expect(p).not.toBeNull();
      expect(p.getProxyUrl(url)).toBe('/proxy/api/dynasty/chapter/title_ch123');
    });

    it('builds catbox proxy url', () => {
      const p = PageProxy.getProxyByUrl('https://catbox.moe/c/AbCd1/');
      expect(p.getProxyUrl('https://catbox.moe/c/AbCd1/')).toBe('/proxy/api/catbox/chapter/AbCd1');
    });

    it('returns null for non-string url', () => {
      const p = PageProxy.PROXIES[0];
      expect(p.getProxyUrl(null)).toBeNull();
      expect(p.getProxyUrl(123)).toBeNull();
    });
  });
});
