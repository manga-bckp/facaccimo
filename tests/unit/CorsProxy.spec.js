import CorsProxy from '@/CorsProxy';

describe('CorsProxy', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    try { window.localStorage.removeItem('corsProxyUrl'); } catch (e) { /* storage unavailable */ }
  });

  it('getProxyUrl defaults to localhost', () => {
    expect(CorsProxy.getProxyUrl()).toBe('http://localhost:3000');
  });

  it('getProxyUrl rejects disallowed localStorage override', () => {
    window.localStorage.setItem('corsProxyUrl', 'https://proxy.example.com/');
    expect(CorsProxy.getProxyUrl()).toBe('http://localhost:3000');
  });

  it('get rejects non-http url', async () => {
    await expect(CorsProxy.get('ftp://example.com')).rejects.toThrow();
  });

  it('get rejects disallowed host', async () => {
    await expect(CorsProxy.get('https://evil.example.com/x')).rejects.toThrow(/Host not allowed|Invalid URL/);
  });

  it('isAvailable resolves true when proxy responds', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
    await expect(CorsProxy.isAvailable()).resolves.toBe(true);
  });

  it('isAvailable resolves false when fetch fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network'));
    await expect(CorsProxy.isAvailable()).resolves.toBe(false);
  });

  it('getProxyUrl accepts allowed localhost override from mocked localStorage', () => {
    const originalStorage = window.localStorage;
    const mockStorage = {
      getItem: jest.fn().mockReturnValue('http://127.0.0.1:3000/'),
      setItem: jest.fn(),
      removeItem: jest.fn(),
    };
    Object.defineProperty(window, 'localStorage', { value: mockStorage, configurable: true, writable: true });
    try {
      expect(CorsProxy.getProxyUrl()).toBe('http://127.0.0.1:3000');
      expect(mockStorage.getItem).toHaveBeenCalledWith('corsProxyUrl');
    } finally {
      Object.defineProperty(window, 'localStorage', { value: originalStorage, configurable: true, writable: true });
    }
  });

  it('getProxyUrl falls back to default for disallowed origin in mocked localStorage', () => {
    const originalStorage = window.localStorage;
    const mockStorage = {
      getItem: jest.fn().mockReturnValue('https://evil.example.com'),
      setItem: jest.fn(),
      removeItem: jest.fn(),
    };
    Object.defineProperty(window, 'localStorage', { value: mockStorage, configurable: true, writable: true });
    try {
      expect(CorsProxy.getProxyUrl()).toBe('http://localhost:3000');
    } finally {
      Object.defineProperty(window, 'localStorage', { value: originalStorage, configurable: true, writable: true });
    }
  });
});
