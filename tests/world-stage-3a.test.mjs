import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { WorldRenderer } from '../public/world/engine/scene-manager.js';
import { ObjectPool } from '../public/world/engine/object-pool.js';
import { attentionKinds, createHostAttention, resolveAttentionTarget } from '../public/world/shell/host-attention.js';
import { createHostContextQueue } from '../public/world/shell/host-context.js';
import { createScenePointers } from '../public/world/shell/scene-pointers.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(timeoutMs = 25) {
  const mounts = new Set();
  const errors = [];
  const overlay = {
    ownerDocument: { createElement: () => ({ dataset: {}, remove() { mounts.delete(this); } }) },
    append(node) { mounts.add(node); },
  };
  const renderer = new WorldRenderer({ sceneOverlay: overlay, reportError: error => errors.push(error.message), legacy: true }, { timeoutMs });
  const hub = { id: 'living-room', enter(scope) { this.scope = scope; } };
  renderer.register(hub);
  assert.equal(renderer.switchScene('living-room'), true);
  return { renderer, hub, mounts, errors };
}

test('sync registration commits on-stack and exposes legacy fields with per-scene resources', () => {
  const { renderer, hub, mounts } = fixture();
  const activity = { id: 'arena', enter(scope, params) { this.scope = scope; assert.equal(params, 4); } };
  renderer.register(activity);
  assert.equal(hub.scope.legacy, true);
  assert.equal(renderer.switchScene('arena', 4), true);
  assert.equal(renderer.active, activity);
  assert.notEqual(hub.scope.keys, activity.scope.keys);
  assert.notEqual(hub.scope.camera, activity.scope.camera);
  assert.notEqual(hub.scope.pool, activity.scope.pool);
  assert.equal(hub.scope.signal.aborted, true);
  assert.equal(mounts.size, 1);
});

test('async prepare precedes hub exit, and a superseded enter cleans up exactly its own scope', async () => {
  const { renderer, hub, mounts } = fixture(1000);
  const prepare = deferred(), enter = deferred();
  let entered, exited = 0;
  renderer.registerLoader('arena', async () => ({
    id: 'arena', prepare(scope) { entered = scope; return prepare.promise; },
    enter() { return enter.promise; }, exit() { exited++; },
  }));
  const pending = renderer.switchScene('arena');
  assert.equal(renderer.active, hub);
  await Promise.resolve();
  assert.equal(renderer.active, hub);
  assert.equal(entered.mount.hidden, true);
  prepare.resolve();
  await Promise.resolve();
  renderer.registerLoader('dungeon', async () => ({ id: 'dungeon' }));
  assert.equal(await renderer.switchScene('dungeon'), true);
  const committed = renderer.activeScope;
  enter.resolve();
  assert.equal(await pending, false);
  assert.equal(renderer.active.id, 'dungeon');
  assert.equal(renderer.activeScope, committed);
  assert.equal(committed.signal.aborted, false);
  assert.equal(entered.signal.aborted, true);
  assert.equal(exited, 1);
  assert.equal(mounts.size, 1);
});

test('rejected imports and prepares, failed enter and hung transitions recover the hub', async () => {
  const { renderer, hub, mounts, errors } = fixture();
  renderer.registerLoader('broken', () => Promise.reject(new Error('import failed')));
  renderer.registerLoader('prepare', async () => ({ id: 'prepare', async prepare() { throw new Error('prepare failed'); } }));
  renderer.registerLoader('enter', async () => ({ id: 'enter', enter() { throw new Error('enter failed'); }, exit() { throw new Error('exit failed'); } }));
  renderer.registerLoader('timeout', () => new Promise(() => {}));
  for (const id of ['broken', 'prepare', 'enter', 'timeout']) {
    assert.equal(await renderer.switchScene(id), false);
    assert.equal(renderer.active, hub);
    assert.equal(renderer.pending, null);
    assert.equal(mounts.size, 1);
  }
  assert.deepEqual(errors, ['import failed', 'prepare failed', 'exit failed', 'enter failed', '场景加载超时']);
  const hung = renderer.switchScene('timeout');
  renderer.switchScene('living-room');
  assert.equal(await hung, false);
  assert.equal(renderer.active, hub);
});

