import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { assetImageUrls, loadAssetImage } from '../public/world/engine/asset-images.js';
import { createAssetQueue } from '../public/world/engine/asset-queue.js';
import { createStaticCache } from '../src/static-cache.mjs';
import { requestLifetime, untilAbort } from '../public/world/shell/request-lifetime.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('asset URLs carry separate revisions and a corrupt WebP falls back to PNG once', async t => {
  const entry = { file: 'sprite.png', webp: 'sprite.webp', pngVersion: 'png2', webpVersion: 'webp3' };
  assert.deepEqual(assetImageUrls(entry), ['/world/assets/sprite.webp?v=webp3', '/world/assets/sprite.png?v=png2']);
  assert.deepEqual(assetImageUrls(entry, false), ['/world/assets/sprite.png?v=png2']);
  assert.deepEqual(assetImageUrls({ ...entry, file: '../sprite.png' }), []);
  const seen = [];
  t.after(() => { delete globalThis.Image; });
  globalThis.Image = class {
    width = 1;
    set src(url) {
      if (!url.startsWith('data:')) seen.push(url);
      this.url = url;
      queueMicrotask(() => this.onload?.());
    }
    removeAttribute() {}
    async decode() {
      if (this.url.includes('.webp')) throw new Error('Bad WebP');
    }
  };
  const { signal } = new AbortController();
  const image = await loadAssetImage(entry, signal);
  assert.equal(image.url, '/world/assets/sprite.png?v=png2');
  assert.deepEqual(seen, assetImageUrls(entry));
});

test('room asset queue deduplicates, promotes, and discards a superseded room through A → B → A', async () => {
  const started = [];
  const committed = [];
  const queue = createAssetQueue({ concurrency: 2, backgroundConcurrency: 1,
    decode({ id }, signal) {
      const completion = Promise.withResolvers();
      started.push({ id, signal, ...completion });
      return completion.promise;
    },
    commit: ({ id }, image) => committed.push([id, image]),
  });
  const [a, b, rig] = ['a', 'b', 'rig'].map(id => ({ id }));
  const first = queue.load([a]);
  const duplicate = queue.load([a]);
  const detail = queue.load([rig], 0);
  queue.retain(new Set(['b']));
  const other = queue.load([b]);
  queue.retain(new Set(['a']));
  const returned = queue.load([a]);
  assert.deepEqual(started.map(job => job.id), ['a', 'rig']);
  assert.ok(started.every(job => job.signal.aborted));
  started[0].resolve('obsolete');
  started[1].resolve('unused');
  assert.deepEqual(await first, [false]);
  assert.deepEqual(await duplicate, [false]);
  assert.deepEqual(await detail, [false]);
  assert.deepEqual(await other, [false]);
  assert.deepEqual(started.map(job => job.id), ['a', 'rig', 'a']);
  started[2].resolve('current');
  assert.deepEqual(await returned, [true]);
  assert.deepEqual(committed, [['a', 'current']]);
  assert.deepEqual(await queue.load([a]), [true]);
  assert.equal(started.length, 3);
});

test('static cache shares file reads and invalidates a changed asset', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'world-static-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'script.js');
  const load = createStaticCache();
  await writeFile(file, 'original');
  const info = await stat(file);
  const [first, second] = await Promise.all([load(file, info), load(file, info)]);
  assert.equal(first, second);
  await writeFile(file, 'replacement');
  const changed = await load(file, await stat(file));
  assert.notEqual(changed.digest, first.digest);
  assert.equal(changed.bytes.toString(), 'replacement');
});

test('overwriting equal-length bytes with the same mtime invalidates the cache', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'world-static-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'script.js');
  const read = createStaticCache();
  const fixedTime = new Date('2024-01-01T00:00:00Z');
  await writeFile(file, 'before');
  await utimes(file, fixedTime, fixedTime);
  const firstInfo = await stat(file);
  const first = await read(file, firstInfo);
  await new Promise(resolve => setTimeout(resolve, 25));
  await writeFile(file, 'latest');
  await utimes(file, fixedTime, fixedTime);
  const nextInfo = await stat(file);
  assert.equal(nextInfo.mtimeMs, firstInfo.mtimeMs);
  assert.equal(nextInfo.size, firstInfo.size);
  const next = await read(file, nextInfo);
  assert.equal(next.bytes.toString(), 'latest');
  assert.notEqual(next.digest, first.digest);
});

test('a stalled transparent WebP probe releases image delivery to PNG', async t => {
  const { supportsWebp } = await import('../public/world/engine/asset-images.js?probe-timeout');
  let sample;
  globalThis.Image = class {
    set src(url) { sample = url; }
  };
  t.after(() => { delete globalThis.Image; });
  const result = supportsWebp();
  assert.equal(result, supportsWebp());
  // The VP8L image header sets its alpha-is-used bit.
  const bytes = Buffer.from(sample.split(',')[1], 'base64');
  assert.match(bytes.toString('ascii', 8, 16), /^WEBPVP8L$/);
  assert.ok(bytes[24] & 0x10);
  assert.equal(await result, false);
});

test('startup cancellation and deadlines release a request even if its body ignores abort', async () => {
  const parent = new AbortController();
  const attempt = requestLifetime(1000, parent.signal);
  const lateBody = Promise.withResolvers();
  const pending = untilAbort(attempt.signal, () => lateBody.promise);
  parent.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  lateBody.resolve('obsolete manifest');
  const retry = requestLifetime(100);
  try {
    assert.equal(await untilAbort(retry.signal, async () => 'new manifest'), 'new manifest');
  } finally {
    retry.dispose();
    attempt.dispose();
  }
  const stalled = requestLifetime(10);
  await assert.rejects(untilAbort(stalled.signal, () => new Promise(() => {})), { name: 'TimeoutError' });
  stalled.dispose();
});

test('missing room assets deduplicate retries with bounded backoff and clear failure on recovery', async () => {
  let clock = 0, starts = 0, online = false;
  const assets = new Map();
  const queue = createAssetQueue({
    now: () => clock,
    async decode() {
      starts++;
      if (!online) throw new Error('offline');
      return 'decoded';
    },
    commit: (entry, image) => assets.set(entry.id, image),
  });
  const book = { id: 'bookshelf' }, pose = { id: 'protagonist_sit' };
  for (const delay of [600, 1200, 2400, 0]) {
    assert.deepEqual(await queue.load([book, pose]), [false, false]);
    assert.deepEqual(await queue.load([book, pose]), [false, false]);
    assert.equal(queue.retryIn(pose.id, { automatic: true }), delay || null);
    clock += delay;
  }
  assert.equal(starts, 8);
  online = true;
  queue.resumeRetries();
  clock += queue.retryIn(book.id, { automatic: true });
  assert.deepEqual(await Promise.all([queue.load([book, pose]), queue.load([pose], 2)]),
    [[true, true], [true]]);
  assert.equal(starts, 10);
  assert.equal(assets.get(book.id), 'decoded');
  assert.equal(assets.get(pose.id), 'decoded');
  assert.equal(queue.retryIn(pose.id), null);
});
