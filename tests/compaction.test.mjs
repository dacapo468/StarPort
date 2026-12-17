import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, buildContext, contextRows, writeHistoryArchive } from '../src/storage.mjs';
import { Compactor, planCompaction, chunkBlocks } from '../src/compaction.mjs';
import { HISTORY_CONTEXT_POLICY } from '../src/history-context.mjs';
import { createHub } from '../src/server.mjs';

const row = (id, role, content) => ({ id, role, provider: role === 'assistant' ? 'claude' : 'codex', status: 'complete', content, details: {} });
const long = (tag, n) => tag + '长'.repeat(n);

test('old summaries cannot hide saved companion/failed work; replacement summary policy persists across reopening', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'hub-handoff-summary-')), 'test.sqlite');
  let store = new Store(file);
  try {
    const chat = store.newChat({ workspace: process.cwd() });
    const question = store.message(chat.id, 'user', 'claude', '核对记录');
    const failure = store.message(chat.id, 'assistant', 'claude', 'quota exceeded', 'error', {
      activity: [{ id: 'comment', kind: 'text', text: '已检查输入，验证未完成。' }],
      tools: [{ id: 't', name: 'Read', status: 'complete', input: { file_path: 'input.py' }, output: '保存的工具结果' }]
    });
    store.message(chat.id, 'user', 'antigravity', '继续');
    // Simulate the pre-fix database schema and summary.
    store.db.exec('CREATE TABLE chat_summaries (chat_id TEXT PRIMARY KEY, boundary_id TEXT NOT NULL, summary TEXT NOT NULL, covered INTEGER NOT NULL, provider TEXT, model TEXT, created TEXT NOT NULL)');
    store.db.prepare('INSERT INTO chat_summaries VALUES(?,?,?,?,?,?,?)').run(chat.id, failure.id, '遗漏进度的旧摘要', 2, 'claude', '', new Date().toISOString());
    const compactor = new Compactor({ store, runner: {} });
    const legacy = compactor.summaryFor(chat.id);
    assert.match(buildContext(store.messages(chat.id), null, { summary: legacy }).text, /保存的工具结果/);
    const rows = contextRows(store.messages(chat.id));
    const huge = rows.map(message => ({ ...message, content: message.content + '长'.repeat(4000) }));
    const plan = planCompaction(huge, legacy, { maxTokens: 5000 });
    assert.equal(plan.previous, null);
    assert.equal(plan.rows[0].id, question.id);
    assert.match(plan.rows.find(message => message.id === failure.id).content, /已检查输入，验证未完成/);
    compactor.summarize = async () => '公开进度与工具证据已整理；任务未完成。';
    store.setSetting('context.settings', { summarizers: [{ provider: 'codex', model: '' }] });
    const result = await compactor.compact(chat, plan, {});
    assert.equal(result.summary.historyPolicy, HISTORY_CONTEXT_POLICY);
    store.close(); store = new Store(file);
    const reopened = new Compactor({ store, runner: {} });
    assert.equal(reopened.current(chat.id).historyPolicy, HISTORY_CONTEXT_POLICY);
    assert.equal(reopened.plan(chat.id, { maxTokens: 100000 }), null);
  } finally { store.close(); }
});

