import test from 'node:test';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import { runInNewContext } from 'node:vm';
import fs, { mkdtemp, readFile, readdir, rename, rm, symlink, unlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import sharp from 'sharp';
import { Store } from '../src/storage.mjs';
import { createHub } from '../src/server.mjs';
import { engine } from '../src/themes/engine.mjs';
import { cleanImage } from '../src/themes/images.mjs';
import { Themes } from '../src/themes/store.mjs';
import { importThemePack, themeLimit } from '../src/themes/pack.mjs';
import { finishTheme, themeRequest, describeTheme, themeText } from '../src/themes/turn.mjs';
import { verifyVideo } from '../src/themes/video.mjs';
import { verifyImage } from '../src/workshop/data.mjs';
import { packZip, unpackZip } from '../src/workshop/archive.mjs';
import { makeManifest, verifyCatalog } from '../src/workshop/format.mjs';
import { assertCatalogEngine, catalogEngine, legacyEntries, readSeed, validateCatalogEdition } from '../src/workshop/catalog-version.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { WorkshopSources, mirrorName } from '../src/workshop/sources.mjs';
import { prepareMirror } from '../scripts/workshop/mirror.mjs';
import { publisher } from './fixtures/workshop.mjs';
import { mp4, webm } from './fixtures/theme-video.mjs';
import { mkdir, writeFile } from 'node:fs/promises';

async function temporary(t, close) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-custom-themes-'));
  t.after(async () => {
    await close?.();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  return dir;
}
const geo = { x: 40, y: 55, blur: 2 };
const picture = (background = '#a8c8dd', width = 96, height = 64) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const fence = String.fromCharCode(96).repeat(3);
function block(theme) { return 'Readable reply.\n\n' + fence + 'starport-theme\n' + JSON.stringify(theme) + '\n' + fence; }

test('server-required theme selection does not write an offline cache', async () => {
  const meta = { content: '' }, values = new Map();
  const context = {
    document: { documentElement: { dataset: {} }, querySelector: name => name.includes('hub-token') ? meta : null,
      querySelectorAll: () => [], addEventListener() {} },
    localStorage: { getItem: name => values.get(name), setItem: (name, value) => values.set(name, value),
      removeItem: name => values.delete(name) },
    window: { addEventListener() {} }
  };
  runInNewContext(await readFile(new URL('../public/theme.js', import.meta.url), 'utf8'), context);
  assert.equal(await context.StarportTheme.set('light', { requireServer: true }), false);
  meta.content = 'test-token';
  assert.equal(await context.StarportTheme.set('light', { requireServer: true }), false);
  assert.equal(values.has('starport-theme'), false);
  assert.equal(await context.StarportTheme.set('light'), true);
  assert.equal(values.get('starport-theme'), 'light');
});

test('theme schema is closed and semantic tokens pass contrast at palette extremes', () => {
  for (const base of ['dark', 'light']) for (const color of ['#000000', '#ffffff', '#808080', '#ff00ff', '#00ff00', '#0000ff']) {
    for (const alternate of [false, true]) {
      const config = { ...engine.sample(), base, colors: Object.fromEntries(engine.keys.map((key, i) =>
        [key, alternate && i % 2 ? '#000000' : color])) };
      const { vars } = engine.resolve(config);
      assert.ok(Object.keys(vars).length >= 85);
      const get = name => vars['--' + name];
      const check = (fg, bg, ratio = 4.5) => {
        const c = engine.contrast(get(fg), get(bg));
        assert.ok(c >= ratio, [base, color, fg, bg, c].join(' '));
      };
      for (const surface of ['surface-main', 'surface-rail', 'surface-popover', 'surface-control', 'surface-input']) {
        for (const ink of ['ink', 'muted', 'faint', 'ink-link', 'accent']) check(ink, surface);
        check('border-focus', surface, 3);
      }
      for (const [fg, bg] of [
        ['action-primary-ink', 'action-primary-fill'], ['action-primary-ink', 'action-primary-hover'],
        ['accent-ink', 'accent'], ['ink-selection', 'surface-selection'],
        ['code-inline-ink', 'code-inline-surface'], ['code-pre-ink', 'code-block-surface'],
        ['ink-danger', 'surface-danger'], ['ink-warning', 'surface-busy'], ['ink-success', 'surface-success']
      ]) check(fg, bg);
      for (const text of ['ink', 'muted']) for (const wall of ['#ffffff', '#000000', '#ff00ff']) {
        const composition = engine.mix(get('surface-main'), wall, +get('custom-wallpaper-opacity'));
        assert.ok(engine.contrast(get(text), composition) >= 4.5);
      }
      assert.ok(+get('workbench-wallpaper-chat-opacity') <= .28);
    }
  }
  const none = { ...engine.sample(), wallpaper: { kind: 'none' } };
  assert.equal(engine.resolve(none).vars['--workbench-wallpaper'], 'none');
  for (const changes of [{ css: 'body{}' }, { description: 'https://example.org/file' }, { shade: .1 },
    { wallpaper: { ...geo, kind: 'image', asset: '../cover.webp' } }, { wallpaper: { ...geo, kind: 'image', asset: 'f'.repeat(64) + '.mp4' } },
    { wallpaper: { kind: 'animated', effect: 'random-script', blur: 50 } }]) {
    assert.equal(engine.validate({ ...none, ...changes }), null);
  }
});

test('static upload strips metadata and uses deterministic gray, ink and saturated palette fallbacks', async () => {
  for (const background of ['#000000', '#ffffff', '#808080', '#ff00ff', '#5092ba']) {
    const source = await sharp(await picture(background)).withExif({ IFD0: { Artist: 'local-only' } }).jpeg().toBuffer();
    const first = await cleanImage(source), second = await cleanImage(source);
    assert.deepEqual(first, second);
    assert.equal((await sharp(first.clean).metadata()).exif, undefined);
    assert.deepEqual(await verifyImage('picture.webp', first.clean), { width: 96, height: 64 });
    const format = engine.validate({ ...engine.sample(), base: first.colors.base, colors: first.colors.colors });
    assert.ok(format);
    assert.notEqual(first.colors.colors.accent, '#ff00ff');
  }
  const wide = await sharp({ create: { width: 4097, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
  await assert.rejects(cleanImage(wide), { status: 422 });
  await assert.rejects(cleanImage(Buffer.from('not an image')), { status: 422 });
});

test('supported MP4 and WebM are deeply checked', () => {
  verifyVideo(mp4, 'mp4');
  verifyVideo(webm, 'webm');
  for (const [bytes, extension] of [[mp4.subarray(0, 15), 'mp4'], [webm.subarray(0, 60), 'webm'], [mp4, 'webm']]) {
    assert.throws(() => verifyVideo(bytes, extension), { status: 422 });
  }
  for (const table of ['stsz', 'stsc']) {
    const missing = Buffer.from(mp4);
    const offset = missing.indexOf(table);
    assert.ok(offset > 0);
    missing.write('free', offset);
    assert.throws(() => verifyVideo(missing, 'mp4'), { status: 422 });
  }
  const invalidMapping = Buffer.from(mp4);
  invalidMapping.writeUInt32BE(2, invalidMapping.indexOf('stsc') + 12);
  assert.throws(() => verifyVideo(invalidMapping, 'mp4'), { status: 422 });
  const invalidSize = Buffer.from(mp4);
  invalidSize.writeUInt32BE(mp4.length, invalidSize.indexOf('stsz') + 16);
  assert.throws(() => verifyVideo(invalidSize, 'mp4'), { status: 422 });
  const external = Buffer.from(mp4);
  external.writeUInt32BE(0, external.indexOf('url ') + 4);
  assert.throws(() => verifyVideo(external, 'mp4'), { status: 422 });
  const width = Buffer.from(mp4);
  width.writeUInt16BE(3841, width.indexOf('avc1', width.indexOf('stsd')) + 28);
  assert.throws(() => verifyVideo(width, 'mp4'), { status: 422 });
  const duration = Buffer.from(webm);
  const position = duration.indexOf(Buffer.from([0x44, 0x89, 0x88]));
  assert.notEqual(position, -1);
  duration.writeDoubleBE(61000, position + 3);
  assert.throws(() => verifyVideo(duration, 'webm'), { status: 422 });
});

test('local API persists revisions, isolates unsigned ZIP, and serves registered media with bounded ranges', async t => {
  let hub;
  const dataDir = await temporary(t, () => hub?.close());
  hub = createHub({ port: 0, mobilePort: 0, dataDir, muteAlerts: true, workshopOptions: { managed: false, autoRefresh: false } });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  const req = (path, method = 'GET', data, headers = {}) => fetch(origin + '/api/themes' + path, {
    method, headers: { 'X-Hub-Token': hub.token, ...headers },
    signal: AbortSignal.timeout(8000), body: data && (Buffer.isBuffer(data) ? data : JSON.stringify(data))
  });
  const read = async (...args) => {
    const response = await req(...args);
    assert.ok(response.ok, 'theme endpoint ' + args[0] + ': ' + response.status);
    return response.json();
  };
  for (const [endpoint, method] of [['', 'PUT'], ['/export', 'POST']]) {
    const fixed = await req(endpoint, method, { padding: 'x'.repeat(engine.limits.configBytes - Buffer.byteLength('{"padding":""}') + 1) });
    assert.equal(fixed.status, 413, await fixed.text());
    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.alloc(engine.limits.configBytes / 2, 32));
        controller.enqueue(Buffer.alloc(engine.limits.configBytes / 2, 32));
        controller.enqueue(Buffer.from(' '));
        controller.close();
      }
    });
    const chunked = await fetch(origin + '/api/themes' + endpoint, {
      method, duplex: 'half', body: chunks,
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000)
    });
    assert.equal(chunked.status, 413, await chunked.text());
  }
  const media = await read('/media?type=image', 'POST', await picture());
  assert.equal((await req('/media?type=mp4', 'POST', mp4)).status, 422);
  const video = await read('/media?type=mp4&poster=' + media.id, 'POST', mp4);
  const path = '/media/' + video.id;
  const head = await req(path, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(mp4.length));
  assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const GET = await req(path);
  assert.equal(GET.status, 200);
  assert.deepEqual(Buffer.from(await GET.arrayBuffer()), mp4);
  for (const [range, start, end] of [['bytes=2-8', 2, 8], ['bytes=12-', 12, mp4.length - 1],
    ['bytes=-9', mp4.length - 9, mp4.length - 1], ['bytes=5-900000', 5, mp4.length - 1]]) {
    const res = await req(path, 'GET', undefined, { Range: range });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + mp4.length);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), mp4.subarray(start, end + 1));
  }
  for (const range of ['bytes=1777-', 'bytes=8-7', 'bytes=-0', 'bytes=0-1,3-4']) {
    const res = await req(path, 'GET', undefined, { Range: range });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */' + mp4.length);
  }
  assert.equal((await req('/media/' + '1'.repeat(64) + '.mp4')).status, 404);
  const wide = await read('/media?type=image', 'POST', await picture('#a8c8dd', 1200, 600));
  const small = await req('/previews/' + wide.id);
  assert.equal(small.status, 200);
  const { width, height } = await sharp(Buffer.from(await small.arrayBuffer())).metadata();
  assert.deepEqual([width, height], [480, 240], 'cards get a small copy');
  assert.equal((await req('/previews/' + '1'.repeat(64) + '.webp')).status, 404);
  assert.equal((await req('/previews/' + video.id)).status, 404);

  const theme = { ...engine.sample(), wallpaper: { kind: 'video', asset: video.id, poster: media.id, ...geo } };
  const saved = await read('', 'PUT', { action: 'save', theme, activate: true, revision: 0 });
  assert.equal(saved.revision, 1);
  assert.deepEqual(new Themes({ dataDir, store: hub.store, notify() {} }).snapshot().theme, theme);
  assert.equal((await req('', 'PUT', { action: 'activate', id: 'light', revision: 0 })).status, 409);

  const archive = Buffer.from(await (await req('/export', 'POST', { id: saved.activeId })).arrayBuffer());
  assert.deepEqual((await importThemePack(archive)).theme, theme);
  const imported = await read('/import?revision=1', 'POST', archive);
  assert.notEqual(imported.importedId, saved.activeId);
  assert.equal(hub.workshop.installed('theme').length, 0);
  const files = await unpackZip(archive);
  files.set('theme.json', Buffer.from('{}'));
  await assert.rejects(importThemePack(packZip(files)), { status: 422 });
  const oversized = await new Promise((resolve, reject) => {
    const req = request(origin + '/api/themes/import?revision=2', { method: 'POST', headers: {
      'X-Hub-Token': hub.token, 'Content-Length': themeLimit + 1
    } }, res => { resolve(res.statusCode); req.destroy(); });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(Error('Upload size check timed out')));
    req.flushHeaders();
  });
  assert.equal(oversized, 413);

  await read('', 'PUT', { action: 'delete', id: saved.activeId, revision: 2 });
  assert.equal((await req(path)).status, 200);
  await read('', 'PUT', { action: 'delete', id: imported.importedId, revision: 3 });
  assert.equal((await req(path)).status, 200, 'a deleted saved theme leaves the upload lease intact');
  hub.themes.clock = () => Date.now() + 25 * 60 * 60 * 1000;
  await hub.themes.serial(() => hub.themes.cleanup());
  assert.equal((await req(path)).status, 404);
  assert.deepEqual(await readdir(join(dataDir, 'themes/media')), []);
  const mediaDir = join(dataDir, 'themes/media'), outside = join(dataDir, 'unrelated');
  await mkdir(outside);
  await rename(mediaDir, join(dataDir, 'themes/kept'));
  await symlink(outside, mediaDir, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    assert.equal((await req('/media?type=image', 'POST', await picture())).status, 409);
    assert.deepEqual(await readdir(outside), []);
  } finally { await unlink(mediaDir); }
});

