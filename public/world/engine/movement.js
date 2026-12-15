import { clearSegment, isWalkable, moveCircleWithSlide } from './collision.js';

export const WALK_SPEED = 255;
export const RUN_SPEED = 365;
export const COMPANION_SPEED = 130;
export const WORK_SPEED = 174;
export const TURN_DURATION = .15;
export const ROOM_DASH = Object.freeze({ duration: 1 / 6, distance: 116, cooldown: .6, invulnerability: 0 });
const GRAVITY = 780;
const JUMP_SPEED = 173;
const ease = (dt, seconds) => 1 - Math.exp(-dt / seconds);
const freeToMove = actor => !actor.seat && !actor.transition;
const CONTACT_EPSILON = 1e-8;
const penetration = (actor, other, point = actor) =>
  actor.radius + other.radius - Math.hypot(point.x - other.x, point.y - other.y);

// Sitting lifts the feet off the navigation plane. Standing stations and
// seat transitions occupy the floor, including the transition's exit.
export function groundPoints(actor) {
  if (actor.transition) {
    const exit = actor.transition.pushExit ? actor.transition.to : actor.transition.reservation?.slot?.exit;
    return exit ? [actor, exit] : [actor];
  }
  return actor.seat && (!actor.seat.slot || actor.seat.slot.pose === 'sit') ? [] : [actor];
}

function seatExit(actor) {
  return actor.seat?.slot?.pose === 'sit' ? actor.seat.slot.exit : null;
}

export function pathDistance(from, to, point) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const px = point.x - from.x;
  const py = point.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const along = lengthSquared ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared)) : 0;
  return Math.hypot(px - dx * along, py - dy * along);
}

export function dashLaneOccupied(actor, direction, travel, actors) {
  const end = { x: actor.x + direction.x * travel, y: actor.y + direction.y * travel };
  return actors.some(other => other !== actor && groundPoints(other).some(point =>
    pathDistance(actor, end, point) < actor.radius + other.radius));
}

export function dashApproaches(actor, point, radius) {
  const dash = actor.dash;
  if (!dash) return false;
  const passage = dash.passage;
  const clearance = actor.radius + radius - CONTACT_EPSILON;
  if (passage && passage.path.some((pos, i, path) => i &&
    pathDistance(path[i - 1], pos, point) < clearance)) return true;
  if (dash.breakThrough || dash.interrupted || passage?.retreat) return false;
  const end = {
    x: actor.x + dash.x * dash.speed * dash.remaining,
    y: actor.y + dash.y * dash.speed * dash.remaining,
  };
  return pathDistance(actor, end, point) < clearance;
}

function motionClear(from, to, point, previous, radius) {
  // The same relative segment is used by the interpolated render.
  const a = { x: from.x - previous.x, y: from.y - previous.y };
  const b = { x: to.x - point.x, y: to.y - point.y };
  return pathDistance(a, b, { x: 0, y: 0 }) >= Math.min(radius, Math.hypot(a.x, a.y)) - CONTACT_EPSILON;
}

function passageClear(other, from, to, radius) {
  const path = other.dash?.passage?.path;
  if (!path) return true;
  const landing = other.dash.breakThrough && other.dash.passage.landing;
  if (landing && [...landing].some(([actor, point]) =>
    !reservedPathClear(from, to, point, point, radius - other.radius + actor.radius, true))) return false;
  return path.every((point, i) => {
    if (!i) return true;
    const start = path[i - 1];
    const limit = Math.min(radius, pathDistance(start, point, from)) - CONTACT_EPSILON;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    const mx = to.x - from.x;
    const my = to.y - from.y;
    const cross = dx * my - dy * mx;
    if (cross && limit > 0) {
      const x = from.x - start.x;
      const y = from.y - start.y;
      const alongPath = (x * my - y * mx) / cross;
      const alongMove = (x * dy - y * dx) / cross;
      if (alongPath >= 0 && alongPath <= 1 && alongMove >= 0 && alongMove <= 1) return false;
    }
    return Math.min(pathDistance(start, point, to),
      pathDistance(from, to, start), pathDistance(from, to, point)) >= limit;
  });
}

export const isBeingPassed = (actor, actors) => actors.some(other => other.dash?.passage?.through.has(actor));

export function groundMotionClear(actor, next, actors, { includeReservedExit = true, from = actor } = {}) {
  return actors.every(other => {
    if (other === actor) return true;
    if (other.dash?.breakThrough) return passageClear(other, from, next, actor.radius + other.radius);
    const points = includeReservedExit ? groundPoints(other) : groundPoints(other).filter(point => point === other);
    const radius = actor.radius + other.radius;
    const transition = other.transition;
    const reservePath = transition?.to && (transition.pushExit || includeReservedExit);
    return (!reservePath || reservedPathClear(from, next, other, transition.to, radius, true)) &&
      passageClear(other, from, next, radius) && points.every(point => {
      const previous = point === other ? other.previous ?? other : point;
      return motionClear(from, next, point, previous, radius);
    });
  });
}

export function hasOpenYieldSpace(point, radius, floor, boxes) {
  return ['x', 'y'].every(axis => {
    const free = sign => {
      const clear = length => clearSegment(point, { ...point, [axis]: point[axis] + sign * length }, radius, floor, boxes);
      if (clear(32)) return 32;
      let low = 0, high = 32;
      for (let i = 0; i < 16; i++) {
        const mid = (low + high) / 2;
        if (clear(mid)) low = mid;
        else high = mid;
      }
      return low;
    };
    return free(1) + free(-1) >= 24;
  });
}

function segmentDistance(a, b, c, d) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const ex = d.x - c.x, ey = d.y - c.y;
  const cross = dx * ey - dy * ex;
  if (cross) {
    const x = c.x - a.x, y = c.y - a.y;
    const t = (x * ey - y * ex) / cross, u = (x * dy - y * dx) / cross;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(pathDistance(a, b, c), pathDistance(a, b, d),
    pathDistance(c, d, a), pathDistance(c, d, b));
}

function reservedPathClear(from, to, start, end, limit, allowExit) {
  const clearance = allowExit ? Math.min(limit, pathDistance(start, end, from)) : limit;
  return segmentDistance(from, to, start, end) >= clearance - CONTACT_EPSILON;
}

function reservedSlotClear(other, from, to, limit, allowExit = false) {
  const slot = (other.seat || other.pendingSeat || other.transition?.reservation)?.slot;
  return [slot?.entry, slot?.exit, other.transition?.pushExit ? other.transition.to : null]
    .every(point => !point || reservedPathClear(from, to, point, point, limit, allowExit));
}

export function seatReservationsClear(actor, from, to, actors) {
  return actors.every(other => other === actor ||
    reservedSlotClear(other, from, to, actor.radius + other.radius - CONTACT_EPSILON));
}

export function pushSegmentClear(actor, from, to, floor, boxes, actors, { seatExit = false, allowExit = false } = {}) {
  const r = actor.radius;
  if (!isWalkable(to, r, floor, boxes) ||
      !(seatExit || clearSegment(from, to, r, floor, boxes)) ||
      !groundMotionClear(actor, to, actors, { from })) return false;
  return actors.every(other => {
    if (other === actor) return true;
    const limit = r + other.radius - CONTACT_EPSILON;
    if (!reservedSlotClear(other, from, to, limit, allowExit)) return false;
    if (groundPoints(other).includes(other)) {
      const prev = other.previous ?? other;
      const start = { x: from.x - prev.x, y: from.y - prev.y };
      const end = { x: to.x - other.x, y: to.y - other.y };
      if (pathDistance(start, end, { x: 0, y: 0 }) < limit) return false;
    }
    const dash = other.dash;
    const path = dash?.passage?.path;
    if (path?.some((point, i) => i && !reservedPathClear(from, to, path[i - 1], point, limit, allowExit))) return false;
    if (!dash || dash.interrupted || dash.passage?.retreat) return true;
    const end = { x: other.x + dash.x * dash.speed * dash.remaining,
      y: other.y + dash.y * dash.speed * dash.remaining };
    return reservedPathClear(from, to, other, end, limit, allowExit);
  });
}

