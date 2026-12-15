import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isOfficialRhythmChart, loadOfficialChart, MAX_CHART_BYTES, parseRhythmChart,
  RHYTHM_TRACK_ID } from '../public/world/rhythm/chart.js';
import { createRhythmJudge, timingGrade } from '../public/world/rhythm/judge.js';
import { createRhythmClock } from '../public/world/rhythm/clock.js';
import { createRhythmSession } from '../public/world/rhythm/session.js';
import { rhythmCompanionLine } from '../public/world/rhythm/companion.js';
import { defaultRhythmSettings, loadRhythmSettings, rebindRhythmKey, rhythmInputLanes,
  rhythmLaneColumn, rhythmLaneColumns, rhythmLaneLayout, rhythmSettingsKey,
  saveRhythmSettings, validateRhythmSettings } from '../public/world/rhythm/preferences.js';
import { createRhythmHitSound } from '../public/world/rhythm/hit-sound.js';
import { createRhythmScene } from '../public/world/scenes/rhythm.js';

const officialText = readFileSync(new URL('../public/world/rhythm/sunlit-starport-home.json', import.meta.url), 'utf8');
const official6Text = readFileSync(new URL('../public/world/rhythm/sunlit-starport-home-6k.json', import.meta.url), 'utf8');
const chartData = overrides => ({ schemaVersion: 1, id: 'practice', title: '练习', trackId: RHYTHM_TRACK_ID,
  startSec: 0, durationMs: 4800, bpm: 100, beatOffsetMs: 10, tailFadeMs: 400,
  sections: [{ timeMs: 0, mood: 'calm' }, { timeMs: 2400, mood: 'climax' }],
  notes: [{ lane: 0, timeMs: 600 }, { lane: 3, timeMs: 600 }, { lane: 1, timeMs: 1200, holdMs: 1000 }],
  ...overrides });
const chartOf = overrides => parseRhythmChart(JSON.stringify(chartData(overrides)));

test('official and independent external chart parse, while an uploaded official copy stays external', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(officialText));
  const official = await loadOfficialChart();
  assert.equal(official.notes.length, 124);
  assert.equal(official.laneCount, 4);
  assert.equal(official.durationMs, 68900);
  assert.ok(official.notes.some(note => note.holdMs));
  assert.ok(official.sections.some(section => section.mood === 'climax'));
  assert.ok(isOfficialRhythmChart(official));
  assert.equal(isOfficialRhythmChart(parseRhythmChart(officialText)), false);
  assert.equal(chartOf().notes.length, 3);
  assert.ok(Object.isFrozen(official.notes[0]));
});

test('official 6K uses all six lanes on the original soundtrack and gives uploaded copies no provenance', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url.pathname, /sunlit-starport-home-6k\.json$/);
    return new Response(official6Text);
  });
  const official = await loadOfficialChart(undefined, 6);
  const original = parseRhythmChart(officialText);
  assert.equal(official.id, 'sunlit-starport-home-6k');
  assert.equal(official.laneCount, 6);
  assert.equal(official.notes.length, 138);
  for (const key of ['trackId', 'durationMs', 'bpm', 'beatOffsetMs', 'sections']) assert.deepEqual(official[key], original[key]);
  assert.deepEqual([...new Set(official.notes.map(note => note.lane))].sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal(official.notes.filter(note => note.holdMs).length, 8);
  assert.ok(official.notes.some((note, index) => note.timeMs === official.notes[index + 1]?.timeMs));
  assert.equal(isOfficialRhythmChart(official), true);
  assert.equal(isOfficialRhythmChart(parseRhythmChart(official6Text)), false);
  assert.throws(() => chartOf({ laneCount: 5 }), /谱面格式/);
  assert.throws(() => chartOf({ laneCount: 6, notes: [{ lane: 6, timeMs: 500 }] }), /谱面格式/);
  assert.throws(() => chartOf({ laneCount: 6, notes: [
    { lane: 5, timeMs: 600, holdMs: 1000 }, { lane: 5, timeMs: 1700 },
  ] }), /谱面格式/);
  const judge = createRhythmJudge(chartOf({ laneCount: 6, notes: [{ lane: 5, timeMs: 600, holdMs: 300 }] }));
  assert.equal(judge.press(5, 'KeyL', 590), 'perfect');
  assert.equal(judge.press(5, 'KeyL', 595), undefined);
  judge.advance(900);
  assert.equal(judge.stats.notesHit, 1);
  assert.equal(judge.press(4, 'KeyK', 900), 'empty');
});

