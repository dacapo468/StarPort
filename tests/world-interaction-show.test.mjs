import assert from 'node:assert/strict';
import test from 'node:test';
import { finishLightChatShow, lightChatAction, lightChatEvadeDirection, lightChatLocks, lightChatPose,
  slapTravel, startLightChatShow, stepLightChatShow } from '../public/world/engine/light-chat-show.js';
import { clearSegment } from '../public/world/engine/collision.js';
import { Camera } from '../public/world/engine/camera.js';
import { createEntity } from '../public/world/engine/entities.js';
import { FLOOR, furnitureBox } from '../public/world/engine/room-geometry.js';
import { Effects, stunOrbitCenters } from '../public/world/engine/vfx.js';

const actions = ['slap_launch', 'bonk_flatten', 'tackle_pin', 'chase_bonk',
  'go_to_sofa', 'spin_celebrate', 'sulking_turn', 'drag_to_pc', 'nod_react'];

function room(motion) {
  const actor = { x: 650, y: 565, radius: 16, facing: 1 };
  const player = { x: 691, y: 565, radius: 16, facing: -1 };
  const effects = [];
  const scene = {
    actor, player, companions: [actor], actors: [actor, player], boxes: [], time: 0,
    state: { mode: 'roam' }, context: { motion }, cancelInput() {}, endSocial() {},
    effects: { effects, spawnRing: () => effects.push('ring'), spawnBurst: () => effects.push('burst'),
      spawnDust: () => effects.push('dust'), spawnInteraction: (kind, _x, _y, options) => effects.push({ kind, ...options }),
      clearDash() {} },
  };
  return scene;
}

test('D retaliation snaps toward close players through windup and impact, with native rig mirroring', () => {
  for (const action of ['slap_launch', 'bonk_flatten', 'tackle_pin', 'chase_bonk']) {
    const scene = room(true);
    const { actor, player } = scene;
    actor.previous = { x: actor.x, y: actor.y, visualFacing: 1 };
    player.x = actor.x - 3;
    player.y = actor.y + 36;
    assert.ok(startLightChatShow(scene, actor, action, { retaliation: true }));
    assert.deepEqual([actor.facing, actor.visualFacing, actor.previous.visualFacing], [-1, -1, -1]);
    const right = lightChatPose(scene, actor).joints;
    scene.rigFor = () => ({ nativeFacing: -1 });
    const left = lightChatPose(scene, actor).joints;
    assert.equal(left.arm_l.angle, -right.arm_r.angle);
    assert.equal(left.arm_r.angle, -right.arm_l.angle);
    assert.equal(left.head.angle, -right.head.angle);
    player.x = actor.x + 2;
    stepLightChatShow(scene, .1);
    assert.equal(actor.facing, 1);
    Object.assign(player, { x: actor.x - 42, y: actor.y });
    stepLightChatShow(scene, .25);
    stepLightChatShow(scene, .02);
    assert.equal(scene.lightChatShow.phase, 'impact');
    assert.equal(scene.lightChatShow.name, action);
    assert.equal(actor.facing, -1, action);
  }
});

test('vertical retaliation keeps the facing and bull charge keeps its locked windup direction', () => {
  for (const action of ['bonk_flatten', 'bull_charge']) {
    const scene = room(true);
    const { actor, player } = scene;
    Object.assign(actor, { facing: -1, visualFacing: -1 });
    Object.assign(player, { x: actor.x, y: actor.y - 36 });
    assert.ok(startLightChatShow(scene, actor, action, { retaliation: true }));
    assert.equal(actor.facing, -1);
    stepLightChatShow(scene, .18);
    if (action === 'bull_charge') {
      assert.ok(lightChatPose(scene, actor).lean < 0);
      player.x += 18;
      stepLightChatShow(scene, .12);
      assert.equal(scene.lightChatShow.direction.x, 0);
      assert.equal(actor.facing, -1);
    } else {
      stepLightChatShow(scene, .17);
      stepLightChatShow(scene, .025);
      assert.equal(scene.lightChatShow.direction.x, 0);
      assert.equal(actor.facing, -1);
    }
  }
});

