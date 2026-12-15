import { linkedArms } from './hand-train.js';
import { advanceTrain, brakeAt, dominoStepFor, parkTrain, planTrainTrack } from './train-track.js';
import { stableCompanionIdentity } from '../catalog.js';
import { FLOOR } from './room-geometry.js';
import { clearSegment, isWalkable } from './collision.js';
import { companionBusy, faceTarget, personalityOf } from './intimacy-actions.js';
import { createCompanionMood, soothePensiveLightly } from './companion-mood.js';
import { itemDeclineLine } from './bond-dialogue.js';
import { BOND_ACTION_LEVELS, defaultPersonalityFor, recordedMemory } from './bond-pack.js';
import { POCKET_ITEMS, pocketResponse } from './pocket-items.js';

export const shows = {
  chiikawa_pat_back: ['patBack',2.9,2,'patBack',.805],
  share_onigiri: ['shareOnigiri',3.4,2,'riceBite',.92],
  chiikawa_step_practice: ['stepPractice',3.5,2,'stepPractice',.56],
  chiikawa_pajama_dance: ['pajamaDance',4,4,'pajamaDance',.56],
  kirby_air_bullet: ['airBullet',2.5,2,'airPuff',.36],
  kirby_friend_train: ['friendTrain',3.5,4,'trainWhistle',.16],
  ...Object.fromEntries(Object.entries(POCKET_ITEMS).map(([id, item]) =>
    [id, [item.memory, 3.5, 2, 'pocketSelect', .65]])),
};
export const showForMemory = Object.fromEntries(Object.entries(shows).map(([id,[key]])=>[key,id]));
showForMemory.whiteOnigiri = 'share_onigiri';
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
export const clamp=t=>Math.min(1,Math.max(0,t));
const rise=(t,a,b)=>{const u=clamp((t-a)/(b-a));return u*u*(3-2*u)};
export const wave=(t,a,b)=>Math.sin(Math.PI*clamp((t-a)/(b-a)));
const gate=(t,a,b,c,d)=>rise(t,a,b)*(1-rise(t,c,d));
const still=a=>a && !a.seat&&!a.pendingSeat&&!a.transition&&!a.dash&&!a.visit&&!a.social&&!a.intimacy&&!a.bondGesture;
export const fish=a=>stableCompanionIdentity(a?.resident??{})==='deepseek';
function candidates(s,target,debug=false){
  return [target,...s.companions.filter(a=>a!==target).sort((a,b)=>gap(s.player,a)-gap(s.player,b))]
    .filter(a=>still(a)&&!companionBusy(s,a)&&!a.z&&(debug||gap(s.player,a)<=265)&&
      (a===target||debug||s.companionMood(a)==='idle'));
}
export function chooseGentle(s,a){
  if(!a||!still(s.player)||!still(a)||s.player.z||s.playerBusy||s.roomBond?.reply?.until>s.time||a.userPatUntil>s.time||s.handTrain?.has(a)||s.roomBond?.highFive||s.roomBond?.visit||s.debugPreview)return;
  if(s.companionMood(a)==='pensive'||a.afterWorkUntil>s.time)return 'chiikawa_pat_back';
  if(s.companionMood(a)!=='idle')return;
  const available=candidates(s,a);
  if(s.context.musicPlaying?.()&&s.furniture.some(f=>f.kind==='music-speaker'&&gap(f,a)<200))
    return available.filter(b=>gap(s.player,b)<=220).length>=3?'chiikawa_pajama_dance':'chiikawa_step_practice';
}
export function rangedPlay(s){
  const p=s.player, heading=s.interactionHeading??{x:p.facing,y:0};
  if (!(p.z > 8)) return false;
  const a=candidates(s,null).find(b=>s.companionMood(b)==='idle'&&
    ((b.x-p.x)*heading.x+(b.y-p.y)*heading.y)>gap(b,p)*.52&&
    gap(b,p)>=55&&gap(b,p)<=230);
  return a&&startPlay(s,'kirby_air_bullet',a);
}
const trainPlans=new WeakMap();
function liveTrainPlan(s) {
  const team=s.handTrain?.members,p=s.player;
  if (!team || team.length<3 || p.seat || p.pendingSeat || p.dash || p.transition || p.z ||
      s.playerBusy || s.playShow || s.lightChatShow || s.state.workbenchAttention || s.isIntimacyBlocked({manual:true}) ||
      s.companions.some(a=>a.intimacy?.withPlayer && !['tease_playful','tease_playful_reply'].includes(a.intimacy.name)) ||
      team.some(a=>a.seat || a.pendingSeat || a.transition || a.dash || companionBusy(s,a) || s.companionMood(a)!=='idle') ||
      team[0].intimacy && !['tease_playful','tease_playful_reply'].includes(team[0].intimacy.name))return;
  // Rendering can ask more often than the fixed clock advances. Only reuse
  // geometry while every foot, obstacle and trail sample is identical.
  const stamp=JSON.stringify([p.facing,team.map(a=>a.id),s.actors.map(a=>[a.x,a.y,a.radius]),
    s.handTrain.trail.map(a=>[a.x,a.y]),s.boxes.map(b=>[b.left,b.right,b.top,b.bottom])]);
  const cached=trainPlans.get(s);
  if(cached?.stamp===stamp)return cached.plan;
  const plan=planTrainTrack(s,[p,...team]);
  trainPlans.set(s,{stamp,plan});
  return plan;
}
export function trainTrackClear(s) { return Boolean(liveTrainPlan(s)); }
const ITEM_MOOD_EFFECTS = {
  onigiri: { pensiveAdvance: 50, pensiveClingyCredit: true, sootheCooldown: 4 },
};

