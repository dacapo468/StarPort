import { resolveTietiePair, stableCompanionIdentity } from '../catalog.js';
import { BOND_ACTION_LEVELS, PERSONALITY_META, resolvePersonality } from './bond-pack.js';
import { clearSegment, findPath, isWalkable } from './collision.js';
import { setEntityState } from './entities.js';
import { groundMotionClear, groundPoints, hasOpenYieldSpace, isBeingPassed, seatReservationsClear, setFacing } from './movement.js';
import { FLOOR } from './room-geometry.js';
import { newLayoutId } from '../shell/layout-drafts.js';

import { AMBIANCE_PROFILES } from '../shell/audio-lease.js';

const profile = scene => AMBIANCE_PROFILES[scene.context.ambiance?.() ?? scene.ambiance ?? 'daily'];
const ranges = { tietie: [48, 155], inviteMusic: [65, 185], inviteGames: [65, 185] };
const personalityCooldown = Object.freeze({ gentle: 1, clingy: .8, tsundere: 1.15,
  energetic: .85, cool: 1.25, chill: 1.1 });
export const ROOM_BOND_ACTION_GAP = 8;
const randomCooldown = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0] / 0x100000000;
export const personalityOf = actor => actor.debugPersonality ?? resolvePersonality(actor.resident?.bondPack, stableCompanionIdentity(actor.resident));

export const autonomousRandom = (scene, channel = 'intimacy') => (scene.context.autonomousRandom ?? randomCooldown)(channel);

export function initialInteractionAt(scene, actor, limit, random = () => autonomousRandom(scene)) {
  if (limit === undefined) return Infinity;
  return scene.time + limit * random() ** (1 / personalityCooldown[personalityOf(actor)]);
}

export function scheduleCompanionIntimacy(scene, actor, random) {
  const ambiance = profile(scene);
  actor.intimacyAt = initialInteractionAt(scene, actor, ambiance.intimacyStart, random);
  actor.bondInviteAt = initialInteractionAt(scene, actor, ambiance.inviteStart, random);
}

export function nextInteractionAt(scene, actor, [min, max], random = () => autonomousRandom(scene)) {
  return scene.time + (min + random() * (max - min)) * personalityCooldown[personalityOf(actor)];
}

const busy = new Set(['running', 'editingFiles', 'queued', 'asking', 'awaiting-approval']);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const point = ({ x, y }) => ({ x, y });
const faceDirection = (actor, dx) => setFacing(actor, dx, { snapVisual: true });
export function faceTarget(actor, target, { away = false, minDx = 16 } = {}) {
  const dx = target.x - actor.x;
  if (Math.abs(dx) >= minDx) faceDirection(actor, away ? -dx : dx);
}
const stop = actor => { actor.vx = actor.vy = 0; actor.route = []; actor.walkGoal = null; };
export const interactionLevel = (scene, actor) => scene.debugPreview?.dryRun && scene.debugPreview.actor === actor
  ? 5 : scene.state?.bonds?.[actor.resident?.companionId]?.level || 1;
const level = interactionLevel;
const lineClear = (scene, actor, target, radius = 8) => clearSegment(actor, target, radius, FLOOR, scene.boxes);

export function intimacyBlocked(scene, { manual = false } = {}) {
  if (scene.state?.mode !== 'roam') return true;
  if (manual) return Boolean(scene.context.manualIntimacyBlocked?.());
  return !profile(scene).autonomous || !scene.state.bonds || scene.time < .4 || scene.context.greetingBlocked?.() ||
    scene.context.intimacyBlocked?.();
}

export function companionBusy(scene, actor) {
  return busy.has(actor.activity?.type) || busy.has(actor.status?.status) || actor.status?.editingFiles ||
    scene.state?.busyCompanionIds?.has(actor.resident?.companionId);
}

export function isManualIntimacy(actor) {
  return Boolean(actor.intimacy?.manual || actor.intimacy?.preview);
}

export function cancelIntimacy(actor) {
  const action = actor.intimacy;
  if (!action) return;
  if (!actor.transition) {
    if (actor.pendingSeat === action.pendingSeat) actor.pendingSeat = null;
    stop(actor);
  }
  if (actor.reaction === action.bubble) actor.reaction = null;
  if (action.name === 'tietie_walk') {
    const player = action.steps?.find(step => step.actor !== actor)?.actor;
    if (player && !player.dash && !player.z && !player.manualWalking && !player.route.length) {
      player.moveBlend = 0;
      setEntityState(player, 'idle');
    }
  }
  action.clearPair?.();
  actor.intimacy = null;
  actor.moveBlend = 0;
  if (!actor.transition && !actor.seat) setEntityState(actor, 'idle', 0);
}