test('seated retaliation restores the same seat facing on completion or interruption', () => {
  for (const [working, pose] of [[true, 'idle'], [false, 'sit']]) {
    for (const complete of [true, false]) {
      const scene = room(true);
      const { actor, player } = scene;
      const seat = { slot: { pose, facing: 1 } };
      const route = [{ x: 700, y: 565 }];
      Object.assign(actor, { seat, route, activity: { type: working ? 'running' : 'idle' } });
      player.x = actor.x - 6;
      player.y = actor.y - 39;
      assert.ok(startLightChatShow(scene, actor, 'bull_charge', { retaliation: true }));
      assert.equal(scene.lightChatShow.name, 'bonk_flatten');
      assert.equal(actor.visualFacing, -1);
      stepLightChatShow(scene, .35);
      assert.equal(scene.lightChatShow.phase, 'impact');
      if (complete) stepLightChatShow(scene, 1);
      else finishLightChatShow(scene);
      assert.equal(actor.seat, seat);
      if (working) assert.equal(actor.route, route);
      assert.equal(actor.facing, 1);
      assert.equal(actor.visualFacing, 1);
    }
  }
});

test('sulking turns away during the show and stays away when standing', () => {
  const scene = room(true);
  scene.player.x = scene.actor.x + 4;
  assert.ok(startLightChatShow(scene, scene.actor, 'sulking_turn', { retaliation: true }));
  assert.equal(scene.actor.facing, -1);
  stepLightChatShow(scene, .35);
  assert.equal(scene.actor.facing, -1);
  stepLightChatShow(scene, .59);
  assert.equal(scene.actor.facing, -1);
  assert.equal(scene.actor.intimacy.name, 'tease_upset');
});

test('all ten routines have distinct windup gestures and respect reduced motion', () => {
  const gestures = new Set();
  for (const action of actions) {
    const scene = room(true);
    assert.equal(startLightChatShow(scene, scene.actor, action), true);
    assert.equal(scene.lightChatShow.phase, 'windup');
    const pose = lightChatPose(scene, scene.actor);
    gestures.add(JSON.stringify(pose.joints));
    assert.equal(scene.effects.effects.length, 0);
    if (action === 'chase_bonk' || action === 'sulking_turn' || action === 'nod_react' || action === 'go_to_sofa') {
      assert.equal(lightChatLocks(scene, scene.player), false);
    }
    scene.context.motion = false;
    assert.deepEqual(lightChatPose(scene, scene.actor), ['nod_react', 'go_to_sofa'].includes(action) ? { slot: 'happy' } : null);
    finishLightChatShow(scene);
    assert.equal(lightChatPose(scene, scene.actor), null);
  }
  assert.equal(gestures.size, actions.length);
});

test('each show plays its own cue, including the sofa welcome and no-motion reactions', () => {
  for (const action of actions) {
    const scene = room(false);
    const cues = [], stopped = [];
    if (action === 'drag_to_pc') {
      scene.furniture = [{ kind: 'host-pc' }];
      scene.furnitureApproachPoints = () => [{ x: 745, y: 565 }];
    }
    scene.context.effectSound = (name, detail) => cues.push([name, detail]);
    scene.context.stopSoundOwner = owner => stopped.push(owner);
    assert.equal(startLightChatShow(scene, scene.actor, action), true);
    const show = scene.lightChatShow;
    for (let i = 0; i < 225 && scene.lightChatShow; i++) stepLightChatShow(scene, 1 / 60);
    const expected = ['slap_launch', 'bonk_flatten', 'tackle_pin', 'chase_bonk', 'flying_hug'].includes(action) ?
      ['show_windup', action, 'comic_land'] : action === 'drag_to_pc' ? [action, 'drag_to_pc_setdown'] : [action];
    assert.deepEqual(cues.map(([name]) => name), expected, action);
    assert.ok(cues.every(([, detail]) => detail.source === 'user' && detail.actor && detail.owner === show));
    assert.deepEqual(scene.effects.effects, []);
    assert.deepEqual(stopped, []);
  }
});

test('replacing an unfinished show stops just its owned sound', () => {
  const scene = room(true);
  const stopped = [];
  scene.context.stopSoundOwner = owner => stopped.push(owner);
  startLightChatShow(scene, scene.actor, 'nod_react');
  const original = scene.lightChatShow;
  assert.equal(startLightChatShow(scene, scene.actor, 'spin_celebrate', { retaliation: true }), true);
  assert.deepEqual(stopped, [original]);
});

