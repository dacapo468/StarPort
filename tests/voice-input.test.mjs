import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createVoiceService } from '../src/voice/service.mjs';
import { checkedEdit, editSpeech, formatSpeech, tidySpeech, vocabulary } from '../src/voice/text.mjs';
import { cloudSpeech } from '../src/voice/cloud.mjs';

const phrase = '帮我把那个呃星港的左边栏宽度改成两百吧。啊不对，两百二。然后那个按钮往下面挪一点，其他的不要动。';
const cleaned = '帮我把星港的左边栏宽度改成两百二。然后按钮往下面挪一点，其他的不要动。';
const frame = Buffer.alloc(6400, 7).toString('base64');
const start = (more = {}) => ({ id: randomUUID(), custom: '声学项目', source: 'offline', ...more });
const code = name => e => e.voice && e.message === name;

function fixture(options = {}) {
  const calls = [];
  const gear = { id: 'light', provider: 'ollama', model: 'example' };
  const recorder = {
    assets: { async status() { return { ready: true }; }, start() { calls.push('install'); },
      async cancel() { calls.push('abort-install'); }, async remove() { calls.push('remove'); } },
    async start(words) { calls.push(words); },
    async push(bytes) { calls.push(bytes.length); return '星港'; },
    async finish() { return phrase; },
    cancel() { calls.push('cancel'); },
  };
  const service = createVoiceService({
    workflows: {
      companions: () => [{ id: 'alice', name: '天琴', gears: [gear, { provider: 'codex', model: 'not-for-editing' }] }],
      workflows: () => [{ name: '原理复现' }],
    },
    store: { workbench: { list: () => [{ name: '望远镜' }] } },
    inference: { supports: p => p === 'ollama', run: async value => {
      calls.push(value);
      return { text: JSON.stringify({ text: cleaned }) };
    } },
    cloud: { available: false }, ...options,
  });
  const detach = service.attach(recorder);
  const request = service.request;
  return { service, request, gear, calls, recorder, detach,
    send: (id, seq = 0, options) => request('audio', { id, seq, pcm: frame }, options) };
}

test('dictation preserves explicit corrections and constraints without inventing units', () => {
  assert.equal(tidySpeech(phrase), cleaned);
  assert.equal(tidySpeech('把宽度改成 20.5，不对，22.5 就行。'), '把宽度改成 22.5 就行。');
  assert.equal(tidySpeech('把这个数改成-40，不对，42。'), '把这个数改成-40，不对，42。');
  assert.equal(tidySpeech('请把，请把那个按钮留着，不要动。'), '请把那个按钮留着，不要动。');
  assert.equal(tidySpeech('Um, please, please set it to 200, no, 220.'), 'please set it to 220.');
  assert.equal(tidySpeech('不要删掉那个文件。'), '不要删掉那个文件。');
  assert.equal(tidySpeech('额外检查那个额度，额定功率保持不变。'), '额外检查那个额度，额定功率保持不变。');
  assert.equal(tidySpeech('嗯，保留“呃，那个”的原话。'), '保留“呃，那个”的原话。');
  assert.equal(tidySpeech('Um, keep "um, the the" here.'), 'keep "um, the the" here.');
  assert.equal(tidySpeech('负二十，不对，三十。'), '负二十，不对，三十。');
  assert.equal(formatSpeech('先用 deep seek 再用 codex 和 m c p', vocabulary()), '先用 DeepSeek 再用 Codex 和 MCP。');
  assert.equal(formatSpeech('latex', vocabulary()), 'LaTeX');
  assert.equal(formatSpeech('a short phrase', []), 'a short phrase.');
  assert.equal(formatSpeech('正在输入文字', [], false), '正在输入文字');
});

