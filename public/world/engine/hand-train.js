import { autonomousRandom, personalityOf } from './intimacy-actions.js';
import { clearSegment, findPath } from './collision.js';
import { setEntityState, transformedSpriteBounds } from './entities.js';
import { groundMotionClear, isBeingPassed, setFacing, WALK_SPEED } from './movement.js';
import { FLOOR } from './room-geometry.js';

const SAMPLE = 6;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const point = ({ x, y }) => ({ x, y });
const gap = (a, b) => Math.max(40, a.radius + b.radius + 4);
function stop(actor) {
  actor.vx = actor.vy = actor.moveBlend = 0;
  if (!actor.seat && !actor.transition) setEntityState(actor, 'idle');
}

export function linkedArms(index,count,native,step=0) {
  const joints={};
  if(index>0)joints[native<0?'arm_l':'arm_r']={angle:native*(-.30-.09*step),dy:-7};
  if(index+1<count)joints[native<0?'arm_r':'arm_l']={angle:native*(.32+.08*step),dy:-7};
  return joints;
}

export class HandTrain {
  members = [];
  links = new Map();
  trail = [];
  standTime = 0;
  musicWeight = 0;

  constructor(scene) { this.scene = scene; }
  has(actor) { return this.links.has(actor); }
  same(a, b) {
    const p = this.scene.player;
    return this.members.length > 0 && (a === p || this.has(a)) && (b === p || this.has(b));
  }

  canJoin(actor) {
    const scene = this.scene, p = scene.player;
    if (this.has(actor) || p.seat || p.transition || p.pendingSeat || p.dash ||
        actor.transition?.entering || actor.dash || isBeingPassed(actor, scene.actors)) return false;
    if (actor.seat || actor.transition) {
      const reservation = actor.transition?.reservation ?? actor.seat;
      const exit = actor.transition?.to ?? reservation.slot.exit;
      if (!scene.seatTransitionPathClear(actor, reservation, exit, false) ||
          !groundMotionClear(actor, exit, scene.actors)) return false;
    }
    return true;
  }

  join(actor, hop) {
    const scene = this.scene, p = scene.player;
    if (!this.canJoin(actor)) return false;
    if (actor.seat && !actor.transition) {
      scene.stand(actor, { checked: true });
      if (!actor.transition && actor.seat) return false;
    }
    this.rally = null;
    scene.endSocial(actor);
    scene.endVisit(actor);
    scene.flushPlayerPush(actor);
    actor.route = [];
    actor.pendingSeat = actor.walkGoal = actor.playerPush = actor.pushContest = actor.nudgeYield = null;
    actor.walkDoor = actor.walkYield = null;
    actor.leisureWalking = actor.musicListening = false;
    stop(actor);
    this.members.push(actor);
    this.links.set(actor, { since: scene.time, hop, blocked: 0, planAt: 0, route: [], offset: this.length(), cues: [] });
    if (!this.trail.length) {
      this.tip = point(p);
      this.trail.push(this.tip);
    }
    const head = this.trail[0];
    const radius = Math.max(p.radius, ...this.members.map(row => row.radius));
    const available = this.trail.reduce((sum, row, i) => i ? sum + distance(row, this.trail[i - 1]) : sum, 0);
    if (available < this.length() && distance(head, actor) >= SAMPLE &&
        clearSegment(head, actor, radius, FLOOR, scene.boxes)) this.trail.unshift(point(actor));
    return true;
  }

  remove(actor) {
    if (!this.links.delete(actor)) return;
    this.resetIdle(true);
    this.members.splice(this.members.indexOf(actor), 1);
    if (actor.bondGesture?.handTrain === this) actor.bondGesture = null;
    stop(actor);
    if (!this.members.length) {
      this.trail = [];
      this.tip = null;
      this.scene.effects.clearInteractions?.(this);
      this.gesture = null;
    }
  }

