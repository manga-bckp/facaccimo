/**
 * @jest-environment node
 */
global.Blob = global.Blob || require('buffer').Blob;
global.btoa = global.btoa || ((s) => Buffer.from(s, 'binary').toString('base64'));
import { createHash } from 'crypto';
import { normalizePaths, detectCollection, detectStoredSeries, selectionKind, looksLikeChapterFolder } from '@/collection/detect';
import { buildImportResults, buildSeriesJson, isPopulated, verifyRows } from '@/collection/buildSeries';
import { UploadQueue, STATUS } from '@/cloud/uploader';

// The published file from the real report: chapters 1 and 2 are [""] placeholders,
// chapter 3 has 136 pages stored at manga/3/ (no series folder).
const NPC = require('../fixtures/NPC-series.json');
const GW = 'https://facaccimo-backend-236455003296.us-east1.run.app';
const PREFIX = 'manga/';
const pages = (folder, n) => Array.from({ length: n }, (_, i) => `${folder}/${String(i + 1).padStart(3, '0')}.webp`);
const files = (paths) => paths.map((path) => ({ path, size: 10 }));
const opts = (uploaded, extra = {}) => ({
  existing: () => null, taken: new Set(), policy: 'skip', gatewayBase: GW, storagePrefix: PREFIX,
  uploaded: (p) => uploaded.has(p), now: () => 1796785200000, ...extra,
});
const plan = (paths, sel) => {
  const result = detectCollection(normalizePaths(files(paths), sel));
  result.series.forEach((s) => { s.target = ''; s.chapters.forEach((c) => { c.include = true; }); });
  return result;
};
const allStored = (p) => new Set(p.series.flatMap((s) => s.chapters.flatMap((c) => c.pages.map((x) => PREFIX + x))));
const groupOf = (json, n) => json.chapters[n].groups[Object.keys(json.chapters[n].groups)[0]];

describe('folder import: selection', () => {
  const npc = [...pages('NPC/1', 40), ...pages('NPC/2', 38), ...pages('NPC/3', 136)];

  it('keeps a selected series folder as the series, so chapters do not become series', () => {
    expect(selectionKind(files(npc))).toBe('series');
    const p = plan(npc);
    expect(p.series.map((s) => s.name)).toEqual(['NPC']);
    expect(p.series[0].chapters.map((c) => [c.number, c.pages.length, c.pages[0]])).toEqual([[1, 40, 'NPC/1/001.webp'], [2, 38, 'NPC/2/001.webp'], [3, 136, 'NPC/3/001.webp']]);
  });

  it('imports a three-chapter manga in one operation with every page published', () => {
    const p = plan(npc);
    const [r] = buildImportResults(p.series, opts(allStored(p)));
    expect(Object.keys(r.json.chapters)).toEqual(['1', '2', '3']);
    expect([1, 2, 3].map((n) => groupOf(r.json, n).length)).toEqual([40, 38, 136]);
    expect(groupOf(r.json, 3)[0]).toBe(`${GW}/img/manga/NPC/3/001.webp`);
    expect(r.problems).toEqual([]);
  });

  it('still treats a folder of series as a collection, including number-led titles', () => {
    const coll = [...pages('manga/20th Century Boys/Ch 1', 2), ...pages('manga/One Piece/1', 2)];
    expect(selectionKind(files(coll))).toBe('collection');
    expect(plan(coll).series.map((s) => s.name)).toEqual(['20th Century Boys', 'One Piece']);
    expect(looksLikeChapterFolder('20th Century Boys')).toBe(false);
    expect(['1', '12.5', 'Chapter 3', 'Ch.4', 'Vol 2'].every(looksLikeChapterFolder)).toBe(true);
  });

  it('can be told explicitly how to read the selection, and flags chapter-like series names', () => {
    const p = plan([...pages('NPC/1', 2), ...pages('NPC/2', 2)], { as: 'collection' });
    expect(p.series.map((s) => s.name)).toEqual(['1', '2']);
    expect(p.series.every((s) => s.notes.some((n) => /looks like a chapter folder/.test(n)))).toBe(true);
  });

  it('keeps manga with identical chapter numbers and file names apart', () => {
    const p = plan([...pages('manga/A/1', 3), ...pages('manga/B/1', 3)]);
    const results = buildImportResults(p.series, opts(allStored(p)));
    expect(results.map((r) => r.name)).toEqual(['A.json', 'B.json']);
    expect(groupOf(results[0].json, 1)[0]).toBe(`${GW}/img/manga/A/1/001.webp`);
    expect(groupOf(results[1].json, 1)[0]).toBe(`${GW}/img/manga/B/1/001.webp`);
  });
});

