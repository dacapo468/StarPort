import { clearSegment, findPath, isWalkable } from './collision.js';
import { setEntityState } from './entities.js';
import { intimacyPat, cancelIntimacy, companionBusy, faceTarget, personalityOf } from './intimacy-actions.js';
import { groundMotionClear, groundPoints, hasOpenYieldSpace, isBeingPassed, ROOM_DASH, seatReservationsClear, setFacing } from './movement.js';
import { FLOOR, ROOM_WIDTH } from './room-geometry.js';

const impact = {
  slap_launch: { duration: 1.32, slot: 'pout', retreat: 116, symbols: ['✧', '★', '✦', '★'] },
  bonk_flatten: { duration: .78, slot: 'pout', symbols: ['✧', '✦', '✧'] },
  bull_charge: { duration: 1.38, slot: 'pout' },
  tackle_pin: { duration: 1.1, slot: 'pout', retreat: 29 },
  drag_to_pc: { duration: .75, slot: 'pout' },
  go_to_sofa: { duration: .58, slot: 'happy', symbols: ['♡', '♪', '✧'] },
  spin_celebrate: { duration: 1.28, slot: 'happy', symbols: ['✿', '✧', '❀', '✦', '✿'] },
  poke_back: { duration: .58, slot: 'happy' },
  chase_bonk: { duration: .85, slot: 'pout', symbols: ['✧', '✦', '★'] },
  sulking_turn: { duration: .58, slot: 'pout' },
  nod_react: { duration: .82, slot: 'happy' },
};
const approachActions = new Set(['slap_launch', 'bonk_flatten', 'bull_charge', 'tackle_pin', 'drag_to_pc', 'chase_bonk']);
const lockedActions = new Set([...approachActions, 'spin_celebrate', 'go_to_sofa']);
const landingTime = { slap_launch: .39, tackle_pin: .30 };
const comicImpacts = new Set(['slap_launch', 'bonk_flatten', 'tackle_pin', 'chase_bonk']);
// Arm angles are relative to the mirrored rig, with head tilt in the last column.
const gestures = {
  slap_launch: { prepare: [-.55, 1.15, -.12], hit: [1.36, -.24, .18], receive: [1.1, -1.1, -.24] },
  bonk_flatten: { prepare: [-.92, .64, -.16], hit: [.58, -.94, .13], receive: [-.8, .8, -.27] },
  tackle_pin: { prepare: [.8, -.76, .22], hit: [-.94, .94, .17], receive: [1.25, -.68, .32] },
  chase_bonk: { prepare: [-.64, .84, .12], hit: [.92, -.31, .26], receive: [.86, -.98, -.34] },
  go_to_sofa: { prepare: [.48, -.24, .1], hit: [.54, -.47, -.09] },
  drag_to_pc: { prepare: [-.24, .57, -.08], hit: [-.54, 1.04, .04], receive: [.35, -.18, -.14] },
  spin_celebrate: { prepare: [.54, -.7, -.12], hit: [1.28, -1.28, .15] },
  sulking_turn: { prepare: [.28, -.28, .21], hit: [.57, -.64, -.2] },
};
const point = ({ x, y }) => ({ x, y });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const normalize = (dx, dy, facing = 1) => {
  const length = Math.hypot(dx, dy);
  return length ? { x: dx / length, y: dy / length } : { x: facing, y: 0 };
};
const reserved = actor => actor.seat || actor.pendingSeat || actor.transition?.reservation;
const requiresAttention = (scene, actor) => scene.needsAttention?.(actor) ||
  [actor.activity?.type, actor.status?.status].some(status => status === 'asking' || status === 'awaiting-approval');
function faceRetaliation(scene, show) {
  const { actor, name } = show;
  if (name === 'bull_charge') setFacing(actor, show.aimFacing, { snapVisual: true });
  else if (comicImpacts.has(name) || name === 'sulking_turn') {
    faceTarget(actor, scene.player, { away: name === 'sulking_turn', minDx: .5 });
  }
}

const unavailable = (scene, actor) => !scene.companions.includes(actor) ||
  companionBusy(scene, actor) || requiresAttention(scene, actor);
const travelStall = .55;
const chargeSpeed = 445;
const chargeLimit = 3.2;
const gatherDuration = .18;
const rushSpeed = 565;
const rushSpan = ROOM_WIDTH * .285;
const brakeDuration = .24;
const stareDuration = 1.35;
const stareLines = {
  gentle: ['算你跑得快，下回没这么好运。', '笑什么，这笔账我记下了。', '躲得了这回，别让我逮着下回。'],
  clingy: ['还敢躲？给我站住！', '跑什么跑，下回绝对逮住你！'],
  tsundere: ['算你躲得快，下次没门！', '有本事站着别动啊！'],
  energetic: ['敢躲？下回必撞飞你！', '站住，有种别躲！'],
  cool: ['算你走运。下次不会偏。', '躲得了这次，躲得了下次？'],
  chill: ['账先记着，早晚收拾你。', '挺能溜啊，下回不放水了。'],
};

export function lightChatEvadeDirection(scene) {
  const show = scene.lightChatShow;
  if (show?.name !== 'bull_charge' || !['windup', 'rush'].includes(show.phase)) return null;
  const { player } = scene;
  const { actor, direction } = show;
  const side = { x: -direction.y || 0, y: direction.x };
  const opposite = { x: -side.x || 0, y: -side.y };
  const offset = (player.x - actor.x) * side.x + (player.y - actor.y) * side.y;
  const reach = dir => clearTravel(ROOM_DASH.distance, step =>
    safeStep(scene, player, chargeStep(player, dir, step)));
  const first = reach(side), second = reach(opposite);
  const clearance = player.radius + actor.radius + 2;
  const firstUsable = first > Math.max(0, clearance - offset);
  const secondUsable = second > Math.max(0, clearance + offset);
  if (firstUsable && (!secondUsable || offset > .5 || (offset >= -.5 && first >= second))) return side;
  if (secondUsable) return opposite;
  return normalize(scene.player.x - show.actor.x, scene.player.y - show.actor.y);
}

export function lightChatAction(value) {
  return Object.hasOwn(shows,value) || value === 'flying_hug' ? value : value !== 'bull_charge' && value !== 'poke_back' && Object.hasOwn(impact, value) ? value : 'nod_react';
}

function safeStep(scene, actor, next, actors = scene.actors, reservations = actors) {
  return clearSegment(actor, next, actor.radius, FLOOR, scene.boxes) &&
    groundMotionClear(actor, next, actors) &&
    seatReservationsClear(actor, actor, next, reservations);
}

function routeTo(scene, actor, to, boxes = scene.boxes) {
  if (!isWalkable(to, actor.radius, FLOOR, boxes)) return null;
  if (distance(actor, to) < .1) return [];
  const path = findPath(actor, to, actor.radius, FLOOR, boxes);
  return path.length && distance(path.at(-1), to) < 1 ? path : null;
}

function routeNear(scene, actor, target, { gap = 8, front = false, boxes = scene.boxes } = {}) {
  const dir = normalize(actor.x - target.x, actor.y - target.y);
  const angle = Math.atan2(dir.y, dir.x);
  let shortest = null;
  for (const offset of [0, .55, -.55, 1.25, -1.25, 2.15, -2.15, Math.PI]) {
    const radius = actor.radius + target.radius + gap;
    const to = { x: target.x + Math.cos(angle + offset) * radius, y: target.y + Math.sin(angle + offset) * radius };
    if (front && !clearSegment(target, to, 6, FLOOR, scene.boxes)) continue;
    if (scene.actors.some(row => row !== actor && row !== target && !row.seat && distance(row, to) < actor.radius + row.radius)) continue;
    if (clearSegment(actor, to, actor.radius, FLOOR, boxes)) return [to];
    const path = routeTo(scene, actor, to, boxes);
    if (!path) continue;
    const length = path.reduce((sum, p, i) => sum + distance(path[i - 1] ?? actor, p), 0);
    if (!shortest || length < shortest.length) shortest = { path, length };
  }
  return shortest?.path ?? null;
}

function walk(scene, actor, route, dt, speed) {
  while (route?.length && distance(actor, route[0]) < .01) route.shift();
  const target = route?.[0];
  if (!target) {
    stopWalking(actor);
    return route != null;
  }
  const left = distance(actor, target);
  const scale = left ? Math.min(1, dt * speed / left) : 1;
  const next = { x: actor.x + (target.x - actor.x) * scale, y: actor.y + (target.y - actor.y) * scale };
  if (!safeStep(scene, actor, next)) {
    stopWalking(actor);
    return false;
  }
  if (Math.abs(next.x - actor.x) > .1) setFacing(actor, next.x - actor.x, { snapVisual: true });
  Object.assign(actor, next);
  actor.moveBlend = .82;
  actor.walkPhase = (actor.walkPhase ?? 0) + dt * 15;
  setEntityState(actor, 'move');
  if (scale === 1) route.shift();
  return true;
}

