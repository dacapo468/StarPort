import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { linkSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { createOllama } from '../src/model-manager/engines/ollama.mjs';
import { createAce, inspectAce } from '../src/model-manager/engines/ace-music.mjs';
import { createHardware } from '../src/model-manager/hardware.mjs';
import { createJobs } from '../src/model-manager/jobs.mjs';

const ticks = (offset = 0) => String(621355968000000000n + BigInt(Date.now() + offset) * 10_000n);

async function http(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return { port, base: 'http://127.0.0.1:' + port };
}

function reply(res, data) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

async function input(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return JSON.parse(body);
}

async function settle(get) {
  for (let i = 0; i < 100; i++) {
    const value = await get();
    if (!['running', 'cancelling'].includes(value.state)) return value;
    await delay(20);
  }
  assert.fail('Job did not settle');
}

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-model-test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }));
  return dir;
}

test('model routes require Hub authentication and desktop same origin; pulls protect idle restart', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-model-hub-'));
  let response, aceBusy = false, aceQueryFailed = false, failCli = false;
  const fixture = await http(t, (req, res) => {
    if (req.url === '/api/pull') {
      response = res;
      res.write('{"status":"pulling manifest"}\n');
    } else reply(res, {});
  });
  const aceFixture = await http(t, (req, res) => {
    if (req.url === '/api/info' && aceQueryFailed) return res.writeHead(503).end();
    reply(res, req.url === '/api/identity' ? { service: 'acemusic' } :
      { readiness: 'ready', busy: false, running: [], queued: aceBusy ? ['song'] : [] });
  });
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, muteAlerts: true,
    hasCoreUpdate: () => true, scheduleRestart: () => 12345,
    registry: { list: async (_, { cliOnly } = {}) => {
      assert.equal(cliOnly, true);
      if (failCli) throw Object.assign(Error('C:/private/registry'), { code: 'EPERM' });
      return [{ id: 'codex', name: 'Codex', installed: true, command: 'codex' }];
    }, resolve: () => null },
    modelManagerOptions: { ollama: { host: fixture.base }, ace: { port: aceFixture.port } }
  });
  t.after(async () => {
    await hub.close();
    if (hub.mobileServer.listening) {
      hub.mobileServer.closeAllConnections();
      await new Promise(resolve => hub.mobileServer.close(resolve));
    }
    await rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  await new Promise(resolve => hub.mobileServer.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + port, mobile = 'http://127.0.0.1:' + hub.mobileServer.address().port;
  const namespace = '/api/runtime/models/';
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + namespace + 'cli')).status, 401);
  const tools = await (await fetch(base + namespace + 'cli', { headers })).json();
  assert.deepEqual(tools, [{ id: 'codex', name: 'Codex', installed: true, command: 'codex', version: null, loggedIn: null }]);
  failCli = true;
  const failed = await fetch(base + namespace + 'cli', { headers });
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: 'model_manager_failed', code: 'model_manager_failed' });
  hub.runner.active.set('model-manager-run', {
    provider: 'ollama', message: { details: { model: 'picked:1' } }, options: { model: 'requested:1' }
  });
  try {
    const deletePicked = await fetch(base + namespace + 'ollama/delete', {
      method: 'DELETE', headers: { ...headers, Origin: base }, body: '{"model":"picked:1"}'
    });
    assert.equal((await deletePicked.json()).code, 'ollama_model_in_use');
  } finally { hub.runner.active.delete('model-manager-run'); }
  for (const path of ['cli', 'hardware', 'ace-music', 'jobs', 'jobs/12345678-0000-0000-0000-000000000000']) {
    const rejected = await fetch(mobile + namespace + path, { headers });
    assert.equal(rejected.status, 403);
    assert.match((await rejected.json()).error, /此操作仅限电脑端/);
  }
  const pull = origin => fetch(base + namespace + 'ollama/pull', {
    method: 'POST', headers: { ...headers, ...(origin ? { Origin: origin } : {}) }, body: '{"model":"qwen"}'
  });
  assert.equal((await pull('http://evil.test')).status, 403);
  assert.equal((await pull()).status, 403);
  const mutate = body => fetch(base + namespace + 'ollama/pull', {
    method: 'POST', headers: { ...headers, Origin: base }, body
  });
  assert.equal((await (await mutate('{')).json()).code, 'invalid_json');
  assert.equal((await mutate(' '.repeat(5000))).status, 413);
  const accepted = await pull(base);
  assert.equal(accepted.status, 202);
  const task = await accepted.json();
  const runtime = async () => (await fetch(base + '/api/runtime/status', { headers })).json();
  assert.equal((await runtime()).modelJobs, 1);
  assert.equal((await runtime()).busy, true);
  const restarted = await fetch(base + '/api/runtime/restart', {
    method: 'POST', headers: { ...headers, Origin: base }, body: '{"mode":"auto"}'
  });
  assert.equal(restarted.status, 202);
  const scheduling = await restarted.json();
  assert.equal(scheduling.mode, 'scheduled');
  while (!response) await delay(10);
  response.end('{"status":"success"}\n');
  assert.equal((await settle(async () => (await fetch(base + namespace + 'jobs/' + task.id, { headers })).json())).state, 'succeeded');
  assert.equal((await runtime()).busy, false);
  aceBusy = true;
  await delay(800);
  assert.equal((await runtime()).modelJobs, 1);
  assert.equal((await runtime()).busy, true);
  aceQueryFailed = true;
  await delay(800);
  assert.equal((await runtime()).modelJobs, 1, 'unknown health on an occupied ACE port must block idle restart');
});

