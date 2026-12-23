import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { createHub } from '../src/server.mjs';
import { withBrowser } from '../src/headless-browser.mjs';
import { contextToolContent, previewImages } from '../src/context-mcp.mjs';
import { contextCommandBridge } from '../src/context-tools.mjs';
import { engine } from '../src/themes/engine.mjs';
import { themePreviewSession, themePreviewTool } from '../src/themes/preview.mjs';
import { installPreviewNetwork, previewRoute, renderThemePreview } from '../src/themes/preview-render.mjs';
import { themeModelVision } from '../src/themes/turn.mjs';
import { edge, startEdge } from './edge-session.mjs';

const viewport = { cssW: 1324, cssH: 780, dpr: 1.25 };
const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
  surfaces: { rightRail: { color: '#f3f1e6', opacity: 1, blur: 0 },
    assistantMessage: { color: '#25415d', opacity: .7, radius: 16 },
    codeBlock: { color: '#11231f', opacity: .75, blur: 0 } } };
const profileNames = async () => (await readdir(tmpdir())).filter(name => name.startsWith('starport-theme-preview-')).sort();
const start = ({ model = 'model', vision = false } = {}) => ({
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true }),
  models: async () => ({ models: [{ id: model, inputModalities: vision ? ['text', 'image'] : ['text'] }] }),
  list: async () => [],
  record() {}
});
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="880"><rect width="2048" height="880" fill="#102942"/>' +
  '<path fill="#2d6782" d="M0 620 Q500 460 1000 650 T2048 620 V880 H0Z"/>' +
  '<circle cx="1450" cy="330" r="135" fill="#c9845f"/><circle cx="1450" cy="330" r="105" fill="#b27357"/></svg>';

test('preview route rejects remote destinations, arbitrary API calls, tokens and private paths', async () => {
  const origin = 'https://starport-preview.invalid';
  const identity = 'a'.repeat(64) + '.svg';
  const route = previewRoute(Buffer.from('<p>Example</p>'), new Map([[identity, Buffer.from(svg)]]));
  assert.equal((await route({ method: 'GET', url: origin + '/api/themes/media/' + identity })).type, 'image/svg+xml');
  assert.equal((await route({ method: 'GET', url: origin + '/api/workflows/state?surface=workbench' })).type, 'application/json');
  for (const url of ['https://example.invalid/image.png', 'http://127.0.0.1:3210/api/state',
    origin + '/api/state', origin + '/api/token', origin + '/.data/private.png', origin + '/../../private.png',
    origin + '/%2e%2e/private.png', origin + '/api/themes/media/missing.svg']) {
    assert.equal(await route({ method: 'GET', url }), null, url);
  }
  assert.equal(await route({ method: 'POST', url: origin + '/api/themes' }), null);
});

