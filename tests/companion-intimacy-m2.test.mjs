import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { Script } from 'node:vm';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { Intimacy, localDay, withTx } from '../src/intimacy.mjs';
import { validateBondAsset, readBondAsset, writeBondAsset } from '../src/bond-assets.mjs';
import { BOND_PERSONALITIES, companionKeepsakes, mergeKeepsakeCatalog, resolveBondBubble, sanitizeBondPack } from '../public/world/engine/bond-pack.js';
import { DEFAULT_KEYBINDS } from '../public/world/catalog.js';
import { Camera } from '../public/world/engine/camera.js';
import { isWalkable } from '../public/world/engine/collision.js';
import { spriteBounds, spriteContains, transformedSpriteBounds } from '../public/world/engine/entities.js';
import { FIXED_DT } from '../public/world/engine/loop.js';
import { isBeingPassed, resetMovement, TURN_DURATION } from '../public/world/engine/movement.js';
import { DEFAULT_FURNITURE, FLOOR, FURNITURE_2D, furnitureSlots,
  incrementalRouteIssue, placementIssue } from '../public/world/engine/room-geometry.js';
import { manualEnvironment } from '../public/world/engine/planet-environment.js';
import { memoryInteractionPose } from '../public/world/engine/interaction-pose.js';
import { scheduleCompanionIntimacy } from '../public/world/engine/intimacy-actions.js';
import { LivingRoomScene, ROOM_WIDTH, ROOM_HEIGHT } from '../public/world/scenes/living-room.js';
import { mergeBusySnapshot } from '../public/world/shell/world-activity.js';
import { createAudioLease } from '../public/world/shell/audio-lease.js';

const rigs = new Map(Object.entries(JSON.parse(readFileSync(new URL('../public/world/assets/manifest.json', import.meta.url))).rigs));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WlX8AAAAASUVORK5CYII=', 'base64');
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const pos = (actor, x, y = 625) => resetMovement(actor, { x, y });
const customPack = personality => ({ schemaVersion: 1, personality });
const V2 = items => ({ version: 2, items });
const roomShell = readFileSync(new URL('../public/world/main.js', import.meta.url), 'utf8');
const roomInteraction = new Script(
  roomShell.slice(roomShell.indexOf('function interact(target,'), roomShell.indexOf('\nconst viewport')) + '\ninteract;',
);

function sceneFixture({ level = 4, personality = 'gentle', items = [], motion = true, third = false, companionId = 'custom' } = {}) {
  const camera = new Camera(ROOM_WIDTH, ROOM_HEIGHT);
  const scene = new LivingRoomScene();
  const keys = new Set(), events = [], journal = [], approvals = [];
  let blocked = false, pendingApproval;
  const interact = roomInteraction.runInNewContext({
    scene, renderer: { active: scene }, overlayOpen: () => false, viewport: {},
    bondJournal: { open: (_, { partnerId }) => journal.push(partnerId) },
    app: { roomId: "test" }, worldHooks: { emit() {} }, overlays: {},
    residentAttention: resident => pendingApproval?.companionId === resident.companionId ? pendingApproval : null,
    routeAttention: pending => approvals.push(pending.id),
  });
  scene.enter({ moodRandom: () => .5, autonomousRandom: () => .5, camera, keys, canvas: { dataset: {}, style: {} }, assets: new Map(), rigs, motion, interact,
    musicPlaying: () => false, intimacyBlocked: () => blocked, hooks: { resolve: (_, __, result) => result, emit: (name, detail) => events.push({ name, ...detail }) } });
  const state = { roomId: 'test', mode: 'roam', room2d: V2(items), keybinds: DEFAULT_KEYBINDS, bonds: { [companionId]: { level } },
    residents: [{ id: 'custom', name: '轨道伙伴', companionId, bondPack: customPack(personality) },
      ...(third ? [{ id: 'third', name: '第三人', companionId: 'third' }] : [])], status: () => null };
  scene.syncShellState(state);
  const [actor, other] = scene.companions;
  assert.ok(actor);
  scene.time = .5;
  scene.socialAt = scene.greetAt = Infinity;
  pos(scene.player, 660);
  scene.player.facing = -1;
  pos(actor, 565);
  if (other) pos(other, 810);
  for (const row of scene.companions) {
    row.route = [];
    row.nextAction = Infinity;
  }
  const advance = n => { for (let i = 0; i < n; i++) scene.fixedUpdate(FIXED_DT); };
  const until = (predicate, frames = 600) => {
    for (let i = 0; i < frames && !predicate(); i++) advance(1);
    assert.ok(predicate(), actor.intimacy?.name || 'no intimacy');
  };
  return { scene, actor, other, player: scene.player, events, state, keys, advance, until, journal, approvals,
    block: v => { blocked = v; }, setApproval: pending => { pendingApproval = pending; } };
}
const interactions = (f, action) => f.events.filter(event => event.name === 'companion:' + action);

test('levels gate all four actions, and explicit personalities preserve earned custom lines', () => {
  assert.equal(Object.keys(FURNITURE_2D).length, 14);
  const gentle = resolveBondBubble(null, 2, 'greet');
  assert.equal(gentle, '搭档，你回来啦。');
  for (const level of [1, 2]) {
    const f = sceneFixture({ level });
    for (const action of ['hug', 'snuggle', 'follow']) assert.equal(f.scene.triggerIntimacyAction(f.actor, action), false);
    f.scene.pat(f.actor);
    assert.equal(f.actor.state, 'happy');
    assert.ok(!f.actor.intimacy);
    assert.deepEqual(interactions(f, 'discovery').map(row => row.discovery), ['pat']);
    f.advance(360);
    assert.ok(!f.actor.intimacy);
  }
  for (const personality of BOND_PERSONALITIES) {
    const pack = sanitizeBondPack({ ...customPack(personality), stages: { 3: { bubbles: { greet: ['专属招呼'] } } } });
    assert.equal(resolveBondBubble(pack, 3, 'greet'), '专属招呼');
    assert.notEqual(resolveBondBubble(pack, 2, 'greet'), '专属招呼');
    if (personality !== 'gentle') assert.notEqual(resolveBondBubble(pack, 2, 'greet'), gentle);
  }
});

for (const outcome of ['accept', 'walk', 'timeout', 'dash']) {
  test('partner offers four seconds to nuzzle: ' + outcome, () => {
    const f = sceneFixture();
    assert.ok(f.scene.triggerIntimacyAction(f.actor, 'tietie'));
    f.until(() => f.scene.invitationFor(f.actor) === 'tietie');
    assert.equal(f.actor.intimacy.until - f.actor.intimacy.since, 4);
    assert.ok(!f.actor.reaction);
    if (outcome === 'accept') {
      f.scene.handleKeyDown({ code: 'KeyF' });
      f.until(() => f.actor.intimacy?.name === 'tietie');
      assert.equal(interactions(f, 'tietie').length, 1);
    } else {
      if (outcome === 'walk') pos(f.player, f.player.x + 30);
      if (outcome === 'dash') f.scene.triggerDash(f.player, { x: 1, y: 0 });
      f.advance(outcome === 'timeout' ? 241 : 2);
      assert.equal(f.actor.intimacy, null);
      assert.equal(interactions(f, 'tietie').length, 0);
      assert.ok(!f.actor.reaction);
    }
  });
}

for (const held of [false, true]) {
  test('immediate pat and 450ms hold: ' + held, () => {
    const f = sceneFixture();
    f.scene.handleKeyDown({ code: 'KeyF' });
    assert.equal(interactions(f, 'pat').length, 1);
    f.advance(26);
    assert.ok(!f.actor.intimacy);
    if (!held) f.scene.handleKeyUp({ code: 'KeyF' });
    f.scene.handleKeyDown({ code: 'KeyF', repeat: true });
    f.advance(3);
    assert.equal(!!f.actor.intimacy, held);
    f.advance(95);
    assert.equal(interactions(f, 'tietie').length, Number(held));
  });
}

test('Lv.5 invites safely approach, record at arrival and respect interruption', () => {
  for (const name of ['inviteMusic', 'inviteGames']) {
    const locked = sceneFixture({ level: 4 });
    assert.equal(locked.scene.triggerIntimacyAction(locked.actor, name), false);
    const { scene, actor, block, advance, until, events } = sceneFixture({ level: 5 });
    scene.intimacyAt = Infinity;
    assert.equal(scene.triggerIntimacyAction(actor, name), true);
    assert.equal(interactions({ events }, 'discovery').length, 0);
    block(true);
    advance(2);
    assert.equal(actor.intimacy, null);
    assert.equal(interactions({ events }, 'discovery').length, 0);
    block(false);
    assert.equal(scene.triggerIntimacyAction(actor, name), true);
    until(() => actor.intimacy?.name === 'invite_offer');
    assert.deepEqual(interactions({ events }, 'discovery').map(event => event.discovery), [name]);
    assert.match(actor.reaction.text, name === 'inviteGames' ? /小游戏|开一局/ : /歌/);
    assert.ok(gap(scene.player, actor) >= actor.radius + scene.player.radius);
  }
});

