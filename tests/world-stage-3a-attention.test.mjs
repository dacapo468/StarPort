import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';

const registry = { list: async () => [], resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  record() {}, probe: async () => ({ loggedIn: true }) };
const codex = async ({ emit, prompt, setControl }) => {
  const wait = Promise.withResolvers();
  const pending = new Set();
  setControl({ stop: async () => wait.resolve(), answer: async id => {
    emit({ type: 'approval-resolved', id });
    pending.delete(id);
    if (!pending.size) wait.resolve();
  } });
  const kinds = prompt.includes('two kinds') ? ['permission', 'permission', 'question'] : ['question'];
  for (const [i, kind] of kinds.entries()) {
    const id = 'request-' + i;
    pending.add(id);
    emit({ type: 'approval', request: { id, provider: 'codex', kind,
      params: kind === 'question' ? { questions: [{ id: 'q', question: 'Continue?', options: [{ label: 'Yes' }] }] }
        : { command: 'echo DO_NOT_INCLUDE_IN_WORLD_STATE' } } });
  }
  await wait.promise;
  emit({ type: 'final-answer', text: 'Done.' });
};

test('Little Planet resolves desk attention IDs from older conversations to the visible parent without exporting request details', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-stage3a-attention-'));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, registry, implementations: { codex } });
  t.after(async () => { await hub.close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const a = hub.store.group('游玩客厅');
  const b = hub.store.group('共事客厅');
  const newChat = ({ options, ...fields }) => hub.store.newChat({ provider: 'codex', workspace: dataDir,
    ...fields, options: { codex: { model: 'gpt-5.5' }, ...options } });
  const parent = newChat({ group_id: b.id, title: '正在共事的对话' });
  const desk = newChat({ title: '[工位] 主线', options: { desk: { parentChatId: parent.id, companionId: 'test-companion' } } });
  const direct = newChat({ title: '个人对话' });
  const orphan = newChat({ title: '[工位] 已无父对话', options: { desk: { parentChatId: 'deleted-chat' } } });
  const inactive = newChat({ group_id: b.id, title: '未等待的对话' });
  const getWorld = async roomId => {
    const response = await fetch(base + '/api/world/state?roomId=' + roomId, { headers: { 'X-Hub-Token': hub.token } });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual((await getWorld(a.id)).attentionTargets, []);
  const work = await hub.runner.start(desk.id, 'two kinds');
  const personal = await hub.runner.start(direct.id, 'one kind');
  const orphaned = await hub.runner.start(orphan.id, 'one kind');
  const order = rows => rows.toSorted((x, y) => x.chatId.localeCompare(y.chatId) || x.kind.localeCompare(y.kind));
  const route = { chatId: desk.id, parentChatId: parent.id, chatTitle: parent.title };
  const whileWaiting = await getWorld(a.id);
  assert.deepEqual(order(whileWaiting.attentionTargets), order([
    { ...route, kind: 'approval' }, { ...route, kind: 'question' },
    { chatId: direct.id, parentChatId: null, chatTitle: direct.title, kind: 'question' },
  ]));
  assert.ok(whileWaiting.deskChats.some(row => row.deskChatId === desk.id));
  assert.deepEqual((await getWorld(b.id)).attentionTargets,whileWaiting.attentionTargets);
  assert.equal(whileWaiting.attentionTargets.some(row => row.chatId === inactive.id), false);
  await hub.runner.answer(desk.id, 'request-0', { decision: 'accept' });
  assert.ok((await getWorld(a.id)).attentionTargets.some(row => row.chatId === desk.id && row.kind === 'approval'));
  await hub.runner.answer(desk.id, 'request-1', { decision: 'accept' });
  assert.deepEqual((await getWorld(a.id)).attentionTargets.filter(row => row.chatId === desk.id), [{ ...route, kind: 'question' }]);
  await hub.runner.answer(desk.id, 'request-2', { decision: 'skip' });
  await hub.runner.answer(direct.id, 'request-0', { decision: 'skip' });
  await hub.runner.answer(orphan.id, 'request-0', { decision: 'skip' });
  await Promise.all([work.done, personal.done, orphaned.done]);
  assert.deepEqual((await getWorld(a.id)).attentionTargets, []);
});
