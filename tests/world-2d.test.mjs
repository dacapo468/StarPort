import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHub } from '../src/server.mjs';
import { companionPortrait, confirmedCompanionIdentity, getPlayerSkins, registerPlayerSkin, resolvePlayerSkin, unregisterPlayerSkin,
  resolveCompanionSpriteSet, FIRST_TIER_COMPANIONS, DEFAULT_KEYBINDS, normalizeKeybinds, bindKeyAction,
  parseSavedKeybinds, serializeKeybinds } from '../public/world/catalog.js';
import { createAssetQueue } from '../public/world/engine/asset-queue.js';
import { createLoop, FIXED_DT } from '../public/world/engine/loop.js';
import { clampToFloor, moveCircleWithSlide, findPath, clearSegment, findNearestWalkable, isWalkable } from '../public/world/engine/collision.js';
import { seatedReachTransform, SEAT_PAT_DURATION } from '../public/world/engine/seated-reach.js';
import { Camera } from '../public/world/engine/camera.js';
import { drawGroundHalo, groundHaloGeometry } from '../public/world/engine/entities.js';
import { createEntity, setEntityState, sortByDepth, spriteTransform, spriteContains } from '../public/world/engine/entities.js';
import { WorldRenderer, SCENE_SLOTS } from '../public/world/engine/scene-manager.js';

import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { DEFAULT_FURNITURE, FLOOR, FURNITURE_2D, PLAYER_RADIUS, PLAYER_SPAWN, clearSeatHop, furnitureBox,
  bondAssetUrl, furnitureSlots, hasReachableHost, legacyRoomFurniture, placementIssue, roomFurniture, texFurniture, validPlacement } from '../public/world/engine/room-geometry.js';
import { claimDraftWindow, createLayoutDrafts, patchFurniturePosition } from '../public/world/shell/layout-drafts.js';
import { liveWorkStatus, sceneWorkflowSteps } from '../public/world/shell/world-activity.js';
import { maskDimensions, maskEdgeFor } from '../public/world/engine/alpha-mask.js';
import { dashLaneOccupied, moveActor, rememberPosition, resetMovement, separateActors, setFacing, startDash, stepDash, startJump, stepMotion,
  turnEffect, ROOM_DASH, RUN_SPEED, TURN_DURATION, WALK_SPEED } from '../public/world/engine/movement.js';
import { rigTransform, stepRig } from '../public/world/engine/rig.js';
import { createArenaCombat } from '../public/world/arena/combat.js';
import { renderArena } from '../public/world/arena/view.js';
import { readRigPng, shoeOutline } from './fixtures/world-rig-png.mjs';

test('MiniMax and GLM keep their seated facing outside an active cushion pat', () => {
  for (const id of ['minimax_sit', 'glm_sit']) {
    for (const scaleX of [-1, 1]) {
      const transform = Object.freeze({ scaleX });
      for (const gesture of [undefined, {name:'reach', age:.28}, {name:'seat-pat', age:0},
        {name:'seat-pat', age:SEAT_PAT_DURATION}]) {
        assert.strictEqual(seatedReachTransform({ id, image:{naturalWidth:240} }, transform, gesture), transform);
      }
    }
  }
});

test('the 2D toolbar opens music for the current room speaker', async t => {
  const elements = new Map();
  const element = () => ({
    dataset: {}, contains() { return false; },
    addEventListener() {}, replaceChildren() {}, append() {}, focus() {}, setAttribute() {},
    querySelector() { return { setAttribute() {} }; },
    click() { return this.onclick?.(); },
  });
  const opened = [];
  elements.set('#world-first-entry-hint', { ...element(), hidden: true });
  const globals = {
    document: {
      body: { classList: { toggle() {} } },
      addEventListener() {}, removeEventListener() {},
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, element());
        return elements.get(selector);
      },
      querySelectorAll: () => [],
      createElement: element,
    },
    location: new URL('http://localhost/world/'),
    window: new EventTarget(),
    localStorage: { setItem() {} },
    BroadcastChannel: class extends EventTarget {},
    StarportMusic: { async open({ speakerId, speakerLabel }) { opened.push([speakerId, speakerLabel]); } },
  };
  let overlays;
  const previousGlobals = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => {
    overlays?.dispose();
    for (const [key, previous] of previousGlobals) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    }
  });
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  globals.window.document = globals.document;
  const { mountOverlays } = await import('../public/world/shell/overlays.js');
  const app = { layout: {}, keybinds: DEFAULT_KEYBINDS };
  overlays = mountOverlays({ store: { app, currentRoomName: () => 'Test room' }, sendHost() {}, changed() {}, syncLoop() {}, audioLease: { settings: { ambiance: 'daily' } } });
  const defaultSpeaker = DEFAULT_FURNITURE.find(item => item.kind === 'music-speaker');
  await elements.get('#music-btn').click();
  assert.deepEqual(opened.pop(), ['music_speaker', '']);

  const speaker = { id: 'room_speaker', label: '房间音响', kind: 'music-speaker' };
  app.layout.room2d = { version: 2, items: [speaker] };
  await elements.get('#music-btn').click();
  assert.deepEqual(opened.pop(), [speaker.id, speaker.label]);

  await overlays.openMusic(defaultSpeaker);
  assert.deepEqual(opened.pop(), ['music_speaker', '']);
  app.layout.room2d.items = [];
  await elements.get('#music-btn').click();
  assert.deepEqual(opened.pop(), ['', '']);
});

test('2D player skins resolve by ID and the first four partners have portrait fallbacks', () => {
  assert.equal(resolvePlayerSkin('missing').idle, 'protagonist_idle');
  registerPlayerSkin({ id: 'test', label: 'Test', idle: 'a', sit: 'b' });
  assert.equal(resolvePlayerSkin('test').sit, 'b');
  assert.equal(getPlayerSkins().length, 3);
  assert.equal(resolvePlayerSkin('navigator-female').idle, 'protagonist_female_idle');
  unregisterPlayerSkin('test');
  assert.equal(resolveCompanionSpriteSet({ provider: 'deepseek' }).happy, 'xiaofeiyu_happy');
  assert.equal(resolveCompanionSpriteSet({ provider: 'claude' }).sit, 'claude_sit');
  const resident = { provider: 'deepseek_harness', companionId: 'custom', model: 'v4' };
  assert.equal(resolveCompanionSpriteSet(resident).idle, 'xiaofeiyu_idle');
  assert.deepEqual(resident, { provider: 'deepseek_harness', companionId: 'custom', model: 'v4' });
  assert.equal(resolveCompanionSpriteSet({ provider: 'chatgpt' }).idle, 'gpt_idle');
  assert.equal(resolveCompanionSpriteSet({ companionId: 'gemini' }).happy, 'gemini_happy');
  assert.deepEqual(Object.keys(FIRST_TIER_COMPANIONS), ['deepseek', 'claude', 'codex', 'antigravity']);
  assert.equal(companionPortrait({ provider: 'codex' }), '/world/companion-avatars/chatgpt.png');
  assert.equal(companionPortrait({ provider: 'claude', companionId: 'a' }, { a: 'art x.png' }),
    '/api/world/portrait?name=art%20x.png');
});

const builtinSkins = [
  ['default_deepseek', 'xiaofeiyu'], ['default_claude', 'claude'], ['default_chatgpt', 'gpt'],
  ['default_gemini', 'gemini'], ['default_kimi', 'kimi'], ['default_glm', 'glm'],
  ['default_qwen', 'qwen'], ['default_grok', 'grok'], ['default_codebuddy', 'hunyuan'],
  ['default_minimax', 'minimax'],
];
const worldManifest = JSON.parse(readFileSync(new URL('../public/world/assets/manifest.json', import.meta.url)));
const allRigs = new Map(Object.entries(worldManifest.rigs));
const pilotRigs = new Map(['protagonist_idle', 'xiaofeiyu_idle'].map(id => [id, allRigs.get(id)]));

test('2D boot starts cold-start music after syncing the room and skips suspended pages', async () => {
  const source = readFileSync(new URL('../public/world/main.js', import.meta.url), 'utf8');
  const ensureMusic = source.match(/^function ensureMusicOnEntry\(\) \{[\s\S]*?^\}/m)[0];
  const boot = source.match(/^async function boot\(signal, attempt\) \{[\s\S]*?^\}/m)[0];
  for (const { speaker, suspended } of [
    { speaker: { id: 'room_speaker', kind: 'music-speaker' }, suspended: false },
    { speaker: null, suspended: false },
    { speaker: { id: 'hidden_speaker', kind: 'music-speaker' }, suspended: true },
  ]) {
    const order = [];
    const app = { layout: {} };
    await runInNewContext(ensureMusic + '\n' + boot + '\nboot(signal, 1)', {
      signal: new AbortController().signal,
      firstLiveSnapshot: async () => {}, loadManifest: async () => {}, syncRoomAssets: async () => {},
      supportsWebp: async () => true, starterWebp: false,
      store: { refreshStates: async () => {}, residents: () => [] },
      floorId: 'floor', assets: new Map([['floor', {}]]), assetEntries: new Map([['floor', {}]]),
      assetQueue: { load: async () => {} }, ctx: {},
      disposed: false, ready: false, suspended, hostHidden: false, hostId: null, app, roomFurniture, canvas: { dataset: {} },
      resize() {}, syncSceneChrome() {}, focusViewport() {}, renderer: { switchScene() {}, render() { order.push('paint'); } }, syncLoop() {},
      $: () => ({ focus() {} }), connectLive() {}, scheduleRoomDetails() {},
      syncBondPresence() {}, startupRefreshPending: false, scheduleAssetRecovery() {}, entryContext: null,
      sync() {
        order.push('sync');
        app.layout.room2d = { version: 2, items: speaker ? [speaker] : [] };
      },
      StarportMusic: { ensureWorldAutoPlay: ({ speakerId }) => order.push(speakerId) },
    });
    assert.deepEqual(order, suspended ? ['sync', 'paint'] : ['sync', 'paint', speaker?.id || '']);
  }
});

test('built-in identity takes precedence over the room model and preserves custom portrait routes', () => {
  for (const [companionId, sprite] of builtinSkins) {
    const resident = Object.freeze({ companionId, provider: 'deepseek', model: 'a-room-override' });
    assert.deepEqual(resolveCompanionSpriteSet(resident),
      { idle: sprite + '_idle', happy: sprite + '_happy', sit: sprite + '_sit', tietieC1: sprite + '_tietie_c1', tietieC2: sprite + '_tietie_c2' });
  }
  assert.equal(resolveCompanionSpriteSet({ appearance2d: 'Grok', companionId: 'default_kimi' }).idle, 'grok_idle');
  assert.equal(resolveCompanionSpriteSet({ name: 'MiniMax', provider: 'deepseek' }).idle, 'minimax_idle');
  assert.equal(resolveCompanionSpriteSet({ vrm: 'minimax_v2.vrm', name: 'Other', provider: 'deepseek' }).idle, 'minimax_idle');
  assert.equal(resolveCompanionSpriteSet({ name: '千问', provider: 'codex' }).idle, 'qwen_idle');
  assert.equal(resolveCompanionSpriteSet({ name: 'Ollama', portrait: 'custom.png', provider: 'ollama' }), null);
  assert.equal(resolveCompanionSpriteSet({ name: 'Claude', vrm: 'cosplay.vrm', avatarImage: 'claude.png' }).idle, 'claude_idle');
  assert.equal(resolveCompanionSpriteSet({ name: 'Custom Claude', vrm: 'cosplay.vrm', provider: 'claude' }), null);
  for (const hint of [{ id: 'default_ollama' }, { builtinKey: 'default_ollama' }, { avatarImage: 'ollama.png' },
    { name: 'Ollama' }, { provider: 'ollama' }]) {
    assert.ok(confirmedCompanionIdentity(hint) == null);
    assert.equal(resolveCompanionSpriteSet(hint), null);
    assert.equal(companionPortrait(hint), '');
  }
  assert.equal(companionPortrait({ avatarImage: 'ollama.png' }, {}, {
    companionAvatars: [{ filename: 'ollama.png', url: '/custom-avatar' }],
  }), '/custom-avatar');
  assert.equal(companionPortrait({ avatarImage: 'custom.png' }), '/api/world/companion-avatar?name=custom.png');
  assert.equal(companionPortrait({ portrait: 'custom.png', avatarImage: 'avatar.png' }), '/api/world/portrait?name=custom.png');
  for (const name of ['MiniMax', '混元', 'GLM']) {
    assert.match(companionPortrait({ name }), /^\/world\/companion-avatars\/(minimax|hunyuan|glm)\.png$/);
  }
});

test('confirmed names and 2D images outrank old VRMs', () => {
  const oldVrm = 'deepseek_v7.vrm';
  const miniMax = { companionId: 'custom-minimax', name: 'MiniMax', provider: 'deepseek', vrm: oldVrm };
  for (const row of [miniMax, { ...miniMax, name: 'Renamed', avatarImage: 'minimax.png' },
    { ...miniMax, name: 'Renamed', portrait: 'minimax.png', avatarImage: 'deepseek.png' }]) {
    assert.equal(confirmedCompanionIdentity(row), 'minimax');
    assert.equal(resolveCompanionSpriteSet(row).idle, 'minimax_idle');
  }
  const custom = { id: 'comp:uuid-xxx', companionId: 'uuid-xxx', name: '自定义助手', provider: 'deepseek' };
  const generic = { companionId: 'custom', model: 'v4', provider: 'deepseek_harness' };
  assert.equal(resolveCompanionSpriteSet(custom), null);
  assert.equal(companionPortrait(custom), '');
  assert.equal(resolveCompanionSpriteSet(generic).idle, 'xiaofeiyu_idle');

});

test('asset queue promotes an incoming room and drops queued work and in-flight results on disposal', async () => {
  const started = [];
  const commits = [];
  const failures = [];
  const inFlight = new Map();
  const queue = createAssetQueue({ concurrency: 2,
    decode({ id }) {
      started.push(id);
      const job = Promise.withResolvers();
      inFlight.set(id, job);
      return job.promise;
    },
    commit: ({ id }, image) => commits.push([id, image]),
    failed: ({ id }) => failures.push(id),
  });
  const entries = ['first', 'second', 'background', 'next-idle', 'next-desk', 'unused'];
  const done = queue.load(entries.map(id => ({ id })));
  assert.deepEqual(started, ['first', 'second']);
  queue.prioritize(new Set(['next-desk', 'next-idle']));
  inFlight.get('first').resolve('first image');
  await Promise.resolve();
  inFlight.get('second').resolve('second image');
  await Promise.resolve();
  assert.deepEqual(started, ['first', 'second', 'next-idle', 'next-desk']);
  queue.dispose();
  await queue.load([{ id: 'late' }]);
  inFlight.get('next-idle').resolve('stale image');
  inFlight.get('next-desk').reject(new Error('stale failure'));
  await done;
  assert.deepEqual(started, ['first', 'second', 'next-idle', 'next-desk']);
  assert.deepEqual(commits, [['first', 'first image'], ['second', 'second image']]);
  assert.deepEqual(failures, []);
});

test('fixed simulation clamps stalls and resumes from zero elapsed time', () => {
  let callback;
  let updates = 0;
  let renders = 0;
  const loop = createLoop({
    fixedUpdate(dt) { assert.equal(dt, FIXED_DT); updates++; },
    render(alpha) { assert.ok(alpha >= 0 && alpha < 1); renders++; },
    request(next) { callback = next; return 1; },
    cancel() { callback = null; },
  });
  loop.setFrozen(false);
  callback(1);
  callback(401);
  assert.equal(updates, 6);
  assert.equal(renders, 2);
  loop.setFrozen(true);
  assert.equal(callback, null);
  loop.setFrozen(false);
  callback(5000);
  assert.equal(updates, 6);
});

test('floor bounds, circle sliding and route search work around solid furniture', () => {
  const floor = { top: 0, bottom: 300, leftTop: 20, leftBottom: 0, rightTop: 280, rightBottom: 300 };
  const boxes = [{ left: 110, right: 190, top: 60, bottom: 205 }];
  const clamped = clampToFloor({ x: -40, y: 400 }, 10, floor);
  assert.ok(Math.abs(clamped.x - (10 + 2 / 3)) < 1e-10);
  assert.equal(clamped.y, 290);
  const slid = moveCircleWithSlide({ x: 96, y: 110 }, { x: 30, y: 30 }, 10, floor, boxes);
  assert.ok(slid.x <= 100);
  assert.ok(slid.y >= 139.99);
  const from = { x: 62, y: 140 };
  const to = { x: 250, y: 150 };
  const path = findPath(from, to, 10, floor, boxes);
  assert.ok(path.length >= 2);
  assert.deepEqual(path.at(-1), to);
  for (let i = 0; i < path.length; i++) assert.ok(clearSegment(path[i - 1] || from, path[i], 10, floor, boxes));
});

test('camera converts split coordinates and damps shake while scenes support transitions', () => {
  const camera = new Camera(1376, 768);
  camera.resize(480, 800, 3);
  assert.equal(camera.dpr, 2);
  assert.deepEqual(camera.toWorld({ x: 240, y: 400 }), { x: 688, y: 384 });
  camera.addShake(12, 0.4);
  camera.update(0.2, { x: 800, y: 650 });
  assert.equal(camera.shakeTime, .2);
  assert.ok(camera.x > 688);
  camera.update(0.3, { x: 800, y: 650 });
  assert.equal(camera.shakeTime, 0);
  camera.resize(1920, 1080);
  assert.deepEqual({ x: camera.x, y: camera.y }, { x: 688, y: 384 });
  const a = createEntity({ x: 30, y: 127 });
  const b = createEntity({ x: 20, y: 107 });
  setEntityState(a, 'happy', 1.4);
  assert.equal(a.actionTimer, 1.4);
  assert.throws(() => setEntityState(a, 'unknown'), RangeError);
  assert.deepEqual(sortByDepth([a, b]), [b, a]);
  const calls = [];
  const renderer = new WorldRenderer({ test: true });
  const make = id => ({
    id, enter(context, params) { calls.push([id, context.test, params]); },
    exit() { calls.push('exit ' + id); },
  });
  renderer.register(make('living-room'));
  renderer.register(make('arena'));
  assert.ok(SCENE_SLOTS.dungeon);
  renderer.switchScene('living-room', 1);
  renderer.switchScene('arena', 2);
  assert.deepEqual(calls, [['living-room', true, 1], 'exit living-room', ['arena', true, 2]]);
});


test('pathfinding stays in its source component and escapes an embedded spawn', () => {
  const floor = { top: 0, bottom: 260, leftTop: 0, leftBottom: 0, rightTop: 300, rightBottom: 300 };
  const barrier = [{ left: 131, right: 149, top: 0, bottom: 260 }];
  const from = { x: 30, y: 76 };
  const route = findPath(from, { x: 285, y: 196 }, 10, floor, barrier);
  assert.ok(route.at(-1).x <= 121 && route.at(-1).x > 90);
  assert.ok(route.every((point, i) => clearSegment(route[i - 1] || from, point, 10, floor, barrier)));
  const boxes = [{ left: 30, right: 100, top: 50, bottom: 100 }];
  const recovered = findNearestWalkable(from, 10, floor, boxes);
  assert.ok(isWalkable(recovered, 10, floor, boxes));
  assert.deepEqual(findPath(from, { x: 12, y: 130 }, 10, floor, boxes)[0], recovered);
  const corner = moveCircleWithSlide({ x: 18, y: 45 }, { x: 18, y: 0 }, 10, floor, boxes);
  assert.equal(corner.normal.x, -1);
  assert.ok(corner.y < 45 && corner.y >= 40);
  assert.ok(isWalkable(corner, 10, floor, boxes));
  assert.equal(clearSegment({ x: 34, y: 25 }, { x: 34, y: 150 }, 10, floor,
    [{ left: 20, right: 48, top: 100, bottom: 100.01 }]), false);
});

test('inertial movement brakes, reverses, and advances the gait only with active displacement', () => {
  const dt = 1 / 60;
  const actor = createEntity({ x: 540, y: 650 });
  const input = { x: 1, y: 1 };
  moveActor(actor, input, WALK_SPEED, dt, FLOOR, []);
  assert.ok(actor.x > 540 && Math.abs(Math.hypot(actor.vx, actor.vy) - 2330 * dt) < 1e-8);
  for (let i = 0; i < 8; i++) moveActor(actor, input, WALK_SPEED, dt, FLOOR, []);
  assert.ok(Math.abs(Math.hypot(actor.vx, actor.vy) - WALK_SPEED) < 1e-8);
  const before = actor.vx;
  moveActor(actor, { x: -1, y: -1 }, WALK_SPEED, dt, FLOOR, []);
  assert.ok(Math.abs((before - actor.vx) * Math.SQRT2 - 3340 * dt) < 1e-8);
  for (let i = 0; i < 10; i++) moveActor(actor, { x: 0, y: 0 }, WALK_SPEED, dt, FLOOR, []);
  assert.equal(Math.hypot(actor.vx, actor.vy), 0);

  const wall = [{ left: 600, right: 660, top: 490, bottom: 710 }];
  Object.assign(actor, { x: 582, y: 620, vx: RUN_SPEED });
  const phase = actor.walkPhase;
  moveActor(actor, { x: 1, y: 0 }, RUN_SPEED, dt, FLOOR, wall);
  assert.equal(actor.vx, 0);
  assert.equal(actor.walkPhase, phase);
  const other = createEntity({ x: 570, y: 620, breathPhase: 1 });
  separateActors([actor, other], dt, FLOOR, wall);
  assert.ok(other.x < 570);
  assert.equal(actor.walkPhase, phase);
  assert.notEqual(other.breathPhase, actor.breathPhase);

  const landings = [];
  const foot = { x: actor.x, y: actor.y };
  startJump(actor);
  stepMotion(actor, dt);
  assert.ok(actor.z > 0);
  for (let i = 0; i < 40; i++) stepMotion(actor, dt, (_row, landing) => landings.push(landing));
  assert.deepEqual({ x: actor.x, y: actor.y }, foot);
  assert.equal(actor.z, 0);
  assert.deepEqual(landings, [true]);
});

function sceneFixture(items = DEFAULT_FURNITURE, assets = new Map(), motion = true, rigs = pilotRigs) {
  const scene = new LivingRoomScene();
  const keys = new Set();
  const state = { roomId: 'default', mode: 'roam', residents: [], keybinds: DEFAULT_KEYBINDS,
    room2d: { version: 2, items }, status: () => ({}) };
  scene.enter({ moodRandom: () => .5, keys, camera: new Camera(1376, 768), canvas: { style: {}, dataset: {} }, assets, motion, rigs,
    musicPlaying: () => false, interact() {} });
  scene.syncShellState(state);
  return { scene, keys, state };
}

test('real stride and landing callbacks emit player sound even with motion disabled', () => {
  const { scene, keys } = sceneFixture([], new Map(), false);
  const cues = [];
  scene.context.effectSound = (name, { actor, foot }) => cues.push([name, actor, foot]);
  scene.effects.spawnDust = () => assert.fail('particles are disabled');
  resetMovement(scene.player, { x: 420, y: 620 });
  keys.add('ArrowRight');
  scene.fixedUpdate(FIXED_DT);
  assert.equal(cues.length, 0);
  for (let i = 0; i < 62; i++) scene.fixedUpdate(FIXED_DT);
  const steps = cues.filter(([name]) => name === 'footstep');
  assert.ok(steps.length >= 2);
  assert.ok(steps.every(([, actor], index) => actor === scene.player && steps[index][2] !== steps[index - 1]?.[2]));
  scene.player.z = 1;
  scene.player.vz = -100;
  scene.fixedUpdate(FIXED_DT);
  assert.deepEqual(cues.at(-1).slice(0, 2), ['land', scene.player]);
  scene.dust({ ...scene.player }, false);
  scene.dust({ ...scene.player }, true);
  assert.deepEqual(cues.at(-1).slice(0, 2), ['land', scene.player]);
});

test('blocked keyboard movement keeps a grounded gait and uses actual velocity for dust and springs', () => {
  for (const [movementStyle, motion, rigs] of [
    ['arcade', true, allRigs], ['classic', true, allRigs], ['classic', true, new Map()], ['arcade', false, allRigs],
  ]) {
    const { scene, state, keys } = sceneFixture([], new Map(), motion, rigs);
    scene.syncShellState({ ...state, movementStyle });
    scene.boxes = [{ left: 600, right: 660, top: 490, bottom: 710 }];
    const player = scene.player;
    player.facing = -1;
    resetMovement(player, { x: 582, y: 620 });
    let dust = 0;
    scene.dust = () => dust++;
    keys.add('ArrowRight');
    for (let frame = 0; frame < 120; frame++) {
      const phase = player.walkPhase;
      const facing = player.visualFacing;
      scene.fixedUpdate(FIXED_DT);
      assert.deepEqual([player.x, player.y, player.vx, player.vy], [582, 620, 0, 0]);
      assert.deepEqual([player.state, player.facing], ['move', 1]);
      if (movementStyle === 'arcade') assert.equal(player.visualFacing, 1);
      else {
        assert.ok(player.visualFacing >= facing && player.visualFacing <= 1);
        if (!frame) assert.ok(player.visualFacing < 0);
      }
      assert.ok(player.walkPhase > phase);
    }
    assert.ok(player.visualFacing > .999);
    assert.ok(player.moveBlend > .99 && player.plantedGait > .99);
    assert.equal(dust, 0);
    if (player.rigMotion) assert.equal(Math.abs(player.rigMotion.vx), 0);
    const phase = player.walkPhase;
    keys.clear();
    scene.fixedUpdate(FIXED_DT);
    assert.deepEqual([player.x, player.y, player.walkPhase, player.state], [582, 620, phase, 'idle']);
    assert.ok(player.moveBlend > 0 && player.moveBlend < 1);

    scene.boxes = [];
    keys.add('ArrowRight');
    for (let frame = 0; frame < 10; frame++) scene.fixedUpdate(FIXED_DT);
    keys.clear();
    const x = player.x;
    const coastPhase = player.walkPhase;
    scene.fixedUpdate(FIXED_DT);
    if (movementStyle === 'arcade') assert.equal(player.x, x);
    else assert.ok(player.x > x);
    assert.equal(player.walkPhase, coastPhase);
  }
});

test('manual movement parks at protected contact in either narrow lane and resumes when the blocker leaves', () => {
  for (const [movementStyle, vertical] of [
    ['arcade', false], ['arcade', true], ['classic', false], ['classic', true],
  ]) {
    const { scene, state, keys } = sceneFixture([], new Map(), true, allRigs);
    scene.syncShellState({ ...state, bonds: {}, movementStyle, residents: [{ id: 'default_claude' }] });
    const [blocker] = scene.companions;
    const player = scene.player;
    scene.time = 1;
    blocker.nextAction = Infinity;
    blocker.intimacy = { name: 'hug_deadpan', since: 0, until: Infinity, withPlayer: true };
    const axis = vertical ? 'y' : 'x';
    const cross = vertical ? 'x' : 'y';
    const start = vertical ? { x: 630, y: 600 } : { x: 600, y: 630 };
    resetMovement(player, start);
    resetMovement(blocker, vertical ? { x: 626.4, y: 650 } : { x: 650, y: 625.9 });
    scene.boxes = vertical ? [
      { left: 560, right: 608, top: 520, bottom: 715 },
      { left: 649.2, right: 710, top: 520, bottom: 715 },
    ] : [
      { left: 530, right: 720, top: 550, bottom: 607 },
      { left: 530, right: 720, top: 649.2, bottom: 705 },
    ];
    player.facing = player.visualFacing = -1;
    player.walkYield = { request: { other: blocker, axis: { x: 1, y: 0 } } };
    keys.add(vertical ? 'ArrowDown' : 'ArrowRight');
    for (let frame = 0; frame < 60; frame++) {
      const before = player[axis];
      const facing = player.visualFacing;
      scene.fixedUpdate(1 / 30);
      assert.ok(player[axis] >= before);
      assert.equal(player[cross], start[cross]);
      assert.equal(player.facing, vertical ? -1 : 1);
      assert.ok(player.visualFacing >= facing);
      if (!frame && movementStyle === 'classic' && !vertical) assert.ok(player.visualFacing < 0);
      assert.equal(player.state, 'move');
      assert.equal(player.walkYield, null);
      assert.ok(interpolatedGap(player, blocker) >= -1e-8);
    }
    assert.ok(player[axis] > 610 && player[axis] < 616);
    const stop = player[axis];
    for (let frame = 0; frame < 60; frame++) scene.fixedUpdate(1 / 30);
    assert.equal(player[axis], stop);
    resetMovement(blocker, vertical ? { x: 630, y: 720 } : { x: 738, y: 630 });
    scene.fixedUpdate(1 / 30);
    assert.ok(player[axis] > stop);
    if (movementStyle === 'arcade') assert.equal(player[axis], stop + WALK_SPEED / 30);
  }
});