function phase(scene, actor, name, seconds, slot, bubble) {
  const action = actor.intimacy;
  if (!actor.transition) stop(actor);
  if (!actor.transition && !actor.seat) setEntityState(actor, 'idle');
  actor.moveBlend = 0;
  Object.assign(action, { name, since: scene.time, until: scene.time + seconds, slot, planAt: 0, blocked: 0,
    goal: null, noPath: null, emittedCues: null });
  if (actor.reaction === action.bubble) actor.reaction = null;
  if (bubble) {
    scene.bondBubble(actor, bubble, { autonomous: !isManualIntimacy(actor) });
    action.bubble = actor.reaction;
    const cue = bubble;
    if ((!isManualIntimacy(actor) || action.preview) && !companionBusy(scene, actor)) {
      scene.context.voice?.(actor, cue, action.preview ? 'interaction' : 'ambient', undefined, {
        id: action.id,
      });
    }
  }
}

const teasing = {
  gentle: [['哎呀，吓我一跳。', '怎么啦，又手痒了？', '干嘛突然戳我呀。'],
    ['别闹啦，再戳我可还手了。', '喂，真要欺负我呀？', '再一下我就不客气了哦。'], 'bonk_flatten'],
  clingy: [['呀，吓我一跳。', '别突然戳我呀。', '等一下，让我缓缓。'],
    ['喂，还来呀！', '再戳我就不理你了。'], 'sulking_turn'],
  tsundere: [['干嘛呀！', '手拿开啦！', '你很闲是不是？'],
    ['再戳一下试试看！', '我真要生气了啊！', '找打呢你？'], 'slap_launch'],
  energetic: [['哇，敢偷袭我！', '嘿，手挺快嘛！', '哦？想闹是吧？'],
    ['给你三秒，快跑！', '行，这可是你先动手的！', '别后悔啊！'], 'chase_bonk'],
  cool: [['干嘛。', '手。', '……很无聊？'],
    ['适可而止。', '最后说一次，别戳。', '……想好了再动手。'], 'bonk_flatten'],
  chill: [['哎，别闹，正发呆呢。', '干嘛呀，痒。', '吓我一激灵。'],
    ['别逼我动手啊，我懒得动。', '再戳真收拾你了。', '你今天精力挺旺啊。'], 'tackle_pin'],
};
const playfulTeasing = {
  gentle: [["哎呀，你来啦。","轻一点嘛。","你也想玩呀？"], ["这么想找我玩呀？","又被你逮到了。","好啦，我看见你了。"], 'hand_train'],
  clingy: [["嘿嘿，被你发现啦。","我在这儿呢～","哎呀，好痒！"], ["再近一点嘛～","哈哈，又是你！","这次我没躲喔。"], 'hand_train'],
  tsundere: [["手还挺快嘛。","哼，我早看见你了。","就这一下啊？"], ["你猜我会不会还手？","还来？胆子挺大。","我可没说不好玩。"], 'hand_train'],
  energetic: [["嘿，接住啦！","呀，被你偷袭了！","哈哈，吓到我啦！"], ["好呀，再来！","差一点就躲开了！","这回我准备好了！"], 'hand_train'],
  cool: [["嗯？手挺快。","……看见了。","是你啊。"], ["轮到我了吧。","……又来。","你还挺有兴致。"], 'hand_train'],
  chill: [["哎，有点痒。","嘿，逮到我了。","唔？怎么啦。"], ["行啊，陪你闹两下。","我差点就躲了。","你玩上瘾了呀。"], 'hand_train'],
};
const trainTeasing = ["怎么还带帮手来吓我！","排着队来闹是吧！","你们是商量好的吗？"];
const musicStartledLines = ['哇吓我一跳！', '干嘛呀，正听到副歌呢！', '差点把耳机甩飞！'];
const beckonLines = ['来啦～', '怎么啦？', '这就过去。'];
const sofaBeckonLines = ['来啦，留个位。', '正好想坐会儿。'];

export function pickInteractionLine(actor, lines) {
  actor.lastInteractionLines ??= new Map();
  const previous = actor.lastInteractionLines.get(lines);
  const next = previous === undefined ? Math.floor(Math.random() * lines.length) :
    (previous + 1 + Math.floor(Math.random() * (lines.length - 1))) % lines.length;
  actor.lastInteractionLines.set(lines, next);
  return lines[next];
}
const teasePitch = { gentle: 0, clingy: 6, tsundere: 2, energetic: 4, cool: -4, chill: -2 };

