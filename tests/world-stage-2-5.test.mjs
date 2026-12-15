import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Camera } from '../public/world/engine/camera.js';
import { clearSegment, isWalkable } from '../public/world/engine/collision.js';
import { planHardPush, pushContact, resetMovement } from '../public/world/engine/movement.js';
import { DEFAULT_KEYBINDS, resolvePlayerSkin } from '../public/world/catalog.js';
import { DEFAULT_FURNITURE, FLOOR, furnitureSlots } from '../public/world/engine/room-geometry.js';
import { resolvePushBubble } from '../public/world/engine/bond-pack.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';

const dt = 1 / 60;
const manifest = JSON.parse(await readFile(new URL('../public/world/assets/manifest.json', import.meta.url)));
const defaultRigId = resolvePlayerSkin().idle;
const playerRigs = new Map([[defaultRigId, manifest.rigs[defaultRigId]]]);
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const point = ({ x, y }) => ({ x, y });
const move = (actor, x, y) => resetMovement(actor, { x, y });
function frameGap(a, b) {
  const x = a.previous.x - b.previous.x, y = a.previous.y - b.previous.y;
  const dx = a.x - b.x - x, dy = a.y - b.y - y;
  const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x + dx * t, y + dy * t) - a.radius - b.radius;
}
function fixture({ count = 1, items = [], motion = false, pack, level = 1, natural = false, music = false } = {}) {
  const scene = new LivingRoomScene();
  const keys = new Set(), events = [], sounds = [], voices = [], statuses = {};
  scene.enter({ moodRandom: () => .5, camera: new Camera(1376, 768), assets: new Map(), rigs: playerRigs, keys, motion,
    canvas: { style: {}, dataset: {} }, musicPlaying: () => music,
    effectSound: (name, settings) => sounds.push({ name, ...settings }),
    voice: (actor, name, layer) => voices.push({ actor, name, layer }),
    hooks: { resolve: (_, __, defaults) => defaults, emit: (type, detail) => events.push({ type, ...detail }) } });
  const residents = Array.from({ length: count }, (_, i) =>
    ({ id: 'a' + i, companionId: 'a' + i, name: '伙伴' + i, bondPack: pack }));
  const state = { roomId: 'living', room2d: { version: 2, items }, mode: 'roam', keybinds: DEFAULT_KEYBINDS,
    residents, status: actor => statuses[actor.id], bonds: Object.fromEntries(residents.map(({ id }) => [id, { level }])) };
  scene.syncShellState(state);
  if (!natural) {
    scene.time = 1;
    scene.socialAt = Infinity;
  }
  scene.intimacyAt = scene.greetAt = Infinity;
  for (const actor of scene.companions) {
    if (!natural) actor.nextAction = Infinity;
  }
  const advance = (n, after = () => {}) => {
    for (let i = 0; i < n; i++) {
      scene.fixedUpdate(dt);
      after();
    }
  };
  return { scene, keys, events, sounds, voices, statuses, state, player: scene.player, actors: [...scene.companions], advance };
}

function lane(scene, width) {
  scene.boxes = [{ left: 440, right: 1080, top: 510, bottom: 620 - width / 2 },
    { left: 440, right: 1080, top: 620 + width / 2, bottom: 736 }];
}

test('a push chain recruits a third body with swept contact and is invariant under reversed roster', () => {
  for (const width of [37, 42.2]) {
    const results = [];
    for (const reverse of [false, true]) {
      const f = fixture({ count: 3 });
      lane(f.scene, width);
      if (reverse) f.scene.companions.reverse();
      const group = [f.player, ...f.actors];
      group.forEach((actor, i) => move(actor, [550, 587, 623, 795][i], 620));
      f.keys.add('ArrowRight');
      f.advance(166, () => group.forEach((actor, i) => {
        assert.ok(clearSegment(actor.previous, actor, actor.radius, FLOOR, f.scene.boxes));
        for (const other of group.slice(i + 1)) assert.ok(frameGap(actor, other) >= -1e-8);
      }));
      assert.ok(f.player.x > 720, String(f.player.x));
      assert.ok(f.actors[2].x > 825);
      assert.equal(f.player.state, 'move');
      const positions = group.map(point);
      f.keys.clear();
      f.advance(1);
      assert.equal(f.player.state, 'idle');
      assert.deepEqual(group.map(point), positions);
      results.push(positions);
    }
    assert.deepEqual(results[0], results[1]);
  }
});

test('a wall and a furniture edge allow tangent motion with no swept encroachment', () => {
  for (const box of [null, { left: 580, right: 900, top: 380, bottom: 440 }]) {
    const f = fixture();
    f.scene.boxes = box ? [box] : [];
    const y = box ? 457 : FLOOR.top + 17;
    const [a] = f.actors;
    move(a, 690, y);
    move(f.player, 665, y + Math.sqrt(35 ** 2 - 25 ** 2));
    f.keys.add('ArrowRight');
    f.keys.add('ArrowUp');
    f.advance(26, () => {
      assert.ok(frameGap(f.player, a) >= -1e-8);
      assert.ok(clearSegment(a.previous, a, a.radius, FLOOR, f.scene.boxes));
    });
    assert.ok(a.x > 720, JSON.stringify(point(a)));
    assert.ok(a.y >= y);
  }
});

