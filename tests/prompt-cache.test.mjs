import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { normalizePromptCache, computeChatPromptCache } from '../src/prompt-cache.mjs';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { createHub } from '../src/server.mjs';

const registry = {
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true }), record() {}, list: async () => [], models: async () => ({ models: [] })
};
const codex = (inputTokens, cachedInputTokens, cacheWriteInputTokens = 0) => ({ inputTokens, cachedInputTokens, cacheWriteInputTokens });
const claude = (input_tokens, cache_read_input_tokens, cache_creation_input_tokens = 0) => ({ input_tokens, cache_read_input_tokens, cache_creation_input_tokens });
const agy = (input_tokens, cache_read_tokens, cache_write_tokens = 0) => ({ input_tokens, cache_read_tokens, cache_write_tokens });
const turn = (id, provider, usage, extra) => ({
  id, provider, usage, status: 'complete', sessionId: 'native', model: 'model',
  created: new Date(Date.UTC(2026, 0, 1, 0, id)).toISOString(), ...extra
});
const counts = metric => metric && [
  metric.totalInputTokens, metric.uncachedInputTokens, metric.cacheReadTokens, metric.cacheWriteTokens,
  metric.percent, metric.hasCacheWrite
];

test('normalizes per-turn, additive and inclusive usage; requires explicit valid cache fields', () => {
  const cases = [
    ['claude', claude(10, 80, 10), [100, 10, 80, 10, 80, true]],
    ['claude', { input_tokens: 80, cache_creation_input_tokens: 20 }, [100, 80, 0, 20, 0, true]],
    ['codex', { last: codex(100, 75, 5) }, [100, 20, 75, 5, 75, true]],
    ['codex', { last: codex(100, 75, 50) }, [100, 25, 75, 0, 75, false]],
    ['antigravity', { input_tokens: 20, cached_content_token_count: 70, cache_creation_input_tokens: 10 }, [100, 20, 70, 10, 70, true]],
    ['deepseek', { inputTokens: 20, cacheReadTokens: 70, cacheWriteTokens: 10 }, [100, 20, 70, 10, 70, true]],
    ['deepseek', { prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20 }, [100, 20, 80, 0, 80, false]],
    ['deepseek', { prompt_tokens: 100, prompt_cache_hit_tokens: 90 }, [100, 10, 90, 0, 90, false]],
    ['zcode', { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 95 } }, [100, 5, 95, 0, 95, false]],
    ['future', { input_tokens: 100, input_tokens_details: { cached_tokens: 100 } }, [100, 0, 100, 0, 100, false]],
    ['future', { promptTokenCount: 100, cachedContentTokenCount: 30 }, [100, 70, 30, 0, 30, false]],
    ['future', { prompt_token_count: 100, cached_content_token_count: 42 }, [100, 58, 42, 0, 42, false]],
    ['future', claude(10, 90), [100, 10, 90, 0, 90, true]],
    ['ollama', { input_tokens: 100, output_tokens: 20 }, null],
    ['future', undefined, null],
    ['future', { prompt_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } }, null],
    ['claude', claude(0, 0), null],
    ['claude', claude(40, -2), null],
    ['claude', claude(40, '2'), null],
    ['codex', { total: codex(100, 110), last: codex(10, 3) }, null],
    ['codex', { last: { inputTokens: 100 } }, null]
  ];
  for (const [provider, usage, expected] of cases)
    assert.deepEqual(counts(normalizePromptCache(provider, usage)), expected, JSON.stringify({ provider, usage }));
});

