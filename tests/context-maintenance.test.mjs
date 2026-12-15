import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Compactor } from '../src/compaction.mjs';
import { ContextMaintenance, classifyError, usageOf, parseJson, segmentEpisodes, EPISODE_MIN_TOKENS, IDLE_SETTLE_MS } from '../src/context-maintenance.mjs';
import { ContextPacks } from '../src/context-pack.mjs';

const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {}, list: async () => [] };
const reply = (emit, text) => { emit({ type: 'replace', text }); emit({ type: 'final-answer', text }); };
const note = `第几段整理
1. 用户要求：【用户】保持接口不变
2. 结论与决定：【推断】迁移到 SQLite
6. 段末状态：迁移脚本进行中`;
async function until(condition, limit = 10000) {
  for (let i = 0; i < limit / 10; i++) { if (condition()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('maintenance did not reach the expected state');
}

// A chat, a runner with fake tools and the scheduler. Every call a fake tool receives is recorded.
async function fixture(t, { tools = {}, settings = null, settleMs = 0, tickMs = 10, mergeAt, retryDelayMs = 0 } = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'starport-maintain-')), store = new Store(':memory:'), calls = [], clock = { value: Date.now() }, busy = { value: false };
  const implementations = {};
  for (const [provider, run] of Object.entries(tools)) implementations[provider] = args => { calls.push({ provider, prompt: args.prompt }); return run(args); };
  const runner = new Runner(store, registry, () => {}, implementations);
  const compactor = new Compactor({ store, runner });
  const maintenance = new ContextMaintenance({ store, runner, compactor, isBusy: () => busy.value, now: () => clock.value, tickMs, settleMs, mergeAt, retryDelayMs });
  if (settings) compactor.saveSettings(settings);
  t.after(async () => { await maintenance.close(); await runner.close(); store.close(); rmSync(workspace, { recursive: true, force: true }); });
  const chat = store.newChat({ provider: 'deepseek', workspace, title: '长对话' });
  // Each exchange is 16000 estimated tokens: one episode, closed at the next user message.
  const longChat = (exchanges = 3) => {
    const ids = [];
    for (let i = 0; i < exchanges; i++) {
      ids.push(store.message(chat.id, 'user', 'deepseek', `任务${i}：保持接口不变 ` + '甲'.repeat(8000)).id);
      ids.push(store.message(chat.id, 'assistant', 'deepseek', '乙'.repeat(8000), 'complete').id);
    }
    return ids;
  };
  const ticks = async (count = 5) => { for (let i = 0; i < count; i++) { maintenance.tick(); await new Promise(r => setTimeout(r, 10)); } };
  return { store, runner, compactor, maintenance, calls, clock, busy, chat, longChat, ticks, workspace };
}

test('errors are classified and desk usage is read from any tool\'s shape', () => {
  assert.equal(classifyError('HTTP 429 quota exceeded'), 'quota');
  assert.equal(classifyError('额度已用完'), 'quota');
  assert.equal(classifyError('Claude Code 尚未登录，请先登录'), 'auth');
  assert.equal(classifyError('401 Unauthorized'), 'auth');
  assert.equal(classifyError('ECONNRESET'), 'transient');
  assert.equal(classifyError('请求失败 (504)'), 'error');
  assert.deepEqual(usageOf({ details: { usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 } } }), { input: 105, output: 20, raw: '{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":5}' });
  const cumulative = usageOf({ details: { usage: { total: { inputTokens: 900 }, last: { inputTokens: 30, outputTokens: 4 } } } });
  assert.deepEqual({ input: cumulative.input, output: cumulative.output }, { input: 30, output: 4 }, 'the last request, not the cumulative total');
  assert.equal(usageOf({ details: {} }), null);
  assert.deepEqual(parseJson('```json\n{"version":1,"items":[]}\n```'), { version: 1, items: [] });
  assert.equal(parseJson('not json'), null);
  assert.equal(IDLE_SETTLE_MS, 15000, 'maintenance waits for the user\'s work to be quiet');
});

