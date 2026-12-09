import { detectCollection, normalizePaths, parseChapterName, naturalCompare, exclusionReason } from '@/collection/detect';

const files = (...paths) => paths.map((path) => ({ path, size: 100 }));

function chapters(result, name) {
  const s = result.series.find((x) => x.name === name);
  return s.chapters.map((c) => ({ n: c.number ?? c.suggestedNumber, v: c.volume, g: c.group, folder: c.folder, pages: c.pages.length, kind: c.kind }));
}

describe('parseChapterName', () => {
  it.each([
    ['1', 1, null, ''],
    ['01', 1, null, ''],
    ['00', 0, null, ''],
    ['1.5', 1.5, null, ''],
    ['39.5', 39.5, null, ''],
    ['Chapter 5', 5, null, ''],
    ['Chapter 11-5 Extra', 11.5, null, 'Extra'],
    ['Book 1 - Chapter 11-5', 11.5, '1', ''],
    ['Volume 2 Ch.10 - The End', 10, '2', 'The End'],
    ['Tape 1 - Stitches!!', 1, null, 'Stitches!!'],
    ['Bond1', 1, null, ''],
    ['chapter_001', 1, null, ''],
    ['Chapter 3.zip', 3, null, ''],
  ])('%s', (name, number, volume, title) => {
    const r = parseChapterName(name);
    expect(r.number).toBe(number);
    expect(r.volume).toBe(volume);
    expect(r.title).toBe(title);
  });

  it('recognizes volume containers and extras', () => {
    expect(parseChapterName('Volume 01').isVolume).toBe(true);
    expect(parseChapterName('Deleted Scenes').extra).toBe(true);
    expect(parseChapterName('Doki Doki Spring Fever').number).toBe(null);
  });
});

describe('naturalCompare', () => {
  it('sorts pages numerically without renaming', () => {
    expect(['10.jpg', '2.jpg', '1.jpg', '3.jpg'].sort(naturalCompare)).toEqual(['1.jpg', '2.jpg', '3.jpg', '10.jpg']);
    expect(['p10', 'p9', 'P1'].sort(naturalCompare)).toEqual(['P1', 'p9', 'p10']);
  });
});

