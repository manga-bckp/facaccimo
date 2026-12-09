import { getJson } from "@/model/metaRequest";

const HEADERS = { 'User-Agent': 'facaccimo/1.0 (local tool)' };

export default class MangaDex {

  static API = 'https://api.mangadex.org';

  static async search(query, limit = 6, signal) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 6));
    const url = MangaDex.API + '/manga?title=' + encodeURIComponent(query) +
        '&limit=' + safeLimit + '&includes[]=cover_art';
    const body = await getJson('MangaDex', url, { headers: HEADERS, signal });
    return (Array.isArray(body && body.data) ? body.data : []).map(item => MangaDex.toSummary(item));
  }

  static async getSeries(id, signal) {
    const url = MangaDex.API + '/manga/' + encodeURIComponent(id) + '?includes[]=author&includes[]=artist&includes[]=cover_art';
    const body = await getJson('MangaDex', url, { headers: HEADERS, signal });
    if (!body || !body.data) throw new Error('MangaDex: series not found');
    return body.data;
  }

  static toImport(item) {
    const attr = item.attributes || {};
    const main = MangaDex.title(item);
    const alt = (Array.isArray(attr.altTitles) ? attr.altTitles : []).flatMap(t => Object.values(t || {})).filter(t => typeof t === 'string' && t && t !== main);
    const names = type => (item.relationships || []).filter(r => r.type === type && r.attributes && r.attributes.name).map(r => r.attributes.name);
    const tags = (Array.isArray(attr.tags) ? attr.tags : []).map(t => ({ group: t.attributes && t.attributes.group, name: t.attributes && t.attributes.name && (t.attributes.name.en || Object.values(t.attributes.name)[0]) })).filter(t => t.name);
    const desc = attr.description && typeof attr.description === 'object' ? (attr.description.en || Object.values(attr.description)[0] || '') : '';
    return {
      title: main,
      altTitles: [...new Set(alt)],
      description: String(desc).trim(),
      author: [...new Set(names('author'))].join(', '),
      artist: [...new Set(names('artist'))].join(', '),
      status: attr.status || '',
      genres: tags.filter(t => t.group === 'genre').map(t => t.name),
      tags: tags.filter(t => t.group !== 'genre').map(t => t.name),
      cover: MangaDex.toSummary(item).coverUrl || '',
      ids: { mangadex: item.id }
    };
  }

  // All chapter entries, keeping every release so the review can show choices.
  static async getChapters(mangaId, signal, { allReleases = false } = {}) {
    const all = [];
    let offset = 0;
    let total = Infinity;
    let guard = 0;
    const safeId = encodeURIComponent(mangaId);
    while (offset < total && guard < 1000) {
      guard++;
      const url = MangaDex.API + '/manga/' + safeId + '/feed?includeUnavailable=1' +
          '&limit=500&offset=' + offset + '&order[chapter]=asc';
      const body = await getJson('MangaDex', url, { headers: HEADERS, signal });
      const data = Array.isArray(body && body.data) ? body.data : [];
      all.push(...data);
      if (body && typeof body.total === 'number') {
        total = body.total;
      }
      const nextOffset = offset + data.length;
      if (data.length === 0 || nextOffset === offset) break;
      offset = nextOffset;
      if (offset >= total) break;
    }
    const toEntry = (ch) => {
      const attr = ch.attributes;
      const publishAt = attr.publishAt || attr.readableAt || '';
      const t = publishAt ? new Date(publishAt).getTime() : NaN;
      return { number: attr.chapter, title: attr.title || '', volume: attr.volume || '', lastUpdated: Number.isFinite(t) ? Math.floor(t / 1000) + '' : '', language: attr.translatedLanguage || '' };
    };
    if (allReleases) {
      // Every English release (or every release when a number has no English one).
      const valid = all.filter(ch => ch && ch.attributes && ch.attributes.chapter !== null && ch.attributes.chapter !== undefined && ch.attributes.chapter !== '');
      const english = new Set(valid.filter(ch => ch.attributes.translatedLanguage === 'en').map(ch => String(ch.attributes.chapter)));
      return valid.filter(ch => ch.attributes.translatedLanguage === 'en' || !english.has(String(ch.attributes.chapter))).map(toEntry);
    }
    // Deduplicate by chapter number, preferring English
    const byNumber = Object.create(null);
    for (const ch of all) {
      if (!ch || !ch.attributes || typeof ch.attributes !== 'object') continue;
      const attr = ch.attributes;
      const num = attr.chapter;
      if (num === null || num === undefined || num === '') continue;
      const key = String(num);
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (!byNumber[key]) {
        byNumber[key] = ch;
      } else if (attr.translatedLanguage === 'en' && byNumber[key].attributes && byNumber[key].attributes.translatedLanguage !== 'en') {
        byNumber[key] = ch;
      }
    }
    return Object.values(byNumber).map(toEntry);
  }

  static toSummary(item) {
    const title = MangaDex.title(item);
    const coverRel = (item.relationships || []).find(r => r.type === 'cover_art');
    const fileName = coverRel && coverRel.attributes ? coverRel.attributes.fileName : null;
    const mangaId = item.id;
    const coverUrl = fileName
        ? 'https://uploads.mangadex.org/covers/' + encodeURIComponent(mangaId) + '/' + encodeURIComponent(fileName)
        : null;
    return {
      id: mangaId,
      title: title,
      status: (item.attributes && item.attributes.status) || '',
      year: (item.attributes && item.attributes.year) || '',
      coverUrl: coverUrl
    };
  }

  static title(item) {
    const titles = item.attributes && item.attributes.title;
    if (!titles) return '';
    return titles.en || titles['ja-ro'] || Object.values(titles)[0] || '';
  }
}
