import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import sharp from 'sharp';
import { packDirectory } from '../scripts/theme/pack-dir.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { engine } from '../src/themes/engine.mjs';
import { importThemePack } from '../src/themes/pack.mjs';
import { sanitizeSvg } from '../src/themes/svg.mjs';
import { edge, startEdge } from './edge-session.mjs';

const fixture = fileURLToPath(new URL('./fixtures/theme-v2/', import.meta.url));
const registry = {
  list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true }),
  models: async () => ({ models: [{ id: 'fixture-model', label: 'Codex', displayName: 'Codex', name: 'Codex', inputModalities: ['text'] }] }),
  record() {},
};

test('Edge imports a v2 theme from settings and renders both scenes, mascot and static fallbacks', {
  skip: !existsSync(edge), timeout: 60000,
}, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-theme-v2-ui-'));
  const output = process.env.STARPORT_THEME_V2_SCREENSHOTS && resolve(process.env.STARPORT_THEME_V2_SCREENSHOTS);
  const shots = process.env.STARPORT_THEME_V2_SCREENSHOT_NAMES?.split(',');
  const selected = process.env.STARPORT_THEME_V2_ZIP;
  const zipPath = selected ? resolve(selected) : join(sandbox, 'sample.zip');
  const finish = Promise.withResolvers();
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'), registry,
    seedBuiltinWorkbenchCompanions: true,
    implementations: { codex: async ({ emit, goalObjective, signal }) => {
      emit({ type: 'delta', text: '正在观察潮汐和水母。' });
      if (goalObjective === '停止测试') {
        await new Promise((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      await finish.promise;
      emit({ type: 'final-answer', text: '浮光沿着水面移动，鱼群掠过礁石。' });
    } },
  });
  let browser;
  t.after(async () => {
    finish.resolve();
    await browser?.close();
    await hub.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  });
  if (!selected) await writeFile(zipPath, await packDirectory(fixture));
  const { theme } = await importThemePack(await readFile(zipPath));
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const api = async (path, data) => {
    const response = await fetch(origin + '/api/' + path, {
      method: 'POST', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    const result = await response.json();
    assert(response.ok, JSON.stringify(result));
    return result;
  };
  hub.store.setSetting('workbench.firstLanguage', false);
  hub.store.setSetting('workbench.firstTheme', false);
  browser = await startEdge(join(sandbox, 'profile'));
  const { call, evaluate, wait } = browser;
  const shot = async name => {
    if (!output || (shots && !shots.includes(name))) return;
    await mkdir(output, { recursive: true });
    await browser.screenshot(join(output, name + '.png'));
  };
  const preference = value => call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value }],
  });
  const q = JSON.stringify;
  const node = selector => 'document.querySelector(' + q(selector) + ')';
  const layer = id => node('#theme-wallpaper-layer [data-layer-id="' + id + '"]');
  const loaded = id => '(' + layer(id) + '?.naturalWidth || ' + layer(id) + '?.videoWidth || 0) > 0';
  const img = node('#theme-mascot');
  const conversation = node('#conversation');
  const clearance = 'parseFloat(' + conversation + '.style.getPropertyValue("--theme-mascot-clearance"))';
  const assistantPad = 'parseFloat(getComputedStyle(' + node('#messages > .message.assistant') + ').paddingLeft)';
  const src = id => q('/api/themes/media/' + id);
  await browser.viewport(1440, 900);
  await preference('no-preference');
  await call('Page.navigate', { url: origin });
  await wait('document.readyState === "complete" && typeof StarportSettings?.open === "function"');
  await evaluate('applyLanguage("zh"); StarportSettings.open("general")');
  await wait('!!document.querySelector(".my-theme-create")');
  await call('Page.setInterceptFileChooserDialog', { enabled: true });
  const chooser = once(browser.listeners, 'Page.fileChooserOpened', { signal: AbortSignal.timeout(10000) });
  await browser.click('.my-theme-create');
  const launchChooser = await call('Runtime.evaluate', { userGesture: true,
    expression: 'document.querySelector(".theme-menu [data-value=import]").click()',
  });
  assert.equal(launchChooser.exceptionDetails, undefined);
  const [{ detail: picked }] = await chooser;
  assert(picked.backendNodeId);
  await call('DOM.setFileInputFiles', { backendNodeId: picked.backendNodeId, files: [zipPath] });
  await wait('!!document.querySelector(".my-theme [data-custom-theme-control$=\\"-activate\\"]")');
  await browser.click('.my-theme [data-custom-theme-control$="-activate"]');
  await wait('StarportTheme.config?.name === ' + q(theme.name));
  await evaluate('document.querySelector("#settings-dialog").close()');
  const chatLayer = theme.scene.chat.layers[0];
  for (const item of theme.scene.home.layers) await wait(loaded(item.id));
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#theme-wallpaper-layer")).opacity'), '1');
  await wait('!!document.querySelector(".welcome-companion-card")');
  assert.deepEqual(await evaluate('(() => { const {x,y,width,height}=document.querySelector("#theme-wallpaper-layer").getBoundingClientRect(); return [x,y,width,height]; })()'),
    [0, 0, 1440, 900]);
  for (const selector of ['.sidebar', '.features', '.topbar', '.welcome-companion-card']) {
    assert.match(await evaluate('getComputedStyle(' + node(selector) + ').backgroundColor'), /^rgba\(/);
    assert.notEqual(await evaluate('getComputedStyle(' + node(selector) + ').backdropFilter'), 'none');
  }
  await shot('01-home');

  const storedPreference = await evaluate('localStorage.getItem("starport-chat-wallpaper")');
  await evaluate('StarportSettings.open("general")');
  await wait('document.querySelector(".my-theme .theme-swatch img")?.naturalWidth > 0');
  assert.ok(await evaluate('Math.max(...[...document.querySelectorAll(".my-theme .theme-swatch img")].map(i => i.naturalWidth)) <= 480'),
    'cards load small previews');
  await shot('01-settings');
  await browser.click('.my-theme [data-custom-theme-control$="-more"]');
  await browser.click('.theme-menu [data-value=edit]');
  assert.equal(await evaluate('document.querySelector("#theme-studio .theme-wallpaper-choice").hidden'), true);
  await browser.click('#theme-studio .theme-studio-footer .primary-button');
  await wait('document.querySelector("#theme-studio").hidden');
  assert.equal(await evaluate('StarportTheme.chatWallpaper'), false);
  assert.equal(await evaluate('localStorage.getItem("starport-chat-wallpaper")'), storedPreference);

  const chat = hub.store.newChat({ title: '潮汐观测', workspace: sandbox, provider: 'codex', options: { codex: { model: 'fixture-model' } } });
  hub.store.message(chat.id, 'user', 'codex', '傍晚去浅水区观察，先记下水面和鱼群有什么变化。', 'complete', {});
  hub.store.message(chat.id, 'assistant', 'codex',
    '风停以后，水面先平静下来。近岸还有细小的波纹，鱼群沿着礁石外缘折返，远处的水母几乎停在同一深度。\n\n记录时把时间、相对深度和能见度分开，晚些时候可以对照不同观测点的数据。', 'complete', {});
  hub.store.message(chat.id, 'user', 'codex', '能给我一个简单的记录格式吗？', 'complete', {});
  hub.store.message(chat.id, 'assistant', 'codex',
    ['每个时间点记一条。', '', '~~~json', '{"time": "17:40", "depth_m": 2, "visibility_m": 6}', '~~~'].join('\n'), 'complete', {});
  await evaluate('refresh().then(() => openChat(' + q(chat.id) + '))');
  await wait(node('#welcome') + '.hidden && !!' + layer(chatLayer.id));
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#theme-wallpaper-layer")).display'), 'none');
  await wait('!!' + node('#messages > .message.assistant'));
  const unpadded = await evaluate(assistantPad);
  await evaluate('StarportTheme.setChatWallpaper(true)');
  for (const item of theme.scene.chat.layers) {
    await wait(loaded(item.id));
    if (item.poster) await wait(layer(item.id) + '?.tagName === "VIDEO" && !' + layer(item.id) + '.paused');
  }
  await wait('!' + img + '.hidden');
  assert.equal(await evaluate(img + '.getAttribute("src")'), '/api/themes/media/' + theme.mascot.states.idle);
  await wait('!!document.querySelector("#messages pre code")');
  assert(await evaluate(assistantPad) > unpadded);
  assert(await evaluate(clearance + ' >= ' + img + '.getBoundingClientRect().height'));
  await shot('02-chat');
  const y = await evaluate(img + '.getBoundingClientRect().bottom');
  const attachment = await api('attachments', { name: '潮汐.png', mime: 'image/png',
    data: (await readFile(join(fixture, 'still.png'))).toString('base64') });
  await evaluate('StarportComposer.attach(' + q(attachment) + ')');
  await wait(img + '.getBoundingClientRect().bottom < ' + (y - 8), 'The attachment raises the mascot');
  const offset = img + '.getBoundingClientRect().bottom - ' + node('#composer') + '.getBoundingClientRect().top';
  const overlapLimit = await evaluate('Math.max(0, Math.min(12, parseFloat(getComputedStyle(' + node('#composer') + ').paddingTop) - 2))');
  assert(Math.abs(await evaluate(offset) - Math.min(overlapLimit, theme.mascot.y)) < 1);
  await api('chats/' + chat.id + '/messages', { text: '请记录水族馆的潮汐。' });
  await wait(img + '.dataset.mascotState === "working" && ' + img + '.getAttribute("src") === ' + src(theme.mascot.states.working) +
    ' && !' + img + '.hidden');
  await evaluate(conversation + '.scrollTo({ top: ' + conversation + '.scrollHeight, behavior: "instant" })');
  assert(await evaluate(node('#messages > .message:last-child') + '.getBoundingClientRect().bottom <= ' + img + '.getBoundingClientRect().top'));
  await shot('03-mascot-working');

  await preference('reduce');
  for (const item of theme.scene.chat.layers) {
    await wait(layer(item.id) + '.getAttribute("src") === ' + src(item.still || item.poster || item.asset));
  }
  await wait(img + '.getAttribute("src") === ' + src(theme.mascot.still));
  await wait(img + '.naturalWidth > 0 && !' + img + '.hidden');
  await shot('05-reduced-motion');
  await preference('no-preference');
  await wait(img + '.getAttribute("src") === ' + src(theme.mascot.states.working));
  const other = hub.store.newChat({ title: '另一个观察点', workspace: sandbox, provider: 'codex' });
  await evaluate('openChat(' + q(other.id) + ')');
  await wait(img + '.dataset.mascotState === "idle"');
  await evaluate('openChat(' + q(chat.id) + ')');
  await wait(img + '.dataset.mascotState === "working"');
  finish.resolve();
  await wait(img + '.dataset.mascotState === "done" && !' + img + '.hidden');
  await shot('04-mascot-done');
  await browser.viewport(1000, 900);
  await wait('innerWidth === 1000 && !' + img + '.hidden');
  await shot('06-narrow');
  await browser.viewport(1440, 900);
  await api('chats/' + chat.id + '/messages', { text: '停止测试' });
  await wait(img + '.dataset.mascotState === "working"');
  await api('chats/' + chat.id + '/stop', {});
  await wait(img + '.dataset.mascotState === "idle" && state.messages.some(row => row.status === "interrupted")');

  for (const [y, expected] of [[0, 0], [40, overlapLimit], [-20, -20]]) {
    await evaluate('StarportTheme.preview({...StarportTheme.config, mascot:{...StarportTheme.config.mascot, y:' + y + '}})');
    await wait('Math.abs(' + offset + ' - ' + '(' + expected + ')) < 1');
  }
  await evaluate('StarportTheme.preview({...StarportTheme.config, mascot:{...StarportTheme.config.mascot, y:40}}); ' +
    node('#composer') + '.style.paddingTop = "7px"');
  await wait('Math.abs(' + offset + ' - 5) < 1');
  await evaluate(node('#composer') + '.style.removeProperty("padding-top")');
  await evaluate('StarportTheme.cancel()');

  const svg = sanitizeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">' +
    '<title>微光</title><style>g > circle { opacity: 0.8; }</style><g class="reef">' +
    '<circle r="2"><animate attributeName="r" to="3" dur="1s"/></circle></g></svg>')).toString();
  const parsed = await evaluate('(() => {const xml = new DOMParser().parseFromString(' + q(svg) + ', "image/svg+xml");' +
    'return [...xml.querySelectorAll("*")].map(element => [element.localName, element.namespaceURI, element.getAttributeNames()]);})()');
  const ns = 'http://www.w3.org/2000/svg';
  assert.deepEqual(parsed, [
    ['svg', ns, ['xmlns', 'viewBox']], ['title', ns, []], ['style', ns, []],
    ['g', ns, ['class']], ['circle', ns, ['r']], ['animate', ns, ['attributeName', 'to', 'dur']],
  ]);

  const translucent = { opacity: .35, blur: 0 };
  for (const [backdrop, surfaces, colors] of [
    [255, undefined], [255, { card: translucent }],
    [0, { rail: translucent, card: translucent, composer: translucent },
      { ...theme.colors, canvas: '#080808', card: '#ffffff', rail: '#ffffff', text: '#ffffff' }],
  ]) {
    const image = await sharp({ create: { width: 20, height: 20, channels: 3,
      background: backdrop === 255 ? '#ffffff' : '#000000' } }).png().toBuffer();
    const { id } = await hub.themes.upload(image, 'image');
    const draft = { ...engine.withoutBackdrops(theme), base: colors ? 'dark' : theme.base, colors: colors || theme.colors, surfaces,
      scene: { chat: { layers: [{ ...chatLayer, asset: id, opacity: 1, blend: 'normal' }] } } };
    assert(await evaluate('StarportTheme.preview(' + q(draft) + ')'));
    await wait(loaded(chatLayer.id) + ' && ' + layer(chatLayer.id) + '.getAttribute("src") === ' + src(id));
    const ratios = await evaluate(`(() => {
      const channels = color => color.match(/[\\d.]+/g).map(Number);
      const hex = values => '#' + values.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
      const ratios = {};
      for (const [surface, ink] of [['.sidebar'], ['.features'], ['.topbar'],
        ['#messages > .message.assistant:last-of-type', '#messages > .message.assistant:last-of-type .message-body'],
        ['#composer', '#prompt']]) {
        const [r, g, b, opacity = 1] = channels(getComputedStyle(document.querySelector(surface)).backgroundColor);
        const color = getComputedStyle(document.querySelector(ink || surface)).color;
        const foreground = channels(color).slice(0, 3).map(v => color.startsWith('color(srgb ') ? v * 255 : v);
        const background = [r, g, b].map(v => v * opacity + ${backdrop} * (1 - opacity));
        ratios[ink || surface] = StarportThemeEngine.contrast(hex(background), hex(foreground));
      }
      return ratios;
    })()`);
    assert(Object.values(ratios).every(ratio => ratio >= 4.5), JSON.stringify(ratios));
  }
  await evaluate('StarportTheme.cancel()');
  await browser.viewport(700, 820);
  await wait(img + '.hidden');
  assert.equal(await evaluate(clearance), 0);
  await evaluate('StarportTheme.set("sea")');
  await wait('document.querySelector("#theme-wallpaper-layer").parentElement.id === "main" && ' +
    '!document.querySelector(".app-shell").hasAttribute("data-theme-scene-view")');
});