function stopWalking(actor) {
  actor.vx = actor.vy = actor.moveBlend = 0;
  if (!actor.seat && !actor.transition) setEntityState(actor, 'idle');
}

function temporaryObstacles(scene, actor) {
  const obstacles = scene.actors.flatMap(other => other === actor ? [] :
    groundPoints(other).flatMap(({ x, y }) => {
      const size = other.radius * .81;
      const box = { top: y - size, bottom: y + size, left: x - size, right: x + size };
      return isWalkable(actor, actor.radius, FLOOR, [box]) ? [box] : [];
    }));
  return [...scene.boxes, ...obstacles];
}

function showSound(scene, show, name, actor = show.actor, options) {
  scene.context.effectSound?.(name, { source: 'user', owner: show, actor, ...options });
}

function setPhase(show, phase) {
  show.phase = phase;
  show.age = 0;
  show.replanAt = 0;
}

function chargeEffect(scene, show, kind, actor, x, y, options = {}) {
  scene.effects.spawnInteraction?.(kind, x, y, { actor, owner: show, ...options });
}

function trainMembers(scene, show) {
  return (scene.handTrain?.members ?? []).filter(row => row !== show.actor && !unavailable(scene, row) &&
    !reserved(row) && !row.transition && !row.dash && !row.z);
}

function chargeTrainMembers(scene, actor) {
  // An exit can be cancelled at the feet once they clear the furniture.
  return (scene.handTrain?.members ?? []).filter(row => row !== actor && !unavailable(scene, row) &&
    !row.dash && !row.transition?.entering &&
    (!row.seat || row.transition || row.seat.slot?.pose === 'idle') &&
    (!row.transition || (row.transition.to && isWalkable(row.transition.to, row.radius, FLOOR, scene.boxes))) &&
    isWalkable(row, row.radius, FLOOR, scene.boxes));
}

function captureVictims(scene, show, rows) {
  if (!show.retaliation || show.missed || show.victims) return;
  rows ??= trainMembers(scene, show);
  if (!rows.length) return;
  show.victims = new Map(rows.map((row, index) => {
    if (show.name === 'bull_charge') {
      const exit = row.transition?.reservation;
      if (exit && row.seat) scene.finishSeatExit?.(row, exit);
      if (row.transition) row.transition = row.seat = null;
      row.z = row.vz = 0;
    }
    prepareBystanderFall(scene, show, row);
    scene.roomBond?.interrupt(row);
    row.bondGesture = row.bondRecoil = null;
    releaseShowMotion(row);
    return [row, { delay: Math.min(.15, (index + 1) * .027), travelled: 0,
      spread: (index % 2 === 0 ? 1 : -1) * (.13 + index % 3 * .05) }];
  }));
  show.trainHit = true;
}

function releaseUnavailableVictims(scene, show) {
  const rows = new Set([...(show.victims?.keys() ?? []), ...(show.falls?.keys() ?? [])]);
  for (const row of rows) {
    if (row === show.actor || row === scene.player || !unavailable(scene, row)) continue;
    if (show.trainHit && (show.phase === 'charge' || show.phase === 'dizzy')) {
      (show.releasedChargeVictims ??= new Set()).add(row);
      if (row === show.chargeLead) show.releasedChargeLead = row;
    }
    show.victims?.delete(row);
    show.falls?.delete(row);
    scene.handTrain?.remove(row);
    scene.effects.clearInteractions?.(show, { actor: row });
  }
}

function beginCharge(scene, show, hit, train) {
  const { actor } = show;
  const { player } = scene;
  scene.cancelInput({ playerOnly: true, finishPassage: false });
  player.z = player.vz = 0;
  player.route = [];
  player.walkGoal = null;
  show.trailAt = show.ghostAt = 0;
  show.chargeLead = hit;
  captureVictims(scene, show, train);
  if (show.trainHit) show.originalTrain = [...scene.handTrain.members];
  for (const [index, [row, victim]] of [...(show.victims ?? [])].entries()) {
    const column = index % 3, tier = Math.floor(index / 3);
    victim.offset = { x: row.x - hit.x, y: row.y - hit.y };
    victim.along = 5 + column * 22 + (tier % 2) * 4;
    // The higher tiers sit farther back in the room's depth order.
    victim.across = (8 - tier * 13 + (column - 1) * 4) * Math.sign(show.direction.x || 1);
    victim.lift = 19 + tier * 27;
    victim.visualX = (column - 1) * 18 + (tier % 2) * 5;
  }
  if (hit !== player) show.carriedPlayer = playerCarry(player, hit);
  for (const row of [actor, player, ...(show.victims?.keys() ?? [])]) {
    releaseShowMotion(row);
    if (row === actor) faceTarget(actor, hit, { minDx: .5 });
    else if (Math.abs(show.direction.x) > .05) setFacing(row, show.direction.x, { snapVisual: true });
  }
  const fear = '不要不要啊~！';
  show.fear = { text: scene.context.translate?.(fear) ?? fear };
  setPhase(show, 'charge');
  scene.context.stopSoundOwner?.(show);
  showSound(scene, show, 'bull_charge_catch', hit);
  showSound(scene, show, 'bull_charge_loop');
  chargeEffect(scene, show, 'surprise', player, player.x + 22, player.y - (player.height || 100) * .88);
}

function playerCarry(player, lead, direction) {
  const offset = { x: player.x - lead.x, y: player.y - lead.y };
  const along = direction ? Math.max(12, Math.min(lead.radius + player.radius + 13,
    offset.x * direction.x + offset.y * direction.y)) : 12;
  return { offset, along, across: 0 };
}

function impactedCompanions(scene, show, front) {
  const { direction, actor } = show;
  return scene.companions.filter(row => row !== actor && !show.victims?.has(row) && !unavailable(scene, row) &&
    groundPoints(row).includes(row) && row.seat?.slot?.pose !== 'sit' &&
    !row.transition && !row.dash && !(row.z > 0) && !row.walkDoor && !row.visit &&
    !isBeingPassed(row, scene.actors) && front.some(lead => {
      const dx = row.x - lead.x, dy = row.y - lead.y;
      const ahead = dx * direction.x + dy * direction.y;
      const across = dx * direction.y - dy * direction.x;
      const contact = lead.radius + row.radius;
      return ahead > 0 && Math.abs(across) < contact && distance(lead, row) <= contact + .55 &&
        clearSegment(lead, row, 0, FLOOR, scene.boxes);
    }));
}

function prepareBystanderFall(scene, show, row) {
  scene.endSocial?.(row);
  cancelIntimacy(row);
  row.pendingSeat = null;
  if (row.seat?.slot?.pose === 'idle') {
    if (row.musicListening) scene.effects.scatterNotes?.(row, scene.context.motion, { owner: show });
    scene.stand?.(row, { checked: true, stayInPlace: true });
  }
  Object.assign(row, { route: [], walkGoal: null, walkYield: null, nudgeYield: null, playerPush: null,
    pushContest: null, aiPushContact: null, actionTimer: 0, routeProgress: null, leisureWalking: false, musicListening: false });
}

const fallGap = 3;
const preferredFallGap = 31;
const overlaps = (a, b, gap = 0) => distance(a, b) < a.radius + b.radius + gap;

function chargeClearance(scene, show, group) {
  const outside = scene.actors.filter(row => !group.includes(row));
  const released = show.releasedChargeVictims;
  for (const row of released ?? []) {
    // The initial sweep ends one pixel outside the physical contact radius.
    const gap = row === show.releasedChargeLead ? 1.01 : 0;
    if (!outside.includes(row) || !group.some(member => overlaps(row, member, gap))) released.delete(row);
  }
  const blockers = show.phase === 'charge' && released?.size ? outside.filter(row => !released.has(row)) : outside;
  return (row, to) => safeStep(scene, row, to, blockers, outside);
}

function scatterTarget(row, direction, side, available) {
  const back = Math.atan2(-direction.y, -direction.x);
  for (const radius of [32, 49, 67, 87, 109, 133, 159, 189, 225, 267, 313, 365]) {
    for (let i = 0; i < 32; i++) {
      const offset = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI / 16;
      const angle = back + side * (Math.PI / 4 + offset);
      const to = { x: row.x + radius * Math.cos(angle), y: row.y + radius * Math.sin(angle) };
      if (available(to)) return to;
    }
  }
  return null;
}

function planFall(scene, show, row, side, forward, spread, groupClear) {
  const offsets = spread ? [[19, 56], [24, 38], [32, -42], [32, 0], [0, 25]] : [[24, 32]];
  const spaced = (to, gap) => [...show.falls].every(([other, fall]) =>
    distance(to, fall.target) >= row.radius + other.radius + gap);
  const available = to => spaced(to, fallGap) && safeStep(scene, row, to);
  const scatter = gap => scatterTarget(row, show.direction, side, to => spaced(to, gap) && groupClear(row, to));
  let target = groupClear ? scatter(preferredFallGap) ?? scatter(fallGap) :
    offsets.map(([x, y]) => ({ x: row.x + forward * x, y: row.y + side * y })).find(available);
  if (!groupClear && !target && !available(row)) {
    for (const radius of [27, 45, 65, 88, 110]) {
      for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8;
        const to = { x: row.x + forward * radius * Math.cos(angle), y: row.y + side * radius * Math.sin(angle) };
        if (available(to)) { target = to; break; }
      }
      if (target) break;
    }
  }
  target ??= point(row);
  const head = (row.height || 100) * .82;
  const clearance = sign => clearTravel(head, step =>
    clearSegment(target, { x: target.x + sign * step, y: target.y }, 4, FLOOR, scene.boxes));
  const direction = clearance(forward) + 1 >= clearance(-forward) ? forward : -forward;
  return { target, direction };
}