test('Codex uses full-turn deltas, imported-session last usage, resets and safe fallbacks', () => {
  const rows = [
    turn(1, 'codex', null),
    turn(2, 'codex', { total: codex(2000, 1200), last: codex(20, 12) }),
    turn(3, 'codex', { total: codex(2200, 1380, 10), last: codex(10, 3) }),
    turn(4, 'codex', { total: codex(2200, 1380, 10), last: codex(10, 3) }),
    turn(5, 'codex', { total: codex(45, 40), last: codex(20, 16) }),
    turn(6, 'codex', { total: codex(60, 44) }),
    turn(7, 'codex', { last: codex(20, 0) }),
    turn(8, 'codex', { total: codex(100, 50), last: codex(20, 6) }),
    turn(9, 'codex', { total: codex(100, 120), last: codex(20, 6) }),
    turn(10, 'codex', { total: codex(100, 78) }, { sessionId: 'second' })
  ];
  const { byMessageId, summary } = computeChatPromptCache(rows, 'codex');
  assert.deepEqual([...byMessageId.keys()], [2, 3, 5, 6, 7, 8, 10]);
  assert.deepEqual([...byMessageId.values()].map(x => x.totalInputTokens), [20, 200, 20, 15, 20, 20, 100]);
  assert.deepEqual(counts(byMessageId.get(3)), [200, 10, 180, 10, 90, true]);
  assert.equal(byMessageId.get(2).basis, 'codex-last');
  assert.equal(byMessageId.get(3).basis, 'codex-delta');
  assert.equal(summary.turns, 7);
  assert.equal(summary.cumulative.totalInputTokens, 395);
  assert.equal(summary.cumulative.cacheReadTokens, 296);
});

test('Codex failed and interrupted turns without usage leave the last measured baseline intact', () => {
  const rows = [
    turn(1, 'codex', { total: codex(1000, 900) }),
    turn(2, 'codex', null, { status: 'error' }),
    turn(3, 'codex', null, { status: 'interrupted' }),
    turn(4, 'codex', { total: codex(1500, 1350), last: codex(25, 0) })
  ];
  const { byMessageId, summary } = computeChatPromptCache(rows, 'codex');
  assert.deepEqual([...byMessageId.keys()], [1, 4]);
  assert.equal(summary.latest.basis, 'codex-delta');
  assert.deepEqual(counts(summary.latest), [500, 50, 450, 0, 90, false]);
  assert.equal(summary.cumulative.totalInputTokens, 1500);
});

test('Antigravity uses disjoint inputs, skips failed zero rounds and restarts a regressed counter', () => {
  const rows = [
    turn(1, 'antigravity', agy(10, 90)),
    turn(2, 'antigravity', agy(0, 0), { status: 'error' }),
    turn(3, 'antigravity', agy(30, 165, 5)),
    turn(4, 'antigravity', agy(10, 10)),
    turn(5, 'antigravity', agy(30, 90), { status: 'running' }),
    turn(6, 'antigravity', agy(2, 10), { isWorkflow: true })
  ];
  const { byMessageId, summary } = computeChatPromptCache(rows, 'antigravity');
  assert.deepEqual([...byMessageId.keys()], [1, 3, 4]);
  assert.deepEqual(counts(byMessageId.get(3)), [100, 20, 75, 5, 75, true]);
  assert.deepEqual(counts(byMessageId.get(4)), [20, 10, 10, 0, 50, false]);
  assert.equal(summary.latest.messageId, 5);
  assert.equal(summary.cumulative.totalInputTokens, 320);
  assert.equal(summary.turns, 4);
});

test('summary follows the selected provider and only annotates low or sharply dropped hit rates', () => {
  const first = turn(1, 'claude', claude(10, 90));
  const low = turn(2, 'claude', claude(65, 35));
  const note = (rows, provider = 'claude') => computeChatPromptCache(rows, provider).summary?.dropNote;
  assert.deepEqual(note([low]), { code: 'first-turn', prevPercent: null });
  assert.deepEqual(note([first, turn(2, 'ollama'), { ...low, id: 3, compacted: true }]), { code: 'provider-switched', prevPercent: 90 });
  for (const [code, extra] of [
    ['compacted', { compacted: true }], ['model-changed', { model: 'changed' }],
    ['session-reset', { sessionId: 'other' }], ['session-reset', { hasContextPack: true }],
    ['idle-gap', { created: '2026-01-01T00:06:00.000Z' }], ['prefix-changed', {}]
  ]) assert.deepEqual(note([first, { ...low, ...extra }]), { code, prevPercent: 90 });
  assert.equal(note([first, { ...low, usage: claude(12, 88), compacted: true }]), null);
  assert.equal(note([first, low], 'ollama'), undefined);
  const ds = [turn(1, 'deepseek', { inputTokens: 10, cacheReadTokens: 90 }),
    turn(2, 'deepseek', { inputTokens: 190, cacheReadTokens: 10 }, { sessionId: 'another' })];
  const { summary } = computeChatPromptCache(ds, 'deepseek');
  assert.equal(summary.cumulative.totalInputTokens, 300);
  assert.equal(summary.cumulative.percent, 100 / 300 * 100);
  assert.equal(summary.dropNote.code, 'prefix-changed');
  const single = computeChatPromptCache(ds.slice(0, 1), 'deepseek').summary;
  assert.equal(single.turns, 1);
  assert.deepEqual(counts(single.latest), counts(single.cumulative));
});

