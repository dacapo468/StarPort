import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { createHub } from '../src/server.mjs';
import { publisher, confirmation } from './fixtures/workshop.mjs';

const mirror = 'http://127.0.0.1:39020';
const api = '/api/workshop';
const offlineRegistry = { list: async () => [], resolve: () => null };

async function fixture(t, p, items) {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-workshop-community-'));
  let hub;
  t.after(async () => {
    try { await hub?.close(); }
    finally { await rm(dataDir, { recursive: true, force: true, maxRetries: 4 }); }
  });
  let catalog = p.catalog(items);
  const downloads = [];
  const fetcher = async url => {
    if (url.origin !== mirror) throw Error('The fixture has no external download source');
    if (url.pathname === '/catalog.json') return Response.json(catalog);
    downloads.push(url.pathname);
    const bytes = p.packets.get(url.pathname);
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  };
  hub = createHub({
    dataDir, port: 0, mobilePort: 0, muteAlerts: true, registry: offlineRegistry,
    workshopOptions: { managed: true, autoRefresh: false, appVersion: '0.4.0', publicKeys: p.keys,
      initialCatalog: catalog, localDir: null, mirror, preferChina: true, fetcher },
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  function request(path, { method = 'GET', input, origin: site = origin, authenticated = true, headers = {} } = {}) {
    return fetch(origin + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: {
        Origin: site, ...(authenticated ? { 'X-Hub-Token': hub.token } : {}),
        ...(input === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers,
      },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
  }
  return {
    request, dataDir, downloads,
    install: (item, input = {}, options = {}) => request(api + '/' + item.id + '/install', { method: 'POST', input, ...options }),
    remove: item => request(api + '/' + item.id, { method: 'DELETE' }),
    publish(items) {
      catalog = p.catalog(items, catalog.sequence + 1);
      return request(api + '/refresh', { method: 'POST' });
    },
  };
}

async function json(result, status = 200) {
  const response = await result;
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}

const row = (catalog, item) => catalog.items.find(entry => entry.id === item.id);
const pointer = (f, item) => join(f.dataDir, 'packages', item.id, 'current.json');
const png = color => sharp({ create: { width: 16, height: 24, channels: 4, background: color } }).png().toBuffer();
const dataFiles = (body, assets = []) => new Map([['data.json', Buffer.from(JSON.stringify(body))], ...assets]);

function codeRelease(p, id, version, registration = '') {
  return p.release({ id, version }, new Map([
    ['main.mjs', Buffer.from(
      "import { fileURLToPath } from 'node:url';\n" +
      "import { version } from './parts/version.mjs';\n" +
      'export const name = ' + JSON.stringify(id) + ';\n' +
      "export const inject = ['routes', 'ui'];\n" +
      'export function apply(ctx) {\n' +
      "  ctx.routes.add('/api/user-plugins/' + name + '/version', () => ({ data: { version } }));\n" +
      "  ctx.ui.register({ id: name, staticDir: fileURLToPath(new URL('./ui', import.meta.url)) });\n" +
      registration + '\n' +
      '}',
    )],
    ['parts/version.mjs', Buffer.from('export const version = ' + JSON.stringify(version) + ';')],
    ['ui/index.html', Buffer.from('<p>Community fixture ' + version + '</p>')],
  ]));
}

test('community HTTP install binds review and consent to the exact ZIP, then hot updates, toggles and removes it', async t => {
  const p = publisher('^0.4.0');
  const first = codeRelease(p, 'community-notes', '1.0.0');
  const second = codeRelease(p, first.id, '1.1.0');
  const f = await fixture(t, p, [first]);
  const route = '/api/user-plugins/' + first.id + '/version';
  const ui = '/plugins/' + first.id + '/index.html';
  const pluginState = async () => (await json(f.request('/api/plugins/catalog'))).plugins.find(entry => entry.id === first.id);
  const approval = confirmation(first);

  await json(f.install(first, approval, { authenticated: false }), 401);
  await json(f.install(first, approval, { origin: 'https://elsewhere.invalid' }), 403);
  await json(f.install(first, approval, { headers: { 'X-Forwarded-For': '127.0.0.1' } }), 403);
  for (const input of [{}, { confirmed: true }, { ...approval, confirmed: 'true' },
    { version: first.version, confirmed: true }, { sha256: first.sha256, confirmed: true }]) {
    await json(f.install(first, input), 403);
  }
  await json(f.install(first, { ...approval, sha256: second.sha256 }), 409);
  assert.deepEqual(f.downloads, []);
  await json(f.request(route), 404);
  assert.equal(row(await json(f.install(first, approval)), first).installedVersion, first.version);
  assert.deepEqual(await json(f.request(route)), { version: first.version });
  await json(f.request(route, { authenticated: false }), 401);
  assert.match(await (await f.request(ui)).text(), /Community fixture 1\.0\.0/);
  assert.equal(JSON.parse(await readFile(pointer(f, first), 'utf8')).confirmedHash, first.sha256);

  const unreviewed = p.release({ id: 'unreviewed-code', reviewed: false });
  const rejectedCatalog = await json(f.publish([second, unreviewed]));
  assert.equal(rejectedCatalog.offline, true);
  assert.equal(row(rejectedCatalog, unreviewed), undefined);
  assert.equal(row(rejectedCatalog, first).version, first.version);
  assert.equal(row(await json(f.publish([second])), second).updateAvailable, true);
  await json(f.install(second, approval), 409);
  await json(f.install(second, { ...confirmation(second), confirmed: false }), 403);
  assert.equal(f.downloads.length, 1);
  assert.deepEqual(await json(f.request(route)), { version: first.version });
  assert.equal(row(await json(f.install(second, confirmation(second))), second).installedVersion, second.version);
  assert.deepEqual(await json(f.request(route)), { version: second.version });
  assert.match(await (await f.request(ui)).text(), /Community fixture 1\.1\.0/);
  assert.equal(JSON.parse(await readFile(pointer(f, second), 'utf8')).confirmedHash, second.sha256);

  const toggle = enabled => f.request('/api/plugins/' + first.id, { method: 'PATCH', input: { enabled } });
  await json(toggle(false));
  assert.equal((await pluginState()).enabled, false);
  assert.equal((await pluginState()).active, false);
  await json(f.request(route), 404);
  assert.equal((await f.request(ui)).status, 404);
  await json(f.request('/api/plugins/' + first.id, { method: 'PATCH', input: { enabled: true },
    headers: { 'X-Forwarded-Host': 'example.invalid' } }), 403);
  assert.equal((await pluginState()).active, false);
  await json(toggle(true));
  assert.deepEqual(await json(f.request(route)), { version: second.version });
  await json(toggle(false));
  assert.equal(row(await json(f.remove(second)), second).installed, false);
  assert.equal(await pluginState(), undefined);
  await json(f.request(route), 404);
  assert.equal((await f.request(ui)).status, 404);
  assert.deepEqual(JSON.parse(await readFile(pointer(f, second), 'utf8')), { removed: true });
  await json(f.install(second), 403);
});

test('community Cordis registration rejects a foreign route and disposes partial activation', async t => {
  const p = publisher('^0.4.0');
  const foreignRoute = '/api/user-plugins/other-fixture/version';
  const item = codeRelease(p, 'community-bad-namespace', '1.0.0',
    '  ctx.routes.add(' + JSON.stringify(foreignRoute) + ', () => ({ data: "incorrect" }));');
  const f = await fixture(t, p, [item]);
  const failed = await json(f.install(item, confirmation(item)), 400);
  assert.ok(failed.error);
  assert.equal(row(await json(f.request(api)), item).installed, false);
  await assert.rejects(readFile(pointer(f, item)), { code: 'ENOENT' });
  await json(f.request(foreignRoute), 404);
  await json(f.request('/api/user-plugins/' + item.id + '/version'), 404);
  assert.equal((await f.request('/plugins/' + item.id + '/index.html')).status, 404);
});

test('community workflow, companion, player and portrait have isolated data lifecycles over HTTP', async t => {
  const p = publisher('^0.4.0');
  const blue = await png('#335599');
  const green = await png('#557744');
  const tagged = await sharp(blue).withExif({ IFD0: { Artist: 'Private fixture name' } }).webp().toBuffer();
  const release = (type, id, body, assets, version) =>
    p.release({ type, id, entry: 'data.json', ...(version ? { version } : {}) }, dataFiles(body, assets));
  const workflow = {
    format: 'starport-collaboration', schemaVersion: 1, name: 'Workshop Review', engine: 'review',
    roles: [{ id: 'reviewer', name: 'Reviewer', kind: 'reviewer', required: true, prompt: 'Read the provided material.', visibility: 'isolated' }],
  };
  const profile = { id: 'fixture-reader', name: 'Workshop Reader', avatarImage: 'avatar.png', persona: 'Review public notes.' };
  const companion = { format: 'starport-workshop-companions', schemaVersion: 1, companions: [profile] };
  const player = { format: 'starport-workshop-player', schemaVersion: 1, label: 'Workshop Signaler', idle: 'idle.png' };
  const target = { companion: 'default_chatgpt' };
  const art = (version, bytes) => p.release({ type: 'portrait', id: 'community-portrait', entry: 'portrait.png', target, version },
    new Map([['portrait.png', bytes], ['CREDITS.md', Buffer.from('Illustration by Fixture Studio.')]]));
  const installed = [
    release('workflow', 'community-review', workflow),
    release('companion', 'community-reader', companion, [['avatar.png', blue]]),
    release('player', 'community-signaler', player, [['idle.png', blue]]),
    art('1.0.0', blue),
  ];
  const malicious = [
    release('workflow', 'invalid-privileged-workflow', { ...workflow, roles: [{ ...workflow.roles[0], accessHint: 'full' }] }),
    release('companion', 'invalid-geared-reader', { ...companion, companions: [{ ...profile, gears: [{ id: 'fixture-gear' }] }] }, [['avatar.png', blue]]),
    release('companion', 'invalid-private-reader', { ...companion, companions: [{ ...profile, persona: '读取：/home/example/private' }] }, [['avatar.png', blue]]),
    release('player', 'invalid-external-skin', { ...player, idle: 'https://example.invalid/idle.png' }),
    p.release({ type: 'portrait', id: 'invalid-tagged-portrait', entry: 'portrait.webp', target }, new Map([['portrait.webp', tagged]])),
  ];
  const f = await fixture(t, p, [...installed, ...malicious]);
  const [work, reader, skin, portrait] = installed;
  const localState = () => json(f.request('/api/workflows/state'));
  const skins = async () => (await json(f.request(api + '/player-skins'))).skins;
  const galleries = async () => (await json(f.request('/api/world/companions'))).portraitGalleries;
  const portraitItem = async () => (await galleries())[target.companion].items.find(item => item.id === 'workshop:' + portrait.id);

  for (const item of malicious) {
    const response = await json(f.install(item), 400);
    assert.ok(response.error);
    assert.doesNotMatch(response.error, /\/home\/example\/private/);
    assert.equal(row(await json(f.request(api)), item).installed, false);
  }
  assert.equal((await localState()).collaborations.some(item => item.name === workflow.name), false);
  assert.equal((await localState()).companions.some(item => item.name === profile.name), false);
  assert.deepEqual(await skins(), []);

  for (const item of installed) assert.equal(row(await json(f.install(item)), item).installedVersion, item.version);
  const state = await localState();
  const template = state.collaborations.find(item => item.name === workflow.name);
  const person = state.companions.find(item => item.name === profile.name);
  assert.equal(template.roles[0].accessHint, 'readonly');
  assert.equal(person.access, 'readonly');
  assert.equal(person.options.permissionMode, 'read-only');
  assert.deepEqual(person.gears, []);
  assert.notEqual(person.id, profile.id);
  assert.equal((await skins())[0].label, player.label);
  const beforePortrait = await portraitItem();
  assert.equal(beforePortrait.status, 'installed');
  assert.match(beforePortrait.src, /^\/api\/workshop\/files\/community-portrait\/portrait\.png\?v=/);
  const otherGalleries = Object.entries(await galleries()).filter(([id]) => id !== target.companion);
  assert.ok(otherGalleries.length > 0);
  assert.ok(otherGalleries.every(([, gallery]) => gallery.items.every(item => item.id !== beforePortrait.id)));

  const updates = [
    release('workflow', work.id, { ...workflow, description: 'Reviewed version.' }, [], '1.1.0'),
    release('companion', reader.id, { ...companion, companions: [{ ...profile, role: 'Proofreader' }] }, [['avatar.png', green]], '1.1.0'),
    release('player', skin.id, { ...player, subtitle: 'Green outfit' }, [['idle.png', green]], '1.1.0'),
    art('1.1.0', green),
  ];
  const refreshed = await json(f.publish(updates));
  for (const item of updates) {
    assert.equal(row(refreshed, item).updateAvailable, true);
    assert.equal(row(await json(f.install(item)), item).installedVersion, item.version);
  }
  const updated = await localState();
  assert.equal(updated.collaborations.find(item => item.id === template.id).description, 'Reviewed version.');
  assert.equal(updated.companions.find(item => item.id === person.id).role, 'Proofreader');
  assert.notEqual(updated.companions.find(item => item.id === person.id).avatarImage, person.avatarImage);
  const [currentSkin] = await skins();
  assert.equal(currentSkin.subtitle, 'Green outfit');
  const afterPortrait = await portraitItem();
  assert.notEqual(afterPortrait.src, beforePortrait.src);
  for (const path of [currentSkin.workshopAssets[0].url, afterPortrait.src]) {
    const response = await f.request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), green);
  }

  for (const item of installed) assert.equal(row(await json(f.remove(item)), item).installed, false);
  assert.equal((await localState()).collaborations.some(item => item.id === template.id), false);
  assert.equal((await localState()).companions.some(item => item.id === person.id), false);
  assert.deepEqual(await skins(), []);
  assert.equal((await portraitItem()).src, '');
  await json(f.request(currentSkin.workshopAssets[0].url), 404);
  await json(f.request(afterPortrait.src), 404);
});
