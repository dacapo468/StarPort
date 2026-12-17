import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

const answer = [
  '这是伙伴的回复。正文有 **粗体**、[链接](https://example.com/) 和代码。',
  '',
  '~~~js',
  'const value = 42;',
  '~~~'
].join('\n');
const shots = process.env.STARPORT_REPLY_SCREENSHOTS;
const mentionShots = process.env.STARPORT_MENTION_SCREENSHOTS;
const themes = ['sea', 'deep-space', 'light'];
const callTreeShots = process.env.STARPORT_CALL_TREE_SCREENSHOTS;

test('Edge nests same-partner calls and native agents within collaboration and single mentions',
  { skip: !existsSync(edge), timeout: 45000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-call-tree-'));
    const registry = {
      list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
      resolve: () => ({ command: process.execPath }), probe: async () => ({ loggedIn: true }), record() {}
    };
    const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, registry });
    let browser;
    t.after(async () => {
      await browser?.close();
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    });
    const { store, workflows } = hub;
    const room = store.workbench.create({ name: '调用树回归', workspace: dir });
    const chat = store.newChat({ project_id: room.id, project_bound: 1, world_visible: 0, provider: 'codex', title: '调用树', workspace: dir });
    const started = new Date().toISOString();
    const lead = { key: 'lead', companionId: 'same_partner', companionName: 'ChatGPT', provider: 'codex', gearName: 'astra', status: 'running', started };
    const selfCall = (id, parent, gearName, fields = {}) => ({ ...lead, key: id, callId: id, parentCallId: parent, gearName,
      task: 'Assigned task ' + id, ...fields });
    const desk = store.newChat({ provider: 'codex', workspace: dir, options: { desk: { call: true } } });
    store.message(desk.id, 'user', 'codex', 'Review the nested call');
    const deskReply = store.message(desk.id, 'assistant', 'codex', '', 'running', {
      liveRevision: 1,
      subagents: [
        { id: 'native-parent', name: 'Native reviewer', task: 'Review public output', status: 'running' },
        { id: 'native-child', name: 'Native researcher', parentId: 'native-parent', status: 'complete' }
      ],
      activity: [{ id: 'native-answer', kind: 'text', scope: 'native-child', phase: 'final_answer', status: 'complete', text: 'Native final reply' }]
    });
    const steps = [lead, selfCall('other-gear', null, 'sol'), selfCall('same-gear', 'other-gear', 'sol', {
      deskChatId: desk.id, deskMessageId: deskReply.id
    }),
      selfCall('missing-parent', 'unloaded', 'astra')];
    const message = store.message(chat.id, 'assistant', null, '', 'running', { liveRevision: 1, workflowRun: {
      id: 'tree-collaboration', kind: 'collab', collabEngine: 'orchestrate', title: '同伙伴协作', status: 'running', started, steps
    } });
    const mention = store.message(chat.id, 'assistant', null, '', 'complete', { workflowRun: {
      id: 'single-at', workId: 'single-work', kind: 'adhoc', status: 'done', started, steps: [{ ...lead, status: 'done' }]
    } });
    const mentionCall = store.message(chat.id, 'assistant', null, '', 'complete', { workflowRun: {
      id: 'single-child', workId: 'single-work', kind: 'call', parentCallId: null, status: 'done', started,
      steps: [{ ...lead, status: 'done', output: 'Single mention delegated reply' }]
    } });
    browser = await startEdge(join(dir, 'profile'));
    const { evaluate, wait, click, call, viewport, screenshot, errors } = browser;
    const collaboration = '[data-run-id="tree-collaboration"]';
    const tree = collaboration + ' .wf-call-tree:not(.wf-native-tree)';
    const nested = tree + ' .wf-call-children [data-call-id="same-gear"]';
    const native = nested + ' .wf-native-tree';
    const nativeChild = native + ' .wf-call-children [data-subagent-id="native-child"]';
    await viewport(1400, 940);
    await call('Page.navigate', { url: 'http://127.0.0.1:' + await hub.listen() });
    await wait('document.readyState === "complete" && state.chats.length && StarportWorkflows.status === "ready"');
    await evaluate(`applyLanguage('zh'); openChat(${JSON.stringify(chat.id)})`);
    await wait(`$(${JSON.stringify(nativeChild)})?.isConnected`);
    assert.equal(await evaluate(`$(${JSON.stringify(tree)}).open && $(${JSON.stringify(native)}).open`), true);
    assert.equal(await evaluate(`$(${JSON.stringify(nested + ' .wf-call-toggle')}).getAttribute('aria-expanded')`), 'false');
    assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(collaboration + ' [data-call-id]')}).length`), 3);
    assert.equal(await evaluate(`!!$(${JSON.stringify(tree + ' .wf-call-rows > .wf-call-branch > [data-call-id="missing-parent"]')})`), true);
    assert.equal(await evaluate(`$(${JSON.stringify(nested + ' .wf-step-meta')}).textContent.includes('sol')`), true);
    await click(nested + ' .wf-call-toggle');
    await click(nativeChild + ' > summary');
    assert.equal(await evaluate(`$(${JSON.stringify(nativeChild)}).open &&
      !$(${JSON.stringify(native + ' [data-subagent-id="native-parent"]')}).open`), true);
    assert.match(await evaluate(`$(${JSON.stringify(nativeChild)}).textContent`), /Native final reply/);
    assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(nested + ' [data-subagent-id="native-child"]')}).length`), 1);
    if (callTreeShots) {
      await mkdir(callTreeShots, { recursive: true });
      await evaluate(`StarportTheme.set('deep-space'); $(${JSON.stringify(collaboration)}).scrollIntoView({block:'start'})`);
      await screenshot(join(callTreeShots, '01-collaboration-deep-space-zh.png'));
    }
    await viewport(390, 850, true);
    await evaluate(`applyLanguage('en'); StarportTheme.set('light'); $(${JSON.stringify(nested)}).scrollIntoView({block:'center'})`);
    assert.match(await evaluate(`$(${JSON.stringify(native + ' > summary')}).textContent`), /Native subagents.*2 agents/);
    if (callTreeShots) await screenshot(join(callTreeShots, '02-call-tree-light-en-390.png'));
    assert.deepEqual(await evaluate(`[...$(${JSON.stringify(tree)}).querySelectorAll('summary,.wf-step-head')]
      .filter(node=>node.scrollWidth>node.clientWidth+1).map(node=>[node.textContent,node.scrollWidth,node.clientWidth])`), []);

    message.details.liveRevision++;
    message.status = 'complete';
    message.details.workflowRun.status = 'done';
    for (const step of steps) step.status = 'done';
    deskReply.status = 'complete';
    deskReply.details.liveRevision++;
    deskReply.details.subagents[0].status = 'complete';
    store.saveMessage(deskReply);
    workflows.broadcastRaw('message', { chatId: desk.id, chat: store.chat(desk.id), message: deskReply });
    store.saveMessage(message);
    workflows.broadcastRaw('message', { chatId: chat.id, chat: store.chat(chat.id), message });
    await wait(`$(${JSON.stringify(collaboration)})?.classList.contains('done')`);
    assert.match(await evaluate(`$(${JSON.stringify(collaboration + ' .wf-card-call-count')}).textContent`), /Calls: 3.*2 agents/);
    await click(collaboration + ' .wf-card-head[aria-expanded="false"]');
    assert.equal(await evaluate(`$(${JSON.stringify(tree)}).open`), false);
    await click(tree + ' > summary');
    assert.equal(await evaluate(`$(${JSON.stringify(nested + ' .wf-call-toggle')}).getAttribute('aria-expanded')`), 'true');
    assert.equal(await evaluate(`$(${JSON.stringify(native)}).open`), false);
    assert.match(await evaluate(`$(${JSON.stringify(tree + ' > summary')}).textContent`), /Calls: 3/);
    assert.equal(await evaluate(`!!$('#messages > [data-message-id="${mentionCall.id}"]')`), false);
    assert.equal(await evaluate(`findMessageTarget(${JSON.stringify(mentionCall.id)}, { open:true }).row.dataset.messageId`), mention.id);
    assert.deepEqual(errors, []);
  });

