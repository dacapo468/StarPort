import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../src/workshop/archive.mjs';
import test from 'node:test';
import sharp from 'sharp';
import { Workshop } from '../src/workshop/manager.mjs';
import { PortraitDownloads, PortraitPreviewCache } from '../src/workshop/portrait-previews.mjs';
import { handleWorkshop } from '../src/workshop/http.mjs';
import { publisher } from './fixtures/workshop.mjs';

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'workshop-portrait-preview-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

async function fixture(t) {
  const dataDir = await temp(t);
  const p = publisher();
  const png = await sharp({ create: { width: 400, height: 1800, channels: 4, background: '#44668880' } }).png().toBuffer();
  const portrait = (id, version) => p.release({ id, version, type: 'portrait', source: 'official',
    entry: 'image.png', target: { companion: 'default_chatgpt', default: false } },
  new Map([['image.png', png], ['CHARACTER-ART-LICENSE.md', Buffer.from('Illustration by Fixture.')]]));
  const items = ['portrait-a', 'portrait-b', 'portrait-c'].map(id => portrait(id, '1.0.0'));
  const [item] = items;
  const plugin = p.release({ id: 'latex', source: 'official' });
  const requests = [];
  let gated = false;
  const workshop = new Workshop({ dataDir, root: dataDir, autoRefresh: false, managed: true,
    publicKeys: p.keys, initialCatalog: p.catalog([...items, plugin]), mirror: '',
    fetcher: async (url, { signal }) => {
      const name = url.pathname.split('/').at(-1).slice(0, -4);
      const gate = Promise.withResolvers();
      const onAbort = () => gate.reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      requests.push({ name, signal, release: gate.resolve });
      try {
        if (gated) await gate.promise;
        signal.throwIfAborted();
        const request = [...items, plugin].find(entry => entry.url === url.href);
        return new Response(p.packets.get('/packages/' + request.sha256 + '.zip'));
      } finally { signal.removeEventListener('abort', onAbort); }
    } });
  await workshop.start({ data: { reconcile() {} } });
  t.after(() => workshop.close());
  const api = (id = item.id, input = { sha256: item.sha256 }, local = true, signal) =>
    handleWorkshop({ workshop, path: '/api/workshop/' + id + '/preview', method: 'POST', local, read: () => input, signal });
  const cacheDir = join(dataDir, 'cache', 'portrait-previews');
  const file = entry => join(cacheDir, entry.id + '.' + entry.sha256 + '.webp');
  return { dataDir, p, item, items, plugin, portrait, workshop, requests, api, file, png, gate: () => { gated = true; } };
}

test('large previews validate the trusted item, retain transparency and never install', async t => {
  const { api, item, plugin, dataDir, workshop, requests, png, file } = await fixture(t);
  await assert.rejects(api(item.id, {}, false), { status: 403 });
  await assert.rejects(api(plugin.id, {}), { status: 422 });
  await assert.rejects(api('missing', {}), { status: 404 });
  await assert.rejects(api(item.id, { sha256: 'a'.repeat(64) }), { status: 409 });
  await assert.rejects(api(item.id, { url: 'https://example.com' }), { status: 400 });
  await assert.rejects(workshop.ensure(item.id), { status: 403 });
  assert.deepEqual(requests, []);
  const response = await api();
  const info = await sharp(response.body).metadata();
  assert.equal(response.type, 'image/webp');
  assert.equal(response.noStore, true);
  assert.deepEqual([info.height, info.hasAlpha], [1600, true]);
  assert.deepEqual(workshop.installed(), []);
  assert.equal(workshop.tombstones.size + workshop.downloading.size + workshop.errors.size, 0);
  await assert.rejects(readdir(join(dataDir, 'packages')), { code: 'ENOENT' });
  assert.deepEqual((await api()).body, response.body);
  await workshop.install(item.id);
  assert.equal(requests.length, 1);
  assert.deepEqual((await api()).body, png);
  assert.equal(requests.length, 1);
  await workshop.remove(item.id);
  await assert.rejects(readFile(file(item)), { code: 'ENOENT' });
  await workshop.install(item.id);
  assert.equal(requests.length, 2);
});

