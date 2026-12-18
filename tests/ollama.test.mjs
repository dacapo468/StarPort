import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ollamaHost, runOllama, contextWindow, ollamaEffortLevels, ollamaThink,ollamaComputerSelection } from '../src/adapters/ollama.mjs';
import {openTurnMcp} from '../src/turn-mcp.mjs';
import { loadModels } from '../src/models.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { PROVIDER_IDS } from '../src/provider-ids.mjs';
import { DEFAULT_BUDGETS } from '../src/compaction.mjs';
import { ACCESS } from '../src/workflows/records.mjs';
import { createHub } from '../src/server.mjs';

// A stand-in for the local Ollama server: /api/tags, /api/show and a streamed /api/chat.
async function fakeOllama(t, { models = [{ name: 'qwen3:4b', details: { parameter_size: '4.0B' } }], capabilities = ['completion', 'thinking'],
  modelInfo = { 'qwen3.context_length': 40960 }, loadedModels=models, chunks, onChat = () => {} } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const data = body ? JSON.parse(body) : null;
    requests.push({ path: req.url, data });
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models }));
    if (req.url === '/api/ps') return res.end(JSON.stringify({models:loadedModels}));
    if (req.url === '/api/show') {
      if (!models.some(row => row.name === data.model||row.digest&&'sha256:'+row.digest===data.model)) {
        res.writeHead(404); return res.end(JSON.stringify({ error: `model '${data.model}' not found` }));
      }
      return res.end(JSON.stringify({ capabilities, model_info: modelInfo }));
    }
    if (req.url === '/api/chat') {
      if (onChat(data, res)) return;
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const chunk of chunks) { res.write(JSON.stringify(chunk) + '\n'); await new Promise(resolve => setImmediate(resolve)); }
      return res.end();
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { host: 'http://127.0.0.1:' + server.address().port, requests };
}

test('Ollama is a provider of its own without native sessions', () => {
  assert.deepEqual(PROVIDER_IDS, Object.keys(PROVIDERS));
  assert.equal(PROVIDERS.ollama.sessions, false);
  assert.deepEqual(PROVIDERS.ollama.fields.map(field => field.key), ['model', 'effort']);
  assert.ok(DEFAULT_BUDGETS.ollama >= 8);
  for (const preset of Object.values(ACCESS)) assert.deepEqual(preset.ollama, {});
});

for(const scenario of ['vision','controls','tag-changed','loaded-digest-changed'])test(`Ollama computer turn pins the digest and handles ${scenario} safely`,async t=>{
  const model='qwen3:4b',digest='a'.repeat(64),models=[{name:model,digest}],events=[],controller=new AbortController();
  const loadedModels=[{name:`sha256-${digest}:latest`,digest}];
  const {host,requests}=await fakeOllama(t,{models,loadedModels,capabilities:['tools',...scenario==='controls'?[]:['vision']],onChat(body,res){
    const first=body.messages.length===1;
    if(first&&scenario==='tag-changed')models[0].digest='b'.repeat(64);
    if(first&&scenario==='loaded-digest-changed')loadedModels[0].digest='b'.repeat(64);
    res.end(JSON.stringify({model:body.model,done:true,message:first?{thinking:'private reasoning',tool_calls:[{function:{name:'computer_inspect',arguments:{}}}]}:{content:'done'}})+'\n');
    return true;
  }});
  const runtime={env:{OLLAMA_HOST:host}};
  const {observation}=await ollamaComputerSelection(runtime,model);
  assert.equal(observation,scenario==='controls'?'controls':'image');
  let calls=0;
  const turn=await openTurnMcp('computer-use',{transport:'direct',computer:true,observation,instructions:'fixture',
    confirmIdentity(){},suspendIdentity(){},
    tools:[{name:'computer_inspect',description:'inspect',inputSchema:{type:'object'}}],call(){
      calls++;
      return {content:[{type:'text',text:'private result'},{type:'image',data:'aGk='}]};
    }},controller.signal);
  t.after(()=>controller.abort());
  assert.equal(turn.url,undefined);
  const running=runOllama({runtime,options:{model,computerModelDigest:digest},turnMcp:turn,signal:controller.signal,prompt:'fixture',emit:e=>events.push(e)});
  if(scenario.endsWith('-changed')){
    await assert.rejects(running,{code:'computer_authorization_changed'});
    assert.equal(calls,0);
  }else{
    await running;
    assert.equal(calls,1);
    const chats=requests.filter(row=>row.path==='/api/chat');
    assert.ok(chats.every(row=>row.data.model==='sha256:'+digest));
    const tool=chats[1].data.messages.at(-1);
    assert.equal(tool.role,'tool');
    assert.deepEqual(tool.images,scenario==='vision'?['aGk=']:undefined);
    assert.doesNotMatch(JSON.stringify(events),/private result|private reasoning|aGk=/);
  }
});

