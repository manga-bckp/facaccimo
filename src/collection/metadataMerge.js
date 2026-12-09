// Field-level metadata review: nothing is applied unless selected, empty
// provider values never replace existing ones, and chapter pages and groups
// are never touched by metadata imports.

const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);
const show = (v) => (Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v));

// Where each field lives: top-level Cubari fields or the `facaccimo` extension
// object that Cubari ignores.
export const SERIES_FIELDS = [
  { key: 'title', label: 'Title' },
  { key: 'altTitles', label: 'Alternative titles', extra: true },
  { key: 'description', label: 'Description' },
  { key: 'author', label: 'Author(s)' },
  { key: 'artist', label: 'Artist(s)' },
  { key: 'status', label: 'Status', extra: true },
  { key: 'genres', label: 'Genres', extra: true },
  { key: 'tags', label: 'Tags', extra: true },
  { key: 'cover', label: 'Cover' },
  { key: 'ids', label: 'External IDs', extra: true },
];

function currentValue(series, f) {
  return f.extra ? (series.facaccimo || {})[f.key] : series[f.key];
}

/**
 * imported: { title, altTitles[], description, author, artist, status, genres[], tags[], cover, ids{} }
 * Default selection fills only empty fields.
 */
export function proposeSeriesFields(series, imported, provider) {
  return SERIES_FIELDS.filter((f) => !isEmpty(imported[f.key]) && !(f.key === 'ids' && !Object.keys(imported.ids || {}).length)).map((f) => {
    const current = currentValue(series, f);
    const same = JSON.stringify(current) === JSON.stringify(imported[f.key]);
    return {
      key: f.key,
      label: f.label,
      extra: !!f.extra,
      provider,
      current: f.key === 'ids' ? JSON.stringify(current || {}) : show(current),
      imported: f.key === 'ids' ? JSON.stringify(imported.ids) : show(imported[f.key]),
      value: imported[f.key],
      same,
      replaces: !isEmpty(current) && !same,
      selected: isEmpty(current),
    };
  });
}

export function applySeriesFields(series, rows) {
  for (const r of rows) {
    if (!r.selected || isEmpty(r.value) || r.same) continue;
    if (r.extra) {
      series.facaccimo = { ...(series.facaccimo || {}) };
      series.facaccimo[r.key] = r.key === 'ids' ? { ...(series.facaccimo.ids || {}), ...r.value } : r.value;
    } else series[r.key] = Array.isArray(r.value) ? r.value.join(', ') : r.value;
  }
  return series;
}

// "001" -> "1", "1.50" -> "1.5", "0" stays "0"; non-numeric names (Extra, Special) keep their text.
export function normalizeChapterNumber(n) {
  const s = String(n == null ? '' : n).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return String(Number(s));
  return s.toLowerCase();
}

/**
 * Matches provider chapters to existing chapters by number. Provider entries
 * sharing a number with different titles (several releases) are ambiguous and
 * offered as choices instead of being picked silently.
 */
export function proposeChapterMeta(chapters, provided) {
  const byNumber = new Map();
  for (const p of provided) {
    const k = normalizeChapterNumber(p.number);
    if (!k) continue;
    if (!byNumber.has(k)) byNumber.set(k, []);
    byNumber.get(k).push(p);
  }
  const rows = [];
  for (const [key, ch] of Object.entries(chapters)) {
    const options = byNumber.get(normalizeChapterNumber(key)) || [];
    const titles = [...new Set(options.map((o) => o.title).filter(Boolean))];
    const volumes = [...new Set(options.map((o) => o.volume).filter((v) => v !== '' && v != null).map(String))];
    if (!titles.length && !volumes.length) continue;
    const newTitle = titles[0] || '';
    const newVolume = volumes[0] || '';
    rows.push({
      key,
      currentTitle: ch.title || '',
      currentVolume: ch.volume == null ? '' : String(ch.volume),
      titles,
      volumes,
      newTitle,
      newVolume,
      ambiguous: titles.length > 1 || volumes.length > 1,
      useTitle: !!newTitle && !ch.title && titles.length === 1,
      useVolume: !!newVolume && (ch.volume === '' || ch.volume == null) && volumes.length === 1,
    });
  }
  const unmatched = [...byNumber.keys()].filter((k) => !Object.keys(chapters).some((c) => normalizeChapterNumber(c) === k));
  return { rows, unmatched };
}

export function applyChapterMeta(chapters, rows) {
  let changed = 0;
  for (const r of rows) {
    const ch = chapters[r.key];
    if (!ch) continue;
    if (r.useTitle && r.newTitle && ch.title !== r.newTitle) {
      ch.title = r.newTitle;
      changed++;
    }
    if (r.useVolume && r.newVolume !== '' && String(ch.volume) !== String(r.newVolume)) {
      ch.volume = r.newVolume;
      changed++;
    }
  }
  return changed;
}

// Accepts a title, a numeric MangaBaka id or a MangaBaka / MangaDex URL.
export function parseMetadataQuery(input) {
  const s = String(input || '').trim();
  let m = /mangabaka\.(?:org|dev)\/(?:series\/)?(\d+)/i.exec(s);
  if (m) return { provider: 'mangabaka', id: m[1] };
  m = /mangadex\.org\/(?:title|manga)\/([0-9a-f-]{36})/i.exec(s);
  if (m) return { provider: 'mangadex', id: m[1].toLowerCase() };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { provider: 'mangadex', id: s.toLowerCase() };
  if (/^\d+$/.test(s)) return { provider: 'mangabaka', id: s };
  return { query: s };
}
