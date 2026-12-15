import { FLOOR, ROOM_WIDTH, ROOM_HEIGHT, localToRoom } from './room-geometry.js';

// Glass interiors traced in the source floor image's 1376 × 768 coordinates.
const GLASS = [
  [[575, 0], [798, 0], [801, 24], [804, 36], [804, 201], [570, 201], [570, 36], [573, 19]],
  [[548, 91], [548, 208], [498, 231], [494, 186], [494, 174], [512, 161], [524, 147], [536, 128], [544, 107]],
  [[825, 89], [830, 108], [839, 130], [850, 147], [862, 162], [875, 173], [878, 184], [872, 230], [825, 208]],
];
export function bySeaWindow(point) {
  const centerPane = GLASS[0];
  return point.x >= centerPane[6][0] - 28 && point.x <= centerPane[4][0] + 28 &&
    point.y >= FLOOR.top && point.y <= FLOOR.top + 106;
}
const HORIZON = 158;
function polygon(path, points) {
  path.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) path.lineTo(...points[i]);
  path.closePath();
}
const glassPath = typeof Path2D === 'function' ? new Path2D() : null;
if (glassPath) for (const pane of GLASS) polygon(glassPath, pane);

const palettes = {
  dawn: { zenith: [133, 185, 208], horizon: [255, 221, 166], sea: [89, 150, 170], sun: [255, 234, 182],
    sunX: 628, sunY: 144, dark: .03, lamps: .18, stars: .04, air: .01 },
  day: { zenith: [123, 192, 226], horizon: [222, 244, 237], sea: [111, 183, 207], sun: [255, 250, 220],
    sunX: 761, sunY: -50, dark: 0, lamps: 0, stars: 0, air: 0 },
  evening: { zenith: [147, 137, 148], horizon: [255, 190, 126], sea: [111, 107, 126], sun: [255, 233, 158],
    sunX: 743, sunY: 143, dark: .37, lamps: .83, stars: 0, air: .045 },
  night: { zenith: [14, 36, 66], horizon: [55, 96, 132], sea: [23, 55, 84], sun: [224, 239, 247],
    sunX: 747, sunY: 54, dark: .68, lamps: 1, stars: 1, air: .085 },
};
const HOST_PC_COLORS = {
  sea: [166, 205, 247],
  port: [120, 214, 250],
  'deep-space': [236, 206, 160],
  light: [228, 236, 245],
};
const LIGHTS = {
  'floor-lamp': [0, -157, 178, [255, 188, 94], 36],
  'desk-scholar': [-58, -183, 152, [255, 187, 103], 30],
  'desk-standard': [4, -142, 128, [174, 220, 250], 25],
  'desk-holo': [0, -159, 142, [137, 213, 240], 29],
  'host-pc': [-10, -163, 116, HOST_PC_COLORS.sea, 29],
  'collab-tex-screen': [0, -127, 112, [255, 212, 142], 26],
};
const WARM_LAMPS = new Set(['floor-lamp', 'desk-scholar']);
const AMBER_FLOOR = [240, 159, 67];
const AMBER_SHADE = [255, 187, 89];
const weatherShade = { cloudy: .17, rain: .45, storm: .63, snow: .4 };
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => a.map((v, i) => Math.round(lerp(v, b[i], t)));
const rgba = (color, alpha = 1) => 'rgba(' + color.join(',') + ',' + alpha + ')';
const mod = (v, n) => (v % n + n) % n;
const makePoints = (size, seed) => Array.from({ length: size }, () => {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return { x: random(), y: random(), size: random(), rate: random() };
});
const stars = makePoints(90, 413);
const drops = makePoints(104, 9173);
const flakes = makePoints(76, 7401);
const waves = makePoints(70, 877);
const glints = makePoints(32, 1759);
const clouds = makePoints(8, 93);

