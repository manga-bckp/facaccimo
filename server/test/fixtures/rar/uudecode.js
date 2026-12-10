// Decodes libarchive's uuencoded test fixtures.
const fs = require('fs');
module.exports = function uudecode(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'latin1').split(/\r?\n/)) {
    if (!line || line.startsWith('begin') || line === 'end' || line === '`') continue;
    const n = (line.charCodeAt(0) - 32) & 63;
    if (!n) continue;
    const bytes = [];
    for (let i = 1; i + 3 < line.length + 1; i += 4) {
      const c = [0, 1, 2, 3].map((k) => ((line.charCodeAt(i + k) || 32) - 32) & 63);
      bytes.push((c[0] << 2) | (c[1] >> 4), ((c[1] & 15) << 4) | (c[2] >> 2), ((c[2] & 3) << 6) | c[3]);
    }
    out.push(Buffer.from(bytes.slice(0, n)));
  }
  return Buffer.concat(out);
};
