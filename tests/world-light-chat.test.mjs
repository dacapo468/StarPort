import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { withTx } from '../src/intimacy.mjs';
import { createPluginTextAI } from '../src/plugin-text-ai.mjs';
import { createWorldLightChat, LIGHT_CHAT_ACTIONS, parseLightChatReply, selectLightChatGear } from '../src/world-light-chat.mjs';
import { localLightChat } from '../public/world/engine/light-chat-fallback.js';
import { deepseekDesktopRuntime } from '../src/deepseek-desktop.mjs';
import { completeDeepseekText } from '../scripts/deepseek-text-inference.cjs';

test('light chat only uses gears with a selected model', () => {
  const pending = { id: 'default', name: '默认档', provider: 'ollama', model: '' };
  const selected = { id: 'chosen', name: '自选', provider: 'ollama', model: 'qwen3-mini' };
  assert.equal(selectLightChatGear({ gears: [pending] }).gear, undefined);
  assert.equal(selectLightChatGear({ gears: [pending, selected] }).gear, selected);
  assert.equal(selectLightChatGear({ gears: [pending, selected], worldChatProfileId: pending.id }).gear, undefined);
});

test('local light chat matches explicit bilingual cues, varies short replies and respects boundaries', () => {
  const examples = [
    ['把我拍飞', 'slap me'], ['把我敲扁', 'bonk me'], ['扑倒我', 'tackle me'],
    ['押我去电脑', 'march me to the computer'], ['抱抱', 'give me a hug'],
    ['陪我坐坐', 'sit with me'], ['来庆祝一下', "let's celebrate"],
    ['快来追我', 'catch me if you can'], ['假装生气', 'pretend to be mad'],
    ['点点头', 'give me a nod']
  ];
  for (const [index, texts] of examples.entries()) {
    for (const text of texts) {
      const input = { text, personality: 'tsundere' };
      const first = localLightChat(input);
      assert.equal(first.action, LIGHT_CHAT_ACTIONS[index], text);
      const second = localLightChat({ ...input, recent: [first.text] });
      assert.equal(second.action, first.action);
      assert.notEqual(second.text, first.text);
      assert.equal(localLightChat({ ...input, busy: true }).action, 'nod_react');
    }
  }
  for (const text of ['不要抱我', "don't hug me", '不用一起庆祝', '你忙吧，来追我', '沙发边有一台电脑', 'I found a couch']) {
    assert.equal(localLightChat({ text }).action, 'nod_react', text);
  }
  assert.notEqual(localLightChat({ text: '今天聊聊', personality: 'cool' }).text,
    localLightChat({ text: '今天聊聊', personality: 'gentle' }).text);
});

test('light chat parses all scene actions and falls back to short speech', () => {
  for (const action of LIGHT_CHAT_ACTIONS) {
    assert.deepEqual(parseLightChatReply('Before\n' + JSON.stringify({ text: '好啊！', action }) + '\nAfter'),
      { text: '好啊！', action });
  }
  assert.deepEqual(parseLightChatReply('**好呀**\n再说一遍？'), { text: '好呀 再说一遍？', action: 'nod_react' });
  assert.deepEqual(parseLightChatReply('{"text":"没问题","action":'), { text: '没问题', action: 'nod_react' });
  assert.equal(parseLightChatReply('{"text":"嗯","action":"prototype"}').action, 'nod_react');
  assert.equal(parseLightChatReply(String.fromCharCode(96).repeat(3) + 'js\nrun()\n' + String.fromCharCode(96).repeat(3)), null);
  assert.equal([...parseLightChatReply('🌟'.repeat(250)).text].length, 72);
});