export function startTease(scene, actor, { stage = 1, shoulder = false, crowd = false, mood, train = false, wasListening = false,
  previewRetaliation = false } = {}) {
  const working = companionBusy(scene, actor);
  const playful = !working && (mood ?? scene.companionMood?.(actor) ?? 'idle') === 'idle';
  const personality = personalityOf(actor);
  const [first, second, response] = (playful ? playfulTeasing : teasing)[personality];
  let retaliation = response;
  if (stage === 3 && !playful && scene.context.motion !== false &&
      (previewRetaliation ? personality === 'gentle' : autonomousRandom(scene, 'retaliation') < .5)) {
    retaliation = 'bull_charge';
  }
  const source = stage === 2 ? 'tease_warning' : 'tease';
  const name = playful ? (stage === 2 ? 'tease_playful_reply' : 'tease_playful') : source;
  const duration = stage === 2 ? 1.45 : .72;
  const slot = playful ? 'happy' : stage === 2 ? 'pout' : 'surprise';
  const gesture = shoulder ? 'shoulder' : 'flinch';
  if (working) {
    if (stage === 3) {
      if (['tease', 'tease_warning'].includes(actor.interactionBeat?.name)) actor.interactionBeat = null;
      return retaliation;
    }
    scene.startInteractionBeat?.(actor, name, duration, { gesture, slot });
    const text = pickInteractionLine(actor, train ? trainTeasing : stage === 2 ? second : first);
    actor.reaction = scene.showBubble(actor, name, { text, duration: 1.32, tone: 'soft' });
    scene.context.effectSound?.('tease', { source: 'user', actor, pitch: teasePitch[personality], upset: stage === 2, shoulder });
    return null;
  }
  const listening = wasListening || (actor.musicListening && actor.seat?.item.kind === 'music-speaker' && scene.context.musicPlaying?.());
  scene.endSocial(actor);
  cancelIntimacy(actor);
  if (actor.pendingSeat) scene.abandonLeisureSeat(actor);
  if (listening) {
    actor.musicListening = false;
    scene.effects.scatterNotes(actor, scene.context.motion);
    if (stage !== 3 && actor.seat?.item.kind === 'music-speaker') scene.stand(actor, { checked: true });
  }
  if (stage !== 3 && (!actor.seat || shoulder || listening)) faceTarget(actor, scene.player);
  actor.nextAction = Math.max(actor.nextAction || 0, scene.time + 5);
  if (stage === 3) return retaliation;
  actor.intimacy = { id: newLayoutId(), withPlayer: true, manual: true, personality, crowd };
  phase(scene, actor, name, duration, slot);
  const action = actor.intimacy;
  action.gesture = listening ? 'music-flinch' : gesture;
  if (!crowd) {
    const text = pickInteractionLine(actor, train ? trainTeasing : listening ? musicStartledLines : stage === 2 ? second : first);
    actor.reaction = action.bubble = scene.showBubble(actor, source, { text, duration: 1.32, tone: 'soft' });
  }
  if (!crowd || listening) {
    scene.context.voice?.(actor,playful ? 'tease_playful' : 'tease_warning','interaction');
    scene.context.effectSound?.('tease', { source: 'user', actor, pitch: teasePitch[personality], upset: !playful && stage === 2, shoulder });
  }
  return null;
}

export function startBeckon(scene, actor, sofa) {
  const target = sofa ? null : adjacentTarget(scene, actor, 72);
  if (!sofa && !target) return false;
  cancelIntimacy(actor);
  scene.endSocial(actor);
  actor.intimacy = { id: newLayoutId(), withPlayer: true, manual: true, start: point(scene.player), target, sofa };
  phase(scene, actor, 'beckon', 7, 'happy');
  faceTarget(actor, scene.player);
  if (sofa && !actor.transition && !scene.requestSeat(actor, sofa)) {
    cancelIntimacy(actor);
    return false;
  }
  scene.context.voice?.(actor,'beckon','interaction');
  actor.intimacy.pendingSeat = actor.pendingSeat;
  const text = pickInteractionLine(actor, sofa ? sofaBeckonLines : beckonLines);
  actor.reaction = actor.intimacy.bubble = scene.showBubble(actor, 'beckon', {
    text, duration: 1.5, tone: 'soft',
  });
  return true;
}