test('an idle Lv.5 companion naturally offers a game or music and a busy partner never does', () => {
  const f = sceneFixture({ level: 5 });
  f.scene.time = 22;
  f.actor.bondInviteAt = 22;
  f.scene.playerIdleTime = 5;
  f.actor.intimacyAt = 0;
  f.advance(1);
  assert.equal(f.actor.intimacy?.name, 'invite_approach');
  f.until(() => f.actor.intimacy?.name === 'invite_offer');
  assert.ok(['inviteMusic', 'inviteGames'].includes(interactions(f, 'discovery')[0].discovery));
  f.scene.syncShellState({ ...f.state, busyCompanionIds: new Set(['custom']) });
  assert.equal(f.actor.intimacy, null);
  for (const action of ['inviteMusic', 'inviteGames', 'hug', 'follow', 'snuggle']) {
    assert.equal(f.scene.triggerIntimacyAction(f.actor, action), false);
  }
});

test('Lv.5 pat renders two bursts and its own line', () => {
  for (const [level, bursts] of [[4, 1], [5, 2]]) {
    const pat = sceneFixture({ level, motion: true });
    let emitted = 0;
    pat.scene.effects.spawnBurst = () => { emitted++; };
    pat.scene.pat(pat.actor);
    assert.equal(emitted, bursts);
    assert.equal(interactions(pat, 'discovery').some(row => row.discovery === 'maxPat'), false);
  }
});

test('embrace exits on player motion, and interruption before contact prevents settlement', () => {
  for (const interrupt of [f => pos(f.player, f.actor.x + 85), f => { f.player.z = 10; },
    f => f.scene.triggerDash(f.player, { x: 1, y: 0 })]) {
    const f = sceneFixture();
    f.scene.pat(f.actor); f.scene.pat(f.actor);
    f.until(() => f.actor.intimacy?.name === 'tietie');
    interrupt(f);
    f.advance(1);
    assert.equal(f.actor.intimacy, null);
  }
  const f = sceneFixture();
  f.scene.triggerIntimacyAction(f.actor, 'tietie');
  f.until(() => f.actor.intimacy?.name === 'invite_approach');
  pos(f.player, f.actor.x + 50);
  f.block(true);
  f.advance(1);
  assert.equal(f.actor.intimacy, null);
  assert.equal(interactions(f, 'hug').length, 0);
  assert.equal(f.scene.triggerIntimacyAction(f.actor, 'follow'), false);
  f.block(false);
  f.scene.syncShellState({ ...f.state, busyCompanionIds: new Set(['custom']) });
  assert.equal(f.scene.triggerIntimacyAction(f.actor, 'tietie'), false);
});

test('removed intimacy starts are unavailable for every personality', () => {
  for (const personality of BOND_PERSONALITIES) {
    const f = sceneFixture({ level: 5, personality });
    for (const action of ['nuzzle','hug','dodge','hug_cry','hug_sulk','hug_chase','hug_deadpan',
      'hug_tease','hug_comforted','snuggle','follow','hornTip','claudeTea','companionPoke','windowView','flying_hug']) {
      assert.equal(f.scene.triggerIntimacyAction(f.actor, action), false, action);
    }
  }
});

test('F pats a focused seated companion from both sides and protects both seats and walls', () => {
  for (const kind of ['lounge-sofa', 'desk-scholar']) {
    const f = sceneFixture({ items: [{ id: 'seat', kind, x: 735, y: 510, flipX: false }] });
    const item = f.scene.furniture.find(row => row.id === 'seat');
    assert.equal(f.scene.targetValid(item), kind === 'lounge-sofa');
    const slots = furnitureSlots(item), slot = slots[0];
    pos(f.actor, slot.seat.x, slot.seat.y);
    f.actor.seat = { item, slot };
    const placements = [{ x: slot.seat.x, y: item.y + 44 }, { x: slot.seat.x, y: item.y - 76 }];
    if (slots[1]) placements.push(slots[1].seat);
    for (const [index, placement] of placements.entries()) {
      pos(f.player, placement.x, placement.y);
      f.player.seat = index === 2 ? { item, slot: slots[1] } : null;
      const playerSeat = f.player.seat;
      const companionSeat = f.actor.seat;
      f.scene.resetInteraction();
      f.scene.interactionHeading = { x: 0, y: Math.sign(f.actor.y - f.player.y) };
      assert.equal(f.scene.getActionTarget('interact'), f.actor);
      assert.ok(f.scene.handleKeyDown({ code: 'KeyF' }));
      assert.equal(f.actor.state, 'happy');
      assert.equal(interactions(f, 'pat').length, index + 1);
      assert.equal(f.actor.seat, companionSeat);
      assert.equal(f.player.seat, playerSeat);
      assert.equal(f.player.transition, null);
    }
    pos(f.player, slot.seat.x, item.y - 105);
    f.player.seat = null;
    f.scene.boxes.push({ left: slot.seat.x - 30, right: slot.seat.x + 30, top: item.y - 92, bottom: item.y - 80 });
    assert.equal(f.scene.canUserPat(f.actor), false);
    assert.ok(f.scene.handleKeyDown({ code: 'KeyF' }));
    f.advance(8);
    assert.equal(interactions(f, 'pat').length, placements.length);
    assert.equal(f.actor.seat?.item, item);
    assert.notEqual(f.actor.intimacy?.name, 'tietie_walk');
    assert.ok(f.scene.handleKeyDown({ code: 'KeyG' }));
    assert.deepEqual(f.journal, [undefined]);
    assert.equal(interactions(f, 'pat').length, placements.length);
  }
});

test('F preserves working reservations and routes a pending request before petting', () => {
  for (const type of ['running', 'running-status', 'queued', 'awaiting-approval']) {
    const f = sceneFixture({ motion: true, items: [{ id: 'desk', kind: 'desk-scholar', x: 735, y: 510, flipX: false }] });
    const item = f.scene.furniture.find(row => row.id === 'desk'), slot = furnitureSlots(item)[0];
    const reservation = { item, slot };
    const route = [slot.entry];
    const dash = { followingWorkRoute: true };
    if (type === 'queued') {
      Object.assign(f.actor, { pendingSeat: reservation, route, dash });
    } else {
      pos(f.actor, slot.seat.x, slot.seat.y);
      pos(f.player, slot.seat.x, item.y - 76);
      Object.assign(f.actor, { seat: reservation, route });
    }
    if (type === 'awaiting-approval') {
      f.actor.status = { status: type };
      f.setApproval({ id: 'request-in-desk', companionId: f.actor.resident.companionId });
    } else if (type === 'running-status') f.actor.status = { status: 'running' };
    else f.actor.activity = { type };
    const fields = ['seat', 'pendingSeat', 'route', 'dash', 'planAt', 'nextAction', 'state', 'actionTimer'];
    const before = structuredClone(fields.map(key => f.actor[key]));
    const audio = [];
    f.scene.context.effectSound = (...args) => audio.push(args[0]);
    f.scene.context.voice = (_, trigger) => audio.push(trigger);
    assert.equal(f.scene.triggerIntimacyAction(f.actor, 'tietie'), false);
    f.scene.interactionHeading = { x: 0, y: 1 };
    assert.ok(f.scene.handleKeyDown({ code: 'KeyD' }));
    assert.ok(f.scene.handleKeyDown({ code: 'KeyF' }));
    assert.deepEqual(fields.map(key => f.actor[key]), before);
    assert.ok(!f.actor.intimacy);
    if (type === 'awaiting-approval') {
      assert.deepEqual(f.approvals, ['request-in-desk']);
      assert.equal(interactions(f, 'pat').length, 0);
      assert.deepEqual(audio, []);
      assert.ok(!f.scene.effects.effects.some(effect => effect.text === '♥'));
    } else {
      assert.deepEqual(f.approvals, []);
      assert.equal(interactions(f, 'pat').length, 0);
      if (type !== 'queued') {
        assert.deepEqual(audio, ['tease', 'pat']);
        assert.equal(f.actor.reaction.text, '我在忙，不能陪你喔。');
      }
      assert.ok(!f.scene.effects.effects.some(effect => effect.text === '♥'));
    }
  }
});