test('arcade moves and reverses on its first tick, stops without sliding, and accepts independent aim', () => {
  const dt = FIXED_DT;
  const actor = createEntity({ x: 606, y: 655 });
  const tick = (x, options) => moveActor(actor, { x, y: 0 }, WALK_SPEED, dt, FLOOR, [], options);
  assert.equal(tick(1, { arcade: true }).moved, 4.25);
  assert.equal(actor.x, 610.25);
  assert.equal(tick(-1, { arcade: true }).moved, 4.25);
  assert.deepEqual([actor.x, actor.facing, actor.visualFacing], [606, -1, -1]);
  const phase = actor.walkPhase;
  assert.equal(tick(0, { arcade: true }).moved, 0);
  assert.equal(actor.walkPhase, phase);
  assert.equal(tick(-1, { arcade: true, aimFacing: 1 }).moved, 4.25);
  assert.deepEqual([actor.x, actor.facing, actor.visualFacing], [601.75, 1, 1]);
  assert.ok(tick(-1).moved > 0);
  assert.ok(tick(0).moved > 0);
});

test('dash sweeps thin obstacles, glides on diagonal collision and enforces cooldown', () => {
  const actor = createEntity({ x: 606, y: 600, radius: 18 });
  const free = () => {
    for (let i = 0; i < 10; i++) {
      stepDash(actor, FIXED_DT, FLOOR, []);
      stepMotion(actor, FIXED_DT);
    }
  };
  assert.ok(startDash(actor, { x: 1, y: 0 }));
  assert.equal(actor.dashInvuln, 0);
  assert.equal(startDash(actor, { x: -1, y: 0 }), false);
  free();
  assert.ok(Math.abs(actor.x - 606 - ROOM_DASH.distance) < 1e-8);
  assert.equal(startDash(actor, { x: -1, y: 0 }), false);
  for (let i = 0; i < 27; i++) stepMotion(actor, FIXED_DT);
  assert.ok(startDash(actor, { x: -1, y: 0 }));
  resetMovement(actor, { x: 606, y: 600 });
  const wall = [{ left: 648, right: 650, top: 550, bottom: 720 }];
  assert.ok(startDash(actor, { x: 1, y: 1 }, { ...ROOM_DASH, invulnerability: .1 }, -1));
  assert.equal(actor.dashInvuln, .1);
  for (let i = 0; i < 10; i++) {
    const before = { x: actor.x, y: actor.y };
    stepDash(actor, FIXED_DT, FLOOR, wall, -1);
    assert.ok(clearSegment(before, actor, actor.radius, FLOOR, wall));
  }
  assert.ok(actor.x <= 630 && actor.x > 628);
  assert.ok(actor.y > 670);
  assert.equal(actor.facing, -1);
});

test('old WASD overrides keep D and S in both settings realms, and explicit conflicts swap durably', () => {
  const { actionForCode } = globalThis.StarportWorldKeybinds;
  const legacy = parseSavedKeybinds(JSON.stringify({ version: 4, overrides: {
    forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD',
  } }));
  assert.equal(actionForCode(DEFAULT_KEYBINDS, 'KeyS'), 'lightChat');
  assert.equal(actionForCode(legacy, 'KeyX'), 'lightChat');
  assert.equal(actionForCode(legacy, 'KeyD'), 'right');
  assert.equal(actionForCode(legacy, 'KeyS'), 'back');
  assert.equal(actionForCode(legacy, 'ArrowRight'), 'right');
  const next = bindKeyAction(legacy, 'secondary', 'KeyD');
  assert.equal(next.swappedWith, 'right');
  const saved = parseSavedKeybinds(serializeKeybinds(next.keybinds));
  assert.equal(actionForCode(saved, 'KeyD'), 'secondary');
  assert.equal(actionForCode(saved, 'KeyE'), 'furniture');
  assert.equal(actionForCode(saved, 'KeyR'), 'right');
});

test('default keyboard controls update without overwriting saved custom bindings', () => {
  assert.deepEqual(parseSavedKeybinds(null), {
    forward: 'ArrowUp', back: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    jump: 'KeyC', interact: 'KeyF', secondary: 'KeyD', furniture: 'KeyW', cycleTarget: 'KeyQ', bond: 'KeyG', lightChat: 'KeyS', dash: 'ShiftLeft', useItem:'KeyE', pocket:'KeyR',
  });
  const oldActions = saved => {
    const {useItem,pocket,...original} = parseSavedKeybinds(saved);
    assert.equal(new Set([...Object.values(original),useItem,pocket]).size,14);
    return original;
  };
  const legacy = {
    forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD',
    jump: 'Space', interact: 'KeyF', bond: 'KeyG',
  };
  for (const defaults of [legacy, { ...legacy, dash: 'KeyE' }]) {
    assert.deepEqual(oldActions(JSON.stringify(defaults)),
      { dash: 'ShiftLeft', lightChat: 'KeyX', furniture: defaults.dash === 'KeyE' ? 'KeyR' : 'KeyE',
        cycleTarget: 'KeyQ', secondary: defaults.dash === 'KeyE' ? 'KeyV' : 'KeyR', ...defaults });
  }
  const custom = { ...legacy, dash: 'KeyQ' };
  assert.deepEqual(oldActions(JSON.stringify(custom)), { ...custom, furniture: 'KeyE', cycleTarget: 'KeyR', secondary: 'KeyV', lightChat: 'KeyX' });
  const shiftForJump = { ...legacy, jump: 'ShiftLeft' };
  assert.deepEqual(oldActions(JSON.stringify(shiftForJump)),
    { ...shiftForJump, dash: 'ShiftRight', furniture: 'KeyE', cycleTarget: 'KeyQ', secondary: 'KeyR', lightChat: 'KeyX' });
  const oldArrows = { ...DEFAULT_KEYBINDS, jump: 'Space' };
  for (const map of [oldArrows, { ...oldArrows, version: 2 }]) {
    assert.deepEqual(parseSavedKeybinds(JSON.stringify(map)), oldArrows);
  }
  assert.equal(parseSavedKeybinds(JSON.stringify({ jump: 'Space', version: 2 })).jump, 'Space');
  assert.equal(parseSavedKeybinds(JSON.stringify({ ...oldArrows, interact: 'KeyC', version: 2 })).interact, 'KeyC');
  assert.equal(parseSavedKeybinds(JSON.stringify({ ...oldArrows, interact: 'KeyC', version: 2 })).jump, 'Space');
  assert.deepEqual(parseSavedKeybinds(serializeKeybinds(oldArrows)), oldArrows);
  assert.equal(normalizeKeybinds({ interact: 'KeyC' }).jump, 'Space');
  const restoredManually = { ...legacy, dash: 'KeyQ', secondary: 'KeyR', lightChat: 'KeyV' };
  for (const saved of [{ ...restoredManually, cycleTarget: 'KeyH' },
    { version: 4, overrides: { ...restoredManually, cycleTarget: 'KeyH' } }]) {
    assert.deepEqual(oldActions(JSON.stringify(saved)), { ...restoredManually, furniture: 'KeyE', cycleTarget: 'KeyH' });
  }
  assert.deepEqual(oldActions(serializeKeybinds(restoredManually)),
    { ...restoredManually, furniture: 'KeyE', cycleTarget: 'KeyT' });
  const swap = bindKeyAction(DEFAULT_KEYBINDS, 'furniture', 'KeyF');
  assert.equal(swap.swappedWith, 'interact');
  const migrated = parseSavedKeybinds(serializeKeybinds(swap.keybinds));
  assert.equal(migrated.furniture, 'KeyF');
  assert.equal(migrated.interact, 'KeyW');
});

test('the small planet preserves explicit saved jump and interaction overrides', () => {
  const source = readFileSync(new URL('../public/world-keybinds.js', import.meta.url), 'utf8');
  const bindings = pathname => {
    const realm = { location: { pathname } };
    runInNewContext(source, realm);
    return realm.StarportWorldKeybinds;
  };
  const two = bindings('/world/');
  assert.equal(two.parseSavedKeybinds(null).jump, 'KeyC');

  const saved = two.serializeKeybinds(two.bindKeyAction(two.DEFAULT_KEYBINDS, 'interact', 'KeyX').keybinds);
  assert.deepEqual(JSON.parse(saved), { version: 4, overrides: { interact: 'KeyX' } });
  assert.equal(two.parseSavedKeybinds(saved).interact, 'KeyX');

  const explicit = two.bindKeyAction(two.DEFAULT_KEYBINDS, 'jump', 'Space').keybinds;
  assert.equal(two.parseSavedKeybinds(two.serializeKeybinds(explicit)).jump, 'Space');
  const other = two.bindKeyAction(two.DEFAULT_KEYBINDS, 'jump', 'KeyV').keybinds;
  assert.equal(two.parseSavedKeybinds(two.serializeKeybinds(other)).jump, 'KeyV');

  {
    const scope = two;
    const reset = scope.serializeKeybinds(scope.normalizeKeybinds(scope.DEFAULT_KEYBINDS));
    assert.deepEqual(JSON.parse(reset), { version: 4, overrides: {} });
    assert.equal(two.parseSavedKeybinds(reset).jump, 'KeyC');
    const occupied = scope.normalizeKeybinds({ forward: 'KeyC', back: 'Space' });
    assert.equal(occupied.forward, 'KeyC');
    assert.equal(occupied.back, 'Space');
    assert.equal(occupied.jump, 'KeyV');
    assert.equal(occupied.interact, 'KeyF');
    assert.equal(new Set(Object.values(occupied)).size, Object.keys(DEFAULT_KEYBINDS).length);
  }
  assert.equal(two.normalizeKeybinds({ interact: 'Space' }).jump, 'KeyC');
  assert.equal(two.normalizeKeybinds({ interact: 'KeyC' }).jump, 'Space');
});

test('dash bindings migrate, and reduced motion, room switch, build and blur cancel only relevant state', () => {
  const { dash, ...old } = DEFAULT_KEYBINDS;
  assert.equal(normalizeKeybinds(old).dash, 'ShiftLeft');
  assert.equal(normalizeKeybinds({ ...old, interact: 'KeyE' }).interact, 'KeyE');
  assert.equal(new Set(Object.values(normalizeKeybinds({ ...old, interact: 'KeyE' }))).size, Object.keys(DEFAULT_KEYBINDS).length);
  assert.deepEqual(bindKeyAction(old, 'dash', 'KeyC').keybinds, { ...old, dash: 'KeyC', jump: dash });
  const { scene, state, keys } = sceneFixture([], new Map(), false);
  const residents = [{ id: 'default_deepseek', provider: 'deepseek' },
    { id: 'm', companionId: 'default_minimax', provider: 'deepseek' },
    { id: 'custom', kind: 'companion', name: '自定义', provider: 'deepseek' }];
  scene.syncShellState({ ...state, residents });
  const [fish, miniMax, custom] = scene.companions;
  assert.equal(scene.triggerDash(miniMax, { x: 1, y: 0 }), false);
  assert.equal(scene.triggerDash(custom, { x: 1, y: 0 }), false);
  assert.ok(scene.triggerDash(fish, { x: 1, y: 0 }));
  const player = scene.player;
  const initial = player.x;
  keys.add('ArrowLeft');
  scene.handleKeyDown({ code: dash, repeat: true });
  assert.equal(player.dashRequested, false);
  scene.handleKeyDown({ code: dash });
  scene.fixedUpdate(FIXED_DT);
  assert.ok(player.x < initial - 10);
  assert.equal(scene.effects.afterimages.length + scene.effects.effects.length, 0);
  assert.equal(player.z, 0);
  scene.syncShellState({ ...state, roomId: 'next' });
  assert.equal(player.dash, null);
  assert.equal(player.dashCooldown, 0);
  assert.ok(scene.triggerDash(player, { x: -1, y: 0 }));
  const cooldown = player.dashCooldown;
  scene.syncShellState({ ...state, roomId: 'next', mode: 'build' });
  assert.equal(player.dash, null);
  assert.equal(player.dashCooldown, cooldown);
  scene.syncShellState({ ...state, roomId: 'next' });
  assert.equal(scene.triggerDash(player, { x: -1, y: 0 }), false);
  for (let i = 0; i < 37; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(scene.triggerDash(player, { x: -1, y: 0 }));
  scene.effects.spawnDashStart(player);
  scene.effects.spawnAfterimage([], player.y);
  scene.effects.spawnFloatingText(player.x, player.y, '♥');
  scene.cancelInput();
  assert.equal(player.dash, null);
  assert.equal(player.vx, 0);
  assert.equal(player.dashCooldown, cooldown);
  assert.equal(scene.effects.afterimages.length, 0);
  assert.deepEqual(scene.effects.effects.map(effect => effect.text), ['♥']);
});

test('interrupting the tenth sofa-entry tick reverses the seat path and consumes movement input', () => {
  for (const code of ['ShiftLeft', 'KeyC', 'ArrowRight']) {
    const { scene, keys } = sceneFixture();
    const player = scene.player;
    const sofa = scene.furniture.find(item => item.kind === 'lounge-sofa');
    const slot = furnitureSlots(sofa)[0];
    resetMovement(player, slot.entry);
    scene.beginSeatTransition(player, { item: sofa, slot }, true);
    for (let i = 0; i < 10; i++) scene.fixedUpdate(FIXED_DT);
    const mid = { x: player.x, y: player.y, z: player.z };
    assert.ok(player.transition?.entering);
    scene.handleKeyDown({ code });
    keys.add(code);
    scene.fixedUpdate(FIXED_DT);
    keys.clear();
    assert.equal(player.dash, null);
    assert.equal(player.vz, 0);
    assert.equal(player.transition?.entering, false);
    assert.deepEqual(player.transition.from, { x: mid.x, y: mid.y });
    assert.ok(Math.hypot(player.x - mid.x, player.y - mid.y) < 3);
    assert.ok(player.y > mid.y && player.y < slot.exit.y);
    assert.ok(player.z > 0 && player.z <= mid.z);
    while (player.transition) {
      const y = player.y;
      scene.fixedUpdate(FIXED_DT);
      assert.equal(player.x, slot.exit.x);
      assert.ok(player.y >= y && player.y <= slot.exit.y);
      assert.equal(player.dash, null);
    }
    assert.deepEqual({ x: player.x, y: player.y }, slot.exit);
    assert.ok(isWalkable(player, player.radius, FLOOR, scene.boxes));
  }
});

test('a resting arcade actor yields only for actual overlap if the other actor is pinned', () => {
  const p = createEntity({ x: 560, y: 635, radius: 18, arcade: true });
  const partner = createEntity({ x: 700, y: 635, radius: 17 });
  const wall = [{ left: 717, right: 809, top: 592, bottom: 689 }];
  assert.ok(startDash(p, { x: 1, y: 0 }));
  for (let i = 0; i < 10; i++) stepDash(p, FIXED_DT, FLOOR, wall);
  assert.ok(Math.abs(700 - p.x - 24) < 1e-8);
  for (let i = 0; i < 30; i++) separateActors([p, partner], FIXED_DT, FLOOR, wall);
  assert.equal(partner.x, 700);
  assert.equal(p.x, 665);
  assert.equal(Math.hypot(p.x - partner.x, p.y - partner.y), p.radius + partner.radius);
  p.x = 676;
  separateActors([p, partner], FIXED_DT, FLOOR, []);
  assert.equal(p.x, 676);
  assert.ok(partner.x > 700);
  partner.arcade = true;
  for (let i = 0; i < 30; i++) separateActors([p, partner], FIXED_DT, FLOOR, []);
  const settled = p.x;
  for (let i = 0; i < 30; i++) separateActors([p, partner], FIXED_DT, FLOOR, []);
  assert.equal(p.x, settled);
  assert.equal(partner.x - p.x, 35);
});

test('a dash lands clear of two lamp-pinned companions and an existing pinch separates transversely', () => {
  const items = [
    DEFAULT_FURNITURE.find(item => item.kind === 'host-pc'),
    { id: 'lamp-left', kind: 'floor-lamp', x: 720, y: 635, flipX: false },
    { id: 'lamp-right', kind: 'floor-lamp', x: 863, y: 635, flipX: false },
  ];
  assert.ok(items.every(item => validPlacement(item, items)));
  const { scene, keys, state } = sceneFixture(items);
  scene.syncShellState({ ...state, residents: [{ id: 'default_deepseek' }, { id: 'default_claude' }] });
  const player = scene.player;
  const companions = scene.companions;
  const pinned = [{ x: 763, y: 635 }, { x: 820, y: 635 }];
  companions.forEach((actor, i) => resetMovement(actor, pinned[i]));
  const overlap = () => companions.map(actor => {
    const depth = player.radius + actor.radius - Math.hypot(player.x - actor.x, player.y - actor.y);
    return depth > 1e-9 ? depth : 0;
  });
  const playerPoint = () => ({ x: player.x, y: player.y });
  const advance = (n, towardDash = false) => {
    for (let i = 0; i < n; i++) {
      const before = playerPoint();
      scene.fixedUpdate(FIXED_DT);
      assert.ok(clearSegment(before, player, player.radius, FLOOR, scene.boxes));
      if (towardDash) assert.ok(player.y >= before.y, `dash backed up from ${before.y} to ${player.y}`);
    }
  };

  for (const { start, companionsY } of [
    { start: { x: 796, y: 519 }, companionsY: 635 },
    { start: { x: 770, y: 530 }, companionsY: 627 },
  ]) {
    companions.forEach((actor, i) => resetMovement(actor, { ...pinned[i], y: companionsY }));
    resetMovement(player, start);
    keys.add('ArrowDown');
    scene.handleKeyDown({ code: 'ShiftLeft' });
    advance(1, true);
    keys.clear();
    assert.ok(player.dash);
    advance(9, true);
    assert.equal(player.dash, null);
    assert.deepEqual(overlap(), [0, 0]);
    const landing = playerPoint();
    assert.equal(landing.x, start.x);
    const expected = moveCircleWithSlide(start, { x: 0, y: ROOM_DASH.distance }, player.radius, FLOOR, scene.boxes);
    assert.ok(Math.abs(landing.y - expected.y) < .1, JSON.stringify({ start, landing, expected }));
    advance(300);
    assert.deepEqual(playerPoint(), landing);
    assert.deepEqual(overlap(), [0, 0]);
  }

  companions.forEach((actor, i) => {
    resetMovement(actor, pinned[i]);
    // This scene has already advanced through both landing checks.
    actor.nextAction = Infinity;
  });
  resetMovement(player, { x: 796, y: 635 });
  assert.deepEqual(overlap(), [2, 11]);
  advance(120);
  assert.deepEqual(overlap(), [0, 0]);
  assert.ok(Math.abs(player.y - 635) > 20);
  const settled = playerPoint();
  advance(180);
  assert.deepEqual(playerPoint(), settled);
  assert.deepEqual(overlap(), [0, 0]);
});

test('dash keeps its full travel through a lone companion when the landing is clear', () => {
  const actor = createEntity({ x: 550, y: 635, radius: 18 });
  const other = createEntity({ x: 605, y: 635, radius: 17 });
  const seated = createEntity({ x: 666, y: 635, radius: 17, seat: {} });
  assert.ok(startDash(actor, { x: 1, y: 0 }));
  for (let i = 0; i < 10; i++) {
    const x = actor.x;
    stepDash(actor, FIXED_DT, FLOOR, [], undefined, [other, seated]);
    assert.ok(Math.abs(actor.x - x - ROOM_DASH.distance / 10) < 1e-8);
  }
  assert.ok(Math.abs(actor.x - 550 - ROOM_DASH.distance) < 1e-8);
});

test('a distant staggered dash cannot cut short an active pass through an idle companion', () => {
  const { scene, state } = sceneFixture([], new Map(), false, allRigs);
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }, { id: 'default_qwen' }] });
  const [claude, qwen] = scene.companions;
  resetMovement(scene.player, { x: 560, y: 635 });
  resetMovement(claude, { x: 622, y: 635 });
  resetMovement(qwen, { x: 930, y: 650 });
  assert.ok(scene.triggerDash(scene.player, { x: 1, y: 0 }));
  for (let i = 0; i < 4; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(Math.abs(scene.player.x - 606.4) < 1e-8);
  assert.ok(scene.player.dash.passage?.through.has(claude));
  assert.ok(scene.triggerDash(qwen, { x: 1, y: 0 }));
  for (let i = 0; i < 10 && scene.player.dash; i++) {
    const x = scene.player.x;
    scene.fixedUpdate(FIXED_DT);
    assert.ok(scene.player.x >= x);
  }
  assert.equal(scene.player.dash, null);
  assert.ok(Math.abs(scene.player.x - 676) < 1e-8);
  assert.ok(scene.player.x - claude.x >= scene.player.radius + claude.radius);
});

test('input cancellation and pats finish the reserved crossing without ghosts or pushing the companion', () => {
  // Esc and window blur both call cancelInput. The browser test also covers
  // the actual event handlers and the Esc pause/resume.
  for (const mode of ['cancelInput', 'pat', 'pat on open floor']) {
    const { scene, state } = sceneFixture([], new Map(), true, allRigs);
    scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }, { id: 'default_qwen' }] });
    const [claude, qwen] = scene.companions;
    const mover = mode === 'cancelInput' ? scene.player : qwen;
    for (const actor of scene.companions) actor.nextAction = Infinity;
    resetMovement(claude, { x: mode === 'pat on open floor' ? 810 : 622, y: 635 });
    resetMovement(qwen, { x: 930, y: 650 });
    resetMovement(scene.player, { x: 900, y: 635 });
    resetMovement(mover, { x: 560, y: 635 });
    assert.ok(scene.triggerDash(mover, { x: 1, y: 0 }));
    for (let i = 0; i < 4; i++) scene.fixedUpdate(FIXED_DT);
    const cooldown = mover.dashCooldown;
    const exit = mover.dash.passage?.end;
    scene.effects.spawnAfterimage([], mover.y, mover);
    if (mode === 'cancelInput') scene.cancelInput();
    else scene.pat(mover);
    assert.equal(mover.dashCooldown, cooldown);
    assert.equal(scene.effects.afterimages.length, 0);
    assert.ok(Math.abs(mover.x - 606.4) < 1e-8);
    if (mode === 'pat on open floor') {
      assert.equal(mover.dash, null);
      assert.equal(mover.state, 'happy');
      continue;
    }
    assert.ok(exit && mover.dash?.interrupted);
    assert.notEqual(mover.state, 'happy');
    for (let i = 0; i < 10 && mover.dash; i++) {
      const x = mover.x;
      scene.fixedUpdate(FIXED_DT);
      assert.ok(mover.x >= x && mover.x - x <= 11.6 + 1e-8, mode);
      assert.equal(claude.x, 622);
      assert.equal(claude.y, 635);
      assert.equal(scene.effects.afterimages.length, 0);
    }
    assert.equal(mover.dash, null);
    assert.deepEqual({ x: mover.x, y: mover.y }, exit, mode);
    assert.ok(mover.x - claude.x >= mover.radius + claude.radius - 1e-8);
    if (mode === 'pat') assert.equal(mover.state, 'happy');
  }
});

test('separation cannot move a passed companion or push another actor farther into the reserved lane', () => {
  const { scene, state } = sceneFixture([], new Map(), false, allRigs);
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }, { id: 'default_qwen' }] });
  const [claude, qwen] = scene.companions;
  const player = scene.player;
  resetMovement(player, { x: 560, y: 635 });
  resetMovement(claude, { x: 622, y: 635 });
  resetMovement(qwen, { x: 720, y: 635 });
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let i = 0; i < 4; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(player.dash.passage?.through.has(claude));
  // An external relocation creates contact after the lane has been reserved.
  resetMovement(qwen, { x: 646, y: 635 });
  separateActors(scene.actors, FIXED_DT, FLOOR, scene.boxes);
  assert.equal(claude.x, 622);
  assert.equal(qwen.x, 646);
  for (let i = 0; i < 12 && player.dash; i++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(clearSegment(player.previous, player, player.radius, FLOOR, scene.boxes));
    assert.ok(Math.abs(player.x - player.previous.x) <= 11.6 + 1e-8);
    if (player.dash) assert.equal(claude.x, 622);
  }
  assert.equal(player.dash, null);
  assert.ok(Math.hypot(player.x - claude.x, player.y - claude.y) >= player.radius + claude.radius - 1e-8);
  assert.ok(Math.hypot(player.x - qwen.x, player.y - qwen.y) >= player.radius + qwen.radius - 1e-8);
});

test('sitting leaves the sofa aisle open and a blocked exit gently clears before standing', () => {
  const { scene, state } = sceneFixture(DEFAULT_FURNITURE, new Map(), true, allRigs);
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }] });
  const [claude] = scene.companions;
  const sofa = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const slot = furnitureSlots(sofa)[0];
  resetMovement(claude, slot.seat);
  claude.seat = { slot, item: sofa };
  const player = scene.player;
  resetMovement(player, { x: slot.exit.x - 116, y: slot.exit.y });
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let i = 0; i < 10; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(player.x > slot.exit.x - 116);
  assert.ok(Math.hypot(player.x - slot.exit.x, player.y - slot.exit.y) >= player.radius + claude.radius - 1e-8);
  resetMovement(player, { x: slot.exit.x - 58, y: slot.exit.y });
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let i = 0; i < 10; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(Math.abs(player.x - slot.exit.x - 58) < 1e-8);

  player.route = [slot.exit];
  for (let i = 0; player.route.length && i < 90; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(player.x, slot.exit.x);
  assert.equal(player.y, slot.exit.y);
  scene.stand(claude);
  for (let i = 0; claude.transition && i < 90; i++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(Math.hypot(player.x - player.previous.x, player.y - player.previous.y) <= 1.75 + 1e-8);
    assert.ok(interpolatedGap(player, claude) >= -1e-8);
  }
  assert.equal(claude.seat, null);
  assert.equal(claude.transition, null);
  assert.deepEqual({ x: claude.x, y: claude.y }, slot.exit);
});

test('sofa exit defers to the player’s walk or dash and waits safely when boxed in', () => {
  for (const mode of ['walk', 'dash', 'boxed']) {
    const { scene, state, keys } = sceneFixture(DEFAULT_FURNITURE, new Map(), true, allRigs);
    scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }] });
    const [claude] = scene.companions;
    const sofa = scene.furniture.find(item => item.kind === 'lounge-sofa');
    const slot = furnitureSlots(sofa)[0];
    const exit = slot.exit;
    const player = scene.player;
    claude.nextAction = Infinity;
    resetMovement(claude, slot.seat);
    claude.seat = { slot, item: sofa };
    resetMovement(player, exit);
    const boxes = [...scene.boxes];
    if (mode === 'walk') keys.add(state.keybinds.right);
    if (mode === 'dash') {
      resetMovement(player, { x: exit.x - 58, y: exit.y });
      assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
      for (let i = 0; i < 4; i++) scene.fixedUpdate(FIXED_DT);
      assert.ok(Math.abs(player.x - (exit.x - 11.6)) < 1e-8);
      assert.ok(player.dash.passage);
    }
    if (mode === 'boxed') {
      const { x, y } = exit;
      scene.boxes.push({ left: x - 80, right: x + 80, top: y + 18.1, bottom: y + 60 },
        { left: x - 55, right: x - 18.1, top: y - 40, bottom: y + 40 },
        { left: x + 18.1, right: x + 55, top: y - 40, bottom: y + 40 });
    }
    scene.stand(claude);
    scene.fixedUpdate(FIXED_DT);
    assert.equal(claude.transition.elapsed, 0);
    if (mode === 'walk') {
      assert.deepEqual({ x: player.x, y: player.y }, { x: exit.x + 4.25, y: exit.y });
      for (let i = 0; i < 9; i++) scene.fixedUpdate(FIXED_DT);
      keys.clear();
    } else if (mode === 'dash') {
      for (let i = 0; player.dash && i < 10; i++) {
        assert.ok(Math.abs(player.x - player.previous.x - 11.6) < 1e-8);
        assert.equal(claude.transition.elapsed, 0);
        assert.ok(interpolatedGap(player, claude) >= -1e-8);
        scene.fixedUpdate(FIXED_DT);
      }
      assert.ok(Math.abs(player.x - exit.x - 58) < 1e-8);
      assert.equal(player.dash, null);
    } else {
      for (let i = 0; i < 60; i++) scene.fixedUpdate(FIXED_DT);
      assert.equal(claude.transition.elapsed, 0);
      assert.ok(isWalkable(player, player.radius, FLOOR, scene.boxes));
      assert.ok(Math.hypot(player.x - exit.x, player.y - exit.y) < 1);
      scene.boxes = boxes;
    }
    for (let i = 0; claude.transition && i < 120; i++) {
      scene.fixedUpdate(FIXED_DT);
      assert.ok(interpolatedGap(player, claude) >= -1e-8);
      assert.ok(Math.hypot(player.x - player.previous.x, player.y - player.previous.y) <= 1.75 + 1e-8);
    }
    assert.equal(claude.transition, null);
    assert.deepEqual({ x: claude.x, y: claude.y }, exit);
  }
});

