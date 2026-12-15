import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Camera } from '../public/world/engine/camera.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { DEFAULT_KEYBINDS } from '../public/world/keybinds.js';
import { startLightChatShow } from '../public/world/engine/light-chat-show.js';
import { shows, playPose, stepPlay, startPlay, chooseGentle, shareRiceBall, trainTrackClear, pocketTarget, usePocketItem } from '../public/world/engine/play-shows.js';
import { drawPlayProps, playAnchors } from '../public/world/engine/play-props.js';
import { BOND_PERSONALITIES,canCollectMemory } from '../public/world/engine/bond-pack.js';
import { resetMovement } from '../public/world/engine/movement.js';
import { DEFAULT_FURNITURE, FLOOR, furnitureBox } from '../public/world/engine/room-geometry.js';
import { brakeAt, dominoStepFor, DOMINO_MAX_SPAN } from '../public/world/engine/train-track.js';
import { itemDeclineLine } from '../public/world/engine/bond-dialogue.js';
import { soothePensiveLightly } from '../public/world/engine/companion-mood.js';
import { companionInteractionPose } from '../public/world/engine/interaction-pose.js';
import { clearSegment, isWalkable } from '../public/world/engine/collision.js';
function setup(count=3){
  const scene=new LivingRoomScene();
  scene.enter({moodRandom:()=>.5,autonomousRandom:()=>.8,camera:new Camera(1376,768),keys:new Set(),
    canvas:{dataset:{},style:{}},assets:new Map(),motion:true,musicPlaying:()=>false,ambiance:()=>'quiet',interact(){}});
  const residents=Array.from({length:count},(_,i)=>['default_deepseek','default_claude','default_gemini'][i]??'guest'+i).map(id=>({id,companionId:id,name:id}));
  scene.syncShellState({roomId:'play',mode:'roam',keybinds:DEFAULT_KEYBINDS,room2d:{version:2,items:[]},residents,status:()=>null});
  scene.boxes=[]; scene.furniture=[];
  [scene.player,...scene.companions].forEach((a,i)=>{resetMovement(a,{x:510+i*56,y:593});a.nextAction=Infinity;});
  scene.interactionHeading={x:1,y:0};scene.player.facing=1;
  return scene;
}
for(const [id,[,duration,count]] of Object.entries(shows)){
  test(id+' has a finite performance, safe interruption and room cleanup',()=>{
    const s=setup(count-1),a=s.companions[0],pos=s.actors.map(({x,y})=>[x,y]);
    assert.ok(startPlay(s,id,a,{debug:true}));
    s.playShow.age=duration*.48;
    assert.ok(s.playShow.cast.every(row=>Number.isFinite(playPose(s.playShow,row).x)));
    s.time+=duration+.01;stepPlay(s);assert.equal(s.playShow,null);
    assert.deepEqual(s.actors.map(({x,y})=>[x,y]),pos);
    assert.ok(startPlay(s,id,a,{debug:true}));s.setPlayerBusy(true);assert.equal(s.playShow,null);
    s.setPlayerBusy(false);assert.ok(startPlay(s,id,a,{debug:true}));
    s.syncShellState({...s.state,roomId:'elsewhere',residents:[]});assert.equal(s.playShow,null);
  });
}
test('comfort keeps the gentle key independent of meals, with a fish-only keepsake',()=>{
  const s=setup(1),a=s.companions[0],events=[];s.discoverBond=(row,key)=>events.push(key);
  a.mood.value='pensive';assert.equal(chooseGentle(s,a),'chiikawa_pat_back');
  assert.ok(startPlay(s,'chiikawa_pat_back',a));s.time+=3;stepPlay(s);
  assert.equal(a.mood.value,'idle');
  assert.equal(chooseGentle(s,a),undefined);assert.ok(startLightChatShow(s,a,'share_onigiri'));
  s.time+=3.5;stepPlay(s);assert.deepEqual(events,['patBack','whiteOnigiri','shareOnigiri']);
  assert.equal(canCollectMemory('whiteOnigiri','claude'),false);
});
test('bubble pilot locks the facing companion and advances from general play to Lv.2 and Lv.4', () => {
  const s = setup(2), [fish, other] = s.companions;
  resetMovement(other, { x: s.player.x - 49, y: s.player.y });
  const events = [], sounds = [];
  s.discoverBond = (...args) => events.push(args);
  s.context.effectSound = sound => sounds.push(sound);
  s.context.capturePocketMemory = actor => ({ photoOf: actor.id });
  const finish = () => {
    s.time += 2.8; stepPlay(s);
    const line = fish.reaction.text;
    assert.equal(events.length, 0);
    s.time += .71; stepPlay(s);
    assert.equal(s.playShow, null);
    return line;
  };
  const bond = { level: 1, discoveries: [] };
  s.state.bonds = { [fish.resident.companionId]: bond };
  assert.equal(pocketTarget(s, other), fish);
  assert.ok(usePocketItem(s, 'bubbles', fish));
  assert.deepEqual(s.playShow.cast, [s.player, fish]);
  assert.equal(usePocketItem(s, 'bubbles', other), false);
  assert.equal(finish(), '再陪我玩一次嘛。');
  bond.level = 2;
  assert.ok(usePocketItem(s, 'bubbles', fish));
  assert.equal(finish(), '这个给你。先别戳呀！');
  assert.deepEqual(events.splice(0), [[fish, 'bubbleQueue', {
    pocket: true, snapshot: { photoOf: fish.id }, variant: undefined, quote: '这个给你。先别戳呀！',
  }]]);
  assert.equal(sounds.filter(sound => sound === 'bubbleTap').length, 2);
  bond.discoveries.push('bubbleQueue');
  assert.ok(usePocketItem(s, 'bubbles', fish));
  assert.equal(finish(), '这次你接住哦。');
  bond.level = 4;
  assert.ok(usePocketItem(s, 'bubbles', fish));
  assert.equal(s.playShow.pocket.variant, 'familiar');
  assert.equal(finish(), '老规矩，最大的归你。');
  assert.equal(events.length, 0);
});

