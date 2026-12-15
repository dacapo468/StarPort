import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createEntity } from '../public/world/engine/entities.js';
import { moveActor } from '../public/world/engine/movement.js';
import { FLOOR } from '../public/world/engine/room-geometry.js';
import { createWorldSound, effectNames, voiceActions, voiceIdentities, voicePlan, voiceProfile } from '../public/world/engine/sound.js';
import { createAudioLease } from '../public/world/shell/audio-lease.js';

const keys = {
  master: 'starport-world-audio-volume', music: 'starport-world-audio-music',
  sfx: 'starport-world-audio-sfx', voice: 'starport-world-audio-voice',
};

function leaseFixture(t, { storage = new Map(), player, loadVoice } = {}) {
  const win = new EventTarget(), doc = new EventTarget(), channel = new EventTarget();
  const flags = {};
  let time = 50_000, focused = true;
  const calls = { weather: [], previews: [], effects: [], voices: [], music: 0, suspends: 0, disposes: 0 };
  doc.hasFocus = () => focused;
  channel.postMessage = () => {};
  channel.close = () => {};
  let duckListener;
  const sound = {
    onDuckChange(fn) { duckListener = fn; return () => { duckListener = null; }; },
    unlock() {}, stopAll() {},
    suspend() { calls.suspends++; },
    dispose() { calls.disposes++; },
    setAmbient(...args) { calls.weather.push(args); },
    preview(...args) { calls.previews.push(args); return true; },
    effect(name, { volume }) { calls.effects.push([name, volume]); return true; },
    voice(profile, volume) { calls.voices.push(volume); return true; },
  };
  if (loadVoice) {
    sound.voiceBuffer = loadVoice;
    sound.clip = (_buffer, volume) => { calls.recording = volume; return true; };
  }
  const lease = createAudioLease({
    sound, win, doc, state: () => flags, now: () => time, id: 'fixture',
    storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    locks: { request: async (name, { signal }, run) => { if (!signal.aborted) await run(); } },
    openChannel: () => channel, music: () => player ?? ({ refreshWorldMix() { calls.music++; } }),
  });
  t.after(() => lease.dispose());
  return {
    lease, storage, win, doc, flags, calls,
    duck(gain) { duckListener?.(gain); },
    elapse(ms) { time += ms; },
    focus(value) { focused = value; lease.sync(); },
    receiveSettings() { channel.dispatchEvent(new MessageEvent('message', { data: { type: 'settings' } })); },
  };
}

test('four independent levels compose with the master and follow storage and channel changes', t => {
  const f = leaseFixture(t);
  const { lease, calls, flags, storage } = f;
  assert.deepEqual([lease.settings.volume, lease.settings.musicVolume, lease.settings.sfxVolume, lease.settings.voiceVolume],
    [.7, .72, .85, .85]);
  lease.unlock();
  lease.setVolume(.5);
  lease.setMusicVolume(2);
  lease.setSfxVolume(.4);
  lease.setVoiceVolume(.2);
  assert.deepEqual([...storage], [[keys.master, '0.5'], [keys.music, '1'], [keys.sfx, '0.4'], [keys.voice, '0.2']]);
  assert.equal(calls.music, 2);
  assert.equal(lease.effect('pat', { source: 'user' }), true);
  assert.equal(lease.voice({}, 'interaction'), true);
  assert.deepEqual(calls.effects, [['pat', .2]]);
  assert.deepEqual(calls.voices, [.1]);
  flags.activity = flags.activitySfx = true;
  lease.sync();
  assert.equal(lease.activityVolume, .5);
  assert.equal(lease.activityEffectVolume, .2);
  storage.set(keys.music, '0');
  storage.set(keys.voice, '0.9');
  f.receiveSettings();
  assert.equal(lease.settings.voiceVolume, .9);
  assert.equal(lease.activityVolume, 0);
  assert.equal(lease.activityEffectVolume, .2);
  storage.set(keys.sfx, '-5');
  f.win.dispatchEvent(Object.assign(new Event('storage'), { key: keys.sfx }));
  assert.equal(lease.settings.sfxVolume, 0);
  assert.equal(lease.activityEffectVolume, null);
  assert.equal(lease.effect('pat', { source: 'user' }), false);
});

