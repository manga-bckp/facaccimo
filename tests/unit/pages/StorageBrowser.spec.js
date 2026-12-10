import { mount, flushPromises } from '@vue/test-utils';

jest.mock('@/cloud/api', () => ({
  backendUrl: 'https://gw.example',
  gatewayUrl: (p) => `https://gw.example/img/${p}`,
  documentPageUrl: () => '',
  documentPagePreview: jest.fn(),
  cloudApi: {
    list: jest.fn(async (prefix) => ({ folders: prefix === 'manga/' ? ['manga/Series/'] : [], files: prefix === 'manga/Series/' ? [{ path: 'manga/Series/a.jpg', size: 10, md5: 'x' }, { path: 'manga/Series/b.jpg', size: 10, md5: 'x' }] : [], nextPageToken: null })),
    sign: jest.fn(async () => ({ urls: {} })),
  },
}));
jest.mock('@/cloud/settings', () => ({ account: { settings: {} }, updateSettings: jest.fn() }));
jest.mock('@/cloud/thumbs', () => ({ ThumbLoader: class { key(f) { return f.path; } retain() {} want() { return null; } reset() {} destroy() {} } }));

const StorageBrowser = require('@/pages/StorageBrowser').default;
const series = [{ name: 'Series.json', data: { title: 'Renamed title', chapters: { 1: { groups: { '': ['https://gw.example/img/manga/Series/a.jpg'] } }, 2: { groups: { '': [''] } } } } }];
const file = (rel) => Object.assign(new Blob(['x']), { name: rel.split('/').pop(), rel });
const make = (props) => mount(StorageBrowser, {
  props: { series, startPrefix: 'manga/Series/', ...props },
  global: { config: { globalProperties: { $message: { info: jest.fn(), error: jest.fn(), warning: jest.fn(), success: jest.fn() }, $dialog: { info: jest.fn() }, $confirm: jest.fn(), $prompt: jest.fn() } } },
});

describe('StorageBrowser', () => {
  it('opened from a series defaults to upload-and-assign and uses the series storage folder', async () => {
    const w = make({ seriesName: 'Series.json' });
    await flushPromises();
    expect(w.vm.uploadMode).toBe('assign');
    expect(w.vm.seriesPrefix).toBe('manga/Series/');
    expect(w.vm.seriesInfo).toEqual({ total: 2, populated: 1, empty: ['2'] });
    w.vm.uploadFiles([file('日本語/1/001.jpg'), file('日本語/2/001.jpg')], true);
    expect(w.emitted('assign')[0][0]).toEqual(expect.objectContaining({ target: 'Series.json', as: 'series', policy: 'skip' }));
    expect(w.emitted('assign')[0][0].items.map((i) => i.path)).toEqual(['日本語/1/001.jpg', '日本語/2/001.jpg']);
    w.vm.uploadFiles([file('Chapter 5/001.jpg')], true);
    expect(w.emitted('assign')[1][0].as).toBe('chapter');
  });

  it('general storage defaults to upload files only', async () => {
    const w = make({});
    await flushPromises();
    expect(w.vm.uploadMode).toBe('files');
  });

  it('assigns stored folders and files without uploading, and flags identical files', async () => {
    const w = make({ seriesName: 'Series.json' });
    await flushPromises();
    expect(w.vm.duplicateFiles).toBe(2);
    expect(w.vm.flags(w.vm.files[0]).map((f) => f.c)).toEqual(['pub', 'dup']);
    w.vm.assign('Series.json', ['manga/Series/', 'manga/Series/b.jpg'], 'append');
    expect(w.emitted('assign')[0][0]).toEqual({ recover: { target: 'Series.json', folders: ['Series/'], files: [{ path: 'manga/Series/b.jpg', size: 10 }] }, policy: 'append' });
  });

  it('selects ranges with shift and offers series actions in the context menu', async () => {
    const w = make({ seriesName: 'Series.json' });
    await flushPromises();
    const [a, b] = w.vm.entries;
    w.vm.select(a, {});
    w.vm.select(b, { shiftKey: true });
    expect([...w.vm.selected]).toEqual([a.path, b.path]);
    w.vm.openMenu({ clientX: 1, clientY: 1 }, a);
    expect(w.vm.menuItems.map((m) => m.label)).toEqual(expect.arrayContaining(['Assign to Series.json', 'Append to existing chapter', 'Replace chapter pages', 'Find identical files', 'Cut', 'Copy', 'Delete']));
  });
});
