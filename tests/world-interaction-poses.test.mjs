import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from '../public/world/engine/camera.js';
import { DEFAULT_KEYBINDS, DEFAULT_FURNITURE } from '../public/world/catalog.js';
import { companionInteractionPose, pushInteractionPose } from '../public/world/engine/interaction-pose.js';
import { gesturePose, gestureDuration, rigTransform } from '../public/world/engine/rig.js';
import { Effects } from '../public/world/engine/vfx.js';
import { startBeckon } from '../public/world/engine/intimacy-actions.js';
import { finishLightChatShow, startLightChatShow, stepLightChatShow } from '../public/world/engine/light-chat-show.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { resetMovement } from '../public/world/engine/movement.js';

const dt = 1 / 60;
const at = (name, age, fields = {}) =>
  companionInteractionPose({ facing: 1, intimacy: { name, since: 0, until: 12, ...fields } }, age);
const head = pose => pose.joints.head.angle;
const angle = (pose, part) => pose.joints[part].angle;

test('procedural tietie leans inward and bounces twice', () => {
  for (const name of ['tietie','tietie_pair']) {
    const contact = at(name, .30);
    assert.ok(contact.x > 4);
    assert.equal(contact.happy && contact.rigHappy, true);
    assert.equal(contact.joints.arm_l.forearmFront, true);
    assert.ok(Math.abs(contact.joints.arm_l.bend) > .5);
    assert.ok(at(name, 1.11).z > at(name, 1.34).z);
    assert.ok(at(name, 1.64).z > at(name, 1.90).z);
    assert.equal(at(name, 2.4).x, 0);
  }
});

test('beckon notices before moving', () => {
  assert.equal(at('beckon', .18).z, 0);
  assert.ok(head(at('beckon', .18)) < -.2);
  assert.ok(at('beckon', .52).z > 3);
});

test('poke, listening surprise, warning and seated shoulder use four different reactions', () => {
  const flinch = at('tease', .22, { gesture: 'flinch' });
  const music = at('tease', .22, { gesture: 'music-flinch' });
  const warning = at('tease_warning', .4, { gesture: 'flinch' });
  assert.ok(flinch.lean < -.18 && flinch.z > 10);
  assert.ok(music.z > flinch.z + 7);
  assert.ok(Math.abs(angle(music, 'arm_r')) > Math.abs(angle(flinch, 'arm_r')));
  assert.ok(warning.lean > .12 && warning.squash > .08);
  assert.notEqual(at('tease_warning', .41, { gesture: 'flinch' }).x, warning.x);
  assert.ok(at('tease', .14, { gesture: 'shoulder' }).lean < -.14);
  assert.ok(at('tease', .47, { gesture: 'shoulder' }).lean > .15);
  assert.equal(at('tease', .47, { gesture: 'shoulder' }).z, undefined);
});

test('companionship cues distinguish greetings, celebrations and invitation facing', () => {
  assert.ok(at('levelUp', .34).z > at('greet', .34).z);
  assert.ok(at('greet', .34).z > at('workDone', .34).z);
  const wave=at('greet',.57).joints.arm_r;
  assert.ok(Math.abs(wave.angle) > .7 && Math.abs(wave.bend) > 1);
  assert.equal(at('invite_offer', .58, { hintFacing: -1 }).facing, -1);
  assert.equal(at('invite_offer', .58, { hintFacing: 1 }).facing, 1);
});

test('busy partners barely nod and celebrations have distinct preparation and jump heights', () => {
  const busy = at('busyPet', .21);
  assert.equal(busy.x ?? 0, 0);
  assert.equal(busy.lean ?? 0, 0);
  assert.ok(head(busy) > 0 && head(busy) <= .14);
  assert.ok(at('levelUp', .11).squash >= .11 && at('levelUp', .11).z === 0);
  assert.ok(at('levelUp', .50).z >= 23 && at('workDone', .21).z <= 12);
  assert.ok(at('workDone', .57).z > 5 && at('workDone', .4).z < .01);
});

