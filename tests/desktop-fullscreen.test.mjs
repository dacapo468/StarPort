import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import test, { mock } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createDesktopFullscreen, createWindowsFullscreenOperator, isDesktopFullscreenSource } from '../src/desktop-fullscreen.mjs';

const marker = 'Starport-fs-' + '1'.repeat(32);
const base = 'http://127.0.0.1:3210';

test('fullscreen requires the desktop listener, a loopback socket and a same-origin request', () => {
  const req = { headers: { origin: base, 'sec-fetch-site': 'same-origin' }, socket: { remoteAddress: '127.0.0.1' } };
  const options = { remote: false, base };
  assert.equal(isDesktopFullscreenSource(req, options), true);
  assert.equal(isDesktopFullscreenSource(req, { ...options, remote: true }), false);
  assert.equal(isDesktopFullscreenSource({ ...req, socket: { remoteAddress: '192.168.1.5' } }, options), false);
  for (const headers of [{}, { origin: 'https://other.example' }, { origin: base, 'sec-fetch-site': 'same-site' },
    { origin: base, 'x-forwarded-for': '192.168.1.5' }]) {
    assert.equal(isDesktopFullscreenSource({ ...req, headers }, options), false);
  }
});

test('unsupported systems and invalid markers never invoke the native operator', async () => {
  const operate = () => assert.fail('must not call native code');
  assert.equal((await createDesktopFullscreen({ platform: 'linux', operate })({ marker, action: 'enter' })).reason, 'unsupported');
  assert.equal((await createDesktopFullscreen({ platform: 'win32', operate })({ marker: 'bad', action: 'enter' })).reason, 'invalid_request');
});

test('automatic entry is idempotent and only a matching owned window can be restored', async () => {
  let full = true;
  let found = 'window-1';
  let presses = 0;
  const operate = async (action, _, expected) => {
    if (!found || (expected && expected !== found)) return { ok: false, reason: 'not_found' };
    if (found === 'ambiguous') return { ok: false, reason: 'ambiguous' };
    const desired = action === 'status' ? full : action === 'toggle' ? !full : action === 'enter';
    const changed = full !== desired;
    if (changed) presses++;
    full = desired;
    return { ok: true, fullscreen: full, changed, windowId: found };
  };
  const request = createDesktopFullscreen({ platform: 'win32', operate });
  const send = (action, lease) => request({ action, marker, lease });
  assert.equal((await send('enter')).lease, undefined);
  await send('exit');
  assert.equal(presses, 0, 'pre-existing fullscreen stays on');
  full = false;
  found = null;
  assert.equal((await send('enter')).reason, 'not_found');
  found = 'ambiguous';
  assert.equal((await send('enter')).reason, 'ambiguous');
  assert.equal(presses, 0);
  found = 'window-1';
  const first = await send('enter');
  const repeated = await send('enter', first.lease);
  assert.ok(first.lease);
  assert.equal(repeated.changed, false);
  assert.equal(repeated.lease, first.lease);
  assert.equal((await send('status', first.lease)).lease, first.lease);
  found = 'window-2';
  assert.equal((await send('exit', first.lease)).reason, 'not_found');
  found = 'window-1';
  assert.deepEqual(await send('exit', first.lease), { ok: true, fullscreen: false, changed: true });
  assert.equal((await send('exit', first.lease)).changed, false);
  const manual = await send('toggle');
  assert.equal(manual.fullscreen, true);
  assert.ok(manual.lease);
  assert.equal(presses, 3);
  await send('exit', manual.lease);
  assert.equal(full, false, 'toggle ownership can be restored');
  const next = await send('enter');
  full = false;
  await send('status', next.lease);
  full = true;
  assert.equal((await send('exit', next.lease)).changed, false);
  assert.equal(full, true, 'manual window changes invalidate an old lease');
});

test('duplicate probes share a queued result without crossing mutations or another window marker', async () => {
  const calls = [];
  let unblock;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const request = createDesktopFullscreen({ platform: 'win32', operate: async (action, title) => {
    calls.push([action, title]);
    if (calls.length === 1) await blocked;
    return { ok: true, fullscreen: true, windowId: 'window-1' };
  } });
  const other = 'Starport-fs-' + '2'.repeat(32);
  const ops = [request({ marker, action: 'enter' }), request({ marker, action: 'status' }),
    request({ marker, action: 'status' }), request({ marker: other, action: 'status' }),
    request({ marker, action: 'toggle' }), request({ marker, action: 'status' })];
  unblock();
  await Promise.all(ops);
  assert.deepEqual(calls, [['enter', marker], ['status', marker], ['status', other],
    ['toggle', marker], ['status', marker]]);
});

