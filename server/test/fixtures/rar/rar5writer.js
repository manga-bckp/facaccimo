// Writes stored (uncompressed) RAR5 archives for tests, following the RAR5
// format specification. Compressed and solid decoding is covered by the
// libarchive fixtures in this folder.
const zlib = require('zlib');

const vint = (n) => {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n) b |= 128;
    out.push(b);
  } while (n);
  return Buffer.from(out);
};

function block(fields, data = Buffer.alloc(0)) {
  const body = Buffer.concat(fields);
  const head = Buffer.concat([vint(body.length), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32LE(zlib.crc32(head) >>> 0);
  return Buffer.concat([crc, head, data]);
}

module.exports = function rar5(files, { corruptCrcOf } = {}) {
  const parts = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]), block([vint(1), vint(0), vint(0)])];
  for (const [name, data] of files) {
    const crc = Buffer.alloc(4);
    crc.writeUInt32LE((zlib.crc32(data) ^ (name === corruptCrcOf ? 1 : 0)) >>> 0);
    const n = Buffer.from(name, 'utf8');
    parts.push(block([vint(2), vint(2), vint(data.length), vint(4), vint(data.length), vint(0x20), crc, vint(0), vint(0), vint(n.length), n], data));
  }
  parts.push(block([vint(5), vint(0), vint(0)]));
  return Buffer.concat(parts);
};
