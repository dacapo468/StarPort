// Paths are in the default sitting sprite's pixel coordinates. Only the
// forearm and hand move. The sleeve above the elbow stays in the seated body.
const defaultNavigatorForearms = {
  '-1': {
    crop: [98, 525, 92, 116], pivot: [139, 550], palm: [156, 618], angle: 1.76, axis: [.26, .966], stretch: .72,
    mask: 'M143 526 C131 534 126 544 119 554 C108 565 101 580 102 594 C102 606 113 617 127 622 C135 631 147 639 161 632 C176 625 187 610 188 598 C186 579 180 561 172 548 C163 537 151 531 143 526 Z',
    under: [
      ['#26334a', 'M155 526 L185 530 L194 610 L145 612 L130 580 Z'],
      ['#c9bca6', 'M180 536 L199 535 L185 601 L175 604 Z'],
      ['#282e3e', 'M103 639 C109 627 117 616 128 609 C150 601 173 607 198 615 L204 652 L104 655 Z'],
    ],
  },
  1: {
    crop: [190, 529, 171, 122], pivot: [331, 552], palm: [211, 628], angle: -2.23, axis: [-.88, .475], stretch: .16,
    mask: 'M335 530 C348 536 357 547 359 560 C360 579 351 601 338 614 C324 629 304 639 289 643 C275 646 262 643 251 637 C236 647 219 652 206 644 C197 639 191 630 192 617 C192 599 209 588 224 583 C251 580 274 565 291 555 C306 545 320 537 335 530 Z',
    under: [
      ['#28364e', 'M251 543 C286 519 322 527 351 540 L357 583 L362 628 L334 645 L249 644 Z'],
      ['#dacbb0', 'M210 558 L252 551 L251 583 L226 614 L196 615 Z'],
      ['#323a4d', 'M185 624 C213 613 242 609 277 618 L293 653 L181 655 Z'],
    ],
  },
};

// Traced on the seated illustrations at a common 224px reference height.
// Each side starts at the elbow and follows the cuff and fingertips back to the sleeve.
const seatedSleeves = {
  protagonist_female: [
    [[25.22,124.4],[34.28,135.36], '21.64,122.01 24.03,120.58 28.32,120.58 31.9,121.3 34.99,123.21 36.9,128.69 39.05,130.6 40.96,134.65 40.24,138.46 38.57,140.85 34.99,141.32 30.94,139.66 27.84,137.27 25.94,133.46 24.51,130.36 22.36,128.45 21.17,126.07'],
    [[71.47,125.35],[52.4,135.6], '67.18,119.39 71.95,119.15 76.48,120.11 80.29,122.73 80.29,125.35 77.43,129.88 74.33,132.98 67.89,134.17 64.08,134.17 60.98,136.79 56.93,138.22 52.64,140.85 49.54,142.28 45.25,141.56 43.82,140.37 44.77,137.03 46.44,134.65 49.06,132.26 53.11,129.88 56.69,128.93 60.03,125.35 62.65,123.92 64.8,122.25'],
  ],
  claude: [
    [[50,125],[62,144], '46,121 54,122 59,129 62,133 69,141 70,147 65,150 57,148 53,142 46,142 42,136 42,127'],
    [[96,125],[77,145], '92,120 103,120 106,127 102,137 94,143 85,142 81,148 73,152 68,150 68,145 75,137 80,134 86,128']],
  gemini: [
    [[50,145],[57,159], '44,140 54,136 61,141 62,149 60,152 65,159 65,164 57,165 51,160 46,158 43,153 42,147'],
    [[92,147],[72,161], '87,142 99,140 104,146 102,154 96,162 85,163 80,161 73,166 65,166 65,160 72,154 78,153 80,146']],
  glm: [
    [[61,122],[79,140], '55,116 66,117 73,121 75,127 73,130 80,132 87,137 89,142 85,146 79,144 72,139 68,141 61,140 56,132 52,125'],
    [[98,119],[95,137], '94,115 102,114 106,118 106,126 101,132 101,137 99,143 94,143 90,139 89,134 91,127 89,123']],
  gpt: [
    [[53,142],[60,156], '47,136 56,135 61,140 63,146 64,150 65,155 65,159 60,161 54,158 51,154 46,153 45,146'],
    [[88,142],[72,156], '81,135 94,134 98,139 98,148 93,157 83,164 78,158 73,161 66,161 65,157 69,151 75,148 79,143']],
  grok: [
    [[59,140],[67,147], '55,134 63,133 68,137 69,141 72,145 72,150 68,152 62,149 58,148 54,150 52,147 53,140'],
    [[93,137],[78,147], '90,130 99,132 99,139 96,146 91,153 87,150 80,153 73,153 70,150 74,144 80,141 84,135']],
  hunyuan: [
    [[87,145],[103,157], '80,137 92,138 95,145 99,149 106,150 112,156 112,161 107,163 99,160 96,158 92,159 84,155 79,149'],
    [[124,145],[117,157], '117,137 129,139 131,145 129,152 125,155 123,161 118,163 112,162 111,158 114,151 114,146']],
  kimi: [
    [[47,133],[56,147], '41,127 53,124 59,129 60,138 57,140 62,144 62,150 59,153 52,151 48,146 43,148 39,143 39,137'],
    [[90,134],[69,147], '83,127 97,125 100,132 97,141 91,147 81,150 75,149 71,153 62,153 60,149 64,144 73,141 77,135']],
  minimax: [
    [[26,127],[12,140], '20,119 27,122 32,132 32,137 27,142 22,142 18,147 15,148 12,147 12,144 6,146 3,146 1,143 2,139 5,136 12,132 12,130 15,126 16,122'],
    [[105,121],[119,122], '97,114 104,111 108,115 112,116 117,120 122,119 130,117 132,120 128,125 117,128 109,126 104,129 98,126']],
  qwen: [
    [[46,129],[51,141], '41,124 50,122 54,128 55,133 58,138 58,143 53,146 47,145 43,139 37,139 35,137'],
    [[80,130],[66,142], '74,124 82,122 87,126 91,134 85,141 78,139 73,144 66,147 60,146 59,142 65,136 72,133']],
  xiaofeiyu: [
    [[51,134],[54,144], '44,128 54,127 59,132 60,138 59,140 60,144 61,148 57,150 51,149 47,146 44,141 42,137'],
    [[86,136],[70,145], '80,131 88,129 95,133 96,140 91,147 81,149 76,149 71,151 64,150 62,147 65,142 71,140 77,136']],
};

