import { addPages, movePage, removePage, toList, toText } from '@/collection/pageList';

const base = ['a', 'b', 'c'];

describe('page list editing', () => {
  it('appends, inserts and replaces at a position', () => {
    expect(addPages(base, ['x', 'y'])).toEqual(['a', 'b', 'c', 'x', 'y']);
    expect(addPages(base, ['x'], 'insert', 1)).toEqual(['x', 'a', 'b', 'c']);
    expect(addPages(base, ['x'], 'insert', 99)).toEqual(['a', 'b', 'c', 'x']);
    expect(addPages(base, ['x'], 'replace', 2)).toEqual(['a', 'x', 'c']);
    expect(addPages(base, ['x', 'y', 'z'], 'replace', 3)).toEqual(['a', 'b', 'x', 'y', 'z']);
  });

  it('reorders and removes references without touching others', () => {
    expect(movePage(base, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(movePage(base, 0, -1)).toBe(base);
    expect(removePage(base, 1)).toEqual(['a', 'c']);
  });

  it('round-trips the textarea format and drops blank lines', () => {
    expect(toList(' a \n\nb\n')).toEqual(['a', 'b']);
    expect(toText(['a', 'b'])).toBe('a\nb');
  });
});
