import { rememberPosition, TURN_DURATION, turnEffect } from './movement.js';
import { layerContains } from './rig.js';

export const ENTITY_STATES = new Set(['idle', 'move', 'sit', 'happy', 'work', 'interact']);
export function createEntity(fields) {
  const entity = { state: 'idle', facing: 1, vx: 0, vy: 0, radius: 18, hp: 100, maxHp: 100,
    invulnTimer: 0, hitFlashTimer: 0, actionTimer: 0, tags: new Set(),
    z: 0, vz: 0, walkPhase: 0, breathPhase: Math.random() * Math.PI * 2, moveBlend: 0,
    lean: 0, landSquash: 0, turnElapsed: TURN_DURATION, intimacyVisualX: 0, intimacyVisualLean: 0, ...fields };
  entity.lastFacing = Math.sign(entity.facing || 1);
  entity.visualFacing = fields.visualFacing ?? entity.facing;
  rememberPosition(entity);
  return entity;
}
export function setEntityState(entity, state, seconds = 0) {
  if (!ENTITY_STATES.has(state)) throw new RangeError('Unknown entity state: ' + state);
  entity.state = state;
  entity.actionTimer = seconds;
}
export const sortByDepth = entities => [...entities].sort((a, b) => (a.depth ?? a.y) - (b.depth ?? b.y));

export function spriteBounds(asset, x, y, height = asset.recommendedHeightPx, facing = 1) {
  const width = height * asset.width / asset.height;
  return { x: x - (facing < 0 ? 1 - asset.anchorX : asset.anchorX) * width, y: y - asset.anchorY * height, width, height };
}

export function spriteTransform(asset, entity, time, motion = true) {
  const blend = motion ? entity.moveBlend || 0 : 0;
  const step = Math.abs(Math.sin(entity.walkPhase || 0));
  const breath = motion ? Math.sin(entity.breathPhase || 0) * .012 : 0;
  const turn = turnEffect(entity, motion);
  const height = (motion ? (entity.z || 0) + step * blend * 4.5 : 0) + turn.hop;
  const petElapsed = entity.userPatUntil > time && entity.userPatSince != null
    ? time - entity.userPatSince : 1.4 - entity.actionTimer;
  const pet = motion && entity.state === 'happy' && !entity.bonePose ? Math.sin(Math.min(1, Math.max(0, petElapsed * 3)) * Math.PI) * .09 : 0;
  const work = motion && entity.seat && entity.activity?.type === 'editingFiles' ? Math.sin(time * 9 + entity.breathPhase) * .009 : 0;
  const rhythm = motion && entity.seat && entity.musicListening ? Math.sin(time * 5 + entity.breathPhase) * .035 : 0;
  const squash = 1 + breath + work + (step - .4) * blend * .045 - pet - (motion ? (entity.landSquash || 0) + (entity.intimacySquash || 0) : 0);
  const facing = Math.sign(entity.facing || 1);
  const scaleX = asset.standee ? 1
    : facing * Math.sign(asset.nativeFacing || 1) * Math.max(.85, (2 - squash) * turn.scaleX);
  const rotation = motion ? (entity.lean || 0) + Math.sin(entity.walkPhase || 0) * blend * .018 + rhythm : 0;
  const box = asset.image || asset.mask ? spriteBounds(asset, 0, 0, entity.height)
    : { x: -22, y: -61, width: 44, height: 59 };
  return { x: entity.x, y: entity.y - height, height, rotation, scaleX, scaleY: squash * turn.scaleY, box };
}

