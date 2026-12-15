import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { Camera } from '../public/world/engine/camera.js';
import { pushSegmentClear, resetMovement } from '../public/world/engine/movement.js';
import { DEFAULT_KEYBINDS, stableCompanionIdentity } from '../public/world/catalog.js';
import { DEFAULT_FURNITURE, FLOOR } from '../public/world/engine/room-geometry.js';
import { bondVoicePath, BOND_PERSONALITIES, resolveBondBubble, resolvePersonality, resolvePushBubble } from '../public/world/engine/bond-pack.js';
import { environmentLine } from '../public/world/engine/bond-dialogue.js';
import { createWorldSound, voiceProfile } from '../public/world/engine/sound.js';
import { AMBIANCE_PROFILES, createAudioLease } from '../public/world/shell/audio-lease.js';
import { mergeBusySnapshot } from '../public/world/shell/world-activity.js';

const dt = 1 / 60;
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function frameSeed(t) {
  let state = 1;
  t.mock.method(Math, 'random', () => ((state = (1664525 * state + 1013904223) >>> 0) / 4294967296));
  return seed => { state = seed; };
}

function createRoom(mode, { music = true, count = 8, bonded = true, sessionStorage } = {}) {
  const scene = new LivingRoomScene();
  const events = [], started = [], visited = { sofa: 0, speaker: 0 };
  const keys = new Set();
  const storage = { getItem: () => null, setItem() {} };
  const document = Object.assign(new EventTarget(), { hasFocus: () => true, hidden: false });
  const lease = createAudioLease({
    doc: document, win: new EventTarget(), storage, id: 'test', now: () => (scene.time ?? 0) * 1000,
    locks: { request: async (_name, _options, callback) => callback() }, openChannel: () => null,
    sound: { unlock() {}, voice: () => true, stopAll() {}, dispose() {} },
  });
  lease.setAmbiance(mode);
  lease.unlock();
  const rolls = { intimacy: 0, roomBond: 0 };
  const autonomousRandom = channel => (Math.imul(++rolls[channel], 2654435761) >>> 0) / 2 ** 32;
  scene.enter({ moodRandom: () => .5, autonomousRandom, sessionStorage, camera: new Camera(1376, 768), assets: new Map(), keys, motion: false,
    canvas: { style: {}, dataset: {} }, musicPlaying: () => music, ambiance: () => lease.settings.ambiance,
    voice: (actor, action, category, _partner, episode) => lease.voice(voiceProfile(actor.id), category, {
      action, episode,
      onStart: () => started.push({ action, at: scene.time }),
    }),
    hooks: { resolve: (_name, _detail, fallback) => fallback,
      emit: (type, detail) => events.push({ type, ...detail }) } });
  const residents = Array.from({ length: count }, (_, i) => ({ id: 'r' + i, companionId: 'c' + i, name: '测试伙伴 ' + i }));
  const state = { roomId: 'fixture', room2d: { version: 2, items: DEFAULT_FURNITURE }, mode: 'roam',
    keybinds: DEFAULT_KEYBINDS, residents, status: () => null, busyCompanionIds: new Set(),
    bonds: Object.fromEntries(bonded ? residents.map(row => [row.companionId, { level: 5 }]) : []) };
  scene.setAmbiance(mode);
  scene.syncShellState(state);
  const previous = new Map();
  const advance = (seconds, check = () => {}) => {
    for (let n = 0; n < seconds * 60; n++) {
      scene.fixedUpdate(dt);
      for (const actor of scene.companions) {
        const seat = actor.seat?.item;
        if (seat && seat !== previous.get(actor)) {
          if (seat.kind === 'lounge-sofa') visited.sofa++;
          if (seat.kind === 'music-speaker') visited.speaker++;
        }
        previous.set(actor, seat);
      }
      check();
    }
  };
  return { scene, lease, state, advance, events, started, visited };
}

