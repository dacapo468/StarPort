import test from 'node:test';
import assert from 'node:assert/strict';
import { createArenaCombat, STEP } from '../public/world/arena/combat.js';
import { ARENA_W, ARENA_H, COLUMNS, slide, isWalkable, findNearestWalkable, separate } from '../public/world/arena/physics.js';
import { createArenaPools } from '../public/world/arena/pools.js';
import { arenaControls } from '../public/world/arena/controls.js';
import { arenaRoster, arenaLine } from '../public/world/arena/roster.js';
import { arenaCamera } from '../public/world/arena/view.js';

const advance = (combat, ticks) => { for (let i = 0; i < ticks; i++) combat.step(); };
const close = combat => {
  Object.assign(combat.player, { x: 690, y: 375 });
  Object.assign(combat.rival, { x: 760, y: 375 });
};
const shot = (combat, options = {}) => combat.pools.shots.take({ x: combat.player.x, y: combat.player.y,
  dx: 1, dy: 0, speed: 20_000, radius: 4, wait: 0, life: 1, damage: 10,
  attackId: 1, owner: combat.player, ...options });

test('arena sweeps boundaries, diagonal pillar corners and overlap separation', () => {
  const actor = { x: 370, y: 173 };
  assert.equal(slide(actor, 700, 420), true);
  assert.ok(isWalkable(actor.x, actor.y));
  assert.ok(actor.x < COLUMNS[0].x || actor.y < COLUMNS[0].y);
  slide(actor, -10_000, -10_000);
  assert.ok(isWalkable(actor.x, actor.y));
  assert.ok(actor.x < 25 && actor.y < 25);
  const [a, b] = [{ x: 436, y: 280 }, { x: 436, y: 280 }];
  for (let i = 0; i < 25; i++) separate(a, b);
  assert.ok(a.x < b.x);
  assert.ok(isWalkable(a.x, a.y) && isWalkable(b.x, b.y));
  for (const p of [[-800, -2], [499, 266], [890, 475], [9999, 9999]]) {
    const point = findNearestWalkable(...p);
    assert.ok(isWalkable(point.x, point.y));
  }
});

test('projectile sweeps earliest contact and never hits through a pillar', () => {
  const combat = createArenaCombat();
  Object.assign(combat.player, { x: 390, y: 285 });
  Object.assign(combat.rival, { x: 610, y: 285 });
  shot(combat);
  combat.step();
  assert.equal(combat.pools.shots.active, 0);
  assert.equal(combat.actionsHit, 0);
  close(combat);
  shot(combat);
  combat.step();
  assert.equal(combat.actionsHit, 1);
});

test('hitstop decrements before gating and a buffered attack survives the stop', () => {
  const combat = createArenaCombat();
  close(combat);
  shot(combat, { stop: .055 });
  combat.step();
  assert.equal(combat.hitstop, .055);
  combat.press('attack');
  advance(combat, 3);
  assert.ok(combat.hitstop < STEP && combat.hitstop > 0);
  assert.equal(combat.player.intent, null);
  combat.step();
  assert.equal(combat.hitstop, 0);
  assert.equal(combat.player.intent.action, 'attack');
  advance(combat, 30);
  assert.equal(combat.rival.stun, 0);
  assert.equal(combat.rival.guard, 0);
});

test('continuous beam allows one perfect dodge or hit per attack and stops at cover', () => {
  const events = [];
  const combat = createArenaCombat({ opponent: 'claude', emit: event => events.push(event) });
  close(combat);
  combat.press('dodge');
  const beam = () => combat.pools.zones.take({ type: 'beam', owner: combat.rival,
    x: 760, y: 375, dx: -1, dy: 0, length: 1000, radius: 42, wait: 0, life: .8,
    phase: 'warn', style: 'page', damage: 25, attackId: 900 });
  beam();
  advance(combat, 51);
  assert.equal(events.filter(event => event.category === 'dodge').length, 1);
  assert.equal(combat.player.hp, combat.player.maxHp);
  assert.equal(combat.player.dash, 0);
  assert.equal(combat.player.dashCooldown, 0);
  close(combat);
  beam();
  advance(combat, 45);
  assert.equal(combat.player.maxHp - combat.player.hp, 25);
  assert.equal(combat.player.guard, 0);
  Object.assign(combat.rival, { x: 390, y: 285 });
  Object.assign(combat.player, { x: 610, y: 285 });
  const cover = beam();
  Object.assign(cover, { x: 390, y: 285, dx: 1, length: 70 });
  combat.step();
  assert.equal(cover.length, 70);
  assert.equal(combat.player.maxHp - combat.player.hp, 25);
});

