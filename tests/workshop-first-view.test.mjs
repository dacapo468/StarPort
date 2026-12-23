import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { stageFirstView } from '../scripts/workshop/first-view.mjs';
import { readBuiltinPortraitCatalog } from '../src/portrait-gallery.mjs';
import { PluginHost } from '../src/plugins.mjs';
import { Store } from '../src/storage.mjs';
import { openPackage } from '../src/workshop/format.mjs';
import { PackageStorage } from '../src/workshop/storage.mjs';
import { sha256 } from '../src/workshop/archive.mjs';
import { engine } from '../src/themes/engine.mjs';
import { catalogEngine, assertCatalogEngine } from '../src/workshop/catalog-version.mjs';
import { optionalIds, retiredIds } from '../src/workshop/format.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { mirrorName } from '../src/workshop/sources.mjs';
import { publisher } from './fixtures/workshop.mjs';

const bundledIds = [...optionalIds].filter(id => !retiredIds.has(id));
async function fixture(t, { legacy = false, version = '0.4.0', beforeCleanup } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'starport-offline-workshop-'));
  t.after(async () => {
    await beforeCleanup?.();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const put = async (path, bytes) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), bytes);
  };
  const read = path => readFile(join(root, path));
  const p = publisher(catalogEngine(version));
  const png = await sharp({ create: { width: 48, height: 80, channels: 4, background: '#4488aa66' } }).png().toBuffer();
  const small = await sharp(png).resize(6).webp().toBuffer();
  const preview = { url: 'https://github.com/example/art/releases/download/v1/test.webp',
    bytes: small.length, sha256: sha256(small) };
  const target = catalogEngine(version);
  const items = [...optionalIds].filter(id => !legacy || id !== 'voice-input')
    .map(id => p.release({ id, source: 'official', engine: target }));
  const path = 'public/world/companion-portraits';
  const file = 'deepseek-winter.png';
  await put(path + '/gallery.json', JSON.stringify({ deepseek: { featured: file, items: [
    { file, name: '冬装', nameEn: 'Winter', artist: 'Fixture', source: 'https://github.com/example/art' }
  ] } }));
  const gallery = readBuiltinPortraitCatalog(join(root, path), { includeMissing: true });
  for (const [companion, group] of gallery) {
    for (const it of group.items) {
      const entry = 'public' + it.src;
      items.push(p.release({ id: it.packageId, type: 'portrait', source: 'official', engine: target, entry, preview,
        target: { companion, default: group.recommended === it.id, file: it.file } }, new Map([[entry, png]])));
    }
  }
  const assets = [{ id: 'room', webp: 'room.webp' }, { id: 'floor', webp: 'floor.webp' }];
  const room = 'public/world/assets/room.webp';
  const floor = 'public/world/assets/floor.webp';
  const floorBytes = await sharp(png).webp().toBuffer();
  items.push(p.release({ id: 'planet-room', type: 'world', source: 'official', engine: target, entry: room },
    new Map([[room, small], [floor, floorBytes]])));
  const upgraded = version === '0.5.0';
  const catalog = p.catalog(upgraded ? [...items, p.release({ id: 'test-aurora', type: 'theme', engine: target, entry: 'theme.json' },
    new Map([['theme.json', Buffer.from(JSON.stringify(engine.sample()))]]))] : items);
  if (upgraded) {
    const compatibility = p.catalog([...optionalIds].filter(id => id !== 'voice-input').map(id =>
      p.release({ id, version: '0.4.0', source: 'official', engine: '^0.4.0' })));
    await put('src/workshop/catalog.json', JSON.stringify(compatibility));
    await put('src/workshop/catalog-v2.json', JSON.stringify(catalog));
    assertCatalogEngine(catalog, version, optionalIds);
  } else await put('src/workshop/catalog.json', JSON.stringify(catalog));
  await put('public/world/assets/manifest.json', JSON.stringify({ assets }));
  await put('src/workshop/keys.json', JSON.stringify(p.keys));
  await put('starport-release.json', JSON.stringify({ app: 'StarPort', version, workshop: 1 }));
  const sources = { get: async (item, options) => {
    if (options?.preview) return small;
    assert(item.type !== 'portrait' || item.target.default);
    return p.packets.get('/' + mirrorName(item));
  } };
  await stageFirstView(root, sources);
  const release = JSON.parse(await read('starport-release.json'));
  const calls = [], actions = [];
  async function open() {
    const workshop = new Workshop({ root, dataDir: root, publicKeys: p.keys, initialCatalog: catalog, release,
      mirror: '', preferChina: true, autoRefresh: false, fetcher: async url => {
        calls.push(url.href);
        throw Error('Offline');
      } });
    await workshop.start({ data: { reconcile() {} }, plugins: {
      applyPackage({ id }) { actions.push('install:' + id); }, removePackage(id) { actions.push('remove:' + id); }
    } });
    t.after(() => workshop.close());
    return workshop;
  }
  return { root, open, put, read, calls, actions, png, small, floorBytes, p, release, catalog };
}

