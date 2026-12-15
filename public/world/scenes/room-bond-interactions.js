import { BOND_ACTION_LEVELS } from '../engine/bond-pack.js';
import { BedtimeClock } from '../engine/companion-mood.js';
import { clearSegment, findPath, isWalkable } from '../engine/collision.js';
import { setEntityState } from '../engine/entities.js';
import { autonomousRandom, faceTarget, initialInteractionAt, nextInteractionAt, ROOM_BOND_ACTION_GAP, interactionLevel } from '../engine/intimacy-actions.js';
import { ambianceDelay } from '../shell/audio-lease.js';
import { groundMotionClear, isBeingPassed, seatReservationsClear } from '../engine/movement.js';
import { bySeaWindow } from '../engine/planet-lighting.js';
import { FLOOR, furnitureSlots } from '../engine/room-geometry.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const point = ({ x, y }) => ({ x, y });
const roomRandom = scene => autonomousRandom(scene, 'roomBond');
const standing = (actor, traveling = false) => !actor.seat && !actor.pendingSeat && !actor.transition && !actor.dash &&
  !actor.z && !(actor.vz > 0) && (traveling || !actor.walkDoor) && !actor.nudgeYield;
const still = actor => standing(actor) && !actor.route.length && !actor.manualWalking &&
  !actor.dragWalking && Math.hypot(actor.vx, actor.vy) < 3;
const eligible = (scene, actor, key) =>
  interactionLevel(scene, actor) >= BOND_ACTION_LEVELS[key];

export class RoomBondInteractions {
  constructor(scene, bedtime = new BedtimeClock()) {
    this.scene = scene;
    this.bedtime = bedtime;
    this.visit = null;
    this.listening = new Map();
    this.syncGroup = new Set();
    this.nextMusicRoute = 0;
    this.nextCasualAt = 0;
  }

  scheduleCompanion(actor) {
    const { scene } = this;
    const { visitStart, sofaStart } = scene.profile;
    const random = () => roomRandom(scene);
    actor.roomVisitAt = initialInteractionAt(scene, actor, visitStart, random);
    actor.sofaInviteAt = initialInteractionAt(scene, actor, sofaStart, random);
  }

  delayCasualAction() {
    this.nextCasualAt = this.scene.time + ROOM_BOND_ACTION_GAP;
  }

  pause() {
    this.bedtime.suspend();
    this.stopListening(this.scene.player);
    this.leaveMusicRoute();
    if (!this.scene.context.musicPlaying?.()) this.clearMusic();
    this.clearShared();
  }

  clear() {
    this.pause();
    this.clearMusic();
    this.nextMusicRoute = this.nextCasualAt = this.scene.time;
  }

  clearShared() {
    this.endVisit();
    this.bedtimePending = null;
    this.cancelHighFive();
    this.endSofaInvite();
    this.reply = this.windowWait = this.handWindowWait = null;
    if (this.scene.player) for (const actor of this.scene.actors) actor.bondGesture = actor.bondRecoil = null;
  }

  clearMusic() {
    this.musicFlash = null;
    for (const actor of this.listening.keys()) actor.musicListening = false;
    this.listening.clear();
    this.syncGroup.clear();
    this.syncSince = 0;
    this.leaveMusicRoute();
  }

  leaveMusicRoute() {
    const actor = this.musicWalker;
    if (!actor) return;
    this.musicWalker = null;
    if (actor.route === this.musicRoute) actor.route = [];
    this.musicRoute = null;
  }

  playerBecameBusy() {
    this.stopListening(this.scene.player);
    this.cancelHighFive();
    this.endSofaInvite();
    this.reply = this.windowWait = null;
    if (this.visit?.key !== 'lateNightCare') this.endVisit();
  }

  isSyncListening(actor) { return this.syncGroup.has(actor); }

  holdsListener(actor) {
    return actor !== this.scene.player &&
      (this.isSyncListening(actor) || this.listening.get(actor)?.holdUntil > this.scene.time) &&
      this.scene.companionMood(actor) !== 'busy';
  }

  endSyncGroup() {
    const { scene } = this;
    for (const actor of this.syncGroup) {
      const entry = this.listening.get(actor);
      if (!entry) continue;
      // Continue from the shared playback phase without restarting the animation.
      entry.since = this.syncSince;
      if (actor === scene.player) continue;
      entry.holdUntil = scene.time + ambianceDelay(scene.profile.leisure);
      actor.nextAction = Math.max(actor.nextAction ?? 0, entry.holdUntil);
    }
    this.syncGroup.clear();
    this.syncSince = 0;
    this.musicFlash = null;
  }