test('retired dodge reactions have no pose', () => {
  for (const key of ['hug_cry','hug_sulk','hug_chase','hug_deadpan','hug_tease','hug_winded'])
    assert.equal(at(key, .5), null);
});

test('playful arms wobble on a planted slide and contest outcomes pose apart', () => {
  const body = [{ id: 'torso', pivot: [24, 44] },
    { id: 'leg_l', pivot: [18, 57], sole: [17, 88], parent: 'torso' },
    { id: 'leg_r', pivot: [31, 57], sole: [33, 88], parent: 'torso' },
    { id: 'arm_l', pivot: [17, 44], parent: 'torso' }, { id: 'arm_r', pivot: [30, 44], parent: 'torso' }];
  const rig = { parts: body.map(part => ({ ...part, assetId: 'fake', cropOffset: [0, 0] })),
    baseHeight: 88, recommendedHeightPx: 88, baseWidth: 48, anchorX: .5, anchorY: 1, nativeFacing: 1, stepReach: 16 };
  const assets = new Map([['fake', { image: {}, mask: [255], width: 48, height: 88 }]]);
  const transform = (time, playful) => {
    const actor = { x: 400, y: 650, facing: 1, pushPose: 'slide',
      pushExpression: playful ? { outcome: 'playful', until: 2 } : null };
    const bonePose = pushInteractionPose(actor, time);
    return rigTransform(rig, assets, { ...actor, bonePose, lean: bonePose.lean, intimacyLean: 0 });
  };
  const passive = transform(.3, false);
  const rolling = transform(.3, true);
  assert.notDeepEqual(passive.layers[3].matrix, rolling.layers[3].matrix);
  assert.notDeepEqual(rolling.layers[3].matrix, transform(.48, true).layers[3].matrix);
  for (const [index, [x, y]] of [[1, body[1].sole], [2, body[2].sole]]) {
    const sole = ({ layers }) => {
      const [a, b, c, d, e, f] = layers[index].matrix;
      return [x * a + y * c + e, x * b + y * d + f];
    };
    const slips = sole(passive).map((value, i) => Math.abs(sole(rolling)[i] - value));
    assert.ok(slips.every(distance => distance < 1e-8), slips);
  }
  assert.ok(at('contest_yield', .32).lean < -.1 && at('contest_hold', .32).lean > .1);
  assert.ok(pushInteractionPose({ facing: 1, pushPose: 'brace' }, .4).lean > .1);
});

function room(motion = true) {
  const camera = new Camera(1376, 768);
  const scene = new LivingRoomScene();
  scene.enter({ moodRandom: () => .5, camera, keys: new Set(), assets: new Map(), motion, musicPlaying: () => false,
    canvas: { style: {}, dataset: {} }, feedbackEpoch: () => 1, interact() {} });
  const state = { roomId: 'visual-fixture', room2d: { version: 2, items: DEFAULT_FURNITURE },
    mode: 'roam', keybinds: DEFAULT_KEYBINDS, bonds: { a: { level: 5 } },
    residents: [{ id: 'a', companionId: 'a', name: '测试伙伴' }], status: () => null };
  scene.syncShellState(state);
  const [actor] = scene.companions;
  scene.time = 3;
  scene.boxes = [];
  resetMovement(scene.player, { x: 690, y: 600 });
  resetMovement(actor, { x: 575, y: 600 });
  scene.entryGreetingUntil = 0;
  return { scene, actor, camera, state };
}

