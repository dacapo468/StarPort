import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Store } from '../src/storage.mjs';
import { ProviderPreferences } from '../src/provider-preferences.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { companionOptions, Workflows } from '../src/workflows.mjs';
import { TemplatesManager } from '../src/templates.mjs';
import { runCli } from '../src/adapters/cli.mjs';
import { fileURLToPath } from 'node:url';
import { codexPermissions } from '../src/codex-permissions.mjs';

const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  list: async () => Object.values(PROVIDERS), probe: async () => ({ nativeAutoReview: true }), record() {} };

async function fixture(t, implementations = {}, registryOverrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-provider-prefs-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, registry: { ...registry, ...registryOverrides }, implementations });
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  const port = await hub.listen();
  const request = async (path, method = 'GET', data, expectedStatus) => {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, { method,
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const body = await response.json();
    if (expectedStatus) assert.equal(response.status, expectedStatus, JSON.stringify(body));
    else assert.ok(response.ok, JSON.stringify(body));
    return body;
  };
  return { hub, request, dataDir };
}

async function until(check) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(check());
}

test('upgrade seeds permissions from recent local use, excluding hidden desks and imported sessions, and persists across restart', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'starport-pref-store-')), 'hub.sqlite');
  let store = new Store(file);
  const add = (options, text) => {
    const chat = store.newChat({ provider: 'claude', options });
    store.message(chat.id, 'user', 'claude', text); return chat;
  };
  add({ claude: { permissionMode: 'auto', model: 'fixture-opus', effort: 'high', worktree: true } }, 'real use');
  add({ claude: { permissionMode: 'bypassPermissions' }, desk: { parentChatId: 'fictional' } }, 'internal desk');
  const imported = add({ claude: { permissionMode: 'plan' } }, 'imported history');
  store.db.prepare('INSERT INTO history_imports VALUES(?,?,?,?)').run('claude', 'external', imported.id, new Date().toISOString());
  let prefs = new ProviderPreferences(store);
  assert.deepEqual(prefs.all().claude, { permissionMode: 'auto' });
  const next = prefs.newChatOptions();
  assert.equal(next.claude.permissionMode, 'auto'); assert.equal(next.claude.model, ''); assert.equal(next.claude.worktree, false);
  prefs.remember('codex', { permissionMode: 'full-access' });
  prefs.remember('antigravity', { permissionMode: 'configured', sandbox: false });
  store.close(); store = new Store(file); prefs = new ProviderPreferences(store);
  assert.equal(prefs.all().codex.permissionMode, 'full-access');
  assert.equal(prefs.all().codex.sandbox, 'danger-full-access');
  assert.deepEqual(prefs.all().antigravity, { permissionMode: 'configured', sandbox: false });
  assert.throws(() => prefs.remember('claude', { permissionMode: 'made-up' }));
  assert.equal(prefs.all().claude.permissionMode, 'auto'); store.close();
});

test('permission-only edits and repeated tool switches retain each conversation model, effort and permission', async t => {
  const { hub, request } = await fixture(t);
  const chat = await request('/chats', 'POST', { workspace: process.cwd(), options: {
    codex: { model: 'fixture-gpt', effort: 'high', permissionMode: 'full-access' },
    claude: { model: 'fixture-opus', effort: 'xhigh', permissionMode: 'auto' }
  } });
  const patch = data => request('/chats/' + chat.id, 'PATCH', data);
  await patch({ options: { permissionMode: 'auto-review' } });
  assert.equal(hub.store.chat(chat.id).options.codex.model, 'fixture-gpt');
  assert.equal(hub.store.chat(chat.id).options.codex.effort, 'high');
  for (let i = 0; i < 3; i++) {
    const cc = await patch({ provider: 'claude' });
    assert.equal(cc.options.claude.permissionMode, 'auto'); assert.equal(cc.options.claude.effort, 'xhigh');
    const cx = await patch({ provider: 'codex' });
    assert.equal(cx.options.codex.permissionMode, 'auto-review'); assert.equal(cx.options.codex.model, 'fixture-gpt');
  }
  const response = await request('/chats/' + chat.id);
  assert.equal(response.chat.options.claude.model, 'fixture-opus');
});

test('fresh chats snapshot recent permissions for every tool, explicit choices win, and old conversations remain independent', async t => {
  const { hub, request } = await fixture(t);
  const old = await request('/chats', 'POST', { workspace: process.cwd(), provider: 'claude' });
  await request('/providers/claude/permissions', 'PATCH', { permissionMode: 'auto', applyToChats: false });
  await request('/providers/codex/permissions', 'PATCH', { permissionMode: 'full-access' });
  const fresh = await request('/chats', 'POST', { workspace: process.cwd() });
  assert.equal(fresh.options.claude.permissionMode, 'auto');
  assert.equal(fresh.options.codex.permissionMode, 'full-access');
  await request('/providers/claude/permissions', 'PATCH', { permissionMode: 'bypassPermissions', applyToChats: false });
  const switched = await request('/chats/' + fresh.id, 'PATCH', { provider: 'claude' });
  assert.equal(switched.options.claude.permissionMode, 'auto');
  assert.equal(hub.store.chat(old.id).options.claude.permissionMode, 'plan');
  const explicit = await request('/chats', 'POST', { provider: 'claude', workspace: process.cwd(), options: { claude: { permissionMode: 'default' } } });
  assert.equal(explicit.options.claude.permissionMode, 'default');
  const state = await request('/state'); assert.equal(state.providerPermissions.claude.permissionMode, 'bypassPermissions');
  const legacy = hub.store.newChat({ workspace: process.cwd(), options: { codex: { model: 'legacy', permissionMode: 'ask' } } });
  const firstCC = await request('/chats/' + legacy.id, 'PATCH', { provider: 'claude' });
  assert.equal(firstCC.options.claude.permissionMode, 'bypassPermissions');
  assert.equal(firstCC.options.codex.model, 'legacy');
});

test('normal runs update recent permissions; hidden companions and failed edits cannot overwrite them', async t => {
  let release;
  const { hub, request } = await fixture(t, { claude: async ({ emit }) => {
    await new Promise(resolve => release = resolve); emit({ type: 'final-answer', text: 'Fixture done' });
  } });
  await request('/providers/claude/permissions', 'PATCH', { permissionMode: 'auto' });
  const chat = hub.store.newChat({ provider: 'claude', workspace: process.cwd(),
    options: { claude: { model: 'fixture', permissionMode: 'acceptEdits' } } });
  await hub.runner.start(chat.id, 'fixture');
  assert.equal(hub.runner.preferences.all().claude.permissionMode, 'acceptEdits');
  const saved = hub.runner.active.get(chat.id).done;
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const response = await fetch(`http://127.0.0.1:${hub.server.address().port}/api/chats/${chat.id}`, {
    method: 'PATCH', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ options: { permissionMode: 'bypassPermissions' } }) });
  assert.equal(response.status, 409); assert.equal(hub.runner.preferences.all().claude.permissionMode, 'acceptEdits');
  release(); await saved;
  const desk = hub.store.newChat({ provider: 'claude', workspace: process.cwd(),
    options: { claude: { model: 'fixture', permissionMode: 'plan' }, desk: { parentChatId: chat.id } } });
  release = null; await hub.runner.start(desk.id, 'internal fixture', [], { desk: true });
  const deskDone = hub.runner.active.get(desk.id).done;
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal(hub.runner.preferences.all().claude.permissionMode, 'acceptEdits'); release(); await deskDone;
});

