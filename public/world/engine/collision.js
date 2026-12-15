const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function clampToFloor(point, radius, floor) {
  const y = clamp(point.y, floor.top + radius, floor.bottom - radius);
  const t = (y - floor.top) / (floor.bottom - floor.top);
  const left = floor.leftTop + t * (floor.leftBottom - floor.leftTop);
  const right = floor.rightTop + t * (floor.rightBottom - floor.rightTop);
  return { x: clamp(point.x, left + radius, right - radius), y };
}

export function circleHitsBox({ x, y }, radius, b) {
  return Math.hypot(x - clamp(x, b.left, b.right), y - clamp(y, b.top, b.bottom)) < radius;
}

export function isWalkable(point, radius, floor, boxes) {
  const p = clampToFloor(point, radius, floor);
  return p.x === point.x && p.y === point.y && !boxes.some(box => circleHitsBox(p, radius, box));
}

export function findNearestWalkable(point, radius, floor, boxes) {
  const origin = clampToFloor(point, radius, floor);
  if (isWalkable(origin, radius, floor, boxes)) return origin;
  const maxRange = Math.hypot(Math.max(floor.rightTop, floor.rightBottom) -
    Math.min(floor.leftTop, floor.leftBottom), floor.bottom - floor.top);
  for (let range = 4; range <= maxRange + 4; range += 4) {
    const samples = Math.max(12, Math.ceil(Math.PI * range / 4));
    for (let i = 0; i < samples; i++) {
      const angle = i * Math.PI * 2 / samples;
      const candidate = { x: origin.x + range * Math.cos(angle), y: origin.y + range * Math.sin(angle) };
      if (isWalkable(candidate, radius, floor, boxes)) return candidate;
    }
  }
  return null;
}

function segmentHitsBox(from, to, { left, right, top, bottom }) {
  let enter = 0;
  let leave = 1;
  for (const [key, low, high] of [['x', left, right], ['y', top, bottom]]) {
    const delta = to[key] - from[key];
    if (!delta) {
      if (from[key] <= low || from[key] >= high) return false;
      continue;
    }
    const a = (low - from[key]) / delta;
    const b = (high - from[key]) / delta;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
    if (enter >= leave) return false;
  }
  return true;
}

function sweptCircleHitsBox(from, to, r, b) {
  if (Math.max(from.x, to.x) <= b.left - r || Math.min(from.x, to.x) >= b.right + r ||
      Math.max(from.y, to.y) <= b.top - r || Math.min(from.y, to.y) >= b.bottom + r) return false;
  if (segmentHitsBox(from, to, { ...b, left: b.left - r, right: b.right + r }) ||
      segmentHitsBox(from, to, { ...b, top: b.top - r, bottom: b.bottom + r })) return true;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const squared = dx * dx + dy * dy;
  for (const x of [b.left, b.right]) for (const y of [b.top, b.bottom]) {
    const t = squared ? clamp(((x - from.x) * dx + (y - from.y) * dy) / squared, 0, 1) : 0;
    if (Math.hypot(from.x + dx * t - x, from.y + dy * t - y) < r) return true;
  }
  return false;
}

export function clearSegment(from, to, radius, floor, boxes) {
  // The inset floor is convex, so only its endpoints need to be tested.
  return isWalkable(from, radius, floor, boxes) && isWalkable(to, radius, floor, boxes) &&
    !boxes.some(box => sweptCircleHitsBox(from, to, radius, box));
}

