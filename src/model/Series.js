import Chapter from "@/model/Chapter";

const KNOWN = new Set(['title', 'description', 'artist', 'author', 'cover', 'chapters']);

export default class Series {
  title;
  description;
  artist;
  author;
  cover;
  chapters;

  constructor(title, description, artist, author, cover, chapters) {
    this.title = title || '';
    this.description = description || '';
    this.artist = artist || '';
    this.author = author || '';
    this.cover = cover || '';
    this.chapters = chapters && typeof chapters === 'object' ? chapters : {};
  }

  static fromJson(o) {
    if (!o || typeof o !== 'object') return new Series();
    const series = new Series(o.title, o.description, o.artist, o.author, o.cover, Chapter.fromJson(o.chapters));
    // Properties Facaccimo does not edit (other tools' fields, `facaccimo`
    // metadata) are kept so saving never drops them.
    for (const key of Object.keys(o)) {
      if (KNOWN.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      series[key] = JSON.parse(JSON.stringify(o[key]));
    }
    return series;
  }
}