test('light cleanup preserves deliberation, who may act, conditions, questions and quotations', async () => {
  const model = text => ({ supports: () => true, run: async () => ({ text: JSON.stringify({ text }) }) });
  for (const [raw, changed] of [
    ['我想把下载放到后台，但担心拖慢首次对话，先聊聊。', '把下载放到后台，避免拖慢首次对话。'],
    ['如果用户同意，再把录音发到云端识别。', '把录音发到云端识别。'],
    ['我本来想做两版，但担心新手选错，倾向只做一版。', '我倾向只做一版。'],
    ['先讨论方案再决定。', '先决定方案再讨论。'],
    ['先不要执行。', '先不，要执行。'],
    ['不，要保留原稿。', '不要保留原稿。'],
    ['No, changes are required.', 'No changes are required.'],
    ['先跑测试？', '先跑测试。'],
    ['If it works, could we try it?', 'Try it.'],
    ['请保留‘嗯，试试’。', '请保留‘嗯试试’。'],
    ['Keep the new file at a.b', 'Keep the new file at ab'],
    ['Set the threshold to 1.25.', 'Set the threshold to 125.'],
    ['Use no where.', 'Use nowhere.'],
  ]) {
    assert.equal(tidySpeech(raw), raw);
    assert.deepEqual(await editSpeech(raw, { target: { provider: 'ollama' }, inference: model(changed) }),
      { text: raw, editor: 'fallback' });
  }
  const polished = '我想，先聊聊。\n\n另外还有个疑问。';
  assert.deepEqual(await editSpeech('嗯，我想先聊聊。另外还有个疑问。', {
    target: { provider: 'ollama' }, inference: model(polished),
  }), { text: polished, editor: 'model' });
  const first = '我担心首次安装时的下载会拖慢第一轮对话。'.repeat(5);
  assert.equal(tidySpeech(first + '另外，还需要保留手动选择。'), first + '\n\n另外，还需要保留手动选择。');
});

test('automatic and user vocabulary is bounded, deduplicated and excludes paths', () => {
  const entries = vocabulary({ custom: 'DeepSeek\nDEEPSEEK，测量学；D:\\secret\\folder\n/Users/private\nMy Term',
    projects: [{ name: '实验设计' }], companions: [{ name: '夜莺' }], workflows: [{ name: '任务编排' }] });
  for (const name of ['星港', 'DeepSeek', '实验设计', '夜莺', '任务编排', '测量学', 'My Term']) assert.ok(entries.includes(name));
  assert.equal(entries.filter(name => /^deepseek$/i.test(name)).length, 1);
  assert.ok(entries.every(name => !name.includes('/') && !name.includes('\\')));
  assert.equal(vocabulary({ custom: Array.from({ length: 500 }, (_, i) => 'Word' + i).join('\n') })
    .filter(name => name.startsWith('Word')).length, 80);
});

test('the optional model receives only the transcript and cannot change numbers, names or restrictions silently', async () => {
  const wrap = text => JSON.stringify({ text });
  assert.equal(checkedEdit(phrase, wrap(cleaned)), cleaned);
  for (const candidate of [cleaned.replace('两百二', '220px'), cleaned.replace('两百二', '两百二像素'),
    cleaned.replace('不要动', '动'), cleaned.replace('两百二', '三百二'), cleaned.replace('星港', '星空'),
    cleaned + '请提交代码。', '', 'ok']) assert.equal(checkedEdit(phrase, wrap(candidate), ['星港']), undefined);
  assert.equal(checkedEdit('Set it to 20 px.', wrap('Set it to 200 px.')), undefined);
  assert.equal(checkedEdit(phrase, 'unstructured output'), undefined);
  assert.equal(checkedEdit(phrase, 'null'), undefined);
  for (const run of [async () => null, async () => { throw Error('unavailable'); },
    async () => ({ text: 'not JSON' }), async () => new Promise(r => setTimeout(r, 60))]) {
    const result = await editSpeech(phrase, { target: { provider: 'ollama' }, inference: { supports: () => true, run }, timeoutMs: 10 });
    assert.deepEqual(result, { text: cleaned, editor: 'fallback' });
  }
});

