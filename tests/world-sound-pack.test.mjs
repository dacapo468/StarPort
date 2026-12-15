import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub, ROOT } from '../src/server.mjs';
import { clipUrl, createClipLoader, SOUND_CLIPS, TIER_1_CLIPS, TIER_2_CLIPS,
  WEATHER_CLIPS, RHYTHM_CLIPS, ARENA_CLIPS } from '../public/world/engine/sound-bank.js';
import { createWorldSound, effectNames, voiceActions, voiceIdentities } from '../public/world/engine/sound.js';
import { createRhythmHitSound } from '../public/world/rhythm/hit-sound.js';
import { createArenaAudio } from '../public/world/arena/audio.js';
import { shows, stepPlay, stopPlay } from '../public/world/engine/play-shows.js';
import { cancelIntimacy, restoreEmbrace } from '../public/world/engine/intimacy-actions.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';
import { edge, startEdge, until } from './edge-session.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const audioDir = join(ROOT, 'public', 'world', 'audio');
const cachePolicy = 'private, max-age=86400, stale-while-revalidate=604800';
const flush = () => new Promise(resolve => setImmediate(resolve));
const clipName = url => new URL(url).pathname.split('/').pop().slice(0, -4);

async function hubFixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'starport-world-sound-'));
  const hub = createHub({ root: ROOT, dataDir: join(folder, 'data'), port: 0, mobilePort: 0,
    registry: { list: async () => [], record() {} } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); }
    }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  return { origin, edge: async () => browser = await startEdge(join(folder, 'edge')) };
}

test('117 production Vorbis files match their cache stamps and preload groups', async () => {
  const files = (await readdir(audioDir)).sort();
  assert.equal(files.length, 117);
  assert.deepEqual(files, Object.keys(SOUND_CLIPS).sort().map(name => name + '.ogg'));
  for (const excluded of ['bgm', 'a_cushion1', 'inst_bloom', 'a_stargate0']) assert.ok(!Object.hasOwn(SOUND_CLIPS, excluded));
  for (const name of Object.keys(SOUND_CLIPS)) {
    const bytes = await readFile(join(audioDir, name + '.ogg'));
    assert.equal(bytes.toString('ascii', 0, 4), 'OggS', name);
    assert.equal(hash(bytes).slice(0, 16), SOUND_CLIPS[name], name);
  }
  assert.deepEqual([...TIER_1_CLIPS, ...TIER_2_CLIPS, ...WEATHER_CLIPS, ...RHYTHM_CLIPS, ...ARENA_CLIPS].sort(),
    Object.keys(SOUND_CLIPS).sort());
});

test('the isolated hub serves all Ogg files with validated cache headers and conditional GET', async t => {
  const { origin } = await hubFixture(t);
  for (const name of Object.keys(SOUND_CLIPS)) {
    const url = clipUrl(name, origin + '/world/audio/');
    const response = await fetch(url);
    assert.equal(response.status, 200, name);
    assert.equal(response.headers.get('content-type'), 'audio/ogg', name);
    assert.equal(response.headers.get('cache-control'), cachePolicy, name);
    assert.equal(hash(Buffer.from(await response.arrayBuffer())).slice(0, 16), SOUND_CLIPS[name], name);
    const etag = response.headers.get('etag');
    assert.ok(etag);
    assert.equal((await fetch(url, { headers: { 'If-None-Match': etag } })).status, 304, name);
  }
});