export function safeYieldSegmentClear(actor, from, to, floor, boxes, actors) {
  if (!pushSegmentClear(actor, from, to, floor, boxes, actors)) return false;
  const dx = to.x - from.x, dy = to.y - from.y;
  const segments = Math.max(2, 2 * Math.ceil(Math.hypot(dx, dy) / 12));
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    if (!hasOpenYieldSpace({ x: from.x + dx * t, y: from.y + dy * t }, actor.radius, floor, boxes)) return false;
  }
  return true;
}

// First circle contact along a single proposed displacement.
export function pushContact(actor, next, actors, canContact = other => groundPoints(other).includes(other)) {
  let hit = null;
  const dx = next.x - actor.x, dy = next.y - actor.y;
  const squared = dx * dx + dy * dy;
  if (!squared) return null;
  for (const other of actors) {
    if (other === actor || !canContact(other)) continue;
    const x = other.x - actor.x, y = other.y - actor.y;
    const projection = x * dx + y * dy;
    if (projection <= 0) continue;
    const radius = actor.radius + other.radius;
    const gap = x * x + y * y - radius * radius;
    const discriminant = projection * projection - squared * gap;
    if (discriminant <= 0) continue;
    const t = Math.max(0, (projection - Math.sqrt(discriminant)) / squared);
    if (t >= 1 || (hit && (t > hit.t || (t === hit.t && other.id >= hit.actor.id)))) continue;
    hit = { actor: other, t, point: { x: actor.x + dx * t, y: actor.y + dy * t } };
  }
  return hit;
}

const displacement = (from, to) => ({ x: to.x - from.x, y: to.y - from.y });
const lengthOf = vector => Math.hypot(vector.x, vector.y);
const translated = (from, vector, scale = 1) => ({ x: from.x + vector.x * scale, y: from.y + vector.y * scale });

export const PUSH_SPEED_FLOOR = .25;

// Advance to first contact at walking speed, then solve the rest of this tick
// as a series of shared translations. New contacts join at their swept hit.
export function planHardPush(player, contact, direction, speed, dt, floor, boxes, actors, canPush,
  walkingIntent = () => null) {
  const members = new Map();
  const positions = new Map([[player, contact.point]]);
  const position = actor => positions.get(actor) ?? actor;
  const clear = (actor, from, to, others) =>
    pushSegmentClear(actor, from, to, floor, boxes, others, { allowExit: actor === player });
  const clearApproach = point => clear(player, player, point, actors);
  if (!clearApproach(contact.point)) {
    return { next: clippedMove(player, contact.point, clearApproach), contacts: [], moves: [], intents: members };
  }
  const add = actor => {
    members.set(actor, walkingIntent(actor));
    positions.set(actor, actor);
  };
  add(contact.actor);
  let remaining = dt * (1 - contact.t);
  while (remaining > 1e-8) {
    // Exact contacts ahead of each member must count even when the first
    // pair cancels out and would otherwise have no displacement to sweep.
    for (const actor of positions.keys()) {
      if (actor !== player && !canPush(actor)) continue;
      const at = position(actor);
      for (const other of actors) {
        if (positions.has(other) || !canPush(other)) continue;
        const offset = displacement(at, other);
        const gap = lengthOf(offset);
        if (gap > actor.radius + other.radius + 1e-6) continue;
        const ahead = dot(direction, offset);
        const intent = ahead < -gap * .35 && walkingIntent(other);
        if (ahead > gap * .35 || intent && dot(intent, offset) < -gap * .35) add(other);
      }
    }
    const projection = (1 + [...members.values()].reduce((sum, intent) =>
      sum + (intent ? dot(intent, direction) : 0), 0)) / positions.size;
    if (Math.abs(projection) < 1e-8) break;
    const stride = Math.sign(projection) * Math.max(PUSH_SPEED_FLOOR, Math.abs(projection)) * speed * remaining;
    const requested = translated({ x: 0, y: 0 }, direction, stride);
    const slide = (actor, vector) => moveCircleWithSlide(position(actor), vector, actor.radius, floor, boxes);
    const staticClear = vector => [...positions].every(([actor, from]) => {
      const to = translated(from, vector);
      const allowed = slide(actor, vector);
      return lengthOf(displacement(allowed, to)) < 1e-7 && clearSegment(from, to, actor.radius, floor, boxes);
    });
    // Use a common tangent when a member is pinned on one axis.
    const candidates = [requested, { x: requested.x, y: 0 }, { x: 0, y: requested.y }]
      .map(vector => staticClear(vector) ? vector :
        clippedMove({ x: 0, y: 0 }, vector, staticClear))
      .sort((a, b) => dot(b, requested) - dot(a, requested));
    const vector = candidates[0];
    if (lengthOf(vector) <= 1e-8) break;
    const outsiders = actors.filter(actor => !positions.has(actor));
    let impact = null;
    for (const [actor, from] of positions) {
      const hit = pushContact({ id: actor.id, radius: actor.radius, x: from.x, y: from.y },
        translated(from, vector), outsiders);
      if (hit && (!impact || hit.t < impact.t || (hit.t === impact.t && hit.actor.id < impact.actor.id))) impact = hit;
    }
    const share = impact?.t ?? 1;
    const segment = translated({ x: 0, y: 0 }, vector, share);
    const sweepClear = shift => [...positions].every(([actor, from]) =>
      clear(actor, from, translated(from, shift), outsiders));
    const shift = sweepClear(segment) ? segment : clippedMove({ x: 0, y: 0 }, segment, sweepClear);
    for (const [actor, from] of positions) positions.set(actor, translated(from, shift));
    if (!impact || shift !== segment || !canPush(impact.actor)) break;
    add(impact.actor);
    remaining *= 1 - share;
  }
  // Interpolation uses one straight relative sweep across the whole tick.
  // Check it again after assembling all substeps and preserve reservations.
  const endpoints = [...positions].map(([actor, to]) => ({
    actor, point: { ...actor, ...to, previous: actor.previous ?? actor },
  }));
  const valid = endpoints.every(({ actor, point }) => {
    const others = actors.filter(other => other !== actor && !positions.has(other));
    const neighbors = endpoints.filter(row => row.actor !== actor);
    return clear(actor, actor, point, [...others, ...neighbors.map(row => row.point)]);
  });
  return {
    next: valid ? position(player) : contact.point,
    contacts: [...members.keys()],
    moves: valid ? [...members.keys()].map(actor => [actor, position(actor)]) : [],
    intents: members,
  };
}

export function commitPushedCompanion(actor, next, dt, intent) {
  const dx = next.x - actor.x, dy = next.y - actor.y;
  actor.vx = dx / dt;
  actor.vy = dy / dt;
  if (intent) {
    if (Math.abs(intent.x) > .05) actor.facing = Math.sign(intent.x);
    actor.visualFacing = actor.facing;
    return commitMove(actor, next, dt, COMPANION_SPEED, { manual: true, desiredDirection: intent, aimFacing: actor.facing });
  }
  const moved = Math.hypot(dx, dy);
  actor.x = next.x;
  actor.y = next.y;
  actor.moveBlend = actor.plantedGait = 0;
  actor.lean = Math.max(-.075, Math.min(.075, -dx / dt / 2100));
  return moved;
}

export function planSafeYield(actor, pushDir, floor, boxes, actors, preferredSide = 1) {
  if (!hasOpenYieldSpace(actor, actor.radius, floor, boxes)) return null;
  const heading = Math.atan2(pushDir.y, pushDir.x);
  for (const angle of [65, 80, 50, 95]) {
    for (const side of [preferredSide, -preferredSide]) {
      const offset = angle * side * Math.PI / 180;
      for (const length of [38, 30, 24]) {
        if (Math.abs(length * Math.sin(offset)) < 18) continue;
        const target = { x: actor.x + length * Math.cos(heading + offset),
          y: actor.y + length * Math.sin(heading + offset) };
        if (safeYieldSegmentClear(actor, actor, target, floor, boxes, actors)) return target;
      }
    }
  }
  return null;
}

function clippedMove(actor, next, clear) {
  const at = fraction => ({
    x: actor.x + (next.x - actor.x) * fraction,
    y: actor.y + (next.y - actor.y) * fraction,
  });
  let low = 0;
  let high = 1;
  for (let i = 0; i < 10; i++) {
    const mid = (low + high) / 2;
    if (clear(at(mid))) low = mid;
    else high = mid;
  }
  return at(low);
}