test('the bubble lock never redirects to another partner and interruption releases both actors', () => {
  const s = setup(2), [fish, other] = s.companions;
  resetMovement(other, { x: s.player.x - 55, y: s.player.y });
  s.state.bonds = { [fish.resident.companionId]: { level: 2, discoveries: [] } };
  s.discoverBond = () => assert.fail('an incomplete show cannot collect');
  const toasts = [];
  s.context.toast = text => toasts.push(text);
  fish.status = { status: 'asking' };
  assert.equal(usePocketItem(s, 'bubbles', fish), false);
  assert.equal(fish.reaction, undefined);
  fish.status = { status: 'running' };
  assert.ok(usePocketItem(s, 'bubbles', fish));
  assert.equal(s.playShow, null);
  assert.equal(fish.reaction.tone, 'soft');
  fish.status = null;
  fish.mood.value = 'pensive';
  const mood = { ...fish.mood };
  assert.ok(usePocketItem(s, 'bubbles', fish));
  assert.deepEqual(fish.mood, mood);
  fish.mood.value = 'idle';
  s.boxes = [{ left: 531, right: 543, top: 520, bottom: 690 }];
  assert.equal(usePocketItem(s, 'bubbles', fish), false);
  assert.equal(toasts.at(-1), '这里有点挤');
  assert.equal(other.reaction, undefined);
  s.boxes = [];
  assert.ok(usePocketItem(s, 'bubbles', fish));
  s.time += 2.5; stepPlay(s);
  fish.status = { status: 'running' };
  s.time += 2; stepPlay(s);
  assert.equal(s.playShow, null);
  assert.equal(fish.reaction, null);
  fish.status = null;
  assert.ok(usePocketItem(s, 'bubbles', fish));
  resetMovement(other, { x: s.player.x + 26, y: s.player.y });
  s.time += .1; stepPlay(s);
  assert.equal(s.playShow, null);
  assert.equal(s.playHold, null);
});

test('all four pocket items have six generic reactions and only the matching stable identity collects', () => {
  for (const [item, memory, owner, line] of [
    ['bubbles', 'bubbleQueue', 'default_deepseek', '这个给你。先别戳呀！'],
    ['bookmark', 'bookmarkPage', 'default_claude', '下次从这行接着读，好吗？'],
    ['note', 'keptNote', 'default_chatgpt', '别误会，我只是看不惯折角。'],
    ['paperPlane', 'planeReturns', 'default_gemini', '一号跑道，准备接机！'],
  ]) {
    const s = setup(1), [actor] = s.companions;
    const events = [];
    s.discoverBond = (_, key) => events.push(key);
    actor.resident = { companionId: 'custom', appearance2d: owner, name: owner };
    const quotes = new Set(), poses = new Set();
    for (const personality of BOND_PERSONALITIES) {
      actor.resident.bondPack = { personality };
      s.state.bonds = { custom: { level: 5, discoveries: [] } };
      assert.ok(usePocketItem(s, item, actor), item);
      quotes.add(s.playShow.pocket.line);
      s.playShow.age = 2.4;
      poses.add(JSON.stringify(playPose(s.playShow, actor).joints));
      s.time += 3.51; stepPlay(s);
    }
    assert.equal(quotes.size, 6);
    assert.equal(poses.size, 6);
    assert.deepEqual(events, []);
    actor.resident = { companionId: owner, name: 'Renamed', appearance2d: 'qwen' };
    s.state.bonds = { [owner]: { level: 2, discoveries: [] } };
    assert.ok(usePocketItem(s, item, actor));
    assert.equal(s.playShow.pocket.line, line);
    s.time += 3.51; stepPlay(s);
    assert.deepEqual(events, [memory]);
  }
});
test('table, music duet and party respect repeat-pat priority',()=>{
  const s=setup(),a=s.companions[0];
  assert.equal(chooseGentle(s,a),undefined);s.furniture=[{kind:'coffee-table',x:600,y:600}];
  assert.equal(chooseGentle(s,a),undefined);s.context.musicPlaying=()=>true;s.furniture[0].kind='music-speaker';
  s.companions[2].x=s.player.x+220;assert.equal(chooseGentle(s,a),'chiikawa_pajama_dance');
  s.companions[2].x=950;assert.equal(chooseGentle(s,a),'chiikawa_step_practice');
  a.userPatUntil=s.time+1;assert.equal(chooseGentle(s,a),undefined);
});
test('airborne and midrange D use separate actions, an obstacle blocks the trajectory',()=>{
  for(const [z,id] of [[12,'kirby_air_bullet'],[0,undefined]]){
    const s=setup(1),a=s.companions[0];a.x=s.player.x+177;s.player.z=z;
    s.handleKeyDown({code:'KeyD'});assert.equal(s.playShow?.id,id);
    s.cancelInput();s.boxes=[{left:590,right:624,top:300,bottom:750}];
    assert.equal(startPlay(s,id,a),false);
  }
  const face=playAnchors({bounds:{x:10,y:30,width:60,height:130}},1);assert.ok(face.mouth<face.chest-20);
});
test('three near D presses join the train',()=>{
  const s=setup(1);s.context.autonomousRandom=()=>.1;
  for(let n=1;n<=3;n++){s.handleKeyDown({code:'KeyD'});s.handleKeyUp({code:'KeyD'});
    if(n===1)assert.ok(!s.playShow);}
  assert.ok(s.handTrain.has(s.companions[0]));
});

