import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { PROVIDERS, validateOptions } from '../src/providers.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
function ui(handle) {
  const nodes = new Map(), values = new Map(), listeners = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { content: 'fixture-token', value: '', style: {}, focus() {},
      classList: { remove() {}, add() {} } });
    return nodes.get(selector);
  };
  const context = vm.createContext({ console, URLSearchParams, document: { querySelector: node, addEventListener: (type, callback) => listeners.set(type, callback) },
    window: { addEventListener() {} },
    localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
    StarportI18n: { t: s => s, notice: s => s }, StarportProviderCatalog: { peek() {} }, setTimeout: () => 0, clearTimeout() {},
    closeProjectsView() {}, closeThemeCover() {}, resizePrompt() {}, cancelStickToBottom() {}, cancelHistoryAnchor() {},
    stickConversationToBottom() {},
    StarportWorkRequests: { has: () => false, post: (api, path, body) => api(path, 'POST', body) },
    fetch: async (url, options) => ({ ok: true, json: async () => handle(url, options.method, options.body ? JSON.parse(options.body) : undefined) }) });
  for (const file of ['app.js', 'app-options.js', 'app-send.js', 'ui-kit.js'])
    vm.runInContext(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), context);
  vm.runInContext(`let approvalKey=''; renderView=()=>{}; renderFeatures=()=>{}; renderRun=()=>{}; refresh=async()=>{};
    globalThis.fixture={state,opts,providerSavedOptions,saveOptions,saveDirectFastMode,switchProvider,newChat,createDraftChat,queueSave,sendMessage,
      fastModeDescription:StarportUI.fastModeDescription,
      settled:async()=>{await saveChain;await preferenceChain;}};`, context);
  context.fixture.state.providers = plain(Object.values(PROVIDERS).map(provider => ({ ...provider, installed: true })));
  context.fixture.state.providerPreferencesReady = true;
  context.fixture.state.partialProviderPermissions = true;
  context.fixture.state.workspace = 'fixture-workspace';
  context.fixture.permissionsMenu = () => {
    const trigger = node('#composer-permission');
    const attrs = new Map();
    trigger.setAttribute = (key, value) => attrs.set(key, value);
    trigger.getAttribute = key => attrs.get(key);
    let items, heading;
    context.StarportUI.menu = (button, nextItems, _className, options) => {
      assert.equal(button, trigger);
      items = nextItems;
      heading = options.heading;
      trigger.setAttribute('aria-expanded', 'true');
    };
    context.StarportUI.closeMenu = () => trigger.setAttribute('aria-expanded', 'false');
    vm.runInContext(readFileSync(new URL('../public/permissions.js', import.meta.url), 'utf8'), context);
    return {
      trigger, toast: node('#toast'), open: () => context.StarportPermissions.open(),
      get items() { return items; }, get heading() { return heading; },
      apply(value) {
        context.StarportUI.closeMenu();
        return items.find(item => item.value === value).action();
      }
    };
  };
  context.fixture.attachComposer = composer => { context.StarportComposer = composer; };
  context.fixture.node = node;
  context.fixture.modelCatalog = (detail, current) => {
    context.StarportProviderCatalog.peek = () => current;
    listeners.get('starport-model-catalog')({ detail });
  };
  return context.fixture;
}

test('an asynchronous send hook cannot redirect the draft to a different tool', async () => {
  const requests = [];
  const f = ui((...request) => { requests.push(request); });
  await f.switchProvider('codex');
  f.state.options.codex = { model: 'gpt-5' };
  f.node('#prompt').value = 'Private draft';
  const pause = Promise.withResolvers(), started = Promise.withResolvers();
  f.attachComposer({ beforeSend: () => { started.resolve(); return pause.promise; }, ids: () => ['attachment'] });
  const result = f.sendMessage('Private draft');
  await started.promise;
  f.state.selected = 'claude';
  f.state.options.claude = { model: 'claude-fixture' };
  pause.resolve();
  await result;
  assert.deepEqual(requests, []);
  assert.equal(f.node('#prompt').value, 'Private draft');
  assert.match(f.node('#toast').textContent, /发送目标已变化/);
});

test('catalog events from an old workspace or generation do not change the global tool', () => {
  const f = ui(() => {});
  const ollama = f.state.providers.find(p => p.id === 'ollama');
  ollama.runtimeId = 'current';
  ollama.verification = { ok: true };
  const old = { runtimeId: 'superseded', verification: { ok: false }, models: [] };
  f.modelCatalog({ provider: 'ollama', workspace: 'old-workspace', data: old }, old);
  f.modelCatalog({ provider: 'ollama', workspace: f.state.workspace, data: old }, { models: [] });
  assert.equal(ollama.runtimeId, 'current');
  assert.equal(ollama.verification.ok, true);
});

