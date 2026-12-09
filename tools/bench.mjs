// Measures the collection workflow on a synthetic dataset the size of the real
// collection (22,448 files, 610 folders). Run: npm run bench
import crypto from 'node:crypto';
import { detectCollection, naturalCompare } from '../src/collection/detect.js';
import { planMigration } from '../src/collection/migrate.js';
import { buildSeriesJson } from '../src/collection/buildSeries.js';

const time = (label, fn) => {
  const t = process.hrtime.bigint();
  const r = fn();
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  console.log(`${label.padEnd(44)} ${ms.toFixed(1).padStart(9)} ms`);
  return r;
};

const files = [];
let folders = 0;
for (let s = 0; files.length < 22448; s++) {
  const series = `Series ${s} ${s % 7 === 0 ? 'NU：カーニバル' : 'Title'}`;
  folders++;
  files.push({ path: `${series}/cover.jpg`, size: 200000 });
  for (let c = 1; c <= 17 && files.length < 22448; c++) {
    folders++;
    const chapter = s % 5 === 0 ? `Book ${Math.ceil(c / 8)} - Chapter ${c}` : s % 3 === 0 ? String(c).padStart(3, '0') : `Chapter ${c}${c === 9 ? '-5' : ''}`;
    for (let p = 1; p <= 37 && files.length < 22448; p++) files.push({ path: `${series}/${chapter}/${String(p).padStart(3, '0')}.jpg`, size: 1500000 });
  }
}
console.log(`Dataset: ${files.length} files in ${folders} folders, ${(files.reduce((n, f) => n + f.size, 0) / 1024 ** 3).toFixed(1)} GiB (synthetic sizes)`);

const heap0 = process.memoryUsage().heapUsed;
time('natural sort of all paths', () => files.map((f) => f.path).sort(naturalCompare));
const detected = time('collection detection', () => detectCollection(files));
console.log(`  -> ${detected.totals.series} series, ${detected.totals.chapters} chapters`);

const stored = new Set(files.map((f) => `manga/${f.path}`));
const seriesJson = detected.series.map((s) => buildSeriesJson(s, { uploaded: (p) => stored.has(p), gatewayBase: 'https://gw' }).json);
time('build Cubari JSON for every series', () => detected.series.forEach((s) => buildSeriesJson(s, { uploaded: (p) => stored.has(p), gatewayBase: 'https://gw' })));

const githubJson = seriesJson.map((j) => JSON.parse(JSON.stringify(j).replace(/https:\/\/gw\/img\/manga\//g, 'https://raw.githubusercontent.com/manga-bckp/manga/main/')));
time('migration planning for every series', () => githubJson.forEach((j) => planMigration(j, { sources: [{ owner: 'manga-bckp', repo: 'manga' }], storagePrefix: 'manga/', gatewayBase: 'https://gw', exists: (p) => stored.has(p) })));

const buf = crypto.randomBytes(64 * 1024 * 1024);
const t = process.hrtime.bigint();
crypto.createHash('md5').update(buf).digest('base64');
const secs = Number(process.hrtime.bigint() - t) / 1e9;
console.log(`${'MD5 throughput (in memory, CPU bound)'.padEnd(44)} ${(64 / secs).toFixed(0).padStart(9)} MiB/s`);
console.log(`Heap growth during the run: ${((process.memoryUsage().heapUsed - heap0) / 1024 ** 2).toFixed(0)} MiB; peak RSS ${(process.memoryUsage().rss / 1024 ** 2).toFixed(0)} MiB`);
