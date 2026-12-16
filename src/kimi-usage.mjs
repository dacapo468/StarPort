import { get } from 'node:http';

export const KIMI_USAGE_SOURCES = {
  kimi: {
    label: 'Kimi Code · /api/v1/oauth/usage',
    url: 'https://raw.githubusercontent.com/MoonshotAI/kimi-code/1ccbe4127d52324c806913d8dc090a867784c90e/docs/en/reference/server-api-service.md'
  }
};

const token = process.env.STARPORT_KIMI_USAGE_TOKEN;
// Import at server startup so tools launched later cannot inherit this bearer.
delete process.env.STARPORT_KIMI_USAGE_TOKEN;
const port = process.env.STARPORT_KIMI_USAGE_PORT ?? '58627';

const quotaLabels = {
  limit5h: '5 小时限额',
  limit7d: '每周限额',
  monthTotal: '月度总额度',
  monthCode: '月度编程额度'
};

const notConfigured = () => ({
  status: 'unavailable', reason: '请配置本机 Kimi Code 额度查询，或在 CLI 输入 /usage'
});
const unavailable = () => ({
  status: 'unavailable', reason: 'Kimi Code 未返回可用额度，请在 CLI 输入 /usage 或查看官方控制台'
});
const failed = () => ({
  status: 'error', reason: 'Kimi Code 额度查询失败，请在 CLI 输入 /usage 或查看官方控制台'
});
const invalidToken = () => ({
  status: 'error', reason: 'Kimi Code 本机服务未接受令牌，请检查星港配置'
});

function resetTime(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function usageResult(envelope) {
  if (envelope?.code === 40101) return invalidToken();
  if (envelope?.code !== 0) return failed();
  const { data } = envelope;
  if (data?.kind === 'error') {
    if (data.status === 401) {
      return { status: 'login_required', reason: '请先在 Kimi Code 中登录后重试' };
    }
    return failed();
  }
  if (data?.kind !== 'ok') return unavailable();

  const { usages, extraUsage } = data.quota ?? {};
  const windows = [];
  for (const [key, label] of Object.entries(quotaLabels)) {
    const row = usages?.[key];
    const ratio = row?.usedRatio;
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) continue;
    windows.push({
      label,
      usedPercent: Number((ratio * 100).toFixed(8)),
      remainingPercent: Number(((1 - ratio) * 100).toFixed(8)),
      resetAt: resetTime(row.resetAt)
    });
  }

  const reports = [];
  const { balanceCents, currency } = extraUsage ?? {};
  if (Number.isSafeInteger(balanceCents) && ['CNY', 'USD'].includes(currency)) {
    reports.push({ label: '加油包余额', text: `${(balanceCents / 100).toFixed(2)} ${currency}` });
  }
  return windows.length || reports.length ? { status: 'ok', windows, reports } : unavailable();
}

export async function readKimiUsage(id, runtime, cwd, root, options = {}) {
  if (id !== 'kimi') return unavailable();
  if (!token || token.length > 4096 || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token) ||
      !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return notConfigured();

  try {
    // A direct loopback request with a private HTTP agent avoids proxies and redirects.
    const response = await new Promise((resolve, reject) => {
      get({
        hostname: '127.0.0.1', port, path: '/api/v1/oauth/usage', agent: false,
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000)
      }, resolve).once('error', reject);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      if ([401, 403].includes(response.statusCode)) return invalidToken();
      if ([404, 405].includes(response.statusCode)) return unavailable();
      return failed();
    }
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers['content-type'] ?? '')) {
      response.destroy();
      return unavailable();
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > 64 * 1024) return unavailable();
      chunks.push(chunk);
    }
    return usageResult(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    return failed();
  }
}
