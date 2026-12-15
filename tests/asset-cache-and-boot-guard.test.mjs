import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { createHub, ROOT } from '../src/server.mjs';
import { createCollaborationHub } from '../src/collaboration/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

const immutable = 'private, max-age=86400, immutable';
const revalidate = 'private, no-cache';
const stale = 'private, max-age=86400, stale-while-revalidate=604800';
const hex16 = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const codeRefs = html => [...html.matchAll(/(?:src|href)="(\/[^"?#]+\.(?:m?js|css))([?#][^"]*|)"/g)];
const registry = { list: async () => [], record() {} };

async function fixture(t, { copy = false, group = false, intercept } = {}) {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-boot-'));
  let hub, browser, listening = false;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { if (listening) await hub.close(); }
      finally { await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); }
    }
  });
  const root = copy ? sandbox : ROOT;
  const publicDir = join(root, 'public');
  if (copy) {
    await cp(join(ROOT, 'public'), publicDir, {
      recursive: true,
      filter: path => basename(path) !== 'world'
    });
    const dependency = 'node_modules/dompurify/dist';
    await mkdir(join(root, dependency), { recursive: true });
    await cp(join(ROOT, dependency, 'purify.min.js'), join(root, dependency, 'purify.min.js'));
  }
  const dataDir = join(sandbox, 'data');
  await mkdir(dataDir);
  hub = group ? createCollaborationHub({ root, dataDir, port: 0 }) :
    createHub({ root, dataDir, port: 0, registry, mobilePort: 0 });
  if (intercept) {
    const [handler] = hub.server.listeners('request');
    hub.server.off('request', handler);
    hub.server.on('request', (req, res) => {
      if (!intercept(req, res)) handler(req, res);
    });
  }
  const origin = 'http://127.0.0.1:' + await hub.listen();
  listening = true;
  return {
    hub, origin, publicDir, request: (path, options) => fetch(origin + path, options),
    write: (file, content) => writeFile(join(publicDir, file), content),
    async open() { return browser = await startEdge(join(sandbox, 'edge')); }
  };
}

test('unchanged planet entry modules pick up edited dependencies on revalidation', async t => {
  const { request, write, publicDir } = await fixture(t, { copy: true });
  await mkdir(join(publicDir, 'world'), { recursive: true });
  await write('world/index.html', '<script type="module" src="/world/main.js"></script>');
  await write('world/main.js', 'import("./dependency.js");');
  await write('world/dependency.js', 'export default 1;');

  const entry = codeRefs(await (await request('/world/')).text())[0][2];
  const path = '/world/dependency.js';
  const initial = await request(path);
  const etag = initial.headers.get('etag');
  const options = { headers: { 'If-None-Match': etag } };
  assert.equal(initial.headers.get('cache-control'), revalidate);
  assert.equal((await request(path, options)).status, 304);
  await write('world/dependency.js', 'export default 22;');
  assert.equal(codeRefs(await (await request('/world/')).text())[0][2], entry);
  const updated = await request(path, options);
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.get('etag'), etag);
  assert.equal(await updated.text(), 'export default 22;');
});

test('planet state marks legacy desks while preserving canonical desk routing', async t => {
  const { hub, request } = await fixture(t);
  const parent = hub.store.newChat({ title: 'Main' });
  const legacy = hub.store.newChat({ title: '[工位] Old desk' });
  const desk = hub.store.newChat({ title: 'Renamed', options: { desk: { parentChatId: parent.id } } });
  const get = async suffix => (await request('/api/state' + suffix, {
    headers: { 'X-Hub-Token': hub.token }
  })).json();
  const planet = (await get('?surface=planet')).chats;
  assert.deepEqual(planet.find(chat => chat.id === legacy.id).options.desk, { legacy: true });
  assert.equal(planet.find(chat => chat.id === parent.id).options.desk, undefined);
  assert.ok(!planet.some(chat => chat.id === desk.id));
  assert.equal(hub.store.chat(desk.id).options.desk.parentChatId, parent.id);
  assert.equal((await get('')).chats.find(chat => chat.id === legacy.id).options.desk, undefined);
});

