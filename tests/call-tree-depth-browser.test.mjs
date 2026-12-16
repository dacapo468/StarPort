import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

const screenshots = process.env.STARPORT_CALL_TREE_DEPTH_SCREENSHOTS;
const options = { skip: !existsSync(edge), timeout: 45000 };
const treeSelector = '.wf-call-tree:not(.wf-native-tree)';
const js = JSON.stringify;

function makeChain(prefix, count, started) {
  return Array.from({ length: count }, (_, index) => ({
    key: `${prefix}-${index + 1}`,
    callId: `${prefix}-${index + 1}`,
    parentCallId: index === 0 ? null : `${prefix}-${index}`,
    companionId: 'depth-fixture-worker', companionName: '里维', provider: 'codex', gearName: 'Sol',
    task: index === count - 1 ? '核对最后一组结果并回报' : '拆分任务并汇总下级结果',
    status: 'waiting', started
  }));
}

async function setup(t, mode, calls) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-call-depth-'));
  const registry = {
    list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
    resolve: () => ({ command: process.execPath }), probe: async () => ({ loggedIn: true }), record() {}
  };
  const hub = createHub({ dataDir: join(dir, 'data'), pluginDir: join(dir, 'plugins'),
    port: 0, mobilePort: 0, registry, muteAlerts: true });
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  });
  const { store, workflows } = hub;
  const collaboration = mode === 'collaboration';
  const title = collaboration ? '深层调用 · 协作' : '深层调用 · 普通对话';
  const room = store.workbench.create({ name: '调用树浏览器回归', workspace: dir });
  const chat = store.newChat({ project_id: room.id, project_bound: 1, world_visible: 0,
    provider: 'codex', title, workspace: dir });
  store.message(chat.id, 'user', 'codex', '请逐层拆分验收任务，并汇总各层结果。');
  const workId = 'call-depth-work';
  const started = calls[0].started;
  const lead = { key: 'lead', companionId: 'depth-fixture-lead', companionName: '艾尔文',
    provider: 'codex', gearName: 'Astra', status: 'running', started };
  const run = { id: 'call-depth-collaboration', kind: 'collab', collabEngine: 'orchestrate',
    title: '艾尔文和里维', status: 'running', started, steps: [lead, ...calls] };
  const reply = store.message(chat.id, 'assistant', collaboration ? null : 'codex', '', 'running', {
    liveRevision: 1,
    ...(collaboration ? { workflowRun: run } : { workId, replyAuthor: { name: '艾尔文', gearName: 'Astra' } })
  });
  const directCalls = new Map();
  if (!collaboration) {
    for (const step of calls) {
      const message = store.message(chat.id, 'assistant', null, '', 'running', {
        liveRevision: 1, workflowRun: { id: step.callId, kind: 'call', workId,
          parentCallId: step.parentCallId, status: step.status, started, steps: [step] }
      });
      directCalls.set(step.callId, message);
    }
  }
  const saveLive = message => {
    message.details.liveRevision++;
    store.saveMessage(message);
    workflows.broadcastRaw('message', { chatId: chat.id, chat: store.chat(chat.id), message });
  };
  const changeCall = (step, fields) => {
    Object.assign(step, fields);
    const message = directCalls.get(step.callId);
    if (message) {
      message.details.workflowRun.status = step.status;
      message.status = step.status === 'running' ? 'running' : 'complete';
    }
    saveLive(message || reply);
  };
  const finish = () => {
    const ended = new Date().toISOString();
    for (const step of [lead, ...calls]) {
      if (step.status === 'running' || step.status === 'waiting') Object.assign(step, { status: 'done', ended });
      const message = directCalls.get(step.callId);
      if (!message) continue;
      Object.assign(message.details.workflowRun, { status: step.status, ended });
      message.status = 'complete';
      saveLive(message);
    }
    Object.assign(run, { status: 'done', ended });
    reply.details.endedAt = ended;
    reply.status = 'complete';
    saveLive(reply);
  };

  browser = await startEdge(join(dir, 'profile'));
  await browser.viewport(1400, 900);
  await browser.call('Page.navigate', { url: 'http://127.0.0.1:' + await hub.listen() });
  await browser.wait('document.readyState === "complete" && state.chats.length && StarportWorkflows.status === "ready"');
  await browser.evaluate(`applyLanguage('zh'); StarportTheme.set('deep-space'); openChat(${js(chat.id)})`);
  if (!collaboration) {
    // Fetch earlier pages through the normal chat API before comparing the full call chain.
    await browser.evaluate(`loadOlderMessages({ includeMessageId: ${js(reply.id)} })`);
    await browser.wait(`state.messages.some(message => message.id === ${js(reply.id)})`, 'Direct reply loaded with its calls');
  }
  const card = `#messages > [data-message-id="${reply.id}"] > .wf-card`;
  const tree = `${card} ${treeSelector}`;
  await browser.wait(`document.querySelector(${js(tree)})?.open`, 'Running call tree opened');
  return { ...browser, card, tree, changeCall, finish };
}

