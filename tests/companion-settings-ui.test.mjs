import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/room-companions.js', import.meta.url), 'utf8');

test('workbench companion settings have one global edit path', () => {
  assert.doesNotMatch(source, /openRosterManager|scope === 'room'|本项目伙伴设定/);
});

function companionDialogEnv({ gearSupport = true, apiImpl, BroadcastChannel, onWorkflowCall = async () => ({}) } = {}) {
  const all = node => [node, ...(node.children || []).flatMap(all)];
  class Node {
    constructor(tag) {
      this.tag = tag;
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attrs = {};
      this.dataset = {};
      this.value = '';
      this.className = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
    }
    append(...nodes) {
      for (const node of nodes.filter(n => n != null && n !== false)) {
        this.children.push(node);
        if (typeof node === 'object') node.parent = this;
      }
    }
    prepend(...nodes) {
      const items = nodes.filter(n => n != null && n !== false);
      for (const node of items) {
        if (typeof node === 'object') {
          if (node.parent) node.parent.children = node.parent.children.filter(c => c !== node);
          node.parent = this;
        }
      }
      this.children.unshift(...items);
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    setAttribute(key, value) {
      this.attrs[key] = String(value);
      if (key.startsWith('data-')) this.dataset[key.slice(5)] = String(value);
    }
    getAttribute(key) {
      return this.attrs[key];
    }
    addEventListener(type, fn) {
      this['_on_' + type] = fn;
    }
    focus() {
      document.activeElement = this;
    }
    remove() {
      this.parent.children = this.parent.children.filter(node => node !== this);
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      this._on_close?.();
    }
    get options() {
      return this.children.filter(n => n.tag === 'option');
    }
    get selectedOptions() {
      const explicit = this.options.filter(n => n.selected);
      return explicit.length ? explicit : this.options.filter(n => n.value === this.value);
    }
    querySelector(selector) {
      return all(this).find(n => selector.includes('type=submit') ? n.attrs?.type === 'submit' : n.tag === selector);
    }
    querySelectorAll(selector) {
      return all(this).filter(n => n.tag === selector);
    }
    get isConnected() {
      return all(body).includes(this);
    }
  }
  const body = new Node('body');
  let catalogTick, catalogNow=Date.now();
  const CatalogDate=class extends Date {static now(){return catalogNow;}};
  const document = {
    body,
    activeElement: null,
    createElement: tag => new Node(tag),
    createTextNode: text => ({ tag: '#text', textContent: text }),
    addEventListener() {},
    dispatchEvent() {},
    querySelector: selector => body.querySelector(selector),
    getElementById: id => all(body).find(node => node.attrs?.id === id)
  };
  const context = vm.createContext({
    document,
    location: { hostname: '127.0.0.1' },
    window: { addEventListener() {} },
    state: {
      providers: [{ id: 'antigravity', installed: true }, { id: 'codex', installed: true }],
      chat: { id: 'c1', workspace: 'D:\\DeletedWorkspace' },
      workspace: 'D:\\StarPort',
      messages: [],
      chats: []
    },
    Date: CatalogDate,
    URLSearchParams,
    structuredClone,
    crypto: webcrypto,
    setTimeout,
    clearTimeout,
    setInterval: callback=>{catalogTick=callback;return 1;},
    clearInterval: ()=>{catalogTick=null;},
    queueMicrotask,
    CustomEvent,
    BroadcastChannel,
    localStorage: { getItem: () => 'zh', setItem() {} },
    toast() {},
    workbenchRosterPath: id => !id || id === 'default' ? '/workbench/roster' : '/workbench/projects/' + encodeURIComponent(id),
    api: apiImpl
  });
  for (const file of ['i18n','workbench-translations','workshop-portrait']) vm.runInContext(readFileSync(new URL('../public/'+file+'.js', import.meta.url), 'utf8'), context);
  context.StarportI18n.setLanguage('zh');
  vm.runInContext(readFileSync(new URL('../public/provider-catalog.js', import.meta.url), 'utf8'), context);
  vm.runInContext(readFileSync(new URL('../public/ui-kit.js', import.meta.url), 'utf8'), context);
  context.StarportWorkflows = {
    status: 'ready',
    PROVIDER_LABELS: context.StarportUI.PROVIDER_LABELS,
    data: { ...(gearSupport ? { companionGears: true, equalCompanionGears: true, crossProviderGears: true } : {}), mounts: [], deskFields: { antigravity: [] } },
    companions: () => [],
    memoryOf: () => ({ read: true, propose: false }),
    call: onWorkflowCall
  };
  context.StarportAgentsRoom = {
    roomInfo: () => ({ groupId: 'g', title: '科研', members: [] }),
    currentGroupId: () => 'g',
    currentRoom: () => ({ groupId: 'g', title: '科研', members: [] }),
    roomMounts: () => [],
    modelLine: () => '',
    toggleMention: () => {}
  };
  vm.runInContext(source, context);
  return { context, body, all, advanceCatalog(ms){catalogNow+=ms;catalogTick?.();} };
}

function openFirstGear(env, companion) {
  companion.gears ??= [{
    id: 'default', name: '默认档', provider: companion.provider, model: companion.model, effort: companion.effort
  }];
  env.context.StarportAgentsRoom.openCompanionConfig(companion, { initialTab: 'gears', worldMeta: {} });
  const nodes = () => env.all(env.body);
  const entry = nodes().find(n => n.className === 'companion-gear-manager-entry');
  const details = entry.children[0];
  details.open = true;
  details.ontoggle();
  return nodes().find(n => n.className === 'companion-gear-fields');
}

test('companion settings recover from unavailable or stale Antigravity catalogs, fallback on missing workspace, and save Gemini 4 Carbon', async () => {
  const requests = [];
  const saved = [];
  let mode = 'unavailable';
  let releasePending = null;
  const carbonCatalog = {
    source: 'native',
    models: [
      { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
      { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
      { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)' },
      { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' }
    ],
    effort: {
      source: 'cli',
      choices: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'Extra high' },
        { value: 'max', label: 'Max' }
      ]
    }
  };
  const env = companionDialogEnv({
    apiImpl: async path => {
      requests.push(path);
      if (!path.includes('/models?')) return {};
      if (path.includes('workspace=D%3A%5CDeletedWorkspace')) throw Object.assign(new Error('工作目录不存在'), { status: 400 });
      if (mode === 'unavailable') return { models: [], source: 'unavailable' };
      if (mode === 'stale') return { source: 'native', models: [{ id: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' }] };
      if (mode === 'slow') {
        await new Promise(resolve => { releasePending = resolve; });
        return carbonCatalog;
      }
      return carbonCatalog;
    },
    onWorkflowCall: async (path, method, payload) => {
      saved.push({ path, method, payload: JSON.parse(JSON.stringify(payload)) });
      return {};
    }
  });

  const existing = {
    id: 'c_62780ec3902d',
    name: '游戏狂想者',
    avatar: '🎮',
    role: '玩法设计',
    persona: '',
    provider: 'antigravity',
    model: 'gemini-4-argon-high',
    effort: 'high',
    options: {}
  };

  // 1. Missing chat workspace falls back to workspace='' and unavailable catalog is NOT cached forever.
  openFirstGear(env, existing);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(requests.some(r => r === '/providers/antigravity/models?workspace=&preferCache=1'));

  const dialogNodes = () => env.all(env.body);
  const modelField = dialogNodes().find(
    n => n.className === 'room-field' && env.all(n).some(c => c.tag === 'button' && c.textContent === '刷新列表')
  );
  assert.equal(modelField.tag, 'div', 'multi-control model field must not use <label> and steal focus from custom input');

  // 2. Reopening when stale catalog is returned, then clicking 刷新列表 sends refresh=1 and loads Gemini 4 Carbon.
  mode = 'stale';
  openFirstGear(env, existing);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requests.filter(r => r === '/providers/antigravity/models?workspace=&preferCache=1&refresh=1').length, 1,
    'reopening retries the unavailable catalog immediately, including the fallback workspace');
  const gearFields = dialogNodes().find(n => n.className === 'companion-gear-fields');
  const selectsBefore = env.all(gearFields).filter(n => n.tag === 'select');
  const modelSelect = selectsBefore[1];
  assert.equal(modelSelect.options.some(o => o.value === 'gemini-4-carbon-high'), false);

  mode = 'slow';
  const refreshButton = dialogNodes().find(n => n.tag === 'button' && n.textContent === '刷新列表');
  const refreshDone = refreshButton.onclick();
  assert.equal(refreshButton.disabled, true);
  assert.equal(refreshButton.textContent, '正在读取…');
  assert.match(modelSelect.options[0].textContent, /gemini-4-argon-high（正在读取模型列表…）/);

  await new Promise(resolve => setImmediate(resolve));
  releasePending();
  await refreshDone;
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(requests.some(r => r === '/providers/antigravity/models?workspace=&preferCache=1&refresh=1'));
  assert.deepEqual(
    modelSelect.options.map(o => o.value),
    ['', 'gemini-4-carbon-medium', 'gemini-4-carbon-high', 'gemini-4-carbon-low', 'gemini-4-argon-high', '__custom__']
  );

  // 3. Selecting Gemini 4 Carbon (High) + Extra high effort saves cleanly via PATCH.
  modelSelect.value = 'gemini-4-carbon-high';
  modelSelect.onchange();
  const effortSelect = selectsBefore[2];
  effortSelect.value = 'xhigh';
  effortSelect.onchange();
  gearFields._on_change();

  const form = dialogNodes().find(n => n.tag === 'form');
  await form.onsubmit({ preventDefault() {} });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].path, '/companions/c_62780ec3902d');
  assert.equal(saved[0].method, 'PATCH');
  assert.equal(saved[0].payload.expectedProvider, 'antigravity');
  assert.equal(Object.hasOwn(saved[0].payload, 'provider'), false);
  assert.equal(saved[0].payload.gears[0].model, 'gemini-4-carbon-high');
  assert.equal(saved[0].payload.gears[0].effort, 'xhigh');
});

test('Claude companion picker preserves the saved model and refreshes the failed catalog while open', async () => {
  const requests = [];
  const saved = [];
  let attempt = 0;
  const env = companionDialogEnv({
    apiImpl: async path => {
      requests.push(path);
      if(path.endsWith('/runtime'))return {};
      attempt++;
      if (attempt === 1) {
        return {source:'unavailable',models:[]};
      }
      return {
        source: 'native',
        models: [
          {
            id: 'opus',
            label: 'Claude Opus 5.5',
            resolvedModel: 'claude-opus-5-5',
            effort: { source: 'native', choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra' }] }
          },
          {
            id: 'claude-fable-5-2',
            label: 'Claude Fable 5.2',
            resolvedModel: 'claude-fable-5-2',
            effort: { source: 'native', choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra' }] }
          },
          {
            id: 'fable',
            label: 'Claude Fable 5.1',
            resolvedModel: 'claude-fable-5-1',
            effort: { source: 'native', choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra' }] }
          }
        ]
      };
    },
    onWorkflowCall: async (path, method, payload) => {
      saved.push({ path, method, payload: JSON.parse(JSON.stringify(payload)) });
      return {};
    }
  });

  const existing = {
    id: 'c_2ba90b857a19',
    name: 'opus',
    avatar: '👴',
    role: 'opus',
    persona: '',
    provider: 'claude',
    model: 'opus',
    effort: 'xhigh',
    options: { permissionMode: 'auto' }
  };

  openFirstGear(env, existing);
  await new Promise(resolve => setTimeout(resolve, 10));
  const dialogNodes = () => env.all(env.body);
  assert.ok(
    dialogNodes().some(n => n.className === 'room-field-hint' && !n.hidden && /暂未取得模型列表/.test(n.textContent || '')),
    'an unavailable catalog shows a retry hint while preserving the saved choice'
  );

  env.advanceCatalog(5000);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requests.filter(r=>r.includes('/providers/claude/models?')).length,2);

  const gearFields = dialogNodes().find(n => n.className === 'companion-gear-fields');
  const modelSelect = env.all(gearFields).filter(n => n.tag === 'select')[1];
  assert.ok(modelSelect.options.some(o => o.value === 'claude-fable-5-2' && /Claude Fable 5\.2/.test(o.textContent)));

  modelSelect.value = 'claude-fable-5-2';
  modelSelect.onchange();
  gearFields._on_change();
  const form = dialogNodes().find(n => n.tag === 'form');
  await form.onsubmit({ preventDefault() {} });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].payload.expectedProvider, 'claude');
  assert.equal(Object.hasOwn(saved[0].payload, 'provider'), false);
  assert.equal(saved[0].payload.gears[0].model, 'claude-fable-5-2');
  assert.equal(saved[0].payload.gears[0].effort, 'xhigh');
  assert.equal(saved[0].payload.expectedGears[0].effort, 'xhigh');
});

test('reopening Claude retries legacy aliases and revalidates a healthy catalog without changing selection', async () => {
  const calls = [];
  let catalog = { models: [{ id: 'opus', label: 'Claude Opus' }] };
  const env = companionDialogEnv({ apiImpl: async path => {
    calls.push(path);
    return catalog;
  } });
  const modelPicker = env.context.StarportUI.modelPicker;
  const open = async () => {
    const picker = modelPicker({ provider: 'claude', model: 'opus', effort: 'xhigh' });
    env.body.replaceChildren(picker.model, picker.effort);
    await new Promise(setImmediate);
    return picker;
  };
  const legacy = await open();
  assert.match(legacy.model.children[2].textContent, /暂显示模型别名/);

  // An old backend can keep serving aliases even when asked to refresh.
  const aliases = await open();
  assert.equal(aliases.refresh.disabled, false);
  assert.match(calls.at(-1), /refresh=1$/);
  assert.equal(aliases.value().model, 'opus');

  catalog = { source: 'native', runtimeId: 'version1', models: [{ id: 'opus', label: 'Claude Opus 5' }] };
  await open();
  assert.match(calls.at(-1), /refresh=1$/);
  catalog = { source: 'native', runtimeId: 'version2', models: [{ id: 'opus', label: 'Claude Opus 6' }] };
  const current = await open();
  assert.doesNotMatch(calls.at(-1), /refresh=1/);
  assert.match(current.model.children[0].options.find(option => option.value === 'opus').textContent, /Claude Opus 6/);
  assert.equal(current.value().model, 'opus');
  assert.equal(current.value().effort, 'xhigh');
});

test('an explicit catalog refresh is shared with active windows and a newly opened picker', async () => {
  const channels = [];
  class Channel {
    constructor() { channels.push(this); }
    addEventListener(type, listener) { this.receive = listener; }
    postMessage(data) {
      for (const peer of channels) {
        if (peer !== this) queueMicrotask(() => peer.receive({ data }));
      }
    }
  }
  const requests = [];
  let cached = { source: 'native', models: [{ id: 'old-id' }] };
  let refreshProbe;
  let finishProbe;
  const apiImpl = async path => {
    requests.push(path);
    if (path.includes('refresh=1')) {
      refreshProbe = new Promise(resolve => { finishProbe = resolve; });
    }
    return refreshProbe || cached;
  };
  function openWindow() {
    const env = companionDialogEnv({ apiImpl, BroadcastChannel: Channel });
    const picker = env.context.StarportUI.modelPicker({ provider: 'codex', model: 'old-id', effort: 'high' });
    env.body.append(picker.model);
    return picker;
  }
  const first = openWindow();
  const second = openWindow();
  await new Promise(setImmediate);
  const [secondSelect, secondCustom] = second.model.children;
  secondSelect.value = '__custom__';
  secondSelect.onchange();
  secondCustom.value = 'custom-id';
  secondCustom.oninput();

  const refreshing = first.reload();
  const sameRefresh = first.reload();
  await new Promise(setImmediate);
  const third = openWindow();
  await new Promise(setImmediate);
  cached = { source: 'native', models: [{ id: 'new-id' }, { id: 'custom-id' }] };
  finishProbe(cached);
  refreshProbe = null;
  await Promise.all([refreshing, sameRefresh]);
  await new Promise(setImmediate);

  for (const picker of [first, second, third]) {
    assert.ok(picker.model.children[0].options.some(option => option.value === 'new-id'));
    assert.equal(picker.value().effort, 'high');
  }
  assert.equal(first.value().model, 'old-id');
  assert.equal(third.value().model, 'old-id');
  assert.equal(secondSelect.value, '__custom__');
  assert.equal(second.value().model, 'custom-id');
  assert.equal(requests.filter(path => path.includes('refresh=1')).length, 1);
  assert.equal(requests.filter(path => path.endsWith('/runtime')).length, 0);
});

test('character settings expose four tabs and preserve untouched gear and permission settings', async () => {
  const calls = [];
  const companion = { id: 'test', name: 'Claude', provider: 'claude', model: 'opus', callTargets: ['legacy'],
    gearVersion: 2, gears: [
      { id: 'default', name: '默认档', provider: 'claude', model: 'opus', effort: '' },
      { id: 'review', name: '审阅档', provider: 'antigravity', model: 'claude-opus-4-6', effort: '' }
    ] };
  const env = companionDialogEnv({ apiImpl: async () => ({}), onWorkflowCall: async (path, method, payload) => {
    calls.push(JSON.parse(JSON.stringify(payload)));
    return { ...companion, ...payload };
  } });
  env.context.StarportWorkflows.companion = () => companion;
  env.context.StarportWorkflows.data.companionCallSettings = { readyIds: ['test'], customIds: ['test'] };
  env.context.StarportAgentsRoom.openCompanionConfig(companion);
  const nodes = env.all(env.body);
  assert.deepEqual(nodes.filter(node => node.attrs?.role === 'tab').map(node => node.textContent),
    ['基础与外观', '档位与能力', '性格与羁绊', '知识库与管理']);
  assert.equal(nodes.some(node => node.tag === 'select' && node.options.some(option => option.value === 'codex')), false);
  assert.ok(nodes.some(node => node.className === 'companion-settings-permissions'));
  assert.ok(nodes.some(node => node.className === 'companion-gear-manager'));
  assert.equal(nodes.some(node => node.attrs?.['aria-label'] === '可以调用的伙伴'), false);
  nodes.find(node => node.attrs?.placeholder?.startsWith('例如：Gemini')).value = 'Claude 新名字';
  await nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.deepEqual(calls, [{ name: 'Claude 新名字' }]);
});

test('an implicit gear has a setup label without changing the saved name in character settings', async () => {
  const implicit = { id: 'default', name: '默认档', provider: 'codex', model: '', effort: '' };
  const companion = { id: 'chatgpt', name: 'ChatGPT', provider: 'codex', gearVersion: 2, gears: [implicit] };
  const calls = [];
  const env = companionDialogEnv({ apiImpl: async () => ({}), onWorkflowCall: async (path, method, payload) => {
    calls.push(JSON.parse(JSON.stringify(payload)));
    return { ...companion, ...payload };
  } });
  const { StarportAgentsRoom: room, StarportUI: ui, StarportWorkflows: workflows } = env.context;
  workflows.companion = () => companion;
  const nodes = () => env.all(env.body);
  room.openCompanionConfig(companion, { initialTab: 'gears' });
  assert.equal(nodes().find(node => node.className === 'companion-settings-gear-name').textContent, '请选择模型');
  nodes().find(node => node.attrs?.placeholder?.startsWith('例如：Gemini')).value = '新名字';
  await nodes().find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.deepEqual(calls, [{ name: '新名字' }]);

  const gearName = () => nodes().find(node => node.attrs?.name === 'gearName');
  room.openGearDialog(companion, implicit.id);
  assert.equal(gearName().value, '');
  assert.equal(env.context.document.activeElement.tag, 'select');
  assert.ok(!nodes().some(node => node.textContent === '复制为新档位' || node.className === 'gear-dialog-permissions'));

  for (const configured of [{ model: 'sol' }, { effort: 'high' }, { service: 'local' }]) {
    const gear = { ...implicit, ...configured };
    assert.equal(ui.isImplicitDefaultGear(gear), false);
    assert.equal(ui.gearDisplayName(gear), gear.model ? '默认档' : '请选择模型');
  }
  room.openGearDialog({ ...companion, gears: [{ ...implicit, model: 'sol' }] }, implicit.id);
  assert.equal(gearName().value, '默认档');
});

function chooseManual(env, model = 'chosen', service = '', effort = '') {
  const nodes = env.all(env.body);
  const select = nodes.find(n => n.tag === 'select' && n.options.some(o => o.value === '__custom__'));
  select.value = '__custom__';
  select.onchange();
  const input = nodes.find(n => n.attrs?.['aria-label'] === '模型 ID');
  input.value = model;
  input.oninput();
  if (service) nodes.find(n => n.attrs?.['aria-label'] === '模型服务').value = service;
  if (effort) nodes.find(n => n.attrs?.['aria-label'] === '思考强度').value = effort;
  nodes.find(n => n.className === 'companion-gear-fields')?._on_change?.();
}

test('reuses AI-girl avatars when creating and editing companion templates', async () => {
  const companionAvatars = [
    { filename: 'chatgpt.png', label: 'ChatGPT' },
    { filename: 'gemini.png', label: 'Gemini' }
  ];
  const calls = [];
  const env = companionDialogEnv({
    apiImpl: async path => (path === '/world/companions' ? { companionAvatars } : {}),
    onWorkflowCall: async (path, method, payload) => {
      const saved = { id: 'custom', ...payload };
      calls.push({ path, method, saved });
      return saved;
    }
  });
  env.context.StarportWorkflows.load = async () => {};
  const room = env.context.StarportAgentsRoom;
  const nodes = () => env.all(env.body);
  const option = filename => nodes().find(node => node.dataset?.filename === filename);
  const preview = () => nodes().find(node => node.className === 'companion-avatar-preview-host');
  const submit = () => nodes().find(node => node.tag === 'form').onsubmit({ preventDefault() {} });

  room.openCompanionConfig(null, { worldMeta: { companionAvatars } });
  nodes().find(node => node.attrs?.placeholder?.startsWith('例如：Gemini')).value = '新伙伴';
  assert.equal(option('chatgpt.png').getAttribute('aria-pressed'), 'false');
  option('chatgpt.png').onclick();
  assert.equal(option('chatgpt.png').getAttribute('aria-pressed'), 'true');
  assert.equal(env.all(preview()).find(node => node.tag === 'img').attrs.src, '/api/world/companion-avatar?name=chatgpt.png');
  chooseManual(env);
  await submit();
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/companions');
  assert.equal(calls[0].saved.avatarImage, 'chatgpt.png');

  room.openCompanionConfig(calls[0].saved);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(option('chatgpt.png').getAttribute('aria-pressed'), 'true');
  option('gemini.png').onclick();
  assert.equal(option('chatgpt.png').getAttribute('aria-pressed'), 'false');
  assert.equal(option('gemini.png').getAttribute('aria-pressed'), 'true');
  await submit();
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(calls[1].path, '/companions/custom');
  assert.equal(calls[1].saved.avatarImage, 'gemini.png');
});

test('opening settings from a project saves the global companion and renders image avatars', async () => {
  const calls = [];
  const globalGemini = {
    id: 'default_gemini',
    name: 'Gemini',
    avatar: '✨',
    avatarImage: 'gemini_icon.png',
    role: '',
    persona: '温柔敏锐',
    provider: 'antigravity',
    model: 'gemini-3-pro',
    effort: 'medium',
    options: {}
  };
  const roomGemini = {
    ...globalGemini,
    model: 'neon',
    effort: 'high',
    hasRoomOverride: true
  };
  const env = companionDialogEnv({
    apiImpl: async path => {
      if (path.includes('/models?')) {
        return {
          source: 'native',
          models: [
            { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
            { id: 'neon', label: 'Gemini Neon' },
            { id: 'argon', label: 'Gemini Argon' }
          ],
          effort: { source: 'cli', choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }] }
        };
      }
      return {};
    },
    onWorkflowCall: async (path, method, payload) => {
      calls.push({ path, method, payload: JSON.parse(JSON.stringify(payload)) });
      return { companion: { ...roomGemini, ...payload, hasRoomOverride: true } };
    }
  });
  env.context.StarportWorkflows.companion = id => (id === 'default_gemini' ? globalGemini : null);
  env.context.StarportWorkflows.effectiveCompanion = (id, gid) =>
    id === 'default_gemini' && gid === 'g_sci' ? roomGemini : globalGemini;

  // 1. StarportUI.avatar renders circular <img> when avatarImage is set, with emoji fallback on error
  const avNode = env.context.StarportUI.avatar(globalGemini, 'room-avatar large');
  assert.match(avNode.className, /has-image/);
  const imgNode = avNode.children[0];
  assert.equal(imgNode.tag, 'img');
  assert.equal(imgNode.attrs.src, '/api/world/companion-avatar?name=gemini_icon.png');
  imgNode.onerror();
  assert.equal(avNode.className, 'room-avatar large');
  assert.equal(avNode.textContent, '✨');

  // Legacy project context still opens the global settings.
  env.context.StarportAgentsRoom.openCompanionConfig(roomGemini, { groupId: 'g_sci', scope: 'room' });
  await new Promise(resolve => setTimeout(resolve, 10));
  const nodes = () => env.all(env.body);
  assert.equal(
    nodes().some(n => n.className === 'companion-scope-bar'),
    false,
    'no global switcher bar inside room companion settings'
  );
  assert.equal(nodes().some(n => n.className === 'companion-gear-manager'), false);
  assert.equal(nodes().some(n => n.textContent === '3D 小星球日常动作' || n.tag === 'canvas'), false);
  const inputs = nodes().filter(n => n.tag === 'input' && n.attrs?.type === 'text');
  inputs[0].value = 'Gemini·本房';

  const roomForm = nodes().find(n => n.tag === 'form');
  await roomForm.onsubmit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/companions/default_gemini');
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].payload.name, 'Gemini·本房');
  assert.equal(Object.hasOwn(calls[0].payload, 'appearanceOnly'), false);
  assert.equal(Object.hasOwn(calls[0].payload, 'model'), false);
  assert.equal(Object.hasOwn(calls[0].payload, 'options'), false);

  // 3. Opening Companion Template editor (伙伴模板) edits /companions/default_gemini independently
  env.context.StarportAgentsRoom.openCompanionConfig(globalGemini);
  await new Promise(resolve => setTimeout(resolve, 10));
  nodes().find(n => n.tag === 'input' && n.attrs?.placeholder?.includes('Gemini')).value = 'Gemini·全局';
  const globalForm = nodes().find(n => n.tag === 'form');
  await globalForm.onsubmit({ preventDefault() {} });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, '/companions/default_gemini');
  assert.deepEqual(calls[1].payload, { name: 'Gemini·全局' });

  // 4. Text avatar input and '改用文字' action are removed; clicking avatar opens large avatar lightbox
  assert.equal(
    nodes().some(n => n.textContent === '改用文字' || n.attrs?.placeholder === 'Emoji 或短字'),
    false,
    'text avatar input and 改用文字 button are removed'
  );
  const clickableAv = nodes().find(n => (n.className || '').includes('clickable-avatar'));
  assert.ok(clickableAv && typeof clickableAv.onclick === 'function', 'companion config avatar is clickable to preview large image');
  clickableAv.onclick({ preventDefault() {}, stopPropagation() {} });
  const lightbox = nodes().find(n => (n.className || '').includes('companion-avatar-lightbox'));
  assert.ok(lightbox, 'clicking companion avatar opens stacked avatar lightbox dialog');

  // 5. The global companion manager also renders clickable avatars.
  env.context.StarportWorkflows.status = 'ready';
  env.context.StarportWorkflows.companions = () => [globalGemini];
  env.context.StarportAgentsRoom.roomInfo = () => ({ groupId: 'g_sci', title: '科研', members: [roomGemini] });
  await env.context.StarportAgentsRoom.openCompanionTemplatesManager();
  const rosterAv = nodes().find(
    n => (n.className || '').includes('clickable-avatar') && (n.title || '').includes('Gemini')
  );
  assert.ok(rosterAv && typeof rosterAv.onclick === 'function', 'roster manager companion avatar is clickable for large preview');
});

