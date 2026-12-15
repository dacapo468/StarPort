import { SEAT_PAT_DURATION, seatPatBeat } from './seated-reach.js';
import { maskEdgeFor, sampleAlphaMask } from './alpha-mask.js';
import { turnEffect } from './movement.js';

const identity = [1, 0, 0, 1, 0, 0];
const TAU = Math.PI * 2;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

function multiply([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
    a * k + c * l + e, b * k + d * l + f];
}

function joint([x, y], { angle = 0, dx = 0, dy = 0 } = {}) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c, s, -s, c, x + dx - c * x + s * y, y + dy - s * x - c * y];
}

function spring(state, key, target, stiffness, damping, dt) {
  const velocity = key + 'Velocity';
  state[velocity] += (stiffness * (target - state[key]) - damping * state[velocity]) * dt;
  state[key] += state[velocity] * dt;
}

const rigFacing = (actor, motion = true) =>
  Math.sign((motion && !actor.arcade && !actor.dash ? actor.visualFacing : actor.facing) || actor.facing || 1);

export function stepRig(actor, dt, rig, vx = actor.vx) {
  const facing = rigFacing(actor);
  const velocity = vx * facing * rig.nativeFacing;
  const state = actor.rigMotion ??= { vx: 0, facing };
  const flip = facing !== state.facing;
  if (flip) state.vx = -state.vx;
  const lag = clamp(velocity - state.vx, -630, 630);
  const drag = clamp(velocity / 3900, -.16, .16);
  const drives = {
    tail: [rig.tailDrag ?? -1, 1, .009, 135, 13],
    hair_back: [1, .68, .012, 98, 15],
    hair_l: [1, .68, .012, 99, 14],
    hair_r: [1, .62, .011, 87, 13],
  };
  for (const { id } of rig.parts) {
    const drive = drives[id];
    if (!drive) continue;
    const [sign, weight, inertia, stiffness, damping] = drive;
    const speed = id + 'Velocity';
    state[id] ??= 0;
    state[speed] ??= 0;
    if (flip) {
      state[id] = -state[id];
      state[speed] = -state[speed];
    }
    state[speed] += sign * inertia * lag;
    spring(state, id, sign * weight * drag, stiffness, damping, dt);
  }
  state.vx = velocity;
  state.facing = facing;
}

function dashPose(rig) {
  const forward = rig.nativeFacing;
  const leg = rig.dashLegScale ?? 1;
  return {
    torso: { angle: forward * .14 },
    head: { angle: -forward * .09 },
    leg_l: { angle: forward * -.19 * leg, dy: -17 * leg },
    leg_r: { angle: forward * .20 * leg, dy: -18 * leg },
    arm_l: { angle: forward * (rig.dashArmL ?? .19 * (rig.armSwingL ?? rig.armSwing ?? 1)) },
    arm_r: { angle: forward * (rig.dashArmR ?? -.26 * (rig.armSwingR ?? rig.armSwing ?? 1)) },
  };
}

function stepLeg(part, phase, blend, torso, rig, planted) {
  const half = (phase / Math.PI + (part.id === 'leg_r' ? 1 : 0)) % 2;
  const stance = half < 1;
  const progress = half % 1;
  const sweep = stance ? 1 - 2 * progress : -Math.cos(Math.PI * progress);
  const pixels = rig.baseHeight / rig.recommendedHeightPx;
  const [footX, footY] = part.sole;
  const x = footX + sweep * rig.nativeFacing * (rig.stepReach || 0) * pixels * blend * (1 - .8 * planted) - torso[4];
  const y = footY - (stance ? 0 : Math.sin(Math.PI * progress) * 7 * pixels * blend) - torso[5];
  const [pivotX, pivotY] = part.pivot;
  // Invert the trunk first, so its bob and lean do not drag the planted shoe.
  const localX = torso[0] * x + torso[1] * y - pivotX;
  const localY = torso[2] * x + torso[3] * y - pivotY;
  const rest = Math.atan2(footY - pivotY, footX - pivotX);
  const length = Math.hypot(footX - pivotX, footY - pivotY);
  const angle = clamp(Math.acos(clamp(localX / length, -1, 1)) - rest, -.23, .23);
  // Continue the step with a small hip translation once rotation reaches
  // its limit. The shoe rolls less while the sole still reaches the target.
  return {
    angle,
    dx: clamp(localX - length * Math.cos(rest + angle), -40, 40),
    dy: clamp(localY - length * Math.sin(rest + angle), -52, 52),
  };
}

