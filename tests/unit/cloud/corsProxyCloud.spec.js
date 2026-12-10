jest.mock('@/cloud/auth', () => ({ deploymentMode: 'cloud', idToken: jest.fn(async (refresh) => (refresh ? 'fresh-token' : 'id-token')) }));
jest.mock('@/cloud/api', () => ({ backendUrl: 'https://backend.example' }));

import CorsProxy from '@/CorsProxy';
import { idToken } from '@/cloud/auth';

describe('CorsProxy in cloud mode', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it('sends provider requests through the backend relay, never to localhost', async () => {
    global.fetch = jest.fn().mockResolvedValue({ status: 200, ok: true });
    await CorsProxy.get('https://api.mangabaka.org/v2/series/search?q=a b&limit=1', { 'User-Agent': 'x' });
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe('https://backend.example/api/relay?url=' + encodeURIComponent('https://api.mangabaka.org/v2/series/search?q=a b&limit=1'));
    expect(init.headers).toEqual({ Authorization: 'Bearer id-token' });
    expect(url).not.toContain('localhost');
  });

  it('retries once with a refreshed token on 401', async () => {
    global.fetch = jest.fn()
      .mockResolvedValueOnce({ status: 401, ok: false })
      .mockResolvedValueOnce({ status: 200, ok: true });
    const res = await CorsProxy.get('https://api.mangadex.org/manga?title=x');
    expect(res.status).toBe(200);
    expect(idToken).toHaveBeenLastCalledWith(true);
    expect(global.fetch.mock.calls[1][1].headers).toEqual({ Authorization: 'Bearer fresh-token' });
  });

  it('still refuses hosts outside the allowlist before any request', async () => {
    global.fetch = jest.fn();
    await expect(CorsProxy.get('https://evil.example.com/x')).rejects.toThrow('Host not allowed');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not report the local proxy as missing', async () => {
    global.fetch = jest.fn();
    await expect(CorsProxy.isAvailable()).resolves.toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