function stopCharge(scene, show, front, bystanders = []) {
  const { actor, direction } = show;
  show.fear = null;
  scene.effects.clearInteractions?.(show);
  setPhase(show, 'dizzy');
  scene.context.stopSoundOwner?.(show);
  showSound(scene, show, 'bull_charge_impact', front[0]);
  scene.context.camera?.addShake?.(4, .21);
  show.cameraShake = true;
  const lead = front[0], contact = lead.radius + 3;
  if (lead === scene.player) faceTarget(actor, lead, { minDx: .5 });
  const x = lead.x + direction.x * contact;
  const y = lead.y + direction.y * contact;
  chargeEffect(scene, show, 'impact', lead, x, y);
  chargeEffect(scene, show, 'spark', lead, x - 20, y - 30, { direction: -1 });
  chargeEffect(scene, show, 'spark', lead, x + 12, y - 42);
  chargeEffect(scene, show, 'slide', lead, x, y);

  for (const row of bystanders) prepareBystanderFall(scene, show, row);
  show.falls = new Map();
  const forward = show.aimFacing;
  const rows = [...new Set([...front, ...(show.trainHit ? [scene.player] : []),
    ...(show.victims?.keys() ?? []), ...bystanders])];
  show.groupFall = Boolean(show.trainHit);
  const groupClear = show.groupFall ? chargeClearance(scene, show, rows) : null;
  for (const [index, row] of rows.entries()) {
    releaseShowMotion(row);
    const side = row === actor || (row !== scene.player && index % 2 === 0) ? -1 : 1;
    const fall = planFall(scene, show, row, side, row === actor ? -forward : forward, rows.length > 1, groupClear);
    fall.speed = Math.max(245, distance(row, fall.target) / .24);
    show.falls.set(row, fall);
  }
}

function stepDizzy(scene, show, dt) {
  const groupClear = show.groupFall ? chargeClearance(scene, show, [...show.falls.keys()]) : null;
  const slideDt = Math.min(dt, Math.max(0, .27 - (show.age - dt)));
  for (const [row, fall] of show.falls) {
    // Recheck the slide each tick because the navigator and busy actors can still move.
    if (groupClear ? slideDt > 0 : show.age <= .27) {
      const scale = groupClear ? Math.min(1, slideDt * fall.speed / distance(row, fall.target)) :
        Math.min(1, dt * fall.speed / Math.max(1, distance(row, fall.target)));
      const next = { x: row.x + (fall.target.x - row.x) * scale, y: row.y + (fall.target.y - row.y) * scale };
      if (groupClear ? groupClear(row, next) : safeStep(scene, row, next)) Object.assign(row, next);
    }
    if (!fall.stars && show.age >= .18) {
      chargeEffect(scene, show, 'slide', row, row.x, row.y);
      chargeEffect(scene, show, 'stun', row, row.x, row.y, { direction: fall.direction, duration: 1.26 });
      fall.stars = true;
      if (!show.starsSound) {
        show.starsSound = true;
        showSound(scene, show, 'dizzy_stars', row);
      }
    }
  }
}

function chargeStep(actor, dir, travel) {
  return { x: actor.x + dir.x * travel, y: actor.y + dir.y * travel };
}

function clearTravel(stride, clear) {
  if (clear(stride)) return stride;
  let low = 0, high = stride;
  for (let i = 0; i < 8; i++) {
    const mid = (low + high) / 2;
    if (clear(mid)) low = mid;
    else high = mid;
  }
  return low;
}

function beginRush(scene, show) {
  const { actor } = show;
  const { player } = scene;
  const reach = Math.min(rushSpeed * 1.05, Math.max(rushSpan, distance(actor, show.aim) + 26));
  if (!clearSegment(actor, player, 6, FLOOR, scene.boxes) &&
      !clearSegment(actor, show.aim, 6, FLOOR, scene.boxes) && distance(player, show.aim) < 5 &&
      !chargeTrainMembers(scene, actor).some(row => rushEntry(scene, show, row) <= reach)) {
    show.name = show.fallback;
    show.inPlace = true;
    return playImpact(scene, show);
  }
  show.rushLeft = reach;
  setPhase(show, 'rush');
  showSound(scene, show, 'bull_charge_rush');
}

function rushEntry(scene, { actor, direction: dir }, row) {
  const dx = row.x - actor.x, dy = row.y - actor.y;
  const along = dx * dir.x + dy * dir.y;
  const across = dx * dir.y - dy * dir.x;
  const contact = actor.radius + row.radius + 1;
  if (along < 0 || Math.abs(across) > contact || !clearSegment(actor, row, 6, FLOOR, scene.boxes)) return Infinity;
  return Math.max(0, along - Math.sqrt(contact ** 2 - across ** 2));
}

function stepRush(scene, show, dt) {
  const { actor, direction: dir } = show;
  const { player } = scene;
  const train = chargeTrainMembers(scene, actor);
  const occupants = scene.actors.filter(row => !train.includes(row));
  const others = occupants.filter(row => row !== actor && row !== player);
  const stride = Math.min(show.rushLeft, dt * rushSpeed);
  const escaping = player.dash || isBeingPassed(player, scene.actors);
  const eligible = !reserved(player) && !player.transition && !player.z && !escaping;
  let hit = eligible ? player : null;
  let entry = hit ? rushEntry(scene, show, hit) : Infinity;
  for (const row of train) {
    const contact = rushEntry(scene, show, row);
    if (contact < entry) {
      hit = row;
      entry = contact;
    }
  }
  if (entry > stride) hit = null;
  const target = hit ? entry : stride;
  const blockers = player.z || hit === player || (hit && player.dash?.automatic) ? others : occupants;
  const next = step => chargeStep(actor, dir, step);
  const travel = clearTravel(target, step => safeStep(scene, actor, next(step), blockers));
  const playerOnly = travel < target && escaping && safeStep(scene, actor, next(target), others);
  Object.assign(actor, next(travel));
  if (hit && travel === target) return beginCharge(scene, show, hit, train);
  if (travel < target && !playerOnly) {
    const front = [actor];
    return stopCharge(scene, show, front, impactedCompanions(scene, show, front));
  }
  show.rushLeft -= travel;
  if (playerOnly || show.rushLeft <= 0) {
    setPhase(show, 'brake');
    show.brakeAt = 0;
    scene.context.stopSoundOwner?.(show);
    showSound(scene, show, 'skid');
    return;
  }
  if (show.age >= (show.trailAt ?? 0)) {
    show.trailAt = show.age + .085;
    chargeEffect(scene, show, 'slide', actor, actor.x, actor.y);
    chargeEffect(scene, show, 'wind', actor, actor.x - dir.x * 28, actor.y - dir.y * 28 - 37,
      { direction: dir.x, directionY: dir.y });
  }
}

function stepBrake(scene, show, dt) {
  const { actor, direction } = show;
  const stride = 210 * dt * Math.max(0, 1 - show.age / brakeDuration);
  const travel = clearTravel(stride, step =>
    safeStep(scene, actor, chargeStep(actor, direction, step + 8)));
  Object.assign(actor, chargeStep(actor, direction, travel));
  if (show.age >= show.brakeAt) {
    show.brakeAt = show.age + .07;
    chargeEffect(scene, show, 'slide', actor, actor.x - direction.x * 8, actor.y - direction.y * 8);
  }
  if (show.age < brakeDuration) return;
  setPhase(show, 'stare');
  faceTarget(actor, scene.player);
  releaseShowMotion(actor);
  const lines = stareLines[personalityOf(actor)];
  const identity = String(actor.id ?? actor.resident?.id ?? '');
  const seed = Array.from(identity).reduce((sum, char) => sum + char.codePointAt(0), 0);
  const text = lines[(seed + (actor.chargeMisses ?? 0)) % lines.length];
  actor.chargeMisses = (actor.chargeMisses ?? 0) + 1;
  show.stareReaction = { text: scene.context.translate?.(text) ?? text,
    tone: 'soft', until: scene.time + stareDuration };
  actor.reaction = show.stareReaction;
}

