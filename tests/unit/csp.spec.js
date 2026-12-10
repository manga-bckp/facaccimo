const fs = require('fs');
const path = require('path');
const { buildCsp } = require('../../csp.config');

const CLOUD = {
  VUE_APP_FIREBASE_API_KEY: 'public-key',
  VUE_APP_FIREBASE_AUTH_DOMAIN: 'facaccimo-and-imgs.firebaseapp.com',
  VUE_APP_FIREBASE_PROJECT_ID: 'facaccimo-and-imgs',
  VUE_APP_BACKEND_URL: 'https://facaccimo-backend-236455003296.us-east1.run.app/',
};

function directives(csp) {
  const out = Object.create(null);
  for (const part of csp.split(';').map((s) => s.trim()).filter(Boolean)) {
    const [name, ...values] = part.split(/\s+/);
    out[name] = values;
  }
  return out;
}

describe('production Content-Security-Policy', () => {
  const d = directives(buildCsp(CLOUD));

  it('allows Firebase Google sign-in (gapi script, auth iframe, token endpoints)', () => {
    expect(d['script-src']).toContain('https://apis.google.com');
    expect(d['frame-src']).toEqual(['https://facaccimo-and-imgs.firebaseapp.com']);
    expect(d['connect-src']).toEqual(expect.arrayContaining(['https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com']));
  });

  it('allows the backend, Cloud Storage uploads and signed URLs, and blob previews', () => {
    const backend = 'https://facaccimo-backend-236455003296.us-east1.run.app';
    expect(d['connect-src']).toEqual(expect.arrayContaining([backend, 'https://storage.googleapis.com']));
    expect(d['img-src']).toEqual(expect.arrayContaining([backend, 'https://storage.googleapis.com', 'blob:', 'data:']));
  });

  it('stays restrictive: no wildcards, inline scripts or plugins', () => {
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['script-src']).not.toContain("'unsafe-inline'");
    expect(Object.values(d).flat().filter((v) => v === '*' || v === 'https:')).toEqual([]);
    expect(d['object-src']).toEqual(["'none'"]);
  });

  it('allows MangaBaka cover previews in every build', () => {
    for (const env of [CLOUD, { VUE_APP_LOCAL_MODE: '1' }]) {
      expect(directives(buildCsp(env))['img-src']).toEqual(expect.arrayContaining(['https://images.mangabaka.dev', 'https://cdn.mangabaka.dev']));
    }
  });

  it('adds no Google or cloud origins to local builds', () => {
    const local = buildCsp({ VUE_APP_LOCAL_MODE: '1' });
    expect(local).not.toMatch(/googleapis|apis\.google|firebaseapp|run\.app/);
    expect(directives(local)['frame-src']).toEqual(["'none'"]);
  });

  it('derives the auth domain from the project when unset and rejects unsafe values', () => {
    expect(directives(buildCsp({ ...CLOUD, VUE_APP_FIREBASE_AUTH_DOMAIN: '' }))['frame-src']).toEqual(['https://facaccimo-and-imgs.firebaseapp.com']);
    expect(() => buildCsp({ ...CLOUD, VUE_APP_BACKEND_URL: 'http://backend.example' })).toThrow(/https/);
    expect(() => buildCsp({ ...CLOUD, VUE_APP_BACKEND_URL: 'https://a.example"; script-src *' })).toThrow();
  });

  it('is rendered into index.html from the build values', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');
    expect(html).toContain('content="<%= htmlWebpackPlugin.options.csp %>"');
    expect(fs.readFileSync(path.join(__dirname, '../../vue.config.js'), 'utf8')).toMatch(/csp = buildCsp\(process\.env\)/);
  });
});
