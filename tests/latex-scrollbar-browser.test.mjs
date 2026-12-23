import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { edge, startEdge, until } from './edge-session.mjs';
import { connect, listen } from './fixtures/windows-zoom.mjs';

const publicRoot = new URL('../public/', import.meta.url);
const main = '/latex/?chat=scrollbar';
const longSource = Array.from({ length: 460 }, (_, n) => n % 7 === 0
  ? String.raw`\section{Section ${n}} $\frac{a_n}{b_n}$`
  : ('A line with enough words to wrap several times in the source pane. ').repeat(3 + n % 5)).join('\n');

function makePdf(count) {
  const stream = 'BT /F1 20 Tf 25 55 Td (Drag test) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + Array.from({ length: count }, (_, n) => (4 + n) + ' 0 R').join(' ') + '] /Count ' + count + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...Array.from({ length: count }, (_, n) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 301 ' +
      (count === 1 ? 84 : 177 + n % 3) + '] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (count + 4) + ' 0 R >>'),
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  for (const [n, object] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n ');
    pdf += (n + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(pdf + 'xref\n0 ' + offsets.length + '\n' + offsets.join('\n') +
    '\ntrailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

async function enableFixture(t) {
  const [html, js] = await Promise.all(['index.html', 'main.js'].map(name =>
    readFile(new URL('latex/' + name, publicRoot), 'utf8')));
  const disk = { path: 'main.tex', text: longSource, mtime: 1, hash: 'draft', size: longSource.length };
  let build = { at: 1, state: 'idle', pdf: false };
  const pdfs = { '/many.pdf': makePdf(20), '/one.pdf': makePdf(1) };
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const reply = (data, type) => res.writeHead(200, { 'Content-Type': type }).end(data);
    try {
      if (pathname === '/frame') {
        reply('<!doctype html><style>body{margin:0} iframe{position:absolute;inset:6px;width:calc(100% - 12px);height:calc(100% - 12px);border:0}</style>' +
          '<iframe src="' + main + '&embed=1"></iframe>', 'text/html');
      } else if (pathname === '/latex/') {
        reply(html.replace('__HUB_TOKEN__', 'test').replace('__LATEX_PAGE_STATE__', '')
          .replace(/<script defer src="\/plugin-slots\.js[^\n]+\n/, ''), 'text/html; charset=utf-8');
      } else if (pathname === '/latex/main.js') {
        reply(js + '\nwindow.scrollbarTest = { get source() { return source; }, get pdf() { return pdf; }, openFile, setView, poll };', 'text/javascript');
      } else if (pathname.startsWith('/build/')) {
        const pdfId = pathname.split('/').at(-1);
        build = { ...build, pdfId, buildId: pdfId, ok: true, pdf: pdfId !== 'closed' };
        reply('ok', 'text/plain');
      } else if (pathname === '/api/latex/pdf') {
        reply(pdfs['/' + searchParams.get('b') + '.pdf'], 'application/pdf');
      } else if (pathname.startsWith('/api/latex/')) {
        const file = searchParams.get('path') === 'short.tex'
          ? { ...disk, path: 'short.tex', text: 'One line', hash: 'short', size: 8 } : disk;
        const response = {
          project: { root: disk.path, files: [disk.path, 'short.tex'], tex: true, build },
          file,
          watch: { root: disk.path, file, build }
        };
        reply(JSON.stringify(response[pathname.split('/').at(-1)] ?? {}), 'application/json');
      } else if (/^\/(?:latex|vendor)\/[\w/.-]+$|^\/[\w-]+\.(?:js|svg|css)$/.test(pathname)) {
        const type = pathname.endsWith('.css') ? 'text/css' : /\.m?js$/.test(pathname) ? 'text/javascript' : 'application/octet-stream';
        reply(await readFile(new URL('.' + pathname, publicRoot)), type);
      } else res.writeHead(404).end();
    } catch {
      res.writeHead(404).end();
    }
  });
  const port = await listen(server);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + port;
}

async function browserSession(t, { exe, origin, scale }) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-latex-scrollbar-'));
  let page, app, exit;
  t.after(async () => {
    if (app) {
      await page?.evaluate('void window.__STARPORT_DESKTOP__?.close()').catch(() => {});
      page?.close();
      await Promise.race([exit, delay(1000, undefined, { ref: false })]);
      if (app.exitCode === null && app.signalCode === null) app.kill();
      await exit;
    } else await page?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  if (!exe) {
    page = await startEdge(dir);
    await page.call('Emulation.setDeviceMetricsOverride', { width: 1000, height: 680, deviceScaleFactor: scale, mobile: false });
    return page;
  }

  const reserve = createServer();
  const debugPort = await listen(reserve);
  await new Promise(resolve => reserve.close(resolve));
  await writeFile(join(dir, 'starport-zoom.json'), JSON.stringify({ [origin]: { Factor: scale, ChangedAt: 1 } }));
  app = spawn(exe, ['--url', origin + main, '--user-data-dir', dir], {
    env: { ...process.env, STARPORT_MUTE_ALERTS: '1', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--mute-audio --remote-debugging-port=' + debugPort + ' --disable-background-networking' }
  });
  exit = once(app, 'exit');
  const target = await Promise.race([connect(debugPort, origin + main), exit.then(([code]) => { throw Error('StarPort exited: ' + code); })]);
  page = { evaluate: target.js, call: target.send, close: target.close };
  return page;
}

function geometry(doc, selector) {
  const track = doc.querySelector(selector), scroller = doc.getElementById(track.getAttribute('aria-controls'));
  const rect = track.getBoundingClientRect(), thumb = track.firstElementChild.getBoundingClientRect();
  const source = scroller.getBoundingClientRect(), frame = doc.defaultView.frameElement?.getBoundingClientRect();
  return { x: rect.left + rect.width / 2 + (frame?.left || 0), frameX: frame?.left || 0, frameY: frame?.top || 0,
    top: rect.top, bottom: rect.bottom, height: rect.height, thumbTop: thumb.top, thumbHeight: thumb.height,
    sourceTop: source.top, sourceBottom: source.bottom, sourceLeft: source.left, width: scroller.clientWidth,
    scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight, max: scroller.scrollHeight - scroller.clientHeight,
    verticalGutter: scroller.offsetWidth - scroller.clientWidth,
    horizontal: scroller.offsetHeight - scroller.clientHeight, scrollWidth: scroller.scrollWidth, scrollLeft: scroller.scrollLeft };
}

function controls(page, scope = 'window') {
  const js = code => page.evaluate(`(w => { const d = w.document, a = w.scrollbarTest; return (${code}); })(${scope})`);
  const box = selector => js(`(${geometry})(d, ${JSON.stringify(selector)})`);
  const mouse = (type, x, y, extras) => page.call('Input.dispatchMouseEvent', {
    type, x, y, button: type === 'mouseWheel' || extras?.buttons === 0 ? 'none' : 'left',
    buttons: type === 'mouseReleased' || type === 'mouseWheel' ? 0 : 1,
    clickCount: type === 'mouseMoved' || type === 'mouseWheel' ? 0 : 1, ...extras
  });
  return { js, box, mouse };
}

const sourceTrack = '#source > .latex-scrollbar';
const pdfTrack = '.pdf-frame > .latex-scrollbar';
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} vs ${expected}`);

function verifyTrack(g) {
  assert.equal(g.verticalGutter, 0, 'there is no native vertical scrollbar beside the custom track');
  near(g.top, g.sourceTop, 'track starts at the top of the scrolling area');
  near(g.bottom, g.sourceBottom - g.horizontal, 'track runs to the bottom of the scrolling area');
  near(g.thumbHeight, Math.max(Math.min(32, g.height / 2), g.height ** 2 / g.scrollHeight), 'thumb reflects the visible fraction');
  near(g.thumbTop, g.top + (g.height - g.thumbHeight) * Math.min(1, g.scrollTop / g.max), 'thumb reflects the scroll position');
}

async function verifyDrag({ box, js, mouse }, selector, extraHeight) {
  await until(async () => (await box(selector)).height > 60, 'track did not become available');
  const initial = await box(selector);
  verifyTrack(initial);
  const offset = 6.5, { x, frameY } = initial;
  const start = initial.top, travel = initial.height - initial.thumbHeight;
  await mouse('mousePressed', x, start + offset + frameY);
  assert.equal(await js('d.body.classList.contains("scrollbar-dragging")'), true,
    'pointer capture starts at ' + JSON.stringify(initial));
  near((await box(selector)).thumbTop, initial.thumbTop, 'grabbing the thumb keeps its position');
  for (const ratio of [0.25, 0.5, 0.75, 1]) {
    const y = start + ratio * travel + offset;
    // Cross the endpoint so input-coordinate rounding cannot leave the pointer short of it.
    await mouse('mouseMoved', x - 215, y + frameY + (ratio === 1 ? 1 : 0));
    await uiFrame(js);
    near((await box(selector)).thumbTop, y - offset, 'thumb follows an off-track pointer');
    near((await box(selector)).thumbHeight, initial.thumbHeight, 'thumb height stays fixed');
  }
  const before = (await box(selector)).scrollHeight;
  await js(extraHeight + ' = "650px"');
  await until(async () => {
    const g = await box(selector);
    return g.scrollHeight > before + 100 && Math.abs(g.max - g.scrollTop) <= 1;
  }, 'a growing document must stay pinned at its real bottom');
  near((await box(selector)).thumbTop, start + travel, 'resizing content must not move the grabbed thumb');
  await mouse('mouseReleased', x - 215, start + travel + offset + frameY + 1);
  await uiFrame(js);
  const bottom = await box(selector);
  near(bottom.scrollTop, bottom.max, 'releasing at the bottom keeps the last page or line in view');
  await mouse('mousePressed', x, bottom.thumbTop + offset + frameY);
  await mouse('mouseMoved', x - 215, start + offset + frameY - 1);
  await mouse('mouseReleased', x - 215, start + offset + frameY - 1);
  await until(async () => (await box(selector)).scrollTop === 0, 'dragging back to top');
  assert.equal(await js('d.body.classList.contains("scrollbar-dragging")'), false);
  await js(extraHeight + ' = ""');

  const track = await box(selector);
  const y = track.top + track.height * 0.45;
  await mouse('mousePressed', track.x, y + frameY);
  const centered = await box(selector);
  near(centered.thumbTop + centered.thumbHeight / 2, y, 'track click centers the thumb');
  await mouse('mouseMoved', track.x - 215, y + frameY + 29);
  await uiFrame(js);
  const beforeRelease = await box(selector);
  near(beforeRelease.thumbTop, centered.thumbTop + 29, 'a track click continues dragging');
  await mouse('mouseReleased', track.x - 215, y + frameY + 29);
  await uiFrame(js);
  near((await box(selector)).thumbTop, beforeRelease.thumbTop, 'releasing inside the track keeps the thumb position');
}

const uiFrame = js => js('new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(() => resolve())))');

async function verifyKeyboard(page, { js, box }, selector) {
  await js(`d.querySelector(${JSON.stringify(selector)}).focus({ preventScroll: true })`);
  const before = await box(selector);
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.call('Input.dispatchKeyEvent', { type, key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 });
  }
  await uiFrame(js);
  const after = await box(selector);
  near(after.scrollTop, before.scrollTop + before.height, 'Page Down advances one viewport');
  verifyTrack(after);
}

async function verifySource(page) {
  const ui = controls(page);
  await until(() => ui.js('a.source.text().length > 1000'), 'long source did not load');
  await ui.js('a.setView("source")');
  for (const visual of [true, false]) {
    if (await ui.js('d.querySelector("#visual-mode").checked') !== visual) await ui.js('d.querySelector("#visual-mode").click()');
    await ui.js('a.source.view.scrollDOM.scrollTop = 0');
    await until(async () => {
      const g = await ui.box(sourceTrack);
      return g.height && Math.abs(g.thumbTop - g.top) <= 1;
    }, 'source starts at the top');
    await verifyDrag(ui, sourceTrack, 'a.source.view.contentDOM.style.paddingBottom');
    assert.equal(await ui.js('a.source.selection()'), null);
  }
  await verifyKeyboard(page, ui, sourceTrack);
  await ui.js('a.source.focus()');
  const key = { key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 2 };
  for (const type of ['rawKeyDown', 'keyUp']) await page.call('Input.dispatchKeyEvent', { ...key, type });
  await until(() => ui.js('!!d.querySelector(".cm-search")'), 'CodeMirror search panel did not open');
  await until(async () => {
    const panel = await ui.js('d.querySelector(".cm-search").getBoundingClientRect().toJSON()');
    const g = await ui.box(sourceTrack);
    return g.height > 0 && (g.top >= panel.bottom - 1 || g.bottom <= panel.top + 1);
  }, 'track clears the search panel');
  assert.ok(await ui.js('!!d.activeElement.closest(".cm-search")'));
  await ui.js('a.openFile("short.tex")');
  await until(() => ui.js(`a.source.text() === "One line" && d.querySelector(${JSON.stringify(sourceTrack)}).hidden`), 'short file hides the track');
}

async function verifyZoomBox(page, { js, mouse }) {
  const box = () => js('d.querySelector("#zoom-level").value');
  const shown = () => js('Math.round(d.querySelector(".page").getBoundingClientRect().width / 301 * 72 / 96 * 100)');
  const press = async (key, code, windowsVirtualKeyCode) => {
    for (const type of ['rawKeyDown', 'keyUp']) await page.call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
  };
  const click = async selector => {
    const spot = await js(`(() => { const r = d.querySelector("${selector}").getBoundingClientRect(), f = w.frameElement?.getBoundingClientRect();
      return { x: r.left + r.width / 2 + (f?.left || 0), y: r.top + r.height / 2 + (f?.top || 0) }; })()`);
    await mouse('mousePressed', spot.x, spot.y);
    await mouse('mouseReleased', spot.x, spot.y);
    await uiFrame(js);
  };
  // A click selects the number, so what is typed replaces it.
  await click('#zoom-level');
  for (const [typed, zoom] of [['127', 127], ['115%', 115], ['１３３', 133], ['9999', 500], ['3', 25]]) {
    await page.call('Input.insertText', { text: typed });
    assert.equal(await box(), typed);
    await press('Enter', 'Enter', 13);
    assert.deepEqual([await box(), await shown()], [zoom + '%', zoom], 'typed ' + typed);
  }
  for (const typed of ['abc', '']) {
    await js('d.querySelector("#zoom-level").select()');
    await page.call('Input.insertText', { text: typed || ' ' });
    await press('Enter', 'Enter', 13);
    assert.deepEqual([await box(), await shown()], ['25%', 25], 'text that is no number changes nothing');
  }
  await page.call('Input.insertText', { text: '80' });
  await press('Escape', 'Escape', 27);
  assert.deepEqual([await box(), await shown()], ['25%', 25], 'Escape drops the typed number');
  await page.call('Input.insertText', { text: '140' });
  await click('#zoom-in');
  assert.deepEqual([await box(), await shown()], ['161%', 161], 'leaving the box applies the number');
  await click('#zoom-fit');
  assert.ok(Math.abs(await js('d.querySelector(".page").offsetWidth - d.querySelector("#pdf-container").clientWidth')) < 60, 'fits the width');
}

async function verifyPdf(page, origin, embedded) {
  if (embedded) await page.call('Page.navigate', { url: origin + '/frame' });
  const scope = embedded ? 'document.querySelector("iframe")?.contentWindow' : 'window';
  await until(() => page.evaluate(`!!(${scope})?.scrollbarTest?.pdf`), 'PDF viewer did not initialize');
  const ui = controls(page, scope);
  const open = async id => {
    await ui.js(`w.fetch("/build/${id}").then(() => a.poll())`);
    await until(() => ui.js(id === 'closed' ? '!a.pdf.loaded' : `a.pdf.id === "${id}" && !d.querySelector("#pdf-snip").disabled`),
      'PDF build did not settle: ' + id);
  };
  await ui.js('a.setView("pdf")');
  await ui.js('w.fetch("/build/closed").then(() => a.poll())');
  await open('many');
  await ui.js('d.querySelector("#pdf-snip").click()');
  assert.equal(await ui.js('d.querySelector("#pdf-snip").getAttribute("aria-pressed")'), 'true');
  await verifyDrag(ui, pdfTrack, 'd.querySelector("#pdf-viewer").style.paddingBottom');
  assert.equal(await ui.js('d.querySelector("#pdf-snip").getAttribute("aria-pressed")'), 'true');
  assert.equal(await ui.js('d.querySelectorAll(".snip-box").length + w.getSelection().toString().length'), 0);
  await verifyKeyboard(page, ui, pdfTrack);

  await ui.js('a.openFile("main.tex").then(() => a.setView("split"))');
  await until(async () => (await ui.box(sourceTrack)).height > 0 && (await ui.box(pdfTrack)).height > 0,
    'both tracks appear in split view');
  // Fitting the PDF can remove its horizontal scrollbar in a ResizeObserver.
  // Wait for the scheduled track measurement before checking its geometry.
  await uiFrame(ui.js);
  verifyTrack(await ui.box(sourceTrack));
  verifyTrack(await ui.box(pdfTrack));
  await ui.js('a.setView("pdf")');
  await uiFrame(ui.js);

  await ui.js('d.querySelector("#pdf-container").scrollTop = 0');
  let g = await ui.box(pdfTrack);
  await ui.mouse('mouseWheel', g.x, g.top + 20 + g.frameY, { deltaX: 0, deltaY: 90 });
  await until(async () => (await ui.box(pdfTrack)).scrollTop > 0, 'wheel scrolling over the track');
  const scale = () => ui.js('parseInt(d.querySelector("#zoom-level").value, 10)');
  const before = await scale();
  await ui.mouse('mouseWheel', g.x, g.top + 20 + g.frameY, { deltaX: 0, deltaY: -90, modifiers: 2 });
  assert.ok(await scale() > before, 'Ctrl+wheel over the track still zooms the PDF');
  await verifyZoomBox(page, ui);
  for (let n = 0; n < 25; n++) {
    const { scrollWidth, width } = await ui.box(pdfTrack);
    if (scrollWidth - width >= 150) break;
    await ui.js('a.pdf.zoomIn()');
  }
  await until(async () => (await ui.box(pdfTrack)).horizontal > 0, 'horizontal scrollbar did not appear');
  await until(async () => {
    const size = await ui.box(pdfTrack);
    return Math.abs(size.bottom - (size.sourceBottom - size.horizontal)) <= 1;
  }, 'vertical track clears the horizontal scrollbar');
  await ui.js('d.querySelector("#pdf-container").scrollLeft = 0');
  await uiFrame(ui.js);
  g = await ui.box(pdfTrack);
  verifyTrack(g);
  const x = g.frameX + g.sourceLeft + (g.width * g.width / g.scrollWidth) / 2;
  const y = g.sourceBottom - g.horizontal / 2 + g.frameY;
  await ui.mouse('mousePressed', x, y);
  await ui.mouse('mouseMoved', x + 72, y);
  await ui.mouse('mouseReleased', x + 72, y);
  await until(async () => (await ui.box(pdfTrack)).scrollLeft > 30, 'native horizontal scrollbar can be dragged', 2000);

  for (const theme of ['sea', 'port', 'deep-space']) {
    await ui.js(`d.documentElement.dataset.theme = "${theme}"`);
    for (const paper of ['light', 'dark']) {
      await ui.js(`d.querySelector(".pdf-pane").dataset.pdfTheme = "${paper}"`);
      g = await ui.box(pdfTrack);
      await ui.mouse('mouseMoved', g.x, g.thumbTop + 6 + g.frameY, { buttons: 0 });
      const style = await ui.js(`(() => {
        const thumb = d.querySelector("${pdfTrack}").firstElementChild;
        const style = w.getComputedStyle(thumb);
        const probe = d.createElement("span");
        thumb.append(probe); probe.style.background = "var(--accent)";
        const accent = w.getComputedStyle(probe).backgroundColor; probe.remove();
        return [style.backgroundColor, accent, style.width, style.transitionDuration];
      })()`);
      assert.deepEqual(style, [style[1], style[1], '8px', '0s']);
    }
  }
  await open('closed');
  await ui.js('a.pdf.fit()');
  await until(async () => (await ui.box(pdfTrack)).height === 0, 'closed viewer hides its track');
  await open('one');
  assert.equal(await ui.js('a.pdf.loaded'), true);
  await until(async () => (await ui.box(pdfTrack)).height === 0, 'a fitting PDF hides its track');
}

const webView = process.env.STARPORT_TEST_WEBVIEW_EXE;
for (const [name, exe] of [['Edge', null], ...(webView ? [['StarPort WebView2', webView]] : [])]) {
  for (const scale of [1, 1.5]) {
    test(`${name} at ${scale * 100}% keeps source and PDF scrollbars under the mouse`, {
      skip: !exe && !existsSync(edge), timeout: 110000
    }, async t => {
      const origin = await enableFixture(t);
      const page = await browserSession(t, { exe, origin, scale });
      await page.call('Page.navigate', { url: origin + main });
      await page.call('Page.bringToFront');
      await until(() => page.evaluate('!!window.scrollbarTest?.source && !!window.scrollbarTest?.pdf'), 'editor did not initialize');
      const dpr = await page.evaluate('devicePixelRatio');
      if (!exe) assert.equal(dpr, scale);
      t.diagnostic('devicePixelRatio = ' + dpr);
      await t.test('source in visual and raw modes', async () => verifySource(page));
      await t.test('standalone PDF', async () => verifyPdf(page, origin, false));
      await t.test('embedded PDF', async () => verifyPdf(page, origin, true));
    });
  }
}