function stepCharge(scene, show, dt) {
  const { player } = scene;
  const { actor, direction: dir } = show;
  const stride = dt * chargeSpeed;
  const next = (row, travel) => chargeStep(row, dir, travel);
  const group = [player, actor, ...(show.victims?.keys() ?? [])];
  const canMove = chargeClearance(scene, show, group);
  const lead = show.chargeLead;
  if (lead !== player && lead !== actor && !show.victims.has(lead)) {
    show.chargeLead = group.find(row => row !== actor && distance(row, lead) <= lead.radius &&
      canMove(row, next(row, stride))) ?? actor;
    show.carriedPlayer = show.chargeLead === player ? null :
      playerCarry(player, show.chargeLead, show.chargeLead === actor ? dir : undefined);
  }
  const front = show.chargeLead === actor ? [actor] : [show.chargeLead, actor];
  if (show.age >= chargeLimit) return stopCharge(scene, show, front);
  const clear = travel => front.every(row => canMove(row, next(row, travel)));
  const travel = clearTravel(stride, clear);
  for (const row of front) Object.assign(row, next(row, travel));
  for (const [row, victim] of show.victims ?? []) {
    if (row === show.chargeLead) continue;
    carryVictim(scene, show, row, victim, travel, dt, canMove);
  }
  if (show.carriedPlayer) carryVictim(scene, show, player, show.carriedPlayer, travel, dt, canMove);
  if (travel < stride) return stopCharge(scene, show, front, impactedCompanions(scene, show, front));
  if (show.age >= (show.trailAt ?? 0)) {
    show.trailAt = show.age + .085;
    chargeEffect(scene, show, 'slide', actor, actor.x, actor.y);
    chargeEffect(scene, show, 'wind', actor, actor.x - dir.x * 28, actor.y - dir.y * 28 - 37,
      { direction: dir.x, directionY: dir.y });
    chargeEffect(scene, show, 'sweat', player, player.x + 20, player.y - (player.height || 100) * .93,
      { direction: -Math.sign(dir.x || 1) });
  }
}

function carryVictim(scene, show, row, victim, travel, dt, canMove) {
  const lead = show.chargeLead;
  const dir = show.direction;
  const offset = { x: dir.x * victim.along - dir.y * victim.across,
    y: dir.y * victim.along + dir.x * victim.across };
  const slot = scale => chargeStep(lead, offset, scale);
  const compression = clearTravel(1, scale => clearSegment(lead, slot(scale), row.radius, FLOOR, scene.boxes));
  const gather = 1 - (1 - Math.min(1, show.age / gatherDuration)) ** 3;
  const target = slot(compression);
  const desired = { x: target.x + (victim.offset.x - offset.x * compression) * (1 - gather),
    y: target.y + (victim.offset.y - offset.y * compression) * (1 - gather) };
  const clear = to => canMove(row, to);
  const moveToward = (to, limit) => {
    const next = chargeStep(row, normalize(to.x - row.x, to.y - row.y), Math.min(limit, distance(row, to)));
    if (!clear(next)) return false;
    Object.assign(row, next);
    return true;
  };
  // A blocked gather can take a longer route. Keep its catch-up speed bounded.
  const stride = travel + dt * 1100;
  if (clear(desired)) {
    if (victim.rerouted || lead !== scene.player || show.releasedChargeLead) moveToward(desired, stride);
    else Object.assign(row, desired);
    victim.detour = null;
    return;
  }
  victim.rerouted = true;
  for (const scale of [compression, compression * .5, 0]) {
    const closer = slot(scale);
    if (clear(closer) && moveToward(closer, stride)) {
      victim.detour = null;
      return;
    }
  }
  // Follow one waypoint per tick so the rendered sweep also clears the corner.
  const path = victim.detour ??= routeTo(scene, row, target) ?? routeTo(scene, row, lead) ?? [];
  if (path.length && moveToward(path[0], stride)) {
    if (distance(row, path[0]) < .01) path.shift();
    if (!path.length) victim.detour = null;
    return;
  }
  victim.detour = null;
  const advance = clearTravel(travel, step => clear(chargeStep(row, dir, step)));
  if (advance > 0) Object.assign(row, chargeStep(row, dir, advance));
}

function impactEffects(scene, show, row, symbols) {
  const effects = scene.effects.effects;
  const first = effects.length;
  scene.effects.spawnBurst(row.x, row.y - (row.height || 100) * .8, symbols);
  scene.effects.spawnRing(row.x, row.y, '#ffeab3', .35);
  scene.effects.spawnDust?.(row.x, row.y, { landing: true });
  for (const effect of effects.slice(first)) {
    if (effect && typeof effect === 'object') Object.assign(effect, { interactionEffect: true, actor: row, owner: show });
  }
}

function playImpact(scene, show) {
  const cue = impact[show.name];
  const effectIndex = scene.effects.effects.length;
  setPhase(show, 'impact');
  if (show.name === 'poke_back') {
    scene.playRetaliationPoke?.(show.actor);
    return;
  }
  const comic = comicImpacts.has(show.name) && !show.missed;
  show.hitPlayer = comic;
  if (comic) captureVictims(scene, show);
  const sound = show.missed ? 'chase_miss' : show.name === 'drag_to_pc' && show.travelCue ?
    'drag_to_pc_setdown' : show.name;
  showSound(scene, show, sound, comic || sound === 'drag_to_pc_setdown' ? scene.player : show.actor);
  if (!show.missed && scene.context.motion) {
    const source = ['spin_celebrate', 'go_to_sofa'].includes(show.name) ? show.actor : scene.player;
    if (comic) impactEffects(scene, show, source, comic ? ['✦', '★', '✧'] : cue.symbols);
    else if (cue.symbols) scene.effects.spawnBurst(source.x, source.y - (source.height || 100) * .8, cue.symbols);
  }
  const dir = normalize(scene.player.x - show.actor.x, scene.player.y - show.actor.y, show.actor.facing);
  show.direction = dir;
  if (comic && scene.context.motion) {
    const power = show.name === 'slap_launch' ? 3.5 : show.name === 'tackle_pin' ? 3 : 2.6;
    scene.context.camera?.addShake?.(power, .16);
    show.cameraShake = true;
    scene.effects.spawnInteraction?.('stun', scene.player.x, scene.player.y - (scene.player.height || 100) * .92,
      { direction: dir.x, motion: true, actor: scene.player, owner: show });
  }
  show.travelled = 0;
  for (const row of show.name === 'go_to_sofa' ? [show.actor] : [show.actor, scene.player]) row.moveBlend = 0;
  if (show.retaliation && (comicImpacts.has(show.name) || show.name === 'sulking_turn')) faceRetaliation(scene, show);
  else if (!show.actor.seat && show.name !== 'go_to_sofa') {
    setFacing(show.actor, show.name === 'sulking_turn' ? -dir.x : dir.x, { snapVisual: true });
  }
  if (show.name === 'spin_celebrate' && scene.context.motion) {
    scene.effects.spawnRing(show.actor.x, show.actor.y, '#ffeab3', .65);
  }
  show.effects = new Set(scene.effects.effects.slice(effectIndex));
}

function adjacentSlot(scene, item, seat) {
  return scene.availableSlots(scene.player, item)
    .find(slot => Math.abs(slot.slotIndex - seat.slotIndex) === 1);
}

function waitOnSofa(scene, actor) {
  const seat = actor.seat;
  const { item } = seat;
  scene.sofaWait = { actor, item, seat, slot: adjacentSlot(scene, item, seat.slot),
    since: scene.time, until: scene.time + 14 };
}

function stepSofaWait(scene) {
  const wait = scene.sofaWait;
  if (!wait) return;
  const { actor, item, seat, until } = wait;
  if (scene.state.mode !== 'roam' || scene.state.workbenchAttention || unavailable(scene, actor) ||
      scene.context.lightChatPaused?.() || !scene.furniture.includes(item) ||
      actor.seat !== seat || actor.transition || scene.time >= until) {
    scene.sofaWait = null;
  } else if (scene.player.seat?.item === item && !scene.player.transition) {
    scene.sofaWait = null;
    const text = '来啦，快坐～';
    actor.lightChatBubble = { text: scene.context.translate?.(text) ?? text, until: scene.time + 1.8, slot: 'happy' };
    playSofaWelcome(scene, actor);
  } else {
    wait.slot = adjacentSlot(scene, item, seat.slot);
  }
}

function playSofaWelcome(scene, actor, owner) {
  scene.context.effectSound?.('go_to_sofa', { source: 'user', actor, owner });
  if (!scene.context.motion) return;
  const effects = scene.effects.effects;
  const first = effects.length;
  scene.effects.spawnBurst(actor.x, actor.y - (actor.height || 100) * .77, impact.go_to_sofa.symbols);
  for (const effect of effects.slice(first)) {
    if (effect && typeof effect === 'object') Object.assign(effect, { interactionEffect: true, actor, owner });
  }
}

