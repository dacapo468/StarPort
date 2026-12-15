import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BedtimeClock, INITIAL_PENSIVE_CHANCE, bothFree, createCompanionMood, advanceCompanionMood, noteCompanionInteraction } from '../public/world/engine/companion-mood.js';
import { BOND_ACTION_LEVELS, BOND_DISCOVERIES, resolveBondBubble, sanitizeBondPack } from '../public/world/engine/bond-pack.js';
import { DEFAULT_KEYBINDS } from '../public/world/catalog.js';
import { Camera } from '../public/world/engine/camera.js';
import { resetMovement } from '../public/world/engine/movement.js';
import { DEFAULT_FURNITURE, FLOOR, PLAYER_RADIUS, PLAYER_SPAWN, furnitureBox, furnitureSlots, hasReachableHost, resolveRoomFurniture, FURNITURE_2D, localToRoom } from '../public/world/engine/room-geometry.js';
import { LivingRoomScene, ROOM_WIDTH, ROOM_HEIGHT } from '../public/world/scenes/living-room.js';
import { findPath, isWalkable } from '../public/world/engine/collision.js';
import { createHub } from '../src/server.mjs';

const dt = 1 / 60;
const near = (row, x, y = 620) => resetMovement(row, { x, y });
const levelByKey = { highFive: 2, syncMusic: 3, reversePat: 4, sofaInvite: 5, lateNightCare: 5 };
function fixture({ levels = [5], personality = 'gentle', motion = true, context = { moodRandom: () => .5 } } = {}) {
  const scene = new LivingRoomScene();
  const log = [], audio = [], keys = new Set();
  let music = false, active = true, epoch = 1;
  const residents = levels.map((_, i) => ({ id: 'actor' + i, companionId: 'role' + i, name: 'Partner ' + i,
    bondPack: { schemaVersion: 1, personality } }));
  const state = { roomId: 'test', mode: 'roam', residents, bonds: Object.fromEntries(levels.map((level, i) => ['role' + i, { level }])),
    keybinds: DEFAULT_KEYBINDS, status: () => null };
  scene.enter({ ...context, camera: new Camera(ROOM_WIDTH, ROOM_HEIGHT), keys, canvas: { dataset: {} }, assets: new Map(), rigs: new Map(),
    motion, feedbackEpoch: () => epoch, musicPlaying: () => music, bondClockActive: () => active,
    hooks: { resolve: (_name, _detail, value) => value, emit: (name, detail) => log.push({ name, ...detail }) }, effectSound: (name, details) => audio.push({ name, ...details }) });
  scene.syncShellState(state);
  scene.time = 2;
  scene.intimacyAt = scene.greetAt = scene.socialAt = Infinity;
  scene.boxes = [];
  const p = scene.player, [a, b] = scene.companions;
  near(p, 680);
  p.facing = -1;
  scene.companions.forEach((actor, i) => {
    near(actor, 620 - i * 150);
    actor.nextAction = actor.roomVisitAt = actor.sofaInviteAt = Infinity;
  });
  const discoveries = key => log.filter(row => row.discovery === key);
  const frames = count => { for (let i = 0; i < count; i++) scene.fixedUpdate(dt); };
  const until = predicate => {
    for (let i = 0; i < 300 && !predicate(); i++) frames(1);
    assert.ok(predicate());
  };
  return { scene, state, keys, p, a, b, log, audio, discoveries, frames, until,
    play: value => { music = value; }, activate: value => { active = value; }, epoch: value => { epoch = value; } };
}

test('initial moods use the random threshold and stagger time without counting unattended time', () => {
  const sooner = [INITIAL_PENSIVE_CHANCE, .25, .75];
  const later = [INITIAL_PENSIVE_CHANCE - .01, .5, .25];
  const idle = createCompanionMood(() => sooner.shift());
  const pensive = createCompanionMood(() => later.shift());
  assert.equal(idle.value, 'idle');
  assert.equal(pensive.value, 'pensive');
  assert.equal(idle.unattended, 0);
  assert.equal(pensive.unattended, 0);
  assert.equal(idle.next - idle.seconds, 225);
  assert.equal(pensive.next - pensive.seconds, 315);
  assert.equal(createCompanionMood(() => 0, { initial: 'idle' }).value, 'idle');
});

