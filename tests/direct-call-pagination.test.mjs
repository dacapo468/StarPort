import assert from 'node:assert/strict';
import test from 'node:test';
import { Runner } from '../src/runner.mjs';
import { Store } from '../src/storage.mjs';

function fixture(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const newChat = () => store.newChat({ title: 'Direct call pagination', provider: 'codex', workspace: process.cwd() });
  const chat = newChat();
  let sequence = 0;
  const add = (role, content, details = {}, status = 'complete', chatId = chat.id) => {
    const row = { id: `message-${++sequence}`, chat_id: chatId, role, provider: 'codex', content, status, details,
      created: new Date(Date.UTC(2026, 0, 1, 0, sequence)).toISOString() };
    store.insertMessage(row);
    return row;
  };
  const call = (workId, number, extra = {}) => add('assistant', `Call ${number}`, {
    workflowRun: { kind: 'call', id: `call-${number}`, workId, status: 'complete', result: 'result '.repeat(4000), ...extra }
  });
  return { store, chat, newChat, add, call };
}

test('read direct calls stay with their reply on the first page and when paging up', async t => {
  const { store, chat, add, call } = fixture(t);
  function turn(workId) {
    const question = add('user', 'Question', { workId });
    const reply = add('assistant', 'Answer', { workId, userMessageId: question.id });
    const firstCall = call(workId, `${workId}-1`);
    const guidance = add('user', 'Additional guidance', { workId, guidance: { runId: workId } });
    const calls = Array.from({ length: 4 }, (_, index) => call(workId, `${workId}-${index + 2}`));
    return { question, reply, rows: [reply, firstCall, guidance, ...calls] };
  }
  const earlier = turn('earlier');
  const latest = turn('latest');
  store.chatStatus.read(chat.id, latest.reply.id);
  assert.equal(store.chat(chat.id).unread, false);
  const runner = new Runner(store, {}, () => {});
  const all = [earlier.question, ...earlier.rows, latest.question, ...latest.rows];
  const tail = await runner.messagePage(chat.id);
  assert.deepEqual(tail.messages, latest.rows);
  // A taller page initially starts with the in-turn guidance instead of a call.
  assert.deepEqual(store.messagePage(chat.id, { min: 5, max: 5 }).messages, latest.rows);
  assert.deepEqual(tail.page, { hasOlder: true, olderCount: 9, totalCount: all.length, oldestId: latest.reply.id });

  const older = store.messagePage(chat.id, { before: tail.page.oldestId });
  assert.deepEqual(older.messages, [...earlier.rows, latest.question]);
  assert.deepEqual(older.page, { hasOlder: true, olderCount: 1, totalCount: all.length, oldestId: earlier.reply.id });
  assert.equal(older.nextCreated, latest.reply.created);

  const first = store.messagePage(chat.id, { before: older.page.oldestId });
  assert.deepEqual(first.page, { hasOlder: false, olderCount: 0, totalCount: all.length, oldestId: earlier.question.id });
  assert.deepEqual([...first.messages, ...older.messages, ...tail.messages], all);
  assert.deepEqual(store.messages(chat.id), all);
});

test('include context and exclusive cursors preserve their positions when a call turn expands', t => {
  const { store, chat, add, call } = fixture(t);
  const workId = 'direct';
  const reply = add('assistant', 'Answer', { workId });
  const calls = Array.from({ length: 5 }, (_, index) => call(workId, index));
  const page = store.messagePage(chat.id, { include: calls[3].id, before: calls[4].id, min: 1, max: 1 });
  assert.deepEqual(page.messages, [reply, ...calls.slice(0, 4)]);
  assert.deepEqual(page.page, { hasOlder: false, olderCount: 0, totalCount: 6, oldestId: reply.id, includeFound: true });
  assert.equal(page.nextCreated, calls[4].created);
});

test('direct calls do not extend the page across unrelated rows or into other chats', t => {
  const { store, chat, newChat, add, call } = fixture(t);
  add('assistant', 'Older reply', { workId: 'previous' });
  add('user', 'Unrelated turn', { workId: 'current' });
  add('assistant', 'Foreign reply', { workId: 'previous' }, 'complete', newChat().id);
  const orphan = call('previous', 1);
  const collaborationCall = call('previous', 2, { collabRunId: 'collaboration' });
  for (const [expected, before, olderCount] of [[orphan, collaborationCall.id, 2], [collaborationCall, undefined, 3]]) {
    const page = store.messagePage(chat.id, { before, min: 1, max: 1 });
    assert.deepEqual(page.messages, [expected]);
    assert.deepEqual(page.page, { hasOlder: true, olderCount, totalCount: 4, oldestId: expected.id });
  }
});

test('a running reply keeps the runner’s existing first-page anchor', async t => {
  const { store, chat, add, call } = fixture(t);
  const prior = [add('user', 'Earlier question'), add('assistant', 'Earlier reply')];
  const question = add('user', 'Current question', { workId: 'active' });
  const reply = add('assistant', '', { workId: 'active', userMessageId: question.id }, 'running');
  const calls = Array.from({ length: 4 }, (_, index) => call('active', index));
  const runner = new Runner(store, {}, () => {});
  const page = await runner.messagePage(chat.id, { min: 1, max: 1 });
  assert.deepEqual(page.messages, [prior[1], question, reply, ...calls]);
  assert.deepEqual(page.page, { hasOlder: true, olderCount: 1, totalCount: 8, oldestId: prior[1].id });
});
