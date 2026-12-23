// A PDF page is sharp when every pixel pdf.js draws lands on one pixel of the screen. Compare
// screenshots with the page canvases, at display ratios and zooms that do not divide evenly.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import { edge, startEdge, until } from './edge-session.mjs';
import { listen } from './fixtures/windows-zoom.mjs';

const publicRoot = new URL('../public/', import.meta.url);

// Letter pages filled with text and hairlines, so any resampling shows.
function makePdf() {
  let stream = '0.4 w\n';
  for (let y = 24; y < 780; y += 12) {
    stream += `BT /F1 9 Tf 20 ${y} Td (Sharp text at every zoom: the quick brown fox jumps over the lazy dog, 0123456789, illicit millimetre minimum) Tj ET\n`;
  }
  for (let x = 16; x < 612; x += 29) stream += `${x} 10 m ${x} 782 l S\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...[0, 1].map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 6 0 R >>'),
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  for (const [n, object] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n ');
    pdf += `${n + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${pdf}xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

const harness = `<!doctype html><link rel="stylesheet" href="/vendor/pdfjs/pdf_viewer.min.css"><link rel="stylesheet" href="/latex/editor.css">
<style>html,body{margin:0;height:100%} .pdf-pane{position:absolute;inset:0 0 0 7.3px;display:flex}</style>
<section class="pane pdf-pane" data-pdf-theme="light"><div class="pdf-frame"><div id="pdf-container" class="pdf-container"><div id="pdf-viewer" class="pdfViewer"></div></div></div></section>
<script type="module">
  import { createPdf } from '/latex/pdf-view.js';
  const pdf = await createPdf({ container: document.querySelector('#pdf-container'), viewerEl: document.querySelector('#pdf-viewer'),
    onZoom: scale => { window.scale = scale; }, onPoint() {} });
  await pdf.open(new Uint8Array(await (await fetch('/doc.pdf')).arrayBuffer()), 'doc');
  window.pdf = pdf;
</script>`;

// Runs in the page: how the shown pixels differ from the canvas that covers them.
async function compare(shot) {
  const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob());
  const screen = new OffscreenCanvas(image.width, image.height).getContext('2d');
  screen.drawImage(image, 0, 0);
  const pane = document.querySelector('#pdf-container'), view = pane.getBoundingClientRect(), ratio = devicePixelRatio;
  const canvases = [...document.querySelectorAll('.page[data-page-number="1"] .canvasWrapper canvas')];
  // Above the size limit a sharp canvas of the visible part lies over the reduced page.
  const canvas = canvases.at(-1), rect = canvas.getBoundingClientRect(), left = Math.round(rect.left * ratio), top = Math.round(rect.top * ratio);
  const x1 = Math.max(left, Math.ceil(view.left * ratio)) + 2, y1 = Math.max(top, Math.ceil(view.top * ratio)) + 2;
  const x2 = Math.min(left + canvas.width, Math.floor((view.left + pane.clientWidth) * ratio) - 24) - 3;
  const y2 = Math.min(top + canvas.height, Math.floor((view.top + pane.clientHeight) * ratio)) - 3;
  const width = x2 - x1, height = y2 - y1;
  const shown = screen.getImageData(x1, y1, width, height).data, context = canvas.getContext('2d');
  let off = Infinity, ink = 0;
  // An edge halfway between two pixels may be snapped to either.
  for (const [dx, dy] of [[0, 0], [-1, 0], [0, -1], [-1, -1], [1, 0], [0, 1], [1, 1], [1, -1], [-1, 1]]) {
    const drawn = context.getImageData(x1 - left + dx, y1 - top + dy, width, height).data;
    let count = 0;
    ink = 0;
    for (let i = 0; i < shown.length; i += 4) {
      if (drawn[i] < 200) ink++;
      if (Math.abs(shown[i] - drawn[i]) > 6) count++;
    }
    off = Math.min(off, count);
    if (!off) break;
  }
  const page = canvas.closest('.page').getBoundingClientRect(), text = canvas.closest('.page').querySelector('.textLayer')?.getBoundingClientRect();
  return { off: off / (width * height), ink: ink / (width * height), width, height, canvases: canvases.length,
    drift: text ? Math.max(Math.abs(text.width - window.scale * 816), Math.abs(page.width - window.scale * 816)) : NaN };
}

const settled = `new Promise(resolve => {
  let calm = 0;
  const look = () => {
    const page = document.querySelector('.page[data-page-number="1"]');
    calm = page?.querySelector('.canvasWrapper canvas') && page.querySelector('.textLayer') && !page.matches('.loading, .loadingIcon') ? calm + 1 : 0;
    calm > 12 ? resolve() : setTimeout(look, 20);
  };
  look();
})`;

async function open(t, ratio) {
  const pdf = makePdf();
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const reply = (data, type) => res.writeHead(200, { 'Content-Type': type }).end(data);
    if (pathname === '/') return reply(harness, 'text/html');
    if (pathname === '/doc.pdf') return reply(pdf, 'application/pdf');
    try {
      if (!/^\/(?:latex|vendor)\/[\w/.-]+$/.test(pathname)) throw Error('not served');
      reply(await readFile(new URL('.' + pathname, publicRoot)), pathname.endsWith('.css') ? 'text/css' : 'text/javascript');
    } catch { res.writeHead(404).end(); }
  });
  const origin = 'http://127.0.0.1:' + await listen(server);
  const dir = await mkdtemp(join(tmpdir(), 'starport-latex-sharp-'));
  let page;
  t.after(async () => {
    await page?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  // DevTools can only pretend to have another display ratio, by stretching the finished picture.
  page = await startEdge(dir, { args: ['--force-device-scale-factor=' + ratio, '--window-size=1310,800', '--screen-info={1920x1080}'] });
  await page.call('Page.navigate', { url: origin });
  await until(() => page.evaluate('!!window.pdf?.loaded'), 'PDF did not open');
  const measure = async () => {
    await page.evaluate(settled);
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', fromSurface: true });
    return page.evaluate(`(${compare})(${JSON.stringify(data)})`);
  };
  return { page, measure };
}

const zooms = [50, 100, 115, 127, 133.3, 160, 240, 390];
describe('PDF sharpness', { concurrency: 3, skip: !existsSync(edge) }, () => {
  for (const ratio of [1, 1.25, 1.38, 1.45, 1.5, 2.175]) {
    test(`pages show the pixels pdf.js drew at a display ratio of ${ratio}`, { timeout: 60000 }, async t => {
      const { page, measure } = await open(t, ratio);
      assert.ok(Math.abs(await page.evaluate('devicePixelRatio') - ratio) < 0.001);
      const blurred = [], kinds = new Set();
      for (const zoom of ['fit', ...zooms]) {
        if (zoom !== 'fit') await page.evaluate(`pdf.zoomTo(${zoom / 100})`);
        const result = await measure();
        kinds.add(result.canvases);
        assert.ok(result.width > 200 && result.height > 200 && result.ink > 0.01, 'the page is on screen: ' + JSON.stringify(result));
        if (result.off) blurred.push(`${zoom}%: ${(result.off * 100).toFixed(1)}% of the pixels`);
        if (!(result.drift < 0.1)) blurred.push(`${zoom}%: text layer is ${result.drift.toFixed(2)} px off`);
      }
      assert.deepEqual(blurred, []);
      assert.deepEqual([...kinds].sort(), [1, 2], 'covers whole pages and the sharp part of a larger one');
      assert.deepEqual(page.errors, []);
    });
  }

  test('a page is drawn again when the display ratio changes', { timeout: 60000 }, async t => {
    const { page } = await open(t, 1);
    // Zoom scales a frame's contents for real. First the window keeps its size, as with Starport's own
    // zoom; then the pane keeps its size in CSS pixels, as when moving to a screen of another density.
    await page.evaluate(`new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.id = 'zoomed';
      frame.style.cssText = 'position:fixed;inset:0 auto auto 0;border:0;width:1000px;height:600px';
      frame.src = '/';
      frame.onload = resolve;
      document.body.replaceChildren(frame);
    })`);
    const inside = code => page.evaluate(`(w => { const d = w.document; return ${code}; })(document.querySelector('#zoomed').contentWindow)`);
    await until(() => inside('!!w.pdf?.loaded'), 'PDF did not open in the frame');
    await inside('w.pdf.zoomTo(1)');
    const drawn = () => inside('d.querySelector(".page canvas")?.width');
    await until(async () => await drawn() === 816, 'first drawing');
    for (const [ratio, width, height] of [[1.45, 1000 / 1.45, 600 / 1.45], [1.25, 1000 / 1.45, 600 / 1.45], [1, 1000, 600]]) {
      await page.evaluate(`Object.assign(document.querySelector('#zoomed').style, { zoom: ${ratio}, width: '${width}px', height: '${height}px' })`);
      await until(() => inside(`Math.abs(w.devicePixelRatio - ${ratio}) < .001`), 'the frame did not zoom to ' + ratio);
      await until(async () => await drawn() === Math.ceil(816 * ratio - 0.01), `the page was not drawn again at ${ratio}`);
    }
  });
});
