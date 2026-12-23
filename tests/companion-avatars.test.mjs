import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { sha256 } from '../src/workshop/archive.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { readSeed } from '../src/workshop/catalog-version.mjs';
import { BUILTIN_COMPANION_SPECS } from '../src/workflows/builtin-gears.mjs';
import { companionWorldPack } from '../public/world/art-packages.js';
import { isArtFile } from '../scripts/workshop/official-art.mjs';
import { edge, startEdge, until } from './edge-session.mjs';
import { publisher } from './fixtures/workshop.mjs';

const root = join(import.meta.dirname, '..');
const names = BUILTIN_COMPANION_SPECS.map(spec => spec.avatarImage);
const defaults = 'public/world/companion-avatars/default/';
const hasDefaults = existsSync(join(root, defaults, 'grok.webp'));
const temporary = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-avatars-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
};
const offline = async () => { throw Error('offline'); };

// Ten character packs with distinct 96 px previews and a controllable origin.
async function catalogFixture(revision = 0, p = publisher()) {
  const bytes = new Map();
  const items = [];
  for (const [index, name] of names.entries()) {
    const id = companionWorldPack(name);
    const picture = await sharp({ create: { width: 96, height: 96, channels: 3,
      background: { r: index * 20, g: 120, b: 40 + revision * 60 } } }).webp({ lossless: true }).toBuffer();
    const url = 'https://github.com/example/art/releases/download/v1/' + id + '-' + revision + '.webp';
    bytes.set(url, picture);
    items.push(p.release({ id, version: '1.' + revision + '.0', type: 'world', source: 'official', entry: 'public/world/assets/' + id + '.webp',
      preview: { url, bytes: picture.length, sha256: sha256(picture) } }, new Map([['public/world/assets/' + id + '.webp', picture]])));
  }
  return { p, items, bytes, catalog: p.catalog(items, revision + 1), keys: p.keys, picture: name => bytes.get(items[names.indexOf(name)].preview.url) };
}
const respond = (bytes, wait = 0) => async url => {
  if (!bytes.has(String(url))) return new Response('', { status: 404 });
  await delay(wait);
  return new Response(bytes.get(String(url)));
};

test('a source checkout reads all ten default avatars without a network', { skip: !hasDefaults }, async t => {
  let requests = 0;
  const shop = new Workshop({ root, dataDir: await temporary(t), managed: true, autoRefresh: false,
    fetcher: async () => { requests++; throw Error('offline'); } });
  t.after(() => shop.close());
  const seed = new Map(readSeed(root, shop.version, shop.keys).document.items.map(item => [item.id, item]));
  assert.equal(names.length, 10);
  for (const name of names) {
    const avatar = await shop.avatar(name);
    assert.equal(avatar.mime, 'image/webp', name);
    assert.ok(!avatar.placeholder, name);
    assert.equal(sha256(avatar.bytes), seed.get(companionWorldPack(name)).preview.sha256, name);
    assert.equal(shop.avatarVersion(name), '');
    assert.ok(isArtFile(defaults + name.replace('.png', '.webp')), 'kept out of the MIT application files');
  }
  assert.equal(requests, 0);
});

test('a busy download queue does not hold back bundled avatars', async t => {
  const dir = await temporary(t);
  const { catalog, keys, picture } = await catalogFixture();
  for (const name of names) {
    const path = join(dir, defaults, name.replace('.png', '.webp'));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, picture(name));
  }
  const shop = new Workshop({ root: dir, dataDir: dir, managed: true, autoRefresh: false, initialCatalog: catalog, publicKeys: keys, fetcher: offline });
  t.after(() => shop.close());
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const jobs = Array.from({ length: 8 }, () => shop.smallDownload(() => blocked));
  const avatars = await Promise.all(names.map(name => shop.avatar(name)));
  release();
  await Promise.all(jobs);
  avatars.forEach((avatar, i) => assert.deepEqual([avatar.placeholder, avatar.bytes], [undefined, picture(names[i])]));

  // A damaged copy is never served as the verified picture.
  await writeFile(join(dir, defaults, 'grok.webp'), 'damaged');
  const damaged = await shop.avatar('grok.png');
  assert.equal(damaged.placeholder, true);
  assert.equal(damaged.mime, 'image/svg+xml');
});

test('a newer remote avatar keeps the bundled picture until its download succeeds', async t => {
  const dir = await temporary(t);
  const old = await catalogFixture();
  const next = await catalogFixture(1, old.p);
  await mkdir(join(dir, defaults), { recursive: true });
  await writeFile(join(dir, defaults, 'grok.webp'), old.picture('grok.png'));
  let online = false;
  const shop = new Workshop({ root: dir, dataDir: dir, managed: true, autoRefresh: false, initialCatalog: old.catalog,
    publicKeys: old.keys, avatarRetryDelays: [40], fetcher: async url => {
      if (!online) throw Error('offline');
      return respond(next.bytes)(url);
    } });
  t.after(() => shop.close());
  shop.useCatalog(next.catalog);
  const started = Date.now();
  const first = await shop.avatar('grok.png');
  assert.ok(Date.now() - started < 1000, 'a picture at hand is shown at once');
  assert.deepEqual([first.placeholder, first.bytes], [true, old.picture('grok.png')]);
  online = true;
  await until(() => shop.avatarVersion('grok.png'), 'The newer avatar was not retried');
  const second = await shop.avatar('grok.png');
  assert.deepEqual([second.placeholder, second.bytes], [undefined, next.picture('grok.png')]);
});

