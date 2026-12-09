import { mount } from '@vue/test-utils';
import SeriesManager from '@/pages/SeriesManager';

describe('SeriesManager', () => {
  const series = [
    { name: 'a.json', data: { title: 'Alpha', chapters: { '1': { volume: '1' } } } },
    { name: 'b.json', data: { title: 'Beta', chapters: {} } },
  ];

  it('filters by query', () => {
    const wrapper = mount(SeriesManager, { props: { series }, global: { config: { globalProperties: { $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() }, $confirm: jest.fn().mockResolvedValue(true), $prompt: jest.fn().mockResolvedValue('') } } } });
    wrapper.setData({ query: 'alpha' });
    expect(wrapper.vm.filteredSeries.length).toBe(1);
    expect(wrapper.vm.filteredSeries[0].name).toBe('a.json');
  });

  it('chapterCount and volumeCount', () => {
    const wrapper = mount(SeriesManager, { props: { series }, global: { config: { globalProperties: { $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() }, $confirm: jest.fn().mockResolvedValue(true), $prompt: jest.fn().mockResolvedValue('') } } } });
    expect(wrapper.vm.chapterCount(series[0])).toBe(1);
    expect(wrapper.vm.volumeCount(series[0])).toBe(1);
    expect(wrapper.vm.volumeCount(series[1])).toBe(0);
  });

  it('goToSeries appends .json and sanitizes', () => {
    const wrapper = mount(SeriesManager, { props: { series }, global: { config: { globalProperties: { $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() }, $confirm: jest.fn().mockResolvedValue(true), $prompt: jest.fn().mockResolvedValue('') } } } });
    wrapper.vm.goToSeries('My Series');
    // emits 'series' with sanitized name
    const ev = wrapper.emitted('series');
    expect(ev).toBeTruthy();
    expect(ev[0][0]).toBe('My-Series.json');
  });

  it('goToSeries rejects duplicate when isNew', () => {
    const wrapper = mount(SeriesManager, { props: { series }, global: { config: { globalProperties: { $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() }, $confirm: jest.fn().mockResolvedValue(true), $prompt: jest.fn().mockResolvedValue('') } } } });
    wrapper.vm.goToSeries('a', true);
    expect(wrapper.emitted('series')).toBeFalsy();
  });

  it('addNewSeries prompts and emits series (save flow)', async () => {
    const wrapper = mount(SeriesManager, {
      props: { series },
      global: {
        config: {
          globalProperties: {
            $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() },
            $confirm: jest.fn().mockResolvedValue(true),
            $prompt: jest.fn().mockResolvedValue('New One'),
          }
        }
      }
    });
    await wrapper.vm.addNewSeries();
    expect(wrapper.emitted('series')).toBeTruthy();
    expect(wrapper.emitted('series')[0][0]).toBe('New-One.json');
  });

  it('confirmDelete emits delete when confirmed (save flow)', async () => {
    const wrapper = mount(SeriesManager, {
      props: { series },
      global: {
        config: {
          globalProperties: {
            $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() },
            $confirm: jest.fn().mockResolvedValue(true),
            $prompt: jest.fn().mockResolvedValue(''),
          }
        }
      }
    });
    await wrapper.vm.confirmDelete('a.json');
    expect(wrapper.emitted('delete')).toBeTruthy();
    expect(wrapper.emitted('delete')[0][0]).toBe('a.json');
  });

  it('shows empty state when no series loaded (repo loading)', () => {
    const wrapper = mount(SeriesManager, {
      props: { series: [] },
      global: {
        config: {
          globalProperties: {
            $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() },
            $confirm: jest.fn().mockResolvedValue(true),
            $prompt: jest.fn().mockResolvedValue(''),
          }
        }
      }
    });
    expect(wrapper.text()).toContain('No files yet.');
  });

  it('shows no-match state when query filters all series (repo loading/filter state)', async () => {
    const wrapper = mount(SeriesManager, {
      props: { series },
      global: {
        config: {
          globalProperties: {
            $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() },
            $confirm: jest.fn().mockResolvedValue(true),
            $prompt: jest.fn().mockResolvedValue(''),
          }
        }
      }
    });
    await wrapper.setData({ query: 'zzz-no-match' });
    expect(wrapper.text()).toContain('No series match that search.');
  });

  it('goToSeries warns on empty name (error state)', () => {
    const msg = { warning: jest.fn(), error: jest.fn(), success: jest.fn() };
    const wrapper = mount(SeriesManager, {
      props: { series },
      global: { config: { globalProperties: { $message: msg, $confirm: jest.fn().mockResolvedValue(true), $prompt: jest.fn().mockResolvedValue('') } } }
    });
    wrapper.vm.goToSeries('   ');
    expect(msg.warning).toHaveBeenCalledWith('File name cannot be empty');
    expect(wrapper.emitted('series')).toBeFalsy();
  });

  it('goToSeries warns on duplicate name when isNew (error state)', () => {
    const msg = { warning: jest.fn(), error: jest.fn(), success: jest.fn() };
    const wrapper = mount(SeriesManager, {
      props: { series },
      global: { config: { globalProperties: { $message: msg, $confirm: jest.fn().mockResolvedValue(true), $prompt: jest.fn().mockResolvedValue('') } } }
    });
    wrapper.vm.goToSeries('a', true);
    expect(msg.warning).toHaveBeenCalledWith('A series with that name already exists.');
    expect(wrapper.emitted('series')).toBeFalsy();
  });
});
