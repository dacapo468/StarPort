import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import sharp from 'sharp';
import { packDirectory } from '../scripts/theme/pack-dir.mjs';
import { createHub } from '../src/server.mjs';
import { engine, readAccountTheme } from '../src/themes/engine.mjs';
import { measureBackdrops } from '../src/themes/backdrops.mjs';
import { verifyThemeImage, imageLimit } from '../src/themes/images.mjs';
import { exportThemePack, importThemePack, mediaId, validateThemePack, verifyThemeMedia } from '../src/themes/pack.mjs';
import { svgCsp } from '../src/themes/svg.mjs';
import { finishTheme } from '../src/themes/turn.mjs';
import { packZip, sha256, themeBounds, unpackZip } from '../src/workshop/archive.mjs';
import { makeManifest } from '../src/workshop/format.mjs';
import { mp4 } from './fixtures/theme-video.mjs';

const directory = fileURLToPath(new URL('./fixtures/theme-v2/', import.meta.url));
const basename = (extension, digit = 'a') => digit.repeat(64) + '.' + extension;
const layer = { id: 'reef', asset: basename('svg'), fit: 'cover', x: 50, y: 50, opacity: 1, blur: 0 };

test('v2 scene validation is closed and media roles and stable IDs are enforced', () => {
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    scene: { home: { layers: [layer] } } };
  assert.deepEqual(engine.sceneForView(engine.validate(theme), 'home'), theme.scene.home);
  assert.equal(engine.sceneForView(theme, 'chatColumn'), undefined);
  for (const layers of [[layer, layer], [{ ...layer, id: 'Bad' }], [{ ...layer, asset: '../reef.svg' }],
    [{ ...layer, still: basename('webm') }], [{ ...layer, asset: basename('webm') }], [{ ...layer, opacity: 1.1 }],
    [{ ...layer, blend: 'url(foo)' }], [{ ...layer, poster: basename('webp') }]]) {
    assert.equal(engine.validate({ ...theme, scene: { home: { layers } } }), null);
  }
  assert.equal(engine.validate({ ...theme, syntax: {} }), null);
  assert.equal(engine.validate({ ...theme, schemaVersion: 1 }), null);
  assert.equal(engine.validate({ ...theme, mascot: { width: 144 } }), null);
  assert.equal(engine.validate({ ...theme, surfaces: { rail: { opacity: -.01, blur: 24 } } }), null);
  assert(engine.validate({ ...theme, surfaces: { rail: { opacity: 0, blur: 24 } } }));
  assert(engine.validate({ ...theme, scene: { home: { layers: [{ ...layer, still: basename('svg') }] } } }));
});

test('measured scenes keep thin dark glass, correct muted text, and raise opacity only for conflicting backgrounds', async () => {
  const calm = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#0b1d2d' } }).png().toBuffer();
  const mixed = await sharp(Buffer.from(Array.from({ length: 32 * 24 * 3 }, (_, i) => i % 96 < 48 ? 0 : 255)),
    { raw: { width: 32, height: 24, channels: 3 } }).png().toBuffer();
  const asset = mediaId(calm, 'png');
  const frame = { ...layer, asset };
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    colors: { ...engine.sample().colors, text: '#c8d8ea', muted: '#365063' },
    scene: { home: { layers: [frame] }, chat: { layers: [frame] } },
    surfaces: { rail: { opacity: .35, blur: 0 }, card: { opacity: .4, blur: 0 }, composer: { opacity: .45, blur: 0 } } };
  for (const bytes of [calm, mixed]) {
    const measured = await measureBackdrops(theme, () => bytes);
    const { adjustments, surfaceDetails } = engine.resolve(measured);
    for (const [view, details] of Object.entries(surfaceDetails)) for (const [surface, actual] of Object.entries(details)) {
      const family = engine.surfaceFamily(surface);
      const dark = bytes === calm;
      assert.notEqual(actual.muted, theme.colors.muted);
      const changes = adjustments.filter(change => change.view === view && change.surface === surface);
      if (dark) assert.deepEqual(changes.map(change => change.field), ['muted']);
      if (!dark && surface === 'rightRail') {
        assert(actual.opacity > theme.surfaces.rail.opacity);
        assert.deepEqual(changes.map(change => change.field), ['text', 'muted', 'shadow', 'opacity']);
      }
      // Independently composite the solid samples. Shadow contributes nothing.
      const tint = engine.surfaceColor(theme, family);
      const [min, max] = [0, 3].map(offset => measured.backdrops[view][surface].slice(offset, offset + 3));
      const asHex = channels => '#' + channels.map(value => value.toString(16).padStart(2, '0')).join('');
      for (const fill of dark ? ['#0b1d2d', theme.colors.canvas] : [asHex(min), asHex(max)]) {
        const background = engine.mix(fill, tint, actual.opacity);
        assert(engine.contrast(actual.text, background) >= 4.5);
        assert(engine.contrast(actual.muted, background) >= 4.5);
      }
    }
  }
});

