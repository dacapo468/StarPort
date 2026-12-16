import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

const fixtureToken = 'fixture-kimi-server-bearer';
const sensitive = 'fixture-do-not-return';
let importNumber = 0;

async function loadReader(port, token) {
  if (port === undefined) delete process.env.STARPORT_KIMI_USAGE_PORT;
  else process.env.STARPORT_KIMI_USAGE_PORT = String(port);
  if (token === undefined) delete process.env.STARPORT_KIMI_USAGE_TOKEN;
  else process.env.STARPORT_KIMI_USAGE_TOKEN = token;
  try {
    return await import(`../src/kimi-usage.mjs?fixture=${++importNumber}`);
  } finally {
    delete process.env.STARPORT_KIMI_USAGE_PORT;
  }
}

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

function reply(res, payload, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

const quota = value => ({ code: 0, data: { kind: 'ok', quota: value } });

test('reads only the documented loopback route, projects quota and wallet, and consumes the dedicated bearer', async t => {
  let request;
  const port = await listen(t, (req, res) => {
    request = { method: req.method, path: req.url, authorization: req.headers.authorization };
    reply(res, {
      ...quota({
        usages: {
          limit5h: { usedRatio: 0.2, resetAt: '2026-12-16T08:30:00.123456+08:00', id: sensitive },
          limit7d: { usedRatio: 1 },
          monthTotal: { usedRatio: 0 },
          monthCode: { usedRatio: 0.357, resetAt: sensitive },
          newWindow: { usedRatio: 0.1, name: sensitive }
        },
        extraUsage: { balanceCents: 2305, totalCents: 5000, monthlyUsedCents: 2695, currency: 'CNY' }
      }),
      request_id: sensitive,
      msg: sensitive
    });
  });
  const { readKimiUsage, KIMI_USAGE_SOURCES } = await loadReader(port, fixtureToken);
  assert.equal(process.env.STARPORT_KIMI_USAGE_TOKEN, undefined);
  assert.deepEqual(Object.keys(KIMI_USAGE_SOURCES), ['kimi']);
  assert.deepEqual(Object.keys(KIMI_USAGE_SOURCES.kimi), ['label', 'url']);
  const optionTrap = new Proxy({}, { get() { assert.fail('loader input must not control the request'); } });
  assert.deepEqual(await readKimiUsage('kimi', optionTrap, sensitive, sensitive, optionTrap), {
    status: 'ok',
    windows: [
      { label: '5 小时限额', usedPercent: 20, remainingPercent: 80, resetAt: '2026-12-16T00:30:00.123Z' },
      { label: '每周限额', usedPercent: 100, remainingPercent: 0, resetAt: null },
      { label: '月度总额度', usedPercent: 0, remainingPercent: 100, resetAt: null },
      { label: '月度编程额度', usedPercent: 35.7, remainingPercent: 64.3, resetAt: null }
    ],
    reports: [{ label: '加油包余额', text: '23.05 CNY' }]
  });
  assert.deepEqual(request, { method: 'GET', path: '/api/v1/oauth/usage', authorization: `Bearer ${fixtureToken}` });
});

test('does not query without dedicated configuration or for another provider', async t => {
  let hit = false;
  const port = await listen(t, (req, res) => {
    hit = true;
    reply(res, {});
  });
  for (const [configuredPort, configuredToken, id] of [
    [port, undefined, 'kimi'], [port, 'token\r\nInjected: value', 'kimi'],
    [`127.0.0.1:${port}`, fixtureToken, 'kimi'], [port, fixtureToken, 'deepseek']
  ]) {
    const { readKimiUsage } = await loadReader(configuredPort, configuredToken);
    const result = await readKimiUsage(id, { env: { KIMI_API_KEY: fixtureToken } }, '', '', { token: fixtureToken });
    assert.equal(result.status, 'unavailable');
    assert.match(result.reason, /\/usage/);
    assert.equal(process.env.STARPORT_KIMI_USAGE_TOKEN, undefined);
  }
  assert.equal(hit, false);
});

test('ignores invalid windows, session consumption and wallet spending without an explicit balance', async t => {
  const value = {
    usages: { limit5h: { usedRatio: '0.5' }, limit7d: { usedRatio: -1 }, monthTotal: { usedRatio: 1.5 } },
    extraUsage: { currency: 'CNY', totalCents: 900, monthlyUsedCents: 300 },
    session: { tokens: 1234 },
    limit: 10000,
    used: 1234
  };
  const port = await listen(t, (req, res) => reply(res, quota(value)));
  const { readKimiUsage } = await loadReader(port, fixtureToken);
  assert.deepEqual(await readKimiUsage('kimi'), {
    status: 'unavailable', reason: 'Kimi Code 未返回可用额度，请在 CLI 输入 /usage 或查看官方控制台'
  });
  value.extraUsage.balanceCents = 0;
  assert.deepEqual(await readKimiUsage('kimi'), {
    status: 'ok', windows: [], reports: [{ label: '加油包余额', text: '0.00 CNY' }]
  });
  value.extraUsage.currency = sensitive;
  value.usages.limit5h.usedRatio = 0.7;
  assert.deepEqual(await readKimiUsage('kimi'), {
    status: 'ok', windows: [{ label: '5 小时限额', usedPercent: 70, remainingPercent: 30, resetAt: null }], reports: []
  });
});

test('does not follow redirects or forward the bearer, including to a second loopback server', async t => {
  let redirected = false;
  const target = await listen(t, (req, res) => {
    redirected = true;
    reply(res, quota({ usages: { limit5h: { usedRatio: 0 } } }));
  });
  const port = await listen(t, (req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${target}/` });
    res.end(sensitive);
  });
  const { readKimiUsage } = await loadReader(port, fixtureToken);
  const result = await readKimiUsage('kimi');
  assert.equal(result.status, 'error');
  assert.doesNotMatch(result.reason, /fixture/);
  assert.equal(redirected, false);
});

test('distinguishes local bearer rejection, upstream login and an unsupported endpoint', async t => {
  let response;
  const port = await listen(t, (req, res) => reply(res, response.payload, response.status));
  const { readKimiUsage } = await loadReader(port, fixtureToken);
  for (const [status, payload, expected, reason] of [
    [401, { code: 40101 }, 'error', /本机服务未接受令牌/],
    [200, { code: 40101 }, 'error', /本机服务未接受令牌/],
    [200, { code: 0, data: { kind: 'error', status: 401, message: sensitive } }, 'login_required', /登录/],
    [200, { code: 0, data: { kind: 'error', status: 429, message: sensitive } }, 'error', /额度查询失败/],
    [200, { code: 50001, data: quota({ usages: { limit5h: { usedRatio: 0 } } }).data }, 'error', /额度查询失败/],
    [404, {}, 'unavailable', /\/usage/]
  ]) {
    response = { status, payload: { ...payload, msg: sensitive } };
    const result = await readKimiUsage('kimi');
    assert.deepEqual(Object.keys(result), ['status', 'reason']);
    assert.equal(result.status, expected);
    assert.match(result.reason, reason);
    assert.doesNotMatch(result.reason, /fixture/);
  }
});

test('bounds response size and handles HTML, invalid JSON and failed connections safely', async t => {
  let payload = '';
  let contentType = 'application/json';
  const port = await listen(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(payload);
  });
  const { readKimiUsage } = await loadReader(port, fixtureToken);
  for (const [type, text, status] of [
    ['text/html', `<p>${sensitive}</p>`, 'unavailable'],
    ['application/json', sensitive, 'error'],
    ['application/json', JSON.stringify({ ...quota({}), padding: sensitive.repeat(5000) }), 'unavailable']
  ]) {
    payload = text;
    contentType = type;
    const result = await readKimiUsage('kimi');
    assert.equal(result.status, status);
    assert.doesNotMatch(result.reason, /fixture/);
  }
  const disconnected = await listen(t, req => req.socket.destroy());
  const { readKimiUsage: readDisconnected } = await loadReader(disconnected, fixtureToken);
  assert.equal((await readDisconnected('kimi')).status, 'error');
});

test('uses a deadline even after headers arrive', async t => {
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', delay => {
    assert.equal(delay, 8000);
    return originalTimeout(150);
  });
  let sent = false;
  const port = await listen(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{');
    sent = true;
  });
  const { readKimiUsage } = await loadReader(port, fixtureToken);
  assert.equal((await readKimiUsage('kimi')).status, 'error');
  assert.equal(sent, true);
});
