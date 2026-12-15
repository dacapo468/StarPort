import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Camera } from '../public/world/engine/camera.js';
import { clearSegment } from '../public/world/engine/collision.js';
import { FLOOR, PLAYER_RADIUS } from '../public/world/engine/room-geometry.js';
import { hasOpenYieldSpace, planSafeYield, resetMovement, safeYieldSegmentClear } from '../public/world/engine/movement.js';
import { DEFAULT_KEYBINDS, resolvePlayerSkin } from '../public/world/catalog.js';
import { createWorldHooks, companionIdentity } from '../public/world/engine/world-hooks.js';
import { createWorldSound, voiceProfile } from '../public/world/engine/sound.js';
import { createAudioLease, packetNeedsAttention } from '../public/world/shell/audio-lease.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';

const manifest = JSON.parse(await readFile(new URL('../public/world/assets/manifest.json', import.meta.url)));
const defaultRigId = resolvePlayerSkin().idle;
const playerRigs = new Map([[defaultRigId, manifest.rigs[defaultRigId]]]);
const narrow = [{ left: 530, right: 720, top: 550, bottom: 607 },
  { left: 530, right: 720, top: 649.2, bottom: 705 }];
function fixture(status = {}) {
  const keys = new Set();
  const camera = new Camera(1376, 768);
  const hooks = createWorldHooks();
  const scene = new LivingRoomScene();
  const effects = [], nudges = [];
  hooks.events.addEventListener('companion:nudge', event => nudges.push(event.detail));
  scene.enter({ moodRandom: () => .5, keys, camera, canvas: { style: {}, dataset: {} }, assets: new Map(), rigs: playerRigs, motion: true, hooks,
    musicPlaying: () => false, effectSound: name => effects.push(name), interact() {} });
  scene.syncShellState({ roomId: 'default', mode: 'roam', keybinds: DEFAULT_KEYBINDS,
    residents: [{ id: 'slot-1', companionId: 'default_claude' }], status: () => status });
  const [actor] = scene.companions;
  scene.socialAt = actor.nextAction = Infinity;
  const start = (y = 630, x = 600) => {
    resetMovement(scene.player, { x, y: 630 });
    resetMovement(actor, { x: 650, y });
    keys.add('ArrowRight');
  };
  const update = (frames = 1, after = () => {}) => {
    for (let i = 0; i < frames; i++) {
      scene.fixedUpdate(1 / 60);
      after();
    }
  };
  return { actor, scene, keys, hooks, effects, nudges, start, update, camera };
}

function sweptGap(a, b) {
  const x = a.previous.x - b.previous.x, y = a.previous.y - b.previous.y;
  const dx = a.x - b.x - x, dy = a.y - b.y - y;
  const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x + dx * t, y + dy * t) - a.radius - b.radius;
}

test('open-floor contact continuously pushes and batches measured distance on release', () => {
  const { actor, scene, keys, nudges, start, update } = fixture();
  scene.boxes = [];
  start(620);
  let moved = 0;
  update(50, () => {
    assert.ok(sweptGap(scene.player, actor) >= -1e-8);
    moved += Math.hypot(actor.x - actor.previous.x, actor.y - actor.previous.y);
  });
  assert.ok(actor.x > 740);
  assert.equal(nudges.length, 0);
  keys.clear();
  update();
  assert.equal(nudges.length, 1);
  assert.equal(nudges[0].movedDistance, moved);
  assert.equal(nudges[0].companionId, 'default_claude');
  assert.ok(nudges[0].clientEventId);
});

test('42.2 px lane permits longitudinal player push and still rejects AI side yielding', () => {
  const { actor, scene, start, update } = fixture();
  scene.boxes = narrow;
  start(625.9);
  assert.equal(hasOpenYieldSpace(actor, actor.radius, FLOOR, narrow), false);
  assert.equal(planSafeYield(actor, { x: Math.SQRT1_2, y: Math.SQRT1_2 }, FLOOR, narrow, scene.actors), null);
  update(32, () => assert.ok(sweptGap(scene.player, actor) >= -1e-8));
  assert.ok(actor.x > 710);
});