const gestureDurations = { 'high-five': .52, reach: .53, 'seat-pat': SEAT_PAT_DURATION, poke: .33, boo: .44, taunt: .39, shoulder: .38 };
const gestureHold = { 'high-five': [.16, .27], reach: [.22, .34], poke: [.055, .14], boo: [.15, .28] };

const waveRise = .18, waveHold = .54;
function smooth(t) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

export function gestureDuration({ name, variant }) {
  return name === 'reach' && variant === 'wave' ? .90 : gestureDurations[name];
}

export function gesturePose({ name, age, direction, stage, variant }, actor) {
  const duration = gestureDuration({ name, variant });
  const t = age / duration;
  if (!(t >= 0 && t < 1)) return null;
  if (name === 'seat-pat') {
    const { reach, tap } = seatPatBeat(age);
    const side = Math.sign(direction?.x) || actor.facing || 1;
    return { amount: reach, lean: side * reach * (.11 + .045 * tap), x: 0, z: 0, squash: .012 * reach * tap };
  }
  const peak = duration * .21;
  const [rise, release] = name === 'reach' && variant === 'wave' ? [waveRise, waveRise + waveHold] : gestureHold[name] ?? [peak, peak];
  const curve = Math.min(age / rise, 1, (duration - age) / (duration - release));
  const amount = name === 'reach' && variant === 'wave' ? smooth(curve) : Math.sin(curve * Math.PI / 2) * (name === 'shoulder' && stage === 2 ? Math.cos(t * 6.5) : 1);
  const seated = actor.seat && !actor.transition;
  const facing = (seated && Math.sign(direction?.x)) || actor.facing || 1;
  const lean = { 'high-five': .045, reach: variant === 'wave' ? .031 : .065, poke: .36, boo: -.09, taunt: .31, shoulder: stage === 3 ? .34 : .22 }[name];
  const load = Math.sin(Math.PI * Math.min(1, t / .22));
  const settle = t > .65 ? Math.sin(Math.PI * (t - .65) / .35) : 0;
  return { amount, lean: facing * (lean * amount - (name === 'poke' ? .07 : .023) * load - (name === 'reach' ? 0 : .024 * settle)),
    x: seated ? (name === 'shoulder' ? facing * 4 * amount : 0) : facing * (name === 'poke' ? 8 : name==='high-five' ? 4 : 0) * amount,
    squash: (name === 'boo' ? .12 * load + .092 * settle : .033 * load),
    z: seated ? 0 : name === 'boo' ? Math.sin(t * Math.PI) * 20 : 0 };
}

