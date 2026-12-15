import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createLoop, FIXED_DT } from '../public/world/engine/loop.js';

const source = readFileSync(new URL('../public/world-dock.js', import.meta.url), 'utf8');
const origin = 'http://127.0.0.1:43210';

function loadDock({ preferred, blocked = false } = {}) {
  const local = new Map(), session = new Map(), frames = new Map(), timers = new Map();
  const widthWrites = [], savedWidths = [], handshakes = [], ports = [];
  if (preferred) local.set('starport-world-place', preferred);
  const toasts = [];
  let seq = 0, focus = 0, promptFocus = 0, now = Date.now();
  const win = new EventTarget(), doc = new EventTarget();
  const dispatch = (node, type, fields) => {
    const event = new Event(type, { cancelable: true });
    for (const [key, value] of Object.entries(fields ?? {})) Object.defineProperty(event, key, { value });
    return node.dispatchEvent(event);
  };
  const element = (props = {}) => {
    const classes = new Set(), attrs = new Map();
    return Object.assign(new EventTarget(), {
      hidden: false, inert: false, dataset: {},
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
        toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
      },
      focus() {},
      getAttribute: name => attrs.get(name),
      setAttribute: (name, value) => attrs.set(name, value),
    }, props);
  };
  const child = { postMessage: data => handshakes.push(data) };
  const popup = {
    postMessage: data => handshakes.push(data), focus() {}, closed: false, close() { this.closed = true; },
    name: 'starport-world-realm', opener: win,
    location: { href: 'about:blank', pathname: '/world/' },
  };
  const frame = element({ src: 'about:blank', contentWindow: child });
  const dock = element({ hidden: true });
  const area = element({
    getBoundingClientRect: () => ({ right: 1200, width: 1200 }),
    style: { setProperty: (_, value) => widthWrites.push(value), getPropertyValue: () => widthWrites.at(-1) },
  });
  const resizer = element();
  const button = element();
  const prompt = element({ tagName: 'TEXTAREA', closest: () => prompt, focus: () => promptFocus++ });
  const nodes = new Map([
    ['#world-frame', frame], ['#world-dock', dock], ['#workarea', area], ['#world-resizer', resizer],
    ['#world-toggle', button], ['#world-return-room', element()], ['#prompt', prompt],
  ]);
  const store = values => ({
    getItem: key => values.get(key) ?? null,
    setItem(key, value) {
      values.set(key, value);
      if (key === 'starport-world-width') savedWidths.push(value);
    },
    removeItem: key => values.delete(key),
  });
  Object.assign(doc, { body: element(), querySelector: selector => nodes.get(selector), querySelectorAll: () => [] });
  Object.assign(win, { open: () => {
    if (blocked) return null;
    if (popup.closed) {
      popup.closed = false;
      popup.location.href = 'about:blank';
    }
    return popup;
  }, focus: () => focus++ });
  const state = { chat: null };
  const context = {
    document: doc, window: win, state, $: selector => nodes.get(selector), t: text => text,
    toast: text => toasts.push(text), location: { origin }, innerWidth: 1200, crypto: { randomUUID: () => String(++seq) },
    Event, AbortController, localStorage: store(local), sessionStorage: store(session),
    Date: { now: () => now }, performance: { timeOrigin: 0 }, clearInterval, setInterval,
    addEventListener: win.addEventListener.bind(win), openChat: async () => {},
    requestAnimationFrame: callback => { frames.set(++seq, callback); return seq; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: callback => { timers.set(++seq, callback); return seq; },
    clearTimeout: id => timers.delete(id),
    MessageChannel: class {
      port2 = {};
      port1 = { messages: [], postMessage(data) { this.messages.push(data); }, close() { this.closed = true; } };
      constructor() { ports.push(this.port1); }
    },
  };
  runInNewContext(source, context);
  dispatch(doc, 'DOMContentLoaded');
  const connect = (embedded = true, from = embedded ? child : popup) => {
    const url = new URL(embedded ? frame.src : popup.location.href, origin);
    dispatch(win, 'message', { source: from, origin,
      data: { type: 'starport-world-connect', host: url.searchParams.get('host'), roomId: url.searchParams.get('room'), chatId: '' } });
    return ports.at(-1);
  };
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(run => run());
  };
  const send = (port, data) => port.onmessage({ data });
  return { api: context.StarportWorldDock, win, doc, nodes, context, frames, timers, frame, dock, resizer, widthWrites, savedWidths,
    local, session, state, ports, popup, button, prompt, handshakes, toasts, focus: () => focus,
    promptFocus: () => promptFocus, dispatch, connect, flush, send,
    block: value => { blocked = value; }, now: () => now, advance: ms => { now += ms; } };
}