test('drag intent follows the current waypoint and clears on release or an invalid route', () => {
  const { actor, scene, keys, start, update, nudges } = fixture();
  scene.boxes = [];
  start(630, 613);
  keys.clear();
  scene.walkTo({ x: 850, y: 630 }, { dragging: true });
  scene.player.walkGoal = { x: 613, y: 400 };
  update(38);
  scene.endDragWalk();
  assert.equal(scene.player.pushIntent, null);
  update();
  assert.equal(nudges[0]?.outcome, 'yielded');
  scene.player.dragWalking = true;
  scene.player.walkGoal = { x: 900, y: 600 };
  scene.player.route = [];
  update();
  assert.equal(scene.player.pushIntent, null);
  assert.ok(actor.x > 700);
});

test('swept yield refuses entries, exits, crossings, and both sprint reservation forms', () => {
  const from = { x: 550, y: 640 }, to = { x: 600, y: 640 };
  const actor = { ...from, radius: 17 };
  const safe = other => safeYieldSegmentClear(actor, from, to, FLOOR, [], [actor, other]);
  const far = { x: 620, y: 570, radius: 17 };
  const entry = { x: 575, y: 639 }, outside = { x: 600, y: 560 };
  assert.ok(safe(far));
  for (const key of ['seat', 'pendingSeat', 'transition']) {
    for (const [a, b] of [[entry, outside], [outside, entry]]) {
      const reservation = { slot: { entry: a, exit: b, pose: 'sit' } };
      assert.equal(safe({ ...far, [key]: key === 'transition' ? { reservation } : reservation }), false);
    }
  }
  const dash = { x: 0, y: 1, speed: 600, remaining: .2 };
  assert.equal(safe({ ...far, x: 575, dash }), false);
  assert.equal(safe({ ...far, dash: { ...dash, interrupted: true, passage: {
    path: [{ x: 575, y: 580 }, { x: 575, y: 700 }],
  } } }), false);
  assert.equal(safe({ x: 575, y: 700, radius: 17, previous: { x: 575, y: 580 } }), false);
  assert.equal(safeYieldSegmentClear(actor, from, to, FLOOR, [{ left: 573, right: 577, top: 635, bottom: 645 }], []), false);
});

test('swept openness rejects the pinched midpoint between two furniture corners', () => {
  const from = { x: 642, y: 648 }, to = { x: 668, y: 622 }, mid = { x: 655, y: 635 };
  const boxes = [{ left: 570, right: 640, top: 550, bottom: 620 },
    { left: 670, right: 742, top: 650, bottom: 710 }];
  const radius = 17;
  assert.equal(clearSegment(from, to, radius, FLOOR, boxes), true);
  assert.equal(hasOpenYieldSpace(from, radius, FLOOR, boxes), true);
  assert.equal(hasOpenYieldSpace(to, radius, FLOOR, boxes), true);
  assert.equal(hasOpenYieldSpace(mid, radius, FLOOR, boxes), false);
  assert.equal(safeYieldSegmentClear({ ...from, radius }, from, to, FLOOR, boxes, []), false);
});

test('an AI planned side yield still stops on task changes, reservations, pats, and dash trajectories', () => {
  for (const interrupt of [
    (actor, _, status) => { status.status = 'asking'; },
    actor => { actor.pendingSeat = { item: {}, slot: { entry: { x: 400, y: 620 } } }; },
    actor => { actor.transition = { reservation: { item: {}, slot: {} }, entering: true }; },
    actor => { actor.state = 'happy'; },
    (actor, scene) => {
      scene.player.x = actor.x - 50;
      scene.player.y = actor.y + 32;
      scene.player.dash = { x: 1, y: 0, speed: 600, remaining: .2 };
    },
  ]) {
    const status = {};
    const { actor, scene, start } = fixture(status);
    scene.boxes = [];
    start(620);
    actor.nudgeYield = { target: { x: actor.x, y: actor.y + 24 }, from: { x: actor.x, y: actor.y },
      speed: 125, remainingTime: .42, byCompanion: {} };
    interrupt(actor, scene, status);
    scene.updateActivity(actor);
    const point = [actor.x, actor.y];
    scene.stepNudgeYield(actor, 1 / 60);
    assert.deepEqual([actor.x, actor.y, actor.vx, actor.vy], [...point, 0, 0]);
    assert.equal(actor.nudgeYield, null);
  }
});