test('Ollama supplies the companion reminder with the same chat history',async t=>{
  const events=[];
  let checks=0;
  const {host,requests}=await fakeOllama(t,{capabilities:['completion','tools'],onChat(body,res){
    const content=body.messages.length===1?'正在等待':'终稿';
    res.end(JSON.stringify({message:{content},done:true})+'\n');
    return true;
  }});
  await runOllama({runtime:{env:{OLLAMA_HOST:host}},options:{model:'qwen3:4b'},prompt:'Fixture',
    contextTools:{definitions:[{name:'starport_companion_wait',description:'Wait',inputSchema:{type:'object'}}],
      pendingCallFollowUp:()=>++checks===1?{attempt:1,maxAttempts:2,callIds:['call_test'],note:'提醒',prompt:'Wait for call_test'}:null},
    emit:event=>events.push(event),setControl(){}});
  assert.equal(checks,2);
  const [first,second]=requests.filter(row=>row.path==='/api/chat');
  assert.deepEqual(second.data.messages,[...first.data.messages,{role:'assistant',content:'正在等待'},{role:'user',content:'Wait for call_test'}]);
  assert.equal(events.filter(e=>e.type==='replace').at(-1).text,'终稿');
  assert.equal(events.filter(e=>e.type==='final-answer').at(-1).text,'终稿');
  assert.equal(events.filter(e=>e.kind==='companion-wait-nudged').length,1);
});

test('the server address follows OLLAMA_HOST like the Ollama CLI does', () => {
  assert.equal(ollamaHost({}), process.env.OLLAMA_HOST ? ollamaHost({ OLLAMA_HOST: process.env.OLLAMA_HOST }) : 'http://127.0.0.1:11434');
  assert.equal(ollamaHost({ OLLAMA_HOST: '0.0.0.0' }), 'http://127.0.0.1:11434');
  assert.equal(ollamaHost({ OLLAMA_HOST: '0.0.0.0:8080' }), 'http://127.0.0.1:8080');
  assert.equal(ollamaHost({ OLLAMA_HOST: 'https://ollama.example.com' }), 'https://ollama.example.com');
  assert.equal(ollamaHost({ OLLAMA_HOST: 'http://192.168.1.5:11434/' }), 'http://192.168.1.5:11434');
});

test('thinking modes and context windows come from the model', () => {
  assert.deepEqual(ollamaEffortLevels('qwen3:4b', ['completion']), []);
  assert.deepEqual(ollamaEffortLevels('qwen3:4b', ['completion', 'thinking']), ['off', 'on']);
  assert.deepEqual(ollamaEffortLevels('gpt-oss:20b', ['thinking']), ['low', 'medium', 'high']);
  assert.equal(ollamaThink(''), undefined);
  assert.equal(ollamaThink('off'), false);
  assert.equal(ollamaThink('on'), true);
  assert.equal(ollamaThink('high'), 'high');
  assert.equal(contextWindow('短'), 8192, 'short prompts share one window, so the model is not reloaded');
  assert.equal(contextWindow('x'.repeat(30000)), 16384);
  assert.equal(contextWindow('x'.repeat(400000), 40960), 40960, 'never more than the model supports');
});