test('slider previews work in settings, are throttled and keep normal playback gated', t => {
  const f = leaseFixture(t);
  const { lease, calls, flags } = f;
  flags.overlay = true;
  lease.setVolume(.5);
  lease.setMusicVolume(.4);
  assert.equal(lease.previewChannel('music'), true);
  assert.deepEqual(calls.previews, [['music', .2]]);
  assert.equal(lease.effect('pat', { source: 'user' }), false);
  assert.equal(lease.voice({}, 'interaction'), false);
  assert.equal(lease.previewChannel('sfx'), false);
  lease.setVoiceVolume(.5);
  f.elapse(200);
  assert.equal(lease.previewChannel('voice'), true);
  assert.deepEqual(calls.previews.at(-1), ['voice', .25]);
  f.elapse(200);
  f.focus(false);
  assert.equal(lease.previewChannel('master'), false);
  f.focus(true);
  lease.setMuted(true);
  assert.equal(lease.previewChannel('master'), false);
  lease.setMuted(false);
  lease.setVolume(0);
  assert.equal(lease.previewChannel('sfx'), false);
  assert.equal(calls.previews.length, 2);
});

test('releasing a slider within the global throttle auditions its final level', async t => {
  const f = leaseFixture(t);
  f.flags.overlay = true;
  assert.equal(f.lease.previewChannel('sfx'), true);
  f.elapse(160);
  f.lease.setSfxVolume(.5);
  assert.equal(f.lease.previewChannel('sfx', { trailing: true }), false);
  f.elapse(40);
  await new Promise(resolve => setTimeout(resolve, 65));
  assert.deepEqual(f.calls.previews, [['sfx', .7 * .85], ['sfx', .35]]);
});

test('weather belongs to the sound effect bus and yields during activities and suspension', t => {
  const { lease, flags, calls, doc } = leaseFixture(t);
  lease.unlock();
  lease.setWeather('rain');
  assert.deepEqual(calls.weather.at(-1), ['rain', .7 * .85 * .65]);
  lease.setSfxVolume(.4);
  assert.deepEqual(calls.weather.at(-1), ['rain', .7 * .4 * .65]);
  flags.activity = true;
  lease.sync();
  assert.deepEqual(calls.weather.at(-1), ['rain', 0]);
  flags.activity = false;
  lease.setAmbiance('quiet');
  assert.deepEqual(calls.weather.at(-1), ['rain', 0]);
  lease.setAmbiance('lively');
  lease.setWeather('storm');
  assert.deepEqual(calls.weather.at(-1), ['storm', .7 * .4 * .92]);
  lease.suspend();
  assert.deepEqual(calls.weather.at(-1), ['storm', 0]);
  assert.equal(calls.suspends, 1);
  lease.setHostSuspended(false);
  assert.deepEqual(calls.weather.at(-1), ['storm', .7 * .4 * .92]);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(calls.weather.at(-1), ['storm', 0]);
  assert.equal(calls.suspends, 2);
});

test('quiet manual voice applies the same gain to recordings and synth fallback', async t => {
  let buffer = { duration: .12 };
  const { lease, calls } = leaseFixture(t, { loadVoice: async () => buffer });
  lease.unlock();
  lease.setAmbiance('quiet');
  const options = { action: 'tietie' };
  assert.equal(lease.voice({}, 'interaction', options), true);
  lease.voice({}, 'interaction', { ...options, url: '/voice.ogg' });
  await Promise.resolve();
  assert.equal(calls.recording, .7 * .85 * .35);
  buffer = null;
  lease.voice({}, 'interaction', { ...options, url: '/missing.ogg' });
  await Promise.resolve();
  assert.deepEqual(calls.voices, [calls.recording, calls.recording]);
});

