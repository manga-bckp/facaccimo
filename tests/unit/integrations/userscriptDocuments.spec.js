/**
 * Runs the real Tampermonkey userscript in jsdom with GM_* stubs.
 * @jest-environment jsdom
 */
const fs = require('fs');
const path = require('path');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../../integrations/cubari-userscript/facaccimo-private-images.user.js'), 'utf8');
const GW = 'https://facaccimo-backend-x.a.run.app';
const KEY = 'secret-reader-key-0123456789';
const ID = 'AbCdEfGhIjKlMnOp';

function load({ status = 200, signed = false } = {}) {
  const store = { gatewayUrl: GW, accessKey: KEY };
  const requests = [];
  global.GM_getValue = (k, d) => (k in store ? store[k] : d);
  global.GM_setValue = (k, v) => { store[k] = v; };
  global.GM_deleteValue = (k) => { delete store[k]; };
  global.GM_registerMenuCommand = () => {};
  global.GM_xmlhttpRequest = (opts) => {
    requests.push(opts);
    setTimeout(() => {
      if (opts.url.endsWith('/img-sign')) {
        if (!signed) return opts.onload({ status: 501, responseText: '{}', finalUrl: opts.url });
      }
      opts.onload({ status, response: new Blob(['img'], { type: 'image/jpeg' }), responseHeaders: 'content-type: image/jpeg\r\n', finalUrl: opts.url });
    }, 0);
  };
  global.unsafeWindow = window;
  let n = 0;
  URL.createObjectURL = () => `blob:test/${++n}`;
  URL.revokeObjectURL = () => {};
  window.Response = class {
    constructor(body, init) { this.body = body; this.status = init.status; this.ok = init.status === 200; this.headers = init.headers; }
    async blob() { return this.body; }
  };
  window.fetch = jest.fn(async () => 'original fetch');
  // eslint-disable-next-line no-new-func
  new Function(SOURCE)();
  return { requests, store };
}

const tick = () => new Promise((r) => setTimeout(r, 30));

describe('Cubari userscript', () => {
  it('loads document pages and private images through the sandbox with the key only to the gateway', async () => {
    const { requests } = load();
    const page = document.createElement('img');
    page.src = `${GW}/doc/${ID}/3`;
    const image = document.createElement('img');
    image.src = `${GW}/img/manga/Tusk/Ch%201/01.jpg`;
    const pub = document.createElement('img');
    pub.src = 'https://i.imgur.com/a.jpg';
    await tick();
    await tick();
    expect(page.src).toMatch(/^blob:test\//);
    expect(image.src).toMatch(/^blob:test\//);
    expect(pub.src).toBe('https://i.imgur.com/a.jpg');
    expect(requests.every((r) => new URL(r.url).origin === GW)).toBe(true);
    expect(requests.some((r) => r.url === `${GW}/doc/${ID}/3` && r.headers.Authorization === `Bearer ${KEY}`)).toBe(true);
    expect(requests.every((r) => r.anonymous === true && r.redirect === 'error')).toBe(true);
    // The key never appears in URLs, the DOM or page-visible globals.
    expect(requests.some((r) => r.url.includes(KEY))).toBe(false);
    expect(document.documentElement.outerHTML.includes(KEY)).toBe(false);
    expect(Object.keys(window).some((k) => typeof window[k] === 'string' && window[k].includes(KEY))).toBe(false);
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it('answers Cubari chapter downloads without throwing, so URLs never go to its public proxy', async () => {
    load({ status: 401 });
    const ok = await window.fetch(`${GW}/doc/${ID}/1`);
    expect(ok.status).toBe(401);
    expect(window.fetch).toBeDefined();
    load({ status: 200 });
    const r = await window.fetch(`${GW}/doc/${ID}/2`);
    expect(r.status).toBe(200);
    expect(r.headers['Content-Type']).toBe('image/jpeg');
    expect(await window.fetch('https://example.com/other.jpg')).toBe('original fetch');
  });

  it('ignores lookalike URLs on other origins', async () => {
    const { requests } = load();
    const img = document.createElement('img');
    img.src = `https://evil.example/doc/${ID}/1`;
    await tick();
    expect(img.src).toBe(`https://evil.example/doc/${ID}/1`);
    expect(requests.length).toBe(0);
  });
});