test('a blocked manual step can yield the sofa exit without a second gait step or a facing reversal', () => {
  const { scene, state, keys } = sceneFixture();
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }] });
  const [claude] = scene.companions;
  const sofa = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const slot = furnitureSlots(sofa)[0];
  resetMovement(claude, slot.seat);
  claude.seat = { item: sofa, slot };
  const player = scene.player;
  const x = slot.exit.x - 1;
  resetMovement(player, { x, y: slot.exit.y });
  scene.boxes.push({ left: x + player.radius, right: x + 70, top: slot.exit.y - 42, bottom: slot.exit.y + 42 });
  scene.stand(claude);
  keys.add('ArrowRight');
  scene.fixedUpdate(FIXED_DT);
  assert.equal(player.x, x - 105 * FIXED_DT);
  assert.deepEqual([player.facing, player.visualFacing, player.state], [1, 1, 'move']);
  assert.equal(player.walkPhase, WALK_SPEED * FIXED_DT * Math.PI / player.gaitStride);
  assert.equal(claude.transition.elapsed, 0);
});

function interpolatedGap(a, b) {
  const x = a.previous.x - b.previous.x;
  const y = a.previous.y - b.previous.y;
  const dx = a.x - b.x - x;
  const dy = a.y - b.y - y;
  const length = dx * dx + dy * dy;
  const alpha = length ? Math.max(0, Math.min(1, -(x * dx + y * dy) / length)) : 0;
  return Math.hypot(x + alpha * dx, y + alpha * dy) - a.radius - b.radius;
}

test('oncoming player and companion lock at first contact without a swept overlap', () => {
  const { scene, state, keys } = sceneFixture([], new Map(), false, allRigs);
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }] });
  const [claude] = scene.companions;
  resetMovement(scene.player, { x: 606, y: 635 });
  resetMovement(claude, { x: 643, y: 635 });
  claude.route = [{ x: 590, y: 635 }];
  claude.leisureWalking = true;
  claude.vx = -130;
  keys.add('ArrowRight');
  for (let i = 0; i < 20; i++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(interpolatedGap(scene.player, claude) >= -1e-8);
  }
  assert.ok(Math.abs(Math.hypot(scene.player.x - claude.x, scene.player.y - claude.y) - 35) < 1e-7);
  assert.equal(scene.player.pushPose, 'brace');
  assert.equal(claude.pushPose, 'brace');
});

function* permutations(values) {
  if (!values.length) yield [];
  for (const [i, value] of values.entries()) {
    for (const rest of permutations(values.filter((_, j) => i !== j))) yield [value, ...rest];
  }
}

function assertClearWalkFrame(actors, floor, boxes, label) {
  for (const [i, a] of actors.entries()) {
    assert.ok(clearSegment(a.previous, a, a.radius, floor, boxes), label);
    for (const b of actors.slice(i + 1)) assert.ok(interpolatedGap(a, b) >= -1e-8, label);
  }
}

const narrowDoorQueues = [
  ['one against three', [95, 265, 295, 325], [265, 95, 65, 35]],
  ['two against two', [65, 95, 265, 295], [295, 265, 95, 65]],
];

test('opposing walkers take turns through a 23 px single-file channel', () => {
  const floor = { top: 0, bottom: 260, leftTop: 0, leftBottom: 0, rightTop: 360, rightBottom: 360 };
  const boxes = [{ left: 140, right: 220, top: 0, bottom: 118.5 },
    { left: 140, right: 220, top: 141.5, bottom: 260 }];
  for (const [mode, positions, destinations] of [
    ['two', [95, 265], [265, 95]],
    ['three', [95, 265, 295], [265, 95, 65]],
    ...narrowDoorQueues,
    ['turn', [95, 265], [265, 95]],
    ['stop and resume', [95, 265], [265, 95]],
  ]) {
    const orders = positions.length === 4 ? permutations(['a', 'b', 'c', 'd']) : [positions.map((_, i) => String(i))];
    for (const ids of orders) for (const sortById of (ids.length === 4 ? [false, true] : [false])) {
      const actors = positions.map((x, i) => createEntity({ id: ids[i], x, y: 130, radius: 11 }));
      const updateOrder = sortById ? actors.slice().sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id)) : actors;
      const goals = destinations.map(x => ({ x, y: 130 }));
      const arrived = new Set();
      const label = [mode, ids.join(''), sortById ? 'ID order' : 'position order'].join(' / ');
      const maxTicks = mode === 'two' ? 420 : 1200;
      for (let tick = 0; tick < maxTicks && arrived.size < actors.length; tick++) {
        if (mode === 'turn' && tick === 45) goals[0].x = 65;
        for (const actor of actors) rememberPosition(actor);
        for (const actor of updateOrder) {
          if (arrived.has(actor)) continue;
          const i = actors.indexOf(actor);
          const paused = mode === 'stop and resume' && i === 0 && tick >= 38 && tick < 130;
          const waypoint = paused ? undefined : goals[i];
          const input = waypoint ? { x: waypoint.x - actor.x, y: waypoint.y - actor.y } : { x: 0, y: 0 };
          if (moveActor(actor, input, 130, FIXED_DT, floor, boxes, { arcade: true, waypoint, actors: updateOrder }).arrived) {
            arrived.add(actor);
            actor.walkHeading = null;
          }
        }
        assertClearWalkFrame(actors, floor, boxes, label);
      }
      assert.deepEqual(actors.map(({ x, y }) => ({ x, y })), goals, label);
      assert.equal(arrived.size, actors.length, label);
      assert.ok(actors.every(actor => !actor.walkYield && !actor.walkDoor), label);
    }
  }
});

test('four room companions cross the scaled single-file channel in fixedUpdate order', () => {
  const scale = 17 / 11;
  const column = x => 610 + (x - 140) * scale;
  for (const [mode, starts, ends] of narrowDoorQueues) {
    const { scene, state } = sceneFixture([], new Map(), false, allRigs);
    const ids = ['claude', 'glm', 'qwen', 'kimi'].map(name => 'default_' + name);
    scene.syncShellState({ ...state, residents: ids.map(id => ({ id })) });
    scene.boxes = [{ left: column(140), right: column(220), top: 310, bottom: 610 - 11.5 * scale },
      { left: column(140), right: column(220), top: 610 + 11.5 * scale, bottom: 757 }];
    scene.socialAt = Infinity;
    resetMovement(scene.player, { x: 1100, y: 710 });
    const actors = ids.map(id => scene.companions.find(actor => actor.id === id));
    const goals = ends.map(x => ({ x: column(x), y: 610 }));
    for (const [i, actor] of actors.entries()) {
      assert.equal(actor.radius, 17);
      resetMovement(actor, { x: column(starts[i]), y: 610 });
      actor.nextAction = actor.planAt = Infinity;
      actor.route = [goals[i]];
    }
    for (let tick = 0; tick < 1800 && actors.some(actor => actor.route.length); tick++) {
      scene.fixedUpdate(FIXED_DT);
      assertClearWalkFrame(actors, FLOOR, scene.boxes, mode);
    }
    assert.deepEqual(actors.map(({ x, y }) => ({ x, y })), goals, mode);
    assert.ok(actors.every(actor => !actor.route.length && !actor.walkYield && !actor.walkDoor), mode);
  }
});

test('walkTo takes the player and two queued companions through a 37 px passage', () => {
  for (const order of [['claude', 'qwen'], ['qwen', 'claude'], ['deepseek', 'claude']]) {
    const { scene, state } = sceneFixture([], new Map(), false, allRigs);
    const residents = order.map(name => ({ id: 'default_' + name }));
    scene.syncShellState({ ...state, residents });
    scene.boxes = [{ left: 620, right: 760, top: 320, bottom: 601.5 },
      { left: 620, right: 760, top: 638.5, bottom: 758 }];
    scene.socialAt = Infinity;
    const actors = [scene.player, ...residents.map(({ id }) => scene.companions.find(actor => actor.id === id))];
    for (const [i, actor] of actors.entries()) {
      resetMovement(actor, { x: [550, 820, 862][i], y: 620 });
      actor.nextAction = Infinity;
    }
    const goals = [{ x: 820, y: 620 }, { x: 550, y: 620 }, { x: 505, y: 620 }];
    scene.walkTo(goals[0]);
    assert.deepEqual(scene.player.route.at(-1), goals[0]);
    for (const [i, actor] of actors.slice(1).entries()) actor.route = [goals[i + 1]];
    const label = order.join(' then ');
    for (let tick = 0; tick < 1200 && actors.some(actor => actor.route.length); tick++) {
      scene.fixedUpdate(FIXED_DT);
      for (const [i, a] of actors.entries()) {
        assert.ok(clearSegment(a.previous, a, a.radius, FLOOR, scene.boxes), label);
        for (const b of actors.slice(i + 1)) assert.ok(interpolatedGap(a, b) >= -1e-8, label);
      }
    }
    assert.deepEqual(actors.map(({ x, y }) => ({ x, y })), goals, label);
    assert.ok(actors.every(actor => !actor.walkYield), label);
  }
});

test('rig gait limits planted shoe slip in either direction and reduced dash is a static pose', () => {
  const manifest = worldManifest;
  const assets = new Map(manifest.assets.filter(asset => asset.category === 'character-part')
    .map(asset => [asset.id, { ...asset, image: {}, mask: Uint8Array.of(255) }]));
  const extent = values => Math.max(...values) - Math.min(...values);
  for (const rig of Object.values(manifest.rigs)) {
    for (const direction of [-1, 1]) {
      const actor = createEntity({ x: 605, y: 630, gaitStride: rig.walkStride, moveBlend: 1,
        facing: direction, breathPhase: 0 });
      const steps = 16;
      for (const foot of ['leg_l', 'leg_r']) {
        const part = rig.parts.find(part => part.id === foot);
        const samples = [];
        for (let i = 0; i <= steps; i++) {
          const layer = rigTransform(rig, assets, actor).layers.find(layer => layer.id === foot);
          const [x, y] = part.sole.map((coordinate, axis) => coordinate - part.cropOffset[axis]);
          const [a,b,c,d,e,f] = layer.matrix;
          samples.push([a*x + c*y + e, b*x + d*y + f]);
          if (i < steps) moveActor(actor, { x: direction, y: 0 }, rig.walkStride / (steps * FIXED_DT),
            FIXED_DT, FLOOR, [], { arcade: true });
        }
        assert.ok(extent(samples.map(point => point[0])) <= 18, rig.baseAssetId + ' ' + foot);
        assert.ok(extent(samples.map(point => point[1])) <= 2.5, rig.baseAssetId + ' ' + foot);
      }
      const idle = rigTransform(rig, assets, actor, false);
      assert.ok(startDash(actor, { x: direction, y: 0 }));
      const fixed = rigTransform(rig, assets, actor, false);
      assert.notDeepEqual(idle.layers.map(layer => layer.matrix), fixed.layers.map(layer => layer.matrix));
      Object.assign(actor, { z: 15, walkPhase: 3.1, landSquash: .1, rigMotion: { tail: .4, hair: -.15 } });
      assert.deepEqual(rigTransform(rig, assets, actor, false), fixed);
    }
  }
});

test('all animated shoes plant their actual alpha contour and lowest fixed pixel within tolerance', () => {
  const assets = new Map(worldManifest.assets.filter(asset => asset.category === 'character-part')
    .map(asset => [asset.id, { ...asset, image: {}, mask: Uint8Array.of(255) }]));
  const extent = values => Math.max(...values) - Math.min(...values);
  for (const rig of allRigs.values()) for (const part of rig.parts.filter(part => part.sole)) {
    const png = readRigPng(assets.get(part.assetId).file);
    const outline = shoeOutline(png);
    const lowest = Math.max(...outline.map(([, y]) => y));
    const marker = part.sole.map((value, axis) => value - part.cropOffset[axis]);
    const bottom = outline.filter(([, y]) => y === lowest);
    assert.deepEqual(marker, bottom[Math.floor((bottom.length - 1) / 2)], part.assetId);
    for (const facing of [-1, 1]) {
      const actor = createEntity({ y: 635, moveBlend: 1, facing, breathPhase: 0 });
      const fixed = [];
      const contact = [];
      for (let i = 0; i <= 64; i++) {
        actor.x = 600 + facing * rig.walkStride * i / 64;
        actor.walkPhase = (part.id === 'leg_r' ? Math.PI : 0) + Math.PI * i / 64;
        const { matrix: [a, b, c, d, e, f] } = rigTransform(rig, assets, actor).layers.find(layer => layer.id === part.id);
        const world = ([x, y]) => [a * x + c * y + e, b * x + d * y + f];
        fixed.push(world(marker));
        contact.push(outline.map(world).reduce((sole, point) => point[1] > sole[1] ? point : sole));
      }
      for (const [kind, rows] of [['fixed', fixed], ['contour', contact]]) {
        const horizontal = extent(rows.map(([x]) => x));
        const vertical = extent(rows.map(([, y]) => y));
        assert.ok(horizontal <= 18 && vertical <= 2.5, [part.assetId, facing, kind, horizontal, vertical].join(' '));
      }
      actor.plantedGait = 1;
      const planted = [];
      for (let i = 0; i <= 32; i++) {
        actor.walkPhase = i * Math.PI / 16;
        const { matrix: [a, b, c, d, e, f] } = rigTransform(rig, assets, actor).layers.find(layer => layer.id === part.id);
        const [x, y] = marker;
        planted.push([a * x + c * y + e, b * x + d * y + f]);
      }
      assert.ok(extent(planted.map(([x]) => x)) <= rig.stepReach * .45, `${part.assetId} in-place reach`);
      assert.ok(extent(planted.map(([, y]) => y)) >= 6, `${part.assetId} in-place lift`);
    }
  }
});

test('GPT left stocking outline stays on the leg beneath the hem', () => {
  const rig = allRigs.get('gpt_idle');
  const alpha = id => {
    const { assetId, cropOffset: [ox, oy] } = rig.parts.find(part => part.id === id);
    const png = readRigPng(assetId + '.png');
    return (x, y) => png.alphaAt(x - ox, y - oy);
  };
  const leg = alpha('leg_l');
  const torso = alpha('torso');
  let pixels = 0;
  for (let y = 795; y < 923; y++) for (let x = 289; x <= 298; x++) {
    assert.equal(torso(x, y), 0, [x, y].join(','));
    if (leg(x, y) > 0) pixels++;
  }
  assert.ok(pixels >= 726);
});

test('little fish can dash once down a clear work route and keeps the seat reservation', () => {
  const items = DEFAULT_FURNITURE.filter(item => item.kind === 'host-pc' || item.kind === 'desk-holo');
  const { scene, state } = sceneFixture(items);
  const resident = { id: 'default_deepseek', name: '小肥鱼' };
  scene.syncShellState({ ...state, residents: [resident], status: () => ({ status: 'editingFiles', chatId: 'task' }) });
  const fish = scene.companions[0];
  const desk = scene.furniture.find(item => item.kind === 'desk-holo');
  const entry = furnitureSlots(desk)[0].entry;
  resetMovement(fish, { x: entry.x, y: entry.y + 170 });
  resetMovement(scene.player, { x: entry.x, y: entry.y + 80 });
  scene.fixedUpdate(FIXED_DT);
  assert.equal(fish.dash, null);
  assert.ok(fish.pendingSeat);
  resetMovement(scene.player, { x: entry.x - 185, y: entry.y + 80 });
  scene.fixedUpdate(FIXED_DT);
  assert.ok(fish.dash && fish.pendingSeat && fish.route.length);
  assert.ok(fish.workDashUsed);
  let dashes = 1;
  for (let i = 0; i < 150 && !fish.seat; i++) {
    const wasDashing = fish.dash;
    scene.fixedUpdate(FIXED_DT);
    if (!wasDashing && fish.dash) dashes++;
  }
  assert.equal(fish.seat?.item, desk);
  assert.equal(dashes, 1);
});


test('every built-in rig can dash once to work, and identity changes cancel that dash', () => {
  const items = DEFAULT_FURNITURE.filter(item => item.kind === 'host-pc' || item.kind === 'desk-holo');
  for (const [id] of builtinSkins) {
    const { scene, state } = sceneFixture(items, new Map(), true, allRigs);
    scene.syncShellState({ ...state, residents: [{ id }], status: () => ({ status: 'editingFiles', chatId: 'task' }) });
    const [actor] = scene.companions;
    const desk = scene.furniture.find(item => item.kind === 'desk-holo');
    const { entry } = furnitureSlots(desk)[0];
    resetMovement(actor, { x: entry.x, y: entry.y + 170 });
    resetMovement(scene.player, { x: entry.x - 185, y: entry.y + 80 });
    scene.fixedUpdate(FIXED_DT);
    assert.ok(actor.dash && actor.pendingSeat && actor.rigMotion, id);
    let dashes = 1;
    for (let i = 0; i < 140 && !actor.seat; i++) {
      const active = actor.dash;
      scene.fixedUpdate(FIXED_DT);
      if (!active && actor.dash) dashes++;
    }
    assert.equal(actor.seat?.item, desk, id);
    assert.equal(dashes, 1, id);
  }

  const { scene, state } = sceneFixture([], new Map(), true, new Map(allRigs));
  const residents = [
    { id: 'minimax', appearance2d: 'minimax' }, { id: 'legacy', provider: 'minimax' },
    { id: 'custom', name: '自由立绘', provider: 'minimax', portrait: 'custom.png' },
  ];
  scene.syncShellState({ ...state, residents });
  const [actor, legacy, custom] = scene.companions;
  assert.equal(legacy.spriteSet.idle, 'minimax_idle');
  for (const standee of [legacy, custom]) assert.equal(scene.triggerDash(standee, { x: 1, y: 0 }), false);
  assert.ok(scene.triggerDash(actor, { x: 1, y: 0 }));
  actor.dashGhostDue = true;
  actor.rigMotion = { vx: 100 };
  scene.updateCompanionResident(actor, { ...residents[0], appearance2d: 'grok' });
  assert.equal(actor.rigMotion, null);
  assert.equal(actor.dash, null);
  assert.equal(actor.dashGhostDue, false);
  assert.equal(actor.gaitStride, allRigs.get('grok_idle').walkStride);
  actor.dashCooldown = 0;
  assert.ok(scene.triggerDash(actor, { x: -1, y: 0 }));
  scene.context.rigs.delete('grok_idle');
  scene.fixedUpdate(FIXED_DT);
  assert.equal(actor.dash, null);
  assert.equal(actor.rigMotion, null);

  const empty = sceneFixture([], new Map(), false, new Map());
  empty.scene.syncShellState({ ...empty.state, residents: [{ id: 'default_deepseek' }] });
  assert.equal(empty.scene.triggerDash(empty.scene.companions[0], { x: 1, y: 0 }), false);
  assert.equal(empty.scene.companions[0].spriteSet.idle, 'xiaofeiyu_idle');
});

test('Hunyuan faces the same way across living room and arena poses, with the tail behind', () => {
  const rig = allRigs.get('hunyuan_idle');
  const { tip, pivot, assetId } = rig.parts[0];
  assert.equal(rig.parts[0].id, 'tail');
  assert.ok(tip[0] > pivot[0] && tip[1] < pivot[1]);
  assert.equal(rig.tailDrag, -1);
  assert.equal(rig.nativeFacing, -1);

  const assets = new Map(worldManifest.assets.filter(asset => asset.id.startsWith('hunyuan_')).map(asset =>
    [asset.id, { ...asset, image: { id: asset.id, naturalWidth: asset.width }, mask: new Uint8Array([255]) }]));
  const idle = assets.get('hunyuan_idle'), happy = assets.get('hunyuan_happy'), sit = assets.get('hunyuan_sit');
  assert.deepEqual([idle.nativeFacing, happy.nativeFacing, sit.nativeFacing], [-1, -1, 1]);
  assert.ok(idle.anchorX < .5 && happy.anchorX < .5 && rig.anchorX < .5);
  assert.deepEqual([idle.width, idle.height, idle.anchorX, idle.anchorY],
    [happy.width, happy.height, happy.anchorX, happy.anchorY]);

  const { scene, state } = sceneFixture(DEFAULT_FURNITURE, assets, true, allRigs);
  scene.syncShellState({ ...state, residents: [{ id: 'hunyuan', companionId: 'default_codebuddy' }] });
  const [actor] = scene.companions;
  const row = () => scene.spriteRows(1).rows.find(({ entity }) => entity.original === actor);
  const sofa = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const combat = createArenaCombat({ opponent: 'water', motion: true });
  const art = { image: idle.image, nativeFacing: idle.nativeFacing, rig, rigAssets: assets, faces: { happy: happy.image } };
  let matrixX, drawn;
  const ctx = new Proxy({
    createLinearGradient: () => ({ addColorStop() {} }),
    transform(a) { matrixX = a; },
    scale(a) { matrixX = a; },
    drawImage(image) { drawn.set(image.id, Math.sign(matrixX)); },
  }, { get: (target, key) => target[key] ?? (() => {}) });
  const arena = face => {
    drawn = new Map();
    renderArena(ctx, { width: 960, height: 540, dpr: 1 }, { x: 0, y: 0, scale: 1 },
      combat, [{}, art], {}, {}, true, false, face);
    return drawn;
  };

  for (const slot of furnitureSlots(sofa)) {
    const direction = slot.facing;
    Object.assign(actor, { facing: direction, visualFacing: direction, vx: direction * 255, moveBlend: 1 });
    rememberPosition(actor);
    setEntityState(actor, 'move');
    const tail = () => row().transform.layers[0].matrix;
    assert.equal(Math.sign(tail()[0]), -direction);
    const tipX = () => {
      const [a, , c, , e] = tail();
      const [ox, oy] = rig.parts[0].cropOffset;
      return a * (tip[0] - ox) + c * (tip[1] - oy) + e;
    };
    actor.rigMotion = null;
    const restX = tipX();
    assert.ok(direction * (restX - actor.x) < 0);
    for (let i = 0; i < 90; i++) stepRig(actor, FIXED_DT, rig);
    assert.ok(direction * (tipX() - restX) < -1);
    actor.vx = 0;
    const stops = Array.from({ length: 20 }, () => {
      stepRig(actor, FIXED_DT, rig);
      return direction * (tipX() - restX);
    });
    assert.ok(Math.max(...stops) > .1);

    setEntityState(actor, 'happy', 1.4);
    assert.equal(row().asset.id, happy.id);
    assert.equal(Math.sign(row().transform.scaleX), -direction);
    resetMovement(actor, slot.entry);
    scene.beginSeatTransition(actor, { item: sofa, slot }, true);
    for (let i = 0; actor.transition && i < 30; i++) scene.stepSeat(actor, FIXED_DT);
    assert.equal(row().asset.id, sit.id);
    assert.equal(Math.sign(row().transform.scaleX), direction);
    actor.seat = null;

    Object.assign(combat.rival, { facing: direction, vx: direction * 255, moveBlend: 1 });
    assert.equal(arena('').get(assetId), -direction);
    assert.equal(arena('happy').get(happy.id), -direction);
  }
});

test('all production hair and tail springs trail in world space and swing ahead on stopping', () => {
  for (const rig of allRigs.values()) {
    for (const { id, tip, pivot } of rig.parts.filter(part => /^(hair_|tail)/.test(part.id))) {
      const [dx, dy] = tip ? tip.map((value, i) => value - pivot[i]) : [0, 200];
      for (const direction of [-1, 1]) {
        const actor = createEntity({ vx: direction * 255, facing: direction });
        const sample = () => {
          const angle = actor.rigMotion[id];
          return (dx * (Math.cos(angle) - 1) - dy * Math.sin(angle)) * actor.rigMotion.facing * rig.nativeFacing;
        };
        const step = () => stepRig(actor, FIXED_DT, rig);
        for (let i = 0; i < 90; i++) step();
        assert.ok(direction * sample() < -1, rig.baseAssetId + '/' + id);
        actor.vx = 0;
        const stop = Array.from({ length: 20 }, () => { step(); return direction * sample(); });
        assert.ok(Math.max(...stop) > 1, rig.baseAssetId + '/' + id);
        actor.vx = direction * 255;
        for (let i = 0; i < 90; i++) step();
        // Turn the sprite while holding velocity constant. Its spring
        // should carry the same world-space angle through the mirror.
        const angle = actor.rigMotion[id] * actor.rigMotion.facing;
        actor.facing = -direction;
        step();
        assert.equal(actor.rigMotion.facing, direction);
        actor.visualFacing = -direction;
        step();
        assert.ok(Math.abs(actor.rigMotion[id] * actor.rigMotion.facing - angle) < .0001, rig.baseAssetId + '/' + id);
        actor.vx = -direction * 255;
        for (let i = 0; i < 20; i++) step();
        assert.ok(direction * sample() > 1, rig.baseAssetId + '/' + id);
      }
    }
  }
});

test('concurrent dashes keep clear interpolated positions and have stable priority in a reversed roster', () => {
  function run(count, pattern, reverse) {
    const assets = new Map(worldManifest.assets.filter(a => a.category === 'character').map(a => [a.id, a]));
    const { scene, state } = sceneFixture([], assets, true, allRigs);
    scene.syncShellState({ ...state, residents: builtinSkins.slice(0, count).map(([id]) => ({ id })) });
    const actors = [...scene.companions];
    scene.boxes = pattern === 'wall' ? [{ left: 830, right: 865, top: 545, bottom: 674 }] : [];
    resetMovement(scene.player, { x: 1140, y: 718 });
    scene.socialAt = Infinity;
    const tracks = [];
    for (let i = 0; i < count; i++) {
      const actor = actors[i];
      const theta = 2 * Math.PI * i / count;
      let start = { x: 700 + 116 * Math.cos(theta), y: 621 + 116 * Math.sin(theta) };
      let aim = { x: 700, y: 621 };
      if (pattern !== 'converge') {
        const lanes = [[570, 615, 1, 0], [802, 615, -1, 0], [686, 499, 0, 1], [686, 731, 0, -1],
          [496, 553, 1, 0], [550, 711, 1, 0], [875, 696, -1, 0], [940, 553, -1, 0],
          [1000, 637, -1, 0], [445, 629, 1, 0], [932, 742, -1, 0]];
        const [x, y, dx, dy] = lanes[i];
        start = { x, y };
        aim = { x: x + dx * 116, y: y + dy * 116 };
        if (pattern === 'opposed' && (i === 2 || i === 3)) {
          start = { x: i === 2 ? 575 : 807, y: 675 };
          aim = { x: i === 2 ? 807 : 575, y: 675 };
        }
        if (pattern === 'wall' && i === 7) { start = { x: 896, y: 575 }; aim = { x: 820, y: 662 }; }
      }
      resetMovement(actor, start);
      actor.nextAction = Infinity;
      const length = Math.hypot(aim.x - start.x, aim.y - start.y);
      tracks.push({ actor, x: (aim.x - start.x) / length, y: (aim.y - start.y) / length });
    }
    if (reverse) scene.companions.reverse();
    for (const { actor, x, y } of tracks) assert.ok(scene.triggerDash(actor, { x, y }));
    const samples = [];
    const previous = new Map(actors.map(actor => [actor.id, { x: actor.x, y: actor.y }]));
    for (let frame = 0; frame < 20; frame++) {
      scene.fixedUpdate(FIXED_DT);
      for (const alpha of [0, .25, .5, .75, 1]) {
        const rows = scene.spriteRows(alpha).actors.filter(row => row.id);
        for (const { actor, x, y } of tracks) {
          const row = rows.find(row => row.id === actor.id);
          const before = previous.get(row.id);
          assert.ok((row.x - before.x) * x + (row.y - before.y) * y >= -1e-8,
            [count, pattern, frame, alpha, actor.id].join('/'));
          previous.set(row.id, row);
        }
        for (const [i, a] of rows.entries()) for (const b of rows.slice(i + 1)) {
          assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 1e-8,
            [count, pattern, frame, alpha, a.id, b.id].join('/'));
        }
        samples.push(actors.map(a => { const { x, y } = previous.get(a.id); return [x, y]; }));
      }
    }
    assert.ok(actors.every(actor => !actor.dash));
    return samples;
  }
  for (const count of [4, 10]) for (const pattern of ['opposed', 'cross', 'converge', 'wall']) {
    assert.deepEqual(run(count, pattern, true), run(count, pattern, false));
  }
});