test('120 seconds of the same room distinguish the three profiles', t => {
  const seed = frameSeed(t);
  const rows = [];
  for (const bonded of [true, false]) {
    for (const mode of ['quiet', 'daily', 'lively']) {
      seed(27);
      const f = createRoom(mode, { bonded });
      try {
        const invitations = new Set();
        f.advance(120, () => {
          for (const actor of f.scene.companions) if (f.scene.invitationFor(actor) === 'tietie')
            invitations.add(actor.intimacy.id);
          if (f.scene.roomBond.sofa) invitations.add(f.scene.roomBond.sofa);
        });
        const bubbles = f.events.filter(event => event.type === 'companion:bubble');
        rows.push({ bonded, mode, first: bubbles[0]?.time ?? null,
          pairs: bubbles.filter(event => event.source === 'social').length / 2,
          greetings: bubbles.filter(event => event.source === 'greet').length,
          voicesStarted: f.started.length, ...f.visited,
          intimacy: invitations.size + bubbles.filter(event => ['inviteGames','inviteMusic','reversePat'].includes(event.source)).length });
      } finally { f.lease.dispose(); }
    }
    t.diagnostic(JSON.stringify(rows.slice(-3)));
    const [quiet, daily, lively] = rows.slice(-3);
    assert.equal(quiet.first, null);
    assert.equal(quiet.voicesStarted, 0);
    assert.equal(quiet.intimacy, 0);
    assert.ok(quiet.sofa > 0 && quiet.speaker > 0);
    assert.ok(daily.greetings <= 1 && lively.greetings <= 1);

    assert.ok(lively.pairs >= daily.pairs && lively.pairs <= 4);
    if (bonded) {
      assert.ok(daily.intimacy > 0 && lively.intimacy > 0, JSON.stringify(rows));
      for (const timer of ['visit', 'intimacy', 'invite']) {
        assert.ok(AMBIANCE_PROFILES.lively[timer][1] < AMBIANCE_PROFILES.daily[timer][0]);
      }
      assert.ok(lively.voicesStarted > daily.voicesStarted, JSON.stringify(rows));
    } else {
      assert.equal(daily.intimacy, 0);
      assert.equal(lively.intimacy, 0);
    }
    assert.ok(lively.speaker + lively.sofa > daily.speaker + daily.sofa);
  }
});

function checkEightPersonPressure(t, mode, bonded, music) {
  const seed = frameSeed(t);
  let minimum = Infinity, pairs = 0;
  const worst = [];
  for (let i = 1; i <= 36; i++) {
    seed(i);
    const f = createRoom(mode, { music, bonded });
    const durations = new Map(), measuredDurations = new Map(), shown = new Set();
    let max = 0, measuredMax = 0, pair, detail;
    try {
      f.advance(36, () => {
        for (const [index, a] of f.scene.companions.entries()) {
          if (mode === 'lively' && a.social && !shown.has(a.social)) {
            shown.add(a.social);
            pairs++;
            minimum = Math.min(minimum, gap(a, a.social.partner));
          }
          for (const b of f.scene.companions.slice(index + 1)) {
            const key = a.id + '/' + b.id;
            const bothStopped = [a, b].every(actor =>
              !actor.transition && !actor.dash && Math.hypot(actor.vx, actor.vy) <= 4);
            const frames = gap(a, b) < 75 && bothStopped ? (durations.get(key) ?? 0) + 1 : 0;
            durations.set(key, frames);
            const measuredStopped = [a, b].every(actor => !actor.transition && !actor.dash && gap(actor, actor.previous) / dt <= 4);
            const measuredFrames = gap(a, b) < 75 && measuredStopped ? (measuredDurations.get(key) ?? 0) + 1 : 0;
            measuredDurations.set(key, measuredFrames);
            measuredMax = Math.max(measuredMax, measuredFrames);
            if (frames > max) {
              max = frames;
              pair = key;
              if (frames >= 100) detail = [a, b].map(actor => ({
                x: actor.x, y: actor.y, state: actor.state, route: actor.route, elapsed: actor.routeProgress?.elapsed,
                seat: actor.seat?.item.kind, pendingSeat: actor.pendingSeat?.item.kind, walking: actor.leisureWalking,
                yield: !!actor.walkYield, door: !!actor.walkDoor, effect: !!actor.nudgeYield, visit: !!actor.visit,
                timer: actor.actionTimer, social: !!actor.social, retry: actor.crowdRetry, crowdSeconds: actor.crowdSeconds,
              }));
            }
          }
        }
      });
      worst.push({ mode, bonded, seed: i, music, seconds: max / 60, measuredSeconds: measuredMax / 60, pair, detail });
    } finally { f.lease.dispose(); }
  }
  t.diagnostic(JSON.stringify({ minimum, pairs: pairs / 2, worst }));
  if (mode === 'lively') {
    assert.ok(pairs > 0);
    assert.ok(minimum >= 75);
  }
  assert.deepEqual(worst.filter(row => row.seconds >= 2 || row.measuredSeconds >= 2), []);
}
for (const mode of ['daily', 'lively']) for (const bonded of [false, true]) for (const music of [false, true]) {
  test(`eight-person pressure: ${mode}, ${bonded ? 'Lv.5' : 'no bonds'}, music ${music ? 'on' : 'off'}`,
    t => checkEightPersonPressure(t, mode, bonded, music));
}

test('the idle walker can turn out of a speaker-side pocket with no clear straight exit', () => {
  const { scene, lease } = createRoom('daily', { count: 2 });
  try {
    const [walker, listener] = scene.companions;
    resetMovement(walker, { x: 600, y: 600 });
    resetMovement(listener, { x: 565, y: 600 });
    resetMovement(scene.player, { x: 900, y: 625 });
    const seat = { x: listener.x, y: listener.y };
    listener.seat = { item: { kind: 'music-speaker' }, slot: { seat, entry: seat, exit: seat } };
    scene.boxes = [{ left: 500, right: 582, top: 603, bottom: 674 },
      { left: 618, right: 750, top: 540, bottom: 622 },
      { left: 500, right: 670, top: 674, bottom: 752 }];
    const route = scene.moveAwayFromCrowd(walker, { seatExit: true });
    assert.ok(route.length > 1, JSON.stringify(route));
    assert.ok(gap(route.at(-1), listener) >= 75);
    assert.equal(pushSegmentClear(walker, walker, route.at(-1), FLOOR, scene.boxes, scene.actors), false);
    for (const [i, to] of route.entries()) {
      assert.ok(pushSegmentClear(walker, route[i - 1] ?? walker, to, FLOOR, scene.boxes, scene.actors));
    }
  } finally { lease.dispose(); }
});