test('ACE unrelated listener reports a port conflict without blocking Hub idle restart', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-ace-idle-restart-'));
  let identity = 'unrelated-service';
  const foreign = await http(t, (req, res) => reply(res, req.url === '/api/identity' ?
    { service: identity } : { readiness: 'ready', busy: true }));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, muteAlerts: true,
    modelManagerOptions: { ace: { port: foreign.port }, ollama: { host: 'http://127.0.0.1:0' } } });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const get = async path => (await fetch(base + path, { headers: { 'X-Hub-Token': hub.token } })).json();
  assert.equal((await get('/api/runtime/models/ace-music')).ownership, 'occupied');
  const idle = await get('/api/runtime/status');
  assert.equal(idle.modelJobs, 0);
  assert.equal(idle.busy, false);

  identity = 'acemusic';
  await delay(800);
  const busy = await get('/api/runtime/status');
  assert.equal(busy.modelJobs, 1);
  assert.equal(busy.busy, true);
});

test('ACE clears a stale lease only after confirming a foreign replacement listener', async t => {
  const dir = await fakeAceInstall(t);
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-ace-stale-lease-'));
  let identity, chain, refuseOwner = false;
  const foreign = await http(t, (req, res) => {
    if (!identity) return res.writeHead(503).end();
    reply(res, req.url === '/api/identity' ? { service: identity } : {});
  });
  const record = { port: foreign.port, pid: 722, startedAt: ticks(-5000), directory: dir };
  const settings = new Map([['modelManagerAceDirectory', dir], ['modelManagerAceLease', record]]);
  const store = { setting: key => settings.get(key), setSetting: (key, value) => settings.set(key, value) };
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, muteAlerts: true,
    modelManagerOptions: { ace: { port: foreign.port, store, volume: async () => true,
      owner: async () => {
        if (refuseOwner) throw Error('Access denied');
        return chain;
      } }, ollama: { host: 'http://127.0.0.1:0' } } });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const get = async path => (await fetch(base + path, { headers: { 'X-Hub-Token': hub.token } })).json();
  for (const probe of [
    { identity: undefined, chain: [{ pid: record.pid, startedAt: ticks() }] },
    { identity: 'other', chain: [{ pid: record.pid }] },
    { identity: 'other', chain: [record] },
    { identity: 'other', chain: [], refuseOwner: true },
    { identity: 'acemusic', chain: [{ pid: record.pid, startedAt: ticks() }] }
  ]) {
    ({ identity, chain, refuseOwner = false } = probe);
    assert.equal((await get('/api/runtime/status')).modelJobs, 1);
    assert.equal(settings.get('modelManagerAceLease'), record);
    await delay(780);
  }
  identity = 'other';
  chain = [{ pid: record.pid, startedAt: ticks() }];
  const idle = await get('/api/runtime/status');
  assert.equal(idle.modelJobs, 0);
  assert.equal(idle.busy, false);
  assert.equal(settings.get('modelManagerAceLease'), null);
  assert.equal((await get('/api/runtime/models/ace-music')).ownership, 'occupied');
});