const FORWARD_AVOIDANCE = [30, 60, 90].map(degrees => degrees * Math.PI / 180);
const REVERSE_AVOIDANCE = [120, 150].map(degrees => degrees * Math.PI / 180);
const dot = (a, b) => a.x * b.x + a.y * b.y;
const earlierWalker = (a, b) => (a.id ?? '') < (b.id ?? '');
const doorLayouts = new WeakMap();

function doorSide(actor, door) {
  const goal = actor.walkTarget;
  if (!goal || !freeToMove(actor) || actor.dash) return 0;
  const { along, across, min, max, center, width } = door;
  if (width <= actor.radius * 2 || width > actor.radius * 2 + 2 ||
      Math.abs(actor[across] - center) > actor.radius * 5) return 0;
  const from = actor[along];
  const to = goal[along];
  let side;
  if (from >= min - actor.radius * 9 && from < max && to >= max + actor.radius) side = -1;
  else if (from <= max + actor.radius * 9 && from > min && to <= min - actor.radius) side = 1;
  else return 0;
  if (actor.walkDoor !== door) {
    const mouth = side < 0 ? min : max;
    const fraction = Math.max(0, (mouth - from) / (to - from));
    const lateral = actor[across] + fraction * (goal[across] - actor[across]);
    if (Math.abs(lateral - center) > width / 2 + actor.radius) return 0;
  }
  return side;
}

function narrowDoors(boxes, radius) {
  // The room replaces its box array when the furniture changes.
  let layout = doorLayouts.get(boxes);
  if (!layout || layout.count !== boxes.length) {
    layout = { count: boxes.length, byRadius: new Map() };
    doorLayouts.set(boxes, layout);
  }
  if (layout.byRadius.has(radius)) return layout.byRadius.get(radius);
  const doors = [];
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    for (const [along, across, near, far, lo, hi] of [
      ['x', 'y', 'left', 'right', 'top', 'bottom'],
      ['y', 'x', 'top', 'bottom', 'left', 'right'],
    ]) {
      const [first, last] = a[lo] <= b[lo] ? [a, b] : [b, a];
      const width = last[lo] - first[hi];
      if (width <= radius * 2 || width > radius * 2 + 2) continue;
      const min = Math.max(a[near], b[near]);
      const max = Math.min(a[far], b[far]);
      if (min < max) doors.push({ along, across, min, max, center: (first[hi] + last[lo]) / 2, width });
    }
  }
  layout.byRadius.set(radius, doors);
  return doors;
}

function stillCrossing({ owner, approach, along, min, max }) {
  if (!owner?.walkTarget || !freeToMove(owner) || owner.dash) return false;
  const exit = approach < 0 ? max : min;
  return (exit - owner.walkTarget[along]) * approach >= owner.radius &&
    (exit - owner[along]) * approach < owner.radius * 5;
}

function walkAtNarrowDoor(actor, actors, floor, boxes) {
  if (!actor.walkTarget || boxes.length < 2) return null;
  const existing = actor.walkDoor || actors.find(row => row.walkDoor?.boxes === boxes &&
    doorSide(actor, row.walkDoor))?.walkDoor;
  const doors = existing ? [existing] : narrowDoors(boxes, actor.radius);
  let door;
  for (const candidate of doors) {
    if (!doorSide(actor, candidate) && (candidate.owner !== actor || !stillCrossing(candidate))) continue;
    const walkers = actors.map(row => [row, doorSide(row, candidate)]).filter(([, side]) => side);
    if (!existing && ![-1, 1].some(end => walkers.filter(([, side]) => side === end).length > 1)) continue;
    door = existing || { ...candidate, boxes, holds: new Map() };
    if (actors.includes(door.owner) && door.owner.walkDoor === door && stillCrossing(door)) break;
    // Let an actor already in the passage clear it before admitting the next.
    const inside = walkers.filter(([row]) => row[door.along] > door.min && row[door.along] < door.max);
    if (inside.length > 1 || !walkers.length) { door = null; continue; }
    const [owner, approach] = inside[0] || walkers.reduce((a, b) => earlierWalker(b[0], a[0]) ? b : a);
    Object.assign(door, { owner, approach });
    door.holds.delete(owner);
    owner.walkDoor = door;
    break;
  }
  actor.walkDoor = door || null;
  if (!door) return null;
  const { owner, along, across, min, max, center, approach, holds } = door;
  actor.walkYield = null;
  const point = (longitudinal, lateral) => ({ [along]: longitudinal, [across]: lateral });
  const edge = side => side < 0 ? min : max;
  if (actor === owner) {
    const entry = edge(approach) + approach * (actor.radius + 1);
    const exit = edge(-approach) - approach * (actor.radius + 1);
    if ((actor[along] - exit) * approach <= 0) return null;
    const through = point(exit, center);
    const lip = point(entry, center);
    const clear = (from, to) => clearSegment(from, to, actor.radius, floor, boxes) &&
      actors.every(row => row === actor || groundPoints(row).every(pos =>
        pathDistance(from, to, pos) >= actor.radius + row.radius - CONTACT_EPSILON));
    if (clear(actor, through)) return through;
    if (clear(actor, lip)) return lip;
    const margin = actor.radius * 2 + 1;
    const offsets = [actor[across], center + margin, center - margin];
    for (const offset of offsets) {
      const turn = point(entry, offset);
      if (!clear(turn, lip)) continue;
      if (clear(actor, turn)) return turn;
      const lateral = point(actor[along], offset);
      if (clear(actor, lateral) && clear(lateral, turn)) return lateral;
    }
    return actor;
  }
  const side = doorSide(actor, door);
  const clearance = actor.radius + owner.radius;
  const parkingEdge = edge(side) + side * (actor.radius + 1);
  const parking = side * actor[along] < side * parkingEdge ? parkingEdge : actor[along];
  if (!holds.has(actor)) {
    const offset = actor[across] - center;
    const preferred = Math.sign(offset) || 1;
    const hold = [clearance * 2 + 2, clearance + 2].flatMap(margin =>
      [preferred, -preferred].map(sign => point(parking, center + sign * margin)))
      .find(target => clearSegment(point(parking, actor[across]), target, actor.radius, floor, boxes));
    if (hold) holds.set(actor, hold);
  }
  if (parking !== actor[along]) return point(parking, actor[across]);
  return holds.get(actor) || actor;
}

