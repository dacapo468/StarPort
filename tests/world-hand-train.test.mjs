import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { stopDebugAction } from '../public/world/scenes/debug-actions.js';
import { Camera } from '../public/world/engine/camera.js';
import { transformedSpriteBounds } from '../public/world/engine/entities.js';
import { clearSegment, isWalkable } from '../public/world/engine/collision.js';
import { DEFAULT_FURNITURE, FLOOR, furnitureSlots, ROOM_WIDTH, ROOM_HEIGHT } from '../public/world/engine/room-geometry.js';
import { resetMovement } from '../public/world/engine/movement.js';
import { finishLightChatShow, lightChatAction, lightChatLocks, lightChatPose,
  startLightChatShow, stepLightChatShow } from '../public/world/engine/light-chat-show.js';
import { localLightChat } from '../public/world/engine/light-chat-fallback.js';
import { parseLightChatReply } from '../src/world-light-chat.mjs';
import { DEFAULT_KEYBINDS } from '../public/world/keybinds.js';

const dt = 1 / 60;
function room(count = 4, motion = true) {
  const keys = new Set();
  const scene = new LivingRoomScene();
  scene.enter({ moodRandom: () => .5, keys, camera: new Camera(ROOM_WIDTH, ROOM_HEIGHT), canvas: { dataset: {}, style: {} },
    assets: new Map(), motion, musicPlaying: () => false, ambiance: () => 'quiet', interact() {} });
  const state = { roomId: 'train-test', mode: 'roam', keybinds: DEFAULT_KEYBINDS,
    residents: Array.from({ length: count }, (_, i) => ({ id: 'guest' + i, companionId: 'guest' + i,
      name: 'Guest ' + i, provider: 'codex', bondPack: { personality: 'gentle' } })),
    room2d: { version: 2, items: DEFAULT_FURNITURE }, status: () => ({}) };
  scene.syncShellState(state);
  resetMovement(scene.player, { x: 585, y: 650 });
  scene.companions.forEach((actor, i) => {
    resetMovement(actor, { x: 630 + i * 48, y: 650 });
    actor.nextAction = Infinity;
  });
  const frames = n => { for (let i = 0; i < n; i++) scene.fixedUpdate(dt); };
  return { scene, state, keys, frames, player: scene.player };
}

function recruit(scene, actor) {
  for (let i = 0; i < 3; i++) scene.tease(actor, 'tease');
  assert.ok(scene.handTrain.has(actor));
}

test('D trains synchronize in order, skip themselves in target selection and count once', () => {
  const { scene, frames, player } = room();
  scene.boxes = [];
  const [first, second, target, fourth] = scene.companions;
  resetMovement(target, { x: 530, y: 650 });
  recruit(scene, first);
  recruit(scene, second);
  assert.equal(scene.secondaryAction(first), null);
  player.facing = player.visualFacing = -1;
  scene.interactionHeading = { x: -1, y: 0 };
  scene.refreshInteractionTargets();
  assert.equal(scene.getActionTarget('secondary'), target);
  scene.handleKeyDown({ code: 'KeyD' });
  frames(1);
  assert.equal(scene.teaseCombo.stage, 1);
  assert.equal(first.bondGesture?.name, 'poke');
  assert.notEqual(second.bondGesture?.name, 'poke');
  frames(2);
  assert.equal(second.bondGesture?.name, 'poke');
  assert.equal(first.facing, player.facing);
  assert.equal(second.facing, player.facing);
  assert.match(target.reaction.text, /帮手|排着队|商量/);
  scene.handleKeyDown({ code: 'KeyD' });
  frames(4);
  assert.equal(scene.teaseCombo.stage, 2);
  assert.equal(second.bondGesture?.name, 'boo');
  scene.handleKeyDown({ code: 'KeyD' });
  assert.deepEqual(scene.handTrain.members, [first, second, target]);
  assert.ok(!scene.handTrain.has(fourth));
  scene.tease(null, null);
  frames(5);
  for (const actor of scene.handTrain.members) assert.equal(actor.bondGesture?.name, 'poke');
  assert.equal(scene.teaseCombo.target, null);
});

test('a long train delivers all D waves to the tail even when pressed on consecutive frames', () => {
  for (const framesBetween of [6, 1]) {
    const { scene, player } = room(16);
    scene.boxes = [];
    const train = scene.handTrain;
    for (const actor of scene.companions) assert.ok(train.join(actor, 0));
    assert.equal(train.members.length, 16);
    const tail = train.members.at(-1);
    const locked = new Set([player]);
    const expected = Array.from({ length: 24 }, (_, index) => ['poke', 'boo', 'taunt'][index % 3]);
    const received = [];
    let previous;
    for (let frame = 0; frame < (expected.length - 1) * framesBetween + 32; frame++) {
      scene.time = frame * dt;
      if (frame % framesBetween === 0 && frame / framesBetween < expected.length) {
        const index = frame / framesBetween;
        train.mimic({ name: expected[index], stage: index % 3 + 1 });
      }
      train.step(dt, locked);
      if (tail.bondGesture && tail.bondGesture !== previous) {
        previous = tail.bondGesture;
        received.push(previous.name);
      }
    }
    assert.deepEqual(received, expected);
    assert.equal(train.links.get(tail).cues.length, 0);
  }
});

test('shortening a train keeps pending waves spaced and coalesces inputs at the same time', () => {
  const { scene, player } = room(12);
  const train = scene.handTrain;
  for (const actor of scene.companions) assert.ok(train.join(actor, 0));
  const tail = train.members.at(-1);
  const locked = new Set([player]);
  const tick = time => { scene.time = time; train.step(dt, locked); };
  train.mimic({ name: 'poke', stage: 1 });
  tick(.10);
  for (const actor of train.members.slice(0, 8)) train.remove(actor);
  train.mimic({ name: 'boo', stage: 2 });
  train.mimic({ name: 'taunt', stage: 3 });
  assert.equal(train.links.get(tail).cues.length, 2);
  tick(.20);
  assert.equal(tail.bondGesture, undefined);
  tick(.33);
  assert.equal(tail.bondGesture?.name, 'poke');
  tick(.44);
  assert.equal(tail.bondGesture?.name, 'taunt');
});

test('locked and detached train members discard pending cues and owned gestures', () => {
  const { scene, player } = room(3);
  const train = scene.handTrain;
  const [first, second, third] = scene.companions;
  for (const actor of scene.companions) assert.ok(train.join(actor, 0));
  train.mimic({ name: 'poke', stage: 1 });
  train.step(dt, new Set([player]));
  assert.equal(first.bondGesture?.name, 'poke');
  scene.time = .01;
  train.mimic({ name: 'boo', stage: 2 });
  train.step(dt, new Set([player, first, second]));
  assert.equal(first.bondGesture, null);
  train.remove(third);
  assert.ok(train.join(third, 0));
  scene.time = .20;
  train.step(dt, new Set([player]));
  for (const actor of scene.companions) assert.ok(!actor.bondGesture);
  train.mimic({ name: 'taunt', stage: 3 });
  train.step(dt, new Set([player]));
  assert.equal(first.bondGesture?.name, 'taunt');
  train.clear();
  assert.equal(first.bondGesture, null);
  assert.equal(train.links.size, 0);
  assert.ok(train.join(second, 0));
  scene.time = .40;
  train.step(dt, new Set([player]));
  assert.ok(!second.bondGesture);
});

