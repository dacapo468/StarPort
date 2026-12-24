import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { BUILTIN_COLLAB_IDS, builtinCollaboration, collabData, portableCollaboration, portableCollaborations } from '../src/workflows/collab.mjs';

const readPublic = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const builtins = BUILTIN_COLLAB_IDS.map(id => ({ id, ...builtinCollaboration(id), builtin: true, customized: false }));
const plain = value => JSON.parse(JSON.stringify(value));
const walk = node => [node, ...(node.children || []).flatMap(walk)];
const textOf = node => walk(node).map(node => node.textContent || '').join(' ');
const controls = (node, tag) => walk(node).filter(node => node.tagName === tag.toUpperCase());
const button = (node, name) => controls(node, 'button').find(node => textOf(node).trim() === name || node.getAttribute('aria-label') === name);
const labeled = (node, label, tag) => controls(node, 'label').filter(node => node.children[0]?.textContent === label)
  .flatMap(node => controls(node, tag))[0];
const inputValue = (input, value) => { input.value = value; input.oninput({ target: input }); };
const submit = dialog => controls(dialog, 'form')[0].onsubmit({ preventDefault() {} });
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({ language = 'zh', mounts = [], collabMounts = [], chatId = 'chat', prefs, handle, gearSupport = true, inheritance = false, remembered = {} } = {}) {
  const calls = [], notices = [], downloads = [], events = [];
  const chat = { id: 'chat', project_id: 'room', title: '项目对话' };
  const chat2 = { id: 'other', project_id: null, title: '个人对话' };
  const people = [
    { id: 'a', name: '甲', provider: 'codex', avatarImage: 'a.webp' },
    { id: 'b', name: '乙', provider: 'claude', avatarImage: 'b.webp' }
  ];
  const data = { ...(gearSupport ? { companionGears: true } : {}), collaborations: structuredClone(builtins), collabMounts, mounts, running: [],
    ...(inheritance ? { collabInheritance: true, lastCollabSeats: structuredClone(remembered) } : {}),
    companions: people, rooms: { room: ['a'] }, workflows: [{ id: 'wf', name: '常规工作流' }, { id: 'wf2', name: '备用工作流' }] };
  const state = { chat: [chat, chat2].find(item => item.id === chatId) || null, chats: [chat, chat2], messages: [],
    projects: [{ id: 'room', name: '模块 E' }], providers: [] };
  const values = new Map(prefs ? [['starport-room-ui', JSON.stringify(prefs)]] : []);
  let document;
  class Node {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attrs = {};
      this.dataset = {};
      this.style = {
        getPropertyValue(name) { return this[name] ?? ''; },
        setProperty(name, value) { this[name] = value; }
      };
      this.value = '';
      this.textContent = '';
      this.className = '';
      this.checked = false;
      this.disabled = false;
    }
    get id() { return this.attrs.id; }
    get options() { return controls(this, 'option'); }
    get selectedOptions() { return this.options.filter(option => option.value === this.value).slice(0, 1); }
    get isConnected() { return walk(body).includes(this); }
    get classList() {
      return {
        add: (...names) => { this.className += ' ' + names.join(' '); },
        remove: name => { this.className = this.className.split(' ').filter(item => item !== name).join(' '); },
        toggle: (name, on) => this.classList[on ? 'add' : 'remove'](name),
        contains: name => this.className.split(' ').includes(name)
      };
    }
    append(...children) {
      this.children.push(...children);
      for (const child of children) child.parentElement = this;
    }
    insertBefore(node, anchor) {
      this.children.splice(this.children.indexOf(anchor), 0, node);
      node.parentElement = this;
    }
    replaceChildren(...children) {
      this.children = [];
      this.append(...children.filter(child => child instanceof Node));
    }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
    setAttribute(key, value) {
      this.attrs[key] = String(value);
      if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = String(value);
    }
    getAttribute(key) { return this.attrs[key]; }
    removeAttribute(key) { delete this.attrs[key]; }
    addEventListener() {}
    setCustomValidity() {}
    dispatchEvent(event) { events.push(event.type); }
    matches(selector) {
      return selector.startsWith('.') ? this.classList.contains(selector.slice(1)) : this.tagName.toLowerCase() === selector;
    }
    closest(selector) {
      return this.matches(selector) ? this : this.parentElement?.closest(selector);
    }
    getBoundingClientRect() { return { width: 200, right: 320, top: 200, bottom: 235 }; }
    querySelector(selector) {
      if (selector === '.dialog-footer [type=submit]') return walk(this).find(node => node.attrs.type === 'submit');
      if (selector.startsWith('.')) return walk(this).find(node => node.classList.contains(selector.slice(1))) || null;
      if (selector === '[aria-pressed="true"]') return walk(this).find(node => node.attrs['aria-pressed'] === 'true') || null;
      return controls(this, selector)[0] || null;
    }
    querySelectorAll(tag) { return controls(this, tag); }
    focus() { document.activeElement = this; }
    click() { if (!this.disabled) return this.onclick?.(); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    contains(node) { return walk(this).includes(node); }
  }

  const body = new Node('body');
  const documentEvents = new EventTarget();
  document = {
    body, readyState: 'loading', activeElement: null,
    getElementById: id => walk(body).find(node => node.id === id),
    createElement: tag => new Node(tag),
    createTextNode: text => Object.assign(new Node('#text'), { textContent: text }),
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    dispatchEvent: documentEvents.dispatchEvent.bind(documentEvents)
  };
  const add = (tag, id, parent = body) => {
    const node = document.createElement(tag);
    node.setAttribute('id', id);
    parent.append(node);
    return node;
  };
  add('div', 'conversation');
  const features = add('aside', 'features');
  add('button', 'features-toggle');
  add('div', 'agent-desks-panel', features).hidden = true;
  const composer = add('div', 'composer');
  const prompt = add('textarea', 'prompt', composer);
  add('button', 'send', composer);
  const bottom = add('div', 'composer-toolbar');
  add('div', 'room-composer-tools', bottom);
  add('button', 'composer-provider', bottom);
  add('div', 'composer-participants', bottom);
  const json = result => plain(result);
  const context = createContext({
    workbenchRosterPath: id => !id || id === 'default' ? '/workbench/roster' : '/workbench/projects/' + encodeURIComponent(id),
    document, innerWidth: 1100, innerHeight: 800, window: { innerWidth: 1100, innerHeight: 800, addEventListener() {} },
    state, featuresDrawerMode: () => false, Event, CustomEvent, AbortController, URLSearchParams, setTimeout, clearTimeout,
    setInterval: (...args) => setInterval(...args).unref(), clearInterval, queueMicrotask,
    localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
    $: selector => document.getElementById(selector.slice(1)),
    draftKey: (id = state.chat?.id) => id || 'draft',
    clearSentDraft: (key, original) => {
      events.push(['clear', key, original]);
      if (key !== state.chat?.id || prompt.value !== original) return false;
      prompt.value = '';
      return true;
    },
    toast: value => notices.push(value),
    renderMessages: () => events.push('render'),
    refresh: async () => { events.push('refresh'); },
    api: async (path, method = 'GET', body) => {
      calls.push({ path, method, ...(body === undefined ? {} : { body: json(body) }) });
      const result = await handle?.({ path, method, body, data, state });
      if (result !== undefined) return result;
      if (path === '/workflows/state?surface=workbench') return data;
      if (path === '/collaborations/import') return { collaborations: body.collaborations || [body] };
      if (path === '/collaborations/export') return portableCollaborations(data.collaborations);
      if (path.endsWith('/export')) return portableCollaboration(data.collaborations.find(template => path.includes(template.id)));
      if (path === '/chats/chat/collabs' && method === 'POST') {
        let mount = data.collabMounts.find(mount => mount.chatId === chat.id && mount.collabId === body.collabId);
        if (!mount) {
          mount = { id: 'mount-' + data.collabMounts.length, chatId: chat.id, blockers: [], runningId: null };
          data.collabMounts.push(mount);
        }
        return Object.assign(mount, body);
      }
      if (path.startsWith('/collab-mounts/')) {
        const id = path.split('/')[2];
        if (method === 'PATCH') return Object.assign(data.collabMounts.find(mount => mount.id === id), body);
        if (method === 'DELETE') data.collabMounts = data.collabMounts.filter(mount => mount.id !== id);
      }
      return {};
    }
  });
  runInContext(readPublic('mention-syntax.js'), context);
  runInContext(readPublic('mention-turns.js'), context);
  for (const file of ['i18n', 'workbench-translations', 'provider-catalog', 'ui-kit', 'work-request', 'workflows', 'workflow-cards', 'workflow-editor', 'workflow-mount', 'collab-ui', 'agents-room']) {
    runInContext(readPublic(file + '.js'), context, { filename: file + '.js' });
  }
  const W = context.StarportWorkflows;
  const Room = context.StarportAgentsRoom;
  Room.downloadTemplateJson = (name, data) => downloads.push({ name, data });
  context.t = context.StarportI18n.t;
  context.StarportI18n.setLanguage(language);
  return { data, state, calls, notices, downloads, events, values, body, prompt, bottom, W, Room, context,
    dialog: () => document.getElementById('agent-desk-dialog') };
}

test('both effort pickers use the current hidden model capability and omit other hidden models', async () => {
  const selection = { provider: 'codex', model: 'hidden', effort: 'max' };
  const hiddenModels = [
    { id: 'hidden', label: 'Unlisted native name', effort: { choices: [{ value: 'max', label: 'Max' }] } },
    { id: 'other-hidden', label: 'Other unlisted name' }
  ];
  let catalog = { source: 'native', models: [{ id: 'visible' }], hiddenModels };
  const f = fixture({ language: 'en', handle: ({ path }) => path.startsWith('/providers/codex/models?') ? catalog : undefined });
  const picker = f.context.StarportUI.modelPicker(selection);
  await settle();
  assert.deepEqual(controls(picker.effort, 'option').map(option => [option.value, option.textContent]).slice(1), [['max', 'Max']]);
  assert.deepEqual(controls(picker.model, 'option').map(option => option.value), ['', 'visible', 'hidden', '__custom__']);
  assert.doesNotMatch(textOf(picker.model), /Unlisted native name|Other unlisted name/);

  const root = f.context.document.createElement('div');
  root.setAttribute('id', 'effort-field');
  f.body.append(root);
  f.state.providers.push({ id: 'codex' });
  Object.assign(f.context, {
    el: f.context.StarportUI.el,
    currentId: () => 'codex',
    currentProvider: () => ({ id: 'codex' }),
    opts: () => selection
  });
  runInContext(readPublic('app-options.js'), f.context, { filename: 'app-options.js' });
  await f.context.fetchModels();
  f.context.renderEffortField();
  assert.equal(controls(root, 'select')[0].getAttribute('aria-invalid'), 'false');
  assert.deepEqual(controls(root, 'option').map(option => option.value), ['', 'max']);

  catalog = { source: 'native', models: [{ id: 'visible' }] };
  await f.context.fetchModels(true);
  assert.equal(controls(root, 'select')[0].getAttribute('aria-invalid'), 'true');
});

test('reopening the options panel immediately retries its degraded catalog without saving settings', async () => {
  let catalog = { source: 'aliases', models: [{ id: 'opus', label: 'Claude Opus' }] };
  const f = fixture({ language: 'en', handle: ({ path }) => path.startsWith('/providers/claude/models?') ? catalog : undefined });
  const provider = { id: 'claude' };
  const selection = { model: 'opus', effort: 'high', permissionMode: 'plan' };
  f.state.providers.push(provider);
  const panel = f.context.document.getElementById('features');
  const root = f.context.document.createElement('div');
  root.setAttribute('id', 'model-field');
  panel.append(root);
  let notifyPanel;
  Object.assign(f.context, {
    el: f.context.StarportUI.el,
    currentId: () => provider.id,
    currentProvider: () => provider,
    opts: () => selection,
    matchMedia: () => ({ matches: true }),
    MutationObserver: class {
      constructor(update) { notifyPanel = update; }
      observe(target) { assert.equal(target, panel); }
    }
  });
  runInContext(readPublic('app-options.js'), f.context, { filename: 'app-options.js' });
  await f.context.fetchModels();
  assert.match(textOf(root), /showing model aliases/);

  catalog = { source: 'native', models: [{ id: 'opus', label: 'Claude Opus 6' }] };
  panel.classList.add('open');
  notifyPanel();
  await settle();
  assert.match(textOf(root), /Claude Opus 6/);
  assert.equal(controls(root, 'select')[0].value, 'opus');
  assert.deepEqual(selection, { model: 'opus', effort: 'high', permissionMode: 'plan' });
  assert.deepEqual(f.calls.map(({ path, method }) => [path, method]), [
    ['/providers/claude/models?workspace=&preferCache=1', 'GET'],
    ['/providers/claude/models?workspace=&preferCache=1&refresh=1', 'GET']
  ]);
});