test('remote queue, host typing and background approvals block autonomous actions and a remote queue also suppresses manual pats', () => {
  for (const block of [
    f => { f.state.busyCompanionIds = new Set(['custom']); },
    f => f.block(true),
    f => { f.scene.context.greetingBlocked = () => true; },
  ]) {
    const f = sceneFixture();
    assert.ok(f.scene.triggerIntimacyAction(f.actor, 'tietie'));
    block(f);
    f.scene.syncShellState({ ...f.state });
    f.advance(1);
    assert.equal(f.actor.intimacy, null);
    assert.equal(f.scene.triggerIntimacyAction(f.actor, 'tietie'), false);
    assert.equal(f.scene.getBondTarget(), f.actor);
    assert.ok(f.scene.handleKeyDown({ code: 'KeyF' }));
    f.scene.syncShellState({ ...f.state });
    f.advance(3);
    const patAllowed = !f.state.busyCompanionIds;
    assert.equal(f.actor.state === 'happy', patAllowed);
    assert.equal(interactions(f, 'pat').length, Number(patAllowed));
    f.scene.context.manualIntimacyBlocked = () => true;
    assert.ok(f.scene.handleKeyDown({ code: 'KeyF' }));
    assert.ok(!f.scene.approach);
    assert.equal(interactions(f, 'pat').length, Number(patAllowed));
  }
});

test('a manual interaction blocker cancels an approaching F before it can play on unlock', () => {
  const f = sceneFixture();
  pos(f.actor, 850);
  f.scene.activateInteraction('interact', f.actor, { approach: true });
  assert.equal(f.scene.approach?.id, f.scene.interactionId(f.actor));
  f.scene.context.manualIntimacyBlocked = () => true;
  f.advance(1);
  assert.equal(f.scene.approach, null);
  assert.deepEqual(f.player.route, []);
  f.scene.context.manualIntimacyBlocked = () => false;
  f.advance(120);
  assert.equal(interactions(f, 'pat').length, 0);
});

test('dash passage pauses the partner even during the decision window and preserves the 116px dash', () => {
  const f = sceneFixture({ personality: 'clingy' });
  pos(f.player, 550); pos(f.actor, 602);
  assert.ok(f.scene.triggerIntimacyAction(f.actor, 'tietie'));
  assert.ok(f.scene.triggerDash(f.player, { x: 1, y: 0 }));
  const x = f.actor.x;
  let sawPassage = false;
  while (f.player.dash) {
    const passing = isBeingPassed(f.actor, f.scene.actors);
    sawPassage ||= passing;
    f.advance(1);
    if (passing || isBeingPassed(f.actor, f.scene.actors)) assert.equal(f.actor.x, x);
    assert.equal(interactions(f, 'hug').length, 0);
  }
  assert.ok(sawPassage);
  assert.ok(Math.abs(f.player.x - 666) < 1e-6);
  assert.ok(gap(f.player, f.actor) >= 35);
  assert.equal(f.actor.intimacy, null);
});

test('a 42.2px passage gives priority to the person already inside', () => {
  for (const initial of ['inside', 'opposite', 'third at exit']) {
    const f = sceneFixture({ third: initial === 'third at exit' });
    f.scene.boxes = [
      { left: 620, right: 740, top: 490, bottom: 603.9 },
      { left: 620, right: 740, top: 646.1, bottom: 748 },
    ];
    pos(f.actor, 568);
    pos(f.player, initial === 'opposite' ? 719 : 685);
    if (f.other) { pos(f.other, 750); pos(f.player, 780); }
    if (f.other) assert.equal(f.scene.triggerIntimacyAction(f.actor, 'tietie'), false);
    else f.scene.triggerIntimacyAction(f.actor, 'tietie'); // No safe adjacent spot is a valid outcome.
    if (initial === 'opposite') f.keys.add('ArrowLeft');
    for (let i = 0; i < 143; i++) {
      if (i === 35) f.keys.clear();
      f.advance(1);
      assert.ok(isWalkable(f.actor, f.actor.radius, FLOOR, f.scene.boxes));
      assert.ok(gap(f.actor, f.player) >= 35 - 1e-6);
    }
    assert.ok(f.actor.x <= 620 || initial === 'opposite', JSON.stringify({ initial, x: f.actor.x,
      player: f.player.x, third: f.other?.x }));
    if (initial !== 'opposite') assert.equal(interactions(f, 'hug').length, 0);
  }
});

test('4 expression slots override the base sprite and share the mask and render transform', () => {
  const f = sceneFixture({ motion: false });
  const { actor, scene } = f;
  const paths = Object.fromEntries(['happy','shy','cry','pout'].map(slot => [slot, 'assets/' + slot + '.png']));
  actor.resident.bondPack.expressions = paths;
  for (const slot of Object.keys(paths)) {
    const asset = { image: {}, width: 2, height: 2, anchorX: .5, anchorY: 1,
      recommendedHeightPx: 96, mask: new Uint8Array([255,0,0,0]), maskWidth: 2, maskHeight: 2 };
    scene.bondSprites.set('/api/intimacy/asset?file=' + slot + '.png', asset);
    actor.intimacy = { slot, name: 'hug_cry' };
    const row = scene.spriteRows(1).rows.find(row => row.entity.original === actor);
    assert.equal(row.asset, asset);
    assert.ok(!row.transform.layers);
    const { x, y, scaleX, box } = row.transform;
    assert.ok(spriteContains(row.asset, row.transform, { x: x + (box.x + 24) * scaleX, y: y - 72 }));
    assert.equal(spriteContains(row.asset, row.transform, { x: x + (box.x + 72) * scaleX, y: y - 72 }), false);
  }
  scene.bondSprites.set('/api/intimacy/asset?file=pout.png', null);
  assert.equal(scene.expressionFor(actor), null);
});

const registry = { list: async () => [], resolve: () => null, record() {}, probe: async () => ({}) };
async function serverFixture(t) {
  let now = +new Date(2026, 10, 2, 12);
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-m2-'));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, registry, intimacyClock: { now: () => now } });
  t.after(async () => {
    const ports = [hub.server.address()?.port, hub.mobileServer.address()?.port].filter(Boolean);
    await hub.close();
    for (const port of ports) {
      const result = await new Promise((resolve, reject) => {
        const socket = createConnection({ port, host: '127.0.0.1' });
        socket.once('error', error => resolve(error.code));
        socket.once('connect', () => { socket.destroy(); resolve('CONNECTED'); });
        socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('Port recheck timed out')); });
      });
      assert.equal(result, 'ECONNREFUSED');
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const base = 'http://127.0.0.1:' + port;
  const request = (path, method = 'GET', data) => fetch(base + '/api' + path, { method,
    headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json', Origin: base },
    body: data === undefined ? undefined : JSON.stringify(data) });
  const api = async (...args) => {
    const response = await request(...args), result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status, data: result });
    return result;
  };
  const room = hub.store.group('甲'), second = hub.store.group('乙');
  const companion = hub.workflows.createCompanion({ name: '轨道伙伴', provider: 'codex', model: 'fixture', bondPack: customPack('gentle') });
  hub.workflows.addMember(room.id, companion.id); hub.workflows.addMember(second.id, companion.id);
  const id = companion.id, { intimacy, store } = hub;
  await api('/world/default-roster', 'POST', { companionId: id });
  const points = (points, level) => withTx(store.db, () => {
    intimacy.ensureTx(id, new Date(now).toISOString());
    store.db.prepare('UPDATE companion_bonds SET points=?,level=? WHERE companion_id=?').run(points, level, id);
  });
  const interact = (action, clientEventId, episodeId) => api('/intimacy/interact', 'POST',
    { roomId: room.id, companionId: id, action, clientEventId, episodeId });
  return { hub, dataDir, request, api, room, second, id, points, interact, advance: ms => now += ms };
}

test('retired performance memories are hidden while earlier bond points and other memories survive', async t => {
  const f = await serverFixture(t);
  f.points(380, 3);
  const insert = f.hub.store.db.prepare(
    'INSERT INTO companion_bond_discoveries(companion_id,discovery_key,discovered_at) VALUES(?,?,?)'
  );
  for (const key of ['groupPhoto', 'stackCannon', 'shareOnigiri']) {
    insert.run(f.id, key, '2026-11-01T09:00:00Z');
  }
  const summary = f.hub.intimacy.summary(f.id);
  assert.equal(summary.points, 380);
  assert.equal(summary.level, 3);
  assert.deepEqual(summary.discoveries, ['shareOnigiri']);
  assert.deepEqual(Object.keys(summary.discoveryDetails), ['shareOnigiri']);
});