test('4K and 6K settings persist independently, swap conflicts and reject reserved keys', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const four = loadRhythmSettings(4, storage);
  const six = loadRhythmSettings(6, storage);
  assert.deepEqual(four.keys, ['KeyD', 'KeyF', 'KeyJ', 'KeyK']);
  assert.deepEqual(six.keys, ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL']);
  assert.equal(rhythmInputLanes(four.keys).get('ArrowLeft'), 0);
  four.keys = rebindRhythmKey(four.keys, 3, 'KeyD');
  assert.deepEqual(four.keys, ['KeyK', 'KeyF', 'KeyJ', 'KeyD']);
  assert.equal(rhythmInputLanes(four.keys).get('ArrowLeft'), undefined);
  for (const code of ['Escape', 'Tab', 'AltLeft', 'MetaRight', 'Enter', 'F11']) {
    assert.equal(rebindRhythmKey(four.keys, 1, code), four.keys);
  }
  four.hitSound = false;
  saveRhythmSettings(4, four, storage);
  assert.deepEqual(loadRhythmSettings(6, storage), six);
  six.split = { enabled: true, after: 1, width: 'large' };
  saveRhythmSettings(6, six, storage);
  assert.deepEqual(loadRhythmSettings(4, storage), four);
  assert.deepEqual(loadRhythmSettings(6, storage), six);
  assert.deepEqual([...data.keys()], [rhythmSettingsKey(4), rhythmSettingsKey(6)]);
});

test('split dimensions and touch targets stay aligned at every legal boundary and width', () => {
  for (const laneCount of [4, 6]) {
    const fallback = defaultRhythmSettings(laneCount);
    assert.deepEqual(validateRhythmSettings(laneCount, { split: { after: laneCount, width: 'wider' } }), fallback);
    for (let after = 1; after < laneCount; after++) {
      for (const [width, gap] of [['small', 12], ['medium', 22], ['large', 34]]) {
        const split = { enabled: true, after, width };
        assert.equal(rhythmLaneColumns(laneCount, split),
          `repeat(${after}, minmax(0, 1fr)) min(12%, ${gap}px) repeat(${laneCount - after}, minmax(0, 1fr))`);
        for (const pixels of [124, 540]) {
          const geometry = rhythmLaneLayout(pixels, laneCount, split);
          assert.ok(Math.abs(geometry.gap - Math.min(.12 * pixels, gap)) < 1e-10);
          assert.equal(geometry.laneAt(geometry.splitX + geometry.gap / 2), -1);
          for (let lane = 0; lane < laneCount; lane++) {
            assert.equal(rhythmLaneColumn(lane, split), lane + (lane >= after ? 2 : 1));
            assert.equal(geometry.laneAt(geometry.left(lane) + geometry.cell / 2), lane);
          }
          assert.ok(Math.abs(geometry.left(laneCount - 1) + geometry.cell - pixels) < 1e-10);
        }
      }
    }
  }
});

test('hit sounds follow permission and volume, reuse context, and release nodes at pause and disposal', async () => {
  assert.equal(createRhythmScene().capabilities.activitySfx, true);
  const contexts = [];
  const sources = [];
  const gains = [];
  let volume = .5, revoke, dispose, unlistened = false;
  class Audio {
    constructor() { this.state = 'running'; this.currentTime = 0; contexts.push(this); }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createOscillator() {
      const source = { frequency: { setValueAtTime(value) { source.hz = value; }, exponentialRampToValueAtTime() {} },
        connect: gain => gain, disconnect() { this.disconnected = true; }, start() {}, stop() {} };
      sources.push(source);
      return source;
    }
    createGain() {
      const gain = { connect() {}, disconnect() { this.disconnected = true; },
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime(value) { gain.peak = value; } } };
      gains.push(gain);
      return gain;
    }
  }
  const scope = { getActivityEffectVolume: () => volume, onDispose(fn) { dispose = fn; },
    onActivityEffectRevoked(fn) { revoke = fn; return () => { unlistened = true; }; } };
  const muted = createRhythmHitSound(scope, false, Audio);
  muted.play('perfect');
  muted.dispose();
  assert.equal(contexts.length, 0);
  unlistened = false;
  const enabled = createRhythmHitSound(scope, true, Audio);
  enabled.play('perfect');
  enabled.play('empty');
  assert.equal(enabled.active, 2);
  assert.ok(sources[1].hz < sources[0].hz && gains[1].peak < gains[0].peak);
  assert.ok(gains[0].peak > 0 && gains[0].peak < .035);
  sources[0].onended();
  assert.equal(enabled.active, 1);
  revoke();
  assert.equal(enabled.active, 0);
  assert.ok(sources.every(source => source.disconnected) && gains.every(gain => gain.disconnected));
  volume = null;
  enabled.play('great');
  assert.equal(sources.length, 2);
  volume = .25;
  enabled.play('great');
  await Promise.resolve();
  assert.equal(enabled.active, 1);
  assert.equal(contexts.length, 1);
  dispose();
  assert.equal(enabled.active, 0);
  assert.equal(contexts[0].state, 'closed');
  assert.equal(unlistened, true);
});

