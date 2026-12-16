import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readJson, request } from '../http.mjs';
import { modelError, withinDeadline } from '../jobs.mjs';
import { listenerChain, localVolume, reapProcessTree, windowsProcess } from '../hardware.mjs';

const setting = 'modelManagerAceDirectory', leaseSetting = 'modelManagerAceLease', key = 'ace-music';
const samePath = (one, two) => typeof one === 'string' && typeof two === 'string' && one.toLowerCase() === two.toLowerCase();
const sameProcess = (fact, recorded) => !!fact?.startedAt && fact.pid === recorded?.pid &&
  fact.startedAt === recorded.startedAt && samePath(fact.exe, recorded.exe);
const readiness = new Set(['loading', 'warming', 'cold', 'ready', 'failed', 'profiling']);
const weights = ['lm/model.safetensors', 'lm/loop/weights.safetensors', 'dit/weights.safetensors', 'decoder/weights.safetensors'];
const windowsTicks = milliseconds => BigInt(milliseconds) * 10_000n + 621355968000000000n;

function diagnosis(text) {
  if (typeof text !== 'string') return null;
  const message = text.slice(0, 16 * 1024);
  if (/\brequires the PyTorch library\b/i.test(message)) return { code: 'ace_diagnostic_torch' };
  const match = /\bNo module named (['"])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\1/.exec(message);
  if (match?.[2] === 'torch') return { code: 'ace_diagnostic_torch' };
  if (match && match[2].length <= 80) return { code: 'ace_diagnostic_module', module: match[2] };
  if (/\b(?:out of memory|MemoryError)\b/i.test(message)) return { code: 'ace_diagnostic_memory' };
  if (/\b(?:address already in use|port(?: \d+)? (?:is )?(?:already )?in use|EADDRINUSE)\b|端口\s*\d*\s*已被[^。\r\n]*占用/i.test(message)) {
    return { code: 'ace_port_occupied' };
  }
  if (/\bFileNotFoundError\b[^\r\n]*(?:^|[\s"'\\/])models[\\/]/im.test(message)) {
    return { code: 'ace_diagnostic_model_missing' };
  }
  return null;
}

function watchLauncherLines(stream, onLine) {
  if (!stream) return;
  let line = '', overflow = false;
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    const parts = chunk.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        if (!overflow) onLine(line.trimEnd());
        line = '';
        overflow = false;
      }
      if (!overflow && line.length + parts[i].length <= 8192) line += parts[i];
      else overflow = true;
    }
  });
  stream.once('end', () => { if (!overflow && line) onLine(line.trimEnd()); });
  stream.on('error', () => {});
  stream.unref?.();
}

const inside = (root, path) => {
  const suffix = relative(root, path);
  return !!suffix && suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix);
};

async function startupDiagnostic(expected, signal) {
  const { child } = expected;
  if (expected.exited) {
    const drain = AbortSignal.any([signal, AbortSignal.timeout(150)]);
    await Promise.all([child.stdout, child.stderr].filter(stream => stream && !stream.readableEnded && !stream.destroyed)
      .map(stream => once(stream, 'end', { signal: drain }).catch(() => {})));
  }
  const reason = expected.reason ?? expected.launcherReason;
  const path = expected.announcedLog;
  const root = join(expected.directory, 'logs');
  if (!path || !isAbsolute(path) || !inside(root, path) || basename(path) !== 'server.log') return { reason };
  try {
    const named = await lstat(path);
    if (!named.isFile() || named.nlink !== 1 || !samePath(normalize(path), await realpath(path))) return { reason };
    signal.throwIfAborted();
    const file = await open(path);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.ino !== named.ino || info.dev !== named.dev ||
          !samePath(normalize(path), await realpath(path))) return { reason };
      signal.throwIfAborted();
      const tail = Buffer.alloc(Math.min(16 * 1024, info.size));
      const { bytesRead } = await file.read(tail, 0, tail.length, info.size - tail.length);
      return { logPath: normalize(path), reason: reason ?? diagnosis(tail.subarray(0, bytesRead).toString('utf8')) ??
        { code: 'ace_diagnostic_log' } };
    } finally { await file.close(); }
  } catch { return { reason }; }
}

