import assert from 'node:assert/strict';
import test from 'node:test';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { Camera } from '../public/world/engine/camera.js';
import { clearSegment, isWalkable } from '../public/world/engine/collision.js';
import { DEFAULT_FURNITURE, FLOOR, ROOM_WIDTH, ROOM_HEIGHT } from '../public/world/engine/room-geometry.js';
import { resetMovement } from '../public/world/engine/movement.js';
import { startLightChatShow, lightChatPose } from '../public/world/engine/light-chat-show.js';
import { DEFAULT_KEYBINDS } from '../public/world/keybinds.js';
import { isChatComposition } from '../public/world/shell/light-chat.js';
import { shows } from '../public/world/engine/play-shows.js';
import { LIGHT_CHAT_ACTIONS } from '../public/world/engine/light-chat-fallback.js';

const dt = 1 / 60;
function setup() {
  const keys = new Set();
  const scene = new LivingRoomScene();
  scene.enter({ moodRandom: () => .5, keys, camera: new Camera(ROOM_WIDTH, ROOM_HEIGHT), canvas: { dataset: {}, style: {} },
    assets: new Map(), motion: true, musicPlaying: () => false, ambiance: () => 'quiet', interact() {} });
  const state = {
    roomId: 'test', mode: 'roam', residents: [{ id: 'guest', companionId: 'guest', name: 'Guest', provider: 'codex' }],
    keybinds: DEFAULT_KEYBINDS, room2d: { version: 2, items: DEFAULT_FURNITURE }, status: () => ({}),
  };
  scene.syncShellState(state);
  const actor = scene.companions[0];
  resetMovement(scene.player, { x: 650, y: 665 });
  resetMovement(actor, { x: 595, y: 665 });
  actor.nextAction = Infinity;
  return { scene, actor, state, keys };
}

function run(scene, onTick = () => {}) {
  let frames = 0;
  for (; frames < 650 && scene.lightChatShow; frames++) {
    const before = scene.actors.map(actor => ({ x: actor.x, y: actor.y, standing: !actor.seat && !actor.transition }));
    onTick(scene.lightChatShow);
    scene.fixedUpdate(dt);
    for (const [index, actor] of scene.actors.entries()) {
      if (actor.seat || actor.transition || !before[index].standing) continue;
      assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes), 'standing point is walkable');
      assert.ok(clearSegment(before[index], actor, actor.radius, FLOOR, scene.boxes), 'standing path is swept-clear');
    }
  }
  assert.equal(scene.lightChatShow, null, 'show releases control within the scene deadline');
  assert.ok(frames > 0);
}

// Multi-participant scene actions use their own state machine and fixtures in world-play-shows.
for (const name of LIGHT_CHAT_ACTIONS.filter(key=>!Object.hasOwn(shows,key))) {
  test(name + ' animates inside walkable space and releases control', () => {
    const { scene, actor, keys } = setup();
    assert.ok(startLightChatShow(scene, actor, name));
    if (name === 'flying_hug') {
      for (let i = 0; i < 100 && actor.intimacy?.name !== 'tietie'; i++) scene.fixedUpdate(dt);
      assert.equal(actor.intimacy?.name, 'tietie');
      for (let i = 0; i < 150; i++) scene.fixedUpdate(dt);
      assert.ok(!actor.intimacy);
      return;
    }
    const phases = new Set();
    let poseSeen = false;
    run(scene, show => {
      phases.add(show.phase);
      poseSeen ||= (show.phase === 'impact' || (name === 'go_to_sofa' && show.phase === 'travel')) && show.name === name && !!lightChatPose(scene, actor);
    });
    assert.ok(poseSeen, 'the requested pose is shown');
    assert.ok(phases.has(name === 'go_to_sofa' ? 'travel' : 'impact'));
    if (name === 'go_to_sofa') {
      assert.equal(scene.player.seat, null);
      assert.equal(actor.seat?.item.kind, 'lounge-sofa');
      assert.ok(scene.sofaWait?.slot);
    }
    if (name === 'drag_to_pc') assert.ok(scene.furniture.some(row => scene.isAtHostPc(row)));
    if (name === 'sulking_turn') {
      assert.equal(actor.intimacy?.name, 'tease_upset');
      assert.equal(scene.canComfort(actor), true);
      scene.pat(actor);
      assert.notEqual(actor.intimacy?.name, 'tease_upset');
    }
    keys.add('ArrowDown');
    for (let frame = 0; frame < 40; frame++) scene.fixedUpdate(dt);
    assert.equal(scene.lightChatLocksPlayer(), false);
    assert.equal(scene.player.pendingSeat, null);
  });

  test(name + ' releases both participants on a room switch', () => {
    const { scene, actor, state } = setup();
    assert.ok(startLightChatShow(scene, actor, name));
    scene.fixedUpdate(dt);
    scene.syncShellState({ ...state, roomId: 'next-room', residents: [] });
    assert.equal(scene.lightChatShow, null);
    assert.equal(scene.lightChatLocksPlayer(), false);
    assert.equal(scene.player.seat || scene.player.pendingSeat || scene.player.transition, null);
    assert.deepEqual(scene.companions, []);
  });
}

test('approval interrupts a sofa invitation and clears waiting state', () => {
  const { scene, actor, state } = setup();
  assert.ok(startLightChatShow(scene, actor, 'go_to_sofa'));
  for (let frame = 0; frame < 25; frame++) scene.fixedUpdate(dt);
  assert.equal(scene.lightChatLocksPlayer(), false);
  scene.syncShellState({ ...state, workbenchAttention: true });
  assert.equal(scene.lightChatShow, null);
  assert.equal(scene.sofaWait, null);
  assert.equal(scene.player.pendingSeat, null);
});