test('removal reports failed file cleanup and preserves unrecognized files', async t => {
  const { item, workshop, dataDir } = await fixture(t);
  await workshop.install(item.id);
  const userFile = join(dataDir, 'packages', item.id, item.version, 'local-note.txt');
  await writeFile(userFile, 'keep');
  await assert.rejects(workshop.remove(item.id), /部分本地文件无法清理/);
  assert.equal(await readFile(userFile, 'utf8'), 'keep');
  assert.equal(workshop.get(item.id).installed, false);
  assert.equal(workshop.tombstones.has(item.id), true);
});

test('removal distinguishes a missing declared credit from a missing version directory', async t => {
  const { item, items, workshop, dataDir, png } = await fixture(t);
  const version = row => join(dataDir, 'packages', row.id, row.version);
  await workshop.install(item.id);
  await unlink(join(version(item), 'CHARACTER-ART-LICENSE.md'));
  await assert.rejects(workshop.remove(item.id), /部分本地文件无法清理/);
  assert.deepEqual(await readFile(join(version(item), 'image.png')), png);
  assert.equal(workshop.get(item.id).installed, false);

  const absent = items[1];
  await workshop.install(absent.id);
  await rm(version(absent), { recursive: true });
  await workshop.remove(absent.id);
  assert.equal(workshop.get(absent.id).error, undefined);
});

test('DELETE after restart reports the incomplete cleanup of a delisted signed portrait', async t => {
  const { dataDir, workshop, p, item, items, png } = await fixture(t);
  await workshop.install(item.id);
  await workshop.close();
  const version = join(dataDir, 'packages', item.id, item.version);
  const credit = join(version, 'CHARACTER-ART-LICENSE.md');
  const originalCredit = await readFile(credit);
  await unlink(credit);
  const restart = async () => {
    const next = new Workshop({ dataDir, root: dataDir, autoRefresh: false, managed: true,
      publicKeys: p.keys, initialCatalog: p.catalog(items.slice(1), 2) });
    await next.start({ data: { reconcile() {} } });
    t.after(() => next.close());
    return next;
  };
  const restored = await restart();
  assert.equal(restored.inactive.has(item.id), true);
  const remove = manager => handleWorkshop({ workshop: manager, path: '/api/workshop/' + item.id,
    method: 'DELETE', local: true });
  await assert.rejects(remove(restored), { status: 409 });
  assert.deepEqual(await readFile(join(version, 'image.png')), png);
  assert.equal(restored.get(item.id).installed, false);
  assert.match(restored.get(item.id).error, /部分本地文件无法清理/);
  await restored.close();

  const again = await restart();
  assert.equal(again.tombstones.has(item.id), true);
  assert.equal(again.catalog().items.find(row => row.id === item.id)?.cleanupPending, true);
  await assert.rejects(remove(again), { status: 409 });
  assert.deepEqual(await readFile(join(version, 'image.png')), png);
  await writeFile(credit, originalCredit);
  await remove(again);
  await assert.rejects(readFile(join(version, 'image.png')), { code: 'ENOENT' });
  assert.equal(again.get(item.id), undefined);
});

test('community preview and install reject prohibited image metadata and excessive files alike', async t => {
  const { api, p, png, workshop } = await fixture(t);
  const tagged = await sharp(png).withMetadata().png().toBuffer();
  const make = (id, image, extra = []) => p.release({
    id, type: 'portrait', entry: 'image.png', target: { companion: 'default_chatgpt' }
  }, new Map([['image.png', image], ['CREDITS.md', Buffer.from('Illustration by Fixture.')], ...extra]));
  const taggedItem = make('community-tagged', tagged);
  const excess = make('community-excess', png, [['notes.txt', Buffer.from('Notes')], ['license.txt', Buffer.from('License')]]);
  workshop.sources.get = async item => p.packets.get('/packages/' + item.sha256 + '.zip');
  workshop.useCatalog(p.catalog([taggedItem, excess], 2));
  for (const [item, message] of [[taggedItem, /元数据/], [excess, /过大或缺失/]]) {
    await assert.rejects(api(item.id, { sha256: item.sha256 }), message);
    assert.equal(workshop.get(item.id).status, 'idle');
    await assert.rejects(workshop.install(item.id), message);
    assert.equal(workshop.get(item.id).installed, false);
  }
});

