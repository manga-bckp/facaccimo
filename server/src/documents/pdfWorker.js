'use strict';

// Runs in a worker thread with its own memory limit, so a malicious or huge
// PDF can only kill this worker. PDF.js is used without scripting, without
// network access and without eval; external resources are never fetched.

const { parentPort, workerData } = require('worker_threads');
const path = require('path');

const limits = workerData.limits;
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g, '/');
let pdfjs = null;
const docs = new Map(); // key -> { pdf, lib }
const MAX_OPEN = 2;

async function lib() {
  if (!pdfjs) pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}

async function open(key, data, password) {
  if (docs.has(key)) {
    const d = docs.get(key);
    docs.delete(key);
    docs.set(key, d);
    return d;
  }
  const { getDocument } = await lib();
  const task = getDocument({
    data: new Uint8Array(data),
    password: password || undefined,
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    standardFontDataUrl: pdfjsRoot + '/standard_fonts/',
    cMapUrl: pdfjsRoot + '/cmaps/',
    cMapPacked: true,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (e) {
    if (e && e.name === 'PasswordException') throw Object.assign(new Error('The PDF is password protected'), { user: true });
    throw Object.assign(new Error('Unreadable or corrupt PDF'), { user: true });
  }
  if (pdf.numPages > limits.maxPdfPages) throw Object.assign(new Error(`The PDF has ${pdf.numPages} pages; the limit is ${limits.maxPdfPages}`), { user: true });
  let pdfLib = null;
  try {
    pdfLib = await require('pdf-lib').PDFDocument.load(data, { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: false });
  } catch (e) {
    pdfLib = null; // direct extraction unavailable; pages are rendered
  }
  const d = { pdf, pdfLib };
  docs.set(key, d);
  while (docs.size > MAX_OPEN) {
    const [old, v] = docs.entries().next().value;
    docs.delete(old);
    v.pdf.destroy();
  }
  return d;
}

// A page qualifies for direct extraction when the only thing drawn is one
// JPEG image covering the whole visible page, without rotation, masks or a
// colour space that would change its appearance.
async function directImage(d, page, viewport) {
  if (!d.pdfLib) return null;
  const { OPS } = await lib();
  const ops = await page.getOperatorList();
  const drawing = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.showText, OPS.showSpacedText, OPS.fill, OPS.eoFill, OPS.stroke, OPS.fillStroke, OPS.eoFillStroke, OPS.shadingFill, OPS.paintFormXObjectBegin, OPS.constructPath]);
  let images = 0;
  let other = 0;
  let matrix = null;
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  ops.fnArray.forEach((fn, i) => {
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(ctm, ops.argsArray[i]);
    else if (fn === OPS.paintImageXObject) {
      images++;
      matrix = ctm;
    } else if (drawing.has(fn)) other++;
  });
  if (images !== 1 || other || !matrix || matrix[1] || matrix[2]) return null;
  if (page.rotate % 360) return null;
  const [x1, y1, x2, y2] = page.view;
  const w = x2 - x1;
  const h = y2 - y1;
  const tol = Math.max(w, h) * 0.01;
  if (Math.abs(matrix[0] - w) > tol || Math.abs(matrix[3] - h) > tol || Math.abs(matrix[4] - x1) > tol || Math.abs(matrix[5] - y1) > tol) return null;
  const { PDFName, PDFRawStream } = require('pdf-lib');
  const p = d.pdfLib.getPage(page._pageIndex);
  const resources = p.node.Resources();
  const xobjects = resources && resources.lookup(PDFName.of('XObject'));
  if (!xobjects) return null;
  const keys = xobjects.keys();
  if (keys.length !== 1) return null;
  const stream = xobjects.lookup(keys[0]);
  if (!(stream instanceof PDFRawStream)) return null;
  const dict = stream.dict;
  const get = (k) => dict.lookup(PDFName.of(k));
  if (String(get('Subtype')) !== '/Image') return null;
  if (String(get('Filter')) !== '/DCTDecode') return null;
  if (get('SMask') || get('Mask') || get('Decode') || get('ImageMask')) return null;
  const cs = String(get('ColorSpace'));
  if (cs !== '/DeviceRGB' && cs !== '/DeviceGray') return null;
  const bytes = Buffer.from(stream.contents);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  return { bytes, width: Number(String(get('Width'))), height: Number(String(get('Height'))), viewport };
}

const handlers = {
  async info({ key, data, password }) {
    const d = await open(key, data, password);
    const pages = [];
    for (let i = 1; i <= d.pdf.numPages; i++) {
      const page = await d.pdf.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      let direct = null;
      try {
        direct = await directImage(d, page, vp);
      } catch (e) {
        direct = null;
      }
      pages.push({ page: i, width: Math.round(vp.width), height: Math.round(vp.height), rotate: page.rotate || 0, mode: direct ? 'embedded' : 'render', imageWidth: direct ? direct.width : null, imageHeight: direct ? direct.height : null });
      page.cleanup();
    }
    return { pageCount: d.pdf.numPages, pages };
  },

  async page({ key, data, password, page: n, render }) {
    const d = await open(key, data, password);
    if (n < 1 || n > d.pdf.numPages) throw Object.assign(new Error('Page out of range'), { user: true, status: 404 });
    const page = await d.pdf.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    if (render.mode !== 'render') {
      const direct = await directImage(d, page, vp1).catch(() => null);
      if (direct) {
        page.cleanup();
        return { bytes: direct.bytes, contentType: 'image/jpeg', source: 'embedded' };
      }
    }
    let scale = (render.dpi || 150) / 72;
    const maxSide = Math.min(render.maxSide || limits.maxRenderSide, limits.maxRenderSide);
    scale = Math.min(scale, maxSide / Math.max(vp1.width, vp1.height));
    scale = Math.min(scale, Math.sqrt(limits.maxRenderPixels / (vp1.width * vp1.height)));
    const vp = page.getViewport({ scale });
    const { createCanvas } = require('@napi-rs/canvas');
    const canvas = createCanvas(Math.max(1, Math.floor(vp.width)), Math.max(1, Math.floor(vp.height)));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = render.background || '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport: vp, annotationMode: 0 }).promise;
    page.cleanup();
    const format = render.format || 'png';
    const quality = render.quality || 90;
    const bytes = format === 'jpeg' ? await canvas.encode('jpeg', quality) : format === 'webp' ? await canvas.encode('webp', quality) : await canvas.encode('png');
    return { bytes: Buffer.from(bytes), contentType: `image/${format}`, source: 'rendered', width: canvas.width, height: canvas.height };
  },
};

parentPort.on('message', async ({ id, op, args }) => {
  try {
    const result = await handlers[op](args);
    parentPort.postMessage({ id, result });
  } catch (e) {
    parentPort.postMessage({ id, error: { message: e.user ? e.message : 'PDF processing failed', status: e.status || 422, detail: process.env.PDF_DEBUG ? String(e && e.stack) : undefined } });
  }
});