function verifiedLauncher(expected, fact, python) {
  const { child, spawnedAt, exited } = expected;
  if (exited || child.exitCode != null || child.signalCode != null || !Number.isSafeInteger(child.pid) ||
      child.pid <= 0 || fact?.pid !== child.pid || !samePath(fact.exe, python) ||
      !/^\d{17,19}$/.test(fact.startedAt)) return false;
  const createdAt = BigInt(fact.startedAt);
  if (createdAt < windowsTicks(spawnedAt) || createdAt > windowsTicks(Date.now() + 1000)) return false;
  // On Windows signal 0 tests the spawned process handle, even if its PID was recycled.
  try { return child.kill(0); }
  catch { return false; }
}

async function checkedPath(root, path, directory = false) {
  try {
    const target = await realpath(join(root, path));
    const rel = relative(root, target);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null;
    const info = await stat(target);
    return (directory ? info.isDirectory() : info.isFile() && info.size > 0) ? target : null;
  } catch { return null; }
}

async function checkWeights(root, path) {
  const target = await checkedPath(root, path);
  if (!target) return { path, state: 'missing' };
  try {
    const file = await open(target);
    try {
      const prefix = Buffer.alloc(8);
      if ((await file.read(prefix)).bytesRead !== 8) throw Error();
      const length = Number(prefix.readBigUInt64LE());
      const { size } = await file.stat();
      if (length < 2 || length > Math.min(8 * 1024 * 1024, size - 8)) throw Error();
      const header = Buffer.alloc(length);
      if ((await file.read(header, 0, length, 8)).bytesRead !== length) throw Error();
      const tensors = Object.entries(JSON.parse(header.toString('utf8'))).filter(([id]) => id !== '__metadata__');
      const offsets = tensors.map(([, tensor]) => tensor.data_offsets).sort((a, b) => a?.[0] - b?.[0]);
      let end = 0;
      for (const [start, next] of offsets) {
        if (start !== end || !Number.isSafeInteger(next) || next < start) throw Error();
        end = next;
      }
      if (!end || end !== size - length - 8) throw Error();
      return { path, state: 'present' };
    } finally { await file.close(); }
  } catch { return { path, state: 'invalid' }; }
}

const metadataState = error => ['EACCES', 'EPERM'].includes(error.code) ? 'denied' :
  ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unknown';

async function inspectTorch(root, openMetadata) {
  let torch;
  try {
    const packages = await realpath(join(root, '.cpu-stack'));
    if (!inside(root, packages)) return { state: 'unknown' };
    const files = await readdir(packages);
    torch = files.map(name => /^torch-(.+\+cpu)\.dist-info$/.exec(name)).find(Boolean);
    if (!torch) return { state: 'missing' };
    const path = await realpath(join(packages, torch[0], 'METADATA'));
    if (!inside(packages, path)) return { version: torch[1], state: 'unknown' };
    const file = await openMetadata(path);
    try {
      const info = await file.stat();
      if (!info.isFile()) return { version: torch[1], state: 'missing' };
      const { bytesRead } = await file.read(Buffer.alloc(1));
      return { version: torch[1], state: bytesRead ? 'verified' : 'missing' };
    } finally { await file.close(); }
  } catch (error) { return { version: torch?.[1], state: metadataState(error) }; }
}