test('the library uses English names, exports the backend payload, and previews an import before mutation', async () => {
  const f = fixture({ language: 'en' });
  await f.W.load();
  f.W.openCollabLibrary();
  const dialog = f.dialog();
  assert.match(textOf(dialog), /Scout, aim, fire!.*Built-in · MIT/);
  assert.match(textOf(dialog), /All hands! Let's roll!.*Built-in · MIT/);
  const allHands = withClass(dialog, 'wf-library-card').find(card => textOf(card).includes('Scout, aim, fire!'));
  assert.ok(textOf(allHands).includes('A lead breaks down the request and delegates research, creative and design work, execution, and a second brain for plan auditing and flaw checking as needed.'));
  assert.equal(withClass(allHands, 'wf-library-position').length, 5);
  assert.doesNotMatch(textOf(allHands), /Plan Auditor/);
  const secondBrain = withClass(allHands, 'wf-library-position').find(seat => textOf(seat).includes('Second Brain · Audit & Flaw Check'));
  assert.match(textOf(secondBrain).trim(), /^Second Brain · Audit & Flaw Check\s+·\s+Optional$/);
  const swarmCard = withClass(dialog, 'wf-library-card').find(card => textOf(card).includes("All hands! Let's roll!"));
  assert.ok(textOf(swarmCard).includes('The coordinator dispatches one or more action seats'));
  assert.equal(withClass(swarmCard, 'wf-library-position').length, 5);
  assert.match(textOf(dialog), /Erwin plans, delegates and verifies the result/);
  assert.match(textOf(dialog), /Independent reviewers check/);
  await button(dialog, 'Export all').click();
  assert.equal(f.downloads[0].name, 'starport-collabs.json');
  assert.equal(f.downloads[0].data.schemaVersion, 1);
  await button(dialog, 'Export').click();
  assert.equal(f.downloads[1].data.nameEn, 'Erwin & Levi');

  const payload = portableCollaborations([builtins[1], builtins[2], builtins[3]]);
  const file = controls(dialog, 'input')[0];
  file.files = [{ text: async () => JSON.stringify(payload) }];
  await file.onchange();
  assert.equal(f.calls.some(request => request.method === 'POST'), false);
  const preview = textOf(dialog);
  for (const label of ['Scout, aim, fire!', "All hands! Let's roll!", "Let's talk it through", 'Auto-authorized delegation',
    'Conversation context', 'Author Starport · License MIT', 'Call limit 16', 'Parallel limit 4',
    'Delegation depth 2', 'Revision limit 1', 'Importing does not activate templates']) assert.ok(preview.includes(label), label);
  await submit(dialog);
  assert.deepEqual(f.calls.find(request => request.method === 'POST'), { path: '/collaborations/import', method: 'POST', body: payload });
  assert.equal(f.calls.some(request => request.method === 'PUT'), false);
});

const policies = [
  { index: 0, numbers: ['maxCalls', 'maxParallel', 'maxDepth'], flags: ['isolated'],
    positionHint: '指定开始协作并最终交卷的指挥位。' },
  { index: 2, numbers: ['maxCalls', 'maxParallel', 'maxRetries'], flags: ['isolated'],
    positionHint: '指定统筹派活并最终收口交卷的协调员位置。' },
  { index: 3, numbers: ['maxParallel'], flags: ['peerReview', 'isolated'],
    positionHint: '指定归纳共识与分歧的汇总席。' },
  { index: 4, numbers: ['maxParallel', 'maxRetries'], flags: ['blindReview', 'isolated'],
    positionHint: '指定负责起草与修订的产出方。' }
];
const policyCopy = {
  maxCalls: ['调用上限', '本轮最多委派伙伴的总次数，避免反复返工消耗额度。'],
  maxParallel: ['并发上限', '同一时刻最多可运行的伙伴工位数。可输入任意正整数。'],
  maxDepth: ['连线委派深度', '范围 1–3 层，默认 2 层。只计算沿席位连线的委派。'],
  maxRetries: ['修订次数', '0 轮时复核后结束。1–3 轮时，任一复核未通过就由产出方在原工位修订，复核方每轮开新工位。留空产出方时只复核一轮。'],
  swarmRetries: ['修订次数', '0 轮时独立验收后结束。1–3 轮时，独立验收未通过会打回协调员派工修补并重新验收。留空独立验收时不打回。'],
  isolated: ['所有位置独立隔离', '开启时各席只看本次要求和委派任务，每次新开工位，看不到主对话、共同记忆和伙伴性格。关闭时共享主对话和记忆，返工或追问会续用空闲工位。'],
  blindReview: ['复核方盲审', '开启时隐藏产出方身份并隔离复核工位。关闭后可看到产出方身份，席位自身设为隔离时仍盲审。'],
  blindDraft: ['无历史盲测', '开启时，初稿只看本次问题和伙伴性格。关闭时，普通观点席还可读取主对话、共享任务状态和共同记忆。主持人始终可看主对话。'],
  isolatedReview: ['复核方独立隔离', '开启时，复核工位屏蔽主对话与共同记忆。关闭后，普通复核席还需关闭盲审才能共享上下文。直接复核时始终提供主对话近况。'],
  peerReview: ['匿名交叉互评（第 2 阶段）', '开启时，同一批观点席多做一轮匿名互评。关闭时，主持人直接综合初稿，少一轮调用。']
};
const withClass = (node, name) => walk(node).filter(child => child.classList.contains(name));
function verifyPolicyGrid(container, index, keys, translated, mode) {
  const [grid] = withClass(container, 'collab-policy-grid');
  const expected = keys.map(key => policyCopy[
    key === 'maxRetries' && index === 2 ? 'swarmRetries' :
    key === 'isolated' && index === 3 ? 'blindDraft' :
    key === 'isolated' && index === 4 ? 'isolatedReview' : key
  ].map(translated));
  assert.deepEqual(withClass(grid, 'room-field-hint').map(node => node.textContent), expected.map(([, hint]) => hint));
  assert.deepEqual(grid.children.map(node => node.tagName), expected.map(() => 'LABEL'));
  expected.forEach(([label], i) => {
    const field = grid.children[i];
    const numeric = keys[i].startsWith('max');
    assert.ok(textOf(field).includes(label));
    const [control] = controls(field, numeric || mode === 'template' ? 'input' : 'select');
    if (keys[i] === 'maxParallel' || keys[i] === 'maxCalls') {
      assert.equal(control.getAttribute('type'), 'number');
      assert.equal(control.getAttribute('min'), '1');
      assert.equal(control.getAttribute('step'), '1');
      assert.equal(control.getAttribute('max'), undefined);
    } else if (numeric) {
      assert.equal(control.getAttribute('type'), 'number');
      if (keys[i] === 'maxDepth') {
        assert.equal(control.getAttribute('min'), '1');
        assert.equal(control.getAttribute('max'), '3');
      }
    }
    else if (mode === 'template') assert.equal(control.getAttribute('type'), 'checkbox');
    else assert.equal(control.tagName, 'SELECT');
  });
}
const translation = (f, language) => source => {
  const value = f.context.t(source);
  if (language === 'en') assert.notEqual(value, source);
  else assert.equal(value, source);
  return value;
};

for (const language of ['zh', 'en']) {
  test(`collaboration previews update after changing options and optional seats in ${language}`, async () => {
    const assignments = { panel_1: 'a', panel_2: 'b', host: 'a' };
    const f = fixture({ language, collabMounts: [
      { id: 'council', chatId: 'chat', collabId: 'builtin_council', active: true, assignments, overrides: {} },
      { id: 'review', chatId: 'chat', collabId: 'builtin_review', active: true,
        assignments: { author: 'a', reviewer_1: 'b' }, overrides: {} },
      { id: 'maker', chatId: 'chat', collabId: 'builtin_maker_checker', active: true,
        assignments: { maker: 'a', checker: 'b' }, overrides: {} }
    ] });
    const translated = translation(f, language);
    await f.W.load();
    f.W.openCollabLibrary();
    const library = withClass(f.dialog(), 'collab-library-flow');
    assert.equal(library.length, 6);
    for (const [index, copy] of [
      [0, '默认共享上下文，返工续聊。开启隔离后，每次委派开新工位。'],
      [1, '可选侦察按需调研。可选创作席出设计与样板。可选副脑事前审方案、事后查漏洞。'],
      [2, '协调员派活 → 行动席并行施工与留言板 @ 对表 → 预合并验收后写回'],
      [3, '观点席起草 → 匿名互评 → 主持人综合'],
      [4, '留空产出方时直接复核已有内容。选两位复核方可并行检查。'],
      [5, '制作 → 上手把关 → 没调顺就打回再调']
    ]) assert.ok(textOf(library[index]).includes(translated(copy)));
    const mount = id => f.W.openCollabMount({ chatId: 'chat', mountId: id });
    const summary = () => textOf(withClass(f.dialog(), 'collab-mount-summary')[0]);
    const change = (label, value) => labeled(f.dialog(), translated(label), 'select').onchange({ target: { value } });
    const choose = async (index, name) => {
      await withClass(f.dialog(), 'wf-companion-trigger')[index].click();
      const option = walk(f.dialog()).find(node => node.getAttribute('role') === 'option' && textOf(node).includes(name));
      await option.click();
    };
    const calls = (count, calls) => f.context.t('已选 {count} 个观点席 · 预计 {calls} 次调用', { count, calls });
    mount('council');
    assert.ok(summary().includes(translated('3 阶段 · 匿名互评')));
    assert.ok(summary().includes(calls(2, 5)));
    await choose(2, '乙');
    assert.ok(summary().includes(calls(3, 7)));
    change('匿名交叉互评（第 2 阶段）', 'false');
    assert.ok(summary().includes(translated('2 阶段 · 直接综合')));
    assert.ok(summary().includes(calls(3, 4)));
    mount('review');
    assert.ok(summary().includes(translated('产出方起草')));
    change('复核方独立隔离', 'false');
    assert.ok(textOf(f.dialog()).includes(translated('盲审同时开启隔离')));
    change('复核方盲审', 'false');
    assert.ok(summary().includes(translated('复核共享上下文')));
    await choose(0, translated('留空，直接复核已有内容'));
    assert.ok(summary().includes(translated('直接复核仍读取主对话近况')));
    mount('maker');
    for (const copy of ['上手把关', '没调顺就打回再调']) assert.ok(summary().includes(translated(copy)), copy);
    assert.ok(!summary().includes(translated('先定目标与标准')));
    await choose(0, '乙');
    assert.ok(summary().includes(translated('先定目标与标准')));
    assert.ok(!summary().includes(translated('产出方起草')));
    // The maker seat is required, so an unfilled dialog must not promise a direct review.
    f.W.openCollabMount({ chatId: 'chat', collabId: 'builtin_maker_checker' });
    assert.ok(summary().includes(translated('没调顺就打回再调')));
    assert.ok(!textOf(f.dialog()).includes(translated('直接复核仍读取主对话近况')));
  });

  test(`mount settings filter overrides and show practical guidance in ${language}`, async () => {
    const overrides = { maxCalls: 7, maxParallel: 2, maxDepth: 1, maxRetries: 0, isolated: false, blindReview: true, peerReview: true };
    for (const spec of policies) {
      const template = builtins[spec.index];
      const f = fixture({ language, collabMounts: [{ id: 'cm', chatId: 'chat', collabId: template.id,
        active: true, assignments: {}, overrides, blockers: [] }] });
      const translated = translation(f, language);
      await f.W.load();
      f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
      const dialog = f.dialog(), [details] = withClass(dialog, 'collab-policy-details');
      const [core] = withClass(dialog, 'collab-core-options');
      const [seats] = withClass(dialog, 'wf-seat-stage');
      const primaryKeys = [...spec.flags, ...spec.numbers.filter(key => key === 'maxRetries')];
      const limitKeys = spec.numbers.filter(key => key !== 'maxRetries');
      assert.ok(!details.open);
      assert.ok(seats && core && walk(dialog).indexOf(seats) < walk(dialog).indexOf(core));
      assert.ok(walk(dialog).indexOf(core) < walk(dialog).indexOf(details));
      assert.ok(textOf(details).includes(translated('运行上限覆盖')));
      assert.equal(withClass(core, 'collab-option-status').length, primaryKeys.length);
      verifyPolicyGrid(core, spec.index, primaryKeys, translated, 'mount');
      verifyPolicyGrid(details, spec.index, limitKeys, translated, 'mount');
      inputValue(labeled(dialog, translated('并发上限'), 'input'), '');
      await submit(dialog);
      const saved = f.calls.find(req => req.path === '/collab-mounts/cm' && req.method === 'PATCH').body.overrides;
      assert.deepEqual(saved, Object.fromEntries([...spec.numbers, ...spec.flags]
        .filter(key => key !== 'maxParallel').map(key => [key, overrides[key]])));
      f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
      const parallel = labeled(f.dialog(), translated('并发上限'), 'input');
      assert.equal(parallel.value, '');
      assert.equal(parallel.getAttribute('placeholder'), String(template.policy.maxParallel));
      const depth = labeled(f.dialog(), translated('连线委派深度'), 'input');
      assert.equal(!!depth, spec.numbers.includes('maxDepth'));
      inputValue(parallel, '9007199254740993');
      if (depth) {
        inputValue(depth, '');
        inputValue(depth, '3');
      }
      await submit(f.dialog());
      const updated = f.calls.filter(req => req.path === '/collab-mounts/cm' && req.method === 'PATCH').at(-1).body.overrides;
      assert.equal(updated.maxParallel, '9007199254740993');
      assert.equal(updated.maxDepth, depth ? 3 : undefined);
      f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
      assert.equal(labeled(f.dialog(), translated('并发上限'), 'input').value, '9007199254740993');
    }
  });

  test(`template editor updates policy and result guidance on engine changes in ${language}`, async () => {
    const f = fixture({ language });
    const translated = translation(f, language);
    f.W.openCollabEditor(builtins[0]);
    const dialog = f.dialog();
    assert.equal(withClass(dialog, 'eyebrow').length, 0);
    const [metadata] = controls(dialog, 'details');
    assert.ok(metadata.classList.contains('sp-disclosure'));
    assert.equal(metadata.getAttribute('open') === '', language === 'en');
    assert.equal(metadata.children[0].textContent, translated('双语与发布'));
    const engine = labeled(dialog, translated('协作引擎'), 'select');
    const callLimit = labeled(dialog, translated('调用上限'), 'input');
    inputValue(callLimit, '17');
    for (const spec of policies) {
      const selected = builtins[spec.index].engine;
      engine.onchange({ target: { value: selected } });
      verifyPolicyGrid(dialog, spec.index, [...spec.flags, ...spec.numbers.filter(key => key === 'maxRetries'),
        ...spec.numbers.filter(key => key !== 'maxRetries')], translated, 'template');
      const sections = withClass(dialog, 'collab-form-section');
      const resultHints = withClass(sections[1], 'room-field-hint').map(node => node.textContent);
      assert.deepEqual(resultHints, [
        translated(spec.positionHint) + ' ' + translated('由引擎决定时，选第一个符合条件的位置。'),
        translated('汇总时单列不同观点和各自的依据。'),
        translated(selected === 'review' ? '每位复核方都须在末行写「验收：通过」，否则本轮验收未通过。'
          : '汇总时标明验收结论及仍需验证的问题。')
      ]);
    }
    engine.onchange({ target: { value: 'orchestrate' } });
    assert.equal(String(labeled(dialog, translated('调用上限'), 'input').value), '17');
    await submit(dialog);
    const saved = f.calls.find(req => req.method === 'PATCH').body;
    assert.equal(collabData(saved).policy.maxCalls, 17);
  });

  test(`import previews show only each engine's budget in ${language}`, async () => {
    const f = fixture({ language });
    const translated = translation(f, language);
    await f.W.load();
    f.W.openCollabLibrary();
    const dialog = f.dialog(), [file] = controls(dialog, 'input');
    file.files = [{ text: async () => JSON.stringify(portableCollaborations(policies.map(spec => builtins[spec.index]))) }];
    await file.onchange();
    const cards = withClass(dialog, 'wf-library-card');
    assert.equal(cards.length, policies.length);
    policies.forEach(({ index, numbers }, i) => {
      const template = builtins[index];
      const budget = withClass(cards[i], 'collab-note').at(-1);
      assert.equal(budget.textContent, numbers.map(key => translated(policyCopy[key][0]) + ' ' + template.policy[key]).join(' · '));
    });
  });
}

test('custom templates expose effective modes when the budget or a seat overrides the option', async () => {
  const council = { ...builtins[3], id: 'custom_council', builtin: false,
    policy: { ...builtins[3].policy, maxCalls: 4 } };
  const review = { ...builtins[4], id: 'custom_review', builtin: false,
    roles: builtins[4].roles.map(role => role.id === 'reviewer_1' ? { ...role, visibility: 'isolated' } : role),
    policy: { ...builtins[4].policy, blindReview: false, isolated: false } };
  const f = fixture({ collabMounts: [
    { id: 'c', chatId: 'chat', collabId: council.id, active: true,
      assignments: { panel_1: 'a', panel_2: 'b', host: 'a' }, overrides: {} },
    { id: 'r', chatId: 'chat', collabId: review.id, active: true,
      assignments: { author: 'a', reviewer_1: 'b', reviewer_2: 'a' }, overrides: {} }
  ] });
  f.data.collaborations.push(council, review);
  await f.W.load();
  f.W.openCollabMount({ chatId: 'chat', mountId: 'c' });
  assert.match(textOf(f.dialog()), /2 阶段 · 直接综合.*预计 3 次调用.*调用额度不足/);
  f.W.openCollabMount({ chatId: 'chat', mountId: 'r' });
  assert.match(textOf(f.dialog()), /部分盲审.*部分隔离/);
  assert.match(textOf(f.dialog()), /复核方 1 由席位定义锁定为隔离和盲审/);
  inputValue(labeled(f.dialog(), '并发上限', 'input'), '1');
  assert.match(textOf(f.dialog()), /2 位复核方逐一检查/);
});

test('invalid schema versions, nested unknown fields and invalid links cannot reach the import confirmation', async () => {
  const f = fixture();
  await f.W.load();
  f.W.openCollabLibrary();
  const dialog = f.dialog(), file = controls(dialog, 'input')[0];
  const payload = portableCollaboration(builtins[0]);
  const inputs = [
    { ...payload, schemaVersion: 2 },
    { ...payload, roles: [{ ...payload.roles[0], command: 'echo unsafe' }, payload.roles[1]] },
    { ...payload, policy: { maxRetries: '2' } },
    ...[0, -1, 4, '2.5', '1e8', '9007199254740993\n', 9007199254740992].map(maxDepth => ({
      ...payload, policy: { maxDepth }
    })),
    ...[null, [], true, { erwin: 1 }, { absent: 1 }, { levi: true }, { levi: 0 }, { levi: '3\n' },
      { levi: '1e8' }, { levi: 9007199254740992 }].map(selfCallDepth => ({
      ...payload, policy: { ...payload.policy, selfCallDepth }
    })),
    { ...portableCollaboration(builtins[2]), policy: { selfCallDepth: { worker_1: 1 } } },
    { ...payload, links: [{ ...payload.links[0], to: 'missing' }] },
    { ...payload, engine: ['orchestrate'] },
    { format: 'starport-collaborations', schemaVersion: 1, collaborations: [payload, { ...payload, token: 'test' }] }
  ];
  for (const invalid of inputs) {
    file.files = [{ text: async () => JSON.stringify(invalid) }];
    await file.onchange();
    assert.equal(controls(dialog, 'form').length, 0);
    assert.match(f.notices.at(-1), /格式无效/);
  }
  assert.equal(f.calls.length, 1, 'only the initial state request');
});

test('portable templates import exact concurrency, self-call depths and swarm seat limits', async () => {
  const f = fixture();
  await f.W.load();
  f.W.openCollabLibrary();
  const dialog = f.dialog();
  const file = controls(dialog, 'input')[0];
  const payload = portableCollaborations([builtins[0], builtins[2]]);
  const [orchestrate, swarm] = payload.collaborations;
  const huge = '9'.repeat(350);
  const worker = orchestrate.roles.find(role => role.kind === 'worker');
  orchestrate.roles.push({ ...worker, id: 'other-worker' });
  Object.assign(orchestrate.policy, { maxParallel: '0009007199254740991', maxDepth: 3,
    selfCallDepth: { [worker.id]: '000' + huge, 'other-worker': false } });
  swarm.policy.maxParallel = huge;
  swarm.policy.maxCalls = huge;
  swarm.roles.find(role => role.kind === 'worker').maxParallel = '000' + huge;
  file.files = [{ text: async () => JSON.stringify(payload) }];
  await file.onchange();
  assert.match(textOf(dialog), new RegExp(huge));
  assert.ok(textOf(dialog).includes('自调用关闭'));
  await submit(dialog);
  const [imported, importedSwarm] = f.calls.find(req => req.path === '/collaborations/import').body.collaborations;
  assert.equal(imported.policy.maxParallel, Number.MAX_SAFE_INTEGER);
  assert.equal(imported.policy.maxDepth, 3);
  assert.deepEqual(imported.policy.selfCallDepth, { [worker.id]: huge, 'other-worker': false });
  assert.equal(importedSwarm.policy.maxParallel, huge);
  assert.equal(importedSwarm.policy.maxCalls, huge);
  assert.equal(importedSwarm.roles.find(role => role.kind === 'worker').maxParallel, huge);
});

test('draft rules override each worker independently and drop overrides for changed seats before sending', async () => {
  const f = fixture({ chatId: null, inheritance: true });
  const template = f.data.collaborations.find(item => item.id === 'builtin_all_hands');
  template.policy.selfCallDepth = { scout: 2, builder: 4 };
  await f.W.load();
  f.W.selectSidebarCollab(template.id);
  const openRules = () => button(f.W.collabSection(null, 'room'), '规则 ⚙').click();
  const rows = () => withClass(f.dialog(), 'collab-self-call-seat');
  const seat = id => rows().find(node => node.dataset.roleId === id);
  const depth = id => labeled(seat(id), '自调用深度', 'input');
  const change = (id, value) => controls(seat(id), 'select')[0].onchange({ target: { value } });
  openRules();
  assert.deepEqual(rows().map(node => node.dataset.roleId), ['scout', 'designer', 'builder', 'inspector']);
  assert.equal(depth('scout').value, '2');
  assert.notEqual(depth('scout').getAttribute('readonly'), undefined);
  assert.equal(depth('inspector'), undefined);
  change('scout', 'false');
  assert.equal(depth('scout'), undefined);
  change('inspector', 'true');
  assert.equal(depth('inspector').value, '1');
  inputValue(depth('inspector'), '0009007199254740997');
  await submit(f.dialog());
  const stored = f.Room.collabDraftRules('room', template.id);
  assert.deepEqual(plain(stored), { selfCallDepth: { scout: false, inspector: '9007199254740997' } });
  assert.equal(f.calls.length, 1, 'draft rules save without mounting');
  openRules();
  assert.equal(depth('builder').value, '4');
  assert.equal(depth('inspector').value, '9007199254740997');
  change('scout', '');
  assert.equal(depth('scout').value, '2');
  await submit(f.dialog());
  assert.deepEqual(plain(f.Room.collabDraftRules('room', template.id)), { selfCallDepth: { inspector: '9007199254740997' } });
  const roles = template.roles.map(role => role.id === 'inspector' ? { ...role, kind: 'reviewer' } : role);
  assert.deepEqual(plain(f.W.collabRuleOverrides({ ...template, roles }, stored)), { selfCallDepth: { scout: false } });
  assert.deepEqual(plain(f.W.collabRuleOverrides({ ...template, engine: 'swarm' }, stored)), {});
});

test('copying a built-in template creates a new template and leaves the original untouched', async () => {
  const f = fixture({ handle: ({ path, method, body }) => {
    if (path === '/collaborations' && method === 'POST') return { id: 'collab_copy', ...collabData(plain(body)), builtin: false, customized: false };
  } });
  await f.W.load();
  f.W.openCollabLibrary();
  const card = withClass(f.dialog(), 'wf-library-card').find(node => textOf(node).includes('军师点头再动手'));
  button(card, '复制').click();
  const dialog = f.dialog();
  assert.match(textOf(dialog), /复制协作模板/);
  assert.equal(button(dialog, '恢复默认'), undefined);
  assert.equal(labeled(dialog, '名称', 'input').value, '军师点头再动手（副本）');
  await submit(dialog);
  const writes = f.calls.filter(call => call.method !== 'GET');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, '/collaborations');
  assert.equal(writes[0].method, 'POST');
  assert.equal(writes[0].body.nameEn, 'Scout, aim, fire! (copy)');
  assert.deepEqual(writes[0].body.roles.map(role => role.id), ['commander', 'scout', 'designer', 'builder', 'inspector']);
  assert.equal(builtins[1].name, '军师点头再动手');
});

