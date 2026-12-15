import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { connect as connectPipe } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { GroupWindowLauncher, openWindowsWindow, windowProfile } from '../src/window-launcher.mjs';
import { buildWindowsApp, stageInstalledWindowsApp } from '../scripts/build-windows-app.mjs';
import { listen, verifyWindowsZoom, waitFor } from './fixtures/windows-zoom.mjs';
import { verifyWindowsCaption } from './fixtures/windows-caption.mjs';

const nativeApp = join('C:/StarPort', 'StarPort.exe');
const edge = join('C:/Apps', 'Microsoft/Edge/Application/msedge.exe');
const url = 'http://127.0.0.1:3210';

let testBuild, testBuildDir;
after(async () => {
  if (testBuildDir) await rm(testBuildDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
function buildTestWindowsApp() {
  return testBuild ??= (async () => {
    const dir = testBuildDir = await mkdtemp(join(tmpdir(), 'starport-windows-test-build-'));
    for (const file of ['scripts/windows/StarPort.cs', 'scripts/windows/DesktopSession.cs', 'scripts/windows/chrome.js',
      'public/assets/starport-desktop-azure.ico', 'public/i18n.js']) {
      const copy = join(dir, file);
      await mkdir(dirname(copy), { recursive: true });
      await copyFile(new URL('../' + file, import.meta.url), copy);
    }
    return buildWindowsApp(dir, join(dir, 'build'));
  })();
}

async function fixture(t, mode = 'ready') {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport windows app '));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const launched = [];
  const options = {
    nativeApp, dataDir, profile: windowProfile(dataDir), readyTimeout: 800,
    environment: { ProgramFiles: 'C:/Apps' }, fileExists: path => path === edge,
    spawnProcess(command, args, spawnOptions) {
      const child = new EventEmitter();
      const launch = { command, args, spawnOptions, killed: false, detached: false };
      launched.push(launch);
      child.unref = () => { launch.detached = true; };
      child.kill = () => { launch.killed = true; };
      queueMicrotask(async () => {
        if (command === nativeApp && mode === 'spawn-error') {
          child.emit('error', Error('missing executable'));
          return;
        }
        child.emit('spawn');
        if (command !== nativeApp) return;
        if (mode === 'init-error') child.emit('exit', 1);
        if (mode === 'ready') await writeFile(args.at(-1), 'ready');
      });
      return child;
    }
  };
  return { dataDir, launched, options };
}

test('Windows uses the native host, isolated WebView2 profile, and a readiness handshake', async t => {
  const { dataDir, launched, options } = await fixture(t);
  assert.equal(await openWindowsWindow(url, { ...options, fullscreen: true }), true);
  assert.equal(launched.length, 1);
  assert.equal(launched[0].command, nativeApp);
  assert.deepEqual(launched[0].args.slice(0, -1), [
    '--url', url, '--user-data-dir', join(dataDir, 'webview2-window'), '--title', '星港 · Starport',
    '--fullscreen', '--ready-file'
  ]);
  assert.equal(launched[0].detached, true);
  assert.equal(launched[0].killed, false);
  assert.deepEqual(await readdir(dataDir), []);
});

test('Windows uses the isolated Edge app window when native startup fails', async t => {
  for (const mode of ['spawn-error', 'init-error', 'timeout']) {
    const { dataDir, launched, options } = await fixture(t, mode);
    assert.equal(await openWindowsWindow(url, { ...options, readyTimeout: 100, fullscreen: true }), true);
    assert.deepEqual(launched.map(entry => entry.command), [nativeApp, edge]);
    assert.equal(launched[0].killed, mode === 'timeout');
    assert.equal(launched[1].args[0], '--user-data-dir=' + windowProfile(dataDir));
    assert.deepEqual(launched[1].args.slice(-2), ['--start-fullscreen', '--app=' + url]);
    assert.deepEqual(await readdir(dataDir), []);
  }
});

test('Windows opens a framed window by default, including the Edge fallback', async t => {
  for (const mode of ['ready', 'init-error']) {
    const { launched, options } = await fixture(t, mode);
    assert.equal(await openWindowsWindow(url, options), true);
    assert.deepEqual(launched.map(entry => entry.command), mode === 'ready' ? [nativeApp] : [nativeApp, edge]);
    for (const { args } of launched) {
      assert.ok(!args.includes('--fullscreen'));
      assert.ok(!args.includes('--start-fullscreen'));
    }
  }
});

test('An isolated Windows launch mutes WebView2 and the Edge fallback', async t => {
  const { launched, options } = await fixture(t, 'init-error');
  const environment = { ...options.environment, STARPORT_MUTE_ALERTS: '1' };
  assert.equal(await openWindowsWindow(url, { ...options, environment }), true);
  assert.ok(launched[0].spawnOptions.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS.split(' ').includes('--mute-audio'));
  assert.ok(launched[1].args.includes('--mute-audio'));
});

test('the main Windows launcher leaves fullscreen opt-in', async () => {
  const source = await readFile(new URL('../scripts/launch.mjs', import.meta.url), 'utf8');
  const launch = source.match(/await openWindowsWindow\(url,\s*\{([^}]+)\}\)/);
  assert.ok(launch);
  assert.doesNotMatch(launch[1], /\bfullscreen\s*:\s*true\b/);
});

test('installed launchers stage distinct desktop artifacts without replacing a running build', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-windows-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const launcher = join(dir, 'StarPort.exe');
  await writeFile(launcher, 'first binary');
  const first = stageInstalledWindowsApp(dir);
  assert.equal(stageInstalledWindowsApp(dir), first);
  await writeFile(launcher, 'second binary');
  const second = stageInstalledWindowsApp(dir);
  assert.notEqual(first, second);
  assert.equal(await readFile(first, 'utf8'), 'first binary');
  assert.equal(await readFile(second, 'utf8'), 'second binary');
});

test('compiled Windows host isolates, validates and merges per-origin zoom', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-zoom-unit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'verify.ps1');
  await writeFile(script, `param($Exe, $Profile)
$ErrorActionPreference = 'Stop'
$assembly = [Reflection.Assembly]::LoadFrom($Exe)
$internal = [Reflection.BindingFlags]'Instance, NonPublic'
$static = [Reflection.BindingFlags]'Static, NonPublic'
$options = $assembly.GetType('Options')
$parse = $options.GetMethod('Parse', $static)
$origin = $options.GetMethod('ZoomKey', $internal)
$argsForApp = [string[]]@('--url','https://groups.example/', '--group-origin','https://groups.example',
  '--account-origin','https://account.example','--local-origin','http://localhost:7090','--user-data-dir',$Profile)
$config = $parse.Invoke($null, [object[]]@(,$argsForApp))
function Check-Key($Url, $Expected) {
  $actual = $origin.Invoke($config, @([Uri]$Url))
  if ($actual -cne $Expected) { throw "Unexpected zoom key for $Url -> $actual" }
}
Check-Key 'http://[::1]:7090/sample' 'http://127.0.0.1:7090'
Check-Key 'http://localhost:7090/sample' 'http://127.0.0.1:7090'
Check-Key 'https://groups.example/room' 'https://groups.example'
Check-Key 'https://account.example/account/settings' 'https://account.example'
Check-Key 'https://account.example/untrusted-path' $null
Check-Key 'http://localhost:7091/' $null
Check-Key 'https://external.example/' $null
Check-Key 'about:blank' $null
Check-Key 'blob:https://groups.example/123' $null
$type = $assembly.GetType('ZoomStore')
$step = $type.GetMethod('Step', $static)
function Check-Step([double]$Current, [int]$Direction, [double]$Expected) {
  $actual = $step.Invoke($null, @($Current, $Direction))
  if ($actual -ne $Expected) { throw "Unexpected step from $Current with direction $Direction -> $actual (expected $Expected)" }
}
$percentages = @(5..40 | ForEach-Object { $_ * 5 }) +
               @(21..30 | ForEach-Object { $_ * 10 }) +
               @(13..20 | ForEach-Object { $_ * 25 })
for ($i = 1; $i -lt $percentages.Length; $i++) {
  Check-Step ($percentages[$i - 1] / 100.0) 1 ($percentages[$i] / 100.0)
  Check-Step ($percentages[$i] / 100.0) -1 ($percentages[$i - 1] / 100.0)
}
Check-Step 0.25 -1 0.25
Check-Step 5.0 1 5.0
Check-Step 1.33 1 1.35
Check-Step 1.33 -1 1.30
Check-Step 1.04999999 1 1.10
Check-Step 1.05000001 -1 1.00
$storeA = [Activator]::CreateInstance($type, $internal, $null, @($Profile), $null)
$storeB = [Activator]::CreateInstance($type, $internal, $null, @($Profile), $null)
$get = $type.GetMethod('Get', $internal)
$save = $type.GetMethod('Save', $internal)
$flush = $type.GetMethod('Flush', $internal)
$file = Join-Path $Profile 'starport-zoom.json'
$group = 'https://groups.example'
$account = 'https://account.example'
function Check-Factor($Store, $Key, $Expected) {
  if ($get.Invoke($Store, @($Key)) -ne $Expected) { throw "Unexpected zoom for $Key" }
}
foreach ($data in @('{corrupt', '[]', '{"https://groups.example":{"Factor":6,"ChangedAt":1}}',
  '{"https://groups.example":{"Factor":"1.5","ChangedAt":1}}')) {
  [IO.File]::WriteAllText($file, $data)
  Check-Factor $storeA $group 1
}
$save.Invoke($storeA, @($group, [double]1.35))
$save.Invoke($storeB, @($account, [double]1.25))
$flush.Invoke($storeA, $null)
Check-Factor $storeB $group 1.35
Check-Factor $storeA $account 1.25
$lock = [IO.File]::Open($file + '.lock', 'Open', 'ReadWrite', 'None')
try { $save.Invoke($storeA, @($group, [double]1.5)) } finally { $lock.Dispose() }
Check-Factor $storeA $group 1.5
Check-Factor $storeB $group 1.35
Start-Sleep -Milliseconds 20
$save.Invoke($storeB, @($group, [double]1.0))
$flush.Invoke($storeA, $null)
Check-Factor $storeA $group 1
Check-Factor $storeB $account 1.25
`);
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    script, await buildTestWindowsApp(), dir], { windowsHide: true, timeout: 15000, stdio: 'pipe' });
});