test('a long train follows a corner without sweeping through any box, then plants its feet', () => {
  const { scene, player } = room(9);
  scene.boxes = [{ left: 450, right: 535, top: 510, bottom: 610 }];
  for (const actor of scene.companions) recruit(scene, actor);
  assert.equal(scene.handTrain.members.length, 9);
  const points = [{ x: 330, y: 650 }, { x: 330, y: 460 }, { x: 650, y: 460 }, { x: 650, y: 690 }];
  for (const to of points) {
    while (Math.hypot(to.x - player.x, to.y - player.y) > .05) {
      const length = Math.hypot(to.x - player.x, to.y - player.y);
      const stride = Math.min(4, length);
      player.x += stride * (to.x - player.x) / length;
      player.y += stride * (to.y - player.y) / length;
      const before = scene.companions.map(({ x, y }) => ({ x, y }));
      scene.time += dt;
      scene.handTrain.step(dt, new Set());
      scene.companions.forEach((actor, index) => {
        assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes));
        assert.ok(clearSegment(before[index], actor, actor.radius, FLOOR, scene.boxes));
        assert.ok(Math.hypot(actor.x - before[index].x, actor.y - before[index].y) <= 415 * dt + .001);
      });
    }
  }
  assert.equal(scene.handTrain.members.length, 9);
  scene.handTrain.step(dt, new Set());
  for (const actor of scene.handTrain.members) {
    assert.equal(actor.moveBlend, 0);
    assert.equal(actor.state, 'idle');
  }
  assert.ok(scene.handTrain.trail.length < 100);
});

test('busy, pensive and room removal release individual links and Shift clears the train', () => {
  const { scene, frames, player, state } = room(5);
  scene.boxes = [];
  const [first, second, third, fourth, fifth] = scene.companions;
  for (const actor of scene.companions) recruit(scene, actor);
  scene.tease(null, null);
  first.mood.unattended = 599;
  second.status = { status: 'asking' };
  third.mood.value = 'pensive';
  frames(1);
  assert.deepEqual(scene.handTrain.members, [first, fourth, fifth]);
  assert.equal(first.mood.unattended, 0);
  assert.ok(!second.bondGesture);
  scene.syncShellState({ ...state, residents: state.residents.filter(row => row.id !== fourth.id) });
  assert.ok(!scene.handTrain.has(fourth));
  assert.ok(scene.triggerDash(player, { x: -1, y: 0 }));
  assert.ok(player.dash);
  assert.deepEqual(scene.handTrain.members, []);
  assert.equal(scene.handTrain.trail.length, 0);
  assert.equal(scene.handTrain.links.size, 0);
  assert.equal(first.bondGesture, null);
});

test('a seated player remains seated on shoulder D3 and reduced motion uses one static light per link', () => {
  const { scene, player, frames } = room(2, false);
  const [first, second] = scene.companions;
  const sofa = scene.furniture.find(row => row.kind === 'lounge-sofa');
  const [left, right] = scene.availableSlots(player, sofa);
  player.seat = { item: sofa, slot: left };
  first.seat = { item: sofa, slot: right };
  Object.assign(player, left.seat);
  Object.assign(first, right.seat);
  for (let i = 0; i < 3; i++) scene.tease(first, 'shoulder');
  assert.equal(player.seat.item, sofa);
  assert.equal(first.seat.item, sofa);
  assert.ok(!scene.handTrain.has(first));
  scene.releaseSeat(player);
  scene.releaseSeat(first);
  resetMovement(player, { x: 630, y: 670 });
  resetMovement(first, { x: 690, y: 670 });
  resetMovement(second, { x: 740, y: 670 });
  first.spriteSet = { idle: 'single' };
  scene.context.assets.set('single', { standee: true, width: 80, height: 106, anchorX: .5, anchorY: 1 });
  for (const actor of [first, second]) recruit(scene, actor);
  frames(2);
  assert.ok(scene.spriteRows(1).rows.some(row => row.entity.original === first && row.asset.standee));
  const leftRig = scene.handTrain.pose(first, -1);
  const rightRig = scene.handTrain.pose(first, 1);
  assert.equal(leftRig.joints.arm_l.angle, -rightRig.joints.arm_r.angle);
  const points = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, arc: (...args) => points.push(args), fill() {} };
  const { rows } = scene.spriteRows(1);
  scene.handTrain.draw(ctx, rows, false, false);
  assert.equal(points.length, 2);
  const heights = [player, first, second].map(actor => {
    const bounds = transformedSpriteBounds(rows.find(row => row.entity.original === actor).transform);
    return bounds.y + bounds.height * .63;
  });
  assert.deepEqual(points.map(([, y]) => y), [
    heights[0] + (heights[1] - heights[0]) / 2, heights[1] + (heights[2] - heights[1]) / 2,
  ]);
  scene.pauseRoomBond();
  assert.equal(scene.handTrain.members.length, 0);
  assert.equal(scene.handTrain.trail.length, 0);
});

for (const action of ['bull_charge', 'slap_launch', 'bonk_flatten', 'chase_bonk', 'tackle_pin']) {
  test(action + ' captures the train, respects walkability, releases an approval and scatters on finish', () => {
    const { scene, frames, player } = room(action === 'bull_charge' ? 9 : 4);
    scene.boxes = [];
    const [attacker, ...team] = scene.companions;
    resetMovement(attacker, { x: 520, y: 650 });
    team.forEach((actor, i) => {
      resetMovement(actor, { x: 640 + i * 45, y: 650 });
      recruit(scene, actor);
    });
    assert.ok(startLightChatShow(scene, attacker, action, { retaliation: true }));
    const show = scene.lightChatShow;
    for (let i = 0; i < 180 && scene.lightChatShow && !show.victims?.size; i++) frames(1);
    assert.equal(show.victims?.size, team.length);
    for (const actor of team) assert.ok(lightChatLocks(scene, actor));
    team[0].status = { status: 'awaiting-approval' };
    frames(1);
    assert.ok(!lightChatLocks(scene, team[0]));
    assert.ok(!scene.handTrain.has(team[0]));
    let poses = false;
    let falls = false;
    for (let i = 0; i < 550 && scene.lightChatShow; i++) {
      const before = [player, ...team.slice(1)].map(({ x, y }) => ({ x, y }));
      frames(1);
      [player, ...team.slice(1)].forEach((actor, index) => {
        assert.ok(clearSegment(before[index], actor, actor.radius, FLOOR, scene.boxes));
      });
      poses ||= Boolean(lightChatPose(scene, team.at(-1)));
      falls ||= show.falls?.size === team.length + 1;
    }
    assert.ok(poses);
    if (action === 'bull_charge') assert.ok(falls);
    assert.equal(scene.lightChatShow, null);
    assert.deepEqual(scene.handTrain.members, action === 'bull_charge' ? [] : team.slice(1));
    assert.equal(Boolean(scene.handTrain.rally), action === 'bull_charge');
    if (action !== 'bull_charge') {
      frames(150);
      assert.deepEqual(scene.handTrain.members, team.slice(1));
    }
    assert.ok(scene.effects.effects.filter(fx => fx.owner === show).every(fx => fx.orbit && fx.life > 0));
    assert.equal(scene.effects.afterimages.filter(fx => fx.owner === show).length, 0);
  });
}

test('bull can be dodged with Shift and sulking keeps the train together', () => {
  const { scene, frames } = room(3);
  scene.boxes = [];
  const [attacker, ...team] = scene.companions;
  resetMovement(attacker, { x: 520, y: 650 });
  for (const actor of team) recruit(scene, actor);
  assert.ok(startLightChatShow(scene, attacker, 'sulking_turn', { retaliation: true }));
  frames(130);
  assert.deepEqual(scene.handTrain.members, team);
  assert.ok(startLightChatShow(scene, attacker, 'bull_charge', { retaliation: true }));
  const show = scene.lightChatShow;
  scene.handleKeyDown({ code: 'ShiftLeft' });
  frames(1);
  assert.equal(scene.handTrain.members.length, 0);
  frames(300);
  assert.ok(!show.trainHit);
  assert.equal(scene.handTrain.rally, null);
});

test('the sofa cue is happy for every personality and legacy input degrades to nod', () => {
  const retired = ['drag', 'to', 'sofa'].join('_');
  assert.equal(lightChatAction(retired), 'nod_react');
  assert.equal(parseLightChatReply(JSON.stringify({ text: '好呀', action: retired })).action, 'nod_react');
  for (const personality of ['gentle', 'clingy', 'energetic', 'tsundere', 'cool', 'chill']) {
    const result = localLightChat({ text: '陪我去沙发坐', personality });
    assert.equal(result.action, 'go_to_sofa');
    assert.match(result.text, /^好呀好呀/);
  }
  assert.equal(localLightChat({ text: '别陪我去沙发坐' }).action, 'nod_react');
  for (const file of ['engine/light-chat-show.js', 'engine/light-chat-fallback.js', 'engine/intimacy-actions.js', 'scenes/living-room.js']) {
    const source = readFileSync(new URL('../public/world/' + file, import.meta.url), 'utf8');
    assert.ok(!source.includes(retired), file);
  }
});

