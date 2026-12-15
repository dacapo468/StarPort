const TAU = 2 * Math.PI;
const clamp = n => Math.max(0, Math.min(1, n));
const ease = n => { const t = clamp(n); return t * t * (3 - 2 * t); };
const rise = (age, start, duration) => ease((age - start) / duration);
const arc = (age, start, duration) => {
  const progress = (age - start) / duration;
  return progress > 0 && progress < 1 ? Math.sin(Math.PI * progress) : 0;
};
const pulse = (age, from, attack, hold, release) =>
  rise(age, from, attack) * (1 - rise(age, from + attack + hold, release));
const bone = (angle, dy = 0, dx = 0) => ({ angle, dy, dx });
const side = actor => Math.sign(actor.facing) || 1;

function arms(native, front, rear, lift = 0) {
  const leading = native < 0 ? 'arm_l' : 'arm_r';
  const trailing = native < 0 ? 'arm_r' : 'arm_l';
  return { [leading]: bone(front * native, lift), [trailing]: bone(rear * native, lift) };
}

function headAndHair(native, tilt, swing = tilt * .5) {
  return { head: bone(native * tilt), hair_back: bone(-native * swing),
    hair_l: bone(-native * swing), hair_r: bone(-native * swing * .8), tail: bone(native * swing) };
}

// Body offsets are visual. Joint values are in the sprite's native coordinates.
export function memoryInteractionPose(actor, time) {
  const beat = actor.memoryBeat;
  if (!beat || beat.until <= time || actor.intimacy || actor.state !== 'happy' || actor.seat || actor.dash) return null;
  const age = time - beat.since;
  const amount = pulse(age, 0, .22, .63, .38);
  if (beat.key === 'tailWag') {
    return { facing: beat.facing, joints: { tail: bone(Math.sin(age * 32) * .39 * amount) } };
  }
  return { joints: { head: bone(Math.sin(age * 9) * .09 * amount, 8 * amount) } };
}

