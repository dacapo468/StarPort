import assert from 'node:assert/strict';
import test from 'node:test';
import { Camera } from '../public/world/engine/camera.js';
import { isWalkable } from '../public/world/engine/collision.js';
import { groundMotionClear, pathDistance, resetMovement } from '../public/world/engine/movement.js';
import { FLOOR, furnitureBox, furnitureSlots, ROOM_HEIGHT, ROOM_WIDTH } from '../public/world/engine/room-geometry.js';
import { DEFAULT_KEYBINDS } from '../public/world/keybinds.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';

const dt = 1 / 60;
const point = ({ x, y }) => ({ x, y });
const boxAt = ({ x, y }) => ({ left: x - 1, right: x + 1, top: y - 1, bottom: y + 1 });
const halfway = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function room(kind = 'lounge-sofa') {
  const scene = new LivingRoomScene();
  const keys = new Set();
  scene.enter({ keys, assets: new Map(), motion: true, camera: new Camera(ROOM_WIDTH, ROOM_HEIGHT),
    canvas: { dataset: {}, style: {} }, ambiance: () => 'quiet', moodRandom: () => .5,
    musicPlaying: () => false });
  scene.syncShellState({ roomId: 'seat-test', mode: 'roam', keybinds: DEFAULT_KEYBINDS,
    residents: [{ id: 'guest', name: 'Guest', provider: 'deepseek' }], status: () => ({}) });
  const item = { id: kind, kind, x: 760, y: 565, flipX: false };
  const slot = furnitureSlots(item).find(slot => slot.pose === 'sit');
  scene.furniture = [item];
  scene.boxes = [{ ...furnitureBox(item), item }];
  const actor = scene.companions[0], player = scene.player;
  resetMovement(player, { x: 490, y: 650 });
  resetMovement(actor, slot.entry);
  actor.nextAction = Infinity;
  scene.socialAt = scene.intimacyAt = scene.greetAt = Infinity;
  const frames = (n = 1) => {
    for (let i = 0; i < n; i++) scene.fixedUpdate(dt);
  };
  const seat = (row = actor) => {
    resetMovement(row, slot.seat);
    row.seat = { item, slot };
    row.state = 'sit';
  };
  return { scene, actor, player, keys, item, slot, frames, seat };
}

test('a departing companion and player use standing assets and can use their rigs', () => {
  for (const user of [false, true]) {
    const { scene, actor, player, seat, frames, keys } = room();
    const row = user ? player : actor;
    if (user) resetMovement(actor, { x: 490, y: 650 });
    seat(row);
    actor.spriteSet = { idle: 'stand', sit: 'seat' };
    const sprites = user ? scene.playerSkin : actor.spriteSet;
    const idle = { width: 60, height: 100, anchorX: .5, anchorY: 1, recommendedHeightPx: 100 };
    const sitting = { ...idle }, expression = { ...idle };
    scene.context.assets.set(scene.playerSkin.idle, idle);
    scene.context.assets.set(actor.spriteSet.idle, idle);
    scene.context.assets.set(sprites.sit, sitting);
    scene.expressionFor = () => expression;
    row.lightChatBubble = { slot: 'happy' };
    const spriteRow = () => scene.spriteRows(1, false).rows.find(result => result.entity.original === row);
    assert.equal(spriteRow().asset, sitting);

    if (user) {
      keys.add('ArrowDown');
      frames();
      keys.clear();
    } else scene.stand(row);
    assert.ok(row.seat && row.transition);
    row.state = 'sit'; // An old pose must not make a departing actor look seated.
    assert.equal(scene.spriteFor(row), idle);
    assert.equal(spriteRow().asset, expression);
    assert.equal(spriteRow().entity.seat, null);
    scene.expressionFor = () => null;
    let rigLookups = 0;
    scene.rigFor = candidate => { if (candidate === row) rigLookups++; return null; };
    spriteRow();
    assert.equal(rigLookups, 2); // Native facing and the standing render.
    frames(22);
    assert.equal(row.transition, null);
    assert.equal(row.seat, null);
  }
});

test('a stalled ordinary exit releases the reservation and arc from an already safe floor point', () => {
  const { scene, actor, player, slot, seat } = room();
  scene.boxes = [];
  seat();
  scene.stand(actor);
  scene.stepSeat(actor, dt * 4);
  const stopped = point(actor);
  assert.ok(actor.z > 0);
  assert.notDeepEqual(stopped, slot.seat);
  resetMovement(player, slot.exit);
  for (let i = 0; i < 44 && actor.transition; i++) scene.stepSeat(actor, dt);
  assert.equal(actor.transition, null);
  assert.equal(actor.seat, null);
  assert.equal(actor.z, 0);
  assert.deepEqual(point(actor), stopped);
});