test('strict chart schema bounds payload, rejects unsafe and overlapping entries', () => {
  for (const overrides of [
    { schemaVersion: 2 }, { trackId: 'https://example.org/track.m4a' }, { audioUrl: '/music.m4a' },
    { title: 'javascript:alert(1)' }, { title: '\u0000Bad name' }, { title: 'https://example.org' },
    { durationMs: 200000 }, { startSec: -1 }, { sections: [null] }, { sections: [{ timeMs: 1, mood: 'calm' }] },
    { sections: [{ timeMs: 0, mood: 'script' }] }, { notes: [] }, { notes: [{ lane: 4, timeMs: 500 }] },
    { notes: [{ lane: 1, timeMs: 1300, holdMs: 500 }, { lane: 1, timeMs: 1700 }] },
    { notes: [{ lane: 1, timeMs: 1500 }, { lane: 0, timeMs: 1400 }] },
  ]) assert.throws(() => chartOf(overrides), /谱面格式/);
  assert.throws(() => parseRhythmChart(JSON.stringify(chartData()).replace('{', '{"__proto__":{"bad":true},')), /谱面格式/);
  assert.throws(() => parseRhythmChart(JSON.stringify(chartData()).replace('"mood":"calm"', '"mood":"calm","constructor":{}')), /谱面格式/);
  assert.throws(() => parseRhythmChart('星'.repeat(MAX_CHART_BYTES / 2)), /文件过大/);
});

test('tap windows, independent pointers and physical keys, and single settlement', () => {
  assert.deepEqual([-166, -165, 115, -55, 0, 56, -116, 166].map(timingGrade),
    ['miss', 'good', 'great', 'perfect', 'perfect', 'great', 'good', 'miss']);
  const events = [];
  const judge = createRhythmJudge(chartOf(), (...args) => events.push(args[0]));
  judge.press(0, 11, 600);
  judge.press(3, 12, 608);
  judge.press(0, 'KeyD', 609);
  judge.release(11, 616);
  assert.equal(judge.isHeld(0), true);
  judge.release('KeyD', 616);
  judge.release(12, 617);
  judge.press(1, 'KeyF', 1230);
  judge.press(1, 'KeyF', 1231);
  judge.advance(2200);
  judge.release('KeyF', 2205);
  judge.advance(4500);
  assert.deepEqual(events, ['perfect', 'perfect', 'perfect']);
  assert.equal(judge.stats.bestCombo, 3);
});

test('pause protects a held note during countdown and provides a brief regrip window', () => {
  const chart = chartOf({ notes: [{ lane: 0, timeMs: 600, holdMs: 1000 }] });
  const judge = createRhythmJudge(chart);
  judge.press(0, 1, 600);
  judge.pause(850);
  judge.release(1, 850);
  judge.advance(8000);
  judge.press(0, 1, 8001);
  assert.equal(judge.stats.notesHit + judge.stats.miss, 0);
  judge.resume(850);
  judge.press(0, 2, 1130);
  judge.advance(1610);
  judge.release(2, 1610);
  assert.equal(judge.stats.notesHit, 1);
  const late = createRhythmJudge(chart);
  late.press(0, 1, 600);
  late.pause(850);
  late.resume(850);
  late.press(0, 2, 1171);
  late.advance(1600);
  assert.equal(late.stats.miss, 1);
  const nearEnd = createRhythmJudge(chart);
  nearEnd.press(0, 1, 600);
  nearEnd.pause(1500);
  nearEnd.resume(1500);
  nearEnd.advance(1830);
  assert.equal(nearEnd.stats.notesHit, 1);
});

