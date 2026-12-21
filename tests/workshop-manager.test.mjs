import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { PluginHost } from '../src/plugins.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { handleWorkshop } from '../src/workshop/http.mjs';
import { mirrorName, WorkshopSources } from '../src/workshop/sources.mjs';
import { verifyCatalog } from '../src/workshop/format.mjs';
import { publisher, confirmation, currentCatalog } from './fixtures/workshop.mjs';

async function fixture(t, p, items) {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-workshop-transaction-'));
  const settings = new Map();
  const store = {
    setting: (key, fallback) => settings.has(key) ? settings.get(key) : fallback,
    setSetting: (key, value) => settings.set(key, value),
  };
  const seed = p.catalog(items);
  const f = { dataDir, requests: [], remote: seed };
  const fetcher = async (url, init) => {
    f.requests.push(url.pathname);
    assert.equal(init.redirect, 'manual');
    if (f.offline || url.hostname !== '127.0.0.1') throw Error('unavailable');
    if (url.pathname === '/' + currentCatalog) return Response.json(f.remote);
    if (f.gate) await f.gate;
    const bytes = p.packets.get(url.pathname);
    return bytes ? new Response(bytes) : new Response('', { status: 404 });
  };
  f.close = async () => { await f.workshop?.close(); await f.plugins?.close(); f.workshop = f.plugins = null; };
  f.open = async () => {
    await f.close();
    const workshop = f.workshop = new Workshop({ root: dataDir, dataDir, store, managed: true,
      autoRefresh: false, initialCatalog: seed, publicKeys: p.keys, fetcher, mirror: 'http://127.0.0.1:39020/' });
    f.plugins = new PluginHost({ dataDir, dir: join(dataDir, 'none'), services: { store, workshop } });
    await workshop.start({ plugins: f.plugins, data: { reconcile() {} } });
    return workshop;
  };
  f.route = id => f.plugins.handle('GET', '/api/user-plugins/' + id + '/version');
  f.pointer = id => join(dataDir, 'packages', id, 'current.json');
  f.publish = async (items, sequence = f.remote.sequence + 1) => {
    f.remote = p.catalog(items, sequence);
    const catalog = await f.workshop.refresh();
    assert.equal(catalog.error, '');
    return catalog;
  };
  t.after(async () => { await f.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 4 }); });
  await f.open();
  return f;
}

test('three proxy failures skip additional remote sources and still verify the signed local directory', async t => {
  const p = publisher(), item = p.release(), catalog = p.catalog([item]);
  const localDir = await mkdtemp(join(tmpdir(), 'starport-workshop-offline-'));
  t.after(() => rm(localDir, { recursive: true, force: true }));
  const name = join(localDir, 'catalog.json');
  const validate = bytes => verifyCatalog(JSON.parse(bytes), p.keys);
  for (const reason of ['proxy_auth', 'proxy_unreachable', 'proxy_unsupported']) {
    const attempts = [];
    const sources = new WorkshopSources({ localDir, mirror: 'https://mirror.test/', preferChina: true,
      fetcher: async url => { attempts.push(url.hostname); throw Object.assign(Error('fixture'), { reason }); } });
    await writeFile(name, JSON.stringify(catalog));
    assert.deepEqual(await sources.get(null, { validate }), catalog);
    assert.deepEqual(attempts, ['mirror.test']);
    assert.equal(sources.activeSource, 'local');
    await writeFile(name, JSON.stringify({ ...catalog, sequence: catalog.sequence + 1 }));
    await assert.rejects(sources.get(null, { validate }));
    assert.equal(attempts.length, 2);
  }
});

