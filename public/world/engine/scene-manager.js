import { Camera } from './camera.js';
import { ObjectPool } from './object-pool.js';

export const SCENE_SLOTS = Object.freeze({
  'living-room': '星港客厅', arena: '切磋', dungeon: '地下城', minigame: '小游戏',
});

const hubId = 'living-room';
const thenable = value => typeof value?.then === 'function';

function capabilities(id, overrides) {
  const hub = id === hubId;
  return Object.freeze({
    kind: hub ? 'hub' : 'activity', interruptPolicy: hub ? 'none' : 'pause',
    supportsBuild: hub,
    supportsMultiTouch: false, exclusiveMusic: false, ...overrides,
  });
}

const HUB_CAPABILITIES = capabilities(hubId);

class SceneScope {
  constructor(context, entry, token) {
    // Own the mutable scene resources while preserving legacy host field access.
    this.context = context;
    this.audio = new Set();
    this.token = token;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.keys = new Set();
    const camera = context.camera;
    this.camera = new Camera(camera?.worldWidth || 1, camera?.worldHeight || 1);
    if (camera?.width) this.camera.resize(camera.width, camera.height, camera.dpr, camera);
    this.viewport = { width: this.camera.width, height: this.camera.height, dpr: this.camera.dpr || 1 };
    this.pool = new ObjectPool(entry.poolCapacity ?? 128);
    this.disposers = [];
    this.live = true;
    this.mount = context.sceneOverlay?.ownerDocument.createElement('div');
    if (this.mount) {
      this.mount.dataset.scene = entry.id;
      this.mount.hidden = true;
      context.sceneOverlay.append(this.mount);
    }
    for (const key of Reflect.ownKeys(context)) {
      if (!(key in this)) Object.defineProperty(this, key, Object.getOwnPropertyDescriptor(context, key));
    }
  }
  onDispose(fn) {
    if (this.live) this.disposers.push(fn);
    else fn();
  }
  acquireExclusivePlayback(options) {
    if (!this.live || !this.context.acquireExclusivePlayback) return;
    const handle = this.context.acquireExclusivePlayback({ ...options, onPreempt: this.guard(options.onPreempt ?? (() => {})) });
    if (!handle) return;
    this.audio.add(handle);
    return { release: () => {
      if (this.audio.delete(handle)) handle.release();
    } };
  }
  guard(fn) { return (...args) => { if (this.live) return fn(...args); }; }
  dispose(report) {
    if (!this.live) return;
    this.live = false;
    this.controller.abort();
    for (let index = this.disposers.length - 1; index >= 0; index--) {
      try { this.disposers[index](); } catch (error) { report(error); }
    }
    this.disposers.length = 0;
    for (const handle of this.audio) {
      try { handle.release(); } catch (error) { report(error); }
    }
    this.audio.clear();
    this.keys.clear();
    this.pool.reset();
    this.mount?.remove();
  }
}

export class WorldRenderer {
  scenes = new Map();
  active = null;
  activeScope = null;
  pending = null;
  switchToken = 0;
  pauseReasons = new Set();
  globalPauseReasons = new Set();
  scenePauseReasons = new Set();
  fade = 0;
  shellState = null;
  viewport = null;

  constructor(context, { timeoutMs = 12_000 } = {}) {
    this.context = context;
    this.timeoutMs = timeoutMs;
  }
  register(scene) {
    this.addEntry(scene?.id, { scene, meta: scene?.capabilities });
  }
  registerLoader(id, loader, meta) {
    if (typeof loader !== 'function') throw new TypeError('Scene loader must be a function');
    this.addEntry(id, { loader, meta, poolCapacity: meta?.poolCapacity });
  }
  addEntry(id, entry) {
    if (!id || this.scenes.has(id)) throw new Error('Scene ID must be unique');
    this.scenes.set(id, { id, ...entry });
  }
  get activeCapabilities() { return this.activeScope?.capabilities ?? HUB_CAPABILITIES; }
  report = error => { this.context.reportError?.(error); };
  notifySceneChanged() {
    try { this.context.sceneChanged?.(this.active, this.activeScope); }
    catch (error) { this.report(error); }
  }