function audioFixture(options) {
  let context;
  const node = () => ({
    connections: [],
    connect(target) { this.connections.push(target); },
    disconnect() { this.connections.length = 0; },
  });
  const param = () => ({
    events: [],
    get steps() { return this.events.map(event => event.value); },
    set value(value) { assert.ok(Number.isFinite(value)); this.current = value; },
    get value() { return this.current; },
    record(type, value, at, duration = 0) {
      assert.ok(Number.isFinite(value) && Number.isFinite(at) && at >= 0);
      assert.ok(Number.isFinite(duration) && duration >= 0);
      for (const event of this.events) {
        if (event.type === 'curve') assert.ok(at < event.at || at >= event.at + event.duration);
        if (type === 'curve') assert.ok(event.at < at || event.at >= at + duration);
      }
      this.events.push({ type, value, at, duration });
    },
    setValueAtTime(value, at) { this.record('set', value, at); },
    linearRampToValueAtTime(value, at) { this.record('linear', value, at); },
    cancelScheduledValues(at) { this.events = this.events.filter(event => event.at < at); },
    exponentialRampToValueAtTime(value, at) { assert.ok(value > 0); this.record('exponential', value, at); },
    setTargetAtTime(value, at, speed) { assert.ok(Number.isFinite(speed) && speed >= 0); this.record('target', value, at); },
    setValueCurveAtTime(values, at, duration) {
      assert.ok(values.length >= 2 && values.every(Number.isFinite) && duration > 0);
      this.record('curve', values[0], at, duration);
    },
  });
  class Audio {
    state = 'running';
    sampleRate = 8000;
    currentTime = 10;
    destination = node();
    gains = [];
    sources = [];
    buffers = [];
    constructor() { context = this; }
    createGain() {
      const gain = { ...node(), gain: param() };
      this.gains.push(gain);
      return gain;
    }
    createDynamicsCompressor() {
      return this.compressor = { ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() };
    }
    filters = [];
    createBiquadFilter() {
      const filter = { ...node(), frequency: param(), Q: param(), gain: param() };
      this.filters.push(filter);
      return filter;
    }
    spatial = [];
    createStereoPanner() {
      const panner = { ...node(), pan: param() };
      this.spatial.push(panner);
      return panner;
    }
    createConvolver() {
      const reverb = node();
      this.spatial.push(reverb);
      return reverb;
    }
    waves = new Set();
    createPeriodicWave(real, imag) {
      assert.equal(real.length, imag.length);
      assert.ok(real.length >= 2 && real.every(Number.isFinite) && imag.every(Number.isFinite));
      const harmonics = real.map((v, i) => Math.hypot(v, imag[i])).slice(1);
      assert.ok(harmonics.every((value, i) => value > 0 && (!i || value < harmonics[i - 1])));
      const octaveLoss = 20 * Math.log10(harmonics[0] / harmonics[1]);
      assert.ok(octaveLoss >= 9 && octaveLoss <= 12, 'soft vocal rolloff per octave');
      const wave = { harmonics };
      this.waves.add(wave);
      return wave;
    }
    createOscillator() {
      const source = this.createBufferSource();
      source.setPeriodicWave = wave => { assert.ok(this.waves.has(wave)); source.wave = wave; };
      return source;
    }
    createBufferSource() {
      const source = { ...node(), frequency: param(), stops: [], start(at, offset, duration) { assert.ok(!this.started && Number.isFinite(at ?? 0)); this.started = true; this.startedAt = at; this.slice = [offset, duration]; }, stop(at) { this.stops.push(at); } };
      this.sources.push(source);
      return source;
    }
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      const buffer = { duration: length / rate, getChannelData: () => data };
      this.buffers.push(buffer);
      return buffer;
    }
    async suspend() { this.state = 'suspended'; }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
  }
  return { sound: createWorldSound({ Audio, random: () => .5, ...options }), get context() { return context; } };
}

