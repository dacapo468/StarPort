import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
export function browserPaths() {
  const { env, platform } = process;
  const windows = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const apps = platform === 'win32'
    ? windows.flatMap(dir => [join(dir, 'Microsoft/Edge/Application/msedge.exe'), join(dir, 'Google/Chrome/Application/chrome.exe')])
    : platform === 'darwin'
      ? ['/Applications', join(homedir(), 'Applications')].flatMap(dir =>
        ['Google Chrome', 'Microsoft Edge', 'Chromium'].map(name => join(dir, name + '.app', 'Contents/MacOS', name)))
      : (env.PATH || '').split(delimiter).filter(Boolean).flatMap(dir =>
        ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map(name => join(dir, name)));
  return [...new Set([env.STARPORT_EXPORT_BROWSER, ...apps].filter(file => file && existsSync(file)))];
}

export async function withBrowser(executable, signal, render, { args = [], prefix = 'starport-export-' } = {}) {
  const profile = await mkdtemp(join(tmpdir(), prefix));
  const browser = spawn(executable, ['--headless=new', '--mute-audio', '--remote-debugging-pipe', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--user-data-dir=' + profile, ...args, 'about:blank'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']
  });
  const pending = new Map(), listeners = new Map();
  let id = 0, buffer = '', failure;
  const decoder = new StringDecoder('utf8');
  const input = browser.stdio[3], output = browser.stdio[4];
  const abort = error => {
    failure ||= error;
    for (const { reject } of pending.values()) reject(failure);
    pending.clear();
  };
  const disconnected = () => abort(new Error('Browser disconnected'));
  const timedOut = () => abort(signal.reason);
  const startup = setTimeout(() => abort(new Error('Browser startup timed out')), 8000);
  const closed = new Promise(resolve => browser.once('close', resolve));
  browser.once('error', abort);
  browser.once('exit', disconnected);
  input.on('error', abort);
  output.on('error', abort);
  output.on('end', disconnected);
  signal.addEventListener('abort', timedOut, { once: true });
  if (signal.aborted) timedOut();
  output.on('data', chunk => {
    buffer += decoder.write(chunk);
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.method) {
        const listener = listeners.get(message.method);
        if (listener) Promise.resolve().then(() => listener(message.params)).catch(abort);
        continue;
      }
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });

  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    const current = ++id;
    pending.set(current, { resolve, reject });
    input.write(JSON.stringify({ id: current, method, params, sessionId }) + '\0');
  });
  try {
    const { targetInfos } = await call('Target.getTargets');
    const { sessionId } = await call('Target.attachToTarget', {
      targetId: targetInfos.find(target => target.type === 'page').targetId, flatten: true
    });
    clearTimeout(startup);
    return await render((method, params) => call(method, params, sessionId), (event, listener) => listeners.set(event, listener));
  } finally {
    clearTimeout(startup);
    if (!failure) await Promise.race([call('Browser.close').catch(() => {}), delay(1200)]);
    else if (browser.exitCode == null && browser.signalCode == null && !input.destroyed) {
      input.write(JSON.stringify({ id: ++id, method: 'Browser.close' }) + '\0');
      await Promise.race([closed, delay(600)]);
    }
    if (browser.exitCode == null && browser.signalCode == null) browser.kill();
    await Promise.race([closed, delay(2000)]);
    signal.removeEventListener('abort', timedOut);
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
  }
}
