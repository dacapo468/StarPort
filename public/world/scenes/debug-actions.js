import { BOND_ACTION_LEVELS, BOND_DISCOVERIES, canCollectMemory, isExclusiveMemory } from '../engine/bond-pack.js';
import { clearSegment, isWalkable } from '../engine/collision.js';
import { createCompanionMood } from '../engine/companion-mood.js';
import { cancelIntimacy, companionBusy, faceTarget, intimacyPat } from '../engine/intimacy-actions.js';
import { finishLightChatShow } from '../engine/light-chat-show.js';
import { seatReservationsClear } from '../engine/movement.js';
import { isRainyCoastalNight } from '../engine/planet-cities.js';
import { FLOOR } from '../engine/room-geometry.js';
import { stableCompanionIdentity } from '../catalog.js';
import { placeSnapshotActor } from './room-snapshot.js';

import { showForMemory, startPlay, stopPlay } from '../engine/play-shows.js';
const extras = {
  airBullet:'噗，空气弹', onigiriTrio:'三人分饭团',
  retaliation: '调皮反击大招',
};
export const DEBUG_ACTIONS = Object.entries({
  ...Object.fromEntries(Object.entries(BOND_DISCOVERIES).map(([key, [title]]) => [key, title])),
  ...extras,
});
const closeGap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const at = ({ x, y }) => ({ x, y });

export function setDebugMood(scene, actor, value) {
  if (!actor || companionBusy(scene, actor) || !['idle', 'pensive'].includes(value)) return false;
  actor.mood = createCompanionMood(scene.moodRandom, { initial: value });
  return true;
}

export function clearActionCooldowns(scene, actor) {
  for (const key of ['intimacyAt', 'bondInviteAt', 'roomVisitAt', 'sofaInviteAt',
    'retaliationRestUntil', 'memoryPatAt', 'memoryTeaUntil', 'musicInterruptedUntil']) actor[key] = scene.time;
  scene.intimacyAt = scene.roomBond.nextCasualAt = scene.roomBond.nextMusicRoute = scene.time;
  scene.roomBond.bedtime.lastReminder = -Infinity;
}

export function stopDebugAction(scene) {
  stopPlay(scene);
  if (scene.handTrain) scene.handTrain.rally = null;
  const demo = scene.debugPreview;
  if (!demo) return;
  const { actor } = demo;
  if (scene.lightChatShow?.actor === actor) finishLightChatShow(scene);
  if (actor.intimacy?.withPlayer) scene.interruptEmbrace();
  cancelIntimacy(actor);
  scene.roomBond.interrupt(actor);
  if (demo.sync) scene.roomBond.stopListening(scene.player);
  actor.memoryBeat = actor.interactionBeat = actor.reaction = actor.bondGesture = null;
  if (scene.player) scene.player.gesture = scene.player.bondGesture = null;
  scene.debugPreview = null;
}

function standPair(scene, actor, key) {
  const p = scene.player;
  const speaker = scene.furniture.find(item => item.kind === 'music-speaker');
  const music = key === 'syncMusic' || key === 'rainyTide';
  const sofa = key === 'sofaInvite';
  const others = scene.actors.filter(other => other !== actor && other !== p);
  const free = (row, spot) => isWalkable(spot, row.radius, FLOOR, scene.boxes) &&
    others.every(other => closeGap(spot, other) >= row.radius + other.radius + 6) &&
    seatReservationsClear(row, spot, spot, others);
  const speakerBox = scene.boxes.filter(box => box.item !== speaker);
  const nearSpeaker = spot => speaker && closeGap(speaker, spot) <= 160 &&
    clearSegment(spot, speaker, 3, FLOOR, speakerBox);
  const sofas = sofa ? scene.furniture.filter(item => item.kind === 'lounge-sofa') : [];
  const origins = music ? [p, ...(speaker ? [-120, -86, 86, 120].flatMap(x => [-96, 0, 76]
      .map(y => ({ x: speaker.x + x, y: speaker.y + y }))) : [])].filter(nearSpeaker)
    : [p.seat?.slot.exit ?? p, ...sofas.map(item => ({ x: item.x, y: item.y + 119 })), actor.seat?.slot.exit ?? actor];
  for (const origin of origins) {
    if (!free(p, origin)) continue;
    const spot = sofa ? sofas.flatMap(item => scene.availableSlots(actor, item, { ignoreCooldown: true })
      .map(slot => ({ ...slot.seat, seat: { item, slot } }))).find(row => closeGap(row, origin) < 295)
      : [Math.sign(actor.x - origin.x) || 1, -(Math.sign(actor.x - origin.x) || 1)]
        .map(side => ({ x: origin.x + side * (key === 'pat' ? 61 : 79), y: origin.y + 4 }))
        .find(row => free(actor, row) && (!music || nearSpeaker(row)) &&
          clearSegment(origin, row, 6, FLOOR, scene.boxes));
    if (!spot) continue;
    const a = at(spot);
    const b = at(origin);
    scene.cancelInput({ finishPassage: false });
    scene.cancelApproach();
    scene.cancelSocial();
    scene.handTrain.clear();
    scene.releaseSeat(p);
    scene.releaseSeat(actor);
    scene.endVisit(actor);
    placeSnapshotActor(scene, p, b);
    placeSnapshotActor(scene, actor, a, spot.seat);
    if (!spot.seat) faceTarget(actor, p);
    faceTarget(p, actor);
    actor.userPatUntil = 0;
    actor.nextAction = scene.time + 12;
    return true;
  }
  return false;
}

