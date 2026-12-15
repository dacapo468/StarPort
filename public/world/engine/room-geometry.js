import { keepsakeLabel, parseKeepsakeKind, normalizeKeepsakeFootprint } from './bond-pack.js';
export { normalizeKeepsakeFootprint };
export const isKeepsakeKind = kind => Boolean(parseKeepsakeKind(kind));
export const KEEPSAKE_EMBLEM = '/world/keepsake-emblem.svg';
export const bondVoiceUrl = path => '/api/intimacy/voice?file=' + encodeURIComponent(path?.slice(7) || '');
export const bondAssetUrl = path => '/api/intimacy/asset?file=' + encodeURIComponent(path?.slice(7) || '');
export function furnitureDefinition(kind, keepsakes, translate) {
  if (Object.hasOwn(FURNITURE_2D, kind)) return FURNITURE_2D[kind];
  const entry = keepsakes?.find(item => item.kind === kind);
  return furniture(entry?.image ? bondAssetUrl(entry.image) : KEEPSAKE_EMBLEM,
    keepsakeLabel(entry, translate), 'keepsake', null);
}
export function keepsakeBoxForFootprint(footprint) {
  const [w, d] = normalizeKeepsakeFootprint(footprint);
  return { left: -40 * w, right: 40 * w, top: -45 * d, bottom: 3 * d };
}
import { clampToFloor, clearSegment, findPath, isWalkable } from './collision.js';

export const ROOM_WIDTH = 1376;
export const ROOM_HEIGHT = 768;
export const FLOOR = Object.freeze({ top: 322, bottom: 753, leftTop: 53, rightTop: 1323,
  leftBottom: 20, rightBottom: 1356 });
// Tallest avatar (140), rig/hop/jump allowance (45), and stacked feedback (73).
export const ROOM_FEEDBACK_TOP = FLOOR.top - 258;
export const PLAYER_SPAWN = Object.freeze({ x: 606, y: 655 });
export const PLAYER_RADIUS = 18;
export const FURNITURE_REACH_PAD = 24;



const slot = (x, y, entryX, entryY, pose = 'sit', facing = 1, depthOffset = 1) => ({
  entry: { x: entryX, y: entryY }, seat: { x, y }, exit: { x: entryX, y: entryY }, pose, facing, depthOffset,
});
const stand = (x, y, facing = 1, pose = 'idle') => slot(x, y, x, y, pose, facing);
const desk = (seatX, seatY, entryX, entryY = 24) => [slot(seatX, seatY, entryX, entryY)];
function furniture(assetId, label, category, box, slots = [], interaction = []) {
  return { assetId, label, category, box: box && {
    left: box[0], right: box[1], top: box[2], bottom: box[3],
  }, slots: slots.map((entry, slotIndex) => ({ ...entry, slotIndex })), interaction };
}

export const FURNITURE_2D = Object.freeze({
  'desk-scholar': furniture('desk_scholar', '学术书案', 'desk', [-87, 87, -59, 3], desk(0, -43, 27)),
  'desk-standard': furniture('desk_standard', '标准工位', 'desk', [-84, 84, -60, 3], desk(0, -51, 24)),
  'desk-holo': furniture('desk_holo', '双屏研发台', 'desk', [-100, 96, -70, 3], desk(0, -54, 27)),
  'collab-whiteboard': furniture('collab_whiteboard', '协作白板', 'collab', [-74, 69, -31, 3],
    [stand(-48, 30, 1, 'work'), stand(48, 30, -1, 'work')]),
  'collab-roundtable': furniture('collab_roundtable', '研讨圆桌', 'collab', [-89, 89, -71, 4],
    [slot(-94, -170, -130, -165, 'sit', 1, -1), slot(95, -170, 130, -165, 'sit', -1, -1),
      slot(-107, -67, -138, -45), slot(107, -67, 138, -45, 'sit', -1)]),
  'collab-tex-screen': furniture('tex_screen', '立地式电子屏', 'collab', [-57, 57, -54, 3],
    [stand(-46, 30, 1, 'work'), stand(46, 30, -1, 'work')]),
  'host-pc': furniture('host_pc', '这台电脑', 'collab', [-85, 85, -67, 3], [],
    [{ x: 0, y: 30 }, { x: -110, y: -18 }, { x: 110, y: -18 }, { x: 0, y: -93 }]),
  'lounge-sofa': furniture('lounge_sofa', '双人沙发', 'decor', [-115, 115, -58, 3],
    [slot(-45, -49, -45, 30), slot(48, -49, 48, 30, 'sit', -1)]),
  'music-speaker': furniture('music_speaker', '星韵留声音响', 'decor', [-50, 50, -43, 3],
    [stand(-45, 29), stand(45, 29, -1)],
    [{ x: 0, y: -69 }, { x: -76, y: -65 }, { x: 76, y: -65 },
      { x: -76, y: -20 }, { x: 76, y: -20 }, { x: -76, y: 29 }, { x: 76, y: 29 }, { x: 0, y: 29 }]),
  bookshelf: furniture('bookshelf', '高挑书架', 'decor', [-92, 88, -32, 3], [stand(0, 29)]),
  'coffee-table': furniture('coffee_table', '茶几茶具', 'decor', [-104, 104, -49, 4],
    [stand(-47, 30), stand(47, 30, -1)]),
  'potted-tree': furniture('potted_tree', '星叶盆栽', 'decor', [-37, 36, -32, 3], [stand(0, 29)]),
  'floor-lamp': furniture('floor_lamp', '落地阅读灯', 'decor', [-26, 26, -26, 3]),
  'rug-rect': furniture('rug_rect', '织物地毯', 'decor', null),
});