test('locked orphan wallpapers do not prevent listen and are removed on the next GC pass', async t => {
  let hub;
  const dataDir = await temporary(t, () => hub?.close());
  hub = createHub({ port: 0, mobilePort: 0, dataDir, muteAlerts: true, workshopOptions: { managed: false, autoRefresh: false } });
  const folder = await hub.themes.folder();
  const [busy, denied, free] = ['a', 'b', 'c'].map(value => value.repeat(64) + '.webp');
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
  for (const id of [busy, denied, free]) {
    const file = join(folder, id);
    await writeFile(file, 'orphan wallpaper');
    await utimes(file, old, old);
  }
  const lease = 'custom-themes.media-leases';
  hub.store.setSetting(lease, { [busy]: old.getTime() });
  hub.themes.uploads.set(busy, old.getTime());
  const blocked = new Map([[join(folder, busy), 'EBUSY'], [join(folder, denied), 'EPERM']]);
  const attempts = [];
  const remove = fs.unlink;
  const mock = t.mock.method(fs, 'unlink', async file => {
    const code = blocked.get(file);
    if (code) {
      attempts.push(code);
      throw Object.assign(Error('fixture file lock'), { code });
    }
    return remove(file);
  });
  syncBuiltinESMExports();
  const schedule = globalThis.setInterval;
  const callbacks = new Map();
  const clock = t.mock.method(globalThis, 'setInterval', (callback, delay, ...args) => {
    const timer = schedule(callback, delay, ...args);
    callbacks.set(timer, callback);
    return timer;
  });
  try {
    const port = await hub.listen();
    const response = await fetch('http://127.0.0.1:' + port + '/health');
    assert.equal(response.status, 200);
    await response.json();
    assert.equal(hub.themes.timer.hasRef(), false);
    assert.deepEqual(attempts.sort(), ['EBUSY', 'EPERM']);
    assert.deepEqual((await readdir(folder)).sort(), [busy, denied]);
    assert.deepEqual(hub.store.setting(lease), { [busy]: old.getTime() });

    blocked.clear();
    callbacks.get(hub.themes.timer)();
    await hub.themes.queue;
    assert.deepEqual(await readdir(folder), []);
    assert.deepEqual(hub.store.setting(lease), {});
  } finally {
    clock.mock.restore();
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('signed workshop themes retain the active edition across update and removal failures', async t => {
  let workshop, store;
  const dir = await temporary(t, async () => { await workshop?.close(); store?.close(); });
  store = new Store(join(dir, 'hub.sqlite'));
  const events = [];
  const themes = new Themes({ dataDir: dir, store, notify: event => events.push(event) });
  const p = publisher();
  async function release(version, base) {
    const colors = engine.sample(base === 'light' ? 2 : 0);
    const { clean } = await cleanImage(await picture(base === 'light' ? '#ffffff' : '#080c1d'));
    const theme = { ...colors, name: 'Harbor ' + version, wallpaper: { kind: 'image', asset: 'cover.webp', ...geo } };
    return p.release({ id: 'workshop-harbor', type: 'theme', entry: 'theme.json', engine: '>=0.5.0 <0.6.0', version },
      new Map([['theme.json', Buffer.from(JSON.stringify(theme))], ['cover.webp', clean]]));
  }
  const first = await release('1.0.0', 'dark'), second = await release('1.1.0', 'light');
  workshop = new Workshop({
    root: dir, dataDir: dir, store, themes, managed: false, appVersion: '0.5.0', publicKeys: p.keys,
    initialCatalog: p.catalog([first]), mirror: 'http://127.0.0.1:1',
    fetcher: path => new Response(p.packets.get(path.pathname), { status: p.packets.has(path.pathname) ? 200 : 404 })
  });
  await workshop.start({ plugins: {}, data: { reconcile() {} } });
  await workshop.install(first.id);
  const activeId = 'workshop-' + first.id;
  await themes.update({ revision: 1, action: 'activate', id: activeId });
  const before = themes.snapshot();
  workshop.useCatalog(p.catalog([second], 2));
  const commit = workshop.storage.commit.bind(workshop.storage);
  workshop.storage.commit = async () => { throw Error('fixture pointer failure'); };
  await assert.rejects(workshop.install(second.id));
  assert.deepEqual(themes.snapshot(), before);
  await assert.rejects(workshop.remove(first.id));
  assert.deepEqual(themes.snapshot(), before);
  workshop.storage.commit = commit;
  await workshop.install(second.id);
  const updated = themes.snapshot();
  assert.equal(updated.activeId, activeId);
  assert.equal(updated.theme.base, 'light');
  assert.ok(updated.revision > before.revision);
  const discard = workshop.storage.discardInactive.bind(workshop.storage);
  workshop.storage.discardInactive = async () => { throw Error('fixture file lock'); };
  await assert.rejects(workshop.remove(first.id), { status: 409 });
  assert.equal(themes.snapshot().activeId, 'light');
  assert.equal(workshop.get(first.id).cleanupPending, true);
  workshop.storage.discardInactive = discard;
  await workshop.remove(first.id);
  assert.equal(workshop.get(first.id).cleanupPending, false);
  assert.deepEqual(events.map(({ revision }) => revision), [1, 2, 3, 4]);
});

test('temporary signing identities preserve the 0.4 edition and verify 0.5 seed and mirror', async t => {
  const dir = await temporary(t);
  const p = publisher();
  const theme = p.release({ type: 'theme', id: 'aurora', entry: 'theme.json', engine: catalogEngine('0.5.0') },
    new Map([['theme.json', Buffer.from(JSON.stringify(engine.sample()))]]));
  const old = p.release({ id: 'latex', source: 'official', version: '0.4.0', engine: '^0.4.0' });
  const newPlugin = p.release({ id: 'latex', source: 'official', version: '0.5.0', engine: catalogEngine('0.5.0') });
  const prior = p.catalog([old], 1);
  const legacy = p.catalog(legacyEntries([newPlugin, theme], prior), 2);
  const v2 = p.catalog([newPlugin, theme], 2);
  assert.deepEqual(validateCatalogEdition(verifyCatalog(legacy, p.keys), 'catalog.json').items, [old]);
  assert.throws(() => validateCatalogEdition(v2, 'catalog.json'));
  assertCatalogEngine(v2, '0.5.0', ['latex']);
  assert.throws(() => assertCatalogEngine(prior, '0.5.0', ['latex']), /incompatible/);
  assert.throws(() => assertCatalogEngine(v2, '0.5.0', ['citation-check']), /missing/);
  const source = join(dir, 'source');
  await mkdir(join(source, 'packages'), { recursive: true });
  for (const [name, data] of p.packets) await writeFile(join(source, name), data);
  await writeFile(join(source, 'catalog.json'), JSON.stringify(legacy));
  await writeFile(join(source, 'catalog-v2.json'), JSON.stringify(v2));
  const seedRoot = join(dir, 'staged-application');
  await mkdir(join(seedRoot, 'src/workshop'), { recursive: true });
  await writeFile(join(seedRoot, 'src/workshop/catalog.json'), JSON.stringify(legacy));
  assert.equal(readSeed(seedRoot, '0.5.0', p.keys).name, 'catalog.json');
  await writeFile(join(seedRoot, 'src/workshop/catalog-v2.json'), JSON.stringify(v2));
  assert.deepEqual(readSeed(seedRoot, '0.4.0', p.keys).document, legacy);
  assert.deepEqual(readSeed(seedRoot, '0.5.0', p.keys).document, v2);
  const out = join(dir, 'mirror');
  await prepareMirror({ source, out, keys: p.keys });
  assert.deepEqual(JSON.parse(await readFile(join(out, 'site/catalog.json'))), legacy);
  assert.deepEqual(JSON.parse(await readFile(join(out, 'site/catalog-v2.json'))), v2);

  const fetched = [];
  const sources = new WorkshopSources({ fetcher: url => {
    fetched.push(url.pathname);
    return new Response(JSON.stringify(url.pathname.endsWith('catalog-v2.json') ? v2 : legacy));
  } });
  const validate = bytes => verifyCatalog(JSON.parse(bytes), p.keys);
  assert.deepEqual(await sources.get(null, { validate }), legacy);
  assert.deepEqual(await sources.get(null, { validate, edition: 'catalog-v2.json' }), v2);
  assert.deepEqual(fetched.map(path => path.split('/').at(-1)), ['catalog.json', 'catalog-v2.json']);
});

test('a 0.5 client falls back without replacing the old cache and promotes a v2 directory at the same sequence', async t => {
  let app;
  const dataDir = await temporary(t, () => app?.close());
  const p = publisher();
  const old = p.release({ id: 'latex', source: 'official', version: '0.4.0', engine: '^0.4.0' });
  const theme = p.release({ id: 'theme-v2', type: 'theme', entry: 'theme.json', engine: '>=0.5.0 <0.6.0' },
    new Map([['theme.json', Buffer.from(JSON.stringify(engine.sample()))]]));
  const legacy = p.catalog([old], 2);
  const next = p.catalog([theme], 2);
  let published = false;
  const open = () => new Workshop({ dataDir, root: dataDir, managed: false, appVersion: '0.5.0',
    publicKeys: p.keys, initialCatalog: p.catalog([old]),
    fetcher: url => url.pathname.endsWith('catalog-v2.json') ? published ? Response.json(next) : new Response(null, { status: 404 }) :
      Response.json(legacy)
  });
  app = open();
  await app.start({ data: { reconcile() {} } });
  await app.refresh();
  assert.equal(app.activeEdition, 'catalog.json');
  await assert.rejects(readFile(join(dataDir, 'packages/catalog.json')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(join(dataDir, 'packages/catalog-v2-fallback.json'))), legacy);
  published = true;
  await app.refresh();
  assert.equal(app.activeEdition, 'catalog-v2.json');
  assert.equal(app.get('theme-v2').type, 'theme');
  assert.deepEqual(JSON.parse(await readFile(join(dataDir, 'packages/catalog-v2.json'))), next);
  await app.close();
  published = false;
  app = open();
  await app.start({ data: { reconcile() {} } });
  await app.refresh();
  assert.equal(app.get('theme-v2').type, 'theme');
});

test('slash protocol ignores quoted commands and exposes only validated structured proposals', async () => {
  assert.equal(describeTheme('> /theme blue'), null);
  assert.equal(describeTheme('Example: /theme blue'), null);
  assert.equal(describeTheme('/theme Blue'), 'Blue');
  assert.equal(describeTheme('/theme \t'), '');
  assert.equal(describeTheme('/themefoo'), null);
  assert.equal(describeTheme('/theme/data.png'), null);
  assert.equal(describeTheme(['> Quoting \x60main.tex\x60 Line 2', '', '\x60\x60\x60latex', '/theme inside a quote',
    '\x60\x60\x60', '', '/theme'].join('\n')), '');
  const text = block(engine.sample());
  assert.equal(themeText(text), 'Readable reply.');
  const complete = (reply, status = 'complete') => {
    const row = { id: 'assistant', status, details: { activity: [{ kind: 'text', text: reply }] } };
    finishTheme(row, 'user', 'run', reply);
    return row;
  };
  const row = complete(text);
  assert.equal(row.content, 'Readable reply.');
  assert.deepEqual(row.details.themeProposal, { theme: engine.sample(), userMessageId: 'user', assistantMessageId: 'assistant', runId: 'run' });
  assert.equal(row.details.activity[0].text, row.content);
  assert.equal(complete(text, 'interrupted').details.themeProposal, undefined);
  assert.equal(complete(text.slice(0, -3)).details.themeProposal, undefined);
  assert.equal(complete(text + '\n' + text).details.themeProposal, undefined);
  assert.equal(complete(block({ ...engine.sample(), script: 'alert(1)' })).details.themeProposal, undefined);

  const attached = [{ mime: 'image/png', data: (await picture()).toString('base64') }];
  const missingVision = await themeRequest('a harbor', attached, () => ({ models: [{ id: 'test', inputModalities: ['text'] }] }), 'test');
  assert.deepEqual(missingVision.attached, []);
  assert.match(missingVision.prompt, /Reference 1 local palette/);
  const gif = await sharp(Buffer.from([25, 72, 111, 222, 200, 181]), {
    raw: { width: 1, height: 2, channels: 3, pageHeight: 1 }
  }).gif().toBuffer();
  assert.equal((await sharp(gif).metadata()).pages, 2);
  const references = [{ mime: 'image/gif', data: gif.toString('base64') }, { mime: 'image/png', data: 'broken' }];
  const fallback = await themeRequest('a harbor', references, () => ({ models: [] }), 'test');
  assert.deepEqual(fallback.attached, []);
  assert.match(fallback.prompt, /Reference 1 local palette: .*"base":"dark"/);
  assert.match(fallback.prompt, /Reference 2 palette unavailable/);
  const supportsVision = await themeRequest('a harbor', attached, () => ({ models: [{ id: 'test', inputModalities: ['text', 'image'] }] }), 'test');
  assert.equal(supportsVision.attached, attached);
  await assert.rejects(themeRequest('', [references[1]], () => ({ models: [] }), 'test'), /更换图片/);
});

test('local import enforces the engine range and public notes policy', async () => {
  function archive(engineRange, note) {
    const files = new Map([['theme.json', Buffer.from(JSON.stringify(engine.sample()))]]);
    if (note) files.set('readme.md', Buffer.from(note));
    const manifest = makeManifest({ id: 'test-theme', type: 'theme', version: '1.0.0', engine: engineRange,
      entry: 'theme.json', capabilities: [], dependencies: {} }, files);
    files.set('starport.json', Buffer.from(JSON.stringify(manifest)));
    return packZip(files);
  }
  assert.deepEqual((await importThemePack(archive('^0.5.0', 'Attribution to the sample artist.'), '0.5.0')).theme, engine.sample());
  await assert.rejects(importThemePack(archive('>=9.0.0'), '0.5.0'), { status: 409 });
  await assert.rejects(importThemePack(archive('^0.5.0', '[Watch](ftp://example.org/photo)'), '0.5.0'));
});

test('0.4 edition excludes newly introduced official plugins even when their engine permits 0.4.0', () => {
  const official = id => ({ id, type: 'plugin', source: 'official', engine: '>=0.4.0 <1.0.0' });
  const prior = { items: [official('voice-input'), official('latex')] };
  assert.deepEqual(legacyEntries([official('voice-input'), official('edge-bridge')], prior).map(item => item.id), ['edge-bridge', 'latex']);
});

test('identical uploads remain available across local removal, Workshop install and removal, and reopening storage', async t => {
  let workshop, store, themes;
  const dir = await temporary(t, async () => { await workshop?.close(); await themes?.close(); store?.close(); });
  let now = Date.now();
  store = new Store(join(dir, 'workbench.sqlite'));
  themes = new Themes({ dataDir: dir, store, notify() {}, clock: () => now });
  await themes.ready();
  const pictureId = (await themes.upload(await picture(), 'image')).id;
  const video = await themes.upload(mp4, 'mp4', pictureId);
  const draft = { ...engine.sample(), wallpaper: { kind: 'video', asset: video.id, poster: pictureId, ...geo } };
  const readLease = await themes.export(null, draft);
  const another = await themes.update({ action: 'save', revision: 0, theme: {
    ...draft, wallpaper: { kind: 'image', asset: pictureId, ...geo }
  }, activate: true });
  await themes.update({ action: 'delete', revision: 1, id: another.activeId });
  assert.deepEqual(await themes.export(null, draft), readLease);

  const p = publisher(), files = await unpackZip(readLease);
  files.delete('starport.json');
  const item = p.release({ id: 'another-window', type: 'theme', engine: '^0.5.0', entry: 'theme.json' }, files);
  workshop = new Workshop({ dataDir: dir, appVersion: '0.5.0', publicKeys: p.keys, initialCatalog: p.catalog([item]),
    mirror: '', autoRefresh: false, themes,
    fetcher: async () => new Response(p.packets.get('/' + mirrorName(item))) });
  await workshop.start({ data: { reconcile() {} } });
  await workshop.install(item.id);
  await workshop.remove(item.id);
  await themes.close();
  store.close();

  store = new Store(join(dir, 'workbench.sqlite'));
  themes = new Themes({ dataDir: dir, store, notify() {}, clock: () => now });
  await themes.ready();
  assert.deepEqual(await themes.export(null, draft), readLease);
  const saved = await themes.update({ action: 'save', revision: themes.snapshot().revision, theme: draft, activate: true });
  now += 25 * 60 * 60 * 1000;
  await themes.serial(() => themes.cleanup());
  assert.deepEqual(await themes.export(saved.activeId), readLease);
  await themes.update({ action: 'delete', revision: saved.revision, id: saved.activeId });
  assert.deepEqual(await readdir(join(dir, 'themes/media')), []);
});

for (const provider of ['ollama', 'deepseek']) test(provider + ' rebuilt prompt retains the theme protocol and downgraded reference', async t => {
  let hub;
  const dir = await temporary(t, () => hub?.close());
  const providerName = 'fixture-service';
  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [{ id: 'fixture-model', provider: providerName, inputModalities: ['text'] }] }),
    record() {}
  };
  let prompts;
  hub = createHub({ dataDir: dir, port: 0, registry, muteAlerts: true, implementations: {
    [provider]: async ({ prompt, fitHandoff, freshPrompt, emit, images, session }) => {
      if (prompt.includes('explicitly invoked StarPort /theme')) {
        const rebuilt = provider === 'ollama'
          ? fitHandoff({ maxTokens: 6000, maxBytes: 24000, historyTool: false })
          : await freshPrompt();
        prompts = { prompt, rebuilt, images, session };
      }
      emit({ type: 'session', id: 'theme-rebuild-fixture' });
      emit({ type: 'replace', text: block(engine.sample()) });
    }
  } });
  const chat = hub.store.newChat({ provider, workspace: dir, options: { [provider]: {
    model: 'fixture-model', ...(provider === 'deepseek' ? { provider: providerName } : {})
  } } });
  if (provider === 'deepseek') await (await hub.runner.start(chat.id, 'Set up native history')).done;
  const attachment = await hub.attachments.upload({ name: 'reference.png', mime: 'image/png', data: (await picture()).toString('base64') });
  await (await hub.runner.start(chat.id, '/theme Make a harbor', [attachment.id], { themeCommand: true })).done;
  const answer = hub.store.messages(chat.id).at(-1);
  assert.equal(answer.status, 'complete', answer.details.error);
  for (const prompt of [prompts.prompt, prompts.rebuilt]) {
    assert.match(prompt, /fenced starport-theme JSON block/);
    assert.match(prompt, /Reference 1 local palette/);
    assert.match(prompt, /User design brief: "Make a harbor"/);
  }
  if (provider === 'deepseek') assert.equal(prompts.session, 'theme-rebuild-fixture');
  assert.deepEqual(prompts.images, []);
  assert.deepEqual(answer.details.themeProposal?.theme, engine.sample());
});