function count(scene, actor, name, { manual = false } = {}) {
  const action = actor.intimacy;
  if (action.sent || intimacyBlocked(scene, { manual: manual || action.preview }) || (!manual && companionBusy(scene, actor)) ||
      isBeingPassed(actor, scene.actors)) return;
  action.sent = true;
  scene.emitCompanion(name, actor, { episodeId: action.id, clientEventId: action.id + '-' + name });
}

export function canStartIntimacy(scene, actor, name) {
  const config = ranges[name];
  if (!config || scene.handTrain?.has(actor) || scene.sofaWait?.actor === actor || intimacyBlocked(scene) || !scene.companions.includes(actor) || actor.resident.welcome ||
      (name === 'tietie' && embraceDisabled(scene)) || level(scene, actor) < BOND_ACTION_LEVELS[name] || actor.activity?.type !== 'idle' || companionBusy(scene, actor) ||
      scene.playerBusy || scene.roomBond?.isSyncListening(scene.player) ||
      scene.companionMood?.(actor) === 'pensive' || scene.roomBond?.ownsCompanion(actor) ||
      actor.retaliationRestUntil > scene.time ||
      scene.pushProtected?.has(actor) || actor.intimacy || actor.visit || actor.social || actor.seat || actor.pendingSeat || actor.transition || actor.dash || actor.nudgeYield || actor.walkDoor ||
      actor.actionTimer > 0 || isBeingPassed(actor, scene.actors) || scene.player.dash || scene.player.transition ||
      (scene.player.seat || scene.player.z > 6) ||
      scene.companions.some(other => other.intimacy)) return false;
  const playerDistance = distance(actor, scene.player);
  return playerDistance >= config[0] && playerDistance <= config[1] &&
    hasOpenYieldSpace(actor, actor.radius, FLOOR, scene.boxes);
}

function adjacentTarget(scene, actor, range = 42) {
  const p = scene.player;
  const directions = range === 58 ? [0, Math.PI] : [0, Math.PI, .5 * Math.PI, 1.5 * Math.PI];
  const targets = directions
    .map(angle => ({ x: p.x + Math.cos(angle) * range, y: p.y + Math.sin(angle) * range }))
    .sort((a, b) => distance(actor, a) - distance(actor, b));
  for (const target of targets) {
    if (!isWalkable(target, actor.radius, FLOOR, scene.boxes) || !lineClear(scene, p, target) ||
        !hasOpenYieldSpace(target, actor.radius, FLOOR, scene.boxes) ||
        scene.actors.some(row => row !== actor && groundPoints(row).some(q => distance(q, target) < row.radius + actor.radius + 2))) continue;
    const path = findPath(actor, target, actor.radius, FLOOR, scene.boxes);
    if (distance(path.at(-1) || actor, target) < 1e-6) return target;
  }
}

export function startIntimacy(scene, actor, name, { preview = false } = {}) {
  if (preview ? !ranges[name] || intimacyBlocked(scene, { manual: true }) || companionBusy(scene, actor) ||
      level(scene, actor) < BOND_ACTION_LEVELS[name] || !scene.companions.includes(actor) : !canStartIntimacy(scene, actor, name)) return false;
  const player = scene.player;
  actor.intimacy = { id: newLayoutId(), start: point(player), withPlayer: true, preview, forced: preview, personality: personalityOf(actor) };
  faceTarget(actor, player);
  if (name === 'tietie' || name === 'inviteMusic' || name === 'inviteGames') {
    if (name === 'tietie') requestTietieArt(scene, actor);
    const target = adjacentTarget(scene, actor, name === 'tietie' ? 58 : 42);
    if (!target) {
      cancelIntimacy(actor);
      return false;
    }
    phase(scene, actor, 'invite_approach', 4);
    Object.assign(actor.intimacy, { target, invitation: name });
  }
  const ambiance = profile(scene);
  if (ambiance.intimacy) actor.intimacyAt = nextInteractionAt(scene, actor, ambiance.intimacy);
  if (ambiance.invite && (name === 'inviteMusic' || name === 'inviteGames')) actor.bondInviteAt = nextInteractionAt(scene, actor, ambiance.invite);
  scene.intimacyAt = scene.time + ROOM_BOND_ACTION_GAP;
  scene.roomBond?.delayCasualAction();
  return true;
}

