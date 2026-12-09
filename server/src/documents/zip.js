'use strict';

// Random-access ZIP reader. Only the central directory and the bytes of the
// requested entry are read, through `readRange(start, endInclusive)`.

const zlib = require('zlib');
const { DocumentError } = require('./limits');

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_COMMENT = 0xffff;

const utf8 = new TextDecoder('utf-8', { fatal: true });
const sjis = new TextDecoder('shift_jis', { fatal: true });
const cp437 = new TextDecoder('latin1');

// Names without the UTF-8 flag are often Shift_JIS (Japanese tools) or CP437.
function decodeName(bytes, utf8Flag) {
  if (utf8Flag) return utf8.decode(bytes);
  if (bytes.every((b) => b < 0x80)) return bytes.toString('latin1');
  for (const d of [utf8, sjis]) {
    try {
      return d.decode(bytes);
    } catch (e) {
      /* try next */
    }
  }
  return cp437.decode(bytes);
}

function readZip64Extra(extra, fields) {
  for (let i = 0; i + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(i);
    const len = extra.readUInt16LE(i + 2);
    if (id === 0x0001) {
      let p = i + 4;
      const out = {};
      for (const f of fields) {
        if (p + 8 > i + 4 + len) throw new DocumentError('Corrupt ZIP64 extra field');
        out[f] = Number(extra.readBigUInt64LE(p));
        p += 8;
      }
      return out;
    }
    i += 4 + len;
  }
  throw new DocumentError('Missing ZIP64 extra field');
}

async function readCentralDirectory(readRange, size, limits) {
  if (size < 22) throw new DocumentError('Not a ZIP archive');
  const tailStart = Math.max(0, size - (22 + MAX_COMMENT));
  const tail = await readRange(tailStart, size - 1);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new DocumentError('ZIP end record not found (corrupt or not a ZIP)');
  let count = tail.readUInt16LE(at + 10);
  let cdSize = tail.readUInt32LE(at + 12);
  let cdOffset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = at - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== EOCD64_LOCATOR) throw new DocumentError('ZIP64 locator missing');
    const eocd64Offset = Number(tail.readBigUInt64LE(loc + 8));
    const rec = await readRange(eocd64Offset, eocd64Offset + 55);
    if (rec.readUInt32LE(0) !== EOCD64) throw new DocumentError('ZIP64 end record corrupt');
    count = Number(rec.readBigUInt64LE(32));
    cdSize = Number(rec.readBigUInt64LE(40));
    cdOffset = Number(rec.readBigUInt64LE(48));
  }
  if (count > limits.maxEntries) throw new DocumentError(`Archive has ${count} entries; the limit is ${limits.maxEntries}`);
  if (cdOffset + cdSize > size || cdSize > limits.maxDirectoryBytes) throw new DocumentError('ZIP directory offsets are invalid');
  const cd = await readRange(cdOffset, cdOffset + cdSize - 1);
  const entries = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL) throw new DocumentError('ZIP directory entry corrupt');
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    let compressedSize = cd.readUInt32LE(p + 20);
    let uncompressedSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const externalAttrs = cd.readUInt32LE(p + 38);
    let offset = cd.readUInt32LE(p + 42);
    const versionMadeBy = cd.readUInt16LE(p + 4) >> 8;
    const name = decodeName(cd.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    const want = [];
    if (uncompressedSize === 0xffffffff) want.push('uncompressedSize');
    if (compressedSize === 0xffffffff) want.push('compressedSize');
    if (offset === 0xffffffff) want.push('offset');
    if (want.length) {
      const z = readZip64Extra(extra, want);
      if (z.uncompressedSize !== undefined) uncompressedSize = z.uncompressedSize;
      if (z.compressedSize !== undefined) compressedSize = z.compressedSize;
      if (z.offset !== undefined) offset = z.offset;
    }
    // Unix mode in the high bits: 0o120000 marks a symbolic link.
    const symlink = versionMadeBy === 3 && ((externalAttrs >>> 16) & 0o170000) === 0o120000;
    entries.push({ name, method, crc, compressedSize, size: uncompressedSize, offset, encrypted: (flags & 1) !== 0, symlink, directory: name.endsWith('/') });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// Returns the uncompressed bytes of one entry, checking sizes and CRC.
async function readEntry(readRange, entry, limits) {
  if (entry.encrypted) throw new DocumentError('Encrypted ZIP entries are not supported');
  if (entry.method !== 0 && entry.method !== 8) throw new DocumentError(`Unsupported ZIP compression method ${entry.method}`);
  if (entry.size > limits.maxEntryBytes) throw new DocumentError('Entry is larger than the page size limit');
  if (entry.compressedSize > 0 && entry.size / entry.compressedSize > limits.maxRatio) throw new DocumentError('Entry expands beyond the safe ratio');
  const head = await readRange(entry.offset, entry.offset + 29);
  if (head.readUInt32LE(0) !== LOCAL) throw new DocumentError('ZIP local header corrupt');
  const dataStart = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const data = entry.compressedSize ? await readRange(dataStart, dataStart + entry.compressedSize - 1) : Buffer.alloc(0);
  let out;
  if (entry.method === 0) out = data;
  else {
    try {
      out = zlib.inflateRawSync(data, { maxOutputLength: entry.size + 1 });
    } catch (e) {
      throw new DocumentError('Corrupt compressed ZIP entry');
    }
  }
  if (out.length !== entry.size) throw new DocumentError('ZIP entry size mismatch');
  if (typeof zlib.crc32 === 'function' && (zlib.crc32(out) >>> 0) !== entry.crc) throw new DocumentError('ZIP entry checksum mismatch');
  return out;
}

module.exports = { readCentralDirectory, readEntry, decodeName };
