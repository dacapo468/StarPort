import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { createHub } from '../src/server.mjs';
import { createPluginTextAI } from '../src/plugin-text-ai.mjs';
import { createPromptEnhancer } from '../src/prompt-enhance.mjs';

const draft = '如果用户同意，再把录音发到云端识别。先聊聊。';
const revised = '先聊聊云端识别。只有用户同意之后，才把录音发到云端。';
const base = { draft, context: true, provider: 'codex', model: 'fixture', service: '', chatId: 'this-chat' };
const response = (text = revised, suggestions = []) => ({ text: JSON.stringify({ text, suggestions }) });
const expected = message => error => error.message === message;

function fixture({ rows = [], run, chat, timeoutMs, inference } = {}) {
  const requests = [];
  const store = {
    chat: id => id === base.chatId ? chat || { provider: 'codex', project_bound: 1, world_visible: 0,
      options: { codex: { model: 'fixture', permissionMode: 'full-access', mode: 'goal' } } } : null,
    messagePage: (id, options) => {
      assert.equal(id, base.chatId);
      assert.ok(options.max <= 20 && !options.trace);
      return { messages: rows };
    },
  };
  const ai = { runOnce: async req => { requests.push(req); return run?.(req) ?? response(); } };
  const enhancer = createPromptEnhancer({ store, ai, inference, timeoutMs });
  return { requests, enhancer, generate: (fields, signal) => enhancer.generate({ ...base, ...fields }, signal) };
}

test('only the latest visible message text from this chat is used, and context is optional', async () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({ role: 'user', status: 'complete', content: 'turn ' + index }));
  rows.push(
    { role: 'system', status: 'complete', content: 'private instructions' },
    { role: 'assistant', status: 'complete', content: 'private card', details: { workflowRun: {} } },
    { role: 'assistant', status: 'running', content: 'private unfinished' },
    { role: 'user', status: 'complete', content: 'token api_key=private-token', details: { attachmentContext: 'private attachment' } },
    { role: 'assistant', status: 'complete', content: 'private progress', details: { tools: ['private tool'], finalAnswer: 'A'.repeat(3500) + 'end' } });
  const { requests, generate } = fixture({ rows });
  const result = await generate({ permissions: 'full-access', attachments: ['private-file'], recent: ['private'] });
  assert.deepEqual(result, { text: revised, suggestions: [], contextCount: 6 });
  const request = requests[0], data = JSON.parse(request.prompt);
  assert.equal(data.draft, draft);
  assert.equal(data.recent[0].text, 'turn 4');
  assert.ok(data.recent.at(-1).text.endsWith('end') && data.recent.at(-1).text.length < 1650);
  assert.equal(request.model, 'fixture');
  assert.equal(request.provider, 'codex');
  assert.doesNotMatch(JSON.stringify(request), /private|permissionMode|full-access|workspace|attachments/);
  await generate({ context: false });
  await generate({ chatId: null });
  for (const other of requests.slice(1)) assert.deepEqual(JSON.parse(other.prompt), { recent: [], draft });
});

test('preflight refuses missing chats, hidden desks, provider drift, invalid inputs and secrets before inference', async () => {
  const { requests, generate } = fixture();
  for (const [fields, code] of [
    [{ chatId: 'gone' }, 'enhance_changed'], [{ provider: 'claude' }, 'enhance_changed'],
    [{ chatId: null, model: '' }, 'enhance_model_required'],
    [{ chatId: null, model: '   ' }, 'enhance_model_required'],
    [{ chatId: null, provider: 'deepseek', model: 'flash', service: ' ' }, 'enhance_model_required'],
    [{ model: 'changed' }, 'enhance_changed'], [{ provider: 'mcode' }, 'enhance_provider'],
    [{ provider: 'unknown' }, 'enhance_provider'], [{ context: 'yes' }, 'enhance_request'],
    [{ draft: '' }, 'enhance_request'], [{ draft: 'a'.repeat(12001) }, 'enhance_long'],
    [{ draft: 'token api_key=private-token' }, 'enhance_secret'], [{ chatId: '../escape' }, 'enhance_request'],
  ]) await assert.rejects(generate(fields), expected(code));
  assert.equal(requests.length, 0);
  await assert.rejects(fixture({ chat: { options: { desk: {} } } }).generate(), expected('enhance_changed'));
  await assert.rejects(fixture({ chat: { project_bound: 0, world_visible: 0 } }).generate(), expected('enhance_changed'));
});

test('untrusted output is limited to the edited draft and separate suggestions', async () => {
  const { generate } = fixture({ run: () => ({ text: '\x60\x60\x60json\n' + JSON.stringify({
    text: revised, suggestions: ['  是否允许离线回退？  ', 42, null, 'X'.repeat(321)],
    action: 'send', permissions: 'full-access' }) + '\n\x60\x60\x60' }) });
  assert.deepEqual(await generate(), { text: revised, suggestions: ['是否允许离线回退？'], contextCount: 0 });
  for (const raw of ['not JSON', 'null', '[]', '{}', '{"text":1}', response(' ').text, response('x'.repeat(10000)).text,
    response('扩展'.repeat(135)).text, response('你希望这样做吗？', ['你希望这样做吗？']).text]) {
    await assert.rejects(fixture({ run: () => ({ text: raw }) }).generate(), expected('enhance_invalid'));
  }
  await assert.rejects(fixture({ run: () => response('@另一位 ' + revised) }).generate(), expected('enhance_mentions'));
  await assert.rejects(fixture({ run: () => { throw Error('sensitive provider diagnostic'); } }).generate(), expected('enhance_unavailable'));
});