export function updateIntimacy(scene, dt) {
  if (scene.debugPreview) return;
  if (intimacyBlocked(scene)) {
    scene.cancelActiveIntimacy({ autonomousOnly: !intimacyBlocked(scene, { manual: true }),
      preserveBubbles: scene.context.keepChatBubbles?.() });
    scene.playerIdleTime = scene.playerTravelTime = 0;
    scene.playerTravel = null;
    return;
  }
  const player = scene.player;
  const dx = player.x - player.previous.x, dy = player.y - player.previous.y;
  const moved = Math.hypot(dx, dy);
  if (moved > .12 && !player.dash && !player.transition && !player.seat && player.z <= 6) {
    scene.playerTravel = { x: dx / moved, y: dy / moved };
    scene.playerTravelTime = (scene.playerTravelTime || 0) + dt;
    scene.playerIdleTime = 0;
  } else {
    scene.playerTravel = null;
    scene.playerTravelTime = 0;
    scene.playerIdleTime = player.manualWalking || player.pushIntent ? 0 : (scene.playerIdleTime || 0) + dt;
  }
  const ambiance = profile(scene);
  if (scene.time < Math.max(scene.intimacyAt ?? 0, scene.roomBond?.nextCasualAt ?? 0)) return;
  const ready = scene.companions.filter(actor => scene.time >= (actor.intimacyAt ?? ambiance.intimacyStart))
    .sort((a, b) => a.intimacyAt - b.intimacyAt);
  if (!ready.length) return;
  if (scene.playerIdleTime >= 5 && !player.seat) {
    for (const actor of ready) {
      if (scene.time < (actor.bondInviteAt ?? ambiance.inviteStart) || level(scene, actor) < BOND_ACTION_LEVELS.inviteMusic) continue;
      const invitation = autonomousRandom(scene) < .5 ? 'inviteMusic' : 'inviteGames';
      if (startIntimacy(scene, actor, invitation)) return;
    }
  }
  if (scene.playerIdleTime >= .8 && !player.seat) {
    for (const actor of ready) if (startIntimacy(scene, actor, 'tietie')) return;
  }
}

function safeStep(scene, actor, direction, amount) {
  const next = { x: actor.x + direction.x * amount, y: actor.y + direction.y * amount };
  if (!isWalkable(next, actor.radius, FLOOR, scene.boxes) || !lineClear(scene, actor, next, actor.radius)) return false;
  const others = scene.actors.filter(row => row !== actor);
  const nearby = others.filter(row => groundPoints(row).some(p => distance(p, next) < 240));
  if (nearby.length && !hasOpenYieldSpace(next, actor.radius, FLOOR, scene.boxes)) {
    const ahead = nearby.some(row => groundPoints(row).some(p => {
      const dx = p.x - next.x, dy = p.y - next.y;
      const forward = dx * direction.x + dy * direction.y;
      const lateral = Math.abs(dx * direction.y - dy * direction.x);
      return forward >= -4 && lateral <= actor.radius + row.radius + 10 && lineClear(scene, next, p, 2);
    }));
    if (ahead) return false;
  }
  if (!groundMotionClear(actor, next, others) || !seatReservationsClear(actor, actor, next, others)) return false;
  Object.assign(actor, next);
  faceDirection(actor, direction.x);
  return true;
}

function advance(scene, actor, target, speed, dt, seatRoute = false) {
  const a = actor.intimacy;
  if (!seatRoute && scene.time >= a.planAt && (!actor.route.length || distance(a.goal || actor, target) > 24)) {
    actor.route = findPath(actor, target, actor.radius, FLOOR, scene.boxes);
    if (distance(actor.route.at(-1) || actor, target) > 1e-6) actor.route = [];
    a.goal = point(target);
    a.planAt = scene.time + .25;
  }
  const waypoint = actor.route[0];
  if (!waypoint) {
    a.noPath ??= scene.time;
    return false;
  }
  a.noPath = null;
  const remaining = distance(actor, waypoint);
  const amount = Math.min(remaining, speed * dt, 6);
  if (remaining > 1e-6 && !safeStep(scene, actor, { x: (waypoint.x - actor.x) / remaining, y: (waypoint.y - actor.y) / remaining }, amount)) {
    if (!a.blocked) a.stopAfter = hasOpenYieldSpace(actor, actor.radius, FLOOR, scene.boxes) ? .6 : .25;
    a.blocked += dt;
    actor.vx = actor.vy = 0;
    return false;
  }
  a.blocked = amount < .12 && remaining > .12 ? a.blocked + dt : 0;
  if (amount > 0) {
    setEntityState(actor, 'move');
    actor.walkPhase += amount * .11;
    actor.moveBlend = Math.min(1, actor.moveBlend + dt * 8);
  }
  if (distance(actor, waypoint) < 1e-6) actor.route.shift();
  return true;
}

