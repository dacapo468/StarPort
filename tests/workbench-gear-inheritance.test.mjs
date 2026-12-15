import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Workflows } from '../src/workflows.mjs';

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
  assert.equal(workflows.snapshotSpec(companion.id, 'research', undefined, a).gearName, first.name);
  assert.equal(workflows.snapshotSpec(companion.id, 'research', { mode: 'preset', gearId: first.id }, b).gearName, first.name);
});