  exitPlayerListening() {
    const { player, time } = this.scene;
    player.musicInterruptedUntil = Math.max(player.musicInterruptedUntil ?? 0, time + 2);
    this.stopListening(player);
  }

  stopListening(actor) {
    this.listening.delete(actor);
    const wasSyncing = this.syncGroup.delete(actor);
    if (wasSyncing && (actor === this.scene.player || this.syncGroup.size < 2)) this.endSyncGroup();
    if (actor === this.musicWalker) this.leaveMusicRoute();
    if (this.musicFlash?.pairs.some(pair => pair.includes(actor))) {
      this.musicFlash.pairs = this.musicFlash.pairs.filter(pair => !pair.includes(actor));
      if (!this.musicFlash.pairs.length) this.musicFlash = null;
    }
  }

  interrupt(actor) {
    this.stopListening(actor);
    if (this.visit?.actor === actor || actor === this.scene.player) this.endVisit(true);
    if (this.reply?.actor === actor) this.reply = null;
    if (this.highFive?.actor === actor || actor === this.scene.player) this.cancelHighFive();
    if (this.sofa?.actor === actor) this.endSofaInvite();
  }

  idle(actor) {
    const mood = this.scene.companionMood(actor);
    return mood === 'idle' || (mood !== 'busy' && this.scene.debugPreview?.actor === actor);
  }

  available(actor, traveling = false) {
    const scene = this.scene;
    return !scene.handTrain?.has(actor) && scene.sofaWait?.actor !== actor && this.idle(actor) && standing(actor, traveling) && !actor.intimacy && !actor.social && !actor.visit &&
      actor !== scene.lightChatFocus && !this.holdsListener(actor) && !actor.actionTimer && !scene.isUserIntimacyActive(actor) &&
      !isBeingPassed(actor, scene.actors);
  }

  ownsCompanion(actor) {
    return this.visit?.actor === actor || this.musicWalker === actor || this.holdsListener(actor);
  }

  canStandAt(actor, target) {
    const scene = this.scene;
    const others = scene.actors.filter(row => row !== actor);
    return isWalkable(target, actor.radius, FLOOR, scene.boxes) &&
      others.every(other => distance(other, target) >= Math.max(
        actor.radius + other.radius + 8, other === scene.player ? 0 : 75)) &&
      seatReservationsClear(actor, actor, target, others);
  }

  approach(actor, target) {
    const scene = this.scene;
    if (!this.canStandAt(actor, target)) return null;
    const route = findPath(actor, target, actor.radius, FLOOR, scene.boxes);
    return distance(route.at(-1) ?? actor, target) < 1 ? route : null;
  }

  startVisit(actor, key, hour, completion) {
    const scene = this.scene;
    const p = scene.player;
    if (this.holdsListener(actor)) return false;
    if (!['reversePat', 'lateNightCare', 'highFive'].includes(key)) return false;
    const from = key === 'lateNightCare' ? p.seat?.slot.exit ?? p : p;
    const nearSide = Math.sign(actor.x - from.x) || 1;
    for (const side of [nearSide, -nearSide]) {
      const gap = Math.max(58, actor.radius + p.radius + 12);
      const target = { x: from.x + side * gap, y: from.y + 4 };
        if (!clearSegment(from, target, 7, FLOOR, scene.boxes)) continue;
      const route = this.approach(actor, target);
      if (!route) continue;
      actor.route = route;
      actor.leisureWalking = false;
      actor.routeProgress = null;
      this.visit = { actor, key, hour, completion, target, route, anchor: point(p), arriveBy: scene.time + (completion ? 2.5 : 5) };
      return true;
    }
    return false;
  }

  endVisit(preserveBubble = false) {
    const visit = this.visit;
    if (!visit) return;
    this.visit = null;
    if (visit.actor.route === visit.route) visit.actor.route = [];
    visit.actor.nextAction = Math.max(visit.actor.nextAction ?? 0, this.scene.time + 3);
    if (!visit.arrived && visit.actor.state === 'move' && !visit.actor.route.length) setEntityState(visit.actor, 'idle');
    if (!preserveBubble && visit.bubble && visit.actor.reaction === visit.bubble) visit.actor.reaction = null;
  }