for(const train of [false,true])test('450ms secondary hold selects '+(train?'train':'ordinary D')+' without delaying the tap',()=>{
  const s=setup(),team=s.companions;
  if(train){
    for(const row of team)s.handTrain.join(row,false);
    s.handTrain.reform();
  }
  s.getActionTarget=()=>train?null:team[0];
  s.handleKeyDown({code:'KeyD'});
  assert.ok(s.teaseCombo || s.handTrain.gesture);
  for(let i=0;i<26;i++)s.fixedUpdate(1/60);
  assert.ok(!s.playShow);s.fixedUpdate(1/60);s.fixedUpdate(1/60);
  assert.equal(s.playShow?.id,train?'kirby_friend_train':undefined);
  if(train)assert.deepEqual(s.handTrain.members,team);
  else assert.equal(team[0].intimacy?.name,'tease_playful');
  s.handleKeyUp({code:'KeyD'});s.handleKeyDown({code:'ShiftLeft'});assert.ok(!s.playShow);
});

test('busy status, modal coverage and debug cancellation release an active cast',()=>{
  for(const cause of ['busy','modal','input']){
    const s=setup(1),a=s.companions[0];
    assert.ok(startPlay(s,'share_onigiri',a));
    if(cause==='busy')s.state.busyCompanionIds=new Set([a.resident.companionId]);
    if(cause==='modal')s.context.manualIntimacyBlocked=()=>true;
    if(cause==='input')s.cancelInput();
    stepPlay(s);assert.ok(!s.playShow);
  }
});
test('both paired art and play performances suppress key badges before any canvas draw',()=>{
  const s=setup(1),a=s.companions[0];
  s.context.landmarkColors=()=>({accent:'#ffa',panel:'#444',ink:'#fff'});
  const ctx=new Proxy({},{get(){throw Error('unexpected canvas draw');}});
  a.intimacy={name:'tietie'};s.drawKeyHint(ctx,40,40);a.intimacy=null;
  assert.ok(startPlay(s,'share_onigiri',a));s.drawKeyHint(ctx,40,40,['secondary']);
});
test('rice bowl hands stay within shoulder limits and planted dance steps evolve continuously',()=>{
  const s=setup(2),a=s.companions[0];
  assert.ok(startPlay(s,'share_onigiri',a));s.playShow.age=1.5;
  const p=playPose(s.playShow,s.player);assert.ok(p.holding && Math.abs(p.joints.arm_l.angle)<1.48 && Math.abs(p.joints.arm_r.angle)<1.48);
  s.cancelInput();assert.ok(startPlay(s,'chiikawa_step_practice',a));
  let prev=0;
  for(let i=0;i<210;i++){s.playShow.age=i/60;const {dy}=playPose(s.playShow,s.player).joints.leg_l;
    assert.ok(Math.abs(dy-prev)<1);prev=dy;}
});

test('pats extend the leading hand in both native orientations',()=>{
  const scene=setup(1);
  for(const [id,peak] of [['chiikawa_pat_back',.81]]){
    assert.ok(startPlay(scene,id,scene.companions[0]));
    for(const native of [-1,1]){
      const leading=native<0?'arm_l':'arm_r', trailing=native<0?'arm_r':'arm_l';
      for(const age of [.3,peak,2.6]){
        scene.playShow.age=age;
        const {joints}=playPose(scene.playShow,scene.player,native);
        assert.ok(-native*joints[leading].angle>(age===peak?.8:0),id+' forward swing');
        assert.ok(native*joints[trailing].angle>=0&&Math.abs(joints[trailing].angle)<.2,id+' relaxed rear arm');
      }
    }
    scene.cancelInput();
  }
});

test('rice ball selects nearby idle partners and preserves the entire hand train',()=>{
  for(const count of [1,2]){
    const s=setup(count);
    assert.ok(s.shareRiceBall());
    assert.equal(s.playShow.cast.length,count+1);
    s.cancelInput();
    s.handTrain.join(s.companions[0],false);
    const members=[...s.handTrain.members];
    assert.equal(s.shareRiceBall(),false);
    assert.deepEqual(s.handTrain.members,members);
  }
  const s=setup(1);
  s.companions[0].x=s.player.x+141;
  assert.equal(s.shareRiceBall(),false);
});
test('pat-back depth stays behind partner even when approaching from below',()=>{
  const s=setup(1),a=s.companions[0];
  s.assetFor=()=>null;
  s.player.y=a.y+18;
  assert.ok(startPlay(s,'chiikawa_pat_back',a));
  for(const age of [0,.4,1.3,2.8]){
    s.playShow.age=age;
    const {actors}=s.spriteRows(1,false);
    assert.ok(actors.find(row=>row.original===s.player).depth<actors.find(row=>row.original===a).depth);
  }
});


test('a blocked third place falls back to two, while a blocked pair gives feedback',()=>{
  const s=setup(2), [near,far]=s.companions;
  Object.assign(far,{x:s.player.x,y:s.player.y-100});
  s.boxes=[{left:455,right:550,top:530,bottom:550}];
  s.getBondTarget=()=>near;
  assert.ok(s.shareRiceBall());assert.deepEqual(s.playShow.cast,[s.player,near]);
  s.cancelInput();
  s.getBondTarget=()=>null;
  near.mood.value='pensive';
  let hint;s.context.toast=text=>hint=text;
  assert.equal(s.shareRiceBall(),false);assert.equal(hint,'这里有点挤');
  assert.equal(near.reaction,undefined);
});
test('busy touch retains reach and adds a ring, and high-five happiness applies only to player',()=>{
  const s=setup(1),[a]=s.companions;s.assetFor=()=>null;
  s.state.busyCompanionIds=new Set([a.resident.companionId]);
  s.playGesture('reach',a);
  assert.equal(s.player.gesture.name,'reach');assert.equal(s.player.gesture.variant,'touch');
  assert.ok(s.effects.effects.some(effect=>effect.ring));s.player.gesture=null;
  for(const actor of [s.player,a])actor.bondGesture={name:'high-five',since:s.time-.2};
  const {actors}=s.spriteRows(1,false);
  assert.equal(actors.find(row=>row.original===s.player).bonePose.happy,true);
  assert.ok(!actors.find(row=>row.original===a).bonePose.happy);
});