test('default on: an idle scheduler writes each episode once, then the state card, and records every attempt', { timeout: 20000 }, async t => {
  const seen = [];
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'deepseek' }] }, tools: { deepseek: async ({ prompt, emit }) => {
    emit({ type: 'usage', usage: { input_tokens: 100, output_tokens: 20 } });
    if (prompt.startsWith('你是星港的对话状态整理员')) {
      seen.push('state');
      const id = /\[messageId=([\w-]+)\]/.exec(prompt)[1];
      reply(emit, JSON.stringify({ version: 0, items: [{ kind: 'constraint', text: '保持接口不变', sourceMessageIds: [id], authority: 'user' }] }));
    } else if (prompt.startsWith('你是星港的对话整理员')) { seen.push('segment'); reply(emit, note); }
    else throw new Error('unexpected prompt: ' + prompt.slice(0, 80));
  } } });
  assert.equal(f.maintenance.enabled(), true, 'maintenance is on unless switched off');
  assert.equal(f.maintenance.needsWork(f.chat.id), false, 'an empty chat needs nothing');
  const ids = f.longChat(3);
  assert.equal(f.maintenance.needsWork(f.chat.id), true, 'an unmaintained long chat is picked up');
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  const episodes = f.maintenance.episodes(f.chat.id), job = f.maintenance.job(f.chat.id), state = f.maintenance.state(f.chat.id);
  assert.deepEqual(episodes.map(e => [e.kind, e.status, e.provider, e.model]), [['segment', 'done', 'deepseek', ''], ['segment', 'done', 'deepseek', ''], ['segment', 'done', 'deepseek', '']]);
  assert.deepEqual(episodes.map(e => [e.startMessageId, e.endMessageId]), [[ids[0], ids[1]], [ids[2], ids[3]], [ids[4], ids[5]]]);
  assert.ok(episodes.every(e => e.tokenEstimate >= EPISODE_MIN_TOKENS && e.version === 1 && e.inputHash.length === 64 && e.content.includes('段末状态')));
  assert.deepEqual(seen, ['segment', 'segment', 'segment', 'state']);
  assert.equal(state.throughMessageId, ids[5]); assert.equal(state.episodeThrough, 2); assert.equal(state.version, 1); assert.equal(state.provider, 'deepseek');
  assert.equal(state.items[0].authority, 'user', 'the user message cited in the patch is real'); assert.deepEqual(state.items[0].sourceMessageIds, [ids[0]]);
  assert.deepEqual(job.segments.map(s => s.status), ['done', 'done', 'done']);
  assert.equal(job.attempts.length, 4);
  assert.deepEqual(job.attempts.map(a => [a.label, a.status, a.kind]), [['segment 0', 'complete', null], ['segment 1', 'complete', null], ['segment 2', 'complete', null], ['state', 'complete', null]]);
  for (const attempt of job.attempts) { assert.equal(typeof attempt.durationMs, 'number'); assert.ok(attempt.startedAt && attempt.endedAt); }
  assert.deepEqual({ input: job.attempts[0].usage.input, output: job.attempts[0].usage.output }, { input: 100, output: 20 });
  const status = f.maintenance.status(f.chat.id);
  assert.deepEqual({ ...status.usage, durationMs: typeof status.usage.durationMs }, { calls: 4, errors: 0, durationMs: 'number', inputTokens: 400, outputTokens: 80 });
  assert.equal(status.watermark.episodes, 3); assert.equal(status.watermark.throughMessageId, ids[5]); assert.equal(status.running, false);
  assert.equal(f.store.list().chats.some(c => c.options?.desk), false, 'the maintenance desk is gone');
  // Nothing new to do: ticks and wakes never compute a finished segment again.
  f.store.message(f.chat.id, 'user', 'deepseek', '再说一句'); f.maintenance.wake(f.chat.id);
  await f.ticks(20);
  assert.equal(f.maintenance.job(f.chat.id).attempts.length, 4, 'a finished segment is never computed twice');
  assert.equal(f.maintenance.episodes(f.chat.id).length, 3);
  assert.equal(f.maintenance.needsWork(f.chat.id), false);
  // The pack now carries the organized state and notes for the next fresh session.
  const packs = new ContextPacks({ store: f.store, maintenance: f.maintenance });
  const request = f.store.message(f.chat.id, 'user', 'deepseek', '请继续迁移脚本');
  const pack = packs.build({ chat: f.chat, messages: f.store.messages(f.chat.id), request: { id: request.id, text: request.content }, limits: { maxTokens: 20000 }, historyTool: true });
  assert.match(pack.text, /- \[有效约束 · 用户 · messageId=[\w-]+\] 保持接口不变/);
  assert.equal(pack.text.split('[分段 1 ·').length, 2, 'the episode notes are in the pack');
  assert.match(pack.text, new RegExp(`- 整理水位：对话状态整理到 messageId=${ids[5]}（[^）]+）；分段整理完成 3 段，覆盖到 messageId=${ids[5]}。`));
  assert.equal(pack.watermark.uncoveredMessages, 1);
  assert.equal(pack.watermark.omittedUnorganized, 0);
  assert.match(pack.text, /- 未覆盖范围：水位之后有 1 条消息（约 \d+ token）尚未整理，只以原文提供/);
});