test('companion template saves clearing the Lv.2 nickname and changing personality together', async () => {
  const calls = [];
  const env = companionDialogEnv({
    apiImpl: async () => ({}),
    onWorkflowCall: async (path, method, payload) => {
      calls.push({ path, method, payload: JSON.parse(JSON.stringify(payload)) });
      return { companion: { ...companion, ...payload } };
    }
  });
  const companion = {
    id: 'bond-companion', name: '模板伙伴', provider: 'codex',
    bondPack: {
      schemaVersion: 1, personality: 'gentle',
      stages: { 2: { callUser: '旅人', bubbles: { greet: ['你回来啦'] } }, 3: { callUser: '搭档' } },
      expressions: { shy: 'assets/shy.png' }
    }
  };
  env.context.StarportWorkflows.companion = () => companion;
  env.context.StarportAgentsRoom.openCompanionConfig(companion);
  const nodes = env.all(env.body);
  const bond = nodes.find(node => node.className === 'companion-bond-details');
  const inputs = env.all(bond).filter(node => node.tag === 'input');
  assert.equal(inputs.length, 1, 'only the nickname is editable; the fixed greeting input is gone');
  assert.equal(inputs[0].value, '旅人');
  inputs[0].value = '';
  env.all(bond).find(node => node.tag === 'select').value = 'tsundere';
  await nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/companions/bond-companion');
  assert.deepEqual(calls[0].payload.bondPack, {
    schemaVersion: 1, personality: 'tsundere',
    stages: { 2: { bubbles: { greet: ['你回来啦'] } }, 3: { callUser: '搭档' } },
    expressions: { shy: 'assets/shy.png' }
  });
});