function planSoloSofa(scene, show) {
  const { actor } = show;
  const options = (scene.furniture ?? []).filter(item => item.kind === 'lounge-sofa')
    .flatMap(item => scene.availableSlots(actor, item, { ignoreCooldown: true }).map(slot => ({ item, slot, adjacent: adjacentSlot(scene, item, slot) })));
  options.sort((a, b) => Number(Boolean(b.adjacent)) - Number(Boolean(a.adjacent)) ||
    distance(actor, a.slot.entry) - distance(actor, b.slot.entry));
  const boxes = temporaryObstacles(scene, actor);
  for (const { item, slot } of options) {
    const route = routeTo(scene, actor, slot.entry, boxes) ?? routeTo(scene, actor, slot.entry);
    if (!route) continue;
    scene.reserveSlot(actor, item, slot, []);
    show.sofaReservation = actor.pendingSeat;
    show.route = route;
    return true;
  }
  return false;
}

function planComputer(scene, show) {
  const { player } = scene;
  const spots = scene.furniture.filter(row => row.kind === 'host-pc')
    .flatMap(row => scene.furnitureApproachPoints(row)).sort((a, b) => distance(player, a) - distance(player, b));
  const boxes = temporaryObstacles(scene, player);
  for (const spot of spots) {
    const path = routeTo(scene, player, spot, boxes) ?? routeTo(scene, player, spot);
    if (!path) continue;
    show.destination = spot;
    show.route = path;
    return true;
  }
  return false;
}

function beginTravel(scene, show) {
  const planned = planComputer(scene, show);
  if (planned) {
    stopWalking(scene.player);
    stopWalking(show.actor);
    show.playerProgressAt = show.actorProgressAt = 0;
    setPhase(show, 'travel');
    show.travelCue = true;
    showSound(scene, show, 'drag_to_pc', scene.player);
  }
  else if (show.retaliation) {
    show.name = show.fallback;
    show.inPlace = true;
    playImpact(scene, show);
  } else settleWithNod(scene, show);
}

function beginSofaTravel(scene, show) {
  const { actor } = show;
  if (actor.seat?.item.kind === 'lounge-sofa') {
    waitOnSofa(scene, actor);
    return finishLightChatShow(scene, true);
  }
  if (actor.seat) {
    scene.stand(actor, { checked: true });
    if (actor.seat && !actor.transition) return settleWithNod(scene, show);
    show.seatExit = actor.transition;
  }
  if (!actor.transition && !planSoloSofa(scene, show)) return settleWithNod(scene, show);
  stopWalking(actor);
  show.actorProgressAt = 0;
  setPhase(show, 'travel');
}

function stepSofaTravel(scene, show, dt) {
  const { actor } = show;
  const before = point(actor);
  if (show.sofaReservation && !scene.furniture.includes(show.sofaReservation.item)) return finishLightChatShow(scene);
  if (actor.transition) {
    scene.stepSeat(actor, dt);
  } else if (!show.sofaReservation) {
    if (!planSoloSofa(scene, show)) return settleWithNod(scene, show);
  } else if (actor.pendingSeat === show.sofaReservation) {
    if (show.sofaBlocked && show.age >= show.replanAt) {
      const to = show.sofaReservation.slot.entry;
      show.route = routeTo(scene, actor, to, temporaryObstacles(scene, actor)) ?? routeTo(scene, actor, to);
      show.replanAt = show.age + .16;
    }
    show.sofaBlocked = !walk(scene, actor, show.route, dt, 350);
    if (show.route && !show.route.length) scene.beginSeatTransition(actor, show.sofaReservation, true);
  } else if (actor.seat !== show.sofaReservation) return finishLightChatShow(scene);
  if (actor.seat && actor.seat === show.sofaReservation) {
    waitOnSofa(scene, actor);
    return finishLightChatShow(scene, true);
  }
  if (distance(before, actor) >= .1) show.actorProgressAt = show.age;
  if (show.age > 6 || show.age - show.actorProgressAt >= travelStall) {
    if (actor.transition) return finishLightChatShow(scene);
    if (actor.pendingSeat === show.sofaReservation) actor.pendingSeat = null;
    settleWithNod(scene, show);
  }
}

function stepComputerTravel(scene, show, dt) {
  const { actor } = show;
  const { player } = scene;
  const gap = actor.radius + player.radius;
  const playerBefore = point(player);
  const actorBefore = point(actor);
  if (show.age >= show.replanAt && (!show.follow?.length || show.followerBlocked ||
      !show.followTarget || distance(player, show.followTarget) > 24 || show.playerBlocked)) {
    const boxes = show.followerBlocked ? temporaryObstacles(scene, actor) : scene.boxes;
    show.follow = routeNear(scene, actor, player, { gap: 12, boxes }) ?? routeNear(scene, actor, player, { gap: 12 });
    show.followTarget = point(player);
    if (show.playerBlocked) {
      show.route = routeTo(scene, player, show.destination, temporaryObstacles(scene, player)) ??
        routeTo(scene, player, show.destination);
    }
    show.replanAt = show.age + .16;
  }
  const nearby = distance(actor, player) <= gap + 49;
  if (nearby) show.playerBlocked = !walk(scene, player, show.route, dt, 365);
  else stopWalking(player);
  const arrived = show.route && !show.route.length;
  if (!arrived || distance(actor, player) > gap + 21) {
    show.followerBlocked = !walk(scene, actor, show.follow, dt, 415);
  } else stopWalking(actor);
  if (arrived && distance(actor, player) <= gap + 21) return playImpact(scene, show);
  if (!nearby || arrived || distance(playerBefore, player) >= .1) show.playerProgressAt = show.age;
  if (distance(actorBefore, actor) >= .1 || distance(actor, player) <= gap + 21) show.actorProgressAt = show.age;
  if (show.age > 6 || show.age - Math.min(show.playerProgressAt, show.actorProgressAt) >= travelStall) {
    settleWithNod(scene, show);
  }
}

function intervalProgress(age, start, end) {
  return Math.min(1, Math.max(0, (age - start) / (end - start)));
}

function easedInterval(age, start, end) {
  const u = intervalProgress(age, start, end);
  return u * u * (3 - 2 * u);
}

function arc(age, start, end) {
  if (age <= start || age >= end) return 0;
  return Math.sin(Math.PI * (age - start) / (end - start));
}

// Distance travelled in flight, then on each of the two shorter recovery steps.
export function slapTravel(age) {
  return .79 * easedInterval(age, 0, .26) + .125 * easedInterval(age, .46, .65) +
    .085 * easedInterval(age, .73, .94);
}

function retreatStride(name, age, dt, distance, already) {
  const step = name === 'slap_launch' ? distance * (slapTravel(age) - slapTravel(age - dt)) : dt * distance / .22;
  return Math.min(Math.max(0, distance - already), Math.max(0, step));
}

function stepComicVictims(scene, show, dt) {
  const { name, direction } = show;
  const retreat = impact[name].retreat ?? 16;
  const landingAt = landingTime[name] ?? .20;
  for (const [row, victim] of show.victims ?? []) {
    const age = show.age - victim.delay;
    if (age < 0) continue;
    const heading = normalize(direction.x - direction.y * victim.spread, direction.y + direction.x * victim.spread);
    if (!victim.impact) {
      victim.impact = true;
      const index = show.trainSoundCount ?? 0;
      if (index < 3) {
        const at = Math.max(show.age, (show.lastTrainSound ?? 0) + .042);
        showSound(scene, show, 'comic_land', row, { key: index, delay: at - show.age, volume: .65 ** (index + 1) });
        show.trainSoundCount = index + 1;
        show.lastTrainSound = at;
      }
      if (scene.context.motion) {
        impactEffects(scene, show, row, ['✦', '★', '✧']);
        chargeEffect(scene, show, 'stun', row, row.x, row.y - (row.height || 100) * .92, { direction: heading.x });
      }
    }
    if (age - dt < (name === 'slap_launch' ? .94 : .32)) {
      const stride = retreatStride(name, age, dt, retreat, victim.travelled);
      const length = clearTravel(stride, step => safeStep(scene, row, chargeStep(row, heading, step)));
      Object.assign(row, chargeStep(row, heading, length));
      victim.travelled += length;
    }
    if (!victim.landed && age >= landingAt) {
      victim.landed = true;
      if (scene.context.motion) chargeEffect(scene, show, 'slide', row, row.x, row.y);
    }
  }
}

function settleWithNod(scene, show) {
  if (show.name !== 'go_to_sofa') releaseShowMotion(scene.player);
  releaseShowMotion(show.actor);
  if (show.name === 'go_to_sofa') {
    setPhase(show, 'impact');
    return;
  }
  show.name = 'nod_react';
  playImpact(scene, show);
}

function releaseShowMotion(actor) {
  stopWalking(actor);
  actor.dashRequested = actor.jumpRequested = false;
}

import { shows, startPlay } from './play-shows.js';