test('community code requires local explicit consent for the exact digest, including upgrade and reinstall', async t => {
  const p = publisher(), one = p.release(), two = p.release({ version: '1.0.1' });
  const f = await fixture(t, p, [one]), w = f.workshop;
  const api = (local, input) => handleWorkshop({ workshop: w, path: '/api/workshop/' + one.id + '/install',
    method: 'POST', local, read: () => input });
  for (const request of [{}, { confirmed: true }, { ...confirmation(one), confirmed: 'true' },
    { automatic: true, url: 'file:///ignored' }, { ...confirmation(one), confirmed: false }]) {
    await assert.rejects(api(true, request), { status: 403 });
  }
  await assert.rejects(api(false, confirmation(one)), { status: 403 });
  await assert.rejects(w.ensure(one.id), { status: 403 });
  assert.deepEqual(f.requests, []);
  await api(true, confirmation(one));
  assert.deepEqual(await f.route(one.id), { data: one.version });
  assert.equal(JSON.parse(await readFile(f.pointer(one.id))).confirmedHash, one.sha256);
  await f.publish([two]);
  await assert.rejects(api(true, confirmation(one)), { status: 409 });
  await assert.rejects(api(true, { version: two.version, sha256: two.sha256 }), { status: 403 });
  await api(true, confirmation(two));
  assert.deepEqual(await f.route(one.id), { data: two.version });
  await w.remove(one.id);
  await assert.rejects(api(true, {}), { status: 403 });
  assert.equal(await f.route(one.id), null);
  assert.deepEqual(JSON.parse(await readFile(f.pointer(one.id))), { removed: true });
});

test('commit and remove failures restore the running Cordis version and durable pointer, including restart', async t => {
  const p = publisher(), one = p.release(), two = p.release({ version: '1.1.0' });
  const f = await fixture(t, p, [one]), w = f.workshop;
  await w.install(one.id, confirmation(one));
  const old = await readFile(f.pointer(one.id));
  await f.publish([two]);
  w.storage.commit = async () => { throw Error('Simulated disk full'); };
  await assert.rejects(w.install(one.id, confirmation(two)));
  assert.deepEqual(await f.route(one.id), { data: one.version });
  assert.deepEqual(await readFile(f.pointer(one.id)), old);
  assert.equal(existsSync(join(f.dataDir, 'packages', one.id, two.version)), false);
  await assert.rejects(w.remove(one.id));
  assert.deepEqual(await f.route(one.id), { data: one.version });
  f.offline = true;
  const restarted = await f.open();
  assert.deepEqual(await f.route(one.id), { data: one.version });
  assert.equal(restarted.get(one.id).updateAvailable, true);
  const catalog = await restarted.refresh();
  assert.equal(catalog.offline, true);
  assert.equal(catalog.activeSource, 'cache');
  assert.equal(catalog.items[0].version, two.version);
});

test('a disabled plugin update and restart do not evaluate the module until explicitly enabled', async t => {
  const p = publisher(), one = p.release();
  const two = p.release({ version: '1.1.0' }, new Map([['main.mjs', Buffer.from('throw Error("dormant module executed")')]]));
  const f = await fixture(t, p, [one]), w = f.workshop;
  await w.install(one.id, confirmation(one));
  await f.plugins.setEnabled(one.id, false);
  await f.publish([two]);
  await w.install(two.id, confirmation(two));
  assert.equal(w.get(two.id).installedVersion, two.version);
  const restarted = await f.open();
  assert.equal(restarted.errors.size, 0);
  assert.equal(f.plugins.listCatalog().plugins[0].active, false);
  await assert.rejects(f.plugins.setEnabled(one.id, true), /dormant module executed/);
  await restarted.remove(one.id);
});

