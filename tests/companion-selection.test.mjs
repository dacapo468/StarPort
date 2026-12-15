import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Runner } from '../src/runner.mjs';
import { Store } from '../src/storage.mjs';

for (const companion of [{ id: 'next' }, null, undefined]) {
  const target = companion?.id || (companion === null ? 'explicit null' : 'omitted');
  test('queue dispatch persists and rolls back the companion binding for ' + target, async t => {
    const store = new Store(':memory:');
    const events = [];
    const runner = new Runner(store, { resolve: () => null }, (event, data) => events.push([event, data]));
    t.after(async () => { await runner.close(); store.close(); });
    runner.workflows = {
      busy: () => false,
      requireCompanion() {},
      broadcast: (reason, chatId) => events.push(['workflows', { reason, chatId }])
    };
    const chat = store.newChat({ provider: 'codex', workspace: process.cwd() });
    const read = () => store.setting('world.chatCompanions', {});
    const previous = { [chat.id]: 'previous', unrelated: 'unchanged' };
    const expected = { unrelated: 'unchanged', ...(companion === null ? {} : { [chat.id]: companion?.id || 'previous' }) };
    const makeQueueRow = () => store.queue.add(chat.id, { text: 'fixture', clientId: randomUUID(), provider: 'codex', companion });
    store.setSetting('world.chatCompanions', previous);
    const row = makeQueueRow();
    assert.equal(Object.hasOwn(row.details, 'companion'), companion !== undefined);
    if (companion === null) {
      assert.equal(row.details.companion, null);
      const resend = { text: row.content, clientId: row.client_id, provider: row.provider };
      assert.equal(store.queue.add(chat.id, { ...resend, companion: null }).id, row.id);
      assert.throws(() => store.queue.add(chat.id, resend), { status: 409 });
    }
    runner.start = async (id, _text, _attachments, { queued }) => {
      assert.equal(id, chat.id);
      assert.deepEqual(read(), expected);
      assert.equal(store.chat(id).provider, 'codex');
      store.queue.erase(queued);
    };
    await runner.dispatchQueue(chat.id);
    assert.deepEqual(read(), expected);
    const targetEvents = () => events.filter(([type]) => ['refresh', 'workflows'].includes(type));
    const notices = [['refresh', { chatId: chat.id }], ['workflows', { reason: 'chat-companion', chatId: chat.id }]];
    assert.deepEqual(targetEvents(), companion === undefined ? [] : notices);

    store.setSetting('world.chatCompanions', previous);
    const retry = makeQueueRow();
    runner.start = async () => {
      assert.deepEqual(read(), expected);
      store.setSetting('world.chatCompanions', { ...read(), unrelated: 'changed meanwhile' });
      throw Error('could not start');
    };
    events.length = 0;
    await assert.rejects(runner.dispatchQueue(chat.id), /could not start/);
    assert.deepEqual(read(), { ...previous, unrelated: 'changed meanwhile' });
    assert.equal(store.queue.get(chat.id, retry.id).state, 'held');
    assert.deepEqual(targetEvents(), companion === undefined ? [] : [...notices, ...notices]);
  });
}