test('standing and transitioning seats block the same ground lanes for walking and dashes', () => {
  const actor = createEntity({ x: 565, y: 625, radius: 17 });
  const other = createEntity({ x: 665, y: 625, radius: 17 });
  const standing = { slot: { pose: 'work', exit: { x: 665, y: 625 } } };
  const seated = { slot: { pose: 'sit', exit: { x: 665, y: 625 } } };
  for (const fields of [{ seat: seated }, { seat: standing },
    { seat: null, transition: { reservation: seated }, y: 590 }]) {
    resetMovement(actor, { x: 565, y: 625 });
    Object.assign(other, fields);
    rememberPosition(other);
    const blocked = fields.seat !== seated;
    assert.equal(dashLaneOccupied(actor, { x: 1, y: 0 }, 116, [actor, other]), blocked);
    assert.ok(startDash(actor, { x: 1, y: 0 }));
    for (let i = 0; i < 10; i++) stepDash(actor, FIXED_DT, FLOOR, [], undefined, [actor, other]);
    assert.equal(actor.dash, null);
    assert.ok(Math.hypot(actor.x - 665, actor.y - 625) >= 34 - 1e-8);
    resetMovement(actor, { x: 628, y: 625 });
    moveActor(actor, { x: 1, y: 0 }, WALK_SPEED, FIXED_DT, FLOOR, [],
      { arcade: true, actors: [actor, other] });
    assert.equal(Math.hypot(actor.x - 665, actor.y - 625) >= 34 - 1e-8, blocked);
  }
});


test('every rig falls back atomically when any part is absent', () => {
  const assets = new Map(worldManifest.assets.map(asset => [asset.id, { ...asset, image: {}, mask: Uint8Array.of(255) }]));
  const actor = createEntity({ x: 600, y: 640 });
  for (const rig of allRigs.values()) {
    assert.equal(rigTransform(rig, assets, actor).layers.length, rig.parts.length);
    for (const { assetId } of rig.parts) {
      const asset = assets.get(assetId);
      assets.delete(assetId);
      assert.equal(rigTransform(rig, assets, actor), null, assetId);
      assets.set(assetId, asset);
    }
  }
});

test('crossing work dashes advance together and preserve their standing seat reservations', () => {
  for (const count of [4, 10]) for (const reverse of [false, true]) {
    const { scene, state } = sceneFixture([], new Map(), true, allRigs);
    const residents = builtinSkins.slice(0, count).map(([id]) => ({ id }));
    scene.syncShellState({ ...state, residents, status: resident => ({ status: 'running', chatId: resident.id }) });
    resetMovement(scene.player, { x: 1075, y: 719 });
    scene.boxes = [];
    const lanes = [[541,602,718,602], [646,507,646,684], [950,660,768,660], [430,700,609,700],
      [160,382,160,552], [215,563,215,735], [278,367,278,545], [340,530,340,706],
      [1000,352,1000,529], [1080,456,1080,635], [1160,565,1160,732]];
    const actors = [...scene.companions];
    const reservations = [];
    for (const [i, actor] of actors.entries()) {
      const [x, y, entryX, entryY] = lanes[i];
      resetMovement(actor, { x, y });
      scene.updateActivity(actor);
      const entry = { x: entryX, y: entryY };
      const slot = { entry, exit: entry, seat: entry, facing: 1, pose: 'work' };
      const reservation = { item: { kind: 'collab-whiteboard' }, slot };
      reservations.push(reservation);
      actor.pendingSeat = reservation;
      actor.route = [entry];
    }
    if (reverse) scene.companions.reverse();
    scene.fixedUpdate(FIXED_DT);
    assert.ok(actors.every(actor => actor.dash?.followingWorkRoute));
    for (let i = 0; i < 600 && actors.some(actor => !actor.seat); i++) {
      scene.fixedUpdate(FIXED_DT);
      assert.ok(actors.every((actor, j) => (actor.pendingSeat || actor.seat || actor.transition?.reservation) === reservations[j]));
      for (const [j, a] of actors.entries()) for (const b of actors.slice(j + 1)) {
        assert.ok(interpolatedGap(a, b) >= -1e-8,
          JSON.stringify({ i, a: [a.id, a.x, a.y, !!a.dash], b: [b.id, b.x, b.y, !!b.dash] }));
      }
    }
    assert.ok(actors.every((actor, i) => actor.seat === reservations[i] && actor.workDashUsed));
  }
});

test('four and eleven opposing work routes clear the middle and reach their reserved destinations', () => {
  for (const count of [4, 11]) {
    const runs = [];
    for (const reverse of [false, true]) {
      const { scene, state } = sceneFixture([], new Map(), false, allRigs);
      scene.syncShellState({ ...state, residents: [...builtinSkins, ['custom-guest']].slice(0, count).map(([id]) => ({ id })),
        status: resident => ({ status: 'running', chatId: resident.id }) });
      scene.boxes = [];
      resetMovement(scene.player, { x: 1050, y: 705 });
      const actors = [...scene.companions];
      for (const [i, actor] of actors.entries()) {
        const angle = i * 2 * Math.PI / count;
        const point = radius => ({ x: 700 + radius * Math.cos(angle), y: 555 + radius * Math.sin(angle) });
        resetMovement(actor, point(116));
        scene.updateActivity(actor);
        const entry = point(-90);
        actor.pendingSeat = { item: { kind: 'collab-whiteboard' },
          slot: { entry, exit: entry, seat: entry, facing: 1, pose: 'work' } };
        actor.route = [entry];
      }
      const reservations = actors.map(actor => actor.pendingSeat);
      if (reverse) scene.companions.reverse();
      const tracks = [];
      for (let i = 0; i < 720 && actors.some(actor => !actor.seat); i++) {
        scene.fixedUpdate(FIXED_DT);
        tracks.push(actors.map(actor => [actor.x, actor.y]));
        for (const [j, a] of actors.entries()) for (const b of actors.slice(j + 1)) {
          assert.ok(interpolatedGap(a, b) >= -1e-8, JSON.stringify({ count, reverse, i, a: a.id, b: b.id }));
        }
      }
      for (const [i, actor] of actors.entries()) assert.equal(actor.seat, reservations[i],
        JSON.stringify([count, reverse, actor.id, actor.x, actor.y, actor.route[0]]));
      runs.push(tracks);
    }
    assert.deepEqual(runs[0], runs[1]);
  }
});

test('rigs share the rendered matrix for mirrored tail picking and fall back atomically', () => {
  const part = { image: {}, width: 18, height: 6, maskWidth: 3, maskHeight: 1, mask: Uint8Array.of(0, 0, 255) };
  const base = { ...part, anchorX: .5, anchorY: 1, nativeFacing: -1, recommendedHeightPx: 100 };
  const rigs = new Map();
  const assets = new Map([['tail', part], ['head', part]]);
  for (const id of ['xiaofeiyu_idle', 'protagonist_idle']) {
    assets.set(id, base);
    rigs.set(id, { baseAssetId: id, baseWidth: 100, baseHeight: 100, recommendedHeightPx: 100,
      anchorX: .5, anchorY: 1, nativeFacing: -1, parts: [
        { id: 'tail', assetId: 'tail', pivot: [80, 85], cropOffset: [80, 82], parent: 'head' },
        { id: 'head', assetId: 'head', pivot: [50, 50], cropOffset: [48, 45], parent: null },
      ] });
  }
  const { scene, state } = sceneFixture(DEFAULT_FURNITURE, assets);
  scene.context.rigs = rigs;
  scene.syncShellState({ ...state, residents: [{ id: 'default_deepseek' }] });
  const fish = scene.companions[0];
  const player = scene.player;
  const pointOn = ([a, b, c, d, e, f]) => ({ x: a * 16 + c * 3 + e, y: b * 16 + d * 3 + f });
  const pose = actor => rigTransform(scene.rigFor(actor), assets, actor);
  const rest = pointOn(pose(fish).layers[0].matrix);
  fish.rigMotion = { tail: .4 };
  const moved = pointOn(pose(fish).layers[0].matrix);
  assert.ok(spriteContains(base, pose(fish), moved));
  assert.equal(spriteContains(base, pose(fish), rest), false);
  assert.equal(scene.hit(moved), fish);
  const [fishRow] = scene.spriteRows(1).rows.filter(row => row.entity.original === fish);
  const furniture = scene.furniture.find(row => row.kind !== 'rug-rect');
  scene.renderedSprites = [fishRow, { ...fishRow, entity: { original: furniture } }];
  assert.equal(scene.hit(moved), furniture);
  for (const facing of [-1, 1]) {
    player.facing = player.visualFacing = facing;
    const transform = pose(player);
    assert.equal(Math.sign(transform.layers[0].matrix[0]), -facing);
    assert.ok(spriteContains(base, transform, pointOn(transform.layers[0].matrix)));
  }
  scene.renderedSprites = null;
  assert.equal(scene.hit(pointOn(pose(player).layers[0].matrix)), undefined);
  assets.delete('head');
  assert.equal(pose(fish), null);
  assert.equal(scene.spriteRows(1).rows.find(row => row.entity.original === fish).transform.layers, undefined);
});

test('turns stay full-width across sprite and rig poses and lift only the rendering', () => {
  const asset = { width: 100, height: 100, anchorX: .5, anchorY: 1, recommendedHeightPx: 100, image: {}, mask: Uint8Array.of(255) };
  const rig = { baseWidth: 100, baseHeight: 100, recommendedHeightPx: 100, anchorX: .5, anchorY: 1, nativeFacing: 1,
    parts: [{ id: 'torso', pivot: [50, 50], cropOffset: [0, 0], assetId: 'torso' }] };
  const assets = new Map([['torso', asset]]);
  const actor = createEntity({ state: 'happy', actionTimer: 1.25, moveBlend: 1, walkPhase: Math.PI / 2, breathPhase: Math.PI / 2 });
  assert.equal(actor.turnElapsed, TURN_DURATION);
  actor.facing = -1;
  const dt = TURN_DURATION / 60;
  stepMotion(actor, dt);
  assert.equal(actor.turnElapsed, dt);
  assert.equal(actor.previous.turnElapsed, 0);
  assert.equal(actor.lastFacing, -1);
  setFacing(actor, 1, { snapVisual: true });
  assert.equal(actor.turnElapsed, 0);
  assert.equal(actor.previous.visualFacing, 1);

  const hops = [], widths = [];
  for (let i = 0; i <= 61; i++) {
    const turn = turnEffect(actor);
    const sprite = spriteTransform(asset, actor, 0);
    const bones = rigTransform(rig, assets, actor);
    assert.ok(sprite.scaleX >= .85);
    assert.ok(bones.layers[0].matrix[0] >= .85);
    assert.ok(Math.abs(sprite.height - 4.5 - turn.hop) < 1e-12);
    assert.equal(bones.height, turn.hop);
    assert.deepEqual([actor.z, actor.vz], [0, 0]);
    assert.ok(turn.scaleX >= .88 && turn.scaleX <= 1.04);
    hops.push(turn.hop);
    widths.push(turn.scaleX);
    actor.landSquash = .12;
    rememberPosition(actor);
    stepMotion(actor, dt, () => assert.fail('render-only turn triggered landing dust'));
  }
  assert.equal(widths[0], .88);
  assert.ok(Math.max(...widths) >= 1.03);
  assert.ok(Math.max(...hops) >= 3 && Math.max(...hops) <= 5);
  assert.equal(widths.at(-1), 1);
  assert.equal(hops.at(-1), 0);
  setFacing(actor, -1, { snapVisual: true });
  stepMotion(actor, TURN_DURATION / 2);
  assert.deepEqual(turnEffect(actor, false), { hop: 0, scaleX: 1, scaleY: 1 });
  assert.equal(spriteTransform(asset, actor, 0, false).height, 0);
  assert.equal(rigTransform(rig, assets, actor, false).height, 0);
  actor.seat = { slot: { pose: 'sit' } };
  assert.equal(turnEffect(actor).hop, 0);
  assert.equal(spriteTransform({ ...asset, standee: true }, actor, 0).scaleX, 1);
  resetMovement(actor);
  assert.equal(actor.turnElapsed, TURN_DURATION);
  assert.equal(actor.previous.turnElapsed, TURN_DURATION);
  const [rootX, rootY] = rigTransform(rig, assets, { ...actor, intimacyLean: .12 }).layers[0].matrix;
  assert.ok(Math.abs(Math.atan2(rootY, rootX) + Math.PI - .12) < 1e-12);
});

test('sprite picking reverses the rendered order and uses the interpolated turn, jump and squash', () => {
  const asset = { image: {}, anchorX: .2, anchorY: .75, width: 100, height: 100,
    nativeFacing: -1, recommendedHeightPx: 100, maskWidth: 2, maskHeight: 1, mask: new Uint8Array([255, 0]) };
  const { scene, state } = sceneFixture(DEFAULT_FURNITURE, new Map([
    ['living_room_floor_topdown', { image: {} }], ['xiaofeiyu_idle', asset], ['claude_idle', asset],
  ]));
  scene.syncShellState({ ...state, residents: builtinSkins.slice(0, 2).map(([companionId]) => ({ id: companionId, companionId })) });
  const [behind, front] = scene.companions;
  for (const actor of scene.companions) {
    Object.assign(actor, { x: 530, y: 590, z: 16, visualFacing: .35, facing: 1,
      walkPhase: 1, moveBlend: .8, lean: .07, landSquash: .1, breathPhase: .3 });
    rememberPosition(actor);
    setFacing(actor, -1);
    Object.assign(actor, { x: 549, z: 24, turnElapsed: TURN_DURATION, visualFacing: .15 });
  }
  const ctx = new Proxy({ canvas: { width: 1376, height: 768 }, globalAlpha: 1 }, {
    get(target, key) { return target[key] ?? (() => {}); },
  });
  ctx.measureText = () => ({ width: 45 });
  scene.render(ctx, .5);
  const [first, last] = scene.renderedSprites.filter(row => row.entity.resident);
  assert.equal(first.entity.original, behind);
  assert.equal(last.entity.original, front);
  assert.equal(last.entity.x, 539.5);
  assert.ok(last.transform.scaleX >= .85);
  assert.equal(last.entity.turnElapsed, TURN_DURATION / 2);
  assert.equal(last.transform.height, 24 + Math.sin(1) * .8 * 4.5);
  const point = (transform, u) => {
    const { x, y, rotation, scaleX, scaleY, box } = transform;
    const dx = (box.x + box.width * u) * scaleX;
    const dy = (box.y + 30) * scaleY;
    return { x: x + dx * Math.cos(rotation) - dy * Math.sin(rotation),
      y: y + dx * Math.sin(rotation) + dy * Math.cos(rotation) };
  };
  assert.equal(scene.hit(point(last.transform, .2)), front);
  assert.equal(scene.hit(point(last.transform, .7)), undefined);
  scene.context.motion = false;
  front.facing = -1;
  scene.render(ctx, 1);
  const still = scene.renderedSprites.find(row => row.entity.original === front).transform;
  assert.deepEqual([still.scaleX, still.rotation, still.height], [1, 0, 0]);
  assert.equal(scene.hit(point(still, .45)), front);
  assert.equal(spriteTransform({ ...asset, standee: true }, front, 0).scaleX, 1);

  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  front.seat = { item: sofa, slot: furnitureSlots(sofa)[0] };
  assert.equal(scene.spriteFor(front), asset, 'a pending sit image uses its own idle image');
  for (const nativeFacing of [-1, 1]) for (const facing of [-1, 1]) {
    const seated = { ...asset, nativeFacing, anchorX: .67, anchorY: .82 };
    const transform = spriteTransform(seated, { ...front, facing }, 0, false);
    assert.equal(transform.scaleX, nativeFacing * facing);
    assert.deepEqual([transform.x, transform.y], [front.x, front.y], 'mirroring keeps the cushion anchor fixed');
    assert.equal(spriteContains(seated, transform, point(transform, .2)), true);
  }
});

test('8 and 10 companions have clear, reachable, non-overlapping spawns', () => {
  const residents = builtinSkins.map(([companionId]) => ({ id: companionId, companionId }));
  const wall = [353, 449, 545, 641, 737].map((y, i) => ({
    kind: 'desk-standard', id: 'barrier-' + i, x: 765, y, flipX: false,
  }));
  // The radius-expanded desk footprints form a wall across the floor.
  const items = [DEFAULT_FURNITURE.find(item => item.kind === 'host-pc'), ...wall];
  for (const layout of [DEFAULT_FURNITURE, items]) {
    const { scene, state } = sceneFixture(layout);
    let previous = [];
    for (const count of [8, 10]) {
      scene.syncShellState({ ...state, residents: residents.slice(0, count) });
      assert.equal(scene.companions.length, count);
      const doors = scene.furniture.flatMap(item => furnitureSlots(item).map(slot => slot.entry));
      for (const [index, actor] of scene.companions.entries()) {
        assert.equal(isWalkable(actor, actor.radius, FLOOR, scene.boxes), true);
        assert.deepEqual(findPath(scene.player, actor, actor.radius, FLOOR, scene.boxes).at(-1), { x: actor.x, y: actor.y });
        assert.ok([...scene.actors.slice(0, index + 1), ...doors].every(other =>
          Math.hypot(actor.x - other.x, actor.y - other.y) >= actor.radius + (other.radius ?? 17)));
      }
      assert.deepEqual(scene.companions.slice(0, previous.length).map(({ x, y }) => ({ x, y })), previous);
      previous = scene.companions.map(({ x, y }) => ({ x, y }));
    }
  }
});

test('the saved narrow-door layout supports an exact clear route in both directions for all 10 companions', async t => {
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-2d-door-')) });
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + await hub.listen();
  const items = [{ id: 'host_pc', kind: 'host-pc', x: 606, y: 561 },
    ...[[483, 625], [483, 688], [483, 751], [729, 625], [729, 725]].map(([x, y], index) =>
      ({ id: 'desk-' + index, kind: 'desk-standard', x, y }))];
  const saved = await fetch(base + '/api/world/layout', { method: 'PUT',
    headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId: 'default', room2d: { version: 2, items }, expectedRev: 0 }) });
  assert.equal(saved.status, 200);
  const { room2d } = await saved.json();
  const { scene, state } = sceneFixture(room2d.items);
  const residents = builtinSkins.map(([companionId]) => ({ id: companionId, companionId }));
  scene.syncShellState({ ...state, room2d, residents });
  assert.equal(scene.companions.length, 10);
  assert.ok(scene.companions.some(actor => actor.x > 850), 'spawns extend through the doorway');
  for (const [i, actor] of scene.companions.entries()) {
    assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes));
    for (const [from, to] of [[scene.player, actor], [actor, scene.player]]) {
      const route = findPath(from, to, actor.radius, FLOOR, scene.boxes);
      assert.deepEqual(route.at(-1), { x: to.x, y: to.y }, actor.id);
      assert.ok(route.every((point, index) =>
        clearSegment(route[index - 1] || from, point, actor.radius, FLOOR, scene.boxes)), actor.id);
    }
    assert.ok(scene.actors.slice(0, i + 1).every(other =>
      Math.hypot(actor.x - other.x, actor.y - other.y) >= actor.radius + other.radius));
  }
  const outside = { x: 462, y: 543 };
  const { scene: playerScene } = sceneFixture(room2d.items);
  for (const [from, to] of [[outside, PLAYER_SPAWN], [PLAYER_SPAWN, outside]]) {
    const route = findPath(from, to, PLAYER_RADIUS, FLOOR, scene.boxes);
    assert.deepEqual(route.at(-1), to);
    assert.ok(route.some(point => point.y === 646.5), 'the route traverses the exact doorway centerline');
    assert.ok(route.every((point, index) =>
      clearSegment(route[index - 1] || from, point, PLAYER_RADIUS, FLOOR, scene.boxes)));

    resetMovement(playerScene.player, from);
    playerScene.walkTo(to);
    for (let frame = 0; frame < 360 && playerScene.player.route.length; frame++) {
      playerScene.stepPlayer(1 / 60);
    }
    assert.deepEqual({ x: playerScene.player.x, y: playerScene.player.y }, to);
  }
});

test('a cramped legal layout queues companions and admits them in order when space opens', async t => {
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-2d-waiting-')) });
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + await hub.listen();
  const items = [{ id: 'host_pc', kind: 'host-pc', x: 606, y: 561 },
    ...[490, 722].flatMap(x => [625, 688, 751].map(y =>
      ({ id: `desk-${x}-${y}`, kind: 'desk-standard', x, y })))];
  const save = async (items, expectedRev) => {
    const saved = await fetch(base + '/api/world/layout', { method: 'PUT',
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: 'default', room2d: { version: 2, items }, expectedRev }) });
    assert.equal(saved.status, 200);
    return (await saved.json()).room2d;
  };
  const room2d = await save(items, 0);
  const { scene, state } = sceneFixture(room2d.items);
  const toasts = [];
  scene.context.toast = message => toasts.push(message);
  const residents = builtinSkins.map(([companionId]) => ({ id: companionId, companionId }));
  scene.syncShellState({ ...state, room2d, residents });
  const entered = scene.companions.map(actor => actor.id);
  const waiting = scene.waitingCompanions.map(resident => resident.id);
  assert.ok(entered.length > 0 && waiting.length > 0);
  assert.deepEqual([...entered, ...waiting], residents.map(resident => resident.id));
  assert.match(toasts.at(-1), new RegExp(waiting.length + ' 位伙伴在门外候场'));
  const assertSeparate = () => {
    const actors = scene.actors;
    for (const [index, actor] of actors.entries()) {
      assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes));
      assert.ok(actors.slice(0, index).every(other =>
        Math.hypot(actor.x - other.x, actor.y - other.y) >= actor.radius + other.radius));
    }
  };
  assertSeparate();
  const positions = () => scene.actors.map(({ x, y }) => ({ x, y }));
  const initial = positions();
  for (let i = 0; i < 300; i++) scene.fixedUpdate(FIXED_DT);
  assert.deepEqual(positions(), initial, 'stationary actors are never displaced by admissions');
  assert.deepEqual(scene.waitingCompanions.map(resident => resident.id), waiting);

  const opened = await save(items.filter(item => item.id !== 'desk-722-688'), room2d.rev);
  scene.syncShellState({ ...state, room2d: opened, residents });
  assert.deepEqual(scene.waitingCompanions, []);
  assert.deepEqual(scene.companions.map(actor => actor.id), [...entered, ...waiting]);
  assert.deepEqual(positions().slice(0, initial.length), initial);
  assertSeparate();
});