test('entry HTML derives versions from file bytes and checks versioned cache requests', async t => {
  const { hub, request } = await fixture(t);
  const source = await readFile(join(ROOT, 'public/index.html'), 'utf8');
  assert.doesNotMatch(source, /\?v=/);
  for (const [, path, suffix] of codeRefs(source)) {
    assert.equal(suffix, '', path);
    const file = path === '/vendor/purify.min.js' ? 'node_modules/dompurify/dist/purify.min.js' : 'public' + path;
    assert.ok(existsSync(join(ROOT, file)), file);
  }
  const { windowId } = await hub.groupWindows.create(null);
  for (const path of ['/', '/index.html', '/latex/', '/mobile/index.html', '/mobile/remote.html', '/world/', '/world/index.html', '/group-windows/' + windowId]) {
    const page = await request(path);
    assert.equal(page.status, 200, path);
    assert.equal(page.headers.get('cache-control'), 'no-store', path);
    const refs = codeRefs(await page.text());
    assert.ok(refs.length, path);
    await Promise.all(refs.map(async ([, file, suffix]) => {
      if (file.startsWith('/vendor/')) {
        assert.equal(suffix, '');
        return;
      }
      const asset = await request(file + suffix);
      assert.equal(asset.status, 200, file);
      assert.equal(suffix, '?v=' + hex16(Buffer.from(await asset.arrayBuffer())), file);
      assert.equal(asset.headers.get('cache-control'), immutable, file);
      const etag = asset.headers.get('etag');
      assert.match(etag, /^"[\w-]+"$/);
      if (file === '/app.js' || file === '/style.css') {
        const conditional = await request(file + suffix, { headers: { 'If-None-Match': etag } });
        assert.equal(conditional.status, 304);
        assert.equal(conditional.headers.get('cache-control'), immutable);
        for (const version of ['', '?v=0.2.28', '?v=0000000000000000']) {
          const old = await request(file + version, { headers: { 'If-None-Match': etag } });
          assert.equal(old.status, 304);
          assert.equal(old.headers.get('cache-control'), revalidate);
          assert.equal(old.headers.get('etag'), etag);
        }
      }
    }));
  }
  const world = await request('/world/');
  const version = (await world.text()).match(/name="world-assets-version" content="([^"]+)"/)[1];
  const manifest = await request('/world/assets/manifest.json?v=' + version);
  assert.equal(manifest.headers.get('cache-control'), stale);
  const floor = (await manifest.json()).assets.find(asset => asset.category === 'floor');
  const image = await request('/world/assets/' + floor.webp + '?v=' + floor.webpVersion);
  assert.equal(image.headers.get('cache-control'), stale);
  assert.equal(hex16(Buffer.from(await image.arrayBuffer())), floor.webpVersion);

  for (const path of ['/vendor/marked.min.js', '/assets/star-sea.webp']) {
    const asset = await request(path, { method: 'HEAD' });
    assert.equal(asset.status, 200, path);
    assert.equal(asset.headers.get('cache-control'), stale, path);
  }
  const wrongVendorVersion = await request('/vendor/marked.min.js?v=wrong', { method: 'HEAD' });
  assert.equal(wrongVendorVersion.status, 200);
  assert.equal(wrongVendorVersion.headers.get('cache-control'), revalidate);
  assert.match(wrongVendorVersion.headers.get('etag'), /^"[\w-]+"$/);
});