test('the NDJSON helper is reused, replaced after a fault or timeout, and reaped when idle', async () => {
  const processes = [];
  let reply = 'ok';
  const operate = createWindowsFullscreenOperator({ idleMs: 30, timeoutMs: 30, launch() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stdin = new PassThrough();
    child.unref = () => {};
    child.kill = () => { child.killed = true; };
    child.stdin.on('data', chunk => {
      const { id, action, expectedWindow } = JSON.parse(chunk);
      if (reply === 'timeout') return;
      child.stdout.write(reply === 'broken' ? '?\n' :
        JSON.stringify({ id, result: { ok: true, action, expectedWindow } }) + '\n');
    });
    processes.push(child);
    return child;
  } });
  await operate('status', marker);
  assert.equal((await operate('exit', marker, '1:2:3')).expectedWindow, '1:2:3');
  assert.equal(processes.length, 1);
  reply = 'broken';
  await assert.rejects(operate('status', marker), /Invalid fullscreen helper response/);
  assert.equal(processes[0].killed, true);
  reply = 'timeout';
  await assert.rejects(operate('status', marker), /timed out/);
  assert.equal(processes[1].killed, true);
  reply = 'ok';
  await operate('status', marker);
  assert.equal(processes.length, 3);
  await delay(60);
  assert.equal(processes[2].killed, true);
});

function loadClient({ hostname = '127.0.0.1', mobile = false, immersive = false, respond }) {
  const document = { title: 'Starport', querySelector: selector =>
    selector.includes('hub-token') ? { content: 'test-token' } : mobile ? {} : null };
  const window = new EventTarget();
  window.top = window;
  const calls = [];
  const storage = new Map();
  const context = {
    window, document, location: { hostname }, crypto: { randomUUID }, Event, setTimeout, clearTimeout,
    StarportWorldDock: { immersive },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key) },
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(url, '/api/desktop/fullscreen');
      assert.equal(options.headers['X-Hub-Token'], 'test-token');
      assert.equal(document.title, body.marker);
      calls.push(body);
      const result = await respond(body);
      return { ok: true, json: async () => result };
    },
  };
  runInNewContext(readFileSync(new URL('../public/desktop-fullscreen.js', import.meta.url), 'utf8'), context);
  return { client: context.StarportDesktopFullscreen, calls, document, window };
}

test('client marks the top window briefly and serializes an immediate leave after enter', async () => {
  const { client, document, calls } = loadClient({ respond: ({ action }) =>
    action === 'enter' ? { ok: true, fullscreen: true, lease: 'auto' } : { ok: true, fullscreen: false } });
  const entering = client.setWorldActive(true);
  assert.equal(client.setWorldActive(true), entering);
  await client.setWorldActive(false);
  assert.equal(document.title, 'Starport');
  assert.equal(client.fullscreen, false);
  assert.deepEqual(calls.map(({ action, lease }) => [action, lease]), [['enter', ''], ['exit', 'auto']]);
  assert.notEqual(calls[0].marker, calls[1].marker);
});

test('client releases a manual fullscreen lease without making requests when idle', async () => {
  const { client, calls } = loadClient({ respond: ({ action }) => action === 'toggle' ?
    { ok: true, fullscreen: true, lease: 'manual' } : { ok: true, fullscreen: false } });
  assert.equal(client.releaseLease(), undefined);
  await client.toggle();
  await client.releaseLease();
  assert.deepEqual(calls.map(({ action, lease }) => [action, lease]), [['toggle', ''], ['exit', 'manual']]);
  assert.equal(client.releaseLease(), undefined);
});

test('client preserves the title on failure and never asks remote or mobile origins to press F11', async () => {
  const failed = loadClient({ respond: () => { throw Error('offline'); } });
  assert.equal((await failed.client.setWorldActive(true)).ok, false);
  assert.equal(failed.document.title, 'Starport');
  for (const options of [{ hostname: '192.168.1.5' }, { mobile: true }]) {
    const { client, calls, document } = loadClient(options);
    assert.equal((await client.setWorldActive(true)).reason, 'unsupported');
    assert.equal(document.title, 'Starport');
    assert.equal(calls.length, 0);
  }
});

