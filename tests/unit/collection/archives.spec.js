/**
 * @jest-environment node
 */
global.Blob = global.Blob || require('buffer').Blob;
global.btoa = global.btoa || ((s) => Buffer.from(s, 'binary').toString('base64'));
import { zipSync, strToU8 } from 'fflate';
import { readArchive, safeEntryName, ArchiveError } from '@/collection/archives';

const zip = (files, level = 6) => new Blob([zipSync(files, { level })]);

describe('safeEntryName', () => {
  it('flattens paths and rejects traversal, hidden and non-image names', () => {
    expect(safeEntryName('Chapter 1/01.jpg')).toBe('01.jpg');
    expect(safeEntryName('../../etc/02.png')).toBe('02.png');
    expect(safeEntryName('..\\..\\03.webp')).toBe('03.webp');
    expect(safeEntryName('__MACOSX/._01.jpg')).toBe(null);
    expect(safeEntryName('ComicInfo.xml')).toBe(null);
    expect(safeEntryName('.hidden.jpg')).toBe(null);
    expect(safeEntryName('evil\u0001.jpg')).toBe(null);
  });
});

describe('readArchive', () => {
  it('extracts images in natural order and skips other entries', async () => {
    const file = zip({
      '10.jpg': strToU8('ten'),
      '2.jpg': strToU8('two'),
      'sub/1.jpg': strToU8('one'),
      'ComicInfo.xml': strToU8('<x/>'),
    });
    const { images, skipped } = await readArchive(file);
    expect(images.map((i) => i.name)).toEqual(['1.jpg', '2.jpg', '10.jpg']);
    expect(await images[2].blob.text()).toBe('ten');
    expect(skipped).toContain('ComicInfo.xml');
  });

  it('stops on zip bombs and oversized archives', async () => {
    const bomb = zip({ 'a.jpg': new Uint8Array(5 * 1024 * 1024) }, 9);
    await expect(readArchive(bomb)).rejects.toBeInstanceOf(ArchiveError);
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${i}.jpg`, strToU8('x')]));
    await expect(readArchive(zip(many), { maxEntries: 10, maxEntryBytes: 1e6, maxTotalBytes: 1e6, maxRatio: 1e6 })).rejects.toThrow('More than 10 entries');
  });

  it('rejects corrupt archives', async () => {
    const good = zipSync({ '1.jpg': strToU8('hello hello hello hello') });
    const bad = good.slice();
    bad[40] ^= 0xff;
    bad[41] ^= 0xff;
    await expect(readArchive(new Blob([bad]))).rejects.toThrow();
  });
});
