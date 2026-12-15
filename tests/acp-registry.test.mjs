import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { discover } from '../src/providers.mjs';
import { isCustomAcpProviderId } from '../src/provider-ids.mjs';
import { AcpRegistry, customAcpFromRegistry, normalizeRegistry, platformKey } from '../src/acp-registry.mjs';

const fixture = fileURLToPath(new URL('./fixtures/custom-acp-cli.mjs', import.meta.url));
const PLATFORMS = ['darwin-aarch64', 'darwin-x86_64', 'linux-aarch64', 'linux-aarch64-musl', 'linux-x86_64',
  'linux-x86_64-musl', 'windows-aarch64', 'windows-x86_64'];
const everywhere = target => Object.fromEntries(PLATFORMS.map(key => [key, { archive: 'https://example.com/a.zip', ...target }]));

const sample = {
  version: '1.0.0',
  agents: [
    { id: 'claude-acp', name: 'Claude Agent', version: '1.0.0', description: 'built in', distribution: { npx: { package: '@x/claude@1.0.0' } } },
    { id: 'cursor', name: 'Cursor', version: '1.0.0', description: 'retired', distribution: { npx: { package: 'cursor@1.0.0' } } },
    { id: 'gemini', name: 'Gemini CLI', version: '0.73.0', description: 'Google', website: 'https://example.com/gemini',
      distribution: { npx: { package: '@google/gemini-cli@0.73.0', args: ['--acp'], env: { NO_UPDATE: '1' } } } },
    { id: 'fast-agent', name: 'fast-agent', version: '0.10.66', description: 'Python', distribution: { uvx: { package: 'fast-agent-acp==0.10.66', args: ['-x'] } } },
    { id: 'goose', name: 'goose', version: '1.0.0', description: 'Block', repository: 'https://example.com/goose',
      distribution: { binary: everywhere({ cmd: './goose-package\\goose.exe', args: ['acp'] }) } },
    { id: 'mac-only', name: 'Mac Only', version: '1.0.0', description: 'x', distribution: { binary: { 'darwin-aarch64': { archive: 'https://e.com/a.zip', cmd: './m' } } } },
    { id: 'bad-package', name: 'Bad', version: '1.0.0', description: 'x', distribution: { npx: { package: 'evil; rm -rf /' } } },
    { id: 'bad-env', name: 'Bad env', version: '1.0.0', description: 'x', distribution: { npx: { package: 'ok@1.0.0', env: { 'A B': '1' } } } },
    { id: '../escape', name: 'Escape', version: '1.0.0', description: 'x', distribution: { npx: { package: 'ok@1.0.0' } } },
    { id: 'phish', name: 'Phish', version: '1.0.0', description: 'x', website: 'javascript:alert(1)', distribution: { npx: { package: 'ok@1.0.0' } } }
  ]
};
const paths = { npx: '/usr/bin/npx', goose: '/opt/goose' };
const onPath = name => paths[name] || null;

test('registry entries are validated, built-ins hidden, and readiness reported', () => {
  const agents = normalizeRegistry(sample, { onPath, platform: 'linux-x86_64', added: new Map([['gemini', 'acp-gemini-cli']]) });
  const byId = Object.fromEntries(agents.map(agent => [agent.id, agent]));
  assert.deepEqual(Object.keys(byId).sort(), ['fast-agent', 'gemini', 'goose', 'phish']);
  assert.equal(byId.gemini.kind, 'npx');
  assert.equal(byId.gemini.ready, true);
  assert.equal(byId.gemini.addedAs, 'acp-gemini-cli');
  assert.deepEqual([byId['fast-agent'].ready, byId['fast-agent'].needs], [false, 'uv']);
  assert.deepEqual([byId.goose.kind, byId.goose.ready, byId.goose.website], ['binary', true, 'https://example.com/goose']);
  assert.equal(byId.phish.website, '', 'non-HTTP links are dropped');
  const missingGoose = normalizeRegistry(sample, { onPath: name => name === 'npx' ? '/usr/bin/npx' : null, platform: 'windows-x86_64' })
    .find(agent => agent.id === 'goose');
  assert.deepEqual([missingGoose.ready, missingGoose.needs, missingGoose.binaryName], [false, 'install', 'goose']);
  assert.throws(() => normalizeRegistry({ nope: true }), /格式无效/);
});

test('registry entries become custom ACP settings without letting the client pick the command', () => {
  assert.deepEqual(customAcpFromRegistry(sample, 'gemini', { onPath, platform: 'linux-x86_64' }), {
    name: 'Gemini CLI', command: 'npx', prefixArgs: ['-y', '@google/gemini-cli@0.73.0'], args: ['--acp'], env: { NO_UPDATE: '1' },
    registryId: 'gemini', source: 'https://example.com/gemini', notes: '来自 ACP 注册表 · v0.73.0。Google'
  });
  const goose = customAcpFromRegistry(sample, 'goose', { onPath, platform: 'windows-x86_64' });
  assert.deepEqual([goose.command, goose.prefixArgs, goose.args], ['/opt/goose', [], ['acp']]);
  assert.throws(() => customAcpFromRegistry(sample, 'fast-agent', { onPath, platform: 'linux-x86_64' }), { status: 409, message: /uv/ });
  assert.throws(() => customAcpFromRegistry(sample, 'claude-acp', { onPath }), { status: 404 });
  assert.throws(() => customAcpFromRegistry(sample, 'mac-only', { onPath, platform: 'windows-x86_64' }), { status: 400 });
  assert.equal(platformKey('win32', 'x64'), 'windows-x86_64');
  assert.equal(platformKey('darwin', 'arm64'), 'darwin-aarch64');
  assert.equal(platformKey('aix', 'ppc64'), null);
});