const seatedReaches = {
  protagonist_sit: { forearms: defaultNavigatorForearms },
  protagonist_female_sit: { sleeves: seatedSleeves.protagonist_female },
};

export const SEAT_PAT_DURATION = .76;
export const SEAT_PAT_CONTACTS = [.28, .58];

export function seatPatBeat(age) {
  const reach = smooth(age / .16) * smooth((SEAT_PAT_DURATION - age) / .12);
  const tap = SEAT_PAT_CONTACTS.reduce((height, contact) => Math.max(height,
    smooth((age - contact + .12) / .12) * smooth((contact + .13 - age) / .13)), 0);
  return { reach, tap };
}

export function drawSeatPatRipple(ctx, seat, age, transform) {
  const contact = SEAT_PAT_CONTACTS.findLast(t => t <= age + 1e-6);
  if (!seat || contact == null) return;
  const pulse = Math.max(0, age - contact) / .27;
  if (pulse >= 1) return;
  ctx.save();
  ctx.globalAlpha *= 1 - pulse;
  ctx.fillStyle = 'rgba(255,212,118,.22)';
  ctx.strokeStyle = 'rgba(215,151,55,.84)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  const touch = transform?.seatPatContact || { x:seat.x, y:seat.y-9 };
  ctx.ellipse(touch.x, touch.y, 14 + pulse * 14, 4 + pulse * 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function seatedArm(asset, side) {
  const reach = seatedReaches[asset.id];
  if (reach?.forearms) return reach.forearms[side];
  const sleeves = reach?.sleeves ?? seatedSleeves[asset.id?.replace(/_sit$/, '')];
  const entry = sleeves?.[side > 0 ? 1 : 0];
  if (!entry) return null;
  const [elbow, palm, outline] = entry;
  const scale = asset.height / 224;
  const points = outline.split(' ').map(pair => pair.split(',').map(n => Number(n) * scale));
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys));
  const crop = [x, y, Math.ceil(Math.max(...xs)) - x + 1, Math.ceil(Math.max(...ys)) - y + 1];
  const dx = palm[0] - elbow[0], dy = palm[1] - elbow[1];
  const length = Math.hypot(dx, dy);
  const angle = Math.atan2(-.18, side) - Math.atan2(dy, dx);
  const pivot = elbow.map(n => n * scale);
  const last = points.at(-1);
  let mask = 'M' + (last[0]+points[0][0])/2 + ' ' + (last[1]+points[0][1])/2;
  points.forEach(([px, py], i) => {
    const next = points[(i+1)%points.length];
    mask += ' Q' + px+' '+py+' '+(px+next[0])/2+' '+(py+next[1])/2;
  });
  return { mask: mask+' Z', crop, pivot, palm:palm.map(n => n*scale), axis:[dx/length, dy/length],
    angle:Math.atan2(Math.sin(angle),Math.cos(angle)), stretch:Math.max(.08, 28/length-1) };
}

