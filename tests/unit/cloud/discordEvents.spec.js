import { classifyChange, shouldNotify, discordPrefs } from '@/cloud/discordEvents';

describe('Discord event classification', () => {
  const base = { title: 'A', chapters: { 1: { title: 'x', groups: { G: ['a'] } } } };
  it('classifies publishes', () => {
    expect(classifyChange(null, base)).toEqual(['newSeries']);
    expect(classifyChange(base, null)).toEqual(['delete']);
    expect(classifyChange(base, { ...base, chapters: { ...base.chapters, 2: { groups: { G: ['b'] } } } })).toEqual(['newChapter']);
    expect(classifyChange(base, { ...base, chapters: { 1: { title: 'y', groups: { G: ['a'] } } } })).toEqual(['chapterUpdate']);
    expect(classifyChange(base, { ...base, title: 'B' })).toEqual(['metadata']);
    expect(classifyChange(base, base)).toEqual([]);
  });
  it('honours global and per-event preferences', () => {
    const prefs = discordPrefs({ discord: { events: { metadata: false } } });
    expect(shouldNotify(['metadata'], prefs)).toBeNull();
    expect(shouldNotify(['newChapter', 'metadata'], prefs)).toBe('newChapter');
    expect(shouldNotify(['newChapter'], discordPrefs({ discord: { enabled: false } }))).toBeNull();
    expect(shouldNotify([], prefs)).toBeNull();
    expect(shouldNotify(['newChapter'], discordPrefs({ discord: { events: { bulk: false } } }), { bulk: true })).toBeNull();
    expect(shouldNotify(['newChapter'], prefs, { bulk: true })).toBe('newChapter');
  });
  it('detects removed chapters', () => {
    expect(classifyChange(base, { ...base, chapters: {} })).toEqual(['chapterDelete']);
  });
});