test('ACE clears a stale lease when an unidentified program outside the installation holds the port', async t => {
  const dir = await fakeAceInstall(t);
  for (const [response, exe, cleared] of [
    ['404', 'C:\\Tools\\other\\server.exe', true],
    ['html', 'C:\\Tools\\other\\server.exe', true],
    ['empty', 'C:\\Tools\\other\\server.exe', true],
    ['404', join(dir, 'bin', 'acemusic.exe'), false],
    ['404', undefined, false]
  ]) {
    const dataDir = await mkdtemp(join(tmpdir(), 'starport-ace-unknown-lease-'));
    const listener = await http(t, (req, res) => {
      if (response === '404') return res.writeHead(404).end();
      if (response === 'html') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html></html>');
      reply(res, {});
    });
    const record = { port: listener.port, pid: 722, startedAt: ticks(-5000), directory: dir,
      executable: join(dir, 'bin', 'acemusic.exe') };
    const settings = new Map([['modelManagerAceDirectory', dir], ['modelManagerAceLease', record]]);
    const store = { setting: key => settings.get(key), setSetting: (key, value) => settings.set(key, value) };
    let owners = 0;
    const hub = createHub({ dataDir, port: 0, mobilePort: 0, muteAlerts: true,
      modelManagerOptions: { ace: { port: listener.port, store, volume: async () => true,
        owner: async () => { owners++; return [{ pid: 901, startedAt: ticks(), exe }]; } },
      ollama: { host: 'http://127.0.0.1:0' } } });
    const base = 'http://127.0.0.1:' + await hub.listen();
    const get = async path => (await fetch(base + path, { headers: { 'X-Hub-Token': hub.token } })).json();
    const first = await get('/api/runtime/status');
    const label = response + ' ' + exe;
    assert.equal(first.modelJobs, cleared ? 0 : 1, label);
    assert.equal(settings.get('modelManagerAceLease'), cleared ? null : record, label);
    // An undecided replacement is not checked again within the throttle window.
    await delay(780);
    await get('/api/runtime/status');
    assert.equal(owners, 1, label);
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});

test('Ollama handles split NDJSON, locks model operations, limits pulls and invalidates the catalog', async t => {
  const calls = [], open = new Map();
  const fixture = await http(t, async (req, res) => {
    const body = await input(req);
    calls.push({ path: req.url, method: req.method, body });
    if (req.url === '/api/pull') {
      open.set(body.model, res);
      res.write('{"status":"pulling","digest":"abc","total":100,"compl');
    } else if (req.url === '/api/delete') {
      res.writeHead(200).end();
    } else reply(res, { done: true });
  });
  const jobs = createJobs(), invalidated = [];
  const ollama = createOllama({ registry: { invalidate: id => invalidated.push(id) }, jobs, host: fixture.base });
  const first = ollama.act('pull', 'qwen');
  assert.equal(ollama.act('pull', 'Qwen:latest').id, first.id);
  assert.throws(() => ollama.act('delete', 'registry.ollama.ai/library/qwen:latest'), { code: 'job_conflict' });
  const second = ollama.act('pull', 'other');
  assert.throws(() => ollama.act('pull', 'third'), { code: 'pull_limit' });
  while (open.size < 2) await delay(10);
  open.get('qwen').write('eted":20}\n');
  while (!first.progress) await delay(10);
  assert.deepEqual(first.progress.layers, [{ digest: 'abc', total: 100, completed: 20 }]);
  jobs.cancel(second.id);
  assert.throws(() => ollama.act('delete', 'other'), { code: 'job_conflict' });
  assert.equal((await settle(() => second)).state, 'cancelled');
  open.get('qwen').end('{"status":"success"}');
  assert.equal((await settle(() => first)).state, 'succeeded');
  for (const kind of ['delete', 'load', 'unload']) {
    const task = ollama.act(kind, 'qwen');
    assert.equal((await settle(() => task)).state, 'succeeded');
  }
  assert.equal(calls.filter(call => call.path === '/api/pull').length, 2);
  assert.equal(calls.find(call => call.path === '/api/delete').method, 'DELETE');
  assert.deepEqual(calls.filter(call => call.path === '/api/generate').map(call => call.body.keep_alive), ['5m', 0]);
  assert.deepEqual(invalidated, ['ollama', 'ollama']);
});

test('Ollama stream errors, premature EOF and broken connections do not report success', async t => {
  const fixture = await http(t, async (req, res) => {
    const { model } = await input(req);
    if (model === 'error') res.end('{"status":"working"}\n{"error":"disk full"}\n');
    if (model === 'eof') res.end('{"status":"working"}\n');
    if (model === 'malformed') res.end('{not valid json}\n');
    if (model === 'broken') {
      res.write('{"status":"working"}\n');
      setTimeout(() => res.destroy(), 25);
    }
  });
  const invalidated = [];
  const ollama = createOllama({
    registry: { invalidate: id => invalidated.push(id) }, jobs: createJobs(), host: fixture.base
  });
  for (const [name, code] of [['error', 'ollama_error'], ['eof', 'ollama_interrupted'],
    ['malformed', 'ollama_bad_stream'], ['broken', 'ollama_interrupted']]) {
    const job = ollama.act('pull', name);
    assert.equal((await settle(() => job)).error.code, code);
  }
  assert.deepEqual(invalidated, []);
});

test('remote Ollama is read only and redirects are not followed; offline status degrades', async t => {
  const remote = createOllama({ host: 'http://ollama.example.invalid:11434', registry: {}, jobs: createJobs() });
  assert.equal(remote.endpoint().writable, false);
  assert.throws(() => remote.act('pull', 'qwen'), { code: 'ollama_read_only' });
  assert.throws(() => remote.act('delete', 'qwen'), { code: 'ollama_read_only' });
  let followed = 0;
  const fixture = await http(t, (req, res) => {
    if (req.url === '/target') followed++;
    res.writeHead(307, { Location: '/target' }).end();
  });
  const local = createOllama({ host: fixture.base, registry: {}, jobs: createJobs() });
  assert.equal((await local.status()).online, false);
  const task = local.act('pull', 'qwen');
  assert.equal((await settle(() => task)).state, 'failed');
  assert.equal(followed, 0);
  const offline = createOllama({ host: 'http://127.0.0.1:0', registry: {}, jobs: createJobs() });
  const result = await offline.status();
  assert.equal(result.online, false);
  assert.deepEqual(result.installed, []);
});

test('ACE detects missing installations and does not stop an external or unrelated service', async t => {
  let stops = 0, identity = 'acemusic';
  const fixture = await http(t, (req, res) => {
    if (req.url === '/api/shutdown') stops++;
    reply(res, req.url === '/api/identity' ? { service: identity } :
      { readiness: 'ready', busy: false, running: [], queued: [] });
  });
  const dir = await temp(t);
  const ace = createAce({ port: fixture.port, store: { setting: () => null }, jobs: createJobs(),
    platform: 'win32', launch: () => assert.fail('must not launch') });
  assert.deepEqual(await inspectAce(join(dir, 'missing')), { directory: join(dir, 'missing'), exists: false });
  await assert.rejects(ace.configure(join(dir, 'missing'), true), { code: 'ace_missing' });
  const external = await ace.status();
  assert.equal(external.ownership, 'external');
  assert.equal(external.canStop, false);
  const externalStop = ace.stop();
  assert.equal((await settle(() => externalStop)).error.code, 'ace_external');
  identity = 'other-service';
  assert.equal((await ace.status()).ownership, 'occupied');
  const start = ace.start();
  assert.equal((await settle(() => start)).error.code, 'ace_port_occupied');
  await ace.close();
  assert.equal(stops, 0);
});

async function fakeAceInstall(t, metadata = true) {
  const dir = await temp(t);
  const files = ['.venv/Scripts/python.exe', 'launch.py', 'bin/acemusic.exe', '.cpu-stack/torch-2.14.0+cpu.dist-info/METADATA',
    'models/lm/model.safetensors', 'models/lm/loop/weights.safetensors', 'models/dit/weights.safetensors', 'models/decoder/weights.safetensors'];
  const header = Buffer.from(JSON.stringify({ data: { data_offsets: [0, 1] } }));
  const prefix = Buffer.alloc(8);
  prefix.writeBigUInt64LE(BigInt(header.length));
  for (const file of files) {
    await mkdir(resolve(dir, file, '..'), { recursive: true });
    if (!metadata && file.endsWith('/METADATA')) continue;
    await writeFile(join(dir, file), file.endsWith('.safetensors') ? Buffer.concat([prefix, header, Buffer.alloc(1)]) : 'fixture');
  }
  return dir;
}

test('ACE saves confirmed paths, starts without Torch metadata, and stops only the idle owned process', async t => {
  const dir = await fakeAceInstall(t, false);
  let online = false, busy = true, owned = true, path, stops = 0;
  const child = new EventEmitter();
  child.pid = 1234;
  child.kill = signal => signal === 0;
  const root = { pid: child.pid, exe: join(dir, '.venv/Scripts/python.exe') };
  const fixture = await http(t, (req, res) => {
    if (!online) return res.writeHead(404).end();
    if (req.url === '/api/shutdown') {
      stops++;
      reply(res, { shutting_down: true });
      online = false;
      child.emit('exit', 0);
    } else reply(res, req.url === '/api/identity' ? { service: 'acemusic' } :
      { readiness: 'ready', busy, running: busy ? ['song'] : [], queued: [], audio_device: 'cpu', flash_precision: 'BF16' });
  });
  const settings = new Map();
  const store = { setting: key => settings.get(key), setSetting: (key, value) => {
    settings.set(key, value);
    if (key === 'modelManagerAceDirectory') path = value;
  } };
  const platform = process.platform === 'win32' ? 'win32' : 'linux';
  const options = { platform, port: fixture.port, jobs: createJobs(), store, available: async () => !online,
    launch: () => { online = true; root.startedAt = ticks(); return child; },
    volume: async () => true,
    processInfo: async () => root,
    owner: async (_, { probe }) => probe || [
      { pid: 1235, exe: join(dir, 'bin/acemusic.exe'), startedAt: owned ? '12350000' : '12359999' },
      { ...root, pid: owned ? child.pid : 9876 }] };
  await assert.rejects(createAce(options).configure(dir, false), { code: 'invalid_directory' });
  const ace = createAce({ ...options, platform: 'win32' });
  if (process.platform === 'win32') await ace.configure(dir, true);
  else await createAce(options).configure(dir, true);
  assert.equal((await inspectAce(path)).cpuTorch, '2.14.0+cpu');
  assert.equal((await inspectAce(path)).cpuTorchVerified, false);
  const job = ace.start();
  assert.equal((await settle(() => job)).state, 'succeeded');
  assert.equal((await ace.status()).ownership, 'managed');
  const refused = ace.stop();
  assert.equal((await settle(() => refused)).error.code, 'ace_busy');
  busy = false;
  owned = false;
  const replaced = ace.stop();
  assert.equal((await settle(() => replaced)).error.code, 'ace_external');
  owned = true;
  const stop = ace.stop();
  assert.equal((await settle(() => stop)).state, 'succeeded');
  assert.equal(stops, 1);
  assert.equal((await ace.status()).ownership, 'offline');
});

test('unavailable GPU counters preserve basic machine and disk facts', async t => {
  const directory = await temp(t);
  const hardware = createHardware({ sample: () => { throw Error('counter unavailable'); } });
  const status = await hardware({ directories: { ace: directory } });
  assert.ok(status.os);
  assert.ok(status.totalMemory > 0);
  assert.ok(status.disks.ace.free >= 0);
  assert.equal(status.gpus, null);
  assert.deepEqual(status.gpuUsage.ace, { compute: null, dedicated: null, shared: null });
  const counters = createHardware({ sample: () => ({ ace: { compute: {}, shared: 0 } }) });
  assert.deepEqual((await counters({ directories: {} })).gpuUsage.ace, { compute: null, dedicated: null, shared: 0 });
});

test('GPU sample failures retain static adapter facts and expose only unknown dynamic counters', async () => {
  let calls = 0;
  const hardware = createHardware({ sample: async () => {
    calls++;
    if (calls === 2) throw Error('initial WMI refresh exceeded deadline');
    if (calls === 3) return { gpus: [] };
    return { gpus: [{ name: 'AMD Radeon(TM) 8060S Graphics', vram: 512 * 1024 ** 2, sharedLimit: null }],
      ace: { compute: calls } };
  } });
  const options = { directories: {}, refresh: true };
  const first = await hardware(options);
  const failed = await hardware(options);
  assert.deepEqual(failed.gpus, first.gpus);
  assert.equal(failed.gpus[0].sharedLimit, null);
  assert.equal(failed.gpus[0].unified, true);
  assert.equal(failed.gpuUsage.ace.compute, null);
  assert.deepEqual((await hardware(options)).gpus, first.gpus);
  assert.equal((await hardware(options)).gpuUsage.ace.compute, 4);
});

test('Ollama rejects custom registry pulls, bounds responses, and invalidates only on valid deletion', async t => {
  const invalidated = [];
  let deleteResult = '{"error":"cannot delete"}';
  const fixture = await http(t, async (req, res) => {
    if (req.url === '/api/version') return reply(res, { version: '1.0' });
    if (req.url === '/api/ps') return reply(res, { models: [] });
    if (req.url === '/api/tags') {
      res.write('{"padding":"');
      res.end('x'.repeat(1100000) + '","models":[{"name":"qwen"}]}');
      return;
    }
    const { model } = await input(req);
    if (req.url === '/api/delete') return res.end(deleteResult);
    if (model === 'oversize') return res.end(JSON.stringify({ status: 'success', padding: 'x'.repeat(280000) }) + '\n');
    for (let i = 0; i < 128; i++) res.write(JSON.stringify({ digest: String(i), completed: i, total: 256 }) + '\n');
    res.write('{"digest":"overflow","completed":0,"total":256}\n');
    res.write('{"digest":"0","completed":256,"total":256}\n');
    res.end('{"status":"success"}\n');
  });
  const ollama = createOllama({ registry: { invalidate: id => invalidated.push(id) }, jobs: createJobs(), host: fixture.base });
  for (const name of ['example.test/model', 'localhost/model', 'localhost:11434/model', 'localhost/name/model', '127.0.0.1/model']) {
    assert.throws(() => ollama.act('pull', name), { code: 'ollama_official_only' });
  }
  assert.equal((await ollama.status()).listAvailable, false);
  const badLine = ollama.act('pull', 'oversize');
  assert.equal((await settle(() => badLine)).error.code, 'ollama_bad_stream');
  for (const body of ['{"error":"cannot delete"}', '{"unrelated":true}', '[' , '{"error":null}']) {
    deleteResult = body;
    const deletion = ollama.act('delete', 'qwen');
    assert.equal((await settle(() => deletion)).state, 'failed');
  }
  assert.deepEqual(invalidated, []);
  for (const body of ['', '{}', '{"status":"success"}']) {
    deleteResult = body;
    const deletion = ollama.act('delete', 'qwen');
    assert.equal((await settle(() => deletion)).state, 'succeeded');
  }
  const pull = ollama.act('pull', 'registry.ollama.ai/library/qwen:latest');
  assert.equal((await settle(() => pull)).state, 'succeeded');
  assert.equal(pull.progress.layers.length, 128);
  assert.equal(pull.progress.layers.find(layer => layer.digest === '0').completed, 256);
  assert.equal(invalidated.length, 4);
});

test('Ollama protects active model aliases and requires confirmation if usage cannot be resolved', async t => {
  const fixture = await http(t, (req, res) => reply(res, req.url === '/api/generate' ? { done: true } : {}));
  const registry = {}, jobs = createJobs();
  let active = ['qwen'];
  const ollama = createOllama({ registry, jobs, host: fixture.base, activeModels: () => active });
  assert.throws(() => ollama.act('delete', 'registry.ollama.ai/library/qwen:latest', true), { code: 'ollama_model_in_use' });
  active = [undefined];
  assert.throws(() => ollama.act('unload', 'qwen'), { code: 'ollama_confirm_usage' });
  const unload = ollama.act('unload', 'qwen', true);
  assert.equal((await settle(() => unload)).state, 'succeeded');
});

async function startupFixture(t, { mode, jobBusy = false, reason, logText, announce = path => path, stderr } = {}) {
  const dir = await fakeAceInstall(t);
  const settings = new Map([['modelManagerAceDirectory', dir]]);
  const store = { setting: key => settings.get(key), setSetting: (key, value) => settings.set(key, value) };
  const child = new EventEmitter();
  child.pid = 4334;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const root = { pid: child.pid, exe: join(dir, '.venv/Scripts/python.exe') };
  const listener = { pid: 4335, startedAt: ticks(700), exe: join(dir, 'bin/acemusic.exe') };
  let busy = jobBusy, launched = 0, stops = 0, online = false, reaped = [], signals = [];
  let unknown = mode === 'cancel-unknown', afterInfo, healthUnavailable = false, logPath;
  if (logText != null) {
    const old = join(dir, 'logs/app-20000101-000000');
    await mkdir(old, { recursive: true });
    await writeFile(join(old, 'server.log'), 'Error: stale log');
  }
  const exit = () => {
    online = false;
    child.stdout.end();
    child.stderr.end();
    child.exitCode = 0;
    child.emit('exit', 0);
  };
  child.kill = signal => {
    signals.push(signal);
    if (child.exitCode != null || mode === 'pid-reused') return false;
    if (signal !== 0) exit();
    return true;
  };
  const fixture = await http(t, (req, res) => {
    if (!online || mode === 'timeout') return res.writeHead(404).end();
    if (req.url === '/api/shutdown') {
      stops++;
      if (mode === 'invalid-stop') res.end('not json');
      else reply(res, { shutting_down: true });
      exit();
    } else if (req.url === '/api/identity') reply(res, { service: 'acemusic' });
    else {
      if (healthUnavailable) return res.writeHead(503).end();
      const loading = mode?.startsWith('cancel') || mode?.startsWith('busy-');
      reply(res, { readiness: mode === 'failed' ? 'failed' : loading ? 'loading' : 'ready', error: reason,
        ...(!unknown && { busy: false, running: [], queued: busy ? ['waiting-song'] : [] }) });
      afterInfo?.();
      if (mode === 'busy-health-lost') healthUnavailable = true;
    }
  });
  const options = { store, port: fixture.port, jobs: createJobs(), platform: 'win32',
    interval: 10, startupMs: ['timeout', 'busy-health-lost'].includes(mode) ? 600 : 3000, volume: async () => true,
    available: async () => !online || mode === 'timeout', log: () => {},
    processInfo: async () => {
      if (mode === 'early-exit') exit();
      if (mode === 'wrong-path') return { ...root, exe: join(dir, 'unrelated.exe') };
      if (mode === 'wrong-pid') return { ...root, pid: child.pid + 1 };
      if (mode === 'old-pid') return { ...root, startedAt: ticks(-5000) };
      return root;
    },
    owner: async (_, { probe }) => {
      if (mode === 'denied' || (mode === 'busy-cim' && !probe)) throw Object.assign(Error('Access denied'), { code: 'EACCES' });
      return probe || (mode === 'unverified' ? [listener] : [listener, root]);
    },
    launch: () => {
      launched++;
      online = true;
      root.startedAt = ticks();
      if (logText != null) {
        const stamp = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' })
          .format(new Date()).replace(/[-:]/g, '').replace(' ', '-');
        const folder = join(dir, 'logs', 'app-' + stamp);
        mkdirSync(folder, { recursive: true });
        logPath = join(folder, 'server.log');
        writeFileSync(logPath, logText);
        const announced = announce(logPath, dir);
        if (announced) queueMicrotask(() => {
          child.stdout.write('z'.repeat(64 * 1024) + '\n正在加载');
          child.stdout.write('模型。日志保存在 ' + announced + '\r\n');
        });
      }
      if (stderr) queueMicrotask(() => child.stderr.write(stderr + '\n'));
      if (mode === 'exit') {
        setImmediate(exit);
      }
      return child;
    },
    reap: async candidate => {
      assert.equal(candidate.pid, root.pid);
      assert.equal(candidate.startedAt, root.startedAt);
      reaped.push(candidate.pid);
      if (!online) return false;
      exit();
      return true;
    }
  };
  return { options, settings, root, listener, exit, get launched() { return launched; }, get stops() { return stops; },
    get logPath() { return logPath; },
    reaped, signals, idle: () => { busy = false; unknown = false; }, onInfo(callback) { afterInfo = callback; } };
}

test('ACE startup checks Windows permissions before spawn and recovers from launch failures', async t => {
  for (const [mode, code, launches, stops, reaps] of [
    ['denied', 'ace_owner_unavailable', 0, 0, 0],
    ['timeout', 'ace_start_timeout', 1, 0, 1],
    ['exit', 'ace_start_failed', 1, 0, 1],
    ['failed', 'ace_start_failed', 1, 1, 0],
    ['unverified', 'ace_owner_unverified', 1, 0, 0],
    ['cancel', 'ace_start_cancelled', 1, 1, 0]
  ]) {
    const fixture = await startupFixture(t, { mode });
    const ace = createAce(fixture.options);
    const job = ace.start();
    if (mode === 'cancel') {
      for (let i = 0; i < 50 && !job.progress; i++) await delay(10);
      assert.equal(job.progress?.status, 'loading');
      fixture.options.jobs.cancel(job.id);
    }
    await settle(() => job);
    if (mode !== 'cancel') assert.equal(job.error?.code, code, mode);
    else assert.equal(job.state, 'cancelled');
    const status = await ace.status();
    assert.equal(status.error, code);
    assert.equal(status.canConfigure, mode !== 'unverified');
    assert.equal(status.canStart, mode !== 'unverified');
    if (mode === 'unverified') {
      assert.equal(status.ownership, 'recheck');
      fixture.exit();
    }
    assert.equal(fixture.launched, launches);
    assert.equal(fixture.stops, stops);
    assert.equal(fixture.reaped.length, reaps);
    await ace.close();
  }
});

test('ACE preserves a busy listener when CIM fails or health is lost before startup times out', async t => {
  for (const [mode, expected] of [['busy-cim', 'ace_owner_unavailable'], ['busy-health-lost', 'ace_start_timeout']]) {
    const fixture = await startupFixture(t, { mode, jobBusy: true });
    const ace = createAce(fixture.options);
    const job = ace.start();
    assert.equal((await settle(() => job)).state, 'failed');
    const status = await ace.status();
    assert.equal(status.error, expected);
    assert.equal(status.ownership, 'recheck');
    assert.equal(status.canStop, false);
    assert.notEqual(await ace.refreshActivity(true), false);
    await ace.close();
    assert.equal(fixture.stops, 0, mode);
    assert.deepEqual(fixture.reaped, [], mode);
    assert.deepEqual(fixture.signals, [0], mode);
    fixture.exit();
  }
});

test('ACE classifies known startup errors without emitting raw log or service data', async t => {
  const privateText = 'password=hidden-password token hidden-token Cookie: hidden-cookie {"api_key":"hidden-key"} ' +
    'file:///D:/private/hidden-uri D:\\private models\\hidden-path.txt';
  const cases = [
    { reason: 'Qwen3_5ForCausalLM requires the PyTorch library ' + privateText, code: 'ace_diagnostic_torch' },
    { log: "ModuleNotFoundError: No module named 'torch'", code: 'ace_diagnostic_torch' },
    { log: "ModuleNotFoundError: No module named 'scipy.io'", code: 'ace_diagnostic_module', module: 'scipy.io' },
    { log: 'CUDA out of memory', code: 'ace_diagnostic_memory' },
    { reason: { message: 'MemoryError ' + privateText }, code: 'ace_diagnostic_memory' },
    { stderr: '端口 23765 已被其他程序占用。', code: 'ace_port_occupied' },
    { log: "FileNotFoundError: 'D:\\private models\\ACE-Music\\models\\lm\\weights.safetensors'", code: 'ace_diagnostic_model_missing' },
    { log: "No module named 'hidden-module/token'", reason: privateText, code: 'ace_diagnostic_log' }
  ];
  for (const { log, reason, stderr, code, module } of cases) {
    const fixture = await startupFixture(t, { mode: 'failed', reason, stderr, logText: privateText + '\n' + (log || '') });
    const ace = createAce(fixture.options);
    const job = ace.start();
    assert.equal((await settle(() => job)).state, 'failed');
    const expected = { code, ...(module && { module }) };
    const status = await ace.status();
    assert.deepEqual(job.error, { code: 'ace_start_failed', detail: '', logPath: fixture.logPath, reason: expected });
    assert.deepEqual(status.diagnostic, { reason: expected, logPath: fixture.logPath, previous: false, error: 'ace_start_failed' });
    assert.doesNotMatch(JSON.stringify([job.error, status]), /password|hidden-|Cookie|api_key|file:|private models/i);
    assert.equal(fixture.stops, 1);
  }
});

test('ACE reads only the regular single-link server.log announced by this launcher', async t => {
  const outside = await temp(t);
  const externalLog = join(outside, 'server.log');
  await writeFile(externalLog, 'MemoryError');
  for (const announce of [
    () => null,
    () => externalLog,
    (path, dir) => {
      const junction = join(dir, 'logs', 'linked');
      symlinkSync(outside, junction, 'junction');
      return join(junction, 'server.log');
    },
    path => {
      unlinkSync(path);
      linkSync(externalLog, path);
      return path;
    }
  ]) {
    const fixture = await startupFixture(t, { mode: 'failed', logText: 'MemoryError', announce });
    const ace = createAce(fixture.options);
    const job = ace.start();
    assert.deepEqual((await settle(() => job)).error, { code: 'ace_start_failed', detail: '' });
    assert.equal((await ace.status()).diagnostic.logPath, undefined);
  }
});

test('ACE distinguishes missing PyTorch metadata from permission denied', async t => {
  const dir = await fakeAceInstall(t);
  const verified = await inspectAce(dir);
  assert.equal(verified.cpuTorchMetadata, 'verified');
  const denied = await inspectAce(dir, { openMetadata: async () => {
    throw Object.assign(Error('permission denied'), { code: 'EACCES' });
  } });
  assert.equal(denied.cpuTorchMetadata, 'denied');
  assert.equal(denied.cpuTorch, '2.14.0+cpu');
  assert.equal((await inspectAce(await fakeAceInstall(t, false))).cpuTorchMetadata, 'missing');
});

test('ACE refuses to launch with invalid model weights', async t => {
  const fixture = await startupFixture(t);
  await writeFile(join(fixture.settings.get('modelManagerAceDirectory'), 'models/lm/model.safetensors'), 'bad');
  const ace = createAce(fixture.options);
  const job = ace.start();
  assert.equal((await settle(() => job)).error.code, 'ace_incomplete');
  assert.equal(fixture.launched, 0);
});

test('ACE busy during Hub close retains its verified lease and can be adopted and stopped later', async t => {
  const fixture = await startupFixture(t, { jobBusy: true });
  const ace = createAce(fixture.options);
  const start = ace.start();
  assert.equal((await settle(() => start)).state, 'succeeded');
  assert.equal(await ace.refreshActivity(), true);
  await ace.close();
  assert.equal(fixture.stops, 0);
  const record = fixture.settings.get('modelManagerAceLease');
  assert.equal(record.pid, 4335);
  assert.equal(record.startedAt, fixture.listener.startedAt);
  assert.equal(record.port, fixture.options.port);

  const adoption = createAce({ ...fixture.options, jobs: createJobs() });
  assert.equal((await adoption.status()).ownership, 'managed');
  fixture.idle();
  assert.equal(await adoption.refreshActivity(true), false);
  await adoption.close();
  assert.equal(fixture.stops, 1);
  assert.equal(fixture.settings.get('modelManagerAceLease'), null);
  assert.equal((await adoption.status()).ownership, 'offline');
});

test('ACE resolved path must be on a local volume', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fakeAceInstall(t);
  const ace = createAce({ store: { setting: () => null }, jobs: createJobs(), volume: async () => false });
  await assert.rejects(ace.configure(dir, true), { code: 'ace_local_directory' });
});