test('Claude uses stateless Messages with the lowest available effort and no tool capability', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-light-claude-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const calls = [];
  const capabilities = {
    effort: { high: { supported: true }, low: { supported: true } },
    thinking: { types: { adaptive: { supported: true }, between_tools: { supported: true } } }
  };
  const fetchClaude = async (url, options) => {
    calls.push({ url, options });
    return Response.json(url.endsWith('/messages') ? { content: [{ type: 'text', text: '在呢' }] } :
      { data: [{ id: 'claude-sonnet-test', capabilities }, { id: 'claude-haiku-test', capabilities }] });
  };
  const ai = createPluginTextAI({ root: dataDir, dataDir, env: { STARPORT_WORLD_CHAT_ANTHROPIC_API_KEY: 'fixture' }, fetchClaude });
  const input = { provider: 'claude', model: '', automatic: true, systemPrompt: 'short', prompt: 'hi' };
  assert.deepEqual(await ai.run(input), { text: '在呢', model: 'claude-haiku-test', effort: 'low' });
  const body = JSON.parse(calls.at(-1).options.body);
  assert.deepEqual(body, { model: 'claude-haiku-test', max_tokens: 160, system: 'short',
    messages: [{ role: 'user', content: 'hi' }], thinking: { type: 'between_tools' }, output_config: { effort: 'low' } });
  assert.equal(calls.at(-1).options.redirect, 'error');
  assert.equal((await ai.run({ ...input, effort: 'high' })).effort, 'high');
  assert.equal(JSON.parse(calls.at(-1).options.body).thinking.type, 'adaptive');
  for (const provider of ['codex', 'antigravity', 'kimi', 'qwen', 'grok', 'codebuddy', 'qoder', 'qodercn', 'zcode']) {
    assert.equal(ai.supports(provider), false);
    assert.equal(await ai.run({ ...input, provider }), null);
  }
  const loggedOut = createPluginTextAI({ root: dataDir, dataDir, env: { ANTHROPIC_API_KEY: 'usual work key' },
    fetchClaude() { assert.fail('would use a work key for light chat'); } });
  assert.equal(await loggedOut.run(input), null);
});

test('DeepSeek uses the selected LLM route with an empty tool catalog and rejects tool output', async () => {
  let toolResponse = false;
  const calls = [];
  const llm = {
    listModels: async () => [{ id: 'deepseek-pro' }, { id: 'deepseek-flash' }],
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'high' }, { id: 'off' }, { id: 'max' }] } }),
    async *stream(request) {
      calls.push(request);
      yield { type: 'text-delta', text: '过来坐。' };
      if (toolResponse) yield { type: 'tool-call-delta', name: 'Read' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const input = { automatic: true, model: 'deepseek-flash', systemPrompt: '短句', prompt: '坐会儿？' };
  const selection = { provider: 'deepseek-account', model: 'deepseek-pro' };
  const run = fields => completeDeepseekText(llm, selection.provider, { ...input, ...fields });
  assert.deepEqual(await run(), { text: '过来坐。', model: 'deepseek-flash', effort: 'off' });
  assert.deepEqual(calls[0], { provider: 'deepseek-account', model: 'deepseek-flash', system: '短句',
    messages: [{ role: 'user', content: [{ type: 'text', text: '坐会儿？' }] }],
    tools: [], maxTokens: 160, reasoningEffort: 'off' });
  assert.equal((await run({ automatic: false, model: 'deepseek-pro', effort: 'high' })).model, 'deepseek-pro');
  assert.equal(await run({model:''}), null);
  toolResponse = true;
  assert.equal(await run(), null);
});