test('attention aborts interludes and remembers overlapping pause reasons for activities', async () => {
  const { renderer, hub, mounts } = fixture();
  renderer.registerLoader('cutscene', async () => ({ id: 'cutscene' }), { kind: 'interlude', interruptPolicy: 'abort-to-hub' });
  assert.equal(await renderer.switchScene('cutscene'), true);
  const scope = renderer.activeScope;
  renderer.setPaused('attention', true);
  assert.equal(renderer.active, hub);
  assert.ok(scope.signal.aborted && mounts.size === 1);
  assert.equal(await renderer.switchScene('cutscene'), false);
  const calls = [];
  renderer.register({ id: 'arena', pause: reason => calls.push(reason), resume: reason => calls.push('-' + reason) });
  renderer.switchScene('arena');
  renderer.setPaused('system-overlay', true);
  renderer.setPaused('system-overlay', false);
  assert.deepEqual([...renderer.pauseReasons], ['attention']);
  renderer.setPaused('attention', false);
  assert.deepEqual(calls, ['attention', 'system-overlay', '-system-overlay', '-attention']);
});

test('20 cycles release mounts, signal listeners, owned timers and nodes, and discard stale callbacks', async () => {
  const { renderer, mounts } = fixture();
  const nodes = new Set(), timers = new Set();
  const events = new EventTarget();
  let signal, late;
  let fired = 0;
  renderer.registerLoader('minigame', async () => ({
    id: 'minigame',
    enter(scope) {
      signal = scope.signal;
      late = scope.guard(() => fired++);
      const timer = setInterval(late, 60_000);
      timers.add(timer);
      const node = { disconnect() { nodes.delete(this); } };
      nodes.add(node);
      events.addEventListener('press', late, { signal });
      scope.onDispose(() => { clearInterval(timer); timers.delete(timer); node.disconnect(); });
      assert.ok(scope.pool.take());
      assert.equal(scope.pool.capacity, 128);
    },
  }));
  for (let i = 0; i < 20; i++) {
    assert.equal(await renderer.switchScene('minigame'), true);
    assert.equal(mounts.size, 1);
    renderer.switchScene('living-room');
    late();
    assert.ok(signal.aborted);
    assert.equal(mounts.size, 1);
    assert.equal(getEventListeners(events, 'press').length, 0);
    assert.equal(nodes.size, 0);
    assert.equal(timers.size, 0);
  }
  assert.equal(fired, 0);
  renderer.shutdown();
  assert.equal(mounts.size, 0);
  const pool = new ObjectPool(1, () => ({ stable: true }));
  const entry = pool.take();
  assert.equal(pool.take(), null);
  pool.reset();
  assert.equal(pool.take(), entry);
});

test('attention distinguishes approval and question payloads from unrelated runs', () => {
  assert.deepEqual([...attentionKinds({ chatId: 'a', awaitingApproval: ['b'], asking: ['b'] })], []);
  assert.deepEqual([...attentionKinds({ chatId: 'a', run: { approvals: [{ kind: 'question' }, { kind: 'permission' }] } })].sort(),
    ['approval', 'question']);
});

test('music-only pause belongs to its scope, with global interruption preserved across commits', () => {
  const { renderer } = fixture();
  renderer.register({ id: 'music', capabilities: { exclusiveMusic: true } });
  let frames = 0;
  renderer.register({ id: 'arena', fixedUpdate() { frames++; } });
  renderer.switchScene('music');
  const playing = renderer.activeScope;
  renderer.setScenePaused(playing, 'audio-focus', true);
  renderer.switchScene('living-room');
  renderer.switchScene('arena');
  renderer.setScenePaused(playing, 'audio-focus', true);
  renderer.fixedUpdate(1 / 60);
  assert.equal(frames, 1);
  renderer.switchScene('music');
  renderer.setScenePaused(renderer.activeScope, 'audio-focus', true);
  renderer.setPaused('attention', true);
  renderer.switchScene('living-room');
  renderer.switchScene('arena');
  renderer.fixedUpdate(1 / 60);
  assert.deepEqual([...renderer.pauseReasons], ['attention']);
  assert.equal(frames, 1);
  renderer.setPaused('attention', false);
  renderer.fixedUpdate(1 / 60);
  assert.equal(frames, 2);
});

test('enter and prepare may synchronously return to the hub before yielding a pending promise', { timeout: 500 }, async () => {
  for (const hook of ['prepare', 'enter']) {
    const { renderer, hub, mounts } = fixture();
    const never = deferred();
    let loading = 0;
    renderer.context.sceneLoading = () => loading++;
    renderer.register({ id: 'reentrant', [hook]() {
      assert.equal(renderer.switchScene('living-room'), true);
      return never.promise;
    } });
    assert.equal(await renderer.switchScene('reentrant'), false);
    assert.equal(renderer.active, hub);
    assert.equal(renderer.pending, null);
    assert.equal(loading, 0);
    assert.equal(mounts.size, 1);
  }
});

test('a post-commit sceneChanged failure is reported with the successful switch intact', async () => {
  const { renderer, errors } = fixture();
  renderer.context.sceneChanged = () => { throw new Error('shell notification failed'); };
  renderer.registerLoader('arena', async () => ({ id: 'arena' }));
  assert.equal(await renderer.switchScene('arena'), true);
  assert.equal(renderer.active.id, 'arena');
  assert.equal(renderer.activeScope.live, true);
  assert.deepEqual(errors, ['shell notification failed']);
});

