import { createHash } from 'node:crypto';
import { delimiter, isAbsolute, join } from 'node:path';
import { executableFile } from './cli-identity.mjs';
import { exec } from './process.mjs';

export const PLAN_USAGE_SOURCES = {
  mcode: {
    label: 'MiniMax · mmx quota show',
    url: 'https://github.com/MiniMax-AI/cli/blob/main/src/commands/quota/show.ts'
  },
  zcode: {
    label: 'ZCode · GLM Coding Plan',
    url: 'https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs'
  }
};

const timeoutMs = 20000;
const maxReportBytes = 512000;
const formatError = '厂商返回了无法识别的用量格式';
const percent = value => Number.isFinite(value) && value >= 0 && value <= 100;
const complement = value => Number((100 - value).toFixed(8));
const result = (status, reason) => ({ status, reason });

function resetDate(epochMs) {
  return Number.isSafeInteger(epochMs) && epochMs > 0 && epochMs <= 8.64e15
    ? new Date(epochMs).toISOString() : null;
}

function mmxRuntime() {
  const names = process.platform === 'win32' ? ['mmx.exe', 'mmx.cmd'] : ['mmx'];
  for (const raw of (process.env.PATH || '').split(delimiter)) {
    const dir = raw.replace(/^"|"$/g, '');
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      const command = join(dir, name);
      if (!executableFile(command)) continue;
      if (name !== 'mmx.cmd') return [command];
      // Launch the official npm entry directly on Windows.
      const entry = join(dir, 'node_modules', 'mmx-cli', 'dist', 'mmx.mjs');
      return executableFile(entry) ? [process.execPath, entry] : null;
    }
  }
  return null;
}

function mmxQuota(report) {
  if (report?.error || (report?.base_resp && report.base_resp.status_code !== 0)) {
    return result('error', 'MiniMax 额度查询失败，请检查 mmx 登录和网络');
  }
  // The account-balance response is for a different MiniMax billing product.
  if (!Array.isArray(report?.model_remains)) {
    return result('unavailable', 'mmx 未返回编程套餐额度，请检查登录的套餐');
  }
  const pools = report.model_remains.filter(row => row?.model_name === 'general');
  const rows = pools.length ? pools : report.model_remains.filter(row =>
    typeof row?.model_name === 'string' && /^MiniMax-M(?:\*|\d(?:\.\d+)?(?:-Flash|-Highspeed)?)$/.test(row.model_name));
  const windows = [];
  for (const row of rows) {
    const addWindow = (remaining, status, start, end, label, slot) => {
      // Status 3 has no metered percentage. Some older CLI versions also
      // emitted an ambiguous usage_count, which cannot establish the balance.
      if (status === 3 || !percent(remaining)) return;
      const resetAt = resetDate(end);
      const durationMinutes = resetAt && resetDate(start) && end > start ? Math.round((end - start) / 60000) : null;
      const name = pools.length ? label : `${row.model_name} · ${label}`;
      windows.push({ label: name, usedPercent: complement(remaining), remainingPercent: remaining, resetAt, durationMinutes, slot });
    };
    addWindow(row.current_interval_remaining_percent, row.current_interval_status,
      row.start_time, row.end_time, '当前周期限额', 'primary');
    const weeklyLabel = Number.isFinite(row.weekly_boost_permille) && row.weekly_boost_permille !== 1000
      ? '每周基础限额' : '每周限额';
    addWindow(row.current_weekly_remaining_percent, row.current_weekly_status,
      row.weekly_start_time, row.weekly_end_time, weeklyLabel, 'secondary');
  }
  return windows.length ? { status: 'ok', windows }
    : result('unavailable', 'mmx 未返回可确认的剩余额度，请检查套餐或更新 mmx');
}

