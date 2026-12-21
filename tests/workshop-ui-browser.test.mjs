import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';
import { publisher, currentCatalog } from './fixtures/workshop.mjs';

async function setup(t, workshopOptions = { autoRefresh: false }, seedBuiltinWorkbenchCompanions) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-workshop-ui-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    registry: { list: async () => [], resolve: () => null }, workshopOptions, seedBuiltinWorkbenchCompanions });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });

  const port = await hub.listen();
  assert.notEqual(port, 3210);
  browser = await startEdge(join(dir, 'edge'));
  await browser.viewport(1440, 900);
  await browser.call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await browser.wait('typeof state !== "undefined" && state.loaded && !!globalThis.StarportWorkshop');
  return { browser, hub, dir };
}

test('Workshop downloads and selects portraits without activation and previews the installed revision', {
  skip: !existsSync(edge), timeout: 60000,
}, async t => {
  const { browser, hub, dir } = await setup(t, { managed: true, autoRefresh: false,
    fetcher: async () => { throw Error('Offline fixture'); } });
  const { evaluate, wait, click } = browser;
  const portrait = (id, companion, entry, hash) => ({ id, type: 'portrait', source: 'community',
    title: id, author: 'Fixture', license: 'MIT', engine: '*', version: '1.0.0',
    target: { companion }, entry, sha256: hash.repeat(64) });
  const chatgpt = portrait('fixture-chatgpt', 'default_chatgpt', 'image.png', 'a');
  const claude = { ...portrait('portrait-claude', 'default_claude', 'public/world/companion-portraits/claude.png', 'b'),
    source: 'official' };
  const next = { ...chatgpt, version: '2.0.0', entry: 'new.png', sha256: 'c'.repeat(64), target: claude.target };
  const image = await sharp({ create: { width: 4, height: 6, channels: 4, background: '#98ccee' } }).png().toBuffer();
  await mkdir(dirname(join(dir, claude.entry)), { recursive: true });
  await Promise.all([chatgpt, claude].map(item => writeFile(join(dir, item.entry), image)));
  const { workshop } = hub;
  await workshop.ready;
  workshop.useCatalog({ items: [chatgpt, claude] });
  workshop.ensure = async id => workshop.get(id);
  const requests = [], previews = [];
  workshop.portraitPreview = async id => { previews.push(id); return { body: image, type: 'image/png' }; };
  workshop.remove = async id => {
    const record = workshop.records.get(id);
    workshop.untrack(record);
    workshop.emit(id, 'remove', record);
  };
  const interrupted = Promise.withResolvers();
  t.after(() => interrupted.resolve());
  workshop.install = async (id, request) => {
    requests.push(id);
    const item = workshop.get(id);
    assert.equal(request.version, item.version);
    assert.equal(request.sha256, item.sha256);
    if (id === claude.id && requests.filter(value => value === id).length === 1) {
      await interrupted.promise;
      throw Object.assign(Error('立绘暂不可下载'), { status: 503 });
    }
    workshop.track({ ...item, dir, manifest: { files: { [item.entry]: item.sha256 } } });
    return workshop.get(id);
  };

  const focus = (action, item) => `[data-workshop-focus="${action}:${item.id}"]`;
  const control = (action, item) => `document.querySelector(${JSON.stringify(focus(action, item))})`;
  const enabled = (action, item) => `${control(action, item)}?.disabled === false`;
  const label = item => `${control('portrait', item)}?.textContent`;
  await evaluate("applyLanguage('zh')");
  await click('#sidebar-workshop-btn');
  await wait(enabled('details', claude));
  await wait(`${label(claude)} === '下载并设为立绘'`);
  await browser.viewport(320, 800);
  try {
    assert.equal(await evaluate(`(() => {
      const button = ${control('portrait', claude)};
      const bounds = button.getBoundingClientRect();
      return innerWidth === 320 && bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth &&
        button.scrollWidth <= button.clientWidth && button.textContent === '下载并设为立绘';
    })()`), true);
  } finally { await browser.viewport(1440, 900); }
  await click(focus('details', claude));
  await wait(`${label(claude)} === '下载并设为立绘'`);
  assert.equal(await evaluate(`!${control('install', claude)}`), true);
  for (const theme of ['sea', 'port', 'deep-space', 'light']) {
    await evaluate(`StarportTheme.set(${JSON.stringify(theme)})`);
    assert.equal(await evaluate('document.documentElement.dataset.theme'), theme);
    assert.equal(await evaluate(`${control('portrait', claude)}.classList.contains('primary-button')`), true);
    assert.ok(await evaluate(`${control('portrait', claude)}.offsetWidth`) > 0);
  }

  await click(focus('portrait', claude));
  await wait(`${label(claude)} === '正在下载立绘'`);
  assert.equal(await evaluate(enabled('portrait', claude)), false);
  assert.equal(await evaluate(enabled('install', claude)), false);
  interrupted.resolve();
  await wait("$('.workshop-error')?.textContent === '立绘暂不可下载'");
  assert.equal(hub.store.setting('world.portraitGallery', {}).default_claude, undefined);
  await click(focus('portrait', claude));
  await wait(`${label(claude)} === '当前立绘' && ${enabled('remove', claude)}`);
  assert.equal(await evaluate(enabled('portrait', claude)), false);
  assert.equal(hub.store.setting('world.portraitGallery', {}).default_claude.selected, 'builtin:claude.png');
  assert.deepEqual(hub.store.setting('world.activatedCompanions', []), []);
  assert.deepEqual(requests, [claude.id, claude.id]);

  assert.equal(hub.store.activateWorldCompanion({ provider: 'codex' }), true);
  await click('[data-workshop-focus="back"]');
  await click(focus('portrait', chatgpt));
  await click(focus('details', chatgpt));
  await wait(`${label(chatgpt)} === '当前立绘'`);
  assert.equal(hub.store.setting('world.portraitGallery', {}).default_chatgpt?.selected, 'workshop:' + chatgpt.id);
  workshop.useCatalog({ items: [next, claude] });
  workshop.emit(null, 'catalog');
  await wait("$('.workshop-properties')?.textContent.includes('2.0.0')");
  await wait("$('.workshop-preview')?.naturalWidth === 4");
  assert.equal(await evaluate("$('.workshop-preview').getAttribute('src')"),
    '/api/workshop/files/' + chatgpt.id + '/image.png?v=' + chatgpt.sha256);
  await wait(`${label(chatgpt)} === '当前立绘' && ${enabled('install', chatgpt)}`);
  assert.equal(hub.store.setting('world.portraitGallery', {}).default_chatgpt.selected, 'workshop:' + chatgpt.id);
  assert.deepEqual(hub.store.setting('world.activatedCompanions', []), ['default_chatgpt']);
  assert.deepEqual(requests, [claude.id, claude.id, chatgpt.id]);
  const before = previews.filter(id => id === chatgpt.id).length;
  await click(focus('remove', chatgpt));
  await wait(`!${control('remove', chatgpt)}`);
  await click('[data-workshop-focus="back"]');
  await click(focus('details', chatgpt));
  await wait(`${label(chatgpt)} === '下载并设为立绘'`);
  await delay(1100);
  assert.equal(previews.filter(id => id === chatgpt.id).length, before);
  assert.deepEqual(browser.errors, []);
});

