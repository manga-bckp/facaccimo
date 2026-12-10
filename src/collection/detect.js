// Detects manga / volume / chapter / release structure from relative file paths
// without renaming anything: every chapter keeps pointing at its original
// folder and filenames, and only the Cubari JSON gets normalized numbers.

export const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'jfif', 'png', 'webp', 'avif', 'gif']);
// Archives and PDFs: stored intact and served page by page (native mode), or
// extracted to individual images before upload (ZIP/CBZ only, extracted mode).
export const ARCHIVE_EXTENSIONS = new Set(['zip', 'cbz', 'rar', 'cbr', '7z', 'cb7', 'pdf']);
export const EXTRACTABLE_EXTENSIONS = new Set(['zip', 'cbz']);
const EXCLUDED_NAMES = new Set(['.git', '.github', 'thumbs.db', 'desktop.ini', '.ds_store', '__macosx', '.gitignore', '.gitattributes']);

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const naturalCompare = (a, b) => collator.compare(a, b);

const CHAPTER_WORD = '(?:chapter|chap|ch|episode|ep|part|pt|#)';
const VOLUME_WORD = '(?:volume|vol|book|tome|v)';
const NUM = '(\\d+(?:[.-]\\d+)?)';
const NUM_ONLY_RE = new RegExp(`^${NUM}$`);
const CHAPTER_RE = new RegExp(`(?:^|[^a-z])${CHAPTER_WORD}\\.?[\\s_]*${NUM}`, 'i');
const VOLUME_RE = new RegExp(`(?:^|[^a-z])${VOLUME_WORD}\\.?[\\s_]*(\\d+)`, 'i');
const WORD_NUM_RE = /^([^\d]*?)[\s_-]*(\d+(?:[.-]\d+)?)(.*)$/;
const EXTRA_RE = /\b(extra|bonus|special|omake|side ?story|deleted scenes?|optional)\b/i;
const COVER_RE = /^(cover|folder|poster|thumb(nail)?)([\s_-]*\w*)?\.[a-z0-9]+$/i;

export function extensionOf(name) {
  const m = /\.([^./]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

// "11-5" is how several releases in the collection spell chapter 11.5.
function toNumber(raw) {
  const n = Number(String(raw).replace('-', '.'));
  return Number.isFinite(n) ? n : null;
}

function numberKey(n) {
  return String(Number(n.toFixed(4)));
}

export function exclusionReason(path) {
  const segs = path.split('/');
  for (const seg of segs) {
    const s = seg.toLowerCase();
    if (EXCLUDED_NAMES.has(s)) return s === '.git' || s === '.github' ? 'repository metadata' : 'system file';
    if (s.startsWith('.')) return 'hidden file';
    if (s.startsWith('~$') || s.endsWith('.tmp') || s.endsWith('.part') || s.endsWith('.crdownload')) return 'temporary file';
  }
  const ext = extensionOf(segs[segs.length - 1]);
  if (IMAGE_EXTENSIONS.has(ext) || ARCHIVE_EXTENSIONS.has(ext)) return null;
  if (segs[segs.length - 1].toLowerCase() === 'details.json') return null;
  return 'not an image';
}

// Parses a folder (or archive) name into chapter information.
export function parseChapterName(name) {
  const base = name.replace(/\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i, '').trim();
  const out = { number: null, volume: null, title: '', extra: EXTRA_RE.test(base) };
  const only = NUM_ONLY_RE.exec(base);
  if (only) {
    out.number = toNumber(only[1]);
    return out;
  }
  const vol = VOLUME_RE.exec(base);
  if (vol) out.volume = String(Number(vol[1]));
  const ch = CHAPTER_RE.exec(base);
  if (ch) {
    out.number = toNumber(ch[1]);
    const after = base.slice(ch.index + ch[0].length).replace(/^[\s:._-]+/, '').trim();
    out.title = after;
    return out;
  }
  if (vol) {
    // "Volume 2" alone is a container, not a chapter.
    out.isVolume = !/\d.*\D+\d/.test(base.slice(vol.index + vol[0].length));
    return out;
  }
  const wn = WORD_NUM_RE.exec(base);
  if (wn && wn[1].trim().length <= 20) {
    out.number = toNumber(wn[2]);
    const rest = wn[3].replace(/^[\s:._-]+/, '').trim();
    out.title = rest;
    return out;
  }
  out.title = base;
  return out;
}

function newNode() {
  return { files: [], dirs: new Map() };
}

function insert(root, parts, entry) {
  let node = root;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], newNode());
    node = node.dirs.get(parts[i]);
  }
  node.files.push({ name: parts[parts.length - 1], entry });
}