function yieldInPassage(actor, direction, step, floor, boxes, actors, clear) {
  const yieldTo = actor.walkYield;
  if (!yieldTo) return null;
  const { request, leader } = yieldTo;
  const { axis, other } = request;
  const offsetTo = row => ({ x: row.x - actor.x, y: row.y - actor.y });
  const lead = leader && dot(offsetTo(leader), axis);
  // A predecessor that has fallen behind can no longer control re-entry.
  const waitingBehind = actors.includes(leader) && freeToMove(leader) && leader.walkHeading &&
    dot(leader.walkHeading, axis) > 0 && lead >= 0 && lead < actor.radius + leader.radius;
  const approaching = row => {
    if (row === actor || !freeToMove(row) || row.dash || row.walkYield ||
        !row.walkHeading || dot(row.walkHeading, axis) >= -.5) return false;
    const offset = offsetTo(row);
    const ahead = dot(offset, axis);
    const lateral = Math.abs(offset.x * axis.y - offset.y * axis.x);
    const space = actor.radius + row.radius;
    return ahead >= (request.opposingQueue ? -space : 0) && ahead <= space * 3 &&
      lateral <= space + actor.radius + 6;
  };
  const offset = offsetTo(other);
  const ahead = dot(offset, axis);
  const lateral = Math.abs(offset.x * axis.y - offset.y * axis.x);
  const space = actor.radius + other.radius;
  const primary = actors.includes(other) && freeToMove(other) && other.walkHeading &&
    dot(other.walkHeading, axis) < 0 && ahead >= 0 && lateral <= space * 2 + 4;
  // A following walker needs space to go around a teammate who has stopped.
  if (!request.opposingQueue && primary && actors.some(row => row !== other && approaching(row))) {
    request.opposingQueue = true;
  }
  const oncoming = (request.opposingQueue && actors.find(approaching)) || (primary && other);
  if ((!oncoming && !waitingBehind) || dot(direction, axis) <= 0) {
    actor.walkYield = null;
    return null;
  }
  if (!oncoming && waitingBehind) return actor;
  if (!yieldTo.pullout) {
    const clearance = actor.radius + oncoming.radius + 4;
    const backoff = Math.min(actor.radius / 2, 6);
    const offsets = request.opposingQueue ? [clearance + actor.radius, clearance] : [clearance];
    for (const side of [1, -1]) {
      const pocket = offsets.map(offset => ({
        x: actor.x - axis.y * offset * side - axis.x * backoff,
        y: actor.y + axis.x * offset * side - axis.y * backoff,
      })).find(point => clear(point) && clearSegment(actor, point, actor.radius, floor, boxes));
      if (pocket) { yieldTo.pullout = pocket; break; }
    }
  }
  const target = yieldTo.pullout;
  const dx = target ? target.x - actor.x : -axis.x;
  const dy = target ? target.y - actor.y : -axis.y;
  const length = Math.hypot(dx, dy);
  if (!length) return actor;
  const f = Math.min(step, target ? length : step) / length;
  const delta = { x: dx * f, y: dy * f };
  // A recorded encounter axis may graze a jamb as the actor backs out.
  const next = moveCircleWithSlide(actor, delta, actor.radius, floor, boxes, { guide: false });
  const usable = point => Math.hypot(point.x - actor.x, point.y - actor.y) > CONTACT_EPSILON &&
    clearSegment(actor, point, actor.radius, floor, boxes);
  const retreat = usable(next) ? next : [
    moveCircleWithSlide(actor, { x: delta.x, y: 0 }, actor.radius, floor, boxes, { guide: false }),
    moveCircleWithSlide(actor, { x: 0, y: delta.y }, actor.radius, floor, boxes, { guide: false }),
  ].find(usable);
  if (retreat && clear(retreat)) return retreat;
  if (target) {
    yieldTo.pullout = null;
    return actor;
  }
  if (retreat) {
    // A queue retreats away from the oncoming walker. Follow only blockers
    // behind us along that axis, so the request cannot loop back up the queue.
    const blocker = actors.find(row => row !== actor && row !== oncoming && freeToMove(row) &&
      !row.dash && !row.manualWalking && !row.walkYield && row.walkHeading && dot(row.walkHeading, axis) > .5 &&
      dot(offsetTo(row), axis) < 0 &&
      !groundMotionClear(actor, retreat, [row], { from: actor.previous ?? actor }));
    if (blocker) blocker.walkYield = { request, leader: actor, pullout: null };
  }
  return actor;
}

function manualDetour(actor, next, step, floor, boxes, actors, clear) {
  const unit = actor.walkHeading;
  const blocker = actors.find(row => row !== actor &&
    !groundMotionClear(actor, next, [row], { from: actor.previous ?? actor }));
  if (!blocker) return null;
  const offset = (forward, across) => ({
    x: actor.x + unit.x * forward - unit.y * across,
    y: actor.y + unit.y * forward + unit.x * across,
  });
  const point = groundPoints(blocker).find(point =>
    pathDistance(actor, next, point) < actor.radius + blocker.radius) || blocker;
  const reach = actor.radius + blocker.radius + 2;
  const delta = { x: point.x - actor.x, y: point.y - actor.y };
  const lateral = -delta.x * unit.y + delta.y * unit.x;
  const forward = Math.max(step, dot(delta, unit) + reach);
  const staticClear = (from, to) => clearSegment(from, to, actor.radius, floor, boxes) &&
    actors.every(row => row === actor || groundPoints(row).every(point =>
      pathDistance(from, to, point) >= Math.min(actor.radius + row.radius,
        Math.hypot(from.x - point.x, from.y - point.y)) - CONTACT_EPSILON));
  const hasExit = side => {
    // Check room to continue past the blocker before committing to a side.
    const across = side * Math.max(step, reach + lateral * side);
    const corner = offset(0, across);
    return staticClear(actor, corner) && staticClear(corner, offset(forward, across));
  };
  const locked = actor.manualDetour;
  const sides = locked?.blocker === blocker ? [locked.side] : [1, -1];
  for (const side of sides) {
    if (!hasExit(side)) continue;
    for (const angle of FORWARD_AVOIDANCE) {
      const target = offset(step * Math.cos(angle), side * step * Math.sin(angle));
      if (!clear(target) || !clearSegment(actor, target, actor.radius, floor, boxes)) continue;
      actor.manualDetour = { blocker, side };
      return target;
    }
  }
  return null;
}

function avoidActors(actor, next, direction, step, floor, boxes, actors, manual, { noReverse = false } = {}) {
  const clear = point => groundMotionClear(actor, point, actors, { from: actor.previous ?? actor });
  const unit = actor.walkHeading;
  if (actor.walkYield && step && unit) {
    const detour = yieldInPassage(actor, unit, step, floor, boxes, actors, clear);
    if (detour) {
      const backing = (detour.x - actor.x) * unit.x + (detour.y - actor.y) * unit.y < -CONTACT_EPSILON;
      return backing ? { ...detour, steeringBack: true } : detour;
    }
  }
  if (clear(next)) {
    const blocker = actor.manualDetour?.blocker;
    if (blocker && (!actors.includes(blocker) || !groundPoints(blocker).some(point =>
      (point.x - next.x) * unit.x + (point.y - next.y) * unit.y >= 0))) actor.manualDetour = null;
    actor.avoidDetour = null;
    return next;
  }
  const clipped = clippedMove(actor, next, clear);
  if (!step) return clipped;
  if (manual) return manualDetour(actor, next, step, floor, boxes, actors, clear) ?? clipped;
  const bearing = Math.atan2(direction.y, direction.x);
  const preferred = actor.avoidDetour?.side || 1;
  const sides = [preferred, -preferred];
  // Screen-space y increases downwards. Prefer forward deflections on the
  // committed side first, then the opposite forward side, before reversing.
  for (const side of sides) {
    for (const angle of FORWARD_AVOIDANCE) {
      const heading = bearing + angle * side;
      const target = { x: actor.x + Math.cos(heading) * step, y: actor.y + Math.sin(heading) * step };
      if (clear(target) && clearSegment(actor, target, actor.radius, floor, boxes)) {
        actor.avoidDetour = { side, ttl: .45 };
        return target;
      }
    }
  }
  if (!noReverse) {
    for (const side of sides) {
      for (const angle of REVERSE_AVOIDANCE) {
        const heading = bearing + angle * side;
        const target = { x: actor.x + Math.cos(heading) * step, y: actor.y + Math.sin(heading) * step, steeringBack: true };
        if (clear(target) && clearSegment(actor, target, actor.radius, floor, boxes)) {
          actor.avoidDetour = { side, ttl: .45 };
          return target;
        }
      }
    }
  }
  // In a one-person passage a side step cannot clear both circles. Give
  // the actor with the earlier ID priority until they pass a side pocket.
  if (unit && Math.hypot(clipped.x - actor.x, clipped.y - actor.y) < step * .2) {
    const other = actors.find(other => other !== actor && earlierWalker(other, actor) &&
      freeToMove(other) && !other.dash && other.walkHeading && dot(unit, other.walkHeading) < -.5 &&
      !groundMotionClear(actor, next, [other], { from: actor.previous ?? actor }));
    if (other) {
      actor.walkYield = { request: { other, axis: unit }, pullout: null };
      const detour = yieldInPassage(actor, unit, step, floor, boxes, actors, clear);
      if (detour) {
        const backing = (detour.x - actor.x) * unit.x + (detour.y - actor.y) * unit.y < -CONTACT_EPSILON;
        return backing ? { ...detour, steeringBack: true } : detour;
      }
      return clipped;
    }
  }
  return clipped;
}

function trackFacing(actor, facing) {
  if (facing === actor.lastFacing) return;
  actor.lastFacing = facing;
  actor.turnElapsed = 0;
  if (actor.previous) actor.previous.turnElapsed = 0;
}

export function setFacing(actor, direction, { snapVisual = false } = {}) {
  const facing = Math.sign(direction);
  if (!facing) return;
  actor.lastFacing ??= Math.sign(actor.facing || 1);
  actor.facing = facing;
  trackFacing(actor, facing);
  if (snapVisual) {
    actor.visualFacing = facing;
    if (actor.previous) actor.previous.visualFacing = facing;
  }
}