test('Antigravity can report idle gaps and prefix changes with unknown models', () => {
  const first = turn(1, 'antigravity', agy(10, 90), { model: null });
  const latest = turn(2, 'antigravity', agy(80, 120), { model: null });
  const note = row => computeChatPromptCache([first, row], 'antigravity').summary.dropNote;
  assert.deepEqual(note(latest), { code: 'prefix-changed', prevPercent: 90 });
  assert.deepEqual(note({ ...latest, created: '2026-01-01T00:06:00.000Z' }), { code: 'idle-gap', prevPercent: 90 });
  assert.deepEqual(note({ ...latest, model: 'reported-later' }), { code: 'prefix-changed', prevPercent: 90 });
});

test('legacy compaction and in-place assistant writes are reflected in the cached snapshot', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({options:{claude:{model:'fixture-model'}}, provider: 'claude', workspace: process.cwd() });
  const runner = new Runner(store, registry, () => {});
  store.message(chat.id, 'assistant', 'claude', 'earlier', 'complete', { usage: claude(10, 90) });
  const reply = store.message(chat.id, 'assistant', 'claude', 'legacy', 'pending', {
    contextCompaction: { source: 'legacy' }, usage: claude(90, 10)
  });
  store.message(chat.id, 'user', 'claude', 'newer row');
  const snapshot = () => runner.promptCacheSnapshot(chat.id, 'claude');
  assert.equal(snapshot().summary.dropNote.code, 'compacted');
  assert.equal(snapshot().byMessageId.has(reply.id), false);
  reply.status = 'complete';
  store.saveMessage(reply);
  assert.equal(snapshot().byMessageId.get(reply.id).percent, 10);
  reply.details.usage = claude(80, 20);
  store.saveMessage(reply);
  assert.equal(snapshot().byMessageId.get(reply.id).percent, 20);
});

test('Store and Runner preserve the delta across pagination and stream through final and followed replies', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({options:{codex:{model:'fixture-model'}}, provider: 'codex', workspace: process.cwd() });
  const history = store.message(chat.id, 'assistant', 'codex', 'old', 'complete', {
    usage: { total: codex(100, 90) }, sessionId: 'native', model: 'model'
  });
  for (let n = 0; n < 55; n++) store.message(chat.id, 'user', 'codex', 'history');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const emitted = [];
  const runner = new Runner(store, registry, (type, data) => emitted.push({ type, data }), {
    codex: async ({ emit }) => {
      emit({ type: 'session', id: 'native', model: 'model' });
      emit({ type: 'usage', usage: { total: codex(200, 100) } });
      emit({ type: 'context', context: { status: 'compacting' } });
      await gate;
      emit({ type: 'replace', text: 'reply' });
    }
  });
  let reads = 0;
  const cacheRows = store.promptCacheRows.bind(store);
  store.promptCacheRows = id => { reads++; return cacheRows(id); };
  const started = await runner.start(chat.id, 'now');
  try {
    assert.equal(runner.live(chat.id).message, started.assistant);
    assert.equal(runner.context(chat.id).promptCache.latest.percent, 10);
    assert.equal(runner.context(chat.id).promptCache.dropNote.code, 'compacted');
    const before = reads;
    assert.equal(runner.context(chat.id).promptCache.latest.percent, 10);
    runner.live(chat.id);
    assert.equal(reads, before, 'unchanged stream does not reread assistant usage rows');
  } finally {
    release();
    await started.done;
  }
  const { messages } = await runner.messagePage(chat.id);
  assert.ok(!messages.some(message => message.id === history.id));
  assert.equal(messages.at(-1).promptCache.totalInputTokens, 100);
  assert.equal(runner.snapshot(chat.id, messages).messages.at(-1).promptCache.percent, 10);
  assert.equal(runner.live(chat.id, [history.id]).followed[0].promptCache.percent, 90);
  const settled = emitted.filter(event => event.type === 'message' && event.data.message?.status === 'complete').at(-1).data;
  assert.equal(settled.message.promptCache.percent, 10);
  assert.equal(settled.context.promptCache.cumulative.percent, 50);
  assert.equal(started.assistant.promptCache, undefined);
  const saved = store.messageById(chat.id, started.assistant.id);
  assert.equal(saved.details.compacted, true);
  assert.equal(saved.details.context.promptCache, undefined);
  assert.equal(saved.promptCache, undefined);
});