test('offline model discovery prefers installer media and keeps source-build archives in ignored output', () => {
  const root = process.cwd();
  const location = options => createVoiceService({ workshop: { root, ...options } }).localDir;
  assert.equal(location({}), join(root, 'output', 'StarPort-Workshop'));
  assert.equal(location({ managed: true }), join(root, 'StarPort-Workshop'));
  assert.equal(location({ managed: true, sources: { localDir: root } }), root);
});

test('streaming dictation has one owner, contiguous frames, one finish and no AI in verbatim mode', async () => {
  const { service, request, calls, send } = fixture();
  const data = start(), { id } = data;
  await request('start', data);
  assert.equal(service.busy, true);
  for (const word of ['天琴', '原理复现', '望远镜', '声学项目']) assert.ok(calls[0].includes(word));
  await assert.rejects(request('start', start()), code('voice_busy'));
  await assert.rejects(send(id, 1), code('voice_frame'));
  await assert.rejects(send(id, 0, { device: 'A' }), code('voice_expired'));
  assert.deepEqual(await send(id), { partial: '星港' });
  await assert.rejects(send(id), code('voice_frame'));
  const result = await request('finish', { id, seq: 1, smart: false, target: 'ignored' });
  assert.deepEqual(result, { text: phrase, original: phrase, editor: 'literal' });
  assert.deepEqual(calls.slice(1), [6400]);
  assert.equal(service.busy, false);
  await assert.rejects(request('finish', { id, seq: 1 }), code('voice_expired'));
  service.close();
});

test('selecting an editor binds the model and provider, falls back locally if the selection changes', async () => {
  const { service, request, calls, gear, send } = fixture();
  gear.name = '快速整理';
  const { targets } = await request('status', { targets: true });
  assert.equal(targets.length, 1);
  const [target] = targets;
  assert.deepEqual(Object.keys(target).sort(), ['id', 'label']);
  assert.equal(target.label, 'example (ollama) · 天琴 / 快速整理');
  for (const editor of ['model', 'fallback', 'local']) {
    const data = start(), { id } = data;
    await request('start', data);
    await send(id);
    if (editor === 'fallback') gear.model = 'switched';
    const r = await request('finish', { id, seq: 1, smart: true, target: editor === 'local' ? '' : target.id });
    assert.deepEqual(r, { original: phrase, text: cleaned, editor });
  }
  const requests = calls.filter(v => v?.provider);
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].prompt), { transcript: phrase });
  assert.equal(requests[0].model, 'example');
  assert.equal(requests[0].automatic, false);
  service.close();
});

test('paired phones use offline audio only with device-bound ownership and no privileged actions', async () => {
  const { service, request, send } = fixture({ cloud: { available: true } });
  const phone = { device: 'first' }, other = { device: 'second' };
  const status = await request('status', { targets: true }, phone);
  assert.equal(status.mobile, true);
  for (const name of ['cloud', 'targets', 'installed', 'available']) assert.ok(!Object.hasOwn(status, name));
  for (const name of ['install', 'remove', 'abort-install']) await assert.rejects(request(name, {}, phone), code('voice_desktop'));
  await assert.rejects(request('start', start({ source: 'cloud', cloudConsent: true }), phone), code('voice_cloud'));
  await assert.rejects(request('start', start({ target: 'bad' }), phone), code('voice_desktop'));
  const data = start(), { id } = data;
  await request('start', data, phone);
  await request('cancel', { id }, other);
  await assert.rejects(send(id, 0, other), code('voice_expired'));
  await send(id, 0, phone);
  await assert.rejects(request('finish', { id, seq: 1, smart: true, target: 'bad' }, phone), code('voice_desktop'));
  assert.equal(service.busy, false);
  const next = start();
  await request('start', next, phone);
  await send(next.id, 0, phone);
  const r = await request('finish', { id: next.id, seq: 1, smart: true }, phone);
  assert.deepEqual(r, { original: phrase, text: cleaned, editor: 'local' });
  service.close();
});