test('leaving the living-room scene releases the solo sofa reservation mid-show', () => {
  const { scene, actor } = setup();
  assert.ok(startLightChatShow(scene, actor, 'go_to_sofa'));
  for (let frame = 0; frame < 120 && !actor.pendingSeat && !actor.transition; frame++) scene.fixedUpdate(dt);
  assert.ok(actor.pendingSeat || actor.transition);
  scene.exit();
  for (const row of [scene.player, actor]) {
    assert.equal(row.pendingSeat || row.seat || row.transition, null);
    assert.deepEqual(row.route, []);
  }
  assert.equal(scene.sofaWait, null);
  assert.equal(scene.lightChatShow, null);
  assert.equal(scene.lightChatLocksPlayer(), false);
});

test('chase lets the player run and uses the miss reaction across an obstruction', () => {
  const { scene, actor, keys } = setup();
  resetMovement(actor, { x: 500, y: 665 });
  scene.boxes = [{ left: 550, right: 600, top: FLOOR.top, bottom: FLOOR.bottom }];
  assert.ok(startLightChatShow(scene, actor, 'chase_bonk'));
  assert.equal(scene.lightChatLocksPlayer(), false);
  for (let frame = 0; frame < 240 && scene.lightChatShow; frame++) scene.fixedUpdate(dt);
  assert.equal(scene.lightChatShow, null);
  assert.equal(scene.lightChatLocksPlayer(), false);
  const before = scene.player.x;
  keys.add('ArrowRight');
  for (let i = 0; i < 60; i++) scene.fixedUpdate(dt);
  assert.ok(scene.player.x > before + 90, 'player runs during the miss reaction');
});

test('computer escort faces the player when the pair stops', () => {
  const { scene, actor } = setup();
  assert.ok(startLightChatShow(scene, actor, 'drag_to_pc'));
  let reached = false;
  run(scene, show => {
    if (show.phase !== 'impact') return;
    reached = true;
    assert.equal(actor.facing, Math.sign(scene.player.x - actor.x));
  });
  assert.ok(reached);
});

test('approved work resumes a paused show even while the participant is still working', () => {
  const { scene, actor, state } = setup();
  assert.ok(startLightChatShow(scene, actor, 'spin_celebrate'));
  for (let frame = 0; frame < 12; frame++) scene.fixedUpdate(dt);
  const show = scene.lightChatShow;
  const age = show.age;
  scene.pauseLightChatForAttention();
  scene.syncShellState({ ...state, workbenchAttention: true });
  scene.fixedUpdate(dt);
  assert.equal(show.age, age);
  scene.syncShellState({ ...state, busyCompanionIds: new Set([actor.resident.companionId]) });
  scene.fixedUpdate(dt);
  assert.equal(scene.lightChatShow, show);
  assert.ok(show.age > age);
  run(scene);
});

test('immediate replies fit separate readable boxes above a near pair', () => {
  const { scene, actor } = setup();
  resetMovement(actor, { x: 676, y: 665 });
  scene.player.lightChatBubble = { text: '一起来玩吧。', until: 2 };
  actor.lightChatBubble = { text: '好呀，我来陪你玩。'.repeat(4), until: 3 };
  const painted = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, roundRect() {}, fill() {},
    measureText: text => ({ width: [...text].length * 15 }),
    fillText: text => painted.push(text),
  };
  const { actors, rows } = scene.spriteRows(1);
  const boxes = scene.drawLabels(ctx, actors, rows);
  assert.equal(boxes.length, 2);
  assert.equal(painted[0], scene.player.lightChatBubble.text);
  assert.equal(painted.slice(1).join(''), actor.lightChatBubble.text);
  const [a, b] = boxes;
  assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
});

test('sofa invitation preserves the seated sprite and lights an adjacent seat', () => {
  const { scene, actor } = setup();
  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  const assets = scene.context.assets;
  const makeAsset = () => ({ width: 80, height: 106, anchorX: .5, anchorY: 1, recommendedHeightPx: 106 });
  const sitting = makeAsset();
  actor.spriteSet = { idle: 'test_idle', happy: 'test_happy', sit: 'test_sit' };
  for (const id of ['test_idle', 'test_happy']) assets.set(id, makeAsset());
  assets.set('test_sit', sitting);
  assert.ok(startLightChatShow(scene, actor, 'go_to_sofa'));
  run(scene);
  assert.equal(actor.seat?.item, sofa);
  assert.equal(scene.player.seat, null);
  assert.ok(scene.sofaWait?.slot);
  const { rows } = scene.spriteRows(1);
  assert.equal(rows.find(row => row.entity.original === actor).asset, sitting);
});

test('slap stops at a partition and removal clears all remaining show state', () => {
  const { scene, actor, state } = setup();
  scene.boxes = [{ left: 700, right: 735, top: FLOOR.top, bottom: FLOOR.bottom }];
  assert.ok(startLightChatShow(scene, actor, 'slap_launch'));
  run(scene);
  assert.ok(scene.player.x + scene.player.radius <= 700 + .01);
  assert.ok(startLightChatShow(scene, actor, 'tackle_pin'));
  scene.syncShellState({ ...state, residents: [] });
  assert.equal(scene.lightChatShow, null);
  assert.equal(scene.lightChatLocksPlayer(), false);
});

test('IME process and legacy key 229 are reserved for the input method', () => {
  for (const event of [{ isComposing: true }, { key: 'Process' }, { keyCode: 229 }]) {
    assert.equal(isChatComposition(event), true);
  }
  assert.equal(isChatComposition({ key: 'Enter' }), false);
});