test('editing, adding and ordering seats sends only the schema fields and reset uses its dedicated body', async () => {
  const f = fixture({ handle: ({ path, method, body, data }) => {
    if (path === '/collaborations/' + builtins[0].id && method === 'PATCH') {
      const updated = body.resetBuiltin ? builtins[0] : { id: builtins[0].id, ...collabData(plain(body)), builtin: true, customized: true };
      data.collaborations[0] = updated;
      return updated;
    }
  } });
  await f.W.load();
  f.W.openCollabLibrary();
  const dialog = f.dialog();
  button(dialog, '编辑').click();
  const texts = [
    ['名称', 'input', '新名字'], ['英文名称', 'input', 'New template'],
    ['简介', 'textarea', '新简介'], ['英文简介', 'textarea', 'Template summary'],
    ['作者', 'input', 'Starport'], ['许可证', 'input', 'Apache-2.0'], ['版本', 'input', '2.3.4']
  ];
  for (const [label, tag, value] of texts) {
    const control = labeled(dialog, label, tag);
    if (tag === 'input') assert.equal(control.getAttribute('type'), 'text');
    inputValue(control, value);
  }
  button(dialog, '添加位置').click();
  const roles = walk(dialog).filter(node => node.classList.contains('collab-role-editor'));
  const title = controls(roles[2], 'strong')[0];
  assert.equal(title.textContent, 'seat_1');
  inputValue(labeled(roles[2], '位置名称', 'input'), '新的执行位');
  assert.equal(title.textContent, '新的执行位');
  assert.equal(withClass(roles[2], 'sp-mono')[0].textContent, 'seat_1');
  assert.equal(roles[2].classList.contains('wf-library-card'), false);
  inputValue(labeled(roles[2], '位置英文名称', 'input'), 'New worker');
  inputValue(labeled(roles[2], '位置提示词', 'textarea'), '完成任务');
  const change = (field, value) => field.onchange({ target: { value } });
  change(labeled(roles[2], '位置类型', 'select'), 'worker');
  change(labeled(roles[2], '可见性', 'select'), 'isolated');
  change(labeled(roles[2], '权限建议', 'select'), 'readonly');
  const required = controls(roles[2], 'input').find(node => node.getAttribute('type') === 'checkbox');
  required.onchange({ target: { checked: false } });
  button(roles[2], '上移位置').click();
  button(dialog, '添加连线').click();
  const links = walk(dialog).filter(node => node.classList.contains('collab-link-edit'));
  change(labeled(links[1], '终点', 'select'), 'seat_1');
  change(labeled(links[1], '连线动作', 'select'), 'collect');
  change(labeled(dialog, '收口位置', 'select'), 'erwin');
  inputValue(labeled(dialog, '调用上限', 'input'), '7');
  for (const flag of ['列出分歧', '要求验收结论']) {
    const label = controls(dialog, 'label').find(node => textOf(node).includes(flag));
    controls(label, 'input')[0].onchange({ target: { checked: true } });
  }
  await submit(dialog);
  const edited = f.calls.find(request => request.method === 'PATCH').body;
  const { id, builtin, customized, ...definition } = builtins[0];
  assert.deepEqual(edited, {
    ...definition,
    name: '新名字', nameEn: 'New template', description: '新简介', descriptionEn: 'Template summary',
    author: 'Starport', license: 'Apache-2.0', version: '2.3.4',
    roles: [definition.roles[0], { id: 'seat_1', name: '新的执行位', nameEn: 'New worker', kind: 'worker',
      required: false, prompt: '完成任务', visibility: 'isolated', accessHint: 'readonly' }, definition.roles[1]],
    links: [...definition.links, { from: 'erwin', to: 'seat_1', action: 'collect' }],
    policy: { ...definition.policy, maxCalls: 7 },
    result: { synthesizer: 'erwin', includeDissents: true, requireVerdict: true }
  });
  button(dialog, '编辑').click();
  assert.ok(button(dialog, '恢复默认').classList.contains('sp-btn-ghost'));
  button(dialog, '恢复默认').click();
  await submit(dialog);
  assert.deepEqual(f.calls.filter(request => request.method === 'PATCH').at(-1).body, { resetBuiltin: true });
});

test('custom deletion confirms affected conversations and never offers deletion for built-ins', async () => {
  const custom = { ...builtins[3], id: 'custom', builtin: false };
  const f = fixture({ collabMounts: [{ chatId: 'chat', collabId: custom.id }] });
  f.data.collaborations.push(custom);
  await f.W.load();
  f.W.openCollabLibrary();
  const dialog = f.dialog();
  assert.equal(controls(dialog, 'button').filter(node => node.textContent === '删除').length, 1);
  const remove = button(dialog, '删除');
  assert.ok(remove.classList.contains('danger-text'));
  remove.click();
  assert.match(textOf(dialog), /模块 E \/ 项目对话/);
  assert.equal(f.calls.some(request => request.method === 'DELETE'), false);
  await submit(dialog);
  assert.deepEqual(f.calls.find(request => request.method === 'DELETE'), { path: '/collaborations/custom', method: 'DELETE' });
});

test('draft seats inherit global choices and edit inline without creating a chat', async () => {
  const collabId = 'builtin_review';
  const f = fixture({ chatId: 'draft', inheritance: true, remembered: { default: { [collabId]: {
    assignments: { reviewer_1: 'a' }, seatGears: { reviewer_1: { mode: 'preset', gearId: 'obsolete' } }
  } } } });
  for (const person of f.data.companions) person.gears = [{ id: 'main', name: '常用模型', model: 'test' }];
  let saves = 0;
  f.W.ensureChat = async () => { saves++; return f.state.chat = f.state.chats[0]; };
  await f.W.load();
  let section = f.W.collabSection(null, null);
  const rows = withClass(section, 'collab-architecture-select');
  assert.deepEqual(rows.map(row => row.getAttribute('title')), builtins.map(template => template.name));
  rows[4].click();
  section = f.W.collabSection(null, null);
  const seats = withClass(section, 'collab-sidebar-seat');
  assert.deepEqual(seats.map(seat => seat.dataset.roleId), ['author', 'reviewer_1', 'reviewer_2']);
  assert.match(textOf(seats[1]), /甲.*常用模型/);
  assert.equal(f.W.collabTarget(collabId, null, null).seatGears.reviewer_1.gearId, 'main');
  withClass(seats[0], 'collab-seat-picker')[0].click();
  let picker = withClass(f.body, 'collab-seat-popover')[0];
  assert.ok(pickerRow(picker, '留空'));
  pickerRow(picker, '留空').click();
  withClass(seats[1], 'collab-seat-picker')[0].click();
  picker = withClass(f.body, 'collab-seat-popover')[0];
  assert.equal(pickerRow(picker, '留空'), undefined);
  const next = pickerRow(picker, '乙');
  assert.ok(walk(next).some(node => node.getAttribute('src')?.includes('b.webp')));
  await next.click();
  await settle();
  assert.deepEqual(f.calls.find(request => request.method === 'PUT'), {
    path: '/workbench/collab-preferences/builtin_review', method: 'PUT',
    body: { projectId: null, assignments: { reviewer_1: 'b' } }
  });
  withClass(section, 'collab-architecture-select').find(node => node.parentElement.getAttribute('data-collab-id') === collabId).click();
  assert.equal(JSON.parse(f.values.get('starport-room-ui')).collabMode['draft:'], collabId);
  assert.equal(button(f.W.collabSection(null, null), '选用'), undefined);
  assert.equal(saves, 0);
  assert.equal(f.dialog(), undefined);
});

test('the mount dialog clears stale tuning and submits a new partner’s same-ID preset when chosen', async () => {
  const preset = { mode: 'preset', gearId: 'review' };
  for (const selectPreset of [false, true]) {
    const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_all_hands', active: true,
      assignments: { inspector: 'a' }, seatGears: { inspector: preset }, blockers: [] };
    const f = fixture({ collabMounts: [mount] });
    f.data.companions[0].gears = [{ id: 'review', name: '甲的审阅档', model: 'gpt-6.2-astra' }];
    f.data.companions[1].gears = [{ id: 'review', name: '乙的审阅档', model: 'claude-sonnet-4-6' }];
    await f.W.load();
    f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
    const dialog = f.dialog();
    const seat = withClass(dialog, 'collab-dialog-seat').find(node => textOf(node).includes('甲的审阅档'));
    withClass(seat, 'wf-companion-trigger')[0].click();
    const replacement = walk(dialog).find(node => node.getAttribute('role') === 'option' && textOf(node).includes('乙'));
    await replacement.click();
    assert.match(textOf(seat), /乙的审阅档/);
    assert.doesNotMatch(textOf(seat), /甲的审阅档/);
    if (selectPreset) {
      withClass(seat, 'collab-gear-button')[0].click();
      const option = withClass(seat, 'collab-gear-option').find(node => textOf(node).includes('乙的审阅档'));
      await option.click();
    }
    await submit(dialog);
    const patch = f.calls.find(req => req.method === 'PATCH' && req.path === '/collab-mounts/cm');
    assert.deepEqual(patch.body.assignments, { inspector: 'b' });
    assert.deepEqual(patch.body.expectedAssignments, { inspector: 'a' });
    assert.deepEqual(patch.body.seatGears, { inspector: preset });
  }
});

test('sidebar rows show assigned portraits in template seat order and ignore a removed role', async () => {
  const collabId = 'builtin_all_hands';
  const mount = { id: 'cm', chatId: 'chat', collabId, active: true,
    assignments: { inspector: 'b', auditor: 'former', commander: 'a', builder: 'a' },
    overrides: { isolated: true }, blockers: [] };
  const f = fixture({ collabMounts: [mount] });
  f.data.companions.push({ id: 'former', name: '旧审计', provider: 'codex' });
  await f.W.load();
  f.W.selectSidebarCollab(collabId);
  const section = f.W.collabSection('chat', 'room');
  const seats = withClass(section, 'collab-sidebar-seat');
  assert.deepEqual(seats.map(seat => seat.dataset.roleId), ['commander', 'scout', 'designer', 'builder', 'inspector']);
  assert.deepEqual(walk(section).filter(node => node.getAttribute('src')).map(node => new URL(node.getAttribute('src'), 'http://starport').searchParams.get('name')), ['a.webp', 'a.webp', 'b.webp']);
  assert.deepEqual(seats.filter(seat => withClass(seat, 'collab-seat-optional').length).map(seat => seat.dataset.roleId), ['scout', 'designer', 'inspector']);
  assert.equal(withClass(section, 'collab-seat-isolated').length, seats.length);
  assert.equal(withClass(section, 'collab-seat-isolated')[0].getAttribute('title'), '独立隔离');
  assert.equal(withClass(section, 'collab-seat-shared').length, 0);
  assert.equal(withClass(section, 'collab-seat-duty').length, 0);
  const vacant = seats.find(seat => seat.dataset.roleId === 'scout');
  const duty = withClass(vacant, 'collab-seat-name')[0].getAttribute('title');
  assert.ok(duty && duty !== '侦察与调研');
  assert.equal(withClass(vacant, 'collab-gear-button')[0].disabled, true);
  assert.doesNotMatch(textOf(section), /旧审计/);
  const summary = f.W.collabParticipants(f.W.collabTarget(collabId, 'chat', 'room'));
  assert.deepEqual(plain(summary.people.map(person => person.id)), ['a', 'b']);
  assert.match(summary.details, /总指挥 · 甲[\s\S]*侦察与调研 · 留空[\s\S]*核心执行 · 甲[\s\S]*副脑.* · 乙/);
  assert.doesNotMatch(summary.details, /旧审计/);
});