test('MiniMax shows her default personality and preserves explicit gentle and tsundere choices', async () => {
  const saved = [];
  let companion = {
    id: 'default_minimax', name: 'MiniMax', provider: 'deepseek',
    defaultBondPersonality: 'energetic', bondPack: null,
  };
  const env = companionDialogEnv({
    apiImpl: async () => ({}),
    onWorkflowCall: async (path, method, payload) => {
      saved.push(JSON.parse(JSON.stringify(payload.bondPack)));
      companion = { ...companion, ...payload };
      return { companion };
    },
  });
  env.context.StarportWorkflows.companion = () => companion;
  const form = () => {
    env.context.StarportAgentsRoom.openCompanionConfig(companion);
    const nodes = env.all(env.body);
    const bond = nodes.find(node => node.className === 'companion-bond-details');
    return {
      select: env.all(bond).find(node => node.tag === 'select'),
      save: () => nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} }),
    };
  };
  const initial = form();
  assert.equal(initial.select.value, 'energetic');
  initial.select.value = 'gentle';
  await initial.save();
  assert.deepEqual(saved[0], { schemaVersion: 1, personality: 'gentle' });
  const reopened = form();
  assert.equal(reopened.select.value, 'gentle');
  reopened.select.value = 'tsundere';
  await reopened.save();
  assert.deepEqual(saved[1], { schemaVersion: 1, personality: 'tsundere' });
  assert.equal(form().select.value, 'tsundere');
});