test('seat reservations walk, hop, release on layout updates and mirror with the furniture', () => {
  const { scene, state } = sceneFixture();
  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  const p = scene.player;
  assert.ok(scene.sit(sofa));
  const { slot } = p.pendingSeat;
  assert.ok(Math.hypot(p.x - slot.entry.x, p.y - slot.entry.y) > 100);
  assert.equal(p.z, 0);
  for (let i = 0; i < 180 && !p.transition; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(p.transition?.entering);
  assert.deepEqual({ x: p.x, y: p.y }, slot.entry);
  scene.fixedUpdate(FIXED_DT);
  assert.ok(p.z > 0);
  assert.equal(p.previous.z, 0);
  for (let i = 0; i < 14; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(p.state, 'sit');
  assert.deepEqual({ x: p.x, y: p.y }, slot.seat);
  assert.ok(scene.sit(sofa));
  assert.equal(p.transition.entering, false);
  for (let i = 0; i < 14; i++) scene.fixedUpdate(FIXED_DT);
  assert.deepEqual({ x: p.x, y: p.y }, slot.exit);
  assert.ok(scene.sit(sofa));
  scene.syncShellState({ ...state, room2d: { version: 2, items: DEFAULT_FURNITURE.filter(row => row.id !== sofa.id) } });
  assert.ok(!p.pendingSeat && !p.seat && !p.transition && !p.route.length);
  assert.ok(isWalkable(p, p.radius, FLOOR, scene.boxes));

  const obstruction = { id: 'blocking-desk', kind: 'desk-standard', x: p.x, y: p.y + 23 };
  scene.syncShellState({ ...state, room2d: { version: 2, items: [...scene.furniture, obstruction] } });
  assert.ok(p.recoveryFadeUntil > scene.time && isWalkable(p, p.radius, FLOOR, scene.boxes));
  assert.deepEqual([p.previous.x, p.previous.y], [p.x, p.y]);
  for (let i = 0; i < 30; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(p.recoveryOffset, null);

  const holo = { kind: 'desk-holo', x: 630, y: 600 };
  const flipped = { ...holo, flipX: true };
  const a = furnitureBox(holo);
  const b = furnitureBox(flipped);
  assert.equal(a.left + b.right, 2 * holo.x);
  assert.deepEqual(furnitureSlots(flipped).map(slot => [slot.slotIndex, slot.facing]), [[0, -1]]);
});

test('keyboard sprint honors bound Shift, jump honors reduced motion, and rugs pass through in roam', () => {
  const rug = { kind: 'rug-rect', id: 'rug', x: 606, y: 650, flipX: true };
  const asset = { anchorX: .25, anchorY: .5, width: 120, height: 100,
    recommendedHeightPx: 100, maskWidth: 2, maskHeight: 1, mask: new Uint8Array([255, 0]) };
  const { scene, keys, state } = sceneFixture([...DEFAULT_FURNITURE, rug], new Map([['rug_rect', asset]]), false);
  const p = scene.player;
  assert.equal(scene.handleKeyDown({ code: 'KeyD' }), true);
  assert.equal(scene.handleKeyDown({ code: 'KeyS' }), false);
  assert.equal(scene.handleKeyDown({ code: 'ShiftRight' }), false);
  for (const [code, axis, direction] of [
    ['ArrowUp', 'y', -1], ['ArrowDown', 'y', 1], ['ArrowLeft', 'x', -1], ['ArrowRight', 'x', 1],
  ]) {
    resetMovement(p, { x: 570, y: 650 });
    const start = p[axis];
    assert.equal(scene.handleKeyDown({ code }), true);
    keys.add(code);
    scene.fixedUpdate(FIXED_DT);
    assert.ok((p[axis] - start) * direction > 0, code + ' moves in the expected direction');
    keys.clear();
  }
  keys.add('ArrowRight');
  keys.add('ShiftRight');
  for (let i = 0; i < 12; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(p.vx, WALK_SPEED);
  keys.delete('ShiftRight');
  keys.add('ShiftLeft');
  for (let i = 0; i < 12; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(p.vx, RUN_SPEED);
  scene.syncShellState({ ...state, keybinds: bindKeyAction(DEFAULT_KEYBINDS, 'jump', 'ShiftLeft').keybinds });
  for (let i = 0; i < 12; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(p.vx, WALK_SPEED);
  scene.handleKeyDown({ code: 'ShiftLeft' });
  scene.fixedUpdate(FIXED_DT);
  assert.equal(p.z, 0);
  assert.equal(scene.hit({ x: 625, y: 631 }), undefined);
  scene.syncShellState({ ...state, mode: 'build' });
  assert.equal(scene.hit({ x: 625, y: 631 }).id, rug.id);
  assert.equal(scene.hit({ x: 560, y: 631 }), undefined);

  const animated = sceneFixture().scene;
  assert.equal(animated.handleKeyDown({ code: 'KeyC', repeat: false }), true);
  animated.fixedUpdate(FIXED_DT);
  assert.ok(animated.player.z > 0);
  for (let i = 0; i < 40; i++) animated.fixedUpdate(FIXED_DT);
  animated.handleKeyDown({ code: 'KeyC', repeat: true });
  animated.fixedUpdate(FIXED_DT);
  assert.equal(animated.player.z, 0);
});


test('default 2D furniture has clear spawn and approach points, including rear seats near the wall', () => {
  assert.equal(DEFAULT_FURNITURE.length, 11);
  assert.equal(Object.keys(FURNITURE_2D).length, 14);
  assert.ok(hasReachableHost(DEFAULT_FURNITURE));
  const boxes = DEFAULT_FURNITURE.map(furnitureBox).filter(Boolean);
  assert.ok(isWalkable(PLAYER_SPAWN, 18, FLOOR, boxes));
  for (const item of DEFAULT_FURNITURE) {
    assert.ok(validPlacement(item, DEFAULT_FURNITURE), item.kind);
    const other = DEFAULT_FURNITURE.filter(row => row !== item).map(furnitureBox).filter(Boolean);
    for (const slot of furnitureSlots(item)) {
      assert.deepEqual(findPath(PLAYER_SPAWN, slot.entry, 18, FLOOR, boxes).at(-1), slot.entry);
      assert.ok(clearSeatHop(slot, 18, other));
    }
  }
  const legacy = roomFurniture({ positions: { lounge_sofa: { x: 720, y: 410 } } });
  assert.equal(legacy.find(row => row.id === 'lounge_sofa').x, 720);
  const sofa = { id: 'sofa-wall', kind: 'lounge-sofa', x: 765, y: 367, flipX: true };
  const table = { id: 'table', kind: 'collab-roundtable', x: 1080, y: 690 };
  const { scene } = sceneFixture([DEFAULT_FURNITURE.find(row => row.kind === 'host-pc'), sofa, table]);
  assert.ok(scene.requestSeat(scene.player, scene.furniture.find(row => row.id === sofa.id)));
  const slot = scene.player.pendingSeat.slot;
  assert.ok(slot.seat.y < FLOOR.top + scene.player.radius);
  assert.ok(isWalkable(slot.entry, scene.player.radius, FLOOR, scene.boxes));
  for (const [i, chair] of furnitureSlots(table).entries()) {
    const depth = scene.depth({ seat: { item: table, slot: chair }, y: chair.seat.y, z: 45 });
    assert.equal(depth, table.y + (i < 2 ? -1 : 1));
  }
  const screen = { ...DEFAULT_FURNITURE.find(row => row.kind === 'collab-tex-screen'), id: 'my-screen' };
  assert.equal(texFurniture({ version: 2, items: [screen] }, screen.id), screen);
  assert.equal(texFurniture({ version: 2, items: [] }, screen.id), undefined);
});

test('placement previews stay independent from refresh and allow snapped and free drag positions', () => {
  const { scene, state } = sceneFixture();
  const item = scene.furniture.find(row => row.kind === 'potted-tree');
  scene.syncShellState({ ...state, mode: 'build' });
  const before = { x: item.x, y: item.y };
  const snap = scene.previewPlacement(item, { x: 862, y: 642 }, true);
  assert.ok(snap.valid);
  assert.deepEqual([snap.item.x, snap.item.y], [864, 640]);
  scene.syncShellState({ ...state, mode: 'build', dragging: true,
    room2d: { version: 2, items: DEFAULT_FURNITURE.map(row => row.id === item.id ? { ...row, x: 1290 } : row) } });
  assert.deepEqual({ x: item.x, y: item.y }, before);
  assert.equal(scene.furniture.find(row => row.id === item.id).x, 1290);
  assert.equal(scene.displayFurniture().find(row => row.id === item.id), snap.item);
  const free = scene.previewPlacement(item, { x: 862, y: 642 }, false);
  assert.deepEqual([free.item.x, free.item.y], [862, 642]);
  assert.equal(scene.previewPlacement(item, PLAYER_SPAWN, false).valid, false);
  assert.equal(scene.previewPlacement(item, DEFAULT_FURNITURE.find(row => row.kind === 'host-pc'), false).valid, false);
});

function draftStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key) };
}

test('layout history, failures, old backends and retries preserve a reloadable independent draft', async () => {
  const storage = draftStorage();
  const pc = DEFAULT_FURNITURE.find(row => row.kind === 'host-pc');
  const sofa = DEFAULT_FURNITURE.find(row => row.kind === 'lounge-sofa');
  const base = { version: 2, rev: 4, items: [pc, sofa] };
  const flipped = { ...sofa, flipX: true };
  const preset = { id: 'added-rug', kind: 'rug-rect', x: 670, y: 590, flipX: true };
  let mode = 'old';
  const studio = createLayoutDrafts({ storage, tabId: 'restore-tab', changed() {}, async send(snapshot) {
    if (mode === 'old') return { room2d: { positions: {} } };
    if (mode === 'fail') throw new Error('offline');
    return { room2d: { ...snapshot.room2d, rev: snapshot.expectedRev + 1 } };
  } });
  studio.receive('default', base);
  studio.edit('default', [pc, flipped, preset]);
  assert.equal(studio.history('default', 'undo'), true);
  assert.deepEqual(studio.current('default').items, base.items);
  assert.equal(studio.history('default', 'redo'), true);
  await studio.flush('default');
  assert.match(studio.status('default').failure.message, /主服务按计划重启/);
  studio.receive('default', base);
  assert.deepEqual(studio.current('default').items, [pc, flipped, preset]);

  const restored = createLayoutDrafts({ storage, tabId: 'restore-tab', changed() {}, async send(snapshot) {
    assert.equal(snapshot.expectedRev, 4);
    return { room2d: { ...snapshot.room2d, rev: 5 } };
  } });
  restored.receive('default', base);
  restored.receive('elsewhere', { positions: {} });
  assert.deepEqual(restored.current('default').items, [pc, flipped, preset]);
  assert.equal(restored.current('elsewhere').version, undefined);
  mode = 'fail';
  await studio.flush('default', true);
  assert.equal(studio.status('default').failure.message, 'offline');
  await restored.flush('default', true);
  assert.equal(restored.current('default').rev, 5);
  assert.equal(restored.status('default').draft, null);
});

test('a room-wide legacy draft migrates only after storage succeeds and is ready to retry after reload', async () => {
  const storage = draftStorage();
  const oldKey = 'starport-world-2d-draft:default';
  const tabKey = oldKey + ':owner';
  const pc = DEFAULT_FURNITURE.find(item => item.kind === 'host-pc');
  const accepted = { version: 2, rev: 1, items: [pc] };
  const items = [{ ...pc, x: pc.x + 20 }];
  const raw = JSON.stringify({ expectedRev: 1, base: [pc], items });
  storage.setItem(oldKey, raw);
  const make = (storage, tabId = 'owner') => createLayoutDrafts({ storage, tabId, changed() {}, async send(snapshot) {
    assert.deepEqual(snapshot, { roomId: 'default', expectedRev: 1, room2d: { version: 2, items } });
    return { room2d: { version: 2, rev: 2, items } };
  } });

  make({ ...storage, setItem() { throw new Error('Storage quota'); } }).receive('default', accepted);
  assert.equal(storage.getItem(oldKey), raw);
  assert.equal(storage.getItem(tabKey), null);

  const first = make(storage);
  first.receive('default', accepted);
  assert.equal(storage.getItem(tabKey), raw);
  assert.equal(storage.getItem(oldKey), null);
  assert.deepEqual(first.current('default').items, items);
  const duplicate = make(storage, 'other');
  duplicate.receive('default', accepted);
  assert.equal(duplicate.status('default').failure, null);

  const reloaded = make(storage);
  reloaded.receive('default', accepted);
  assert.ok(reloaded.status('default').failure);
  await reloaded.flush('default', true);
  assert.equal(reloaded.status('default').failure, null);
  assert.equal(storage.getItem(tabKey), null);
  assert.equal(reloaded.current('default').rev, 2);
});

test('409 retry reapplies local edits while retaining concurrent furniture and in-flight changes', async () => {
  const storage = draftStorage();
  const pc = DEFAULT_FURNITURE.find(row => row.kind === 'host-pc');
  const sofa = DEFAULT_FURNITURE.find(row => row.kind === 'lounge-sofa');
  const base = { version: 2, rev: 1, items: [pc, sofa] };
  const remoteLamp = { id: 'remote-lamp', kind: 'floor-lamp', x: 902, y: 422, flipX: false };
  const remoteSofa = { ...sofa, x: 835 };
  const remote = { version: 2, rev: 2, items: [pc, remoteSofa, remoteLamp] };
  const calls = [];
  let resolveSecond;
  const model = createLayoutDrafts({ storage, changed() {}, async send(snapshot) {
    calls.push(snapshot);
    if (calls.length === 1) throw Object.assign(new Error('conflict'), { status: 409, data: { room2d: remote } });
    if (calls.length === 2) await new Promise(resolve => { resolveSecond = resolve; });
    return { room2d: { ...snapshot.room2d, rev: snapshot.expectedRev + 1 } };
  } });
  model.receive('room', base);
  model.edit('room', [pc, { ...sofa, flipX: true }]);
  await model.flush('room');
  assert.equal(model.status('room').failure.status, 409);
  assert.equal(model.current('room').items[1].x, sofa.x);
  const saving = model.flush('room', true);
  assert.deepEqual(calls[1].room2d.items, [pc, { ...remoteSofa, flipX: true }, remoteLamp]);
  model.edit('room', model.current('room').items.filter(item => item.id !== sofa.id));
  resolveSecond();
  await saving;
  assert.equal(calls[2].expectedRev, 3);
  assert.deepEqual(model.current('room').items, [pc, remoteLamp]);
  assert.equal(model.current('room').rev, 4);
});

test('workflow work uses visible conversations and teams share the correct number of seats with stable reservations', () => {
  const chats = [{ id: 'a', group_id: 'room-a' }, { id: 'b', group_id: 'room-b' }];
  const runs = chats.map(chat => ({ id: 'run-' + chat.id, chatId: chat.id,
    steps: [{ companionId: 'qa-claude', started: 5, queued: chat.id === 'a' }] }));
  assert.deepEqual(sceneWorkflowSteps(chats, runs, 'qa-claude'),
    [{ companionId: 'qa-claude', started: 5, queued: true, runId: 'run-a', parentChatId: 'a', teamKey: 'a' },
     { companionId: 'qa-claude', started: 5, queued: false, runId: 'run-b', parentChatId: 'b', teamKey: 'b' }]);
  assert.deepEqual(sceneWorkflowSteps(chats.map(chat => ({ ...chat, world_visible: 0 })), runs, 'qa-claude'), []);

  const { scene, state } = sceneFixture();
  const statuses = new Map();
  const residents = ['deepseek', 'claude', 'codex', 'antigravity'].map(provider => ({ id: provider, provider, name: provider }));
  const assign = (id, status, runId = 'discussion') => statuses.set(id, { status, runId });
  const sync = () => scene.syncShellState({ ...state, residents, status: resident => statuses.get(resident.id) });
  assign('deepseek', 'running');
  assign('claude', 'running');
  assign('codex', 'editingFiles', 'files');
  assign('antigravity', 'queued');
  sync();
  const run = seconds => { for (let i = 0; i < seconds * 60; i++) scene.fixedUpdate(FIXED_DT); };
  run(6);
  const get = id => scene.companions.find(actor => actor.id === id);
  assert.equal(get('deepseek').seat.item.kind, 'collab-whiteboard');
  assert.equal(get('claude').seat.item.id, get('deepseek').seat.item.id);
  assert.notEqual(get('claude').seat.slot.slotIndex, get('deepseek').seat.slot.slotIndex);
  assert.equal(get('codex').seat.item.kind, 'desk-holo');
  assert.equal(get('codex').state, 'sit');
  assert.ok(get('antigravity').waitPoint);
  assert.equal(get('antigravity').seat, undefined);
  const savedSeat = get('claude').seat;
  statuses.delete('claude');
  sync();
  run(.5);
  assert.equal(get('claude').seat, savedSeat);
  assign('claude', 'running');
  sync();
  run(.5);
  assert.equal(get('claude').seat, savedSeat);

  assign('antigravity', 'running');
  sync();
  run(8);
  for (const id of ['deepseek', 'claude', 'antigravity']) assert.equal(get(id).seat.item.kind, 'collab-roundtable');
  const actor = get('claude');
  assign('claude', 'awaiting-approval');
  sync();
  run(1 / 60);
  assert.equal(actor.activity.type, 'awaiting-approval');
  assert.ok(actor.transition?.pushExit);
  run(.5);
  assert.ok(!actor.seat && !actor.pendingSeat && !actor.transition && !actor.route.length);
  assert.equal(actor.vx, 0);
  assert.equal(actor.facing, Math.sign(scene.player.x - actor.x));
});

test('leisure uses shared seats, music stops and nearby idle partners can exchange a static bubble', t => {
  t.mock.method(Math, 'random', () => .1);
  const { scene, state } = sceneFixture();
  const residents = ['deepseek', 'claude', 'antigravity'].map(provider => ({ id: provider, provider, name: provider }));
  scene.syncShellState({ ...state, residents });
  const [listener, neighbor, friend] = scene.companions;
  scene.context.musicPlaying = () => true;
  listener.mood.value = 'idle';
  listener.nextAction = 0;
  scene.fixedUpdate(FIXED_DT);
  assert.equal(listener.pendingSeat.item.kind, 'music-speaker');
  for (let i = 0; i < 330 && !scene.effects.effects.some(fx => fx.listener === listener); i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(listener.seat && listener.musicListening);
  assert.ok(scene.effects.effects.some(fx => fx.listener === listener));
  const nextNoteAt = listener.musicNoteAt;
  scene.context.musicPlaying = () => false;
  for (let i = 0; i < 160; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(listener.seat);
  assert.equal(listener.musicListening, false);
  assert.equal(scene.roomBond.musicPhase(listener), null);
  assert.equal(listener.musicNoteAt, nextNoteAt);
  assert.ok(!scene.effects.effects.some(fx => fx.listener === listener));
  scene.tease(listener, 'tease');
  assert.equal(listener.intimacy?.gesture, 'flinch');
  assert.ok(!scene.effects.effects.some(fx => fx.text === '♪' || fx.text === '♫'));
  for (let i = 0; i < 46; i++) scene.fixedUpdate(FIXED_DT);
  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  assert.ok(scene.requestSeat(scene.player, sofa));
  assert.ok(scene.requestSeat(neighbor, sofa));
  assert.notEqual(scene.player.pendingSeat.slot.slotIndex, neighbor.pendingSeat.slot.slotIndex);
  assert.equal(scene.requestSeat(friend, sofa), false);
  scene.releaseSeat(neighbor);
  scene.releaseSeat(listener);
  Object.assign(listener, { x: 640, y: 670, actionTimer: 0 });
  Object.assign(friend, { x: 705, y: 670, actionTimer: 0 });
  Object.assign(neighbor, { x: 405, y: 716, actionTimer: 0 });
  scene.time = scene.socialAt;
  scene.socialize();
  assert.equal(listener.social.text, '…');
  assert.equal(friend.social.text, '♡');
  assert.deepEqual([listener.facing, friend.facing], [1, -1]);
});

test('leisure takes a break after leaving a sofa or standing slot, even if the sofa exit was blocked', t => {
  t.mock.method(Math, 'random', () => .1);
  for (const [kind, blocked] of [['lounge-sofa', false], ['lounge-sofa', true], ['bookshelf', false]]) {
    const { scene, state } = sceneFixture();
    scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }] });
    const [actor] = scene.companions;
    const item = scene.furniture.find(row => row.kind === kind);
    const slot = furnitureSlots(item)[0];
    resetMovement(actor, slot.seat);
    actor.seat = { item, slot };
    actor.nextAction = 0;
    if (blocked) resetMovement(scene.player, slot.exit);
    let frames = 0;
    for (; (actor.seat || actor.transition) && frames < 90; frames++) scene.fixedUpdate(FIXED_DT);
    assert.ok(!actor.seat && !actor.transition && !actor.pendingSeat);
    if (kind === 'bookshelf') assert.equal(frames, 1);
    if (blocked) assert.ok(frames > 15);
    const landedAt = scene.time;
    for (let frame = 0; frame < 90; frame++) {
      scene.fixedUpdate(FIXED_DT);
      assert.ok(!actor.seat && !actor.transition && !actor.pendingSeat);
    }
    assert.equal(scene.requestSeat(actor, item), false);
    for (let frame = 0; frame < 160; frame++) {
      scene.fixedUpdate(FIXED_DT);
      assert.notEqual((actor.seat || actor.transition?.reservation || actor.pendingSeat)?.item, item);
    }
    scene.time = landedAt + 29;
    if (actor.seat) scene.releaseSeat(actor);
    assert.ok(scene.requestSeat(actor, item));
  }
});

test('idle leisure shuffles furniture and slots and walks away when every seat is occupied', t => {
  t.mock.method(Math, 'random', () => .1);
  const { scene, state } = sceneFixture();
  const residents = ['claude', 'gemini', 'chatgpt', 'grok', 'kimi'].map(name => ({ id: `default_${name}` }));
  scene.syncShellState({ ...state, residents });
  const [actor, ...neighbors] = scene.companions;
  const first = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const last = { ...first, id: 'other-sofa', x: 1065 };
  scene.furniture = [first, last];
  scene.rebuildCollision();
  resetMovement(actor, { x: first.x - 40, y: first.y + 70 });
  neighbors.forEach((neighbor, i) => resetMovement(neighbor, { x: 140 + i * 85, y: 420 }));
  actor.nextAction = 0;
  scene.stepCompanion(actor, FIXED_DT);
  assert.equal(actor.pendingSeat?.item, last);
  assert.equal(actor.pendingSeat?.slot.slotIndex, 1);

  actor.pendingSeat = null;
  actor.nextAction = 0;
  const reservations = [first, last].flatMap(item => furnitureSlots(item).map(slot => ({ item, slot })));
  for (const [i, neighbor] of neighbors.entries()) {
    neighbor.seat = reservations[i];
    resetMovement(neighbor, neighbor.seat.slot.seat);
  }
  const start = { x: actor.x, y: actor.y };
  scene.stepCompanion(actor, FIXED_DT);
  assert.equal(actor.pendingSeat, null);
  const goal = actor.route.at(-1);
  assert.ok(goal && Math.hypot(goal.x - start.x, goal.y - start.y) >= 96);
});

test('sofa departure cools down both sofas through social interruption and upcoming work can take a chair', t => {
  t.mock.method(Math, 'random', () => .1);
  const { scene, state } = sceneFixture();
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }, { id: 'default_gemini' }] });
  const [actor, friend] = scene.companions;
  const first = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const last = { ...first, id: 'other-sofa', x: 1065 };
  const desk = scene.furniture.find(item => item.kind === 'desk-scholar');
  scene.furniture = [first, last, desk];
  scene.rebuildCollision();
  friend.nextAction = Infinity;
  const slot = furnitureSlots(first)[0];
  resetMovement(actor, slot.seat);
  actor.seat = { item: first, slot };
  actor.nextAction = 0;
  for (let frame = 0; actor.seat && frame < 90; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(!actor.seat && !actor.transition);
  const landedAt = scene.time;
  assert.equal(actor.sitCooldownUntil, landedAt + 28);
  resetMovement(friend, { x: actor.x + 54, y: actor.y + 26 });
  scene.socialAt = scene.time;
  scene.socialize();
  assert.ok(actor.actionTimer > 0);
  for (let i = 0; i < 280; i++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(!actor.seat && !actor.transition && !actor.pendingSeat);
  }
  assert.ok(Math.hypot(actor.x - slot.exit.x, actor.y - slot.exit.y) >= 96);
  assert.equal(scene.requestSeat(actor, last, { randomSlot: true }), false);
  actor.status = { editingFiles: true, runId: 'work' };
  scene.fixedUpdate(FIXED_DT);
  assert.equal(actor.pendingSeat?.item, desk);
  assert.ok(scene.time < landedAt + 28);
});

test('successive editing runs reuse the compatible work chair without any departure frame', () => {
  const { scene, state } = sceneFixture();
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }],
    status: () => ({ editingFiles: true, runId: 'a' }) });
  const [actor] = scene.companions;
  const desk = scene.furniture.find(item => item.kind === 'desk-holo');
  const slot = furnitureSlots(desk)[0];
  resetMovement(actor, slot.exit);
  for (let i = 0; !actor.seat && i < 100; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(actor.seat?.item, desk);
  const reservation = actor.seat;
  for (const runId of ['b', 'c', 'd']) {
    actor.status = { editingFiles: true, runId };
    for (let i = 0; i < 60; i++) {
      scene.fixedUpdate(FIXED_DT);
      assert.equal(actor.seat, reservation);
      assert.ok(!actor.transition && !actor.pendingSeat && !actor.dash);
      assert.equal(actor.activity.runId, runId);
      assert.deepEqual({ x: actor.x, y: actor.y }, slot.seat);
    }
  }
});

test('work immediately reclaims the only free desk after asking, approval, or queuing', () => {
  for (const status of ['asking', 'awaiting-approval', 'queued']) for (const runId of ['a', 'b']) {
    const { scene, state } = sceneFixture();
    const desk = scene.furniture.find(item => item.kind === 'desk-holo');
    const teamKey = 'team';
    scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }],
      status: () => ({ editingFiles: true, teamKey, runId: 'a' }) });
    const [actor] = scene.companions;
    scene.furniture = [desk];
    scene.rebuildCollision();
    resetMovement(actor, furnitureSlots(desk)[0].exit);
    for (let frame = 0; !actor.seat && frame < 100; frame++) scene.fixedUpdate(FIXED_DT);
    assert.equal(actor.seat?.item, desk);
    actor.status = { status, teamKey, runId: 'a' };
    for (let frame = 0; frame < 45; frame++) scene.fixedUpdate(FIXED_DT);
    assert.ok(!actor.seat && !actor.transition && !actor.pendingSeat, status);
    assert.ok(actor.sitCooldownUntil > scene.time + 27, status);

    actor.status = { editingFiles: true, teamKey, runId };
    scene.fixedUpdate(FIXED_DT);
    const label = status + ' to editingFiles (' + runId + ')';
    assert.equal((actor.pendingSeat ?? actor.transition?.reservation ?? actor.seat)?.item, desk, label);
    for (let frame = 0; !actor.seat && frame < 100; frame++) scene.fixedUpdate(FIXED_DT);
    assert.equal(actor.seat?.item, desk, label);
    assert.equal(actor.activity.runId, runId);
  }
});

test('a social interruption on the first leisure step resumes the walk away from the sofa', t => {
  t.mock.method(Math, 'random', () => .9);
  const { scene, state } = sceneFixture(roomFurniture({ positions: {} }));
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }, { id: 'default_gemini' }] });
  const [actor, friend] = scene.companions;
  const item = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const slot = furnitureSlots(item)[0];
  resetMovement(actor, slot.seat);
  resetMovement(friend, { x: slot.exit.x + 55, y: slot.exit.y + 20 });
  actor.seat = { item, slot };
  actor.nextAction = 0;
  friend.nextAction = Infinity;
  scene.socialAt = Infinity;
  for (let frame = 0; actor.seat && frame < 90; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(!actor.seat && !actor.transition);
  scene.socialAt = actor.nextAction;
  for (let frame = 0; !actor.social && frame < 180; frame++) scene.fixedUpdate(FIXED_DT);
  const fromExit = () => Math.hypot(actor.x - slot.exit.x, actor.y - slot.exit.y);
  assert.equal(actor.actionTimer, 1.5);
  assert.equal(actor.route.length, 0);
  assert.ok(fromExit() > 0 && fromExit() < 2);

  const socialStartedAt = scene.time;
  for (let frame = 0; actor.actionTimer > 0 && frame < 100; frame++) scene.fixedUpdate(FIXED_DT);
  assert.equal(actor.actionTimer, 0);
  assert.ok(Math.abs(scene.time - socialStartedAt - 1.5) <= FIXED_DT + 1e-8);
  assert.ok(actor.route.length > 0);
  for (let frame = 0; frame < 180; frame++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(!actor.seat && !actor.transition && !actor.pendingSeat);
  }
  assert.ok(fromExit() >= 96);
  assert.equal(actor.vacatedExit, null);
  assert.ok(scene.time < actor.sitCooldownUntil);
});

test('departures from two standing fixtures keep separate reuse deadlines', () => {
  const { scene, state } = sceneFixture();
  scene.syncShellState({ ...state, residents: [{ id: 'default_claude' }] });
  const [actor] = scene.companions;
  const [first, second] = ['bookshelf', 'potted-tree'].map(kind => scene.furniture.find(item => item.kind === kind));
  for (const [time, item] of [[0, first], [5, second]]) {
    const slot = furnitureSlots(item)[0];
    scene.time = time;
    resetMovement(actor, slot.seat);
    actor.seat = { item, slot };
    scene.stand(actor);
    assert.ok(!actor.transition && !actor.seat);
  }
  assert.equal(scene.requestSeat(actor, first), false);
  assert.equal(scene.requestSeat(actor, second), false);
  scene.time = 28;
  assert.ok(scene.requestSeat(actor, first));
  scene.stand(actor);
  assert.equal(scene.requestSeat(actor, second), false);
  scene.time = 33;
  assert.ok(scene.requestSeat(actor, second));
});

test('build rejects a new partition that cuts off the current player and remote updates return them to spawn', () => {
  const host = DEFAULT_FURNITURE.find(row => row.kind === 'host-pc');
  const partition = [366, 445, 524, 603, 682, 751].map((y, i) => ({
    id: 'partition-' + i, kind: 'coffee-table', x: 990, y, flipX: false,
  }));
  const before = [host, ...partition.filter((_, i) => i !== 2)];
  const closed = [host, ...partition];
  const far = { x: 1190, y: 615 };
  assert.ok(hasReachableHost(before, far));
  assert.ok(hasReachableHost(closed, PLAYER_SPAWN));
  assert.equal(hasReachableHost(closed, far), false);
  assert.equal(placementIssue(partition[2], before, far), 'player');
  assert.equal(placementIssue({ id: 'on-spawn', kind: 'desk-standard', ...PLAYER_SPAWN }, before), 'spawn');

  const { scene, state } = sceneFixture(before);
  const messages = [];
  scene.context.toast = message => messages.push(message);
  Object.assign(scene.player, far);
  scene.syncShellState({ ...state, immersive: true, room2d: { version: 2, rev: 2, items: closed } });
  assert.deepEqual({ x: scene.player.x, y: scene.player.y }, PLAYER_SPAWN);
  assert.equal(messages.at(-1), '客厅布局已更新，已返回客厅中央');
  assert.ok(scene.player.recoveryFadeUntil > scene.time);
});

test('a rug refresh keeps the player seated and an obstructed sofa exit releases the seat', () => {
  const { scene, state } = sceneFixture();
  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  scene.sit(sofa);
  for (let i = 0; i < 260 && !scene.player.seat; i++) scene.fixedUpdate(FIXED_DT);
  const reservation = scene.player.seat;
  assert.ok(reservation);
  const position = [scene.player.x, scene.player.y];
  const rug = { id: 'fresh-rug', kind: 'rug-rect', x: 680, y: 530, flipX: false };
  const items = [...DEFAULT_FURNITURE, rug];
  scene.syncShellState({ ...state, room2d: { version: 2, rev: 1, items } });
  assert.equal(scene.player.seat, reservation);
  assert.deepEqual([scene.player.x, scene.player.y], position);

  const blocker = { id: 'exit-lamp', kind: 'floor-lamp', ...reservation.slot.exit };
  scene.syncShellState({ ...state, room2d: { version: 2, rev: 2, items: [...items, blocker] } });
  assert.equal(scene.player.seat, null);
  assert.ok(isWalkable(scene.player, scene.player.radius, FLOOR, scene.boxes));
});

test('the narrow-path retry can traverse a 23px channel missed by a coarse grid', () => {
  const floor = { top: 0, bottom: 210, leftTop: 0, leftBottom: 0, rightTop: 280, rightBottom: 280 };
  const boxes = [
    { left: 108, right: 174, top: 0, bottom: 79 },
    { left: 108, right: 174, top: 102, bottom: 210 },
  ];
  const from = { x: 55, y: 48 };
  const to = { x: 242, y: 134 };
  const path = findPath(from, to, 10, floor, boxes);
  assert.deepEqual(path.at(-1), to);
  assert.ok(path.length > 1 && path.every((point, i) => clearSegment(path[i - 1] || from, point, 10, floor, boxes)));
});