test('scene sampling uses fit, position, blend and layer opacity before reading surface regions', async () => {
  const make = background => sharp({ create: { width: 40, height: 20, channels: 3, background } }).png().toBuffer();
  const dark = await make('#202020'), bright = await make('#808080');
  const a = mediaId(dark, 'png'), b = mediaId(bright, 'png');
  const config = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    surfaces: { rail: { opacity: .4, blur: 0 } },
    scene: { home: { layers: [{ ...layer, asset: a },
      { ...layer, id: 'wash', asset: b, fit: 'none', x: 100, y: 0, opacity: .5, blend: 'screen' }] } } };
  const measured = await measureBackdrops(config, id => id === a ? dark : bright);
  assert.equal(measured.backdrops.home.leftRail[3], 32);
  assert.equal(measured.backdrops.home.topbar[3], 32);
  assert.equal(measured.backdrops.home.topbar[9], Math.round(32 + (128 - 32 * 128 / 255) / 2));
  assert.deepEqual(measured.backdrops.chat.composer, [9, 18, 34, 9, 18, 34, 9, 18, 34, 9, 18, 34]);
  const legacy = await measureBackdrops({ ...config, scene: undefined,
    wallpaper: { kind: 'image', asset: a, x: 50, y: 50, blur: 0 } }, () => dark);
  assert(legacy.backdrops.home.topbar[3] < 32);
  assert.equal(engine.resolve(legacy).surfaceDetails.home.leftRail.opacity, .4);
});

test('rare highlights use a shadow without thickening the panel; bright views and rails are resolved separately', async () => {
  const width = 576, height = 360;
  const conf = { ...engine.sample(), schemaVersion: 2, name: 'Samples', wallpaper: { kind: 'none' },
    surfaces: { rail: { opacity: .4, blur: 0 }, card: { opacity: .4, blur: 0 }, composer: { opacity: .4, blur: 0 } } };
  const artwork = async paint => {
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = paint(x, y);
      pixels.fill(value, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
    return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
  };
  const stars = await artwork((x, y) => x > 175 && x < 189 && y > 242 && y < 256 ? 255 : 14);
  const split = await artwork(x => x > width / 2 ? 255 : 0);
  const flood = await artwork(() => 245);
  for (const image of [split, flood]) {
    const home = mediaId(stars, 'png'), chat = mediaId(image, 'png');
    const config = { ...conf, scene: { home: { layers: [{ ...layer, asset: home }] },
      chat: { layers: [{ ...layer, asset: chat }] } } };
    const { surfaceDetails, adjustments } = engine.resolve(await measureBackdrops(config, id => id === home ? stars : image));
    assert(Object.values(surfaceDetails.home).every(surface => surface.opacity === .4));
    assert(Object.values(surfaceDetails.home).some(surface => surface.shadow === '#000000'));
    assert.equal(surfaceDetails.chat.leftRail.opacity === .4, image === split);
    assert(surfaceDetails.chat.rightRail.opacity > .4);
    assert(adjustments.some(change => change.view === 'chat' && change.surface === 'rightRail' && change.field === 'opacity'));
  }
});

test('animated WebP backdrop profiles include a bright frame after the initial frame', async () => {
  const frames = await Promise.all(['#101010', '#fcfcfc', '#101010'].map(background =>
    sharp({ create: { width: 24, height: 16, channels: 3, background } }).png().toBuffer()));
  const bytes = await sharp(frames, { join: { animated: true } }).webp({ lossless: true, delay: [120, 120, 120] }).toBuffer();
  const asset = mediaId(bytes, 'webp');
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    surfaces: { rail: { opacity: .4, blur: 0 } }, scene: { home: { layers: [{ ...layer, asset }] } } };
  const measured = await measureBackdrops(theme, () => bytes);
  assert.equal(measured.backdrops.home.topbar[0], 16);
  assert.equal(measured.backdrops.home.topbar[3], 252);
  assert(engine.resolve(measured).surfaceDetails.home.topbar.opacity > .4);
});

