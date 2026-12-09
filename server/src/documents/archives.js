'use strict';

// RAR (RAR4 and RAR5, via node-unrar-js) and 7Z (via 7z-wasm). Neither format
// allows ZIP-style random access in general (solid archives compress many
// files as one stream), so the archive is processed from a full in-memory copy
// and all of its pages are decompressed in a single pass, then cached.

const { DocumentError } = require('./limits');

// Normalized relative entry name, or null for anything unsafe.
function safeEntryName(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const name = raw.replace(/\\/g, '/');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(name) || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null;
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

function checkTotals(entries, archiveBytes, limits) {
  if (entries.length > limits.maxEntries) throw new DocumentError(`Archive has ${entries.length} entries; the limit is ${limits.maxEntries}`);
  const total = entries.reduce((n, e) => n + e.size, 0);
  if (total > limits.maxTotalBytes) throw new DocumentError('Archive expands beyond the total size limit');
  if (archiveBytes > 0 && total / archiveBytes > limits.maxRatio) throw new DocumentError('Archive expands beyond the safe compression ratio');
  for (const e of entries) if (e.size > limits.maxEntryBytes) throw new DocumentError(`${e.name} is larger than the page size limit`);
}

let unrarModule = null;
async function openRar(data, limits, password) {
  if (!unrarModule) unrarModule = require('node-unrar-js');
  let extractor;
  try {
    extractor = await unrarModule.createExtractorFromData({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), password });
  } catch (e) {
    throw new DocumentError(`Unreadable RAR archive: ${e.reason || e.message}`);
  }
  let list;
  try {
    list = extractor.getFileList();
  } catch (e) {
    throw new DocumentError(/password/i.test(e.message || e.reason || '') ? 'The RAR archive is password protected' : `Unreadable RAR archive: ${e.reason || e.message}`);
  }
  const entries = [];
  for (const h of list.fileHeaders) {
    if (h.flags.directory) continue;
    const name = safeEntryName(h.name);
    entries.push({ name, rawName: h.name, size: h.unpSize, encrypted: !!h.flags.encrypted, solid: !!list.arcHeader.flags.solid, unsafe: !name });
  }
  checkTotals(entries, data.length, limits);
  return {
    format: 'rar',
    solid: !!list.arcHeader.flags.solid,
    entries,
    // Extracts the requested entries in one pass.
    extract(names) {
      const wanted = new Set(names);
      const out = new Map();
      let total = 0;
      try {
        const { files } = extractor.extract({ files: (h) => wanted.has(h.name) });
        for (const f of files) {
          if (!f.extraction) continue;
          total += f.extraction.length;
          if (f.extraction.length > limits.maxEntryBytes || total > limits.maxTotalBytes) throw new DocumentError('Archive expands beyond safe limits');
          out.set(f.fileHeader.name, Buffer.from(f.extraction));
        }
      } catch (e) {
        if (e instanceof DocumentError) throw e;
        throw new DocumentError(/password/i.test(e.reason || e.message || '') ? 'The RAR archive is password protected' : `RAR extraction failed: ${e.reason || e.message}`);
      }
      return out;
    },
  };
}

let sevenModule = null;
async function sevenZip() {
  if (!sevenModule) sevenModule = require('7z-wasm');
  let out = [];
  const sz = await (sevenModule.default || sevenModule)({ print: (l) => out.push(l), printErr: (l) => out.push(l) });
  return {
    sz,
    run(args) {
      out = [];
      let code;
      try {
        code = sz.callMain(args);
      } catch (e) {
        code = e && e.status !== undefined ? e.status : 2;
      }
      return { code: code || 0, lines: out };
    },
  };
}

function parseSlt(lines) {
  const items = [];
  let cur = null;
  let started = false;
  for (const line of lines) {
    if (line.startsWith('----------')) {
      started = true;
      continue;
    }
    if (!started) continue;
    if (line.startsWith('Path = ')) {
      cur = { path: line.slice(7) };
      items.push(cur);
    } else if (cur) {
      const m = /^([A-Za-z ]+) = (.*)$/.exec(line);
      if (m) cur[m[1]] = m[2];
    }
  }
  return items;
}

async function open7z(data, limits, password) {
  const { sz, run } = await sevenZip();
  const dir = '/w';
  sz.FS.mkdir(dir);
  sz.FS.writeFile(`${dir}/a.7z`, data);
  const pw = `-p${password || ''}`;
  const listed = run(['l', '-slt', pw, `${dir}/a.7z`]);
  const text = listed.lines.join('\n');
  if (/Wrong password|Can not open encrypted archive/i.test(text)) throw new DocumentError('The 7Z archive is password protected');
  if (listed.code > 1) throw new DocumentError('Unreadable 7Z archive');
  const items = parseSlt(listed.lines);
  const solid = /Solid = \+/.test(text);
  const entries = [];
  for (const it of items) {
    if (it.Folder === '+' || (it.Attributes || '').startsWith('D')) continue;
    if ((it.Attributes || '').includes(' -l') || /^l/.test(it.Attributes || '')) continue; // symbolic links
    const name = safeEntryName(it.path);
    entries.push({ name, rawName: it.path, size: Number(it.Size || 0), encrypted: it.Encrypted === '+', solid, unsafe: !name });
  }
  checkTotals(entries, data.length, limits);
  return {
    format: '7z',
    solid,
    entries,
    extract(names) {
      const out = new Map();
      // Entries are extracted into an empty folder with paths flattened by index.
      const target = `${dir}/x${Date.now()}`;
      sz.FS.mkdir(target);
      const listFile = `${dir}/list.txt`;
      sz.FS.writeFile(listFile, names.join('\n'));
      const r = run(['x', '-y', pw, `-o${target}`, `${dir}/a.7z`, `@${listFile}`]);
      if (r.code > 1) throw new DocumentError(/password/i.test(r.lines.join('\n')) ? 'The 7Z archive is password protected' : '7Z extraction failed');
      let total = 0;
      for (const n of names) {
        try {
          const b = Buffer.from(sz.FS.readFile(`${target}/${n.replace(/\\/g, '/')}`));
          total += b.length;
          if (b.length > limits.maxEntryBytes || total > limits.maxTotalBytes) throw new DocumentError('Archive expands beyond safe limits');
          out.set(n, b);
        } catch (e) {
          if (e instanceof DocumentError) throw e;
        }
      }
      return out;
    },
  };
}

module.exports = { openRar, open7z, safeEntryName, checkTotals };
