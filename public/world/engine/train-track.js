import { clearSegment, findPath } from './collision.js';
import { FLOOR } from './room-geometry.js';
import { setFacing, TURN_DURATION } from './movement.js';

export const brakeAt = 2.05, dominoStep = .072, DOMINO_MAX_SPAN = 1.3;
export const dominoStepFor = count => count <= 1 ? dominoStep : Math.min(dominoStep, DOMINO_MAX_SPAN / (count - 1));
const compactGap = (a,b) => Math.max(36,a.radius+b.radius+2);
const prepEnd = .78, launchAt = .8;
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const point = ({x,y}) => ({x,y});
const unit = n => Math.max(0,Math.min(1,n));
const smooth = n => unit(n)**2*(3-2*unit(n));
function projection(p,a,b) {
  const dx=b.x-a.x, dy=b.y-a.y;
  const u=unit(((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1));
  return {x:a.x+dx*u,y:a.y+dy*u,u};
}
function append(rail,p) {
  const last=rail.at(-1), length=last?distance(last,p):0;
  if (!last || length>.00001) rail.push({...point(p),s:(last?.s??0)+length});
}
function at(rail,s) {
  if(s<=0)return point(rail[0]);
  if(s>=rail.at(-1).s)return point(rail.at(-1));
  let lo=0, hi=rail.length-1;
  while(lo+1<hi){const mid=(lo+hi)>>1;if(rail[mid].s<s)lo=mid;else hi=mid;}
  const a=rail[lo], b=rail[hi], u=unit((s-a.s)/(b.s-a.s));
  return {x:a.x+(b.x-a.x)*u,y:a.y+(b.y-a.y)*u};
}
// Splice each planted foot into the recorded trail in queue order. This also
// supplies missing history behind a newly joined tail, with zero setup teleport.
function rearRail(train,cast,clear,bridge) {
  const history=[];
  for(const p of [...train.trail,cast[0]])append(history,p);
  const reverse=[], starts=[];
  let cursor=history.length-1, tip=history[cursor];
  for(const [i,actor] of cast.entries()){
    if(i){
      // Walk the trail backwards in queue order. Take the local projection
      // before rounding another bend, even if the trail passes nearby again.
      while(cursor>0){
        const back=history[cursor-1];
        const foot=projection(actor,tip,back);
        if(foot.u<=0)break;
        tip=foot.u===1?back:{...foot,s:tip.s-distance(tip,foot)};
        if(foot.u<1)break;
        append(reverse,back);
        cursor--;
      }
    }
    const last=reverse.at(-1);
    if(last && !clear(last,actor)){
      const route=bridge(last,actor);
      if(!route.length || distance(route.at(-1),actor)>.001)return;
      for(const p of route)append(reverse,p);
    }
    append(reverse,actor);
    starts.push(reverse.at(-1).s);
  }
  const rail=[];
  for(const p of reverse.reverse())append(rail,p);
  if(rail.length<2 || rail.some((p,i)=>i&&!clear(rail[i-1],p)))return;
  return {rail, starts:starts.map(s=>rail.at(-1).s-s)};
}
function progress(track,t,i) {
  // The last half-second stretches progressively towards the tail. The
  // cars keep rolling until their own buffer compresses, even in a long train.
  const delay=i*track.brakeStep, remaining=.50, end=brakeAt+delay;
  let clock=t;
  if(t>brakeAt-remaining){
    const u=unit((t-brakeAt+remaining)/(remaining+delay));
    clock=brakeAt-remaining+remaining*u/(u+(1-u)*remaining/(remaining+delay));
  }
  const ride=track.travel*smooth((clock-launchAt)/(brakeAt-launchAt));
  return ride+(i?1.4:0)*Math.sin(Math.PI*unit((t-end)/.34));
}
function positions(track,t,cast) {
  if(t<prepEnd && track.setup){
    const u=smooth(t/prepEnd);
    return track.setup.from.map((p,i)=>{
      const q=track.setup.to[i];
      return {x:p.x+(q.x-p.x)*u,y:p.y+(q.y-p.y)*u,s:track.starts[i]};
    });
  }
  const next=[];
  for (const [i,start] of track.starts.entries()){
    let s=start+progress(track,t,i), q=at(track.rail,s);
    if(i){
      // A tight bend shortens the chord between cars. Leave a little more
      // rail between their centres until both have rounded the corner.
      const limit=cast[i].radius+cast[i-1].radius;
      const ahead=next[i-1];
      while(s>start && distance(q,ahead)<limit+.12){
        s=Math.max(start,s-Math.max(.24,limit+.12-distance(q,ahead)));
        q=at(track.rail,s);
      }
    }
    next.push({...q,s});
  }
  return next;
}
function separated(cast,from,to) {
  // Intersect swept bounds first, then apply the same relative-motion
  // closest-point test to each pair sharing a cell.
  const cells=new Map(), seen=new Int32Array(cast.length);
  const cellSize=40;
  for(let i=0;i<cast.length;i++){
    const r=cast[i].radius, a=from[i], b=to[i];
    const left=Math.floor((Math.min(a.x,b.x)-r)/cellSize), right=Math.floor((Math.max(a.x,b.x)+r)/cellSize);
    const top=Math.floor((Math.min(a.y,b.y)-r)/cellSize), bottom=Math.floor((Math.max(a.y,b.y)+r)/cellSize);
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
      const key=x+y*65536;
      const bucket=cells.get(key);
      if(!bucket){cells.set(key,[i]);continue;}
      for(const j of bucket){
        if(seen[j]===i+1)continue;
        seen[j]=i+1;
        const ax=a.x-from[j].x, ay=a.y-from[j].y;
        const dx=b.x-to[j].x-ax, dy=b.y-to[j].y-ay;
        const u=unit(-(ax*dx+ay*dy)/(dx*dx+dy*dy||1));
        if(Math.hypot(ax+dx*u,ay+dy*u)+.00001<r+cast[j].radius)return false;
      }
      bucket.push(i);
    }
  }
  return true;
}

