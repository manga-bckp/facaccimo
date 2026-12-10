'use strict';

const { Readable, Transform } = require('stream');

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const GIT_SERVICES = new Set(['git-upload-pack', 'git-receive-pack']);
const MAX_PUSH_BYTES = 100 * 1024 * 1024;

class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseRepo(fullName) {
  const [owner, repo, extra] = String(fullName || '').split('/');
  if (extra !== undefined || !OWNER_RE.test(owner || '') || !REPO_RE.test(repo || '') || repo === '.' || repo === '..') {
    throw new GitHubError(400, 'Invalid repository name');
  }
  return { owner, repo };
}

// GitHub access with the owner's stored PAT. The PAT never leaves this module:
// responses carry only derived, non-secret data.
function createGitHub({ store, fetchImpl = fetch, now = () => Date.now() }) {
  const permissionCache = new Map();

  async function credential() {
    const saved = await store.read();
    if (!saved || !saved.pat) throw new GitHubError(412, 'No GitHub token is saved');
    return saved;
  }

  async function call(pat, method, path, body) {
    const res = await fetchImpl('https://api.github.com' + path, {
      method,
      redirect: 'error',
      headers: {
        Authorization: `token ${pat}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'facaccimo-backend',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (res.status === 401) throw new GitHubError(401, 'GitHub rejected the saved token (expired or revoked)');
    if (!res.ok) throw new GitHubError(res.status === 404 ? 404 : 502, (data && data.message) || `GitHub request failed (${res.status})`);
    return { data, headers: res.headers };
  }

  async function api(method, path, body) {
    const { pat } = await credential();
    return (await call(pat, method, path, body)).data;
  }

  async function validate(username, pat) {
    if (!OWNER_RE.test(username || '')) throw new GitHubError(400, 'Invalid GitHub username');
    if (typeof pat !== 'string' || pat.length < 20 || pat.length > 255 || /\s/.test(pat)) {
      throw new GitHubError(400, 'Token format is invalid');
    }
    let result;
    try {
      result = await call(pat, 'GET', '/user');
    } catch (e) {
      if (e.status === 401) throw new GitHubError(400, 'GitHub rejected this token');
      throw e;
    }
    if (String(result.data.login).toLowerCase() !== username.toLowerCase()) {
      throw new GitHubError(400, `Token belongs to "${result.data.login}", not "${username}"`);
    }
    return { login: result.data.login, scopes: result.headers.get('x-oauth-scopes') || null };
  }

  async function canAccess(owner, repo, write) {
    const key = `${owner}/${repo}`.toLowerCase();
    const hit = permissionCache.get(key);
    let perms = hit && now() - hit.at < 5 * 60 * 1000 ? hit.perms : null;
    if (!perms) {
      const data = await api('GET', `/repos/${owner}/${repo}`);
      perms = data.permissions || {};
      permissionCache.set(key, { perms, at: now() });
    }
    return write ? !!perms.push : !!perms.pull;
  }

  const routes = [
    ['GET', '/api/github/status', async () => {
      const saved = await store.read();
      if (!saved || !saved.pat) return { saved: false };
      try {
        const v = await validate(saved.username, saved.pat);
        return { saved: true, valid: true, username: saved.username, login: v.login, scopes: v.scopes, savedAt: saved.savedAt };
      } catch (e) {
        return { saved: true, valid: false, username: saved.username, savedAt: saved.savedAt, error: e.message };
      }
    }],
    ['PUT', '/api/github/credential', async ({ body, claims }) => {
      const b = await body();
      // Validation happens before anything is stored, so a bad replacement keeps the old token.
      const v = await validate(b.username, b.pat);
      await store.write({ username: v.login, pat: b.pat, savedAt: new Date(now()).toISOString(), uid: claims.uid });
      permissionCache.clear();
      return { saved: true, valid: true, username: v.login, scopes: v.scopes };
    }],
    ['DELETE', '/api/github/credential', async () => {
      await store.clear();
      permissionCache.clear();
      return { saved: false };
    }],
    ['GET', '/api/github/repos', async ({ url }) => {
      const page = Math.max(1, Math.min(Number(url.searchParams.get('page')) || 1, 100));
      const data = await api('GET', `/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
      return {
        repos: data.map((r) => ({
          fullName: r.full_name,
          private: r.private,
          defaultBranch: r.default_branch,
          canPush: !!(r.permissions && r.permissions.push),
          updatedAt: r.updated_at,
        })),
        hasMore: data.length === 100,
      };
    }],
    ['POST', '/api/github/repos', async ({ body }) => {
      const b = await body();
      if (!REPO_RE.test(b.name || '')) throw new GitHubError(400, 'Invalid repository name');
      const r = await api('POST', '/user/repos', { name: b.name, private: !!b.private, auto_init: true });
      return { fullName: r.full_name, defaultBranch: r.default_branch, private: r.private };
    }],
    ['GET', '/api/github/email', async () => {
      try {
        const emails = await api('GET', '/user/emails');
        const primary = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
        if (primary) return { email: primary.email };
      } catch (e) {
        // Tokens without the "Email addresses" permission get 404 here.
        if (!(e instanceof GitHubError) || e.status !== 404) throw e;
      }
      const user = await api('GET', '/user');
      return { email: user && user.id && user.login ? `${user.id}+${user.login}@users.noreply.github.com` : null };
    }],
    ['GET', '/api/github/branches', async ({ url }) => {
      const { owner, repo } = parseRepo(url.searchParams.get('repo'));
      const data = await api('GET', `/repos/${owner}/${repo}/branches?per_page=100`);
      return { branches: data.map((b) => b.name) };
    }],
    ['GET', '/api/github/topics', async ({ url }) => {
      const { owner, repo } = parseRepo(url.searchParams.get('repo'));
      return { names: (await api('GET', `/repos/${owner}/${repo}/topics`)).names };
    }],
    ['PUT', '/api/github/topics', async ({ body }) => {
      const b = await body();
      const { owner, repo } = parseRepo(b.repo);
      const names = Array.isArray(b.names) ? b.names.filter((n) => /^[a-z0-9][a-z0-9-]{0,49}$/.test(n)).slice(0, 20) : [];
      return { names: (await api('PUT', `/repos/${owner}/${repo}/topics`, { names })).names };
    }],
  ];

  // Relays git smart-HTTP for one repository the token can access. Only the three
  // git endpoints are reachable; this is not a general proxy.
  async function relay(req, res, path, search) {
    const m = /^\/git\/([^/]+)\/([^/]+?)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(path);
    if (!m) throw new GitHubError(404, 'Not found');
    const { owner, repo } = parseRepo(`${m[1]}/${m[2]}`);
    const endpoint = m[3];
    const params = new URLSearchParams(search);
    let service;
    if (endpoint === 'info/refs') {
      if (req.method !== 'GET') throw new GitHubError(405, 'Method not allowed');
      service = params.get('service');
      if (!GIT_SERVICES.has(service)) throw new GitHubError(400, 'Unsupported git service');
    } else {
      if (req.method !== 'POST') throw new GitHubError(405, 'Method not allowed');
      service = endpoint;
    }
    if (!(await canAccess(owner, repo, service === 'git-receive-pack'))) {
      throw new GitHubError(403, 'The saved token cannot access this repository');
    }
    const { username, pat } = await credential();

    let body;
    if (req.method === 'POST') {
      let seen = 0;
      const limiter = new Transform({
        transform(chunk, enc, cb) {
          seen += chunk.length;
          if (seen > MAX_PUSH_BYTES) return cb(new GitHubError(413, 'Push too large'));
          cb(null, chunk);
        },
      });
      body = Readable.toWeb(req.pipe(limiter));
    }
    const upstream = await fetchImpl(
      `https://github.com/${owner}/${repo}.git/${endpoint}${endpoint === 'info/refs' ? `?service=${service}` : ''}`,
      {
        method: req.method,
        redirect: 'manual',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${username}:${pat}`).toString('base64'),
          'User-Agent': 'git/facaccimo-backend',
          ...(req.headers['content-type'] ? { 'Content-Type': req.headers['content-type'] } : {}),
          ...(req.headers.accept ? { Accept: req.headers.accept } : {}),
          ...(req.headers['git-protocol'] ? { 'Git-Protocol': req.headers['git-protocol'] } : {}),
        },
        body,
        duplex: body ? 'half' : undefined,
      }
    );
    if (upstream.status >= 300 && upstream.status < 400) throw new GitHubError(502, 'GitHub redirected the request');
    if (upstream.status === 401) throw new GitHubError(401, 'GitHub rejected the saved token (expired or revoked)');
    return upstream;
  }

  return { routes, relay, validate };
}

module.exports = { createGitHub, GitHubError, parseRepo };