function pose(actor, rig) {
  const phase = (actor.walkPhase || 0) % TAU;
  const sliding = actor.pushPose === 'slide';
  const blend = sliding ? 0 : actor.moveBlend || 0;
  const step = Math.sin(phase) * blend;
  const breath = Math.sin(actor.breathPhase || 0);
  const air = clamp(((actor.z || 0) + Math.max(0, actor.vz || 0) / 13) / 20, 0, 1);
  const forward = rig.nativeFacing;
  const armSwingL = forward * (rig.armSwingL ?? rig.armSwing ?? 1);
  const armSwingR = forward * (rig.armSwingR ?? rig.armSwing ?? 1);
  const springSign = (actor.rigMotion?.facing || rigFacing(actor)) * rigFacing(actor);
  const angle = (id, limit) => clamp(springSign * (actor.rigMotion?.[id] || 0), -limit, limit);
  const hairLimit = rig.hairLimit ?? .15;
  const leg = rig.dashLegScale ?? 1;
  const slideLean = (actor.lean || 0) * rigFacing(actor) * forward;
  const lean = sliding ? slideLean : forward * blend * (actor.pushPose === 'brace' ? .075 : .036);
  const bob = -Math.abs(step) * 20 + breath * 2;
  const joints = {
    torso: { angle: lean, dy: bob },
    head: { angle: -lean * .72 + step * .023, dy: -breath * 1.2 },
    leg_l: { angle: forward * (step * .22 + air * .22) * leg, dy: (-Math.max(0, step) * 19 - air * 17 - bob) * leg },
    leg_r: { angle: forward * (-step * .22 - air * .19) * leg, dy: (-Math.max(0, -step) * 19 - air * 27 - bob) * leg },
    arm_l: { angle: armSwingL * (-step * .19 - air * .31) },
    arm_r: { angle: armSwingR * (step * .19 + air * .23) },
    tail: { angle: angle('tail', rig.tailLimit ?? .42) },
    hair_back: { angle: angle('hair_back', hairLimit) },
    hair_l: { angle: angle('hair_l', hairLimit) },
    hair_r: { angle: angle('hair_r', hairLimit) },
  };
  if (actor.dash) return { ...joints, ...dashPose(rig) };
  for (const [part, change] of Object.entries(actor.bonePose?.joints ?? {})) {
    const rest = joints[part] ?? {};
    joints[part] = { ...change, angle: (rest.angle || 0) + (change.angle || 0),
      dx: (rest.dx || 0) + (change.dx || 0), dy: (rest.dy || 0) + (change.dy || 0) };
  }
  if (!air && (rig.stepReach || sliding)) {
    const trunk = joint(rig.parts.find(part => part.id === 'torso').pivot, joints.torso);
    for (const part of rig.parts) {
      if (part.sole && !actor.bonePose?.step) joints[part.id] = stepLeg(part, phase, blend, trunk, rig, actor.plantedGait || 0);
    }
  }
  if (actor.gesture) {
    const { name, amount, age, variant } = actor.gesture;
    const raise = (id, angle, dx, dy) => {
      joints[id] = { angle: forward * angle * amount, dx: forward * dx * amount, dy: dy * amount };
    };
    const leading = forward < 0 ? 'arm_l' : 'arm_r';
    const other = forward < 0 ? 'arm_r' : 'arm_l';
    // Arm angles are local to the mirrored sprite. Poke's angle also
    // compensates for the world-space forward lean around the feet.
    if (name === 'boo') {
      raise(leading, -2.02, 24, -18);
      raise(other, 1.94, -27, -18);
      joints.head.angle += forward * .10 * amount;
    } else if (name === 'poke') {
      raise(leading, -1.65, 14, -5);
      raise(other, .10, -8, -7);
      joints.head.angle -= forward * .18 * amount;
      joints[forward < 0 ? 'leg_l' : 'leg_r'] = { angle: -forward * .11 * amount, dx: forward * 22 * amount };
    } else if (name === 'high-five') {
      raise(leading, -.95, 0, 0);
      joints[leading].bend = -forward * 1.25 * amount;
      joints[leading].forearmFront = true;
    } else if (name === 'reach' && variant === 'touch') {
      raise(leading, -1.16, 0, 0);
      joints[leading].bend = 0;
      joints[leading].forearmFront = true;
    } else if (name === 'reach') {
      if (variant === 'wave') {
        const phase = clamp((age - waveRise) / waveHold, 0, 1);
        const beat = 2 * TAU * phase;
        const sway = Math.cos(beat);
        const part = rig.parts.find(p => p.id === leading);
        const restUpper = Math.atan2(forward * (part.cropOffset[0] + part.elbow[0] - part.pivot[0]),
          part.cropOffset[1] + part.elbow[1] - part.pivot[1]);
        const restFore = Math.atan2(forward * (part.palm[0] - part.elbow[0]), part.palm[1] - part.elbow[1]);
        const upperTurn = 1.86 + .32 * sway - restUpper;
        // Ease the lag in at either end so that the palm enters and leaves the hold smoothly.
        const lag = .15 * TAU * smooth(phase / .14) * smooth((1 - phase) / .14);
        const bend = .21 - .11 * Math.cos(beat - lag) - (restFore - restUpper);
        const pixel = rig.baseHeight / rig.recommendedHeightPx;
        raise(leading, -upperTurn, 0, -.75 * pixel);
        joints[leading].bend = -forward * bend * amount;
        joints[other].angle += forward * .11 * amount;
        joints.head.angle += forward * (-.055 + .018 * sway) * amount;
        joints.torso.angle += forward * (.012 + .018 * sway) * amount;
      } else {
        raise(leading, -1.03, 0, 0);
        joints[leading].bend = -forward * (.73 - .085 * Math.sin((age ?? 0) * 18)) * amount;
        joints.head.angle += forward * .10 * amount;
      }
      joints[leading].forearmFront = true;
    } else if (name === 'taunt') {
      raise(leading, -1.46, 22, -9);
      raise(other, .39, 4, -9);
      joints.head.angle += forward * .19 * amount;
    }
  }
  for (const id of ['arm_l', 'arm_r']) {
    const arm = joints[id];
    if (actor.gesture?.name === 'reach' && actor.gesture.variant === 'wave' && id === (forward < 0 ? 'arm_l' : 'arm_r')) continue;
    if (actor.gesture && ['boo', 'poke', 'taunt'].includes(actor.gesture.name)) continue;
    if (['workDone','levelUp'].includes((actor.intimacy ?? actor.interactionBeat)?.name)) {
      const part = rig.parts.find(p=>p.id===id);
      if (part?.elbow) {
        const dx=part.cropOffset[0]+part.elbow[0]-part.pivot[0];
        const dy=part.cropOffset[1]+part.elbow[1]-part.pivot[1];
        const foreX=part.palm[0]-part.elbow[0];
        const foreY=part.palm[1]-part.elbow[1];
        const kink=Math.atan2(dx*foreY-dy*foreX,dx*foreX+dy*foreY);
        const weight=arm.cheerWeight ?? 0;
        if (weight) {
          // The celebration supplies its own jump and arm pose. Adding the
          // ordinary airborne swing here turns the palms back toward the ears.
          arm.angle=actor.bonePose.joints[id].angle+Math.atan2(dx,dy)*weight;
          arm.dx=(id==='arm_l' ? -1 : 1)*2.5*rig.baseHeight/rig.recommendedHeightPx*weight;
        }
        if (arm.bend != null) arm.bend -= kink*weight;
      }
    } else arm.angle = clamp(arm.angle, -1.48, 1.48);
    if (arm.bend != null) continue;
    const raised = clamp((Math.abs(arm.angle) - .65) / .83, 0, 1);
    arm.dx = (arm.dx || 0) * (1 - raised) + (id === 'arm_l' ? 1 : -1) * raised * 9;
    arm.dy = (arm.dy || 0) * (1 - raised) + raised * 3;
  }
  if (rig.legTravel) {
    for (const id of ['leg_l', 'leg_r']) {
      joints[id].dx = clamp(joints[id].dx || 0, ...rig.legTravel.x);
      joints[id].dy = clamp(joints[id].dy || 0, ...rig.legTravel.y);
    }
  }
  return joints;
}