test('switched off, no background model is called; switched on again, the same chat is maintained', { timeout: 20000 }, async t => {
  let asked = 0;
  const f = await fixture(t, { settings: { enabled: false, summarizers: [{ provider: 'deepseek' }] }, tools: { deepseek: async ({ prompt, emit }) => { asked++; reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note); } } });
  assert.equal(f.maintenance.enabled(), false);
  f.longChat(1);
  f.maintenance.start(); f.maintenance.wake(f.chat.id); await f.ticks(20);
  assert.equal(asked, 0, 'no model is called while maintenance is off');
  assert.equal(f.maintenance.job(f.chat.id), null);
  // The deterministic handoff does not depend on it.
  const packs = new ContextPacks({ store: f.store, maintenance: f.maintenance });
  const request = f.store.message(f.chat.id, 'user', 'deepseek', '继续');
  assert.match(packs.build({ chat: f.chat, messages: f.store.messages(f.chat.id), request: { id: request.id, text: request.content }, limits: { maxTokens: 20000 } }).text, /## 1 最新用户请求/);
  f.compactor.saveSettings({ enabled: true });
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  assert.equal(f.maintenance.episodes(f.chat.id).length, 1);
});

test('maintenance waits for an active run, yields when one starts, and resumes from the same segment', { timeout: 20000 }, async t => {
  const started = [];
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'deepseek' }] }, tools: { deepseek: async ({ prompt, emit, setControl, signal }) => {
    started.push(prompt.includes('状态整理员') ? 'state' : 'segment');
    if (started.length === 1) await new Promise(resolve => setControl({ stop: resolve }));
    if (signal.aborted) throw Object.assign(new Error('已停止'), { canceled: true });
    reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note);
  } } });
  f.longChat(2);
  f.busy.value = true;
  f.maintenance.start(); await f.ticks(20);
  assert.deepEqual(started, [], 'nothing starts while a conversation, companion or workflow runs');
  f.busy.value = false;
  await until(() => started.length === 1);
  // A run of the user's begins: the desk is stopped within a second and the segment stays to be done.
  f.busy.value = true;
  await until(() => f.maintenance.job(f.chat.id)?.status === 'paused');
  assert.deepEqual(started, ['segment'], 'no further segment was started');
  assert.equal(f.maintenance.episodes(f.chat.id).length, 0, 'an interrupted segment leaves no episode');
  assert.equal(f.maintenance.job(f.chat.id).resumeFrom, 0);
  assert.equal(f.maintenance.job(f.chat.id).attempts[0].status, 'paused');
  assert.equal(f.runner.active.size, 0, 'the maintenance desk was stopped');
  f.busy.value = false;
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  assert.deepEqual(started, ['segment', 'segment', 'segment', 'state']);
  assert.equal(f.maintenance.episodes(f.chat.id).length, 2);
  assert.deepEqual(f.maintenance.job(f.chat.id).attempts.map(a => [a.label, a.status]), [['segment 0', 'paused'], ['segment 0', 'complete'], ['segment 1', 'complete'], ['state', 'complete']]);
});