test('the gear add dialog preserves input on older servers and counts code points', async () => {
  for (const gearSupport of [false, true]) {
    const companion = { id: 'a', name: '星港伙伴', provider: 'codex', model: 'sol', effort: 'high' };
    const writes = [];
    const env = companionDialogEnv({ gearSupport, apiImpl: async () => ({}), onWorkflowCall: async (path, method, payload) => {
      writes.push({ path, method, payload });
      return companion;
    } });
    env.context.StarportWorkflows.companion = () => companion;
    env.context.StarportAgentsRoom.openGearDialog(companion);
    const nodes = env.all(env.body);
    const dialog = nodes.find(node => node.tag === 'dialog');
    const form = nodes.find(node => node.tag === 'form');
    const input = nodes.find(node => node.attrs?.name === 'gearName');
    chooseManual(env);
    const symbol = String.fromCodePoint(0x1f600);
    const alert = nodes.find(node => node.attrs?.role === 'alert');
    const submit = () => form.onsubmit({ preventDefault() {} });
    if (gearSupport) {
      input.value = symbol.repeat(49);
      input._on_input();
      await submit();
      assert.equal(alert.textContent, '档位名称最多 48 字');
      assert.equal(writes.length, 0);
    }
    input.value = symbol.repeat(48);
    input._on_input();
    await submit();
    assert.equal(alert.textContent, '当前星港后台仍是旧版本，请先重启星港');
    assert.equal(input.value, symbol.repeat(48));
    assert.equal(dialog.open, true);
    assert.equal(writes.length, Number(gearSupport));
  }
});

