import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Store } from '../src/storage.mjs';
import { Workflows } from '../src/workflows.mjs';
import { handleWorkflowRoutes } from '../src/workflows/routes.mjs';

const source = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');

const messageRowsOf = root => root.children.filter(node => node.attrs['data-message-id']);

function messageSelectors(root) {
  const elements = {
    '#messages': root,
    '#conversation': { scrollHeight: 0, scrollTop: 0, clientHeight: 0, scrollTo() {}, addEventListener() {} }
  };
  return selector => elements[selector] ?? null;
}

// A small DOM: enough for el(), activity.js, the run cards and the conversation's row reconcile.
function dom() {
  const camel = key => key.replace(/-(\w)/g, (m, c) => c.toUpperCase());
  class Node {
    constructor(tag) {
      Object.assign(this, { tag, children: [], attrs: {}, dataset: {}, className: '', parent: null, textContent: '' });
    }
    get firstChild() { return this.children[0] || null; }
    get parentElement() { return this.parent; }
    get nextSibling() { const list = this.parent?.children || []; return list[list.indexOf(this) + 1] || null; }
    get childNodes() { return this.children; }
    get isConnected() { return true; }
    detach() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    append(...nodes) { for (const node of nodes) if (node != null && node !== false && node !== '') this.insertBefore(typeof node === 'string' ? text(node) : node, null); }
    insertBefore(node, ref) {
      if (node.tag === '#fragment') {
        for (const child of [...node.children]) this.insertBefore(child, ref);
        return;
      }
      node.detach?.();
      const i = ref ? this.children.indexOf(ref) : -1;
      this.children.splice(i < 0 ? this.children.length : i, 0, node);
      node.parent = this;
    }
    remove() { this.detach(); }
    replaceChildren(...nodes) { for (const node of [...this.children]) node.detach?.(); this.append(...nodes); }
    replaceWith(node) { const parent = this.parent; if (!parent) return; parent.insertBefore(node, this); this.detach(); }
    setAttribute(key, value) { this.attrs[key] = String(value); if (key.startsWith('data-')) this.dataset[camel(key.slice(5))] = String(value); }
    getAttribute(key) { return this.attrs[key]; }
    addEventListener() {}
    closest() { return null; }
    matches(selector) { return selector === 'details:not([open])' && this.tag === 'details' && !this.open; }
    contains(node) { return all(this).includes(node); }
    getClientRects() { return [1]; }
    focus() {}
    get classList() { return { add: (...names) => { this.className += ' ' + names.join(' '); }, contains: name => this.className.split(/\s+/).includes(name), toggle() {}, remove() {} }; }
    querySelectorAll(selector) {
      const desk = /^\[data-desk-key="(.+)"\]$/.exec(selector);
      const classes = /^\.[\w-]+(?:, \.[\w-]+)*$/.test(selector) ? selector.split(', ').map(part => part.slice(1)) : null;
      return all(this).slice(1).filter(node => desk ? node.attrs?.['data-desk-key'] === desk[1]
        : classes ? classes.some(name => node.classList?.contains(name))
        : selector === 'details[data-disclosure-key]' ? node.tag === 'details' && node.attrs?.['data-disclosure-key']
        : selector === '[data-activity-focus]' ? node.dataset?.activityFocus : false);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const text = value => ({ tag: '#text', textContent: value, detach() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } });
  const all = node => [node, ...(node.children || []).flatMap(all)];
  const body = new Node('body');
  const document = { body, activeElement: null, createElement: tag => new Node(tag), createDocumentFragment: () => new Node('#fragment'), createTextNode: text, addEventListener() {},
    querySelectorAll: selector => body.querySelectorAll(selector), querySelector: selector => body.querySelector(selector) };
  return { document, body, all, words: root => all(root).map(node => node.textContent || '').join('\n') };
}

test('a desk turn is read with the prompt that opened it, and the live turn wins while it runs', () => {
  const store = new Store(':memory:');
  const desk = store.newChat({ provider: 'codex', workspace: process.cwd() });
  store.message(desk.id, 'user', 'codex', 'first prompt');
  const first = store.message(desk.id, 'assistant', 'codex', 'first answer');
  store.message(desk.id, 'user', 'codex', 'second prompt');
  const second = store.message(desk.id, 'assistant', 'codex', 'second answer', 'running');
  const workflows = { store, runner: { active: new Map() } };
  const turn = (id, w = workflows) => Workflows.prototype.deskTurn.call(w, desk.id, id);
  assert.equal(turn(first.id).prompt, 'first prompt');
  assert.equal(turn(first.id).message.content, 'first answer');
  assert.equal(turn(second.id).prompt, 'second prompt');
  const live = { ...second, content: 'streaming…' };
  assert.equal(turn(second.id, { store, runner: { active: new Map([[desk.id, { message: live }]]) } }).message.content, 'streaming…');
  assert.throws(() => turn('missing'), error => error.status === 404);
  assert.throws(() => turn(store.messages(desk.id)[0].id), error => error.status === 404);
  const traced = store.message(desk.id, 'assistant', 'codex', '', 'complete', {
    subagents: [{ id: 'worker', status: 'complete' }],
    activity: [{ id: 'tool', scope: 'worker', kind: 'tool', output: 'Full desk output' }]
  });
  const outline = Workflows.prototype.deskTurn.call(workflows, desk.id, traced.id, { outline: true });
  assert.equal(outline.prompt, undefined);
  assert.equal(outline.message.deferredTrace, true);
  assert.equal(outline.message.details.subagents[0].id, 'worker');
  assert.equal(outline.message.details.activity[0].scope, 'worker');
  assert.equal(outline.message.details.activity[0].output, undefined);
  assert.equal(turn(traced.id).message.details.activity[0].output, 'Full desk output');
  store.close();
});

test('the desk-turn route passes both ids through', async () => {
  const calls = [];
  const result = await handleWorkflowRoutes({ deskTurn: (desk, id) => (calls.push([desk, id]), { prompt: 'p' }) }, 'GET', '/api/desks/d-1/turns/m-2', async () => ({}));
  assert.deepEqual(calls, [['d-1', 'm-2']]);
  assert.equal(result.data.prompt, 'p');
  const outline = await handleWorkflowRoutes({ deskTurn: (...args) => ({ args }) }, 'GET', '/api/desks/d-1/turns/m-2/outline', async () => ({}));
  assert.deepEqual(outline.data.args, ['d-1', 'm-2', { outline: true }]);
  assert.equal(await handleWorkflowRoutes({}, 'POST', '/api/desks/d-1/turns/m-2', async () => ({})), null);
});

test('the live stream hands other chats\' turns to run cards and says which chat a refresh is about', () => {
  const context = vm.createContext({});
  const desk = [];
  context.StarportWorkflows = { deskMessage: (chatId, message) => desk.push([chatId, message.id]) };
  vm.runInContext(source('live.js'), context);
  const listeners = new Map();
  const events = { addEventListener: (type, fn) => listeners.set(type, fn), close() {} };
  const state = { chat: { id: 'chat' }, messages: [], run: null, active: [] };
  const refreshes = [];
  context.StarportLive.create({ state, api: async () => ({}), viewRevision: () => 0, events, onRefresh: data => refreshes.push(data), document: null, window: null, setInterval: () => 1, clearInterval() {} });
  const turn = { id: 'turn', role: 'assistant', status: 'running', created: '2026-10-27T00:00:00Z', content: '', details: {} };
  listeners.get('message')({ data: JSON.stringify({ chatId: 'desk', message: turn }) });
  listeners.get('message')({ data: JSON.stringify({ chatId: 'chat', message: { ...turn, id: 'own' } }) });
  assert.deepEqual(desk, [['desk', 'turn']]);
  assert.deepEqual(state.messages.map(m => m.id), ['own']);
  listeners.get('refresh')({ data: JSON.stringify({ chatId: 'desk' }) });
  listeners.get('refresh')({ data: '' });
  assert.equal(JSON.stringify(refreshes), JSON.stringify([{ chatId: 'desk' }, {}]));
});

function cards(api = async () => ({}), workflowState = () => ({})) {
  const { document, body, all, words } = dom();
  const calls = [];
  const context = vm.createContext({ document, window: { addEventListener() {} }, state: { providers: [], chat: { id: 'chat' }, messages: [] },
    Date, URLSearchParams, setTimeout, clearTimeout, CSS: { escape: value => value }, localStorage: { getItem: () => 'zh', setItem() {} },
    formatDuration: seconds => Math.round(seconds) + 's',
    toast() {}, renderMessages() {}, api: async (path, ...rest) => { calls.push(path); return path === '/workflows/state?surface=workbench' ? { companions: [], rooms: {}, workflows: [], mounts: [], settings: {}, defaults: {}, ...workflowState() } : api(path, ...rest); } });
  context.globalThis = context;
  for (const file of ['i18n.js', 'ui-kit.js', 'live.js', 'activity-model.js', 'activity.js'])
    vm.runInContext(source(file), context);
  context.StarportI18n.setLanguage('zh');
  // The conversation's helper sets attributes; unlike ui-kit.el it does not bind event functions.
  // Use that actual helper so an inline process is exercised as it is on the conversation page.
  const appSource = source('app.js'), helperStart = appSource.indexOf('const el = (tag,');
  vm.runInContext(appSource.slice(helperStart, appSource.indexOf('\n};', helperStart) + 3), context);
  context.t = (...args) => context.StarportI18n.t(...args);
  context.markdown = text => context.StarportUI.el('div', { text });
  for (const file of ['mention-syntax.js', 'mention-turns.js', 'workflows.js', 'workflow-cards.js', 'workflow-process.js']) vm.runInContext(source(file), context);
  const W = context.StarportWorkflows;
  const draw = run => { const card = W.renderCard({ id: 'm', details: { workflowRun: run } }); body.replaceChildren(card); return card; };
  return { W, draw, all, words, calls, body, i18n: context.StarportI18n };
}
const step = (status, extra = {}) => ({ key: 's', companionId: 'c1', companionName: 'Opus', provider: 'claude', model: 'opus', status,
  started: '2026-10-27T10:00:00Z', ended: status === 'running' ? undefined : '2026-10-27T10:05:00Z', deskChatId: 'desk', deskMessageId: 'turn', output: status === 'done' ? '我负责：查文献\n结论在这里' : '', notes: [], ...extra });
const run = s => ({ id: 'r', title: 'test', trigger: 'dispatch', started: '2026-10-27T10:00:00Z', status: s.status === 'running' ? 'running' : 'done', steps: [s] });
const liveTurn = (status, extra = {}) => ({ id: 'turn', role: 'assistant', provider: 'claude', status, created: '2026-10-27T10:00:00Z', content: 'partial answer',
  details: { activity: [{ id: 't1', kind: 'tool', name: 'Read', status: 'complete', input: 'a.md' }, { id: 't2', kind: 'tool', name: 'Bash', status: status === 'running' ? 'running' : 'complete', input: 'ls' }], ...extra } });

test('ordinary calls keep levels 1, 2 and 100 visible and retain an open fold on live redraw', () => {
  const f = cards();
  const makeCall = depth => {
    const id = 'call-' + depth;
    const s = step('running', { companionName: 'Call ' + depth, deskChatId: null, deskMessageId: null });
    return { id, chat_id: 'chat', details: { workflowRun: { ...run(s), id,
      parentCallId: depth > 1 ? 'call-' + (depth - 1) : null } } };
  };
  const calls = Array.from({ length: 100 }, (_, index) => makeCall(index + 1));
  const draw = (status = 'running') => f.W.directCallList({ id: 'main', chat_id: 'chat', status, companionCalls: calls }, {});
  const visibleDepths = tree => f.all(tree).filter(node => node.dataset?.callDepth && !node.parentElement.hidden)
    .map(node => Number(node.dataset.callDepth));
  let tree = draw();
  let fold = tree.querySelector('.wf-call-fold');
  assert.equal(tree.open, true);
  assert.equal(fold.dataset.callFoldCount, '97');
  assert.match(f.words(fold.firstChild), /中间 97 层/);
  assert.deepEqual(visibleDepths(tree), [1, 2, 100]);
  assert.match(f.words(fold.nextSibling), /第 100 层\s+工作中/);

  fold.querySelector('.wf-call-fold-toggle').onclick();
  assert.deepEqual(visibleDepths(tree), Array.from({ length: 100 }, (_, index) => index + 1));
  const middle = fold.querySelector('.wf-call-fold-body');
  const callRows = middle.children.filter(node => node.dataset?.callDepth);
  assert.equal(callRows.length, 97, 'expanded calls are siblings at the same indentation');
  assert.match(f.words(callRows[0]), /第 3 层/);
  assert.match(f.words(callRows.at(-1)), /第 99 层/);

  calls.push(makeCall(101));
  tree = draw();
  fold = tree.querySelector('.wf-call-fold');
  assert.equal(fold.dataset.callFoldCount, '98');
  assert.equal(fold.querySelector('.wf-call-fold-toggle').getAttribute('aria-expanded'), 'true');
  fold.querySelector('.wf-call-fold-toggle').onclick();
  assert.deepEqual(visibleDepths(tree), [1, 2, 101]);
  assert.equal(draw('complete').open, false);
});

test('collaboration folds each branch independently and opens the failing call from its error button', () => {
  const f = cards();
  f.i18n.setLanguage('en');
  const call = (id, parentCallId, status, error) => step(status, {
    key: id, callId: id, parentCallId, error, deskChatId: null, deskMessageId: null
  });
  const steps = [
    call('root', null, 'running'), call('fork', 'root', 'running'),
    call('a3', 'fork', 'running'), call('a4', 'a3', 'failed', 'Task failed'),
    call('a5', 'a4', 'running'), call('b3', 'fork', 'done'), call('b4', 'b3', 'stopped')
  ];
  const snapshot = { ...run(steps[0]), kind: 'collab', steps };
  const card = f.draw(snapshot);
  const [left, right] = card.querySelectorAll('.wf-call-fold');
  assert.equal(left.dataset.callFoldCount, '2');
  assert.equal(right.dataset.callFoldCount, '1');
  assert.match(f.words(left.nextSibling), /Level 5[\s\S]*Working/);
  assert.match(f.words(right.nextSibling), /Level 4[\s\S]*Stopped/);
  assert.match(f.words(right.firstChild), /1 intermediate level/);

  const errorButton = left.querySelector('.wf-call-fold-error');
  assert.equal(errorButton.textContent, 'View error at level 4');
  const failedRow = left.querySelector('.wf-call-fold-body').children[1];
  const detailToggle = failedRow.querySelector('.wf-call-toggle');
  detailToggle.click = detailToggle.onclick;
  let focused = false;
  let scrolled = false;
  detailToggle.focus = () => { focused = true; };
  failedRow.querySelector('.wf-step-error').scrollIntoView = () => { scrolled = true; };
  errorButton.onclick();
  assert.equal(left.querySelector('.wf-call-fold-body').hidden, false);
  assert.equal(detailToggle.getAttribute('aria-expanded'), 'true');
  assert.match(f.words(failedRow), /Task failed/);
  assert.ok(focused && scrolled);
  assert.equal(right.querySelector('.wf-call-fold-body').hidden, true);

  const redrawn = f.draw(snapshot);
  assert.equal(redrawn.querySelector('.wf-call-fold-toggle').getAttribute('aria-expanded'), 'true');
  const history = f.draw({ ...snapshot, status: 'done' });
  history.querySelector('.wf-card-head').onclick();
  assert.equal(history.querySelector('.wf-direct-calls').open, false);
  assert.match(f.words(history.querySelector('.wf-call-tree-head')), /Calls: 7/);
});

test('English collaboration cards localize planning, waiting, retry, completion and failure', () => {
  const f = cards();
  f.i18n.setLanguage('en');
  const active = step('running', { deskChatId: null, deskMessageId: null });
  const options = { kind: 'collab', trigger: 'collab', title: 'Review' };
  const scenarios = [
    [{ ...run(active), status: 'planning', steps: [] }, /Planning the execution order/],
    [run(active), /Opus working/],
    [run({ ...active, queued: true }), /Queued: Opus will start once current work finishes/],
    [run({ ...active, attempt: 1 }), /Retry 2/],
    [run(step('done', { output: 'Review complete.' })), /Review complete/],
    [{ ...run(step('failed', { output: '' })), status: 'failed',
      failureReason: '指挥席未通过星港调用工具取得任何伙伴的完成结果，协作未完成。' }, /didn’t collect a final result from any companion/]
  ];
  for (const [snapshot, expected] of scenarios) {
    const card = f.draw({ ...snapshot, ...options });
    assert.match(f.words(card), expected);
    const labels = f.all(card).flatMap(node => [node.textContent, node.attrs?.title, node.attrs?.['aria-label']]);
    assert.doesNotMatch(labels.join('\n'), /\p{Script=Han}/u);
  }

  f.i18n.setLanguage('zh');
  const retry = f.draw({ ...run({ ...active, attempt: 1 }), ...options });
  assert.match(f.words(retry), /第 2 次/);
});

test('a companion step shows its process inline, closed, the way the main model does', () => {
  const f = cards();
  const card = f.draw(run(step('running')));
  const block = f.all(card).find(node => node.className === 'wf-step-process');
  assert.ok(block, 'inline process block');
  const details = f.all(block).find(node => node.tag === 'details' && node.className === 'native-workflow');
  assert.equal(details.open, false);
  assert.match(f.words(block), /正在思考/);
  assert.equal(f.all(card).some(node => node.textContent === '过程'), false, 'no separate desk button');
  // No desk yet (waiting for its turn): no block.
  assert.equal(f.all(f.draw(run(step('running', { deskChatId: null })))).some(node => node.className === 'wf-step-process'), false);
});

test('a companion card shows only current status notices even with old notes saved', () => {
  const f = cards();
  const idle = '连续 5 分钟未收到新活动，任务仍在运行；满 30 分钟仍无活动将停止，并以失败交回。';
  const resumed = '已收到新的活动，伙伴继续工作。';
  const error = '连续 30 分钟没有任何活动，已停止；进度和执行记录已保留。';
  const s = step('running', { runtime: { stalled: true }, notes: [idle, resumed, idle, '需要审批的操作已自动拒绝：示例'] });
  const draw = () => f.words(f.draw(run(s)));
  assert.equal(draw().split(idle).length - 1, 1);
  assert.match(draw(), /Opus · 未收到新活动/);
  assert.doesNotMatch(draw(), /Opus 工作中/);
  s.runtime.stalled = false;
  s.notes.push(resumed);
  assert.match(draw(), /Opus 工作中/);
  assert.doesNotMatch(draw(), /未收到新活动|伙伴继续工作/);
  assert.match(draw(), /需要审批的操作已自动拒绝/);
  s.runtime.stalled = true;
  s.notes.push(idle);
  assert.equal(draw().split(idle).length - 1, 1);
  s.status = 'failed';
  s.error = error;
  assert.match(draw(), /连续 30 分钟没有任何活动，已停止/);
  assert.doesNotMatch(draw(), /未收到新活动|伙伴继续工作/);
});

test('the buttons below a companion process and card collapse their own section across redraws', async () => {
  const f = cards(async () => ({ prompt: 'p', message: liveTurn('running') }));
  const running = run(step('running'));
  const details = () => f.all(f.body).find(node => node.className === 'native-workflow');
  f.draw(running);
  details().open = true;
  details().ontoggle();
  await new Promise(resolve => setImmediate(resolve));
  const body = f.all(details()).find(node => node.className === 'workflow-body');
  const collapse = body.children.at(-1);
  assert.equal(collapse.textContent, '收起');
  assert.equal(typeof collapse.onclick, 'function', 'the conversation helper receives a bound event handler');
  collapse.onclick();
  assert.equal(details().open, false);
  f.W.deskMessage('desk', liveTurn('running', { activity: [{ id: 'new-tool', kind: 'tool', name: 'Read', status: 'running', input: 'example.md' }] }));
  await new Promise(resolve => setTimeout(resolve, 280));
  assert.equal(details().open, false, 'new companion activity respects the collapsed process');
  const card = f.draw(running);
  assert.equal(details().open, false, 'remains closed when the live card redraws');
  const cardBody = f.all(card).find(node => node.className === 'wf-card-body');
  const head = f.all(card).find(node => node.className === 'wf-card-head');
  cardBody.children.at(-1).onclick();
  assert.equal(cardBody.hidden, true);
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  const redrawn = f.draw(running);
  assert.equal(f.all(redrawn).find(node => node.className === 'wf-card-body').hidden, true, 'the collapsed card stays closed across redraws');
  head.onclick();
  assert.equal(cardBody.hidden, false);
  assert.equal(head.getAttribute('aria-expanded'), 'true');
});

test('live desk packets fill the block; the answer streams there only while the step runs', () => {
  const f = cards();
  f.draw(run(step('running')));
  f.W.deskMessage('desk', liveTurn('running'));
  f.W.deskMessage('other-desk', { ...liveTurn('running'), id: 'turn' });
  let card = f.draw(run(step('running')));
  assert.doesNotMatch(f.words(card), /个步骤/);
  assert.equal(f.all(card).find(node => node.className === 'workflow-count').hidden, true);
  assert.match(f.words(card), /partial answer/);
  f.W.deskMessage('desk', liveTurn('running', { subagents: [
    { id: 'child', name: 'Reviewer', status: 'running' },
    { id: 'grandchild', parentId: 'child', name: 'Researcher', status: 'running' }
  ] }));
  card = f.draw(run(step('running')));
  const tree = f.all(card).find(node => node.className === 'wf-call-tree wf-native-tree');
  assert.equal(tree.open, true);
  assert.match(f.words(tree), /原生子代理\s+2 个子任务/);
  f.W.deskMessage('desk', liveTurn('complete', { finalAnswer: 'partial answer' }));
  card = f.draw(run(step('done')));
  f.all(card).find(node => node.className === 'wf-card-head').onclick();
  const block = f.all(card).find(node => node.className === 'wf-step-process');
  assert.match(f.words(block), /查看任务过程/);
  assert.doesNotMatch(f.words(block), /partial answer/);
});

test('the thinking duration is present immediately when a companion process renders or redraws', async () => {
  const f = cards();
  const start = Date.now() - 360_000;
  const started = new Date(start).toISOString();
  const card = f.draw(run(step('running', { started })));
  const clock = root => f.all(root).find(node => node.className === 'workflow-duration');
  const initial = clock(card);
  assert.match(initial.textContent, /^\d+s$/);

  f.W.deskMessage('desk', { ...liveTurn('running'), created: started });
  await new Promise(resolve => setTimeout(resolve, 250));
  const redrawn = clock(card);
  assert.notEqual(redrawn, initial);
  assert.match(redrawn.textContent, /^\d+s$/);

  const endedAt = start + 300_000;
  const finished = step('done', { started, ended: new Date(endedAt).toISOString() });
  f.W.deskMessage('desk', { ...liveTurn('complete', { endedAt }), created: started });
  assert.equal(clock(f.draw(run(finished))).textContent, '300s');
});

test('a turn whose end the stream missed follows the step, and opening it reads the turn and its prompt', async () => {
  const f = cards(async path => path === '/desks/desk/turns/turn' ? { prompt: '完整提示原文', message: liveTurn('complete') } : {});
  f.draw(run(step('done')));
  f.W.deskMessage('desk', liveTurn('running'));
  const card = f.draw(run(step('done')));
  f.all(card).find(node => node.className === 'wf-card-head').onclick();
  const details = f.all(card).find(node => node.tag === 'details' && node.className === 'native-workflow');
  assert.match(f.words(details), /查看任务过程/);
  assert.doesNotMatch(f.words(details), /正在思考/);
  details.open = true;
  details.ontoggle();
  assert.ok(f.calls.includes('/desks/desk/turns/turn'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(f.words(f.body), /完整提示原文/);
  assert.match(f.words(f.body), /交给 Opus 的完整提示/);
  assert.match(f.words(f.body), /无人值守/);
});

test('a card is redrawn for its own companions and toggles, not for other work going on', async () => {
  let state = { companions: [{ id: 'c1', name: 'Opus', avatar: 'O' }, { id: 'c2', name: 'Sol', avatar: 'S' }], running: [] };
  const f = cards(undefined, () => state);
  await f.W.load();
  const msg = { id: 'm', details: { workflowRun: run(step('running')) } };
  const before = f.W.cardContext(msg);
  state = { ...state, running: [{ companions: ['c2'], steps: [{ companionId: 'c2', started: '2026-10-27T10:01:00Z' }] }],
    companions: [state.companions[0], { id: 'c2', name: 'Sol', avatar: 'Σ' }] };
  await f.W.load();
  assert.equal(f.W.cardContext(msg), before, 'another companion at work');
  state = { ...state, companions: [{ id: 'c1', name: 'Opus', avatar: 'Ω' }, state.companions[1]] };
  await f.W.load();
  assert.notEqual(f.W.cardContext(msg), before, 'its own companion avatar');
  // Opening a long output is this card's own toggle.
  const long = { id: 'm', details: { workflowRun: run(step('done', { output: '我负责：写\n' + 'x'.repeat(1200) })) } };
  const closed = f.W.cardContext(long);
  const card = f.draw(long.details.workflowRun);
  assert.equal(f.all(card).some(node => node.textContent === '展开全文'), true, 'ordinary run cards keep their body mounted');
  f.all(card).find(node => node.className === 'wf-card-head').onclick();
  f.all(card).find(node => node.textContent === '展开全文').onclick();
  assert.notEqual(f.W.cardContext(long), closed);
});

test('reply headers show companion portraits and names, preserving saved authors after a switch', () => {
  const { document, all } = dom();
  const root = document.createElement('div');
  const sent = { created: '2026-10-27T10:00:00Z', status: 'complete', content: 'text', details: {} };
  const state = { chat: { id: 'chat', project_id: 'room', provider: 'codex' }, chats: [], messages: [
    { ...sent, id: 'prompt', role: 'user', provider: 'codex' },
    { ...sent, id: 'old', role: 'assistant', provider: 'antigravity' },
    { ...sent, id: 'current', role: 'assistant', provider: 'codex' },
    { ...sent, id: 'saved', role: 'assistant', provider: 'codex',
      details: { replyAuthor: { id: 'original', name: '旧伙伴', avatar: 'O', avatarImage: 'old.png' } } }
  ] };
  const context = vm.createContext({ document, window: { addEventListener() {} }, state,
    $: messageSelectors(root),
    StarportLive: { orderedMessages: messages => messages },
    StarportActivity: { render: () => document.createElement('div'), remember() {}, restoreFocus() {} },
    provider: id => ({ name: id === 'codex' ? 'Codex' : 'Antigravity' }),
    mark: () => null, t: value => value, i18n: { language: 'zh', locale: 'zh-CN' }
  });
  vm.runInContext(source('ui-kit.js'), context);
  vm.runInContext(source('history-navigation.js'), context);
  context.el = context.StarportUI.el;
  vm.runInContext(source('mention-turns.js'), context);
  vm.runInContext(source('app-messages.js'), context);
  Object.assign(context, { renderRun() {}, markViewed() {} });
  const headers = () => all(root).filter(node => node.tag === 'strong').map(node => node.textContent);
  const avatar = row => all(row).find(node => node.tag === 'img')?.attrs.src;
  context.renderMessages();
  assert.deepEqual(headers(), ['Gemini', 'ChatGPT', '旧伙伴']);
  const oldReply = messageRowsOf(root)[1];
  const savedReply = messageRowsOf(root)[3];
  assert.equal(avatar(savedReply), '/api/world/companion-avatar?name=old.png');
  context.refreshReplyAuthorNames();
  assert.deepEqual(headers(), ['Gemini', 'ChatGPT', '旧伙伴']);
  const bound = { provider: 'codex', name: '已绑定的伙伴', avatarImage: 'bound.png' };
  context.StarportAgentsRoom = { scheduleRender() {}, replyCompanion: id => id === bound.provider ? bound : null };
  context.refreshReplyAuthorNames();
  assert.deepEqual(headers(), ['Gemini', '已绑定的伙伴', '旧伙伴']);
  assert.equal(avatar(messageRowsOf(root)[2]), '/api/world/companion-avatar?name=bound.png');
  bound.avatarImage = 'updated.png';
  context.refreshReplyAuthorNames();
  assert.equal(avatar(messageRowsOf(root)[2]), '/api/world/companion-avatar?name=updated.png');
  assert.equal(messageRowsOf(root)[1], oldReply);
  assert.equal(messageRowsOf(root)[3], savedReply);
});

test('the conversation redraws only rows whose message or surroundings changed', () => {
  const { document, all } = dom();
  const root = document.createElement('div');
  const rebuilt = [];
  const context = vm.createContext({ document, window: { addEventListener() {} },
    $: messageSelectors(root),
    state: { chat: { id: 'chat', title: 'T', options: {} }, chats: [], messages: [] },
    StarportLive: { orderedMessages: messages => messages },
    StarportActivity: { render: msg => { rebuilt.push(msg.id); return document.createElement('div'); }, remember() {}, restoreFocus() {} },
    provider: () => ({ name: 'Codex' }), mark: () => null, t: value => value, notice: value => value, i18n: { language: 'zh', locale: 'zh-CN' },
    renderRun() {}, markViewed() {} });
  context.globalThis = context;
  vm.runInContext(source('ui-kit.js'), context);
  vm.runInContext(source('history-navigation.js'), context);
  context.el = context.StarportUI.el;
  vm.runInContext(source('mention-turns.js'), context);
  vm.runInContext(source('app-messages.js'), context);
  // The composer and status line are not part of this test.
  Object.assign(context, { renderRun() {}, markViewed() {} });
  const msg = (id, content, status = 'complete') => ({ id, role: 'assistant', provider: 'codex', status, content, created: '2026-10-27T10:00:00Z', details: {} });
  context.state.messages = [msg('a', 'one'), msg('b', 'two', 'running')];
  context.renderMessages();
  const [a, b] = messageRowsOf(root);
  assert.deepEqual(rebuilt, ['a', 'b']);
  // The running reply changes; the finished one is kept as is, even when refetched as a new object.
  const inserted = [];
  const insert = root.insertBefore.bind(root);
  root.insertBefore = (node, ref) => (inserted.push(node.attrs['data-message-id']), insert(node, ref));
  context.state.messages = [msg('a', 'one'), msg('b', 'two and more', 'running'), msg('c', 'three')];
  context.renderMessages();
  assert.deepEqual(inserted, ['b', 'c']);
  assert.deepEqual(rebuilt, ['a', 'b', 'b', 'c']);
  assert.equal(messageRowsOf(root)[0], a);
  assert.notEqual(messageRowsOf(root)[1], b);
  assert.deepEqual(messageRowsOf(root).map(node => node.attrs['data-message-id']), ['a', 'b', 'c']);
  // A changed row near the top is replaced in place; the rows after it are not moved.
  const [, b2, c] = messageRowsOf(root);
  context.state.messages = [msg('a', 'one!'), ...context.state.messages.slice(1)];
  context.renderMessages();
  assert.deepEqual(inserted, ['b', 'c', 'a']);
  assert.deepEqual(messageRowsOf(root).slice(1), [b2, c]);
  assert.deepEqual(messageRowsOf(root).map(node => node.attrs['data-message-id']), ['a', 'b', 'c']);
  // Removing a message removes its row; a language change redraws everything.
  context.state.messages = [context.state.messages[0], context.state.messages[2]];
  context.renderMessages();
  assert.deepEqual(messageRowsOf(root).map(node => node.attrs['data-message-id']), ['a', 'c']);
  context.i18n.language = 'en';
  context.renderMessages();
  assert.deepEqual(rebuilt.slice(-2), ['a', 'c']);
  // Another chat starts from scratch.
  context.state.chat = { id: 'other', title: 'O', options: {} };
  context.state.messages = [msg('a', 'one')];
  context.renderMessages();
  assert.equal(rebuilt.at(-1), 'a');
  assert.equal(messageRowsOf(root).length, 1);
  assert.ok(all(root).length > 1);
});

test('a reply drawn without the Markdown scripts keeps its line breaks and is redrawn once they load', async () => {
  const { document } = dom();
  const root = document.createElement('div');
  const head = document.createElement('head');
  document.head = head;
  const fetched = [];
  // The first fetch of DOMPurify fails again, the way it does while npm is still writing it.
  let failures = 1;
  head.append = script => {
    fetched.push(script.src);
    setImmediate(() => {
      if (script.src === '/vendor/purify.min.js') {
        if (failures-- > 0) return script.onerror();
        context.DOMPurify = { sanitize: html => html };
      }
      script.onload();
    });
  };
  const drawn = [];
  const context = vm.createContext({ document, window: { addEventListener() {} }, setTimeout: fn => setImmediate(fn),
    $: messageSelectors(root),
    state: { chat: { id: 'chat', title: 'T', options: {} }, chats: [], messages: [] },
    StarportLive: { orderedMessages: messages => messages },
    StarportActivity: { render: (msg, { markdown }) => { const body = markdown(msg.content); drawn.push(body); return body; }, remember() {}, restoreFocus() {} },
    marked: {}, katex: {}, StarportMarkdown: { render: text => '<h3>' + text + '</h3>' },
    provider: () => ({ name: 'Claude' }), mark: () => null, t: value => value, notice: value => value, i18n: { language: 'zh', locale: 'zh-CN' },
    renderRun() {}, markViewed() {} });
  context.globalThis = context;
  vm.runInContext(source('ui-kit.js'), context);
  vm.runInContext(source('history-navigation.js'), context);
  context.el = context.StarportUI.el;
  vm.runInContext(source('mention-turns.js'), context);
  vm.runInContext(source('app-messages.js'), context);
  Object.assign(context, { renderRun() {}, markViewed() {} });
  context.state.messages = [{ id: 'r', role: 'assistant', provider: 'claude', status: 'complete', content: '### 标题\n\n1. **一**', created: '2026-11-04T03:29:45Z', details: {} }];
  context.renderMessages();
  const plain = drawn.at(-1);
  assert.equal(plain.textContent, '### 标题\n\n1. **一**');
  assert.ok(plain.classList.contains('plain-text'), 'the fallback keeps line breaks');
  // Only the missing script is fetched, again after a failed try; then the row is redrawn rendered.
  for (let i = 0; i < 10 && drawn.length < 2; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fetched, ['/vendor/purify.min.js', '/vendor/purify.min.js']);
  assert.equal(drawn.length, 2);
  assert.equal(drawn.at(-1).innerHTML, '<h3>### 标题\n\n1. **一**</h3>');
  assert.ok(!drawn.at(-1).classList.contains('plain-text'));
  assert.ok(messageRowsOf(root)[0].children.includes(drawn.at(-1)), 'the redrawn row replaces the plain one');
  // With everything loaded, redrawing fetches nothing more.
  context.renderMessages();
  assert.equal(fetched.length, 2);
});

test('opening a finished reply reads its process log once, and a failed read offers a retry', async () => {
  const { document } = dom();
  const root = document.createElement('div');
  const seen = [], paths = [];
  let fail = false;
  const big = 'x'.repeat(5000);
  const context = vm.createContext({ document, window: { addEventListener() {} },
    $: messageSelectors(root),
    state: { chat: { id: 'chat', title: 'T', options: {} }, chats: [], messages: [] },
    StarportLive: { orderedMessages: messages => messages },
    StarportActivity: { render: (msg, options) => { seen.push({ msg, options }); return document.createElement('div'); }, remember() {}, restoreFocus() {} },
    api: async path => { paths.push(path); if (fail) throw new Error('读不到'); return { activity: [{ id: 'c', kind: 'tool', output: big }], tools: [], liveRevision: 2 }; },
    provider: () => ({ name: 'Claude' }), mark: () => null, t: value => value, notice: value => value, i18n: { language: 'zh', locale: 'zh-CN' },
    renderRun() {}, markViewed() {} });
  context.globalThis = context;
  vm.runInContext(source('ui-kit.js'), context);
  vm.runInContext(source('history-navigation.js'), context);
  context.el = context.StarportUI.el;
  vm.runInContext(source('mention-turns.js'), context);
  vm.runInContext(source('app-messages.js'), context);
  Object.assign(context, { renderRun() {}, markViewed() {} });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const reply = (id, revision) => ({ id, role: 'assistant', provider: 'claude', status: 'complete', content: '答', created: '2026-10-31T10:00:00Z',
    deferredTrace: true, details: { liveRevision: revision, activity: [{ id: 'c', kind: 'tool' }] } });
  context.state.messages = [reply('r', 2)];
  context.renderMessages();
  assert.equal(seen.at(-1).options.collapseButton, true, 'main replies enable the shared bottom collapse control');
  assert.equal(seen.at(-1).options.pending, true);
  seen.at(-1).options.onOpen();
  seen.at(-1).options.onOpen();
  await settle();
  assert.deepEqual(paths, ['/chats/chat/messages/r/trace'], 'one read, however often it opens');
  assert.equal(context.state.messages[0].deferredTrace, undefined);
  assert.equal(seen.at(-1).msg.details.activity[0].output, big);
  assert.equal(seen.at(-1).options.pending, undefined);
  fail = true;
  context.state.messages = [reply('s', 1)];
  context.renderMessages();
  seen.at(-1).options.onOpen();
  await settle();
  const failed = seen.at(-1).options;
  assert.equal(failed.pending, undefined);
  const [note, retry] = failed.lead();
  assert.equal(note.textContent, '读不到');
  fail = false;
  retry.onclick();
  await settle();
  assert.equal(context.state.messages[0].details.activity[0].output, big);
  // A reply whose outline shows no step (agy's empty response step) has nothing to open or read.
  vm.runInContext(source('activity-model.js'), context);
  context.state.messages = [{ ...reply('t', 1), details: { liveRevision: 1, activity: [{ id: 'agy:1', kind: 'text', status: 'complete' }] } }];
  context.renderMessages();
  assert.equal(seen.at(-1).options.pending, undefined);
  assert.equal(seen.at(-1).options.onOpen, undefined);
});

test('a refresh about other chats rereads only the chat list', async () => {
  const app = source('app.js');
  const panels = app.slice(app.indexOf('function runWorkbenchStep('), app.indexOf('async function refresh('));
  const code = panels + app.slice(app.indexOf('function applyStateList('), app.indexOf('async function openChat('));
  const paths = [], drawn = [];
  const state = { chat: { id: 'chat' }, chats: [], providers: [], messages: [{ id: 'kept' }] };
  const context = vm.createContext({ state, localStorage: { getItem: () => null }, viewRevision: 0, refreshSequence: 0, saveChain: Promise.resolve(), preferenceChain: Promise.resolve(), liveSync: { revision: 0 },
    api: async path => { paths.push(path); return { projects: [], chats: [{ id: 'chat' }, { id: 'desk' }], providers: [], active: ['desk'] }; },
    renderGroups: () => drawn.push('groups'), renderHeader: () => drawn.push('header'), renderFeatures: () => drawn.push('features'), renderMessages: () => drawn.push('messages'),
    refresh: async () => drawn.push('full'), globalThis: {} });
  vm.runInContext(code, context);
  await context.refreshList();
  assert.deepEqual(paths, ['/state?surface=workbench']);
  assert.deepEqual(state.active, ['desk']);
  assert.deepEqual(state.messages, [{ id: 'kept' }]);
  assert.deepEqual(drawn, ['groups', 'header', 'features']);
  // The open chat was deleted elsewhere: a full refresh handles it.
  state.chat = { id: 'gone' };
  await context.refreshList();
  assert.equal(drawn.at(-1), 'full');
});
