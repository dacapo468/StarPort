import { trainTrackClear, chooseGentle, shareRiceBall, playPose, rangedPlay, startPlay, stepPlay, stopPlay } from '../engine/play-shows.js';
import { drawPlayProps, happyTail } from '../engine/play-props.js';
import { tietieFrame, drawTietie, splitHugArm } from '../engine/tietie.js';
import { applyRoomSnapshot, exportRoomSnapshot } from './room-snapshot.js';
import { HandTrain } from '../engine/hand-train.js';
import { actionForCode, formatKeyCodeLabel } from '../keybinds.js';
import { finishLightChatShow, lightChatEvadeDirection, lightChatLocks, lightChatPose, startLightChatShow, stepLightChatShow } from '../engine/light-chat-show.js';
import { stableCompanionIdentity, resolvePlayerSkin, resolveCompanionSpriteSet, companionPortrait, companionRigBase, resolveCharacterRig } from '../catalog.js';
import { circleHitsBox, clampToFloor, clearSegment, findNearestWalkable, findPath, isWalkable } from '../engine/collision.js';
import { createEntity, drawRigLayers, drawSprite, setEntityState, sortByDepth, spriteBounds, spriteContains, spriteTransform, transformedSpriteBounds,
  groundHaloGeometry, drawGroundHalo } from '../engine/entities.js';
import { COMPANION_SPEED, ROOM_DASH, RUN_SPEED, WALK_SPEED, WORK_SPEED, cancelDash, dashApproaches, dashLaneOccupied, groundMotionClear, manualGait,
  groundPoints, hasOpenYieldSpace, isBeingPassed, moveActor, nudgeActor, planSafeYield, rememberPosition, safeYieldSegmentClear,
  commitPushedCompanion, planBreakDash, planHardPush, pushContact, pushSegmentClear,
  pathDistance, resetMovement, separateActors, startDash, startJump, stepDash, stepMotion, TURN_DURATION } from '../engine/movement.js';
import { gestureDuration, gesturePose, rigTransform, stepRig } from '../engine/rig.js';
import { companionInteractionPose, memoryInteractionPose, pushInteractionPose } from '../engine/interaction-pose.js';
import { drawSeatPatRipple, seatedReachTransform } from '../engine/seated-reach.js';
import { FLOOR, furnitureDefinition, isKeepsakeKind, KEEPSAKE_EMBLEM, bondAssetUrl, PLAYER_RADIUS, PLAYER_SPAWN, ROOM_FEEDBACK_TOP, ROOM_HEIGHT, ROOM_WIDTH,
  FURNITURE_REACH_PAD, clearSeatHop, furnitureBox, furnitureFacing, furnitureSlots, hasReachableHost, localToRoom, placementIssue, resolveRoomFurniture } from '../engine/room-geometry.js';
import { drawAfterimage, Effects, stunOrbitCenters, drawIntimacySticker, drawBondEffects, drawPensiveDots } from '../engine/vfx.js';

import { sampleAlphaMask } from '../engine/alpha-mask.js';
import { autonomousRandom, requestTietieArt, canComfort, cancelIntimacy, companionBusy, faceTarget, interruptEmbrace, intimacyBlocked, intimacyPat, isManualIntimacy, scheduleCompanionIntimacy, startIntimacy, stepIntimacy, updateIntimacy, startTease, startBeckon, pickInteractionLine, personalityOf, interactionLevel } from '../engine/intimacy-actions.js';
import { BOND_ACTION_LEVELS, canCollectMemory, memoryBase, recordedMemory, resolveBondBubble, resolvePushBubble } from '../engine/bond-pack.js';
import { companionIdentity } from '../engine/world-hooks.js';

import { AMBIANCE_PROFILES, ambianceDelay } from '../shell/audio-lease.js';
import { newLayoutId } from '../shell/layout-drafts.js';

import { isRainyCoastalNight } from '../engine/planet-cities.js';
import { manualEnvironment } from '../engine/planet-environment.js';
import { lightFrame, drawWallLight, drawWindow, drawFloorLight, prepareLampLight, litFurniture, drawLampCore, drawAirLight } from '../engine/planet-lighting.js';
import { drawHostScreen } from '../engine/host-screen.js';
import { drawOccupiedRoundtable, linkRoundtableRows, roundtableForegroundAt } from '../engine/roundtable-layers.js';
import { environmentLine } from '../engine/bond-dialogue.js';
import { drawRoomPlaceholder, drawUnloadedSprite, placeholderBox } from '../engine/room-placeholder.js';

import { createCompanionMood, advanceCompanionMood, noteCompanionInteraction } from '../engine/companion-mood.js';
import { RoomBondInteractions } from './room-bond-interactions.js';

export { ROOM_WIDTH, ROOM_HEIGHT };
const boundsOverlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width &&
  a.y < b.y + b.height && b.y < a.y + a.height;
const SPEECH_PADDING = 22;
const SPEECH_TAIL = 3;

function drawSpeechPaper(ctx, box, speakerX, light) {
  const { x, y, width, height } = box;
  const dim = light ? Math.min(1, light.night + light.sunset * .42 + light.shade * .35) : 0;
  const paper = [255 - 27 * dim, 249 - 38 * dim, 238 - 51 * dim].map(Math.round);
  const fill = `rgba(${paper.join(',')}, .94)`;
  const edge = 'rgba(134, 98, 66, .36)';
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 7);
  ctx.fillStyle = fill;
  ctx.shadowColor = 'rgba(71, 42, 23, .18)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = .85;
  ctx.strokeStyle = edge;
  if (ctx.stroke) {
    ctx.stroke();
    const tailX = Math.max(x + 8, Math.min(x + width - 8, speakerX));
    const base = y + height - .75;
    ctx.beginPath();
    ctx.moveTo(tailX - 4, base);
    ctx.lineTo(tailX, y + height + SPEECH_TAIL);
    ctx.lineTo(tailX + 4, base);
    ctx.fillStyle = `rgb(${paper.join(',')})`;
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = '#3a281c';
}

const unit = (x, y) => {
  const d = Math.hypot(x, y);
  return d ? { x: x / d, y: y / d } : null;
};
const canYield = (actor, actors, time) => actor.activity.type === 'idle' && !actor.seat && !actor.pendingSeat && !actor.transition &&
  !actor.intimacy && !actor.dash && !actor.route.length && !actor.walkYield && !actor.walkDoor && actor.state !== 'happy' &&
  !(actor.social?.until > time) && !isBeingPassed(actor, actors);
const PUSH_SOUND_INTERVAL = 1.8;
const PUSH_TEXT_INTERVAL = 12;
const ENTRY_GREETING_COOLDOWN_MS = 100_000;
const ENTRY_GREETING_KEY = 'starport-world-last-entry-greeting';
const HAND_TRAIN_JOIN = {
  gentle: [["来，牵着我的手。","嗯，一起走呀。"], 7],
  clingy: [["牵紧哦，我来啦～","我也要牵手！"], 11],
  tsundere: [["就陪你走一小会儿啊。","手给我，我又没说不去。"], 6],
  energetic: [["好耶，开火车！","等等我，我也来！"], 14],
  cool: [["……随你。","嗯，手给你。"], 4],
  chill: [["好啊，带我一个。","走呗，我跟着。"], 6],
};
const HAND_TRAIN_SEATED = ["哈哈，歇会儿再玩吧。","好啦，我就在这儿陪你。"];
const EMPTY_TEASE_LINES = ['你在演哪出？', '干嘛呢你。', '对着空气较什么劲呀。'];
const WORK_RETURN_DELAY = 3;
const PUSH_ACCOUNTING_INTERVAL = 3;
const PUSH_SEAT_SECONDS = .5;
const PUSH_CONTEST_SECONDS = 1.5;
const CONTEST_REPLIES = {
  gentle: '好啦，笑够了，给你让个道。',
  chill: '行行行，你先过。',
  clingy: '好嘛，我让你过去～',
  tsundere: '哼，我偏不让。',
  energetic: '来呀，再比比谁力气大！',
  cool: '我还站得住。',
};
const yieldsInContest = new Set(['gentle', 'chill', 'clingy']);
const aligned = (a, b) => a.x * b.x + a.y * b.y;
const COMPANION_RADIUS = 17;
const SPAWN_GRID = 16;
const SPAWN_ANCHORS = [[751, 615], [322, 554], [1048, 548], [455, 709], [171, 688], [1252, 715],
  [810, 392], [568, 373], [1117, 398], [270, 392], [990, 716]].map(([x, y]) => ({ x, y }));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const workKinds = ['desk-holo', 'desk-scholar', 'desk-standard'];
const meetingKinds = ['collab-whiteboard', 'collab-roundtable'];
const editingKinds = ['collab-tex-screen', ...workKinds];
const leisureKinds = ['lounge-sofa', 'bookshelf', 'coffee-table', 'potted-tree'];
const LEISURE_BREAK = 2;
const FIXTURE_REUSE_DELAY = 28;
const LEISURE_WALK_DISTANCE = 96;
const INTERACT_ENTER = 125;
const INTERACT_EXIT = 135;
const BECKON_RANGE = 280;
const SEATED_BECKON_RANGE = 360;
const FOCUS_MARGIN = 15;
const FOCUS_MIN_HOLD = .28;
const TEASE_WINDOW = 1.45;
const ROUTE_DASH_DELAY = .33;
const ROUTE_STALL_LIMIT = 1.5;
const BOND_LOCK_SECONDS = 2.8;
const BOND_LOCK_DRIFT = 40;
const interactive = item => item?.resident || ['host-pc', 'lounge-sofa', 'music-speaker', 'collab-roundtable'].includes(item?.kind);
const reservationOf = actor => actor.seat || actor.pendingSeat || actor.transition?.reservation;
const occupiedSeat = actor => actor.transition ? null : actor.seat;
const compareCompanions = (a, b) => a.id < b.id ? -1 : Number(a.id > b.id);
const sameFurniture = (a, b) => a && a.kind === b.kind && a.x === b.x && a.y === b.y && !!a.flipX === !!b.flipX;
const taskType = status => waitForUser(status?.status) ? status.status : status?.editingFiles ? 'editingFiles' : status?.status || 'idle';
const working = type => ['running', 'editingFiles', 'queued'].includes(type);
const waitForUser = type => type === 'asking' || type === 'awaiting-approval';
const actorHappyHold = (actor, time) => actor.interactionBeat?.name === 'levelUp' &&
  time - actor.interactionBeat.since >= .40 && time - actor.interactionBeat.since < .90;
const localPatBusy = actor => working(actor.activity?.type) || waitForUser(actor.activity?.type) ||
  working(actor.status?.status) || waitForUser(actor.status?.status);
const interruptsIntimacy = companionBusy;
function shuffle(rows) {
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}
const badges = {
  'awaiting-approval': ['?', '#a76829'], asking: ['?', '#a76829'], running: ['···', '#24638a'],
  busyRoaming: ['···', '#547888'], editingFiles: ['⌨', '#277e6c'], queued: ['⋯', '#655d91'], unread: ['✓', '#287858'],
};

const interactionCues = {
  pat: [[.24, 'warm']], beckon: [[.14, 'surprise']], tease: [[.115, 'surprise']],
  tease_playful: [[.115, 'surprise']], tease_playful_reply: [[.18, 'warm']],
  tease_warning: [[.24, 'warning']],
  greet: [[.18, 'heart']], workDone: [[.19, 'spark'], [.33, 'spark'], [.49, 'spark']], levelUp: [[.31, 'warm'], [.48, 'flower'], [.74, 'flower']],
  tietie: [[.94, 'warm'], [1.05, 'heart'], [1.54, 'heart']],
  invite_offer: [[.25, 'invite']],
};

function easeIntimacyVisual(current, target, ease) {
  const next = current + (target - current) * ease;
  return !target && Math.abs(next) < .0001 ? 0 : next;
}

export class LivingRoomScene {
  id = 'living-room';
  title = '星港客厅';
  enter(context) {
    this.context = context;
    this.entryGreetingUntil = 0;
    try {
      const stored = Number(context.sessionStorage?.getItem(ENTRY_GREETING_KEY));
      if (stored > 0 && stored <= Date.now()) this.lastEntryGreetingAt = stored;
    } catch {}
    this.roomTouches = new Set();
    this.player = createEntity({ ...PLAYER_SPAWN, radius: PLAYER_RADIUS, label: '星港领航员', tags: new Set(['player']), route: [] });
    this.companions = [];
    this.waitingCompanions = [];
    this.spawnCandidates = null;
    this.nextAdmissionAt = 0;
    this.furniture = [];
    this.boxes = [];
    this.effects = new Effects();
    this.layoutSignature = null;
    this.renderedSprites = null;
    this.furnitureFades = new WeakMap();
    this.furnitureFadeAt = 0;
    this.state = null;
    this.pointerTarget = null;
    this.portraits = new Map();
    this.roomImageRequests = new Set();
    this.bondSprites = new Map();
    this.time = 0;
    this.soundAt = 0;
    this.buildPreview = null;
    this.selectedId = null;
    this.teamStations = new Map();
    this.socialAt = this.intimacyAt = Infinity;
    this.pushTextAt = this.pushSoundAt = this.passByAt = 0;
    const initialAmbiance = context.ambiance?.();
    this.ambiance = AMBIANCE_PROFILES[initialAmbiance] ? initialAmbiance : 'daily';
    this.waitingSeatExits = new Set();
    this.lightChatShow = this.lightChatFocus = null;
    this.playerBusy ??= false;
    const crypto = globalThis.crypto;
    const sample = new Uint32Array(1);
    this.moodRandom = context.moodRandom ?? (crypto?.getRandomValues
      ? () => crypto.getRandomValues(sample)[0] / 0x1_0000_0000
      : Math.random);
    this.handTrain = new HandTrain(this);
    this.roomBond = new RoomBondInteractions(this, this.roomBond?.bedtime);
    this.resetInteraction();
  }
  companionMood(actor) {
    if (companionBusy(this, actor) || this.needsAttention(actor)) return 'busy';
    return actor.mood?.value ?? 'idle';
  }
  noteBondInteraction(actor, soothe = false) {
    actor.mood ??= createCompanionMood(this.moodRandom);
    noteCompanionInteraction(actor.mood, personalityOf(actor), { soothe, random: this.moodRandom });
  }
  setPlayerBusy(busy) {
    this.playerBusy = busy;
    if (busy) {
      stopPlay(this);
      this.interruptEmbrace();
      this.roomBond?.playerBecameBusy();
      this.cancelActiveIntimacy({ autonomousOnly: true });
    }
  }
  pauseRoomBond({ reset = false } = {}) {
    this.handTrain?.clear();
    this.sofaWait = null;
    const show = this.lightChatShow;
    if (show?.trainHit || show?.name === 'go_to_sofa' || show?.phase === 'travel') finishLightChatShow(this);
    if (reset) this.roomBond?.clear();
    else this.roomBond?.pause();
    if (this.player) for (const actor of this.actors) actor.bondGesture = actor.bondRecoil = null;
  }
  bondGesture(actor, name, target) {
    actor.bondGesture = { name, since: this.time, target: name === 'seat-pat' ? target : null, stage: 1, direction: unit(target.x - actor.x, target.y - actor.y),
      variant: name === 'reach' ? 'pat' : null, contact:name==='high-five'?{x:(actor.x+target.x)/2,y:(actor.y+target.y)/2-79}:null };
  }
  bondRecoil(actor, direction) {
    actor.bondRecoil = { direction, since: this.time };
  }
  playRetaliationPoke(actor) {
    const rows = this.gestureRows();
    const target = this.gesturePoint(this.player, rows);
    const source = this.gesturePoint(actor, rows);
    this.roomBond?.stopListening(this.player);
    faceTarget(actor, this.player);
    this.bondGesture(actor, 'poke', this.player);
    actor.bondGesture.direction = unit(target.x - source.x, target.y - source.y);
    this.bondRecoil(this.player, Math.sign(this.player.x - actor.x));
    const show = this.lightChatShow;
    if (show?.name === 'poke_back') {
      const shy = personalityOf(actor) === 'tsundere';
      show.expression = shy ? 'shy' : null;
      actor.reaction = this.showBubble(actor, 'poke_back', {
        text: shy ? '哼，礼尚往来！' : '……幼稚。', duration: 1.75, tone: 'soft',
      });
    }
    if (this.context.motion) this.effects.spawnInteraction('warm', target.x, target.y - (target.height ?? 136) * .5,
      { actor, direction: this.player.bondRecoil.direction, autonomous: false });
    this.context.effectSound?.('tease', { source: 'user', actor });
  }
  resetInteraction() {
    this.teaseCombo = this.interactionHeading = this.player.gesture = null;
    this.interaction = {
      slots: [],
      focused: null,
      focusedAt: -Infinity,
      challenger: null,
      challengerAt: -Infinity,
      bondLock: null,
      secondaryFocus: { focused: null, challenger: null },
    };
  }
  exit() {
    this.pauseRoomBond({ reset: true });
    finishLightChatShow(this);
    this.clearInteractionFeedback();
    this.lightChatFocus = this.player.lightChatBubble = null;
    this.player.gesture = this.teaseCombo = null;
    this.roomTouches.clear();
    this.clearRoomImages();
    this.cancelInput({ finishPassage: false });
    for (const actor of this.actors) this.releaseSeat(actor);
  }
  get actors() { return [this.player, ...this.companions]; }
  lightChatLocksPlayer() { return lightChatLocks(this, this.player); }
  interruptBullCharge() {
    if (this.lightChatShow?.bullCharge) finishLightChatShow(this);
  }
  pauseLightChatForAttention() {
    this.interruptBullCharge();
    if (this.lightChatShow?.retaliation) finishLightChatShow(this);
    else if (this.lightChatShow) this.lightChatShow.interruptedByAttention = true;
    this.roomBond?.pause();
  }
  lightChatTarget() {
    return this.getBondTarget();
  }
  trackRoomTouch(event) {
    if (event.pointerType !== 'touch') return false;
    if (event.type === 'pointerdown') this.roomTouches.add(event.pointerId);
    else this.roomTouches.delete(event.pointerId);
    return this.roomTouches.size > 1;
  }
  exportWorldSnapshot(now) { return exportRoomSnapshot(this, now); }
  applyWorldSnapshot(snapshot, now) { return applyRoomSnapshot(this, snapshot, now); }