test('an authorized background exit retries the same fullscreen lease when the host regains focus', async () => {
  let foreground = false;
  const { client, calls, window } = loadClient({ respond: ({ action }) => {
    if (action === 'enter') return { ok: true, fullscreen: true, lease: 'auto' };
    return foreground ? { ok: true, fullscreen: false } :
      { ok: false, fullscreen: true, reason: 'not_foreground' };
  } });
  await client.setWorldActive(true);
  const result = await client.setWorldActive(false);
  assert.equal(result.reason, 'not_foreground');
  foreground = true;
  window.dispatchEvent(new Event('focus'));
  await client.ready();
  assert.equal(client.fullscreen, false);
  window.dispatchEvent(new Event('focus'));
  assert.deepEqual(calls.map(({ action, lease }) => [action, lease]),
    [['enter', ''], ['exit', 'auto'], ['exit', 'auto']]);
});

test('immersion allows one native entry key from a measured normal window and blocks keys once full', async () => {
  const entryKey = (client, { trusted = true, repeat = false } = {}) => {
    let prevented = false;
    client.guardImmersiveKey({ isTrusted: trusted, repeat, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  const { client, calls } = loadClient({ immersive: true, respond: ({ action }) => {
    if (action === 'status') {
      assert.equal(entryKey(client), true);
      return { ok: true, fullscreen: false };
    }
    assert.equal(entryKey(client, { trusted: false }), true);
    assert.equal(entryKey(client, { repeat: true }), true);
    assert.equal(entryKey(client), false);
    assert.equal(entryKey(client), true);
    return { ok: true, fullscreen: true, lease: 'auto' };
  } });
  await client.setWorldActive(true);
  assert.deepEqual(calls.map(({ action }) => action), ['status', 'enter']);
  assert.equal(client.fullscreen, true);
  assert.equal(entryKey(client), true);
});

test('a manual F11 exit detected on resize clears ownership without pressing F11 again', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { client, calls, window } = loadClient({ respond: ({ action }) =>
      action === 'enter' ? { ok: true, fullscreen: true, lease: 'auto' } : { ok: true, fullscreen: false } });
    await client.setWorldActive(true);
    window.dispatchEvent(new Event('resize'));
    mock.timers.tick(200);
    await client.ready();
    assert.equal(client.fullscreen, false);
    await client.setWorldActive(false);
    assert.deepEqual(calls.map(({ action }) => action), ['enter', 'status']);
  } finally {
    mock.timers.reset();
  }
});

test('resize waits for quiet and allows only one follow-up behind a pending status', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const { client, calls, window } = loadClient({ respond: ({ action }) => action === 'status'
    ? response : { ok: true, fullscreen: true, lease: 'auto' } });
  await client.setWorldActive(true);
  const resize = () => window.dispatchEvent(new Event('resize'));
  resize();
  t.mock.timers.tick(150);
  resize();
  t.mock.timers.tick(199);
  await client.ready();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(calls.length, 2);
  for (let i = 0; i < 4; i++) {
    resize();
    t.mock.timers.tick(200);
  }
  assert.equal(calls.length, 2);
  finish({ ok: true, fullscreen: true, lease: 'auto' });
  await client.ready();
  await client.ready();
  assert.deepEqual(calls.map(({ action }) => action), ['enter', 'status', 'status']);
});

test('leaving supersedes a status already in flight and exits with the toggle lease', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const { client, calls, window } = loadClient({ respond: ({ action }) => {
    if (action === 'status') return response;
    if (action === 'toggle') return { ok: true, fullscreen: true, lease: 'toggled' };
    return { ok: true, fullscreen: action === 'enter' };
  } });
  await client.setWorldActive(true);
  await client.toggle();
  window.dispatchEvent(new Event('resize'));
  t.mock.timers.tick(200);
  await Promise.resolve();
  const leaving = client.setWorldActive(false);
  finish({ ok: true, fullscreen: false });
  await leaving;
  assert.deepEqual(calls.map(({ action, lease }) => [action, lease]),
    [['enter', ''], ['toggle', ''], ['status', 'toggled'], ['exit', 'toggled']]);
});