test('a quota failure on segment 3 switches the model at once and resumes there; segments 1–2 are not recomputed', { timeout: 20000 }, async t => {
  const log = [];
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'codex' }, { provider: 'deepseek' }] }, tools: {
    codex: async ({ prompt, emit }) => { if (prompt.includes('（第 3 段）')) { log.push('codex:quota'); throw new Error('HTTP 429 quota exceeded'); } log.push('codex'); reply(emit, note); },
    deepseek: async ({ prompt, emit }) => { log.push(prompt.includes('状态整理员') ? 'deepseek:state' : 'deepseek'); reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note); } } });
  const ids = f.longChat(3);
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  assert.deepEqual(log, ['codex', 'codex', 'codex:quota', 'deepseek', 'deepseek:state']);
  assert.deepEqual(f.maintenance.episodes(f.chat.id).map(e => [e.provider, e.startMessageId]), [['codex', ids[0]], ['codex', ids[2]], ['deepseek', ids[4]]]);
  const attempts = f.maintenance.job(f.chat.id).attempts;
  assert.deepEqual(attempts.map(a => [a.label, a.provider, a.status, a.kind]), [['segment 0', 'codex', 'complete', null], ['segment 1', 'codex', 'complete', null], ['segment 2', 'codex', 'error', 'quota'], ['segment 2', 'deepseek', 'complete', null], ['state', 'deepseek', 'complete', null]]);
  assert.equal(attempts[2].error, 'HTTP 429 quota exceeded');
  assert.equal(f.maintenance.job(f.chat.id).modelIndex, 1, 'the next piece of work starts with the model that worked');
});

test('a network failure gets a limited retry with the same model; a model that keeps failing is left for the next one', { timeout: 20000 }, async t => {
  let drops = 0;
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'deepseek' }, { provider: 'codex' }] }, tools: {
    deepseek: async ({ prompt, emit }) => { if (prompt.includes('（第 1 段）') && drops++ < 1) throw new Error('ECONNRESET'); if (prompt.includes('（第 2 段）')) throw Object.assign(new Error('整理模型没有返回内容'), { kind: 'empty' }); reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note); },
    codex: async ({ prompt, emit }) => { reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note); } } });
  f.longChat(2);
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  const attempts = f.maintenance.job(f.chat.id).attempts;
  assert.deepEqual(attempts.map(a => [a.label, a.provider, a.status, a.kind]), [['segment 0', 'deepseek', 'error', 'transient'], ['segment 0', 'deepseek', 'complete', null], ['segment 1', 'deepseek', 'error', 'empty'], ['segment 1', 'codex', 'complete', null], ['state', 'codex', 'complete', null]]);
  assert.deepEqual(f.maintenance.episodes(f.chat.id).map(e => e.provider), ['deepseek', 'codex']);
});

test('when every model fails the job records the error and waits; the next pass resumes at the failed segment', { timeout: 20000 }, async t => {
  let failing = true;
  const answer = prompt => prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note;
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'codex' }, { provider: 'deepseek' }] }, tools: {
    codex: async ({ prompt, emit }) => { if (failing && prompt.includes('（第 2 段）')) throw new Error('请先登录'); reply(emit, answer(prompt)); },
    deepseek: async ({ prompt, emit }) => { if (failing && prompt.includes('（第 2 段）')) throw new Error('401 Unauthorized'); reply(emit, answer(prompt)); } } });
  f.longChat(3);
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'error');
  const failed = f.maintenance.job(f.chat.id);
  assert.equal(failed.resumeFrom, 1, JSON.stringify(failed.attempts));
  assert.equal(failed.nextRunAt > failed.updatedAt, true, 'the next try waits');
  assert.deepEqual(failed.attempts.map(a => [a.label, a.kind]), [['segment 0', null], ['segment 1', 'auth'], ['segment 1', 'auth']]);
  assert.deepEqual(f.maintenance.episodes(f.chat.id).map(e => e.episodeIndex), [0]);
  await f.ticks(20);
  assert.equal(f.maintenance.job(f.chat.id).attempts.length, 3, 'no retry before the backoff has passed');
  failing = false; f.clock.value = Date.parse(failed.nextRunAt) + 1;
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  assert.deepEqual(f.maintenance.job(f.chat.id).attempts.map(a => [a.label, a.provider, a.status]), [['segment 0', 'codex', 'complete'], ['segment 1', 'codex', 'error'], ['segment 1', 'deepseek', 'error'], ['segment 1', 'codex', 'complete'], ['segment 2', 'codex', 'complete'], ['state', 'codex', 'complete']]);
  assert.deepEqual(f.maintenance.episodes(f.chat.id).map(e => e.episodeIndex), [0, 1, 2]);
  assert.equal(f.maintenance.episodes(f.chat.id)[0].version, 1, 'segment 1 was not rewritten');
});