test('mounted seats surface blockers and allow tuning during a run', async () => {
  const collabId = 'builtin_erwin_levi';
  const mount = { id: 'cm', chatId: 'chat', collabId, active: true,
    assignments: { erwin: 'a' }, blockers: [] };
  const f = fixture({ collabMounts: [mount], inheritance: true });
  await f.W.load();
  f.Room.setCollabMode('chat', collabId);
  assert.match(f.W.collabTarget(collabId, 'chat', 'room').blockers.join(' '), /甲.*选择模型.*里维/);
  let section = f.W.collabSection('chat', 'room');
  assert.ok(walk(section).some(node => node.getAttribute('src')?.includes('a.webp')));
  assert.ok(withClass(section, 'collab-seat-picker').some(node => node.classList.contains('vacant')));
  assert.equal(withClass(section, 'collab-architecture-in-use').length, 0);
  assert.equal(withClass(section, 'collab-current-status').length, 0);
  mount.runningId = 'run';
  f.data.running.push({ id: 'run', chatId: mount.chatId, mountId: mount.id, kind: 'collab', started: new Date().toISOString() });
  section = f.W.collabSection('chat', 'room');
  const row = withClass(section, 'collab-architecture-row').find(node => node.dataset.collabId === collabId);
  const select = withClass(row, 'collab-architecture-select')[0];
  assert.equal(textOf(select).trim(), '艾尔文和里维');
  assert.equal(select.children.length, 1);
  assert.equal(withClass(row, 'collab-architecture-time').length, 1);
  assert.equal(withClass(section, 'collab-architecture-in-use').length, 0);
  assert.ok(withClass(section, 'collab-seat-picker').every(node => !node.disabled));
  assert.ok(withClass(section, 'collab-gear-button').filter(node => !node.classList.contains('unconfigured')).every(node => !node.disabled));
  assert.equal(button(section, '停止'), undefined);
  button(section, '规则 ⚙').click();
  assert.equal(withClass(f.dialog(), 'collab-rule-fields')[0].disabled, false);
  assert.equal(button(f.dialog(), '保存').disabled, false);
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
  assert.equal(button(f.dialog(), '卸下').disabled, true);
  assert.equal(button(f.dialog(), '保存').disabled, false);
});

test('composer selects collaboration templates and chat with per-chat persistence', async () => {
  const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, blockers: [],
    assignments: { erwin: 'a', levi: 'b' } };
  const f = fixture({ inheritance: true, collabMounts: [mount], prefs: { collabMode: { chat: true } },
    remembered: { default: { builtin_review: { assignments: { reviewer_1: 'b' } } } },
    mounts: [{ id: 'm1', chatId: 'chat', workflowId: 'wf' }] });
  for (const person of f.data.companions) person.gears = [{ id: 'main', name: 'Model', model: 'test' }];
  const routed = [];
  f.W.dispatch = async (...args) => { routed.push(['dispatch', ...args]); };
  f.W.runCollab = async (...args) => { routed.push(['collab', ...args]); };
  f.W.ensureChat = async () => f.state.chat;
  await f.W.load();
  assert.equal(f.Room.selectedCollabMount('chat').mountId, 'cm');
  assert.equal(JSON.parse(f.values.get('starport-room-ui')).collabMode.chat, 'builtin_erwin_levi');
  const select = name => {
    const [trigger] = withClass(f.body, 'room-mode-trigger');
    assert.equal(trigger.getAttribute('aria-haspopup'), 'listbox');
    trigger.click();
    const [list] = withClass(f.body, 'room-mode-popover');
    const options = walk(list).filter(row => row.getAttribute('role') === 'option');
    assert.equal(options.length, 8);
    assert.ok(options.some(row => textOf(row).includes('新建协作架构')));
    assert.doesNotMatch(textOf(list), /常规工作流|备用工作流/);
    options.find(row => textOf(row).includes(name)).click();
    assert.equal(f.context.document.activeElement, f.prompt);
  };
  f.Room.setCollabMode('chat', false);
  f.prompt.value = '好的';
  assert.equal(f.Room.routeSend(), false);
  select('艾尔文和里维');
  assert.equal(f.Room.routeSend(), true);
  await settle();
  select('你们互相检查一下');
  assert.equal(f.Room.selectedCollabMount('chat').mountId, undefined);
  assert.equal(f.Room.routeSend(), true);
  await settle();
  assert.deepEqual(plain(routed), [
    ['collab', 'chat', '好的', { fromComposer: true, collabId: 'builtin_erwin_levi', snapshot: { original: '好的', attachmentIds: [] } }],
    ['collab', 'chat', '好的', { fromComposer: true, collabId: 'builtin_review', snapshot: { original: '好的', attachmentIds: [] } }]
  ]);
  f.prompt.value = '@甲 调研';
  f.Room.setCollabMode('chat', 'builtin_review');
  assert.equal(withClass(f.body, 'room-mode-trigger').length, 0);
  assert.equal(f.Room.routeSend(), true);
  await settle();
  assert.equal(routed.at(-1)[0], 'dispatch');
  f.prompt.value = '@主模型 调研';
  f.Room.setCollabMode('chat', 'builtin_review');
  assert.equal(f.Room.routeSend(), false);
  await settle();
  f.prompt.value = '继续';
  f.Room.setCollabMode('chat', 'builtin_review');
  assert.equal(f.Room.selectedCollabMount('other'), null);
  select('对话');
  assert.equal(f.Room.routeSend(), false);
  assert.deepEqual(JSON.parse(f.values.get('starport-room-ui')).collabMode, {});
});

test('stale composer architecture choices leave the send mode and sidebar alone', async t => {
  for (const reason of ['failed workflow reload', 'pending chat switch', 'changed chat', 'changed draft project']) {
    await t.test(reason, async () => {
      let fail = false;
      const draft = reason === 'changed draft project';
      const f = fixture({ inheritance: true, chatId: draft ? 'draft' : 'chat', handle: ({ path }) => {
        if (fail && path.startsWith('/workflows/state')) throw new Error('没有这个接口 (404)');
      } });
      await f.W.load();
      f.Room.setCollabMode(f.state.chat?.id, false);
      f.W.selectSidebarCollab('builtin_review');
      withClass(f.body, 'room-mode-trigger')[0].click();
      const [menu] = withClass(f.body, 'room-mode-popover');
      const choice = walk(menu).find(node => node.dataset.choiceId === 'builtin_erwin_levi');

      if (reason === 'failed workflow reload') {
        fail = true;
        await f.W.load();
        assert.equal(f.W.status, 'unavailable');
      }
      if (reason === 'pending chat switch') f.state.openingChat = 1;
      if (reason === 'changed chat') f.state.chat = f.state.chats[1];
      if (draft) f.state.draftGroup = 'room';

      choice.click();
      assert.deepEqual(JSON.parse(f.values.get('starport-room-ui')).collabMode, {});
      assert.equal(f.W.sidebarCollabId(), 'builtin_review');
      assert.equal(f.context.document.getElementById('agent-desks-panel').hidden, true);
      assert.notEqual(f.context.document.activeElement, f.prompt);
    });
  }
});

test('sending in collaboration mode while companions work queues the draft instead of stopping them', async () => {
  const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, blockers: [], runningId: 'run-1', assignments: { erwin: 'a', levi: 'b' } };
  const f = fixture({ collabMounts: [mount], prefs: { collabMode: { chat: 'cm' } } });
  const queued = [], started = [];
  await f.W.load();
  f.W.queueCollab = async (...args) => { queued.push(args); };
  for (const person of f.data.companions) person.gears = [{ id: 'main', name: 'Model', model: 'test' }];
  f.W.ensureChat = async () => f.state.chat;
  f.W.runCollab = async (...args) => { started.push(args); };
  f.prompt.value = '等他们做完再做这个';
  assert.equal(f.Room.routeSend(), true);
  await settle();
  assert.deepEqual(plain(queued), [['chat', { mountId: 'cm' }, '等他们做完再做这个', { fromComposer: true, snapshot: { original: '等他们做完再做这个', attachmentIds: [] } }]]);
  assert.deepEqual(started, []);
  assert.equal(f.notices.length, 0);
  // A chat run in the same conversation makes a collaboration message wait too.
  mount.runningId = null;
  f.state.run = { id: 'chat-run', inputMode: 'queue' };
  f.prompt.value = '排队等聊天跑完';
  assert.equal(f.Room.routeSend(), true);
  await settle();
  assert.equal(queued.length, 2);
  assert.match(queued[1][2], /排队等聊天跑完/);
  // Nothing is running any more: the message starts the collaboration itself.
  f.state.run = null;
  f.prompt.value = '现在直接跑';
  assert.equal(f.Room.routeSend(), true);
  await settle();
  assert.deepEqual(plain(started), [['chat', '现在直接跑', { fromComposer: true, mountId: 'cm', snapshot: { original: '现在直接跑', attachmentIds: [] } }]]);
});

test('a queued collaboration draft carries its seat, attachments and quote and clears the composer', async () => {
  const f = fixture({
    collabMounts: [{ id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, blockers: [] }],
    handle: ({ path }) => path === '/chats/chat/queue'
      ? { queued: { id: 'queued' }, queue: [{ id: 'queued', state: 'queued', revision: 0, content: 'chat: 视频链接', details: { collab: { mountId: 'cm' } } }], queueVersion: 1 }
      : undefined
  });
  await f.W.load();
  f.prompt.value = '视频链接';
  f.context.StarportComposer = {
    beforeSend: async text => f.events.push(['videos', text]),
    ids: () => ['attachment'],
    consume: (...args) => f.events.push(['consume', ...args])
  };
  f.context.StarportLatexDock = {
    withQuote: (id, text) => id + ': ' + text,
    sent: id => f.events.push(['quote', id])
  };
  f.state.queue = [];
  f.state.queueVersion = 0;
  await f.W.queueCollab('chat', 'cm', '视频链接');
  const req = f.calls.find(request => request.method === 'POST');
  assert.equal(req.path, '/chats/chat/queue');
  assert.equal(req.body.text, 'chat: 视频链接');
  assert.deepEqual(req.body.collab, { mountId: 'cm' });
  assert.deepEqual(req.body.attachments, ['attachment']);
  assert.equal(typeof req.body.clientId, 'string');
  assert.equal(f.prompt.value, '');
  assert.equal(f.state.queue.length, 1);
  assert.equal(f.state.queueVersion, 1);
  assert.deepEqual(plain(f.events), [
    ['videos', '视频链接'], ['quote', 'chat'], ['consume', ['attachment'], 'chat'], ['clear', 'chat', '视频链接'],
    'input', 'render'
  ]);
});

test('collaboration sends prepared attachments and quoted text and updates the composer and run card', async () => {
  const user = { id: 'user' }, message = { id: 'message' };
  const f = fixture({
    collabMounts: [
      { id: 'first', chatId: 'chat', collabId: 'builtin_erwin_levi' },
      { id: 'selected', chatId: 'chat', collabId: 'builtin_review' }
    ],
    handle: ({ path }) => {
      if (path === '/chats/chat/collab/run') return { run: 'run', user, message };
      if (path === '/collab-mounts/selected/run') throw new Error('没有这个接口');
    }
  });
  await f.W.load();
  f.prompt.value = '视频链接';
  f.context.StarportComposer = {
    beforeSend: async text => f.events.push(['videos', text]),
    ids: () => ['attachment'],
    consume: (...args) => f.events.push(['consume', ...args])
  };
  f.context.StarportLatexDock = {
    withQuote: (id, text) => id + ': ' + text,
    sent: id => f.events.push(['quote', id])
  };
  await f.W.runCollabMount('selected', f.prompt.value);
  const req = f.calls.find(request => request.method === 'POST');
  assert.equal(req.path, '/chats/chat/collab/run');
  const { requestId, ...payload } = req.body;
  assert.match(requestId, /^[\w-]{1,120}$/);
  assert.deepEqual(payload, { text: 'chat: 视频链接', mountId: 'selected', attachments: ['attachment'] });
  assert.deepEqual(f.state.messages, [user, message]);
  assert.equal(f.prompt.value, '');
  assert.deepEqual(plain(f.events), [
    ['videos', '视频链接'], ['quote', 'chat'], ['consume', ['attachment'], 'chat'], ['clear', 'chat', '视频链接'],
    'input', 'render', 'refresh'
  ]);
  f.context.StarportComposer.beforeSend = async () => { f.state.chat = f.state.chats[1]; };
  await assert.rejects(f.W.runCollab('chat', '下一条'), /草稿已保留/);
  assert.equal(f.calls.filter(request => request.method === 'POST').length, 1);
  f.state.chat = f.state.chats[0];
  f.prompt.value = '保留这一条';
  f.context.StarportComposer.beforeSend = async () => { throw { cancelled: true }; };
  await f.W.runCollab('chat', f.prompt.value);
  assert.equal(f.prompt.value, '保留这一条');
  assert.equal(f.calls.filter(request => request.method === 'POST').length, 1);
});

