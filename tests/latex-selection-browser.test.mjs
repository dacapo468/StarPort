import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import sharp from 'sharp';

const chromium = process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const publicRoot = new URL('../public/', import.meta.url);
const types = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };

async function openEditor(t, { route, fullPage = false, auto = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-latex-selection-'));
  const index = await readFile(new URL('latex/index.html', publicRoot), 'utf8');
  const main = await readFile(new URL('latex/main.js', publicRoot), 'utf8');
  const [sourceURL, visualURL] = ['source', 'visual'].map(name =>
    '/latex/' + main.match(new RegExp("'\\./(" + name + "\\.js\\?v=[^']+)'"))[1]);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'), { pathname } = url;
    try {
      if (route && await route(req, res, url)) return;
      if (fullPage && pathname === '/latex/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(index.replace('__HUB_TOKEN__', res.getHeader('X-Test-Token') || 'first')
          .replace('__LATEX_PAGE_STATE__', '').replace(/<script defer src="\/plugin-slots\.js[^\n]+\n/, '')
          .replace('<head>', '<head><script>(' + measureRequests.toString() + ')(' + auto + ')</script>'));
      } else if (fullPage && pathname === '/latex/main.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(main + '\nwindow.latexTest = { state, get source() { return source; }, get pdf() { return pdf; }, poll, onBuild, setView, toPdf };');
      } else if (pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html>' + index.split('\n').filter(line => /stylesheet|src="\/vendor\/katex\.min\.js"/.test(line)).join('\n') +
          '<div id="editor" style="width:338px;height:420px"></div><script type="module">(' +
          fixture.toString() + ')(' + JSON.stringify(sourceURL) + ',' + JSON.stringify(visualURL) + ')</script>');
      } else if (pathname === '/figure.svg') {
        await delay(150);
        res.setHeader('Content-Type', 'image/svg+xml');
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="72"><rect width="120" height="72" fill="blue"/></svg>');
      } else {
        assert.match(pathname, /^\/(?:(?:latex|vendor|assets)\/|[\w-]+\.(?:js|css|svg)$)/);
        const bytes = await readFile(new URL('.' + pathname, publicRoot));
        res.setHeader('Content-Type', types[pathname.split('.').at(-1)] ?? 'application/octet-stream');
        res.end(bytes);
      }
    } catch {
      res.writeHead(404).end();
    }
  });
  let child, exited, socket;
  t.after(async () => {
    socket?.close();
    if (child?.exitCode === null) child.kill();
    await exited;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = join(dir, 'browser');
  child = spawn(chromium, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run',
    '--disable-background-networking', '--disable-gpu', '--no-sandbox', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  exited = once(child, 'exit');
  const port = await until(async () => {
    try { return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch {}
  }, 'Chromium did not start');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  const pending = new Map();
  let sequence = 0;
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
  };
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(Error('DevTools timeout: ' + method));
    }, method === 'Page.navigate' ? 20000 : 5000);
    pending.set(id, ({ result, error }) => {
      clearTimeout(timeout);
      pending.delete(id);
      if (error) reject(Error(error.message));
      else resolve(result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const data = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (data.exceptionDetails) throw Error(data.exceptionDetails.exception?.description || data.exceptionDetails.text);
    return data.result.value;
  };
  const load = async (dpr, path = fullPage ? '/latex/?chat=test' : '/') => {
    await call('Emulation.setDeviceMetricsOverride', { width: 900, height: 650, deviceScaleFactor: dpr, mobile: false });
    await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + path });
    await until(() => evaluate(`location.pathname + location.search === ${JSON.stringify(path)} &&
      document.readyState === 'complete' && !!window.latexTest`), 'LaTeX editor did not load');
    assert.equal(await evaluate('window.devicePixelRatio'), dpr);
  };
  const mouse = (type, { x, y }) => call('Input.dispatchMouseEvent', {
    type, x, y, button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: type === 'mouseMoved' ? 0 : 1
  });
  return { evaluate, load, mouse, call, origin: 'http://127.0.0.1:' + server.address().port };
}

function measureRequests(auto) {
  const NativeWorker = window.Worker, timeout = AbortSignal.timeout.bind(AbortSignal);
  window.testWorkers = 0;
  window.Worker = class extends NativeWorker {
    constructor(...args) { super(...args); this.active = true; window.testWorkers++; }
    terminate() { if (this.active) { this.active = false; window.testWorkers--; } super.terminate(); }
  };
  AbortSignal.timeout = ms => timeout(window.shortNetwork && ms === 15000 ? 150 : ms);
  localStorage.setItem('starport-latex-visual', '0');
  if (!auto) localStorage.setItem('starport-latex-auto', '0');
  window.StarportPluginSlots = { onChange(callback) { window.setTestPlugins = enabled => callback({ plugins: enabled ? [{ id: 'latex' }] : [] }); } };
}

function testPdf(text, content = 'BT /F1 22 Tf 40 100 Td (' + text + ') Tj ET') {
  const pages = Array.isArray(content) ? content : [content];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + pages.map((_, n) => (4 + 2 * n) + ' 0 R').join(' ') + '] /Count ' + pages.length + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((stream, n) => [
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 180] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (5 + 2 * n) + ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'
    ])
  ];
  let pdf = '%PDF-1.4\n', entries = '0000000000 65535 f \n';
  for (let i = 0; i < objects.length; i++) {
    entries += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += (i + 1) + ' 0 obj\n' + objects[i] + '\nendobj\n';
  }
  return Buffer.from(pdf + 'xref\n0 6\n' + entries + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

const idleBuild = { state: 'idle', at: 1, id: 1, buildId: 1, pdf: false, ok: false };
const builtPdf = id => ({ ...idleBuild, id, buildId: id, pdfId: id, ok: true, pdf: true });
function editorApi() {
  const disk = { path: 'main.tex', text: 'first\nsecond\nthird\n', mtime: 1, hash: '0', size: 19 };
  const project = { root: disk.path, tex: true, files: [disk.path], build: idleBuild };
  const mock = { disk, project, token: 'first', requests: [], watchCount: 0 };
  const json = (res, value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  mock.route = async (req, res, url) => {
    if (url.pathname === '/latex/') {
      res.setHeader('X-Test-Token', mock.token);
      return false;
    }
    if (!url.pathname.startsWith('/api/latex/')) return false;
    const name = url.pathname.split('/').at(-1);
    if (name === 'pdf') {
      const id = url.searchParams.get('b');
      mock.pdfTokens ??= [];
      mock.pdfTokens.push(req.headers['x-hub-token']);
      if (req.headers['x-hub-token'] !== mock.token) json(res, {}, 401);
      else if (mock.pdfFailure) json(res, { error: 'preview unavailable' }, 500);
      else res.writeHead(200, { 'content-type': 'application/pdf' }).end(testPdf(mock.pdfText || 'PDF ' + id));
    } else if (name === 'project') json(res, project);
    else if (name === 'file' && req.method === 'GET') json(res, disk);
    else if (name === 'file' || name === 'compile') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      mock.requests.push({ name, body, disk: disk.text });
      if (name === 'compile') json(res, mock.compile?.() ?? mock.compileResult ?? { ...project.build, state: 'running' });
      else {
        const status = await mock.save?.(body) || 200;
        if (status === 200) Object.assign(disk, { text: body.text, size: body.text.length, hash: String(Number(disk.hash) + 1), mtime: disk.mtime + 1 });
        json(res, status === 200 ? disk : { error: 'save failed' }, status);
      }
    } else if (name === 'watch') {
      if (mock.expireWatch && req.headers['x-hub-token'] !== mock.token) { json(res, {}, 401); return true; }
      mock.watchCount++;
      const snapshot = { root: project.root, file: { ...disk }, build: project.build };
      await mock.watch?.();
      json(res, snapshot);
    } else json(res, {});
    return true;
  };
  return mock;
}

test('TeX autosave waits for committed IME text', { skip: !existsSync(chromium), timeout: 30000 }, async t => {
  const mock = editorApi();
  const { evaluate, load, call } = await openEditor(t, { route: mock.route, fullPage: true });
  await load(1);
  await until(() => mock.watchCount && evaluate('!!latexTest.state.file'), 'editor did not load');
  await evaluate('latexTest.source.view.focus(); true');
  const original = mock.disk.text;
  await call('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await until(() => evaluate('latexTest.source.view.compositionStarted && latexTest.state.dirty'), 'no preedit');
  await delay(1400);
  assert.equal(mock.disk.text, original);
  await call('Input.insertText', { text: '你' });
  await until(() => mock.disk.text.includes('你'), 'committed text not saved');
  assert.equal(mock.disk.text.replace('你', ''), original);
});

test('opening a standalone editor retries one failed build and waits for a running build', {
  skip: !existsSync(chromium), timeout: 45000
}, async t => {
  const mock = editorApi();
  mock.project.build = { ...idleBuild, tail: 'Previous engine error' };
  mock.compile = () => mock.project.build = { ...mock.project.build, state: 'running' };
  const { evaluate, load } = await openEditor(t, { route: mock.route, fullPage: true, auto: true });
  const builds = () => mock.requests.filter(request => request.name === 'compile').map(request => request.body);
  const path = '/latex/?chat=tex-01234567-1234-1234-1234-0123456789ab&standalone=1';
  await load(1, path);
  await until(() => builds().length, 'opening did not retry the previous failure');
  assert.deepEqual(builds().map(({ root, force, after }) => ({ root, force, after })), [
    { root: 'main.tex', force: true, after: 1 }
  ]);
  await until(() => evaluate("document.querySelector('#build-state').classList.contains('running')"), 'no running state');
  assert.equal(await evaluate("document.querySelector('#problems').hidden"), true);
  mock.project.build = builtPdf('refreshed');
  await until(() => evaluate("latexTest.pdf.loaded && latexTest.pdf.id === 'refreshed'"), 'the new PDF was not rendered');

  mock.project.build = { ...mock.project.build, state: 'running' };
  let watches = mock.watchCount;
  await load(1, path);
  await until(() => mock.watchCount > watches, 'the reopened editor did not poll');
  assert.equal(builds().length, 1, 'opening while a build is running must not queue another one');

  mock.project.build = idleBuild;
  watches = mock.watchCount;
  await evaluate("localStorage.setItem('starport-latex-auto', '0'); true");
  await load(1, path);
  await until(() => mock.watchCount > watches, 'the editor with auto-build off did not poll');
  assert.equal(builds().length, 1);
  assert.equal(await evaluate("document.querySelector('#build-state').classList.contains('error')"), true);

  mock.project.build = { id: 0, state: 'idle', pdf: false, needsLua: true };
  watches = mock.watchCount;
  await evaluate("localStorage.removeItem('starport-latex-auto'); true");
  await load(1, path);
  await until(() => mock.watchCount > watches, 'the editor waiting for Lua authorization did not poll');
  assert.equal(await evaluate("document.querySelector('#banner').dataset.kind"), 'lua');
  assert.equal(builds().length, 1);
});

test('an embedded editor builds at open and main-file change, and SyncTeX keeps the active main', {
  skip: !existsSync(chromium), timeout: 45000
}, async t => {
  const mock = editorApi(), syncs = [], links = [];
  const second = { ...mock.disk, path: 'second.tex', text: '\\documentclass{article}\nPDF second.tex\n' };
  second.size = second.text.length;
  mock.project.files.push(second.path);
  mock.project.build = { id: 0, state: 'idle', pdf: false };
  mock.compile = () => mock.project.build = builtPdf(mock.project.root);
  const json = (res, data) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  const route = async (req, res, url) => {
    if (url.pathname === '/embedded') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(
        '<!doctype html><iframe src="/latex/?chat=test&embed=1" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>');
      return true;
    }
    if (url.pathname === '/api/latex/file' && url.searchParams.get('path') === second.path) {
      json(res, second);
      return true;
    }
    if (url.pathname === '/api/latex/link' || url.pathname === '/api/latex/synctex') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (url.pathname.endsWith('/link')) {
        links.push(body.root);
        Object.assign(mock.project, { root: body.root, build: { ...idleBuild, id: 2, buildId: 2 } });
        json(res, mock.project);
      } else {
        syncs.push(body);
        json(res, body.to === 'pdf' ? { boxes: [{ page: 1, left: 40, top: 85, width: 120, height: 25 }] } :
          { source: { path: second.path, line: 2 } });
      }
      return true;
    }
    return mock.route(req, res, url);
  };
  const browser = await openEditor(t, { route, fullPage: true, auto: true });
  const { evaluate, call } = browser;
  const inside = expression => evaluate('document.querySelector("iframe")?.contentWindow.eval(' + JSON.stringify(expression) + ')');
  const builds = () => mock.requests.filter(request => request.name === 'compile').map(request => request.body);
  const shown = id => inside('window.latexTest?.pdf?.loaded && latexTest.pdf.id === ' + JSON.stringify(id));
  await call('Page.navigate', { url: browser.origin + '/embedded' });
  await until(() => shown('main.tex'), 'opening the embedded editor did not build the document');
  await inside('latexTest.toPdf()');
  assert.equal(syncs[0]?.pdfId, 'main.tex');
  await doubleClickPdf({ evaluate: inside, call }, 'PDF main.tex');
  await until(() => inside("latexTest.state.path === 'second.tex' && latexTest.source.cursor().line === 2"),
    'reverse SyncTeX did not open the input file');
  assert.equal(syncs.at(-1).pdfId, 'main.tex');
  assert.deepEqual(links, []);
  assert.equal(builds().length, 1);

  await inside('document.querySelector(\'[data-file="main.tex"]\').click(); true');
  await until(() => inside("latexTest.state.path === 'main.tex'"), 'did not return to the original main');
  await inside('document.querySelector(\'[data-file="second.tex"]\').click(); true');
  await until(() => shown('second.tex'), 'switching main files did not refresh the PDF');
  assert.deepEqual(links, ['second.tex']);
  assert.deepEqual(builds().map(({ root, after }) => [root, after]), [['main.tex', 0], ['second.tex', 2]]);

  mock.project.build = { id: 0, state: 'idle', pdf: false };
  const watches = mock.watchCount;
  await evaluate("localStorage.setItem('starport-latex-auto', '0'); true");
  await call('Page.navigate', { url: browser.origin + '/embedded' });
  await until(() => mock.watchCount > watches &&
    inside("!!window.latexTest?.state.file && !latexTest.state.auto"), 'the embedded editor with auto-build off did not poll');
  assert.equal(builds().length, 2, 'an idle cold start must respect the auto-build preference in the dock');
});