for (const live of [true, false]) test(live
  ? 'live portrait removal on a hidden settings tab requires visible download confirmation'
  : 'mixed gear and portrait drafts survive a stale portrait 409 and save on the second attempt', {
  skip: !existsSync(edge), timeout: 60000,
}, async t => {
  const { browser, hub, dir } = await setup(t, undefined, true);
  const { evaluate, wait, click } = browser;
  const item = { id: 'fixture-portrait', type: 'portrait', source: 'community', title: 'Fixture Portrait',
    author: 'Fixture', license: 'MIT', engine: '*', version: '1.0.0', sha256: 'b'.repeat(64),
    target: { companion: 'default_chatgpt' }, entry: 'fixture.png' };
  const { workshop } = hub;
  const png = await sharp({ create: { width: 4, height: 6, channels: 4, background: '#98ccee' } }).png().toBuffer();
  await writeFile(join(dir, item.entry), png);
  const activate = () => workshop.track({ ...item, dir, manifest: { files: { [item.entry]: item.sha256 } } });
  const fallback = { ...item, id: 'fixture-fallback', title: 'Fixture Fallback', sha256: 'c'.repeat(64) };
  workshop.useCatalog({ items: [item, fallback] });
  workshop.track({ ...fallback, dir, manifest: { files: { [fallback.entry]: fallback.sha256 } } });
  activate();
  const installs = [];
  workshop.install = async (id, { sha256 }) => {
    assert.equal(id, item.id);
    assert.equal(sha256, item.sha256);
    installs.push(id);
    activate();
  };
  workshop.remove = async id => {
    const record = workshop.records.get(id);
    workshop.untrack(record);
    workshop.emit(id, 'remove', record);
  };

  await wait('!!document.querySelector(".first-theme-dialog[open]") || globalThis.StarportWorkflows?.status === "ready"');
  await evaluate('document.querySelector(\'.first-theme-dialog [data-theme-choice="deep-space"]\')?.click()');
  await wait('globalThis.StarportWorkflows?.status === "ready" && !!StarportWorkflows.companion("default_chatgpt")');
  if (!live) {
    hub.workflows.updateCompanion('default_chatgpt', { gearVersion: 2, gears: [
      { id: 'closure-gear', name: '原档位', provider: 'codex', model: 'gpt-5.4' }
    ] });
    await wait('StarportWorkflows.companion("default_chatgpt").gears?.[0]?.id === "closure-gear"');
  }
  workshop.untrack(workshop.records.get(item.id));
  for (const sha256 of [undefined, '', 'e'.repeat(64)]) {
    assert.equal(await evaluate(`api('/world/portrait', 'POST', ${JSON.stringify({
      companionId: 'default_chatgpt', selection: 'workshop:' + item.id, allowDownload: true, sha256
    })}).then(() => 200, error => error.status)`), 409);
    assert.deepEqual(installs, []);
  }
  activate();
  await evaluate(`applyLanguage("zh"); StarportAgentsRoom.selectCompanion(StarportWorkflows.companion("default_chatgpt"));
    StarportAgentsRoom.refreshWorldMeta()`);
  await wait('!!document.querySelector("#companion-pack-btn")');
  await click('#companion-pack-btn');
  const dialog = '.companion-settings-dialog[open]';
  const option = dialog + ' [title="Fixture Portrait"]';
  await wait(`!!document.querySelector(${JSON.stringify(option)})`);
  await click(option);
  await wait(`document.querySelector('${dialog} .companion-modal-portrait-img')?.naturalHeight === 6`);
  const portraitRequests = [], previewRequests = [];
  browser.listeners.addEventListener('Network.requestWillBeSent', ({ detail }) => {
    if (detail.request.method === 'POST' && detail.request.url.endsWith('/api/world/portrait')) {
      portraitRequests.push(JSON.parse(detail.request.postData));
    }
    if (detail.request.method === 'POST' && detail.request.url.endsWith(`/api/workshop/${item.id}/preview`)) {
      previewRequests.push(detail.request.url);
    }
  });
  await browser.call('Network.enable');
  if (!live) {
    await click('#companion-settings-gears-tab');
    await wait(`!!document.querySelector('${dialog} input[name=gearName]')`);
    await evaluate(`(() => {
      const gear = document.querySelector('${dialog} input[name=gearName]');
      gear.value = '确认下载回归档位';
      gear.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    // Keep this window's pre-removal snapshot through the initial submit.
    await evaluate('StarportAgentsRoom.refreshWorkshopArt = async () => {}');
  }
  await click('#companion-settings-persona-tab');
  const draft = dialog + ' textarea';
  await evaluate(`document.querySelector(${JSON.stringify(draft)}).value = '跨窗口保存草稿'`);
  const second = await browser.newWindow();
  await second.call('Page.navigate', { url: await evaluate('location.origin') });
  await second.wait('typeof state !== "undefined" && state.loaded');
  await second.evaluate(`api("/workshop/${item.id}", "DELETE")`);
  assert.equal(workshop.get(item.id).installed, false);
  const notice = `document.querySelector('${dialog} .companion-settings-portrait-info')`;
  if (live) await wait(`${notice}.textContent.includes('保存时下载立绘')`);
  else assert.equal(await evaluate(`${notice}.textContent.includes('保存时下载立绘')`), false);
  assert.equal(await evaluate(`${notice}.getClientRects().length`), 0);

  await click(dialog + ' button[type=submit]');
  await wait(`document.querySelector('${dialog}')?.textContent.includes("请核对下载提示后重新保存")`);
  assert.deepEqual(installs, []);
  await wait(`${notice}.textContent.includes('保存时下载立绘') && ${notice}.getClientRects().length > 0`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(draft)}).value`), '跨窗口保存草稿');
  assert.equal(portraitRequests.length, live ? 0 : 1);
  if (!live) {
    assert.equal(portraitRequests[0].allowDownload, false);
    assert.equal(hub.workflows.companion('default_chatgpt').gears[0].name, '确认下载回归档位');
  }
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(option)}).getAttribute('aria-pressed')`), 'true');
  await click(dialog + ' button[type=submit]');
  await wait(`!document.querySelector('${dialog}')`);
  assert.deepEqual(installs, [item.id]);
  assert.equal(portraitRequests.at(-1).allowDownload, true);
  assert.equal(portraitRequests.at(-1).sha256, item.sha256);
  const saved = hub.workflows.companion('default_chatgpt');
  assert.equal(saved.persona, '跨窗口保存草稿');
  if (!live) assert.equal(saved.gears[0].name, '确认下载回归档位');
  assert.equal(hub.store.setting('world.portraitGallery', {}).default_chatgpt.selected, 'workshop:' + item.id);
  if (!live) return;

  const viewer = '.companion-media-lightbox[open]';
  const fixture = viewer + ' [title="Fixture Portrait"]';
  const fallbackControl = viewer + ' [title="Fixture Fallback"]';
  await evaluate(`StarportAgentsRoom.savePortraitSelection('default_chatgpt', 'workshop:${fallback.id}')`);
  await wait('!!document.querySelector(".companion-portrait-open")');
  await click('.companion-portrait-open');
  await wait(`document.querySelector('${fallbackControl}')?.getAttribute('aria-pressed') === 'true'`);
  await click(fixture);
  const removeFromViewer = viewer + ' .companion-gallery-actions .room-text-action:nth-of-type(2)';
  await wait(`document.querySelector('${removeFromViewer}')?.hidden === false`);
  const count = previewRequests.length;
  await click(removeFromViewer);
  await wait(`StarportAgentsRoom.worldMeta.portraitGalleries.default_chatgpt.items
    .find(item => item.packageId === '${item.id}')?.installed === false`);
  await wait(`document.querySelector('${viewer} button[aria-label="下一张立绘"]')?.disabled === false`);
  await click(fallbackControl);
  await wait(`document.querySelector('${fixture}')?.getAttribute('aria-pressed') === 'false'`);
  await browser.call('Page.bringToFront');
  await wait(`document.querySelector('${fixture}')?.getAttribute('aria-pressed') === 'false'`);
  const steps = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('${viewer} .companion-portrait-thumbnail')];
    const current = rows.findIndex(row => row.getAttribute('aria-pressed') === 'true');
    const target = rows.indexOf(document.querySelector('${fixture}'));
    return (target - current + rows.length) % rows.length;
  })()`);
  assert.ok(steps > 0);
  for (let index = 0; index < steps; index++) {
    await browser.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await browser.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  }
  await wait(`document.querySelector('${fixture}')?.getAttribute('aria-pressed') === 'true'`);
  await delay(1100);
  assert.equal(previewRequests.length, count);
});

