import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redact } from '../process.mjs';

async function sessionDirectory(home, sessionId) {
  if (!/^session_[a-f0-9-]{36}$/i.test(sessionId)) return null;
  const sessions = join(home, 'sessions');
  const workspaces = await readdir(sessions, { withFileTypes: true }).catch(() => []);
  for (const workspace of workspaces) {
    if (!workspace.isDirectory() || !workspace.name.startsWith('wd_')) continue;
    const directory = join(sessions, workspace.name, sessionId);
    if ((await stat(directory).catch(() => null))?.isDirectory()) return directory;
  }
  return null;
}

async function recentLines(path) {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return [];
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(size, 32768));
    const start = size - buffer.length;
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    return buffer.toString('utf8', 0, bytesRead).split(/\r?\n/).slice(start ? 1 : 0);
  } finally {
    await file.close();
  }
}

function safeDetails(message) {
  return redact((typeof message === 'string' ? message : '')
    .replace(/<org-[\w-]+>/gi, '[已隐藏账户标识]')).trim().slice(0, 2000);
}

function failedTurn(lines, started) {
  for (const line of lines.reverse()) {
    if (!line.startsWith('{"type":"turn.ended"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!(entry.time >= started) || entry.reason !== 'failed') return null;
    const message = safeDetails(entry.error?.message) || safeDetails(entry.error?.code) || '本轮执行失败。';
    return new Error('Kimi Code 请求失败：' + message);
  }
  return null;
}

// Kimi 0.34 can return end_turn even when its native turn ended in failure.
// Sub-agent quota failures also remain in the native log while the ACP prompt is still open.
export function observeKimiTurn({ sessionId, env, emit }) {
  const started = Date.now();
  const home = env.KIMI_CODE_HOME || join(homedir(), '.kimi-code');
  let directory = sessionDirectory(home, sessionId);
  const failure = Promise.withResolvers();
  let closed = false, notified = false, pending = null;
  async function inspect() {
    let dir = await directory;
    if (!dir && !closed) {
      // The CLI can publish its session ID before the native log directory is ready.
      directory = sessionDirectory(home, sessionId);
      dir = await directory;
    }
    if (!dir || closed) return null;
    const [wire, log] = await Promise.all([
      recentLines(join(dir, 'agents', 'main', 'wire.jsonl')),
      notified ? [] : recentLines(join(dir, 'logs', 'kimi-code.log'))
    ]);
    const error = failedTurn(wire, started);
    if (error || closed) return error;
    const quota = log.find(line => Date.parse(line.slice(0, 24)) >= started &&
      line.includes('errorName=APIProviderQuotaExhaustedError'));
    if (quota && !notified) {
      notified = true;
      const message = safeDetails(/errorMessage="([^"]+)/.exec(quota)?.[1]) || '429：额度已耗尽。';
      emit({ type: 'notice', text: 'Kimi Code：' + message });
    }
    return null;
  }
  function check() {
    if (!pending) pending = inspect().catch(() => null).finally(() => { pending = null; });
    return pending;
  }
  const timer = setInterval(async () => {
    const error = await check();
    if (error && !closed) failure.reject(error);
  }, 2000);
  timer.unref();
  return {
    async result(request) {
      const result = await Promise.race([request, failure.promise]);
      if (result?.stopReason !== 'cancelled') {
        // ACP stdout can arrive a few milliseconds before the final record is flushed.
        await delay(100);
        const error = await check();
        if (error) throw error;
      }
      return result;
    },
    close() { closed = true; clearInterval(timer); }
  };
}