test('ordinary exits check the full furniture segment and yield to a blocked exit', () => {
  const { scene, actor, player, slot, frames, seat } = room();
  seat();
  const midpoint = halfway(slot.seat, slot.exit);
  const obstacle = boxAt(midpoint);
  scene.boxes.push(obstacle);
  assert.ok(isWalkable(slot.exit, actor.radius, FLOOR, scene.boxes));
  scene.stand(actor);
  assert.ok(!actor.transition);
  assert.deepEqual(point(actor), slot.seat);

  scene.boxes.pop();
  resetMovement(player, { x: slot.exit.x, y: slot.exit.y + 2 });
  scene.stand(actor);
  frames();
  assert.deepEqual(point(actor), slot.seat);
  assert.ok(player.y > slot.exit.y + 2);
  frames(48);
  assert.equal(actor.transition, null);
  assert.equal(actor.seat, null);
  assert.deepEqual(point(actor), slot.exit);
});

test('entry and exit pause for an actor in the middle with both endpoints clear', () => {
  for (const entering of [true, false]) {
    const { scene, actor, player, item, slot, seat, frames } = room();
    scene.boxes = [];
    if (!entering) seat();
    const from = point(actor);
    const destination = entering ? slot.seat : slot.exit;
    const middle = halfway(from, destination);
    resetMovement(player, middle);
    assert.ok(Math.abs(player.y - destination.y) > player.radius + actor.radius);
    scene.beginSeatTransition(actor, { item, slot }, entering);
    frames();
    assert.deepEqual(point(actor), from);
    assert.ok(player.x !== middle.x || player.y !== middle.y);
    frames(48);
    assert.equal(actor.transition, null);
    assert.deepEqual(point(actor), destination);
    assert.equal(Boolean(actor.seat), entering);
  }
});

test('seat yielding goes sideways when pushing outward would not clear the path, and waits for jumps', () => {
  const { scene, actor, player, slot, seat } = room();
  seat();
  scene.boxes = [];
  const start = { x: slot.exit.x + 8, y: slot.exit.y - 16 };
  resetMovement(player, start);
  scene.stand(actor);
  for (const [z, vz] of [[0, 173], [8, 0]]) {
    Object.assign(player, { z, vz });
    scene.yieldSeatExit(actor, dt, scene.actors, new Set());
    assert.deepEqual(point(player), start);
  }
  player.z = player.vz = 0;
  scene.yieldSeatExit(actor, dt, scene.actors, new Set());
  assert.ok(player.y >= start.y);
  assert.ok(pathDistance(actor, slot.exit, player) > pathDistance(actor, slot.exit, start));
});

test('a train member can yield for its seat exit in the same frame', () => {
  const { scene, actor, player, slot, seat, frames } = room();
  seat();
  assert.ok(scene.handTrain.join(actor, 0));
  resetMovement(player, slot.exit);
  frames();
  assert.equal(actor.transition.elapsed, 0);
  assert.ok(player.y > slot.exit.y);
});

test('ordinary entries and exits reserve the remaining corridor for other ground motion', () => {
  for (const entering of [false, true]) {
    const other = { x: 700, y: 550, radius: 16,
      transition: { entering, to: { x: 700, y: 650 } } };
    const crossing = { x: 660, y: 600, radius: 16 };
    const end = { x: 740, y: 600 };
    assert.equal(groundMotionClear(crossing, end, [other]), false);
    assert.equal(groundMotionClear(crossing, end, [other], { includeReservedExit: false }), true);
    const alreadyInside = { x: 710, y: 610, radius: 16 };
    assert.equal(groundMotionClear(alreadyInside, end, [other]), true);
  }
});

test('sofa, desk variants and roundtable all support entering and leaving their seats', () => {
  for (const kind of ['lounge-sofa', 'desk-holo', 'desk-scholar', 'desk-standard', 'collab-roundtable']) {
    const { scene, actor, item, slot, frames } = room(kind);
    const reservation = { item, slot };
    scene.beginSeatTransition(actor, reservation, true);
    assert.ok(actor.transition?.entering, kind);
    frames(24);
    assert.equal(actor.seat, reservation, kind);
    scene.stand(actor);
    assert.equal(actor.transition?.entering, false, kind);
    frames(24);
    assert.equal(actor.transition, null, kind);
    assert.equal(actor.seat, null, kind);
    assert.deepEqual(point(actor), slot.exit, kind);
  }
});
