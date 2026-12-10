// Logical chapter mappings over stored documents. A mapping never changes the
// stored file: it only says which pages, in which order, form which chapter.

// "1-5, 8, 10-" selects pages; a leading "!" excludes ("1-20, !13").
export function parseSelection(text, pageCount) {
  const include = [];
  const exclude = new Set();
  const parts = String(text || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.some((p) => !p.startsWith('!'))) for (let i = 1; i <= pageCount; i++) include.push(i);
  for (const raw of parts) {
    const neg = raw.startsWith('!');
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(neg ? raw.slice(1).trim() : raw);
    if (!m || (!m[1] && !m[3])) throw new Error(`Not a page or range: "${raw}"`);
    const a = Number(m[1] || 1);
    const b = m[2] ? Number(m[3] || pageCount) : a;
    if (a < 1 || b > pageCount || a > b) throw new Error(`Pages ${raw} are outside 1–${pageCount}`);
    for (let i = a; i <= b; i++) (neg ? exclude.add(i) : include.push(i));
  }
  return [...new Set(include)].filter((i) => !exclude.has(i));
}

// A document's default mapping: one chapter with every page in order.
export function defaultMapping(doc, chapter = {}) {
  return { documentId: doc.id, pageCount: doc.pageCount, order: Array.from({ length: doc.pageCount }, (_, i) => i + 1), excluded: [], splits: [], segments: [{ ...chapter }] };
}

// Pages in reading order with exclusions applied, split into segments.
// `splits` are positions in `order` after which a new chapter starts.
export function segmentPages(mapping) {
  const excluded = new Set(mapping.excluded);
  const cuts = [...new Set(mapping.splits)].filter((n) => n > 0 && n < mapping.order.length).sort((a, b) => a - b);
  const out = [];
  let start = 0;
  for (const cut of [...cuts, mapping.order.length]) {
    out.push(mapping.order.slice(start, cut).filter((p) => !excluded.has(p)));
    start = cut;
  }
  return out;
}

export function validateMapping(m) {
  const seen = new Set(m.order);
  if (m.order.length !== m.pageCount || seen.size !== m.pageCount || m.order.some((p) => !Number.isInteger(p) || p < 1 || p > m.pageCount)) {
    throw new Error('The page order must list every page exactly once');
  }
  if (m.segments.length !== segmentPages(m).length) throw new Error('Each split needs chapter details');
}

const ref = (id, page) => `doc:${id}/${page}`;
const chapterKeyOf = (c) => `${c.number ?? ''}|${c.volume || ''}|${c.group || ''}`;

// Turns document mappings into chapters and merges chapters that share a
// number, volume and group, so pages from several documents (or a document
// and a folder of images) can form one chapter. Order: as given.
export function chaptersFromMappings(mappings, existing = []) {
  const merged = new Map();
  const add = (c, own = false) => {
    const key = chapterKeyOf(c);
    // Existing chapters (folders) never merge with each other, only with document segments.
    if (own && merged.has(key)) {
      merged.set(Symbol('folder'), c);
      return;
    }
    if (c.number === null || c.number === undefined || c.number === '') {
      merged.set(Symbol('unnumbered'), c);
      return;
    }
    const prev = merged.get(key);
    if (prev) prev.pages = [...prev.pages, ...c.pages];
    else merged.set(key, { ...c, pages: [...c.pages] });
  };
  existing.forEach((c) => add(c, true));
  for (const m of mappings) {
    validateMapping(m);
    segmentPages(m).forEach((pages, i) => {
      const s = m.segments[i] || {};
      if (!pages.length) return;
      add({ folder: m.folder ? (i ? `${m.folder}#${i + 1}` : m.folder) : undefined, number: s.number ?? null, volume: s.volume || '', title: s.title || '', group: s.group || '', kind: 'chapter', include: true, notes: m.notes || [], document: m.documentId, pages: pages.map((p) => ref(m.documentId, p)) });
    });
  }
  return [...merged.values()];
}