test('a successful council renders a collaboration card even when one seat fails', async () => {
  const f = fixture({ language: 'en' });
  await f.W.load();
  const run = { id: 'run', kind: 'collab', trigger: 'collab', collabEngine: 'council', collabId: 'builtin_council',
    collabName: builtins[3].name, status: 'done', steps: [
      { key: 'a', companionId: 'a', companionName: '甲', status: 'failed' },
      { key: 'b', companionId: 'b', companionName: '乙', status: 'done', output: 'Final synthesis' }
    ] };
  const msg = { created: '2026-11-29T12:00:00Z', details: { workflowRun: run } };
  const header = f.W.cardHeader(msg);
  assert.match(textOf(header), /Collaboration/);
  assert.match(walk(header).find(node => node.classList.contains('room-icon')).innerHTML, /circle/);
  const card = f.W.renderCard(msg);
  assert.equal(card.classList.contains('failed-run'), false);
  assert.match(textOf(card), /Collaboration · Let's talk it through/);
  assert.match(textOf(walk(card).find(node => node.classList.contains('wf-card-summary'))), /Final synthesis/);
  Object.assign(run.steps[0], { roleId: 'a', label: '观点席', gearName: '默认档' });
  Object.assign(run.steps[1], { companionId: 'a', roleId: 'b', label: '汇总席', gearName: '审阅档' });
  const chips = walk(f.W.renderCard(msg)).filter(node => node.classList.contains('wf-chip'));
  assert.equal(chips.length, 1);
  assert.match(chips[0].getAttribute('title'), /观点席[\s\S]*汇总席 · 审阅档/);
  run.status = 'failed';
  assert.equal(f.W.renderCard(msg).classList.contains('failed-run'), true);
});

test('a council process groups independent drafts, peer reviews and synthesis with average ranks', async () => {
  const f = fixture({ language: 'en' });
  await f.W.load();
  const stages = ['第 1 阶段 · 独立初稿', '第 2 阶段 · 匿名互评', '第 3 阶段 · 综合定稿'];
  const run = { id: 'ranked', kind: 'collab', collabEngine: 'council', status: 'done',
    councilRanking: [{ label: 'A', average: 1.5, reviews: 2 }, { label: 'B', average: 1.5, reviews: 2 }],
    steps: stages.map((stageName, index) => ({
      key: 'step-' + index, order: index + 1, stageName, companionId: 'seat', companionName: 'Partner',
      status: 'done', output: 'Output ' + index
    })) };
  const card = f.W.renderCard({ id: 'card', details: { workflowRun: run } });
  const groups = withClass(card, 'wf-council-stage').map(textOf);
  assert.equal(groups.length, 3);
  assert.match(groups[0], /Stage 1 · Independent drafts/);
  assert.match(groups[1], /Stage 2 · Anonymous peer review/);
  assert.match(groups[1], /Average rank by answer: Answer A · 1.5 \/ Answer B · 1.5 \(valid ballots: 2\)/);
  assert.match(groups[2], /Stage 3 · Synthesis/);
});

test('a call inside a collaboration wears the collaboration on its own card', async () => {
  const f = fixture({ language: 'en' });
  await f.W.load();
  const run = { id: 'call', kind: 'call', trigger: 'call', collabRunId: 'root', collabId: 'builtin_erwin_levi',
    collabName: builtins[0].name, title: 'Gemini 调用 ChatGPT', status: 'done', steps: [] };
  const msg = { created: '2026-11-29T12:00:00Z', details: { workflowRun: run } };
  assert.match(textOf(f.W.cardHeader(msg)), /Collaboration/);
  assert.match(textOf(f.W.renderCard(msg)), /Collaboration · Erwin & Levi/);
  assert.match(textOf(f.W.renderCard(msg)), /Gemini 调用 ChatGPT/);

  // A call recorded before the name was stored on it reads the lead's card, even with other
  // messages in between.
  run.collabId = '';
  run.collabName = '';
  f.state.messages.push({ details: { workflowRun: { id: 'root', kind: 'collab', collabId: 'builtin_erwin_levi',
    collabName: builtins[0].name } } });
  assert.match(textOf(f.W.renderCard(msg)), /Collaboration · Erwin & Levi/);

  // A different collaboration keeps its own name; the first one is not hard-coded.
  run.collabName = '自主协作';
  run.title = '甲 调用 乙';
  const custom = textOf(f.W.renderCard(msg));
  assert.match(custom, /自主协作/);
  assert.doesNotMatch(custom, /Erwin & Levi/);

  // A plain call outside any collaboration stays a call.
  const plain = { ...run, id: 'plain', collabRunId: null, collabId: '', collabName: '' };
  const plainMessage = { ...msg, details: { workflowRun: plain } };
  assert.equal(f.W.cardHeader(plainMessage), null);
  assert.match(textOf(f.W.renderCard(plainMessage)), /甲 调用 乙/);
});

test('the right pane drops the old room overview and loads collaboration UI before the room module', () => {
  const room = readPublic('agents-room.js');
  const panel = room.slice(room.indexOf('function renderPanel()'), room.indexOf('const collabModeKey'));
  assert.match(panel, /replaceChildren\(W.collabSection\(chatId, groupId\)\)/);
  assert.doesNotMatch(panel, /room-head|room-folders-section|个人工作台/);
  assert.match(room, /roomBtn\.textContent = tr\('协作'\)/);
  assert.doesNotMatch(room, /collabMountsFor\(chatId\)\.length/);
  assert.match(readPublic('index.html'), /workflow-mount\.js[^<]+<\/script>\s*<script defer src="\/collab-ui\.js"/);
  assert.match(readPublic('app-start.js'), /collab-templates-btn[^\n]+openCollabLibrary/);
});

test('a template created from the mount dialog is selectable and detach returns to chat mode', async () => {
  const f = fixture({
    collabMounts: [{ id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, assignments: {}, blockers: [] }],
    handle: ({ path, method, body, data }) => {
      if (path === '/collaborations' && method === 'POST') {
        const template = { id: 'custom', ...collabData(plain(body)) };
        data.collaborations.push(template);
        return template;
      }

    }
  });
  await f.W.load();
  f.W.openCollabMount({ chatId: 'chat' });
  const dialog = f.dialog();
  assert.equal(labeled(dialog, '协作模板', 'select').value, 'builtin_all_hands');
  labeled(dialog, '协作模板', 'select').onchange({ target: { value: '__new__' } });
  inputValue(labeled(dialog, '名称', 'input'), '自主协作');
  controls(dialog, 'textarea').slice(2).forEach(input => inputValue(input, '完成分内任务'));
  await submit(dialog);
  const create = f.calls.find(request => request.method === 'POST');
  assert.equal(create.path, '/collaborations');
  assert.equal(create.body.name, '自主协作');
  assert.equal(labeled(dialog, '协作模板', 'select').value, 'custom');
  await submit(dialog);
  const rows = withClass(f.W.collabSection('chat', 'room'), 'collab-architecture-select');
  assert.ok(rows.some(row => row.getAttribute('title') === '自主协作'));
  assert.equal(f.W.collabMountFor('chat').collabId, 'builtin_erwin_levi');
  assert.equal(f.W.collabMountsFor('chat')[1].collabId, 'custom');
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
  await submit(dialog);
  assert.equal(f.calls.find(req => req.method === 'PATCH').path, '/collab-mounts/cm');
  f.Room.setCollabMode('chat', 'custom');
  assert.equal(f.Room.selectedCollabMount('chat').collabId, 'custom');
  f.W.openCollabMount({ chatId: 'chat', collabId: 'custom' });
  button(dialog, '卸下').click();
  assert.match(textOf(dialog), /将从「项目对话」卸下当前协作架构/);
  await submit(dialog);
  assert.equal(f.W.collabMountsFor('chat').length, 1);
  assert.equal(f.Room.selectedCollabMount('chat'), null);
  assert.equal(f.Room.routeSend(), false);
});


for (const language of ['zh', 'en']) {
  test(`mount dialog distinguishes add from edit and orders the sections in ${language}`, async () => {
    const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true };
    const f = fixture({ language, collabMounts: [mount] });
    await f.W.load();
    const translated = translation(f, language);
    for (const [entry, title, submitLabel] of [
      [{ collabId: 'builtin_all_hands' }, '添加协作架构', '添加'],
      [{ mountId: 'cm' }, '座位与设置', '保存']
    ]) {
      f.W.openCollabMount({ chatId: 'chat', ...entry });
      const dialog = f.dialog();
      assert.ok(textOf(dialog).includes(translated(title)));
      assert.equal(dialog.querySelector('.dialog-footer [type=submit]').textContent, translated(submitLabel));
      const sectionOrder = ['template-toolbar-row', 'collab-mount-summary', 'wf-seat-stage', 'collab-core-options',
        'collab-policy-details', 'room-check'];
      const sections = walk(dialog).filter(node => sectionOrder.some(name => node.classList.contains(name)));
      assert.deepEqual(sections.map(node => sectionOrder.find(name => node.classList.contains(name))), sectionOrder);
      assert.ok(textOf(sections[3]).includes(translated('合作方式')));
    }
  });
}

test('legacy backend falls back for first mount, edit, pause, enable and detach', async () => {
  const legacy = '/chats/chat/collab';
  const f = fixture({ handle: ({ path, method, body, data }) => {
    if (path === '/chats/chat/collabs' || path.startsWith('/collab-mounts/')) {
      throw new Error(method === 'PATCH' ? '请求失败 (404)' : '没有这个接口');
    }
    if (path === legacy && method === 'PUT') {
      const mount = { id: 'cm', chatId: 'chat', ...plain(body) };
      data.collabMounts = [mount];
      return mount;
    }
    if (path === legacy && method === 'DELETE') {
      data.collabMounts = [];
      return { ok: true };
    }
  } });
  await f.W.load();
  f.W.openCollabMount({ chatId: 'chat', collabId: 'builtin_all_hands' });
  const dialog = f.dialog();
  await submit(dialog);
  const payload = {
    collabId: 'builtin_all_hands', assignments: { commander: null, scout: null, designer: null, builder: null, inspector: null },
    active: true, overrides: {}
  };
  assert.deepEqual(f.calls.filter(call => call.method !== 'GET'), [
    { method: 'POST', path: '/chats/chat/collabs', body: payload },
    { method: 'PUT', path: legacy, body: payload }
  ]);
  assert.equal(f.Room.selectedCollabMount('chat').id, 'cm');
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
  await submit(dialog);
  assert.deepEqual(f.calls.filter(call => call.method !== 'GET').slice(-2), [
    { method: 'PATCH', path: '/collab-mounts/cm', body: {} },
    { method: 'PUT', path: legacy, body: payload }
  ]);
  const setActive = async active => {
    f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
    const toggle = controls(dialog, 'label').find(label => textOf(label).includes('启用此协作架构'));
    controls(toggle, 'input')[0].onchange({ target: { checked: active } });
    await submit(dialog);
  };
  await setActive(false);
  assert.deepEqual(f.calls.filter(call => call.method !== 'GET').slice(-2), [
    { method: 'PATCH', path: '/collab-mounts/cm', body: { active: false } },
    { method: 'PUT', path: legacy, body: { ...payload, active: false } }
  ]);
  await setActive(true);
  assert.equal(f.W.collabMount('cm').active, true);
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
  button(dialog, '卸下').click();
  await submit(dialog);
  assert.deepEqual(f.calls.filter(call => call.method === 'DELETE'), [
    { method: 'DELETE', path: '/collab-mounts/cm' }, { method: 'DELETE', path: legacy }
  ]);
  assert.equal(f.W.collabMountsFor('chat').length, 0);
  assert.deepEqual(f.notices, []);
});

test('legacy backend keeps the existing mount and explains how to add a second one', async () => {
  for (const language of ['zh', 'en']) {
    const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true };
    const f = fixture({ language, collabMounts: [mount], handle: ({ path }) => {
      if (path === '/chats/chat/collabs') throw new Error('没有这个接口');
    } });
    await f.W.load();
    f.W.openCollabMount({ chatId: 'chat', collabId: 'builtin_all_hands' });
    await submit(f.dialog());
    assert.deepEqual(f.data.collabMounts, [mount]);
    assert.equal(f.calls.some(call => call.method === 'PUT'), false);
    assert.equal(f.dialog().open, true);
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0], language === 'en' ? /finish, then restart Starport/ : /等当前任务结束后重启星港/);
    assert.doesNotMatch(f.notices[0], /没有这个接口|Endpoint not found/);
  }
});

test('composer keeps the mode picker and mention routing outside the form at every width', async () => {
  const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_review', active: true, blockers: [] };
  const f = fixture({ collabMounts: [mount] });
  f.data.companions = [{ id: 'partner', name: 'Pilot', provider: 'codex' }];
  f.data.rooms.room = ['partner'];
  await f.W.load();
  for (const width of [1280, 360]) {
    f.context.window.innerWidth = width;
    f.prompt.value = '';
    f.Room.setCollabMode('chat', 'cm');
    assert.equal(withClass(f.bottom, 'room-mode-trigger').length, 1);
    f.prompt.value = '@Pilot ';
    f.Room.setCollabMode('chat', 'cm');
    const avatars = withClass(f.bottom, 'composer-avatars')[0];
    assert.equal(avatars.getAttribute('aria-label'), 'Pilot');
    assert.equal(withClass(avatars, 'room-avatar').length, 1);
    assert.equal(withClass(f.bottom, 'room-mode-trigger').length, 0);
    assert.equal(withClass(f.body, 'room-composer-avatars').length, 0);
  }
});

test('switching to a different collaboration while a run is active queues by template', async () => {
  const erwin = { id: 'cm_erwin', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, blockers: [], runningId: 'run-erwin' };
  const f = fixture({ inheritance: true, collabMounts: [erwin],
    remembered: { default: { builtin_all_hands: { assignments: { commander: 'a', builder: 'b' } } } },
    prefs: { collabMode: { chat: 'builtin_all_hands' } } });
  for (const person of f.data.companions) person.gears = [{ id: 'main', name: 'Model', model: 'test' }];
  f.data.running = [{ id: 'run-erwin', chatId: 'chat', mountId: 'cm_erwin', kind: 'collab', companions: ['a'], steps: [] }];
  const queued = [], started = [];
  await f.W.load();
  f.W.ensureChat = async () => f.state.chat;
  f.W.queueCollab = async (...args) => { queued.push(args); };
  f.W.runCollab = async (...args) => { started.push(args); };
  assert.equal(f.W.chatBusy('chat'), true);
  f.prompt.value = '等艾尔文和里维做完，伙计们出动！';
  assert.equal(f.Room.routeSend(), true);
  await settle();
  assert.deepEqual(plain(queued), [['chat', { collabId: 'builtin_all_hands' }, '等艾尔文和里维做完，伙计们出动！', { fromComposer: true, snapshot: { original: '等艾尔文和里维做完，伙计们出动！', attachmentIds: [] } }]]);
  assert.deepEqual(started, []);
});

test('selecting a companion while a chat run is active updates queueTarget without mutating the running chat', async () => {
  const f = fixture({ collabMounts: [{ id: 'cm_erwin', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, blockers: [] }] });
  const claudeComp = { id: 'c_claude', name: 'Claude', provider: 'claude', model: 'claude-opus-4-6', effort: 'high', avatar: 'C' };
  const codexComp = { id: 'c_codex', name: 'ChatGPT', provider: 'codex', model: 'gpt-5.3', effort: 'low', avatar: 'G' };
  f.data.companions = [codexComp, claudeComp];
  f.data.rooms.room = ['c_codex', 'c_claude'];
  f.state.providers = [{ id: 'codex', name: 'Codex', installed: true }, { id: 'claude', name: 'Claude', installed: true }];
  f.state.run = { id: 'run-codex', provider: 'codex', model: 'gpt-5.3', effort: 'low' };
  f.state.queueTarget = null;
  f.context.activeQueueTarget = () => f.state.queueTarget && f.state.run && f.state.chat?.id === f.state.queueTarget.chatId ? f.state.queueTarget : null;
  f.context.currentId = () => f.context.activeQueueTarget()?.provider || f.state.chat?.provider || 'codex';
  f.context.provider = id => f.state.providers.find(p => p.id === id);
  f.context.providerSavedOptions = () => ({});
  f.context.setQueueTarget = (providerId, { companionId = undefined, options = undefined, dirty = true } = {}) => {
    const prev = f.context.activeQueueTarget();
    const nextProvider = providerId || prev?.provider || f.state.chat.provider;
    const nextOptions = { ...(prev?.options || {}) };
    if (options) nextOptions[nextProvider] = { ...options };
    f.state.queueTarget = { chatId: f.state.chat.id, provider: nextProvider, companionId: companionId ?? null, options: nextOptions, dirty };
    return f.state.queueTarget;
  };
  await f.W.load();
  const callsBefore = f.calls.length;
  await f.Room.selectCompanion(claudeComp);
  assert.equal(f.notices.length, 0, 'no stop-first error toast when switching companion mid-run');
  assert.equal(f.calls.slice(callsBefore).some(c => c.method === 'PATCH' || c.path === '/workbench/chats/chat/companion'), false, 'never mutates running chat or world binding mid-run');
  assert.equal(f.state.queueTarget.provider, 'claude');
  assert.equal(f.state.queueTarget.companionId, 'c_claude');
  assert.equal(f.state.queueTarget.options.claude.model, 'claude-opus-4-6');
  assert.equal(f.state.queueTarget.options.claude.effort, 'high');
  assert.equal(f.Room.activeCompanion().id, 'c_claude');
});

