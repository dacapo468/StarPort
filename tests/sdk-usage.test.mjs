import assert from 'node:assert/strict';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { SDK_USAGE_SOURCES } from '../src/sdk-usage.mjs';

const qoderSdk = `
  import assert from 'node:assert/strict';
  import { appendFileSync, readdirSync } from 'node:fs';
  import { basename } from 'node:path';
  export function qodercliAuth() { return { type: 'qodercli' }; }
  export async function startDaemon(options) {
    assert.deepEqual(options.auth, { type: 'qodercli' });
    assert.equal(options.launchMode, 'process');
    assert.deepEqual(readdirSync(process.cwd()), []);
    const cli = options.pathToQoderCLIExecutable;
    const scenario = basename(cli).split('.')[0];
    const log = message => appendFileSync(cli + '.log', message + '\\n');
    log(process.cwd());
    return {
      async getUsageInfo() {
        log('getUsageInfo');
        if (scenario === 'auth') throw Object.assign(new Error('Bearer fake-private-error'), { exitCode: 41 });
        if (scenario === 'session') return { userId: 'private-account', session: { total_credits: 900 } };
        if (scenario === 'null') return null;
        if (scenario === 'aggregate') return { totalUsagePercentage: 0, userQuota: { used: 22 } };
        return {
          userId: 'private-account', userType: 'private-plan', upgradeUrl: 'https://private.example',
          totalUsagePercentage: 27.5, isQuotaExceeded: false,
          userQuota: { total: 200, used: 50, remaining: 150, percentage: 25, unit: 'credits' },
          addOnQuota: { total: 20, used: 20, remaining: 0, unit: 'private-unit', detailUrl: 'https://private.example' },
          orgResourcePackage: { cap: 800, remaining: 600, available: false, unit: 'Credits' },
          session: { total_credits: 900 }
        };
      },
      async stop() { log('stop'); }
    };
  }
`;

const copilotSdk = `
  import assert from 'node:assert/strict';
  import { appendFileSync, readdirSync } from 'node:fs';
  import { basename } from 'node:path';
  export const RuntimeConnection = { forSpawnedStdio: input => ({ ...input, kind: 'spawned-stdio' }) };
  export class CopilotClient {
    constructor({ mode, runtime, github }) {
      assert.equal(mode, 'coding-agent');
      assert.equal(runtime.kind, 'spawned-stdio');
      assert.deepEqual(github, { useLoggedInUser: true });
      assert.deepEqual(readdirSync(runtime.workingDirectory), []);
      assert.equal(runtime.workingDirectory, process.cwd());
      const cli = runtime.args[0] || runtime.path;
      const scenario = basename(cli).split('.')[0];
      if (scenario === 'node-entry') {
        assert.match(basename(runtime.path), /^node(?:\\.exe)?$/i);
        assert.deepEqual(runtime.args, [cli]);
      } else assert.deepEqual(runtime.args, []);
      this.log = message => appendFileSync(cli + '.log', message + '\\n');
      this.log(process.cwd());
      this.rpc = { account: { getQuota: async request => {
        assert.deepEqual(request, {});
        this.log('getQuota');
        if (scenario === 'error') throw new Error('Bearer fake-private-error https://private.example');
        if (scenario === 'timeout') await new Promise(() => { setInterval(() => {}, 1000); });
        if (scenario === 'empty') return { quotaSnapshots: { 'private-account': { remainingPercentage: 10 } } };
        if (scenario === 'usage-only') return { quotaSnapshots: { chat: { usedRequests: 8 } } };
        if (scenario === 'unlimited') return { quotaSnapshots: { chat: { entitlementRequests: -1, remainingPercentage: 0 } } };
        return { quotaSnapshots: {
          premium_interactions: {
            entitlementRequests: 300, usedRequests: 300, remainingPercentage: 0,
            resetDate: '2027-01-01T00:00:00Z', overage: 0, usageAllowedWithExhaustedQuota: false,
            raw: { email: 'private@example.org' }
          },
          chat: { entitlementRequests: -1, usedRequests: 1, remainingPercentage: 100 },
          completions: { entitlementRequests: 2000, usedRequests: 25, remainingPercentage: null, resetDate: 'private-reset' },
          'private-account': { entitlementRequests: 2000, remainingPercentage: 12 }
        } };
      } } };
    }
    async start() { this.log('start'); }
    async forceStop() { this.log('forceStop'); }
  }
`;