test('a turn streams thinking and text, reports usage, and sends one stateless request', async t => {
  const { host, requests } = await fakeOllama(t, { chunks: [
    { message: { role: 'assistant', content: '', thinking: '想一想' } },
    { message: { role: 'assistant', content: '偶然' } },
    { message: { role: 'assistant', content: '发现。' } },
    { done: true, prompt_eval_count: 30, eval_count: 12 }
  ] });
  const events = [];
  await runOllama({ runtime: { env: { OLLAMA_HOST: host } }, options: { model: 'qwen3:4b', effort: 'off' }, prompt: '解释 serendipity',
    images: [{ data: 'aGk=', mime: 'image/png' }], emit: event => events.push(event), setControl() {} });
  const chat = requests.find(row => row.path === '/api/chat').data;
  assert.equal(chat.model, 'qwen3:4b');
  assert.equal(chat.think, false);
  assert.equal(chat.stream, true);
  assert.equal(chat.options.num_ctx, 8192);
  assert.deepEqual(chat.messages, [{ role: 'user', content: '解释 serendipity', images: ['aGk='] }]);
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), '偶然发现。');
  assert.equal(events.find(e => e.type === 'final-answer').text, '偶然发现。');
  assert.equal(events.find(e => e.type === 'session').model, 'qwen3:4b');
  assert.equal(events.filter(e => e.type === 'activity').at(-1).item.status, 'complete');
  assert.deepEqual(events.find(e => e.type === 'usage').usage, { input_tokens: 30, output_tokens: 12 });
  assert.equal(events.find(e => e.type === 'context').context.usedTokens, 42);
});

test('an explicit choice is required; models without thinking get no think flag', async t => {
  const { host, requests } = await fakeOllama(t, { capabilities: ['completion'], chunks: [{ message: { content: 'ok' } }, { done: true }] });
  const run = model => runOllama({ runtime: { env: { OLLAMA_HOST: host } }, options: { model, effort: 'on' }, prompt: 'hi', emit() {}, setControl() {} });
  await assert.rejects(run(''), /请选择模型/);
  assert.equal(requests.length, 0);
  await run('qwen3:4b');
  const chat = requests.find(row => row.path === '/api/chat').data;
  assert.equal(chat.model, 'qwen3:4b');
  assert.equal(Object.hasOwn(chat, 'think'), false);
});

test('missing models, an empty install and a stopped server explain what to do', async t => {
  const { host } = await fakeOllama(t, { chunks: [] });
  const run = options => runOllama({ runtime: { env: { OLLAMA_HOST: host } }, options, prompt: 'hi', emit() {}, setControl() {} });
  await assert.rejects(run({ model: 'llama9:1b', effort: '' }), /没有模型 llama9:1b。请先在终端运行 ollama pull llama9:1b/);
  const empty = await fakeOllama(t, { models: [], chunks: [] });
  await assert.rejects(runOllama({ runtime: { env: { OLLAMA_HOST: empty.host } }, options: { model: 'qwen3:4b', effort: '' }, prompt: 'hi', emit() {}, setControl() {} }), /没有模型 qwen3:4b/);
  await assert.rejects(runOllama({ runtime: { env: { OLLAMA_HOST: 'http://127.0.0.1:9' } }, options: { model: 'x', effort: '' }, prompt: 'hi', emit() {}, setControl() {} }), /连不上本机 Ollama 服务/);
  const failing = await fakeOllama(t, { chunks: [{ message: { content: '半' } }, { error: 'out of memory' }] });
  await assert.rejects(runOllama({ runtime: { env: { OLLAMA_HOST: failing.host } }, options: { model: 'qwen3:4b', effort: '' }, prompt: 'hi', emit() {}, setControl() {} }), /Ollama：out of memory/);
});