test('completion feedback merges a matching upgrade and suppresses stale or busy presentations', () => {
  const { scene, state, lease, events, started } = createRoom('lively', { count: 1 });
  try {
    const [actor] = scene.companions;
    const { companionId } = actor.resident;
    scene.setPlayerBusy(true); // Exercise the existing one-person completion presentation.
    let epoch = 1, hearts = 0;
    scene.context.feedbackEpoch = () => epoch;
    scene.context.voice = (_actor, action) => started.push(action);
    const completionSounds = [];
    scene.context.effectSound = name => completionSounds.push(name);
    scene.bondHearts = () => { hearts++; };
    const start = id => {
      actor.status = { status: 'running', chatId: 'chat', runId: id };
      scene.updateActivity(actor);
    };
    const complete = (runId, upgradeRunId) => scene.receiveWorkCompletion(actor, {
      chatId: 'chat', runId, roomId: state.roomId,
      bondUpdate: upgradeRunId && { leveledUp: true, roomId: state.roomId, companionId,
        completionChatId: 'chat', completionRunId: upgradeRunId },
    }, epoch);
    const finish = () => {
      actor.status = { status: 'idle' };
      scene.time += 1;
      scene.updateActivity(actor);
    };
    const bubbles = () => events.filter(event => event.type === 'companion:bubble').map(event => event.source);
    start('upgrade');
    complete('upgrade', 'upgrade');
    assert.deepEqual(bubbles(), []);
    finish();
    assert.deepEqual(bubbles(), ['levelUp']);
    assert.deepEqual(started, ['levelUp']);
    assert.equal(hearts, 1);
    start('remote-busy');
    complete('remote-busy');
    state.busyCompanionIds.add(companionId);
    finish();
    state.busyCompanionIds.delete(companionId);
    scene.updateActivity(actor);
    start('remote-busy-upgrade');
    complete('remote-busy-upgrade', 'remote-busy-upgrade');
    state.busyCompanionIds.add(companionId);
    finish();
    state.busyCompanionIds.delete(companionId);
    scene.updateActivity(actor);
    start('blocked');
    complete('blocked', 'blocked');
    scene.clearPendingCompletionFeedback();
    epoch++;
    finish();
    assert.deepEqual(bubbles(), ['levelUp']);
    assert.deepEqual(started, ['levelUp']);
    assert.equal(hearts, 1);
    start('plain');
    complete('plain', 'unrelated');
    finish();
    assert.deepEqual(bubbles(), ['levelUp', 'workDone']);
    assert.deepEqual(started, ['levelUp'], 'work completion uses the workbench notification');
    assert.deepEqual(completionSounds, ['levelUpChime']);
    assert.equal(hearts, 1);
    start('chat-first');
    actor.activity.runId = null;
    complete('chat-first', 'chat-first');
    finish();
    assert.deepEqual(bubbles(), ['levelUp', 'workDone', 'levelUp']);
    start('different-run');
    complete('unrelated', 'unrelated');
    finish();
    assert.deepEqual(bubbles(), ['levelUp', 'workDone', 'levelUp']);
    complete('fast', 'fast');
    assert.deepEqual(bubbles(), ['levelUp', 'workDone', 'levelUp', 'levelUp']);
    state.busyCompanionIds.add(companionId);
    complete('fast-but-remote-busy', 'fast-but-remote-busy');
    complete('plain-fast-but-remote-busy');
    state.busyCompanionIds.delete(companionId);
    scene.updateActivity(actor);
    assert.deepEqual(bubbles(), ['levelUp', 'workDone', 'levelUp', 'levelUp']);
    assert.deepEqual(started, ['levelUp', 'levelUp', 'levelUp']);
    assert.equal(hearts, 3);
  } finally { lease.dispose(); }
});