const parts = new WeakMap();
function canvasContext(image, width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height).getContext('2d');
  const canvas = image.ownerDocument?.createElement('canvas');
  if (!canvas) return null;
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}

// Reconstruct the small patch of skirt behind the folded wrist from its
// surrounding colours. Work at illustration display scale, once per sleeve.
function fillLap(body, image, mask, arm, scale) {
  const [x, y, w, h] = arm.crop;
  const unit = scale / 2;
  const pad = 3, width = Math.ceil(w / unit) + 2*pad, height = Math.ceil(h / unit) + 2*pad;
  const left = x - pad * unit, top = y - pad * unit;
  const patch = canvasContext(image, width, height);
  patch.drawImage(image, -left/unit, -top/unit, image.naturalWidth/unit, image.naturalHeight/unit);
  let pixels;
  try { pixels = patch.getImageData(0, 0, width, height); }
  catch { body.drawImage(image, 0, -24 * scale); return; }
  patch.clearRect(0, 0, width, height);
  patch.setTransform(1/unit, 0, 0, 1/unit, -left/unit, -top/unit);
  patch.fill(mask);
  const stencil = patch.getImageData(0, 0, width, height).data;
  const free = new Uint8Array(width * height);
  let pending = [];
  for (let i = 0; i < free.length; i++) {
    if (stencil[i*4+3]) pending.push(i);
    else free[i] = 1;
  }
  const rgba = pixels.data;
  const neighbours = [-width-1, -width, -width+1, -1, 1, width-1, width, width+1];
  while (pending.length) {
    const next = [], filled = [];
    for (const i of pending) {
      let n = 0, a = 0, r = 0, g = 0, b = 0;
      for (const delta of neighbours) {
        const j = i + delta;
        if (!free[j]) continue;
        const k = j*4, alpha = rgba[k+3];
        n++; a += alpha;
        r += rgba[k]*alpha; g += rgba[k+1]*alpha; b += rgba[k+2]*alpha;
      }
      if (!n) { next.push(i); continue; }
      const k = i*4;
      rgba[k] = r/(a||1); rgba[k+1] = g/(a||1); rgba[k+2] = b/(a||1); rgba[k+3] = a/n;
      filled.push(i);
    }
    if (!filled.length) break;
    for (const i of filled) free[i] = 1;
    pending = next;
  }
  patch.putImageData(pixels, 0, 0);
  body.drawImage(patch.canvas, left, top, width*unit, height*unit);
}

function seatedParts(asset, side) {
  const image = asset.image;
  let cached = parts.get(image);
  if (!cached) parts.set(image, cached = {});
  if (cached[side]) return cached[side];

  const arm = seatedArm(asset, side);
  if (!arm) return null;
  const [x, y, width, height] = arm.crop;
  const body = canvasContext(image, asset.width, asset.height);
  const hand = canvasContext(image, width, height);
  if (!body || !hand) return null;
  const mask = new Path2D(arm.mask);
  body.save();
  body.clip(mask);
  if (!arm.under) {
    // Continue the lap fabric behind the displaced sleeve, then restore the
    // round elbow cap so the rotating forearm always meets the upper sleeve.
    const scale = asset.height / 224;
    if (asset.id !== 'minimax_sit') fillLap(body, image, mask, arm, scale);
    body.save();
    body.beginPath();
    body.arc(...arm.pivot, 4.5 * scale, 0, Math.PI * 2);
    body.clip();
    body.drawImage(image, 0, 0);
    body.restore();
  }
  for (const [color, path] of arm.under || []) {
    body.fillStyle = color;
    body.fill(new Path2D(path));
  }
  body.restore();
  const rest = new Path2D();
  rest.rect(0, 0, asset.width, asset.height);
  rest.addPath(mask);
  body.clip(rest, 'evenodd');
  body.drawImage(image, 0, 0);

  hand.translate(-x, -y);
  hand.clip(mask);
  hand.drawImage(image, 0, 0);
  const armAsset = { image: hand.canvas, width, height };
  return cached[side] = { body: { ...asset, image: body.canvas }, armAsset, arm };
}