test('official signature skills and generic custom fallback are selected by identity', () => {
  const variants = [
    ['default_deepseek', 'deepseek', 'wave', 'water'],
    ['default_claude', 'claude', 'beam', 'shield'],
    ['default_chatgpt', 'chatgpt', 'charge', 'arc'],
    ['default_gemini', 'gemini', 'blink', 'star'],
    ['c_custom_skin', 'generic', 'ring', 'spark'],
  ];
  for (const [id, type, ultimate, small] of variants) {
    const profile = arenaRoster({ id, officialIdentity: 'deepseek', personality: 'clingy', appearance2d: 'xiaofeiyu' });
    assert.equal(profile.type, type);
    assert.notEqual(arenaLine(profile, 2, 'invite'), arenaLine(profile, 3, 'invite'));
    const combat = createArenaCombat({ opponent: type, rng: () => 0 });
    close(combat);
    const smallVisible = () => small === 'shield' ? combat.rival.shield > 0 :
      [...combat.pools.shots.items, ...combat.pools.zones.items].some(row =>
        row.active && (row.style === small || row.type === small));
    for (let i = 0; i < 150 && !smallVisible(); i++) combat.step();
    assert.ok(smallVisible(), type);
    combat.rival.energy = 100;
    let mark;
    for (let i = 0; i < 200 && !mark; i++) {
      combat.step();
      mark = combat.pools.zones.items.find(item => item.active && item.type === ultimate);
    }
    assert.ok(mark, ultimate);
    if (ultimate === 'blink') {
      const { x, y } = mark;
      assert.ok(isWalkable(x, y));
      while (mark.phase === 'warn') combat.step();
      assert.equal(combat.rival.x, x);
      assert.equal(combat.rival.y, y);
    }
  }
  assert.equal(arenaRoster({ id: 'default_deepseek' }).type, 'deepseek');
  assert.equal(arenaRoster({ officialIdentity: 'codex' }).type, 'chatgpt');
});

test('reduced motion preserves an identical fight, simultaneous KO and a 180s timeout', () => {
  const seeded = () => { let state = 77; return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32); };
  const run = motion => {
    const combat = createArenaCombat({ motion, opponent: 'gemini', rng: seeded() });
    close(combat);
    for (let i = 0; i < 3300; i++) {
      if (i % 13 === 0) combat.press('attack');
      if (i % 38 === 0) combat.press('skill');
      if (i % 66 === 0) combat.press('ultimate');
      if (i % 137 === 0) combat.press('dash');
      combat.step({ x: Math.sign(combat.rival.x - combat.player.x), y: Math.sign(combat.rival.y - combat.player.y) });
    }
    return [combat.player, combat.rival, combat.actionsHit, combat.hitstop, combat.outcome];
  };
  assert.deepEqual(run(false), run(true));
  const tie = createArenaCombat();
  close(tie);
  tie.player.hp = tie.rival.hp = 1;
  shot(tie);
  shot(tie, { x: tie.rival.x, dx: -1, owner: tie.rival, attackId: 2 });
  tie.step();
  assert.equal(tie.outcome, 'draw');
  const timeout = createArenaCombat();
  timeout.player.guard = 300;
  timeout.rival.guard = 300;
  timeout.rival.hp--;
  advance(timeout, 10800);
  assert.equal(timeout.activePlayMs, 180_000);
  assert.equal(timeout.outcome, 'win');
});

test('pools stay independent, recycle oldest decoration and clear reuse state', () => {
  const pools = createArenaPools();
  const target = {};
  for (let i = 0; i < 600; i++) {
    const projectile = pools.shots.take({ owner: target, damage: 3, attackId: i });
    assert.ok(projectile);
    projectile.hitTargets.add(target);
    pools.shots.release(projectile);
    assert.deepEqual(projectile, { active: false, order: 0, hitTargets: new Set() });
  }
  for (let i = 0; i < 64; i++) assert.ok(pools.shots.take({ attackId: i }));
  assert.equal(pools.shots.take({}), null);
  const marker = pools.zones.take({ owner: target });
  for (let i = 0; i < 200; i++) pools.particles.take({ i });
  assert.equal(pools.particles.active, 160);
  assert.equal(Math.min(...pools.particles.items.map(item => item.i)), 40);
  assert.equal(marker.owner, target);
  assert.equal(pools.shots.active, 64);
  for (const pool of Object.values(pools)) {
    pool.reset();
    assert.equal(pool.active, 0);
  }
});