test('draft tool selections are created atomically and remain visible immediately without a refresh', async () => {
  const calls = [];
  const f = ui((path, method, data) => {
    calls.push({ path, method, data });
    if (path === '/api/workbench/chats') return { id: 'new-chat', provider: data.provider, options: data.options };
    return data;
  });
  f.saveOptions(PROVIDERS.codex, { permissionMode: 'full-access', sandbox: 'danger-full-access', model: 'gpt-fixture', effort: 'high' });
  await f.switchProvider('claude');
  f.saveOptions(PROVIDERS.claude, { permissionMode: 'auto', model: 'opus-fixture', effort: 'xhigh' });
  await f.createDraftChat('hello'); await f.settled();
  assert.equal(f.opts().permissionMode, 'auto'); assert.equal(f.opts().model, 'opus-fixture');
  assert.equal(f.state.chat.options.codex.model, 'gpt-fixture');
  assert.equal(calls.filter(row => row.path === '/api/workbench/chats').length, 1);
  assert.ok(!calls.some(row => row.path === '/api/chats/new-chat'));
});

test('option readers preserve missing and explicit speed, including the active queue target', () => {
  const { state, opts, providerSavedOptions } = ui(() => ({}));
  state.chat = { id: 'fixture', provider: 'codex', options: { codex: {} } };
  for (const value of [undefined, false, true]) {
    if (value !== undefined) state.chat.options.codex.fastMode = value;
    for (const selection of [opts(), providerSavedOptions(PROVIDERS.codex)]) {
      assert.equal(selection.fastMode, value);
      assert.equal(Object.hasOwn(selection, 'fastMode'), value !== undefined);
      assert.equal(selection.sandbox, 'read-only');
    }
  }
  state.run = {};
  state.queueTarget = { chatId: 'fixture', provider: 'codex', options: { codex: { fastMode: false } } };
  assert.equal(opts().fastMode, false);
  assert.equal(opts().sandbox, 'workspace-write');
  assert.equal(providerSavedOptions(PROVIDERS.codex).fastMode, true);
});

test('new-chat action inherits recent permission without copying a goal or model, even before pending saves finish', async () => {
  const f = ui(() => ({}));
  f.state.chat = { id: 'existing', provider: 'codex', options: { codex: {} } };
  f.saveOptions(PROVIDERS.codex, { permissionMode: 'auto-review', sandbox: 'workspace-write', model: 'fixture', mode: 'goal', objective: 'old goal', tokenBudget: 700 });
  f.newChat();
  assert.equal(f.state.selected, null);
  assert.equal(f.opts('codex').permissionMode, 'auto-review'); assert.equal(f.opts('codex').model, '');
  assert.equal(f.opts('codex').mode, 'chat'); assert.equal(f.opts('codex').objective, '');
  await f.settled();
});

test('queued edits capture the tool and switching back restores the saved options for that tool', async () => {
  const calls = [], saved = { id: 'existing', provider: 'codex', options: {
    codex: { model: 'gpt-fixture', effort: 'high', permissionMode: 'full-access', sandbox: 'danger-full-access' },
    claude: { model: 'opus-fixture', effort: 'xhigh', permissionMode: 'auto' }
  } };
  const f = ui((path, method, data) => {
    calls.push(plain(data));
    saved.provider = data.provider || saved.provider;
    if (data.options) saved.options[saved.provider] = { ...saved.options[saved.provider], ...data.options };
    return plain(saved);
  });
  f.state.chat = plain(saved);
  const edit = f.queueSave({ options: { ...f.opts(), effort: 'max' } });
  const cc = f.switchProvider('claude'); await Promise.all([edit, cc]);
  assert.equal(calls[0].provider, 'codex'); assert.equal(f.opts().model, 'opus-fixture'); assert.equal(f.opts().permissionMode, 'auto');
  await f.switchProvider('codex'); assert.equal(f.opts().effort, 'max'); assert.equal(f.opts().permissionMode, 'full-access');
});

test('a rejected permission save cannot become the default for a subsequent new conversation', async () => {
  const f = ui(() => { throw new Error('fixture save failed'); });
  f.state.providerPermissions.codex = { permissionMode: 'ask', sandbox: 'workspace-write' };
  f.state.chat = { id: 'existing', provider: 'codex', options: { codex: { permissionMode: 'ask' } } };
  f.saveOptions(PROVIDERS.codex, { ...f.opts(), permissionMode: 'full-access', sandbox: 'danger-full-access' });
  f.newChat();
  await assert.rejects(f.settled(), /fixture save failed/);
  assert.equal(f.state.selected, null);
  assert.equal(f.opts('codex').permissionMode, 'ask');
});

