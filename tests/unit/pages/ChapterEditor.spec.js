import { mount } from '@vue/test-utils';
import ChapterEditor from '@/pages/ChapterEditor';
import Chapter from '@/model/Chapter';

describe('ChapterEditor onProxyUrlChange', () => {
  const makeWrapper = (chapter = new Chapter('1', '', null, {})) => mount(ChapterEditor, {
    props: {
      chapter,
      chapterKey: '1'
    },
    global: {
      config: {
        globalProperties: {
          $message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() },
          $confirm: jest.fn().mockResolvedValue(true),
          $prompt: jest.fn().mockResolvedValue(null),
          $promptPair: jest.fn().mockResolvedValue(null)
        }
      }
    }
  });

  it('converts a supported page URL to a proxy URL', () => {
    const w = makeWrapper();
    w.vm.pages = 'https://mangadex.org/chapter/abc-123';
    w.vm.onProxyUrlChange();
    expect(w.vm.pages).toBe('/proxy/api/mangadex/chapter/abc-123');
  });

  it('leaves unsupported URLs unchanged', () => {
    const w = makeWrapper();
    w.vm.pages = 'https://example.com/page/1';
    w.vm.onProxyUrlChange();
    expect(w.vm.pages).toBe('https://example.com/page/1');
  });
});