export async function inspectAce(directory, { openMetadata = open } = {}) {
  const root = directory && await realpath(directory).catch(() => null);
  if (!root || !(await stat(root).catch(() => null))?.isDirectory()) return { directory, exists: false };
  const [python, script, executable, models, config] = await Promise.all([
    checkedPath(root, '.venv/Scripts/python.exe'), checkedPath(root, 'launch.py'),
    checkedPath(root, 'bin/acemusic.exe'), checkedPath(root, 'models', true),
    checkedPath(root, '.venv/pyvenv.cfg')
  ]);
  const [torch, pythonConfig, modelWeights] = await Promise.all([
    inspectTorch(root, openMetadata),
    config && open(config).then(async file => {
      try {
        const buffer = Buffer.alloc(4096);
        const { bytesRead } = await file.read(buffer);
        return buffer.subarray(0, bytesRead).toString('utf8');
      } finally { await file.close(); }
    }).catch(() => ''),
    Promise.all(weights.map(path => models ? checkWeights(models, path) : { path, state: 'missing' }))
  ]);
  return { directory: root, exists: true, python, pythonVersion: /^version\s*=\s*(.+)$/m.exec(pythonConfig || '')?.[1] ?? null,
    script, executable, models, cpuTorch: torch.version ?? null, cpuTorchVerified: torch.state === 'verified',
    cpuTorchMetadata: torch.state, weights: modelWeights };
}

function portAvailable(port) {
  return new Promise(resolve => {
    const socket = createServer();
    socket.once('error', () => resolve(false));
    socket.listen({ host: '127.0.0.1', port, exclusive: true }, () => socket.close(() => resolve(true)));
  });
}

function launchAce(install, port) {
  return spawn(install.python, ['-X', 'utf8', '-u', 'launch.py', '--no-browser',
    ...(port === 23765 ? [] : ['--port', String(port)])], {
    cwd: install.directory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false
  });
}