test('same-millisecond cold starts already have varied moods before the first update', t => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const patterns = new Set();
  let mixed = 0;
  for (let i = 0; i < 10; i++) {
    const { scene, state } = fixture({ levels: Array(12).fill(1), context: {} });
    assert.equal(scene.companions.length, 12);
    const values = scene.companions.map(actor => {
      assert.ok(actor.mood);
      assert.equal(actor.mood.unattended, 0);
      return scene.companionMood(actor);
    });
    if (values.includes('idle') && values.includes('pensive')) mixed++;
    patterns.add(values.join(','));
    const representative = scene.companions.find(actor => actor.mood.value === 'pensive');
    if (representative) {
      const mood = representative.mood;
      scene.pauseRoomBond();
      scene.syncShellState(state);
      assert.equal(representative.mood, mood);
      for (const status of ['running', 'asking', 'awaiting-approval']) {
        representative.status = { status };
        assert.equal(scene.companionMood(representative), 'busy');
      }
    }
  }
  assert.ok(mixed >= 5);
  assert.ok(patterns.size > 1);
});

test('entry greeting skips a nearby pensive partner in favor of an idle one', () => {
  const f = fixture({ levels: [5, 1], context: { moodRandom: () => 0 } });
  near(f.a, 625);
  near(f.b, 570);
  f.scene.greetAt = 0;
  f.scene.entryGreetingUntil = f.scene.time + 5;
  f.scene.stepEntryGreeting(f.scene.companions);
  assert.equal(f.a.interactionBeat ?? null, null);
  assert.equal(f.b.interactionBeat ?? null, null);
  f.b.mood.value = 'idle';
  f.scene.stepEntryGreeting(f.scene.companions);
  assert.equal(f.a.interactionBeat ?? null, null);
  assert.ok(f.b.interactionBeat);
});

test('three companion states, two player states and qualified active-time recovery', () => {
  for (const busy of [false, true]) for (const mood of ['idle', 'busy', 'pensive']) {
    assert.equal(bothFree(busy, mood), !busy && mood === 'idle');
  }
  const f = fixture({ personality: 'clingy' });
  assert.equal(f.scene.playerBusy, false);
  for (const status of [{ status: 'running' }, { status: 'queued' }, { editingFiles: true }, { status: 'asking' },
    { status: 'awaiting-approval' }]) {
    f.a.status = status;
    assert.equal(f.scene.companionMood(f.a), 'busy');
  }
  f.a.status = {};
  f.state.busyCompanionIds = new Set(['role0']);
  assert.equal(f.scene.companionMood(f.a), 'busy');
  f.frames(20);
  assert.equal(f.a.mood.unattended, 0);
  f.state.busyCompanionIds.clear();
  f.activate(false);
  f.frames(120);
  assert.equal(f.a.mood.unattended, 0);
  f.activate(true);
  f.a.mood.unattended = 599.98;
  f.frames(1);
  assert.equal(f.scene.companionMood(f.a), 'idle');
  f.frames(1);
  assert.equal(f.scene.companionMood(f.a), 'pensive');
  for (let i = 0; i < 5; i++) {
    f.scene.pat(f.a);
    assert.equal(f.scene.companionMood(f.a), i < 4 ? 'pensive' : 'idle');
    assert.ok(!f.a.intimacy);
  }
  assert.equal(f.a.mood.interactions, 0);
  f.a.mood.unattended = 4;
  f.scene.noteBondInteraction(f.a);
  assert.equal(f.a.mood.unattended, 0);

  const model = createCompanionMood(() => 0, { initial: 'idle' });
  assert.equal(advanceCompanionMood(model, 'clingy', 1200), 'idle');
  assert.equal(model.unattended, .05);
  for (let i = 0; i < 12_000; i++) advanceCompanionMood(model, 'clingy', .05);
  assert.equal(model.value, 'pensive');
  noteCompanionInteraction(model, 'clingy');
  assert.equal(model.interactions, 0);
});

test('energetic F and D resolve the pensive response before resetting the combo mood', () => {
  const f = fixture({ personality: 'energetic' });
  f.a.mood = createCompanionMood(() => .5, { initial: 'pensive' });
  f.scene.pat(f.a);
  assert.equal(f.a.reaction.text, '诶？哦！刚脑子突然卡壳了哈哈。');
  assert.equal(f.scene.companionMood(f.a), 'idle');
  assert.ok(!f.a.intimacy);
  f.a.mood.value = 'pensive';
  f.scene.tease(f.a, 'tease');
  assert.equal(f.scene.companionMood(f.a), 'idle');
  assert.equal(f.a.intimacy.name, 'tease');
  f.scene.tease(f.a, 'tease');
  assert.equal(f.a.intimacy.name, 'tease_playful_reply');
  f.scene.tease(f.a, 'tease');
  assert.deepEqual(f.scene.handTrain.members, [f.a]);
  assert.equal(f.audio[2].upset, false);
});

