import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, realpath, rename, readdir, rmdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { sources, version } from './sources.mjs';
import { downloadDetails, proxyFetch } from '../net-proxy.mjs';

const execute = promisify(execFile);
const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
const normalized = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
const missing = e => e?.code === 'ENOENT';
const invalid = () => Object.assign(Error('voice_integrity'), { code: 'voice_integrity' });

async function regular(path, directory = false) {
  const s = await lstat(path);
  if (s.isSymbolicLink() || !(directory ? s.isDirectory() : s.isFile() && s.nlink === 1) ||
      normalized(await realpath(path)) !== normalized(path)) throw invalid();
  return s;
}

async function hash(path, signal) {
  const h = createHash('sha256');
  for await (const bytes of createReadStream(path, { signal })) h.update(bytes);
  return h.digest('hex');
}

async function download(source, { fetcher, local, signal, setProxy }) {
  if (local && isAbsolute(local) && !/^[\\/]{2}/.test(local)) {
    const path = join(local, source.name);
    try {
      if ((await regular(path)).size !== source.bytes) throw invalid();
      setProxy('offline');
      return createReadStream(path, { signal });
    } catch (e) { if (!missing(e)) throw e; }
  }
  let url = new URL(source.url);
  for (let hop = 0; hop < 4; hop++) {
    const r = await fetcher(url, { signal, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', refreshProxy: hop === 0 });
    setProxy(downloadDetails({ proxy: r.proxy }).proxy);
    if (r.status === 200 && r.body && (!r.headers.has('content-length') ||
      Number(r.headers.get('content-length')) === source.bytes)) return r.body;
    await r.body?.cancel();
    const path = r.headers.get('location');
    if (!path || ![301, 302, 303, 307, 308].includes(r.status)) break;
    const next = new URL(path, url);
    if (next.protocol !== 'https:' || next.port || next.username || next.password ||
        !(next.origin === url.origin || (url.hostname === 'github.com' &&
        ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname)))) break;
    url = next;
  }
  throw Object.assign(Error('voice_download'), { reason: 'http' });
}

// The two compressed archives are pinned before tar sees any bytes. Extract only named files
// into a new directory. No scripts, Python code, samples or JS packages enter the runtime.
async function stage(source, destination, dir, options) {
  const stalled = new AbortController();
  const signal = AbortSignal.any([options.signal, stalled.signal, AbortSignal.timeout(1800000)]);
  const timer = setTimeout(() => stalled.abort(new DOMException('Download idle', 'TimeoutError')), 30000);
  timer.unref();
  const archive = join(dir, source.name);
  let received = 0;
  const h = createHash('sha256');
  try {
    const stream = await download(source, { ...options, signal });
    await pipeline(stream, async function* (chunks) {
      for await (const chunk of chunks) {
        if ((received += chunk.length) > source.bytes) throw invalid();
        timer.refresh();
        options.progress(received);
        h.update(chunk);
        yield chunk;
      }
    }, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
  } catch (error) {
    if (!options.signal.aborted && signal.reason?.name === 'TimeoutError') throw Object.assign(Error('voice_download'), { reason: 'timeout' });
    throw error;
  } finally { clearTimeout(timer); }
  if (received !== source.bytes || h.digest('hex') !== source.digest) throw invalid();
  options.unpacking();
  const paths = Object.keys(source.files).map(name => source.folder + '/' + name);
  await execute(tar, ['-xf', archive, '-C', destination, '--strip-components', '1', ...paths],
    { signal: options.signal, timeout: 180000, windowsHide: true, env: { ...process.env, TAR_OPTIONS: '' } });
  await unlink(archive);
}

export function voiceAssets(root, { archives = sources(), fetcher = proxyFetch, local = process.env.STARPORT_VOICE_ARCHIVES } = {}) {
  const dir = join(root, 'x-asr-480-v' + version);
  const files = Object.assign({}, ...archives.map(item => item.files));
  const total = archives.reduce((n, entry) => n + entry.bytes, 0);
  let job, task, progress = {}, closing = false;

  async function verify(path, full, signal) {
    if (!archives.length) throw Error('voice_platform');
    await regular(path, true);
    if ((await readdir(path)).some(name => !Object.hasOwn(files, name))) throw invalid();
    for (const [name, [size, digest]] of Object.entries(files)) {
      const file = join(path, name);
      if ((await regular(file)).size !== size || full && await hash(file, signal) !== digest) throw invalid();
    }
    return path;
  }
  async function removeFiles(path, names) {
    try { await regular(path, true); } catch (e) { if (missing(e)) return; throw e; }
    for (const name of await readdir(path)) {
      if (!names.includes(name)) throw invalid();
      await regular(join(path, name));
    }
    for (const name of names) {
      try { await unlink(join(path, name)); } catch (e) { if (!missing(e)) throw e; }
    }
    await rmdir(path);
  }
  async function install(signal) {
    if (!archives.length) throw Error('voice_platform');
    await mkdir(root, { recursive: true, mode: 0o700 });
    await regular(root, true);
    try { await verify(dir, true, signal); return; }
    catch (e) { if (!missing(e) && e.code !== 'voice_integrity') throw e; }
    const temp = await mkdtemp(join(root, 'staging-'));
    const next = join(temp, 'verified');
    try {
      await mkdir(next, { mode: 0o700 });
      let base = 0;
      for (const [index, source] of archives.entries()) {
        progress = { phase: 'download', component: index === 0 ? 'runtime' : 'model', received: base };
        await stage(source, next, temp, { signal, fetcher, local,
          progress: n => { progress.received = base + n; },
          setProxy: proxy => { progress.proxy = proxy; },
          unpacking: () => { progress.phase = 'unpack'; } });
        base += source.bytes;
      }
      progress.phase = 'verify';
      await verify(next, true, signal);
      signal.throwIfAborted();
      // Keep the previous copy until the replacement has passed every hash.
      await removeFiles(dir, Object.keys(files));
      await rename(next, dir);
    } finally {
      await removeFiles(next, Object.keys(files));
      await removeFiles(temp, archives.map(a => a.name));
    }
  }
  return {
    get busy() { return !!task; },
    async status() {
      const snapshot = { supported: !!total, total, archives: archives.map(item => item.name), ...progress };
      if (task || !total) return { ...snapshot, ready: false };
      try { await verify(dir, false); return { ...snapshot, ready: true }; }
      catch (error) { return { ...snapshot, ready: false, ...(missing(error) ? {} : { error: 'voice_integrity' }) }; }
    },
    start() {
      if (task || closing) return;
      job = new AbortController();
      progress = { phase: 'verify', received: 0 };
      task = install(job.signal).then(() => { progress = {}; }, e => {
        const integrity = e?.code === 'voice_integrity';
        progress = job.signal.aborted ? {} : {
          error: integrity ? 'voice_integrity' : 'voice_download',
          ...downloadDetails(e, integrity ? 'integrity' : 'network', progress.proxy)
        };
      }).finally(() => { task = job = null; });
    },
    wait: () => task,
    verified: signal => verify(dir, true, signal),
    async cancel() { job?.abort(); await task; },
    async remove() {
      if (task) throw Error('voice_busy');
      task = removeFiles(dir, Object.keys(files));
      try { await task; progress = {}; } finally { task = null; }
    },
    async close() { closing = true; job?.abort(); await task?.catch(() => {}); },
  };
}
