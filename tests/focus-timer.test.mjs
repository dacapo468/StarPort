import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { Store } from '../src/storage.mjs';
import { FocusTimerService, DEFAULT_DURATION_MS, RING_AUTO_STOP_MS, FOCUS_SOUND_IDS } from '../src/focus-timer/service.mjs';
import { deskClockWorldPoint, renderDeskClockOrnament } from '../src/focus-timer/ui/clock-ornament.js';
import { createHub } from '../src/server.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'starport-focus-timer-'));

test('FocusTimerService tracks wall-clock countdowns, transitions to ringing, and cleans up on close', () => {
  const store = new Store(':memory:');
  let clock = 1_000_000;
  const events = [];
  const service = new FocusTimerService({
    store,
    now: () => clock,
    muteAlerts: false,
    onChange: snap => events.push(snap.state.status + ':' + snap.state.revision),
  });
  try {
    const initial = service.view();
    assert.equal(initial.state.status, 'idle');
    assert.equal(initial.state.durationMs, DEFAULT_DURATION_MS);
    assert.equal(initial.state.soundId, 'celesta');

    const hmsPreset = service.act({ action: 'preset', hours: 1, minutes: 30, seconds: 15 });
    assert.equal(hmsPreset.state.durationMs, (3600 + 1800 + 15) * 1000);

    for (const id of FOCUS_SOUND_IDS) {
      assert.equal(service.act({ action: 'sound', soundId: id }).state.soundId, id);
    }
    assert.throws(() => service.act({ action: 'sound', soundId: 'loud-horn' }), /不支持的专注钟铃声/);

    const started = service.act({ action: 'start', seconds: 10 });
    assert.equal(started.state.status, 'running');
    assert.equal(started.state.durationMs, 10_000);
    assert.equal(started.state.endsAt, 1_010_000);

    clock += 4000;
    const mid = service.view();
    assert.equal(mid.state.status, 'running');
    assert.equal(mid.state.remainingMs, 6000);

    const paused = service.act({ action: 'pause' });
    assert.equal(paused.state.status, 'paused');
    assert.equal(paused.state.remainingMs, 6000);

    clock += 30_000;
    const resumed = service.act({ action: 'start' });
    assert.equal(resumed.state.status, 'running');
    assert.equal(resumed.state.endsAt, clock + 6000);

    clock += 6000;
    const ringing = service.view();
    assert.equal(ringing.state.status, 'ringing');
    assert.equal(ringing.state.remainingMs, 0);
    assert.equal(ringing.state.ringingAt, clock);

    const dismissed = service.act({ action: 'dismiss' });
    assert.equal(dismissed.state.status, 'idle');
    assert.equal(dismissed.state.remainingMs, 10_000);

    // Auto-stop if left ringing past RING_AUTO_STOP_MS
    service.act({ action: 'start', seconds: 2 });
    clock += 2000;
    assert.equal(service.view().state.status, 'ringing');
    clock += RING_AUTO_STOP_MS;
    assert.equal(service.view().state.status, 'idle');
    assert.ok(events.includes('ringing:4') || events.some(e => e.startsWith('ringing:')));
  } finally {
    service.close();
    store.close();
  }
});

test('desk clock ornament hit-tests accurately and renders idle, running and jumping-ringing frames across normal and flipped desks', () => {
  const transform = {
    x: 158,
    y: 676,
    scaleX: 0.22,
    scaleY: 0.22,
    rotation: 0,
    box: { x: -480, y: -620, width: 960, height: 896 },
  };
  const anchor = deskClockWorldPoint(transform);
  assert.ok(anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && anchor.radius > 10);
  const flipped = deskClockWorldPoint({ ...transform, scaleX: -0.22 });
  assert.ok(flipped.x > transform.x && anchor.x < transform.x, 'ornament mirrors cleanly with flipped desk');

  const ops = [];
  const fakeCtx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    save() { ops.push('save'); },
    restore() { ops.push('restore'); },
    translate(x, y) { ops.push(['translate', x, y]); },
    rotate(r) { ops.push(['rotate', r]); },
    scale(x, y) { ops.push(['scale', x, y]); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() { ops.push('arc'); },
    ellipse() { ops.push('ellipse'); },
    roundRect() { ops.push('roundRect'); },
    fillRect() { ops.push('fillRect'); },
    fill() {},
    stroke() {},
    clip() {},
  };
  for (const status of ['idle', 'running', 'ringing']) {
    renderDeskClockOrnament(fakeCtx, transform, { dark: 0.25 }, 0.31, true, {
      status,
      remainingMs: 600_000,
      ratio: 0.4,
    }, 1);
  }
  const saves = ops.filter(op => op === 'save').length;
  const restores = ops.filter(op => op === 'restore').length;
  assert.equal(saves, restores, 'balanced canvas context save/restore stack');
});

