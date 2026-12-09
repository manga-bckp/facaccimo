'use strict';

const crypto = require('crypto');

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);

const EXTENSION_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
};

// Repository metadata, OS litter and anything hidden never belong in the image store.
const EXCLUDED_SEGMENTS = new Set(['.git', '.github', 'thumbs.db', 'desktop.ini', '.ds_store', '__macosx']);

function excludedPath(path) {
  return path.split('/').some((seg) => {
    const s = seg.toLowerCase();
    return EXCLUDED_SEGMENTS.has(s) || s.startsWith('.') || s.startsWith('~$');
  });
}

function typeForName(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? EXTENSION_TYPES[m[1].toLowerCase()] || null : null;
}

// Identifies an image from its first bytes; user-declared MIME types are not trusted.
function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 6).toString('latin1') === 'GIF87a' || buf.slice(0, 6).toString('latin1') === 'GIF89a') return 'image/gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.slice(4, 8).toString('latin1') === 'ftyp') {
    const brand = buf.slice(8, 12).toString('latin1');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return null;
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

// Hashing first makes the comparison length-independent, so it is constant time.
function matchesAnyKey(candidate, keys) {
  if (!candidate || !keys.length) return false;
  const c = digest(candidate);
  let ok = false;
  for (const key of keys) {
    if (crypto.timingSafeEqual(c, digest(key))) ok = true;
  }
  return ok;
}

function bearer(req) {
  const header = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  return m ? m[1].trim() : '';
}

// Validates an object path relative to the bucket and confines it to `prefix`.
// Returns the normalized path or null.
function safeObjectPath(path, prefix) {
  if (typeof path !== 'string') return null;
  if (!path || Buffer.byteLength(path, 'utf8') > 1024) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return null;
  if (path.startsWith('/')) return null;
  const segments = path.split('/');
  const isFolder = path.endsWith('/');
  const parts = isFolder ? segments.slice(0, -1) : segments;
  if (parts.some((s) => s === '' || s === '.' || s === '..')) return null;
  if (!path.startsWith(prefix)) return null;
  return path;
}

// Fixed-window counter of failed authentications per client.
class FailureLimiter {
  constructor(limitPerMinute, now = () => Date.now()) {
    this.limit = limitPerMinute;
    this.now = now;
    this.windows = new Map();
  }

  key(req) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return fwd || (req.socket && req.socket.remoteAddress) || 'unknown';
  }

  blocked(req) {
    const entry = this.windows.get(this.key(req));
    return !!entry && entry.start + 60000 > this.now() && entry.count >= this.limit;
  }

  fail(req) {
    const k = this.key(req);
    const now = this.now();
    const entry = this.windows.get(k);
    if (!entry || entry.start + 60000 <= now) {
      this.windows.set(k, { start: now, count: 1 });
    } else {
      entry.count += 1;
    }
    if (this.windows.size > 10000) {
      for (const [key, e] of this.windows) {
        if (e.start + 60000 <= now) this.windows.delete(key);
      }
    }
  }
}

module.exports = { IMAGE_TYPES, excludedPath, typeForName, sniffImageType, matchesAnyKey, bearer, safeObjectPath, FailureLimiter };
