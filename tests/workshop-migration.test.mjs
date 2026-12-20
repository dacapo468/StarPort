import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { cleanup, migrate } from '../scripts/workshop-migrate.mjs';
import { sha256 } from '../src/workshop/archive.mjs';
import { canonical, verifyItem, verifyManifest } from '../src/workshop/format.mjs';
import semver from 'semver';
import { createHub } from '../src/server.mjs';

const root = resolve(import.meta.dirname, '..');
const load = name => JSON.parse(readFileSync(join(root, 'src/workshop', name)));
const plan = load('legacy.json'), keys = load('keys.json');
function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'starport-workshop-upgrade-'));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
  return path;
}
function write(root, name, bytes) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

test('every 0.3.x migration entry is bound to a signed manifest; common notices carry no code or art', () => {
  assert.deepEqual(Object.keys(plan.versions).sort().map(v => [v, plan.versions[v].length]), [
    ['0.3.0', 47], ['0.3.1', 47], ['0.3.2', 47], ['0.3.3', 72], ['0.3.4', 73], ['0.3.5', 73],
  ]);
  const notices = new Set();
  for (const { item, manifest, inputs } of Object.values(plan.plans)) {
    verifyItem(item, keys);
    verifyManifest(manifest, item);
    assert.equal(item.manifestSha256, sha256(canonical(manifest) + '\n'));
    for (const [name, input] of Object.entries(inputs)) {
      if (plan.notices[input.digest]) {
        assert.match(name, /^public\/world\/.*(?:LICENSE\.md|LICENSE\.txt|gallery\.json)$/);
        assert.equal(sha256(Buffer.from(plan.notices[input.digest], 'base64')), manifest.files[name]);
        notices.add(input.digest);
      }
    }
  }
  assert.deepEqual([...notices].sort(), Object.keys(plan.notices).sort());
});

test('changed notices are recoverable, altered code blocks upgrade, and retry preserves removal and unrelated files', t => {
  const dir = temp(t), app = join(dir, 'app'), data = join(dir, 'data');
  const version = '0.3.5';
  write(app, 'starport-release.json', JSON.stringify({ app: 'StarPort', version }));
  const list = plan.versions[version].filter(key => ['portrait-chatgpt', 'focus-timer'].includes(plan.plans[key].item.id))
    .sort((a, b) => plan.plans[b].item.id.localeCompare(plan.plans[a].item.id));
  assert.equal(list.length, 2);
  const small = { ...plan, versions: { [version]: list } };
  const portrait = plan.plans[list[0]];
  write(app, portrait.item.entry, readFileSync(join(root, portrait.item.entry)));
  write(app, 'public/world/CHARACTER-ART-LICENSE.md', 'Old notice, locally edited.');
  write(app, 'src/plugins/focus-timer.mjs', 'Locally modified fixture, do not load.');
  assert.throws(() => migrate(app, small, data), /focus-timer/);
  assert.ok(!existsSync(join(data, 'packages', portrait.item.id, 'current.json')));
  assert.ok(existsSync(join(app, portrait.item.entry)));
  const single = { ...plan, versions: { [version]: [list[0]] } };
  const result = migrate(app, single, data);
  assert.equal(result.migrated, 1);
  const target = join(data, 'packages', portrait.item.id);
  const notice = 'public/world/CHARACTER-ART-LICENSE.md';
  assert.equal(sha256(readFileSync(join(target, portrait.item.version, notice))), portrait.manifest.files[notice]);
  const retry = migrate(app, single, data);
  assert.equal(retry.skipped, 1);
  assert.deepEqual(retry.files, result.files);
  write(app, 'public/world/companion-portraits/unrelated.png', 'User file');
  const migrated = join(target, portrait.item.version, portrait.item.entry);
  rmSync(migrated);
  assert.throws(() => cleanup(app, single, retry, data), /Incomplete migration/);
  assert.ok(existsSync(join(app, portrait.item.entry)));
  assert.equal(migrate(app, single, data).migrated, 1);
  assert.equal(sha256(readFileSync(migrated)), portrait.manifest.files[portrait.item.entry]);
  writeFileSync(migrated, 'changed after retry');
  assert.throws(() => cleanup(app, single, retry, data), /Incomplete migration/);
  assert.ok(existsSync(join(app, portrait.item.entry)));
  const repaired = migrate(app, single, data);
  assert.equal(repaired.migrated, 1);
  cleanup(app, single, repaired, data);
  assert.equal(sha256(readFileSync(migrated)), portrait.manifest.files[portrait.item.entry]);
  assert.equal(readFileSync(join(app, notice), 'utf8'), 'Old notice, locally edited.');
  assert.equal(readFileSync(join(app, 'public/world/companion-portraits/unrelated.png'), 'utf8'), 'User file');
  assert.ok(!existsSync(join(app, portrait.item.entry)));
  write(target, 'current.json', '{"removed":true}');
  assert.equal(migrate(app, single, data).migrated, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(target, 'current.json'))), { removed: true });
  write(app, 'starport-release.json', JSON.stringify({ app: 'StarPort', version: '0.2.0' }));
  assert.throws(() => migrate(app, single, data), /0.3.5/);
});

// Optional integration run on the publisher's machine. Archives are never
// checked in, executed, cleaned up, or even written to by this test.
for (const legacyRoot of JSON.parse(process.env.STARPORT_WORKSHOP_LEGACY_DIRS || '[]')) {
  const version = JSON.parse(readFileSync(join(legacyRoot, 'starport-release.json'))).version;
  test('original Windows release ' + version + ' upgrades offline and starts all migrated packages', async t => {
    const dataDir = temp(t);
    const { migrated, skipped } = migrate(legacyRoot, plan, dataDir);
    assert.equal(migrated, plan.versions[version].length);
    assert.equal(skipped, 0);
    const requests = [];
    const hub = createHub({ dataDir, port: 0, mobilePort: 0, muteAlerts: true,
      registry: { list: async () => [], resolve: () => null },
      workshopOptions: { managed: true, autoRefresh: false, localDir: '',
        fetcher: url => { requests.push(url); throw Error('Offline'); } } });
    try {
      await hub.listen();
      assert.deepEqual(Object.fromEntries(hub.workshop.errors), {});
      assert.equal(hub.workshop.installed().length, migrated);
      const catalog = hub.workshop.catalog().items;
      const expected = ['edge-bridge'];
      const settings = hub.plugins.listCatalog().plugins;
      if (version >= '0.3.4') {
        const old = plan.versions[version].map(key => plan.plans[key].item).find(i => i.id === 'computer-use');
        const current = catalog.find(i => i.id === old.id);
        if (semver.gt(current.version, old.version)) expected.push(old.id);
        const retired = settings.find(row => row.id === old.id);
        assert.equal(retired.enabled, false);
        assert.equal(retired.active, false);
        assert.match(retired.error, /MaaFramework/);
      }
      assert.deepEqual(catalog.filter(item => item.updateAvailable).map(i => i.id).sort(), expected.sort());
      for (const id of ['citation-check', 'latex', 'focus-timer', 'music']) assert.ok(settings.find(row => row.id === id)?.active);
      assert.equal(settings.find(row => row.id === 'edge-bridge').enabled, false);
      assert.deepEqual(requests, []);
    } finally { await hub.close(); }
  });
}