function imagesOf(node) {
  return node.files.filter((f) => IMAGE_EXTENSIONS.has(extensionOf(f.name))).sort((a, b) => naturalCompare(a.name, b.name));
}

function archivesOf(node) {
  return node.files.filter((f) => ARCHIVE_EXTENSIONS.has(extensionOf(f.name))).sort((a, b) => naturalCompare(a.name, b.name));
}

// A bare number, "Chapter 3", "Ch.3", "Vol 2"…: the name of a chapter or volume
// folder rather than of a series ("20th Century Boys" is not one).
export function looksLikeChapterFolder(name) {
  const base = String(name).trim();
  return NUM_ONLY_RE.test(base) || CHAPTER_RE.test(base) || (VOLUME_RE.test(base) && !!parseChapterName(base).isVolume);
}

// What the selected folder is: 'collection' (its subfolders are series) or
// 'series' (its subfolders are chapters). Picking one series folder must keep
// the series name, or its chapters become series of their own and collide in
// storage with every other manga's "1/", "2/"…
export function selectionKind(entries) {
  const firsts = new Set(entries.map((e) => e.path.split('/')[0]));
  if (firsts.size !== 1) return 'collection';
  const children = new Set(entries.map((e) => e.path.split('/')).filter((p) => p.length >= 3).map((p) => p[1]));
  if (!children.size || entries.some((e) => e.path.split('/').length === 2 && IMAGE_EXTENSIONS.has(extensionOf(e.path)))) return 'series';
  return [...children].every(looksLikeChapterFolder) ? 'series' : 'collection';
}

// True when a single selected folder could reasonably be read either way:
// some subfolders look like chapters and others do not, or images sit next to
// subfolders. The importer then asks instead of guessing.
export function selectionAmbiguous(entries) {
  const firsts = new Set(entries.map((e) => e.path.split('/')[0]));
  if (firsts.size !== 1) return false;
  const children = [...new Set(entries.map((e) => e.path.split('/')).filter((p) => p.length >= 3).map((p) => p[1]))];
  if (!children.length) return false;
  const chapterLike = children.filter(looksLikeChapterFolder).length;
  const looseImages = entries.some((e) => e.path.split('/').length === 2 && IMAGE_EXTENSIONS.has(extensionOf(e.path)) && !/^(cover|folder|poster)\./i.test(e.path.split('/')[1]));
  return (chapterLike > 0 && chapterLike < children.length) || looseImages;
}

// Strips the selected folder's own name so choosing ".../manga" does not
// produce manga/manga/... in storage. A selected series folder keeps its name.
// as: 'auto' | 'collection' | 'series'
export function normalizePaths(entries, { rootName, as = 'auto' } = {}) {
  let root = rootName;
  if (root === undefined) {
    const firsts = new Set(entries.map((e) => e.path.split('/')[0]));
    const deep = entries.every((e) => e.path.split('/').length >= 3);
    const kind = as === 'auto' ? selectionKind(entries) : as;
    root = firsts.size === 1 && deep && kind === 'collection' ? [...firsts][0] : '';
  }
  if (!root) return entries;
  return entries.map((e) => ({ ...e, path: e.path.startsWith(root + '/') ? e.path.slice(root.length + 1) : e.path }));
}

function chapterFrom(series, relFolder, info, pages, extraNotes = []) {
  return {
    folder: relFolder,
    number: info.number,
    volume: info.volume || '',
    title: info.title || '',
    group: '',
    kind: info.extra ? 'extra' : 'chapter',
    pages: pages.map((p) => p.entry.path),
    size: pages.reduce((s, p) => s + (p.entry.size || 0), 0),
    notes: [...extraNotes],
    needsReview: info.number === null || extraNotes.length > 0,
  };
}

