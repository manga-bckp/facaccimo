'use strict';

const DOCUMENT_EXTENSIONS = {
  zip: 'application/zip',
  cbz: 'application/zip',
  rar: 'application/vnd.rar',
  cbr: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  cb7: 'application/x-7z-compressed',
  pdf: 'application/pdf',
};

const DOCUMENT_TYPES = new Set(Object.values(DOCUMENT_EXTENSIONS));
const PAGE_EXTENSIONS = /\.(jpe?g|jfif|png|webp|gif|avif)$/i;
const NESTED_DOCUMENT = /\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i;

function documentTypeForName(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? DOCUMENT_EXTENSIONS[m[1].toLowerCase()] || null : null;
}

// The format comes from the file signature, never from the name alone.
function sniffDocument(buf) {
  if (!buf || buf.length < 8) return null;
  if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 3 || buf[2] === 5 || buf[2] === 7)) return { format: 'zip', mime: 'application/zip' };
  if (buf.subarray(0, 6).toString('latin1') === 'Rar!\x1a\x07') return { format: 'rar', mime: 'application/vnd.rar' };
  if (buf.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return { format: '7z', mime: 'application/x-7z-compressed' };
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { format: 'pdf', mime: 'application/pdf' };
  return null;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const naturalCompare = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

const IGNORED_ENTRY = /(^|\/)(__macosx|\.[^/]*|thumbs\.db|desktop\.ini)(\/|$)/i;

// Splits archive entries into pages (naturally sorted) and skipped entries with reasons.
function pagesFromEntries(entries) {
  const pages = [];
  const skipped = [];
  for (const e of entries) {
    if (e.directory) continue;
    if (e.unsafe || !e.name) skipped.push({ name: e.rawName || e.name, reason: 'unsafe path' });
    else if (e.symlink) skipped.push({ name: e.name, reason: 'symbolic link' });
    else if (IGNORED_ENTRY.test(e.name)) continue;
    else if (e.encrypted) skipped.push({ name: e.name, reason: 'encrypted' });
    else if (NESTED_DOCUMENT.test(e.name)) skipped.push({ name: e.name, reason: 'nested archive or PDF (extract it and upload separately)' });
    else if (!PAGE_EXTENSIONS.test(e.name)) skipped.push({ name: e.name, reason: 'not an image' });
    else pages.push({ entry: e.rawName || e.name, name: e.name, size: e.size, crc: e.crc });
  }
  pages.sort((a, b) => naturalCompare(a.name, b.name));
  return { pages, skipped };
}

module.exports = { DOCUMENT_EXTENSIONS, DOCUMENT_TYPES, documentTypeForName, sniffDocument, pagesFromEntries, naturalCompare };