test('close-range bonk emits tracked impact effects and settles with reduced motion', () => {
  for (const motion of [true, false]) {
    const scene = room(motion);
    startLightChatShow(scene, scene.actor, 'bonk_flatten');
    stepLightChatShow(scene, .14);
    stepLightChatShow(scene, .02);
    assert.equal(scene.lightChatShow.phase, 'impact');
    stepLightChatShow(scene, .08);
    if (motion) {
      assert.ok(lightChatPose(scene, scene.player).squash > 0);
      assert.ok(scene.effects.effects.includes('dust'));
      const stun = scene.effects.effects.find(effect => effect.kind === 'stun');
      assert.equal(stun.actor, scene.player);
      assert.equal(stun.owner, scene.lightChatShow);
    } else {
      assert.equal(lightChatPose(scene, scene.player), null);
      assert.deepEqual(scene.effects.effects, []);
    }
    for (let i = 0; i < 50; i++) stepLightChatShow(scene, 1 / 60);
    assert.equal(scene.lightChatShow, null);
  }
});

test('the removed sofa cue becomes a nod and the internal poke cue can still mirror D1', () => {
  const scene = room(true);
  const retired = ['drag', 'to', 'sofa'].join('_');
  assert.equal(lightChatAction(retired), 'nod_react');
  assert.ok(startLightChatShow(scene, scene.actor, retired));
  assert.equal(scene.lightChatShow.name, 'nod_react');
  finishLightChatShow(scene);
  let pokes = 0;
  scene.playRetaliationPoke = actor => {
    assert.equal(actor, scene.actor);
    pokes++;
  };
  assert.equal(lightChatAction('poke_back'), 'nod_react');
  assert.ok(startLightChatShow(scene, scene.actor, 'poke_back', { retaliation: true, playful: true }));
  assert.equal(lightChatLocks(scene, scene.player), false);
  stepLightChatShow(scene, .35);
  assert.equal(pokes, 1);
  assert.equal(lightChatPose(scene, scene.actor), null);
});

test('a working actor can retaliate in place, keeping the seat and route, until called for approval', () => {
  const scene = room(true);
  const route = [{ x: 620, y: 565 }];
  const seat = { item: { kind: 'workstation' } };
  Object.assign(scene.actor, { status: { editingFiles: true }, seat, route });
  assert.equal(startLightChatShow(scene, scene.actor, 'bonk_flatten'), false);
  assert.ok(startLightChatShow(scene, scene.actor, 'bonk_flatten', { retaliation: true }));
  stepLightChatShow(scene, .35);
  assert.equal(scene.lightChatShow.phase, 'impact');
  assert.equal(scene.actor.seat, seat);
  assert.equal(scene.actor.route, route);
  scene.actor.status.status = 'awaiting-approval';
  stepLightChatShow(scene, .02);
  assert.equal(scene.lightChatShow, null);
  assert.equal(scene.actor.seat, seat);
  assert.equal(scene.actor.route, route);
});

function chargeRoom({ obstacle = 'sofa', start = 410 } = {}) {
  const scene = room(true);
  scene.actor = createEntity({ x: start, y: 470, radius: 16, height: 88, route: [] });
  scene.player = createEntity({ x: start + 54, y: 470, radius: 16, height: 92, route: [] });
  scene.companions = [scene.actor];
  scene.actors = [scene.player, scene.actor];
  const sofa = { id: 'sofa', kind: 'lounge-sofa', x: 895, y: 490 };
  scene.boxes = obstacle === 'sofa' ? [furnitureBox(sofa)] : obstacle === 'wall' ?
    [{ left: 780, right: 802, top: 320, bottom: 750 }] : [];
  scene.furniture = [sofa];
  scene.reserveSlot = scene.availableSlots = scene.beginSeatTransition = () => assert.fail('Retaliation touched seating');
  scene.effects = new Effects();
  scene.context.camera = new Camera(1376, 768);
  scene.context.translate = text => text === '不要不要啊~！' ? 'No, no, stop~!' : text;
  return scene;
}

function tickCharge(scene) {
  const dt = 1 / 60;
  scene.time += dt;
  const from = scene.actors.map(({ x, y }) => ({ x, y }));
  scene.actors.forEach((row, i) => { row.previous = from[i]; });
  stepLightChatShow(scene, dt);
  scene.effects.update(dt);
  scene.actors.forEach((row, i) => assert.ok(clearSegment(from[i], row, row.radius, FLOOR, scene.boxes)));
  assert.ok(scene.effects.effects.every(effect => !/[♥♡❤]/.test(effect.text ?? '')));
}

