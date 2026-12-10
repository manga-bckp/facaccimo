import { seriesFolder, placeUnderSeries, cleanPath, rememberFolder, compareStoredFolders, referencedPaths } from '@/collection/destination';
import { normalizePaths, detectCollection, selectionKind, selectionAmbiguous, looksLikeChapterFolder } from '@/collection/detect';
import { buildImportResults } from '@/collection/buildSeries';

const NPC = require('../fixtures/NPC-series.json');
const GW = 'https://gw.example';
const TENSEI = 'Tensei Mob wa BL-gee no Sekai de Hamerare Kouryakusaremashita!';
const pages = (folder, n) => Array.from({ length: n }, (_, i) => ({ path: `${folder}/${String(i + 1).padStart(3, '0')}.webp`, size: 1 }));
const detect = (entries, as) => detectCollection(normalizePaths(entries, { as }));
const json = (urls) => ({ title: 'English Title', chapters: { 1: { groups: { '': urls } } } });

describe('series storage folder', () => {
  it('prefers the folder saved in the JSON over the title', () => {
    const j = rememberFolder(json([`${GW}/img/manga/Other/1/001.jpg`]), 'Original Title/');
    j.title = 'Renamed';
    expect(seriesFolder(j, 'x.json')).toBe('Original Title/');
  });

  it('uses where the pages already are, then the fallback name, then the file name', () => {
    expect(seriesFolder(json([`${GW}/img/manga/English%20Title/1/001.jpg`]), 'x.json', 'Japanese Title')).toBe('English Title/');
    expect(seriesFolder({ chapters: {} }, 'x.json', 'Japanese Title')).toBe('Japanese Title/');
    expect(seriesFolder({ chapters: {} }, 'NPC-series.json')).toBe('NPC-series/');
  });

  it('never adopts a generic chapter folder such as manga/3/ as the series folder', () => {
    expect(referencedPaths(NPC)[0]).toBe('3/001.webp');
    expect(seriesFolder(NPC, 'NPC-series.json', TENSEI)).toBe(`${TENSEI}/`);
  });

  it('places a local folder under the established folder instead of nesting it', () => {
    expect(placeUnderSeries(['日本語タイトル/1/001.jpg', '日本語タイトル/2/001.jpg'], 'English Title/')).toEqual(['English Title/1/001.jpg', 'English Title/2/001.jpg']);
    expect(placeUnderSeries(['5/001.jpg'], 'English Title/', 'chapter')).toEqual(['English Title/5/001.jpg']);
  });

  it('rejects traversal and normalises slashes', () => {
    expect(cleanPath('/manga/A//B/')).toBe('A/B/');
    expect(cleanPath('A/../B')).toBe('');
  });
});

describe('import modes', () => {
  it('reads the reported manga folder as one manga stored under its own name', () => {
    const entries = [...pages(`${TENSEI}/1`, 3), ...pages(`${TENSEI}/2`, 3), ...pages(`${TENSEI}/3`, 3)];
    expect(selectionKind(entries)).toBe('series');
    const { series } = detect(entries);
    expect(series).toHaveLength(1);
    expect(series[0].storagePrefix).toBe(`${TENSEI}/`);
    expect(series[0].chapters.map((c) => c.pages[0])).toEqual([1, 2, 3].map((n) => `${TENSEI}/${n}/001.webp`));
  });

  it('handles one-shots, nested volumes and release groups inside a single manga', () => {
    const one = detect(pages('Oneshot Title', 4));
    expect(one.series[0].chapters).toEqual([expect.objectContaining({ kind: 'oneshot', number: 1 })]);
    const vols = detect([...pages('M/Vol 1/Chapter 1', 2), ...pages('M/Vol 1/Chapter 2', 2), ...pages('M/Vol 2/Chapter 3', 2)]);
    expect(vols.series.map((s) => s.name)).toEqual(['M']);
    expect(vols.series[0].chapters.map((c) => [c.number, c.volume])).toEqual([[1, '1'], [2, '1'], [3, '2']]);
    const groups = detect([...pages('M/1/GroupA', 2), ...pages('M/1/GroupB', 2)]);
    expect(groups.series[0].chapters.map((c) => c.group)).toEqual(['GroupA', 'GroupB']);
  });

  it('flags structures that could be read either way', () => {
    expect(selectionAmbiguous([...pages('X/1', 1), ...pages('X/Some Manga/1', 1)])).toBe(true);
    expect(selectionAmbiguous([...pages('X/1', 1), ...pages('X/2', 1)])).toBe(false);
    expect(selectionAmbiguous([...pages('X/Manga A/1', 1), ...pages('X/Manga B/1', 1)])).toBe(false);
    expect(looksLikeChapterFolder('Tensei Mob')).toBe(false);
  });

  it('keeps an established English folder when the local folder has the original title', () => {
    const existing = json([`${GW}/img/manga/English%20Title/1/001.webp`]);
    const folder = seriesFolder(existing, 'English.json', '原題');
    const placed = placeUnderSeries(['原題/2/001.webp', '原題/2/002.webp'], folder).map((path) => ({ path, size: 1 }));
    const p = detectCollection(placed);
    p.series[0].target = 'English.json';
    p.series[0].chapters.forEach((c) => { c.include = true; });
    const [r] = buildImportResults(p.series, {
      existing: () => JSON.parse(JSON.stringify(existing)), taken: new Set(['English.json']), policy: 'skip',
      gatewayBase: GW, storagePrefix: 'manga/', uploaded: () => true,
    });
    expect(r.json.chapters['2'].groups[''][0]).toBe(`${GW}/img/manga/English%20Title/2/001.webp`);
    expect(r.json.facaccimo.storageFolder).toBe('English Title/');
    expect(r.json.chapters['1']).toEqual(existing.chapters['1']);
  });

  it('does not overwrite a saved storage folder on later imports', () => {
    const existing = rememberFolder({ title: 'T', chapters: {} }, 'Saved/');
    const p = detectCollection(pages('Other/1', 1));
    p.series[0].target = 'T.json';
    p.series[0].chapters.forEach((c) => { c.include = true; });
    const [r] = buildImportResults(p.series, { existing: () => existing, taken: new Set(['T.json']), policy: 'skip', gatewayBase: GW, storagePrefix: 'manga/', uploaded: () => true });
    expect(r.json.facaccimo.storageFolder).toBe('Saved/');
  });
});

describe('comparing stored folders', () => {
  it('finds identical files across folder structures by checksum and size, not by name', () => {
    const list = [
      { folder: '1/', path: 'manga/1/001.webp', md5: 'a', size: 5 },
      { folder: '1/', path: 'manga/1/002.webp', md5: 'b', size: 5 },
      { folder: 'English/Japanese/', path: 'manga/English/Japanese/1/page-one.webp', md5: 'a', size: 5 },
      { folder: 'English/Japanese/', path: 'manga/English/Japanese/1/002.webp', md5: 'c', size: 5 },
      { folder: 'Other/', path: 'manga/Other/1/001.webp', md5: 'a', size: 6 },
    ];
    expect(compareStoredFolders(list)).toEqual({ identical: 1, pairs: [{ a: '1/', b: 'English/Japanese/', count: 1 }] });
  });
});
