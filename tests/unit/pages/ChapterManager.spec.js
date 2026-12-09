import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import ChapterManager from '@/pages/ChapterManager';
import Chapter from '@/model/Chapter';

describe('ChapterManager pure methods', () => {
  const makeWrapper = (chapters = {}) => mount(ChapterManager, {
    props: {
      series: { title: 'T', chapters },
      name: 'file.json'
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

  const makeChapter = (title) => new Chapter(title, '', null, {});

  describe('compareChapterNames', () => {
    it('sorts numerically descending by default', () => {
      const w = makeWrapper();
      expect(w.vm.compareChapterNames('2', '10')).toBeGreaterThan(0);
      expect(w.vm.compareChapterNames('10', '2')).toBeLessThan(0);
      expect(w.vm.compareChapterNames('1', '1')).toBe(0);
    });

    it('sorts numerically ascending when isAsc=true', () => {
      const w = makeWrapper();
      expect(w.vm.compareChapterNames('2', '10', true)).toBeLessThan(0);
    });

    it('orders numeric chapters before non-numeric ones', () => {
      const w = makeWrapper();
      expect(w.vm.compareChapterNames('1', 'abc')).toBeLessThan(0);
      expect(w.vm.compareChapterNames('abc', '1')).toBeGreaterThan(0);
    });

    it('falls back to locale compare for non-numeric names (descending default)', () => {
      const w = makeWrapper();
      expect(w.vm.compareChapterNames('b', 'a')).toBeLessThan(0);
      expect(w.vm.compareChapterNames('a', 'b', true)).toBeLessThan(0);
    });
  });

  describe('batchCreateChapters', () => {
    it('returns early when promptPair is cancelled', async () => {
      const w = makeWrapper({ '1': new Chapter('1', '', null, {}) });
      await w.vm.batchCreateChapters();
      expect(w.vm.$message.success).not.toHaveBeenCalled();
    });
  });

  describe('parseChapterTitles', () => {
    it('parses the documented example', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('Chapter 27: Mash Burnedead and High-Tier Speed Magic');
      expect(res.ignored).toBe(0);
      expect(Object.keys(res.titles)).toEqual(['27']);
      expect(res.titles['27']).toBe('Mash Burnedead and High-Tier Speed Magic');
    });

    it('accepts a leading bullet and case-insensitive "chapter"', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('- chapter 27.5: Half-Life\n* CHAPTER 3: Foo');
      expect(res.ignored).toBe(0);
      expect(Object.keys(res.titles).sort()).toEqual(['27.5', '3']);
      expect(res.titles['27.5']).toBe('Half-Life');
      expect(res.titles['3']).toBe('Foo');
    });

    it('keeps colons and apostrophes in the title', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('Chapter 5: It\'s a "Test": Part 2');
      expect(res.ignored).toBe(0);
      expect(res.titles['5']).toBe('It\'s a "Test": Part 2');
    });

    it('ignores blank lines silently', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('Chapter 1: A\n\n   \nChapter 2: B');
      expect(res.ignored).toBe(0);
      expect(Object.keys(res.titles)).toEqual(['1', '2']);
    });

    it('counts malformed non-blank lines', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('Chapter 1: A\nnonsense\nChapter 2\n   \nno colon here');
      expect(res.ignored).toBe(3);
      expect(Object.keys(res.titles)).toEqual(['1']);
    });

    it('counts lines with an empty title as ignored', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('Chapter 1: A\nChapter 2:   \nChapter 3:');
      expect(res.ignored).toBe(2);
      expect(Object.keys(res.titles)).toEqual(['1']);
    });

    it('last duplicate wins', () => {
      const w = makeWrapper();
      const res = w.vm.parseChapterTitles('Chapter 1: First\nChapter 1: Second');
      expect(Object.keys(res.titles)).toEqual(['1']);
      expect(res.titles['1']).toBe('Second');
    });
  });

  describe('title import', () => {
    it('renders the Import titles button in the Chapters toolbar', () => {
      const w = makeWrapper();
      expect(w.html()).toContain('Import titles');
    });

    it('opens the modal from the toolbar button and clears the content', async () => {
      const w = makeWrapper();
      const btn = Array.from(w.element.querySelectorAll('button'))
          .find(b => b.textContent.trim() === 'Import titles');
      expect(btn).toBeTruthy();
      btn.click();
      await nextTick();
      expect(w.vm.isImportingTitles).toBe(true);
      expect(w.vm.titleImportContent).toBe('');
      w.vm.titleImportContent = 'stale';
      w.vm.openTitleImport();
      expect(w.vm.titleImportContent).toBe('');
      expect(w.vm.isImportingTitles).toBe(true);
    });

    it('closes the modal via closeTitleImport', () => {
      const w = makeWrapper();
      w.vm.isImportingTitles = true;
      w.vm.closeTitleImport();
      expect(w.vm.isImportingTitles).toBe(false);
    });

    it('overwrites the title of existing chapters only', () => {
      const w = makeWrapper({ '27': makeChapter('Old'), '30': makeChapter('Keep') });
      const before = w.vm.series.chapters['27'];
      w.vm.titleImportContent = 'Chapter 27: New Title\nChapter 30: Keep';
      w.vm.applyChapterTitles();
      expect(w.vm.series.chapters['27'].title).toBe('New Title');
      expect(w.vm.series.chapters['30'].title).toBe('Keep');
      // Only the title changes; volume, dates and groups are untouched.
      expect(w.vm.series.chapters['27'].volume).toBe(before.volume);
      expect(w.vm.series.chapters['27'].last_updated).toBe(before.last_updated);
      expect(w.vm.series.chapters['27'].groups).toBe(before.groups);
      expect(w.emitted('dirty')).toBeTruthy();
      expect(w.vm.$message.success).toHaveBeenCalledWith(expect.stringContaining('1 updated'));
    });

    it('does not create missing chapters and reports them', () => {
      const w = makeWrapper({ '1': makeChapter('One') });
      w.vm.titleImportContent = 'Chapter 2: Missing\nChapter 1: One';
      w.vm.applyChapterTitles();
      expect(Object.prototype.hasOwnProperty.call(w.vm.series.chapters, '2')).toBe(false);
      expect(w.vm.series.chapters['1'].title).toBe('One');
      expect(w.emitted('dirty')).toBeFalsy();
      expect(w.vm.$message.warning).toHaveBeenCalledWith(expect.stringContaining('0 updated'));
      expect(w.vm.$message.warning).toHaveBeenCalledWith(expect.stringContaining('1 missing'));
    });

    it('does not emit dirty when the imported titles match the existing ones', () => {
      const w = makeWrapper({ '1': makeChapter('Same') });
      w.vm.titleImportContent = 'Chapter 1: Same';
      w.vm.applyChapterTitles();
      expect(w.emitted('dirty')).toBeFalsy();
      expect(w.vm.isImportingTitles).toBe(false);
    });

    it('reports ignored and missing counts without emitting dirty', () => {
      const w = makeWrapper({ '1': makeChapter('One') });
      w.vm.titleImportContent = 'Chapter 1: One\njunk line\nChapter 9: No Such';
      w.vm.applyChapterTitles();
      expect(w.vm.$message.warning).toHaveBeenCalledWith(expect.stringContaining('0 updated'));
      expect(w.vm.$message.warning).toHaveBeenCalledWith(expect.stringContaining('1 ignored'));
      expect(w.vm.$message.warning).toHaveBeenCalledWith(expect.stringContaining('1 missing'));
      expect(w.emitted('dirty')).toBeFalsy();
    });
  });
});