test('scoped Web Audio stops nodes, keeps offset and ignores a late onended from the previous run', async () => {
  const sources = [];
  const gains = [];
  let context;
  class FakeAudio extends EventTarget {
    constructor() { super(); context = this; this.currentTime = 0; this.state = 'suspended'; }
    decodeAudioData() { return Promise.resolve({ duration: 154 }); }
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createBufferSource() {
      const source = { connect: node => node, start(...args) { this.args = args; },
        stop() { this.stopped = true; }, disconnect() { this.disconnected = true; } };
      sources.push(source);
      return source;
    }
    createGain() {
      const gain = { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {},
        disconnect() { this.disconnected = true; } };
      gains.push(gain);
      return gain;
    }
  }
  const scope = new AbortController();
  const clock = createRhythmClock({ chart: chartOf({ startSec: 4 }), signal: scope.signal, AudioContext: FakeAudio,
    fetchAudio: async () => new Response('audio') });
  await clock.prepare();
  let ended = 0;
  await clock.start(0, .7, () => ended++);
  context.currentTime = 1.035;
  const late = sources[0].onended;
  const pausedAt = clock.stop();
  assert.ok(Math.abs(pausedAt - 1000) < .1);
  assert.equal(clock.nodes, 0);
  assert.ok(sources[0].stopped && sources[0].disconnected && gains[0].disconnected);
  await clock.start(pausedAt, .7, () => ended++);
  assert.equal(sources[1].args[1], 5);
  late();
  assert.equal(ended, 0);
  sources[1].onended();
  assert.equal(ended, 1);
  scope.abort();
  clock.dispose();
  assert.equal(context.state, 'closed');
  assert.equal(clock.nodes, 0);
});

test('HTML media fallback stays muted and freezes chart time until play and seek finish', async () => {
  class FakeMedia extends EventTarget {
    playback = Promise.withResolvers();
    readyState = 0;
    duration = 154;
    position = 0;
    seeking = false;
    paused = true;
    get currentTime() { return this.position; }
    set currentTime(value) { this.position = value; this.seeking = true; }
    play() { return this.playback.promise; }
    pause() { this.paused = true; }
    removeAttribute() { this.src = ''; }
    load() {}
  }
  const controller = new AbortController();
  const media = new FakeMedia();
  const clock = createRhythmClock({ chart: chartOf({ startSec: 4 }), signal: controller.signal,
    AudioContext: null, createMedia: () => media });
  const started = clock.start(1000, .6, () => {});
  assert.equal(media.muted, true);
  media.readyState = 4;
  media.paused = false;
  media.dispatchEvent(new Event('loadedmetadata'));
  media.playback.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(media.seeking, true);
  assert.equal(media.currentTime, 5);
  assert.equal(clock.now(), 1000);
  assert.equal(media.muted, true);
  media.seeking = false;
  media.dispatchEvent(new Event('seeked'));
  assert.equal(await started, true);
  assert.equal(media.muted, false);
  media.position = 5.6;
  assert.ok(Math.abs(clock.now() - 1600) < .1);
  clock.dispose();
  assert.equal(media.src, '');
  assert.equal(media.paused, true);
  assert.equal(clock.nodes, 0);
});

test('official session serializes pause edges and cancels an in-flight begin by client key', async () => {
  const pendingBegin = Promise.withResolvers();
  const calls = [];
  const api = (path, method, data) => {
    calls.push({ path, data });
    if (path.endsWith('/begin')) return pendingBegin.promise;
    return Promise.resolve({ ok: true, paused: path.endsWith('/pause'), edgeSeq: data.edgeSeq });
  };
  const options = { api, official: true, companionId: 'c', roomId: 'r' };
  const first = createRhythmSession(options);
  first.open();
  first.edge(false);
  first.edge(true);
  first.edge(false);
  pendingBegin.resolve({ sessionId: 'session' });
  await first.finish(68900, 124);
  assert.deepEqual(calls.map(({ path }) => path.split('/').at(-1)), ['begin', 'resume', 'pause', 'resume', 'settle']);
  assert.deepEqual(calls.slice(1, 4).map(({ data }) => data.edgeSeq), [1, 2, 3]);
  assert.deepEqual(calls.slice(1, 4).map(({ data }) => data.attempt), [1, undefined, 1]);
  const second = createRhythmSession(options);
  second.open();
  second.edge(false);
  second.cancel();
  assert.equal(calls.at(-1).data.clientSessionKey, calls.at(-2).data.clientSessionKey);
  const external = createRhythmSession({ ...options, official: false });
  const before = calls.length;
  external.open();
  external.edge(false);
  await external.finish(68900, 124);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, before);
});

