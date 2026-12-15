export const ARENA_W = 1376;
export const ARENA_H = 768;
export const BODY_RADIUS = 24;
export const COLUMNS = Object.freeze([
  Object.freeze({ x: 460, y: 234, w: 76, h: 116 }),
  Object.freeze({ x: 840, y: 418, w: 76, h: 116 }),
]);

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function unit(x, y, fallback = { x: 1, y: 0 }) {
  const length = Math.hypot(x, y);
  return length > 1e-8 ? { x: x / length, y: y / length } : fallback;
}

export function segmentCircle(x, y, dx, dy, cx, cy, radius) {
  const sx = x - cx, sy = y - cy;
  const c = sx * sx + sy * sy - radius * radius;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  const b = sx * dx + sy * dy;
  const discriminant = b * b - a * c;
  if (!a || b >= 0 || discriminant < 0) return Infinity;
  const t = (-b - Math.sqrt(discriminant)) / a;
  return t <= 1 ? t : Infinity;
}

// Expanded boxes give feet and projectiles a conservative margin at pillar corners.
function sweepBox(x, y, dx, dy, box, radius) {
  let enter = -Infinity, leave = Infinity, nx = 0, ny = 0;
  for (const [pos, delta, min, max, horizontal] of [
    [x, dx, box.x - radius, box.x + box.w + radius, true],
    [y, dy, box.y - radius, box.y + box.h + radius, false],
  ]) {
    if (!delta) {
      if (pos <= min || pos >= max) return null;
      continue;
    }
    const t = ((delta > 0 ? min : max) - pos) / delta;
    if (t > enter) {
      enter = t;
      nx = horizontal ? -Math.sign(delta) : 0;
      ny = horizontal ? 0 : -Math.sign(delta);
    }
    leave = Math.min(leave, ((delta > 0 ? max : min) - pos) / delta);
  }
  return enter >= -1e-8 && enter <= 1 && enter < leave ? { t: Math.max(0, enter), nx, ny } : null;
}

export function sweepSolid(x, y, dx, dy, radius = 0) {
  let hit = { t: Infinity, nx: 0, ny: 0 };
  for (const wall of [
    { t: dx > 0 ? (ARENA_W - radius - x) / dx : dx < 0 ? (radius - x) / dx : Infinity, nx: -Math.sign(dx), ny: 0 },
    { t: dy > 0 ? (ARENA_H - radius - y) / dy : dy < 0 ? (radius - y) / dy : Infinity, nx: 0, ny: -Math.sign(dy) },
    ...COLUMNS.map(box => sweepBox(x, y, dx, dy, box, radius)),
  ]) {
    if (wall && wall.t >= 0 && wall.t <= 1 && wall.t < hit.t) hit = wall;
  }
  return hit;
}

export function isWalkable(x, y, radius = BODY_RADIUS) {
  return x >= radius && x <= ARENA_W - radius && y >= radius && y <= ARENA_H - radius &&
    COLUMNS.every(box => x <= box.x - radius || x >= box.x + box.w + radius ||
      y <= box.y - radius || y >= box.y + box.h + radius);
}

export function findNearestWalkable(x, y, radius = BODY_RADIUS) {
  x = clamp(x, radius, ARENA_W - radius);
  y = clamp(y, radius, ARENA_H - radius);
  for (const box of COLUMNS) {
    if (x <= box.x - radius || x >= box.x + box.w + radius ||
        y <= box.y - radius || y >= box.y + box.h + radius) continue;
    return [
      { x: box.x - radius, y }, { x: box.x + box.w + radius, y },
      { x, y: box.y - radius }, { x, y: box.y + box.h + radius },
    ].sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
  }
  return { x, y };
}

export function slide(body, dx, dy, radius = BODY_RADIUS) {
  let collided = false;
  for (let i = 0; i < 3 && (dx || dy); i++) {
    const { t, nx, ny } = sweepSolid(body.x, body.y, dx, dy, radius);
    const step = Math.min(1, Math.max(0, t - 1e-7));
    body.x = clamp(body.x + dx * step, radius, ARENA_W - radius);
    body.y = clamp(body.y + dy * step, radius, ARENA_H - radius);
    if (t > 1) break;
    collided = true;
    dx = nx ? 0 : dx * (1 - t);
    dy = ny ? 0 : dy * (1 - t);
  }
  return collided;
}

export function separate(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
  if (distance >= 22) return;
  const direction = unit(dx, dy);
  const step = (22 - distance) * .09;
  slide(a, -step * direction.x, -step * direction.y);
  slide(b, step * direction.x, step * direction.y);
}

export function clearArenaPath(from, to, radius = BODY_RADIUS) {
  return sweepSolid(from.x, from.y, to.x - from.x, to.y - from.y, radius).t >= 1;
}

const cornerMargin = BODY_RADIUS + 9;
const coverCorners = COLUMNS.flatMap(({ x, y, w, h }) => [
  { x: x - cornerMargin, y: y - cornerMargin }, { x: x + w + cornerMargin, y: y - cornerMargin },
  { x: x - cornerMargin, y: y + h + cornerMargin }, { x: x + w + cornerMargin, y: y + h + cornerMargin },
]);

// There are only eight padded corners. Search the visibility graph when direct pursuit is blocked.
export function coverRoute(from, to) {
  const points = [from, ...coverCorners, to];
  const end = points.length - 1;
  const cost = points.map((_, i) => i ? Infinity : 0);
  const previous = points.map(() => -1);
  const visited = new Set();
  for (;;) {
    const i = cost.reduce((best, value, j) =>
      !visited.has(j) && value < (best < 0 ? Infinity : cost[best]) ? j : best, -1);
    if (i < 0) return [];
    if (i === end) break;
    visited.add(i);
    for (const [j, point] of points.entries()) {
      if (visited.has(j) || !clearArenaPath(points[i], point)) continue;
      const nextCost = cost[i] + Math.hypot(point.x - points[i].x, point.y - points[i].y);
      if (nextCost >= cost[j]) continue;
      cost[j] = nextCost;
      previous[j] = i;
    }
  }
  const path = [];
  for (let i = previous[end]; i > 0; i = previous[i]) path.unshift(points[i]);
  return path;
}