  clearCandidate(transition, reason) {
    clearTimeout(transition.timer);
    try { transition.scene?.exit?.(reason); } catch (error) { this.report(error); }
    finally { transition.scope.dispose(this.report); }
  }
  cancelPending(reason) {
    const transition = this.pending;
    if (!transition) return;
    this.pending = null;
    this.clearCandidate(transition, reason);
  }
  leave(reason) {
    const scene = this.active, scope = this.activeScope;
    this.active = this.activeScope = null;
    for (const reason of this.scenePauseReasons) {
      if (!this.globalPauseReasons.has(reason)) this.pauseReasons.delete(reason);
    }
    this.scenePauseReasons.clear();
    if (!scene) return;
    try { this.context.beforeSceneExit?.(scene, reason, scope); }
    catch (error) { this.report(error); }
    try { scene.exit?.(reason); }
    catch (error) { this.report(error); }
    finally { scope.dispose(this.report); }
  }
  shutdown(reason = 'pagehide') {
    ++this.switchToken;
    this.cancelPending(reason);
    this.leave(reason);
    this.pauseReasons.clear();
    this.globalPauseReasons.clear();
  }
  switchScene(id, params) {
    const entry = this.scenes.get(id);
    if (!entry) throw new RangeError('Scene is not registered: ' + id);
    const token = ++this.switchToken;
    this.cancelPending('superseded');
    if (this.switchToken !== token) return entry.loader ? Promise.resolve(false) : false;
    if (id === hubId && this.active?.id === hubId && this.activeScope) {
      this.notifySceneChanged();
      return true;
    }
    const scope = new SceneScope(this.context, entry, token);
    const transition = { id, token, scope, capabilities: capabilities(id, entry.meta), interruptions: new Set(this.globalPauseReasons) };
    scope.capabilities = transition.capabilities;
    this.pending = transition;
    // Hooks can reenter switchScene synchronously before returning a promise.
    let abortTransition;
    const canceled = new Promise(resolve => {
      abortTransition = () => resolve(false);
      scope.signal.addEventListener('abort', abortTransition, { once: true });
    });
    const unlisten = () => scope.signal.removeEventListener('abort', abortTransition);
    const current = () => this.pending === transition && this.switchToken === token && scope.live;
    const fail = error => {
      if (!current()) return false;
      this.cancelPending('failed');
      this.report(error);
      if (this.switchToken !== token) return false;
      if (id !== hubId && this.scenes.has(hubId)) this.switchScene(hubId);
      else this.notifySceneChanged();
      return false;
    };
    const commit = () => {
      if (!current()) return false;
      clearTimeout(transition.timer);
      if (this.viewport) {
        Object.assign(scope.viewport, this.viewport);
        scope.camera.resize(this.viewport.width, this.viewport.height, this.viewport.dpr, this.viewport);
        transition.scene.resize?.(scope.viewport);
      }
      if (this.shellState) transition.scene.syncShellState?.(this.shellState);
      if (transition.capabilities.interruptPolicy !== 'none') {
        for (const reason of transition.interruptions) {
          transition.scene.pause?.(reason);
          if (!this.globalPauseReasons.has(reason)) transition.scene.resume?.(reason);
        }
      }
      if (!current()) return false;
      this.pending = null;
      this.active = transition.scene;
      this.activeScope = scope;
      scope.capabilities = transition.capabilities;
      if (scope.mount) scope.mount.hidden = false;
      this.fade = scope.capabilities.kind === 'hub' ? .18 : 0;
      this.notifySceneChanged();
      return true;
    };
    const wait = (result, next) => thenable(result) ? Promise.resolve(result).then(value => {
      if (!current()) return false;
      return next(value);
    }) : current() ? next(result) : false;
    const prepare = scene => {
      if (!scene || scene.id !== id) throw new Error('Invalid scene: ' + id);
      transition.scene = scene;
      transition.capabilities = capabilities(id, { ...entry.meta, ...scene.capabilities });
      scope.capabilities = transition.capabilities;
      if (scope.capabilities.interruptPolicy === 'abort-to-hub' && transition.interruptions.has('attention')) {
        this.switchScene(hubId);
        return false;
      }
      return wait(scene.prepare?.(scope, params, scope.signal), () => {
        this.leave('switch');
        if (!current()) return false;
        return wait(scene.enter?.(scope, params), commit);
      });
    };

    try {
      const result = wait(entry.loader ? entry.loader(scope.signal) : entry.scene, prepare);
      if (!thenable(result)) {
        unlisten();
        return entry.loader ? Promise.resolve(result) : result;
      }
      if (current()) {
        transition.timer = setTimeout(() => fail(new Error('场景加载超时')), this.timeoutMs);
        this.context.sceneLoading?.(id);
      }
      return Promise.race([result.catch(fail), canceled]).finally(unlisten);
    } catch (error) {
      const failed = fail(error);
      unlisten();
      return entry.loader ? Promise.resolve(failed) : failed;
    }
  }
  setPaused(reason, enabled) { this.updatePause(this.globalPauseReasons, reason, enabled, true); }
  setScenePaused(scope, reason, enabled) {
    if (!scope || this.activeScope !== scope) return;
    this.updatePause(this.scenePauseReasons, reason, enabled, false);
  }
  updatePause(reasons, reason, enabled, global) {
    if (reasons.has(reason) === enabled) return;
    if (enabled) {
      reasons.add(reason);
      if (global) this.pending?.interruptions.add(reason);
    } else reasons.delete(reason);
    const paused = this.globalPauseReasons.has(reason) || this.scenePauseReasons.has(reason);
    if (this.pauseReasons.has(reason) === paused) return;
    if (paused) this.pauseReasons.add(reason);
    else this.pauseReasons.delete(reason);
    if (enabled && reason === 'attention' &&
        [this.activeScope?.capabilities, this.pending?.capabilities].some(row => row?.interruptPolicy === 'abort-to-hub')) {
      this.switchScene(hubId);
      return;
    }
    if (!this.active || this.activeCapabilities.interruptPolicy === 'none') return;
    if (enabled) {
      this.cancelInput();
      this.active.pause?.(reason);
    } else this.active.resume?.(reason);
  }
  fixedUpdate(dt) {
    if (this.activeCapabilities.kind === 'hub' || !this.pauseReasons.size) this.active?.fixedUpdate?.(dt);
    this.fade = Math.max(0, this.fade - dt);
  }
  render(ctx, alpha) {
    this.active?.render?.(ctx, alpha);
    if (this.fade > 0) {
      ctx.save();
      ctx.resetTransform();
      ctx.fillStyle = 'rgba(21,17,35,' + (this.fade / .18) + ')';
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.restore();
    }
  }
  resize(viewport) {
    this.viewport = viewport;
    const scope = this.activeScope;
    if (!scope) return;
    Object.assign(scope.viewport, viewport);
    scope.camera.resize(viewport.width, viewport.height, viewport.dpr, viewport);
    this.active.resize?.(scope.viewport);
  }
  cancelInput() {
    if (this.activeScope) this.context.cancelScenePointers?.(this.activeScope);
    this.activeScope?.keys.clear();
    this.active?.cancelInput?.();
  }
  dispatch(method, ...args) {
    if (this.pending || (this.activeCapabilities.kind !== 'hub' && this.pauseReasons.size)) return;
    return this.active?.[method]?.(...args);
  }
  handlePointerDown(...args) { return this.dispatch('handlePointerDown', ...args); }
  handlePointerMove(...args) { return this.dispatch('handlePointerMove', ...args); }
  handlePointerUp(...args) { return this.dispatch('handlePointerUp', ...args); }
  handlePointerCancel(...args) { return this.active?.handlePointerCancel?.(...args); }
  handleWheel(...args) { return this.dispatch('handleWheel', ...args); }
  handleKeyDown(event) {
    const scope = this.activeScope;
    const handled = this.dispatch('handleKeyDown', event);
    if (handled && this.activeScope === scope) scope.keys.add(event.code);
    return handled;
  }
  handleKeyUp(event) {
    this.activeScope?.keys.delete(event.code);
    return this.active?.handleKeyUp?.(event);
  }
  syncShellState(state) {
    this.shellState = state;
    this.active?.syncShellState?.(state);
  }
}
