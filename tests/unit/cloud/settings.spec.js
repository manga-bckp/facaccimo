jest.mock('@/cloud/api', () => ({ cloudRequest: jest.fn() }));

import { resolveMode } from '@/cloud/auth';

describe('resolveMode', () => {
  it('fails closed unless cloud is configured or local mode is explicit', () => {
    expect(resolveMode(true, undefined)).toBe('cloud');
    expect(resolveMode(false, '1')).toBe('local');
    expect(resolveMode(false, undefined)).toBe('misconfigured');
    expect(resolveMode(false, 'true')).toBe('misconfigured');
  });
});

describe('account settings', () => {
  let api;
  let settings;

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    api = require('@/cloud/api');
    settings = require('@/cloud/settings');
  });

  afterEach(() => jest.useRealTimers());

  it('debounces writes into one versioned save', async () => {
    api.cloudRequest.mockImplementation(async (path, opts = {}) => {
      if (opts.method === 'PUT') return { version: 2 };
      return { version: 1, settings: { theme: 'dark' } };
    });
    await settings.loadSettings();
    settings.updateSettings({ github: { repo: 'a/b' } });
    settings.updateSettings({ github: { username: 'kana' } });
    await settings.flushSettings();
    const puts = api.cloudRequest.mock.calls.filter((c) => c[1] && c[1].method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0][1].body).toEqual({ baseVersion: 1, settings: { theme: 'dark', github: { repo: 'a/b', username: 'kana' } } });
    expect(settings.account.version).toBe(2);
  });

  it('on conflict reloads and reapplies only the local change', async () => {
    let server = { version: 1, settings: { theme: 'dark' } };
    api.cloudRequest.mockImplementation(async (path, opts = {}) => {
      if (opts.method !== 'PUT') return server;
      if (opts.body.baseVersion !== server.version) throw Object.assign(new Error('conflict'), { status: 409 });
      server = { version: server.version + 1, settings: opts.body.settings };
      return { version: server.version };
    });
    await settings.loadSettings();
    server = { version: 2, settings: { theme: 'light', uploads: { concurrency: 6 } } };
    settings.updateSettings({ github: { repo: 'a/b' } });
    await settings.flushSettings();
    expect(server.settings).toEqual({ theme: 'light', uploads: { concurrency: 6 }, github: { repo: 'a/b' } });
  });

  it('draft ids are stable and safe for any series name', () => {
    const id = settings.draftIdFor('series', 'Tensei Mob wa BL-gee no Sekai/漫画?.json');
    expect(id).toMatch(/^series-[0-9a-f]+$/);
    expect(settings.draftIdFor('series', 'x')).toBe(settings.draftIdFor('series', 'x'));
  });
});