test('the player pushes approval, question and pending companions; top-wall gait is silent', () => {
  for (const mode of ['asking', 'awaiting-approval', 'reserved']) {
    const status = {};
    const { actor, scene, start, update, keys, nudges } = fixture(status);
    scene.boxes = [];
    start(630, 614);
    if (mode === 'reserved') actor.pendingSeat = { slot: { pose: 'sit' }, item: { kind: 'lounge-sofa' } };
    else status.status = mode;
    update(10);
    keys.clear();
    update();
    assert.equal(nudges[0]?.outcome, 'yielded');
    assert.ok(actor.x > 665);
    assert.equal(actor.pendingSeat, null);
    if (mode !== 'reserved') assert.equal(actor.activity.type, mode);
  }
  const { scene, keys, effects, update } = fixture();
  scene.boxes = [{ left: 600, right: 660, top: 490, bottom: 710 }];
  resetMovement(scene.player, { x: 582, y: 620 });
  keys.add('ArrowRight');
  update(90);
  assert.equal(scene.player.state, 'move');
  assert.equal(scene.player.x, 582);
  assert.deepEqual(effects, []);
});

test('neighbor reaction and social bubbles paint below approval and question badges', () => {
  const { scene } = fixture();
  scene.furniture = [];
  scene.spriteFor = () => ({ recommendedHeightPx: 100, anchorY: 1 });
  const painted = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, fill() {},
    measureText: text => ({ width: text.length * 15 }),
    roundRect: (x, y, width, height) => painted.push({ kind: 'bubble', x, y, width, height }),
    arc: (x, y) => painted.push({ kind: 'arc', x, y }),
    fillText: text => painted.push({ kind: 'text', text }),
  };
  for (const status of ['awaiting-approval', 'asking']) {
    painted.length = 0;
    scene.drawLabels(ctx, [
      { x: 650, y: 600, z: 0, status: { status } },
      { x: 650, y: 635, z: 0, status: { status: 'running' }, reaction: { text: '借过', until: 5 } },
      { x: 620, y: 630, z: 0, social: { text: '…', until: 5 } },
    ]);
    const bubble = painted.find(row => row.kind === 'bubble');
    assert.ok(bubble.x <= 650 && bubble.x + bubble.width >= 650);
    assert.ok(bubble.y <= 482 && bubble.y + bubble.height >= 482);
    assert.deepEqual(painted.slice(-3), [{ kind: 'text', text: '···' }, { kind: 'arc', x: 650, y: 482 },
      { kind: 'text', text: '?' }]);
    assert.ok(painted.findIndex(row => row.text === '…') < painted.findIndex(row => row.text === '···'));
  }
});

test('scene tags both fast-path and animated sitting with the actual initiator', () => {
  for (const animated of [false, true]) {
    const { scene, actor } = fixture();
    const effects = [];
    scene.context.effectSound = (name, details) => effects.push([name, details.source]);
    for (const sitter of [scene.player, actor]) {
      const slot = { seat: { x: sitter.x + Number(animated) * 6, y: sitter.y }, facing: 1, pose: 'sit' };
      scene.beginSeatTransition(sitter, { slot, item: { kind: 'lounge-sofa' } }, true);
      if (animated) {
        assert.ok(sitter.transition);
        scene.stepSeat(sitter, .3);
      }
      assert.ok(sitter.seat);
    }
    assert.deepEqual(effects.filter(([name]) => name === 'sit'), [['sit', 'user'], ['sit', 'autonomous']]);
  }
});

