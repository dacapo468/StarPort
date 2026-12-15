import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAudioLease } from '../public/world/shell/audio-lease.js';

const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
const html = read('world/index.html');
const css = read('world/world.css');

test('all six HUD icons use the approved paths and identical stroke attributes', () => {
  const hud = html.match(/<nav id="roam-hud"[\s\S]+?<\/nav>/)[0];
  const quick = hud.match(/class="world-quick">([\s\S]+?)<\/div>/)[1];
  const buttons = [...quick.matchAll(/<button\b([^>]+)>([\s\S]*?)<\/button>/g)];
  assert.deepEqual(buttons.map(([, attrs]) => attrs.match(/id="([^"]+)"/)[1]),
    ['music-btn', 'minigames-btn', 'bond-guide-btn', 'build-btn', 'system-btn', 'world-workbench-btn']);
  const paths = ['M9 18V5.5l11-2V16', 'M6.5 8h11', 'M12 20.2C7.4 16.9',
    'M5 11V8a2 2', 'M19.4 15a1.65', 'M20.5 11.5a7 7'];
  for (const [i, [, attrs, body]] of buttons.entries()) {
    assert.match(attrs, /class="world-pill world-stage1-btn world-icon-btn(?: non-immersive-only)?"/);
    assert.equal(attrs.match(/title="([^"]+)"/)[1], attrs.match(/aria-label="([^"]+)"/)[1]);
    assert.match(body, /^<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">/);
    assert.ok(body.includes('d="' + paths[i]));
    assert.doesNotMatch(body, /<span|<kbd|\p{Extended_Pictographic}/u);
  }
  assert.doesNotMatch(html, /id="(?:room-menu-btn|room-tab-menu)"|<kbd>Tab<\/kbd>/);
  assert.doesNotMatch(html, /id="(?:ambiance-btn|audio-pin-btn|audio-mute-btn|lighting-btn)"|\u5efa\u9020/);
  assert.match(css, /#roam-hud \.world-pill[^}]+var\(--surface-control\)[^}]+var\(--ink\)[^}]+var\(--border-dialog-control\)/);
  assert.match(css, /#roam-hud #build-btn\[aria-pressed="true"\][^}]+var\(--accent\)/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]+\.world-light-chat \{ animation: none/);
});

test('Esc owns lighting, mute, volume and the accessible background sound checkbox without ambiance gears', () => {
  const settings = html.match(/<section id="esc-menu"[\s\S]+?<\/section>\s*<dialog id="world-confirm-dialog"/)[0];
  for (const pattern of [/data-lighting="day"/, /data-lighting="evening"/, /<legend>声音<\/legend>/,
    /id="audio-muted-setting"/, /id="audio-volume"/,
    /<label class="world-audio-pin-toggle"><input type="checkbox" id="audio-pin-setting"><span>窗口失焦时仍保留陪伴声（适合副屏挂机）<\/span>/]) {
    assert.match(settings, pattern);
  }
  assert.doesNotMatch(settings, /data-esc-ambiance|world-ambiance-options|world-ambiance-description/);
  assert.match(read('world/shell/overlays.js'), /pinSetting\.disabled = false/);
});

test('settings retain their shared confirmation dialog and defer unused resources', () => {
  const overlays = read('world/shell/overlays.js');
  const main = read('world/main.js');
  assert.doesNotMatch(html + overlays, /world-folder-dialog|esc-folders|layout-edit-btn|esc-music-btn/);
  assert.match(html, /id="world-confirm-dialog" class="world-confirm-dialog sp-dialog"/);
  assert.doesNotMatch(html, /src="\/live\.js/);
  assert.match(read('index.html'), /src="\/live\.js/);
  assert.doesNotMatch(css, /backdrop-filter: blur/);
  assert.match(main, /loop\.setTargetFps\(detachedTargetFps\(blurFps\.value/);
  assert.match(html, /id="world-blur-fps"/);
  assert.match(main, /audioLease\.setWeather\(environment\.weather\)/);
  for (const [id, setter, channel] of [
    ['volume', 'setVolume', 'master'], ['music-volume', 'setMusicVolume', 'music'],
    ['sfx-volume', 'setSfxVolume', 'sfx'], ['voice-volume', 'setVoiceVolume', 'voice'],
  ]) {
    assert.ok(html.includes('id="audio-' + id + '-value"'));
    assert.ok(overlays.includes("'" + setter + "', '" + channel + "', '#audio-" + id + "'"));
  }
  assert.match(overlays, /audioLease\.previewChannel\(channel, \{ trailing: true \}\)/);
});

test('daily and lively retain the chosen audio window and quiet revokes background playback', async t => {
  const win = new EventTarget(), doc = new EventTarget();
  let focus = true, time = 0;
  doc.hasFocus = () => focus;
  const storage = new Map();
  const start = [];
  const lease = createAudioLease({
    win, doc, id: 'test-room', now: () => time, openChannel: () => null,
    locks: { request: async (_, { signal }, owned) => { if (!signal.aborted) await owned(); } },
    storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    sound: { unlock() {}, stopAll() {}, dispose() {}, voice: (_, gain) => { start.push(gain); return true; } },
  });
  t.after(() => lease.dispose());
  lease.unlock();
  assert.equal(lease.settings.ambiance, 'daily');
  focus = false;
  win.dispatchEvent(new Event('blur'));
  assert.equal(lease.owned, false);
  lease.setPin(true);
  assert.equal(lease.owned, true);
  time += 181_000;
  assert.equal(lease.voice({}, 'ambient'), true);
  assert.equal(lease.voice({}, 'interaction'), false);
  lease.setAmbiance('lively');
  assert.equal(lease.settings.pin, lease.id);
  time += 15_000;
  assert.equal(lease.voice({}, 'ambient'), true);
  lease.setAmbiance('daily');
  assert.equal(lease.settings.pin, lease.id);
  assert.equal(lease.owned, true);
  assert.ok(start.every(gain => Math.abs(gain - (.7 * .85 * .72)) < 1e-10));
  lease.togglePin();
  assert.equal(lease.owned, false);
  lease.togglePin();
  lease.setAmbiance('quiet');
  lease.setPin(true);
  assert.equal(lease.settings.pin, '');
  assert.equal(lease.owned, false);
});

test('roam has no legacy panel and light chat has an accessible partner switcher', () => {
  assert.doesNotMatch(html, /interact-(?:group|list|switcher|cycle)/);
  assert.doesNotMatch(css, /canvas-reserve|interact-group/);
  assert.match(html, /data-chat-partner aria-expanded="false" aria-controls="world-light-chat-partners"/);
});