test('manual compile drains saves and rebases, blocks conflicts and failed writes, and ignores a late watch', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const mock = editorApi();
  const { evaluate, load, call } = await openEditor(t, { route: mock.route, fullPage: true });
  const edit = changes => evaluate('latexTest.source.view.dispatch({changes:' + JSON.stringify(changes) + '}); true');
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click(); true');
  const builds = () => mock.requests.filter(request => request.name === 'compile');
  let releaseSave, releaseWatch;
  t.after(() => { releaseSave?.(); releaseWatch?.(); });
  await load(1);
  await until(() => mock.watchCount && evaluate('!!latexTest.state.file'), 'editor did not open the fixture');
  let puts = 0;
  mock.save = () => ++puts === 1 ? new Promise(resolve => { releaseSave = resolve; }) : 200;
  await click('auto-compile');
  await edit({ from: 0, to: 5, insert: 'saved v1' });
  await until(() => releaseSave, 'first save did not start');
  await edit({ from: 0, to: 8, insert: 'saved v2' });
  await click('compile');
  assert.equal(builds().length, 0);
  releaseSave(200);
  await until(() => builds().length, 'manual build never started');
  assert.deepEqual(builds().map(({ body, disk }) => [body.force, disk]), [[true, 'saved v2\nsecond\nthird\n']]);
  await click('auto-compile');

  let conflictOnce = true;
  mock.save = () => {
    if (!conflictOnce) return 200;
    conflictOnce = false;
    Object.assign(mock.disk, { text: 'saved v2\nsecond\nexternal\n', hash: '20' });
    return 409;
  };
  await edit({ from: 0, to: 8, insert: 'saved v3' });
  await evaluate('latexTest.source.focus(); true');
  const modifiers = process.platform === 'darwin' ? 4 : 2;
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers });
  await until(() => builds().length === 2, 'Ctrl+S did not build the merged edits');
  assert.equal(builds()[1].disk, 'saved v3\nsecond\nexternal\n');
  assert.equal(builds()[1].body.force, true);

  mock.save = () => 500;
  await edit({ from: 0, to: 8, insert: 'unsaved!' });
  await click('compile');
  await until(() => evaluate("document.querySelector('#build-state').classList.contains('error') && latexTest.state.dirty"), 'save failure was not shown');
  assert.equal(builds().length, 2);
  mock.save = () => {
    Object.assign(mock.disk, { text: 'conflict\nsecond\nexternal\n', hash: '40' });
    return 409;
  };
  await click('compile');
  await until(() => evaluate("document.querySelector('#banner').dataset.kind === 'conflict'"), 'save conflict was not shown');
  await click('compile');
  assert.equal(builds().length, 2);
  await evaluate("document.querySelector('#banner button').click(); true");
  await until(() => evaluate('!latexTest.state.conflict'), 'could not resolve the conflict');

  mock.watch = () => new Promise(resolve => { releaseWatch = resolve; });
  await evaluate('void latexTest.poll(); true');
  await until(() => releaseWatch, 'watch request did not start');
  await click('compile');
  await until(() => builds().length === 3 && evaluate("latexTest.state.build.state === 'running'"), 'running build was not shown');
  mock.watch = null;
  releaseWatch();
  await delay(150);
  assert.equal(await evaluate('latexTest.state.build.state'), 'running');

  mock.save = async () => { await delay(450); return 500; };
  await evaluate('window.shortNetwork = true; true');
  await edit({ from: 0, to: 8, insert: 'retry me' });
  await click('compile');
  await until(() => evaluate("!latexTest.state.saving && latexTest.state.dirty && document.querySelector('#build-state').classList.contains('error')"), 'timed-out save kept its lock');
  assert.equal(builds().length, 3);
  mock.save = null;
  await click('compile');
  await until(() => builds().length === 4, 'a timed-out write prevented retry');
  assert.equal(builds().at(-1).disk, 'retry me\nsecond\nexternal\n');
});