test('a delayed completion from a busy overlap stays silent after a newer snapshot clears the companion', () => {
  const { scene, state, lease, events, started } = createRoom('lively', { count: 1 });
  try {
    const [actor] = scene.companions;
    const { companionId } = actor.resident;
    const { roomId } = state;
    const busy = { busyVersion: 3, busyCompanionIds: [companionId] };
    const idle = { busyVersion: 4, busyCompanionIds: [] };
    state.busyVersion = -1;
    scene.context.feedbackEpoch = () => 1;
    scene.context.voice = (_actor, action) => started.push(action);
    let hearts = 0;
    scene.bondHearts = () => { hearts++; };
    const sources = () => events.filter(event => event.type === 'companion:bubble').map(event => event.source);

    mergeBusySnapshot(state, busy);
    mergeBusySnapshot(state, idle);
    for (const runId of ['plain', 'upgrade']) {
      const bondUpdate = runId === 'upgrade' ? { leveledUp: true, roomId, companionId,
        completionChatId: 'chat', completionRunId: runId } : undefined;
      assert.equal(mergeBusySnapshot(state, busy), false);
      assert.equal(state.busyCompanionIds.has(companionId), false);
      scene.receiveWorkCompletion(actor, { roomId, chatId: 'chat', runId, busy, bondUpdate }, 1);
      assert.ok(!actor.pendingWorkDone);
    }
    scene.updateActivity(actor);
    assert.deepEqual(sources(), []);
    assert.deepEqual(started, []);
    assert.equal(hearts, 0);

    scene.setPlayerBusy(true);
    scene.receiveWorkCompletion(actor, { roomId, chatId: 'chat', runId: 'new', busy: idle }, 1);
    assert.deepEqual(sources(), ['workDone']);
    assert.deepEqual(started, [], 'the autonomous completion bubble is silent');
  } finally { lease.dispose(); }
});

test('quiet and live busy flags unwind paused social routes with the simulation frozen', () => {
  const f = createRoom('daily', { count: 2 });
  try {
    const [a, b] = f.scene.companions;
    f.scene.boxes = [];
    resetMovement(a, { x: 450, y: 620 });
    resetMovement(b, { x: 555, y: 620 });
    const route = [{ x: 446, y: 700 }];
    a.route = route;
    a.leisureWalking = true;
    assert.equal(f.scene.startSocial(a, b), true);
    f.scene.setAmbiance('quiet');
    assert.equal(a.route, route);
    assert.equal(a.actionTimer, 0);
    assert.equal(b.social, null);
    f.scene.setAmbiance('lively');
    assert.equal(f.scene.startSocial(a, b), true);
    f.state.busyCompanionIds.add(b.resident.companionId);
    f.scene.reconcileSocial();
    assert.equal(a.route, route);
    assert.equal(b.social, null);
    assert.equal(f.scene.startSocial(a, b), false);
  } finally { f.lease.dispose(); }
});

test('official identity and three dialogue tiers respect default personality and user overrides', () => {
  const ids = ['default_deepseek', 'default_claude', 'default_chatgpt', 'default_gemini'];
  assert.equal(stableCompanionIdentity({ id: 'custom', name: 'Claude', appearance2d: 'claude' }), undefined);
  const lines = ids.map(companionId => resolveBondBubble(null, 5, 'pet', { identity: stableCompanionIdentity({ companionId }) }));
  assert.equal(new Set(lines).size, 4);
  for (const personality of BOND_PERSONALITIES) for (const category of ['pet', 'social', 'tietie', 'workDone']) {
    const pack = { personality };
    const first = [1, 3, 5].map(level => resolveBondBubble(pack, level, category));
    assert.equal(new Set(first).size, 3);
    assert.notEqual(first[2], resolveBondBubble(pack, 5, category, { index: 1 }));
  }
  const pack = { personality: 'clingy', stages: { 2: { bubbles: { pet: ['{callUser}，第一句。', '第二句。'] } } } };
  assert.equal(resolvePersonality(null), 'gentle');
  assert.equal(resolveBondBubble(pack, 5, 'pet', { identity: 'deepseek', index: 1 }), '第二句。');
  assert.notEqual(resolveBondBubble(pack, 5, 'tietie', { identity: 'deepseek', index: 1 }), '第二句。');
  assert.notEqual(resolveBondBubble(pack, 4, 'tietie', { identity: 'deepseek' }),
    resolveBondBubble(pack, 5, 'tietie', { identity: 'deepseek' }));
  assert.equal(resolveBondBubble(pack, 5, 'hugDodge', { identity: 'deepseek' }), '');
  assert.equal(bondVoicePath({ voices: { pet: 'assets/hello.wav' } }, 'tietie'), 'assets/hello.wav');
  assert.equal(bondVoicePath({ voices: { cry: 'assets/hello.wav' } }, 'hugChase'), undefined);
});