test('compiled Windows host restores WebView focus, caption style and client geometry', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>restore test</title><script>
      chrome.webview.addEventListener('message', ({ data }) => {
        if (data === 'minimize') document.querySelector('starport-window-caption').shadowRoot.querySelector('.minimize').click();
        if (data === 'maximize') document.querySelector('starport-window-caption').shadowRoot.querySelector('.size').click();
        if (data === 'popup') window.open('/child');
      });
    </script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const exe = await buildTestWindowsApp();
  const probe = fileURLToPath(new URL('./fixtures/windows-restore.ps1', import.meta.url));
  const env = {
    ...process.env, STARPORT_MUTE_ALERTS: '1',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, '--mute-audio'].filter(Boolean).join(' ')
  };
  async function runProbe(...args) {
    const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', probe, exe, dir, origin, ...args], { env, windowsHide: true, timeout: 60000 });
    t.diagnostic(result.stdout.trim());
  }
  await runProbe();
  const child = spawn(exe, ['--url', origin, '--user-data-dir', join(dir, 'standalone'),
    '--ready-file', join(dir, 'ready')], { env });
  const exit = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  try {
    await Promise.race([runProbe(String(child.pid)), exit.then(code => { throw Error('Premature host exit ' + code); })]);
  } finally {
    child.kill();
    await exit;
  }
});