test('new companions save one named gear and companion-level permission options', async () => {
  const calls = [];
  const env = companionDialogEnv({
    apiImpl: async () => ({ models: [{ id: 'different' }] }),
    onWorkflowCall: async (path, method, body) => {
      calls.push({ path, method, body });
      return { id: 'new', ...body };
    }
  });
  env.context.StarportAgentsRoom.openCompanionConfig(null);
  await new Promise(resolve => setImmediate(resolve));
  const nodes = () => env.all(env.body);
  const modelSelect = nodes().find(node => node.tag === 'select' && node.options.some(option => option.value === 'different'));
  modelSelect.value = 'different';
  modelSelect.onchange();
  modelSelect.parent._on_change();
  assert.equal(nodes().find(node => node.attrs?.name === 'gearName').value, 'different');
  const name = nodes().find(node => node.tag === 'input' && node.attrs?.placeholder?.includes('Gemini'));
  name.value = '新伙伴';
  assert.equal(nodes().some(node => node.textContent === '新增档位'), false);
  await nodes().find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].body.model, 'different');
  assert.equal(calls[0].body.gearVersion, 2);
  assert.equal(calls[0].body.gears.length, 1);
  assert.equal(calls[0].body.gears[0].name, 'different');
  assert.equal(calls[0].body.gears[0].model, 'different');
  assert.ok(Object.hasOwn(calls[0].body, 'options'));
});