test('empty organizer settings select the current model and service, with one notice and default reasoning', async () => {
  const store = new Store(':memory:'), notices = [], models = [];
  try {
    const compactor = new Compactor({ store, runner: {}, broadcast: (event, data) => notices.push({ event, data }) });
    const targets = [];
    const chat = store.newChat({ workspace: process.cwd(), provider: 'deepseek',
      options: { deepseek: { model: 'chosen-model', effort: 'xhigh', provider: 'chosen-service' } } });
    const boundary = store.message(chat.id, 'user', null, '边界');
    const plan = { rows: [], boundaryId: boundary.id, covered: 1 };
    compactor.summarize = async (_, model, _plan, target) => { models.push(model); targets.push(target); return '摘要'; };

    assert.deepEqual(compactor.settings().summarizers, []);
    await compactor.compact(chat, plan);
    assert.deepEqual(compactor.saveSettings({ summarizers: [] }).summarizers, []);
    await compactor.compact(chat, plan);
    assert.deepEqual(models, Array.from({ length: 2 }, () =>
      ({ provider: 'deepseek', model: 'chosen-model', effort: '', service: 'chosen-service' })));
    assert.deepEqual(notices.filter(item => item.event === 'main-model-fallback'), [
      { event: 'main-model-fallback', data: { kind: 'summarizer', chatId: chat.id } }
    ]);
    store.setSetting('context.settings', { preset: 'lean', budgets: { ollama: 4 }, summarizers: [{ provider: 'codex', model: 'saved-model', effort: 'high' }] });
    await compactor.compact(chat, plan);
    assert.deepEqual(models.at(-1), { provider: 'codex', model: 'saved-model', effort: 'high' });
    assert.deepEqual(targets, [9000, 9000, 9000]);
  } finally { store.close(); }
});

test('compaction is planned only when the history outgrows the budget, and ends on a whole exchange', () => {
  const rows = [row('u1', 'user', '问一'), row('a1', 'assistant', long('答一', 3000)), row('u2', 'user', '问二'), row('a2', 'assistant', long('答二', 3000)), row('u3', 'user', '问三')];
  assert.equal(planCompaction(rows, null, { maxTokens: 10000 }), null, 'everything fits');
  const plan = planCompaction(rows, null, { maxTokens: 5000 });
  assert.ok(plan);
  assert.equal(plan.boundaryId, 'a2', 'the kept part starts at a user message');
  assert.deepEqual(plan.rows.map(r => r.id), ['u1', 'a1', 'u2', 'a2']);
  assert.equal(plan.covered, 4);
  // With that summary in place a model switch adds nothing new to summarise.
  const summary = { text: '摘要', boundaryId: 'a2' };
  assert.equal(planCompaction(rows, summary, { maxTokens: 5000 }), null, 'a model switch reuses the summary');
  // A summary whose boundary is gone is ignored.
  assert.equal(planCompaction(rows, { text: '旧', boundaryId: 'missing' }, { maxTokens: 5000 }).previous, null);
  // A byte cap alone can also require compaction.
  assert.ok(planCompaction(rows, null, { maxBytes: 12000 }));
});

test('a later compaction folds the previous summary in and only summarises what came after it', () => {
  const rows = [row('u1', 'user', '问一'), row('a1', 'assistant', '答一'), row('u2', 'user', '问二'), row('a2', 'assistant', long('答二', 4000)), row('u3', 'user', '问三'), row('a3', 'assistant', long('答三', 4000)), row('u4', 'user', '问四')];
  const plan = planCompaction(rows, { text: '前情', boundaryId: 'a1' }, { maxTokens: 6000 });
  assert.equal(plan.previous.text, '前情');
  assert.equal(plan.rows[0].id, 'u2');
  assert.equal(plan.covered, 6);
});

test('a fresh session gets the summary in place of the summarised messages and the archive keeps them', () => {
  const rows = [row('u1', 'user', '最早的问题'), row('a1', 'assistant', '最早的回答'), row('u2', 'user', '第二问'), row('a2', 'assistant', '第二答'), row('u3', 'user', '最新请求')];
  const context = buildContext(rows, null, { maxTokens: 50000, summary: { text: '用户想做甲。', boundaryId: 'a1' }, historyFile: 'X:/h.md' });
  assert.match(context.text, /<对话摘要>\n用户想做甲。\n<\/对话摘要>/);
  assert.equal(context.text.includes('最早的问题'), false);
  assert.match(context.text, /第二问[\s\S]*最新请求$/);
  assert.equal(context.summarized, 2);
  assert.equal(context.earlier.length, 2);
  assert.match(context.text, /X:\/h\.md/);
  // A continuing native session only receives what came after its cursor, never the summary.
  assert.equal(buildContext(rows, 'a2', { summary: { text: '用户想做甲。', boundaryId: 'a1' } }).text, '最新请求');
  assert.equal(contextRows(rows).length, 5);
});

