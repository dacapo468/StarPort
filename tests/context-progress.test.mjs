import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createHub } from '../src/server.mjs';

const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {}, list: async () => [] };
async function until(condition) {
  for (let i = 0; i < 250; i++) { if (condition()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('fixture did not reach expected phase');
}

// A fresh session over the budget used to compact first, inside the turn. Now the pack is code:
// the tool is started at once and the run is "answering" from its first moment to its last.
for (const outcome of ['complete', 'error', 'interrupted']) test(`a fresh session over the budget answers at once and settles on ${outcome}`, { timeout: 15000 }, async t => {
  let releaseAnswer, answering = false, summariser = 0;
  const deepseek = async ({ prompt, emit, setControl, signal }) => {
    if (prompt.includes('你是星港的对话整理员')) { summariser++; throw new Error('no summariser may run inside a turn'); }
    answering = true;
    await new Promise(resolve => { releaseAnswer = resolve; setControl({ stop: resolve }); });
    // As a real adapter does: a stop ends the turn as interrupted.
    if (signal.aborted) throw Object.assign(new Error('已停止'), { canceled: true });
    if (outcome === 'error') throw new Error('synthetic failure');
    emit({ type: 'replace', text: '完成' });
  };
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'hub-progress-')), registry, implementations: { deepseek } });
  await hub.listen(); t.after(() => hub.close());
  const workspace = mkdtempSync(join(tmpdir(), 'hub-progress-ws-'));
  hub.store.setSetting('context.settings', { budgets: { deepseek: 8 }, summarizers: [{ provider: 'deepseek', model: '' }] });
  const chat = hub.store.newChat({ provider: 'deepseek', workspace, title: '进度测试', options: { deepseek: { model: 'fixture-model', provider: 'deepseek-account' } } });
  for (let i = 0; i < 3; i++) {
    hub.store.message(chat.id, 'user', 'deepseek', `问题${i} ` + '旧'.repeat(4000));
    hub.store.message(chat.id, 'assistant', 'deepseek', '答'.repeat(4000), 'complete');
  }
  const turn = await hub.runner.start(chat.id, '请继续最新任务');
  await until(() => answering);
  assert.equal(summariser, 0);
  const base = 'http://127.0.0.1:' + hub.server.address().port;
  const snapshot = await fetch(base + '/api/chats/' + chat.id, { headers: { 'X-Hub-Token': hub.token } }).then(r => r.json());
  assert.equal(snapshot.run.phase, 'answering');
  assert.equal(snapshot.messages.at(-1).details.contextCompaction, undefined);
  assert.equal(hub.runner.live(chat.id).run.phase, 'answering');
  if (outcome === 'interrupted') await hub.runner.stop(chat.id);
  else releaseAnswer();
  await turn.done;
  const final = hub.store.messageById(chat.id, turn.assistant.id);
  assert.equal(final.status, outcome);
  assert.equal(final.details.contextCompaction, undefined);
  assert.ok(final.details.contextPack?.omitted > 0);
  assert.equal(hub.runner.state(chat.id), null);
  assert.equal(final.details.notices.some(n => /压缩/.test(n)), false, 'no notice speaks of compaction');
  assert.ok(!hub.store.list().chats.some(c => c.title.startsWith('[工位]')), 'no summariser desk was created');
});

// Exercise the actual renderer at all detail levels, without a browser or native model call.
function ui() {
  const ctx = vm.createContext({ localStorage: { getItem() {}, setItem() {} }, document: { querySelector: () => null }, renderMessages() {} });
  vm.runInContext(readFileSync(new URL('../public/activity-model.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(readFileSync(new URL('../public/activity.js', import.meta.url), 'utf8'), ctx);
  function el(tag, attrs = {}, children = []) {
    const node = { tag, attrs, children: [], dataset: {}, isConnected: true, append(...items) { this.children.push(...items.filter(x => x != null)); } };
    node.append(...children); return node;
  }
  const nodes = root => root && typeof root === 'object' ? [root, ...root.children.flatMap(nodes)] : [];
  return { ctx, el, nodes };
}
test('a running reply is shown as thinking: Starport has no compaction step inside a turn any more', () => {
  const { ctx, el, nodes } = ui();
  for (const level of ['hidden', 'overview', 'full']) {
    ctx.StarportActivityModel.setLevel(level);
    // Including a reply saved by an older build while it was compacting.
    const message = { id: 'm', provider: 'deepseek', status: 'running', created: new Date().toISOString(), details: { contextCompaction: { status: 'running', part: 1, parts: 2 } } };
    const rendered = ctx.StarportActivity.render(message, { el, t: s => s, markdown: s => el('p', { text: s }), chatId: 'c' });
    const all = nodes(rendered);
    assert.equal(all.some(n => n.attrs.class === 'context-compaction-status'), false, level);
    assert.equal(all.some(n => n.attrs.text === '正在压缩上下文…'), false, level);
    assert.equal(all.some(n => n.attrs.text === '正在整理较早的对话，保留最近消息；完成后继续回答。'), false, level);
    const flow = all.find(n => n.tag === 'details' && n.attrs.class === 'native-workflow');
    assert.ok(flow, level);
    assert.equal(flow.open, level !== 'hidden');
    assert.ok(all.some(n => n.attrs.text === '正在思考'), level);
    if (level === 'hidden') {
      assert.equal(all.some(n => n.attrs.class === 'workflow-body'), false);
      flow.open = true;
      flow.ontoggle();
      const buttons = nodes(flow).filter(n => n.attrs['aria-pressed'] !== undefined);
      assert.deepEqual(buttons.map(n => [n.attrs.text, n.attrs['aria-pressed']]), [['概览','true'],['完整','false']]);
      assert.equal(ctx.StarportActivityModel.level,'hidden','opening a summary alone keeps the saved preference');
      const done = ctx.StarportActivity.render({...message,status:'complete',details:{activity:[{id:'tool',kind:'tool',status:'complete'}]}},
        {el,t:s=>s,markdown:s=>el('p',{text:s}),chatId:'c'});
      assert.equal(nodes(done).find(n=>n.attrs.class==='native-workflow').open,false);
      buttons[1].onclick();
      assert.equal(ctx.StarportActivityModel.level,'full');
    }
  }
});
test('composer status never names a Starport compaction step', () => {
  const source = readFileSync(new URL('../public/app-messages.js', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('function runStatusLine('), source.indexOf('\nfunction renderComposerAction'));
  const ctx = vm.createContext({ state: { messages: [] }, t: s => s, formatDuration: () => '1s', Date });
  vm.runInContext(fn, ctx);
  const label = ctx.runStatusLine({ phase: 'answering', started: new Date().toISOString(), approvals: [] });
  assert.match(label, /正在处理/);
  // A stale phase from an older build is shown as ordinary processing, not as compaction.
  assert.doesNotMatch(ctx.runStatusLine({ phase: 'compacting', started: new Date().toISOString(), approvals: [] }), /压缩/);
});
