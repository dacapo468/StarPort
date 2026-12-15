import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Camera } from '../public/world/engine/camera.js';
import { BOND_DISCOVERIES, BOND_MEMORY_CLUES } from '../public/world/engine/bond-pack.js';
import { intimacyPat } from '../public/world/engine/intimacy-actions.js';
import { resetMovement } from '../public/world/engine/movement.js';
import { LivingRoomScene, ROOM_WIDTH, ROOM_HEIGHT } from '../public/world/scenes/living-room.js';
import { clearActionCooldowns, DEBUG_ACTIONS, playDebugAction, setDebugMood, stepDebugAction, stopDebugAction } from '../public/world/scenes/debug-actions.js';
import { createDebugSequence } from '../public/world/shell/debug-console.js';
import { BLUR_FPS_KEY, detachedTargetFps, normalizeBlurFps } from '../public/world/shell/window-preferences.js';
import { DEFAULT_KEYBINDS } from '../public/world/catalog.js';

const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
function room({ time = 0, level = 5, members = ['a', 'b'], roomId = 'suite' } = {}) {
  const scene = new LivingRoomScene(), events = [];
  scene.enter({
    camera: new Camera(ROOM_WIDTH, ROOM_HEIGHT), canvas: { dataset: {} }, keys: new Set(),
    assets: new Map(), rigs: new Map(), motion: true, moodRandom: () => .6, musicPlaying: () => true,
    hooks: { resolve: (_name, _detail, value) => value, emit: (name, detail) => events.push({ name, ...detail }) },
  });
  scene.syncShellState({ roomId, mode: 'roam', keybinds: DEFAULT_KEYBINDS, status: () => null,
    residents: members.map(id => ({ id, companionId: id, name: id })),
    bonds: Object.fromEntries(members.map(id => [id, { level }])),
  });
  scene.time = time;
  scene.boxes = [];
  scene.intimacyAt = scene.greetAt = scene.socialAt = Infinity;
  const { player: p, companions: [a, b] } = scene;
  resetMovement(p, { x: 610, y: 615 });
  resetMovement(a, { x: 690, y: 615 });
  if (b) resetMovement(b, { x: 880, y: 640 });
  return { scene, p, a, b, events };
}

test('the blur setting defaults to native refresh and caps only a visible unfocused popup', () => {
  assert.equal(BLUR_FPS_KEY, 'starport-world-blur-fps');
  for (const value of ['0', '15', null, '60']) assert.equal(normalizeBlurFps(value), '60');
  assert.equal(normalizeBlurFps('30'), '30');
  assert.equal(detachedTargetFps('60', {}), 0);
  assert.equal(detachedTargetFps('30', {}), 30);
  for (const state of [{ embedded: true }, { focused: true }, { frozen: true }]) {
    assert.equal(detachedTargetFps('30', state), 0);
  }
  assert.match(read('world/main.js'), /key === BLUR_FPS_KEY[\s\S]*blurFps\.value = normalizeBlurFps\(newValue\)/);
});

test('the secret works only in settings and resets for editing, composition, or inactivity', () => {
  let clock = 0;
  const decoder = createDebugSequence(() => clock);
  const enter = (word, options = { settingsOpen: true }, fields = {}) =>
    [...word].map(key => decoder.push({ key, ...fields }, options)).at(-1);
  assert.equal(enter('debug', { settingsOpen: false }), false);
  assert.equal(enter('DeBuG'), true);
  assert.equal(enter('de'), false);
  assert.equal(enter('b', undefined, { repeat: true }), false);
  assert.equal(enter('b', undefined, { ctrlKey: true }), false);
  assert.equal(enter('bug'), true);
  for (const fields of [{ isComposing: true }, { target: { closest: () => true } }]) {
    enter('de');
    assert.equal(enter('b', undefined, fields), false);
    assert.equal(enter('bug'), false);
  }
  enter('de');
  enter('b', { settingsOpen: true, capturing: true });
  assert.equal(enter('ug'), false);
  enter('de');
  clock += 2501;
  assert.equal(enter('bug'), false);
});