export const LEGACY_FURNITURE = Object.freeze([
  { id: 'desk_scholar', kind: 'desk-scholar', x: 331, y: 510, flipX: false },
  { id: 'lounge_sofa', kind: 'lounge-sofa', x: 759, y: 495, flipX: false },
  { id: 'music_speaker', kind: 'music-speaker', x: 1099, y: 511, flipX: false },
  { id: 'host_pc', kind: 'host-pc', x: 166, y: 683, flipX: false },
  { id: 'tex_screen', kind: 'collab-tex-screen', x: 1210, y: 683, flipX: false },
]);

const makeItem = (id, kind, x, y) => Object.freeze({ id, kind, x, y, flipX: false });

export const DEFAULT_FURNITURE = Object.freeze([
  makeItem('bookshelf', 'bookshelf', 143, 446),
  makeItem('desk_scholar', 'desk-scholar', 344, 454),
  makeItem('collab_whiteboard', 'collab-whiteboard', 492, 501),
  makeItem('lounge_sofa', 'lounge-sofa', 278, 555),
  makeItem('floor_lamp', 'floor-lamp', 942, 446),
  makeItem('desk_holo', 'desk-holo', 1094, 452),
  makeItem('potted_tree', 'potted-tree', 1264, 468),
  makeItem('host_pc', 'host-pc', 158, 676),
  makeItem('music_speaker', 'music-speaker', 393, 683),
  makeItem('collab_roundtable', 'collab-roundtable', 1015, 688),
  makeItem('tex_screen', 'collab-tex-screen', 1236, 684),
]);

// Older position-only saves filled missing furniture from the original room.
const legacyDefaults = Object.freeze(DEFAULT_FURNITURE.map(item => {
  const old = {
    bookshelf: [132, 446], collab_whiteboard: [544, 430],
    lounge_sofa: [785, 440], music_speaker: [320, 682],
  }[item.id];
  return old ? makeItem(item.id, item.kind, ...old) : item;
}));

const overlaps = (a, b) => !!a && !!b &&
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function legacyRoomFurniture(positions) {
  if (!positions) return DEFAULT_FURNITURE;
  if (!Object.keys(positions).length) return legacyDefaults;
  return LEGACY_FURNITURE.map(item => {
    const point = positions[item.id];
    return Number.isFinite(point?.x) && Number.isFinite(point?.y)
      ? { ...item, ...clampToFloor(point, 0, FLOOR) } : item;
  });
}

export function resolveRoomFurniture(room2d) {
  if (room2d?.version === 2 && Array.isArray(room2d.items)) return { items: room2d.items, recovered: false };
  const saved = legacyRoomFurniture(room2d?.positions);
  if (saved === DEFAULT_FURNITURE || saved === legacyDefaults) return { items: saved, recovered: false };

  const recovered = !hasReachableHost(saved);
  let legacy = saved;
  if (recovered) {
    const pc = LEGACY_FURNITURE.find(item => item.kind === 'host-pc');
    if (validPlacement(pc, saved)) {
      legacy = saved.map(item => item.id === pc.id ? pc : item);
    } else {
      // Restore only the positions that can coexist with an open route to the computer.
      legacy = [...LEGACY_FURNITURE];
      for (const [index, item] of saved.entries()) {
        if (item !== LEGACY_FURNITURE[index] && validPlacement(item, legacy)) legacy[index] = item;
      }
    }
  }

  const result = [...legacy];
  for (const item of legacyDefaults) {
    if (legacy.some(row => row.id === item.id)) continue;
    const box = furnitureBox(item);
    if (!result.some(row => overlaps(box, furnitureBox(row))) &&
        hasReachableHost([...result, item])) result.push(item);
  }
  return { items: result, recovered };
}

export function roomFurniture(room2d) {
  return resolveRoomFurniture(room2d).items;
}

export function texFurniture(room2d, selectedId, { fallback = true } = {}) {
  const screens = roomFurniture(room2d).filter(item => item.kind === 'collab-tex-screen');
  return screens.find(item => item.id === selectedId) || (fallback ? screens[0] : undefined);
}