const EMBRACE_SECONDS = 2.4;
const EMBRACE_WALK_SECONDS = 1.8;
const embracePhases = new Set(['tietie_walk', 'tietie']);
const embraceDisabled = scene => scene.state.workbenchAttention;
const standing = actor => !actor.seat && !actor.pendingSeat && !actor.transition &&
  !actor.dash && !actor.z && !(actor.vz > 0);

function embraceRoute(scene, mover, target, others, around) {
  const clear = (from, to) => lineClear(scene, from, to, mover.radius) &&
    groundMotionClear(mover, to, others, { from }) && seatReservationsClear(mover, from, to, others);
  if (clear(mover, target)) return [target];
  if (!around) return null;
  const clearance = mover.radius + around.radius + 12;
  for (const side of [1, -1]) {
    const y = around.y + side * clearance;
    const route = [{ x: mover.x, y }, { x: target.x, y }, target];
    if (route.every((to, i) => clear(route[i - 1] ?? mover, to))) return route;
  }
  return null;
}

function embracePlan(scene, actor, manual) {
  const player = scene.player;
  const mover = manual ? player : actor;
  const anchor = manual ? actor : player;
  const gap = Math.max(54, actor.radius + player.radius + 5);
  const depth = manual ? 6 : -6; // The player is in front for both entrances.
  const nearSide = Math.sign(mover.x - anchor.x) || -anchor.facing;
  const others = scene.actors.filter(row => row !== actor && row !== player);
  for (const offset of [0, 16, -16, 28, -28]) {
    for (const side of [nearSide, -nearSide]) {
      const middle = { x: anchor.x + offset, y: anchor.y };
      const target = { x: middle.x + side * gap, y: middle.y + depth };
      const adjustment = offset ? embraceRoute(scene, anchor, middle, [...others, mover]) : [];
      if (!adjustment || !lineClear(scene, middle, target)) continue;
      const settled = { ...middle, radius: anchor.radius };
      const approach = embraceRoute(scene, mover, target, [...others, settled], settled);
      if (approach) return [{ actor: anchor, route: adjustment }, { actor: mover, route: approach }];
    }
  }
  return null;
}

function pairInterrupted(scene, actor) {
  const p = scene.player;
  return scene.lightChatShow || !standing(p) || !standing(actor) || p.manualWalking ||
    p.dragWalking || p.route.length || (actor.intimacy.name === 'tietie' &&
      (distance(p, actor.intimacy.start) > 3 || !lineClear(scene, actor, p)));
}

function beginEmbraceWalk(scene, actor, plan) {
  phase(scene, actor, 'tietie_walk', EMBRACE_WALK_SECONDS);
  actor.intimacy.steps = plan;
  for (const { actor: participant } of plan) {
    stop(participant);
    participant.nudgeYield = null;
    participant.leisureWalking = false;
  }
}

export function interruptEmbrace(scene, { settlingOnly = false } = {}) {
  for (const actor of scene.companions ?? []) {
    const name = actor.intimacy?.name;
    if (actor.intimacy?.invitation === 'tietie') { cancelIntimacy(actor); continue; }
    if (settlingOnly ? name === 'tietie_walk' || name === 'tietie' : embracePhases.has(name)) cancelIntimacy(actor);
  }
}

function embrace(scene, actor) {
  const action = actor.intimacy;
  const player = scene.player;
  const direction = Math.sign(actor.x - player.x) || player.facing;
  faceDirection(actor, -direction);
  faceDirection(player, direction);
  player.gesture = null;
  action.start = point(player);
  phase(scene, actor, 'tietie', EMBRACE_SECONDS, 'happy');
  scene.startInteractionBeat?.(player, 'tietie_pair', EMBRACE_SECONDS, { partner: actor, direction });
  bindEmbracePair(scene, actor, action);
  if (level(scene, actor) < 4) return;
  scene.discoverBond?.(actor, 'tietie');
  count(scene, actor, 'tietie', { manual: true });
}

export function requestTietieArt(scene, actor) {
  const pair = resolveTietiePair(scene.playerSkin, actor.spriteSet ?? actor.resident);
  if (!pair) return;
  scene.context.requestPoseAsset?.(pair.c1);
  scene.context.requestPoseAsset?.(pair.c2);
}