test('a fresh scene restores mood, seats, relative cooldowns and listening by companion ID', () => {
  const original = room({ time: 120 });
  const { scene, p, a, b } = original;
  const sofa = scene.furniture.find(item => item.kind === 'lounge-sofa');
  const slot = scene.usableSlots(a, sofa)[0];
  a.seat = { item: sofa, slot };
  resetMovement(a, slot.seat);
  a.mood = { value: 'pensive', seconds: 14, next: 45, interactions: 2, unattended: 8 };
  a.nextAction = 124.5;
  a.intimacyAt = 130;
  p.facing = p.visualFacing = -1;
  scene.playerIdleTime = 3.4;
  scene.playerBusy = true;
  scene.roomBond.nextCasualAt = 131;
  scene.roomBond.bedtime.lastReminder = 93_000;
  for (const actor of [p, b]) {
    scene.roomBond.listening.set(actor, { anchor: { x: actor.x, y: actor.y }, elapsed: 3, since: 116, holdUntil: 125 });
    scene.roomBond.syncGroup.add(actor);
  }
  scene.roomBond.syncSince = 117;
  const snapshot = JSON.parse(JSON.stringify(scene.exportWorldSnapshot(100_000)));
  const target = room({ members: ['b', 'a', 'c'], time: 9 });
  assert.equal(target.scene.applyWorldSnapshot(snapshot, 100_400), true);
  const [newB, newA, newC] = target.scene.companions;
  assert.deepEqual(newA.mood, a.mood);
  assert.equal(newA.seat.item.id, sofa.id);
  assert.equal(newA.seat.slot.slotIndex, slot.slotIndex);
  assert.equal(newA.nextAction, 13.5);
  assert.equal(newA.intimacyAt, 19);
  assert.equal(target.p.facing, -1);
  assert.equal(target.scene.playerBusy, true);
  assert.equal(target.scene.playerIdleTime, 3.4);
  assert.equal(target.scene.roomBond.nextCasualAt, 20);
  assert.equal(target.scene.roomBond.bedtime.lastReminder, 93_000);
  assert.equal(target.scene.roomBond.listening.get(newB).holdUntil, 14);
  assert.equal(target.scene.roomBond.syncSince, 6);
  assert.equal(target.scene.roomBond.listening.has(newC), false);
  assert.equal(target.scene.applyWorldSnapshot(snapshot, 100_401), false);
  assert.equal(room({ roomId: 'elsewhere' }).scene.applyWorldSnapshot(snapshot, 100_401), false);
  assert.equal(room().scene.applyWorldSnapshot(snapshot, 120_001), false);
  const suspended = { ...snapshot, suspended: true };
  const resumed = room();
  assert.equal(resumed.scene.applyWorldSnapshot(suspended, 100_000 + 86_400_000), true);
  assert.equal(resumed.scene.roomBond.bedtime.lastReminder, 93_000);
  assert.equal(room().scene.applyWorldSnapshot(suspended, 100_000 + 86_400_001), false);
});

test('handoff rebinds a live hug route and preserves a train with a removed member', () => {
  const { scene, a, b } = room({ time: 20 });
  assert.equal(intimacyPat(scene, a, true), 'tietie');
  const duringWalk = JSON.parse(JSON.stringify(scene.exportWorldSnapshot(2000)));
  assert.equal(duringWalk.hug.name, 'tietie_walk');
  const target = room({ time: 6 });
  assert.equal(target.scene.applyWorldSnapshot(duringWalk, 2001), true);
  assert.deepEqual(new Set(target.a.intimacy.steps.map(step => step.actor)), new Set([target.p, target.a]));
  for (let i = 0; i < 120 && target.a.intimacy?.name !== 'tietie'; i++) target.scene.fixedUpdate(1 / 60);
  assert.equal(target.a.intimacy?.name, 'tietie');
  const duringHug = target.scene.exportWorldSnapshot(2002);
  const last = room();
  assert.equal(last.scene.applyWorldSnapshot(duringHug, 2003), true);
  assert.equal(last.p.interactionBeat.partner, last.a);
  assert.equal(last.events.some(row => row.discovery === 'tietie'), false);

  scene.interruptEmbrace();
  assert.equal(scene.handTrain.join(a, 0), true);
  assert.equal(scene.handTrain.join(b, 0), true);
  const train = scene.exportWorldSnapshot(4000);
  const fewer = room({ members: ['a'] });
  assert.equal(fewer.scene.applyWorldSnapshot(train, 4001), true);
  assert.deepEqual(fewer.scene.handTrain.members, [fewer.a]);
});

test('rehearsal uses production animation and events but marks the award as unsaved', () => {
  const { scene, a, events } = room({ time: 20, level: 1 });
  assert.ok(setDebugMood(scene, a, 'pensive'));
  assert.equal(scene.companionMood(a), 'pensive');
  assert.ok(setDebugMood(scene, a, 'idle'));
  a.intimacyAt = 70;
  clearActionCooldowns(scene, a);
  assert.equal(a.intimacyAt, 20);
  assert.equal(scene.roomBond.nextCasualAt, 20);
  assert.match(playDebugAction(scene, a, 'tietie', false), /等级不足/);
  assert.match(playDebugAction(scene, a, 'tailWag', true), /对应的伙伴/);
  assert.equal(playDebugAction(scene, a, 'tietie', true), null);
  for (let i = 0; i < 90; i++) scene.fixedUpdate(1 / 60);
  const memory = events.find(row => row.discovery === 'tietie');
  assert.equal(memory?.dryRun, true);
  stopDebugAction(scene);
  assert.equal(a.intimacy, null);
  assert.equal(playDebugAction(scene, a, 'greet', false), null);
  assert.equal(events.find(row => row.discovery === 'greet')?.dryRun, undefined);
  assert.match(read('world/main.js'), /detail\.dryRun[\s\S]*?return;[\s\S]*?\/intimacy\/discover/);
  assert.deepEqual(Object.keys(BOND_DISCOVERIES), Object.keys(BOND_MEMORY_CLUES));
  assert.deepEqual(DEBUG_ACTIONS.map(([key]) => key), [
    ...Object.keys(BOND_DISCOVERIES), 'airBullet', 'onigiriTrio', 'retaliation',
  ]);
});