const smooth = t => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

export function seatedReachTransform(asset, transform, gesture) {
  if ((!asset.id?.endsWith('_sit') || (!Object.hasOwn(seatedReaches, asset.id) && gesture?.name !== 'seat-pat')) || !asset.image?.naturalWidth ||
      typeof Path2D !== 'function' || !['reach', 'seat-pat', 'shoulder'].includes(gesture?.name)) return transform;
  const pat = gesture.name === 'seat-pat';
  const shoulder = gesture.name === 'shoulder';
  const duration = shoulder ? .38 : .53;
  const beat = pat && seatPatBeat(gesture.age);
  const reach = pat ? beat.reach : smooth(gesture.age / (shoulder ? .09 : .20)) * smooth((duration - gesture.age) / .19);
  if (reach <= .008) return transform;

  // While patting, use the sleeve clear of MiniMax's pastry or GLM's belt.
  if (pat && (asset.id === 'minimax_sit' || asset.id === 'glm_sit')) {
    const toward = Math.sign(gesture.direction?.x) || Math.sign(transform.scaleX);
    transform = { ...transform, scaleX: -toward * Math.abs(transform.scaleX) };
  }
  const side = (Math.sign(gesture.direction?.x) || Math.sign(transform.scaleX)) * Math.sign(transform.scaleX);
  const cut = seatedParts(asset, side);
  if (!cut) return transform;
  const arm = cut.arm;
  const [px, py] = arm.pivot;
  const [cropX, cropY] = arm.crop;
  const patAngle = arm.angle + side * (-.22 + .82 * (beat?.tap || 0));
  const angle = (shoulder ? side * -.20 : pat ? patAngle : arm.angle) * reach;
  const [axisX, axisY] = arm.axis;
  const stretch = shoulder ? 0 : arm.stretch * reach;
  const lengthX = 1 + axisX * axisX * stretch;
  const lengthY = 1 + axisY * axisY * stretch;
  const shear = axisX * axisY * stretch;
  const cos = Math.cos(transform.rotation), sin = Math.sin(transform.rotation);
  const { box, scaleX, scaleY, x, y } = transform;
  const a = cos * scaleX * box.width / asset.width;
  const b = sin * scaleX * box.width / asset.width;
  const c = -sin * scaleY * box.height / asset.height;
  const d = cos * scaleY * box.height / asset.height;
  const e = x + cos * scaleX * box.x - sin * scaleY * box.y;
  const f = y + sin * scaleX * box.x + cos * scaleY * box.y;
  const armCos = Math.cos(angle), armSin = Math.sin(angle);
  const u = armCos * lengthX - armSin * shear;
  const v = armSin * lengthX + armCos * shear;
  const w = armCos * shear - armSin * lengthY;
  const z = armSin * shear + armCos * lengthY;
  const armX = px + u * (cropX - px) + w * (cropY - py);
  const armY = py + v * (cropX - px) + z * (cropY - py);
  let seatPatContact, seatShift = 0;
  if (pat) {
    const dx = (arm.palm[0] - px) * (1 + arm.stretch);
    const dy = (arm.palm[1] - py) * (1 + arm.stretch);
    const contact = arm.angle + side * .60;
    const palmX = px + Math.cos(contact)*dx - Math.sin(contact)*dy;
    const palmY = py + Math.sin(contact)*dx + Math.cos(contact)*dy;
    const touchX = e + a*palmX + c*palmY;
    // Shift the seated weight towards the seam so a short forearm can reach
    // the near edge of the free cushion without stretching the hand itself.
    const toward = Math.sign(gesture.direction?.x) || Math.sign(transform.scaleX);
    const gap = gesture.target ? Math.abs(gesture.target.x - x) : 93;
    seatShift = toward * reach * Math.max(0, Math.min(26, gap / 2 + 2 - toward*(touchX-x)));
    seatPatContact = {x:touchX + seatShift, y:f + b*palmX + d*palmY + 2};
  }
  return { ...transform, x:x + seatShift, seatPatContact, layers: [
    { id: 'seated-body', asset: cut.body, matrix: [a, b, c, d, e+seatShift, f] },
    { id: 'seated-forearm', asset: cut.armAsset, matrix: [
      a * u + c * v, b * u + d * v, a * w + c * z, b * w + d * z,
      e + seatShift + a * armX + c * armY, f + b * armX + d * armY,
    ] },
  ] };
}