test('F retains every exact busy and pensive line and honors earned custom text', () => {
  const expected = {
    gentle: [['我在忙，不能陪你喔。', '嗯，收到加油啦。'], ['唔……刚才走神了。', '怎么啦？']],
    energetic: [['在忙啦！等会来找你！', '快收尾啦，稍等！'], ['诶？哦！刚脑子突然卡壳了哈哈。', '被你一拍，思绪都要飞走啦。']],
    tsundere: [['干活时别捣乱……', '好啦，知道了。'], ['干嘛突然摸过来……', '我没在发呆。']],
    cool: [['在忙呢。', '嗯，先别动我。'], ['……', '嗯....没事....']],
    chill: [['在忙喔。', '稳着呢，你也歇会儿？'], ['啊……刚想事去了。', '嗯？怎么了呀。']],
    clingy: [['等我忙完就去找你呀～', '在专心呢，待会儿再来找你。'], ['嗯……想安静待一会儿。', '摸摸头好像好一点了。']],
  };
  for (const [personality, [busy, pensive]] of Object.entries(expected)) {
    const f = fixture({ personality });
    f.a.status = { status: 'running' };
    f.a.route = [{ x: 360, y: 580 }];
    const route = f.a.route;
    for (const text of busy) {
      f.scene.pat(f.a);
      assert.equal(f.a.reaction.text, text);
      assert.equal(f.a.route, route);
      assert.ok(!f.a.intimacy);
    }
    assert.equal(f.log.some(row => row.name === 'companion:pat'), false);
    f.a.status = {};
    for (const text of pensive) {
      f.a.mood = createCompanionMood(() => .5, { initial: 'pensive' });
      f.scene.pat(f.a);
      assert.equal(f.a.reaction.text, text);
      assert.ok(!f.a.intimacy);
    }
  }
  const pack = sanitizeBondPack({ schemaVersion: 1, personality: 'gentle', stages: { 4: { bubbles: { busyPet: ['自定义'] } } } });
  assert.equal(resolveBondBubble(pack, 4, 'busyPet'), '自定义');
  assert.equal(resolveBondBubble(pack, 3, 'busyPet'), expected.gentle[0][0]);
});

test('D uses an upset combo while busy and instantly yields to a pending approval', () => {
  for (const [roll, retaliation] of [[.25, 'bull_charge'], [.75, 'sulking_turn']]) {
    const f = fixture({ personality: 'clingy' });
    f.scene.context.autonomousRandom = () => roll;
    f.a.status = { status: 'running', chatId: 'chat', runId: 'run' };
    for (let i = 0; i < 3; i++) f.scene.tease(f.a, 'tease');
    assert.equal(f.scene.lightChatShow.name, retaliation);
    assert.equal(f.audio[1].upset, true);
    f.a.status.status = 'asking';
    f.frames(1);
    assert.equal(f.scene.lightChatShow, null);
    f.scene.tease(f.a, 'tease');
    assert.equal(f.scene.lightChatShow, null);
    assert.equal(f.a.status.runId, 'run');
  }
});

test('only current work completions at Lv.2+ and safe standing distance get a high five', () => {
  const packet = { roomId: 'test', runId: 'run', chatId: 'chat' };
  for (const variant of ['close', 'approach', 'busy', 'seat', 'wall', 'locked', 'stale', 'wrongRoom', 'quiet']) {
    const f = fixture({ levels: [variant === 'locked' ? 1 : 2] });
    if (variant === 'approach') near(f.a, 532);
    if (variant === 'busy') f.scene.setPlayerBusy(true);
    if (variant === 'seat') f.p.seat = { item: { kind: 'lounge-sofa' }, slot: { exit: f.p } };
    if (variant === 'wall') f.scene.boxes = [{ left: 633, right: 660, top: 350, bottom: 750 }];
    if (variant === 'quiet') f.scene.setAmbiance('quiet');
    f.scene.receiveWorkCompletion(f.a, { ...packet, roomId: variant === 'wrongRoom' ? 'old' : 'test' }, variant === 'stale' ? 0 : 1);
    if (variant === 'approach') f.until(() => f.discoveries('highFive').length > 0);
    const paired = ['close', 'approach'].includes(variant);
    assert.equal(f.discoveries('highFive').length, Number(paired), variant);
    f.frames(12);
    assert.equal(f.audio.some(row => row.name === 'highFive'), paired, variant);
    assert.equal(f.a.reaction?.text != null, !['quiet', 'stale', 'wrongRoom'].includes(variant), variant);
  }
});

