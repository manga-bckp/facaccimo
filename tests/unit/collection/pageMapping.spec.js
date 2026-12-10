import { parseSelection, defaultMapping, segmentPages, chaptersFromMappings, validateMapping } from '@/collection/pageMapping';

describe('document page mappings', () => {
  it('parses ranges, single pages, open ranges and exclusions', () => {
    expect(parseSelection('1-3, 7', 10)).toEqual([1, 2, 3, 7]);
    expect(parseSelection('8-', 10)).toEqual([8, 9, 10]);
    expect(parseSelection('!2, !9-', 10)).toEqual([1, 3, 4, 5, 6, 7, 8]);
    expect(parseSelection('1-5, !3', 10)).toEqual([1, 2, 4, 5]);
    expect(() => parseSelection('4-2', 10)).toThrow();
    expect(() => parseSelection('11', 10)).toThrow();
    expect(() => parseSelection('x', 10)).toThrow();
  });

  it('splits one PDF into chapters, with exclusions and reordering, without touching the file', () => {
    const m = defaultMapping({ id: 'AbCdEfGhIjKlMnOp', pageCount: 8 });
    m.order = [2, 1, 3, 4, 5, 6, 7, 8];
    m.excluded = [5];
    m.splits = [4];
    m.segments = [{ number: 1, volume: '1', group: 'G' }, { number: 2, volume: '1', group: 'G' }];
    expect(segmentPages(m)).toEqual([[2, 1, 3, 4], [6, 7, 8]]);
    const ch = chaptersFromMappings([m]);
    expect(ch.map((c) => [c.number, c.pages.length])).toEqual([[1, 4], [2, 3]]);
    expect(ch[0].pages[0]).toBe('doc:AbCdEfGhIjKlMnOp/2');
  });

  it('combines pages from several documents and from image folders by chapter number', () => {
    const a = defaultMapping({ id: 'A'.repeat(16), pageCount: 2 }, { number: 5, group: 'G' });
    const b = defaultMapping({ id: 'B'.repeat(16), pageCount: 1 }, { number: 5, group: 'G' });
    const folder = { number: 5, volume: '', group: 'G', pages: ['S/Ch5/extra.jpg'], kind: 'chapter' };
    const [ch] = chaptersFromMappings([a, b], [folder]);
    expect(ch.pages).toEqual(['S/Ch5/extra.jpg', `doc:${'A'.repeat(16)}/1`, `doc:${'A'.repeat(16)}/2`, `doc:${'B'.repeat(16)}/1`]);
  });

  it('rejects inconsistent orders and missing chapter details', () => {
    const m = defaultMapping({ id: 'C'.repeat(16), pageCount: 3 });
    m.order = [1, 1, 2];
    expect(() => validateMapping(m)).toThrow(/exactly once/);
    m.order = [1, 2, 3];
    m.splits = [1];
    expect(() => validateMapping(m)).toThrow(/split/);
  });
});