test('an imported archive cannot prescribe backdrop measurements and exports omit them', async () => {
  const name = 'assets/water.png';
  const bright = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fafafa' } }).png().toBuffer();
  const authored = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    scene: { home: { layers: [{ ...layer, asset: name }] } } };
  const forged = { version: 1, home: { topbar: [0, 0, 0, 0, 0, 0] }, chat: {} };
  const files = new Map([[name, bright], ['theme.json', Buffer.from(JSON.stringify({ ...authored, backdrops: forged }))]]);
  const manifest = makeManifest({ id: 'water-theme', version: '1.0.0', engine: '>=0.5.0 <1.0.0',
    entry: 'theme.json', type: 'theme', capabilities: [], dependencies: {} }, files);
  files.set('starport.json', Buffer.from(JSON.stringify(manifest)));
  const { theme, media } = await importThemePack(packZip(files));
  assert.equal(theme.backdrops.home.topbar[3], 250);
  const exported = await unpackZip(await exportThemePack(theme, id => media.get(id)), themeBounds);
  assert.equal(Object.hasOwn(JSON.parse(exported.get('theme.json')), 'backdrops'), false);
});

test('legacy v2 limits still fit the original 8 KiB API and surface ink meets AA at palette extremes', () => {
  const v1 = [0, 1, 2].map(index => engine.resolve(engine.sample(index)));
  assert.equal(sha256(JSON.stringify(v1)), '471d11797dcab69d7982f016dfbbfd4ba3028249ee495e2400128719e883d8ae');
  for (const base of ['dark', 'light']) for (const color of ['#ffffff', '#000000']) {
    const theme = { ...engine.sample(), schemaVersion: 2, base, name: '潮'.repeat(64), description: '潮'.repeat(240),
      colors: Object.fromEntries(engine.keys.map(key => [key, color])),
      wallpaper: { kind: 'video', asset: basename('webm'), poster: basename('webp'), x: 50, y: 50, blur: 16 },
      scene: Object.fromEntries(['home', 'chat'].map(view => [view, { layers: Array.from({ length: 4 }, (_, i) => ({
        ...layer, id: 'reef-' + i + '-'.repeat(26), blend: 'multiply', asset: basename('mp4', 'b'),
        poster: basename('webp', 'c'), still: basename('webp', 'd'), opacity: .12345678901234,
      })) }])),
      mascot: { anchor: 'composer', align: 'center', x: 400, y: -40, size: { width: 240, maxRatio: .4 },
        states: { idle: basename('svg'), working: basename('svg', 'b'), done: basename('png'), error: basename('webp') },
        still: basename('png', 'b') },
      surfaces: Object.fromEntries(['rail', 'card', 'composer'].map(key => [key, { opacity: .35, blur: 24 }])),
    };
    assert(engine.validate(theme));
    assert(Buffer.byteLength(JSON.stringify({ action: 'save', theme })) < 8192);
    assert.equal(engine.mediaRefs(theme).length, 9);
    const { vars } = engine.resolve(theme);
    assert.deepEqual(engine.resolve({ ...theme, shade: .98 }).vars, vars);
    assert.equal(vars['--theme-scene-home-opacity'], '1');
    for (const [key, background] of [['rail', '--surface-rail'], ['card', '--surface-elevated'], ['composer', '--surface-input']]) {
      const alpha = Number(vars['--theme-surface-' + key + '-opacity']);
      assert(alpha >= .35);
      const worst = engine.mix(base === 'dark' ? '#ffffff' : '#000000', vars[background], alpha);
      assert(engine.contrast(vars['--theme-surface-' + key + '-ink'], worst) >= 4.5);
    }
    for (const [property, name] of [['--surface-main', 'canvas'], ['--surface-rail', 'rail'], ['--surface-elevated', 'card'], ['--code-block-surface', 'code']]) {
      assert.equal(vars[property], theme.colors[name]);
    }
  }
});