test('beckon visibly notices before moving and interruptions clean visual state', () => {
  const { scene, actor, state } = room();
  assert.equal(startBeckon(scene, actor), true);
  const x = actor.x;
  for (let i = 0; i < 20; i++) scene.fixedUpdate(dt);
  assert.equal(actor.x, x);
  assert.ok(scene.effects.effects.some(effect => effect.text === '!'));
  for (let i = 0; i < 18; i++) scene.fixedUpdate(dt);
  assert.ok(actor.x > x + 10);

  scene.startInteractionBeat(actor, 'greet', 1, { autonomous: true });
  scene.effects.spawnInteraction('warm', actor.x, actor.y - 80, { actor, autonomous: true });
  scene.setAmbiance('quiet');
  assert.equal(actor.interactionBeat, null);
  assert.ok(scene.effects.effects.every(effect => !effect.interactionEffect));

  scene.setAmbiance('daily');
  scene.showCompletionFeedback(actor, 'workDone');
  assert.equal(actor.interactionBeat.name, 'workDone');
  scene.syncShellState({ ...state, busyCompanionIds: new Set(['a']) });
  assert.equal(actor.interactionBeat, null);
  scene.syncShellState(state);
  scene.startInteractionBeat(actor, 'greet', 1);
  scene.syncShellState({ ...state, mode: 'build' });
  assert.equal(actor.interactionBeat, null);
  scene.syncShellState(state);
  scene.startInteractionBeat(actor, 'greet', 1);
  scene.syncShellState({ ...state, roomId: 'next' });
  assert.equal(actor.interactionBeat, null);
});

test('reduced motion keeps response while skipping new movement effects and shake', () => {
  for (const motion of [false, true]) {
    const { scene, actor, camera } = room(motion);
    assert.equal(startLightChatShow(scene, actor, 'bonk_flatten', { retaliation: true }), true);
    for (let i = 0; i < 70 && scene.lightChatShow.phase !== 'impact'; i++) stepLightChatShow(scene, dt);
    assert.equal(scene.lightChatShow.phase, 'impact');
    assert.equal(camera.shakeTime > 0, motion);
    assert.equal(scene.effects.effects.some(effect => effect.orbit), motion);
    if (!motion) {
      const { rows } = scene.spriteRows(1);
      const row = rows.find(row => row.entity.original === actor);
      assert.equal(row.transform.height, 0);
      assert.equal(row.transform.rotation, 0);
      assert.equal(row.entity.bonePose, null);
    }
    finishLightChatShow(scene);
    assert.equal(camera.shakeTime, 0);
    assert.ok(!scene.effects.effects.some(effect => effect.orbit));
  }
  const fx = new Effects();
  fx.spawnInteraction('stun', 10, 10, { motion: false });
  assert.equal(fx.effects.length, 0);
});


test('cheers lift both upper arms while the wrists move through a smaller arc',()=>{
  for(const [name,age] of [['workDone',.35],['levelUp',.50]]) {
    for(const side of ['arm_l','arm_r']){
      const {angle,bend}=at(name,age).joints[side];
      assert.ok(Math.abs(angle)>=2.09 && Math.abs(angle)<=2.20);
      assert.ok(angle*bend<0 && Math.abs(bend)>=.25 && Math.abs(bend)<=.35);
    }
  }
});

test('reach keeps the full two-beat wave after its scene start offset', () => {
  const player = {facing:1};
  const scene = {player, time:10, context:{motion:false}};
  LivingRoomScene.prototype.playGesture.call(scene, 'reach');
  const gesture = player.gesture;
  assert.equal(gesture.variant, 'wave');
  assert.ok(Math.abs(scene.time - gesture.since - .045) < 1e-9);
  assert.equal(gestureDuration(gesture), .90);
  for (const age of [.01,.05,.10]) {
    const poseAt=t=>gesturePose({...gesture,age:t},player).amount;
    assert.ok(poseAt(age)<poseAt(age+.01));
    assert.ok(Math.abs(poseAt(age)-poseAt(.90-age))<1e-9);
  }
  for (const join of [.18,.72]) {
    const amount=t=>gesturePose({...gesture,age:t},player).amount;
    const dt=.0001;
    assert.ok(Math.abs(amount(join+dt)-amount(join-dt))/(2*dt)<.01);
  }
  for (const age of [.18,.315,.45,.585,.72])
    assert.equal(gesturePose({...gesture,age},player).amount, 1);
  assert.ok(gesturePose({...gesture,age:.89},player).amount < .1);
  assert.equal(gesturePose({...gesture,age:.90},player), null);
  for (const variant of ['touch','pat'])
    assert.equal(gestureDuration({name:'reach',variant}), .53);
});

