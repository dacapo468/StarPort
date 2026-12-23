import sharp from 'sharp';
import { engine } from './engine.mjs';
import { inspectSvg } from './svg.mjs';

const cell = 12;
const sizes = [[390, 844], [1024, 768], [1324, 712], [1600, 900], [1920, 1080]];
const tailShare = .065;
const rgb = color => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
const clamp = (value, low = 0, high = 255) => Math.min(high, Math.max(low, value));
const blend = {
  normal: (_, source) => source,
  screen: (back, source) => back + source - back * source / 255,
  multiply: (back, source) => back * source / 255,
  overlay: (back, source) => back <= 127.5 ? 2 * back * source / 255 : 255 - 2 * (255 - back) * (255 - source) / 255
};

function areas(width, height, layout = {}, advanced = false) {
  const left = layout.rail?.width || Math.min(width >= 1550 ? 260 : width > 1150 ? 248 : 205, width * .78);
  const right = layout.rightRail?.width || Math.min(width >= 1550 ? 310 : width > 1150 ? 280 : 245, width * .78);
  const top = layout.topbar?.height || (width <= 720 ? 38 : 44);
  const center = (start, end, maxWidth) => {
    const gutter = Math.max(18, (end - start - maxWidth) / 2);
    return [start + gutter, end - gutter];
  };
  // Opening either rail shifts the centered column. Include its reachable span.
  const leftmost = max => center(0, width - right, max)[0];
  const rightmost = max => center(left, width, max)[1];
  const cardsBottom = Math.max(top, height - 80);
  const cardGutter = width <= 1150 ? 30 : Math.max(25, Math.min(78, width * .05));
  const cardColumns = width <= 1000 ? [[0, width], [left, width]] :
    [[left, width - right], [0, width - right], [left, width], [0, width]];
  const homeCards = cardColumns.flatMap(([start, end]) => {
    const gutter = Math.max(0, (end - start - 900) / 2) + cardGutter;
    const cardsWidth = end - start - 2 * gutter;
    const count = clamp(Math.floor((cardsWidth + 8) / 156), 1, 3);
    const step = (cardsWidth + 8) / count;
    return Array.from({ length: count }, (_, index) => {
      const x = start + gutter + index * step;
      // Names and status text sit to the right of the 28px avatar.
      return [x + 35, top, x + Math.min(step - 8, 152), cardsBottom];
    });
  });
  const composerY = layout.composer?.height ? layout.composer.y : height - 140;
  const composerBottom = layout.composer?.height ? layout.composer.y + layout.composer.height : height - 35;
  const messages = [leftmost(760), top, rightmost(760), height];
  const user = [messages[2] - (messages[2] - messages[0]) * (width <= 650 ? .88 : .72),
    top, messages[2], height];
  return {
    leftRail: [[0, top, left, height]], rightRail: [[width - right, top, width, height]],
    topbar: [[0, 0, width, top]], homeCard: homeCards,
    userMessage: [user], assistantMessage: [messages],
    composer: [[leftmost(760), composerY, rightmost(760), composerBottom]],
    ...(advanced && {
      codeBlock: [messages], userCodeBlock: [user],
      welcomeTitle: [[leftmost(900), top + 32, rightmost(900), Math.min(height, top + 212)]],
      welcomeLinks: [[leftmost(900), top + 80, rightmost(900), height - 32]],
      timestamp: [messages],
      composerFooter: [[leftmost(760), Math.min(height - 55, composerBottom - 24), rightmost(760), height]]
    })
  };
}

// Store premultiplied sums so fractional sample boundaries and transparent
// edges take part in an area average, even when an asset is zoomed or cropped.
function integral(data, width, height) {
  const stride = (width + 1) * 4;
  const sums = new Float32Array(stride * (height + 1));
  for (let y = 1; y <= height; y++) {
    const row = [0, 0, 0, 0];
    for (let x = 1; x <= width; x++) {
      const i = ((y - 1) * width + x - 1) * 4;
      const j = y * stride + x * 4;
      const a = data[i + 3] / 255;
      for (let c = 0; c < 4; c++) {
        row[c] += c === 3 ? a : data[i + c] * a;
        sums[j + c] = sums[j - stride + c] + row[c];
      }
    }
  }
  return { sums, width, height, stride };
}