test('ACE never reaps an unverified startup PID or a recycled launcher', async t => {
  for (const mode of ['wrong-path', 'wrong-pid', 'old-pid', 'early-exit', 'pid-reused']) {
    const fixture = await startupFixture(t, { mode });
    const ace = createAce(fixture.options);
    const job = ace.start();
    const result = await settle(() => job);
    assert.equal(result.error?.code, mode === 'early-exit' ? 'ace_start_failed' : 'ace_owner_unavailable', mode);
    assert.deepEqual(fixture.reaped, [], mode);
    assert.equal(fixture.stops, 0, mode);
    assert.deepEqual(fixture.signals, mode === 'pid-reused' ? [0] : []);
    const status = await ace.status();
    assert.equal(status.canConfigure, true, mode);
    fixture.exit();
    await ace.close();
  }
});

test('ACE adopts only a persisted listener and launcher from the confirmed installation', async t => {
  const fixture = await startupFixture(t, { jobBusy: true });
  const ace = createAce(fixture.options);
  const start = ace.start();
  assert.equal((await settle(() => start)).state, 'succeeded');
  await ace.close();
  const saved = fixture.settings.get('modelManagerAceLease');
  fixture.idle();
  for (const variant of ['listener-path', 'launcher-path', 'listener-time', 'launcher-time', 'service-identity', 'old-record']) {
    const record = structuredClone(saved);
    let options = { ...fixture.options, jobs: createJobs() };
    if (variant === 'listener-path') record.executable = join(saved.directory, 'unrelated.exe');
    if (variant === 'launcher-path') record.launcher.exe = join(saved.directory, 'unrelated.exe');
    if (variant === 'listener-time') record.startedAt = ticks(-3000);
    if (variant === 'launcher-time') record.launcher.startedAt = ticks(-3000);
    if (variant === 'old-record') delete record.launcher;
    fixture.settings.set('modelManagerAceLease', record);
    if (variant === 'listener-path' || variant === 'launcher-path') {
      options = { ...options, owner: async () => [{ ...fixture.listener, exe: record.executable }, { ...record.launcher }] };
    }
    if (variant === 'service-identity') {
      const external = await http(t, (req, res) => reply(res, req.url === '/api/identity' ?
        { service: 'different-service' } : { readiness: 'ready', busy: false, running: [], queued: [] }));
      options.port = record.port = external.port;
    }
    const restored = createAce(options);
    const status = await restored.status();
    assert.equal(status.canStop, false, variant);
    assert.notEqual(status.ownership, 'managed', variant);
    const stop = restored.stop();
    assert.equal((await settle(() => stop)).error?.code, 'ace_external', variant);
  }
  assert.equal(fixture.stops, 0);
});