test('isolated HTTP chat and workflow carry live, historical and desk cache data', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-prompt-cache-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, registry, implementations: {
    claude: async ({ emit }) => {
      emit({ type: 'usage', usage: claude(10, 80, 10) });
      emit({ type: 'replace', text: 'Desk answer' });
    }
  } });
  t.after(async () => { await hub.close(); await rm(dataDir, { recursive: true, force: true }); });
  const port = await hub.listen(), base = 'http://127.0.0.1:' + port;
  assert.notEqual(port, 3210);
  const request = async (path, data) => {
    const res = await fetch(base + path, { method: data ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token, Origin: base },
      body: data ? JSON.stringify(data) : undefined });
    assert.equal(res.ok, true, path);
    return res;
  };
  const person = hub.workflows.createCompanion({ name: 'Probe', provider: 'claude', model: 'fixture-model', role: 'Check output' });
  const project = hub.store.workbench.create({name:'Cache test',workspaces:[dataDir]});
  const chat = hub.store.newChat({options:{claude:{model:'fixture-model'}},project_id:project.id,project_bound:1,world_visible:0,provider:'claude',workspace:dataDir});
  const start = await hub.runner.start(chat.id, 'Test cache');
  await start.done;
  assert.equal((await (await request('/api/chats/' + chat.id + '/context')).json()).promptCache.latest.percent, 80);
  const sent = await (await request('/api/chats/' + chat.id + '/dispatch', { text: '@Probe check output' })).json();
  for (let attempt = 0; hub.workflows.runs.size && attempt < 200; attempt++)
    await new Promise(resolve => setTimeout(resolve, 15));
  const card = hub.store.messageById(chat.id, sent.message.id);
  const step = card.details.workflowRun.steps[0];
  assert.equal(step.status, 'done');
  assert.deepEqual(counts(step.promptCache), [100, 10, 80, 10, 80, true]);
  const page = await (await request('/api/chats/' + chat.id + '/messages?max=10')).json();
  assert.equal(page.messages.find(message => message.id === start.assistant.id).promptCache.percent, 80);
  assert.equal(page.messages.find(message => message.id === card.id).promptCache, undefined);
  const html = await (await request('/')).text();
  assert.match(html, /prompt-cache\.js\?v=[a-f0-9]{16}"/);
  assert.match(html, /src="\/context\.js\?v=[a-f0-9]{16}"/);
});

const uiSource = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');

