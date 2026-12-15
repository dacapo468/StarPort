// Cel-shaded 2D Twin-Bell Mechanical Alarm Clock Ornament for Little Planet's Host PC Desk.
// Lives entirely inside the reversible `focus-timer` official plugin; unloading the plugin removes it cleanly.

// Coordinates in `host_pc.png` (960 x 896 native sprite space):
// Left open wooden desktop surface sits at x = 60..248, y = 185..375 (monitor starts at x = 282).
export const DESK_CLOCK_ANCHOR = Object.freeze({
  spriteWidth: 960,
  spriteHeight: 896,
  cx: 146,
  baseY: 334,
  hitRadiusSprite: 112,
});

const INK = '#231f33';
const NIGHT_TINT = [20, 22, 44];

function shadeHex(hex, amount) {
  if (!amount || amount <= 0.005) return hex;
  const k = Math.max(0, Math.min(0.46, amount));
  const num = parseInt(hex.slice(1), 16);
  const r = Math.round(((num >> 16) & 255) * (1 - k) + NIGHT_TINT[0] * k);
  const g = Math.round(((num >> 8) & 255) * (1 - k) + NIGHT_TINT[1] * k);
  const b = Math.round((num & 255) * (1 - k) + NIGHT_TINT[2] * k);
  return `rgb(${r}, ${g}, ${b})`;
}

function makePalette(dark = 0, ringing = false) {
  const shade = Math.max(0, Math.min(0.42, (Number(dark) || 0) * (ringing ? 0.18 : 0.34)));
  return {
    ink: INK,
    brassBase: shadeHex('#e7b355', shade),
    brassHi: shadeHex('#fbe3a4', shade * 0.8),
    brassShade: shadeHex('#b77d2e', shade),
    bodyIdle: shadeHex('#3e567c', shade),
    bodyRing: shadeHex('#4b6896', shade * 0.75),
    bodyHi: shadeHex('#6281ad', shade),
    bodyShade: shadeHex('#2a3b58', shade),
    dialBg: shadeHex('#fdf5e2', shade * 0.85),
    dialRim: shadeHex('#e6d7b8', shade),
    noteGold: shadeHex('#ffe48f', shade * 0.45),
  };
}

