import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioLease } from '../public/world/shell/audio-lease.js';

const pinKey = 'starport-world-audio-pin';
const ambianceKey = 'starport-world-ambiance';
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { channel = true, savedPin, ambiance } = {}) {
  const saved = new Map();
  if (savedPin !== undefined) saved.set(pinKey, savedPin);
  if (ambiance !== undefined) saved.set(ambianceKey, ambiance);
  const storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const peers = new Set();
  const messages = [];
  const openChannel = () => {
    if (!channel) return null;
    const peer = Object.assign(new EventTarget(), {
      postMessage(data) {
        assert.ok(peers.has(peer), 'closed channels must not send messages');
        messages.push(data);
        for (const target of peers) {
          if (target !== peer) queueMicrotask(() => target.dispatchEvent(new MessageEvent('message', { data })));
        }
      },
      close() { peers.delete(peer); },
    });
    peers.add(peer);
    return peer;
  };
  const open = id => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => false });
    const changes = [];
    const lease = createAudioLease({
      win, doc, id, storage, openChannel,
      sound: { unlock() {}, stopAll() {}, dispose() {} },
      locks: { request: async (name, options, callback) => {
        assert.equal(name, 'starport-world-audio-playback');
        if (!options.signal.aborted) await callback();
      } },
      onChange: () => changes.push(lease.settings.pin),
    });
    t.after(() => lease.dispose());
    return { lease, win, changes, hide: persisted => win.dispatchEvent(Object.assign(new Event('pagehide'), { persisted })) };
  };
  return { open, saved, messages };
}

for (const channel of [true, false]) {
  test(`reopening synchronously restores the last pin choice (BroadcastChannel: ${channel})`, t => {
    const { open, saved, messages } = fixture(t, { channel });
    const first = open('first');
    assert.deepEqual([...saved], []);
    first.lease.setPin(true);
    first.hide(false);
    assert.ok(saved.get(pinKey) && saved.get(pinKey) !== 'first');
    const next = open('next');
    assert.equal(next.lease.settings.pin, next.lease.id);
    assert.deepEqual(next.changes, []);
    next.lease.unlock();
    assert.equal(next.lease.owned, true);
    if (channel) assert.ok(messages.some(data => data.type === 'yield-request' && data.priority === 1));
    next.lease.setPin(false);
    next.lease.dispose();
    assert.equal(saved.get(pinKey), '');
    assert.equal(open('last').lease.settings.pin, '');
  });
}

test('an overlapping replacement takes the pin as soon as the old window closes', async t => {
  const { open } = fixture(t);
  const frame = open('frame').lease;
  frame.setPin(true);
  const popup = open('popup').lease;
  await flush();
  assert.equal(popup.settings.pin, frame.id);
  frame.dispose();
  await flush();
  assert.equal(popup.settings.pin, popup.id);
  popup.setPin(false);
  const replacement = open('replacement').lease;
  popup.dispose();
  await flush();
  assert.equal(replacement.settings.pin, '');
});

test('live peers answer probes and only the latest manually selected window is pinned', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { open } = fixture(t);
  const first = open('first').lease;
  first.setPin(true);
  const next = open('next').lease;
  await flush();
  t.mock.timers.tick(1000);
  assert.equal(next.settings.pin, first.id);
  next.setPin(true);
  first.setPin(false); // Its view still shows the previous owner.
  await flush();
  assert.equal(next.settings.pin, next.id);
  assert.equal(first.settings.pin, next.id);
  first.dispose();
  assert.equal(next.settings.pin, next.id);
});

test('a stale UUID is recovered after probing, with one owner across concurrent candidates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dead = 'e126abe7-12d6-46f9-9c90-3247623f025c';
  const { open, saved, messages } = fixture(t, { savedPin: dead });
  const candidates = ['a', 'b', 'c'].map(id => open(id).lease);
  assert.equal(saved.get(pinKey), dead);
  assert.equal(messages.filter(data => data.type === 'pin-probe' && data.owner === dead).length, 3);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(saved.get(pinKey), candidates[0].id);
  assert.ok(candidates.every(lease => lease.settings.pin === candidates[0].id));
  candidates[0].dispose();
  await flush();
  assert.equal(saved.get(pinKey), candidates[1].id);
  assert.ok(candidates.slice(1).every(lease => lease.settings.pin === candidates[1].id));
});