test('oversized material is split for the summariser', () => {
  const chunks = chunkBlocks(['甲'.repeat(30000), '乙'.repeat(30000), '丙'.repeat(300000)], { maxBytes: 120000 });
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) assert.ok(Buffer.byteLength(chunk.join('\n')) <= 120000 + chunk.length);
});

const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true, nativeAutoReview: true }), models: async () => ({ models: [] }), record() {}, list: async () => [] };

test('fresh CLI handoffs can exceed the typed-input character limit and still honor the Antigravity byte guard', async t => {
  const prompts = [];
  const adapter = async ({ prompt, emit }) => {
    prompts.push(prompt);
    emit({ type: 'final-answer', text: 'ok' });
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-handoff-limits-')), workspace = mkdtempSync(join(tmpdir(), 'hub-handoff-limits-ws-'));
  const hub = createHub({ port: 0, dataDir, registry, implementations: { deepseek: adapter, antigravity: adapter } });
  await hub.listen();
  t.after(() => hub.close());
  const { store, runner, compactor } = hub;
  for (const provider of ['deepseek', 'antigravity']) {
    const chat = store.newChat({ provider, workspace, title: provider, options: { [provider]: { model: 'fixture-model', ...(provider === 'deepseek' ? { provider: 'deepseek-account' } : {}) } } });
    for (let i = 0; i < 12; i++) {
      store.message(chat.id, 'user', provider, '旧问题 ' + i);
      store.message(chat.id, 'assistant', provider, 'x'.repeat(20000), 'complete');
    }
    compactor.saveSettings({ preset: 'rich' });
    const { done } = await runner.start(chat.id, '最新问题应完整保留');
    await done;
    assert.match(prompts.at(-1), /最新问题应完整保留\n/);
    assert.ok(prompts.at(-1).length > 100000);
  }
  assert.ok(Buffer.byteLength(prompts[0]) > 184000);
  assert.ok(Buffer.byteLength(prompts.at(-1)) <= 184000);
  const chat = store.newChat({ provider: 'deepseek', workspace, title: '普通输入', options: { deepseek: { model: 'fixture-model', provider: 'deepseek-account' } } });
  await assert.rejects(runner.start(chat.id, 'x'.repeat(100001)), /100000 字符/);
});

test('a long conversation is handed over by the Context Pack with no model call, and deleting the chat removes its archive', { timeout: 30000 }, async t => {
  const prompts = [], summaries = []; let claudeCalls = 0;
  let turn = 0;
  const deepseek = async ({ prompt, emit }) => {
    if (prompt.includes('你是星港的对话整理员')) { summaries.push(prompt); throw new Error('no summariser may run inside a turn'); }
    prompts.push(prompt); turn++;
    const text = `第${turn}答` + '答'.repeat(2000);
    emit({ type: 'replace', text }); emit({ type: 'final-answer', text });
  };
  const claude = async () => { claudeCalls++; throw new Error('no model is asked before the answer'); };
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-compact-')), workspace = mkdtempSync(join(tmpdir(), 'hub-compact-ws-'));
  const hub = createHub({ port: 0, dataDir, registry, implementations: { deepseek, claude } }); await hub.listen(); t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + hub.server.address().port;
  const call = async (path, method = 'GET', data) => { const res = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token, Origin: base }, body: data === undefined ? undefined : JSON.stringify(data) }); const json = await res.json(); if (!res.ok) throw Object.assign(new Error(json.error), { status: res.status }); return json; };

  const defaults = await call('/context/settings');
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.preset, 'balanced');
  assert.equal(defaults.budgets.antigravity, 60);
  assert.equal(defaults.budgets.ollama, 8);
  assert.deepEqual(defaults.overrides, {});
  assert.deepEqual(Object.values(defaults.presets).map(preset => [preset.codex, preset.ollama]), [[30, 4], [60, 8], [90, 16]]);
  assert.equal(defaults.maxInputChars, 100000);
  assert.equal(defaults.byteCaps.antigravity, 184000);
  hub.store.setSetting('context.settings', { budgets: { antigravity: 100, ollama: 60 } });
  const compact = await call('/context/settings', 'PUT', { preset: 'lean' });
  assert.deepEqual(compact.overrides, { antigravity: 100, ollama: 60 });
  assert.equal(compact.budgets.antigravity, 100);
  assert.equal(compact.budgets.deepseek, 30);
  const expanded = await call('/context/settings', 'PUT', { preset: 'rich', budgets: { ollama: null } });
  assert.equal(expanded.budgets.deepseek, 90);
  assert.equal(expanded.budgets.ollama, 16);
  assert.equal(expanded.budgets.antigravity, 100);
  const followed = await call('/context/settings', 'PUT', { preset: 'lean', budgets: { antigravity: null } });
  assert.deepEqual(followed.overrides, {});
  assert.equal(followed.budgets.ollama, 4);
  await assert.rejects(call('/context/settings', 'PUT', { budgets: { deepseek: 2 } }), /4–1000/);
  await assert.rejects(call('/context/settings', 'PUT', { preset: 'bogus' }), /未知交接预设/);
  await call('/context/settings', 'PUT', { budgets: { deepseek: 8 }, summarizers: [{ provider: 'claude', model: '' }, { provider: 'deepseek', model: '' }] });
  // The retired compactor must not be asked to plan or run anything during a send.
  const planned = [], compacted = [];
  hub.compactor.plan = (...args) => { planned.push(args); return null; };
  hub.compactor.compact = (...args) => { compacted.push(args); throw new Error('compact() must not run inside a turn'); };

  const { store, runner } = hub, chat = store.newChat({ provider: 'deepseek', workspace, title: '压缩测试', options: { deepseek: { model: 'fixture-model', provider: 'deepseek-account' } } });
  const ask = async text => { const sent = await call('/chats/' + chat.id + '/messages', 'POST', { text }); await runner.active.get(chat.id)?.done; return sent; };
  for (let i = 1; i <= 8; i++) await ask(`第${i}问`);
  assert.deepEqual(planned, [], 'no compaction is planned');
  assert.deepEqual(compacted, [], 'no compaction runs');
  assert.equal(summaries.length, 0, 'no summariser desk is started');
  assert.equal(claudeCalls, 0, 'the first-choice maintenance model is never asked for a send');
  const last = prompts.at(-1);
  // The fixed section order of the pack (context-pack.mjs), each header once and in sequence.
  const positions = ['## 1 最新用户请求', '## 2 当前目标、有效约束与决定', '## 3 对应的用户原话', '## 4 未解决问题、当前进度、任务与关键产物', '## 5 与当前任务相关的分段整理', '## 6 最近的原文', '## 7 历史读取指引、整理水位与未覆盖范围'].map(header => { assert.equal(last.split(header).length, 2, header + ' once'); return last.indexOf(header); });
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'sections come in the fixed order');
  assert.match(last, /## 1 最新用户请求（原文 · messageId=[\w-]+）\n第8问\n\n## 2/, 'the newest request is delivered verbatim, first');
  assert.match(last, /- \[[^\]]+ · messageId=[\w-]+\] 第1问/, 'the user\'s early words are quoted verbatim with their messageId');
  const first = store.messages(chat.id).find(m => m.content === '第1问');
  assert.ok(last.includes(`messageId=${first.id}] 第1问`), 'the quote cites the real messageId');
  assert.equal(last.includes('<对话摘要>'), false, 'no summary stands in for the history');
  assert.match(last, /未覆盖范围：整个对话（\d+ 条）尚未整理/);
  const reply = store.messages(chat.id).filter(m => m.role === 'assistant').at(-1);
  assert.ok(reply.details.contextPack?.omitted > 0, 'the reply records what the handoff left out');
  assert.equal(reply.details.contextCompaction, undefined);
  assert.ok(reply.details.notices.some(n => /^较早的 \d+ 条消息未直接附带给本次模型，已另存为工作目录下的 \.starport\/history 文件供它读取。$/.test(n)), reply.details.notices.join('\n'));
  assert.ok(reply.details.notices.some(n => /^有 \d+ 条较早的消息既未经整理也未附带，只保存在工作目录的 \.starport\/history 文件里。$/.test(n)), reply.details.notices.join('\n'));
  const archive = join(workspace, '.starport', 'history', chat.id + '.md');
  assert.ok(existsSync(archive));
  assert.match(readFileSync(archive, 'utf8'), /最早|较早的 \d+ 条消息（原文）/);
  assert.match(readFileSync(archive, 'utf8'), /第1问/);
  assert.doesNotMatch(readFileSync(archive, 'utf8'), /## 摘要/);
  assert.equal(store.list().chats.some(c => c.title.startsWith('[工位]')), false);

  // The next turn over the budget is the same: a pack, never a summary.
  await ask('再问一句');
  assert.equal(summaries.length, 0);
  assert.deepEqual(planned, [], 'still no compaction is planned');
  assert.match(prompts.at(-1), /## 1 最新用户请求（原文 · messageId=[\w-]+）\n再问一句\n/);
  assert.match(prompts.at(-1), /messageId=[\w-]+\] 第1问/);

  await call('/chats/' + chat.id, 'DELETE');
  assert.equal(existsSync(archive), false, 'deleting the chat removes its archive');
  assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM chat_summaries').get().n, 0);
});