test('separate source buses reach the safety compressor and suspend cleans every source', async t => {
  const f = audioFixture();
  t.after(() => f.sound.dispose());
  await f.sound.unlock();
  const ctx = f.context;
  assert.deepEqual(ctx.gains[0].connections, [ctx.compressor]);
  assert.equal(ctx.compressor.threshold.value, -3);
  assert.ok(ctx.gains.slice(1, 4).every(bus => bus.connections[0] === ctx.gains[0]));
  const sound = f.sound;
  assert.equal(sound.effect('footstep', { pan: .2 }), true);
  const [osc] = ctx.sources;
  const slice = ctx.sources.find(source => source.buffer);
  assert.equal(osc.startedAt, 10.014);
  assert.ok(slice.buffer.duration >= 2);
  assert.equal(slice.loop, undefined);
  assert.ok(slice.slice[0] > 0 && slice.slice[0] + slice.slice[1] < slice.buffer.duration);
  assert.equal(sound.voice(voiceProfile('Gemini'), 1), true);
  assert.equal(sound.clip({ duration: .4 }, 1), true);
  assert.equal(sound.preview('sfx', .5), true);
  assert.equal(sound.effect('dizzy_stars'), true);

  sound.setAmbient('clear', .3);
  const wind = ctx.sources.at(-1), bed = wind.buffer;
  const windGain = ctx.gains.at(-1);
  const calm = windGain.gain.steps.at(-1);
  sound.setAmbient('rain', .3);
  assert.equal(ctx.sources.at(-1), wind);
  assert.ok(windGain.gain.steps.at(-1) > calm);
  sound.setAmbient('storm', .3);
  const thunder = ctx.sources.at(-1);
  assert.notEqual(thunder, wind);
  assert.equal(thunder.buffer.duration, 37);
  sound.setAmbient('snow', .3);
  assert.ok(thunder.stops.at(-1) > ctx.currentTime);
  sound.suspend();
  assert.equal(ctx.state, 'suspended');
  assert.ok([...ctx.sources, ...ctx.filters, ...ctx.spatial, ...ctx.gains.slice(5)].every(node => !node.connections.length));
  assert.equal(sound.voicePlaying, false);
  await sound.unlock();
  sound.setAmbient('meteor', .3);
  assert.equal(ctx.sources.at(-1).buffer, bed);
  sound.dispose();
  assert.equal(ctx.state, 'closed');
  assert.ok([...ctx.sources, ...ctx.filters, ...ctx.spatial, ...ctx.gains.slice(5)].every(node => !node.connections.length));
  assert.deepEqual(ctx.compressor.connections, []);
});

test('voicePlan distinguishes partners, action contours, bond tiers and plugin profiles', () => {
  const plan = (identity, action = 'greet', level = 1) => voicePlan(identity, action, level);
  const voices = voiceIdentities.map(identity => plan(identity));
  assert.equal(voices.length, 10);
  assert.equal(new Set(voices.map(voice => JSON.stringify(voice.syllables.map(row => row.formants)))).size, 10);
  for (const identity of voiceIdentities) for (const action of voiceActions) for (const level of [1, 2, 3, 4, 5]) {
    const notes = plan(identity, action, level).syllables;
    notes.forEach((note, i) => {
      assert.ok(note.hz > 0 && note.hz <= 1050 && note.endHz <= 1050);
      const peak = Math.max(...note.curve.map(([, hz]) => hz));
      assert.ok(peak <= 1050 && note.curve.length >= 3);
      const [first, second] = note.formants;
      first.forEach((hz, end) => {
        assert.ok(hz >= 1.15 * peak);
        assert.ok(second[end] >= hz + 480);
      });
      if (i) assert.ok(note.at - notes[i - 1].at - notes[i - 1].duration >= .012 - 1e-9, identity + '/' + action);
    });
  }
  for (const value of [0, -1, NaN, Infinity, 1e20, .0001]) {
    const { syllables } = voicePlan('kimi', 'levelUp', 5, { profile: { pitchScale: value, cadence: value } });
    assert.ok(syllables.every(n => n.hz > 0 && n.endHz <= 1050 && n.duration > 0 && Number.isFinite(n.at)));
  }
  for (const [alias, identity] of Object.entries({ xiaofeiyu: 'deepseek', gpt: 'chatgpt', openai: 'chatgpt',
    doubao: 'minimax', codex: 'chatgpt', antigravity: 'gemini' })) {
    assert.deepEqual(plan(alias), plan(identity));
  }
  assert.notDeepEqual(plan('visitor.alpha'), plan('visitor.beta'));
  assert.deepEqual([1, 2, 3, 4, 5].map(level => plan('kimi', 'tietie', level).syllables.length), [2, 3, 3, 4, 4]);
  for (const action of ['pat', 'tietie']) assert.notDeepEqual(plan('kimi', action, 4), plan('kimi', action, 5));
  assert.equal(voiceActions.length, 30);
  for (const identity of voiceIdentities) {
    for (const level of [1, 2, 3, 4, 5]) {
      const plans = voiceActions.map(action => JSON.stringify(plan(identity, action, level).syllables));
      assert.equal(new Set(plans).size, voiceActions.length, identity + ' level ' + level);
    }
    for (const action of voiceActions) {
      const tiers = [1, 2, 3, 4, 5].map(level => JSON.stringify(plan(identity, action, level).syllables));
      assert.equal(new Set(tiers).size, 5, identity + '/' + action);
    }
  }
  assert.ok(voicePlan('kimi', 'greet', 3, { profile: { pitchScale: .7 } }).syllables[0].hz <
    plan('kimi', 'greet', 3).syllables[0].hz);
});

