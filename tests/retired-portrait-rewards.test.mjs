import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { sanitizeBondPack } from '../public/world/engine/bond-pack.js';

test('retired portrait definitions do not break personalities or register media', () => {
  const media = new Set(), retiredMedia = new Set();
  const old = { schemaVersion: 1, personality: 'tsundere', portraits: [
    { id: 'visit', title: 'Visit', unlockLevel: 4, image: 'assets/visit.png' }
  ] };
  const pack = sanitizeBondPack(old, { media, retiredMedia });
  assert.equal(pack.personality, 'tsundere');
  assert.equal('portraits' in pack, false);
  assert.deepEqual([...media], []);
  assert.deepEqual([...retiredMedia], ['assets/visit.png']);
  old.portraits[0].image = '../bad.png';
  assert.throws(() => sanitizeBondPack(old));
});

test('upgrading keeps the ordinary binding once, ignores rewards and preserves bond progression', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-retired-portraits-'));
  const options = { dataDir, port: 0, mobilePort: 0, registry: {
    list: async () => [], resolve: () => null, record() {}
  } };
  let hub, origin;
  t.after(async () => {
    await hub?.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });
  async function start() {
    hub = createHub(options);
    origin = 'http://127.0.0.1:' + await hub.listen();
    await hub.plugins.queue;
  }
  function request(path, body) {
    return fetch(origin + '/api/world/' + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token, Origin: origin }
    });
  }
  async function api(path, body) {
    const res = await request(path, body);
    assert.equal(res.status < 300, true, await res.clone().text());
    return res.json();
  }
  await start();
  const companionId = hub.workflows.createCompanion({ name: 'Test', provider: 'codex' }).id;
  const templates = origin + '/api/templates/companions/';
  const headers = { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token, Origin: origin };
  const bundle = await (await fetch(templates + companionId + '/export', { headers })).json();
  bundle.template.bondPack = { schemaVersion: 1, personality: 'tsundere', portraits: [
    { id: 'visit', title: 'Visit', unlockLevel: 4, image: 'assets/visit.png' }
  ] };
  bundle.assets.bond = { 'assets/visit.png': { dataBase64: 'unused' } };
  const upload = () => fetch(templates + 'import', { method: 'POST', headers, body: JSON.stringify(bundle) });
  const imported = await upload();
  assert.equal(imported.status, 201, await imported.clone().text());
  const importedPack = (await imported.json()).imported[0].bondPack;
  assert.equal(importedPack.personality, 'tsundere');
  assert.equal('portraits' in importedPack, false);
  bundle.assets.bond['assets/extra.png'] = { dataBase64: 'unused' };
  assert.equal((await upload()).status, 400);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WlX8AAAAASUVORK5CYII=';
  for (const name of ['mine.png', 'other.png']) await api('portrait', { name, data: png });
  const { db } = hub.store;
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='companion_bond_portraits'").get(), undefined);
  hub.intimacy.ensureTx(companionId, new Date().toISOString());
  db.prepare('UPDATE companion_bonds SET points=1000,level=4 WHERE companion_id=?').run(companionId);
  db.exec(`CREATE TABLE companion_portrait_choices(companion_id TEXT,scope_id TEXT,portrait_id TEXT,ordinary_filename TEXT);
    CREATE TABLE companion_bond_portraits(companion_id TEXT, portrait_id TEXT);`);
  db.prepare("INSERT INTO companion_bond_portraits VALUES(?, 'visit')").run(companionId);
  db.prepare("INSERT INTO companion_portrait_choices VALUES(?, '', 'visit','mine.png'), (?, 'project','', 'other.png')").run(companionId, companionId);
  await hub.close();
  await start();
  const summary = await api('companions');
  assert.equal(summary.portraitBindings[companionId], 'mine.png');
  assert.equal('bondPortraits' in summary, false);
  for (const path of ['bond-portraits', 'bond-portrait-asset']) {
    assert.equal((await request(path + '?companionId=' + companionId)).status, 404);
  }
  const update = hub.intimacy.awardTx({
    companionId, roomId: 'default', source: 'milestone', delta: 1200, dedupeKey: 'level-five'
  });
  assert.equal(update.leveledUp, true);
  assert.equal(update.bond.level, 5);
  assert.equal('newPortraits' in update, false);
  assert.equal(hub.store.db.prepare('SELECT count(*) n FROM companion_bond_portraits').get().n, 1);
  await api('companion-sync', { companionId, portrait: 'other.png' });
  await hub.close();
  await start();
  assert.equal((await api('companions')).portraitBindings[companionId], 'other.png');
  assert.equal(hub.intimacy.summary(companionId).level, 5);
});