function prefixAt({ sums, width, height, stride }, x, y, channel) {
  x = clamp(x, 0, width);
  y = clamp(y, 0, height);
  const left = Math.floor(x), top = Math.floor(y);
  const i = top * stride + left * 4 + channel;
  const j = i + (left < width ? 4 : 0), down = top < height ? stride : 0;
  const dx = x - left, dy = y - top;
  return ((1 - dx) * sums[i] + dx * sums[j]) * (1 - dy) +
    ((1 - dx) * sums[i + down] + dx * sums[j + down]) * dy;
}

async function decode(id, bytes) {
  if (!bytes || engine.video(id)) return null;
  const svg = id.endsWith('.svg') ? inspectSvg(bytes) : null;
  const input = svg?.bytes || bytes;
  const limits = { limitInputPixels: 150_000_000, failOn: 'warning' };
  const { width, height, pageHeight, pages = 1 } = await sharp(input, limits).metadata();
  const frameHeight = pageHeight || height;
  const pagesToRead = [...new Set([0, Math.floor(pages / 2), pages - 1])];
  const frames = [];
  for (const page of pagesToRead) {
    const { data, info } = await sharp(input, { ...limits, page }).timeout({ seconds: 2 })
      .resize(384, 384, { fit: 'inside', withoutEnlargement: true }).toColourspace('srgb').ensureAlpha()
      .raw().toBuffer({ resolveWithObject: true });
    frames.push(integral(data, info.width, info.height));
  }
  return { width, height: frameHeight, frames, animated: pages > 1 || Boolean(svg?.animations) };
}

async function render(layer, image, frame, width, height, gridW, gridH, placement) {
  const scale = layer.fit === 'none' ? 1 :
    Math[layer.fit === 'contain' ? 'min' : 'max'](width / image.width, height / image.height);
  const w = image.width * scale, h = image.height * scale;
  const originX = placement?.x ?? (width - w) * layer.x / 100, originY = (height - h) * layer.y / 100;
  const raw = { width: gridW, height: gridH, channels: 4 };
  const pixels = Buffer.alloc(gridW * gridH * 4);
  const stepX = width * frame.width / (gridW * w), stepY = height * frame.height / (gridH * h);
  const startX = -originX * frame.width / w, startY = -originY * frame.height / h;
  const area = stepX * stepY;
  const stride = (gridW + 1) * 4;
  const corners = new Float64Array(stride * (gridH + 1));
  for (let row = 0; row <= gridH; row++) for (let col = 0; col <= gridW; col++) {
    const x = startX + col * stepX, y = startY + row * stepY;
    const i = row * stride + col * 4;
    for (let c = 0; c < 4; c++) corners[i + c] = prefixAt(frame, x, y, c);
  }
  for (let row = 0; row < gridH; row++) {
    const y = startY + row * stepY;
    if (y >= frame.height || y + stepY <= 0) continue;
    for (let col = 0; col < gridW; col++) {
      const x = startX + col * stepX;
      if (x >= frame.width || x + stepX <= 0) continue;
      const i = (row * gridW + col) * 4;
      const corner = row * stride + col * 4;
      const sum = c => corners[corner + stride + 4 + c] - corners[corner + stride + c] -
        corners[corner + 4 + c] + corners[corner + c];
      const alpha = sum(3);
      if (alpha <= 0) continue;
      pixels[i + 3] = Math.round(clamp(255 * alpha / area));
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(clamp(sum(c) / alpha));
    }
  }
  const sigma = layer.blur * gridW / width;
  return sigma < .3 ? pixels : sharp(pixels, { raw }).blur(sigma).raw().toBuffer();
}

function movingCoverage(pixels, i, width, height) {
  const x = (i / 4) % width;
  const y = Math.floor(i / (4 * width));
  let alpha = 0;
  for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
    for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
      alpha = Math.max(alpha, pixels[4 * (row * width + col) + 3]);
    }
  }
  return alpha / 255;
}

