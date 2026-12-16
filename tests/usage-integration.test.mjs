import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { childEnvironment } from '../src/process.mjs';

const cnKey = 'STARPORT_GLM_CODING_PLAN_CN_API_KEY';
const globalKey = 'STARPORT_GLM_CODING_PLAN_GLOBAL_API_KEY';
const kimiToken = 'STARPORT_KIMI_USAGE_TOKEN';
const supported = ['codex', 'claude', 'antigravity', 'deepseek', 'ollama',
  'mcode', 'zcode', 'kimi', 'qoder', 'qodercn', 'copilot'];
const unsupported = ['grok', 'qwen', 'codebuddy', 'opencode', 'acp-custom', 'constructor', '__proto__', 'toString'];

function setEnv(t, key, value) {
  const previous = process.env[key];
  const apply = value => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  t.after(() => apply(previous));
  apply(value);
}

test('plan usage can be imported first and uses no real CLI or account', async t => {
  setEnv(t, 'PATH', '');
  setEnv(t, cnKey, undefined);
  setEnv(t, globalKey, undefined);
  const { readPlanUsage } = await import('../src/plan-usage.mjs');
  assert.match((await readPlanUsage('mcode')).reason, /未找到官方 mmx/);
  assert.match((await readPlanUsage('zcode')).reason, /请仅为一个地区/);
});

test('the shared reader dispatches account and plan usage without exposing credentials', async t => {
  const token = 'synthetic-kimi-bearer';
  const privateValue = 'synthetic-credential-must-not-leak';
  let kimiCalls = 0;
  const server = createServer((req, res) => {
    kimiCalls++;
    if (req.url !== '/api/v1/oauth/usage' || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, msg: privateValue, data: { kind: 'ok', quota: {
      extraUsage: { currency: 'CNY', balanceCents: 0 }
    } } }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  setEnv(t, 'STARPORT_KIMI_USAGE_PORT', String(server.address().port));
  setEnv(t, kimiToken, token);
  setEnv(t, cnKey, privateValue);
  setEnv(t, globalKey, undefined);
  setEnv(t, 'PATH', '');
  const { loadUsage, UsageReader, USAGE_SOURCES } = await import('../src/usage.mjs');
  assert.equal(process.env[kimiToken], undefined);
  assert.deepEqual(Object.keys(USAGE_SOURCES).sort(), [...supported].sort());
  const child = childEnvironment({ [kimiToken]: token, [globalKey.toLowerCase()]: privateValue, FIXTURE: 'retained' });
  for (const key of [kimiToken, cnKey, globalKey, globalKey.toLowerCase()]) assert.equal(Object.hasOwn(child, key), false);
  assert.equal(child.FIXTURE, 'retained');
  assert.equal(process.env[cnKey], privateValue);

  const reader = new UsageReader();
  const [kimi, same] = await Promise.all([reader.get('kimi', null, 'one'), reader.get('kimi', {}, 'two')]);
  assert.deepEqual(kimi, same);
  assert.equal(kimi.status, 'ok');
  assert.deepEqual(kimi.reports, [{ label: '加油包余额', text: '0.00 CNY' }]);
  assert.equal(kimi.source, USAGE_SOURCES.kimi);
  assert.doesNotMatch(JSON.stringify(kimi), /synthetic/);
  assert.equal((await reader.get('kimi', null, 'other')).cached, true);
  assert.equal(kimiCalls, 1);

  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 200, data: { limits: [
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 100 },
    { type: 'TIME_LIMIT', currentValue: 12 }
  ] } }));
  const glm = await reader.get('zcode', null, 'one');
  assert.equal(glm.status, 'ok');
  assert.equal(glm.windows.length, 1);
  assert.equal(glm.windows[0].remainingPercent, 0);
  assert.equal((await reader.get('zcode', {}, 'two')).cached, true);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].headers.Authorization, privateValue);
  assert.doesNotMatch(JSON.stringify([...reader.cache.keys()]), /synthetic/);
  delete process.env[cnKey];
  assert.equal((await reader.get('zcode', null, 'one')).status, 'unavailable');
  assert.equal(fetch.mock.callCount(), 1);

  assert.match((await reader.get('mcode', null)).reason, /未找到官方 mmx/);
  for (const id of ['qoder', 'qodercn', 'copilot']) {
    assert.equal((await reader.get(id, null)).status, 'unavailable');
    assert.match((await reader.get(id, { command: 'fixture-non-absolute' })).reason, /可执行文件/);
  }
  for (const id of unsupported) {
    await assert.rejects(reader.get(id, null), /未知工具/);
    await assert.rejects(loadUsage(id, null), /未知工具/);
  }
});