  stepVisit() {
    const scene = this.scene;
    const visit = this.visit;
    if (!visit) return;
    const { actor, key, target, anchor, arrived, completion } = visit;
    const p = scene.player;
    const playerReady = still(p) || (key === 'lateNightCare' && p.seat && !p.transition && !p.manualWalking);
    if (!scene.companions.includes(actor) || !this.available(actor) || !playerReady || distance(p, anchor) > 5 ||
        (key === 'lateNightCare' ? !this.bedtime.previous && scene.debugPreview?.actor !== actor : scene.playerBusy) || scene.lightChatShow ||
        (completion && scene.context.feedbackEpoch?.() !== completion.epoch)) {
      this.endVisit();
      if (completion && scene.context.feedbackEpoch?.() === completion.epoch && scene.companions.includes(actor)) {
        scene.showCompletionFeedback(actor, completion.action, { allowHighFive: false });
      }
      return;
    }
    if (arrived) {
      if (scene.time >= visit.until || distance(actor, target) > 10) this.endVisit();
      return;
    }
    if (scene.time > visit.arriveBy || (!actor.route.length && distance(actor, target) >= 10)) {
      this.endVisit();
      if (completion) scene.showCompletionFeedback(actor, completion.action, { allowHighFive: false });
      return;
    }
    if (actor.route.length) return;
    if (completion) {
      this.endVisit();
      if (!this.startHighFive(actor, completion.action, { approach: false })) {
        scene.showCompletionFeedback(actor, completion.action, { allowHighFive: false });
      }
      return;
    }
    visit.arrived = true;
    visit.until = scene.time + 2.65;
    faceTarget(actor, p);
    scene.bondGesture(actor, 'reach', p);
    scene.bondRecoil(p, 0);
    scene.context.effectSound?.(key === 'lateNightCare' ? 'lateNightChime' : 'pat', { source: 'ambiance', actor });
    scene.context.voice?.(actor,key,'ambient');
    if (key === 'reversePat') this.reply = { actor, until: scene.time + 3 };
    const quiet = key === 'lateNightCare' && scene.playerBusy;
    const text = key === 'lateNightCare' ? quiet ? '加油，忙完了就早点休息喔' :
      (scene.context.translate?.('{hour}点了，早点休息喔', { hour: visit.hour }) ??
        '{hour}点了，早点休息喔').replace('{hour}', String(visit.hour)) :
      '换我摸摸你。';
    actor.reaction = scene.showBubble(actor, key, { text, duration: 2.65, tone: 'soft', autonomous: true },
      { translate: key !== 'lateNightCare' || quiet });
    if (key === 'lateNightCare') this.bedtime.played(Date.now());
    scene.discoverBond(actor, key);
  }

  // Scene route stepping keeps the usual ground collision and passage rules.
  stepOwned(actor, dt, speed) {
    if (this.holdsListener(actor)) {
      actor.vx = actor.vy = 0;
      return true;
    }
    if (actor === this.visit?.actor || actor === this.musicWalker) {
      const ownedMusicRoute = actor === this.musicWalker && actor.route === this.musicRoute;
      const moved = this.scene.stepRoute(actor, speed, dt);
      if (ownedMusicRoute) this.musicRoute = actor.route;
      setEntityState(actor, moved > .12 ? 'move' : 'idle');
      return true;
    }
    return false;
  }

  nearSpeaker(actor, speaker) {
    const seat = actor.seat?.item;
    return seat === speaker || (distance(actor, speaker) <= 173 &&
      clearSegment(actor, { x: speaker.x, y: speaker.y }, 3, FLOOR,
        this.scene.boxes.filter(box => box.item !== speaker)));
  }

