import { execFile } from 'node:child_process';
import { readdir, readFile, statfs } from 'node:fs/promises';
import { arch, cpus, freemem, platform, release, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('./windows-resources.ps1', import.meta.url));
const finite = value => Number.isFinite(value) ? value : null;
const usage = entry => ({
  compute: finite(entry?.compute), dedicated: finite(entry?.dedicated), shared: finite(entry?.shared)
});

async function windowsResources(mode, { acePort = 0, ollamaPort = 0, pid = 0, startedAt = '', drive = '', signal } = {}) {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Mode', mode, '-AcePort', String(acePort), '-OllamaPort', String(ollamaPort),
    ...(pid ? ['-RootPid', String(pid)] : []), ...(startedAt ? ['-Started', startedAt] : []),
    ...(drive ? ['-Drive', drive] : [])],
  { windowsHide: true, timeout: mode === 'sample' ? 15000 : 6500, maxBuffer: 256 * 1024, signal });
  return JSON.parse(stdout);
}

export function listenerChain(port, { probe = false, signal } = {}) {
  return windowsResources(probe ? 'probe' : 'owner', { acePort: port, signal });
}

export const windowsProcess = (pid, signal) => windowsResources('process', { pid, signal });
export const reapProcessTree = ({ pid, startedAt }, signal) => windowsResources('reap', { pid, startedAt, signal });
export const localVolume = (drive, signal) => windowsResources('volume', { drive, signal });

async function gpuInfo(acePort, ollamaPort) {
  if (platform() === 'win32') return windowsResources('sample', { acePort, ollamaPort });
  if (platform() === 'darwin') {
    const { stdout } = await exec('system_profiler', ['SPDisplaysDataType', '-json'], { timeout: 5000 });
    return { gpus: JSON.parse(stdout).SPDisplaysDataType.map(gpu => ({ name: gpu.sppci_model, vram: null })) };
  }
  if (platform() === 'linux') {
    const { stdout } = await exec('lspci', ['-mm'], { timeout: 3000 });
    const devices = new Map();
    for (const line of stdout.split('\n')) {
      const match = /^(\S+) "(?:VGA compatible controller|3D controller|Display controller)" "([^"]+)" "([^"]+)"/.exec(line);
      if (match) devices.set(match[1], { name: match[2] + ' ' + match[3], vram: null });
    }
    for (const card of await readdir('/sys/class/drm').catch(() => [])) {
      if (!/^card\d+$/.test(card)) continue;
      const directory = join('/sys/class/drm', card, 'device');
      const event = await readFile(join(directory, 'uevent'), 'utf8').catch(() => '');
      const slot = /PCI_SLOT_NAME=0000:(\S+)/.exec(event)?.[1];
      const gpu = devices.get(slot);
      if (gpu) gpu.vram = Number(await readFile(join(directory, 'mem_info_vram_total'), 'utf8').catch(() => '')) || null;
    }
    return { gpus: [...devices.values()] };
  }
  return {};
}

async function disk(path) {
  for (let dir = path; dir;) {
    try {
      const { bavail, bsize } = await statfs(dir);
      return { path, volumePath: dir, free: bavail * bsize };
    } catch (error) {
      if (error.code !== 'ENOENT') break;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return { path, volumePath: null, free: null };
}

export function createHardware({ sample = gpuInfo } = {}) {
  let pending, cached, adapters = null;
  return async ({ directories, acePort, ollamaPort, refresh = false }) => {
    if (!pending && (refresh || !cached || Date.now() - cached.at >= 4000 ||
        cached.acePort !== acePort || cached.ollamaPort !== ollamaPort)) {
      cached = { acePort, ollamaPort, at: Date.now(), result: {} };
      const current = cached;
      pending = Promise.resolve().then(() => sample(acePort, ollamaPort))
        .then(result => {
          current.result = result || {};
          if (Array.isArray(result?.gpus) && (result.gpus.length || adapters === null)) adapters = result.gpus;
        }, () => {})
        .finally(() => { pending = null; });
    }
    await pending;
    const result = cached.acePort === acePort && cached.ollamaPort === ollamaPort ? cached.result : {};
    return {
      os: [platform(), release(), arch()].join(' '), cpu: cpus()[0]?.model ?? null,
      totalMemory: totalmem(), freeMemory: freemem(), gpus: adapters?.map(gpu => ({
        name: gpu.name, vram: finite(gpu.vram), sharedLimit: finite(gpu.sharedLimit),
        unified: gpu.unified === true || /\bRadeon(?:\(TM\))?\s+8060S\b/i.test(gpu.name || '')
      })) ?? null,
      gpuUsage: { ollama: usage(result.ollama), ace: usage(result.ace) },
      disks: Object.fromEntries(await Promise.all(Object.entries(directories)
        .filter(([, path]) => path).map(async ([engine, path]) => [engine, await disk(path)])))
    };
  };
}
