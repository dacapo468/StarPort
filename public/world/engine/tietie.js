import { resolveTietiePair } from '../catalog.js';

const clamp = n => Math.max(0, Math.min(1, n));

export function tietieFrame(assets, player, partner, time, motion, playerSkin) {
  const age = time - partner.intimacy.since;
  const pair = resolveTietiePair(playerSkin, partner.spriteSet ?? partner.resident);
  const first = assets.get(pair?.c1), second = assets.get(pair?.c2);
  if (!first?.image || !second?.image || age < .13 || age >= 2.4) return null;
  const ready = partner.intimacy.pairArtReady;
  if (ready?.c1 === pair.c1 && ready.c2 === pair.c2 && !ready.loaded) return null;
  const asset = age < .93 ? first : second;
  const bounce = (start, duration) => Math.sin(Math.PI * clamp((age - start) / duration));
  return { asset, x: (player.x + partner.x) / 2, y: (player.y + partner.y) / 2,
    facing: (Math.sign(partner.x - player.x) || 1) * asset.nativeFacing,
    opacity: Math.min(clamp((age - .13) / .10), clamp((2.4 - age) / .23)),
    hop: motion ? 10 * bounce(.93, .39) + 7 * bounce(1.48, .34) : 0,
    sway: motion ? .023 * Math.sin(age * 8) : 0 };
}

export function splitHugArm(transform, rig) {
  if (!transform.layers || !rig) return { body: transform, arm: [] };
  const outer = rig.nativeFacing < 0 ? 'arm_r' : 'arm_l';
  const inFront = layer => layer.id === outer && layer.segment !== 'upper';
  const arm = transform.layers.filter(inFront);
  return { body: arm.length ? { ...transform, layers: transform.layers.filter(layer => !inFront(layer)) } : transform, arm };
}

export function drawTietie(ctx, frame) {
  const { asset, x, y, facing, opacity, hop, sway } = frame;
  const h = asset.recommendedHeightPx, w = h * asset.width / asset.height;
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(77,54,63,.15)';
  ctx.beginPath();
  ctx.ellipse(0, 0, w * .37 - hop * .25, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.translate(0, -hop);
  ctx.scale(facing, 1);
  ctx.rotate(sway);
  ctx.drawImage(asset.image, -w * asset.anchorX, -h * asset.anchorY, w, h);
  ctx.restore();
}