test('MiniMax defaults to energetic and has distinct lines for every tier and weather cue', () => {
  const identity = stableCompanionIdentity({ builtinKey: 'default_minimax', id: 'restored' });
  assert.equal(identity, 'minimax');
  assert.equal(resolvePersonality(null, identity), 'energetic');
  assert.equal(resolvePersonality(null), 'gentle');
  for (const personality of ['gentle', 'tsundere']) {
    assert.equal(resolvePersonality({ schemaVersion: 1, personality }, identity), personality);
  }
  for (const action of ['greet', 'pet', 'tietie', 'social']) {
    const lines = [1, 3, 5].flatMap(level => [0, 1].map(index => {
      const line = resolveBondBubble(null, level, action, { identity, index });
      assert.ok(line.length > 0 && [...line].length <= 48);
      assert.notEqual(line, resolveBondBubble({ personality: 'energetic' }, level, action, { index }));
      return line;
    }));
    assert.equal(new Set(lines).size, 6, action);
  }
  const cues = ['dawn', 'evening', 'night', 'rain', 'storm', 'snow', 'meteor'];
  const lines = cues.map(cue => {
    const line = environmentLine('energetic', identity, cue, 0);
    assert.ok(line.length > 0 && [...line].length <= 48);
    assert.notEqual(line, environmentLine('energetic', undefined, cue, 0));
    return line;
  });
  assert.equal(new Set(lines).size, cues.length);
  for (const scene of ['playful', 'workLift']) {
    assert.notEqual(resolvePushBubble(null, 5, scene, 1, identity),
      resolvePushBubble({ personality: 'energetic' }, 5, scene, 1));
  }
});

test('voice schedules are distinct by official partner, action, and bond tier', () => {
  const notes = [];
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class Audio {
    currentTime = 0;
    state = 'running';
    destination = {};
    createGain() { return { gain: param, connect() {}, disconnect() {} }; }
    createBiquadFilter() { return { frequency: {}, connect() {}, disconnect() {} }; }
    createOscillator() {
      const note = [];
      notes.push(note);
      return { connect() {}, disconnect() {}, start(at) { note.push(at); }, stop() {},
        frequency: { setValueAtTime(hz) { note.push(hz); }, exponentialRampToValueAtTime(hz) { note.push(hz); } } };
    }
    close() { return Promise.resolve(); }
  }
  const sound = createWorldSound({ Audio });
  sound.unlock();
  try {
    const play = (identity, action, level) => {
      notes.length = 0;
      assert.equal(sound.voice(voiceProfile(identity), .7, { identity, identityKey: identity, action, level }), true);
      return JSON.stringify(notes);
    };
    assert.equal(new Set(['deepseek', 'claude', 'codex', 'antigravity', 'custom-1'].map(identity =>
      play(identity, 'pat', 3))).size, 5);
    assert.equal(new Set(['pat', 'tietie', 'inviteMusic', 'inviteGames', 'levelUp', 'workDone', 'contest'].map(action =>
      play('deepseek', action, 5))).size, 7);
    assert.equal(new Set([1, 3, 5].map(level => play('deepseek', 'pat', level))).size, 3);
    assert.notEqual(play('deepseek', 'tietie', 4), play('deepseek', 'tietie', 5));
  } finally { sound.dispose(); }
});

test('revoked async cues do not start or fall back; matching URLs can finish for the newest user action', async () => {
  const pending = Promise.withResolvers(), late = Promise.withResolvers();
  const cues = [], callbacks = [];
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  let now = 0, typing = false;
  const lease = createAudioLease({ doc, win: new EventTarget(), id: 'voice', now: () => now,
    storage: { getItem: () => null, setItem() {} }, openChannel: () => null,
    state: () => ({ overlay: typing }), locks: { request: async (name, options, run) => run() },
    sound: { unlock() {}, stopAll() {}, dispose() {}, voiceBuffer: url => url === 'same' ? pending.promise : late.promise,
      clip: () => !!cues.push('clip'), voice: () => !!cues.push('synth') } });
  const queue = (url, id, category = 'interaction') =>
    lease.voice({}, category, { url, onStart: () => callbacks.push(id) });
  try {
    lease.unlock();
    now = 41_000;
    queue('same', 1, 'ambient');
    queue('same', 2);
    queue('same', 3);
    pending.resolve({});
    await new Promise(setImmediate);
    assert.deepEqual(callbacks, [3]);
    assert.deepEqual(cues, ['clip']);
    now += 1201;
    queue('late', 4);
    typing = true;
    lease.sync();
    typing = false;
    lease.sync();
    late.reject(new Error('delayed failure'));
    await new Promise(setImmediate);
    assert.deepEqual(callbacks, [3]);
    assert.deepEqual(cues, ['clip']);
  } finally { lease.dispose(); }
});