test('failed avatars are retried in the background and announced once', async t => {
  const dir = await temporary(t);
  const { catalog, keys, bytes, picture } = await catalogFixture();
  let failures = 2, requests = 0;
  const shop = new Workshop({ root: dir, dataDir: dir, managed: true, autoRefresh: false, initialCatalog: catalog, publicKeys: keys,
    avatarRetryDelays: [30, 60], fetcher: async url => {
      requests++;
      if (failures-- > 0) throw Error('offline');
      return respond(bytes)(url);
    } });
  const events = [];
  shop.onChange(event => events.push([event.id, event.action]));
  const placeholder = await shop.avatar('grok.png');
  assert.equal(placeholder.placeholder, true);
  assert.equal(shop.avatarVersion('grok.png'), '');
  await until(() => events.length, 'The avatar was not retried');
  assert.deepEqual(events, [['planet-character-grok', 'avatar']]);
  assert.match(shop.avatarVersion('grok.png'), /^[a-f0-9]{16}$/);
  assert.deepEqual((await shop.avatar('grok.png')).bytes, picture('grok.png'));
  assert.equal(requests, 3);

  failures = Infinity;
  await shop.avatar('qwen.png');
  await shop.close();
  const stopped = requests;
  await delay(150);
  assert.equal(requests, stopped, 'closing stops the retries');
});

for (const mode of ['slow', 'offline at first']) {
  test('Edge replaces late avatars after deleting and restoring every companion: ' + mode,
    { skip: !existsSync(edge), timeout: 90000 }, async t => {
      const dir = await mkdtemp(join(tmpdir(), 'starport-avatars-edge-'));
      const { catalog, keys, bytes } = await catalogFixture();
      let ready = mode === 'slow';
      const registry = {
        list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: false, loggedIn: false })),
        resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: false }), record() {}
      };
      const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry, muteAlerts: true,
        seedBuiltinWorkbenchCompanions: true, workshopOptions: { root: dir, managed: true, autoRefresh: false,
          initialCatalog: catalog, publicKeys: keys, avatarRetryDelays: [300],
          fetcher: async url => {
            if (!ready) throw Error('offline');
            return respond(bytes, 1500)(url);
          } } });
      let browser;
      t.after(async () => {
        try { await browser?.close(); }
        finally {
          try { await hub.close(); }
          finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
        }
      });
      const origin = 'http://127.0.0.1:' + await hub.listen();
      assert.notEqual(new URL(origin).port, '3210');
      browser = await startEdge(join(dir, 'profile'));
      const { call, evaluate, wait, click, viewport } = browser;
      await viewport(1280, 900);
      const icons = selector => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})]
        .map(img => img.complete ? img.naturalWidth : 0)`);
      const welcome = '#welcome-providers .welcome-companion-card img';
      const settled = async (selector, count, message) => {
        let seen;
        await until(async () => (seen = await icons(selector)).length === count && seen.every(width => width === 96), message, 20000)
          .catch(error => { throw Error(error.message + ' ' + JSON.stringify(seen)); });
      };
      await call('Page.navigate', { url: origin });
      await wait('document.querySelectorAll("#welcome-providers .welcome-companion-card").length === 10');
      await until(async () => (await icons(welcome)).some(width => width && width !== 96), 'No placeholder was drawn');
      await evaluate('window.avatarPage = 1');

      const request = (path, method) => fetch(origin + '/api/' + path, {
        method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: '{}' });
      for (const { id } of hub.workflows.companions()) assert.ok((await request('companions/' + id, 'DELETE')).ok);
      await wait('document.querySelectorAll("#welcome-providers .welcome-companion-card").length === 0');
      // The same action as the restore button in the companion manager.
      await evaluate(`(async () => {
        await api('/world/companions/seed', 'POST', {});
        await StarportWorkflows.load();
        StarportAgentsRoom.scheduleRender();
      })()`);
      await wait('document.querySelectorAll("#welcome-providers .welcome-companion-card").length === 10');
      ready = true;
      await settled(welcome, 10, 'Welcome avatars kept their placeholders');
      const sidebar = '#sidebar-companion-list .room-avatar img';
      await settled(sidebar, (await icons(sidebar)).length, 'Sidebar avatars kept their placeholders');
      assert.ok((await icons(sidebar)).length);
      assert.equal(await evaluate('window.avatarPage'), 1, 'the page was not reloaded');
      const planet = await (await request('world/companions', 'GET').catch(() => fetch(origin + '/api/world/companions',
        { headers: { 'X-Hub-Token': hub.token } }))).json();
      assert.ok(planet.companionAvatars.some(item => /&v=[a-f0-9]{16}$/.test(item.url)), 'consumers that cache by URL get a new one');

      // A lost image request recovers too, without an event from the server.
      await evaluate(`(() => {
        const wrap = StarportUI.avatar({ avatarImage: 'grok.png', avatar: 'G' });
        wrap.id = 'lost-avatar';
        document.body.append(wrap);
        wrap.querySelector('img').onerror?.();
        wrap.querySelector('img')?.dispatchEvent(new Event('error'));
      })()`);
      assert.equal(await evaluate('document.querySelector("#lost-avatar").textContent'), 'G');
      await settled('#lost-avatar img', 1, 'A failed image was not retried');
    });
}
