import { buildSeriesJson, parseDetails, seriesFileName, matchExistingSeries } from '@/collection/buildSeries';
import { detectCollection } from '@/collection/detect';

const GW = 'https://gw.example';
const files = (...p) => p.map((path) => ({ path, size: 1 }));
const all = () => true;

describe('buildSeriesJson', () => {
  it('creates Cubari JSON for a one-shot without a chapter folder', () => {
    const plan = detectCollection(files('Sacred Heart Baptism/01.jpg', 'Sacred Heart Baptism/02.jpg')).series[0];
    const { json, report } = buildSeriesJson(plan, { uploaded: all, gatewayBase: GW, now: () => 1700000000000 });
    expect(json.title).toBe('Sacred Heart Baptism');
    expect(json.chapters['1']).toEqual({
      title: '',
      volume: '',
      last_updated: '1700000000',
      groups: { '': [`${GW}/img/manga/Sacred%20Heart%20Baptism/01.jpg`, `${GW}/img/manga/Sacred%20Heart%20Baptism/02.jpg`] },
    });
    expect(report.added).toEqual(['1']);
  });

  it('never publishes chapters with missing uploads', () => {
    const plan = detectCollection(files('M/1/01.jpg', 'M/1/02.jpg', 'M/2/01.jpg')).series[0];
    const { json, report } = buildSeriesJson(plan, { uploaded: (p) => p !== 'manga/M/1/02.jpg', gatewayBase: GW });
    expect(Object.keys(json.chapters)).toEqual(['2']);
    expect(report.incomplete).toEqual(['1']);
  });

  it('respects conflict policies without touching unrelated data', () => {
    const plan = detectCollection(files('M/1/01.jpg')).series[0];
    const existing = { title: 'Edited Title', custom: 1, cover: 'https://x/c.jpg', chapters: { 1: { title: 'Manual', volume: '2', last_updated: '5', groups: { '': ['https://old/1.jpg'] } } } };
    const run = (policy) => buildSeriesJson(plan, { existing, policy, uploaded: all, gatewayBase: GW });

    expect(run('skip').json.chapters[1].groups['']).toEqual(['https://old/1.jpg']);
    expect(run('replace').json.chapters[1].groups['']).toEqual([`${GW}/img/manga/M/1/01.jpg`]);
    expect(run('append').json.chapters[1].groups['']).toEqual(['https://old/1.jpg', `${GW}/img/manga/M/1/01.jpg`]);
    const grouped = run('group').json.chapters[1].groups;
    expect(Object.keys(grouped)).toEqual(['', 'Cloud']);
    for (const p of ['skip', 'replace', 'append', 'group']) {
      const { json } = run(p);
      expect(json).toMatchObject({ title: 'Edited Title', custom: 1, cover: 'https://x/c.jpg' });
      expect(json.chapters[1]).toMatchObject({ title: 'Manual', volume: '2', last_updated: '5' });
    }
    expect(existing.chapters[1].groups['']).toEqual(['https://old/1.jpg']);
  });

  it('keeps separate releases of the same chapter as separate groups', () => {
    const plan = detectCollection(files('G/Chapter 001/Group A/001.jpg', 'G/Chapter 001/Group B/001.jpg')).series[0];
    const { json } = buildSeriesJson(plan, { uploaded: all, gatewayBase: GW });
    expect(Object.keys(json.chapters['1'].groups)).toEqual(['Group A', 'Group B']);
  });

  it('imports Tachiyomi details.json without overwriting existing fields', () => {
    const details = parseDetails(JSON.stringify({ title: 'Tusk AU Omegaverse', author: 'BloodingHeart', artist: 'BloodingHeart', description: 'd', genre: ['BL'], status: 1 }));
    expect(details.extra).toEqual({ genres: ['BL'], status: 'ongoing' });
    const plan = detectCollection(files('Tusk/details.json', 'Tusk/cover.jpg', 'Tusk/1/01.jpg')).series[0];
    const { json } = buildSeriesJson(plan, { existing: { title: 'Tusk', author: '', chapters: {} }, details, uploaded: all, gatewayBase: GW });
    expect(json).toMatchObject({ title: 'Tusk', author: 'BloodingHeart', cover: `${GW}/img/manga/Tusk/cover.jpg`, facaccimo: { status: 'ongoing' } });
    expect(parseDetails('not json')).toBe(null);
  });
});

describe('seriesFileName', () => {
  it('avoids overwriting existing files and strips path characters', () => {
    expect(seriesFileName('Java Bonds', new Set())).toBe('Java Bonds.json');
    expect(seriesFileName('Java Bonds', new Set(['Java Bonds.json']))).toBe('Java Bonds (2).json');
    expect(seriesFileName('a/b:c', new Set())).toBe('a b c.json');
  });
});

describe('matchExistingSeries', () => {
  const existing = [{ name: 'Java Bonds.json', title: 'Java Bonds' }, { name: 'Seki.json', title: 'SE;ki' }];
  const refs = new Map([['Java Bonds.json', new Set(['Java Bonds/Bond1/03.jpg'])]]);
  it('matches by referenced image paths, then by title', () => {
    expect(matchExistingSeries({ storagePrefix: 'Java Bonds/', name: 'Java Bonds', title: 'x' }, existing, refs).match.name).toBe('Java Bonds.json');
    expect(matchExistingSeries({ storagePrefix: 'SE;ki/', name: 'SE;ki', title: 'SE;ki' }, existing, refs)).toMatchObject({ match: { name: 'Seki.json' }, how: 'title' });
    expect(matchExistingSeries({ storagePrefix: 'New/', name: 'New', title: 'New' }, existing, refs).match).toBe(null);
  });
});