const stillTurn = Object.freeze({ hop: 0, scaleX: 1, scaleY: 1 });

export function turnEffect(actor, motion = true) {
  const elapsed = actor.turnElapsed ?? TURN_DURATION;
  if (!motion || elapsed >= TURN_DURATION) return stillTurn;
  const t = elapsed / TURN_DURATION;
  const wave = -.12 * (1 - t) ** 2 * (1 - 4.6 * t);
  return { hop: actor.seat?.slot?.pose === 'sit' ? 0 : Math.sin(Math.PI * t) * 4,
    scaleX: 1 + wave, scaleY: 1 - wave * .35 };
}

export function rememberPosition(actor) {
  actor.previous = { x: actor.x, y: actor.y, z: actor.z, visualFacing: actor.visualFacing,
    turnElapsed: actor.turnElapsed, intimacyVisualX: actor.intimacyVisualX, intimacyVisualLean: actor.intimacyVisualLean };
}

export function resetMovement(actor, point = actor, { resetCooldown = true } = {}) {
  cancelDash(actor, { resetCooldown });
  Object.assign(actor, { x: point.x, y: point.y, vx: 0, vy: 0, z: 0, vz: 0,
    moveBlend: 0, lean: 0, landSquash: 0, visualFacing: actor.facing, recoveryOffset: null, rigMotion: null,
    lastFacing: Math.sign(actor.facing || 1), turnElapsed: TURN_DURATION, intimacyVisualX: 0, intimacyVisualLean: 0,
    walkHeading: null, walkYield: null, walkTarget: null, walkDoor: null,
    manualWalking: false, manualDetour: null, avoidDetour: null, facingHold: 0, facingCommitX: 0,
    plantedGait: 0, pushPose: null, pushContest: null });
  rememberPosition(actor);
}

export function moveActor(actor, input, speed, dt, floor, boxes,
  { waypoint, dust, arcade = false, aimFacing, actors = [], manual = false, coasting = false,
    stabilizeFacing = false, noReverse = false, push } = {}) {
  manual = manual && !!(input.x || input.y);
  const wasManual = actor.manualWalking;
  const previousHeading = actor.walkHeading;
  actor.manualWalking = manual;
  if (manual) actor.walkYield = null;
  else actor.manualDetour = null;
  if (actor.avoidDetour) {
    actor.avoidDetour.ttl -= dt;
    if (actor.avoidDetour.ttl <= 0) actor.avoidDetour = null;
  }
  const options = { dust, arcade, aimFacing, manual, coasting, stabilizeFacing };
  if (isBeingPassed(actor, actors)) {
    actor.vx = actor.vy = 0;
    return { moved: commitMove(actor, actor, dt, speed, options), arrived: false, blocked: true };
  }
  actor.walkTarget = waypoint || null;
  if (!waypoint || actor.walkDoor?.boxes !== boxes) actor.walkDoor = null;
  const doorTarget = manual ? null : walkAtNarrowDoor(actor, actors, floor, boxes);
  if (doorTarget) input = { x: doorTarget.x - actor.x, y: doorTarget.y - actor.y };
  const length = Math.hypot(input.x, input.y);
  actor.walkHeading = length ? { x: input.x / length, y: input.y / length } : null;
  if (manual && (!wasManual || !previousHeading || dot(actor.walkHeading, previousHeading) < .999)) actor.manualDetour = null;
  if (!length) actor.walkYield = actor.avoidDetour = null;
  const desiredSpeed = waypoint ? Math.min(speed, Math.sqrt(2 * 2020 * length)) : speed;
  const tx = length ? input.x * desiredSpeed / length : 0;
  const ty = length ? input.y * desiredSpeed / length : 0;
  const ax = tx - actor.vx;
  const ay = ty - actor.vy;
  const change = Math.hypot(ax, ay);
  const reversing = actor.vx * tx + actor.vy * ty < 0;
  const rate = reversing ? 3340 : length ? 2330 : 2020;
  const gain = arcade ? 1 : change ? Math.min(1, rate * dt / change) : 0;
  actor.vx += ax * gain;
  actor.vy += ay * gain;

  const delta = { x: actor.vx * dt, y: actor.vy * dt };
  const target = doorTarget || waypoint;
  const snaps = target && length <= Math.hypot(delta.x, delta.y) &&
    clearSegment(actor, target, actor.radius, floor, boxes);
  let next = snaps ? { ...target, normal: { x: 0, y: 0 } }
    : moveCircleWithSlide(actor, delta, actor.radius, floor, boxes, { guide: !waypoint });
  if (!snaps && !clearSegment(actor, next, actor.radius, floor, boxes)) {
    next = clippedMove(actor, next, point => clearSegment(actor, point, actor.radius, floor, boxes));
    next.normal = { x: 0, y: 0 };
  }
  if (actor.vx * next.normal.x < 0) actor.vx = 0;
  if (actor.vy * next.normal.y < 0) actor.vy = 0;
  const clear = point => groundMotionClear(actor, point, actors, { from: actor.previous ?? actor });
  const pushed = push?.(next, delta, desiredSpeed);
  const safe = pushed ?? (doorTarget ? (clear(next) ? next : clippedMove(actor, next, clear)) :
    avoidActors(actor, next, length ? input : delta, Math.hypot(delta.x, delta.y), floor, boxes, actors, manual, { noReverse }));
  if (safe !== next || (manual && (next.x !== actor.x + delta.x || next.y !== actor.y + delta.y))) {
    actor.vx = (safe.x - actor.x) / dt;
    actor.vy = (safe.y - actor.y) / dt;
  }
  const moved = commitMove(actor, safe, dt, speed,
    { ...options, manual: manual || !!pushed, steeringBack: !!safe.steeringBack, desiredDirection: actor.walkHeading });
  const arrived = !doorTarget && !!snaps && safe === next;
  if (arrived) actor.walkDoor = actor.walkTarget = actor.avoidDetour = null;
  return { moved, arrived, blocked: !doorTarget && (next.normal.x !== 0 || next.normal.y !== 0) };
}

export const manualGait = actor => actor.z === 0 && actor.vz === 0 && freeToMove(actor) && !actor.dash;

export function nudgeActor(actor, direction, speed, dt, floor, boxes, actors, allow = () => true) {
  if (isBeingPassed(actor, actors)) return 0;
  const scale = speed * dt / Math.hypot(direction.x, direction.y);
  const next = moveCircleWithSlide(actor, { x: direction.x * scale, y: direction.y * scale },
    actor.radius, floor, boxes);
  const clear = point => allow(point) && clearSegment(actor, point, actor.radius, floor, boxes) &&
    groundMotionClear(actor, point, actors, { from: actor.previous ?? actor });
  const safe = clear(next) ? next : clippedMove(actor, next, clear);
  const moved = Math.hypot(safe.x - actor.x, safe.y - actor.y);
  if (!actor.manualWalking && !(actor.facingHold > 0) && Math.abs(safe.x - actor.x) / dt > 36) {
    actor.facing = Math.sign(safe.x - actor.x);
    actor.facingHold = .42;
  }
  actor.x = safe.x;
  actor.y = safe.y;
  actor.vx = actor.vy = 0;
  if (actor.arcade) actor.visualFacing = actor.facing;
  return moved;
}

function updateStabilizedFacing(actor, dx, dy, dt, steeringBack, desiredDirection) {
  if (steeringBack || (desiredDirection &&
      (Math.abs(desiredDirection.x) < .24 || dx * desiredDirection.x <= 0))) {
    actor.facingCommitX = 0;
    return;
  }
  const speedX = Math.abs(dx) / dt;
  const clearHorizontal = speedX > 36 && Math.abs(dx) >= Math.abs(dy) * .45 && Math.abs(actor.vx) > 30;
  if (!clearHorizontal) {
    actor.facingCommitX = (actor.facingCommitX || 0) * Math.exp(-dt / .08);
    return;
  }
  const sign = Math.sign(dx);
  if (sign === actor.facing) {
    actor.facingCommitX = 0;
    return;
  }
  if ((actor.facingHold || 0) > 0) return;
  const startingIntent = (actor.moveBlend || 0) < .15 && desiredDirection &&
    Math.abs(desiredDirection.x) > .35 && Math.sign(desiredDirection.x) === sign;
  const nextCommit = (Math.sign(actor.facingCommitX || 0) === sign ? actor.facingCommitX : 0) + dx;
  if (startingIntent || Math.abs(nextCommit) >= 8) {
    actor.facing = sign;
    actor.facingHold = .42;
    actor.facingCommitX = 0;
  } else {
    actor.facingCommitX = nextCommit;
  }
}

