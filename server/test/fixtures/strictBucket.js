'use strict';

const crypto = require('node:crypto');
const { Readable } = require('node:stream');

// Generation-aware bucket: preconditions fail with 412 like Cloud Storage.
function strictBucket() {
  const objects = new Map();
  let gen = 100;
  const fail = { delete: 0 };
  const md5 = (b) => crypto.createHash('md5').update(b).digest('base64');
  const put = (name, body, contentType = 'image/jpeg') => {
    const g = String(++gen);
    objects.set(name, { body, meta: { contentType, size: String(body.length), md5Hash: md5(body), generation: g, updated: new Date(gen * 1000).toISOString() } });
    return g;
  };
  const pre = (name, opts) => {
    const want = opts && opts.ifGenerationMatch;
    if (want === undefined) return;
    const cur = objects.get(name);
    if (String(want) === '0' ? !!cur : !cur || cur.meta.generation !== String(want)) throw Object.assign(new Error('412'), { code: 412 });
  };
  const nf = () => Object.assign(new Error('nf'), { code: 404 });
  const file = (name) => ({
    name,
    async getMetadata() {
      if (!objects.has(name)) throw nf();
      return [{ ...objects.get(name).meta }];
    },
    createReadStream: () => Readable.from([objects.get(name).body]),
    async getSignedUrl() {
      if (!objects.has(name)) throw nf();
      return [`https://storage.example/${encodeURIComponent(name)}?sig`];
    },
    async copy(dest, { preconditionOpts: p = {} } = {}) {
      const src = objects.get(name);
      if (!src) throw nf();
      if (p.ifSourceGenerationMatch && src.meta.generation !== String(p.ifSourceGenerationMatch)) throw Object.assign(new Error('412'), { code: 412 });
      pre(dest.name, p);
      put(dest.name, src.body, src.meta.contentType);
    },
    async delete(opts) {
      if (fail.delete > 0) {
        fail.delete--;
        throw new Error('network');
      }
      if (!objects.has(name)) throw nf();
      pre(name, opts);
      objects.delete(name);
    },
    async save(body, { contentType, preconditionOpts } = {}) {
      pre(name, preconditionOpts);
      put(name, Buffer.from(body), contentType);
    },
  });
  return {
    objects,
    put,
    fail,
    file,
    async getFiles({ prefix, delimiter, maxResults = 1000, pageToken }) {
      const names = [...objects.keys()].filter((n) => n.startsWith(prefix)).sort();
      const start = pageToken ? Number(pageToken) : 0;
      const folders = new Set();
      const files = [];
      let i = start;
      for (; i < names.length && files.length < maxResults; i++) {
        const rest = names[i].slice(prefix.length);
        if (delimiter && rest.includes('/')) folders.add(prefix + rest.split('/')[0] + '/');
        else files.push({ name: names[i], metadata: objects.get(names[i]).meta });
      }
      return [files, i < names.length ? { pageToken: String(i) } : null, { prefixes: [...folders] }];
    },
  };
}

module.exports = { strictBucket };