test('invalid level and tease pitch still schedule complete playable cues', t => {
  const f = audioFixture();
  t.after(() => f.sound.dispose());
  f.sound.unlock();
  for (const value of [NaN, Infinity, -Infinity]) {
    const plan = voicePlan('deepseek', 'greet', value);
    assert.ok(Number.isFinite(plan.duration) && plan.duration > 0);
    assert.ok(plan.syllables.length >= 2 && plan.syllables.length <= 4);
    assert.ok(f.sound.voice({}, 1, { identity: 'deepseek', level: value }));
    assert.ok(f.sound.effect('tease', { pitch: value }));
  }
});

test('the highest plugin register keeps the pitch contours of rising gestures distinct', () => {
  const tail = (action, pitchScale) => voicePlan('minimax', action, 5, { profile: { pitchScale } }).syllables.at(-1);
  const lifted = tail('levelUp', 1.6);
  assert.ok(lifted.hz > tail('maxPat', 1.6).hz, 'the larger final leap still reaches a higher pitch');
  assert.ok(lifted.hz > tail('levelUp', 1.5).hz, 'raising the register still changes the highest note');
  assert.ok(lifted.endHz > lifted.hz && lifted.endHz <= 1050);
});

test('a delayed voiced carrier gates the warm core and both moving formants before the split', t => {
  const f = audioFixture();
  const { sound } = f;
  t.after(() => sound.dispose());
  sound.unlock();
  assert.equal(sound.voice(voiceProfile('claude'), 1, { identity: 'claude', level: 5, delay: .09 }), true);
  const ctx = f.context;
  const [osc] = ctx.sources;
  assert.ok(Math.abs(osc.startedAt - 10.104) < 1e-9);
  const harmonics = osc.wave.harmonics;
  assert.ok(harmonics.length >= 8 && harmonics.length <= 10);
  const [gate] = osc.connections;
  assert.equal(gate.gain.events[0].value, 0);
  const branches = gate.connections;
  assert.deepEqual(branches.map(branch => branch.type).sort(), ['bandpass', 'bandpass', 'lowpass']);
  const sums = branches.map(branch => branch.connections[0].connections[0]);
  assert.ok(sums.every(sum => sum === sums[0] && sum.type === 'lowpass'));
  const bands = branches.filter(node => node.type === 'bandpass');
  assert.ok(bands.every(band => band.frequency.steps.length >= 4));
  sound.cancelVoice();
  assert.ok(osc.stops.at(-1) < osc.startedAt);
  assert.ok(osc.connections.length);
  assert.ok(ctx.gains.some(node => node.gain.events.some(({ type, value, at }) => type === 'linear' && value === 0 && at === 10.018)));
});