for (const [scenario, companion, delisted] of [
  ['with a target companion', 'default_chatgpt', false],
  ['without a target companion', 'retired_companion', false],
  ['with a delisted portrait', 'default_chatgpt', true]
]) test('Workshop retries cleanup ' + scenario, { skip: !existsSync(edge), timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-cleanup-ui-'));
  const dataDir = join(dir, 'data');
  const p = publisher();
  const png = await sharp({ create: { width: 4, height: 6, channels: 4, background: '#98ccee' } }).png().toBuffer();
  const credit = Buffer.from('Illustration by Fixture.');
  const item = p.release({ id: 'cleanup-portrait', source: 'official', type: 'portrait',
    entry: 'portrait.png', target: { companion } },
  new Map([['portrait.png', png], ['CHARACTER-ART-LICENSE.md', credit]]));
  const endpoint = '/api/workshop/' + item.id;
  const version = join(dataDir, 'packages', item.id, item.version);
  const creditFile = join(version, 'CHARACTER-ART-LICENSE.md');
  const pngFile = join(version, 'portrait.png');
  let hub, browser, origin;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub?.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  async function start(initialCatalog) {
    hub = createHub({ port: 0, mobilePort: 0, dataDir, muteAlerts: true, seedBuiltinWorkbenchCompanions: true,
      registry: { list: async () => [], resolve: () => null },
      workshopOptions: { managed: true, autoRefresh: false, publicKeys: p.keys, initialCatalog, mirror: '',
        fetcher: async url => {
          assert.equal(url.href, item.url);
          return new Response(p.packets.get('/packages/' + item.sha256 + '.zip'));
        }
      } });
    origin = 'http://127.0.0.1:' + await hub.listen();
  }
  const request = (path, method = 'GET') =>
    fetch(origin + path, { method, headers: { Origin: origin, 'X-Hub-Token': hub.token } });
  async function catalogItem() {
    const response = await request('/api/workshop');
    assert.equal(response.status, 200);
    return (await response.json()).items.find(row => row.id === item.id);
  }

  await start(p.catalog([item]));
  await hub.workshop.install(item.id);
  await unlink(creditFile);
  assert.equal((await request(endpoint, 'DELETE')).status, 409);
  await hub.close();
  await start(delisted ? p.catalog([], 2) : p.catalog([item]));
  assert.equal((await catalogItem()).cleanupPending, true);
  assert.equal(hub.workshop.items.has(item.id), !delisted);
  assert.deepEqual(await readFile(pngFile), png);

  browser = await startEdge(join(dir, 'edge'));
  const { call, click, evaluate, wait } = browser;
  const methods = [], responses = [];
  browser.listeners.addEventListener('Network.requestWillBeSent', ({ detail: { request: { url, method } } }) => {
    const path = new URL(url).pathname;
    if (method !== 'GET' && (path === endpoint || path.startsWith(endpoint + '/'))) methods.push([method, path]);
  });
  browser.listeners.addEventListener('Network.responseReceived', ({ detail: { response: { url, status } } }) => {
    if (new URL(url).pathname === endpoint) responses.push(status);
  });
  await call('Network.enable');
  await call('Page.navigate', { url: origin });
  await wait('typeof state !== "undefined" && state.loaded && globalThis.StarportWorkflows?.status === "ready" && !!globalThis.StarportAgentsRoom');
  await evaluate("applyLanguage('zh'); document.querySelector('.first-theme-dialog [data-theme-choice]')?.click()");
  await evaluate('StarportAgentsRoom.refreshWorldMeta()');
  assert.equal(await evaluate(`!!StarportAgentsRoom.workshopPortrait('${item.id}')`), companion === 'default_chatgpt');
  await click('#sidebar-workshop-btn');

  const selector = action => `[data-workshop-focus="${action}:${item.id}"]`;
  const node = action => `document.querySelector(${JSON.stringify(selector(action))})`;
  const retry = node('remove');
  const error = "document.querySelector('.workshop-error')";
  const onlyCleanup = async () => assert.equal(await evaluate(`!${node('install')} && !${node('portrait')}`), true);
  await wait(`${retry}?.textContent === '重试清理' && ${error}?.textContent.includes('部分本地文件无法清理')`);
  await onlyCleanup();
  await evaluate("$('#workshop-origin').value = 'installed'; $('#workshop-origin').dispatchEvent(new Event('change'))");
  await wait(`${retry}?.disabled === false`);
  await click(selector('remove'));
  await wait(`${retry}?.disabled === false && ${error}?.textContent.includes('部分本地文件无法清理')`);
  assert.deepEqual(responses, [409]);
  assert.deepEqual(methods, [['DELETE', endpoint]]);
  assert.equal((await catalogItem()).cleanupPending, true);
  assert.deepEqual(await readFile(pngFile), png);

  await click(selector('details'));
  await evaluate("applyLanguage('en')");
  await wait(`${retry}?.textContent === 'Retry cleanup' && ${error}?.textContent.includes('Some local files')`);
  await onlyCleanup();
  await writeFile(creditFile, credit);
  await click(selector('remove'));
  await wait(`!${retry} && !${error}`);
  assert.deepEqual(responses, [409, 200]);
  assert.deepEqual(methods, [['DELETE', endpoint], ['DELETE', endpoint]]);
  await assert.rejects(readFile(pngFile), { code: 'ENOENT' });
  assert.equal(hub.workshop.cleanupPending.has(item.id), false);
  const cleaned = await catalogItem();
  if (delisted) assert.equal(cleaned, undefined);
  else {
    assert.equal(cleaned.cleanupPending, false);
    assert.equal(cleaned.error, undefined);
  }
});