test('stopping a turn aborts the stream at once', async t => {
  let response;
  const { host } = await fakeOllama(t, { chunks: [], onChat: (data, res) => {
    response = res; res.writeHead(200); res.write(JSON.stringify({ message: { content: '开始' } }) + '\n');
    return true;
  } });
  const controller = new AbortController(), events = [];
  const running = runOllama({ runtime: { env: { OLLAMA_HOST: host } }, options: { model: 'qwen3:4b', effort: '' }, prompt: 'hi', signal: controller.signal,
    emit: event => { events.push(event); if (event.type === 'delta') controller.abort(); }, setControl() {} });
  await assert.rejects(running, error => error.canceled === true);
  assert.equal(events.some(e => e.type === 'final-answer'), false);
  response?.destroy();
});

test('the model list comes from the installed models with their thinking modes', async t => {
  const { host } = await fakeOllama(t, { models: [{ name: 'qwen3:4b', details: { parameter_size: '4.0B' } }, { name: 'gpt-oss:20b', details: {} }], chunks: [] });
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = host;
  try {
    const catalog = await loadModels('ollama', { command: 'ollama', prefixArgs: [] }, process.cwd(), process.cwd());
    assert.deepEqual(catalog.models.map(m => [m.id, m.label]), [['qwen3:4b', 'qwen3:4b · 4.0B'], ['gpt-oss:20b', 'gpt-oss:20b']]);
    assert.deepEqual(catalog.models[0].effort.choices.map(c => [c.value, c.label]), [['off', '不思考'], ['on', '思考']]);
    assert.deepEqual(catalog.models[1].effort.choices.map(c => c.value), ['low', 'medium', 'high']);
    assert.deepEqual(catalog.effort.choices, []);
  } finally { if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved; }
});

test('an Ollama chat sends history and carries scoped tools to its adapter', { timeout: 20000 }, async t => {
  const calls = [];
  const ollama = async args => {
    calls.push(args);
    const text = `第${calls.length}答`;
    args.emit({ type: 'session', id: 'ollama-' + calls.length, model: 'qwen3:4b' });
    args.emit({ type: 'delta', text }); args.emit({ type: 'final-answer', text });
  };
  const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({}), models: async () => ({ models: [] }), record() {}, list: async () => [] };
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-ollama-')), workspace = mkdtempSync(join(tmpdir(), 'hub-ollama-ws-'));
  const hub = createHub({ port: 0, dataDir, registry, implementations: { ollama } }); await hub.listen(); t.after(() => hub.close());
  const { store, runner } = hub, chat = store.newChat({ provider: 'ollama', workspace, title: '本地', options: { ollama: { model: 'qwen3:4b' } } });
  for (const text of ['第一问', '第二问']) { await runner.start(chat.id, text); await runner.active.get(chat.id)?.done; }
  assert.equal(calls.length, 2);
  assert.equal(calls[1].session, undefined, 'every turn starts fresh');
  assert.match(calls[1].prompt, /## 1 最新用户请求[^\n]*\n第二问\n[\s\S]*## 6 最近的原文[^\n]*\n[\s\S]*第一问[\s\S]*第1答/);
  for (const call of calls) {
    assert.ok(call.contextTools.definitions.some(tool => tool.name === 'starport_history_search'));
    assert.doesNotMatch(call.prompt, /starport_companion_call/);
  }
  assert.equal(store.messages(chat.id).at(-1).status, 'complete');
});