test('each mixed-palette surface meets AA over black and white regardless of theme base', () => {
  for (const [base, canvas, card] of [['dark', '#080808', '#ffffff'], ['light', '#eeeeee', '#000000']]) {
    const sample = engine.sample(base === 'dark' ? 0 : 2);
    const { vars } = engine.resolve({ ...sample, schemaVersion: 2,
      colors: { ...sample.colors, canvas, rail: card, card },
      scene: { chat: { layers: [layer] } },
      surfaces: Object.fromEntries(['rail', 'card', 'composer'].map(key => [key, { opacity: .35, blur: 0 }])),
    });
    for (const [key, background] of [['rail', '--surface-rail'], ['card', '--surface-elevated'], ['composer', '--surface-input']]) {
      const alpha = Number(vars['--theme-surface-' + key + '-opacity']);
      for (const backdrop of ['#000000', '#ffffff']) {
        const ratio = engine.contrast(vars['--theme-surface-' + key + '-ink'], engine.mix(backdrop, vars[background], alpha));
        assert(ratio >= 4.5, `${base} ${key} on ${backdrop}: ${ratio}`);
      }
    }
  }
});

async function animation(count, width = 2) {
  const pictures = await Promise.all(['#1b687d', '#ef9566'].map(background =>
    sharp({ create: { width, height: 2, channels: 3, background } }).png().toBuffer()));
  return sharp(Array.from({ length: count }, (_, i) => pictures[i % 2]), { join: { animated: true } })
    .webp({ lossless: true, delay: Array(count).fill(80), loop: 0 }).toBuffer();
}

test('31 ZIP entries including the manifest round-trip, and 32 are rejected at all entry points', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-theme-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const staticSvg = index => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 5"><title>' + index + '</title></svg>');
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' }, scene: {},
    mascot: { anchor: 'composer', align: 'right', x: 0, y: 0, size: { width: 96, maxRatio: .2 },
      states: Object.fromEntries(['idle', 'working', 'done', 'error'].map((name, i) => [name, 'shape-' + (i + 8) + '.svg'])),
      still: 'shape-12.svg' } };
  for (let i = 0; i < 13; i++) await writeFile(join(dir, 'shape-' + i + '.svg'), staticSvg(i));
  for (const [offset, view] of ['home', 'chat'].entries()) {
    theme.scene[view] = { layers: [] };
    for (let n = 0; n < 4; n++) {
      const i = offset * 4 + n;
      const asset = 'movie-' + i + '.mp4', poster = 'poster-' + i + '.webp';
      // A free-space box varies the valid one-second video without changing its pixels.
      await writeFile(join(dir, asset), Buffer.concat([mp4, Buffer.from([0, 0, 0, 9, 102, 114, 101, 101, i])]));
      const pixels = sharp({ create: { width: 2, height: 2, channels: 3, background: { r: i * 33, g: 27, b: 60 } } });
      await pixels.webp().toFile(join(dir, poster));
      theme.scene[view].layers.push({ ...layer, id: 'movie-' + i, asset, poster, still: 'shape-' + i + '.svg' });
    }
  }
  const path = join(dir, 'theme.json');
  await writeFile(path, JSON.stringify(theme));
  const zip = await packDirectory(dir);
  const archive = await unpackZip(zip, themeBounds);
  assert.equal(archive.size, 31);
  const { theme: canonical, media } = await importThemePack(zip);
  const exported = await exportThemePack(canonical, id => media.get(id));
  assert.deepEqual(await importThemePack(exported), { theme: canonical, media });

  archive.set('extra.txt', Buffer.from('Extra note.'));
  await assert.rejects(importThemePack(packZip(archive)));
  const fallback = { kind: 'image', asset: 'extra.png', x: 50, y: 50, blur: 0 };
  await writeFile(path, JSON.stringify({ ...theme, wallpaper: fallback }));
  await assert.rejects(packDirectory(dir), { status: 413 });
  await assert.rejects(exportThemePack({ ...canonical, wallpaper: { ...fallback, asset: basename('png') } },
    id => media.get(id)), { status: 413 });
});