test('Workshop filters the catalog, binds community consent, retries and leaves plugin settings available', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const { browser } = await setup(t);
  const output = process.env.STARPORT_WORKSHOP_SCREENSHOTS;
  if (output) await mkdir(output, { recursive: true });
  const { call, evaluate, click, wait, viewport } = browser;
  const screenshot = name => output && browser.screenshot(join(output, name + '.png'));
  const focus = key => '[data-workshop-focus="' + key + '"]';
  const install = id => focus('install:' + id);
  const details = id => focus('details:' + id);
  const submit = '#agent-desk-dialog .dialog-footer [type=submit]';
  const cancel = '#agent-desk-dialog .dialog-footer [type=button]';
  const setValue = (selector, value, event = 'change') => evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    node.value = ${JSON.stringify(value)};
    node.dispatchEvent(new Event(${JSON.stringify(event)}));
  })()`);
  const listed = async (...ids) => {
    const result = await evaluate("Array.from(document.querySelectorAll('.workshop-item-title'), node => node.dataset.workshopFocus)");
    assert.deepEqual(result, ids.map(id => 'details:' + id));
  };

  // Keep the real settings, scripts and layout. Replace only the workshop transport.
  await evaluate(`(() => {
    const originalApi = api;
    const hash = 'a'.repeat(64);
    const entry = (id, title, titleEn, type, fields = {}) => ({
      id, title, titleEn, type, version: '1.0.0', sha256: hash, source: 'official',
      compatible: true, installed: false, updateAvailable: false, status: 'idle', ...fields
    });
    const fixture = globalThis.workshopFixture = {
      ops: [], fail: false, hold: null, catalog: {
        managed: true, source: 'auto', activeSource: 'cn', offline: true, cachedAt: '2026-12-18T15:00:00Z',
        items: [
          entry('focus-clock', '专注钟', 'Focus clock', 'plugin', {
            description: '在工作台设定专注时段。', descriptionEn: 'Set a focus period from the workbench.',
            discussion: 'https://github.com/example/focus-clock/discussions/categories/feedback',
            installed: true, installedVersion: '0.9.0', updateAvailable: true, status: 'installed'
          }),
          entry('research-index', '研究资料索引',
            'Research Notebook and Cross-Reference Index for Interdisciplinary Studies', 'plugin', {
              source: 'community', author: 'Notebook Studio', license: 'MIT', engine: '^0.4.0', bytes: 262144,
              description: '为项目里的研究笔记建立索引。', descriptionEn: 'Create a searchable index of your project notes and follow references between notebooks, methods, figures, and results across several long-running projects.',
              discussion: 'https://github.com/example/research-index/discussions/7'
            }),
          entry('collab-kit', '研究协作模板', 'Research collaboration templates', 'workflow', { source: 'community' }),
          entry('sea-portrait', '蔚蓝立绘', 'Star Sea portrait', 'portrait', { local: true, installed: true }),
          entry('old-world', '星球地貌', 'Planet terrain', 'world', { compatible: false })
        ]
      }
    };
    api = async (path, method = 'GET', data) => {
      if (!path.startsWith('/workshop')) return originalApi(path, method, data);
      fixture.ops.push({ path, method, data });
      const item = fixture.catalog.items.find(item => path.split('/')[2] === item.id);
      if (path === '/workshop/source') {
        fixture.catalog.source = data.source;
        fixture.catalog.activeSource = data.source;
      } else if (path === '/workshop/refresh') fixture.catalog.offline = false;
      else if (method === 'DELETE') {
        item.installed = false;
        item.updateAvailable = false;
        item.status = 'idle';
        delete item.installedVersion;
      } else if (item && method === 'POST') {
        if (fixture.hold) await fixture.hold;
        if (fixture.fail) {
          fixture.fail = false;
          throw Error('Fixture download interrupted');
        }
        item.installed = true;
        item.installedVersion = data.version;
        item.updateAvailable = false;
        item.status = 'installed';
      }
      return structuredClone(fixture.catalog);
    };
    applyLanguage('zh');
  })()`);

  assert.deepEqual(await evaluate('workshopFixture.ops'), []);
  await click('#sidebar-plugins-btn');
  await wait("$('#settings-dialog').open && !$('#workshop-plugin-management').hidden");
  assert.equal(await evaluate("$('#settings-heading').textContent.trim()"), '插件');
  assert.equal(await evaluate("$('#workshop-browse').textContent"), '去创意工坊寻找插件');
  assert.deepEqual(await evaluate('workshopFixture.ops'), []);
  await click('#workshop-browse');
  await wait("!!$('.workshop-item-title')");
  assert.equal(await evaluate("$('#workshop-type').value"), 'plugin');
  await listed('focus-clock', 'research-index');
  await setValue('#workshop-search', 'research', 'input');
  await click('#settings-done');
  await wait("!$('#settings-dialog').open");
  await click('#sidebar-workshop-btn');
  await wait("$('#settings-dialog').open && $('.workshop-item-title')");
  assert.equal(await evaluate("$('#settings-heading').textContent.trim()"), '创意工坊');
  assert.deepEqual(await evaluate("[$('#workshop-type').value, $('#workshop-origin').value, $('#workshop-search').value]"), ['all', 'all', '']);
  assert.equal(await evaluate("$('#workshop-note').textContent"), '正在使用离线目录。');
  assert.equal(await evaluate("$('#workshop-source-active').textContent"), '当前使用 中国镜像');
  await listed('focus-clock', 'research-index', 'collab-kit', 'sea-portrait', 'old-world');

  for (const theme of ['sea', 'port', 'deep-space', 'light']) {
    await evaluate('StarportTheme.set(' + JSON.stringify(theme) + ')');
    await wait('document.documentElement.dataset.theme === ' + JSON.stringify(theme));
    assert.equal(await evaluate("getComputedStyle($('.workshop-item')).borderTopWidth"), '1px');
    await screenshot(theme + '-workshop');
  }
  await evaluate("StarportTheme.set('sea')");
  await setValue('#workshop-origin', 'community');
  await setValue('#workshop-type', 'workflow');
  await listed('collab-kit');
  await setValue('#workshop-search', 'Research templates', 'input');
  await listed('collab-kit');
  await setValue('#workshop-type', 'portrait');
  await listed();
  assert.equal(await evaluate("$('.workshop-empty').textContent"), '没有匹配的内容。');
  await setValue('#workshop-search', '研究', 'input');
  await setValue('#workshop-type', 'plugin');
  await listed('research-index');
  await setValue('#workshop-source', 'github');
  await wait("workshopFixture.ops.some(op => op.path === '/workshop/source' && op.method === 'PATCH' && op.data.source === 'github') && !$('#workshop-source').disabled");
  await click('#workshop-refresh');
  await wait("$('#workshop-note').hidden");
  assert.ok(await evaluate("workshopFixture.ops.some(op => op.path === '/workshop/refresh' && op.method === 'POST')"));

  await click(details('research-index'));
  assert.equal(await evaluate("$('.workshop-link').href"), 'https://github.com/example/research-index/discussions/7');
  assert.equal(await evaluate("$('.workshop-link').rel"), 'noopener noreferrer');
  await evaluate("applyLanguage('en')");
  await viewport(430, 820, true);
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await evaluate("StarportSettings.open('plugins', true, 'browse'); $('#workshop-item-name').focus()");
  assert.equal(await evaluate(`(() => {
    const dialog = $('#settings-dialog');
    const panel = $('.settings-panels');
    const heading = $('#workshop-item-name');
    return innerWidth === 430 && dialog.getBoundingClientRect().right <= innerWidth &&
      panel.scrollWidth <= panel.clientWidth + 1 && heading.offsetHeight > 24;
  })()`), true);
  await screenshot('narrow-en-details');
  await click(focus('back'));
  await listed('research-index');
  await screenshot('narrow-en-results');

  await click(install('research-index'));
  await wait("$('#agent-desk-dialog').open");
  assert.match(await evaluate("$('#agent-desk-dialog').textContent"), /full permissions of your local account/);
  assert.match(await evaluate("$('#workshop-code-access').textContent"), /view your conversations/);
  assert.equal(await evaluate("$('.workshop-consent code').textContent"), 'a'.repeat(64));
  assert.equal(await evaluate("document.activeElement.getAttribute('aria-describedby')"), 'workshop-code-risk workshop-code-access');
  assert.equal(await evaluate("document.activeElement.textContent"), 'Cancel');
  await click('.workshop-consent summary');
  assert.ok(await evaluate("$('.workshop-consent details').open && $('.workshop-consent').scrollWidth <= $('.workshop-consent').clientWidth + 1"));
  await screenshot('narrow-en-consent');
  const installs = () => evaluate("workshopFixture.ops.filter(op => op.path === '/workshop/research-index/install')");
  assert.deepEqual(await installs(), []);
  await click(cancel);
  assert.deepEqual(await installs(), []);
  await click(install('research-index'));
  await evaluate(`Object.assign(workshopFixture.catalog.items[1], {version:'1.1.0', sha256:'b'.repeat(64)});
    StarportWorkshop.receive({id:'research-index', action:'refresh'})`);
  await wait("!$('#workshop-refresh').disabled");
  await click(submit);
  assert.deepEqual(await installs(), []);
  assert.match(await evaluate("$('#toast').textContent"), /checksum changed/);

  await evaluate("workshopFixture.fail = true");
  await click(install('research-index'));
  await click(submit);
  await wait("$('.workshop-error')?.textContent === 'Fixture download interrupted'");
  assert.equal(await evaluate(`document.querySelector('${install('research-index')}').textContent`), 'Retry');
  await click(install('research-index'));
  await click(submit);
  await wait("$('.workshop-meta')?.textContent.includes('Installed')");
  const payload = { version: '1.1.0', sha256: 'b'.repeat(64), confirmed: true };
  assert.deepEqual((await installs()).map(op => op.data), [payload, payload]);

  await evaluate(`Object.assign(workshopFixture.catalog.items[1], {version:'2.0.0', sha256:'c'.repeat(64), updateAvailable:true});
    StarportWorkshop.receive({id:'research-index', action:'refresh'})`);
  await wait("$('.workshop-meta')?.textContent.includes('Updates available')");
  await click(install('research-index'));
  assert.match(await evaluate("$('#agent-desk-dialog').textContent"), /Confirm update/);
  await evaluate("void (workshopFixture.hold = new Promise(resolve => { workshopFixture.finish = resolve; }))");
  await click(submit);
  await wait("$('.workshop-meta')?.textContent.includes('Downloading')");
  await evaluate('workshopFixture.finish()');
  await wait("$('.workshop-meta')?.textContent.includes('Installed')");
  assert.deepEqual((await installs()).at(-1).data, { version: '2.0.0', sha256: 'c'.repeat(64), confirmed: true });

  await click(details('research-index'));
  await click(focus('remove:research-index'));
  await wait("workshopFixture.ops.some(op => op.method === 'DELETE' && op.path === '/workshop/research-index')");
  await wait(`!!document.querySelector('${install('research-index')}')`);
  await click(focus('back'));
  await setValue('#workshop-search', '', 'input');
  await setValue('#workshop-origin', 'updates');
  await listed('focus-clock');
  await click(details('focus-clock'));
  assert.equal(await evaluate("$('.workshop-link').href"), 'https://github.com/example/focus-clock/discussions/categories/feedback');
  await click(focus('back'));
  await click(install('focus-clock'));
  await wait("workshopFixture.catalog.items[0].installedVersion === '1.0.0'");
  assert.equal(await evaluate("$('#agent-desk-dialog').open"), false);
  assert.equal(await evaluate("workshopFixture.ops.find(op => op.path === '/workshop/focus-clock/install').data.confirmed"), false);
  await setValue('#workshop-origin', 'installed');
  await setValue('#workshop-type', 'portrait');
  await listed('sea-portrait');
  await click(details('sea-portrait'));
  assert.equal(await evaluate("$('.workshop-detail-actions')"), null);

  await click('#workshop-manage');
  assert.equal(await evaluate("$('#workshop-browser').hidden && !$('#workshop-plugin-management').hidden"), true);
  assert.equal(await evaluate("$('#settings-user-plugin-file').accept"), '.mjs');
  assert.equal(await evaluate("$('#settings-heading').textContent.trim()"), 'Plugins');
  assert.equal(await evaluate("$('#workshop-browse').textContent"), 'Browse plugins in Workshop');
  assert.deepEqual(browser.errors, []);
});

test('a signed TeX install appears in a new chat and opens the selected folder without sending a message', {
  skip: !existsSync(edge) || !process.env.STARPORT_WORKSHOP_LOCAL_PACKAGES, timeout: 60000,
}, async t => {
  const localDir = resolve(process.env.STARPORT_WORKSHOP_LOCAL_PACKAGES);
  const initialCatalog = JSON.parse(await readFile(join(localDir, currentCatalog), 'utf8'));
  const { browser, dir } = await setup(t, { managed: true, autoRefresh: false, localDir, initialCatalog,
    fetcher: async () => { throw Error('Offline fixture'); } });
  const { click, wait, evaluate } = browser;
  const folder = join(dir, 'paper');
  await mkdir(folder);
  await writeFile(join(folder, 'article.tex'), '\\documentclass{article}\n\\begin{document}Test.\\end{document}\n');
  await evaluate(`(() => {
    const orig = api;
    api = (path, ...args) => orig(path === '/folders?path='
      ? '/folders?' + new URLSearchParams({ path: ${JSON.stringify(folder)} }) : path, ...args);
    newChat();
    $('#prompt').value = 'unsent text';
    $('#prompt').dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const visible = "!!$('#latex-toggle').getClientRects().length";
  const ready = "!$('#latex-dock').hidden && $('#latex-frame').contentDocument?.body?.innerText.includes('article.tex')";
  assert.equal(await evaluate(visible), false);
  await click('#sidebar-workshop-btn');
  await wait("!!$('[data-workshop-focus=\"install:latex\"]')");
  await click('[data-workshop-focus="install:latex"]');
  await wait("!$('#latex-toggle').hidden && !!globalThis.StarportLatexDock");
  await click('#settings-done');
  await wait(visible);
  assert.equal(await evaluate('state.chat'), null);
  await click('#latex-toggle');
  await wait("$('#folder-dialog').open");
  await click('#folder-dialog .dialog-footer .secondary-button');
  await wait("!$('#folder-dialog').open");
  await evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  assert.equal(await evaluate('state.chat'), null);
  assert.equal(await evaluate("$('#prompt').value"), 'unsent text');
  await click('#latex-toggle');
  await wait("$('#folder-dialog').open && !$('#folder-choose').disabled && $('#folder-selection').title === " + JSON.stringify(folder));
  await click('#folder-choose');
  await wait(ready);
  assert.equal(await evaluate('state.chat.workspace'), folder);
  assert.equal(await evaluate('state.messages.length'), 0);
  assert.equal(await evaluate("$('#prompt').value"), 'unsent text');
  await click('#latex-toggle');
  await wait("$('#latex-dock').hidden");
  await click('#latex-toggle');
  await wait(ready);
  await evaluate('newChat()');
  await wait(visible);
  await click('#sidebar-plugins-btn');
  await wait("!!$('[data-plugin-switch=latex]')");
  await click('[data-plugin-switch=latex]');
  await wait("$('#latex-toggle').hidden && !$('[data-plugin-switch=latex]').disabled");
  await click('[data-plugin-switch=latex]');
  await wait("!$('#latex-toggle').hidden");
  await click('#settings-done');
  await wait(visible);
  assert.deepEqual(browser.errors, []);
});

