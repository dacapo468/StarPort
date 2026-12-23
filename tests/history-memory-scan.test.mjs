import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/storage.mjs';
import { HistoryMemoryScan } from '../src/history-memory-scan.mjs';

const model = { provider: 'codex', model: 'fixture' };
const globalPref = { scope: 'global', kind: 'preference', title: '语言', content: '偏好中文', evidence: '我一直偏好中文回复' };
const rule = { scope: 'project', kind: 'knowledge', title: '采样单位', content: '记录单位是秒', evidence: '本项目采样结果统一用秒记录' };

function fixture(t) {
  const store = new Store(':memory:');
  const project = store.workbench.create({ name: 'Sample' });
  const created = new Date().toISOString();
  const messages = [
    { content: globalPref.evidence + '。' + rule.evidence },
    { content: 'Assistant-only claim', role: 'assistant' },
    { content: 'Hidden dispatch', details: { dispatchStep: true } },
    { content: 'password=ExampleSecretThatMustStayLocal' }
  ].map(row => ({ created, role: 'user', status: 'complete', details: {}, ...row }));
  const source = { id: 'native', title: 'Fixture', messages, created, updated: created };
  const { chatId } = store.importHistory('claude', source, null, { workbench: true, projectId: project.id });
  const hidden = store.importHistory('claude', source).chatId;
  const input = { chatIds: [chatId], model };
  const prompts = [];
  const compactor = { async runDesk(chat, choice, prompt, signal) {
    prompts.push(prompt);
    return compactor.reply(signal);
  }, reply: () => JSON.stringify([globalPref, rule]) };
  const scan = new HistoryMemoryScan({ store, compactor, broadcast() {} });
  t.after(async () => { await scan.close(); store.close(); });
  const finish = async () => {
    for (let i = 0; i < 200 && scan.busy; i++) await delay(5);
    assert.equal(scan.busy, false);
    return scan.status();
  };
  return { store, project, chatId, input, scan, hidden, prompts, compactor, finish };
}

test('scan checks provenance, capture and scope before dispatching', async t => {
  const { store, input, scan, hidden, prompts } = fixture(t);
  const ordinary = store.newChat({ project_bound: 1 });
  for (const id of [hidden, ordinary.id, 'missing']) {
    assert.throws(() => scan.start({ ...input, chatIds: [...input.chatIds, id] }));
  }
  assert.throws(() => scan.start({ ...input, model: { provider: 'mcode' } }));
  store.memory.configure({ capture: false });
  assert.throws(() => scan.start(input));
  assert.equal(prompts.length, 0);
});

test('scan holds global proposals for review, respects rejection and never replaces newer project memories', async t => {
  const { store, project, scan, prompts, input, finish } = fixture(t);
  const memory = store.memory;
  const old = [globalPref, rule].map((item, i) => memory.create({
    ...item, content: 'Previous ' + i, project_id: i ? project.id : null
  }, { confirmed: true }));
  scan.start(input);
  assert.equal((await finish()).created, 1);
  assert.doesNotMatch(prompts.join(''), /Assistant-only claim|Hidden dispatch|ExampleSecret|Previous/);
  const [row, ...rest] = memory.list({ view: 'candidate' }).items;
  assert.equal(rest.length, 0);
  assert.equal(row.project_id, null);
  assert.equal(row.review_reason, 'same_title');
  assert.equal(row.review_related_id, old[0].id);
  memory.remove(row.id, row.revision);
  memory.update(old[1].id, { revision: 1, content: 'Edited by hand' });
  store.message(input.chatIds[0], 'user', 'claude', globalPref.evidence + ' ' + rule.evidence);
  store.db.prepare("UPDATE messages SET created='2020-01-01T00:00:00.000Z' WHERE chat_id=?").run(input.chatIds[0]);
  scan.start(input);
  assert.equal((await finish()).created, 0);
  assert.equal(prompts.length, 2);
  assert.equal(memory.list({ view: 'candidate' }).total, 0);
  assert.deepEqual(old.map(row => memory.get(row.id).content), ['Previous 0', 'Edited by hand']);
});

test('the later of two statements about the same project topic is kept', async t => {
  const { store, project, scan, input, compactor, finish } = fixture(t);
  compactor.reply = () => JSON.stringify([rule]);
  scan.start(input);
  assert.equal((await finish()).created, 1);
  const [first] = store.memory.list({ projectId: project.id }).items;
  assert.equal(first.content, rule.content);
  const evidence = '采样结果以后改用毫秒记录';
  const later = store.message(input.chatIds[0], 'user', 'claude', evidence);
  store.db.prepare("UPDATE messages SET created='2099-01-01T00:00:00.000Z' WHERE id=?").run(later.id);
  compactor.reply = () => JSON.stringify([{ ...rule, content: '记录单位是毫秒', evidence }]);
  scan.start(input);
  assert.equal((await finish()).created, 1);
  const { items } = store.memory.list({ projectId: project.id });
  assert.deepEqual(items.map(row => [row.id, row.content]), [[first.id, '记录单位是毫秒']]);
  assert.equal(store.memory.list({ view: 'candidate' }).total, 0);
});