export function playDebugAction(scene, actor, key, dryRun) {
  if (!actor || !scene.companions.includes(actor) || !scene.player || companionBusy(scene, actor) ||
      scene.playerBusy || scene.isIntimacyBlocked({ manual: true })) return '双方空闲时才能试演。';
  if (isExclusiveMemory(key) && !canCollectMemory(key, stableCompanionIdentity(actor.resident))) {
    return '请先选中这条回忆对应的伙伴。';
  }
  if (!DEBUG_ACTIONS.some(([action]) => action === key)) return '当前场景无法播放这个动作。';
  const needed = BOND_ACTION_LEVELS[key] ?? 1;
  const level = scene.state.bonds?.[actor.resident.companionId]?.level ?? 1;
  if (!dryRun && level < needed) return '羁绊等级不足。可开启试演，或提升羁绊后再试。';
  if (!dryRun && key === 'rainyTide' && !isRainyCoastalNight(scene.environment)) return '雨夜听潮需要现实同步的沿海城市雨夜。';
  if (!dryRun && ['rainyTide', 'syncMusic'].includes(key) && !scene.context.musicPlaying?.()) return '请先播放音乐。';
  stopDebugAction(scene);
  if (scene.lightChatShow || scene.companions.some(row => row.intimacy?.withPlayer)) return '请等当前互动结束。';
  scene.roomBond.clearShared();
  scene.roomBond.clearMusic();
  if (!standPair(scene, actor, key)) return '附近没有安全站位。可移到空地后再试。';
  const demo = scene.debugPreview = { actor, key, dryRun, until: scene.time + 14 };
  let started = true;
  switch (key) {
    case 'pat': scene.pat(actor); break;
    case 'tietie': started = intimacyPat(scene, actor, true, { forced: true }) === 'tietie'; break;
    case 'retaliation':
      scene.teaseCombo = null;
      actor.retaliationRestUntil = scene.time;
      for (let i = 0; i < 3; i++) scene.tease(actor, 'tease', { previewMood: 'pensive', previewRetaliation: true });
      started = !!scene.lightChatShow;
      break;
    case 'inviteMusic': case 'inviteGames':
      started = scene.triggerIntimacyAction(actor, key, { preview: true });
      break;
    case 'reversePat': case 'lateNightCare':
      started = scene.roomBond.startVisit(actor, key, scene.environment?.hour >= 22 ? scene.environment.hour : 23);
      break;
    case 'sofaInvite': started = scene.roomBond.inviteToSofa(actor); break;
    case 'syncMusic': case 'rainyTide':
      scene.roomBond.previewSync(actor);
      if (key === 'rainyTide' && dryRun && !isRainyCoastalNight(scene.environment)) scene.discoverBond(actor, key);
      break;
    case 'highFive': started = scene.roomBond.startHighFive(actor, null, { approach: false }); break;
    case 'greet': scene.greetCompanion(actor, true); break;
    case 'tailWag':
      scene.playMemoryPat(actor);
      started = actor.memoryBeat?.key === key;
      break;
    default: started = startPlay(scene,key==='onigiriTrio'?'share_onigiri':showForMemory[key],actor,{debug:true,trio:key==='onigiriTrio'});
  }
  if (started) return null;
  stopDebugAction(scene);
  return '当前场景无法播放这个动作。';
}

export function stepDebugAction(scene) {
  const demo = scene.debugPreview;
  if (!demo) return;
  if (!scene.companions.includes(demo.actor) || scene.time >= demo.until || companionBusy(scene, demo.actor)) {
    stopDebugAction(scene);
    return;
  }

}