test('refresh clears cached quota when a loader throws, without returning diagnostics', async () => {
  let calls = 0;
  const reader = new (await import('../src/usage.mjs')).UsageReader('', () => {
    if (++calls === 1) return { status: 'ok' };
    if (calls === 2) throw Error('synthetic plain-text secret');
    throw null;
  });
  assert.equal((await reader.get('copilot', null)).status, 'ok');
  for (const options of [{ refresh: true }, {}]) {
    const result = await reader.get('copilot', null, '', options);
    assert.equal(result.status, 'error');
    assert.equal(result.cached, undefined);
    assert.equal(result.reason, '额度查询失败，请检查原工具的登录、版本和网络');
  }
  assert.equal(calls, 3);
});

test('quota dialog offers only supported providers and renders zero, unlimited and unknown distinctly', async () => {
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; },
    querySelector() {}, replaceChildren(...children) { this.children = children; } };
  const el = (tag, attrs, children = []) => ({ tag, attrs, children, dataset: {},
    append(...nodes) { this.children.push(...nodes); }, addEventListener(event, callback) { this[event] = callback; } });
  const requests = [];
  const result = { provider: 'copilot', windows: [{ label: '高级请求额度', remainingPercent: 0, usedPercent: 100 }],
    native: { quotaSnapshots: { chat: { unlimited: true, entitlementRequests: -1, remainingPercentage: null } },
      constructor: null } };
  const context = { $: () => dialog, el, t: (text, params = {}) => {
    assert.equal(typeof text, 'string');
    return text.replace(/\{(\w+)\}/g, (key, name) => params[name] ?? key);
  }, notice: text => text, i18n: { language: 'zh' }, URLSearchParams, currentId: () => 'copilot',
  state: { providers: [...supported, ...unsupported].map(id => ({ id, name: id })), options: {} },
  api: async path => {
    requests.push(path);
    return path.startsWith('/providers/qoder/')
      ? { provider: 'qoder', native: { orgResourcePackage: { cap: 100, remaining: 0, available: false } } }
      : result;
  } };
  runInNewContext(await readFile(new URL('../public/usage.js', import.meta.url), 'utf8'), context);
  const { StarportUsage: usage } = context;
  for (const id of supported) assert.equal(usage.supports(id), true);
  for (const id of unsupported) {
    assert.equal(usage.supports(id), false);
    await usage.open(id);
  }
  assert.deepEqual(requests, []);
  await usage.open('copilot');
  assert.match(requests[0], /^\/providers\/copilot\/usage\?/);
  function* walk(node) {
    if (!node) return;
    yield node;
    for (const child of node.children || []) yield* walk(child);
  }
  const nodes = () => [...walk(dialog)];
  const openDetails = label => {
    const detail = nodes().find(node => node.tag === 'details' && node.children[0].attrs.text === label);
    detail.open = true;
    detail.toggle();
  };
  assert.deepEqual(nodes().filter(node => node.tag === 'option').map(node => node.attrs.value), supported);
  assert.ok(nodes().some(node => node.attrs?.text === '剩余 0%'));
  openDetails('账号限额');
  openDetails('聊天额度');
  const strings = nodes().map(node => node.attrs?.text);
  for (const label of ['请求上限', '无限额', '厂商未提供', 'constructor']) assert.ok(strings.includes(label));
  assert.ok(!strings.includes('-1'));
  await usage.open('qoder');
  openDetails('组织共享额度');
  const qoder = nodes().map(node => node.attrs?.text);
  for (const label of ['上限', '100', '剩余额度', '0', '否']) assert.ok(qoder.includes(label));
  assert.ok(!qoder.includes('支出限制'));
});