test('split dragging applies only the latest position each frame and saves once when it ends', () => {
  const f = loadDock();
  f.api.open('split');
  const pointerId = 3;
  f.dispatch(f.resizer, 'pointerdown', { pointerId, button: 0, isPrimary: true });
  for (const clientX of [700, 690, 650]) f.dispatch(f.win, 'pointermove', { pointerId, clientX, buttons: 1 });
  assert.deepEqual(f.widthWrites, []);
  assert.deepEqual(f.savedWidths, []);
  assert.equal(f.frames.size, 1);
  f.flush();
  assert.deepEqual(f.widthWrites, ['550px']);
  f.dispatch(f.win, 'pointermove', { pointerId, clientX: 630, buttons: 1 });
  f.dispatch(f.win, 'pointerup', { pointerId, clientX: 620 });
  f.flush();
  assert.deepEqual(f.widthWrites, ['550px', '580px']);
  assert.deepEqual(f.savedWidths, ['580']);
  f.dispatch(f.resizer, 'pointerdown', { pointerId, button: 0, isPrimary: true });
  f.dispatch(f.win, 'pointermove', { pointerId, clientX: 780, buttons: 1 });
  f.dispatch(f.win, 'pointercancel', { pointerId, clientX: 0 });
  assert.deepEqual(f.savedWidths, ['580', '420']);
  f.dispatch(f.resizer, 'pointerdown', { pointerId, button: 0, isPrimary: true });
  f.dispatch(f.win, 'pointermove', { pointerId, clientX: 790, buttons: 1 });
  f.api.toggle();
  assert.deepEqual(f.savedWidths, ['580', '420', '410']);
  assert.equal(f.frames.size, 0);
});

test('Little Planet ignores old selection and only binds visible conversations', () => {
  const f = loadDock();
  f.local.set('starport-world-room', 'lounge');
  f.state.draftGroup = 'project-only';
  f.api.open('split');
  assert.equal(new URL(f.frame.src, origin).searchParams.has('room'), false);
  const port = f.connect();
  f.state.chat={id:'private',group_id:'lounge',world_visible:0};
  f.api.sync(); f.flush();
  assert.ok(!port.messages.some(event=>event.chatId==='private'));
  f.state.chat={id:'visible',group_id:'other',world_visible:1};
  f.api.sync(); f.flush();
  assert.ok(port.messages.some(event=>event.chatId==='visible'));
});

test('host renders coalesce, suspension keeps its frame, and release waits for the matching ack', () => {
  const f = loadDock();
  f.api.open('split');
  const port = f.connect();
  const src = f.frame.src;
  for (const id of ['a', 'b', 'last']) {
    f.state.chat = { id, group_id: 'default', world_visible: 1 };
    f.api.sync();
  }
  assert.equal(f.frames.size, 1);
  f.flush();
  assert.deepEqual(port.messages.map(({ type, chatId }) => [type, chatId]), [['context', 'last']]);
  f.api.sync();
  f.flush();
  assert.equal(port.messages.length, 1);
  f.send(port, { type: 'workbench' });
  const suspend = port.messages.at(-1);
  assert.deepEqual([suspend.type, suspend.visible, suspend.suspend, suspend.release], ['visibility', false, true, false]);
  assert.equal(f.frame.src, src);
  f.api.close();
  const release = port.messages.at(-1);
  assert.deepEqual([release.type, release.visible, release.suspend, release.release], ['visibility', false, false, true]);
  assert.equal(f.frame.src, src);
  f.send(port, { type: 'released', releaseId: 'wrong' });
  assert.equal(f.frame.src, src);
  f.send(port, { type: 'released', releaseId: release.releaseId });
  assert.equal(f.frame.src, 'about:blank');
  assert.equal(port.closed, true);
  assert.equal(f.timers.size, 0);
});