function commitMove(actor, next, dt, speed,
  { dust, arcade, aimFacing, manual, coasting, stabilizeFacing, steeringBack, desiredDirection }) {
  const dx = next.x - actor.x;
  const dy = next.y - actor.y;
  const moved = Math.hypot(dx, dy);
  actor.x = next.x;
  actor.y = next.y;
  if (aimFacing) actor.facing = Math.sign(aimFacing);
  else if (stabilizeFacing) updateStabilizedFacing(actor, dx, dy, dt, steeringBack, desiredDirection);
  else if (!steeringBack && Math.abs(dx) / dt > 18 && (arcade || Math.abs(actor.vx) > 18)) actor.facing = Math.sign(dx);
  if (arcade) actor.visualFacing = actor.facing;
  const bracing = actor.pushPose === 'brace';
  const walkingInPlace = manual && manualGait(actor) && (bracing || moved < .12);
  const gaitDistance = walkingInPlace ? speed * dt : moved;
  if (!coasting && gaitDistance > .01 && actor.z === 0 && actor.vz === 0) {
    const stride = actor.gaitStride ?? (speed >= RUN_SPEED ? 89 : 72);
    // The rig's legs enter stance on alternating multiples of PI.
    const previousPlant = Math.floor(actor.walkPhase / Math.PI);
    actor.walkPhase += gaitDistance * Math.PI / stride;
    if (moved > .01 && !bracing && !walkingInPlace && Math.floor(actor.walkPhase / Math.PI) !== previousPlant) {
      dust?.(actor, false);
    }
  }
  const gaitSpeed = gaitDistance / dt;
  if (gaitDistance > .01) {
    const planted = walkingInPlace ? 1 : 0;
    actor.plantedGait ||= 0;
    actor.plantedGait += (planted - actor.plantedGait) * ease(dt, .075);
  }
  actor.moveBlend += (Math.min(1, gaitSpeed / 75) - actor.moveBlend) * ease(dt, .075);
  const lean = walkingInPlace ? actor.facing * .027 : Math.max(-.065, Math.min(.065, dx / dt / 4800));
  actor.lean += (lean - actor.lean) * ease(dt, .1);
  return moved;
}

const canMoveForDash = (actor, protectedActors) =>
  freeToMove(actor) && !actor.dash && !actor.pendingSeat && !protectedActors?.has(actor);

function dashLandingPoints(actor, floor, boxes) {
  const points = [...groundPoints(actor), seatExit(actor)].filter(Boolean);
  if (actor.seat && isWalkable(actor, actor.radius, floor, boxes)) points.push(actor);
  if (actor.pendingSeat?.slot.entry) points.push(actor.pendingSeat.slot.entry);
  if (actor.transition?.to) points.push(actor.transition.to);
  const incoming = actor.dash;
  if (incoming) points.push(incoming.passage?.end ??
    translated(actor, incoming, incoming.speed * incoming.remaining));
  return points;
}

// Search for a simultaneous, swept relocation of the actors covering the
// landing. Side steps and steps back into the space the player vacated win ties.
function breakDashLanding(actor, end, direction, floor, boxes, actors, protectedActors) {
  const others = actors.filter(other => other !== actor);
  const movable = other => canMoveForDash(other, protectedActors);
  const stationary = new Map(others.filter(other => !movable(other)).map(other => [other, dashLandingPoints(other, floor, boxes)]));
  const overlaps = (a, b, radius) => Math.hypot(a.x - b.x, a.y - b.y) < radius - CONTACT_EPSILON;
  if ([...stationary].some(([other, points]) => points.some(point => overlaps(end, point, actor.radius + other.radius)))) {
    return null;
  }
  const moves = new Map();
  const side = { x: -direction.y, y: direction.x };
  const vectors = [side, translated({ x: 0, y: 0 }, side, -1),
    { x: -direction.x, y: -direction.y }, direction];
  const heading = Math.atan2(direction.y, direction.x);
  for (const angle of [.25, -.25, .75, -.75, .5, -.5, 1.25, -1.25]) {
    vectors.push({ x: Math.cos(heading + Math.PI * angle), y: Math.sin(heading + Math.PI * angle) });
  }
  const free = others.filter(movable);
  const crowd = free.filter(other => overlaps(end, other, actor.radius + other.radius));
  const candidates = other => {
    const choices = [];
    for (let reach = 4; reach <= 76; reach += 4) for (const vector of vectors) {
      const point = translated(other, vector, reach);
      const start = other.previous ?? other;
      if (overlaps(point, end, other.radius + actor.radius) ||
          !clearSegment(other, point, other.radius, floor, boxes) ||
          !clearSegment(start, point, other.radius, floor, boxes)) continue;
      if ([...stationary].some(([peer, points]) => points.some(at =>
        !motionClear(start, point, at, at === peer ? peer.previous ?? at : at, other.radius + peer.radius)))) continue;
      if (others.some(peer => peer !== other && !reservedSlotClear(peer, other, point,
          other.radius + peer.radius, true))) continue;
      const blockers = free.filter(peer => {
        if (peer === other || moves.has(peer)) return false;
        const radius = other.radius + peer.radius;
        return overlaps(point, peer, radius) || !motionClear(start, point, peer, peer.previous ?? peer, radius);
      });
      const claimed = [...moves].some(([peer, at]) =>
        overlaps(point, at, other.radius + peer.radius) ||
        !motionClear(start, point, at, peer.previous ?? peer, other.radius + peer.radius));
      if (!claimed) choices.push({ point, blockers });
    }
    return choices.sort((a, b) => a.blockers.length - b.blockers.length);
  };
  let budget = 360;
  const place = pending => {
    const index = pending.findIndex(other => !moves.has(other));
    if (index < 0) return true;
    if (--budget < 0) return false;
    const other = pending[index];
    for (const { point, blockers } of candidates(other)) {
      moves.set(other, point);
      if (place([...blockers, ...pending.slice(index + 1)])) return true;
      moves.delete(other);
      if (budget <= 0) break;
    }
    return false;
  };
  if (!place(crowd)) return null;
  return moves;
}

export function planBreakDash(actor, direction, floor, boxes, actors, protectedActors, distance = ROOM_DASH.distance) {
  const path = [{ x: actor.x, y: actor.y }];
  const steps = Math.ceil(distance / 8);
  const stride = distance / steps;
  for (let i = 0; i < steps; i++) {
    const { x, y } = moveCircleWithSlide(path.at(-1), translated({ x: 0, y: 0 }, direction, stride),
      actor.radius, floor, boxes, { guide: false });
    path.push({ x, y });
  }
  const end = path.at(-1);
  const landing = breakDashLanding(actor, end, direction, floor, boxes, actors, protectedActors);
  if (landing) return { path, end, landing };

  // Fixed seats and transitions are passable but keep their reservation.
  // Search around the intended end before moving, so the dash never retreats.
  const fixedAtEnd = actors.some(other => other !== actor && !canMoveForDash(other, protectedActors) &&
    dashLandingPoints(other, floor, boxes).some(point => Math.hypot(point.x - end.x, point.y - end.y) < actor.radius + other.radius));
  const heading = Math.atan2(direction.y, direction.x);
  for (let reach = 4; reach <= 76; reach += 4) {
    const join = Math.max(0, steps - Math.ceil(reach / stride) - 1);
    const prefix = path.slice(0, join + 1);
    const previousTravel = prefix.reduce((sum, point, i) =>
      i ? sum + Math.hypot(point.x - prefix[i - 1].x, point.y - prefix[i - 1].y) : sum, 0);
    let nearestOffset = null;
    for (const offset of [2, -2, 1, -1, 0, 3, -3, 4]) {
      const angle = heading + offset * Math.PI / 4;
      const point = translated(end, { x: Math.cos(angle), y: Math.sin(angle) }, reach);
      const forward = dot(displacement(actor, point), direction);
      const travel = previousTravel + Math.hypot(point.x - path[join].x, point.y - path[join].y);
      const withinBudget = travel <= distance + CONTACT_EPSILON;
      if (forward < dot(displacement(actor, path[join]), direction) - CONTACT_EPSILON ||
          (!withinBudget && (!fixedAtEnd || nearestOffset)) ||
          !clearSegment(path[join], point, actor.radius, floor, boxes)) continue;
      const moves = breakDashLanding(actor, point, direction, floor, boxes, actors, protectedActors);
      if (!moves) continue;
      const plan = { path: [...prefix, point], end: point, landing: moves };
      if (withinBudget) return plan;
      nearestOffset = plan;
    }
    if (nearestOffset) return nearestOffset;
  }
  // A fully sealed pocket has no legal landing. Stop on the approach side.
  for (let i = steps - 1; i > 0; i--) {
    const point = path[i];
    const moves = breakDashLanding(actor, point, direction, floor, boxes, actors, protectedActors);
    if (moves) return { path: path.slice(0, i + 1), end: point, landing: moves };
  }
  return null;
}