test('the previous signed seed builds without substituting an unsigned voice plugin', async t => {
  const { open, read } = await fixture(t, { legacy: true });
  const app = await open();
  assert.equal(app.get('focus-timer').offlineInstall, true);
  assert.ok(!app.get('voice-input'));
  await assert.rejects(read('first-view/voice-input.zip'), { code: 'ENOENT' });
});

test('the 0.5.0 packager stages offline assets from its signed v2 directory while retaining the 0.4.0 directory', async t => {
  const { root, open, read } = await fixture(t, { version: '0.5.0' });
  const [legacy, next] = await Promise.all(['catalog.json', 'catalog-v2.json'].map(async name =>
    JSON.parse(await read('src/workshop/' + name))));
  assert(legacy.items.every(item => item.type === 'plugin' && item.engine === '^0.4.0'));
  assert(next.items.some(item => item.type === 'theme'));
  assert.deepEqual((await readdir(join(root, 'first-view'))).filter(name => name.endsWith('.zip')).sort(),
    bundledIds.map(id => id + '.zip').sort());
  const app = await open();
  assert.equal(app.get('test-aurora').compatible, true);
  assert.equal(app.get('voice-input').offlineInstall, true);
});

test('standalone release includes native-size portraits, complete scene groups and offline plugin media', async t => {
  const { root, open, calls, actions, png, small, release } = await fixture(t);
  const app = await open();
  assert.equal(app.sources.localDir, null);
  assert.equal(app.catalog().mirrorAvailable, false);
  assert.equal(app.catalog().items.filter(i => i.type === 'portrait' && i.included).length, 10);
  assert.equal(app.get('portrait-deepseek-winter').included, true);
  assert.equal(app.get('portrait-deepseek').included, false);
  assert.equal(Object.hasOwn(release, 'portraitDisplay'), false);
  const bundled = await readdir(join(root, 'first-view'));
  assert.equal(bundled.filter(name => /^portrait-.*\.png$/.test(name)).length, 10);
  assert.deepEqual(bundled.filter(name => name.endsWith('.zip')).sort(), bundledIds.map(id => id + '.zip').sort());
  assert.equal(bundled.some(name => /^portrait-.*\.webp$/.test(name)), false);
  assert.deepEqual(await readFile(app.asset('/world/companion-portraits/gallery/deepseek-winter.png')), png);
  assert.deepEqual(await app.previewBytes('portrait-deepseek-winter'), small);
  assert.deepEqual(await app.previewBytes('portrait-deepseek'), small);
  assert.equal(app.asset('/world/companion-portraits/deepseek.webp'), null);
  assert.deepEqual(await app.portraitPreview('portrait-deepseek-winter'), { body: png, type: 'image/png' });
  assert.deepEqual(app.firstView.world, ['planet-room']);
  assert(app.asset('/world/assets/room.webp') && app.asset('/world/assets/floor.webp'));
  assert.deepEqual(actions, []);
  assert.deepEqual(app.installed(), []);
  for (const id of bundledIds) assert.equal(app.get(id).offlineInstall, true);
  const id = 'citation-check';
  await app.install(id);
  await app.remove(id);
  await app.install(id);
  assert.deepEqual(actions, ['install:' + id, 'remove:' + id, 'install:' + id]);
  assert.deepEqual(calls, []);
  assert.equal((await app.refresh({ background: true })).error, '');
  assert.match((await app.refresh()).error, /GitHub/);
  assert.equal(calls.length, 2);
  assert(calls.every(url => new URL(url).hostname === 'github.com'));
});

test('invalid bundled bytes are isolated, and a newer signed release never installs a stale archive', async t => {
  const { open, put, actions, floorBytes, p } = await fixture(t);
  for (const name of ['portrait-deepseek-winter.png', 'portrait-deepseek.webp', sha256(floorBytes) + '.webp', 'latex.zip'])
    await put('first-view/' + name, 'corrupt');
  const app = await open();
  assert.equal(app.get('portrait-deepseek-winter').included, false);
  assert.equal(app.get('portrait-deepseek').included, false);
  assert.equal(app.asset('/world/companion-portraits/deepseek.webp'), null);
  assert.equal(app.asset('/world/companion-portraits/gallery/deepseek-winter.png'), null);
  assert.equal(app.get('portrait-chatgpt').included, true);
  assert.deepEqual(app.firstView.world, []);
  assert.equal(app.asset('/world/assets/room.webp'), null);
  assert.equal(app.get('latex').offlineInstall, false);
  await assert.rejects(app.install('latex'), /GitHub/);
  assert.equal(app.get('focus-timer').offlineInstall, true);
  await put('first-view/focus-timer.zip', 'changed after startup');
  await assert.rejects(app.install('focus-timer'), /GitHub/);
  assert.equal(app.get('focus-timer').offlineInstall, false);
  const update = p.release({ id: 'citation-check', source: 'official', version: '1.1.0' });
  app.useCatalog(app.verifyNext(Buffer.from(JSON.stringify(p.catalog([update], 2)))));
  assert.equal(app.get(update.id).offlineInstall, false);
  await assert.rejects(app.install(update.id), /GitHub/);
  assert.deepEqual(actions, []);
});