export function startLightChatShow(scene, actor, action, { retaliation = false, playful = false } = {}) {
  const working = companionBusy(scene, actor);
  if (!scene.companions.includes(actor) || scene.state.mode !== 'roam' ||
      (working && (!retaliation || playful)) ||
      ((retaliation || action === 'go_to_sofa') && requiresAttention(scene, actor))) return false;
  if (scene.lightChatShow) {
    if ((!retaliation && scene.lightChatShow.name !== 'go_to_sofa') ||
        lightChatLocks(scene, scene.player) || scene.state.workbenchAttention) return false;
    finishLightChatShow(scene);
  }
  scene.sofaWait = null;
  if (Object.hasOwn(shows,action)) return startPlay(scene,action,actor);
  if (action === 'flying_hug') return intimacyPat(scene, actor, true, { chat: true }) === 'tietie';
  const player = scene.player;
  const bullCharge = retaliation && action === 'bull_charge';
  if (bullCharge && (!scene.context.motion || scene.state.workbenchAttention)) return false;
  let name = bullCharge || (retaliation && playful && action === 'poke_back') ? action : lightChatAction(action);
  const canHitTrain = bullCharge && chargeTrainMembers(scene, actor).length > 0;
  const standingSeat = bullCharge && !working && actor.seat?.slot?.pose === 'idle' &&
    !actor.pendingSeat && !actor.transition && scene.stand && isWalkable(actor, actor.radius, FLOOR, scene.boxes);
  const occupied = (!standingSeat && reserved(actor)) || reserved(player) || actor.transition || player.transition ||
    actor.dash || actor.z > 0 || (player.dash && !(canHitTrain && player.dash.automatic)) ||
    (player.z > 0 && !canHitTrain);
  const tight = retaliation && !bullCharge && (![actor, player].every(row => hasOpenYieldSpace(row, row.radius, FLOOR, scene.boxes)) ||
    !clearSegment(actor, player, 6, FLOOR, scene.boxes));
  const fallback = playful ? 'spin_celebrate' :
    ['slap_launch', 'chase_bonk', 'sulking_turn'].includes(name) ? 'sulking_turn' : 'bonk_flatten';
  const inPlace = retaliation && (occupied || tight);
  if (inPlace && name !== 'poke_back') name = fallback;
  else if (lockedActions.has(name) && name !== 'go_to_sofa' && occupied) name = 'nod_react';
  else if (name === 'go_to_sofa' && (actor.dash || actor.z || actor.transition || isBeingPassed(actor, scene.actors))) name = 'nod_react';
  if (name === 'bull_charge' && standingSeat) scene.stand(actor, { checked: true, stayInPlace: true });
  const playerFree = name === 'chase_bonk' || name === 'bull_charge' || name === 'go_to_sofa';
  if (!['nod_react', 'sulking_turn', 'poke_back'].includes(name)) {
    scene.handTrain?.remove(actor);
    if (!playerFree) scene.cancelInput(retaliation ? { playerOnly: true } : undefined);
    if (!working) {
      scene.endSocial(actor);
      scene.roomBond?.interrupt(actor);
      scene.roomBond?.stopListening(actor);
      cancelIntimacy(actor);
      actor.route = [];
      actor.walkGoal = null;
      actor.nudgeYield = null;
      if (name === 'go_to_sofa') actor.pendingSeat = null;
    }
    if (!playerFree) {
      player.route = [];
      player.walkGoal = null;
    }
  }
  const show = { actor, name, age: 0, replanAt: 0, retaliation, working, playful, fallback, inPlace,
    windup: name === 'bull_charge' ? .62 : name === 'go_to_sofa' ? .23 : retaliation && name !== 'slap_launch' ? .34 : .13 };
  if (retaliation) {
    show.gesture = player.gesture;
    if (actor.seat && (comicImpacts.has(name) || name === 'sulking_turn')) {
      show.seat = actor.seat;
      show.seatFacing = actor.seat.slot?.facing ?? actor.facing;
    }
  }
  if (bullCharge) {
    show.bullCharge = true;
  }
  if (name === 'bull_charge') {
    show.aim = point(player);
    show.direction = normalize(player.x - actor.x, player.y - actor.y, actor.facing);
    const dx = player.x - actor.x;
    show.aimFacing = Math.abs(dx) >= .5 ? Math.sign(dx) : actor.facing || 1;
    releaseShowMotion(actor);
  }
  if (retaliation) faceRetaliation(scene, show);
  if (scene.handTrain) scene.handTrain.rally = null;
  scene.lightChatShow = show;
  const reply = name === 'sulking_turn' ? 'sulking' : name === 'nod_react' ? 'social' :
    name === 'go_to_sofa' ? 'sofaInvite' : playful || name === 'spin_celebrate' ? 'tease_playful' : 'retaliation';
  scene.context.voice?.(actor,reply,'interaction');
  setPhase(show, 'windup');
  return true;
}

export function lightChatLocks(scene, actor) {
  const show = scene.lightChatShow;
  if (!show) return false;
  if (show.phase === 'dizzy') return show.falls.has(actor);
  if (show.victims?.has(actor)) return true;
  if (show.inPlace && (actor.transition || actor.dash || isBeingPassed(actor, scene.actors))) return false;
  if (show.actor === actor) return lockedActions.has(show.name) || (show.retaliation && show.name === 'sulking_turn');
  if (show.name === 'bull_charge') return scene.player === actor && show.phase === 'charge';
  return scene.player === actor && show.name !== 'go_to_sofa' && lockedActions.has(show.name) &&
    !(show.name === 'chase_bonk' && (['windup', 'approach'].includes(show.phase) || show.missed));
}

export function finishLightChatShow(scene, completed = false) {
  const show = scene.lightChatShow;
  if (!show) return;
  if (!completed) scene.context.stopSoundOwner?.(show);
  if (show.groupFall || (show.phase === 'charge' && show.trainHit)) {
    separateChargeGroup(scene, show);
  }
  for (const row of new Set([show.actor, scene.player, ...(show.victims?.keys() ?? []), ...(show.falls?.keys() ?? [])])) {
    const active = row === scene.player || scene.companions.includes(row);
    if (active && lightChatLocks(scene, row) && !companionBusy(scene, row)) {
      releaseShowMotion(row);
      if (row !== show.actor && row !== scene.player) {
        row.nextAction = Math.max(row.nextAction ?? 0, scene.time + 2.5);
      }
    }
  }
  const held = show.sofaReservation;
  if (held && show.actor.pendingSeat === held) show.actor.pendingSeat = null;
  const transition = show.actor.transition;
  if (!completed && transition && (transition === show.seatExit || transition.reservation === held)) {
    scene.cancelSeatTransition(show.actor);
  }
  if (!completed && show.effects) scene.effects.effects = scene.effects.effects.filter(effect => !show.effects.has(effect));
  if (!completed || show.trainHit || show.bullCharge) {
    scene.effects.clearInteractions?.(show, { preserveOrbits: completed });
  }
  if ((!completed || show.bullCharge || show.trainHit) && show.cameraShake) scene.context.camera?.addShake?.(0, 0);
  if (show.trainHit) {
    const train = scene.handTrain;
    if (show.name === 'bull_charge') {
      const candidates = completed && show.falls?.has(scene.player)
        ? show.originalTrain.filter(row => train.has(row) && row !== show.actor) : [];
      train.clear();
      if (candidates.length) train.rally = { until: scene.time + 1, candidates };
    } else {
      train?.reform();
    }
    show.victims?.clear();
    if (scene.player.gesture === show.gesture) scene.player.gesture = null;
  }
  if (show.bullCharge) {
    show.fear = null;
    show.falls?.clear();
    if (show.stareReaction && show.actor.reaction === show.stareReaction) show.actor.reaction = null;
    if (scene.player.gesture === show.gesture) scene.player.gesture = null;
    show.actor.nextAction = Math.max(show.actor.nextAction ?? 0, scene.time + 5);
    show.actor.retaliationRestUntil = scene.time + 5;
    scene.invalidateVisuals?.();
  }
  if (!completed && show.name === 'slap_launch') scene.effects.clearDash(scene.player);
  if (completed && show.name === 'sulking_turn' && !companionBusy(scene, show.actor)) {
    cancelIntimacy(show.actor);
    show.actor.intimacy = { id: 'light-chat-sulk', name: 'tease_upset', manual: true, slot: 'pout',
      since: scene.time, until: scene.time + 8 };
    faceRetaliation(scene, show);
  }
  if (show.seat && show.actor.seat === show.seat) {
    setFacing(show.actor, show.seatFacing, { snapVisual: true });
  }
  scene.lightChatShow = null;
  if (scene.handTrain?.rally) scene.rallyCandidates();
}

function separateChargeGroup(scene, show) {
  const rows = [...(show.falls?.keys() ?? [scene.player, show.actor, ...show.victims.keys()])];
  const active = rows.filter(row => row === scene.player || (scene.companions.includes(row) &&
    !reserved(row) && !row.transition && !requiresAttention(scene, row) &&
    (row === show.actor || !companionBusy(scene, row))));
  const outside = scene.actors.filter(row => !active.includes(row));
  for (const [index, row] of active.entries()) {
    if (!active.some(other => other !== row && overlaps(row, other, fallGap)) &&
        !outside.some(other => show.releasedChargeVictims?.has(other) && overlaps(row, other, fallGap))) continue;
    const target = scatterTarget(row, show.direction, index % 2 ? -1 : 1, to =>
      safeStep(scene, row, to, outside) &&
      active.every(other => other === row || distance(to, other) >= row.radius + other.radius + fallGap));
    if (target) Object.assign(row, target);
  }
}