export function moveCircleWithSlide(point, delta, radius, floor, boxes, { guide = true } = {}) {
  let pos = { x: point.x, y: point.y };
  const normal = { x: 0, y: 0 };
  const target = { x: pos.x + delta.x, y: pos.y + delta.y };
  if (clearSegment(pos, target, radius, floor, boxes)) return { ...target, normal };
  for (const [axis, tangent] of [['x', 'y'], ['y', 'x']]) {
    const amount = delta[axis];
    if (!amount) continue;
    const end = { ...pos, [axis]: pos[axis] + amount };
    if (clearSegment(pos, end, radius, floor, boxes)) {
      pos = end;
      continue;
    }
    normal[axis] = -Math.sign(amount);
    let low = 0;
    let high = 1;
    for (let i = 0; i < 9; i++) {
      const mid = (low + high) / 2;
      if (clearSegment(pos, { ...pos, [axis]: pos[axis] + amount * mid }, radius, floor, boxes)) low = mid;
      else high = mid;
    }
    pos[axis] += amount * low;
    if (!guide || delta[tangent]) continue;
    // Nudge only near a box end. A wall hit in its middle never steers sideways.
    const obstacle = boxes.find(box => sweptCircleHitsBox(pos, end, radius, box));
    if (!obstacle) continue;
    const limits = axis === 'x' ? [obstacle.top - radius, obstacle.bottom + radius]
      : [obstacle.left - radius, obstacle.right + radius];
    const edge = limits.sort((a, b) => Math.abs(a - pos[tangent]) - Math.abs(b - pos[tangent]))[0];
    const gap = edge - pos[tangent];
    if (Math.abs(gap) > Math.min(9, radius * .55)) continue;
    const shift = Math.sign(gap) * Math.min(Math.abs(gap), Math.abs(amount) * .7);
    const side = { ...pos, [tangent]: pos[tangent] + shift };
    if (clearSegment(pos, side, radius, floor, boxes)) pos = side;
  }
  return { ...pos, normal };
}

const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
const tile = (col, row) => col + ',' + row;

function narrowPassages(radius, floor, boxes, cell) {
  const diameter = 2 * radius;
  const narrow = gap => gap > diameter && gap <= diameter + cell;
  const padding = radius + 1;
  const passages = [];
  const horizontal = (y, left, right) => {
    passages.push([left - padding, (left + right) / 2, right + padding]
      .map(x => clampToFloor({ x, y }, radius, floor)));
  };
  const vertical = (xAt, top, bottom) => {
    passages.push([top - padding, (top + bottom) / 2, bottom + padding]
      .map(y => clamp(y, floor.top + radius, floor.bottom - radius))
      .map(y => ({ x: xAt(y), y })));
  };

  for (const [index, a] of boxes.entries()) {
    for (let j = index + 1; j < boxes.length; j++) {
      const b = boxes[j];
      const [upper, lower] = a.top <= b.top ? [a, b] : [b, a];
      if (narrow(lower.top - upper.bottom) && Math.max(a.left, b.left) < Math.min(a.right, b.right)) {
        horizontal((upper.bottom + lower.top) / 2, Math.min(a.left, b.left), Math.max(a.right, b.right));
      }
      const [left, right] = a.left <= b.left ? [a, b] : [b, a];
      if (narrow(right.left - left.right) && Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom)) {
        vertical(() => (left.right + right.left) / 2, Math.min(a.top, b.top), Math.max(a.bottom, b.bottom));
      }
    }
    if (narrow(a.top - floor.top)) horizontal((a.top + floor.top) / 2, a.left, a.right);
    if (narrow(floor.bottom - a.bottom)) horizontal((a.bottom + floor.bottom) / 2, a.left, a.right);
    for (const side of ['left', 'right']) {
      const top = floor[side + 'Top'];
      const bottom = floor[side + 'Bottom'];
      const edge = y => top + (bottom - top) * ((y - floor.top) / (floor.bottom - floor.top));
      const gap = y => side === 'left' ? a.left - edge(y) : edge(y) - a.right;
      const first = gap(a.top);
      const last = gap(a.bottom);
      if (Math.max(first, last) > diameter && Math.min(first, last) <= diameter + cell) {
        vertical(y => (a[side] + edge(y)) / 2, a.top, a.bottom);
      }
    }
  }
  return passages;
}