test('with background maintenance off the handoff is the same pack and still no model is asked', { timeout: 20000 }, async t => {
  let summarized = 0, last = '';
  const deepseek = async ({ prompt, emit }) => {
    if (prompt.includes('你是星港的对话整理员')) summarized++;
    last = prompt; const text = '答'.repeat(3000); emit({ type: 'replace', text }); emit({ type: 'final-answer', text });
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-compact-off-')), workspace = mkdtempSync(join(tmpdir(), 'hub-compact-off-ws-'));
  const hub = createHub({ port: 0, dataDir, registry, implementations: { deepseek } }); await hub.listen(); t.after(() => hub.close());
  hub.store.setSetting('context.settings', { enabled: false, budgets: { deepseek: 8 } });
  const chat = hub.store.newChat({ provider: 'deepseek', workspace, title: '关闭整理', options: { deepseek: { model: 'fixture-model', provider: 'deepseek-account' } } });
  for (let i = 1; i <= 5; i++) { await hub.runner.start(chat.id, `问${i}`).then(r => r.done); }
  assert.equal(summarized, 0);
  assert.match(last, /## 7 历史读取指引、整理水位与未覆盖范围[\s\S]*更早的 \d+ 条没有附带/);
  assert.match(last, /## 1 最新用户请求（原文 · messageId=[\w-]+）\n问5\n\n## 2/);
  assert.equal(hub.maintenance.enabled(), false);
});

test('deleting a room with its conversations removes their archives', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'hub-compact-room-ws-'));
  const store = new Store(':memory:');
  try {
    const room = store.group('科研'), chat = store.newChat({ group_id: room.id, provider: 'deepseek', workspace, title: '房间里的对话' });
    const file = join(workspace, '.starport', 'history', chat.id + '.md');
    const rows = [row('a', 'user', '旧'.repeat(50000)), row('b', 'assistant', '旧'.repeat(50000)), row('c', 'user', '新')];
    writeHistoryArchive(file, chat, buildContext(rows, null, { maxBytes: 100000, historyFile: file }));
    assert.ok(existsSync(file));
    store.deleteGroup(room.id, { mode: 'move' });
    assert.ok(existsSync(file), 'moving the conversations out keeps their archives');
    const other = store.group('另一间');
    store.updateChat(chat.id, { group_id: other.id });
    store.deleteGroup(other.id, { mode: 'delete' });
    assert.equal(existsSync(file), false);
  } finally { store.close(); }
});
