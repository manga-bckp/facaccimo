import Series from '@/model/Series';
import Chapter from '@/model/Chapter';

describe('Series', () => {
  it('fromJson returns empty Series for bad input', () => {
    const s = Series.fromJson(null);
    expect(s.title).toBe('');
    expect(s.chapters).toEqual({});
  });

  it('fromJson reads fields and chapters', () => {
    const s = Series.fromJson({ title: 'T', artist: 'A', chapters: { '1': { title: 'c1' } } });
    expect(s.title).toBe('T');
    expect(s.artist).toBe('A');
    expect(s.chapters['1']).toBeInstanceOf(Chapter);
    expect(s.chapters['1'].title).toBe('c1');
  });

  it('constructor defaults chapters to {} for non-object', () => {
    const s = new Series('t', 'd', 'a', 'au', 'c', 'not-obj');
    expect(s.chapters).toEqual({});
  });
});