test('room keys win conflicts and the camera keeps the field inside touch clearance', () => {
  const { map, labels } = arenaControls({ forward: 'KeyJ', back: 'KeyU', left: 'KeyI', right: 'KeyK',
    jump: 'KeyZ', dash: 'ShiftRight' });
  assert.equal(map.get('KeyJ'), 'up');
  assert.equal(map.get('KeyU'), 'down');
  assert.equal(map.get('KeyK'), 'right');
  assert.equal(map.get('ShiftRight'), 'dash');
  assert.equal(map.has('Escape') || map.has('Tab'), false);
  assert.ok(Object.values(labels).every(values => values.length));
  assert.ok([...map.values()].includes('attack'));
  const defaults = arenaControls();
  assert.equal(defaults.map.get('KeyC'), 'jump');
  assert.equal(defaults.map.has('Space'), false);
  assert.deepEqual(defaults.labels.jump, ['C']);
  const customJump = arenaControls({ jump: 'Space' });
  assert.equal(customJump.map.get('Space'), 'jump');
  assert.equal(customJump.map.get('KeyC'), 'ultimate');
  assert.deepEqual(customJump.labels.jump, ['空格']);
  for (const [width, height] of [[390, 600], [414, 780], [414, 400]]) {
    const { x, y, scale, toWorld } = arenaCamera(width, height, true);
    assert.ok(x > 0 && y > 0 && x + ARENA_W * scale < width && y + ARENA_H * scale < height - 70);
    assert.ok(Math.abs(toWorld({ x: x + ARENA_W * scale, y }).x - ARENA_W) < 1e-8);
  }
});

test('all five rivals take a swept route around the left cover and land an attack', () => {
  for (const type of ['deepseek', 'claude', 'chatgpt', 'gemini', 'generic']) {
    const combat = createArenaCombat({ opponent: type, rng: () => 0 });
    for (let i = 0; i < 7; i++) combat.step({ x: -1 });
    for (let i = 0; i < 23; i++) combat.step({ y: -1 });
    assert.ok(Math.hypot(combat.player.x - 351, combat.player.y - 318) < 1);
    const hp = combat.player.hp;
    for (let step = 0; step < 540 && combat.player.hp === hp; step++) {
      combat.step();
      assert.ok(isWalkable(combat.rival.x, combat.rival.y), type);
    }
    assert.ok(combat.player.hp < hp, type);
    assert.ok((combat.rival.x < COLUMNS[0].x || combat.rival.y > COLUMNS[0].y + COLUMNS[0].h + 24) && combat.ticks < 570, type);
  }
});

test('an empty dash is worth zero and six independent beams earn six interactions', () => {
  const empty = createArenaCombat();
  empty.press('dodge');
  advance(empty, 48);
  assert.equal(empty.actionsHit, 0);
  const combat = createArenaCombat({ rng: () => 0 });
  for (let i = 1; i <= 6; i++) {
    Object.assign(combat.player, { x: 680, y: 375, guard: 0, stun: 0 });
    Object.assign(combat.rival, { x: 900, y: 375, stun: 2, intent: null });
    combat.press('dodge');
    combat.pools.zones.take({ type: 'beam', owner: combat.rival, x: 950, y: 375, dx: -1, dy: 0,
      length: 360, radius: 42, wait: 0, life: .28, phase: 'fire', style: 'page', damage: 10, attackId: i });
    advance(combat, 48);
    assert.equal(combat.actionsHit, i);
  }
});

test('Claude beam warning and emission share the endpoint at the pillar face', () => {
  const combat = createArenaCombat({ opponent: 'claude', rng: () => 0 });
  Object.assign(combat.rival, { x: 625, y: 285, energy: 100 });
  Object.assign(combat.player, { x: 579, y: 285 });
  advance(combat, 75);
  const beam = combat.pools.zones.items.find(row => row.active && row.type === 'beam');
  assert.equal(beam.phase, 'warn');
  assert.equal(beam.length, 89);
  Object.assign(combat.player, { x: 398, y: 285 });
  advance(combat, 40);
  assert.equal(beam.phase, 'fire');
  assert.equal(beam.length, 89);
  assert.equal(combat.player.hp, combat.player.maxHp);
});
