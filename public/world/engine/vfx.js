import { handPoint } from './rig.js';
import { drawRigLayers, transformedSpriteBounds } from './entities.js';

const MAX_AFTERIMAGES = 24;
const IMPACT_STAR = '\u2736';
const SPARKLE = '\u2726';
const EIGHTH_NOTE = '\u266A';
const BEAMED_NOTES = '\u266B';

export function dizzyOrbitCenter(transform) {
  const crown = transform.layers?.find(layer => layer.id === 'head') ??
    transform.layers?.find(layer => layer.id === 'seated-body');
  if (crown) {
    const [a, b, , , e, f] = crown.matrix;
    const x = crown.asset.width / 2;
    return { x: a * x + e, y: b * x + f - 8 };
  }
  if (transform.layers?.length) {
    const bounds = transformedSpriteBounds(transform);
    return { x: bounds.x + bounds.width / 2, y: bounds.y - 8 };
  }
  const { box, rotation, scaleX, scaleY } = transform;
  const x = (box.x + box.width / 2) * scaleX;
  const y = box.y * scaleY;
  const sin = Math.sin(rotation), cos = Math.cos(rotation);
  return { x: transform.x + cos * x - sin * y, y: transform.y + sin * x + cos * y - 8 };
}

export function stunOrbitCenters(effects, rows) {
  const actors = new Set(effects.filter(fx => fx.orbit && fx.life > 0).map(fx => fx.actor));
  if (!actors.size) return null;
  const centers = new Map();
  for (const { entity, transform } of rows) {
    if (actors.has(entity.original)) centers.set(entity.original, dizzyOrbitCenter(transform));
  }
  return centers;
}