test('F still plays pats, nuzzles and comfort during cooldown and at the shared daily cap', async t => {
  for (const mixedSources of [false, true]) {
    const f = await serverFixture(t);
    // Leave room for eleven more points under the total cap.
    f.points(1000, 4);
    const date = new Date(2026, 10, 2, 12);
    const sources = mixedSources ? [35, 15, 0, 9] : [0, 0, 59, 0];
    f.hub.store.db.prepare('INSERT INTO companion_bond_daily VALUES(?,?,?,?,?,?,?,?)')
      .run(f.id, localDay(date), 59, ...sources, date.toISOString());
    for (let i = 0; i < 3; i++) {
      assert.equal((await f.interact('pat', f.id + '-seed-' + i)).appliedDelta, i === 2 ? 1 : 5);
      if (i < 2) f.advance(61_000);
    }
    const summary = () => f.hub.intimacy.summary(f.id);
    const points = summary().points;
    assert.equal(summary().todayPoints, 70);
    assert.equal(summary().todayBuckets.interaction, mixedSources ? 11 : 70);
    for (const [i, [phase, level, action]] of [
      ['cooldown', 1, 'pat'], ['expired', 4, 'pat'], ['expired', 4, 'tietie'],
    ].entries()) {
      if (phase === 'expired') f.advance(61_000);
      const lit = sceneFixture({ level, motion: true, personality: 'clingy' });
      if (action === 'tietie') lit.scene.pat(lit.actor);
      assert.ok(lit.scene.handleKeyDown({ code: 'KeyF' }));
      assert.ok(lit.scene.handleKeyDown({ code: 'KeyF', repeat: true }));
      if (action === 'tietie') lit.until(() => lit.actor.intimacy?.name === 'tietie');
      assert.equal(interactions(lit, action).length, 1);
      const [event] = interactions(lit, action);
      assert.ok(event);
      if (action === 'pat') assert.equal(lit.actor.state, 'happy');
      const receipt = await f.interact(action, f.id + '-key-' + i, event.episodeId);
      assert.equal(receipt.ok, true);
      assert.equal(receipt.appliedDelta, 0);
      assert.equal(receipt.reason, phase === 'cooldown' ? 'cooldown' : undefined);
      assert.equal(summary().points, points);
    }
  }
});

test('media integrity is shared by download, upload, template export and template import', async t => {
  const f = await serverFixture(t);
  assert.equal(validateBondAsset(png, 'good.png'), 'image/png');
  const giant = Buffer.from(png); giant.writeUInt32BE(4097, 16);
  const gifHeader = Buffer.from('47494638396101000100000000', 'hex');
  const gifFrame = Buffer.from('2c00000000010001000002014c00','hex');
  const tooMany = Buffer.concat([gifHeader, ...Array(61).fill(gifFrame), Buffer.from([0x3b])]);
  for (const [filename, bytes] of [['../good.png', png], ['bad.png', png.subarray(0, 8)],
    ['giant.png', giant], ['many.gif', tooMany], ...['svg', 'html', 'js'].map(ext => ['fake.' + ext, png])]) {
    const response = await f.request('/intimacy/assets', 'POST', { filename, dataBase64: bytes.toString('base64') });
    assert.equal(response.status, 400, filename);
  }
  const { path } = await f.api('/intimacy/assets', 'POST', { filename: 'good.png', dataBase64: png.toString('base64') });
  const name = path.slice(7);
  const response = await f.request('/intimacy/asset?file=' + name);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cache-control'), 'private, no-cache');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.equal((await f.request('/intimacy/asset?file=..%2Fgood.png')).status, 400);
  f.hub.workflows.updateCompanion(f.id, { bondPack: { ...customPack('clingy'), expressions: { happy: path, shy: 'assets/local.png' } } });
  const pack = { ...customPack('clingy'), expressions: { happy: path, shy: 'assets/local.png' },
    stages: { 2: { bubbles: { greet: ['早呀，搭档。'] } } } };
  await f.api('/companions/' + f.id, 'PATCH', { bondPack: { ...pack, personality: 'cool' } });
  const updated = await f.api('/companions/' + f.id, 'PATCH', { bondPack: { ...pack, personality: 'gentle' } });
  assert.deepEqual(updated.bondPack.stages, pack.stages);
  assert.deepEqual(updated.bondPack.expressions, pack.expressions);
  const portable = await f.api('/templates/companions/' + f.id + '/export');
  assert.equal(portable.template.bondPack.personality, 'gentle');
  assert.equal(portable.assets.bond[path].dataBase64, png.toString('base64'));
  assert.deepEqual(portable.template.bondPack.stages, pack.stages);
  for (const [filename, bytes] of [['giant.png', giant], ['many.gif', tooMany], ['bad.png', png.subarray(0, 8)]]) {
    const path = 'assets/' + filename;
    const invalid = { ...portable, template: { ...portable.template, bondPack: {
      ...pack, expressions: { happy: path }
    } }, assets: { bond: { [path]: { dataBase64: bytes.toString('base64') } } } };
    await assert.rejects(f.api('/templates/companions/import', 'POST', invalid), { status: 400 });
  }
  writeBondAsset(f.dataDir, 'local.png', png);
  const imported = await f.api('/templates/companions/import', 'POST', portable);
  assert.equal(imported.imported[0].bondPack.expressions.happy, path);
  assert.ok(!('shy' in imported.imported[0].bondPack.expressions));
  const folder = join(f.dataDir, 'world', 'bond-assets');
  const outside = join(f.dataDir, 'outside');
  mkdirSync(outside); writeFileSync(join(outside, 'escaped.png'), png);
  symlinkSync(outside, join(folder, 'escape'), 'junction');
  assert.throws(() => readBondAsset(f.dataDir, 'escape/escaped.png'));
  const second = mkdtempSync(join(tmpdir(), 'starport-m2-junction-'));
  mkdirSync(join(second, 'world')); symlinkSync(outside, join(second, 'world', 'bond-assets'), 'junction');
  assert.throws(() => readBondAsset(second, 'escaped.png'));
  assert.throws(() => writeBondAsset(second, 'escaped.png', png));
});

test('receipts retain rejects and successful payloads across time, with one winner per episode', async t => {
  const f = await serverFixture(t);
  const locked = await f.interact('tietie', 'locked', 'before-level');
  assert.equal(locked.reason, 'level_locked');
  f.points(1000, 4);
  f.advance(61_000);
  assert.deepEqual(await f.interact('tietie', 'locked', 'before-level'), locked);
  const accepted = await f.interact('tietie', 'accepted', 'episode-1');
  assert.equal(accepted.appliedDelta, 5);
  assert.deepEqual(await f.interact('tietie', 'accepted', 'episode-1'), accepted);
  await assert.rejects(f.interact('greet', 'accepted', 'episode-1'), { status: 409 });
  assert.equal((await f.interact('tietie', 'second-action', 'episode-1')).reason, 'episode_settled');
  assert.equal((await f.interact('tietie', 'another-action', 'episode-2')).reason, 'cooldown');
  const cooldown = await f.interact('tietie', 'during-cooldown', 'episode-3');
  assert.equal(cooldown.reason, 'cooldown');
  f.advance(121_000);
  assert.deepEqual(await f.interact('tietie', 'during-cooldown', 'episode-3'), cooldown);
  await assert.rejects(f.interact('tietie'), { status: 400 });
});

test('unlock and layout transactions preserve snapshots, archive rights and a shared layout revision', async t => {
  const f = await serverFixture(t);
  const { store, workflows, intimacy } = f.hub;
  const custom = { id: 'gift', name: '纪念品', image: null, unlockLevel: 4, footprint: [.4, .4] };
  workflows.updateCompanion(f.id, { bondPack: { ...customPack('gentle'), keepsakes: [custom] } });
  f.points(395, 2);
  await f.interact('pat', 'upgrade');
  const first = intimacy.keepsakeCatalog();
  assert.equal(first.keepsakes[0].id, 'starport_emblem');
  assert.equal(first.keepsakes.length, 1);
  assert.ok(first.keepsakeCatalogVersion > 0);
  f.points(1000, 4);
  workflows.updateCompanion(f.id, { bondPack: { ...customPack('gentle'), keepsakes: [{ ...custom, name: '改名纪念' }] } });
  const { keepsakes, keepsakeCatalogVersion } = await f.api('/workflows/state');
  const gift = keepsakes.find(row => row.id === 'gift');
  assert.ok(keepsakeCatalogVersion > first.keepsakeCatalogVersion);
  const item = { id: 'gift-local', kind: gift.kind, x: 530, y: 590, flipX: false, footprint: [1.5,1.5] };
  const save = (id, items, expectedRev) => f.api('/world/layout', 'PUT', { roomId: id, room2d: V2(items), expectedRev });
  const initial = await save('default', [...DEFAULT_FURNITURE, item], 0);
  assert.deepEqual(initial.room2d.items.at(-1).footprint, [.4,.4]);
  await assert.rejects(save(f.room.id, [...DEFAULT_FURNITURE, item], 0), { status: 409 });
  assert.deepEqual((await f.api('/world/state?roomId=' + f.second.id)).room2d, initial.room2d);
  const legacy = await f.api('/world/layout', 'PUT', { roomId: f.room.id, room2d: { version: 1, positions: {} }, expectedRev: 1 });
  assert.deepEqual(legacy.room2d.items.at(-1).footprint, [.4,.4]);
  const reopened = new DatabaseSync(join(f.dataDir, 'hub.sqlite'));
  t.after(() => reopened.close());
  assert.equal(JSON.parse(reopened.prepare("SELECT value FROM settings WHERE key='intimacy.keepsakeCatalogVersion'").get().value), keepsakeCatalogVersion);
  workflows.deleteCompanion(f.id, { clearBond: true });
  assert.ok(intimacy.keepsakeCatalog().keepsakeCatalogVersion > keepsakeCatalogVersion);
  assert.deepEqual(intimacy.keepsakeCatalog().keepsakes, []);
  const saved = await save(f.room.id, [...DEFAULT_FURNITURE, { ...item, x: 531 }], 2);
  assert.deepEqual(saved.room2d.items.at(-1).footprint, [.4,.4]);
  await assert.rejects(save(f.room.id, [...DEFAULT_FURNITURE, { ...item, id: 'copy' }], 3), { status: 403 });
  await assert.rejects(save(f.room.id, DEFAULT_FURNITURE, 2), { status: 409 });
  await save(f.room.id, DEFAULT_FURNITURE, 3);
  await assert.rejects(save(f.room.id, [...DEFAULT_FURNITURE, item], 4), { status: 403 });
  const room = await f.api('/world/state?roomId=' + f.second.id);
  assert.ok(!room.room2d.items.some(row => row.id === item.id));
  assert.deepEqual((await f.api('/world/state?roomId=default')).room2d, room.room2d);
});

