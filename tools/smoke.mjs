import { pathToFileURL } from 'node:url';

// Post-deployment smoke tests. Read-only: no credentials, no writes.
//   node tools/smoke.mjs --backend <url> [--revision <name>]
//   node tools/smoke.mjs --hosting <url> --backend <url> --auth-domain <host>

const SECRET_PATTERNS = [/ghp_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/, /"private_key_id"\s*:/];

function fail(message) {
  throw new Error(message);
}

async function get(url, { attempts = 5, fetchImpl = fetch } = {}) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetchImpl(url, { redirect: 'manual', headers: { 'Cache-Control': 'no-cache' } });
      // A cold start or a revision still rolling out can briefly answer 5xx.
      if (res.status < 500 || i >= attempts) return res;
    } catch (e) {
      if (i >= attempts) throw e;
    }
    await new Promise((r) => setTimeout(r, Math.min(2000 * i, 8000)));
  }
}

export function parseCsp(html) {
  const m = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  if (!m) return null;
  const out = Object.create(null);
  for (const part of m[1].split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}

export function cspProblems(csp, { backend, authDomain }) {
  if (!csp) return ['index.html has no Content-Security-Policy'];
  const need = {
    'script-src': ['https://apis.google.com'],
    'frame-src': [`https://${authDomain}`],
    'connect-src': [backend, 'https://storage.googleapis.com', 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'],
    'img-src': [backend, 'https://storage.googleapis.com', 'blob:'],
  };
  const problems = [];
  for (const [directive, values] of Object.entries(need)) {
    for (const v of values) if (!(csp[directive] || []).includes(v)) problems.push(`${directive} is missing ${v}`);
  }
  if ((csp['script-src'] || []).includes("'unsafe-inline'")) problems.push("script-src allows 'unsafe-inline'");
  if (Object.values(csp).flat().some((v) => v === '*')) problems.push('CSP contains a wildcard source');
  return problems;
}

export async function checkBackend(backend, { revision, fetchImpl } = {}) {
  const health = await get(`${backend}/health`, { fetchImpl });
  if (health.status !== 200) fail(`/health returned ${health.status}`);
  const body = await health.json().catch(() => fail('/health did not return JSON'));
  if (body.ok !== true) fail('/health did not report ok');
  if (revision && body.revision !== revision) fail(`/health is served by ${body.revision}, expected ${revision}`);
  // Protected endpoints must answer with the application's own 401, not a platform page.
  for (const path of ['/api/me', '/doc/AAAAAAAAAAAAAAAA/1']) {
    const res = await get(backend + path, { fetchImpl });
    const type = res.headers.get('content-type') || '';
    if (res.status !== 401 || !type.includes('application/json')) fail(`${path} returned ${res.status} ${type}, expected an application 401`);
  }
  return body.revision;
}

export async function checkHosting(hosting, { backend, authDomain, fetchImpl } = {}) {
  const res = await get(`${hosting}/`, { fetchImpl });
  if (res.status !== 200) fail(`hosting returned ${res.status}`);
  const html = await res.text();
  const problems = cspProblems(parseCsp(html), { backend, authDomain });
  if (problems.length) fail(`CSP: ${problems.join('; ')}`);
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => new URL(m[1], `${hosting}/`).href);
  if (!scripts.length) fail('index.html references no scripts');
  for (const src of scripts) {
    const js = await get(src, { fetchImpl });
    if (js.status !== 200) fail(`${new URL(src).pathname} returned ${js.status}`);
    const text = await js.text();
    if (SECRET_PATTERNS.some((p) => p.test(text))) fail(`${new URL(src).pathname} contains something that looks like a credential`);
  }
  const handler = await get(`https://${authDomain}/__/auth/handler`, { fetchImpl });
  if (handler.status !== 200) fail(`Firebase auth handler returned ${handler.status}`);
}

function args(argv) {
  const out = Object.create(null);
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) fail(`bad argument ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

const origin = (u) => new URL(u).origin;

async function main() {
  const a = args(process.argv.slice(2));
  if (!a.backend) fail('--backend is required');
  if (a.hosting) {
    if (!a['auth-domain']) fail('--auth-domain is required with --hosting');
    await checkHosting(origin(a.hosting), { backend: origin(a.backend), authDomain: a['auth-domain'] });
    console.log(`hosting ok: ${origin(a.hosting)}`);
  } else {
    const rev = await checkBackend(origin(a.backend), { revision: a.revision });
    console.log(`backend ok: ${rev || 'revision unknown'}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`smoke test failed: ${e.message}`);
    process.exit(1);
  });
}