test('a failed AudioContext unlock leaves the same recording immediately retryable', async () => {
  let created = 0, fetched = 0, decoded = 0, started = 0;
  const recording = { length: 16_000, numberOfChannels: 1, duration: 1 };
  const node = () => ({ connect() {}, disconnect() {} });
  const engine = createWorldSound({
    Audio: class {
      state = 'running';
      currentTime = 0;
      constructor() { if (++created === 1) throw new Error('Device unavailable'); }
      createGain() { return { ...node(), gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
      createBiquadFilter() { return { ...node(), frequency: {} }; }
      createBufferSource() { return { ...node(), start() { started++; }, stop() {} }; }
      decodeAudioData() { decoded++; return Promise.resolve(recording); }
      close() { return Promise.resolve(); }
    },
    fetchVoice: async () => { fetched++; return new Response(new Uint8Array(44)); },
    now: () => 0,
  });
  try {
    engine.unlock();
    assert.equal(await engine.voiceBuffer('legal.wav', () => true), null);
    assert.deepEqual([created, fetched, decoded, started], [1, 0, 0, 0]);
    engine.unlock();
    const buffer = await engine.voiceBuffer('legal.wav', () => true);
    assert.equal(buffer, recording);
    assert.equal(engine.clip(buffer, .5), true);
    assert.deepEqual([created, fetched, decoded, started], [2, 1, 1, 1]);
  } finally { engine.dispose(); }
});

test('decoded recordings have a byte-limited LRU and leave no retained cache after disposal', async () => {
  let downloaded = 0, decoded = 0;
  class Audio {
    state = 'running';
    destination = {};
    createGain() { return { connect() {}, disconnect() {} }; }
    decodeAudioData() {
      decoded++;
      return Promise.resolve({ numberOfChannels: 2, length: 256 * 1024, duration: 1 });
    }
    close() { return Promise.resolve(); }
  }
  const engine = createWorldSound({ Audio, fetchVoice: async url => {
    downloaded++;
    return url === 'too-large' ? new Response(new Uint8Array(4 * 1024 * 1024 + 1)) : new Response(new Uint8Array(32));
  } });
  engine.unlock();
  const cue = url => engine.voiceBuffer(url, () => true);
  try {
    for (let i = 0; i < 8; i++) await cue('voice' + i);
    await cue('voice0');
    assert.equal(decoded, 8);
    await cue('voice8');
    await cue('voice0');
    assert.equal(decoded, 9);
    await cue('voice1');
    assert.equal(decoded, 10);
    await assert.rejects(cue('too-large'), /too large/);
    assert.equal(decoded, 10);
    assert.equal(downloaded, 11);
  } finally { engine.dispose(); }
  assert.equal(await cue('voice1'), null);
});

test('background audio keeps the daily 40-second and lively 14-second cadence across consecutive starts', () => {
  for (const [mode, interval] of [['daily', 40_000], ['lively', 14_000]]) {
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => false });
    let time = 0;
    const volumes = [];
    const lease = createAudioLease({ doc, win: new EventTarget(), id: 'pinned', now: () => time,
      storage: { getItem: () => null, setItem() {} }, openChannel: () => null,
      locks: { request: async (_name, _options, run) => run() },
      sound: { unlock() {}, stopAll() {}, dispose() {}, voice: (_profile, gain) => !!volumes.push(gain) } });
    try {
      lease.setAmbiance(mode);
      lease.setPin(true);
      lease.unlock();
      for (const base of [0, interval]) {
        for (const offset of (mode === 'daily' ? [14_000, 28_000, 39_000, 39_999] : [6_000, 13_999])) {
          time = base + offset;
          assert.equal(lease.voice({}, 'ambient'), false);
        }
        time = base + interval;
        assert.equal(lease.voice({}, 'ambient'), true);
      }
      assert.deepEqual(volumes, [.7 * .85 * .72, .7 * .85 * .72]);
    } finally { lease.dispose(); }
  }
});

test('an accepted tietie has its own audible cue immediately after a pat', async () => {
  const f = createRoom('daily');
  try {
    await Promise.resolve();
    assert.ok(f.lease.voice({}, 'interaction', {action:'pat'}));
    assert.ok(f.lease.voice({}, 'interaction', {action:'tietie'}));
  } finally { f.lease.dispose(); }
});

test('frozen quiet switch clears just autonomous reactions and active pushes still rotate their lines', () => {
  const f = createRoom('lively', { count: 2 });
  try {
    const [a, b] = f.scene.companions;
    f.scene.bondBubble(a, 'greet');
    f.scene.bondBubble(b, 'pet');
    assert.equal(a.reaction.autonomous, true);
    const manual = b.reaction;
    f.scene.setAmbiance('quiet');
    assert.equal(a.reaction, null);
    assert.equal(b.reaction, manual);
    assert.equal(bondVoicePath({ voices: { nudge: 'assets/nudge.wav' } }, 'nudge_blocked'), 'assets/nudge.wav');
    for (const outcome of ['moving', 'seated', 'workSeated', 'lift', 'blocked', 'return']) {
      assert.equal(resolvePushBubble(null, 5, outcome, 0, 'codex'), '');
      f.scene.pushFeedback(a, outcome);
      assert.equal(a.reaction, null);
      assert.equal(a.pushExpression.outcome, outcome);
    }
    f.scene.pushFeedback(a, 'playful');
    const first = a.reaction;
    f.scene.time += 2;
    f.scene.pushFeedback(a, 'workLift');
    assert.equal(a.reaction, first);
    f.scene.time += 10;
    f.scene.pushFeedback(a, 'playful');
    assert.notEqual(a.reaction.text, first.text);
    f.scene.time += 12;
    f.scene.pushFeedback(a, 'workLift');
    assert.ok(a.reaction.text);
    assert.equal(b.reaction, manual);
  } finally { f.lease.dispose(); }
});