test('a direct reply owns its live and historical companion calls', { skip: !existsSync(edge), timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-direct-calls-'));
  const update = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const startAgents = Promise.withResolvers();
  let browser;
  const callTool = async (tools, companion, task) => tools.call('starport_companion_call', { companion, task });
  const collect = async (tools, callId) => {
    let result;
    do {
      result = await tools.call('starport_companion_wait', { callId, seconds: 1 });
    } while (result.status === 'running');
    return result;
  };
  const hub = createHub({
    dataDir: join(dir, 'data'), port: 0, mobilePort: 0, muteAlerts: true,
    registry: {
      list: async () => ['claude', 'codex'].map(id => ({ ...PROVIDERS[id], installed: true, loggedIn: true })),
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {}
    },
    implementations: {
      claude: async ({ emit, contextTools }) => {
        emit({ type: 'activity', item: { id: 'prep', kind: 'text', phase: 'commentary', text: '先收集结果。', status: 'complete' } });
        emit({ type: 'subagent', id: 'native-direct', name: '原生复核员', task: '检查运行记录', status: 'running' });
        const review = await callTool(contextTools, '测试复核', '转给测试执行验收');
        const result = await collect(contextTools, review.callId);
        await update.promise;
        emit({ type: 'activity', item: { id: 'wrap', kind: 'thinking', text: '已收集结果，正在汇总。', status: 'complete' } });
        await finish.promise;
        emit({ type: 'subagent', id: 'native-direct', status: 'complete' });
        emit({ type: 'final-answer', text: '主伙伴的最终回复。\n\n' + result.output });
      },
      codex: async ({ prompt, emit, contextTools, signal }) => {
        const task = prompt.match(/## .+ 交给你的任务\n([^\n]+)/)?.[1];
        if (task === '转给测试执行验收') {
          const nested = await callTool(contextTools, '测试执行', '持续运行直到停止');
          const result = await collect(contextTools, nested.callId);
          emit({ type: 'final-answer', text: '复核伙伴的完整回复。\n\n停止结果：' + result.status });
          return;
        }
        emit({ type: 'activity', item: { id: 'child-process', kind: 'tool', name: '核对内容', status: 'complete', output: '完整过程细节' } });
        await startAgents.promise;
        for (let index = 1; index <= 5; index++) {
          emit({ type: 'subagent', id: 'desk-native-' + index, name: '原生工位 ' + index, task: '核对分工 ' + index, status: 'running' });
        }
        emit({ type: 'activity', item: { id: 'desk-native-output', kind: 'tool', name: '核对', scope: 'desk-native-1',
          status: 'complete', output: '只在展开原生行后读取的详细输出' } });
        emit({ type: 'subagent', id: 'desk-native-1', status: 'complete' });
        await new Promise(resolve => signal.aborted ? resolve() : signal.addEventListener('abort', resolve, { once: true }));
        signal.throwIfAborted();
      }
    }
  });
  t.after(async () => {
    startAgents.resolve();
    update.resolve();
    finish.resolve();
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  });

  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const { store, workflows } = hub;
  workflows.saveSettings({ companionCallMode: 'auto' });
  const deskReads = [];
  const deskTurn = workflows.deskTurn.bind(workflows);
  workflows.deskTurn = (deskId, messageId, options) => {
    deskReads.push({ deskId, messageId, outline: !!options?.outline });
    return deskTurn(deskId, messageId, options);
  };
  workflows.deskPollMs = 20;
  const project = store.workbench.create({ name: '伙伴调用验收', workspace: dir });
  const chat = store.newChat({ project_id: project.id, project_bound: 1, world_visible: 0, provider: 'claude', title: '主伙伴调用', workspace: dir });
  workflows.createCompanion({model:'fixture-model', name: '测试执行', provider: 'codex' }, { id: 'call_worker' });
  workflows.createCompanion({model:'fixture-model', name: '测试复核', provider: 'codex' }, { id: 'call_reviewer' });
  const lead = workflows.createCompanion({ name: '测试主伙伴', provider: 'claude', avatarImage: 'claude.png',
    gearVersion: 2, gears: [{ id: 'lead_gear', name: '主档位', provider: 'claude', model: 'test-model' }]
  }, { id: 'call_lead' });
  workflows.bindWorkbenchCompanion(chat, { companionId: lead.id, gearId: 'lead_gear' });
  browser = await startEdge(join(dir, 'profile'));
  const { evaluate, wait, call, viewport, click, errors, screenshot } = browser;
  const chatId = JSON.stringify(chat.id);
  const card = '#messages .wf-direct-call-card';
  const mainStatus = card + ' > .wf-card-head .wf-status';
  const sections = card + ' .wf-direct-call';
  const reviewer = card + ' .wf-call-rows > .wf-call-branch > .wf-direct-call';
  const child = card + ' .wf-call-children > .wf-call-branch > .wf-direct-call';
  const deskNative = child + ' + .wf-desk-native .wf-native-tree';

  await viewport(1380, 900);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('document.readyState === "complete" && state.chats.length && StarportWorkflows.status === "ready"');
  await evaluate('applyLanguage("zh"); openChat(' + chatId + ')');
  const turn = await hub.runner.start(chat.id, '请做一轮多层伙伴调用。');
  await wait(`document.querySelectorAll('${sections}').length === 2 && !!$('${child} .wf-step-status.running')`);
  assert.deepEqual(await evaluate(`[...$('${card} > .wf-card-head').querySelectorAll('strong,.message-model')].map(node => node.textContent)`),
    ['测试主伙伴', '主档位']);
  assert.match(await evaluate(`$('${card} > .wf-card-head img').getAttribute('src')`), /claude\.png/);
  assert.equal(await evaluate(`document.querySelectorAll('#messages > .message.assistant').length`), 1);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${sections}')].map(node => [node.querySelector('strong').textContent, node.open])`),
    [['测试复核', false], ['测试执行', false]]);
  assert.match(await evaluate(`$('${child} .wf-direct-call-preview').title`), /测试复核 → 测试执行/);
  assert.equal(await evaluate(`$('${card} .wf-call-tree:not(.wf-native-tree)').open`), true);
  assert.equal(await evaluate(`$('${card} .wf-native-tree').open && !!$('${card} [data-subagent-id="native-direct"]')`), true);
  assert.doesNotMatch(await evaluate(`$('${card}').textContent`), /不限总时长|@ 调用/);
  await wait(`$('${child}')?.nextElementSibling?.dataset.deskKey`);
  const deskKey = await evaluate(`$('${child}').nextElementSibling.dataset.deskKey`);
  const [deskId, deskMessageId] = deskKey.split(':');
  const readsForChild = () => deskReads.filter(read => read.deskId === deskId && read.messageId === deskMessageId);
  assert.ok(store.messageById(deskId, deskMessageId));
  await wait(`performance.getEntriesByType('resource').some(entry=>entry.name.endsWith('/desks/${deskId}/turns/${deskMessageId}'))`);
  startAgents.resolve();
  await wait(`document.querySelectorAll('${deskNative} [data-subagent-id]').length === 5 &&
    $('${deskNative} [data-subagent-id="desk-native-1"]').dataset.status === 'complete'`);
  assert.equal(await evaluate(`$('${child}').open`), false);
  if (callTreeShots) {
    await mkdir(callTreeShots, { recursive: true });
    await evaluate(`StarportTheme.set('deep-space'); $('${deskNative}').scrollIntoView({block:'center'})`);
    await screenshot(join(callTreeShots, '03-direct-desk-five-live.png'));
  }

  await click(card + ' > .wf-card-head');
  const childId = await evaluate(`$('${child}').dataset.callMessageId`);
  const reviewerId = await evaluate(`$('${reviewer}').dataset.callMessageId`);
  assert.equal(await evaluate(`findMessageTarget(${JSON.stringify(childId)}, { open: true }).target.open`), true);
  await click(child + ' .native-workflow > summary');
  await wait(`!!$('${child} .native-tool')`);
  await click(child + ' .wf-call-stop');
  await wait(`$('${child} .wf-step-status')?.classList.contains('stopped') &&
    $('${reviewer} .wf-step-status')?.classList.contains('done')`);
  assert.equal(await evaluate(`$('${mainStatus}').textContent`), '运行中');
  assert.equal(await evaluate(`$('${child}').open`), true);
  await click(reviewer + ' > summary');
  await wait(`$('${reviewer} .native-final-answer')?.textContent.includes('复核伙伴的完整回复。')`);
  await click(reviewer + ' > summary');
  await click(child + ' > summary');

  // A later streaming update keeps the open card and its already mounted call sections.
  await click(card + ' > .wf-card-body > .native-activity > .native-workflow > summary');
  await evaluate(`window.cardBeforeUpdate = $('${card}'); window.callsBeforeUpdate = $('${sections}');`);
  update.resolve();
  await wait(`!!$('${card} [data-activity-id="wrap"]')`);
  assert.equal(await evaluate(`$('${card}') === window.cardBeforeUpdate && $('${sections}') === window.callsBeforeUpdate`), true);
  finish.resolve();
  await turn.done;
  await wait(`$('${card}.done > .wf-card-body > .native-activity > .native-final-answer')?.textContent.includes('主伙伴的最终回复。')`);
  assert.equal(await evaluate(`$('${card} .wf-call-tree:not(.wf-native-tree)').open`), false);
  assert.match(await evaluate(`$('${card} .wf-call-tree:not(.wf-native-tree) > summary').textContent`), /5 个子任务/);
  assert.equal(await evaluate(`$('${card} .wf-native-tree').open`), false);
  assert.equal(await evaluate(`$('${card} > .wf-card-head .live-elapsed').hasAttribute('data-live-since')`), false);
  assert.equal(await evaluate(`$('${card} > .wf-card-body > .message-actions .message-copy').hidden`), false);
  assert.deepEqual(await evaluate(`(() => {
    const messages = state.messages;
    const calls = messages.filter(row => row.details?.workflowRun?.kind === 'call').reverse();
    const root = messages.find(row => row.id === ${JSON.stringify(turn.assistant.id)});
    const rows = input => projectCollaborationRows(input, ${chatId}).map(({ msg }) => [msg.id, msg.companionCalls?.map(call => call.id) ?? []]);
    return [rows(calls), rows([...calls, root]), rows([...calls, root, { ...root, id: 'ambiguous' }])];
  })()`), [
    [[childId, []], [reviewerId, []]],
    [[turn.assistant.id, [reviewerId, childId]]],
    [[childId, []], [reviewerId, []], [turn.assistant.id, []], ['ambiguous', []]]
  ]);

  deskReads.length = 0;
  await call('Page.reload');
  await wait(`document.querySelector('${card}.done > .wf-card-body > .native-activity > .native-final-answer')?.textContent.includes('主伙伴的最终回复。')`);
  assert.equal(await evaluate(`[...document.querySelectorAll('${sections}')].every(node => !node.open)`), true);
  assert.deepEqual(deskReads, []);
  await viewport(390, 850, true);
  await click(card + ' .wf-call-tree:not(.wf-native-tree) > summary');
  await wait(`$('${deskNative} > summary')?.textContent.includes('5 个子任务')`);
  assert.deepEqual(readsForChild().map(read => read.outline), [true]);
  assert.equal(await evaluate(`$('${child}').open || $('${deskNative}').open`), false);
  if (callTreeShots) {
    await evaluate(`StarportTheme.set('light'); $('${deskNative}').scrollIntoView({block:'center'})`);
    await screenshot(join(callTreeShots, '04-direct-desk-history-390.png'));
  }
  await click(deskNative + ' > summary');
  await wait(`document.querySelectorAll('${deskNative} [data-subagent-id]').length === 5`);
  assert.deepEqual(readsForChild().map(read => read.outline), [true]);
  await click(deskNative + ' [data-subagent-id="desk-native-1"] > summary');
  await wait(`!!$('${deskNative} [data-activity-id="desk-native-output"]')`);
  await click(deskNative + ' [data-activity-id="desk-native-output"] > summary');
  await wait(`$('${deskNative}').textContent.includes('只在展开原生行后读取的详细输出')`);
  assert.deepEqual(readsForChild().map(read => read.outline), [true, false]);
  assert.equal(await evaluate(`[...document.querySelectorAll('${sections} > summary, ${card} > .wf-card-head')]
    .every(node => node.scrollWidth <= node.clientWidth + 1)`), true);
  assert.deepEqual(errors, []);
});

