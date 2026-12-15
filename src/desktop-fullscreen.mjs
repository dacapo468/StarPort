import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const script = fileURLToPath(new URL('./desktop-fullscreen.ps1', import.meta.url));
export const desktopFullscreenPath = '/api/desktop/fullscreen';

export function isDesktopFullscreenSource(req, { remote, base }) {
  const { headers, socket } = req;
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress);
  return !remote && loopback && headers.origin === base &&
    /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(base) &&
    (!headers['sec-fetch-site'] || headers['sec-fetch-site'] === 'same-origin') &&
    !headers.forwarded && !headers['x-forwarded-for'];
}

function launchFullscreenHelper() {
  return spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Server',
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
}

export function createWindowsFullscreenOperator({ launch = launchFullscreenHelper, idleMs = 30_000, timeoutMs = 7000 } = {}) {
  let helper;
  let nextId = 0;

  function stop(session, error) {
    if (helper !== session) return;
    helper = undefined;
    clearTimeout(session.idle);
    clearTimeout(session.call?.timer);
    process.off('exit', session.onExit);
    session.lines.close();
    session.child.stdin.destroy();
    session.child.stdout.destroy();
    session.child.kill();
    session.call?.reject(error);
  }

  function start() {
    const child = launch();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const session = helper = { child, lines, onExit: () => stop(session) };
    const disconnected = () => stop(session, Error('Fullscreen helper disconnected'));
    process.once('exit', session.onExit);
    child.unref();
    child.on('error', disconnected);
    child.on('exit', disconnected);
    child.stdin.on('error', disconnected);
    lines.on('error', disconnected);
    lines.on('close', disconnected);
    lines.on('line', line => {
      if (helper !== session) return;
      let packet;
      try { packet = JSON.parse(line); } catch {}
      const call = session.call;
      if (!call || packet?.id !== call.id || typeof packet.result?.ok !== 'boolean') {
        stop(session, Error('Invalid fullscreen helper response'));
        return;
      }
      clearTimeout(call.timer);
      session.call = undefined;
      child.stdin.unref?.();
      child.stdout.unref?.();
      session.idle = setTimeout(() => stop(session), idleMs);
      session.idle.unref();
      call.resolve(packet.result);
    });
    return session;
  }

  return async (action, marker, expectedWindow = 'none') => {
    const session = helper ?? start();
    if (session.call) throw Error('Fullscreen helper is already processing a request');
    clearTimeout(session.idle);
    session.child.stdin.ref?.();
    session.child.stdout.ref?.();
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(session, Error('Fullscreen helper timed out')), timeoutMs);
      session.call = { id, timer, resolve, reject };
      session.child.stdin.write(JSON.stringify({ id, action, marker, expectedWindow }) + '\n');
    });
  };
}

export function createDesktopFullscreen({ platform = process.platform, operate = createWindowsFullscreenOperator() } = {}) {
  const leases = new Map();
  const statusRequests = new Map();
  let pending = Promise.resolve();

  return async function fullscreen(data) {
    const { action, marker, lease } = data ?? {};
    if (!['enter', 'exit', 'status', 'toggle'].includes(action) ||
        typeof marker !== 'string' || !/^Starport-fs-[a-f0-9]{32}$/.test(marker)) {
      return { ok: false, reason: 'invalid_request' };
    }
    if (platform !== 'win32') return { ok: false, reason: 'unsupported' };
    const statusKey = action === 'status' ? marker + ':' + (typeof lease === 'string' ? lease : '') : null;
    if (statusKey && statusRequests.has(statusKey)) return statusRequests.get(statusKey);
    if (!statusKey) statusRequests.clear();
    const operation = pending.then(async () => {
      const ownedWindow = typeof lease === 'string' ? leases.get(lease) : undefined;
      if (action === 'exit' && !ownedWindow) {
        return { ok: true, changed: false };
      }
      const { windowId, ok, reason, fullscreen, changed } = await operate(action, marker,
        action === 'exit' ? ownedWindow : undefined);
      const entered = ok && changed && fullscreen === true && (action === 'enter' || action === 'toggle');
      if (windowId && (entered || fullscreen === false)) {
        for (const [key, id] of leases) if (id === windowId) leases.delete(key);
      }
      const result = { ok, fullscreen, changed };
      if (reason) result.reason = reason;
      if (windowId && entered) {
        const id = randomUUID();
        if (leases.size >= 64) leases.delete(leases.keys().next().value);
        leases.set(id, windowId);
        result.lease = id;
      } else if (windowId && ok && fullscreen === true && ownedWindow === windowId) {
        result.lease = lease;
      }
      return result;
    }).catch(() => ({ ok: false, reason: 'native_unavailable' }));
    pending = operation;
    if (statusKey) {
      statusRequests.set(statusKey, operation);
      void operation.then(() => {
        if (statusRequests.get(statusKey) === operation) statusRequests.delete(statusKey);
      });
    }
    return operation;
  };
}
