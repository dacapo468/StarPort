import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { BOND_LEVELS } from '../public/world/engine/bond-pack.js';

const source = readFileSync(new URL('../public/agents-room.js', import.meta.url), 'utf8')
  .replace('return Object.assign(Room, {', 'return Object.assign(Room, { runningChatCompanionId, renderSidebarGears, gearActionsMenu, chooseRoomGear, rememberedGear, sidebarListBounds, sidebarCompanionRow,');
const claude = { id: 'claude', name: 'Claude', provider: 'claude',
  gears: [{ id: 'agy', provider: 'antigravity' }, { id: 'old' }] };
const gemini = { id: 'gemini', name: 'Gemini', provider: 'antigravity' };
const codex = { id: 'codex', name: 'Codex', provider: 'codex' };

test('sidebar work clocks format the selected conversation’s partner status', () => {
  const { room, state, context, W } = sidebarFixture();
  state.chat = { id: 'active' };
  const workflows = readFileSync(new URL('../public/workflows.js', import.meta.url), 'utf8');
  const i18n = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
  runInNewContext(i18n, context);
  runInNewContext(readFileSync(new URL('../public/workbench-translations.js', import.meta.url), 'utf8'),context);
  const from = '2026-12-08T12:00:00Z';
  let now = Date.parse(from) + 59_000;
  context.Date = { parse: Date.parse, now: () => now };
  const clocks = [];
  context.document.querySelectorAll = () => clocks;
  const elapsed = runInNewContext(
    `const { el } = StarportUI;
    const tr = StarportI18n.t;
    ${workflows.slice(workflows.indexOf('  const elapsedSeconds'), workflows.indexOf('  function daysText'))}
    ${workflows.slice(workflows.indexOf('  const compactClocks'), workflows.indexOf('  // --- conversations'))}
    ({ liveSince, tick });`, context);
  W.liveSince = elapsed.liveSince;
  const runs = [];
  W.runningForChat = chatId => { assert.equal(chatId, state.chat.id); return runs; };
  W.companionWork = (_id, work) => { assert.equal(work, runs); return { started: from }; };
  const render = (c, outsideRoom) => room.sidebarCompanionRow(c, { gear: {} }, { activeId: c.id, mentionedIds: new Set(), outsideRoom });
  const longName = { ...claude, name: 'A companion with a long name' };
  const inside = render(longName, false);
  const outside = render(gemini, true);
  const insideSide = inside.children[1], outsideSide = outside.children[1];
  const insideStatus = insideSide.children[0], outsideStatus = outsideSide.children[0];
  const insideClock = insideStatus.children[2], outsideClock = outsideStatus.children[2];
  const workflowClock = elapsed.liveSince(from, '已 {duration}');
  const architectureClock = elapsed.liveSince(from, '', {});
  clocks.push(insideClock, outsideClock, workflowClock, architectureClock);
  assert.equal(inside.children[0].children[1].children[0].title, longName.name);
  assert.equal(outside['data-companion-id'], gemini.id);
  assert.equal(insideStatus.children[1].text, 'Working');
  assert.equal(outsideStatus.children[1].text, 'Working');
  assert.equal(insideClock.textContent, '0:59');
  assert.equal(insideSide.title, 'Working · 59s');
  assert.equal(outsideSide.title, 'Working · 59s');

  now += 1_000;
  elapsed.tick();
  assert.equal(insideClock.textContent, '1:00');
  assert.equal(outsideSide.title, 'Working · 1m 0s');
  assert.equal(workflowClock.textContent, 'Running 1m 0s');
  context.StarportI18n.setLanguage('zh');
  elapsed.tick();
  assert.equal(workflowClock.textContent, '已 1 分 0 秒');
  context.StarportI18n.setLanguage('en');

  now = Date.parse(from) + 3_602_000;
  elapsed.tick();
  assert.equal(outsideClock.textContent, '1:00:02');
  assert.equal(outsideSide.title, 'Working · 1h 0m 2s');
  for (const [seconds, text] of [[7, '0:07'], [222, '3:42'], [3599, '59:59'], [3600, '1:00:00'], [3730, '1:02:10']]) {
    now = Date.parse(from) + seconds * 1000;
    elapsed.tick();
    assert.equal(architectureClock.textContent, text);
  }
});

