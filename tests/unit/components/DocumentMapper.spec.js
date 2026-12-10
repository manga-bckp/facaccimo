import { mount, flushPromises } from '@vue/test-utils';
import DocumentMapper from '@/components/DocumentMapper';
import { documentPagePreview } from '@/cloud/api';

jest.mock('@/cloud/api', () => ({ documentPagePreview: jest.fn() }));

const ID = 'AbCdEfGhIjKlMnOp';

describe('DocumentMapper', () => {
  let inFlight;
  let peak;
  beforeEach(() => {
    inFlight = 0;
    peak = 0;
    documentPagePreview.mockImplementation(() => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      return new Promise((r) => setTimeout(() => { inFlight--; r(new Blob(['x'])); }, 5));
    });
    let n = 0;
    URL.createObjectURL = jest.fn(() => `blob:t/${++n}`);
    URL.revokeObjectURL = jest.fn();
    delete global.IntersectionObserver; // without an observer every page is requested, still bounded
  });

  it('loads previews with bounded parallelism and releases them on close', async () => {
    const w = mount(DocumentMapper, { props: { doc: { id: ID, pageCount: 12 } } });
    await new Promise((r) => setTimeout(r, 80));
    await flushPromises();
    expect(documentPagePreview).toHaveBeenCalledTimes(12);
    expect(peak).toBeLessThanOrEqual(4);
    w.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(12);
  });

  it('selects, excludes, reorders and splits pages into chapters', async () => {
    const w = mount(DocumentMapper, { props: { doc: { id: ID, pageCount: 6 }, chapter: { number: 3 } } });
    await w.find('input').setValue('1-5, !2');
    await w.find('button').trigger('click'); // Apply
    const vm = w.vm;
    vm.move(0, 1); // pages 2,1,...
    vm.split(3); // new chapter after the third page in order
    await w.find('.btn-primary').trigger('click');
    const m = w.emitted('update:modelValue')[0][0];
    expect(m.order).toEqual([2, 1, 3, 4, 5, 6]);
    expect(m.excluded.sort()).toEqual([2, 6]);
    expect(m.segments.map((s) => s.number)).toEqual([3, 4]);
    expect(w.text()).not.toContain('outside');
  });

  it('rejects an invalid selection', async () => {
    const w = mount(DocumentMapper, { props: { doc: { id: ID, pageCount: 3 } } });
    await w.find('input').setValue('2-9');
    await w.find('button').trigger('click');
    expect(w.text()).toContain('outside 1–3');
  });
});
