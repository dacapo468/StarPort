import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getEventListeners } from 'node:events';
import { WorldRenderer } from '../public/world/engine/scene-manager.js';
import { createScenePointers } from '../public/world/shell/scene-pointers.js';
import { createArenaScene } from '../public/world/scenes/arena.js';
import { createAudioLease } from '../public/world/shell/audio-lease.js';
import { createArenaAudio } from '../public/world/arena/audio.js';

test('the single game chooser launches only rhythm and retains the music entrance', async () => {
  const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/world/index.html', import.meta.url), 'utf8');
  assert.equal([...html.matchAll(/id="minigames-btn"/g)].length, 1);
  assert.deepEqual([...html.matchAll(/data-game="([^"]+)"/g)].map(match => match[1]), ['minigame']);
  assert.match(main, /if \(game !== 'minigame' \|\| !canOpenRoomPanel/);
  assert.doesNotMatch(main, /registerLoader\('arena'/);
  assert.doesNotMatch(html, /id="(?:spar-prompt|speaker-hub)"/);
  assert.match(main, /gamePartners\(\)\.find\(row => row.id === actorId\)/);
  assert.match(main, /target\.kind === 'music-speaker'\) \{\s+globalThis\.StarportMusic\?\.quickWorldPlayback\(\{ speakerId: target\.id \}\)/);
});

test('non-exclusive effect permission stops and disconnects all audio before another window acquires', async () => {
  const channelSet = new Set();
  const values = new Map();
  const events = [];
  let queue = Promise.resolve();
  const locks = { request(name, { signal }, callback) {
    const request = queue.then(() => { if (!signal.aborted) return callback(); });
    queue = request.catch(() => {});
    return request;
  } };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const control = { start() {}, stop() { events.push('stop'); }, disconnect() { events.push('disconnect'); }, onended: null };
  const ramp = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class Audio {
    state = 'running';
    currentTime = 0;
    createOscillator() { return { ...control, frequency: ramp, connect(gain) { return gain; } }; }
    createGain() { return { gain: ramp, connect() {}, disconnect() { events.push('gain disconnect'); } }; }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }
  function windowAudio(id, time) {
    const channel = Object.assign(new EventTarget(), {
      postMessage(data) {
        for (const peer of channelSet) if (peer !== this) queueMicrotask(() => peer.dispatchEvent(new MessageEvent('message', { data })));
      },
      close() { channelSet.delete(this); },
    });
    channelSet.add(channel);
    const lease = createAudioLease({ id, now: () => time, openChannel: () => channel, locks,
      doc: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }), win: new EventTarget(),
      storage: { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) },
      state: () => ({ activitySfx: true }),
      sound: { unlock() {}, stopAll() {}, dispose() {} },
    });
    const audio = createArenaAudio({ onActivityEffectRevoked: lease.onActivityEffectRevoked,
      onDispose() {}, getActivityEffectVolume: () => lease.activityEffectVolume }, Audio);
    lease.unlock();
    audio.unlock();
    return { lease, audio };
  }
  const first = windowAudio('first', 10);
  await turn();
  first.audio.play('hit');
  first.audio.play('cast');
  assert.equal(first.audio.active, 2);
  assert.ok(!first.lease.activityAllowed);
  events.length = 0;
  const second = windowAudio('second', 20);
  try {
    await turn();
    assert.equal(first.audio.active, 0);
    assert.equal(first.lease.owned, false);
    assert.equal(second.lease.owned, true);
    assert.deepEqual(events, ['stop', 'disconnect', 'gain disconnect', 'stop', 'disconnect', 'gain disconnect']);
    second.audio.play('hit');
    second.lease.setMuted(true);
    assert.equal(second.audio.active, 0);
    assert.equal(second.lease.activityEffectVolume, null);
  } finally {
    for (const { lease, audio } of [first, second]) { audio.dispose(); lease.dispose(); }
  }
});