test('chat mode queues with switched provider/options/companion while Erwin & Levi runs and composer-provider pill switches directly', async () => {
  const erwin = { id: 'cm_erwin', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true, blockers: [], runningId: 'run-erwin' };
  const f = fixture({ collabMounts: [erwin], prefs: { collabMode: { chat: 'cm_erwin' } } });
  const claudeComp = { id: 'c_claude', name: 'Claude', provider: 'claude', model: 'claude-opus-4-6', effort: 'high', avatar: 'C' };
  const codexComp = { id: 'c_codex', name: 'ChatGPT', provider: 'codex', model: 'gpt-5.3', effort: 'low', avatar: 'G' };
  f.data.companions = [codexComp, claudeComp];
  f.data.rooms.room = ['c_codex', 'c_claude'];
  f.data.equalCompanionGears = true;
  f.data.crossProviderGears = true;
  for (const person of f.data.companions) {
    person.gearVersion = 2;
    person.gearId = 'main';
    person.gears = [{ id: 'main', name: 'Main', provider: person.provider, model: person.model, effort: person.effort }];
  }
  f.data.running = [{ id: 'run-erwin', chatId: 'chat', mountId: 'cm_erwin', kind: 'collab', companions: ['c_codex'], steps: [] }];
  f.state.providers = [{ id: 'codex', name: 'Codex', installed: true }, { id: 'claude', name: 'Claude', installed: true }];
  f.state.chat.options = { codex: { model: 'gpt-5.3', effort: 'low' }, claude: { model: 'claude-opus-4-6', effort: 'high' } };
  f.state.collabRunning = true;
  f.state.workflowRunning = true;
  f.state.chat.provider = 'codex';
  runInContext(readPublic('app-options.js'), f.context);
  runInContext(readPublic('queue.js'), f.context);
  f.context.activeQueueTarget = () => f.state.queueTarget;
  f.context.providerSavedOptions = () => ({});
  f.context.currentId = () => f.state.queueTarget?.provider || f.state.chat.provider;
  f.context.currentProvider = () => f.state.providers.find(p => p.id === f.context.currentId());
  f.context.provider = id => f.state.providers.find(p => p.id === id);
  f.context.opts = pid => f.state.queueTarget?.options?.[pid] || f.state.chat.options[pid || f.state.chat.provider] || {};
  f.context.switchProvider = async id => { f.state.chat.provider = id; };
  // Upgrade the mock #composer-provider to a button like index.html so the quick switcher wires up.
  const oldPill = f.context.document.getElementById('composer-provider');
  oldPill.tag = 'button';
  oldPill.tagName = 'BUTTON';
  f.context.viewRevision = 0;
  f.context.i18n = { language: 'zh' };
  runInContext(readPublic('provider-setup.js'), f.context);
  await f.W.load();
  f.Room.setCollabMode('chat', 'cm_erwin');
  oldPill.focus();
  oldPill.click();
  const [popover] = withClass(f.body, 'room-provider-popover');
  assert.ok(popover, 'clicking #composer-provider opens companion/model quick switcher');
  withClass(popover, 'gear-person-pick').find(row => textOf(row).includes('Claude')).click();
  await settle();
  assert.equal(f.state.chat.provider, 'codex');
  assert.equal(f.state.queueTarget?.provider, 'claude');
  assert.equal(f.state.queueTarget?.gearId, 'main');
  assert.equal(f.Room.composerMode(), 'chat', 'picking a chat model from #composer-provider exits collab mode into chat mode');

  // Now run app-send.js sendInput() while Erwin & Levi is running: it must POST /chats/chat/queue with Claude!
  const sentRequests = [];
  f.context.coverOpen = false;
  f.context.saveChain = Promise.resolve();
  f.context.liveSync = { receive() {}, reconcile() {} };
  f.context.crypto = { randomUUID: () => 'cid-claude-1' };
  f.context.localStorage.removeItem = key => f.values.delete(key);
  f.context.renderRun = () => {};
  f.context.renderMessages = () => {};
  f.context.refresh = async () => {};
  f.context.api = async (path, method, body) => {
    sentRequests.push({ path, method, body });
    return { queued: { id: 'q-cl' }, queue: [{ id: 'q-cl', provider: 'claude', state: 'queued', content: body.text, details: { options: body.options, companion: body.companion } }], queueVersion: 1 };
  };
  runInContext(readPublic('app-send.js'), f.context);
  f.prompt.value = '顺便帮我问下 Claude 这个问题';
  await f.context.sendInput();
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].path, '/chats/chat/queue');
  assert.equal(sentRequests[0].body.provider, 'claude');
  assert.equal(sentRequests[0].body.options.model, 'claude-opus-4-6');
  assert.equal(sentRequests[0].body.options.effort, 'high');
  assert.equal(sentRequests[0].body.companion.id, 'c_claude');
  assert.equal(sentRequests[0].body.companion.gearId, 'main');
});

function seatGearFixture(opts) {
  const f = fixture(opts);
  Object.assign(f.data.companions[0], { name: 'ChatGPT', model: 'gpt-6.2-sol', effort: 'medium', gearVersion: 2,
    gears: [{ id: 'default', name: 'sol', provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium' },
      { id: 'astra', name: 'astra', provider: 'codex', model: 'gpt-6.2-astra', effort: 'high' }] });
  Object.assign(f.data.companions[1], { name: 'Claude', model: 'opus', effort: 'high', gearVersion: 2,
    gears: [{ id: 'default', name: 'opus-cc', provider: 'claude', model: 'opus', effort: 'high' },
      { id: 'agy', name: 'opus-agy', provider: 'antigravity', model: 'claude-opus-5-5-high', effort: 'high' }] });
  f.data.crossProviderGears = true;
  f.data.rooms.room.push('b');
  f.data.roomConfigs = { room: { a: { gearId: 'astra' }, b: { gearId: 'agy' } },
    default: { a: { gearId: 'astra' } } };
  f.data.workbenchConfigs = f.data.roomConfigs.default;
  return f;
}

const seatTrigger = seat => withClass(seat, 'wf-companion-trigger')[0];
const pickerRow = (dialog, name) => walk(dialog)
  .find(node => node.getAttribute('role') === 'option' && textOf(node).includes(name));

test('confirmed seat choices switch direct chat to the default sidebar collaboration', async t => {
  const collabId = 'builtin_erwin_levi';
  for (const [kind, label] of [['partner', 'Claude'], ['partner', 'ChatGPT'], ['gear', 'astra'], ['gear', 'sol']]) {
    await t.test(`${kind}: ${label}`, async () => {
      const mount = { id: 'cm', chatId: 'chat', collabId, active: true, blockers: [],
        assignments: { erwin: 'a', levi: 'b' }, seatGears: { erwin: { mode: 'preset', gearId: 'default' } } };
      const f = seatGearFixture({ inheritance: true, collabMounts: [mount], handle: ({ method, body }) => {
        if (method !== 'PATCH') return;
        Object.assign(mount.assignments, body.assignments);
        Object.assign(mount.seatGears, body.seatGears);
        return mount;
      } });
      const sent = [];
      f.W.ensureChat = async () => f.state.chat;
      f.W.runCollab = async (_id, text, target) => sent.push([text, target.collabId]);
      await f.W.load();
      f.Room.setCollabMode('chat', false);
      f.prompt.value = '检查一下';
      const sidebar = f.W.collabSection('chat', 'room');
      assert.equal(withClass(sidebar, 'collab-architecture-row').find(row => row.classList.contains('active')).dataset.collabId, collabId);
      const [seat] = withClass(sidebar, 'collab-sidebar-seat');
      const open = () => withClass(seat, kind === 'gear' ? 'collab-gear-button' : 'collab-seat-picker')[0].click();
      open();
      assert.equal(f.Room.routeSend(), false);
      if (kind === 'gear') {
        open(); // Close without choosing a gear.
        assert.equal(f.Room.routeSend(), false);
        open();
        await withClass(seat, 'collab-gear-option').find(row => textOf(row).includes(label)).click();
      } else {
        const pending = withClass(f.body, 'collab-seat-popover')[0];
        pending.onkeydown({ key: 'Escape', target: { matches: () => false }, preventDefault() {}, stopPropagation() {} });
        assert.equal(f.Room.routeSend(), false);
        open();
        const [popup] = withClass(f.body, 'collab-seat-popover');
        const choose = pickerRow(popup, label);
        assert.equal(choose.getAttribute('aria-selected'), String(label === 'ChatGPT'));
        choose.click();
        await settle();
      }
      assert.equal(f.Room.selectedCollabMount('chat').collabId, collabId);
      assert.match(textOf(withClass(f.body, 'room-mode-trigger')[0]), /艾尔文和里维/);
      assert.equal(f.context.document.getElementById('composer-provider').hidden, true);
      assert.equal(f.Room.selectedCollabMount('other'), null);
      assert.deepEqual(sent, []);
      assert.equal(f.Room.routeSend(), true);
      await settle();
      assert.deepEqual(sent, [['检查一下', collabId]]);
    });
  }
});

test('leaving an optional sidebar seat empty keeps the direct conversation selected', async () => {
  const collabId = 'builtin_review';
  const mount = { id: 'cm', chatId: 'chat', collabId, active: true, blockers: [], assignments: { author: 'a', reviewer_1: 'b' } };
  const f = seatGearFixture({ inheritance: true, collabMounts: [mount] });
  await f.W.load();
  f.Room.setCollabMode('chat', false);
  f.W.selectSidebarCollab(collabId);
  const sidebar = f.W.collabSection('chat', 'room');
  const author = withClass(sidebar, 'collab-sidebar-seat').find(seat => seat.dataset.roleId === 'author');
  withClass(author, 'collab-seat-picker')[0].click();
  pickerRow(withClass(f.body, 'collab-seat-popover')[0], '留空').click();
  await settle();
  assert.equal(mount.assignments.author, null);
  assert.equal(f.Room.selectedCollabMount('chat'), null);
});

test('sending during a seat choice waits for confirmation without changing another conversation', async t => {
  for (const outcome of ['saved', 'rejected', 'navigated', 'explicit mode']) await t.test(outcome, async () => {
    let finish;
    const saving = new Promise(resolve => { finish = resolve; });
    const collabId = 'builtin_erwin_levi';
    const mount = { id: 'cm', chatId: 'chat', collabId, active: true, blockers: [], assignments: { erwin: 'a', levi: 'b' } };
    const f = seatGearFixture({ inheritance: true, collabMounts: [mount], handle: async ({ method, body }) => {
      if (method !== 'PATCH') return;
      await saving;
      if (outcome === 'rejected') throw new Error('席位已在其他窗口修改');
      return Object.assign(mount, { seatGears: body.seatGears });
    } });
    const sent = [];
    const activeRun = f.state.run = { chatId: 'chat' };
    f.W.ensureChat = async () => f.state.chat;
    f.W.queueCollab = async (id, target, text) => sent.push([id, text, target.collabId]);
    await f.W.load();
    runInContext(readPublic('app-send.js'), f.context);
    f.Room.setCollabMode('chat', false);
    const sidebar = f.W.collabSection('chat', 'room');
    const [seat] = withClass(sidebar, 'collab-sidebar-seat');
    withClass(seat, 'collab-gear-button')[0].click();
    const selection = withClass(seat, 'collab-gear-option').find(row => textOf(row).includes('astra')).click();
    assert.equal(f.Room.selectedCollabMount('chat'), null);
    f.prompt.value = '待发消息';
    const send = f.context.sendInput();
    if (outcome === 'navigated') f.state.chat = f.state.chats[1];
    if (outcome === 'explicit mode') f.Room.setCollabMode('chat', 'builtin_review');
    await settle();
    assert.deepEqual(sent, []);
    finish();
    await Promise.all([selection, send]);
    await settle();
    assert.equal(f.Room.selectedCollabMount('other'), null);
    assert.equal(f.Room.selectedCollabMount('chat')?.collabId,
      outcome === 'saved' ? collabId : outcome === 'explicit mode' ? 'builtin_review' : undefined);
    assert.deepEqual(sent, outcome === 'saved' ? [['chat', '待发消息', collabId]] : []);
    assert.equal(f.state.run, activeRun);
    if (outcome === 'rejected') assert.match(f.notices.at(-1), /席位已在其他窗口修改/);
  });
});

test('new seats snapshot the workbench gear shown in the picker', async t => {
  const cases = [
    ['project fallback', 'chat', 'ChatGPT', { room: { a: 'astra' } }, null, 'astra', 'gpt-6.2-astra'],
    ['cross-provider project choice', 'chat', 'Claude', { room: { b: 'agy' } }, null, 'agy', 'claude-opus-5-5-high'],
    ['global fallback', 'other', 'ChatGPT', { default: { a: 'astra' } }, null, 'astra', 'gpt-6.2-astra'],
    ['chat pin', 'chat', 'ChatGPT', { room: { a: 'astra' } }, 'default', 'default', 'gpt-6.2-sol'],
    ['invalid stored reference', 'chat', 'ChatGPT', { room: { a: 'missing' } }, null, 'default', 'gpt-6.2-sol']
  ];
  for (const [name, chatId, person, last, pin, gearId, model] of cases) await t.test(name, async () => {
    const f = seatGearFixture();
    f.data.lastDirectGearIds = last;
    if (pin) f.state.chat.companionGears = { a: pin };
    await f.W.load();
    f.W.openCollabMount({ chatId, collabId: 'builtin_erwin_levi' });
    const dialog = f.dialog();
    const trigger = seatTrigger(withClass(dialog, 'collab-dialog-seat')[0]);
    trigger.click();
    const row = pickerRow(dialog, person);
    assert.ok(textOf(row).includes(model));
    row.click();
    assert.ok(textOf(trigger).includes(model));
    await submit(dialog);
    assert.deepEqual(f.calls.find(call => call.method === 'POST').body.seatGears, {
      erwin: { mode: 'preset', gearId }
    });
  });
});

test('stored temporary ACP seats keep multi-vendor models independently of retired scope overrides', async t => {
  for (const [provider, model] of [
    ['opencode', 'deepseek/deepseek-chat'],
    ['copilot', 'claude-sonnet-4-5'],
    ['acp-test-bridge', 'gpt-5.2']
  ]) await t.test(provider, async () => {
    const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true,
      assignments: { erwin: 'a' }, seatGears: { erwin: { mode: 'adhoc', provider, model, effort: 'high' } }, blockers: [] };
    const f = seatGearFixture({ collabMounts: [mount] });
    if (provider.startsWith('acp-')) {
      f.context.StarportUI.syncProviderLabels([{ id: provider, name: 'Test bridge', custom: true }]);
    }
    f.data.deskFields = { [provider]: [{ key: 'permissionMode' }] };
    f.data.roomConfigs.room.a = {
      provider, model, effort: 'high', permissionProvider: 'codex', options: { sandbox: 'read-only' }
    };
    await f.W.load();
    f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
    const dialog = f.dialog(), seat = withClass(dialog, 'collab-dialog-seat')[0];
    const trigger = seatTrigger(seat);
    assert.ok(textOf(trigger).includes(model));
    trigger.click();
    assert.ok(textOf(pickerRow(dialog, 'ChatGPT')).includes(model));
    await submit(dialog);
    assert.deepEqual(f.calls.find(call => call.method === 'PATCH').body, {});
  });
});

test('a legacy partner’s first listed gear is an extra preset, not its default', async () => {
  const f = seatGearFixture();
  const chatgpt = f.data.companions[0];
  delete chatgpt.gearVersion;
  chatgpt.gears.shift();
  await f.W.load();
  f.W.openCollabMount({ chatId: 'chat', collabId: 'builtin_erwin_levi' });
  const dialog = f.dialog();
  const trigger = seatTrigger(withClass(dialog, 'collab-dialog-seat')[0]);
  trigger.click();
  const row = pickerRow(dialog, 'ChatGPT');
  assert.match(textOf(row), /gpt-6.2-astra/);
  row.click();
  assert.match(textOf(trigger), /gpt-6.2-astra/);
  await submit(dialog);
  assert.deepEqual(f.calls.find(call => call.method === 'POST').body.seatGears,
    { erwin: { mode: 'preset', gearId: 'astra' } });
});