function canRespondToItem(s, actor) {
  if (!actor || !s.companions.includes(actor) || s.needsAttention(actor) ||
      gap(s.player, actor) > 140 || actor.z || actor.dash || actor.visit || actor.social ||
      actor.intimacy || actor.bondGesture || actor.userPatUntil > s.time) return false;
  const mood = s.companionMood(actor);
  return (mood === 'busy' || mood === 'pensive' && !actor.transition) && s.hasInteractionSight(actor);
}

function respondToItem(s, actor, itemId) {
  const mood = s.companionMood(actor), personality = personalityOf(actor);
  actor.bubbleIndices ??= Object.create(null);
  const key = `item:${itemId}:${mood}`;
  const index = actor.bubbleIndices[key] ?? 0;
  const text = itemDeclineLine(itemId, mood, personality, index);
  actor.bubbleIndices[key] = index + 1;
  actor.reaction = s.showBubble(actor, 'itemDecline', { text, duration: 2.4, tone: 'soft' });
  if (mood === 'busy') {
    s.startInteractionBeat?.(actor, 'busyPet', .42);
  } else {
    if (!actor.seat && !actor.pendingSeat && !actor.route?.length && Math.hypot(actor.vx ?? 0, actor.vy ?? 0) <= 4)
      faceTarget(actor, s.player);
    s.startInteractionBeat?.(actor, 'pensiveDecline', .78);
    const effect = ITEM_MOOD_EFFECTS[itemId];
    if (effect && actor.mood) soothePensiveLightly(actor.mood, personality, {
      advanceSeconds: effect.pensiveAdvance, clingyCredit: effect.pensiveClingyCredit,
      cooldown: effect.sootheCooldown, now: s.time, random: s.moodRandom,
    });
  }
  return true;
}

export function pocketTarget(s, previous) {
  let facing, closest;
  let facingDistance = Infinity, closestDistance = Infinity;
  for (const actor of s.companions) {
    if (actor.resident.welcome) continue;
    const distance = gap(s.player, actor);
    if (distance > 140) continue;
    if (distance < closestDistance || distance === closestDistance && actor === previous) {
      closest = actor;
      closestDistance = distance;
    }
    if (s.forwardAlignment(actor) < .16) continue;
    if (distance < facingDistance || distance === facingDistance && actor === previous) {
      facing = actor;
      facingDistance = distance;
    }
  }
  return facing ?? closest;
}