test('a stale global dialog sends only the new name after another window changes provider and presets', async () => {
  const writes = [];
  let current = { id: 'cross-window', name: '原名', provider: 'codex', model: 'sol', effort: 'high',
    gears: [{ id: 'review', name: '审阅', model: 'astra', effort: 'high' }] };
  const env = companionDialogEnv({ apiImpl: async () => ({}), onWorkflowCall: async (path, method, change) => {
    writes.push(JSON.parse(JSON.stringify(change)));
    return current = { ...current, ...change };
  } });
  env.context.StarportWorkflows.companion = () => current;
  env.context.StarportAgentsRoom.openCompanionConfig(current);
  const nodes = env.all(env.body);
  Object.assign(current, { provider: 'claude', model: 'claude-sonnet-4-6',
    gears: [{ id: 'review', name: 'Claude 档', model: 'claude-sonnet-4-6', effort: 'high' }] });
  nodes.find(node => node.tag === 'input' && node.attrs?.placeholder?.includes('Gemini')).value = '新名字';
  await nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.deepEqual(writes, [{ name: '新名字' }]);
  assert.equal(current.provider, 'claude');
  assert.equal(current.gears[0].name, 'Claude 档');
  assert.equal(nodes.find(node => node.tag === 'dialog').open, false);
});