test('music supports solo, two and three listeners, including the player joining last and static effects', () => {
  for (const [late, motion] of [[false, true], [true, false]]) {
    const f = fixture({ levels: [3, 3], motion });
    const speaker = { id: 'speaker', kind: 'music-speaker', x: 700, y: 650 };
    f.scene.furniture.unshift(speaker);
    f.scene.roomBond.nextMusicRoute = Infinity;
    near(f.p, late ? 390 : 700, 530);
    near(f.a, 590, 620);
    near(f.b, late ? 820 : 1080, 650);
    f.play(true);
    f.frames(62);
    assert.equal(f.scene.roomBond.syncGroup.size, late ? 0 : 2);
    if (late) near(f.p, 700, 530);
    else near(f.b, 820, 650);
    f.frames(62);
    assert.equal(f.scene.roomBond.syncGroup.size, 3);
    assert.equal(f.scene.roomBond.musicFlash.pairs.length, late ? 2 : 1);
    const phase = f.scene.roomBond.musicPhase(f.p);
    assert.equal(f.scene.roomBond.musicPhase(f.a), phase);
    assert.equal(f.scene.roomBond.musicPhase(f.b), phase);
    f.scene.setPlayerBusy(true);
    assert.equal(f.scene.roomBond.musicPhase(f.p), null);
    assert.ok(f.scene.roomBond.musicPhase(f.a) !== null);
    f.scene.tease(f.a, 'tease');
    assert.equal(f.scene.roomBond.musicPhase(f.a), null);
    f.b.mood.value = 'pensive';
    f.frames(1);
    assert.equal(f.scene.roomBond.musicPhase(f.b), null);
    f.play(false);
    f.frames(1);
    assert.equal(f.scene.roomBond.listening.size, 0);
    assert.equal(f.scene.roomBond.musicFlash, null);
  }
});

test('retired window and poke visits cannot claim a partner', () => {
  const f = fixture({ levels: [5] });
  for (const key of ['windowView','companionPoke']) assert.equal(f.scene.roomBond.startVisit(f.a, key), false);
});

test('reverse pat opens a single-partner three-second F window, while poke has no follow-up window', () => {
  for (const variant of ['immediate', 'expired', 'busy']) {
    const f = fixture({ levels: [4] });
    const key = variant === 'poke' ? 'companionPoke' : 'reversePat';
    if (variant === 'busy') f.scene.setPlayerBusy(true);
    f.scene.roomBond.startVisit(f.a, key);
    if (variant === 'busy') {
      f.frames(100);
      assert.equal(f.discoveries(key).length, 0);
      continue;
    }
    f.until(() => variant === 'poke' ? f.scene.roomBond.visit?.arrived : f.discoveries(key).length === 1);
    if (variant === 'poke') assert.equal(f.discoveries('companionPoke').length, 0);
    if (variant === 'expired') f.frames(181);
    if (variant === 'immediate') {
      assert.ok(f.scene.roomBond.reply.until > f.scene.time);
      f.p.facing = Math.sign(f.p.x - f.a.x);
      f.scene.interactionHeading = { x: f.p.facing, y: 0 };
      assert.equal(f.scene.getActionTarget('interact'), f.a);
    }
    f.scene.pat(f.a);
    assert.equal(f.a.intimacy?.name === 'tietie_walk', variant === 'immediate', variant);
    assert.equal(f.scene.roomBond.reply, null);
  }
});

test('sofa invite highlights only a reachable adjacent seat with two idle participants', () => {
  for (const variant of ['open', 'occupied', 'playerBusy', 'pensive']) {
    const f = fixture({ levels: [5, 5] });
    const sofa = f.scene.furniture.find(item => item.kind === 'lounge-sofa');
    const [slot, other] = furnitureSlots(sofa);
    near(f.a, slot.seat.x, slot.seat.y);
    f.a.seat = { item: sofa, slot };
    near(f.p, other.exit.x + 100, other.exit.y);
    if (variant === 'occupied') f.b.pendingSeat = { item: sofa, slot: other };
    if (variant === 'playerBusy') f.scene.setPlayerBusy(true);
    if (variant === 'pensive') f.a.mood = createCompanionMood(() => .5, { initial: 'pensive' });
    f.a.sofaInviteAt = 0;
    f.scene.roomBond.inviteToSofa();
    assert.equal(f.scene.roomBond.sofa?.slot.slotIndex ?? null, variant === 'open' ? other.slotIndex : null);
  }
});

test('bedtime checks seven hours, drops hidden hours, and imposes real 30-minute cooldown', () => {
  for (const hour of [22, 23, 0, 1, 2, 3, 4, 5, 21]) {
    for (const source of ['real', 'custom', 'manual', 'preview']) {
      const clock = new BedtimeClock();
      const env = { source, minute: hour * 60, dayIndex: 2 };
      assert.equal(clock.check({ ...env, minute: hour ? env.minute - .2 : 1439.8, dayIndex: hour ? 2 : 1 }, 1), null);
      const expected = ['real', 'custom'].includes(source) && (hour >= 22 || hour <= 4) ? hour : null;
      assert.equal(clock.check(env, 10), expected);
      assert.equal(clock.check(env, 15), null);
      clock.suspend();
      assert.equal(clock.check({ ...env, minute: env.minute + .15 }, 20), null);
    }
  }
  const clock = new BedtimeClock();
  const at = (minute, now) => clock.check({ source: 'custom', minute }, now);
  at(1319.8, 0);
  assert.equal(at(1320, 1), 22);
  clock.played(1);
  at(1379.8, 1_799_999);
  assert.equal(at(1380, 1_800_000), null);
  at(1439.8, 1_800_001);
  assert.equal(at(0, 1_800_002), 0);
});

