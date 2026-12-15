import { COLUMNS, ARENA_W, ARENA_H, segmentCircle, sweepSolid, slide, separate, findNearestWalkable, unit, clearArenaPath, coverRoute } from './physics.js';
import { createArenaPools } from './pools.js';
import { modalText as t } from '../shell/world-modal.js';

export const STEP = 1 / 60;
const MAX_TICKS = 180 * 60;
const BODY_HIT = 27;
const clamp = (value, max) => Math.max(0, Math.min(value, max));
const countdown = value => Math.max(0, value - STEP);
const rotate = ({ x, y }, angle) => ({ x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) });
const toward = (a, b) => unit(b.x - a.x, b.y - a.y);

function fighter(x, y, facing, hp, type) {
  return { x, y, facing, hp, maxHp: hp, type, energy: 0, stun: 0, guard: 0, dash: 0, dashCooldown: 0,
    skillCooldown: 0, boost: 0, jump: 0, shield: 0, kx: 0, ky: 0, dashX: 0, dashY: 0,
    combo: 0, comboTime: 0, recovery: 0, intent: null, charge: null, walkPhase: 0,
    moveBlend: 0, glow: 0, alert: 0, slip: 0 };
}

export function createArenaCombat({ opponent = 'generic', spirited = false, motion = true, rng = Math.random, emit = () => {} } = {}) {
  const pools = createArenaPools();
  const player = fighter(385, 429, 1, 284, 'player');
  const rival = fighter(987, 338, -1, spirited ? 975 : 900, opponent);
  const actors = [player, rival];
  const buffered = new Map();
  let sequence = 0, ticks = 0, hitstop = 0, shake = 0, actionsHit = 0, outcome = null;
  let waypoints = [], routeTarget;
  let aiDelay = 1.15, aiTurn = 0, serious = false, lastHurtLine = -Infinity;
  const nextAttack = () => ({ attackId: ++sequence, hitTargets: new Set() });
  const enemy = actor => actor === player ? rival : player;
  const sfx = name => emit({ type: 'sound', name });
  function burst(x, y, style, count = 10) {
    // Visual variation uses a separate deterministic phase, never the AI RNG.
    const n = motion ? count : Math.ceil(count / 4);
    for (let i = 0; i < n; i++) {
      const angle = (sequence * .71 + i * 2.4) % (Math.PI * 2);
      const speed = 60 + (i * 37 % 190);
      pools.particles.take({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: .34 + i % 3 * .08, style });
    }
  }
  function notice(actor, text, style = 'spark') {
    pools.text.take({ x: actor.x, y: actor.y - 104, text, style, life: .76 });
  }
  function punish(target, source, amount) {
    const dir = toward(source, target);
    target.kx = dir.x * amount;
    target.ky = dir.y * amount;
  }
  function hit(atk, target) {
    if (target.hp <= 0 || target.guard > 0 || atk.hitTargets.has(target) || (atk.low && target.jump > .08 && target.jump < .35)) return;
    atk.hitTargets.add(target);
    if (target.dash > .020001) {
      target.boost = .88;
      target.energy = clamp(target.energy + 20, 100);
      target.slip = .55;
      notice(target, t('闪避！'), 'star');
      if (target === player) {
        actionsHit++;
        emit({ type: 'line', category: 'dodge' });
      }
      sfx('dodge');
      return;
    }
    if (target.shield > 0) {
      target.shield = 0;
      notice(target, t('挡住了'));
      burst(target.x, target.y, 'page', 16);
      punish(atk.owner, target, 235);
      sfx('shield');
      return;
    }
    target.hp = clamp(target.hp - atk.damage, target.maxHp);
    target.stun = .13;
    target.guard = .38;
    target.glow = .12;
    target.intent = null;
    if (target === player && ticks - lastHurtLine >= 420) {
      lastHurtLine = ticks;
      emit({ type: 'line', category: 'hit' });
    }
    punish(target, atk.owner, atk.force ?? 180);
    const owner = atk.owner;
    owner.energy = clamp(owner.energy + (owner === player ? 12 : 14), 100);
    target.energy = clamp(target.energy + 5, 100);
    if (owner === player) actionsHit++;
    hitstop = Math.max(hitstop, atk.stop ?? .032);
    shake = motion ? Math.max(shake, atk.force > 300 ? 7 : 4) : 0;
    notice(target, '−' + atk.damage, atk.style);
    burst(target.x, target.y - 30, atk.style);
    sfx('hit');
  }
  function zone(owner, type, x, y, dir, windup, params) {
    const item = pools.zones.take({ owner, type, x, y, dx: dir.x, dy: dir.y, wait: windup,
      phase: 'warn', life: .28, ...params });
    if (item) {
      item.attackId = ++sequence;
      if (type === 'beam') item.length *= Math.min(1, sweepSolid(x, y, dir.x * item.length, dir.y * item.length).t);
    }
    return item;
  }
  function projectile(owner, x, y, dir, style, options = {}) {
    const shot = pools.shots.take({ owner, x, y, dx: dir.x, dy: dir.y, speed: 510, wait: 0,
      life: 1.65, damage: 8, radius: 11, style, ...options });
    if (shot) shot.attackId = ++sequence;
    return shot;
  }
  function skill(actor, dir) {
    const type = actor.type;
    const options = { damage: actor === player ? 12 : 8 };
    switch (type) {
      case 'deepseek':
        for (let i = -1; i <= 1; i++) projectile(actor, actor.x, actor.y, rotate(dir, i * .22), 'water',
          { ...options, speed: 390, turn: 1.05, wait: (i + 1) * .12, radius: 15 });
        break;
      case 'claude':
        actor.shield = 3.2;
        sfx('shield');
        break;
      case 'chatgpt':
        zone(actor, 'arc', actor.x, actor.y, dir, .26, { ...options, radius: 165, style: 'fire', life: .55 });
        break;
      case 'gemini':
        for (const sign of [-1, 1]) {
          const point = findNearestWalkable(actor.x - dir.y * 37 * sign, actor.y + dir.x * 37 * sign, 16);
          projectile(actor, point.x, point.y, rotate(dir, -.13 * sign), 'star', { ...options, speed: 630, wait: .38 });
        }
        break;
      default:
        projectile(actor, actor.x, actor.y, dir, 'spark', options);
    }
  }
  function ultimate(actor, dir) {
    const { x, y, type } = actor;
    const mark = (kind, time, params) => zone(actor, kind, x, y, dir, time, { stop: .055, force: 350, ...params });
    switch (type) {
      case 'deepseek':
        mark('wave', .55, { length: 1000, radius: 81, speed: 920, life: 1.1, damage: 19, style: 'water', low: true });
        break;
      case 'claude':
        mark('beam', .68, { length: 1400, radius: 34, damage: 21, style: 'page', life: .40 });
        break;
      case 'chatgpt':
        mark('charge', .60, { length: 730, radius: 48, speed: 1190, life: .62, damage: 23, style: 'fire' });
        break;
      case 'gemini': {
        const target = enemy(actor);
        const side = target.y < ARENA_H / 2 ? 1 : -1;
        const point = findNearestWalkable(target.x - dir.y * 145 * side, target.y + dir.x * 145 * side);
        mark('ring', 0, { radius: 125, damage: 11, style: 'star' });
        zone(actor, 'blink', point.x, point.y, dir, .55, { radius: 147, damage: 19, style: 'star', force: 350, stop: .055 });
        break;
      }
      case 'player':
        for (let i = 0; i < 3; i++) {
          const aim = rotate(dir, (i - 1) * .075);
          zone(actor, 'wave', x, y, aim, .13 + i * .39, { length: 800, radius: 61, speed: 1150, life: .7,
            damage: 12, style: 'star', stop: .042, force: 235 });
        }
        break;
      default:
        mark('ring', .52, { radius: 216, damage: 17, style: 'spark' });
    }
  }
  function startAttack(actor, action, dir) {
    if (actor.intent || actor.recovery > 0 || actor.stun || actor.dash || actor.charge) return false;
    if (action === 'skill' && actor.skillCooldown > 0 || action === 'ultimate' && actor.energy < 100) return false;
    if (action === 'skill') actor.skillCooldown = 3.2;
    if (action === 'ultimate') actor.energy = 0;
    if (action === 'attack') {
      actor.combo = actor.comboTime ? actor.combo % 3 + 1 : 1;
      actor.comboTime = .83;
    }
    const playerAttack = actor === player;
    const windup = action === 'attack' ? (playerAttack ? .095 + actor.combo * .014 : spirited ? .24 : .36) : .10;
    actor.intent = { ...nextAttack(), action, dir, wait: windup, combo: actor.combo };
    actor.facing = Math.sign(dir.x) || actor.facing;
    actor.alert = windup;
    if (action !== 'attack' && !playerAttack) emit({ type: 'line', category: 'skill', action });
    if (action === 'attack') sfx('swing');
    return true;
  }
  function execute(actor, intent) {
    const { action, dir, combo } = intent;
    actor.intent = null;
    actor.recovery = action === 'attack' ? (actor === player ? [.30, .31, .41][combo - 1] : .52) : .26;
    if (actor.boost > 0) actor.recovery *= .65;
    if (action === 'skill') { skill(actor, dir); sfx('cast'); return; }
    if (action === 'ultimate') { ultimate(actor, dir); sfx('cast'); return; }
    const target = enemy(actor);
    const distance = Math.hypot(target.x - actor.x, target.y - actor.y);
    const range = actor === player ? (combo === 3 ? 139 : 117) : 104;
    zone(actor, 'slash', actor.x, actor.y, dir, 0, { radius: range, style: 'spark', life: .19, damage: 0 });
    if (distance > range || Math.abs(target.jump - actor.jump) > .26 ||
        dir.x * (target.x - actor.x) + dir.y * (target.y - actor.y) < -10 ||
        sweepSolid(actor.x, actor.y, target.x - actor.x, target.y - actor.y).t <= 1) return;
    hit({ ...intent, owner: actor, damage: actor === player ? [5, 6, 9][combo - 1] : spirited ? 11 : 7,
      style: 'spark', stop: combo === 3 ? .042 : .032, force: combo === 3 ? 280 : 145 }, target);
  }
  function updateShots() {
    for (const shot of pools.shots.items) {
      if (!shot.active) continue;
      shot.wait = countdown(shot.wait);
      if (shot.wait) continue;
      const target = enemy(shot.owner);
      if (shot.turn) {
        const dir = toward(shot, target);
        const aim = unit(shot.dx + dir.x * shot.turn * STEP, shot.dy + dir.y * shot.turn * STEP);
        shot.dx = aim.x;
        shot.dy = aim.y;
      }
      const dx = shot.dx * shot.speed * STEP, dy = shot.dy * shot.speed * STEP;
      const wall = sweepSolid(shot.x, shot.y, dx, dy, shot.radius);
      const t = segmentCircle(shot.x, shot.y, dx, dy, target.x, target.y, BODY_HIT + shot.radius);
      const step = Math.min(1, wall.t, t);
      shot.x += dx * step;
      shot.y += dy * step;
      if (t < wall.t && t <= 1) hit(shot, target);
      shot.life -= STEP;
      if (step < 1 || wall.t === 1 || t === 1 || shot.life <= 0) {
        burst(shot.x, shot.y, shot.style, 7);
        pools.shots.release(shot);
      }
    }
  }
  function updateZones() {
    for (const area of pools.zones.items) {
      if (!area.active) continue;
      const { type, owner, radius, style } = area;
      const target = enemy(owner);
      if (area.phase === 'warn') {
        area.wait = countdown(area.wait);
        if (area.wait > 0) continue;
        area.phase = 'fire';
        if (type === 'blink') {
          owner.x = area.x;
          owner.y = area.y;
          owner.guard = Math.max(owner.guard, .19);
        }
        if (type === 'charge') {
          if (owner.stun || owner.hp <= 0) { pools.zones.release(area); continue; }
          owner.charge = area;
          area.x = owner.x;
          area.y = owner.y;
        }
        if (type !== 'slash') { burst(area.x, area.y, style, 19); sfx('cast'); }
      }
      if (type === 'beam') {
        const dx = target.x - area.x, dy = target.y - area.y;
        const along = dx * area.dx + dy * area.dy;
        if (along >= 0 && along <= area.length && Math.abs(dx * area.dy - dy * area.dx) < radius + BODY_HIT &&
            sweepSolid(area.x, area.y, dx, dy).t > 1) hit(area, target);
      } else if (type === 'wave' || type === 'charge') {
        if (type === 'charge' && (owner.stun || owner.hp <= 0)) {
          owner.charge = null;
          pools.zones.release(area);
          continue;
        }
        const dx = area.dx * area.speed * STEP, dy = area.dy * area.speed * STEP;
        const wall = type === 'wave' ? Infinity : sweepSolid(owner.x, owner.y, dx, dy, 24).t;
        const contact = segmentCircle(area.x, area.y, dx, dy, target.x, target.y, radius + BODY_HIT);
        if (contact < wall && contact <= 1 && sweepSolid(area.x, area.y, target.x - area.x, target.y - area.y).t > 1) hit(area, target);
        if (type === 'charge') {
          if (slide(owner, dx, dy)) {
            owner.stun = .70;
            owner.guard = .38;
            notice(owner, t('晕乎乎'), 'star');
            burst(owner.x, owner.y, style, 18);
            owner.charge = null;
            pools.zones.release(area);
            continue;
          }
          area.x = owner.x;
          area.y = owner.y;
        } else {
          area.x += dx;
          area.y += dy;
        }
      } else if (type !== 'slash') {
        const dx = target.x - area.x, dy = target.y - area.y;
        if (Math.hypot(dx, dy) <= radius && (type !== 'arc' || dx * area.dx + dy * area.dy >= -8) &&
            sweepSolid(area.x, area.y, dx, dy).t > 1) hit(area, target);
      }
      area.life -= STEP;
      if (area.life <= 0) {
        if (owner.charge === area) owner.charge = null;
        pools.zones.release(area);
      }
    }
  }
  function visualStep() {
    shake *= .75;
    for (const name of ['particles', 'text', 'trails']) {
      for (const item of pools[name].items) {
        if (!item.active) continue;
        if (name === 'particles') { item.x += item.vx * STEP; item.y += item.vy * STEP; }
        if (name === 'text') item.y -= 37 * STEP;
        item.life -= STEP;
        if (item.life <= 0) pools[name].release(item);
      }
    }
  }
  function move(actor, dir, wantsMove) {
    for (const key of ['stun', 'guard', 'dash', 'dashCooldown', 'skillCooldown', 'boost', 'jump', 'shield',
      'comboTime', 'recovery', 'glow', 'alert', 'slip']) actor[key] = countdown(actor[key]);
    const speed = actor === player ? 288 : spirited ? 234 : 194;
    if (actor.kx || actor.ky) {
      slide(actor, actor.kx * STEP, actor.ky * STEP);
      actor.kx *= .73;
      actor.ky *= .73;
      if (Math.abs(actor.kx) + Math.abs(actor.ky) < 1) actor.kx = actor.ky = 0;
    }
    if (actor.dash && !actor.stun) {
      if (!(ticks % (motion ? 3 : 9))) pools.trails.take({ owner: actor, x: actor.x, y: actor.y, life: .22 });
      slide(actor, actor.dashX * 775 * STEP, actor.dashY * 775 * STEP);
    } else if (!actor.stun && !actor.charge && wantsMove) {
      const scale = actor.intent ? .54 : 1;
      slide(actor, dir.x * speed * STEP * scale, dir.y * speed * STEP * scale);
      if (!actor.intent && Math.abs(dir.x) > .12) actor.facing = Math.sign(dir.x);
    }
    actor.moveBlend = wantsMove && !actor.stun ? 1 : 0;
    actor.walkPhase += actor.moveBlend * STEP * 18;
  }
  function dodge(actor, dir) {
    if (actor.dashCooldown || actor.stun || actor.charge) return false;
    actor.intent = null;
    actor.dash = .18;
    actor.dashCooldown = .75;
    actor.dashX = dir.x;
    actor.dashY = dir.y;
    sfx('dodge');
    return true;
  }
  function playerActions(direction, aim) {
    for (const action of ['jump', 'dash', 'dodge', 'ultimate', 'skill', 'attack']) {
      if (!buffered.has(action)) continue;
      let used;
      if (action === 'jump') {
        used = !player.jump && !player.stun;
        if (used) player.jump = .42;
      } else if (action === 'dash' || action === 'dodge') used = dodge(player, direction ?? aim);
      else used = startAttack(player, action, aim);
      if (used) buffered.delete(action);
    }
  }
  function rivalActions() {
    const distance = Math.hypot(player.x - rival.x, player.y - rival.y);
    const dir = toward(rival, player);
    aiDelay = countdown(aiDelay);
    const hasSight = clearArenaPath(rival, player, 0);
    if (hasSight && !aiDelay && !rival.intent && !rival.charge && !rival.stun) {
      const action = rival.energy >= 100 ? 'ultimate' :
        !rival.skillCooldown && distance < 480 && aiTurn % 2 === 0 ? 'skill' : distance < 111 ? 'attack' : null;
      if (action && startAttack(rival, action, dir)) {
        aiTurn++;
        aiDelay = (spirited ? 1.06 : 1.36) + rng() * .36 - (serious ? .19 : 0);
      }
    }
    const detached = rival.energy >= 100 || (!rival.skillCooldown && aiTurn % 2 === 0);
    const blocked = !clearArenaPath(rival, player);
    if (!blocked) {
      waypoints = [];
      routeTarget = null;
    } else {
      if (waypoints.length && Math.hypot(rival.x - waypoints[0].x, rival.y - waypoints[0].y) < 5) waypoints.shift();
      if (!waypoints.length || !clearArenaPath(rival, waypoints[0]) ||
          Math.hypot(routeTarget.x - player.x, routeTarget.y - player.y) > 32) {
        waypoints = coverRoute(rival, player);
        routeTarget = { x: player.x, y: player.y };
      }
    }
    const steering = waypoints.length ? toward(rival, waypoints[0]) : dir;
    const breather = !spirited && aiDelay > 1.05 && !rival.intent;
    const shouldPursue = !hasSight || distance > (detached ? 180 : 77);
    move(rival, steering, shouldPursue && !breather);
  }
  function finish() {
    if (player.hp && rival.hp && ticks < MAX_TICKS) return;
    const margin = player.hp / player.maxHp - rival.hp / rival.maxHp;
    outcome = Math.abs(margin) < 1e-8 ? 'draw' : margin > 0 ? 'win' : 'lose';
    emit({ type: 'finish', outcome });
  }
  return {
    player, rival, pools,
    get ticks() { return ticks; }, get activePlayMs() { return Math.round(ticks * 1000 / 60); },
    get hitstop() { return hitstop; }, get shake() { return shake; },
    get outcome() { return outcome; }, get actionsHit() { return actionsHit; },
    press(action) { if (!outcome) buffered.set(action, 9); },
    clearInput() { buffered.clear(); },
    step({ x = 0, y = 0, aim } = {}) {
      if (outcome) return;
      ticks++;
      visualStep();
      const direction = x || y ? unit(x, y) : null;
      const attackAim = aim ? toward(player, aim) : toward(player, rival);
      hitstop = countdown(hitstop);
      if (hitstop === 0) {
        move(player, direction, !!direction);
        playerActions(direction, attackAim);
        rivalActions();
        separate(player, rival);
        // Both committed melee strikes can land on the same simulation frame.
        const ready = actors.map(actor => {
          if (!actor.intent) return null;
          actor.intent.wait = countdown(actor.intent.wait);
          return actor.intent.wait ? null : actor.intent;
        });
        ready.forEach((intent, index) => { if (intent) execute(actors[index], intent); });
        updateShots();
        updateZones();
        if (!serious && rival.hp <= rival.maxHp / 2 && rival.hp > 0) {
          serious = true;
          emit({ type: 'line', category: 'hurt' });
        }
      }
      for (const [action, frames] of buffered) {
        if (frames > 1) buffered.set(action, frames - 1);
        else buffered.delete(action);
      }
      finish();
    },
    reset() { buffered.clear(); for (const pool of Object.values(pools)) pool.reset(); },
  };
}
