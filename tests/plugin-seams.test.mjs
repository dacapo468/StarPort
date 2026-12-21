import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { PluginHost } from '../src/plugins.mjs';
import { createPluginAI } from '../src/plugin-ai.mjs';
import { createHub } from '../src/server.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'starport-plugin-seams-'));
const remove = path => rmSync(path, { recursive: true, force: true });
const rawStatus = (port, path) => new Promise((resolve, reject) => {
  request({ host: '127.0.0.1', port, path }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
});

test('official plugins mount and unmount routes, polls and assets while mobile remains read-only', { timeout: 12000 }, async t => {
  const dataDir = folder();
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, registry: {resolve(){return null;}},
    mobileOptions: { scan: () => ({ lan: [{ address: '192.168.1.2' }] }), probe: async () => ({}) } });
  const base = 'http://127.0.0.1:' + await hub.listen();
  t.after(async () => { await hub.close(); remove(dataDir); });
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const call = (path, method = 'GET', body, auth = headers, origin = base) => fetch(origin + path, {
    method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000)
  });
  const toggle = (id, enabled) => call('/api/plugins/' + id, 'PATCH', { enabled });
  const catalog = () => call('/api/plugins/catalog').then(r => r.json());
  const extensionId = 'a'.repeat(32);
  const extension = { Origin: 'chrome-extension://' + extensionId, 'X-Starport-Extension': extensionId };
  const absent = [
    ['/api/edge/status'], ['/api/edge/pair', 'POST'], ['/api/edge/tabs'], ['/api/edge/attach', 'POST'],
    ['/api/videos/read', 'POST'], ['/plugins/edge-bridge/slot.js'], ['/plugins/edge-bridge/video-reference.mjs'],
    ...['pair', 'poll', 'result'].flatMap(action => ['OPTIONS', 'POST'].map(method => ['/bridge/' + action, method, extension]))
  ];
  async function checkAbsent() {
    for (const [path, method, auth] of absent) assert.equal((await call(path, method, undefined, auth)).status, 404, path);
  }
  const initial = await catalog();
  const flags = id => initial.plugins.filter(p => p.id === id).map(p => [p.defaultEnabled, p.enabled, p.active]);
  assert.deepEqual(initial.plugins.map(p => p.id), ['citation-check', 'computer-use', 'edge-bridge', 'focus-timer', 'latex', 'music', 'voice-input']);
  assert.deepEqual(flags('voice-input'), [[true, true, true]]);
  assert.deepEqual(flags('computer-use'), [[false, false, false]]);
  assert.equal((await call('/api/computer-use','POST',{action:'state'})).status,404);
  assert.equal((await toggle('computer-use',true)).status,200);
  assert.equal((await call('/api/computer-use','POST',{action:'state'})).status,403);
  const computerLocal={...headers,Origin:base};
  assert.equal((await call('/api/computer-use','POST',{action:'state'},computerLocal)).status,200);
  assert.equal((await call('/api/computer-use/stop','POST',{},computerLocal)).status,200);
  assert.equal((await call('/plugins/computer-use/computer-use.js')).status,200);
  assert.equal((await toggle('computer-use',false)).status,200);
  assert.equal((await call('/plugins/computer-use/computer-use.js')).status,404);
  assert.deepEqual(flags('edge-bridge'), [[false, false, false]]);
  assert.deepEqual(flags('citation-check'), [[true, true, true]]);
  assert.deepEqual(flags('focus-timer'), [[true, true, true]]);
  assert.deepEqual(flags('latex'), [[true, true, true]]);
  assert.deepEqual(flags('music'), [[true, true, true]]);
  await checkAbsent();
  assert.equal((await call('/api/plugins/catalog', 'GET', undefined, {})).status, 401);
  assert.equal((await call('/api/plugins/chat-toolbar/order', 'PATCH', { id: 'world', anchor: 'music', side: 'after' })).status, 400);
  assert.equal((await toggle('world', false)).status, 404);
  assert.equal((await toggle('edge-bridge', 'yes')).status, 400);
  assert.equal((await toggle('citation-check', false)).status, 200);
  assert.equal((await call('/api/citation-check/runs')).status, 404);
  assert.equal((await call('/plugins/citation-check/slot.js')).status, 404);
  assert.equal((await toggle('citation-check', true)).status, 200);
  assert.equal((await call('/api/citation-check/runs')).status, 200);
  assert.equal((await call('/plugins/citation-check/slot.js')).status, 200);
  assert.equal((await toggle('focus-timer', false)).status, 200);
  assert.equal((await call('/api/focus-timer')).status, 404);
  assert.equal((await call('/plugins/focus-timer/slot.js')).status, 404);
  assert.equal((await toggle('focus-timer', true)).status, 200);
  assert.equal((await call('/api/focus-timer')).status, 200);
  assert.equal((await call('/plugins/focus-timer/slot.js')).status, 200);

  const enabled = await (await toggle('edge-bridge', true)).json();
  assert.ok(enabled.ok && enabled.plugin.enabled && enabled.plugin.active);
  assert.deepEqual(enabled.manifest.plugins.find(plugin => plugin.id === 'edge-bridge').slots.map(slot => slot.slot), ['composer-menu', 'before-send']);
  assert.equal((await call('/api/edge/status')).status, 200);
  assert.equal((await call('/plugins/edge-bridge/slot.js')).status, 200);
  assert.equal((await call('/plugins/edge-bridge/video-reference.mjs')).status, 200);
  assert.equal((await call('/api/edge/pair', 'POST', {}, {})).status, 401);
  for (const action of ['pair', 'poll', 'result']) {
    const response = await call('/bridge/' + action, 'OPTIONS', undefined, extension);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), extension.Origin);
    assert.equal(response.headers.get('vary'), 'Origin');
    assert.equal(response.headers.get('access-control-allow-methods'), 'POST');
  }
  assert.equal((await call('/bridge/pair', 'POST', { code: 'wrong' }, extension)).status, 400);
  assert.equal((await call('/bridge/poll', 'POST', {}, { ...extension, Origin: 'https://unrelated.example' })).status, 403);
  const unauthenticated = await call('/bridge/poll', 'POST', undefined, extension);
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers.get('access-control-allow-origin'), extension.Origin);
  assert.equal(unauthenticated.headers.get('vary'), 'Origin');
  const { code } = await (await call('/api/edge/pair', 'POST')).json();
  const { key } = await (await call('/bridge/pair', 'POST', { code }, extension)).json();
  const bridge = { ...extension, 'X-Starport-Key': key };
  const tabs = call('/api/edge/tabs');
  const { commands: [tabRequest] } = await (await call('/bridge/poll', 'POST', undefined, bridge)).json();
  assert.equal(tabRequest.action, 'tabs');
  const tab = { id: 42, title: 'Test tab', url: 'https://example.com/' };
  assert.equal((await call('/bridge/result', 'POST', { id: tabRequest.id, result: [tab] }, bridge)).status, 200);
  assert.deepEqual((await (await tabs).json()).tabs, [tab]);
  const attach = call('/api/edge/attach', 'POST', { tabId: tab.id });
  const { commands: [capture] } = await (await call('/bridge/poll', 'POST', undefined, bridge)).json();
  assert.equal(capture.action, 'capture');
  assert.equal((await call('/bridge/result', 'POST', { id: capture.id, result: { ...tab, text: 'Test text' } }, bridge)).status, 200);
  assert.equal((await attach).status, 201);

  await new Promise(resolve => hub.mobileServer.listen(0, '127.0.0.1', resolve));
  const remote = 'http://127.0.0.1:' + hub.mobileServer.address().port;
  await hub.mobileLink.update({ enabled: true, publicUrl: 'https://starport.example' });
  const pairing = await hub.mobileLink.issuePairing();
  const { deviceToken } = await (await call('/api/mobile/pair', 'POST', { code: pairing.code }, {}, remote)).json();
  const device = { 'X-Starport-Device': deviceToken };
  assert.equal((await toggle('computer-use',true)).status,200);
  const remoteComputer={...device,Origin:remote};
  assert.equal((await call('/api/computer-use','POST',{action:'state'},remoteComputer,remote)).status,403);
  assert.equal((await call('/api/computer-use/stop','POST',{},remoteComputer,remote)).status,403);
  const computerChat=hub.store.newChat({title:'Local approval fixture',workspace:dataDir,provider:'codex'});
  let answerCount=0,steerCount=0;
  const computerRun={id:'local-only-run',provider:'codex',turnMcp:{close(){}},controller:new AbortController(),
    approvals:new Map([['7',{id:'7',kind:'permission',params:{toolName:'Desk fixture'}}]]),inputChain:Promise.resolve(),
    control:{inputMode:'steer',answer:async()=>{answerCount++;},steer:async()=>{steerCount++;}}};
  hub.runner.active.set(computerChat.id,computerRun);
  try{
    const path='/api/chats/'+computerChat.id;
    const response=await call(path,'GET',undefined,remoteComputer,remote);
    const remoteState=await response.json();
    assert.equal(response.status,200,JSON.stringify(remoteState));
    assert.deepEqual(remoteState.run.approvals,[]);
    const liveResponse=await call('/api/live?chatId='+computerChat.id,'GET',undefined,remoteComputer,remote);
    const remoteLive=await liveResponse.json();
    assert.equal(liveResponse.status,200,JSON.stringify(remoteLive));
    assert.deepEqual(remoteLive.run.approvals,[]);
    assert.equal((await call(path+'/approval','POST',{id:'7',runId:computerRun.id,decision:'accept'},remoteComputer,remote)).status,403);
    assert.equal((await call(path+'/guidance','POST',{runId:computerRun.id,clientId:'remote-turn',text:'blocked'},remoteComputer,remote)).status,403);
    assert.equal((await call(path+'/approval','POST',{id:'7',runId:'old-run',decision:'accept'},computerLocal)).status,409);
    assert.deepEqual([answerCount,steerCount],[0,0]);
  }finally{hub.runner.active.delete(computerChat.id);}
  const beforeClear=await (await call('/api/computer-use','POST',{action:'state'},computerLocal)).json();
  assert.equal((await call('/api/computer-use','POST',{action:'clear-and-disable',version:beforeClear.version},computerLocal)).status,200);
  assert.equal((await call('/api/computer-use','POST',{action:'state'},computerLocal)).status,404);
  assert.equal((await call('/api/plugins/catalog', 'GET', undefined, device, remote)).status, 200);
  const blocked = await call('/api/plugins/edge-bridge', 'PATCH', { enabled: false }, device, remote);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, '此操作仅限电脑端');
  assert.equal((await call('/api/plugins/chat-toolbar/order', 'PATCH', { id: 'latex', anchor: 'music', side: 'after' }, device, remote)).status, 403);
  const remoteBridge = await call('/bridge/poll', 'POST', undefined, { ...device, ...bridge }, remote);
  assert.equal(remoteBridge.headers.get('access-control-allow-origin'), null);
  assert.notEqual(remoteBridge.status, 200);

  const started = once(hub.server, 'request');
  const pending = call('/bridge/poll', 'POST', undefined, bridge);
  await started;
  assert.equal(hub.plugins.skipsMutationCount('POST', '/bridge/poll', { remote: false }), true);
  assert.equal(hub.plugins.skipsMutationCount('POST', '/bridge/poll', { remote: true }), false);
  assert.equal((await toggle('edge-bridge', false)).status, 200);
  assert.deepEqual(await (await pending).json(), { commands: [] });
  await checkAbsent();
  assert.equal(hub.store.setting('plugins.enabled')['edge-bridge'], false);
});