test('rice-ball refusal explains busy and linked states without changing the queue',()=>{
  const s=setup(1), messages=[];
  s.context.toast=text=>messages.push(text);
  s.setPlayerBusy(true);
  assert.equal(s.shareRiceBall(),false);
  s.setPlayerBusy(false);
  s.handTrain.join(s.companions[0],false);
  assert.equal(s.shareRiceBall(),false);
  assert.deepEqual(s.handTrain.members,[s.companions[0]]);
  assert.deepEqual(messages,['等忙完再一起吃吧','松开手再一起吃吧']);
});
test('rice-ball partners on opposite sides stay apart unless another nearby pair can share',()=>{
  for (const count of [2,3]) {
    const s=setup(count),[right,left,third]=s.companions;
    right.x=s.player.x+120;left.x=s.player.x-120;
    if (third) {third.x=left.x+65;third.y+=32;}
    s.getBondTarget=()=>right;
    assert.ok(s.shareRiceBall());
    assert.deepEqual(new Set(s.playShow.cast),new Set(third?[s.player,left,third]:[s.player,right]));
  }
});

test('meal keeps the grip and happy face through chewing, then releases only the fish',()=>{
  const s=setup(2);
  const [fish,claude]=s.companions;
  const manifest=JSON.parse(readFileSync(new URL('../public/world/assets/manifest.json',import.meta.url),'utf8'));
  s.context.rigs=new Map(Object.entries(manifest.rigs).map(([id,rig])=>[id,{
    ...rig, parts:rig.parts.filter(p=>p.id==='torso'||p.id==='head')
  }]));
  for(const entry of manifest.assets)s.context.assets.set(entry.id,{...entry,image:{},mask:[255]});
  for(const [actor,name] of [[fish,'xiaofeiyu'],[claude,'claude']]){
    actor.spriteSet={idle:name+'_idle',happy:name+'_happy'};
    actor.rigBase=actor.spriteSet.idle;
  }
  assert.ok(startPlay(s,'share_onigiri',fish,{debug:true,trio:true}));
  for(const age of [1.42,2.71,2.94]){
    s.playShow.age=age;
    for(const actor of [s.player,claude,fish]){
      const pose=playPose(s.playShow,actor);
      assert.equal(pose.happy,true);
      assert.equal(pose.holding, actor!==fish || age<=2.72);
      const row=s.spriteRows(1).rows.find(r=>r.entity.original===actor);
      if(pose.holding) assert.equal(row.transform.layers.find(l=>l.id==='head').asset.id,s.rigFor(actor).happyHead);
      else {
        assert.equal(row.transform.layers,undefined);
        assert.equal(row.asset.id,'xiaofeiyu_happy');
      }
    }
  }
});

const xy=({x,y})=>({x,y});
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function curvedRoom(count,layout) {
  const s=setup(count), cast=s.actors.slice(0,count), watcher=s.actors.at(-1);
  const furniture=[...DEFAULT_FURNITURE];
  if(layout==='table')furniture.push({kind:'coffee-table',x:690,y:590});
  s.boxes=furniture.map(item=>furnitureBox(item)).filter(Boolean);
  const trail=[];
  for(let i=count-1;i>=0;i--){
    let pos;
    if(layout==='table')pos=i===0?{x:821,y:576}:{x:821-(i-1)*46,y:625};
    else pos={x:layout==='sofa'?421+46*i:1310-46*i,y:545+18*(1-Math.cos(i*.37))};
    resetMovement(cast[i],pos);trail.push(pos);
    if(layout==='table'&&i===1)trail.push({x:821,y:600});
  }
  resetMovement(watcher,layout==='wall'?{x:1292,y:479}:{x:500,y:707});
  for(const a of cast.slice(1))assert.ok(s.handTrain.join(a,0));
  s.handTrain.trail=trail;s.handTrain.tip=xy(s.player);
  return {s,cast,watcher};
}
for(const [n,layout] of [[4,'wall'],[8,'sofa'],[10,'table'],[11,'wall']]){
  test(n+' cars follow the '+layout+' bend and park without losing the tail',()=>{
    const {s,cast,watcher}=curvedRoom(n,layout), start=cast.map(xy);
    assert.ok(trainTrackClear(s));
    assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
    assert.deepEqual(s.playShow.cast,cast);
    const h=s.playShow,brakes=new Map();
    const end=h.track.rail.at(-1),reach=dist(end,h.track.cushion);
    assert.ok(reach>=22-1e-6 && reach<=25+1e-6);
    assert.ok(Math.abs(h.track.cushion.x-end.x-reach*Math.cos(h.track.cushionFacing))<1e-6);
    assert.ok(Math.abs(h.track.cushion.y-end.y-reach*Math.sin(h.track.cushionFacing))<1e-6);
    for(let frame=0;frame<Math.ceil(h.duration*60)+2;frame++){
      const prev=cast.map(xy);s.fixedUpdate(1/60);
      cast.forEach((a,i)=>{
        assert.ok(isWalkable(a,a.radius,FLOOR,s.boxes));
        assert.ok(clearSegment(prev[i],a,a.radius,FLOOR,s.boxes));
        assert.ok(dist(a,prev[i])<4);
        if(s.playShow){
          assert.ok(Math.abs(a.vx-(a.x-prev[i].x)*60)<1e-6);
          assert.ok(Math.abs(a.vy-(a.y-prev[i].y)*60)<1e-6);
        }
        for(const other of [...cast.slice(i+1),watcher])assert.ok(dist(a,other)>=a.radius+other.radius-.001);
        if(s.playShow && playPose(h,a).squash>.05 && !brakes.has(i))brakes.set(i,frame);
      });
      if(s.time<h.duration-.001)assert.ok(s.playShow,'ride stopped early at '+s.time);
    }
    assert.equal(s.playShow,null);assert.equal(brakes.size,n);
    assert.ok(cast.every(a=>a.vx===0 && a.vy===0));
    const trail=s.handTrain.trail;
    for(let i=1;i<trail.length;i++)
      assert.ok(clearSegment(trail[i-1],trail[i],Math.max(...cast.map(a=>a.radius)),FLOOR,s.boxes));
    for(const actor of cast.slice(1)){
      const link=s.handTrain.links.get(actor);
      assert.equal(link.catchUp,false);
      assert.ok(dist(s.handTrain.behind(link.rideOffset,actor),actor)<.001);
    }
    for(let i=1;i<n;i++)assert.ok(brakes.get(i)-brakes.get(i-1)>=3);
    assert.ok(cast.every((a,i)=>dist(a,start[i])>35));
    if(layout!=='table')assert.ok(Math.abs(s.player.y-start[0].y)>30);
    assert.deepEqual(s.handTrain.members,cast.slice(1));
    assert.deepEqual(s.handTrain.tip,xy(s.player));
    const stopped=cast.map(xy);s.fixedUpdate(1/60);assert.deepEqual(cast.map(xy),stopped);
  });
}
for(const cause of ['busy','modal','shift','room','spectator']){
  test('moving train parks safely on '+cause,()=>{
    const {s,cast,watcher}=curvedRoom(8,'sofa');
    assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
    for(let i=0;i<95;i++)s.fixedUpdate(1/60);
    const reached=cast.map(xy);assert.ok(cast.some(a=>Math.abs(a.vx)>1));
    if(cause==='busy')s.state.busyCompanionIds=new Set([cast.at(-1).resident.companionId]);
    if(cause==='modal')s.context.manualIntimacyBlocked=()=>true;
    if(cause==='shift')s.handleKeyDown({code:'ShiftLeft'});
    if(cause==='room')s.syncShellState({...s.state,roomId:'next',residents:[]});
    if(cause==='spectator'){
      const p=cast[0],q=p.previous,d=dist(p,q);
      resetMovement(watcher,{x:p.x+(p.x-q.x)/d*(p.radius+watcher.radius+.1),
        y:p.y+(p.y-q.y)/d*(p.radius+watcher.radius+.1)});
    }
    s.time+=1/60;stepPlay(s);assert.equal(s.playShow,null);
    assert.ok(cast.every(a=>a.vx===0 && a.vy===0));
    if(cause!=='room'){
      assert.deepEqual(cast.map(xy),reached);
      if(s.handTrain.members.length)assert.deepEqual(s.handTrain.tip,reached[0]);
    }
  });
}
test('a busy tail or enclosed engine disables both the prompt and dispatch',()=>{
  const {s,cast}=curvedRoom(11,'wall');
  s.state.busyCompanionIds=new Set([cast.at(-1).resident.companionId]);
  assert.equal(trainTrackClear(s),false);assert.equal(startPlay(s,'kirby_friend_train',cast[1]),false);
  s.state.busyCompanionIds.clear();s.boxes.push({left:1308,right:1312,top:539,bottom:548});
  assert.equal(trainTrackClear(s),false);assert.equal(startPlay(s,'kirby_friend_train',cast[1]),false);
});

