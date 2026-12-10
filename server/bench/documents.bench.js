// Local document benchmarks with synthetic fixtures (no network, no cloud).
// Run: node server/bench/documents.bench.js
const crypto = require('crypto');
const { Readable } = require('stream');
const { createDocuments } = require('../src/documents/service');
const { memoryDocumentStore } = require('../src/documents/store');
const { documentLimits } = require('../src/documents/limits');
const { sniffImageType } = require('../src/security');
const rar5 = require('../test/fixtures/rar/rar5writer');

const MB = 1048576;
const jpeg = (i, n) => { const b = crypto.randomBytes(n); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b.writeUInt32BE(i, 4); return b; };

function bucket() {
  const objects = new Map();
  const reads = { range: 0, full: 0 };
  let gen = 1;
  return {
    reads, objects,
    put(name, body) { objects.set(name, { body, meta: { size: String(body.length), md5Hash: crypto.createHash('md5').update(body).digest('base64'), generation: String(++gen), contentType: 'application/octet-stream' } }); },
    file(name) {
      const o = () => objects.get(name);
      return {
        async getMetadata() { return [o().meta]; },
        createReadStream({ start = 0, end } = {}) { const s = o().body.subarray(start, end + 1); reads.range += s.length; return Readable.from([s]); },
        async download() { reads.full += o().body.length; return [o().body]; },
        async save() {}, async delete() {},
      };
    },
    async getFiles() { return [[]]; },
  };
}

function storeZip(entries) {
  // Stored ZIP (method 0), the common CBZ layout.
  const local = []; const central = []; let off = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name); const crc = require('zlib').crc32(data) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    local.push(h, n, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, e]);
}

const time = async (fn) => { const t = process.hrtime.bigint(); const r = await fn(); return [Number(process.hrtime.bigint() - t) / 1e6, r]; };
const mem = () => Math.round(process.memoryUsage().rss / MB);

(async () => {
  const pages = Array.from({ length: 40 }, (_, i) => ({ name: `${String(i + 1).padStart(3, '0')}.jpg`, data: jpeg(i, 1.5 * MB) })); // ~60 MB chapter
  const b = bucket();
  const store = memoryDocumentStore();
  const docs = createDocuments({ bucket: b, store, limits: documentLimits({}), config: {}, sniffImage: sniffImageType, log: { error() {} } });
  const out = [];
  const row = (k, v) => { out.push([k, v]); console.log(k.padEnd(48), v); };
  console.log('rss at start', mem(), 'MiB');

  b.put('z.cbz', storeZip(pages));
  let [ms, d] = await time(() => docs.index('z.cbz'));
  row('ZIP 60 MB/40 pages: index', `${ms.toFixed(0)} ms, ${(b.reads.range / 1024).toFixed(0)} KiB read`);
  b.reads.range = 0;
  [ms] = await time(() => docs.page(d.id, 23));
  row('ZIP random page (miss)', `${ms.toFixed(1)} ms, ${(b.reads.range / MB).toFixed(2)} MiB read`);
  [ms] = await time(() => docs.page(d.id, 23));
  row('ZIP same page (memory hit)', `${ms.toFixed(2)} ms`);
  [ms] = await time(async () => { for (let n = 1; n <= 40; n++) await docs.page(d.id, n); });
  row('ZIP sequential 40 pages', `${ms.toFixed(0)} ms`);
  docs.invalidate(d.id);
  [ms] = await time(() => Promise.all(Array.from({ length: 40 }, (_, i) => docs.page(d.id, i + 1).catch((e) => e))));
  row('ZIP 40 concurrent (webtoon preload)', `${ms.toFixed(0)} ms (gate: 2 jobs, queue 24 → some 503)`);

  b.put('r.cbr', rar5(pages.map((p) => [p.name, p.data])));
  b.reads.full = 0;
  [ms, d] = await time(() => docs.index('r.cbr'));
  row('RAR 60 MB: index (download + verify pass)', `${ms.toFixed(0)} ms, rss ${mem()} MiB`);
  docs.invalidate(d.id);
  b.reads.full = 0;
  [ms] = await time(() => docs.page(d.id, 1));
  row('RAR first page (download + extract all)', `${ms.toFixed(0)} ms, ${(b.reads.full / MB).toFixed(0)} MiB downloaded, rss ${mem()} MiB`);
  [ms] = await time(() => docs.page(d.id, 30));
  row('RAR other page (cache)', `${ms.toFixed(2)} ms`);

  const SevenZip = require('7z-wasm');
  const sz = await (SevenZip.default || SevenZip)({ print() {}, printErr() {} });
  sz.FS.mkdir('/s');
  pages.forEach((p) => sz.FS.writeFile('/s/' + p.name, p.data));
  sz.callMain(['a', '-ms=on', '-mx=1', '/o.cb7', '/s/*']);
  b.put('s.cb7', Buffer.from(sz.FS.readFile('/o.cb7')));
  [ms, d] = await time(() => docs.index('s.cb7'));
  row('7Z solid 60 MB: index', `${ms.toFixed(0)} ms, rss ${mem()} MiB`);
  docs.invalidate(d.id);
  [ms] = await time(() => docs.page(d.id, 40));
  row('7Z solid last page (decompress all)', `${ms.toFixed(0)} ms, rss ${mem()} MiB`);

  const { PDFDocument, rgb, StandardFonts } = require('pdf-lib');
  const { createCanvas } = require('@napi-rs/canvas');
  const c = createCanvas(1400, 2000); const g = c.getContext('2d');
  for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i},60%,50%)`; g.fillRect((i * 37) % 1400, (i * 53) % 2000, 120, 90); }
  const scan = Buffer.from(await c.encode('jpeg', 85));
  const pdf = await PDFDocument.create();
  const img = await pdf.embedJpg(new Uint8Array(scan));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 30; i++) {
    const p = pdf.addPage([700, 1000]);
    p.drawImage(img, { x: 0, y: 0, width: 700, height: 1000 });
    if (i % 2) for (let k = 0; k < 60; k++) p.drawText('Line of text over the page ' + k, { x: 20, y: 980 - k * 16, size: 11, font, color: rgb(0, 0, 0) });
  }
  b.put('p.pdf', Buffer.from(await pdf.save()));
  [ms, d] = await time(() => docs.index('p.pdf'));
  row('PDF 30 pages (scan + text pages): index', `${ms.toFixed(0)} ms`);
  [ms] = await time(() => docs.page(d.id, 1));
  row('PDF page with embedded JPEG (direct)', `${ms.toFixed(0)} ms`);
  [ms] = await time(() => docs.page(d.id, 2));
  row('PDF page rendered (150 dpi PNG)', `${ms.toFixed(0)} ms, rss ${mem()} MiB`);
  [ms] = await time(() => Promise.all([4, 6, 8, 10].map((n) => docs.page(d.id, n))));
  row('PDF 4 concurrent rendered pages', `${ms.toFixed(0)} ms, rss ${mem()} MiB`);
  row('peak rss (whole run)', `${mem()} MiB`);
  process.exit(0);
})();