test('bedtime skips pensive or busy Lv.5 partners, then pats even when the player is busy', () => {
  for (const skip of [false, true]) {
    const f = fixture({ levels: [5, 5] });
    near(f.b, 785, 628);
    f.a.mood = createCompanionMood(() => .5, { initial: 'pensive' });
    if (skip) f.b.status = { status: 'queued', chatId: 'chat' };
    f.scene.setPlayerBusy(true);
    f.scene.environment = { source: 'real', minute: 1319.95 };
    f.frames(1);
    f.scene.environment.minute = 1320;
    f.frames(1);
    if (skip) {
      assert.equal(f.scene.roomBond.visit, null);
      assert.equal(f.scene.roomBond.bedtime.lastReminder, -Infinity);
      f.b.status = {};
      f.frames(90);
      assert.equal(f.discoveries('lateNightCare').length, 0);
    } else {
      f.until(() => f.discoveries('lateNightCare').length === 1);
      assert.equal(f.scene.roomBond.visit.actor, f.b);
      assert.equal(f.b.reaction.text, '加油，忙完了就早点休息喔');
      assert.equal(f.b.bondGesture.name, 'reach');
    }
  }
});

test('six Little Planet discoveries retain their level gates and persist through the production ledger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-47-ledger-'));
  const hub = createHub({ dataDir: dir, port: 0, mobilePort: 0 });
  try {
    const role = hub.workflows.createCompanion({ name: 'QA', provider: 'codex' }, { id: 'world47_qa' }).id;
    const base='http://127.0.0.1:'+await hub.listen();
    const placed=await fetch(base+'/api/world/default-roster',{
      method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},
      body:JSON.stringify({companionId:role}),
    });
    assert.equal(placed.status,200);
    for (const [key, level] of Object.entries(levelByKey)) {
      assert.equal(BOND_ACTION_LEVELS[key], level);
      assert.ok(BOND_DISCOVERIES[key]);
      assert.equal(hub.intimacy.discover({ companionId: role, action: key }).reason, 'level_locked');
    }
    hub.intimacy.ensureTx(role, new Date().toISOString());
    hub.intimacy.db.prepare('UPDATE companion_bonds SET points=100000,level=5 WHERE companion_id=?').run(role);
    for (const key of Object.keys(levelByKey)) {
      assert.ok(hub.intimacy.discover({ companionId: role, action: key }).inserted);
      assert.equal(hub.intimacy.discover({ companionId: role, action: key }).inserted, false);
    }
    assert.deepEqual(hub.intimacy.summary(role).discoveries, Object.keys(levelByKey).sort());
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

function musicFixture(options) {
  const f = fixture({ levels: [5, 5], ...options });
  f.scene.furniture.unshift({ id: 'sync-speaker', kind: 'music-speaker', x: 700, y: 650 });
  near(f.p, 710, 545);
  near(f.a, 630, 553);
  near(f.b, 805, 585);
  f.play(true);
  f.until(() => f.scene.roomBond.syncGroup.size === 3);
  return f;
}

test('sync listeners retain their positions, moods and phase across leisure, social and bond deadlines', () => {
  const f = musicFixture();
  const { scene, a, b } = f;
  const room = scene.roomBond;
  scene.setAmbiance('lively');
  scene.socialAt = scene.intimacyAt = scene.time;
  for (const actor of [a, b]) {
    actor.nextAction = actor.intimacyAt = actor.bondInviteAt = actor.roomVisitAt = actor.sofaInviteAt = scene.time;
    actor.mood.seconds = actor.mood.next - dt / 2;
    assert.equal(scene.socialAvailable(actor), false);
    assert.equal(scene.triggerIntimacyAction(actor, 'hug'), false);
    assert.equal(room.startVisit(actor, 'reversePat'), false);
  }
  const positions = [a, b].map(({ x, y }) => ({ x, y }));
  const phase = room.musicPhase(a);
  f.frames(60 * 48);
  assert.equal(room.syncGroup.size, 3);
  assert.deepEqual([a, b].map(({ x, y }) => ({ x, y })), positions);
  for (const actor of [a, b]) {
    assert.equal(actor.mood.value, 'idle');
    assert.equal(actor.mood.seconds, actor.mood.next - dt / 2);
    assert.ok(!actor.social && !actor.intimacy);
    assert.ok(Math.abs(room.musicPhase(actor) - (phase + 48 * 5)) < 1e-8);
  }
});

