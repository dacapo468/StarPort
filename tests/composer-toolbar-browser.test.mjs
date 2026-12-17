import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('composer controls in isolated Edge', { skip: !existsSync(edge), timeout: 120000 }, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-composer-edge-'));
  const screenshots = process.env.STARPORT_COMPOSER_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const folderA = join(sandbox, 'A');
  const folderB = join(sandbox, 'B');
  const folderC = join(sandbox, 'C');
  await Promise.all([folderA, folderB, folderC].map(folder => mkdir(folder)));
  const finishRun = Promise.withResolvers();
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'),
    seedBuiltinWorkbenchCompanions: false, implementations: { codex: () => finishRun.promise }, registry: {
      list: async () => ['codex', 'claude', 'deepseek'].map(id => ({ ...PROVIDERS[id], installed: true, loggedIn: true })),
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }), models: async () => ({ source: 'manual' }), record() {}
    }
  });
  let browser;
  t.after(async () => {
    finishRun.resolve();
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  t.diagnostic('Isolated port ' + port + ' and data ' + sandbox);
  const origin = 'http://127.0.0.1:' + port;
  const { store, workflows } = hub;
  const projectA = store.workbench.create({ name: 'Project A', workspace: folderA });
  const projectB = store.workbench.create({ name: 'Project B', workspace: folderB });
  const chat = store.newChat({ project_id: projectA.id, project_bound: 1, world_visible: 0, title: 'Test chat', workspace: folderA });
  const inactiveChat = store.newChat({ project_id: projectB.id, project_bound: 1, world_visible: 0,
    title: 'Inactive chat', workspace: folderB });
  store.message(chat.id, 'assistant', 'codex', '这是用于检查消息头像与输入栏头像尺寸的回复。', 'complete',
    { replyAuthor: { name: 'Bo', avatar: '✦', avatarImage: 'claude.png' } });
  const long = 'WWWW Companion with a Very Long Name';
  const makePerson = (id, name, provider, avatarImage, count = 1) => workflows.createCompanion({
    name, provider, avatar: '✦', avatarImage, gearVersion: 2,
    gears: Array.from({ length: count }, (_, index) => ({
      id: index === 0 ? 'primary' : 'gear-' + index,
      name: index === 0 ? 'A very long gear name' : 'Review ' + index,
      provider, model: 'fixture-model-' + provider, ...(provider === 'deepseek' ? {service:'fixture-service'} : {})
    }))
  }, { id });
  const lead = makePerson('comp_lead', long, 'codex', 'chatgpt.png');
  const worker = makePerson('comp_worker', 'Bo', 'claude', 'claude.png');
  const scout = makePerson('comp_scout', 'Lin', 'codex', 'kimi.png');
  const reviewer = makePerson('comp_reviewer', 'An', 'codex', 'gemini.png');
  const deepseek = makePerson('comp_deepseek', '深度求索', 'deepseek', null);
  makePerson('comp_bottom', '衡', 'codex', null, 3);
  makePerson('comp_tall', '长档位列表', 'codex', null, 7);
  const teamPortraits = [lead, worker, scout].map(person => person.avatarImage);
  const request = async (path, method, body) => {
    const response = await fetch(origin + '/api' + path, {
      method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await response.json();
    assert.ok(response.ok, JSON.stringify(json));
    return json;
  };
  const state = await request('/workflows/state?surface=workbench');
  const team = state.collaborations.find(template => template.id === 'builtin_council');
  const empty = state.collaborations.find(template => template.id === 'builtin_review');
  const longTeam = '跨项目物理文献调研、独立复核与证据综合校验协作架构';
  await request('/collaborations/' + team.id, 'PATCH', { name: longTeam });
  const assignments = Object.fromEntries(team.roles.map((role, index) =>
    [role.id, [lead, worker, lead, scout, reviewer][index].id]));
  await request('/workbench/collab-preferences/' + team.id, 'PUT', { projectId: projectA.id, assignments });
  browser = await startEdge(join(sandbox, 'profile'));
  const { call, click, evaluate, wait, viewport, escape, screenshot } = browser;
  const q = JSON.stringify;
  const node = selector => 'document.querySelector(' + q(selector) + ')';
  const has = selector => '!!' + node(selector);
  const bounds = selector => evaluate(node(selector) + '.getBoundingClientRect().toJSON()');
  const picture = async filename => {
    if (!screenshots) return;
    const path = join(screenshots, filename);
    await screenshot(path);
    t.diagnostic(path);
  };
  const pickText = async (selector, name) => {
    const button = '[...document.querySelectorAll(' + q(selector) + ')].find(node => node.textContent.trim() === ' + q(name) + ')';
    await wait('!!' + button);
    await evaluate(button + '.click()');
  };
  const key = async (name, virtualKey) => {
    for (const type of ['keyDown', 'keyUp'])
      await call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: virtualKey });
  };
  const arch = id => '.collab-architecture-row[data-collab-id="' + id + '"]';
  const partner = '#composer-provider';
  const mode = '.room-mode-trigger';
  const modeMenu = '#room-mode-popover';
  const avatars = '#composer-participants .composer-avatars';
  const bar = '#composer-toolbar';
  const modeArrow = mode + ' .room-list-chevron';
  const removedSeatUI = '.collab-architecture-in-use, .collab-current-status, .collab-seat-duty, .collab-seat-shared';
  const seatSession = '#features.features-seat-session';
  const teamChoice = modeMenu + ' .room-mode-choice:has([data-choice-id="' + team.id + '"])';
  // The composer changes immediately, while the sidebar replaces its seats on
  // the next render. Wait for the selected row and the new seat content.
  const waitForSidebarSeats = (template, vacant = false) => {
    const firstSeat = '.collab-sidebar-seats .collab-sidebar-seat[data-role-id="' + template.roles[0].id + '"]';
    const readyContent = vacant
      ? '.collab-sidebar-seats:has(.collab-sidebar-hint) .collab-seat-picker.vacant'
      : firstSeat + ' .collab-seat-picker:not(.vacant)';
    return wait(has(arch(template.id) + '.active') + ' && ' + has(firstSeat) + ' && ' + has(readyContent));
  };
  const enterSeats = async (id = team.id) => {
    await click(mode);
    const action = modeMenu + ' .room-mode-choice:has([data-choice-id="' + id + '"]) .room-mode-seats';
    await wait(has(action));
    await click(action);
    await wait(has(seatSession) + ' && !' + node(modeMenu));
  };
  const portraits = selector => evaluate('[...document.querySelectorAll(' + q(selector + ' .room-avatar img') +
    ')].map(n => new URL(n.src).searchParams.get("name"))');
  const selectMode = async id => {
    if (await evaluate(has(modeMenu))) await escape();
    await click(mode);
    const item = modeMenu + ' [data-choice-id="' + id + '"]';
    await wait(has(item));
    await click(item);
    await wait('!' + node(modeMenu));
  };
  const settle = () => evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
  const choosePerson = async person => {
    await click(partner);
    const row = '#room-provider-popover [data-companion-id="' + person.id + '"]';
    await wait(has(row));
    await click(row + ' .gear-person-pick');
    await wait(node(partner) + '.title.startsWith(' + q(person.name) + ')');
  };
  const anchored = async () => {
    const controls = await Promise.all([bar, mode, modeArrow, '#composer-snippets', '.composer-context-slot'].map(bounds));
    return controls.map(({ right, top, height }) => [right, top, height]);
  };
  const assertSingleRow = async () => {
    const controls = await evaluate(`[...document.querySelectorAll(
      '#composer-toolbar :is(.provider-pill, #composer-participants, .composer-permission, .room-mode-trigger, .room-route-group, .composer-snippets, #context-indicator)'
    )].filter(node => node.offsetWidth).map(node => [node.id || node.className, node.getBoundingClientRect().toJSON()])`);
    const boundary = await bounds(bar);
    let priorRight = boundary.left;
    const center = controls[0][1].top + controls[0][1].height / 2;
    for (const [id, rect] of controls) {
      assert.ok(rect.left >= priorRight && rect.right <= boundary.right &&
        rect.top >= boundary.top && rect.bottom <= boundary.bottom, JSON.stringify({ id, rect, priorRight, boundary }));
      assert.ok(Math.abs(rect.top + rect.height / 2 - center) <= 0.5, id + ' centered on toolbar row');
      priorRight = rect.right;
    }
  };
  const assertAvatarSize = async (selector, size) => {
    const { width, height } = await bounds(selector);
    assert.deepEqual([width, height], [size, size], selector);
  };
  await viewport(1440, 930);
  await call('Page.navigate', { url: origin });
  await wait('globalThis.StarportWorkflows?.status === "ready" && typeof openChat === "function" && !!state.projects.length');
  await evaluate('applyLanguage("zh"); StarportTheme.set("sea"); openChat(' + q(chat.id) + ')');
  await wait('state.chat?.id === ' + q(chat.id) + ' && ' + has(mode));

  await t.test('partner gear menus align by top row, bottom row and viewport fallback', async () => {
    const menu = '#room-provider-popover';
    const gears = '.gear-actions-menu';
    const hover = async id => {
      const row = menu + ' [data-companion-id="' + id + '"]';
      await wait(has(row));
      const rect = await bounds(row);
      await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.left + 25, y: rect.top + rect.height / 2 });
      await wait(node(row + ' .gear-person-expand') + '.getAttribute("aria-expanded") === "true"');
      return bounds(row);
    };
    await click(partner);
    const top = await hover(lead.id);
    const list = await bounds(menu);
    assert.equal(list.left, (await bounds(partner)).left);
    assert.ok((await bounds(gears)).left >= list.right - 1);
    assert.equal((await bounds(gears + ' .gear-action-row')).top, top.top);
    await picture('01-gears-top-row.png');
    const bottom = await hover('comp_bottom');
    assert.ok(bottom.top - 6 + (await bounds(gears)).height > list.bottom);
    assert.equal((await bounds(gears + ' .gear-add')).bottom, bottom.bottom);
    await picture('02-gears-bottom-row.png');
    await escape();
    await escape();

    await viewport(1440, 345);
    await settle();
    await click(partner);
    // The short viewport clips the main list. Scroll the last fixture row into view first.
    const tall = menu + ' [data-companion-id="comp_tall"]';
    await wait(has(tall));
    await evaluate(node(tall) + '.scrollIntoView({ block: "nearest" })');
    const tallRow = await hover('comp_tall');
    const fallback = await bounds(gears);
    const clippedList = await bounds(menu);
    assert.ok(tallRow.top - 6 + fallback.height > clippedList.bottom);
    assert.ok(tallRow.bottom + 6 - fallback.height < 8);
    assert.equal(fallback.bottom, 345 - 8);
    assert.ok(fallback.top >= 8 && fallback.left >= clippedList.right - 1 && fallback.right <= 1440 - 8);
    await picture('03-gears-viewport-bottom.png');
    await escape();
    await escape();
    await viewport(1440, 930);
  });

  await t.test('short, long and permissionless partners keep the right controls anchored', async () => {
    assert.equal(await evaluate(has(bar + ' #workspace-button')), false);
    await choosePerson(worker);
    await settle();
    await assertSingleRow();
    const direct = await anchored();
    const short = await bounds(partner);
    const modeBox = await bounds(mode);
    const label = await bounds(mode + ' .room-mode-name');
    assert.ok(modeBox.width < 100);
    assert.ok((await bounds(modeArrow)).left - label.right <= 6);
    await assertAvatarSize('.composer-provider-avatar', 24);
    await assertAvatarSize('.message-header .room-avatar', 28);
    assert.ok(await evaluate('!$("#composer-permission").hidden'));
    await picture('04-desktop-short-partner.png');
    await choosePerson(lead);
    await settle();
    assert.ok((await bounds(partner)).width > short.width);
    assert.ok(await evaluate('$(".composer-provider-name").scrollWidth > $(".composer-provider-name").clientWidth'));
    assert.deepEqual(await anchored(), direct);
    await picture('05-desktop-long-partner.png');
    await choosePerson(deepseek);
    await settle();
    assert.ok(await evaluate('$("#composer-permission").hidden'));
    await assertAvatarSize('.composer-provider-avatar', 24);
    assert.equal(await evaluate('$(".composer-provider-avatar").textContent'), '✦');
    assert.deepEqual(await anchored(), direct);
    await choosePerson(lead);
  });

  await t.test('sidebar selection swaps permissions for deduplicated participants without moving the right controls', async () => {
    await evaluate('StarportAgentsRoom.showCollab(' + q(team.id) + ')');
    await wait(has(arch(team.id) + ' .collab-architecture-select'));
    const direct = await anchored();
    const directMode = await bounds(mode);
    await click(arch(team.id) + ' .collab-architecture-select');
    await wait(node('.room-mode-name') + '.textContent === ' + q(longTeam));
    await waitForSidebarSeats(team);
    assert.deepEqual(await anchored(), direct);
    assert.ok((await bounds(mode)).left < directMode.left);
    assert.equal(await evaluate('getComputedStyle($("#composer-provider")).display'), 'none');
    assert.equal(await evaluate('$("#composer-permission").hidden'), true);
    await assertAvatarSize(avatars + ' .room-avatar', 24);
    await assertSingleRow();
    assert.equal(await evaluate(has(removedSeatUI)), false);
    await picture('06-desktop-collaboration-sidebar.png');
    assert.deepEqual(await portraits(avatars), [...teamPortraits, reviewer.avatarImage]);
    await wait('[...document.querySelectorAll(' + q(avatars + ' img') + ')].every(img => img.naturalWidth > 0)');
    assert.deepEqual(await evaluate(`(() => {
      const nodes = [...document.querySelectorAll(${q(avatars + ' .room-avatar')})];
      const gaps = nodes.slice(1).map((n, i) => Math.round(n.getBoundingClientRect().left - nodes[i].getBoundingClientRect().right));
      const clean = nodes.every(n => {
        const s = getComputedStyle(n);
        return s.borderTopWidth === '0px' && s.backgroundColor === 'rgba(0, 0, 0, 0)';
      });
      return { gaps, clean };
    })()`), { gaps: [3, 3, 3], clean: true });
    assert.equal(await evaluate(has(avatars + ' .composer-avatars-more')), false);
    const roles = (await evaluate(node(avatars) + '.title')).split('\n');
    assert.equal(roles.length, 5);
    assert.equal(roles.filter(line => line.includes(long)).length, 2);
    assert.ok(roles.every(line => line.includes('A very long gear name')));
    const avatarTop = (await bounds(avatars)).top;
    assert.ok(await evaluate('$("#prompt").placeholder.includes(StarportWorkflows.collabName(StarportWorkflows.collaboration(' + q(team.id) + ')))'));
    await click(arch(empty.id) + ' .collab-architecture-select');
    await wait(node('.room-mode-name') + '.textContent === ' + q(empty.name));
    await waitForSidebarSeats(empty, true);
    assert.deepEqual(await anchored(), direct);
    assert.equal((await bounds(avatars)).top, avatarTop);
    assert.equal(await evaluate(has(removedSeatUI)), false);
    assert.ok(await evaluate('$(".collab-sidebar-hint").textContent.includes("为席位选好伙伴")'));
    assert.ok(await evaluate(`[...document.querySelectorAll('.collab-sidebar-seat')].every(seat =>
      seat.querySelector('.collab-seat-name').title !== seat.querySelector('.collab-seat-name').textContent
      && seat.querySelector('.collab-gear-button').disabled)`));
    await picture('06b-desktop-vacant-seats.png');
    assert.deepEqual(await portraits(avatars), []);
    assert.match(await evaluate('$(".collab-sidebar-seats").textContent'), /选择伙伴/);
    assert.equal(store.messages(chat.id).length, 1);
    assert.equal((await request('/workflows/state?surface=workbench')).collabMounts.length, 0);
    await selectMode(team.id);
    await wait(node('.room-mode-name') + '.textContent === ' + q(longTeam));
    await selectMode('chat');
    assert.equal(await evaluate('$("#composer-permission").hidden || !$("#composer-participants").hidden'), false);
  });

  await t.test('send mode previews align and the selected background covers both actions', async () => {
    await selectMode(team.id);
    await click(mode);
    await wait(has(teamChoice));
    const chatChoice = modeMenu + ' .room-mode-choice:has([data-choice-id="chat"])';
    assert.deepEqual(await portraits(chatChoice), [lead.avatarImage]);
    assert.deepEqual(await portraits(teamChoice), teamPortraits);
    assert.equal((await bounds(chatChoice + ' .composer-avatars')).left, (await bounds(teamChoice + ' .composer-avatars')).left);
    assert.equal(await evaluate('document.querySelectorAll(' + q(modeMenu + ' .room-mode-choice .room-list-check') + ').length'), 0);
    assert.equal(await evaluate(node(teamChoice + ' .room-list-name') + '.scrollWidth > ' + node(teamChoice + ' .room-list-name') + '.clientWidth'), true);
    assert.notEqual(await evaluate('getComputedStyle(' + node(teamChoice) + ').backgroundColor'), 'rgba(0, 0, 0, 0)');
    assert.equal(await evaluate('getComputedStyle(' + node(teamChoice + ' .room-list-option') + ').backgroundColor'), 'rgba(0, 0, 0, 0)');
    assert.equal(await evaluate('getComputedStyle(' + node(teamChoice + ' .room-mode-seats') + ').backgroundColor'), 'rgba(0, 0, 0, 0)');
    await assertAvatarSize(chatChoice + ' .composer-avatars .room-avatar', 17);
    await assertAvatarSize(teamChoice + ' .composer-avatars .room-avatar', 17);
    await picture('07-desktop-mode-previews.png');
    await click(chatChoice + ' .composer-avatars');
    await wait('!' + node(modeMenu) + ' && !$("#composer-permission").hidden');
  });

  await t.test('choosing a send architecture reveals its seats only in an open right rail', async () => {
    const tab = id => node(id) + '.getAttribute("aria-pressed") === "true"';
    const railOpen = node('#features-toggle') + '.getAttribute("aria-expanded") === "true"';
    await click('#tab-btn-companion');
    await selectMode(team.id);
    await wait(tab('#tab-btn-desks'));
    await waitForSidebarSeats(team);
    assert.equal(await evaluate('document.activeElement.id'), 'prompt');

    await evaluate('StarportAgentsRoom.showCollab(' + q(empty.id) + ')');
    await waitForSidebarSeats(empty, true);
    await selectMode(team.id);
    await waitForSidebarSeats(team);
    await selectMode(empty.id);
    await waitForSidebarSeats(empty, true);
    await selectMode('chat');
    assert.equal(await evaluate(tab('#tab-btn-desks') + ' && ' + has(arch(empty.id) + '.active')), true);

    // Side-by-side still counts as open in a narrow window with the left rail collapsed.
    await click('#sidebar-toggle');
    await viewport(820, 930);
    await wait('innerWidth === 820 && !featuresDrawerMode() && ' + railOpen);
    await click('#tab-btn-companion');
    await selectMode(team.id);
    await waitForSidebarSeats(team);
    await click('#tab-btn-companion');
    await click('#features-toggle');
    await wait('!(' + railOpen + ')');
    await selectMode(empty.id);
    assert.equal(await evaluate('!(' + railOpen + ') && ' + tab('#tab-btn-companion')), true);
    assert.equal(await evaluate('StarportWorkflows.sidebarCollabId()'), team.id);

    await viewport(1440, 930);
    await wait('innerWidth === 1440');
    await click('#sidebar-toggle');
    await click('#features-toggle');
    await wait(railOpen);
    await evaluate('openChat(' + q(inactiveChat.id) + ')');
    await wait('state.chat?.id === ' + q(inactiveChat.id));
    await evaluate('openChat(' + q(chat.id) + ')');
    await wait('state.chat?.id === ' + q(chat.id) + ' && ' + node('.room-mode-name') + '.textContent === ' + q(empty.name));
    assert.equal(await evaluate(tab('#tab-btn-companion')), true);
    await selectMode('chat');
  });

  await t.test('temporary seats overlay a closed rail and restore an already open rail', async () => {
    await click('#tab-btn-companion');
    await click('#features-toggle');
    await wait(has('.app-shell.features-closed'));
    const conversation = await bounds('#conversation');
    await enterSeats();
    assert.deepEqual(await bounds('#conversation'), conversation);
    assert.equal(await evaluate('getComputedStyle($("#features")).position'), 'fixed');
    assert.equal(await evaluate('$("#features-toggle").getAttribute("aria-expanded")'), 'false');
    assert.equal(await evaluate('document.activeElement.closest(".collab-architecture-row").dataset.collabId'), team.id);
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 150 });
    assert.ok(await evaluate(has(seatSession)));
    assert.equal(await evaluate(has(removedSeatUI)), false);
    await picture('08-desktop-temporary-seats.png');
    await escape();
    await wait('!' + node(seatSession));
    assert.deepEqual(await bounds('#conversation'), conversation);
    assert.equal(await evaluate('document.activeElement.className.includes("room-mode-trigger")'), true);
    await enterSeats();
    await click('#features-seat-done');
    assert.equal(await evaluate(has(seatSession)), false);
    assert.ok(await evaluate(has('.app-shell.features-closed')));
    await enterSeats();
    await click('#features-close');
    assert.ok(await evaluate('!(' + has(seatSession) + ') && ' + has('.app-shell.features-closed')));

    await click('#features-toggle');
    const openConversation = await bounds('#conversation');
    await click(mode);
    await wait(has(teamChoice));
    await key('ArrowRight', 39);
    assert.equal(await evaluate('document.activeElement.className'), 'room-mode-seats');
    await key('Enter', 13);
    await wait('!' + node(modeMenu) + ' && ' + has(arch(team.id) + '.active'));
    assert.deepEqual(await bounds('#conversation'), openConversation);
    await click('#features-seat-done');
    assert.equal(await evaluate('$("#tab-btn-companion").getAttribute("aria-pressed")'), 'true');
    await evaluate('StarportAgentsRoom.showCollab(' + q(empty.id) + ')');
    await enterSeats();
    await escape();
    assert.equal(await evaluate('$("#tab-btn-desks").getAttribute("aria-pressed")'), 'true');
    assert.ok(await evaluate(has(arch(empty.id) + '.active')));
    assert.equal(await evaluate(has(removedSeatUI)), false);
    assert.deepEqual(await bounds('#conversation'), openConversation);
    await enterSeats();
    await click('#features-toggle');
    assert.ok(await evaluate('!(' + has(seatSession) + ') && ' + has('.app-shell.features-closed')));
    await enterSeats();
    await click('#features-toggle');
    assert.ok(await evaluate('!(' + has(seatSession) + ') && !(' + has('.app-shell.features-closed') + ')'));
    await click('#features-toggle');
  });

  await t.test('folder tab and project menu use the correct tool ownership and retain the global toolbox', async () => {
    const panel = '#mounted-folders-popover';
    const toolTab = panel + ' [data-folder-tab="tools"]';
    const toolProject = parent => parent + ' .external-tools-scope';
    const openFolders = async target => {
      await click('.chat-more[data-chat-id="' + target.id + '"]');
      await pickText('#chat-actions-menu button', '工作文件夹');
      await wait(has(panel + '.centered:not([hidden])'));
    };
    const chooseFolder = async path => {
      await wait(has('#folder-dialog[open]'));
      await click('#folder-dialog [aria-label="编辑路径"]');
      await evaluate('$("#folder-path").value = ' + q(path) + '; $(".folder-path-form").requestSubmit()');
      await wait('!$("#folder-choose").disabled && $("#folder-selection").title === ' + q(path));
      await click('#folder-choose');
      await wait('!$("#folder-dialog").open && !' + node(panel) + '.hidden');
    };
    await openFolders(chat);
    await picture('09-sidebar-chat-folders.png');
    await click(toolTab);
    await wait(node(toolProject(panel)) + '?.textContent.includes(' + q(folderA) + ')');
    await picture('10-sidebar-chat-project-tools.png');
    await pickText(panel + ' .external-tool-scopes button', '全局工具箱');
    await wait(node(panel + ' h3') + '?.textContent === "全局工具箱"');
    await escape();

    await openFolders(inactiveChat);
    await click(toolTab);
    await wait(node(toolProject(panel)) + '?.textContent.includes(' + q(folderB) + ')');
    await click(panel + ' [data-folder-tab="folders"]');
    await click(panel + ' .wf-add');
    await chooseFolder(folderC);
    assert.ok(await evaluate(node(panel) + '.textContent.includes("Inactive chat")'));
    assert.equal((await request('/chats/' + inactiveChat.id)).chat.workspaces.includes(folderC), true);
    await click(panel + ' .wf-row.is-primary .wf-main');
    await chooseFolder(folderA);
    assert.equal((await request('/chats/' + inactiveChat.id)).chat.workspace, folderA);
    await click(toolTab);
    await wait(node(toolProject(panel)) + '?.textContent.includes(' + q(folderA) + ')');
    assert.equal(await evaluate('state.chat.id'), chat.id);
    assert.equal(await evaluate('state.chat.workspace'), folderA);
    await escape();

    await openFolders(chat);
    await click(panel + ' .wf-row.is-primary .wf-main');
    await chooseFolder(folderB);
    assert.equal((await request('/chats/' + chat.id)).chat.workspace, folderB);
    await click(toolTab);
    await wait(node(toolProject(panel)) + '?.textContent.includes(' + q(folderB) + ')');
    assert.ok(await evaluate(node(toolProject(panel)) + '.textContent.includes("Project B")'));
    await escape();

    await click('.group-heading[data-group-id="' + projectA.id + '"] .group-actions [aria-haspopup]');
    await pickText('.chat-actions-menu button', '文件夹与工具');
    await wait(has(panel + ':not([hidden]) .wf-row.is-primary'));
    assert.ok(await evaluate(node(panel + ' .wf-main') + '.title.includes(' + q(folderA) + ')'));
    await escape();
    for (const project of [projectA, projectB]) {
      await click('.group-heading[data-group-id="' + project.id + '"] .group-actions [aria-haspopup]');
      await pickText('.chat-actions-menu button', '文件夹与工具');
      await click(toolTab);
      await wait(node(toolProject(panel)) + '?.textContent.includes(' + q(project.workspace) + ')');
      if (project === projectB) await picture('11-project-menu-tools.png');
      await escape();
      await wait(node(panel) + '.hidden');
    }
  });

  await t.test('narrow layout keeps control positions, seat action and attachment alignment', async () => {
    await wait('$("#toast").hidden');
    await selectMode('chat');
    for (const width of [510, 390]) {
      await viewport(width, 820);
      await wait('innerWidth === ' + width + ' && visualViewport.width === ' + width);
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await wait(has(mode));
      if (width === 390) await wait('$("#features").getBoundingClientRect().left >= innerWidth - 1');
      const direct = await anchored();
      await assertSingleRow();
      if (width === 510) await picture('510-direct-toolbar.png');
      await selectMode(team.id);
      assert.equal(await evaluate('$("#features-toggle").getAttribute("aria-expanded")'), 'false');
      assert.deepEqual(await anchored(), direct);
      await assertSingleRow();
      if (width === 390) await picture('390-collaboration-toolbar.png');
      await click(mode);
      await wait(has(teamChoice + ' .room-mode-seats'));
      assert.equal(await evaluate('getComputedStyle(' + node(teamChoice + ' .room-mode-seats') + ').opacity'), '1');
      assert.ok((await bounds(teamChoice)).right < width);
      await picture(width + '-mode-previews.png');
      const conversation = await bounds('#conversation');
      await click(teamChoice + ' .room-mode-seats');
      await wait(has(seatSession));
      await wait('Math.abs($("#features").getBoundingClientRect().right - innerWidth) < 1');
      assert.ok((await bounds('#features-close')).right <= width);
      assert.deepEqual(await bounds('#conversation'), conversation);
      await picture(width + '-temporary-seats.png');
      if (width === 390) await escape();
      else await click('#features-seat-done');
      await wait('$("#features").getBoundingClientRect().left >= innerWidth - 1');
      if (width === 390) {
        await click('#features-toggle');
        await click('#tab-btn-companion');
        // The drawer backdrop intercepts pointer input to the composer.
        await evaluate(node(mode) + '.focus({ preventScroll: true })');
        await key('ArrowDown', 40);
        await wait(has(modeMenu));
        await key('Enter', 13);
        await waitForSidebarSeats(team);
        assert.equal(await evaluate('$("#tab-btn-desks").getAttribute("aria-pressed")'), 'true');
        assert.equal(await evaluate('$("#features-toggle").getAttribute("aria-expanded")'), 'true');
        await click('#features-close');
        await wait('$("#features").getBoundingClientRect().left >= innerWidth - 1');
      }
      await selectMode('chat');
    }
    await click(partner);
    const partnerMenu = '#room-provider-popover';
    await wait(has(partnerMenu));
    const partnerBounds = await bounds(partnerMenu);
    await click(partnerMenu + ' .gear-person-expand');
    const gearBounds = await bounds('.gear-actions-menu');
    assert.deepEqual(await bounds(partnerMenu), partnerBounds);
    assert.ok(gearBounds.left >= 0 && gearBounds.right <= 390);
    await escape();
    await escape();
    const image = await request('/attachments', 'POST', { name: 'photo.png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJxkAAAAASUVORK5CYII=' });
    const folder = await request('/attachments/folder', 'POST', { path: folderB });
    const filename = 'A document with a name that spans at most two lines.txt';
    const file = await request('/attachments', 'POST', { name: filename, data: 'aGVsbG8=' });
    await evaluate('for (const row of ' + q([folder, file, image, folder, image]) + ') StarportComposer.attach(row)');
    const cards = '#composer-attachments .attachment-chip';
    await wait(has(cards));
    assert.equal((await bounds(cards)).left, (await bounds('#prompt')).left);
    assert.ok((await bounds(cards)).left > (await bounds('#add-context')).right);
    assert.ok(await evaluate(node(cards + ' .attachment-open') + '.title.includes(' + q(folderB) + ')'));
    assert.equal(await evaluate('new Set([...document.querySelectorAll(' + q(cards) + ')].map(n => n.offsetHeight)).size'), 1);
    assert.equal(await evaluate('new Set([...document.querySelectorAll(' + q(cards) + ')].map(n => n.offsetTop)).size'), 1);
    assert.ok(await evaluate('$(".composer-attachment-strip").scrollWidth > $(".composer-attachment-strip").clientWidth'));
    await picture('12-narrow-attachments.png');
    await viewport(1440, 930);
    await wait('innerWidth === 1440');
    await picture('13-desktop-attachments.png');
    await evaluate(node(cards + ' .attachment-remove') + '.click()');
    assert.ok(await evaluate(node(cards + ' .attachment-name') + '.textContent === ' + q(filename)));
  });

  await t.test('all four themes fit one row in five viewport widths', async () => {
    for (const theme of ['sea', 'deep-space', 'port', 'light']) {
      await evaluate('StarportTheme.set(' + q(theme) + ')');
      for (const width of [1440, 950, 650, 510, 390]) {
        await viewport(width, 930);
        await settle();
        await assertSingleRow();
        const direct = await anchored();
        await selectMode(team.id);
        await settle();
        await assertSingleRow();
        assert.deepEqual(await anchored(), direct, theme + '/' + width);
        await selectMode(empty.id);
        await assertSingleRow();
        assert.deepEqual(await anchored(), direct, theme + '/' + width);
        await selectMode('chat');
      }
    }
    await viewport(1440, 930);
    await evaluate('StarportTheme.set("sea")');
  });

  await t.test('mentions share the left portraits and immediately replace direct permissions', async () => {
    await evaluate('StarportComposer.clear()');
    const current = '.room-main-toggle';
    const permission = '#composer-permission';
    const oneWay = '.room-one-way';
    const input = async value => {
      await evaluate('$("#prompt").value = ' + q(value) + '; $("#prompt").dispatchEvent(new Event("input", {bubbles:true}))');
      await settle();
    };
    const permissionName = await evaluate(node(permission) + '.textContent');
    const mentioned = [worker, scout, reviewer, deepseek];
    const mentions = mentioned.map(person => '@' + person.name).join(' ');
    for (const width of [1440, 390]) {
      await viewport(width, 850);
      for (const theme of ['sea', 'deep-space', 'light']) {
        await evaluate('StarportTheme.set(' + q(theme) + ')');
        await settle();
        const portraitLeft = (await bounds('.composer-provider-avatar')).left;
        const right = (await bounds('#context-indicator')).right;
        const shot = state => picture(width + '-' + theme + '-' + state + '.png');
        await assertSingleRow();
        await shot('direct');
        await selectMode(team.id);
        assert.equal((await bounds(avatars + ' .room-avatar')).left, portraitLeft);
        await assertSingleRow();
        await shot('collab');
        await selectMode('chat');

        await click(permission);
        await wait(has('.permission-menu'));
        await input('@' + worker.name + ' 请检查');
        assert.equal(await evaluate(has('.permission-menu')), false);
        assert.equal(await evaluate(node(permission) + '.hidden'), true);
        assert.equal(await evaluate(node(partner) + '.hidden'), true);
        assert.equal(await evaluate(node(avatars) + '.getAttribute("aria-label")'), worker.name);
        assert.equal(await evaluate(node(avatars) + '.title'), worker.name);
        assert.equal((await bounds(avatars + ' .room-avatar')).left, portraitLeft);
        await assertAvatarSize(avatars + ' .room-avatar', 24);
        await assertSingleRow();
        await shot('mention-one');

        await input(mentions + ' 请检查');
        assert.deepEqual(await portraits(avatars), [worker, scout, reviewer].map(person => person.avatarImage));
        assert.equal(await evaluate('document.querySelectorAll(' + q(avatars + ' .room-avatar') + ').length'), 4);
        assert.equal(await evaluate(node(avatars) + '.getAttribute("aria-label")'), mentioned.map(p => p.name).join('、'));
        assert.equal((await bounds('#context-indicator')).right, right);
        await assertSingleRow();
        await shot('mention-four');

        await input('@' + worker.name + ' 请检查');
        await click(current);
        assert.equal(await evaluate(node(current) + '.getAttribute("aria-pressed")'), 'true');
        assert.deepEqual(await portraits(avatars), [worker.avatarImage, lead.avatarImage]);
        assert.equal(await evaluate(node(avatars) + '.title'), [worker.name, lead.name].join('、'));
        await click(oneWay);
        assert.equal(await evaluate(node(oneWay) + '.getAttribute("aria-pressed")'), 'true');
        await click(oneWay);
        await assertSingleRow();
        await shot('mention-current');
        await click(current);
        assert.equal(await evaluate(node(current) + '.getAttribute("aria-pressed")'), 'false');

        await input('@Unlisted');
        assert.equal(await evaluate(node(permission) + '.hidden'), false);
        assert.equal(await evaluate(node(permission) + '.textContent'), permissionName);
        assert.equal(await evaluate('$("#composer-participants").hidden'), true);
        await input('');
      }
    }
    await viewport(1440, 930);
    await evaluate('StarportTheme.set("sea")');
  });

  await t.test('selecting the next-send mode preserves the current run and queued architecture', async () => {
    const run = await hub.runner.start(chat.id, 'Fixture active turn');
    try {
      hub.runner.enqueue(chat.id, { text: 'Fixture queued collaboration', clientId: 'composer-queue', collab: { collabId: team.id } });
      const before = store.queue.snapshot(chat.id);
      await wait('state.run?.id === ' + q(run.id));
      await enterSeats(empty.id);
      await wait(node('.room-mode-name') + '.textContent === ' + q(empty.name));
      await waitForSidebarSeats(empty, true);
      await escape();
      assert.deepEqual(store.queue.snapshot(chat.id), before);
      assert.equal(hub.runner.state(chat.id)?.id, run.id);
      assert.equal(workflows.runs.size, 0);
      await hub.runner.stop(chat.id);
    } finally {
      finishRun.resolve();
    }
  });

  await t.test('a seat edited in the temporary panel refreshes the two participant previews', async () => {
    await enterSeats();
    const role = team.roles.at(-1);
    const picker = '.collab-sidebar-seat[data-role-id="' + role.id + '"] .collab-seat-picker';
    await click(picker);
    const pickLead = '#collab-seat-popover .room-list-option:has(img[src$="chatgpt.png"])';
    await wait(has(pickLead));
    await click(pickLead);
    await wait(node(picker) + '.textContent.includes(' + q(long) + ') && !' + node(avatars + ' .composer-avatars-more'));
    await click('#features-seat-done');
    await click(mode);
    await wait(has(teamChoice));
    assert.deepEqual(await portraits(teamChoice), teamPortraits);
    assert.equal(await evaluate(has(teamChoice + ' .composer-avatars-more')), false);
    const saved = (await request('/workflows/state?surface=workbench')).collabMounts.find(row => row.collabId === team.id);
    assert.equal(saved.assignments[role.id], lead.id);
    await escape();
  });

  await t.test('participant avatars expand up to eight, shrink on narrow screens and open interactive collab and mention lists', async () => {
    const extraA = makePerson('comp_qwen', '千问', 'codex', 'qwen.png');
    const extraB = makePerson('comp_glm', '智谱', 'codex', 'glm.png');
    const extraC = makePerson('comp_grok', 'Grok', 'codex', 'grok.png');
    const refreshState = await request('/workflows/state?surface=workbench');
    assert.ok(refreshState.companions.length >= 10);
    await evaluate('StarportWorkflows.load()');
    await wait('StarportWorkflows.companions().length >= 10');
    await selectMode('chat');
    await viewport(1440, 930);
    await settle();

    const trigger = '#composer-participants .composer-participants-trigger';
    const popover = '#composer-participants-popover';
    const moreBadge = avatars + ' .composer-avatars-more';
    const input = async value => {
      await evaluate('$("#prompt").value = ' + q(value) + '; $("#prompt").dispatchEvent(new Event("input", {bubbles:true}))');
      await settle();
    };
    const ten = [worker, scout, reviewer, deepseek, extraA, extraB, extraC, lead,
      { id: 'comp_bottom', name: '衡' }, { id: 'comp_tall', name: '长档位列表' }];

    // 5 and 8 mentions show all avatars without +N on desktop
    await input(ten.slice(0, 5).map(p => '@' + p.name).join(' ') + ' 检查');
    assert.equal(await evaluate('document.querySelectorAll(' + q(avatars + ' .room-avatar') + ').length'), 5);
    assert.equal(await evaluate(has(moreBadge)), false);
    await assertSingleRow();

    await input(ten.slice(0, 8).map(p => '@' + p.name).join(' ') + ' 检查');
    assert.equal(await evaluate('document.querySelectorAll(' + q(avatars + ' .room-avatar') + ').length'), 8);
    assert.equal(await evaluate(has(moreBadge)), false);
    await assertSingleRow();

    // 10 mentions cap at 8 avatars + 24x24 borderless soft-fill +2 dot on desktop
    await input(ten.map(p => '@' + p.name).join(' ') + ' 检查');
    assert.equal(await evaluate('document.querySelectorAll(' + q(avatars + ' .room-avatar') + ').length'), 8);
    assert.equal(await evaluate(node(moreBadge) + '?.textContent'), '+2');
    for (const theme of ['sea', 'light', 'port', 'deep-space']) {
      await evaluate('StarportTheme.set(' + q(theme) + ')');
      await settle();
      const badgeMetrics = await evaluate(`(() => {
        const n = document.querySelector(${q(moreBadge)});
        const r = n.getBoundingClientRect();
        const s = getComputedStyle(n);
        return { width: Math.round(r.width), height: Math.round(r.height), border: s.borderTopWidth, bg: s.backgroundColor };
      })()`);
      assert.equal(badgeMetrics.width, 24, theme);
      assert.equal(badgeMetrics.height, 24, theme);
      assert.equal(badgeMetrics.border, '0px', theme);
      assert.notEqual(badgeMetrics.bg, 'rgba(0, 0, 0, 0)', theme);
    }
    await evaluate('StarportTheme.set("sea")');
    await settle();

    // Narrow 390px shrinks dynamically and restores 8 + +2 on desktop
    await viewport(390, 850);
    await wait('innerWidth === 390');
    await settle();
    await assertSingleRow();
    const narrowCount = await evaluate('document.querySelectorAll(' + q(avatars + ' .room-avatar') + ').length');
    assert.ok(narrowCount >= 2 && narrowCount < 8, 'narrow count ' + narrowCount);
    assert.equal(await evaluate(node(moreBadge) + '?.textContent'), '+' + (10 - narrowCount));

    await viewport(1440, 930);
    await wait('innerWidth === 1440');
    await settle();
    assert.equal(await evaluate('document.querySelectorAll(' + q(avatars + ' .room-avatar') + ').length'), 8);
    assert.equal(await evaluate(node(moreBadge) + '?.textContent'), '+2');

    // Click avatar group in @ mention mode -> opens upward list with all 10, Direct tag, and live × removal
    await click(trigger);
    await wait(has(popover));
    const popBox = await bounds(popover);
    const trigBox = await bounds(trigger);
    assert.ok(popBox.bottom <= trigBox.top, 'opens above trigger');
    assert.equal(await evaluate('document.querySelectorAll("#composer-participants-popover .participants-popover-row").length'), 10);
    assert.ok(await evaluate('document.querySelector("#composer-participants-popover [data-companion-id=\\"comp_lead\\"] .participants-popover-role")?.textContent === "主对话"'));

    await click('#composer-participants-popover [data-companion-id="comp_tall"] .participants-popover-remove');
    await settle();
    assert.equal(await evaluate(has(popover)), true);
    assert.equal(await evaluate('document.querySelectorAll("#composer-participants-popover .participants-popover-row").length'), 9);
    assert.equal(await evaluate(node(moreBadge) + '?.textContent'), '+1');

    await click('#composer-participants-popover [data-companion-id="comp_bottom"] .participants-popover-remove');
    await settle();
    assert.equal(await evaluate(has(popover)), true);
    assert.equal(await evaluate('document.querySelectorAll("#composer-participants-popover .participants-popover-row").length'), 8);
    assert.equal(await evaluate(has(moreBadge)), false);

    await escape();
    await wait('!' + node(popover));
    assert.equal(await evaluate('document.activeElement?.classList.contains("composer-participants-trigger")'), true);

    // Removing the last remaining @ mention from the popover closes it and returns to chat mode
    await input('@' + worker.name + ' 单人点名');
    await click(trigger);
    await wait(has(popover));
    await click('#composer-participants-popover .participants-popover-remove');
    await wait('!' + node(popover));
    assert.equal(await evaluate('$("#composer-participants").hidden && !$("#composer-provider").hidden'), true);

    // Collaboration mode popover lists assigned seats and jumps to seat configuration
    await input('');
    await selectMode(team.id);
    await settle();
    await click(trigger);
    await wait(has(popover));
    assert.equal(await evaluate('document.querySelectorAll("#composer-participants-popover .participants-popover-row").length'), team.roles.length);
    assert.equal(await evaluate('document.querySelector("#composer-participants-popover .participants-popover-seats span")?.textContent'), '调整席位');
    const targetRole = team.roles[1].id;
    await click('#composer-participants-popover [data-role-id="' + targetRole + '"]');
    await wait(has(seatSession) + ' && !' + node(popover));
    assert.equal(await evaluate('document.activeElement?.closest(".collab-sidebar-seat")?.dataset.roleId'), targetRole);
    await escape();
    await wait('!' + node(seatSession));
    assert.equal(await evaluate('document.activeElement?.classList.contains("composer-participants-trigger")'), true);

    await selectMode('chat');
  });
});