test('only animated SVG needs a still, and an animated SVG cannot itself serve as a still', async () => {
  const motion = await readFile(join(directory, 'scene.svg'));
  const still = await readFile(join(directory, 'mascot.svg'));
  const schema = { schemaVersion: 2 };
  assert.equal((await verifyThemeMedia(schema, 'image.svg', still, new Set(['still']))).animated, false);
  assert.equal((await verifyThemeMedia(schema, 'image.svg', motion, new Set(['art']))).animated, true);
  await assert.rejects(verifyThemeMedia(schema, 'image.svg', motion, new Set(['art', 'still'])), { status: 422 });
  const assets = new Map([['static.svg', still], ['motion.svg', motion], ['frames.webp', await animation(2)]]);
  const layers = [...assets.keys()].map((asset, index) => ({ ...layer, id: 'layer-' + index, asset }));
  assets.set('theme.json', Buffer.from(JSON.stringify({
    ...engine.sample(), ...schema, scene: { home: { layers } }, wallpaper: { kind: 'none' },
  })));
  const warnings = [];
  await validateThemePack({ type: 'theme' }, assets, { warn: warning => warnings.push(warning) });
  assert.deepEqual(warnings.map(warning => warning.split('：')[1]), ['motion.svg', 'frames.webp']);
});

test('animated WebP verifies every frame and checks byte, dimension, frame and still limits', async () => {
  const animated = await animation(3);
  assert.equal((await sharp(animated).metadata()).pages, 3);
  assert.deepEqual(await verifyThemeImage('current.webp', animated), { animated: true });
  await assert.rejects(verifyThemeImage('still.webp', animated, { still: true }), { status: 422 });
  await assert.rejects(verifyThemeImage('current.webp', await animation(241)), { status: 422 });
  await assert.rejects(verifyThemeImage('current.webp', await animation(2, 2561)), { status: 422 });
  await assert.rejects(verifyThemeImage('current.webp', Buffer.alloc(imageLimit + 1)), { status: 413 });
  await assert.rejects(verifyThemeImage('current.webp', animated.subarray(0, animated.length - 2)), { status: 422 });
  const wide = await sharp({ create: { width: 2561, height: 1, channels: 3, background: '#1b687d' } }).webp().toBuffer();
  assert.deepEqual(await verifyThemeImage('wide.webp', wide), { animated: false });
  for (const [width, height, valid] of [[3840, 2160, true], [3840, 2400, true], [3840, 2401, false], [3841, 100, false]]) {
    const bytes = await sharp({ create: { width, height, channels: 3, background: '#1b687d' } }).webp().toBuffer();
    if (valid) assert.deepEqual(await verifyThemeImage('cover.webp', bytes), { animated: false });
    else await assert.rejects(verifyThemeImage('cover.webp', bytes), { status: 422 });
  }
});

test('normalizes a directory, round-trips exports, retains shared media on delete and reopens the same active theme', async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-v2-'));
  let hub;
  t.after(async () => {
    await hub?.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  });
  const start = async () => {
    hub = createHub({ dataDir: sandbox, port: 0, mobilePort: 0 });
    return 'http://127.0.0.1:' + await hub.listen() + '/api/themes';
  };
  let origin = await start();
  const request = (path = '', method = 'GET', data) => fetch(origin + path, { method, headers: {
    'X-Hub-Token': hub.token, 'Content-Type': Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json',
  }, body: data && (Buffer.isBuffer(data) ? data : JSON.stringify(data)) });
  const json = async (...args) => {
    const response = await request(...args);
    const payload = await response.json();
    assert(response.ok, JSON.stringify(payload));
    return payload;
  };
  const warnings = [];
  const zip = await packDirectory(directory, warning => warnings.push(warning));
  assert.deepEqual(warnings, []);
  const { theme, media } = await importThemePack(zip);
  assert(theme.scene.home.layers[0].still.endsWith('.webp'));
  for (const [id, bytes] of media) assert.equal(id, mediaId(bytes, id.split('.').at(-1)));
  const first = await json('/import?revision=0', 'POST', zip);
  const second = await json('/import?revision=1', 'POST', zip);
  const activated = await json('', 'PUT', { action: 'activate', id: second.importedId, revision: 2 });
  const deleted = await json('', 'PUT', { action: 'delete', id: first.importedId, revision: activated.revision });
  assert.deepEqual(deleted.theme, theme);
  for (const id of engine.mediaRefs(theme)) {
    const res = await request('/media/' + id);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    if (id.endsWith('.svg')) {
      assert.equal(res.headers.get('content-type'), 'image/svg+xml');
      assert.equal(res.headers.get('content-security-policy'), svgCsp);
    }
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), media.get(id));
  }
  const snapshot = JSON.parse(await readFile(join(sandbox, 'account-theme.json'), 'utf8'));
  assert.deepEqual(snapshot.theme, engine.accountTheme(theme));
  await hub.close();
  hub = undefined;
  origin = await start();
  const restarted = await json('/active');
  assert.equal(restarted.activeId, second.importedId);
  assert.deepEqual(restarted.theme, theme);
  const exported = await request('/export', 'POST', { id: restarted.activeId });
  assert(exported.ok);
  const outbound = Buffer.from(await exported.arrayBuffer());
  const roundTrip = await json('/import?revision=' + restarted.revision, 'POST', outbound);
  assert.deepEqual(roundTrip.local[roundTrip.importedId], theme);
  assert.deepEqual((await importThemePack(outbound)).media, media);
  const saved = await json('', 'PUT', { action: 'save', revision: roundTrip.revision, activate: true,
    theme: { ...theme, backdrops: { version: 1, home: {}, chat: {} } } });
  assert.deepEqual(saved.theme, theme);
});