test('20 mixed arena lifecycles release scene mounts, listeners, requests, pointers and pools', async () => {
  const mounts = new Set(), captures = new Set(), revocations = new Set();
  const request = new Set();
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const inputEpochs = [];
  let resumeGate;
  let failLoad = false, settlementAttempts = 0, restartOptions, expiredPauses = 0, expire = false;
  class Element extends EventTarget {
    dataset = {};
    style = {};
    children = [];
    append(...nodes) { this.children.push(...nodes); }
    setAttribute() {}
    removeAttribute() {}
    toggleAttribute() {}
    remove() { mounts.delete(this); }
    get ownerDocument() { return doc; }
  }
  const doc = { createElement: () => new Element(), createElementNS: () => new Element() };
  const canvas = {
    hasPointerCapture: id => captures.has(id), setPointerCapture: id => captures.add(id),
    releasePointerCapture: id => captures.delete(id),
  };
  const pointers = createScenePointers(canvas);
  const renderer = new WorldRenderer({
    motion: true,
    onActivityEffectRevoked(callback) { revocations.add(callback); return () => revocations.delete(callback); },
    cancelScenePointers: scope => pointers.cancel(scope),
    beforeSceneExit: (scene, reason, scope) => pointers.cancel(scope),
    restart(options) { restartOptions = options; },
    resetInputEpoch() { inputEpochs.push(renderer.active.phase); },
    sceneOverlay: { ownerDocument: doc, append: node => mounts.add(node) },
    async api(path, method, body, retried, options) {
      if (path.endsWith('/begin')) return { sessionId: 'test-session' };
      if (path.endsWith('/cancel')) return { ok: true };
      if (expire && path.endsWith('/pause')) {
        assert.equal(body.edgeSeq, 2);
        if (++expiredPauses <= 2) throw new TypeError('lost pause');
        return { eligible: false, reason: 'session_expired' };
      }
      if (path.endsWith('/settle')) {
        settlementAttempts++;
        if (options.keepalive) return { ok: true };
        const signal = options.signal;
        request.add(signal);
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => { request.delete(signal); reject(signal.reason); }, { once: true });
        });
      }
      if (resumeGate && path.endsWith('/resume') && body.edgeSeq === 3) await resumeGate.promise;
      return { ok: true, paused: path.endsWith('/pause'), edgeSeq: body.edgeSeq };
    },
  });
  renderer.register({ id: 'living-room' });
  renderer.registerLoader('arena', async () => {
    if (failLoad) throw new Error('fixture import failed');
    return createArenaScene();
  });
  renderer.switchScene('living-room');
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const find = (el, name) => (el.className || '').split(/\s+/).includes(name) ? el : el.children.map(child => find(child, name)).find(Boolean);
  const params = { roomId: 'room', companion: { id: 'default_claude', name: 'Claude', level: 1, official: true } };
  let finishedDuringExit = 0;
  for (let i = 0; i < 20; i++) {
    if (i % 5 === 0) {
      failLoad = true;
      assert.equal(await renderer.switchScene('arena', params), false);
      assert.equal(mounts.size, 1);
      failLoad = false;
    }
    assert.equal(await renderer.switchScene('arena', params), true);
    const { active: arena, activeScope: scope } = renderer;
    const start = find(scope.mount, 'arena-primary');
    const initialEpochs = inputEpochs.length;
    start.dispatchEvent(new Event('click'));
    for (let tick = 0; tick < (i % 4 === 0 ? 28 : 55); tick++) renderer.fixedUpdate(1 / 60);
    await turn();
    assert.equal(inputEpochs.length, initialEpochs + Number(i % 4 > 0));
    if (i % 4 > 0) {
      assert.equal(inputEpochs.at(-1), 'starting');
      assert.equal(arena.phase, 'playing');
      renderer.fixedUpdate(1 / 60);
      assert.equal(arena.combat.ticks, 1);
      pointers.capture({ pointerId: 1 }, scope);
    }
    if (i % 4 === 2) {
      arena.combat.pools.zones.take({ owner: arena.combat.rival, attackId: 1, type: 'beam', phase: 'warn', wait: .68 });
      renderer.setPaused('attention', true);
      renderer.fixedUpdate(1 / 60);
      assert.equal(arena.combat.ticks, 1);
      assert.equal(captures.size, 0);
      renderer.setPaused('attention', false);
      resumeGate = Promise.withResolvers();
      start.dispatchEvent(new Event('click'));
      assert.equal(arena.phase, 'countdown');
      for (let tick = 0; tick < 54; tick++) renderer.fixedUpdate(1 / 60);
      await turn();
      assert.equal(arena.phase, 'starting');
      assert.equal(inputEpochs.length, initialEpochs + 1);
      resumeGate.resolve();
      await turn();
      resumeGate = undefined;
      assert.equal(inputEpochs.length, initialEpochs + 2);
      assert.equal(inputEpochs.at(-1), 'starting');
      assert.equal(arena.phase, 'playing');
    }
    if (i % 4 === 3) {
      arena.combat.rival.hp = 0;
      renderer.fixedUpdate(1 / 60);
      await turn();
      assert.equal(arena.phase, 'result');
      assert.equal(request.size, 1);
      finishedDuringExit++;
    }
    renderer.switchScene('living-room');
    await turn();
    assert.equal(arena.phase, 'exited');
    assert.equal(scope.signal.aborted, true);
    assert.equal(getEventListeners(start, 'click').length, 0);
    assert.equal(mounts.size, 1);
    assert.deepEqual([request.size, captures.size, revocations.size, arena.audioNodes], [0, 0, 0, 0]);
    assert.ok(Object.values(arena.combat.pools).every(pool => pool.active === 0));
  }
  assert.equal(settlementAttempts, finishedDuringExit * 2);

  const stepCountdown = async () => {
    for (let tick = 0; tick < 54; tick++) renderer.fixedUpdate(1 / 60);
    await turn();
  };
  const locate = (el, text) => el.textContent === text ? el : el.children.map(child => locate(child, text)).find(Boolean);
  await renderer.switchScene('arena', { ...params, spirited: true });
  const mounted = renderer.activeScope.mount;
  find(mounted, 'arena-primary').dispatchEvent(new Event('click'));
  await stepCountdown();
  assert.equal(renderer.active.phase, 'playing');
  expire = true;
  renderer.setPaused('attention', true);
  await turn();
  assert.equal(expiredPauses, 2);
  renderer.setPaused('attention', false);
  find(mounted, 'arena-primary').dispatchEvent(new Event('click'));
  await stepCountdown();
  assert.equal(renderer.active.phase, 'unavailable');
  assert.equal(expiredPauses, 3);
  assert.ok(locate(mounted, '本局羁绊场次已超时失效'));
  find(mounted, 'arena-primary').dispatchEvent(new Event('click'));
  assert.deepEqual(restartOptions, { spirited: true });
  locate(mounted, '继续陪练（不计羁绊）').dispatchEvent(new Event('click'));
  await stepCountdown();
  assert.equal(renderer.active.phase, 'playing');
  renderer.active.combat.rival.hp = 0;
  renderer.fixedUpdate(1 / 60);
  assert.ok(locate(mounted, '陪练已完成'));
  assert.equal(settlementAttempts, finishedDuringExit * 2);
  renderer.shutdown();
  assert.equal(mounts.size, 0);
});

