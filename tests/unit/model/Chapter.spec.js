import Chapter from '@/model/Chapter';

describe('Chapter', () => {
  it('fromJson returns empty object for non-object input', () => {
    expect(Chapter.fromJson(null)).toEqual({});
    expect(Chapter.fromJson('str')).toEqual({});
  });

  it('fromJson parses chapters and defaults last_updated', () => {
    const result = Chapter.fromJson({ '1': { title: 'Ch1', volume: '1', groups: { '': [''] } } });
    expect(result['1']).toBeInstanceOf(Chapter);
    expect(result['1'].title).toBe('Ch1');
    expect(result['1'].volume).toBe('1');
  });

  it('getLastUpdated returns null for zero/invalid', () => {
    const c = new Chapter('t', '1', 'abc', {});
    expect(c.getLastUpdated()).toBeNull();
  });

  it('defaults last_updated to today midnight when omitted', () => {
    jest.useFakeTimers('modern');
    jest.setSystemTime(new Date('2024-06-15T12:34:56Z'));
    try {
      const c = new Chapter('t', '1');
      const today = new Date('2024-06-15T12:34:56Z');
      today.setHours(0, 0, 0, 0);
      expect(c.last_updated).toBe(Math.floor(+today / 1000) + '');
    } finally {
      jest.useRealTimers();
    }
  });

  it('defaults last_updated when empty/zero values are provided', () => {
    jest.useFakeTimers('modern');
    jest.setSystemTime(new Date('2024-06-15T12:34:56Z'));
    try {
      const today = new Date('2024-06-15T12:34:56Z');
      today.setHours(0, 0, 0, 0);
      const expected = Math.floor(+today / 1000) + '';
      expect(new Chapter('t', '1', '', {}).last_updated).toBe(expected);
      expect(new Chapter('t', '1', 0, {}).last_updated).toBe(expected);
      expect(new Chapter('t', '1', '0', {}).last_updated).toBe(expected);
      expect(new Chapter('t', '1', null, {}).last_updated).toBe(expected);
    } finally {
      jest.useRealTimers();
    }
  });

  it('setLastUpdated accepts Date and string, ignores null/invalid', () => {
    const c = new Chapter('t', '1', '1000', {});
    c.setLastUpdated(new Date('2020-01-02T00:00:00Z'));
    expect(c.last_updated).toBe(Math.floor(new Date('2020-01-02T00:00:00Z').getTime() / 1000) + '');

    c.setLastUpdated('2020-01-03T00:00:00Z');
    expect(c.last_updated).toBe(Math.floor(new Date('2020-01-03T00:00:00Z').getTime() / 1000) + '');

    const before = c.last_updated;
    c.setLastUpdated(null);
    expect(c.last_updated).toBe(before);
    c.setLastUpdated(undefined);
    expect(c.last_updated).toBe(before);
    c.setLastUpdated('not-a-date');
    expect(c.last_updated).toBe(before);
    c.setLastUpdated(new Date('invalid'));
    expect(c.last_updated).toBe(before);
  });
});
