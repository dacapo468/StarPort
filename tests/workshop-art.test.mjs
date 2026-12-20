import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { Store } from '../src/storage.mjs';
import { withTx } from '../src/intimacy.mjs';
import { WorldRealm, BUILTIN_COMPANION_SPECS } from '../src/plugins/world.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { handleWorkshop } from '../src/workshop/http.mjs';
import { officialArt, isArtFile } from '../scripts/workshop/official-art.mjs';
import { assetImageUrls } from '../public/world/engine/asset-images.js';

function fixture(t, { useManager = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'starport-managed-art-'));
  const store = new Store(join(dir, 'hub.sqlite'));
  store.db.exec('CREATE TABLE companions (id TEXT PRIMARY KEY, data TEXT, created TEXT, updated TEXT)');
  const metadata = join(dir, 'gallery');
  mkdirSync(metadata);
  copyFileSync(new URL('../public/world/companion-portraits/gallery.json', import.meta.url), join(metadata, 'gallery.json'));
  const installed = new Set(), calls = [];
  const portrait = (id, file) => ({ id, version: '0.4.0', type: 'portrait', source: 'official',
    target: { companion: 'default_chatgpt', file, default: file === 'chatgpt-winter.png' }, sha256: 'a'.repeat(64) });
  const items = [
    portrait('portrait-chatgpt-winter', 'chatgpt-winter.png'),
    portrait('portrait-chatgpt-apprentice-girl', 'chatgpt-apprentice-girl.png'),
    { id: 'planet-room', type: 'world', source: 'official' },
    { id: 'community-chatgpt', type: 'portrait', source: 'community', title: 'Community',
      entry: 'portrait.png', target: { companion: 'default_chatgpt' }, sha256: 'b'.repeat(64) },
  ];
  const workshop = useManager ? new Workshop({ root: dir, dataDir: dir, store, managed: true, autoRefresh: false }) : {
    managed: true, offline: true, catalog: () => ({ items }),
    entries: type => items.filter(item => item.type === type),
    get: id => items.find(item => item.id === id),
    preview: id => '/api/workshop/preview/' + id,
    installed: type => items.filter(item => item.type === type && installed.has(item.id)),
    asset: path => installed.has('portrait-' + path.split('/').at(-1).replace(/\.png$/, '')) ? 'fixture.png' : null,
    file: id => installed.has(id) ? 'fixture.png' : null,
    async ensure(id) {
      calls.push({ id, auto: true });
      if (this.offline) throw Error('offline');
      installed.add(id);
    },
    async install(id) {
      calls.push({ id, auto: false });
      if (this.offline) throw Error('offline');
      installed.add(id);
    },
  };
  const world = new WorldRealm(store, { workshop, builtinPortraitsDir: metadata });
  t.after(async () => {
    world.close();
    await workshop.close?.();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const handle = (name, method = 'GET', body) => world.handle('/api/world/' + name, method, () => body);
  return { dir, store, world, workshop, calls, handle };
}

test('managed first launch seeds every workbench slot and no residents or portrait downloads', async t => {
  const { handle, world, calls } = fixture(t);
  const { data: workbench } = await handle('companions');
  assert.equal(workbench.companions.length, BUILTIN_COMPANION_SPECS.length);
  assert.equal(workbench.portraitGalleries.default_chatgpt.items[0].src, '');
  assert.equal(workbench.portraitGalleries.default_chatgpt.items[0].preview, '/api/workshop/preview/portrait-chatgpt-winter');
  world.syncConnectedProviders(['codex', 'claude']);
  const { data: planet } = await handle('state');
  assert.deepEqual(planet.layout.residents, []);
  assert.deepEqual(planet.worldArt, []);
  assert.equal(planet.firstEntryActivationHintShown, false);
  await handle('first-entry-hint', 'POST');
  assert.equal((await handle('state')).data.firstEntryActivationHintShown, true);
  const forwarded = await world.handle('/api/world/art', 'POST', () => ({ ids: ['planet-room'] }),
    { source: 'local', headers: { 'x-forwarded-host': 'example.test' } });
  assert.equal(forwarded.status, 403);
  await setImmediate();
  assert.deepEqual(calls, []);
});

test('managed activation downloads after commit, rollback sends no request, and retry restores art', async t => {
  const { handle, world, workshop, store, calls } = fixture(t);
  await handle('companions');
  assert.throws(() => withTx(store.db, () => {
    assert.equal(world.activateCompanion({ provider: 'claude' }), true);
    throw Error('rollback');
  }), /rollback/);
  assert.equal(world.activateCompanion({ provider: 'codex' }), true);
  assert.deepEqual(calls, []);
  await setImmediate();
  assert.deepEqual(calls, [{ id: 'portrait-chatgpt-winter', auto: true }]);
  const companions = async () => (await handle('companions')).data.portraitGalleries.default_chatgpt;
  assert.equal((await handle('state')).data.layout.residents.length, 1);
  assert.equal((await companions()).current, 'builtin:chatgpt-winter.png');
  const choose = async selection => handle('portrait', 'POST', { companionId: 'default_chatgpt', selection,
    allowDownload: true, sha256: (await companions()).items.find(item => item.id === selection).sha256 });
  assert.notEqual((await choose('builtin:chatgpt-apprentice-girl.png')).status, 200);
  assert.equal((await companions()).current, 'builtin:chatgpt-winter.png');
  assert.deepEqual((await handle('art', 'POST', { ids: ['planet-room'] })).data.installed, []);
  workshop.offline = false;
  assert.deepEqual((await handle('art', 'POST', { ids: ['planet-room'], retry: true })).data.installed, ['planet-room']);
  assert.equal((await choose('builtin:chatgpt-apprentice-girl.png')).data.gallery.current, 'builtin:chatgpt-apprentice-girl.png');
  const community = (await choose('workshop:community-chatgpt')).data.gallery;
  const selected = community.items.find(item => item.id === community.current);
  assert.equal(selected.src, '/api/workshop/files/community-chatgpt/portrait.png?v=' + selected.sha256);
  assert.equal((await handle('portrait', 'POST', { companionId: 'default_claude', selection: community.current })).status, 400);
});

test('remote portrait selection cannot install packages in source mode', async t => {
  const { world, workshop, calls } = fixture(t);
  workshop.managed = false;
  for (const request of [{ source: 'remote' }, { source: 'local', headers: { 'x-forwarded-proto': 'https' } }]) {
    const result = await world.handle('/api/world/portrait', 'POST', () => ({
      companionId: 'default_chatgpt', selection: 'workshop:community-chatgpt'
    }), request);
    assert.equal(result.status, 403);
  }
  assert.deepEqual(calls, []);
});

test('migration freezes the previous implicit portrait and preserves a local binding', async t => {
  const { world, store, handle, calls } = fixture(t);
  world.ensureDefaultCompanions();
  store.setSetting('world.activatedCompanions', ['default_chatgpt', 'default_claude']);
  writeFileSync(join(world.portraitsDir, 'claude.png'), 'private fixture');
  store.setSetting('world.portraitBindings', { default_claude: 'claude.png' });
  world.portraitGallery.catalog.get('default_chatgpt').recommended = 'builtin:chatgpt.png';
  world.migratePortraitDefaults();
  const { portraitGalleries } = (await handle('companions')).data;
  assert.equal(portraitGalleries.default_chatgpt.current, 'builtin:chatgpt-winter.png');
  assert.equal(portraitGalleries.default_claude.current, 'legacy:claude.png');
  await setImmediate();
  assert.deepEqual(calls, []);
});

test('refresh keeps the installed portrait entry and target until its package is replaced', async t => {
  const { dir, workshop, handle } = fixture(t, { useManager: true });
  const old = { id: 'community-chatgpt', type: 'portrait', source: 'community', title: 'Installed',
    titleEn: 'Installed', author: 'Fixture', version: '1.0.0', engine: '*', sha256: 'a'.repeat(64),
    entry: 'image.png', target: { companion: 'default_chatgpt' } };
  const next = { ...old, title: 'New listing', version: '2.0.0', sha256: 'b'.repeat(64), entry: 'new.png',
    target: { companion: 'default_claude' } };
  const track = item => {
    writeFileSync(join(dir, item.entry), item.title);
    workshop.track({ ...item, dir, manifest: { files: { [item.entry]: item.sha256 } } });
  };
  const read = async () => (await handle('companions')).data.portraitGalleries;
  const id = 'workshop:' + old.id;
  const choose = companionId => handle('portrait', 'POST', { companionId, selection: id });
  const installedEntry = gallery => gallery.items.find(item => item.id === id);
  workshop.useCatalog({ items: [old] });
  track(old);
  await read();
  assert.equal((await choose('default_chatgpt')).data.gallery.current, id);

  workshop.useCatalog({ items: [next] });
  assert.equal(workshop.get(old.id).entry, 'new.png');
  assert.equal(workshop.get(old.id).updateAvailable, true);
  const { default_chatgpt: chatgpt, default_claude: claude } = await read();
  assert.equal(chatgpt.current, id);
  assert.equal(installedEntry(chatgpt).name, old.title);
  const pathname = '/api/workshop/files/' + old.id + '/' + old.entry;
  assert.equal(installedEntry(chatgpt).src, pathname + '?v=' + old.sha256);
  assert.equal((await handleWorkshop({ workshop, path: pathname, method: 'GET' })).body.toString(), old.title);
  assert.equal(installedEntry(claude), undefined);
  assert.equal((await choose('default_claude')).status, 400);
  assert.equal((await choose('default_chatgpt')).data.gallery.current, id);

  track(next);
  const galleries = await read();
  assert.equal(installedEntry(galleries.default_chatgpt), undefined);
  assert.equal(installedEntry(galleries.default_claude).src, '/api/workshop/files/' + old.id + '/new.png?v=' + next.sha256);
});

test('the shipped gallery retains its default when a newer directory adds another official portrait', async t => {
  const { workshop, handle } = fixture(t, { useManager: true });
  const id = 'portrait-chatgpt-winter';
  const original = workshop.items.get(id);
  const extra = { ...original, id: 'portrait-chatgpt-spring', entry: 'spring.png', title: 'Spring',
    target: { ...original.target, file: 'spring.png', default: true } };
  workshop.useCatalog({ items: [{ ...original, target: { ...original.target, default: false } }, extra] });
  assert.equal(workshop.get(id).target.default, true);
  assert.equal(workshop.get(extra.id).target.default, false);
  const gallery = (await handle('companions')).data.portraitGalleries.default_chatgpt;
  assert.equal(gallery.current, 'builtin:chatgpt-winter.png');
  assert.equal(gallery.items.find(item => item.packageId === extra.id).name, 'Spring');
});

test('official pack layout retains metadata and the core music, distributing pair art by both participants', () => {
  const definitions = officialArt(join(import.meta.dirname, '..'));
  const bytes = new Set();
  const artPaths = new Set();
  for (const definition of definitions) {
    assert.match(definition.id, /^[a-z0-9][a-z0-9-]{0,40}$/);
    assert.ok(!bytes.has(definition.id));
    bytes.add(definition.id);
    assert.ok(definition.files.has(definition.entry));
    assert.ok(definition.files.has('public/world/CHARACTER-ART-LICENSE.md'));
    for (const file of definition.files.keys()) {
      if (!isArtFile(file)) continue;
      assert.ok(!artPaths.has(file), file);
      artPaths.add(file);
    }
  }
  assert.equal(definitions.filter(item => item.type === 'portrait').length, 35);
  assert.equal(definitions.filter(item => item.target?.default).length, BUILTIN_COMPANION_SPECS.length);
  const paths = id => definitions.find(definition => definition.id === id).files;
  assert.ok(paths('planet-hug-female-gpt').has('public/world/assets/protagonist_female_gpt_tietie_c2.webp'));
  assert.ok(paths('planet-hug-male-gpt').has('public/world/assets/gpt_tietie_c1.png'));
  assert.ok(!paths('planet-character-gpt').has('public/world/assets/gpt_tietie_c1.png'));
  assert.ok(!isArtFile('public/world/assets/manifest.json'));
  assert.ok(!isArtFile('public/world/companion-portraits/gallery.json'));
  assert.ok(!isArtFile('public/world/music/bgm.mp3'));
});

test('Little Planet can load an installed player package through the versioned local image route', () => {
  const url = '/api/workshop/files/example-player/player.png?v=' + 'a'.repeat(64);
  assert.deepEqual(assetImageUrls({ url }), [url]);
  assert.deepEqual(assetImageUrls({ url: 'https://example.test' + url }), []);
  assert.deepEqual(assetImageUrls({ url: '/api/workshop/files/example-player/../player.png?v=' + 'b'.repeat(64) }), []);
});