function seated(f, kind, index = 0) {
  const item = f.scene.furniture.find(item => item.kind === kind);
  const slot = furnitureSlots(item)[index];
  const [actor] = f.actors;
  move(actor, slot.seat.x, slot.seat.y);
  actor.seat = { item, slot };
  actor.state = 'sit';
  move(f.player, slot.exit.x, slot.exit.y);
  return { actor, item, slot };
}

test('blocked sofa and all three desks accumulate half a second, use a clear flank and keep task identity', () => {
  for (const motion of [false, true]) for (const flipX of [false, true]) {
    for (const kind of ['lounge-sofa', 'desk-holo', 'desk-scholar', 'desk-standard']) {
      const f = fixture({ items: [{ id: 'fixture', kind, x: 650, y: 520, flipX }], motion });
      const { actor, slot } = seated(f, kind);
      if (kind !== 'lounge-sofa') actor.status = { status: 'editingFiles', runId: 'edit' };
      f.keys.add('ArrowUp');
      f.advance(29);
      assert.ok(actor.seat, kind);
      assert.ok(!actor.transition, kind);
      assert.equal(actor.pushExpression.outcome, kind === 'lounge-sofa' ? 'seated' : 'workSeated');
      assert.ok(!f.events.some(event => event.type === 'companion:bubble' && event.source === 'nudge'));
      f.advance(20);
      assert.equal(f.events.filter(event => event.type === 'companion:bubble' && event.source === 'nudge').length,
        Number(kind !== 'lounge-sofa'), kind);
      assert.equal(actor.seat, null, kind);
      assert.ok(!actor.transition, kind);
      assert.ok(gap(actor, slot.exit) >= 35 - 1e-8, kind);
      assert.equal(f.events.filter(event => event.type === 'companion:nudge').length, 0);
      if (actor.status) assert.equal(actor.status.runId, 'edit');
    }
  }
});

test('a fully enclosed seat gives an obstruction response while keeping its occupancy', () => {
  const f = fixture({ items: [{ id: 'sofa', kind: 'lounge-sofa', x: 650, y: 520 }] });
  const { actor, slot, item } = seated(f, 'lounge-sofa');
  f.scene.boxes.push({ left: 440, right: slot.exit.x - 18, top: 322, bottom: 753 },
    { left: slot.exit.x + 18, right: 850, top: 322, bottom: 753 },
    { left: 440, right: 850, top: slot.exit.y + 24, bottom: 753 },
    { left: 440, right: 850, top: 322, bottom: slot.seat.y - 18 });
  f.keys.add('ArrowUp');
  f.advance(65);
  assert.equal(actor.seat.item, item);
  assert.ok(!actor.transition);
  assert.equal(actor.pushExpression.outcome, 'blocked');
});

test('work return rereads queued, completed and approval states on the final frame', () => {
  for (const status of ['queued', 'idle', 'awaiting-approval', 'editingFiles']) {
    const f = fixture({ items: [{ id: 'desk', kind: 'desk-standard', x: 650, y: 520 }] });
    const { actor } = seated(f, 'desk-standard');
    actor.status = { status: 'editingFiles', runId: 'edit' };
    f.keys.add('ArrowUp');
    f.advance(48);
    f.keys.clear();
    assert.ok(actor.workReturn && !actor.seat);
    move(f.player, 500, 660);
    while (f.scene.time + dt < actor.workReturn.at) f.advance(1);
    actor.status = { status, runId: 'edit' };
    f.advance(2);
    assert.equal(actor.workReturn, null);
    assert.equal(actor.activity.type, status);
    assert.equal(Boolean(actor.pendingSeat), status === 'editingFiles');
    if (status === 'queued') assert.ok(actor.waitPoint);
  }
});

test('narrow crying and sulking give way without resolving the episode or creating nudge receipts', () => {
  for (const name of ['tease_upset']) {
    const f = fixture({level: 4});
    const [actor] = f.actors;
    lane(f.scene, 42.2);
    move(f.player, 550, 620);
    move(actor, 586, 620);
    actor.intimacy = { name, withPlayer: true, id: 'episode', since: 0, until: 12, personality: 'gentle' };
    f.keys.add('ArrowRight');
    f.advance(25);
    assert.ok(actor.x > 600);
    assert.deepEqual([actor.intimacy.name, actor.intimacy.id, actor.intimacy.until], [name, 'episode', 12]);
    f.keys.clear();
    f.advance(1);
    assert.ok(!f.events.some(event => event.type === 'companion:nudge' || event.type === 'companion:comfort'));
    f.scene.pat(actor);
    assert.ok(!actor.intimacy);
    assert.equal(actor.state, 'happy');
  }
});