test('resolvers get immutable identity context and safely reject invalid and asynchronous results', async () => {
  const hooks = createWorldHooks();
  const identity = companionIdentity({ id: 'comp:default_deepseek', rigBase: 'xiaofeiyu_idle',
    resident: { welcome: true, companionId: 'default_deepseek' } });
  assert.deepEqual(identity, { companionId: 'default_deepseek', actorId: 'comp:default_deepseek', identityKey: 'xiaofeiyu_idle' });
  assert.equal(companionIdentity({ id: 'comp:default_deepseek', resident: { welcome: true } }).companionId, null);
  assert.equal(companionIdentity({ id: 'comp:default_deepseek', resident: { companionId: '   ' } }).companionId, null);
  const fallback = { pitchScale: 1, cadence: .12, waveform: 'sine' };
  const off = hooks.registerResolver('voiceProfile', context => {
    assert.ok(Object.isFrozen(context));
    return { ...fallback, pitchScale: 1.4 };
  });
  assert.equal(hooks.resolve('voiceProfile', identity, fallback).pitchScale, 1.4);
  off();
  assert.equal(hooks.resolve('voiceProfile', identity, fallback), fallback);
  for (const unusable of [() => ({ ...fallback, clipUrl: '/external' }), () => ({ ...fallback, cadence: Infinity }),
    context => { context.identityKey = 'altered'; }, () => { throw Error('user resolver'); },
    async () => { throw Error('async resolver'); }, async () => ({ ...fallback, pitchScale: 1.5 }),
    () => ({ then(resolve, reject) { reject(Error('foreign thenable')); } })]) {
    hooks.registerResolver('voiceProfile', unusable);
    assert.equal(hooks.resolve('voiceProfile', identity, fallback), fallback);
  }
  await turn();
  assert.deepEqual(voiceProfile('custom-id'), voiceProfile('custom-id'));
  assert.notDeepEqual(voiceProfile('xiaofeiyu_idle'), voiceProfile('claude_idle'));
});

function storageFixture() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key), data };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

function mockAudio(nodes, failAt = Infinity) {
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = fields => {
    const row = { ...fields, connected: false, connect() { this.connected = true; },
      disconnect() { this.connected = false; } };
    nodes.push(row);
    return row;
  };
  let oscillators = 0;
  return class {
    currentTime = 10;
    state = 'running';
    destination = {};
    createGain() { return node({ gain: param }); }
    createBiquadFilter() { return node({ frequency: {} }); }
    createOscillator() {
      const index = oscillators++;
      return node({ frequency: param, stops: [], start() {
        if (index === failAt) throw new Error('fixture start error');
        this.started = true;
      }, stop(at) { this.stops.push(at); } });
    }
    close() { nodes.closes = (nodes.closes ?? 0) + 1; return Promise.resolve(); }
  };
}

test('synthesis fades the previous phrase and disposes once', () => {
  const nodes = [];
  const sound = createWorldSound({ Audio: mockAudio(nodes), random: () => .5 });
  const options = { identity: 'deepseek', level: 3 };
  assert.equal(sound.voice({}, .8, options), false);
  sound.unlock();
  const before = nodes.length;
  assert.ok(sound.voice({}, .8, options));
  const previous = nodes.slice(before);
  assert.ok(sound.voice({}, .8, options));
  const sources = previous.filter(n => n.started);
  assert.ok(sources.length && sources.every(n => n.stops.at(-1) === 10.018));
  for (const source of sources) source.onended();
  assert.ok(previous.every(n => !n.connected));
  assert.ok(sound.voicePlaying);
  sound.dispose();
  sound.dispose();
  assert.equal(nodes.closes, 1);
  assert.ok(nodes.every(n => !n.connected));
});

