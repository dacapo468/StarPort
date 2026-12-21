import { fork } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { voiceAssets } from './assets.mjs';

const workerPath = new URL('./worker.mjs', import.meta.url);
const failed = () => Error('voice_engine');

function launch(dir, key, { spawn = fork, timeoutMs = 45000 } = {}) {
  const system = process.env.SystemRoot;
  const env = {
    ...(system && { SystemRoot: system, WINDIR: system }),
    ...(process.platform === 'linux' && { LD_LIBRARY_PATH: dir }),
    ...(process.platform === 'darwin' && { DYLD_LIBRARY_PATH: dir }),
  };
  const child = spawn(workerPath, [], { cwd: dir, execArgv: [], serialization: 'advanced',
    env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  let seq = 0, pending, stopped = false;
  function stop() {
    if (!stopped) {
      stopped = true;
      child.kill();
      pending?.reject(failed());
      pending = null;
    }
  }
  child.on('message', message => {
    if (!pending || message?.seq !== pending.seq || typeof message.text !== 'string') { stop(); return; }
    pending.resolve(message.text);
    pending = null;
  });
  child.on('exit', stop);
  child.on('error', stop);
  async function ask(op, payload) {
    if (stopped || pending) throw failed();
    const timer = setTimeout(stop, timeoutMs);
    try {
      return await new Promise((resolve, reject) => {
        pending = { seq: ++seq, resolve, reject };
        child.send({ op, seq, ...payload }, error => { if (error) stop(); });
      });
    } finally { clearTimeout(timer); }
  }
  return { key, ask, stop, get alive() { return !stopped; } };
}

export function localSpeech(root, { verifyPackage, idleMs = 90000, assets = voiceAssets(root), ...options } = {}) {
  let worker, active, idle, closed = false;
  function release() {
    clearTimeout(idle);
    worker?.stop();
    worker = null;
  }
  function cancel() {
    const session = active;
    active = null;
    session?.abort();
    release();
  }
  return {
    assets,
    get loaded() { return worker?.alive === true; },
    async start(words) {
      if (active || closed) throw failed();
      const session = active = new AbortController();
      clearTimeout(idle);
      const key = JSON.stringify(words);
      const file = join(root, 'vocab-' + randomUUID() + '.txt');
      try {
        if (!worker?.alive || worker.key !== key) {
          release();
          await verifyPackage?.();
          const dir = await assets.verified(session.signal);
          session.signal.throwIfAborted();
          worker = launch(dir, key, options);
          await worker.ask('start', { words, dir, file });
        } else await worker.ask('start');
        session.signal.throwIfAborted();
      } catch (error) {
        if (session === active) cancel();
        throw error;
      } finally { await unlink(file).catch(() => {}); }
    },
    async push(audio) {
      if (!active || !worker) throw failed();
      return worker.ask('audio', { audio });
    },
    async finish() {
      if (!active || !worker) throw failed();
      const session = active;
      const text = await worker.ask('finish');
      session.signal.throwIfAborted();
      active = null;
      idle = setTimeout(release, idleMs);
      idle.unref();
      return text;
    },
    cancel,
    async close() { closed = true; cancel(); await assets.close(); },
  };
}