test('a train member goes to the sofa alone, then welcomes the player without discovering the Lv.5 action', () => {
  const { scene, frames, player } = room(3);
  const [actor, second, bystander] = scene.companions;
  resetMovement(bystander, { x: 1000, y: 665 });
  recruit(scene, actor);
  recruit(scene, second);
  let discovered = false;
  scene.discoverBond = (_row, key) => { if (key === 'sofaInvite') discovered = true; };
  assert.ok(startLightChatShow(scene, actor, 'go_to_sofa'));
  assert.deepEqual(scene.handTrain.members, [second]);
  for (let i = 0; i < 300 && scene.lightChatShow; i++) {
    assert.ok(!lightChatLocks(scene, player));
    frames(1);
  }
  assert.equal(player.seat, null);
  assert.equal(actor.seat?.item.kind, 'lounge-sofa');
  assert.ok(scene.sofaWait?.slot);
  const { item, slot } = scene.sofaWait;
  resetMovement(player, slot.entry);
  assert.ok(scene.sit(item));
  frames(90);
  assert.equal(scene.sofaWait, null);
  assert.equal(player.seat?.item, item);
  assert.equal(actor.lightChatBubble?.text, '来啦，快坐～');
  assert.equal(scene.handTrain.members.length, 0);
  assert.ok(!discovered);
});

test('a blocked desk exit cancels sofa travel and restores the original seat', () => {
  const { scene, player } = room(1);
  const [actor] = scene.companions;
  const item = scene.furniture.find(row => row.kind === 'desk-scholar');
  const slot = furnitureSlots(item)[0];
  const reservation = { item, slot };
  resetMovement(actor, slot.seat);
  actor.seat = reservation;
  resetMovement(player, slot.exit);
  assert.ok(startLightChatShow(scene, actor, 'go_to_sofa'));

  for (let i = 0; i < 30 && scene.lightChatShow?.phase !== 'travel'; i++) stepLightChatShow(scene, dt);
  assert.equal(scene.lightChatShow?.phase, 'travel');
  assert.ok(actor.transition);
  assert.equal(actor.transition.reservation, reservation);
  assert.equal(actor.transition.elapsed, 0);
  // Advance the show with the exit still occupied throughout its travel timeout.
  for (let i = 0; i < 60 && scene.lightChatShow; i++) stepLightChatShow(scene, dt);
  assert.equal(scene.lightChatShow, null);
  assert.equal(actor.transition, null);
  assert.equal(actor.seat, reservation);
  assert.equal(actor.pendingSeat, null);
  assert.equal(scene.sofaWait, null);
  assert.ok(!lightChatLocks(scene, actor));
  assert.deepEqual({ x: actor.x, y: actor.y }, slot.seat);
});

test('blocked PC travel plants both bodies and releases quickly, while Shift escapes open travel', () => {
  for (const escape of [false, true]) {
    const { scene, frames, player } = room(1);
    const [actor] = scene.companions;
    assert.ok(startLightChatShow(scene, actor, 'drag_to_pc'));
    for (let i = 0; i < 90 && scene.lightChatShow?.phase !== 'travel'; i++) frames(1);
    assert.equal(scene.lightChatShow?.phase, 'travel');
    if (escape) {
      assert.ok(scene.handleKeyDown({ code: 'ShiftLeft' }));
      frames(1);
      assert.equal(scene.lightChatShow, null);
      assert.ok(player.dash);
    } else {
      const phase = player.walkPhase;
      scene.boxes = [{ left: FLOOR.leftTop, right: FLOOR.rightTop, top: FLOOR.top, bottom: FLOOR.bottom }];
      frames(2);
      assert.equal(player.moveBlend, 0);
      assert.equal(player.walkPhase, phase);
      assert.equal(lightChatPose(scene, player)?.z || 0, 0);
      frames(70);
      assert.ok(!scene.lightChatLocksPlayer());
    }
    finishLightChatShow(scene);
  }
});

test('an unavailable sofa falls back to an unlocked happy pose without reserving any seat', () => {
  const { scene, frames, player } = room(1);
  const [actor] = scene.companions;
  scene.furniture = scene.furniture.filter(item => item.kind !== 'lounge-sofa');
  assert.ok(startLightChatShow(scene, actor, 'go_to_sofa'));
  frames(16);
  assert.equal(scene.lightChatShow?.phase, 'impact');
  assert.equal(lightChatPose(scene, actor)?.slot, 'happy');
  assert.equal(lightChatLocks(scene, player), false);
  assert.equal(actor.pendingSeat, null);
  frames(55);
  assert.equal(scene.lightChatShow, null);
  assert.equal(scene.sofaWait, null);
});

test('room exit and build cancel all pending train cues', () => {
  for (const method of ['exit', 'build']) {
    const { scene, state } = room(2);
    for (const actor of scene.companions) recruit(scene, actor);
    scene.tease(null, null);
    if (method === 'build') scene.syncShellState({ ...state, mode: 'build' });
    else scene.exit();
    assert.deepEqual(scene.handTrain.members, []);
    assert.equal(scene.handTrain.links.size, 0);
    assert.equal(scene.handTrain.trail.length, 0);
  }
});

test('sustained player movement settles each car at its own trailing position', () => {
  const { scene, frames, keys, player } = room(3);
  const team = scene.companions;
  team.forEach(actor => recruit(scene, actor));
  keys.add('ArrowLeft');
  frames(29);
  const lineup = [player, ...team];
  assert.ok(player.x < 500);
  for (let i = 1; i < lineup.length; i++) {
    assert.ok(Math.abs(lineup[i].x - lineup[i - 1].x - 40) < 5,
      JSON.stringify(lineup.map(row => [row.x, row.y])));
  }
});


test('a following train member yields to a teammate’s seat exit path', () => {
  const { scene } = room(2);
  scene.boxes = [];
  const [rising, follower] = scene.companions;
  const train = scene.handTrain;
  resetMovement(rising, { x: 630, y: 620 });
  resetMovement(follower, { x: 690, y: 670 });
  assert.ok(train.join(rising, 0));
  assert.ok(train.join(follower, 0));
  const exit = { x: 630, y: 720 };
  rising.transition = { to: exit, entering: false };
  train.behind = () => ({ x: 580, y: 670 });
  train.links.get(follower).catchUp = true;
  scene.stepSeat = () => true;

  for (let i = 0; i < 15; i++) train.step(dt, new Set());
  assert.ok(follower.x >= rising.x + rising.radius + follower.radius - 1e-8);

  train.links.get(rising).catchUp = true;
  scene.stepSeat = actor => {
    Object.assign(actor, exit, { transition: null });
    return true;
  };
  train.step(dt, new Set());
  assert.deepEqual({ x: rising.x, y: rising.y }, exit);
  assert.ok(train.has(rising));
});

test('a stopped player lets a distant recruit catch up smoothly', () => {
  const { scene, player, frames } = room(1);
  scene.boxes = [];
  const [actor] = scene.companions;
  resetMovement(actor, { x: player.x + 165, y: player.y });
  recruit(scene, actor);
  const startX = actor.x;
  frames(1);
  assert.ok(startX - actor.x > 0 && startX - actor.x <= 415 * dt + .001);
  frames(100);
  assert.ok(scene.handTrain.has(actor));
  assert.ok(Math.abs(actor.x - player.x - 40) < 2);
  assert.equal(actor.moveBlend, 0);
  assert.equal(actor.state, 'idle');
});

