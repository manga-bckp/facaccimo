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

function load({ status = 200, signed = false, size = 0, cacheMb } = {}) {
  const store = { gatewayUrl: GW, accessKey: KEY, ...(cacheMb ? { cacheMb } : {}) };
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
      opts.onload({ status, response: size ? { size, type: 'image/jpeg' } : new Blob(['img'], { type: 'image/jpeg' }), responseHeaders: 'content-type: image/jpeg\r\n', finalUrl: opts.url });
    }, 0);
  };
  global.unsafeWindow = window;
  let n = 0;
  URL.createObjectURL = () => `blob:test/${++n}`;
  URL.revokeObjectURL = (u) => { revoked.push(u); };
  window.Response = class {
    constructor(body, init) { this.body = body; this.status = init.status; this.ok = init.status === 200; this.headers = init.headers; }
    async blob() { return this.body; }
  };
  window.fetch = jest.fn(async () => 'original fetch');
  // eslint-disable-next-line no-new-func
  new Function(SOURCE)();
  return { requests, store };
}

const revoked = [];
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

  it('bounds the cache by bytes and never revokes a page that is still displayed', async () => {
    revoked.length = 0;
    document.body.innerHTML = '';
    load({ size: 10 * 1048576, cacheMb: 32 }); // 10 MiB pages, 32 MiB budget
    const shown = document.createElement('img');
    document.body.appendChild(shown);
    shown.src = `${GW}/doc/${ID}/1`;
    await tick();
    const shownUrl = shown.src;
    let clock = Date.now();
    const now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    for (let n = 2; n <= 8; n++) {
      clock += 11000; // a reader moving on, page after page
      const img = new Image();
      img.src = `${GW}/doc/${ID}/${n}`;
      await tick();
    }
    now.mockRestore();
    expect(revoked).not.toContain(shownUrl);
    expect(revoked.length).toBeGreaterThanOrEqual(4); // at most ~3 pages kept besides the shown one
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    expect(revoked).not.toContain(shownUrl);
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    expect(revoked).toContain(shownUrl);
  });

  it('never revokes a page just downloaded, even when every other cached page is on screen', async () => {
    revoked.length = 0;
    document.body.innerHTML = '';
    load({ size: 12 * 1048576, cacheMb: 32 });
    const shown = [];
    for (let n = 1; n <= 3; n++) {
      const img = document.createElement('img');
      document.body.appendChild(img);
      img.src = `${GW}/doc/${ID}/${n}`;
      await tick();
      shown.push(img);
    }
    const next = new Image();
    next.src = `${GW}/doc/${ID}/4`; // over budget; all older pages are displayed
    await tick();
    expect(next.src).toMatch(/^blob:/);
    expect(revoked).not.toContain(next.src);
    expect(shown.some((i) => revoked.includes(i.src))).toBe(false);
  });
});