export function placementIssue(item, items, player) {
  const box = furnitureBox(item);
  const other = items.filter(row => row.id !== item.id);
  if (!isWalkable(item, 0, FLOOR, []) || other.some(row => overlaps(box, furnitureBox(row)))) return 'overlap';
  const next = [...other, item];
  const boxes = next.map(furnitureBox).filter(Boolean);
  if (!isWalkable(PLAYER_SPAWN, PLAYER_RADIUS, FLOOR, boxes)) return 'spawn';
  if (!hasReachableHost(next, PLAYER_SPAWN, boxes)) return 'host';
  if (player && !hasReachableHost(next, player, boxes)) return 'player';
  const issue = incrementalRouteIssue(items, next);
  return issue;
}

export function validPlacement(item, items, player) {
  return placementIssue(item, items, player) === null;
}

export function nearestPlacement(item, items, center, player) {
  const candidates = [];
  const step = 16;
  for (let y = Math.ceil(FLOOR.top / step) * step; y <= FLOOR.bottom; y += step) {
    for (let x = Math.ceil(FLOOR.leftBottom / step) * step; x <= FLOOR.rightBottom; x += step) {
      candidates.push({ ...item, x, y });
    }
  }
  candidates.sort((a, b) => (a.x - center.x) ** 2 + (a.y - center.y) ** 2 -
    (b.x - center.x) ** 2 - (b.y - center.y) ** 2);
  return candidates.find(candidate => validPlacement(candidate, items, player));
}

const SEAT_AREA = { top: 0, bottom: ROOM_HEIGHT, leftTop: 0, leftBottom: 0,
  rightTop: ROOM_WIDTH, rightBottom: ROOM_WIDTH };

export function clearSeatHop(slot, radius, otherBoxes) {
  return clearSegment(slot.entry, slot.seat, radius, SEAT_AREA, otherBoxes) &&
    clearSegment(slot.seat, slot.exit, radius, SEAT_AREA, otherBoxes);
}

export const furnitureFacing = item => item.flipX ? -1 : 1;

export function localToRoom(item, point) {
  return { x: item.x + furnitureFacing(item) * point.x, y: item.y + point.y };
}

export function furnitureBox(item, keepsakes) {
  const box = isKeepsakeKind(item.kind)
    ? keepsakeBoxForFootprint(item.footprint ?? keepsakes?.find?.(row => row.kind === item.kind)?.footprint)
    : FURNITURE_2D[item.kind]?.box;
  if (!box) return null;
  const a = localToRoom(item, { x: box.left, y: box.top });
  const b = localToRoom(item, { x: box.right, y: box.bottom });
  return { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: a.y, bottom: b.y };
}

export function furnitureSlots(item) {
  return furnitureDefinition(item.kind).slots.map(slot => ({
    ...slot, entry: localToRoom(item, slot.entry), seat: localToRoom(item, slot.seat),
    exit: localToRoom(item, slot.exit), facing: slot.facing * furnitureFacing(item),
  }));
}

export function hasReachableHost(items, start = PLAYER_SPAWN, boxes = items.map(furnitureBox).filter(Boolean)) {
  if (!isWalkable(start, PLAYER_RADIUS, FLOOR, boxes)) return false;
  return items.some(item => item.kind === 'host-pc' &&
    FURNITURE_2D['host-pc'].interaction.some(point => {
      const target = localToRoom(item, point);
      if (!isWalkable(target, PLAYER_RADIUS, FLOOR, boxes)) return false;
      const end = findPath(start, target, PLAYER_RADIUS, FLOOR, boxes).at(-1);
      return end?.x === target.x && end?.y === target.y;
    }));
}

export function preservesSeatAccess(previous, next) {
  const beforeBoxes = previous.map(item => [item.id, furnitureBox(item)]);
  const afterBoxes = next.map(item => [item.id, furnitureBox(item)]);
  const otherBoxes = (rows, id) => rows.filter(row => row[0] !== id && row[1]).map(row => row[1]);
  return previous.every(item => {
    const current = next.find(row => row.id === item.id && row.kind === item.kind);
    if (!current) return true;
    const before = otherBoxes(beforeBoxes, item.id);
    const after = otherBoxes(afterBoxes, item.id);
    const oldSlots = furnitureSlots(item), newSlots = furnitureSlots(current);
    return oldSlots.every((slot, i) => {
      if (clearSeatHop(slot, PLAYER_RADIUS, before) && !clearSeatHop(newSlots[i], PLAYER_RADIUS, after)) return false;
      return ['entry', 'exit'].every(point => !isWalkable(slot[point], PLAYER_RADIUS, FLOOR, before) ||
        isWalkable(newSlots[i][point], PLAYER_RADIUS, FLOOR, after));
    });
  });
}

export function incrementalRouteIssue(previous, next) {
  if (!next.some(item => isKeepsakeKind(item.kind) && !previous.some(old => old.id === item.id &&
      old.kind === item.kind && old.x === item.x && old.y === item.y && old.flipX === item.flipX))) return null;
  if (!preservesSeatAccess(previous, next)) return 'seat';
  return null;
}
