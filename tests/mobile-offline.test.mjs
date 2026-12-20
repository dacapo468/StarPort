import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';

async function fixture(t, { providers = ['codex'], implementations = {}, models } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-mobile-offline-'));
  const registry = {
    list: async () => providers.map(id => ({ ...PROVIDERS[id], installed: true })),
    ...(models ? {models} : {}),
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }), record() {}
  };
  const hub = createHub({
    dataDir, port: 0, mobilePort: 0, registry,
    implementations: { codex: async ({ emit }) => emit({ type: 'replace', text: 'Isolated response' }), ...implementations },
    mobileOptions: { scan: () => ({ lan: [{ name: 'Loopback', ip: '127.0.0.1' }] }), probe: async () => ({}) }
  });
  t.after(async () => { await hub.close(); await rm(dataDir,{recursive:true,force:true}); });
  const desktop = 'http://127.0.0.1:' + await hub.listen();
  const admin = (path, method, body) => fetch(desktop + '/api/mobile/' + path, {
    method, headers: { 'X-Hub-Token': hub.token }, body: body && JSON.stringify(body)
  });
  assert.equal((await admin('config', 'PATCH', { enabled: true })).status, 200);
  const root = 'http://127.0.0.1:' + hub.mobileServer.address().port;
  const { code } = await (await admin('pair-code', 'POST')).json();
  const response = await fetch(root + '/api/mobile/pair', { method: 'POST', body: JSON.stringify({ code }) });
  assert.equal(response.status, 200);
  const device = await response.json();
  const headers = { 'X-Starport-Device': device.deviceToken };
  const request = (path, options = {}) => fetch(root + path, { ...options, headers: { ...headers, ...options.headers } });
  return { hub, root, device, admin, request, desktop };
}

test('mobile static responses are negotiated, conditional and gated; SSE delivers a heartbeat', { timeout: 24000 }, async t => {
  const { root, request } = await fixture(t);
  const gzip = { 'Accept-Encoding': 'gzip' };
  const identity = { 'Accept-Encoding': 'gzip;q=0, *;q=1' };
  const shell = await request('/', { headers: gzip });
  assert.equal(shell.headers.get('cache-control'), 'no-store');
  assert.equal(shell.headers.get('content-encoding'), 'gzip');
  const html = await shell.text();
  assert.match(html, /starport-mobile-channel/);
  const url = html.match(/src="(\/app\.js\?v=[a-f0-9]{16})"/)?.[1];
  assert.ok(url);
  const compressed = await request(url, { headers: gzip });
  const ordinary = await request(url, { headers: identity });
  const tag = compressed.headers.get('etag');
  assert.match(tag, /^"[\w-]+"$/);
  assert.notEqual(tag, ordinary.headers.get('etag'));
  assert.equal(compressed.headers.get('vary'), 'Accept-Encoding');
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(ordinary.headers.get('content-encoding'), null);
  assert.equal(await compressed.text(), await ordinary.text());
  assert.equal(compressed.headers.get('cache-control'), 'private, max-age=86400, immutable');
  const conditional = await request(url, { headers: { ...gzip, 'If-None-Match': 'W/' + tag } });
  assert.equal(conditional.status, 304);
  assert.equal(await conditional.text(), '');
  const head = await request(url, { method: 'HEAD', headers: gzip });
  assert.equal(head.headers.get('content-encoding'), null);
  assert.equal(head.headers.get('etag'), ordinary.headers.get('etag'));
  assert.match((await request('/app.js')).headers.get('cache-control'), /^private, no-cache$/);
  const denied = await fetch(root + url, { headers: { 'If-None-Match': tag } });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('etag'), null);
  const world = await request('/world/');
  assert.equal(world.headers.get('cache-control'), 'no-store');
  const manifestVersion = (await world.text()).match(/name="world-assets-version" content="([\w-]+)"/)?.[1];
  assert.ok(manifestVersion);
  const manifestPath = '/world/assets/manifest.json';
  const manifestResponse = await request(manifestPath + '?v=' + manifestVersion);
  assert.equal(manifestResponse.headers.get('cache-control'), 'private, max-age=86400, stale-while-revalidate=604800');
  const floor = (await manifestResponse.json()).assets.find(asset => asset.category === 'floor');
  const imagePath = '/world/assets/' + floor.webp;
  const imageUrl = imagePath + '?v=' + floor.webpVersion;
  const image = await request(imageUrl, { method: 'HEAD' });
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.match(image.headers.get('cache-control'), /^private, max-age=/);
  const imageTag = image.headers.get('etag');
  assert.equal((await request(imageUrl, { headers: { 'If-None-Match': imageTag } })).status, 304);
  assert.equal((await fetch(root + imageUrl, { headers: { 'If-None-Match': imageTag } })).status, 401);
  const unversioned = await request(imagePath, { method: 'HEAD' });
  assert.equal(unversioned.headers.get('cache-control'), 'private, no-cache');
  const state = await request('/api/state', { headers: gzip });
  assert.equal(state.headers.get('content-encoding'), 'gzip');
  assert.ok(Array.isArray((await state.json()).chats));
  const art = await request('/assets/star-sea.webp', { headers: gzip });
  assert.equal(art.headers.get('content-encoding'), null);
  assert.equal(art.headers.get('content-type'), 'image/webp');
  const bytes = Buffer.from(await art.arrayBuffer());
  assert.ok(bytes.length <= 180000);
  assert.equal(bytes.toString('ascii', 0, 4) + bytes.toString('ascii', 8, 12), 'RIFFWEBP');
  const signal = AbortSignal.timeout(19000);
  const stream = await request('/api/events', { headers: gzip, signal });
  assert.equal(stream.headers.get('content-encoding'), null);
  let body = '';
  for await (const chunk of stream.body) {
    body += Buffer.from(chunk).toString();
    if (body.includes('event: heartbeat\ndata: {}\n\n')) break;
  }
  assert.match(body, /^: connected\n\n/);
  assert.match(body, /event: heartbeat\ndata: \{\}\n\n/);
});

