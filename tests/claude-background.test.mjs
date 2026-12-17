import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runClaude } from '../src/adapters/claude.mjs';

const base = { runtime: { command: process.execPath }, options: { permissionMode: 'default' },
  prompt: '帮我写一份工作流设置教程', cwd: process.cwd(), setControl() {} };
const usage = { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const init = { type: 'system', subtype: 'init', session_id: 'session', model: 'test' };
const agent = { task_id: 'agent-1', task_type: 'local_agent', description: 'Find workflow UI' };
const shell = { task_id: 'shell-1', task_type: 'local_bash', description: 'npm run dev' };
const build = { task_id: 'build-1', task_type: 'local_bash', description: 'Compile the project' };
const started = task => ({ type: 'system', subtype: 'task_started', ...task, tool_use_id: 'call-' + task.task_id,
  subagent_type: task.task_type === 'local_agent' ? 'Explore' : undefined, is_backgrounded: true });
const bash = (task, command, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use',
  id: 'call-' + task.task_id, name: 'Bash', input: { command, description: task.description, run_in_background: true, ...input } }] } });
const level = (...tasks) => ({ type: 'system', subtype: 'background_tasks_changed', tasks });
const done = task => ({ type: 'system', subtype: 'task_notification', task_id: task.task_id, status: 'completed', summary: 'done' });
const text = value => ({ type: 'assistant', message: { id: 'm-' + value.length, content: [{ type: 'text', text: value }] } });
const result = (value, extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: value, num_turns: 1, usage, ...extra });
const tick = () => new Promise(resolve => setImmediate(resolve));
const answers = events => events.filter(e => e.type === 'final-answer').map(e => e.text);
const taskStatus = (events, id) => events.filter(e => e.type === 'activity' && e.item.id === 'claude-task:' + id).at(-1)?.item.status;

test('a background agent keeps the turn open and its follow-up answer completes the same reply', async () => {
  const events = [];
  let closed = 0;
  const makeQuery = ({ prompt }) => ({ close() { closed++; }, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield init; yield started(agent); yield level(agent);
    yield text('正在查，查完后给你写教程。');
    yield result('正在查，查完后给你写教程。', { user_message_uuids: [first.uuid] });
    await tick();
    assert.equal(closed, 0, 'the CLI hosting the background agent must stay alive');
    assert.deepEqual(events.filter(e => e.type === 'phase').map(e => e.phase), ['background']);
    yield done(agent); yield level();
    yield init; yield text('教程如下。');
    yield result('教程如下。');
  } });
  await runClaude({ ...base, makeQuery, emit: e => events.push(e) });
  assert.deepEqual(answers(events), ['正在查，查完后给你写教程。', '教程如下。']);
  assert.deepEqual(events.filter(e => e.type === 'phase').map(e => e.phase), ['background', 'answering']);
  assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.text), ['正在查，查完后给你写教程。', '\n\n', '教程如下。']);
  assert.equal(taskStatus(events, agent.task_id), 'complete');
  assert.ok(!events.some(e => e.type === 'notice'));
  assert.equal(closed, 1);
});

test('without the level signal, task edges still hold the turn for a background agent', async () => {
  const events = [];
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield started(agent); yield result('稍等。', { user_message_uuids: [first.uuid] });
    yield done(agent); yield text('查到了。'); yield result('查到了。');
  } });
  await runClaude({ ...base, makeQuery, emit: e => events.push(e) });
  assert.equal(answers(events).at(-1), '查到了。');
});

test('a background service ends with the reply and displays a notice', async () => {
  const events = [];
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield bash(shell, 'npm run dev'); yield started(shell); yield level(shell);
    yield result('开发服务器已启动。', { user_message_uuids: [first.uuid] });
    assert.fail('a background shell must not hold the turn');
  } });
  await runClaude({ ...base, makeQuery, emit: e => events.push(e) });
  assert.equal(taskStatus(events, shell.task_id), 'interrupted');
  const notice = events.find(e => e.type === 'notice')?.text || '';
  assert.match(notice, /后台命令已随本轮停止：npm run dev/);
  assert.match(notice, /需要持续运行的服务请在终端里单独启动/);
});

