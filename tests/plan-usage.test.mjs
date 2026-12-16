import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PLAN_USAGE_SOURCES, readPlanUsage } from '../src/plan-usage.mjs';

const startTime = Date.UTC(2026, 11, 1);
const endTime = startTime + 5 * 3600000;
const cnVariable = 'STARPORT_GLM_CODING_PLAN_CN_API_KEY';
const globalVariable = 'STARPORT_GLM_CODING_PLAN_GLOBAL_API_KEY';
const sensitive = 'synthetic-do-not-disclose';

function setEnv(t, key, value) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

async function syntheticMmx(t, { payload, exit = 0, raw }) {
  const root = await mkdtemp(join(tmpdir(), 'starport-plan-usage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const windows = process.platform === 'win32';
  const entryDir = windows ? join(root, 'node_modules', 'mmx-cli', 'dist') : root;
  await mkdir(entryDir, { recursive: true });
  if (windows) await writeFile(join(root, 'mmx.cmd'), '@exit /b 99\r\n');
  await writeFile(join(entryDir, windows ? 'mmx.mjs' : 'mmx'), `${windows ? '' : '#!/usr/bin/env node\n'}
const args = ${JSON.stringify(['quota', 'show', '--output', 'json', '--non-interactive'])};
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(args)) process.exit(99);
if (process.env.${cnVariable} || process.env.ANTHROPIC_AUTH_TOKEN || process.env.MINIMAX_API_KEY) process.exit(99);
process.stderr.write(${JSON.stringify(sensitive)});
process.stdout.write(${JSON.stringify(raw ?? JSON.stringify(payload) ?? '')});
process.exitCode = ${exit};
`, { mode: 0o700 });
  // Unix fixtures use /usr/bin/env to find node, without finding an installed mmx.
  setEnv(t, 'PATH', windows ? root : `${root}:${process.execPath.slice(0, process.execPath.lastIndexOf('/'))}`);
  return root;
}

test('advertises only the two publicly supported background sources', async t => {
  assert.deepEqual(Object.keys(PLAN_USAGE_SOURCES), ['mcode', 'zcode']);
  for (const { label, url } of Object.values(PLAN_USAGE_SOURCES)) {
    assert.ok(label);
    assert.equal(new URL(url).protocol, 'https:');
  }
  t.mock.method(globalThis, 'fetch', () => assert.fail('Grok must not send a request'));
  const grok = await readPlanUsage('grok');
  assert.equal(grok.status, 'unavailable');
  assert.match(grok.reason, /\/usage/);
});

test('MiniMax runs the fixed official quota arguments and uses explicit remaining percentages', async t => {
  const root = await syntheticMmx(t, { payload: {
    model_remains: [{ model_name: 'video', current_interval_remaining_percent: 100 }, {
      model_name: 'general', start_time: startTime, end_time: endTime,
      current_interval_remaining_percent: 73.4, current_interval_usage_count: 734,
      current_weekly_remaining_percent: 0, current_weekly_status: 2,
      weekly_start_time: startTime, weekly_end_time: startTime + 7 * 86400000,
      api_key: sensitive
    }], account_id: sensitive
  } });
  setEnv(t, cnVariable, sensitive);
  setEnv(t, 'ANTHROPIC_AUTH_TOKEN', sensitive);
  setEnv(t, 'MINIMAX_API_KEY', sensitive);
  const usage = await readPlanUsage('mcode', { command: 'must-not-run' }, 'ignored-workspace', root, {
    command: 'must-not-run', url: 'https://example.invalid/', args: ['auth', 'login']
  });
  assert.deepEqual(usage, { status: 'ok', windows: [
    { label: '当前周期限额', usedPercent: 26.6, remainingPercent: 73.4,
      resetAt: new Date(endTime).toISOString(), durationMinutes: 300, slot: 'primary' },
    { label: '每周限额', usedPercent: 100, remainingPercent: 0,
      resetAt: new Date(startTime + 7 * 86400000).toISOString(), durationMinutes: 10080, slot: 'secondary' }
  ] });
});

test('MiniMax skips ambiguous legacy counters and weekly windows without a metered limit', async t => {
  const root = await syntheticMmx(t, { payload: { model_remains: [{ model_name: 'MiniMax-M*',
    current_interval_usage_count: 1400, current_interval_total_count: 1500,
    current_weekly_remaining_percent: 100, current_weekly_status: 3
  }] } });
  assert.equal((await readPlanUsage('mcode', null, root, root)).status, 'unavailable');
});

test('MiniMax does not present a non-plan cost report as a subscription quota', async t => {
  const root = await syntheticMmx(t, { payload: { used_amount: 23, remaining_balance: 15 } });
  const usage = await readPlanUsage('mcode', null, root, root);
  assert.equal(usage.status, 'unavailable');
  assert.equal(usage.windows, undefined);
  assert.equal(usage.native, undefined);
});

test('MiniMax labels boosted weekly quota as the base limit and omits invalid reset times', async t => {
  const root = await syntheticMmx(t, { payload: { model_remains: [{ model_name: 'MiniMax-M*',
    current_weekly_remaining_percent: 90, weekly_boost_permille: 1500, weekly_end_time: sensitive
  }] } });
  assert.deepEqual((await readPlanUsage('mcode', null, root, root)).windows, [
    { label: 'MiniMax-M* · 每周基础限额', usedPercent: 10, remainingPercent: 90,
      resetAt: null, durationMinutes: null, slot: 'secondary' }
  ]);
});

test('MiniMax missing CLI, auth errors, and invalid JSON yield fixed messages', async t => {
  await t.test('missing CLI', async st => {
    setEnv(st, 'PATH', '');
    assert.equal((await readPlanUsage('mcode')).status, 'unavailable');
  });
  await t.test('missing login', async st => {
    const root = await syntheticMmx(st, { exit: 3, raw: sensitive });
    assert.deepEqual(await readPlanUsage('mcode', null, root, root), {
      status: 'login_required', reason: '请先在官方 mmx 中登录 MiniMax'
    });
  });
  await t.test('bad JSON', async st => {
    const root = await syntheticMmx(st, { raw: sensitive });
    assert.deepEqual(await readPlanUsage('mcode', null, root, root), {
      status: 'error', reason: '厂商返回了无法识别的用量格式'
    });
  });
});

test('ZCode requires a single explicitly selected personal plan region', async t => {
  setEnv(t, cnVariable, undefined);
  setEnv(t, globalVariable, undefined);
  setEnv(t, 'ANTHROPIC_AUTH_TOKEN', sensitive);
  setEnv(t, 'ZHIPU_API_KEY', sensitive);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('must not transmit a key'));
  assert.equal((await readPlanUsage('zcode', { env: { [cnVariable]: sensitive } })).status, 'unavailable');
  process.env[cnVariable] = sensitive;
  process.env[globalVariable] = sensitive;
  assert.equal((await readPlanUsage('zcode')).status, 'unavailable');
  assert.equal(fetch.mock.callCount(), 0);
});

for (const [variable, other, origin] of [
  [cnVariable, globalVariable, 'https://open.bigmodel.cn'],
  [globalVariable, cnVariable, 'https://api.z.ai']
]) {
  test(`ZCode pins ${variable} to the official quota endpoint and returns safe fields`, async t => {
    setEnv(t, variable, 'synthetic-plan-key');
    setEnv(t, other, undefined);
    setEnv(t, 'ANTHROPIC_AUTH_TOKEN', sensitive);
    setEnv(t, 'ANTHROPIC_BASE_URL', 'https://example.invalid');
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 200, success: true, data: {
      limits: [
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 24.6, remaining: 7500, nextResetTime: endTime },
        { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 0 },
        { type: 'TIME_LIMIT', percentage: 100, usageDetails: [sensitive], nextResetTime: sensitive },
        { type: 'TOKENS_LIMIT', unit: 3, number: 5, currentValue: 20 },
        { type: sensitive, percentage: 10 }, null
      ], account: sensitive
    } }));
    const usage = await readPlanUsage('zcode', null, undefined, undefined, { url: 'https://example.invalid' });
    assert.equal(fetch.mock.callCount(), 1);
    const [url, init] = fetch.mock.calls[0].arguments;
    assert.equal(url, `${origin}/api/monitor/usage/quota/limit`);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'synthetic-plan-key');
    assert.deepEqual(usage, { status: 'ok', windows: [
      { label: '每周限额', usedPercent: 24.6, remainingPercent: 75.4, resetAt: new Date(endTime).toISOString() },
      { label: '5 小时限额', usedPercent: 0, remainingPercent: 100, resetAt: null },
      { label: 'MCP 限额', usedPercent: 100, remainingPercent: 0, resetAt: null }
    ] });
  });
}

test('ZCode drops raw HTTP and network failures, timeouts and oversized replies', async t => {
  setEnv(t, cnVariable, sensitive);
  setEnv(t, globalVariable, undefined);
  const replies = [
    () => new Response(sensitive, { status: 401 }),
    () => { throw new Error(sensitive); },
    () => { throw new DOMException(sensitive, 'TimeoutError'); },
    () => new Response(sensitive.repeat(30000)),
    () => Response.json({ code: 200, success: true, data: { limits: [{ type: 'CREDIT_LIMIT', percentage: -1 }] } })
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift()());
  for (const status of ['login_required', 'error', 'error', 'error', 'unavailable']) {
    const usage = await readPlanUsage('zcode');
    assert.equal(usage.status, status);
    assert.ok(usage.reason && !usage.reason.includes(sensitive));
  }
});
