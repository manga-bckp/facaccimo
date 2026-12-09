import { buildSeriesJson } from '@/collection/buildSeries';
import { detectCollection } from '@/collection/detect';
import { documentPageUrl, documentIdFromUrl, parseDocumentRef } from '@/collection/migrate';

const ID = 'AbCdEfGhIjKlMnOp';

describe('native documents in collections', () => {
  it('detects archives and PDFs of every supported format next to image chapters', () => {
    const files = [
      'Manga Title/1/001.jpg', 'Manga Title/1/002.jpg',
      'Manga Title/2.cbz', 'Manga Title/3.pdf', 'Manga Title/4.zip', 'Manga Title/5.7z', 'Manga Title/6.cbr', 'Manga Title/7.rar', 'Manga Title/8.cb7',
      'One Shot/One Shot.pdf',
      'Vols/Volume 1.cbz', 'Vols/Volume 2.cbz',
    ].map((path) => ({ path, size: 10 }));
    const d = detectCollection(files);
    const m = d.series.find((s) => s.name === 'Manga Title');
    expect(m.chapters.map((c) => c.number)).toEqual([1]);
    expect(m.archives.map((a) => [a.path.split('/')[1], a.number])).toEqual([['2.cbz', 2], ['3.pdf', 3], ['4.zip', 4], ['5.7z', 5], ['6.cbr', 6], ['7.rar', 7], ['8.cb7', 8]]);
    expect(d.series.find((s) => s.name === 'One Shot').archives).toHaveLength(1);
    expect(d.series.find((s) => s.name === 'Vols').archives.map((a) => String(a.volume))).toEqual(['1', '2']);
  });

  it('publishes document pages as ordinary page URLs in standard Cubari JSON, mixed with images', () => {
    const plan = {
      name: 'Manga Title', title: 'Manga Title', cover: null,
      chapters: [
        { number: 1, volume: '', title: '', group: '', pages: ['Manga Title/1/001.jpg', `doc:${ID}/1`, `doc:${ID}/2`] },
        { number: 2, volume: '', title: '', group: '', pages: [`doc:${ID}/3`, `doc:${ID}/4`] },
      ],
    };
    const ok = new Set(['manga/Manga Title/1/001.jpg', `doc:${ID}/1`, `doc:${ID}/2`, `doc:${ID}/3`]);
    const existing = { title: 'Manga Title', extra: { keep: 1 }, chapters: { 0: { title: 'Prologue', groups: { X: ['https://i.imgur.com/a.jpg'] } } } };
    const { json, report } = buildSeriesJson(plan, { existing, uploaded: (p) => ok.has(p), gatewayBase: 'https://gw.example/', now: () => 0 });
    expect(json.chapters['1'].groups[''][0]).toBe('https://gw.example/img/manga/Manga%20Title/1/001.jpg');
    expect(json.chapters['1'].groups[''].slice(1)).toEqual([`https://gw.example/doc/${ID}/1`, `https://gw.example/doc/${ID}/2`]);
    // A chapter whose document pages are not all verified is not published.
    expect(json.chapters['2']).toBeUndefined();
    expect(report.incomplete).toContain('2');
    expect(json.chapters['0'].groups.X).toEqual(['https://i.imgur.com/a.jpg']);
    expect(json.extra).toEqual({ keep: 1 });
  });

  it('round-trips document references and rejects malformed ones', () => {
    expect(documentPageUrl('https://gw/', ID, 7)).toBe(`https://gw/doc/${ID}/7`);
    expect(documentIdFromUrl('https://gw', `https://gw/doc/${ID}/7`)).toEqual({ id: ID, page: 7 });
    expect(documentIdFromUrl('https://gw', 'https://evil/doc/x/1')).toBeNull();
    expect(parseDocumentRef(`doc:${ID}/3`)).toEqual({ id: ID, page: 3 });
    expect(parseDocumentRef('doc:../x/1')).toBeNull();
  });
});