test('0.4 to 0.5 restores signed official plugins offline without undoing switches, tombstones or downloaded portraits', async t => {
  let store, workshop, plugins;
  const { root, put, p, catalog } = await fixture(t, { version: '0.5.0', async beforeCleanup() {
    await workshop?.close();
    await plugins?.close();
    store?.close();
  } });
  const dataDir = join(root, 'desktop');
  const engineOld = catalogEngine('0.4.0');
  const engineNew = catalogEngine('0.5.0');
  const plugin = (id, version, engine) => p.release({ id, version, engine, source: 'official' },
    new Map([['main.mjs', Buffer.from('export const name='+JSON.stringify(id)+
      ';export const meta={optional:true};export function apply(){}')]]));
  const ids = ['latex', 'voice-input', 'citation-check', 'focus-timer', 'edge-bridge'];
  const old = new Map(ids.map(id => [id, plugin(id, '0.4.0', engineOld)]));
  const next = new Map(ids.map(id => [id, plugin(id, '0.5.0', engineNew)]));
  const portrait = catalog.items.find(item => item.id === 'portrait-deepseek');
  assert.equal(portrait.target.default, false);
  const oldPng = await sharp({ create: { width: 47, height: 75, channels: 4, background: '#227799bb' } }).png().toBuffer();
  const art = p.release({ id: portrait.id, source: 'official', type: 'portrait', version: '0.4.0', engine: engineOld,
    entry: portrait.entry, target: portrait.target, preview: portrait.preview }, new Map([[portrait.entry, oldPng]]));
  const entries = [...catalog.items.filter(item => !next.has(item.id)), ...next.values()];
  const signedNext = p.catalog(entries, 2);
  const bytes = item => p.packets.get('/' + mirrorName(item));
  await mkdir(dataDir);
  const storage = new PackageStorage(dataDir, p.keys);
  for (const item of [...old.values(), art]) {
    await storage.stage(item, await openPackage(bytes(item), item));
    await storage.commit(item.id, item.id === 'focus-timer' ? { removed: true } : { item });
  }
  for (const entry of next.values()) await put('first-view/' + entry.id + '.zip', bytes(entry));
  await put('first-view/edge-bridge.zip', Buffer.from('invalid bundled replacement'));
  store = new Store(join(dataDir, 'hub.sqlite'));
  store.setSetting('plugins.enabled', { 'citation-check': false });
  workshop = new Workshop({ root, dataDir, store, storage, release: { version: '0.5.0' }, publicKeys: p.keys,
    initialCatalog: signedNext, autoRefresh: false, fetcher: async () => { assert.fail('startup must stay offline'); } });
  plugins = new PluginHost({ dir: join(root, 'no-loose-plugins'), services: { store, workshop }, dataDir });
  const commit = storage.commit.bind(storage);
  let blocked = true;
  storage.commit = async (id, pointer) => {
    if (blocked && id === 'voice-input') throw Error('injected upgrade pointer failure');
    return commit(id, pointer);
  };
  try {
    await workshop.start({ plugins });
    assert.equal((await storage.readPointer('voice-input')).item.version, '0.4.0');
    assert.equal(plugins.packages.has('voice-input'), false);
    assert.equal(workshop.get('voice-input').repair, true);
  } finally { blocked = false; }
  await workshop.restore();
  for (const id of ['latex', 'voice-input']) {
    assert.equal((await storage.readPointer(id)).item.version, '0.5.0');
    assert.equal(workshop.get(id).repair, false);
    assert.ok(plugins.packages.get(id)?.fiber, id + ' activates following the upgrade');
  }
  assert.equal((await storage.readPointer('citation-check')).item.version, '0.5.0');
  assert.equal(plugins.packages.get('citation-check')?.fiber, null);
  assert.deepEqual(store.setting('plugins.enabled'), { 'citation-check': false });
  assert.equal((await storage.readPointer('focus-timer')).removed, true);
  assert.equal(plugins.packages.has('focus-timer'), false);
  assert.equal((await storage.readPointer('edge-bridge')).item.version, '0.4.0');
  assert.equal(workshop.get('edge-bridge').repair, true);
  assert.equal((await storage.readPointer(art.id)).item.sha256, art.sha256);
  assert.equal(workshop.get(art.id).installedVersion, '0.4.0');
  assert.deepEqual(await readFile(workshop.asset(art.entry.slice('public'.length))), oldPng);
});