test('companion list limits use a complete first row, content and panel height', () => {
  const { room } = sidebarFixture();
  const panel = { clientHeight: 800 };
  let first = { getBoundingClientRect: () => ({ bottom: 109.5 }) };
  const list = { scrollHeight: 500, scrollTop: 40, getBoundingClientRect: () => ({ top: 100 }),
    querySelector: () => first };
  const bounds = () => Object.values(room.sidebarListBounds(panel, list));
  assert.deepEqual(bounds(), [50, 500]);
  panel.clientHeight = 400;
  assert.deepEqual(bounds(), [50, 288]);
  panel.clientHeight = 40;
  assert.deepEqual(bounds(), [50, 50]);
  first = null;
  list.scrollHeight = 0;
  assert.deepEqual(bounds(), [36, 36]);
});

function sidebarFixture(companions = [claude, gemini, codex]) {
  const state = { chat: null, selected: 'claude', providerPermissions: {}, options: {} };
  const events = [], notices = [];
  const provider = { id: 'codex', nativeAutoReview: false };
  const find = (node, predicate) => predicate(node) ? node :
    node.children?.map(child => find(child, predicate)).find(Boolean);
  const el = (tag, attrs = {}, children = []) => ({
    tag, ...attrs, dataset: {}, style: {},
    children: (Array.isArray(children) ? children : [children]).filter(Boolean),
    append(...nodes) { this.children.push(...nodes); },
    getBoundingClientRect: () => ({ left: 900, top: 120, bottom: 148, width: 180 }),
    isConnected: true,
    addEventListener() {}, setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name] ?? null; },
    removeAttribute(name) { delete this[name]; },
    closest(selector) { return selector === '[hidden]' && bondPanel.hidden ? bondPanel : null; },
    focus() { context.document.activeElement = this; },
    contains(node) { return !!find(this, child => child === node); },
    querySelector(selector) {
      if (selector === 'details') return find(this, node => node.tag === 'details');
      if (['.companion-bond-breakdown', '.companion-bond-stages'].includes(selector)) return find(this, node => node.class === selector.slice(1));
      if (selector.startsWith('#') && selector !== '#companion-gear-error') return find(this, node => node.id === selector.slice(1));
      if (selector === 'button:not(:disabled)') return find(this, node => node.tag === 'button' && !node.disabled);
      if (selector === '[aria-pressed="true"]:not(:disabled)') return find(this, node => node['aria-pressed'] === 'true' && !node.disabled);
      if (selector === '#companion-gear-error') return find(this, node => node.id === 'companion-gear-error');
      return null;
    },
    replaceChildren(...children) { this.children = children.filter(Boolean); }
  });
  const gears = el('div'), bondPanel = el('section');
  const bonds = new Map();
  const dialog = el('dialog');
  dialog.listeners = [];
  dialog.addEventListener = (type, handler, { signal }) => dialog.listeners.push({ type, handler, signal });
  dialog.close = () => { dialog.open = false; dialog.onclose?.(); dialog.onclose = null; };
  const data = {
    partialProviderPermissions: true,
    deskFields: { codex: [
      { key: 'permissionMode', label: '权限', type: 'select',
        choices: ['read-only', 'ask', 'auto-review', 'full-access'].map(value => ({ value, label: value })) },
      { key: 'fastMode', label: '快速模式', type: 'checkbox', default: false }
    ] },
    permissionDefaults: { codex: { permissionMode: 'ask', sandbox: 'workspace-write' } }
  };
  const W = {
    status: 'ready', data, PROVIDER_LABELS: { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' },
    companions: () => companions, companion: id => companions.find(c => c.id === id),
    effectiveCompanion: id => companions.find(c => c.id === id), roomConfigOf: () => ({}),
    bondOf: id => bonds.get(id),
    receiveBond({ companionId, bond }) {
      if (bond) bonds.set(companionId, bond);
      room.renderSidebarBond(companionId);
    },
    call: async (path, method, patch) => {
      events.push([path, method, { ...patch }]);
      if (path.endsWith('/config')) {
        const config = { ...patch, gearTemporary: false };
        return { config, companion: config };
      }
      return patch;
    }
  };
  const context = {
    workbenchRosterPath: id => !id || id === 'default' ? '/workbench/roster' : '/workbench/projects/' + encodeURIComponent(id),
    state, StarportWorkflows: W, viewRevision: 0, draftKey: () => state.chat?.id || 'new',
    StarportUI: { el, icon: () => null, avatar: () => el('span'), effortName: value => value,
      iconButton: (_icon, title, onclick, className) => el('button', { title, onclick, class: className }),
      confirmDialog: confirm => { events.push(['confirm', confirm]); }, requireGearSupport() {}, verifyGearList() {},
      showDialog({ title, body, onclose }) {
        dialog.onclose?.();
        const shell = el('div', {}, body);
        dialog.title = title;
        dialog.open = true;
        dialog.onclose = onclose;
        dialog.replaceChildren(shell);
        dialog.focus();
        return { dialog, shell };
      },
      isCurrentDialog: shell => dialog.open && dialog.children[0] === shell,
      closeDialog: () => dialog.close(),
      fastModeDescription: () => '可能消耗更多额度',
      optionSwitch: (label, attrs) => el('input', { ...attrs, type: 'checkbox', 'aria-label': label }),
      field: (label, control) => el('label', { label }, control) },
    document: { readyState: 'loading', addEventListener() {},
      getElementById: id => id === 'companion-gears' ? gears : id === 'companion-sidebar-bond' ? bondPanel : null },
    window: { innerWidth: 1280, innerHeight: 700, addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, opts: () => ({}), AbortController, queueMicrotask, renderFeatures() {},
    toast: message => notices.push(message),
    provider: id => id === provider.id ? provider : undefined,
    currentId: () => state.queueTarget?.provider || state.chat?.provider || state.selected,
    activeQueueTarget: () => state.queueTarget,
    api: async (path, method, body) => {
      events.push([path, method, JSON.parse(JSON.stringify(body || {}))]);
      return path.endsWith('/companion') ? { chatCompanions: body.companionId ? { [state.chat.id]: body.companionId } : {} } : {};
    },
    switchProvider: async id => {
      events.push(['switch', id]);
      if (state.chat) state.chat.provider = id;
      else state.selected = id;
    }
  };
  const room = runInNewContext(source, context);
  return { room, state, events, notices, provider, el, data, W, bondPanel, bonds, context, dialog,
    gears, find, element: className => find(gears, node => node.class?.split(' ').includes(className)) };
}

const sampleBond = { level: 2, stageName: '熟络', points: 383, levelStartPoints: 100, nextLevelPoints: 400, revision: 1,
  todayPoints: 61, dailyCap: 70, todayBuckets: { cowork: 35, presence: 9, interaction: 17, minigame: 0 },
  coWorkCount: 12, presenceMinutes: 45, interactionCount: 8, minigameCount: 2,
  callUser: '搭档', unlocks: [{ key: 'first_cowork', kind: 'milestone' }] };
const read = node => typeof node === 'string' ? node :
  [node.textContent ?? node.text ?? '', ...node.children.map(read)].join(' ');
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the compact bond button opens a separate guide with current values, rules and milestones', async () => {
  const { room, bondPanel, bonds, events, dialog, context } = sidebarFixture();
  bonds.set(gemini.id, sampleBond);
  room.renderSidebarBond(gemini.id, true);
  const [trigger] = bondPanel.children;
  assert.equal(trigger.tag, 'button');
  assert.equal(trigger.type, 'button');
  assert.equal(trigger['aria-haspopup'], 'dialog');
  assert.equal(bondPanel.querySelector('details'), undefined);
  assert.equal(bondPanel.querySelector('.companion-bond-breakdown'), undefined);
  assert.match(read(trigger), /羁绊明细.*Lv\.2 熟络.*383\/400.*今日 61\/70/);
  const nameplate = trigger.children[0].children[0];
  assert.equal(nameplate.class, 'companion-nameplate');
  assert.deepEqual(Array.from(nameplate.children, child => child.text), [gemini.name]);
  trigger.focus();
  trigger.onclick({ currentTarget: trigger });
  assert.equal(dialog.title, 'Gemini · 羁绊明细');
  assert.match(read(dialog), /距 Lv\.3 默契 还差 17 点.*今日还可获得 9 点/);
  assert.match(read(dialog), /共事\s+35.*陪伴\s+9.*互动\s+17.*小游戏\s+0/);
  assert.match(read(dialog), /累计共事 12 次 · 陪伴 45 分钟/);
  assert.match(read(dialog), /每位伙伴每日最多获得 70 点.*单聊共事 \+8，协作步骤 \+10/);
  assert.match(read(dialog), /第一次共事\s+\+15\s+已达成/);
  assert.match(read(dialog), /累计共事 50 次\s+\+40\s+未达成/);
  const levels = dialog.querySelector('.companion-bond-stages').children;
  assert.deepEqual(Array.from(levels, row => row.children[2].children[0].text), BOND_LEVELS.map(level => level.points + ' 点'));
  assert.equal(levels[1]['aria-current'], 'step');
  assert.equal(events[0][0], '/intimacy/companions/gemini');
  await settle();
  assert.match(read(dialog), /暂时无法读取回忆图鉴/);
  dialog.close();
  await settle();
  assert.equal(context.document.activeElement, trigger);
  assert.ok(dialog.listeners.every(({ signal }) => signal.aborted));
});