export function stepLightChatShow(scene, dt) {
  stepSofaWait(scene);
  const show = scene.lightChatShow;
  if (!show) return;
  const { actor, name } = show;
  const { player } = scene;
  if (scene.state.mode !== 'roam' || !scene.companions.includes(actor)) return finishLightChatShow(scene);
  releaseUnavailableVictims(scene, show);
  if ((show.retaliation && requiresAttention(scene, actor)) ||
      (show.bullCharge && (!scene.context.motion || scene.state.workbenchAttention || scene.context.lightChatPaused?.()))) {
    return finishLightChatShow(scene);
  }
  if (scene.state.workbenchAttention) {
    if (name === 'go_to_sofa' || show.phase === 'travel') return finishLightChatShow(scene);
    show.interruptedByAttention = true;
    return;
  }
  if (scene.context.lightChatPaused?.()) {
    if (name === 'go_to_sofa' || show.phase === 'travel') return finishLightChatShow(scene);
    return;
  }
  if (name === 'go_to_sofa' && unavailable(scene, actor)) return finishLightChatShow(scene);
  if (!show.working && (show.retaliation || !show.interruptedByAttention) && companionBusy(scene, actor)) {
    return finishLightChatShow(scene);
  }
  show.age += dt;
  if (show.phase === 'rush') return stepRush(scene, show, dt);
  if (show.phase === 'charge') return stepCharge(scene, show, dt);
  if (show.phase === 'brake') return stepBrake(scene, show, dt);
  if (show.phase === 'stare') {
    if (show.age >= stareDuration) finishLightChatShow(scene, true);
    else faceTarget(actor, player);
    return;
  }
  if (show.phase === 'dizzy') {
    stepDizzy(scene, show, dt);
    if (show.age >= impactDuration(show)) finishLightChatShow(scene, true);
    return;
  }
  if (show.phase === 'windup') {
    if (show.retaliation) faceRetaliation(scene, show);
    if (name === 'go_to_sofa') {
      if (!show.welcomed) {
        show.welcomed = true;
        playSofaWelcome(scene, actor, show);
      }
      if (show.age >= show.windup) beginSofaTravel(scene, show);
      return;
    }
    if (name === 'bull_charge' && !show.warning) {
      show.warning = true;
      chargeEffect(scene, show, 'warning', actor, actor.x, actor.y - (actor.height || 100) * .93);
      showSound(scene, show, 'bull_charge_windup');
    }
    if (name === 'bull_charge') {
      const scrape = show.scrapes ?? 0;
      if (scrape < 2 && show.age >= (scrape ? .412 : .128)) {
        show.scrapes = scrape + 1;
        chargeEffect(scene, show, 'slide', actor, actor.x - (actor.facing || 1) * 9, actor.y);
      }
    } else if (!show.windupSound && (comicImpacts.has(name))) {
      show.windupSound = true;
      showSound(scene, show, 'show_windup', actor, { action: name });
    }
    if (show.age < show.windup) return;
    if (name === 'bull_charge') return beginRush(scene, show);
    if (show.inPlace || !approachActions.has(name)) playImpact(scene, show);
    else setPhase(show, 'approach');
    return;
  }
  if (show.phase === 'approach') {
    const limit = name === 'chase_bonk' ? 3.5 : 1.7;
    const gap = actor.radius + player.radius;
    const contact = gap + 17;
    if (distance(actor, player) <= contact && clearSegment(actor, player, 6, FLOOR, scene.boxes) && !player.dash && !player.seat && !player.transition && !player.z) {
      scene.cancelInput(show.retaliation ? { playerOnly: true } : undefined);
      if (show.retaliation && !show.playful && impact[name].retreat) {
        const direction = normalize(player.x - actor.x, player.y - actor.y);
        const target = { x: player.x + direction.x * impact[name].retreat, y: player.y + direction.y * impact[name].retreat };
        const teammates = new Set(comicImpacts.has(name) ? trainMembers(scene, show) : []);
        if (!safeStep(scene, player, target, scene.actors.filter(row => !teammates.has(row)))) {
          show.name = show.fallback;
          show.inPlace = true;
          playImpact(scene, show);
          return;
        }
      }
      player.route = [];
      player.walkGoal = null;
      if (name === 'drag_to_pc') beginTravel(scene, show);
      else playImpact(scene, show);
    } else if (show.age >= limit) {
      if (name !== 'chase_bonk') {
        if (!show.retaliation) return settleWithNod(scene, show);
        show.name = show.fallback;
        show.inPlace = true;
        return playImpact(scene, show);
      }
      return finishLightChatShow(scene, true);
    } else {
      if (show.age >= show.replanAt) {
        show.route = routeNear(scene, actor, player, { front: true });
        show.replanAt = show.age + .18;
      }
      walk(scene, actor, show.route, dt, name === 'chase_bonk' ? 315 : 510);
    }
    return;
  }
  if (show.phase === 'travel') {
    if (name === 'go_to_sofa') return stepSofaTravel(scene, show, dt);
    if (player.dashCooldown > 0) player.dashCooldown = Math.max(0, player.dashCooldown - dt);
    if (player.dashRequested) {
      const canDash = !player.dashCooldown && !player.seat && !player.transition && !isBeingPassed(player, scene.actors);
      if (canDash) {
        finishLightChatShow(scene);
        player.dashRequested = true;
        return;
      }
      player.dashRequested = false;
    }
    return stepComputerTravel(scene, show, dt);
  }
  const cue = impact[name];
  if (!show.missed && cue.retreat && show.age - dt < (name === 'slap_launch' ? .94 : .32)) {
    const stride = retreatStride(name, show.age, dt, cue.retreat, show.travelled);
    const { x, y } = show.direction;
    const next = { x: player.x + x * stride, y: player.y + y * stride };
    const blockers = show.victims ? scene.actors.filter(row => !show.victims.has(row)) : scene.actors;
    const actual = show.victims ? clearTravel(stride, step => safeStep(scene, player, chargeStep(player, { x, y }, step), blockers)) :
      safeStep(scene, player, next) ? stride : 0;
    if (actual > 0) {
      show.travelled += actual;
      Object.assign(player, chargeStep(player, { x, y }, actual));
      if (name === 'tackle_pin') {
        const follow = { x: actor.x + x * actual, y: actor.y + y * actual };
        if (safeStep(scene, actor, follow)) Object.assign(actor, follow);
      }
    }
  }
  if (show.victims) stepComicVictims(scene, show, dt);
  if (!show.missed && !show.landed && (comicImpacts.has(name))) {
    const landingAt = landingTime[name] ?? .20;
    if (show.age >= landingAt) {
      show.landed = true;
      showSound(scene, show, 'comic_land', player);
      if (scene.context.motion) scene.effects.spawnInteraction?.('slide', player.x, player.y, { actor: player, owner: show });
    }
  }
  if (name === 'slap_launch' && !show.missed && !show.planted && show.age >= 1.04) {
    show.planted = true;
    if (scene.context.motion) chargeEffect(scene, show, 'plant', player, player.x, player.y);
  }
  const tail = show.victims?.size && name !== 'slap_launch' ? .15 : 0;
  if (show.age >= impactDuration(show) + tail) finishLightChatShow(scene, true);
}

function impactDuration(show) {
  return impact[show.name].duration - (show.retaliation && show.name !== 'slap_launch' ? 0 : show.windup);
}