test('Workshop installs and removes a signed LaTeX package and settings pick up its shortcuts live', {
  skip: !existsSync(edge) || !process.env.STARPORT_WORKSHOP_LOCAL_PACKAGES, timeout: 90000,
}, async t => {
  const localDir = resolve(process.env.STARPORT_WORKSHOP_LOCAL_PACKAGES);
  const initialCatalog = JSON.parse(await readFile(join(localDir, currentCatalog), 'utf8'));
  const { browser, hub } = await setup(t, { managed: true, autoRefresh: false, localDir, initialCatalog,
    fetcher: async () => { throw Error('Network disabled for this test'); } });
  const { evaluate, click, wait } = browser;
  await wait('!!globalThis.StarportAgentsRoom && !!globalThis.StarportWorldPlayerSkins');
  const warnings = [];
  browser.listeners.addEventListener('Runtime.consoleAPICalled', ({ detail }) => {
    if (detail.type === 'warning') warnings.push(detail.args.map(arg => arg.description || arg.value).join(' '));
  });
  assert.equal(await evaluate('typeof globalThis.StarportLatexKeybinds'), 'undefined');
  assert.equal(hub.workshop.get('latex').installed, false);
  assert.deepEqual(browser.errors, []);

  await evaluate(`(() => {
    const art = StarportAgentsRoom.refreshWorkshopArt;
    globalThis.workshopEvents = [];
    StarportAgentsRoom.refreshWorkshopArt = packet => {
      workshopEvents.push(packet);
      return art(packet);
    };
  })()`);
  await click('#sidebar-workshop-btn');
  await wait("!!$('[data-workshop-focus=\"install:latex\"]')");
  await click('[data-workshop-focus="details:latex"]');
  await click('[data-workshop-focus="install:latex"]');
  await wait("workshopEvents.some(packet => packet.id === 'latex' && packet.action === 'install') || !!$('.workshop-error')");
  assert.equal(await evaluate("$('.workshop-error')?.textContent"), undefined);
  assert.equal(hub.workshop.get('latex').installed, true);
  await click('#workshop-manage');
  await t.test('first install loads the key bindings and supports recording and reset', async () => {
    try { await wait("!!$('.settings-latex-record')"); }
    catch (error) {
      const details = await evaluate(`(async () => ({
        manifest: await api('/plugins'),
        assetStatus: (await fetch('/latex-keybinds.js', { cache: 'no-store' })).status,
        keys: typeof StarportLatexKeybinds, dock: typeof StarportLatexDock,
        catalog: (await api('/plugins/catalog')).plugins.find(plugin => plugin.id === 'latex')
      }))()`);
      assert.fail(JSON.stringify({ details, warnings, errors: browser.errors, message: error.message }));
    }
    await click('.settings-latex-record');
    await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key:'F8', code:'F8', bubbles:true, cancelable:true }))");
    assert.equal(await evaluate("$('.settings-latex-record kbd').textContent"), 'F8');
    assert.equal(await evaluate("JSON.parse(localStorage.getItem(StarportLatexKeybinds.KEYBIND_STORAGE_KEY)).overrides.toPdf.code"), 'F8');
    await click('.settings-latex-reset');
    assert.equal(await evaluate("$('.settings-latex-record kbd').textContent"), 'Ctrl+D');
  });

  await click('[data-plugin-remove="latex"]');
  await wait("$('#agent-desk-dialog').open");
  await click('#agent-desk-dialog .dialog-footer [type=button]');
  assert.equal(hub.workshop.get('latex').installed, true);
  await click('[data-plugin-remove="latex"]');
  await wait("$('#agent-desk-dialog').open");
  await click('#agent-desk-dialog .dialog-footer [type=submit]');
  await wait("!$('#agent-desk-dialog').open && !$('[data-plugin-switch=latex]')");
  assert.equal(hub.workshop.get('latex').installed, false);
  await click('#workshop-browse');
  await wait("!!$('[data-workshop-focus=\"install:latex\"]')");
  assert.equal(await evaluate("$('#workshop-type').value"), 'plugin');
  await click('[data-workshop-focus="install:latex"]');
  await wait("!$('[data-workshop-focus=\"install:latex\"]')");
  assert.equal(hub.workshop.get('latex').installed, true);
  await evaluate("workshopEvents.length = 0");
  await wait("!!$('[data-workshop-focus=\"details:latex\"]')");
  await click('[data-workshop-focus="details:latex"]');
  await click('[data-workshop-focus="remove:latex"]');
  await wait("workshopEvents.some(packet => packet.id === 'latex' && packet.action === 'remove')");
  assert.equal(hub.workshop.get('latex').installed, false);
  await click('#workshop-manage');
  await wait("!$('.settings-latex-record') && !$('[data-plugin-switch=latex]')");
  assert.deepEqual(browser.errors, []);
});