test('the standing train closes the empty slot left by a middle companion', () => {
  const { scene, state, player, frames } = room(3);
  scene.boxes = [];
  const [first, middle, last] = scene.companions;
  scene.companions.forEach((actor, index) => {
    resetMovement(actor, { x: player.x + 40 * (index + 1), y: player.y });
    recruit(scene, actor);
  });
  frames(3);
  scene.syncShellState({ ...state, residents: state.residents.filter(row => row.id !== middle.id) });
  const startX = last.x;
  frames(1);
  assert.ok(startX - last.x > 0 && startX - last.x <= 415 * dt + .001);
  frames(90);
  assert.deepEqual(scene.handTrain.members, [first, last]);
  assert.ok(Math.abs(last.x - first.x - 40) < 2);
  assert.equal(last.moveBlend, 0);
});

test('only a distant car stalled against a wall for 1.2 seconds disconnects', () => {
  const { scene, player, frames } = room(3);
  const [first, stalled, last] = scene.companions;
  resetMovement(first, { x: player.x + 40, y: player.y });
  resetMovement(stalled, { x: player.x + 215, y: player.y });
  resetMovement(last, { x: player.x + 100, y: player.y });
  scene.boxes = [];
  for (const actor of [first, stalled, last]) recruit(scene, actor);
  const startingX = stalled.x;
  scene.boxes = [{ left: startingX - stalled.radius - 25, right: startingX - stalled.radius,
    top: FLOOR.top, bottom: FLOOR.bottom }];
  frames(71);
  assert.ok(scene.handTrain.has(stalled));
  assert.equal(stalled.x, startingX);
  assert.equal(stalled.moveBlend, 0);
  frames(2);
  assert.deepEqual(scene.handTrain.members, [first, last]);
});

test('default happy companions use articulated arms for a synchronized boo on join and after a pat', () => {
  const { scene, frames } = room(1);
  const [actor] = scene.companions;
  const manifest = JSON.parse(readFileSync(new URL('../public/world/assets/manifest.json', import.meta.url), 'utf8'));
  const rig = manifest.rigs.claude_idle;
  scene.context.rigs = new Map([['claude_idle', rig]]);
  actor.rigBase = 'claude_idle';
  actor.spriteSet = { idle: 'claude_idle', happy: 'claude_happy' };
  const visualIds = [actor.spriteSet.idle, actor.spriteSet.happy, ...rig.parts.map(part => part.assetId)];
  for (const entry of manifest.assets.filter(row => visualIds.includes(row.id))) {
    scene.context.assets.set(entry.id, { ...entry, image: {}, mask: new Uint8Array([255]), maskWidth: 1, maskHeight: 1 });
  }
  recruit(scene, actor);
  for (const expression of ['join', 'pat']) {
    scene.tease(null, null);
    scene.tease(null, null);
    frames(8);
    if (expression === 'pat') {
      actor.state = 'happy';
      actor.userPatUntil = scene.time + 1;
    }
    assert.equal(scene.expressionFor(actor), scene.context.assets.get('claude_happy'));
    const row = scene.spriteRows(1).rows.find(row => row.entity.original === actor);
    assert.equal(row.entity.gesture?.name, 'boo');
    assert.ok(row.entity.gesture.amount > .8);
    assert.equal(row.entity.bonePose.joints, undefined);
    assert.ok(row.transform.layers?.some(layer => layer.id === 'arm_l'));
    assert.ok(row.transform.layers?.some(layer => layer.id === 'arm_r'));
    frames(30);
  }
});

for (const edge of ['top', 'bottom']) {
  test('bull charge keeps carrying a train after it reaches the ' + edge + ' floor edge', () => {
    const { scene, player, frames } = room(3);
    const [attacker, ...team] = scene.companions;
    scene.boxes = [];
    const y = edge === 'top' ? FLOOR.top + 28 : FLOOR.bottom - 28;
    resetMovement(attacker, { x: 825, y });
    resetMovement(player, { x: 890, y });
    team.forEach((actor, i) => {
      resetMovement(actor, { x: player.x + 40 * (i + 1), y });
      recruit(scene, actor);
    });
    assert.ok(startLightChatShow(scene, attacker, 'bull_charge', { retaliation: true }));
    const show = scene.lightChatShow;
    for (let i = 0; i < 150 && show.phase !== 'charge'; i++) frames(1);
    assert.equal(show.phase, 'charge');
    assert.equal(show.victims.size, team.length);
    const edgeCar = team[edge === 'top' ? 1 : 0];
    const begin = edgeCar.x;
    for (let i = 0; i < 150 && show.phase === 'charge'; i++) {
      const before = { x: edgeCar.x, y: edgeCar.y };
      frames(1);
      assert.ok(clearSegment(before, edgeCar, edgeCar.radius, FLOOR, scene.boxes));
    }
    assert.equal(show.phase, 'dizzy');
    assert.ok(show.falls.has(edgeCar));
    assert.ok(edgeCar.x - begin > 250, 'the outside car continues along the border');
    assert.ok(edgeCar.x >= player.x - 55, 'the outside car does not get left behind');
  });
}

const coords = ({ x, y }) => ({ x, y });
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function startPile({ y = 650, boxes = [], positions, bystander = false, onRush = () => {} } = {}) {
  const count = positions?.length ?? 8;
  const { scene, player, frames } = room(count + (bystander ? 2 : 1));
  const [attacker, ...companions] = scene.companions;
  const team = companions.slice(0, count);
  scene.boxes = boxes;
  resetMovement(attacker, { x: 520, y });
  resetMovement(player, { x: 585, y });
  team.forEach((actor, i) => {
    const [x, offset] = positions?.[i] ?? [532 - (i % 4) * 42, i < 4 ? -43 : 43];
    resetMovement(actor, { x: x - (i >= 4 && !positions ? 17 : 0), y: y + offset });
    assert.ok(scene.handTrain.join(actor, 0));
  });
  const outsider = bystander ? companions.at(-1) : null;
  if (outsider) resetMovement(outsider, { x: 815, y });
  assert.ok(startLightChatShow(scene, attacker, 'bull_charge', { retaliation: true }));
  const show = scene.lightChatShow;
  for (let i = 0; i < 60 && show.phase === 'windup'; i++) stepLightChatShow(scene, dt);
  assert.equal(show.phase, 'rush');
  onRush({ scene, show, player, attacker, team });
  for (let i = 0; i < 70 && show.phase === 'rush'; i++) stepLightChatShow(scene, dt);
  assert.equal(show.phase, 'charge');
  assert.equal(show.victims.size, count);
  const actors = [player, attacker, ...team];
  const checkedFrame = () => {
    const before = actors.map(coords);
    frames(1);
    actors.forEach((actor, index) => {
      assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes), 'walkable: ' + actor.id);
      assert.ok(clearSegment(before[index], actor, actor.radius, FLOOR, scene.boxes), 'clear sweep: ' + actor.id);
    });
  };
  return { scene, show, player, attacker, team, outsider, actors, checkedFrame, frames };
}

function assertSeparated(rows) {
  for (const [index, row] of rows.entries()) {
    for (const other of rows.slice(index + 1)) {
      assert.ok(gap(row, other) >= row.radius + other.radius + 3 - 1e-8,
        row.id + ' overlaps ' + other.id + ' at distance ' + gap(row, other));
    }
  }
}