test('ACE rechecks the exact listener before explicit and startup-cleanup shutdown requests', async t => {
  for (const mode of ['manual', 'failed']) {
    const fixture = await startupFixture(t, { mode });
    let initialized = false, probeCount = 0;
    const replacement = { ...fixture.listener, startedAt: ticks(-60000) };
    const ace = createAce({ ...fixture.options, owner: async (_, { probe }) => {
      if (probe) return true;
      probeCount++;
      // A manual stop follows one startup confirmation and one stop confirmation. A failed load skips the
      // startup confirmation, so failure cleanup confirms once and its final check sees a replacement.
      if ((mode === 'manual' && initialized && probeCount >= 3) || (mode === 'failed' && probeCount >= 2)) return [replacement];
      return [fixture.listener, fixture.root];
    } });
    const started = ace.start();
    await settle(() => started);
    if (mode === 'manual') {
      assert.equal(started.state, 'succeeded');
      initialized = true;
      const stop = ace.stop();
      assert.equal((await settle(() => stop)).error?.code, 'ace_external');
    } else assert.equal(started.error?.code, 'ace_start_failed');
    assert.equal(fixture.stops, 0, mode);
    fixture.exit();
    await ace.close();
  }
});

test('ACE restores configuration and start actions after an invalid shutdown acknowledgement', async t => {
  const fixture = await startupFixture(t, { mode: 'invalid-stop' });
  const ace = createAce(fixture.options);
  const start = ace.start();
  assert.equal((await settle(() => start)).state, 'succeeded');
  const stop = ace.stop();
  assert.equal((await settle(() => stop)).error?.code, 'ace_stop_failed');
  const status = await ace.status();
  assert.equal(status.ownership, 'offline');
  assert.equal(status.canStart, true);
  assert.equal(status.canConfigure, true);
  assert.equal(fixture.settings.get('modelManagerAceLease'), null);
});