async function fixture(t, withSdks = true) {
  const directory = await mkdtemp(join(tmpdir(), 'starport-test-sdk-usage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sdkFile = join(directory, 'sdk-usage.mjs');
  const project = join(directory, 'project');
  await mkdir(project);
  await writeFile(join(project, '.mcp.json'), '{"fixture":"must never be loaded"}');
  await Promise.all([
    copyFile(new URL('../src/sdk-usage.mjs', import.meta.url), sdkFile),
    copyFile(new URL('../src/process.mjs', import.meta.url), join(directory, 'process.mjs'))
  ]);
  if (withSdks) {
    await Promise.all(Object.entries({
      '@qoder-ai/qoder-agent-sdk': qoderSdk,
      '@qodercn-ai/qodercn-agent-sdk': qoderSdk,
      '@microsoft/copilot-sdk': copilotSdk
    }).map(async ([name, source]) => {
      const dir = join(directory, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'package.json'), '{"exports":"./index.mjs"}');
      await writeFile(join(dir, 'index.mjs'), source);
    }));
  }
  const { readSdkUsage } = await import(pathToFileURL(sdkFile).href);
  return {
    async cli(name) {
      const file = join(directory, name);
      await writeFile(file, '');
      return file;
    },
    read: (id, runtime, options) => readSdkUsage(id, runtime, project, directory, options)
  };
}

async function assertCleaned(cli, steps) {
  const [cwd, ...events] = (await readFile(cli + '.log', 'utf8')).trim().split('\n');
  assert.deepEqual(events, steps);
  assert.match(cwd, /starport-sdk-usage-/);
  await assert.rejects(access(cwd), { code: 'ENOENT' });
}

test('SDK source entries use official documentation and unique provider IDs', () => {
  assert.deepEqual(Object.keys(SDK_USAGE_SOURCES), ['qoder', 'qodercn', 'copilot']);
  for (const [id, host] of Object.entries({
    qoder: 'docs.qoder.com', qodercn: 'docs.qoder.cn', copilot: 'docs.github.com'
  })) {
    assert.equal(new URL(SDK_USAGE_SOURCES[id].url).hostname, host);
    assert.ok(SDK_USAGE_SOURCES[id].label);
  }
});

test('both Qoder editions read account quota using isolated daemons and clean up', async t => {
  const f = await fixture(t);
  await Promise.all(['qoder', 'qodercn'].map(async id => {
    const cli = await f.cli(id + '.exe');
    const result = await f.read(id, { command: cli, prefixArgs: [] }, {
      cwd: 'untrusted project', command: 'untrusted CLI', url: 'https://private.example'
    });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.windows.map(row => row.remainingPercent), [72.5, 75, 0, 75]);
    assert.equal(result.native.userQuota.remaining, 150);
    assert.equal(result.native.userQuota.unit, 'Credits');
    assert.equal(result.native.addOnQuota.remaining, 0);
    assert.equal(result.native.orgResourcePackage.available, false);
    assert.equal(result.native.isQuotaExceeded, false);
    assert.doesNotMatch(JSON.stringify(result), /private|session|900/);
    await assertCleaned(cli, ['getUsageInfo', 'stop']);
  }));
});

test('Qoder distinguishes missing account quota from reported zero utilization', async t => {
  const f = await fixture(t);
  for (const scenario of ['null', 'session', 'aggregate']) {
    const cli = await f.cli(scenario + '.exe');
    const result = await f.read('qoder', { command: cli });
    if (scenario === 'aggregate') {
      assert.deepEqual(result.windows.map(row => row.remainingPercent), [100]);
      assert.equal(result.native.userQuota, undefined);
    } else {
      assert.equal(result.status, 'unavailable');
      assert.match(result.reason, /厂商暂未提供账号额度/);
      assert.equal(result.native, undefined);
    }
    await assertCleaned(cli, ['getUsageInfo', 'stop']);
  }
});