test('reply and step footers show a focusable cache statistic beside Copy, and omit missing data', () => {
  const el = (tag, props = {}, children = []) => ({
    tag, ...props, children: Array.from(children).filter(Boolean),
    classList: { add() {} }, querySelector() { return null; },
    append(...values) { this.children.push(...values); },
    get childElementCount() { return this.children.length; }
  });
  const sandbox = createContext({
    $: () => null, el, state: { chat: null }, localStorage: { getItem: () => null, setItem() {} },
    StarportHistoryNavigation: { bind() {} },
    StarportUI: {
      el, avatar: () => el('span'), previewAvatars: () => el('span'), icon: () => el('span'), replyHeader: () => el('div')
    },
    StarportActivity: { render: () => el('div') },
    StarportCodeCopy: { messageButton: () => el('button', { class: 'message-copy' }) },
    StarportWorkflows: {
      MAIN: { id: 'main' }, RUN_LABEL: {}, companion: () => null, companions: () => [], when: () => '',
      tr: value => value, notice: value => value, renderMarkdown: () => el('div'), oneLine: value => value || '',
      splitDuty: output => ({ body: output, duty: '' })
    }
  });
  for (const file of ['i18n.js', 'prompt-cache.js', 'mention-turns.js', 'app-messages.js', 'workflow-cards.js'])
    runInContext(uiSource(file), sandbox, { filename: file });
  sandbox.i18n = sandbox.StarportI18n;
  sandbox.t = sandbox.i18n.t;
  const { formatPercent } = sandbox.StarportPromptCache;
  assert.deepEqual([0, 0.01, 0.4, 47.5, 99.6, 99.99, 100].map(value => formatPercent(value)),
    ['0%', '0.1%', '0.4%', '48%', '99.6%', '99.9%', '100%']);
  const promptCache = normalizePromptCache('claude', claude(1, 83, 16));
  const msg = { id: 'reply', role: 'assistant', provider: 'claude', status: 'complete', created: new Date().toISOString(), details: {} };
  const renderReply = extra => sandbox.messageRow({ ...msg, ...extra }, { name: 'Tester' });
  const classes = actions => actions.children.map(node => node.class);
  const actions = row => row.children.find(node => node.class === 'message-actions');
  assert.deepEqual(classes(actions(renderReply({ promptCache }))), ['message-copy', 'message-branch', 'message-cache-stat']);
  const stat = actions(renderReply({ promptCache })).children[2];
  assert.equal(stat.text, 'Cache 83%');
  assert.equal(stat.tabindex, '0');
  assert.match(stat.title, /Cache hit rate: 83\.0%\nCache reads: 83 tokens\nCache writes: 16 tokens\nUncached input: 1 token\nTotal input: 100 tokens/);
  assert.match(stat['aria-label'], /Total input: 100 tokens/);
  const fractional = actions(renderReply({ promptCache: normalizePromptCache('claude', claude(51, 949)) })).children[2];
  assert.equal(fractional.text, 'Cache 95%');
  assert.match(fractional.title, /Cache hit rate: 94\.9%/);
  assert.deepEqual(classes(actions(renderReply({ promptCache, status: 'running' }))), ['message-copy']);
  assert.deepEqual(classes(actions(renderReply({ promptCache, status: 'pending' }))), ['message-copy']);
  assert.deepEqual(classes(actions(renderReply({ provider: 'codex', details: { usage: { total: codex(200, 180) } } }))),
    ['message-copy', 'message-branch']);
  assert.deepEqual(classes(actions(renderReply({ details: { usage: claude(1, 83, 16) } }))),
    ['message-copy', 'message-branch', 'message-cache-stat']);
  const step = { key: 's', companionId: 'p', companionName: 'Probe', status: 'done', output: 'Answer' };
  const renderCard = extra => sandbox.StarportWorkflows.renderCard({ details: { workflowRun: {
    id: 'card', kind: 'adhoc', status: 'done', steps: [{ ...step, ...extra }]
  } } });
  const findStep = node => node.class?.startsWith('wf-step ') ? node : node.children?.map(findStep).find(Boolean);
  assert.equal(actions(renderReply({ promptCache, details: { workflowRun: { id: 'empty', status: 'done', steps: [] } } })), undefined);
  assert.deepEqual(classes(actions(findStep(renderCard({ promptCache })))), ['message-copy', 'message-cache-stat']);
  assert.deepEqual(classes(actions(findStep(renderCard({ promptCache, status: 'running' })))), ['message-copy']);
  assert.deepEqual(classes(actions(findStep(renderCard({})))), ['message-copy']);
  const noWrite = normalizePromptCache('deepseek', { inputTokens: 40, cacheReadTokens: 60 });
  assert.doesNotMatch(actions(findStep(renderCard({ promptCache: noWrite }))).children[1].title, /Cache writes/);
});