test('preview interception blocks an actual outbound browser request without relying on CSP', { skip: !existsSync(edge) }, async t => {
  let reached = 0;
  const server = createServer((_req, res) => { reached++; res.end('private route fixture'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/private.png';
  const page = Buffer.from('<html><script>var done = new Promise(resolve => {' +
    'const img = new Image(); img.onload=()=>resolve("loaded"); img.onerror=()=>resolve("blocked"); img.src=' +
    JSON.stringify(url) + ';document.documentElement.append(img);});</script></html>');
  const origin = 'https://starport-preview.invalid/';
  const blocked = new Set();
  await withBrowser(edge, AbortSignal.timeout(12000), async (call, on) => {
    const route = previewRoute(page, new Map());
    await installPreviewNetwork(call, on, async request => {
      const reply = await route(request);
      if (!reply) blocked.add(request.url);
      return reply && { ...reply, policy: undefined };
    });
    await call('Page.navigate', { url: origin });
    while (!(await call('Runtime.evaluate', { expression: 'typeof done !== "undefined"', returnByValue: true })).result.value) await pause(20);
    const result = await call('Runtime.evaluate', { expression: 'done', returnByValue: true, awaitPromise: true });
    assert.equal(result.result.value, 'blocked');
  });
  assert(blocked.has(url));
  assert.equal(reached, 0);
});

test('validation and render budgets, cancellation, timeout and MCP transport', async () => {
  const opus = { id: 'opus', resolvedModel: 'claude-opus-4-6' };
  assert(themeModelVision({ source: 'native', models: [opus] }, 'opus', undefined, 'claude'));
  assert(!themeModelVision({ source: 'aliases', models: [opus] }, 'opus', undefined, 'claude'));
  assert(!themeModelVision({ source: 'native', models: [{ ...opus, inputModalities: ['text'] }] }, 'opus', undefined, 'claude'));
  const ready = { proposal: { theme }, media: new Map() };
  const options = { viewport, isCurrent: () => true };
  const turn = new AbortController();
  let count = 0;
  const service = themePreviewSession({ turnSignal: turn.signal, options, mode: 'mcp',
    render: async () => { count++; return [{ name: 'home-open', image: Buffer.from('example-pixels') }]; },
    proposals: { ingest: async (candidate, request) => { assert(request.dryRun); return ready; } }
  });
  await assert.rejects(service.call('{'), /括号/);
  await assert.rejects(service.call(JSON.stringify({ ...theme, scene: { chat: { layers: [
    { id: 'test', asset: '../outside.svg', x: 50, y: 50, fit: 'cover', blur: 0, opacity: 1 }
  ] } } })), /scene.*平铺/);
  const first = await service.call(JSON.stringify(theme));
  assert.equal(first.status, 'ok');
  assert.equal(first[previewImages].length, 1);
  assert.equal(contextToolContent(first).content[1].type, 'image');
  assert(!JSON.stringify(first).includes(first[previewImages][0].data));
  const transports = [];
  const bridge = await contextCommandBridge({ call: (_name, _args, options) => { transports.push(options.transport); return first; } });
  try {
    const request = mcpContent => fetch(bridge.env.STARPORT_CONTEXT_URL, { method: 'POST', headers: {
      'X-Starport-Context': bridge.env.STARPORT_CONTEXT_TOKEN, 'Content-Type': 'application/json'
    }, body: JSON.stringify({ name: themePreviewTool, arguments: { draft: JSON.stringify(theme) }, mcpContent }) });
    assert.equal((await (await request(true)).json()).content[1].data, first[previewImages][0].data);
    assert(!(await (await request(false)).text()).includes(first[previewImages][0].data));
    assert.deepEqual(transports, ['mcp', 'command']);
  } finally { await bridge.close(); }
  await service.call(JSON.stringify(theme));
  await service.call(JSON.stringify(theme));
  await assert.rejects(service.call(JSON.stringify(theme)), /3 次/);
  assert.equal(count, 3);
  await service.close();

  const negotiated = themePreviewSession({ turnSignal: turn.signal, options, mode: 'text',
    render: async (_theme, _media, _viewport, _signal, { capture }) => [{ name: 'home-open', image: capture && Buffer.from('image') }],
    proposals: { ingest: async () => ready } });
  negotiated.enableMcpImages();
  assert.equal(contextToolContent(await negotiated.call(JSON.stringify(theme), 'mcp')).content[1].type, 'image');
  assert.equal((await negotiated.call(JSON.stringify(theme), 'command')).note, '此通道仅提供渲染报告，没有传递截图。');
  await negotiated.close();

  const invalid = themePreviewSession({ turnSignal: turn.signal, options, mode: 'text',
    proposals: { ingest: async () => { throw Error('should not ingest'); } } });
  for (let i = 0; i < 8; i++) await assert.rejects(invalid.call('bad'), /无法解析/);
  await assert.rejects(invalid.call('bad'), /8 次/);
  await invalid.close();
  const legacy = engine.sample(2);
  for (const outcome of ['no-browser', 'deadline', 'cancel']) {
    const active = new AbortController();
    const renderer = outcome === 'no-browser'
      ? (...args) => renderThemePreview(...args.slice(0, 4), { browsers: () => [] })
      : async (_theme, _media, _viewport, signal) => pause(1000, [], { signal });
    const session = themePreviewSession({ turnSignal: active.signal, options, mode: 'text', render: renderer,
      deadline: outcome === 'deadline' ? 15 : 500, proposals: { ingest: async () => ({ ...ready, proposal: { theme: legacy } }) } });
    const call = session.call(JSON.stringify(theme));
    if (outcome === 'no-browser') {
      const report = await call;
      assert.equal(report.status, 'no-browser');
      assert.equal(report.surfaces.home.leftRail.actual.opacity, 1);
      assert(report.surfaces.chat.codeBlock.contrast >= 4.5);
    }
    else {
      if (outcome === 'cancel') active.abort();
      await assert.rejects(call, outcome === 'cancel' ? /取消/ : /超时/);
    }
    await session.close();
  }
});

test('Codex mock turn previews, revises, saves and resumes the same native conversation', { skip: !existsSync(edge), timeout: 90000 }, async t => {
  const before = await profileNames();
  const dir = await mkdtemp(join(tmpdir(), 'starport-preview-roundtrip-'));
  const storage = join(dir, 'data');
  let browser, first, revised, previewPaths, inboxPath, nativeSession;
  const ordinary = [];
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: storage, registry: start({ vision: true }),
    muteAlerts: true, seedBuiltinWorkbenchCompanions: true, workshopOptions: { managed: false, autoRefresh: false },
    implementations: { codex: async ({ prompt, contextTools, contextEnv, session, emit }) => {
      if (!contextTools.definitions.some(row => row.name === themePreviewTool)) {
        ordinary.push({ prompt, session, tools: contextTools.definitions.map(row => row.name), env: contextEnv });
        emit({ type: 'session', id: 'persistent-thread' });
        emit({ type: 'final-answer', text: 'Ordinary reply.' });
        return;
      }
      nativeSession = session;
      assert(prompt.includes('--draft-file'));
      assert(!contextTools.sessionDefinitions.some(row => row.name === themePreviewTool));
      inboxPath = JSON.parse(prompt.match(/Write theme files only into this turn.s inbox: (.*)/)[1]);
      await writeFile(join(inboxPath, 'sea.svg'), svg);
      const layer = { id: 'sea', asset: 'sea.svg', opacity: 1, blur: 0, x: 50, y: 50, fit: 'cover',
        focus: { x: 60, y: 21, width: 20, height: 44 } };
      const draft = { ...theme, scene: { home: { layers: [layer] }, chat: { layers: [layer] } } };
      await assert.rejects(contextTools.call(themePreviewTool, { draft: JSON.stringify({
        ...draft, scene: { home: { layers: [{ ...layer, asset: 'missing.svg' }] } }
      }) }), /missing.svg/);
      first = await contextTools.call(themePreviewTool, { draft: JSON.stringify(draft) });
      assert.equal(first.status, 'ok');
      assert(first.views.every(row => !row.hasToken && !row.mediaErrors.length));
      assert.equal(first.views[1].focus.length, 1);
      assert.equal(typeof first.views[1].focus[0].cut, 'boolean');
      assert.equal(first.views[2].focus[0].cut, false);
      assert.equal(first.renders, 1);
      assert.equal(hub.themes.proposals.staging.size, 0);
      assert.deepEqual(await readdir(inboxPath), ['sea.svg']);
      assert.equal(await readFile(join(inboxPath, 'sea.svg'), 'utf8'), svg);
      // The sample pale rail needs a different look. Change its exact color and re-preview.
      draft.surfaces = { ...draft.surfaces, rightRail: { ...draft.surfaces.rightRail, color: '#dce9ef' } };
      const request = await fetch(contextEnv.STARPORT_CONTEXT_URL, { method: 'POST', headers: {
        'X-Starport-Context': contextEnv.STARPORT_CONTEXT_TOKEN, 'Content-Type': 'application/json'
      }, body: JSON.stringify({ name: themePreviewTool, arguments: { draft: JSON.stringify(draft) } }) });
      assert.equal(request.status, 200);
      revised = await request.json();
      assert.equal(revised.status, 'ok');
      assert.equal(revised.renders, 2);
      assert.notEqual(revised.views[0].styles.rightRail.backgroundColor, first.views[0].styles.rightRail.backgroundColor);
      previewPaths = revised.views.map(row => row.path);
      const output = process.env.STARPORT_THEME_STEP4_SCREENSHOTS;
      if (output) await mkdir(output, { recursive: true });
      for (const row of revised.views) {
        const jpeg = await readFile(row.path);
        assert.equal(jpeg.readUInt16BE(), 0xffd8);
        if (output) await writeFile(join(output, row.name + '.jpg'), jpeg);
      }
      emit({ type: 'tool', id: 'generic-mcp', name: 'MCP', status: 'completed',
        output: JSON.stringify([{ type: 'image', mimeType: 'image/jpeg', data: '/9j/example-preview-image' }]) });
      emit({ type: 'session', id: 'persistent-thread' });
      emit({ type: 'final-answer', text: 'Updated theme.\n\n~~~text\nExample code\n~~~\n\n~~~starport-theme\n' + JSON.stringify(draft) + '\n~~~' });
    }}
  });
  t.after(async () => { await browser?.close(); await hub.close(); await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); });
  hub.store.setSetting('workbench.firstLanguage', false);
  hub.store.setSetting('workbench.firstTheme', false);
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const chat = hub.store.newChat({ title: 'fixture-only workspace title', workspace: dir, provider: 'codex',
    options: { codex: { model: 'model', sandbox: 'workspace-write' } } });
  const send = async (text, themeCommand = false) => {
    const run = await hub.runner.start(chat.id, text, [], { themeCommand, viewport });
    await run.done;
    return hub.store.messageById(chat.id, run.assistant.id);
  };
  await send('First normal turn.');
  const turn = await send('/theme harbor panorama', true);
  assert.equal(turn.status, 'complete', turn.details.error);
  assert(turn.details.themeProposal, JSON.stringify(turn.details));
  assert.equal(nativeSession, 'persistent-thread');
  assert(previewPaths.every(path => !existsSync(path)));
  assert(!existsSync(inboxPath));
  assert.deepEqual(await profileNames(), before);
  const recorded = JSON.stringify(turn.details.tools);
  assert(recorded.includes(themePreviewTool) && !recorded.includes('sea.svg') && !recorded.includes('screenshotDpr'));
  assert(!recorded.includes('example-preview-image'));
  await send('Continue the ordinary conversation.');
  assert.deepEqual(ordinary[1].tools, ordinary[0].tools);
  assert.equal(ordinary[1].session, 'persistent-thread');
  assert(!ordinary[1].env.STARPORT_CONTEXT_URL);
  assert(!ordinary[1].prompt.includes('--draft-file'));
  const readonly = hub.store.newChat({ title: 'Read-only fixture', workspace: dir, provider: 'codex',
    options: { codex: { model: 'model', sandbox: 'read-only' } } });
  await (await hub.runner.start(readonly.id, '/theme 静态色板', [], { themeCommand: true, viewport })).done;
  assert(!ordinary.at(-1).tools.includes(themePreviewTool));
  assert(ordinary.at(-1).prompt.includes('This turn has no theme preview.'));

  browser = await startEdge(join(dir, 'profile'), { sandbox: true });
  await browser.viewport(viewport.cssW, viewport.cssH);
  await browser.call('Page.navigate', { url: origin });
  await browser.wait('document.readyState === "complete" && typeof openChat === "function"');
  await browser.evaluate('refresh().then(() => openChat(' + JSON.stringify(chat.id) + '))');
  await browser.wait('!!document.querySelector(".theme-proposal .theme-proposal-actions button")');
  await browser.click('.theme-proposal .theme-proposal-actions button');
  await browser.wait('!!document.documentElement.dataset.customTheme?.startsWith("local-")');
  const actual = await browser.evaluate(`(() => {
    const keys = {leftRail:"#sidebar", rightRail:"#features", topbar:".topbar", composer:"#composer",
      assistantMessage:"#messages .message:not(.user)", codeBlock:"#messages pre"};
    return Object.fromEntries(Object.entries(keys).map(([key,sel]) => {
      const {color,backgroundColor,borderRadius,backdropFilter}=getComputedStyle(document.querySelector(sel));
      return [key,{color,backgroundColor,borderRadius,backdropFilter}];
    }));
  })()`);
  const expected = revised.views[1].styles;
  assert.deepEqual(actual, Object.fromEntries(Object.keys(actual).map(key => [key, expected[key]])));
});

test('an aborted isolated browser removes its profile', { skip: !existsSync(edge), timeout: 15000 }, async () => {
  const before = await profileNames(), controller = new AbortController();
  const rendering = renderThemePreview(theme, new Map(), viewport, controller.signal);
  await pause(250);
  controller.abort();
  await assert.rejects(rendering, { name: 'AbortError' });
  assert.deepEqual(await profileNames(), before);
});

test('preview follows responsive drawer rules instead of forcing both rails into a phone layout', { skip: !existsSync(edge), timeout: 18000 }, async () => {
  const views = await renderThemePreview(theme, new Map(), { cssW: 416, cssH: 780, dpr: 2 }, AbortSignal.timeout(15000),
    { browsers: () => [edge], capture: false });
  assert(views[0].styles.leftRail && !views[0].styles.rightRail);
  assert(views[1].styles.rightRail && !views[1].styles.leftRail);
  assert(views.slice(2).every(({ styles }) => !styles.leftRail && !styles.rightRail));
});