test('finite Bash tasks keep the reply open independently when a service is also running', async () => {
  const events = [];
  const pack = { ...build, task_id: 'pack-1', description: 'Package the release' };
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield bash(shell, 'npm run dev'); yield started(shell);
    yield bash(build, 'pnpm run build'); yield started(build);
    yield level(shell, build, pack);
    // Task edges and full inputs may also follow the snapshot.
    yield started(pack); yield bash(pack, 'npm run package');
    yield result('正在构建和打包。', { user_message_uuids: [first.uuid] });
    assert.equal(events.filter(e => e.type === 'phase').at(-1).phase, 'background');
    yield done(build); yield level(shell, pack);
    yield text('构建成功。'); yield result('构建成功。');
    assert.equal(events.filter(e => e.type === 'phase').at(-1).phase, 'background');
    yield { ...done(pack), status: 'failed', summary: 'Packaging exited with code 1' }; yield level(shell);
    yield text('打包失败。'); yield result('打包失败。');
  } });
  await runClaude({ ...base, makeQuery, emit: e => events.push(e) });
  assert.deepEqual(answers(events), ['正在构建和打包。', '构建成功。', '打包失败。']);
  assert.equal(taskStatus(events, build.task_id), 'complete');
  assert.equal(taskStatus(events, pack.task_id), 'error');
  assert.equal(taskStatus(events, shell.task_id), 'interrupted');
});

test('old CLI edges and a structured Bash tool result link a task to streamed input', async () => {
  const events = [];
  const id = 'call-' + build.task_id;
  const partial = event => ({ type: 'stream_event', event: { index: 0, ...event } });
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield partial({ type: 'content_block_start', content_block: { type: 'tool_use', id, name: 'Bash', input: {} } });
    for (const partial_json of ['{"command":"npx vitest run",', '"run_in_background":true}']) {
      yield partial({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json } });
    }
    yield partial({ type: 'content_block_stop' });
    yield { ...started(build), tool_use_id: undefined, is_backgrounded: false };
    yield { type: 'system', subtype: 'task_updated', task_id: build.task_id, patch: { is_backgrounded: true } };
    yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'Running in background' }] },
      tool_use_result: { backgroundTaskId: build.task_id, stdout: '', stderr: '', interrupted: false } };
    yield result('正在测试。', { user_message_uuids: [first.uuid] });
    yield { type: 'system', subtype: 'task_updated', task_id: build.task_id, patch: { status: 'completed' } };
    yield text('测试通过。'); yield result('测试通过。');
  } });
  await runClaude({ ...base, makeQuery, emit: e => events.push(e) });
  assert.deepEqual(answers(events), ['正在测试。', '测试通过。']);
  assert.equal(taskStatus(events, build.task_id), 'complete');
});

test('explicit watchers and services end with the reply', async () => {
  for (const [command, input] of [
    ['npm test -- --watchAll', {}], ['npm run build:watch', {}], ['npm test && npm run dev', {}],
    ['pnpm dev', {}], ['npx vite preview', {}], ['node dist/server.js', {}], ['tail -F app.log', {}],
  ]) {
    const events = [];
    const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
      const first = (await prompt[Symbol.asyncIterator]().next()).value;
      yield bash(build, command, input); yield started(build); yield level(build);
      yield result('命令已启动。', { user_message_uuids: [first.uuid] });
      assert.fail(`the CLI must stop after reporting ${command}`);
    } });
    await runClaude({ ...base, makeQuery, emit: e => events.push(e) });
    assert.equal(taskStatus(events, build.task_id), 'interrupted');
  }
});

test('guidance can be delivered while waiting for Bash and Stop still ends the wait', async () => {
  let control, release;
  const events = [], wait = new Promise(resolve => { release = resolve; });
  const makeQuery = ({ prompt }) => ({ close() { release(); }, async *[Symbol.asyncIterator]() {
    const input = prompt[Symbol.asyncIterator]();
    const first = (await input.next()).value;
    yield bash(build, 'node --test'); yield started(build);
    yield result('正在测试。', { user_message_uuids: [first.uuid] });
    const guidance = (await input.next()).value;
    yield text('收到。'); yield result('收到。', { user_message_uuids: [guidance.uuid] });
    await wait;
  } });
  const running = runClaude({ ...base, makeQuery, setControl: value => { control = value; }, emit: e => events.push(e) });
  await tick(); await tick();
  await control.steer('汇报失败的测试', { id: 'guide-bash' });
  await tick();
  assert.ok(events.some(e => e.type === 'input-consumed' && e.id === 'guide-bash'));
  assert.equal(control.canSend(), true);
  await control.stop();
  await running;
  assert.deepEqual(answers(events), ['正在测试。', '收到。']);
  assert.equal(taskStatus(events, build.task_id), 'interrupted');
  assert.match(events.find(e => e.type === 'notice').text, /已停止等待后台任务/);
});