function startupTimeout() {
  const configured = Number(process.env.STARPORT_ACE_STARTUP_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured >= 1000 && configured <= 3_600_000 ? configured : 300_000;
}

export function createAce({ store, jobs, suggested, port = 23765, platform = process.platform,
  launch = launchAce, owner = listenerChain, processInfo = windowsProcess, reap = reapProcessTree,
  volume = localVolume, available = portAvailable, startupMs = startupTimeout(), shutdownMs = 45_000,
  cleanupMs = 6500, interval = 750, log = code => console.warn('[ACE-Music] ' + code) }) {
  const endpoint = 'http://127.0.0.1:' + port;
  let session, failure, ownLease, activity = false, activityRead, activityAt = 0, closeDeadline, closing = false;
  let recentlyConfirmed = false, replacementCheck = null;
  const directory = () => store.setting(setting, null);
  let lease = store.setting(leaseSetting, null);
  if (lease?.port !== port || !lease.startedAt || !lease.pid || !samePath(lease.directory, directory())) lease = null;

  function record(value) {
    closeDeadline?.throwIfAborted();
    store.setSetting(leaseSetting, value);
    lease = value;
    ownLease = value;
  }
  async function read(path, options) {
    return readJson(await request(endpoint + path, { timeout: 1800, ...options }), { limit: 128 * 1024 });
  }
  async function probeService(signal) {
    if (!port) return {};
    const options = { signal };
    const [identityResult, infoResult] = await Promise.allSettled([
      read('/api/identity', options).catch(error => {
        if (error.httpStatus === 404) return null;
        throw error;
      }), read('/api/info', options)
    ]);
    const identity = identityResult.value, info = infoResult.value;
    if (typeof identity?.service === 'string' && identity.service !== 'acemusic') return { foreign: true };
    const identified = identity?.service === 'acemusic';
    if (!readiness.has(info?.readiness) ||
        (!identified && (identity !== null || !info.sampling_defaults || typeof info.sampling_defaults !== 'object'))) {
      return { identified };
    }
    const hasTasks = info.readiness === 'profiling' || info.busy === true || !!info.current ||
      (Array.isArray(info.running) && info.running.length > 0) || (Array.isArray(info.queued) && info.queued.length > 0);
    const knownIdle = info.busy === false && Array.isArray(info.running) && Array.isArray(info.queued) && !hasTasks;
    return { identified, found: {
      identified, readiness: info.readiness, device: info.audio_device ?? info.device ?? null,
      precision: info.flash_precision ?? info.precision ?? null, version: identity?.version ?? null,
      busy: hasTasks ? true : knownIdle ? false : null,
      reason: info.readiness === 'failed' ? diagnosis(info.error?.message || info.error) : null
    } };
  }

  async function service(signal) {
    return (await probeService(signal)).found ?? null;
  }

  // `foreign` means the listener says it is another service. Without that (404, HTML, empty JSON), the
  // lease is dropped only if the listener is a different process whose program lies outside the installation.
  async function foreignReplacedLease(saved, foreign = true) {
    if (!foreign) {
      // Each check starts PowerShell, so an undecided replacement is checked at most every 30 seconds.
      if (replacementCheck?.saved === saved && Date.now() - replacementCheck.at < 30_000) return false;
      replacementCheck = { saved, at: Date.now() };
    }
    const signal = closeDeadline ?? AbortSignal.timeout(6500);
    try {
      const [listener] = await withinDeadline(() => owner(port, { signal }), signal);
      if (!Number.isSafeInteger(listener?.pid) || listener.pid <= 0 || !/^\d{17,19}$/.test(listener.startedAt) ||
          (listener.pid === saved.pid && listener.startedAt === saved.startedAt)) return false;
      if (foreign) {
        if (!(await probeService(signal)).foreign) return false;
      } else {
        const outside = typeof listener.exe === 'string' && isAbsolute(listener.exe) &&
          typeof saved.directory === 'string' && !samePath(listener.exe, saved.executable) &&
          (relative(saved.directory, listener.exe).startsWith('..') || isAbsolute(relative(saved.directory, listener.exe)));
        if (!outside) return false;
        const again = await probeService(signal);
        if (again.found || again.identified) return false;
      }
      if (saved !== lease || closeDeadline) return false;
      record(null);
      return true;
    } catch { return false; }
  }

  async function refreshActivity(fresh = false) {
    if (!fresh && Date.now() - activityAt < 750) return activity;
    activityRead ??= probeService().then(async ({ found, identified, foreign }) => {
      if (found) {
        recentlyConfirmed = true;
        activity = found.busy;
      } else {
        const listening = !await available(port);
        if (!listening || foreign) recentlyConfirmed = false;
        else if (identified) recentlyConfirmed = true;
        if (!listening) activity = false;
        else if (foreign) {
          const saved = lease;
          activity = saved && !await foreignReplacedLease(saved) ? null : false;
        } else if (lease && !session && !identified && await foreignReplacedLease(lease, false)) {
          recentlyConfirmed = false;
          activity = false;
        } else activity = lease || session || recentlyConfirmed ? null : false;
      }
      activityAt = Date.now();
      return activity;
    }).finally(() => { activityRead = null; });
    return activityRead;
  }

  async function localDirectory(path, signal) {
    const resolved = path && await withinDeadline(() => realpath(path).catch(() => null), signal);
    if (!resolved || platform !== 'win32') return resolved;
    const drive = /^[a-z]:/i.exec(resolved)?.[0];
    if (!drive || !await withinDeadline(() => Promise.resolve().then(() => volume(drive, signal)).catch(() => false), signal)) {
      throw modelError('ace_local_directory', 409);
    }
    return resolved;
  }

  async function inspection(path, signal) {
    const resolved = await localDirectory(path, signal);
    if (!resolved) return { directory: path, exists: false };
    const installation = await withinDeadline(() => inspectAce(resolved), signal);
    if (installation.exists && !samePath(resolved, installation.directory)) throw modelError('ace_local_directory', 409);
    return installation;
  }

  async function findOwner(found, signal, expected = session, launchOnly = false) {
    if (!found || (!lease && !expected)) return null;
    const saved = lease;
    let installed;
    if (!launchOnly && saved && saved !== ownLease && saved.launcher && found.identified) {
      const resolved = await localDirectory(directory(), signal);
      if (samePath(resolved, saved.directory)) {
        const [python, executable] = await withinDeadline(() => Promise.all([
          checkedPath(resolved, '.venv/Scripts/python.exe'), checkedPath(resolved, 'bin/acemusic.exe')
        ]), signal);
        if (samePath(saved.executable, executable) && samePath(saved.launcher.exe, python)) installed = true;
      }
    }
    const chain = await withinDeadline(() => owner(port, { signal }), signal);
    const listener = chain[0];
    if (!listener?.startedAt) return null;
    if (saved && saved === lease && sameProcess(listener, { ...saved, exe: saved.executable })) {
      if (saved === ownLease && (!launchOnly || saved === expected?.lease)) return saved;
      if (installed && chain.slice(1).some(process => sameProcess(process, saved.launcher))) return saved;
    }
    if (!expected?.root || session !== expected || !samePath(listener.exe, expected.executable) ||
        !chain.slice(1).some(process => sameProcess(process, expected.root))) return null;
    const next = { pid: listener.pid, startedAt: listener.startedAt, executable: listener.exe,
      port, directory: expected.directory, launcher: expected.root };
    // Keep the record even if the launcher exits or Hub reaches its shutdown deadline.
    record(next);
    expected.lease = next;
    return next;
  }

  async function status({ recheck = false } = {}) {
    const previous = session;
    const previousLease = lease;
    const [installation, found, hint, isFree] = await Promise.all([
      inspection(directory()).catch(error => ({ directory: directory(), exists: false, error: error.code })),
      service(), suggested && realpath(suggested).catch(() => null), available(port)
    ]);
    let managed = false, ownerError;
    try { managed = !!await findOwner(found); }
    catch { ownerError = 'ace_owner_unavailable'; }
    const pending = jobs.active(key);
    if (isFree && !found && !pending && !closeDeadline && previousLease === lease) clearOffline(previous);
    if (recheck && failure && found && found.busy !== null && (managed || found.readiness === 'ready')) {
      failure.retained = false;
      failure.previous = true;
    }
    const needsCheck = failure?.retained && !isFree;
    const currentFailure = failure?.previous ? null : failure?.code;
    return { installation, suggested: installation.directory ? null : hint, supported: platform === 'win32',
      service: found, error: currentFailure || ownerError || installation.error || null,
      diagnostic: failure ? { reason: failure.reason, logPath: failure.logPath, previous: !!failure.previous,
        error: failure.code } : null,
      ownership: needsCheck ? 'recheck' : managed ? 'managed' : pending && session ? 'starting' :
        currentFailure || ownerError ? 'error' : found ? 'external' : isFree ? 'offline' : 'occupied',
      pending, canStart: isFree && !pending && !session,
      canConfigure: !managed && !session && !pending, canStop: !needsCheck && managed && found.busy === false && !pending };
  }

  async function configure(path, confirmed) {
    if (closeDeadline) throw modelError('closing', 503);
    if (confirmed !== true || typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 ||
        path.includes('\0') || (platform === 'win32' && !/^[a-z]:[/\\]/i.test(path))) throw modelError('invalid_directory');
    const installation = await inspection(path);
    if (!installation.exists) throw modelError('ace_missing', 404);
    if (!installation.python || !installation.script || !installation.executable || !installation.models) {
      throw modelError('ace_incomplete', 409);
    }
    if (session || jobs.active(key)) throw modelError('job_conflict', 409);
    if (await findOwner(await service()).catch(() => null) || session || jobs.active(key)) {
      throw modelError('job_conflict', 409);
    }
    if (closeDeadline) throw modelError('closing', 503);
    if (!samePath(installation.directory, directory()) && lease) record(null);
    store.setSetting(setting, installation.directory);
    failure = null;
    return installation;
  }

  function clearOffline(launcher) {
    if (launcher === session && (launcher?.exited || launcher?.stopRequested)) session = null;
    if (lease) record(null);
  }

  async function requestStop(owned, signal, launcher) {
    const [listener] = await withinDeadline(() => owner(port, { signal }), signal);
    if (!sameProcess(listener, { ...owned, exe: owned.executable })) throw modelError('ace_external', 409);
    signal.throwIfAborted();
    if (launcher) launcher.stopRequested = true;
    const reply = await read('/api/shutdown', { method: 'POST', body: {}, signal });
    if (reply.shutting_down !== true) throw modelError('ace_stop_failed', 502);
  }
  async function waitStopped(owned, signal, launcher = session) {
    for (;;) {
      signal.throwIfAborted();
      if (await available(port) && (!launcher || launcher.exited)) {
        if (lease === owned) clearOffline(launcher);
        return;
      }
      await delay(Math.min(interval, 250), undefined, { signal });
    }
  }

  async function cleanupStart(expected) {
    const signal = closeDeadline ?? AbortSignal.timeout(cleanupMs);
    const preserve = () => { log('ace_cleanup_requires_recheck'); return true; };
    const readState = async () => {
      const found = await service(signal);
      expected.reason ||= found?.reason;
      return found;
    };
    const safeToStop = found => found?.busy === false && found.readiness !== 'ready';
    let owned = expected.lease;
    if (!await available(port)) {
      const found = await readState();
      if (!await available(port)) {
        if (!safeToStop(found)) return preserve();
        try { owned = await findOwner(found, signal, expected, true); }
        catch { log('ace_owner_unavailable'); return preserve(); }
        if (!owned) return preserve();
        if (!safeToStop(await readState())) return preserve();
        try {
          await requestStop(owned, signal, expected);
          await waitStopped(owned, AbortSignal.any([signal, AbortSignal.timeout(1500)]), expected);
          return false;
        } catch { log('ace_graceful_cleanup_incomplete'); }
        // Graceful stop may have changed readiness, workload, or the owner of the listener.
        if (!await available(port)) {
          const current = await readState();
          if (!safeToStop(current) || await findOwner(current, signal, expected, true) !== owned) return preserve();
        }
      }
    }
    if (signal.aborted) return preserve();
    const listener = owned && { ...owned, exe: owned.executable };
    let reclaimed = false;
    for (const process of [expected.root, listener].filter(Boolean)) {
      try { reclaimed = await reap(process, signal) || reclaimed; }
      catch { log('ace_tree_cleanup_failed'); }
      if (reclaimed) break;
    }
    if (!reclaimed && !expected.exited) {
      // ChildProcess.kill uses the process handle owned by this launch.
      try { if (!expected.child.kill()) log('ace_launcher_cleanup_failed'); }
      catch { log('ace_launcher_cleanup_failed'); }
    }
    if (owned && await available(port) && lease === owned) record(null);
    else if (!reclaimed && (owned || !await available(port))) log('ace_cleanup_unverified');
    return !await available(port);
  }

  function start() {
    return jobs.start(key, 'start', key, async (signal, report) => {
      let expected;
      const deadline = AbortSignal.timeout(startupMs);
      const waiting = AbortSignal.any([signal, deadline]);
      failure = null;
      try {
        if (platform !== 'win32') throw modelError('ace_unsupported', 409);
        if (session || await service(waiting)) throw modelError('ace_already_running', 409);
        if (!await available(port)) throw modelError('ace_port_occupied', 409);
        try {
          if (await owner(port, { probe: true, signal: waiting }) !== true) throw Error('No ownership probe');
        }
        catch { throw modelError('ace_owner_unavailable', 503); }
        const install = await inspection(directory(), waiting);
        if (!install.exists) throw modelError('ace_missing', 404);
        if (!install.python || !install.script || !install.executable ||
            install.weights.some(weight => weight.state !== 'present')) throw modelError('ace_incomplete', 409);
        waiting.throwIfAborted();
        const spawnedAt = Date.now();
        const child = launch(install, port);
        expected = session = { child, spawnedAt, executable: install.executable, directory: install.directory, exited: false };
        watchLauncherLines(child.stdout, line => {
          const announced = /^正在加载模型。日志保存在 (.+)$/.exec(line)?.[1];
          if (announced && !expected.announcedLog) expected.announcedLog = announced;
        });
        watchLauncherLines(child.stderr, line => { expected.launcherReason ||= diagnosis(line); });
        const exited = new AbortController();
        const childExited = () => {
          expected.exited = true;
          exited.abort();
          if (session === expected && !jobs.active(key)) session = null;
        };
        child.once('error', childExited);
        child.once('exit', childExited);
        child.unref?.();
        const startupSignal = AbortSignal.any([waiting, exited.signal]);
        let root;
        try { root = await withinDeadline(() => processInfo(child.pid, startupSignal), startupSignal); }
        catch { throw modelError('ace_owner_unavailable', 503); }
        if (!verifiedLauncher(expected, root, install.python)) {
          throw modelError('ace_owner_unavailable', 503);
        }
        expected.root = root;
        for (;;) {
          startupSignal.throwIfAborted();
          const found = await service(startupSignal);
          if (found) {
            expected.reason ||= found.reason;
            // A failed load makes launch.py exit at once, which breaks the process chain the ownership
            // check follows. Report the failure itself; cleanup still reaps only verified processes.
            if (found.readiness === 'failed') throw modelError('ace_start_failed', 502);
            let owned;
            try { owned = await findOwner(found, startupSignal, expected, true); }
            catch { throw modelError('ace_owner_unavailable', 503); }
            if (!owned) throw modelError('ace_owner_unverified', 409);
            report({ status: found.readiness });
            if (found.readiness === 'ready' && !expected.exited) return;
          }
          await delay(interval, undefined, { signal: startupSignal });
        }
      } catch (error) {
        let code = signal.aborted ? 'ace_start_cancelled' : deadline.aborted ? 'ace_start_timeout' :
          expected?.exited ? 'ace_start_failed' : error.status ? error.code : 'ace_start_failed';
        let retained = false, diagnostic = {};
        if (expected) {
          try { retained = await cleanupStart(expected); }
          catch { retained = true; log('ace_cleanup_failed'); }
          if (session === expected && (!retained || !expected.root || expected.exited)) session = null;
          const diagnosticDeadline = closeDeadline ?? AbortSignal.timeout(800);
          diagnostic = await withinDeadline(() => startupDiagnostic(expected, diagnosticDeadline), diagnosticDeadline)
            .catch(() => ({ reason: expected.reason ?? expected.launcherReason }));
        }
        // The launcher exits as soon as ACE reports a failed load, so the ownership check can lose the
        // race; by the time cleanup ends, an exited launcher shows this was a failed start.
        if (code === 'ace_owner_unverified' && expected?.exited) code = 'ace_start_failed';
        failure = { code, retained, ...diagnostic };
        throw Object.assign(modelError(code, error.status || 502),
          { aceReason: diagnostic.reason, logPath: diagnostic.logPath });
      }
    });
  }

  async function stopOwned(signal) {
    const launcher = session;
    let owned;
    try {
      let found = await service(signal);
      try { owned = await findOwner(found, signal); }
      catch { throw modelError('ace_owner_unavailable', 503); }
      if (!owned) throw modelError('ace_external', 409);
      found = await service(signal);
      if (!found) throw modelError('ace_unavailable', 503);
      if (found.busy !== false) throw modelError('ace_busy', 409);
      try { await requestStop(owned, signal, launcher); }
      catch (error) {
        if (error.code === 'ace_external') throw error;
        throw modelError('ace_stop_failed', 502);
      }
      try { await waitStopped(owned, signal, launcher); }
      catch { throw modelError('ace_stop_timeout', 502); }
      failure = null;
    } finally {
      if (launcher === session && launcher?.exited) session = null;
      if (owned && owned === lease && !signal.aborted &&
          await withinDeadline(() => available(port), signal).catch(() => false)) clearOffline(launcher);
    }
  }

  return {
    status, configure, start, service, refreshActivity, get active() { return activity; },
    install: null, port,
    stop: () => jobs.start(key, 'stop', key, signal => stopOwned(AbortSignal.any([signal, AbortSignal.timeout(shutdownMs)]))),
    modelDirectory: () => directory() ? join(directory(), 'models') : null,
    beginClose(signal) { closeDeadline = signal; },
    async close(signal = AbortSignal.timeout(cleanupMs)) {
      if (closing) return;
      closing = true;
      if (lease || session) {
        try { await withinDeadline(() => stopOwned(signal), signal); }
        catch (error) { log(error.code === 'ace_busy' ? 'ace_preserved_busy' : error.code || 'ace_close_failed'); }
      }
      session = null;
    }
  };
}