function detectSeries(name, node) {
  const series = {
    name,
    storagePrefix: `${name}/`,
    title: name,
    cover: null,
    metadataFile: null,
    chapters: [],
    archives: [],
    notes: [],
    needsReview: false,
  };
  if (looksLikeChapterFolder(name)) {
    series.notes.push(`"${name}" looks like a chapter folder, not a series. If it is a chapter, select its series folder (or choose "one series" above) so its files are stored under the series name.`);
  }
  const rootImages = imagesOf(node);
  const detailsFile = node.files.find((f) => f.name.toLowerCase() === 'details.json');
  if (detailsFile) series.metadataFile = detailsFile.entry.path;

  for (const a of archivesOf(node)) {
    const info = parseChapterName(a.name);
    series.archives.push({ path: a.entry.path, size: a.entry.size || 0, ...info, needsReview: info.number === null });
  }

  if (node.dirs.size === 0) {
    // Images directly in the series folder: one-shot stored without a chapter folder.
    if (rootImages.length) {
      const ch = chapterFrom(series, '', { number: 1, volume: null, title: '', extra: false }, rootImages);
      ch.kind = 'oneshot';
      ch.notes.push('Images are directly in the series folder; published as chapter 1');
      series.chapters.push(ch);
    }
  } else {
    const covers = rootImages.filter((f) => COVER_RE.test(f.name));
    const loose = rootImages.filter((f) => !COVER_RE.test(f.name));
    if (covers.length) series.cover = covers[0].entry.path;
    if (covers.length > 1) series.notes.push(`Several cover candidates: ${covers.map((c) => c.name).join(', ')}`);
    if (loose.length) {
      const ch = chapterFrom(series, '', { number: null, volume: null, title: '', extra: true }, loose, [
        'Images sit next to chapter folders; choose a chapter number or mark them as extras',
      ]);
      ch.kind = 'loose';
      series.chapters.push(ch);
    }
    for (const [dirName, child] of [...node.dirs].sort((a, b) => naturalCompare(a[0], b[0]))) {
      walkChapterDir(series, dirName, child, null);
    }
  }
  assignConflicts(series);
  series.needsReview = series.notes.length > 0 || series.chapters.some((c) => c.needsReview) || series.archives.some((a) => a.needsReview);
  return series;
}

// One level below the series: a chapter, a volume/section container, or a
// chapter with per-group / per-release subfolders.
function walkChapterDir(series, dirName, node, container) {
  const rel = container ? `${container.folder}/${dirName}` : dirName;
  const info = parseChapterName(dirName);
  if (container) {
    if (!info.volume && container.volume) info.volume = container.volume;
    if (container.extra) info.extra = true;
  }
  const pages = imagesOf(node);
  for (const a of archivesOf(node)) {
    const ainfo = parseChapterName(a.name);
    series.archives.push({ path: a.entry.path, size: a.entry.size || 0, ...ainfo, volume: ainfo.volume || info.volume, needsReview: ainfo.number === null });
  }

  if (!pages.length && node.dirs.size) {
    const childNames = [...node.dirs.keys()];
    const childrenAreChapters = childNames.some((n) => parseChapterName(n).number !== null);
    if ((info.number === null || info.isVolume) && childrenAreChapters) {
      const next = { folder: rel, volume: info.volume || (container && container.volume) || '', extra: info.extra || (!info.volume && !info.isVolume) };
      for (const [n, c] of [...node.dirs].sort((a, b) => naturalCompare(a[0], b[0]))) walkChapterDir(series, n, c, next);
      return;
    }
  }

  if (node.dirs.size) {
    // Subfolders under a chapter are separate releases (scanlation groups,
    // single-page edits, …). They are never merged into one page list.
    if (pages.length) {
      const ch = chapterFrom(series, rel, info, pages);
      series.chapters.push(ch);
    }
    for (const [sub, child] of [...node.dirs].sort((a, b) => naturalCompare(a[0], b[0]))) {
      const subPages = imagesOf(child);
      if (!subPages.length) {
        if (child.dirs.size) series.notes.push(`Skipped nested folders below ${rel}/${sub}; import them separately`);
        continue;
      }
      const only = !pages.length && node.dirs.size === 1;
      const ch = chapterFrom(series, `${rel}/${sub}`, info, subPages, only ? [] : [`Release "${sub}" of ${dirName}`]);
      if (!only) ch.group = sub;
      series.chapters.push(ch);
    }
    return;
  }

  if (pages.length) series.chapters.push(chapterFrom(series, rel, info, pages));
}

