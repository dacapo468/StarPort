import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { GroupWindowLauncher, windowsAppCommand, windowProfile } from '../src/window-launcher.mjs';
import { externalUrl, openExternal, storageSeed } from '../src/app-window.mjs';
import { createHub } from '../src/server.mjs';

const executable = join('C:/Apps', 'Microsoft/Edge/Application/msedge.exe');
const edge = { environment: { ProgramFiles: 'C:/Apps' }, fileExists: path => path === executable };
const profile = join('C:/Data dir', '.data', 'edge-window');
const profileArgs = ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-sync'];
const fakeSpawn = launches => (command, args, options) => {
  launches.push({ command, args, options });
  const child = new EventEmitter();
  child.unref = () => {};
  queueMicrotask(() => child.emit('spawn'));
  return child;
};

test('StarPort windows open in their own Edge profile under the data folder', async () => {
  assert.equal(windowProfile(join('C:/Data dir', '.data')), profile);
  const command = windowsAppCommand('http://127.0.0.1:3210', { ...edge, profile });
  assert.deepEqual(command.args, [...profileArgs, '--new-window', '--app=http://127.0.0.1:3210']);
  assert.deepEqual(windowsAppCommand('http://127.0.0.1:3210', edge).args, ['--new-window', '--app=http://127.0.0.1:3210'], 'no profile given, no profile flags');

  const launches = [];
  const launcher = new GroupWindowLauncher({ platform: 'win32', ...edge, profile, spawnProcess: fakeSpawn(launches) });
  const local = 'http://127.0.0.1:3210/group-windows/' + 'Z'.repeat(43);
  await launcher.openLocal(local);
  await launcher.open('https://groups.example.com');
  assert.deepEqual(launches[0].args, [...profileArgs, '--new-window', '--app=' + local]);
  assert.deepEqual(launches[1].args, [...profileArgs, '--new-window', '--app=https://groups.example.com']);
});

test('the server keeps the page storage and hands it only to a profile that has not opened StarPort', async t => {
  const opened = [];
  const hub = createHub({ port: 0, dataDir: await mkdtemp(join(tmpdir(), 'starport-window-profile-')), registry: { list: async () => [] }, openUrl: async url => (opened.push(url), { opened: true }) });
  const port = await hub.listen();
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + port;
  const headers = { 'X-Hub-Token': hub.token, Origin: base, 'Content-Type': 'application/json' };
  const page = async cookie => (await fetch(base + '/', { headers: cookie ? { Cookie: cookie } : {} })).text();

  assert.doesNotMatch(await page(), /hub-storage-seed/, 'nothing saved yet, nothing injected');
  assert.doesNotMatch(await page(), /HUB_STORAGE/, 'the placeholder never reaches the page');
  const entries = { 'starport-language': 'zh', 'starport-theme': 'port', 'hub-draft-new': 'a </script><b> $& $1 draft' };
  assert.equal((await fetch(base + '/api/window-storage', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entries) })).status, 401, 'writes need the page token');
  assert.equal((await fetch(base + '/api/window-storage', { method: 'PUT', headers, body: JSON.stringify(entries) })).status, 200);
  assert.equal((await fetch(base + '/api/window-storage', { method: 'PUT', headers, body: JSON.stringify({ key: 1 }) })).status, 400);

  const fresh = await page();
  const block = fresh.match(/<script type="application\/json" id="hub-storage-seed">([\s\S]*?)<\/script>/);
  assert.ok(block, 'a new profile receives the saved storage');
  assert.doesNotMatch(block[1], /</, 'the data cannot close its element');
  assert.deepEqual(JSON.parse(block[1]), entries, 'special replacement patterns survive');
  assert.ok(fresh.indexOf('hub-storage-seed') < fresh.indexOf('/window-profile.js') && fresh.indexOf('/window-profile.js') < fresh.indexOf('/theme.js'));
  assert.doesNotMatch(await page('hub=x; hub-storage=1'), /hub-storage-seed/, 'a profile that has opened StarPort keeps its own storage');

  assert.equal((await fetch(base + '/api/open-external', { method: 'POST', headers, body: JSON.stringify({ url: 'https://example.com/a?b=1' }) })).status, 200);
  assert.deepEqual(opened, ['https://example.com/a?b=1']);
  assert.equal(storageSeed({}), '');
});