export function usePocketItem(s, id, target) {
  if (!Object.hasOwn(POCKET_ITEMS, id) || s.state.mode !== 'roam') return false;
  const p = s.player;
  if (s.playerBusy || s.handTrain?.members.length || s.handTrain?.rally) {
    s.context.toast?.(s.playerBusy ? '等忙完再一起玩吧' : '松开手再一起玩吧');
    return false;
  }
  if (!still(p) || p.z || Math.hypot(p.vx, p.vy) > 4 || p.walkGoal || p.manualWalking ||
      p.gesture || s.playShow || s.lightChatShow || s.lightChatLocksPlayer() || s.debugPreview || s.sofaWait ||
      s.roomBond?.highFive || s.roomBond?.visit || s.roomBond?.reply?.until > s.time ||
      s.companions.some(a => a.userPatUntil > s.time || a.intimacy?.withPlayer)) return false;
  if (target && s.companions.includes(target) && s.needsAttention(target)) return false;
  if (s.state.workbenchAttention || s.isIntimacyBlocked({ manual: true })) return false;
  if (canRespondToItem(s, target)) return respondToItem(s, target, id);
  if (!target || !s.companions.includes(target) || gap(p, target) > 140 || !still(target) || target.z ||
      s.companionMood(target) !== 'idle' || s.roomBond?.holdsListener(target)) {
    s.context.toast?.('附近没有空闲的伙伴');
    return false;
  }
  if (startPlay(s, id, target, { participants: [target] })) {
    s.cancelApproach();
    s.endDragWalk();
    return true;
  }
  s.context.toast?.('这里有点挤');
  return false;
}

