import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

test('the sidebar clocks follow the active conversation on desktop and mobile', {
  skip: !existsSync(edge), timeout: 90000
}, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'starport-sidebar-timer-'));
  const output = process.env.STARPORT_SIDEBAR_TIMER_SCREENSHOTS;
  if (output) await mkdir(output, { recursive: true });
  const browsers = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(folder, 'data'), muteAlerts: true,
    seedBuiltinWorkbenchCompanions: false,
    registry: { list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
      resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }), record() {} },
    implementations: { codex: async ({ emit, signal }) => {
      if (!signal.aborted) await Promise.race([gate, new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))]);
      emit({ type: 'replace', text: '隔离运行验收' });
    } }, mobileOptions: { scan: () => ({ lan: [{ name: 'Loopback', ip: '127.0.0.1' }] }), probe: async () => ({}) }
  });
  t.after(async () => {
    release();
    try {
      for (const browser of browsers.reverse()) await browser.close();
    } finally {
      try { await hub.close(); }
      finally { await rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  t.diagnostic('Isolated desktop port ' + port + ', temporary database ' + folder);
  const { store, workflows } = hub;
  const records = workflows.collaborationStore;
  const collabId = 'builtin_erwin_levi';
  const chats = ['资料整理', '审阅实验记录', '空闲对话'].map(title =>
    store.newChat({ title, workspace: folder, project_bound: true, world_visible: false }));
  const people = ['Claude', 'Sol', 'DeepSeek'].map((name, index) =>
    workflows.createCompanion({ name, avatar: name[0], provider: 'codex', gearVersion: 2,
      gears: [{ id: 'main', name: 'Standard', model: 'isolated-' + index }] }).id);
  const start = async (index, seconds) => {
    const chat = chats[index];
    const mount = records.saveMount(chat.id, { collabId, assignments: { erwin: people[0], levi: people[index + 1] } });
    const { run: id } = await workflows.runCollab(chat.id, { text: '请整理这份资料。', mountId: mount.id });
    const run = workflows.runs.get(id);
    const card = run.card.details.workflowRun;
    const step = await until(() => card.steps.find(step => step.companionId === people[0] && step.started && !step.queued),
      'shared lead started in ' + chat.title);
    const started = new Date(Date.now() - seconds * 1000).toISOString();
    const stepStarted = new Date(Date.parse(started) + 1000).toISOString();
    card.started = started;
    step.started = stepStarted;
    workflows.stepChanged(run);
    return { id, started, stepStarted };
  };

  const row = `.collab-architecture-row[data-collab-id="${collabId}"]`;
  const idle = '.collab-architecture-row[data-collab-id="builtin_all_hands"]';
  const q = JSON.stringify;
  const node = selector => `document.querySelector(${q(selector)})`;
  const name = row + ' .collab-architecture-select';
  const timer = row + ' .collab-architecture-time';
  const dot = row + ' .room-list-dot';
  const more = row + ' .collab-row-more';
  const time = node(timer) + '?.textContent';
  const startTime = node(timer + ' [data-live-since]') + '?.dataset.liveSince';
  const companion = index => `#sidebar-companion-list [data-companion-id="${people[index]}"]`;
  const companionTime = node(companion(0) + ' [data-live-since]') + '?.dataset.liveSince';
  const leftRunning = chat => node(`#groups .chat-row[data-chat-id="${chat.id}"] .chat-link.running`);
  const companionsIdle = `!${node('#sidebar-companion-list .room-member.running, #sidebar-companion-list [data-live-since]')}`;
  const sidebarIdle = `!${node(timer)} && !${node(dot)} && ${companionsIdle}`;
  const expectRun = (browser, run) => browser.wait(`${startTime} === ${q(run.started)} && ${companionTime} === ${q(run.stepStarted)} && !!${node(companion(0) + '.running .room-dot')}`);
  const afterPaint = browser => browser.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const open = async (browser, chat) => {
    await browser.evaluate(`openChat(${q(chat.id)})`);
    await afterPaint(browser);
  };
  const show = async (browser, chat) => {
    await browser.wait('globalThis.StarportWorkflows?.status === "ready" && state.loaded');
    // Save the phone's language choice so a delayed desktop sync cannot replace it.
    await browser.evaluate(`selectWorkbenchLanguage('zh'); StarportTheme.set('sea')`);
    await open(browser, chat);
    await browser.evaluate(`StarportAgentsRoom.showCollab(${q(collabId)})`);
    await browser.wait(`state.chat?.id === ${q(chat.id)} && ${node(row)}?.getClientRects().length > 0`);
  };
  const move = (browser, x, y) => browser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const style = (selector, property) => `getComputedStyle(${node(selector)}).${property}`;
  const box = selector => node(selector) + '.getBoundingClientRect().toJSON()';
  const shot = (browser, file) => output && browser.screenshot(join(output, file + '.png'));
  const renderAt = (browser, started, seconds) => browser.evaluate(`(() => {
    const now = Date.now;
    try {
      Date.now = () => Date.parse(${q(started)}) + ${seconds * 1000};
      StarportWorkflows.tick();
      return ${time};
    }
    finally { Date.now = now; }
  })()`);

  const desktop = await startEdge(join(folder, 'desktop'));
  browsers.push(desktop);
  await desktop.viewport(1440, 950);
  await desktop.call('Page.navigate', { url: origin });
  await show(desktop, chats[0]);
  assert.equal(await desktop.evaluate(`!${node(timer)} && !${node(dot)}`), true);
  const newer = await start(0, 222);
  await expectRun(desktop, newer);
  const beforeTick = await desktop.evaluate(time);
  await desktop.wait(`${time} !== ${q(beforeTick)}`);

  await t.test('hover covers only the dot and mouseleave restores it immediately', async () => {
    assert.equal(await desktop.evaluate(style(more, 'opacity')), '0');
    assert.equal(await desktop.evaluate(style(dot, 'visibility')), 'visible');
    assert.equal(await desktop.evaluate(style(timer, 'fontVariantNumeric')), 'tabular-nums');
    assert.equal(await desktop.evaluate(style(timer, 'whiteSpace')), 'nowrap');
    assert.equal(await desktop.evaluate(style(dot, 'width')), '6px');
    assert.equal(await desktop.evaluate(style(dot, 'height')), '6px');
    await renderAt(desktop, newer.started, 222);
    await shot(desktop, '01-desktop');
    const bounds = await desktop.evaluate(box(more));
    const dotBounds = await desktop.evaluate(box(dot));
    const timeBounds = await desktop.evaluate(box(timer));
    assert.equal(dotBounds.x + dotBounds.width / 2, bounds.x + bounds.width / 2);
    assert.ok(timeBounds.right <= dotBounds.left);
    await move(desktop, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    assert.equal(await desktop.evaluate(style(more, 'opacity')), '1');
    assert.equal(await desktop.evaluate(style(dot, 'visibility')), 'hidden');
    assert.equal(await desktop.evaluate(box(timer) + '.right'), timeBounds.right);
    await renderAt(desktop, newer.started, 222);
    await shot(desktop, '02-desktop-hover');
    await desktop.click(more);
    assert.deepEqual(await desktop.evaluate('[...document.querySelectorAll(".wf-menu button")].map(button => button.textContent)'),
      ['规则与参数', '编辑模板', '导出']);
    await desktop.escape();
    await desktop.evaluate('document.activeElement.blur()');
    await move(desktop, 420, 24);
    assert.equal(await desktop.evaluate(style(more, 'opacity')), '0');
    assert.equal(await desktop.evaluate(style(dot, 'visibility')), 'visible');
    const idleBounds = await desktop.evaluate(box(idle));
    await move(desktop, idleBounds.x + 10, idleBounds.y + 10);
    assert.equal(await desktop.evaluate(style(idle + ' .collab-row-more', 'opacity')), '1');
    assert.equal(await desktop.evaluate(`!${node(idle + ' .collab-architecture-time')} && !${node(idle + ' .room-list-dot')}`), true);
    await move(desktop, 420, 24);
  });

  const longName = '艾尔文和里维 · 长篇资料检索、独立分析与交叉复核协作架构';
  records.update(collabId, { name: longName });
  const older = await start(1, 3730);
  const checkLong = browser => browser.evaluate(`(() => {
    const row = ${node(row)}, button = ${node(name)}, label = button.firstElementChild;
    const clock = ${node(timer)}.getBoundingClientRect(), action = ${node(more)}.getBoundingClientRect();
    return button.title === ${q(longName)} && label.scrollWidth > label.clientWidth &&
      getComputedStyle(label).textOverflow === 'ellipsis' && label.getBoundingClientRect().right <= clock.left &&
      clock.right <= action.left && action.right <= row.getBoundingClientRect().right && row.scrollWidth <= row.clientWidth;
  })()`);
  await t.test('switching conversations isolates architecture, partner and timer while the left list stays global', async () => {
    await desktop.wait(`!!${leftRunning(chats[0])} && !!${leftRunning(chats[1])}`);
    await expectRun(desktop, newer);
    assert.equal(await desktop.evaluate(`!!${node(companion(1) + '.running .room-dot')} && !${node(companion(2) + '.running')}`), true);
    await open(desktop, chats[1]);
    await expectRun(desktop, older);
    await desktop.click('#tab-btn-companion');
    assert.equal(await desktop.evaluate(`!!${node(companion(0) + '.running .room-dot')}.getClientRects().length && !!${node(companion(2) + '.running .room-dot')} && !${node(companion(1) + '.running')}`), true);
    await open(desktop, chats[2]);
    assert.equal(await desktop.evaluate(companionsIdle), true);
    await desktop.click('#tab-btn-desks');
    assert.equal(await desktop.evaluate(sidebarIdle), true);
    assert.equal(await desktop.evaluate(`${node(name)}.getAttribute('aria-pressed')`), 'true');
    await desktop.click('#new-chat');
    await afterPaint(desktop);
    assert.equal(await desktop.evaluate(`!state.chat && ${sidebarIdle}`), true);
    assert.equal(await desktop.evaluate(`!!${leftRunning(chats[0])} && !!${leftRunning(chats[1])}`), true);
    await open(desktop, chats[0]);
    await expectRun(desktop, newer);
  });

  await t.test('the selected run survives reload, with an unclipped long timer', async () => {
    await desktop.evaluate("localStorage.setItem('starport-features-width', '220')");
    await desktop.call('Page.reload');
    await show(desktop, chats[1]);
    await expectRun(desktop, older);
    assert.ok(await desktop.evaluate(box('#features') + '.width <= 221'));
    assert.equal(await checkLong(desktop), true);
    // Read in the same tick, before the real one-second timer can repaint.
    assert.equal(await renderAt(desktop, older.started, 3730), '1:02:10');
    await shot(desktop, '03-long-name-narrow-220');
    await desktop.viewport(2560, 1440);
    await desktop.evaluate("document.documentElement.style.zoom = '75%'");
    assert.equal(await checkLong(desktop), true);
    await renderAt(desktop, older.started, 3730);
    await shot(desktop, '04-2560x1440-75-percent');
  });

  await t.test('the 390px touch workbench leaves room for the dot and menu', async () => {
    const admin = (endpoint, method, body) => fetch(origin + '/api/mobile/' + endpoint, {
      method, headers: { 'X-Hub-Token': hub.token }, body: body && JSON.stringify(body)
    });
    assert.equal((await admin('config', 'PATCH', { enabled: true })).status, 200);
    const mobile = 'http://127.0.0.1:' + hub.mobileServer.address().port;
    t.diagnostic('Isolated mobile port ' + hub.mobileServer.address().port);
    const { code } = await (await admin('pair-code', 'POST')).json();
    const { deviceToken } = await (await fetch(mobile + '/api/mobile/pair', { method: 'POST', body: JSON.stringify({ code }) })).json();
    const phone = await startEdge(join(folder, 'phone'));
    browsers.push(phone);
    await phone.viewport(390, 844, true);
    await phone.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await phone.call('Network.enable');
    await phone.call('Network.setCookie', { url: mobile, name: 'starport_device', value: deviceToken, httpOnly: true });
    await phone.call('Page.navigate', { url: mobile });
    await phone.wait("globalThis.StarportWorkflows?.status === 'ready' && state.loaded && !document.getElementById('mobile-boot')");
    await show(phone, chats[2]);
    assert.equal(await phone.evaluate(sidebarIdle), true);
    await open(phone, chats[1]);
    await expectRun(phone, older);
    assert.equal(await checkLong(phone), true);
    assert.equal(await phone.evaluate(style(more, 'opacity')), '1');
    assert.equal(await phone.evaluate(style(dot, 'visibility')), 'visible');
    assert.ok(await phone.evaluate(box(dot) + '.right <= ' + box(more) + '.left'));
    if (output) await phone.wait('!document.getElementById("mobile-boot")');
    await renderAt(phone, older.started, 3730);
    await shot(phone, '05-mobile-390');
  });

  workflows.stopRun(older.id);
  await until(() => !workflows.runs.has(older.id), 'older run stopped');
  await desktop.wait(sidebarIdle);
  assert.equal(await desktop.evaluate(`!!${leftRunning(chats[0])} && !${leftRunning(chats[1])}`), true);
  await open(desktop, chats[0]);
  await expectRun(desktop, newer);
  workflows.stopRun(newer.id);
  await desktop.wait(sidebarIdle);
});