test('a guidance result cannot close the CLI just as its last Bash task completes', async () => {
  let control;
  const events = [];
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const input = prompt[Symbol.asyncIterator]();
    const first = (await input.next()).value;
    yield bash(build, 'npm test'); yield started(build); yield level(build);
    yield result('正在测试。', { user_message_uuids: [first.uuid] });
    const guidance = (await input.next()).value;
    yield text('收到。');
    yield done(build); yield level();
    yield result('收到。', { user_message_uuids: [guidance.uuid] });
    yield text('测试通过。'); yield result('测试通过。');
  } });
  const running = runClaude({ ...base, makeQuery, setControl: value => { control = value; }, emit: e => events.push(e) });
  await tick(); await tick();
  await control.steer('只给摘要', { id: 'guide-bash-end' });
  await running;
  assert.deepEqual(answers(events), ['正在测试。', '收到。', '测试通过。']);
});

test('Stop while waiting ends the wait, keeps the reply and marks the agent stopped', async () => {
  let control, release;
  const events = [], wait = new Promise(resolve => { release = resolve; });
  const makeQuery = ({ prompt }) => ({ close() { release(); }, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield started(agent); yield level(agent);
    yield result('正在查。', { user_message_uuids: [first.uuid] });
    await wait;
  } });
  const running = runClaude({ ...base, makeQuery, setControl: value => { control = value; }, emit: e => events.push(e) });
  await tick(); await tick();
  assert.equal(control.canSend(), true, 'the user may still add to the conversation while it waits');
  await control.stop();
  await running;
  assert.equal(control.canSend(), false);
  assert.equal(taskStatus(events, agent.task_id), 'interrupted');
  assert.equal(events.filter(e => e.type === 'subagent').at(-1).status, 'interrupted');
  assert.match(events.find(e => e.type === 'notice').text, /已停止等待后台任务.*Find workflow UI/);
});

test('a guidance message sent while waiting is answered and the wait continues', async () => {
  let control;
  const events = [];
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const input = prompt[Symbol.asyncIterator]();
    const first = (await input.next()).value;
    yield started(agent); yield level(agent);
    yield result('正在查。', { user_message_uuids: [first.uuid] });
    const guidance = (await input.next()).value;
    assert.equal(guidance.uuid, 'guide-1');
    yield { type: 'user', isReplay: true, uuid: guidance.uuid, message: guidance.message };
    yield text('收到补充。'); yield result('收到补充。', { user_message_uuids: [guidance.uuid] });
    await tick();
    assert.equal(events.filter(e => e.type === 'phase').at(-1).phase, 'background', 'still waiting for the agent after the guidance turn');
    yield done(agent); yield level(); yield text('最终教程。'); yield result('最终教程。');
  } });
  const running = runClaude({ ...base, makeQuery, setControl: value => { control = value; }, emit: e => events.push(e) });
  await tick(); await tick();
  await control.steer('顺便写上定时触发', { id: 'guide-1' });
  await running;
  assert.ok(events.some(e => e.type === 'input-consumed' && e.id === 'guide-1'));
  assert.equal(answers(events).at(-1), '最终教程。');
});

test('a finished agent without a follow-up turn settles instead of waiting forever', async () => {
  let release;
  const events = [], wait = new Promise(resolve => { release = resolve; });
  const makeQuery = ({ prompt }) => ({ close() { release(); }, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield started(agent); yield level(agent);
    yield result('正在查。', { user_message_uuids: [first.uuid] });
    yield done(agent); yield level();
    await wait;
  } });
  await runClaude({ ...base, makeQuery, backgroundSettleMs: 20, emit: e => events.push(e) });
  assert.deepEqual(answers(events), ['正在查。']);
  assert.ok(!events.some(e => e.type === 'notice'));
});