test('Edge renders six theme proposal states and keeps preview and revision scoped to the current chat', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-theme-card-'));
  const output = process.env.STARPORT_THEME_CARD_SHOTS;
  const outputShot = process.env.STARPORT_THEME_CARD_SHOT;
  const art = process.env.STARPORT_THEME_CARD_ART;
  const image = async (view, color) => {
    const width = view === 'home' ? 768 : 640;
    return art ? sharp(await readFile(join(art, 'deepsea-' + view + '.webp'))).resize({ width }).webp().toBuffer() :
      sharp({ create: { width, height: 432, channels: 3, background: color } }).webp().toBuffer();
  };
  const [home, chatArt] = await Promise.all([image('home', '#225c73'), image('chat', '#123551')]);
  const layer = (view, x) => ({ id: view, asset: view + '.webp', fit: 'cover', x, y: 50, opacity: 1, blur: 0 });
  const tasks = new Map();
  const first = '深海微光水族馆';
  const fence = '\x60\x60\x60';
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'), registry, muteAlerts: true,
    seedBuiltinWorkbenchCompanions: true,
    implementations: { codex: async ({ emit, goalObjective, roomDirs }) => {
      const name = goalObjective.replace(/^\/theme\s+/, '');
      const task = tasks.get(name);
      assert.ok(task, goalObjective);
      await task.gate.promise;
      const sample = engine.sample();
      const theme = { ...sample, schemaVersion: 2, name, wallpaper: { kind: 'none' },
        surfaces: { rail: { opacity: .87, blur: 12 }, card: { opacity: .74, blur: 12 }, composer: { opacity: .84, blur: 12 } },
        scene: { home: { layers: [layer('home', 62)] }, chat: { layers: [layer('chat', 48)] } } };
      if (task.light) {
        theme.base = 'light';
        theme.colors = engine.sample(2).colors;
      }
      if (task.hybrid) {
        theme.wallpaper = sample.wallpaper;
        theme.scene = { home: { layers: [{ ...layer('home', 62), asset: 'scene.svg' }] } };
        await writeFile(join(roomDirs[0], 'scene.svg'), await readFile(join(fixture, 'scene.svg')));
      }
      if (task.pure) delete theme.scene;
      if (task.revisionStyle) {
        theme.surfaces.rail.blur = 16;
        theme.surfaces.card.blur = 16;
      }
      assert.ok(roomDirs.length, 'The theme run has a media inbox');
      if (!task.fail) await writeFile(join(roomDirs[0], 'home.webp'), task.alternate ? chatArt : home);
      await writeFile(join(roomDirs[0], 'chat.webp'), chatArt);
      emit({ type: 'final-answer', text: '把光线留在画面边缘。\n' + fence + 'starport-theme\n' + JSON.stringify(theme) + '\n' + fence });
    } },
  });
  let browser;
  const ingest = hub.themes.proposals.ingest.bind(hub.themes.proposals);
  hub.themes.proposals.ingest = async (candidate, options) => {
    await tasks.get(candidate.proposal.theme.name)?.intake.promise;
    return ingest(candidate, options);
  };
  t.after(async () => {
    for (const task of tasks.values()) { task.gate.resolve(); task.intake.resolve(); }
    await browser?.close();
    await hub.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  hub.store.setSetting('workbench.firstLanguage', false);
  hub.store.setSetting('workbench.firstTheme', false);
  const chat = hub.store.newChat({ title: '主题创作', workspace: sandbox, provider: 'codex',
    options: { codex: { model: 'fixture-model', permissionMode: 'ask', sandbox: 'workspace-write' } } });
  const other = hub.store.newChat({ title: '另一个对话', workspace: sandbox, provider: 'codex' });
  browser = await startEdge(join(sandbox, 'profile'));
  const { evaluate, wait, click } = browser;
  const q = JSON.stringify;
  const element = selector => 'document.querySelector(' + q(selector) + ')';
  const marked = run => '[data-theme-proposal="' + run.assistant.id + '"]';
  const phase = (run, value) => wait(element(marked(run)) + '?.dataset.phase === ' + q(value));
  const reveal = run => evaluate(element(marked(run)) + '.scrollIntoView({block:"end"})');
  const shot = async (name, run) => {
    if (!output || (outputShot && outputShot !== name)) return;
    await reveal(run);
    await wait('$("#toast").hidden');
    await mkdir(output, { recursive: true });
    await browser.screenshot(join(output, name + '.png'));
  };
  const setDraft = text => evaluate('$("#prompt").value = ' + q(text) + '; $("#prompt").dispatchEvent(new Event("input", {bubbles:true}))');
  const begin = async (name, options) => {
    const task = { gate: Promise.withResolvers(), intake: Promise.withResolvers(), ...options };
    tasks.set(name, task);
    const run = await hub.runner.start(chat.id, '/theme ' + name, [], { themeCommand: true });
    return Object.assign(run, task);
  };
  const complete = async run => {
    run.gate.resolve();
    run.intake.resolve();
    await run.done;
    return hub.store.messageById(chat.id, run.assistant.id).details.themeProposal;
  };
  const openChat = id => evaluate('openChat(' + q(id) + ')');
  const style = (selector, properties) => evaluate(
    '((s) => ' + q(properties) + '.map(p => s.getPropertyValue(p)))(getComputedStyle(' + element(selector) + '))');
  const secondary = async selector => {
    const [width, border, background] = await style(selector, ['border-top-width', 'border-top-color', 'background-color']);
    assert.equal(width, '1px');
    assert.notEqual(border, 'rgba(0, 0, 0, 0)');
    assert.notEqual(background, 'rgba(0, 0, 0, 0)');
  };
  await browser.viewport(1440, 900);
  await browser.call('Page.navigate', { url: origin });
  await wait('document.readyState === "complete" && typeof openChat === "function" && typeof StarportTheme?.set === "function"');
  await evaluate('applyLanguage("zh"); StarportTheme.set("sea"); StarportTheme.setChatWallpaper(false)');
  await openChat(chat.id);
  await wait('state.chat?.id === ' + q(chat.id) + ' && document.visibilityState === "visible"');
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

  const initial = await begin(first);
  const card = marked(initial);
  await phase(initial, 'generating');
  assert.equal(await evaluate(element(card + ' button')), null);
  assert.equal(await evaluate('getComputedStyle(' + element(card + ' .theme-proposal-wait .theme-proposal-state-icon') + ').animationName'), 'none');
  const waitStage = element(card + ' .theme-proposal-wait');
  const statusDot = element(card + ' .theme-proposal-generating-title');
  assert.deepEqual(await evaluate('[getComputedStyle(' + waitStage + ').animationName, getComputedStyle(' +
    statusDot + ', "::before").animationName, getComputedStyle(' + statusDot + ', "::before").width]'),
    ['none', 'none', '7px']);
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  assert.deepEqual(await evaluate('[getComputedStyle(' + waitStage + ').animationName, getComputedStyle(' +
    statusDot + ', "::before").animationName]'), ['theme-proposal-sweep', 'theme-proposal-pulse']);
  await shot('generating', initial);
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  initial.gate.resolve();
  await phase(initial, 'ingesting');
  await shot('ingesting', initial);
  const a = await complete(initial);
  assert.ok(a, hub.store.messageById(chat.id, initial.assistant.id).content);
  assert.notEqual(a.thumbnails.home, a.thumbnails.chat);
  await phase(initial, 'previewing');
  const stableView = view => ({
    paths: [view + '.' + view + '.asset'], bytesChanged: false, methodChanged: false,
    sameOriginal: true, partnerMethod: null
  });
  const backdrop = { views: { home: stableView('home'), chat: stableView('chat') }, presentInBoth: true,
    bytesChanged: false, methodChanged: false };
  const changedChat = changes => ({
    ...backdrop, ...changes, views: { ...backdrop.views, chat: { ...backdrop.views.chat, ...changes } }
  });
  const cardDiff = async ({ fields = [], media = [], background = backdrop, enhancementUnchanged = false, mascot = false } = {}) => {
    const message = hub.store.messageById(chat.id, initial.assistant.id);
    const proposal = structuredClone(message.details.themeProposal);
    if (mascot) proposal.theme.mascot = { anchor: 'composer', align: 'left', x: 0, y: 0,
      size: { width: 90, maxRatio: .2 }, states: { idle: a.assets[0].id, working: a.assets[0].id } };
    proposal.diff = { fields, media, background, enhancementUnchanged };
    const source = q({ ...message, details: { ...message.details, themeProposal: proposal } });
    return evaluate('(() => { const line = StarportThemeStudio.card(' + source + ', ' + q(chat.id) +
      ').querySelector(".theme-proposal-diff"); return [line.textContent, line.getAttribute("data-tone")]; })()');
  };
  const assertDiff = async (changes, expected, tone = null) => assert.deepEqual(await cardDiff(changes), [expected, tone]);
  assert.equal(await evaluate(element(card + ' .theme-proposal-diff')), null);
  await assertDiff({}, '和上一版相同');
  await assertDiff({ background: changedChat({ bytesChanged: true, sameOriginal: false }) }, '本次改动：对话壁纸 · 其余未变');
  const redraw = changedChat({ bytesChanged: true, methodChanged: true, partnerMethod: 'partner-redraw' });
  await assertDiff({ background: redraw }, '本次改动：壁纸改用重绘增强 · 其余未变');
  const recordsOnly = changedChat({ methodChanged: true, partnerMethod: 'partner-sr' });
  await assertDiff({ background: recordsOnly }, '处理记录已更新，画面相同');
  await assertDiff({ background: recordsOnly, fields: ['colors.accent', 'mascot.x'] },
    '本次改动：挂件位置、配色 · 壁纸未变');
  await assertDiff({ background: recordsOnly, enhancementUnchanged: true },
    '这次没能让画面更清楚，壁纸和上一版相同', 'notice');
  await assertDiff({ background: recordsOnly, fields: ['colors.accent'], enhancementUnchanged: true },
    '这次没能让画面更清楚（壁纸未变，仅改动了配色）', 'notice');
  await assertDiff({ background: changedChat({ bytesChanged: true, methodChanged: true, partnerMethod: 'partner-sr' }) },
    '本次改动：壁纸改用超清修复 · 其余未变');
  const visibility = (kind, visible, builtIn = false) => ({ visibilityChanged: true, visibilityKind: kind, visible, builtIn });
  const removed = visibility('removed', false), added = visibility('added', true);
  const bothViews = (home, chat = home) => ({ ...backdrop, views: {
    home: { ...backdrop.views.home, ...home }, chat: { ...backdrop.views.chat, ...chat }
  } });
  await assertDiff({ fields: ['scene.chat.order'], background: changedChat(removed) },
    '对话壁纸已移除 · 其余未变');
  await assertDiff({ fields: ['colors.accent'], background: changedChat(removed) },
    '本次改动：移除对话壁纸、配色');
  await assertDiff({ fields: ['mascot.x'], background: changedChat(added) },
    '本次改动：新增对话壁纸、挂件位置');
  await assertDiff({ background: bothViews(removed) }, '壁纸已移除 · 其余未变');
  await assertDiff({ background: bothViews(added) }, '已新增壁纸 · 其余未变');
  await assertDiff({ background: bothViews(visibility('added', true, true), added) }, '已新增壁纸 · 其余未变');
  await assertDiff({ background: bothViews(removed, added) }, '本次改动：移除首页壁纸、新增对话壁纸 · 其余未变');
  await assertDiff({ background: bothViews({ bytesChanged: true, sameOriginal: false }, removed) },
    '本次改动：首页壁纸、移除对话壁纸');
  await assertDiff({ fields: ['scene.chat.layers.chat.opacity'], background: changedChat(visibility('hidden', false)) },
    '对话壁纸已隐藏 · 其余未变');
  await assertDiff({ background: bothViews(visibility('shown', true)) }, '壁纸已恢复显示 · 其余未变');
  await assertDiff({ background: bothViews(visibility('added', true, true)) }, '已开启内置动效背景 · 其余未变');
  await assertDiff({ fields: ['colors.text'], background: bothViews(visibility('removed', false, true)) },
    '本次改动：关闭内置动效背景、配色');
  await assertDiff({ background: changedChat(visibility('hidden', false)), enhancementUnchanged: true },
    '这次没能让画面更清楚（仅改动了隐藏对话壁纸）', 'notice');
  await assertDiff({ fields: ['scene.chat.layers.chat.blur', 'name'] }, '本次改动：壁纸柔化、名称');
  await assertDiff({ fields: ['colors.accent'], background: redraw }, '本次改动：壁纸清晰度、配色');
  await assertDiff({ fields: ['scene.home.layers.home.x', 'scene.chat.layers.chat.blur'] }, '本次改动：壁纸构图、壁纸柔化');
  await assertDiff({ fields: ['mascot.x', 'scene.chat.layers.fish-swarm.opacity'] }, '本次改动：鱼群动效、挂件位置 · 壁纸未变');
  await assertDiff({ fields: ['description', 'radius', 'colors.accent', 'mascot.size.width', 'mascot.x',
    'scene.chat.layers.custom-v2.opacity', 'base'] }, '本次改动：前景动效、挂件、明暗与配色等 5 项 · 壁纸未变');
  await assertDiff({ fields: ['scene.home.order', 'scene.home.layers.bubble-cloud.id', 'scene.chat.layers.jelly.opacity'],
    media: [{ path: 'home.bubble-cloud.asset', change: 'added' }] }, '本次改动：新增首页图层、水母动效 · 壁纸未变');
  await assertDiff({ fields: ['mascot.anchor', 'mascot.align', 'mascot.size.width'], mascot: true },
    '本次改动：新增挂件 · 壁纸未变');
  await assertDiff({ fields: ['mascot.anchor', 'mascot.align', 'mascot.size.width'] }, '本次改动：移除挂件 · 壁纸未变');
  await assertDiff({ fields: ['surfaces.card.blur'], background: { ...backdrop, presentInBoth: false } },
    '本次改动：面板模糊度');
  await assertDiff({ fields: ['surfaces.card.blur', 'surfaces.rail.blur'] }, '本次改动：面板模糊度 · 壁纸未变');
  await assertDiff({ fields: ['surfaces.card.blur', 'surfaces.rail.opacity'] }, '本次改动：面板透明度 · 壁纸未变');
  await assertDiff({ enhancementUnchanged: true }, '这次没能让画面更清楚，壁纸和上一版相同', 'notice');
  await assertDiff({ fields: ['colors.text'], enhancementUnchanged: true },
    '这次没能让画面更清楚（壁纸未变，仅改动了配色）', 'notice');
  assert.equal(await evaluate('document.documentElement.dataset.chatWallpaper'), 'off');
  assert.equal(await evaluate(element(card + ' .theme-proposal-live-pill') + '.hidden'), false);
  await reveal(initial);
  const thumb = element(card + ' img');
  await wait(thumb + '?.naturalWidth > 0');
  assert.match(await evaluate(thumb + '.getAttribute("src")'), new RegExp(a.thumbnails.home + '$'));
  assert.equal(await evaluate(thumb + '.naturalWidth'), 480);
  const preview = card + ' [data-preview-toggle]';
  await secondary(preview);
  const pressed = await style(preview, ['border-top-color', 'background-color', 'box-shadow']);
  assert.match(pressed[2], /inset/);
  await shot('previewing', initial);
  await click(preview);
  await phase(initial, 'ready');
  await evaluate('renderMessages()');
  await phase(initial, 'ready');
  assert.equal(await evaluate('getComputedStyle(' + element(card + ' .theme-proposal-live-pill') + ').display'), 'none');
  await secondary(preview);
  const normal = await style(preview, ['border-top-color', 'background-color', 'box-shadow']);
  assert.notEqual(pressed[1], normal[1]);
  assert.notEqual(pressed[0], normal[0]);
  assert.equal(normal[2], 'none');
  await shot('sea', initial);
  const metadata = element(card + ' .theme-proposal-meta') + '.textContent';
  const homeSource = await evaluate(metadata);
  await click(card + ' .theme-proposal-views button:nth-child(2)');
  assert.match(await evaluate(thumb + '.getAttribute("src")'), new RegExp(a.thumbnails.chat + '$'));
  assert.notEqual(await evaluate(metadata), homeSource);
  await click(card + ' .theme-proposal-views button:first-child');
  const quick = card + ' .theme-proposal-quickbar';
  await setDraft('保留这段草稿');
  await click(quick + ' button:first-child');
  assert.equal(await evaluate('$("#prompt").value'), '保留这段草稿');
  await setDraft('/theme 草稿');
  await click(quick + ' button:first-child');
  assert.equal(await evaluate('$("#prompt").value'), '/theme 换一张壁纸，保留现在的配色和风格');
  await click(quick + ' button:nth-child(2)');
  assert.equal(await evaluate('$("#prompt").value'), '/theme 再清楚一点，换一种方式增强细节');
  assert.deepEqual(await evaluate('[$("#prompt") === document.activeElement, $("#prompt").selectionEnd === $("#prompt").value.length]'), [true, true]);
  assert.equal(hub.store.messages(chat.id).length, 2);
  await setDraft('');
  await evaluate('StarportTheme.set("light")');
  await wait('document.documentElement.dataset.theme === "light"');
  assert.equal(await evaluate('getComputedStyle(' + element(card + ' .theme-proposal-views button:nth-child(2)') + ').color'), 'rgb(255, 255, 255)');
  await secondary(preview);
  await shot('light', initial);
  await evaluate('StarportTheme.set("sea")');
  await browser.viewport(390, 844);
  await wait('innerWidth === 390');
  const bounds = await evaluate('(() => { const rect = ' + element(card) + '.getBoundingClientRect(); return [rect.left, rect.right, document.documentElement.scrollWidth] })()');
  assert.ok(bounds[0] >= 0 && bounds[1] <= 390 && bounds[2] === 390, bounds.join(', '));
  const viewButton = card + ' .theme-proposal-views button';
  assert.deepEqual(await style(viewButton, ['min-height']), ['28px']);
  await shot('narrow-390', initial);
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: true });
  await wait('matchMedia("(pointer: coarse)").matches');
  assert.deepEqual(await style(viewButton, ['min-height']), ['36px']);
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: false });
  await browser.viewport(1440, 900);

  const edit = card + ' .theme-proposal-actions button:last-child';
  await click(edit);
  await wait('!$("#theme-studio").hidden');
  assert.equal(await evaluate('$("#theme-studio input[type=file]")'), null);
  const panelSnapshot = () => evaluate(`(() => {
    const panel = document.querySelector("#theme-studio");
    return [panel, ...panel.querySelectorAll("button, input, select, summary")].map(node => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height, style.backgroundColor, style.color, style.border,
        style.borderRadius, style.boxShadow, style.padding, style.font];
    });
  })()`);
  const panelShot = async name => {
    if (!output || outputShot) return;
    const folder = join(output, '..', 'panel-comparison');
    await mkdir(folder, { recursive: true });
    await evaluate('document.fonts.ready');
    const clip = await evaluate('({ ...$("#theme-studio").getBoundingClientRect().toJSON(), scale: 1 })');
    const { data } = await browser.call('Page.captureScreenshot', { format: 'png', fromSurface: true, clip });
    await writeFile(join(folder, name + '.png'), Buffer.from(data, 'base64'));
  };
  const placeStyles = before => evaluate(`(() => {
    const studio = document.querySelector('link[href*="/theme-studio.css"]');
    const primitives = document.querySelector('link[href*="/primitives.css"]');
    primitives.${before ? 'before' : 'after'}(studio);
    return !!studio.sheet;
  })()`);
  const panelAfter = await panelSnapshot();
  await panelShot('after');
  await placeStyles(true);
  await wait('!!document.querySelector(\'link[href*="/theme-studio.css"]\').sheet');
  assert.deepEqual(await panelSnapshot(), panelAfter);
  await panelShot('before');
  await placeStyles(false);
  await wait('!!document.querySelector(\'link[href*="/theme-studio.css"]\').sheet');
  const edited = await begin('在工作室内完成', { revisionStyle: true });
  await phase(edited, 'generating');
  assert.equal((await complete(edited)).baseMessageId, initial.assistant.id);
  await phase(edited, 'ready');
  assert.equal(await evaluate(element(marked(edited) + ' .theme-proposal-diff') + '.textContent'), '本次改动：面板模糊度、名称 · 壁纸未变');
  assert.equal(await evaluate('getComputedStyle(' + element(quick) + ').display'), 'none');
  await evaluate('$("#theme-studio").dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))');
  await wait('!StarportTheme.previewing');
  await shot('diff-line', edited);
  await click(card + ' [data-preview-toggle]');
  await phase(initial, 'previewing');
  const unrelated = await begin('完成时试穿较早的提案');
  await phase(unrelated, 'generating');
  assert.equal((await complete(unrelated)).baseMessageId, edited.assistant.id);
  await phase(unrelated, 'ready');
  await phase(initial, 'previewing');
  await click(marked(unrelated) + ' [data-preview-toggle]');
  await phase(unrelated, 'previewing');
  const continuation = await begin('更新正在试穿的上一版');
  await phase(continuation, 'generating');
  assert.equal((await complete(continuation)).baseMessageId, unrelated.assistant.id);
  await phase(continuation, 'previewing');
  await phase(unrelated, 'ready');
  await click(marked(continuation) + ' [data-preview-toggle]');

  const hidden = await begin('页面隐藏后完成');
  await phase(hidden, 'generating');
  await evaluate('Object.defineProperty(document, "visibilityState", {configurable:true, value:"hidden"}); ' +
    'document.dispatchEvent(new Event("visibilitychange"))');
  await complete(hidden);
  await phase(hidden, 'ready');
  await evaluate('delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); renderMessages();');
  await phase(hidden, 'ready');

  const background = await begin('切换对话后完成', { alternate: true });
  await phase(background, 'generating');
  await openChat(other.id);
  await complete(background);
  await openChat(chat.id);
  await phase(background, 'ready');
  const reloaded = await begin('刷新页面后完成');
  await phase(reloaded, 'generating');
  await browser.call('Page.reload');
  await wait('document.readyState === "complete" && typeof openChat === "function" && typeof StarportTheme !== "undefined"');
  await openChat(chat.id);
  await phase(reloaded, 'generating');
  await complete(reloaded);
  await phase(reloaded, 'ready');
  assert.equal(await evaluate('StarportTheme.previewing'), false);

  const failed = await begin('缺少文件的主题', { fail: true, light: true });
  await phase(failed, 'generating');
  failed.gate.resolve();
  await phase(failed, 'ingesting');
  const lightWait = element(marked(failed) + ' .theme-proposal-wait');
  assert.equal(await evaluate(lightWait + '.dataset.base'), 'light');
  assert.equal(await evaluate('getComputedStyle(' + lightWait + ').color'), 'rgb(36, 50, 74)');
  assert.equal(await complete(failed), undefined);
  await phase(failed, 'failed');
  assert.match(await evaluate(element(marked(failed)) + '.textContent'), /壁纸文件没找到或格式不支持/);
  assert.equal(await evaluate('Array.from($(' + q('[data-message-id="' + failed.assistant.id + '"]') + ').innerText.matchAll(/壁纸文件没找到/g)).length'), 1);
  await secondary(marked(failed) + ' button');
  await shot('failed', failed);
  await click(marked(failed) + ' button');
  assert.equal(await evaluate('$("#prompt").value'), '/theme 缺少文件的主题');
  await setDraft('');

  await rm(join(await hub.themes.folder(), a.theme.scene.home.layers[0].asset));
  await openChat(other.id);
  await openChat(chat.id);
  await phase(initial, 'expired');
  await phase(reloaded, 'expired');
  await wait('!' + element(marked(background) + ' .theme-proposal-quickbar') + '.hidden');
  const fallback = await begin('失效后继续换一张', { alternate: true });
  assert.equal((await complete(fallback)).baseMessageId, background.assistant.id);
  assert.equal(await evaluate(element(card + ' [data-preview-toggle]')), null);
  await evaluate('StarportTheme.cancel()');
  await secondary(card + ' button');
  await shot('expired', initial);
  await click(card + ' button');
  assert.equal(await evaluate('$("#prompt").value'), '/theme 照「深海微光水族馆」这套配色和风格重新画一张高清壁纸');
  await setDraft('');

  await evaluate('StarportTheme.set("light")');
  const hybrid = await begin('透明矢量叠在主题画布上', { hybrid: true });
  await phase(hybrid, 'generating');
  const svg = await complete(hybrid);
  assert.ok(svg, hub.store.messageById(chat.id, hybrid.assistant.id).content);
  await phase(hybrid, 'previewing');
  await click(marked(hybrid) + ' [data-preview-toggle]');
  await phase(hybrid, 'ready');
  const hybridStage = marked(hybrid) + ' .theme-proposal-stage';
  const hybridSource = element(marked(hybrid) + ' .theme-proposal-meta');
  assert.equal(await evaluate(hybridSource + '.textContent'), '矢量画面 · 随窗口清晰缩放');
  assert.equal(await evaluate(element(hybridStage) + '.style.getPropertyValue("--proposal-canvas")'), svg.theme.colors.canvas);
  assert.notDeepEqual(await style(hybridStage, ['background-color']), await style('body', ['background-color']));
  await click(hybridStage + ' .theme-proposal-views button:last-child');
  assert.match(await evaluate(hybridSource + '.textContent'), /^内置动效 · /);
  assert.deepEqual(await evaluate('[ ' + element(hybridStage + ' img') + '.hasAttribute("src"), ' +
    element(hybridStage + ' .theme-proposal-fallback') + '.hidden]'), [false, false]);
  await click(hybridStage + ' .theme-proposal-views button:first-child');
  assert.equal(await evaluate(hybridSource + '.textContent'), '矢量画面 · 随窗口清晰缩放');

  const pure = await begin('只用配色', { pure: true });
  const pureProposal = await complete(pure);
  assert.ok(pureProposal, hub.store.messageById(chat.id, pure.assistant.id).content);
  const pureQuick = marked(pure) + ' .theme-proposal-quickbar';
  await wait('!' + element(pureQuick) + '?.hidden');
  assert.equal(await evaluate(element(pureQuick + ' button') + '.textContent'), '换一套配色');
  assert.equal(await evaluate(element(pureQuick + ' button') + '.title'), '填入输入框，可补充要求后回车发送');
  assert.equal(await evaluate(element(pureQuick + ' button:last-child') + '.hidden'), true);
  await click(pureQuick + ' button');
  assert.equal(await evaluate('$("#prompt").value'), '/theme 换一套配色，保留现在的风格');
});