test('legacy keepsakes are normalized deterministically and explicit writes enforce bounds and unique IDs', () => {
  const entry = { id: 'old', name: '旧纪念', image: 'assets/old.png', unlockLevel: 4, footprint: [.1, 5] };
  const pack = { ...customPack('gentle'), keepsakes: [entry, { ...entry, name: '另一个' }] };
  assert.throws(() => sanitizeBondPack(pack), { status: 400 });
  assert.throws(() => sanitizeBondPack({ ...pack, keepsakes: [{ ...entry, footprint: [.7,.7] }, { ...entry, footprint: [.7,.7] }] }), { status: 400 });
  const items = companionKeepsakes({ name: '伙伴', bondPack: pack });
  assert.deepEqual(items[0].footprint, [.4,1.5]);
  assert.equal(items[0].name, '旧纪念');
  assert.equal(items[1].unlockLevel, 3);
});

test('work in another room is included in both busy snapshots', async t => {
  const f = await serverFixture(t);
  const chat = f.hub.store.newChat({ group_id: f.room.id, provider: 'codex', workspace: f.dataDir });
  f.hub.store.message(chat.id, 'assistant', 'codex', '', 'running', { companionId: f.id });
  assert.ok((await f.api('/workflows/state')).busyCompanionIds.includes(f.id));
  assert.ok((await f.api('/world/state?roomId=' + f.second.id)).busyCompanionIds.includes(f.id));
});

test('older room snapshots and equal versions cannot overwrite SSE or restore a cleared catalog', () => {
  const state = { keepsakeCatalogVersion: -1, keepsakes: [] };
  const old = { keepsakeCatalogVersion: 1, keepsakes: [{ kind: 'old' }] };
  assert.equal(mergeKeepsakeCatalog(state, old), true);
  assert.equal(mergeKeepsakeCatalog(state, { keepsakeCatalogVersion: 3, keepsakes: [{ kind: 'new' }] }), true);
  assert.equal(mergeKeepsakeCatalog(state, old), false);
  assert.equal(mergeKeepsakeCatalog(state, { ...old, keepsakeCatalogVersion: 3 }), false);
  assert.deepEqual(state.keepsakes, [{ kind: 'new' }]);
  assert.equal(mergeKeepsakeCatalog(state, { keepsakeCatalogVersion: 4, keepsakes: [] }), true);
  assert.equal(mergeKeepsakeCatalog(state, old), false);
  assert.deepEqual(state.keepsakes, []);
});

test('keepsakes preserve sofa access and can occupy the former portal location in preview and PUT', async t => {
  const f = await serverFixture(t);
  const kind = 'keepsake:' + f.id + ':large';
  f.points(400, 3);
  f.hub.workflows.updateCompanion(f.id, { bondPack: { schemaVersion: 1, keepsakes: [
    { id: 'large', name: '大型纪念', unlockLevel: 3, footprint: [1.5,1.5] },
  ] } });
  const item = { id: 'blocker', kind, x: 688, y: 720, flipX: false, footprint: [1.5,1.5] };
  assert.equal(placementIssue(item, DEFAULT_FURNITURE), null);
  assert.equal(incrementalRouteIssue([...DEFAULT_FURNITURE, item], [...DEFAULT_FURNITURE, { ...item, x: 689 }]), null);
  await f.api('/world/layout', 'PUT', { roomId: f.room.id, room2d: V2([...DEFAULT_FURNITURE, item]) });
  const sofa = { ...DEFAULT_FURNITURE.find(row => row.kind === 'lounge-sofa'), x: 570, y: 460 };
  const seatRoom = [DEFAULT_FURNITURE.find(row => row.kind === 'host-pc'), sofa];
  const exit = furnitureSlots(sofa)[0].exit;
  const blocksSeat = { ...item, x: exit.x - 60, y: exit.y + 42 };
  assert.equal(placementIssue(blocksSeat, seatRoom), 'seat');
  await assert.rejects(f.api('/world/layout', 'PUT', { roomId: f.room.id, room2d: V2([...seatRoom, blocksSeat]) }),
    { status: 400, message: '请留出家具入座通道' });
});

test('host typing is isolated by host and survives a long IME composition with renewal', () => {
  let now = 100;
  const lease = (embedded, hostId) => {
    const win = new EventTarget(), doc = new EventTarget();
    Object.assign(doc, { hasFocus: () => true, hidden: false });
    return createAudioLease({ win, doc, embedded, hostId, now: () => now, id: hostId || 'standalone',
      sound: { dispose() {}, stopAll() {} }, storage: new Map(), locks: null, openChannel: () => null });
  };
  const standalone = lease(false), embedded = lease(true, 'A');
  const type = (hostId, state = 'active', at = now) => {
    for (const view of [standalone, embedded]) view.hostTyping({ hostId, state, at, ttlMs: 4000 });
  };
  try {
    type('B');
    assert.equal(standalone.typing, true);
    assert.equal(standalone.intimacyTyping, false);
    assert.equal(embedded.intimacyTyping, false);
    assert.equal(embedded.typing, false);
    type('A');
    for (let i = 0; i < 5; i++) {
      now += 2000;
      assert.equal(embedded.typing, true);
      assert.equal(embedded.intimacyTyping, true);
      type('A');
    }
    type('B');
    type('A', 'end');
    type('A', 'active', now - 1);
    assert.equal(embedded.typing, false);
    assert.equal(embedded.intimacyTyping, false);
    assert.equal(standalone.typing, true);
    type('B', 'end');
    assert.equal(standalone.typing, false);
  } finally { standalone.dispose(); embedded.dispose(); }
});

test('mobile downloads require a device credential and mobile uploads are forbidden before dispatch', async t => {
  const f = await serverFixture(t);
  const { hub } = f;
  hub.mobileLink.config.enabled = true;
  await new Promise(resolve => hub.mobileServer.listen(0, '127.0.0.1', resolve));
  const port = hub.mobileServer.address().port;
  assert.notEqual(port, 3210);
  const remote = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(remote + '/api/intimacy/asset?file=x.png')).status, 401);
  assert.equal((await fetch(remote + '/api/intimacy/assets', { method: 'POST' })).status, 403);
  assert.equal((await fetch(remote + '/api/templates/companions/import', { method: 'POST' })).status, 403);
});