const elbowTextures = new WeakMap();

function segments(asset, [ex, ey], palm, radius) {
  const key = [ex,ey,...palm,radius].join(',');
  const cache = elbowTextures.get(asset.image) ?? new Map();
  if (cache.has(key)) return cache.get(key);
  const {width, height} = asset;
  const pair = [true, false].map(upper => {
    const direction=Math.atan2(palm[1]-ey,palm[0]-ex);
    const reach=Math.hypot(width,height)*2;
    const dy=Math.sin(direction);
    const slope=dy>.001 ? Math.cos(direction)/dy : 0;
    const edges=[ey+ex*slope,ey-(width-ex)*slope];
    const top=upper || dy<=.001 ? 0 : Math.max(0,Math.floor(Math.min(ey-radius,...edges)));
    const bottom=!upper || dy<=.001 ? height : Math.min(height,Math.ceil(Math.max(ey+radius,...edges)));
    const image = document.createElement('canvas');
    image.width = width;
    image.height = bottom - top;
    const c = image.getContext('2d');
    c.translate(0, -top);
    c.beginPath();
    c.save();
    c.translate(ex,ey);c.rotate(direction);
    c.rect(upper?-reach:0,-reach,reach,2*reach);
    c.restore();
    c.moveTo(ex + radius, ey);
    c.arc(ex, ey, radius, 0, TAU);
    c.clip();
    c.drawImage(asset.image, 0, 0, width, height);
    return {top, asset:{...asset, image, height:image.height,
      ...sampleAlphaMask(image,width,image.height,maskEdgeFor(asset))}};
  });
  cache.set(key,pair);
  elbowTextures.set(asset.image,cache);
  return pair;
}