test('cancel, timeout and shutdown release the preview lock and do not launch a duplicate', async () => {
  const { generate, enhancer, requests } = fixture({ run: () => new Promise(() => {}), timeoutMs: 100 });
  const controller = new AbortController();
  const pending = generate({}, controller.signal);
  assert.ok(enhancer.busy);
  await assert.rejects(generate(), expected('enhance_busy'));
  controller.abort();
  await assert.rejects(pending, expected('enhance_cancelled'));
  assert.ok(!enhancer.busy && requests[0].signal.aborted);
  await assert.rejects(generate({}, controller.signal), expected('enhance_cancelled'));
  const closing = generate();
  enhancer.close();
  await assert.rejects(closing, expected('enhance_cancelled'));
  assert.ok(!enhancer.busy && requests[1].signal.aborted);
  const timed = fixture({ run: () => new Promise(() => {}), timeoutMs: 15 });
  await assert.rejects(timed.generate(), expected('enhance_timeout'));
  assert.ok(!timed.enhancer.busy && timed.requests[0].signal.aborted);
  assert.equal(requests.length, 2);
});

test('Ollama receives a structured, tool-free request with no caller-supplied history', async t => {
  const calls = [];
  const endpoint = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    calls.push(JSON.parse(raw));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/show' ? { capabilities: ['completion', 'thinking'] } :
      { message: { content: response('Please compare the two options.').text } }));
  });
  await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { endpoint.closeAllConnections(); endpoint.close(resolve); }));
  const inference = createPluginTextAI({ env: { OLLAMA_HOST: 'http://127.0.0.1:' + endpoint.address().port } });
  const local = fixture({ inference });
  const result = await local.generate({ provider: 'ollama', chatId: null, draft: 'Compare the two options.', recent: ['other'] });
  assert.equal(result.text, 'Please compare the two options.');
  assert.equal(local.requests.length, 0);
  const wire = calls[1];
  assert.equal(wire.think, false);
  assert.equal(wire.model, 'fixture');
  assert.equal(wire.tools, undefined);
  assert.deepEqual(wire.format.required, ['text', 'suggestions']);
  assert.deepEqual(JSON.parse(wire.messages[1].content), { recent: [], draft: 'Compare the two options.' });
  assert.doesNotMatch(wire.messages[0].content, /\p{Script=Han}/u);
});

test('DeepSeek desktop keeps the selected service and never retries on an agent after a text-only failure', async () => {
  const provider = 'deepseek', model = 'chosen', service = 'deepseek-account';
  const chat = { provider, project_bound: 1, options: { deepseek: { provider: service, model } } };
  const calls = [];
  const inference = { configured: id => id === provider, run: async request => {
    calls.push(request);
    return calls.length === 1 ? response() : null;
  } };
  const local = fixture({ chat, inference });
  const fields = { provider, model, service, draft: '词'.repeat(12000) };
  assert.equal((await local.generate(fields)).text, revised);
  assert.equal(calls[0].provider, provider);
  assert.equal(calls[0].service, service);
  assert.equal(calls[0].model, model);
  assert.equal(JSON.parse(calls[0].prompt).draft, fields.draft);
  await assert.rejects(local.generate({ ...fields, service: 'deepseek-official' }), expected('enhance_changed'));
  await assert.rejects(local.generate(fields), expected('enhance_unavailable'));
  assert.equal(local.requests.length, 0);
  assert.equal(calls.length, 2);
});

test('local HTTP origin, token, read-only one-off execution and real draft separation', { timeout: 30000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-enhance-http-'));
  const calls = [];
  const registry = { list: async () => [{ id: 'codex', name: 'Codex', installed: true }],
    resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }), record: () => {} };
  const hub = createHub({ port: 0, mobilePort: 0, registry, dataDir, muteAlerts: true,
    workshopOptions: { autoRefresh: false }, implementations: { codex: async args => {
      calls.push(args);
      assert.deepEqual(readdirSync(args.cwd), []);
      args.emit({ type: 'session', id: 'mock-draft', ephemeral: true, model: 'fixture' });
      args.emit({ type: 'replace', text: response().text });
    } } });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { force: true, recursive: true, maxRetries: 10, retryDelay: 150 });
  });
  const url = 'http://127.0.0.1:' + await hub.listen();
  const chat = hub.store.newChat({ title: 'Existing chat', provider: 'codex', workspace: dataDir,
    options: { codex: { model: 'fixture', permissionMode: 'full-access' } } });
  const other = hub.store.newChat({ title: 'Another chat', provider: 'codex', workspace: dataDir });
  hub.store.message(chat.id, 'user', 'codex', 'Visible text', 'complete', { attachmentContext: 'Hidden-file' });
  hub.store.message(other.id, 'user', 'codex', 'Unrelated text', 'complete');
  const post = (headers, fields) => fetch(url + '/api/prompt-enhance', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url, 'X-Hub-Token': hub.token, ...headers },
    body: JSON.stringify({ ...base, chatId: chat.id, ...fields }),
  });
  for (const headers of [{ Origin: 'https://example.invalid' }, { 'X-Hub-Token': 'bad' }, { 'X-Forwarded-Host': 'example.invalid' }])
    assert.ok([401, 403].includes((await post(headers)).status));
  assert.equal((await post({}, { model: 'different' })).status, 409);
  assert.equal(calls.length, 0);
  const result = await post();
  assert.deepEqual(await result.json(), { text: revised, suggestions: [], contextCount: 1 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Visible text/);
  assert.doesNotMatch(calls[0].prompt, /Hidden-file|Unrelated text/);
  assert.equal(calls[0].options.sandbox, 'read-only');
  assert.ok(!calls[0].contextTools && !calls[0].turnMcp && !calls[0].session && calls[0].ephemeral);
  assert.ok(!existsSync(calls[0].cwd));
  assert.equal(hub.store.messages(chat.id).length, 1);
  assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM chats').get().n, 2);
});