test('the runner keeps the theme request and its reference image through later edits', async t => {
  let hub;
  const dir = await temporary(t, () => hub?.close());
  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [{ id: 'fixture-model' }] }), record() {}
  };
  const launches = [];
  hub = createHub({ dataDir: dir, port: 0, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, prompt, images }) => {
      launches.push({ prompt, images });
      emit({ type: 'replace', text: block(engine.sample()) });
    }
  } });
  const chat = hub.store.newChat({ provider: 'codex', workspace: dir, options: { codex: { model: 'fixture-model' } } });
  await (await hub.runner.start(chat.id, '/theme A coastal studio', [], {
    themeCommand: true
  })).done;
  const answer = hub.store.messages(chat.id).at(-1);
  assert.equal(answer.status, 'complete', answer.details.error);
  assert.equal(answer.content, 'Readable reply.');
  assert.deepEqual(answer.details.themeProposal.theme, engine.sample());
  const metadata = { themeCommand: true };
  await assert.rejects(hub.runner.start(chat.id, '/theme', [], metadata), /补充主题描述或参考图/);
  const image = await hub.attachments.upload({ name: 'theme.png', data: (await picture()).toString('base64') });
  const original = await hub.runner.start(chat.id, '/theme', [image.id], metadata);
  await original.done;
  assert.deepEqual(hub.store.messages(chat.id).at(-1).details.themeProposal.theme, engine.sample());
  const replacement = await hub.attachments.upload({ name: 'replacement.png', data: (await picture('#ef5a42')).toString('base64') });
  const edits = [
    { text: '/theme ' },
    { text: '/theme', attachments: [replacement.id] },
    { text: ['> Quoting `main.tex` Line 2', '', '\x60\x60\x60latex', 'reference', '\x60\x60\x60', '', '/theme'].join('\n') }
  ];
  let editedId = original.user.id;
  for (const [index, edit] of edits.entries()) {
    const result = await hub.runner.editMessage(chat.id, editedId, edit);
    await hub.runner.active.get(chat.id)?.done;
    editedId = result.user.id;
    assert.deepEqual(hub.store.messages(chat.id).at(-1).details.themeProposal?.theme, engine.sample());
    const { prompt, images } = launches.at(-1);
    assert.match(prompt, /Reference 1 local palette/);
    assert.deepEqual(images, []);
    assert.equal(hub.store.messages(chat.id).find(row => row.id === editedId).details.attachments[0].id,
      index === 0 ? image.id : replacement.id);
  }
  assert.notEqual(launches[2].prompt, launches[3].prompt);
  const before = hub.store.messages(chat.id);
  await assert.rejects(hub.runner.editMessage(chat.id, editedId, { text: '/theme', attachments: [] }),
    /补充主题描述或参考图/);
  assert.equal(launches.length, 5);
  assert.deepEqual(hub.store.messages(chat.id), before);
});