function advanceCharge(scene, phase) {
  for (let frame = 0; frame < 360 && scene.lightChatShow && scene.lightChatShow.phase !== phase; frame++) tickCharge(scene);
  assert.equal(scene.lightChatShow?.phase, phase);
}

test('retaliation keeps the sofa and wall solid and clears fear before both actors see stars', () => {
  for (const obstacle of ['sofa', 'wall', 'floor']) {
    const scene = chargeRoom({ obstacle });
    assert.equal(lightChatAction('bull_charge'), 'nod_react');
    assert.ok(startLightChatShow(scene, scene.actor, 'bull_charge', { retaliation: true }));
    const show = scene.lightChatShow;
    assert.equal(show.name, 'bull_charge');
    tickCharge(scene);
    assert.equal(lightChatPose(scene, scene.actor).slot, 'pout');
    assert.ok(scene.effects.effects.some(effect => effect.owner === show && effect.text === '💢'));
    assert.equal(lightChatLocks(scene, scene.player), false);
    advanceCharge(scene, 'charge');
    assert.equal(lightChatLocks(scene, scene.player), true);
    assert.equal(show.fear.text, 'No, no, stop~!');
    const gap = scene.player.x - scene.actor.x;
    tickCharge(scene);
    assert.equal(scene.player.y, 470);
    assert.ok(Math.abs(scene.player.x - scene.actor.x - gap) < 1e-8);
    assert.ok(lightChatPose(scene, scene.player).z > 0);
    advanceCharge(scene, 'dizzy');
    assert.equal(show.fear, null);
    assert.ok(scene.player.x > 730);
    const box = scene.boxes[0];
    if (box) assert.ok(Math.abs(box.left - scene.player.x - scene.player.radius) < .1);
    for (let i = 0; i < 23; i++) tickCharge(scene);
    const stars = scene.effects.effects.filter(effect => effect.orbit);
    assert.deepEqual(new Set(stars.map(effect => effect.actor)), new Set([scene.actor, scene.player]));
    assert.ok(stars.every(effect => effect.owner === show));
    for (const row of [scene.actor, scene.player]) {
      assert.ok(Math.abs(lightChatPose(scene, row).lean) > 1.35);
      assert.ok(!row.seat && !row.pendingSeat && !row.transition);
    }
    for (let i = 0; i < 90; i++) tickCharge(scene);
    assert.equal(scene.lightChatShow, null);
    assert.equal(lightChatLocks(scene, scene.player), false);
    assert.ok(!scene.effects.effects.some(effect => effect.owner === show));
    assert.ok(scene.actor.nextAction > scene.time + 3);
  }
});

test('the telegraphed line stays fixed when the player sidesteps, and the miss brakes and stares', () => {
  const scene = chargeRoom({ obstacle: 'floor' });
  scene.actor.resident = { bondPack: { personality: 'cool' } };
  scene.context.translate = text => 'localized: ' + text;
  let inputClears = 0;
  scene.cancelInput = () => { inputClears++; };
  for (let attempt = 0; attempt < 2; attempt++) {
    scene.actor.x = 410;
    Object.assign(scene.player, { x: 464, y: 470 });
    startLightChatShow(scene, scene.actor, 'bull_charge', { retaliation: true });
    const show = scene.lightChatShow;
    assert.equal(show.windup, .62);
    assert.equal(lightChatLocks(scene, scene.actor), true);
    assert.deepEqual(lightChatEvadeDirection(scene), { x: 0, y: 1 });
    advanceCharge(scene, 'rush');
    assert.equal(lightChatLocks(scene, scene.player), false);
    scene.player.y += 55;
    advanceCharge(scene, 'brake');
    assert.deepEqual(show.direction, { x: 1, y: 0 });
    assert.equal(scene.actor.y, 470);
    const brakeStart = scene.actor.x;
    advanceCharge(scene, 'stare');
    const width = FLOOR.rightTop - FLOOR.leftTop +
      (FLOOR.rightBottom - FLOOR.leftBottom - (FLOOR.rightTop - FLOOR.leftTop)) *
      (scene.actor.y - FLOOR.top) / (FLOOR.bottom - FLOOR.top);
    assert.ok(brakeStart - 410 >= width / 4);
    assert.ok(scene.actor.x - 410 <= width / 3);
    assert.ok(scene.actor.x - brakeStart >= 20);
    assert.ok(scene.effects.effects.some(effect => effect.owner === show));
    assert.equal(scene.player.y, 525);
    assert.equal(lightChatPose(scene, scene.player), null);
    assert.equal(lightChatLocks(scene, scene.player), false);
    assert.equal(lightChatEvadeDirection(scene), null);
    assert.equal(scene.actor.reaction.text, 'localized: ' + ['算你走运。下次不会偏。', '躲得了这次，躲得了下次？'][attempt]);
    for (let i = 0; i < 100; i++) tickCharge(scene);
    assert.equal(scene.actor.reaction, null);
    assert.ok(scene.effects.effects.every(effect => effect.owner !== show));
  }
  assert.equal(inputClears, 0);
});