function alignRear(cast,dir,clear) {
  const aligned=[point(cast[0])];
  for(let i=1;i<cast.length;i++){
    const prev=aligned[i-1], car=cast[i], slot={x:prev.x-dir*compactGap(cast[i-1],car),y:prev.y};
    if(distance(car,slot)>85 || !clear(car,slot) || !clear(prev,slot))break;
    aligned.push(slot);
  }
  return aligned;
}

function spliceRear(rear,cast,aligned,count,clear) {
  const to=cast.map((a,i)=>i<count?aligned[i]:point(a));
  if(!separated(cast,cast,to))return;
  const tail=cast[count];
  const cut=tail?rear.starts[count]:0;
  // During the whistle the old tail stays planted, and each moved link
  // remains a valid trail segment if the ride is cancelled.
  for(let frame=0;frame<=48;frame++){
    const u=smooth(frame/48);
    let previous=to[0];
    for(let i=1;i<=Math.min(count,cast.length-1);i++){
      const p=cast[i], q=to[i], next={x:p.x+(q.x-p.x)*u,y:p.y+(q.y-p.y)*u};
      if(!clear(previous,next))return;
      previous=next;
    }
  }
  if(tail){
    // A splice must lead forward. A reversal at the join folds the train
    // back onto the car following it.
    const behind=at(rear.rail,cut-3), slot=to[count-1];
    if((tail.x-behind.x)*(slot.x-tail.x)+(tail.y-behind.y)*(slot.y-tail.y)<-1)return;
  }
  const rail=tail?rear.rail.filter(p=>p.s<=cut):[];
  if(tail)append(rail,tail);
  const starts=rear.starts.slice();
  for(let i=count-1;i>=0;i--){
    append(rail,to[i]);
    starts[i]=rail.at(-1).s;
  }
  return {rail,starts,setup:{from:cast.map(point),to,count,cut}};
}