for (const y of [650, FLOOR.bottom - 25]) {
  test('an eight-car bull charge gathers a snake and scatters safely at y=' + y, () => {
    const positions = y === 650 ? undefined :
      [[545, -40], [504, -40], [463, -40], [422, -40], [401, -76], [443, -76], [485, -76], [527, -76]];
    const { scene, show, player, attacker, team, actors, checkedFrame } = startPile({
      y, positions, boxes: [{ left: 1090, right: 1150, top: FLOOR.top, bottom: FLOOR.bottom }],
    });
    assert.ok(team.some(actor => actor.x < attacker.x));
    const farthest = () => Math.max(...team.map(actor => gap(actor, player)));
    assert.ok(farthest() > 160);
    for (let i = 0; i < 11; i++) checkedFrame();
    assert.equal(show.phase, 'charge');
    assert.ok(farthest() < 60, 'gathered within .18s: ' + farthest());
    const heights = team.map(actor => lightChatPose(scene, actor).z);
    assert.ok(Math.max(...heights) - Math.min(...heights) > 35, 'clearly staggered heights');
    const offsets = team.map(actor => actor.x - player.x);
    while (show.phase === 'charge') {
      assert.ok(farthest() < 60);
      assert.ok(team.every(actor => actor.x > attacker.x));
      if (player.x < 990) team.forEach((actor, i) => assert.ok(Math.abs(actor.x - player.x - offsets[i]) < 1e-8,
        'steady offset: ' + [actor.id, player.x, actor.x - player.x, offsets[i]]));
      checkedFrame();
    }
    assert.equal(show.phase, 'dizzy');
    assert.equal(show.falls.size, actors.length);
    assertSeparated([...show.falls].map(([actor, fall]) => ({ ...fall.target, radius: actor.radius, id: actor.id })));
    while (show.age < .27) checkedFrame();
    for (const [actor, fall] of show.falls) assert.ok(gap(actor, fall.target) < 1e-8 && fall.stars);
    assertSeparated(actors);
    while (scene.lightChatShow) checkedFrame();
    assert.equal(scene.handTrain.members.length, 0);
    assert.ok(actors.every(actor => !lightChatLocks(scene, actor)));
    const surviving = scene.effects.effects.filter(fx => fx.owner === show);
    assert.ok(surviving.some(fx => fx.actor === player));
    assert.ok(surviving.every(fx => fx.orbit && fx.life > 0));
    scene.effects.update(1.2);
    assert.ok(!scene.effects.effects.some(effect => effect.owner === show));
  });
}

test('a bull pile follows through a narrow gap and routes the outside car around furniture', () => {
  const { show, player, team, checkedFrame } = startPile({
    positions: [[550, -75], [530, 0], [476, 0], [430, 38]],
    boxes: [{ left: 485, right: 640, top: 603, bottom: 624 },
      { left: 690, right: 970, top: 555, bottom: 626 },
      { left: 690, right: 970, top: 674, bottom: 730 }],
  });
  assert.equal(show.chargeLead, team[1]);
  while (show.phase === 'charge' && player.x < 810) checkedFrame();
  assert.equal(show.phase, 'charge');
  assert.ok(team.every(actor => gap(player, actor) < 55));
  assert.ok(team.every(actor => Math.abs(actor.y - player.y) <= 24 - actor.radius), JSON.stringify(team.map(coords)));
  while (show.phase === 'charge' && player.x < 1040) checkedFrame();
  assert.equal(show.phase, 'charge');
  assert.ok(team.some(actor => Math.abs(actor.y - player.y) > 9), 'the pile expands again in open space');
});

const chargeWall = x => ({ left: x, right: x + 50, top: FLOOR.top, bottom: FLOOR.bottom });

test('a sidestepping player is carried when the bull strikes the first car', () => {
  const { scene, show, player, attacker, team, actors, checkedFrame } = startPile({
    positions: [[570, 0], [630, 46], [680, 78]],
    boxes: [chargeWall(950)],
    onRush: ({ player }) => resetMovement(player, { x: 585, y: 725 }),
  });
  assert.equal(show.chargeLead, team[0]);
  assert.equal(show.trainHit, true);
  assert.ok(attacker.x < team[0].x);
  assert.equal(show.fear.text, '不要不要啊~！');
  assert.ok(actors.every(row => lightChatLocks(scene, row)));
  assert.equal(lightChatPose(scene, player).slot, 'surprise');
  assert.ok(scene.effects.effects.some(effect => effect.owner === show && effect.actor === player && effect.text === '!'));
  for (let i = 0; i < 11; i++) checkedFrame();
  assert.ok(gap(player, team[0]) < 20);
  assert.ok(player.x > 620);
  assert.ok(scene.effects.effects.some(effect => effect.owner === show && effect.actor === player && effect.tear));
  while (show.phase === 'charge') checkedFrame();
  assert.equal(show.phase, 'dizzy');
  assert.equal(show.fear, null);
  assert.deepEqual(new Set(show.falls.keys()), new Set(actors));
  while (show.age < .27) checkedFrame();
  assertSeparated(actors);
  for (const row of actors) {
    assert.ok(show.falls.get(row).stars);
    assert.ok(scene.effects.effects.some(effect => effect.owner === show && effect.actor === row && effect.orbit));
  }
  while (scene.lightChatShow) checkedFrame();
  assert.equal(scene.handTrain.members.length, 0);
  assert.ok(actors.every(row => !lightChatLocks(scene, row) && !lightChatPose(scene, row)));
});

for (const evade of ['out of reach', 'jump', 'automatic dash']) {
  test('the first car is hit with a player in line who is ' + evade, () => {
    const { show, player, team, attacker, scene, checkedFrame } = startPile({
      positions: [[578, 0]],
      onRush: ({ scene, show, player }) => {
        if (evade === 'out of reach') {
          resetMovement(player, { x: 1200, y: 650 });
          show.rushLeft = 40;
        } else if (evade === 'jump') {
          Object.assign(player, { z: 24, vz: 10 });
        } else {
          assert.ok(scene.triggerDash(player, { x: 1, y: 0 }, 1, { automatic: true }));
          player.dash.needsEgress = true;
        }
      },
    });
    assert.equal(show.chargeLead, team[0]);
    assert.ok(attacker.x < team[0].x);
    assert.equal(player.z, 0);
    assert.equal(player.vz, 0);
    assert.equal(player.dash, null);
    checkedFrame();
    assert.equal(show.phase, 'charge');
    assert.ok(lightChatLocks(scene, player));
  });
}

for (const pushExit of [false, true]) {
  test('bull safely catches a rising train member with pushExit=' + pushExit, () => {
    const reservation = { item: { id: 'test-seat' }, slot: { pose: 'sit', exit: { x: 575, y: 650 } } };
    const { show, scene, team, checkedFrame } = startPile({
      positions: [[570, 0], [620, 55]],
      onRush: ({ player, team }) => {
        resetMovement(player, { x: 590, y: 718 });
        Object.assign(team[0], {
          seat: reservation, transition: { from: { x: 558, y: 650 }, to: reservation.slot.exit,
            entering: false, pushExit, reservation }, z: 11, vz: 5,
        });
        Object.assign(team[1], { z: 15, vz: 10 });
      },
    });
    assert.equal(show.chargeLead, team[0]);
    for (const row of team) {
      for (const key of ['seat', 'pendingSeat', 'transition', 'z', 'vz']) assert.ok(!row[key], key);
      assert.ok(lightChatLocks(scene, row));
    }
    assert.equal(team[0].vacatedExit, reservation.slot.exit);
    checkedFrame();
    assert.equal(show.phase, 'charge');
  });
}

test('tied rush contacts still prefer the player', () => {
  const { show, player } = startPile({
    positions: [[585, 0]],
    onRush: ({ player, team }) => { team[0].x = player.x + team[0].radius - player.radius; },
  });
  assert.equal(show.chargeLead, player);
});

for (const kind of ['inside furniture', 'working', 'awaiting approval']) {
  test('the bull leaves a protected train member alone when ' + kind, () => {
    const { scene, player } = room(2);
    const [attacker, member] = scene.companions;
    scene.boxes = [];
    resetMovement(attacker, { x: 520, y: 650 });
    resetMovement(member, { x: 570, y: 650 });
    assert.ok(scene.handTrain.join(member, 0));
    assert.ok(startLightChatShow(scene, attacker, 'bull_charge', { retaliation: true }));
    const show = scene.lightChatShow;
    while (show.phase === 'windup') stepLightChatShow(scene, dt);
    resetMovement(player, { x: 585, y: 725 });
    if (kind === 'inside furniture') {
      scene.boxes = [{ left: 565, right: 609, top: 618, bottom: 670 }];
      member.transition = { entering: false, to: { x: 635, y: 650 } };
    } else {
      member.status = kind === 'working' ? { editingFiles: true } : { status: 'awaiting-approval' };
    }
    const transition = member.transition;
    const before = coords(member);
    for (let i = 0; i < 30 && show.phase === 'rush'; i++) stepLightChatShow(scene, dt);
    assert.equal(show.phase, 'dizzy');
    assert.deepEqual([...show.falls.keys()], [attacker]);
    assert.deepEqual(coords(member), before);
    assert.equal(member.transition, transition);
    assert.ok(!show.trainHit && !lightChatLocks(scene, member));
  });
}