test('a dormant plugin has no effects and a failed activation rolls back and leaves the queue usable', async () => {
  const dir = folder(), changes = [];
  let starts = 0, stops = 0, shouldFail = true;
  const host = new PluginHost({ dir, services: { fixture: {
    start() { starts++; return () => { stops++; }; }, shouldFail: () => shouldFail
  } }, onUiChange: manifest => changes.push(manifest) });
  try {
    writeFileSync(join(dir, 'optional.mjs'), `
      export const name = 'optional';
      export const meta = { optional: true, defaultEnabled: false };
      export const inject = ['fixture','routes'];
      export function apply(ctx) {
        ctx.effect(() => ctx.fixture.start());
        ctx.effect(() => ctx.routes.add('/api/optional', () => ({ data: 'active' })));
        if (ctx.fixture.shouldFail()) throw Error('Broken plugin');
      }
    `);
    await host.reload();
    assert.equal(starts, 0);
    assert.equal(await host.handle('GET', '/api/optional'), null);
    await assert.rejects(host.setEnabled('optional', true), /Broken plugin/);
    assert.equal(stops, 1);
    assert.equal(await host.handle('GET', '/api/optional'), null);
    assert.equal(host.listCatalog().plugins[0].enabled, false);
    shouldFail = false;
    assert.equal((await host.setEnabled('optional', true)).plugin.active, true);
    assert.deepEqual(await host.handle('GET', '/api/optional'), { data: 'active' });
    assert.equal((await host.setEnabled('optional', false)).plugin.active, false);
    assert.equal(stops, 2);
    assert.equal(await host.handle('GET', '/api/optional'), null);
    assert.ok(changes.at(-1).version > changes[0].version);
  } finally { await host.close(); remove(dir); }
});
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await delay(20);
  }
  assert.ok(check(), 'condition did not settle');
}