test('two independent SQLite writers compete for the final daily point with an M2 action', async t => {
  const f = await serverFixture(t);
  f.points(1000, 4);
  const { store, intimacy } = f.hub;
  const now = +new Date(2026, 10, 2, 12);
  withTx(store.db, () => {
    store.db.prepare('INSERT INTO companion_bond_daily VALUES(?,?,?,?,?,?,?,?)')
      .run(f.id, localDay(new Date(now)), 69, 35, 15, 4, 15, new Date(now).toISOString());
  });
  const source = [
    "import { parentPort,workerData } from 'node:worker_threads';",
    "import { Store } from " + JSON.stringify(new URL('../src/storage.mjs', import.meta.url).href) + ';',
    "import { Intimacy } from " + JSON.stringify(new URL('../src/intimacy.mjs', import.meta.url).href) + ';',
    'const store = new Store(workerData.file), bond = new Intimacy({ store, now: () => workerData.now });',
    "parentPort.once('message', () => { const result = bond.interact(workerData.event); parentPort.postMessage(result.appliedDelta); store.close(); });",
    "parentPort.postMessage('ready');",
  ].join('\n');
  const url = new URL('data:text/javascript,' + encodeURIComponent(source));
  const workers = ['tietie', 'greet'].map(action => new Worker(url, { workerData: {
    file: join(f.dataDir, 'hub.sqlite'), now, event: { action, roomId: f.room.id, companionId: f.id, clientEventId: action + '-worker' },
  } }));
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  const message = worker => new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('message', value => { worker.off('error', reject); resolve(value); });
  });
  assert.deepEqual(await Promise.all(workers.map(message)), ['ready', 'ready']);
  const finished = workers.map(message);
  workers.forEach(worker => worker.postMessage('go'));
  assert.deepEqual((await Promise.all(finished)).sort(), [0, 1]);
  assert.equal(intimacy.summary(f.id).todayPoints, 70);
});

test('a stationary narrow-lane occupant stops an existing approach without overlap', () => {
  const f = sceneFixture();
  f.scene.boxes = [
    { left: 620, right: 740, top: 490, bottom: 603.9 },
    { left: 620, right: 740, top: 646.1, bottom: 748 },
  ];
  pos(f.actor, 568);
  pos(f.player, 722);
  assert.ok(f.scene.triggerIntimacyAction(f.actor, 'tietie'));
  f.until(() => f.actor.intimacy?.name === 'invite_approach');
  pos(f.actor, 650);
  for (let i = 0; i < 40; i++) {
    f.advance(1);
    assert.equal(f.actor.x, 650);
    assert.ok(gap(f.player, f.actor) >= 35);
  }
  assert.equal(f.actor.intimacy, null);
  assert.equal(interactions(f, 'hug').length, 0);
});

test('queue SSE cancels a cross-room telegraph and older busy snapshots cannot clear it', async t => {
  const f = await serverFixture(t);
  const { hub } = f;
  const chat = hub.store.newChat({ group_id: f.second.id, provider: 'codex', workspace: f.dataDir,
    options: { codex: { model: 'fixture' } } });
  const other = hub.workflows.createCompanion({ name: '备用伙伴', provider: 'codex', model: 'fixture' });
  hub.workflows.addMember(f.second.id, other.id);
  const waiting = hub.runner.waiting.bind(hub.runner);
  hub.runner.waiting = id => id === chat.id || waiting(id);
  const response = await f.request('/events?client=world-2d');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  t.after(() => reader.cancel());
  let buffer = '';
  async function nextBusy() {
    for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary < 0) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        buffer += decoder.decode(value, { stream: true });
        continue;
      }
      const packet = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (packet.startsWith('event: world-busy\n')) return JSON.parse(packet.split('data: ')[1]);
    }
  }
  const model = { busyCompanionIds: new Set(), busyVersion: -1 };
  const initial = await nextBusy();
  assert.ok(mergeBusySnapshot(model, initial));
  const lit = sceneFixture();
  lit.actor.resident.companionId = f.id;
  lit.state.bonds[f.id] = { level: 4 };
  assert.ok(lit.scene.triggerIntimacyAction(lit.actor, 'tietie'));
  const base = '/chats/' + chat.id + '/queue';
  const { queued } = await f.api(base, 'POST', { text: '队列测试', clientId: 'busy-room', companion: { id: f.id } });
  assert.equal(queued.state, 'queued');
  const entry = await nextBusy();
  assert.ok(mergeBusySnapshot(model, entry));
  assert.equal(mergeBusySnapshot(model, initial), false);
  assert.equal(mergeBusySnapshot(model, { ...initial, busyVersion: entry.busyVersion }), false);
  lit.scene.syncShellState({ ...lit.state, busyCompanionIds: model.busyCompanionIds });
  assert.equal(lit.actor.intimacy, null);
  assert.ok(model.busyCompanionIds.has(f.id));
  const updated = await f.api(base + '/' + queued.id, 'PATCH',
    { revision: queued.revision, text: queued.content, companion: { id: other.id } });
  const change = await nextBusy();
  assert.ok(change.busyVersion > entry.busyVersion);
  assert.deepEqual(change.busyCompanionIds, [other.id]);
  const row = updated.queue.find(item => item.id === queued.id);
  await f.api(base + '/' + queued.id, 'DELETE', { revision: row.revision });
  const removed = await nextBusy();
  assert.ok(removed.busyVersion > change.busyVersion);
  assert.deepEqual(removed.busyCompanionIds, []);
  await reader.cancel();
});

test('approval reverses a sofa entry or exits from the seat without snapping', () => {
  for (const frame of [6, 20]) for (const occupied of [false, true]) {
    const f = sceneFixture({ items: [{ id: 'sofa', kind: 'lounge-sofa', x: 735, y: 510 }], third: occupied });
    const item = f.scene.furniture[0], slot = furnitureSlots(item)[0];
    pos(f.actor, slot.entry.x, slot.entry.y);
    f.scene.beginSeatTransition(f.actor, { item, slot }, true);
    f.actor.transition.intimacyOwned = true;
    f.advance(frame);
    if (occupied) pos(f.other, slot.exit.x, slot.exit.y);
    f.actor.status = { status: 'awaiting-approval', chatId: 'review' };
    let moved = 0, clearance = Infinity;
    for (let i = 0; i < 60; i++) {
      const previous = { x: f.actor.x, y: f.actor.y };
      f.advance(1);
      moved = Math.max(moved, gap(previous, f.actor));
      if (f.other) clearance = Math.min(clearance, gap(f.actor, f.other));
    }
    assert.ok(moved > 0 && moved < 12, JSON.stringify({ frame, occupied, moved }));
    if (occupied) assert.ok(clearance >= 34 - 1e-6, JSON.stringify({ frame, clearance }));
    assert.equal(f.actor.transition, null);
    assert.equal(f.actor.seat, null);
    assert.equal(f.actor.activity.type, 'awaiting-approval');
  }
});

test('hug movement keeps clear of the entry and exit for seated, pending, and transitioning partners', () => {
  for (const mode of ['seat', 'pendingSeat', 'transition']) {
    const f = sceneFixture({ third: true, items: [{ id: 'sofa', kind: 'lounge-sofa', x: 735, y: 510 }] });
    const item = f.scene.furniture[0], slot = furnitureSlots(item)[0];
    pos(f.actor, slot.exit.x - 78, slot.exit.y);
    pos(f.player, slot.exit.x + 76, slot.exit.y);
    pos(f.other, slot.seat.x, slot.seat.y);
    if (mode === 'seat') f.other.seat = { item, slot };
    if (mode === 'pendingSeat') {
      pos(f.other, slot.seat.x, slot.exit.y + 90);
      f.other.pendingSeat = { item, slot };
    }
    if (mode === 'transition') {
      pos(f.other, slot.entry.x, slot.entry.y);
      f.scene.beginSeatTransition(f.other, { item, slot }, true);
    }
    assert.ok(f.scene.triggerIntimacyAction(f.actor, 'tietie'));
    for (let i = 0; i < 165; i++) {
      f.advance(1);
      assert.ok(gap(f.actor, slot.exit) >= 34 - 1e-6);
    }
  }
});

test('replaying a receipt cannot change its episode or expose a cleared or archived partner', async t => {
  const f = await serverFixture(t);
  const { store, workflows } = f.hub;
  const count = id => store.db.prepare('SELECT count(*) AS n FROM companion_interaction_receipts WHERE companion_id=?').get(id).n;
  const denied = await f.interact('tietie', 'receipt-locked', 'episode-locked');
  assert.equal(denied.reason, 'level_locked');
  await assert.rejects(f.interact('tietie', 'receipt-locked', 'episode-edited'), { status: 409 });
  f.points(1000, 4);
  const accepted = await f.interact('tietie', 'receipt-accepted', 'episode-accepted');
  assert.equal(accepted.bond.level, 4);
  await assert.rejects(f.interact('tietie', 'receipt-accepted', 'episode-edited'), { status: 409 });
  await assert.rejects(f.interact('tietie', 'receipt-accepted'), { status: 409 });
  assert.equal(count(f.id), 2);
  workflows.deleteCompanion(f.id, { clearBond: true });
  assert.equal(count(f.id), 0);
  const replay = await f.request('/intimacy/interact', 'POST', {
    companionId: f.id, roomId: f.room.id, action: 'tietie', clientEventId: 'receipt-accepted', episodeId: 'episode-accepted',
  });
  assert.equal(replay.status, 403);
  assert.deepEqual(Object.keys(await replay.json()), ['error']);
  const archived = workflows.createCompanion({ name: '档案伙伴', provider: 'codex' });
  await f.api('/world/default-roster', 'POST', { companionId: archived.id });
  const archivedPat = () => f.request('/intimacy/interact', 'POST',
    { companionId: archived.id, roomId: f.room.id, action: 'pat', clientEventId: 'archived-pat' });
  assert.equal((await archivedPat()).status, 200);
  workflows.deleteCompanion(archived.id);
  assert.equal((await archivedPat()).status, 403);
});