test('rapid light effects retain three overlapping tails with a minimal AudioContext', () => {
  const events = [];
  let id = 0;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class Audio {
    state = 'running';
    currentTime = 0;
    destination = {};
    createGain() { return { gain: param, connect() {}, disconnect() {} }; }
    createBiquadFilter() { return { frequency: {}, connect() {}, disconnect() {} }; }
    createOscillator() {
      const key = ++id;
      return { frequency: param, connect() {}, disconnect() { events.push(['disconnect', key]); },
        start() { events.push(['start', key]); }, stop(at) { if (at === undefined) events.push(['stop', key]); } };
    }
    close() { return Promise.resolve(); }
  }
  const sound = createWorldSound({ Audio });
  sound.unlock();
  try {
    assert.equal(sound.effect('pat', { volume: .35 }), true);
    const first = events.splice(0).map(([, key]) => key);
    assert.ok(first.length > 1);
    assert.equal(sound.effect('pat', { volume: .35 }), true);
    assert.equal(sound.effect('pat', { volume: .35 }), true);
    assert.equal(events.length, first.length * 2);
    assert.ok(events.every(([event]) => event === 'start'));
  } finally { sound.dispose(); }
});

test('bad recordings are cached only while valid; abandoned fetch slots release and long WAVs skip decoding', async () => {
  let clock = 0, decodes = 0;
  const calls = [], requests = new Map();
  class Audio {
    state = 'running';
    destination = {};
    createGain() { return { connect() {}, disconnect() {} }; }
    decodeAudioData() { decodes++; return Promise.reject(new Error('invalid bytes')); }
    close() { return Promise.resolve(); }
  }
  const wav = new Uint8Array(44 + 1600), view = new DataView(wav.buffer);
  wav.set(new TextEncoder().encode('RIFF'), 0);
  view.setUint32(4, wav.length - 8, true);
  wav.set(new TextEncoder().encode('WAVEfmt '), 8);
  view.setUint32(16, 16, true);
  view.setUint32(28, 100, true);
  wav.set(new TextEncoder().encode('data'), 36);
  view.setUint32(40, wav.length - 44, true);
  const engine = createWorldSound({ Audio, now: () => clock,
    fetchVoice: async (url, { signal }) => {
      calls.push(url);
      const gate = Promise.withResolvers();
      requests.set(url, { gate, signal });
      if (url === 'long') return new Response(wav);
      if (url === 'large') return new Response(null, { headers: { 'content-length': '4194305' } });
      return gate.promise;
    },
  });
  engine.unlock();
  try {
    let current = true;
    const old = engine.voiceBuffer('old', () => current);
    const other = engine.voiceBuffer('other', () => current);
    current = false;
    engine.pruneVoiceLoads();
    assert.equal(requests.get('old').signal.aborted, true);
    assert.equal(requests.get('other').signal.aborted, true);
    const usable = engine.voiceBuffer('usable', () => true);
    requests.get('usable').gate.resolve(new Response(null, { status: 404 }));
    await assert.rejects(usable, /Voice response/);
    assert.equal(await engine.voiceBuffer('usable', () => true), null);
    assert.equal(calls.filter(url => url === 'usable').length, 1);
    for (const url of ['old', 'other']) requests.get(url).gate.resolve(new Response(null, { status: 404 }));
    assert.deepEqual(await Promise.all([old, other]), [null, null]);
    const retry = engine.voiceBuffer('old', () => true);
    requests.get('old').gate.resolve(new Response(null, { status: 404 }));
    await assert.rejects(retry);
    assert.equal(calls.filter(url => url === 'old').length, 2);
    await assert.rejects(engine.voiceBuffer('long', () => true), /too long/);
    await assert.rejects(engine.voiceBuffer('large', () => true), /unavailable/);
    assert.equal(decodes, 0);
    const invalid = engine.voiceBuffer('bad', () => true);
    requests.get('bad').gate.resolve(new Response(new Uint8Array(32)));
    await assert.rejects(invalid, /cannot be decoded/);
    assert.equal(await engine.voiceBuffer('bad', () => true), null);
    assert.equal(decodes, 1);
    clock = 20_001;
    const fresh = engine.voiceBuffer('usable', () => true);
    requests.get('usable').gate.resolve(new Response(null, { status: 404 }));
    await assert.rejects(fresh);
    assert.equal(calls.filter(url => url === 'usable').length, 2);
  } finally { engine.dispose(); }
});