test('Edge positions focus at real rail edges and keeps approval, error, dialog and menu controls usable', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-theme-v2-regions-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'), registry,
    seedBuiltinWorkbenchCompanions: true, implementations: {} });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  });
  const { measureBackdrops } = await import('../src/themes/backdrops.mjs');
  const { mediaId } = await import('../src/themes/pack.mjs');
  const output = process.env.STARPORT_THEME_STEP3_SCREENSHOTS;
  if (output) await mkdir(output, { recursive: true });
  const shot = name => output && browser.screenshot(join(output, name + '.png'));
  const art = content => sanitizeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2300" height="900">' +
    content + '</svg>'));
  const dark = art('<defs><linearGradient id="sea" x1="0" x2="0" y2="1"><stop offset="0" stop-color="#102849"/>' +
    '<stop offset="1" stop-color="#0b3e50"/></linearGradient></defs><rect width="2300" height="900" fill="url(#sea)"/>' +
    '<path d="M0 780Q650 425 1370 657T2300 614V900H0Z" fill="#1b576e"/>' +
    '<path d="M0 870Q675 590 1390 751T2300 736V900H0Z" fill="#153d61"/>' +
    '<circle cx="1587" cy="405" r="176" fill="#c88468"/><circle cx="1587" cy="405" r="147" fill="#ad665f"/>' +
    '<path d="M1422 459Q1587 390 1752 459L1737 489Q1587 430 1437 489Z" fill="#f3ab8b"/>');
  const bright = art(Array.from({ length: 12 }, (_, i) =>
    '<rect x="' + i * 192 + '" width="192" height="900" fill="' + (i % 2 ? '#fcf3df' : '#152333') + '"/>').join(''));
  const dusk = Buffer.from(dark.toString().replace('#102849', '#132a4c'));
  const media = new Map([dark, bright, dusk].map(bytes => [mediaId(bytes, 'svg'), bytes]));
  const [darkId, brightId, duskId] = media.keys();
  const focus = { x: 60, y: 24, width: 18, height: 42 };
  const layer = { id: 'geometry', asset: darkId, fit: 'cover', x: 50, y: 50, opacity: 1, blur: 0 };
  const scene = (asset, avoid = true) => Object.fromEntries(['home', 'chat'].map(view => [view, {
    layers: [{ ...layer, id: view, asset: view === 'chat' && asset === darkId ? duskId : asset, ...(avoid && { focus }) }]
  }]));
  const palette = ['#172b52', '#372b50', '#0d2b2e', '#14344b', '#172e48', '#253448', '#1d3b3b', '#402f39'];
  const keys = ['leftRail', 'rightRail', 'topbar', 'homeCard', 'userMessage', 'assistantMessage', 'composer', 'codeBlock'];
  const input = { ...engine.sample(), schemaVersion: 2, name: '沉湾 · 日落', wallpaper: { kind: 'none' },
    scene: scene(darkId),
    surfaces: Object.fromEntries(keys.map((key, i) => [key, { color: palette[i], opacity: [.64, .53, .89, .77, .55, .67, .81, .72][i],
      blur: 0, radius: i < 3 ? 0 : 12, border: { color: '#c7bfd0', opacity: .15, width: 1 } }])),
    surfaceOverrides: { chat: { rightRail: { opacity: .72 }, composer: { color: '#293345' } } },
    typography: { ui: { family: 'system', scale: 1.04 }, heading: { family: 'serif', weight: 500, scale: 1.1 } } };
  const calm = await measureBackdrops(input, id => media.get(id));
  const contrast = await measureBackdrops({ ...input, scene: scene(brightId, false) }, id => media.get(id));
  const origin = 'http://127.0.0.1:' + await hub.listen();
  await hub.themes.prepare({ media });
  hub.store.setSetting('workbench.firstLanguage', false);
  hub.store.setSetting('workbench.firstTheme', false);
  const chat = hub.store.newChat({ title: '沉湾观测札记', workspace: sandbox, provider: 'codex', options: { codex: { model: 'fixture-model' } } });
  hub.store.message(chat.id, 'user', 'codex', '把今晚的观测整理成一条记录。', 'complete', {});
  hub.store.message(chat.id, 'assistant', 'codex', '日落时风速下降，近岸出现两道平行的涌浪。\n\n~~~text\n18:42  东南风  2.4 m/s\n18:50  浪高    0.6 m\n~~~',
    'complete', {});
  hub.store.message(chat.id, 'assistant', 'codex', '', 'error', { error: '示例报错：观测站暂时无法连接。' });
  browser = await startEdge(join(sandbox, 'profile'), { sandbox: true });
  const { call, evaluate, wait } = browser;
  await browser.viewport(1680, 900);
  await call('Page.navigate', { url: origin });
  await wait('document.readyState === "complete" && typeof StarportTheme?.preview === "function"');
  await evaluate('applyLanguage("zh")');
  const preview = async theme => {
    assert.equal(await evaluate('StarportTheme.preview(' + JSON.stringify(theme) + ')'), true);
    await wait('document.querySelector("#theme-wallpaper-layer img")?.naturalWidth > 0');
  };
  const geometry = (start = .60, end = .78) => evaluate('(() => {' +
    ' const img=document.querySelector("#theme-wallpaper-layer img"), frame=img.getBoundingClientRect();' +
    ' const drawn=Math.max(frame.width/img.naturalWidth,frame.height/img.naturalHeight)*img.naturalWidth;' +
    ' const percent=parseFloat(getComputedStyle(img).objectPosition);' +
    ' const edges=["#sidebar","#features"].flatMap((s,i)=>{const n=document.querySelector(s),r=n.getBoundingClientRect();' +
    ' return r.width && getComputedStyle(n).visibility!=="hidden" ? [i===0?r.right:r.left]:[];});' +
    ` const math=p=>[frame.x+(frame.width-drawn)*p/100+drawn*${start},frame.x+(frame.width-drawn)*p/100+drawn*${end}];` +
    ' return {edges, focus:math(percent), original:math(50), percent};})()');
  const crosses = ([a,b], edge) => edge > a + 1 && edge < b - 1;
  const settle = () => evaluate('new Promise(r=>setTimeout(r,230))');
  const report = {};
  if (output) {
    await preview({ ...calm, scene: scene(darkId, false) });
    await shot('focus-1680-before');
    await preview(contrast);
    await wait('document.querySelector("#theme-wallpaper-layer img")?.src.endsWith(' + JSON.stringify(brightId) + ')');
    await shot('03-home-bright');
  }
  await preview(calm);
  await wait('document.querySelector("#theme-wallpaper-layer img")?.dataset.themeFocus === "ready"');
  await shot('01-home-surfaces');
  for (const width of [1680, 1180]) {
    await browser.viewport(width, width === 1680 ? 900 : 860);
    await settle();
    const both = await geometry();
    assert.equal(both.edges.length, 2);
    assert(both.edges.some(edge => crosses(both.original, edge)), JSON.stringify(both));
    assert(both.edges.every(edge => !crosses(both.focus, edge)), JSON.stringify(both));
    assert(both.focus[0] >= 0 && both.focus[1] <= width + 1, JSON.stringify(both));
    await shot('focus-' + width + '-both');
    await browser.click('#sidebar-toggle');
    await settle();
    const right = await geometry();
    assert.equal(right.edges.length, 1);
    assert(!crosses(right.focus, right.edges[0]), JSON.stringify(right));
    await shot('focus-' + width + '-right');
    const positions = await evaluate(`new Promise(resolve => {
      const samples = [], started = performance.now();
      const img = document.querySelector('#theme-wallpaper-layer img');
      document.querySelector('#features-toggle').click();
      const read = now => {
        samples.push(img.isConnected && !img.parentElement.hidden && parseFloat(getComputedStyle(img).objectPosition));
        if (now - started < 230) requestAnimationFrame(read); else resolve(samples);
      };
      requestAnimationFrame(read);
    })`);
    assert(positions.every(p => typeof p === 'number' && p >= Math.min(right.percent, 50) - .1 && p <= Math.max(right.percent, 50) + .1));
    const none = await geometry();
    assert.equal(none.edges.length, 0);
    assert.equal(none.percent, 50);
    await shot('focus-' + width + '-closed');
    await browser.click('#sidebar-toggle');
    await browser.click('#features-toggle');
    await settle();
    report[width] = { both, right, none };
  }
  await browser.viewport(1680, 900);
  await browser.click('#features-toggle');
  const leftFocus = { ...focus, x: 22 };
  await preview({ ...calm, scene: { home: { layers: [{ ...layer, id: 'left-focus', focus: leftFocus }] } } });
  await wait('!!document.querySelector("#theme-wallpaper-layer [data-layer-id=left-focus][data-theme-focus=ready]")');
  const left = await geometry(.22, .40);
  assert.equal(left.edges.length, 1);
  assert(crosses(left.original, left.edges[0]));
  assert(!crosses(left.focus, left.edges[0]), JSON.stringify(left));
  report.leftOnly = left;
  await browser.click('#features-toggle');
  await browser.viewport(2300, 900);
  const tightFocus = { ...focus, x: 81, width: 12 };
  await preview({ ...calm, scene: { home: { layers: [{ ...layer, id: 'tight', focus: tightFocus }] } } });
  await wait('!!document.querySelector("#theme-wallpaper-layer [data-layer-id=tight][data-theme-focus=ready]")');
  const fit = await geometry();
  const target = [2300 * .81, 2300 * .93];
  assert(fit.edges.some(edge => crosses(target, edge)));
  assert.equal(fit.percent, 50);
  await browser.viewport(390, 844);
  await preview(calm);
  await wait('!!document.querySelector("#theme-wallpaper-layer [data-layer-id=home][data-theme-focus=ready]")');
  await settle();
  assert.equal((await geometry()).percent, 50);
  await browser.viewport(1680, 900);
  await settle();
  await evaluate(`window.sceneFrames = [];
    window.recordThemeFrames = true;
    requestAnimationFrame(function frame() {
      const img = document.querySelector('#theme-wallpaper-layer img');
      sceneFrames.push(img?.complete && img.naturalWidth > 0 ? img.dataset.layerId : null);
      if (recordThemeFrames) requestAnimationFrame(frame);
    });`);
  await evaluate('refresh().then(() => openChat(' + JSON.stringify(chat.id) + '))');
  await wait('document.querySelector("#welcome").hidden && !!document.querySelector("#messages pre > code") && sceneFrames.includes("chat")');
  const frames = await evaluate('window.recordThemeFrames = false; sceneFrames');
  assert(frames[0] === 'home' && frames.includes('chat') && frames.every(Boolean), JSON.stringify(frames));
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await wait('document.querySelector("#theme-wallpaper-layer img")?.dataset.themeFocus === "ready"');
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#theme-wallpaper-layer img")).transitionProperty'), 'none');
  await shot('02-chat-surfaces');
  await preview(contrast);
  await wait('document.querySelector("#theme-wallpaper-layer img")?.src.endsWith(' + JSON.stringify(brightId) + ')');
  await shot('03-chat-bright');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".message-time-divider")).textShadow.includes("rgb")'), true);
  const extreme = { ...calm, surfaces: Object.fromEntries(keys.map(key => [key, { color: '#ffffff', opacity: 0, blur: 24,
    radius: 24, border: { color: '#ffffff', opacity: 1, width: 3 }, shadow: { color: '#000000', opacity: 1, x: 12, y: -12, blur: 32 } }])),
    typography: { ui: { family: 'mono', scale: 1.12, weight: 700 }, heading: { family: 'mono', scale: 1.12, weight: 700 } } };
  await evaluate('window.decisions=[]; document.querySelector("#approvals").replaceChildren(StarportApprovals.render(' +
    '{id:"fixture",provider:"codex",params:{toolName:"Preview",input:"Read an example record",defaultToNo:true}},{el,t,' +
    'answer:async value=>decisions.push(value.decision),onError:()=>{}}));' +
    'document.querySelector("#conversation").scrollTop=document.querySelector("#conversation").scrollHeight');
  const control = selector => evaluate('(() => {const n=document.querySelector(' + JSON.stringify(selector) +
    '),s=getComputedStyle(n),r=n.getBoundingClientRect();return {w:r.width,h:r.height,radius:s.borderRadius,' +
    'font:s.fontSize,background:s.backgroundColor,' +
    'full:r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,' +
    'visible:n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}})()');
  const deny = '.native-approval button.secondary-button';
  const before = await control(deny);
  await preview(extreme);
  await settle();
  const after = await control(deny);
  assert.deepEqual(after, before);
  assert(after.visible && after.full);
  for (const selector of ['.native-approval', '.error-note', '#features .sidebar-companion-link']) {
    const { visible, full } = await control(selector);
    assert(visible && full, selector);
  }
  assert(await evaluate(`(() => {
    const rail = document.querySelector('#features');
    return [...rail.querySelectorAll('.sidebar-companion-link, .model-refresh')].every(button =>
      getComputedStyle(button).color === getComputedStyle(rail).color);
  })()`));
  const nested = await evaluate(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const group = new OffscreenCanvas(1, 1).getContext('2d');
    const fill = color => { context.fillStyle = color; context.fillRect(0, 0, 1, 1); };
    const read = () => '#' + Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3),
      channel => channel.toString(16).padStart(2, '0')).join('');
    function contrast(selector, surface = selector) {
      const text = getComputedStyle(document.querySelector(selector)).color, stack = [];
      for (let node = document.querySelector(surface); node; node = node.parentElement) stack.unshift(node);
      fill('#102849');
      for (const node of stack) fill(getComputedStyle(node).backgroundColor);
      const backdrop = read();
      fill(text);
      return StarportThemeEngine.contrast(backdrop, read());
    }
    function disabledContrast(node) {
      const stack = [];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) stack.unshift(parent);
      fill('#102849');
      for (const parent of stack) fill(getComputedStyle(parent).backgroundColor);
      const underlay = read();
      const style = getComputedStyle(node);
      const opacity = Number(style.opacity);
      const composite = color => {
        fill(underlay);
        group.clearRect(0, 0, 1, 1);
        group.fillStyle = style.backgroundColor;
        group.fillRect(0, 0, 1, 1);
        group.fillStyle = color;
        group.fillRect(0, 0, 1, 1);
        context.globalAlpha = opacity;
        context.drawImage(group.canvas, 0, 0);
        context.globalAlpha = 1;
        return read();
      };
      return { disabled: node.matches(':disabled'), opacity,
        ratio: StarportThemeEngine.contrast(composite('transparent'), composite(style.webkitTextFillColor)) };
    }
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'sidebar-name-input';
    document.querySelector('#groups').append(field);
    const top = field.cloneNode();
    document.querySelector('.topbar-center').append(top);
    const ratios = [contrast('.harness-option-switch'), contrast('.harness-option-hint', '.harness-option-switch'),
      contrast('#features select:not(:disabled)'), contrast('#features .room-tabs button[aria-pressed=true]'),
      contrast('#groups input.sidebar-name-input'), contrast('.topbar-center input.sidebar-name-input')];
    const select = document.querySelector('#features select:not(:disabled)').cloneNode(true);
    select.removeAttribute('id');
    select.disabled = true;
    document.querySelector('#provider-options').append(select);
    const action = document.createElement('button');
    action.className = 'folder-project-action';
    action.textContent = 'Example action';
    action.disabled = true;
    document.querySelector('#groups').append(action);
    const disabled = {
      rightRail: disabledContrast(select),
      leftRail: disabledContrast(action),
      topbar: disabledContrast(document.querySelector('#chat-forward')),
    };
    select.remove(); action.remove();
    field.remove(); top.remove();
    return { ratios, disabled };
  })()`);
  assert(nested.ratios.every(value => value >= 4.5), JSON.stringify(nested.ratios));
  assert(Object.values(nested.disabled).every(({ disabled, opacity, ratio }) => disabled && opacity < 1 && ratio >= 3),
    JSON.stringify(nested.disabled));
  report.disabledControls = nested.disabled;
  await shot('04-extreme-approval-error');
  await browser.click(deny);
  assert.deepEqual(await evaluate('decisions'), ['decline']);
  await evaluate('StarportSettings.open("general")');
  const dialog = await control('#settings-dialog');
  assert(dialog.visible && dialog.full && dialog.w > 200 && dialog.h > 200);
  await browser.escape();
  await browser.click('#composer-snippets');
  await wait('!!document.querySelector(".snippet-menu")');
  const menu = await control('.snippet-menu');
  assert(menu.visible && menu.full && menu.w > 10 && menu.h > 10);
  if (output) await writeFile(join(output, 'geometry.json'), JSON.stringify(report, null, 2));
});