test('busy touch draws one continuous raised open-hand texture', () => {
  const texture = {image:{}, mask:[255], width:48,height:88};
  const openHand = {...texture};
  const assets = new Map([['idle',texture],['open',openHand]]);
  const parts = ['torso','head','arm_r'].map(id => ({id,assetId:'idle',
    parent:id==='torso'?null:'torso',pivot:[20,30],cropOffset:[0,0]}));
  Object.assign(parts[2],{elbow:[25,50],palm:[35,75],bentAssetId:'open'});
  const rig={parts,baseHeight:88,recommendedHeightPx:88,baseWidth:48,anchorX:.5,anchorY:1,nativeFacing:1};
  const actor={x:0,y:0,facing:1,gesture:{name:'reach',variant:'touch',amount:1,age:.25}};
  const layers=rigTransform(rig,assets,actor).layers.filter(p=>p.id==='arm_r');
  assert.equal(layers.length,1);
  assert.equal(layers[0].asset,openHand);
  const angle=Math.atan2(layers[0].matrix[1],layers[0].matrix[0]);
  assert.ok(angle < -1.08 && angle > -1.24);
});

test('wave keeps the shoulder anchored throughout two upper-arm swings in both facings', t => {
  // Exercise the segmented render path. The browser test uses real sleeve pixels.
  const previous=globalThis.document;
  const ctx={
    translate(){},beginPath(){},save(){},rotate(){},rect(){},restore(){},moveTo(){},
    arc(){},clip(){},drawImage(){},fillRect(){},clearRect(){},
    createLinearGradient:()=>({addColorStop(){}}),
    getImageData:(_,__,w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
  };
  globalThis.document={createElement:()=>({getContext:()=>ctx})};
  t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  const texture = {image:{}, mask:[255], width:80, height:100};
  const assets = new Map([['idle',texture]]);
  for (const facing of [-1,1]) {
    const torso = {id:'torso', assetId:'idle', pivot:[40,80], cropOffset:[0,0]};
    const arm = {id:facing<0?'arm_l':'arm_r', parent:'torso', assetId:'idle',
      pivot:[35,45], cropOffset:[0,0], elbow:[35,65], palm:[35,90]};
    const head = {...torso,id:'head',parent:'torso'};
    const rig = {parts:[torso,arm,head], baseHeight:100, recommendedHeightPx:100,
      baseWidth:80, anchorX:.5, anchorY:1, nativeFacing:facing};
    let previousAngle;
    for (const tick of [...Array.from({length:89},(_,i)=>i+1),4.5,88.3]) {
      const age=tick/100, gesture={name:'reach',variant:'wave',age};
      const actor={x:0,y:0,facing,gesture:{...gesture,amount:gesturePose(gesture,{facing}).amount}};
      const layers=rigTransform(rig,assets,actor).layers;
      const body=layers.find(l=>l.id==='torso'), sleeve=layers.find(l=>l.segment==='upper');
      const base=layers.find(l=>l.segment==='fore-base');
      const front=layers.filter(l=>['upper-front','outer-sleeve','fore'].includes(l.segment));
      assert.equal(layers.indexOf(base),layers.indexOf(sleeve)+1);
      assert.equal(layers.indexOf(body),layers.indexOf(base)+1);
      assert.deepEqual(front.map(l=>l.opacity),Array(3).fill(front[0].opacity));
      if ([4.5,86,88.3].includes(tick)) assert.equal(front[0].opacity,0);
      if (tick>=11 && tick<=80) assert.equal(front[0].opacity,1);
      const pivotAt=({matrix:[a,b,c,d,e,f]})=>[35*a+45*c+e,35*b+45*d+f];
      const [x,y]=pivotAt(sleeve), [sx,sy]=pivotAt(body);
      assert.ok(Math.abs(x-sx)<.04 && Math.hypot(x-sx,y-sy)<=.751);
      if ([18,32,45,59,72].includes(tick)) {
        const angle=Math.atan2(sleeve.matrix[1],sleeve.matrix[0]);
        if (previousAngle!==undefined) {
          const toward=(tick===32 || tick===59)?1:-1;
          assert.ok((angle-previousAngle)*toward*facing>.59);
        }
        previousAngle=angle;
      }
    }
  }
});