test('ACE cancellation preserves a verified listener if its workload is unknown', async t => {
  const fixture = await startupFixture(t, { mode: 'cancel-unknown' });
  const ace = createAce(fixture.options);
  const job = ace.start();
  for (let i = 0; i < 100 && !job.progress; i++) await delay(10);
  assert.equal(job.progress?.status, 'loading');
  fixture.options.jobs.cancel(job.id);
  assert.equal((await settle(() => job)).state, 'cancelled');
  assert.equal(fixture.stops, 0);
  assert.deepEqual(fixture.reaped, []);
  assert.equal(await ace.refreshActivity(true), null);
  const status = await ace.status();
  assert.equal(status.ownership, 'recheck');
  assert.equal(status.canStop, false);
  assert.deepEqual(fixture.signals, [0]);
  fixture.idle();
  const rechecked = await ace.status({ recheck: true });
  assert.equal(rechecked.ownership, 'managed');
  assert.equal(rechecked.canStop, true);
  assert.equal(rechecked.error, null);
  assert.equal(rechecked.diagnostic.previous, true);
  assert.equal(rechecked.diagnostic.error, 'ace_start_cancelled');
  await ace.close();
  assert.equal(fixture.stops, 1);
});

test('ACE adoption directory validation consumes the same shutdown deadline', async t => {
  const fixture = await startupFixture(t, { jobBusy: true });
  const ace = createAce(fixture.options);
  const start = ace.start();
  assert.equal((await settle(() => start)).state, 'succeeded');
  await ace.close();
  fixture.idle();
  const deadline = AbortSignal.timeout(150);
  let seen;
  const adoption = createAce({ ...fixture.options, jobs: createJobs(), volume: (_, signal) => {
    seen = signal;
    return new Promise(() => {});
  } });
  adoption.beginClose(deadline);
  // The abort timer does not by itself keep a Node test process alive.
  const waiting = delay(200);
  await adoption.close(deadline);
  assert.equal(seen, deadline);
  assert.equal(deadline.aborted, true);
  assert.equal(fixture.stops, 0);
  assert.ok(fixture.settings.get('modelManagerAceLease'));
  await waiting;
});