test('canvas captures are only released and dispatched to their owning scene generation', () => {
  const captured = new Set(), released = [];
  const canvas = {
    setPointerCapture: id => captured.add(id),
    hasPointerCapture: id => captured.has(id),
    releasePointerCapture(id) { captured.delete(id); released.push(id); },
  };
  const tracker = createScenePointers(canvas);
  const old = { token: 1, live: true }, next = { token: 2, live: true };
  const down = { pointerId: 4, type: 'pointerdown' };
  tracker.capture(down, old);
  tracker.capture({ ...down, pointerId: 7 }, old);
  assert.equal(tracker.owns(down, next), false);
  const hover = { ...down, type: 'pointermove', buttons: 0, pointerType: 'mouse' };
  assert.equal(tracker.canMove(hover, old), true);
  assert.equal(tracker.canMove(hover, next), false);
  tracker.cancel(old);
  assert.deepEqual(released, [4, 7]);
  assert.equal(tracker.canMove(hover, next), true);
  assert.equal(tracker.canMove({ ...hover, buttons: 1 }, next), false);
  assert.equal(tracker.canMove({ ...hover, pointerType: 'touch' }, next), false);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    assert.equal(tracker.finish({ ...down, type }, next), false);
  }
  tracker.capture(down, next);
  assert.equal(tracker.finish({ ...down, type: 'lostpointercapture' }, next), false);
  assert.equal(tracker.finish({ ...down, type: 'pointerup' }, next), true);
  assert.deepEqual(released, [4, 7, 4]);
});

test('desk attention resolves from the parent conversation and force-exit closes an unresolved dialog', async () => {
  const state = { roomId: 'a', hubState: { chats: [
    { id: 'parent', title: 'Work', group_id: 'b' },
    { id: 'desk', title: 'Work', options: { desk: {} } },
  ], groups: [{ id: 'b', name: 'Room B' }] }, worldState: {
    deskChats: [],
    attentionTargets: [{ chatId: 'desk', parentChatId: 'parent', roomId: 'b' }],
  } };
  const nodes = new Map();
  const dialog = {
    open: false,
    querySelector(key) {
      if (!nodes.has(key)) nodes.set(key, { focus() {} });
      return nodes.get(key);
    },
    showModal() { this.open = true; },
    close() { this.open = false; },
    addEventListener() {},
  };
  let active = true, paused, english = false;
  const translations = { 等待审批: 'Waiting for approval', 立即处理: 'Handle now', 返回客厅: 'Return to the living room' };
  const processed = [];
  const attention = createHostAttention({
    dialog, state: () => state, active: () => active, setPaused: value => { paused = value; },
    process: async target => { processed.push(target); return true; }, closeOverlays() {},
    returnToHub() { active = false; attention.update(); }, report: assert.fail,
    translate: text => english ? translations[text] || text : text,
  });
  assert.deepEqual(resolveAttentionTarget(state, 'desk'),
    { chat: state.hubState.chats[0], chatId: 'desk' });
  attention.reconcile({ awaitingApproval: ['desk'] });
  assert.equal(nodes.get('[data-process]').textContent, '立即处理');
  english = true;
  attention.localize();
  assert.equal(nodes.get('h2').textContent, 'Waiting for approval');
  assert.equal(nodes.get('[data-process]').textContent, 'Handle now');
  assert.equal(nodes.get('[data-return]').textContent, 'Return to the living room');
  await nodes.get('[data-process]').onclick();
  assert.equal(processed[0].chatId, 'desk');
  attention.reconcile({ asking: ['unknown'] });
  assert.equal(nodes.get('[data-process]').disabled, true);
  assert.equal(dialog.open, true);
  nodes.get('[data-return]').onclick();
  assert.equal(active, false);
  assert.equal(dialog.open, false);
  assert.equal(paused, true, 'the unresolved reminder persists independently of the modal');
});

test('embedded parent room updates collapse to the latest context during an activity', () => {
  let inHub = false;
  const applies = [];
  const queue = createHostContextQueue({ canApply: () => inHub, apply: context => applies.push(context) });
  assert.equal(queue.receive({ roomId: 'b', chatId: 'old' }), false);
  queue.receive({ roomId: 'c', chatId: 'current' });
  assert.equal(queue.roomId, 'c');
  assert.deepEqual(applies, []);
  inHub = true;
  assert.equal(queue.flush(), true);
  assert.equal(queue.flush(), false);
  assert.deepEqual(applies, [{ roomId: 'c', chatId: 'current' }]);
  assert.equal(queue.roomId, undefined);
});