test('PDF double-click maps the rendered text to PDF points and reports unavailable SyncTeX', {
  skip: !existsSync(chromium), timeout: 30000
}, async t => {
  const mock = editorApi();
  mock.project.build = builtPdf('shown');
  const requests = [];
  const route = async (req, res, url) => {
    if (url.pathname !== '/api/latex/synctex') return mock.route(req, res, url);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    const data = requests.length === 1 ? { source: null, reason: 'unavailable' } : { source: { path: 'main.tex', line: 2 } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    return true;
  };
  const { evaluate, load, call } = await openEditor(t, { route, fullPage: true });
  await load(1.5);
  await until(() => evaluate("!!document.querySelector('.textLayer span[role=presentation]')"), 'PDF text layer did not render');
  const click = async () => {
    const point = await evaluate(`(() => {
      const span = document.querySelector('.textLayer span[role=presentation]');
      const rect = span.getBoundingClientRect();
      const selection = getSelection();
      selection.selectAllChildren(span);
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount });
      }
    }
  };
  await click();
  await until(() => evaluate("/SyncTeX/.test(document.querySelector('.toast')?.textContent || '')"), 'missing-data toast did not appear');
  assert.match(await evaluate("document.querySelector('.toast').textContent"), /no usable SyncTeX data/);
  assert.equal(await evaluate('getSelection().toString()'), '');
  await evaluate("document.querySelector('.pdfViewer .page').style.transform = 'scale(.8)'; true");
  await click();
  await until(() => evaluate('latexTest.source.cursor().line === 2'), 'PDF did not jump to the source line');
  assert.equal(requests.length, 2);
  for (const point of requests) {
    assert.equal(point.pdfId, 'shown');
    assert.equal(point.page, 1);
    assert.ok(point.x > 40 && point.x < 150 && point.y > 60 && point.y < 82, JSON.stringify(point));
  }
  assert.ok(Math.abs(requests[0].x - requests[1].x) < 1);
  assert.ok(Math.abs(requests[0].y - requests[1].y) < 1);
  // Keep the edge hit test and event in the same frame after the source jump
  // resizes the pane. The two double-clicks above still use native input.
  const span = '.textLayer span[role=presentation]';
  await evaluate(`document.querySelector('${span}').scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })`);
  await until(() => evaluate(`new Promise(resolve => requestAnimationFrame(() => {
    const glyph = document.querySelector('${span}');
    const page = glyph?.closest('.page');
    const r = glyph?.getBoundingClientRect();
    const area = page?.querySelector('.canvasWrapper')?.getBoundingClientRect();
    if (!r?.width || !area?.width) return resolve(false);
    const x = r.left - 2, y = (r.top + r.bottom) / 2;
    const target = document.elementFromPoint(x, y);
    if (x < area.left || x > area.right || y < area.top || y > area.bottom ||
      target?.closest('.page') !== page) return resolve(false);
    target.dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, detail: 2
    }));
    resolve(true);
  }))`), 'The first glyph edge is not ready for a click');
  await until(() => requests.length === 3, 'No lookup beside first glyph');
  assert.ok(Math.abs(requests[2].x - 40) < 1, JSON.stringify(requests[2]));

});

test('a PDF click in two overlapping text runs uses the closer row even if the native caret is above', {
  skip: !existsSync(chromium), timeout: 30000
}, async t => {
  const mock = editorApi(), upper = 'Upper sample from the diagram.', lower = 'Lower sample from the caption.';
  mock.disk.text = upper + '\n' + lower;
  mock.project.build = builtPdf('overprinted');
  const browser = await openEditor(t, { fullPage: true, route: async (req, res, url) => {
    if (url.pathname === '/api/latex/pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' }).end(testPdf('',
        'BT /F1 15 Tf 30 95 Td (' + upper + ') Tj 0 -18 Td (' + lower + ') Tj ET'));
    } else if (url.pathname === '/api/latex/synctex') res.end(JSON.stringify({ source: { path: 'main.tex', line: 1 } }));
    else return mock.route(req, res, url);
    return true;
  } });
  await browser.load(1);
  const point = await until(() => browser.evaluate(`(() => {
    const spans = [...document.querySelectorAll('.textLayer span[role=presentation]')];
    const a = spans.find(s => s.textContent.startsWith('Upper')), b = spans.find(s => s.textContent.startsWith('Lower'));
    if (!a || !b) return;
    const lower = b.getBoundingClientRect(), upper = a.getBoundingClientRect();
    const x = lower.left + 5, y = Math.round((lower.top + lower.bottom)/2);
    a.style.translate = '0 ' + (lower.top - upper.top - upper.height/4) + 'px';
    const overlap = a.getBoundingClientRect();
    if (y < overlap.top || y > overlap.bottom) throw Error('The glyph boxes must overlap');
    document.caretPositionFromPoint = () => ({offsetNode: a.firstChild, offset: 1});
    return {x,y};
  })()`), 'No PDF text');
  for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) {
    await browser.call('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount});
  }
  await until(() => browser.evaluate("document.querySelector('.flash-hit')?.textContent === 'Lower' && latexTest.source.cursor().line === 2"),
    'Upper native caret took the click from the lower text');
});

test('the preview recovers across token rotation, plugin reload, file changes and repeated hidden PDF updates', {
  skip: !existsSync(chromium), timeout: 70000
}, async t => {
  const mock = editorApi();
  mock.project.build = builtPdf(1);
  mock.token = 'second';
  // The document initially carries the old token, like a tab kept open across a server restart.
  let initial = true;
  const route = async (req, res, url) => {
    const handled = await mock.route(req, res, url);
    if (url.pathname === '/latex/' && initial) { initial = false; res.setHeader('X-Test-Token', 'first'); }
    return handled;
  };
  const { evaluate, load } = await openEditor(t, { route, fullPage: true });
  const runPoll = () => evaluate('void latexTest.poll(); true');
  const shown = id => evaluate('latexTest.state.pdfId === ' + JSON.stringify(id));
  const show = id => until(() => shown(id), 'PDF was not shown ' + id);
  await load(1);
  await show(1);
  assert.deepEqual(mock.pdfTokens.slice(0, 2), ['first', 'second']);
  assert.equal(await evaluate("document.querySelector('meta[name=hub-token]').content"), 'second');
  await until(() => evaluate("document.querySelector('#pdf-viewer .textLayer')?.textContent.includes('PDF 1')"), 'first PDF was not rendered');

  mock.token = 'third';
  mock.pdfText = 'Restarted';
  mock.project.build = builtPdf(1);
  // A watch endpoint would also reject the old token on a real restart.
  mock.expireWatch = true;
  await runPoll();
  await show(1);
  await until(() => evaluate("document.querySelector('#pdf-viewer .textLayer')?.textContent.includes('Restarted')"), 'the restarted PDF reused stale bytes');
  mock.pdfText = 'Re-enabled plugin';
  await evaluate('setTestPlugins(false); setTestPlugins(true); true');
  await until(() => evaluate("document.querySelector('#pdf-viewer .textLayer')?.textContent.includes('Re-enabled plugin')"), 'plugin re-enabling reused stale bytes');

  mock.project.build = builtPdf(2);
  mock.pdfFailure = true;
  await runPoll();
  await until(() => evaluate("document.querySelector('#build-state').textContent.includes('preview unavailable')"), 'the PDF failure was hidden');
  assert.equal(await shown(1), true);
  assert.equal(await evaluate("document.querySelector('.pdf-frame').classList.contains('stale')"), true);
  mock.pdfFailure = false;
  mock.compileResult = mock.project.build;
  await evaluate("document.querySelector('#compile').click(); true");
  await show(2);
  assert.equal(await evaluate("document.querySelector('#build-state').classList.contains('ok')"), true);

  Object.assign(mock.disk, { text: 'external, larger file\n', size: 22, hash: '30' });
  await runPoll();
  await until(() => evaluate("latexTest.source.text().startsWith('external, larger')"), 'external edit with equal mtime was ignored');
  await evaluate('window.shortNetwork = true; true');
  let stalled = false;
  mock.watch = async () => { stalled = true; await delay(450); };
  await runPoll();
  await until(() => stalled, 'watch was never issued');
  mock.watch = null;
  await delay(220);
  const watches = mock.watchCount;
  await runPoll();
  await until(() => mock.watchCount > watches, 'timed-out watch kept the polling lock');
  await evaluate('window.shortNetwork = false; true');

  mock.project.root = 'other.tex';
  mock.project.files = ['other.tex'];
  mock.project.build = idleBuild;
  await runPoll();
  await until(() => evaluate("latexTest.state.project.root === 'other.tex' && !latexTest.pdf.loaded && document.querySelector('#tree').textContent.includes('other.tex')"), 'another tab changed root but the tree or preview stayed stale');
  mock.project.build = builtPdf('session-3');
  mock.pdfText = 'Hidden revision';
  await evaluate("document.querySelector('[data-view=source]').click(); true");
  await runPoll();
  await show('session-3');
  await evaluate("document.querySelector('[data-view=split]').click(); true");
  await until(() => evaluate("document.querySelector('#pdf-viewer .textLayer')?.textContent.includes('Hidden revision')"), 'PDF loaded while hidden did not render');

  // Use the real bundled viewer and workers, independently of the polling interval.
  await evaluate('setTestPlugins(false); true');
  const pdfData = [...testPdf('Repeated opens')];
  const active = await evaluate('(async () => { for (let i = 0; i < 24; i++) { if (!await latexTest.pdf.open(new Uint8Array(' + JSON.stringify(pdfData) + '))) throw Error("PDF did not open"); } return window.testWorkers; })()');
  assert.ok(active >= 1, 'the test exercised real workers');
  await until(() => evaluate('window.testWorkers === 1'), 'old PDF workers were not released');
  await evaluate('latexTest.pdf.close(); true');
  await until(() => evaluate('window.testWorkers === 0'), 'the last PDF worker was not released');
  const onceCount = await evaluate("(async () => { const { EventBus } = await import('/vendor/pdfjs/pdf_viewer.min.mjs'); const bus = new EventBus(); let count = 0; bus.on('pagesinit', () => count++, { once: true }); bus.dispatch('pagesinit'); bus.dispatch('pagesinit'); return count; })()");
  assert.equal(onceCount, 1);
});

async function until(check, failure) {
  for (let i = 0; i < 180; i++) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  assert.fail(failure);
}

test('TeX shortcut follows focus, and settings update open editors immediately', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const mock = editorApi();
  mock.disk.text = 'word word word\n';
  const calls = [];
  const app = await readFile(new URL('index.html', publicRoot), 'utf8');
  const ui = await readFile(new URL('app.js', publicRoot), 'utf8');
  const styles = app.match(/<link[^\n]+href="\/(?:tokens|style|star-sea|spaceport|deep-space|workbench-surfaces|settings|mobile-responsive)\.css[^\n]+/g);
  const scripts = app.match(/<script[^\n]+src="\/(?:theme|i18n|world-keybinds|world-player-skins|latex-keybinds|settings)\.js[^\n]+/g);
  const dialog = app.match(/<dialog id="settings-dialog"[\s\S]*?<\/dialog>/)[0];
  const el = ui.match(/const el = \(tag,[\s\S]*?\n};/)[0];
  const route = async (req, res, url) => {
    if (url.pathname === '/keyboard-host') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">${styles.join('\n')}
        ${url.searchParams.has('remote') ? '<meta name="starport-mobile-channel" content="1">' : ''}
        <script>${el}
          const t = (...args) => StarportI18n.t(...args);
          const api = async () => ({ version: 1, plugins: [{ id: 'latex', title: 'LaTeX 编辑器',
            description: 'Edit LaTeX and preview the PDF.', active: true, enabled: true }] });
        </script>${scripts.join('\n')}</head><body><input id="chat-input">
        ${dialog}<div id="editors"></div><script>window.latexTest = {};</script></body>`);
      return true;
    }
    if (url.pathname === '/api/latex/project' && url.searchParams.get('chatId') === 'setup') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ root: null, tex: true }));
      return true;
    }
    if (url.pathname === '/api/latex/synctex') {
      let body = '';
      for await (const chunk of req) body += chunk;
      calls.push({ method: req.method, ...JSON.parse(body) });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"boxes":[]}');
      return true;
    }
    return mock.route(req, res, url);
  };
  const { evaluate, load, call } = await openEditor(t, { route, fullPage: true });
  await call('Page.bringToFront');
  await load(1);
  await until(() => evaluate('!!latexTest.state.file'), 'standalone source did not load');
  await evaluate('latexTest.source.focus()');
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'd', code: 'KeyD', modifiers: 2, windowsVirtualKeyCode: 68 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'd', code: 'KeyD', modifiers: 2, windowsVirtualKeyCode: 68 });
  await until(() => calls.length === 1, 'standalone Ctrl+D did not jump');

  await load(1, '/keyboard-host');
  await evaluate(`
    window.frame = (id, query) => {
      const iframe = document.createElement('iframe');
      iframe.id = id;
      iframe.src = '/latex/?embed=1&' + query;
      iframe.style.cssText = 'width:100%;height:430px';
      document.querySelector('#editors').append(iframe);
    };
    frame('dock', 'chat=test');
    frame('setup-frame', 'chat=setup');
    frame('world', 'chat=world&world=1');
    window.tex = id => document.getElementById(id).contentWindow;
    window.editor = () => tex('dock').latexTest.source.view;
    window.titleFor = id => tex(id).document.querySelector('#to-pdf')?.title;
    window.press = (id, selector, options = {}) => {
      const page = id ? tex(id) : window;
      const node = page.document.querySelector(selector);
      if (!node) throw Error('Missing shortcut target ' + selector);
      if (node.tabIndex < 0 && !node.isContentEditable) node.tabIndex = -1;
      node.focus();
      if (page.document.activeElement !== node || !page.document.hasFocus()) throw Error('Could not focus ' + selector);
      const keyCode = (options.code || 'KeyD').match(/^Key([A-Z])$/)?.[1].charCodeAt(0) || 0;
      const event = new page.KeyboardEvent('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, keyCode,
        bubbles: true, cancelable: true, ...options });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    };
  `);
  await until(() => evaluate(`tex('dock').latexTest?.state.file && tex('world').latexTest?.state.file &&
    !!tex('setup-frame').document.querySelector('#setup input')`), 'TeX frames did not load');
  const press = (id, selector, options) => evaluate(`press(${JSON.stringify(id)}, ${JSON.stringify(selector)}, ${JSON.stringify(options ?? {})})`);
  const ranges = () => evaluate('editor().state.selection.ranges.length');
  await evaluate('editor().dispatch({ selection: { anchor: 0, head: 4 } })');
  assert.equal(await press('dock', '.cm-content'), true);
  await until(() => calls.length === 2, 'docked Ctrl+D did not jump');
  assert.deepEqual(calls[1], { method: 'POST', chatId: 'test', to: 'pdf', path: 'main.tex', line: 1, column: 4 });
  assert.equal(await ranges(), 1);
  assert.equal(await press('dock', '.cm-content', { repeat: true }), true);
  assert.equal(await press('dock', '.cm-content', { isComposing: true, key: 'Process' }), false);
  assert.equal(await press('dock', '#pdf-container', { keyCode: 229 }), false);
  for (const mods of [{ shiftKey: true }, { altKey: true }, { ctrlKey: false, altKey: true }]) {
    assert.equal(await press('dock', '#pdf-container', mods), false, JSON.stringify(mods));
  }
  await evaluate(`tex('dock').document.querySelector('#tree-toggle').click();
    for (const selector of ['#problems', '#banner']) {
      const node = tex('dock').document.querySelector(selector);
      node.hidden = false;
      node.tabIndex = -1;
    }
    press('dock', '.cm-content', { key: 'f', code: 'KeyF' });`);
  for (const selector of ['.cm-textfield', '#pdf-container', '#tree-pane', '#bar', '#problems', '#banner', 'body']) {
    assert.equal(await press('dock', selector), true, selector);
  }
  await evaluate(`tex('dock').latexTest.setView('pdf')`);
  assert.equal(await press('dock', '#pdf-container'), true);
  assert.equal(await press('dock', '#pdf-container', { key: 'f', code: 'KeyF' }), true);
  assert.equal(await evaluate(`tex('dock').latexTest.state.view`), 'split');
  assert.equal(await evaluate(`tex('dock').document.activeElement?.getAttribute('name')`), 'search');
  await evaluate(`tex('dock').latexTest.setView('split')`);
  assert.equal(await press('setup-frame', '#setup input'), true);
  await evaluate('editor().dispatch({ selection: { anchor: 0, head: 4 } })');
  assert.equal(await press('dock', '.cm-content', { key: 'L', code: 'KeyL', shiftKey: true }), true);
  assert.equal(await ranges(), 3, 'Ctrl+Shift+L still selects every match');
  assert.equal(await press(null, '#chat-input'), false);
  await delay(100);
  assert.equal(calls.length, 2);

  await evaluate(`StarportSettings.open('plugins')`);
  await until(() => evaluate(`!!document.querySelector('.settings-latex-record')`), 'settings shortcut did not render');
  assert.equal(await press(null, '.settings-latex-record'), false);
  await evaluate(`document.querySelector('.settings-latex-record').click()`);
  assert.equal(await press(null, '.settings-latex-record', { key: 'Alt', code: 'AltLeft', ctrlKey: false, altKey: true }), true);
  assert.equal(await evaluate(`document.querySelector('.settings-latex-record').classList.contains('capturing')`), true);
  assert.equal(await press(null, '.settings-latex-record', { key: 'Escape', code: 'Escape', ctrlKey: false }), true);
  assert.equal(await evaluate(`document.querySelector('#settings-dialog').open && !document.querySelector('.settings-latex-record').classList.contains('capturing')`), true);
  await evaluate(`document.querySelector('.settings-latex-record').click()`);
  const custom = { key: 'j', code: 'KeyJ', altKey: true };
  assert.equal(await press(null, '.settings-latex-record', custom), true);
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('starport-latex-keybinds')).overrides.toPdf`),
    { ctrl: true, alt: true, shift: false, meta: false, code: 'KeyJ' });
  await until(() => evaluate(`['dock','world','setup-frame'].every(id => titleFor(id)?.endsWith('Ctrl+Alt+J'))`), 'TeX frames did not receive the custom shortcut');
  await evaluate(`document.querySelector('#settings-dialog').close(); editor().dispatch({ selection: { anchor: 0, head: 4 } });`);
  assert.equal(await press('dock', '.cm-content'), true, 'CodeMirror handled the released Ctrl+D');
  assert.equal(await ranges(), 2);
  assert.equal(await press('dock', '#pdf-container', custom), true);
  assert.equal(await press('dock', '#pdf-container'), false);
  assert.equal(await press('setup-frame', '#setup input', custom), true);
  assert.equal(await press(null, '#chat-input', custom), false);
  assert.equal(await press('world', '.cm-content', custom), true);
  assert.equal(await press('dock', '.cm-content', custom), true);
  await until(() => calls.length === 4, 'custom shortcut did not jump once per source pane');
  await evaluate(`tex('world').setTestPlugins(false)`);
  assert.equal(await press('world', '#plugin-disabled', custom), false);
  await evaluate(`StarportI18n.setLanguage('zh')`);
  await until(() => evaluate(`titleFor('dock')?.includes('在 PDF 中找到光标所在的位置 · Ctrl+Alt+J')`), 'translated tooltip lost its custom shortcut');

  await evaluate(`StarportSettings.open('plugins'); document.querySelector('.settings-latex-reset').click()`);
  await until(() => evaluate(`titleFor('dock')?.endsWith('Ctrl+D') && titleFor('world')?.endsWith('Ctrl+D')`), 'reset did not update open frames');
  const colors = new Set();
  for (const theme of ['sea', 'port', 'deep-space']) {
    for (const width of [900, 390]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: false });
      const layout = await evaluate(`(async () => {
        StarportTheme.set(${JSON.stringify(theme)});
        const dialog = document.querySelector('#settings-dialog');
        const row = document.querySelector('.settings-latex-keys');
        const panel = dialog.querySelector('.settings-panels');
        const button = row.querySelector('button');
        const kbd = button.querySelector('kbd');
        // Let the theme's button transition finish before comparing colors.
        await Promise.allSettled(button.getAnimations().map(animation => animation.finished));
        const probe = document.createElement('span');
        probe.style.cssText = 'background-color:var(--field);color:var(--accent)';
        row.append(probe);
        const style = getComputedStyle(button), expected = getComputedStyle(probe);
        const result = { field: style.backgroundColor, accent: getComputedStyle(kbd).color,
          themed: style.backgroundColor === expected.backgroundColor && getComputedStyle(kbd).color === expected.color,
          appearance: style.appearance, overflow: [dialog, panel, row, button, kbd].some(node => node.scrollWidth > node.clientWidth + 1),
          bounds: [...row.querySelectorAll('button')].every(node => node.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1) };
        probe.remove();
        return result;
      })()`);
      assert.equal(layout.themed, true, `${theme} ${width}: theme tokens ${JSON.stringify(layout)}`);
      assert.equal(layout.appearance, 'none', `${theme} ${width}: appearance`);
      assert.equal(layout.overflow, false, `${theme} ${width}: overflow`);
      assert.equal(layout.bounds, true, `${theme} ${width}: controls fit`);
      colors.add(layout.field + '/' + layout.accent);
    }
  }
  assert.equal(colors.size, 3, 'each theme has its own palette');
  await load(1, '/keyboard-host?remote=1');
  await evaluate(`StarportSettings.open('plugins')`);
  await until(() => evaluate(`document.querySelector('.settings-latex-record')?.disabled &&
    document.querySelector('.settings-latex-reset')?.disabled`), 'remote shortcut controls should be disabled');
});

async function fixture(sourceURL, visualURL) {
  const { createSource } = await import(sourceURL);
  const { createVisual } = await import(visualURL);
  let reported;
  const pane = document.querySelector('#editor');
  const source = createSource(pane, {
    onChange() {}, onCursor() {}, onSelection(value) { reported = value; }
  });
  const { view } = source;
  const image = { src: '/figure.svg', width: 90, height: 54 };
  const visual = createVisual({
    t: text => text,
    figure: async () => image,
    graphic: name => name === 'failed' ? Promise.reject(Error('missing image')) :
      name === 'loading' ? new Promise(() => {}) : Promise.resolve(image)
  });
  const selected = String.raw`In both examples the transport operators determine the local operator dictionary while the bottom Hamiltonian $H_{\mathrm{bot}}$ stays fixed [Eqs.~(\ref{eq_X_cube_H_bot}) and (\ref{eq_Haah_H_bot})]`;
  const paragraph = '    \\bluetext{' + selected + '.}';
  const tikz = '\\begin{tikzpicture} \\draw (0,0)--(1,1); \\end{tikzpicture}';
  const formula = '$\\underbrace{' + 'm'.repeat(36) + '}$';
  const load = (multiple = false) => {
    const lines = Array.from({ length: 640 }, () => 'Short text.');
    lines[593] = '\\includegraphics{loaded}';
    if (multiple) {
      lines[590] = tikz;
      lines[591] = '\\includegraphics{loading}';
      lines[592] = '\\includegraphics{failed}';
      lines[594] = '$$a = b$$';
      lines[595] = formula;
    }
    if (multiple === 'swap') {
      lines[595] = '$x$';
      lines[597] = '$x$';
    }
    lines[599] = paragraph;
    lines[600] = '    The X-cube slab relates the line symmetries and twist.';
    source.load(lines.join('\n'));
    source.setVisual(visual.extension);
    source.reveal(600, { flash: false });
  };
  const line = number => view.state.doc.line(number);
  const bounds = () => {
    const from = line(600).from + paragraph.indexOf(selected);
    return { from, to: from + selected.length };
  };
  const metrics = () => {
    const gutter = view.dom.querySelector('.cm-lineNumbers .cm-activeLineGutter');
    const active = view.dom.querySelector('.cm-activeLine');
    const rects = [...view.dom.querySelectorAll('.cm-selectionBackground')].map(node => node.getBoundingClientRect());
    if (!gutter || !active || !rects.length) return null;
    const lineBox = active.getBoundingClientRect(), gutterBox = gutter.getBoundingClientRect();
    return {
      top: gutterBox.top - lineBox.top, bottom: gutterBox.bottom - lineBox.bottom,
      spill: Math.max(...rects.map(rect => Math.max(lineBox.top - rect.top, rect.bottom - lineBox.bottom, 0))),
      rectangles: rects.length,
      color: getComputedStyle(view.dom.querySelector('.cm-selectionBackground')).backgroundColor,
      reported
    };
  };
  const point = (pos, side) => {
    const { left, top, bottom } = view.coordsAtPos(pos, side);
    return { x: left + side * 0.5, y: (top + bottom) / 2 };
  };
  const swapBases = () => [596, 598].map(number => {
    const { node } = view.domAtPos(line(number).from);
    return (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest('.cm-line').querySelector('.katex-html > .base');
  });
  window.latexTest = {
    source, view, visual, pane, load, line, metrics, point, selected,
    select() {
      const { from, to } = bounds();
      view.dispatch({ selection: { anchor: from, head: to } });
    },
    points() {
      const { from, to } = bounds();
      return [point(from, 1), point(to, -1), point(line(601).from + 8, 1)];
    },
    hit(point) { return view.state.doc.lineAt(view.posAtCoords(point)).number; },
    revealed() { return view.dom.querySelector('.cm-activeLine')?.textContent.includes(String.raw`$H_{\mathrm{bot}}$`); },
    layoutSwap(wideFirst) {
      const measure = view.plugin(visual.extension[2]).measure;
      // Keep the height of the glyphs fixed while swapping the intrinsic widths.
      swapBases().forEach((base, i) => {
        if (!base.querySelector('.fixture-width')) {
          const width = document.createElement('span');
          width.className = 'fixture-width';
          width.style.cssText = 'display:inline-block;width:var(--fixture-width-' + i + ')';
          base.append(width);
          // Keep scrollbar appearance from changing height before the class swap.
          base.style.scrollbarWidth = 'none';
        }
        pane.style.setProperty('--fixture-width-' + i, (i === Number(!wideFirst) ? 500 : 80) + 'px');
      });
      measure();
    },
    swapMetrics() {
      const bases = swapBases();
      const middle = line(597).from;
      const { node } = view.domAtPos(middle + 1);
      return {
        overflow: bases.map(base => base.classList.contains('vis-overflow')),
        height: view.contentDOM.getBoundingClientRect().height,
        middleTop: node.parentElement.closest('.cm-line').getBoundingClientRect().top,
        mapTop: view.documentTop + view.lineBlockAt(middle).top
      };
    }
  };
}

test('deep-space source selection stays readable on the active line with or without focus', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { evaluate, load, mouse, call } = await openEditor(t);
  await load(1);
  const [start, end] = await evaluate(`(() => {
    document.documentElement.dataset.theme = 'deep-space';
    const { source, view, point } = latexTest;
    source.load('% selected comment     unselected text');
    return [point(0, 1), point(23, -1)];
  })()`);
  await mouse('mousePressed', start);
  await mouse('mouseMoved', end);
  await mouse('mouseReleased', end);
  for (const focused of [true, false]) {
    if (!focused) await evaluate('latexTest.view.contentDOM.blur()');
    const metrics = await until(() => evaluate(`(() => {
      const { view } = latexTest;
      const bg = view.dom.querySelector('.cm-selectionBackground');
      if (!bg || view.hasFocus !== ${focused}) return null;
      const r = bg.getBoundingClientRect();
      const selected = view.dom.querySelector('.cm-line .tex-selected-ink');
      return {
        text: view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
        ink: selected && getComputedStyle(selected.firstElementChild || selected).color,
        background: getComputedStyle(bg).backgroundColor.match(/\\d+/g).map(Number),
        x: Math.floor(r.right - 4), y: Math.floor(r.top + 2)
      };
    })()`), 'Source selection did not render');
    assert.equal(metrics.text, '% selected comment     ');
    assert.equal(metrics.ink, 'rgb(255, 248, 238)');
    const { data } = await call('Page.captureScreenshot', {
      clip: { x: metrics.x, y: metrics.y, width: 1, height: 1, scale: 1 }
    });
    const pixel = await sharp(Buffer.from(data, 'base64')).removeAlpha().raw().toBuffer();
    assert.deepEqual([...pixel], metrics.background, 'the active line must not tint the selection');
  }
});

test('wrapped LaTeX selection stays on its source line at 1x and 1.5x DPR', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { evaluate, load } = await openEditor(t);
  const results = [];
  for (const dpr of [1, 1.5]) {
    await load(dpr);
    await evaluate('latexTest.load()');
    await until(() => evaluate('document.querySelector(".vis-picture img")?.naturalWidth'), 'Picture did not load');
    await evaluate('latexTest.select()');
    const metrics = await until(() => evaluate('latexTest.metrics()'), 'Selection did not render');
    t.diagnostic(JSON.stringify({ dpr, top: metrics.top, bottom: metrics.bottom, spill: metrics.spill }));
    results.push(metrics);
  }
  for (const { top, bottom, spill, reported } of results) {
    assert.ok(Math.abs(top) <= 1 && Math.abs(bottom) <= 1 && spill <= 1, 'gutter, text and selection must align');
    assert.deepEqual([reported.fromLine, reported.toLine], [600, 600]);
  }
});

test('visual widgets, pointer drag and source mode stay aligned in Edge', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { evaluate, load, mouse } = await openEditor(t);
  for (const dpr of [1, 1.5]) {
    await load(dpr);
    await evaluate('latexTest.load(true)');
    await until(() => evaluate(String.raw`document.querySelectorAll('.vis-picture img').length === 2 &&
      [...document.querySelectorAll('.vis-picture img')].every(img => img.naturalWidth) &&
      document.querySelector('.vis-picture.loading') && document.querySelector('.vis-picture.failed') &&
      document.querySelector('.vis-math.block') && !!document.querySelector('.vis-overflow')`),
    'Visual widgets did not render');
    const checkSelection = async phase => {
      const selected = await evaluate('latexTest.selected');
      const metrics = await until(() => evaluate(`(() => {
        if (latexTest.view.measureScheduled !== -1) return null;
        const metrics = latexTest.metrics();
        return metrics && metrics.reported?.text === latexTest.selected &&
          Math.abs(metrics.top) <= 1 && Math.abs(metrics.bottom) <= 1 && metrics.spill <= 1 ? metrics : null;
      })()`), phase + ': gutter, selection overlay and text did not align');
      const { top, bottom, spill, color, reported } = metrics;
      t.diagnostic(JSON.stringify({ dpr, phase, top, bottom, spill }));
      assert.ok(Math.abs(top) <= 1 && Math.abs(bottom) <= 1 && spill <= 1, phase);
      assert.equal(color, 'rgb(51, 93, 127)');
      assert.deepEqual(reported, { fromLine: 600, toLine: 600, text: selected }, phase);
    };
    const drag = async (phase, visualMode = true) => {
      await evaluate('latexTest.source.reveal(600, { flash: false })');
      const [start, end, next] = await evaluate('latexTest.points()');
      assert.ok(end.y > start.y + 80, 'test paragraph must wrap across several rows');
      assert.deepEqual(await evaluate(JSON.stringify([end, next]) + '.map(latexTest.hit)'), [600, 601]);
      await mouse('mousePressed', start);
      await mouse('mouseMoved', end);
      if (visualMode) {
        assert.equal(await evaluate('latexTest.view.state.field(latexTest.visual.extension[0]).held'), true);
        assert.equal(await evaluate('latexTest.revealed()'), false);
      }
      await checkSelection(phase + ' during drag');
      await mouse('mouseReleased', end);
      await until(() => evaluate(visualMode ?
        'latexTest.revealed() && !latexTest.view.state.field(latexTest.visual.extension[0]).held' :
        'latexTest.revealed()'), 'Selected source did not stay visible after release');
      await checkSelection(phase + ' after release');
      for (const number of [600, 601]) {
        const point = await evaluate('latexTest.point(latexTest.line(' + number + ').from + 7, 1)');
        await mouse('mousePressed', point);
        await mouse('mouseReleased', point);
        assert.equal(await evaluate('latexTest.source.cursor().line'), number);
      }
    };
    await drag('visual');
    await evaluate('latexTest.source.reveal(591, { column: 12, flash: false })');
    const preview = await until(() => evaluate(String.raw`(() => {
      const picture = document.querySelector('.vis-picture.preview');
      if (!picture?.querySelector('img')?.naturalWidth) return null;
      const style = getComputedStyle(picture);
      return { top: style.marginTop, bottom: style.marginBottom, divider: style.borderTopStyle, inset: style.paddingTop };
    })()`), 'Picture preview did not render');
    assert.deepEqual(preview, { top: '6px', bottom: '6px', divider: 'dashed', inset: '4px' });
    await evaluate('latexTest.pane.style.width = "850px"; latexTest.source.reveal(600, { flash: false })');
    await until(() => evaluate('!document.querySelector(".vis-overflow")'), 'Widening did not remove inline overflow');
    await evaluate('latexTest.pane.style.width = "338px"');
    await until(() => evaluate('!!document.querySelector(".vis-overflow")'), 'Narrowing did not restore inline overflow');
    await evaluate('document.fonts.dispatchEvent(new Event("loadingdone"))');
    await until(() => evaluate('latexTest.view.measureScheduled === -1'), 'Font measurements did not settle');
    await evaluate('latexTest.source.setVisual([])');
    await drag('source', false);
    await evaluate('latexTest.source.setVisual(latexTest.visual.extension)');
    await drag('visual again');
    await delay(150);
    assert.equal(await evaluate('latexTest.view.measureScheduled'), -1, 'Editor measurement settles');

    await evaluate('latexTest.load("swap")');
    await until(() => evaluate('[...document.querySelectorAll(".vis-picture img")].filter(img => img.naturalWidth).length === 2'),
      'Images did not finish loading before height swap');
    await evaluate('latexTest.layoutSwap(true)');
    await until(() => evaluate('latexTest.swapMetrics().overflow.join() === "true,false" && latexTest.view.measureScheduled === -1'),
      'First formula did not begin scrolling');
    const before = await evaluate('latexTest.swapMetrics()');
    await evaluate('latexTest.layoutSwap(false)');
    await until(() => evaluate('latexTest.swapMetrics().overflow.join() === "false,true" && latexTest.view.measureScheduled === -1'),
      'Overflow did not move to the second formula');
    const after = await evaluate('latexTest.swapMetrics()');
    t.diagnostic(JSON.stringify({ dpr, phase: 'balanced overflow swap', before, after }));
    assert.equal(after.height, before.height, 'the two row changes must cancel in the total height');
    assert.ok(Math.abs(after.middleTop - before.middleTop) > 5, 'the middle line must visibly move');
    assert.ok(Math.abs(after.middleTop - after.mapTop) <= 1, 'CodeMirror must remeasure the moved line');
  }
});

async function doubleClickPdf({ evaluate, call }, text, character = null, height = 0.5) {
  const point = await until(() => evaluate(`((text, character, height) => {
    const span = [...document.querySelectorAll('.textLayer span[role=presentation]')].find(item => item.textContent.includes(text));
    if (!span) return null;
    span.scrollIntoView({ block: 'center', inline: 'nearest' });
    const range = document.createRange(), node = span.firstChild;
    const start = node.textContent.indexOf(text) + (character ?? 0);
    range.setStart(node, start);
    range.setEnd(node, start + (character === null ? text.length : 1));
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width * 0.35, y: rect.top + rect.height * height };
  })(${JSON.stringify(text)}, ${JSON.stringify(character)}, ${height})`), 'PDF text not found: ' + text);
  for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) {
    await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount });
  }
}

test('PDF text runs preserve wrap and script context and land near unprinted anchors', {
  skip: !existsSync(chromium), timeout: 30000
}, async t => {
  const lines = [
    String.raw`\redtext{Independent measurements establish the optical mul\-tiplication remains stable across the experiment.`,
    String.raw`The effective operator $H_{\mathrm{bot}}^2$ controls emission from the sample.`,
    'The optical apparatus, calibrated carefully, emitted photons.',
    String.raw`Compare these results \eqref{equation} for well controlled systems.`,
    String.raw`The expression $C = \bigl[H, O\bigr] + R$ connects measured quantities.`,
    String.raw`\begin{align}`,
    String.raw`P &= 131312 \\[6pt]`,
    String.raw`Q &= 232323 + \frac{676767}{454545}`,
    String.raw`\end{align}`,
    'The last physical line closes the argument.}'
  ];
  const pdf = testPdf('', [
    'BT /F1 10 Tf 1 0 0 1 32 155 Tm (Independent measurements establish the) Tj',
    '/F1 9 Tf ( optical ) Tj /F1 10 Tf (mul-) Tj',
    '1 0 0 1 32 143 Tm (tiplication) Tj /F1 9 Tf ( remains ) Tj /F1 10 Tf (stable across the experiment.) Tj',
    '1 0 0 1 32 124 Tm (The effective operator H) Tj',
    '/F1 6 Tf -3 Ts (bot) Tj 5 Ts (2) Tj 0 Ts /F1 10 Tf ( controls emission from the sample.) Tj',
    '1 0 0 1 32 106 Tm (The optical apparatus, calibrated carefully, emitted photons.) Tj',
    String.raw`1 0 0 1 32 89 Tm (Compare these results \(9\) for well controlled systems.) Tj`,
    '1 0 0 1 32 73 Tm (The expression C = [H, O] + R connects measured quantities.) Tj',
    '1 0 0 1 32 53 Tm (P = 131312) Tj',
    '1 0 0 1 32 37 Tm (Q = 232323 + 676767 454545) Tj ET'
  ].join('\n'));
  const mock = editorApi();
  const text = lines.join('\n');
  Object.assign(mock.disk, { text, size: text.length });
  mock.project.build = builtPdf('text-runs');
  const route = async (req, res, url) => {
    if (url.pathname === '/api/latex/pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
    } else if (url.pathname === '/api/latex/synctex') {
      for await (const _ of req) { /* drain the request */ }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ source: { path: 'main.tex', line: lines.length } }));
    } else {
      return mock.route(req, res, url);
    }
    return true;
  };
  const browser = await openEditor(t, { route, fullPage: true });
  const { load, evaluate } = browser;
  await load(1.5);
  const runs = await until(() => evaluate(`(() => {
    const spans = [...document.querySelectorAll('.textLayer span[role=presentation]')];
    return spans.length && spans.map(span => ({ text: span.textContent, x: span.offsetLeft, y: span.offsetTop }));
  })()`), 'PDF text layer did not render');
  const run = word => runs.find(item => item.text.trim() === word);
  assert.ok(run('mul-').x > run('tiplication').x + 30, JSON.stringify(runs));
  assert.ok(run('bot').y > run('2').y, JSON.stringify(runs));

  // Make spaces independent of the font's glyph widths, including renderers that
  // would otherwise keep the whitespace at the ends of the neighboring runs.
  const overlaps = await evaluate(`(() => {
    const spans = [...document.querySelectorAll('.textLayer span[role=presentation]')];
    function placeSpace(left, right, kind) {
      const a = spans.find(span => span.textContent.trim() === left);
      const b = spans.find(span => span.textContent.trim() === right);
      a.firstChild.data = left;
      b.firstChild.data = right;
      while (a.nextSibling !== b) {
        const node = a.nextSibling;
        if (!node || node.textContent.trim() || node.nodeName === 'BR') throw Error('Expected adjacent PDF runs');
        node.remove();
      }
      const spacer = kind === 'text' ? document.createTextNode(' ') : document.createElement('span');
      spacer.textContent = ' ';
      if (kind === 'presentation') spacer.setAttribute('role', 'presentation');
      b.before(spacer);
      const shift = a.getBoundingClientRect().right - b.getBoundingClientRect().left - 1;
      b.style.translate = shift + 'px';
      return a.getBoundingClientRect().right - b.getBoundingClientRect().left;
    }
    return [
      placeSpace('Independent measurements establish the', 'optical', 'element'),
      placeSpace('optical', 'mul-', 'presentation'),
      placeSpace('tiplication', 'remains', 'text')
    ];
  })()`);
  assert.ok(overlaps.every(overlap => overlap >= 0.5), 'text runs must overlap despite explicit spaces: ' + overlaps);

  async function expectClick(line, sourceWord, target = sourceWord, character = null, end = false) {
    await doubleClickPdf(browser, target, character);
    const column = lines[line - 1].indexOf(sourceWord) + (end ? sourceWord.length : 0);
    await until(() => evaluate(`latexTest.source.cursor().line === ${line} && latexTest.source.cursor().column === ${column}`),
      'reverse SyncTeX missed the expected location for ' + target);
    assert.equal(await evaluate("document.querySelector('.flash-hit')?.textContent || ''"), end ? '' : sourceWord);
  }
  await expectClick(1, String.raw`mul\-tiplication`, 'tiplication');
  await expectClick(1, 'optical');
  await expectClick(2, 'operator', 'bot', 0, true);
  await expectClick(3, 'apparatus', 'apparatus,', 'apparatus'.length, true);
  await expectClick(3, 'calibrated', 'calibrated carefully', 'calibrated'.length, true);
  await expectClick(4, 'results', '(9)', 1, true);
  await expectClick(5, 'H', '[H, O]', 1);
  await expectClick(8, '676767');
  await expectClick(8, '454545');
});

test('forward SyncTeX checks the next page after a weak match and keeps the mark through rendering', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const text = 'A carefully designed optical probe confirms the predicted resonance under controlled conditions.';
  const mock = editorApi();
  Object.assign(mock.disk, { text, size: text.length });
  mock.project.build = builtPdf('distant');
  const pdf = testPdf('', [...Array(48).fill('BT /F1 11 Tf 20 100 Td (Earlier work) Tj ET'),
    'BT /F1 11 Tf 20 100 Td (probe confirms the) Tj ET',
    'BT /F1 10 Tf 20 100 Td (A carefully designed optical probe confirms the) Tj 0 -13 Td (predicted resonance under controlled conditions.) Tj ET']);
  const route = async (req, res, url) => {
    if (url.pathname === '/api/latex/pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
      return true;
    }
    if (url.pathname !== '/api/latex/synctex') return mock.route(req, res, url);
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body).to === 'pdf' ? { boxes: [{ page: 49, left: 18, top: 65, width: 260, height: 42 }] }
      : { source: { path: 'main.tex', line: 1 } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    return true;
  };
  const browser = await openEditor(t, { route, fullPage: true });
  const { load, evaluate } = browser;
  await load(1);
  await until(() => evaluate("document.querySelector('.page[data-page-number=\"1\"] .textLayer span')"), 'initial page did not render');
  assert.equal(await evaluate("!!document.querySelector('.page[data-page-number=\"50\"] .canvasWrapper')"), false);
  await evaluate(`latexTest.source.reveal(1, {column: ${text.indexOf('probe')}, flash: false}); true`);
  await evaluate('latexTest.toPdf()');
  const result = await until(() => evaluate(`(() => {
    const page = document.querySelector('.page[data-page-number="50"]');
    const box = page?.querySelector('.sync-box'), canvas = page?.querySelector('.canvasWrapper canvas');
    const span = page?.querySelector('.textLayer span');
    if (!box || !canvas?.width || !span?.textContent.includes('optical probe')) return false;
    const range = document.createRange(), start = span.textContent.indexOf('probe');
    range.setStart(span.firstChild, start);
    range.setEnd(span.firstChild, start + 'probe'.length);
    const word = range.getBoundingClientRect(), mark = box.getBoundingClientRect();
    return { overlaps: mark.left < word.right && mark.right > word.left && mark.top < word.bottom && mark.bottom > word.top,
      narrow: mark.width <= word.width * 2 };
  })()`), 'page 50 finished without its SyncTeX mark');
  assert.deepEqual(result, { overlaps: true, narrow: true });
  await doubleClickPdf(browser, 'optical probe');
  assert.equal(await evaluate("!!document.querySelector('.sync-box')"), false);
});

test('compiled PDF double-click refines macros, math, wrapped lines, and file switches', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { execFile } = await import('node:child_process'), { promisify } = await import('node:util');
  const { writeFile } = await import('node:fs/promises'), { basename } = await import('node:path');
  const { findTex, querySyncTex, synctexEdit, synctexView } = await import('../src/latex/build.mjs');
  const tex = await findTex().catch(() => null), exec = promisify(execFile);
  const engine = tex && join(tex.dir, process.platform === 'win32' ? 'pdflatex.exe' : 'pdflatex');
  if (!tex?.synctex || !await exec(engine, ['--version'], { timeout: 20000, windowsHide: true }).then(() => true, () => false)) {
    t.skip('pdflatex and SyncTeX are unavailable');
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'starport-synctex-real-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const lines = [
    String.raw`\documentclass[twocolumn]{article}`,
    String.raw`\usepackage{amsmath,xcolor}`,
    String.raw`\newcommand{\redtext}[1]{\textcolor{red}{#1}}`,
    String.raw`\begin{document}`,
    'An ordinary first source line approaches the sample from the left and',
    'Ordinarymiddle introduces the unique optical detection process.',
    'The final physical line closes this paragraph.', '',
    String.raw`\redtext{Crimsonfirst begins the colored paragraph with experimental evidence`,
    'Crimsonmiddle is the next physical source line and describes measured values.',
    'The last physical line closes the argument.}', '',
    String.raw`\begin{align}`,
    String.raw`  a &= 131312 + \frac{131313}{131314}\\[6pt]`,
    String.raw`  b &= 232323 + 232324`,
    String.raw`\end{align}`, '',
    'Long paragraph with much text about the optical apparatus and the target geometry. '.repeat(7) +
      String.raw`\mbox{Softanchor} identifies the last portion of this single physical source line.`,
    '', String.raw`The formula $x = 654321 + y$ describes the sample.`,
    String.raw`\newpage\input{part.tex}`,
    String.raw`\clearpage\null\clearpage\null\clearpage\null\clearpage`,
    'Forwardfirst measures a new sample while independent tests continue further down the page and',
    'Forwardtarget verifies the reproducible observations.',
    String.raw`\end{document}`
  ];
  const mainText = lines.join('\n');
  const partText = 'Subfilefirst starts another input file that uses its own physical source lines.\nSubfiletarget describes the experiment in the right column.\n\n';
  await writeFile(join(dir, 'main.tex'), mainText);
  await writeFile(join(dir, 'part.tex'), partText);
  const pdfPath = join(dir, 'main.pdf');
  await exec(engine, ['-synctex=1', '-halt-on-error', '-interaction=nonstopmode', 'main.tex'], { cwd: dir, timeout: 20000, windowsHide: true });
  const pdf = await readFile(pdfPath);
  const snapshot = { bytes: await readFile(join(dir, 'main.synctex.gz')), ext: '.synctex.gz' };
  const mock = editorApi(), hits = [];
  Object.assign(mock.disk, { text: mainText, size: mainText.length });
  mock.project.files.push('part.tex');
  mock.project.build = builtPdf('real');
  let blockLookup, blockFile;
  const route = async (req, res, url) => {
    if (url.pathname === '/api/latex/pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/latex/file' && url.searchParams.get('path') === 'part.tex') {
      if (blockFile) await blockFile();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...mock.disk, path: 'part.tex', text: partText }));
      return true;
    }
    if (url.pathname !== '/api/latex/synctex') return mock.route(req, res, url);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const point = JSON.parse(raw);
    assert.equal('context' in point, false);
    if (point.to === 'pdf') {
      const boxes = await querySyncTex(snapshot, pdf => synctexView({
        ...point, pdf, file: join(dir, point.path), sourceDir: dir, synctex: tex.synctex
      }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ boxes }));
      return true;
    }
    const hit = await synctexEdit({ ...point, pdf: pdfPath, synctex: tex.synctex });
    hits.push(hit);
    if (blockLookup) await blockLookup();
    const source = hit && { path: basename(hit.file), line: hit.line };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ source }));
    return true;
  };
  const browser = await openEditor(t, { route, fullPage: true });
  const { evaluate, load } = browser;
  await load(1.5);
  const click = word => doubleClickPdf(browser, word);
  async function cursor(line, column, path = 'main.tex') {
    await until(() => evaluate(`latexTest.state.path === ${JSON.stringify(path)} && latexTest.source.cursor().line === ${line} && latexTest.source.cursor().column === ${column}`),
      'Reverse SyncTeX did not reach ' + path + ':' + line + ':' + column);
  }
  async function jump(word, line) {
    await click(word);
    await cursor(line, lines[line - 1].indexOf(word));
  }
  async function forward(word, line) {
    await evaluate(`latexTest.source.reveal(${line}, {column: ${lines[line - 1].indexOf(word)}, flash: false}); true`);
    await evaluate('latexTest.toPdf()');
    await until(() => evaluate(`(() => {
      const box = document.querySelector('.sync-box');
      const span = [...(box?.closest('.page')?.querySelectorAll('.textLayer span[role=presentation]') ?? [])]
        .find(span => span.textContent.includes(${JSON.stringify(word)}));
      if (!span) return false;
      const range = document.createRange(), start = span.textContent.indexOf(${JSON.stringify(word)});
      range.setStart(span.firstChild, start);
      range.setEnd(span.firstChild, start + ${word.length});
      const hit = range.getBoundingClientRect(), mark = box.getBoundingClientRect();
      return mark.left < hit.right && mark.right > hit.left && mark.top < hit.bottom && mark.bottom > hit.top &&
        mark.width < hit.width * 2 && mark.height < hit.height * 2;
    })()`), 'Forward SyncTeX did not narrow the box to ' + word);
  }
  await jump('Ordinarymiddle', 6);
  await jump('Crimsonfirst', 9);
  assert.equal(hits.at(-1).line, 11);
  await jump('131313', 14);
  await jump('131314', 14);
  await jump('232323', 15);
  assert.equal(hits.at(-1).line, 16);
  await jump('Softanchor', 18);
  const themeMarks = await until(() => evaluate(`(() => {
    const view = latexTest.source.view, anchor = view.state.selection.main.anchor;
    const hit = document.querySelector('.flash-hit');
    if (view.measureScheduled !== -1 || hit?.textContent !== 'Softanchor') return null;
    const samples = ['sea', 'port', 'deep-space'].map(theme => {
      document.documentElement.dataset.theme = theme;
      const rect = hit.getBoundingClientRect();
      const line = hit.closest('.cm-line').getBoundingClientRect(), editor = view.scrollDOM.getBoundingClientRect();
      const pos = view.coordsAtPos(anchor + 1);
      return { text: hit.textContent, color: getComputedStyle(hit).backgroundColor, height: line.height,
        aligned: view.posAtCoords({ x: pos.left, y: (pos.top + pos.bottom) / 2 }) === anchor + 1,
        centered: Math.abs((rect.top + rect.bottom - editor.top - editor.bottom) / 2) < 60 };
    });
    return samples.every(mark => mark.aligned && mark.centered) ? samples : null;
  })()`), 'Softanchor highlight did not align and center in all themes');
  assert.equal(new Set(themeMarks.map(mark => mark.color)).size, 3);
  assert.ok(themeMarks.every(mark => mark.text === 'Softanchor' && mark.aligned && mark.centered));
  const unmarked = await until(() => evaluate(`!document.querySelector('.flash-hit') &&
    latexTest.source.view.domAtPos(latexTest.source.view.state.selection.main.anchor).node.parentElement.closest('.cm-line').getBoundingClientRect().height`),
    'highlight did not clear');
  assert.ok(themeMarks.every(mark => mark.height === unmarked));
  await forward('Softanchor', 18);
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.textLayer')).some(layer => layer.textContent.includes('Forwardtarget'))"), false);
  await forward('Forwardtarget', 24);
  await forward('Ordinarymiddle', 6);

  await evaluate("document.querySelector('#visual-mode').click(); true");
  assert.equal(await evaluate('latexTest.state.visual'), true);
  await jump('654321', 20);
  assert.equal(await evaluate("document.querySelector('.flash-hit')?.textContent"), '654321');
  assert.equal(await evaluate(`(() => {
    const view = latexTest.source.view, anchor = view.state.selection.main.anchor;
    const rect = view.coordsAtPos(anchor + 1);
    return view.posAtCoords({x: rect.left, y: (rect.top + rect.bottom) / 2}) === anchor + 1;
  })()`), true);

  let release, reached = false;
  blockLookup = () => { blockLookup = null; reached = true; return new Promise(resolve => { release = resolve; }); };
  await click('Crimsonfirst');
  await until(() => reached, 'first lookup was not pending');
  await jump('Ordinarymiddle', 6);
  release();
  await delay(100);
  await cursor(6, 0);

  reached = false;
  blockFile = () => { blockFile = null; reached = true; return new Promise(resolve => { release = resolve; }); };
  await click('Subfiletarget');
  await until(() => reached, 'cross-file lookup was not pending');
  await jump('Crimsonfirst', 9);
  release();
  await delay(100);
  await cursor(9, lines[8].indexOf('Crimsonfirst'));
  await click('Subfiletarget');
  await cursor(2, 0, 'part.tex');
});

