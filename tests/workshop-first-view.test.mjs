import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { stageFirstView } from '../scripts/workshop/first-view.mjs';
import { readBuiltinPortraitCatalog } from '../src/portrait-gallery.mjs';
import { sha256 } from '../src/workshop/archive.mjs';
import { optionalIds } from '../src/workshop/format.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { mirrorName } from '../src/workshop/sources.mjs';
import { publisher } from './fixtures/workshop.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'starport-offline-workshop-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
  const put = async (path, bytes) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), bytes);
  };
  const read = path => readFile(join(root, path));
  const p = publisher();
  const png = await sharp({ create: { width: 48, height: 80, channels: 4, background: '#4488aa66' } }).png().toBuffer();
  const small = await sharp(png).resize(6).webp().toBuffer();
  const preview = { url: 'https://github.com/example/art/releases/download/v1/test.webp',
    bytes: small.length, sha256: sha256(small) };
  const items = [...optionalIds].map(id => p.release({ id, source: 'official' }));
  const path = 'public/world/companion-portraits';
  const file = 'deepseek-winter.png';
  await put(path + '/gallery.json', JSON.stringify({ deepseek: { featured: file, items: [
    { file, name: '冬装', nameEn: 'Winter', artist: 'Fixture', source: 'https://github.com/example/art' }
  ] } }));
  const gallery = readBuiltinPortraitCatalog(join(root, path), { includeMissing: true });
  for (const [companion, group] of gallery) {
    for (const it of group.items) {
      const entry = 'public' + it.src;
      items.push(p.release({ id: it.packageId, type: 'portrait', source: 'official', entry, preview,
        target: { companion, default: group.recommended === it.id, file: it.file } }, new Map([[entry, png]])));
    }
  }
  const assets = [{ id: 'room', webp: 'room.webp' }, { id: 'floor', webp: 'floor.webp' }];
  const room = 'public/world/assets/room.webp';
  const floor = 'public/world/assets/floor.webp';
  const floorBytes = await sharp(png).webp().toBuffer();
  items.push(p.release({ id: 'planet-room', type: 'world', source: 'official', entry: room },
    new Map([[room, small], [floor, floorBytes]])));
  const catalog = p.catalog(items);
  await put('public/world/assets/manifest.json', JSON.stringify({ assets }));
  await put('src/workshop/catalog.json', JSON.stringify(catalog));
  await put('src/workshop/keys.json', JSON.stringify(p.keys));
  await put('starport-release.json', JSON.stringify({ app: 'StarPort', version: '0.4.0', workshop: 1 }));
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
  return { root, open, put, read, calls, actions, png, small, floorBytes, p, release };
}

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
  assert.equal(bundled.filter(name => name.endsWith('.zip')).length, 5);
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
  for (const id of optionalIds) assert.equal(app.get(id).offlineInstall, true);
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
