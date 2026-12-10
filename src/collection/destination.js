// Where a series' files live in storage. Shared by Import folders, the Storage
// Browser, the chapter editor and recovery so every entry point resolves the
// same folder for the same series.
import { looksLikeChapterFolder } from './detect.js';

export const PREFIX = 'manga/';
const GATEWAY_RE = /\/img\/manga\/(.+)$/;

export const cleanFolderName = (name) => String(name || '').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');

// Every stored object path (below manga/) the JSON references through the gateway.
export function referencedPaths(json) {
  const out = [];
  const add = (u) => {
    const m = typeof u === 'string' && GATEWAY_RE.exec(u.split('?')[0]);
    if (m) {
      try { out.push(decodeURIComponent(m[1])); } catch (e) { out.push(m[1]); }
    }
  };
  if (!json) return out;
  add(json.cover);
  for (const ch of Object.values(json.chapters || {})) {
    for (const list of Object.values((ch && ch.groups) || {})) if (Array.isArray(list)) list.forEach(add);
  }
  return out;
}

// The folder a series uses, below manga/ and ending in "/":
// 1. the one saved in its JSON (facaccimo.storageFolder), independent of the title;
// 2. else the top folder most of its pages already live in, unless that is a
//    generic chapter folder ("1/", "Chapter 3/") shared by nobody in particular;
// 3. else the fallback name (the local folder for new series), else the file name.
export function seriesFolder(json, fileName, fallback = '') {
  const saved = json && json.facaccimo && typeof json.facaccimo.storageFolder === 'string' ? cleanPath(json.facaccimo.storageFolder) : '';
  if (saved) return saved;
  const counts = new Map();
  for (const p of referencedPaths(json)) {
    const top = p.split('/')[0];
    if (p.includes('/') && !looksLikeChapterFolder(top)) counts.set(top, (counts.get(top) || 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0] + '/';
  const name = cleanFolderName(fallback) || cleanFolderName(String(fileName || '').replace(/\.json$/i, ''));
  return name ? name + '/' : '';
}

// "a/b" or "/a/b/" -> "a/b/"; rejects traversal.
export function cleanPath(p) {
  const parts = String(p || '').replace(/^\/+/, '').replace(/^manga\//, '').split('/').map((x) => x.trim()).filter(Boolean);
  if (parts.some((x) => x === '.' || x === '..')) return '';
  return parts.length ? parts.join('/') + '/' : '';
}

// Records the folder in the JSON so later uploads and renames keep using it.
export function rememberFolder(json, folder) {
  if (!json || !folder) return json;
  json.facaccimo = { ...(json.facaccimo || {}), storageFolder: folder };
  return json;
}

// Rewrites picked paths ("Local Name/1/001.jpg") so the selection's root is the
// series folder ("Established/1/001.jpg"). Avoids nesting the local folder name
// inside the series folder (manga/English/Japanese/1/).
// as: 'series' (selection is the manga), 'chapter' (selection is one chapter).
export function placeUnderSeries(paths, folder, as = 'series') {
  const base = folder.replace(/\/$/, '');
  return paths.map((p) => {
    const parts = p.split('/');
    if (as === 'chapter') return `${base}/${p}`;
    return parts.length > 1 ? `${base}/${parts.slice(1).join('/')}` : `${base}/${p}`;
  });
}

// Exact destination of every page of a plan series, for previews.
export const destinationOf = (path) => PREFIX + path;

// Exact copies between stored folders, from listing checksums only (MD5 and
// size as Cloud Storage reports them; nothing is downloaded).
// list: [{ folder, path, md5, size }] -> { pairs: [{ a, b, count }], identical }
export function compareStoredFolders(list) {
  const byHash = new Map();
  for (const f of list) {
    if (!f.md5) continue;
    const k = `${f.md5}:${f.size}`;
    if (!byHash.has(k)) byHash.set(k, []);
    byHash.get(k).push(f);
  }
  const pairs = new Map();
  let identical = 0;
  for (const group of byHash.values()) {
    const folders = [...new Set(group.map((f) => f.folder))].sort();
    if (folders.length < 2) continue;
    identical++;
    for (let i = 0; i < folders.length; i++) {
      for (let j = i + 1; j < folders.length; j++) {
        const k = `${folders[i]}\n${folders[j]}`;
        pairs.set(k, (pairs.get(k) || 0) + 1);
      }
    }
  }
  return { identical, pairs: [...pairs].map(([k, count]) => { const [a, b] = k.split('\n'); return { a, b, count }; }) };
}