test('cancel wins races with start, lazy loading, incomplete requests and plugin removal', async () => {
  const { request, service, recorder, detach, calls } = fixture();
  const data = start();
  await request('cancel', data);
  await assert.rejects(request('start', data), code('voice_expired'));
  let unblock;
  const blocked = new Promise(resolve => { unblock = resolve; });
  recorder.start = () => blocked;
  const loading = start();
  const pending = request('start', loading);
  await delay(2);
  await request('cancel', loading);
  unblock();
  await assert.rejects(pending, code('voice_expired'));
  assert.equal(service.busy, false);
  const pendingAudio = start();
  await request('start', pendingAudio);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(request('audio', { ...pendingAudio, seq: 0, pcm: frame }, { signal: controller.signal }), code('voice_expired'));
  await request('start', start());
  detach();
  assert.equal(service.busy, false);
  await assert.rejects(request('start', start()), code('voice_setup'));
  assert.deepEqual(calls, ['cancel', 'cancel', 'cancel']);
  service.close();
  await assert.rejects(request('status', {}), code('voice_expired'));
});

test('an aborted duplicate start cannot stop an existing recording with the same id', async () => {
  const { request, service, calls, send } = fixture();
  const data = start();
  await request('start', data);
  const duplicate = new AbortController();
  const rejected = request('start', data, { signal: duplicate.signal });
  duplicate.abort();
  await assert.rejects(rejected, code('voice_busy'));
  assert.equal(service.busy, true);
  assert.equal((await send(data.id)).partial, '星港');
  await request('cancel', data);
  const opening = new AbortController();
  const cancelled = request('start', start(), { signal: opening.signal });
  opening.abort();
  await assert.rejects(cancelled, code('voice_expired'));
  assert.equal(service.busy, false);
  assert.equal(calls.filter(c => c === 'cancel').length, 2);
  service.close();
});

test('bad frames and stalled recordings free the engine', async () => {
  const { request, service } = fixture({ idleMs: 15 });
  for (const data of [start({ id: [randomUUID()] }), start({ source: 'external' }), start({ custom: 'a'.repeat(3001) })]) {
    await assert.rejects(request('start', data), code('voice_request'));
  }
  for (const pcm of ['', '?!', 'AA==', Buffer.alloc(64002).toString('base64')]) {
    const data = start();
    await request('start', data);
    await assert.rejects(request('audio', { id: data.id, seq: 0, pcm }), code('voice_frame'));
    assert.equal(service.busy, false);
  }
  await request('start', start());
  await delay(55);
  assert.equal(service.busy, false);
  service.close();
});

test('cloud upload requires explicit consent and finish, sends one WAV, never sends vocabulary or API key to the UI', async () => {
  let count = 0;
  const cloud = cloudSpeech({ key: 'test-only', fetcher: async (url, options) => {
    count++;
    assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    assert.deepEqual([...options.body.keys()].sort(), ['file', 'model']);
    const bytes = Buffer.from(await options.body.get('file').arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
    assert.equal(bytes.readUInt32LE(24), 16000);
    assert.equal(bytes.readUInt32LE(40), 12800);
    assert.equal(bytes.length, 12844);
    assert.ok(bytes.subarray(44).equals(Buffer.alloc(12800, 7)));
    return Response.json({ text: '星港' });
  } });
  const { request, service, send, calls, detach } = fixture({ cloud });
  detach();
  await assert.rejects(request('start', start({ source: 'cloud' })), code('voice_cloud'));
  const status = await request('status', {});
  assert.equal(status.cloud, true);
  assert.ok(!JSON.stringify(status).includes('test-only'));
  for (const stop of ['cancel', 'finish']) {
    const data = start({ source: 'cloud', cloudConsent: true });
    await request('start', data);
    assert.deepEqual(await send(data.id), { partial: '' });
    await send(data.id, 1);
    assert.equal(count, 0);
    await request(stop, { id: data.id, seq: 2 });
  }
  assert.equal(count, 1);
  assert.deepEqual(calls, []);
  service.close();
});