export function lightFrame(environment) {
  const a = palettes[environment.from], b = palettes[environment.to];
  const blend = environment.blend;
  const shade = weatherShade[environment.weather] || 0;
  const night = lerp(Number(a === palettes.night), Number(b === palettes.night), blend);
  const sunset = lerp(Number(a === palettes.evening), Number(b === palettes.evening), blend);
  const dawn = lerp(Number(a === palettes.dawn), Number(b === palettes.dawn), blend);
  const diffuse = color => mix(color, [94, 118, 139], shade * (1 - .65 * night));
  return {
    zenith: diffuse(mix(a.zenith, b.zenith, blend)), horizon: diffuse(mix(a.horizon, b.horizon, blend)),
    sea: diffuse(mix(a.sea, b.sea, blend)), sun: mix(a.sun, b.sun, blend),
    sunX: lerp(a.sunX, b.sunX, blend), sunY: lerp(a.sunY, b.sunY, blend),
    dark: lerp(a.dark, b.dark, blend) + shade * .31, stars: lerp(a.stars, b.stars, blend) * (1 - shade),
    lamps: Math.max(lerp(a.lamps, b.lamps, blend), shade ? (environment.weather === 'cloudy' ? .17 : .4 + .42 * shade) : 0),
    air: lerp(a.air, b.air, blend), night, sunset, dawn, shade, weather: environment.weather,
  };
}

function linear(ctx, x0, y0, x1, y1, stops) {
  const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  return gradient;
}
function halo(ctx, x, y, radius, color, opacity) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, rgba(color, opacity));
  gradient.addColorStop(.32, rgba(color, opacity * .54));
  gradient.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}
function disk(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.ellipse(x, y, radius, radius, 0, 0, 2 * Math.PI);
  ctx.fill();
}