test('effect sweeps, synthesized syllables and recordings anchor their ramps without gain jumps', t => {
  const check = (play, voiceOnsets) => {
    const f = audioFixture();
    t.after(() => f.sound.dispose());
    f.sound.unlock();
    assert.equal(play(f.sound), true);
    const { sources, filters, gains } = f.context;
    const parameters = [...sources.map(node => node.frequency), ...filters.map(node => node.frequency),
      ...gains.map(node => node.gain)];
    for (const param of parameters) {
      for (const [i, event] of param.events.entries()) {
        if (event.type !== 'linear' && event.type !== 'exponential') continue;
        assert.ok(param.events[i - 1]?.at <= event.at, JSON.stringify(param.events));
        assert.equal(param.events[0].type, 'set');
      }
    }
    for (const source of sources) {
      if (source.frequency.events.length) assert.equal(source.frequency.events[0].at, source.startedAt);
      const queue = [...source.connections], seen = new Set();
      let enveloped = false;
      while (queue.length) {
        const node = queue.shift();
        if (seen.has(node)) continue;
        seen.add(node);
        if (node.frequency?.events.length) assert.equal(node.frequency.events[0].at, source.startedAt);
        // A fixed branch mix can be set once. Any later gain re-anchor must occur at silence.
        const gainEvents = node.gain?.events ?? [];
        for (let i = 1; i < gainEvents.length; i++) {
          if (gainEvents[i].type !== 'set') continue;
          assert.equal(gainEvents[i].value, 0, 'a step inside the signal envelope would click');
          assert.equal(gainEvents[i - 1].value, 0, 'gain must reach silence before re-anchoring');
          assert.ok(gainEvents[i - 1].at < gainEvents[i].at);
        }
        if (gainEvents.some(event => event.type !== 'set')) {
          enveloped = true;
          assert.equal(gainEvents[0].type, 'set');
          assert.equal(gainEvents[0].at, source.startedAt);
          assert.equal(gainEvents[0].value, 0);
        }
        queue.push(...(node.connections ?? []));
      }
      assert.ok(enveloped, 'every source reaches a scheduled amplitude or modulation envelope');
    }
    if (voiceOnsets) {
      const osc = sources[0];
      const starts = osc.frequency.events.filter(event => event.type === 'set').map(event => event.at);
      assert.deepEqual(starts, voiceOnsets.map(at => osc.startedAt + at));
      assert.ok(osc.frequency.events.every(e => e.type === 'set' || e.type === 'exponential' || e.type === 'linear'));
      assert.equal(osc.frequency.events.length, starts.length * 4);
      const bands = filters.filter(node => node.type === 'bandpass' && node.frequency.events.filter(event => event.type === 'set').length === starts.length);
      assert.equal(bands.length, 2);
      for (const band of bands) {
        assert.deepEqual(band.frequency.events.filter(event => event.type === 'set').map(event => event.at), starts);
      }
    }
  };
  assert.equal(effectNames.length, 49);
  for (const name of effectNames) check(sound => sound.effect(name, { delay: .23 }));
  for (const identity of voiceIdentities) {
    const profile = voiceProfile(identity);
    const options = { identity, action: 'greet', level: 5, delay: .17 };
    check(sound => sound.voice(profile, 1, options),
      voicePlan(identity, 'greet', 5, { profile }).syllables.map(row => row.at));
  }
  check(sound => sound.clip({ duration: .62 }, 1, { delay: .11 }));
});

test('a retired source that fails to stop is disconnected by the fallback or device cleanup', t => {
  const timers = new Map();
  const f = audioFixture({
    setTimer(fn, delay) {
      const token = Symbol();
      timers.set(token, { fn, delay });
      return token;
    },
    clearTimer(token) { timers.delete(token); },
  });
  t.after(() => f.sound.dispose());
  f.sound.unlock();
  for (const cleanup of ['fallback', 'suspend', 'dispose']) {
    const from = f.context.sources.length;
    assert.equal(f.sound.effect('bull_charge_rush', { owner: cleanup, delay: .08 }), true);
    const sources = f.context.sources.slice(from);
    for (const source of sources) source.stop = () => { throw new Error('second stop failed'); };
    f.sound.stopOwner(cleanup);
    assert.ok(sources.every(source => source.connections.length));
    assert.equal(timers.size, 1);
    const [{ fn, delay }] = timers.values();
    assert.ok(delay > 18);
    if (cleanup === 'fallback') fn();
    else f.sound[cleanup]();
    assert.ok(sources.every(source => !source.connections.length && source.onended === null));
    assert.equal(timers.size, 0);
    if (cleanup === 'suspend') f.sound.unlock();
  }
});