test('reopening during release starts a new frame and ignores the old acknowledgement', () => {
  const f = loadDock();
  f.api.open();
  const port = f.connect();
  const src = f.frame.src;
  f.api.close();
  const releaseId = port.messages.at(-1).releaseId;
  f.api.open();
  assert.equal(port.closed, true);
  assert.equal(f.timers.size, 0);
  assert.notEqual(f.frame.src, src);
  assert.equal(f.dock.hidden, false);
  f.send(port, { type: 'released', releaseId });
  assert.match(f.frame.src, /^\/world\//);
});

test('a room without release acknowledgement still unloads after the grace period', () => {
  const f = loadDock();
  f.api.open();
  const port = f.connect();
  f.api.close();
  assert.equal(port.closed, undefined);
  assert.equal(f.timers.size, 1);
  for (const finish of f.timers.values()) finish();
  assert.equal(port.closed, true);
  assert.equal(f.frame.src, 'about:blank');
});

test('only the linked embedded frame unlocks immersion and retains the current scene', () => {
  const f = loadDock();
  f.api.open();
  assert.equal(f.connect(true, {}), undefined);
  const port = f.connect();
  const src = f.frame.src;
  f.send(port, { type: 'immerse' });
  assert.equal(f.api.immersive, true);
  assert.equal(port.messages.at(-1).immersive, true);
  f.send(port, { type: 'approval', chatId: 'approval-chat' });
  assert.equal(f.dock.hidden, true);
  assert.equal(f.session.get('starport-world-attention'), 'approval-chat');
  f.send(port, { type: 'unimmerse' });
  assert.equal(f.api.immersive, false);
  assert.equal(f.frame.src, src);
  assert.equal(f.dock.hidden, false);
  assert.equal(f.local.has('starport-world-immersive'), false);
  assert.equal(f.session.has('starport-world-attention'), false);
  assert.deepEqual(port.messages.slice(-2).map(({ type, immersive }) => [type, immersive]),
    [['immersive', false], ['resume', undefined]]);
});

test('detached unimmerse clears approval locks and workbench can focus its opener', () => {
  const f = loadDock();
  f.api.open('window');
  const port = f.connect(false);
  f.send(port, { type: 'immerse' });
  f.send(port, { type: 'approval', chatId: 'approval-chat' });
  assert.equal(f.api.immersive, true);
  f.send(port, { type: 'unimmerse' });
  assert.equal(f.api.immersive, false);
  assert.deepEqual(port.messages.slice(-2).map(({ type, immersive }) => [type, immersive]),
    [['immersive', false], ['resume', undefined]]);
  const saved = JSON.parse(f.session.get('starport-world-detached'));
  assert.equal(saved.chatId, null);
  assert.equal(saved.immersive, false);
  assert.equal(saved.workbench, undefined);
  assert.equal(f.popup.closed, false);
  const before = f.focus();
  f.send(port, { type: 'workbench' });
  assert.equal(f.focus(), before + 1);
});

test('15 FPS batches fixed steps, focus restores the next frame, and freeze cancels updates', () => {
  let callback, updates = 0, draws = 0;
  const loop = createLoop({
    fixedUpdate(dt) { assert.equal(dt, FIXED_DT); updates++; },
    render(alpha) { assert.ok(alpha >= 0 && alpha < 1); draws++; },
    request(next) { callback = next; return 1; },
    cancel() { callback = null; },
  });
  loop.setTargetFps(15);
  loop.setFrozen(false);
  for (let i = 0; i <= 60; i++) callback(i * 1000 / 60);
  assert.equal(draws, 16);
  assert.ok(updates === 59 || updates === 60);
  const before = updates;
  callback(5100);
  assert.equal(updates - before, 6);
  loop.setTargetFps(0);
  callback(5101);
  assert.equal(draws, 18);
  loop.setFrozen(true);
  assert.equal(callback, null);
  loop.setFrozen(false);
  const stopped = updates;
  callback(20_000);
  assert.equal(updates, stopped);
});


test('the last place survives closing and a blocked popup keeps the chosen layout', () => {
  const detached = loadDock({ preferred: 'window' });
  detached.api.toggle();
  assert.match(detached.popup.location.href, /place=window/);
  const port = detached.connect(false);
  detached.popup.closed = true;
  detached.send(port, { type: 'unload' });
  assert.equal(detached.local.get('starport-world-place'), 'window');

  const initial = loadDock({ preferred: 'window', blocked: true });
  initial.api.toggle();
  assert.equal(initial.local.get('starport-world-place'), 'window');
  assert.equal(initial.toasts.length, 1);
  const split = loadDock({ preferred: 'split', blocked: true });
  split.api.toggle();
  assert.equal(split.dock.hidden, false);
  const fromEmbed = split.connect();
  split.send(fromEmbed, { type: 'dock', place: 'window' });
  assert.equal(split.dock.hidden, false);
  assert.equal(split.local.get('starport-world-place'), 'split');
});

test('the dock delivers each snapshot once and returns it to a fresh iframe', () => {
  const f = loadDock();
  const snapshot = { version: 1, capturedAt: f.now(), roomId: 'default', player: { x: 14, y: 20 } };
  f.api.open('full');
  const fromEmbed = f.connect();
  f.send(fromEmbed, { type: 'dock', place: 'window', snapshot });
  const release = fromEmbed.messages.at(-1);
  assert.equal(release.release, true);
  const fromPopup = f.connect(false);
  assert.deepEqual({ ...f.handshakes.at(-1).snapshot }, snapshot);
  f.connect(false);
  assert.equal(f.handshakes.at(-1).snapshot, undefined);
  const currentPopup = f.ports.at(-1);
  assert.notEqual(fromPopup, currentPopup);
  const reverse = { ...snapshot, capturedAt: f.now(), player: { x: 54, y: 70 } };
  f.send(currentPopup, { type: 'dock', place: 'split', snapshot: reverse });
  assert.equal(f.popup.closed, true);
  f.connect();
  assert.deepEqual({ ...f.handshakes.at(-1).snapshot }, reverse);
  f.connect();
  assert.equal(f.handshakes.at(-1).snapshot, undefined);
});

test('expired handoffs fail while older identifiers normalize to the same scene', () => {
  for (const issue of ['age', 'room']) {
    const f = loadDock();
    f.api.open('full');
    f.send(f.connect(), { type: 'dock', place: 'window',
      snapshot: { version: 1, capturedAt: f.now() - (issue === 'age' ? 20_001 : 0),
        roomId: issue === 'room' ? 'other' : 'default' } });
    f.connect(false);
    if (issue === 'age') assert.equal(f.handshakes.at(-1).snapshot, undefined);
    else assert.equal(f.handshakes.at(-1).snapshot.roomId, 'default');
  }
});

const popupSnapshot = f => ({
  version: 1, roomId: 'default', capturedAt: f.now(), player: { x: 400, y: 600 }, companions: [],
  planet: { time: 10800 },
});

test('popup suspension closes and focuses the prompt, then restores once after 20 seconds', () => {
  const f = loadDock({ preferred: 'window' });
  f.api.toggle();
  const snapshot = popupSnapshot(f);
  f.send(f.connect(false), { type: 'workbench', snapshot });
  assert.equal(f.popup.closed, true);
  assert.equal(f.button.getAttribute('aria-pressed'), 'false');
  assert.equal(f.focus(), 1);
  assert.equal(f.promptFocus(), 2); // opening the popup also releases the embedded view
  assert.equal(f.local.get('starport-world-place'), 'window');
  f.advance(20_001);
  f.block(true);
  f.api.toggle();
  assert.equal(f.popup.closed, true);
  f.block(false);
  f.api.toggle();
  f.connect(false);
  assert.deepEqual({ ...f.handshakes.at(-1).snapshot }, { ...snapshot, suspended: true });
  f.connect(false);
  assert.equal(f.handshakes.at(-1).snapshot, undefined);
});

test('suspended popup snapshots are consumed once or discarded after expiry', () => {
  for (const end of ['expiry', 'unload', 'pagehide', 'dock']) {
    const f = loadDock({ preferred: 'window' });
    f.api.toggle();
    const snapshot = popupSnapshot(f);
    f.send(f.connect(false), { type: 'workbench', snapshot });
    if (end === 'expiry') f.advance(86_400_001);
    else {
      f.local.set('starport-world-room', 'next');
      f.api.toggle();
      const port = f.connect(false);
      assert.deepEqual({ ...f.handshakes.at(-1).snapshot }, { ...snapshot, suspended: true });
      if (end === 'dock') f.send(port, { type: 'dock', place: 'split', snapshot: { ...snapshot, roomId: 'next' } });
      else if (end === 'unload') {
        f.popup.closed = true;
        f.send(port, { type: 'unload' });
      }
      else {
        f.popup.closed = true;
        f.send(port, { type: 'popup-pagehide' });
        for (const finish of f.timers.values()) finish();
      }
      f.local.delete('starport-world-room');
    }
    f.api.open('window');
    f.connect(false);
    assert.equal(f.handshakes.at(-1).snapshot, undefined, end);
  }
});

test('immersive popup ignores workbench suspension', () => {
  const f = loadDock({ preferred: 'window' });
  f.api.toggle();
  const port = f.connect(false);
  f.send(port, { type: 'immerse' });
  f.send(port, { type: 'workbench', snapshot: popupSnapshot(f) });
  assert.equal(f.popup.closed, false);
  assert.equal(f.focus(), 0);
  assert.equal(f.api.immersive, true);
});

test('split forwards only Escape from the prompt or a plain host control', () => {
  const f = loadDock({ preferred: 'split' });
  f.api.toggle();
  const port = f.connect();
  const src = f.frame.src;
  const press = (code = 'Escape', fields) => f.dispatch(f.win, 'keydown', {
    isTrusted: true, code, key: code, timeStamp: 200, ...fields,
  });
  f.doc.activeElement = { closest: () => null };
  for (const key of ['Tab', 'KeyW', 'ArrowLeft', 'KeyE', 'KeyR']) assert.equal(press(key), true);
  assert.equal(port.messages.length, 0);
  assert.equal(press(), false);
  f.doc.activeElement = f.prompt;
  assert.equal(press(), false);
  assert.equal(port.messages.filter(row => row.type === 'keydown').length, 2);
  f.send(port, { type: 'workbench' });
  assert.equal(f.dock.hidden, true);
  assert.equal(f.frame.src, src);
  assert.equal(f.local.get('starport-world-place'), 'split');
  assert.equal(f.promptFocus(), 1);
  assert.equal(press(), true);
});

test('split leaves Escape to host controls, overlays, resize and IME', () => {
  const f = loadDock({ preferred: 'split' });
  f.api.toggle();
  const port = f.connect();
  const press = fields => f.dispatch(f.win, 'keydown', {
    isTrusted: true, code: 'Escape', key: 'Escape', timeStamp: 200, ...fields,
  });
  f.doc.activeElement = { closest: () => ({}) };
  assert.equal(press(), true);
  f.doc.activeElement = f.prompt;
  for (const selector of ['dialog[open]', ':is(:popover-open), #mounted-folders-popover:not([hidden])']) {
    f.nodes.set(selector, {});
    assert.equal(press(), true);
    f.nodes.delete(selector);
  }
  f.context.StarportMusic = { isOpen: () => true };
  assert.equal(press(), true);
  delete f.context.StarportMusic;
  f.doc.querySelectorAll = () => [{ getClientRects: () => [1] }];
  assert.equal(press(), true);
  f.doc.querySelectorAll = () => [];
  assert.equal(press({ isComposing: true }), true);
  f.dispatch(f.doc, 'compositionstart', { target: f.prompt });
  assert.equal(press(), true);
  f.dispatch(f.doc, 'compositionend', { timeStamp: 180 });
  assert.equal(press(), true);
  f.dispatch(f.doc, 'focusout');
  f.dispatch(f.resizer, 'pointerdown', { pointerId: 3, button: 0, isPrimary: true });
  assert.equal(press({ timeStamp: 250 }), false);
  assert.equal(f.resizer.classList.contains('dragging'), false);
  assert.equal(port.messages.some(row => row.type === 'keydown'), false);
});