test('a failed follow-up turn is reported, not hidden behind the earlier reply', async () => {
  const makeQuery = ({ prompt }) => ({ close() {}, async *[Symbol.asyncIterator]() {
    const first = (await prompt[Symbol.asyncIterator]().next()).value;
    yield started(agent); yield level(agent);
    yield result('正在查。', { user_message_uuids: [first.uuid] });
    yield done(agent); yield level();
    yield { ...result('Rate limit reached'), is_error: true, subtype: 'error_during_execution' };
  } });
  await assert.rejects(runClaude({ ...base, makeQuery, emit() {} }), /Rate limit reached/);
});

for (const mode of ['follow-up', 'silent']) {
  test(`actual SDK transport keeps the CLI for a background agent (${mode})`, async () => {
    const events = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      await runClaude({ ...base, backgroundSettleMs: 100,
        runtime: { command: process.execPath, prefixArgs: [fileURLToPath(new URL('./fixtures/claude-background-agent.mjs', import.meta.url)), mode] },
        signal: controller.signal, emit: e => events.push(e),
        sdkOptions: { persistSession: false, settingSources: [], env: { CLAUDECODE: undefined } } });
    } finally { clearTimeout(timer); }
    assert.equal(controller.signal.aborted, false);
    assert.deepEqual(answers(events), ['Looking it up; I will reply when it finishes.',
      ...(mode === 'follow-up' ? ['Here is the step-by-step tutorial.'] : [])]);
    assert.equal(taskStatus(events, agent.task_id), 'complete');
  });
}

for (const mode of ['success', 'failed', 'silent', 'stuck']) {
  test(`actual SDK transport handles a full test suite in the background (${mode})`, async () => {
    const events = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      await runClaude({ ...base, backgroundSettleMs: 100, backgroundBashWaitMs: mode === 'stuck' ? 50 : 5000,
        runtime: { command: process.execPath, prefixArgs: [fileURLToPath(new URL('./fixtures/claude-background-agent.mjs', import.meta.url)), 'bash-' + mode] },
        signal: controller.signal, emit: e => events.push(e),
        sdkOptions: { persistSession: false, settingSources: [], env: { CLAUDECODE: undefined } } });
    } finally { clearTimeout(timer); }
    assert.equal(controller.signal.aborted, false);
    assert.deepEqual(answers(events), ['Running the full test suite.',
      ...({ success: ['All tests passed.'], failed: ['The test suite failed.'] }[mode] || [])]);
    assert.equal(taskStatus(events, 'tests-1'), { success: 'complete', failed: 'error', silent: 'complete', stuck: 'interrupted' }[mode]);
    if (mode === 'stuck') assert.match(events.find(e => e.type === 'notice').text, /时间上限/);
    else assert.ok(!events.some(e => e.type === 'notice'));
  });
}

for (const mode of ['bash-incident', 'monitor', 'bash-services', 'bash-stop']) {
  test('actual SDK transport preserves the expected background lifecycle (' + mode + ')', { timeout: 12000 }, async () => {
    const events = [];
    let control;
    const elapsedLimit = AbortSignal.timeout(mode === 'bash-stop' ? 3000 : 10000);
    await runClaude({ ...base, backgroundSettleMs: 100, backgroundBashWaitMs: 5000,
      runtime: { command: process.execPath, prefixArgs: [fileURLToPath(new URL('./fixtures/claude-background-agent.mjs', import.meta.url)), mode] },
      signal: elapsedLimit, setControl: value => { control = value; },
      emit: e => {
        events.push(e);
        if (mode === 'bash-stop' && e.type === 'phase' && e.phase === 'background') void control.stop();
      },
      sdkOptions: { persistSession: false, settingSources: [], env: { CLAUDECODE: undefined } } });
    assert.equal(elapsedLimit.aborted, false);
    const completes = mode === 'bash-incident' || mode === 'monitor';
    assert.deepEqual(answers(events), ["I'll get a notification when it finishes.",
      ...(completes ? ['I received the task result.'] : [])]);
    assert.equal(events.some(e => e.type === 'phase' && e.phase === 'background'), mode !== 'bash-services');
    assert.equal(taskStatus(events, 'scenario-0'), completes ? 'complete' : 'interrupted');
    if (mode === 'bash-incident') assert.equal(taskStatus(events, 'scenario-1'), 'complete');
    if (mode === 'bash-services') assert.equal(taskStatus(events, 'scenario-2'), 'interrupted');
    if (mode === 'bash-stop') assert.match(events.find(e => e.type === 'notice').text, /已停止等待后台任务/);
  });
}