describe('folder import: existing chapters', () => {
  it('recognises the NPC placeholders as unpopulated', () => {
    expect(isPopulated(NPC.chapters['1'])).toBe(false);
    expect(isPopulated(NPC.chapters['3'])).toBe(true);
  });

  it('fills empty placeholder chapters under "Skip it" and keeps every other field', () => {
    const json = JSON.parse(JSON.stringify(NPC));
    json.chapters['1'].release_note = 'kept';
    const p = plan([...pages('NPC/1', 40), ...pages('NPC/2', 38)]);
    p.series[0].target = 'NPC-series.json';
    const [r] = buildImportResults(p.series, opts(allStored(p), { existing: () => json }));
    expect(r.report.filled).toEqual(['1', '2']);
    expect(r.json.chapters['1']).toEqual(expect.objectContaining({ title: '', volume: '', last_updated: '1796785200', release_note: 'kept' }));
    expect(r.json.chapters['1'].groups).toEqual({ '': expect.any(Array) });
    expect(groupOf(r.json, 1)).toHaveLength(40);
    expect(r.json.chapters['3']).toEqual(NPC.chapters['3']);
    expect(r.json.facaccimo).toEqual({ ...NPC.facaccimo, storageFolder: 'NPC/' });
    expect(r.json.title).toBe(NPC.title);
  });

  it('preserves populated chapters unless replace or append is chosen', () => {
    const existing = { title: 'X', chapters: {
      1: { title: 'kept', volume: '1', last_updated: '1', groups: { G: ['https://keep/1.jpg'] } },
      2: { title: '', volume: '', last_updated: '2', groups: { '': [''], Old: [] } },
    } };
    const p = plan([...pages('X/1', 2), ...pages('X/2', 2)]);
    p.series[0].target = 'X.json';
    p.series[0].chapters.forEach((c) => { c.group = 'G'; });
    const skip = buildImportResults(p.series, opts(allStored(p), { existing: () => existing }))[0];
    expect(skip.json.chapters['1']).toEqual(existing.chapters['1']);
    expect(skip.report.skipped).toEqual(['1 [G]']);
    expect(skip.json.chapters['2'].groups).toEqual({ G: [`${GW}/img/manga/X/2/001.webp`, `${GW}/img/manga/X/2/002.webp`] });
    const replace = buildImportResults(p.series, opts(allStored(p), { existing: () => existing, policy: 'replace' }))[0];
    expect(replace.json.chapters['1'].groups.G).toHaveLength(2);
    expect(replace.json.chapters['1'].title).toBe('kept');
  });

  it('builds entries that target the same file on one JSON instead of overwriting each other', () => {
    // The original failure: chapter folders imported as series "1", "2", "3", all pointed at one file.
    const p = plan([...pages('NPC/1', 4), ...pages('NPC/2', 5), ...pages('NPC/3', 6)], { as: 'collection' });
    p.series.forEach((s, i) => { s.target = 'NPC-series.json'; s.chapters[0].number = i + 1; });
    const results = buildImportResults(p.series, opts(allStored(p), { existing: () => JSON.parse(JSON.stringify(NPC)), policy: 'replace' }));
    expect(results).toHaveLength(1);
    expect([1, 2, 3].map((n) => groupOf(results[0].json, n).length)).toEqual([4, 5, 6]);
    expect(results[0].sources).toEqual(['1', '2', '3']);
    expect(results[0].problems).toEqual([]);
  });
});