test('close drains slow preview writes and discards canceled output before commit', async t => {
  const { api, item, workshop, file, dataDir } = await fixture(t);
  workshop.useCatalog({ items: [{ ...item, preview: { sha256: 'f'.repeat(64) } }] });
  const trim = workshop.portraitCache.trim.bind(workshop.portraitCache);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  workshop.portraitCache.trim = async (...args) => {
    entered.resolve();
    await resume.promise;
    return trim(...args);
  };
  const preview = assert.rejects(api(), { status: 503 });
  await entered.promise;
  let closed = false;
  const closing = workshop.close().then(() => { closed = true; });
  await setImmediate();
  try {
    assert.equal(closed, false);
    await assert.rejects(handleWorkshop({ workshop, path: '/api/workshop/preview/' + item.id, method: 'GET' }), { status: 503 });
    assert.equal(workshop.previews.size, 0);
    await assert.rejects(readdir(join(dataDir, 'packages')), { code: 'ENOENT' });
  } finally { resume.resolve(); }
  await Promise.all([preview, closing]);
  assert.equal(workshop.portraitRequests.size, 0);
  await assert.rejects(readFile(file(item)), { code: 'ENOENT' });
  await assert.rejects(api(), { status: 503 });
});

test('close waits for a slow thumbnail cache write and prevents its commit', async t => {
  const { workshop, item, png, dataDir } = await fixture(t);
  const bytes = await sharp(png).resize({ height: 300 }).webp().toBuffer();
  const digest = sha256(bytes);
  workshop.useCatalog({ items: [{ ...item, preview: { sha256: digest } }] });
  workshop.sources.get = async () => bytes;
  const open = workshop.storage.open.bind(workshop.storage);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  workshop.storage.open = async (create = true) => {
    const dir = await open(create);
    if (create) {
      entered.resolve();
      await resume.promise;
    }
    return dir;
  };
  const request = assert.rejects(workshop.previewBytes(item.id), { status: 503 });
  await entered.promise;
  let closed = false;
  const closing = workshop.close().then(() => { closed = true; });
  try {
    await setImmediate();
    assert.equal(closed, false);
    await assert.rejects(workshop.previewBytes(item.id), { status: 503 });
  } finally { resume.resolve(); }
  await Promise.all([request, closing]);
  const dir = join(dataDir, 'packages');
  assert.deepEqual(await readdir(dir), []);
  await delay(50);
  assert.deepEqual(await readdir(dir), []);
  assert.equal(workshop.previews.size, 0);
});

test('startup prunes owned temporary files and enforces both disk limits', async t => {
  const dataDir = await temp(t);
  const dir = join(dataDir, 'cache', 'portrait-previews');
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < 23; i++) {
    const file = join(dir, 'portrait-' + i + '.' + 'a'.repeat(64) + '.webp');
    await writeFile(file, i < 19 ? 'preview' : Buffer.alloc(6 * 1024 * 1024));
    await utimes(file, new Date(i * 1000), new Date(i * 1000));
  }
  const temporary = 'portrait-0.' + 'a'.repeat(64) + '.webp.' + 'b'.repeat(36) + '.tmp';
  await writeFile(join(dir, temporary), 'stale');
  await writeFile(join(dir, 'unrelated.tmp'), 'keep');
  const disk = new PortraitPreviewCache(dataDir);
  await disk.restore();
  const names = await readdir(dir);
  assert.equal(names.filter(name => name.endsWith('.webp')).length, 2);
  assert(!names.includes(temporary));
  assert.equal(await readFile(join(dir, 'unrelated.tmp'), 'utf8'), 'keep');
});

test('public source inventory includes Workshop preview code, its imports and tests', async () => {
  const fromRoot = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
  const manifest = new Set((await fromRoot('scripts/release/public-files.txt')).split(/\r?\n/));
  const modules = ['src/workshop/manager.mjs', 'src/workshop/portrait-previews.mjs',
    'tests/workshop-portrait-previews.test.mjs', 'public/workshop-portrait.js'];
  for (const file of modules) {
    assert(manifest.has(file), file);
    for (const match of (await fromRoot(file)).matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+)['"]/g)) {
      const dep = posix.join(posix.dirname(file), match[1]);
      assert(manifest.has(dep), file + ' → ' + dep);
    }
  }
});

async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) await setImmediate();
  assert(check());
}