test('Copilot uses the configured CLI or its Node entry and preserves missing values', async t => {
  const f = await fixture(t);
  for (const name of ['copilot.exe', 'node-entry.mjs']) {
    const cli = await f.cli(name);
    const runtime = name.endsWith('.mjs') ? { command: process.execPath, prefixArgs: [cli] } : { command: cli };
    const result = await f.read('copilot', runtime);
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.windows, [
      { label: '高级请求额度', usedPercent: 100, remainingPercent: 0, resetAt: '2027-01-01T00:00:00.000Z' },
      { label: '代码补全额度', usedPercent: null, remainingPercent: null, resetAt: null }
    ]);
    const { premium_interactions, chat } = result.native.quotaSnapshots;
    assert.equal(chat.unlimited, true);
    assert.equal(chat.remainingPercentage, null);
    assert.equal(premium_interactions.overage, 0);
    assert.equal(premium_interactions.usageAllowedWithExhaustedQuota, false);
    assert.doesNotMatch(JSON.stringify(result), /private/);
    await assertCleaned(cli, ['start', 'getQuota', 'forceStop']);
  }
});

test('Copilot keeps unlimited entitlement and rejects unknown or consumption-only snapshots', async t => {
  const f = await fixture(t);
  for (const scenario of ['empty', 'usage-only', 'unlimited']) {
    const cli = await f.cli(scenario + '.exe');
    const result = await f.read('copilot', { command: cli });
    if (scenario === 'unlimited') {
      assert.equal(result.status, 'ok');
      assert.equal(result.native.quotaSnapshots.chat.unlimited, true);
      assert.deepEqual(result.windows, []);
      assert.deepEqual(result.notes, ['账号含无限额项目，详见厂商报告']);
    } else assert.equal(result.status, 'unavailable');
    await assertCleaned(cli, ['start', 'getQuota', 'forceStop']);
  }
});

test('SDK failures expose fixed messages and still release the runtime', async t => {
  const f = await fixture(t);
  const copilot = await f.cli('error.exe');
  const qoder = await f.cli('auth.exe');
  assert.deepEqual(await f.read('copilot', { command: copilot }), {
    status: 'error', reason: '额度查询失败，请检查原工具的登录、版本和网络'
  });
  assert.deepEqual(await f.read('qodercn', { command: qoder }), {
    status: 'login_required', reason: '请先在原工具中登录后重试'
  });
  await assertCleaned(copilot, ['start', 'getQuota', 'forceStop']);
  await assertCleaned(qoder, ['getUsageInfo', 'stop']);
});

test('missing SDKs and unsupported launch shapes fail closed', async t => {
  const f = await fixture(t, false);
  const cli = await f.cli('copilot.exe');
  assert.match((await f.read('copilot', { command: cli })).reason, /额度查询组件不可用/);
  assert.match((await f.read('qoder', null, { command: cli })).reason, /未找到原工具/);
  assert.match((await f.read('qodercn', { command: 'qodercn' })).reason, /可执行文件/);
  assert.match((await f.read('copilot', { command: cli, prefixArgs: ['--eval', 'x'] })).reason, /可执行文件/);
  assert.match((await f.read('copilot', { command: process.execPath, prefixArgs: ['relative.js'] })).reason, /可执行文件/);
  assert.match((await f.read('constructor', { command: cli })).reason, /该工具未提供/);
});

test('a hung SDK is terminated and its working directory removed', { timeout: 35000 }, async t => {
  const f = await fixture(t);
  const cli = await f.cli('timeout.exe');
  assert.deepEqual(await f.read('copilot', { command: cli }), {
    status: 'error', reason: '额度查询超时，请稍后重试'
  });
  await assertCleaned(cli, ['start', 'getQuota']);
});
