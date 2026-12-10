import { getJson } from '@/model/metaRequest';

const API = 'https://api.mangabaka.org';
const WEIGHT_ORDER = { core: 0, defining: 1, recurrent: 2, unweighted: 3, incidental: 4 };
const MAX_MERGE_HOPS = 3;

export default class MangaBaka {

  static search(query, limit = 6, page = 1, signal) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 6));
    const safePage = Math.max(1, Number(page) || 1);
    const url = API + '/v2/series/search?q=' + encodeURIComponent(query) +
        '&limit=' + safeLimit + '&page=' + safePage;
    return getJson('MangaBaka', url, { signal })
        .then(body => ({
          results: (Array.isArray(body.data) ? body.data : []).map(item => MangaBaka.toSummary(item)),
          total: (body.pagination && typeof body.pagination.count === 'number')
              ? body.pagination.count : (Array.isArray(body.data) ? body.data.length : 0)
        }));
  }

  // Follows merges to the series that replaced it.
  static async getSeries(id, signal) {
    for (let hop = 0; ; hop++) {
      const body = await getJson('MangaBaka', API + '/v2/series/' + encodeURIComponent(id) + '?schema=full', { signal });
      const data = body && body.data;
      if (!data) throw new Error('MangaBaka: series not found');
      if (data.state !== 'merged' || data.merged_with == null || hop >= MAX_MERGE_HOPS) return data;
      id = data.merged_with;
    }
  }

  // Everything MangaBaka knows, in the shape the field review expects.
  static toImport(series) {
    const main = MangaBaka.title(series);
    const titles = (Array.isArray(series.titles) ? series.titles : []).map(t => t && t.title).filter(t => typeof t === 'string' && t && t !== main);
    const coverUrl = MangaBaka.coverUrl(series.cover);
    const list = v => (Array.isArray(v) ? v.map(x => (x && typeof x === 'object' ? x.name : x)).filter(x => typeof x === 'string' && x) : []);
    return {
      title: main,
      altTitles: [...new Set(titles)],
      description: typeof series.description === 'string' ? series.description.trim() : '',
      author: list(series.authors).join(', '),
      artist: list(series.artists).join(', '),
      status: series.status || '',
      genres: MangaBaka.genres(series),
      tags: MangaBaka.tags(series),
      cover: coverUrl,
      ids: series.id ? { mangabaka: String(series.id) } : {}
    };
  }

  static toSummary(item) {
    return {
      id: item.id,
      title: MangaBaka.title(item),
      type: item.type || '',
      status: item.status || '',
      year: item.published && typeof item.published.start_date === 'string' && item.published.start_date.length >= 4
          ? item.published.start_date.slice(0, 4) : ''
    };
  }

  // Primary English title, falling back to any English title, then any primary one.
  static title(series) {
    const titles = Array.isArray(series.titles) ? series.titles.filter(t => t && typeof t === 'object') : [];
    const match = titles.find(t => t.language === 'en' && t.is_primary)
        || titles.find(t => t.language === 'en')
        || titles.find(t => t.is_primary)
        || titles[0];
    return match && typeof match.title === 'string' ? match.title : (match && match.title != null ? String(match.title) : '');
  }

  // Cover URLs are strings; older responses nested them in objects.
  static coverUrl(cover) {
    if (!cover || typeof cover !== 'object') return '';
    for (const v of [cover.raw, cover.x350, cover.x250, cover.x150]) {
      const url = typeof v === 'string' ? v : (v && (v.url || v.x3 || v.x2 || v.x1));
      if (typeof url === 'string' && /^https:\/\//.test(url)) return url;
    }
    return '';
  }

  static genres(series) {
    if (Array.isArray(series.genres) && series.genres.length) {
      return series.genres.map(g => (g && typeof g === 'object' ? g.name : g)).filter(g => typeof g === 'string' && g);
    }
    return (Array.isArray(series.tags) ? series.tags : [])
        .filter(tag => tag && tag.is_genre && tag.name && !tag.is_spoiler)
        .map(tag => tag.name);
  }

  static tags(series) {
    return (Array.isArray(series.tags) ? series.tags : [])
        .filter(tag => tag && tag.name && !tag.is_spoiler && !tag.is_genre)
        .sort((a, b) => {
          const wa = WEIGHT_ORDER[a.weight] === undefined ? 1 : WEIGHT_ORDER[a.weight];
          const wb = WEIGHT_ORDER[b.weight] === undefined ? 1 : WEIGHT_ORDER[b.weight];
          const na = a && a.name != null ? String(a.name) : '';
          const nb = b && b.name != null ? String(b.name) : '';
          return wa !== wb ? wa - wb : na.localeCompare(nb);
        })
        .map(tag => tag.name);
  }

  // Replaces any existing "Tags:" / "Status:" lines, keeps the rest of the text.
  static applyMeta(description, tags, status) {
    const kept = String(description || '')
        .split('\n')
        .filter(line => !/^\s*(tags|status)\s*:/i.test(line))
        .join('\n')
        .trim();
    const sanitize = (v) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim();
    const lines = [];
    if (status) {
      lines.push('Status: ' + sanitize(status));
    }
    if (tags && tags.length > 0) {
      lines.push('Tags: ' + tags.map(sanitize).join(', '));
    }
    if (lines.length === 0) {
      return kept;
    }
    return kept.length > 0 ? kept + '\n\n' + lines.join('\n') : lines.join('\n');
  }
}