export function shareRiceBall(s, preferred) {
  if (s.playerBusy || s.handTrain?.members.length || s.handTrain?.rally) {
    s.context.toast?.(s.playerBusy ? '等忙完再一起吃吧' : '松开手再一起吃吧');
    return false;
  }
  if (!still(s.player) || s.player.z || s.playShow || s.lightChatShow ||
      s.roomBond?.highFive || s.roomBond?.visit || s.roomBond?.reply?.until > s.time ||
      s.debugPreview ||
      s.companions.some(a=>a.userPatUntil>s.time || a.intimacy?.withPlayer) ||
      s.player.gesture || s.state.workbenchAttention || s.isIntimacyBlocked({manual:true})) return false;
  if (preferred && s.needsAttention(preferred)) {
    const facing = s.getBondTarget?.({ excludeAttention: true });
    preferred = facing && !s.needsAttention(facing) ? facing : null;
  }
  if (canRespondToItem(s, preferred)) return respondToItem(s, preferred, 'onigiri');
  const nearby = candidates(s, preferred).filter(a => gap(s.player,a) <= 140 && !s.needsAttention(a) &&
    s.companionMood(a) === 'idle' && !(a.userPatUntil > s.time) && !s.roomBond?.holdsListener(a));
  for (let first=0; first<nearby.length; first++) {
    for (const second of nearby.slice(first+1)) {
      if (gap(nearby[first],second)>165) continue;
      const pair=[nearby[first],second];
      if (startPlay(s,'share_onigiri',pair[0],{trio:true,participants:pair})) return true;
    }
  }
  for (const actor of nearby) {
    if (startPlay(s,'share_onigiri',actor,{participants:[actor]})) return true;
  }
  if (!nearby.length) {
    let closest = null, closestDistance = Infinity;
    for (const actor of s.companions) {
      const distance = gap(s.player, actor);
      if (distance >= closestDistance || !canRespondToItem(s, actor)) continue;
      closest = actor;
      closestDistance = distance;
    }
    if (closest) return respondToItem(s, closest, 'onigiri');
  }
  s.context.toast?.(nearby.length ? '这里有点挤' : '附近没有空闲的伙伴');
  return false;
}
export function startPlay(s,id,target,{debug=false,trio=false,participants}={}){
  const spec=shows[id], p=s.player;
  if(s.state.workbenchAttention||s.companions.some(a=>a.intimacy?.withPlayer && !['tease_playful','tease_playful_reply'].includes(a.intimacy.name)))return false;
  if(!spec||!target||!(still(p)||id==='kirby_friend_train'&&!p.seat&&!p.dash&&!p.transition)||s.playShow||s.playerBusy||s.lightChatShow||s.isIntimacyBlocked({manual:true}))return false;
  if(p.z>0 && id!=='kirby_air_bullet')return false;
  const train=id==='kirby_friend_train';
  const pool=train&&!debug?s.handTrain.members:participants??candidates(s,target,debug);
  const count=trio&&id==='share_onigiri'?3:spec[2];
  if(train&&!debug){
    const track=liveTrainPlan(s);
    if(!track||!pool.includes(target))return false;
    trainPlans.delete(s);
    const cast=[p,...pool],duration=Math.max(spec[1],brakeAt+(cast.length-1)*dominoStepFor(cast.length)+.9);
    s.cancelApproach();
    s.endDragWalk();
    p.route=[];p.walkGoal=null;
    s.handTrain.resetIdle();
    for(const a of cast){
      a.vx=a.vy=a.moveBlend=0;
      if(s.roomBond?.holdsListener(a))s.roomBond.interrupt(a);
      a.musicInterruptedUntil=Math.max(a.musicInterruptedUntil||0,s.time+duration);
    }
    s.playShow={id,cast,castIndex:new Map(cast.map((a,i)=>[a,i])),track,duration,side:p.facing,goals:cast.map(({x,y})=>({x,y})),start:s.time,age:0,debug};
    return true;
  }
  if(!pool.includes(target)||pool.length<count-1||(!debug&&gap(p,target)>265))return false;
  const cast=[p,...pool.slice(0,count-1)];
  if(cast.slice(1).some(a=>companionBusy(s,a)||(!debug&&id!=='chiikawa_pat_back'&&s.companionMood(a)!=='idle')))return false;
  const side=train?(Math.sign(p.x-target.x)||p.facing||1):(Math.sign(target.x-p.x)||p.facing||1);
  let spacings=[54];
  if(id==='chiikawa_pat_back')spacings=[56,54];
  if(id==='share_onigiri')spacings=[80,66,54];
  if(id==='kirby_air_bullet')spacings=[Math.min(190,gap(p,target))];
  if (!train && cast.length>2) cast.splice(1,cast.length-1,...cast.slice(1).sort((a,b)=>side*(a.x-b.x)));
  const center={x:cast.reduce((sum,a)=>sum+a.x,0)/count,y:cast.reduce((sum,a)=>sum+a.y,0)/count};
  if(cast.slice(1).some(a=>!clearSegment(p,a,5,FLOOR,s.boxes)))return false;
  const secure = placementCheck(s, cast);
  let goals;
  placement: for(const spacing of spacings)for(const shift of [0,-45,45,-90,90]){
    const spots=cast.map((a,i)=>({x:center.x+(i-(count-1)/2)*spacing*side*(train?-1:1),y:center.y+shift+(id==='chiikawa_pat_back'?(i?4:-4):(i%2)*4)}));
    const crosses = cast.some((a,i)=>cast.slice(i+1).some((b,j)=>{
      const last=spots[i+j+1], dx=a.x-b.x,dy=a.y-b.y;
      const vx=(spots[i].x-last.x)-dx,vy=(spots[i].y-last.y)-dy;
      const k=clamp(-(dx*vx+dy*vy)/(vx*vx+vy*vy||1));
      return Math.hypot(dx+k*vx,dy+k*vy)<Math.min(gap(a,b),a.radius+b.radius)-.1;
    }));
    if(!crosses&&spots.every((spot,i)=>secure(cast[i],cast[i],spot)&&(!train||secure(cast[i],spot,{x:spot.x+side*76,y:spot.y})))){goals=spots;break placement;}
  }
  if(!goals)return false;
  for(const a of cast.slice(1)) if(s.roomBond?.holdsListener(a)) s.roomBond.interrupt(a);
  for(const a of cast) a.musicInterruptedUntil=Math.max(a.musicInterruptedUntil||0,s.time+spec[1]);
  const heights=cast.map(a=>s.context.assets.get(a.spriteSet?.idle ?? (a === s.player ? s.playerSkin?.idle : s.spriteFor?.(a)?.id))?.recommendedHeightPx??a.height??136);
  s.playShow={id,cast,castIndex:new Map(cast.map((a,i)=>[a,i])),goals,side,start:s.time,age:0,heights,debug};
  if (Object.hasOwn(POCKET_ITEMS, id)) {
    const item = POCKET_ITEMS[id];
    const bond = s.state.bonds?.[target.resident.companionId];
    const level = bond?.level ?? 1;
    const personality = personalityOf(target);
    const exclusive = stableCompanionIdentity(target.resident) === item.identity && (debug || level >= BOND_ACTION_LEVELS[item.memory]);
    const variant = exclusive && item.familiar && level >= 4 ? 'familiar' : undefined;
    const collected = exclusive && Boolean(recordedMemory(bond?.discoveries, item.memory));
    const defaultPersonality = personality === defaultPersonalityFor(item.identity);
    const line = exclusive && defaultPersonality
      ? variant ? item.familiar : collected ? item.repeat : item.line
      : pocketResponse(personality).line;
    Object.assign(s.playShow, { pocket: { personality, exclusive, variant, collected, line } });
  }
  return true;
}