test('portable templates round trip image, moment video and voice while image endpoints reject voice and video', async t => {
  const f = await serverFixture(t);
  const mp4 = paddedMp4(9 * MiB);
  const mp3 = Buffer.from('49443304000000000000fffb9064', 'hex');
  const pack = { schemaVersion: 1, expressions: { happy: 'assets/smile.png' },
    moments: [{ id: 'intro', title: '回忆', unlockLevel: 2, media: 'assets/intro.mp4' }],
    voices: { pet: 'assets/pet.mp3' } };
  const paths = [['smile.png', png, 'image'], ['intro.mp4', mp4, 'moment'], ['pet.mp3', mp3, 'voice']];
  for (const [filename, bytes, slot] of paths) writeBondAsset(f.dataDir, filename, bytes, slot);
  f.hub.workflows.updateCompanion(f.id, { bondPack: pack });
  const bundle = await f.api('/templates/companions/' + f.id + '/export');
  for (const [filename, bytes, slot] of paths) {
    assert.equal(bundle.assets.bond['assets/' + filename].dataBase64, bytes.toString('base64'));
    if (slot !== 'image') {
      assert.equal((await f.request('/intimacy/asset?file=' + filename)).status, 400);
      assert.equal((await f.request('/intimacy/assets', 'POST',
        { filename, dataBase64: bytes.subarray(0, 20).toString('base64') })).status, 400);
    }
  }
  const result = await f.request('/templates/companions/import', 'POST', bundle);
  assert.equal(result.status, 201);
  const imported = (await result.json()).imported[0];
  const roundTrip = await f.api('/templates/companions/' + imported.id + '/export');
  const restored = roundTrip.template.bondPack;
  assert.equal(restored.moments[0].title, pack.moments[0].title);
  assert.ok(Buffer.from(roundTrip.assets.bond[restored.moments[0].media].dataBase64, 'base64').equals(mp4));
  assert.equal(roundTrip.assets.bond[restored.voices.pet].dataBase64, mp3.toString('base64'));
  assert.equal(roundTrip.assets.bond[restored.expressions.happy].dataBase64, png.toString('base64'));
});

test('an invitation releases the partner on a short dash', () => {
  const f = sceneFixture();
  assert.ok(f.scene.triggerIntimacyAction(f.actor, 'tietie'));
  f.until(() => f.scene.invitationFor(f.actor));
  f.player.dash = { direction: {x:1,y:0} };
  f.scene.interruptEmbrace();
  f.player.dash = null;
  f.scene.cancelActiveIntimacy();
  assert.ok(!f.actor.intimacy);
});

test('a receipt stores the interaction only and replays with the currently authorized keepsakes', async t => {
  const f = await serverFixture(t);
  const { store, workflows, intimacy } = f.hub;
  const cleared = workflows.createCompanion({ name: '将清档的纪念伙伴', provider: 'codex' });
  workflows.addMember(f.room.id, cleared.id);
  withTx(store.db, () => {
    intimacy.ensureTx(cleared.id, new Date(intimacy.now()).toISOString());
    store.db.prepare('UPDATE companion_bonds SET points=400, level=3 WHERE companion_id=?').run(cleared.id);
    intimacy.syncKeepsakeUnlocksTx(cleared, 3);
  });
  const original = await f.interact('pat', 'catalog-receipt');
  assert.equal(original.keepsakeCatalogVersion, 1);
  assert.equal(original.keepsakes[0].companionId, cleared.id);
  const row = () => JSON.parse(store.db.prepare('SELECT response_json FROM companion_interaction_receipts WHERE client_event_id=?')
    .get('catalog-receipt').response_json);
  const { keepsakes, keepsakeCatalogVersion, ...settlement } = original;
  assert.deepEqual(row(), settlement);
  store.db.prepare('UPDATE companion_interaction_receipts SET response_json=? WHERE client_event_id=?')
    .run(JSON.stringify(original), 'catalog-receipt');

  workflows.deleteCompanion(cleared.id, { clearBond: true });
  const replay = await f.interact('pat', 'catalog-receipt');
  assert.deepEqual(replay, { ...settlement, keepsakes: [], keepsakeCatalogVersion: 2 });
  assert.ok(!JSON.stringify(replay).includes(cleared.id));
  assert.ok(!JSON.stringify(replay).includes(cleared.name));
  new Intimacy({ store, now: intimacy.now });
  assert.deepEqual(row(), settlement);
  assert.deepEqual(await f.interact('pat', 'catalog-receipt'), replay);
});

const MiB = 1024 * 1024;
function paddedMp4(size) {
  const bytes = Buffer.alloc(size);
  const header = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex');
  header.copy(bytes);
  bytes.writeUInt32BE(size - header.length, header.length);
  bytes.write('free', header.length + 4);
  return bytes;
}

test('template HTTP endpoints reject single files and entire packs above the media limits', async t => {
  const f = await serverFixture(t);
  const url = '/templates/companions';
  const { workflows } = f.hub;
  const moment = name => ({ id: name, title: name, unlockLevel: 2, media: 'assets/' + name + '.mp4' });
  const pack = (...names) => ({ schemaVersion: 1, moments: names.map(moment) });
  const bundle = (bondPack, files) => ({
    format: 'starport-companion-template',
    template: { name: '预算验收伙伴', bondPack },
    assets: { bond: Object.fromEntries(files.map(([name, bytes]) => ['assets/' + name, { dataBase64: bytes }])) },
  });
  const before = workflows.companions().length;
  const tooBig = paddedMp4(24 * MiB + 1);
  const exact = tooBig.subarray(0, 24 * MiB);
  exact.writeUInt32BE(exact.length - 20, 20);
  writeBondAsset(f.dataDir, 'one.mp4', exact, 'moment');
  writeBondAsset(f.dataDir, 'two.mp4', exact, 'moment');
  writeBondAsset(f.dataDir, 'badge.png', png);
  writeFileSync(join(f.dataDir, 'world', 'bond-assets', 'oversized.mp4'), tooBig);
  workflows.updateCompanion(f.id, { bondPack: pack('oversized') });
  const rejects = async (response, limit) => {
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, new RegExp(limit + ' MiB'));
  };
  await rejects(await f.request(url + '/' + f.id + '/export'), 24);
  await rejects(await f.request(url + '/import', 'POST',
    bundle(pack('oversized'), [['oversized.mp4', tooBig.toString('base64')]])), 24);

  const badgePack = { ...pack('one', 'two'), expressions: { happy: 'assets/badge.png' } };
  workflows.updateCompanion(f.id, { bondPack: badgePack });
  await rejects(await f.request(url + '/' + f.id + '/export'), 48);
  const encoded = exact.toString('base64'), badge = png.toString('base64');
  await rejects(await f.request(url + '/import', 'POST', bundle(badgePack,
    [['one.mp4', encoded], ['two.mp4', encoded], ['badge.png', badge]])), 48);
  await rejects(await f.request(url + '/import', 'POST', {
    format: 'starport-companion-pack',
    items: [
      bundle({ ...pack('one'), expressions: badgePack.expressions }, [['one.mp4', encoded], ['badge.png', badge]]),
      bundle(pack('two'), [['two.mp4', encoded]]),
    ],
  }), 48);
  assert.equal(workflows.companions().length, before);

  const bigImage = Buffer.alloc(9 * MiB);
  const imagePack = { ...pack(), expressions: { happy: 'assets/large.png' },
    moments: [{ ...moment('large'), media: 'assets/large.png' }] };
  writeFileSync(join(f.dataDir, 'world', 'bond-assets', 'large.png'), bigImage);
  workflows.updateCompanion(f.id, { bondPack: imagePack });
  await rejects(await f.request(url + '/' + f.id + '/export'), 8);
  await rejects(await f.request(url + '/import', 'POST', bundle(imagePack,
    [['large.png', bigImage.toString('base64')]])), 8);
});