test('entry greeting picks the closest eligible companion at the highest bond and survives remount cooldown', t => {
  let wallClock = 200_000;
  t.mock.method(Date, 'now', () => wallClock);
  const saved = new Map();
  const sessionStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  function lineup(f) {
    const { scene, state } = f;
    const [nearby, high, busy, equallyClose] = scene.companions;
    scene.boxes = [];
    resetMovement(scene.player, { x: 650, y: 640 });
    for (const [index, actor] of scene.companions.entries()) {
      resetMovement(actor, { x: 716 + index * 41, y: 640 });
      state.bonds[actor.resident.companionId] = { level: index ? 5 : 1 };
    }
    resetMovement(busy, { x: 695, y: 640 });
    state.busyCompanionIds.add(busy.resident.companionId);
    scene.time = 1;
    return { nearby, high, busy, equallyClose };
  }
  for (const mode of ['daily', 'lively', 'quiet']) {
    const f = createRoom(mode, { count: 4, sessionStorage });
    try {
      const { nearby, high } = lineup(f);
      f.scene.stepEntryGreeting(f.scene.companions);
      f.scene.stepEntryGreeting(f.scene.companions);
      const greeted = f.events.filter(event => event.type === 'companion:greet');
      assert.deepEqual(greeted.map(event => event.actorId), mode === 'daily' ? [high.id] : []);
      assert.deepEqual(f.events.filter(event => event.type === 'companion:discovery').map(event => event.discovery),
        mode === 'daily' ? ['greet'] : []);
      f.scene.time = 210;
      wallClock += 15_000;
      resetMovement(f.scene.player, { x: nearby.x - 40, y: nearby.y });
      f.scene.stepEntryGreeting(f.scene.companions);
      assert.equal(f.events.filter(event => event.type === 'companion:greet').length, greeted.length);
    } finally { f.lease.dispose(); }
  }
  wallClock += 100_000;
  const f = createRoom('lively', { count: 4, sessionStorage });
  try {
    const { high, busy } = lineup(f);
    busy.status = { status: 'awaiting-approval' };
    f.scene.stepEntryGreeting(f.scene.companions);
    assert.deepEqual(f.events.filter(event => event.type === 'companion:greet').map(event => event.actorId), [high.id]);
    assert.equal(f.events.filter(event => event.type === 'companion:bubble' && event.source === 'greet').length, 1);
  } finally { f.lease.dispose(); }
});

test('both social modes use symbols and quiet only answers manual interactions', () => {
  for (const mode of ['daily', 'lively', 'quiet']) {
    const f = createRoom(mode, { count: 2 });
    try {
      const [a, b] = f.scene.companions;
      f.scene.boxes = [];
      resetMovement(a, { x: 520, y: 620 });
      resetMovement(b, { x: 620, y: 620 });
      assert.equal(f.scene.startSocial(a, b), mode !== 'quiet');
      const texts = f.events.filter(event => event.source === 'social').map(event => event.text);
      assert.deepEqual(texts, mode === 'quiet' ? [] : ['…', '♡']);
      assert.equal(f.started.length, 0);
      if (mode === 'quiet') {
        f.scene.context.feedbackEpoch = () => 1;
        for (const action of ['workDone', 'levelUp']) f.scene.showCompletionFeedback(a, action);
        assert.equal(a.reaction, undefined);
        assert.equal(f.scene.triggerIntimacyAction(a, 'hug'), false);
        f.scene.pat(a);
        assert.ok(a.reaction?.text);
      }
    } finally { f.lease.dispose(); }
  }
});

test('empty D gives only the closest bystander a line and existing unrelated bubbles survive', () => {
  const f = createRoom('daily', { count: 3 });
  try {
    const [a, b, farther] = f.scene.companions;
    const { scene } = f;
    scene.boxes = [];
    resetMovement(scene.player, { x: 650, y: 640 });
    resetMovement(a, { x: 720, y: 650 });
    resetMovement(b, { x: 680, y: 640 });
    resetMovement(farther, { x: 590, y: 570 });
    const existing = { text: 'Already speaking', until: 10, autonomous: true, environment: true };
    farther.reaction = existing;
    scene.time = 1;
    scene.tease(null);
    assert.deepEqual(f.events.filter(event => event.source === 'tease').map(event => event.actorId), [b.id]);
    assert.ok(['你在演哪出？', '干嘛呢你。', '对着空气较什么劲呀。'].includes(b.reaction.text));
    assert.equal(a.reaction, undefined);
    assert.equal(farther.reaction, existing);
    scene.time = 2.4;
    scene.tease(null);
    assert.equal(a.intimacy.name, 'tease_playful');
    assert.equal(a.intimacy.bubble, undefined);
    assert.equal(farther.reaction, existing);
    const lines = f.events.filter(event => event.source === 'tease');
    assert.deepEqual(lines.map(event => event.actorId), [b.id, b.id]);
    assert.notEqual(lines[0].text, lines[1].text);
    scene.pat(b);
    assert.equal(farther.reaction, existing);
  } finally { f.lease.dispose(); }
});

test('room dialogue removes the old status narration and mascot catchphrases', () => {
  for (const file of ['engine/bond-pack.js', 'engine/bond-dialogue.js', 'engine/intimacy-actions.js',
    'engine/light-chat-show.js', 'scenes/living-room.js']) {
    const source = readFileSync(new URL('../public/world/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /呵呵|从这侧过吧|我挪半步|还想再走一圈吗|小鱼也不能从墙缝|尾巴说另一边|请归档成意外|请尽快离开工作椅|请保持|是地毯先动的|绕过尾巴|尾巴先举手|你在跟空气比划吗|哇！我的歌！/, file);
  }
});