test('quiet clears the remembered pin and cancels stale-owner recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { open, saved } = fixture(t, { savedPin: 'crashed' });
  const first = open('first').lease;
  const next = open('next').lease;
  first.setAmbiance('quiet');
  await flush();
  assert.equal(next.settings.ambiance, 'quiet');
  first.setPin(true);
  next.setPin(true);
  t.mock.timers.tick(1000);
  assert.equal(saved.get(pinKey), '');
  assert.equal(next.settings.pin, '');
  next.setAmbiance('lively');
  assert.equal(next.settings.pin, '');
});

test('a warm suspend yields to an active window and can reclaim on resume', async t => {
  const { open } = fixture(t);
  const first = open('first').lease;
  first.setPin(true);
  first.setHostSuspended(true);
  first.setHostSuspended(false);
  assert.equal(first.settings.pin, first.id);
  first.setHostSuspended(true);
  const next = open('next').lease;
  assert.equal(next.settings.pin, next.id);
  first.setHostSuspended(false);
  await flush();
  assert.equal(first.settings.pin, next.id);
  first.setHostSuspended(true);
  next.dispose();
  await flush();
  assert.equal(first.settings.pin, '');
  first.setHostSuspended(false);
  assert.equal(first.settings.pin, first.id);
});

test('BFCache retains the pin and restores an unlocked background lease', t => {
  const { open, saved } = fixture(t);
  const { lease, hide, win } = open('cached');
  lease.setPin(true);
  lease.unlock();
  assert.equal(lease.owned, true);
  hide(true);
  lease.suspend({ keepPin: true });
  assert.equal(lease.owned, false);
  assert.equal(saved.get(pinKey), lease.id);
  win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  lease.setHostSuspended(false);
  assert.equal(lease.settings.pin, lease.id);
  assert.equal(lease.owned, true);
});

test('a disposed window cannot claim a stale pin when its probe would expire', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { open, saved } = fixture(t, { savedPin: 'crashed' });
  const { lease, changes } = open('disposed');
  lease.dispose();
  t.mock.timers.tick(1000);
  assert.equal(saved.get(pinKey), 'crashed');
  assert.deepEqual(changes, []);
});

test('pinned unfocused companion sound survives host IME typing and blur transitions without cutting ambient weather', async t => {
  let focused = true, time = 1000;
  const ambientLevels = [], events = [];
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  const saved = new Map();
  const lease = createAudioLease({
    win, doc, id: 'pinned-planet', hostId: 'workbench-host', now: () => time,
    storage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    openChannel: () => null,
    locks: { request: async (_, { signal }, run) => { if (!signal.aborted) await run(); } },
    sound: {
      unlock() {},
      stopCues() { events.push('stopCues'); },
      stopAll() { events.push('stopAll'); },
      setAmbient(weather, level) { ambientLevels.push([weather, level]); },
      voice: () => { events.push('voice'); return true; },
      dispose() {},
    },
  });
  t.after(() => lease.dispose());

  lease.setPin(true);
  lease.unlock();
  lease.setWeather('rain');
  await flush();
  assert.equal(lease.owned, true);
  assert.ok(ambientLevels.at(-1)[1] > 0);

  // Losing window focus keeps ambient weather running (stopCues only, never stopAll).
  events.length = 0;
  focused = false;
  win.dispatchEvent(new Event('blur'));
  assert.equal(lease.owned, true);
  assert.deepEqual(events, ['stopCues']);
  assert.ok(ambientLevels.at(-1)[1] > 0);

  // Typing with WeChat IME in the host workbench sends repeated host-typing signals;
  // pinned background companion audio must stay owned and audible throughout.
  for (const step of [0, 1500, 3000]) {
    time += step;
    lease.hostTyping({ hostId: 'workbench-host', state: 'active', at: time, ttlMs: 4000 });
    assert.equal(lease.typing, true);
    assert.equal(lease.intimacyTyping, true);
    assert.equal(lease.owned, true);
    assert.ok(ambientLevels.at(-1)[1] > 0);
  }
  assert.ok(!events.includes('stopAll'));
  time += 40_000;
  lease.hostTyping({ hostId: 'workbench-host', state: 'active', at: time, ttlMs: 4000 });
  assert.equal(lease.voice({}, 'ambient'), true);
});