for (const layout of ['article', 'twocolumn', 'revtex4-2']) {
  test('compiled illustration, caption and body double-clicks in ' + layout, {
    skip: !existsSync(chromium), timeout: 90000
  }, async t => {
    const { execFile } = await import('node:child_process'), { promisify } = await import('node:util');
    const { writeFile } = await import('node:fs/promises'), { basename } = await import('node:path');
    const { findTex, synctexHits } = await import('../src/latex/build.mjs');
    const tex = await findTex(), exec = promisify(execFile);
    if (!tex?.synctex) return t.skip('TeX unavailable');
    const dir = await mkdtemp(join(tmpdir(), 'starport-synctex-figure-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10 }));
    const options = { cwd: dir, windowsHide: true, timeout: 20000 };
    const assets = new Map();
    const packages = ['standalone.cls', 'tikz.sty', layout === 'revtex4-2' ? 'revtex4-2.cls' : 'subcaption.sty',
      'example-image.png', 'example-image.jpg'];
    for (const name of packages) {
      const path = await exec(join(tex.dir, 'kpsewhich'), [name], options).then(r => r.stdout.trim(), () => '');
      if (!path) return t.skip(name + ' unavailable');
      if (/\.(png|jpg)$/.test(name)) assets.set(name, await readFile(path));
    }
    const build = async (name, source) => {
      await writeFile(join(dir, name + '.tex'), source);
      await exec(join(tex.dir, 'pdflatex'), ['-synctex=1', '-halt-on-error', '-interaction=nonstopmode', name + '.tex'], options);
      return readFile(join(dir, name + '.pdf'));
    };
    const graphic = await build('plot', String.raw`\documentclass{standalone}
\usepackage{tikz}
\begin{document}
\begin{tikzpicture}
\draw (0,0) rectangle (3,1);
\node at (2,.7) {Legend};
\node[rotate=90] at (.3,.5) {axis};
\node at (1.5,0) {ticks};
\end{tikzpicture}
\end{document}`);
    assets.set('plot.pdf', graphic);
    const two = layout !== 'article', rev = layout === 'revtex4-2';
    const heading = rev ? '\\documentclass[reprint]{revtex4-2}' : '\\documentclass' + (two ? '[twocolumn]' : '') + '{article}';
    const float = two ? 'figure*' : 'figure';
    const body = 'Bodytarget measures the field after the illustration.';
    const tail = 'Floattarget starts immediately below the deferred plot.';
    const main = [heading, '\\usepackage{graphicx,tikz}', ...(rev ? [] : ['\\usepackage{subcaption}']),
      '\\begin{document}', '\\setlength{\\abovecaptionskip}{-3pt}', '\\setlength{\\textfloatsep}{0pt}',
      '\\begin{' + float + '}[t]', '\\centering', '\\includegraphics[trim=0 4 0 0,clip]{plot.pdf}',
      '\\caption{Capstart measures the optical Capmiddle and Capend.}', '\\end{' + float + '}',
      ...Array(32).fill('% spacer'), '\\section{Experiment}', '\\input{part}', '\\clearpage',
      '\\begin{center}', '\\includegraphics[height=1cm]{example-image.png}\\\\[-4pt]',
      'Rastertarget follows the image.', '\\end{center}',
      '\\begin{figure}[h]', '\\caption{Upper caption}', '\\centering', '\\includegraphics[height=1cm]{example-image.jpg}',
      '\\end{figure}', '\\noindent Undertarget follows this illustration.', '\\par',
      '\\begin{minipage}{\\columnwidth}', '\\includegraphics[trim=0 -3pt 0 0]{plot.pdf}\\par\\vspace{-6pt}',
      'Minitarget follows the axis.', '\\end{minipage}', '\\par',
      '\\tikz\\draw (0,0) rectangle (2,1);\\\\',
      'Tikztarget follows the diagram.', '\\par',
      ...(rev ? [] : ['\\begin{figure}[h]', '\\begin{subfigure}{\\columnwidth}', '\\includegraphics{plot.pdf}',
        '\\caption{Subtarget}', '\\end{subfigure}', '\\end{figure}']),
      ...(two ? [] : ['\\clearpage Earlier text.\\par\\suppressfloats[t]', '\\setlength{\\textfloatsep}{-5pt}',
        '\\begin{figure}[t]', '\\includegraphics{plot.pdf}', '\\end{figure}', ...Array(24).fill('% spacer'),
        '\\section{Later}', '\\newpage\\input{tail}']),
      '\\end{document}'].join('\n');
    await writeFile(join(dir, 'part.tex'), body + '\\par\n');
    if (!two) await writeFile(join(dir, 'tail.tex'), tail + '\\par\n');
    const pdf = await build('main', main);
    const mock = editorApi();
    Object.assign(mock.disk, { text: main, size: main.length });
    mock.project.files.push('part.tex');
    if (!two) mock.project.files.push('tail.tex');
    mock.project.build = builtPdf('figures');
    let lastHit;
    const route = async (req, res, url) => {
      const endpoint = url.pathname;
      if (endpoint === '/api/latex/pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
      } else if (endpoint === '/api/latex/graphic') {
        const name = url.searchParams.get('name');
        const mime = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg' };
        res.writeHead(200, { 'content-type': mime[name.split('.').at(-1)] }).end(assets.get(name));
      } else if (endpoint === '/api/latex/file' && ['part.tex', 'tail.tex'].includes(url.searchParams.get('path'))) {
        const path = url.searchParams.get('path');
        res.end(JSON.stringify({ ...mock.disk, path, text: (path === 'part.tex' ? body : tail) + '\\par\n' }));
      } else if (endpoint === '/api/latex/synctex') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const point = JSON.parse(raw);
        const hits = await synctexHits({ ...point, synctex: tex.synctex, pdf: join(dir, 'main.pdf') });
        lastHit = { point, hits };
        const hit = hits[0];
        res.end(JSON.stringify({ source: hit && { path: basename(hit.file), line: hit.line } }));
      } else return mock.route(req, res, url);
      return true;
    };
    const browser = await openEditor(t, { route, fullPage: true });
    await browser.load(1.5);
    await until(() => browser.evaluate('!!latexTest.state.file'), 'Source did not load');
    await browser.evaluate("document.querySelector('#visual-mode').click(); true");
    assert.equal(await browser.evaluate('latexTest.state.visual'), true);
    for (const word of ['Capstart', 'Capmiddle', 'Capend', 'Bodytarget', 'Rastertarget', 'Undertarget',
      'Minitarget', 'Tikztarget', ...(rev ? [] : ['Subtarget']), ...(two ? [] : ['Floattarget'])]) {
      const path = word === 'Floattarget' ? 'tail.tex' : word === 'Bodytarget' ? 'part.tex' : 'main.tex';
      const lines = (path === 'tail.tex' ? tail : path === 'part.tex' ? body : main).split('\n');
      if (path === 'tail.tex') await browser.evaluate("document.querySelector('.pdfViewer .page:last-child').scrollIntoView(); true");
      const line = 1 + lines.findIndex(s => s.includes(word)), column = lines[line - 1].indexOf(word);
      for (const height of [0.2, 0.5, 0.8]) {
        lastHit = null;
        await browser.evaluate('latexTest.source.reveal(1); true');
        await doubleClickPdf(browser, word, null, height);
        await until(() => lastHit, 'No reverse request for ' + word);
        await until(() => browser.evaluate(`(() => {
          const view = latexTest.source.view, rect = view.coordsAtPos(view.state.selection.main.head);
          const port = view.scrollDOM.getBoundingClientRect(), cursor = latexTest.source.cursor();
          return latexTest.state.path === ${JSON.stringify(path)} && cursor.line === ${line} && cursor.column === ${column}
            && document.querySelector('.flash-hit')?.textContent === ${JSON.stringify(word)}
            && rect && rect.bottom >= port.top && rect.top <= port.bottom;
        })()`), word + ' at height ' + height + ' expected ' + [path, line, column] + ', SyncTeX ' + JSON.stringify(lastHit));
      }
    }
  });
}


for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
  test(engine + ' resolves overlapping graphic boxes and preserves a graphic jump after loading', {
    skip: !existsSync(chromium), timeout: 90000
  }, async t => {
    const { execFile } = await import('node:child_process'), { promisify } = await import('node:util');
    const { writeFile } = await import('node:fs/promises'), { basename } = await import('node:path');
    const { findTex, synctexHits } = await import('../src/latex/build.mjs');
    const tex = await findTex(), exec = promisify(execFile);
    if (!tex?.synctex) return t.skip('TeX unavailable');
    const dir = await mkdtemp(join(tmpdir(), 'starport-graphic-overlap-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10 }));
    const options = { cwd: dir, windowsHide: true, timeout: 60000, env: { ...process.env, TEXMFCACHE: dir, TEXMFVAR: dir } };
    const compiler = join(tex.dir, engine);
    if (!await exec(compiler, ['--version'], options).then(() => true, () => false)) return t.skip(engine + ' unavailable');
    const mock = editorApi();
    const body = 'Overlapping text below the deferred graphic has a distinct ending.\\par';
    const main = [
      '\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}',
      'Earlier text.\\par\\suppressfloats[t]', '\\setlength{\\textfloatsep}{-18pt}',
      '\\begin{figure}[t]', '\\includegraphics{plot.pdf}', '\\end{figure}',
      ...Array(40).fill('% spacer'), '\\section{Later}', '\\newpage\\input{part}',
      '\\clearpage\\noindent\\includegraphics[trim=0 15bp 0 0,clip]{plot.pdf}\\par',
      '\\noindent Clippedtarget begins below the trimmed graphic.\\par',
      ...Array(320).fill('% source lines'), '\\clearpage\\noindent',
      '\\includegraphics[width=180bp]{large.png}', '\\par\\vspace{-16pt}',
      '\\noindent Rasteranchor starts below the image.\\par',
      ...Array(90).fill('% trailing lines'), '\\end{document}'
    ].join('\n');
    let pdf, png, response, holdGraphic, imageRequests = 0;
    const browser = await openEditor(t, { fullPage: true, route: async (req, res, url) => {
      if (url.pathname === '/api/latex/pdf') res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
      else if (url.pathname === '/api/latex/graphic') {
        if (url.searchParams.get('name') === 'large.png') {
          imageRequests++;
          await holdGraphic;
          await delay(150);
          res.writeHead(200, { 'content-type': 'image/png' }).end(png);
        } else res.writeHead(200, { 'content-type': 'application/pdf' }).end(await readFile(join(dir, 'plot.pdf')));
      } else if (url.pathname === '/api/latex/file' && url.searchParams.get('path') === 'part.tex') {
        res.end(JSON.stringify({ ...mock.disk, path: 'part.tex', text: body }));
      } else if (url.pathname === '/api/latex/synctex') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const point = JSON.parse(raw);
        const hits = await synctexHits({ ...point, synctex: tex.synctex, pdf: join(dir, 'main.pdf') });
        response = hits.map(hit => ({ path: basename(hit.file), line: hit.line }));
        res.end(JSON.stringify({ source: response[0] }));
      } else return mock.route(req, res, url);
      return true;
    } });
    png = Buffer.from(await browser.evaluate(`(() => {
      const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
      const ctx = c.getContext('2d'); ctx.fillRect(0, 0, 1600, 1040);
      return c.toDataURL().split(',')[1];
    })()`), 'base64');
    await writeFile(join(dir, 'large.png'), png);
    await writeFile(join(dir, 'plot.tex'), String.raw`\documentclass{standalone}
\begin{document}
\setlength{\unitlength}{1bp}\begin{picture}(180,96)
\put(0,30){\rule{180bp}{60bp}}
\put(0,5){Hidden axis label}
\end{picture}
\end{document}`);
    await writeFile(join(dir, 'main.tex'), main);
    await writeFile(join(dir, 'part.tex'), body);
    for (const file of ['plot.tex', 'main.tex']) {
      await exec(compiler, ['-synctex=1', '-halt-on-error', '-interaction=nonstopmode', file], options);
    }
    pdf = await readFile(join(dir, 'main.pdf'));
    Object.assign(mock.disk, { text: main, size: main.length });
    mock.project.files.push('part.tex');
    mock.project.build = builtPdf('overlap');
    await browser.load(1.5);
    await until(() => browser.evaluate('!!latexTest.state.file'), 'Source did not load');
    await browser.evaluate("document.querySelector('#visual-mode').click(); true");
    await until(() => browser.evaluate("document.querySelectorAll('.pdfViewer .page').length >= 4"), 'PDF did not load');
    const sourceLine = word => main.split('\n').findIndex(line => line.includes(word)) + 1;
    for (const [index, word] of ['Overlapping', 'Clippedtarget', 'Rasteranchor', 'Rasteranchor'].entries()) {
      const page = Math.min(index + 2, 4);
      await browser.evaluate(`document.querySelector('.page[data-page-number="${page}"]').scrollIntoView(); true`);
      await browser.evaluate("latexTest.source.reveal(1); true");
      await delay(100);
      response = null;
      await doubleClickPdf(browser, word);
      await until(() => response, 'No SyncTeX response');
      await delay(400);
      const got = await browser.evaluate(`(() => {
        const view = latexTest.source.view, r = view.coordsAtPos(view.state.selection.main.head);
        const port = view.scrollDOM.getBoundingClientRect();
        const img = document.querySelector('.vis-picture[title="large.png"] img');
        return { path: latexTest.state.path, cursor: latexTest.source.cursor(), flash: document.querySelector('.flash-hit')?.textContent,
          displacement: r && (r.bottom + r.top - port.bottom - port.top)/2, loaded: img?.naturalWidth,
          width: img?.clientWidth };
      })()`);
      const expected = index === 0 ? { path: 'part.tex', line: 1, column: 0 } :
        { path: 'main.tex', line: sourceLine(word), column: 10 };
      assert.equal(got.flash, word, JSON.stringify({response, got}));
      assert.deepEqual({ path: got.path, ...got.cursor }, expected);
      if (index >= 2) {
        assert.equal(imageRequests, 1);
        assert.equal(got.loaded, 1600);
        assert.ok(got.width < 1600 && Math.abs(got.displacement) <= 20, JSON.stringify(got));
      }
    }
    if (engine === 'pdflatex') {
      // Hold a fresh load until the reader scrolls away from the jump.
      let release;
      holdGraphic = new Promise(done => { release = done; });
      t.after(release);
      await browser.load(1.5);
      await until(() => browser.evaluate("!!latexTest.state.file && document.querySelectorAll('.pdfViewer .page').length >= 4"), 'PDF did not reopen');
      await browser.evaluate("document.querySelector('#visual-mode').click(); document.querySelector('.page:last-child').scrollIntoView(); true");
      await doubleClickPdf(browser, 'Rasteranchor');
      await until(() => imageRequests === 2 && browser.evaluate("document.querySelector('.flash-hit')?.textContent === 'Rasteranchor'"),
        'Cold jump did not reach the loading image');
      // Flash decorations are applied before CodeMirror measures and centers the jump.
      // Let the jump reach the viewport before simulating the reader scrolling away.
      await until(() => browser.evaluate(`(() => {
        const view = latexTest.source.view, port = view.scrollDOM.getBoundingClientRect();
        const caret = view.coordsAtPos(view.state.selection.main.head);
        return !!caret && Math.abs((caret.top + caret.bottom - port.top - port.bottom) / 2) <= view.defaultLineHeight;
      })()`), 'Cold jump did not finish centering');
      await browser.evaluate("latexTest.source.view.scrollDOM.scrollTop = 0; true");
      await browser.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))');
      release();
      await delay(350);
      assert.equal(await browser.evaluate('latexTest.source.view.scrollDOM.scrollTop'), 0);
    }
  });
}