export class Effects {
  effects = [];
  afterimages = [];
  spawnGesture(actor, direction, name, seat, origin = actor) {
    const height = origin === actor ? null : origin.height;
    if (name === 'wave') {
      this.spawnInteraction('heart', actor.x + direction.x * 26, actor.y - 78, { actor, direction: direction.x || 1 });
      return;
    }
    if (name === 'shoulder') {
      this.spawnInteraction('spark', origin.x + direction.x * 32, origin.y - (height != null ? height * .5 : 62),
        { actor, direction: direction.x || 1 });
      return;
    }
    if (name === 'touch' && seat) {
      this.spawnRing(seat.x - direction.x * 19, seat.y - 66, '#e5d6af', .32);
      return;
    }
    if (name === 'seat-pat' && seat) {
      this.spawnWarmLight(seat.x, seat.y + 8);
      this.spawnRing(seat.x, seat.y + 8, '#efd49e', .42);
      return;
    }
    const x = origin.x + direction.x * (name === 'poke' ? 67 : 36);
    const lift = height != null ? height * .45 + (name === 'poke' ? 0 : 17) :
      actor.seat ? 48 : name === 'reach' ? 61 : name === 'poke' ? 57 : 74;
    const y = origin.y + direction.y * 17 - lift;
    if (name === 'reach' || name === 'seat-pat') {
      this.spawnWarmLight(x, y);
    } else if (name === 'boo') {
      this.spawnRing(x, y, '#ffc886', .4);
      this.spawnRing(x, y, '#ffeab9', .58);
      this.spawnFloatingText(x, y - 19, '!', '#ff935e', .5);
    } else {
      this.spawnBurst(x, y, name === 'taunt' ? [IMPACT_STAR, '!', SPARKLE] : [IMPACT_STAR, SPARKLE]);
    }
  }
  spawnInteraction(kind, x, y, { motion = true, actor, autonomous = false, owner, direction = 1,
    directionY = 0, duration = kind === 'stun' ? 1.2 : .75 } = {}) {
    if (!motion) return;
    const start = this.effects.length;
    switch (kind) {
      case 'plant':
        this.spawnDust(x, y, { landing: true });
        break;
      case 'stun': {
        this.effects.push({ x, y, vx: 0, vy: 0, orbit: true, duration, life: duration, color: '#ffe68d',
          anchor: actor ? { x: actor.x, y: actor.y } : null, direction });
        break;
      }
      case 'warm':
        this.spawnWarmLight(x, y);
        this.spawnFloatingText(x + 8, y - 6, '♡', '#ffb4c7', .75, 12);
        break;
      case 'heart':
        this.spawnFloatingText(x, y, '♡', '#ffc1ce', .65, 14 * direction);
        break;
      case 'warning':
        this.spawnFloatingText(x, y, '💢', '#ff9879', .54, 0);
        break;
      case 'surprise':
        this.spawnFloatingText(x, y, '!', '#ffe098', .46, 20 * direction);
        break;
      case 'tear':
        this.effects.push({ x, y, color: '#9cdbff', duration: .47, life: .47, tear: true, vx: direction * 9, vy: 45 });
        break;
      case 'sweat':
        this.effects.push({ x, y, color: '#a9d8ed', duration: .35, life: .35, tear: true, vx: direction * 19, vy: -24 });
        break;
      case 'inviteMusic':
      case 'inviteGames':
        this.spawnFloatingText(x, y, kind === 'inviteMusic' ? EIGHTH_NOTE : SPARKLE, '#fff0b0', .78, direction * 24);
        break;
      case 'wind':
        for (const offset of [-8, 11]) {
          this.effects.push({ x: x - directionY * offset, y: y + direction * offset,
            vx: direction * 62, vy: directionY * 62, wind: true,
            duration: .23, life: .23, color: '#fff0cf' });
        }
        break;
      case 'slide':
        this.spawnDust(x, y);
        break;
      case 'impact':
        this.spawnRing(x, y, '#ffe5aa', .28);
        this.spawnFloatingText(x, y - 10, IMPACT_STAR, '#ffdb88', .25, 5 * direction);
        break;
      case 'flower':
        this.spawnFloatingText(x + direction * 8, y - 3, '✿', '#f2b5a6', .54, direction * 14);
        break;
      case 'spark':
        this.spawnFloatingText(x, y, SPARKLE, '#ffd589', .23, 16 * direction);
        break;
    }
    for (const effect of this.effects.slice(start)) {
      Object.assign(effect, { interactionEffect: true, actor, autonomous, owner });
    }
  }
  clearInteractions(target, { autonomousOnly = false, actor, preserveOrbits = false } = {}) {
    this.effects = this.effects.filter(effect => !effect.interactionEffect || (preserveOrbits && effect.orbit) ||
      (actor && effect.actor !== actor) || (autonomousOnly && !effect.autonomous) || (target && effect.actor !== target && effect.owner !== target));
    if (!autonomousOnly) {
      this.afterimages = this.afterimages.filter(ghost => !ghost.owner || (actor && ghost.actor !== actor) ||
        (target && ghost.owner !== target && ghost.actor !== target));
    }
  }
  spawnTeaSteam(actor, player) {
    const x = (actor.x + player.x) / 2;
    const y = actor.y - 76;
    this.spawnWarmLight(x, y);
    for (let i = 0; i < 3; i++) this.spawnFloatingText(x + (i - 1) * 6, y - i * 5, '∿', '#ffdfaa', .65 + i * .09, i - 1);
  }
  spawnWarmLight(x, y) {
    this.spawnRing(x, y, '#ffe9aa', .57);
    this.effects.push({ x, y, color: '#ffe5a37a', duration: .46, life: .46, warm: true, vx: 0, vy: 0 });
  }
  scatterNotes(actor, motion, { owner } = {}) {
    this.effects = this.effects.filter(fx => fx.listener !== actor);
    if (!motion) return;
    const start = this.effects.length;
    for (const [i, text] of [EIGHTH_NOTE, BEAMED_NOTES, EIGHTH_NOTE, BEAMED_NOTES].entries()) {
      this.spawnFloatingText(actor.x + (i - 1.5) * 9, actor.y - 112,
        text, i % 2 ? '#fff0ac' : '#ffc383', .6 + i * .08, (i - 1.5) * 96);
    }
    this.spawnFloatingText(actor.x - 18, actor.y - 128, '!', '#ffb77f', .40, -57);
    this.spawnFloatingText(actor.x + 23, actor.y - 119, '?', '#ffe6ad', .52, 62);
    for (const fx of this.effects.slice(start)) Object.assign(fx, { interactionEffect: true, actor, owner });
  }
  spawnListeningNote(actor) {
    this.spawnFloatingText(actor.x + 14, actor.y - 114, BEAMED_NOTES, '#ffe2a6', 1, 12);
    this.effects.at(-1).listener = actor;
  }
  spawnAfterimage(layers, depth, actor, owner) {
    if (this.afterimages.length === MAX_AFTERIMAGES) this.afterimages.shift();
    this.afterimages.push({ layers, depth, actor, owner, life: owner ? .15 : .21 });
  }
  spawnDashStart(actor) {
    const first = this.effects.length;
    this.spawnDust(actor.x, actor.y, { landing: true });
    const { x, y } = actor.dash;
    for (const offset of [-12, 8]) {
      this.effects.push({ x: actor.x - y * offset, y: actor.y + x * offset - 18,
        vx: x * 72, vy: y * 72, wind: true, duration: .17, life: .17, color: '#fff2d6' });
    }
    for (const fx of this.effects.slice(first)) {
      fx.dashEffect = true;
      fx.actor = actor;
    }
  }
  clearDash(actor) {
    this.afterimages = actor ? this.afterimages.filter(ghost => ghost.actor !== actor) : [];
    this.effects = this.effects.filter(fx => !fx.dashEffect || (actor && fx.actor !== actor));
  }
  spawnFloatingText(x, y, text, color = '#ffe3a4', duration = 1.1, vx = 0) {
    this.effects.push({ x, y, text, color, duration, life: duration, vx, vy: -38 });
  }
  spawnRing(x, y, color = '#ffe8aa', duration = 0.45) {
    this.effects.push({ x, y, color, duration, life: duration, ring: true, vx: 0, vy: 0 });
  }
  spawnDust(x, y, { landing = false, rug = false } = {}) {
    const color = rug ? '#dcc49b' : '#e9c4a4';
    if (landing) this.spawnRing(x, y, color, .3);
    for (const direction of [-1, 1]) {
      this.effects.push({ x: x + direction * 4, y, color, duration: .27, life: .27,
        dust: true, vx: direction * (landing ? 25 : 13), vy: -8 });
    }
  }
  spawnBurst(x, y, symbols = ['♥', '✦', '♥', '✧']) {
    symbols.forEach((symbol, i) => this.spawnFloatingText(x + (i - 1.5) * 15, y,
      symbol, i % 2 ? '#ffe091' : '#ff86a8', 1 + i * .1, (i - 1.5) * 22));
  }
  update(dt) {
    for (const ghost of this.afterimages) ghost.life -= dt;
    this.afterimages = this.afterimages.filter(ghost => ghost.life > 0);
    for (const fx of this.effects) {
      fx.life -= dt;
      fx.x += fx.vx * dt;
      fx.y += fx.vy * dt;
    }
    this.effects = this.effects.filter(fx => fx.life > 0);
  }
  render(ctx, orbitCenters) {
    ctx.save();
    ctx.font = 'bold 24px system-ui';
    ctx.textAlign = 'center';
    for (const fx of this.effects) {
      ctx.globalAlpha = Math.min(1, fx.life * 3);
      ctx.fillStyle = ctx.strokeStyle = fx.color;
      if (fx.orbit) {
        const t = 1 - fx.life / fx.duration;
        const center = orbitCenters?.get(fx.actor);
        const x = center?.x ?? fx.x + (fx.anchor ? fx.actor.x - fx.anchor.x : 0);
        const y = center?.y ?? fx.y + (fx.anchor ? fx.actor.y - fx.anchor.y : 0);
        for (let i = 0; i < 4; i++) {
          const angle = fx.direction * t * 8 + i * Math.PI / 2;
          const cx = x + Math.cos(angle) * 19, cy = y + Math.sin(angle) * 5;
          const tips = i % 2 ? 4 : 5, radius = i % 2 ? 3.7 : 5;
          ctx.beginPath();
          for (let n = 0; n < tips * 2; n++) {
            const ray = n * Math.PI / tips - Math.PI / 2 + t * .65;
            const r = n % 2 ? radius * .43 : radius;
            const px = cx + r * Math.cos(ray), py = cy + r * Math.sin(ray);
            if (n === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = i % 2 ? '#ffeb9a' : '#ffd357';
          ctx.fill();
          ctx.strokeStyle = '#745032';
          ctx.lineWidth = 1.15;
          ctx.stroke();
        }
      } else if (fx.tear) {
        ctx.beginPath();
        ctx.ellipse(fx.x, fx.y, 2.6, 4.2, .2, 0, Math.PI * 2);
        ctx.fill();
      } else if (fx.warm) {
        glow(ctx, fx.x, fx.y, 11 + (1 - fx.life / fx.duration) * 22, fx.color);
      } else if (fx.ring) {
        ctx.beginPath();
        ctx.ellipse(fx.x, fx.y, 8 + (1 - fx.life / fx.duration) * 25, 6, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (fx.dust) {
        ctx.globalAlpha *= .38;
        ctx.beginPath();
        ctx.ellipse(fx.x, fx.y, 2.5, 1.6, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (fx.wind) {
        ctx.beginPath();
        ctx.moveTo(fx.x, fx.y);
        ctx.lineTo(fx.x - fx.vx * .32, fx.y - fx.vy * .32);
        ctx.stroke();
      } else ctx.fillText(fx.text, fx.x, fx.y);
    }
    ctx.restore();
  }
}

export function drawAfterimage(ctx, ghost) {
  ctx.save();
  ctx.globalAlpha *= .33 * ghost.life / .21;
  drawRigLayers(ctx, ghost.layers);
  ctx.restore();
}
export function glow(ctx, x, y, radius, color) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, 'transparent');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

export function drawIntimacySticker(ctx, x, y, action, expression, time, motion) {
  const special = action.name === 'hug_telegraph' ? 'heart' : action.name === 'follow_caught' ? 'surprise' : null;
  const emotion = special || ((action.gesture || !expression) && action.slot);
  if (!emotion) return;
  ctx.save();
  ctx.translate(x, y);
  const age = Math.max(0, time - (action.since ?? time));
  const pulse = action.gesture && age < .32 ? Math.sin(age / .32 * Math.PI) : 0;
  if (motion && pulse) ctx.rotate((action.gesture === 'shoulder' ? .12 : -.24) * pulse);
  const scale = !motion ? 1 : special === 'heart' ? 1 + .13 * Math.sin(time * 10) : 1 + pulse * .18;
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.strokeStyle = emotion === 'cry' ? '#83d9ff' : emotion === 'surprise' ? '#ffdc8a' : '#ff9bb8';
  ctx.beginPath();
  if (emotion === 'cry') {
    ctx.moveTo(0, -12);
    ctx.bezierCurveTo(-20, 11, 19, 12, 0, -12);
    ctx.moveTo(13, -4);
    ctx.bezierCurveTo(5, 9, 24, 10, 13, -4);
  } else if (emotion === 'pout') {
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
      ctx.moveTo(dx * 2, dy * 8);
      ctx.lineTo(dx * 3, dy * 3);
      ctx.lineTo(dx * 8, dy * 2);
    }
  } else if (emotion === 'shy') {
    for (let i = -8; i <= 8; i += 5) { ctx.moveTo(i, 4); ctx.lineTo(i + 3, -2); }
  } else if (emotion === 'surprise') {
    ctx.moveTo(0, -11); ctx.lineTo(0, 1);
    ctx.moveTo(0, 7); ctx.lineTo(0, 7.2);
  } else {
    ctx.moveTo(0, 8);
    ctx.bezierCurveTo(-24, -7, -6, -17, 0, -6);
    ctx.bezierCurveTo(6, -17, 24, -7, 0, 8);
  }
  ctx.stroke();
  ctx.restore();
  return { x: x - 25 * scale, y: y - 18 * scale, width: 50 * scale, height: 36 * scale };
}

export function drawPensiveDots(ctx, { x, y, actor }, time, colors, motion) {
  const offset = [...String(actor.id)].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const phase = (time + offset) % 19;
  ctx.save();
  ctx.globalAlpha = motion && phase < 1.4 ? .52 + .28 * Math.sin(phase / 1.4 * Math.PI) : .52;
  ctx.fillStyle = colors?.ink || '#595067';
  ctx.strokeStyle = colors?.panel || '#fff9ea';
  ctx.lineWidth = .85;
  for (const dx of [-5, 0, 5]) {
    ctx.beginPath();
    ctx.arc(x + dx, y, 1.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
}

function palmContact(row,target,fallback) {
  const palms=['arm_l','arm_r'].map(side=>handPoint(row?.transform?.layers,side)).filter(Boolean);
  return palms.sort((a,b)=>Math.hypot(a.x-target.x,a.y-target.y)-Math.hypot(b.x-target.x,b.y-target.y))[0]??fallback;
}

export function drawBondEffects(ctx, interactions, rows, time, motion) {
  const flash = interactions.musicFlash;
  const five = interactions.highFive;
  const sofa = interactions.sofa;
  if (!flash && !five && !sofa) return;
  const shoulder = actor => {
    const row = rows.find(({ entity }) => entity.original === actor);
    const box = row?.bounds;
    return { x: row?.entity.x ?? actor.x, y: box ? box.y + box.height * .38 : actor.y - 68 };
  };
  ctx.save();
  if (flash && flash.until > time) {
    const age = time - flash.since;
    ctx.globalAlpha = motion ? Math.min(1, (flash.until - time) * 4) : .75;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const pair of flash.pairs) {
      const [from, to] = pair.map(shoulder);
      const dx = to.x - from.x, dy = to.y - from.y;
      const length = Math.max(1, Math.hypot(dx, dy));
      const sign = motion && Math.floor(age * 18) % 2 ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(from.x + dx * .18, from.y + dy * .18);
      for (const [fraction, wave] of [[.31, -7], [.43, 8], [.51, -9], [.61, 7], [.7, -5], [.82, 0]]) {
        ctx.lineTo(from.x + dx * fraction - dy / length * wave * sign,
          from.y + dy * fraction + dx / length * wave * sign);
      }
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#6287bc';
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#f8f6db';
      ctx.stroke();
    }
  }
  if (five && five.until > time && time - five.since >= .16) {
    const participants = [interactions.scene.player, five.actor];
    for(const actor of participants){
      const layers=rows.find(row=>row.entity.original===actor)?.transform?.layers??[];
      drawRigLayers(ctx,layers.filter(layer=>layer.segment==='fore'));
    }
    const shoulders = participants.map(shoulder);
    const [a, b] = participants.map((actor, i) => palmContact(
      rows.find(row => row.entity.original === actor), shoulders[1-i], shoulders[i]));
    const age = time - five.since;
    const radius = motion ? 2.5 + age * 7 : 4;
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    ctx.globalAlpha = Math.min(.8, (five.until - time) * 4);
    ctx.beginPath();
    ctx.arc(x, y, radius * 1.24, 0, 2 * Math.PI);
    ctx.strokeStyle = '#f6d7a1';
    ctx.stroke();
    ctx.strokeStyle = '#a9663c';
    ctx.lineWidth = .65;
    ctx.fillStyle = '#fff0a3';
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8;
      const r = i % 2 ? radius * .31 : radius;
      ctx.lineTo(x + r * Math.cos(angle), y + r * Math.sin(angle));
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  if (sofa && sofa.until > time) {
    const { x, y } = sofa.slot.seat;
    const age = time - sofa.since;
    const pulse = motion ? age % .85 / .85 : .35;
    ctx.globalAlpha = .8 * (1 - pulse);
    ctx.fillStyle = '#ffd476';
    ctx.strokeStyle = '#f7b957';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, y - 9, 15 + pulse * 15, 5 + pulse * 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