function bindEmbracePair(scene, actor, action) {
  const player = scene.player;
  action.clearPair = () => {
    if (action.soundStarted && scene.time < action.until - 1e-8) scene.context.stopSoundOwner?.(action);
    if (player.interactionBeat?.partner === actor) player.interactionBeat = null;
    scene.effects?.clearInteractions(action);
    actor.intimacyVisualX = actor.intimacyVisualLean = 0;
    if (actor.previous) actor.previous.intimacyVisualX = actor.previous.intimacyVisualLean = 0;
  };
}

export function restoreEmbrace(scene, actor, snapshot, actors) {
  const { name, age, left, manual, forced } = snapshot;
  if (!['tietie_walk', 'tietie'].includes(name) || !Number.isFinite(age) || age < 0 ||
      !Number.isFinite(left) || left <= 0 || left + age > EMBRACE_SECONDS + .001 ||
      embraceDisabled(scene, forced)) return false;
  const player = scene.player;
  let steps;
  if (name === 'tietie_walk') {
    if (!Array.isArray(snapshot.steps) || snapshot.steps.length !== 2) return false;
    steps = snapshot.steps.map(step => ({ actor: actors.get(step?.id), route: step?.route }));
    if (!steps.some(step => step.actor === player) || !steps.some(step => step.actor === actor) ||
        steps.some(step => !Array.isArray(step.route) || step.route.length > 3 || step.route.some(p =>
          !Number.isFinite(p?.x) || !Number.isFinite(p?.y) || !isWalkable(p, step.actor.radius, FLOOR, scene.boxes)))) return false;
  } else if (distance(actor, player) > 78 || !lineClear(scene, actor, player)) return false;
  const action = { name, id: newLayoutId(), manual, forced, withPlayer: true, steps,
    since: scene.time - age, until: scene.time + left, start: point(player), slot: name === 'tietie' ? 'happy' : undefined };
  actor.intimacy = action;
  if (name === 'tietie') {
    requestTietieArt(scene, actor);
    const direction = Math.sign(actor.x - player.x) || player.facing;
    scene.startInteractionBeat(player, 'tietie_pair', left, { partner: actor, direction, autonomous: !manual });
    if (player.interactionBeat) player.interactionBeat.since = action.since;
    action.soundStarted = age >= .20;
    action.voiceStarted = age >= .94;
    bindEmbracePair(scene, actor, action);
  }
  return true;
}