function stepBreakDash(actor, dt, floor, boxes, actors, protectedActors) {
  const dash = actor.dash;
  const passage = dash.passage;
  const time = Math.min(dt, dash.remaining);
  let travel = time * dash.speed;
  const from = { x: actor.x, y: actor.y };
  let next = from;
  while (travel > CONTACT_EPSILON && passage.step < passage.path.length) {
    const point = passage.path[passage.step];
    const offset = displacement(next, point);
    const gap = Math.hypot(offset.x, offset.y);
    const candidate = gap <= travel ? point : translated(next, offset, travel / gap);
    if (!clearSegment(next, candidate, actor.radius, floor, boxes) ||
        !clearSegment(actor, candidate, actor.radius, floor, boxes)) break;
    next = candidate;
    travel -= gap;
    if (candidate === point) passage.step++;
  }
  dash.remaining -= time;
  if (dash.remaining <= CONTACT_EPSILON || passage.step === passage.path.length) {
    const moves = breakDashLanding(actor, next, dash, floor, boxes, actors, protectedActors);
    if (moves) {
      for (const [other, point] of moves) {
        commitPushedCompanion(other, point, dt);
        other.pushPose = 'slide';
        other.walkDoor = other.walkYield = other.avoidDetour = null;
      }
      actor.dash = null;
    } else {
      // A state or layout change can invalidate a reservation during the
      // dash. Replan forward from here without spending another full dash.
      const plan = planBreakDash(actor, dash, floor, boxes, actors, protectedActors, Math.max(8, time * dash.speed));
      if (plan && !dash.repairedLanding) {
        Object.assign(passage, plan, { step: 1 });
        dash.remaining = time;
        dash.repairedLanding = true;
      } else {
        actor.dash = null;
      }
      next = actor;
    }
  }
  if (actor.dash) dash.needsEgress = actors.some(other => other !== actor &&
    [...groundPoints(other), seatExit(other)].filter(Boolean).some(point =>
      Math.hypot(next.x - point.x, next.y - point.y) < actor.radius + other.radius - CONTACT_EPSILON));
  const moved = commitMove(actor, next, dt, RUN_SPEED, { arcade: true, aimFacing: actor.facing });
  actor.vx = actor.dash ? (actor.x - from.x) / dt : 0;
  actor.vy = actor.dash ? (actor.y - from.y) / dt : 0;
  return moved;
}

export function startDash(actor, input, config = ROOM_DASH, aimFacing) {
  if (actor.dash || actor.dashCooldown > 0 || actor.seat || actor.transition || actor.state === 'happy') return false;
  const length = Math.hypot(input.x, input.y);
  const direction = length ? { x: input.x / length, y: input.y / length } : { x: actor.facing, y: 0 };
  actor.dash = { ...direction, duration: config.duration, remaining: config.duration,
    speed: config.distance / config.duration, aimFacing };
  actor.dashCooldown = config.cooldown;
  actor.walkHeading = actor.walkYield = actor.walkTarget = actor.walkDoor = null;
  actor.dashInvuln = config.invulnerability ?? 0;
  actor.facing = Math.sign(aimFacing || direction.x) || actor.facing;
  actor.visualFacing = actor.facing;
  return true;
}

export function cancelDash(actor, { resetCooldown = false, finishPassage = false } = {}) {
  actor.dashGhostDue = false;
  actor.dashInvuln = 0;
  if (finishPassage && actor.dash?.passage && (!actor.dash.breakThrough || actor.dash.needsEgress)) {
    actor.dash.interrupted = true;
    return;
  }
  if (actor.dash) actor.vx = actor.vy = 0;
  actor.dash = null;
  if (resetCooldown) actor.dashCooldown = 0;
}

export function stepDash(actor, dt, floor, boxes, aimFacing = actor.dash?.aimFacing, actors = [], dashers, protectedActors) {
  const dash = actor.dash;
  if (!dash || dt <= 0) return 0;
  if (dash.breakThrough) return stepBreakDash(actor, dt, floor, boxes, actors, protectedActors);
  const travel = dash.speed * Math.min(dt, dash.remaining);
  const steps = Math.ceil(travel / 8);
  const stride = travel / steps;
  const sweep = (point, distance) => moveCircleWithSlide(point,
    { x: dash.x * distance, y: dash.y * distance }, actor.radius, floor, boxes, { guide: false });
  const obstacles = actors.filter(other => other !== actor).flatMap(other => {
    const through = dash.passage?.through.has(other);
    const moved = other.previous && (other.x !== other.previous.x || other.y !== other.previous.y);
    if (other.dash?.breakThrough) {
      const point = other.dash.passage.end;
      return [{ other, point, solid: true, radius: actor.radius + other.radius, previous: point }];
    }
    const solid = !through && (dash.followingWorkRoute || dashers?.has(other) || other.dash ||
      !freeToMove(other) || other.route?.length || other.vx || other.vy || moved);
    const radius = actor.radius + other.radius;
    const occupied = groundPoints(other).map(point => ({
      other, point, solid: solid && (point === other || other.transition.elapsed !== 0 || other.transition.entering), radius,
      previous: point === other ? other.previous ?? other : point,
    }));
    const exit = seatExit(other);
    if (exit) occupied.push({ other, point: exit, solid: false, radius, previous: exit });
    return occupied;
  });
  const occupiedAt = (point, o) => Math.hypot(point.x - o.point.x, point.y - o.point.y) < o.radius - CONTACT_EPSILON;
  const landingClear = point => obstacles.every(o => !occupiedAt(point, o));
  const sweepClear = (from, to) => obstacles.every(o => {
    if (!passageClear(o.other, from, to, o.radius)) return false;
    if (!o.solid) return true;
    // Interpolation follows the segment from this tick's start, while the
    // neighbor may already have taken its turn in the same fixed update.
    return motionClear(actor, to, o.point, o.previous, o.radius) &&
      motionClear(from, to, o.point, o.point, o.radius);
  });
  const remaining = dash.remaining - dt;
  let finished = remaining <= 1e-8;

  // Use the same subdivision for later ticks, including a shorter final tick.
  const findPassageExit = (point, stepsLeft) => {
    const path = [point];
    let time = remaining;
    let distance = stride;
    while (stepsLeft || time > 1e-8) {
      if (!stepsLeft) {
        const tick = Math.min(dt, time);
        time -= dt;
        const travel = dash.speed * tick;
        stepsLeft = Math.ceil(travel / 8);
        distance = travel / stepsLeft;
      }
      const candidate = sweep(point, distance);
      if (!sweepClear(point, candidate)) return null;
      path.push({ x: candidate.x, y: candidate.y });
      if (landingClear(candidate)) return path;
      point = candidate;
      stepsLeft--;
    }
    return null;
  };

  let next = actor;
  let clear = landingClear(next);
  for (let i = 0; i < steps; i++) {
    const passage = dash.passage;
    if (passage) {
      // Ordinary movement protects the whole passage. If a layout refresh or
      // relocation puts someone there anyway, retreat along the swept entry.
      const forwardClear = (point, j) => {
        const from = passage.path[passage.step + j];
        return clearSegment(from, point, actor.radius, floor, boxes) && obstacles.every(o =>
          passage.through.has(o.other) || (!o.solid && o.point !== o.other) ||
          motionClear(from, point, o.point, o.point, o.radius));
      };
      if (!passage.retreat && (!landingClear(passage.end) ||
          !passage.path.slice(passage.step + 1).every(forwardClear))) {
        passage.retreat = true;
      }
      const index = passage.step + (passage.retreat ? -1 : 1);
      const candidate = passage.path[index];
      if (!candidate || !sweepClear(next, candidate) ||
          !clearSegment(next, candidate, actor.radius, floor, boxes)) break;
      next = candidate;
      passage.step = index;
      if (index === 0 || index === passage.path.length - 1) {
        dash.passage = null;
        clear = true;
        if (passage.retreat || dash.interrupted) {
          finished = true;
          break;
        }
      }
      continue;
    }
    const candidate = sweep(next, stride);
    const candidateClear = landingClear(candidate);
    if (!sweepClear(next, candidate)) {
      finished = true;
      break;
    }
    if (clear && !candidateClear) {
      const path = findPassageExit({ x: candidate.x, y: candidate.y }, steps - i - 1);
      if (!path) {
        finished = true;
        break;
      }
      // Keep this already-validated exit available while the dash passes a
      // stationary character or crosses a reserved seat exit.
      path.unshift({ x: next.x, y: next.y });
      const through = new Set(obstacles.filter(o => !o.solid && o.point === o.other &&
        path.some((point, j) => j && pathDistance(path[j - 1], point, o.point) < o.radius)).map(o => o.other));
      dash.passage = { end: path.at(-1), path, through, step: 1 };
    }
    next = candidate;
    clear = candidateClear;
  }
  finished = !dash.passage && finished;
  dash.remaining = finished ? 0 : Math.max(dash.passage ? dt : 0, remaining);
  actor.vx = (next.x - actor.x) / dt;
  actor.vy = (next.y - actor.y) / dt;
  const moved = commitMove(actor, next, dt, RUN_SPEED, { arcade: true, aimFacing });
  if (finished) {
    actor.dash = null;
    actor.vx = actor.vy = 0;
  }
  return moved;
}

