import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function readSettings(file) {
  let stat;
  try { stat = lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile()) throw new Error('Antigravity settings.json 必须是普通文件。');
  return { content: readFileSync(file, 'utf8'), mode: stat.mode & 0o777 };
}

export function antigravitySettings(file) {
  return parseSettings(readSettings(file));
}

function parseSettings(snapshot) {
  if (!snapshot) return {};
  const settings = JSON.parse(snapshot.content.replace(/^\uFEFF/, ''));
  if (!settings || typeof settings !== 'object' || Array.isArray(settings))
    throw new Error('Antigravity settings.json 格式无效。');
  return settings;
}

function replaceSettings(file, content, mode) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode });
    renameSync(temporary, file);
  } finally {
    try { unlinkSync(temporary); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function writeAntigravitySandbox(file, enabled) {
  const original = readSettings(file);
  const settings = parseSettings(original);
  if (settings.enableTerminalSandbox === enabled) return;
  const updated = JSON.stringify({ ...settings, enableTerminalSandbox: enabled }, null, 2) + '\n';
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (original) {
    const backup = file + '.starport-' + new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.bak';
    writeFileSync(backup, original.content, { flag: 'wx', mode: 0o600 });
  }
  if (readSettings(file)?.content !== original?.content)
    throw new Error('Antigravity 设置刚有更改，请刷新后重试。');
  replaceSettings(file, updated, original?.mode ?? 0o600);
  return () => {
    if (readSettings(file)?.content !== updated)
      throw new Error('Antigravity 设置已在其他窗口更改，请从备份核对。');
    if (original) replaceSettings(file, original.content, original.mode);
    else unlinkSync(file);
  };
}

// Retry only an explicitly identified temporary eligibility bootstrap failure.
// Check each log line independently. Transport failures must come from a
// Google API or Googleusercontent URL outside the model generation endpoints.
// Any native stdout, even a partial/unknown event, makes replay unsafe; the one
// exception is agy's own zero-turn result reporting the failed check (cli.mjs).
export function temporaryAntigravityStartup(message) {
  const text = String(message || '');
  const accountError = /\b(?:401|403|429)\b|not eligible|not (?:currently )?available in|permission.denied|invalid.grant|account (?:suspended|disabled)/i;
  if (accountError.test(text)) return false;

  const httpRequest = /\b(?:Get|Head|Post|Put|Delete|Patch)[ \t]+("?)https:\/\/([^"\s]+)\1:[ \t]+(.+)$/i;
  const googleAddress = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*(?:googleapis|googleusercontent)\.com(?::\d+)?(\/[^?#\\]*)?(?:[?#][^\\]*)?$/i;
  const generationPath = /(?:^|[:/])(?:stream)?generateContent\b/i;
  const transientDetail = /\b(?:EOF|connection reset|forcibly closed|broken pipe|i\/o timeout|TLS handshake timeout|stream idle timeout|Client\.Timeout|context deadline exceeded|use of closed network connection|timed out|request timeout|connect(?:ion)? timeout)\b/i;

  return text.split(/[\r\n\u2028\u2029]/).some(line => {
    const eligibility = /Eligibility check failed:(.*)/i.exec(line);
    if (!eligibility) return false;
    const [, reason] = eligibility;
    const serverError = /failed to fetch user info|failed to get profile picture|failed to make code assist backend request/i.test(reason)
      && /\b(?:500|502|503|504)\b/.test(reason);
    if (serverError) return true;

    const request = httpRequest.exec(reason);
    if (!request) return false;
    const [, , address, detail] = request;
    const googleUrl = googleAddress.exec(address);
    if (!googleUrl || !transientDetail.test(detail)) return false;
    try {
      return !generationPath.test(decodeURIComponent(googleUrl[1] || ''));
    } catch {
      return false;
    }
  });
}

export async function withAntigravityStartupRetry(attempt, { signal, emit, wait = delay } = {}) {
  const delays = [1000, 3000];
  for (let index = 0; ; index++) {
    if (signal?.aborted) throw Object.assign(new Error('已停止'), { canceled: true, ...index ? { antigravityStartupFailure: true } : {} });
    try {
      const result = await attempt();
      if (index) emit?.({ type: 'notice', text: 'Antigravity 已恢复连接。' });
      return result;
    }
    catch (error) {
      if (error.canceled || !error.antigravityStartupFailure || signal?.aborted) throw error;
      emit?.({ type: 'diagnostic', kind: 'antigravity-startup-temporary', attempt: index + 1, message: error.message });
      if (index >= delays.length) {
        error.message = 'Antigravity 账号信息服务暂时不可用；启动阶段已自动重试 2 次，仍未恢复，请稍后重发。\n' + error.message;
        throw error;
      }
      emit?.({ type: 'notice', text: index === 0
        ? 'Antigravity 账号信息服务暂时不可用，正在自动重试（1/2）。'
        : 'Antigravity 账号信息服务暂时不可用，正在自动重试（2/2）。' });
      try { await wait(delays[index], undefined, { signal }); }
      catch (stop) {
        if (!signal?.aborted) throw stop;
        throw Object.assign(new Error('已停止'), { canceled: true, antigravityStartupFailure: true });
      }
    }
  }
}