test('late LaTeX key bindings update open settings, and Workshop player packets and reconnects refresh skins', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const { browser } = await setup(t);
  const { evaluate, wait } = browser;
  await evaluate("StarportSettings.open('plugins')");
  await wait("!!$('.settings-latex-record')");
  assert.deepEqual(await evaluate(`(async () => {
    const keys = StarportLatexKeybinds;
    delete globalThis.StarportLatexKeybinds;
    document.dispatchEvent(new Event('starport-latex-keys-ready'));
    const detached = !$('.settings-latex-record');
    globalThis.StarportLatexKeybinds = keys;
    document.dispatchEvent(new Event('starport-latex-keys-ready'));
    const restored = Boolean($('.settings-latex-record'));
    const channel = new BroadcastChannel('starport-latex');
    try {
      localStorage.setItem(keys.KEYBIND_STORAGE_KEY, keys.serializeKeybinds(keys.captureShortcut({ code: 'F8' }).binding));
      channel.postMessage({ type: 'keybinds' });
      return [detached, restored];
    } finally { channel.close(); }
  })()`), [true, true]);
  await wait("$('.settings-latex-record kbd').textContent === 'F8'");
  await wait('!!globalThis.StarportAgentsRoom && !!globalThis.StarportWorldPlayerSkins');

  assert.deepEqual(await evaluate(`(async () => {
    const originalReload = StarportWorldPlayerSkins.reloadWorkshopPlayerSkins;
    const originalArt = StarportAgentsRoom.refreshWorkshopArt;
    const originalReceive = StarportWorkshop.receive;
    const packets = [], rooms = [];
    let reloads = 0;
    StarportWorldPlayerSkins.reloadWorkshopPlayerSkins = () => { reloads++; };
    StarportAgentsRoom.refreshWorkshopArt = packet => { rooms.push(packet.id); };
    StarportWorkshop.receive = packet => { packets.push(packet.id); };
    const streams = [];
    const live = StarportLive.create({ state: {}, viewRevision: () => 0, onSync: async () => {},
      createEvents: () => {
        const stream = new EventTarget();
        stream.close = () => {};
        streams.push(stream);
        return stream;
      }
    });
    try {
      await streams[0].onopen();
      const first = reloads;
      streams[0].dispatchEvent(new MessageEvent('workshop', {
        data: JSON.stringify({ id: 'player-fixture', action: 'update', item: { type: 'player' } })
      }));
      const player = reloads;
      streams[0].dispatchEvent(new MessageEvent('workshop', {
        data: JSON.stringify({ id: 'latex', action: 'update', item: { type: 'plugin' } })
      }));
      const plugin = reloads;
      live.reconnect();
      await streams[1].onopen();
      return { counts: [first, player - first, plugin - player, reloads - plugin], packets, rooms };
    } finally {
      live.close();
      StarportWorldPlayerSkins.reloadWorkshopPlayerSkins = originalReload;
      StarportAgentsRoom.refreshWorkshopArt = originalArt;
      StarportWorkshop.receive = originalReceive;
    }
  })()`), { counts: [1, 1, 0, 1], packets: ['player-fixture', 'latex'], rooms: ['player-fixture', 'latex'] });
  assert.deepEqual(browser.errors, []);
});