test('a short trail reconnects planted feet around the tea table',()=>{
  const {s,cast}=curvedRoom(4,'table');
  [[690,515],[690,623],[640,626],[590,629]].forEach(([x,y],i)=>resetMovement(cast[i],{x,y}));
  s.handTrain.tip=xy(s.player);s.handTrain.trail=[s.handTrain.tip];
  assert.equal(clearSegment(cast[0],cast[1],18,FLOOR,s.boxes),false);
  assert.ok(trainTrackClear(s));assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const {track}=s.playShow;
  const start=xy(s.player);
  assert.ok(track.dir);
  assert.ok(track.travel>=108 && track.travel<=150);
  for(let frame=0;frame<215;frame++){
    const before=cast.map(xy);s.fixedUpdate(1/60);
    cast.forEach((actor,i)=>{
      assert.ok(clearSegment(before[i],actor,actor.radius,FLOOR,s.boxes));
      assert.ok(dist(before[i],actor)<4);
    });
  }
  assert.equal(s.playShow,null);
  assert.deepEqual(xy(s.player),{x:start.x+track.dir*track.travel,y:start.y});
  for(const actor of cast.slice(1)){
    assert.ok(dist(s.handTrain.behind(s.handTrain.links.get(actor).rideOffset,actor),actor)<.001);
  }
  assert.deepEqual(s.handTrain.tip,xy(s.player));
});

test('ride hands match the planted grip at both ends and keep their height in motion',()=>{
  const {s,cast}=curvedRoom(4,'wall');
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const h=s.playShow;
  for(const native of [-1,1])for(const actor of cast){
    const grip=s.handTrain.pose(actor,native).joints;
    for(const age of [0,.25,h.duration-.15,h.duration]){
      h.age=age;const {joints}=playPose(h,actor,native);
      for(const id of ['arm_l','arm_r'])assert.deepEqual(joints[id],grip[id]);
    }
    h.age=1.52;const run=playPose(h,actor,native);
    for(const id of Object.keys(grip)){
      assert.equal(run.joints[id].dy,-7);
      assert.notEqual(run.joints[id].angle,grip[id].angle);
    }
  }
});
test('cushion and ground shadow stay upright on leftward and vertical tracks',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'Path2D');
  Object.defineProperty(globalThis,'Path2D',{value:class {},configurable:true});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'Path2D',original);else delete globalThis.Path2D;});
  const {s,cast}=curvedRoom(4,'wall');
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const h=s.playShow;
  const rows=cast.map(actor=>({entity:actor,bounds:{x:actor.x-20,y:actor.y-80,width:40,height:80}}));
  for(const angle of [Math.PI,-Math.PI/2,Math.PI/2]){
    const scales=[],ellipses=[];
    const ctx={save(){},restore(){},translate(){},beginPath(){},fill(){},stroke(){},
      scale:(x,y)=>scales.push([x,y]),ellipse:(...args)=>ellipses.push(args),
      rotate:()=>assert.fail('a floor prop rotated out of its ground plane')};
    h.age=2.16;h.track.cushionFacing=angle;
    drawPlayProps(ctx,h,rows);
    const [x,y]=scales[0];
    assert.equal(Math.sign(x),Math.cos(angle)<0?-1:1);
    assert.ok(Math.abs(x)<1 && y>1);
    const [,shadowY,rx,ry]=ellipses[0];assert.ok(shadowY>0 && rx>ry);
  }
});