test('pluginDataDir validates names, keeps persistent data and cleans up temporary data on close', async () => {
  const root = folder(), dir = join(root, 'empty');
  const temporary = new PluginHost({ dir }), persistent = new PluginHost({ dir, dataDir: root });
  let scratch;
  try {
    const privateDir = persistent.ctx.pluginDataDir('sample-tool');
    writeFileSync(join(privateDir, 'settings.json'), '{}');
    assert.equal(privateDir, join(root, 'plugins', 'sample-tool'));
    for (const name of ['', '../bad', 'A', 'a/b', 'a\\b', 1, 'a'.repeat(62)]) {
      assert.throws(() => temporary.ctx.pluginDataDir(name), /名称无效/);
    }
    scratch = temporary.ctx.pluginDataDir('sample-tool');
    assert.equal(temporary.ctx.pluginDataDir('sample-tool'), scratch);
    assert.ok(existsSync(scratch));
    await persistent.close();
    assert.ok(existsSync(join(privateDir, 'settings.json')));
  } finally {
    await temporary.close();
    await persistent.close();
    remove(root);
  }
  assert.ok(!existsSync(scratch));
});

test('UI registration validates manifests and keeps public snapshots independent', async () => {
  const root = folder(), changes = [];
  const host = new PluginHost({ dir: join(root, 'plugins'), onUiChange: manifest => changes.push(manifest) });
  try {
    await host.queue;
    const ui = host.ctx.ui;
    for (const manifest of [
      { id: '../sample' }, { id: 'sample', title: 'a'.repeat(81) }, { id: 'sample', staticDir: '.' },
      { id: 'sample', slots: [{ slot: 'Bad', entry: '/plugins/sample/slot.js' }] },
      { id: 'sample', slots: [{ slot: 'test', entry: '/plugins/other/slot.js' }] },
      { id: 'sample', slots: [{ slot: 'test', entry: '/plugins/sample/%2e%2e/slot.js' }] }
    ]) assert.throws(() => ui.register(manifest));
    const slots = [{ slot: 'test', entry: '/plugins/sample/slot.js' }];
    const dispose = ui.register({ id: 'sample', slots });
    assert.throws(() => ui.register({ id: 'sample' }), /已被占用/);
    slots[0].entry = '/changed';
    const snapshot = await host.manifest();
    assert.equal(snapshot.plugins[0].slots[0].entry, '/plugins/sample/slot.js');
    snapshot.plugins[0].slots[0].entry = '/also-changed';
    assert.equal((await host.manifest()).plugins[0].slots[0].entry, '/plugins/sample/slot.js');
    assert.equal(await host.resolveStatic('/plugins/sample'), null);
    dispose();
    ui.register({ id: 'sample' });
    dispose();
    assert.equal((await host.manifest()).plugins.length, 1);
  } finally {
    await host.close();
    remove(root);
  }
  assert.deepEqual(changes.at(-1).plugins, []);
});