async function scenePixels(layers, canvas, width, height, signal, edges, halfwayFrom) {
  const shrink = Math.min(1, 2640 / Math.max(width, height));
  const gridW = Math.max(1, Math.ceil(width * shrink / cell));
  const gridH = Math.max(1, Math.ceil(height * shrink / cell));
  const variants = Math.max(1, ...layers.map(({ frames }) => frames.length));
  const output = [];
  const rendered = new Map();
  for (let variant = 0; variant < variants; variant++) {
    const lower = new Float32Array(gridW * gridH * 4), upper = new Float32Array(lower.length);
    for (const { layer, frames } of layers) {
      signal?.throwIfAborted();
      if (!layer.opacity) continue;
      const sample = frames[variant % frames.length];
      if (sample && !rendered.has(sample)) {
        const { image, frame } = sample;
        let placement;
        if (layer.focus && edges) {
          placement = engine.layerPlacement(layer, width, height, image.width, image.height, edges);
          if (halfwayFrom) {
            const before = engine.layerPlacement(layer, width, height, image.width, image.height, halfwayFrom);
            placement.x = (placement.x + before.x) / 2;
          }
        }
        rendered.set(sample, await render(layer, image, frame, width, height, gridW, gridH, placement));
      }
      const source = sample && rendered.get(sample);
      const mode = blend[layer.blend || 'normal'];
      const stacks = [lower, upper];
      for (let i = 0; i < lower.length; i += 4) {
        const a = source ? layer.opacity * source[i + 3] / 255 : 0;
        const backAlpha = lower[i + 3];
        const uncertainty = !sample ? layer.opacity : sample.video ? layer.opacity * .10 :
          sample.moving ? layer.opacity * .12 * movingCoverage(source, i, gridW, gridH) : 0;
        for (const stack of stacks) {
          const high = stack === upper;
          for (let c = 0; c < 3; c++) {
            const at = i + c;
            const back = backAlpha ? clamp(stack[at] / backAlpha) : canvas[c];
            const value = source ? source[at] : back;
            const mixed = value * (1 - backAlpha) + mode(back, value) * backAlpha;
            const composite = stack[at] * (1 - a) + mixed * a;
            const change = high ? (layer.blend === 'multiply' ? 0 : 255 - back) :
              (layer.blend === 'screen' ? 0 : -back);
            stack[at] = composite + uncertainty * change;
          }
        }
        lower[i + 3] = upper[i + 3] = a + backAlpha * (1 - a);
      }
    }
    for (let i = 0; i < lower.length; i += 4) for (let c = 0; c < 3; c++) {
      const fill = canvas[c] * (1 - lower[i + 3]);
      lower[i + c] = clamp(lower[i + c] + fill);
      upper[i + c] = clamp(upper[i + c] + fill);
    }
    output.push({ lower, upper, gridW, gridH });
  }
  return output;
}

const packColor = (pixels, i) => (Math.round(pixels[i]) << 16) | (Math.round(pixels[i + 1]) << 8) | Math.round(pixels[i + 2]);
const unpackColor = color => [color >> 16, (color >> 8) & 255, color & 255];

function rankColors(colors, tint, alpha, high) {
  // Rank by the actual tinted luminance, and retain the original RGB triplet.
  // The histogram avoids sorting tens of thousands of samples per panel.
  const bins = 8192;
  const counts = new Uint32Array(bins), members = new Uint32Array(bins);
  const luminance = new Float64Array(bins);
  const channels = tint.map((channel, i) => Float64Array.from({ length: 256 }, (_, source) => {
    const value = Math.round(source * (1 - alpha) + channel * alpha) / 255;
    return [0.2126, 0.7152, 0.0722][i] * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  }));
  const [red, green, blue] = channels;
  for (const color of colors) {
    const value = red[color >> 16] + green[(color >> 8) & 255] + blue[color & 255];
    const bin = Math.floor((high ? 1 - value : value) * (bins - 1));
    if (!counts[bin] || (high ? value > luminance[bin] : value < luminance[bin])) {
      members[bin] = color;
      luminance[bin] = value;
    }
    counts[bin]++;
  }
  let tail, seen = 0;
  for (let bin = 0; bin < bins; bin++) {
    if (!counts[bin]) continue;
    tail ??= members[bin];
    seen += counts[bin];
    if (seen > Math.floor(colors.length * tailShare)) return [unpackColor(members[bin]), unpackColor(tail)];
  }
}

function profile(dark, light, tint, alpha, canvas) {
  if (!dark.length) return [...canvas, ...canvas, ...canvas, ...canvas];
  const [low, min] = rankColors(dark, tint, alpha, false);
  const [high, max] = rankColors(light, tint, alpha, true);
  return [...low, ...high, ...min, ...max];
}