test('the state card only takes the user\'s decisions from real user messages, and a patch for an old version is asked again', { timeout: 20000 }, async t => {
  let replyNumber = 0, ids;
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'deepseek' }] }, tools: { deepseek: async ({ prompt, emit }) => {
    if (!prompt.startsWith('你是星港的对话状态整理员')) return reply(emit, note);
    replyNumber++;
    const items = [{ id: 'a', kind: 'constraint', text: '保持接口不变', sourceMessageIds: [ids[0]], authority: 'user' },
      { id: 'b', kind: 'decision', text: '伙伴转述的决定', sourceMessageIds: [ids[1]], authority: 'user' },
      { id: 'c', kind: 'open', text: '迁移脚本未写', status: 'pending' }];
    // The first answer is written against a version that no longer exists.
    reply(emit, JSON.stringify({ version: replyNumber === 1 ? 7 : 0, items }));
  } } });
  ids = f.longChat(1);
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  const attempts = f.maintenance.job(f.chat.id).attempts, state = f.maintenance.state(f.chat.id);
  assert.deepEqual(attempts.map(a => [a.label, a.status, a.kind]), [['segment 0', 'complete', null], ['state', 'error', 'stale'], ['state', 'complete', null]]);
  assert.equal(state.version, 1);
  assert.deepEqual(state.items.map(item => [item.id, item.authority, item.status]), [['a', 'user', 'active'], ['b', 'model_inferred', 'active'], ['c', 'model_inferred', 'pending']], 'a companion\'s words are marked 模型推断');
  assert.deepEqual(state.items[1].sourceMessageIds, [ids[1]], 'the source is kept for the record');
  assert.equal(state.episodeThrough, 0); assert.equal(state.throughMessageId, ids[1]);
});

test('empty organizer settings use the main model for segments, state and coarse views', { timeout: 20000 }, async t => {
  const f = await fixture(t, { mergeAt: 2, settings: { summarizers: [] }, tools: {
    deepseek: async ({ prompt, emit }) => reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note)
  } });
  f.longChat(2);
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  const attempts = f.maintenance.job(f.chat.id).attempts;
  assert.deepEqual([...new Set(attempts.map(attempt => attempt.label.split(' ')[0]))].sort(), ['merge', 'segment', 'state']);
  assert.ok(attempts.every(attempt => attempt.provider === 'deepseek'));
  assert.equal(f.store.setting('context.mainModelHintShown', false), true);
});

test('the configured model folds segment notes into a coarse view without rewriting the originals', { timeout: 20000 }, async t => {
  const f = await fixture(t, { mergeAt: 2, settings: { summarizers: [{ provider: 'codex' }] }, tools: {
    codex: async ({ prompt, emit }) => reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' :
      prompt.includes('粗粒度') ? '较早各段的概览：用户要求保持接口不变。' : note) } });
  const ids = f.longChat(2);
  assert.equal(f.maintenance.mergePending(f.chat.id), false, 'nothing to merge before any note exists');
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  const episodes = f.maintenance.episodes(f.chat.id), coarse = episodes.find(e => e.kind === 'coarse');
  assert.deepEqual(episodes.map(e => [e.episodeIndex, e.kind, e.provider]), [[-1, 'coarse', 'codex'], [0, 'segment', 'codex'], [1, 'segment', 'codex']]);
  assert.deepEqual([coarse.parentFrom, coarse.parentTo, coarse.startMessageId, coarse.endMessageId], [0, 1, ids[0], ids[3]]);
  assert.equal(coarse.content, '较早各段的概览：用户要求保持接口不变。');
  assert.ok(episodes.filter(e => e.kind === 'segment').every(e => e.content === note && e.version === 1));
  assert.equal(f.maintenance.job(f.chat.id).attempts.at(-1).label, 'merge');
  assert.equal(f.maintenance.mergePending(f.chat.id), false);
  const packs = new ContextPacks({ store: f.store, maintenance: f.maintenance });
  assert.deepEqual(packs.views(f.chat.id).map(e => e.kind), ['coarse'], 'the coarse view stands in for the notes it covers');
});

