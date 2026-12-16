import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { Store } from '../src/storage.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

test('Edge verifies the companion welcome, chat gear inheritance and composer', { skip: !existsSync(edge), timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-welcome-edge-'));
  const output = join(dir, 'screenshots');
  await mkdir(output, { recursive: true });
  const connected = new Set();
  const registry = {
    list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: connected.has(p.id), loggedIn: connected.has(p.id) })),
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    record() {}
  };
  const complete = async ({ emit }) => emit({ type: 'replace', text: 'Fixture reply' });
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry,
    seedBuiltinWorkbenchCompanions: true, implementations: { codex: complete, claude: complete } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  assert.notEqual(new URL(origin).port, '3210');
  assert.deepEqual((await hub.plugins.queue).failed, []);
  const request = async (path, method = 'GET', body) => {
    const res = await fetch(origin + '/api/' + path, {
      method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.ok(res.ok, await res.clone().text());
    return res.json();
  };
  const { store, workflows } = hub;
  const first = workflows.companion('default_chatgpt');
  assert.ok(first);
  assert.deepEqual(first.gears, []);
  const longName = 'A very long gear for reviewing research drafts';
  const presets = [
    { id: 'short', name: 'Sol', provider: 'codex', model: 'gpt-5', effort: 'high' },
    { id: 'long', name: longName, provider: 'codex', model: 'gpt-5.2', effort: 'low' }
  ];
  const q = JSON.stringify;
  browser = await startEdge(join(dir, 'profile'));
  const { call, evaluate, click, wait, viewport, screenshot, escape } = browser;
  const count = selector => evaluate('document.querySelectorAll(' + q(selector) + ').length');
  const card = id => '#welcome-providers [data-companion-id="' + id + '"]';
  const pill = selector => 'document.querySelector("#composer-provider ' + selector + '")';
  const key = async (name, code, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
    }
  };
  const row = id => '#sidebar-companion-list [data-companion-id="' + id + '"] .room-member-main';
  const gearDialog = '#agent-desk-dialog[open]';
  const saveGear = async (name, model) => {
    await wait('!!document.querySelector(' + q(gearDialog) + ')');
    await evaluate(`(() => {
      const dialog = document.querySelector(${q(gearDialog)});
      const input = dialog.querySelector('input[name="gearName"]');
      input.value = ${q(name)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const modelId = ${q(model || '')};
      if (!modelId) return;
      const [provider, model] = dialog.querySelectorAll('.companion-gear-fields select');
      provider.value = 'codex';
      provider.dispatchEvent(new Event('change', { bubbles: true }));
      model.value = '__custom__';
      model.dispatchEvent(new Event('change', { bubbles: true }));
      const custom = dialog.querySelector('.companion-gear-fields input[aria-label="模型 ID"]');
      custom.value = modelId;
      custom.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click(gearDialog + ' button[type="submit"]');
    await wait('!document.querySelector(' + q(gearDialog) + ')', 'Gear editor did not save ' + name);
  };
  const assertSelection = async (id, gearName) => {
    await wait(pill('.composer-provider-gear') + '?.textContent === ' + q(gearName));
    await wait('document.querySelector(' + q(row(id)) + ')?.getAttribute("aria-pressed") === "true"');
    assert.equal(await evaluate('document.querySelector(' + q(card(id) + ' .welcome-companion-pick') + ')?.getAttribute("aria-pressed")'), 'true');
  };
  const paint = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const settleTheme = async () => {
    await paint();
    await evaluate('Promise.allSettled(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished))');
  };
  const picture = async file => { await paint(); await screenshot(join(output, file)); };
  const textOf = selector => 'document.querySelector(' + q(selector) + ')?.textContent.trim()';
  const assertText = (selector, text) => wait(textOf(selector) + ' === ' + q(text));
  const pendingLabel = '.welcome-companion-card.pending .welcome-companion-waiting';
  const createCompanion = '.welcome-connection-links > .room-text-action';
  const connectTool = '.welcome-connection-guide .primary-button';
  const defaultOrder = workflows.workbenchOrder();
  assert.equal(defaultOrder.length, 9);
  const assertCards = async (order, ready, label) => {
    const cards = await evaluate(`[...document.querySelectorAll('.welcome-companion-grid > .welcome-companion-card')]
      .map(card => [card.dataset.companionId, card.classList.contains('pending'),
        card.querySelector('.welcome-companion-waiting')?.textContent ?? null,
        !!card.querySelector('.welcome-companion-gear')])`);
    assert.deepEqual(cards, order.map(id => [id, !ready.includes(id), ready.includes(id) ? null : label, ready.includes(id)]));
    assert.equal(await count('#welcome-providers details'), 0);
    assert.equal(await count('.welcome-companion-grid'), 1);
  };
  const assertGrid = async (width, height) => {
    await viewport(width, height);
    await paint();
    const metrics = await evaluate(`(() => {
      const grid = document.querySelector('.welcome-companion-grid');
      const cards = [...grid.children].map(card => card.getBoundingClientRect());
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        rows: new Set(cards.map(card => card.top)).size,
        cardHeights: new Set(cards.map(card => card.height)).size,
        fits: document.documentElement.scrollWidth <= innerWidth && cards.every(card => card.left >= 0 && card.right <= innerWidth),
        labelsFit: [...grid.querySelectorAll(${q(pendingLabel)})].every(label => label.scrollWidth <= label.clientWidth)
      };
    })()`);
    const columns = width === 390 ? 2 : 3;
    assert.deepEqual(metrics, { columns, rows: Math.ceil(defaultOrder.length / columns), cardHeights: 1,
      fits: true, labelsFit: true }, width + '×' + height);
  };
  const reviewDir = process.env.STARPORT_WELCOME_REVIEW_DIR;
  const reviewShot = async name => {
    if (!reviewDir) return;
    await settleTheme();
    const file = resolve(reviewDir, name + '.png');
    await screenshot(file);
    t.diagnostic(file);
  };
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (window === top) {
      const original = console.error;
      console.error = (...args) => {
        const errors = JSON.parse(sessionStorage.getItem('starport-test-console-errors') || '[]');
        errors.push(args.map(String).join(' '));
        sessionStorage.setItem('starport-test-console-errors', JSON.stringify(errors));
        original.apply(console, args);
      };
    }
  ` });
  await viewport(1440, 950);
  await call('Page.navigate', { url: origin });
  await wait('typeof state !== "undefined" && globalThis.StarportWorkflows?.status === "ready" && !!document.querySelector(".welcome-connection-guide")');
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="port"]');
  await wait('!document.querySelector(".first-theme-dialog[open]")');
  await evaluate('applyLanguage("zh")');
  assert.equal(await count(connectTool), 1);
  assert.equal(await count(createCompanion), 0);
  await assertCards(defaultOrder, [], '请选择模型');
  await evaluate('applyLanguage("en"); StarportTheme.set("sea")');
  for (const width of [390, 600, 1280, 1281, 1282, 1440, 1920]) await assertGrid(width, 850);
  await assertGrid(390, 850);
  await settleTheme();
  if (reviewDir) await mkdir(reviewDir, { recursive: true });
  await reviewShot('sea-en-390x850-zero-ready');
  const buttonBounds = await evaluate(`(() => {
    const button = document.querySelector(${q(connectTool)});
    const r = button.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.bottom - 2);
    return { top: r.top, bottom: r.bottom, welcomeBottom: document.querySelector('#welcome').getBoundingClientRect().bottom,
      hit: hit?.id || hit?.className, hittable: button.contains(hit) };
  })()`);
  assert.ok(buttonBounds.top >= 0 && buttonBounds.bottom <= buttonBounds.welcomeBottom && buttonBounds.hittable,
    JSON.stringify(buttonBounds));
  await assertCards(defaultOrder, [], 'Select a model');
  await viewport(1440, 950);
  await evaluate('applyLanguage("zh"); StarportTheme.set("port")');
  await picture('welcome-empty-spaceport.png');
  await click(card(first.id) + ' .welcome-companion-pick');
  await wait('!!document.querySelector("#agent-desk-dialog[open]")');
  await evaluate('StarportUI.closeDialog()');
  await click('.welcome-connection-guide .primary-button');
  await wait('!!document.querySelector("#settings-dialog[open]")');
  await evaluate('document.querySelector("#settings-dialog").close()');
  connected.add('codex');
  await evaluate('refreshList()');
  await wait(pill('.composer-provider-name') + '?.textContent === "ChatGPT"');
  assert.equal(await count('.welcome-connection-guide'), 0);
  assert.equal(await count(createCompanion), 1);
  await assertCards(defaultOrder, [first.id], '请选择模型');
  assert.equal(workflows.companion(first.id).gears.length, 1);
  assert.deepEqual(store.setting('world.activatedCompanions', []), []);
  await evaluate('applyLanguage("en"); StarportTheme.set("sea")');
  for (const width of [390, 600, 1280, 1281, 1282, 1440, 1920]) await assertGrid(width, 850);
  await assertCards(defaultOrder, [first.id], 'Select a model');
  if (reviewDir) {
    await assertGrid(390, 850);
    await reviewShot('sea-en-390x850-one-ready');
    await assertGrid(1280, 688);
    await wait('document.querySelector("#companion-portrait-img")?.naturalWidth > 0');
    await reviewShot('sea-en-1280x688');
    await evaluate('applyLanguage("zh")');
    for (const theme of ['sea', 'port', 'deep-space', 'light']) {
      await evaluate('StarportTheme.set(' + q(theme) + ')');
      await reviewShot(theme + '-zh-1280x688');
    }
    await assertGrid(1440, 900);
    await evaluate('StarportTheme.set("sea")');
    await reviewShot('sea-zh-1440x900');
  }
  await viewport(1440, 950);
  await evaluate('applyLanguage("zh")');

  connected.add('claude');
  await evaluate('refreshList()');
  const claude = workflows.companion('default_claude');
  const placeholder = { id: 'default', name: '默认档', provider: 'codex', model: '', effort: '' };
  await request('companions/' + first.id, 'PATCH', { gears: [placeholder] });
  const firstGearLabel = card(first.id) + ' .welcome-companion-gear';
  const sidebarGear = '#companion-gears .companion-gear-list-trigger';
  const popupGear = '#room-provider-popover [data-companion-id="' + first.id + '"] .gear-person-pick small';
  const assertPlaceholder = async (label, action) => {
    await assertText(firstGearLabel, label);
    await assertText('#composer-provider .composer-provider-gear', label);
    await assertText(sidebarGear, label);
    await assertText(createCompanion, action);
    const titles = await evaluate(`[${[firstGearLabel, '#composer-provider', sidebarGear].map(selector =>
      'document.querySelector(' + q(selector) + ')').join(',')}].flatMap(node =>
      [node.title, node.getAttribute('aria-label')]).filter(Boolean)`);
    assert.ok(titles.every(title => !title.includes('默认档')));
    await click('#composer-provider');
    await assertText(popupGear, label);
    assert.equal(await evaluate('document.querySelector(' + q(popupGear) + ').title'), label);
    await escape();
  };
  await assertText(card(claude.id) + ' .welcome-companion-gear', 'Claude Code');
  await click(card(first.id) + ' .welcome-companion-pick');
  await assertSelection(first.id, '请选择模型');
  await assertPlaceholder('请选择模型', '创建新伙伴');
  for (const theme of ['port', 'sea', 'deep-space']) {
    await evaluate('StarportTheme.set(' + q(theme) + ')');
    await settleTheme();
    assert.ok(await evaluate(`[...document.querySelectorAll('.welcome-companion-grid.ready .welcome-companion-gear > span:first-child')]
      .every(label => label.scrollWidth <= label.clientWidth)`), theme);
  }
  await click(createCompanion);
  await wait(`document.querySelector(${q(gearDialog)})?.textContent.includes('新建伙伴')`);
  assert.equal(await count('#settings-dialog[open]'), 0);
  await evaluate('StarportUI.closeDialog()');
  if (process.env.STARPORT_WELCOME_SCREENSHOT) {
    const configured = { ...claude.gears[0], name: 'Sonnet', model: 'claude-sonnet-4-6' };
    await request('companions/' + claude.id, 'PATCH', { gears: [configured] });
    await assertText(card(claude.id) + ' .welcome-companion-gear', 'Sonnet');
    await evaluate('StarportTheme.set("sea")');
    await settleTheme();
    await screenshot(process.env.STARPORT_WELCOME_SCREENSHOT);
    await request('companions/' + claude.id, 'PATCH', { gears: claude.gears });
    await assertText(card(claude.id) + ' .welcome-companion-gear', 'Claude Code');
  }
  await assertCards(defaultOrder, [first.id, claude.id], '请选择模型');
  await viewport(390, 850);
  await evaluate('applyLanguage("en")');
  await assertPlaceholder('Select a model', 'Create new companion');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await viewport(1440, 950);
  await evaluate('applyLanguage("zh")');
  await assertText(firstGearLabel, '请选择模型');
  await click(firstGearLabel);
  await wait(`!!document.querySelector(${q(gearDialog + ' input[name="gearName"]')})`);
  assert.equal(await evaluate('document.querySelector(' + q(gearDialog + ' input[name="gearName"]') + ').value'), 'Codex');
  assert.equal(await count('.gear-actions-menu'), 0);
  await saveGear('Codex starter', 'gpt-5');
  await assertSelection(first.id, 'Codex starter');
  await assertText(firstGearLabel, 'Codex starter');
  assert.equal(workflows.companion(first.id).gears[0].id, placeholder.id);
  await request('companions/' + first.id, 'PATCH', { gears: presets });
  await wait('document.querySelector(' + q(card(first.id) + ' .welcome-companion-gear') + ')?.textContent.includes("Sol")');
  await click(card(claude.id) + ' .welcome-companion-pick');
  await wait(pill('.composer-provider-name') + '?.textContent === "Claude"');
  await click(card(first.id) + ' .welcome-companion-pick');
  await wait(pill('.composer-provider-gear') + '?.textContent === "Sol"');
  await wait('document.querySelector(' + q('#sidebar-companion-list [data-companion-id="' + first.id + '"] .room-member-main') + ')?.getAttribute("aria-pressed") === "true"');
  const avatar = await evaluate('(() => { const n = ' + pill('.composer-provider-avatar') + '; const r = n.getBoundingClientRect(); return [r.width,r.height,getComputedStyle(n).borderRadius]; })()');
  assert.deepEqual(avatar, [24, 24, '50%']);
  await wait('document.querySelector("#companion-portrait-img")?.naturalWidth > 0');
  await assertCards(defaultOrder, [first.id, claude.id], '请选择模型');
  for (const [theme, filename] of [['port', 'spaceport'], ['sea', 'star-sea'], ['deep-space', 'deep-space']]) {
    await evaluate('StarportTheme.set(' + q(theme) + ')');
    await settleTheme();
    const labels = await evaluate(`[...document.querySelectorAll('.welcome-companion-grid.ready .welcome-companion-gear > span:first-child')]
      .map(label => [label.textContent, label.scrollWidth <= label.clientWidth])`);
    assert.deepEqual(new Map(labels), new Map([['Sol · 高', true], ['Claude Code', true]]), filename);
    await picture('welcome-ready-' + filename + '.png');
  }

  await click(card(first.id) + ' .welcome-companion-gear');
  const option = label => 'Array.from(document.querySelectorAll(".gear-popup button")).find(n => n.textContent.includes(' + q(label) + '))';
  await evaluate(option(longName) + '.click()');
  await wait(pill('.composer-provider-gear') + '?.textContent === ' + q(longName));
  await until(() => workflows.lastDirectGearIds(true).default[first.id] === 'long', 'Draft gear was not remembered');
  assert.ok(await evaluate('document.querySelector("#composer-provider").title.includes(' + q(longName) + ')'));
  assert.ok(await evaluate('(() => { const gear = ' + pill('.composer-provider-gear') + '; const name = ' + pill('.composer-provider-name') + '; return gear.scrollWidth > gear.clientWidth && name.scrollWidth <= name.clientWidth; })()'));
  await click('#composer-provider');
  assert.equal(await count('.gear-tool'), 0);
  assert.match(await evaluate('document.querySelector("#room-provider-popover").textContent'), /新建伙伴/);
  const newCompanionFocused = 'document.activeElement.matches("#room-provider-popover > .gear-add")';
  await key('End', 35);
  assert.ok(await evaluate(newCompanionFocused));
  await key('ArrowUp', 38);
  assert.ok(await evaluate('document.activeElement.matches("#room-provider-popover .gear-person-pick")'));
  await key('ArrowDown', 40);
  assert.ok(await evaluate(newCompanionFocused));
  await click('#room-provider-popover [data-companion-id="' + first.id + '"] .gear-person-expand');
  assert.ok(await evaluate('!!' + option(longName)));
  await picture('composer-pill-long-gear.png');
  await escape();

  const project = store.workbench.create({ name: 'Research', workspace: dir });
  const other = store.workbench.create({ name: 'New project', workspace: dir });
  const create = (projectId, gearId) => request('workbench/chats', 'POST', {
    project_id: projectId, workspace: dir, companionId: first.id, gearId
  });
  const a = await create(project.id, 'short');
  const b = await create(project.id, 'long');
  await request('workbench/chats/' + a.id + '/companion', 'POST', { companionId: first.id, gearId: 'short' });
  assert.equal((await request('chats/' + b.id)).chat.companionGears[first.id], 'long');
  assert.equal((await request('chats/' + a.id)).chat.companionGears[first.id], 'short');
  const branchPoint = store.message(b.id, 'user', null, 'Branch fixture');
  const branch = await request('workbench/chats/' + b.id + '/branch', 'POST', { messageId: branchPoint.id });
  assert.equal((await request('chats/' + branch.id)).chat.companionGears[first.id], 'long');
  const backup = store.export();
  assert.ok(backup.chatCompanionGears.some(row => row.chat_id === a.id && row.gear_id === 'short'));
  assert.ok(backup.chatCompanionGears.some(row => row.chat_id === branch.id && row.gear_id === 'long'));
  const restored = new Store(':memory:');
  try {
    restored.import(backup);
    const copied = restored.db.prepare('SELECT chat_id FROM chat_companion_gears WHERE gear_id=?').all('short');
    assert.equal(copied.length, 1);
    assert.equal(restored.setting('world.chatCompanions')[copied[0].chat_id], first.id);
    assert.equal(restored.chat(copied[0].chat_id).options.codex.model, 'gpt-5');
  } finally { restored.close(); }
  assert.equal((await create(project.id)).companionGears[first.id], 'short');
  await request('workbench/direct-gear', 'POST', { companionId: first.id, gearId: 'long' });
  const otherChat = await create(other.id);
  assert.equal(otherChat.companionGears[first.id], 'long');
  const floating = await create(null);
  await evaluate('refreshList()');
  await evaluate('openChat(' + q(a.id) + ')');
  await wait('state.chat?.project_id === ' + q(project.id));
  const order = workflows.workbenchOrder();
  const expected = [order[1], order[0], ...order.slice(2)];
  const renderedOrder = 'Array.from(document.querySelectorAll("#sidebar-companion-list > [data-companion-id]"), row => row.dataset.companionId)';
  assert.deepEqual(await evaluate(renderedOrder), order);
  await evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (url, ...args) => {
      if (args[0]?.method !== 'POST' || !String(url).endsWith('/move')) return original(url, ...args);
      window.rosterMovePath = url;
      return new Promise(resolve => {
        window.releaseRosterMove = () => {
          window.fetch = original;
          resolve(original(url, ...args));
        };
      });
    };
    document.querySelector(${q(row(order[1]))}).focus();
  })()`);
  try {
    await key('ArrowUp', 38, 1);
    assert.deepEqual(await evaluate(renderedOrder), expected);
    assert.deepEqual(workflows.workbenchOrder(), order);
    assert.equal(await evaluate('window.rosterMovePath'), '/api/workbench/roster/members/' + order[1] + '/move');
  } finally {
    await evaluate('window.releaseRosterMove?.()');
  }
  await until(() => workflows.workbenchOrder()[0] === expected[0], 'Global roster move was not saved');
  await evaluate('openChat(' + q(otherChat.id) + ')');
  await wait('state.chat?.project_id === ' + q(other.id));
  const expectedOrder = 'JSON.stringify(' + renderedOrder + ') === ' + q(q(expected));
  await wait(expectedOrder, 'Global roster order did not render in the other project');
  await call('Page.reload');
  await wait('typeof state !== "undefined" && StarportWorkflows?.status === "ready" && ' + expectedOrder,
    'Global roster order did not render after reload');

  await evaluate('applyLanguage("zh"); newChat()');
  const gemini = 'default_gemini';
  await assertCards(expected, [first.id, claude.id], '请选择模型');
  await click(card(gemini) + '.pending .welcome-companion-pick');
  await saveGear('Gemini via Codex', 'gpt-5');
  await assertSelection(gemini, 'Gemini via Codex');
  await assertCards(expected, [first.id, claude.id, gemini], '请选择模型');
  const deepseek = 'default_deepseek';
  await click(row(deepseek));
  await saveGear('DeepSeek via Codex', 'gpt-5');
  await assertSelection(deepseek, 'DeepSeek via Codex');
  const firstGear = workflows.companion(deepseek).gears[0].id;
  const openGearMenu = () => click(card(deepseek) + ' .welcome-companion-gear');
  await openGearMenu();
  await click('.gear-actions-menu .gear-add');
  await saveGear('Research gear', 'gpt-5.2');
  await assertSelection(deepseek, 'Research gear');
  const secondGear = workflows.companion(deepseek).gears[1].id;
  const editGear = id => click('.gear-actions-menu [data-gear-id="' + id + '"] .gear-edit');
  await openGearMenu();
  await editGear(firstGear);
  await saveGear('Renamed inactive gear');
  await assertSelection(deepseek, 'Research gear');
  await openGearMenu();
  await editGear(secondGear);
  await saveGear('Renamed active gear', 'gpt-5');
  await assertSelection(deepseek, 'Renamed active gear');
  await until(() => workflows.lastDirectGearIds(true).default[deepseek] === secondGear, 'New gear selection was not remembered');
  assert.match(await evaluate('document.querySelector("#composer-provider").title'), /\bgpt-5(?:\s|$)/);

  await evaluate('openChat(' + q(floating.id) + ')');
  await wait('state.chat?.id === ' + q(floating.id));
  const mention = '#sidebar-companion-list [data-companion-id="' + claude.id + '"] .room-tool';
  assert.equal(await evaluate('document.querySelector(' + q(mention) + ').hidden'), false);
  const run = await request('chats/' + floating.id + '/dispatch', 'POST', { text: '@Claude Verify floating dispatch' });
  assert.ok(run);
  await viewport(390, 850, true);
  await evaluate('newChat(); applyLanguage("en");');
  await wait('!document.querySelector("#welcome").hidden');
  assert.equal(await evaluate('document.querySelector("#welcome h1").textContent'), 'Choose a companion to start a chat');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await request('companions/' + first.id, 'PATCH', { gears: [presets[0]] });
  assert.equal((await request('chats/' + b.id)).chat.companionGears[first.id], 'short');
  assert.equal(workflows.lastDirectGearIds(true).default?.[first.id], undefined);
  await request('companions/' + first.id, 'PATCH', { gears: [] });
  assert.deepEqual((await request('chats/' + b.id)).chat.companionGears, {});
  assert.deepEqual(await evaluate('JSON.parse(sessionStorage.getItem("starport-test-console-errors") || "[]")'), []);
  assert.deepEqual(browser.errors, []);
});