  // Rebuild a walkable line at the leader's landing spot. The old trail may
  // be on the other side of the room after a launch, even with a stationary leader.
  reform() {
    if (!this.members.length) return;
    const { player, boxes, actors } = this.scene;
    const blockers = actors.filter(row => row !== player && !this.has(row));
    const radius = Math.max(player.radius, ...this.members.map(actor => actor.radius));
    let bestSlots = -1, bestBlocked = Infinity, bestTravel = Infinity;
    let end = point(player);
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8;
      const dx = -player.facing * Math.cos(angle), dy = Math.sin(angle);
      let previous = player, tip = point(player);
      let offset = 0, slots = 0, blocked = 0, travel = 0;
      for (const actor of this.members) {
        offset += gap(previous, actor);
        const slot = { x: player.x + offset * dx, y: player.y + offset * dy };
        if (!clearSegment(player, slot, radius, FLOOR, boxes)) break;
        if (!groundMotionClear(actor, slot, blockers)) blocked++;
        travel += distance(actor, slot);
        slots++;
        tip = slot;
        previous = actor;
      }
      if (slots > bestSlots || (slots === bestSlots &&
          (blocked < bestBlocked || (blocked === bestBlocked && travel < bestTravel)))) {
        bestSlots = slots;
        bestBlocked = blocked;
        bestTravel = travel;
        end = tip;
      }
    }
    this.tip = point(player);
    this.trail = [end, this.tip];
    for (const link of this.links.values()) {
      delete link.rideOffset;
      Object.assign(link, { catchUp: true, blocked: 0, planAt: 0, route: [] });
    }
  }

  clear() {
    this.rally = null;
    if (this.gesture && this.scene.player.gesture === this.gesture) this.scene.player.gesture = null;
    for (const actor of [...this.members]) this.remove(actor);
  }

  prune() {
    const { player, companions } = this.scene;
    if (player.seat || player.pendingSeat || player.transition || (player.dash && !player.dash.automatic)) return this.clear();
    for (const actor of [...this.members]) {
      if (!companions.includes(actor) || this.scene.companionMood(actor) !== 'idle') this.remove(actor);
    }
  }

  length() {
    let previous = this.scene.player;
    let total = 0;
    for (const actor of this.members) {
      total += gap(previous, actor);
      previous = actor;
    }
    return total;
  }

  record() {
    const { player, boxes } = this.scene;
    const next = point(player);
    const moved = distance(next, this.tip);
    if (!moved) return 0;
    if (!clearSegment(this.tip, next, player.radius, FLOOR, boxes)) this.trail = [next];
    else {
      const last = this.trail.at(-1);
      if (!clearSegment(last, next, player.radius, FLOOR, boxes)) this.trail.push(this.tip);
      if (distance(this.trail.at(-1), next) >= SAMPLE) this.trail.push(next);
    }
    this.tip = next;
    const needed = Math.max(this.length(), ...this.members.map(a=>this.links.get(a).rideOffset || 0)) + SAMPLE;
    let total = distance(next, this.trail.at(-1));
    for (let i = this.trail.length - 1; i > 0; i--) {
      total += distance(this.trail[i], this.trail[i - 1]);
      if (total >= needed) {
        this.trail.splice(0, i - 1);
        break;
      }
    }
    return moved;
  }

  behind(offset, fallback) {
    let from = this.tip;
    for (let i = this.trail.length - 1; i >= 0; i--) {
      const to = this.trail[i];
      const length = distance(from, to);
      if (length >= offset) return { x: from.x + (to.x - from.x) * offset / length,
        y: from.y + (to.y - from.y) * offset / length };
      offset -= length;
      from = to;
    }
    const length = distance(from, fallback);
    if (length <= offset) return point(fallback);
    return { x: from.x + (fallback.x - from.x) * offset / length,
      y: from.y + (fallback.y - from.y) * offset / length };
  }

  mimic(gesture, target) {
    if (!this.members.length) return;
    this.resetIdle();
    this.gesture = gesture;
    const facing = this.scene.player.facing;
    const direction = target ? gesture.direction : { x: facing, y: 0 };
    const queuedAt = this.scene.time;
    this.members.forEach((actor, index) => {
      const { cues } = this.links.get(actor);
      const last = cues.at(-1);
      const interval = last ? queuedAt - last.queuedAt : Infinity;
      const cue = { name: gesture.name, direction, stage: gesture.stage, facing, queuedAt, at: queuedAt + index * .03 };
      if (interval < 1e-4) {
        cue.at = last.at;
        cues[cues.length - 1] = cue;
        return;
      }
      // After a link leaves, keep pending waves spaced by their original input intervals.
      if (last) cue.at = Math.max(cue.at, last.at + interval);
      cues.push(cue);
    });
  }

  step(dt, locked) {
    if (!this.members.length) return;
    const scene = this.scene;
    const playerLocked = locked.has(scene.player);
    const borrowing = scene.player.dash?.automatic || scene.player.autoDashLandedAt === scene.time;
    const moved = playerLocked ? 0 : this.record();
    const avoidLeader = borrowing || this.members.some(actor => this.links.get(actor).borrowing);
    const blockers = scene.actors.filter(actor => actor.transition ||
      (!this.has(actor) && (actor !== scene.player || avoidLeader)));
    let previous = scene.player;
    let offset = 0;
    for (const actor of [...this.members]) {
      const link = this.links.get(actor);
      const spacing = gap(previous, actor);
      offset += spacing;
      if (locked.has(actor)) {
        link.cues.length = 0;
        if (actor.bondGesture?.handTrain === this) actor.bondGesture = null;
        previous = actor;
        continue;
      }
      let due = 0;
      // A scheduled wave and the fixed clock can round to opposite sides of a tick.
      while (link.cues[due]?.at <= scene.time + 1e-9) due++;
      if (due) {
        const cue = link.cues[due - 1];
        link.cues.splice(0, due);
        setFacing(actor, cue.facing, { snapVisual: true });
        actor.bondGesture = { name: cue.name, since: scene.time, stage: cue.stage,
          direction: cue.direction, handTrain: this };
        link.cue = null;
      }
      if (playerLocked) {
        if (!actor.transition) stop(actor);
        previous = actor;
        continue;
      }
      if (actor.transition) {
        scene.stepSeat(actor, dt);
        if (actor.seat && !actor.transition) {
          this.remove(actor);
          offset -= spacing;
        } else previous = actor;
        continue;
      }
      if(link.offset!==offset)delete link.rideOffset;
      if(link.rideOffset!=null && moved>.01){
        link.rideOffset+=Math.sign(offset-link.rideOffset)*Math.min(moved*.25,Math.abs(offset-link.rideOffset));
        if(link.rideOffset===offset)delete link.rideOffset;
      }
      const target = this.behind(link.rideOffset??offset, actor);
      const error = distance(actor, target);
      // The train can wait for the same crowd the player just passed to clear.
      if (borrowing) link.borrowing = true;
      else if (error <= 12) link.borrowing = false;
      // Finish a catch-up after the leader stops, including a slot change when
      // a car in front leaves. Cars already in formation plant their feet.
      link.catchUp = error >= 2 && (link.catchUp || error > 60 || link.offset !== offset);
      link.offset = offset;
      const attempting = error >= 2 && (moved > .01 || link.catchUp);
      const progress = attempting && this.follow(actor, target, link, dt, blockers);
      if (!progress) stop(actor);
      const separated = Math.max(distance(actor, previous), error) > 150;
      link.blocked = attempting && !progress && separated ? link.blocked + dt : 0;
      if (link.blocked >= 1.2 && !link.borrowing) {
        this.remove(actor);
        offset -= spacing;
      } else previous = actor;
    }
    this.stepIdle(dt,moved,locked);
  }

  finishIdleReaction(restoreFacing) {
    const event=this.reaction;
    if(restoreFacing && event?.savedFacing){
      event.actors.forEach((actor,i)=>setFacing(actor,event.savedFacing[i]));
    }
    this.reaction=null;
  }

  turnIdleActors() {
    const event=this.reaction;
    if(!event?.savedFacing)return;
    const age=this.scene.time-event.start;
    event.actors.forEach((actor,i)=>{
      if(event.kind==='pair' && age<i*.12)return;
      const target=event.kind==='pair'?event.actors[1-i]:this.scene.player;
      const toward=Math.sign(target.x-actor.x)||(i?-event.savedFacing[0]:event.savedFacing[0]);
      const u=age/event.duration;
      let facing=toward;
      if(event.kind==='tsundere' && u<.48)facing=-toward;
      if(event.kind==='peek')facing=u<.52?-event.savedFacing[i]:event.savedFacing[i];
      if(actor.facing!==facing)setFacing(actor,facing);
    });
  }

  resetIdle(restoreFacing=false) {
    this.finishIdleReaction(restoreFacing);
    this.standTime=this.musicWeight=0;
    this.lastIdleActor=null;
    this.nextIdleAt=undefined;
  }

  stepIdle(dt,moved,locked) {
    const s=this.scene,p=s.player;
    const walking=moved>.01 || p.manualWalking || p.pushIntent;
    const yielding=walking || locked.has(p) || p.z || p.dash || p.jumpRequested || p.bondGesture ||
      p.gesture || s.playHold || s.playShow || s.lightChatShow || this.members.some(a=>a.gesture||a.bondGesture);
    if(yielding || s.context.motion===false || s.playerBusy || s.state.workbenchAttention ||
        s.isIntimacyBlocked({manual:true})){
      this.resetIdle(!yielding);
      return;
    }
    const random=()=>autonomousRandom(s,'handTrainIdle');
    this.standTime+=dt;
    const music=this.standTime>=1.2 && s.context.musicPlaying?.();
    this.musicWeight=Math.max(0,Math.min(1,this.musicWeight+(music?dt/.8:-dt/.18)));
    const eligible=a=>!locked.has(a)&&!a.transition&&!this.links.get(a).catchUp;
    const canGlance=(a,b)=>eligible(a)&&eligible(b)&&distance(a,b)<105&&clearSegment(a,b,4,FLOOR,s.boxes);
    const event=this.reaction;
    if(event){
      if(!event.actors.every(eligible))this.finishIdleReaction(false);
      else if(s.time>=event.start+event.duration || event.kind==='pair' && !canGlance(...event.actors))
        this.finishIdleReaction(true);
      else this.turnIdleActors();
    }
    this.nextIdleAt??=2.5+1.5*random();
    if(this.reaction || this.standTime<this.nextIdleAt)return;
    const ready=this.members.filter(eligible);
    if(!ready.length)return;
    const pick=rows=>rows[Math.min(rows.length-1,Math.floor(random()*rows.length))];
    const choices=ready.filter(a=>a!==this.lastIdleActor);
    const pairs=this.members.slice(0,-1).filter((a,i)=>canGlance(a,this.members[i+1]));
    let actors,kind;
    if(this.standTime>=5 && pairs.length && random()<.28){
      const first=pick(pairs);
      actors=[first,this.members[this.members.indexOf(first)+1]];
      kind='pair';
    }else{
      const actor=pick(choices.length?choices:ready);
      actors=[actor];
      kind=random()<.20?'peek':personalityOf(actor);
    }
    this.lastIdleActor=actors.at(-1);
    const turning=['tsundere','pair','peek'].includes(kind);
    this.reaction={actors,kind,start:s.time,duration:1.3+.6*random(),
      savedFacing:turning?actors.map(actor=>actor.facing):null};
    this.turnIdleActors();
    this.nextIdleAt=this.standTime+2.5+1.5*random();
  }

  follow(actor, target, link, dt, blockers) {
    const { boxes, time } = this.scene;
    const clear = next => clearSegment(actor, next, actor.radius, FLOOR, boxes);
    if (distance(actor, target) < 2) return false;
    if (clear(target)) link.route = [];
    else if (time >= link.planAt) {
      link.route = findPath(actor, target, actor.radius, FLOOR, boxes);
      link.planAt = time + .24;
    }
    while (link.route.length && distance(actor, link.route[0]) < 2) link.route.shift();
    const to = link.route[0] ?? target;
    const length = distance(actor, to);
    if (!length) return false;
    const speed = Math.min(415, WALK_SPEED + distance(actor, target) * 4);
    const stride = Math.min(speed * dt, length);
    const ux = (to.x - actor.x) / length, uy = (to.y - actor.y) / length;
    for (const angle of [0, .55, -.55, 1.05, -1.05]) {
      const dx = (ux * Math.cos(angle) - uy * Math.sin(angle)) * stride;
      const dy = (uy * Math.cos(angle) + ux * Math.sin(angle)) * stride;
      const next = { x: actor.x + dx, y: actor.y + dy };
      if (!clear(next) || !groundMotionClear(actor, next, blockers, { from: actor.previous ?? actor })) continue;
      Object.assign(actor, next, { vx: dx / dt, vy: dy / dt });
      if (actor.bondGesture?.handTrain !== this && Math.abs(dx) > .6) setFacing(actor, dx);
      actor.moveBlend = Math.min(1, actor.moveBlend + dt * 9);
      actor.walkPhase += stride * Math.PI / (actor.gaitStride ?? 72);
      setEntityState(actor, 'move');
      return true;
    }
    return false;
  }

  rallyPose(age, facing, native) {
    if (age < 0 || age >= .48) return null;
    const flight = Math.max(0, Math.min(1, (age - .07) / .33));
    const lift = 4 * flight * (1 - flight);
    const amount = Math.min(1, age / .12, (.48 - age) / .13);
    const squash = age < .07 ? Math.sin(Math.PI * age / .07) :
      age > .40 ? Math.sin(Math.PI * (age - .40) / .08) : 0;
    return { amount, z: 23 * lift, squash: squash * .085, lean: facing * .055 * amount,
      joints: { [native < 0 ? 'arm_l' : 'arm_r']: { angle: -native * 2.65 * amount, dy: -14 * amount } } };
  }

  pose(actor, native) {
    if (!this.members.length || (actor !== this.scene.player && !this.has(actor))) return null;
    const index = this.members.indexOf(actor);
    const joints=linkedArms(index+1,this.members.length+1,native);
    const link = this.links.get(actor);
    const t = (this.scene.time - (link?.since ?? -Infinity)) / .38;
    const z=t>=0 && t<1 && !actor.transition ? Math.sin(t*Math.PI)*link.hop : 0;
    const w=Math.min(1,Math.max(0,(this.standTime-.45)/.55));
    if(!w || link?.catchUp || actor.transition || actor.gesture || actor.bondGesture)return {joints,z};
    const phase=this.standTime*(2.3+.07*((index+1)%4))-index*.81;
    const sway=Math.sin(phase)*w;
    const beat=Math.sin(this.standTime*4.3-index*.23)*this.musicWeight;
    for(const joint of Object.values(joints))joint.angle+=native*(.092*sway+.055*beat);
    let lean=.018*sway+.034*beat, head=.028*sway+.09*beat, lift=0, squash=.016*beat, happy=false, tail=0;
    const event=this.reaction, slot=event?.actors.indexOf(actor)??-1;
    if(slot>=0){
      const u=Math.max(0,Math.min(1,(this.scene.time-event.start-slot*.12)/(event.duration-(event.kind==='pair'?.12:0))));
      const envelope=Math.sin(Math.PI*u)**2;
      const target=event.kind==='pair'?event.actors[1-slot]:this.scene.player;
      const look=(Math.sign(target.x-actor.x)||actor.facing)*native*actor.facing;
      switch(event.kind){
        case 'energetic':case 'clingy':
          lift=(event.kind==='energetic'?10:7.5)*envelope;
          squash=.038*envelope*Math.cos(4*Math.PI*u);
          tail=.26*envelope*Math.sin(4*Math.PI*u);break;
        case 'tsundere':
          head+=look*.18*envelope*Math.tanh((u-.5)*9);
          tail=.25*envelope*Math.sin(2*Math.PI*u);break;
        case 'chill':
          head+=.10*envelope*Math.sin(2*Math.PI*u);
          lean+=.045*envelope;tail=.27*envelope*Math.sin(2*Math.PI*u);break;
        case 'peek':head+=look*.14*envelope*Math.cos(2*Math.PI*u);break;
        default:head+=look*(event.kind==='cool'?.085:.16)*envelope;break;
      }
      happy=envelope>(event.kind==='cool'?.85:.39) && event.kind!=='peek' && (event.kind!=='tsundere'||u>.58);
    }
    joints.head={angle:head};joints.tail={angle:tail};
    return {joints,z:z+lift,lean,squash,happy,rigHappy:happy};
  }

  draw(ctx, rows, motion, evening) {
    if (!this.members.length) return;
    const sprites = new Map(rows.filter(row => !row.entity.kind).map(row => [row.entity.original, row]));
    let previous = sprites.get(this.scene.player);
    ctx.save();
    ctx.fillStyle = evening ? '#ffe2aa' : '#eeb86b';
    this.members.forEach((actor, index) => {
      const current = sprites.get(actor);
      const leader = previous?.entity.original;
      if (leader && current && distance(leader, actor) < 105 &&
          clearSegment(leader, actor, 4, FLOOR, this.scene.boxes)) {
        const from = previous.bounds ?? transformedSpriteBounds(previous.transform);
        const to = current.bounds ?? transformedSpriteBounds(current.transform);
        const y = from.y + from.height * .63;
        const end = to.y + to.height * .63;
        for (let i = 0; i < (motion ? 3 : 1); i++) {
          const t = motion ? .42 + i * .08 : .5;
          const x = previous.transform.x + (current.transform.x - previous.transform.x) * t;
          const pulse = motion ? Math.sin(this.scene.time * 5 - index * .7 + i) : 0;
          ctx.globalAlpha = .50 + pulse * .15;
          ctx.beginPath();
          ctx.arc(x, y + (end - y) * t - pulse, i === 1 ? 2.1 : 1.45, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      previous = current;
    });
    ctx.restore();
  }
}