for (const action of ['walk', 'KeyF', 'KeyD', 'busy', 'chat', 'overlay']) {
  test('leaving sync by ' + action + ' continues unbroken solo listening for the other partner', () => {
    const { scene, a, b, p, keys, frames, activate } = musicFixture();
    const room = scene.roomBond;
    const entry = room.listening.get(b);
    const phase = room.musicPhase(b);
    const started = scene.time;
    const anchor = { x: b.x, y: b.y };
    b.nextAction = scene.time;
    if (action === 'walk') keys.add('ArrowUp');
    else if (action === 'busy') scene.setPlayerBusy(true);
    else if (action === 'chat') scene.lightChatFocus = a;
    else if (action === 'overlay') {
      activate(false);
      scene.pauseRoomBond();
    }
    else {
      scene.context.interact = actor => scene.pat(actor);
      assert.equal(scene.getActionTarget(action === 'KeyF' ? 'interact' : 'secondary'), a);
      assert.equal(scene.handleKeyDown({ code: action }), true);
      assert.equal(room.listening.has(a), false);
      if (action === 'KeyD') assert.equal(a.intimacy?.gesture, 'music-flinch');
    }
    frames(1);
    assert.equal(room.isSyncListening(p), false);
    assert.equal(room.listening.has(p), false);
    assert.equal(room.listening.get(b), entry);
    assert.ok(entry.holdUntil - scene.time >= scene.profile.leisure[0] - dt);
    assert.ok(Math.abs(room.musicPhase(b) - (phase + (scene.time - started) * 5)) < 1e-9);
    frames(60);
    assert.deepEqual({ x: b.x, y: b.y }, anchor);
    assert.ok(room.musicPhase(b) !== null);
  });
}

test('music pause releases the group, and a new work task releases only the assigned listener', () => {
  const f = musicFixture();
  const { scene, a, b } = f;
  const room = scene.roomBond;
  a.status = { status: 'running', chatId: 'new-task' };
  f.frames(1);
  assert.equal(a.activity.type, 'running');
  assert.equal(room.listening.has(a), false);
  assert.equal(room.isSyncListening(b), true);
  f.play(false);
  f.frames(1);
  assert.equal(room.syncGroup.size, 0);
  assert.equal(room.listening.size, 0);
  assert.equal(room.musicPhase(b), null);
});

test('the recruited music walker is protected between arrival and joining the sync group', () => {
  const f = fixture({ levels: [3] });
  const { scene, a, p, play, until, frames } = f;
  const room = scene.roomBond;
  scene.furniture.unshift({ id: 'sync-speaker', kind: 'music-speaker', x: 700, y: 650 });
  near(p, 700, 530);
  near(a, 980, 635);
  play(true);
  until(() => room.musicWalker === a && !a.route.length);
  a.nextAction = scene.time;
  frames(1);
  assert.equal(room.isSyncListening(a), false);
  assert.equal(room.holdsListener(a), true);
  const anchor = { x: a.x, y: a.y };
  until(() => room.isSyncListening(a));
  assert.deepEqual({ x: a.x, y: a.y }, anchor);
});

test('room bond clocks roll independently at cold start, mode changes and new arrivals', () => {
  let random = () => .5;
  const f = fixture({ levels: [5, 5], context: { moodRandom: () => .5, autonomousRandom: () => random() } });
  const { scene, a, b, state } = f;
  const rolls = [.2, .3, .8, .9][Symbol.iterator]();
  random = () => rolls.next().value;
  scene.roomBond.scheduleCompanion(a);
  scene.roomBond.scheduleCompanion(b);
  assert.deepEqual([a.roomVisitAt, a.sofaInviteAt, b.roomVisitAt, b.sofaInviteAt], [29, 8, 110, 20]);
  a.resident.bondPack.personality = 'clingy';
  b.resident.bondPack.personality = 'cool';
  random = () => .5;
  scene.setAmbiance('quiet');
  assert.deepEqual([a.roomVisitAt, a.sofaInviteAt, b.roomVisitAt, b.sofaInviteAt], Array(4).fill(Infinity));
  scene.setAmbiance('lively');
  assert.ok(a.roomVisitAt < scene.time + 20 && b.roomVisitAt > scene.time + 20);
  assert.ok(a.sofaInviteAt < scene.time + 6 && b.sofaInviteAt > scene.time + 6);
  const existing = b.roomVisitAt;
  scene.syncShellState({ ...state, residents: [...state.residents, { id: 'arrived', companionId: 'arrived' }] });
  const newcomer = scene.companions.find(actor => actor.id === 'arrived');
  assert.equal(b.roomVisitAt, existing);
  assert.equal(newcomer.roomVisitAt, scene.time + 20);
  assert.equal(newcomer.sofaInviteAt, scene.time + 6);
  assert.equal(newcomer.intimacyAt, scene.time + 10);
  assert.equal(newcomer.bondInviteAt, scene.time + 34);
});