test('a player dash or passage in the rush corridor brakes without stacking or stunning', () => {
  for (const escaping of ['dash', 'passage']) {
    const scene = chargeRoom({ obstacle: 'floor' });
    startBull(scene, false);
    advanceCharge(scene, 'rush');
    if (escaping === 'dash') scene.player.dash = {};
    else {
      const passer = addBystander(scene, { x: 650, y: 570 });
      passer.dash = { passage: { path: [{ x: 650, y: 570 }], through: new Set([scene.player]) } };
    }
    advanceCharge(scene, 'brake');
    advanceCharge(scene, 'stare');
    assert.equal(lightChatLocks(scene, scene.player), false);
    assert.equal(lightChatPose(scene, scene.player), null);
    assert.equal(scene.context.camera.shakeTime, 0);
    assert.equal(scene.lightChatShow.falls, undefined);
    if (escaping === 'dash') assert.ok(scene.player.dash);
  }
});

function addBystander(scene, props = {}) {
  const row = createEntity({ x: 650, y: 470, radius: 17, height: 100, ...props });
  scene.companions.push(row);
  scene.actors.push(row);
  return row;
}

function startBull(scene, evaded) {
  assert.ok(startLightChatShow(scene, scene.actor, 'bull_charge', { retaliation: true }));
  if (evaded) scene.player.y += 110;
  return scene.lightChatShow;
}

function checkFalls(scene, show, rows) {
  advanceCharge(scene, 'dizzy');
  assert.deepEqual(new Set(show.falls.keys()), new Set(rows));
  assert.equal(show.fear, null);
  assert.equal(show.stareReaction, undefined);
  const playerHit = rows.includes(scene.player);
  assert.equal(lightChatLocks(scene, scene.player), playerHit);
  if (!playerHit) assert.equal(lightChatPose(scene, scene.player), null);
  const landingStarts = rows.map(row => ({ x: row.x, y: row.y }));
  for (const row of rows) {
    assert.ok(lightChatLocks(scene, row));
    assert.ok(lightChatPose(scene, row));
  }
  for (let i = 0; i < 23; i++) {
    tickCharge(scene);
    for (const [index, row] of rows.entries()) {
      assert.ok(clearSegment(landingStarts[index], row, row.radius, FLOOR, scene.boxes));
      for (const other of rows.slice(index + 1)) {
        assert.ok(Math.hypot(row.x - other.x, row.y - other.y) >= row.radius + other.radius - .01);
      }
    }
    if (show.age >= .18 && show.age < .25) {
      const stars = scene.effects.effects.filter(effect => effect.owner === show && effect.orbit);
      assert.deepEqual(new Set(stars.map(effect => effect.actor)), new Set(rows));
    }
  }
}

test('evaded bulls fall alone on furniture, walls and the floor edge', () => {
  for (const obstacle of ['sofa', 'wall', 'floor']) {
    const scene = chargeRoom({ obstacle, start: obstacle === 'floor' ? 1120 : 540 });
    const show = startBull(scene, true);
    checkFalls(scene, show, [scene.actor]);
  }
});