async function miniMaxUsage(root) {
  const launch = mmxRuntime();
  if (!launch) return result('unavailable', '未找到官方 mmx，请先安装并登录');
  const [command, ...prefix] = launch;
  // Let mmx use its own saved login. Only pass the OS environment it needs.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|home|userprofile|systemroot|windir|appdata|localappdata|temp|tmp|https?_proxy|all_proxy|no_proxy)$/i.test(key)));
  try {
    const report = exec(command, [...prefix, 'quota', 'show', '--output', 'json', '--non-interactive'], {
      cwd: root || undefined, env, windowsHide: true, timeout: timeoutMs, maxBuffer: maxReportBytes, killSignal: 'SIGKILL'
    });
    report.child.stdin.on('error', () => {});
    report.child.stdin.end();
    const { stdout } = await report;
    try { return mmxQuota(JSON.parse(stdout)); }
    catch { return result('error', formatError); }
  } catch (error) {
    if (error.code === 3) return result('login_required', '请先在官方 mmx 中登录 MiniMax');
    if (error.killed || error.code === 5) return result('error', '额度查询超时，请稍后重试');
    return result('error', 'MiniMax 额度查询失败，请检查 mmx 登录和网络');
  }
}

const glmRegions = [
  ['STARPORT_GLM_CODING_PLAN_CN_API_KEY', 'https://open.bigmodel.cn'],
  ['STARPORT_GLM_CODING_PLAN_GLOBAL_API_KEY', 'https://api.z.ai']
];

export function planUsageIdentity(id) {
  const config = id === 'mcode' ? [process.env.PATH || ''] : glmRegions.map(([variable]) => process.env[variable]?.trim() || '');
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

function glmQuota(report) {
  if (report?.code === 401 || report?.code === 403) {
    return result('login_required', '请检查对应地区的个人 GLM Coding Plan 密钥');
  }
  if (report?.code !== 200 || report.success === false || !Array.isArray(report.data?.limits)) {
    return result('error', formatError);
  }
  const windows = [];
  for (const row of report.data.limits) {
    if (!percent(row?.percentage)) continue;
    let label;
    if (row.type === 'TIME_LIMIT') label = 'MCP 限额';
    else if (row.type === 'TOKENS_LIMIT' || row.type === 'CREDIT_LIMIT') {
      if (row.unit === 3 && row.number === 5) label = '5 小时限额';
      else if ((row.unit === 6 && row.number === 1) || (row.unit === 1 && row.number === 7)) label = '每周限额';
      else label = '模型配额';
    }
    if (label) windows.push({ label, usedPercent: row.percentage, remainingPercent: complement(row.percentage),
      resetAt: resetDate(row.nextResetTime) });
  }
  return windows.length ? { status: 'ok', windows }
    : result('unavailable', '智谱暂未返回个人编程套餐额度');
}

async function glmUsage() {
  const configured = glmRegions.filter(([variable]) => process.env[variable]?.trim());
  if (configured.length !== 1) {
    return result('unavailable', '请仅为一个地区设置个人 GLM Coding Plan 查询环境变量');
  }
  const [[variable, origin]] = configured;
  try {
    // Use only the quota GET from the provider's published usage script.
    const response = await fetch(`${origin}/api/monitor/usage/quota/limit`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: process.env[variable].trim(), 'Accept-Language': 'en-US,en', 'Content-Type': 'application/json' }
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        return result('login_required', '请检查对应地区的个人 GLM Coding Plan 密钥');
      }
      return result('error', '智谱额度查询失败，请检查套餐和网络');
    }
    if (!response.body) return result('error', formatError);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0, body = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxReportBytes) {
          await reader.cancel();
          return result('error', formatError);
        }
        body += decoder.decode(value, { stream: true });
      }
    } finally { reader.releaseLock(); }
    try { return glmQuota(JSON.parse(body + decoder.decode())); }
    catch { return result('error', formatError); }
  } catch (error) {
    if (error.name === 'TimeoutError') return result('error', '额度查询超时，请稍后重试');
    return result('error', '智谱额度查询失败，请检查套餐和网络');
  }
}

export async function readPlanUsage(id, runtime, cwd, root, options = {}) {
  if (id === 'mcode') return miniMaxUsage(root);
  if (id === 'zcode') return glmUsage();
  if (id === 'grok') return result('unavailable', '请在 Grok Build 中输入 /usage 查看套餐额度');
  throw new Error('未知工具');
}