describe('folder import: uploads, recovery and retries', () => {
  function storage({ delay }) {
    const objects = new Map();
    const sessions = new Map();
    return {
      objects,
      api: {
        startUpload: async ({ path }) => {
          const url = `s/${sessions.size}`;
          sessions.set(url, { path });
          return { uploadUrl: url };
        },
        verifyUpload: async (path, hash) => ({ generation: objects.get(path) && objects.get(path).md5 === hash ? '1' : '0' }),
      },
      put: async (url, body, { onProgress }) => {
        const { path } = sessions.get(url);
        await new Promise((r) => setTimeout(r, delay(path)));
        if (body === null) return { status: 308, range: null };
        const data = Buffer.from(await body.arrayBuffer());
        objects.set(path, { md5: createHash('md5').update(data).digest('base64') });
        onProgress(data.length);
        return { status: 200 };
      },
      remote: async (path) => (objects.has(path) ? { md5: objects.get(path).md5, generation: '1' } : null),
    };
  }

  it('publishes every chapter when parallel uploads finish out of order', async () => {
    const p = plan([...pages('NPC/1', 5), ...pages('NPC/2', 5), ...pages('NPC/3', 5)]);
    const s = storage({ delay: (path) => (path.includes('/1/') ? 30 : path.includes('/2/') ? 15 : 1) });
    const q = new UploadQueue({ api: s.api, put: s.put, remote: s.remote, concurrency: 6 });
    q.add(p.series[0].chapters.flatMap((c) => c.pages.map((x) => ({ path: PREFIX + x, file: new Blob([x]), size: x.length }))));
    const finished = [];
    const origSet = s.objects.set.bind(s.objects);
    s.objects.set = (k, v) => { finished.push(k); return origSet(k, v); };
    await q.run();
    expect(finished).not.toEqual(q.tasks.map((t) => t.path)); // completion order differs from queue order
    const uploaded = new Set(q.tasks.filter((t) => t.status === STATUS.DONE).map((t) => t.path));
    const [r] = buildImportResults(p.series, opts(uploaded));
    expect([1, 2, 3].map((n) => groupOf(r.json, n).length)).toEqual([5, 5, 5]);
  });

  it('recovers NPC from files already in storage without uploading', () => {
    // Stored by the failed import at manga/1/, manga/2/, manga/3/.
    const stored = [...pages('1', 40), ...pages('2', 38), ...pages('3', 136)];
    const s = detectStoredSeries('NPC-series', stored.map((path) => ({ rel: path, path, size: 1 })));
    s.target = 'NPC-series.json';
    s.chapters.forEach((c) => { c.include = true; });
    const [r] = buildImportResults([s], opts(new Set(stored.map((x) => PREFIX + x)), { existing: () => JSON.parse(JSON.stringify(NPC)) }));
    expect(r.report.filled).toEqual(['1', '2']);
    expect(r.report.skipped).toEqual(['3']);
    expect(groupOf(r.json, 1)).toHaveLength(40);
    expect(groupOf(r.json, 1)[0]).toBe(`${GW}/img/manga/1/001.webp`);
    expect(r.json.chapters['3']).toEqual(NPC.chapters['3']); // existing URLs unchanged
    expect(r.problems).toEqual([]);
  });

  it('leaves a partially uploaded chapter out, then fills it on resume, and republishing changes nothing', () => {
    const p = plan([...pages('S/1', 3), ...pages('S/2', 3)]);
    const all = allStored(p);
    const partial = new Set([...all].filter((x) => x !== 'manga/S/2/003.webp'));
    const first = buildImportResults(p.series, opts(partial))[0];
    expect(Object.keys(first.json.chapters)).toEqual(['1']);
    expect(first.problems).toEqual([{ kind: 'incomplete', text: 'S chapter 2: 2 of 3 pages stored; not published' }]);
    p.series[0].target = first.name;
    const resumed = buildImportResults(p.series, opts(all, { existing: () => first.json }))[0];
    expect(resumed.report.added).toEqual(['2']);
    expect(groupOf(resumed.json, 2)).toHaveLength(3);
    expect(resumed.problems).toEqual([]);
    const again = buildImportResults(p.series, opts(all, { existing: () => resumed.json }))[0];
    expect(again.changed).toBe(false);
    expect(again.json).toEqual(resumed.json);
    expect(again.problems).toEqual([]);
  });

  it('refuses a JSON that lost pages after building', () => {
    const p = plan(pages('S/1', 3));
    const { json, rows } = buildSeriesJson(p.series[0], { ...opts(allStored(p)), existing: null });
    json.chapters['1'].groups[''] = json.chapters['1'].groups[''].slice(0, 1);
    expect(verifyRows(json, rows)).toEqual([{ kind: 'mismatch', text: 'S chapter 1: 1 of 3 pages in the JSON' }]);
  });

  it('publishes native archive and PDF pages alongside ordinary image folders', () => {
    const p = plan(pages('S/1', 2));
    p.series[0].chapters.push(
      { number: 2, volume: '', title: '', group: '', kind: 'chapter', include: true, document: 'AAAAAAAAAAAAAAAA', pages: ['doc:AAAAAAAAAAAAAAAA/1', 'doc:AAAAAAAAAAAAAAAA/2'] },
      { number: 3, volume: '', title: '', group: '', kind: 'chapter', include: true, document: 'BBBBBBBBBBBBBBBB', pages: ['doc:BBBBBBBBBBBBBBBB/1'] },
    );
    const ok = new Set([...allStored(p), 'doc:AAAAAAAAAAAAAAAA/1', 'doc:AAAAAAAAAAAAAAAA/2', 'doc:BBBBBBBBBBBBBBBB/1']);
    const [r] = buildImportResults(p.series, opts(ok));
    expect(groupOf(r.json, 2)).toEqual([`${GW}/doc/AAAAAAAAAAAAAAAA/1`, `${GW}/doc/AAAAAAAAAAAAAAAA/2`]);
    expect(groupOf(r.json, 3)).toEqual([`${GW}/doc/BBBBBBBBBBBBBBBB/1`]);
    expect(groupOf(r.json, 1)).toHaveLength(2);
    expect(r.problems).toEqual([]);
    const missingDoc = buildImportResults(p.series, opts(new Set([...allStored(p), 'doc:AAAAAAAAAAAAAAAA/1'])))[0];
    expect(missingDoc.report.incomplete).toEqual(['2', '3']);
  });
});