test('holding into a bare wall is walking intent and cannot accumulate an idle hug', () => {
  const f = fixture({ level: 5 });
  const [actor] = f.actors;
  f.scene.intimacyAt = actor.intimacyAt = 0;
  f.scene.boxes = [{ left: 600, right: 675, top: 440, bottom: 753 }];
  move(f.player, 582, 630);
  move(actor, 490, 630);
  f.keys.add('ArrowRight');
  f.advance(330);
  assert.equal(f.scene.playerIdleTime, 0);
  assert.equal(actor.intimacy, undefined);
});

test('push dialogue has six personalities and two tiers, honors custom stages and records physical distance once', () => {
  for (const category of ['playful', 'workLift']) {
    const personalities = ['gentle', 'clingy', 'tsundere', 'energetic', 'cool', 'chill'];
    assert.equal(new Set(personalities.map(personality => resolvePushBubble({ personality }, 2, category))).size, 6);
    for (const personality of personalities) {
      assert.notEqual(resolvePushBubble({ personality }, 2, category), resolvePushBubble({ personality }, 5, category));
    }
  }
  const f = fixture({ pack: { personality: 'cool', stages: { 2: { bubbles: { nudge: ['第二档'] } },
    4: { bubbles: { nudge: ['第四档'] } } } }, level: 3 });
  const [actor] = f.actors;
  move(f.player, 560, 620);
  move(actor, 596, 620);
  actor.lastPlayerPush = f.scene.time;
  actor.pushStreak = 2;
  f.keys.add('ArrowRight');
  f.advance(45);
  f.keys.clear();
  f.advance(1);
  assert.deepEqual(f.events.filter(event => event.type === 'companion:bubble').map(event => event.text), ['第二档']);
  assert.equal(f.events.filter(event => event.type === 'companion:nudge').length, 1);
  assert.equal(f.voices.filter(voice => voice.name === 'nudge').length, 1);
});

test('cached leisure sampling visits both wings and divides standing furniture without changing radii', () => {
  const f = fixture({ count: 8, items: DEFAULT_FURNITURE });
  const min = Math.min(...f.actors.flatMap((a, i) => f.actors.slice(i + 1).map(b => gap(a, b))));
  assert.ok(min >= 96);
  assert.ok(f.actors.some(a => a.x < 400) && f.actors.some(a => a.x > 950));
  const zones = new Set();
  for (let i = 0; i < 32; i++) {
    const actor = f.actors[i % 8];
    const route = f.scene.leisureWalk(actor);
    const end = route.at(-1);
    if (!end) continue;
    assert.ok(gap(actor, end) >= 96);
    zones.add(end.x < 465 ? 'left' : end.x > 915 ? 'right' : 'center');
  }
  assert.deepEqual([...zones].sort(), ['center', 'left', 'right']);
  for (const kind of ['collab-whiteboard', 'coffee-table', 'music-speaker', 'collab-tex-screen']) {
    const slots = furnitureSlots({ kind, x: 650, y: 545, flipX: true });
    assert.ok(gap(slots[0].seat, slots[1].seat) >= 90);
  }
});


test('a question or approval on frame 29 paints its badge before safe desk exit', () => {
  for (const status of ['asking', 'awaiting-approval']) {
    const f = fixture({ items: [{ id: 'desk', kind: 'desk-standard', x: 650, y: 520 }] });
    const { actor, slot } = seated(f, 'desk-standard');
    actor.status = { status: 'editingFiles', runId: 'edit' };
    f.keys.add('ArrowUp');
    f.advance(28);
    assert.ok(actor.seat && !actor.transition);
    actor.workReturn = { at: Infinity };
    actor.status = { status, editingFiles: true, runId: 'edit' };
    f.advance(1);
    assert.equal(actor.activity.type, status);
    assert.equal(actor.workReturn, null);
    assert.ok(actor.transition?.pushExit);
    const badge = [];
    const ctx = { save() {}, restore() {}, beginPath() {}, fill() {}, roundRect() {}, arc() {},
      translate() {}, scale() {}, rotate() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, stroke() {},
      measureText: text => ({ width: text.length * 10 }), fillText: (text, ...xy) => badge.push({ text, xy }) };
    f.scene.spriteFor = () => ({ recommendedHeightPx: 100, anchorY: 1 });
    f.scene.drawLabels(ctx, [{ ...actor, original: actor }]);
    assert.equal(badge.at(-1)?.text, '?');
    f.advance(30, () => assert.ok(frameGap(f.player, actor) >= -1e-8));
    assert.ok(!actor.seat && !actor.transition);
    assert.ok(gap(slot.exit, actor) >= 35 - 1e-8);
  }
});