test('HTML stamps an edited file again and leaves missing files, vendors and external URLs alone', async t => {
  const { request, write } = await fixture(t, { copy: true });
  await write('index.html', [
    '<script src="/upgrade.js?keep=1&amp;v=manual#fragment"></script>',
    '<script src="/fixture-missing.js?v=keep"></script><link href="//example.invalid/style.css">',
    '<link href=/vendor/katex.min.css>'
  ].join('\n'));
  const first = 'globalThis.release = 1;';
  const second = 'globalThis.release = 22;';
  await write('upgrade.js', first);
  const before = await (await request('/')).text();
  assert.ok(before.includes('/upgrade.js?keep=1&amp;v=' + hex16(first) + '#fragment'));
  assert.match(before, /\/fixture-missing\.js\?v=keep/);
  assert.match(before, /\/\/example\.invalid\/style\.css/);
  assert.match(before, /href=\/vendor\/katex\.min\.css/);
  const current = await request('/upgrade.js?v=' + hex16(first));
  assert.equal(current.headers.get('cache-control'), immutable);
  const etag = current.headers.get('etag');
  await current.arrayBuffer();
  await write('upgrade.js', second);
  assert.ok((await (await request('/')).text()).includes('v=' + hex16(second)));
  const obsolete = await request('/upgrade.js?v=' + hex16(first), { headers: { 'If-None-Match': etag } });
  assert.equal(obsolete.status, 200);
  assert.equal(obsolete.headers.get('cache-control'), revalidate);
  assert.equal(await obsolete.text(), second);
});

const browserOptions = { skip: !existsSync(edge), timeout: 60000 };
const go = (browser, url) => browser.call('Page.navigate', { url });
const titles = '[...document.querySelectorAll("#groups .chat-link")].map(node => node.textContent.trim())';
const saved = ['Existing conversation A', 'Existing conversation B'];
function seed(hub) {
  const project = hub.store.workbench.create({ name: 'Existing project' });
  for (const title of saved) hub.store.newChat({ title, project_id: project.id, project_bound: 1, world_visible: 0 });
}
async function assertChats(browser) {
  await browser.wait('(' + titles + ').length === 2', 'Both saved conversations are visible');
  assert.deepEqual((await browser.evaluate(titles)).sort(), saved);
}

test('persistent Edge cache upgrades the actual workbench without manual versions or console errors', browserOptions, async t => {
  const counts = new Map();
  const { hub, origin, publicDir, write, open } = await fixture(t, {
    copy: true,
    intercept(req) {
      if (req.url.startsWith('/app-start.js')) counts.set(req.url, (counts.get(req.url) || 0) + 1);
    }
  });
  seed(hub);
  const html = await readFile(join(publicDir, 'index.html'), 'utf8');
  const startup = await readFile(join(publicDir, 'app-start.js'), 'utf8');
  const marker = '<button id="legacy-upgrade-btn" type="button">Legacy</button>';
  const v1 = startup.replace("'use strict';", "'use strict';\n$('#legacy-upgrade-btn').onclick = () => {};\n");
  await write('index.html', html.replace(/<body[^>]*>/, '$&' + marker));
  await write('app-start.js', v1);
  const browser = await open();
  await go(browser, origin);
  await assertChats(browser);
  const first = '/app-start.js?v=' + hex16(v1);
  const initialRequests = counts.get(first);
  assert.ok(initialRequests >= 1);
  const secondWindow = await browser.newWindow();
  await go(secondWindow, origin + '/?visit=warm-cache');
  await assertChats(secondWindow);
  assert.equal(counts.get(first), initialRequests, 'Edge actually reused its cached V1 script');
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(secondWindow.errors, []);

  await write('app-start.js', startup);
  await write('index.html', html);
  await secondWindow.call('Page.reload');
  await secondWindow.wait('location.search === "?visit=warm-cache" && !document.querySelector("#legacy-upgrade-btn")');
  await assertChats(secondWindow);
  assert.ok(counts.get('/app-start.js?v=' + hex16(startup)) >= 1);
  assert.deepEqual(secondWindow.errors, []);
});