test('outside links open through the system handler, web links only', async () => {
  const launches = [];
  assert.deepEqual(await openExternal('https://example.com/x y', { platform: 'win32', spawnProcess: fakeSpawn(launches) }), { opened: true });
  assert.deepEqual(launches[0].command, 'rundll32.exe');
  assert.deepEqual(launches[0].args, ['url.dll,FileProtocolHandler', 'https://example.com/x%20y']);
  await openExternal('http://example.com/', { platform: 'darwin', spawnProcess: fakeSpawn(launches) });
  assert.equal(launches[1].command, 'open');
  for (const bad of ['javascript:alert(1)', 'file:///C:/Windows/system32/calc.exe', 'ms-settings:', 'not a url', 'https://example.com/' + 'a'.repeat(9000)]) {
    assert.throws(() => externalUrl(bad), /链接/);
    await assert.rejects(openExternal(bad, { platform: 'win32', spawnProcess: fakeSpawn(launches) }));
  }
  assert.equal(launches.length, 2, 'rejected links never start a process');
});

function pageContext({ stored = {}, seed = null, hostname = '127.0.0.1' } = {}) {
  const storage = new Map(Object.entries(stored));
  const listeners = {}, calls = [], cookies = [];
  const seedNode = seed ? { textContent: JSON.stringify(seed) } : null;
  const context = {
    localStorage: {
      get length() { return storage.size; },
      key: index => [...storage.keys()][index] ?? null,
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value))
    },
    document: {
      getElementById: id => (id === 'hub-storage-seed' ? seedNode : null),
      querySelector: () => ({ content: 'token' }),
      addEventListener() {},
      set cookie(value) { cookies.push(value); }
    },
    location: { hostname, href: `http://${hostname}:3210/`, origin: `http://${hostname}:3210` },
    URL,
    setTimeout() {},
    setInterval() {},
    fetch: async () => ({ ok: true }),
    api: async (path, method, data) => (calls.push({ path, method, data }), {}),
    window: { addEventListener: (type, fn) => ((listeners[type] ||= []).push(fn)), open: (...args) => calls.push({ open: args }) }
  };
  return { context, storage, listeners, calls, cookies };
}
function linkEvent(href, { type = 'click', button = 0, download = false } = {}) {
  const link = { getAttribute: name => (name === 'href' ? href : null), hasAttribute: name => name === 'download' && download };
  return { type, button, defaultPrevented: false, target: { closest: () => link }, preventDefault() { this.defaultPrevented = true; } };
}

test('the page starts a new profile from the saved storage and sends outside links to the everyday browser', async () => {
  const source = await readFile(new URL('../public/window-profile.js', import.meta.url), 'utf8');
  const fresh = pageContext({ seed: { 'starport-language': 'zh', 'hub-chat': 'c1' } });
  runInNewContext(source, fresh.context);
  assert.equal(fresh.storage.get('starport-language'), 'zh');
  assert.equal(fresh.storage.get('hub-chat'), 'c1');
  assert.match(fresh.cookies[0], /^hub-storage=1; Path=\/; Max-Age=\d+; SameSite=Strict$/);

  const used = pageContext({ stored: { 'starport-language': 'en' }, seed: { 'starport-language': 'zh', 'hub-chat': 'c1' } });
  runInNewContext(source, used.context);
  assert.deepEqual([...used.storage], [['starport-language', 'en']], 'a profile with its own storage is left alone');

  const click = event => { for (const fn of fresh.listeners[event.type]) fn(event); return event; };
  assert.ok(click(linkEvent('https://docs.example.com/page')).defaultPrevented);
  assert.ok(click(linkEvent('https://docs.example.com/other', { type: 'auxclick', button: 1 })).defaultPrevented);
  for (const event of [linkEvent('/api/export'), linkEvent('http://127.0.0.1:3210/#chat'), linkEvent('https://example.com/f.pdf', { download: true }), linkEvent('mailto:a@example.com'), linkEvent('https://example.com/', { button: 2 })])
    assert.equal(click(event).defaultPrevented, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fresh.calls.filter(call => call.path === '/open-external').map(call => call.data.url), ['https://docs.example.com/page', 'https://docs.example.com/other']);

  const remote = pageContext({ hostname: 'starport.example.com' });
  runInNewContext(source, remote.context);
  const event = linkEvent('https://docs.example.com/page');
  for (const fn of remote.listeners.click) fn(event);
  assert.equal(event.defaultPrevented, false, 'a StarPort opened from elsewhere keeps the browser default');
});