test('approval can hold a fully blocked seat and retry when the obstruction clears', () => {
  const f = fixture({ items: [{ id: 'desk', kind: 'desk-standard', x: 650, y: 520 }] });
  const { actor, slot } = seated(f, 'desk-standard');
  const boxes = f.scene.boxes;
  f.scene.boxes = [...boxes, { left: 480, right: 830, top: 340, bottom: 660, item: { id: 'barrier' } }];
  actor.status = { status: 'awaiting-approval' };
  f.advance(20);
  assert.equal(actor.activity.type, 'awaiting-approval');
  assert.deepEqual(point(actor), slot.seat);
  assert.ok(!actor.transition);
  const failure = actor.blockedSeatExit;
  f.advance(2);
  assert.equal(actor.blockedSeatExit, failure);
  f.scene.boxes = boxes;
  f.advance(1);
  assert.ok(actor.transition?.pushExit);
});

test('all roundtable entrances support an unobstructed swept exit in the furnished room', () => {
  for (const motion of [false, true]) for (const flipX of [false, true]) for (const index of [0, 1, 2, 3]) {
    const items = DEFAULT_FURNITURE.map(item => item.kind === 'collab-roundtable' ? { ...item, flipX } : item);
    const f = fixture({ items, motion });
    const { actor, slot, item } = seated(f, 'collab-roundtable', index);
    const dx = slot.seat.x - slot.entry.x, dy = slot.seat.y - slot.entry.y;
    const d = Math.hypot(dx, dy);
    const initial = { x: slot.seat.x - dx / d * Math.max(37, d), y: slot.seat.y - dy / d * Math.max(37, d) };
    move(f.player, initial.x, initial.y);
    const goal = { x: slot.seat.x + dx / d * 230, y: slot.seat.y + dy / d * 230 };
    f.player.dragWalking = true;
    f.player.route = [goal];
    f.player.walkGoal = goal;
    let sawHop = false;
    f.advance(65, () => {
      const label = JSON.stringify({ motion, flipX, index, player: point(f.player), actor: point(actor) });
      assert.ok(isWalkable(actor, actor.radius, FLOOR, f.scene.boxes), label);
      if (actor.transition?.pushExit) {
        sawHop = true;
        assert.equal(f.scene.depth(actor), item.y + slot.depthOffset, label);
      }
      assert.ok(frameGap(f.player, actor) >= -1e-8, label);
      assert.ok(clearSegment(actor.previous, actor, actor.radius, FLOOR, f.scene.boxes), label);
    });
    assert.ok(sawHop && !actor.seat && !actor.transition, JSON.stringify({ motion, flipX, index }));
  }
});

test('roundtable groups only rear reservations, with one furniture row and shared fade in either facing', () => {
  for (const flipX of [false, true]) {
    const f = fixture({ items: [{ id: 'table', kind: 'collab-roundtable', x: 720, y: 680 }] });
    const { scene, player } = f;
    const { actor, item } = seated(f, 'collab-roundtable');
    item.flipX = flipX;
    const asset = { width: 960, height: 745, anchorX: .50286, anchorY: .93947, recommendedHeightPx: 210, image: {} };
    scene.context.assets.set('collab_roundtable', asset);
    // Give the passer a depth between the rear reservation and the furniture.
    move(player, item.x, item.y - .5);
    const slots = furnitureSlots(item);
    for (const slot of slots) for (const phase of ['enter', 'sit', 'leave', 'after']) {
      const reservation = { item, slot };
      actor.seat = phase === 'sit' ? reservation : null;
      actor.transition = ['enter', 'leave'].includes(phase) ? { reservation, entering: phase === 'enter' } : null;
      move(actor, slot.seat.x, slot.seat.y);
      const { rows } = scene.spriteRows(1);
      const fixtures = rows.filter(row => row.entity.original === item);
      assert.equal(fixtures.length, 1);
      const [table] = fixtures;
      const seatedRow = rows.find(row => row.entity.original === actor);
      const passer = rows.find(row => row.entity.original === player);
      const rear = slot.slotIndex < 2 && phase !== 'after';
      assert.equal(table.asset, asset);
      assert.equal(table.transform.scaleX, flipX ? -1 : 1);
      assert.equal(table.rearSeats?.[0], rear ? seatedRow : undefined);
      assert.equal(seatedRow.rearSeatItem, rear ? item : undefined);
      assert.equal(passer.rearSeatItem, undefined);
      if (phase !== 'after') assert.equal(seatedRow.entity.depth, item.y + slot.depthOffset);
      if (phase === 'sit') assert.equal(seatedRow.entity.seat, reservation);

      // A foreground participant can fade the furniture without fading its sitters.
      table.bounds = passer.bounds = seatedRow.bounds = { x: 0, y: 0, width: 100, height: 100 };
      scene.fadeOccludingFurniture(rows, false);
      assert.equal(table.entity.opacity, .4);
      assert.equal(seatedRow.entity.opacity, 1);
    }
  }
});

