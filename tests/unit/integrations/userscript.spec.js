import fs from 'fs';
import path from 'path';

const SOURCE = fs.readFileSync(path.join(__dirname, '../../../integrations/cubari-userscript/facaccimo-private-images.user.js'), 'utf8');
const GW = 'https://facaccimo-backend-236455003296.us-east1.run.app';
const KEY = 'test-access-key-1234567890';

function install({ store = { gatewayUrl: GW, accessKey: KEY }, respond, menu = {} } = {}) {
  const requests = [];
  const gm = {
    GM_getValue: (k, d) => (k in store ? store[k] : d),
    GM_setValue: (k, v) => { store[k] = v; },
    GM_deleteValue: (k) => { delete store[k]; },
    GM_registerMenuCommand: (name, fn) => { menu[name] = fn; },
    GM_xmlhttpRequest: (opts) => {
      requests.push(opts);
      Promise.resolve().then(() => respond(opts, requests.length));
    },
    unsafeWindow: window,
  };
  // eslint-disable-next-line no-new-func
  new Function(...Object.keys(gm), SOURCE)(...Object.values(gm));
  return { requests, store };
}

const flush = () => new Promise((r) => setTimeout(r, 60));

describe('Cubari userscript', () => {
  let originalSrc;
  let originalSetAttribute;
  let originalFetch;

  beforeAll(() => {
    originalSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    originalSetAttribute = Element.prototype.setAttribute;
    originalFetch = window.fetch;
  });

  afterEach(() => {
    Object.defineProperty(HTMLImageElement.prototype, 'src', originalSrc);
    Element.prototype.setAttribute = originalSetAttribute;
    window.fetch = originalFetch;
    document.body.innerHTML = '';
  });

  const signer = (opts) => {
    const { paths } = JSON.parse(opts.data);
    const urls = Object.fromEntries(paths.map((p) => [p, `https://storage.googleapis.com/kanashii-images/${encodeURI(p)}?X-Goog-Signature=abc`]));
    opts.onload({ status: 200, finalUrl: opts.url, responseText: JSON.stringify({ urls, expiresAt: new Date(Date.now() + 900000).toISOString() }) });
  };

  it('swaps gateway URLs for signed URLs, batching requests and sending the key only to the gateway', async () => {
    const { requests } = install({ respond: signer });
    const a = new Image();
    const b = new Image();
    a.src = `${GW}/img/manga/Java%20Bonds/Bond1/03.jpg`;
    b.setAttribute('src', `${GW}/img/manga/Java%20Bonds/Bond1/04.jpg`);
    const external = new Image();
    external.src = 'https://drive.usercontent.google.com/download?id=abc';
    await flush();
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`${GW}/img-sign`);
    expect(requests[0].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(requests[0].redirect).toBe('error');
    expect(requests[0].anonymous).toBe(true);
    expect(JSON.parse(requests[0].data).paths).toEqual(['manga/Java Bonds/Bond1/03.jpg', 'manga/Java Bonds/Bond1/04.jpg']);
    expect(a.src).toContain('storage.googleapis.com');
    expect(b.src).toContain('storage.googleapis.com');
    expect(external.src).toBe('https://drive.usercontent.google.com/download?id=abc');
    expect(a.src).not.toContain(KEY);
  });

  it('rewrites server-rendered and innerHTML images', async () => {
    install({ respond: signer });
    document.body.innerHTML = `<picture><source srcset="${GW}/img/manga/T/cover.webp"><img src="${GW}/img/manga/T/cover.jpg"></picture>`;
    await flush();
    expect(document.querySelector('img').src).toContain('storage.googleapis.com');
    expect(document.querySelector('source').getAttribute('srcset')).toContain('storage.googleapis.com');
  });

  it('does not let a late result overwrite a newer src', async () => {
    install({ respond: (o) => setTimeout(() => signer(o), 30) });
    const img = new Image();
    img.src = `${GW}/img/manga/A/1.jpg`;
    img.src = 'https://example.org/other.jpg';
    await flush();
    await flush();
    expect(img.src).toBe('https://example.org/other.jpg');
  });

  it('marks images as failed when the key is rejected', async () => {
    install({ respond: (o) => o.onload({ status: 401, finalUrl: o.url, responseText: '' }) });
    const img = new Image();
    img.src = `${GW}/img/manga/A/1.jpg`;
    await flush();
    expect(img.src).toBe('data:,');
  });

  it('refuses gateway responses that were redirected elsewhere', async () => {
    install({ respond: (o) => o.onload({ status: 200, finalUrl: 'https://evil.example/', responseText: '{}' }) });
    const img = new Image();
    img.src = `${GW}/img/manga/A/1.jpg`;
    await flush();
    expect(img.src).toBe('data:,');
  });

  it('ignores http gateways and does nothing without configuration', async () => {
    const { requests } = install({ store: { gatewayUrl: 'http://insecure.example', accessKey: KEY }, respond: signer });
    const img = new Image();
    img.src = 'http://insecure.example/img/manga/A/1.jpg';
    await flush();
    expect(requests).toHaveLength(0);
    expect(img.src).toBe('http://insecure.example/img/manga/A/1.jpg');
  });

  it('falls back to blob URLs when signed URLs are disabled and evicts old ones', async () => {
    let made = 0;
    let revoked = 0;
    URL.createObjectURL = () => `blob:test/${++made}`;
    URL.revokeObjectURL = () => { revoked++; };
    install({
      respond: (o) => {
        if (o.url.endsWith('/img-sign')) return o.onload({ status: 501, finalUrl: o.url, responseText: '' });
        o.onload({ status: 200, finalUrl: o.url, response: new Blob(['x'], { type: 'image/jpeg' }) });
      },
    });
    const imgs = [];
    let clock = Date.now();
    const now = jest.spyOn(Date, 'now').mockImplementation(() => (clock += 11000)); // pages read over time
    for (let i = 0; i < 205; i++) {
      const img = new Image();
      img.src = `${GW}/img/manga/A/${i}.jpg`;
      imgs.push(img);
      if (i % 50 === 0 || i === 204) await flush();
    }
    for (let i = 0; i < 10 && !imgs[204].src.startsWith('blob:'); i++) await flush();
    now.mockRestore();
    expect(imgs[204].src).toMatch(/^blob:test\//);
    expect(revoked).toBe(5);
  }, 20000);

  it('Test connection checks /health, which Cloud Run serves (it reserves /healthz)', async () => {
    const menu = {};
    const alerts = [];
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation((m) => alerts.push(m));
    const { requests } = install({
      menu,
      respond: (opts) => opts.onload({ status: opts.url.endsWith('/health') ? 200 : 501, finalUrl: opts.url, responseText: '{}' }),
    });
    await menu['Test connection']();
    alertSpy.mockRestore();
    expect(requests[0].url).toBe(`${GW}/health`);
    expect(requests[0].headers && requests[0].headers.Authorization).toBeUndefined();
    expect(alerts[0]).toMatch(/^Gateway reachable, key accepted/);
  });
});
