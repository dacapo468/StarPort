import { lstat, readdir, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, directory, regularFile } from './storage.mjs';
import { bounds, check, failure, sha256 } from './archive.mjs';

const MiB = 1024 * 1024;
export const portraitPreviewLimits = { ...bounds, zip: 8 * MiB, expanded: 16 * MiB, file: 14 * MiB, count: 8 };
const filename = /^([a-z0-9][a-z0-9-]{0,40})\.([a-f0-9]{64})\.webp(?:\.[a-f0-9-]{36}\.tmp)?$/;
const diskBytes = 16 * MiB;
const diskCount = 20;
const zipBytes = 8 * MiB;
const zipCount = 3;
const keyFor = item => item.id + '.' + item.sha256;

export class PortraitPreviewCache {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.queue = Promise.resolve();
  }

  run(operation, create = false, valid = () => true) {
    const next = this.queue.then(async () => {
      if (!valid()) return;
      const parent = await directory(this.dataDir, 'cache', create);
      if (!valid()) return;
      return operation(await directory(parent, 'portrait-previews', create));
    }).catch(() => undefined);
    this.queue = next;
    return next;
  }

  read(item) {
    return this.run(async dir => {
      const name = keyFor(item) + '.webp';
      try {
        const contents = await regularFile(dir, name, diskBytes);
        const bytes = contents.subarray(64);
        check(bytes.length && sha256(bytes) === contents.subarray(0, 64).toString('ascii'));
        const now = new Date();
        await utimes(join(dir, name), now, now).catch(() => {});
        return bytes;
      } catch {
        await unlink(join(dir, name)).catch(() => {});
      }
    });
  }

  write(item, bytes, valid) {
    const contents = Buffer.concat([Buffer.from(sha256(bytes)), bytes]);
    if (contents.length > diskBytes) return;
    return this.run(async dir => {
      if (!valid()) return;
      const name = keyFor(item) + '.webp';
      await this.trim(dir, name, contents.length);
      if (valid()) await atomicWrite(join(dir, name), contents, valid);
    }, true, valid);
  }

  restore() {
    return this.run(dir => this.trim(dir));
  }

  async trim(dir, replacement, bytes = 0) {
    const entries = [];
    let used = bytes;
    for (const file of await readdir(dir)) {
      if (!filename.test(file) || file === replacement) continue;
      const path = join(dir, file);
      const info = await lstat(path);
      if (info.isDirectory()) continue;
      if (!info.isFile() || file.endsWith('.tmp')) {
        await unlink(path);
        continue;
      }
      used += info.size;
      entries.push({ path, size: info.size, time: info.mtimeMs });
    }
    entries.sort((a, b) => a.time - b.time);
    const limit = replacement ? diskCount - 1 : diskCount;
    while (used > diskBytes || entries.length > limit) {
      const entry = entries.shift();
      await unlink(entry.path);
      used -= entry.size;
    }
  }

  remove(ids) {
    return this.run(async dir => {
      const files = await readdir(dir);
      await Promise.all(files.filter(file => ids.has(filename.exec(file)?.[1]))
        .map(file => unlink(join(dir, file)).catch(() => {})));
    });
  }
}

export class PortraitDownloads {
  #pending = new Map();
  #jobs = new Set();
  #cache = new Map();
  #used = 0;

  constructor(download, current) {
    this.download = download;
    this.current = current;
  }

  take(item, { preview = false, signal } = {}) {
    signal?.throwIfAborted();
    const key = keyFor(item);
    const cached = this.#cache.get(key);
    if (cached) {
      this.#cache.delete(key);
      this.#cache.set(key, cached);
      return Promise.resolve(cached);
    }
    let task = this.#pending.get(key);
    if (!task) {
      const controller = new AbortController();
      task = { controller, consumers: new Set(), install: false };
      const active = task;
      this.#pending.set(key, task);
      task.promise = Promise.resolve().then(() => this.download(item, controller.signal)).then(bytes => {
        if (this.#pending.get(key) === active && !controller.signal.aborted && this.current(item) && bytes.length <= zipBytes) {
          this.#cache.set(key, bytes);
          this.#used += bytes.length;
          while (this.#used > zipBytes || this.#cache.size > zipCount) this.#drop(this.#cache.keys().next().value);
        }
        return bytes;
      }).finally(() => {
        this.#jobs.delete(task.promise);
        if (this.#pending.get(key) === active) this.#pending.delete(key);
      });
      this.#jobs.add(task.promise);
    }
    if (!preview) task.install = true;
    return this.#subscribe(key, task, signal);
  }

  has(item) {
    const key = keyFor(item);
    return this.#cache.has(key) || this.#pending.has(key);
  }

  #subscribe(key, task, signal) {
    const consumer = {};
    task.consumers.add(consumer);
    return new Promise((resolve, reject) => {
      const cancel = () => {
        task.consumers.delete(consumer);
        if (!task.consumers.size && !task.install && this.#pending.get(key) === task) {
          this.#pending.delete(key);
          task.controller.abort();
        }
        reject(failure('工坊预览已取消或超时', 503));
      };
      signal?.addEventListener('abort', cancel, { once: true });
      task.promise.then(resolve, reject).finally(() => {
        signal?.removeEventListener('abort', cancel);
        task.consumers.delete(consumer);
      });
    });
  }

  #drop(key) {
    this.#used -= this.#cache.get(key).length;
    this.#cache.delete(key);
  }

  invalidate(ids) {
    const affected = key => !ids || ids.has(key.split('.')[0]);
    for (const key of this.#cache.keys()) if (affected(key)) this.#drop(key);
    for (const [key, task] of this.#pending) {
      if (!affected(key)) continue;
      this.#pending.delete(key);
      // An existing install owns its request and validates again at commit.
      if (!task.install || !ids) task.controller.abort();
    }
  }

  async drained() {
    while (this.#jobs.size) await Promise.allSettled(this.#jobs);
  }
}