test('provider work modes, speed and Codex read-only round-trip and survive restart', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'starport-modes-')), 'hub.sqlite');
  let store = new Store(file);
  let prefs = new ProviderPreferences(store);
  const codex = { permissionMode: 'ask', sandbox: 'read-only', mode: 'plan', fastMode: true };
  const antigravity = { permissionMode: 'configured', sandbox: false, mode: 'accept-edits' };
  const claude = { permissionMode: 'dontAsk', fastMode: true };
  assert.deepEqual(prefs.remember('codex', { permissionMode: 'read-only', mode: 'plan', fastMode: true }), codex);
  for (const [id, settings] of Object.entries({ antigravity, claude })) assert.deepEqual(prefs.remember(id, settings), settings);
  store.close();
  store = new Store(file);
  prefs = new ProviderPreferences(store);
  for (const [id, settings] of Object.entries({ codex, antigravity, claude })) assert.deepEqual(prefs.all()[id], settings);
  assert.deepEqual(prefs.remember('codex', { permissionMode: 'ask', mode: 'chat', fastMode: false }),
    { permissionMode: 'ask', sandbox: 'workspace-write' });
  assert.deepEqual(prefs.remember('antigravity', { ...antigravity, mode: 'auto' }), { permissionMode: 'configured', sandbox: false });
  assert.deepEqual(prefs.remember('claude', { ...claude, fastMode: false }), { permissionMode: 'dontAsk' });
  store.close();
});

test('global permission changes update ordinary chats, normalize companions and preserve explicit room read-only', async t => {
  const { hub, request } = await fixture(t);
  const companion = hub.workflows.createCompanion({ name: 'Codex', provider: 'codex',
    options: { permissionMode: 'full-access', mode: 'chat', fastMode: true } });
  const chat = await request('/chats', 'POST', { workspace: process.cwd(), options: { codex: { model: 'saved' } } });
  const room = hub.store.group('只读房间');
  hub.workflows.addMember(room.id, companion.id);
  hub.workflows.setMemberConfig(room.id, companion.id, { options: { permissionMode: 'read-only' } });
  const roomChat = hub.store.newChat({ group_id: room.id, workspace: process.cwd(), provider: 'codex',
    options: { codex: { permissionMode: 'ask', sandbox: 'read-only' } } });
  hub.store.setSetting('world.chatCompanions', { [roomChat.id]: companion.id });
  await request('/providers/codex/permissions', 'PATCH', { permissionMode: 'read-only', mode: 'plan' });
  let effective = hub.workflows.companion(companion.id);
  assert.equal(effective.rawOptions.permissionMode, '');
  assert.equal(effective.options.permissionMode, 'read-only');
  assert.equal(hub.workflows.deskOptionsFor(effective).sandbox, 'read-only');
  assert.equal(hub.store.chat(chat.id).options.codex.model, 'saved');
  assert.equal(hub.store.chat(chat.id).options.codex.mode, 'plan');
  await request('/providers/codex/permissions', 'PATCH', { permissionMode: 'full-access', fastMode: true });
  effective = hub.workflows.companion(companion.id);
  assert.equal(effective.options.permissionMode, 'full-access');
  assert.equal(hub.store.chat(chat.id).options.codex.fastMode, true);
  assert.equal(hub.store.chat(roomChat.id).options.codex.sandbox, 'read-only');
  assert.equal(hub.workflows.deskOptionsFor(hub.workflows.effectiveCompanion(companion.id, room.id)).sandbox, 'read-only');
});

test('partial speed and permission edits clear only their own companion overrides', async t => {
  const { hub, request } = await fixture(t);
  const path = '/providers/claude/permissions';
  await request(path, 'PATCH', { permissionMode: 'bypassPermissions' });
  const buddy = hub.workflows.createCompanion({ name: 'Claude', provider: 'claude',
    options: { permissionMode: 'plan', fastMode: false } });
  const chat = await request('/chats', 'POST', { provider: 'claude', workspace: process.cwd(),
    options: { claude: { model: 'saved', permissionMode: 'plan' } } });
  await request(path, 'PATCH', { fastMode: true, partial: true });
  assert.deepEqual(hub.workflows.companion(buddy.id).options, { permissionMode: 'plan', fastMode: true });
  assert.equal(hub.store.chat(chat.id).options.claude.permissionMode, 'plan');
  assert.equal(hub.store.chat(chat.id).options.claude.fastMode, true);
  hub.workflows.updateCompanion(buddy.id, { options: { permissionMode: 'plan', fastMode: false } });
  await request(path, 'PATCH', { permissionMode: 'auto', partial: true });
  assert.deepEqual(hub.workflows.companion(buddy.id).options, { permissionMode: 'auto', fastMode: false });
  assert.equal(hub.store.chat(chat.id).options.claude.fastMode, true);
  assert.equal(hub.store.chat(chat.id).options.claude.model, 'saved');
});

test('partial Codex edits keep companion restrictions, work mode and speed independent', async t => {
  const { hub, request } = await fixture(t);
  const path = '/providers/codex/permissions';
  await request(path, 'PATCH', { permissionMode: 'full-access', mode: 'plan', fastMode: true });
  const buddy = hub.workflows.createCompanion({ name: 'Codex', provider: 'codex', access:'readonly',
    options: { permissionMode: 'read-only', mode: 'chat', fastMode: false } });
  const chat = await request('/chats', 'POST', { provider: 'codex', workspace: process.cwd(), companionId:buddy.id });
  await request(path, 'PATCH', { mode: 'chat', partial: true });
  assert.deepEqual(hub.workflows.companion(buddy.id).rawOptions, { permissionMode: 'read-only', fastMode: false });
  assert.equal(hub.store.chat(chat.id).options.codex.sandbox, 'read-only');
  assert.equal(hub.store.chat(chat.id).options.codex.fastMode, true);
  await request(path,'PATCH',{fastMode:false,partial:true});
  assert.equal(hub.store.chat(chat.id).options.codex.sandbox,'read-only');
  assert.equal(hub.store.chat(chat.id).options.codex.mode,'chat');
  assert.equal(hub.store.chat(chat.id).options.codex.fastMode,false);
  await request(path,'PATCH',{permissionMode:'ask',sandbox:'workspace-write',partial:true});
  assert.equal(hub.store.chat(chat.id).options.codex.sandbox,'workspace-write');
  assert.equal(hub.store.chat(chat.id).options.codex.mode,'chat');
  assert.equal(hub.store.chat(chat.id).options.codex.fastMode,false);
});