const query = selector => `document.querySelector(${js(selector)})`;
const rows = tree => `${tree} [data-call-id]`;
const callRow = (tree, id) => `${tree} [data-call-id="${id}"]`;
const visibleCalls = (browser, tree) => browser.evaluate(
  `[...document.querySelectorAll(${js(rows(tree))})].filter(row => row.getClientRects().length > 0).map(row => row.dataset.callId)`);

for (const mode of ['collaboration', 'direct']) {
  test(`Edge folds and reveals a 100-level ${mode} call chain`, options, async t => {
    const chain = makeChain('long', 100, new Date().toISOString());
    const browser = await setup(t, mode, chain);
    const { tree, card, evaluate, wait, click, changeCall, finish } = browser;
    const fold = `${tree} .wf-call-fold`;
    const toggle = `${fold} .wf-call-fold-toggle`;
    const hint = `${fold} .wf-call-fold-error`;
    const last = callRow(tree, 'long-100');
    const collapsed = ['long-1', 'long-2', 'long-100'];
    assert.deepEqual(await visibleCalls(browser, tree), collapsed);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll(${js(rows(tree))}))
      .filter(row => row.getClientRects().length).map(row => Number(row.closest('[data-call-depth]').dataset.callDepth))`), [1, 2, 100]);
    assert.match(await evaluate(`${query(last)}.querySelector('.wf-call-depth').textContent`), /第\s*100\s*层/);
    assert.match(await evaluate(`${query(toggle)}.textContent`), /中间\s*97\s*层/);
    assert.equal(await evaluate(`${query(toggle)}.getAttribute('aria-expanded')`), 'false');
    await click(toggle);
    assert.deepEqual(await visibleCalls(browser, tree), chain.map(step => step.callId));
    const revealed = await evaluate(`[...${query(fold + ' .wf-call-fold-body')}.querySelectorAll(':scope > .wf-call-branch')].map(row => ({
      left: row.getBoundingClientRect().left, label: row.querySelector('.wf-call-depth').textContent
    }))`);
    assert.deepEqual(revealed.map(row => row.label.replace(/\s/g, '')), chain.slice(2, -1).map((_, i) => `第${i + 3}层`));
    assert.equal(new Set(revealed.map(row => row.left)).size, 1);

    changeCall(chain.at(-1), { status: 'running' });
    await wait(`!!${query(last + ' .wf-step-status.running')}`, 'Tail status updates through the live feed');
    assert.equal(await evaluate(`${query(toggle)}.getAttribute('aria-expanded')`), 'true');
    await click(toggle);
    assert.deepEqual(await visibleCalls(browser, tree), collapsed);
    if (mode === 'direct') {
      const middle = callRow(tree, 'long-42');
      assert.equal(await evaluate(`findMessageTarget(${query(middle)}.dataset.callMessageId, { open: true }).target.open`), true);
      assert.equal(await evaluate(`${query(toggle)}.getAttribute('aria-expanded')`), 'true');
      await click(toggle);
    }

    const failure = '本层验收失败，请检查输入文件';
    changeCall(chain[23], { status: 'failed', error: failure });
    await wait(`${query(hint)}?.textContent.includes('24')`, 'Hidden error announcement updates through the live feed');
    assert.deepEqual(await visibleCalls(browser, tree), collapsed);
    if (screenshots && mode === 'collaboration') {
      await mkdir(screenshots, { recursive: true });
      await evaluate(`${query(card)}.scrollIntoView({ block: 'center' })`);
      await browser.screenshot(join(screenshots, '01-folded-zh.png'));
    }

    await browser.viewport(390, 850, true);
    await wait(`innerWidth === 390 && !document.querySelector('#conversation:is(.sticking-bottom, .prepending-history)')`,
      'Narrow viewport and its history scroll have settled');
    await click(hint);
    const failedRow = callRow(tree, 'long-24');
    await wait(`${query(toggle)}.getAttribute('aria-expanded') === 'true'`, 'Activating the error hint opens the folded span');
    assert.equal(await evaluate(`${query(failedRow)}.contains(document.activeElement)`), true);
    const detail = failedRow + ' .wf-step-error';
    const errorPosition = () => evaluate(`(() => {
      const viewport = document.querySelector('#conversation').getBoundingClientRect();
      const error = ${query(detail)};
      const rect = error?.getBoundingClientRect();
      return { text: error?.textContent, height: rect?.height, top: rect?.top,
        bottom: rect?.bottom, viewportTop: viewport.top, viewportBottom: viewport.bottom };
    })()`);
    const position = await until(async () => {
      const rect = await errorPosition();
      return rect.height > 0 && rect.top >= rect.viewportTop - 1 && rect.bottom <= rect.viewportBottom + 1 && rect;
    }, 'Located error detail becomes visible in the conversation viewport');
    assert.equal(position.text, failure);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll(${js([card, tree, tree + ' .wf-step-head',
      tree + ' .wf-direct-call-head', fold + ' .wf-call-fold-head'].join(','))})]
      .filter(node => node.scrollWidth > node.clientWidth + 1)
      .map(node => [node.className, node.scrollWidth, node.clientWidth])`), []);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
    if (screenshots && mode === 'collaboration') {
      await evaluate(`${query(failedRow)}.scrollIntoView({ block: 'center' })`);
      await browser.screenshot(join(screenshots, '02-expanded-error-zh-390.png'));
    }

    finish();
    await wait(`${query(card)}?.classList.contains('done')`, 'Call card completes through the live feed');
    assert.match(await evaluate(`${query(card + ' .wf-card-call-count')}.textContent`), /100\s*次调用/);
    const head = `${card} > .wf-card-head[aria-expanded="false"]`;
    if (await evaluate(`!!${query(head)}`)) await click(head);
    assert.equal(await evaluate(`${query(tree)}.open`), false);
    await click(tree + ' > summary');
    assert.match(await evaluate(`${query(tree + ' > summary')}.textContent`), /100\s*次调用/);
    assert.deepEqual(browser.errors, []);
  });
}