test('extended surfaces merge nested fields and keep the documented vocabulary aligned', async () => {
  const style = { color: '#334455', opacity: .4, blur: 0, radius: 24,
    border: { color: '#abcdef', opacity: .4, width: 3 },
    shadow: { color: '#000000', opacity: .2, x: -12, y: 12, blur: 32 } };
  const focus = { x: 0, y: 25, width: 100, height: 25 };
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    surfaces: Object.fromEntries(engine.surfaceKeys.map(key => [key, style])),
    surfaceOverrides: { home: { rail: { blur: 8, border: { width: 1 } }, leftRail: { border: { opacity: .6 } } } },
    typography: { ui: { family: 'mono', weight: 700, scale: .88 }, heading: { family: 'serif', scale: 1.12 } },
    scene: { chat: { layers: [{ ...layer, focus }] } } };
  assert(engine.validate(theme));
  assert.deepEqual(engine.effectiveSurface(theme, 'home', 'leftRail'), {
    ...style, blur: 8, border: { ...style.border, width: 1, opacity: .6 }
  });
  assert.deepEqual(engine.effectiveSurface(theme, 'chat', 'leftRail'), style);
  const schema = engine.describeSchema();
  const docs = await readFile(new URL('../docs/theme-format-v2.md', import.meta.url), 'utf8');
  for (const field of [...engine.surfaceKeys, 'surfaceOverrides', 'typography', 'focus', 'color', 'opacity', 'blur',
    'radius', 'border', 'shadow', 'family', 'scale', 'weight']) {
    assert(schema.includes(field), field);
    assert(docs.includes('`' + field + '`'), field);
  }
  assert(docs.includes(engine.limits.configBytes / 1024 + ' KiB'));
  for (const field of ['surfaceRadius', 'borderWidth', 'shadowBlur', 'shadowOffset', 'fontScale', 'fontWeight'])
    assert(schema.includes(engine.ranges[field].join(' to ')), field);
  for (const options of [
    { surfaces: { rail: { color: 'red' } } }, { surfaceOverrides: { mobile: {} } },
    { surfaces: { leftRail: { border: { width: 4 } } } }, { surfaces: { topbar: { shadow: { y: 13 } } } },
    { surfaces: { codeBlock: { radius: -1 } } }, { surfaces: { composer: { hidden: true } } },
    { typography: { ui: { family: 'url(font)' } } }, { typography: { heading: { weight: 400.5 } } },
    { scene: { chat: { layers: [{ ...layer, focus: { ...focus, x: 1 } }] } } }
  ]) assert.equal(engine.validate({ ...theme, ...options }), null, JSON.stringify(options));
});