function drawStar4(ctx, x, y, outerR, innerR, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (i * Math.PI) / 4 - Math.PI / 2;
    const px = x + Math.cos(angle) * r;
    const py = y + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function drawBellEar(ctx, palette, side, jitterRad = 0) {
  ctx.save();
  const angle = side * 0.64 + jitterRad;
  ctx.rotate(angle);
  ctx.translate(0, -68);

  // Brass stem under bell
  ctx.fillStyle = palette.brassShade;
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 5.5;
  ctx.beginPath();
  ctx.moveTo(-4, 10);
  ctx.lineTo(-4, 0);
  ctx.lineTo(4, 0);
  ctx.lineTo(4, 10);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Twin bell dome
  ctx.fillStyle = palette.brassBase;
  ctx.beginPath();
  ctx.arc(0, 2, 23, Math.PI, 0, false);
  ctx.quadraticCurveTo(24, 9, 18, 9);
  ctx.lineTo(-18, 9);
  ctx.quadraticCurveTo(-24, 9, -23, 2);
  ctx.closePath();
  ctx.fill();

  // Inner cel highlight crescent
  ctx.fillStyle = palette.brassHi;
  ctx.beginPath();
  ctx.arc(-4, -3, 14, Math.PI * 1.08, Math.PI * 1.78, false);
  ctx.quadraticCurveTo(-2, -8, -13, 1);
  ctx.closePath();
  ctx.fill();

  // Lower brass rim shade
  ctx.fillStyle = palette.brassShade;
  ctx.beginPath();
  ctx.roundRect(-20, 4, 40, 5, 2.5);
  ctx.fill();

  // Crisp ink contour
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 6;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(0, 2, 23, Math.PI, 0, false);
  ctx.quadraticCurveTo(24, 9, 18, 9);
  ctx.lineTo(-18, 9);
  ctx.quadraticCurveTo(-24, 9, -23, 2);
  ctx.closePath();
  ctx.stroke();

  // Little top button stud
  ctx.fillStyle = palette.brassHi;
  ctx.beginPath();
  ctx.arc(0, -22, 4.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 4.5;
  ctx.stroke();

  ctx.restore();
}

function drawRingingArcs(ctx, palette, time) {
  const pulse = (time * 4.2) % 1;
  for (const side of [-1, 1]) {
    for (let k = 0; k < 2; k++) {
      const p = (pulse + k * 0.48) % 1;
      const alpha = Math.sin(Math.PI * p) * 0.96;
      if (alpha <= 0.05) continue;
      const r = 32 + p * 28;
      const cx = side * 52;
      const cy = -58 - p * 10;
      const start = side < 0 ? Math.PI * 0.74 : -Math.PI * 0.30;
      const end = side < 0 ? Math.PI * 1.30 : Math.PI * 0.26;

      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.lineCap = 'round';
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.stroke();

      ctx.strokeStyle = palette.noteGold;
      ctx.lineWidth = 5.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawFloatingNotes(ctx, palette, time) {
  const notes = [
    { seed: 0.0, side: -1.1, driftX: -46, riseY: 146 },
    { seed: 0.34, side: 0.5, driftX: 28, riseY: 158 },
    { seed: 0.68, side: -0.3, driftX: -12, riseY: 168 },
  ];
  for (const item of notes) {
    const phase = (time * 0.92 + item.seed) % 1;
    const alpha = phase < 0.18 ? phase / 0.18 : (1 - phase) / 0.82;
    if (alpha <= 0.04) continue;
    const x = item.side * 22 + item.driftX * phase + Math.sin((phase + item.seed) * Math.PI * 3) * 9;
    const y = -82 - item.riseY * phase;
    const scale = 0.85 + phase * 0.28;

    ctx.save();
    ctx.globalAlpha *= Math.max(0, Math.min(1, alpha));
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    ctx.strokeStyle = palette.ink;
    ctx.fillStyle = palette.noteGold;
    ctx.lineWidth = 6.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(-4, 8);
    ctx.lineTo(-4, -13);
    ctx.lineTo(13, -17);
    ctx.lineTo(13, 4);
    ctx.stroke();

    ctx.strokeStyle = palette.noteGold;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(-4, 8);
    ctx.lineTo(-4, -13);
    ctx.lineTo(13, -17);
    ctx.lineTo(13, 4);
    ctx.stroke();

    for (const [nx, ny] of [[-8, 9], [9, 5]]) {
      ctx.fillStyle = palette.ink;
      ctx.beginPath();
      ctx.ellipse(nx, ny, 7.2, 5.6, -0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.noteGold;
      ctx.beginPath();
      ctx.ellipse(nx, ny, 4.4, 3.2, -0.35, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

export function deskClockWorldPoint(transform) {
  if (!transform?.box) return null;
  const { x, y, box, scaleX, scaleY, rotation } = transform;
  const localX = box.x + (box.width * DESK_CLOCK_ANCHOR.cx) / DESK_CLOCK_ANCHOR.spriteWidth;
  const localY = box.y + (box.height * (DESK_CLOCK_ANCHOR.baseY - 64)) / DESK_CLOCK_ANCHOR.spriteHeight;
  const sx = localX * scaleX;
  const sy = localY * scaleY;
  const cos = Math.cos(rotation || 0);
  const sin = Math.sin(rotation || 0);
  const unitScale = Math.abs(box.width * scaleX) / DESK_CLOCK_ANCHOR.spriteWidth;
  return {
    x: x + sx * cos - sy * sin,
    y: y + sx * sin + sy * cos,
    radius: DESK_CLOCK_ANCHOR.hitRadiusSprite * unitScale,
  };
}

export function renderDeskClockOrnament(ctx, transform, light, time, motion, timerSnapshot, opacity = 1) {
  if (!transform?.box) return;
  const { x, y, box, scaleX, scaleY, rotation } = transform;
  const status = timerSnapshot?.status || 'idle';
  const ringing = status === 'ringing';
  const running = status === 'running';
  const paused = status === 'paused';
  const animate = Boolean(motion);
  const palette = makePalette(light?.dark, ringing);

  let jumpY = 0;
  let tilt = 0;
  let squashX = 1;
  let squashY = 1;
  let hammerAngle = 0;
  let bellJitter = 0;
  let jumpRatio = 0;

  if (ringing && animate) {
    const period = 0.50;
    const cycle = (time % period) / period;
    if (cycle < 0.11) {
      const t = cycle / 0.11;
      const crouch = Math.sin(t * Math.PI);
      squashX = 1 + 0.14 * crouch;
      squashY = 1 - 0.13 * crouch;
    } else if (cycle < 0.84) {
      const air = (cycle - 0.11) / 0.73;
      jumpRatio = Math.sin(air * Math.PI);
      jumpY = -112 * jumpRatio;
      squashX = 1 - 0.06 * jumpRatio;
      squashY = 1 + 0.08 * jumpRatio;
      tilt = Math.sin(time * 58) * 0.36 * (0.35 + 0.65 * jumpRatio);
      hammerAngle = Math.sin(time * 82) * 0.58;
      bellJitter = Math.sin(time * 94) * 0.10;
    } else {
      const land = (cycle - 0.84) / 0.16;
      const compress = Math.sin(land * Math.PI);
      squashX = 1 + 0.11 * compress;
      squashY = 1 - 0.11 * compress;
      hammerAngle = Math.sin(time * 72) * 0.28;
    }
  } else if (ringing) {
    tilt = -0.08;
    hammerAngle = 0.28;
  }

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.translate(x, y);
  ctx.rotate(rotation || 0);
  ctx.scale(scaleX, scaleY);

  ctx.translate(
    box.x + (box.width * DESK_CLOCK_ANCHOR.cx) / DESK_CLOCK_ANCHOR.spriteWidth,
    box.y + (box.height * DESK_CLOCK_ANCHOR.baseY) / DESK_CLOCK_ANCHOR.spriteHeight,
  );
  ctx.scale(
    box.width / DESK_CLOCK_ANCHOR.spriteWidth,
    box.height / DESK_CLOCK_ANCHOR.spriteHeight,
  );
  if (scaleX < 0) ctx.scale(-1, 1);

  const propScale = 1.15;
  ctx.scale(propScale, propScale);

  // Subtle foot contact shadow right on the wooden desk surface (no outer halo circle!)
  const shadowScale = 1 - 0.42 * jumpRatio;
  ctx.save();
  ctx.fillStyle = `rgba(34, 22, 14, ${(0.20 * (1 - 0.48 * jumpRatio)).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(0, 3, 34 * shadowScale, 8.5 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Transform into jumping / tilting clock body space
  ctx.save();
  ctx.translate(0, jumpY);
  ctx.rotate(tilt);
  ctx.scale(squashX, squashY);
  ctx.translate(0, -52);

  // Top curved brass handle loop behind bells
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 10.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, -60, 24, Math.PI * 1.12, Math.PI * 1.88);
  ctx.stroke();
  ctx.strokeStyle = palette.brassBase;
  ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.arc(0, -60, 24, Math.PI * 1.12, Math.PI * 1.88);
  ctx.stroke();

  // Center brass hammer (`小铃槌`)
  ctx.save();
  ctx.translate(0, -54);
  ctx.rotate(hammerAngle);
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 8.5;
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.lineTo(0, -20);
  ctx.stroke();
  ctx.strokeStyle = palette.brassHi;
  ctx.lineWidth = 3.6;
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.lineTo(0, -20);
  ctx.stroke();

  ctx.fillStyle = palette.brassHi;
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(0, -23, 7.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Twin brass bells (`双铜铃耳`)
  drawBellEar(ctx, palette, -1, -bellJitter);
  drawBellEar(ctx, palette, 1, bellJitter);

  // Two cute stubby brass feet
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 28, 42);
    ctx.rotate(side * -0.35);
    ctx.fillStyle = palette.brassBase;
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 5.8;
    ctx.beginPath();
    ctx.roundRect(-8, -6, 16, 18, 7);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Round StarPort enamel casing (shaded directly, zero surrounding halo)
  const bodyR = 50;
  ctx.fillStyle = ringing ? palette.bodyRing : palette.bodyIdle;
  ctx.beginPath();
  ctx.arc(0, 0, bodyR, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, bodyR, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = palette.bodyHi;
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(-3, -3, bodyR - 3, Math.PI * 0.85, Math.PI * 1.65);
  ctx.stroke();
  ctx.strokeStyle = palette.bodyShade;
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(3, 4, bodyR - 2, -Math.PI * 0.15, Math.PI * 0.75);
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 6.5;
  ctx.beginPath();
  ctx.arc(0, 0, bodyR, 0, Math.PI * 2);
  ctx.stroke();

  // Warm cream clock dial
  const dialR = 37.5;
  ctx.fillStyle = palette.dialBg;
  ctx.beginPath();
  ctx.arc(0, 0, dialR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = palette.dialRim;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 2, dialR - 2, Math.PI * 1.05, Math.PI * 1.95);
  ctx.stroke();

  if (running || paused) {
    const ratio = Math.max(0.03, Math.min(1, Number(timerSnapshot?.ratio) || 0));
    ctx.fillStyle = paused ? 'rgba(140, 152, 176, 0.25)' : 'rgba(231, 179, 85, 0.34)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, dialR - 3, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio, false);
    ctx.closePath();
    ctx.fill();
  } else if (ringing) {
    ctx.fillStyle = 'rgba(255, 211, 110, 0.26)';
    ctx.beginPath();
    ctx.arc(0, 0, dialR - 3, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.arc(0, 0, dialR, 0, Math.PI * 2);
  ctx.stroke();

  // 12 crisp dial tick marks
  ctx.strokeStyle = palette.ink;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const major = i % 3 === 0;
    const a = (i * Math.PI) / 6 - Math.PI / 2;
    const rOuter = dialR - 5.5;
    const rInner = rOuter - (major ? 6.2 : 3.2);
    ctx.lineWidth = major ? 3.8 : 2.4;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * rInner, Math.sin(a) * rInner);
    ctx.lineTo(Math.cos(a) * rOuter, Math.sin(a) * rOuter);
    ctx.stroke();
  }

  drawStar4(ctx, 0, -14, 6.2, 2.5, palette.brassBase);

  let minuteAngle = -Math.PI / 3;
  let hourAngle = -Math.PI * 0.82;
  if (running || paused) {
    const ratio = Math.max(0, Math.min(1, Number(timerSnapshot?.ratio) || 0));
    minuteAngle = -Math.PI / 2 + (1 - ratio) * Math.PI * 2;
    hourAngle = -Math.PI / 2 + ((Number(timerSnapshot?.remainingMs) || 0) / 1000) * (Math.PI / 30);
  } else if (ringing) {
    const spin = animate ? time * 18 : 0;
    minuteAngle = -Math.PI / 2 + Math.sin(spin) * 0.45;
    hourAngle = -Math.PI / 2 - Math.sin(spin) * 0.45;
  }

  ctx.strokeStyle = palette.ink;
  ctx.lineCap = 'round';
  ctx.lineWidth = 4.8;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(hourAngle) * 16, Math.sin(hourAngle) * 16);
  ctx.stroke();

  ctx.lineWidth = 4.0;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(minuteAngle) * 23.5, Math.sin(minuteAngle) * 23.5);
  ctx.stroke();

  ctx.fillStyle = palette.brassHi;
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 3.8;
  ctx.beginPath();
  ctx.arc(0, 0, 5.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (ringing) {
    drawRingingArcs(ctx, palette, animate ? time : 0.25);
  }

  ctx.restore(); // end jumping clock body space

  if (ringing) {
    drawFloatingNotes(ctx, palette, animate ? time : 0.35);
  }

  ctx.restore();
}