export function transformedSpriteBounds(transform) {
  const { layers, box, rotation, scaleX, scaleY, x, y } = transform;
  const cos = Math.cos(rotation || 0), sin = Math.sin(rotation || 0);
  const shapes = layers?.map(({ asset, matrix }) =>
    [{ x: 0, y: 0, width: asset.width, height: asset.height }, matrix]) ??
    [[box, [cos * scaleX, sin * scaleX, -sin * scaleY, cos * scaleY, x, y]]];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [rect, [a, b, c, d, e, f]] of shapes) {
    for (const px of [rect.x, rect.x + rect.width]) {
      for (const py of [rect.y, rect.y + rect.height]) {
        const tx = a * px + c * py + e, ty = b * px + d * py + f;
        left = Math.min(left, tx);
        right = Math.max(right, tx);
        top = Math.min(top, ty);
        bottom = Math.max(bottom, ty);
      }
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function spriteContains(asset, transform, point) {
  if (transform.layers) {
    for (let i = transform.layers.length - 1; i >= 0; i--) {
      if (layerContains(transform.layers[i], point)) return true;
    }
    return false;
  }
  const { box, rotation, scaleX, scaleY } = transform;
  const dx = point.x - transform.x;
  const dy = point.y - transform.y;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const x = (dx * cos + dy * sin) / scaleX - box.x;
  const y = (dy * cos - dx * sin) / scaleY - box.y;
  if (x < 0 || x >= box.width || y < 0 || y >= box.height) return false;
  if (!asset.mask) {
    if (!asset.standee && asset.image) return true;
    const radius = !asset.image ? 18 : y < box.height / 2 ? 20 : 9;
    const cornerX = Math.max(radius - x, x - (box.width - radius), 0);
    const cornerY = Math.max(radius - y, y - (box.height - radius), 0);
    return Math.hypot(cornerX, cornerY) <= radius;
  }
  const col = Math.floor(x / box.width * asset.maskWidth);
  const row = Math.floor(y / box.height * asset.maskHeight);
  return asset.mask[row * asset.maskWidth + col] > 32;
}

export function drawRigLayers(ctx, layers) {
  for (const { asset, matrix, opacity } of layers) {
    if (opacity <= 0) continue;
    ctx.save();
    ctx.transform(...matrix);
    if (opacity != null) ctx.globalAlpha *= opacity;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(asset.image, 0, 0, asset.width, asset.height);
    ctx.restore();
  }
}

export function drawSprite(ctx, asset, entity, time, { motion = true,
  transform = spriteTransform(asset, entity, time, motion) } = {}) {
  const { x, y, height, rotation, scaleX, scaleY, box } = transform;
  const shadow = Math.max(.65, 1 - height * .011);
  ctx.save();
  ctx.globalAlpha *= entity.opacity ?? 1;
  ctx.translate(x, y + height);
  if (entity.kind !== 'rug-rect') {
    ctx.fillStyle = 'rgba(73,39,52,' + (.19 * shadow) + ')';
    ctx.beginPath();
    ctx.ellipse(0, 1, (entity.shadow ?? 28) * shadow, 7 * shadow, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (transform.layers) {
    ctx.translate(-x, -y - height);
    drawRigLayers(ctx, transform.layers);
    ctx.restore();
    return;
  }
  ctx.translate(0, -height);
  if (rotation) ctx.rotate(rotation);
  ctx.scale(scaleX, scaleY);
  if (asset.image && asset.standee) {
    const size = Math.min(asset.image.naturalWidth, asset.image.naturalHeight);
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, [20, 20, 9, 9]);
    ctx.fillStyle = '#454165';
    ctx.fill();
    ctx.strokeStyle = '#f2d8a1';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.clip();
    ctx.drawImage(asset.image, (asset.image.naturalWidth - size) / 2,
      (asset.image.naturalHeight - size) / 2, size, size, box.x + 2, box.y + 2, box.width - 4, box.width - 4);
    ctx.fillStyle = '#fff6df';
    ctx.font = '600 10px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText(entity.label, 0, -5, box.width - 8);
  } else if (asset.image) ctx.drawImage(asset.image, box.x, box.y, box.width, box.height);
  else {
    ctx.fillStyle = '#665a88';
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, 18);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 21px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText(entity.label?.[0] || '✦', 0, -26);
  }
  ctx.restore();
}

export function groundHaloGeometry(row, seatFront) {
  if (!row) return null;
  const { entity, transform, bounds } = row;
  if (entity.kind) {
    const rx = Math.max(22, Math.min(98, bounds.width * .43));
    return { x: bounds.x + bounds.width / 2, y: Math.max(entity.y, bounds.y + bounds.height) + 2,
      rx, ry: Math.max(7, rx * .2) };
  }
  if (entity.seat) {
    const { slot: { seat } } = entity.seat;
    const front = seatFront === undefined ? seat.y + 10 : Math.min(seat.y + 52, seatFront - 4);
    return { x: seat.x, y: Math.max(seat.y + 5, front), rx: 32, ry: 10 };
  }
  return { x: transform.x, y: transform.y + transform.height, rx: 30, ry: 9 };
}

export function drawGroundHalo(ctx, ground, accent, { time, motion, evening, panel = '#241b34' }) {
  const { x, y, rx, ry } = ground;
  const breath = motion ? Math.sin(time * 2.4) : 0;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx * (1 + .04 * breath), ry * (1 + .04 * breath));
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1.27);
  gradient.addColorStop(0, 'transparent');
  gradient.addColorStop(.49, 'transparent');
  gradient.addColorStop(.77, accent);
  gradient.addColorStop(1, 'transparent');
  ctx.fillStyle = gradient;
  ctx.globalAlpha *= (evening ? .5 : .32) + .045 * breath;
  ctx.beginPath();
  ctx.arc(0, 0, 1.27, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  const opacity = ctx.globalAlpha;
  ctx.beginPath();
  ctx.ellipse(x, y, rx * (1 + .04 * breath), ry * (1 + .04 * breath), 0, 0, Math.PI * 2);
  ctx.globalAlpha = opacity * (evening ? .72 : .53);
  ctx.strokeStyle = panel;
  ctx.lineWidth = 2.8;
  ctx.stroke();
  ctx.globalAlpha = opacity * ((evening ? .96 : .84) + .04 * breath);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.15;
  ctx.stroke();
  ctx.restore();
}