// When chapter numbers restart in every volume ("Book 2 - Chapter 01"), number
// them continuously in volume order, as the existing series JSON does.
function continueAcrossVolumes(series) {
  const vols = [...new Set(series.chapters.filter((c) => c.number !== null && c.volume).map((c) => c.volume))];
  if (vols.length < 2) return;
  vols.sort((a, b) => Number(a) - Number(b));
  const seen = new Set();
  let restarts = false;
  for (const v of vols) {
    const nums = new Set(series.chapters.filter((c) => c.volume === v && c.number !== null).map((c) => numberKey(c.number)));
    for (const n of nums) if (seen.has(n)) restarts = true;
    for (const n of nums) seen.add(n);
  }
  if (!restarts) return;
  let offset = 0;
  for (const v of vols) {
    const list = series.chapters.filter((c) => c.volume === v && c.number !== null);
    for (const c of list) {
      c.originalNumber = c.number;
      c.number = c.number + offset;
      c.notes.push(`Volume ${v} chapter ${numberKey(c.originalNumber)} numbered ${numberKey(c.number)} to continue across volumes`);
    }
    offset += Math.max(0, ...list.map((c) => Math.floor(c.originalNumber)));
  }
}

function assignConflicts(series) {
  continueAcrossVolumes(series);
  const byKey = new Map();
  for (const ch of series.chapters) {
    if (ch.number === null) continue;
    const key = `${numberKey(ch.number)}|${ch.group}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(ch);
  }
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    // Same number and group from different folders: keep them as distinct
    // releases named after their folder rather than overwriting one another.
    for (const ch of list) {
      ch.group = ch.group || ch.folder.split('/')[0];
      ch.notes.push(`Chapter ${numberKey(ch.number)} also comes from ${list.filter((o) => o !== ch).map((o) => o.folder).join(', ')}`);
      ch.needsReview = true;
    }
  }
  const used = new Set(series.chapters.filter((c) => c.number !== null).map((c) => c.number));
  const maxNumber = used.size ? Math.max(...used) : 0;
  let next = Math.floor(maxNumber) + 1;
  for (const ch of series.chapters) {
    if (ch.number === null) {
      while (used.has(next)) next++;
      ch.suggestedNumber = next;
      used.add(next);
    }
  }
  series.chapters.sort((a, b) => (a.number ?? a.suggestedNumber) - (b.number ?? b.suggestedNumber) || naturalCompare(a.group, b.group));
}

// entries: [{ path: 'Series/Chapter/page.jpg', size }], relative to the
// collection root (after normalizePaths).
export function detectCollection(entries) {
  const excluded = [];
  const root = newNode();
  let images = 0;
  let bytes = 0;
  for (const e of entries) {
    const reason = exclusionReason(e.path);
    if (reason) {
      excluded.push({ path: e.path, reason });
      continue;
    }
    const parts = e.path.split('/');
    if (parts.length < 2) {
      excluded.push({ path: e.path, reason: 'file outside a series folder' });
      continue;
    }
    if (parts.some((p) => !p || p === '.' || p === '..')) {
      excluded.push({ path: e.path, reason: 'invalid path' });
      continue;
    }
    insert(root, parts, e);
    if (IMAGE_EXTENSIONS.has(extensionOf(e.path))) {
      images++;
      bytes += e.size || 0;
    }
  }
  const series = [...root.dirs]
    .sort((a, b) => naturalCompare(a[0], b[0]))
    .map(([name, node]) => detectSeries(name, node))
    .filter((s) => s.chapters.length || s.archives.length);
  return { series, excluded, totals: { images, bytes, series: series.length, chapters: series.reduce((n, s) => n + s.chapters.length, 0) } };
}

// Detects one series from objects already in storage. items: [{ rel, path, size }]
// where rel is relative to the series folder and path is the stored object path
// (without the storage prefix), which pages keep.
export function detectStoredSeries(name, items) {
  const root = newNode();
  for (const it of items) {
    const parts = it.rel.split('/');
    if (exclusionReason(it.rel) || parts.some((p) => !p || p === '.' || p === '..')) continue;
    insert(root, parts, { path: it.path, size: it.size || 0 });
  }
  return detectSeries(name, root);
}

export function chapterKey(ch) {
  return numberKey(ch.number ?? ch.suggestedNumber);
}
