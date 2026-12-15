import { findNearestWalkable, isWalkable } from '../engine/collision.js';
import { setEntityState } from '../engine/entities.js';
import { resetMovement, rememberPosition } from '../engine/movement.js';
import { FLOOR } from '../engine/room-geometry.js';
import { restoreEmbrace } from '../engine/intimacy-actions.js';

const TTL = 20_000;
const SUSPENDED_TTL = 24 * 60 * 60 * 1000;
const point = ({ x, y }) => ({ x, y });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const validPoint = row => Number.isFinite(row?.x) && Number.isFinite(row?.y);
const actorId = actor => actor.resident?.companionId ?? '';
const actorTimers = ['nextAction', 'intimacyAt', 'bondInviteAt', 'roomVisitAt', 'sofaInviteAt',
  'retaliationRestUntil', 'musicInterruptedUntil', 'sitCooldownUntil', 'memoryPatAt', 'memoryTeaUntil'];
const roomTimers = ['intimacyAt', 'socialAt', 'greetAt', 'entryGreetingUntil'];
const bondTimers = ['nextCasualAt', 'nextMusicRoute'];
const remaining = (value, time) => Number.isFinite(value) ? Math.max(0, value - time) : null;
const deadlines = (source, fields, time) => Object.fromEntries(fields.filter(key => source[key] !== undefined)
  .map(key => [key, remaining(source[key], time)]));
function restoreDeadlines(target, source, fields, time) {
  for (const key of fields) {
    const value = source?.[key];
    if (value === null) target[key] = Infinity;
    else if (Number.isFinite(value) && value >= 0) target[key] = time + value;
  }
}

export function validWorldSnapshot(snapshot, roomId, now = Date.now()) {
  const age = now - snapshot?.capturedAt;
  const ttl = snapshot?.suspended === true ? SUSPENDED_TTL : TTL;
  return snapshot?.version === 1 && snapshot.roomId === roomId && Number.isFinite(snapshot.capturedAt) &&
    age >= 0 && age <= ttl && validPoint(snapshot.player) && Array.isArray(snapshot.companions);
}

export function exportRoomSnapshot(scene, capturedAt = Date.now()) {
  if (scene.state?.mode !== 'roam') return null;
  const room = scene.roomBond;
  const time = scene.time;
  const captureActor = actor => {
    const reservation = actor.transition?.reservation ?? actor.seat;
    return { ...point(actor), id: actorId(actor), facing: actor.facing, visualFacing: actor.visualFacing,
      seat: actor.seat && !actor.transition ? { id: actor.seat.item.id, slot: actor.seat.slot.slotIndex } : null,
      exit: reservation?.slot.exit, mood: actor.mood && { ...actor.mood },
      timers: deadlines(actor, actorTimers, time),
      fixtureRest: [...(actor.fixtureRestUntil ?? [])].map(([id, until]) => [id, remaining(until, time)]) };
  };
  const hugging = scene.companions.find(actor => ['tietie_walk', 'tietie'].includes(actor.intimacy?.name));
  const action = hugging?.intimacy;
  const previewSync = scene.debugPreview?.sync;
  const hug = action && !(scene.debugPreview?.dryRun && scene.debugPreview.actor === hugging) ?
    { id: actorId(hugging), name: action.name, manual: !!action.manual, forced: !!action.forced,
      age: time - action.since, left: remaining(action.until, time),
      steps: action.steps?.map(step => ({ id: actorId(step.actor), route: step.route.map(point) })) } : null;
  return {
    version: 1, roomId: scene.state.roomId, capturedAt,
    player: captureActor(scene.player), companions: scene.companions.filter(actorId).map(captureActor),
    playerBusy: !!scene.playerBusy, idle: scene.playerIdleTime ?? 0, travel: scene.playerTravelTime ?? 0,
    direction: scene.playerTravel && point(scene.playerTravel),
    timers: deadlines(scene, roomTimers, time), bondTimers: deadlines(room, bondTimers, time),
    bedtime: { age: remaining(capturedAt - room.bedtime.lastReminder, 0), previous: room.bedtime.previous },
    train: scene.handTrain.members.map(actorId).filter(Boolean), hug,
    syncAge: time - room.syncSince,
    listening: previewSync ? [] : [...room.listening].filter(([actor]) => actor === scene.player || actorId(actor))
      .map(([actor, entry]) => ({ id: actorId(actor), anchor: point(entry.anchor), elapsed: entry.elapsed,
        age: time - entry.since, hold: remaining(entry.holdUntil, time), synced: room.syncGroup.has(actor) })),
  };
}