test('first F is a happy whole-sprite rebound at every level and preserves maxPat', () => {
  for (const level of [1, 2, 3, 4, 5]) {
    const f = sceneFixture({ level, companionId: 'gemini' });
    const { scene, actor } = f;
    const base = { width: 67, height: 120, anchorX: .5, anchorY: 1, recommendedHeightPx: 120, image: {} };
    const happy = { ...base };
    scene.context.assets.set(actor.spriteSet.idle, base);
    scene.context.assets.set(actor.spriteSet.happy, happy);
    const voices = [];
    scene.context.voice = (_, action) => voices.push(action);
    scene.pat(actor);
    f.advance(10);
    const row = scene.spriteRows(1).rows.find(({ entity }) => entity.original === actor);
    assert.equal(row.asset, happy);
    assert.equal(row.entity.bonePose, null);
    assert.equal(row.transform.rotation, 0);
    assert.equal(row.transform.height, 0);
    assert.ok(row.transform.scaleY < .93);
    assert.ok(!actor.intimacy);
    assert.equal(f.scene.effects.effects.filter(effect => effect.text === '♥').length, level === 5 ? 4 : 2);
    assert.equal(voices[0], level === 5 ? 'maxPat' : 'pat');
    assert.deepEqual(interactions(f, 'discovery').map(row => row.discovery), ['pat']);
  }
});

test('second F starts a standing embrace at Lv.4+, and only a completed approach settles the nuzzle', () => {
  for (const level of [3, 4, 5]) {
    const f = sceneFixture({ level });
    const { scene, actor, player } = f;
    scene.pat(actor);
    f.advance(10);
    scene.pat(actor);
    if (level === 3) {
      assert.ok(!actor.intimacy);
      assert.equal(actor.state, 'happy');
      continue;
    }
    assert.equal(actor.intimacy?.name, 'tietie_walk');
    assert.equal(interactions(f, 'pat').length, 1);
    const start = actor.x;
    f.until(() => actor.intimacy?.name === 'tietie', 70);
    assert.equal(actor.x, start);
    assert.ok(gap(actor, player) >= actor.radius + player.radius);
    assert.equal(player.interactionBeat?.name, 'tietie_pair');
    assert.equal(interactions(f, 'tietie').length, 1);
    assert.ok(interactions(f, 'discovery').some(row => row.discovery === 'tietie'));
    assert.equal(interactions(f, 'hug').length, 0);
    f.keys.add(DEFAULT_KEYBINDS.right);
    f.advance(1);
    assert.ok(!actor.intimacy);
    assert.equal(player.interactionBeat, null);
    assert.equal(actor.reaction, null);
    assert.ok(!scene.effects.effects.some(effect => effect.owner?.name === 'tietie'));
  }
});

test('the second F falls back to a pat when seated, obstructed or the player is busy', () => {
  for (const block of [
    f => { f.actor.seat = { item: {}, slot: { pose: 'sit' } }; },
    f => {
      f.scene.boxes.push({ left: f.actor.x+25, right: f.actor.x+35, top: 0, bottom: 900 });
    },
    f => { f.scene.playerBusy = true; },
  ]) {
    const f = sceneFixture();
    f.scene.finishPat(f.actor);
    block(f);
    f.scene.finishPat(f.actor);
    assert.ok(!f.actor.intimacy);
    assert.equal(f.actor.state, 'happy');
    assert.equal(interactions(f, 'pat').length, 2);
  }
});

test('level one F taps share the dead zone and leave an ongoing turn intact', () => {
  const { scene, player, actor, advance } = sceneFixture({ level: 1, motion: true });
  scene.intimacyAt = Infinity;
  pos(player, actor.x - 15, actor.y - 55);
  scene.interactionHeading = { x: .26, y: .96 };
  assert.ok(scene.handleKeyDown({ code: 'KeyF' }));
  assert.equal(actor.facing, 1);
  assert.equal(actor.turnElapsed, TURN_DURATION);
  pos(player, actor.x - 65);
  scene.interactionHeading = { x: 1, y: 0 };
  assert.ok(scene.handleKeyDown({ code: 'KeyF' }));
  assert.equal(actor.facing, -1);
  assert.equal(actor.turnElapsed, 0);
  advance(1);
  const transform = () => scene.spriteRows(1).rows.find(({ entity }) => entity.original === actor).transform;
  const beforeRepeat = transform();
  assert.ok(scene.handleKeyDown({ code: 'KeyF' }));
  assert.equal(actor.turnElapsed, FIXED_DT);
  assert.ok(transform().scaleY > beforeRepeat.scaleY);
  assert.equal(transform().rotation, 0);
});

test('reduced motion keeps standee drawings clear of the player through close contact', () => {
  const f = sceneFixture({ motion: false });
  f.scene.context.assets.set(f.scene.playerSkin.idle, {
    width: 67, height: 120, anchorX: .5, anchorY: 1, recommendedHeightPx: 120, image: {},
  });
  pos(f.actor, f.player.x - 50);
  for (const phase of ['tietie']) {
    f.actor.intimacy = { name: phase };
    const { actors: [player], rows } = f.scene.spriteRows(1);
    const card = rows.find(row => row.entity.original === f.actor);
    const body = spriteBounds(f.scene.spriteFor(f.player), player.x, player.y, player.height, player.facing);
    const cardBounds = spriteBounds(card.asset, card.entity.x, card.entity.y, card.entity.height);
    assert.equal(card.asset.standee, true);
    assert.equal(card.transform.rotation, 0);
    assert.ok(body.x - cardBounds.x - cardBounds.width >= 2 - 1e-6, phase);
    assert.equal(gap(f.actor, f.player), 50);
  }
});

test('cold-start rolls are independent, bounded by the ambiance, and weighted by personality', () => {
  const f = sceneFixture({ third: true });
  const { scene, actor, other } = f;
  scene.time = 0;
  let rolls = [.2, .3, .8, .9][Symbol.iterator]();
  scheduleCompanionIntimacy(scene, actor, () => rolls.next().value);
  scheduleCompanionIntimacy(scene, other, () => rolls.next().value);
  assert.equal(actor.intimacyAt, 23);
  assert.equal(other.intimacyAt, 92);
  assert.equal(actor.bondInviteAt, 72);
  assert.equal(other.bondInviteAt, 216);
  actor.resident.bondPack = customPack('clingy');
  other.resident.bondPack = customPack('cool');
  scheduleCompanionIntimacy(scene, actor, () => .5);
  scheduleCompanionIntimacy(scene, other, () => .5);
  assert.ok(actor.intimacyAt < 57.5 && other.intimacyAt > 57.5);
  scene.setAmbiance('lively');
  assert.ok(other.intimacyAt < 20);
  scene.setAmbiance('quiet');
  assert.equal(actor.intimacyAt, Infinity);
  assert.equal(other.bondInviteAt, Infinity);
});

test('an interaction resets only its partner cooldown and applies a brief room-wide gap', () => {
  const { scene, actor, other } = sceneFixture({ third: true, personality: 'clingy' });
  const otherAt = other.intimacyAt;
  const now = scene.time;
  assert.equal(scene.triggerIntimacyAction(actor, 'tietie'), true);
  assert.equal(actor.intimacyAt, now + 180 * .8);
  assert.equal(other.intimacyAt, otherAt);
  assert.equal(scene.intimacyAt, now + 8);
});

test('Lv.5 fish turns away and wags her tail, GPT bows, and repeated F can still start nuzzle', () => {
  for (const [companionId, key, joint] of [['default_deepseek', 'tailWag', 'tail']]) {
    const f = sceneFixture({ level: 5, companionId });
    f.scene.pat(f.actor);
    assert.equal(f.actor.memoryBeat.key, key);
    assert.equal(interactions(f, 'discovery').filter(event => event.discovery === key).length, 1);
    f.advance(17);
    const pose = memoryInteractionPose(f.actor, f.scene.time);
    assert.ok(pose.joints[joint].angle || pose.joints[joint].dy);
    if (joint === 'tail') assert.equal(pose.facing, Math.sign(f.actor.x - f.player.x));
    else assert.ok(pose.joints.head.dy > 0);
    f.scene.spriteFor = () => ({});
    f.scene.pat(f.actor);
    assert.ok(f.actor.intimacy);
    assert.equal(memoryInteractionPose(f.actor, f.scene.time), null);
  }
});

test('Claude skips the retired tea interaction and the fish discovers a rainy coastal night while listening', () => {
  const f = sceneFixture({ companionId: 'default_claude', level: 1 });
  f.state.bonds.default_claude.pendingClaudeTea = true;
  f.scene.pat(f.actor);
  assert.ok(!interactions(f, 'discovery').some(row => row.discovery === 'claudeTea'));

  const fish = sceneFixture({ companionId: 'default_deepseek', level: 3 });
  fish.scene.roomBond.syncGroup.add(fish.actor);
  const environment = { ...manualEnvironment('night', 'rain'), clockMode: 'real', location: { name: 'Qingdao' } };
  fish.scene.setEnvironment({ ...environment, clockMode: 'custom' }, 'evening');
  assert.equal(interactions(fish, 'discovery').length, 0);
  fish.scene.setEnvironment(environment, 'evening');
  assert.deepEqual(interactions(fish, 'discovery').map(row => row.discovery), ['rainyTide']);
});