function param(value = 0) {
  return { value, events: [], setValueAtTime(v, t) { this.value = v; this.events.push(['set', v, t]); },
    linearRampToValueAtTime(v, t) { this.events.push(['linear', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.events.push(['exponential', v, t]); },
    setTargetAtTime(v, t, speed) { this.events.push(['target', v, t, speed]); }, cancelScheduledValues() {} };
}
function node() {
  return { outputs: [], connect(output) { this.outputs.push(output); return output; },
    disconnect() { this.outputs.length = 0; } };
}
function soundFixture(options = {}) {
  const contexts = [], fetches = [], decodes = [];
  class Audio {
    state = 'running';
    currentTime = 10;
    sampleRate = 8000;
    destination = node();
    sources = [];
    constructor() { contexts.push(this); }
    createGain() { return { ...node(), gain: param(1) }; }
    createStereoPanner() { return { ...node(), pan: param() }; }
    createBiquadFilter() { return { ...node(), frequency: param(), Q: param() }; }
    createDynamicsCompressor() {
      return this.limiter = { ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() };
    }
    createBuffer(channels, length, rate) {
      const frames = Array.from({ length: channels }, () => new Float32Array(length));
      return { duration: length / rate, getChannelData: index => frames[index] };
    }
    makeSource(kind) {
      const source = { ...node(), kind, frequency: param(), playbackRate: param(1), stops: [],
        start(...args) { this.started = args; }, stop(at) { this.stops.push(at); },
        end() { this.onended?.(); } };
      this.sources.push(source);
      return source;
    }
    createBufferSource() { return this.makeSource('buffer'); }
    createOscillator() { return this.makeSource('oscillator'); }
    async decodeAudioData(name) {
      decodes.push(name);
      if (options.failDecode?.(name)) throw new Error('invalid Vorbis');
      return { name, duration: .4 };
    }
    async suspend() { this.state = 'suspended'; }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
  }
  async function fetchAudio(url, { signal }) {
    const name = clipName(url);
    fetches.push({ name, signal });
    if (options.fetch) await options.fetch(name, signal);
    return { ok: true, arrayBuffer: async () => name };
  }
  return { Audio, fetchAudio, contexts, fetches, decodes };
}
const scheduled = source => [source.buffer?.name, Math.round((source.started[0] - 10.014) * 1000) / 1000,
  source.outputs[0]?.gain.value, source.playbackRate.value];
const names = rows => rows.map(row => row.buffer?.name);
const roomClips = [...TIER_1_CLIPS, ...TIER_2_CLIPS];

test('clip loader deduplicates, limits active work, cools down failures and aborts queued jobs', async () => {
  let clock = 123;
  const blocked = new Map();
  const f = soundFixture({ fetch: (name, signal) => new Promise((resolve, reject) => {
    blocked.set(name, resolve);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), failDecode: name => name === 'a_ui0' });
  const context = new f.Audio();
  const loader = createClipLoader({ fetchAudio: f.fetchAudio, concurrency: 2, now: () => clock });
  const ui = loader.load(context, 'a_ui0');
  assert.strictEqual(loader.load(context, 'a_ui0'), ui);
  const step = loader.load(context, 'a_step_wood0');
  const dash = loader.load(context, 'a_dash0');
  const sit = loader.load(context, 'a_sit0');
  assert.equal(f.fetches.length, 2);
  blocked.get('a_ui0')();
  assert.equal(await ui, null);
  assert.equal(await loader.load(context, 'a_ui0'), null);
  assert.deepEqual(f.fetches.map(row => row.name), ['a_ui0', 'a_step_wood0', 'a_dash0']);
  blocked.get('a_step_wood0')();
  assert.equal((await step).name, 'a_step_wood0');
  assert.equal((await loader.load(context, 'a_step_wood0')).name, 'a_step_wood0');
  clock += 20_000;
  const retry = loader.load(context, 'a_ui0');
  loader.clear();
  assert.deepEqual(await Promise.all([dash, sit, retry]), [null, null, null]);
  assert.ok(f.fetches.filter(({ name }) => ['a_sit0', 'a_dash0'].includes(name)).every(row => row.signal.aborted));
  assert.equal(loader.get('a_step_wood0'), undefined);
  assert.equal(await createClipLoader().load(context, 'a_ui0'), null);
});

test('the world preloads only the room, falls back once, and maps 49 effects with branch timing and cancellation', async t => {
  const f = soundFixture();
  const sound = createWorldSound({ ...f, random: () => .5 });
  t.after(sound.dispose);
  await sound.unlock();
  const context = f.contexts[0];
  assert.ok(sound.effect('dash'));
  const synth = context.sources.slice();
  assert.ok(synth.length && names(synth).every(name => !name));
  await until(() => f.decodes.length === roomClips.length, 'room samples did not decode');
  assert.deepEqual(f.fetches.slice(0, TIER_1_CLIPS.length).map(row => row.name), TIER_1_CLIPS);
  assert.equal(context.sources.length, synth.length, 'preload must not replay the first cue');
  assert.equal(context.limiter.threshold.value, -3);
  assert.equal(context.limiter.ratio.value, 16);
  const trigger = (name, details) => {
    const before = context.sources.length;
    assert.equal(sound.effect(name, details), true, name);
    return context.sources.slice(before);
  };
  assert.equal(effectNames.length, 49);
  for (const name of effectNames) {
    sound.stopCues();
    const rows = trigger(name);
    assert.ok(rows.length && rows.every(row => Boolean(row.buffer?.name)), name);
  }
  const cases = [
    ['footstep', {}, ['a_step_wood0']], ['footstep', { foot: 1 }, ['a_step_wood1']],
    ['footstep', { rug: true }, ['a_step_rug0']], ['footstep', { rug: true, foot: 3 }, ['a_step_rug1']],
    ['land', {}, ['a_stepland_wood0']], ['land', { rug: true }, ['a_stepland_rug0']],
    ['tease', {}, ['a_tease_normal']], ['tease', { upset: true, shoulder: true }, ['a_tease_warning']],
    ['tease', { shoulder: true }, ['a_tease_shoulder']],
    ['riceBite', { bite: 1 }, ['a_bite0']], ['riceBite', { bite: 2 }, ['a_bite1']], ['riceBite', { bite: 3 }, ['inst_harp']],
    ['show_windup', { action: 'slap_launch' }, ['a_whip0']], ['show_windup', {}, ['a_show_windup0']],
    ['slap_launch', {}, ['a_slap0', 'a_launch0', 'inst_spark']],
    ['comic_land', {}, ['a_land0', 'a_land1']], ['comic_land', { key: 0 }, ['a_land0']],
  ];
  for (const [name, options, expected] of cases) assert.deepEqual(names(trigger(name, options)), expected, name);
  sound.stopCues();
  for (let count = 0; count < 5; count++) {
    assert.deepEqual(trigger('tease')[0].playbackRate.value, 2 ** (count * .72 / 12));
  }
  assert.deepEqual(trigger('tietie').map(scheduled), [
    ['a_sleeve0', 0, .80, 1], ['a_embrace0', .73, .89, 1], ['inst_duet', .73, .72, 1],
  ]);
  assert.deepEqual(trigger('patBack').map(scheduled), [
    ['a_pat0', 0, .84, 1], ['a_pat1', .505, .84, 1], ['a_pat2', 1.035, .84, 1], ['inst_wood', 1.315, .72, 1],
  ]);
  const owner = {};
  const [loop] = trigger('bull_charge_loop', { owner });
  assert.equal(loop.loop, true);
  assert.deepEqual(loop.outputs[0].gain.events.map(([method, gain, at]) =>
    [method, gain, Math.round((at - loop.started[0]) * 1000)]),
  [['set', 0, 0], ['linear', .88, 22], ['set', .88, 4460], ['linear', 0, 4500]]);
  assert.equal(loop.stops.at(-1), loop.started[0] + 4.50);
  sound.stopOwner(owner);
  assert.equal(loop.stops.at(-1), context.currentTime + .018);
});

test('all voice actions, built-in signatures, aliases, custom profiles and four previews use samples', async t => {
  const f = soundFixture();
  const sound = createWorldSound(f);
  t.after(sound.dispose);
  await sound.unlock();
  await until(() => f.decodes.length === roomClips.length, 'room samples did not decode');
  const context = f.contexts[0];
  const capture = callback => {
    const before = context.sources.length;
    assert.ok(callback());
    return context.sources.slice(before);
  };
  const voice = options => capture(() => sound.voice({ pitchScale: 1.31 }, .8, options));
  assert.equal(voiceActions.length, 30);
  const variants = { contest: ['a_contest0'], inviteMusic: ['inst_invite_music', 'sig_gpt'],
    inviteGames: ['inst_invite_games', 'sig_gpt'], social: ['inst_social', 'sig_gpt'],
    idle: ['inst_idle'], maxPat: ['inst_spark', 'sig_gpt'] };
  for (const action of voiceActions) assert.deepEqual(names(voice({ action, identity: 'chatgpt' })), variants[action] ?? ['sig_gpt']);
  assert.deepEqual(voice({ action: 'inviteMusic', identity: 'chatgpt' }).map(scheduled),
    [['inst_invite_music', 0, .86, 1], ['sig_gpt', .24, .38, 1]]);
  const map = { deepseek: 'xiaofeiyu', chatgpt: 'gpt', xiaofeiyu: 'xiaofeiyu', gpt: 'gpt',
    openai: 'gpt', doubao: 'minimax', codex: 'gpt', antigravity: 'gemini' };
  for (const identity of new Set([...voiceIdentities, ...Object.keys(map)])) {
    assert.deepEqual(names(voice({ identity })), ['sig_' + (map[identity] ?? identity)]);
  }
  const custom = { identityKey: 'custom-companion', personality: 'shy' };
  const [source] = voice(custom);
  assert.match(source.buffer.name, /^sig_/);
  assert.ok(source.playbackRate.value >= .93 && source.playbackRate.value <= 1.08);
  assert.deepEqual(voice(custom).map(scheduled), [scheduled(source)]);
  const preview = { master: ['inst_preview_master'], music: ['inst_preview_music'],
    sfx: ['a_touch0', 'a_petbrush0'], voice: ['sig_xiaofeiyu'] };
  for (const [channel, namesForChannel] of Object.entries(preview)) {
    assert.deepEqual(names(capture(() => sound.preview(channel, .8))), namesForChannel);
  }
});

test('all six weather beds loop and stale, muted, suspended and disposed loads cannot start', async t => {
  const pending = new Map();
  const f = soundFixture({
    fetch: name => name.startsWith('weather_') ? new Promise(resolve => pending.set(name, resolve)) : undefined,
    failDecode: name => name === 'weather_storm',
  });
  const sound = createWorldSound(f);
  t.after(sound.dispose);
  await sound.unlock();
  await until(() => f.decodes.length === roomClips.length, 'room samples did not decode');
  const context = f.contexts[0];
  const sampled = () => context.sources.filter(row => row.buffer?.name?.startsWith('weather_'));
  const weather = name => name.slice('weather_'.length);
  for (const name of ['weather_clear', 'weather_cloudy', 'weather_rain', 'weather_snow', 'weather_meteor']) {
    sound.setAmbient(weather(name), .5);
    sound.setAmbient(weather(name), .6);
    pending.get(name)();
    await flush();
    const row = sampled().at(-1);
    assert.equal(row.buffer.name, name);
    assert.equal(row.loop, true);
    assert.deepEqual(row.outputs[0].gain.events.slice(0, 2), [['set', 0, 10], ['linear', .6 * .90, 10.15]]);
    const gain = row.outputs[0].gain;
    gain.cancelAndHoldAtTime = at => gain.events.push(['hold', at]);
    sound.setAmbient(weather(name), .4);
    assert.deepEqual(gain.events.slice(-2), [['hold', 10], ['linear', .4 * .90, 10.15]]);
  }
  sound.setAmbient('storm', .5);
  pending.get('weather_storm')();
  await flush();
  assert.ok(context.sources.filter(row => row.loop && !row.buffer.name).length >= 2, 'synthesized wind and thunder');
  assert.ok(!names(sampled()).includes('weather_storm'));

  const good = soundFixture({
    fetch: name => name.startsWith('weather_') ? new Promise(resolve => pending.set(name, resolve)) : undefined,
  });
  const race = createWorldSound(good);
  t.after(race.dispose);
  await race.unlock();
  const played = () => good.contexts[0].sources.filter(row => row.buffer?.name?.startsWith('weather_'));
  race.setAmbient('clear', .6);
  race.setAmbient('storm', .6);
  pending.get('weather_clear')();
  await flush();
  assert.deepEqual(played(), []);
  pending.get('weather_storm')();
  await flush();
  assert.deepEqual(names(played()), ['weather_storm']);
  race.setAmbient('cloudy', .6);
  race.setAmbient('cloudy', 0);
  pending.get('weather_cloudy')();
  await flush();
  assert.equal(played().length, 1);
  race.setAmbient('rain', .6);
  race.suspend();
  pending.get('weather_rain')();
  await flush();
  assert.equal(played().length, 1);
  await race.unlock();
  race.setAmbient('meteor', .6);
  race.dispose();
  assert.equal(good.fetches.find(row => row.name === 'weather_meteor').signal.aborted, true);
  pending.get('weather_meteor')();
  await flush();
  assert.equal(played().length, 1);
});

test('rhythm preloads four grades, caps six simultaneous hits and stays silent when disabled', async () => {
  const f = soundFixture();
  const scope = { onDispose() {}, getActivityEffectVolume: () => .8 };
  const disabled = createRhythmHitSound(scope, false, f.Audio, f);
  disabled.preload();
  disabled.play('perfect');
  disabled.dispose();
  assert.deepEqual(f.contexts, []);
  assert.deepEqual(f.fetches, []);
  const sound = createRhythmHitSound(scope, true, f.Audio, f);
  try {
    sound.preload();
    const context = f.contexts[0];
    sound.play('perfect');
    assert.equal(context.sources[0].kind, 'oscillator');
    await flush();
    assert.deepEqual(f.decodes.sort(), [...RHYTHM_CLIPS].sort());
    for (const name of RHYTHM_CLIPS) sound.play(name.slice('rhythm_'.length));
    assert.deepEqual(names(context.sources.slice(1)), RHYTHM_CLIPS);
    assert.ok(context.sources.slice(1).every(row => row.outputs[0].gain.value === .50 * .8));
    assert.equal(context.limiter.threshold.value, -3);
    sound.play('good');
    sound.play('good');
    assert.equal(sound.active, 6);
    sound.stop();
    assert.equal(sound.active, 0);
    assert.equal(context.state, 'suspended');
  } finally { sound.dispose(); }
  assert.equal(f.contexts[0].state, 'closed');
});

test('arena preloads eight effects, caps at twelve and closes after the outcome or disposal', async () => {
  const f = soundFixture();
  const scope = { onDispose() {}, getActivityEffectVolume: () => .8 };
  const sound = createArenaAudio(scope, f.Audio, f);
  try {
    sound.unlock();
    const context = f.contexts[0];
    sound.play('swing');
    assert.equal(context.sources[0].kind, 'oscillator');
    await flush();
    assert.deepEqual(f.decodes.sort(), [...ARENA_CLIPS].sort());
    for (const name of ARENA_CLIPS) sound.play(name.slice('arena_'.length));
    assert.deepEqual(names(context.sources.slice(1)), ARENA_CLIPS);
    assert.ok(context.sources.slice(1).every(row => row.outputs[0].gain.value === .86 * .8));
    assert.equal(context.limiter.threshold.value, -3);
    for (let i = 0; i < 5; i++) sound.play('hit');
    assert.equal(sound.active, 12);
    sound.finish('win');
    assert.equal(sound.active, 1);
    assert.equal(context.sources.at(-1).buffer.name, 'arena_win');
    context.sources.at(-1).end();
    assert.equal(context.state, 'closed');
  } finally { sound.dispose(); }

  const blocked = soundFixture({ fetch: (_name, signal) => new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  const pending = createArenaAudio(scope, blocked.Audio, blocked);
  pending.unlock();
  pending.dispose();
  assert.equal(blocked.fetches.length, 6);
  assert.ok(blocked.fetches.every(row => row.signal.aborted));
  assert.equal(blocked.contexts[0].state, 'closed');
});

test('show effects and signatures fire once at their visual beats and cancel with their owner', () => {
  function fixture(id, withFish = false) {
    const events = [], player = {}, actor = { resident: { id: withFish ? 'default_deepseek' : 'default_claude' } };
    const show = { id, start: 0, age: 0, cast: [player, actor] };
    const s = { player, companions: [actor], playShow: show, state: { mode: 'roam' }, isIntimacyBlocked: () => false,
      context: {
        effectSound: (name, options) => events.push([s.time, 'effect', name, options.owner, options.bite]),
        voice: (_actor, name, _category, _partner, _episode, options) => events.push([s.time, 'voice', name, options.owner]),
        stopSoundOwner: owner => events.push([s.time, 'stop', owner]),
      } };
    return { s, events, show, at(time) { s.time = time; stepPlay(s); } };
  }
  const voiceTimes = { chiikawa_pat_back: 2.12, chiikawa_step_practice: 3.12, chiikawa_pajama_dance: 3.31,
    kirby_air_bullet: 1.18, kirby_friend_train: 2.10 };
  for (const [id, voiceTime] of Object.entries(voiceTimes)) {
    const f = fixture(id);
    const [key,,, effect, cue] = shows[id];
    f.at(cue - .001);
    f.at(cue);
    f.at(voiceTime - .001);
    f.at(voiceTime);
    f.at(voiceTime);
    stopPlay(f.s);
    assert.deepEqual(f.events, [[cue, 'effect', effect, f.show, undefined],
      [voiceTime, 'voice', key, f.show], [voiceTime, 'stop', f.show]]);
  }
  for (const withFish of [false, true]) {
    const f = fixture('share_onigiri', withFish);
    for (const at of [.92, 2.20, 2.75, 2.80]) f.at(at);
    const expected = [[.92, 'effect', 'riceBite', f.show, 1], [2.20, 'effect', 'riceBite', f.show, 2]];
    if (withFish) expected.push([2.75, 'effect', 'riceBite', f.show, 3]);
    expected.push([withFish ? 2.75 : 2.20, 'voice', 'shareOnigiri', f.show]);
    assert.deepEqual(f.events, expected);
  }
});

test('tietie starts fabric at .20, voices at .94 and cancels pending layers on interruption', () => {
  const player = { x: 600, y: 700, facing: 1 };
  const actor = { x: 654, y: 700, facing: -1, height: 110 };
  const events = [], scene = Object.create(LivingRoomScene.prototype);
  Object.assign(scene, { player, companions: [actor], boxes: [], state: {}, time: 0,
    effects: { spawnInteraction() {}, clearInteractions() {} },
    context: { motion: true,
      effectSound: (name, options) => events.push([scene.time, name, options.owner]),
      voice: (_actor, _name, _category, _partner, _episode, options) => events.push([scene.time, 'voice', options.owner]),
      stopSoundOwner: owner => events.push([scene.time, 'stop', owner]),
    } });
  assert.ok(restoreEmbrace(scene, actor, { name: 'tietie', age: 0, left: 2.4, manual: true }));
  const owner = actor.intimacy;
  for (const time of [.199, .20, .50, .939, .94, .95]) {
    scene.time = time;
    scene.stepInteractionFeedback(actor);
  }
  cancelIntimacy(actor);
  assert.deepEqual(events, [[.20, 'tietie', owner], [.94, 'voice', owner], [.95, 'stop', owner]]);
});

test('Edge boots /world/ and decodes and plays representative production samples', {
  skip: !existsSync(edge), timeout: 40_000,
}, async t => {
  const hub = await hubFixture(t);
  const browser = await hub.edge();
  const failures = [], worldRequests = new Map();
  browser.listeners.addEventListener('Network.responseReceived', ({ detail: { response } }) => {
    if (response.status >= 400) failures.push([response.status, response.url]);
    if (response.url.includes('/world/audio/')) worldRequests.set(clipName(response.url), response.mimeType);
  });
  await browser.call('Network.enable');
  await browser.call('Page.navigate', { url: hub.origin + '/world/' });
  await browser.wait('document.querySelector("#world-canvas")?.dataset.ready === "true"');
  await browser.call('Page.bringToFront');
  const point = await browser.evaluate(`(() => {
    const rect = document.querySelector("#world-canvas").getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  })()`);
  await browser.call('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
  await browser.call('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
  await until(() => worldRequests.get('a_dash0') === 'audio/ogg' && worldRequests.get('sig_gpt') === 'audio/ogg',
    'The live world did not request its core samples');
  const { result, exceptionDetails } = await browser.call('Runtime.evaluate', {
    userGesture: true, awaitPromise: true, returnByValue: true,
    expression: '(' + (async () => {
      const [{ createWorldSound }, { createRhythmHitSound }, { createArenaAudio }, { WEATHER_CLIPS }] = await Promise.all([
        import('/world/engine/sound.js'), import('/world/rhythm/hit-sound.js'), import('/world/arena/audio.js'),
        import('/world/engine/sound-bank.js'),
      ]);
      const keys = new WeakMap(), buffers = new WeakMap(), decoded = new Map(), played = new Map();
      const fetchAudio = async (url, options) => {
        const response = await fetch(url, options);
        if (!response.ok || response.headers.get('Content-Type') !== 'audio/ogg') throw Error(url);
        return { ok: true, async arrayBuffer() {
          const bytes = await response.arrayBuffer();
          keys.set(bytes, new URL(url).pathname.split('/').pop().slice(0, -4));
          return bytes;
        } };
      };
      class Audio extends AudioContext {
        async decodeAudioData(bytes) {
          const key = keys.get(bytes);
          const buffer = await super.decodeAudioData(bytes);
          buffers.set(buffer, key);
          decoded.set(key, { duration: buffer.duration, channels: buffer.numberOfChannels });
          return buffer;
        }
        createBufferSource() {
          const source = super.createBufferSource();
          const start = source.start.bind(source);
          source.start = (...args) => {
            const key = buffers.get(source.buffer);
            if (key) played.set(key, { loop: source.loop, time: args[0] });
            return start(...args);
          };
          return source;
        }
      }
      const scope = { onDispose() {}, getActivityEffectVolume: () => .5 };
      const world = createWorldSound({ Audio, fetchAudio });
      const rhythm = createRhythmHitSound(scope, true, Audio, { fetchAudio });
      const arena = createArenaAudio(scope, Audio, { fetchAudio });
      const waitFor = async check => {
        for (let i = 0; i < 100; i++) {
          if (check()) return;
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        throw Error('Vorbis/playback timeout: ' + JSON.stringify([...played.keys()]));
      };
      try {
        await world.unlock();
        rhythm.preload();
        arena.unlock();
        world.setAmbient('rain', .5);
        const required = ['a_step_rug1', 'sig_gpt', 'inst_preview_master', 'weather_rain',
          'rhythm_perfect', 'arena_hit', 'a_slap0', 'a_launch0', 'inst_spark'];
        await waitFor(() => required.every(key => decoded.has(key)));
        world.effect('footstep', { rug: true, foot: 1 });
        world.voice({}, .5, { identity: 'chatgpt' });
        world.preview('master', .5);
        world.effect('slap_launch');
        rhythm.play('perfect');
        arena.play('hit');
        await waitFor(() => required.every(key => played.has(key)));
        for (const key of WEATHER_CLIPS) {
          if (key === 'weather_rain') continue;
          world.setAmbient(key.slice('weather_'.length), .5);
          await waitFor(() => played.has(key));
        }
        await waitFor(() => decoded.size === 117);
        return { decoded: [...decoded.keys()], played: [...played].map(([key, details]) =>
          ({ key, ...decoded.get(key), ...details })) };
      } finally {
        world.dispose();
        rhythm.dispose();
        arena.dispose();
      }
    }).toString() + ')()',
  });
  assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
  assert.deepEqual(result.value.decoded.sort(), Object.keys(SOUND_CLIPS).sort());
  assert.equal(result.value.played.length, 14);
  for (const row of result.value.played) {
    assert.ok(row.duration > 0, row.key);
    assert.equal(worldRequests.get(row.key), 'audio/ogg', row.key);
  }
  assert.deepEqual(result.value.played.filter(row => row.loop).map(({ key, channels }) => [key, channels]).sort(),
    WEATHER_CLIPS.map(key => [key, 2]));
  assert.deepEqual(failures, []);
  assert.deepEqual(browser.errors, []);
});