test('a worker at the tail of a sealed chain renews return on zero-distance contact', () => {
  const f = fixture({ count: 3, items: [{ id: 'desk', kind: 'desk-holo', x: 1100, y: 450 }] });
  lane(f.scene, 42.2);
  f.scene.boxes.push({ left: 670, right: 700, top: 598.9, bottom: 641.1 });
  const [, worker] = f.actors;
  [f.player, ...f.actors].forEach((actor, i) => move(actor, [550, 585, 619, 653][i], 620));
  worker.status = { status: 'editingFiles', runId: 'held' };
  f.keys.add('ArrowRight');
  f.advance(250, () => {
    assert.ok(!worker.pendingSeat && !worker.route.length);
    assert.ok(worker.workReturn?.at > f.scene.time + 2.95);
    assert.equal(worker.x, 619);
  });
  assert.equal(f.events.filter(event => event.type === 'companion:nudge').length, 0);
});

test('push player cannot newly reserve another seat or cross remaining sprint geometry', () => {
  const actor = (id, x, y, radius) => ({ id, x, y, radius, previous: { x, y } });
  for (const form of ['seat', 'dash', 'passage']) {
    const player = actor('p', 550, 620, 18);
    const first = actor('a', 585, 620, 17);
    const remote = actor('r', 750, 586, 17);
    const reserved = { x: 560, y: 586 };
    if (form === 'seat') remote.pendingSeat = { slot: { entry: reserved } };
    if (form === 'dash') remote.dash = { x: -1, y: 0, remaining: 190 / 600, speed: 600 };
    if (form === 'passage') remote.dash = { interrupted: true, passage: { through: new Set(),
      path: [reserved, { x: 750, y: 586 }] } };
    const next = { x: 554.25, y: 620 };
    const hit = pushContact(player, next, [first, remote]);
    assert.ok(hit);
    const go = actors => planHardPush(player, hit, { x: 1, y: 0 }, 255, dt, FLOOR, [], actors, () => false);
    assert.ok(go([player, first]).next.x > 552.1);
    const plan = go([player, first, remote]);
    assert.ok(plan.next.x > 550 && plan.next.x <= 551.70, JSON.stringify({ form, next: plan.next }));
  }
});

test('brief contact in a two-person push chain uses expressions and sound without dialogue', () => {
  const f = fixture({ count: 2 });
  const [a, b] = f.actors;
  move(f.player, 500, 620);
  move(a, 535, 620);
  move(b, 569, 620);
  f.keys.add('ArrowRight');
  f.advance(75);
  assert.equal(a.pushExpression.outcome, 'moving');
  assert.equal(b.pushExpression.outcome, 'moving');
  assert.ok(f.sounds.some(event => event.name === 'nudge' && event.source === 'user'));
  assert.ok(!f.events.some(event => event.type === 'companion:bubble' && event.source === 'nudge'));
});

test('leisure rejects an occupied approach across fixtures and leaves an aborted crowded slot', () => {
  const f = fixture({ count: 3, items: [
    { id: 'speaker', kind: 'music-speaker', x: 550, y: 570 },
    { id: 'shelf', kind: 'bookshelf', x: 800, y: 520 },
  ] });
  const [listener, neighbor, arrival] = f.actors;
  const speaker = f.scene.furniture.find(item => item.id === 'speaker');
  const [first, second] = furnitureSlots(speaker);
  listener.seat = { item: speaker, slot: first };
  move(listener, first.seat.x, first.seat.y);
  move(neighbor, second.entry.x + 30, second.entry.y);
  move(arrival, 620, 710);
  assert.ok(f.scene.requestLeisureSeat(arrival, ['music-speaker', 'bookshelf']));
  assert.equal(arrival.pendingSeat.item.id, 'shelf');
  move(arrival, listener.x, listener.y + 34);
  arrival.pendingSeat = { item: speaker, slot: second };
  arrival.route = [second.entry];
  arrival.routeProgress = { anchor: point(arrival), elapsed: 1.25 };
  f.scene.stepRoute(arrival, 130, dt);
  assert.equal(arrival.pendingSeat, null);
  assert.ok(arrival.leisureWalking);
  assert.ok(gap(arrival, arrival.route.at(-1)) >= 96 - 1e-8);
});

test('two oblique contacts slide as a chain along a furniture edge with no interpolated overlap', () => {
  const f = fixture({ count: 2 });
  const [a, b] = f.actors;
  f.scene.boxes = [{ left: 590, right: 950, top: 430, bottom: 520 }];
  const offset = Math.SQRT1_2;
  move(b, 690, 541);
  move(a, b.x - 34 * offset, b.y + 34 * offset);
  move(f.player, a.x - 35 * offset, a.y + 35 * offset);
  const starts = [point(a), point(b)];
  f.keys.add('ArrowRight');
  f.keys.add('ArrowUp');
  f.advance(40, () => {
    for (const actor of [f.player, a, b]) assert.ok(clearSegment(actor.previous, actor, actor.radius, FLOOR, f.scene.boxes));
    assert.ok(frameGap(f.player, a) >= -1e-8);
    assert.ok(frameGap(a, b) >= -1e-8);
  });
  assert.ok(a.x - starts[0].x > 20, JSON.stringify({ a: point(a), b: point(b) }));
  assert.ok(b.x - starts[1].x > 20);
});