test('synthesis keeps the whole phrase connected until its last source ends', () => {
  const nodes = [];
  const sound = createWorldSound({ Audio: mockAudio(nodes), random: () => .5 });
  sound.unlock();
  const before = nodes.length;
  assert.ok(sound.voice({}, 1, { identity: 'deepseek', level: 5 }));
  const phrase = nodes.slice(before);
  const sources = phrase.filter(n => n.started);
  assert.ok(sources.length > 1);
  for (const source of sources.slice(1)) source.onended();
  assert.ok(sources[0].connected && sound.voicePlaying);
  sources[0].onended();
  assert.ok(phrase.every(n => !n.connected));
  assert.equal(sound.voicePlaying, false);
  sound.dispose();
});

test('synthesis disconnects every node when a later source fails to start', () => {
  const nodes = [];
  const sound = createWorldSound({ Audio: mockAudio(nodes, 1), random: () => .5 });
  sound.unlock();
  const before = nodes.length;
  assert.equal(sound.voice({}, 1, { identity: 'deepseek', level: 5 }), false);
  const phrase = nodes.slice(before);
  assert.ok(phrase.some(n => n.started));
  assert.ok(phrase.every(n => !n.connected));
  assert.equal(sound.voicePlaying, false);
  sound.dispose();
});

test('audio lease enforces focus, pin, rates, suppression and core ownership', async () => {
  const log = [];
  let time = 0, focused = true, blocked = false;
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  const win = new EventTarget();
  const storage = storageFixture();
  const channel = Object.assign(new EventTarget(), { close() { log.push('channel-closed'); }, postMessage() {} });
  const core = {};
  const unavailable = Symbol('unavailable');
  let player = { _core: core, setSpatialGain(gain) { core.gain = gain; } };
  const sound = { unlock() {}, stopAll() { log.push('stop'); }, dispose() { log.push('dispose'); },
    effect(name, options) { log.push([name, options.volume]); return true; },
    voice(profile, volume) { log.push(['voice', volume]); return true; } };
  const adapter = { request: async (name, options, callback) => {
    assert.equal(name, 'starport-world-audio-playback');
    await callback();
    log.push('release');
  } };
  const lease = createAudioLease({ sound, win, doc, storage, locks: adapter, openChannel: () => channel,
    now: () => time, id: 'test', music: () => player === unavailable ? undefined : player,
    state: () => ({ overlay: blocked }) });
  const note = category => lease.voice(voiceProfile('x'), category);
  try {
    lease.unlock();
    assert.ok(lease.owned);
    assert.equal(note('ambient'), false);
    assert.equal(note('interaction'), true);
    time = 1_199;
    assert.equal(note('interaction'), false);
    time = 39_999;
    assert.equal(note('ambient'), false);
    time = 40_000;
    assert.equal(note('ambient'), true);

    lease.spatialGain(.4);
    assert.equal(core.gain, .4);
    focused = false;
    lease.sync();
    await turn();
    assert.equal(core.gain, 1);
    assert.deepEqual(log.slice(-2), ['stop', 'release']);
    assert.equal(lease.owned, false);
    lease.setAmbiance('lively');
    assert.equal(lease.owned, false);
    lease.togglePin();
    assert.equal(lease.owned, true);
    assert.equal(lease.effect('footstep', { source: 'user' }), false);
    assert.equal(note('interaction'), false);
    time += 13_999;
    assert.equal(note('ambient'), false);
    time++;
    assert.equal(note('ambient'), true);
    time += 13_999;
    assert.equal(note('ambient'), false);
    time++;
    assert.equal(note('ambient'), true);
    assert.equal(log.at(-1)[1], .7 * .85 * .72);

    focused = true;
    win.dispatchEvent(new Event('focus'));
    assert.equal(lease.effect('footstep', { source: 'user' }), true);
    assert.equal(lease.effect('sit', { source: 'autonomous' }), true);
    const handoff = log.length;
    focused = false;
    win.dispatchEvent(new Event('blur'));
    assert.equal(lease.owned, true);
    assert.deepEqual(log.slice(handoff), ['stop']);
    assert.equal(note('ambient'), false);
    assert.equal(lease.effect('sit', { source: 'user' }), false);
    time += 14_000;
    assert.equal(note('ambient'), true);

    lease.suppressForApproval();
    assert.equal(lease.owned, false);
    lease.reconcileApproval(false);
    assert.equal(lease.owned, true);
    lease.hostTyping({ at: time, ttlMs: 4000 });
    assert.equal(lease.typing, true);
    assert.equal(lease.owned, true);
    assert.equal(lease.roomFeedbackAllowed, true);
    time += 14_000;
    assert.equal(note('ambient'), true);
    time += 4001;
    lease.sync();
    assert.equal(lease.typing, false);
    assert.equal(lease.owned, true);
    lease.setMuted(true);
    assert.equal(lease.owned, false);
    lease.setMuted(false);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(lease.owned, false);
    doc.hidden = false;
    lease.sync();
    blocked = true;
    lease.sync();
    assert.equal(lease.owned, false);
    blocked = false;
    lease.sync();

    win.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    assert.equal(lease.owned, false);
    win.dispatchEvent(new Event('pageshow'));
    assert.equal(lease.owned, true);
    focused = true;
    lease.setAmbiance('quiet');
    assert.equal(lease.settings.pin, '');
    assert.equal(note('interaction'), false);
    assert.equal(lease.effect('sit', { source: 'autonomous' }), false);
    assert.equal(lease.effect('sit'), false);
    assert.equal(lease.effect('ui', { source: 'user' }), true);
    assert.equal(log.at(-1)[1], .7 * .85 * .35);
    player = unavailable;
    assert.doesNotThrow(() => lease.spatialGain(.4));
    win.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    assert.equal(lease.owned, false);
    assert.equal(log.filter(value => value === 'dispose').length, 1);
    assert.equal(log.filter(value => value === 'channel-closed').length, 1);
  } finally { lease.dispose(); }
});