function applyMood(actor, mood) {
  const fields = ['seconds', 'next', 'interactions', 'unattended'];
  if (['idle', 'pensive'].includes(mood?.value) && fields.every(key => Number.isFinite(mood[key]) && mood[key] >= 0)) {
    actor.mood = { value: mood.value, ...Object.fromEntries(fields.map(key => [key, mood[key]])) };
  }
}

export function placeSnapshotActor(scene, actor, point, seat = null) {
  resetMovement(actor, point);
  actor.route = [];
  actor.walkGoal = actor.routeProgress = null;
  actor.pendingSeat = actor.transition = actor.nudgeYield = actor.waitPoint = null;
  actor.leisureWalking = actor.musicListening = false;
  actor.seat = seat;
  if (seat) actor.facing = actor.visualFacing = seat.slot.facing;
  setEntityState(actor, seat?.slot.pose ?? 'idle');
  rememberPosition(actor);
}

export function applyRoomSnapshot(scene, snapshot, now = Date.now()) {
  if (scene.state?.mode !== 'roam' || !validWorldSnapshot(snapshot, scene.state.roomId, now) ||
      (scene.appliedWorldSnapshot?.roomId === snapshot.roomId && scene.appliedWorldSnapshot.at >= snapshot.capturedAt)) return false;
  scene.appliedWorldSnapshot = { roomId: snapshot.roomId, at: snapshot.capturedAt };
  const records = new Map(snapshot.companions.map(row => [row?.id, row]));
  const actors = new Map([['', scene.player], ...scene.companions.filter(actorId).map(actor => [actorId(actor), actor])]);
  const initial = new Map(scene.actors.map(actor => [actor, point(actor)]));
  scene.cancelInput({ finishPassage: false });
  scene.cancelActiveIntimacy();
  scene.cancelSocial();
  scene.pauseRoomBond({ reset: true });
  for (const actor of scene.actors) {
    scene.endVisit(actor);
    scene.releaseSeat(actor);
  }

  const occupied = [];
  const restored = new Set();
  const rows = [...actors].map(([id, actor]) => ({ actor, saved: id ? records.get(id) : snapshot.player }));
  for (const actor of scene.actors) if (!rows.some(row => row.actor === actor)) rows.push({ actor });
  // Apply occupied seats before standing spots so an aisle cannot claim a restored seat.
  rows.sort((a, b) => Number(!!b.saved?.seat) - Number(!!a.saved?.seat) || Number(!!b.saved) - Number(!!a.saved));
  for (const { actor, saved } of rows) {
    const item = saved?.seat && scene.furniture.find(row => row.id === saved.seat.id);
    const slot = item && scene.usableSlots(actor, item).find(row => row.slotIndex === saved.seat.slot);
    const clear = p => occupied.every(other => distance(p, other) >= actor.radius + other.radius - .01);
    const seat = slot && scene.seatClear(actor, item, slot) && clear(slot.seat) &&
      occupied.every(other => other.seat?.item !== item || other.seat.slot.slotIndex !== slot.slotIndex) ? { item, slot } : null;
    const candidates = [saved, slot?.exit, saved?.exit, initial.get(actor)];
    const standing = candidates.find(p => validPoint(p) && clear(p) && isWalkable(p, actor.radius, FLOOR, scene.boxes));
    const blocks = occupied.map(({ x, y, radius }) => ({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius }));
    const at = seat?.slot.seat ?? standing ?? findNearestWalkable(initial.get(actor), actor.radius, FLOOR, [...scene.boxes, ...blocks]);
    const landing = validPoint(at) ? at : initial.get(actor);
    placeSnapshotActor(scene, actor, landing, seat);
    occupied.push(actor);
    if (!saved) continue;
    if (seat || distance(saved, landing) < 1) restored.add(actor);
    if (saved.facing === 1 || saved.facing === -1) actor.facing = saved.facing;
    if (Number.isFinite(saved.visualFacing)) actor.visualFacing = Math.max(-1, Math.min(1, saved.visualFacing));
    actor.lastFacing = actor.facing;
    rememberPosition(actor);
    if (actor !== scene.player) applyMood(actor, saved.mood);
    restoreDeadlines(actor, saved.timers, actorTimers, scene.time);
    if (Array.isArray(saved.fixtureRest)) actor.fixtureRestUntil = new Map(saved.fixtureRest
      .filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' && Number.isFinite(pair[1]))
      .map(([id, delay]) => [id, scene.time + Math.max(0, delay)]));
  }

  const room = scene.roomBond;
  scene.playerBusy = snapshot.playerBusy === true;
  scene.playerIdleTime = Number.isFinite(snapshot.idle) ? Math.max(0, snapshot.idle) : 0;
  scene.playerTravelTime = Number.isFinite(snapshot.travel) ? Math.max(0, snapshot.travel) : 0;
  scene.playerTravel = validPoint(snapshot.direction) ? point(snapshot.direction) : null;
  restoreDeadlines(scene, snapshot.timers, roomTimers, scene.time);
  restoreDeadlines(room, snapshot.bondTimers, bondTimers, scene.time);
  room.bedtime.lastReminder = Number.isFinite(snapshot.bedtime?.age)
    ? snapshot.capturedAt - snapshot.bedtime.age : -Infinity;
  room.bedtime.previous = snapshot.bedtime?.previous ?? null;

  if (Array.isArray(snapshot.train) && !scene.state.workbenchAttention) {
    for (const id of snapshot.train) {
      const actor = actors.get(id);
      if (actor?.resident && restored.has(actor) && scene.companionMood(actor) === 'idle') scene.handTrain.join(actor, 0);
    }
  }
  if (Array.isArray(snapshot.listening)) {
    for (const entry of snapshot.listening) {
      const actor = actors.get(entry?.id);
      if (!actor || !restored.has(actor) || !Number.isFinite(entry.age) || !Number.isFinite(entry.elapsed) ||
          (actor !== scene.player && scene.companionMood(actor) === 'busy')) continue;
      actor.musicListening = true;
      room.listening.set(actor, { anchor: point(actor), elapsed: entry.elapsed, since: scene.time - entry.age,
        holdUntil: Number.isFinite(entry.hold) ? scene.time + entry.hold : undefined });
      if (entry.synced) room.syncGroup.add(actor);
    }
    if (!room.syncGroup.has(scene.player) || room.syncGroup.size < 2) room.syncGroup.clear();
    if (Number.isFinite(snapshot.syncAge)) room.syncSince = scene.time - snapshot.syncAge;
  }

  const partner = actors.get(snapshot.hug?.id);
  if (partner?.resident && restored.has(partner) && restored.has(scene.player) &&
      !partner.seat && !scene.player.seat && scene.companionMood(partner) === 'idle' && !scene.state.workbenchAttention) {
    restoreEmbrace(scene, partner, snapshot.hug, actors);
  }
  scene.resetInteraction();
  scene.invalidateVisuals();
  scene.context.camera.update(1, scene.player, { motion: false });
  return true;
}
