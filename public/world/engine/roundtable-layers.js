import { drawRigLayers, drawSprite } from './entities.js';

const TABLE = 'collab-roundtable';
const masks = new Map();
const layers = new WeakMap();
const buffers = new WeakMap();

function canvasFor(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  return Object.assign(document.createElement('canvas'), { width, height });
}

// Follow the shared ink outlines in collab_roundtable (960 × 745). Pixels on
// the table-facing side of each outline belong to the tabletop and legs.
function stoolMask(width, height) {
  const key = width + ':' + height;
  if (masks.has(key)) return masks.get(key);
  const canvas = canvasFor(width, height);
  const ctx = canvas.getContext('2d');
  ctx.scale(width / 960, height / 745);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(237, 0);
  ctx.lineTo(237, 60);
  ctx.bezierCurveTo(162, 99, 127, 151, 132, 214);
  ctx.bezierCurveTo(133, 246, 144, 275, 169, 300);
  ctx.lineTo(177, 306);
  ctx.lineTo(162, 372);
  ctx.lineTo(156, 380);
  ctx.lineTo(0, 380);
  ctx.closePath();
  ctx.moveTo(960, 0);
  ctx.lineTo(723, 0);
  ctx.lineTo(723, 60);
  ctx.bezierCurveTo(798, 99, 833, 151, 828, 214);
  ctx.bezierCurveTo(827, 246, 816, 275, 791, 300);
  ctx.lineTo(783, 306);
  ctx.lineTo(798, 372);
  ctx.lineTo(804, 380);
  ctx.lineTo(960, 380);
  ctx.closePath();
  ctx.fill();
  const pixels = ctx.getImageData(0, 0, width, height);
  // Assign each source pixel to exactly one layer. The assembled sprite is
  // resampled only after compositing, so filtering cannot open a seam.
  for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = pixels.data[i] >= 128 ? 255 : 0;
  ctx.putImageData(pixels, 0, 0);
  const mask = { canvas, pixels: pixels.data };
  masks.set(key, mask);
  return mask;
}

function furnitureLayers(image, width, height) {
  if (layers.has(image)) return layers.get(image);
  const mask = stoolMask(width, height).canvas;
  const extract = operation => {
    const canvas = canvasFor(width, height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    ctx.globalCompositeOperation = operation;
    ctx.drawImage(mask, 0, 0);
    return canvas;
  };
  const parts = { rear: extract('destination-in'), front: extract('destination-out') };
  layers.set(image, parts);
  return parts;
}

export function linkRoundtableRows(rows) {
  for (const row of rows) {
    if (row.entity.kind) continue;
    const actor = row.entity.original;
    const reservation = actor.seat ?? actor.transition?.reservation;
    if (reservation?.item.kind !== TABLE || reservation.slot.depthOffset >= 0) continue;
    const table = rows.find(candidate => candidate.entity.original === reservation.item && candidate.asset.image);
    if (!table) continue;
    (table.rearSeats ??= []).push(row);
    row.rearSeatItem = reservation.item;
  }
}

export function roundtableForegroundAt(row, point) {
  const { image } = row.asset;
  const { x, y, box, scaleX, scaleY } = row.transform;
  const width = image.naturalWidth ?? image.width, height = image.naturalHeight ?? image.height;
  const col = Math.floor(((point.x - x) / scaleX - box.x) / box.width * width);
  const line = Math.floor(((point.y - y) / scaleY - box.y) / box.height * height);
  return !stoolMask(width, height).pixels[(line * width + col) * 4 + 3];
}

export function drawOccupiedRoundtable(ctx, row, asset, time, hugArms) {
  const { entity, rearSeats, bounds } = row;
  const width = asset.image.naturalWidth ?? asset.image.width;
  const height = asset.image.naturalHeight ?? asset.image.height;
  const { rear, front } = furnitureLayers(asset.image, width, height);
  const sx = width / bounds.width, sy = height / bounds.height;
  let left = 0, top = 0, right = width, bottom = height;
  for (const actor of rearSeats) {
    const b = actor.bounds;
    const { x, y, height: lift } = actor.transform;
    const shadow = actor.entity.shadow ?? 28;
    left = Math.min(left, Math.floor((Math.min(b.x, x - shadow) - bounds.x) * sx));
    top = Math.min(top, Math.floor((b.y - bounds.y) * sy));
    right = Math.max(right, Math.ceil((Math.max(b.x + b.width, x + shadow) - bounds.x) * sx));
    bottom = Math.max(bottom, Math.ceil((Math.max(b.y + b.height, y + lift + 8) - bounds.y) * sy));
  }
  const w = right - left, h = bottom - top;
  let buffer = buffers.get(ctx);
  if (!buffer || buffer.width < w || buffer.height < h) {
    buffer = canvasFor(Math.ceil(w / 128) * 128, Math.ceil(h / 128) * 128);
    buffers.set(ctx, buffer);
  }
  const paint = buffer.getContext('2d');
  paint.resetTransform();
  paint.clearRect(0, 0, Math.min(buffer.width, w + 1), Math.min(buffer.height, h + 1));
  paint.setTransform(sx, 0, 0, sy, -bounds.x * sx - left, -bounds.y * sy - top);
  drawSprite(paint, { ...asset, image: rear }, entity, time, { transform: row.transform });
  for (const actor of rearSeats) {
    drawSprite(paint, actor.asset, actor.entity, time, { transform: actor.bodyTransform ?? actor.transform });
    const arms = hugArms?.get(actor.entity.original);
    if (arms) drawRigLayers(paint, arms);
  }
  paint.save();
  const flipped = row.transform.scaleX < 0;
  paint.setTransform(flipped ? -1 : 1, 0, 0, 1, -left + (flipped ? width : 0), -top);
  paint.globalAlpha = entity.opacity ?? 1;
  paint.drawImage(front, 0, 0);
  paint.restore();
  ctx.drawImage(buffer, 0, 0, w, h, bounds.x + left / sx, bounds.y + top / sy, w / sx, h / sy);
}