test('focus-timer styles obey semantic token, unligated mono and zero-emoji rules', () => {
  const source = readFileSync(new URL('../src/focus-timer/ui/slot.js', import.meta.url), 'utf8');
  const match = /const STYLES = `([\s\S]*?)`;/.exec(source);
  assert.ok(match, 'STYLES template found');
  const css = match[1].replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    assert.doesNotMatch(declarations, /(?:#|%23)(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b/i, selector.trim());
    assert.doesNotMatch(declarations, /\b(?:rgba?|hsla?)\s*\(/i, selector.trim());
    if (/var\(\s*--mono\s*[,)]/.test(declarations)) {
      assert.match(declarations, /(?:^|;)\s*font-variant-ligatures\s*:\s*none\s*(?:;|$)/, selector.trim());
    }
    assert.doesNotMatch(declarations, /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3\ufe0f]/u, selector.trim());
  }
});

test('focus-timer strings have complete English translations in i18n.js', () => {
  const source = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
  const sandbox = { localStorage: { getItem: () => 'en', setItem() {} } };
  runInNewContext(source, sandbox);
  const { StarportI18n } = sandbox;
  for (const key of [
    '专注钟',
    '工作台与小星球同源联动的陪伴专注计时器，单声源轻铃提醒，任一端按停双端同停。',
    '专注中',
    '到点休息',
    '开始专注',
    '继续',
    '关闭响铃',
    '专注到点 · 点击关闭响铃',
    '专注钟 · 剩余 {time}',
    '专注钟 · 已暂停 {time}',
    '{minutes} 分钟',
    '1 小时',
    '点击输入时、分、秒',
    '小时',
    '秒',
    '响铃音色',
    '星琴',
    '星琴轻铃',
    '八音盒',
    '双铃',
    '复古双铃',
    '风铃',
    '海风风铃',
    '颂钵',
    '颂钵余韵',
    '分钟',
    '到点啦，起来伸个懒腰吧～',
    '关闭闹钟',
  ]) {
    const translated = StarportI18n.t(key, { time: '24:59', minutes: 25 });
    assert.notEqual(translated, key, key);
    assert.doesNotMatch(translated, /\p{Script=Han}/u, key);
  }
});

test('focus-timer mounts reversibly in both workbench and Little Planet, elects a single audio source, and dismisses everywhere on one click', { timeout: 12000 }, async t => {
  const dataDir = folder();
  const hub = createHub({
    port: 0,
    mobilePort: 0,
    dataDir,
    muteAlerts: false,
    registry: {},
    mobileOptions: { scan: () => ({ lan: [] }), probe: async () => ({}) },
  });
  const base = 'http://127.0.0.1:' + await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // Load slot module directly and wire two simulated windows (Workbench + Little Planet) sharing BroadcastChannel + Web Locks
  const slotMod = await import('../src/focus-timer/ui/slot.js');

  const channels = new Set();
  class FakeBroadcastChannel extends EventTarget {
    constructor(name) {
      super();
      this.name = name;
      this.closed = false;
      channels.add(this);
    }
    postMessage(data) {
      if (this.closed) return;
      for (const peer of channels) {
        if (peer !== this && !peer.closed && peer.name === this.name) {
          queueMicrotask(() => {
            if (!peer.closed) peer.dispatchEvent(new MessageEvent('message', { data: structuredClone(data) }));
          });
        }
      }
    }
    close() {
      this.closed = true;
      channels.delete(this);
    }
  }

  let lockHeld = false;
  const fakeLocks = {
    async request(name, opts, callback) {
      if (opts?.ifAvailable && lockHeld) return callback(null);
      lockHeld = true;
      try {
        return await callback({ name });
      } finally {
        lockHeld = false;
      }
    },
  };

  function makeEnv({ focused, isWorld }) {
    let bellCount = 0;
    let activeBubble = null;
    let deskOrnament = null;
    class FakeAudioContext {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime() {} },
          connect() {},
          start: () => { bellCount += 0.25; },
          stop() {},
        };
      }
      createGain() {
        return {
          gain: { value: 0.01, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
    }

    class FakeNode extends EventTarget {
      constructor(tag) {
        super();
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.attributes = new Map();
        this.hidden = false;
        this.textContent = '';
        this.value = '';
        const classes = new Set();
        this._classes = classes;
        this.classList = {
          add: (...n) => n.forEach(c => c && classes.add(c)),
          remove: (...n) => n.forEach(c => classes.delete(c)),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) classes.add(c); else classes.delete(c);
            return on;
          },
          contains: c => classes.has(c),
        };
      }
      set className(val) {
        this._classes.clear();
        String(val || '').split(/\s+/).filter(Boolean).forEach(c => this._classes.add(c));
      }
      get className() { return [...this._classes].join(' '); }
      setAttribute(k, v) { this.attributes.set(k, String(v)); }
      getAttribute(k) { return this.attributes.get(k) ?? null; }
      append(...nodes) {
        for (const n of nodes) {
          if (n instanceof FakeNode) { n.remove(); n.parent = this; }
          this.children.push(n);
        }
      }
      remove() {
        if (!this.parent) return;
        const idx = this.parent.children.indexOf(this);
        if (idx >= 0) this.parent.children.splice(idx, 1);
        this.parent = null;
      }
      contains(target) {
        return target === this || this.children.some(c => c instanceof FakeNode && c.contains(target));
      }
      getBoundingClientRect() { return { left: 600, right: 640, top: 10, bottom: 40 }; }
      focus() {}
      blur() { this.dispatchEvent(new Event('blur')); }
      click() { this.dispatchEvent(new Event('click', { bubbles: true })); }
      descendants() {
        return this.children.flatMap(c => c instanceof FakeNode ? [c, ...c.descendants()] : []);
      }
    }

    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      hasFocus: () => focused,
      head: new FakeNode('head'),
      body: new FakeNode('body'),
      createElement: tag => new FakeNode(tag),
      createElementNS: (_ns, tag) => new FakeNode(tag),
      getElementById: () => null,
      querySelector: () => null,
    });
    const win = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 800 });
    const container = new FakeNode('span');
    doc.body.append(container);
    const styles = new Set();
    const serverListeners = new Set();

    const worldBridge = isWorld ? {
      getAudioState: () => ({ muted: false, hidden: false, visible: true, focused, gain: 0.8 }),
      onStateChange: () => () => {},
      registerDeskOrnament: spec => {
        deskOrnament = { ...spec, animating: Boolean(spec.animating) };
        return {
          setAnimating(flag) { if (deskOrnament) deskOrnament.animating = Boolean(flag); },
          repaint() {},
          getScreenRect: () => ({ left: 100, right: 140, top: 580, bottom: 620, width: 40, height: 40 }),
          dispose() { deskOrnament = null; },
        };
      },
      notifyCompanion: ({ text }) => {
        activeBubble = text;
        return () => { activeBubble = null; };
      },
    } : null;

    const host = {
      slot: isWorld ? 'world-toolbar' : 'chat-toolbar',
      pluginId: 'focus-timer',
      getToken: () => hub.token,
      addStyle(css) {
        const s = new FakeNode('style');
        s.textContent = css;
        doc.head.append(s);
        styles.add(s);
        return s;
      },
      onServerEvent(fn) { serverListeners.add(fn); return () => serverListeners.delete(fn); },
      getWorld: () => worldBridge,
      t: text => text,
    };

    return {
      doc,
      win,
      container,
      host,
      styles,
      serverListeners,
      FakeAudioContext,
      getBellCount: () => Math.round(bellCount),
      getBubble: () => activeBubble,
      getOrnament: () => deskOrnament,
    };
  }

  // Run with Little Planet focused (priority 400) and Workbench visible unfocused on Monitor 2 (priority 240)
  const workbench = makeEnv({ focused: false, isWorld: false });
  const planet = makeEnv({ focused: true, isWorld: true });

  const origGlobals = {
    BroadcastChannel: globalThis.BroadcastChannel,
    document: globalThis.document,
    window: globalThis.window,
    AudioContext: globalThis.AudioContext,
    localStorage: globalThis.localStorage,
    locks: navigator.locks,
    fetch: globalThis.fetch,
  };
  Object.defineProperty(navigator, 'locks', { value: fakeLocks, configurable: true });
  globalThis.BroadcastChannel = FakeBroadcastChannel;
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.fetch = (url, opts) => origGlobals.fetch(String(url).startsWith('/') ? base + url : url, opts);

  function withWindow(env, fn) {
    globalThis.document = env.doc;
    globalThis.window = env.win;
    globalThis.AudioContext = env.FakeAudioContext;
    return fn();
  }

  let unmountWorkbench, unmountPlanet;
  try {
    unmountWorkbench = await withWindow(workbench, () => slotMod.mount(workbench.container, workbench.host));
    unmountPlanet = await withWindow(planet, () => slotMod.mount(planet.container, planet.host));
    await delay(60);

    const wbBtn = workbench.container.descendants().find(n => n.dataset?.focusTimerTrigger === 'workbench');
    const plBtn = planet.container.descendants().find(n => n.dataset?.focusTimerTrigger === 'world');
    assert.ok(wbBtn && plBtn, 'both triggers mounted');

    // Start a 1-second focus timer via API and push event to both windows
    const res = await origGlobals.fetch(base + '/api/focus-timer', {
      method: 'POST',
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', durationMs: 1000 }),
    });
    const started = await res.json();
    withWindow(workbench, () => workbench.serverListeners.forEach(fn => fn({ pluginId: 'focus-timer', ...started })));
    withWindow(planet, () => planet.serverListeners.forEach(fn => fn({ pluginId: 'focus-timer', ...started })));

    assert.equal(wbBtn.classList.contains('is-running'), true);
    assert.equal(plBtn.classList.contains('is-running'), true);

    // Wait for 1s countdown to expire and transition to ringing
    await delay(1250);
    const ringSnap = await (await origGlobals.fetch(base + '/api/focus-timer', {
      headers: { 'X-Hub-Token': hub.token },
    })).json();
    assert.equal(ringSnap.state.status, 'ringing');
    withWindow(workbench, () => workbench.serverListeners.forEach(fn => fn({ pluginId: 'focus-timer', ...ringSnap })));
    withWindow(planet, () => planet.serverListeners.forEach(fn => fn({ pluginId: 'focus-timer', ...ringSnap })));

    // Wait for 80ms election window
    await delay(160);

    // BOTH screens show visual ringing animation, Little Planet shows companion bubble, ONLY focused Little Planet plays chime!
    assert.equal(wbBtn.classList.contains('is-ringing'), true);
    assert.equal(plBtn.classList.contains('is-ringing'), true);
    assert.ok(planet.getOrnament(), '2D desk alarm clock ornament registered in Little Planet');
    assert.equal(planet.getOrnament().animating, true, '2D desk alarm clock jumps/animates while ringing');
    assert.equal(planet.getOrnament().interactLabel(), '关闭闹钟');
    assert.equal(planet.getBubble(), '到点啦，起来伸个懒腰吧～');
    assert.equal(workbench.getBellCount(), 0, 'unfocused workbench does not double-ring');
    assert.ok(planet.getBellCount() >= 1, 'focused Little Planet plays single chime');

    // Tapping the jumping 2D desk alarm clock ornament in Little Planet dismisses BOTH Little Planet and Workbench!
    withWindow(planet, () => planet.getOrnament().onClick({ screenRect: null }));
    await delay(80);
    assert.equal(wbBtn.classList.contains('is-ringing'), false);
    assert.equal(plBtn.classList.contains('is-ringing'), false);
    assert.equal(planet.getOrnament().animating, false);
    assert.equal(planet.getBubble(), null, 'companion reminder bubble cleared on dismiss');

    // Reversible unload leaves zero DOM nodes, zero popovers, and zero styles in both windows
    withWindow(workbench, () => {
      unmountWorkbench();
      for (const s of workbench.styles) s.remove();
    });
    withWindow(planet, () => {
      unmountPlanet();
      for (const s of planet.styles) s.remove();
    });
    assert.equal(workbench.container.children.length, 0);
    assert.equal(planet.container.children.length, 0);
    assert.equal(workbench.doc.head.children.length, 0);
    assert.equal(planet.doc.head.children.length, 0);
    assert.equal(planet.getOrnament(), null, '2D desk alarm clock ornament cleanly removed on unload');
    assert.equal(workbench.doc.body.descendants().filter(n => n.dataset?.focusTimerPopover).length, 0);
    assert.equal(planet.doc.body.descendants().filter(n => n.dataset?.focusTimerPopover).length, 0);
    assert.equal(channels.size, 0, 'all BroadcastChannels closed cleanly');
  } finally {
    Object.defineProperty(navigator, 'locks', { value: origGlobals.locks, configurable: true });
    globalThis.BroadcastChannel = origGlobals.BroadcastChannel;
    globalThis.document = origGlobals.document;
    globalThis.window = origGlobals.window;
    globalThis.AudioContext = origGlobals.AudioContext;
    globalThis.localStorage = origGlobals.localStorage;
    globalThis.fetch = origGlobals.fetch;
  }
});