test('the client keeps the selected 6K chart identity for begin and settlement', async () => {
  const chart = parseRhythmChart(official6Text);
  const calls = [];
  const session = createRhythmSession({
    official: true, chartId: chart.id, companionId: 'c', roomId: 'r',
    api: async (path, method, data) => {
      const action = path.split('/').at(-1);
      calls.push([action, data.chartId]);
      if (action === 'begin') return { eligible: true, sessionId: 'session' };
      if (action === 'resume') return { ok: true, paused: false, edgeSeq: data.edgeSeq };
      return { eligible: true, appliedDelta: 10 };
    },
  });
  await session.open();
  await session.edge(false);
  assert.equal((await session.finish(chart.durationMs, chart.notes.length)).appliedDelta, 10);
  assert.deepEqual(calls, [['begin', chart.id], ['resume', undefined], ['settle', chart.id]]);
});

test('unacknowledged pauses replay with their original sequence before a later edge or settlement', async t => {
  for (const later of ['resume', 'settle']) {
    await t.test(later, async () => {
      const requests = [];
      let serverSequence = 0;
      let losePauseResponse = true;
      const session = createRhythmSession({ official: true, companionId: 'c', roomId: 'r',
        api: async (path, method, data) => {
          const action = path.split('/').at(-1);
          requests.push(data.edgeSeq === undefined ? action : action + ':' + data.edgeSeq);
          if (action === 'begin') return { ok: true, eligible: true, sessionId: 'session' };
          if (action === 'settle') return { ok: true, eligible: true, appliedDelta: 10 };
          assert.ok(data.edgeSeq <= serverSequence + 1);
          serverSequence = Math.max(data.edgeSeq, serverSequence);
          if (action === 'pause' && losePauseResponse) throw new Error('connection lost');
          return { ok: true, eligible: true, edgeSeq: serverSequence, paused: action === 'pause' };
        },
      });
      session.open();
      session.edge(false);
      await new Promise(resolve => setImmediate(resolve));
      session.edge(true);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(requests, ['begin', 'resume:1', 'pause:2', 'pause:2']);
      losePauseResponse = false;
      if (later === 'resume') session.edge(false);
      assert.equal((await session.finish(68900, 124)).appliedDelta, 10);
      assert.deepEqual(requests.slice(4), later === 'resume' ? ['pause:2', 'resume:3', 'settle'] : ['pause:2', 'settle']);
    });
  }
});

test('official resume waits for confirmation and retries the same edge after two transport failures', async t => {
  for (const delivered of [false, true]) {
    await t.test(delivered ? 'the server received resume but the responses were lost' : 'neither request reached the server', async () => {
      const calls = [];
      let sequence = 0, lastAttempt = 0, activeSince;
      let now = 0;
      const session = createRhythmSession({ official: true, companionId: 'c', roomId: 'r',
        api: async (path, method, data) => {
          const action = path.split('/').at(-1);
          if (action === 'begin') return { eligible: true, sessionId: 'session' };
          if (action === 'settle') {
            assert.equal(data.activePlayMs, 68_900);
            assert.ok(now - activeSince >= data.activePlayMs);
            return { eligible: true, appliedDelta: 10 };
          }
          calls.push([data.sessionId, data.edgeSeq, data.attempt]);
          const failed = calls.length <= 2;
          if ((!failed || delivered) && data.attempt > lastAttempt) {
            sequence = data.edgeSeq;
            lastAttempt = data.attempt;
            activeSince = now;
          }
          if (failed) throw new TypeError('Network error');
          return { ok: true, eligible: true, paused: false, edgeSeq: sequence };
        },
      });
      session.open();
      await assert.rejects(session.edge(false), /Network error/);
      assert.equal(sequence, delivered ? 1 : 0);
      now += 3500;
      assert.equal((await session.edge(false)).sessionId, 'session');
      assert.deepEqual(calls, [1, 2, 3].map(attempt => ['session', 1, attempt]));
      assert.equal(activeSince, now);
      now += 68_900;
      assert.equal((await session.finish(68_900, 120)).appliedDelta, 10);
    });
  }
});