test('reverse pat and sofa invite consume only the acting companion clock', () => {
  for (const mode of ['daily', 'lively']) {
    for (const [personality, multiplier] of [['clingy', .8], ['cool', 1.25]]) {
      const opts = { levels: [5, 5], personality, context: { moodRandom: () => .5, autonomousRandom: () => .5 } };
      const visit = fixture(opts);
      visit.scene.setAmbiance(mode);
      visit.a.roomVisitAt = visit.scene.time;
      visit.b.roomVisitAt = visit.scene.time + 1;
      visit.scene.roomBond.step(dt);
      const [min, max] = visit.scene.profile.visit;
      assert.equal(visit.scene.roomBond.visit?.actor, visit.a);
      assert.equal(visit.scene.roomBond.visit.key, 'reversePat');
      assert.equal(visit.a.roomVisitAt, visit.scene.time + (min + max) / 2 * multiplier);
      assert.equal(visit.b.roomVisitAt, visit.scene.time + 1);
      assert.equal(visit.scene.roomBond.nextCasualAt, visit.scene.time + 8);

      const sofa = fixture(opts);
      sofa.scene.setAmbiance(mode);
      const item = sofa.scene.furniture.find(row => row.kind === 'lounge-sofa');
      const [slot, open] = furnitureSlots(item);
      near(sofa.a, slot.seat.x, slot.seat.y);
      sofa.a.seat = { item, slot };
      near(sofa.p, open.exit.x + 100, open.exit.y);
      sofa.a.sofaInviteAt = sofa.scene.time;
      sofa.b.sofaInviteAt = sofa.scene.time + 1;
      sofa.scene.roomBond.inviteToSofa();
      const [soon, late] = sofa.scene.profile.sofa;
      assert.equal(sofa.scene.roomBond.sofa?.actor, sofa.a);
      assert.equal(sofa.a.sofaInviteAt, sofa.scene.time + (soon + late) / 2 * multiplier);
      assert.equal(sofa.b.sofaInviteAt, sofa.scene.time + 1);
    }
  }
});

test('the player can still push a direct listener away while the other companion keeps listening', () => {
  const { scene, a, b, keys, frames } = musicFixture();
  const room = scene.roomBond;
  const entry = room.listening.get(b);
  const x = a.x;
  keys.add('ArrowLeft');
  frames(100);
  assert.ok(a.x < x - 40);
  assert.equal(room.isSyncListening(a), false);
  assert.equal(room.listening.has(a), false);
  assert.equal(room.listening.get(b), entry);
  assert.ok(room.musicPhase(b) !== null);
});

test('F again brings the player to the same embrace gap, swapping sides or nudging the anchor when blocked', () => {
  for (const variant of ['clear', 'swap', 'adjust', 'input', 'timeout', 'pounce']) {
    const f = fixture({ levels: [4, 1] });
    const { scene, p, a, b } = f;
    near(p, 680, 575);
    near(a, 768, 575);
    near(b, 925, 530);
    p.facing = p.visualFacing = 1;
    if (variant === 'swap') near(b, 714, 554);
    if (variant === 'adjust') {
      near(p, 699, 615);
      scene.boxes = [{ left: 655, right: 711, top: 530, bottom: 573 },
        { left: 810, right: 860, top: 520, bottom: 640 }];
    }
    const origin = { x: a.x, y: a.y };
    if (variant === 'pounce') {
      assert.ok(scene.triggerIntimacyAction(a, 'tietie'));
      f.until(() => scene.invitationFor(a) === 'tietie');
      scene.handleKeyDown({code: 'KeyF'});
    }
    else {
      scene.pat(a);
      scene.pat(a);
      assert.equal(a.intimacy?.name, 'tietie_walk', variant);
    }
    if (variant === 'input' || variant === 'timeout') {
      if (variant === 'input') f.keys.add(f.state.keybinds.left);
      else scene.boxes.push({ left: 707, right: 723, top: 540, bottom: 610 });
      f.frames(variant === 'input' ? 1 : 113);
      assert.equal(a.intimacy, null);
      assert.equal(f.discoveries('tietie').length, 0);
      continue;
    }
    for (let i = 0; i < 180 && a.intimacy?.name !== 'tietie'; i++) {
      f.frames(1);
      for (const actor of [p, a]) assert.ok(isWalkable(actor, actor.radius, FLOOR, scene.boxes), variant);
    }
    assert.equal(a.intimacy?.name, 'tietie', variant);
    assert.equal(Math.abs(p.x - a.x), Math.max(54, p.radius + a.radius + 5), variant);
    assert.equal(p.y - a.y, 6, variant);
    assert.equal(p.facing, -a.facing);
    if (variant === 'adjust') assert.notEqual(a.x, origin.x);
    else if (variant !== 'pounce') assert.deepEqual({ x: a.x, y: a.y }, origin);
    assert.equal(Math.sign(p.x - a.x), variant === 'swap' ? 1 : -1, variant);
  }
});