export function startJump(actor) {
  if (actor.z === 0 && !actor.vz) actor.vz = JUMP_SPEED;
}

export function stepMotion(actor, dt, dust) {
  const facing = Math.sign(actor.facing || 1);
  actor.lastFacing ??= facing;
  trackFacing(actor, facing);
  actor.turnElapsed = Math.min(TURN_DURATION, (actor.turnElapsed ?? TURN_DURATION) + dt);
  if (actor.dashCooldown > 0) actor.dashCooldown = Math.max(0, actor.dashCooldown - dt);
  if (actor.dashInvuln > 0) actor.dashInvuln = Math.max(0, actor.dashInvuln - dt);
  if (actor.facingHold > 0) actor.facingHold = Math.max(0, actor.facingHold - dt);
  actor.breathPhase = (actor.breathPhase + dt * Math.PI * .8) % (Math.PI * 2);
  actor.visualFacing += (actor.facing - actor.visualFacing) * ease(dt, .095);
  actor.landSquash *= Math.exp(-dt / .08);
  if (actor.recoveryOffset) {
    const offset = actor.recoveryOffset;
    offset.x *= Math.exp(-dt / .045);
    offset.y *= Math.exp(-dt / .045);
    if (Math.hypot(offset.x, offset.y) < .25) actor.recoveryOffset = null;
  }
  if (actor.transition || (!actor.z && !actor.vz)) return;
  actor.z += actor.vz * dt - GRAVITY * dt * dt / 2;
  actor.vz -= GRAVITY * dt;
  if (actor.z <= 0) {
    actor.z = actor.vz = 0;
    actor.landSquash = .12;
    dust?.(actor, true);
  }
}

export function separateActors(actors, dt, floor, boxes, dashers = new Set(), protectedActors = new Set(), ignorePair = () => false) {
  const free = actors.filter(actor => freeToMove(actor) && !actor.dash && !dashers.has(actor) &&
    !isBeingPassed(actor, actors));
  const fixed = actors.filter(actor => !freeToMove(actor) || isBeingPassed(actor, actors)).flatMap(actor =>
    groundPoints(actor).filter(point => point === actor));
  const passages = actors.filter(actor => actor.dash?.passage);
  const canSeparate = (actor, next) => !protectedActors.has(actor) && clearSegment(actor, next, actor.radius, floor, boxes) &&
    actors.every(other => other === actor || ignorePair(actor, other) || groundPoints(other).every(point =>
      motionClear(actor, next, point, point, actor.radius + other.radius))) &&
    passages.every(other => passageClear(other, actor, next, actor.radius + other.radius));
  for (const actor of free) for (const point of fixed) {
    if (ignorePair(actor, point)) continue;
    const overlap = penetration(actor, point);
    if (overlap <= CONTACT_EPSILON) continue;
    const length = actor.radius + point.radius - overlap;
    const push = Math.min(75 * dt, overlap);
    const next = length ? { x: actor.x + (actor.x - point.x) * push / length,
      y: actor.y + (actor.y - point.y) * push / length } : { x: actor.x + push, y: actor.y };
    if (canSeparate(actor, next)) Object.assign(actor, next);
  }
  const contacts = new Set();
  for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
    const a = free[i];
    const b = free[j];
    if (ignorePair(a, b)) continue;
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const distance = Math.hypot(dx, dy);
    const overlap = a.radius + b.radius - distance;
    if (overlap <= CONTACT_EPSILON) continue;
    contacts.add(a);
    contacts.add(b);
    const axis = distance ? { x: dx / distance, y: dy / distance } : { x: 1, y: 0 };
    const pair = [[a, 1], [b, -1]];
    const yieldBy = ([actor, sign], push) => {
      const next = { x: actor.x + axis.x * push * sign, y: actor.y + axis.y * push * sign };
      if (!canSeparate(actor, next)) return false;
      Object.assign(actor, next);
      return true;
    };
    const resting = ([actor]) => actor.arcade && !actor.vx && !actor.vy;
    const preferred = pair.filter(entry => !resting(entry));
    if (preferred.length === pair.length) {
      const push = Math.min(75 * dt, overlap * .5 * ease(dt, .12));
      for (const entry of preferred) yieldBy(entry, push);
      continue;
    }
    // Leave a stopped arcade actor planted if its neighbor has room to yield.
    const push = Math.min(75 * dt, overlap);
    if (preferred.length && yieldBy(preferred[0], push)) continue;
    // A neighbor at a wall cannot yield. Resolve just the actual penetration.
    for (const entry of pair.filter(resting)) {
      const remaining = a.radius + b.radius - Math.hypot(a.x - b.x, a.y - b.y);
      if (remaining > 0) yieldBy(entry, Math.min(push, remaining));
    }
  }
  for (const actor of contacts) yieldAcrossCrowd(actor, free, 75 * dt, canSeparate, ignorePair);
}

function yieldAcrossCrowd(actor, free, step, canSeparate, ignorePair) {
  const epsilon = 1e-8;
  const nearby = free.flatMap(other => {
    if (other === actor || ignorePair(actor, other)) return [];
    const overlap = penetration(actor, other);
    return overlap >= -step ? [{ other, overlap }] : [];
  });
  if (nearby.length < 2) return;
  const axes = nearby.filter(({ overlap }) => overlap > epsilon).map(({ other }) => {
    const dx = actor.x - other.x;
    const dy = actor.y - other.y;
    const length = Math.hypot(dx, dy);
    return length ? { x: dx / length, y: dy / length } : { x: 1, y: 0 };
  });
  const exitAlong = ({ x, y }) => {
    const next = { x: actor.x + x * step, y: actor.y + y * step };
    const changes = nearby.map(({ other, overlap }) =>
      Math.max(0, penetration(actor, other, next)) - Math.max(0, overlap));
    if (changes.every(change => change <= epsilon) && changes.some(change => change < -epsilon) &&
        canSeparate(actor, next)) return next;
    return null;
  };
  // When the pairwise pushes oppose each other, try moving across the pinch.
  if (axes.some(exitAlong)) return;
  for (const { x, y } of axes) {
    const exit = exitAlong({ x: -y, y: x }) || exitAlong({ x: y, y: -x });
    if (exit) {
      Object.assign(actor, exit);
      return;
    }
  }
}