test('install takes over a preview download, while a rapid A/B/C flip cancels both abandoned downloads', async t => {
  const { api, item, items, workshop, requests, gate } = await fixture(t);
  gate();
  const start = async entry => {
    const controller = new AbortController();
    const result = api(entry.id, { sha256: entry.sha256 }, true, controller.signal);
    result.catch(() => {});
    await until(() => requests.some(call => call.name === entry.id));
    return { controller, result };
  };
  const a = await start(item);
  a.controller.abort();
  await assert.rejects(a.result, { status: 503 });
  const b = await start(items[1]);
  b.controller.abort();
  await assert.rejects(b.result, { status: 503 });
  const c = await start(items[2]);
  const installed = workshop.install(items[2].id);
  await until(() => workshop.downloading.has(items[2].id));
  c.controller.abort();
  await assert.rejects(c.result, { status: 503 });
  assert.deepEqual(requests.map(request => request.signal.aborted), [true, true, false]);
  requests[2].release();
  await installed;
  assert.equal(requests.length, 3);
  assert.deepEqual(workshop.installed().map(row => row.id), [items[2].id]);
});

test('a catalog change invalidates cached previews and ZIPs, and failed writes still return the preview', async t => {
  const { api, item, items, workshop, requests, file, portrait, p } = await fixture(t);
  // A directory at the destination makes the atomic cache write fail.
  await mkdir(file(item), { recursive: true });
  const one = await api();
  assert.equal(one.type, 'image/webp');
  await rm(file(item), { recursive: true });
  assert.deepEqual((await api()).body, one.body);
  assert.equal(requests.length, 1);
  await writeFile(file(item), 'corrupt');
  assert.deepEqual((await api()).body, one.body);
  assert((await readFile(file(item))).length > 64);
  const update = portrait(item.id, '1.1.0');
  workshop.useCatalog(p.catalog([update, ...items.slice(1)], 2));
  await workshop.portraitCache.queue;
  await assert.rejects(readFile(file(item)), { code: 'ENOENT' });
  assert(!workshop.portraitDownloads.has(item));
  await assert.rejects(api(), { status: 409 });
});

test('disk LRU enforces both bounds and ignores neighboring files and directory links', async t => {
  const dataDir = await temp(t);
  const disk = new PortraitPreviewCache(dataDir);
  const id = i => ({ id: 'portrait-' + i, sha256: 'c'.repeat(64) });
  const dir = join(dataDir, 'cache', 'portrait-previews');
  const path = entry => join(dir, entry.id + '.' + entry.sha256 + '.webp');
  const write = (i, bytes = Buffer.from('preview')) => disk.write(id(i), bytes, () => true);
  for (let i = 0; i < 20; i++) {
    await write(i);
    await utimes(path(id(i)), new Date(i * 1000), new Date(i * 1000));
  }
  await writeFile(join(dir, 'user.webp'), 'owned by user');
  assert((await disk.read(id(0))).length);
  await write(20);
  assert(await disk.read(id(0)));
  assert.equal(await disk.read(id(1)), undefined);
  assert.equal((await readdir(dir)).length, 21);
  for (const i of [21, 22, 23]) await write(i, Buffer.alloc(6 * 1024 * 1024));
  assert.equal(await disk.read(id(21)), undefined);
  assert(await disk.read(id(22)));
  assert.equal(await readFile(join(dir, 'user.webp'), 'utf8'), 'owned by user');
  const target = join(dataDir, 'target');
  await mkdir(target);
  await rm(dir, { recursive: true });
  await symlink(target, dir, process.platform === 'win32' ? 'junction' : 'dir');
  await write(24);
  assert.deepEqual(await readdir(target), []);
  assert.equal(await disk.read(id(24)), undefined);
});

test('memory ZIP LRU refreshes hits and limits both bytes and entries', async () => {
  const calls = [];
  const downloads = new PortraitDownloads(async item => {
    calls.push(item.id);
    return Buffer.alloc(item.bytes);
  }, () => true);
  const one = (id, MiB = 1) => ({ id, sha256: 'a'.repeat(64), bytes: MiB * 1048576 });
  for (const id of ['a', 'b', 'c', 'a', 'd']) await downloads.take(one(id));
  assert.deepEqual(calls, ['a', 'b', 'c', 'd']);
  assert(!downloads.has(one('b')));
  await downloads.take(one('e', 7));
  assert(!downloads.has(one('a')));
  assert(downloads.has(one('d')) && downloads.has(one('e')));
  downloads.invalidate();
  assert(!downloads.has(one('e')));
});