test('a rush or paired charge stuns idle, walking, social and standing listeners on real contact', () => {
  for (const evaded of [true, false]) {
    for (const type of ['idle', 'walking', 'social', 'music']) {
      const scene = chargeRoom({ obstacle: 'floor' });
      const row = addBystander(scene);
      if (type === 'walking') {
        row.route = [{ x: 740, y: 490 }];
        row.walkGoal = row.route[0];
        row.pendingSeat = { slot: { pose: 'idle', entry: { x: 740, y: 490 } } };
        row.intimacy = { name: 'follow' };
      }
      if (type === 'social') row.social = { id: 'conversation' };
      scene.endSocial = owner => { owner.social = null; };
      if (type === 'music') {
        const item = { id: 'sound', kind: 'music-speaker' };
        row.seat = { item, slot: { pose: 'idle', exit: { x: row.x, y: row.y } } };
        row.musicListening = true;
        scene.stand = (owner, options) => {
          assert.equal(owner, row);
          assert.deepEqual(options, { checked: true, stayInPlace: true });
          owner.seat = null;
        };
      }
      const show = startBull(scene, evaded);
      checkFalls(scene, show, evaded ? [scene.actor, row] : [scene.player, scene.actor, row]);
      assert.deepEqual(row.route, []);
      for (const key of ['walkGoal', 'seat', 'pendingSeat', 'social', 'intimacy', 'musicListening']) assert.ok(!row[key]);
      if (type === 'music') assert.ok(scene.effects.effects.some(fx => fx.actor === row && /[??]/.test(fx.text ?? '')));
      while (scene.lightChatShow) tickCharge(scene);
      assert.ok(row.nextAction > scene.time + 2);
      const tail = scene.effects.effects.filter(effect => effect.owner === show);
      assert.ok(tail.length && tail.every(effect => effect.orbit && effect.life > 0));
      scene.effects.update(1.26);
      assert.ok(scene.effects.effects.every(effect => effect.owner !== show));
    }
  }
});

test('working and approval companions stop each run with their activity, route and seat intact', () => {
  for (const evaded of [true, false]) {
    for (const type of ['editingFiles', 'awaiting-approval']) {
      const scene = chargeRoom({ obstacle: 'floor' });
      const row = addBystander(scene, { activity: { type }, route: [{ x: 810, y: 550 }] });
      row.seat = { slot: { pose: 'idle', exit: { x: row.x, y: row.y } } };
      const before = { ...row };
      const show = startBull(scene, evaded);
      checkFalls(scene, show, evaded ? [scene.actor] : [scene.player, scene.actor]);
      for (const key of ['x', 'y', 'activity', 'route', 'seat']) assert.equal(row[key], before[key]);
      assert.equal(lightChatPose(scene, row), null);
      assert.equal(lightChatLocks(scene, row), false);
    }
  }
});

test('simultaneous contacts fall together and busy or removed bystanders unlink during dizzy', () => {
  const scene = chargeRoom({ obstacle: 'floor' });
  const upper = addBystander(scene, { y: 452 });
  const lower = addBystander(scene, { y: 488 });
  const show = startBull(scene, true);
  checkFalls(scene, show, [scene.actor, upper, lower]);
  upper.activity = { type: 'editingFiles' };
  upper.route = [{ x: 710, y: 420 }];
  scene.companions = [scene.actor, upper];
  scene.actors = [scene.player, scene.actor, upper];
  const before = [upper.x, upper.y, upper.route];
  tickCharge(scene);
  assert.deepEqual([...show.falls.keys()], [scene.actor]);
  for (const row of [upper, lower]) {
    assert.equal(lightChatPose(scene, row), null);
    assert.equal(lightChatLocks(scene, row), false);
    assert.ok(scene.effects.effects.every(effect => effect.actor !== row));
  }
  assert.deepEqual([upper.x, upper.y, upper.route], before);
  assert.ok(scene.effects.effects.some(effect => effect.orbit && effect.actor === scene.actor));
});

test('seat reservations and door traffic can block without creating bystander falls', () => {
  for (const type of ['sit', 'pending', 'walkDoor', 'visit']) {
    const scene = chargeRoom({ obstacle: 'floor' });
    const row = addBystander(scene);
    const reservation = { slot: { pose: 'sit', exit: { x: row.x, y: row.y } } };
    if (type === 'sit') row.seat = reservation;
    else if (type === 'pending') {
      row.pendingSeat = reservation;
      row.y += 80;
    } else row[type] = { to: { x: 830, y: 470 } };
    const show = startBull(scene, true);
    checkFalls(scene, show, [scene.actor]);
    assert.equal(lightChatLocks(scene, row), false);
  }
});