test('the player can go around a furniture corner while the hit car advances', () => {
  const { scene, show, player, team, checkedFrame } = startPile({
    positions: [[570, 0], [735, 50]],
    boxes: [{ left: 600, right: 706, top: 678, bottom: 702 }, chargeWall(1025)],
    onRush: ({ player }) => resetMovement(player, { x: 642, y: 730 }),
  });
  assert.ok(!clearSegment(player, team[0], player.radius, FLOOR, scene.boxes));
  checkedFrame();
  assert.ok(show.carriedPlayer.detour?.length > 0);
  while (show.phase === 'charge' && team[0].x < 830) checkedFrame();
  assert.equal(show.phase, 'charge');
  assert.ok(gap(player, team[0]) < 45);
});

for (const positions of [[[570, 0]], [[570, 0], [630, 46]]]) {
  test('approval releases the hit car without stalling the remaining group (' + positions.length + ' cars)', () => {
    const { scene, show, player, attacker, team, checkedFrame } = startPile({
      positions, boxes: [chargeWall(950)],
      onRush: ({ player }) => resetMovement(player, { x: 585, y: 725 }),
    });
    const hit = team[0];
    const original = coords(hit);
    if (positions.length > 1) for (let i = 0; i < 11; i++) checkedFrame();
    const lockedAt = coords(hit);
    hit.status = { status: 'awaiting-approval' };
    const start = attacker.x;
    for (let i = 0; i < 16; i++) checkedFrame();
    assert.equal(show.phase, 'charge');
    assert.notEqual(show.chargeLead, hit);
    assert.ok(attacker.x > start + 110);
    assert.ok(player.x > original.x + 70);
    assert.deepEqual(coords(hit), lockedAt);
    assert.ok(!lightChatLocks(scene, hit) && !scene.handTrain.has(hit));
    while (show.phase === 'charge') checkedFrame();
    assert.ok(show.falls.has(player));
    assert.ok(team.slice(1).every(row => show.falls.has(row)));
    assert.ok(!show.falls.has(hit));
  });
}

test('a hit car pinned at a wall immediately shares the fall with the whole train', () => {
  const { show, scene, actors, team, checkedFrame } = startPile({
    positions: [[570, 0], [520, 47]],
    boxes: [chargeWall(587)],
    onRush: ({ player }) => resetMovement(player, { x: 555, y: 715 }),
  });
  assert.equal(show.chargeLead, team[0]);
  checkedFrame();
  assert.equal(show.phase, 'dizzy');
  assert.equal(show.falls.size, actors.length);
  while (show.age < .27) checkedFrame();
  assertSeparated(actors);
  while (scene.lightChatShow) checkedFrame();
  assert.equal(scene.handTrain.members.length, 0);
});

test('an approval releases a car inside the pile without stopping the charge in open space', () => {
  const { scene, show, player, team, checkedFrame } = startPile();
  for (let i = 0; i < 12; i++) checkedFrame();
  const released = team[0];
  assert.ok(gap(player, released) < player.radius + released.radius);
  released.status = { status: 'awaiting-approval' };
  const start = player.x;
  for (let i = 0; i < 16; i++) checkedFrame();
  assert.equal(show.phase, 'charge');
  assert.ok(player.x - start > 110);
  assert.ok(!lightChatLocks(scene, released));
  assert.ok(!scene.handTrain.has(released));
  assert.ok(!show.releasedChargeVictims.has(released));
});

for (const phase of ['charge', 'dizzy']) {
  test('interrupting a bull pile during ' + phase + ' separates the actors and clears the show', () => {
    const { scene, show, actors, checkedFrame } = startPile({ boxes: [
      { left: 900, right: 950, top: FLOOR.top, bottom: FLOOR.bottom },
    ], positions: [[570, 0], [626, 45], [685, 52]],
    onRush: ({ player }) => resetMovement(player, { x: 585, y: 725 }) });
    for (let i = 0; i < 11; i++) checkedFrame();
    if (phase === 'dizzy') {
      while (show.phase === 'charge') checkedFrame();
      checkedFrame();
    }
    assert.throws(() => assertSeparated(actors));
    if (phase === 'charge') scene.state.workbenchAttention = true;
    else scene.syncShellState({ ...scene.state, mode: 'build' });
    checkedFrame();
    assertSeparated(actors);
    assert.equal(scene.handTrain.rally, null);
    assert.equal(scene.lightChatShow, null);
    assert.equal(scene.handTrain.members.length, 0);
    assert.ok(actors.every(actor => !lightChatLocks(scene, actor) && !lightChatPose(scene, actor)));
    assert.ok(!scene.effects.effects.some(effect => effect.owner === show));
    assert.ok(!scene.effects.afterimages.some(effect => effect.owner === show));
  });
}

test('a bull pile stops and topples a bystander on contact', () => {
  const { show, player, outsider, checkedFrame } = startPile({ bystander: true });
  while (show.phase === 'charge') checkedFrame();
  assert.equal(show.phase, 'dizzy');
  assert.ok(show.falls.has(outsider));
  assert.ok(player.x < outsider.x);
});

test('slap_launch still sends the train out in a fan', () => {
  const { scene } = room(3);
  const [attacker, ...team] = scene.companions;
  scene.boxes = [];
  resetMovement(attacker, { x: 520, y: 650 });
  resetMovement(team[0], { x: 630, y: 605 });
  resetMovement(team[1], { x: 630, y: 720 });
  team.forEach(actor => assert.ok(scene.handTrain.join(actor, 0)));
  assert.ok(startLightChatShow(scene, attacker, 'slap_launch', { retaliation: true }));
  const show = scene.lightChatShow;
  for (let i = 0; i < 60 && show.phase !== 'impact'; i++) stepLightChatShow(scene, dt);
  assert.equal(show.victims.size, 2);
  const starts = team.map(coords);
  for (let i = 0; i < 25; i++) stepLightChatShow(scene, dt);
  assert.ok(team[0].y > starts[0].y + 10);
  assert.ok(team[1].y < starts[1].y - 12);
});

test('slap flight and both recovery steps stay on the walkable side of furniture for every train member', () => {
  const { scene, player } = room(3);
  const [attacker, ...team] = scene.companions;
  const barrier = { left: 686, right: 724, top: 550, bottom: 750 };
  scene.boxes = [];
  resetMovement(attacker, { x: 542, y: 650 });
  resetMovement(team[0], { x: 630, y: 605 });
  resetMovement(team[1], { x: 630, y: 701 });
  for (const row of team) assert.ok(scene.handTrain.join(row, 0));
  assert.ok(startLightChatShow(scene, attacker, 'slap_launch', { retaliation: true }));
  const show = scene.lightChatShow;
  const rows = [player, ...team];
  const orbits = new Set();
  for (let tick = 0; scene.lightChatShow && tick < 120; tick++) {
    if (show.phase === 'impact') {
      scene.boxes = [barrier];
      if (show.age > .1 && show.age < .2) {
        player.gesture = { name: 'reach', since: scene.time };
        assert.ok(scene.spriteRows(1, false).actors.find(row => row.original === player)?.chatPose?.step);
      }
    }
    const previous = rows.map(coords);
    stepLightChatShow(scene, dt);
    rows.forEach((row, i) => {
      assert.ok(clearSegment(previous[i], row, row.radius, FLOOR, scene.boxes));
      assert.ok(row.x <= barrier.left - row.radius + .01);
    });
    scene.effects.effects.filter(fx => fx.orbit && fx.owner === show).forEach(fx => orbits.add(fx.actor));
  }
  assert.equal(scene.lightChatShow, null);
  assert.deepEqual(orbits, new Set(rows));
  assert.ok(show.planted && show.travelled > 0 && show.travelled < 116);
  assert.deepEqual(scene.handTrain.members, team);
});