test('sofa conversations face the accessible side and preserve a passing leisure route', () => {
  const f = fixture({ count: 3, items: DEFAULT_FURNITURE });
  const { actor, slot, item } = seated(f, 'lounge-sofa');
  const [, walker, guest] = f.actors;
  move(f.player, 570, 645);
  move(walker, slot.seat.x, 349);
  move(guest, 1110, 570);
  const route = [{ x: 940, y: 349 }];
  walker.leisureWalking = true;
  walker.route = route;
  f.scene.socialAt = f.scene.time;
  f.scene.socialize();
  assert.equal(actor.social, undefined);
  assert.equal(walker.route, route);

  const [first, second] = furnitureSlots(item);
  assert.ok(f.scene.requestSeat(guest, item));
  assert.equal(guest.pendingSeat.slot.slotIndex, second.slotIndex);
  guest.seat = guest.pendingSeat;
  guest.pendingSeat = null;
  guest.route = [];
  move(guest, second.seat.x, second.seat.y);
  f.scene.socialAt = f.scene.time;
  f.scene.socialize();
  assert.equal(actor.social.text, '…');
  assert.equal(guest.social.text, '♡');
  assert.equal(actor.seat.slot.slotIndex, first.slotIndex);
  assert.equal(guest.seat.slot.slotIndex, second.slotIndex);
  assert.equal(walker.route, route);
});

test('social pauses resume a leisure route or separate two close standing companions after 1.5 s', () => {
  for (const spacing of [65, 106]) {
    const f = fixture({ count: 2 });
    const [walker, neighbor] = f.actors;
    move(walker, 620, 600);
    move(neighbor, 620 + spacing, 600);
    move(f.player, 850, 701);
    const route = [{ x: 620, y: 460 }];
    walker.leisureWalking = true;
    walker.route = route;
    f.scene.socialAt = f.scene.time;
    f.scene.socialize();
    assert.equal(walker.social.text, '…');
    assert.equal(neighbor.social.text, '♡');
    assert.deepEqual(walker.route, []);
    f.advance(89);
    assert.equal(walker.y, 600);
    f.advance(2);
    assert.equal(walker.actionTimer, 0);
    assert.ok(walker.leisureWalking);
    if (spacing === 106) assert.equal(walker.route, route);
    f.advance(40);
    assert.ok(gap(walker, neighbor) > 88);
  }
});

test('a blocked leisure-seat escape retries at a short deadline without per-frame path searches', t => {
  const f = fixture({ count: 2 });
  const [actor, neighbor] = f.actors;
  move(actor, 620, 630);
  move(neighbor, 675, 630);
  move(f.player, 870, 715);
  let open = false;
  const escape = t.mock.method(f.scene, 'moveAwayFromCrowd', () => open ? [{ x: 514, y: 630 }] : []);
  f.scene.abandonLeisureSeat(actor);
  assert.equal(escape.mock.callCount(), 1);
  f.advance(55);
  assert.equal(escape.mock.callCount(), 1);
  open = true;
  f.advance(3);
  assert.equal(escape.mock.callCount(), 2);
  assert.equal(actor.crowdRetry, null);
  assert.ok(actor.leisureWalking);
  f.advance(32);
  assert.ok(gap(actor, neighbor) >= 88);

  move(actor, 620, 630);
  open = false;
  f.scene.abandonLeisureSeat(actor);
  f.advance(230);
  assert.equal(escape.mock.callCount(), 5);
  assert.equal(actor.crowdRetry, null);
});

test('default eight-companion room has no stationary crowd lasting two seconds in twelve 36-second seeds', t => {
  let randomState = 0;
  t.mock.method(Math, 'random', () => ((randomState = (1664525 * randomState + 1013904223) >>> 0) / 0x100000000));
  const results = [];
  for (const music of [false, true]) {
    for (let seed = 1; seed <= 12; seed++) {
      randomState = seed;
      const f = fixture({ count: 8, items: DEFAULT_FURNITURE, motion: true, natural: true, music });
      const durations = new Map();
      let max = { frames: 0 };
      f.advance(36 * 60, () => {
        for (const [i, a] of f.actors.entries()) for (const b of f.actors.slice(i + 1)) {
          const key = a.id + '/' + b.id;
          const separated = gap(a, b) >= 75;
          const moving = [a, b].some(actor => actor.transition || actor.dash || Math.hypot(actor.vx, actor.vy) > 4);
          if (separated || moving) {
            durations.delete(key);
            continue;
          }
          const frames = (durations.get(key) ?? 0) + 1;
          durations.set(key, frames);
          if (frames > max.frames) max = { frames, pair: key, until: f.scene.time, points: [a, b].map(point),
            seats: [a, b].map(actor => actor.seat?.item.id), routes: [a, b].map(actor => actor.route.at(-1)) };
        }
      });
      results.push({ seed, music, ...max });
      t.diagnostic(JSON.stringify({ seed, music, maxSeconds: max.frames / 60, pair: max.pair }));
    }
  }
  assert.deepEqual(results.filter(row => row.frames >= 120), [], JSON.stringify(results.filter(row => row.frames >= 120)));
});