test('an interruption queues a matching pause even while resume confirmation is outstanding', async () => {
  const sent = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const calls = [];
  const session = createRhythmSession({ official: true, companionId: 'c', roomId: 'r',
    api: async (path, method, data) => {
      const action = path.split('/').at(-1);
      calls.push([action, data.edgeSeq]);
      if (action === 'begin') return { eligible: true, sessionId: 'session' };
      if (action === 'resume') { sent.resolve(); return reply.promise; }
      return { ok: true, eligible: true, paused: true, edgeSeq: data.edgeSeq };
    },
  });
  session.open();
  const resume = session.edge(false);
  await sent.promise;
  const pause = session.edge(true);
  reply.resolve({ ok: true, paused: false, edgeSeq: 1 });
  await Promise.all([resume, pause]);
  assert.deepEqual(calls, [['begin', undefined], ['resume', 1], ['pause', 2]]);
});

test('leaving the scene cancels the server slot and discards a late resume acknowledgement', async () => {
  const scene = new AbortController();
  const sent = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const calls = [];
  const session = createRhythmSession({ official: true, companionId: 'c', roomId: 'r', signal: scene.signal,
    api: async (path, method, data, retried, options) => {
      const action = path.split('/').at(-1);
      calls.push({ action, data, options });
      if (action === 'begin') return { eligible: true, sessionId: 'session' };
      if (action === 'resume') { sent.resolve(); return reply.promise; }
      return { ok: true };
    },
  });
  session.open();
  const resume = session.edge(false);
  await sent.promise;
  session.cancel();
  scene.abort();
  assert.equal(calls[1].options.signal.aborted, true);
  reply.resolve({ ok: true, paused: false, edgeSeq: 1 });
  assert.equal(await resume, null);
  assert.deepEqual(calls.map(({ action }) => action), ['begin', 'resume', 'cancel']);
  assert.equal(calls[2].data.clientSessionKey, calls[0].data.clientSessionKey);
  assert.equal(calls[2].options.keepalive, true);
});

test('a definite busy or excluded response lets an official chart play without a scoring session', async () => {
  for (const reason of ['session_in_progress', 'community_cartridge_excluded']) {
    const reply = { eligible: false, reason };
    const calls = [];
    const session = createRhythmSession({ official: true, companionId: 'c', roomId: 'r',
      api: async path => { calls.push(path); return reply; },
    });
    session.open();
    assert.equal(await session.edge(false), reply);
    assert.equal(await session.finish(68_900, 120), reply);
    assert.deepEqual(calls, ['/intimacy/minigame/begin']);
  }
});

test('companion replies cover each personality and change with bond phase', () => {
  const personalities = ['gentle', 'clingy', 'tsundere', 'energetic', 'cool', 'chill'];
  for (const category of ['invite', 'miss', 'cheer', 'resume', 'end']) {
    const established = personalities.map(personality => rhythmCompanionLine({ personality, level: 3 }, category));
    assert.equal(new Set(established).size, personalities.length);
    for (const [index, personality] of personalities.entries()) {
      assert.notEqual(established[index], rhythmCompanionLine({ personality, level: 1 }, category));
    }
  }
});

test('local rhythm sends the chart only at begin and can settle an incomplete round', async () => {
  const chart = parseRhythmChart(official6Text);
  const calls = [];
  const session = createRhythmSession({
    official: true, localChart: chart, chartId: chart.id, companionId: 'c', roomId: 'r',
    api: async (path, method, data) => {
      const action = path.split('/').at(-1);
      calls.push([action, data]);
      if (action === 'begin') return { eligible: true, sessionId: 'session' };
      if (action === 'resume' || action === 'pause') return { ok: true, paused: action === 'pause', edgeSeq: data.edgeSeq };
      return { eligible: true, appliedDelta: 5 };
    },
  });
  await session.open();
  await session.edge(false);
  await session.edge(true);
  assert.equal((await session.finish(30_000, 12, false)).appliedDelta, 5);
  assert.deepEqual(calls.map(([action]) => action), ['begin', 'resume', 'pause', 'settle']);
  assert.equal(calls[0][1].cartridgeType, 'local');
  assert.deepEqual(parseRhythmChart(calls[0][1].chartJson), chart);
  assert.deepEqual(calls[3][1], {
    sessionId: 'session', gameId: 'starport-rhythm', chartId: chart.id, cartridgeType: 'local',
    activePlayMs: 30_000, notesHit: 12, completed: false,
  });
});
