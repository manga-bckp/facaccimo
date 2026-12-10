import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsp, cspProblems, checkBackend, checkHosting } from '../smoke.mjs';

const BACKEND = 'https://api.example.run.app';
const AUTH = 'proj.firebaseapp.com';
const GOOD_CSP = `default-src 'self'; script-src 'self' https://apis.google.com; img-src 'self' blob: ${BACKEND} https://storage.googleapis.com; connect-src 'self' ${BACKEND} https://storage.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com; frame-src https://${AUTH};`;
const page = (csp, js = '/js/app.js') => `<meta http-equiv="Content-Security-Policy" content="${csp}"><script defer src="${js}"></script>`;

function fakeFetch(routes) {
  return async (url) => {
    const r = routes[url];
    if (!r) return new Response('{"error":"Not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
    return typeof r === 'function' ? r() : new Response(r.body, { status: r.status, headers: { 'content-type': r.type || 'application/json' } });
  };
}

const backendRoutes = (revision = 'rev-1') => ({
  [`${BACKEND}/health`]: { status: 200, body: JSON.stringify({ ok: true, revision }) },
  [`${BACKEND}/api/me`]: { status: 401, body: '{"error":"Missing ID token"}' },
  [`${BACKEND}/doc/AAAAAAAAAAAAAAAA/1`]: { status: 401, body: '{"error":"Unauthorized"}' },
});

test('backend smoke test accepts a healthy revision and application 401s', async () => {
  assert.equal(await checkBackend(BACKEND, { revision: 'rev-1', fetchImpl: fakeFetch(backendRoutes()) }), 'rev-1');
});

test('backend smoke test rejects the wrong revision and a platform 404 on /health', async () => {
  await assert.rejects(checkBackend(BACKEND, { revision: 'rev-2', fetchImpl: fakeFetch(backendRoutes()) }), /expected rev-2/);
  const platform = { ...backendRoutes(), [`${BACKEND}/health`]: { status: 404, type: 'text/html', body: '<html>Google</html>' } };
  await assert.rejects(checkBackend(BACKEND, { fetchImpl: fakeFetch(platform) }), /returned 404/);
});

test('backend smoke test requires the application, not the platform, to answer 401', async () => {
  const html401 = { ...backendRoutes(), [`${BACKEND}/api/me`]: { status: 401, type: 'text/html', body: '<html></html>' } };
  await assert.rejects(checkBackend(BACKEND, { fetchImpl: fakeFetch(html401) }), /application 401/);
});

test('CSP check reports what Google sign-in, the backend and storage need', () => {
  assert.deepEqual(cspProblems(parseCsp(page(GOOD_CSP)), { backend: BACKEND, authDomain: AUTH }), []);
  const old = "default-src 'self'; script-src 'self' 'unsafe-eval'; img-src 'self' data:; connect-src 'self'";
  const problems = cspProblems(parseCsp(page(old)), { backend: BACKEND, authDomain: AUTH });
  assert.ok(problems.includes('script-src is missing https://apis.google.com'));
  assert.ok(problems.includes(`frame-src is missing https://${AUTH}`));
  assert.ok(problems.includes('img-src is missing blob:'));
  assert.deepEqual(cspProblems(null, {}), ['index.html has no Content-Security-Policy']);
});

test('hosting smoke test checks the CSP, bundles and the Firebase auth handler', async () => {
  const H = 'https://site.web.app';
  const routes = {
    [`${H}/`]: { status: 200, type: 'text/html', body: page(GOOD_CSP) },
    [`${H}/js/app.js`]: { status: 200, type: 'text/javascript', body: 'const apiKey="AIzaPublicClientKey";' },
    [`https://${AUTH}/__/auth/handler`]: { status: 200, type: 'text/html', body: '<html></html>' },
  };
  await checkHosting(H, { backend: BACKEND, authDomain: AUTH, fetchImpl: fakeFetch(routes) });
  const leaked = { ...routes, [`${H}/js/app.js`]: { status: 200, type: 'text/javascript', body: 'x="ghp_' + 'a'.repeat(36) + '"' } };
  await assert.rejects(checkHosting(H, { backend: BACKEND, authDomain: AUTH, fetchImpl: fakeFetch(leaked) }), /looks like a credential/);
});