test('stop discards late replies, and an invalid reply does not advance the checkpoint', async t => {
  const { store, input, scan, compactor, finish, prompts } = fixture(t);
  const normal = compactor.reply;
  const entered = Promise.withResolvers();
  compactor.reply = async signal => {
    entered.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return normal();
  };
  const job = scan.start(input);
  await entered.promise;
  assert.throws(() => scan.start(input));
  assert.throws(() => scan.stop({ id: 'stale' }));
  scan.stop({ id: job.id });
  assert.equal((await finish()).status, 'stopped');
  assert.equal(store.memory.list({ view: 'candidate' }).total, 0);
  compactor.reply = () => 'not JSON';
  scan.start(input);
  assert.equal((await finish()).failed, 1);
  compactor.reply = normal;
  scan.start(input);
  assert.equal((await finish()).created, 2);
  assert.equal(prompts.length, 3);
});

test('invalid sources, temporary statements and scope changes cannot approve or save a suggestion', async t => {
  const { store, input, scan, compactor, finish, chatId } = fixture(t);
  for (const proposal of [
    { ...globalPref, evidence: 'Assistant-only claim' },
    { ...rule, scope: 'global' },
    { ...rule, content: '今天临时使用秒' }
  ]) {
    compactor.reply = () => JSON.stringify([globalPref, proposal]);
    scan.start(input);
    assert.equal((await finish()).failed, 1);
    assert.equal(store.memory.list({ view: 'candidate' }).total, 0);
  }
  compactor.reply = () => {
    store.memory.configure({ capture: false });
    return JSON.stringify([rule]);
  };
  scan.start(input);
  assert.equal((await finish()).status, 'failed');
  store.memory.configure({ capture: true });
  compactor.reply = () => {
    store.db.prepare('UPDATE chats SET project_id=NULL WHERE id=?').run(chatId);
    return JSON.stringify([globalPref]);
  };
  scan.start(input);
  assert.equal((await finish()).failed, 1);
  assert.equal(store.memory.list({ view: 'candidate' }).total, 0);
  assert.equal(store.memory.list({ view: 'confirmed' }).total, 0);
});

test('long messages preserve boundary quotes and completed batches survive retries', async t => {
  const { store, input, scan, compactor, finish, chatId, prompts } = fixture(t);
  const evidence = '每年重新评估采样间隔';
  store.message(chatId, 'user', 'claude', '甲'.repeat(5997) + evidence + '乙'.repeat(1200));
  compactor.reply = () => prompts.length === 1 ? JSON.stringify([globalPref, globalPref]) : 'broken';
  scan.start(input);
  const partial = await finish();
  assert.equal(partial.failed, 1);
  assert.equal(partial.created, 1);
  compactor.reply = () => prompts.at(-1).includes(evidence)
    ? JSON.stringify([{ ...rule, evidence, content:evidence, confirmed:true }]) : '[]';
  scan.start(input);
  assert.equal((await finish()).created, 1);
  assert.ok(prompts.slice(2).every(prompt => !prompt.includes(globalPref.evidence)));
  assert.deepEqual(store.memory.list({ view: 'confirmed' }).items.map(row => row.content), [evidence]);
  assert.equal(store.memory.list({ view: 'candidate' }).total, 1);
  const next = new HistoryMemoryScan({ store, compactor });
  next.start(input);
  while (next.busy) await delay(5);
  assert.equal(next.status().skipped, 1);
  await next.close();
});

test('a scan pages through the original selection and leaves later messages for the next run', async t => {
  const { store, input, scan, compactor, finish, chatId, prompts } = fixture(t);
  for (let i = 0; i < 140; ++i) store.message(chatId, 'user', 'claude', 'Sample line ' + i);
  compactor.reply = () => '[]';
  scan.start(input);
  store.message(chatId, 'user', 'claude', 'Written after starting');
  assert.equal((await finish()).failed, 0);
  assert.match(prompts.join(''), /Sample line 139/);
  assert.doesNotMatch(prompts.join(''), /Written after starting/);
  prompts.length = 0;
  scan.start(input);
  await finish();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Written after starting/);
  assert.doesNotMatch(prompts[0], /Sample line/);
});