test('debug routes, scenes and six retaliation branches use their native action handlers', () => {
  const tries = {
    pat: 'pat', tietie: 'tietie', reversePat: 'reversePat', syncMusic: 'syncMusic', highFive: 'highFive',
    lateNightCare: 'lateNightCare', sofaInvite: 'sofaInvite',
    inviteMusic: 'inviteMusic', inviteGames: 'inviteGames', greet: 'greet',
  };
  for (const [action, expected] of Object.entries(tries)) {
    const { scene, a, events } = room({ time: 20, level: 1, members: ['a'] });
    assert.equal(playDebugAction(scene, a, action, true), null, action);
    for (let frame = 0; frame < 460 && !events.some(row => row.discovery?.startsWith(expected)); frame++) {
      stepDebugAction(scene);
      scene.fixedUpdate(1 / 60);
    }
    assert.equal(events.find(row => row.discovery?.startsWith(expected))?.dryRun, true, action);
  }
  for (const [personality, move] of Object.entries({ gentle: 'bull_charge', clingy: 'sulking_turn',
    tsundere: 'slap_launch', energetic: 'chase_bonk', cool: 'bonk_flatten', chill: 'tackle_pin' })) {
    const { scene, a } = room({ time: 20, members: ['a'] });
    a.debugPersonality = personality;
    assert.equal(playDebugAction(scene, a, 'retaliation', true), null, personality);
    assert.equal(scene.lightChatShow?.name, move, personality);
    assert.equal(scene.companionMood(a), 'idle', personality);
    stopDebugAction(scene);
    assert.equal(scene.lightChatShow, null, personality);
  }
});


test('exclusive action rehearsals require the matching companion and respect approvals', () => {
  for (const [action, id] of Object.entries({ tailWag: 'default_deepseek', rainyTide: 'default_deepseek' })) {
    const { scene, a, events } = room({ time: 20, level: 1, members: [id] });
    assert.equal(playDebugAction(scene, a, action, true), null, action);
    assert.equal(events.find(row => row.discovery === action)?.dryRun, true, action);
  }
  const { scene, a } = room({ time: 20, level: 1, members: ['a'] });
  assert.ok(playDebugAction(scene, a, 'companionPoke', true));
  assert.ok(!scene.roomBond.visit);
  stopDebugAction(scene);
  a.status = { status: 'awaiting-approval' };
  assert.equal(setDebugMood(scene, a, 'idle'), false);
  assert.match(playDebugAction(scene, a, 'pat', true), /空闲/);
});

test('each pocket preview requires its owner and performs the exclusive scene without recording it', () => {
  const rows = [
    ['bubbleQueue', 'bubbles', 'default_deepseek', '这个给你。先别戳呀！'],
    ['bookmarkPage', 'bookmark', 'default_claude', '下次从这行接着读，好吗？'],
    ['keptNote', 'note', 'default_chatgpt', '别误会，我只是看不惯折角。'],
    ['planeReturns', 'paperPlane', 'default_gemini', '一号跑道，准备接机！'],
  ];
  for (const [key, showId, id, quote] of rows) {
    for (const [level, dryRun] of [[1, true], [2, false]]) {
      const { scene, p, a, b, events } = room({ time: 20, level, members: [id, 'lookalike'] });
      b.resident.name = a.resident.name;
      // Keep the wrong-identity control nearby without starting a random leisure route.
      b.nextAction = Infinity;
      scene.context.capturePocketMemory = () => assert.fail('A debug run must not capture a photo');
      assert.match(playDebugAction(scene, b, key, dryRun), /对应的伙伴/, key);
      assert.equal(scene.playShow, null);
      if (level === 1) assert.match(playDebugAction(scene, a, key, false), /等级不足/, key);
      assert.equal(playDebugAction(scene, a, key, dryRun), null, key);
      const show = scene.playShow;
      assert.equal(show.id, showId);
      assert.equal(show.pocket.exclusive, true);
      assert.deepEqual(show.cast, [p, a]);
      for (let frame = 0; frame < 225 && scene.playShow; frame++) scene.fixedUpdate(1 / 60);
      assert.equal(show.completed, true, key);
      assert.ok(events.some(row => row.name === 'companion:bubble' && row.source === 'pocketItem' && row.text === quote), key);
      assert.ok(!events.some(row => row.name === 'companion:discovery' || row.name === 'companion:interaction'), key);
      assert.equal(scene.playShow, null);
    }
  }
});
