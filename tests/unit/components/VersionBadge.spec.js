import { mount, flushPromises } from '@vue/test-utils';
import VersionBadge, { currentBuild } from '@/components/VersionBadge';

describe('VersionBadge', () => {
  const build = JSON.stringify({ version: '1.0.1', commit: 'abc1234', builtAt: '2026-12-10T10:00:00Z' });
  beforeEach(() => { process.env.VUE_APP_BUILD_INFO = build; });
  afterEach(() => { delete process.env.VUE_APP_BUILD_INFO; });
  const live = (commit) => jest.fn(async () => ({ ok: true, json: async () => ({ commit }) }));

  it('shows the running version and confirms it is the latest', async () => {
    const fetchImpl = live('abc1234');
    const w = mount(VersionBadge, { props: { fetchImpl } });
    await flushPromises();
    expect(w.text()).toContain('v1.0.1 · abc1234');
    expect(w.text()).toContain('latest');
    expect(fetchImpl.mock.calls[0][1]).toEqual({ cache: 'no-store' });
    w.unmount();
  });

  it('offers a reload when a newer build is live', async () => {
    const w = mount(VersionBadge, { props: { fetchImpl: live('def5678') } });
    await flushPromises();
    expect(w.text()).toContain('newer version def5678 is live');
    expect(w.find('button').text()).toBe('Reload');
    w.unmount();
  });

  it('reads a missing stamp as a development build', () => {
    expect(currentBuild('')).toEqual({ version: '?', commit: 'dev', builtAt: '' });
  });
});