test('gear deletion allows an empty list and checks the saved list before closing', async () => {
  const first = { id: 'default', name: '默认档', provider: 'codex', model: 'sol', effort: '' };
  const gear = { id: 'review', name: '审阅', provider: 'codex', model: 'astra', effort: 'high' };
  const current = { id: 'comp', name: '伙伴', provider: 'codex', model: 'sol', gears: [first, gear] };
  const env = companionDialogEnv({ apiImpl: async () => ({}), onWorkflowCall: async (path, method, change) => {
    assert.deepEqual(Array.from(change.gears, gear => gear.id), []);
    const { gears, ...reply } = current;
    return reply;
  } });
  env.context.StarportWorkflows.companion = () => current;
  env.context.StarportAgentsRoom.openCompanionConfig(current, { initialTab: 'gears', worldMeta: {} });
  const nodes = () => env.all(env.body);
  const remove = nodes().filter(node => node.attrs?.['aria-label'] === '删除档位');
  assert.equal(remove.length, 2);
  assert.equal(remove[1].disabled, false);
  remove[1].onclick();
  assert.equal(remove[0].disabled, false);
  remove[0].onclick();
  await nodes().find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.equal(nodes().find(node => node.attrs?.role === 'alert').textContent, '当前星港后台仍是旧版本，请先重启星港');
});

test('a slow gear save keeps a dialog opened after the submitted shell was closed', async () => {
  let reply;
  let selected = false;
  const companion = { id: 'slow-save', name: '伙伴', provider: 'codex', model: 'sol' };
  const env = companionDialogEnv({ apiImpl: async () => ({}), onWorkflowCall: async (path, method, payload) =>
    new Promise(resolve => { reply = () => resolve({ ...companion, gears: payload.gears }); }) });
  env.context.StarportWorkflows.companion = () => companion;
  env.context.StarportAgentsRoom.openGearDialog(companion, null, () => { selected = true; });
  const nodes = env.all(env.body);
  chooseManual(env);
  nodes.find(node => node.attrs?.name === 'gearName').value = '新档';
  const pending = nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  const dialog = nodes.find(node => node.tag === 'dialog');
  dialog.close();
  const later = env.context.StarportUI.showDialog({ title: '后来打开的设置' });
  reply();
  await pending;
  assert.equal(dialog.open, true);
  assert.equal(dialog.children[0], later.shell);
  assert.equal(selected, false);
});

test('add-gear dialog and companion settings support independent cross-provider gears and live permission sync', async () => {
  const writes = [];
  const base = {
    id: 'multi-p', name: '双厂伙伴', provider: 'codex', model: 'sol', effort: 'high',
    gears: [
      { id: 'g1', name: '首档', provider: 'codex', model: 'sol', effort: 'high' },
      { id: 'g2', name: '克劳德', provider: 'claude', model: 'claude-sonnet-4-6', effort: 'medium' }
    ]
  };
  const env = companionDialogEnv({
    apiImpl: async path => {
      if (path.includes('/providers/claude/models')) {
        return { models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', effort: { choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] } }] };
      }
      if (path.includes('/providers/antigravity/models')) {
        return { models: [{ id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon', effort: { choices: [{ value: 'xhigh', label: 'Extra' }] } }] };
      }
      return { models: [{ id: 'sol', label: 'Sol', effort: { choices: [{ value: 'high', label: 'High' }] } }] };
    },
    onWorkflowCall: async (path, method, payload) => {
      writes.push({ path, method, payload: JSON.parse(JSON.stringify(payload)) });
      return { ...base, provider: payload.gears[0].provider, gears: payload.gears };
    }
  });
  env.context.StarportWorkflows.data.deskFields = {
    codex: [{ key: 'permissionMode', label: '权限', type: 'select', inherit: true, choices: [{ value: 'ask', label: '询问' }] }],
    claude: [{ key: 'permissionMode', label: '工作方式', type: 'select', inherit: true, choices: [{ value: 'dontAsk', label: '默认' }, { value: 'plan', label: '计划' }] }],
    antigravity: [{ key: 'mode', label: '工作方式', type: 'select', inherit: true, choices: [{ value: 'auto', label: '自动' }] }]
  };
  env.context.StarportWorkflows.companion = () => base;

  // 1. Add-gear dialog picks a different provider and guards when crossProviderGears is missing.
  env.context.StarportAgentsRoom.openGearDialog(base);
  await new Promise(resolve => setImmediate(resolve));
  const addNodes = () => env.all(env.body);
  const addFields = addNodes().find(n => n.className === 'companion-gear-fields');
  const addSelects = env.all(addFields).filter(n => n.tag === 'select');
  const addProvider = addSelects[0];
  addProvider.value = 'claude';
  addProvider.onchange();
  await new Promise(resolve => setImmediate(resolve));
  addSelects[1].value = 'claude-sonnet-4-6';
  addSelects[1].onchange();
  addNodes().find(n => n.tag === 'input' && n.attrs?.type === 'text').value = '新克劳德';
  delete env.context.StarportWorkflows.data.crossProviderGears;
  await addNodes().find(n => n.tag === 'form').onsubmit({ preventDefault() {} });
  assert.equal(addNodes().find(n => n.attrs?.role === 'alert').textContent, '当前星港后台仍是旧版本，请先重启星港');
  assert.equal(writes.length, 0);

  env.context.StarportWorkflows.data.crossProviderGears = true;
  await addNodes().find(n => n.tag === 'form').onsubmit({ preventDefault() {} });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].payload.gears.at(-1).provider, 'claude');
  assert.equal(writes[0].payload.gears.at(-1).model, 'claude-sonnet-4-6');

  env.context.StarportAgentsRoom.openCompanionConfig(base, { initialTab: 'gears', worldMeta: {} });
  const cfgNodes = () => env.all(env.body);
  assert.equal(cfgNodes().filter(n => n.className === 'companion-gear-manager-entry').length, 2);
  assert.equal(cfgNodes().filter(n => n.attrs?.['aria-label'] === '设为首档').length, 0);
  const removes = cfgNodes().filter(n => n.attrs?.['aria-label'] === '删除档位');
  assert.equal(removes[0].disabled, false);
  removes[0].onclick();
  await cfgNodes().find(n => n.tag === 'form').onsubmit({ preventDefault() {} });
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].payload.gears.map(g => [g.id, g.provider]), [['g2', 'claude']]);
  assert.equal(Object.hasOwn(writes[1].payload, 'options'), false);
});