export function drawWindow(ctx, frame, seconds, motion) {
  // The original clear day is part of the room artwork. Crossfade it with the same panes at sunrise/sunset.
  const intensity = Math.min(1, frame.night + frame.sunset + frame.dawn + frame.shade * 3.8);
  if (intensity <= 0 && frame.weather !== 'meteor') return;
  const time = motion ? seconds : 0;
  ctx.save();
  if (glassPath) ctx.clip(glassPath);
  else {
    ctx.beginPath();
    for (const pane of GLASS) polygon(ctx, pane);
    ctx.clip();
  }
  ctx.globalAlpha = intensity;
  ctx.fillStyle = linear(ctx, 0, 0, 0, HORIZON, [[0, rgba(frame.zenith)], [1, rgba(frame.horizon)]]);
  ctx.fillRect(488, 0, 398, HORIZON + 1);

  if (frame.stars > 0) {
    for (const star of stars) {
      const shimmer = motion ? .8 + .2 * Math.sin(time * (1 + star.rate) + star.x * 61) : .87;
      ctx.fillStyle = rgba([239, 247, 250], (.26 + .6 * star.size) * shimmer * frame.stars);
      const size = .65 + 1.5 * star.size;
      ctx.fillRect(490 + star.x * 395, 5 + star.y * 146, size, size);
    }
  }
  const sunStrength = (1 - frame.shade) * Math.min(1, frame.night + frame.sunset + frame.dawn);
  if (sunStrength > .01) {
    halo(ctx, frame.sunX, frame.sunY, 86, frame.sun, sunStrength * .73);
    ctx.fillStyle = rgba(frame.sun, sunStrength);
    disk(ctx, frame.sunX, frame.sunY, lerp(16, 13, frame.night));
    if (frame.night > .9) {
      ctx.fillStyle = rgba([141, 177, 204], .2);
      disk(ctx, frame.sunX - 4, frame.sunY - 2, 3.2);
      disk(ctx, frame.sunX + 3, frame.sunY + 5, 2.4);
    }
  }
  if (frame.shade) {
    for (const cloud of clouds) {
      const x = 440 + mod(cloud.x * 505 + time * (2 + cloud.rate * 3), 505);
      const y = 12 + cloud.y * 133;
      ctx.fillStyle = rgba(mix([230, 238, 241], [44, 69, 92], frame.night), frame.shade * .19);
      ctx.beginPath();
      ctx.ellipse(x, y, 58 + cloud.size * 64, 9 + cloud.size * 16, 0, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.fillStyle = linear(ctx, 0, HORIZON, 0, 233,
    [[0, rgba(mix(frame.sea, frame.horizon, .32))], [1, rgba(frame.sea)]]);
  ctx.fillRect(488, HORIZON, 398, 76);
  for (const wave of waves) {
    const y = HORIZON + 1 + wave.y * 74;
    const x = 490 + mod(wave.x * 395 + time * wave.rate * 2.2, 395);
    const reflected = Math.max(0, 1 - Math.abs(x - frame.sunX) / (28 + wave.y * 96));
    ctx.fillStyle = rgba(frame.sun, (.09 + reflected * sunStrength * .64) * (.5 + wave.size * .5));
    ctx.fillRect(x, y, 2 + wave.size * (5 + wave.y * 21), reflected > .5 ? 1.7 : .85);
  }
  const glintStrength = (frame.sunset * .85 + frame.dawn * .33 + frame.night * .27) * (1 - frame.shade);
  if (glintStrength > .01) {
    for (const glint of glints) {
      const depth = glint.y;
      const spread = 14 + 77 * depth;
      const shift = motion ? Math.sin(time * (1.2 + glint.rate) + glint.x * 8) * 2 : 0;
      const x = frame.sunX + (glint.x - .5) * spread + shift;
      ctx.fillStyle = rgba(frame.sun, (.2 + .6 * glint.size) * (1 - .57 * depth) * glintStrength);
      ctx.fillRect(x, HORIZON + 2 + depth * 70, 3 + glint.size * (10 + depth * 18), .7 + depth * .9);
    }
  }
  if (frame.weather === 'rain' || frame.weather === 'storm') {
    ctx.strokeStyle = 'rgba(227,243,252,.43)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const drop of drops) {
      const x = 475 + mod(drop.x * 420 - time * (32 + drop.rate * 16), 420);
      const y = mod(drop.y * 249 + time * (140 + drop.rate * 90), 249);
      ctx.moveTo(x, y);
      ctx.lineTo(x - 4 - drop.size * 3, y + 12 + drop.size * 12);
    }
    ctx.stroke();
    if (motion && frame.weather === 'storm') {
      const pulse = Math.max(0, 1 - Math.abs(mod(time, 19) - 13) * 9);
      if (pulse) { ctx.fillStyle = rgba([217, 236, 251], pulse * .23); ctx.fillRect(488, 0, 398, 233); }
    }
  } else if (frame.weather === 'snow') {
    for (const flake of flakes) {
      const near = flake.size > .48;
      const x = 485 + mod(flake.x * 405 + time * (near ? 13 : 5) + Math.sin(time + flake.x * 12) * 3, 405);
      const y = mod(flake.y * 240 + time * (near ? 23 : 12), 240);
      ctx.fillStyle = near ? 'rgba(252,254,255,.85)' : 'rgba(237,248,255,.58)';
      disk(ctx, x, y, (near ? 1.45 : .65) + flake.rate * .95);
    }
  } else if (frame.stars > .35 && (motion || frame.weather === 'meteor')) {
    const at = motion ? mod(time, frame.weather === 'meteor' ? 6 : 27) : .44;
    if (at < 1.4) {
      const x = 714 + at * 56, y = 32 + at * 42;
      ctx.strokeStyle = linear(ctx, x - 31, y - 23, x, y,
        [[0, 'rgba(224,242,255,0)'], [1, rgba([224, 242, 255], Math.sin(at / 1.4 * Math.PI) * frame.stars)]]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - 31, y - 23);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

const shellColor = frame => mix([98, 54, 27], [15, 46, 77], frame.night);
export function drawWallLight(ctx, frame) {
  if (!frame.dark) return;
  ctx.fillStyle = linear(ctx, 0, 0, ROOM_WIDTH, 0,
    [[0, rgba(shellColor(frame), frame.dark)], [.48, rgba(shellColor(frame), frame.dark * .69)], [1, rgba(shellColor(frame), frame.dark)]]);
  ctx.fillRect(0, 0, ROOM_WIDTH, 312);
}

const textures = new Map();
const beams = new Map();
function paintRays(ctx, color) {
  ctx.fillStyle = linear(ctx, 610, 9, 865, 427,
    [[0, rgba(color, .95)], [.42, rgba(color, .78)], [1, rgba(color, 0)]]);
  for (const [left, right, footLeft, footRight] of [[525, 550, 660, 805], [568, 763, 805, 1280], [786, 832, 1300, 1376]]) {
    ctx.beginPath();
    polygon(ctx, [[left, 9], [right, 9], [footRight, 456], [footLeft, 456]]);
    ctx.fill();
  }
}
function drawRays(ctx, color, strength) {
  const key = color.join(',');
  let canvas = beams.get(key);
  if (!canvas && typeof OffscreenCanvas === 'function') {
    canvas = new OffscreenCanvas(688, 228);
    const paint = canvas.getContext('2d');
    paint.scale(.5, .5);
    paint.filter = 'blur(3px)';
    paintRays(paint, color);
    beams.set(key, canvas);
  }
  ctx.save();
  ctx.globalAlpha = strength;
  if (canvas) ctx.drawImage(canvas, 0, 312, ROOM_WIDTH, 456);
  else {
    ctx.translate(0, 312);
    paintRays(ctx, color);
  }
  ctx.restore();
}
function lightTexture(color) {
  const key = color.join(',');
  if (textures.has(key)) return textures.get(key);
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(128, 128) : null;
  if (!canvas) return null;
  halo(canvas.getContext('2d'), 64, 64, 64, color, 1);
  textures.set(key, canvas);
  return canvas;
}
export function lightTextureCount() { return textures.size + beams.size; }
function pool(ctx, x, y, radius, color, strength, squash) {
  const texture = lightTexture(color);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, squash);
  if (texture) {
    ctx.globalAlpha = strength;
    ctx.drawImage(texture, -radius, -radius, radius * 2, radius * 2);
  } else halo(ctx, 0, 0, radius, color, strength);
  ctx.restore();
}

function paintFloorShade(ctx, frame) {
  if (frame.dark) {
    ctx.fillStyle = linear(ctx, 0, 312, 0, ROOM_HEIGHT, [
      [0, rgba(shellColor(frame), frame.dark * .85)], [.43, rgba(shellColor(frame), frame.dark * .82)],
      [1, rgba(shellColor(frame), frame.dark)],
    ]);
    ctx.fillRect(0, 312, ROOM_WIDTH, ROOM_HEIGHT - 312);
  }
  if (frame.night > .01) {
    // Cool the original baked-in sunny trapezoid before adding moonlight.
    ctx.fillStyle = linear(ctx, 0, 326, 0, 735, [[0, rgba([36, 71, 103], frame.night * .31)],
      [.65, rgba([29, 59, 93], frame.night * .53)], [1, rgba([29, 59, 93], 0)]]);
    ctx.fillRect(0, 312, ROOM_WIDTH, 456);
  }
}

const floorOverlays = new WeakMap();
export function prepareLampLight(items, frame, theme) {
  if (!frame.lamps) return [];
  return items.flatMap(item => {
    let light = LIGHTS[item.kind];
    if (!light) return [];
    if (item.kind === 'host-pc' && Object.hasOwn(HOST_PC_COLORS, theme)) {
      light = [light[0], light[1], light[2], HOST_PC_COLORS[theme], light[4]];
    }
    const [x, y] = light;
    return [{ point: localToRoom(item, { x, y: 0 }), source: localToRoom(item, { x, y }),
      warm: WARM_LAMPS.has(item.kind), light }];
  });
}

function drawFloorShade(ctx, lamps, frame) {
  const warm = lamps.filter(lamp => lamp.warm);
  if (frame.night <= .01 || !warm.length || typeof OffscreenCanvas !== 'function') {
    paintFloorShade(ctx, frame);
    return;
  }
  let overlay = floorOverlays.get(ctx);
  if (!overlay) {
    const canvas = new OffscreenCanvas(688, 228);
    overlay = { canvas, paint: canvas.getContext('2d'), frame: null, positions: '' };
    floorOverlays.set(ctx, overlay);
  }
  const positions = warm.map(({ point }) => point.x + ',' + point.y).join('|');
  if (overlay.frame !== frame || overlay.positions !== positions) {
    const { paint } = overlay;
    paint.setTransform(.5, 0, 0, .5, 0, -156);
    paint.clearRect(0, 312, ROOM_WIDTH, 456);
    paintFloorShade(paint, frame);
    paint.save();
    paint.globalCompositeOperation = 'destination-out';
    for (const { point, light } of warm) {
      pool(paint, point.x, point.y + 15, light[2] * 1.13, AMBER_SHADE, frame.lamps * .83, .59);
    }
    paint.restore();
    overlay.frame = frame;
    overlay.positions = positions;
  }
  ctx.drawImage(overlay.canvas, 0, 312, ROOM_WIDTH, 456);
}

export function drawFloorLight(ctx, items, frame, lamps = prepareLampLight(items, frame)) {
  drawFloorShade(ctx, lamps, frame);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const warmRay = (frame.sunset * .52 + frame.dawn * .19) * (1 - frame.shade);
  const moonRay = frame.night * .12 * (1 - frame.shade);
  if (warmRay > .01) {
    drawRays(ctx, [255, 184, 86], warmRay);
    pool(ctx, 760, 417, 260, [255, 186, 106], frame.sunset * .21, .54);
  }
  if (moonRay > .01) drawRays(ctx, [147, 199, 242], moonRay);
  if (frame.lamps > 0) {
    for (const { point, light, warm } of lamps) {
      ctx.globalCompositeOperation = warm ? 'source-over' : 'screen';
      pool(ctx, point.x, point.y + 17, light[2] * (warm ? 1.1 : 1), warm ? AMBER_FLOOR : light[3],
        frame.lamps * (warm ? .65 : .52), .58);
      if (warm) {
        ctx.globalCompositeOperation = 'screen';
        pool(ctx, point.x, point.y + 12, light[2] * .69, AMBER_SHADE, frame.lamps * .39, .63);
      }
    }
    if (!lamps.length) pool(ctx, 688, 520, 275, [255, 193, 127], frame.lamps * .35, .63);
  }
  ctx.restore();
}

// Cache a few recent material variants per live image. Position and animation
// time are never cache keys, and discarded source images release their canvases.
const furnitureMaterials = new WeakMap();
export function litFurniture(asset, entity, frame, lamps) {
  if (!entity.kind || typeof OffscreenCanvas !== 'function') return asset;
  const image = asset.image;
  if (!image || typeof image !== 'object') return asset;
  const night = Math.round(frame.night * 12), sunset = Math.round(frame.sunset * 12);
  if (!night && !sunset) return asset;
  let warmth = 0;
  for (const lamp of lamps) {
    if (!lamp.warm) continue;
    const distance = Math.hypot(entity.x - lamp.source.x, (entity.y - 68 - lamp.source.y) * .8);
    warmth = Math.max(warmth, Math.max(0, 1 - distance / 205));
  }
  const warm = Math.round(warmth * frame.lamps * 5);
  const key = night + ':' + sunset + ':' + warm;
  let variants = furnitureMaterials.get(image);
  if (!variants) furnitureMaterials.set(image, variants = new Map());
  const cached = variants.get(key);
  if (cached) {
    variants.delete(key);
    variants.set(key, cached);
    return cached;
  }
  const width = image.naturalWidth ?? image.width, height = image.naturalHeight ?? image.height;
  if (!width || !height) return asset;
  const scale = Math.min(1, 768 / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.ceil(width * scale), Math.ceil(height * scale));
  const paint = canvas.getContext('2d');
  paint.drawImage(image, 0, 0, canvas.width, canvas.height);
  paint.globalCompositeOperation = 'source-atop';
  const warmMix = warm / 5;
  const opacity = (night * .43 + sunset * .16) / 12 * (1 - .45 * warmMix);
  const ambient = mix([133, 73, 32], [42, 57, 76], night / Math.max(1, night + sunset));
  paint.fillStyle = rgba(mix(ambient, [193, 120, 50], warmMix * .64), opacity);
  paint.fillRect(0, 0, canvas.width, canvas.height);
  const result = { ...asset, image: canvas };
  variants.set(key, result);
  if (variants.size > 4) variants.delete(variants.keys().next().value);
  return result;
}

export function drawLampCore(ctx, item, frame) {
  const light = LIGHTS[item.kind];
  if (!light || !frame.lamps) return;
  const point = localToRoom(item, { x: light[0], y: light[1] });
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  if (WARM_LAMPS.has(item.kind)) {
    pool(ctx, point.x, point.y + light[4] * .85, light[4] * 2.2, AMBER_FLOOR, frame.lamps * .31, 1.08);
    pool(ctx, point.x, point.y + light[4] * .1, light[4] * 1.25, AMBER_SHADE, frame.lamps * .62, .75);
    pool(ctx, point.x, point.y, light[4] * .61, [255, 218, 145], frame.lamps * .81, .68);
  } else {
    pool(ctx, point.x, point.y, light[4] * 1.8, light[3], frame.lamps * .34, .9);
    pool(ctx, point.x, point.y, light[4], light[3], frame.lamps * .69, .58);
  }
  ctx.restore();
}

export function drawAirLight(ctx, frame) {
  if (!frame.air) return;
  ctx.fillStyle = rgba(mix([255, 218, 166], [154, 197, 235], frame.night), frame.air);
  ctx.fillRect(0, 0, ROOM_WIDTH, ROOM_HEIGHT);
}