test('centerline portals cross half-pixel clearances between boxes and along floor edges', async t => {
  const floor = { top: 0, bottom: 220, leftTop: 0, leftBottom: 0, rightTop: 320, rightBottom: 320 };
  const across = [{ x: 55, y: 48 }, { x: 265, y: 150 }];
  const boxes = [
    { left: 110, right: 190, top: 0, bottom: 80.25 },
    { left: 110, right: 190, top: 116.75, bottom: 220 },
  ];
  const cases = [
    { label: 'horizontal box gap', floor, boxes, points: across },
    { label: 'vertical box gap', floor: { ...floor, bottom: 320, rightTop: 220, rightBottom: 220 },
      boxes: boxes.map(({ left, right, top, bottom }) => ({ left: top, right: bottom, top: left, bottom: right })),
      points: across.map(({ x, y }) => ({ x: y, y: x })) },
    { label: 'top floor edge', floor, boxes: [{ left: 100, right: 185, top: 36.5, bottom: 220 }],
      points: [{ x: 55, y: 100 }, { x: 265, y: 100 }] },
    { label: 'sloped floor edge', floor: { ...floor, leftBottom: .25 },
      boxes: [{ left: 36.5, right: 320, top: 80, bottom: 140 }],
      points: [{ x: 105, y: 50 }, { x: 215, y: 166 }] },
  ];
  for (const { label, floor, boxes, points: [a, b] } of cases) {
    await t.test(label, () => {
      for (const [from, to] of [[a, b], [b, a]]) {
        const path = findPath(from, to, PLAYER_RADIUS, floor, boxes);
        assert.deepEqual(path.at(-1), to);
        assert.ok(path.every((point, i) => clearSegment(path[i - 1] || from, point, PLAYER_RADIUS, floor, boxes)));
      }
    });
  }
});

test('position-only drags and history preserve remote fields and a newer revision received before the save reply', async () => {
  const pc = DEFAULT_FURNITURE.find(row => row.kind === 'host-pc');
  const sofa = DEFAULT_FURNITURE.find(row => row.kind === 'lounge-sofa');
  const rug = { id: 'remote-rug', kind: 'rug-rect', x: 788, y: 610, flipX: false };
  const remoteFlip = { ...sofa, flipX: true };
  const moved = patchFurniturePosition([pc, remoteFlip], sofa.id, { ...sofa, x: 825, y: 460 });
  assert.deepEqual(moved[1], { ...remoteFlip, x: 825, y: 460 });
  const calls = [];
  let finish;
  const model = createLayoutDrafts({ storage: draftStorage(), changed() {}, async send(snapshot) {
    calls.push(snapshot);
    if (calls.length === 1) await new Promise(resolve => { finish = resolve; });
    return { room2d: { ...snapshot.room2d, rev: snapshot.expectedRev + 1 } };
  } });
  model.receive('room', { version: 2, rev: 1, items: [pc, remoteFlip] });
  model.edit('room', moved);
  const waiting = model.flush('room');
  model.receive('room', { version: 2, rev: 3, items: [...moved, rug] });
  finish();
  await waiting;
  assert.equal(model.current('room').rev, 3);
  assert.ok(model.history('room', 'undo'));
  assert.deepEqual(model.current('room').items, [pc, remoteFlip, rug]);
  assert.ok(model.history('room', 'redo'));
  assert.deepEqual(model.current('room').items, [...moved, rug]);
  await model.flush('room');
  assert.equal(calls.at(-1).expectedRev, 3);
});

test('window draft keys survive same-tab reload and isolate duplicated tabs', async () => {
  const held = new Set();
  const locks = { async request(name, _options, fn) {
    if (held.has(name)) return fn(null);
    held.add(name);
    return fn({ name });
  } };
  const sessionA = draftStorage();
  const original = await claimDraftWindow(sessionA, locks);
  const duplicated = draftStorage();
  duplicated.setItem('starport-world-2d-tab-id', original);
  const other = await claimDraftWindow(duplicated, locks);
  assert.notEqual(other, original);
  held.clear();
  assert.equal(await claimDraftWindow(sessionA, locks), original);
  const storage = draftStorage();
  const make = tabId => createLayoutDrafts({ storage, tabId, changed() {}, async send() {} });
  const pc = DEFAULT_FURNITURE.find(row => row.kind === 'host-pc');
  const base = { version: 2, rev: 1, items: [pc] };
  const a = make(original);
  const b = make(other);
  a.receive('room', base);
  b.receive('room', base);
  a.edit('room', [{ ...pc, x: 168 }]);
  b.edit('room', [{ ...pc, x: 186 }]);
  const reopenedA = make(original);
  const reopenedB = make(other);
  reopenedA.receive('room', base);
  reopenedB.receive('room', base);
  assert.equal(reopenedA.current('room').items[0].x, 168);
  assert.equal(reopenedB.current('room').items[0].x, 186);
});

test('without Web Locks, BroadcastChannel separates copied tabs and lets a reload retain its ID', async t => {
  const channels = [];
  class TestChannel extends BroadcastChannel {
    constructor(name) {
      super(name);
      this.unref();
      channels.push(this);
    }
  }
  t.after(() => channels.forEach(channel => channel.close()));
  const key = 'starport-world-2d-tab-id';
  const original = draftStorage();
  const id = await claimDraftWindow(original, undefined, TestChannel);
  const copies = [draftStorage(), draftStorage()];
  for (const copy of copies) copy.setItem(key, id);
  const duplicates = await Promise.all(copies.map(copy => claimDraftWindow(copy, undefined, TestChannel)));
  assert.equal(new Set([id, ...duplicates]).size, 3);
  assert.deepEqual(copies.map(copy => copy.getItem(key)), duplicates);
  channels[0].close();
  assert.equal(await claimDraftWindow(original, undefined, TestChannel), id);

  // Two copies can start together when the original document has already closed.
  const orphanedId = id + '-closed';
  for (const copy of copies) copy.setItem(key, orphanedId);
  const simultaneous = await Promise.all(copies.map(copy => claimDraftWindow(copy, undefined, TestChannel)));
  assert.equal(new Set(simultaneous).size, 2);
  assert.ok(simultaneous.includes(orphanedId));
});

test('child collaboration steps share a root without inheriting parent-chat questions', () => {
  const chats = [{ id: 'root-chat', group_id: 'room' }, { id: 'elsewhere', group_id: 'another' }];
  const runs = [{ id: 'root-run', chatId: 'root-chat', steps: [
    { companionId: 'a', deskChatId: 'desk-a', started: 5 },
  ] }, { id: 'child-b', chatId: 'root-chat', collabRunId: 'root-run', steps: [
    { companionId: 'b', queued: true, started: 5 },
  ] }, { id: 'child-c', chatId: 'root-chat', collabRunId: 'root-run', steps: [
    { companionId: 'c', deskChatId: 'desk-c', started: 5 },
  ] }, { id: 'other-child', chatId: 'elsewhere', collabRunId: 'root-run', steps: [
    { companionId: 'd', started: 5 },
  ] }];
  const [a, b, c] = ['a', 'b', 'c'].map(id => sceneWorkflowSteps(chats, runs, id)[0]);
  assert.deepEqual([a.teamKey, b.teamKey, c.teamKey], ['root-run', 'root-run', 'root-run']);
  assert.equal(new Set([a.runId, b.runId, c.runId]).size, 3);
  const asking = new Set(['root-chat', 'desk-c']);
  const approval = new Set(['desk-a']);
  assert.equal(liveWorkStatus(a.deskChatId, { asking, approval, step: a }), 'awaiting-approval');
  assert.equal(liveWorkStatus(b.deskChatId, { asking, approval, step: b }), 'queued');
  assert.equal(liveWorkStatus(c.deskChatId, { asking, approval, step: c }), 'asking');
  assert.deepEqual(sceneWorkflowSteps(chats.filter(chat => chat.id === 'elsewhere'), runs, 'a'), []);
  assert.deepEqual(sceneWorkflowSteps(chats, runs, 'd'), []);
});

test('four partners can settle in distinct roundtable seats in front of and behind its surface', () => {
  const { scene, state } = sceneFixture();
  const residents = ['deepseek', 'claude', 'codex', 'antigravity'].map(provider => ({ id: provider, provider, name: provider }));
  scene.syncShellState({ ...state, residents,
    status: resident => ({ status: 'running', runId: 'child-' + resident.id, teamKey: 'root' }) });
  for (let i = 0; i < 620 && !scene.companions.every(actor => actor.seat); i++) scene.fixedUpdate(FIXED_DT);
  const seats = scene.companions.map(actor => {
    assert.equal(actor.seat?.item.kind, 'collab-roundtable');
    const { item, slot } = actor.seat;
    assert.equal(scene.depth(actor), item.y + (slot.slotIndex < 2 ? -1 : 1));
    return slot.slotIndex;
  });
  assert.deepEqual(seats.sort((a, b) => a - b), [0, 1, 2, 3]);
});

test('build camera pans within the narrow viewport and follows the player again on exit', () => {
  const { scene, state } = sceneFixture();
  const { camera } = scene.context;
  camera.resize(414, 862);
  scene.syncShellState({ ...state, mode: 'build' });
  camera.pan({ x: camera.x, y: camera.y }, -1000, 0);
  for (let i = 0; i < 60; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(camera.x > 980);
  assert.equal(camera.panTarget.x, camera.clampCenter({ x: 2000, y: camera.y }).x);
  scene.syncShellState({ ...state, mode: 'roam' });
  assert.equal(camera.panTarget, null);
  assert.ok(camera.x > 980);
  for (let i = 0; i < 60; i++) scene.fixedUpdate(FIXED_DT);
  assert.ok(Math.abs(camera.x - scene.player.x) < 1);
});

test('v1 saves reject trapped computers and blocked spawns while historical layouts recover on load', async t => {
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-2d-legacy-')) });
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + await hub.listen();
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const save = room2d => fetch(base + '/api/world/layout', { method: 'PUT', headers,
    body: JSON.stringify({ roomId: 'default', room2d }) });
  const state = async () => (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  const trapped = { positions: { host_pc: { x: 90, y: 350 }, lounge_sofa: { x: 155, y: 413 },
    desk_scholar: { x: 155, y: 474 }, music_speaker: { x: 178, y: 353 }, tex_screen: { x: 1198, y: 692 } } };
  const blockedSpawn = { positions: { lounge_sofa: PLAYER_SPAWN, tex_screen: { x: 1198, y: 692 } } };
  const trappedItems = legacyRoomFurniture(trapped.positions);
  assert.ok(isWalkable(PLAYER_SPAWN, PLAYER_RADIUS, FLOOR, trappedItems.map(furnitureBox)));
  assert.equal(hasReachableHost(trappedItems), false);
  const initial = await state();
  const rejectedPC = await save(trapped);
  assert.equal(rejectedPC.status, 400);
  assert.match((await rejectedPC.json()).error, /电脑的通道/);
  const rejectedSpawn = await save(blockedSpawn);
  assert.equal(rejectedSpawn.status, 400);
  assert.match((await rejectedSpawn.json()).error, /出生点/);
  assert.deepEqual((await state()).room2d, initial.room2d);

  const { scene, state: sceneState } = sceneFixture();
  const notices = [];
  scene.context.toast = message => notices.push(message);
  for (const [index, legacy] of [trapped, blockedSpawn].entries()) {
    hub.store.setSetting('world.sceneFloorPlan', legacy);
    const loaded = await state();
    assert.deepEqual(loaded.room2d, legacy);
    scene.syncShellState({ ...sceneState, roomId: 'legacy-' + index, room2d: loaded.room2d });
    scene.syncShellState({ ...sceneState, roomId: 'legacy-' + index, room2d: loaded.room2d });
    assert.equal(notices.length, index + 1);
    assert.match(notices.at(-1), /恢复通往电脑的路线/);
    assert.equal(scene.player.x, PLAYER_SPAWN.x);
    assert.equal(scene.player.y, PLAYER_SPAWN.y);
    assert.ok(hasReachableHost(scene.furniture, scene.playerFloorPoint));
    const tex = scene.furniture.find(item => item.id === 'tex_screen');
    assert.deepEqual({ x: tex.x, y: tex.y }, legacy.positions.tex_screen);
  }
  const repaired = { positions: { tex_screen: { x: 1198, y: 692 } } };
  const accepted = await save(repaired);
  assert.equal(accepted.status, 200);
  assert.deepEqual((await accepted.json()).room2d, repaired);
  const { layout } = await state();
  for (const field of ['items', 'residents', 'terrain', 'spawn']) {
    assert.deepEqual(layout[field], initial.layout[field]);
  }
});

test('MiniMax does not borrow a DeepSeek appearance on the shared scene', async t => {
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-2d-minimax-')),
    registry: { list: async () => [] } });
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + await hub.listen();
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(base + '/api/' + path, { method, headers, body: JSON.stringify(body) });
    assert.ok(response.ok, path);
    return response.json();
  };
  const miniMax = await api('companions', 'POST', { name: 'MiniMax', provider: 'deepseek', avatarImage: 'minimax.png' });
  const deepseek = hub.workflows.companion('default_deepseek') ||
    hub.workflows.createCompanion({ name: 'DeepSeek', provider: 'deepseek' }, { id: 'default_deepseek' });
  for (const companionId of [miniMax.id, deepseek.id]) await api('world/default-roster', 'POST', { companionId });
  const vrm = 'deepseek_v7.vrm';
  await api('world/companion-sync', 'POST', { companionId: deepseek.id, vrm });
  const { layout } = await api('world/state');
  assert.equal(layout.residents.find(row => row.companionId === deepseek.id).vrm, vrm);
  assert.equal(layout.residents.find(row => row.companionId === miniMax.id).vrm, '');

  hub.store.setSetting('world.sceneLayout', { ...layout, residents: layout.residents.map(row =>
    row.companionId === miniMax.id ? { ...row, vrm } : row) });
  const repaired = await api('world/state');
  assert.equal(repaired.layout.residents.find(row => row.companionId === miniMax.id).vrm, '');
  assert.equal(repaired.avatarBindings[miniMax.id], undefined);
  await api('world/companion-sync', 'POST', { companionId: miniMax.id, vrm });
  const explicitlyBound = await api('world/state?roomId=old-link');
  assert.equal(explicitlyBound.avatarBindings[miniMax.id], vrm);

  const custom = await api('companions', 'POST', { name: '自定义助手', provider: 'deepseek' });
  await api('world/default-roster', 'POST', { companionId: deepseek.id, present: false });
  await api('world/default-roster', 'POST', { companionId: custom.id });
  const state = await api('world/state');
  const rows = state.layout.residents.map(row => ({ ...row,
    vrm: state.avatarBindings[row.companionId] ?? row.vrm,
    ...(row.companionId === miniMax.id && { avatarImage: miniMax.avatarImage }),
  }));
  const { scene, state: shell } = sceneFixture();
  scene.syncShellState({ ...shell, residents: rows });
  assert.equal(scene.companions.length, 2);
  assert.equal(scene.companions.find(actor => actor.resident.companionId === miniMax.id).spriteSet.idle, 'minimax_idle');
  const customActor = scene.companions.find(actor => actor.resident.companionId === custom.id);
  assert.equal(customActor.spriteSet, null);
  assert.equal(scene.spriteFor(customActor).standee, true);
  assert.equal(scene.companions.some(actor => actor.spriteSet?.idle === 'xiaofeiyu_idle'), false);
});

test('an explicit DeepSeek VRM is preserved for Kimi without changing the 2D identity', async t => {
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-2d-kimi-vrm-')),
    registry: { list: async () => [] } });
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + await hub.listen();
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(base + '/api/' + path, { method, headers, body: JSON.stringify(body) });
    assert.ok(response.ok, path);
    return response.json();
  };
  const roomId = 'old-link';
  const companionId = 'default_kimi';
  if (!hub.workflows.companion(companionId)) {
    hub.workflows.createCompanion({ name: 'Kimi', provider: 'kimi' }, { id: companionId });
  }
  await api('world/default-roster', 'POST', { companionId });
  const path = 'world/state?roomId=' + roomId;
  const initial = await api(path);
  await api('world/layout', 'PUT', { roomId, layout: initial.layout });
  const vrm = 'deepseek_v7.vrm';
  await api('world/companion-sync', 'POST', { roomId, companionId, vrm });
  const persisted = hub.store.setting('world.sceneLayout');
  assert.equal(persisted.residents.find(row => row.companionId === companionId).vrm, vrm);
  const loaded = await api(path);
  assert.equal(loaded.avatarBindings[companionId], vrm);
  const resident = loaded.layout.residents.find(row => row.companionId === companionId);
  assert.equal(resident.vrm, vrm);
  const { scene, state } = sceneFixture();
  scene.syncShellState({ ...state, residents: [resident] });
  assert.equal(scene.companions[0].spriteSet.idle, 'kimi_idle');
});