test('an engine with a wide first link can bend back into an open side aisle',()=>{
  const s=setup(3),cast=s.actors;
  s.boxes=[{left:722,right:750,top:495,bottom:666},{left:265,right:740,top:490,bottom:525},
    {left:265,right:740,top:630,bottom:655}];
  cast.forEach((actor,i)=>{
    resetMovement(actor,{x:i?560-46*(i-1):700,y:550});
    if(i)s.handTrain.join(actor,0);
  });
  s.handTrain.trail=cast.map(xy).reverse();s.handTrain.tip=xy(s.player);
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const track=s.playShow.track;
  assert.ok(track.extension.some(p=>dist(p,cast[1])<dist(cast[0],cast[1])-1));
  for(let i=0;i<215;i++)s.fixedUpdate(1/60);
  assert.deepEqual(xy(s.player),xy(track.rail.at(-1)));
});


test('busy badge uses the original actor and outranks unread and pensive feedback',()=>{
  const s=setup(1),[a]=s.companions;
  s.spriteFor=()=>({recommendedHeightPx:100,anchorY:1});
  const painted=[];
  const ctx={save(){},restore(){},beginPath(){},fill(){},stroke(){},arc(){},
    fillText(text){painted.at(-1).text=text;}};
  ctx.arc=(x,y,r)=>painted.push({r,color:ctx.fillStyle});
  const draw=({status,activity='idle',kind,pending=false,global=false,wrapped=true,synthetic=false})=>{
    Object.assign(a,{status,activity:{type:activity},seat:null,pendingSeat:null});
    if(kind)a[pending?'pendingSeat':'seat']={item:{kind}};
    a.mood.value='pensive';
    s.state.busyCompanionIds=new Set(global?[a.resident.companionId]:[]);
    const entity=synthetic?{...a,resident:null}:a;
    painted.length=0;
    s.drawLabels(ctx,[wrapped?{...entity,original:entity,status:null,activity:null}:entity]);
    return [...painted];
  };
  for(const [conditions,color,text] of [
    [{status:{status:'unread'},global:true,kind:'lounge-sofa'},'#547888','···'],
    [{activity:'running'},'#547888','···'],
    [{activity:'running',kind:'collab-roundtable',pending:true},'#24638a','···'],
    [{status:{status:'running'},kind:'desk-holo'},'#24638a','···'],
    [{status:{status:'running'},wrapped:false,synthetic:true},'#24638a','···'],
    [{status:{editingFiles:true}},'#277e6c','⌨'],
    [{status:{status:'running',editingFiles:true},kind:'desk-standard'},'#277e6c','⌨'],
    [{activity:'editingFiles',status:{status:'queued'}},'#277e6c','⌨'],
    [{activity:'queued',status:{status:'unread'}},'#655d91','⋯'],
    [{activity:'editingFiles',status:{status:'asking',editingFiles:true}},'#a76829','?'],
    [{activity:'awaiting-approval',status:{status:'queued'}},'#a76829','?'],
    [{status:{status:'unread'}},'#287858','✓'],
  ])assert.deepEqual(draw(conditions),[{r:13,color,text}],JSON.stringify(conditions));
  assert.equal(draw({}).length,3);
  assert.ok(painted.every(dot=>dot.r<4));
});

test('the facing busy partner responds before idle partners, even at a workstation',()=>{
  for(const seated of [false,true]){
    const s=setup(2),[a,b]=s.companions;
    resetMovement(b,{x:s.player.x-58,y:s.player.y});
    s.getBondTarget=()=>a;
    const status={status:'running'}, activity={type:'running'}, route=[];
    const item={kind:'desk-holo'};
    const seat=seated?{item,slot:{exit:{x:a.x-24,y:a.y}}}:null;
    if(seated)s.boxes=[{item,left:a.x-14,right:a.x+14,top:a.y-18,bottom:a.y+18}];
    Object.assign(a,{status,activity,seat,route});
    if(!seated){
      a.status=null;a.activity={type:'idle'};
      s.state.busyCompanionIds=new Set([a.resident.companionId]);
    }
    const before=[a.status,a.activity,a.seat,a.route,xy(a)];
    s.context.toast=s.context.effectSound=()=>assert.fail('unexpected system feedback');
    assert.equal(s.shareRiceBall(),true);
    assert.equal(s.playShow,null);
    assert.equal(a.interactionBeat.name,'busyPet');
    assert.equal(a.interactionBeat.until-s.time,.42);
    assert.equal(a.reaction.tone,'soft');
    assert.equal(a.reaction.until-s.time,2.4);
    assert.deepEqual([a.status,a.activity,a.seat,a.route,xy(a)],before);
    assert.equal(b.reaction,undefined);
  }
});

test('rice ball filters approvals and uses idle, nearest eligible, then no-partner feedback',()=>{
  const s=setup(3),[approval,idle,pensive]=s.companions;
  const toasts=[];
  s.context.toast=text=>toasts.push(text);
  approval.status={status:'asking'};
  pensive.mood.value='pensive';
  resetMovement(pensive,{x:s.player.x-76,y:s.player.y});
  s.getBondTarget=()=>pensive;
  assert.equal(shareRiceBall(s,approval),true);
  assert.equal(approval.reaction,undefined);
  assert.ok(pensive.reaction);
  pensive.reaction=null;
  s.getBondTarget=()=>approval;
  assert.ok(s.shareRiceBall());
  assert.deepEqual(s.playShow.cast,[s.player,idle]);
  s.cancelInput();
  idle.status={status:'queued'};
  assert.ok(s.shareRiceBall());
  assert.ok(pensive.reaction,'closest eligible partner responded');
  assert.equal(idle.reaction,undefined);
  assert.equal(approval.reaction,undefined);
  pensive.transition={entering:true};
  s.boxes=[{left:590,right:605,top:565,bottom:640}];
  assert.equal(s.shareRiceBall(),false);
  assert.deepEqual(toasts,['附近没有空闲的伙伴']);
});

