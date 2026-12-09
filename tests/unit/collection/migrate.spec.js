import { parseGitHubImageUrl, planMigration, referencedRepoPaths, gatewayUrl, objectPathFromGatewayUrl } from '@/collection/migrate';

const GW = 'https://facaccimo-backend-236455003296.us-east1.run.app';
const sources = [{ owner: 'manga-bckp', repo: 'manga' }, { owner: 'aoba-seragakii', repo: 'manga' }];

describe('parseGitHubImageUrl', () => {
  it('parses the URL forms used by the existing JSON', () => {
    expect(parseGitHubImageUrl('https://raw.githubusercontent.com/manga-bckp/manga/main/Java%20Bonds/Bond1/03.jpg'))
      .toEqual({ owner: 'manga-bckp', repo: 'manga', branch: 'main', path: 'Java Bonds/Bond1/03.jpg' });
    expect(parseGitHubImageUrl('https://github.com/aoba-seragakii/manga/blob/main/Transfusions/Book%201%20-%20Chapter%2011-5/11.5_00.png?raw=true'))
      .toEqual({ owner: 'aoba-seragakii', repo: 'manga', branch: 'main', path: 'Transfusions/Book 1 - Chapter 11-5/11.5_00.png' });
    expect(parseGitHubImageUrl('https://raw.githubusercontent.com/o/r/refs/heads/main/a/b.png').path).toBe('a/b.png');
    expect(parseGitHubImageUrl('https://github.com/o/r/raw/main/a/b.png').path).toBe('a/b.png');
  });

  it('ignores non-GitHub and non-raw URLs', () => {
    expect(parseGitHubImageUrl('https://drive.usercontent.google.com/download?id=abc')).toBe(null);
    expect(parseGitHubImageUrl('https://github.com/o/r/blob/main/a.png')).toBe(null);
    expect(parseGitHubImageUrl('http://raw.githubusercontent.com/o/r/main/a.png')).toBe(null);
    expect(parseGitHubImageUrl('not a url')).toBe(null);
  });
});

describe('gateway URLs', () => {
  it('round-trips Unicode and punctuation', () => {
    const p = 'manga/NU：カーニバル　comic edition 1/SE;ki #1?.jpg';
    const url = gatewayUrl(GW, p);
    expect(url).not.toMatch(/[ #?;]/);
    expect(objectPathFromGatewayUrl(GW, url)).toBe(p);
  });
});

describe('planMigration', () => {
  const series = {
    title: 'Java Bonds',
    description: 'keep me',
    custom_field: { x: 1 },
    cover: 'https://raw.githubusercontent.com/manga-bckp/manga/main/Java%20Bonds/cover.jpg',
    chapters: {
      1: {
        title: 'Bond 1',
        volume: '',
        last_updated: '1738094143',
        groups: {
          '': [
            'https://drive.usercontent.google.com/download?id=11AT0N9qYW2pfvdQsWxS5QXoJ_a6RGh5I',
            'https://raw.githubusercontent.com/manga-bckp/manga/main/Java%20Bonds/Bond1/04.jpg',
            'https://raw.githubusercontent.com/manga-bckp/manga/main/Java%20Bonds/Bond1/03.jpg',
            'https://raw.githubusercontent.com/manga-bckp/manga/main/Java%20Bonds/Bond1/99.jpg',
            'https://raw.githubusercontent.com/someone/else/main/x.jpg',
          ],
        },
      },
      2: { title: 'Bond 2', groups: { GroupA: ['https://github.com/aoba-seragakii/manga/blob/main/Java%20Bonds/Bond2/01.jpg?raw=true'] } },
    },
  };
  const uploaded = new Set(['manga/Java Bonds/cover.jpg', 'manga/Java Bonds/Bond1/03.jpg', 'manga/Java Bonds/Bond1/04.jpg', 'manga/Java Bonds/Bond2/01.jpg']);
  const opts = { sources, storagePrefix: 'manga/', gatewayBase: GW, exists: (p) => uploaded.has(p) };

  it('replaces only verified repository images and preserves everything else', () => {
    const { json, stats, missing, changes } = planMigration(series, opts);
    const pages = json.chapters[1].groups[''];
    expect(pages[0]).toBe(series.chapters[1].groups[''][0]);
    expect(pages[1]).toBe(`${GW}/img/manga/Java%20Bonds/Bond1/04.jpg`);
    expect(pages[2]).toBe(`${GW}/img/manga/Java%20Bonds/Bond1/03.jpg`);
    expect(pages[3]).toBe(series.chapters[1].groups[''][3]);
    expect(pages[4]).toBe(series.chapters[1].groups[''][4]);
    expect(json.cover).toBe(`${GW}/img/manga/Java%20Bonds/cover.jpg`);
    expect(json.chapters[2].groups.GroupA[0]).toBe(`${GW}/img/manga/Java%20Bonds/Bond2/01.jpg`);
    expect(json.custom_field).toEqual({ x: 1 });
    expect(json.chapters[1]).toMatchObject({ title: 'Bond 1', volume: '', last_updated: '1738094143' });
    expect(stats).toMatchObject({ pages: 6, replaced: 4, missing: 1, external: 2 });
    expect(missing[0]).toMatchObject({ chapter: '1', index: 3, objectPath: 'manga/Java Bonds/Bond1/99.jpg' });
    expect(changes).toHaveLength(4);
    expect(series.chapters[1].groups[''][1]).toContain('raw.githubusercontent.com');
  });

  it('is idempotent and supports selective migration', () => {
    const once = planMigration(series, opts).json;
    const twice = planMigration(once, opts);
    expect(twice.stats.replaced).toBe(0);
    expect(twice.stats.alreadyMigrated).toBe(4);
    const partial = planMigration(series, { ...opts, select: (key) => key === '2' });
    expect(partial.json.chapters[1].groups[''][1]).toContain('raw.githubusercontent.com');
    expect(partial.stats.replaced).toBe(2);
  });

  it('lists referenced repository paths for upload planning', () => {
    expect([...referencedRepoPaths(series, sources)].sort()).toEqual([
      'Java Bonds/Bond1/03.jpg', 'Java Bonds/Bond1/04.jpg', 'Java Bonds/Bond1/99.jpg', 'Java Bonds/Bond2/01.jpg', 'Java Bonds/cover.jpg',
    ]);
  });
});