test('a newer page preserves draft choices while an old busy server waits for its safe update', async () => {
  const calls = [];
  const f = ui((path, method, data) => {
    calls.push({ path, data });
    if (path === '/api/workbench/chats') return { id: 'legacy-created', provider: 'claude', options: {} };
    return { id: 'legacy-created', provider: 'claude', options: { claude: data.options } };
  });
  f.state.providerPreferencesReady = false;
  f.state.partialProviderPermissions = false;
  await f.switchProvider('claude');
  f.saveOptions(PROVIDERS.claude, { permissionMode: 'auto', model: 'fixture-opus', effort: 'high' });
  await f.createDraftChat('fixture'); await f.settled();
  assert.equal(f.opts().permissionMode, 'auto'); assert.equal(f.opts().model, 'fixture-opus');
  assert.deepEqual(calls.map(row => row.path), ['/api/workbench/chats', '/api/chats/legacy-created']);
});

test('an untouched new conversation uses the latest server permissions instead of a stale window default', async () => {
  let sent;
  const f = ui((path, method, data) => {
    sent = data;
    return { id: 'fresh', provider: 'claude', options: { claude: { permissionMode: 'auto', model: '', effort: '' } } };
  });
  f.state.providerPermissions.claude = { permissionMode: 'plan' };
  await f.switchProvider('claude');
  await assert.rejects(f.createDraftChat(), /请选择模型/);
  await f.createDraftChat({ requireModel: false });
  assert.deepEqual(sent.options, {});
  assert.equal(f.opts().permissionMode, 'auto');
});

test('draft speed and a model edit retain Codex read-only and Claude bypass permissions at creation', async () => {
  for (const [id, permissions] of [['codex', { permissionMode: 'ask', sandbox: 'read-only' }],
    ['claude', { permissionMode: 'bypassPermissions' }]]) {
    let globals = permissions;
    const f = ui((path, method, data) => {
      if (path === '/api/providers/' + id + '/permissions') {
        assert.deepEqual(data, { fastMode: true, partial: true });
        return globals = { ...globals, fastMode: data.fastMode };
      }
      assert.equal(path, '/api/workbench/chats');
      return { id: 'new-chat', provider: id, options: { [id]: validateOptions(id, { ...globals, ...data.options[id] }) } };
    });
    f.state.providerPermissions[id] = { ...permissions };
    await f.switchProvider(id);
    await f.saveDirectFastMode(PROVIDERS[id], { checked: true });
    assert.equal(Object.hasOwn(f.state.options, id), false);
    f.saveOptions(PROVIDERS[id], { ...f.opts(), model: 'fixture-model' });
    for (const read of [f.opts(), f.providerSavedOptions(PROVIDERS[id])]) {
      assert.equal(read.fastMode, true);
      assert.equal(read.permissionMode, permissions.permissionMode);
      if (id === 'codex') assert.equal(read.sandbox, 'read-only');
    }
    await f.createDraftChat();
    assert.deepEqual(plain(f.state.chat.options[id]), validateOptions(id, { ...permissions, fastMode: true, model: 'fixture-model' }));
  }
});

test('global permissions preserve legacy Codex read-only state on old backends', async () => {
  const requests = [];
  const f = ui((...args) => { requests.push(args); return {}; });
  f.state.partialProviderPermissions = false;
  f.state.providerPermissions.codex = { permissionMode: 'ask', sandbox: 'read-only' };
  f.state.providers = f.state.providers.map(p => ({ ...p, installed: true }));
  await f.switchProvider('codex');
  f.state.options.codex = { model: 'fixture', fastMode: false };
  const draft = f.state.options.codex;
  const menu = f.permissionsMenu(); menu.open();
  assert.equal(menu.trigger.textContent, '只读');
  await menu.apply('full-access');
  assert.deepEqual(requests, []);
  assert.equal(f.state.options.codex, draft);
  assert.equal(f.opts().sandbox, 'read-only');
});