test('live bond updates retain side button, focused tab and active panel scroll', async () => {
  const { room, bondPanel, bonds, dialog, context } = sidebarFixture();
  bonds.set(gemini.id, sampleBond);
  room.renderSidebarBond(gemini.id, true);
  const [trigger] = bondPanel.children;
  trigger.onclick({ currentTarget: trigger });
  const first = dialog.querySelector('#companion-bond-tab-0');
  const memories = dialog.querySelector('#companion-bond-tab-1');
  const panel = dialog.querySelector('#companion-bond-panel-1');
  first.onkeydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(context.document.activeElement, memories);
  assert.equal(panel.hidden, false);
  panel.scrollTop = 55;
  bonds.set(gemini.id, { ...sampleBond, level: 5, points: 2200, nextLevelPoints: null, todayPoints: 70 });
  room.renderSidebarBond(gemini.id, false, { keepsakeCatalogVersion: 1,
    keepsakes: [{ companionId: gemini.id, name: '星光留影' }, { companionId: claude.id, name: '其他伙伴' }] });
  assert.equal(bondPanel.children[0], trigger);
  assert.match(read(trigger), /2200 · 已满级.*今日 70\/70/);
  assert.match(read(dialog), /已达最高羁绊阶段 · 点数可继续累积.*今日已达上限/);
  bonds.set(gemini.id, { ...sampleBond, level: 5, points: 9_999_999, nextLevelPoints: null, todayPoints: 70 });
  room.renderSidebarBond(gemini.id, false, { keepsakeCatalogVersion: 1,
    keepsakes: [{ companionId: gemini.id, name: '星光留影' }, { companionId: claude.id, name: '其他伙伴' }] });
  assert.match(read(dialog), /已达最高羁绊阶段 · 点数已达上限/);
  assert.match(read(panel), /星光留影/);
  assert.doesNotMatch(read(panel), /其他伙伴/);
  assert.equal(memories['aria-selected'], 'true');
  assert.equal(context.document.activeElement, memories);
  assert.equal(panel.scrollTop, 55);
  room.renderSidebarBond(gemini.id, false, { deleted: true });
  assert.equal(bondPanel.hidden, true);
  assert.equal(dialog.open, false);
  await settle();
});