test('small planet serves its renderer and all audited PNGs and legacy URLs return 404', async t => {
  const hub = createHub({ port: 0, dataDir: mkdtempSync(join(tmpdir(), 'starport-2d-test-')) });
  t.after(() => hub.close());
  const base = 'http://127.0.0.1:' + await hub.listen();
  const world = await fetch(base + '/world/');
  assert.equal(world.status, 200);
  assert.match(world.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(world.headers.get('set-cookie'), /^hub=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\//);
  const html = await world.text();
  assert.match(html, /id="world-canvas"/);
  assert.match(html, /src="\/world\/main\.js\?v=[a-f0-9]{16}"/);
  assert.match(html, /music-player\.js/);
  assert.match(html, /id="esc-keybinds-grid"/);
  assert.doesNotMatch(html, /__HUB_TOKEN__|id="fp-reticle"/);
  assert.doesNotMatch(html, /<script\b[^>]*>\s*[^<\s]|\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /<(?:script|link)\b[^>]+(?:src|href)="https?:/i);

  assert.doesNotMatch(html, /talk-drawer|world-collab-deck|world-3d/);
  for (const path of ['/world-3d/', '/world-3d/index.html', '/world-3d/main.js',
    '/vendor/world/three.module.js', '/vendor/world/player_nav_female.vrm']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }

  const manifest = await fetch(base + '/world/assets/manifest.json');
  assert.equal(manifest.status, 200);
  const { assets, rigs } = await manifest.json();
  assert.deepEqual(Object.keys(rigs).sort(), ['protagonist_idle', 'protagonist_female_idle', ...builtinSkins.map(([, id]) => id + '_idle')].sort());
  assert.equal(assets.filter(asset => asset.category !== 'character-part').length, 89);
  const variants = Object.values(rigs).flatMap(rig => [rig.happyHead,...rig.parts.map(p=>p.bentAssetId)]).filter(Boolean);
  assert.equal(Object.values(rigs).filter(rig => rig.happyHead).length, 12);
  assert.equal(new Set(variants).size,36);
  assert.ok(variants.every(id=>assets.some(asset=>asset.id===id && asset.category==='character-part')));
  assert.equal(assets.filter(asset => asset.category === 'character-part').length,90+variants.length);
  const ids = new Set(assets.map(asset => asset.id));
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const linkedParts = new Set();
  for (const [id, rig] of Object.entries(rigs)) {
    const base = byId.get(id);
    assert.equal(rig.baseAssetId, id);
    assert.equal(rig.nativeFacing, base.nativeFacing);
    const parts = new Map(rig.parts.map(part => [part.id, part]));
    assert.equal(parts.size, rig.parts.length);
    assert.equal(parts.get('torso').parent, null);
    for (const part of parts.values()) {
      const asset = byId.get(part.assetId);
      assert.equal(asset.category, 'character-part');
      assert.ok(!linkedParts.has(part.assetId), part.assetId);
      linkedParts.add(part.assetId);
      const visited = new Set([part.id]);
      let parent = part.parent;
      while (parent) {
        assert.ok(parts.has(parent) && !visited.has(parent), part.assetId);
        visited.add(parent);
        parent = parts.get(parent).parent;
      }
      assert.ok(visited.has('torso'), part.assetId);
      if (part.id.startsWith('leg_')) {
        const [x, y] = part.sole.map((value, i) => value - part.cropOffset[i]);
        assert.ok(x >= 0 && x < asset.width && y >= asset.height * .85 && y < asset.height, part.assetId);
      }
      if (['hair_l', 'hair_r', 'skirt_back'].includes(part.id)) {
        assert.equal(part.parent, part.id === 'skirt_back' ? 'torso' : 'head');
        assert.ok(rig.parts.indexOf(part) < rig.parts.indexOf(parts.get('leg_l')));
      }
    }
  }
  assert.equal(linkedParts.size, 90);
  assert.equal(ids.size, assets.length);
  for (const spec of Object.values(FURNITURE_2D)) assert.ok(ids.has(spec.assetId));
  for (const [companionId] of builtinSkins) {
    for (const id of Object.values(resolveCompanionSpriteSet({ companionId }))) assert.ok(ids.has(id));
  }
  assert.ok(assets.filter(asset => asset.category !== 'floor').reduce((bytes, asset) => {
    const { maskWidth, maskHeight } = maskDimensions(asset.width, asset.height, maskEdgeFor(asset));
    assert.ok(Math.max(maskWidth, maskHeight) <= (asset.category === 'character' ? 96 : 128));
    return bytes + maskWidth * maskHeight;
  }, 0) < 512 * 1024);
  await Promise.all(assets.map(async asset => {
    const right = asset.id.includes('_tietie_') || asset.category !== 'character' || /^(glm|minimax)_/.test(asset.id) || asset.id === 'hunyuan_sit';
    assert.equal(asset.nativeFacing, right ? 1 : -1, asset.id);
    assert.equal(asset.qc.passed, true, asset.id);
    assert.equal(asset.qc.whiteFringePixels + asset.qc.isolatedNoiseComponents, 0, asset.id);
    const png = await fetch(base + '/world/assets/' + asset.file);
    assert.equal(png.status, 200, asset.id);
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await png.arrayBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }));

  const token = html.match(/name="hub-token" content="([^"]+)"/)[1];
  const headers = { 'X-Hub-Token': token, 'Content-Type': 'application/json', Origin: base };
  const name = 'custom-room-portrait.png';
  const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
  const uploaded = await fetch(base + '/api/world/portrait', { method: 'POST', headers, body: JSON.stringify({ name, data }) });
  assert.equal(uploaded.status, 201);
  const custom = { name: 'MiniMax', provider: 'deepseek', portrait: name };
  assert.equal(resolveCompanionSpriteSet(custom), null);
  assert.equal((await fetch(base + companionPortrait(custom), { headers })).status, 200);
  const state = async () => (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  const before = (await state()).layout;
  const room2d = { positions: { lounge_sofa: { x: 728, y: 519 } } };
  const put = await fetch(base + '/api/world/layout', { method: 'PUT', headers,
    body: JSON.stringify({ roomId: 'default', room2d }) });
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).room2d, room2d);
  const after = await state();
  assert.deepEqual(after.room2d, room2d);
  for (const field of ['items', 'residents', 'terrain', 'spawn']) assert.deepEqual(after.layout[field], before[field]);

  const save = (room2d, expectedRev) => fetch(base + '/api/world/layout', { method: 'PUT', headers,
    body: JSON.stringify({ roomId: 'default', room2d, expectedRev }) });
  const pc = DEFAULT_FURNITURE.find(item => item.kind === 'host-pc');
  const sofa = DEFAULT_FURNITURE.find(item => item.kind === 'lounge-sofa');
  const rug = { id: 'rug-one', kind: 'rug-rect', x: 930, y: 1400, flipX: true };
  const migrated = await save({ version: 2, items: [pc, { ...sofa, flipX: true }, rug] }, 0);
  assert.equal(migrated.status, 200);
  const v2 = (await migrated.json()).room2d;
  assert.equal(v2.rev, 1);
  assert.equal(v2.items[2].y, FLOOR.bottom);
  const conflict = await save({ version: 2, items: [pc] }, 0);
  assert.equal(conflict.status, 409);
  assert.deepEqual((await conflict.json()).room2d, v2);

  const v1 = await save({ positions: { lounge_sofa: { x: 780, y: 512 }, desk_scholar: { x: 300, y: 480 } } });
  assert.equal(v1.status, 200);
  const updated = (await v1.json()).room2d;
  assert.equal(updated.rev, 2);
  assert.equal(updated.items.length, 3);
  assert.deepEqual(updated.items[1], { ...sofa, x: 780, y: 512, flipX: true });
  assert.deepEqual(updated.items[2], v2.items[2]);
  assert.equal(updated.positions.desk_scholar, undefined);
  const enclosure = [
    { kind: 'coffee-table', x: pc.x, y: pc.y + 61 },
    { kind: 'coffee-table', x: pc.x, y: pc.y - 61 },
    { kind: 'bookshelf', x: pc.x + 123, y: pc.y - 4 },
    { kind: 'bookshelf', x: pc.x - 123, y: pc.y - 4 },
  ].map((item, i) => ({ id: 'enclosure-' + i, ...item }));
  for (const items of [[rug], [pc, pc], [pc, { ...rug, id: 'bad/id' }], [pc, { ...rug, kind: 'stone-path' }],
    [pc, { ...rug, kind: ['rug-rect'] }], [pc, ...enclosure], [pc, { id: 'on-spawn', kind: 'desk-standard', ...PLAYER_SPAWN }], [pc, ...Array.from({ length: 48 }, (_, i) => ({ ...rug, id: 'item-' + i }))]]) {
    const rejected = await save({ version: 2, items }, 2);
    assert.equal(rejected.status, 400, JSON.stringify(items.slice(0, 5)));
  }
  const persisted = await state();
  assert.deepEqual(persisted.room2d, updated);
  for (const field of ['items', 'residents', 'terrain', 'spawn']) assert.deepEqual(persisted.layout[field], before[field]);
});

test('crowded leisure walkers avoid rapid left-right head flips and pause gracefully when boxed in', () => {
  const { scene, state } = sceneFixture([], new Map(), true, allRigs);
  scene.syncShellState({
    ...state,
    residents: ['claude', 'gemini', 'chatgpt', 'grok'].map(name => ({ id: 'default_' + name, name })),
  });
  scene.socialAt = Infinity;
  const [walker, b1, b2, b3] = scene.companions;
  for (const actor of scene.companions) actor.nextAction = Infinity;
  resetMovement(scene.player, { x: 1120, y: 710 });
  // Box walker inside a tight pocket of three pinned companions and a wall.
  scene.boxes = [{ left: 520, right: 575, top: 560, bottom: 700 }];
  resetMovement(walker, { x: 593, y: 630 });
  resetMovement(b1, { x: 628, y: 630 });
  resetMovement(b2, { x: 604, y: 594 });
  resetMovement(b3, { x: 604, y: 666 });
  for (const blocker of [b1, b2, b3]) blocker.activity = { type: 'running', key: 'busy' };
  walker.facing = walker.visualFacing = 1;
  walker.route = [{ x: 760, y: 630 }];
  walker.leisureWalking = true;
  let flips = 0;
  let lastFacing = walker.facing;
  let lastFlipTime = -Infinity;
  for (let frame = 0; frame < 120; frame++) {
    scene.fixedUpdate(FIXED_DT);
    if (walker.facing !== lastFacing) {
      assert.ok(scene.time - lastFlipTime >= .4 - 1e-6, `rapid flip at t=${scene.time}`);
      flips++;
      lastFacing = walker.facing;
      lastFlipTime = scene.time;
    }
    for (const blocker of [b1, b2, b3]) assert.ok(interpolatedGap(walker, blocker) >= -1e-8);
  }
  assert.ok(flips <= 1, `expected <= 1 flip, got ${flips}`);
  assert.equal(walker.route.length, 0, 'blocked leisure walker pauses instead of jittering forever');
  assert.equal(walker.state, 'idle');

  // When front-right is blocked but front-left is open, avoidance prefers forward-left instead of reversing.
  const open = createEntity({ x: 600, y: 630, radius: 17, facing: 1, vx: 130 });
  const frontRight = createEntity({ x: 618, y: 659, radius: 17 });
  const sideRight = createEntity({ x: 600, y: 664.2, radius: 17 });
  const ahead = createEntity({ x: 634, y: 630, radius: 17 });
  moveActor(open, { x: 1, y: 0 }, 130, FIXED_DT, FLOOR, [],
    { actors: [open, frontRight, sideRight, ahead], stabilizeFacing: true });
  assert.ok(open.x >= 600 && open.y < 630, 'deflected forward-left instead of backing up');
  assert.equal(open.facing, 1);
});

test('companions can safely nudge idle companions and idle players while respecting priority, narrow lanes and instant player takeover', () => {
  const { scene, state, keys } = sceneFixture([], new Map(), true, allRigs);
  const hooksNudges = [];
  scene.context.hooks = {
    emit(event, detail) { if (event === 'companion:nudge') hooksNudges.push(detail); },
    resolve(_name, _ctx, defaults) { return defaults; },
  };
  scene.syncShellState({
    ...state,
    residents: [{ id: 'default_claude', name: 'Claude' }, { id: 'default_gemini', name: 'Gemini' }],
  });
  scene.socialAt = Infinity;
  const [walker, idlePeer] = scene.companions;
  walker.nextAction = idlePeer.nextAction = Infinity;

  // 1. AI pushes idle AI on open floor cleanly with zero overlap and without emitting player companion:nudge.
  resetMovement(scene.player, { x: 1120, y: 710 });
  resetMovement(walker, { x: 600, y: 630 });
  resetMovement(idlePeer, { x: 636, y: 630 });
  walker.route = [{ x: 760, y: 630 }];
  walker.leisureWalking = true;
  for (let frame = 0; frame < 55; frame++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(interpolatedGap(walker, idlePeer) >= -1e-8);
  }
  assert.ok(Math.hypot(idlePeer.x - 636, idlePeer.y - 630) >= 24, 'idle companion yielded out of the way');
  assert.equal(hooksNudges.length, 0, 'AI-to-AI nudge does not emit player bond nudge events');

  // 2. Casual walker cannot nudge a busy/working companion.
  idlePeer.status = { status: 'asking', runId: 'work' };
  idlePeer.activity = { type: 'asking', key: 'work' };
  idlePeer.planAt = Infinity;
  idlePeer.aiNudgeCooldownUntil = 0;
  resetMovement(walker, { x: 600, y: 630 });
  resetMovement(idlePeer, { x: 636, y: 630 });
  walker.route = [{ x: 760, y: 630 }];
  walker.leisureWalking = true;
  for (let frame = 0; frame < 20; frame++) scene.fixedUpdate(FIXED_DT);
  assert.deepEqual([idlePeer.x, idlePeer.y], [636, 630]);

  // 3. AI pushes stationary player on open floor, and player key input immediately takes back control.
  idlePeer.status = {};
  idlePeer.activity = { type: 'idle', key: null };
  resetMovement(idlePeer, { x: 1120, y: 710 });
  resetMovement(walker, { x: 600, y: 630 });
  resetMovement(scene.player, { x: 637, y: 630 });
  scene.player.aiNudgeCooldownUntil = 0;
  walker.route = [{ x: 760, y: 630 }];
  walker.leisureWalking = true;
  let sawYield = false;
  for (let frame = 0; frame < 55; frame++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(interpolatedGap(walker, scene.player) >= -1e-8);
    if (scene.player.nudgeYield) sawYield = true;
  }
  assert.ok(sawYield && Math.hypot(scene.player.x - 637, scene.player.y - 630) >= 24, 'idle player stepped aside');

  // Instant takeover mid-yield:
  resetMovement(walker, { x: 600, y: 630 });
  resetMovement(scene.player, { x: 637, y: 630 });
  scene.player.aiNudgeCooldownUntil = 0;
  walker.route = [{ x: 760, y: 630 }];
  walker.leisureWalking = true;
  for (let frame = 0; frame < 20 && !scene.player.nudgeYield; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(scene.player.nudgeYield);
  const beforeKeyX = scene.player.x;
  keys.add('ArrowRight');
  scene.fixedUpdate(FIXED_DT);
  keys.clear();
  assert.equal(scene.player.nudgeYield, null);
  assert.ok(scene.player.x > beforeKeyX + 3, 'player regains immediate full-speed control on input');

  // 4. Narrow 42.2px lane protects player from being pushed into walls.
  scene.boxes = [{ left: 530, right: 720, top: 550, bottom: 607 },
    { left: 530, right: 720, top: 649.2, bottom: 705 }];
  resetMovement(walker, { x: 600, y: 628 });
  resetMovement(scene.player, { x: 638, y: 628 });
  scene.player.aiNudgeCooldownUntil = 0;
  walker.route = [{ x: 760, y: 628 }];
  walker.leisureWalking = true;
  for (let frame = 0; frame < 30; frame++) {
    scene.fixedUpdate(FIXED_DT);
    assert.ok(interpolatedGap(walker, scene.player) >= -1e-8);
  }
  assert.deepEqual([scene.player.x, scene.player.y], [638, 628]);
});

test('spatial focus uses a 125/135px buffer, supports Q and delays switching to a closer partner', () => {
  const { scene, state, keys } = sceneFixture(DEFAULT_FURNITURE, new Map(), true, allRigs);
  const interacted = [];
  const patted = [];
  scene.context.interact = (target, { action }) => {
    interacted.push(target);
    if (action === 'interact') scene.pat(target);
  };
  scene.context.hooks = {
    emit(event, detail) { if (event === 'companion:pat') patted.push(detail.actorId); },
    resolve(_name, _ctx, defaults) { return defaults; },
  };
  scene.syncShellState({
    ...state,
    bonds: { default_claude: { level: 3 }, default_gemini: { level: 3 } },
    residents: [
      { id: 'default_claude', companionId: 'default_claude', name: 'Claude' },
      { id: 'default_gemini', companionId: 'default_gemini', name: 'Gemini' },
    ],
  });
  scene.socialAt = Infinity;
  const [claude, gemini] = scene.companions;
  claude.nextAction = gemini.nextAction = Infinity;
  resetMovement(scene.player, { x: 600, y: 630 });
  scene.player.facing = 1;

  resetMovement(claude, { x: 710, y: 630 });
  resetMovement(gemini, { x: 914, y: 630 });
  assert.equal(scene.getBondTarget(), claude);
  resetMovement(claude, { x: 730, y: 630 });
  assert.equal(scene.getBondTarget(), claude);
  assert.equal(scene.handleKeyDown({ code: 'KeyF' }), true);
  resetMovement(claude, { x: 736, y: 630 });
  assert.equal(scene.getBondTarget(), null);

  resetMovement(claude, { x: 668, y: 630 });
  resetMovement(gemini, { x: 681, y: 650 });
  assert.equal(scene.getBondTarget(), claude);
  for (let frame = 0; frame < 180; frame++) {
    gemini.x = 671 + Math.sin(frame * .35) * 9;
    scene.time += FIXED_DT;
    assert.equal(scene.getBondTarget(), claude);
  }
  resetMovement(gemini, { x: 638, y: 630 });
  assert.equal(scene.getBondTarget(), claude);
  assert.equal(scene.handleKeyDown({ code: 'KeyQ' }), true);
  assert.equal(scene.getBondTarget(), gemini);
  scene.handleKeyDown({ code: 'KeyF' });
  assert.equal(patted.at(-1), gemini.id);
  scene.time += .31;
  assert.equal(scene.getBondTarget(), gemini);
  scene.handleKeyDown({ code: 'KeyG' });
  assert.equal(interacted.at(-1), gemini);
});

test('D escalates into six personality-specific shows for pensive companions and ignores keyboard repeat', () => {
  const expected = { gentle: 'bull_charge', clingy: 'sulking_turn', tsundere: 'slap_launch',
    energetic: 'chase_bonk', cool: 'bonk_flatten', chill: 'tackle_pin' };
  const texts = new Set();
  const pitches = new Set();
  for (const [personality, show] of Object.entries(expected)) {
    const { scene, state } = sceneFixture([]);
    const cues = [], effects = [];
    scene.context.effectSound = (name, details) => {
      effects.push(name);
      if (name === 'tease') cues.push(details);
    };
    scene.syncShellState({ ...state, residents: [{ id: 'friend', name: 'Companion', bondPack: { personality } }] });
    const [actor] = scene.companions;
    scene.companionMood = () => 'pensive';
    scene.context.autonomousRandom = channel => channel === 'retaliation' && show === 'bull_charge' ? .25 : .75;
    resetMovement(scene.player, { x: 600, y: 630 });
    resetMovement(actor, { x: 670, y: 630 });
    scene.player.facing = 1;
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(scene.player.gesture.name, 'poke');
    assert.equal(actor.intimacy?.name, 'tease');
    texts.add(actor.reaction.text);
    scene.handleKeyDown({ code: 'KeyD', repeat: true });
    assert.equal(scene.teaseCombo.stage, 1);
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(scene.player.gesture.name, 'boo');
    assert.equal(actor.intimacy?.name, 'tease_warning');
    assert.equal(cues.length, 2);
    assert.ok(Number.isFinite(cues[0].pitch));
    assert.equal(cues[1].pitch, cues[0].pitch);
    assert.deepEqual(cues.map(cue => cue.upset), [false, true]);
    pitches.add(cues[0].pitch);
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(scene.player.gesture.name, 'taunt');
    assert.equal(scene.lightChatShow?.name, show);
    const chargeLocks = new Map();
    for (let i = 0; i < 500 && scene.lightChatShow; i++) {
      if (show === 'bull_charge') chargeLocks.set(scene.lightChatShow.phase, scene.lightChatLocksPlayer());
      const from = { x: scene.player.x, y: scene.player.y };
      scene.fixedUpdate(FIXED_DT);
      assert.ok(clearSegment(from, scene.player, scene.player.radius, FLOOR, scene.boxes));
    }
    assert.equal(scene.lightChatShow, null);
    assert.equal(scene.lightChatLocksPlayer(), false);
    if (show === 'bull_charge') {
      assert.deepEqual(effects.filter(name => name.startsWith('bull_charge')),
        ['bull_charge_windup', 'bull_charge_rush', 'bull_charge_catch', 'bull_charge_loop', 'bull_charge_impact']);
      assert.equal(effects.filter(name => name === 'dizzy_stars').length, 1);
      assert.ok(effects.indexOf('dizzy_stars') > effects.indexOf('bull_charge_impact'));
      assert.equal(chargeLocks.get('windup'), false);
      assert.equal(chargeLocks.get('rush'), false);
      assert.equal(chargeLocks.get('charge'), true);
      assert.equal(chargeLocks.get('dizzy'), true);
    }
  }
  assert.equal(texts.size, 6);
  assert.equal(pitches.size, 6);
});

test('D rolls once at the third press in pensive and busy moods, with a non-charge reduced-motion fallback', () => {
  for (const busy of [false, true]) {
    for (const [roll, motion, expected] of [[.4999, true, 'bull_charge'], [.5, true, 'bonk_flatten'],
      [0, false, 'bonk_flatten']]) {
      const { scene, state } = sceneFixture([]);
      scene.syncShellState({ ...state, residents: [{ id: 'friend', name: 'Companion', bondPack: { personality: 'gentle' } }] });
      const [actor] = scene.companions;
      scene.context.motion = motion;
      scene.companionMood = () => busy ? 'busy' : 'pensive';
      resetMovement(actor, { x: 670, y: 630 });
      resetMovement(scene.player, { x: 600, y: 630 });
      if (busy) actor.activity = { type: 'queued', key: 'working' };
      const activity = actor.activity, route = [{ x: 715, y: 630 }];
      actor.route = route;
      scene.player.facing = 1;
      let rolls = 0;
      scene.context.autonomousRandom = channel => {
        if (channel === 'retaliation') rolls++;
        return roll;
      };
      for (let i = 0; i < 2; i++) scene.handleKeyDown({ code: 'KeyD' });
      assert.equal(rolls, 0);
      scene.handleKeyDown({ code: 'KeyD' });
      assert.equal(rolls, motion ? 1 : 0);
      assert.equal(scene.lightChatShow?.name, expected);
      assert.equal(actor.facing, -1);
      if (busy && expected === 'bull_charge') {
        scene.updateActivity = () => {}; // Keep the same external activity throughout the show.
        actor.planAt = Infinity;
        for (let tick = 0; tick < 500 && scene.lightChatShow; tick++) scene.fixedUpdate(FIXED_DT);
        assert.equal(scene.lightChatShow, null);
        assert.equal(actor.activity, activity);
        assert.equal(actor.route, route);
        assert.ok(!actor.seat);
        assert.equal(scene.lightChatLocksPlayer(), false);
      }
    }
  }
});

test('an occupied idle standing point can be released for a pensive charge', () => {
  const item = { id: 'speaker', kind: 'music-speaker', x: 810, y: 685, flipX: false };
  const { scene, state } = sceneFixture([item]);
  scene.syncShellState({ ...state, residents: [{ id: 'friend', name: 'Companion' }] });
  const [actor] = scene.companions;
  scene.companionMood = () => 'pensive';
  scene.context.autonomousRandom = () => 0;
  resetMovement(actor, { x: 670, y: 600 });
  resetMovement(scene.player, { x: 604, y: 600 });
  scene.player.facing = 1;
  actor.seat = { item: scene.furniture[0],
    slot: { pose: 'idle', seat: { x: 670, y: 600 }, exit: { x: 670, y: 600 }, facing: 1 } };
  for (let i = 0; i < 3; i++) scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.lightChatShow?.name, 'bull_charge');
  assert.equal(actor.seat, null);
  assert.ok(!actor.transition);
  assert.equal(actor.x, 670);
  assert.equal(actor.y, 600);
});

test('idle companions answer each D stage playfully', () => {
  for (const personality of ['gentle', 'clingy', 'tsundere', 'energetic', 'cool', 'chill']) {
    const { scene, state } = sceneFixture([]);
    scene.syncShellState({ ...state, residents: [{ id: 'friend', name: 'Companion', bondPack: { personality } }] });
    const [actor] = scene.companions;
    resetMovement(scene.player, { x: 600, y: 630 });
    resetMovement(actor, { x: 670, y: 630 });
    scene.player.facing = 1;
    const cues = [];
    scene.context.autonomousRandom = channel => {
      assert.notEqual(channel, 'retaliation');
      return channel==='playfulD' ? .8 : .25;
    };
    scene.context.effectSound = (name, details) => { if (name === 'tease') cues.push(details); };
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(actor.intimacy?.name, 'tease_playful');
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(actor.intimacy?.name, 'tease_playful_reply');
    assert.deepEqual(cues.map(cue => cue.upset), [false, false]);
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(scene.lightChatShow, null);
    assert.deepEqual(scene.handTrain.members, [actor]);
  }
});

test('bare Shift sidesteps a D retaliation and a struck listener leaves the station immediately', () => {
  const speaker = { id: 'speaker', kind: 'music-speaker', x: 810, y: 685, flipX: false };
  const { scene, state } = sceneFixture([speaker]);
  scene.syncShellState({ ...state, residents: [
    { id: 'bull', name: 'Bull', bondPack: { personality: 'gentle' } },
    { id: 'listener', name: 'Listener' },
  ] });
  scene.fixedUpdate(FIXED_DT);
  const [bull, listener] = scene.companions;
  bull.mood.value = 'pensive';
  scene.context.autonomousRandom = () => .25;
  const player = scene.player;
  resetMovement(bull, { x: 610, y: 555 });
  resetMovement(player, { x: 680, y: 555 });
  resetMovement(listener, { x: 810, y: 555 });
  bull.nextAction = listener.nextAction = 100;
  player.facing = player.visualFacing = -1;
  scene.interactionHeading = { x: -1, y: 0 };
  for (let i = 0; i < 3; i++) scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.lightChatShow.name, 'bull_charge');
  assert.equal(scene.lightChatShow.actor.id, bull.id);
  listener.seat = { item: scene.furniture.find(item => item.id === speaker.id),
    slot: { pose: 'idle', seat: { x: 810, y: 555 }, exit: { x: 810, y: 555 }, facing: 1 } };
  listener.musicListening = true;
  scene.context.musicPlaying = () => true;
  scene.handleKeyDown({ code: 'ShiftLeft' });
  for (let i = 0; i < 120 && scene.lightChatShow?.phase !== 'dizzy'; i++) {
    assert.equal(listener.musicListening, true, JSON.stringify([i, listener.seat, listener.activity]));
    scene.fixedUpdate(FIXED_DT);
  }
  assert.equal(scene.lightChatShow?.phase, 'dizzy');
  assert.deepEqual(new Set(scene.lightChatShow.falls.keys()), new Set([bull, listener]));
  assert.ok(Math.abs(player.y - 555) > 80);
  assert.equal(player.x, 680);
  assert.equal(scene.lightChatLocksPlayer(), false);
  assert.equal(listener.seat, null);
  assert.ok(!listener.transition);
  assert.equal(listener.musicListening, false);
  assert.ok(scene.effects.effects.some(fx => fx.actor === listener && fx.owner === scene.lightChatShow));
});

test('distant primary action runs around an obstacle, consumes arrival once and drops a stale ID', () => {
  const { scene, keys, state } = sceneFixture([]);
  const id = 'walker';
  const actions = [];
  scene.context.interact = (target, { action }) => actions.push([target?.id, action]);
  scene.syncShellState({ ...state, residents: [{ id, name: 'Walker' }] });
  const actor = scene.companions[0];
  resetMovement(scene.player, { x: 500, y: 620 });
  resetMovement(actor, { x: 800, y: 620 });
  actor.nextAction = Infinity;
  scene.boxes = [...scene.boxes, { left: 620, right: 675, top: 545, bottom: 673 }];
  scene.activateInteraction('interact', actor, { approach: true });
  assert.equal(scene.approach?.id, 'c:' + id);
  assert.equal(actions.length, 0);
  const initiator = scene.player;
  for (let i = 0; i < 310; i++) {
    const before = { x: initiator.x, y: initiator.y };
    scene.fixedUpdate(FIXED_DT);
    assert.ok(clearSegment(before, initiator, initiator.radius, FLOOR, scene.boxes));
  }
  assert.deepEqual(actions, [[id, 'interact']]);
  resetMovement(initiator, { x: 500, y: 620 });
  scene.activateInteraction('interact', actor, { approach: true });
  keys.add('ArrowDown');
  scene.fixedUpdate(FIXED_DT);
  keys.clear();
  assert.equal(scene.approach, null);
  scene.activateInteraction('interact', actor, { approach: true });
  assert.ok(scene.approach);
  scene.syncShellState({ ...state, residents: [] });
  assert.equal(scene.approach, null);
  assert.deepEqual(actions, [[id, 'interact']]);
});

test('an active invitation takes precedence, and the last sofa slot belongs to a single caller', () => {
  const { scene, state } = sceneFixture(DEFAULT_FURNITURE);
  const residents = ['one', 'two'].map(id => ({ id, companionId: id, name: id }));
  scene.syncShellState({ ...state, residents });
  const [one, two] = scene.companions;
  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  const spot = scene.furnitureApproachPoints(sofa)[0];
  resetMovement(scene.player, spot);
  resetMovement(one, { x: sofa.x + 146, y: sofa.y + 62 });
  resetMovement(two, { x: sofa.x - 184, y: sofa.y + 34 });
  one.nextAction = two.nextAction = Infinity;
  const calls = [];
  scene.context.interact = (target, { action }) => calls.push([target.id, action]);
  const near = { x: spot.x - 48, y: spot.y };
  resetMovement(two, near);
  two.intimacy = { name: 'invite_offer', invitation: 'inviteGames', until: scene.time + 4 };
  scene.handleKeyDown({ code: 'KeyF' });
  assert.deepEqual(calls, [[two.id, 'inviteGames']]);
  assert.equal(two.intimacy, null);
  resetMovement(two, { x: sofa.x - 184, y: sofa.y + 34 });
  assert.ok(scene.sit(sofa));
  for (let i = 0; i < 32; i++) scene.fixedUpdate(FIXED_DT);
  assert.equal(scene.player.seat?.item, sofa);
  scene.handleKeyDown({ code: 'KeyF' });
  assert.equal(scene.player.gesture.name, 'seat-pat');
  const invited = [one, two].find(actor => actor.pendingSeat);
  assert.equal(invited?.pendingSeat?.item, sofa);
  assert.notEqual(invited.pendingSeat.slot.slotIndex, scene.player.seat.slot.slotIndex);
  scene.handleKeyDown({ code: 'KeyF' });
  assert.equal([one, two].filter(actor => actor.pendingSeat).length, 1);
  scene.stand();
  scene.fixedUpdate(FIXED_DT);
  assert.equal(invited.pendingSeat, null, 'standing releases the incoming reservation');
  assert.equal(invited.intimacy, null);
});

test('beckoning a standing companion uses a walkable route and cancels if the player leaves', () => {
  const { scene, state } = sceneFixture([]);
  scene.syncShellState({ ...state, residents: [{ id: 'beckoned', name: 'Companion' }] });
  const actor = scene.companions[0];
  actor.nextAction = Infinity;
  resetMovement(scene.player, { x: 500, y: 620 });
  resetMovement(actor, { x: 740, y: 620 });
  scene.boxes = [...scene.boxes, { left: 607, right: 657, top: 545, bottom: 673 }];
  assert.equal(scene.secondaryAction(actor), null);
  scene.handleKeyDown({ code: 'KeyF' });
  assert.equal(scene.player.gesture.name, 'reach');
  assert.equal(actor.intimacy?.name, 'beckon');
  for (let i = 0; i < 300 && actor.intimacy?.name === 'beckon'; i++) {
    const previous = { x: actor.x, y: actor.y };
    scene.fixedUpdate(FIXED_DT);
    assert.ok(clearSegment(previous, actor, actor.radius, FLOOR, scene.boxes));
  }
  assert.equal(actor.intimacy?.name, 'beckon_arrived');
  assert.ok(scene.canUserPat(actor));
  resetMovement(actor, { x: 740, y: 620 });
  actor.intimacy = null;
  scene.handleKeyDown({ code: 'KeyF' });
  resetMovement(scene.player, { x: 430, y: 620 });
  scene.fixedUpdate(FIXED_DT);
  assert.equal(actor.intimacy, null);
  assert.deepEqual(actor.route, []);
});

test('petting treatment is tied to the player and expires without consuming the action', () => {
  const { scene } = sceneFixture([]);
  const actor = createEntity({ x: scene.player.x - 70, y: scene.player.y, resident: { name: '伙伴' } });
  scene.companions = [actor];
  scene.time = 5;
  actor.state = 'happy';
  assert.equal(scene.isUserIntimacyActive(), false);
  actor.userPatUntil = 6;
  assert.equal(scene.isUserIntimacyActive(), true);
  actor.x -= 440;
  assert.equal(scene.isUserIntimacyActive(), false);
  actor.x += 440;
  scene.time = 6;
  assert.equal(scene.isUserIntimacyActive(), false);
  actor.intimacy = { name: 'tietie', until: 7 };
  assert.equal(scene.isUserIntimacyActive(), false);
  actor.intimacy.withPlayer = true;
  assert.equal(scene.isUserIntimacyActive(), true);
  actor.x -= 300;
  assert.equal(scene.isUserIntimacyActive(), false);
  actor.x += 300;
  actor.intimacy = null;
  scene.lockBondTarget(actor);
  assert.equal(scene.isUserIntimacyActive(), true);
  scene.time = 8.8;
  assert.equal(scene.isUserIntimacyActive(), false);
});

test('a rear reaction clears the face being petted without moving attention badges', () => {
  const { scene } = sceneFixture([]);
  scene.spriteFor = () => ({ recommendedHeightPx: 100, anchorY: 1 });
  scene.time = 5;
  const front = { x: 640, y: 570, depth: 570, z: 0, state: 'happy', userPatUntil: 6 };
  const rear = { x: 640, y: 550, depth: 550, z: 0, reaction: { text: '借过', until: 6 } };
  front.original = front;
  rear.original = rear;
  const transform = { x: 640, y: 500, rotation: 0, scaleX: 1, scaleY: 1,
    box: { x: -40, y: -100, width: 80, height: 100 } };
  const shapes = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, fill() {}, fillText() {},
    measureText: () => ({ width: 45 }),
    roundRect: (x, y, width, height) => shapes.push({ kind: 'bubble', x, y, width, height }),
    arc: (x, y) => shapes.push({ kind: 'badge', x, y }),
  };
  scene.drawLabels(ctx, [rear, front], [{ entity: front, transform }]);
  assert.equal(shapes[0].y + shapes[0].height, 397);
  for (const status of ['awaiting-approval', 'asking']) {
    rear.status = { status };
    shapes.length = 0;
    scene.drawLabels(ctx, [rear, front], [{ entity: front, transform }]);
    assert.equal(shapes[0].y + shapes[0].height, 397);
    assert.deepEqual(shapes.at(-1), { kind: 'badge', x: 640, y: 432 });
  }
});

test('ground halo follows the floor point, seat front, and visible furniture base', () => {
  const actor = {};
  const row = { entity: actor, transform: { x: 50, y: 80, height: 20 } };
  assert.deepEqual(groundHaloGeometry(row), { x: 50, y: 100, rx: 30, ry: 9 });
  actor.seat = { slot: { seat: { x: 50, y: 100 }, exit: { x: 60, y: 150 } } };
  assert.deepEqual(groundHaloGeometry(row, 126), { x: 50, y: 122, rx: 32, ry: 10 });
  const furniture = { kind: 'lounge-sofa', y: 97 };
  assert.deepEqual(groundHaloGeometry({ entity: furniture, bounds: { x: 0, y: 0, width: 200, height: 100 } }),
    { x: 100, y: 102, rx: 86, ry: 17.2 });
  const strokes = [], rings = [];
  const ctx = { globalAlpha: 1, save() { this.saved = this.globalAlpha; }, restore() { this.globalAlpha = this.saved; },
    translate() {}, scale() {}, createRadialGradient: () => ({ addColorStop() {} }), arc() {},
    beginPath() {}, fill() {}, stroke() { rings.push([this.strokeStyle, this.lineWidth, this.globalAlpha]); },
    ellipse(...args) { strokes.push(args); } };
  const geometry = groundHaloGeometry(row, 126);
  const draw = (time, motion, evening = false) => drawGroundHalo(ctx, geometry, '#789afb', { time, motion, evening });
  draw(1, false); draw(2, false); draw(1, true); draw(2, true); draw(1, false, true);
  assert.deepEqual(strokes[0], strokes[1]);
  assert.notDeepEqual(strokes[2], strokes[3]);
  assert.ok(rings[0][1] > rings[1][1]);
  assert.notEqual(rings[0][0], rings[1][0]);
  assert.ok(rings[9][2] > rings[1][2]);
});

test('floor selection is drawn after all rugs and before sprites or ghosts, even on a bare floor', () => {
  const { scene, state } = sceneFixture([], new Map([['living_room_floor_topdown', { image: 'floor' }]]));
  scene.state = { ...state, mode: 'roam', lighting: 'evening' };
  scene.context.landmarkColors = () => ({ accent: '#80aaff' });
  const row = (kind, image, depth) => ({ entity: { original: {}, kind, depth },
    asset: { image }, transform: { x: 20, y: 30, height: 0, scaleX: 1, scaleY: 1,
      box: { x: 0, y: 0, width: 18, height: 20 } } });
  const person = row(undefined, 'person', 50);
  scene.getBondTarget = () => person.entity.original;
  const order = [];
  scene.drawEvening = () => order.push('evening');
  scene.drawLabels = () => order.push('labels');
  scene.effects.render = () => order.push('effects');
  scene.effects.afterimages = [{ life: .2, depth: -100, layers: [{ asset: { image: 'ghost' }, matrix: [] }] }];
  const ctx = new Proxy({ canvas: {}, globalAlpha: 1, drawImage: image => order.push(image),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }), stroke: () => order.push('halo') },
  { get: (target, key) => target[key] ?? (() => {}) });
  for (const rugs of [[], [row('rug-rect', 'rug1'), row('rug-rect', 'rug2')]]) {
    order.length = 0;
    scene.spriteRows = () => ({ actors: [], visualItems: [], rows: [...rugs, person] });
    scene.render(ctx, 1);
    assert.deepEqual(order, ['floor', ...rugs.map(rug => rug.asset.image), 'halo', 'halo', 'ghost', 'person', 'evening', 'effects', 'labels']);
  }
  assert.doesNotMatch(readFileSync(new URL('../public/world/engine/entities.js', import.meta.url), 'utf8'), /shadowBlur|#fff1aa/);
});

test('W targets the computer while F and D remain partner actions', () => {
  const { scene } = sceneFixture();
  const host = scene.furniture.find(item => item.kind === 'host-pc');
  const speaker = scene.furniture.find(item => item.kind === 'music-speaker');
  const calls = [];
  scene.context.interact = (target, details) => calls.push([target.kind, details.action]);
  scene.state.immersive = true;
  for (const fixture of [host, speaker]) {
    resetMovement(scene.player, scene.furnitureApproachPoints(fixture)[0]);
    scene.interactionHeading = { x: 0, y: -1 };
    assert.equal(scene.getActionTarget('interact'), null);
    assert.equal(scene.secondaryAction(fixture), null);
    assert.equal(scene.getActionTarget('furniture'), fixture);
    scene.handleKeyDown({ code: 'KeyF' });
    scene.handleKeyDown({ code: 'KeyD' });
    scene.handleKeyDown({ code: 'KeyW' });
  }
  assert.deepEqual(calls, [[host.kind, 'furniture'], [speaker.kind, 'furniture']]);
  resetMovement(scene.player, { x: host.x + 98, y: host.y });
  assert.equal(scene.isAtHostPc(host), false);
});