function bodyPose(scene, actor) {
  const show = scene.lightChatShow;
  if (!show) return null;
  const { name, phase } = show;
  const partner = actor === show.actor;
  const victim = show.victims?.get(actor);
  if (!partner && actor !== scene.player && !victim) return null;
  if (name === 'go_to_sofa' && !partner) return null;
  const age = Math.max(0, show.age - (victim?.delay ?? 0));
  const facing = actor.facing || 1;
  const progress = Math.min(1, age / impactDuration(show));
  const pulse = Math.min(1, age / .1) * (1 - progress ** 1.6);
  if (name === 'go_to_sofa' && phase === 'windup') {
    return { slot: 'happy', z: actor.seat ? 0 : Math.sin(Math.PI * Math.min(1, age / .23)) * 12,
      lean: actor.seat ? 0 : facing * .08 * Math.sin(Math.PI * Math.min(1, age / .23)) };
  }
  if (name === 'nod_react') {
    if (!partner) return null;
    const u = phase === 'impact' ? progress : 0;
    const nod = arc(u, .02, .43) ** 2 + .66 * arc(u, .52, .94) ** 2;
    const native = scene.rigFor?.(actor)?.nativeFacing ?? 1;
    return { slot: 'happy', squash: .025 * nod, lean: facing * .012 * nod,
      joints: { head: { angle: native * .086 * nod, dy: 17 * nod } } };
  }
  if (phase === 'windup') {
    const raised = .3 + .7 * Math.min(1, age / show.windup);
    return partner ? { lean: -facing * .15 * raised, squash: .12 * raised } : null;
  }
  if (phase === 'approach') return partner ? {
    lean: facing * .15, z: 0,
  } : null;
  if (phase === 'travel') {
    const slot = name === 'go_to_sofa' ? 'happy' : undefined;
    return actor.moveBlend > .05 ? { slot, lean: .10 * facing, z: Math.abs(Math.sin(actor.walkPhase ?? 0)) * 4 } :
      slot ? { slot } : null;
  }
  if (show.missed) return partner ? { slot: 'surprise', lean: Math.sin(age * 20) * .08 } : null;
  const slot = partner ? impact[name].slot : victim && show.age >= victim.delay ? 'surprise' : undefined;
  const toward = Math.sign(show.direction?.x || 0) || facing;
  switch (name) {
    case 'slap_launch': {
      if (partner) return { slot, lean: toward * .32 * pulse };
      const flight = arc(age, 0, .40), landing = arc(age, .35, .55);
      const first = arc(age, .44, .69), second = arc(age, .71, .98);
      const native = scene.rigFor?.(actor)?.nativeFacing ?? 1;
      const local = toward * facing * native;
      return { slot, step: true, z: flight * 46, trail: age > 0 && age < .32,
        lean: toward * (.72 * flight + .18 * landing + .12 * first - .06 * second),
        squash: .14 * landing + .035 * arc(age, .97, 1.10),
        joints: {
          leg_l: { angle: -local * .24 * first, dx: local * 12 * first, dy: -28 * first },
          leg_r: { angle: -local * .21 * second, dx: local * 12 * second, dy: -24 * second },
          arm_l: { angle: .69 * flight + .95 * first + .51 * second, bend: .28 * (first + second) },
          arm_r: { angle: -.73 * flight - .56 * first - .94 * second, bend: -.28 * (first + second) },
          head: { angle: -local * .11 * landing },
        } };
    }
    case 'bonk_flatten':
    case 'chase_bonk': return partner ? { slot, lean: toward * .27 * pulse, z: 15 * pulse } :
      { slot, squash: .64 * pulse + recoil(age), lean: name === 'chase_bonk' ? toward * .23 * pulse : 0 };
    case 'tackle_pin': {
      if (partner) return { slot, lean: toward * .36 * pulse, z: 10 * pulse };
      const press = Math.min(1, age / .09) * (1 - Math.min(1, Math.max(0, (age - .40) / .24)));
      const crouch = Math.sin(Math.PI * Math.min(1, Math.max(0, (age - .48) / .26)));
      const hop = Math.sin(Math.PI * Math.min(1, Math.max(0, (age - .73) / .34)));
      return { slot, lean: toward * (.49 * press + .13 * crouch), squash: .44 * press + .16 * crouch - .04 * hop, z: 10 * hop };
    }
    case 'drag_to_pc': return { slot, lean: (partner ? -.19 : .12) * facing * pulse };
    case 'spin_celebrate': return partner ? { slot, facing: facing * Math.cos(age * 18), z: 29 * pulse,
      lean: Math.sin(age * 18) * .19 } : null;
    case 'sulking_turn': return partner ? { slot, lean: -.11 * facing * pulse, z: 8 * Math.max(0, Math.sin(age * 21)) } : null;
    default: return partner ? { slot, lean: .12 * facing * Math.sin(age * 17) * pulse, squash: .07 * pulse } : null;
  }
}

function recoil(age) {
  return Math.sin(age * 26) * .34 * Math.exp(-age * 6);
}

export function lightChatPose(scene, actor) {
  const show = scene.lightChatShow;
  if (!show) return null;
  const victim = show.victims?.get(actor);
  if (actor !== show.actor && actor !== scene.player && !victim && !show.falls?.has(actor)) return null;
  if (show.name === 'go_to_sofa' && actor !== show.actor) return null;
  if (show.name === 'bull_charge') return scene.context.motion ? bullChargePose(show, actor, scene.rigFor?.(actor)?.nativeFacing) : null;
  if (show.name === 'poke_back') return null;
  const { name, phase } = show;
  const age = show.age - (victim?.delay ?? 0);
  if (age < 0) return null;
  const partner = actor === show.actor;
  const body = bodyPose(scene, actor);
  if (!scene.context.motion) return body?.slot ? { slot: body.slot } : null;
  if (show.missed || name === 'nod_react' || (name === 'slap_launch' && !partner && phase === 'impact')) return body;
  if (phase === 'travel' && !(actor.moveBlend > .05)) return body;
  const { prepare, hit, receive } = gestures[name];
  const progress = Math.min(1, age / impactDuration(show));
  const strength = {
    windup: .3 + .7 * Math.min(1, age / show.windup),
    approach: .65 + Math.sin(age * 16) * .18,
    travel: .7 + Math.sin(age * 14) * .18,
    impact: Math.min(1, .68 + age * 10) * (1 - progress ** 1.8),
  }[phase];
  const angles = partner ? (phase === 'windup' ? prepare : hit) :
    (phase === 'impact' || phase === 'travel' ? receive : null);
  if (!angles) return body;
  // A left-facing source rig also mirrors its local arm angles and leading arm.
  const native = scene.rigFor?.(actor)?.nativeFacing ?? 1;
  const [left, right, head] = native < 0 ? [-angles[1], -angles[0], -angles[2]] : angles;
  const shake = !partner && phase === 'impact' && comicImpacts.has(name) ?
    Math.sin(age * 62) * 5 * Math.max(0, 1 - age / .2) : 0;
  return { ...body, x: (body?.x ?? 0) + shake, joints: {
    arm_l: { angle: left * strength },
    arm_r: { angle: right * strength },
    head: { angle: head * strength },
  } };
}

function bullChargePose(show, row, native = 1) {
  const { phase, age, actor } = show;
  const partner = row === actor;
  const forward = show.aimFacing ?? (Math.sign(show.direction?.x || 0) || row.facing || 1);
  const joints = (left, right, head, kick = 0) => ({
    arm_l: { angle: left }, arm_r: { angle: right }, head: { angle: head },
    leg_l: { angle: kick }, leg_r: { angle: -kick },
  });
  if (phase === 'windup') {
    const brace = Math.min(1, age / .18);
    return partner ? { slot: 'pout', lean: forward * .31 * brace, squash: .19 * brace,
      x: Math.sin(age * 75) * 2 * brace, joints: joints(.58 * brace, -.64 * brace, .28 * brace) } : null;
  }
  if (phase === 'rush' || phase === 'charge') {
    const victim = show.victims?.get(row);
    const stack = Math.min(1, age / gatherDuration);
    const stride = Math.sin((age - (victim?.delay ?? 0)) * 47);
    if (partner) return { slot: 'pout', lean: forward * .36, squash: .17, x: phase === 'charge' ? -forward * 12 : 0,
      trail: true,
      z: 3 * Math.abs(stride), joints: joints(.64 + stride * .3, -.66 + stride * .24, .24, stride * .35) };
    if (phase === 'charge') return { slot: 'surprise', lean: -forward * (.25 + stride * .08), squash: -.04,
      z: 15 + 10 * Math.abs(stride) + (victim?.lift ?? 0) * stack,
      x: forward * (victim ? 5 + victim.visualX * stack : 12) + Math.sin(age * 61 - (victim?.delay ?? 0) * 47) * 2.5,
      joints: joints(1.17 + stride * .53, -1.14 + stride * .48, -.19, stride * .54) };
    return null;
  }
  if (phase === 'brake') {
    const skid = Math.max(0, 1 - age / brakeDuration);
    const hair = { angle: native * .24 * skid };
    return partner ? { slot: 'surprise', lean: -forward * .42 * skid, squash: .1 * skid,
      joints: { ...joints(1.1 * skid, -1.18 * skid, -native * .22 * skid, .27 * skid),
        hair_back: hair, hair_l: hair, hair_r: hair } } : null;
  }
  if (phase === 'stare') {
    const breath = Math.sin(age * 5);
    return partner ? { slot: 'pout', lean: (row.facing || 1) * (.04 + .007 * breath),
      squash: .009 * breath, joints: joints(.33, -.40, native * (.11 + .014 * breath)) } : null;
  }
  const fall = show.falls?.get(row);
  if (!fall) return null;
  const down = Math.sin(Math.min(1, age / .23) * Math.PI / 2);
  const rise = Math.min(1, Math.max(0, (age - 1.06) / .32));
  const recline = down * (1 - rise * rise * (3 - 2 * rise));
  // Tilt the assembled body as a unit. Keep the foot pivot close to the floor.
  return { slot: partner ? undefined : 'surprise', lean: fall.direction * (1.50 * recline + recoil(age) * .24), squash: .10 * recline,
    z: 4 * recline + Math.sin(Math.PI * Math.min(1, age / .28)) * 12,
    joints: joints(.44 * recline, -.65 * recline, -.11 * recline, .15 * recline) };
}