export function companionInteractionPose(actor, time, native = 1) {
  const beat = actor.intimacy ?? actor.interactionBeat;
  if (!beat || (beat.until != null && time >= beat.until)) return null;
  const age = Math.max(0, time - (beat.since ?? time));
  const facing = beat.direction || side(actor);
  const head = (tilt, sway) => headAndHair(native, tilt, sway);
  const hands = (front, rear, lift) => arms(native, front, rear, lift);
  const cheer = (angle, weight, flick=0) => ({
    arm_l:{angle:angle*weight, bend:-.29*weight+flick, cheerWeight:weight, forearmFront:true},
    arm_r:{angle:-angle*weight, bend:.29*weight+flick, cheerWeight:weight, forearmFront:true},
  });
  const breath = Math.sin(age * 5);
  const flinch = pulse(age, .035, .085, .10, .35);
  const feet = actor.seat && !actor.transition ? 0 : 1;

  switch (beat.name) {
    case 'busyPet':
      return { joints: head(.13 * arc(age, 0, .42)), squash: .017 * arc(age, 0, .42) };
    case 'pensiveDecline': {
      const dip = pulse(age, 0, .20, .26, .32);
      const sway = Math.sin((age - .20) * 14) * pulse(age, .12, .12, .20, .24);
      return { joints: head(.15 * dip + .034 * sway), squash: .012 * dip };
    }
    case 'beckon': {
      const look = pulse(age, 0, .13, .18, .19);
      const dash = rise(age, .36, .17);
      return { lean: facing * (.13 * dash - .08 * look), squash: -.045 * look,
        z: feet * 6 * arc(age, .35, .34), joints: { ...head(-.28 * look),
          ...hands(-.67 * look, .17 * look, -9 * look) } };
    }
    case 'beckon_arrived': {
      const skid = pulse(age, 0, .08, .03, .30);
      return { lean: facing * -.13 * skid, squash: .09 * skid,
        joints: { ...head(-.24 * skid), ...hands(-.59 * skid, .52 * skid) } };
    }
    case 'tease_playful_reply': {
      const bounce = arc(age, .04, .39);
      return { x: facing * 4 * bounce, lean: facing * .16 * bounce, z: feet * 9 * bounce,
        squash: -.05 * bounce, joints: { ...head(-.23 * bounce), ...hands(-.65 * bounce, .27 * bounce) } };
    }
    case 'tease_playful':
    case 'tease':
    case 'tease_warning': {
      if (beat.gesture === 'shoulder') {
        const recoil = arc(age, .01, .27);
        const reply = arc(age, .29, .38);
        return { x: facing * (5 * reply - 4 * recoil), lean: facing * (.18 * reply - .16 * recoil),
          squash: .048 * recoil, joints: { ...head(.26 * recoil - .20 * reply), ...hands(-.55 * reply, .17 * recoil) } };
      }
      if (beat.gesture === 'music-flinch') {
        const launch = arc(age, .01, .52);
        const handsUp = pulse(age, .02, .12, .19, .35);
        return { x: -facing * flinch * 6, z: launch * 33, lean: -facing * (.26 * flinch + .12 * launch),
          squash: .14 * arc(age, .49, .20) - .11 * launch,
          joints: { ...head(-.31 * handsUp, .19 * launch), ...hands(-1.87 * handsUp, 1.56 * handsUp, -12 * handsUp),
            leg_l: bone(-native * .17 * launch, -12 * launch), leg_r: bone(native * .14 * launch, -19 * launch) } };
      }
      if (beat.name === 'tease_warning') {
        const brace = pulse(age, .09, .19, 1.01, .16);
        const shake = Math.sin(age * 55) * brace;
        return { x: shake * 1.65, lean: facing * (.19 * brace - .135 * flinch), squash: .11 * brace,
          z: feet * arc(age, .015, .24) * 8,
          joints: { ...head(.24 * brace + .065 * shake), ...hands(-.83 * brace, .72 * brace, -11 * brace) } };
      }
      const jump = arc(age, .045, .32);
      return { x: -facing * 4 * flinch, z: feet * jump * 22, lean: -facing * .30 * flinch,
        squash: -.085 * jump + .12 * arc(age, .33, .23),
        joints: { ...head(.17 * flinch, .17 * jump), ...hands(-.97 * flinch, .75 * flinch, -19 * flinch) } };
    }
    case 'shoulder':
    case 'tease_upset': {
      const rock = arc(age, 0, .38);
      return { lean: facing * .13 * rock, squash: .06 * rock,
        joints: { ...head((beat.slot === 'cry' ? .24 : -.21) * rock), ...hands(-.39 * rock, .24 * rock) } };
    }
    case 'workDone': {
      const hop = arc(age, .06, .30) + .55 * arc(age, .45, .24);
      const wave = pulse(age, 0, .14, .54, .24);
      const flick = Math.sin(age * 20) * .035 * wave;
      return { z: feet * hop * 12, joints: { ...head(-.022 * wave,0), ...cheer(2.17, wave, flick) } };
    }
    case 'levelUp': {
      const hop = arc(age, .22, .56);
      return { z: feet * 24 * hop, squash: .12 * arc(age, 0, .22) - .05 * hop,
        joints: { ...head(-.025 * hop,0), ...cheer(2.20, hop, .04 * Math.sin(age*21) * hop) } };
    }
    case 'greet': {
      const surprise = arc(age, 0, .27);
      const wave = pulse(age, .16, .20, .40, .42);
      const flick = Math.sin(age * 23) * wave;
      return { z: feet * 13 * arc(age, .12, .45),
        lean: facing * (-.09 * surprise + .095 * wave), squash: .085 * surprise - .06 * wave,
        joints: { ...head(-.23 * surprise + .07 * flick, .10 * wave),
          ...hands(-.86 * wave, .25 * wave), [native<0?'arm_l':'arm_r']:{angle:-native*.86*wave,bend:-native*(1.33*wave+.22*flick),forearmFront:true} } };
    }
    case 'tietie':
    case 'tietie_pair': {
      const close = pulse(age, 0, .18, 1.87, .35);
      const hop = arc(age, .93, .39), encore = arc(age, 1.48, .34);
      const squeeze = arc(age, .82, .14) + .65 * arc(age, 1.38, .14);
      const outer = native < 0 ? 'arm_r' : 'arm_l';
      const inner = native < 0 ? 'arm_l' : 'arm_r';
      const sway = Math.sin(age * 7) * close;
      return { happy: close > .15, rigHappy: true, x: facing * close * 6, lean: facing * (.040 * close + .010 * sway),
        z: feet * (10 * hop + 7 * encore), squash: .055 * squeeze - .032 * (hop + encore),
        joints: { ...head(.085 * close + .017 * sway),
          [inner]: { angle: -native * .28 * close, bend: -native * .32 * close },
          [outer]: { angle: -native * 1.63 * close, bend: -native * .53 * close,
            dy: -8 * close, forearmFront: true } } };
    }
    case 'invite_approach':
      return { lean: facing * .04, joints: { ...head(.07), ...hands(-.32, .13) } };
    case 'invite_offer': {
      if (beat.invitation === 'tietie') {
        const tilt = .07 + .025 * breath;
        return { lean: facing * tilt, joints: { ...head(tilt), ...hands(-.27, .14) } };
      }
      const point = pulse(age, .12, .23, .55, .31);
      const toward = beat.hintFacing || facing;
      return { facing: point > .18 ? toward : facing, lean: toward * .15 * point,
        squash: -.05 * point, joints: { ...head(-.33 * point), ...hands(-1.20 * point, .24 * point) } };
    }
    case 'contest_yield':
    case 'contest_hold': {
      const wins = beat.name === 'contest_hold';
      const gesture = pulse(age, 0, .14, wins ? .34 : .19, .33);
      const swish = arc(age, .19, .24) * gesture;
      return { lean: facing * (wins ? .16 : -.19) * gesture, squash: (wins ? .11 : -.04) * gesture,
        joints: { ...head((wins ? -.22 : .22) * gesture), torso: bone(native * (wins ? .13 : -.08) * gesture, wins ? 16 * gesture : 0), ...hands((wins ? -.74 : -1.33) * gesture + .28 * swish,
          (wins ? .78 : .25) * gesture, -6 * gesture) } };
    }
    default: return null;
  }
}

export function pushInteractionPose(actor, time, native = 1) {
  if (!actor.pushPose) return null;
  const brace = actor.pushPose === 'brace';
  const playful = !brace && actor.pushExpression?.outcome === 'playful' && actor.pushExpression.until > time;
  const sway = Math.sin(time * (brace ? 16 : 10));
  const push = brace ? .05 * sway : playful ? .11 * sway : 0;
  return { lean: side(actor) * (brace ? .16 + push : -.10 + push),
    joints: { ...arms(native, brace ? -1.49 : playful ? -.88 + sway * .30 : -.33,
      brace ? 1.28 : playful ? .83 + sway * .29 : .28, brace ? -13 : playful ? -9 : 0),
    ...headAndHair(native, brace ? .18 : playful ? sway * -.14 : .08),
    torso: bone(native * (brace ? .08 + push * .46 : push * .58)) } };
}