test('compiled Windows host applies precise zoom and HUD in WebView2', { skip: process.platform !== 'win32' }, async t => {
  await verifyWindowsZoom(t, await buildTestWindowsApp());
});

test('compiled Windows host handles caption gestures in WebView2', {
  skip: process.platform !== 'win32', timeout: 90000
}, async t => {
  await verifyWindowsCaption(t, await buildTestWindowsApp());
});

test('compiled tray checks binary identity, restores WinForms geometry and keeps the first-close preference', {
  skip: process.platform !== 'win32'
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-native-tray-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const probe = fileURLToPath(new URL('./fixtures/windows-tray.ps1', import.meta.url));
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', probe, await buildTestWindowsApp(), dir, process.execPath], { windowsHide: true, timeout: 20000 });
});

test('a windowless tray stays on the same executable, hands off to a new build, and acknowledges relaunch', {
  skip: process.platform !== 'win32', timeout: 45000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-tray-handoff-'));
  const original = await buildTestWindowsApp();
  const candidate = join(dir, 'StarPort.exe');
  await writeFile(candidate, Buffer.concat([await readFile(original), Buffer.from('isolated desktop revision')]));
  await mkdir(join(dir, 'scripts'));
  await writeFile(join(dir, 'scripts', 'build-windows-app.mjs'), `
    import { appendFileSync, readFileSync } from 'node:fs';
    appendFileSync('build-attempts', '.');
    console.log(readFileSync('candidate', 'utf8'));
  `);
  let token;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers['x-shutdown-token'] !== token) { res.writeHead(403).end('{}'); return; }
    res.end(JSON.stringify({ busyCount: 0, restart: {} }));
  });
  const port = await listen(server);
  const origin = 'http://127.0.0.1:' + port;
  const { stdout } = await promisify(execFile)('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true });
  const sid = stdout.match(/S-1-[\d-]+/)[0];
  const instance = 'StarPort-' + createHash('sha256').update(sid+'|'+dir.toUpperCase()+'|'+port).digest('hex').slice(0,32).toUpperCase();
  const send = command => new Promise(resolve => {
    const pipe = connectPipe('\\\\.\\pipe\\' + instance);
    pipe.on('error', () => resolve(false));
    pipe.on('connect', () => { pipe.end(Buffer.of(command)); resolve(true); });
  });
  async function newServer(exe) {
    await writeFile(join(dir, 'candidate'), exe);
    token = randomUUID().replaceAll('-', '').repeat(2);
    await writeFile(join(dir, 'server.json'), JSON.stringify({ root: dir, port, pid: process.pid, shutdownToken: token }));
  }
  await newServer(original);
  const transfer = join(dir, 'desktop-handoff-' + randomUUID().replaceAll('-', ''));
  await writeFile(transfer, JSON.stringify({ active: -1, windows: [] }));
  const args = ['--url', origin, '--user-data-dir', join(dir, 'profile'),
    '--desktop-root', dir, '--desktop-node', process.execPath];
  const old = spawn(original, [...args, '--handoff', transfer], { windowsHide: true });
  t.after(async () => {
    await send(2);
    if (old.exitCode === null) old.kill();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  });
  await waitFor(() => send(0), 'the isolated tray pipe');
  await newServer(original);
  await waitFor(() => readFile(join(dir, 'build-attempts'), 'utf8').catch(() => false), 'the same-version build check');
  assert.equal(old.exitCode, null);
  await newServer(join(dir, 'missing.exe'));
  await waitFor(async () => (await readFile(join(dir, 'build-attempts'), 'utf8')).length === 2,
    'the failed desktop build check');
  assert.equal(old.exitCode, null);
  await waitFor(() => send(0), 'the old tray remaining reachable after a build failure');
  await newServer(candidate);
  await waitFor(() => old.exitCode === 0, 'the old tray exiting after handoff');
  await waitFor(() => send(0), 'the new tray accepting IPC');
  const marker = join(dir, 'activated');
  const duplicate = spawn(candidate, [...args, '--ready-file', marker], { windowsHide: true });
  const exitCode = await new Promise((resolve, reject) => {
    duplicate.once('error', reject);
    duplicate.once('exit', resolve);
  });
  assert.equal(exitCode, 0);
  assert.equal(await readFile(marker, 'utf8'), 'ready');
  await waitFor(() => send(2), 'the new tray accepting a close command');
  await waitFor(async () => !await send(0), 'the isolated tray exiting');
});