test('plugin routes, manifest, static pages and SSE follow an isolated hub reload', { timeout: 12000 }, async () => {
  const root = folder(), pluginDir = join(root, 'entries'), assets = join(root, 'assets'), outside = join(root, 'outside');
  mkdirSync(pluginDir); mkdirSync(assets); mkdirSync(outside);
  writeFileSync(join(assets, 'index.html'), '<meta name="hub-token" content="__HUB_TOKEN__">');
  writeFileSync(join(assets, 'slot.js'), 'export function mount() {}');
  writeFileSync(join(assets, 'document.pdf'), '%PDF-1.4');
  writeFileSync(join(outside, 'secret.js'), 'private');
  let hasSymlink = false;
  try {
    symlinkSync(outside, join(assets, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    hasSymlink = true;
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) throw error;
  }
  const file = join(pluginDir, 'sample.mjs');
  const signalSeen = Promise.withResolvers(), responseClosed = Promise.withResolvers();
  const hub = createHub({ port: 0, dataDir: root, pluginDir, pluginAi: {
    hold(signal) { signalSeen.resolve(signal); return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); },
    normal(signal) { signal.addEventListener('abort', () => responseClosed.resolve(true), { once: true }); }
  } });
  let reader;
  try {
    const port = await hub.listen(), url = 'http://127.0.0.1:' + port, controller = new AbortController();
    const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
    const get = (path, options) => fetch(url + path, { headers, ...options });
    const manifest = async () => (await get('/api/plugins')).json();
    const previous = await manifest();
    assert.deepEqual(previous.plugins, []);
    const stream = await get('/api/events', { signal: AbortSignal.timeout(8000) });
    reader = stream.body.getReader();
    let events = '';
    async function nextManifest() {
      for (;;) {
        const match = /event: plugins\ndata: ([^\n]+)\n\n/.exec(events);
        if (match) {
          events = events.slice(match.index + match[0].length);
          return JSON.parse(match[1]);
        }
        const { value, done } = await reader.read();
        assert.ok(!done, 'SSE stream ended before plugin event');
        events += Buffer.from(value).toString();
      }
    }
    writeFileSync(file, `
      export const name = 'sample', inject = ['routes', 'ui', 'ai', 'pluginDataDir'];
      export function apply(ctx) {
        ctx.pluginDataDir('sample');
        ctx.effect(() => ctx.ui.register({ id: 'sample', title: 'Sample', staticDir: ${JSON.stringify(assets)},
          slots: [{ slot: 'chat-toolbar', entry: '/plugins/sample/slot.js' }] }));
        ctx.effect(() => ctx.routes.add('/api/sample', async (method, read, { signal, url }) => {
          if (url.searchParams.has('hold')) await ctx.ai.hold(signal);
          else ctx.ai.normal(signal);
          return { data: method === 'POST' ? await read(32) : { ok: true } };
        }));
        ctx.effect(() => ctx.routes.add('/custom-sample', (method, read, { url }) =>
          url.searchParams.has('raw')
            ? { body: 'bytes', headers: { Vary: 'Origin', 'Content-Type': 'text/plain' } }
            : { data: { text: 'x'.repeat(2000) }, headers: { Vary: 'Origin' } },
          { auth: 'custom' }));
      }`);
    assert.deepEqual(await hub.plugins.reload(), { reloaded: ['sample'], removed: [], failed: [] });
    const loaded = await manifest();
    const custom = await get('/custom-sample', { headers: { Origin: 'https://extension.example', 'Accept-Encoding': 'gzip' } });
    assert.equal(custom.headers.get('content-encoding'), 'gzip');
    assert.equal(custom.headers.get('vary'), 'Origin, Accept-Encoding');
    assert.equal((await custom.json()).text.length, 2000);
    const raw = await get('/custom-sample?raw', { headers: { Origin: 'https://extension.example' } });
    assert.equal(raw.headers.get('vary'), 'Origin');
    assert.equal(await raw.text(), 'bytes');
    assert.ok(loaded.version > previous.version);
    assert.deepEqual(await nextManifest(), loaded);
    assert.deepEqual(loaded.plugins, [{ id: 'sample', title: 'Sample', version: loaded.version,
      slots: [{ slot: 'chat-toolbar', entry: '/plugins/sample/slot.js' }] }]);
    const redirect = await get('/plugins/sample', { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), '/plugins/sample/');
    const html = await get('/plugins/sample/');
    assert.equal(html.status, 200);
    assert.equal(await html.text(), '<meta name="hub-token" content="' + hub.token + '">');
    assert.match(html.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    assert.equal(html.headers.get('cache-control'), 'no-store');
    assert.equal(html.headers.get('content-security-policy'), "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob:; worker-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    const js = await get('/plugins/sample/slot.js');
    assert.match(js.headers.get('content-type'), /^text\/javascript/);
    assert.match(await js.text(), /export function mount/);
    assert.equal((await get('/plugins/sample/document.pdf', { method: 'HEAD' })).headers.get('content-type'), 'application/pdf');
    const invalidPaths = ['../', '%2e%2e/', '..%2f', '%5cslot.js', '%00'];
    if (hasSymlink) invalidPaths.push('escape/secret.js');
    for (const path of invalidPaths) {
      assert.equal(await rawStatus(port, '/plugins/sample/' + path), 404, path);
    }
    assert.deepEqual(await (await get('/api/sample', { method: 'POST', body: '{"ok":true}' })).json(), { ok: true });
    assert.equal((await get('/api/sample', { method: 'POST', body: JSON.stringify('x'.repeat(40)) })).status, 413);
    assert.equal(await Promise.race([responseClosed.promise, delay(75, false)]), false);
    const disconnected = get('/api/sample?hold', { signal: controller.signal });
    const rejected = assert.rejects(disconnected, { name: 'AbortError' });
    const signal = await signalSeen.promise;
    controller.abort();
    await rejected;
    await until(() => signal.aborted);

    unlinkSync(file);
    assert.deepEqual((await hub.plugins.reload()).removed, ['sample']);
    const empty = await manifest();
    assert.ok(empty.version > loaded.version);
    assert.deepEqual(empty.plugins, []);
    assert.deepEqual(await nextManifest(), empty);
    for (const path of ['/plugins/sample/', '/plugins/sample/slot.js', '/api/sample']) assert.equal((await get(path)).status, 404);
  } finally {
    await reader?.cancel();
    await hub.close();
    remove(root);
  }
});

test('ctx.ai selects an available gear, runs in a read-only empty desk and cancels cleanly', { timeout: 10000 }, async () => {
  const root = folder(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const registry = {
    list: async () => [{ id: 'codex', name: 'Codex', installed: true }, { id: 'claude', name: 'Claude', installed: true, loggedIn: false }],
    resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }), record: () => {}
  };
  const calls = [];
  const hub = createHub({ port: 0, dataDir: root, pluginDir: join(root, 'unused'), registry, implementations: {
    codex: async args => {
      calls.push(args);
      if (args.prompt.includes('hold the turn')) {
        args.setControl({ stop: release.resolve });
        entered.resolve();
        await release.promise;
      } else {
        assert.deepEqual(readdirSync(args.cwd), []);
        args.emit({ type: 'session', id: 'mock', ephemeral: true, model: 'mock-resolved' });
        args.emit({ type: 'replace', text: ' mock answer ' });
      }
    }
  } });
  try {
    const ai = hub.plugins.ctx.ai;
    const companion = hub.workflows.createCompanion({ name: 'Sample', provider: 'codex', model: 'mock-selected' });
    const targets = await ai.listTargets();
    const target = targets.companions.find(item => item.id === companion.id);
    const gearId = target.gears[0].id;
    assert.deepEqual(target.gears[0], { id: gearId, name: target.gears[0].name, provider: 'codex',
      model: 'mock-selected', effort: '', service: '', available: true });
    assert.equal(targets.defaultTarget.provider, 'codex');
    assert.equal(targets.providers[1].available, false);
    const result = await ai.runOnce({ companionId: companion.id, gearId, systemPrompt: 'return plain text', prompt: 'sample prompt' });
    assert.deepEqual(result, { text: 'mock answer', provider: 'codex', model: 'mock-resolved', companionId: companion.id, gearId });
    assert.match(calls[0].prompt, /return plain text\n\nsample prompt/);
    assert.equal(calls[0].options.sandbox, 'read-only');
    assert.equal(calls[0].ephemeral, true);
    assert.ok(!existsSync(calls[0].cwd));
    const countDesks = () => hub.store.db.prepare("SELECT COUNT(*) AS n FROM chats WHERE title = '[工位] 插件任务'").get().n;
    assert.equal(countDesks(), 0);

    const controller = new AbortController();
    const running = ai.runOnce({ provider: 'codex', model: 'mock-selected', prompt: 'hold the turn', signal: controller.signal });
    const rejected = assert.rejects(running, { status: 499 });
    await entered.promise;
    assert.equal(countDesks(), 1);
    assert.notEqual(calls[0].cwd, calls[1].cwd);
    controller.abort();
    await rejected;
    await until(() => countDesks() === 0 && !existsSync(calls[1].cwd));
    await assert.rejects(ai.runOnce({ provider: 'codex', prompt: 'pre-aborted', signal: controller.signal }), { status: 499 });
    assert.equal(calls.length, 2);
  } finally {
    release.resolve();
    await hub.close();
    remove(root);
  }
});

test('an abort before runner startup stops the late run before removing its desk', async () => {
  const allowStart = Promise.withResolvers(), done = Promise.withResolvers(), stopped = Promise.withResolvers();
  const active = new Map(), controller = new AbortController();
  let workspace, deleted = false;
  const ai = createPluginAI({
    store: {
      newChat(data) { workspace = data.workspace; return { id: 'desk' }; },
      deleteChat() { deleted = true; }
    },
    runner: {
      active,
      async start(id) {
        await allowStart.promise;
        active.set(id, { done: done.promise, approvals: new Map() });
        return { done: done.promise };
      },
      async stop(id) { stopped.resolve(); active.delete(id); done.resolve(); }
    }
  });
  try {
    const result = ai.runOnce({ provider: 'codex', prompt: 'sample', signal: controller.signal });
    controller.abort();
    await assert.rejects(result, { status: 499 });
    assert.equal(deleted, false);
    allowStart.resolve();
    await until(() => deleted);
    await stopped.promise;
    assert.ok(!existsSync(workspace));
  } finally {
    allowStart.resolve();
    done.resolve();
    if (workspace) remove(workspace);
  }
});

test('toolbar slots dispose old versions, styles and late mount callbacks', async () => {
  const root = folder(), entry = join(root, 'slot.mjs');
  const log = [], hold = Promise.withResolvers();
  const node = () => ({
    children: [], dataset: {}, style: {}, log, hold: hold.promise,
    append(child) { this.insertBefore(child, null); },
    insertBefore(child, anchor) {
      this.children.splice(anchor ? this.children.indexOf(anchor) : this.children.length, 0, child);
      child.parent = this;
    },
    get firstChild() { return this.children[0] || null; },
    querySelector(selector) { return this.children.find(child => child.id === selector.slice(1) || selector.includes('"' + child.dataset.pluginSlot + '"')); },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  });
  const toolbar = node(), music = Object.assign(node(), { id: 'music-player-top-btn' }), head = node();
  toolbar.append(music);
  const browser = {}, window = { addEventListener() {} }, document = {
    readyState: 'loading', head, createElement: node, addEventListener() {},
    querySelector: selector => selector === '.topbar .top-actions' ? toolbar : null
  };
  try {
    writeFileSync(entry, `
      const version = new URL(import.meta.url).searchParams.get('v');
      export async function mount(container, host) {
        container.append({ visible: true });
        host.addStyle('span {}');
        container.log.push('mount ' + version + ' ' + host.getContext().chatId);
        host.onDispose(() => container.log.push('dispose ' + version));
        if (version === '3') {
          await container.hold;
          host.addStyle('late {}');
          host.onDispose(() => container.log.push('late dispose'));
        }
        return { unmount() { container.log.push('unmount ' + version); } };
      }`);
    const source = readFileSync(new URL('../public/plugin-slots.js', import.meta.url), 'utf8');
    new Function('globalThis', 'window', 'document', 'BroadcastChannel', 'state', source)(
      browser, window, document, undefined, { chat: { id: 'chat', workspace: root } }
    );
    const slots = browser.StarportPluginSlots;
    const manifest = version => ({ plugins: [{ id: 'sample', version, slots: [{ slot: 'chat-toolbar', entry: pathToFileURL(entry).href }] }] });
    await slots.receive(manifest(1));
    const seam = toolbar.firstChild;
    assert.equal(seam.dataset.pluginSlot, 'chat-toolbar');
    assert.equal(toolbar.children[1], music);
    assert.equal(seam.children.length, 1);
    assert.equal(head.children.length, 1);
    await slots.receive(manifest(2));
    assert.deepEqual(log, ['mount 1 chat', 'unmount 1', 'dispose 1', 'mount 2 chat']);
    assert.deepEqual(slots.activePlugins(), ['sample']);
    const pending = slots.receive(manifest(3));
    await until(() => log.includes('mount 3 chat'));
    await slots.receive({ plugins: [] });
    assert.equal(seam.children.length, 0);
    assert.equal(head.children.length, 0);
    hold.resolve();
    await pending;
    assert.equal(head.children.length, 0);
    assert.deepEqual(slots.activePlugins(), []);
    assert.deepEqual(log.slice(-3), ['dispose 3', 'late dispose', 'unmount 3']);
  } finally {
    hold.resolve();
    remove(root);
  }
});