test('the first selection fills missing buckets once and opening always requests details', async () => {
  const { room, context, events, bondPanel, bonds } = sidebarFixture();
  const detail = Promise.withResolvers();
  context.api = path => { events.push(path); return detail.promise; };
  room.renderSidebarBond(gemini.id, true);
  room.renderSidebarBond(gemini.id, true);
  assert.deepEqual(events, ['/intimacy/companions/gemini']);
  const [trigger] = bondPanel.children;
  trigger.onclick({ currentTarget: trigger });
  assert.deepEqual(events, ['/intimacy/companions/gemini', '/intimacy/companions/gemini']);
  detail.resolve({ bond: sampleBond, keepsakes: [] });
  await settle();
  assert.equal(bonds.get(gemini.id).todayBuckets.cowork, 35);
  assert.equal(bondPanel.children[0], trigger);
});

test('responses from replaced or closed views are discarded; SSE wins over an older response', async () => {
  const { room, bondPanel, bonds, context, dialog } = sidebarFixture();
  const requests = [];
  context.api = () => {
    const request = Promise.withResolvers();
    requests.push(request);
    return request.promise;
  };
  for (const id of [gemini.id, claude.id]) {
    bonds.set(id, sampleBond);
    room.renderSidebarBond(id, true);
    const [trigger] = bondPanel.children;
    trigger.onclick({ currentTarget: trigger });
  }
  requests[0].resolve({ bond: { ...sampleBond, points: 399, revision: 2 }, keepsakes: [{ name: '旧数据' }] });
  await settle();
  assert.equal(bonds.get(gemini.id).points, 383);
  assert.equal(dialog.title, 'Claude · 羁绊明细');
  assert.doesNotMatch(read(dialog), /399|旧数据/);
  bonds.set(claude.id, { ...sampleBond, points: 390, revision: 3 });
  room.renderSidebarBond(claude.id);
  requests[1].resolve({ bond: { ...sampleBond, points: 387, revision: 2 }, keepsakes: [{ name: '合拍' }] });
  await settle();
  assert.match(read(dialog), /390 \/ 400.*合拍/);

  const [trigger] = bondPanel.children;
  trigger.onclick({ currentTarget: trigger });
  dialog.close();
  requests[2].resolve({ bond: { ...sampleBond, points: 391, revision: 4 } });
  await settle();
  assert.equal(bonds.get(claude.id).points, 390);
  assert.equal(dialog.open, false);
});