test('missing controls, a header exception and a temporary state failure recover in Edge', browserOptions, async t => {
  let unavailable = true, stateRequests = 0, events = 0;
  const { hub, origin, publicDir, write, open } = await fixture(t, {
    copy: true,
    intercept(req, res) {
      if (req.url.startsWith('/api/events?')) events++;
      if (req.url !== '/api/state?surface=workbench') return;
      stateRequests++;
      if (!unavailable) return;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Fixture state temporarily unavailable' }));
      return true;
    }
  });
  seed(hub);
  const html = await readFile(join(publicDir, 'index.html'), 'utf8');
  const layout = await readFile(join(publicDir, 'app-layout.js'), 'utf8');
  await write('index.html', html.replace('id="theme-cover-button"', 'id="fixture-removed"'));
  await write('app-layout.js', layout + '\nrenderHeader = () => { throw Error("Fixture header failed"); };\n');
  const browser = await open();
  await go(browser, origin);
  await browser.wait('!!document.querySelector("#groups .workbench-recovery")');
  assert.match(await browser.evaluate('document.querySelector("#groups").textContent'), /still in the database.*Fixture state/);
  assert.equal(await browser.evaluate('!!document.querySelector("#groups .empty-groups")'), false);
  await until(() => events > 0, 'the live event connection opened even though state failed');
  const previousAttempts = stateRequests;
  await browser.click('#groups .workbench-recovery button:first-of-type');
  await until(() => stateRequests > previousAttempts, 'the retry button requested fresh state');
  unavailable = false;
  await assertChats(browser);
  assert.equal(await browser.evaluate('!!document.querySelector("#groups .workbench-recovery")'), false);
  assert.equal(await browser.evaluate('sessionStorage.getItem("starport-boot-reload-at")'), null);
});

test('a fatal startup script reloads once then shows durable recovery without i18n', browserOptions, async t => {
  let visits = 0;
  const { origin, publicDir, write, open } = await fixture(t, {
    copy: true, intercept(req) { if (req.url === '/') visits++; }
  });
  const html = await readFile(join(publicDir, 'index.html'), 'utf8');
  await write('index.html', html.replace('src="/i18n.js"', 'src="/fixture-missing-i18n.js"'));
  await write('app-start.js', 'throw new Error("Fixture fatal startup");');
  const browser = await open();
  await browser.call('Page.addScriptToEvaluateOnNewDocument', {
    source: 'try { localStorage.setItem("starport-language", "zh"); } catch {}'
  });
  await go(browser, origin);
  await browser.wait('!!document.querySelector("#starport-boot-recovery")');
  assert.equal(visits, 2);
  const prompt = await browser.evaluate('document.querySelector("#starport-boot-recovery").textContent');
  assert.match(prompt, /未丢失/);
  assert.match(prompt, /重新加载界面/);
  await new Promise(resolve => setTimeout(resolve, 5200));
  assert.equal(visits, 2);
});

test('the group PWA starts offline with the exact stamped shell assets', browserOptions, async t => {
  const { origin, open } = await fixture(t, { group: true });
  const browser = await open();
  await go(browser, origin);
  await browser.wait('!!navigator.serviceWorker.controller', 'The shell worker controls this page');
  const selector = 'document.querySelector(\'script[src^="/mobile/app.js"]\').getAttribute("src")';
  const app = await browser.evaluate(selector);
  assert.match(app, /\?v=[a-f0-9]{16}$/);
  assert.equal(await browser.evaluate('caches.match(' + JSON.stringify(app) + ').then(Boolean)'), true);
  await browser.call('Network.enable');
  await browser.call('Network.setCacheDisabled', { cacheDisabled: true });
  await browser.call('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0
  });
  await browser.call('Page.reload');
  await browser.wait('!navigator.onLine && performance.getEntriesByName(location.origin + ' + JSON.stringify(app) +
    ').some(entry => entry.workerStart > 0)', 'The stamped script comes from the service worker while offline');
  assert.equal(await browser.evaluate(selector), app);
});
