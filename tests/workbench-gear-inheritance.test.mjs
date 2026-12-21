import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { Workflows } from '../src/workflows.mjs';
import { assertDirectTarget } from '../src/run-model.mjs';

test('a direct turn rejects a changed recipient, preset, model, reasoning or DeepSeek service', () => {
  const target = { companionId: 'companion', gearId: 'gear', provider: 'deepseek', model: 'deepseek-v4',
    effort: 'high', service: 'deepseek-account' };
  const options = { model: target.model, effort: target.effort, provider: target.service };
  const check = expected => assertDirectTarget(expected, 'deepseek', options, 'companion', 'gear');
  assert.doesNotThrow(() => check(target));
  assert.doesNotThrow(() => check(undefined));
  for (const field of Object.keys(target)) assert.throws(() => check({ ...target, [field]: 'changed' }), { status: 409 });
});

test('workbench placeholder is retained until a direct tool or companion is chosen', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-placeholder-'));
  const registry = { list: async () => [], resolve: () => null, record() {} };
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, registry, muteAlerts: true });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });
  const url = 'http://127.0.0.1:' + await hub.listen();
  const request = async (path, method, body) => {
    const response = await fetch(url + '/api' + path, { method, body: JSON.stringify(body),
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' } });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  };
  const create = flags => request('/workbench/chats', 'POST', { provider: 'codex', ...flags });
  const normal = await create({});
  assert.equal(normal.options.placeholderProvider, undefined);
  const explicit = await create({ directToolSelected: true, placeholderProvider: true });
  assert.equal(explicit.options.placeholderProvider, undefined);

  const direct = await create({ placeholderProvider: true });
  assert.equal(direct.options.placeholderProvider, true);
  const patch = body => request('/chats/' + direct.id, 'PATCH', body);
  assert.equal((await patch({ title: 'Still unselected' })).options.placeholderProvider, true);
  assert.equal((await patch({ provider: 'codex' })).options.placeholderProvider, undefined);
  assert.equal(hub.store.chat(direct.id).options.directToolSelected, true);

  const bound = await create({ placeholderProvider: true });
  const companion = hub.workflows.createCompanion({ name: 'Ready', provider: 'codex', model: 'gpt-5' });
  const result = await request('/workbench/chats/' + bound.id + '/companion', 'POST', { companionId: companion.id });
  assert.equal(result.chat.boundCompanionId, companion.id);
  assert.equal(result.chat.options.placeholderProvider, undefined);
  assert.equal(hub.store.chat(bound.id).options.placeholderProvider, undefined);
});

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE chat_companion_gears(chat_id TEXT, companion_id TEXT, gear_id TEXT, PRIMARY KEY(chat_id, companion_id));
    CREATE TABLE last_direct_gears(scope_id TEXT, companion_id TEXT, gear_id TEXT, PRIMARY KEY(scope_id, companion_id));
  `);
  const settings = new Map();
  const store = {
    setting: (key, fallback) => settings.get(key) ?? fallback,
    setSetting: (key, value) => settings.set(key, value)
  };
  const first = { id: 'first', name: 'Review', provider: 'codex', model: 'gpt-5.1', effort: 'high' };
  const second = { id: 'second', name: 'Quick', provider: 'codex', model: 'gpt-5.2', effort: 'low' };
  const companion = { id: 'partner', name: 'Partner', provider: 'codex', gears: [first, second], options: {} };
  const workflows = Object.assign(Object.create(Workflows.prototype), { db, store, companion: () => companion });
  return { workflows, companion, first, second, db, store };
}

test('drafts resolve project, global, first available and empty gears in order', t => {
  const { workflows, companion, first, second, db } = fixture(t);
  assert.equal(workflows.workbenchGear(companion, null, 'research'), first);
  workflows.rememberWorkbenchGear('research', companion.id, second.id);
  workflows.rememberWorkbenchGear(null, companion.id, first.id);
  assert.equal(workflows.workbenchGear(companion, null, 'research'), second);
  assert.equal(workflows.workbenchGear(companion, null, 'new-project'), first);
  db.prepare('DELETE FROM last_direct_gears WHERE gear_id=?').run(second.id);
  companion.gears = [first];
  assert.equal(workflows.workbenchGear(companion, null, 'research'), first);
  companion.gears = [];
  assert.equal(workflows.workbenchGear(companion), null);
});

test('chat pins, legacy snapshots and explicit collaboration seats survive other chats changing gears', t => {
  const { workflows, companion, first, second, store } = fixture(t);
  const a = { id: 'a', project_bound: 1, project_id: 'research', provider: 'codex', options: {} };
  const b = { ...a, id: 'b', options: { codex: { model: second.model, effort: second.effort } } };
  store.setSetting('world.chatCompanions', { b: companion.id });
  workflows.recordChatGear(a, companion.id, first.id, { remember: true });
  assert.equal(workflows.workbenchGear(companion, b), second);
  workflows.recordChatGear(b, companion.id, second.id, { remember: true });
  assert.deepEqual(workflows.chatGearIds(a.id), { [companion.id]: first.id });
  assert.deepEqual(workflows.chatGearIds(b.id), { [companion.id]: second.id });
  assert.equal(workflows.workbenchGear(companion, a), first);
  assert.equal(workflows.workbenchGear(companion, b), second);
  assert.equal(workflows.workbenchGear(companion, null, 'research'), second);
  assert.equal(workflows.snapshotSpec(companion.id, undefined, a).gearName, first.name);
  assert.equal(workflows.snapshotSpec(companion.id, { mode: 'preset', gearId: first.id }, b).gearName, first.name);
});
