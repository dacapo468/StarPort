import { fork } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnvironment, stopProcess } from './process.mjs';

export const SDK_USAGE_SOURCES = {
  qoder: { label: 'Qoder · getUsageInfo', url: 'https://docs.qoder.com/cli/sdk/cost-usage' },
  qodercn: { label: 'Qoder CN · getUsageInfo', url: 'https://docs.qoder.cn/cli/sdk/cost-usage' },
  copilot: { label: 'GitHub Copilot · account.getQuota', url: 'https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing' }
};

const loadSdk = {
  qoder: () => import('@qoder-ai/qoder-agent-sdk'),
  qodercn: () => import('@qodercn-ai/qodercn-agent-sdk'),
  copilot: () => import('@microsoft/copilot-sdk')
};
const workerFile = fileURLToPath(import.meta.url);
const workerFlag = '--sdk-usage-worker';
const timeoutMs = 25000;
const timedOut = Symbol('quota timeout');
const noQuota = () => ({
  status: 'unavailable', reason: '厂商暂未提供账号额度，请检查原工具的登录、版本和网络'
});
const failed = () => ({ status: 'error', reason: '额度查询失败，请检查原工具的登录、版本和网络' });

const quantity = value => Number.isFinite(value) && value >= 0 ? value : null;
const percent = value => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
const flag = value => typeof value === 'boolean' ? value : null;
const complement = value => Number((100 - value).toFixed(8));

function quotaWindow(label, remainingPercent, resetAt = null) {
  const usedPercent = remainingPercent === null ? null : complement(remainingPercent);
  return { label, usedPercent, remainingPercent, resetAt };
}