test('host forwarding uses a timestamp and a private channel while reserving native activation', async () => {
  const [main, dock] = await Promise.all(['world/main.js', 'world-dock.js'].map(path =>
    readFile(new URL('../public/' + path, import.meta.url), 'utf8')));
  assert.match(dock, /pressedAt: performance.timeOrigin \+ e.timeStamp/);
  assert.match(main, /lightChat.handleKey\(event\)/);
  assert.match(main, /hostKeys\.add\(key\);[\s\S]*?if \(escape\) window\.dispatchEvent\(key\);\s*else onWorldKeyDown\(key\)/);
  assert.match(main, /sceneInputSince = Math.max\(sceneInputSince, performance.timeOrigin \+ performance.now\(\)\)/);
  assert.match(main, /resetInputEpoch: advanceSceneInputSince/);
  assert.ok(main.includes("['lightChat','useItem','pocket'].includes(actionForCode(app.keybinds, code))"));
  assert.match(main, /pressedAt < sceneInputSince \|\| \(!oneShot && keyReleases.get\(code\) >= pressedAt\)/);
  assert.match(main, /closest\('button, a\[href\], summary, \[role=button\]'\)/);
  assert.match(main, /if \(!success && roundParams === entry\) roundParams = null/);
});

test('approval shortcuts run before the dialog guard and forwarded Escape closes the active dialog', async () => {
  const main = (await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const handler = main.match(/^function onWorldKeyDown\(event\) \{[\s\S]*?^\}/m)[0];
  assert.match(handler, /attention\.handleKey\(event, app\.keybinds\.interact\)\) return;\s+const dialog/);
  const guard = handler.match(/if \(dialog\) \{([\s\S]*?)\n  \}\n  if \(actionDebug\.handleKey/);
  assert.ok(guard);
  assert.match(guard[1], /event\.code === 'Escape' && hostKeys\.has\(event\)/);
  assert.match(guard[1], /querySelectorAll\('dialog\[open\]'\)\)\.at\(-1\)/);
  assert.match(guard[1], /active\.requestClose\(\)/);
  assert.match(guard[1], /dispatchEvent\(new Event\('cancel', \{ cancelable: true \}\)\)\) active\.close\(\)/);
});

test('terminal tones obey the effect lease and release the source and context', () => {
  let volume = .75, revoke, lastSource, closes = 0, disconnects = 0;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class Audio {
    state = 'running';
    currentTime = 0;
    close() { closes++; this.state = 'closed'; return Promise.resolve(); }
    createGain() { return { gain: param, connect() {}, disconnect() { disconnects++; } }; }
    createOscillator() {
      return lastSource = { frequency: param, connect: node => node, start() {}, stop() {},
        disconnect() { disconnects++; } };
    }
  }
  const make = () => createArenaAudio({
    getActivityEffectVolume: () => volume, onDispose() {},
    onActivityEffectRevoked(fn) { revoke = fn; return () => {}; },
  }, Audio);
  const win = make();
  win.unlock();
  win.finish('win');
  assert.equal(win.active, 1);
  lastSource.onended();
  assert.equal(win.active, 0);
  const loss = make();
  loss.unlock();
  loss.finish('lose');
  assert.equal(loss.active, 1);
  volume = 0;
  revoke();
  assert.equal(loss.active, 0);
  const draw = make();
  draw.unlock();
  draw.finish('draw');
  assert.equal(draw.active, 0);
  assert.equal(closes, 3);
  assert.equal(disconnects, 4);
});
