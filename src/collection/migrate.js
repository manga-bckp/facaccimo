// Plans the rewrite of existing series JSON from repository-hosted image URLs to
// private gateway URLs. The input JSON is never mutated, page order and all
// other properties are preserved, and a URL is only replaced when its image is
// confirmed present in cloud storage.

function decodePath(parts) {
  try {
    return parts.map((p) => decodeURIComponent(p)).join('/');
  } catch (e) {
    return null;
  }
}

// Returns { owner, repo, branch, path } for GitHub file URLs, else null.
export function parseGitHubImageUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const seg = u.pathname.split('/').slice(1);
  if (u.hostname === 'raw.githubusercontent.com' && seg.length >= 4) {
    let rest = seg.slice(2);
    if (rest[0] === 'refs' && rest[1] === 'heads') rest = rest.slice(2);
    const path = decodePath(rest.slice(1));
    return path ? { owner: seg[0], repo: seg[1], branch: rest[0], path } : null;
  }
  if (u.hostname === 'github.com' && seg.length >= 5 && (seg[2] === 'blob' || seg[2] === 'raw')) {
    if (seg[2] === 'blob' && u.searchParams.get('raw') !== 'true') return null;
    const path = decodePath(seg.slice(4));
    return path ? { owner: seg[0], repo: seg[1], branch: seg[3], path } : null;
  }
  return null;
}

export function gatewayUrl(base, objectPath) {
  return `${String(base).replace(/\/+$/, '')}/img/${objectPath.split('/').map(encodeURIComponent).join('/')}`;
}

// Reader URL of one page of a natively hosted archive or PDF.
export function documentPageUrl(base, documentId, page) {
  return `${String(base).replace(/\/+$/, '')}/doc/${encodeURIComponent(documentId)}/${page}`;
}

// Page references inside import plans: object paths, or "doc:<id>/<page>".
export function parseDocumentRef(ref) {
  const m = /^doc:([A-Za-z0-9_-]{16})\/(\d+)$/.exec(String(ref));
  return m ? { id: m[1], page: Number(m[2]) } : null;
}

export function documentIdFromUrl(base, url) {
  const prefix = `${String(base).replace(/\/+$/, '')}/doc/`;
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
  const m = /^([A-Za-z0-9_-]{16})\/(\d+)$/.exec(url.slice(prefix.length));
  return m ? { id: m[1], page: Number(m[2]) } : null;
}

export function objectPathFromGatewayUrl(base, url) {
  const prefix = `${String(base).replace(/\/+$/, '')}/img/`;
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
  return decodePath(url.slice(prefix.length).split('/'));
}

/**
 * @param series   parsed series JSON (Cubari format)
 * @param options.sources        [{ owner, repo }] image repositories to migrate (case-insensitive)
 * @param options.storagePrefix  e.g. 'manga/'
 * @param options.gatewayBase    backend origin
 * @param options.exists(path)   true when the object is uploaded and verified
 * @param options.select(chapterKey, group) optional filter for selective migration
 */
export function planMigration(series, { sources, storagePrefix, gatewayBase, exists, select = () => true }) {
  const wanted = new Set(sources.map((s) => `${s.owner}/${s.repo}`.toLowerCase()));
  const out = JSON.parse(JSON.stringify(series));
  const stats = { pages: 0, replaced: 0, alreadyMigrated: 0, missing: 0, external: 0, skipped: 0 };
  const changes = [];
  const missing = [];

  const rewrite = (url, where) => {
    if (typeof url !== 'string') return url;
    if (objectPathFromGatewayUrl(gatewayBase, url)) {
      stats.alreadyMigrated++;
      return url;
    }
    const gh = parseGitHubImageUrl(url);
    if (!gh || !wanted.has(`${gh.owner}/${gh.repo}`.toLowerCase())) {
      stats.external++;
      return url;
    }
    const objectPath = storagePrefix + gh.path;
    if (!exists(objectPath)) {
      stats.missing++;
      missing.push({ ...where, url, objectPath });
      return url;
    }
    const next = gatewayUrl(gatewayBase, objectPath);
    stats.replaced++;
    changes.push({ ...where, before: url, after: next });
    return next;
  };

  if (typeof out.cover === 'string' && out.cover) out.cover = rewrite(out.cover, { field: 'cover' });

  for (const [key, chapter] of Object.entries(out.chapters || {})) {
    if (!chapter || typeof chapter.groups !== 'object') continue;
    for (const [group, pages] of Object.entries(chapter.groups)) {
      if (!Array.isArray(pages)) continue;
      if (!select(key, group)) {
        stats.skipped += pages.length;
        continue;
      }
      chapter.groups[group] = pages.map((url, index) => {
        stats.pages++;
        return rewrite(url, { chapter: key, group, index });
      });
    }
  }
  return { json: out, stats, changes, missing };
}

// Collects every repository-hosted path a series references, for upload planning.
export function referencedRepoPaths(series, sources) {
  const wanted = new Set(sources.map((s) => `${s.owner}/${s.repo}`.toLowerCase()));
  const paths = new Set();
  const add = (url) => {
    const gh = parseGitHubImageUrl(url);
    if (gh && wanted.has(`${gh.owner}/${gh.repo}`.toLowerCase())) paths.add(gh.path);
  };
  if (series.cover) add(series.cover);
  for (const ch of Object.values(series.chapters || {})) {
    for (const pages of Object.values((ch && ch.groups) || {})) if (Array.isArray(pages)) pages.forEach(add);
  }
  return paths;
}