test('the real Ollama request repacks history for the model window and bounds the no-metadata fallback', async t => {
  const runs = [];
  for (const modelInfo of [{ 'general.architecture': 'qwen3', 'aux.context_length': 40960, 'qwen3.context_length': 4096 }, {}]) {
    const { host, requests } = await fakeOllama(t, { modelInfo, chunks: [{ message: { content: 'ok' }, done: true }] });
    const runtime = { command: process.execPath, prefixArgs: [], env: { OLLAMA_HOST: host } };
    const registry = { resolve: () => runtime, probe: async () => ({}), record() {}, list: async () => [] };
    const dataDir = mkdtempSync(join(tmpdir(), 'hub-ollama-window-')), workspace = mkdtempSync(join(tmpdir(), 'hub-ollama-window-ws-'));
    const hub = createHub({ port: 0, dataDir, registry });
    await hub.listen();
    try {
      const { store, runner } = hub, chat = store.newChat({ provider: 'ollama', workspace, title: '小窗口', options: { ollama: { model: 'qwen3:4b' } } });
      hub.compactor.saveSettings({ preset: 'rich' });
      for (let i = 0; i < 20; i++) {
        store.message(chat.id, 'user', 'ollama', `问题${i}`);
        store.message(chat.id, 'assistant', 'ollama', '答'.repeat(700), 'complete');
      }
      const { done, assistant } = await runner.start(chat.id, '最新请求保留全句');
      await done;
      const reply = store.messageById(chat.id, assistant.id);
      assert.equal(reply.status, 'complete', reply.details.error);
      assert.equal(requests.filter(row => row.path === '/api/show').length, 1);
      const { messages, options } = requests.find(row => row.path === '/api/chat').data;
      assert.match(messages[0].content, /最新请求保留全句\n/);
      assert.match(messages[0].content, /本工具没有历史读取工具/);
      assert.doesNotMatch(messages[0].content, /starport_history_read/);
      const expected = modelInfo['qwen3.context_length'] || 8192;
      assert.equal(options.num_ctx, expected);
      assert.ok(Buffer.byteLength(messages[0].content) <= expected * 0.75 * 3);
      assert.ok(reply.details.contextPack.omitted > 0);
      assert.equal(reply.details.contextPack.trimmed, false);
      runs.push(reply.details.contextPack.kept);
    } finally { await hub.close(); }
  }
  assert.ok(runs[0] < runs[1], `small model kept ${runs[0]}, fallback kept ${runs[1]}`);
});

test('Ollama uses native functions on tool-capable models and returns tool results to the same turn', async t => {
  const calls = [], events = [];
  const definitions = ['starport_companion_call', 'starport_companion_wait'].map(name => ({
    name, description: name, inputSchema: { type: 'object', properties: {} }
  }));
  const { host, requests } = await fakeOllama(t, { capabilities: ['completion', 'tools'], onChat(data, res) {
    const last = data.messages.at(-1);
    const result = last.role === 'tool' ? JSON.parse(last.content) : {};
    const message = result.status === 'done' ? { content: result.output }
      : { tool_calls: [{ function: result.callId
        ? { name: 'starport_companion_wait', arguments: { callId: result.callId } }
        : { name: 'starport_companion_call', arguments: { companion: 'levi', task: 'fixture' } } }] };
    res.end(JSON.stringify({ message, done: true, prompt_eval_count: 10, eval_count: 2 }) + '\n');
    return true;
  } });
  await runOllama({ runtime: { env: { OLLAMA_HOST: host } }, options: { model: 'qwen3:4b' }, prompt: 'Start',
    requireCompanionTools: true, contextTools: { definitions, async call(name, args) {
      calls.push([name,args]);
      return name === 'starport_companion_call' ? { callId: 'fixture-job' } : { status: 'done', output: 'Worker result' };
    } }, emit: event => events.push(event)
  });
  assert.deepEqual(calls, [
    ['starport_companion_call', { companion: 'levi', task: 'fixture' }],
    ['starport_companion_wait', { callId: 'fixture-job' }]
  ]);
  const turns = requests.filter(row => row.path === '/api/chat');
  assert.equal(turns.length, 3);
  assert.equal(turns[0].data.tools[0].function.name, 'starport_companion_call');
  assert.equal(turns[1].data.messages.at(-1).tool_name, 'starport_companion_call');
  assert.equal(events.find(event => event.type === 'usage').usage.input_tokens, 30);
  assert.equal(events.find(event => event.type === 'final-answer').text, 'Worker result');
});

test('Ollama identifies a model without tools before sending a required delegation prompt', async t => {
  const { host, requests } = await fakeOllama(t, { capabilities: ['completion'] });
  await assert.rejects(runOllama({ runtime: { env: { OLLAMA_HOST: host } }, options: { model: 'qwen3:4b' }, prompt: 'Start',
    requireCompanionTools: true, contextTools: { definitions: [{ name: 'starport_companion_call' }] }, emit() {}
  }), /不支持工具调用/);
  assert.equal(requests.some(row => row.path === '/api/chat'), false);
});