// Only the distal sleeve crosses the side locks. Its shoulder cap stays behind
// the face, with a feathered transition where the hair and fabric meet.
const outerSleevesByImage=new WeakMap();
function outerSleeve(asset,part) {
  if (outerSleevesByImage.has(asset.image)) return outerSleevesByImage.get(asset.image);
  const image=document.createElement('canvas');
  image.width=asset.width;image.height=asset.height;
  const c=image.getContext('2d');
  c.drawImage(asset.image,0,0);
  const x=part.pivot[0]-part.cropOffset[0],y=part.pivot[1]-part.cropOffset[1];
  const dx=part.elbow[0]-x,dy=part.elbow[1]-y;
  const fade=c.createLinearGradient(x+.25*dx,y+.25*dy,x+.72*dx,y+.72*dy);
  fade.addColorStop(0,'transparent');fade.addColorStop(1,'black');
  c.globalCompositeOperation='destination-in';c.fillStyle=fade;
  c.fillRect(0,0,image.width,image.height);
  const sleeve={...asset,image,...sampleAlphaMask(image,image.width,image.height,maskEdgeFor(asset))};
  outerSleevesByImage.set(asset.image,sleeve);
  return sleeve;
}

function mapPoint([a,b,c,d,e,f], [x,y]) {
  return {x:a*x+c*y+e, y:b*x+d*y+f};
}

export function handPoint(layers, side) {
  const layer = layers?.find(l => l.id === side && l.palm);
  return layer && mapPoint(layer.matrix, layer.palm);
}

function solveArm(part, target, weight, lowerElbow = false) {
  const [ox,oy] = part.cropOffset;
  const [sx,sy] = part.pivot;
  const [ex,ey] = part.elbow;
  const [px,py] = part.palm;
  const ax=ox+ex-sx, ay=oy+ey-sy, bx=px-ex, by=py-ey;
  const upper=Math.hypot(ax,ay), fore=Math.hypot(bx,by);
  const dy=target.y-sy;
  const dx=target.x-sx;
  const side=part.id==='arm_l' ? -1 : 1;
  const planar=Math.hypot(dx,dy);
  // The hands come toward the viewer to cradle the rice. Project the bent
  // arm onto the sprite plane so close grips do not force the elbows upward.
  const depth=lowerElbow ? Math.min(.72*fore,Math.sqrt(Math.max(0,(upper+fore-.01)**2-planar**2))) : 0;
  const distance=clamp(Math.hypot(planar,depth),Math.abs(upper-fore)+.01,upper+fore-.01);
  const along=(upper**2+distance**2-fore**2)/(2*distance);
  const radius=Math.sqrt(Math.max(0,upper**2-along**2));
  const dir=Math.atan2(dy,dx);
  let ux,uy;
  if (lowerElbow) {
    const nx=dx/distance, ny=dy/distance, nz=depth/distance;
    const poleX=side*.50, dot=poleX*nx+ny;
    const px=poleX-dot*nx, py=1-dot*ny, pz=-dot*nz;
    const norm=Math.hypot(px,py,pz)||1;
    ux=along*nx+radius*px/norm;
    uy=along*ny+radius*py/norm;
  } else {
    const opening=Math.acos(clamp(along/upper,-1,1));
    ux=upper*Math.cos(dir+side*opening);
    uy=upper*Math.sin(dir+side*opening);
  }
  const fx=(lowerElbow?dx:distance*Math.cos(dir))-ux;
  const fy=(lowerElbow?dy:distance*Math.sin(dir))-uy;
  const normalize=a=>Math.atan2(Math.sin(a),Math.cos(a));
  const turn=normalize(Math.atan2(uy,ux)-Math.atan2(ay,ax));
  return {angle:turn*weight,bend:normalize(Math.atan2(fy,fx)-Math.atan2(by,bx)-turn)*weight,
    upperScale:lowerElbow?1+weight*(Math.hypot(ux,uy)/upper-1):1,
    foreScale:lowerElbow?1+weight*(Math.hypot(fx,fy)/fore-1):1,forearmFront:true};
}