test('round trips choose the remembered workbench gear while the checked row follows each individual seat', async () => {
  for (const [saved, room, initialModel, nextModel] of [
    ['default', 'astra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
    ['astra', 'default', 'gpt-6.2-astra', 'gpt-6.2-sol']
  ]) {
    const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_erwin_levi', active: true,
      assignments: { erwin: 'a' }, seatGears: { erwin: { mode: 'preset', gearId: saved } }, blockers: [] };
    const f = seatGearFixture({ collabMounts: [mount] });
    f.data.lastDirectGearIds = { room: { a: room } };
    await f.W.load();
    f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
    const dialog = f.dialog();
    const [trigger, other] = withClass(dialog, 'collab-dialog-seat').map(seatTrigger);
    trigger.click();
    assert.ok(textOf(trigger).includes(initialModel));
    assert.ok(textOf(pickerRow(dialog, 'ChatGPT')).includes(initialModel));
    pickerRow(dialog, 'ChatGPT').click();
    assert.ok(textOf(trigger).includes(initialModel));
    other.click();
    assert.ok(textOf(pickerRow(dialog, 'ChatGPT')).includes(nextModel));
    trigger.click();
    pickerRow(dialog, 'Claude').click();
    trigger.click();
    pickerRow(dialog, 'ChatGPT').click();
    assert.ok(textOf(trigger).includes(nextModel));
    await submit(dialog);
    assert.deepEqual(f.calls.find(call => call.method === 'PATCH').body,
      { seatGears: { erwin: { mode: 'preset', gearId: room } }, expectedAssignments: { erwin: 'a' } });
  }
});

test('a picker opened after live refresh offers the latest gears and keeps the earlier draft selection', async () => {
  const f = seatGearFixture();
  f.data.lastDirectGearIds = { room: { a: 'default' } };
  await f.W.load();
  f.W.openCollabMount({ chatId: 'chat', collabId: 'builtin_erwin_levi' });
  const dialog = f.dialog();
  const [trigger, other] = withClass(dialog, 'collab-dialog-seat').map(seatTrigger);
  trigger.click();
  pickerRow(dialog, 'ChatGPT').click();
  f.data.lastDirectGearIds.room.a = 'astra';
  await f.W.load();
  other.click();
  assert.match(textOf(pickerRow(dialog, 'ChatGPT')), /gpt-6.2-astra/);
  assert.match(textOf(trigger), /gpt-6.2-sol/);
  await submit(dialog);
  assert.deepEqual(f.calls.find(call => call.method === 'POST').body.seatGears,
    { erwin: { mode: 'preset', gearId: 'default' } });
});

test('automatic seat gear writes use the older server capability guards', async () => {
  for (const [gearSupport, person] of [[false, 'ChatGPT'], [true, 'Claude']]) {
    const f = seatGearFixture({ gearSupport });
    delete f.data.crossProviderGears;
    f.data.lastDirectGearIds = { room: { a: 'astra', b: 'agy' } };
    await f.W.load();
    f.W.openCollabMount({ chatId: 'chat', collabId: 'builtin_erwin_levi' });
    const dialog = f.dialog();
    seatTrigger(withClass(dialog, 'collab-dialog-seat')[0]).click();
    pickerRow(dialog, person).click();
    await submit(dialog);
    assert.equal(f.calls.some(call => call.method === 'POST'), false);
    assert.match(textOf(dialog), /当前星港后台仍是旧版本/);
  }
});

test('a historical seat falls back to the remembered preset and can pin a different gear inline', async () => {
  const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_all_hands', active: true, assignments: { inspector: 'a' }, blockers: [] };
  const f = seatGearFixture({ collabMounts: [mount] });
  f.data.lastDirectGearIds = { room: { a: 'astra' } };
  await f.W.load();
  f.W.selectSidebarCollab(mount.collabId);
  const section = f.W.collabSection('chat', 'room');
  const trigger = withClass(section, 'collab-gear-button').find(button => !button.disabled);
  assert.match(textOf(trigger), /astra/);
  assert.match(trigger.getAttribute('title'), /Codex.*gpt-6.2-astra/);
  trigger.click();
  const options = withClass(section, 'collab-gear-option');
  assert.equal(options.find(option => textOf(option).includes('astra')).getAttribute('aria-pressed'), 'true');
  await options.find(option => textOf(option).includes('sol')).click();
  assert.deepEqual(plain(mount.seatGears), { inspector: { mode: 'preset', gearId: 'default' } });
  assert.deepEqual(f.calls.find(call => call.method === 'PATCH').body.expectedAssignments, { inspector: 'a' });
  assert.equal(f.Room.selectedCollabMount('chat').collabId, mount.collabId);
});

test('seat writes report older servers for missing capability or a dropped explicit preset', async () => {
  for (const gearSupport of [false, true]) {
    const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_all_hands', active: true, assignments: { inspector: 'a' }, blockers: [] };
    const f = seatGearFixture({ collabMounts: [mount], gearSupport, handle: ({ method }) => method === 'PATCH' ? mount : undefined });
    await f.W.load();
    f.W.selectSidebarCollab(mount.collabId);
    const card = f.W.collabSection('chat', 'room');
    withClass(card, 'collab-gear-button').find(button => !button.disabled).click();
    await withClass(card, 'collab-gear-option').find(option => textOf(option).includes('astra')).click();
    assert.match(f.notices.at(-1), /当前星港后台仍是旧版本，请先重启星港/);
    assert.equal(withClass(card, 'collab-gear-editor')[0].hidden, false);
    assert.equal(f.calls.filter(req => req.method === 'PATCH').length, Number(gearSupport));
  }
});

test('chat seat gear takes precedence over remembered project and global presets', async () => {
  const collabId = 'builtin_all_hands';
  const mount = { id: 'cm', chatId: 'chat', collabId, active: true,
    assignments: { inspector: 'a' }, seatGears: { inspector: { mode: 'preset', gearId: 'default' } }, blockers: [] };
  const f = seatGearFixture({ collabMounts: [mount], inheritance: true, remembered: {
    room: { [collabId]: { assignments: { inspector: 'a' }, seatGears: { inspector: { mode: 'preset', gearId: 'astra' } } } },
    default: { [collabId]: { assignments: { inspector: 'b' }, seatGears: { inspector: { mode: 'preset', gearId: 'agy' } } } }
  } });
  await f.W.load();
  assert.equal(f.W.collabTarget(collabId, 'chat', 'room').seatGears.inspector.gearId, 'default');
  assert.equal(f.W.collabTarget(collabId, null, 'room').seatGears.inspector.gearId, 'astra');
  assert.equal(f.W.collabTarget(collabId, null, null).seatGears.inspector.gearId, 'agy');
});

test('editing one seat in an open mount dialog leaves another window’s assignment untouched', async () => {
  const mount = { id: 'cm', chatId: 'chat', collabId: 'builtin_all_hands', active: true,
    assignments: { commander: 'a', inspector: 'a' }, blockers: [] };
  const f = fixture({ collabMounts: [mount], handle: ({method, body}) => {
    if (method !== 'PATCH') return;
    Object.assign(mount.assignments, body.assignments);
    return mount;
  } });
  await f.W.load();
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm' });
  const dialog = f.dialog();
  f.data.collabMounts[0] = { ...mount, assignments: { ...mount.assignments, commander: 'b' } };
  await f.W.load();
  const seat = withClass(dialog, 'collab-dialog-seat').at(-1);
  withClass(seat, 'wf-companion-trigger')[0].click();
  const replacement = walk(dialog).find(node => node.getAttribute('role') === 'option' && textOf(node).includes('乙'));
  await replacement.click();
  await submit(dialog);
  const patch = f.calls.find(req => req.method === 'PATCH');
  assert.deepEqual(patch.body, { assignments: { inspector: 'b' }, expectedAssignments: { inspector: 'a' } });
});

test('all seat gear buttons keep the unified neutral style regardless of preset or adhoc override', async () => {
  const mount = {
    id: 'cm', chatId: 'chat', collabId: 'builtin_all_hands', active: true,
    assignments: { commander: 'a', builder: 'a', inspector: 'a' },
    seatGears: {
      builder: { mode: 'preset', gearId: 'g-review' },
      inspector: { mode: 'adhoc', provider: 'codex', model: 'one-off', effort: 'high' }
    },
    blockers: []
  };
  const f = fixture({ collabMounts: [mount] });
  f.data.companions[0].gearVersion = 2;
  f.data.companions[0].gears = [
    { id: 'g-default', name: 'sol', provider: 'codex', model: 'gpt-5', effort: 'high' },
    { id: 'g-review', name: 'astra', provider: 'codex', model: 'gpt-5-review', effort: 'xhigh' }
  ];
  await f.W.load();
  f.W.selectSidebarCollab(mount.collabId);
  const card = f.W.collabSection('chat', 'room');
  const buttons = withClass(card, 'collab-gear-button').filter(button => !button.disabled);
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    assert.equal(button.className, 'collab-gear-button');
  }
});

test('gearVersion 2 seats allow cross-provider temporary gear selection and guard older servers', async () => {
  const mount = {
    id: 'cm', chatId: 'chat', collabId: 'builtin_all_hands', active: true,
    assignments: { commander: 'a' }, seatGears: { commander: { mode: 'preset', gearId: 'g-default' } }, blockers: []
  };
  const f = fixture({ collabMounts: [mount] });
  f.data.crossProviderGears = true;
  f.data.companions[0].gearVersion = 2;
  f.data.companions[0].gears = [
    { id: 'g-default', name: 'sol', provider: 'codex', model: 'gpt-5', effort: 'high' }
  ];
  await f.W.load();
  f.W.selectSidebarCollab(mount.collabId);
  const card = f.W.collabSection('chat', 'room');
  withClass(card, 'collab-gear-button')[0].click();
  withClass(card, 'collab-gear-option').find(node => textOf(node).includes('临时切档')).click();
  const editor = withClass(card, 'collab-gear-editor')[0];
  const selects = controls(editor, 'select');
  assert.ok(selects.length >= 3, 'provider selector is shown for gearVersion 2 temporary seat gear');
  selects[0].value = 'claude';
  selects[0].onchange?.();
  await settle();
  selects[1].value = '__custom__';
  selects[1].onchange?.();
  const model = controls(editor, 'input').find(input => !input.hidden);
  model.value = 'opus';
  model.oninput();

  delete f.data.crossProviderGears;
  await withClass(editor, 'collab-gear-apply')[0].click();
  assert.match(f.notices.at(-1), /当前星港后台仍是旧版本，请先重启星港/);
  assert.equal(f.calls.filter(req => req.method === 'PATCH').length, 0);

  f.data.crossProviderGears = true;
  await withClass(editor, 'collab-gear-apply')[0].click();
  const patch = f.calls.find(req => req.method === 'PATCH');
  assert.equal(patch.body.seatGears.commander.mode, 'adhoc');
  assert.equal(patch.body.seatGears.commander.provider, 'claude');
});

test('orchestrate summarizes the active call and primary conclusion and groups by actual completion time', async () => {
  const f = fixture();
  await f.W.load();
  const step = (options) => ({ companionId: 'b', companionName: '乙', roleId: 'worker', key: options.callId,
    caller: { id: 'a', name: '甲' }, ...options });
  const primary = { key: 'lead', companionId: 'a', companionName: '甲', status: 'running', output: '主指挥草稿' };
  const late = step({ callId: 'earlier-dispatch', dispatchOrder: 1, callSeq: 1, status: 'done', ended: '2026-11-29T12:00:12Z' });
  const early = step({ callId: 'later-dispatch', dispatchOrder: 2, callSeq: 2, status: 'failed', ended: '2026-11-29T12:00:10Z', error: '失败原因' });
  const running = step({ callId: 'running', dispatchOrder: 3, callSeq: 3, status: 'running' });
  const run = { id: 'root', kind: 'collab', collabEngine: 'orchestrate', status: 'running',
    title: '协作', notes: [], steps: [primary, late, early, running] };
  const msg = { chat_id: 'chat', created: '2026-11-29T12:00:00Z', details: { workflowRun: run } };
  const summary = card => textOf(withClass(card, 'wf-card-summary')[0]);
  const active = f.W.renderCard(msg);
  assert.equal(active.classList.contains('failed-run'), false);
  assert.match(summary(active), /乙.*工作中/);
  assert.doesNotMatch(summary(active), /甲|失败原因/);
  assert.equal(withClass(active, 'wf-call-stop').length, 1);
  run.steps.pop();
  primary.status = 'done';
  primary.output = '主指挥最终结论';
  run.status = 'done';
  const done = f.W.renderCard(msg);
  const chips = withClass(done, 'wf-chip');
  assert.equal(chips.length, 2);
  assert.equal(chips[1].classList.contains('done'), true);
  assert.match(chips[1].getAttribute('title'), /第 1 次.*完成.*第 2 次.*失败/s);
  assert.match(summary(done), /主指挥最终结论/);
  assert.equal(done.classList.contains('failed-run'), false);
  run.status = 'failed';
  run.notes.push('主指挥未取回结果');
  const failed = f.W.renderCard(msg);
  assert.equal(failed.classList.contains('failed-run'), true);
  assert.equal(summary(failed).trim(), '主指挥未取回结果');
});

test('council and review cards prefer the terminal reason over earlier notes',async()=>{
  const f=fixture();
  await f.W.load();
  for(const [engine,reason,earlier] of [
    ['council','主持席汇总失败','观点席先前失败'],
    ['review','第二轮修订执行失败','第 1 轮验收未通过，已打回修订。']
  ]){
    const run={id:engine,kind:'collab',collabEngine:engine,status:'failed',notes:[earlier],failureReason:reason,
      steps:[{key:'draft',companionId:'a',companionName:'甲',status:'failed',error:reason}]};
    const msg={created:'2026-11-29T12:00:00Z',details:{workflowRun:run}};
    assert.equal(textOf(withClass(f.W.renderCard(msg),'wf-card-summary')[0]).trim(),reason);
    delete run.failureReason;
    assert.equal(textOf(withClass(f.W.renderCard(msg),'wf-card-summary')[0]).trim(),reason);
  }
});