function connectPassages(passages, { origin, target, grid, clear, cell, xmin, ymin, open, links }) {
  const addEdge = (a, b) => {
    if (!a || !b || !clear(a, b)) return;
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a).push(b);
    links.get(b).push(a);
    // Restart from the already reached nodes at either end of a new edge.
    if (Number.isFinite(a.cost)) open.add(a);
    if (Number.isFinite(b.cost)) open.add(b);
  };
  for (const passage of passages) {
    const portals = passage.map(point => {
      if (!clear(point, point)) return null;
      const cost = clear(origin, point) ? distance(origin, point) : Infinity;
      const portal = { ...point, cost, heuristic: distance(point, target) };
      if (Number.isFinite(cost)) open.add(portal);
      const col = Math.floor((point.x - xmin) / cell);
      const row = Math.floor((point.y - ymin) / cell);
      for (let y = row - 2; y <= row + 2; y++) for (let x = col - 2; x <= col + 2; x++) {
        const node = grid(x, y);
        if (node && distance(node, point) <= 2 * cell) addEdge(portal, node);
      }
      return portal;
    });
    const [entry, middle, exit] = portals;
    addEdge(entry, middle);
    addEdge(middle, exit);
    addEdge(entry, exit);
  }
}

function coarseDomain(target, grid, clear, cell, xmin, ymin) {
  const paths = new Map();
  const queue = [];
  const add = (node, parent) => {
    if (!node || paths.has(node) || !clear(parent, node)) return;
    const path = { ...node, parent };
    paths.set(node, path);
    queue.push(path);
  };
  const col = Math.floor((target.x - xmin) / cell);
  const row = Math.floor((target.y - ymin) / cell);
  for (let y = row - 1; y <= row + 2; y++) for (let x = col - 1; x <= col + 2; x++) {
    const node = grid(x, y);
    if (node && distance(node, target) <= 2 * cell) add(node, target);
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    for (const [dx, dy] of NEIGHBORS) add(grid(node.col + dx, node.row + dy), node);
  }
  return paths;
}

function followParents(node) {
  const path = [];
  for (; node; node = node.parent) path.push({ x: node.x, y: node.y });
  return path;
}

function narrowBridge(origin, target, nodes, clear, cell, xmin, ymin) {
  const grid = (col, row) => nodes.get(tile(col, row));
  const from = new Map();
  for (const node of nodes.values()) if (Number.isFinite(node.cost)) from.set(node, node);
  const to = coarseDomain(target, grid, clear, cell, xmin, ymin);
  const frontier = (paths, endpoint) => [endpoint, ...[...paths.values()].filter(node =>
    NEIGHBORS.some(([dx, dy]) => !paths.has(grid(node.col + dx, node.row + dy))))];
  const fromEdge = frontier(from, origin);
  const toEdge = frontier(to, target);
  const reverse = toEdge.length < fromEdge.length;
  const [seeds, sourceSide, goalSide, goal] = reverse ? [toEdge, to, from, origin] : [fromEdge, from, to, target];

  // Seed the fine lattice along a whole coarse frontier. It spends its
  // budget crossing gaps instead of tracing long approaches through open floor.
  const step = 3;
  const maxDepth = 96;
  const maxNodes = 12000;
  const queue = [];
  const seen = new Set();
  const add = (col, row, parent, depth) => {
    const key = tile(col, row);
    if (seen.has(key) || queue.length >= maxNodes) return;
    const node = { x: origin.x + col * step, y: origin.y + row * step, col, row, parent, depth };
    if (!clear(parent, node)) return;
    seen.add(key);
    queue.push(node);
  };
  for (const seed of seeds) {
    const col = Math.floor((seed.x - origin.x) / step);
    const row = Math.floor((seed.y - origin.y) / step);
    for (const dx of [0, 1]) for (const dy of [0, 1]) add(col + dx, row + dy, seed, 0);
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    const col = Math.floor((node.x - xmin) / cell);
    const row = Math.floor((node.y - ymin) / cell);
    const corners = [grid(col, row), grid(col + 1, row), grid(col, row + 1), grid(col + 1, row + 1)];
    const connection = [distance(node, goal) <= cell * 2 ? goal : null,
      ...corners.map(corner => goalSide.get(corner))].find(point => point && clear(node, point));
    if (connection) {
      const route = [...followParents(node).reverse(), ...followParents(connection)];
      return reverse ? route.reverse() : route;
    }
    if (node.depth >= maxDepth || corners.every(corner => sourceSide.has(corner))) continue;
    for (const [dx, dy] of NEIGHBORS) add(node.col + dx, node.row + dy, node, node.depth + 1);
  }
  return null;
}