test('a stalled stream is replaced after the last heartbeat and on a network switch', async () => {
  const source = readFileSync(new URL('../public/live.js', import.meta.url), 'utf8');
  const ctx = { setInterval: () => 1, clearInterval() {} };
  runInNewContext(source, ctx);
  const streams = [];
  let reads = 0;
  let id = 0;
  const timers = new Map();
  const after = (fn, ms) => { timers.set(++id, { fn, ms }); return id; };
  const fire = ms => {
    const entry = [...timers].find(([, row]) => row.ms === ms);
    assert.ok(entry);
    timers.delete(entry[0]); entry[1].fn();
  };
  const win = new EventTarget();
  win.navigator = { onLine: true };
  const live = ctx.StarportLive.create({
    state: {}, api: async () => { reads++; return {}; }, viewRevision: () => 0,
    window: win, setTimeout: after, clearTimeout: timer => timers.delete(timer),
    createEvents() {
      const stream = new EventTarget();
      stream.close = () => { stream.closed = true; };
      streams.push(stream);
      return stream;
    }
  });
  streams[0].onopen();
  const initial = [...timers.keys()][0];
  streams[0].dispatchEvent(new Event('heartbeat'));
  assert.ok(!timers.has(initial));
  fire(35000);
  assert.equal(live.diagnostic().state, 'offline');
  assert.equal(live.diagnostic().reason, 'heartbeat');
  assert.ok(streams[0].closed);
  fire(1000);
  assert.equal(streams.length, 2);
  win.navigator.onLine = false;
  win.dispatchEvent(new Event('offline'));
  assert.ok(streams[1].closed);
  win.navigator.onLine = true;
  win.dispatchEvent(new Event('online'));
  assert.equal(streams.length, 3);
  await live.reconcile();
  await live.reconnect();
  assert.ok(streams[2].closed);
  assert.equal(streams.length, 4);
  await streams[3].onopen();
  assert.ok(reads >= 2);
  live.close();
  assert.equal(timers.size, 0);
});

async function until(check, label, ms = 12000) {
  const end = Date.now() + ms;
  do {
    if (await check()) return;
    await delay(80);
  } while (Date.now() < end);
  assert.fail(label);
}

const edge = process.env.STARPORT_TEST_BROWSER ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