test('swarm seatParallel controls save draft preferences, PATCH/POST mount payloads, allow edits while running, and clean editor role fields', async () => {
  // 1. Draft sidebar saves seatParallel to /workbench/collab-preferences/builtin_swarm
  const draft = fixture({ chatId: 'draft', inheritance: true, remembered: { default: { builtin_swarm: {
    assignments: { coordinator: 'a', worker_1: 'b' }, seatParallel: { worker_1: 2 }
  } } } });
  for (const person of draft.data.companions) person.gears = [{ id: 'main', name: '常用档', model: 'test' }];
  await draft.W.load();
  draft.W.selectSidebarCollab('builtin_swarm');
  const draftSection = draft.W.collabSection(null, null);
  const draftSelects = withClass(draftSection, 'collab-seat-parallel');
  assert.equal(draftSelects.length, 3, 'only the 3 worker seats expose per-seat concurrency inputs');
  assert.deepEqual(draftSelects.map(s => s.value), ['2', '2', '2']);
  draftSelects[0].value = '9007199254740993';
  await draftSelects[0].onchange({ target: draftSelects[0] });
  assert.deepEqual(draft.calls.find(req => req.method === 'PUT'), {
    path: '/workbench/collab-preferences/builtin_swarm',
    method: 'PUT',
    body: { projectId: null, seatParallel: { worker_1: '9007199254740993' } }
  });

  // 2. Mounted sidebar + collabParticipants + read-only while running + mount dialog POST/PATCH
  const mount = {
    id: 'cm_swarm', chatId: 'chat', collabId: 'builtin_swarm', active: true,
    assignments: { coordinator: 'a', worker_1: 'b', worker_2: 'a' },
    overrides: {}, blockers: []
  };
  const f = fixture({ collabMounts: [mount], handle: ({ path, method, body }) => {
    if (path === '/collab-mounts/cm_swarm' && method === 'PATCH') {
      if (body.seatParallel) mount.seatParallel = { ...body.seatParallel };
      if (body.overrides) mount.overrides = { ...body.overrides };
      return mount;
    }
    if (path === '/chats/other/collabs' && method === 'POST') {
      return { id: 'cm_other', chatId: 'other', ...plain(body) };
    }
  } });
  for (const person of f.data.companions) person.gears = [{ id: 'main', name: '主力档', model: 'test' }];
  await f.W.load();
  f.W.selectSidebarCollab('builtin_swarm');
  let section = f.W.collabSection('chat', 'room');
  const sidebarSelects = withClass(section, 'collab-seat-parallel');
  assert.deepEqual(sidebarSelects.map(s => s.value), ['3', '2', '2']);
  assert.equal(sidebarSelects[0].dataset.collabFocus, 'builtin_swarm:worker_1:parallel');
  let participants = f.W.collabParticipants(f.W.collabTarget('builtin_swarm', 'chat', 'room'));
  assert.match(participants.details, /行动席 1 · 乙 · 主力档 · ×3/);
  assert.match(participants.details, /行动席 2 · 甲 · 主力档 · ×2/);
  sidebarSelects[1].value = '1';
  await sidebarSelects[1].onchange({ target: sidebarSelects[1] });
  assert.deepEqual(f.calls.find(req => req.method === 'PATCH').body, {
    collabId: 'builtin_swarm',
    seatParallel: { worker_2: 1 }
  });
  participants = f.W.collabParticipants(f.W.collabTarget('builtin_swarm', 'chat', 'room'));
  assert.match(participants.details, /行动席 2 · 甲 · 主力档 · ×1/);

  // Mount dialog: no-op submit omits seatParallel, editing worker_3 sends seatParallel
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm_swarm' });
  let dialog = f.dialog();
  let dialogSelects = withClass(dialog, 'collab-dialog-parallel');
  assert.deepEqual(dialogSelects.map(s => s.value), ['3', '1', '2']);
  await submit(dialog);
  assert.deepEqual(f.calls.filter(req => req.method === 'PATCH').at(-1).body, {});

  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm_swarm' });
  dialog = f.dialog();
  dialogSelects = withClass(dialog, 'collab-dialog-parallel');
  inputValue(dialogSelects[2], '');
  inputValue(dialogSelects[2], '9007199254740993');
  await submit(dialog);
  assert.deepEqual(f.calls.filter(req => req.method === 'PATCH').at(-1).body, {
    seatParallel: { worker_3: '9007199254740993' }
  });

  // New swarm mount on chat2: untouched omits seatParallel; touched includes seatParallel
  f.W.openCollabMount({ chatId: 'other', collabId: 'builtin_swarm' });
  await submit(f.dialog());
  assert.equal(Object.hasOwn(f.calls.find(req => req.method === 'POST').body, 'seatParallel'), false);

  f.W.openCollabMount({ chatId: 'other', collabId: 'builtin_swarm' });
  const newSelects = withClass(f.dialog(), 'collab-dialog-parallel');
  inputValue(newSelects[0], '42');
  await submit(f.dialog());
  assert.deepEqual(f.calls.filter(req => req.method === 'POST').at(-1).body.seatParallel, { worker_1: 42 });

  // Seat caps remain editable for subsequent runs.
  mount.runningId = 'run_live';
  section = f.W.collabSection('chat', 'room');
  assert.ok(withClass(section, 'collab-seat-parallel').every(node => !node.disabled));
  f.W.openCollabMount({ chatId: 'chat', mountId: 'cm_swarm' });
  assert.ok(withClass(f.dialog(), 'collab-dialog-parallel').every(node => !node.disabled));

  // 3. Switching to orchestrate preserves unbounded limits and removes the per-seat cap
  f.W.openCollabEditor(builtins[2]);
  dialog = f.dialog();
  assert.equal(labeled(dialog, '单席并发上限', 'input').value, '3');
  inputValue(labeled(dialog, '调用上限', 'input'), '24');
  inputValue(labeled(dialog, '并发上限', 'input'), '9007199254740993');
  button(dialog, '添加位置').click();
  const addedRole = withClass(dialog, 'collab-role-editor').at(-1);
  assert.equal(labeled(addedRole, '单席并发上限', 'input').value, '2');
  inputValue(labeled(addedRole, '位置名称', 'input'), '行动席 4');
  inputValue(labeled(addedRole, '位置提示词', 'textarea'), '独立执行');
  labeled(dialog, '协作引擎', 'select').onchange({ target: { value: 'orchestrate' } });
  assert.equal(labeled(dialog, '单席并发上限', 'input'), undefined);
  assert.equal(String(labeled(dialog, '调用上限', 'input').value), '24');
  assert.equal(String(labeled(dialog, '并发上限', 'input').value), '9007199254740993');
  await submit(dialog);
  const patchedTemplate = f.calls.filter(req => req.method === 'PATCH').at(-1).body;
  assert.equal(patchedTemplate.roles.some(role => Object.hasOwn(role, 'maxParallel')), false);
});

for (const language of ['zh', 'en']) {
  test(`swarm collaborationFlow updates dynamically for single-seat fission, multi-seat mix, verifier and parallel cap in ${language}`, async () => {
    const f = fixture({ language, collabMounts: [{
      id: 'swarm', chatId: 'chat', collabId: 'builtin_swarm', active: true,
      assignments: { coordinator: 'a', worker_1: 'b' }, overrides: {}, blockers: []
    }] });
    const translated = translation(f, language);
    await f.W.load();
    f.W.openCollabMount({ chatId: 'chat', mountId: 'swarm' });
    const dialog = f.dialog();
    const summary = () => textOf(withClass(dialog, 'collab-mount-summary')[0]);
    const choose = async (index, name) => {
      await withClass(dialog, 'wf-companion-trigger')[index].click();
      const option = walk(dialog).find(node => node.getAttribute('role') === 'option' && textOf(node).includes(name));
      await option.click();
    };

    // Single action seat (×3): single-seat fission + pre-merge check (no verifier yet)
    assert.ok(summary().includes(f.context.t('{seats} 个行动席 · 最多 {parallel} 路并发', { seats: 1, parallel: 3 })));
    assert.ok(summary().includes(translated('预合并校验')));
    assert.ok(!summary().includes(translated('预合并与独立验收')));
    assert.ok(textOf(dialog).includes(translated('未选独立验收')));

    // Add second action seat (×2 -> total 5 slots, capped at default maxParallel 4)
    await choose(2, '甲');
    assert.ok(summary().includes(f.context.t('{seats} 个行动席 · 最多 {parallel} 路并发', { seats: 2, parallel: 4 })));
    assert.ok(summary().includes(f.context.t('各席并发上限合计 {total} 个工位，受总并发上限约束同一时刻最多运行 {parallel} 个。', { total: 5, parallel: 4 })));

    // Raise global parallel limit to 6 and worker_1 cap to 4 -> effective parallel becomes 6
    inputValue(labeled(dialog, translated('并发上限'), 'input'), '6');
    const parallelInputs = withClass(dialog, 'collab-dialog-parallel');
    inputValue(parallelInputs[0], '4');
    assert.ok(summary().includes(f.context.t('{seats} 个行动席 · 最多 {parallel} 路并发', { seats: 2, parallel: 6 })));
    assert.ok(!summary().includes(f.context.t('各席并发上限合计 {total} 个工位，受总并发上限约束同一时刻最多运行 {parallel} 个。', { total: 6, parallel: 6 })));
    inputValue(labeled(dialog, translated('并发上限'), 'input'), '9007199254740995');
    inputValue(parallelInputs[0], '9007199254740993');
    inputValue(parallelInputs[1], '3');
    assert.ok(summary().includes(f.context.t('各席并发上限合计 {total} 个工位，受总并发上限约束同一时刻最多运行 {parallel} 个。', {
      total: '9007199254740996', parallel: '9007199254740995'
    })));

    // Assign Independent Verifier -> switches to Pre-merge & independent verification
    await choose(4, '乙');
    assert.ok(summary().includes(translated('预合并与独立验收')));
    assert.ok(summary().includes(translated('独立验收')));
    assert.ok(summary().includes(translated('公共留言板 @ 横向唤醒，非盲审席续用同实例工位；Git 仓库自动隔离并在临时集结区预合并。')));
    if (language === 'en') assert.match(textOf(dialog), /Run relevant tests against the complete pre-merged result/);
  });
}

test('swarm message board card renders live parallel instances, @mentions, system notices, final conclusion, failure reason and legacy all-hands titles', async () => {
  for (const language of ['zh', 'en']) {
    const f = fixture({ language });
    await f.W.load();
    const run = {
      id: 'swarm_1', kind: 'collab', trigger: 'collab', collabEngine: 'swarm',
      collabId: 'builtin_swarm', collabName: '伙伴们！出动！', status: 'running',
      notes: ['本波次行动席文件改动已在临时集结区完成预合并。'],
      swarmBoard: [
        { seq: 1, id: 'sb_1', kind: 'post', stepKey: 'coordinator:1', roleId: 'coordinator',
          instanceId: 'coordinator', label: '协调员', companionId: 'a', companionName: '甲',
          mentions: ['行动席 1-1', '行动席 1-2'], excerpt: '分头推进前后端' }
      ],
      steps: [
        { key: 'coordinator:1', positionId: 'coordinator', instanceId: 'coordinator', label: '协调员',
          companionId: 'a', companionName: '甲', status: 'done', output: '请 @行动席 1-1 与 @行动席 1-2 并行施工。' },
        { key: 'worker_1-1:2', callId: 'call_w1', positionId: 'worker_1', instanceId: 'worker_1-1',
          label: '行动席 1-1', companionId: 'b', companionName: '乙', gearName: 'sol', status: 'running', output: '正在写引擎' },
        { key: 'worker_1-2:3', callId: 'call_w2', positionId: 'worker_1', instanceId: 'worker_1-2',
          label: '行动席 1-2', companionId: 'b', companionName: '乙', gearName: 'sol', status: 'running', output: '正在写测试' }
      ]
    };
    const msg = { chat_id: 'chat', created: '2026-12-13T04:00:00Z', details: { workflowRun: run } };
    const summaryText = card => textOf(withClass(card, 'wf-card-summary')[0]).trim();

    // 1. Live parallel fission: both instances appear in summary, chip strip, and board bottom with stop buttons
    const liveCard = f.W.renderCard(msg);
    assert.match(textOf(liveCard), language === 'en' ? /All hands! Let's roll!/ : /伙伴们！出动！/);
    const legacySwarmCard = f.W.renderCard({ ...msg, details: { workflowRun: { ...run, collabName: "All hands! / Let's roll!" } } });
    assert.match(textOf(legacySwarmCard), language === 'en' ? /All hands! Let's roll!/ : /伙伴们！出动！/);
    assert.match(summaryText(liveCard), language === 'en' ? /乙 · Action Seat 1-1.*乙 · Action Seat 1-2/ : /乙 · 行动席 1-1.*乙 · 行动席 1-2/);
    assert.equal(withClass(liveCard, 'wf-chip').length, 3);
    assert.equal(withClass(liveCard, 'wf-call-stop').length, 2);
    assert.match(textOf(withClass(liveCard, 'wf-swarm-mentions')[0]), language === 'en' ? /@Action Seat 1-1.*@Action Seat 1-2/ : /@行动席 1-1.*@行动席 1-2/);

    // 2. Completed run with system events, verifier pass badge, and coordinator final conclusion
    run.steps[1].status = 'done';
    run.steps[2].status = 'done';
    run.steps.push(
      { key: 'verifier:4', callId: 'call_v1', positionId: 'verifier', instanceId: 'verifier',
        label: '独立验收', companionId: 'a', companionName: '甲', verify: true, verdict: 'pass',
        status: 'done', output: '全量回归通过。\n验收：通过' },
      { key: 'coordinator:5', positionId: 'coordinator', instanceId: 'coordinator', label: '协调员',
        companionId: 'a', companionName: '甲', status: 'done', isSwarmConclusion: true,
        output: '我负责：统筹收口\n所有并行改动已预合并验绿并安全写回。' }
    );
    run.swarmBoard.push(
      { seq: 2, id: 'sb_2', kind: 'post', stepKey: 'worker_1-1:2', callId: 'call_w1', roleId: 'worker_1',
        instanceId: 'worker_1-1', label: '行动席 1-1', companionId: 'b', companionName: '乙', mentions: ['行动席 1-2'] },
      { seq: 3, id: 'sb_3', kind: 'post', stepKey: 'worker_1-2:3', callId: 'call_w2', roleId: 'worker_1',
        instanceId: 'worker_1-2', label: '行动席 1-2', companionId: 'b', companionName: '乙', mentions: [] },
      { seq: 4, id: 'sb_4', kind: 'system', text: '本波次行动席文件改动已在临时集结区完成预合并。' },
      { seq: 5, id: 'sb_5', kind: 'post', stepKey: 'verifier:4', callId: 'call_v1', roleId: 'verifier',
        instanceId: 'verifier', label: '独立验收', companionId: 'a', companionName: '甲', mentions: [] },
      { seq: 6, id: 'sb_6', kind: 'system', text: '独立验收通过。' },
      { seq: 7, id: 'sb_7', kind: 'post', stepKey: 'coordinator:5', roleId: 'coordinator',
        instanceId: 'coordinator', label: '协调员', companionId: 'a', companionName: '甲', mentions: [] },
      { seq: 8, id: 'sb_8', kind: 'system', text: '已安全同步 2 处文件变更至主工作区。' }
    );
    run.status = 'done';
    const doneCard = f.W.renderCard(msg);
    assert.equal(withClass(doneCard, 'wf-swarm-board').length, 1);
    assert.equal(withClass(doneCard, 'wf-swarm-system').length, 3);
    assert.equal(withClass(doneCard, 'wf-card-notes').length, 0, 'system notices already on the board are not duplicated below');
    assert.equal(withClass(doneCard, 'wf-conclusion').length, 1);
    assert.match(summaryText(doneCard), /所有并行改动已预合并验绿并安全写回/);
    if (language === 'en') {
      const boardText = textOf(withClass(doneCard, 'wf-swarm-board')[0]);
      assert.match(boardText, /pre-merged in the temporary staging tree/);
      assert.match(boardText, /Synced 2 file changes to the main workspace/);
      assert.match(f.context.StarportI18n.notice('无效点名：@行动席 1-9。'), /Invalid mentions: @Action Seat 1-9/);
      assert.match(f.context.StarportI18n.notice('独立验收未通过：独立验收。'), /failed: Independent Verifier/);
      assert.match(f.context.StarportI18n.notice('快照清单：sandbox/manifest.json'), /Snapshot manifest: sandbox\/manifest.json/);
    }

    // 3. Failure state prefers translated terminal failureReason
    run.status = 'failed';
    run.failureReason = '写回前检测到主工作区目标文件在协作期间已被外部修改（src/app.js），为保护本地改动未覆盖任何文件，合并快照已保留在：/tmp/swarm-preserved';
    const failedCard = f.W.renderCard(msg);
    assert.equal(failedCard.classList.contains('failed-run'), true);
    assert.match(summaryText(failedCard), language === 'en'
      ? /Target files in your working folder were modified externally during collaboration \(src\/app\.js\)/
      : /写回前检测到主工作区目标文件在协作期间已被外部修改/);

    // 4. Legacy builtin_all_hands card stored with old name '伙计们！出动！' displays localized new name cleanly
    const legacyCard = f.W.renderCard({
      created: '2026-11-01T00:00:00Z',
      details: {
        workflowRun: {
          id: 'legacy_ah', kind: 'collab', collabEngine: 'orchestrate',
          collabId: 'builtin_all_hands', collabName: '伙计们！出动！',
          status: 'done', steps: [{ key: 'lead', companionId: 'a', companionName: '甲', status: 'done', output: '旧卡结论' }]
        }
      }
    });
    assert.match(textOf(legacyCard), language === 'en' ? /Scout, aim, fire!/ : /军师点头再动手/);
  }
});

test('English sidebar translates the duties of the swarm and strategist seats', async () => {
  const f = fixture({ language: 'en', collabMounts: [
    { id: 'swarm', chatId: 'chat', collabId: 'builtin_swarm', active: true, assignments: { coordinator: 'a', worker_1: 'b' }, blockers: [] },
    { id: 'strategy', chatId: 'chat', collabId: 'builtin_all_hands', active: true, assignments: { commander: 'a', builder: 'b' }, blockers: [] }
  ] });
  await f.W.load();
  for (const id of ['builtin_swarm', 'builtin_all_hands']) {
    f.W.selectSidebarCollab(id);
    const section = f.W.collabSection('chat', 'room');
    const titles = withClass(section, 'collab-seat-name').map(node => node.getAttribute('title'));
    assert.equal(titles.length, 5);
    for (const title of titles) {
      assert.match(title, /[A-Za-z]+ [A-Za-z]+/);
      assert.doesNotMatch(title, /\p{Script=Han}/u);
    }
  }
});