test('onigiri and default declines rotate independently for all six personalities',()=>{
  for(const p of ['gentle','clingy','tsundere','energetic','cool','chill']){
    for(const mood of ['busy','pensive']){
      const onigiri=itemDeclineLine('onigiri',mood,p,0);
      const fallback=itemDeclineLine('tea',mood,p,0);
      assert.ok(onigiri && fallback);
      assert.notEqual(onigiri,fallback);
      assert.notEqual(itemDeclineLine('onigiri',mood,p,1),onigiri);
      assert.notEqual(itemDeclineLine('tea',mood,p,1),fallback);
      assert.equal(itemDeclineLine('onigiri',mood,p,2),onigiri);
    }
    const state={value:'pensive',seconds:20,unattended:25,next:240,interactions:0};
    soothePensiveLightly(state,p,{now:1});
    assert.deepEqual([state.value,state.seconds,state.unattended,state.interactions],['pensive',70,0,Number(p==='clingy')]);
    state.unattended=2;
    soothePensiveLightly(state,p,{now:4.99});
    assert.deepEqual([state.seconds,state.unattended,state.interactions],[70,0,Number(p==='clingy')]);
    soothePensiveLightly(state,p,{now:5});
    assert.deepEqual([state.seconds,state.interactions],[120,2*Number(p==='clingy')]);
    if(p==='clingy')state.interactions=4;
    else state.seconds=state.next-50;
    soothePensiveLightly(state,p,{now:9,random:()=>0});
    assert.deepEqual([state.value,state.seconds,state.interactions],['idle',0,0]);
  }
});

test('seated pensive decline moves only the pose and repeats politely within the soothe cooldown',()=>{
  const s=setup(1),[a]=s.companions;
  const item={kind:'lounge-sofa'};
  const seat=a.seat={item,slot:{exit:{x:a.x-30,y:a.y}}};
  s.boxes=[{item,left:a.x-16,right:a.x+15,top:a.y-18,bottom:a.y+18}];
  a.debugPersonality='clingy';a.mood={value:'pensive',seconds:20,interactions:0,unattended:5,next:240};
  const foot=xy(a), facing=a.facing;
  s.getBondTarget=()=>a;
  s.context.toast=s.context.effectSound=()=>assert.fail('unexpected system feedback');
  assert.equal(s.shareRiceBall(),true);
  const first=a.reaction.text;
  assert.equal(a.interactionBeat.name,'pensiveDecline');
  const dip=companionInteractionPose(a,s.time+.22), sway=companionInteractionPose(a,s.time+.43);
  assert.ok(dip.joints.head.angle>.1 && dip.squash>0 && dip.squash<.02);
  assert.notEqual(dip.joints.head.angle,sway.joints.head.angle);
  assert.ok([dip,sway].every(p=>!p.x&&!p.y&&!p.z));
  assert.equal(companionInteractionPose(a,s.time+.78),null);
  s.time+=1;a.mood.unattended=4;
  assert.ok(s.shareRiceBall());
  assert.notEqual(a.reaction.text,first);
  assert.deepEqual([a.mood.seconds,a.mood.interactions,a.mood.unattended],[70,1,0]);
  s.time+=3;
  assert.ok(s.shareRiceBall());
  assert.equal(a.reaction.text,first);
  assert.deepEqual([a.mood.seconds,a.mood.interactions],[120,2]);
  assert.deepEqual([a.seat,xy(a),a.facing,s.playShow],[seat,foot,facing,null]);
});

function openTrain(n) {
  const s=setup(n-1),cast=s.actors;
  for(const [i,a] of cast.entries()){
    resetMovement(a,{x:730-40*i,y:590+(i?Math.sin(i*.65)*14+16:0)});
    if(i)assert.ok(s.handTrain.join(a,0));
  }
  s.handTrain.trail=cast.map(xy).reverse();
  s.handTrain.tip=xy(cast[0]);
  return {s,cast};
}

for(const n of [4,11])test(n+' cars smoothly compress onto a horizontal long track',()=>{
  const {s,cast}=openTrain(n),start=cast.map(xy);
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const h=s.playShow;
  assert.equal(h.track.dir,1);
  assert.ok(h.track.travel>=110 && h.track.travel<=150);
  for(let i=1;i<=Math.ceil(h.duration*60)+1;i++){
    const prev=cast.map(xy);s.fixedUpdate(1/60);
    assert.ok(cast.every((a,j)=>dist(a,prev[j])<4));
    if(i===48){
      assert.ok(cast.every(a=>a.y===start[0].y));
      for(let j=1;j<n;j++)assert.equal(cast[j-1].x-cast[j].x,j===1?37:36);
    }
    if(i>48)assert.ok(cast.every(a=>a.y===start[0].y));
  }
  assert.equal(s.playShow,null);
  assert.deepEqual(xy(cast[0]),{x:start[0].x+h.track.travel,y:start[0].y});
});

for(const cause of ['busy','modal','shift','spectator'])test('aligning cars park on '+cause+' without snapping',()=>{
  const {s,cast}=openTrain(8),start=cast.map(xy);
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  for(let i=0;i<24;i++)s.fixedUpdate(1/60);
  const stopped=cast.map(xy);
  assert.ok(dist(stopped[1],start[1])>3);
  if(cause==='busy')s.state.busyCompanionIds=new Set([cast.at(-1).resident.companionId]);
  if(cause==='modal')s.context.manualIntimacyBlocked=()=>true;
  if(cause==='shift')s.handleKeyDown({code:'ShiftLeft'});
  if(cause==='spectator'){
    const a=cast[1], d=dist(a,start[1]), radius=34+.02;
    s.actorList=[...cast,{x:a.x+(a.x-start[1].x)/d*radius,y:a.y+(a.y-start[1].y)/d*radius,radius:17}];
    Object.defineProperty(s,'actors',{get:()=>s.actorList});
  }
  s.time+=1/60;stepPlay(s);
  assert.equal(s.playShow,null);
  assert.deepEqual(cast.map(xy),stopped);
  assert.ok(cast.every(a=>!a.vx && !a.vy));
  for(const [i,p] of s.handTrain.trail.entries())
    if(i)assert.ok(clearSegment(s.handTrain.trail[i-1],p,18,FLOOR,s.boxes));
  for(const a of cast.slice(1))assert.ok(dist(s.handTrain.behind(s.handTrain.links.get(a).rideOffset,a),a)<.001);
});