test('the portrait name keeps a single line and long labels truncate at the available width', () => {
  const css = readFileSync(new URL('../public/agents-room.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.companion-portrait-caption/);
  assert.match(css, /\.companion-nameplate > \*[^{]*\{[^}]*min-width: 0[^}]*text-overflow: ellipsis[^}]*white-space: nowrap/);
});

test('switching to a tool without a companion detaches the chat before switching', async () => {
  const { room, state, events } = sidebarFixture();
  state.chat = { id: 'chat', provider: 'claude' };
  room.worldMeta.chatCompanions.chat = claude.id;
  await room.selectProviderOrCompanion('codebuddy');
  assert.deepEqual(events, [
    ['/workbench/chats/chat/companion', 'POST', { companionId: null }],
    ['switch', 'codebuddy']
  ]);
  assert.equal(Object.hasOwn(room.worldMeta.chatCompanions, 'chat'), false);
  assert.equal(room.activeCompanion(), null);
  assert.equal(room.activeCompanionPillText({ name: 'CodeBuddy' }), 'CodeBuddy');
});

test('switching to a tool without a companion clears the draft companion', async () => {
  const { room, events } = sidebarFixture();
  await room.selectCompanion(claude);
  assert.equal(room.activeCompanion().id, claude.id);
  await room.selectProviderOrCompanion('codebuddy');
  assert.deepEqual(events, [['switch', 'codebuddy']]);
  assert.equal(room.activeCompanion(), null);
});

test('replies and running indicators keep the bound companion across default and preset channels', () => {
  const { room, state } = sidebarFixture();
  state.chat = { id: 'chat', provider: 'antigravity' };
  room.worldMeta.chatCompanions.chat = claude.id;
  state.run = { provider: 'antigravity' };
  state.queueTarget = { provider: 'claude', companionId: claude.id };
  assert.equal(room.activeCompanion().id, claude.id);
  assert.equal(room.runningChatCompanionId(), claude.id);
  assert.equal(room.replyCompanion('antigravity').id, claude.id);
  assert.equal(room.replyCompanion('claude').id, claude.id);
  assert.equal(room.replyCompanion('codex').id, codex.id);

  const cross = { ...claude, provider: 'antigravity', defaultProvider: 'claude' };
  const crossRoom = sidebarFixture([cross, gemini]);
  crossRoom.state.chat = { id: 'chat', provider: 'antigravity' };
  crossRoom.room.worldMeta.chatCompanions.chat = claude.id;
  assert.equal(crossRoom.room.replyCompanion('claude').id, claude.id);
});

test('runtime identities distinguish a specific companion, no companion and a legacy missing ID', () => {
  const cross = { ...claude, provider: 'antigravity', defaultProvider: 'claude' };
  const { room, state } = sidebarFixture([cross, gemini]);
  state.chat = { id: 'chat', provider: 'antigravity' };
  room.worldMeta.chatCompanions.chat = cross.id;
  state.run = { provider: 'antigravity', companionId: gemini.id };
  assert.equal(room.runningChatCompanionId(), gemini.id);
  state.run.companionId = null;
  assert.equal(room.runningChatCompanionId(), null);
  delete state.run.companionId;
  assert.equal(room.runningChatCompanionId(), cross.id);
  delete room.worldMeta.chatCompanions.chat;
  assert.equal(room.runningChatCompanionId(), gemini.id);
});

test('right sidebar always offers a single gear trigger, including zero and one gear', () => {
  const gear = { id: 'only', name: '星'.repeat(48), provider: 'codex', model: 'gpt-5' };
  const base = { ...codex, gearVersion: 2, gears: [] };
  const { room, element, gears } = sidebarFixture([base]);
  for (const options of [[], [gear], [gear, { ...gear, id: 'next', name: 'Second' }]]) {
    base.gears = options;
    room.renderSidebarGears(base, { members: [base] });
    const trigger = element('companion-gear-list-trigger');
    assert.equal(trigger.tag, 'button');
    assert.equal(!!trigger.disabled, false);
    assert.equal(trigger['aria-expanded'], 'false');
    assert.equal(trigger.title, options[0]?.name || '请选择模型');
    assert.doesNotMatch(read(gears), /gpt-5|调整|权限/);
    assert.equal(gears.children[0].children.filter(child => child.tag === 'button').length, 1);
  }
});

test('shared gear menu keeps editing, adding, selection and deletion independent', async () => {
  const gear = { id: 'sol', name: 'Sol', model: 'gpt-5', effort: 'high', provider: 'codex' };
  const base = { ...codex, gearVersion: 2, gears: [gear] };
  const { room, events, find } = sidebarFixture([base]);
  room.openGearDialog = (person, id) => events.push(['editor', person.id, id]);
  const menu = room.gearActionsMenu(base, gear.id, () => {});
  const byClass = (root, name) => find(root, node => node.class === name);
  const pick = byClass(menu, 'gear-pick');
  assert.equal(pick['aria-pressed'], 'true');
  assert.equal(pick.title, 'Sol');
  assert.match(read(pick), /Codex · gpt-5 · 思考 high/);
  byClass(menu, 'gear-edit').onclick();
  byClass(menu, 'gear-add').onclick();
  assert.deepEqual(events, [['editor', base.id, gear.id], ['editor', base.id, null]]);
  byClass(menu, 'gear-remove').onclick();
  assert.equal(events.length, 3);
  assert.equal(events[2][0], 'confirm');
  assert.match(events[2][1].text, /请选择模型/);
  await events[2][1].action();
  const [path, method, payload] = events[3];
  assert.equal(path, '/companions/' + base.id);
  assert.equal(method, 'PATCH');
  assert.equal(payload.gears.length, 0);
  assert.equal(payload.expectedGears, base.gears);
  for (const size of [0, 7]) {
    const gears = Array.from({ length: size }, (_, i) => ({ ...gear, id: String(i) }));
    const next = room.gearActionsMenu({ ...base, gears }, null, () => {});
    assert.equal(byClass(next, 'gear-rows').children.length, size);
    assert.equal(byClass(next, 'gear-add').disabled, size === 7);
  }
});

test('partner quick choice uses the remembered ID for its room, with first and empty fallbacks', () => {
  const gears = ['first', 'same-model'].map(id => ({ id, name: id, provider: 'codex', model: 'gpt-5' }));
  const base = { ...codex, gearVersion: 2, gears };
  const { room, data } = sidebarFixture([base]);
  data.lastDirectGearIds = { default: { codex: 'same-model' }, lab: { codex: 'removed' } };
  assert.equal(room.rememberedGear(base)?.id, 'same-model');
  assert.equal(room.rememberedGear(base, 'lab')?.id, 'same-model');
  assert.equal(room.rememberedGear(base, 'new-room')?.id, 'same-model');
  assert.equal(room.rememberedGear({ ...base, gears: [] }), undefined);
  data.lastDirectGearIds = {};
  assert.equal(room.rememberedGear(base, 'new-room')?.id, 'first');
});

test('a later draft choice persists after an earlier save and keeps its exact gear ID', async () => {
  const gears = ['one', 'two'].map(id => ({ id, name: id, model: 'same', provider: 'codex' }));
  const base = { ...codex, gearVersion: 2, gears };
  const { room, context } = sidebarFixture([base]);
  const pending = Promise.withResolvers();
  const writes = [];
  context.api = async (path, method, body) => {
    assert.equal(path, '/workbench/direct-gear');
    assert.equal(method, 'POST');
    writes.push(body.gearId);
    if (writes.length === 1) await pending.promise;
    return { lastDirectGearIds: { default: { codex: body.gearId } } };
  };
  const first = room.chooseRoomGear(base, 'one');
  await settle();
  const second = room.chooseRoomGear(base, 'two');
  assert.equal(room.pendingGearChoice(), second);
  pending.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(writes, ['one', 'two']);
  assert.equal(room.activeCompanion().gearId, 'two');
  assert.equal(room.pendingGearChoice(), null);
});

test('picking a cross-provider gear switches the draft and remembers its exact ID', async () => {
  const gears = [
    { id: 'native', name: 'Claude', provider: 'claude', model: 'sonnet' },
    { id: 'agy', name: 'AGY', provider: 'antigravity', model: 'agy-sonnet' }
  ];
  const base = { ...claude, gearVersion: 2, gearId: 'native', gears };
  const { room, state, events } = sidebarFixture([base]);
  const menu = room.gearActionsMenu(base, 'native', () => {});
  menu.children[0].children.find(row => row['data-gear-id'] === 'agy').children[0].onclick();
  await settle();
  assert.deepEqual(events[0], ['/workbench/direct-gear', 'POST', { companionId: 'claude', gearId: 'agy' }]);
  assert.equal(state.selected, 'antigravity');
  assert.equal(room.activeCompanion().id, base.id);
});

test('restored DeepSeek conversations send the service and gear shown on the composer', async () => {
  const gears = ['remote', 'desktop'].map(id => ({ id, name: id, provider: 'deepseek', model: 'same', effort: 'high', service: id }));
  const base = { id: 'person', name: 'Partner', gearVersion: 2, gears, provider: 'deepseek' };
  const { room, state, context, W, notices } = sidebarFixture([base]);
  let selected = 'desktop';
  const current = () => ({ ...base, gearId: selected, model: 'same', effort: 'high', service: selected });
  W.effectiveCompanion = current;
  const tool = { id: 'deepseek', installed: true };
  const stale = { model: 'same', effort: 'high', provider: 'remote' };
  state.chat = { id: 'existing', provider: tool.id, companionGears: { person: 'desktop' }, options: { deepseek: { ...stale, provider: 'desktop' } } };
  room.worldMeta.chatCompanions.existing = base.id;
  const input = { value: 'send' };
  let serverOptions = { ...stale, provider: 'desktop' };
  const posted = [];
  Object.assign(context, { opts: () => state.chat.options.deepseek, provider: () => tool, currentProvider: () => tool,
    saveOptions() {}, queueSave: patch => { serverOptions = { ...patch.options }; },
    StarportWorkRequests: { has: () => false, post: async (_api, path, body) => {
      posted.push([path, body.gearId, serverOptions.provider]); return {};
    } }, StarportAgentsRoom: room, coverOpen: false, viewRevision: 0, saveChain: Promise.resolve(),
    liveSync: {}, refresh: async () => {}, renderRun() {}, stickConversationToBottom() {},
    draftKey: () => 'draft', $: () => input });
  context.liveSync.reconcile = async () => {};
  runInNewContext(readFileSync(new URL('../public/app-send.js', import.meta.url), 'utf8'), context);
  assert.equal(room.activeCompanionPillText(tool), 'Partner desktop');
  await context.sendMessage('send', { preserveDraft: true });
  assert.deepEqual(notices, []);
  assert.deepEqual(posted, [['/chats/existing/messages', 'desktop', 'desktop']]);
  // Reopening a stale chat snapshot must reapply this gear even with the same companion/gear identity.
  state.chat.options.deepseek = { ...stale };
  serverOptions = { ...stale };
  room.reconcileActiveCompanionOptions();
  assert.equal(serverOptions.provider, 'remote');
  const frozen = context.snapshotChatTarget(state.chat.id);
  assert.equal(frozen.companion.gearId, 'desktop');
  assert.equal(frozen.options.provider, 'desktop');

  context.api = async (_path, _method, { gearId }) => {
    selected = gearId;
    serverOptions = { ...stale, provider: gearId };
    return { chatCompanions: { existing: base.id }, chat: { ...state.chat, companionGears: { person: gearId }, options: { deepseek: serverOptions } } };
  };
  const menu = room.gearActionsMenu(base, selected, () => {});
  menu.children[0].children[0].children[0].onclick();
  assert.equal(await room.pendingGearChoice(), true);
  assert.equal(room.activeCompanionPillText(tool), 'Partner remote');
  await context.sendMessage('send', { preserveDraft: true });
  assert.deepEqual(posted.at(-1), ['/chats/existing/messages', 'remote', 'remote']);
});