test('Edge keeps collapsed spans independent within parallel call branches', options, async t => {
  const started = new Date().toISOString();
  const trunk = makeChain('trunk', 5, started);
  const left = makeChain('left', 7, started);
  const right = makeChain('right', 5, started);
  left[0].parentCallId = right[0].parentCallId = trunk.at(-1).callId;
  const browser = await setup(t, 'collaboration', [...trunk, ...left, ...right]);
  const { tree, click, wait, changeCall } = browser;
  const foldToggle = count => `${tree} [data-call-fold-count="${count}"] .wf-call-fold-toggle`;
  const visibleTrunk = ['trunk-1', 'trunk-2', 'trunk-5'];
  const leftIds = left.map(step => step.callId);
  const rightIds = right.map(step => step.callId);
  assert.deepEqual(await visibleCalls(browser, tree), [...visibleTrunk, 'left-7', 'right-5']);
  await click(foldToggle(6));
  assert.deepEqual(await visibleCalls(browser, tree), [...visibleTrunk, ...leftIds, 'right-5']);
  changeCall(right[2], { status: 'failed', error: '右侧分支验收失败' });
  const rightHint = `${tree} [data-call-fold-count="4"] .wf-call-fold-error`;
  await wait(`${query(rightHint)}?.textContent.includes('8')`);
  assert.deepEqual(await visibleCalls(browser, tree), [...visibleTrunk, ...leftIds, 'right-5']);
  await click(rightHint);
  assert.deepEqual(await visibleCalls(browser, tree), [...visibleTrunk, ...leftIds, ...rightIds]);
  await click(foldToggle(6));
  assert.deepEqual(await visibleCalls(browser, tree), [...visibleTrunk, 'left-7', ...rightIds]);
  assert.deepEqual(browser.errors, []);
});