test('partner turns, queue snapshots and non-permission edits cannot change the permission or speed defaults', async t => {
  const seen = [];
  const { hub, request } = await fixture(t, { claude: async ({ options, emit }) => {
    seen.push([options.permissionMode, options.fastMode]);
    emit({ type: 'final-answer', text: 'Fixture done' });
  } });
  await request('/providers/claude/permissions', 'PATCH', { permissionMode: 'plan', fastMode: true, partial: true });
  const partner = hub.workflows.createCompanion({ name: 'Claude', provider: 'claude', model: 'fixture',
    options: { permissionMode: 'bypassPermissions', fastMode: false } });
  const newChat = () => request('/chats', 'POST', { provider: 'claude', workspace: process.cwd(),
    options: { claude: { model: 'fixture' } } });
  const bound = await newChat();
  hub.store.setSetting('world.chatCompanions', { [bound.id]: partner.id });
  await request('/chats/' + bound.id, 'PATCH', { options: { permissionMode: 'bypassPermissions' } });
  await hub.runner.start(bound.id, 'Partner turn');
  await hub.runner.active.get(bound.id)?.done;
  assert.deepEqual(seen, [['bypassPermissions', false]]);
  const globals = { permissionMode: 'plan', fastMode: true };
  assert.deepEqual((await request('/state')).providerPermissions.claude, globals);
  const direct = await newChat();
  assert.equal(direct.options.claude.fastMode, true);
  assert.equal(direct.options.claude.permissionMode, 'plan');
  const stale = hub.store.newChat({ provider: 'claude', workspace: process.cwd(),
    options: { claude: { permissionMode: 'bypassPermissions', fastMode: false } } });
  await request('/chats/' + stale.id, 'PATCH', { options: { model: 'saved-model' } });
  assert.deepEqual((await request('/state')).providerPermissions.claude, globals);
  hub.runner.enqueue(direct.id, { text: 'Old queued turn', clientId: 'older-speed', provider: 'claude',
    options: { permissionMode: 'bypassPermissions', fastMode: false } });
  await until(() => seen.length === 2);
  await hub.runner.active.get(direct.id)?.done;
  assert.deepEqual(seen, [['bypassPermissions', false], ['bypassPermissions', false]]);
  assert.deepEqual((await request('/state')).providerPermissions.claude, globals);
  const fresh = await newChat();
  assert.equal(fresh.options.claude.fastMode, true);
  assert.equal(fresh.options.claude.permissionMode, 'plan');
});