test('the default side dash uses the open side, follows the player offset and falls back in a corridor', () => {
  const scene = chargeRoom({ obstacle: 'floor' });
  startBull(scene, false);
  scene.boxes = [{ left: 460, right: 520, top: 510, bottom: 550 }];
  assert.deepEqual(lightChatEvadeDirection(scene), { x: 0, y: -1 });
  scene.boxes = [];
  scene.player.y -= 10;
  assert.deepEqual(lightChatEvadeDirection(scene), { x: 0, y: -1 });
  scene.player.y += 10;
  scene.boxes = [{ left: 460, right: 520, top: 494, bottom: 525 },
    { left: 460, right: 520, top: 405, bottom: 446 }];
  assert.deepEqual(lightChatEvadeDirection(scene), { x: 1, y: 0 });
});

test('wedged starts stop in place and failed approaches fall back to bonk', () => {
  const wedged = chargeRoom({ obstacle: 'wall', start: 709.99 });
  startLightChatShow(wedged, wedged.actor, 'bull_charge', { retaliation: true });
  advanceCharge(wedged, 'dizzy');
  assert.ok(wedged.player.x < 764.001);
  const blocked = chargeRoom({ obstacle: 'wall', start: 680 });
  Object.assign(blocked.player, { x: 835, previous: { x: 835, y: 470 } });
  startLightChatShow(blocked, blocked.actor, 'bull_charge', { retaliation: true });
  advanceCharge(blocked, 'impact');
  assert.equal(blocked.lightChatShow.name, 'bonk_flatten');
  assert.equal(blocked.lightChatShow.fear, undefined);
});

test('a confined bystander is stunned at contact even without a clear side lane', () => {
  const scene = chargeRoom({ obstacle: 'floor' });
  const idle = createEntity({ x: 650, y: 470, radius: 17, activity: { type: 'idle' }, route: [] });
  scene.boxes.push({ left: 592, right: 740, top: 375, bottom: 444 },
    { left: 592, right: 740, top: 496, bottom: 550 });
  scene.actors.push(idle);
  scene.companions.push(idle);
  startLightChatShow(scene, scene.actor, 'bull_charge', { retaliation: true });
  advanceCharge(scene, 'dizzy');
  assert.deepEqual([idle.x, idle.y], [650, 470]);
  assert.ok(scene.lightChatShow.falls.has(idle));
  assert.ok(Math.abs(scene.player.x + scene.player.radius + idle.radius - idle.x) < .1);
});

test('build, partner removal, attention, freeze and reduced motion clean up each phase', () => {
  const interrupts = {
    build: scene => { scene.state.mode = 'build'; },
    remove: scene => { scene.companions = []; },
    attention: scene => { scene.state.workbenchAttention = true; },
    freeze: scene => { scene.context.lightChatPaused = () => true; },
    motion: scene => { scene.context.motion = false; },
  };
  for (const phase of ['windup', 'rush', 'charge', 'dizzy', 'brake', 'stare', 'evaded dizzy', 'paired dizzy']) {
    for (const interrupt of Object.values(interrupts)) {
      const multi = phase.endsWith(' dizzy');
      const open = multi || phase === 'brake' || phase === 'stare';
      const scene = chargeRoom({ obstacle: open ? 'floor' : 'sofa' });
      const bystander = multi && addBystander(scene);
      startBull(scene, phase === 'evaded dizzy' || phase === 'brake' || phase === 'stare');
      advanceCharge(scene, multi ? 'dizzy' : phase);
      for (let i = 0; i < (multi ? 15 : 1); i++) tickCharge(scene);
      const show = scene.lightChatShow;
      interrupt(scene);
      tickCharge(scene);
      assert.equal(scene.lightChatShow, null);
      assert.ok(!show.fear);
      assert.ok(!show.falls?.size);
      if (bystander) {
        assert.equal(lightChatLocks(scene, bystander), false);
        assert.equal(lightChatPose(scene, bystander), null);
      }
      assert.equal(scene.context.camera.shakeTime, 0);
      assert.ok(scene.effects.effects.every(effect => effect.owner !== show));
      assert.equal(lightChatPose(scene, scene.actor), null);
      assert.equal(lightChatLocks(scene, scene.player), false);
      assert.equal(scene.actor.reaction ?? null, null);
    }
  }
  const scene = chargeRoom();
  scene.context.motion = false;
  assert.equal(startLightChatShow(scene, scene.actor, 'bull_charge', { retaliation: true }), false);
});