test('extended package, save, export and protocol use the shared byte boundary', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-theme-extended-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    workshopOptions: { managed: false, autoRefresh: false } });
  t.after(async () => { await hub.close(); await rm(dir, { recursive: true, force: true }); });
  const theme = { ...engine.sample(), schemaVersion: 2, name: '沉湾', wallpaper: { kind: 'none' },
    surfaces: { leftRail: { opacity: .32, radius: 8 } }, typography: { ui: { family: 'mono', scale: 1.12 } },
    surfaceOverrides: { chat: { rightRail: { shadow: { x: 3 } } } } };
  const atLimit = input => input + ' '.repeat(engine.limits.configBytes - Buffer.byteLength(input));
  const author = atLimit(JSON.stringify(theme));
  await writeFile(join(dir, 'theme.json'), author);
  assert.deepEqual(engine.withoutBackdrops((await importThemePack(await packDirectory(dir))).theme), theme);
  await writeFile(join(dir, 'theme.json'), author + ' ');
  await assert.rejects(packDirectory(dir), { status: 409 });
  await assert.rejects(validateThemePack({ type: 'theme' }, new Map([['theme.json', Buffer.from(author + ' ')]])),
    { status: 413 });
  const readProtocol = json => {
    const message = { id: 'proposal', status: 'complete', details: {} };
    return finishTheme(message, 'user', 'run', '```starport-theme\n' + json + '\n```', undefined, { defer: true });
  };
  assert.deepEqual(readProtocol(author).proposal.theme, theme);
  assert.equal(readProtocol(author + ' '), null);
  const port = await hub.listen();
  const request = (path, method, data) => fetch('http://127.0.0.1:' + port + '/api/themes' + path, {
    method, headers: { 'X-Hub-Token': hub.token }, body: atLimit(JSON.stringify(data))
  });
  const saved = await request('', 'PUT', { revision: hub.themes.list().revision, action: 'save', theme, activate: true });
  assert.equal(saved.status, 200, await saved.text());
  assert.deepEqual(readAccountTheme(join(dir, 'data')), engine.resolve(engine.accountTheme(theme)));
  const response = await request('/export', 'POST', { theme });
  assert.equal(response.status, 200);
  assert.deepEqual(engine.withoutBackdrops((await importThemePack(Buffer.from(await response.arrayBuffer()))).theme), theme);
});

test('v3 measurements protect code over its parent and report bare text contrast limits', async () => {
  const half = await sharp({ create: { width: 200, height: 100, channels: 3, background: 'white' } })
    .composite([{ input: { create: { width: 100, height: 100, channels: 3, background: 'black' } }, top: 0, left: 0 }])
    .png().toBuffer();
  const image = { ...layer, asset: mediaId(half, 'png') };
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    surfaces: { assistantMessage: { color: '#171717', opacity: .84, blur: 0 },
      userMessage: { color: '#f7f7f7', opacity: .88, blur: 0 }, codeBlock: { color: '#111111', opacity: .1, blur: 0 } },
    scene: { home: { layers: [image] }, chat: { layers: [image] } } };
  const measured = await measureBackdrops(theme, () => half);
  assert.equal(measured.backdrops.version, 3);
  const { surfaceDetails: { home, chat }, adjustments } = engine.resolve(measured);
  assert.equal(chat.codeBlock.opacity, .1);
  for (const [key, parent, code] of [['codeBlock', chat.assistantMessage, chat.codeBlock], ['userCodeBlock', chat.userMessage, chat.userCodeBlock]]) {
    const parentColor = theme.surfaces[key === 'codeBlock' ? 'assistantMessage' : 'userMessage'].color;
    for (const fill of ['#000000', '#ffffff']) {
      const bg = engine.mix(engine.mix(fill, parentColor, parent.opacity), '#111111', code.opacity);
      assert(engine.contrast(code.text, bg) >= 4.5);
    }
  }
  for (const result of [home.welcomeTitle, home.welcomeLinks, chat.timestamp, chat.composerFooter]) {
    assert.equal(result.opacity, 0);
    assert.notEqual(result.shadow, 'none');
    assert(result.contrast.text < 4.5);
  }
  assert(adjustments.some(({ surface, field }) => surface === 'timestamp' && field === 'contrast'));
  assert(!adjustments.some(({ surface, field }) => surface === 'timestamp' && field === 'opacity'));
  const zip = await exportThemePack(measured, () => half);
  const imported = await importThemePack(zip);
  assert.deepEqual(imported.theme, measured);
  assert.deepEqual(engine.accountTheme(imported.theme), engine.accountTheme(theme));
});