test('new and renamed Antigravity companions keep sandbox and work mode inherited', async () => {
  const writes = [];
  const buddy = { id: 'inherited', name: 'Gemini', provider: 'antigravity', model: 'gemini',
    rawOptions: { permissionMode: '' }, options: { mode: 'plan', permissionMode: 'allow-all', sandbox: true } };
  const env = companionDialogEnv({ apiImpl: async () => ({}), onWorkflowCall: async (path, method, change) => {
    writes.push(JSON.parse(JSON.stringify(change)));
    return { ...buddy, ...change };
  } });
  const W = env.context.StarportWorkflows;
  W.companion = () => buddy;
  W.data.deskFields.antigravity = [
    { key: 'permissionMode', label: '工具权限', type: 'select', inherit: true,
      choices: [{ value: 'allow-all', label: '允许所有工具' }] },
    { key: 'mode', label: '工作方式', type: 'select', default: 'auto',
      choices: [{ value: 'auto', label: '对话' }, { value: 'plan', label: '计划模式' }] },
    { key: 'sandbox', label: '启用终端沙箱', type: 'checkbox', default: true }
  ];
  W.data.permissionDefaults = { antigravity: buddy.options };
  const Room = env.context.StarportAgentsRoom;
  for (const existing of [null, buddy]) {
    Room.openCompanionConfig(existing, { defaultProvider: 'antigravity' });
    if (!existing) chooseManual(env);
    const nodes = env.all(env.body);
    const sandbox = nodes.find(node => node.tag === 'select' && node.options.some(option => option.value === 'off'));
    assert.deepEqual(sandbox.options.map(option => option.value), ['', 'on', 'off']);
    assert.equal(sandbox.value, '');
    nodes.find(node => node.tag === 'input' && node.attrs?.placeholder?.includes('Gemini')).value = '新名字';
    await nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  }
  assert.deepEqual(writes[0].options, { permissionMode: '' });
  assert.deepEqual(writes[1], { name: '新名字' });

  Room.openCompanionConfig(buddy);
  const nodes = env.all(env.body);
  nodes.find(node => node.tag === 'select' && node.options.some(option => option.value === 'off')).value = 'off';
  await nodes.find(node => node.tag === 'form').onsubmit({ preventDefault() {} });
  assert.deepEqual(writes[2].options, { permissionMode: '', sandbox: false });
});

test('automatic gear names deduplicate by effort and number within 48 code points', async () => {
  const model = '🧭'.repeat(48);
  const source = { id: 'base', provider: 'deepseek', name: model, service: 'local', model, effort: 'high' };
  const companion = { id: 'multi', name: '伙伴', provider: 'deepseek', model, effort: 'high', service: 'local',
    gears: [source, { ...source, id: 'review', name: '🧭'.repeat(44) + ' · 高' }] };
  const writes = [];
  const env = companionDialogEnv({ apiImpl: async () => ({ models: [] }), onWorkflowCall: async (_path, _method, payload) => {
    writes.push(JSON.parse(JSON.stringify(payload)));
    return { ...companion, gears: payload.gears };
  } });
  const nodes = () => env.all(env.body);
  const field = () => nodes().find(n => n.attrs?.name === 'gearName');
  const submit = () => nodes().find(n => n.tag === 'form').onsubmit({ preventDefault() {} });
  const room = env.context.StarportAgentsRoom;
  room.openGearDialog(companion);
  const name = field();
  assert.equal(name.value, '');
  chooseManual(env, model, 'local', 'high');
  assert.equal(name.value, '🧭'.repeat(42) + ' · 高 2');
  assert.equal([...name.value].length, 48);
  name.value = '';
  name._on_input();
  await submit();
  assert.equal(writes[0].gears.at(-1).name, '🧭'.repeat(42) + ' · 高 2');
  assert.equal(writes[0].permissionEdit, undefined);

  room.openGearDialog(companion, 'base');
  const control = nodes().find(n => n.className === 'companion-gear-fields').querySelector('select');
  field().value = 'neon';
  field()._on_input();
  control.value = 'claude';
  control.onchange();
  control._on_change();
  chooseManual(env);
  await submit();
  assert.equal(writes[1].gears[0].name, 'neon');
  assert.equal(writes[1].gears[0].provider, 'claude');
  assert.equal(writes[1].permissionEdit, undefined);
});

test('DSH keeps the chosen channel across refresh, never infers it from the model ID', async () => {
  const models = ['deepseek-account', 'deepseek-official'].map(provider => ({provider, id:'flash', label:'Flash'}));
  const env = companionDialogEnv({ apiImpl: async () => ({source:'native', models}) });
  const ui = env.context.StarportUI;
  const picker = ui.modelPicker({provider:'deepseek', model:'flash'});
  env.body.replaceChildren(picker.model, picker.effort);
  await new Promise(setImmediate);
  const select = picker.model.children[0];
  assert.equal(picker.value().model, '');
  assert.equal(picker.value().service, '');
  assert.deepEqual(select.options.filter(o => o.value === 'flash').map(o => o.textContent),
    ['DeepSeek 账号 · Flash (flash)', 'DeepSeek API · Flash (flash)']);
  select.value = 'flash';
  for (const o of select.options) o.selected = o.dataset.service === 'deepseek-official';
  select.onchange();
  models.reverse();
  await picker.reload();
  assert.equal(picker.value().service, 'deepseek-official');
  assert.equal(picker.value().model, 'flash');
  select.value = '__custom__';
  select.onchange();
  const channel = env.all(picker.model).find(n => n.attrs?.['aria-label'] === '模型服务');
  assert.equal(channel.hidden, false);
  channel.value = '';
  assert.equal(ui.hasModel(picker.value()), false);
  channel.value = 'deepseek-account';
  assert.equal(picker.value().service, 'deepseek-account');
});
