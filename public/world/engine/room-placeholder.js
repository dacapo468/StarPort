import { FLOOR, ROOM_HEIGHT, ROOM_WIDTH } from './room-geometry.js';

// Geometry only. Keep the actual walkable floor, furniture anchors and hit
// targets visible even before the first artwork download, in every theme.
function sketch(ctx, colors) {
  const panel = colors?.panel || '#182638';
  const accent = colors?.accent || '#8eaee5';
  const ink = colors?.ink || '#cfdef1';
  const alpha = ctx.globalAlpha;
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.lineWidth = 2;
  const fill = (color, opacity) => {
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha * opacity;
    ctx.fill();
  };
  const stroke = opacity => {
    ctx.strokeStyle = accent;
    ctx.globalAlpha = alpha * opacity;
    ctx.stroke();
  };
  const line = (x, y, endX, endY, opacity = .5) => {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(endX, endY);
    stroke(opacity);
  };
  const plate = (x, y, w, h, r = 6, tint = .14, edge = .68) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    fill(panel, 1);
    fill(accent, tint);
    stroke(edge);
  };
  const oval = (x, y, rx, ry, tint = .18, edge = .54) => {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    fill(panel, 1);
    fill(accent, tint);
    stroke(edge);
  };
  const star = (x, y, r) => {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const angle = Math.PI * i / 4, radius = i % 2 ? .3 * r : r;
      ctx.lineTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
    }
    ctx.closePath();
    fill(ink, .84);
  };
  return { panel, accent, fill, stroke, line, plate, oval, star };
}

export function drawRoomPlaceholder(ctx, colors) {
  ctx.save();
  const { panel, accent, fill, stroke, line, plate, oval, star } = sketch(ctx, colors);
  ctx.fillStyle = panel;
  ctx.fillRect(0, 0, ROOM_WIDTH, ROOM_HEIGHT);
  const mid = ROOM_WIDTH / 2;
  const { top, bottom, leftTop, rightTop, leftBottom, rightBottom } = FLOOR;
  // Boarded walls, bay window and a quiet horizon.
  for (let x = 12; x < ROOM_WIDTH; x += 34) line(x, 213, x, top, .09);
  plate(-4, 201, ROOM_WIDTH + 8, 12, 1, .13, .3);
  plate(mid - 218, 5, 436, 227, 32, .04, .42);
  plate(mid - 200, 21, 400, 189, 20, .12, .56);
  oval(mid + 95, 73, 34, 34, .36, .45);
  line(mid - 199, 150, mid + 199, 150, .42);
  for (const [x, y, size] of [[-160, 55, 6], [-95, 95, 10], [-65, 36, 4], [-25, 78, 5],
    [24, 105, 7], [49, 50, 3], [152, 89, 6], [179, 44, 3]]) star(mid + x, y, size);
  for (let i = 0; i < 18; i++) {
    const x = mid - 170 + (i * 103) % 310, y = 158 + (i * 17) % 41;
    line(x, y, x + 10 + i % 4 * 6, y, .22);
  }
  for (const x of [mid - 130, mid + 130]) plate(x, 22, 8, 187, 3, .28, .35);
  plate(mid - 231, 225, 462, 13, 6, .22, .52);
  plate(mid + 342, 52, 129, 101, 7, .05, .32);
  oval(mid + 404, 103, 21, 21, .19, .6);
  line(mid + 367, 121, mid + 441, 85, .8);
  star(mid + 441, 80, 8);
  star(mid + 373, 90, 5);
  ctx.beginPath();
  ctx.moveTo(0, top);
  ctx.lineTo(ROOM_WIDTH, top);
  ctx.lineTo(ROOM_WIDTH, ROOM_HEIGHT);
  ctx.lineTo(0, ROOM_HEIGHT);
  ctx.closePath();
  fill(accent, .09);
  stroke(.28);
  for (let y = top; y < bottom; y += 60) {
    line(0, y, ROOM_WIDTH, y, .12);
    for (let x = 150 + (y - top) / 60 % 2 * 176; x < ROOM_WIDTH; x += 352) {
      line(x, y, x + (x - mid) * .012, Math.min(ROOM_HEIGHT, y + 60), .1);
    }
  }
  line(leftTop, top, leftBottom, bottom, .13);
  line(rightTop, top, rightBottom, bottom, .13);
  plate(mid - 298, 407, 596, 284, 140, .16, .35);
  plate(mid - 286, 419, 572, 260, 128, .1, .28);
  ctx.restore();
}