function crowdedRoom(count, items = []) {
  const { scene, state, keys } = sceneFixture(items, new Map(), false, allRigs);
  scene.syncShellState({ ...state, residents: Array.from({ length: count }, (_, i) =>
    ({ id: 'crowd-' + i, name: 'Companion ' + i })) });
  scene.companionMood = () => 'idle';
  scene.socialAt = Infinity;
  for (const actor of scene.companions) actor.nextAction = Infinity;
  return { scene, player: scene.player, companions: scene.companions, keys };
}

function gestureFixture(motion = false) {
  const assets = new Map(worldManifest.assets.filter(asset => ['character', 'character-part'].includes(asset.category))
    .map(asset => [asset.id, { ...asset, image: {}, mask: Uint8Array.of(255) }]));
  assets.set('living_room_floor_topdown', { image: {} });
  const { scene, state, keys } = sceneFixture([], assets, motion, allRigs);
  scene.syncShellState({ ...state, residents: [{ id: 'gpt', companionId: 'gpt' }, { id: 'claude', companionId: 'claude' }] });
  scene.companionMood = () => 'idle';
  scene.context.landmarkColors = () => ({ accent: '#fff', panel: '#000', ink: '#fff' });
  const [actor, other] = scene.companions;
  const player = scene.player;
  resetMovement(player, { x: 570, y: 570 });
  resetMovement(actor, { x: 640, y: 570 });
  resetMovement(other, { x: 950, y: 570 });
  const hints = [];
  const drawKeyHint = scene.drawKeyHint.bind(scene);
  scene.drawKeyHint = (ctx, x, y, actions, description) => {
    hints.push({ x, y, actions, description });
    drawKeyHint(ctx, x, y, actions, description);
  };
  const ctx = new Proxy({ canvas: { width: 1376, height: 768 }, globalAlpha: 1, measureText: () => ({ width: 45 }),
    createRadialGradient: () => ({ addColorStop() {} }) }, {
    get(target, key) { return target[key] ?? (() => {}); },
  });
  const render = (alpha = 1) => {
    hints.length = 0;
    scene.render(ctx, alpha);
    return hints;
  };
  return { scene, player, actor, other, keys, render };
}

test('D uses symmetric rendered lower edges for all standing and seated combinations', () => {
  for (const playerSits of [false, true]) for (const actorSits of [false, true]) {
    const { scene, player, actor, render } = gestureFixture();
    const sofa = x => ({ item: { kind: 'lounge-sofa', y: 570 },
      slot: { pose: 'sit', seat: { x, y: 570 }, exit: { x, y: 570 }, depthOffset: 1 } });
    if (playerSits) player.seat = sofa(player.x);
    if (actorSits) actor.seat = sofa(actor.x);
    scene.context.rigs = new Map();
    const bottomOffset = entity => {
      const asset = scene.spriteFor(entity);
      return (1 - asset.anchorY) * (entity.height ?? asset.recommendedHeightPx);
    };
    const baseline = player.y + bottomOffset(player) - bottomOffset(actor);
    const yLimit = Math.sqrt(125 ** 2 - (actor.x - player.x) ** 2);
    for (const side of [-1, 1]) {
      scene.resetInteraction();
      resetMovement(actor, { x: actor.x, y: baseline + side * (yLimit + .1) });
      render();
      assert.equal(scene.getActionTarget('secondary'), null);
      resetMovement(actor, { x: actor.x, y: baseline + side * (yLimit - .1) });
      assert.ok(render().some(hint => hint.actions.includes('secondary') && hint.x === actor.x));
      assert.equal(scene.getActionTarget('secondary'), actor);
    }
  }
});

test('D and its prompt use the drawn interpolation, recovery, rig and seat-exit lift', () => {
  const { scene, player, actor, render } = gestureFixture(true);
  player.recoveryOffset = { x: 0, y: 40 };
  player.z = 30;
  player.y += 20;
  actor.activity = { type: 'editingFiles' };
  scene.companionMood = () => 'busy';
  actor.transition = { entering: false, reservation: { item: { y: 550 }, slot: { depthOffset: 1 } } };
  actor.y += 145;
  actor.z = 28;
  render(.5);
  const rows = scene.renderedSprites;
  const playerRow = rows.find(row => row.entity.original === player);
  const actorRow = rows.find(row => row.entity.original === actor);
  assert.ok(playerRow.transform.layers);
  assert.equal(playerRow.transform.y, player.previous.y + 10 + 40 - 15);
  assert.equal(actorRow.transform.y, actor.previous.y + 72.5 - 14);
  for (const row of [playerRow, actorRow]) {
    assert.equal(scene.gesturePoint(row.entity.original, rows).y, row.bounds.y + row.bounds.height);
  }
  assert.ok(Math.hypot(player.x - actor.x, player.y - actor.y) > 135);
  assert.equal(scene.getActionTarget('secondary'), actor);
  assert.ok(render(.5).some(hint => hint.x === actor.x && hint.actions.includes('secondary')));
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo.target, actor);
});

test('D from side after either vertical arrow, above and below, and while facing away', () => {
  for (const code of ['ArrowUp', 'ArrowDown']) {
    const { scene, player, actor, keys, render } = gestureFixture();
    keys.add(code);
    scene.stepPlayer(FIXED_DT);
    resetMovement(player, { x: 570, y: 570 });
    render();
    // The coordinate used by D is the pose's lower edge, including its manifest anchor.
    actor.y += scene.gesturePoint(player, scene.renderedSprites).y -
      scene.gesturePoint(actor, scene.renderedSprites).y;
    assert.ok(render().some(hint => hint.x === actor.x && hint.actions.includes('secondary')));
    scene.handleKeyDown({ code: 'KeyD' });
    assert.equal(scene.teaseCombo.target, actor);
    scene.resetInteraction();
    player.facing = -1;
    render();
    assert.equal(scene.getActionTarget('secondary'), null);
    resetMovement(actor, { x: player.x, y: player.y + (code === 'ArrowUp' ? -80 : 80) });
    scene.stepPlayer(FIXED_DT);
    render();
    assert.equal(scene.getActionTarget('secondary'), actor);
  }
});

test('D follows the rendered standee or custom expression and hides the prompt when D is blocked', () => {
  const { scene, player, actor, render } = gestureFixture();
  const standee = { image: { naturalWidth: 100, naturalHeight: 100 }, width: 90, height: 100,
    anchorX: .5, anchorY: 1, recommendedHeightPx: 100, standee: true };
  const expression = { ...standee, standee: false, width: 88, height: 130, recommendedHeightPx: 130 };
  scene.context.assets.set('test_standee', standee);
  actor.spriteSet = { idle: 'test_standee' };
  actor.rigBase = null;
  render();
  assert.equal(scene.gesturePoint(actor, scene.renderedSprites).height, 100);
  assert.equal(scene.gesturePoint(actor, scene.renderedSprites).y, actor.y);
  const path = 'assets/custom';
  actor.resident.bondPack = { expressions: { happy: path } };
  actor.lightChatBubble = { until: scene.time + 1, slot: 'happy', text: 'Hello' };
  scene.bondSprites.set(bondAssetUrl(path), expression);
  render();
  assert.equal(scene.gesturePoint(actor, scene.renderedSprites).height, 130);
  assert.equal(scene.getActionTarget('secondary'), actor);
  scene.state.workbenchAttention = true;
  assert.ok(!render().some(hint => hint.actions.includes('secondary')));
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo, null);
  assert.equal(player.gesture, null);
});

test('D prompt follows hold, selected targets and legal combos even through cosmetic hops', () => {
  const { scene, player, actor, other, render } = gestureFixture(true);
  scene.context.autonomousRandom = () => .9; // Exercise the normal D2 hop.
  resetMovement(actor, { x: player.x + 72, y: player.y + 97 });
  render();
  assert.equal(scene.getActionTarget('secondary'), actor);
  resetMovement(other, { x: player.x + 42, y: player.y });
  assert.ok(render().some(hint => hint.x === actor.x && hint.actions.includes('secondary')));
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo.target, actor);
  scene.time += .3;
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo.stage, 2);
  scene.time += .2;
  actor.intimacy = null;
  resetMovement(actor, { x: player.x + 72, y: player.y + 104 });
  assert.ok(render().some(hint => hint.x === actor.x && hint.actions.includes('secondary')));
  const playerRow = scene.renderedSprites.find(row => row.entity.original === player);
  const actorRow = scene.renderedSprites.find(row => row.entity.original === actor);
  assert.ok(playerRow.entity.bonePose?.z > 0);
  assert.ok(Math.hypot(playerRow.transform.x - actorRow.transform.x,
    playerRow.bounds.y + playerRow.bounds.height - actorRow.bounds.y - actorRow.bounds.height) > 135);
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo.stage, 3);
  assert.equal(scene.teaseCombo.target, actor);
  const cycle = gestureFixture();
  resetMovement(cycle.other, { x: cycle.player.x - 55, y: cycle.player.y });
  cycle.render();
  cycle.scene.handleKeyDown({ code: 'KeyQ' });
  const selected = cycle.scene.interaction.selected;
  assert.ok(selected);
  assert.ok(cycle.render().some(hint => hint.x === selected.x && hint.actions.includes('secondary')));
  cycle.scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(cycle.scene.teaseCombo.target, selected);
});

test('a 116px player dash passes about four of nine companions and moves the landing group aside', () => {
  const { scene, player, companions } = crowdedRoom(9);
  resetMovement(player, { x: 540, y: 550 });
  companions.forEach((actor, i) => resetMovement(actor, { x: 575 + i * 34, y: 550 }));
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let frame = 0; frame < 10; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(Math.abs(player.x - 656) < 1e-8, JSON.stringify([player.x, player.y, player.dash?.passage.end]));
  assert.equal(player.dash, null);
  assert.equal(companions.filter(actor => actor.x < player.x).length >= 3, true);
  assert.equal(companions.at(-1).x, 847);
  assert.ok(Math.hypot(companions[3].x - 677, companions[3].y - 550) >= 4);
  for (const actor of companions) assert.ok(Math.hypot(player.x - actor.x, player.y - actor.y) >= player.radius + actor.radius - 1e-8);
});

test('three fixed dashes get past a nine-companion line pressed against a wall or fixture', () => {
  for (const obstacle of ['wall', 'fixture']) {
    const { scene, player, companions } = crowdedRoom(9);
    const end = obstacle === 'wall' ? clampToFloor({ x: 2000, y: 548 }, player.radius, FLOOR).x : 982;
    scene.boxes = obstacle === 'wall' ? [] : [{ left: 1000, right: 1100, top: 480, bottom: 620 }];
    resetMovement(player, { x: end - 319, y: 548 });
    companions.forEach((actor, i) => resetMovement(actor, { x: end - 278 + i * 34, y: 548 }));
    for (let dash = 0; dash < 3; dash++) {
      const start = player.x;
      assert.ok(scene.triggerDash(player, { x: 1, y: 0 }), obstacle);
      for (let frame = 0; frame < 38; frame++) {
        const from = { x: player.x, y: player.y };
        scene.fixedUpdate(FIXED_DT);
        assert.ok(player.x >= from.x - 1e-8, obstacle);
        assert.ok(clearSegment(from, player, player.radius, FLOOR, scene.boxes), obstacle);
      }
      assert.ok(Math.abs(player.x - Math.min(start + ROOM_DASH.distance, end)) < .02, JSON.stringify({ obstacle, dash, x: player.x, y: player.y, start, end }));
      for (const actor of companions) {
        assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes), obstacle);
        assert.ok(Math.hypot(player.x - actor.x, player.y - actor.y) >= player.radius + actor.radius - 1e-8, obstacle);
      }
    }
    assert.ok(companions.every(actor => actor.x <= player.x + 2), obstacle);
  }
});

test('the player dashes through transitioning and dashing partners, preserving the seat state', () => {
  const { scene, player, companions } = crowdedRoom(5);
  const [first, inTransition, dashing, fourth, fifth] = companions;
  resetMovement(player, { x: 550, y: 567 });
  companions.forEach((actor, i) => resetMovement(actor, { x: 586 + i * 34, y: 567 }));
  const item = { kind: 'lounge-sofa' };
  const slot = { pose: 'sit', seat: { x: 620, y: 540 }, exit: { x: 620, y: 567 }, facing: 1 };
  scene.beginSeatTransition(inTransition, { item, slot }, true);
  const reservation = inTransition.transition.reservation;
  scene.syncRigState(dashing);
  assert.ok(startDash(dashing, { x: 0, y: 1 }));
  stepDash(dashing, FIXED_DT, FLOOR, scene.boxes);
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let frame = 0; frame < 16; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(player.x >= 665, JSON.stringify({ player: [player.x, player.y] }));
  assert.equal(player.dash, null);
  assert.equal(inTransition.seat, reservation);
  assert.deepEqual([inTransition.x, inTransition.y], [620, 540]);
  assert.ok(dashing.y > 567);
  assert.ok([first, fourth, fifth].every(other => Math.hypot(player.x - other.x, player.y - other.y) >= 35 - 1e-8));
});

test('click routing takes a clear detour when there is room', () => {
  const { scene, player, companions } = crowdedRoom(2);
  resetMovement(player, { x: 550, y: 590 });
  resetMovement(companions[0], { x: 650, y: 590 });
  resetMovement(companions[1], { x: 680, y: 590 });
  const goal = { x: 815, y: 590 };
  scene.walkTo(goal);
  assert.ok(player.route.some(point => Math.abs(point.y - 590) > 30));
  for (let frame = 0; frame < 150; frame++) {
    scene.fixedUpdate(FIXED_DT);
    assert.equal(player.dash, null);
  }
  assert.ok(Math.hypot(player.x - goal.x, player.y - goal.y) < 1);
});

test('clicking the computer dashes down and then left through a packed L-shaped passage', () => {
  const host = { id: 'computer', kind: 'host-pc', x: 497, y: 672 };
  const speaker = { id: 'music', kind: 'music-speaker', x: 680, y: 678 };
  const { scene, player, companions } = crowdedRoom(9, [host, speaker]);
  scene.boxes = [
    { left: 0, right: 735, top: 322, bottom: 681 },
    { left: 790, right: 1376, top: 322, bottom: 753 },
  ];
  resetMovement(player, { x: 762, y: 424 });
  companions.forEach((actor, i) => resetMovement(actor, i < 6
    ? { x: 762, y: 460 + i * 39 } : { x: 702 - (i - 6) * 43, y: 714 }));
  scene.hit = () => scene.furniture.find(item => item.kind === 'host-pc');
  const interactions = [];
  scene.context.interact = (target, details) => interactions.push([target.kind, details.action]);
  scene.handlePointerDown({ x: 497, y: 672 });
  assert.ok(scene.approach);
  const directions = [];
  let previousDash;
  let flipCount = 0;
  for (let frame = 0; frame < 550 && !interactions.length; frame++) {
    const { x, y, facing } = player;
    scene.fixedUpdate(FIXED_DT);
    if (player.dash && player.dash !== previousDash) directions.push([player.dash.x, player.dash.y]);
    previousDash = player.dash;
    if (player.facing !== facing) flipCount++;
    assert.ok(clearSegment({ x, y }, player, player.radius, FLOOR, scene.boxes));
  }
  const down = directions.findIndex(([x, y]) => Math.abs(x) < .5 && y > .7);
  const left = directions.findIndex(([x, y]) => x < -.7 && Math.abs(y) < .6);
  assert.ok(down >= 0 && left > down, JSON.stringify({ directions, player: [player.x, player.y] }));
  assert.deepEqual(interactions, [['host-pc', 'furniture']]);
  assert.ok(flipCount <= 3, 'faces consistently while stalled and turning around the corner');
});

test('automatic route dashes preserve the hand train and manual Shift releases it', () => {
  const { scene, player, companions, keys } = crowdedRoom(4);
  scene.boxes = [
    { left: 0, right: 1376, top: 322, bottom: 520 },
    { left: 0, right: 1376, top: 575, bottom: 753 },
  ];
  resetMovement(player, { x: 590, y: 547 });
  const [friend, ...blockers] = companions;
  resetMovement(friend, { x: 545, y: 547 });
  blockers.forEach((actor, i) => resetMovement(actor, { x: 625 + 39 * i, y: 547 }));
  assert.ok(scene.handTrain.join(friend, 0));
  scene.walkTo({ x: 830, y: 547 });
  let dashed = false;
  for (let frame = 0; frame < 100; frame++) {
    scene.fixedUpdate(FIXED_DT);
    dashed ||= !!player.dash?.automatic;
    assert.ok(scene.handTrain.has(friend));
  }
  assert.equal(dashed, true);
  assert.ok(player.x > 800);
  keys.add('ArrowRight');
  scene.handleKeyDown({ code: 'ShiftLeft' });
  scene.fixedUpdate(FIXED_DT);
  assert.ok(player.dash && !player.dash.automatic);
  assert.equal(scene.handTrain.has(friend), false);
});

test('an empty D press and a nearby invitation preserve the combo after leaving a speaker', () => {
  const { scene, player, companions } = crowdedRoom(2, DEFAULT_FURNITURE);
  const [listener, inviter] = companions;
  const speaker = scene.furniture.find(item => item.kind === 'music-speaker');
  scene.context.musicPlaying = () => true;
  const slot = furnitureSlots(speaker)[0];
  listener.seat = { item: speaker, slot };
  resetMovement(listener, slot.seat);
  listener.musicListening = true;
  resetMovement(player, { x: speaker.x - 62, y: speaker.y - 63 });
  resetMovement(inviter, { x: player.x - 35, y: player.y - 25 });
  player.facing = 1;
  scene.handleKeyDown({ code: 'KeyD' });
  const combo = scene.teaseCombo;
  assert.equal(combo.stage, 1);
  assert.equal(combo.target, listener);
  assert.equal(combo.seatItem, speaker);
  assert.ok(scene.interactionHeading.y > 0);
  inviter.intimacy = { name: 'invite_offer', invitation: 'inviteMusic', until: scene.time + 4 };
  listener.seat = null;
  const start = { x: listener.x, y: listener.y };
  resetMovement(listener, { x: player.x + 200, y: player.y });
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo, combo);
  resetMovement(listener, start);
  scene.interactionHeading = { x: -1, y: 0 };
  assert.equal(scene.getActionTarget('secondary'), listener);
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo.stage, 2);
  scene.handleKeyDown({ code: 'KeyD' });
  assert.equal(scene.teaseCombo.stage, 3);
  assert.equal(inviter.intimacy.name, 'invite_offer');
});

test('fixed landings shift sideways from a seat transition and can propagate a push down a narrow line', () => {
  const { scene, player, companions } = crowdedRoom(5);
  resetMovement(player, { x: 540, y: 550 });
  const [seating, ...others] = companions;
  resetMovement(seating, { x: 656, y: 550 });
  others.forEach((actor, i) => resetMovement(actor, { x: 900 + 45 * i, y: 600 }));
  const slot = { pose: 'sit', seat: { x: 656, y: 546 }, exit: { x: 656, y: 550 }, facing: 1 };
  scene.beginSeatTransition(seating, { item: { kind: 'lounge-sofa' }, slot }, true);
  const reservation = seating.transition.reservation;
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let frame = 0; frame < 38; frame++) {
    const x = player.x;
    scene.fixedUpdate(FIXED_DT);
    assert.ok(player.x >= x - 1e-8);
  }
  assert.equal(seating.seat, reservation);
  assert.ok(Math.hypot(player.x - 656, player.y - 546) >= 35 - 1e-8);
  assert.ok(Math.hypot(player.x - 656, player.y - 550) < 43);

  scene.boxes = [
    { left: 0, right: 1376, top: 322, bottom: 526 },
    { left: 0, right: 1376, top: 574, bottom: 753 },
  ];
  resetMovement(player, { x: 540, y: 550 });
  seating.seat = null;
  companions.forEach((actor, i) => resetMovement(actor, { x: 600 + i * 34, y: 550 }));
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }));
  for (let frame = 0; frame < 10; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(Math.abs(player.x - 656) < 1e-8);
  assert.ok(Math.abs(companions[0].x - 600) >= 4 || Math.abs(companions[3].x - 702) >= 4,
    'a companion outside the landing circle also gives way');
  for (const actor of companions) {
    assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes));
    assert.ok(Math.hypot(player.x - actor.x, player.y - actor.y) >= 35 - 1e-8);
  }
});

test('automatic dash cannot land on a linked companion after the player turns back', () => {
  const { scene, player, companions: [friend] } = crowdedRoom(1);
  resetMovement(player, { x: 540, y: 550 });
  resetMovement(friend, { x: 656, y: 550 });
  assert.ok(scene.handTrain.join(friend, 0));
  assert.ok(scene.triggerDash(player, { x: 1, y: 0 }, undefined, { automatic: true, keepRoute: true }));
  for (let frame = 0; frame < 12; frame++) scene.fixedUpdate(FIXED_DT);
  assert.ok(scene.handTrain.has(friend));
  assert.equal(player.dash, null);
  assert.ok(Math.hypot(player.x - friend.x, player.y - friend.y) >= 35 - 1e-8);
});

test('speaker accepts W on all eight walkable sides independently of facing', () => {
  const item = { id: 'speaker', kind: 'music-speaker', x: 750, y: 570 };
  const { scene } = sceneFixture([item]);
  const speaker = scene.furniture[0];
  const calls = [];
  scene.context.interact = (...args) => calls.push(args);
  for (const spot of scene.furnitureApproachPoints(speaker)) {
    resetMovement(scene.player, spot);
    assert.ok(isWalkable(spot, scene.player.radius, FLOOR, scene.boxes));
    scene.interactionHeading = { x: Math.sign(spot.x - item.x), y: Math.sign(spot.y - item.y) };
    assert.equal(scene.getActionTarget('furniture'), speaker);
    scene.handleKeyDown({ code: scene.state.keybinds.furniture });
  }
  assert.equal(calls.length, 8);
  assert.ok(calls.every(([target, detail]) => target === speaker && detail.action === 'furniture'));
  assert.deepEqual(furnitureSlots(speaker).map(slot => slot.pose), ['idle', 'idle']);
});

test('the partner hint renders S / D / F and tracks rebound keys in that order', () => {
  const { scene, render } = gestureFixture(true);
  assert.ok(render().some(hint => hint.actions.join(' ') === 'lightChat secondary interact'));
  const labels = [];
  const ctx = new Proxy({ measureText: () => ({ width: 50 }), fillText: label => labels.push(label) }, {
    get(target, key) { return target[key] ?? (() => {}); },
  });
  const actions = ['lightChat', 'secondary', 'interact'];
  scene.drawKeyHint(ctx, 0, 0, actions);
  scene.state.keybinds = { ...scene.state.keybinds, lightChat: 'KeyZ', secondary: 'KeyX', interact: 'KeyV' };
  scene.drawKeyHint(ctx, 0, 0, actions);
  assert.deepEqual(labels, ['[S / D / F]', '[Z / X / V]']);
});

test('occluding furniture fades and recovers while a rug stays opaque', () => {
  const { scene, player } = gestureFixture();
  const make = (original, depth, kind) => ({ entity: { original, depth, kind }, bounds: { x: 0, y: 0, width: 70, height: 90 } });
  const playerRow = make(player, 480);
  const furniture = make({}, 490, 'collab-whiteboard');
  const rug = make({}, 490, 'rug-rect');
  scene.time += .08;
  scene.fadeOccludingFurniture([playerRow, furniture, rug], true);
  assert.ok(furniture.entity.opacity > .4 && furniture.entity.opacity < 1);
  scene.time += .6;
  scene.fadeOccludingFurniture([playerRow, furniture, rug], true);
  assert.equal(furniture.entity.opacity, .4);
  assert.equal(rug.entity.opacity ?? 1, 1);
  playerRow.entity.depth = 500;
  scene.time += .08;
  scene.fadeOccludingFurniture([playerRow, furniture, rug], true);
  assert.ok(furniture.entity.opacity > .4 && furniture.entity.opacity < 1);
  scene.time += .6;
  scene.fadeOccludingFurniture([playerRow, furniture, rug], true);
  assert.equal(furniture.entity.opacity, 1);
});

test('embrace puts the native outer arm in front of both characters and works with a standee', () => {
  const { scene, player, actor } = gestureFixture(true);
  for (const side of [-1, 1]) for (const standee of [false, true]) {
    resetMovement(player, { x: 570, y: 570 });
    resetMovement(actor, { x: player.x + side * 48, y: 564 });
    player.facing = player.visualFacing = side;
    actor.facing = actor.visualFacing = -side;
    actor.rigBase = standee ? null : actor.spriteSet.idle;
    if (standee) {
      scene.context.assets.set('test_hug_standee', { width: 86, height: 100, anchorX: .5, anchorY: 1,
        recommendedHeightPx: 100, standee: true });
      actor.spriteSet = { idle: 'test_hug_standee' };
    } else {
      actor.spriteSet = { idle: 'gpt_idle' };
      actor.rigBase = 'gpt_idle';
    }
    scene.startInteractionBeat(player, 'tietie_pair', 2.65, { partner: actor, direction: side });
    actor.intimacy = { name: 'tietie', since: scene.time, until: scene.time + 2.65 };
    scene.time += .68;
    const { rows } = scene.spriteRows(1);
    const overlays = scene.layerHugArms(rows, true);
    assert.equal(overlays.get(player).length, standee ? 1 : 2);
    for (const row of rows.filter(row => row.bodyTransform)) {
      const rig = scene.rigFor(row.entity.original);
      const id = rig.nativeFacing < 0 ? 'arm_r' : 'arm_l';
      const arm = row.transform.layers.find(layer => layer.id === id);
      assert.ok(overlays.get(player).includes(arm));
      assert.equal(Math.sign(arm.matrix[0]), row.entity.facing * rig.nativeFacing);
      assert.ok(!row.bodyTransform.layers.includes(arm));
    }
  }
});

test('the player alone displays the remapped rally hint until the deadline', () => {
  const { scene, actor, other, player, render } = gestureFixture();
  scene.state.keybinds = { ...scene.state.keybinds, secondary: 'KeyV' };
  const hints = () => render().filter(hint => hint.actions.includes('secondary'));
  assert.equal(hints().length, 1);
  scene.handTrain.rally = { candidates: [other], until: scene.time + 1 };
  for (const [language, label] of [['en', 'Regroup'], ['zh', '重新集结']]) {
    scene.context.language = () => language;
    const shown = hints();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].x, player.x);
    assert.deepEqual(shown[0].actions, ['secondary']);
    assert.equal(shown[0].description, label);
    let text;
    const ctx = new Proxy({ fillText(value) { text = value; } }, { get: (t, k) => t[k] ?? (() => {}) });
    LivingRoomScene.prototype.drawKeyHint.call(scene, ctx, 0, 0, shown[0].actions, label);
    assert.equal(text, '[V] ' + label);
  }
  scene.time = scene.handTrain.rally.until;
  assert.equal(hints()[0].x, actor.x);
  assert.equal(scene.handTrain.rally, null);
});

test('flat E presets migrate only while W is free; v4 explicit furniture wins',()=>{
  for (const jump of ['Space','KeyC','KeyV']) for (const cycleTarget of ['KeyQ','KeyT','KeyR']) {
    const flat={jump,cycleTarget,furniture:'KeyE'};
    const migrated=parseSavedKeybinds(JSON.stringify(flat));
    assert.equal(migrated.furniture,'KeyW');assert.equal(migrated.useItem,'KeyE');
    for (const source of [{...flat,forward:'KeyW'}, {version:4,overrides:flat}]) {
      const saved=parseSavedKeybinds(JSON.stringify(source));
      assert.equal(saved.furniture,'KeyE');assert.equal(saved.jump,jump);assert.equal(saved.cycleTarget,cycleTarget);
      assert.equal(new Set(Object.values(saved)).size,14);
    }
  }
});

test('fully customized v4 profiles preserve all twelve original bindings across key permutations',()=>{
  const {useItem,pocket,...baseline}=DEFAULT_KEYBINDS;
  const actions=Object.keys(baseline),pool=[...Object.values(baseline),'KeyE','KeyR','KeyA','Space','KeyZ'];
  let seed=337;
  for(let sample=0;sample<2048;sample++){
    for(let i=pool.length-1;i>0;i--){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const j=seed%(i+1);[pool[i],pool[j]]=[pool[j],pool[i]];
    }
    const overrides=Object.fromEntries(actions.map((id,i)=>[id,pool[i]]));
    const saved=parseSavedKeybinds(JSON.stringify({version:4,overrides}));
    for(const id of actions) assert.equal(saved[id],overrides[id]);
    assert.equal(new Set(Object.values(saved)).size,14);
    assert.deepEqual(parseSavedKeybinds(serializeKeybinds(saved)),saved);
  }
});
