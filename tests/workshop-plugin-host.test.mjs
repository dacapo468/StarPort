import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { computerPackageVersion, packageBytes } from '../scripts/workshop/pack.mjs';
import { openPackage } from '../src/workshop/format.mjs';
import { Workshop } from '../src/workshop/manager.mjs';
import { publisher } from './fixtures/workshop.mjs';
import { TurnMcp } from '../src/turn-mcp.mjs';
import { PluginHost } from '../src/plugins.mjs';
import { isOptionalFile, officialPlugins } from '../scripts/workshop/official-plugins.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function prepare(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-workshop-host-'));
  const values = new Map();
  const store = {
    setting: (key, fallback) => values.has(key) ? values.get(key) : fallback,
    setSetting: (key, value) => values.set(key, value),
  };
  const hosts = [];
  t.after(async () => {
    try { for (const host of hosts) await host.close(); }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  function host({ services, ...options } = {}) {
    const instance = new PluginHost({ dataDir, services: { store, ...services },
      dir: join(dataDir, 'no-bundled-plugins'), ...options });
    hosts.push(instance);
    return instance;
  }
  async function record({ id, files, entry = 'main.mjs', version = '1.0.0', source = 'community' }) {
    const dir = join(dataDir, 'packages', id, version);
    const hashes = {};
    for (const [name, bytes] of files) {
      const file = join(dir, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
      hashes[name] = createHash('sha256').update(bytes).digest('hex');
    }
    return { id, version, source, dir, manifest: { id, version, type: 'plugin', entry, files: hashes } };
  }
  return { dataDir, host, record, store };
}

const community = (value, extra = '') => `
  import { fileURLToPath } from 'node:url';
  export const name = 'test-addon';
  export const inject = ['routes', 'ui', 'pluginDataDir'];
  export function apply(ctx) {
    ctx.routes.add('/api/user-plugins/test-addon/value', () => ({ data: ${value} }));
    ctx.ui.register({ id: name, staticDir: fileURLToPath(new URL('./ui', import.meta.url)) });
    ${extra}
  }`;

test('community package update rolls back partial registrations, preserves toggles and leaves user data', async t => {
  const f = await prepare(t);
  const host = f.host();
  const make = (version, code) => f.record({ id: 'test-addon', version, files: new Map([
    ['main.mjs', code],
    ['ui/slot.js', 'export default 1;']
  ]) });
  const initial = await make('1.0.0', community(1));
  const next = await make('1.1.0', community(2));
  const broken = await make('1.2.0', community(3, "throw Error('fixture failed');"));
  const wrongName = await make('1.3.0', community(4).replace("'test-addon'", "'somebody-else'"));
  const route = () => host.handle('GET', '/api/user-plugins/test-addon/value');

  await host.applyPackage(initial);
  const data = host.ctx.pluginDataDir('test-addon');
  await writeFile(join(data, 'user-state.txt'), 'keep');
  await writeFile(join(initial.dir, 'ui', 'undeclared.js'), 'fixture');
  assert.ok(await host.resolveStatic('/plugins/test-addon/slot.js'));
  assert.equal(await host.resolveStatic('/plugins/test-addon/undeclared.js'), null);
  assert.deepEqual(await route(), { data: 1 });
  await assert.rejects(host.applyPackage(wrongName, initial), /name/);
  await assert.rejects(host.applyPackage(broken, initial), /fixture failed/);
  assert.deepEqual(await route(), { data: 1 });
  assert.ok(await host.resolveStatic('/plugins/test-addon/slot.js'));
  await host.applyPackage(next, initial);
  await host.reload();
  assert.deepEqual(await route(), { data: 2 });
  await assert.rejects(host.importUserPlugin({ filename: 'test-addon.mjs', source: 'export {};', confirmed: true }), /冲突/);
  await host.setEnabled('test-addon', false);
  await host.removePackage('test-addon');
  assert.equal(await route(), null);
  assert.equal(await host.resolveStatic('/plugins/test-addon/slot.js'), null);
  assert.equal(await readFile(join(data, 'user-state.txt'), 'utf8'), 'keep');
  await host.close();

  const restarted = f.host();
  const dormant = await make('1.4.0', "throw Error('disabled package evaluated during boot');");
  await restarted.applyPackage({ ...dormant, hydrating: true });
  assert.equal(restarted.listCatalog().plugins[0].enabled, false);
  await assert.rejects(restarted.setEnabled('test-addon', true), /evaluated/);
  await restarted.applyPackage(initial, dormant);
  await restarted.setEnabled('test-addon', true);
  assert.deepEqual(await restarted.handle('GET', '/api/user-plugins/test-addon/value'), { data: 1 });
});

test('beforeDisable blocks failed removals and updates, then disposes when cleanup succeeds', async t => {
  const f = await prepare(t);
  let allow = false, disposals = 0;
  const host = f.host({ turnMcp: {}, services: { allowStop: () => allow, disposed: () => disposals++ } });
  const code = `
    export const name = 'computer-use';
    export const inject = ['turnMcp', 'routes', 'allowStop', 'disposed'];
    export const meta = { optional: true, defaultEnabled: false };
    export function apply(ctx) {
      ctx.effect(() => ctx.routes.add('/test/stop', () => ({ data: true })));
      ctx.effect(() => ctx.beforeDisable(() => { if (!ctx.allowStop()) throw Error('cleanup failed'); }));
      ctx.effect(() => () => ctx.disposed());
    }`;
  const records = await Promise.all(['1.0.0', '1.1.0'].map(version => f.record({
    id: 'computer-use', version, source: 'official', files: new Map([['main.mjs', code]]),
  })));
  await host.applyPackage(records[0]);
  assert.deepEqual(await host.handle('GET', '/test/stop'), { data: true });
  await assert.rejects(host.removePackage('computer-use'), /cleanup failed/);
  await assert.rejects(host.applyPackage(records[1], records[0]), /cleanup failed/);
  assert.equal(disposals, 0);
  assert.deepEqual(await host.handle('GET', '/test/stop'), { data: true });
  allow = true;
  const save = f.store.setSetting;
  f.store.setSetting = (key, value) => {
    if (key === 'plugins.enabled' && value['computer-use'] === false) throw Error('settings write failed');
    save(key, value);
  };
  await assert.rejects(host.setEnabled('computer-use', false), /settings write failed/);
  assert.equal(disposals, 1);
  assert.deepEqual(await host.handle('GET', '/test/stop'), { data: true });
  f.store.setSetting = save;
  await host.applyPackage(records[1], records[0]);
  assert.equal(disposals, 2);
  await host.removePackage('computer-use');
  assert.equal(disposals, 3);
  assert.equal(await host.handle('GET', '/test/stop'), null);
});

test('a fresh Computer Use install enables its UI, but migration and user overrides remain authoritative', async t => {
  const f = await prepare(t);
  const id = 'computer-use';
  const module = `export const name = 'computer-use';
    export const meta = { optional: true, defaultEnabled: false };
    export function apply() {}`;
  const record = await f.record({ id, source: 'official', files: new Map([['main.mjs', module]]) });
  const host = f.host();
  const flags = h => h.listCatalog().plugins.filter(p => p.id === id).map(p => [p.enabled, p.active]);
  await host.applyPackage(record);
  assert.deepEqual(flags(host), [[true, true]]);
  await host.setEnabled(id, false);
  await host.removePackage(id);
  await host.applyPackage(record);
  assert.deepEqual(flags(host), [[false, false]]);
  const reboot = f.host();
  await reboot.applyPackage({ ...record, hydrating: true });
  assert.deepEqual(flags(reboot), [[false, false]]);
  f.store.setSetting('plugins.enabled', {});
  const migrated = f.host();
  await migrated.applyPackage({ ...record, migrating: true, hydrating: true });
  assert.deepEqual(flags(migrated), [[false, false]]);
  assert.equal(f.store.setting('plugins.enabled')[id], false);
});

test('reinstalling a version refreshes its package-local static imports', async t => {
  const f = await prepare(t);
  const host = f.host();
  const record = value => f.record({ id: 'test-addon', files: new Map([
    ['main.mjs', `
      import { value } from './dep.mjs';
      export const name = 'test-addon';
      export const inject = ['routes'];
      export function apply(ctx) {
        ctx.routes.add('/api/user-plugins/test-addon/value', () => ({ data: value }));
      }
    `],
    ['dep.mjs', 'export const value = ' + value + ';'],
  ]) });
  await host.applyPackage(await record(1));
  assert.deepEqual(await host.handle('GET', '/api/user-plugins/test-addon/value'), { data: 1 });
  await host.removePackage('test-addon');
  await host.applyPackage(await record(2));
  assert.deepEqual(await host.handle('GET', '/api/user-plugins/test-addon/value'), { data: 2 });
});

function minimalPdf() {
  const stream = 'BT /F1 12 Tf 72 730 Td (Local citation fixture) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  return Buffer.from(pdf + 'xref\n0 5\n0000000000 65535 f \n' +
    offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

test('retired Computer Use packages remain removable and cannot load the old driver even if enabled', async t => {
  const f = await prepare(t);
  const host = f.host();
  await host.queue;
  f.store.setSetting('plugins.enabled', { 'computer-use': true });
  const record = await f.record({ id: 'computer-use', source: 'official', files: new Map([
    ['main.mjs', 'throw Error("must not load");'], ['src/computer-use/driver.mjs', 'throw Error("retired");'],
  ]) });
  await host.applyPackage({ ...record, migrating: true });
  const retired = host.listCatalog().plugins.find(p => p.id === record.id);
  assert.equal(retired.enabled, false);
  assert.equal(retired.active, false);
  assert.match(retired.error, /MaaFramework/);
  await assert.rejects(host.setEnabled(record.id, true), /MaaFramework/);
  await host.removePackage(record.id);
});

test('the Maa package replaces the old driver at a higher version and identical rebuilds keep it', async () => {
  const { files, ...plugin } = officialPlugins(root).find(entry => entry.id === 'computer-use');
  const definition = { ...plugin, version: '0.4.0', engine: '>=0.4.0 <0.5.0', source: 'official' };
  const previous = { version: '0.4.0', sha256: '0'.repeat(64) };
  const version = computerPackageVersion(definition, files, previous);
  assert.equal(version, '0.4.1');
  const pkg = packageBytes({ ...definition, version }, files);
  const receipt = { ...definition, version, dependencies: {}, capabilities: [], bytes: pkg.bytes.length,
    manifestSha256: pkg.manifestSha256, sha256: pkg.sha256 };
  await openPackage(pkg.bytes, receipt);
  assert.equal(computerPackageVersion(definition, files, receipt), version);
  assert.equal(computerPackageVersion({ ...definition, version: '0.4.2' }, files, receipt), '0.4.2');
});

test('Workshop upgrades a retired signed computer package to Maa without legacy activation or a window grant', async t => {
  const f = await prepare(t), p = publisher('^0.4.0');
  const id = 'computer-use';
  f.store.setSetting('plugins.enabled', { [id]: false });
  const old = p.release({ id, version: '0.4.0', source: 'official' }, new Map([
    ['main.mjs', Buffer.from('throw Error("old module must stay unloaded")')],
    ['src/computer-use/driver.mjs', Buffer.from('throw Error("old driver must stay unloaded")')],
  ]));
  const { files, ...meta } = officialPlugins(root).find(d => d.id === id);
  const next = p.release({ ...meta, version: '0.4.1', source: 'official' }, files);
  const fresh = p.catalog([next], 2);
  const workshop = new Workshop({ root: f.dataDir, dataDir: f.dataDir, store: f.store, managed: true,
    appVersion: '0.4.0', autoRefresh: false, initialCatalog: p.catalog([old]), publicKeys: p.keys, mirror: 'http://127.0.0.1:39020/',
    fetcher: async url => {
      assert.equal(url.hostname, '127.0.0.1');
      return url.pathname === '/catalog.json' ? Response.json(fresh) : new Response(p.packets.get(url.pathname));
    } });
  t.after(() => workshop.close());
  const host = f.host({ services: { workshop, computerTarget: () => ({}), computerSelectionKey: () => '',
    computerApprovalDetail: () => null }, turnMcp: new TurnMcp() });
  await workshop.start({ plugins: host, data: { reconcile() {} } });
  const state = () => host.handle('POST', '/api/computer-use', async () => ({action:'state'}), { source:'local' });
  await workshop.install(id);
  assert.equal(await state(), null);
  assert.equal((await workshop.refresh()).items.find(i => i.id === id).updateAvailable, true);
  await workshop.install(id);
  assert.equal(workshop.get(id).installedVersion, next.version);
  assert.equal(await state(), null);
  await host.setEnabled(id, true);
  const engine = (await state()).data;
  assert.equal(engine.engine, 'MaaFramework');
  assert.equal(engine.authorization, null);
  assert.equal(engine.installed, false);
  await workshop.remove(id);
  assert.equal(await state(), null);
});

test('managed host loads all six official packages from the data directory, with independent citation assets', async t => {
  const f = await prepare(t);
  f.store.chat = id => id === 'fixture' ? { id, workspace: f.dataDir } : null;
  const toolDisposers = new Set();
  const add = value => {
    toolDisposers.add(value);
    return () => toolDisposers.delete(value);
  };
  const host = f.host({ dir: undefined, services: {
    workshop: { managed: true, ready: new Promise(() => {}) },
    focusTimerOptions: { muteAlerts: true },
    attachments: {}, ai: {}, computerTarget: () => ({}), computerSelectionKey: () => '', computerApprovalDetail: () => null,
  }, turnMcp: { add, onSelectionChange: add } });
  await host.queue;
  assert.deepEqual(host.listCatalog().plugins.map(plugin => plugin.id), ['music']);
  const definitions = officialPlugins(root);
  const maa = definitions.find(entry => entry.id === 'computer-use').files;
  assert.equal(maa.has('src/computer-use/driver.mjs'), false);
  assert.equal(maa.has('src/computer-use/windows.ps1'), false);
  for (const name of ['maa-runtime.mjs', 'maa-driver.mjs', 'maa.ps1', 'maa-worker.cs', 'windows-native.cs', 'licenses/LGPL-3.0-only.txt'])
    assert.ok(maa.has('src/computer-use/' + name), name);
  assert.ok(![...maa.keys()].some(name => /\.(?:exe|dll|node|zip)$/i.test(name)));
  assert.deepEqual(definitions.map(d => d.id), ['citation-check', 'computer-use', 'edge-bridge', 'focus-timer', 'latex', 'voice-input']);
  assert.ok(definitions.find(d => d.id === 'voice-input').files.has('src/voice-input/worker.mjs'));
  assert.ok(definitions.every(d => [...d.files.keys()].every(isOptionalFile)));
  for (const path of ['src/computer-use/capabilities.mjs', 'src/computer-use/antigravity-profile.mjs',
    'src/plugins/music.mjs', 'src/plugins/music-toolbar.mjs', 'public/vendor/katex.min.js', 'src/process.mjs']) {
    assert.equal(isOptionalFile(path), false, path);
  }
  const records = new Map();
  for (const definition of definitions) {
    let files = definition.files;
    if (['voice-input', 'computer-use'].includes(definition.id)) {
      const meta = { ...definition, version: '0.5.0', engine: '>=0.4.0 <0.6.0', source: 'official' };
      const archive = packageBytes(meta, files);
      const receipt = { ...meta, dependencies: {}, capabilities: [], bytes: archive.bytes.length,
        manifestSha256: archive.manifestSha256, sha256: archive.sha256 };
      const unpacked = await openPackage(archive.bytes, receipt);
      assert.equal(unpacked.files.has('src/net-proxy.mjs'), false);
      assert.equal(unpacked.files.has('src/voice/archives.mjs'), false);
      files = unpacked.files;
    }
    records.set(definition.id, await f.record({ ...definition, files, source: 'official' }));
  }
  const citation = records.get('citation-check');
  await host.applyPackage(records.get('voice-input'));
  assert.equal((await host.voice.request('status', {})).active, true);
  await host.removePackage('voice-input');
  assert.equal((await host.voice.request('status', {})).active, false);
  await host.applyPackage(citation);
  const callCitation = (path, method = 'GET', args) => host.handle(method, '/api/citation-check/' + path.split('?')[0],
    async () => args, { url: new URL(path, 'http://localhost/') });
  async function checkCitationRun(input) {
    const { status, data: { id } } = await callCitation('start', 'POST', { target: { provider: 'fixture' }, ...input });
    assert.equal(status, 202);
    let run;
    for (let i = 0; i < 100; i++) {
      run = (await callCitation('run?runId=' + id)).data;
      if (['done', 'error', 'stopped'].includes(run.progress.phase)) break;
      await delay(20);
    }
    assert.equal(run.progress.phase, 'done', run.progress.error);
    return run;
  }
  assert.equal((await callCitation('runs')).status, 200);
  assert.ok(await host.resolveStatic('/plugins/citation-check/pdfjs/pdf.worker.min.mjs'));
  const previousWorker = globalThis.pdfjsWorker;
  globalThis.pdfjsWorker = { WorkerMessageHandler: {} };
  try {
    const run = await checkCitationRun({ mode: 'pdf', manuscript: {
      filename: 'fixture.pdf', dataBase64: minimalPdf().toString('base64'),
    } });
    assert.equal(run.manuscriptAvailable, true);
    await writeFile(join(f.dataDir, 'fixture.tex'), '\\documentclass{article}\n\\begin{document}\nFixture.\n\\end{document}\n');
    await checkCitationRun({ mode: 'latex', chatId: 'fixture', rootRel: 'fixture.tex' });
  } finally { globalThis.pdfjsWorker = previousWorker; }
  assert.equal(await host.handle('GET', '/api/latex/project'), null);

  for (const id of ['computer-use', 'focus-timer', 'latex']) await host.applyPackage(records.get(id));
  assert.deepEqual(host.listUi().plugins.map(p => p.id), ['citation-check', 'computer-use', 'focus-timer', 'latex', 'music']);
  assert.equal((await host.handle('GET', '/api/focus-timer')).status, 200);
  const computer = await host.handle('POST', '/api/computer-use', async () => ({ action: 'state' }), { source: 'local' });
  assert.equal(computer.status, 200);
  assert.equal(computer.data.engine, 'MaaFramework');
  assert.equal(computer.data.target.authorized, false);
  assert.equal(toolDisposers.size, 2);
  await host.removePackage('computer-use');
  assert.equal(toolDisposers.size, 0);
  assert.equal(await host.handle('POST', '/api/computer-use'), null);

  const edge = records.get('edge-bridge');
  await host.applyPackage({ ...edge, migrating: true });
  assert.equal(await host.handle('GET', '/api/edge/status'), null);
  await host.removePackage('edge-bridge');
  await host.applyPackage(edge);
  assert.equal(await host.handle('GET', '/api/edge/status'), null);
  await host.setEnabled('edge-bridge', true);
  const { data: { extensionPath } } = await host.handle('GET', '/api/edge/status');
  assert.equal(extensionPath, join(edge.dir, 'extensions', 'edge'));
  const extension = JSON.parse(await readFile(join(extensionPath, 'manifest.json'), 'utf8'));
  assert.ok(await readFile(join(extensionPath, extension.background.service_worker)));
  assert.ok(await host.resolveStatic('/plugins/edge-bridge/slot.js'));
  await host.removePackage('latex');
  assert.ok(await host.resolveStatic('/plugins/citation-check/pdfjs/pdf.worker.min.mjs'));
  await host.removePackage('citation-check');
  assert.equal(await host.resolveStatic('/plugins/citation-check/pdfjs/pdf.worker.min.mjs'), null);
});