function finishPile(options) {
  const run = startPile(options);
  for (let i = 0; i < 360 && run.scene.lightChatShow; i++) run.frames(1);
  assert.equal(run.scene.lightChatShow, null);
  assert.equal(run.scene.handTrain.rally.until, run.scene.time + 1);
  return run;
}

for (const nearTarget of [false, true]) {
  test('remapped rally restores the eight original cars with nearby target=' + nearTarget, () => {
    const { scene, player, team, outsider, frames } = finishPile({ bystander: true });
    const train = scene.handTrain;
    scene.state.keybinds = { ...DEFAULT_KEYBINDS, secondary: 'KeyV' };
    scene.getActionTarget = () => nearTarget ? outsider : null;
    scene.tease = train.mimic = scene.showBubble = () => assert.fail('rally should only regroup');
    const sounds = [];
    scene.context.effectSound = key => sounds.push(key);
    const start = team.map(coords);
    const combo = scene.teaseCombo;
    scene.handleKeyDown({ code: 'KeyV' });
    assert.deepEqual(train.members, team);
    assert.equal(train.rally, null);
    assert.equal(scene.teaseCombo, combo);
    assert.deepEqual(sounds, ['trainRally']);
    assert.equal(player.gesture.name, 'rally');
    assert.ok(team.every(actor => train.links.get(actor).catchUp && train.links.get(actor).hop > 0));
    frames(30);
    assert.ok(team.every((actor, i) => gap(actor, start[i]) > 1));
    frames(100);
    assert.deepEqual(train.members, team);
    for (const actor of team) assert.ok(gap(actor, train.behind(train.links.get(actor).offset, actor)) < 4, actor.id);
  });
}

test('the rally clock survives walking and expires at the exact deadline', () => {
  const { scene, frames } = finishPile();
  const until = scene.handTrain.rally.until;
  scene.context.keys.add('ArrowUp');
  frames(50);
  assert.equal(scene.handTrain.rally.until, until);
  scene.time = until - .00001;
  assert.ok(scene.rallyCandidates());
  scene.time = until;
  assert.equal(scene.rallyCandidates(), null);
});

test('rally filters former members again when the key is pressed', () => {
  const { scene, team } = finishPile();
  team[0].status = { status: 'asking' };
  team[1].mood.value = 'pensive';
  team[2].dash = {};
  team[3].transition = { entering: true };
  scene.companions = scene.companions.filter(a => a !== team[4]);
  team[2].dash.passage = { through: new Set([team[5]]) };
  team[6].activity = { type: 'running' };
  scene.activateInteraction('secondary', null, { keyEvent: {} });
  assert.deepEqual(scene.handTrain.members, [team[7]]);
});

for (const [label, cancel] of Object.entries({
  unavailable: (s, a) => { a.status = { status: 'asking' }; },
  seated: s => { s.player.seat = { slot: {} }; },
  rising: s => { s.player.transition = { entering: false }; },
  dash: s => { s.handleKeyDown({ code: 'ShiftLeft' }); s.fixedUpdate(dt); },
  pause: s => s.pauseRoomBond(),
  exit: s => s.exit(),
  room: s => s.syncShellState({ ...s.state, roomId: 'new-room' }),
  build: s => s.syncShellState({ ...s.state, mode: 'build' }),
  attention: s => s.syncShellState({ ...s.state, workbenchAttention: true }),
  snapshot: s => s.applyWorldSnapshot(s.exportWorldSnapshot()),
  show: (s, a) => startLightChatShow(s, a, 'nod_react'),
  join: (s, a) => s.handTrain.join(a, 0),
  preview: s => stopDebugAction(s),
})) {
  test('rally is cleared on ' + label, () => {
    const { scene, team } = finishPile({ positions: [[530, -43]] });
    cancel(scene, team[0]);
    assert.equal(scene.rallyCandidates(), null);
    assert.equal(scene.handTrain.rally, null);
  });
}

for (const atStart of [true, false]) {
  test('a bull fallback keeps its train when obstructed at ' + (atStart ? 'start' : 'rush'), () => {
    const { scene, frames } = room(2);
    const [attacker, member] = scene.companions;
    resetMovement(member, { x: 550, y: 725 });
    scene.boxes = atStart ? [] : [{ left: 605, right: 610, top: 600, bottom: 700 }];
    scene.handTrain.join(member, 5);
    if (atStart) attacker.z = 1;
    assert.ok(startLightChatShow(scene, attacker, 'bull_charge', { retaliation: true }));
    const show = scene.lightChatShow;
    frames(160);
    assert.equal(show.name, 'bonk_flatten');
    assert.ok(show.trainHit);
    assert.deepEqual(scene.handTrain.members, [member]);
    assert.equal(scene.handTrain.rally, null);
  });
}

test('rally pose raises the forward arm and hops once in either facing', () => {
  const { scene } = room();
  for (const native of [-1, 1]) for (const facing of [-1, 1]) {
    const pose = t => scene.handTrain.rallyPose(t, facing, native);
    const apex = pose(.235);
    assert.equal(apex.z, 23);
    assert.ok(apex.joints[native < 0 ? 'arm_l' : 'arm_r'].angle * native < -2);
    assert.ok(apex.lean * facing > 0);
    assert.ok(pose(.03).squash > 0 && pose(.44).squash > 0);
    assert.equal(pose(.03).z + pose(.44).z, 0);
    assert.ok(pose(.15).z < apex.z && pose(.32).z < apex.z);
    assert.equal(pose(.48), null);
  }
});

for (const wall of [true, false]) {
  test('evading the bull keeps the train and offers no rally, wall=' + wall, () => {
    const { scene, player } = room(2);
    const [attacker, member] = scene.companions;
    scene.boxes = wall ? [{ left: 770, right: 800, top: 610, bottom: 680 }] : [];
    resetMovement(attacker, { x: 520, y: 650 });
    resetMovement(member, { x: 585, y: 735 });
    scene.handTrain.join(member, 5);
    assert.ok(startLightChatShow(scene, attacker, 'bull_charge', { retaliation: true }));
    const show = scene.lightChatShow;
    while (show.phase === 'windup') stepLightChatShow(scene, dt);
    resetMovement(player, { x: 585, y: 735 });
    const phases = new Set();
    for (let i = 0; i < 350 && scene.lightChatShow; i++) {
      phases.add(show.phase);
      stepLightChatShow(scene, dt);
    }
    assert.ok(phases.has(wall ? 'dizzy' : 'stare'));
    assert.equal(scene.lightChatShow, null);
    assert.ok(!show.trainHit);
    assert.deepEqual(scene.handTrain.members, [member]);
    assert.equal(scene.handTrain.rally, null);
  });
}

test('a member with a blocked seat exit cannot be rallied', () => {
  const { scene, team } = finishPile({ positions: [[530, -43]] });
  team[0].seat = { slot: { exit: { x: 520, y: 650 } } };
  scene.seatTransitionPathClear = () => false;
  assert.equal(scene.rallyCandidates(), null);
  assert.deepEqual(scene.handTrain.members, []);
});

test('a completed fall with no available former members never opens a rally', () => {
  const { scene, show, team, checkedFrame } = startPile({ positions: [[530, -43]] });
  while (show.phase === 'charge') checkedFrame();
  team[0].status = { status: 'awaiting-approval' };
  while (scene.lightChatShow) checkedFrame();
  assert.equal(scene.handTrain.rally, null);
});

test('rally copy and its scene modules are valid UTF-8', () => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const file of ['engine/hand-train.js', 'engine/light-chat-show.js', 'scenes/living-room.js']) {
    const source = decoder.decode(readFileSync(new URL('../public/world/' + file, import.meta.url)));
    assert.ok(!source.includes('\uFFFD'));
    if (file.endsWith('living-room.js')) assert.ok(source.includes('\u91cd\u65b0\u96c6\u7ed3'));
  }
});