  restorePlayerPosition({ x, y }) {
    const point = { x, y };
    const radius = this.player.radius;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !isWalkable(point, radius, FLOOR, this.boxes) ||
        !hasReachableHost(this.furniture, point, this.boxes)) return false;
    for (const actor of this.companions) {
      const slot = reservationOf(actor)?.slot;
      const gap = actor.radius + radius;
      if (distance(point, actor) < gap || (slot && [slot.entry, slot.exit].some(at => at && distance(point, at) < gap))) {
        return false;
      }
    }
    resetMovement(this.player, point);
    this.context.camera.update(1, this.player, { motion: false });
    return true;
  }
  cancelInput({ finishPassage = true, playerOnly = false } = {}) {
    stopPlay(this);
    this.cancelApproach();
    this.context.keys.clear();
    this.tietieHold = null;
    for (const actor of this.companions) {
      this.flushPlayerPush(actor);
      actor.playerPush = null;
    }
    this.pointerTarget = null;
    this.player.pushIntent = this.player.pushContactDirection = this.player.pushPose = null;
    for (const actor of this.companions) actor.pushContest = actor.pushPose = null;
    this.player.nudgeYield = null;
    this.player.jumpRequested = false;
    this.player.dashRequested = false;
    this.endDragWalk();
    this.player.vx = this.player.vy = 0;
    for (const actor of playerOnly ? [this.player] : this.actors) cancelDash(actor, { finishPassage });
    this.effects.clearDash(playerOnly ? this.player : undefined);
  }
  syncShellState(state) {
    const old = this.state;
    const changedRoom = old?.roomId !== state.roomId;
    if (changedRoom || state.mode !== 'roam') {
      this.pauseRoomBond({ reset: changedRoom });
      finishLightChatShow(this);
      this.lightChatFocus = this.player.lightChatBubble = null;
      this.player.gesture = this.teaseCombo = null;
      for (const actor of this.companions) actor.lightChatBubble = null;
      this.clearEnvironmentBubbles();
      this.cancelSocial();
      this.cancelActiveIntimacy();
    }
    const enteringBuild = old?.mode !== 'build' && state.mode === 'build';
    if (changedRoom) {
      this.clearRoomImages();
      this.cancelInput({ finishPassage: false });
      this.renderedSprites = null;
    }
    if (changedRoom || enteringBuild) {
      for (const actor of this.companions) this.flushPlayerPush(actor);
      this.seatPush = null;
    }
    this.state = state;
    if (enteringBuild) this.pauseRoomBond();
    if (state.workbenchAttention) {
      this.handTrain.clear();
      this.sofaWait = null;
      if (this.lightChatShow?.name === 'go_to_sofa') finishLightChatShow(this);
    }
    if (state.workbenchAttention) {
      this.roomBond?.pause();
      if (this.lightChatShow?.retaliation) finishLightChatShow(this);
      this.interruptBullCharge();
      this.interruptEmbrace();
    }
    this.player.arcade = Boolean(this.rigFor(this.player)) && state.movementStyle !== 'classic';
    this.syncRigState(this.player);
    const { items, recovered } = resolveRoomFurniture(state.room2d || { positions: state.positions });
    if (recovered && (changedRoom || !this.recoveredLegacyLayout)) {
      this.context.toast?.('已在客厅恢复通往电脑的路线');
    }
    this.recoveredLegacyLayout = recovered;
    const signature = JSON.stringify(items);
    if (changedRoom || old?.keepsakeCatalogVersion !== state.keepsakeCatalogVersion || signature !== this.layoutSignature) {
      if (changedRoom || signature !== this.layoutSignature) {
        this.pauseRoomBond();
        finishLightChatShow(this);
        this.cancelApproach();
      }
      const previous = new Map(this.furniture.map(item => [item.id, item]));
      this.furniture = items.map(item => {
        const existing = previous.get(item.id);
        const { label, assetId } = furnitureDefinition(item.kind, state.keepsakes, this.context.translate);
        if (!changedRoom && sameFurniture(existing, item) && JSON.stringify(existing.footprint) === JSON.stringify(item.footprint)) {
          return Object.assign(existing, { label, assetId });
        }
        return { ...item, label, assetId };
      });
      this.rebuildCollision();
      const collisionChanged = changedRoom || this.furniture.some(item => furnitureBox(item) && previous.get(item.id) !== item) ||
        [...previous.values()].some(item => furnitureBox(item) && !this.furniture.some(next => next.id === item.id));
      this.layoutSignature = signature;
      this.pointerTarget = null;
      if (collisionChanged) {
        this.spawnCandidates = null;
        this.leisureRegions = null;
        if (!changedRoom) this.reconcileFurniture();
      }
    }
    if (changedRoom) {
      this.seatPush = null;
      this.releaseSeat(this.player);
      resetMovement(this.player, this.safeLanding(PLAYER_SPAWN, this.player.radius));
      this.player.recoveryFadeUntil = 0;
      this.player.nudgeYield = null;
      this.companions = [];
      this.waitingCompanions = [];
      this.teamStations.clear();
      this.effects.effects = [];
      this.scheduleAutonomousActions();
      this.entryGreetingUntil = state.mode === 'roam' && this.profile.autonomous ? this.time + 5 : 0;
      this.greetAt = this.time + .65;
      this.resetInteraction();
      this.context.camera.endPan();
    }
    if (enteringBuild || (changedRoom && state.mode === 'build')) {
      this.cancelInput();
      this.resetInteraction();
      this.stand(this.player);
      if (this.player.transition) this.releaseSeat(this.player);
      this.context.camera.beginPan();
    } else if (state.mode !== 'build') this.context.camera.endPan();
    const residents = new Map(state.residents.map(resident => [resident.id, resident]));
    this.companions = this.companions.filter(actor => {
      if (residents.has(actor.id)) return true;
      this.handTrain.remove(actor);
      if (this.sofaWait?.actor === actor) this.sofaWait = null;
      this.roomBond?.interrupt(actor);
      if (this.lightChatShow?.actor === actor) {
        finishLightChatShow(this);
        this.player.lightChatBubble = null;
      }
      if (this.lightChatFocus === actor) this.lightChatFocus = null;
      this.flushPlayerPush(actor);
      this.effects.clearInteractions(actor);
      if (this.player.interactionBeat?.partner === actor) this.player.interactionBeat = null;
      if (this.player.gesture?.target === actor) this.player.gesture = null;
      cancelDash(actor);
      actor.rigMotion = null;
      return false;
    });
    for (const actor of this.companions) this.updateCompanionResident(actor, residents.get(actor.id));
    this.handTrain.prune();
    this.reconcileEnvironmentBubble();
    this.reconcileSocial();
    for (const actor of this.companions) {
      if (!interruptsIntimacy(this, actor)) continue;
      this.roomBond?.interrupt(actor);
      if (this.needsAttention(actor) && this.lightChatShow?.actor === actor && this.lightChatShow.retaliation) {
        finishLightChatShow(this);
      }
      cancelIntimacy(actor);
      actor.interactionBeat = null;
      this.effects.clearInteractions(actor);
      if (this.player.gesture?.target === actor) this.player.gesture = null;
    }
    if (this.approach && !this.resolveInteractionTarget(this.approach.id)) this.cancelApproach();
    this.context.revalidateVoice?.();
    const waitingCount = this.waitingCompanions.length;
    const known = new Set(this.companions.map(actor => actor.id));
    const waiting = [];
    for (const previous of this.waitingCompanions) {
      const resident = residents.get(previous.id);
      if (!resident || known.has(resident.id)) continue;
      known.add(resident.id);
      waiting.push(resident);
    }
    const newcomers = [...residents.values()].filter(resident => !known.has(resident.id));
    const isLittleFish = resident => resolveCompanionSpriteSet(resident)?.idle === 'xiaofeiyu_idle';
    newcomers.sort((a, b) => Number(isLittleFish(b)) - Number(isLittleFish(a)));
    this.waitingCompanions = [...waiting, ...newcomers];
    this.admitWaitingCompanions(waitingCount);
    if (this.pointerTarget?.resident && !this.companions.includes(this.pointerTarget)) this.pointerTarget = null;
  }
  updateCompanionResident(actor, resident) {
    actor.resident = resident;
    actor.spriteSet = resolveCompanionSpriteSet(resident);
    actor.rigBase = companionRigBase(resident);
    this.syncRigState(actor);
    actor.label = resident.name;
    actor.status = this.state.status(resident);
  }
  admitWaitingCompanions(previousCount = this.waitingCompanions.length) {
    if (!this.waitingCompanions.length) return;
    this.nextAdmissionAt = this.time + .5;
    const origin = this.playerFloorPoint;
    if (!this.spawnCandidates || !clearSegment(origin, this.spawnCandidates.start, COMPANION_RADIUS, FLOOR, this.boxes)) {
      this.spawnCandidates = this.companionSpawnCandidates();
    }
    const occupied = this.actors;
    while (this.waitingCompanions.length) {
      const index = this.companions.length;
      const spawn = this.companionSpawn(index, this.spawnCandidates, occupied);
      if (!spawn) break;
      const resident = this.waitingCompanions.shift();
      const actor = createEntity({ id: resident.id, ...spawn, radius: COMPANION_RADIUS,
        nextAction: this.time + (this.ambiance === 'lively' ? 1.2 : this.ambiance === 'quiet' ? 25 : 14) + index * .75, route: [], planAt: 0,
        activity: { type: 'idle', key: null }, activitySeen: this.time });
      actor.mood = resident.welcome
        ? createCompanionMood(this.moodRandom, { initial: 'idle' })
        : createCompanionMood(this.moodRandom);
      this.updateCompanionResident(actor, resident);
      scheduleCompanionIntimacy(this, actor);
      this.roomBond?.scheduleCompanion(actor);
      occupied.push(actor);
      this.companions.push(actor);
    }
    const waiting = this.waitingCompanions.length;
    if (waiting && waiting !== previousCount) this.context.toast?.(this.context.translate?.('客厅暂满，{count} 位伙伴在门外候场', { count: waiting }) ?? `客厅暂满，${waiting} 位伙伴在门外候场`);
  }
  get playerFloorPoint() {
    return this.player.seat?.slot.exit || this.player.transition?.reservation.slot.exit || this.player;
  }
  reconcileFurniture() {
    for (const [key, item] of this.teamStations) {
      if (!this.furniture.includes(item)) this.teamStations.delete(key);
    }
    const playerFloorPoint = this.playerFloorPoint;
    const playerNeedsRescue = !hasReachableHost(this.furniture, playerFloorPoint, this.boxes);
    for (const actor of this.actors) {
      if (actor === this.player && playerNeedsRescue) {
        this.releaseSeat(actor);
        resetMovement(actor, this.safeLanding(PLAYER_SPAWN, actor.radius));
        actor.recoveryFadeUntil = this.time + .26;
        this.context.toast?.('客厅布局已更新，已返回客厅中央');
        continue;
      }
      const reserved = reservationOf(actor);
      if (reserved && (!this.furniture.includes(reserved.item) || !this.seatClear(actor, reserved.item, reserved.slot))) {
        this.releaseSeat(actor);
        actor.planAt = 0;
        continue;
      }
      if (actor.seat || actor.transition) continue;
      if (!isWalkable(actor, actor.radius, FLOOR, this.boxes)) {
        this.releaseSeat(actor);
        actor.planAt = 0;
        continue;
      }
      if (actor.route.every((point, index) => clearSegment(actor.route[index - 1] || actor, point, actor.radius, FLOOR, this.boxes))) continue;
      const goal = actor.route.at(-1);
      actor.route = findPath(actor, goal, actor.radius, FLOOR, this.boxes);
      if (reserved && (!actor.route.length || distance(actor.route.at(-1), goal) > 1e-6)) {
        this.releaseSeat(actor);
        actor.planAt = 0;
      }
    }
  }
  rebuildCollision() {
    this.boxes = [];
    for (const item of this.furniture) {
      const box = furnitureBox(item);
      if (box) this.boxes.push({ ...box, item });
    }
  }
  safeLanding(point, radius) {
    return findNearestWalkable(point, radius, FLOOR, this.boxes) ?? point;
  }
  companionSpawnCandidates() {
    const radius = COMPANION_RADIUS;
    const start = this.safeLanding(this.playerFloorPoint, radius);
    const all = [];
    if (!isWalkable(start, radius, FLOOR, this.boxes)) return { start, all, clear: [] };

    const seen = new Set();
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const expand = seed => {
      const grid = [];
      const add = (col, row, from) => {
        const key = col + ',' + row;
        if (seen.has(key)) return;
        const point = { x: start.x + col * SPAWN_GRID, y: start.y + row * SPAWN_GRID };
        if (!clearSegment(from, point, radius, FLOOR, this.boxes)) return;
        seen.add(key);
        grid.push({ col, row, point });
        all.push(point);
      };
      const col = Math.floor((seed.x - start.x) / SPAWN_GRID);
      const row = Math.floor((seed.y - start.y) / SPAWN_GRID);
      for (const dx of [0, 1]) for (const dy of [0, 1]) add(col + dx, row + dy, seed);
      for (let i = 0; i < grid.length; i++) {
        const node = grid[i];
        for (const [dx, dy] of directions) add(node.col + dx, node.row + dy, node.point);
      }
    };
    expand(start);

    // A coarse grid can miss the center of a narrow doorway. Probe uncovered
    // spawn areas with the full pathfinder, then flood-fill from each proven landing.
    for (const anchor of SPAWN_ANCHORS) {
      const target = findNearestWalkable(anchor, radius, FLOOR, this.boxes);
      if (!target || all.some(point => distance(point, target) <= 2 * SPAWN_GRID &&
          clearSegment(point, target, radius, FLOOR, this.boxes))) continue;
      const route = findPath(start, target, radius, FLOOR, this.boxes);
      const last = route.at(-1);
      if (!last || distance(last, target) > 1e-6) continue;
      all.push(last);
      expand(last);
    }

    const doors = this.furniture.flatMap(item => [
      ...furnitureSlots(item).flatMap(slot => [slot.entry, slot.exit]),
      ...furnitureDefinition(item.kind).interaction.map(point => localToRoom(item, point)),
    ]);
    return { start, all, clear: all.filter(point => doors.every(door => distance(point, door) >= radius * 2)) };
  }
  companionSpawn(index, candidates, occupied) {
    const anchor = SPAWN_ANCHORS[index % SPAWN_ANCHORS.length];
    const nearest = (points, spacing) => {
      let best;
      let bestDistance = Infinity;
      for (const point of points) {
        const d = distance(point, anchor);
        if (d < bestDistance && occupied.every(actor => distance(point, actor) >=
            Math.max(spacing, actor.radius + COMPANION_RADIUS))) {
          best = point;
          bestDistance = d;
        }
      }
      return best;
    };
    for (const spacing of [115, 96, 76, 56, 38]) {
      const point = nearest(candidates.clear, spacing);
      if (point) return point;
    }
    return nearest(candidates.all, COMPANION_RADIUS * 2);
  }
  get playerSkin() { return resolvePlayerSkin(this.state?.playerSkinId); }
  rigFor(actor) {
    if (actor === this.player) return resolveCharacterRig(this.playerSkin, this.context.rigs);
    if (!actor.spriteSet) return this.context.rigs?.get(actor.rigBase);
    return resolveCharacterRig(actor.spriteSet, this.context.rigs, actor.rigBase ?? null);
  }
  syncRigState(actor) {
    const rig = this.rigFor(actor);
    if (actor.motionRig !== rig) {
      cancelDash(actor, { finishPassage: actor === this.player });
      actor.rigMotion = null;
      actor.motionRig = rig;
      actor.gaitStride = rig?.walkStride;
    }
    return rig;
  }
  clearRoomImages() {
    for (const image of this.roomImageRequests) {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    this.roomImageRequests.clear();
    this.portraits.clear();
    this.bondSprites.clear();
  }

  loadRoomImage(url, commit) {
    const image = new Image();
    this.roomImageRequests.add(image);
    const finish = () => {
      this.roomImageRequests.delete(image);
      image.onload = image.onerror = null;
    };
    const scope = this.context;
    image.onload = () => { finish(); if (!scope.signal?.aborted && this.context === scope) commit(image); };
    image.onerror = finish;
    image.src = url;
  }

  spriteFor(actor) {
    const sprites = actor === this.player ? this.playerSkin : actor.spriteSet;
    const pose = occupiedSeat(actor)?.slot.pose === 'sit' ? 'sit' : actor.state === 'sit' ? 'idle' : actor.state;
    const id = sprites?.[pose] || sprites?.idle;
    if (id && id !== sprites.idle && !this.context.assets.has(id)) this.context.requestPoseAsset?.(id);
    const pushed = !actor.pushPose && !actor.intimacy && !this.isUserIntimacyActive(actor.original ?? actor) &&
      actor.pushExpression?.until > this.time && !actor.seat && actor.pushExpression.outcome === 'playful'
      ? this.context.assets.get(sprites?.happy) : null;
    const loaded = pushed || this.context.assets.get(id) || this.context.assets.get(sprites?.idle);
    if (loaded) return loaded;
    const url = companionPortrait(actor.resident, this.state?.portraits, this.state?.portraitCatalog);
    if (url && !this.portraits.has(url)) {
      const asset = { width: 90, height: 100, anchorX: .5, anchorY: 1, recommendedHeightPx: 100, standee: true };
      this.portraits.set(url, asset);
      this.loadRoomImage(url, image => {
        this.portraits.set(url, { ...asset, image });
        this.context.assetReady?.();
      });
    }
    return this.portraits.get(url) ||
      { width: 90, height: 100, anchorX: .5, anchorY: 1, recommendedHeightPx: 100, standee: true };
  }
  loadBondSprite(url, recommendedHeightPx) {
    if (!this.bondSprites.has(url) && typeof Image !== 'undefined') {
      this.bondSprites.set(url, null);
      this.loadRoomImage(url, image => {
        const width = image.naturalWidth, height = image.naturalHeight;
        if (!width || !height) return;
        const mask = sampleAlphaMask(image, width, height, 96);
        if (!mask.mask.some(alpha => alpha > 32)) return;
        this.bondSprites.set(url, { image, width, height, anchorX: .5, anchorY: 1, recommendedHeightPx, ...mask });
        this.invalidateVisuals();
        this.context.assetReady?.();
      });
    }
    return this.bondSprites.get(url);
  }
  invalidateVisuals() { this.renderedSprites = null; }
  expressionFor(actor, base = this.spriteFor(actor)) {
    const slot = (this.lightChatShow?.actor === actor && this.lightChatShow.expression) ||
      lightChatPose(this, actor)?.slot || actor.intimacy?.slot ||
      (actorHappyHold(actor, this.time) ? 'happy' : null) ||
      (actor.lightChatBubble?.until > this.time && actor.lightChatBubble.slot) ||
      (this.time - this.handTrain?.links.get(actor)?.since < .42 ? 'happy' : null) ||
      (actor.state === 'happy' && actor.userPatUntil > this.time ? 'happy' : null) || (!actor.pushPose && actor.pushExpression?.until > this.time &&
      !actor.intimacy && !this.isUserIntimacyActive(actor) ?
      (actor.pushExpression.outcome === 'playful' ? 'happy' : ['blocked', 'seated', 'workSeated'].includes(actor.pushExpression.outcome)
        ? 'pout' : 'surprise') : null);
    if (!slot) return null;
    const path = actor.resident?.bondPack?.expressions?.[slot];
    return (path && this.loadBondSprite(bondAssetUrl(path), base.recommendedHeightPx)) ||
      (slot === 'happy' && this.context.assets.get(actor.spriteSet?.happy)) || null;
  }
  assetFor(row) {
    if (!row.kind) return this.spriteFor(row);
    if (!isKeepsakeKind(row.kind)) {
      const asset = this.context.assets.get(row.assetId);
      if (asset || this.context.assets.has('living_room_floor_topdown')) return asset;
      return this.context.assetMetadata?.(row.assetId);
    }
    const url = furnitureDefinition(row.kind, this.state?.keepsakes).assetId;
    return this.loadBondSprite(url, 62) || this.loadBondSprite(KEEPSAKE_EMBLEM, 62) ||
      { width: 62, height: 62, anchorX: .5, anchorY: 1, recommendedHeightPx: 62 };
  }
  handlePointerMove(point) {
    this.pointerTarget = this.hit(this.context.camera.toWorld(point));
    this.context.canvas.style.cursor = this.state?.mode === 'build' ? (this.pointerTarget ? 'grab' : '') :
      interactive(this.pointerTarget) ? 'pointer' : '';
  }
  hit(point) {
    const building = this.state?.mode === 'build';
    const rows = this.renderedSprites ?? this.spriteRows(1).rows;
    const contains = ({ entity, asset, transform }) => entity.opacity !== 0 &&
      this.companions.includes(entity.original) && spriteContains(asset, transform, point);
    for (let i = rows.length - 1; i >= 0; i--) {
      const entry = rows[i];
      const { entity, asset, transform } = entry;
      const row = entity.original;
      if (entry.rearSeatItem || entity.opacity === 0 || row === this.player) continue;
      if (building ? !row.kind : row.kind === 'rug-rect') continue;
      if (!row.kind && !this.companions.includes(row)) continue;
      const onSprite = spriteContains(asset, transform, point);
      if (!building && entry.rearSeats) {
        if (onSprite && roundtableForegroundAt(entry, point)) return row;
        const seated = entry.rearSeats.findLast(contains);
        if (seated) return seated.entity.original;
      }
      if (onSprite) return row;
    }
    return undefined;
  }
  interactionId(target) {
    if (!this.targetValid(target)) return null;
    return target.resident ? 'c:' + target.id : 'f:' + target.id;
  }
  resolveInteractionTarget(id) {
    if (!id) return null;
    return [...this.companions, ...this.furniture].find(target => this.interactionId(target) === id) ?? null;
  }
  handlePointerDown(point, event, pressedId) {
    const at = this.context.camera.toWorld(point);
    const hit = this.hit(at);
    if (this.state?.mode === 'build') return hit;
    if (!event) pressedId = this.interactionId(hit);
    if (this.interactionId(hit) !== pressedId) return;
    if (event?.button === 2) {
      if (hit?.resident) this.activateInteraction('bond', hit);
    } else if (pressedId) this.activateInteraction(hit.resident ? 'interact' : 'furniture', hit, { approach: true });
    else this.walkTo(at, { ring: true });
  }
  furnitureApproachPoints(target) {
    const offsets = furnitureDefinition(target.kind).interaction;
    return offsets.length ? offsets.map(offset => localToRoom(target, offset)) : furnitureSlots(target).map(slot => slot.entry);
  }
  primaryReady(target, { hysteresis = false } = {}) {
    if (!this.targetValid(target)) return false;
    if (target.resident) return this.canUserPat(target, { hysteresis });
    if (this.player.seat?.item === target || this.player.pendingSeat?.item === target) return true;
    if (target.kind === 'host-pc') return this.isAtHostPc(target);
    const from = this.playerFloorPoint;
    if (target.kind === 'music-speaker') {
      const otherBoxes = this.boxes.filter(box => box.item !== target);
      return this.isNear(target, { hysteresis, padding: FURNITURE_REACH_PAD }) &&
        this.furnitureApproachPoints(target).some(spot => distance(from, spot) < 78 + FURNITURE_REACH_PAD &&
          isWalkable(spot, this.player.radius, FLOOR, this.boxes) &&
          clearSegment(from, spot, this.player.radius, FLOOR, otherBoxes));
    }
    return (target.kind === 'collab-roundtable' || this.isNear(target, { hysteresis, padding: FURNITURE_REACH_PAD })) &&
      this.furnitureApproachPoints(target).some(spot =>
      distance(from, spot) < 78 + FURNITURE_REACH_PAD && clearSegment(from, spot, this.player.radius, FLOOR, this.boxes));
  }
  cancelApproach() {
    if (!this.approach) return;
    this.approach = null;
    this.player.route = [];
    this.player.walkGoal = null;
  }
  routeObstacles(from) {
    return this.playerMovementActors().filter(actor => actor !== this.player).flatMap(actor =>
      groundPoints(actor).map(({ x, y }) => ({ left: x - actor.radius, right: x + actor.radius,
        top: y - actor.radius, bottom: y + actor.radius })))
      .filter(box => !circleHitsBox(from, this.player.radius, box));
  }
  planPlayerRoute(from, targets, { partial = false } = {}) {
    const radius = this.player.radius;
    const temporary = this.routeObstacles(from);
    const variants = temporary.length ? [[...this.boxes, ...temporary], this.boxes] : [this.boxes];
    for (const boxes of variants) {
      for (const target of targets) {
        if (boxes !== this.boxes && !isWalkable(target, radius, FLOOR, boxes)) continue;
        const route = findPath(from, target, radius, FLOOR, boxes, boxes === this.boxes ? 16 : 12);
        if ((partial && boxes === this.boxes) || distance(route.at(-1) || from, target) < 1e-6) return route;
      }
    }
    return null;
  }
  planApproach(target) {
    const p = this.player;
    const anchor = target.seat?.slot.exit || target;
    const points = target.resident ? Array.from({ length: 12 }, (_, i) => {
      const angle = i * Math.PI / 6;
      return { x: anchor.x + Math.cos(angle) * 72, y: anchor.y + Math.sin(angle) * 72 };
    }).filter(spot => distance(target, spot) < INTERACT_ENTER &&
      clearSegment(spot, anchor, 6, FLOOR, this.boxes) &&
      this.actors.every(actor => actor === p || groundPoints(actor).every(other =>
        distance(other, spot) >= actor.radius + p.radius + 3))) : this.furnitureApproachPoints(target);
    const from = this.playerFloorPoint;
    const choices = points.filter(spot => isWalkable(spot, p.radius, FLOOR, this.boxes))
      .sort((a, b) => distance(from, a) - distance(from, b));
    const route = this.planPlayerRoute(from, choices);
    if (!route?.length) return false;
    p.walkGoal = route.at(-1);
    p.routeProgress = null;
    if (!p.transition) p.route = route;
    this.approach.planned = { x: anchor.x, y: anchor.y };
    this.approach.retryAt = this.time + .36;
    return true;
  }
  stepApproach() {
    const pending = this.approach;
    if (!pending) return;
    const p = this.player;
    const target = this.resolveInteractionTarget(pending.id);
    if (!target || this.time >= pending.until || (target.resident && this.isIntimacyBlocked({ manual: true }))) {
      this.cancelApproach();
      return;
    }
    if (p.transition || p.dash) return;
    if (this.primaryReady(target)) {
      this.cancelApproach();
      this.activateInteraction(target.resident ? 'interact' : 'furniture', target);
      return;
    }
    const anchor = target.seat?.slot.exit || target;
    if (this.time >= pending.retryAt && (!p.route.length || distance(anchor, pending.planned) > 28) &&
        !this.planApproach(target)) this.cancelApproach();
  }
  seatedPartner() {
    const seat = this.player.seat;
    if (seat?.item.kind !== 'lounge-sofa') return null;
    return this.companions.find(actor => actor.seat?.item === seat.item && this.canUserPat(actor)) ?? null;
  }
  invitationFor(target) {
    return target?.intimacy?.name === 'invite_offer' && target.intimacy.until > this.time
      ? target.intimacy.invitation : null;
  }
  gestureRows() {
    if (this.renderedSprites) return this.renderedSprites;
    if (!this.context.assets.size && !this.portraits.size && !this.bondSprites.size) return [];
    return this.spriteRows(1, false).rows;
  }
  gesturePoint(actor, rows, settle = false) {
    const row = rows.find(row => row.entity.original === actor);
    if (!row || (!row.asset.image && !row.asset.mask && !row.transform.layers)) return actor;
    const bounds = row.bounds ??= transformedSpriteBounds(row.transform);
    // A combo keeps its reach through the cosmetic hop in boo/flinch.
    // Physical height and the seat recovery offset still come from the rendered row.
    const hop = settle ? row.entity.bonePose?.z || 0 : 0;
    return { x: row.transform.x, y: bounds.y + bounds.height + hop, height: bounds.height };
  }
  secondaryAction(target, rows) {
    if (!target?.resident || !this.targetValid(target) || this.handTrain.has(target) ||
        this.state.workbenchAttention || this.needsAttention(target) ||
        this.lightChatLocksPlayer() || this.lightChatShow?.retaliation) return null;
    const combo = this.teaseCombo?.target === target && this.teaseCombo.until > this.time ? this.teaseCombo : null;
    const leaving = target.transition && !target.transition.entering;
    const busyTransition = this.companionMood(target) === 'busy';
    rows ??= this.gestureRows();
    let range = distance(this.gesturePoint(this.player, rows), this.gesturePoint(target, rows));
    if (combo) {
      range = Math.min(range,
        distance(this.gesturePoint(this.player, rows, true), this.gesturePoint(target, rows, true)));
    }
    if ((target.transition && !(combo && leaving) && !busyTransition) ||
        (target.dash && !busyTransition) || isBeingPassed(target, this.actors) ||
        !this.canUserPat(target, { range, hysteresis: true, allowExit: !!(combo && leaving), previousItem: combo?.seatItem })) return null;
    if (this.canComfort(target, { range, hysteresis: true })) return null;
    return this.player.seat?.item.kind === 'lounge-sofa' && target.seat?.item === this.player.seat.item ? 'shoulder' : 'tease';
  }
  playGesture(name, target, stage, rows) {
    const p = this.player;
    const origin = rows ? this.gesturePoint(p, rows) : p;
    const endpoint = target && (rows ? this.gesturePoint(target, rows) : target);
    if (target) this.playGestureDirection(target, origin, endpoint);
    const direction = this.interactionHeading || { x: p.facing, y: 0 };
    const variant = name === 'reach' && !target ? 'wave' : name === 'reach' && target?.resident && this.companionMood(target) === 'busy' ? 'touch' : target?.resident ? 'pat' : null;
    p.gesture = { name, direction, stage, variant, target, since: this.time - (name === 'seat-pat' ? 0 : .045) };
    if (this.context.motion) {
      const effect = name === 'shoulder' ? 'shoulder' : variant === 'wave' || variant === 'touch' ? variant : name;
      const first = this.effects.effects.length;
      if (name !== 'seat-pat') this.effects.spawnGesture(p, direction, effect, variant === 'touch' ? endpoint : null, origin);
      if (this.handTrain.members.length && ['poke', 'boo', 'taunt'].includes(name)) {
        for (const particle of this.effects.effects.slice(first)) {
          Object.assign(particle, { interactionEffect: true, owner: this.handTrain });
        }
      }
    }
  }
  nearbyPlaymates(target, range, { throughFurniture = false, distanceToPlayer = actor => distance(actor, this.player) } = {}) {
    return this.companions.filter(actor => actor !== target && !this.handTrain.has(actor) && !companionBusy(this, actor) && !actor.transition &&
      !actor.dash && !actor.intimacy && !this.roomBond?.holdsListener(actor) && !lightChatLocks(this, actor) && !isBeingPassed(actor, this.actors) &&
      distanceToPlayer(actor) <= range &&
      (throughFurniture || clearSegment(this.playerFloorPoint, actor.seat?.slot.exit || actor, 6, FLOOR, this.boxes)));
  }
  beckon() {
    const sofa = this.player.seat?.item;
    if (this.playerBusy || (sofa && sofa.kind !== 'lounge-sofa')) return;
    const actors = this.nearbyPlaymates(null, sofa ? SEATED_BECKON_RANGE : BECKON_RANGE, { throughFurniture: true })
      .sort((a, b) => distance(a, this.player) - distance(b, this.player));
    for (const actor of actors) {
      if (this.companionMood(actor) !== 'idle') continue;
      if (sofa && (!this.availableSlots(actor, sofa).length || actor.seat?.item === sofa)) continue;
      if (actor.seat) this.stand(actor, { checked: true });
      if (startBeckon(this, actor, sofa)) break;
    }
  }
  rallyCandidates() {
    const train = this.handTrain;
    const rally = train.rally;
    if (!rally) return null;
    if (this.time < rally.until && this.state.mode === 'roam' && !this.state.workbenchAttention &&
        !this.lightChatShow && !train.members.length) {
      const available = rally.candidates.filter(actor => this.companions.includes(actor) &&
        this.companionMood(actor) === 'idle' && train.canJoin(actor));
      if (available.length) return available;
    }
    train.rally = null;
    return null;
  }
  rallyHandTrain(candidates) {
    this.handTrain.rally = null;
    for (const actor of candidates) this.handTrain.join(actor, HAND_TRAIN_JOIN[personalityOf(actor)][1]);
    if (!this.handTrain.members.length) return;
    this.handTrain.reform();
    this.player.gesture = { name: 'rally', since: this.time };
    this.context.effectSound?.('trainRally', { source: 'user', actor: this.player });
  }
  joinHandTrain(actor) {
    const personality = personalityOf(actor);
    const [lines, hop] = HAND_TRAIN_JOIN[personality];
    const joined = this.handTrain.join(actor, hop);
    if (!joined) this.startInteractionBeat(actor, 'tease_playful', .62, { gesture: 'flinch', slot: 'happy' });
    actor.reaction = this.showBubble(actor, 'train-join', {
      text: pickInteractionLine(actor, joined ? lines : HAND_TRAIN_SEATED), duration: 1.8, tone: 'soft',
    });
    this.context.effectSound?.(joined ? 'trainJoin' : 'pat', { source: 'user', actor });
    if (joined) this.context.voice?.(actor, 'trainJoin', 'interaction', undefined, undefined, { delay: .45 });
  }
  tease(target, action, { previewMood, previewRetaliation = false } = {}) {
    if (this.state.workbenchAttention || (target?.resident && this.needsAttention(target))) return;
    const partner = action === 'tease' || action === 'shoulder' ? target : null;
    this.roomBond?.exitPlayerListening();
    const previous = this.teaseCombo;
    const active = previous?.target === partner && previous.until > this.time;
    const stage = active ? previous.stage % (partner ? 3 : 2) + 1 : 1;
    if (partner || !(previous?.target && previous.until > this.time && !this.handTrain.has(previous.target))) {
      this.teaseCombo = { target: partner, stage, until: this.time + TEASE_WINDOW,
        seatItem: partner?.seat?.item ?? (active ? previous.seatItem : null) };
    }
    if (this.sofaWait?.actor === target) this.sofaWait = null;
    const rows = this.gestureRows();
    this.playGesture(action === 'shoulder' ? 'shoulder' : ['poke', 'boo', 'taunt'][stage - 1], partner, stage, rows);
    this.handTrain.mimic(this.player.gesture, partner);
    if (stage === 2 || !partner) {
      const origin = this.gesturePoint(this.player, rows);
      const distanceToPlayer = actor => distance(this.gesturePoint(actor, rows), origin);
      const nearby = this.nearbyPlaymates(partner, stage === 2 ? 151 : 164, { distanceToPlayer })
        .sort((a, b) => distanceToPlayer(a) - distanceToPlayer(b));
      for (const actor of nearby) {
        if (stage === 2) startTease(this, actor, { crowd: true });
        else if (!actor.seat) faceTarget(actor, this.player);
      }
      const nearest = nearby[0];
      if (!partner && nearest && !(nearest.reaction?.until > this.time)) {
        const text = pickInteractionLine(nearest, EMPTY_TEASE_LINES);
        nearest.reaction = this.showBubble(nearest, 'tease', {
          text, duration: 1.32, tone: 'soft',
        });
      }
    }
    if (partner) {
      const mood = previewMood ?? this.companionMood(partner);
      const wasListening = this.roomBond?.musicPhase(partner) != null;
      this.roomBond?.interrupt(partner);
      partner.musicInterruptedUntil = this.time + 2;
      const retaliation = startTease(this, partner, { stage, mood, wasListening, shoulder: action === 'shoulder',
        train: this.handTrain.members.length > 0, previewRetaliation });
      if (stage < 3) {
        partner.teaseHoldUntil = this.time + TEASE_WINDOW;
        partner.vx = partner.vy = 0;
      }
      if (retaliation === 'hand_train') this.joinHandTrain(partner);
      else if (retaliation) startLightChatShow(this, partner, retaliation, { retaliation: true, playful: mood === 'idle' && !companionBusy(this, partner) });
      if (!previewMood) this.noteBondInteraction(partner, mood === 'pensive');
    }
  }
  activateInteraction(kind, target, { approach = false, keyEvent } = {}) {
    this.cancelApproach();
    if (kind !== 'bond') this.roomBond?.exitPlayerListening();
    if (kind === 'secondary' || kind === 'furniture' || approach) this.interruptEmbrace();
    if (kind === 'bond') {
      this.context.interact(target?.resident && this.targetValid(target) ? target : null, { action: 'bond' });
      return;
    }
    if (this.playShow) return;
    const pending = kind === 'interact' && target?.resident && this.needsAttention(target);
    if ((this.lightChatLocksPlayer() && !pending) || (this.isIntimacyBlocked({ manual: true }) && !pending)) return;
    if (kind === 'secondary') {
      if (!this.handTrain.rally && !this.handTrain.members.length && (!target || this.player.z > 8) && rangedPlay(this)) return;
      const rally = this.rallyCandidates();
      if (rally) return this.rallyHandTrain(rally);
      if (this.state.workbenchAttention || (target?.resident && this.needsAttention(target))) return;
      if (this.lightChatShow?.retaliation) return;
      if (!target && !keyEvent) return;
      this.tease(target, this.secondaryAction(target));
      return;
    }
    target = this.targetValid(target) ? target : null;
    if (kind === 'furniture' && (!target || target.resident)) return;
    if (kind === 'interact' && target && !target.resident) return;
    if (target && !this.primaryReady(target, { hysteresis: this.interaction.slots.includes(target) })) {
      if (approach) {
        this.stand();
        this.approach = { id: this.interactionId(target), until: this.time + 12 };
        if (!this.planApproach(target)) this.cancelApproach();
      }
      return;
    }
    this.teaseCombo = null;
    if (kind === 'interact' && target?.resident && !pending && !this.invitationFor(target)) {
      const id = chooseGentle(this,target);
      if (id && startPlay(this,id,target)) return;
    }
    const soloSofa = kind === 'interact' && !target && this.player.seat?.item.kind === 'lounge-sofa';
    const emptySeat = soloSofa && furnitureSlots(this.player.seat.item).find(slot => slot.slotIndex !== this.player.seat.slot.slotIndex);
    this.playGesture(soloSofa ? 'seat-pat' : 'reach', emptySeat?.seat || target);
    if (!target || soloSofa) {
      this.context.effectSound?.(soloSofa ? 'sofaPat' : 'beckon', {source:'user',actor:this.player});
      this.beckon();
    }
    else {
      const invitation = kind === 'interact' && !pending && this.invitationFor(target);
      if (invitation === 'tietie') {
        intimacyPat(this, target, true);
        return;
      }
      if (invitation) cancelIntimacy(target);
      this.context.interact(target, { action: invitation || kind, keyEvent });
      if (target.resident && !pending && !companionBusy(this, target)) {
        for (const actor of this.nearbyPlaymates(target, 93)) this.bondHearts(actor, false);
      }
    }
  }
  walkTo(target, { ring = false, dragging = false } = {}) {
    if (this.lightChatLocksPlayer()) return;
    this.cancelApproach();
    this.interaction.selected = null;
    if (target.y < FLOOR.top && !dragging) return;
    this.roomBond?.exitPlayerListening();
    interruptEmbrace(this, { settlingOnly: true });
    const actor = this.player;
    actor.nudgeYield = null;
    this.pointerTarget = null;
    actor.dragWalking = dragging;
    this.stand(actor);
    actor.walkGoal = target;
    actor.routeProgress = null;
    this.interactionHeading = unit(target.x - actor.x, target.y - actor.y) || this.interactionHeading;
    if (actor.transition) return;
    const destination = clampToFloor(target, actor.radius, FLOOR);
    actor.route = dragging ? findPath(actor, destination, actor.radius, FLOOR, this.boxes)
      : this.planPlayerRoute(actor, [destination], { partial: true }) ?? [];
    if (ring && this.context.motion && actor.route.length) {
      const end = actor.route.at(-1);
      this.effects.spawnRing(end.x, end.y);
    }
  }
  endDragWalk() {
    this.player.pushIntent = null;
    this.seatPush = null;
    if (!this.player.dragWalking) return;
    this.player.dragWalking = false;
    this.player.route = [];
    this.player.walkGoal = null;
  }
  shareRiceBall() { return shareRiceBall(this, this.getBondTarget()); }
  handleKeyDown(event) {
    const keys = this.state?.keybinds;
    if (!keys || this.state.mode === 'build') return false;
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
    const action = actionForCode(keys, event.code);
    const pcEscape = action === 'dash' && this.lightChatShow?.name === 'drag_to_pc' && this.lightChatShow.phase === 'travel';
    if (!pcEscape && this.lightChatLocksPlayer() && ['secondary', 'useItem', 'pocket', 'jump', 'dash', 'forward', 'back', 'left', 'right'].includes(action)) {
      event.preventDefault?.();
      return false;
    }
    if (action === 'useItem' || action === 'pocket') {
      if (!event.repeat) this.context.itemAction?.(action);
      return true;
    }
    if (action === 'cycleTarget') {
      if (!event.repeat && !this.lightChatLocksPlayer()) this.cycleInteractionTarget(event.shiftKey ? -1 : 1);
      return true;
    }
    if (['interact', 'secondary', 'furniture', 'bond'].includes(action)) {
      if (!event.repeat) {
        const target = action === 'bond' ? this.getBondTarget() : this.getActionTarget(action);
        const rallying=!!this.handTrain.rally;
        this.activateInteraction(action, target, { keyEvent: event });
        if (!rallying && action === 'secondary' && !this.player.z && this.handTrain.members.length >= 3) {
          this.playHold = { code: event.code, since: this.time };
        }
        if (action === 'interact' && target?.userPatUntil > this.time && !target.intimacy &&
            interactionLevel(this, target) >= 4 && !target.seat) {
          this.tietieHold = { actor: target, code: event.code, since: this.time };
        }
      }
      return true;
    }
    if (action === 'jump') {
      if (!event.repeat) this.player.jumpRequested = true;
      return true;
    }
    if (action === 'dash') {
      if (!event.repeat) {
        stopPlay(this);
        this.handTrain.rally = null;
        this.player.dashRequested = true;
      }
      return true;
    }
    return ['forward', 'back', 'left', 'right'].includes(action);
  }
  handleKeyUp(event) {
    if(this.playHold?.code===event.code)this.playHold=null;
    if (this.tietieHold?.code === event.code) this.tietieHold = null;
  }
  targetValid(target) {
    if (!interactive(target)) return false;
    return target.resident ? this.companions.includes(target) : this.furniture.includes(target);
  }
  forwardAlignment(target) {
    const p = this.player;
    const direction = unit(target.x - p.x, target.y - p.y);
    return direction ? aligned(direction, this.interactionHeading || { x: p.facing, y: 0 }) : 1;
  }
  targetScore(target) {
    return distance(this.player, target) + (1 - this.forwardAlignment(target)) * 46;
  }
  needsAttention(actor) {
    return waitForUser(actor.status?.status) || waitForUser(actor.activity?.type) ||
      Boolean(this.context.residentAttention?.(actor.resident));
  }
  lockBondTarget(actor) {
    this.interaction.bondLock = {
      target: actor,
      until: this.time + BOND_LOCK_SECONDS,
      playerPos: { x: this.player.x, y: this.player.y },
    };
  }
  refreshInteractionTargets() {
    const state = this.interaction;
    const last = new Set(state.slots);
    state.slots = this.companions.filter(actor => this.canUserPat(actor, { hysteresis: last.has(actor) }));
    const candidates = state.slots.filter(actor => this.forwardAlignment(actor) >= (actor === state.focused ? -.04 : .16))
      .sort((a, b) => this.targetScore(a) - this.targetScore(b) || compareCompanions(a, b));
    if (state.selected && (state.selected.resident ? !state.slots.includes(state.selected)
        : !this.primaryReady(state.selected))) state.selected = null;
    this.updateInteractionFocus(state, this.seatedPartner() || candidates[0] || null, candidates, actor => this.targetScore(actor));
    if (state.bondLock && (state.bondLock.until <= this.time || !state.slots.includes(state.bondLock.target) ||
        distance(this.player, state.bondLock.playerPos) > BOND_LOCK_DRIFT)) state.bondLock = null;
    return state;
  }
  updateInteractionFocus(state, best, candidates, score) {
    const current = state.focused;
    if (current === best || (!this.player.seat && candidates.includes(current) &&
        score(current) <= score(best) + FOCUS_MARGIN)) {
      state.challenger = null;
    } else if (!candidates.includes(current) || this.player.seat ||
        (state.challenger === best && this.time - state.challengerAt >= FOCUS_MIN_HOLD)) {
      state.focused = best;
      state.challenger = null;
    } else if (state.challenger !== best) {
      state.challenger = best;
      state.challengerAt = this.time;
    }
  }
  readyFixtures() {
    return this.furniture.filter(item => this.primaryReady(item))
      .sort((a, b) => this.targetScore(a) - this.targetScore(b));
  }
  cycleInteractionTarget(direction) {
    const { slots, selected, focused } = this.refreshInteractionTargets();
    const targets = [...slots, ...this.readyFixtures()]
      .sort((a, b) => distance(this.player, a) - distance(this.player, b) || a.id.localeCompare(b.id));
    if (!targets.length) return;
    const index = targets.indexOf(selected ?? focused ?? this.getActionTarget('furniture'));
    const next = index < 0 ? (direction > 0 ? 0 : targets.length - 1)
      : (index + direction + targets.length) % targets.length;
    const target = targets[next];
    this.interaction.selected = target;
    if (target !== this.teaseCombo?.target) this.teaseCombo = null;
    this.playGestureDirection(target);
  }
  playGestureDirection(target, origin = this.player, endpoint = target) {
    const p = this.player;
    if (!p.seat) faceTarget(p, target);
    this.interactionHeading = unit(endpoint.x - origin.x, endpoint.y - origin.y) || this.interactionHeading;
  }
  getBondTarget({ excludeAttention = false } = {}) {
    const { focused, selected } = this.refreshInteractionTargets();
    if (selected?.resident && (!excludeAttention || !this.needsAttention(selected))) return selected;
    return excludeAttention && focused && this.needsAttention(focused) ? null : focused;
  }
  secondaryAlignment(from, to) {
    const direction = unit(to.x - from.x, to.y - from.y);
    if (!direction) return 1;
    const facing = direction.x * this.player.facing;
    // Vertical movement can aim up/down without erasing the visible left/right facing.
    return facing < -.6 ? facing : Math.max(facing, this.interactionHeading ? aligned(direction, this.interactionHeading) : 0);
  }
  getSecondaryTarget(rows = this.gestureRows()) {
    const { selected, secondaryFocus: focus } = this.interaction;
    if (selected) return this.secondaryAction(selected, rows) ? selected : null;
    const origin = this.gesturePoint(this.player, rows);
    const combo = this.teaseCombo?.until > this.time && this.teaseCombo.target;
    if (combo && this.secondaryAction(combo, rows) &&
        (this.secondaryAlignment(origin, this.gesturePoint(combo, rows)) > -.6 ||
          this.secondaryAlignment(this.gesturePoint(this.player, rows, true), this.gesturePoint(combo, rows, true)) > -.6)) return combo;
    const scores = new Map();
    let shoulder = null;
    for (const actor of this.companions) {
      const point = this.gesturePoint(actor, rows);
      const reach = distance(origin, point);
      if (reach >= (actor === focus.focused ? INTERACT_EXIT : INTERACT_ENTER)) continue;
      const action = this.secondaryAction(actor, rows);
      if (action === 'shoulder') shoulder ??= actor;
      if (!action) continue;
      const alignment = this.secondaryAlignment(origin, point);
      if (alignment < (actor === focus.focused ? -.04 : .16)) continue;
      scores.set(actor, reach + (1 - alignment) * 46);
    }
    const score = actor => scores.get(actor);
    const candidates = [...scores.keys()].sort((a, b) => score(a) - score(b) || compareCompanions(a, b));
    this.updateInteractionFocus(focus, shoulder || candidates[0] || null, candidates, score);
    return focus.focused;
  }
  getActionTarget(action) {
    const { slots, selected } = this.refreshInteractionTargets();
    if (action === 'secondary') return this.getSecondaryTarget();
    const actors = [...slots].sort((a, b) => this.targetScore(a) - this.targetScore(b) || compareCompanions(a, b));
    const front = actors.filter(actor => this.forwardAlignment(actor) >= .12);
    const partner = this.seatedPartner();
    if (action === 'furniture') {
      const computer = this.state.immersive && this.furniture.find(item => this.isAtHostPc(item));
      const fixtures = this.readyFixtures();
      const faced = fixtures.find(item => this.forwardAlignment(item) > -.18 || distance(this.player, item) < 48);
      const speaker = fixtures.find(item => item.kind === 'music-speaker');
      return (selected?.kind && this.primaryReady(selected) ? selected : null) ||
        this.player.seat?.item || computer ||
        (speaker && (!faced || distance(this.player, speaker) < distance(this.player, faced)) ? speaker : faced) || null;
    }
    const approval = actors.find(actor => this.needsAttention(actor));
    const reply = this.roomBond?.reply;
    const replyPartner = reply?.until > this.time && slots.includes(reply.actor) &&
      this.companionMood(reply.actor) === 'idle' ? reply.actor : null;
    const comfort = [partner, ...front].find(actor => actor && this.canComfort(actor, { hysteresis: true }));
    return approval || (selected?.resident ? selected : null) || actors.find(actor => this.invitationFor(actor)) ||
      replyPartner || comfort || partner || front[0] || null;
  }
  isAtHostPc(target) {
    if (target?.kind !== 'host-pc' || !this.furniture.includes(target) || !this.isNear(target, { padding: FURNITURE_REACH_PAD })) return false;
    return this.furnitureApproachPoints(target).some(spot => {
      return distance(this.player, spot) < 47 + FURNITURE_REACH_PAD && clearSegment(this.player, spot, PLAYER_RADIUS, FLOOR, this.boxes);
    });
  }
  isNear(target, { hysteresis = false, padding = 0 } = {}) {
    const limit = (hysteresis ? INTERACT_EXIT : INTERACT_ENTER) + padding;
    return distance(this.player, target) < limit;
  }

  releaseSeat(actor, { landing } = {}) {
    const reservation = actor.seat || actor.transition?.reservation;
    if (reservation && (actor.seat || !actor.transition.entering)) {
      this.finishSeatExit(actor, reservation);
    }
    landing ??= reservation && isWalkable(reservation.slot.exit, actor.radius, FLOOR, this.boxes)
      ? reservation.slot.exit : actor;
    const safe = this.safeLanding(landing, actor.radius);
    const visualOffset = { x: landing.x - safe.x, y: landing.y - safe.y };
    const displacement = Math.hypot(visualOffset.x, visualOffset.y);
    resetMovement(actor, safe, { resetCooldown: false });
    if (this.context.motion && this.state?.mode !== 'build' && displacement > 0 && displacement <= 96) {
      actor.recoveryOffset = visualOffset;
    }
    actor.pendingSeat = actor.seat = actor.transition = actor.walkGoal = null;
    actor.route = [];
    actor.waitPoint = null;
    actor.musicListening = false;
    setEntityState(actor, 'idle');
  }
  seatClear(actor, item, slot, otherBoxes = this.furniture.filter(row => row !== item).map(furnitureBox).filter(Boolean)) {
    return isWalkable(slot.entry, actor.radius, FLOOR, this.boxes) &&
      isWalkable(slot.exit, actor.radius, FLOOR, this.boxes) && clearSeatHop(slot, actor.radius, otherBoxes);
  }
  usableSlots(actor, item) {
    const slots = furnitureSlots(item);
    if (slots.length !== 2 || slots.some(slot => slot.pose === 'sit')) return slots;
    // Older rooms can have a wall against one end of a standing fixture.
    // Keep the viable wide slot and move the obstructed slot inward if it fits.
    return slots.map(slot => {
      if (this.seatClear(actor, item, slot)) return slot;
      const neighbor = slots.find(other => other !== slot);
      for (const offset of [10, 20, 30]) {
        const x = slot.seat.x + Math.sign(neighbor.seat.x - slot.seat.x) * offset;
        if (Math.abs(x - neighbor.seat.x) < actor.radius * 2) break;
        const point = { x, y: slot.seat.y };
        const adjusted = { ...slot, entry: point, exit: point, seat: point };
        if (this.seatClear(actor, item, adjusted)) return adjusted;
      }
      return slot;
    });
  }
  availableSlots(actor, item, { ignoreCooldown = false } = {}) {
    const leisure = !ignoreCooldown && !working(actor.activity?.type);
    if (leisure && this.time < (actor.fixtureRestUntil?.get(item.id) ?? 0)) return [];
    const sitCoolingDown = leisure && this.time < (actor.sitCooldownUntil ?? 0);
    const occupied = this.actors.filter(row => row !== actor)
      .map(reservationOf).filter(row => row?.item === item);
    const otherBoxes = this.boxes.filter(box => box.item !== item);
    return this.usableSlots(actor, item).filter(slot => !(sitCoolingDown && slot.pose === 'sit') &&
      occupied.every(row => row.slot.slotIndex !== slot.slotIndex) && this.seatClear(actor, item, slot, otherBoxes));
  }
  routeToSlot(actor, slot, boxes = this.boxes) {
    const route = findPath(actor, slot.entry, actor.radius, FLOOR, boxes);
    return route.length && distance(route.at(-1), slot.entry) <= 1e-6 ? route : null;
  }
  reserveSlot(actor, item, slot, route) {
    actor.route = route;
    actor.walkGoal = null;
    actor.pendingSeat = { item, slot };
    actor.waitPoint = null;
    return true;
  }
  requestSeat(actor, item, { randomSlot = false, preferredSlot } = {}) {
    if (actor.transition || actor.seat) return false;
    const slots = this.availableSlots(actor, item);
    if (randomSlot) shuffle(slots);
    else slots.sort((a, b) => distance(actor, a.entry) - distance(actor, b.entry));
    if (preferredSlot !== undefined) slots.sort((a, b) => Number(b.slotIndex === preferredSlot) - Number(a.slotIndex === preferredSlot));
    for (const slot of slots) {
      const route = this.routeToSlot(actor, slot);
      if (route) return this.reserveSlot(actor, item, slot, route);
    }
    return false;
  }
  requestLeisureSeat(actor, kinds) {
    const clearance = this.socialClearance(actor);
    const boxes = this.speakerRouteBoxes(actor);
    const options = [...new Set(kinds)].flatMap(kind => shuffle(this.furniture.filter(item => item.kind === kind))
      .flatMap(item => shuffle(this.availableSlots(actor, item)).map(slot => ({
        item, slot, gap: Math.min(clearance(slot.seat), clearance(slot.entry)),
      }))));
    // Rank only clear slots, preserving music and shuffled fixture preferences.
    for (const { item, slot } of options.filter(row => row.gap >= 75).slice(0, 8)) {
      const route = this.routeToSlot(actor, slot, boxes);
      if (!route) continue;
      const approach = route.at(-2) ?? actor;
      const d = distance(approach, slot.entry);
      const entryPath = [16, 32].map(step => {
        const fraction = d ? Math.min(1, step / d) : 0;
        return { x: slot.entry.x + (approach.x - slot.entry.x) * fraction,
          y: slot.entry.y + (approach.y - slot.entry.y) * fraction };
      });
      // A neighbour can cross an aisle while the companion walks. Avoid entering
      // an already occupied aisle where the reservation would stop side by side.
      if (entryPath.every(point => clearance(point) >= 44)) {
        return this.reserveSlot(actor, item, slot, route);
      }
    }
    return false;
  }
  moveAwayFromCrowd(actor, { seatExit = false } = {}) {
    if (distance(actor, this.player) < actor.radius + this.player.radius - 1e-8) return [];
    const clearance = this.socialClearance(actor);
    if (clearance(actor) >= 88) return [];
    const others = this.actors.filter(other => other !== actor);
    const touching = others.filter(other => distance(actor, other) < actor.radius + other.radius + 6);
    if (touching.length > 1 && !seatExit) return [];
    const initialGap = Math.min(...others.map(other => distance(actor, other)));
    const requiredGap = seatExit ? Math.min(75, initialGap + 5) : 75;
    const speakerSpots = seatExit ? this.reservedSpeakerSpots(actor) : [];
    const nearbySpeaker = !this.speakerStandingClear(actor, actor, speakerSpots);
    const detours = [];
    let shortExit;
    for (const range of seatExit ? [96, 128, 64, 48, 32, 20, 12] : [96, 128, 64, 48]) {
      const options = [];
      for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8;
        const direction = { x: Math.cos(angle), y: Math.sin(angle) };
        const point = { x: actor.x + direction.x * range, y: actor.y + direction.y * range };
        const actualGap = Math.min(...others.map(other => distance(point, other)));
        if (actualGap >= requiredGap) {
          const backtrack = actor.vacatedExit && distance(point, actor.vacatedExit) < LEISURE_WALK_DISTANCE;
          const option = { point, gap: Math.min(105, clearance(point)) - (backtrack ? 30 : 0) };
          if (nearbySpeaker && actualGap >= 75 && this.speakerStandingClear(actor, point, speakerSpots) &&
              isWalkable(point, actor.radius, FLOOR, this.boxes)) detours.push(option);
          if (!touching.some(other => (actor.x - other.x) * direction.x + (actor.y - other.y) * direction.y < 0)) options.push(option);
        }
      }
      options.sort((a, b) => b.gap - a.gap);
      const escape = options.find(({ point }) => seatExit
        ? pushSegmentClear(actor, actor, point, FLOOR, this.boxes, this.actors)
        : clearSegment(actor, point, actor.radius, FLOOR, this.boxes) && groundMotionClear(actor, point, others));
      if (escape) {
        if (!nearbySpeaker || this.speakerStandingClear(actor, escape.point, speakerSpots)) return [escape.point];
        shortExit ??= escape.point;
      }
    }
    // An occupied speaker and the wall can leave only a bent escape path.
    // Check each segment against current actors, their dash lanes, and reservations.
    if (!detours.length) return shortExit ? [shortExit] : [];
    detours.sort((a, b) => b.gap - a.gap || distance(actor, a.point) - distance(actor, b.point));
    const boxes = this.speakerRouteBoxes(actor, speakerSpots);
    for (const { point } of detours.slice(0, 8)) {
      const route = findPath(actor, point, actor.radius, FLOOR, boxes);
      if (!route.length || distance(point, route.at(-1)) > 1e-6) continue;
      let length = 0;
      const clear = route.every((to, i) => {
        const from = route[i - 1] ?? actor;
        length += distance(from, to);
        return length <= 190 && pushSegmentClear(actor, from, to, FLOOR, this.boxes, this.actors);
      });
      if (clear) return route;
    }
    return shortExit ? [shortExit] : [];
  }
  clearLeisureCrowding(actor, retries = 2) {
    if (this.roomBond?.holdsListener(actor)) return false;
    actor.crowdRetry = null;
    if (this.socialClearance(actor)(actor) >= 88) return false;
    const route = this.moveAwayFromCrowd(actor);
    if (!route.length) {
      if (retries > 0) actor.crowdRetry = { at: this.time + .95, remaining: retries };
      return false;
    }
    actor.route = route;
    actor.leisureWalking = true;
    return true;
  }
  abandonLeisureSeat(actor) {
    actor.pendingSeat = null;
    actor.walkGoal = null;
    actor.musicListening = false;
    actor.routeProgress = null;
    actor.vx = actor.vy = 0;
    actor.route = [];
    actor.leisureWalking = false;
    this.clearLeisureCrowding(actor);
  }
  beginSeatTransition(actor, reservation, entering, pushExit, exitDuration = .17) {
    const { slot } = reservation;
    const to = pushExit || (entering ? slot.seat : slot.exit);
    if (!pushExit && !this.seatTransitionPathClear(actor, reservation, to, entering)) {
      if (entering) actor.pendingSeat = null;
      return;
    }
    if (entering && actor === this.player) this.handTrain.clear();
    const reversing = !entering && actor.transition?.entering;
    const fromZ = reversing ? actor.z : 0;
    actor.vx = actor.vy = actor.vz = 0;
    actor.z = fromZ;
    actor.moveBlend = actor.lean = actor.plantedGait = 0;
    actor.transition = { reservation, entering, from: { x: actor.x, y: actor.y },
      to, pushExit: !!pushExit, elapsed: 0,
      duration: pushExit ? exitDuration : workKinds.includes(reservation.item.kind) ? .3 : .22,
      fromZ, arcHeight: pushExit ? 13 : reversing ? 0 : workKinds.includes(reservation.item.kind) ? 17 : 12 };
    actor.pendingSeat = null;
    if (entering) {
      actor.facing = slot.facing;
      actor.vacatedExit = null;
    }
    if (distance(actor, actor.transition.to) < .01) {
      if (!entering && actor.seat) this.finishSeatExit(actor, reservation);
      actor.seat = entering ? reservation : null;
      if (actor.seat?.slot.pose === 'sit') this.context.effectSound?.('sit', {
        source: actor === this.player ? 'user' : 'autonomous', actor,
      });
      actor.transition = null;
      setEntityState(actor, actor.seat?.slot.pose || 'idle');
      return;
    }
    setEntityState(actor, 'idle');
  }
  stepSeat(actor, dt) {
    const transition = actor.transition;
    if (!transition) return false;
    const actors = this.actors;
    if (transition.pushExit) {
      if (!this.clearSeatExit(actor, transition, actors) ||
          !this.seatExitClear(actor, transition.reservation, transition.to, actors)) return true;
    } else {
      if (!this.seatTransitionPathClear(actor, transition.reservation, transition.to, transition.entering)) {
        this.cancelSeatTransition(actor);
        return true;
      }
      if (!this.clearSeatExit(actor, transition, actors)) return this.waitForSeatPath(actor, transition, dt);
    }
    const elapsed = transition.elapsed + dt;
    const t = Math.min(1, elapsed / transition.duration);
    const ease = t * t * (3 - 2 * t);
    const next = {
      x: transition.from.x + (transition.to.x - transition.from.x) * ease,
      y: transition.from.y + (transition.to.y - transition.from.y) * ease,
    };
    if (!groundMotionClear(actor, next, actors, { includeReservedExit: false, from: actor.previous })) {
      return transition.pushExit || this.waitForSeatPath(actor, transition, dt);
    }
    transition.blockedFor = 0;
    transition.elapsed = elapsed;
    Object.assign(actor, next);
    actor.z = this.context.motion ? transition.fromZ * (1 - ease) + 4 * transition.arcHeight * t * (1 - t) : 0;
    if (t === 1) {
      if (!transition.entering && actor.seat) this.finishSeatExit(actor, transition.reservation);
      actor.transition = null;
      actor.seat = transition.entering ? transition.reservation : null;
      if (actor.seat?.slot.pose === 'sit') this.context.effectSound?.('sit', {
        source: actor === this.player ? 'user' : 'autonomous', actor,
      });
      actor.landSquash = .09;
      this.dust(actor, true);
      setEntityState(actor, actor.seat?.slot.pose || 'idle');
      if (!actor.seat && actor.walkGoal) {
        actor.route = actor === this.player && !actor.dragWalking
          ? this.planPlayerRoute(actor, [clampToFloor(actor.walkGoal, actor.radius, FLOOR)], { partial: true }) ?? []
          : findPath(actor, actor.walkGoal, actor.radius, FLOOR, this.boxes);
      }
    }
    return true;
  }
  seatTransitionPathClear(actor, reservation, to, entering) {
    return (entering || isWalkable(to, actor.radius, FLOOR, this.boxes)) &&
      clearSeatHop({ entry: actor, seat: actor, exit: to }, actor.radius,
        this.boxes.filter(box => box.item !== reservation.item));
  }
  waitForSeatPath(actor, transition, dt) {
    this.waitingSeatExits.add(actor);
    transition.blockedFor = (transition.blockedFor || 0) + dt;
    // An actor still on their seat can safely wait until the aisle opens.
    if (transition.blockedFor >= .65 && (transition.entering || transition.elapsed || !actor.seat)) {
      this.cancelSeatTransition(actor);
    }
    return true;
  }
  cancelSeatTransition(actor) {
    const transition = actor.transition;
    if (!transition) return;
    if (actor.seat && !transition.elapsed) {
      actor.transition = null;
      actor.z = 0;
      setEntityState(actor, actor.seat.slot.pose);
      return;
    }
    this.releaseSeat(actor, { landing: actor });
  }
  finishSeatExit(actor, reservation) {
    if (actor === this.player) return;
    const deadlines = actor.fixtureRestUntil ??= new Map();
    for (const [id, until] of deadlines) if (until <= this.time) deadlines.delete(id);
    const until = this.time + FIXTURE_REUSE_DELAY;
    deadlines.set(reservation.item.id, until);
    if (reservation.slot.pose === 'sit') actor.sitCooldownUntil = until;
    actor.vacatedExit = reservation.slot.exit;
    actor.nextAction = Math.max(actor.nextAction, this.time + LEISURE_BREAK);
    actor.musicListening = false;
  }
  clearSeatExit(actor, transition, actors) {
    const { to, pushExit, entering } = transition;
    return actors.every(other => {
      if (other === actor) return true;
      if (!entering && dashApproaches(other, to, actor.radius)) return false;
      if (entering && other.dash?.breakThrough) return true;
      if (!groundPoints(other).includes(other)) return true;
      const radius = actor.radius + other.radius - 1e-8;
      if (distance(other, to) < radius || distance(other.previous ?? other, to) < radius) return false;
      return pushExit || pathDistance(actor, to, other) >= Math.min(radius, distance(actor, other) - 1e-8);
    }) && (pushExit || groundMotionClear(actor, to, actors, { includeReservedExit: false }));
  }
  yieldSeatExit(actor, dt, actors, dashers) {
    const { transition } = actor;
    const { to, reservation: { slot } } = transition;
    if (this.pushProtected?.has(actor) && !lightChatLocks(this, actor)) return;
    if (actors.some(other => other !== actor && dashApproaches(other, to, actor.radius))) return;
    const outward = (slot.seat && unit(slot.exit.x - slot.seat.x, slot.exit.y - slot.seat.y)) ||
      unit(to.x - actor.x, to.y - actor.y) || { x: 0, y: 1 };
    for (const other of actors) {
      if (other === actor || this.pushProtected?.has(other) || other.z || other.vz) continue;
      const gap = pathDistance(actor, to, other);
      // Walking and dashing have already spent their movement for this tick.
      if (gap >= actor.radius + other.radius - 1e-8 || other.seat || other.transition || other.dash || dashers.has(other) ||
          distance(other, other.previous ?? other) > 1e-8) continue;
      const offset = (other.x - to.x) * -outward.y + (other.y - to.y) * outward.x;
      const side = offset < 0 ? -1 : 1;
      const tangent = { x: -outward.y * side, y: outward.x * side };
      const opposite = { x: -tangent.x, y: -tangent.y };
      const directions = distance(other, to) <= gap + 1e-8 && Math.abs(offset) <= 1e-8
        ? [outward, tangent, opposite] : [tangent, opposite, outward];
      const allow = point => {
        const advance = (point.x - other.x) * outward.x + (point.y - other.y) * outward.y;
        const clearance = pathDistance(actor, to, point);
        return advance >= -1e-8 && (clearance > gap + 1e-8 ||
          (advance > 1e-8 && clearance >= gap - 1e-8));
      };
      for (const direction of directions) {
        if (nudgeActor(other, direction, 105, dt, FLOOR, this.boxes, actors, allow)) break;
      }
    }
  }
  stand(actor = this.player, { checked = false, stayInPlace = false } = {}) {
    if (actor.pendingSeat) {
      actor.pendingSeat = null;
      actor.route = [];
    }
    if (actor.transition?.entering) {
      const { reservation } = actor.transition;
      if (actor === this.player || checked) {
        this.beginSeatTransition(actor, reservation, false);
      } else this.releaseSeat(actor);
      return;
    }
    if (actor.transition || !actor.seat) return;
    if (stayInPlace && actor.seat.slot.pose === 'idle') {
      this.finishSeatExit(actor, actor.seat);
      actor.seat = null;
      return;
    }
    this.beginSeatTransition(actor, actor.seat, false);
  }
  sit(item = this.furniture.find(row => row.kind === 'lounge-sofa')) {
    if (!item) return false;
    const actor = this.player;
    actor.nudgeYield = null;
    if (actor.seat || actor.pendingSeat || actor.transition) {
      this.stand(actor);
      return true;
    }
    return this.requestSeat(actor, item);
  }
  canPet(actor) {
    return this.canUserPat(actor, { hysteresis: true });
  }
  pat(actor) {
    const inSlot = this.interaction.slots.includes(actor);
    this.teaseCombo = null;
    if (!actor?.resident || this.needsAttention(actor) || (this.state.bonds && !this.canUserPat(actor, { hysteresis: inSlot }))) return;
    if (this.sofaWait?.actor === actor) this.sofaWait = null;
    const mood = this.companionMood(actor);
    const reply = this.roomBond?.reply;
    const forced = mood === 'idle' && reply?.actor === actor && reply.until > this.time;
    this.roomBond?.exitPlayerListening();
    this.roomBond?.interrupt(actor);
    actor.musicInterruptedUntil = this.time + 2;
    if (canComfort(actor) && mood !== 'busy') {
      cancelIntimacy(actor);
      this.finishPat(actor, undefined, { allowTietie: false });
      return;
    }
    if (mood !== 'idle') {
      this.lockBondTarget(actor);
      if (mood === 'busy') this.startInteractionBeat(actor, 'busyPet', .42);
      else this.bondRecoil(actor, 0);
      this.bondBubble(actor, mood === 'busy' ? 'busyPet' : 'pensivePet');
      this.context.effectSound?.('pat', { source: 'user', actor });
      if (mood === 'pensive') {
        this.discoverBond(actor, 'pat');
        this.emitCompanion('pat', actor);
      }
      this.noteBondInteraction(actor, mood === 'pensive');
      return;
    }
    this.noteBondInteraction(actor);
    if (forced && intimacyPat(this, actor, true, { forced: true }) === 'tietie') return;
    if (this.lightChatShow?.actor === actor && this.lightChatShow.name === 'sulking_turn') {
      finishLightChatShow(this, true);
    }
    this.lockBondTarget(actor);
    if (actor.dash && !localPatBusy(actor)) {
      cancelDash(actor, { finishPassage: true });
      this.effects.clearDash(actor);
      if (actor.dash) {
        actor.dash.patOnExit = true;
        return;
      }
    }
    this.finishPat(actor);
  }
  isUserIntimacyActive(actor) {
    if(this.playShow && (!actor || this.playShow.castIndex.has(actor)))return true;
    if (this.state?.mode !== 'roam') return false;
    if (!actor) return this.companions.some(companion => this.isUserIntimacyActive(companion));
    const lock = this.interaction.bondLock;
    if (lock?.target === actor && lock.until > this.time &&
        distance(lock.playerPos, this.player) <= BOND_LOCK_DRIFT &&
        this.canUserPat(actor, { hysteresis: true })) return true;
    if (actor.state === 'happy' && actor.userPatUntil > this.time && distance(this.player, actor) <= INTERACT_EXIT) return true;
    const action = actor.intimacy;
    return Boolean(action?.withPlayer && action.until > this.time &&
      distance(this.player, actor) <= 165 &&
      (['tietie', 'tietie_walk'].includes(action.name) || action.invitation === 'tietie'));
  }
  interruptEmbrace() { interruptEmbrace(this); }
  isIntimacyBlocked(options) { return intimacyBlocked(this, options); }
  triggerIntimacyAction(actor, name, options) { return startIntimacy(this, actor, name, options); }
  startInteractionBeat(actor, name, seconds, options = {}) {
    if (this.context.motion) actor.interactionBeat = { ...options, name, since: this.time, until: this.time + seconds };
  }
  clearInteractionFeedback({ autonomousOnly = false } = {}) {
    for (const actor of this.actors) {
      if (actor?.interactionBeat && (!autonomousOnly || actor.interactionBeat.autonomous)) actor.interactionBeat = null;
    }
    if (!autonomousOnly) this.player.gesture = null;
    this.effects?.clearInteractions(undefined, { autonomousOnly });
  }
  stepInteractionFeedback(actor) {
    const { motion } = this.context;
    const active = actor.interactionBeat;
    if (active && (!motion || active.until <= this.time || (active.partner && active.partner.intimacy?.name !== 'tietie'))) {
      actor.interactionBeat = null;
    }
    if (!motion) return;
    const beat = actor.intimacy ?? actor.interactionBeat;
    const cues = beat?.name === 'invite_offer' && beat.invitation === 'tietie' ? null : interactionCues[beat?.name];
    if (!cues || (beat.name === 'tease' && ['music-flinch', 'shoulder'].includes(beat.gesture)) ||
        (beat.name === 'tease_warning' && beat.gesture === 'shoulder')) return;
    const age = this.time - beat.since;
    if (beat.name === 'tietie' && !beat.soundStarted && age >= .20) {
      beat.soundStarted = true;
      this.context.effectSound?.('tietie', { source: 'user', actor, owner: beat });
    }
    for (let i = beat.emittedCues ?? 0; i < cues.length && age >= cues[i][0]; i++) {
      beat.emittedCues = i + 1;
      const [, kind] = cues[i];
      if (!i && beat.name === 'tietie' && !beat.voiceStarted) {
        beat.voiceStarted = true;
        this.context.voice?.(actor, 'tietie', 'interaction', undefined, undefined, { owner: beat });
      }
      const direction = (kind === 'invite' ? beat.hintFacing : actor.facing) || 1;
      const autonomous = beat.autonomous ?? !isManualIntimacy(actor);
      const height = actor.height || this.context.assets.get(actor.spriteSet?.idle)?.recommendedHeightPx || 108;
      this.effects.spawnInteraction(kind === 'invite' ? beat.invitation : kind, actor.x + direction * 25,
        actor.y - height * (kind === 'wind' ? .42 : .77), { actor, autonomous, owner: beat, direction });
    }
  }
  cancelActiveIntimacy({ autonomousOnly = false, preserveBubbles = false } = {}) {
    this.clearInteractionFeedback({ autonomousOnly });
    for (const actor of this.companions) {
      if (autonomousOnly && isManualIntimacy(actor)) continue;
      if (actor.intimacy?.name === 'beckon' && actor.transition?.entering &&
          actor.transition.reservation === actor.intimacy.pendingSeat) this.stand(actor, { checked: true });
      const reaction = actor.reaction;
      const embracing = actor.intimacy?.name === 'tietie';
      cancelIntimacy(actor);
      if (preserveBubbles && !embracing && reaction?.until > this.time && !companionBusy(this, actor)) actor.reaction = reaction;
      if (!autonomousOnly && this.state?.bonds && actor.dash?.patOnExit) delete actor.dash.patOnExit;
    }
  }
  canUserPat(actor, { hysteresis = false, allowExit = false, previousItem, range } = {}) {
    if (!actor?.resident || !this.companions.includes(actor) ||
        (range == null ? !this.isNear(actor, { hysteresis }) : range >= (hysteresis ? INTERACT_EXIT : INTERACT_ENTER)) ||
        this.isIntimacyBlocked({ manual: true }) || (actor.transition && !companionBusy(this, actor) && (!allowExit || actor.transition.entering))) return false;
    return this.hasInteractionSight(actor, previousItem);
  }
  hasInteractionSight(actor, previousItem) {
    // Seated characters' visual centers may be inside the furniture they occupy.
    const from = this.player.seat?.slot.exit || this.player;
    const to = actor.seat?.slot.exit || actor;
    if (clearSegment(from, to, 6, FLOOR, this.boxes)) return true;
    const playerItem = this.player.seat?.item, actorItem = actor.seat?.item ?? previousItem;
    if (!playerItem && !actorItem) return false;
    const otherBoxes = this.boxes.filter(box => !box.item || (box.item !== playerItem && box.item !== actorItem));
    return clearSegment(this.player, actor, 6, FLOOR, otherBoxes);
  }
  canComfort(actor, options) {
    return (canComfort(actor) || (this.lightChatShow?.actor === actor && this.lightChatShow.name === 'sulking_turn')) &&
      !companionBusy(this, actor) && this.canUserPat(actor, options);
  }
  bondHearts(actor, full, owner) {
    if (!this.context.motion) return;
    const start = this.effects.effects.length;
    this.effects.spawnBurst(actor.x, actor.y - 118);
    if (full) this.effects.spawnBurst(actor.x + 10, actor.y - 121);
    if (owner) {
      for (const effect of this.effects.effects.slice(start)) {
        Object.assign(effect, { interactionEffect: true, actor, owner, autonomous: !owner.manual });
      }
    }
  }
  finishPat(actor, previous, { allowTietie = true } = {}) {
    if (companionBusy(this, actor)) return;
    const repeat = actor.state === 'happy' && actor.userPatUntil > this.time && !actor.transition;
    const standing = !actor.seat && !actor.transition && !actor.dash && this.companionMood(actor) === 'idle';
    const result = intimacyPat(this, actor, allowTietie && repeat && this.companionMood(actor) === 'idle');
    if (result === 'tietie' || result === 'active') return;
    if (!result && !actor.seat && !repeat) this.releaseSeat(actor);
    if (actor.pendingSeat && !actor.transition) {
      actor.pendingSeat = null;
      actor.route = [];
    }
    if (previous) actor.previous = previous;
    if (!result) {
      if (!actor.seat) faceTarget(actor, this.player);
      setEntityState(actor, 'happy', 1.4);
      actor.interactionBeat = null;
      actor.moveBlend = actor.lean = actor.landSquash = 0;
      actor.intimacyVisualX = actor.intimacyVisualLean = 0;
      actor.previous.intimacyVisualX = actor.previous.intimacyVisualLean = 0;
      if (standing && interactionLevel(this, actor) >= 4) requestTietieArt(this, actor);
      actor.userPatSince = this.time;
      actor.userPatUntil = this.time + 1.4;
    }
    actor.nextAction = this.time + 12;
    actor.planAt = this.time + 1.4;
    const full = !result && this.state.bonds?.[actor.resident.companionId]?.level >= BOND_ACTION_LEVELS.maxPat;
    this.context.effectSound?.('pat', { source: 'user', actor });
    if ((this.context.ambiance?.() ?? this.ambiance) !== 'quiet') {
      this.context.voice?.(actor, full ? 'maxPat' : 'pat', 'interaction', undefined, undefined, { delay: .09 });
    }
    if (this.state.bonds && actor.resident.companionId) this.bondBubble(actor, full ? 'maxPat' : 'pet');
    if (!repeat && standing) this.playMemoryPat(actor);
    this.discoverBond(actor, 'pat');
    this.emitCompanion('pat', actor);
    this.bondHearts(actor, full);
  }
  playMemoryPat(actor) {
    const bond = this.state.bonds?.[actor.resident.companionId];
    if (interactionLevel(this, actor) < 5 || actor.intimacy) return;
    const identity = stableCompanionIdentity(actor.resident);
    const key = identity === 'deepseek' ? 'tailWag' : '';
    if (!key || (actor.memoryPatAt > this.time && recordedMemory(bond?.discoveries, key))) return;
    actor.memoryPatAt = this.time + 45;
    const tail = key === 'tailWag';
    const facing = Math.sign(actor.x - this.player.x) || -actor.facing;
    actor.memoryBeat = { key, facing, since: this.time, until: this.time + 1.23 };
    actor.reaction = this.showBubble(actor, key, { text: tail ? '尾巴自己动的哦。' : '可以碰一下角尖。', duration: 2.45, tone: 'soft' });
    if (tail) {
      this.context.effectSound?.('tailWag', { source: 'user', actor });
      this.context.voice?.(actor,'tailWag','interaction',undefined,undefined,{ delay: .49 });
    }
    if (this.context.motion) this.effects.spawnWarmLight(actor.x, actor.y - (tail ? 46 : 112));
    this.discoverBond(actor, key);
  }
  discoverRainyTide(actor) {
    if (stableCompanionIdentity(actor.resident) === 'deepseek' && isRainyCoastalNight(this.environment)) {
      this.discoverBond(actor, 'rainyTide');
    }
  }
  playerMovementActors() {
    return this.actors.filter(actor => !this.handTrain.has(actor));
  }
  stepRoute(actor, speed, dt) {
    let target = actor.route[0];
    const isCompanion = actor !== this.player;
    if (target && isCompanion && actor.leisureWalking && !reservationOf(actor)) {
      const boxes = this.speakerRouteBoxes(actor, this.swayingSpots(actor));
      if (boxes !== this.boxes && !clearSegment(actor, target, actor.radius, FLOOR, boxes)) {
        const goal = actor.route.at(-1);
        const route = findPath(actor, goal, actor.radius, FLOOR, boxes);
        actor.route = distance(route.at(-1) ?? actor, goal) < 1 ? route : [];
        target = actor.route[0];
        actor.routeProgress = null;
      }
    }
    const dust = (row, landing) => this.dust(row, landing);
    const options = {
      waypoint: target, dust, arcade: actor.arcade, actors: isCompanion ? this.actors : this.playerMovementActors(),
      coasting: actor === this.player && !target,
      stabilizeFacing: true,
      noReverse: isCompanion ? !!actor.leisureWalking && !actor.pendingSeat : !!target && !actor.dragWalking,
      push: actor === this.player && actor.pushIntent
        ? (next, delta, pace) => this.tryPlayerPush(next, delta, pace, dt) : undefined,
    };
    const direction = target ? { x: target.x - actor.x, y: target.y - actor.y } : { x: 0, y: 0 };
    const { moved, arrived, blocked } = moveActor(actor, direction, speed, dt, FLOOR, this.boxes, options);
    if (arrived) {
      actor.route.shift();
      actor.routeProgress = null;
      if (!actor.route.length) {
        actor.walkGoal = null;
        actor.leisureWalking = false;
        actor.vx = actor.vy = 0;
        if (isCompanion) actor.aiNudgeCooldownUntil = Math.max(actor.aiNudgeCooldownUntil || 0, this.time + 1.2);
        if (actor.pendingSeat) this.beginSeatTransition(actor, actor.pendingSeat, true);
      }
    } else if (target && blocked && moved < .12 && !clearSegment(actor, target, actor.radius, FLOOR, this.boxes)) {
      const goal = actor.route.at(-1);
      actor.route = findPath(actor, goal, actor.radius, FLOOR, this.boxes);
      actor.routeProgress = null;
      if (actor.pendingSeat && distance(actor.route.at(-1) || actor, goal) > 1e-6) {
        if (isCompanion && !working(actor.activity?.type)) this.abandonLeisureSeat(actor);
        else actor.pendingSeat = null;
      }
    } else if (!isCompanion && target && !actor.dragWalking) {
      this.stepRouteDash(actor, target, dt, options.actors);
    } else if (isCompanion && target && !actor.walkDoor && !actor.walkYield) {
      const progress = actor.routeProgress;
      if (!progress || distance(actor, progress.anchor) >= 10) {
        actor.routeProgress = { anchor: { x: actor.x, y: actor.y }, elapsed: 0 };
      } else {
        progress.elapsed += dt;
        if (actor.leisureWalking && !actor.pendingSeat && progress.elapsed >= .65) {
          actor.route = [];
          actor.walkGoal = null;
          actor.leisureWalking = false;
          actor.routeProgress = null;
          actor.vx = actor.vy = 0;
          if (!this.clearLeisureCrowding(actor)) {
            // In a narrow aisle the blocked walker may have no separating direction.
            // Let a nearby idle companion try from the clear side, without clearing its plans.
            const neighbour = this.companions.find(other => other !== actor && distance(actor, other) < 75 &&
              other.activity?.type === 'idle' && !reservationOf(other) && !other.route.length && !other.crowdRetry &&
              !other.actionTimer && !other.dash && !other.intimacy && !other.nudgeYield && !other.walkDoor &&
              !other.walkYield && !this.isUserIntimacyActive(other) && !this.pushProtected?.has(other) &&
              !this.roomBond?.holdsListener(other));
            if (neighbour) this.clearLeisureCrowding(neighbour, 0);
            actor.nextAction = Math.min(actor.nextAction, this.time + (actor.vacatedExit ? 1.8 : 3.5));
          }
        } else if (!working(actor.activity?.type) && actor.pendingSeat && progress.elapsed >= 1.25) {
          this.abandonLeisureSeat(actor);
        }
      }
    } else if (!target) {
      actor.routeProgress = null;
      actor.leisureWalking = false;
    }
    return moved;
  }
  stepRouteDash(actor, target, dt, actors) {
    const gap = distance(actor, target);
    let progress = actor.routeProgress;
    if (progress?.target !== target || progress.best - gap >= 6) {
      progress = actor.routeProgress = { target, best: gap, stalled: 0, lastDash: progress?.target === target ? progress.lastDash : Infinity };
    }
    progress.stalled += dt;
    if (progress.stalled < ROUTE_DASH_DELAY) return;
    const heading = unit(target.x - actor.x, target.y - actor.y);
    const blockedByCrowd = heading && dashLaneOccupied(actor, heading, Math.min(44, gap), actors);
    if (blockedByCrowd && !actor.dashCooldown && gap < progress.lastDash - 8 &&
        this.triggerDash(actor, heading, undefined, { keepRoute: true, automatic: true })) {
      progress.lastDash = gap;
      progress.stalled = 0;
    } else if (progress.stalled >= ROUTE_STALL_LIMIT) {
      this.cancelApproach();
      actor.route = [];
      actor.walkGoal = actor.routeProgress = null;
      actor.vx = actor.vy = 0;
    }
  }
  resumeRouteAfterDash(actor, dash) {
    const target = actor.route[0];
    if (!target) return;
    const overshot = (actor.x - target.x) * dash.x + (actor.y - target.y) * dash.y >= 0;
    if (overshot && actor.route[1] &&
        clearSegment(actor, actor.route[1], actor.radius, FLOOR, this.boxes)) {
      actor.route.shift();
      actor.routeProgress = null;
    } else if (distance(actor, target) < 2) {
      actor.route.shift();
      actor.routeProgress = null;
    } else if (!clearSegment(actor, target, actor.radius, FLOOR, this.boxes)) {
      const goal = actor.route.at(-1);
      actor.route = findPath(actor, goal, actor.radius, FLOOR, this.boxes);
    }
  }
  dust(actor, landing) {
    if (actor !== this.player && !this.context.motion) return;
    const rug = this.furniture.some(item => {
      if (item.kind !== 'rug-rect') return false;
      const asset = this.assetFor(item);
      if (!asset) return false;
      const bounds = spriteBounds(asset, item.x, item.y, undefined, furnitureFacing(item));
      return actor.x >= bounds.x && actor.x <= bounds.x + bounds.width &&
        actor.y >= bounds.y && actor.y <= bounds.y + bounds.height;
    });
    if (actor === this.player) {
      if (!landing) actor.soundFoot = Math.floor(actor.walkPhase / Math.PI) % 2;
      this.context.effectSound?.(landing ? 'land' : 'footstep', {
        source: 'user', actor, rug, foot: actor.soundFoot,
      });
    }
    if (this.context.motion) this.effects.spawnDust(actor.x, actor.y, { rug, landing });
  }
  triggerDash(actor, direction, aimFacing, { keepRoute = false, automatic = false } = {}) {
    const rig = this.syncRigState(actor);
    const player = actor === this.player;
    if ((!player && (!rig || !this.companions.includes(actor))) ||
        this.state?.mode !== 'roam' || isBeingPassed(actor, this.actors)) return false;
    const heading = unit(direction.x, direction.y) || actor.pushContactDirection || { x: actor.facing, y: 0 };
    if (player && (actor.dash || actor.dashCooldown > 0 || actor.seat || actor.transition || actor.state === 'happy')) return false;
    const actors = player ? this.actors : [];
    const protectedActors = automatic ? new Set([...(this.pushProtected ?? []), ...this.handTrain.members]) : this.pushProtected;
    const passage = player && planBreakDash(actor, heading, FLOOR, this.boxes, actors, protectedActors);
    if (player && (!passage || distance(actor, passage.end) < 1)) return false;
    const facing = automatic && Math.abs(heading.x) < .32 ? actor.facing : aimFacing;
    if (!startDash(actor, heading, ROOM_DASH, facing)) return false;
    if (player) {
      interruptEmbrace(this);
      this.tietieHold = null;
      if (!automatic) this.handTrain.clear();
      this.context.effectSound?.('dash', { source: 'user', actor });
      const path = passage.path;
      const through = new Set(actors.filter(other => other !== actor && !other.seat && !other.transition && !other.dash &&
        !(automatic && this.handTrain.has(other)) && path.some((point, i) => i && dashLaneOccupied({ ...path[i - 1], radius: actor.radius },
          unit(point.x - path[i - 1].x, point.y - path[i - 1].y) || heading,
          distance(point, path[i - 1]), [other]))));
      for (const other of passage.landing.keys()) through.add(other);
      const travel = path.reduce((sum, point, i) => i ? sum + distance(point, path[i - 1]) : sum, 0);
      actor.dash.speed = Math.max(ROOM_DASH.distance, travel) / ROOM_DASH.duration;
      Object.assign(actor.dash, { automatic, breakThrough: true, passage: { ...passage, through, step: 1 } });
    }
    actor.pushContactDirection = null;
    if (!keepRoute) {
      actor.route = [];
      actor.walkGoal = null;
      actor.pendingSeat = null;
    }
    actor.dragWalking = false;
    if (this.context.motion) this.effects.spawnDashStart(actor);
    return true;
  }
  rushToWork(actor) {
    const target = actor.route[0];
    const runup = 150;
    if (!this.rigFor(actor) || actor.workDashUsed || actor.dashCooldown > 0 ||
        !actor.pendingSeat || !target || distance(actor, target) < runup) return;
    const length = distance(actor, target);
    const direction = { x: (target.x - actor.x) / length, y: (target.y - actor.y) / length };
    const end = { x: actor.x + direction.x * runup, y: actor.y + direction.y * runup };
    if (!clearSegment(actor, end, actor.radius, FLOOR, this.boxes) ||
        dashLaneOccupied(actor, direction, runup, this.actors)) return;
    if (this.triggerDash(actor, direction, undefined, { keepRoute: true })) {
      actor.dash.followingWorkRoute = true;
      actor.workDashUsed = true;
    }
  }
  advanceDash(actor, dt, actors, dashers) {
    const { dash } = actor;
    const protectedActors = dash.breakThrough ? new Set([...(this.pushProtected ?? []), ...(dashers ?? []),
      ...(dash.automatic ? this.handTrain.members : [])]) : undefined;
    const moved = stepDash(actor, dt, FLOOR, this.boxes, undefined, actors, dashers, protectedActors);
    if (!actor.dash && dash.automatic) {
      actor.autoDashLandedAt = this.time;
      this.resumeRouteAfterDash(actor, dash);
    }
    if (this.context.motion && moved > .12 && actor.dash && !dash.interrupted && !dash.passage?.retreat &&
        dash.remaining <= dash.duration - (dash.ghostCount || 0) * .046) {
      actor.dashGhostDue = true;
      dash.ghostCount = (dash.ghostCount || 0) + 1;
    }
    return moved;
  }
  advanceDashes(dt, actors, dashers) {
    const order = [...dashers];
    if (this.player.dash?.breakThrough) {
      order.splice(order.indexOf(this.player), 1);
      order.push(this.player);
    }
    for (const actor of order) {
      const { dash } = actor;
      const moved = this.advanceDash(actor, dt, actors, dashers);
      if (!actor.dash && dash.patOnExit && (!this.state.bonds || this.canUserPat(actor))) this.finishPat(actor, actor.previous);
      else setEntityState(actor, moved > .12 ? 'move' : 'idle');
    }
  }
  canPlayerYield(actors) {
    const p = this.player;
    return this.state?.mode === 'roam' && !p.manualWalking && !p.pushIntent &&
      !p.route.length && !p.dragWalking && !p.seat && !p.pendingSeat && !p.transition &&
      !p.dash && p.z === 0 && !p.vz && !isBeingPassed(p, actors) &&
      !(this.interaction?.bondLock && this.time < this.interaction.bondLock.until);
  }
  stepPlayerNudgeYield(dt) {
    const p = this.player;
    const move = p.nudgeYield;
    if (!move) return false;
    const actors = this.actors;
    const canYieldNow = this.canPlayerYield(actors);
    const d = distance(p, move.target);
    const fraction = d ? Math.min(1, move.speed * Math.min(dt, move.remainingTime) / d) : 1;
    const next = { x: p.x + (move.target.x - p.x) * fraction,
      y: p.y + (move.target.y - p.y) * fraction };
    const clear = canYieldNow && safeYieldSegmentClear(p, p.previous ?? p, next, FLOOR, this.boxes, actors);
    if (clear) {
      const dx = next.x - p.x;
      const dy = next.y - p.y;
      const stepMoved = Math.hypot(dx, dy);
      p.vx = dx / dt;
      p.vy = dy / dt;
      Object.assign(p, next);
      if (stepMoved > .01) {
        const stride = p.gaitStride ?? 72;
        p.walkPhase += stepMoved * Math.PI / stride;
        p.moveBlend = Math.min(1, (p.moveBlend || 0) + dt * 8);
      }
      move.remainingTime -= dt;
      setEntityState(p, 'move');
      if (fraction < 1 && move.remainingTime > 0) return true;
    }
    p.nudgeYield = null;
    p.vx = p.vy = 0;
    p.moveBlend = 0;
    if (!p.seat && !p.transition) setEntityState(p, 'idle');
    return true;
  }
  stepPlayer(dt) {
    const { keys } = this.context;
    const p = this.player;
    const hold = this.tietieHold;
    if (hold && this.time - hold.since >= .45) {
      this.tietieHold = null;
      if (this.getActionTarget('interact') === hold.actor && this.companionMood(hold.actor) === 'idle' &&
          hold.actor.userPatUntil > this.time && !hold.actor.intimacy && this.canUserPat(hold.actor)) {
        intimacyPat(this, hold.actor, true);
      }
    }
    const k = this.state.keybinds;
    const down = (action, arrow) => Number(keys.has(k[action]) ||
      (actionForCode(k, arrow) === action && keys.has(arrow)));
    const dx = down('right', 'ArrowRight') - down('left', 'ArrowLeft');
    const dy = down('back', 'ArrowDown') - down('forward', 'ArrowUp');
    p.pushIntent = null;
    const aimFacing = dx || (dy ? p.facing : undefined);
    const jump = p.jumpRequested;
    const dash = p.dashRequested;
    p.jumpRequested = false;
    p.dashRequested = false;
    if (dx || dy || jump || dash) {
      this.roomBond?.exitPlayerListening();
      interruptEmbrace(this, { settlingOnly: true });
    } else if (!p.route.length && this.companions.some(actor => ['tietie_walk', 'tietie'].includes(actor.intimacy?.name))) {
      return;
    }
    if (dx || dy) {
      this.interaction.selected = null;
      this.pointerTarget = null;
      this.interactionHeading = unit(dx, dy);
    } else if (p.route[0] && !p.seat && !p.transition) {
      this.interactionHeading = unit(p.route[0].x - p.x, p.route[0].y - p.y) || this.interactionHeading;
    }
    const leavingSeat = p.seat || p.transition;
    if (p.nudgeYield) {
      if (dx || dy || jump || dash || leavingSeat || p.dash || p.route.length || p.dragWalking) {
        p.nudgeYield = null;
      } else if (this.stepPlayerNudgeYield(dt)) {
        return;
      }
    }
    if (!aimFacing || leavingSeat || p.dash) {
      p.manualWalking = false;
      p.manualDetour = null;
    }
    if (dx || dy || jump || (dash && (!p.dashCooldown || leavingSeat))) {
      this.cancelApproach();
      this.stand(p);
      p.route = [];
      p.walkGoal = null;
      p.dragWalking = false;
      if (leavingSeat) {
        this.stepSeat(p, dt);
        return;
      }
    }
    if (this.stepSeat(p, dt) || p.seat) return;
    if (jump && this.context.motion) startJump(p);
    if (dash) {
      const escape = !dx && !dy && lightChatEvadeDirection(this);
      this.triggerDash(p, escape || { x: dx, y: dy });
    }
    if (p.dash) return;
    const waypoint = p.dragWalking && p.route[0];
    p.pushIntent = unit(dx, dy) || (waypoint ? unit(waypoint.x - p.x, waypoint.y - p.y) : null);
    const running = keys.has(k.dash);
    const speed = running || this.approach ? RUN_SPEED : WALK_SPEED;
    const moved = dx || dy ? moveActor(p, { x: dx, y: dy }, speed, dt, FLOOR, this.boxes,
      { arcade: p.arcade, actors: this.playerMovementActors(), manual: true, aimFacing,
        push: (next, delta, pace) => this.tryPlayerPush(next, delta, pace, dt),
        dust: (row, landing) => this.dust(row, landing) }).moved : this.stepRoute(p, speed, dt);
    if (p.dragWalking && !p.route.length) p.pushIntent = null;
    if (!p.transition) setEntityState(p, moved > .12 || ((p.manualWalking || p.pushIntent) && manualGait(p)) ? 'move' : 'idle');
  }
  fixedUpdate(dt) {
    if (!this.state) return;
    this.time += dt;
    const held=this.playHold;
    if (held && this.time-held.since>=.45) {
      this.playHold=null;
      const train = this.handTrain.members;
      if (train.length >= 3) {
        const leader = train[0];
        const playful = ['tease_playful', 'tease_playful_reply'].includes(leader.intimacy?.name);
        if ((!leader.intimacy || playful) && startPlay(this, 'kirby_friend_train', leader) && playful) {
          cancelIntimacy(leader);
        }
      }
    }
    if (this.handTrain.rally) this.rallyCandidates();
    this.debugTick?.();
    this.waitingSeatExits.clear();
    this.pushProtected = new Set();
    const { camera, motion } = this.context;
    const companions = [...this.companions].sort(compareCompanions);
    const actors = [this.player, ...companions];
    for (const actor of actors) {
      rememberPosition(actor);
      if (actor.pushPose === 'slide') actor.vx = actor.vy = 0;
      actor.pushPose = null;
      this.syncRigState(actor);
    }
    stepPlay(this);
    if (this.state.mode !== 'build') {
      this.reconcileSocial();
      this.handTrain.prune();
      const moodActive = this.state.mode === 'roam' && this.context.bondClockActive?.() !== false;
      for (const actor of companions) {
        actor.mood ??= createCompanionMood(this.moodRandom);
        if (this.handTrain.has(actor)) {
          actor.mood.unattended = 0;
          continue;
        }
        const personality = personalityOf(actor);
        advanceCompanionMood(actor.mood, personality, dt, { active: moodActive && !this.roomBond?.holdsListener(actor), busy: this.companionMood(actor) === 'busy', random: this.moodRandom });
      }
      stepLightChatShow(this, dt);
      const chatLocked = new Set(actors.filter(actor => lightChatLocks(this, actor) || this.playShow?.castIndex.has(actor)));
      for (const actor of chatLocked) this.pushProtected.add(actor);
      for (const actor of companions) if (!chatLocked.has(actor)) this.updateActivity(actor);
      this.assignTeamStations(companions);
      for (const actor of companions) if (actor.transition?.pushExit) this.pushProtected.add(actor);
      this.playerPushContacts = new Set();
      this.contestContacts = new Set();
      if (!chatLocked.has(this.player)) this.stepPlayer(dt);
      this.finishPushFrame(companions);
      this.setAmbiance(this.context.ambiance?.() ?? this.ambiance);
      this.reconcileSocial();
      if (!this.playShow) {
        this.roomBond?.step(dt);
        updateIntimacy(this, dt);
      }
      for (const actor of companions) {
        if (chatLocked.has(actor) || this.handTrain.has(actor) || this.sofaWait?.actor === actor) continue;
        if (actor === this.lightChatFocus && !companionBusy(this, actor) && !actor.transition && !actor.dash) {
          faceTarget(actor, this.player);
          actor.vx = actor.vy = actor.moveBlend = 0;
        } else this.stepCompanion(actor, dt);
      }
      for (const actor of companions) if (this.roomBond?.holdsListener(actor)) this.pushProtected.add(actor);
      for (const actor of this.lightChatShow?.releasedChargeVictims ?? []) this.pushProtected.add(actor);
      // Collect all intents, including those from new work routes, before
      // advancing any dash. Keep completed dashes in the tick's occupancy.
      const dashers = new Set(actors.filter(actor => actor.dash));
      this.advanceDashes(dt, actors, dashers);
      this.handTrain.step(dt, chatLocked);
      for (const actor of this.waitingSeatExits) {
        if (actor.transition) this.yieldSeatExit(actor, dt, actors, dashers);
      }
      this.socialize();
      this.detectCompanionNudges(dt, companions, actors);
      this.stepEntryGreeting(companions);
      this.stepEnvironmentBubble();
      this.context.revalidateVoice?.();
      separateActors(actors, dt, FLOOR, this.boxes, dashers, this.pushProtected,
        (a, b) => this.handTrain.same(a, b));
      if (this.profile.autonomous && companions.length > 2) this.separateIdleCrowds(companions, dt);
      this.refreshInteractionTargets();
      for (const actor of actors) {
        if (!chatLocked.has(actor)) stepMotion(actor, dt, (row, landing) => this.dust(row, landing));
        const rig = this.rigFor(actor);
        if (motion && rig) {
          const vx = actor.manualWalking ? (actor.x - actor.previous.x) / dt : actor.vx;
          stepRig(actor, dt, rig, vx);
          if (actor.dashGhostDue) {
            const transform = rigTransform(rig, this.context.assets, actor);
            if (transform) this.effects.spawnAfterimage(transform.layers, this.depth(actor), actor);
          }
        } else if (actor.rigMotion) actor.rigMotion = null;
        actor.dashGhostDue = false;
      }
      const show = this.lightChatShow;
      const chargeTrail = show?.phase === 'charge' || show?.phase === 'rush';
      const trailActors = chargeTrail ? [show.actor] : [this.player, ...(show?.victims?.keys() ?? [])];
      if (motion && show && show.age >= (show.ghostAt ?? 0)) {
        for (const actor of trailActors) {
          const pose = lightChatPose(this, actor);
          if (!pose?.trail) continue;
          const ghost = { ...actor, x: actor.x + (pose.x ?? 0), z: pose.z ?? 0, lean: pose.lean ?? 0, intimacyLean: pose.lean,
            bonePose: pose, intimacySquash: pose.squash };
          const rig = rigTransform(this.rigFor(actor), this.context.assets, ghost);
          const asset = this.assetFor(actor);
          if (rig) this.effects.spawnAfterimage(rig.layers, this.depth(actor), actor, show);
          else if (asset?.image) {
            const { x, y, box, rotation, scaleX, scaleY } = spriteTransform(asset, ghost, this.time);
            const cos = Math.cos(rotation), sin = Math.sin(rotation);
            const a = cos * scaleX, b = sin * scaleX, c = -sin * scaleY, d = cos * scaleY;
            const matrix = [a * box.width / asset.width, b * box.width / asset.width,
              c * box.height / asset.height, d * box.height / asset.height,
              x + a * box.x + c * box.y, y + b * box.x + d * box.y];
            this.effects.spawnAfterimage([{ asset, matrix }], this.depth(actor), actor, show);
          }
        }
        show.ghostAt = show.age + (chargeTrail ? .095 : .045);
      }
      if (this.waitingCompanions.length && this.time >= this.nextAdmissionAt) this.admitWaitingCompanions();
    } else {
      this.player.pushIntent = this.player.pushContactDirection = null;
      this.player.nudgeYield = null;
      for (const actor of companions) {
        this.flushPlayerPush(actor);
        actor.playerPush = actor.pushContest = null;
        actor.nudgeYield = null;
        actor.aiPushContact = null;
      }
      this.advanceDashes(dt, actors, new Set(actors.filter(actor => actor.dash?.interrupted)));
    }
    if (this.player.gesture && this.time - this.player.gesture.since > (gestureDuration(this.player.gesture) ?? .54)) this.player.gesture = null;
    for (const actor of actors) {
      if (this.time - actor.bondGesture?.since > (gestureDuration(actor.bondGesture ?? {}) ?? .58)) actor.bondGesture = null;
      if (this.time - actor.bondRecoil?.since > .38) actor.bondRecoil = null;
    }
    if (this.state.mode !== 'build') for (const actor of actors) this.stepInteractionFeedback(actor);
    if (!motion) this.effects.clearInteractions();
    const intimacyEase = 1 - Math.exp(-dt / .12);
    for (const actor of companions) {
      if (motion) {
        const pose = actor.intimacy && companionInteractionPose(actor, this.time);
        actor.intimacyVisualX = easeIntimacyVisual(actor.intimacyVisualX, pose?.x || 0, intimacyEase);
        actor.intimacyVisualLean = easeIntimacyVisual(actor.intimacyVisualLean, pose?.lean || 0, intimacyEase);
      } else {
        actor.previous.intimacyVisualX = actor.intimacyVisualX = 0;
        actor.previous.intimacyVisualLean = actor.intimacyVisualLean = 0;
      }
    }
    const speaker = this.furniture.find(item => item.kind === 'music-speaker');
    if (motion && speaker && this.context.musicPlaying() && this.time >= this.soundAt) {
      this.effects.spawnFloatingText(speaker.x + 24 * furnitureFacing(speaker), speaker.y - 130, '♫', '#ffe9b4', 2, 12);
      this.soundAt = this.time + 1.15;
    }
    this.context.spatialGain?.(speaker ? Math.max(.24, 1 - distance(this.player, speaker) / 1130) : 1);
    this.effects.update(dt);
    camera.update(dt, this.player, { motion });
    this.stepApproach();
    this.context.canvas.dataset.pose = this.player.state;
  }
  setEnvironment(environment, projection) {
    this.environment = environment;
    this.environmentLight = lightFrame(environment);
    if (this.state) this.state.lighting = projection;
    for (const actor of this.roomBond?.syncGroup ?? []) {
      if (actor !== this.player) this.discoverRainyTide(actor);
    }
  }
  clearEnvironmentBubbles() {
    for (const actor of this.companions ?? []) {
      if (actor.reaction?.environment) actor.reaction = null;
    }
    this.environmentBubbleAt = undefined;
  }
  reconcileEnvironmentBubble() {
    if (!this.environment || !this.state || !this.context) return false;
    const blocked = intimacyBlocked(this);
    const busy = this.companions.some(actor => companionBusy(this, actor));
    if (busy || (blocked && !this.context.keepChatBubbles?.())) this.clearEnvironmentBubbles();
    return !busy && !blocked;
  }
  stepEnvironmentBubble() {
    if (!this.reconcileEnvironmentBubble()) return;
    const { phase, weather, source } = this.environment;
    if (source === 'preview') return;
    const cue = ['rain', 'storm', 'snow'].includes(weather) || (weather === 'meteor' && phase === 'night') ? weather : phase;
    if (cue === 'day') {
      this.clearEnvironmentBubbles();
      return;
    }
    const [initial, interval] = this.profile.environment;
    this.environmentBubbleAt ??= this.time + initial;
    if (this.time < this.environmentBubbleAt) return;
    this.environmentBubbleAt = this.time + interval;
    if (this.companions.some(actor => actor.intimacy || actor.social || this.isUserIntimacyActive(actor))) return;
    if (this.companions.some(actor => [actor.reaction, actor.lightChatBubble]
      .some(bubble => bubble?.until > this.time && bubble.text && !/^[…♡♪!?]+$/u.test(bubble.text)))) return;
    const idle = this.companions.filter(actor => this.socialAvailable(actor) && !actor.visit && !actor.actionTimer &&
      !(actor.reaction?.until > this.time) && distance(actor, this.player) < 340);
    const index = this.environmentBubbleIndex ?? 0;
    const actor = idle[index % idle.length];
    if (!actor) return;
    this.environmentBubbleIndex = index + 1;
    const identity = stableCompanionIdentity(actor.resident);
    const text = environmentLine(personalityOf(actor), identity, cue, index);
    actor.reaction = { ...this.showBubble(actor, 'environment', { text, duration: 2.5, tone: 'soft' }), autonomous: true, environment: true };
  }
  reactionContext(actor) {
    return { ...companionIdentity(actor), roomId: this.state.roomId,
      ambiance: this.context.ambiance?.() ?? 'daily', time: this.time };
  }
  emitCompanion(event, actor, detail = {}) {
    const dryRun = this.debugDryRun || this.debugPreview?.dryRun;
    this.context.hooks?.emit('companion:' + event, { ...this.reactionContext(actor), ...detail,
      ...(dryRun ? { dryRun: true } : {}) });
  }
  discoverBond(actor, discovery, details) {
    const { resident } = actor;
    const identity = stableCompanionIdentity(resident);
    const base = memoryBase(discovery);
    const personality = personalityOf(actor);
    if (resident.companionId && !resident.welcome && canCollectMemory(base, identity, personality)) {
      this.emitCompanion('discovery', actor, { discovery, ...details });
    }
  }
  showBubble(actor, source, defaults, { translate = true } = {}) {
    if (translate) defaults = { ...defaults, text: this.context.translate?.(defaults.text) ?? defaults.text };
    const resolved = this.context.hooks?.resolve('bubble', { ...this.reactionContext(actor), source }, defaults) ?? defaults;
    const bubble = source === 'social' ? { ...resolved, text: defaults.text } : resolved;
    this.emitCompanion('bubble', actor, { source, ...bubble });
    return { ...bubble, until: this.time + bubble.duration };
  }
  bondLine(actor, category) {
    actor.bubbleIndices ??= Object.create(null);
    const level = this.state.bonds?.[actor.resident.companionId]?.level || 1;
    const index = actor.bubbleIndices[category] ?? 0;
    const text = resolveBondBubble(actor.resident.bondPack, level, category, {
      index,
      identity: stableCompanionIdentity(actor.resident),
      language: this.context.language?.(),
      translate: this.context.translate ? (source, values) => this.context.translate(source, values) : undefined,
    });
    if (text) actor.bubbleIndices[category] = index + 1;
    return text;
  }
  bondBubble(actor, category, { autonomous = ['greet', 'workDone', 'levelUp'].includes(category) } = {}) {
    const text = this.bondLine(actor, category);
    if (text) actor.reaction = { ...this.showBubble(actor, category, { text, duration: 2.4, tone: 'soft' }, { translate: false }), autonomous };
  }
  stepEntryGreeting(companions) {
    if (this.time < this.greetAt || this.time >= this.entryGreetingUntil || intimacyBlocked(this) ||
        this.player.dash || Date.now() - (this.lastEntryGreetingAt ?? -Infinity) < ENTRY_GREETING_COOLDOWN_MS) return;
    const bondLevel = actor => this.state.bonds[actor.resident.companionId]?.level || 1;
    const range = actor => distance(this.player, actor);
    const camera = this.context.camera;
    const topLeft = camera?.toWorld?.({ x: 0, y: 0 });
    const bottomRight = topLeft && camera.toWorld({ x: camera.width, y: camera.height });
    const visible = actor => !topLeft || (actor.x >= topLeft.x && actor.x <= bottomRight.x &&
      actor.y >= topLeft.y && actor.y <= bottomRight.y);
    const eligible = companions.filter(actor => actor.resident?.companionId && !actor.resident.welcome &&
      this.companionMood(actor) === 'idle' && this.socialAvailable(actor) && !actor.route.length && !actor.seat && !actor.visit && !actor.social &&
      actor.state !== 'happy' && !(actor.reaction?.until > this.time) &&
      range(actor) <= 270 && visible(actor) && clearSegment(this.player, actor, 6, FLOOR, this.boxes));
    const actor = eligible.sort((a, b) => bondLevel(b) - bondLevel(a) || range(a) - range(b) || compareCompanions(a, b))[0];
    if (!actor) return;
    this.entryGreetingUntil = 0;
    this.lastEntryGreetingAt = Date.now();
    try { this.context.sessionStorage?.setItem(ENTRY_GREETING_KEY, String(this.lastEntryGreetingAt)); } catch {}
    this.greetCompanion(actor, bondLevel(actor) >= BOND_ACTION_LEVELS.familiarGreeting);
  }
  greetCompanion(actor, familiar) {
    faceTarget(actor, this.player);
    this.startInteractionBeat(actor, 'greet', 1.22, { autonomous: true });
    this.bondBubble(actor, 'greet');
    this.emitCompanion('greet', actor);
    this.discoverBond(actor, 'greet');
    this.context.effectSound?.('greetWave', { source: 'ambiance', actor });
    if (familiar) this.context.voice?.(actor, 'greet', 'ambient', undefined, undefined, { delay: .47 });
  }
  pushFeedback(actor, outcome, { sound = true } = {}) {
    if (actor.intimacy || this.isUserIntimacyActive(actor)) return;
    if (actor.pushExpression?.outcome !== outcome || actor.pushExpression.until <= this.time) {
      actor.pushExpression = { outcome, since: this.time, until: this.time + .3 };
    }
    if (sound && this.time >= this.pushSoundAt) {
      this.pushSoundAt = this.time + PUSH_SOUND_INTERVAL;
      const cue = ['blocked', 'seated', 'workSeated'].includes(outcome) ? 'nudge_blocked' : 'nudge';
      this.context.effectSound?.(cue, { source: 'user', actor });
    }
    if (!['playful', 'contest', 'workLift'].includes(outcome) || this.time < this.pushTextAt) return;
    actor.bubbleIndices ??= Object.create(null);
    const key = 'push:' + outcome;
    const index = actor.bubbleIndices[key] ?? 0;
    const identity = stableCompanionIdentity(actor.resident);
    const text = outcome === 'contest' ? CONTEST_REPLIES[personalityOf(actor)] :
      resolvePushBubble(actor.resident.bondPack, this.state.bonds?.[actor.resident.companionId]?.level,
        outcome, index, identity, {
          language: this.context.language?.(),
          translate: this.context.translate ? (source, values) => this.context.translate(source, values) : undefined,
        });
    const context = { ...this.reactionContext(actor), outcome, playful: outcome === 'playful' };
    const defaults = { text, duration: 1.35, jump: false };
    const reply = this.context.hooks?.resolve('nudgeReaction', context, defaults) ?? defaults;
    this.pushTextAt = this.time + PUSH_TEXT_INTERVAL;
    actor.bubbleIndices[key] = index + 1;
    if (!reply.text) return;
    actor.reaction = { ...this.showBubble(actor, 'nudge', { text: reply.text, duration: reply.duration, tone: 'soft' }, { translate: outcome === 'contest' && reply === defaults }),
      fromPush: true };
    if (sound && this.ambiance !== 'quiet' && !waitForUser(actor.status?.status)) {
      this.context.voice?.(actor, outcome === 'contest' ? 'contest' : 'nudge', 'interaction');
    }
  }
  flushPlayerPush(actor) {
    const session = actor.playerPush;
    if (!(session?.distance > .01)) return;
    this.emitCompanion('nudge', actor, { outcome: 'yielded', yielded: true,
      movedDistance: session.distance, clientEventId: newLayoutId() });
    session.distance = 0;
    session.reportAt = this.time + PUSH_ACCOUNTING_INTERVAL;
  }
  finishPushFrame(actors) {
    if (!this.seatPush?.touched) this.seatPush = null;
    if (this.seatPush) this.seatPush.touched = false;
    if (!this.playerPushContacts.size) this.player.pushContactDirection = null;
    for (const actor of actors) {
      if (!this.contestContacts.has(actor)) actor.pushContest = null;
      if (!actor.playerPush) continue;
      if (this.playerPushContacts.has(actor)) {
        if (this.time >= actor.playerPush.reportAt) this.flushPlayerPush(actor);
      } else {
        this.flushPlayerPush(actor);
        actor.playerPush = null;
      }
    }
  }
  holdWorkReturn(actor) {
    if (!working(actor.activity.type)) return;
    const reservation = reservationOf(actor);
    const previous = actor.workReturn;
    actor.workReturn = {
      roomId: this.state.roomId, at: this.time + WORK_RETURN_DELAY,
      itemId: reservation?.item.id ?? previous?.itemId, slotIndex: reservation?.slot.slotIndex ?? previous?.slotIndex,
      task: actor.activity,
    };
  }
  clearPushedPlan(actor) {
    if (actor.seat) this.finishSeatExit(actor, actor.seat);
    actor.seat = actor.pendingSeat = actor.waitPoint = actor.walkGoal = actor.routeProgress = null;
    actor.walkTarget = actor.walkDoor = actor.walkYield = actor.avoidDetour = null;
    actor.nudgeYield = actor.aiPushContact = actor.social = null;
    actor.actionTimer = 0;
    actor.route = [];
    actor.leisureWalking = actor.musicListening = false;
    actor.crowdRetry = null;
    actor.nextAction = Math.max(actor.nextAction, this.time + LEISURE_BREAK);
  }
  pushWalkingIntent(actor) {
    const activity = actor.activity.type;
    if (actor.seat || actor.transition || actor.dash || actor.nudgeYield ||
        actor.intimacy || actor.actionTimer > 0 || this.isUserIntimacyActive(actor) ||
        waitForUser(activity) || actor.workReturn || actor.walkYield || actor.walkDoor ||
        !(actor.leisureWalking || actor.pendingSeat || actor.waitPoint || working(activity))) return null;
    const target = actor.route[0];
    if (!target || !clearSegment(actor, target, actor.radius, FLOOR, this.boxes)) return null;
    return unit(target.x - actor.x, target.y - actor.y);
  }
  stepPushContest(actor, intent, dir, dt) {
    this.contestContacts.add(actor);
    let contest = actor.pushContest;
    if (!contest || aligned(contest.dir, dir) < .995 || aligned(contest.intent, intent) < .995) {
      actor.pushContest = contest = { dir, intent, elapsed: 0 };
    }
    contest.elapsed += dt;
    if (this.context.motion && !contest.replied && contest.elapsed >= (contest.sparkAt ?? .16)) {
      contest.sparkAt = contest.elapsed + .31;
      const p = this.player;
      this.effects.spawnInteraction('spark', (actor.x + p.x) / 2, (actor.y + p.y) / 2 - 55,
        { actor, direction: dir.x || 1 });
    }
    if (contest.elapsed <= PUSH_CONTEST_SECONDS + 1e-8 || this.time < (contest.retryAt || 0)) return;
    const personality = personalityOf(actor);
    const yields = yieldsInContest.has(personality);
    if (!contest.replied) {
      contest.replied = true;
      this.startInteractionBeat(actor, yields ? 'contest_yield' : 'contest_hold', .84, { autonomous: false });
      this.pushFeedback(actor, 'contest');
      if (yields) actor.pushExpression = { outcome: 'playful', since: this.time, until: this.time + .3 };
    }
    if (!yields) return;
    const target = planSafeYield(actor, dir, FLOOR, this.boxes, this.actors);
    if (!target) {
      contest.retryAt = this.time + .25;
      return;
    }
    this.holdWorkReturn(actor);
    this.clearPushedPlan(actor);
    actor.nudgeYield = { target, speed: 125, remainingTime: .42, contest: true };
  }
  tryPlayerPush(next, delta, pace, dt) {
    const p = this.player;
    const dir = p.pushIntent;
    if (!dir || !manualGait(p) || isBeingPassed(p, this.actors)) return;
    const actors = this.playerMovementActors();
    const canPush = actor => actor !== p && !actor.transition && !actor.dash && !actor.nudgeYield?.contest &&
      actor.z <= 0 && actor.vz <= 0 && !isBeingPassed(actor, actors) &&
      (!actor.intimacy || canComfort(actor)) && actor.seat?.slot.pose !== 'sit';
    // A reverse-moving or wall-pinned player can still press a touching
    // companion. Only use the intent probe for contacts at the current body.
    const probe = pushContact(p, { x: p.x + dir.x * pace * dt, y: p.y + dir.y * pace * dt }, actors);
    const hit = probe?.t < 1e-6 ? probe : pushContact(p, next, actors);
    const normal = hit && unit(hit.actor.x - hit.point.x, hit.actor.y - hit.point.y);
    if (hit && normal && aligned(dir, normal) >= .35 && hit.actor.nudgeYield?.contest) {
      // Give a companion already stepping aside right of way. Steering
      // around them here can cut directly across their checked yield path.
      if (pushSegmentClear(p, p, hit.point, FLOOR, this.boxes, actors, { allowExit: true })) {
        this.pushProtected.add(p);
        return hit.point;
      }
    }
    if (hit && normal && aligned(dir, normal) >= .35 && canPush(hit.actor)) {
      const first = hit.actor;
      const narrowComfort = canComfort(first) && !hasOpenYieldSpace(first, first.radius, FLOOR, this.boxes);
      if (!canComfort(first) || narrowComfort) {
        const plan = planHardPush(p, hit, dir, pace * (narrowComfort ? .46 : 1), dt, FLOOR, this.boxes,
          actors, actor => !narrowComfort && canPush(actor) && !actor.intimacy, actor => this.pushWalkingIntent(actor));
        p.manualDetour = null;
        if (plan.contacts.length) {
          p.pushContactDirection = dir;
          this.pushProtected.add(p);
        }
        const contesting = plan.contacts.some(actor => {
          const intent = plan.intents.get(actor);
          return intent && aligned(intent, dir) < -.5;
        });
        if (contesting) p.pushPose = 'brace';
        const moves = new Map(plan.moves);
        for (const [index, actor] of plan.contacts.entries()) {
          this.pushProtected.add(actor);
          const point = moves.get(actor) ?? actor;
          const intent = plan.intents.get(actor);
          const opposing = intent && aligned(intent, dir) < -.5;
          const active = intent && (opposing || aligned(intent, dir) > .05);
          const animate = !actor.intimacy && !this.isUserIntimacyActive(actor) && !actor.seat;
          if (!intent) {
            this.holdWorkReturn(actor);
            if (point !== actor && distance(point, actor) > .01 && !actor.intimacy &&
                !(actor.actionTimer > 0) && !this.isUserIntimacyActive(actor)) this.clearPushedPlan(actor);
          }
          if (animate) actor.pushPose = opposing ? 'brace' : active ? null : 'slide';
          const moved = commitPushedCompanion(actor, point, dt, animate && active ? intent : null);
          // State changes also zero actionTimer. Preserve active interactions.
          if (animate && !(actor.actionTimer > 0)) setEntityState(actor, active ? 'move' : 'idle');
          else if (actor.actionTimer > 0) actor.actionTimer = Math.max(0, actor.actionTimer - dt);
          this.notePlayerPush(actor, moved, index, opposing);
          if (opposing) this.stepPushContest(actor, intent, dir, dt);
        }
        return plan.next;
      }
    }
    if (this.companions.some(actor => actor.seat?.slot.pose === 'sit')) return this.trySeatPush(next, delta, dir, dt);
  }
  notePlayerPush(actor, moved, index, opposing = false) {
    if (actor.intimacy) return;
    this.playerPushContacts.add(actor);
    if (!actor.playerPush) {
      actor.pushStreak = this.time - (actor.lastPlayerPush ?? -Infinity) < 8 ? actor.pushStreak + 1 : 1;
      actor.playerPush = { distance: 0, since: this.time, reportAt: this.time + PUSH_ACCOUNTING_INTERVAL };
    }
    actor.lastPlayerPush = this.time;
    actor.playerPush.distance += moved;
    if (this.context.motion && moved > .15 && actor.pushPose === 'slide' && this.time >= (actor.pushDustAt ?? 0)) {
      actor.pushDustAt = this.time + .21;
      this.effects.spawnInteraction('slide', actor.x, actor.y, { actor });
    }
    if (opposing) return;
    const playful = actor.pushStreak >= 3 || this.time - actor.playerPush.since >= 3.2;
    const outcome = moved > .01 ? playful ? 'playful' : 'moving' : 'blocked';
    if (index && this.time - actor.playerPush.since < .9) {
      if (!actor.pushExpression && !this.isUserIntimacyActive(actor)) {
        actor.pushExpression = { outcome, since: this.time, until: this.time + .3 };
      }
      return;
    }
    this.pushFeedback(actor, outcome);
  }
  trySeatPush(next, delta, direction, dt) {
    const player = this.player;
    const end = { x: player.x + delta.x, y: player.y + delta.y };
    if (aligned(delta, direction) <= 0) return;
    let blocking = null;
    for (const box of this.boxes) {
      if (!box.item || clearSegment(player, end, player.radius, FLOOR, [box])) continue;
      let low = 0, high = 1;
      for (let i = 0; i < 9; i++) {
        const mid = (low + high) / 2;
        const point = { x: player.x + delta.x * mid, y: player.y + delta.y * mid };
        if (clearSegment(player, point, player.radius, FLOOR, [box])) low = mid;
        else high = mid;
      }
      if (!blocking || low < blocking.fraction) blocking = { item: box.item, fraction: low };
    }
    const old = this.seatPush;
    const candidates = [];
    for (const actor of this.companions) {
      const reservation = actor.seat;
      if (reservation?.slot.pose !== 'sit' || !reservation.slot.exit || actor.transition || actor.intimacy ||
          waitForUser(actor.activity.type)) continue;
      const { slot, item } = reservation;
      const normal = unit(actor.x - player.x, actor.y - player.y);
      const direct = normal && aligned(normal, direction) >= .35 &&
        distance(actor, end) <= player.radius + actor.radius + 2 &&
        clearSegment(player, actor, 0, FLOOR, this.boxes.filter(box => box.item !== item));
      const outward = unit(slot.exit.x - slot.seat.x, slot.exit.y - slot.seat.y);
      const fromExit = distance(player, slot.exit);
      if (!direct && (blocking?.item !== item || !outward || aligned(outward, direction) > -.2 || fromExit > 106)) continue;
      const score = (direct ? distance(player, actor) : fromExit + 14) -
        (old?.actor === actor && old.reservation === reservation ? 18 : 0);
      const hit = direct && pushContact(player, next, [actor], () => true);
      const stop = hit && groundMotionClear(player, hit.point, this.actors, { from: player.previous }) && hit.point;
      candidates.push({ actor, reservation, score, stop });
    }
    candidates.sort((a, b) => a.score - b.score || compareCompanions(a.actor, b.actor));
    const target = candidates[0];
    if (!target) return;
    const stop = target.stop || undefined;
    const continuous = old?.actor === target.actor && old.reservation === target.reservation && aligned(old.direction, direction) >= .65;
    const contact = this.seatPush = { ...target, direction, touched: true, time: (continuous ? old.time : 0) + dt };
    const { actor, reservation } = target;
    this.pushProtected.add(actor);
    const work = working(actor.activity.type);
    if (contact.time + 1e-8 < PUSH_SEAT_SECONDS) {
      if (contact.time >= .08) this.pushFeedback(actor, work ? 'workSeated' : 'seated');
      return stop;
    }
    const landing = this.pushSeatLanding(actor, reservation, direction);
    if (!landing) {
      this.pushFeedback(actor, 'blocked');
      return stop;
    }
    this.holdWorkReturn(actor);
    this.beginSeatTransition(actor, reservation, false, landing);
    this.pushFeedback(actor, work ? 'workLift' : 'lift');
    this.seatPush = null;
    return stop;
  }
  seatExitGeometry(actor, reservation) {
    const box = this.boxes.find(row => row.item === reservation.item);
    const embedded = Boolean(box && circleHitsBox(reservation.slot.seat, actor.radius, box));
    return { embedded, boxes: embedded ? this.boxes.filter(row => row !== box) : this.boxes };
  }
  seatExitClear(actor, reservation, to, others, geometry = this.seatExitGeometry(actor, reservation)) {
    return isWalkable(to, actor.radius, FLOOR, this.boxes) &&
      (!geometry.embedded || clearSeatHop({ entry: actor, seat: actor, exit: to }, actor.radius, geometry.boxes)) &&
      pushSegmentClear(actor, actor, to, FLOOR, geometry.boxes, others, { seatExit: geometry.embedded });
  }
  pushSeatLanding(actor, reservation, direction) {
    const { slot } = reservation;
    const player = this.player;
    const others = this.actors.filter(other => other !== actor);
    const geometry = this.seatExitGeometry(actor, reservation);
    const outward = unit(slot.exit.x - slot.seat.x, slot.exit.y - slot.seat.y);
    const aim = direction || outward || { x: 0, y: 1 };
    if (!direction && this.seatExitClear(actor, reservation, slot.exit, others, geometry)) return slot.exit;

    // Failed probes are reusable only with the identical local floor and actor occupancy.
    const nearby = others.filter(other => distance(actor, other) < 280 ||
      other.dash || reservationOf(other) || other === player);
    const signature = JSON.stringify([aim, actor.x, actor.y, ...nearby.map(other => [
      other.id, other.x, other.y, other.previous?.x, other.previous?.y, other.seat?.slot.pose,
      reservationOf(other)?.slot.entry, reservationOf(other)?.slot.exit, other.transition?.to,
      other.dash?.remaining, other.dash?.passage?.path,
    ])]);
    const failure = actor.blockedSeatExit;
    if (failure?.reservation === reservation && failure.boxes === this.boxes &&
        failure.signature === signature && failure.until > this.time) return;

    const origin = geometry.embedded ? slot.exit : actor;
    const choices = [slot.exit];
    const bearing = Math.atan2(aim.y, aim.x);
    const ranges = geometry.embedded ? [25, 44, 64, 86, 112, 140, 168] : [24, 37, 52, 74];
    for (const range of ranges) {
      for (const angle of [0, -22.5, 22.5, -45, 45, -67.5, 67.5, -90, 90, -112.5, 112.5, -135, 135, -157.5, 157.5, 180]) {
        const theta = bearing + angle * Math.PI / 180;
        choices.push({ x: origin.x + range * Math.cos(theta), y: origin.y + range * Math.sin(theta) });
      }
    }
    let best = null;
    for (const to of choices) {
      const offset = { x: to.x - actor.x, y: to.y - actor.y };
      if (distance(actor, to) < 8 || (geometry.embedded && outward && aligned(offset, outward) < 0) ||
          !this.seatExitClear(actor, reservation, to, others, geometry)) continue;
      const ahead = { x: to.x + aim.x * 30, y: to.y + aim.y * 30 };
      const canFollow = direction && clearSegment(to, ahead, actor.radius, FLOOR, this.boxes) &&
        clearSegment(player, to, 2, FLOOR, this.boxes);
      const clearance = Math.min(55, ...others.map(other => distance(other, to) - other.radius),
        ...this.boxes.map(box => Math.hypot(Math.max(0, box.left - to.x, to.x - box.right),
          Math.max(0, box.top - to.y, to.y - box.bottom))));
      const forward = aligned(offset, aim);
      const score = (canFollow && forward > 8 ? 65 : 0) + clearance * .55 -
        distance(origin, to) * .45 + (geometry.embedded ? 0 : forward * .3);
      if (!best || score > best.score) best = { to, score };
    }
    actor.blockedSeatExit = best ? null : { reservation, boxes: this.boxes, signature, until: this.time + .25 };
    return best?.to;
  }
  leaveSeatForAttention(actor) {
    if (actor.transition && !actor.transition.entering) return;
    const reservation = actor.seat || actor.transition?.reservation;
    if (!reservation) return;
    if (reservation.slot.pose !== 'sit' && !actor.transition) {
      this.clearPushedPlan(actor);
      setEntityState(actor, 'idle');
      return;
    }
    const landing = this.pushSeatLanding(actor, reservation);
    if (landing) {
      const duration = Math.max(.22, distance(actor, landing) / 405);
      this.beginSeatTransition(actor, reservation, false, landing, duration);
    }
  }
  detectCompanionNudges(dt, companions, actors) {
    if (this.state.mode !== 'roam') return;
    for (const pusher of companions) {
      if ((this.context.ambiance?.() ?? this.ambiance) === 'quiet' && !working(pusher.activity.type)) {
        pusher.aiPushContact = null;
        continue;
      }
      const hasGoal = working(pusher.activity.type) || !!pusher.pendingSeat || !!pusher.waitPoint || !!pusher.leisureWalking;
      const canPush = !this.handTrain.has(pusher) && !this.pushProtected?.has(pusher) && hasGoal && pusher.route.length > 0 && pusher.walkHeading && !pusher.seat && !pusher.transition &&
        !pusher.dash && !pusher.nudgeYield && !pusher.intimacy && !pusher.walkDoor && !pusher.walkYield &&
        !isBeingPassed(pusher, actors) && !(pusher.actionTimer > 0);
      if (!canPush) { pusher.aiPushContact = null; continue; }
      const dir = pusher.walkHeading;
      const pusherPriority = working(pusher.activity.type) ? 2 : 1;
      let target = null, nearest = Infinity;
      for (const candidate of actors) {
        if (candidate === pusher || this.handTrain.same(pusher, candidate)) continue;
        const d = distance(pusher, candidate);
        if (d <= 0 || d > pusher.radius + candidate.radius + 5.5) continue;
        const alignment = ((candidate.x - pusher.x) * dir.x + (candidate.y - pusher.y) * dir.y) / d;
        if (alignment < .45) continue;
        if (d < nearest) { target = candidate; nearest = d; }
      }
      if (!target || this.pushProtected?.has(target) || target.nudgeYield || this.time < (target.aiNudgeCooldownUntil || 0)) {
        pusher.aiPushContact = null;
        continue;
      }
      let yieldable = false;
      if (target === this.player) {
        yieldable = this.canPlayerYield(actors);
      } else {
        const freeIdle = target.activity.type === 'idle' && !target.seat && !target.pendingSeat && !target.transition &&
          !target.intimacy && !target.dash && !target.walkYield && !target.walkDoor && target.state !== 'happy' &&
          !(target.social?.until > this.time) && !isBeingPassed(target, actors);
        yieldable = freeIdle && (!target.route.length || (pusherPriority > 1 && !!target.leisureWalking));
      }
      if (!yieldable) { pusher.aiPushContact = null; continue; }
      if (pusher.aiPushContact?.target === target) pusher.aiPushContact.time += dt;
      else pusher.aiPushContact = { target, time: dt };
      if (pusher.aiPushContact.time < .1) continue;
      pusher.aiPushContact = null;
      const lateral = (target.y - pusher.y) * dir.x - (target.x - pusher.x) * dir.y;
      const side = Math.sign(lateral) || 1;
      const landing = planSafeYield(target, dir, FLOOR, this.boxes, actors, side);
      if (!landing) {
        target.aiNudgeCooldownUntil = this.time + 1.2;
        continue;
      }
      if (target !== this.player && target.route.length) {
        target.route = [];
        target.leisureWalking = false;
        target.routeProgress = null;
      }
      target.nudgeYield = {
        target: landing, speed: 125, remainingTime: .42,
        from: { x: target.x, y: target.y }, byCompanion: pusher, playful: false,
      };
      target.aiNudgeCooldownUntil = this.time + (target === this.player ? 2.5 : 2.2);
      if (this.profile.autonomous && !companionBusy(this, pusher) && !this.context.greetingBlocked?.() &&
          this.time >= this.passByAt && !this.context.intimacyBlocked?.() && !(pusher.reaction?.until > this.time)) {
        this.passByAt = this.time + this.profile.passBy;
        pusher.reaction = { ...this.showBubble(pusher, 'nudge', { text: '借过～', duration: 1.2, tone: 'soft' }), autonomous: true };
        this.context.voice?.(pusher, 'nudge', 'ambient');
      }
    }
  }
  stepNudgeYield(actor, dt) {
    const move = actor.nudgeYield;
    if (!move) return false;
    const actors = this.actors;
    const idle = move.contest
      ? !waitForUser(actor.activity.type) && !reservationOf(actor) && !actor.dash && !actor.intimacy &&
        !isBeingPassed(actor, actors)
      : canYield(actor, actors, this.time);
    const d = distance(actor, move.target);
    const fraction = d ? Math.min(1, move.speed * Math.min(dt, move.remainingTime) / d) : 1;
    const next = { x: actor.x + (move.target.x - actor.x) * fraction,
      y: actor.y + (move.target.y - actor.y) * fraction };
    const segmentClear = move.leisureExit ? pushSegmentClear : safeYieldSegmentClear;
    const clear = idle && segmentClear(actor, actor.previous ?? actor, next, FLOOR, this.boxes, actors);
    if (clear) {
      const dx = next.x - actor.x;
      const dy = next.y - actor.y;
      const stepMoved = Math.hypot(dx, dy);
      actor.vx = dx / dt;
      actor.vy = dy / dt;
      Object.assign(actor, next);
      if (stepMoved > .01) {
        actor.walkPhase += stepMoved * Math.PI / (actor.gaitStride ?? 72);
        actor.moveBlend = Math.min(1, (actor.moveBlend || 0) + dt * 8);
      }
      move.remainingTime -= dt;
      setEntityState(actor, 'move');
      if (move.remainingTime > 0) {
        if (fraction < 1) return true;
        if (move.route?.length) {
          move.target = move.route.shift();
          faceTarget(actor, move.target);
          return true;
        }
      }
    }
    actor.nudgeYield = null;
    actor.vx = actor.vy = 0;
    if (idle) {
      setEntityState(actor, 'idle');
      const pusher = move.byCompanion;
      const pairCrowded = pusher && distance(actor, pusher) < 75 && this.actors.every(other =>
        other === actor || other === pusher || (distance(actor, other) >= 75 && distance(pusher, other) >= 75));
      if (pairCrowded) {
        actor.route = this.moveAwayFromCrowd(actor);
        actor.leisureWalking = actor.route.length > 0;
        if (actor.leisureWalking) actor.nextAction = Math.max(actor.nextAction, this.time + 1);
      }
    }
    return idle;
  }
  updateActivity(actor) {
    const liveType = taskType(actor.status);
    const type = working(liveType) || waitForUser(liveType) ? liveType : 'idle';
    const current = actor.activity;
    const parentChatId = type === 'idle' ? null : actor.status.parentChatId || actor.status.chatId;
    const linkedParent = parentChatId && parentChatId === current.parentChatId;
    const runId = type === 'idle' ? null : actor.status.runId || (linkedParent ? current.runId : null);
    const key = type === 'idle' ? null : actor.status.teamKey || runId || parentChatId || actor.id;
    if (type === current.type && key === current.key && runId === (current.runId ?? null)) { actor.activitySeen = this.time; return; }
    // A brief gap between workflow and desk updates should not vacate a useful seat.
    if (type === 'idle' && working(current.type) && !actor.workReturn && this.time - actor.activitySeen < .75) return;
    const sameTask = (!runId || !current.runId || runId === current.runId) && (key === current.key || (linkedParent && (!runId || !current.runId || runId === current.runId))) &&
      working(type) && working(current.type);
    if (actor.transition?.intimacyOwned && !waitForUser(type)) return;
    if (actor.workReturn && !working(type)) actor.workReturn = null;
    const reservation = reservationOf(actor);
    const kind = reservation?.item.kind;
    const keepSeat = working(type) && type !== 'queued' &&
      ((type === 'editingFiles' ? editingKinds : workKinds).includes(kind) || (type === 'running' && meetingKinds.includes(kind)));
    if (!keepSeat && !actor.transition?.pushExit) {
      if (actor.pendingSeat) cancelDash(actor);
      if (waitForUser(type)) {
        actor.pendingSeat = null;
        actor.nudgeYield = null;
        this.leaveSeatForAttention(actor);
      } else this.stand(actor);
      actor.waitPoint = null;
      actor.route = [];
      actor.leisureWalking = false;
      actor.routeProgress = null;
    }
    if (!sameTask) actor.workDashUsed = false;
    actor.musicListening = false;
    actor.activity = { type, key, parentChatId, runId };
    if (type !== 'idle') {
      this.roomBond?.interrupt(actor);
      actor.crowdRetry = null;
    }
    if(working(type)&&!working(current.type))actor.workStartedAt=this.time;
    if (working(current.type) && type==='idle' && this.time-actor.workStartedAt>=60) actor.afterWorkUntil=this.time+8;
    actor.activitySeen = this.time;
    actor.planAt = this.time;
    if (working(type)) actor.vacatedExit = null;
    if (type === 'idle') {
      const completion = actor.pendingWorkDone;
      const levelUp = actor.pendingLevelUp;
      actor.pendingWorkDone = actor.pendingLevelUp = null;
      actor.nextAction = this.time + LEISURE_BREAK;
      if (working(current.type)) {
        const matches = record => record && record.roomId === this.state.roomId &&
          record.epoch === this.context.feedbackEpoch?.();
        const completedChat = matches(completion) && (!current.runId || current.runId === completion.runId) &&
          current.parentChatId === completion.chatId;
        const leveled = matches(levelUp) && current.runId === levelUp.runId;
        if (leveled) this.showCompletionFeedback(actor, 'levelUp', { allowHighFive: completedChat });
        else if (completedChat) this.showCompletionFeedback(actor, completion.action);
      }
    } else if (!sameTask) actor.pendingWorkDone = actor.pendingLevelUp = null;
  }
  receiveLevelUp(actor, runId) {
    const epoch = this.context.feedbackEpoch?.();
    if (epoch == null || waitForUser(actor.status?.status)) return;
    if (!runId) this.showCompletionFeedback(actor, 'levelUp');
    else if (working(actor.activity.type) && actor.activity.runId === runId) {
      actor.pendingLevelUp = { runId, roomId: this.state.roomId, epoch };
    }
  }
  receiveWorkCompletion(actor, { roomId, chatId, runId, bondUpdate, busy }, epoch) {
    const { companionId } = actor.resident;
    // A newer idle snapshot cannot make a completion issued during other work eligible for feedback.
    if (roomId !== this.state.roomId || epoch !== this.context.feedbackEpoch?.() || waitForUser(actor.status?.status) ||
        busy?.busyCompanionIds?.includes(companionId) || this.state.busyCompanionIds?.has(companionId)) return;
    const leveled = bondUpdate?.leveledUp && bondUpdate.roomId === roomId &&
      bondUpdate.companionId === companionId && bondUpdate.completionChatId === chatId && bondUpdate.completionRunId === runId;
    const action = leveled ? 'levelUp' : 'workDone';
    const current = actor.activity;
    if (current.type === 'idle') this.showCompletionFeedback(actor, action, { allowHighFive: true });
    else if (working(current.type) && current.parentChatId === chatId && (!current.runId || current.runId === runId)) {
      actor.pendingWorkDone = { roomId, chatId, runId, epoch, action };
    }
  }
  showCompletionFeedback(actor, action, { allowHighFive = action === 'workDone' } = {}) {
    if (!this.profile.autonomous || this.context.feedbackEpoch?.() == null ||
        actor.activity.type !== 'idle' || companionBusy(this, actor) || waitForUser(actor.status?.status)) return;
    if (allowHighFive && this.roomBond?.startHighFive(actor, action)) return;
    this.startInteractionBeat(actor, action, 1.22, { autonomous: true });
    this.bondBubble(actor, action);
    if (action === 'levelUp') {
      this.bondHearts(actor, true);
      this.context.effectSound?.('levelUpChime', { source:'ambiance', actor });
      this.context.voice?.(actor, action, 'interaction', undefined, undefined, { delay: .48 });
    }
  }
  assignTeamStations(companions = this.companions) {
    const groups = new Map();
    for (const actor of companions) {
      if (actor.activity.type !== 'running') continue;
      const { key } = actor.activity;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(actor);
    }
    for (const [key] of this.teamStations) if (!groups.has(key)) this.teamStations.delete(key);
    for (const [key, team] of groups) {
      if (team.length < 2) { this.teamStations.delete(key); continue; }
      const limit = Math.min(team.length, 4);
      const station = this.teamStations.get(key);
      if (station && this.furniture.includes(station) && furnitureDefinition(station.kind).slots.length >= limit) continue;
      const candidates = this.furniture.filter(item => meetingKinds.includes(item.kind))
        .map(item => {
          const occupied = this.actors.filter(actor => !team.includes(actor) && reservationOf(actor)?.item === item).length;
          const capacity = furnitureDefinition(item.kind).slots.length - occupied;
          const travel = team.reduce((sum, actor) => sum + distance(actor, item), 0);
          return { item, capacity, travel };
        }).filter(row => row.capacity > 0);
      candidates.sort((a, b) => Math.min(b.capacity, limit) - Math.min(a.capacity, limit) ||
        (a.item.kind === (limit > 2 ? 'collab-roundtable' : 'collab-whiteboard') ? -1 : 0) -
        (b.item.kind === (limit > 2 ? 'collab-roundtable' : 'collab-whiteboard') ? -1 : 0) ||
        a.travel - b.travel);
      if (candidates.length) this.teamStations.set(key, candidates[0].item);
    }
  }
  nearbyFixtures(actor, kinds) {
    return kinds.flatMap(kind => this.furniture.filter(item => item.kind === kind)
      .sort((a, b) => distance(a, actor) - distance(b, actor)));
  }
  socialClearance(actor) {
    const points = this.actors.filter(other => other !== actor).flatMap(other =>
      [other, other.route?.at(-1), other.waitPoint, reservationOf(other)?.slot.seat].filter(Boolean));
    return point => points.reduce((gap, other) => Math.min(gap, distance(point, other)), Infinity);
  }
  reservedSpeakerSpots(actor) {
    return this.actors.flatMap(other => {
      const reservation = reservationOf(other);
      return other !== actor && reservation?.item.kind === 'music-speaker' ? [reservation.slot.entry] : [];
    });
  }
  swayingSpots(actor) {
    if (!this.roomBond?.listening.size) return [];
    return [...this.roomBond.listening.keys()].filter(other =>
      other !== actor && this.roomBond.musicPhase(other) != null);
  }
  speakerStandingClear(actor, point, spots = this.reservedSpeakerSpots(actor)) {
    return spots.every(spot => distance(point, spot) >= 75);
  }
  speakerRouteBoxes(actor, spots = this.reservedSpeakerSpots(actor)) {
    if (!spots.length) return this.boxes;
    const blocks = spots.map(({ x, y }) => ({ left: x - 18, right: x + 18, top: y - 18, bottom: y + 18 }));
    // A walker already inside the approach can leave it with swept collision checks.
    return [...this.boxes, ...blocks.filter(box => !circleHitsBox(actor, actor.radius, box))];
  }
  leisureWalk(actor) {
    if (this.leisureRegions?.boxes !== this.boxes) {
      const grid = this.leisureRegions ? this.companionSpawnCandidates() : this.spawnCandidates ??= this.companionSpawnCandidates();
      const regions = Array.from({ length: 9 }, () => []);
      for (const point of grid.clear) {
        if (!hasOpenYieldSpace(point, COMPANION_RADIUS, FLOOR, this.boxes)) continue;
        const col = point.x < 465 ? 0 : point.x < 915 ? 1 : 2;
        const row = point.y < 475 ? 0 : point.y < 620 ? 1 : 2;
        regions[row * 3 + col].push(point);
      }
      this.leisureRegions = { boxes: this.boxes, regions };
    }
    const spots = [...this.reservedSpeakerSpots(actor), ...this.swayingSpots(actor)];
    const boxes = this.speakerRouteBoxes(actor, spots);
    const farEnough = point => distance(actor, point) >= LEISURE_WALK_DISTANCE && this.speakerStandingClear(actor, point, spots) &&
      (!actor.vacatedExit || distance(actor.vacatedExit, point) >= LEISURE_WALK_DISTANCE);
    const clearance = this.socialClearance(actor);
    const regions = shuffle(this.leisureRegions.regions.map(points =>
      points.filter(farEnough).map(point => ({ point, gap: clearance(point), order: Math.random() }))
        .sort((a, b) => a.order - b.order)));
    const tried = new Set();
    for (const spacing of [114, 88, 68, 44]) {
      for (const rows of regions) {
        const pick = rows.find(row => row.gap >= spacing && !tried.has(row.point));
        if (!pick) continue;
        tried.add(pick.point);
        const route = findPath(actor, pick.point, actor.radius, FLOOR, boxes);
        const end = route.at(-1);
        if (end && farEnough(end) && clearance(end) >= spacing) return route;
        if (tried.size >= 6) return [];
      }
    }
    return [];
  }
  waitNear(actor, station) {
    if (actor.waitPoint) return;
    const center = station || { x: 820, y: 621 };
    const clearance = this.socialClearance(actor);
    const candidates = [86, 116, 151, 184, 222, 264].flatMap(range =>
      [[0, 1], [-1, .6], [1, .6], [-1, 0], [1, 0], [-1, -.7], [1, -.7]].map(([dx, dy]) =>
        ({ x: center.x + dx * range, y: center.y + dy * range })))
      .filter(point => isWalkable(point, actor.radius, FLOOR, this.boxes))
      .map(point => ({ point, gap: clearance(point) }));
    const tried = new Set();
    for (const spacing of [105, 85, 64, 42]) {
      for (const { point, gap } of candidates) {
        if (gap < spacing || tried.has(point)) continue;
        tried.add(point);
        const route = findPath(actor, point, actor.radius, FLOOR, this.boxes);
        if (route.length && distance(route.at(-1), point) <= .001) {
          actor.waitPoint = point;
          actor.route = route;
          return;
        }
        if (tried.size >= 6) return;
      }
    }
  }
  stepCompanion(actor, dt) {
    if (actor.intimacy?.name === 'beckon' && actor.intimacy.sofa &&
        (this.player.seat?.item !== actor.intimacy.sofa || this.player.transition ||
          actor.intimacy.until <= this.time || companionBusy(this, actor))) {
      if (actor.transition?.entering && actor.transition.reservation === actor.intimacy.pendingSeat) this.stand(actor, { checked: true });
      cancelIntimacy(actor);
    }
    if (actor.intimacy && interruptsIntimacy(this, actor)) {
      if (actor.intimacy.name === 'beckon' && actor.transition?.entering &&
          actor.transition.reservation === actor.intimacy.pendingSeat) this.stand(actor, { checked: true });
      cancelIntimacy(actor);
    }
    if (this.pushProtected?.has(actor)) {
      if (actor.transition?.pushExit) this.stepSeat(actor, dt);
      else if (actor.intimacy?.until <= this.time) cancelIntimacy(actor);
      return;
    }
    if (isBeingPassed(actor, this.actors)) return;
    if ((actor.intimacy || actor.transition?.intimacyOwned) && actor.transition && this.stepSeat(actor, dt)) return;
    if (stepIntimacy(this, actor, dt) || this.stepNudgeYield(actor, dt)) return;
    if (this.roomBond?.stepOwned(actor, dt, COMPANION_SPEED)) return;
    const { type, key } = actor.activity;
    const dash = actor.dash;
    if (dash?.followingWorkRoute && !actor.pendingSeat) cancelDash(actor);
    if (actor.dash) return;
    if (waitForUser(type)) {
      this.leaveSeatForAttention(actor);
      if (this.stepSeat(actor, dt)) return;
      if (Math.abs(this.player.x - actor.x) > 18) actor.facing = Math.sign(this.player.x - actor.x);
      return;
    }
    if (actor.teaseHoldUntil > this.time) {
      this.stepSeat(actor, dt);
      return;
    }
    if (actor.actionTimer > 0) {
      actor.actionTimer = Math.max(0, actor.actionTimer - dt);
      if (!actor.actionTimer && actor.social) this.endSocial(actor, true);
      return;
    }
    if (actor.visit && this.stepVisit(actor, dt)) return;
    if (actor.state === 'happy') setEntityState(actor, 'idle');
    if (this.stepSeat(actor, dt)) return;
    const teamStation = type === 'running' ? this.teamStations.get(key) : null;
    const reservation = reservationOf(actor);
    if (teamStation && reservation && reservation.item !== teamStation) this.stand(actor);
    if (actor.transition) return;
    const busy = working(type);
    const workReturn = actor.workReturn;
    if (workReturn && this.time < workReturn.at) {
      actor.vx = actor.vy = 0;
      setEntityState(actor, 'idle');
      return;
    }
    if (busy && this.time >= actor.planAt && !actor.pendingSeat && !actor.seat) {
      const kinds = type === 'editingFiles' ? editingKinds : [...meetingKinds, ...workKinds];
      const previous = workReturn?.task;
      const preference = workReturn?.roomId === this.state.roomId && previous?.key === key &&
        previous?.runId === actor.activity.runId ? workReturn.itemId : null;
      const candidates = this.nearbyFixtures(actor, kinds);
      candidates.sort((a, b) => Number(b === teamStation) - Number(a === teamStation) ||
        Number(b.id === preference) - Number(a.id === preference) ||
        Number(a.kind === 'collab-tex-screen') - Number(b.kind === 'collab-tex-screen'));
      const assigned = type !== 'queued' && candidates.some(item => this.requestSeat(actor, item,
        { preferredSlot: item.id === preference ? workReturn.slotIndex : undefined }));
      if (!assigned) this.waitNear(actor, candidates[0]);
      if (workReturn) {
        actor.workReturn = null;
        this.pushProtected?.add(actor);
        if (assigned) this.pushFeedback(actor, 'return', { sound: false });
        actor.planAt = this.time + 1.25;
        return;
      }
      actor.planAt = this.time + 1.25;
    }
    if (!busy && !reservation && !actor.route.length && actor.crowdRetry?.at <= this.time) {
      this.clearLeisureCrowding(actor, actor.crowdRetry.remaining - 1);
    }
    if (!busy && !actor.crowdRetry && this.time >= actor.nextAction) {
      this.stand(actor);
      if (reservation) return;
      actor.nextAction = this.time + ambianceDelay(this.profile.leisure);
      const listening = this.ambiance === 'daily' && this.context.musicPlaying?.() && Math.random() < .62;
      const start = Math.floor(Math.random() * leisureKinds.length);
      const kinds = [...leisureKinds.slice(start), ...leisureKinds.slice(0, start)];
      if (this.ambiance === 'lively') {
        kinds.unshift(...(this.context.musicPlaying?.() ? ['music-speaker', 'lounge-sofa'] : ['lounge-sofa', 'music-speaker']));
      } else if (this.ambiance === 'quiet' && this.context.musicPlaying?.()) kinds.push('music-speaker');
      else if (listening) kinds.unshift('music-speaker');
      const found = Math.random() < this.profile.seatChance && this.requestLeisureSeat(actor, kinds);
      actor.musicListening = found && actor.pendingSeat.item.kind === 'music-speaker';
      actor.leisureWalking = false;
      if (!found) {
        actor.route = this.leisureWalk(actor);
        actor.leisureWalking = actor.route.length > 0;
      }
    }
    if (actor.seat) {
      if (this.companionMood(actor) === 'idle' && this.context.motion && actor.musicListening && actor.seat.item.kind === 'music-speaker' &&
          this.context.musicPlaying() && this.time >= (actor.musicNoteAt || 0)) {
        this.effects.spawnListeningNote(actor);
        actor.musicNoteAt = this.time + 1.7 + Math.random() * .8;
      }
      return;
    }
    if (type === 'running' || type === 'editingFiles') {
      this.rushToWork(actor);
      if (actor.dash) return;
    }
    const moved = this.stepRoute(actor, busy ? WORK_SPEED : COMPANION_SPEED, dt);
    if (actor.vacatedExit && distance(actor, actor.vacatedExit) >= LEISURE_WALK_DISTANCE) actor.vacatedExit = null;
    if (!actor.transition) setEntityState(actor, moved > .12 ? 'move' : 'idle');
  }
  get profile() { return AMBIANCE_PROFILES[this.ambiance]; }
  clearPendingCompletionFeedback() {
    for (const actor of this.companions ?? []) actor.pendingWorkDone = actor.pendingLevelUp = null;
  }
  scheduleAutonomousActions() {
    const { autonomous, social } = this.profile;
    this.socialAt = autonomous ? this.time + social[0] : Infinity;
    this.intimacyAt = autonomous ? this.time : Infinity;
    for (const actor of this.companions) {
      scheduleCompanionIntimacy(this, actor);
      this.roomBond?.scheduleCompanion(actor);
    }
  }
  setAmbiance(mode) {
    if (!AMBIANCE_PROFILES[mode] || mode === this.ambiance) return;
    this.clearPendingCompletionFeedback();
    this.ambiance = mode;
    this.scheduleAutonomousActions();
    this.clearEnvironmentBubbles();
    if (mode === 'quiet') {
      finishLightChatShow(this);
      this.clearInteractionFeedback();
      this.entryGreetingUntil = 0;
      this.cancelSocial();
      for (const actor of this.companions) {
        if (actor.nudgeYield?.leisureExit) actor.nudgeYield = null;
        if (actor.reaction?.autonomous) actor.reaction = null;
      }
      this.cancelActiveIntimacy({ autonomousOnly: true });
      return;
    }
    if (mode !== 'lively') {
      for (const actor of this.companions) this.endVisit(actor);
      return;
    }
    this.companions.forEach((actor, index) => {
      if (this.socialAvailable(actor) && !reservationOf(actor) && !actor.vacatedExit &&
          !(actor.sitCooldownUntil > this.time) && ![...(actor.fixtureRestUntil?.values() ?? [])].some(until => until > this.time)) {
        actor.nextAction = Math.min(actor.nextAction, this.time + 1.5 + index * .48);
      }
    });
  }
  socialAvailable(actor, { allowYieldExit = false } = {}) {
    return !this.handTrain?.has(actor) && this.sofaWait?.actor !== actor && actor !== this.lightChatFocus && this.companions.includes(actor) && actor.activity?.type === 'idle' && !companionBusy(this, actor) && !waitForUser(actor.status?.status) &&
      !this.roomBond?.ownsCompanion(actor) && !this.pushProtected?.has(actor) && !actor.intimacy && !actor.pendingSeat && !actor.transition && !actor.dash &&
      !actor.walkDoor && (!actor.walkYield || allowYieldExit) && !actor.nudgeYield && !(actor.seat && actor.musicListening) &&
      !isBeingPassed(actor, this.actors) && !this.isUserIntimacyActive(actor);
  }
  endSocial(actor, naturally = false) {
    const social = actor.social;
    if (!social) return;
    actor.social = null;
    actor.actionTimer = 0;
    if (!reservationOf(actor) && !actor.route.length) {
      if (naturally && (social.route.length || distance(actor, this.player) >= 60) && this.clearLeisureCrowding(actor)) return;
      actor.route = naturally && actor.vacatedExit && social.route.length ? this.leisureWalk(actor) : social.route;
      actor.leisureWalking = naturally ? actor.route.length > 0 : social.walking;
    }
  }
  endVisit(actor) {
    const visit = actor.visit;
    if (!visit) return;
    actor.visit = null;
    if (!reservationOf(actor) && !actor.walkDoor && !actor.walkYield && !actor.nudgeYield) {
      actor.route = visit.route;
      actor.leisureWalking = visit.walking;
      actor.routeProgress = null;
    }
    actor.nextAction = Math.max(actor.nextAction, this.time + 2);
  }
  cancelSocial() {
    for (const actor of this.companions) {
      this.endSocial(actor);
      this.endVisit(actor);
    }
  }
  reconcileSocial() {
    if (!this.profile.autonomous || this.context.greetingBlocked?.() || this.context.intimacyBlocked?.()) {
      this.cancelSocial();
      return;
    }
    for (const actor of this.companions) {
      if (actor.nudgeYield?.leisureExit && companionBusy(this, actor)) actor.nudgeYield = null;
      if (actor.social && (!this.socialAvailable(actor) || !this.socialAvailable(actor.social.partner))) this.endSocial(actor);
      if (actor.visit && (!this.socialAvailable(actor) || !this.socialAvailable(actor.visit.target))) this.endVisit(actor);
    }
  }
  separateIdleCrowds(companions, dt) {
    const stationary = actor => !actor.transition && !actor.dash && Math.hypot(actor.vx, actor.vy) <= 4;
    for (const actor of companions) {
      if (!Number.isFinite(actor.nextAction) || !stationary(actor) || reservationOf(actor)) {
        actor.crowdSeconds = 0;
        continue;
      }
      // A leisure walker can otherwise keep yielding to an intimate actor who is
      // supposed to stay put. Find a swept-safe exit without moving that actor.
      const allowYieldExit = !!actor.walkYield && companions.some(other =>
        other !== actor && other.intimacy && stationary(other) && distance(actor, other) < 75);
      const available = this.socialAvailable(actor, { allowYieldExit }) && !actor.social && !actor.visit && !actor.actionTimer;
      const near = available && companions.some(other => other !== actor && other.activity?.type === 'idle' &&
        stationary(other) && distance(actor, other) < 75);
      actor.crowdSeconds = near ? (actor.crowdSeconds ?? 0) + dt : 0;
      if (actor.crowdSeconds < .65) continue;
      actor.crowdSeconds = .35;
      const [target, ...route] = this.moveAwayFromCrowd(actor, { seatExit: true });
      if (!target) {
        // Two occupied speaker seats can leave no swept-safe route for the walker.
        const listeners = companions.filter(other => other !== actor && other.seat?.item.kind === 'music-speaker' &&
          !other.transition && !other.intimacy && !companionBusy(this, other) && distance(actor, other) < 75);
        if (listeners.length > 1) {
          const listener = listeners.filter(other => !this.roomBond?.holdsListener(other))
            .sort((a, b) => a.nextAction - b.nextAction)[0];
          if (listener) listener.nextAction = this.time;
        }
        continue;
      }
      actor.route = [];
      actor.routeProgress = null;
      actor.crowdRetry = null;
      if (allowYieldExit) actor.walkYield = null;
      actor.leisureWalking = false;
      faceTarget(actor, target);
      actor.nudgeYield = { target, route, speed: 158, remainingTime: route.length ? 1.3 : .92, leisureExit: true };
    }
  }
  socialStandingClear(actor, target, point) {
    const range = distance(point, target);
    return range >= 86 && range <= this.profile.socialRadius &&
      clearSegment(point, target, 6, FLOOR, this.boxes) &&
      hasOpenYieldSpace(point, actor.radius, FLOOR, this.boxes) &&
      hasOpenYieldSpace(target, target.radius, FLOOR, this.boxes) &&
      this.actors.every(other => other === actor || other === target ||
        [other, other.route?.at(-1), other.waitPoint].filter(Boolean)
          .every(pos => distance(point, pos) >= 75 && distance(target, pos) >= 75)) &&
      this.actors.every(other => {
        const slot = reservationOf(other)?.slot;
        return !slot || [slot.entry, slot.exit].every(pos =>
          distance(point, pos) >= 44 && distance(target, pos) >= 44);
      });
  }
  startVisit(actor, target) {
    const clearance = this.socialClearance(actor);
    for (const radius of [102, 124]) {
      const angle = Math.atan2(actor.y - target.y, actor.x - target.x);
      for (const offset of [0, .65, -.65, 1.35, -1.35]) {
        const point = { x: target.x + Math.cos(angle + offset) * radius, y: target.y + Math.sin(angle + offset) * radius };
        if (clearance(point) < 88 || !isWalkable(point, actor.radius, FLOOR, this.boxes) ||
            !clearSegment(actor, point, actor.radius, FLOOR, this.boxes) || !this.socialStandingClear(actor, target, point)) continue;
        actor.visit = { target, route: actor.route, walking: actor.leisureWalking, until: this.time + 5 };
        actor.route = [point];
        actor.routeProgress = null;
        actor.leisureWalking = false;
        return true;
      }
    }
    return false;
  }
  stepVisit(actor, dt) {
    const { target, until } = actor.visit;
    if (this.time >= until || !this.socialAvailable(actor) || !this.socialAvailable(target) ||
        target.route.length || target.actionTimer || target.seat) {
      this.endVisit(actor);
      return false;
    }
    const moved = this.stepRoute(actor, COMPANION_SPEED, dt);
    if (actor.route.length) {
      setEntityState(actor, moved > .12 ? 'move' : 'idle');
      return true;
    }
    this.endVisit(actor);
    if (this.socialStandingClear(actor, target, actor)) this.startSocial(actor, target);
    return true;
  }
  startSocial(actor, neighbor) {
    if (!this.profile.autonomous || !this.socialAvailable(actor) || !this.socialAvailable(neighbor)) return false;
    for (const [a, b, symbol] of [[actor, neighbor, '…'], [neighbor, actor, '♡']]) {
      a.facing = Math.sign(b.x - a.x) || a.facing;
      const bubble = this.showBubble(a, 'social', { text: symbol, tone: 'soft', duration: 1.8 }, { translate: false });
      a.social = { ...bubble, partner: b, route: a.route, walking: a.leisureWalking };
      a.crowdRetry = null;
      a.route = [];
      a.leisureWalking = false;
      a.routeProgress = null;
      a.vx = a.vy = 0;
      a.actionTimer = 1.5;
      if (!a.seat) setEntityState(a, 'idle', 1.5);
    }
    return true;
  }
  socialize() {
    if (!this.profile.autonomous || this.time < this.socialAt || this.context.greetingBlocked?.() ||
        this.context.intimacyBlocked?.()) return;
    this.socialAt = this.time + ambianceDelay(this.profile.social);
    const idle = this.companions.filter(actor => this.socialAvailable(actor) && !actor.actionTimer && !actor.visit &&
      (actor.seat || this.speakerStandingClear(actor, actor)) &&
      !actor.crowdRetry && (actor.crowdSeconds ?? 0) < .25);
    const lively = this.ambiance === 'lively';
    const accessPoint = actor => actor.seat?.slot.exit ?? actor;
    for (const actor of idle) {
      const neighbor = idle.find(other => other !== actor && (lively ?
        !actor.seat && !other.seat && this.socialStandingClear(actor, other, actor) :
        distance(other, actor) < this.profile.socialRadius &&
        clearSegment(accessPoint(actor), accessPoint(other), 6, FLOOR, this.boxes) &&
        !this.companions.some(third => third !== actor && third !== other && third.crowdSeconds >= .25 &&
          Math.min(distance(third, actor), distance(third, other)) < 75)));
      if (neighbor && this.startSocial(actor, neighbor)) return;
    }
    if (lively && !this.companions.some(actor => actor.visit)) {
      for (const actor of idle) {
        if (actor.seat) continue;
        const target = idle.find(other => other !== actor && !other.seat && !other.route.length &&
          distance(other, actor) > this.profile.socialRadius && distance(other, actor) < 350);
        if (target && this.startVisit(actor, target)) return;
      }
    }
  }
  depth(row, y = row.y) {
    if (row.kind === 'rug-rect') return -Infinity;
    const reservation = row.seat || row.transition?.reservation;
    // The furniture supplies the seat layer, independent of visual jump height.
    return reservation ? reservation.item.y + reservation.slot.depthOffset : y;
  }
  spriteRows(alpha, includeFurniture = true) {
    const { motion } = this.context;
    const musicPlaying = this.context.musicPlaying();
    const actors = this.actors.map(actor => {
      const blend = key => actor.previous[key] + (actor[key] - actor.previous[key]) * alpha;
      const y = blend('y');
      const pushed = actor.pushExpression;
      const pushAge = pushed?.until > this.time && !actor.intimacy && !this.isUserIntimacyActive(actor)
        ? (this.time - pushed.since) / .3 : 1;
      const press = !actor.pushPose && pushAge < 1 ? Math.sin(Math.PI * pushAge) : 0;
      const activeGesture = actor.bondGesture ?? actor.gesture;
      const gesture = activeGesture && { ...activeGesture, age: this.time - activeGesture.since };
      const rhythm = this.roomBond?.musicPhase(actor);
      const recoil = actor.bondRecoil && this.time - actor.bondRecoil.since < .38 ?
        Math.sin(Math.PI * (this.time - actor.bondRecoil.since) / .38) : 0;
      const sharedPose = motion && (rhythm != null || recoil) ?
        { lean: (rhythm == null ? 0 : Math.sin(rhythm) * .055) + (actor.bondRecoil?.direction || 0) * recoil * .16,
          squash: recoil * .105, x: (actor.bondRecoil?.direction || 0) * recoil * 8 } : null;
      const hitPose = motion && lightChatPose(this, actor);
      const show = this.lightChatShow;
      const takingHit = show?.victims?.has(actor) || show?.falls?.has(actor) ||
        (actor === this.player && (show?.hitPlayer || (show?.bullCharge && lightChatLocks(this, actor))));
      const native = this.rigFor(actor)?.nativeFacing ?? 1;
      const reach = motion && !(hitPose && takingHit) && gesture &&
        (gesture.name === 'rally' ? this.handTrain.rallyPose(gesture.age, actor.facing, native) : gesturePose(gesture, actor));
      if (reach && actor === this.player && gesture.name === 'high-five' && gesture.age >= .16) reach.happy = true;
      const chatPose = !reach && hitPose;
      const companionPose = motion && companionInteractionPose(actor, this.time, native);
      const pushing = motion && pushInteractionPose(actor, this.time, native);
      const play = playPose(this.playShow,actor,native);
      const pose = play || reach || chatPose || (recoil ? sharedPose : null) || (motion && memoryInteractionPose(actor, this.time)) || companionPose || pushing || sharedPose ||
        (motion && this.handTrain.pose(actor, native)) ||
        (motion && press ? { x: Math.sin(pushAge * Math.PI * 4) * press * 2, squash: press * .08, lean: press * .035 * actor.facing } : null);
      const intimacyX = motion ? blend('intimacyVisualX') : 0;
      const intimacyLean = motion ? blend('intimacyVisualLean') : 0;
      const planted = (actor.state === 'happy' && actor.userPatUntil > this.time) ||
        actor.intimacy?.name === 'tietie' || actor.interactionBeat?.name === 'tietie_pair';
      const smoothPose = Boolean(actor.intimacy && pose && pose === companionPose);
      const lean = intimacyLean + (smoothPose ? 0 : pose?.lean || 0);
      const facing = pose?.facing ?? actor.facing;
      const offset = motion && actor.recoveryOffset;
      const opacity = motion ? Math.min(1, Math.max(0, 1 - ((actor.recoveryFadeUntil || 0) - this.time) / .26)) : 1;
      return { ...actor, seat: occupiedSeat(actor), opacity, original: actor, chatPose, bonePose: pose,
        gesture: reach ? { ...gesture, amount: reach.amount } : null, facing, musicListening: !this.roomBond && actor.musicListening && musicPlaying,
        x: blend('x') + (offset?.x || 0), intimacyOffsetX: intimacyX + (smoothPose ? 0 : pose?.x || 0),
        y: y + (offset?.y || 0) + (pose?.y || 0), z: blend('z') + (pose?.z || 0), turnElapsed: planted ? TURN_DURATION : blend('turnElapsed'),
        lean: actor.lean + lean, intimacyLean: pushing && !reach && !chatPose ? 0 : lean,
        intimacySquash: actor.pushPose ? 0 : pose?.squash || 0,
        visualFacing: pose?.facing ?? (motion && !actor.arcade && !actor.dash ? blend('visualFacing') : actor.facing),
        depth: this.depth(actor, y) };
    });
    if (this.playShow?.id === 'chiikawa_pat_back') {
      const partner = actors.find(row => row.original === this.playShow.cast[1]);
      const player = actors.find(row => row.original === this.player);
      if (partner && player) player.depth = partner.depth - .01;
    }
    const visualItems = includeFurniture ? this.displayFurniture() : [];
    const furniture = visualItems.map(item => ({ ...item, original: item,
      depth: this.depth(item), facing: furnitureFacing(item) }));
    const rows = sortByDepth([...furniture, ...actors]).flatMap(entity => {
      const base = this.assetFor(entity.original);
      if (!base) return [];
      const expression = !entity.kind && ((entity.bonePose?.happy && this.context.assets.get(entity.spriteSet?.happy)) || this.expressionFor(entity.original, base));
      const seat = entity.seat;
      const keepSitting = seat?.slot.pose === 'sit' && (entity.intimacy?.manual || entity.chatPose || entity.gesture?.name === 'seat-pat' ||
        this.sofaWait?.actor === entity.original || entity.lightChatBubble?.slot === 'happy');
      const seatedArt = keepSitting ? base : (expression || base);
      const asset = entity.bonePose?.tail && motion ? happyTail(seatedArt,entity.bonePose.tail) : seatedArt;
      let visualShift = entity.intimacyOffsetX || 0;
      const embraceStandee = base.standee && entity.intimacy?.name === 'tietie';
      const closeStandee = (asset.standee || embraceStandee) &&
        !(entity.chatPose && this.lightChatShow?.name === 'bull_charge') &&
        (entity.intimacyLean || (motion && entity.intimacyVisualX) ||
        entity.intimacy?.name === 'tietie');
      if (closeStandee) {
        const player = actors[0];
        const playerAsset = this.spriteFor(this.player);
        const card = asset.image ? transformedSpriteBounds(spriteTransform(asset, entity, this.time, motion)) :
          spriteBounds(asset, entity.x, entity.y - entity.z, entity.height);
        const spriteFacing = player.facing * Math.sign(playerAsset.nativeFacing || 1);
        const body = spriteBounds(playerAsset, player.x, player.y - player.z, player.height, spriteFacing);
        if (card.y < body.y + body.height && body.y < card.y + card.height) {
          const toward = Math.sign(player.x - entity.x) || entity.facing || 1;
          const room = toward > 0 ? body.x - (card.x + card.width) : card.x - (body.x + body.width);
          const inward = toward * visualShift;
          const clearance = motion && entity.intimacy?.name === 'tietie' ? room + 5 : room - 2;
          if (inward > clearance) {
            visualShift = toward * clearance;
          }
        }
      }
      entity.x += visualShift;
      const defaultHappy = expression && expression === this.context.assets.get(entity.spriteSet?.happy);
      const nodding = defaultHappy && this.lightChatShow?.name === 'nod_react' && this.lightChatShow.actor === entity.original;
      const rigSmile = entity.bonePose?.rigHappy && entity.bonePose.happy && this.context.assets.get(this.rigFor(entity.original)?.happyHead);
      const rigExpression = rigSmile || nodding || entity.bonePose?.holding || entity.original.interactionBeat?.name === 'levelUp' ||
        (entity.original === this.player && entity.bonePose?.happy);
      const customExpression = expression && !defaultHappy;
      const useRig = !entity.chatPose?.facing && (!customExpression || rigExpression) && !entity.kind && !seat && (entity.transition || entity.state !== 'sit') &&
        (rigExpression || (!(entity.bonePose?.happy && defaultHappy) && !(actorHappyHold(entity.original, this.time) && defaultHappy))) &&
        (entity.state !== 'happy' && !defaultHappy || entity.bonePose?.joints || entity.gesture);
      const rig = useRig ? this.rigFor(entity.original) : null;
      const transform = rigTransform(rig, this.context.assets, entity, motion) ??
        spriteTransform(asset, entity, this.time, !entity.kind && motion);
      if (!asset.image && !asset.mask && !transform.layers) transform.box = placeholderBox(entity.kind);
      if (entity.chatPose?.facing !== undefined && !asset.standee) {
        transform.scaleX *= Math.max(.08, Math.abs(entity.chatPose.facing));
      }
      const seated = seat?.item.kind === 'lounge-sofa' && seat.slot.pose === 'sit';
      return [{ entity, asset, transform: seated ? seatedReachTransform(asset, transform, entity.gesture) : transform }];
    });
    linkRoundtableRows(rows);
    return { actors, visualItems, rows };
  }
  fadeOccludingFurniture(rows, motion) {
    const elapsed = Math.max(0, this.time - this.furnitureFadeAt);
    this.furnitureFadeAt = this.time;
    const participant = actor => this.playShow?.castIndex.has(actor) || actor === this.player || actor.intimacy ||
      this.isUserIntimacyActive(actor) || this.handTrain.has(actor) ||
      this.roomBond?.isSyncListening(actor) || this.roomBond?.visit?.actor === actor ||
      this.roomBond?.highFive?.actor === actor || this.sofaWait?.actor === actor ||
      Boolean(this.lightChatShow?.victims?.has(actor) || this.lightChatShow?.actor === actor);
    const foreground = this.state?.mode === 'roam' ? rows.filter(({ entity }) =>
      !entity.kind && participant(entity.original)) : [];
    for (const { entity, bounds } of rows) {
      if (!entity.kind || entity.kind === 'rug-rect') continue;
      const blocked = foreground.some(row => {
        if (row.entity.depth >= entity.depth || row.rearSeatItem === entity.original || row.entity.seat?.item === entity.original) return false;
        const b = row.bounds;
        const width = Math.min(b.x + b.width, bounds.x + bounds.width) - Math.max(b.x, bounds.x);
        const height = Math.min(b.y + b.height, bounds.y + bounds.height) - Math.max(b.y, bounds.y);
        return width >= 10 && height >= 12 && width * height >= b.width * b.height * .12;
      });
      const target = blocked ? .4 : 1;
      const previous = this.furnitureFades.get(entity.original) ?? 1;
      const opacity = motion ? target + (previous - target) * Math.exp(-elapsed * 11) : target;
      entity.opacity = Math.abs(target - opacity) < .005 ? target : opacity;
      this.furnitureFades.set(entity.original, entity.opacity);
    }
  }
  layerHugArms(rows, motion) {
    const beat = this.player.interactionBeat;
    if (!motion || beat?.name !== 'tietie_pair' || beat.partner?.intimacy?.name !== 'tietie') return null;
    const pair = rows.filter(({ entity }) => entity.original === this.player || entity.original === beat.partner);
    if (pair.length !== 2) return null;
    const arms = [];
    // Rows are sorted back-to-front. The outer arm is the trailing arm in
    // native art coordinates; its world matrix already includes the facing flip.
    for (const row of pair) {
      const { entity, transform } = row;
      const rig = transform.layers && this.rigFor(entity.original);
      if (!rig) continue;
      const { arm, body } = splitHugArm(transform, rig);
      if (!arm.length) continue;
      row.bodyTransform = body;
      arms.push(...arm);
    }
    return arms.length ? new Map([[pair[1].entity.original, arms]]) : null;
  }
  render(ctx, alpha) {
    const { camera, assets, motion } = this.context;
    ctx.resetTransform();
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    camera.apply(ctx);
    const floor = assets.get('living_room_floor_topdown');
    if (floor?.image) ctx.drawImage(floor.image, 0, 0, ROOM_WIDTH, ROOM_HEIGHT);
    else drawRoomPlaceholder(ctx, this.context.landmarkColors?.());
    const light = this.environmentLight ?? lightFrame(manualEnvironment(this.state?.lighting === 'evening' ? 'evening' : 'day'));
    if (floor?.image) {
      drawWallLight(ctx, light);
      drawWindow(ctx, light, this.time, motion);
    }
    const hints = this.state?.mode === 'roam' && (this.context.interactionHints?.() ?? true);
    const target = hints && !this.interaction.selected?.kind && this.getBondTarget();
    const { actors, visualItems, rows } = this.spriteRows(alpha);
    let targetRow;
    for (const row of rows) {
      row.bounds = transformedSpriteBounds(row.transform);
      if (row.entity.original === target) targetRow = row;
    }
    const rally = hints && this.rallyCandidates();
    const secondary = hints && this.getSecondaryTarget(rows);
    const hitShow = motion ? this.lightChatShow : null;
    const fallenRows = rows.filter(({ entity }) => entity.chatPose && (hitShow?.falls?.has(entity.original) ||
      (hitShow?.phase === 'impact' && (hitShow.victims?.has(entity.original) ||
        (entity.original === this.player && hitShow.landed)))));
    const orbitCenters = motion ? stunOrbitCenters(this.effects.effects, rows) : null;
    this.fadeOccludingFurniture(rows, motion);
    const partner = this.companions.find(actor => actor.intimacy?.name === 'tietie');
    const pair = partner && tietieFrame(assets, this.player, partner, this.time, motion, this.playerSkin);
    const hugArms = pair ? null : this.layerHugArms(rows, motion);
    let index = 0;
    while (rows[index]?.entity.kind === 'rug-rect') {
      const { entity, asset, transform } = rows[index++];
      if (!asset.image && !asset.mask) drawUnloadedSprite(ctx, { entity, transform }, this.context.landmarkColors?.());
      else drawSprite(ctx, asset, entity, this.time, { transform });
    }
    const lamps = prepareLampLight(visualItems, light, this.state?.theme);
    if (floor?.image) drawFloorLight(ctx, visualItems, light, lamps);
    const colors = this.context.landmarkColors?.();
    const evening = this.state?.lighting === 'evening';
    const haloRow = secondary && secondary !== target ? rows.find(row => row.entity.original === secondary) : targetRow;
    const seatItem = haloRow?.entity.seat?.item;
    const seatRow = seatItem && rows.find(row => row.entity.original === seatItem);
    const seatBounds = seatRow && transformedSpriteBounds(seatRow.transform);
    const seatFront = seatBounds && seatBounds.y + seatBounds.height;
    const haloTarget = secondary || target;
    const halo = !this.playShow && !partner && haloTarget && groundHaloGeometry(haloRow, seatFront);
    if (halo && colors?.accent) {
      ctx.save();
      ctx.globalAlpha = .26;
      drawGroundHalo(ctx, halo, colors.accent, { time: this.time, motion: false, evening, panel: colors.panel });
      ctx.restore();
    }
    const ghosts = motion ? sortByDepth(this.effects.afterimages) : [];
    let ghost = 0;
    for (; index < rows.length; index++) {
      const row = rows[index];
      const { entity, asset, transform } = row;
      // The rear seats are painted at their table's draw position, keeping
      // actors who pass between the reserved depths outside the composition.
      if (row.rearSeatItem) continue;
      if (pair && (entity.original === partner || entity.original === this.player)) {
        if (entity.original === this.player) drawTietie(ctx, pair);
        if (pair.opacity === 1) continue;
        ctx.save();
        ctx.globalAlpha *= 1 - pair.opacity;
        drawSprite(ctx, asset, entity, this.time, { transform });
        ctx.restore();
        continue;
      }
      if (entity.kind && fallenRows.length) {
        const bounds = rows[index].bounds ?? transformedSpriteBounds(transform);
        // Foreground furniture can hide a body on the floor behind its footprint.
        const lean = Math.max(0, ...fallenRows.filter(row => row.entity.depth < entity.depth &&
          boundsOverlap(bounds, row.bounds)).map(row => Math.abs(row.entity.chatPose?.lean ?? 0)));
        if (lean) entity.opacity = Math.min(entity.opacity ?? 1, 1 - .83 * Math.min(1, lean / 1.25));
      }
      while (ghost < ghosts.length && ghosts[ghost].depth <= entity.depth) drawAfterimage(ctx, ghosts[ghost++]);
      if (!asset.image && !asset.mask && !transform.layers) {
        drawUnloadedSprite(ctx, row, colors);
        continue;
      }
      const material = entity.kind ? litFurniture(asset, entity, light, lamps) : asset;
      if (row.rearSeats) drawOccupiedRoundtable(ctx, row, material, this.time, hugArms);
      else drawSprite(ctx, material, entity, this.time, { transform: row.bodyTransform ?? transform });
      if (entity.kind === 'host-pc') {
        drawHostScreen(ctx, transform, this.state, light, motion ? this.time : 0, entity.opacity);
        this.context.renderDeskOrnaments?.(ctx, transform, light, this.time, motion, entity.opacity ?? 1);
      }
      if (entity.kind === 'floor-lamp') {
        ctx.save();
        ctx.globalAlpha *= entity.opacity ?? 1;
        drawLampCore(ctx, entity.original, light);
        ctx.restore();
      }
      const arms = hugArms?.get(entity.original);
      if (arms) drawRigLayers(ctx, arms);
    }
    while (ghost < ghosts.length) drawAfterimage(ctx, ghosts[ghost++]);
    this.renderedSprites = rows;
    drawPlayProps(ctx,this.playShow,rows);
    if (light.air) this.drawEvening(ctx, visualItems, light);
    if (this.state?.mode === 'build') this.drawBuildSelection(ctx, visualItems);
    if (motion) this.effects.render(ctx, orbitCenters);
    if (this.roomBond) {
      const duringPat = motion && this.roomBond.sofa?.actor.bondGesture?.name === 'seat-pat';
      drawBondEffects(ctx, duringPat ? { ...this.roomBond, sofa: null } : this.roomBond, rows, this.time, motion);
    }
    if (motion) for (const { entity, transform } of rows) {
      if (entity.gesture?.name === 'seat-pat') drawSeatPatRipple(ctx, entity.gesture.target, entity.gesture.age, transform);
    }
    if (this.sofaWait?.slot) drawBondEffects(ctx, { sofa: this.sofaWait }, rows, this.time, motion);
    if (!this.lightChatShow?.victims?.size) this.handTrain.draw(ctx, rows, motion, evening);
    if (hints) {
      const fixture = this.getActionTarget('furniture');
      if (fixture) {
        const bounds = rows.find(row => row.entity.original === fixture)?.bounds;
        const customLabel = fixture.kind === 'host-pc' ? this.context.deskInteractLabel?.() : '';
        const label = customLabel || (fixture.kind === 'music-speaker' ? this.context.translate?.('播放/暂停') ?? '播放/暂停' : '');
        this.drawKeyHint(ctx, fixture.x, bounds ? bounds.y - 10 : fixture.y - 27, ['furniture'], label);
      }
    }
    this.renderedFeedback = this.drawLabels(ctx, actors, rows, hints);
    if (rally && ctx.measureText) {
      const row = rows.find(row => row.entity.original === this.player);
      const label = this.context.language?.() === 'en' ? 'Regroup' : '重新集结';
      if (row) this.drawKeyHint(ctx, row.transform.x,
        Math.max(ROOM_FEEDBACK_TOP + 12 * Math.max(1, .82 / this.context.camera.scale), row.bounds.y - 10),
        ['secondary'], label);
    }
    const showPrimary = target && !this.needsAttention(target) && !this.invitationFor(target) &&
      target.intimacy?.name !== 'tietie';
    if (hints && !this.playShow && !partner && trainTrackClear(this) && ctx.measureText) {
      this.drawKeyHint(ctx,this.player.x,this.player.y+12,['secondary'],this.context.translate?.('朋友小火车')??'朋友小火车',true);
    }
    if (showPrimary && targetRow?.bounds && ctx.measureText) {
      const actions = target === secondary ? ['lightChat', 'secondary', 'interact'] : ['interact'];
      this.drawKeyHint(ctx, targetRow.transform.x, targetRow.bounds.y - 10,
        rally ? actions.filter(action => action !== 'secondary') : actions);
    }
    if (!rally && secondary && secondary.intimacy?.name !== 'tietie' &&
        (!showPrimary || secondary !== target) && haloRow?.bounds && ctx.measureText) {
      this.drawKeyHint(ctx, haloRow.transform.x, haloRow.bounds.y - 10, ['secondary']);
    }
  }
  drawEvening(ctx, _visualItems, light = this.environmentLight ?? lightFrame(manualEnvironment('evening'))) {
    drawAirLight(ctx, light);
  }
  drawLightChatBubbles(ctx, bubbles, obstacles, feedback) {
    if (!bubbles.length) return;
    const camera = this.context.camera;
    const start = camera.toWorld({ x: 8, y: 8 });
    const end = camera.toWorld({ x: camera.width - 8, y: camera.height - 8 });
    const leftEdge = Math.max(8, start.x);
    const rightEdge = Math.min(ROOM_WIDTH - 8, end.x);
    const topEdge = Math.max(ROOM_FEEDBACK_TOP, start.y);
    const maxWidth = Math.min(320, rightEdge - leftEdge);
    if (maxWidth < 36) return;
    const lineWidth = maxWidth - SPEECH_PADDING;
    for (const { text, x, y } of bubbles) {
      const lines = [];
      let line = '';
      for (const token of text.match(/\p{Script=Han}|[^\s\p{Script=Han}]+|\s+/gu) || []) {
        if (ctx.measureText(line + token).width <= lineWidth) {
          line += token;
          continue;
        }
        if (line.trim()) lines.push(line.trim());
        line = '';
        for (const char of token.trimStart()) {
          if (line && ctx.measureText(line + char).width > lineWidth) {
            lines.push(line);
            line = '';
          }
          line += char;
        }
      }
      if (line.trim()) lines.push(line.trim());
      if (!lines.length) continue;
      const width = Math.min(maxWidth, SPEECH_PADDING + Math.max(...lines.map(value => ctx.measureText(value).width)));
      const height = 10 + lines.length * 17;
      const clampLeft = value => Math.max(leftEdge, Math.min(rightEdge - width, value));
      const left = clampLeft(x - width / 2);
      const above = Math.max(topEdge, y - height - 8);
      const nearby = obstacles.filter(rect => rect.x + rect.width + 5 > left && rect.x - 5 < left + width);
      const options = [
        { x: left, y: above },
        ...nearby.map(rect => ({ x: left, y: rect.y - height - 5 })),
        ...nearby.flatMap(rect => [
          { x: clampLeft(rect.x - width - 5), y: above },
          { x: clampLeft(rect.x + rect.width + 5), y: above },
        ]),
      ];
      options.sort((a, b) => (Math.abs(a.x - left) + Math.abs(a.y - above)) -
        (Math.abs(b.x - left) + Math.abs(b.y - above)));
      const position = options.find(at => at.y >= topEdge && obstacles.every(rect =>
        at.x + width + 4 <= rect.x || at.x >= rect.x + rect.width + 4 ||
        at.y + height + 4 <= rect.y || at.y >= rect.y + rect.height + 4));
      if (!position) continue;
      const box = { ...position, width, height };
      drawSpeechPaper(ctx, box, x, this.environmentLight);
      lines.forEach((value, index) => ctx.fillText(value, box.x + width / 2, box.y + 18 + index * 17, lineWidth));
      const bounds = { ...box, height: height + SPEECH_TAIL };
      feedback.push(bounds);
      obstacles.push(bounds);
    }
  }
  drawKeyHint(ctx, x, y, actions = ['interact'], description = '', hold = false) {
    if(this.playShow || this.companions.some(a=>a.intimacy?.name==='tietie'))return;
    const colors = this.context.landmarkColors?.();
    if (!colors || !this.state.keybinds) return;
    ctx.save();
    ctx.globalAlpha = .78;
    const scale = Math.max(1, .82 / this.context.camera.scale);
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.font = '600 12px system-ui';
    ctx.textAlign = 'center';
    const label = '[' + (hold ? (this.context.language?.()==='en'?'Hold ':'长按 ') : '') + actions.map(action => formatKeyCodeLabel(this.state.keybinds[action])).join(' / ') + ']' + (description ? ' ' + description : '');
    const width = (ctx.measureText(label)?.width ?? label.length * 8) + 7;
    ctx.fillStyle = colors.panel;
    ctx.beginPath();
    ctx.roundRect(-width / 2, -12, width, 16, 4);
    ctx.fill();
    ctx.fillStyle = colors.ink;
    ctx.fillText(label, 0, 0);
    ctx.restore();
  }
  drawLabels(ctx, actors, rows = [], hints = false) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = '600 15px system-ui';
    const feedback = [];
    const faces = rows.filter(({ entity }) => entity.original !== this.player &&
      !entity.kind && entity.opacity !== 0 && this.isUserIntimacyActive(entity.original)).map(row => {
      const { entity, transform } = row;
      const bounds = row.bounds ?? transformedSpriteBounds(transform);
      return { entity, ...bounds, height: bounds.height * .55 };
    }).sort((a, b) => b.y - a.y);
    const labels = [];
    const pensive = [];
    const chatBubbles = [];
    const drawBadge = (x, y, [text, fill]) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, 13, 0, Math.PI * 2);
      feedback.push({ x: x - 13, y: y - 13, width: 26, height: 26 });
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(text, x, y + 5);
    };
    for (const actor of actors) {
      const entity = actor.original ?? actor;
      const activity = entity.activity?.type, status = entity.status?.status;
      const priority = Number(waitForUser(activity) || waitForUser(status));
      const kind = reservationOf(entity)?.item?.kind;
      const workSeat = workKinds.includes(kind) || meetingKinds.includes(kind) || editingKinds.includes(kind);
      let badge;
      if (priority) badge = badges.asking;
      else if (entity.status?.editingFiles || status === 'editingFiles' || activity === 'editingFiles') badge = badges.editingFiles;
      else if (status === 'queued' || activity === 'queued') badge = badges.queued;
      else if ((status === 'running' || activity === 'running') && (workSeat || !entity.resident)) badge = badges.running;
      else if (companionBusy(this, entity)) badge = badges.busyRoaming;
      else if (status === 'unread') badge = badges.unread;
      const social = actor.social?.until > this.time && actor.social;
      const fear = actor.original === this.player && this.lightChatShow?.fear;
      const chat = fear || (actor.lightChatBubble?.until > this.time ? actor.lightChatBubble :
        this.lightChatFocus === entity && !companionBusy(this, entity) ? { text: '…' } : null);
      const reaction = !chat && actor.reaction?.until > this.time &&
            (!actor.reaction.fromPush || !this.isUserIntimacyActive(actor.original)) && actor.reaction;
      if (!badge && !chat && !reaction && entity.resident && this.companionMood(entity) === 'pensive') {
        const asset = this.spriteFor(entity);
        pensive.push({ actor: entity, x: actor.x,
          y: actor.y - asset.recommendedHeightPx * asset.anchorY - 19 - (this.context.motion ? actor.z : 0) });
      }
      if (!badge && !social && !reaction && !chat && !actor.intimacy && !(actor.pushExpression?.until > this.time)) continue;
      const asset = this.spriteFor(entity);
      const y = actor.y - asset.recommendedHeightPx * asset.anchorY - 18 - (this.context.motion ? actor.z : 0);
      if (chat) chatBubbles.push({ actor: actor.original, text: chat.text, x: actor.x, y });
      const socialY = badge ? y - 28 : y;
      const push = actor.pushExpression?.until > this.time && !actor.intimacy &&
        !this.isUserIntimacyActive(actor.original) ? actor.pushExpression : null;
      if (actor.intimacy || push) {
        const slot = push?.outcome === 'playful' ? 'happy' :
          ['blocked', 'seated', 'workSeated'].includes(push?.outcome) ? 'pout' : 'surprise';
        const sticker = drawIntimacySticker(ctx,
          actor.x + (reaction ? Math.min(320, ctx.measureText(reaction.text).width) / 2 + 23 : 28),
          y - 4, actor.intimacy ?? { slot },
          this.expressionFor(actor.original, asset), this.time, this.context.motion);
        if (sticker) feedback.push(sticker);
      }
      if (social) {
        const x = actor.x - 13;
        const obstacles = [...faces, ...feedback];
        const canPlace = top => top >= ROOM_FEEDBACK_TOP && obstacles.every(rect =>
          x >= rect.x + rect.width || x + 26 <= rect.x ||
          top >= rect.y + rect.height || top + 26 <= rect.y);
        const top = [socialY - 13, socialY - 42].find(canPlace);
        if (top !== undefined) drawBadge(actor.x, top + 13, [social.text, '#795677']);
      }
      if (reaction) {
        ctx.font = '500 15px system-ui';
        const height = 25;
        let top = social ? socialY - 38 : y - (badge ? 38 : 13);
        const width = Math.min(320, ctx.measureText(reaction.text).width) + SPEECH_PADDING;
        const left = actor.x - width / 2;
        const originalTop = top;
        for (const face of faces) {
          if (face.entity.original === actor.original || face.entity.depth <= actor.depth) continue;
          if (left < face.x + face.width && left + width > face.x &&
              top < face.y + face.height && top + height + SPEECH_TAIL > face.y) top = face.y - height - SPEECH_TAIL;
        }
        if (top === originalTop || top >= ROOM_FEEDBACK_TOP) {
          const box = { x: left, y: top, width, height };
          drawSpeechPaper(ctx, box, actor.x, this.environmentLight);
          feedback.push({ ...box, height: height + SPEECH_TAIL });
          ctx.fillText(reaction.text, actor.x, top + 18, 320);
        }
        ctx.font = '600 15px system-ui';
      }
      if (hints && !priority && this.invitationFor(entity) &&
          this.canUserPat(actor.original, { hysteresis: true })) this.drawKeyHint(ctx, actor.x, y - 20, ['interact'],
            this.invitationFor(actor.original) === 'tietie' ? this.context.translate?.('贴贴') ?? '贴贴' : '');
      if (badge) labels.push({ x: actor.x, y, badge, actor: entity, priority });
    }
    if (chatBubbles.length) {
      const chatFaces = rows.filter(({ entity }) => !entity.kind && entity.opacity !== 0).map(row => {
        const bounds = row.bounds ?? transformedSpriteBounds(row.transform);
        return { actor: row.entity.original, ...bounds, height: bounds.height * .55 };
      });
      for (const bubble of chatBubbles) {
        const face = chatFaces.find(row => row.actor === bubble.actor);
        if (face) bubble.y = face.y;
      }
      const badgeBounds = labels.map(({ x, y }) => ({ x: x - 13, y: y - 13, width: 26, height: 26 }));
      ctx.font = '500 15px system-ui';
      this.drawLightChatBubbles(ctx, chatBubbles, [...chatFaces, ...feedback, ...badgeBounds], feedback);
      ctx.font = '600 15px system-ui';
    }
    // A nearby reaction can overlap another actor's label. Paint all system
    // badges last, with pending approvals and questions above every label.
    for (const cue of pensive) {
      if (!labels.some(label => Math.abs(label.x - cue.x) < 28 && Math.abs(label.y - cue.y) < 23) &&
          !feedback.some(rect => boundsOverlap(rect, { x: cue.x - 10, y: cue.y - 4, width: 20, height: 8 }))) {
        drawPensiveDots(ctx, cue, this.time, this.context.landmarkColors?.(), this.context.motion);
      }
    }
    labels.sort((a, b) => a.priority - b.priority);
    for (const { x, y, badge, priority, actor } of labels) {
      drawBadge(x, y, badge);
      if (hints && priority && this.canUserPat(actor, { hysteresis: true })) {
        this.drawKeyHint(ctx, x + 28, y + 4);
      }
    }
    ctx.restore();
    return feedback;
  }
  displayFurniture() {
    if (!this.buildPreview) return this.furniture;
    const { item } = this.buildPreview;
    return this.furniture.map(row => row.id === item.id ? item : row);
  }
  previewPlacement(item, point, snap) {
    const grid = value => {
      const near = Math.round(value / 16) * 16;
      return snap && Math.abs(value - near) < 6 ? near : value;
    };
    const p = { x: Math.round(grid(point.x)), y: Math.round(grid(point.y)) };
    const placed = { ...item, ...clampToFloor(p, 0, FLOOR) };
    const issue = placementIssue(placed, this.furniture, this.playerFloorPoint);
    this.buildPreview = { item: placed, valid: !issue, issue };
    return this.buildPreview;
  }
  drawBuildSelection(ctx, items) {
    const item = items.find(row => row.id === this.selectedId);
    const asset = item && this.assetFor(item);
    if (!asset) return;
    const bounds = spriteBounds(asset, item.x, item.y, undefined, furnitureFacing(item));
    const box = furnitureBox(item);
    const color = this.buildPreview ? this.buildPreview.valid ? '#94edba' : '#ff9a9a' : '#ffdf9a';
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
    if (box) {
      ctx.globalAlpha = .22;
      ctx.fillRect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      ctx.globalAlpha = .95;
      ctx.setLineDash([]);
      ctx.strokeRect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    }
    ctx.restore();
  }
}