test('group windows pass validated local paths or remote launch credentials to the native host', async t => {
  const { launched, options } = await fixture(t);
  const launcher = new GroupWindowLauncher({ ...options, platform: 'win32', environment: { ...options.environment, HARNESS_HUB_PORT: '7090' } });
  const code = 'Z'.repeat(43);
  const local = url + '/group-windows/' + code;
  const remote = 'https://groups.example.com';
  const room = '01234567-89ab-cdef-0123-456789abcdef';
  await assert.rejects(launcher.openLocal('http://evil.example/group-windows/' + code));
  await assert.rejects(launcher.open(remote, 'invalid', room));
  assert.deepEqual(await launcher.openLocal(local), { opened: true });
  assert.deepEqual(await launcher.open(remote, code, room), { opened: true });
  assert.deepEqual(launched.map(entry => entry.args[1]), [local, remote + '/#connect=' + code + '&room=' + room]);
  assert.deepEqual(launched.map(entry => entry.args[entry.args.indexOf('--group-origin') + 1]), [url, remote]);
  assert.ok(!launched[0].args.includes('--local-origin'));
  assert.equal(launched[1].args[launched[1].args.indexOf('--local-origin') + 1], 'http://127.0.0.1:7090');
  assert.ok(launched.every(entry => entry.command === nativeApp && !entry.args.includes('--fullscreen')));
});

test('the fullscreen client uses the native bridge and releases its lease without a hub token', async () => {
  const source = await readFile(new URL('../public/desktop-fullscreen.js', import.meta.url), 'utf8');
  const window = new EventTarget();
  const calls = [], storage = new Map();
  window.top = window;
  window.__STARPORT_DESKTOP__ = { async fullscreen(action, lease) {
    calls.push([action, lease]);
    return action === 'enter'
      ? { ok: true, fullscreen: true, lease: 'native-window-lease' }
      : { ok: true, fullscreen: false };
  } };
  const document = { title: 'StarPort', querySelector: () => null };
  const context = {
    window, document, location: { hostname: 'groups.example.com' }, Event, setTimeout, clearTimeout,
    sessionStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)
    },
    fetch: () => assert.fail('the native host must handle fullscreen without an HTTP request')
  };
  runInNewContext(source, context);
  const client = context.StarportDesktopFullscreen;
  await client.ready();
  assert.equal(client.fullscreen, false);
  await client.setWorldActive(true);
  assert.equal(client.fullscreen, true);
  assert.deepEqual([...storage.values()], ['native-window-lease']);
  await client.setWorldActive(false);
  assert.equal(client.fullscreen, false);
  assert.equal(storage.size, 0);
  assert.equal(document.title, 'StarPort');
  assert.deepEqual(calls, [['status', ''], ['enter', ''], ['exit', 'native-window-lease']]);
});