test('direct and @ replies across streaming, completion and mobile', { skip: !existsSync(edge), timeout: 100000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-reply-ui-'));
  const nextChunk = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const multiFinish = Promise.withResolvers();
  const busyFinish = Promise.withResolvers();
  let approvalDecision;
  const stopped = [];
  let multi = false;
  let browser;
  const hub = createHub({
    dataDir: join(dir, 'data'), port: 0, mobilePort: 0, muteAlerts: true,
    mobileOptions: { scan: () => ({ lan: [{ name: "Test LAN", ip: "192.168.1.183" }] }), probe: async () => ({}) },
    registry: {
      list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {}
    },
    implementations: { codex: async ({ emit, setControl, signal, prompt, unattended }) => {
      emit({ type: 'activity', item: { id: 'thinking', kind: 'thinking', text: '核对排版。', status: 'complete' } });
      emit({ type: 'activity', item: { id: 'read', kind: 'tool', name: 'read_file', input: { path: 'style.css' }, output: '已读取。', status: 'complete' } });
      emit({ type: 'delta', text: answer });
      if (prompt.includes('先处理长任务') && !prompt.includes('[星港点名]') && !unattended) await busyFinish.promise;
      if (prompt.includes('请等待停止验证')) {
        const stop = Promise.withResolvers();
        setControl({ stop: stop.resolve });
        await stop.promise;
        stopped.push(!!unattended);
        signal.throwIfAborted();
      }
      if (!unattended && prompt.includes('请申请审批验证')) {
        const decision = Promise.withResolvers();
        setControl({ answer: async (_id, response) => {
          approvalDecision = response.decision;
          emit({ type: 'approval-resolved', id: 'permit' });
          decision.resolve();
        }, stop: decision.resolve });
        emit({ type: 'approval', request: { id: 'permit', kind: 'permission', params: { title: '批准读取测试文件' } } });
        await decision.promise;
      }
      if (multi) await multiFinish.promise;
      await nextChunk.promise;
      emit({ type: 'delta', text: '\n\n这段文字仍在流式更新。' });
      await finish.promise;
      emit({ type: 'final-answer', text: answer + '\n\n本次回复已完成。' });
    } }
  });
  t.after(async () => {
    nextChunk.resolve();
    finish.resolve();
    multiFinish.resolve();
    busyFinish.resolve();
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  });

  if (shots) await mkdir(shots, { recursive: true });
  if (mentionShots) await mkdir(mentionShots, { recursive: true });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  const { store, workflows } = hub;
  const partner = workflows.createCompanion({
    name: 'ChatGPT', provider: 'codex', avatar: '✦', avatarImage: 'chatgpt.png', gearVersion: 2,
    gears: [{ id: 'primary', name: 'Sol', provider: 'codex', model: 'gpt-6.2-sol' }]
  }, { id: 'comp_chatgpt' });
  const reviewer = workflows.createCompanion({
    name: 'Claude', provider: 'codex', avatar: '✦', avatarImage: 'claude.png', gearVersion: 2,
    gears: [{ id: 'primary', name: 'Review', provider: 'codex', model: 'fixture-review' }]
  }, { id: 'comp_claude' });
  const project = store.workbench.create({ name: '回复对比', workspace: dir });
  const chat = title => store.newChat({
    project_id: project.id, project_bound: 1, world_visible: 0, provider: 'codex', title, workspace: dir
  });
  const direct = chat('直接对话'), mention = chat('点名回复');
  workflows.bindWorkbenchCompanion(direct, { companionId: partner.id, gearId: 'primary' });
  browser = await startEdge(join(dir, 'browser'));
  const { evaluate, wait, click, viewport, call, screenshot } = browser;
  const open = async (client, chat) => {
    await client.evaluate('openChat(' + JSON.stringify(chat.id) + ')');
    await client.wait('state.chat?.id === ' + JSON.stringify(chat.id));
  };
  const shot = async name => {
    if (!shots) return;
    await evaluate("$('#conversation').scrollTo(0,0); document.activeElement?.blur()");
    await screenshot(join(shots, name + '.png'));
  };
  const selectTheme = theme => evaluate(`(() => {
    StarportTheme.set(${JSON.stringify(theme)});
    return new Promise(resolve => setTimeout(resolve, 220));
  })()`);
  const process = '#messages .native-workflow';
  const heading = process + ' > summary';
  const answerBlock = '#messages .native-final-answer';
  const cardHead = '#messages .wf-card-head';
  const cardAvatars = cardHead + ' .composer-avatars';
  const assertMentionHead = async label => {
    assert.equal(await evaluate(`$(${JSON.stringify(cardAvatars)})?.getAttribute('aria-label')`), label);
    assert.equal(await evaluate(`$(${JSON.stringify(cardHead + ' .wf-card-title strong')}) === null`), true);
  };
  const multiShots = async phase => {
    if (!mentionShots) return;
    for (const width of [1380, 390]) {
      await viewport(width, 850);
      for (const theme of ['sea', 'port', 'deep-space', 'light']) {
        await selectTheme(theme);
        await evaluate("$('#toast').hidden = true; $('.wf-mention-card').scrollIntoView({block:'start'})");
        await screenshot(join(mentionShots, width + '-' + theme + '-' + phase + '.png'));
      }
    }
    await viewport(1380, 1000);
  };
  const processOpen = () => evaluate(`$(${JSON.stringify(process)}).open`);
  const appearance = () => evaluate(`(async () => {
    const header = $('#messages .companion-reply-header');
    const body = $(${JSON.stringify(answerBlock)}).firstElementChild;
    // Compare the final theme colors, not an intermediate frame of the link transition.
    await Promise.allSettled(body.querySelector('a').getAnimations()
      .filter(animation => animation.transitionProperty === 'color').map(animation => animation.finished));
    const styles = (node, ...keys) => keys.map(key => getComputedStyle(node)[key]);
    const bounds = node => [node.getBoundingClientRect().left, node.getBoundingClientRect().width];
    return {
      name: header.querySelector('strong').textContent,
      gear: header.querySelector('.message-model').textContent,
      avatar: [header.querySelector('img').getAttribute('src'), ...bounds(header.querySelector('.room-avatar'))],
      header: styles(header.querySelector('strong'), 'fontSize', 'fontWeight', 'color'),
      font: styles(body, 'fontSize', 'lineHeight', 'color'),
      text: body.textContent,
      link: styles(body.querySelector('a'), 'color', 'textDecorationLine'),
      code: styles(body.querySelector('pre'), 'fontSize', 'lineHeight', 'padding', 'backgroundColor', 'borderRadius'),
      measure: bounds(body),
      process: styles($(${JSON.stringify(heading)}), 'padding', 'minHeight', 'fontSize')
    };
  })()`);
  const even = (direct, mention) => {
    assert.equal(mention.name, partner.name);
    assert.equal(mention.gear, 'Sol');
    assert.deepEqual(mention, direct);
  };

  await viewport(1380, 1000);
  await call('Page.navigate', { url: origin });
  await wait('document.readyState === "complete" && state.chats.length && StarportWorkflows.status === "ready"');
  await evaluate('applyLanguage("zh")');
  await open(browser, direct);
  const turn = await hub.runner.start(direct.id, '请检查回复排版。');
  await wait("!!$('#messages .native-final-answer pre')");
  assert.equal(await processOpen(), false);
  assert.equal(await evaluate("!!$('#messages .wf-card, #messages .message.assistant > button[aria-expanded]')"), false);
  const directStreaming = new Map();
  for (const theme of themes) {
    await selectTheme(theme);
    directStreaming.set(theme, await appearance());
    await shot(theme + '-direct-streaming');
  }
  await click(heading);
  await wait("!!$('#messages .native-tool')");
  if (shots) for (const theme of themes) {
    await selectTheme(theme);
    await shot(theme + '-direct-streaming-process');
  }
  await click(heading);

  await open(browser, mention);
  await workflows.dispatch(mention.id, { text: '@ChatGPT 请检查回复排版。' });
  await wait("!!$('#messages .wf-mention-card.running .native-final-answer pre')");
  await assertMentionHead('ChatGPT');
  assert.equal(await processOpen(), false);
  for (const theme of themes) {
    await selectTheme(theme);
    even(directStreaming.get(theme), await appearance());
    await shot(theme + '-mention-streaming');
  }
  await click(heading);
  await wait("!!$('#messages .native-tool') && !!$('#messages .native-final-answer pre')");
  if (shots) for (const theme of themes) {
    await selectTheme(theme);
    await shot(theme + '-mention-streaming-process');
  }
  await click(heading);
  nextChunk.resolve();
  await wait("$('#messages .native-final-answer')?.textContent.includes('仍在流式更新')");
  assert.equal(await processOpen(), false);
  finish.resolve();
  await turn.done;
  await wait("$('.wf-card.done .native-final-answer')?.textContent.includes('本次回复已完成')");
  await assertMentionHead('ChatGPT');
  assert.equal(await processOpen(), false);
  const mentionComplete = new Map();
  for (const theme of themes) {
    await selectTheme(theme);
    mentionComplete.set(theme, await appearance());
    await shot(theme + '-mention-complete');
  }
  if (shots) {
    await click(heading);
    await wait("!!$('#messages .native-thinking')");
    for (const theme of themes) {
      await selectTheme(theme);
      await shot(theme + '-mention-complete-process');
    }
    await click(heading);
  }
  assert.equal(await evaluate(`(() => {
    const head = $(${JSON.stringify(cardHead)});
    return head.getAttribute('aria-expanded') === 'true' &&
      document.getElementById(head.getAttribute('aria-controls')) === $('.wf-card-body');
  })()`), true);
  await click('.wf-card-collapse');
  assert.equal(await evaluate("$('.wf-card-body').hidden && document.activeElement === $('.wf-card-head')"), true);
  await evaluate("applyLanguage('en')");
  assert.equal(await evaluate("$('.wf-card-head').getAttribute('aria-expanded')"), 'false');
  await click(cardHead);
  await assertMentionHead('ChatGPT');
  assert.equal(await evaluate("$('.wf-card-collapse').textContent"), 'Collapse');
  assert.equal(await evaluate("$('.workflow-label').textContent"), 'View activity');
  assert.equal(await evaluate("$('.wf-step .message-copy').title"), await evaluate("$('.wf-step .message-copy').getAttribute('aria-label')"));
  assert.equal(await evaluate("$('.wf-step .message-copy').getAttribute('aria-label')"), 'Copy message');
  await evaluate("applyLanguage('zh')");

  await open(browser, direct);
  await wait("$('#messages .native-final-answer')?.textContent.includes('本次回复已完成')");
  for (const theme of themes) {
    await selectTheme(theme);
    even(await appearance(), mentionComplete.get(theme));
    await shot(theme + '-direct-complete');
  }
  if (shots) {
    await click(heading);
    await wait("!!$('#messages .native-thinking')");
    for (const theme of themes) {
      await selectTheme(theme);
      await shot(theme + '-direct-complete-process');
    }
    await click(heading);
  }

  await viewport(390, 850);
  const directNarrow = await appearance();
  await shot('narrow-direct-complete');
  await open(browser, mention);
  await wait("!!$('#messages .native-final-answer pre')");
  even(directNarrow, await appearance());
  assert.equal(await evaluate("$('#conversation').scrollWidth === $('#conversation').clientWidth"), true);
  await shot('narrow-mention-complete');

  const group = chat('多伙伴点名回复');
  workflows.bindWorkbenchCompanion(group, { companionId: partner.id, gearId: 'primary' });
  await open(browser, group);
  multi = true;
  await workflows.dispatch(group.id, { text: '@ChatGPT @Claude 请检查回复排版。' });
  await wait("document.querySelectorAll('.wf-card.running .native-final-answer pre').length === 2");
  await assertMentionHead('ChatGPT、Claude');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(cardAvatars + ' img')}),
    img => new URL(img.src).searchParams.get('name'))`), [partner.avatarImage, reviewer.avatarImage]);
  const assertPair = async () => {
    assert.equal(await evaluate("document.querySelectorAll('#messages > .message').length"), 2);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.wf-mention-reply .companion-reply-header strong'), node => node.textContent)"), ['ChatGPT', 'Claude']);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.wf-mention-reply .message-model'), node => node.textContent)"), ['Sol', 'Review']);
    assert.equal(await evaluate("!!$('.dispatch-step, .wf-mention-card details[open], .wf-mention-card .wf-card-strip')"), false);
  };
  await assertPair();
  await multiShots('streaming');
  multiFinish.resolve();
  await wait("document.querySelectorAll('.wf-card.done .native-final-answer pre').length === 2");
  await assertMentionHead('ChatGPT、Claude');
  await assertPair();
  await multiShots('complete');
  await evaluate("applyLanguage('en')");
  await assertMentionHead('ChatGPT, Claude');
  await evaluate("applyLanguage('zh')");
  await selectTheme('sea');
  const scenario = async (title, text) => {
    const selected = chat(title);
    workflows.bindWorkbenchCompanion(selected, { companionId: partner.id, gearId: 'primary' });
    await open(browser, selected);
    const send = async value => evaluate(`$('#prompt').value = ${JSON.stringify(value)}; $('#prompt').dispatchEvent(new Event('input', {bubbles:true})); sendInput()`);
    if (text) await send(text);
    return { selected, send };
  };
  const record = async name => {
    if (!mentionShots) return;
    await evaluate("$('#toast').hidden = true; ($('.wf-mention-card') || $('#messages > .message'))?.scrollIntoView({block:'start'})");
    await screenshot(join(mentionShots, name + '.png'));
  };

  const waiting = await scenario('点名等待');
  const busy = await hub.runner.start(waiting.selected.id, '先处理长任务');
  await waiting.send('@ChatGPT @Claude 请并行核查。');
  await wait("$('.wf-mention-reply .wf-step-status.queued')?.textContent === '排队中' && document.querySelectorAll('.wf-mention-reply .native-final-answer').length === 1");
  await record('desktop-queued');
  busyFinish.resolve();
  await busy.done;
  await wait("document.querySelectorAll('.wf-card.done .native-final-answer').length === 2");

  await scenario('点名审批', '@ChatGPT @Claude 请申请审批验证');
  await wait("!!$('.wf-mention-reply:first-child #approvals form[data-approval-id=permit]')");
  assert.equal(await evaluate("!!$('#conversation > #approvals')"), false);
  await record('desktop-approval');
  await click('#approvals button[type=submit]');
  await wait("!!$('.wf-card.done') && !$('#approvals form')");
  assert.equal(approvalDecision, 'accept');

  const stop = await scenario('点名停止', '@ChatGPT @Claude 请等待停止验证');
  await wait("document.querySelectorAll('.wf-card.running .native-final-answer').length === 2");
  await click('.wf-mention-card .wf-card-actions button');
  await wait("document.querySelectorAll('.wf-card.stopped .wf-step-status.stopped').length === 2");
  assert.deepEqual([...stopped].sort(), [false, true]);
  await assertPair();
  await record('desktop-stopped');
  await viewport(900, 850);
  assert.equal(await evaluate("$('#conversation').scrollWidth === $('#conversation').clientWidth"), true);
  await record('narrow-900-stopped');
  await viewport(1380, 1000);
  await call('Page.reload');
  await wait('document.readyState === "complete" && StarportWorkflows.status === "ready" && state.chats.length');
  await open(browser, stop.selected);
  await wait("!!$('.wf-mention-card.stopped')");
  await assertPair();

  await scenario('只点名当前伙伴', '@ChatGPT 这是一条直接对话。');
  await wait("!!$('#messages > .message.assistant .native-final-answer') && !state.run");
  assert.equal(await evaluate("!!$('.wf-mention-card, .dispatch-step')"), false);
  assert.equal(await evaluate("document.querySelectorAll('#messages > .message').length"), 2);
  await record('desktop-direct-only');

  await hub.mobileLink.update({ enabled: true });
  const remote = 'http://127.0.0.1:' + hub.mobileServer.address().port;
  const { qrSecret } = await hub.mobileLink.issuePairing();
  const paired = await fetch(remote + '/api/mobile/pair', { method: 'POST', body: JSON.stringify({ qrSecret }) });
  assert.equal(paired.status, 200);
  const { deviceToken } = await paired.json();
  await call('Network.setCookie', { name: 'starport_device', value: deviceToken, url: remote });
  await viewport(390, 850, true);
  await call('Emulation.setTouchEmulationEnabled', { enabled: true });
  await call('Page.navigate', { url: remote });
  await wait('document.readyState === "complete" && state.chats.length && globalThis.StarportMobileOffline');
  await evaluate('applyLanguage("en")');
  await open(browser, direct);
  await wait("!!$('#messages .native-final-answer pre')");
  const directMobile = await appearance();
  await shot('mobile-direct-complete');
  await open(browser, mention);
  await wait("!!$('.wf-card.done .native-final-answer pre')");
  even(directMobile, await appearance());
  assert.equal(await evaluate("$('#conversation').scrollWidth === $('#conversation').clientWidth"), true);
  await shot('mobile-mention-complete');
  await open(browser, group);
  await wait("document.querySelectorAll('.wf-card.done .native-final-answer').length === 2");
  await evaluate("applyLanguage('zh')");
  await assertPair();
  await record('mobile-390-complete');

  const legacy = chat('旧点名记录');
  const long = '我负责：保留开头。\n\n' + '这段历史回复应完整显示。'.repeat(120);
  store.message(legacy.id, 'assistant', null, long, 'complete', { workflowRun: {
    id: 'old-mention', title: '点名 ChatGPT', kind: 'adhoc', status: 'done',
    steps: [{ key: 'old-step', companionId: partner.id, companionName: partner.name, status: 'done', output: long }]
  } });
  await open(browser, legacy);
  await wait("!!$('.wf-mention-reply .message-body')");
  await assertMentionHead('ChatGPT');
  assert.deepEqual(await evaluate("Array.from($('.wf-mention-reply .message-body').children, p => p.textContent)"), long.split('\n\n'));
  assert.equal(await evaluate("!!$('.wf-mention-reply .clamped, .wf-mention-reply .room-text-action')"), false);

  const legacyPair = chat('旧记录 · 两位伙伴');
  const original = store.message(legacyPair.id, 'user', null, '@Claude @ChatGPT 核对旧记录', 'complete', { dispatch: { companions:[reviewer.id], main:true } });
  const oldRun = store.message(legacyPair.id, 'assistant', null, '', 'complete', { workflowRun: {
    id: 'legacy-pair', title: '点名 Claude、当前对话的伙伴', kind: 'adhoc', status: 'done', userMessageId: original.id,
    steps: [
      { key: 'reviewer', companionId: reviewer.id, companionName: reviewer.name, status: 'done', output: '复核已完成。' },
      { key: 'main', companionId: 'main', companionName: '当前对话的伙伴', status: 'done', output: '旧直接回复。' }
    ]
  } });
  const internal = store.message(legacyPair.id, 'user', 'codex', '旧任务提示', 'complete', {
    dispatchStep: { cardId: oldRun.id, runId: 'legacy-pair', task: '旧任务气泡' }
  });
  store.message(legacyPair.id, 'assistant', 'codex', '旧直接回复。', 'complete', {
    userMessageId: internal.id, replyAuthor: { ...partner, gearName: 'Sol' }
  });
  await evaluate("applyLanguage('zh')");
  await open(browser, legacyPair);
  await wait("!!$('.wf-attended-reply .native-final-answer')");
  await assertMentionHead('Claude、ChatGPT');
  assert.equal(await evaluate("document.querySelectorAll('#messages > .message').length"), 2);
  await record('mobile-390-legacy');
});