const desktopRuntime = process.platform === 'win32' && process.env.LOCALAPPDATA
  ? deepseekDesktopRuntime(join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe')) : null;

test('installed DeepSeek Desktop LLM emits a tool-free wire request via the native provider',
  { skip: !desktopRuntime, timeout: 10000 }, async t => {
    const dataDir = mkdtempSync(join(tmpdir(), 'starport-native-text-'));
    const calls = [];
    const endpoint = createServer(async (req, res) => {
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      calls.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks)) });
      const stream = [
        { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', content: [],
          model: 'deepseek-v4-flash', stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '在呢。' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
        { type: 'message_stop' }
      ];
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(stream.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''));
    });
    await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      endpoint.closeAllConnections();
      await new Promise(resolve => endpoint.close(resolve));
      rmSync(dataDir, { recursive: true, force: true });
    });
    const settings = join(dataDir, 'profiles', 'sdk');
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, 'cordis.patch.yml'), JSON.stringify([
      { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
      { id: 'llm-deepseek', config: { baseURL: 'http://127.0.0.1:' + endpoint.address().port,
        apiKeyEnv: 'STARPORT_DSH_FIXTURE_KEY', models: [{ id: 'deepseek-v4-flash' }] } }
    ]));
    const ai = createPluginTextAI({ root: dataDir, dataDir, registry: { resolve: () => desktopRuntime },
      env: { DSH_HOME: dataDir, STARPORT_DSH_FIXTURE_KEY: 'loopback-test-key', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
    const input = { provider: 'deepseek', service: 'deepseek-official', model: 'deepseek-v4-flash',
      automatic: true, systemPrompt: '短句。', prompt: '来聊聊。' };
    const result = await ai.run(input);
    assert.equal(result?.text, '在呢。');
    assert.equal(result.model, 'deepseek-v4-flash');
    assert.equal(result.effort, 'off');
    assert.equal(calls.length, 1);
    assert.match(calls[0].path, /\/messages$/);
    assert.ok(!calls[0].body.tools?.length);
    assert.doesNotMatch(JSON.stringify(calls[0].body), /filesystem|web_search|bash|mcp/i);
  });

test('HTTP light chat uses no agent, keeps short client-session memory and preserves formal rows and sort order', async t => {
  const requests = [];
  let reply = '{"text":"过来坐呀","action":"go_to_sofa"}';
  let unavailable = false;
  const ollama = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ path: req.url, data: raw ? JSON.parse(raw) : null });
    res.setHeader('Content-Type', 'application/json');
    if (unavailable) {
      res.statusCode = 503;
      res.end('{}');
      return;
    }
    if (req.url === '/api/show') res.end(JSON.stringify({ capabilities: ['completion', 'thinking', 'tools'] }));
    else if (req.url === '/api/chat') res.end(JSON.stringify({ message: typeof reply === 'string' ? { content: reply } : reply }));
    else if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'qwen3:32b' }, { name: 'qwen3-mini:4b' }] }));
    else assert.fail(req.url);
  });
  await new Promise(resolve => ollama.listen(0, '127.0.0.1', resolve));
  const oldHost = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = 'http://127.0.0.1:' + ollama.address().port;
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-light-chat-'));
  let now = +new Date(2026, 0, 9, 12);
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, intimacyClock: { now: () => now },
    registry: { list: async () => [], resolve() { assert.fail('agent started'); } } });
  t.after(async () => {
    try { await hub.close(); }
    finally {
      ollama.closeAllConnections();
      await new Promise(resolve => ollama.close(resolve));
      if (oldHost === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = oldHost;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const root = 'http://127.0.0.1:' + await hub.listen();
  async function request(path, data, method = data ? 'POST' : 'GET', status = 200) {
    const res = await fetch(root + path, { method, headers: { 'content-type': 'application/json', 'X-Hub-Token': hub.token },
      body: data ? JSON.stringify(data) : undefined });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    return result;
  }
  const { store, workflows } = hub;
  const room = store.group('客厅'), otherRoom = store.group('书房');
  store.setSetting('sidebar.roomOrder', [otherRoom.id, room.id]);
  const projectFile = join(dataDir, 'untouched.txt');
  writeFileSync(projectFile, 'project secret');
  const formal = store.newChat({ group_id: otherRoom.id, workspace: dataDir, title: '正式对话' });
  store.message(formal.id, 'user', 'codex', 'formal secret');
  const gears = [
    { id: 'work', name: '工作档', provider: 'codex', model: 'gpt-5.5', effort: 'high' },
    { id: 'quick', name: 'Mini', provider: 'ollama', model: 'qwen3-mini', effort: 'on' },
    { id: 'catalog', name: '本地', provider: 'ollama', model: 'qwen3:32b', effort: 'on' }
  ];
  const role = await request('/api/companions', { groupId: room.id, name: '妮妮', gearVersion: 2, gears,
    persona: 'private work persona', bondPack: { schemaVersion: 1, personality: 'tsundere' } }, 'POST', 201);
  await request('/api/world/default-roster', { companionId: role.id });
  store.setSetting('world.chatCompanions', { [formal.id]: role.id });
  const snapshot = () => ({
    state: store.list(), chats: store.db.prepare('SELECT * FROM chats').all(),
    messages: store.db.prepare('SELECT * FROM messages').all(),
    order: store.setting('sidebar.roomOrder'), sessions: store.db.prepare('SELECT * FROM sessions').all()
  });
  const baseline = snapshot();
  const chat = (text, extras = {}, status = 200) => request('/api/world/light-chat',
    { clientSessionId: 'first-client', roleId: role.id, text, timeOfDay: 'night', weather: 'rain', ...extras }, 'POST', status);
  const first = await chat('一起说说话', { clientEventId: 'first' });
  assert.equal(first.source, 'model');
  assert.equal(first.action, 'go_to_sofa');
  assert.equal(first.effort, 'off');
  assert.equal(first.profileId, 'quick');
  assert.equal(first.receipt.appliedDelta, 1);
  assert.deepEqual(await chat('一起说说话', { clientEventId: 'first' }), first);
  assert.equal(requests.length, 2);
  const firstCall = requests[1].data;
  assert.deepEqual(Object.keys(firstCall).sort(), ['messages', 'model', 'options', 'stream', 'think']);
  assert.equal(firstCall.think, false);
  assert.equal(firstCall.model, 'qwen3-mini');
  assert.deepEqual(firstCall.messages.map(row => row.role), ['system', 'user']);
  const context = JSON.parse(firstCall.messages[1].content);
  assert.equal(context.personality, '傲娇');
  assert.equal(context.bond.stageName, '初识');
  assert.ok(context.bond.callUser);
  assert.equal(context.weather, 'rain');
  assert.equal(context.timeOfDay, 'night');
  assert.deepEqual(context.recent, []);
  assert.doesNotMatch(JSON.stringify(firstCall), /formal secret|private work persona|project secret/);
  store.setSetting('user.profile', { name: '小雨', revision: 1, avatar: '' });
  const follow = await chat('好');
  assert.equal(JSON.parse(requests.at(-1).data.messages[1].content).bond.callUser, '小雨');
  assert.match(requests.at(-1).data.messages[0].content, /优先使用 bond.callUser/);
  assert.equal(follow.receipt.reason, 'cooldown');
  assert.deepEqual(JSON.parse(requests.at(-1).data.messages[1].content).recent, [['一起说说话', '过来坐呀']]);
  store.setSetting('user.profile', { name: '', revision: 2, avatar: '' });
  for (const line of ['一', '二', '三', '四']) await chat(line);
  assert.equal(JSON.parse(requests.at(-1).data.messages[1].content).bond.callUser, context.bond.callUser);
  assert.equal(requests.at(-1).data.messages[0].content, firstCall.messages[0].content);
  await chat('五');
  assert.deepEqual(JSON.parse(requests.at(-1).data.messages[1].content).recent.map(([line]) => line), ['一', '二', '三', '四']);
  await chat('另一个窗口', { clientSessionId: 'second-client' });
  assert.deepEqual(JSON.parse(requests.at(-1).data.messages[1].content).recent, []);
  assert.deepEqual(snapshot(), baseline);
  assert.equal(readFileSync(projectFile, 'utf8'), 'project secret');
  assert.equal(hub.runner.active.size, 0);
  await chat('旧地址仍指向同一场景', { roomId: 'missing', clientSessionId: 'legacy-link-client' });
  await chat('伙伴未出场', { roleId: 'missing' }, 403);
  await request('/api/intimacy/interact', { roomId: room.id, companionId: role.id, action: 'light_chat' }, 'POST', 400);

  const work = store.message(formal.id, 'assistant', 'codex', '', 'awaiting-approval');
  const wireBeforeBusy = requests.length;
  assert.equal((await chat('你忙吧')).reason, 'busy');
  assert.equal(requests.length, wireBeforeBusy);
  store.db.prepare('UPDATE messages SET status=? WHERE id=?').run('complete', work.id);

  const patch = fields => request('/api/companions/' + role.id, fields, 'PATCH');
  await patch({ worldChatProfileId: 'work', worldChatEffort: 'medium' });
  assert.equal((await chat('离线时')).reason, 'unsupported');
  const changed = await patch({ worldChatProfileId: 'quick', worldChatEffort: 'on' });
  assert.deepEqual(changed.gears, gears);
  assert.equal(changed.effort, 'high');
  assert.equal((await chat('开思考')).effort, 'on');
  assert.equal(requests.at(-1).data.think, true);

  const exported = await request('/api/templates/companions/' + role.id + '/export');
  const imported = (await request('/api/templates/companions/import', exported, 'POST', 201)).imported[0];
  assert.equal(imported.worldChatProfileId, 'quick');
  assert.equal(imported.worldChatEffort, 'on');
  assert.deepEqual(imported.gears, gears);
  const reread = (await request('/api/world/companions?roomId=' + room.id)).companions.find(item => item.id === role.id);
  assert.equal(reread.worldChatProfileId, imported.worldChatProfileId);
  assert.equal(reread.worldChatEffort, imported.worldChatEffort);

  await patch({ worldChatProfileId: 'catalog', worldChatEffort: '' });
  assert.equal((await chat('缺省模型')).model, 'qwen3:32b');
  await patch({ gears: [gears[2]], worldChatProfileId: '' });
  assert.equal((await chat('使用已选模型')).model, 'qwen3:32b');
  reply = { content: '模型说要调用工具', tool_calls: [{ function: { name: 'Read' } }] };
  assert.equal((await chat('只接收文字')).source, 'local');
  unavailable = true;
  assert.equal((await chat('服务离线')).source, 'local');

  withTx(store.db, () => hub.intimacy.awardTx({
    companionId: role.id, source: 'cowork', delta: 53, dedupeKey: 'cowork',
  }));
  const pat = () => request('/api/intimacy/interact', { companionId: role.id, roomId: room.id, action: 'pat' });
  assert.equal((await pat()).appliedDelta, 5);
  now += 90_001;
  assert.equal((await pat()).appliedDelta, 5);
  assert.equal((await chat('今天见')).receipt.appliedDelta, 1);
  now += 90_001;
  assert.equal((await pat()).appliedDelta, 5);
  const capped = (await chat('晚安')).receipt;
  assert.equal(capped.appliedDelta, 0);
  assert.equal(capped.bond.todayPoints, 70);
  assert.equal(capped.bond.todayBuckets.interaction, 17);
});

test('timeout, disconnect and formal takeover cancel inference without accepting late replies', async () => {
  let mode = 'late', busy = false, receipts = 0;
  const jobs = [];
  const companion = { id: 'role', name: '测试', gears: [{ id: 'default', provider: 'ollama', model: 'qwen-mini' }] };
  const service = createWorldLightChat({
    workflows: { companion: () => companion },
    intimacy: {
      requireSceneCompanion() {}, sceneHasCompanion: () => true, activeCompanion: () => true,
      busyCompanionIds: () => busy ? ['role'] : [], summary: () => ({ level: 1, stageName: '初识' }),
      interact: () => ({ appliedDelta: ++receipts })
    },
    inference: {
      supports: () => true,
      run(input) {
        const work = Promise.withResolvers();
        jobs.push({ input, ...work });
        return mode === 'late' ? work.promise : { text: '新的回答' };
      }
    },
    timeoutMs: 300
  });
  const run = (text, signal) => service.run({ roomId: 'room', roleId: 'role', text }, signal);
  const late = await run('超时');
  assert.equal(late.reason, 'timeout');
  assert.equal(jobs[0].input.signal.aborted, true);
  jobs[0].resolve({ text: '不该采用', action: 'slap_launch' });
  const abort = new AbortController();
  const disconnected = run('断开', abort.signal);
  await delay(0);
  abort.abort();
  assert.equal(await disconnected, null);
  assert.equal(jobs[1].input.signal.aborted, true);
  assert.equal(receipts, 1);
  const superseded = run('随后开始工作');
  await delay(0);
  busy = true;
  assert.equal((await superseded).reason, 'busy');
  assert.equal(jobs[2].input.signal.aborted, true);
  busy = false;
  mode = 'answer';
  assert.equal((await run('又见面了')).source, 'model');
  const recent = JSON.parse(jobs.at(-1).input.prompt).recent;
  assert.deepEqual(recent.map(([line]) => line), ['超时', '随后开始工作']);
  assert.equal(recent.some(([, line]) => line === '不该采用'), false);
  mode = 'late';
  const input = { roomId: 'room', roleId: 'role', text: '只发一次', clientEventId: 'repeat' };
  const count = jobs.length;
  const first = service.run(input), repeated = service.run(input);
  await delay(0);
  assert.equal(jobs.length, count + 1);
  jobs.at(-1).resolve({ text: '只答一次' });
  assert.deepEqual(await first, await repeated);
  const preempted = run('工作开始');
  await delay(0);
  service.onBusy(['role']);
  assert.equal((await preempted).reason, 'busy');
  assert.equal(jobs.at(-1).input.signal.aborted, true);
  service.close();
});

test('formal HTTP runs and live collaboration desks block light chat across conversations', { timeout: 15000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-light-chat-work-'));
  const workStarted = Promise.withResolvers(), deskStarted = Promise.withResolvers();
  const releaseWork = Promise.withResolvers(), releaseDesk = Promise.withResolvers();
  const probeStarted = Promise.withResolvers(), probeAborted = Promise.withResolvers();
  let holdProbe = true;
  let calls = 0;
  const registry = {
    list: async () => [], resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true, nativeAutoReview: true }), record() {}
  };
  const codex = async ({ prompt, emit, contextTools, unattended }) => {
    if (unattended && contextTools?.definitions.some(row => row.name === 'starport_companion_call')) {
      const job = await contextTools.call('starport_companion_call', { companion: 'levi', task: '真实子工位' });
      await contextTools.call('starport_companion_wait', { callId: job.callId, seconds: 8 });
    } else if (prompt.includes('真实子工位')) {
      deskStarted.resolve();
      await releaseDesk.promise;
    } else {
      workStarted.resolve();
      await releaseWork.promise;
    }
    emit({ type: 'replace', text: 'done' });
    emit({ type: 'final-answer', text: 'done' });
  };
  const ollama = createServer((req, res) => {
    calls++;
    if (holdProbe && req.url === '/api/show') {
      res.once('close', probeAborted.resolve);
      probeStarted.resolve();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/show' ? { capabilities: ['completion'] } :
      { message: { content: '{"text":"来抱一下","action":"flying_hug"}' } }));
  });
  await new Promise(resolve => ollama.listen(0, '127.0.0.1', resolve));
  const oldHost = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = 'http://127.0.0.1:' + ollama.address().port;
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, registry, implementations: { codex } });
  t.after(async () => {
    releaseWork.resolve();
    releaseDesk.resolve();
    try { await hub.close(); }
    finally {
      ollama.closeAllConnections();
      await new Promise(resolve => ollama.close(resolve));
      if (oldHost === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = oldHost;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const { store, workflows } = hub;
  const lounge = store.group('客厅'), office = store.group('书房');
  const chat = store.newChat({ group_id: office.id, provider: 'codex', workspace: dataDir, options: { codex: { model: 'test-model' } } });
  const companion = (id, name) => workflows.createCompanion({ name, gearVersion: 2, gears: [
    { id: 'formal', name: '工作', provider: 'codex', model: 'test-model' }, { id: 'quick', name: 'Mini', provider: 'ollama', model: 'qwen-mini' }
  ] }, { id }).id;
  const erwin = companion('erwin', '主脑'), levi = companion('levi', '执行');
  async function post(path, data, status = 200) {
    const response = await fetch(origin + '/api' + path, { method: 'POST',
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  for (const companionId of [levi, erwin]) await post('/world/default-roster', { companionId });
  const light = (roleId = levi) => post('/world/light-chat', { roomId: lounge.id, roleId, text: '抱抱' });
  const pending = light();
  await Promise.race([probeStarted.promise, delay(4000, null, { ref: false }).then(() => assert.fail('capability probe never started'))]);
  await post('/chats/' + chat.id + '/messages', { text: '普通正式工作' }, 202);
  await Promise.race([workStarted.promise, delay(4000, null, { ref: false }).then(() => assert.fail('formal turn never started'))]);
  const run = hub.runner.active.get(chat.id);
  assert.ok(run);
  assert.equal(run.companionId, null);
  assert.equal(store.setting('world.chatCompanions', {})[chat.id], undefined);
  assert.equal((await pending).reason, 'busy');
  await Promise.race([probeAborted.promise, delay(4000, null, { ref: false }).then(() => assert.fail('capability probe was not cancelled'))]);
  holdProbe = false;
  assert.equal((await light()).reason, 'busy');
  assert.equal(calls, 1);
  assert.equal((await light(erwin)).source, 'model');
  releaseWork.resolve();
  await run.done;
  assert.equal((await light()).source, 'model');

  const mount = workflows.saveCollabMount(chat.id, { collabId: 'builtin_erwin_levi', assignments: { erwin, levi } });
  const collab = await post('/collab-mounts/' + mount.id + '/run', { text: '启动真实协作' }, 202);
  await Promise.race([deskStarted.promise, delay(4000, null, { ref: false }).then(() => assert.fail('collaboration desk never started'))]);
  assert.ok([...hub.runner.active.keys()].some(id => store.chat(id)?.options?.desk?.companionId === levi));
  const before = calls;
  const busy = await light();
  assert.equal(busy.reason, 'busy');
  assert.equal(busy.action, 'nod_react');
  assert.equal(calls, before);
  releaseDesk.resolve();
  await workflows.runs.get(collab.run)?.promise;
  assert.equal((await light()).source, 'model');
});