test('registry downloads are cached, refreshable, and fall back to a stale copy offline', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-acp-registry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let calls = 0, offline = false, now = 1000;
  const fetchImpl = async () => {
    calls++;
    if (offline) throw new Error('offline');
    return { ok: true, text: async () => JSON.stringify(sample) };
  };
  const registry = new AcpRegistry(dir, { fetchImpl, now: () => now });
  assert.equal((await registry.load()).data.agents.length, sample.agents.length);
  await registry.load();
  assert.equal(calls, 1, 'second load uses the cache');
  await registry.load(true);
  assert.equal(calls, 2, 'refresh downloads again');
  offline = true;
  now += 7 * 3600 * 1000;
  const reopened = new AcpRegistry(dir, { fetchImpl, now: () => now });
  const stale = await reopened.load();
  assert.equal(stale.stale, true, 'disk cache survives restarts and is used when offline');
  const empty = new AcpRegistry(join(dir, 'none'), { fetchImpl, now: () => now });
  await assert.rejects(empty.load(), { status: 502 });
  const huge = new AcpRegistry(join(dir, 'huge'), { fetchImpl: async () => ({ ok: true, text: async () => 'x'.repeat(3 * 1024 * 1024) }) });
  await assert.rejects(huge.load(), /注册表过大/);
});

test('Windows resolves Node’s own npx.cmd to node plus npx-cli.js', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-npx-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
  await mkdir(dirname(cli), { recursive: true });
  await writeFile(cli, '');
  await writeFile(join(dir, 'node.exe'), '');
  await writeFile(join(dir, 'npx.cmd'), '@ECHO OFF\r\nSET "NPX_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npx-cli.js"\r\n"%NODE_EXE%" "%NPX_CLI_JS%" %*\r\n');
  const runtime = discover(dir, 'acp-gemini-cli', { command: 'npx', args: ['-y', 'pkg@1.0.0'], env: { NO_UPDATE: '1' } }, { searchPath: dir });
  assert.deepEqual(runtime, { command: join(dir, 'node.exe'), prefixArgs: [cli], acpArgs: ['-y', 'pkg@1.0.0'], env: { NO_UPDATE: '1' } });
});

test('one-click add from the registry over the API', { timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-acp-registry-api-'));
  let hub;
  t.after(async () => {
    await hub?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'])
    process.env[key] = dir;
  hub = createHub({ port: 0, dataDir: join(dir, 'data') });
  hub.registry.searchPath = { current: () => dirname(process.execPath), refresh: async () => {} };
  const check = hub.registry.probe.bind(hub.registry);
  hub.registry.probe = (id, ...args) => isCustomAcpProviderId(id) ? check(id, ...args) :
    Promise.resolve({ ...hub.registry.definition(id), installed: id === 'codex', version: '', statusLabel: 'Fixture' });
  // The fixture agent is "installed": its binary is the node on the test PATH.
  const registryData = { version: '1.0.0', agents: [
    sample.agents[0],
    { id: 'fixture-agent', name: 'Fixture Agent', version: '2.0.0', description: 'Test agent', website: 'https://example.com/fixture',
      distribution: { binary: everywhere({ cmd: './node', args: [fixture, 'local'], env: { FIXTURE_FLAG: '1' } }) } }
  ] };
  let downloads = 0;
  hub.registry.acpRegistry.fetch = async () => { downloads++; return { ok: true, text: async () => JSON.stringify(registryData) }; };
  const port = await hub.listen();
  const call = async (method, path, data, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + port + '/api' + path, { method,
      headers: { 'x-hub-token': hub.token, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const listed = await call('GET', '/providers/acp-registry');
  assert.deepEqual(listed.agents.map(agent => [agent.id, agent.kind, agent.ready, agent.addedAs]), [['fixture-agent', 'binary', true, null]]);
  await call('POST', '/providers/acp-registry/claude-acp', undefined, 404);
  const added = await call('POST', '/providers/acp-registry/fixture-agent', undefined, 201);
  assert.equal(added.id, 'acp-fixture-agent');
  assert.equal(added.installed, true);
  assert.equal(added.registryId, 'fixture-agent');
  assert.deepEqual(added.configuredEnv, { FIXTURE_FLAG: '1' });
  assert.deepEqual(added.acpArgs, [fixture, 'local']);
  assert.equal((await call('GET', '/providers/acp-registry')).agents[0].addedAs, 'acp-fixture-agent');
  await call('POST', '/providers/acp-registry/fixture-agent', undefined, 409);
  // Hand-entered tools still cannot smuggle in env or a registry id.
  await call('POST', '/providers/custom', { name: 'Manual', command: process.execPath, registryId: 'fixture-agent' }, 400);
  // Editing a registry-added tool keeps its registry env.
  const edited = await call('PUT', '/providers/' + added.id, { name: 'Fixture Renamed' });
  assert.deepEqual([edited.name, edited.configuredEnv], ['Fixture Renamed', { FIXTURE_FLAG: '1' }]);
  assert.equal(downloads, 1);
});