test('a cached or dormant plugin is reverified before enabling, including every imported module', async t => {
  const p = publisher(), one = p.release(), two = p.release({ version: '1.1.0' });
  const f = await fixture(t, p, [one]), w = f.workshop;
  await w.install(one.id, confirmation(one));
  for (const item of [one, two]) {
    await f.plugins.setEnabled(item.id, false);
    if (item === two) {
      await f.publish([item]);
      await w.install(item.id, confirmation(item));
    }
    const file = join(f.dataDir, 'packages', item.id, item.version, item === one ? 'parts/version.mjs' : 'main.mjs');
    await writeFile(file, '\n// changed while disabled', { flag: 'a' });
    await assert.rejects(f.plugins.setEnabled(item.id, true), /哈希/);
    assert.equal(await f.route(item.id), null);
    assert.equal(w.get(item.id).repair, true);
    assert.equal(f.plugins.listCatalog().plugins.some(plugin => plugin.id === item.id), false);
    await w.install(item.id, confirmation(item));
    assert.equal(w.get(item.id).repair, false);
    assert.equal(await f.route(item.id), null);
    await f.plugins.setEnabled(item.id, true);
    assert.deepEqual(await f.route(item.id), { data: item.version });
  }
});

test('the sidecar reuses local bytes, finds new online releases and never masks a cached update', async t => {
  const p = publisher(), one = p.release(), two = p.release({ version: '1.1.0' });
  const f = await fixture(t, p, [one]), w = f.workshop;
  w.sources.localDir = f.dataDir;
  await mkdir(join(f.dataDir, 'packages'), { recursive: true });
  await writeFile(join(f.dataDir, currentCatalog), JSON.stringify(p.catalog([one])));
  await writeFile(join(f.dataDir, mirrorName(one)), p.packets.get('/' + mirrorName(one)));
  await w.install(one.id, confirmation(one));
  assert.deepEqual(f.requests, []);
  const online = await f.publish([two]);
  assert.equal(online.activeSource, 'cn');
  assert.equal(online.items[0].updateAvailable, true);
  assert.equal(w.entries('plugin')[0].version, one.version);
  f.remote = p.catalog([one], 3);
  assert.match((await w.refresh()).error, /版本过旧/);
  f.offline = true;
  const listing = await w.refresh();
  assert.equal(listing.activeSource, 'cache');
  assert.equal(listing.items[0].version, two.version);
});

test('dependencies prevent cycles, breaking updates and accidental removal; failed restorations stay removable', async t => {
  const p = publisher(), a = p.release({ id: 'lib' }), b = p.release({ id: 'middle', dependencies: { lib: '^1.0.0' } });
  const c = p.release({ id: 'client', dependencies: { middle: '*' } });
  const f = await fixture(t, p, [a, b, c]), w = f.workshop;
  await assert.rejects(w.install(c.id, confirmation(c)), { status: 409 });
  for (const item of [a, b, c]) await w.install(item.id, confirmation(item));
  const cycle = p.release({ id: a.id, version: '1.1.0', dependencies: { client: '*' } });
  await f.publish([cycle, b, c]);
  await assert.rejects(w.install(a.id, confirmation(cycle)), /循环/);
  await assert.rejects(w.remove(a.id), /middle/);
  const breaking = p.release({ id: a.id, version: '2.0.0' });
  await f.publish([breaking, b, c]);
  await assert.rejects(w.install(a.id, confirmation(breaking)), /middle/);
  const folder = join(f.dataDir, 'packages', a.id, a.version);
  await f.close();
  await writeFile(join(folder, 'extra.mjs'), 'unexpected');
  const restored = await f.open();
  for (const item of [a, b, c]) assert.equal(restored.get(item.id).repair, true);
  for (const item of [c, b]) await restored.remove(item.id);
  await assert.rejects(restored.remove(a.id), { status: 409 });
  assert.equal(existsSync(join(folder, 'extra.mjs')), true);
  assert.ok(!restored.get(a.id).installed);
});

test('unsupported versions and Windows case aliases are rejected before writing any package files', async t => {
  const p = publisher();
  assert.throws(() => p.release({ version: '1.0.0-A' }), /版本/);
  assert.throws(() => p.release({ version: '1.0.0+build' }), /版本/);
  const item = p.release({ engine: '>=2.0.0' });
  const f = await fixture(t, p, [item]);
  await assert.rejects(f.workshop.install(item.id, confirmation(item)), { status: 409 });
  assert.deepEqual(f.requests, []);
});