  stepMusic(dt) {
    const scene = this.scene;
    const p = scene.player;
    const speaker = scene.furniture.find(item => item.kind === 'music-speaker');
    if (scene.debugPreview?.sync && this.syncGroup.has(p)) return;
    if (!speaker || !scene.context.musicPlaying?.()) {
      this.clearMusic();
      return;
    }
    const arrived = this.musicWalker && !this.musicWalker.route.length ? this.musicWalker : null;
    if (this.musicWalker && (!this.musicWalker.route.length || !this.available(this.musicWalker, true) ||
        scene.time > this.musicRouteUntil || !scene.companions.includes(this.musicWalker))) this.leaveMusicRoute();
    for (const actor of this.listening.keys()) if (!scene.actors.includes(actor)) this.stopListening(actor);
    const participants = [];
    for (const actor of scene.actors) {
      const calm = actor === p ? !scene.playerBusy && !scene.lightChatFocus && !actor.pushIntent :
        this.isSyncListening(actor) ? scene.companionMood(actor) !== 'busy' : this.idle(actor);
      const measure = this.listening.get(actor);
      const passivePlayer = actor === p && measure?.elapsed > 1 && !actor.seat && !actor.pendingSeat &&
        !actor.transition && !actor.dash && !actor.z && !(actor.vz > 0) &&
        !actor.route.length && !actor.manualWalking && !actor.dragWalking;
      const stationary = passivePlayer || still(actor) || (actor.seat?.item === speaker && !actor.transition);
      if (!calm || !stationary || !this.nearSpeaker(actor, speaker) || actor.intimacy ||
          actor.social || actor.visit || actor === this.visit?.actor || actor === scene.lightChatFocus ||
          actor.musicInterruptedUntil > scene.time || scene.lightChatShow?.actor === actor ||
          (actor === p && scene.lightChatLocksPlayer())) {
        if (this.listening.has(actor)) this.stopListening(actor);
        continue;
      }
      let entry = measure;
      if (!entry || (!passivePlayer && distance(actor, entry.anchor) > 3)) {
        this.stopListening(actor);
        entry = { anchor: point(actor), elapsed: 0, since: scene.time };
        this.listening.set(actor, entry);
      }
      if (passivePlayer) Object.assign(entry.anchor, point(actor));
      if (actor === arrived) {
        entry.holdUntil = scene.time + 5;
        actor.nextAction = Math.max(actor.nextAction ?? 0, entry.holdUntil);
      }
      entry.elapsed += dt;
      if (entry.elapsed > 1 && (actor === p || eligible(scene, actor, 'syncMusic'))) participants.push(actor);
    }
    const together = participants.includes(p) && participants.length > 1 ? participants : [];
    if (!together.length && this.syncGroup.size) this.endSyncGroup();
    const added = together.filter(actor => !this.syncGroup.has(actor));
    if (added.length) {
      const partners = (added.includes(p) ? together : added).filter(actor => actor !== p);
      if (!this.syncGroup.size) this.syncSince = scene.time;
      this.musicFlash = { since: scene.time, until: scene.time + .68, pairs: partners.map(actor => [p, actor]) };
      if (partners.length) scene.context.effectSound?.('syncMusic',{source:'ambiance',actor:partners[0]});
      for (const actor of partners) {
        scene.discoverBond(actor, 'syncMusic');
        scene.discoverRainyTide?.(actor);
      }
    } else if (this.musicFlash?.until <= scene.time) this.musicFlash = null;
    this.syncGroup = new Set(together);
    // Recruit standing listeners around the speaker without claiming a furniture slot.
    if (!scene.profile.autonomous || this.musicWalker || scene.time < this.nextMusicRoute ||
        (!this.nearSpeaker(p, speaker) && scene.time < 120)) return;
    this.nextMusicRoute = scene.time + 5;
    const walker = scene.companions.filter(actor => this.available(actor) && !this.ownsCompanion(actor) &&
      !this.listening.has(actor) && eligible(scene, actor, 'syncMusic') && distance(actor, speaker) <= 430)
      .sort((a, b) => distance(a, speaker) - distance(b, speaker))[0];
    if (!walker) return;
    for (const radius of [105, 151]) {
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4;
        const target = { x: speaker.x + radius * Math.cos(angle), y: speaker.y + radius * Math.sin(angle) };
        if (!this.nearSpeaker(target, speaker) || scene.actors.some(actor => actor !== walker && distance(target, actor) < 75)) continue;
        const route = this.approach(walker, target);
        if (!route?.length) continue;
        walker.leisureWalking = false;
        walker.route = this.musicRoute = route;
        this.musicWalker = walker;
        this.musicRouteUntil = scene.time + 5;
        return;
      }
    }
  }

  musicPhase(actor) {
    const entry = this.listening.get(actor);
    if (!entry || entry.elapsed <= 1) return null;
    return (this.scene.time - (this.syncGroup.has(actor) ? this.syncSince : entry.since)) * 5;
  }

  cancelHighFive() {
    const five = this.highFive;
    if (!five) return;
    for (const actor of [this.scene.player, five.actor]) {
      if (actor.bondGesture?.name === 'high-five') actor.bondGesture = null;
    }
    this.highFive = null;
  }

  startHighFive(actor, action, { approach = true } = {}) {
    const scene = this.scene;
    const p = scene.player;
    const gap = distance(actor, p);
    if (scene.handTrain?.has(actor) || this.holdsListener(actor) || !eligible(scene, actor, 'highFive') || scene.playerBusy || !this.idle(actor) ||
        !still(p) || !still(actor) || scene.lightChatShow || this.visit || scene.state.workbenchAttention ||
        gap < 43) return false;
    const reach = gap <= 91 && Math.abs(actor.x - p.x) >= 37 && Math.abs(actor.y - p.y) <= 26 &&
      clearSegment(p, actor, 8, FLOOR, scene.boxes) &&
      groundMotionClear(p, actor, scene.actors.filter(row => row !== actor));
    if (!reach) {
      return Boolean(approach && action && gap <= 220 && this.startVisit(actor, 'highFive', null,
        { action, epoch: scene.context.feedbackEpoch?.() }));
    }
    faceTarget(actor, p);
    faceTarget(p, actor);
    scene.bondGesture(actor, 'high-five', p);
    scene.bondGesture(p, 'high-five', actor);
    this.highFive = { actor, since: scene.time, until: scene.time + .58 };
    if (action) scene.bondBubble(actor, action);
    scene.discoverBond(actor, 'highFive');
    return true;
  }

  endSofaInvite() {
    const offer = this.sofa;
    if (offer?.bubble && offer.actor.reaction === offer.bubble) offer.actor.reaction = null;
    this.sofa = null;
  }

  inviteToSofa(previewActor) {
    const scene = this.scene;
    const p = scene.player;
    if (scene.playerBusy || (!previewActor && (!scene.profile.autonomous || scene.time < this.nextCasualAt)) ||
        scene.lightChatShow || this.visit || this.sofa) return false;
    const seatOf = actor => actor.seat ?? actor.pendingSeat ?? actor.transition?.reservation;
    const ready = previewActor ? [previewActor] : scene.companions.filter(actor => scene.time >= actor.sofaInviteAt)
      .sort((a, b) => a.sofaInviteAt - b.sofaInviteAt);
    for (const actor of ready) {
      const seat = actor.seat;
      if (scene.sofaWait?.actor === actor || this.ownsCompanion(actor) || seat?.item.kind !== 'lounge-sofa' || p.seat?.item === seat.item || actor.transition ||
          actor.intimacy || actor.social || !this.idle(actor) || !eligible(scene, actor, 'sofaInvite') ||
          distance(actor, p) > 340 ||
          scene.actors.some(other => other !== actor && other.seat?.item === seat.item)) continue;
      const slot = furnitureSlots(seat.item).find(row => Math.abs(row.slotIndex - seat.slot.slotIndex) === 1 &&
        !scene.actors.some(other => seatOf(other)?.item === seat.item && seatOf(other).slot.slotIndex === row.slotIndex) &&
        scene.seatClear(p, seat.item, row));
      if (!slot) continue;
      this.sofa = { actor, seat, slot, since: scene.time, until: scene.time + 2.6 };
      faceTarget(actor, slot.seat);
      scene.bondGesture(actor, 'seat-pat', slot.seat);
      scene.context.effectSound?.('sofaPat',{source:'ambiance',actor});
      scene.context.voice?.(actor,'sofaInvite','ambient');
      scene.discoverBond(actor, 'sofaInvite');
      if (scene.profile.sofa) actor.sofaInviteAt = nextInteractionAt(scene, actor, scene.profile.sofa, () => roomRandom(scene));
      this.delayCasualAction();
      return true;
    }
    return false;
  }

  previewSync(actor) {
    const scene = this.scene;
    const p = scene.player;
    this.syncSince = scene.time;
    scene.debugPreview.sync = true;
    for (const row of [p, actor]) {
      this.listening.set(row, { anchor: point(row), elapsed: 1.01, since: scene.time });
      this.syncGroup.add(row);
    }
    this.musicFlash = { since: scene.time, until: scene.time + .68, pairs: [[p, actor]] };
    scene.discoverBond(actor, 'syncMusic');
    scene.discoverRainyTide(actor);
  }

  stepBedtime() {
    const pending = this.bedtimePending;
    if (!pending) return false;
    const scene = this.scene;
    const p = scene.player;
    if (!this.bedtime.previous || pending.until <= scene.time) {
      this.bedtimePending = null;
      return false;
    }
    if (this.visit || (!still(p) && (!p.seat || p.transition || p.manualWalking))) return true;
    while (pending.roster.length) {
      const actor = pending.roster[0];
      if (!scene.companions.includes(actor) || this.holdsListener(actor) || !this.idle(actor)) {
        pending.roster.shift();
        continue;
      }
      const seat = actor.seat ?? actor.pendingSeat ?? actor.transition?.reservation;
      if (seat && isWalkable(seat.slot.exit, actor.radius, FLOOR, scene.boxes)) {
        scene.stand(actor, { checked: true });
        if (actor.seat || actor.transition) return true;
      }
      if (actor.intimacy || actor.visit || actor.social || actor.actionTimer) return true;
      if (this.available(actor) && this.startVisit(actor, 'lateNightCare', pending.hour)) {
        this.stopListening(actor);
        this.bedtimePending = null;
        return true;
      }
      pending.roster.shift();
    }
    this.bedtimePending = null;
    return false;
  }

  step(dt) {
    const scene = this.scene;
    const p = scene.player;
    const now = Date.now();
    if (scene.state.mode !== 'roam' || scene.context.bondClockActive?.() === false) {
      this.pause();
      return;
    }
    const hour = this.bedtime.check(scene.environment, now);
    if (scene.state.workbenchAttention || scene.context.greetingBlocked?.() || scene.context.intimacyBlocked?.()) {
      this.pause();
      return;
    }
    if (this.reply && (this.reply.until <= scene.time || !this.idle(this.reply.actor) || scene.playerBusy)) this.reply = null;
    if (this.highFive && (this.highFive.until <= scene.time || !still(p) || !still(this.highFive.actor) ||
        !this.idle(this.highFive.actor) || scene.playerBusy)) this.cancelHighFive();
    if (this.highFive && !this.highFive.contacted && scene.time - this.highFive.since >= .16) {
      this.highFive.contacted = true;
      scene.context.voice?.(this.highFive.actor,'highFive','ambient');
      scene.context.effectSound?.('highFive', { source: 'ambiance', actor: this.highFive.actor });
    }
    if (this.sofa && (this.sofa.until <= scene.time || scene.playerBusy || !this.idle(this.sofa.actor) ||
        this.sofa.actor.seat !== this.sofa.seat ||
        scene.actors.some(actor => actor !== this.sofa.actor && (actor.seat ?? actor.pendingSeat)?.item === this.sofa.seat.item))) {
      this.endSofaInvite();
    }
    this.stepVisit();
    this.stepMusic(dt);
    if (scene.debugPreview) return;
    if (scene.lightChatShow || !scene.profile.autonomous) return;
    const candidates = key => scene.companions.filter(actor => eligible(scene, actor, key) && this.available(actor) &&
      !this.ownsCompanion(actor)).sort((a, b) => distance(a, p) - distance(b, p));
    if (hour !== null) {
      const roster = scene.companions.filter(actor => this.idle(actor) && eligible(scene, actor, 'lateNightCare'))
        .sort((a, b) => distance(a, p) - distance(b, p));
      if (roster.length) this.bedtimePending = { hour, roster, until: scene.time + 8 };
    }
    if (this.isSyncListening(p) || this.stepBedtime() || scene.companions.some(actor => actor.intimacy?.withPlayer)) return;
    this.inviteToSofa();
    if (!still(p)) this.windowWait = null;
    if (this.visit || !still(p)) return;
    if (scene.playerBusy) { this.windowWait = null; return; }
    if (scene.time < this.nextCasualAt || this.musicPhase(p) !== null) return;
    const ready = candidates('reversePat').filter(actor => scene.time >= actor.roomVisitAt && distance(actor, p) <= 215)
      .sort((a, b) => a.roomVisitAt - b.roomVisitAt);
    if (!ready.length) return;
    const key = 'reversePat';
    const actor = ready.find(actor => this.startVisit(actor, key));
    if (actor) {
      actor.roomVisitAt = nextInteractionAt(scene, actor, scene.profile.visit, () => roomRandom(scene));
      this.delayCasualAction();
    }
  }
}