function resetDate(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

const qoderBuckets = {
  userQuota: '套餐额度',
  addOnQuota: '加购额度',
  orgResourcePackage: '组织共享额度'
};

function qoderUsage(report) {
  const windows = [], native = {};
  const totalUsagePercentage = percent(report?.totalUsagePercentage);
  if (totalUsagePercentage !== null) {
    native.totalUsagePercentage = totalUsagePercentage;
    windows.push(quotaWindow('总体额度', complement(totalUsagePercentage)));
  }
  for (const [key, label] of Object.entries(qoderBuckets)) {
    const row = report?.[key];
    const organization = key === 'orgResourcePackage';
    const total = quantity(organization ? row?.cap : row?.total);
    const used = quantity(row?.used);
    const remaining = quantity(row?.remaining);
    const percentage = percent(row?.percentage);
    if (total === null && remaining === null && percentage === null) continue;
    const remainingPercent = percentage !== null ? complement(percentage) :
      total > 0 && remaining !== null ? percent(remaining / total * 100) : null;
    windows.push(quotaWindow(label, remainingPercent));
    native[key] = {
      [organization ? 'cap' : 'total']: total, used, remaining, percentage,
      unit: typeof row.unit === 'string' && /^credits?$/i.test(row.unit) ? 'Credits' : null,
      ...(organization ? { available: flag(row.available) } : {})
    };
  }
  if (!windows.length) return noQuota();
  native.isQuotaExceeded = flag(report?.isQuotaExceeded);
  return { status: 'ok', windows, native };
}

const copilotBuckets = {
  premium_interactions: '高级请求额度',
  chat: '聊天额度',
  completions: '代码补全额度'
};

function copilotUsage(report) {
  const windows = [], quotaSnapshots = {};
  for (const [key, label] of Object.entries(copilotBuckets)) {
    const row = report?.quotaSnapshots?.[key];
    if (!row) continue;
    const unlimited = row.isUnlimitedEntitlement === true || row.entitlementRequests === -1;
    const entitlementRequests = unlimited ? -1 : quantity(row.entitlementRequests);
    const usedRequests = quantity(row.usedRequests);
    const remainingPercentage = unlimited ? null : percent(row.remainingPercentage);
    if (entitlementRequests === null && remainingPercentage === null) continue;
    const resetsAt = resetDate(row.resetDate);
    quotaSnapshots[key] = {
      unlimited, entitlementRequests, usedRequests, remainingPercentage, resetsAt,
      overage: quantity(row.overage),
      usageAllowedWithExhaustedQuota: flag(row.usageAllowedWithExhaustedQuota),
      overageAllowedWithExhaustedQuota: flag(row.overageAllowedWithExhaustedQuota)
    };
    // An unlimited entitlement has no denominator or meaningful percentage.
    if (!unlimited) windows.push(quotaWindow(label, remainingPercentage, resetsAt));
  }
  const snapshots = Object.values(quotaSnapshots);
  if (!snapshots.length) return noQuota();
  const notes = snapshots.some(row => row.unlimited) ? ['账号含无限额项目，详见厂商报告'] : [];
  return { status: 'ok', windows, native: { quotaSnapshots }, notes };
}

async function configuredLaunch(runtime) {
  const { command, prefixArgs = [] } = runtime;
  if (typeof command !== 'string' || !isAbsolute(command) || /\.(?:cmd|bat|ps1)$/i.test(command) ||
      !Array.isArray(prefixArgs)) return null;
  const file = resolve(command);
  const isNode = /^node(?:\.exe)?$/i.test(basename(file));
  if (prefixArgs.length !== (isNode ? 1 : 0)) return null;
  const entry = prefixArgs[0];
  if (isNode && (typeof entry !== 'string' || !isAbsolute(entry) ||
      !/\.[cm]?js$/i.test(entry))) return null;
  const cli = isNode ? resolve(entry) : file;
  const interpreter = isNode ? file : /\.[cm]?js$/i.test(file) ? process.execPath : null;
  for (const path of new Set([file, cli])) {
    if (!(await stat(path).catch(() => null))?.isFile()) return null;
  }
  return { cli, interpreter };
}

async function readQoder(sdk, { cli, interpreter }) {
  // Both pinned SDKs expose getUsageInfo on the daemon, so no Query or Agent
  // session is needed. The helper process owns this SDK's daemon.
  const daemon = await sdk.startDaemon({
    pathToQoderCLIExecutable: cli,
    ...(interpreter ? { executable: interpreter } : {}),
    launchMode: 'process',
    auth: sdk.qodercliAuth(),
    initializeTimeoutMs: 12000,
    // The pinned SDK's explicit debug setting routes its diagnostics to the
    // supplied stderr handler instead of creating a default diagnostics file.
    debug: true,
    stderr: () => {}
  });
  try {
    return qoderUsage(await daemon.getUsageInfo());
  } finally {
    await daemon.stop();
  }
}

async function readCopilot(sdk, { cli, interpreter }) {
  const client = new sdk.CopilotClient({
    mode: 'coding-agent',
    runtime: sdk.RuntimeConnection.forSpawnedStdio({
      path: interpreter || cli,
      args: interpreter ? [cli] : [],
      workingDirectory: process.cwd()
    }),
    github: { useLoggedInUser: true }
  });
  try {
    await client.start();
    return copilotUsage(await client.rpc.account.getQuota({}));
  } finally {
    await client.forceStop();
  }
}

async function readInWorker(id, launch) {
  let sdk;
  try {
    sdk = await loadSdk[id]();
  } catch {
    return { status: 'unavailable', reason: '额度查询组件不可用，请检查星港安装' };
  }
  try {
    return await (id === 'copilot' ? readCopilot : readQoder)(sdk, launch);
  } catch (error) {
    if (id !== 'copilot' && (error?.exitCode === 41 || error?.code === 'AUTH_FAILED')) {
      return { status: 'login_required', reason: '请先在原工具中登录后重试' };
    }
    return failed();
  }
}

async function runWorker(id, launch, workingDirectory) {
  const env = childEnvironment();
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'NODE_OPTIONS') delete env[key];
  const child = fork(workerFile, [workerFlag], {
    cwd: workingDirectory, env, execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true, detached: process.platform !== 'win32'
  });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      let result;
      timer = setTimeout(() => reject(timedOut), timeoutMs);
      child.once('message', message => { result = message; });
      child.once('exit', code => resolve(code === 0 && result ? result : failed()));
      child.once('error', reject);
      child.send({ id, launch }, error => { if (error) reject(error); });
    });
  } finally {
    clearTimeout(timer);
    await stopProcess(child);
  }
}

export async function readSdkUsage(id, runtime, cwd, root, options = {}) {
  if (!Object.hasOwn(loadSdk, id)) return { status: 'unavailable', reason: '该工具未提供额度查询' };
  if (!runtime) return { status: 'unavailable', reason: '未找到原工具，请先在连接与数据中配置' };
  let workingDirectory;
  try {
    const launch = await configuredLaunch(runtime);
    if (!launch) return { status: 'unavailable', reason: '额度查询需要原工具的可执行文件或 Node.js 入口' };
    // Do not give either SDK the project's cwd, config, launch arguments or URLs.
    workingDirectory = await mkdtemp(join(tmpdir(), 'starport-sdk-usage-'));
    return await runWorker(id, launch, workingDirectory);
  } catch (error) {
    return error === timedOut ? { status: 'error', reason: '额度查询超时，请稍后重试' } : failed();
  } finally {
    if (workingDirectory) await rm(workingDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.send && process.argv[1] === workerFile && process.argv[2] === workerFlag) {
  process.once('message', async ({ id, launch }) => {
    const result = await readInWorker(id, launch);
    process.send(result, () => { if (process.connected) process.disconnect(); });
  });
}