test('a newer focused claimant gets the Web Lock only after the old source stops', async () => {
  const storage = storageFixture();
  const log = [];
  const channels = new Set();
  const leases = [];
  let tail = Promise.resolve();
  const locks = {
    request(name, { signal }, play) {
      const next = tail.then(() => {
        signal.throwIfAborted();
        return play();
      });
      tail = next.catch(() => {});
      return next;
    },
  };
  function start(id, time) {
    const core = {};
    const channel = Object.assign(new EventTarget(), {
      postMessage(data) {
        for (const peer of channels) {
          if (peer !== channel) queueMicrotask(() => peer.dispatchEvent(new MessageEvent('message', { data })));
        }
      },
      close() { channels.delete(channel); },
    });
    channels.add(channel);
    const sound = { unlock() {}, stopAll() { log.push(id + ' stop'); }, dispose() {},
      voice() { log.push(id + ' start'); return true; } };
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
    const lease = createAudioLease({ sound, win: new EventTarget(), doc, storage, locks,
      id, now: () => time, openChannel: () => channel,
      music: () => ({ _core: core, setSpatialGain(gain) { core.gain = gain; log.push(id + ' gain ' + gain); } }) });
    leases.push(lease);
    lease.unlock();
    return { lease, core };
  }
  try {
    const first = start('first', 10);
    await turn();
    assert.equal(first.lease.voice(voiceProfile('first'), 'interaction'), true);
    first.lease.spatialGain(.4);
    const second = start('second', 20);
    assert.equal(second.lease.voice(voiceProfile('second'), 'interaction'), false);
    await turn();
    assert.equal(first.lease.owned, false);
    assert.equal(first.core.gain, 1);
    assert.equal(second.lease.voice(voiceProfile('second'), 'interaction'), true);
    second.lease.spatialGain(.5);
    assert.equal(second.core.gain, .5);
    assert.deepEqual(log, ['first start', 'first gain 0.4', 'first stop', 'first gain 1', 'second start', 'second gain 0.5']);
  } finally {
    for (const lease of leases) lease.dispose();
  }
});