const sizes = {
  bookshelf: [168, 165], 'lounge-sofa': [220, 117], 'music-speaker': [100, 85], 'floor-lamp': [58, 165],
  'potted-tree': [90, 120], 'collab-whiteboard': [128, 130], 'collab-tex-screen': [128, 130],
  'collab-roundtable': [172, 105], 'rug-rect': [200, 70], 'coffee-table': [172, 72],
};
export function placeholderBox(kind) {
  const [width, height] = kind ? sizes[kind] || [155, 112] : [54, 73];
  return { x: -width / 2, y: -height, width, height };
}

export function drawUnloadedSprite(ctx, { entity, transform }, colors) {
  const { kind } = entity;
  const { x, y, rotation, scaleX, scaleY, box: { width: w, height: h } } = transform;
  ctx.save();
  ctx.globalAlpha *= entity.opacity ?? 1;
  ctx.translate(x, y);
  ctx.rotate(rotation || 0);
  ctx.scale(scaleX, scaleY);
  const { line, plate, oval, star } = sketch(ctx, colors);
  oval(0, 1, w * .44, 6, .18, .04);
  const left = -w / 2;
  if (!kind) {
    // A small navigator marker keeps the player easy to follow while moving.
    plate(-16, -31, 32, 30, 13, .45, .92);
    plate(-26, -65, 52, 42, 19, .72, .9);
    plate(-20, -56, 40, 24, 12, .08, .8);
    line(-7, -47, -7, -42, .96);
    line(7, -47, 7, -42, .96);
    star(0, -14, 7);
    star(0, -71, 5);
  } else if (kind === 'bookshelf') {
    plate(left, -h, w, h, 9);
    for (let row = 0; row < 3; row++) {
      const base = -h + 46 + row * 44;
      for (let i = 0; i < 9; i++) {
        const height = 22 + (row * 5 + i * 11) % 16;
        plate(left + 10 + i * 17, base - height, 12, height, 2, .1 + i % 3 * .09, .29);
      }
      line(left + 2, base, -left - 2, base);
    }
  } else if (kind === 'floor-lamp') {
    oval(0, -4, 25, 8);
    plate(-4, -135, 8, 129);
    plate(-29, -h, 58, 47, 16, .34);
    star(0, -141, 12);
  } else if (kind === 'potted-tree') {
    line(0, -31, 0, -88);
    oval(-22, -73, 20, 18);
    oval(19, -80, 24, 22);
    oval(-5, -101, 23, 22, .25);
    plate(-24, -37, 48, 37, 11);
  } else if (kind === 'music-speaker') {
    plate(left, -h, w, h, 12);
    oval(0, -36, 23, 23);
    oval(0, -36, 9, 9, .42);
    line(-29, -72, 29, -72);
  } else if (kind === 'lounge-sofa') {
    plate(left + 10, -h, w - 20, h, 27, .24);
    line(0, -h + 5, 0, -62);
    plate(left + 16, -64, w - 32, 44, 20);
    for (const dx of [left, -left - 34]) plate(dx, -78, 34, 70, 17, .24);
  } else if (kind === 'rug-rect') {
    plate(left, -h, w, h, 32);
  } else if (kind === 'collab-tex-screen' || kind === 'collab-whiteboard') {
    line(-49, 0, -38, -52);
    line(49, 0, 38, -52);
    plate(left, -h, w, h - 28, 9);
    for (let i = 0; i < 4; i++) line(-43, -104 + i * 16, 28 + (i % 2) * 12, -104 + i * 16, .34);
  } else if (kind === 'collab-roundtable' || kind === 'coffee-table') {
    plate(-16, -h + 12, 32, h - 12);
    oval(0, -h + 22, w / 2, 31, .25);
  } else {
    plate(left + 6, -49, 12, 49);
    plate(-left - 18, -49, 12, 49);
    plate(left, -62, w, 21);
    plate(-6, -84, 12, 22);
    plate(-40, -h, 80, 44, 5, .22);
    line(-29, -96, 12, -96, .44);
    line(-29, -86, 24, -86, .44);
  }
  ctx.restore();
}