export function planTrainTrack(scene,cast) {
  const radius=Math.max(...cast.map(a=>a.radius)), members=new Set(cast);
  const others=scene.actors.filter(a=>!members.has(a));
  const clear=(a,b,r=radius)=>clearSegment(a,b,r,FLOOR,scene.boxes)&&
    others.every(p=>distance(p,projection(p,a,b))>=r+p.radius);
  // With missing history, route around other feet as well as furniture.
  function bridge(a,b) {
    const occupied=[...others,...cast.filter(car=>distance(a,car)>.01 && distance(b,car)>.01)];
    const boxes=occupied.map(car=>({left:car.x-car.radius,right:car.x+car.radius,
      top:car.y-car.radius,bottom:car.y+car.radius}));
    return findPath(a,b,radius,FLOOR,[...scene.boxes,...boxes]);
  }
  const rear=rearRail(scene.handTrain,cast,clear,bridge);
  if(!rear || !separated(cast,cast,cast))return;
  const [p,first]=cast;
  const firstCarClearance=Math.min(distance(p,first)-1,p.radius+first.radius+4);
  const heading=distance(p,first)>.1?Math.atan2(p.y-first.y,p.x-first.x):p.facing<0?Math.PI:0;
  const preferredDir=Math.abs(p.x-first.x)>8?Math.sign(p.x-first.x):p.facing;
  const candidates=[];
  function addCandidates(angleAt,bias,dir=0) {
    const extension=[];
    let last=p, width=0;
    for(let i=1;i<=25;i++){
      const angle=angleAt(i);
      const dx=dir||Math.cos(angle), dy=dir?0:Math.sin(angle);
      const next={x:last.x+6*dx,y:last.y+6*dy};
      if(!clear(last,next)||!dir&&distance(next,first)<firstCarClearance)break;
      width+=clear(last,next,radius+18)?1:0;
      extension.push(next);
      last=next;
      if(i<12)continue;
      for(const reach of [25,22]){
        const cushion={x:next.x+dx*reach,y:next.y+dy*reach};
        if(!clear(next,cushion,12))continue;
        candidates.push({extension:extension.slice(),travel:6*i,cushion,cushionFacing:angle,dir,
          score:bias+6*i+width*1.8+(dir&&i>=18?150:0)});
        break;
      }
    }
  }
  const brakeStep=dominoStepFor(cast.length);
  const duration=brakeAt+(cast.length-1)*brakeStep+.42;
  const alignments=new Map();
  function* possibleRears(dir){
    if(dir){
      if(!alignments.has(dir))alignments.set(dir,{slots:alignRear(cast,dir,clear),splices:new Map()});
      const {slots,splices}=alignments.get(dir);
      for(let count=slots.length;count>1;count--){
        if(!splices.has(count))splices.set(count,spliceRear(rear,cast,slots,count,clear));
        const splice=splices.get(count);
        if(splice)yield splice;
      }
    }
    yield rear;
  }
  function safeTrack(){
    for(const candidate of candidates.sort((a,b)=>b.score-a.score)){
      for(const base of possibleRears(candidate.dir)){
        if(base===rear && candidate.extension.some(q=>distance(q,first)<firstCarClearance))continue;
        const rail=[...base.rail];
        for(const q of candidate.extension)append(rail,q);
        const track={...candidate,rail,starts:base.starts,setup:base.setup,head:base.starts[0],radius,brakeStep};
        if(base.setup)track.prepTail=rear.rail.filter(q=>q.s<=base.setup.cut).map(point);
        let prev=base.setup?.to??cast, safe=true;
        for(let frame=1;frame<=Math.ceil((duration-launchAt)*60);frame++){
          const next=positions(track,launchAt+frame/60,cast);
          if(!separated(cast,prev,next)||next.some((q,i)=>distance(prev[i],q)>=4 || !clear(prev[i],q))){
            safe=false;
            break;
          }
          prev=next;
        }
        if(safe)return track;
      }
    }
  }
  for(const dir of [1,-1])addCandidates(()=>dir>0?0:Math.PI,dir===preferredDir?2:0,dir);
  const straight=safeTrack();
  if(straight)return straight;
  candidates.length=0;
  for(const entry of [0,.46,-.46,.94,-.94,Math.PI/2,-Math.PI/2])for(const bend of [0,.72,-.72,1.42,-1.42]){
    addCandidates(i=>heading+entry+bend*smooth(i/14),-Math.abs(entry)*8-Math.abs(bend)*2);
  }
  return safeTrack();
}
export function advanceTrain(scene,h) {
  const {cast,track,age}=h, next=positions(track,age,cast);
  const others=scene.actors.filter(a=>!h.castIndex.has(a));
  if(!separated(cast,cast,next)||next.some((q,i)=>!clearSegment(cast[i],q,track.radius,FLOOR,scene.boxes)||
      others.some(p=>distance(p,projection(p,cast[i],q))<p.radius+track.radius)))return false;
  if(track.setup && age<prepEnd && next.slice(1,track.setup.count+1)
      .some((q,i)=>!clearSegment(next[i],q,track.radius,FLOOR,scene.boxes)))return false;
  const dt=Math.max(0,age-(track.lastAge??0));
  next.forEach((q,i)=>{
    const actor=cast[i], dx=q.x-actor.x;
    if(age<=launchAt){
      const start=track.starts[i], ahead=at(track.rail,start+3), foot=at(track.rail,start);
      if(Math.abs(ahead.x-foot.x)>.16*distance(ahead,foot))setFacing(actor,ahead.x-foot.x);
    }else if(Math.abs(dx)>.16*distance(actor,q))setFacing(actor,dx);
    actor.vx=dt>0?dx/dt:0;
    actor.vy=dt>0?(q.y-actor.y)/dt:0;
    actor.turnElapsed=Math.min(TURN_DURATION,(actor.turnElapsed??TURN_DURATION)+dt);
    actor.visualFacing+=(actor.facing-actor.visualFacing)*(1-Math.exp(-dt/.095));
    actor.x=q.x;actor.y=q.y;
  });
  track.parked=next.map(p=>p.s);
  track.lastAge=age;
  track.head=next[0].s;
  return true;
}
export function parkTrain(scene,h) {
  for(const actor of h.cast)actor.vx=actor.vy=0;
  const train=scene.handTrain;
  if(!train.members.length)return;
  const {rail,head,setup,lastAge}=h.track;
  const parked=h.track.parked??h.track.starts;
  let rideOffsets;
  train.tip=point(scene.player);
  if(setup && (lastAge??0)<prepEnd){
    const trail=[];
    if(setup.count<h.cast.length){
      for(const p of h.track.prepTail)append(trail,p);
      append(trail,h.cast[setup.count]);
    }
    rideOffsets=parked.slice();
    for(let i=setup.count-1;i>=0;i--){
      append(trail,h.cast[i]);
      rideOffsets[i]=trail.at(-1).s;
    }
    const end=trail.at(-1).s;
    train.trail=trail.map(point);
    rideOffsets=rideOffsets.map(s=>end-s);
  }else{
    const begin=Math.max(0,Math.min(head-train.length(),parked.at(-1))-6);
    train.trail=[at(rail,begin),...rail.filter(p=>p.s>begin&&p.s<head).map(point),train.tip];
    rideOffsets=parked.map(s=>head-s);
  }
  let prev=scene.player,offset=0;
  for(const actor of train.members){
    offset+=Math.max(40,prev.radius+actor.radius+4);
    const i=h.castIndex.get(actor);
    const rideOffset=rideOffsets[i]??offset;
    Object.assign(train.links.get(actor),{rideOffset,offset,catchUp:false,blocked:0,route:[],planAt:0});
    prev=actor;
  }
}
