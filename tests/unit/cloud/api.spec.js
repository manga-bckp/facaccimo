jest.mock('@/cloud/auth', () => ({ idToken: jest.fn() }));

describe('cloud api', () => {
  let api;
  let auth;

  beforeEach(() => {
    jest.resetModules();
    process.env.VUE_APP_BACKEND_URL = 'https://gw.example.run.app/';
    api = require('@/cloud/api');
    auth = require('@/cloud/auth');
    auth.idToken.mockImplementation(async (refresh) => (refresh ? 'fresh' : 'stale'));
  });

  afterEach(() => {
    delete process.env.VUE_APP_BACKEND_URL;
    delete global.fetch;
  });

  it('builds gateway URLs with encoded segments and no credentials', () => {
    expect(api.gatewayUrl('manga/My Manga/Chapter 1.5/001.jpg'))
      .toBe('https://gw.example.run.app/img/manga/My%20Manga/Chapter%201.5/001.jpg');
    expect(api.gatewayUrl('manga/a#b?c/1.png')).toBe('https://gw.example.run.app/img/manga/a%23b%3Fc/1.png');
  });

  it('retries once with a refreshed token after 401', async () => {
    global.fetch = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ uid: 'u' }) });
    await expect(api.cloudApi.me()).resolves.toEqual({ uid: 'u' });
    expect(global.fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer fresh');
  });

  it('surfaces backend errors with status', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'Account is not authorized' }) });
    await expect(api.cloudApi.me()).rejects.toMatchObject({ status: 403, message: 'Account is not authorized' });
  });

  it('passes query parameters and skips empty ones', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    await api.cloudApi.list('manga/One/', { pageToken: '' });
    const url = global.fetch.mock.calls[0][0];
    expect(url.searchParams.get('prefix')).toBe('manga/One/');
    expect(url.searchParams.has('pageToken')).toBe(false);
  });
});
