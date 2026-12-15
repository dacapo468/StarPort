import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { drawHostScreen } from '../public/world/engine/host-screen.js';
import { drawFloorLight, lightFrame, lightTextureCount, prepareLampLight } from '../public/world/engine/planet-lighting.js';
import { manualEnvironment } from '../public/world/engine/planet-environment.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';

const source = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
function keysOf(sourceText, name) {
  const entries = sourceText.match(new RegExp('const ' + name + '\\s*=\\s*\\{([^}]*)\\}'))[1];
  return [...entries.matchAll(/(?:'([\w-]+)'|(\w+)):/g)].map(match => match[1] || match[2]);
}
const themes = keysOf(source('theme.js'), 'themes');
const monitor = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0,
  box: { x: 0, y: 0, width: 96, height: 89.6 } };

function canvasMock(methods = {}) {
  const gradient = () => ({ addColorStop() {} });
  return new Proxy({ globalAlpha: 1, createLinearGradient: gradient, createRadialGradient: gradient, ...methods },
    { get: (target, key) => target[key] ?? (() => {}) });
}

test('the host screen palette covers every workbench theme', () => {
  assert.deepEqual(keysOf(source('world/engine/host-screen.js'), 'palettes').sort(), [...themes].sort());
});

test('host screen layers and accents are distinct, with a neutral night tint on light', () => {
  const backgrounds = new Set(), accents = new Set(), glassOpacity = new Map();
  for (const theme of themes) {
    const fills = [], rectangles = [], stops = [];
    const ctx = canvasMock({
      fill() { fills.push(this.fillStyle); },
      fillRect() { rectangles.push(this.fillStyle); },
      createLinearGradient: () => ({ addColorStop: (...stop) => stops.push(stop) }),
    });
    drawHostScreen(ctx, monitor, { theme }, { dark: 1 }, 0);
    const [back, panel, accent, ink] = fills;
    const message = fills[8];
    assert.equal(new Set([back, panel, accent, ink, message]).size, 5);
    backgrounds.add(back);
    accents.add(accent);
    const [r, g, b, alpha] = rectangles.at(-1).match(/[\d.]+/g).map(Number);
    assert.ok(alpha >= .16 && alpha <= .18);
    if (theme === 'light') assert.ok(r >= g && g >= b && r - b <= 12);
    glassOpacity.set(theme, Number(stops[0][1].match(/[\d.]+/g).at(-1)));
  }
  assert.equal(backgrounds.size, themes.length);
  assert.equal(accents.size, themes.length);
  assert.equal(glassOpacity.get('light') * 2, glassOpacity.get('sea'));
});

test('label drawing omits the host username even with an old shell state', () => {
  const texts = [];
  const room = { state: { host: 'system-user-fixture' }, furniture: [{ kind: 'host-pc', x: 600, y: 500 }] };
  LivingRoomScene.prototype.drawLabels.call(room, canvasMock({
    measureText: () => ({ width: 80 }),
    fillText: text => texts.push(text),
  }), []);
  assert.deepEqual(texts, []);
});

test('cycling host screen themes for 1000 frames keeps light textures bounded', t => {
  const ctx = canvasMock();
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return ctx; } };
  t.after(() => { globalThis.OffscreenCanvas = previous; });
  const items = [{ kind: 'host-pc', x: 600, y: 500 }];
  const night = lightFrame(manualEnvironment('night'));
  const draw = (theme, time) => {
    const lamps = prepareLampLight(items, night, theme);
    drawFloorLight(ctx, items, night, lamps);
    drawHostScreen(ctx, monitor, { theme }, night, time);
    return lamps[0].light[3].join(',');
  };
  const colors = themes.map(theme => draw(theme, 0));
  assert.equal(new Set(colors).size, themes.length);
  assert.equal(draw(undefined, 0), colors[themes.indexOf('sea')]);
  const warmed = lightTextureCount();
  assert.ok(warmed >= themes.length && warmed <= themes.length + 1);
  for (let i = 0; i < 1000; i++) draw(themes[i % themes.length], i / 60);
  assert.equal(lightTextureCount(), warmed);
});