test('Stage 3a activity freezes before releasing its audio lock, including in lively mode', async () => {
  const log = [];
  let focused = true;
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  const win = new EventTarget();
  const storage = storageFixture();
  const sound = { unlock() {}, stopAll() { log.push('stop'); }, dispose() {} };
  const locks = { async request(name, options, callback) { await callback(); log.push('release'); } };
  let activity = false;
  const lease = createAudioLease({ sound, win, doc, storage, locks, openChannel: () => null,
    id: 'rhythm', state: () => ({ activity }), onActivityLoss: () => log.push('freeze') });
  try {
    lease.unlock();
    lease.setAmbiance('lively');
    lease.togglePin();
    activity = true;
    lease.sync();
    assert.equal(lease.activityAllowed, true);
    focused = false;
    win.dispatchEvent(new Event('blur'));
    await turn();
    assert.deepEqual(log.slice(-3), ['freeze', 'stop', 'release']);
    assert.equal(lease.activityAllowed, false);
    assert.equal(lease.owned, false);

    focused = true;
    win.dispatchEvent(new Event('focus'));
    assert.equal(lease.activityAllowed, true);
    lease.suppressForApproval();
    await turn();
    assert.deepEqual(log.slice(-3), ['freeze', 'stop', 'release']);
    assert.equal(lease.activityVolume, null);
  } finally { lease.dispose(); }
});

test('Stage 3a activity supports foreground playback without Web Locks and honors iframe focus and coverage', () => {
  let visible = true;
  let frozen = 0;
  const frame = { clientWidth: 420, clientHeight: 350 };
  const host = Object.assign(new EventTarget(), { hidden: false, activeElement: frame, hasFocus: () => true });
  const parent = Object.assign(new EventTarget(), { document: host, StarportWorldDock: { isEmbedVisible: () => visible } });
  const win = Object.assign(new EventTarget(), { frameElement: frame, parent });
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  const lease = createAudioLease({ sound: { unlock() {}, stopAll() {}, dispose() {} }, win, doc,
    storage: storageFixture(), locks: null, openChannel: () => null, id: 'iframe', embedded: true,
    state: () => ({ activity: true }), onActivityLoss: () => frozen++ });
  try {
    lease.unlock();
    assert.equal(lease.activityAllowed, true);
    host.activeElement = { tagName: 'TEXTAREA' };
    host.dispatchEvent(new Event('focusin'));
    assert.equal(lease.activityAllowed, false);
    assert.equal(frozen, 1);
    host.activeElement = frame;
    host.dispatchEvent(new Event('focusin'));
    assert.equal(lease.activityAllowed, true);
    visible = false;
    host.dispatchEvent(new Event('starport-world-coverage'));
    assert.equal(lease.activityAllowed, false);
    assert.equal(frozen, 2);
  } finally { lease.dispose(); }
});