test('steps follow rig stance crossings and stay silent during blocked gait animation', () => {
  const actor = createEntity({ id: 'player', x: 420, y: 620, radius: 18 });
  const phases = [];
  const dust = (row, landing) => { assert.equal(landing, false); phases.push(row.walkPhase); };
  const dt = 1 / 60;
  const advance = (options = {}) => moveActor(actor, { x: 1, y: 0 }, 180, dt, FLOOR, [],
    { manual: true, dust, ...options });
  actor.walkPhase = Math.PI * .98;
  advance({ push: () => actor });
  assert.ok(actor.walkPhase > Math.PI);
  assert.deepEqual(phases, []);
  for (let i = 0; i < 52; i++) {
    const before = Math.floor(actor.walkPhase / Math.PI);
    const length = phases.length;
    assert.ok(advance().moved > .01);
    const after = Math.floor(actor.walkPhase / Math.PI);
    assert.equal(phases.length - length, after - before);
  }
  assert.ok(phases.length >= 2);
});

test('debug audition labels are readable UTF-8', () => {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(
    readFileSync(new URL('../public/world/shell/debug-console.js', import.meta.url)));
  const audition = source.slice(source.indexOf('  const audition ='), source.indexOf('  const actors ='));
  for (const label of ['音效试听', '音效', '伙伴', '动作', '亲密度', '试听', '连点 ×4', '试听拟声']) {
    assert.ok(audition.includes("'" + label + "'"), label);
  }
  assert.doesNotMatch(audition, /['"]\?{2,}|\uFFFD/);
});

test('polyphony preserves tails, and global priority preserves a heavy impact amid footsteps', t => {
  const f = audioFixture();
  const { sound } = f;
  t.after(() => sound.dispose());
  sound.unlock();
  const ctx = f.context;
  sound.effect('pat');
  const first = ctx.sources.slice();
  const initialStop = first[0].stops[0];
  assert.equal(sound.effect('pat'), true);
  assert.equal(sound.effect('pat'), true);
  assert.equal(first[0].stops.at(-1), initialStop);
  assert.equal(sound.effect('pat'), true);
  assert.equal(first[0].stops.at(-1), 10.018);
  assert.ok(first.every(source => source.connections.length));
  for (const source of first) source.onended();
  assert.ok(first.every(source => !source.connections.length));
  sound.stopCues();
  const before = ctx.sources.length;
  sound.effect('bull_charge_impact');
  const impact = ctx.sources.slice(before);
  for (const cue of ['pat', 'tease', 'sit', 'ui', 'highFive', 'nudge', 'dash', 'land', 'skid']) sound.effect(cue);
  assert.equal(sound.effect('footstep'), false);
  assert.equal(sound.effect('chase_bonk'), true);
  assert.ok(impact.every(source => source.stops.length === 1));
});

test('short cues and slider preview use the calibrated envelope, and only impacts duck music', t => {
  const f = audioFixture();
  const { sound } = f;
  t.after(() => sound.dispose());
  sound.unlock();
  const { context } = f;
  const duck = [];
  sound.onDuckChange(gain => duck.push(gain));
  const amplitude = start => {
    const filter = context.sources[start].connections[0];
    return Math.max(...filter.connections[0].gain.steps);
  };
  assert.ok(sound.effect('pat'));
  const pat = amplitude(0);
  assert.ok(pat >= .4);
  const preview = context.sources.length;
  assert.ok(sound.preview('sfx', .85));
  assert.equal(amplitude(preview), pat);
  assert.deepEqual(duck, []);
  assert.ok(sound.effect('slap_launch'));
  assert.ok(sound.effect('bonk_flatten'));
  assert.deepEqual(duck, [.50]);
});

test('pat preview matches first contact and leaves the next real combo and bell gain intact', t => {
  function fixture() {
    const f = audioFixture();
    t.after(() => f.sound.dispose());
    f.sound.unlock();
    return f;
  }
  function schedule(f, preview) {
    const ctx = f.context, sourceStart = ctx.sources.length, filterStart = ctx.filters.length, gainStart = ctx.gains.length;
    assert.ok(preview ? f.sound.preview('sfx', 1) : f.sound.effect('pat'));
    return {
      notes: ctx.sources.slice(sourceStart).map(n => [!!n.buffer, n.frequency.events, n.startedAt, n.stops[0]]),
      filters: ctx.filters.slice(filterStart).map(n => [n.type, n.frequency.value, n.frequency.events]),
      gains: ctx.gains.slice(gainStart).map(n => n.gain.events),
    };
  }
  const reference = fixture(), audition = fixture();
  const first = schedule(reference, false);
  assert.deepEqual(schedule(audition, true), first);
  assert.deepEqual(schedule(audition, false), first);
  assert.deepEqual(schedule(audition, false), schedule(reference, false));
});

test('repeating touches cycle five tuned bell pitches independently of body variation', t => {
  for (const cue of ['pat', 'tease']) {
    function run(random) {
      const fixture = audioFixture({ random });
      t.after(() => fixture.sound.dispose());
      fixture.sound.unlock();
      const notes = [], levels = [];
      for (let hit = 0; hit < 6; hit++) {
        const { context: ctx } = fixture, first = ctx.sources.length;
        ctx.currentTime += .15;
        assert.ok(fixture.sound.effect(cue));
        const layer = ctx.sources.slice(first).find(source => {
          const filter = source.connections[0];
          return filter?.type === 'lowpass' && filter.frequency.value >= 7000 && filter.frequency.value <= 8000;
        });
        assert.ok(layer);
        notes.push(layer.frequency.steps[0]);
        levels.push(Math.max(...layer.connections[0].connections[0].gain.steps));
      }
      assert.ok(levels[4] < levels[0]);
      assert.equal(new Set(notes.slice(0, 5)).size, 5);
      assert.equal(notes[5], notes[0]);
      return notes;
    }
    assert.deepEqual(run(() => .21), run(() => .83));
  }
});

test('owner fade targets its own sources and duck hold recomputes instead of blindly restoring music', t => {
  const scheduled = new Map();
  let nextId = 0;
  const f = audioFixture({ setTimer(fn, ms) { if (ms === 200) scheduled.set(++nextId, fn); return nextId; },
    clearTimer: id => scheduled.delete(id) });
  const flush = () => {
    assert.equal(scheduled.size, 1);
    const [[id, fn]] = scheduled;
    scheduled.delete(id);
    fn();
  };
  const { sound } = f;
  t.after(() => sound.dispose());
  sound.unlock();
  const duck = [], ctx = f.context;
  sound.onDuckChange(gain => duck.push(gain));
  const show = {};
  assert.equal(sound.effect('bull_charge_rush', { owner: show }), true);
  const rush = ctx.sources.slice();
  assert.equal(sound.effect('pat'), true);
  assert.equal(sound.effect('footstep'), true);
  assert.deepEqual(duck, []);
  sound.stopOwner(show);
  assert.ok(rush.every(source => source.stops.at(-1) === 10.018 && source.connections.length));
  assert.ok(ctx.sources.slice(rush.length).every(source => source.stops.length === 1));
  const index = ctx.sources.length;
  sound.effect('bull_charge_impact');
  assert.deepEqual(duck, [.61]);
  const impact = ctx.sources.slice(index);
  sound.voice(voiceProfile('claude'), 1);
  for (const source of impact) source.onended();
  assert.deepEqual(duck, [.61]);
  flush();
  assert.deepEqual(duck, [.61, .78]);
  sound.cancelVoice();
  assert.equal(scheduled.size, 1);
  sound.stopCues();
  assert.equal(scheduled.size, 0);
  assert.deepEqual(duck, [.61, .78, 1]);
});

test('room ducking is released on invalidation, mute, focus loss, suspend, pagehide and disposal', t => {
  const calls = [], player = { _core: { setDucking(gain, id) { calls.push([gain, id]); return true; } } };
  const f = leaseFixture(t, { player });
  f.lease.unlock();
  const check = action => {
    f.duck(.6);
    assert.deepEqual(calls.at(-1), [.6, 'fixture']);
    action();
    assert.deepEqual(calls.at(-1), [1, 'fixture']);
  };
  check(() => f.lease.invalidatePlayback());
  check(() => f.lease.setMuted(true));
  f.lease.setMuted(false);
  check(() => f.focus(false));
  f.focus(true);
  check(() => f.lease.suspend());
  f.lease.setHostSuspended(false);
  check(() => f.win.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true })));
  f.win.dispatchEvent(new Event('pageshow'));
  check(() => f.lease.dispose());
});