export async function measureBackdrops(config, read, { viewport, signal } = {}) {
  const theme = engine.withoutBackdrops(config);
  const advanced = engine.hasAdvanced(theme);
  if (theme.schemaVersion !== 2 || !advanced && !theme.surfaces && !Object.values(theme.scene || {}).some(scene => scene.layers.length)) return theme;
  const canvas = rgb(theme.colors.canvas);
  const cache = new Map();
  const load = id => {
    if (!cache.has(id)) cache.set(id, Promise.resolve().then(() => read(id)).then(bytes => decode(id, bytes)).catch(() => null));
    return cache.get(id);
  };
  const viewportSizes = [...sizes];
  if (viewport) viewportSizes.push([viewport.cssW, viewport.cssH, viewport.layout]);
  const result = { version: advanced ? 3 : 2 };
  const oldWallpaper = theme.wallpaper;
  const legacyVars = engine.resolve(theme).vars;
  for (const view of ['home', 'chat']) {
    const scene = engine.sceneForView(theme, view);
    const layers = scene?.layers || (oldWallpaper.kind === 'none' ? [] : [{
      ...oldWallpaper, fit: 'cover', opacity: Number(legacyVars[view === 'chat'
        ? '--workbench-wallpaper-chat-opacity' : '--custom-wallpaper-opacity'])
    }]);
    const loaded = await Promise.all(layers.map(async layer => {
      const video = engine.video(layer.asset);
      const image = await load(video ? layer.poster : layer.asset);
      const still = layer.still ? await load(layer.still) : null;
      const frames = image?.frames.map(frame => ({ frame, image, moving: image.animated && image.frames.length === 1, video })) || [null];
      if (still) frames.push({ frame: still.frames[0], image: still });
      return { layer, frames };
    }));
    const regions = advanced ? engine.viewRegions(view) : Object.keys(areas(1, 1)).filter(key => view === 'home'
      ? key !== 'userMessage' && key !== 'assistantMessage' : key !== 'homeCard');
    const samples = Object.fromEntries(regions.map(key => [key, { dark: [], light: [] }]));
    for (const [width, height, layout] of loaded.length ? viewportSizes : []) {
      const rects = areas(width, height, layout, advanced);
      const left = rects.leftRail[0][2], right = rects.rightRail[0][0];
      const focused = width > 650 && loaded.some(({ layer }) => layer.focus);
      const placements = focused ? [[[]], [[left]], [[right]], [[left, right]],
        [[left, right], [right]], [[left, right], [left]], [[left], []], [[right], []]] : [[]];
      for (const [edges, from] of placements) {
        for (const { lower, upper, gridW, gridH } of await scenePixels(loaded, canvas, width, height, signal, edges, from)) {
          for (const key of regions) {
            const family = engine.surfaceFamily(key);
            const blur = advanced ? engine.effectiveSurface(theme, view, key).blur : theme.surfaces?.[family]?.blur ?? 8;
            const pad = Math.min(24, blur * 2);
            const { dark, light } = samples[key];
            for (const [x0, y0, x1, y1] of rects[key]) {
              for (let row = clamp(Math.floor((y0 - pad) * gridH / height), 0, gridH);
                row < Math.min(gridH, Math.ceil((y1 + pad) * gridH / height)); row++) {
                for (let col = clamp(Math.floor((x0 - pad) * gridW / width), 0, gridW);
                  col < Math.min(gridW, Math.ceil((x1 + pad) * gridW / width)); col++) {
                  const i = 4 * (row * gridW + col);
                  dark.push(packColor(lower, i));
                  light.push(packColor(upper, i));
                }
              }
            }
          }
        }
      }
    }
    result[view] = Object.fromEntries(regions.map(key => {
      const family = engine.surfaceFamily(key);
      const { dark, light } = samples[key];
      if (!advanced) return [key, profile(dark, light, rgb(engine.surfaceColor(theme, family)),
        theme.surfaces?.[family]?.opacity ?? .86, canvas)];
      const surface = engine.effectiveSurface(theme, view, key);
      let tint = rgb(surface.color), alpha = surface.opacity;
      if (key === 'codeBlock' || key === 'userCodeBlock') {
        const parent = engine.effectiveSurface(theme, view, key === 'codeBlock' ? 'assistantMessage' : 'userMessage');
        const parentWeight = (1 - alpha) * parent.opacity;
        const total = alpha + parentWeight;
        if (total) tint = tint.map((channel, i) => (alpha * channel + parentWeight * rgb(parent.color)[i]) / total);
        alpha = total;
      }
      return [key, profile(dark, light, tint, alpha, canvas)];
    }));
  }
  signal?.throwIfAborted();
  return { ...theme, backdrops: result };
}