test('old conversations are migrated in order, with checkpoints before all episodes finish', async t => {
  const phases = [];
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'deepseek' }] }, tools: {
    deepseek: async ({ prompt, emit }) => {
      const version = prompt.match(/<当前状态卡 版本 (\d+)>/);
      if (!version) { phases.push('episode'); return reply(emit, note); }
      const ids = [...prompt.matchAll(/\[messageId=([\w-]+)\]/g)].map(match => match[1]);
      phases.push(ids);
      reply(emit, JSON.stringify({ version: Number(version[1]), items: [] }));
    }
  } });
  const ids = f.longChat(4);
  f.clock.value += 45 * 86400_000;
  f.maintenance.start();
  await until(() => f.maintenance.job(f.chat.id)?.status === 'complete');
  assert.deepEqual(phases, ['episode', 'episode', 'episode', [ids[0], ids[2], ids[4]], 'episode', [ids[6]]]);
  assert.equal(f.maintenance.state(f.chat.id).throughMessageId, ids[7]);
  assert.equal(f.maintenance.state(f.chat.id).version, 2);
  f.store.deleteChat(f.chat.id);
  assert.deepEqual(f.maintenance.episodes(f.chat.id), []);
  assert.equal(f.maintenance.state(f.chat.id), null);
  assert.equal(f.maintenance.job(f.chat.id), null);
});

test('a job interrupted by a restart resumes from its first unfinished segment', { timeout: 20000 }, async t => {
  const f = await fixture(t, { settings: { summarizers: [{ provider: 'deepseek' }] }, tools: { deepseek: async ({ prompt, emit }) => reply(emit, prompt.includes('状态整理员') ? '{"version":0,"items":[]}' : note) } });
  f.longChat(2);
  f.store.db.prepare('INSERT INTO chat_context_jobs(job_id,chat_id,status,phase,resume_from,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('job', f.chat.id, 'running', 'episodes', 1, new Date().toISOString(), new Date().toISOString());
  const again = new ContextMaintenance({ store: f.store, runner: f.runner, compactor: f.compactor, now: () => f.clock.value, tickMs: 10, settleMs: 0 });
  assert.equal(again.job(f.chat.id).status, 'paused', 'a restart pauses what was running');
  assert.match(again.job(f.chat.id).error, /重启/);
  again.start();
  try { await until(() => again.job(f.chat.id)?.status === 'complete'); } finally { await again.close(); }
  assert.deepEqual(again.job(f.chat.id).attempts.map(a => a.label), ['segment 0', 'segment 1', 'state']);
});

test('segments are cut at task boundaries between 15k and 20k tokens, and a short tail waits', () => {
  const row = (role, size, created = '2026-11-30T00:00:00.000Z') => ({ role, content: '中'.repeat(size), created, provider: 'codex' });
  const rows = [row('user', 500), row('assistant', 8000), row('assistant', 8000), row('user', 500), row('assistant', 9000), row('user', 100), row('assistant', 9000), row('assistant', 9000), row('user', 200), row('assistant', 300)];
  assert.deepEqual(segmentEpisodes(rows).map(s => [s.start, s.end, s.tokens]), [[0, 2, 16500], [3, 6, 18600]], 'rows 7–9 (9500 tokens) stay open');
  const afterGap = rows.slice(6).map(row => ({ ...row, created: '2026-12-02T00:00:00.000Z' }));
  assert.deepEqual(segmentEpisodes([rows[1], ...afterGap]).map(s => [s.start, s.end]), [[0, 0], [1, 2]], 'a pause of days closes a segment too');
  assert.deepEqual(segmentEpisodes([]), []);
});