export function findPath(start, desired, radius, floor, boxes, cell = 16) {
  const origin = findNearestWalkable(start, radius, floor, boxes);
  if (!origin) return [];
  const target = clampToFloor(desired, radius, floor);
  const clear = (a, b) => clearSegment(a, b, radius, floor, boxes);
  const prefix = isWalkable(start, radius, floor, boxes) ? [] : [origin];
  if (clearSegment(origin, target, radius, floor, boxes)) return [...prefix, target];
  const nodes = new Map();
  const open = new Set();
  const xmin = Math.min(floor.leftTop, floor.leftBottom) + radius;
  const xmax = Math.max(floor.rightTop, floor.rightBottom) - radius;
  const ymin = floor.top + radius;
  for (let row = 0; ymin + row * cell <= floor.bottom - radius; row++) {
    for (let col = 0; xmin + col * cell <= xmax; col++) {
      const node = { x: xmin + col * cell, y: ymin + row * cell, row, col, cost: Infinity };
      if (!isWalkable(node, radius, floor, boxes)) continue;
      node.heuristic = distance(node, target);
      nodes.set(tile(col, row), node);
      const cost = distance(node, origin);
      if (cost > cell * 2 || !clearSegment(origin, node, radius, floor, boxes)) continue;
      node.cost = cost;
      open.add(node);
    }
  }

  // Keep the closest visited point as fallback. If no exact goal is connected
  // to the start, the frontier is exhausted within the start component.
  const exact = isWalkable(target, radius, floor, boxes);
  let closest = { ...origin, heuristic: distance(origin, target), cost: 0 };
  const grid = (col, row) => nodes.get(tile(col, row));
  const links = new Map();
  const search = () => {
    while (open.size) {
      let here;
      for (const node of open) {
        if (!here || node.cost + node.heuristic < here.cost + here.heuristic) here = node;
      }
      open.delete(here);
      if (exact && clear(here, target)) {
        closest = { ...target, parent: here };
        return;
      }
      if (here.heuristic < closest.heuristic) closest = here;
      const visit = next => {
        if (!next) return;
        const cost = here.cost + distance(here, next);
        if (cost >= next.cost - 1e-9 || !clear(here, next)) return;
        next.cost = cost;
        next.parent = here;
        open.add(next);
      };
      if (here.col !== undefined) {
        for (const [dx, dy] of NEIGHBORS) visit(grid(here.col + dx, here.row + dy));
      }
      for (const next of links.get(here) ?? []) visit(next);
    }
  };
  search();

  // Sample the geometric center of gaps that can fall between lattice rows.
  if (exact && distance(closest, target) > 1e-6) {
    connectPassages(narrowPassages(radius, floor, boxes, cell),
      { origin, target, grid, clear, cell, xmin, ymin, open, links });
    search();
  }
  const bridge = exact && cell >= 16 && distance(closest, target) > 1e-6
    ? narrowBridge(origin, target, nodes, clear, cell, xmin, ymin) : null;
  const route = bridge ?? followParents(closest).reverse();
  const result = [...prefix];
  let from = origin;
  for (let i = 0; i < route.length;) {
    let next = route.length - 1;
    while (next > i && !clearSegment(from, route[next], radius, floor, boxes)) next--;
    from = route[next];
    result.push(from);
    i = next + 1;
  }
  return result;
}