async function browser(t) {
  const profile = await mkdtemp(join(tmpdir(), 'starport-mobile-browser-'));
  const child = spawn(edge, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run',
    '--disable-background-networking', '--disable-gpu', '--no-sandbox', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const closed = once(child, 'exit');
  let socket;
  t.after(async () => {
    socket?.close();
    if (child.exitCode === null) child.kill();
    await closed;
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  });
  let port;
  await until(async () => {
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch {}
    return port;
  }, 'Headless browser did not start');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(targets.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(8000) });
  const responses = [], queueRequests = [], paused = [];
  const calls = new Map();
  let id = 0;
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (data.method === 'Runtime.exceptionThrown') {
      const failure = data.params.exceptionDetails;
      t.diagnostic(failure.exception?.description || failure.text);
    }
    if (data.method === 'Fetch.requestPaused') paused.push(data.params);
    if (data.method === 'Network.responseReceived') responses.push(data.params.response);
    if (data.method === 'Network.requestWillBeSent' && data.params.request.method === 'POST' && data.params.request.url.endsWith('/queue')) queueRequests.push(JSON.parse(data.params.request.postData));
    calls.get(data.id)?.(data);
    calls.delete(data.id);
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const current = ++id;
    const timer = setTimeout(() => {
      calls.delete(current);
      reject(Error('DevTools timed out: ' + method + ' ' + (params?.expression || '')));
    }, 8000);
    calls.set(current, data => {
      clearTimeout(timer);
      if (data.error) reject(Error(data.error.message)); else resolve(data.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const data = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (data.exceptionDetails) throw Error(data.exceptionDetails.exception?.description || data.exceptionDetails.text);
    return data.result.value;
  };
  await call('Runtime.enable');
  return { call, evaluate, responses, queueRequests, paused };
}

test('phone history prepends keep their anchor and refresh preserves the paged offline cache',
  { skip: !existsSync(edge), timeout: 30000 }, async t => {
    const { hub, root, device } = await fixture(t);
    const chat = hub.store.newChat({ project_bound: true, world_visible: false, options: {codex:{model:'fixture-model'}}, title: 'Paged offline history', workspace: process.cwd() });
    for (let i = 0; i < 36; i++) {
      const text = i % 2 ? 'A longer line of conversation.\n'.repeat(180) : 'Short message';
      hub.store.message(chat.id, 'user', 'codex', i + ': ' + text);
    }
    const { call, evaluate } = await browser(t);
    await call('Network.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await call('Network.setCookie', { url: root, name: 'starport_device', value: device.deviceToken, httpOnly: true });
    await call('Page.navigate', { url: root + '/' });
    const id = JSON.stringify(chat.id);
    await until(() => evaluate('typeof state !== "undefined" && state.chats.some(chat => chat.id === ' + id + ')'), 'Workbench did not load');
    await evaluate('openChat(' + id + ')');
    const tail = await evaluate('state.messages.length');
    assert.ok(tail > 0 && tail < 36);
    await until(() => evaluate('!!document.querySelector("#messages > .message")'), 'Initial history did not render');

    // Measure after deferred scripts and the initial layout have settled.
    await until(() => evaluate('document.readyState === "complete"'), 'Workbench scripts did not finish');
    await evaluate('document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))');
    const prepend = await evaluate(`(async () => {
      const box = document.querySelector('#conversation');
      box.scrollTo({ top: 90, behavior: 'instant' });
      const anchor = StarportLive.messageAnchor(box, document.querySelectorAll('#messages > .message'));
      const loaded = await loadOlderMessages();
      const locked = getComputedStyle(box).overflowAnchor === 'none';
      await new Promise(resolve => {
        const check = () => box.classList.contains('prepending-history') ? requestAnimationFrame(check) : resolve();
        requestAnimationFrame(check);
      });
      return { loaded, locked, delta: anchor.row.getBoundingClientRect().top - anchor.top };
    })()`);
    assert.ok(prepend.loaded);
    assert.ok(prepend.locked);
    assert.ok(Math.abs(prepend.delta) <= 2, 'prepend anchor offset: ' + prepend.delta + 'px');

    const rows = await evaluate('state.messages.map(row => row.id)');
    assert.ok(rows.length > tail && rows.length < 36);
    t.diagnostic(`Chromium phone viewport: ${tail} → ${rows.length} rows, anchor offset ${prepend.delta.toFixed(2)}px`);
    const page = { hasOlder: true, olderCount: 36 - rows.length, totalCount: 36, oldestId: rows[0] };
    const entry = await evaluate(`(async () => {
      Object.assign(state.messagePage, { loading: true, error: true });
      await StarportMobileOffline.saveChat(state);
      state.messagePage.loading = false;
      return StarportMobileOffline.readChat(state.chat.id);
    })()`);
    assert.deepEqual(entry.page, page);

    await evaluate('refresh()');
    assert.equal(await evaluate('state.messagePage.error'), false);
    await until(() => evaluate('StarportMobileOffline.readChat(state.chat.id).then(entry => entry?.page?.oldestId === ' +
      JSON.stringify(rows[0]) + ')'), 'Refreshed history did not reach the cache');
    const refreshed = await evaluate('StarportMobileOffline.readChat(state.chat.id)');
    assert.deepEqual(refreshed.messages.map(row => row.id), rows);
    assert.deepEqual(refreshed.page, page);

    await call('Network.setBlockedURLs', { urls: [root + '/api/*'] });
    await call('Page.reload');
    await until(() => evaluate('typeof state !== "undefined" && state.chat?.id === ' + id), 'Cached paged chat did not restore');
    assert.deepEqual(await evaluate('state.messages.map(row => row.id)'), rows);
    assert.equal(await evaluate('state.messagePage.hasOlder'), true);
    assert.equal(await evaluate('state.messagePage.olderCount'), page.olderCount);
  });

test('phone viewport preserves cached history, cancels a waiting draft, resends once and purges on 401',
  { skip: !existsSync(edge), timeout: 50000 }, async t => {
    const { hub, root, device, admin, request } = await fixture(t);
    const project = hub.store.workbench.create({name: 'Offline test project'});
    const chat = hub.store.newChat({ project_bound: true, world_visible: false, project_id: project.id, options:{codex:{model:'fixture-model'}}, title: 'Cached test conversation', workspace: process.cwd() });
    const other = hub.store.newChat({ project_bound: true, world_visible: false, project_id: project.id, title: 'Uncached test conversation', workspace: process.cwd() });
    hub.store.message(chat.id, 'user', 'codex', 'Previously synced message');
    const { call, evaluate, responses, queueRequests } = await browser(t);
    await call('Network.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await call('Network.setCookie', { url: root, name: 'starport_device', value: device.deviceToken, httpOnly: true });
    await call('Page.navigate', { url: root + '/' });
    await until(() => evaluate('typeof state !== "undefined" && state.chats.length === 2'), 'Workbench did not load');
    await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
    await until(() => evaluate('StarportMobileOffline.readChat(state.chat.id).then(x => Boolean(x?.messages.length))'), 'Chat was not cached');
    await until(() => responses.some(x => x.url.endsWith('/assets/star-sea.webp') && x.mimeType === 'image/webp' && x.status === 200), 'WebP was not loaded');
    assert.match(await evaluate('getComputedStyle(document.querySelector(".main"), "::before").backgroundImage'), /star-sea\.webp/);
    assert.equal(await evaluate('innerWidth'), 390);
    await evaluate(`document.querySelector('#prompt').value = 'send once while offline';
      document.querySelector('#prompt').dispatchEvent(new Event('input', { bubbles: true }));`);
    const serverDraft = () => hub.store.db.prepare('SELECT text FROM workbench_drafts WHERE chat_id=?').get(chat.id)?.text;
    await until(async () => serverDraft() === 'send once while offline', 'Initial draft did not reach the computer');
    await evaluate('window.firstLoad = true');
    await call('Network.setBlockedURLs', { urls: [root + '/api/*'] });
    await call('Page.reload');
    await until(() => evaluate('!window.firstLoad && typeof state !== "undefined" && state.chat?.id === ' + JSON.stringify(chat.id) +
      ' && document.querySelector("#conversation").innerText.includes("Previously synced message")'), 'Cached chat did not restore on a fresh page with the API unavailable');
    const network = offline => call('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await network(true);
    await until(() => evaluate('!navigator.onLine && !document.querySelector("#mobile-sync-banner").hidden'), 'Offline banner did not appear');
    await evaluate('openChat(' + JSON.stringify(other.id) + ')');
    assert.equal(await evaluate('state.chat.id'), chat.id);
    await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
    assert.match(await evaluate('document.querySelector("#conversation").innerText'), /Previously synced message/);
    await evaluate('document.querySelector("#prompt").value = "send once while offline"; sendInput()');
    // Wait for the first row before adding the next one so the cancellation test has a known order.
    await until(() => evaluate('document.querySelector("#mobile-outbox").innerText.includes("send once while offline")'), 'Offline send did not persist');
    await evaluate('sendMessage("cancel while offline")');
    await until(() => evaluate('document.querySelector("#mobile-outbox").innerText.includes("cancel while offline")'), 'Second offline send did not persist');
    await evaluate('[...document.querySelectorAll("#mobile-outbox > div")].find(x => x.innerText.includes("cancel while offline")).querySelector("button").click()');
    await until(() => evaluate('!document.querySelector("#mobile-outbox").innerText.includes("cancel while offline")'), 'Cancel did not remove the waiting send');
    assert.equal(hub.store.messages(chat.id).length, 1);
    assert.equal(serverDraft(), 'send once while offline', 'An unconfirmed outbox item cleared the shared draft');
    await evaluate(`document.querySelector('#prompt').value = 'Next draft';
      document.querySelector('#prompt').dispatchEvent(new Event('input', { bubbles: true }));`);
    await call('Network.setBlockedURLs', { urls: [] });
    await evaluate(`(() => {
      const real = window.fetch;
      let interrupted = false;
      window.fetch = async (...args) => {
        const result = await real(...args);
        if (!interrupted && args[1]?.method === 'POST' && String(args[0]).endsWith('/queue')) {
          interrupted = true;
          throw new TypeError('Simulated connection reset after acceptance');
        }
        return result;
      };
    })()`);
    await network(false);
    await until(() => hub.store.messages(chat.id).some(row => row.content === 'send once while offline'), 'Outbox did not flush');
    await until(() => evaluate('document.querySelector("#mobile-sync-banner").hidden && document.querySelector("#mobile-outbox").hidden'), 'Sync banner or pending row stayed visible');
    const message = hub.store.messages(chat.id).find(row => row.content === 'send once while offline');
    assert.equal(queueRequests.filter(row => row.clientId === message.details.queuedMessage.clientId).length,2);
    await request('/api/chats/' + chat.id + '/queue', {
      method: 'POST', body: JSON.stringify(queueRequests.find(row => row.clientId === message.details.queuedMessage.clientId))
    }).then(response => assert.equal(response.status, 202));
    assert.equal(hub.store.messages(chat.id).filter(row => row.content === message.content).length, 1);
    assert.ok(queueRequests.find(row => row.clientId === message.details.queuedMessage.clientId).draftReceipt?.opId);
    await until(async () => serverDraft() === 'Next draft', 'Outbox acknowledgement cleared the next draft');
    assert.equal(await evaluate('state.chat.id'), chat.id);
    await network(true);
    await evaluate('sendMessage("purged after revoke")');
    await until(() => evaluate('document.querySelector("#mobile-outbox").innerText.includes("purged after revoke")'), 'Pending row missing before revoke');
    assert.equal((await admin('devices/' + device.deviceId, 'DELETE')).status, 200);
    await network(false);
    await until(() => evaluate('StarportMobileOffline.revoked && !document.querySelector("#mobile-auth-banner").hidden'), '401 did not revoke the offline view');
    await until(() => evaluate('indexedDB.databases().then(rows => !rows.some(row => row.name.startsWith("starport-mobile-")))'), 'IndexedDB was not deleted');
    assert.equal(await evaluate('Object.keys(localStorage).some(key => key.startsWith("hub-draft-") || key.startsWith("starport-draft-"))'), false);
    assert.ok(!hub.store.messages(chat.id).some(row => row.content === 'purged after revoke'));
  });

test('a deleted conversation leaves a cancellable failure and does not delay later offline sends',
  { skip: !existsSync(edge), timeout: 50000 }, async t => {
    const { hub, root, device, request } = await fixture(t);
    const deleted = hub.store.newChat({ project_bound: true, world_visible: false, options: {codex:{model:'fixture-model'}}, title: 'Conversation to delete', workspace: process.cwd() });
    const remaining = hub.store.newChat({ project_bound: true, world_visible: false, options: {codex:{model:'fixture-model'}}, title: 'Available conversation', workspace: process.cwd() });
    const { call, evaluate, responses } = await browser(t);
    await call('Network.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await call('Network.setCookie', { url: root, name: 'starport_device', value: device.deviceToken, httpOnly: true });
    await call('Page.navigate', { url: root + '/' });
    await until(() => evaluate('typeof state !== "undefined" && state.chats.length === 2'), 'Workbench did not load');
    const remainingId = JSON.stringify(remaining.id);
    await evaluate('openChat(' + remainingId + ')');
    const network = offline => call('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await network(true);
    await until(() => evaluate('!navigator.onLine && !StarportMobileOffline.online'), 'Workbench did not go offline');
    assert.equal(await evaluate('StarportMobileOffline.submit(' + JSON.stringify(deleted.id) + ', "queued for deleted chat")'), true);
    await delay(10);
    assert.equal(await evaluate('StarportMobileOffline.submit(' + remainingId + ', "queued for available chat")'), true);
    assert.equal((await request('/api/chats/' + deleted.id, { method: 'DELETE' })).status, 200);
    await network(false);

    await until(() => hub.store.messages(remaining.id).some(row => row.content === 'queued for available chat'),
      'Later outbox entry was blocked by the failure');
    await until(() => responses.some(row => row.status === 404 && new URL(row.url).pathname.endsWith('/' + deleted.id + '/queue')),
      'The deleted conversation request did not return 404');
    const orphan = '[...document.querySelectorAll("#mobile-outbox > div")].find(row => row.innerText.includes("queued for deleted chat"))';
    await until(() => evaluate(orphan + '?.innerText.includes("This conversation no longer exists")'), 'Orphan failure was hidden');
    assert.equal(await evaluate('state.chat?.id'), remaining.id);
    assert.deepEqual(await evaluate('Array.from(' + orphan + '.querySelectorAll("button"), button => button.innerText)'), ['Cancel']);
    await evaluate(orphan + '.querySelector("button").click()');
    await until(() => evaluate('!(' + orphan + ')'), 'Orphan could not be cancelled');

    // Failed entries for a conversation that still exists stay parked until the user retries them.
    const held = {
      chatId: remaining.id, text: 'manually retried text', order: Date.now(),
      clientId: 'mobile-' + 'a'.repeat(32), failed: true
    };
    await evaluate('StarportMobileOffline.importOutbox(' + JSON.stringify(held) + ')');
    const retryRow = '[...document.querySelectorAll("#mobile-outbox > div")].find(row => row.innerText.includes("manually retried text"))';
    await until(() => evaluate('Boolean(' + retryRow + ')'), 'Retryable failure did not appear');
    assert.ok(!hub.store.messages(remaining.id).some(row => row.content === held.text));
    await evaluate('Array.from(' + retryRow + '.querySelectorAll("button")).find(button => button.innerText === "Retry").click()');
    await until(() => hub.store.messages(remaining.id).some(row => row.content === held.text), 'Manual retry did not send');
    await until(() => evaluate('document.querySelector("#mobile-outbox").hidden'), 'Retried row was not cleared');
  });


test('mobile workbench freezes cross-provider gears for both immediate queueing and offline replay', {
  skip: !existsSync(edge), timeout: 60000
}, async t => {
  const release = Promise.withResolvers();
  const executed = [];
  const {hub,root,device}=await fixture(t,{
    providers:['codex','deepseek','claude'],
    models:async()=>({source:'cli',models:[{id:'model-B',provider:'lab',effort:{choices:[{value:'high'}]}}]}),
    implementations:{
      codex:async({emit})=>{await release.promise;emit({type:'replace',text:'A'});},
      deepseek:async({options,emit})=>{executed.push([options.model,options.effort,options.provider]);emit({type:'replace',text:'B'});},
      claude:async({emit})=>emit({type:'replace',text:'C'})
    }
  });
  const {store,workflows,runner}=hub;
  const a=workflows.createCompanion({name:'Mobile A',gearVersion:2,gears:[
    {id:'a',name:'Gear A',provider:'codex',model:'model-A'}],provider:'codex'});
  const b=workflows.createCompanion({name:'Mobile B',gearVersion:2,gears:[
    {id:'b1',name:'B one',provider:'deepseek',model:'model-B',service:'lab',effort:'high'},
    {id:'b2',name:'B two',provider:'deepseek',model:'model-B',service:'lab',effort:'high'}],provider:'deepseek'});
  const c=workflows.createCompanion({name:'Mobile C',gearVersion:2,gears:[
    {id:'c',name:'Gear C',provider:'claude',model:'sonnet'}],provider:'claude'});
  const project=store.workbench.create({name:'Mobile target project'});
  for(const comp of [a,b,c])workflows.addMember(project.id,comp.id);
  const chat=store.newChat({project_bound:true,world_visible:false,project_id:project.id,provider:'codex',workspace:process.cwd(),options:{codex:{model:'model-A'}}});
  store.setSetting('world.chatCompanions',{[chat.id]:a.id});
  const initial=await runner.start(chat.id,'Initial A',[],{companionId:a.id,gearId:'a'});
  try{
    const {call,evaluate,queueRequests}=await browser(t);
    await call('Network.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await call('Network.setCookie',{url:root,name:'starport_device',value:device.deviceToken,httpOnly:true});
    await call('Page.navigate',{url:root+'/'});
    await until(()=>evaluate('typeof state !== "undefined" && state.chats.length === 1'),'Workbench did not load');
    await evaluate('openChat('+JSON.stringify(chat.id)+')');
    await until(()=>evaluate('!!state.run && globalThis.StarportWorkflows?.status === "ready"'),'Running chat did not load');
    const selectGear=async (gear, companion=b)=>{
      await evaluate('document.querySelector("#composer-provider").click()');
      await evaluate(`document.querySelector('[data-companion-id="${companion.id}"] .gear-person-expand').click()`);
      await evaluate(`document.querySelector('[data-gear-id="${gear}"] button').click()`);
      await until(()=>evaluate('activeQueueTarget()?.gearId === '+JSON.stringify(gear)),'Queue target did not switch to '+gear);
    };
    const send=text=>evaluate('document.querySelector("#prompt").value='+JSON.stringify(text)+'; sendInput()');
    await selectGear('b1');
    await send('online B');
    await until(()=>store.queue.list(chat.id).length===1,'Online request did not reach server');
    await selectGear('b2');
    const network=offline=>call('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await network(true);
    await until(()=>evaluate('!navigator.onLine && !StarportMobileOffline.online'),'Device remained online');
    await send('offline B');
    await until(()=>evaluate('document.querySelector("#mobile-outbox").innerText.includes("offline B")'),'Offline queue did not retain input');
    assert.equal(store.queue.list(chat.id).length,1);
    await selectGear('c',c);
    await send('offline C');
    await until(()=>evaluate('document.querySelector("#mobile-outbox").innerText.includes("offline C")'),'Offline queue did not retain C');
    await network(false);
    await until(()=>store.queue.list(chat.id).length===3,'Reconnect did not deliver both targets');
    // Network events can reach DevTools after the server has committed the queue.
    await until(()=>['online B','offline B','offline C'].every(text=>queueRequests.some(row=>row.text===text)),
      'Expected the original request and both offline replays');
    for (const [index,id] of ['b1','b2'].entries()){
      const row=store.queue.list(chat.id)[index];
      assert.equal(row.provider,'deepseek');assert.equal(row.details.companion.id,b.id);
      assert.equal(row.details.companion.gearId,id);assert.equal(row.details.options.provider,'lab');
      const posted=queueRequests.find(item=>item.text===row.content);
      assert.equal(posted.companion.gearId,id);assert.equal(posted.options.model,'model-B');assert.equal(posted.options.effort,'high');
    }
    const queuedC=queueRequests.find(row=>row.text==='offline C');
    assert.equal(queuedC.provider,'claude');assert.deepEqual(queuedC.companion,{id:c.id,gearId:'c'});
    assert.equal(workflows.lastDirectGearIds(true)[project.id]?.[b.id],undefined);
    release.resolve();await initial.done;
    await until(()=>!runner.active.has(chat.id)&&!store.queue.list(chat.id).length,'Server failed to drain the queue');
    assert.deepEqual(executed,[['model-B','high','lab'],['model-B','high','lab']]);
    const replies=store.messages(chat.id).filter(row=>row.role==='assistant');
    assert.deepEqual(replies.slice(1).map(row=>[row.provider,row.details.replyAuthor?.id,row.details.replyAuthor?.gearName]),
      [['deepseek',b.id,'B one'],['deepseek',b.id,'B two'],['claude',c.id,'Gear C']]);
    assert.equal(workflows.lastDirectGearIds(true)[project.id][b.id],'b2');
    assert.equal(workflows.lastDirectGearIds(true)[project.id][a.id],'a');
  }finally{release.resolve();await initial.done;}
});

test('draft versions are idempotent, scoped, and a late send cannot clear a newer edit', async t => {
  const { hub, desktop, request } = await fixture(t);
  const chat = hub.store.newChat({ project_bound: true, world_visible: false, options: { codex: { model: 'fixture-model' } } });
  const hidden = hub.store.newChat({ project_bound: false });
  const http = (path, method = 'GET', body) => fetch(desktop + '/api/workbench/' + path, {
    method, headers: { 'X-Hub-Token': hub.token }, body: body && JSON.stringify(body)
  });
  const path = 'drafts/' + chat.id;
  const time = Date.now();
  const a = { text: 'A', clientId: 'desktop', opId: 'a', baseRevision: 0, editedAt: time - 100 };
  const b = { text: 'B', clientId: 'phone', opId: 'b', baseRevision: 0, editedAt: time - 50 };
  const write = data => http(path, 'PUT', data).then(r => r.json());
  assert.equal((await write(a)).draft.revision, 1);
  assert.equal((await write(a)).draft.revision, 1);
  assert.equal((await write(b)).draft.revision, 2);
  assert.equal((await write({ ...a, opId: 'old-operation' })).status, 'superseded');
  async function send(receipt, clientId) {
    const result = await request('/api/chats/' + chat.id + '/queue', {
      method: 'POST', body: JSON.stringify({ text: receipt.text, draftReceipt: receipt, clientId })
    });
    assert.equal(result.status, 202);
  }
  await send(a, 'mobile-'+ '1'.repeat(32));
  assert.equal((await http(path).then(r => r.json())).draft.text, 'B');
  await send(b, 'mobile-'+ '2'.repeat(32));
  await send(b, 'mobile-'+ '2'.repeat(32));
  assert.equal((await write(b)).status, 'consumed');
  assert.equal((await write({ ...a, opId: 'delayed-after-clear' })).draft.text, '');
  assert.equal((await write({ ...a, opId: 'legacy', migration: true, baseRevision: 3 })).draft.text, '');
  assert.deepEqual((await http('drafts?chatId=' + chat.id).then(r => r.json())).drafts[chat.id].revision, 3);
  assert.equal((await http('drafts/' + hidden.id)).status, 404);
  assert.equal((await http('drafts?chatId=' + hidden.id)).status, 404);
  assert.equal((await http('draft-meta','PUT',{ lastChatId: hidden.id })).status, 404);
  assert.equal((await request('/api/workbench/draft-meta',{ method: 'PUT', body: JSON.stringify({ lastChatId: chat.id }) })).status, 403);
  await http('draft-meta','PUT',{ lastChatId: chat.id, language: 'zh' });
  assert.equal((await request('/api/workbench/draft-meta').then(r => r.json())).language, 'zh');
  hub.store.deleteChat(chat.id);
  assert.equal((await http(path)).status, 404);
  assert.equal((await http('draft-meta').then(r => r.json())).lastChatId, null);
  assert.equal(hub.store.db.prepare('SELECT count(*) AS total FROM workbench_drafts').get().total, 0);
  assert.equal(hub.store.db.prepare('SELECT count(*) AS total FROM workbench_draft_ops').get().total, 0);
});

test('manual mobile reconnect waits for the current stream and sync, then reports real failures', async () => {
  const ctx = {};
  runInNewContext(readFileSync(new URL('../public/live.js', import.meta.url), 'utf8'), ctx);
  const streams = [], stages = [];
  let finishSync, probeError;
  const live = ctx.StarportLive.create({
    state: { messages: [] }, api: async () => ({}), viewRevision: () => 0,
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
    onConnection: (_, detail) => stages.push(detail.state),
    onSync: () => new Promise(resolve => { finishSync = resolve; }),
    onProbe: () => { throw probeError; },
    createEvents() {
      const stream = new EventTarget();
      stream.close = () => {};
      streams.push(stream);
      return stream;
    }
  });
  const waiting = live.reconnect(true, true);
  let resolved = false;
  waiting.then(() => { resolved = true; });
  assert.equal(await live.reconcile(), true);
  assert.equal(resolved, false);
  await streams[0].onopen();
  const opening = streams[1].onopen();
  assert.equal(resolved, false);
  finishSync();
  await opening;
  assert.equal((await waiting).ok, true);
  assert.equal(stages.at(-1), 'connected');
  const failed = live.reconnect(true, true);
  probeError = { status: 503 };
  streams[2].onerror();
  assert.equal((await failed).reason, 'server');
  assert.equal(stages.at(-1), 'offline');
  const revoked = live.reconnect(true, true);
  live.revoke();
  assert.equal((await revoked).reason, 'revoked');
});

test('separate Edge profiles synchronize drafts and language and preserve composing and late sends',
  { skip: !existsSync(edge), timeout: 55000 }, async t => {
    const { hub, desktop, root, device } = await fixture(t);
    hub.workflows.createCompanion({ name: 'Mobile draft partner', provider: 'codex', model: 'gpt-5' });
    const chat = hub.store.newChat({ project_bound: true, world_visible: false, title: 'Mobile drafts', provider: 'codex', options: { codex: { model: 'gpt-5' } } });
    const id = JSON.stringify(chat.id);
    const desk = await browser(t), phone = await browser(t);
    const artifact = process.env.STARPORT_MOBILE_SCREENSHOTS;
    const shot = async (client, name) => {
      if (!artifact) return;
      const { data } = await client.call('Page.captureScreenshot', { format: 'png' });
      const { writeFile, mkdir } = await import('node:fs/promises');
      await mkdir(artifact, { recursive: true });
      await writeFile(join(artifact, name + '.png'), Buffer.from(data, 'base64'));
    };
    const text = client => client.evaluate('document.querySelector("#prompt")?.value');
    const type = (client, value) => client.evaluate(`(() => {
      const prompt = document.querySelector('#prompt');
      prompt.value = ${JSON.stringify(value)};
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const waitText = (client, value) => until(async () => await text(client) === value, 'Expected draft: ' + value);
    const persisted = value => until(async () => hub.store.db.prepare('SELECT text FROM workbench_drafts WHERE chat_id=?').get(chat.id)?.text === value,
      'Draft did not reach the server: ' + value);
    await desk.call('Page.enable');
    await desk.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
    await desk.call('Emulation.setFocusEmulationEnabled', { enabled: true });
    await desk.call('Page.navigate', { url: desktop + '/' });
    await until(() => desk.evaluate('typeof StarportDrafts !== "undefined" && state.loaded'), 'Desktop did not start');
    await desk.evaluate(`openChat(${id})`);
    await desk.evaluate('applyLanguage("zh"); StarportDrafts.language("zh")');
    await until(async () => hub.store.setting('workbench.lastDesktopChat') === chat.id &&
      hub.store.setting('workbench.desktopLanguage') === 'zh', 'Desktop metadata did not reach server');
    await type(desk, 'Desktop draft');
    await persisted('Desktop draft');
    await shot(desk, '05-desktop-draft');

    await phone.call('Network.enable');
    await phone.call('Page.enable');
    await phone.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await phone.call('Network.setCookie', { url: root, name: 'starport_device', value: device.deviceToken, httpOnly: true });
    await phone.call('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{
      Object.defineProperty(performance, 'timeOrigin', {value: performance.timeOrigin + 9*3600000});
      const realTimer=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>realTimer(fn,window.accelerateReconnect && ms===18000?2200:ms,...args);
      let releases = [];
      if (${Boolean(artifact)}) {
        const open = indexedDB.open.bind(indexedDB);
        const success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
        indexedDB.open = (...args) => {
          const request = open(...args);
          if (String(args[0]).startsWith('starport-mobile-') && success)
            Object.defineProperty(request, 'onsuccess', {set(fn) { success.set.call(request, event => setTimeout(() => fn.call(request, event), 1100)); }});
          return request;
        };
        const Events = EventSource;
        window.EventSource = function(...args) {
          const stream = new Events(...args);
          Object.defineProperty(stream, 'onopen', {set(fn) {
            stream.addEventListener('open', event => setTimeout(() => fn(event), 1050));
          }});
          return stream;
        };
      }
      const fetchNative = window.fetch;
      window.fetch = async (...args) => {
        const result = await fetchNative(...args);
        if (window.delayState && String(args[0]).startsWith('/api/state')) await new Promise(resolve => releases.push(resolve));
        return result;
      };
      window.releaseState = () => { window.delayState = false; for (const release of releases.splice(0)) release(); };
      window.delayState = ${Boolean(artifact)};
    })()` });
    if (artifact) await phone.call('Fetch.enable', { patterns: [{ urlPattern: '*/boot-guard.js*' }] });
    await phone.call('Page.navigate', { url: root + '/' });
    if (artifact) {
      const stage = async (label, filename) => {
        await until(() => phone.evaluate(`document.querySelector('#mobile-boot span')?.textContent===${JSON.stringify(label)}`),
          'Missing boot milestone: ' + label);
        await shot(phone, filename);
      };
      await until(async () => phone.paused.length, 'Initial script request did not pause');
      await stage('加载页面', '01-page');
      await phone.call('Fetch.continueRequest', { requestId: phone.paused.shift().requestId });
      await phone.call('Fetch.disable');
      await stage('启动脚本', '02-scripts');
      await stage('连接电脑', '03-connecting');
      await stage('同步对话', '04-syncing');
    }
    await phone.evaluate('window.releaseState()');
    await waitText(phone, 'Desktop draft');
    assert.equal(await phone.evaluate('state.chat.id'), chat.id);
    assert.equal(await phone.evaluate('i18n.language'), 'zh');
    assert.equal(await phone.evaluate('!!document.querySelector("#sidebar-toggle")'), true);
    await shot(phone, '06-phone-desktop-draft-zh');
    await type(phone, 'Phone draft');
    await waitText(desk, 'Phone draft');
    await shot(desk, '07-desktop-phone-draft');

    await phone.evaluate(`(() => {
      const prompt = document.querySelector('#prompt');
      prompt.focus();
      prompt.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      prompt.value = 'pin yin';
    })()`);
    await type(desk, 'Remote during composition');
    await persisted('Remote during composition');
    await delay(200);
    assert.equal(await text(phone), 'pin yin');
    await phone.evaluate(`document.querySelector('#prompt').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))`);
    await waitText(desk, 'pin yin');

    await type(desk, 'Send A');
    await desk.evaluate(`(() => {
      const request = window.fetch;
      window.fetch = async (...args) => {
        const result = await request(...args);
        if (args[1]?.method === 'POST' && String(args[0]).endsWith('/messages'))
          await new Promise(resolve => { window.acknowledgeA = resolve; });
        return result;
      };
      void sendInput();
    })()`);
    await until(() => desk.evaluate('typeof window.acknowledgeA === "function"'), 'A did not reach the server');
    await type(desk, 'Keep B');
    await desk.evaluate('window.acknowledgeA()');
    await waitText(phone, 'Keep B');
    assert.equal(await text(desk), 'Keep B');

    await phone.evaluate(`(() => {
      const fetchReal = window.fetch;
      window.fetch = async (...args) => {
        if (args[1]?.method === 'PUT' && String(args[0]).startsWith('/api/workbench/drafts/'))
          await new Promise(resolve => { window.releaseLosingEdit = resolve; });
        return fetchReal(...args);
      };
      window.restoreDraftFetch = () => { window.fetch=fetchReal; window.releaseLosingEdit(); };
    })()`);
    await type(phone,'手机未同步的一份草稿');
    await until(() => phone.evaluate('typeof window.releaseLosingEdit==="function"'), 'Losing draft did not pause before reaching the server');
    await type(desk,'电脑稍后编辑的草稿');
    await persisted('电脑稍后编辑的草稿');
    await phone.evaluate('window.restoreDraftFetch()');
    await waitText(phone,'电脑稍后编辑的草稿');
    await until(() => phone.evaluate('!document.querySelector("#draft-recovery").hidden'), 'True draft conflict did not display recovery');
    await shot(phone,'16-rework-recover');
    await phone.evaluate('document.querySelector("#draft-recovery-dismiss").click()');
    assert.equal(await phone.evaluate('document.querySelector("#draft-recovery").hidden'),true);
    await type(desk,'Keep B');
    await waitText(phone,'Keep B');

    await phone.call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await until(() => phone.evaluate('!document.querySelector("#mobile-sync-banner").hidden'), 'Disconnect banner did not appear');
    await shot(phone, '08-offline');
    await phone.evaluate('document.querySelector("#mobile-sync-banner button").click()');
    await until(() => phone.evaluate('document.querySelector("#toast").textContent.includes("手机网络已断开")'), 'Manual failure was not displayed');
    await shot(phone, '09-reconnect-failed');
    await phone.evaluate('window.delayState = true');
    await phone.call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await phone.evaluate('document.querySelector("#mobile-sync-banner button").click()');
    await until(() => phone.evaluate('document.querySelector("#mobile-sync-banner button").getAttribute("aria-busy") === "true"'), 'Reconnect button was not busy');
    await shot(phone, '10-reconnecting');
    await phone.evaluate('window.releaseState()');
    await until(() => phone.evaluate('document.querySelector("#mobile-sync-banner").hidden && document.querySelector("#toast").textContent.includes("已重新连接")'), 'Reconnect had no success feedback');
    await shot(phone, '11-reconnected');
    await phone.evaluate('window.delayState=true;window.accelerateReconnect=true;document.querySelector("#mobile-sync-banner button").click()');
    await until(() => phone.evaluate('document.querySelector("#toast").textContent.includes("同步对话超时") && document.querySelector("#mobile-sync-banner button").getAttribute("aria-busy")==="false"'), 'An open but unsynchronized stream did not release manual retry');
    await shot(phone, '17-rework-sync-timeout');
    await phone.evaluate('window.accelerateReconnect=false;window.releaseState()');
    await until(() => phone.evaluate('StarportMobileOffline.online'), 'Phone did not reconnect after the timed-out sync');
    await phone.evaluate('document.querySelector("[data-language=en]").click()');
    assert.equal(await phone.evaluate('localStorage.getItem("starport-mobile-language-override")'), 'en');
    await phone.evaluate('StarportMobileNetwork.onChange()');
    await until(() => phone.evaluate('StarportMobileOffline.online'), 'Phone did not reconnect again');
    assert.equal(await phone.evaluate('i18n.language'), 'en');
    await shot(phone, '12-phone-language-override');

    await desk.call('Storage.clearDataForOrigin', { origin: desktop, storageTypes: 'local_storage' });
    await desk.call('Page.reload', { ignoreCache: true });
    await until(() => desk.evaluate('typeof StarportDrafts !== "undefined" && state.loaded'), 'Replacement profile did not start');
    await desk.evaluate(`openChat(${id})`);
    await waitText(desk, 'Keep B');
    await shot(desk, '13-desktop-profile-replacement');
    await desk.evaluate('newChat()');
    await type(desk, 'Draft before creating a conversation');
    const created = await desk.evaluate('createDraftChat().then(result => result.chat.id)');
    await until(async () => hub.store.db.prepare('SELECT text FROM workbench_drafts WHERE chat_id=?').get(created)?.text === 'Draft before creating a conversation',
      'New conversation did not inherit the draft');
    assert.equal(await desk.evaluate('localStorage.getItem("hub-draft-new")'), null);
    await phone.call('Page.navigate', { url: root + '/mobile/pair' });
    await until(() => phone.evaluate('!!document.querySelector("#pair-form")'), 'Pairing page did not open');
    assert.equal(await phone.evaluate('!!document.querySelector("main header img")'), false);
    assert.equal(await phone.evaluate('document.documentElement.lang'), 'en');
    await shot(phone, '14-pairing-no-top-left-icon');
    if (artifact) {
      await phone.evaluate(`(async () => {
        const icon = new Image(36, 36);
        icon.src = '/mobile/icon.svg';
        icon.alt = '';
        document.querySelector('main header').prepend(icon);
        await icon.decode();
      })()`);
      await shot(phone, '15-pairing-before-reconstructed');
    }
});

test('manual reconnect deadline includes open streams and stalled probes, and diagnostics freeze on success', async () => {
  for(const mode of ['sync','probe','success']) {
    const ctx={};
    runInNewContext(readFileSync(new URL('../public/live.js',import.meta.url),'utf8'),ctx);
    const streams=[], timers=new Map();
    let ticks=100, nextId=0, release;
    const live=ctx.StarportLive.create({
      state:{messages:[]},api:async()=>({}),viewRevision:()=>0,now:()=>ticks,reconnectTimeout:25,
      setInterval:()=>0,clearInterval(){},
      setTimeout(fn,delay){timers.set(++nextId,{fn,at:ticks+delay});return nextId;},
      clearTimeout:id=>timers.delete(id),
      onSync:()=>new Promise(resolve=>{release=resolve;}),onProbe:()=>new Promise(()=>{}),
      createEvents(){const stream=new EventTarget();stream.close=()=>{stream.closed=true;};streams.push(stream);return stream;}
    });
    const result=live.reconnect(true,true);
    if(mode==='probe') streams[1].onerror();
    else void streams[1].onopen();
    if(mode==='success') {
      ticks=105;
      release();
      assert.equal((await result).ok,true);
      ticks=230;
      assert.equal(live.diagnostic().reconnectMs,5);
    } else {
      ticks=126;
      for(const [id,timer] of timers) if(timer.at<=ticks){timers.delete(id);timer.fn();}
      assert.equal((await result).reason,mode==='sync'?'sync-timeout':'timeout');
      assert.equal(live.diagnostic().state,'offline');
      release?.();
      await Promise.resolve();
      assert.equal(live.diagnostic().state,'offline');
    }
    live.close();
  }
});