// Shorten along the bone axis only, preserving sleeve width and the fixed end.
function projectBone(matrix, origin, end, scale) {
  if (scale == null || scale === 1) return matrix;
  const dx=end[0]-origin[0],dy=end[1]-origin[1];
  const k=(scale-1)/(dx*dx+dy*dy);
  const a=k*dx*dx,b=k*dx*dy,d=k*dy*dy;
  return multiply(matrix,[1+a,b,b,1+d,-a*origin[0]-b*origin[1],-b*origin[0]-d*origin[1]]);
}

export function rigTransform(rig, assets, actor, motion = true) {
  if (!rig) return null;
  const parts = rig.parts.map(part => ({ ...part, asset: (part.id === 'head' && actor.bonePose?.happy && assets.get(rig.happyHead)) || assets.get(part.assetId) }));
  if (parts.some(({ asset }) => !asset?.image || !asset.mask)) return null;

  const turn = turnEffect(actor, motion);
  const height = (motion ? actor.z || 0 : 0) + turn.hop;
  const scale = rig.recommendedHeightPx / rig.baseHeight;
  const facing = rigFacing(actor, motion);
  const squash = motion ? (actor.landSquash || 0) + (actor.intimacySquash || 0) : 0;
  const sx = scale * facing * rig.nativeFacing * Math.max(.85, (1 + squash * .5) * turn.scaleX);
  const sy = scale * (1 - squash) * turn.scaleY;
  let root = [sx, 0, 0, sy,
    actor.x - sx * rig.anchorX * rig.baseWidth,
    actor.y - height - sy * rig.anchorY * rig.baseHeight];
  const lean = actor.intimacyLean ?? (actor.intimacy ? actor.lean : 0);
  if (motion && lean) {
    const cos = Math.cos(lean), sin = Math.sin(lean);
    root = multiply([cos, sin, -sin, cos, actor.x * (1 - cos) + actor.y * sin,
      actor.y * (1 - cos) - actor.x * sin], root);
  }
  const joints = motion ? pose(actor, rig) : actor.dash ? dashPose(rig) : {};
  const byId = new Map(parts.map(part => [part.id, part]));
  const grip = actor.bonePose?.grip;
  const lift = grip ? clamp((.58 - grip.y) / .13, 0, 1) : 0;
  if (grip && joints.head) joints.head.dy = (joints.head.dy || 0) + 2.5 * lift / scale;
  const matrices = new Map();
  function worldJoint(part) {
    if (!matrices.has(part.id)) {
      const parent = part.parent ? worldJoint(byId.get(part.parent)) : identity;
      matrices.set(part.id, multiply(parent, joint(part.pivot, joints[part.id])));
    }
    return matrices.get(part.id);
  }
  const layers = [], forearms = [], lifted = [], outerSleeves = [];
  const waveBase=[];
  const waveFront=actor.gesture?.name==='reach' && actor.gesture.variant==='wave';
  const waveOverlay=waveFront ? smooth((actor.gesture.amount-.2)/.36) : 0;
  const cheer=['workDone','levelUp','greet'].includes((actor.intimacy??actor.interactionBeat)?.name);
  for (const part of parts) {
    let change = joints[part.id];
    const [x,y] = part.cropOffset;
    if (part.elbow && change?.bend != null) {
      const contact = actor.gesture?.contact;
      if (actor.gesture?.name === 'high-five' && contact) {
        const [a,b,c,d,e,f] = multiply(root,worldJoint(byId.get(part.parent)));
        const dx=contact.x-e, dy=contact.y-f, det=a*d-b*c;
        change=joints[part.id]=solveArm(part,{x:(d*dx-c*dy)/det,y:(a*dy-b*dx)/det},actor.gesture.amount);
      } else if (actor.bonePose?.holding) {
        const head = byId.get('head');
        const landmark = rig.mouth ?? [rig.anchorX*rig.baseWidth,.4*rig.baseHeight];
        // Head and arms share the torso parent. Follow the nodded mouth in its coordinates.
        const mouth = mapPoint(joint(head.pivot, joints.head), landmark);
        const x = rig.anchorX*rig.baseWidth*(1-lift) + (mouth.x - facing * rig.nativeFacing * 2 / scale)*lift;
        const y = .58*rig.baseHeight*(1-lift) + (mouth.y + grip.biteOffset / scale)*lift;
        change=joints[part.id]=solveArm(part,{x:x+(part.id==='arm_l'?-1:1)*grip.width/scale,y},grip.weight,true);
      }
    }
    const matrix=multiply(multiply(root,worldJoint(part)),[1,0,0,1,x,y]);
    if (!waveFront && change?.bend === 0 && change.forearmFront && part.elbow) {
      forearms.push({id:part.id, asset:assets.get(part.bentAssetId) || part.asset, matrix, palm:part.palm});
      continue;
    }
    if (change?.bend != null && part.elbow && typeof document !== 'undefined') {
      const texture=assets.get(part.bentAssetId) || part.asset;
      const radius=part.elbowRadius ?? Math.max(8,Math.min(texture.width*.22,Math.hypot(part.palm[0]-part.elbow[0],part.palm[1]-part.elbow[1])*.32));
      const [upper,fore]=segments(texture,part.elbow,part.palm,radius);
      const shoulder=[part.pivot[0]-x,part.pivot[1]-y];
      const upperMatrix=projectBone(matrix,shoulder,part.elbow,change.upperScale);
      const upperLayer={id:part.id,segment:'upper',asset:upper.asset,matrix:upperMatrix};
      if (waveFront && change.forearmFront) {
        // The base sleeve stays behind the lapel. Reveal the shoulder over the
        // jacket only as the arm rises, keeping both copies under the hair.
        waveBase.push(upperLayer);
        lifted.push({...upperLayer,segment:'upper-front',opacity:waveOverlay});
      } else (cheer ? lifted : layers).push(upperLayer);
      if (change.cheerWeight>0 || grip || waveFront) {
        const sleeve=outerSleeve(upper.asset,part);
        outerSleeves.push({id:part.id,segment:'outer-sleeve',asset:sleeve,matrix:upperMatrix,opacity:waveFront ? waveOverlay : grip?.weight ?? change.cheerWeight});
      }
      const stretch=(change.upperScale ?? 1)-1;
      const turn=multiply(matrix,joint(part.elbow,{angle:change.bend,
        dx:(part.elbow[0]-shoulder[0])*stretch,dy:(part.elbow[1]-shoulder[1])*stretch}));
      const foreMatrix=projectBone(turn,part.elbow,part.palm,change.foreScale);
      const layer={id:part.id,segment:'fore',asset:fore.asset,palm:[part.palm[0],part.palm[1]-fore.top],
        elbow:[part.elbow[0],part.elbow[1]-fore.top],
        matrix:multiply(foreMatrix,[1,0,0,1,0,fore.top])};
      if (waveFront && change.forearmFront) {
        waveBase.push({id:part.id,segment:'fore-base',asset:layer.asset,matrix:layer.matrix,opacity:1});
        forearms.push({...layer,opacity:waveOverlay});
      } else (cheer ? lifted : change.forearmFront ? forearms : layers).push(layer);
    } else {
      layers.push({id:part.id,asset:part.asset,matrix,palm:part.palm});
    }
  }
  if (waveBase.length) layers.splice(layers.findIndex(layer=>layer.id==='torso'),0,...waveBase);
  const front=layers.findLastIndex(layer=>layer.id==='torso'||layer.segment==='upper');
  if (!grip && !waveFront) layers.splice(front+1,0,...forearms);
  if (waveFront || (cheer && (actor.intimacy??actor.interactionBeat)?.name !== 'greet')) {
    const head=layers.findIndex(layer=>layer.id==='head');
    layers.splice(head<0?layers.length:head,0,...lifted.filter(layer=>layer.segment!=='fore'));
    if (!waveFront) layers.push(...outerSleeves);
    layers.push(...lifted.filter(layer=>layer.segment==='fore'));
  } else layers.push(...lifted);
  if (grip || waveFront) {
    layers.push(...outerSleeves, ...forearms);
  }
  return { layers, x: actor.x, y: actor.y - height, height };
}

export function layerContains({ asset, matrix: [a, b, c, d, e, f] }, point) {
  const det = a * d - b * c;
  const x = ((point.x - e) * d - (point.y - f) * c) / det;
  const y = ((point.y - f) * a - (point.x - e) * b) / det;
  if (x < 0 || y < 0 || x >= asset.width || y >= asset.height) return false;
  const col = Math.floor(x * asset.maskWidth / asset.width);
  const row = Math.floor(y * asset.maskHeight / asset.height);
  return asset.mask[row * asset.maskWidth + col] > 32;
}