describe('detectCollection', () => {
  it('detects number-only chapter folders and keeps original paths', () => {
    const name = 'Tensei Mob wa BL-gee no Sekai de Hamerare Kouryakusaremashita!';
    const r = detectCollection(files(`${name}/1/002.webp`, `${name}/1/001.webp`, `${name}/2/001.webp`, `${name}/10/001.webp`));
    expect(chapters(r, name).map((c) => c.n)).toEqual([1, 2, 10]);
    expect(r.series[0].chapters[0].pages).toEqual([`${name}/1/001.webp`, `${name}/1/002.webp`]);
    expect(r.series[0].storagePrefix).toBe(`${name}/`);
  });

  it('treats images directly in a series folder as a one-shot without a chapter folder', () => {
    const r = detectCollection(files('Sacred Heart Baptism/02.jpg', 'Sacred Heart Baptism/10.jpg', 'Sacred Heart Baptism/01.jpg'));
    const [ch] = r.series[0].chapters;
    expect(ch).toMatchObject({ number: 1, kind: 'oneshot', folder: '' });
    expect(ch.pages).toEqual(['Sacred Heart Baptism/01.jpg', 'Sacred Heart Baptism/02.jpg', 'Sacred Heart Baptism/10.jpg']);
  });

  it('supports chapter zero, decimals, leading zeros and duplicates as separate releases', () => {
    const r = detectCollection(files('M/0/1.png', 'M/1.5/1.jpg', 'M/01/1.jpg', 'M/1/1.jpg'));
    const list = chapters(r, 'M');
    expect(list.map((c) => c.n)).toEqual([0, 1, 1, 1.5]);
    const ones = list.filter((c) => c.n === 1);
    expect(ones.map((c) => c.g).sort()).toEqual(['01', '1']);
    expect(r.series[0].needsReview).toBe(true);
  });

  it('handles volume folders and per-group releases without merging them', () => {
    const r = detectCollection(files(
      'V/Volume 01/Chapter 001/001.webp', 'V/Volume 01/Chapter 002/001.webp',
      'G/Chapter 001/Group A/001.jpg', 'G/Chapter 001/Group B/001.jpg', 'G/Chapter 001/Group B/002.jpg',
    ));
    expect(chapters(r, 'V')).toEqual([
      expect.objectContaining({ n: 1, v: '1', folder: 'Volume 01/Chapter 001' }),
      expect.objectContaining({ n: 2, v: '1', folder: 'Volume 01/Chapter 002' }),
    ]);
    expect(chapters(r, 'G')).toEqual([
      expect.objectContaining({ n: 1, g: 'Group A', pages: 1 }),
      expect.objectContaining({ n: 1, g: 'Group B', pages: 2 }),
    ]);
  });

  it('numbers chapters continuously when they restart per book', () => {
    const r = detectCollection(files(
      'T/Book 1 - Chapter 01/a.png', 'T/Book 1 - Chapter 02/a.png', 'T/Book 1 - Chapter 11-5/a.png',
      'T/Book 2 - Chapter 01/a.png', 'T/Book 2 - Chapter 02/a.png',
    ));
    expect(chapters(r, 'T').map((c) => [c.n, c.v])).toEqual([[1, '1'], [2, '1'], [11.5, '1'], [12, '2'], [13, '2']]);
  });

  it('separates covers from pages and flags loose images for review', () => {
    const r = detectCollection(files('J/cover.jpg', 'J/cover2.jpg', 'J/Bond1/01.jpg', 'K/stray.jpg', 'K/1/01.jpg'));
    const j = r.series.find((s) => s.name === 'J');
    expect(j.cover).toBe('J/cover.jpg');
    expect(j.chapters).toHaveLength(1);
    const k = r.series.find((s) => s.name === 'K');
    expect(k.chapters.find((c) => c.kind === 'loose')).toMatchObject({ number: null, suggestedNumber: 2, needsReview: true });
  });

  it('keeps the first page of a chapter even when it looks like a cover', () => {
    const r = detectCollection(files('M/1/cover.jpg', 'M/1/01.jpg'));
    expect(r.series[0].chapters[0].pages).toEqual(['M/1/01.jpg', 'M/1/cover.jpg']);
    expect(r.series[0].cover).toBe(null);
  });

  it('detects per-chapter archives and Tachiyomi details.json', () => {
    const r = detectCollection(files('S/Chapter 1.zip', 'S/Chapter 10.cbz', 'T/details.json', 'T/1/01.jpg'));
    expect(r.series.find((s) => s.name === 'S').archives.map((a) => a.number)).toEqual([1, 10]);
    expect(r.series.find((s) => s.name === 'T').metadataFile).toBe('T/details.json');
  });

  it('excludes repository metadata, system and non-image files with reasons', () => {
    const r = detectCollection(files('.git/config', '.git/objects/ab/cdef', '.github/workflows/x.yml', '.gitattributes',
      'M/Thumbs.db', 'M/desktop.ini', 'M/.noxml', 'M/notes.txt', 'M/1/01.jpg', 'README.md'));
    expect(r.series).toHaveLength(1);
    const reasons = Object.fromEntries(r.excluded.map((e) => [e.path, e.reason]));
    expect(reasons['.git/config']).toBe('repository metadata');
    expect(reasons['M/Thumbs.db']).toBe('system file');
    expect(reasons['M/notes.txt']).toBe('not an image');
    expect(reasons['M/.noxml']).toBe('hidden file');
    expect(exclusionReason('M/1/page.part')).toBe('temporary file');
  });

  it('preserves Unicode, Japanese characters and punctuation in paths', () => {
    const name = 'NU：カーニバル　comic edition 1';
    const r = detectCollection(files(`${name}/01.jpg`, 'A Male Middle Schooler Wants to Be ♡’d like a Girl 2/1/01.jpg', 'SE;ki/1/01.jpg'));
    expect(r.series.map((s) => s.name)).toContain(name);
    expect(r.series.find((s) => s.name === name).chapters[0].pages).toEqual([`${name}/01.jpg`]);
    expect(r.series.find((s) => s.name === 'SE;ki').storagePrefix).toBe('SE;ki/');
  });

  it('strips the selected root folder to avoid manga/manga', () => {
    const entries = normalizePaths(files('manga/A/1/01.jpg', 'manga/B/01.jpg'));
    expect(entries.map((e) => e.path)).toEqual(['A/1/01.jpg', 'B/01.jpg']);
    expect(normalizePaths(files('A/1/01.jpg', 'B/01.jpg')).map((e) => e.path)).toEqual(['A/1/01.jpg', 'B/01.jpg']);
  });

  it('scans a collection the size of the real library quickly', () => {
    const entries = [];
    for (let s = 0; s < 36; s++) {
      for (let c = 0; c < 17; c++) {
        for (let p = 0; p < 36; p++) entries.push({ path: `Series ${s}/${c}/${String(p).padStart(3, '0')}.jpg`, size: 1500000 });
      }
    }
    while (entries.length < 22448) entries.push({ path: `Oneshot/${entries.length}.png`, size: 10 });
    const t = performance.now();
    const r = detectCollection(entries);
    const ms = performance.now() - t;
    expect(r.totals.images).toBe(22448);
    expect(r.totals.chapters).toBe(36 * 17 + 1);
    expect(ms).toBeLessThan(2000);
  });
});
