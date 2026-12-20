import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { findWindowsApp } from '../scripts/build-windows-app.mjs';
import { collaborationUrl } from './collaboration/server.mjs';

// StarPort's windows run in their own Edge profile under the data folder. An extension debugging the
// everyday Edge profile (ChatGPT's, for one) makes Edge show its "started debugging this browser" bar on
// every window of that profile and lets the extension attach to those pages; a separate profile is a
// separate browser process that neither reaches. Remote pages log in through their launch code.
export function windowProfile(dataDir) { return join(dataDir, 'edge-window'); }
const profileArgs = profile => profile ? ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-sync'] : [];

export function windowsAppCommand(url, { environment = process.env, fileExists = existsSync, profile = null, fullscreen = false } = {}) {
  const parsed = new URL(url), fragment = parsed.hash;
  parsed.hash = '';
  const value = collaborationUrl(parsed.href) + (fragment && /^#connect=[A-Za-z0-9_-]{43}(?:&room=[a-f0-9-]{36})?$/.test(fragment) ? '/' + fragment : '');
  if (fragment && !/^#connect=[A-Za-z0-9_-]{43}(?:&room=[a-f0-9-]{36})?$/.test(fragment)) throw Error('窗口登录凭证无效');
  const command = [
    join(environment['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
    join(environment.ProgramFiles || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe')
  ].find(fileExists);
  // --start-fullscreen gives a true fullscreen window without the page Fullscreen API, so Chrome/Edge
  // never show their "press and hold Esc" fullscreen notice; Esc stays a normal key for Starport.
  return command ? { command, args: [...profileArgs(profile), ...(environment.STARPORT_MUTE_ALERTS === '1' ? ['--mute-audio'] : []), '--new-window', ...(fullscreen ? ['--start-fullscreen'] : []), '--app=' + value] } : null;
}

function spawnWindow(window, spawnProcess, env) {
  return spawnProcess(window.command, window.args, { detached: true, stdio: 'ignore', windowsHide: false, ...(env ? { env } : {}) });
}

async function openEdge(window, spawnProcess) {
  if (!window) return false;
  const child = spawnWindow(window, spawnProcess);
  await once(child, 'spawn');
  child.unref();
  return true;
}

async function openNative(url, { nativeApp, dataDir, fullscreen, title = '星港 · Starport', groupOrigin, localOrigin, desktopRoot, spawnProcess, readyTimeout, environment = process.env }) {
  if (!nativeApp || !dataDir) return false;
  const dataPath = resolve(dataDir);
  const marker = join(dataPath, 'webview2-ready-' + randomUUID());
  let child, ready = false, failure = false;
  try {
    mkdirSync(dataPath, { recursive: true });
    const env = environment.STARPORT_MUTE_ALERTS === '1' ? {
      ...process.env, STARPORT_MUTE_ALERTS: '1',
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, '--mute-audio'].filter(Boolean).join(' ')
    } : undefined;
    child = spawnWindow({ command: nativeApp, args: [
      '--url', url, '--user-data-dir', join(dataPath, 'webview2-window'), '--title', title,
      ...(desktopRoot ? ['--desktop-root', desktopRoot, '--desktop-node', process.execPath] : []),
      ...(fullscreen ? ['--fullscreen'] : []), ...(groupOrigin ? ['--group-origin', groupOrigin] : []),
      ...(localOrigin ? ['--local-origin', localOrigin] : []),
      '--ready-file', marker
    ] }, spawnProcess, env);
    child.once('error', () => { failure = true; });
    child.once('exit', () => { failure = true; });
    const deadline = Date.now() + readyTimeout;
    while (!failure && Date.now() < deadline) {
      try { ready = readFileSync(marker, 'utf8').trim() === 'ready'; } catch {}
      if (ready) return true;
      await delay(50);
    }
    // An activation-only process can write its acknowledgement and exit between polls.
    if (failure) try { ready = readFileSync(marker, 'utf8').trim() === 'ready'; } catch {}
    if (ready) return true;
    return false;
  } catch { return false; }
  finally {
    if (child) {
      if (!ready && !failure) {
        try { child.kill(); } catch {}
      }
      child.unref();
    }
    try { rmSync(marker, { force: true }); } catch {}
  }
}

export async function openWindowsWindow(url, { spawnProcess = spawn, readyTimeout = 15000, localGroup = false, onFallback, ...options } = {}) {
  const edge = windowsAppCommand(localGroup ? new URL(url).origin : url, options);
  if (edge && localGroup) edge.args[edge.args.length - 1] = '--app=' + url;
  if (await openNative(url, { ...options, spawnProcess, readyTimeout })) return true;
  onFallback?.();
  if (edge && options.desktopRoot && options.profile) edge.args.unshift('--disable-background-mode');
  return openEdge(edge, spawnProcess);
}

export class GroupWindowLauncher {
  constructor({ platform = process.platform, environment = process.env, fileExists = existsSync, spawnProcess = spawn,
    profile = null, dataDir = profile ? dirname(profile) : null, nativeApp, readyTimeout } = {}) {
    Object.assign(this, { platform, environment, fileExists, spawnProcess, profile, dataDir, nativeApp, readyTimeout });
  }
  get mode() { return this.platform === 'win32' ? 'windows' : 'browser'; }
  async openLocal(value) {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(url.hostname) || url.username || url.password || url.search || url.hash || !/^\/group-windows\/[A-Za-z0-9_-]{43}$/.test(url.pathname)) throw Error('本机群聊窗口地址无效');
    if (this.platform !== 'win32') throw Error('请从星港桌面应用打开群聊窗口');
    return this.openWindow(url.href, { groupOrigin: url.origin, localGroup: true });
  }
  async open(value,launchCode,roomId) {
    const url = collaborationUrl(value);
    if (launchCode !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(launchCode)) throw Error('窗口登录凭证无效');
    if (this.platform !== 'win32') throw Error('请从星港桌面应用中打开群聊窗口');
    if(roomId!==undefined&&!/^[a-f0-9-]{36}$/.test(roomId))throw Error('群聊标识无效');
    const port = Number(this.environment.HARNESS_HUB_PORT);
    const localOrigin = Number.isInteger(port) && port > 0 && port <= 65535 ? `http://127.0.0.1:${port}` : undefined;
    return this.openWindow(url+(launchCode?'/#connect='+launchCode+(roomId?'&room='+roomId:''):''), { groupOrigin: url, localOrigin });
  }
  async openWindow(url, options) {
    const opened = await openWindowsWindow(url, { ...this, ...options, nativeApp: this.nativeApp ?? findWindowsApp(undefined, this) });
    if (!opened) throw Error('无法打开独立群聊窗口，请检查 WebView2 运行时或 Microsoft Edge 是否可用');
    return { opened: true };
  }
}