function placementCheck(s, cast) {
  const others = s.actors.filter(a => !cast.includes(a));
  return (actor, from, to) => isWalkable(to, actor.radius, FLOOR, s.boxes) &&
    clearSegment(from, to, actor.radius, FLOOR, s.boxes) &&
    !others.some(other => {
      const dx = to.x - from.x, dy = to.y - from.y;
      const k = clamp(((other.x - from.x) * dx + (other.y - from.y) * dy) / (dx * dx + dy * dy || 1));
      return gap(other, { x: from.x + k * dx, y: from.y + k * dy }) < actor.radius + other.radius;
    });
}

function stepPocket(s, show, key, duration, sound, cue) {
  const [player, target] = show.cast;
  const { pocket, age } = show;
  const secure = placementCheck(s, show.cast);
  if (!still(player) || !still(target) || s.needsAttention(target) || s.companionMood(target) !== 'idle' ||
      !show.cast.every((actor, i) => secure(actor, actor, show.goals[i]))) return stopPlay(s);
  if (!show.sounded && age >= cue) {
    show.sounded = true;
    s.context.effectSound?.(sound, { source: 'user', actor: target, owner: show });
  }
  if (show.id === 'bubbles' && pocket.exclusive) {
    for (const [index, beat] of [1.15, 1.61].entries()) {
      if (age < beat || show.popCount > index) continue;
      show.popCount = index + 1;
      s.context.effectSound?.('bubbleTap', { actor: target, source: 'user', owner: show });
    }
  }
  if (!show.voiced && age >= 2.05) {
    show.voiced = true;
    target.reaction = show.reaction = s.showBubble(target, 'pocketItem', { text: pocket.line, duration: 2.4, tone: 'soft' });
  }
  if (pocket.exclusive && !pocket.collected && !show.debug && !show.photoTaken && age >= 2.78) {
    show.photoTaken = true;
    show.snapshot = s.context.capturePocketMemory?.(target);
  }
  if (age < duration) return;
  show.completed = true;
  if (pocket.exclusive && !pocket.collected && !show.debug) {
    s.discoverBond(target, key, { pocket: true, snapshot: show.snapshot, variant: pocket.variant, quote: show.reaction?.text });
  }
  stopPlay(s);
}
const voiceCues = { patBack: 2.12, stepPractice: 3.12, pajamaDance: 3.31, airBullet: 1.18, friendTrain: 2.10 };
export function stopPlay(s) {
  const show = s.playShow;
  if (show && (show.pocket ? !show.completed : show.age < (show.duration ?? shows[show.id][1]))) {
    show.cancelled = true;
    s.context.stopSoundOwner?.(show);
    if (show.reaction && show.cast[1].reaction === show.reaction) show.cast[1].reaction = null;
  }
  if (show?.track) parkTrain(s, show);
  s.playShow = null;
  s.playHold = null;
}
export function stepPlay(s){
  const h=s.playShow;if(!h)return;
  if(s.playerBusy||s.state.workbenchAttention||s.state.mode!=='roam'||s.isIntimacyBlocked({manual:true}))return stopPlay(s);
  const companions=new Set(s.companions);
  if(h.cast.some(a=>a.dash||a.transition||a!==s.player&&(!companions.has(a)||companionBusy(s,a))))return stopPlay(s);
  h.age=s.time-h.start;
  if(h.track && (h.cast.length!==s.handTrain.members.length+1 ||
      h.cast.slice(1).some((a,i)=>a!==s.handTrain.members[i]||s.companionMood(a)!=='idle') ||
      !advanceTrain(s,h)))return stopPlay(s);
  const [key,duration,,sound,cue]=shows[h.id];
  if (h.pocket) return stepPocket(s, h, key, duration, sound, cue);
  const voice = actor => s.context.voice?.(actor, key, 'interaction', undefined, undefined, { owner: h });
  if (!h.sounded && h.age >= cue) {
    h.sounded = true;
    s.context.effectSound?.(sound, { source: 'user', actor: h.cast[1], owner: h,
      ...(key === 'shareOnigiri' ? { bite: 1 } : {}) });
  }
  if (key === 'shareOnigiri') {
    const fishActor = h.cast.slice(1).find(fish);
    if (!h.secondBite && h.age >= 2.20) {
      h.secondBite = true;
      s.context.effectSound?.('riceBite', { source: 'user', actor: h.cast[0], owner: h, bite: 2 });
      if (!fishActor) voice(h.cast[1]);
    }
    if (fishActor && !h.thirdCue && h.age >= 2.75) {
      h.thirdCue = true;
      s.context.effectSound?.('riceBite', { source: 'user', actor: fishActor, owner: h, bite: 3 });
      voice(fishActor);
    }
  } else if (!h.voiced && h.age >= voiceCues[key]) {
    h.voiced = true;
    voice(h.cast[1]);
  }
  if(h.age<(h.duration??duration))return;
  for(const a of h.cast.slice(1)){
    if(key==='patBack'){a.mood=createCompanionMood(s.moodRandom,{initial:'idle'});a.afterWorkUntil=0;}
    if(key==='shareOnigiri'){if(fish(a))s.discoverBond(a,'whiteOnigiri');}
    if(key!=='airBullet')s.discoverBond(a,key);
  }
  stopPlay(s);
}
export function playTime(h){
  if(h.track)return h.age;
  let t=h.age;const id=h.id;
  const stop={kirby_air_bullet:[1.18,.045],kirby_friend_train:[2.1,.08]}[id];
  if(stop&&t>stop[0])t-=Math.min(stop[1],t-stop[0]);
  return t;
}
export function eatingBeat(t) {
  const first=gate(t,.30,.84,.99,1.34);
  const second=gate(t,1.56,2.12,2.27,2.64);
  return {lift:first+second, bites:Number(t>=.92)+Number(t>=2.20),
    chew:wave(t,1.05,1.27)+wave(t,1.28,1.48)+wave(t,2.32,2.57)+wave(t,2.61,2.86)};
}
export function playPose(h,a,native=-1){
  if(!h)return null;
  const i=h.castIndex.get(a);if(i===undefined)return null;
  const t=playTime(h),id=h.id,side=h.side,duration=h.duration??shows[id][1];
  const settle=gate(t,0,.48,duration-.46,duration);
  let x=(h.goals[i].x-a.x)*settle,y=(h.goals[i].y-a.y)*settle,z=0,squash=0,lean=0,head=0,arm=0,step=0,tail=0;
  let happy=false,front=0,rear=0,bend=0,grip,pocketFacing;
  if (h.pocket) {
    const response = pocketResponse(h.pocket.personality);
    const hand = i ? gate(t, 1.12, 1.66, 2.85, 3.35) : gate(t, .22, .72, 1.34, 1.72);
    front = -hand * (i ? .56 + response.reach : .96);
    bend = -.56 * hand;
    head = i ? response.nod * wave(t, 1.34, 2.8) : .09 * hand;
    z = i ? response.lift * wave(t, 2.10, 2.66) : 0;
    happy = i && t >= 2.05;
    if (id === 'bubbles' && i && h.pocket.exclusive) {
      tail = .35 * (wave(t, .92, 1.28) - wave(t, 1.35, 1.74));
      happy = t >= .92;
      const familiar = h.pocket.variant === 'familiar';
      front = -.94 * gate(t, familiar ? 1.82 : 2.02, 2.23, 2.8, 3.23);
      lean = -side * (familiar ? .13 : .055) * wave(t, 1.86, 3.4);
      head = .13 * wave(t, 2.4, 3.4);
    }
    if (id === 'bookmark' && i) {
      head += .21 * gate(t, 1.38, 1.78, 2.45, 3.02);
      if (h.pocket.exclusive) front -= .55 * wave(t, 2.25, 3.22);
    }
    if (id === 'note' && i && h.pocket.exclusive && t >= 1.73 && t < 2.97) {
      pocketFacing = side;
      happy = false;
      head += .19;
      rear = -.66 * gate(t, 1.73, 2.06, 2.77, 2.97);
    }
    if (id === 'paperPlane') {
      const catchBeat = h.pocket.exclusive && t >= 2.32;
      if ((i && !catchBeat) || (!i && catchBeat)) {
        front -= .64 * wave(t, catchBeat ? 2.55 : 1.35, catchBeat ? 3.42 : 2.25);
        bend -= .29 * wave(t, catchBeat ? 2.55 : 1.35, catchBeat ? 3.42 : 2.25);
      }
    }
  }
  switch(id){
    case 'chiikawa_pat_back':{const pat=wave(t,.64,.97)+wave(t,1.15,1.47)+wave(t,1.68,2);
      front=i?0:-.79-.12*pat;bend=i?0:-.72+.18*pat;rear=i?0:.055;head=i?.21*(1-rise(t,1.1,2.1)):.06;lean=(i?-.04:.08)*side;happy=i&&t>1.9;break;}
    case 'share_onigiri':{const {lift,bites,chew}=eatingBeat(t);
      grip={width:8,biteOffset:t<1.5?8:6,y:.58-.13*lift,weight:settle};head=.07*lift+.045*chew;squash=.029*chew;
      happy=bites>0 && lift<.8;
      if(i&&fish(a)){if(t>2.72){grip=null;happy=true;}tail=.31*Math.sin(t*39);z=9*(wave(t,2.56,2.84)+wave(t,2.86,3.16));}break;}
    case 'chiikawa_step_practice':case 'chiikawa_pajama_dance':{
      const delayed=id==='chiikawa_step_practice'&&i?.20:0;
      step=wave(t,.32+delayed,.8+delayed)-wave(t,.88+delayed,1.34+delayed)+wave(t,1.86,2.36)-wave(t,2.44,2.94);
      x+=8*step;arm=.30;z=3*Math.abs(step)+11*wave(t,3,3.47);happy=t>1.85;break;}
    case 'kirby_air_bullet':squash=i?0:.08*wave(t,.43,.55);head=i?-.13*wave(t,1.18,1.65):.06;x+=i*side*6*wave(t,1.18,2);happy=i&&t>1.2;break;
    case 'kirby_friend_train':if(h.track){
      const brake=brakeAt+i*dominoStepFor(h.cast.length), run=gate(t,.8,1.02,brake-.15,brake);
      const phase=t*12-i*.62, prep=.23*i/h.cast.length;
      x=y=0;
      z=7*wave(t,.05+prep,.4+prep)+6*Math.abs(Math.sin(phase))*run;
      step=Math.sin(phase)*run;
      squash=.16*wave(t,brake,brake+.24)-.045*wave(t,brake+.24,brake+.42);
      lean=(.032*step+.085*wave(t,brake,brake+.28))*a.facing;
      happy=t>=brake && t<duration-.12;break;
    }
      x+=46*side*gate(t,.85,2.1,2.7,3.43);
      z=10*wave(t,.13+i*.14,.50+i*.14)+5*Math.abs(Math.sin(t*9))*gate(t,.8,1,2.03,2.12);
      squash=.13*wave(t,2.10+i*.075,2.52+i*.075);happy=true;break;
  }
  const facing=h.track?undefined:pocketFacing ?? (id==='kirby_friend_train'||!i?side:-side);
  const leading=native<0?'arm_l':'arm_r';
  const trailing=native<0?'arm_r':'arm_l';
  const arms=h.track?linkedArms(i,h.cast.length,native,step):front||rear
    ? {[leading]:{angle:native*front*settle},[trailing]:{angle:native*rear*settle}}
    : {arm_l:{angle:-arm*settle},arm_r:{angle:arm*settle}};
  if(grip)for(const arm of Object.values(arms))Object.assign(arm,{bend:0,forearmFront:true});
  if(bend)Object.assign(arms[leading],{bend:native*bend*settle,forearmFront:true});
  return {x,y,z,squash,lean,happy,rigHappy:Boolean(h.track&&happy),tail,step,facing,grip,holding:Boolean(grip),joints:{head:{angle:head},...arms,
    leg_l:{angle:.13*step,dy:-5*Math.max(0,step)},leg_r:{angle:-.13*step,dy:-5*Math.max(0,-step)},tail:{angle:tail}}};
}