test('Ollama retries an in-flight catalog snapshot changed by another window', async t => {
  let tagRequests = 0, sendStale;
  const fixture = await http(t, (req, res) => {
    if (req.url === '/api/version') return reply(res, { version: '1.0' });
    if (req.url === '/api/ps') return reply(res, { models: [] });
    if (req.url === '/api/delete') return res.end();
    if (req.url === '/api/tags') {
      tagRequests++;
      if (tagRequests === 1) { sendStale = () => reply(res, { models: [{ name: 'removed:1' }] }); return; }
      return reply(res, { models: [{ name: 'remaining:1' }] });
    }
    reply(res, { capabilities: ['completion'] });
  });
  const ollama = createOllama({ registry: {}, jobs: createJobs(), host: fixture.base });
  const pending = ollama.status();
  for (let i = 0; i < 100 && !sendStale; i++) await delay(10);
  assert.equal(typeof sendStale, 'function');
  const deletion = ollama.act('delete', 'removed:1');
  assert.equal((await settle(() => deletion)).state, 'succeeded');
  sendStale();
  const result = await pending;
  assert.equal(tagRequests, 2);
  assert.equal(result.catalogRevision, deletion.result.catalogRevision);
  assert.deepEqual(result.installed.map(model => model.name), ['remaining:1']);
});
