import assert from 'node:assert/strict';
import test from 'node:test';
import { HistoryImporter } from '../src/history.mjs';
import { Store } from '../src/storage.mjs';
import { NATIVE_CLI_IDS } from '../src/provider-ids.mjs';
import { saveCustomAcp, removeCustomAcp } from '../src/custom-acp.mjs';

const registry = { resolve() { throw new Error('Unexpected CLI launch'); } };
const date = '2026-12-01T00:00:00.000Z';
const row = { id: 'same-source', title: 'Sample', workspace: '', created: date, updated: date };

test('each added provider imports independently, follows the target project and survives backup', async t => {
  const store = new Store(':memory:');
  const restored = new Store(':memory:');
  const history = new HistoryImporter(store, registry, process.cwd());
  t.after(async () => { await history.close(); store.close(); restored.close(); });
  const project = store.workbench.create({ name: 'History', workspace: process.cwd() });
  const ids = new Set();
  const providers = ['ollama', ...NATIVE_CLI_IDS];
  for (const provider of providers) {
    const adapter = history.local[provider];
    assert.equal(typeof adapter?.list, 'function', provider);
    assert.equal(typeof adapter.read, 'function', provider);
    // The individual parser suites exercise native formats. Keep this test off the user's machine.
    history.local[provider] = {
      async list() { return { data: [row], nextCursor: null }; },
      async read(id) {
        assert.equal(id, row.id);
        return { ...row, messages: ['user', 'assistant'].map(role => ({
          role, content: provider + ' ' + role, status: 'complete', created: date, details: {}
        })) };
      }
    };
    const list = async () => (await history.list(provider, { workbench: true })).data[0].importedChatId;
    assert.equal(await list(), null);
    await assert.rejects(history.read(provider, '../unsafe'));
    await history.read(provider, row.id, { preview: true });
    assert.equal(await list(), null);
    const input = { id: row.id, project_id: project.id };
    const copies = await Promise.all([history.import(provider, input, true), history.import(provider, input, true)]);
    assert.deepEqual(copies.map(c => c.status).sort(), ['imported', 'skipped']);
    const chatId = await list();
    assert.ok(chatId && !ids.has(chatId));
    ids.add(chatId);
    const chat = store.chat(chatId);
    assert.equal(chat.provider, provider);
    assert.equal(chat.project_id, project.id);
    assert.equal(chat.workspace, project.workspace);
    assert.equal(store.session(chatId, provider), undefined);
    assert.equal(store.messages(chatId)[1].content, provider + ' assistant');
    assert.equal(store.historyImport(provider, row.id, false), undefined);
  }
  restored.import(store.export());
  for (const provider of providers) {
    // Backup import assigns fresh chat IDs and remaps the provenance table.
    const restoredId = restored.historyImport(provider, row.id, true).chat_id;
    assert.equal(restored.chat(restoredId).provider, provider);
    assert.equal(restored.messages(restoredId)[1].content, provider + ' assistant');
  }
});

test('unknown, inherited and retired provider IDs cannot access history', async t => {
  const store = new Store(':memory:');
  const history = new HistoryImporter(store, registry, process.cwd());
  t.after(async () => { await history.close(); store.close(); });
  const { id } = saveCustomAcp(store, { name: 'Retired', command: 'fixture' });
  removeCustomAcp(store, id);
  for (const provider of [id, 'acp-missing', 'constructor', '__proto__', 'unknown']) {
    await assert.rejects(history.list(provider), error => !error.message.includes('Unexpected CLI launch'));
    await assert.rejects(history.import(provider, { id: row.id }), error => !error.message.includes('Unexpected CLI launch'));
  }
});