test('a corrupted ZIP or mutated installed file never runs and a clean reinstall repairs the same release', async t => {
  const p = publisher(), one = p.release(), f = await fixture(t, p, [one]);
  const path = '/' + mirrorName(one), original = p.packets.get(path), bad = Buffer.from(original);
  bad[80] ^= 1;
  p.packets.set(path, bad);
  await assert.rejects(f.workshop.install(one.id, confirmation(one)), /SHA-256/);
  assert.equal(existsSync(f.pointer(one.id)), false);
  p.packets.set(path, original);
  await f.workshop.install(one.id, confirmation(one));
  await f.close();
  const damaged = join(f.dataDir, 'packages', one.id, one.version, one.entry);
  await writeFile(damaged, 'throw Error("should never run")');
  const w = await f.open();
  assert.equal(w.get(one.id).repair, true);
  assert.match(w.get(one.id).error, /哈希/);
  assert.equal(await f.route(one.id), null);
  await w.install(one.id, confirmation(one));
  assert.deepEqual(await f.route(one.id), { data: one.version });
  assert.equal(w.get(one.id).repair, false);
});

test('concurrent installs coalesce and changing the signed listing in flight cancels stale activation', async t => {
  const p = publisher(), one = p.release(), two = p.release({ version: '1.1.0' });
  const f = await fixture(t, p, [one]), w = f.workshop;
  const gate = Promise.withResolvers();
  f.gate = gate.promise;
  const pending = [w.install(one.id, confirmation(one)), w.install(one.id, confirmation(one))];
  try {
    await assert.rejects(w.remove(one.id), { status: 409 });
    await f.publish([two]);
  } finally { gate.resolve(); }
  for (const result of await Promise.allSettled(pending)) assert.equal(result.status, 'rejected');
  assert.equal(f.requests.filter(path => path.endsWith('.zip')).length, 1);
  assert.equal(await f.route(one.id), null);
  assert.equal(existsSync(f.pointer(one.id)), false);
});

test('untrusted catalogs cannot replace the cache and a removed package stays removed after restart', async t => {
  const p = publisher(), item = p.release(), f = await fixture(t, p, []);
  await f.publish([item]);
  await f.workshop.install(item.id, confirmation(item));
  await f.workshop.remove(item.id);
  const cached = join(f.dataDir, 'packages', currentCatalog);
  const good = await readFile(cached);
  f.remote = { ...p.catalog([], 3), sequence: 8 };
  const response = await f.workshop.refresh();
  assert.ok(response.offline);
  assert.match(response.error, /签名/);
  assert.deepEqual(await readFile(cached), good);
  const w = await f.open();
  assert.equal(w.get(item.id).installed, false);
  assert.equal(w.tombstones.has(item.id), true);
  assert.equal(await f.route(item.id), null);
});

test('community portraits reject embedded identity metadata as well as executable payloads', async t => {
  const p = publisher(), data = { id: 'moonlight', type: 'portrait', entry: 'picture.png', target: { companion: 'default_chatgpt' } };
  const raw = sharp({ create: { width: 12, height: 16, channels: 3, background: '#615468' } });
  const tagged = await raw.clone().withExif({ IFD0: { Artist: 'Test identity' } }).png().toBuffer();
  const bad = p.release(data, new Map([[data.entry, tagged]]));
  const f = await fixture(t, p, [bad]);
  await assert.rejects(f.workshop.install(bad.id));
  assert.equal(f.workshop.installed().length, 0);
  const clean = p.release({ ...data, version: '1.0.1' }, new Map([[data.entry, await raw.png().toBuffer()]]));
  await f.publish([clean]);
  await f.workshop.install(clean.id);
  assert.ok(f.workshop.file(clean.id, clean.entry));
  await f.publish([]);
  let event;
  f.workshop.onChange(packet => { event = packet; });
  await f.workshop.remove(clean.id);
  assert.equal(event.item.type, 'portrait');
  assert.equal(event.item.installed, false);
});