function contestLine(f, count, direction = -1) {
  const x = 720;
  [f.player, ...f.actors].forEach((actor, i) => move(actor, x + (i ? (35 + (i - 1) * 34) * direction : 0), 650));
  for (const actor of f.actors.slice(0, count)) {
    actor.leisureWalking = true;
    actor.route = [{ x: x - 350 * direction, y: 650 }];
  }
  f.keys.add(direction > 0 ? 'ArrowRight' : 'ArrowLeft');
}

test('Stage 3.5a passive speed ladder, floor, and fixed feet across single and crowded pushes', () => {
  for (let count = 0; count <= 6; count++) {
    const f = fixture({ count, motion: true });
    contestLine(f, 0, 1);
    const group = [f.player, ...f.actors];
    const before = group.map(point);
    const phases = f.actors.map(actor => actor.walkPhase);
    f.advance(18, () => group.forEach((actor, i) => {
      for (const other of group.slice(i + 1)) assert.ok(frameGap(actor, other) >= -1e-8);
    }));
    const stride = 255 * Math.max(.25, 1 / (count + 1)) * 18 * dt;
    for (const [i, actor] of group.entries()) {
      assert.ok(Math.abs(actor.x - before[i].x - stride) < 1e-7, JSON.stringify({ count, i, x: actor.x, stride }));
      if (!i) continue;
      assert.ok(actor.pushPose === 'slide' && actor.walkPhase === phases[i - 1] && actor.moveBlend === 0);
    }
    f.keys.clear();
    f.advance(1);
    assert.ok(f.actors.every(actor => actor.pushPose === null && actor.vx === 0));
  }
});

test('Stage 3.5a active peers preserve intent, 1v1 locks and 1v2 reverses at one third speed', () => {
  for (const count of [1, 2]) for (const movementStyle of ['arcade', 'classic']) {
    const f = fixture({ count });
    f.scene.syncShellState({ ...f.state, movementStyle });
    contestLine(f, count);
    const group = [f.player, ...f.actors];
    const before = group.map(point);
    f.advance(50, () => group.forEach((actor, i) => {
      for (const other of group.slice(i + 1)) assert.ok(frameGap(actor, other) >= -1e-8);
      assert.equal(actor.facing, i ? 1 : -1);
      assert.equal(actor.pushPose, 'brace');
    }));
    for (const [i, actor] of group.entries()) {
      assert.ok(Math.abs(actor.x - before[i].x - (count === 2 ? 255 * 50 * dt / 3 : 0)) < 1e-7);
      assert.ok(actor.walkPhase > 0);
      if (i) assert.equal(actor.route.length, 1);
    }
  }
});

test('Stage 3.5a same-direction and paused routes carry only current intent', () => {
  for (const mode of ['same', 'route-only', 'action', 'interaction', 'approval']) {
    const f = fixture();
    const [actor] = f.actors;
    contestLine(f, 0, 1);
    actor.route = [{ x: mode === 'same' ? 1050 : 500, y: 650 }];
    actor.leisureWalking = mode !== 'route-only';
    if (mode === 'action') actor.actionTimer = 3;
    if (mode === 'interaction') f.scene.isUserIntimacyActive = candidate => candidate === actor;
    if (mode === 'approval') actor.activity.type = 'awaiting-approval';
    const start = f.player.x;
    // Use the fixed update for the actual movement and eligibility snapshot.
    if (mode === 'approval') actor.status = { status: 'awaiting-approval', runId: 'approval' };
    f.advance(1);
    assert.equal(actor.pushContest, null, mode);
    assert.ok(Math.abs(f.player.x - start - 255 * dt * (mode === 'same' ? 1 : .5)) < 1e-8, mode);
    if (mode === 'action') assert.ok(actor.actionTimer > 2.9);
  }
});

for (const personality of ['gentle', 'chill', 'clingy', 'tsundere', 'energetic', 'cool']) {
  test('Stage 3.5a sustained contest reaction for ' + personality, () => {
    const f = fixture({ pack: { personality } });
    const [actor] = f.actors;
    contestLine(f, 1);
    f.advance(90);
    assert.equal(actor.pushContest.replied, undefined);
    assert.ok(!actor.nudgeYield);
    f.advance(1);
    assert.equal(actor.pushContest.replied, true);
    assert.equal(f.events.filter(e => e.source === 'nudge').length, 1);
    const yields = ['gentle', 'chill', 'clingy'].includes(personality);
    assert.equal(!!actor.nudgeYield, yields);
    f.advance(30);
    if (yields) {
      assert.ok(Math.abs(actor.y - 650) > 22);
      assert.ok(f.player.x < 695);
    } else {
      assert.equal(f.player.x, 720);
      assert.equal(actor.pushPose, 'brace');
      assert.equal(f.events.filter(e => e.source === 'nudge').length, 1);
    }
  });
}