test('tackle victims compress, prepare and hop upright, and nod reactions have two separate downbeats', () => {
  const player = {facing:1}, actor = {facing:-1};
  const show = {actor, phase:'impact', direction:{x:1}, windup:0, retaliation:true};
  const scene = {player, context:{motion:true}, lightChatShow:show};
  const sample = (name, age, subject) => {
    Object.assign(show,{name,age});
    return lightChatPose(scene,subject);
  };
  assert.ok(sample('tackle_pin',.30,player).squash > .4);
  assert.ok(sample('tackle_pin',.61,player).squash > .12);
  assert.ok(sample('tackle_pin',.90,player).z > 9);
  assert.ok(Math.abs(sample('tackle_pin',1.08,player).z) < .01);
  const fractions = [0, .225, .47, .73, .97];
  const nods = fractions.map(f => sample('nod_react', .82 * f, actor));
  assert.deepEqual(nods.map(p => p.joints.head.dy > 0), [false, true, false, true, false]);
  assert.ok(nods[1].joints.head.dy > nods[3].joints.head.dy);
  assert.ok(nods.every(p => Math.abs(p.lean) < .013 && p.squash < .026 && Object.keys(p.joints).length === 1));
  for (const nativeFacing of [-1, 1]) {
    scene.rigFor = () => ({nativeFacing});
    for (let tick = 0; tick < 100; tick++) {
      const { angle, dy } = sample('nod_react', .82 * tick / 100, actor).joints.head;
      assert.ok(angle * nativeFacing >= 0 && dy >= 0);
    }
  }
  show.phase = 'windup';
  assert.equal(sample('nod_react', .12, actor).joints.head.dy, 0);
  assert.equal(Math.abs(lightChatPose(scene, actor).lean), 0);
});

test('slap launch travels on impact and two planted steps with alternating feet', () => {
  const scene = room(true);
  const { actor, player } = scene;
  const show = scene.lightChatShow = { actor, name: 'slap_launch', phase: 'impact',
    windup: .13, direction: { x: 1, y: 0 }, age: 0 };
  const sample = age => { show.age = age; return lightChatPose(scene, player); };
  assert.ok(sample(.20).z > 40);
  assert.ok(sample(.45).squash > .1);
  const first = sample(.56).joints, second = sample(.84).joints;
  assert.ok(first.leg_l.dy < -25 && first.leg_r.dy === 0 && first.arm_l.angle > .8);
  assert.ok(second.leg_r.dy < -20 && second.leg_l.dy === 0 && second.arm_r.angle < -.8);
  const settled = sample(1.12);
  assert.equal(settled.z, 0);
  assert.equal(settled.lean, 0);
  assert.equal(Math.abs(settled.joints.leg_r.angle), 0);
  assert.equal(slapTravel(.40), slapTravel(.46));
  assert.equal(slapTravel(.65), slapTravel(.73));
  assert.ok(slapTravel(.65) > slapTravel(.46) && slapTravel(.94) > slapTravel(.73));
  assert.equal(slapTravel(2), 1);
});

test('completed hit stars follow the current painted crown; interruption removes owned effects only', () => {
  for (const completed of [false, true]) {
    const scene = room(true);
    scene.effects = new Effects();
    assert.ok(startLightChatShow(scene, scene.actor, 'bonk_flatten'));
    stepLightChatShow(scene, .14);
    stepLightChatShow(scene, .02);
    const actor = scene.player;
    const orbit = scene.effects.effects.find(fx => fx.actor === actor && fx.orbit);
    assert.equal(orbit.duration, 1.2);
    finishLightChatShow(scene, completed);
    assert.equal(scene.effects.effects.includes(orbit), completed);
    if (!completed) continue;
    const matrix = [.5, 0, 0, .5, 80, 75];
    const row = {entity: {original: actor}, transform: {layers: [{id:'head', asset:{width: 40}, matrix}]}};
    const centers = () => stunOrbitCenters(scene.effects.effects, [row]);
    assert.deepEqual(centers().get(actor), {x:90, y:67});
    matrix[4] += 30;
    matrix[5] -= 12;
    scene.effects.update(.72);
    assert.deepEqual(centers().get(actor), {x:120, y:55});
    scene.effects.update(.49);
    assert.equal(centers(), null);
  }
});