test('bound and queued Codex turns use the companion’s read-only settings instead of stale full-access snapshots', async t => {
  const seen = [];
  const { hub, request } = await fixture(t, { codex: async ({ options, emit }) => {
    seen.push({ ...options, ...codexPermissions(options, process.cwd()) });
    emit({ type: 'final-answer', text: 'Done' });
  } }, { models: async () => ({ models: [{ id: 'queued-model', effort: { choices: [{ value: 'high' }] } }] }) });
  const provider = '/providers/codex/permissions';
  await request(provider, 'PATCH', { permissionMode: 'full-access' });
  const room = hub.store.group('Read-only room');
  const buddy = hub.workflows.createCompanion({ name: 'Codex', provider: 'codex', model: 'fixture' });
  const other = hub.workflows.createCompanion({ name: 'Other', provider: 'codex', model: 'fixture',
    options: { permissionMode: 'full-access' } });
  hub.workflows.addMember(room.id, buddy.id);
  const chat = await request('/chats', 'POST', { provider: 'codex', group_id: room.id, workspace: process.cwd(),
    options: { codex: { model: 'fixture' } } });
  hub.store.setSetting('world.chatCompanions', { [chat.id]: buddy.id });
  await request(provider, 'PATCH', { fastMode: true, partial: true });
  hub.workflows.updateCompanion(buddy.id, { options: { permissionMode: 'read-only', fastMode: false } });
  assert.equal(hub.workflows.deskOptionsFor(hub.workflows.companion(buddy.id)).sandbox, 'read-only');
  await request('/chats/' + chat.id, 'PATCH', { options: { permissionMode: 'full-access' } });
  for (const companionId of [null, other.id]) {
    await hub.runner.start(chat.id, 'Bound turn', [], { companionId });
    await hub.runner.active.get(chat.id)?.done;
  }
  const legacyTarget = { companion: { id: buddy.id }, options: {
    model: 'queued-model', effort: 'high', fastMode: true, permissionMode: 'full-access'
  } };
  const stamp = new Date().toISOString();
  hub.store.db.prepare(`INSERT INTO queued_messages
    (id,chat_id,provider,content,state,revision,client_id,details,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    'legacy-queue', chat.id, 'codex', 'Queued turn', 'held', 0, 'queued-fixture', JSON.stringify(legacyTarget), stamp, stamp);
  assert.equal(hub.store.queue.get(chat.id, 'legacy-queue').details.options.fastMode, true);
  await hub.runner.dispatchQueue(chat.id, 'legacy-queue', 0);
  await until(() => seen.length === 3);
  await hub.runner.active.get(chat.id)?.done;
  for (const options of seen) {
    assert.equal(options.permissionMode, 'ask');
    assert.equal(options.sandbox, 'read-only');
    assert.deepEqual(options.sandboxPolicy, { type: 'readOnly', networkAccess: false });
    assert.equal(options.approvalPolicy, 'on-request');
  }
  assert.deepEqual(seen.map(options => options.fastMode), [false, false, true]);
  assert.equal(seen[2].model, 'queued-model');
  assert.equal(seen[2].effort, 'high');
  assert.equal(hub.store.lastAssistant(chat.id).details.replyAuthor.gearName, undefined);
  assert.equal(hub.workflows.lastDirectGearIds()[room.id]?.[buddy.id], undefined);
});

test('legacy chat speed follows global only when absent, with the original Codex sandbox', async t => {
  const seen = [];
  const record = async ({ options, emit }) => {
    seen.push(options);
    emit({ type: 'final-answer', text: 'Done' });
  };
  const { hub, request } = await fixture(t, { codex: record, claude: record });
  for (const provider of ['claude', 'codex']) {
    await request('/providers/' + provider + '/permissions', 'PATCH', { fastMode: true, partial: true });
  }
  for (const [provider, options] of [['claude', {}], ['claude', { claude: {} }],
    ['claude', { claude: { fastMode: false } }], ['codex', {}]]) {
    const chat = hub.store.newChat({ provider, workspace: process.cwd(), options });
    hub.store.updateChat(chat.id, { options: { ...chat.options, [provider]: { ...chat.options[provider], model: 'fixture' } } });
    await hub.runner.start(chat.id, 'Legacy turn');
    await hub.runner.active.get(chat.id)?.done;
  }
  assert.deepEqual(seen.map(options => options.fastMode), [true, true, false, true]);
  assert.equal(seen[3].sandbox, 'read-only');
  assert.equal(seen[3].permissionMode, 'ask');
});

test('bound turns retain Claude plan and Codex goal under the active companion permission ceiling', async t => {
  const seen = [];
  const record = async ({ options, emit }) => {
    seen.push(options);
    emit({ type: 'final-answer', text: 'Done' });
  };
  const { hub, request } = await fixture(t, { claude: record, codex: record },
    { probe: async () => ({ nativeGoal: true, nativePlan: true, nativeAutoReview: true }) });
  const room = hub.store.group('Room restrictions');
  async function boundChat(provider, chatOptions, companionOptions) {
    const partner = hub.workflows.createCompanion({ name: provider, provider, model: 'fixture', options:companionOptions });
    const chat = hub.store.newChat({ provider, group_id: room.id, workspace: process.cwd(),
      options: { [provider]: { model: 'fixture', ...chatOptions } } });
    hub.store.setSetting('world.chatCompanions', { ...hub.store.setting('world.chatCompanions', {}), [chat.id]: partner.id });
    return chat.id;
  }
  async function start(id) {
    await hub.runner.start(id, 'Check restrictions');
    await hub.runner.active.get(id)?.done;
    return seen.at(-1);
  }
  const claude = await boundChat('claude', { permissionMode: 'bypassPermissions' }, { permissionMode: 'bypassPermissions' });
  await request('/chats/' + claude, 'PATCH', { options: { permissionMode: 'plan' } });
  await request('/providers/claude/permissions', 'PATCH', { fastMode: true, partial: true });
  assert.equal(hub.store.chat(claude).options.claude.permissionMode, 'plan');
  assert.equal((await start(claude)).permissionMode, 'plan');
  for (const scenario of [
    { chat: 'full-access', room: 'auto-review', sandbox: 'workspace-write', reviewer: 'auto_review', mode: 'goal' },
    { chat: 'ask', room: 'auto-review', sandbox: 'workspace-write', reviewer: 'user', mode: 'goal' },
    { chat: 'full-access', room: 'read-only', sandbox: 'read-only', reviewer: 'user', mode: 'goal' },
    { chat: 'full-access', room: 'read-only', sandbox: 'read-only', reviewer: 'user', mode: 'plan' }
  ]) {
    const id = await boundChat('codex', { permissionMode: scenario.chat, mode: 'goal', objective: 'Verify isolation' },
      { permissionMode: scenario.room, mode: scenario.mode === 'plan' ? 'plan' : 'chat' });
    const options = await start(id);
    assert.equal(options.mode, scenario.mode);
    assert.equal(options.sandbox, scenario.sandbox);
    const { approvalPolicy, approvalsReviewer, sandboxPolicy } = codexPermissions(options, process.cwd());
    assert.equal(approvalPolicy, 'on-request');
    assert.equal(approvalsReviewer, scenario.reviewer);
    assert.equal(sandboxPolicy.type, scenario.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite');
  }
});

test('queue steering checks the target partner and permissions, then dispatches rejected rows read-only in FIFO order', async t => {
  const release = Promise.withResolvers(), steered = [], turns = [];
  const { hub, request } = await fixture(t, { codex: async ({ prompt, options, setControl, emit }) => {
    turns.push({ prompt, options, policy: codexPermissions(options, process.cwd()) });
    if (turns.length === 1) {
      setControl({ inputMode: 'steer', steer: text => steered.push(text), stop: release.resolve });
      await release.promise;
    }
    emit({ type: 'final-answer', text: 'Done' });
  } });
  t.after(release.resolve);
  await request('/providers/codex/permissions', 'PATCH', { permissionMode: 'full-access' });
  const active = hub.workflows.createCompanion({ name: 'Current', provider: 'codex', model: 'fixture', options: { permissionMode: 'full-access' } });
  const readOnly = hub.workflows.createCompanion({ name: 'Read only', provider: 'codex', model: 'fixture', options: { permissionMode: 'read-only' } });
  const samePermissions = hub.workflows.createCompanion({ name: 'Other full access', provider: 'codex', model: 'fixture',
    options: { permissionMode: 'full-access' } });
  const room = hub.store.group('Queue boundaries');
  for (const partner of [active, readOnly, samePermissions]) hub.workflows.addMember(room.id, partner.id);
  const chat = await request('/chats', 'POST', { provider: 'codex', group_id: room.id, workspace: process.cwd(),
    options: { codex: { model: 'fixture' } } });
  hub.store.setSetting('world.chatCompanions', { [chat.id]: active.id });
  await hub.runner.start(chat.id, 'Full-access turn');
  await until(() => hub.runner.state(chat.id)?.inputReady);
  const runId = hub.runner.state(chat.id).id;
  const enqueue = (partner, suffix, options) => hub.runner.enqueue(chat.id, {
    provider: 'codex', companion: { id: partner.id }, options, text: suffix, clientId: 'steer-' + suffix
  }).queued;
  const rows = [
    enqueue(readOnly, 'different-partner', { permissionMode: 'full-access' }),
    enqueue(active, 'stricter-same-partner', { permissionMode: 'ask', sandbox: 'read-only' }),
    enqueue(samePermissions, 'different-partner-same-permissions', { permissionMode: 'full-access' })
  ];
  assert.equal(hub.runner.state(chat.id).companionId, active.id);
  assert.deepEqual(hub.runner.state(chat.id).steerableQueueIds, []);
  for (const row of rows) {
    await assert.rejects(hub.runner.steerQueued(chat.id, row.id, { revision: row.revision, runId }), { status: 409 });
    assert.deepEqual(hub.store.queue.get(chat.id, row.id), row);
  }
  const changed = enqueue(active, 'room-tightened-before-delivery', { permissionMode: 'full-access' });
  assert.deepEqual(hub.runner.state(chat.id).steerableQueueIds, [changed.id]);
  const steering = hub.runner.steerQueued(chat.id, changed.id, { revision: changed.revision, runId });
  hub.workflows.updateCompanion(active.id, { options: { permissionMode: 'read-only' } });
  hub.workflows.updateCompanion(samePermissions.id, { options: { permissionMode: 'read-only' } });
  await assert.rejects(steering, { status: 409 });
  assert.equal(hub.store.queue.get(chat.id, changed.id).state, 'queued');
  assert.deepEqual(hub.runner.state(chat.id).steerableQueueIds, []);
  assert.ok(!hub.store.messages(chat.id).some(message => message.details.guidance));
  assert.deepEqual(steered, []);
  release.resolve();
  await until(() => turns.length === 5 && !hub.runner.active.has(chat.id));
  assert.deepEqual(turns.map(turn => turn.policy.sandbox), ['danger-full-access', 'read-only', 'read-only', 'read-only', 'read-only']);
  assert.deepEqual(turns.map(turn => turn.policy.approvalPolicy), ['never', 'on-request', 'on-request', 'on-request', 'on-request']);
  assert.match(turns[1].prompt, /different-partner/);
  assert.match(turns[2].prompt, /stricter-same-partner/);
  assert.match(turns[3].prompt, /different-partner-same-permissions/);
  assert.match(turns[4].prompt, /room-tightened-before-delivery/);
  assert.deepEqual(steered, []);
  assert.deepEqual(hub.store.queue.list(chat.id), []);
});

test('a cached Codex catalog prevents requesting priority only for explicitly unsupported models', async t => {
  const seen = [];
  const { hub } = await fixture(t, { codex: async ({ options, emit }) => {
    seen.push(options.fastMode);
    emit({ type: 'final-answer', text: 'Done' });
  } }, {
    models: async () => assert.fail('No catalog query required for a speed-only turn'),
    knownModels: () => ({ models: [
      { id: 'standard', serviceTiers: [{ id: 'ultrafast' }] },
      { id: 'fast', serviceTiers: [{ id: 'priority' }] },
      { id: 'unspecified' }
    ] })
  });
  for (const model of ['standard', 'fast', 'unspecified', 'missing']) {
    const chat = hub.store.newChat({ workspace: process.cwd(), options: { codex: { model, fastMode: true } } });
    await hub.runner.start(chat.id, 'Check capability');
    await hub.runner.active.get(chat.id)?.done;
    assert.equal(hub.store.chat(chat.id).options.codex.fastMode, true);
  }
  assert.deepEqual(seen, [false, true, true, true]);
});

test('companion template export and import preserve raw speed inheritance', async t => {
  const {hub,request}=await fixture(t);
  const path='/providers/claude/permissions';
  await request(path,'PATCH',{fastMode:true,partial:true});
  const templates=[];
  for(const [name,fastMode] of [['Inherited',undefined],['Explicit on',true],['Explicit off',false]]){
    const buddy=hub.workflows.createCompanion({name,provider:'claude',options:fastMode===undefined?{}:{fastMode}});
    const portable=await request('/templates/companions/'+buddy.id+'/export');
    assert.equal(portable.template.options.fastMode,fastMode);
    assert.equal(hub.workflows.deskOptionsFor(buddy).fastMode,fastMode??true);
    templates.push(portable);
  }
  await request(path,'PATCH',{fastMode:false,partial:true});
  const speeds={};
  for(const portable of templates){
    const {imported:[item]}=await request('/templates/companions/import','POST',portable);
    speeds[portable.template.name]=hub.workflows.deskOptionsFor(item).fastMode;
  }
  assert.deepEqual(speeds,{Inherited:false,'Explicit on':true,'Explicit off':false});
  assert.equal((await request('/state')).partialProviderPermissions,true);
  assert.equal((await request('/workflows/state')).partialProviderPermissions,true);
});

test('renaming an imported companion preserves its inherited speed',async t=>{
  const {hub,request}=await fixture(t);
  const path='/providers/claude/permissions';
  await request(path,'PATCH',{fastMode:true,partial:true});
  const source=hub.workflows.createCompanion({name:'Claude',provider:'claude',options:{}});
  const exported=await request('/templates/companions/'+source.id+'/export');
  const {imported:[item]}=await request('/templates/companions/import','POST',exported);
  assert.equal(hub.workflows.deskOptionsFor(item).fastMode,true);
  const saved=await request('/companions/'+item.id,'PATCH',{name:'Renamed'});
  assert.equal(saved.name,'Renamed');
  assert.equal(Object.hasOwn(saved.rawOptions,'fastMode'),false);
  await request(path,'PATCH',{fastMode:false,partial:true});
  assert.equal(hub.workflows.deskOptionsFor(hub.workflows.companion(item.id)).fastMode,false);
});

test('saving provider speed with a gear preserves a bound Claude chat?s plan mode through its next run', async t => {
  const seen = [];
  const { hub, request } = await fixture(t, { claude: async ({ options, emit }) => {
    seen.push(options);
    emit({ type: 'final-answer', text: 'Done' });
  } });
  await request('/providers/claude/permissions', 'PATCH', { permissionMode: 'bypassPermissions' });
  const partner = hub.workflows.createCompanion({ name: 'Claude', provider: 'claude', model: 'fixture' });
  const chat = await request('/chats', 'POST', { provider: 'claude', workspace: tmpdir(), companionId: partner.id,
    options: { claude: { model: 'fixture' } } });
  await request('/chats/' + chat.id, 'PATCH', { options: { permissionMode: 'plan' } });
  const { permissionDefaults } = await request('/workflows/state');
  const [gear] = partner.gears;
  await request('/companions/' + partner.id, 'PATCH', {
    gears: [{ ...gear, name: 'Fast' }], expectedGears: partner.gears,
    permissionEdit: { gearId: gear.id, expected: permissionDefaults.claude, changes: { fastMode: true } }
  });
  assert.equal(hub.store.chat(chat.id).options.claude.permissionMode, 'plan');
  assert.equal(hub.store.chat(chat.id).options.claude.fastMode, true);
  assert.equal((await request('/workflows/state')).permissionDefaults.claude.fastMode, true);
  await hub.runner.start(chat.id, 'Verify gear save preserves plan');
  await hub.runner.active.get(chat.id)?.done;
  assert.equal(seen.at(-1).permissionMode, 'plan');
  assert.equal(seen.at(-1).fastMode, true);
});

test('the first draft send binds the chosen partner before posting and saves its reply author', async t => {
  const seen = [];
  const { hub, request } = await fixture(t, { antigravity: async ({ options, emit }) => {
    seen.push(options.model);
    emit({ type: 'final-answer', text: 'Fixture answer' });
  } });
  const { workflows, store } = hub;
  const claude = workflows.createCompanion({ name: 'Claude', provider: 'claude', model: 'sonnet',
    gears: [{ id: 'agy', name: 'AGY', provider: 'antigravity', model: 'sonnet-agy' }], options: {} });
  const gemini = workflows.createCompanion({ name: 'Gemini', provider: 'antigravity', model: 'gemini', options: {} });
  const group = store.workbench.create({name:'AI fixture',workspace:tmpdir()});
  workflows.addMember(group.id, claude.id);
  workflows.addMember(group.id, gemini.id);
  workflows.rememberWorkbenchGear(group.id, claude.id, 'agy');
  const existing = await request('/workbench/chats', 'POST', {
    provider: 'antigravity', project_id: group.id, workspace: tmpdir(), companionId: claude.id, gearId: 'agy'
  });
  assert.equal(existing.provider, 'antigravity');
  assert.equal(existing.companionGears[claude.id], 'agy');
  const chatCount = () => store.db.prepare('SELECT count(*) AS count FROM chats').get().count;
  const count = chatCount();
  for (const companionId of ['missing-companion', 'invalid id']) {
    await request('/workbench/chats', 'POST', {
      provider: 'claude', project_id: group.id, workspace: tmpdir(), companionId
    }, 404);
    assert.equal(chatCount(), count);
  }
  await request('/workbench/chats', 'POST', {
    provider: 'claude', project_id: group.id, workspace: tmpdir(), companionId: gemini.id, gearId: 'missing'
  }, 409);
  assert.equal(chatCount(), count);
  assert.equal(workflows.members(group.id).filter(id => [claude.id, gemini.id].includes(id))[0], claude.id);

  const page = ({ groupId = group.id, legacy = false, failBinding = false, providerPreferencesReady = !legacy } = {}) => {
    const state = { chat: null, selected: 'antigravity', draftGroup: groupId, projects:[group],
      workspace: tmpdir(), messages: [], options: {}, providerPreferencesReady };
    const calls = [], errors = [];
    let failNextBinding = failBinding;
    const prompt = { value: 'First message', style: {}, scrollHeight: 20 }, send = {};
    const opts = () => state.chat?.options?.antigravity || state.options.antigravity || {};
    const api = async (path, method, body) => {
      calls.push({ path, method, body });
      if (failNextBinding && path.endsWith('/companion') && method === 'POST') {
        failNextBinding = false;
        throw new Error('binding failed');
      }
      const result = await request(path, method, body);
      if (legacy && path === '/workbench/chats' && method === 'POST') {
        delete result.boundCompanionId;
        // Emulate an old backend which ignores companionId at creation.
        const bindings = store.setting('world.chatCompanions');
        delete bindings[result.id];
        store.setSetting('world.chatCompanions', bindings);
      }
      return result;
    };
    const context = {
      state, api, opts, viewRevision: 0, coverOpen: false, saveChain: Promise.resolve(), liveSync: null,
      draftKey: () => state.chat?.id || 'new',
      $: selector => selector === '#prompt' ? prompt : selector === '#send' ? send : null,
      document: { readyState: 'loading', addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      StarportUI: {}, StarportWorkRequests: { has: () => false, post: (send, path, body) => send(path, 'POST', body) },
      currentId: () => state.chat?.provider || state.selected,
      provider: id => PROVIDERS[id], currentProvider: () => ({ ...PROVIDERS[state.selected], installed: true }),
      queueSave: async (patch, chat) => {
        const pendingBinding = calls.findLast(call => call.path.endsWith('/companion')).body.companionId;
        assert.equal(store.setting('world.chatCompanions')[chat.id], pendingBinding);
        assert.equal(state.chat, null);
        calls.push({ path: 'queueSave' });
        return context.api('/chats/' + chat.id, 'PATCH', patch);
      },
      messagePath: id => '/chats/' + id + '/messages',
      t: text => text, toast: message => errors.push(message), renderMessages() {}, renderRun() {},
      refresh: async () => {}, stickConversationToBottom() {}
    };
    for (const script of ['mention-syntax.js', 'workflows.js', 'agents-room.js', 'app-send.js']) {
      runInNewContext(readFileSync(new URL('../public/' + script, import.meta.url), 'utf8'), context);
    }
    return { state, context, calls, errors, W: context.StarportWorkflows, room: context.StarportAgentsRoom };
  };

  const normal = page();
  await normal.W.load();
  await normal.room.selectCompanion(normal.W.companion(gemini.id));
  assert.equal(normal.room.activeCompanion().id, gemini.id);
  const sent = await normal.context.sendMessage('First message');
  assert.deepEqual(normal.errors, []);
  const id = normal.state.chat.id;
  assert.equal(normal.calls.find(call => call.path === '/workbench/chats').body.companionId, gemini.id);
  assert.equal(normal.state.chat.boundCompanionId, gemini.id);
  assert.equal(normal.calls.find(call => call.path === '/chats/' + id + '/messages').body.companionId, gemini.id);
  assert.equal(normal.room.worldMeta.chatCompanions[id], gemini.id);
  assert.equal(store.setting('world.chatCompanions')[id], gemini.id);
  assert.equal(sent.assistant.details.replyAuthor.id, gemini.id);
  await hub.runner.active.get(id)?.done;
  assert.equal(store.messages(id).find(row => row.role === 'assistant').details.replyAuthor.id, gemini.id);
  assert.deepEqual(seen, ['gemini']);

  const legacy = page({ groupId: null, legacy: true });
  await legacy.W.load();
  await legacy.room.selectCompanion(legacy.room.withGear(legacy.W.companion(claude.id),claude.gears.find(gear=>gear.id==='agy')));
  const chat = await legacy.W.ensureChat();
  const writes = legacy.calls.filter(call => call.method !== undefined || call.path === 'queueSave')
    .filter(call => call.method !== 'GET' && call.path !== '/workflows/state');
  assert.deepEqual(writes.map(call => call.path), ['/workbench/direct-gear', '/workbench/chats', '/workbench/chats/' + chat.id + '/companion', 'queueSave', '/chats/' + chat.id]);
  assert.equal(writes[1].body.project_id, null);
  assert.equal(writes[1].body.companionId, claude.id);
  assert.equal(writes[1].body.gearId, 'agy');
  assert.equal(legacy.room.worldMeta.chatCompanions[chat.id], claude.id);
  assert.equal(store.setting('world.chatCompanions')[chat.id], claude.id);

  const failed = page({ legacy: true, failBinding: true, providerPreferencesReady: true });
  await failed.W.load();
  await failed.room.selectCompanion(failed.W.companion(gemini.id));
  failed.state.options.antigravity.permissionMode = 'allow-all';
  await failed.context.sendMessage('First message');
  assert.deepEqual(failed.errors, ['binding failed']);
  assert.equal(failed.state.chat, null);
  assert.equal(failed.calls.some(call => call.path.endsWith('/messages') || call.path === 'queueSave'), false);
  workflows.updateCompanion(gemini.id, { options: { permissionMode: 'configured' } });
  await failed.W.load();
  const retryApi = failed.context.api;
  failed.context.api = (path, method, body) => {
    if (method === 'POST' && path.endsWith('/messages')) {
      assert.equal(store.chat(failed.state.chat.id).options.antigravity.permissionMode, 'configured');
    }
    return retryApi(path, method, body);
  };
  const retried = await failed.context.sendMessage('First message');
  assert.deepEqual(failed.errors, ['binding failed'], 'No new error while retrying the bound draft');
  const created = failed.calls.filter(call => call.path === '/workbench/chats' && call.method === 'POST');
  assert.equal(created.length, 1);
  assert.equal(created[0].body.options.antigravity.permissionMode, 'allow-all');
  assert.equal(failed.calls.filter(call => call.path.endsWith('/companion')).length, 2);
  const patchIndex = failed.calls.findIndex(call => call.method === 'PATCH');
  const messageIndex = failed.calls.findIndex(call => call.path.endsWith('/messages'));
  assert.ok(patchIndex >= 0 && patchIndex < messageIndex);
  assert.equal(failed.calls[patchIndex].body.rememberPermissions, false);
  assert.equal(failed.calls[patchIndex].body.options.permissionMode, 'configured');
  assert.equal(failed.state.chat.options.antigravity.permissionMode, 'configured');
  assert.equal(retried.assistant.details.replyAuthor.id, gemini.id);
  assert.equal(store.setting('world.chatCompanions')[failed.state.chat.id], gemini.id);

  const changed = page({ legacy: true });
  await changed.W.load();
  await changed.room.selectCompanion(changed.room.withGear(changed.W.companion(claude.id),claude.gears.find(gear=>gear.id==='agy')));
  const originalApi = changed.context.api;
  const creatingChat = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  changed.context.api = async (path, method, body) => {
    const result = await originalApi(path, method, body);
    if (path === '/workbench/chats' && method === 'POST') {
      creatingChat.resolve();
      await unblock.promise;
    }
    return result;
  };
  const obsolete = changed.context.createDraftChat();
  await creatingChat.promise;
  changed.room.clearDraftCompanion();
  await changed.room.selectCompanion(changed.W.companion(gemini.id));
  const replacement = changed.room.captureDraftCompanion('antigravity', group.id);
  unblock.resolve();
  await assert.rejects(obsolete, /对话或输入已改变/);
  assert.equal(changed.room.draftCompanionIsCurrent(replacement), true);
  assert.equal(changed.state.chat, null);
  assert.equal(changed.calls.some(call => call.path.endsWith('/companion')), false);

  const opened = page();
  await opened.W.load();
  await opened.room.selectCompanion(opened.W.companion(gemini.id));
  opened.state.chat = existing;
  opened.room.worldMeta.chatCompanions[existing.id] = claude.id;
  opened.room.renderAll();
  assert.equal(opened.room.activeCompanion().id, claude.id);
  assert.equal(opened.calls.some(call => call.path.endsWith('/companion')), false);
  assert.equal(store.setting('world.chatCompanions')[existing.id], claude.id);
});


test('partial defaults expand legacy presets and clear only the matching non-readonly overrides', async t => {
  const { hub, request } = await fixture(t);
  const { store, workflows } = hub;
  const room = store.group('permission fixture');
  const newBuddy = (name, provider, model) => workflows.createCompanion({ name, provider, model, access: 'workspace', options: {} });
  const legacy = newBuddy('Legacy', 'antigravity');
  const local = newBuddy('Local', 'antigravity');
  const foreign = newBuddy('Foreign', 'claude', 'fixture');
  const readonly = newBuddy('Read only', 'antigravity');
  const update = store.db.prepare("UPDATE companions SET data=json_remove(data,'$.options') WHERE id=?");
  update.run(legacy.id);
  assert.deepEqual(workflows.companion(legacy.id).options, { mode: 'accept-edits', permissionMode: 'configured', sandbox: true });
  for (const c of [local, foreign, readonly]) workflows.addMember(room.id, c.id);
  workflows.setMemberConfig(room.id, foreign.id, { options: { permissionMode: 'auto' } });
  workflows.updateCompanion(foreign.id, { gears: [foreign.gears[0],
    { id: 'agy', name: 'AGY', provider: 'antigravity', model: 'stand-in', effort: '' }] });
  workflows.setMemberConfig(room.id, foreign.id, { gearId: 'agy' });
  const foreignConfig = workflows.memberConfig(room.id, foreign.id);
  workflows.setMemberConfig(room.id, readonly.id, {
    access: 'readonly', options: { mode: 'auto', permissionMode: 'configured', sandbox: true }
  });
  const readonlyConfig = workflows.memberConfig(room.id, readonly.id);
  for (const group of [room.id, null]) workflows.setMemberConfig(group, local.id, {
    access: 'workspace', options: { permissionMode: 'configured', sandbox: false }
  });

  const path = '/providers/antigravity/permissions';
  await request(path, 'PATCH', { permissionMode: 'allow-all', partial: true });
  assert.deepEqual(workflows.companion(legacy.id).rawOptions, { mode: 'accept-edits', permissionMode: '', sandbox: true });
  assert.equal(workflows.companion(legacy.id).options.permissionMode, 'allow-all');
  for (const group of [room.id, null]) {
    assert.deepEqual(workflows.memberConfig(group, local.id).options, { sandbox: false });
    assert.equal(workflows.effectiveCompanion(local.id, group).options.permissionMode, 'allow-all');
  }
  await request(path, 'PATCH', { sandbox: true, partial: true });
  for (const group of [room.id, null]) {
    const config = workflows.memberConfig(group, local.id);
    assert.equal(Object.hasOwn(config, 'options'), false);
    assert.equal(Object.hasOwn(config, 'access'), false);
    assert.equal(Object.hasOwn(config, 'permissionProvider'), false);
  }
  assert.deepEqual(workflows.memberConfig(room.id, foreign.id), foreignConfig);
  assert.deepEqual(workflows.memberConfig(room.id, readonly.id), readonlyConfig);
  await request(path, 'PATCH', { mode: 'auto', permissionMode: 'allow-all', sandbox: true });
  assert.deepEqual(workflows.memberConfig(room.id, foreign.id), foreignConfig);
  assert.deepEqual(workflows.memberConfig(room.id, readonly.id), readonlyConfig);
  assert.equal(workflows.effectiveCompanion(local.id, room.id).options.mode, 'auto');
  assert.equal(workflows.companion(legacy.id).options.mode, 'auto');
});

test('startup preserves explicit AGY companion settings and an explicit permission sync reaches the CLI', async t => {
  const { hub, request, dataDir } = await fixture(t, { antigravity: args => runCli({ ...args, provider: 'antigravity',
    runtime: { command: process.execPath,
      prefixArgs: [fileURLToPath(new URL('./fixtures/antigravity-cli.mjs', import.meta.url))] } }) });
  const { store, workflows } = hub;
  const options={mode:'accept-edits',permissionMode:'configured',sandbox:true};
  const buddy=workflows.createCompanion({name:'Mapped',provider:'antigravity',access:'workspace',options,
    gears:[{id:'agy',name:'AGY',provider:'antigravity',model:'cross-model'}]});
  hub.runner.preferences.remember('antigravity',{mode:'auto',permissionMode:'allow-all',sandbox:true});
  new Workflows({store,runner:{},dataDir,recoverOnInit:false});
  assert.deepEqual(workflows.companion(buddy.id).rawOptions,options);
  assert.equal(workflows.deskOptionsFor(workflows.companion(buddy.id)).permissionMode,'configured');
  await request('/providers/antigravity/permissions','PATCH',{mode:'auto',permissionMode:'allow-all',sandbox:true});
  const chat=await request('/chats','POST',{provider:'antigravity',workspace:tmpdir(),companionId:buddy.id,
    options:{antigravity:{model:'cross-model'}}});
  await hub.runner.start(chat.id, 'capture CLI flags');
  await hub.runner.active.get(chat.id)?.done;
  const reply = store.messages(chat.id).find(row => row.role === 'assistant');
  const args = JSON.parse(reply.content);
  assert.equal(args.approved, true);
  assert.equal(args.sandbox, true);
  assert.equal(hub.runner.turnOptions(store.chat(chat.id), {}).options.mode, 'auto');
});

test('global Antigravity sandbox changes survive partner switches and reach agy settings and argv', async t => {
  const { hub, request, dataDir } = await fixture(t, { antigravity: args => runCli({ ...args, provider: 'antigravity',
    runtime: { command: process.execPath,
      prefixArgs: [fileURLToPath(new URL('./fixtures/antigravity-cli.mjs', import.meta.url))] } }) });
  const { store, workflows } = hub;
  const settingsFile = workflows.antigravitySettingsFile = join(dataDir, 'settings.json');
  const native = { enableTerminalSandbox: true, agentMode: 'auto', toolPermission: 'request-review', model: 'existing' };
  const original = JSON.stringify(native);
  writeFileSync(settingsFile, original);
  const scope = store.workbench.create({ name: 'Sandbox regression', workspace: dataDir });
  const chat = store.newChat({ project_id: scope.id, project_bound: 1, workspace: dataDir, provider: 'antigravity' });
  const gemini = workflows.createCompanion({ name: 'Gemini', provider: 'antigravity', model: 'gemini-fixture', options: {} });
  const chatgpt = workflows.createCompanion({ name: 'ChatGPT', provider: 'codex', model: 'codex-fixture' });
  const bind = async buddy => (await request('/workbench/chats/'+chat.id+'/companion', 'POST', { companionId: buddy.id })).chat;
  hub.runner.preferences.remember('antigravity', { permissionMode: 'configured', sandbox: true });
  await bind(gemini);
  const insert = store.db.prepare('INSERT INTO chat_companion_permission_ceilings VALUES(?,?,?)');
  const ceiling = { permissionProvider: 'antigravity', access: 'workspace',
    options: { permissionMode: 'configured', sandbox: true, mode: 'auto' } };
  insert.run(chat.id, gemini.id, JSON.stringify(ceiling));
  insert.run(chat.id, chatgpt.id, JSON.stringify({ ...ceiling, readOnlyLocked: true }));
  const path = '/providers/antigravity/permissions';
  for (const sandbox of [false, true, false]) {
    const saved = await request(path, 'PATCH', { partial: true, sandbox });
    assert.deepEqual(saved, { permissionMode: 'configured', sandbox });
    assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), { ...native, enableTerminalSandbox: sandbox });
    const selected = await bind(chatgpt);
    assert.equal(selected.provider, 'codex');
    assert.equal((await bind(gemini)).options.antigravity.sandbox, sandbox);
    assert.equal((await request('/chats/'+chat.id)).chat.options.antigravity.sandbox, sandbox);
    assert.equal(new ProviderPreferences(store).all().antigravity.sandbox, sandbox);
    await (await hub.runner.start(chat.id, 'Capture native arguments')).done;
    const result = JSON.parse(store.messages(chat.id).findLast(row=>row.role==='assistant').content);
    assert.equal(result.approved, false);
    assert.equal(result.sandbox, sandbox);
    if (!sandbox) assert.deepEqual(result.settings, { agentMode: '', enableTerminalSandbox: false });
  }
  assert.ok(readdirSync(dataDir).filter(name=>name.endsWith('.bak')).some(name=>readFileSync(join(dataDir,name),'utf8')===original));
  const rows = store.db.prepare('SELECT companion_id,config FROM chat_companion_permission_ceilings WHERE chat_id=?').all(chat.id);
  const storedCeiling = id => JSON.parse(rows.find(row=>row.companion_id===id).config);
  assert.deepEqual(storedCeiling(gemini.id), { ...ceiling, options: { permissionMode: 'configured', mode: 'auto' } });
  assert.deepEqual(storedCeiling(chatgpt.id), { ...ceiling, readOnlyLocked: true });
  writeFileSync(settingsFile, 'invalid JSON');
  await request(path, 'PATCH', { partial: true, sandbox: true }, 400);
  assert.equal(hub.runner.preferences.all().antigravity.sandbox, false);
  assert.equal(store.chat(chat.id).options.antigravity.sandbox, false);
  assert.equal(readFileSync(settingsFile, 'utf8'), 'invalid JSON');
});

test('gear and global permissions commit together and concurrent drafts roll back over HTTP', async t => {
  const { request } = await fixture(t);
  const person = await request('/companions', 'POST', { name: 'Assistant', provider: 'codex', model: 'fixture' });
  const getState = () => request('/workflows/state');
  const initial = (await getState()).permissionDefaults.codex;
  const gear = { ...person.gears[0], name: '计划档' };
  const endpoint = '/companions/' + person.id;
  const edit = { gears: [gear], expectedGears: person.gears, permissionEdit: {
    gearId: gear.id, expected: initial, changes: { mode: 'plan' }
  } };
  const saved = await request(endpoint, 'PATCH', edit);
  assert.equal(saved.gears[0].name, '计划档');
  assert.equal((await getState()).permissionDefaults.codex.mode, 'plan');
  const stalePermission = { ...edit, gears: [{ ...gear, name: '另一个名字' }], expectedGears: saved.gears };
  await request(endpoint, 'PATCH', stalePermission, 409);
  const staleGear = { ...edit, permissionEdit: {
    ...edit.permissionEdit, expected: (await getState()).permissionDefaults.codex, changes: { mode: 'chat' }
  } };
  await request(endpoint, 'PATCH', staleGear, 409);
  const final = await getState();
  assert.equal(final.companions.find(c => c.id === person.id).gears[0].name, '计划档');
  assert.equal(final.permissionDefaults.codex.mode, 'plan');
});