test('Stage 3.5a contact timer resets on direction, release, and dash; sealed gentle actor stays safe', () => {
  const f = fixture({ count: 1, pack: { personality: 'gentle' } });
  const [actor] = f.actors;
  lane(f.scene, 37);
  contestLine(f, 1);
  move(f.player, 720, 620);
  move(actor, 685, 620);
  actor.route = [{ x: 920, y: 620 }];
  f.advance(70);
  f.keys.clear();
  f.keys.add('ArrowRight');
  f.advance(1);
  assert.equal(actor.pushContest, null);
  f.player.x = 720;
  actor.x = 685;
  f.keys.clear();
  f.keys.add('ArrowLeft');
  f.advance(90);
  assert.ok(!actor.pushContest.replied);
  f.advance(10);
  assert.ok(!actor.nudgeYield);
  assert.equal(actor.pushContest.replied, true);
  f.keys.clear();
  f.scene.handleKeyDown({ code: DEFAULT_KEYBINDS.dash });
  f.advance(1);
  assert.ok(f.player.dash);
  assert.equal(actor.pushContest, null);
  f.advance(20, () => {
    for (const body of [f.player, actor]) assert.ok(clearSegment(body.previous, body, body.radius, FLOOR, f.scene.boxes));
  });
  assert.ok(f.player.x < 650 && gap(f.player, actor) >= 35 - 1e-8);
});

test('Stage 3.5a a fixed dash opens a moving chain and lands against the blocked end', () => {
  for (const sealed of [false, true]) {
    const f = fixture({ count: 3 });
    lane(f.scene, 37);
    const group = [f.player, ...f.actors];
    group.forEach((actor, i) => move(actor, 550 + (i ? 35 + (i - 1) * 34 : 0), 620));
    for (const actor of f.actors) {
      actor.leisureWalking = true;
      actor.route = [{ x: 480, y: 620 }];
    }
    if (sealed) f.scene.boxes.push({ left: 672, right: 700, top: 598, bottom: 642 });
    f.keys.add('ArrowRight');
    f.advance(2);
    const start = f.player.x;
    f.scene.handleKeyDown({ code: DEFAULT_KEYBINDS.dash });
    f.advance(1);
    f.keys.clear();
    assert.ok(f.player.dash);
    for (let i = 0; i < 20 && f.player.dash; i++) {
      f.advance(1);
      assert.ok(f.player.x >= f.player.previous.x);
      assert.ok(clearSegment(f.player.previous, f.player, f.player.radius, FLOOR, f.scene.boxes));
    }
    assert.ok(!f.player.dash);
    assert.ok(Math.abs(f.player.x - (sealed ? 654 : start + 116)) < .02, String(f.player.x));
    for (const actor of f.actors) assert.ok(gap(f.player, actor) >= 35 - 1e-8);
  }
});

test('Stage 3.5a a companion naturally pushing from behind joins a stalled front pair', () => {
  const f = fixture({ count: 2 });
  contestLine(f, 1, 1);
  const [, ally] = f.actors;
  move(ally, 685, 650);
  ally.route = [{ x: 1040, y: 650 }];
  ally.leisureWalking = true;
  const group = [f.player, ...f.actors];
  const start = group.map(point);
  f.advance(20, () => group.forEach((actor, i) => {
    for (const other of group.slice(i + 1)) assert.ok(frameGap(actor, other) >= -1e-8);
  }));
  group.forEach((actor, i) => assert.ok(Math.abs(actor.x - start[i].x - 255 * dt * 20 / 3) < 1e-8));
  assert.equal(ally.route.length, 1);
});

test('Stage 3.5a the rebindable dash also works without a player rig', async () => {
  const sceneUrl = new URL('../public/world/scenes/living-room.js', import.meta.url);
  const source = await readFile(sceneUrl, 'utf8');
  const catalogPath = source.match(/from '(\.\.\/catalog\.js)'/)?.[1];
  assert.ok(catalogPath);
  const { registerPlayerSkin } = await import(new URL(catalogPath, sceneUrl));
  registerPlayerSkin({ id: 'stage35a-test-standee', label: 'Test', idle: 'standee-idle', sit: 'standee-sit' });
  const f = fixture({ count: 2 });
  f.scene.syncShellState({ ...f.state, playerSkinId: 'stage35a-test-standee',
    keybinds: { ...DEFAULT_KEYBINDS, dash: 'KeyV' } });
  contestLine(f, 2);
  assert.equal(f.scene.playerSkin.id, 'stage35a-test-standee');
  assert.equal(f.scene.rigFor(f.player), undefined);
  f.advance(20);
  assert.equal(f.player.pushPose, 'brace');
  f.keys.clear();
  assert.equal(f.scene.handleKeyDown({ code: 'KeyV' }), true);
  f.advance(18);
  assert.ok(f.player.x < f.actors[1].x - 35);
  assert.equal(f.player.dash, null);
});