test('player sway keeps its phase through a passive nudge and stops on distance or input', () => {
  for (const variant of ['nudge', 'out', 'move', 'click', 'jump', 'dash', 'F', 'D', 'E']) {
    const { scene, p, frames, keys, state } = musicFixture();
    const room = scene.roomBond, entry = room.listening.get(p);
    scene.context.interact = () => {};
    assert.ok(entry && room.musicPhase(p) != null);
    if (variant === 'nudge') {
      p.x += 12;
      p.vx = 24;
      p.nudgeYield = { target: { x: p.x + 5, y: p.y }, remainingTime: .15, speed: 80 };
    }
    if (variant === 'out') p.x += 174;
    if (variant === 'move') keys.add(state.keybinds.right);
    if (variant === 'click') scene.walkTo({ x: p.x + 100, y: p.y });
    if (variant === 'jump') scene.handleKeyDown({ code: state.keybinds.jump });
    if (variant === 'dash') scene.handleKeyDown({ code: state.keybinds.dash });
    if (variant === 'F') scene.handleKeyDown({ code: state.keybinds.interact });
    if (variant === 'D') scene.handleKeyDown({ code: state.keybinds.secondary });
    if (variant === 'E') scene.handleKeyDown({ code: state.keybinds.furniture });
    frames(1);
    assert.equal(room.listening.get(p), variant === 'nudge' ? entry : undefined, variant);
    if (variant === 'nudge') assert.equal(entry.anchor.x, p.x);
  }
});

test('ordinary roaming takes a detour when a player starts swaying across its route', () => {
  const { scene, p, a } = musicFixture();
  near(a, p.x - 95, p.y);
  const goal = { x: p.x + 95, y: p.y };
  a.route = [goal];
  a.leisureWalking = true;
  scene.stepRoute(a, 120, dt);
  assert.notEqual(a.route[0], goal);
  assert.deepEqual(a.route.at(-1), goal);
  assert.notEqual(a.route[0].y, p.y);
});

test('the default observation area is open and existing saved coordinates survive', () => {
  const items = DEFAULT_FURNITURE;
  const boxes = items.map(furnitureBox).filter(Boolean);
  assert.ok(hasReachableHost(items));
  for (const x of [561, 605, 687, 770, 813]) for (const y of [342, 387, 422]) {
    const target = { x, y };
    assert.ok(isWalkable(target, PLAYER_RADIUS, FLOOR, boxes));
    assert.deepEqual(findPath(PLAYER_SPAWN, target, PLAYER_RADIUS, FLOOR, boxes).at(-1), target);
  }
  const speaker = items.find(item => item.kind === 'music-speaker');
  for (const offset of FURNITURE_2D['music-speaker'].interaction) {
    const target = localToRoom(speaker, offset);
    assert.deepEqual(findPath(PLAYER_SPAWN, target, PLAYER_RADIUS, FLOOR, boxes).at(-1), target);
  }
  for (const [i, box] of boxes.entries()) {
    assert.ok(isWalkable({ x: box.left, y: box.top }, 0, FLOOR, []));
    assert.ok(isWalkable({ x: box.right, y: box.bottom }, 0, FLOOR, []));
    for (const other of boxes.slice(i + 1)) {
      assert.ok(box.left >= other.right || box.right <= other.left || box.top >= other.bottom || box.bottom <= other.top);
    }
  }
  const saved = [{ ...items.find(item => item.kind === 'lounge-sofa'), x: 785, y: 440 }];
  assert.equal(resolveRoomFurniture({ version: 2, items: saved }).items, saved);
  const oldSave = resolveRoomFurniture({ positions: { lounge_sofa: saved[0] } }).items;
  assert.equal(oldSave.find(item => item.id === 'lounge_sofa').x, 785);
  for (const legacy of [oldSave, resolveRoomFurniture({ positions: {} }).items]) {
    assert.equal(legacy.find(item => item.id === 'collab_whiteboard').x, 544);
    assert.equal(legacy.find(item => item.id === 'bookshelf').x, 132);
  }
});

test('a hand train remains linked at the window', () => {
  const f = fixture({ levels: [4] });
  near(f.p, 680, 372);
  near(f.a, 742, 372);
  f.scene.handTrain.join(f.a);
  f.frames(80);
  assert.ok(f.scene.handTrain.has(f.a));
  assert.ok(!f.scene.roomBond.visit);
});