function planted(count=3) {
  const r=room(count),s=r.scene,train=s.handTrain;
  s.boxes=[];s.context.autonomousRandom=()=>.6;
  s.companions.forEach((a,i)=>{
    resetMovement(a,{x:s.player.x+(i+1)*40,y:s.player.y});
    train.join(a,0);
  });
  return {...r,train};
}
test('planted hands fade in symmetrically and music yields to movement, D and reduced motion',()=>{
  const {scene:s,frames,train}=planted();
  const feet=s.actors.map(({x,y})=>[x,y]),a=train.members[0];
  s.context.musicPlaying=()=>true;
  frames(24);assert.equal(train.pose(a,1).joints.head,undefined);frames(43);
  assert.ok(train.pose(a,1).joints.head.angle);assert.equal(train.musicWeight,0);
  frames(60);assert.equal(train.musicWeight,1);
  for(const actor of s.actors)assert.ok(train.pose(actor,1).joints.head.angle);
  assert.equal(train.pose(a,-1).joints.arm_l.angle,-train.pose(a,1).joints.arm_r.angle);
  s.context.musicPlaying=()=>false;frames(12);assert.equal(train.musicWeight,0);
  assert.deepEqual(s.actors.map(({x,y})=>[x,y]),feet);
  assert.ok(s.actors.every(a=>a.state==='idle' && a.moveBlend===0));
  s.handleKeyDown({code:'KeyD'});assert.equal(train.pose(a,1).joints.head,undefined);
  s.handleKeyUp({code:'KeyD'});frames(150);s.player.x+=2;frames(1);
  assert.equal(train.standTime,0);s.context.motion=false;frames(240);
  assert.equal(train.standTime,0);assert.equal(train.reaction,null);
});
test('one timed reaction per queue, six personality poses and a staggered adjacent glance',()=>{
  const {scene:s,frames,train}=planted(), channels=[];
  s.context.autonomousRandom=channel=>{channels.push(channel);return .6;};
  const seen=[];
  for(let i=0;i<790;i++){
    frames(1);
    if(train.reaction && seen.at(-1)!==train.reaction)seen.push(train.reaction);
  }
  assert.ok(channels.includes('handTrainIdle'));assert.ok(seen.length>=3);
  for(let i=1;i<seen.length;i++){
    assert.ok(seen[i-1].duration>=1.3 && seen[i-1].duration<=1.9);
    assert.ok(seen[i].start-seen[i-1].start>=2.5 && seen[i].start-seen[i-1].start<4.02);
    assert.notEqual(seen[i].actors[0],seen[i-1].actors[0]);
  }
  const a=train.members[0],poses=[];
  for(const personality of ['clingy','energetic','gentle','cool','tsundere','chill']){
    a.debugPersonality=personality;
    s.context.autonomousRandom=()=>.6;
    const rest=train.members.slice(1);
    train.reaction=null;train.nextIdleAt=0;train.lastIdleActor=null;
    train.stepIdle(dt,0,new Set(rest));assert.equal(train.reaction.kind,personality);
    const e=train.reaction;s.time=e.start+e.duration*.62;
    const p=train.pose(a,-1);poses.push([p.z,p.joints.tail.angle,p.joints.head.angle]);
    assert.ok(p.happy && p.rigHappy);
    if(['clingy','energetic','tsundere','chill'].includes(personality))assert.ok(Math.abs(p.joints.tail.angle)>.01);
  }
  assert.equal(new Set(poses.map(JSON.stringify)).size,6);
  train.nextIdleAt=0;train.reaction=null;s.context.autonomousRandom=()=>0;
  train.stepIdle(dt,0,new Set());const pair=train.reaction;
  assert.deepEqual(pair.actors,train.members.slice(0,2));assert.equal(pair.kind,'pair');
  s.time+=.33;assert.equal(train.pose(pair.actors[0],1).happy,true);
  assert.equal(train.pose(pair.actors[1],1).happy,false);
  train.remove(pair.actors[1]);assert.equal(train.reaction,null);
});

test('adjacent partners turn in sequence, interpolate and return to their own facings',()=>{
  const {scene:s,train,frames}=planted(2),[front,rear]=train.members;
  front.facing=front.visualFacing=-1;rear.facing=rear.visualFacing=1;
  train.standTime=5;train.nextIdleAt=0;s.context.autonomousRandom=()=>0;
  frames(1);
  assert.equal(train.reaction.kind,'pair');
  assert.deepEqual([front.facing,rear.facing],[1,1]);
  assert.ok(front.visualFacing<0 && front.visualFacing>-1);
  frames(6);assert.equal(rear.facing,1);frames(2);
  assert.deepEqual([front.facing,rear.facing],[1,-1]);
  frames(33);assert.ok(train.members.every(a=>train.pose(a,1).happy));
  frames(40);
  assert.equal(train.reaction,null);assert.deepEqual([front.facing,rear.facing],[-1,1]);
});
test('distance and furniture both prevent the pair glance',()=>{
  for(const cause of ['distance','furniture']){
    const {scene:s,train}=planted(2),[a,b]=train.members;
    if(cause==='distance')b.x=a.x+105;
    else s.boxes=[{left:a.x+17,right:a.x+22,top:a.y-8,bottom:a.y+8}];
    train.standTime=5;train.nextIdleAt=0;s.context.autonomousRandom=()=>0;
    train.stepIdle(dt,0,new Set());
    assert.equal(train.reaction.actors.length,1);
  }
});
test('a tsundere looks away then back, and blocked walk or push takes over the facing',()=>{
  for(const intent of ['natural','manualWalking','pushIntent']){
    const {scene:s,train}=planted(1),[a]=train.members;
    const initial=intent==='natural'?-1:1;
    a.facing=a.visualFacing=initial;a.debugPersonality='tsundere';
    train.nextIdleAt=0;train.stepIdle(dt,0,new Set());
    const event=train.reaction;
    assert.equal(event.kind,'tsundere');assert.equal(a.facing,1);
    s.time=event.start+event.duration*.47;train.stepIdle(dt,0,new Set());assert.equal(a.facing,1);
    s.time=event.start+event.duration*.49;train.stepIdle(dt,0,new Set());assert.equal(a.facing,-1);
    if(intent==='natural')s.time=event.start+event.duration;
    else s.player[intent]=true;
    train.stepIdle(dt,0,new Set());
    assert.equal(train.reaction,null);assert.equal(a.facing,intent==='natural'?initial:-1);
    if(intent!=='natural')assert.equal(train.standTime,0);
  }
});
test('peek turns and D hands the direction over to the queued mimic',()=>{
  const {scene:s,train}=planted(1),[a]=train.members;
  a.facing=a.visualFacing=1;train.nextIdleAt=0;s.context.autonomousRandom=()=>0;
  train.stepIdle(dt,0,new Set());assert.equal(train.reaction.kind,'peek');assert.equal(a.facing,-1);
  train.mimic({name:'poke',stage:1});
  assert.equal(train.reaction,null);assert.equal(a.facing,-1);
  train.step(dt,new Set());assert.equal(a.facing,s.player.facing);
});

test('standing sway and music accents give the hands and head distinct readable ranges',()=>{
  const {train}=planted(1),[a]=train.members;
  const peak={arm:0,lean:0,head:0,musicArm:0,musicLean:0,musicHead:0,musicSquash:0};
  for(let frame=0;frame<180;frame++){
    train.standTime=2+frame/60;train.musicWeight=0;
    const base=train.pose(a,1);train.musicWeight=1;const music=train.pose(a,1);
    const arm=p=>p.joints.arm_r.angle,head=p=>p.joints.head.angle;
    for(const [key,value] of Object.entries({arm:arm(base)+.3,lean:base.lean,head:head(base),
      musicArm:arm(music)-arm(base),musicLean:music.lean-base.lean,
      musicHead:head(music)-head(base),musicSquash:music.squash-base.squash})){
      peak[key]=Math.max(peak[key],Math.abs(value));
    }
  }
  for(const [key,min,max] of [['arm',.085,.10],['lean',.016,.020],['head',.025,.030],
    ['musicArm',.05,.06],['musicLean',.032,.036],['musicHead',.085,.095],['musicSquash',.015,.017]])
    assert.ok(peak[key]>=min && peak[key]<=max,key+' peak '+peak[key]);
});
