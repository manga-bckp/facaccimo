export const toList = (text) => String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);
export const toText = (list) => list.join('\n');

/**
 * Adds pages to a chapter's page list.
 * where: 'append' | 'insert' (before 1-based position) | 'replace' (pages starting at 1-based position)
 * Removing a page only removes the reference; stored images are never deleted.
 */
export function addPages(list, urls, where = 'append', position = list.length + 1) {
  const at = Math.min(Math.max(1, Math.floor(Number(position) || 1)), list.length + 1) - 1;
  if (where === 'insert') return [...list.slice(0, at), ...urls, ...list.slice(at)];
  if (where === 'replace') return [...list.slice(0, at), ...urls, ...list.slice(at + urls.length)];
  return [...list, ...urls];
}

export function movePage(list, from, to) {
  if (to < 0 || to >= list.length || from === to) return list;
  const out = list.slice();
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

export const removePage = (list, index) => list.filter((_, i) => i !== index);