test('composer permissions save globally after a pending speed save', async () => {
  const release = Promise.withResolvers();
  const requests = [];
  const database = { permissionMode: 'ask', sandbox: 'workspace-write', model: 'fixture', fastMode: false };
  const f = ui(async (path, method, data) => {
    requests.push({ path, method, data });
    assert.equal(path, '/api/providers/codex/permissions');
    if (Object.hasOwn(data, 'fastMode')) {
      await release.promise;
      database.fastMode = data.fastMode;
    } else {
      assert.deepEqual(data, { permissionMode: 'full-access', sandbox: 'danger-full-access', partial: true, applyToChats: true });
      Object.assign(database, { permissionMode: data.permissionMode, sandbox: data.sandbox });
    }
    const { model, ...saved } = database;
    return saved;
  });
  f.state.chat = { id: 'codex-chat', provider: 'codex', options: { codex: { ...database } } };
  const fast = f.saveDirectFastMode(PROVIDERS.codex, { checked: true });
  const menu = f.permissionsMenu(); menu.open();
  assert.ok(menu.items.some(item => item.value === 'ask' && item.checked));
  const apply = menu.apply('full-access');
  assert.equal(menu.trigger.disabled, true);
  await Promise.resolve();
  assert.equal(requests.filter(request => request.data.applyToChats).length, 0);
  release.resolve();
  await Promise.all([fast, apply]);
  assert.equal(requests.length, 2);
  assert.deepEqual(plain(f.state.chat.options.codex), database);
  assert.equal(f.state.options.codex.sandbox, 'danger-full-access');
  assert.equal(menu.toast.textContent, '权限已更新，下一条消息生效');
  assert.equal(menu.trigger.disabled, false);
});

test('a model edit queued behind a pending speed change cannot write the previous speed', async () => {
  const reply = Promise.withResolvers();
  const database = { permissionMode: 'plan', fastMode: false, model: 'old' };
  const f = ui(async (path, method, data) => {
    if (path === '/api/providers/claude/permissions') {
      await reply.promise;
      database.fastMode = data.fastMode;
      return { permissionMode: database.permissionMode, fastMode: database.fastMode };
    }
    assert.deepEqual(data.options, { model: 'new' });
    Object.assign(database, data.options);
    return {};
  });
  f.state.chat = { id: 'chat', provider: 'claude', options: { claude: { ...database } } };
  const pending = f.saveDirectFastMode(PROVIDERS.claude, { checked: true });
  f.saveOptions(PROVIDERS.claude, { ...f.opts(), model: 'new' });
  reply.resolve();
  await pending;
  await f.settled();
  assert.deepEqual(database, { permissionMode: 'plan', fastMode: true, model: 'new' });
  assert.equal(f.opts().fastMode, true);
  assert.equal(f.opts().model, 'new');
});

test('a rejected speed save restores the control and releases the message save chain', async () => {
  const calls = [];
  const f = ui((path, method, data) => {
    calls.push(path);
    if (path === '/api/providers/claude/permissions') throw new Error('Speed save rejected');
    assert.equal(path, '/api/chats/chat/messages');
    assert.equal(data.text, 'Send after failure');
    return { accepted: true };
  });
  f.state.chat = { id: 'chat', provider: 'claude', options: { claude: { fastMode: false } } };
  const input = { checked: true };
  await f.saveDirectFastMode(PROVIDERS.claude, input);
  assert.equal(input.checked, false);
  await f.settled();
  assert.equal((await f.sendMessage('Send after failure', { preserveDraft: true })).accepted, true);
  assert.deepEqual(calls, ['/api/providers/claude/permissions', '/api/chats/chat/messages']);
});

test('an older provider settings endpoint receives no partial write from the draft or direct controls', async () => {
  const f = ui(() => assert.fail('Legacy server must receive no request'));
  f.state.partialProviderPermissions = false;
  await f.switchProvider('claude');
  const speed = { checked: true };
  await f.saveDirectFastMode(PROVIDERS.claude, speed);
  assert.equal(speed.checked, false);
  f.saveOptions(PROVIDERS.claude, { ...f.opts(), permissionMode: 'bypassPermissions' });
  assert.equal(f.opts().permissionMode, 'plan');
  assert.deepEqual(plain(f.state.options), {});
  await f.settled();
});

test('fast mode hints use exact models before unique aliases and distinguish unknown capabilities', () => {
  const { fastModeDescription: description } = ui(() => ({}));
  const claude = [{ id: 'sonnet', resolvedModel: 'claude-sonnet-5', supportsFastMode: false }];
  const unsupported = '当前模型不支持快速模式。';
  assert.equal(description('claude', claude, 'claude-sonnet-5'), unsupported);
  assert.notEqual(description('claude', [...claude, { id: 'other', resolvedModel: 'claude-sonnet-5' }], 'claude-sonnet-5'), unsupported);
  assert.notEqual(description('claude', [...claude, { id: 'claude-sonnet-5', supportsFastMode: true }], 'claude-sonnet-5'), unsupported);
  assert.equal(description('codex', [{ id: 'gpt', serviceTiers: [{ id: 'ultrafast' }] }], 'gpt'), unsupported);
  assert.equal(description('codex', [{ id: 'gpt', serviceTiers: [{ id: 'priority' }] }], 'gpt'), '可能消耗更多额度');
  assert.equal(description('codex', [{ id: 'gpt' }], 'gpt'), '可能消耗更多额度');
  assert.equal(description('codex', undefined, 'gpt'), '可能消耗更多额度');
});