export function stepIntimacy(scene, actor, dt) {
  const a = actor.intimacy;
  if (!a) return false;
  const manual = isManualIntimacy(actor);
  if (intimacyBlocked(scene, { manual }) || companionBusy(scene, actor) ||
      (embracePhases.has(a.name) && embraceDisabled(scene, a.forced)) ||
      (!manual && (scene.playerBusy || scene.companionMood?.(actor) === 'pensive'))) {
    cancelIntimacy(actor);
    return false;
  }
  const p = scene.player, d = distance(p, actor);
  const expired = scene.time + 1e-8 >= a.until;
  if (['tietie', 'tietie_walk'].includes(a.name) && (pairInterrupted(scene, actor) || isBeingPassed(actor, scene.actors))) {
    cancelIntimacy(actor);
    return true;
  }
  if (a.invitation === 'tietie' && (p.dash || p.manualWalking || distance(p, a.start) > 14)) {
    cancelIntimacy(actor);
    return true;
  }
  if (isBeingPassed(actor, scene.actors)) {
    actor.vx = actor.vy = 0;
    a.until += dt;
    if (a.peekUntil) a.peekUntil += dt;
    return true;
  }
  switch (a.name) {
    case 'beckon':
      if (expired || (a.sofa ? p.seat?.item !== a.sofa : distance(p, a.start) > 45) ||
          a.blocked >= (a.stopAfter || .6) || (a.noPath && scene.time - a.noPath >= .4)) {
        if (actor.transition?.entering && actor.transition.reservation === a.pendingSeat) scene.stand(actor, { checked: true });
        cancelIntimacy(actor);
      } else if (scene.time - a.since < .38) {
        return true;
      } else if (a.sofa ? actor.seat?.item === a.sofa : distance(actor, a.target) <= 1) {
        phase(scene, actor, a.sofa ? 'shoulder' : 'beckon_arrived', 1.4, 'happy');
        if (!a.sofa) faceTarget(actor, p);
      } else if (a.sofa && !a.pendingSeat && !scene.requestSeat(actor, a.sofa)) {
        cancelIntimacy(actor);
      } else if (a.sofa && !a.pendingSeat) {
        a.pendingSeat = actor.pendingSeat;
      } else if (advance(scene, actor, a.target, 145, dt, Boolean(a.sofa)) &&
          a.sofa && !actor.route.length && actor.pendingSeat === a.pendingSeat) {
        scene.beginSeatTransition(actor, actor.pendingSeat, true);
      }
      return true;
    case 'tietie_walk': {
      if (expired) {
        cancelIntimacy(actor);
        if (a.manual && scene.canUserPat(actor, { hysteresis: true })) scene.finishPat(actor, undefined, { allowTietie: false });
        return true;
      }
      const step = a.steps.find(({ route }) => route.length);
      if (!step) {
        embrace(scene, actor);
        return true;
      }
      const { actor: mover, route } = step;
      const target = route[0];
      const remaining = distance(mover, target);
      if (remaining <= .01) {
        route.shift();
        setEntityState(mover, 'idle');
        mover.moveBlend = 0;
      } else if (safeStep(scene, mover, { x: (target.x - mover.x) / remaining, y: (target.y - mover.y) / remaining },
        Math.min(remaining, 155 * dt, 6))) {
        setEntityState(mover, 'move');
        mover.walkPhase += dt * 13;
        mover.moveBlend = Math.min(1, mover.moveBlend + dt * 8);
      }
      return true;
    }
    case 'tietie': {
      const pair = resolveTietiePair(scene.playerSkin, actor.spriteSet ?? actor.resident);
      if (pair && scene.time - a.since >= .13 &&
          (a.pairArtReady?.c1 !== pair.c1 || a.pairArtReady?.c2 !== pair.c2 || !a.pairArtReady.loaded)) {
        const assets = scene.context.assets;
        a.pairArtReady = { c1: pair.c1, c2: pair.c2, loaded: [pair.c1, pair.c2].every(id => !!assets?.get(id)?.image) };
      }
      if (d > 78) cancelIntimacy(actor);
      break;
    }
    case 'invite_approach':
      if (expired || p.seat || p.transition || p.dash || p.z > 6 || distance(p, a.start) > 24 ||
          a.blocked >= (a.stopAfter || .25) || (a.noPath && scene.time - a.noPath >= .25)) {
        cancelIntimacy(actor);
      } else if (distance(actor, a.target) <= 1 && lineClear(scene, actor, p)) {
        faceTarget(actor, p);
        phase(scene, actor, 'invite_offer', 4, 'happy', a.invitation === 'tietie' ? undefined : a.invitation);
        if (a.invitation === 'tietie') return true;
        const speaker = scene.furniture.find(item => item.kind === 'music-speaker');
        a.hintFacing = a.invitation === 'inviteMusic' && speaker ?
          Math.sign(speaker.x - actor.x) || actor.facing : 1;
        if (actor.reaction) actor.reaction.until = a.until;
        scene.discoverBond?.(actor, a.invitation);
      } else advance(scene, actor, a.target, 132, dt);
      return true;
    case 'invite_offer':
      if (d > 94 || p.dash || p.transition || (a.invitation === 'tietie' && distance(p, a.start) > 14)) cancelIntimacy(actor);
      break;
  }
  if (expired) cancelIntimacy(actor);
  return true;
}

export function intimacyPat(scene, actor, repeat, { forced = false, chat = false } = {}) {
  const a = actor.intimacy;
  if (a?.manual && ['tietie_walk', 'tietie'].includes(a.name)) return 'active';
  if (canComfort(actor)) {
    cancelIntimacy(actor);
    faceTarget(actor, scene.player);
    return null;
  }
  cancelIntimacy(actor);
  const p = scene.player;
  if (!repeat || scene.playerBusy || companionBusy(scene, actor) || intimacyBlocked(scene, { manual: true }) || (!chat && level(scene, actor) < BOND_ACTION_LEVELS.tietie) || embraceDisabled(scene, forced) || scene.lightChatShow || !standing(actor) || !standing(p) ||
      p.manualWalking || p.route.length ||
      scene.companions.some(other => ['tietie_walk', 'tietie'].includes(other.intimacy?.name))) return null;
  const plan = embracePlan(scene, actor, true);
  if (!plan) return null;
  scene.handTrain?.remove(actor);
  actor.reaction = null;
  actor.userPatUntil = 0;
  actor.interactionBeat = p.gesture = null;
  actor.intimacy = { id: newLayoutId(), manual: true, withPlayer: true, forced, start: point(p) };
  requestTietieArt(scene, actor);
  beginEmbraceWalk(scene, actor, plan);
  return 'tietie';
}

export const canComfort = actor => actor?.intimacy?.name === 'tease_upset';
