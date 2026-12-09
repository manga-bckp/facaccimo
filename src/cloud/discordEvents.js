// Which kind of change a publish was, for per-event Discord preferences.

export const EVENT_LABELS = {
  newSeries: 'New manga published',
  newChapter: 'New chapter published',
  chapterUpdate: 'Chapter updated (pages, title, volume)',
  metadata: 'Metadata changed (title, description, cover…)',
  delete: 'Series deleted',
};

export const DEFAULT_PREFS = Object.freeze({
  enabled: true,
  events: { newSeries: true, newChapter: true, chapterUpdate: true, metadata: true, delete: true },
});

export function discordPrefs(settings) {
  const d = (settings && settings.discord) || {};
  return { enabled: d.enabled !== false, events: { ...DEFAULT_PREFS.events, ...(d.events || {}) } };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Events, most significant first, describing how `current` differs from `previous`.
export function classifyChange(previous, current) {
  if (!current) return previous ? ['delete'] : [];
  if (!previous) return ['newSeries'];
  const events = [];
  const pc = previous.chapters || {};
  const cc = current.chapters || {};
  if (Object.keys(cc).some((k) => !(k in pc))) events.push('newChapter');
  if (Object.keys(cc).some((k) => k in pc && !same(pc[k], cc[k]))) events.push('chapterUpdate');
  const meta = (j) => Object.fromEntries(Object.entries(j).filter(([k]) => k !== 'chapters'));
  if (!same(meta(previous), meta(current))) events.push('metadata');
  return events;
}

// The notification goes out when any of its events is enabled.
export function shouldNotify(events, prefs) {
  if (!prefs.enabled) return null;
  return events.find((e) => prefs.events[e]) || null;
}
