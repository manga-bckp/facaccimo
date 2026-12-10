import { mount, flushPromises } from '@vue/test-utils';

const mockApi = {
  contentDuplicates: jest.fn(async () => ({ groups: [{ sha256: 'a'.repeat(64), size: 100, md5: 'm', copies: [
    { path: 'manga/1/001.webp', generation: '1', links: 0 },
    { path: 'manga/Tensei/1/001.webp', generation: '2', links: 0 },
  ] }], next: 'a'.repeat(64) })),
  contentConsolidate: jest.fn(async (req) => ({ dryRun: req.dryRun, keep: req.keep, savedBytes: 100, consolidated: req.dryRun ? [] : req.remove, plan: req.remove.map((p) => ({ path: p, ok: true, links: 0, reasons: [] })) })),
  sign: jest.fn(async () => ({ urls: {} })),
};
jest.mock('@/cloud/api', () => ({ backendUrl: 'https://gw.example', cloudApi: mockApi }));
jest.mock('@/cloud/settings', () => ({ account: { settings: {} }, updateSettings: jest.fn(), drafts: { list: jest.fn(async () => []), get: jest.fn() } }));
jest.mock('@/cloud/operations', () => ({ listOperations: jest.fn(async () => []) }));

const DuplicatesPanel = require('@/components/DuplicatesPanel').default;
const series = [{ name: 'NPC-series.json', data: { chapters: { 3: { groups: { '': ['https://gw.example/img/manga/1/001.webp'] } } } } }];

describe('DuplicatesPanel', () => {
  it('keeps the published copy by default, runs a dry run first and consolidates only after confirmation', async () => {
    const $confirm = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const w = mount(DuplicatesPanel, { props: { series }, global: { config: { globalProperties: { $confirm, $message: { error: jest.fn() } } } } });
    await w.vm.loadGroups();
    await flushPromises();
    const g = w.vm.shown[0];
    expect(w.vm.keepOf(g)).toBe('manga/1/001.webp');
    expect(w.vm.uses('manga/1/001.webp').published).toEqual(['NPC-series.json ch 3']);
    expect(w.vm.savings).toBe(100);
    await w.vm.dryRun(g);
    expect(mockApi.contentConsolidate).toHaveBeenLastCalledWith({ sha256: g.sha256, keep: 'manga/1/001.webp', remove: ['manga/Tensei/1/001.webp'], dryRun: true });
    await w.vm.consolidate(g);
    expect(mockApi.contentConsolidate).toHaveBeenCalledTimes(1);
    await w.vm.consolidate(g);
    expect(mockApi.contentConsolidate).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: false, remove: ['manga/Tensei/1/001.webp'] }));
    expect(g.copies.map((c) => c.path)).toEqual(['manga/1/001.webp']);
  });

  it('can ignore a group and filter by scope', async () => {
    const w = mount(DuplicatesPanel, { props: { series }, global: { config: { globalProperties: { $confirm: jest.fn(), $message: { error: jest.fn() } } } } });
    await w.vm.loadGroups();
    w.vm.toggleIgnore(w.vm.shown[0]);
    expect(w.vm.shown).toEqual([]);
    w.vm.showIgnored = true;
    w.vm.scope = 'folder';
    w.vm.folderPick = 'Other/';
    expect(w.vm.shown).toEqual([]);
    w.vm.folderPick = 'Tensei/';
    expect(w.vm.shown).toHaveLength(1);
  });
});