test('Stage 3a no-Web-Locks peers arbitrate through handoff, live heartbeats and expiry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const connected = new Set();
  const log = [];
  const leases = [];
  function start(id) {
    let focused = true;
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
    const channel = Object.assign(new EventTarget(), {
      offline: false,
      postMessage(data) {
        if (this.offline) return;
        for (const peer of connected) {
          if (peer !== this) queueMicrotask(() => peer.dispatchEvent(new MessageEvent('message', { data })));
        }
      },
      close() { connected.delete(this); },
    });
    connected.add(channel);
    const lease = createAudioLease({ id, win, doc, locks: null, openChannel: () => channel,
      storage: storageFixture(), state: () => ({ activity: true }),
      sound: { unlock() {}, stopAll() { log.push(id + ' stop'); }, dispose() {} },
      onActivityLoss() { log.push(id + ' freeze'); },
    });
    leases.push(lease);
    lease.unlock();
    return { lease, channel, focus(value) {
      focused = value;
      win.dispatchEvent(new Event(value ? 'focus' : 'blur'));
    } };
  }
  async function time(ms = 0) {
    t.mock.timers.tick(ms);
    await turn();
  }
  try {
    const first = start('A');
    const second = start('B');
    await time();
    assert.equal(first.lease.activityAllowed, false, 'claim discovery is silent');
    assert.equal(second.lease.activityAllowed, false);
    await time(100);
    assert.equal(first.lease.activityAllowed, false);
    assert.equal(second.lease.activityAllowed, true);

    await time(20);
    first.focus(true);
    assert.equal(first.lease.activityAllowed, false, 'a newcomer waits for the incumbent to yield');
    await time();
    assert.deepEqual(log.slice(-2), ['B freeze', 'B stop']);
    assert.equal(first.lease.activityAllowed, true);
    assert.equal(second.lease.activityAllowed, false);

    for (let beat = 0; beat < 5; beat++) {
      await time(700);
      assert.equal(first.lease.activityAllowed, true);
      assert.equal(second.lease.activityAllowed, false);
    }
    first.focus(false);
    assert.equal(first.lease.activityAllowed, false);
    await time();
    assert.equal(second.lease.activityAllowed, true, 'explicit release allows a prompt handoff');

    second.channel.offline = true;
    first.focus(true);
    await time();
    await time(1000);
    assert.equal(first.lease.activityAllowed, false, 'the old owner has not expired at one second');
    for (let beat = 0; beat < 3; beat++) await time(700);
    assert.equal(first.lease.activityAllowed, true, 'a vanished claimant does not keep the lease');
  } finally { leases.forEach(lease => lease.dispose()); }
});

test('all live packet attention shapes work and stage HUD buttons use theme line SVGs', async () => {
  for (const packet of [{ run: { approvals: [{}] } }, { approvals: [{}] }, { asking: ['a'] },
    { awaitingApproval: ['a'] }, { message: { details: { questions: [{}] } } },
    { patch: { details: { questions: [{}] } } }, { patch: { fields: { approvals: [{}] } } }]) {
    assert.ok(packetNeedsAttention(packet));
  }
  assert.equal(packetNeedsAttention({ run: { approvals: [] }, patch: { details: { questions: [] } } }), false);
  const html = await readFile(new URL('../public/world/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/world/world.css', import.meta.url), 'utf8');
  for (const id of ['music-btn', 'minigames-btn', 'bond-guide-btn', 'build-btn', 'system-btn', 'world-workbench-btn']) {
    const button = html.match(new RegExp('<button [^>]*id="' + id + '"[^>]*>.*?</button>'))?.[0];
    assert.ok(button?.includes('stroke="currentColor"'));
    assert.doesNotMatch(button, /\p{Extended_Pictographic}/u);
  }
  const settings = html.match(/<fieldset class="esc-section world-audio-settings">([\s\S]*?)<\/fieldset>/)[1];
  assert.doesNotMatch(settings, /data-esc-ambiance|world-ambiance/);
  const controls = settings.match(/<button\b.*?<\/button>/g);
  assert.equal(controls.length, 1);
  for (const control of controls) {
    assert.match(control, /class="bar-btn world-stage1-btn"/);
    assert.match(control, /aria-pressed="(?:true|false)"/);
    assert.match(control, /stroke="currentColor"/);
    assert.doesNotMatch(control, /\p{Extended_Pictographic}/u);
  }
  assert.match(settings, /type="checkbox" id="audio-pin-setting"/);
  assert.match(settings, /type="range"/);
  assert.match(css, /grid-template-areas: "room player" "exit exit"/);
  assert.doesNotMatch(css, /#esc-menu\s+\.esc-section:(?:nth-child|first-child)/);
  for (const token of ['surface-main', 'surface-control', 'ink', 'border-hairline', 'muted', 'accent', 'surface-control-hover']) {
    assert.ok(css.includes('var(--' + token + ')'));
  }
});