function longTrain(n){
  const {s,cast:base}=openTrain(4);
  const cast=[...base,...Array.from({length:n-4},(_,i)=>({...base.at(-1),
    id:'long-'+i,resident:{id:'long-'+i,companionId:'long-'+i}}))];
  s.companions=cast.slice(1);
  s.handTrain.clear();
  const path=[], radius=43, left=185, right=1190;
  function line(a,b){
    const steps=Math.ceil(dist(a,b)/6);
    for(let i=0;i<=steps;i++)path.push({x:a.x+(b.x-a.x)*i/steps,y:a.y+(b.y-a.y)*i/steps});
  }
  for(let row=0;row<5;row++){
    const y=345+86*row, sign=row%2?1:-1, edge=sign<0?left:right;
    line({x:row===0?510:sign>0?left:right,y},{x:edge,y});
    if(row===4)break;
    for(let j=1;j<=24;j++){
      const angle=Math.PI*j/24;
      path.push({x:edge+sign*radius*Math.sin(angle),y:y+radius*(1-Math.cos(angle))});
    }
  }
  let i=0, walked=0;
  for(const [n,a] of cast.entries()){
    const offset=n*40;
    while(i<path.length-2 && walked+dist(path[i],path[i+1])<=offset){
      walked+=dist(path[i],path[i+1]);i++;
    }
    const p=path[i],q=path[i+1],u=(offset-walked)/(dist(p,q)||1);
    assert.ok(u>=0 && u<=1);
    resetMovement(a,{x:p.x+(q.x-p.x)*u,y:p.y+(q.y-p.y)*u});
    if(n)assert.ok(s.handTrain.join(a,0));
  }
  s.handTrain.trail=path.slice(0,i+1).concat(xy(cast.at(-1))).reverse();
  s.handTrain.tip=xy(cast[0]);
  return {s,cast};
}

test('interrupting a partially aligned 30-car train parks every car on its actual trail',()=>{
  const {s,cast}=longTrain(30),start=cast.map(xy);
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const {track}=s.playShow;
  const {count}=track.setup;
  assert.ok(count>1 && count<cast.length);
  for(let frame=1;frame<=24;frame++){
    s.time=frame/60;
    stepPlay(s);
  }
  assert.ok(s.playShow.age<.78);
  const stopped=cast.map(xy);
  assert.ok(stopped.slice(1,count).some((p,i)=>dist(p,start[i+1])>1));
  assert.deepEqual(stopped.slice(count),start.slice(count));
  assert.ok(cast.some(a=>Math.hypot(a.vx,a.vy)>1));

  s.handleKeyDown({code:'ShiftLeft'});

  assert.equal(s.playShow,null);
  assert.deepEqual(cast.map(xy),stopped);
  assert.ok(cast.every(a=>a.vx===0 && a.vy===0));
  assert.deepEqual(s.handTrain.members,cast.slice(1));
  assert.deepEqual(s.handTrain.tip,stopped[0]);
  const {trail}=s.handTrain;
  for(let i=1;i<trail.length;i++)assert.ok(clearSegment(trail[i-1],trail[i],track.radius,FLOOR,s.boxes));
  for(const actor of s.handTrain.members){
    const {rideOffset}=s.handTrain.links.get(actor);
    assert.ok(dist(s.handTrain.behind(rideOffset,actor),actor)<.001,actor.id);
  }
});

for(const n of [30,100])test(n+' cars use a straight lead, a winding tail and a capped brake wave',()=>{
  const {s,cast}=longTrain(n),start=cast.map(xy);
  const clock=performance.now();
  assert.ok(startPlay(s,'kirby_friend_train',cast[1]));
  const planningMs=performance.now()-clock;
  const h=s.playShow;
  assert.ok(planningMs<350,'planning took '+planningMs+' ms');
  assert.equal(h.track.dir,1);
  assert.ok(h.track.travel>=110 && h.track.travel<=150);
  assert.ok(h.track.setup.count>1 && h.track.setup.count<n);
  assert.equal(dominoStepFor(19),.072);
  assert.ok(dominoStepFor(n)*(n-1)<=DOMINO_MAX_SPAN+1e-8);
  assert.ok(Math.abs(h.duration-4.25)<1e-8);
  assert.equal(h.castIndex.size,n);
  const rideClock=performance.now();
  for(let frame=1;frame<=Math.ceil(h.duration*60);frame++){
    const prev=cast.map(xy);s.time=frame/60;stepPlay(s);
    assert.ok(cast.every((a,i)=>dist(a,prev[i])<4));
    if(s.time<h.duration-1e-8)assert.equal(s.playShow,h);
    if(frame===48){
      assert.ok(cast.slice(0,h.track.setup.count).every(a=>a.y===start[0].y));
      assert.ok(Math.abs(cast.at(-1).y-start[0].y)>20);
    }
  }
  assert.ok(performance.now()-rideClock<1000,'ride simulation exceeded 1s');
  assert.equal(s.playShow,null);
  assert.ok(cast.every((a,i)=>dist(a,start[i])>40));
  assert.equal(s.handTrain.members.length,n-1);
  h.age=brakeAt+(n-1)*dominoStepFor(n)+.12;
  assert.ok(playPose(h,cast.at(-1)).squash>.1);
  assert.ok(playPose(h,cast.at(-1)).rigHappy);
});
