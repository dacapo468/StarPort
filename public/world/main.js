import { $, api, channel, desktopFullscreen, isEmbedded, params, subscribeHub } from './shell/api.js';
import { newLayoutId, patchFurniturePosition } from './shell/layout-drafts.js';
import { createStore } from './shell/store.js';
import { requestLifetime, untilAbort } from './shell/request-lifetime.js';
import { isChatComposition, mountLightChat } from './shell/light-chat.js';
import { mountPocket } from './shell/pocket.js';
import { actionForCode } from './keybinds.js';
import { BLUR_FPS_KEY, detachedTargetFps, normalizeBlurFps } from './shell/window-preferences.js';
import { validWorldSnapshot } from './scenes/room-snapshot.js';
import { mountActionDebug } from './shell/debug-console.js';
import { mountOverlays } from './shell/overlays.js';
import { KEYBIND_STORAGE_KEY, MOVEMENT_STORAGE_KEY, companionRigBase, normalizeMovementStyle, parseSavedKeybinds, readPlayerSkinId,
  companionPortrait, stableCompanionIdentity, resolveCompanionSpriteSet, resolvePlayerSkin, resolveCharacterRig, resolveTietiePair } from './catalog.js';
import { createAssetQueue } from './engine/asset-queue.js';
import { WORLD_ART_PACK_ID, worldAssetPack } from './art-packages.js';
import { assetImageUrls, loadAssetImage, setAssetThumbnail, supportsWebp } from './engine/asset-images.js';
import { maskEdgeFor, sampleAlphaMask } from './engine/alpha-mask.js';
import { DEFAULT_FURNITURE, FLOOR, FURNITURE_2D, bondAssetUrl, bondVoiceUrl, furnitureDefinition, hasReachableHost, nearestPlacement, placementIssue, roomFurniture } from './engine/room-geometry.js';
import { createLoop } from './engine/loop.js';
import { Camera } from './engine/camera.js';
import { WorldRenderer } from './engine/scene-manager.js';
import { createMinigames } from './shell/minigames.js';
import { modalText as tr } from './shell/world-modal.js';
import { createBondJournal } from './shell/bond-journal.js';
import { BOND_DISCOVERIES, BOND_LEVELS, bondVoicePath, hasCustomCallUser, keepsakeLabel, memoryBase, recordedMemory, resolvePersonality } from './engine/bond-pack.js';
import { companionBusy } from './engine/intimacy-actions.js';
import { attentionKinds, createHostAttention, resolveAttentionTarget } from './shell/host-attention.js';
import { createHostContextQueue } from './shell/host-context.js';
import { createScenePointers } from './shell/scene-pointers.js';
import { LivingRoomScene, ROOM_WIDTH, ROOM_HEIGHT } from './scenes/living-room.js';

import { createWorldSound, voiceProfile } from './engine/sound.js';
import { createWorldHooks, companionIdentity } from './engine/world-hooks.js';
import { createAudioLease } from './shell/audio-lease.js';

import { createPlanetController } from './shell/planet-controller.js';
import { mountPlanetSettings } from './shell/planet-settings.js';

if (!isEmbedded) document.documentElement.classList.add('world-standalone');

export const worldHooks = createWorldHooks();
const canvas = $('#world-canvas');
const scenePointers = createScenePointers(canvas);
const ctx = canvas.getContext('2d');
let camera = new Camera(ROOM_WIDTH, ROOM_HEIGHT);
const keyReleases = new Map();
const scene = new LivingRoomScene();
function cueSpace(actor, ambient) {
  if (!actor) return {};
  const pan = Math.max(-.28, Math.min(.28, ((actor.x - camera.x) * camera.scale / (camera.width / 2) || 0) * .28));
  const separation = ambient ? Math.hypot(actor.x - scene.player.x, actor.y - scene.player.y) : 0;
  return { pan, distance: Math.max(0, Math.min(1, (separation - 105) / 490)) };
}
const assets = new Map();
const rigs = new Map();
const motion = matchMedia('(prefers-reduced-motion: reduce)');
let overlays;
let planetUi;
let hostPort;
let pendingSnapshot;
let resolveHostConnection;
const hostConnected = new Promise(resolve => { resolveHostConnection = resolve; });
const blurFps = $('#world-blur-fps');
try { blurFps.value = normalizeBlurFps(localStorage.getItem(BLUR_FPS_KEY)); } catch { blurFps.value = '60'; }
blurFps.onchange = () => {
  blurFps.value = normalizeBlurFps(blurFps.value);
  try { localStorage.setItem(BLUR_FPS_KEY, blurFps.value); } catch {}
  syncLoop();
};
let hostHidden = isEmbedded && window.parent.StarportWorldDock?.isEmbedVisible?.() === false;
let attention;
const hostKeys = new WeakSet();
const sendHost = data => {
  if (!hostPort) return false;
  hostPort.postMessage(data);
  return true;
};
let drag;
let gesture;
let hubPosition;
let sceneInputSince = 0;
let ready = false;
let disposed = false;
let suspended = false;
let attentionVersion = 0;
let attentionPending = false;
const presenceWindowId = newLayoutId();
let presenceSequence = 0;
let presenceLeaseId = 0;
let presenceLease = null;
let colors;
const lifecycle = new AbortController();
const listenOptions = { signal: lifecycle.signal };
const hostId = params.get('host');
const approvalOutstanding = () => !!(app.hubState.asking?.length || app.hubState.awaitingApproval?.length);
const sound = createWorldSound();
try { localStorage.removeItem('starport-world-ambiance'); } catch {}
const audioLease = createAudioLease({
  sound, embedded: isEmbedded, hostId,
  state: () => ({ overlay: !ready || overlayOpen() || localInputFocused(), switching: !!renderer.pending, building: app.mode === 'build',
    activity: renderer.activeCapabilities.exclusiveMusic, activitySfx: renderer.activeCapabilities.activitySfx, approval: attention?.blocking ?? approvalOutstanding() }),
  onActivityLoss() { setAudioFocusBlocked(true); },
  onPlaybackInvalidated() { scene.clearPendingCompletionFeedback(); },
  onChange() {
    if (!hostHidden && scene.context) {
      scene.setAmbiance(audioLease.settings.ambiance);
      scene.reconcileSocial();
    }
    renderAudioControls();
    setAudioFocusBlocked(!audioLease.activityAllowed);
    notifyWorldPluginState();
  },
});

const worldPluginListeners = new Set();
const deskOrnaments = new Map();
let lastDeskTransform = null;
function notifyWorldPluginState() {
  for (const listener of worldPluginListeners) {
    try { listener(); } catch {}
  }
}
function worldCircleToClientRect(circle) {
  if (!circle || !canvas.width || !canvas.height) return null;
  const rect = canvas.getBoundingClientRect();
  const { scale, offset } = camera;
  const cx = rect.left + circle.x * scale + offset.x;
  const cy = rect.top + circle.y * scale + offset.y;
  const r = Math.max(14, (circle.radius || 18) * scale);
  return { left: cx - r, right: cx + r, top: cy - r, bottom: cy + r, width: r * 2, height: r * 2 };
}
function hitDeskOrnament(worldPoint) {
  if (!lastDeskTransform || !deskOrnaments.size || app.mode !== 'roam') return null;
  for (const entry of [...deskOrnaments.values()].reverse()) {
    try {
      if (entry.hitTest?.(worldPoint, lastDeskTransform)) return entry;
    } catch {}
  }
  return null;
}
function repaintPluginFrame() {
  if (ready && !disposed && !suspended && !hostHidden && !document.hidden && renderer.active === scene && !renderer.pending) {
    renderFrozen();
  }
}
globalThis.StarportWorldPluginHost = {
  getAudioState() {
    const s = audioLease.settings;
    const hidden = Boolean(disposed || suspended || hostHidden || document.hidden);
    let focused = document.hasFocus();
    if (isEmbedded) {
      try {
        focused = focused && window.parent.document.hasFocus() &&
          window.parent.document.activeElement === window.frameElement;
      } catch {}
    }
    const muted = Boolean(s.muted || s.ambiance === 'quiet' || s.volume <= 0 || s.sfxVolume <= 0);
    const gain = muted ? 0 : Math.max(0, Math.min(1, s.volume * s.sfxVolume));
    return { muted, hidden, visible: !hidden, focused: !hidden && focused, gain };
  },
  onStateChange(fn) {
    if (typeof fn !== 'function') return () => {};
    worldPluginListeners.add(fn);
    return () => worldPluginListeners.delete(fn);
  },
  registerDeskOrnament(spec = {}) {
    const id = String(spec.id || '');
    if (!id) return null;
    const entry = {
      ...spec,
      id,
      animating: Boolean(spec.animating),
    };
    deskOrnaments.set(id, entry);
    if (ready) syncLoop();
    repaintPluginFrame();
    return {
      setAnimating(next) {
        const flag = Boolean(next);
        if (entry.animating === flag) return;
        entry.animating = flag;
        if (ready) syncLoop();
        repaintPluginFrame();
      },
      repaint: repaintPluginFrame,
      getScreenRect: () => worldCircleToClientRect(entry.getAnchor?.(lastDeskTransform)),
      dispose() {
        if (deskOrnaments.get(id) !== entry) return;
        deskOrnaments.delete(id);
        if (canvas.dataset.deskOrnament === id) delete canvas.dataset.deskOrnament;
        if (ready) syncLoop();
        repaintPluginFrame();
      },
    };
  },
  notifyCompanion({ text, duration = 3.8, tone = 'soft' } = {}) {
    if (!ready || disposed || suspended || hostHidden || renderer.active !== scene || renderer.pending ||
        app.mode === 'build' || typeof text !== 'string' || !text.trim()) return null;
    const candidates = scene.companions.filter(actor =>
      !actor.resident?.welcome &&
      actor.activity?.type === 'idle' &&
      !companionBusy(scene, actor) &&
      !(actor.reaction?.until > scene.time && !actor.reaction.autonomous));
    if (!candidates.length) return null;
    candidates.sort((a, b) =>
      Math.hypot(a.x - scene.player.x, a.y - scene.player.y) -
      Math.hypot(b.x - scene.player.x, b.y - scene.player.y));
    const actor = candidates[0];
    const facing = Math.sign(scene.player.x - actor.x);
    if (facing) actor.facing = facing;
    scene.startInteractionBeat(actor, 'greet', 1.15, { autonomous: true, slot: 'happy' });
    const created = {
      ...scene.showBubble(
        actor,
        'plugin',
        { text: text.trim().slice(0, 48), duration: Math.min(4, Math.max(0.5, Number(duration) || 3.6)), tone },
        { translate: false },
      ),
      autonomous: true,
    };
    actor.reaction = created;
    if (!document.hidden) renderFrozen();
    return () => {
      if (actor.reaction === created) {
        actor.reaction = null;
        if (!disposed && !hostHidden && !document.hidden && renderer.active === scene) renderFrozen();
      }
    };
  },
};
queueMicrotask(() => {
  window.dispatchEvent(new CustomEvent('starport-world-host-ready'));
});

const store = createStore({
  changed: sync,
  allowLayout(items, roomId = app.roomId) {
    if (!ready || renderer.active !== scene || roomId !== app.roomId || hasReachableHost(items, scene.playerFloorPoint)) return true;
    overlays.showToast(tr('请留出从当前位置走到电脑的通道'));
    return false;
  },
  toast: text => overlays?.showToast(tr(text)),
});
const { app } = store;
const planet = createPlanetController({
  storage: localStorage,
  request: (path, signal, beforeAttempt) => navigator.onLine === false
    ? Promise.reject(new Error('Offline'))
    : api(path, 'GET', undefined, false, { signal, beforeAttempt }),
  update(environment, lighting) {
    app.lighting = lighting;
    audioLease.setWeather(environment.weather);
    const previous = scene.environment;
    const visualChanged = !previous || environment.from !== previous.from || environment.to !== previous.to ||
      environment.blend !== previous.blend || environment.weather !== previous.weather;
    scene.setEnvironment(environment, lighting);
    if (viewport.dataset.sceneLighting !== lighting) viewport.dataset.sceneLighting = lighting;
    if (viewport.dataset.scenePhase !== environment.phase) viewport.dataset.scenePhase = environment.phase;
    if (viewport.dataset.sceneWeather !== environment.weather) viewport.dataset.sceneWeather = environment.weather;
    planetUi?.refresh();
    if (visualChanged && !suspended && !document.hidden && renderer.active === scene && !renderer.pending) renderFrozen();
  },
});
const renderer = new WorldRenderer({
  camera, canvas, assets, rigs, get motion() { return !motion.matches; }, interact, api,
  sceneOverlay: $('#scene-overlay'),
  reportError: handleError,
  returnToHub,
  restart: restartRound,
  focusViewport,
  resetInputEpoch: advanceSceneInputSince,
  getActivityAudioPermission() { return audioLease.activityVolume; },
  getActivityEffectVolume() { return audioLease.activityEffectVolume; },
  onActivityEffectRevoked(callback) { return audioLease.onActivityEffectRevoked(callback); },
  acquireExclusivePlayback(options) {
    return globalThis.StarportMusic?.acquireExclusivePlayback?.({ canResume: canRestoreRoomMusic, ...options });
  },
  cancelScenePointers(scope) { scenePointers.cancel(scope); },
  beforeSceneExit(old, reason, scope) {
    actionDebug.suspend();
    audioLease.invalidatePlayback();
    scene.cancelSocial();
    planet.setActive(false);
    scene.clearEnvironmentBubbles();
    scenePointers.cancel(scope);
    if (old === scene && reason === 'switch') {
      const { x, y } = scene.playerFloorPoint;
      hubPosition = { roomId: scene.state?.roomId, x, y };
      stopBondPresence();
      audioLease.releaseSpatialGain();
    }
    cancelRoomInput();
  },
  sceneChanged: onSceneChanged,
  sceneLoading() { audioLease.invalidatePlayback(); syncSceneChrome(); attention.update(); syncLoop(); },
  toast: text => overlays.showToast(tr(text)),
  itemAction: action => pocket.act(action),
  capturePocketMemory: actor => captureMemorySnapshot(actor),
  assetReady: renderFrozen,
  assetMetadata: id => assetEntries.get(id),
  requestPoseAsset,
  musicPlaying: () => globalThis.StarportMusic?.isPlaying(),
  hooks: worldHooks,
  bondClockActive: () => ready && !disposed && !suspended && !hostHidden &&
    !document.hidden && renderer.active === scene && !renderer.pending && !overlayOpen(),
  lightChatPaused: () => attentionPending || overlayOpen(),
  keepChatBubbles: () => lightChat.opened && !overlayOpen() && !approvalOutstanding() && !attentionPending &&
    !hostHidden && !suspended && !document.hidden,
  get sessionStorage() { return window.sessionStorage; },
  language: () => globalThis.StarportI18n?.language,
  translate: (text, values) => globalThis.StarportI18n?.t(text, values) ?? text,
  greetingBlocked: () => overlayOpen() || approvalOutstanding() || attentionPending,
  intimacyBlocked: () => suspended || document.hidden || audioLease.intimacyTyping || localInputFocused(),
  manualIntimacyBlocked: () => overlayOpen() || suspended || document.hidden || localInputFocused(),
  ambiance: () => audioLease.settings.ambiance,
  landmarkColors: () => colors,
  interactionHints: () => !hostHidden && !overlayOpen() && !lightChat.opened && !renderer.pending,
  residentAttention,
  spatialGain: gain => audioLease.spatialGain(gain),
  renderDeskOrnaments(drawCtx, transform, light, time, allowMotion, opacity = 1) {
    lastDeskTransform = transform;
    for (const entry of deskOrnaments.values()) {
      try { entry.render?.(drawCtx, transform, light, time, allowMotion, opacity); } catch {}
    }
  },
  deskInteractLabel() {
    for (const entry of deskOrnaments.values()) {
      const label = entry.interactLabel?.();
      if (label) return label;
    }
    return '';
  },
  revalidateVoice: () => audioLease.revalidateVoice(),
  feedbackEpoch: () => roomFeedbackAllowed() ? audioLease.playbackEpoch : null,
  effectSound: (name, { actor, source, ...details } = {}) =>
    audioLease.effect(name, { ...details, source, ...cueSpace(actor, source !== 'user') }),
  stopSoundOwner: owner => audioLease.stopOwner(owner),
  voice(actor, trigger, category, partner, episode, { delay, owner } = {}) {
    const identity = companionIdentity(actor);
    const detail = { ...identity, roomId: app.roomId, ambiance: audioLease.settings.ambiance,
      time: scene.time, trigger, category };
    const pack = actor.resident.bondPack;
    const official = stableCompanionIdentity(actor.resident);
    const identityKey = official || identity.companionId || actor.id;
    const personality = actor.debugPersonality ?? resolvePersonality(pack, official);
    const profile = worldHooks.resolve('voiceProfile', detail, voiceProfile(official || personality + ':' + identityKey));
    const path = bondVoicePath(pack, trigger);
    const social = partner && actor.social;
    const action = (category === 'ambient' || trigger === 'tietie') && actor.intimacy;
    const phase = action?.name;
    const reaction = ['greet', 'workDone'].includes(trigger) && actor.reaction;
    const isAutonomous = category === 'ambient' || trigger === 'workDone' || trigger === 'levelUp';
    return audioLease.voice(profile, category, {
      episode, delay, owner, ...cueSpace(actor, isAutonomous),
      action: trigger, level: app.bonds[identity.companionId]?.level, identity: official, identityKey, personality,
      url: path && audioLease.settings.ambiance !== 'quiet' ? bondVoiceUrl(path) : null,
      valid: () => !owner?.cancelled && ready && renderer.active === scene && !renderer.pending && app.mode === 'roam' &&
        app.roomId === detail.roomId && scene.companions.includes(actor) &&
        (!isAutonomous || ambientSafe(actor)) &&
        (!action || (actor.intimacy === action && actor.intimacy.name === phase)) &&
        (!reaction || (actor.reaction === reaction && reaction.until > scene.time)) &&
        (!partner || (actor.social === social && scene.companions.includes(partner) && ambientSafe(partner))),
      onStart: () => worldHooks.emit('companion:voice', { ...detail, profile: Object.freeze({ ...profile }) }),
    });
  },
});
renderer.register(scene);
renderer.registerLoader('minigame', async () => (await import('./scenes/rhythm.js')).createRhythmScene(), {
  kind: 'activity', interruptPolicy: 'pause', exclusiveMusic: true, supportsMultiTouch: true,
});
function setAudioFocusBlocked(blocked) {
  if (renderer.activeCapabilities.exclusiveMusic) renderer.setScenePaused(renderer.activeScope, 'audio-focus', blocked);
}

const loop = createLoop({
  fixedUpdate(dt) { if (renderer.active === scene) replanDrag(); renderer.fixedUpdate(dt); },
  render(alpha) {
    renderer.render(ctx, alpha);
    pocket.syncTarget();
  },
});
function overlayOpen() {
  return systemOverlayOpen() || $('#host-attention-overlay').open;
}

function ambientSafe(actor) {
  return !companionBusy(scene, actor) && !['asking', 'awaiting-approval'].includes(actor.status?.status);
}
function roomFeedbackAllowed() {
  return ready && !disposed && !suspended && !renderer.pending &&
    renderer.active === scene && app.mode === 'roam' && audioLease.roomFeedbackAllowed;
}
const localInputFocused = () => !document.activeElement?.closest('#world-action-debug') &&
  !!document.activeElement?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
function settingsPause() {
  return !$('#esc-menu').hidden && !suspended && !document.hidden && !renderer.pending &&
    renderer.active === scene && !approvalOutstanding() && !attentionPending;
}
function clearBlockedIntimacy() {
  if (!ready || renderer.active !== scene || settingsPause()) return;
  const manualBlocked = scene.isIntimacyBlocked({ manual: true });
  if (manualBlocked || scene.isIntimacyBlocked()) {
    scene.cancelActiveIntimacy({ autonomousOnly: !manualBlocked, preserveBubbles: scene.context.keepChatBubbles() });
  }
}

function syncFirstEntryHint() {
  overlays.syncFirstEntryHint(ready && !disposed && !suspended && !hostHidden && !document.hidden &&
    $('#entry-curtain').hidden && !roundParams && !renderer.pending &&
    renderer.active === scene && app.mode === 'roam' && !overlayOpen() && !lightChat.opened);
}

function syncLoop() {
  if (disposed) return;
  syncFirstEntryHint();
  pocket.sync();
  if (hostHidden) {
    scene.pauseRoomBond();
    scene.interruptBullCharge();
    scene.interruptEmbrace();
    loop.setFrozen(true);
    loop.setTargetFps(0);
    renderer.setPaused('host-coverage', true);
    return;
  }
  planetUi?.setOpen(!$('#esc-menu').hidden);
  syncPlanetActivity();
  if (overlayOpen()) lightChat.close();
  lightChat.sync();
  if (scene.context) scene.reconcileEnvironmentBubble();
  clearBlockedIntimacy();
  syncBondPresence();
  const pluginAnimating = [...deskOrnaments.values()].some(entry => entry.animating);
  renderer.setPaused('system-overlay', systemOverlayOpen());
  renderer.setPaused('visibility', suspended || document.hidden || (isEmbedded && !document.hasFocus() && !pluginAnimating));
  renderer.setPaused('host-coverage', hostHidden);
  audioLease.sync();
  const frozen = !ready || suspended || document.hidden || overlayOpen() || !!renderer.pending;
  const settingsOnly = settingsPause();
  if ((!settingsOnly && frozen) || (isEmbedded && !document.hasFocus() && !settingsOnly && !pluginAnimating) || motion.matches) {
    scene.interruptBullCharge();
    scene.interruptEmbrace();
  }
  if (frozen && ready) {
    if (!settingsOnly) scene.pauseRoomBond();
    cancelInput();
    if (!suspended && !document.hidden && canvas.width && canvas.height) renderer.render(ctx, 1);
  }
  loop.setTargetFps(detachedTargetFps(blurFps.value, { embedded: isEmbedded, focused: document.hasFocus() || pluginAnimating, frozen }));
  loop.setFrozen(frozen);
}


function exportWorldSnapshot() {
  const snapshot = ready && renderer.active === scene && scene.exportWorldSnapshot();
  return snapshot ? { ...snapshot, planet: planet.exportSnapshot() } : undefined;
}

function queueWorldSnapshot(snapshot) {
  if (!validWorldSnapshot(snapshot, snapshot?.roomId) ||
      (pendingSnapshot && pendingSnapshot.capturedAt >= snapshot.capturedAt)) return;
  pendingSnapshot = snapshot;
  if (ready) sync();
}

function applyWorldSnapshot() {
  const snapshot = pendingSnapshot;
  if (!snapshot) return;
  if (!validWorldSnapshot(snapshot, snapshot.roomId)) { pendingSnapshot = undefined; return; }
  if (snapshot.roomId !== app.roomId || renderer.active !== scene) return;
  pendingSnapshot = undefined;
  if (scene.applyWorldSnapshot(snapshot)) planet.applySnapshot(snapshot.planet);
}

function sync() {
  if (disposed || !ready || hostHidden || !app.layout) return;
  syncBondPresence();
  const residents = store.residents();
  void syncRoomAssets(residents);
  if ((gesture && !!gesture.panOrigin !== (app.mode === 'build')) || (drag && app.mode !== 'build')) cancelInput();
  renderer.syncShellState({
    roomId: app.roomId, mode: app.mode, lighting: app.lighting, immersive: app.immersive, keybinds: app.keybinds,
    playerSkinId: app.playerSkinId, movementStyle: app.movementStyle,
    residents, bonds: { ...app.bonds }, keepsakes: app.keepsakes, keepsakeCatalogVersion: app.keepsakeCatalogVersion,
    busyCompanionIds: app.busyCompanionIds, status: store.residentStatusInfo,
    theme: app.theme, workbenchRunning: !!app.hubState.active?.length, workbenchAttention: approvalOutstanding(),
    portraits: app.worldState.portraitBindings, portraitCatalog: app.worldState, room2d: app.layout.room2d,
  });
  applyWorldSnapshot();
  actionDebug.sync();
  lightChat.sync();
  syncFirstEntryHint();
  pocket.sync();
  overlays?.refresh();
  viewport.toggleAttribute('data-build', app.mode === 'build');
  minigames.refresh();
  refreshBondGuide();
  resize();
  if (app.mode === 'build') audioLease.releaseSpatialGain();
  if (app.mode === 'build') populateBuildTray();
  if (trayBuilt) syncKeepsakeTray();
  updateBuildControls();
  if (loop.frozen) renderer.render(ctx, 1);
}

const pocket = mountPocket({root:$('#item-pocket'),scene,app,tr,cancelInput,focusViewport,
  available:()=>ready && !disposed && !suspended && !hostHidden && !document.hidden &&
    renderer.active===scene && !renderer.pending && app.mode==='roam' && !overlayOpen() &&
    !lightChat.opened && $('#world-first-entry-hint').hidden && $('#entry-curtain').hidden});
const pocketVisibility = new MutationObserver(()=>pocket.sync());
for (const selector of ['#world-light-chat','#world-first-entry-hint','#entry-curtain']) {
  pocketVisibility.observe($(selector),{attributes:true,attributeFilter:['hidden']});
}
overlays = mountOverlays({ closePocket:pocket.close, store, sendHost, hasHost: () => !!hostPort, captureSnapshot: exportWorldSnapshot,
  changed: sync, syncLoop, audioLease, applyTheme, focusViewport });
const actionDebug = mountActionDebug({
  auditionEffect: (name, owner) => audioLease.auditionEffect(name, owner),
  auditionVoice: (identity, action, level, owner) =>
    audioLease.auditionVoice(voiceProfile(identity), { identity, action, level, owner }),
  stopAudition: owner => audioLease.stopOwner(owner),
  panel: $('#world-action-debug'), menu: $('#esc-menu'), scene, tr, toast: overlays.showToast,
  closeSettings: overlays.toggleSystem, focusViewport, capturing: () => app.capturingKeyAction,
  available: () => ready && renderer.active === scene && !renderer.pending && !hostHidden && !suspended &&
    app.mode === 'roam' && !overlayOpen(),
});
const lightChat = mountLightChat({
  form: $('#world-light-chat'), scene, api, focusRoom: focusViewport, clearKeys: cancelInput,
  isActive: () => ready && !suspended && !hostHidden && !renderer.pending &&
    renderer.active === scene && app.mode === 'roam',
  tr: text => globalThis.StarportI18n?.t(text) ?? text,
  language: () => globalThis.StarportI18n?.language,
});

function systemOverlayOpen() {
  return !$('#esc-menu').hidden ||
    !!document.querySelector('dialog[open]:not(#host-attention-overlay)') || !!globalThis.StarportMusic?.isOpen();
}
function canRestoreRoomMusic() {
  return !audioLease.settings.muted;
}

let roundParams;
function startRound(params) {
  if (!ready || disposed || suspended) return;
  cancelInput();
  const entry = roundParams = { ...params, roomId: app.roomId };
  focusViewport();
  attention.reconcile(app.hubState);
  audioLease.invalidatePlayback();
  const entered = renderer.switchScene('minigame', entry);
  const clearFailedEntry = success => {
    if (!success && roundParams === entry) roundParams = null;
    syncFirstEntryHint();
    return success;
  };
  return entered?.then ? entered.then(clearFailedEntry) : clearFailedEntry(entered);
}
function restartRound() {
  if (!roundParams) return;
  const { companion, roomId } = roundParams;
  if (!roundRoomCurrent(roomId) || !store.residents().some(row => row.id === companion.actorId &&
      (row.welcome ? null : row.companionId || null) === companion.id)) {
    overlays.showToast(tr('伙伴已不在本局客厅'));
    return returnToHub();
  }
  return startRound(roundParams);
}
function roundRoomCurrent(roomId) {
  return app.roomId === roomId;
}
function returnToHub() {
  roundParams = null;
  if (!ready || disposed || suspended) return;
  attention.dismiss();
  return renderer.switchScene('living-room');
}
function syncSceneChrome() {
  const loading = !!renderer.pending;
  const activity = loading || renderer.activeCapabilities.kind !== 'hub';
  viewport.toggleAttribute('data-activity', activity);
  $('#scene-controls').hidden = !activity;
  $('#scene-loading').hidden = !loading;
  $('#scene-audio-mute').setAttribute('aria-pressed', String(audioLease.settings.muted));
  resize();
  notifyWorldPluginState();
}
function onSceneChanged(active, scope) {
  advanceSceneInputSince();
  if (active === scene) camera = scope.camera;
  if (!ready || suspended || disposed) return;
  syncSceneChrome();
  if (active === scene) {
    sync();
    if (hubPosition?.roomId === app.roomId) scene.restorePlayerPosition(hubPosition);
    const shouldRefresh = !!hubPosition;
    hubPosition = null;
    const appliedHostContext = hostContext.flush();
    if (!appliedHostContext && shouldRefresh) void refresh();
  }
  attention.update();
  if (!overlayOpen()) focusViewport();
  syncLoop();
  if (active === scene) renderer.render(ctx, 1);
}
function gamePartners() {
  const point = scene.playerFloorPoint;
  const residents = new Map(store.residents().map(row => [row.id, row]));
  return scene.companions.filter(actor => {
    const current = residents.get(actor.id);
    return current && current.companionId === actor.resident.companionId && !companionBusy(scene, actor);
  }).map(actor => {
    const { resident } = actor;
    const bond = app.bonds[resident.companionId];
    const level = BOND_LEVELS.find(row => row.level === bond?.level) ?? BOND_LEVELS[0];
    return {
      id: actor.id, name: actor.label, actor, portrait: roomPartnerPortrait(resident, actor),
      level: level.level, stageName: bond?.stageName ?? level.name,
      countsForBond: !!resident.companionId && !resident.welcome,
      near: scene.canUserPat(actor), distance: Math.hypot(point.x - actor.x, point.y - actor.y),
    };
  });
}
function roomPartnerPortrait(resident, actor) {
  return companionPortrait(resident, app.worldState.portraitBindings, app.worldState) ||
    roomSpriteUrl(actor?.spriteSet?.idle);
}
function roomSpriteUrl(assetId) {
  if (!assetId) return '';
  if (Array.isArray(app.worldState.worldArt) && !registeredPlayerAssets.has(assetId) &&
      !app.worldState.worldArt.includes(worldAssetPack(assetId)) && !starterArt().includes(worldAssetPack(assetId))) return '';
  return assets.get(assetId)?.image?.src || assetImageUrls(assetEntries.get(assetId))[0] || '';
}
function startSelectedGame(game, actorId, roomId, chart) {
  if (game !== 'minigame' || !canOpenRoomPanel() || !roundRoomCurrent(roomId) || scene.state.roomId !== roomId || approvalOutstanding()) return false;
  const actor = gamePartners().find(row => row.id === actorId)?.actor;
  if (!actor) return false;
  $('#minigames-panel').close();
  const { resident, spriteSet } = actor;
  const id = resident.welcome ? null : resident.companionId || null;
  const portrait = companionPortrait(resident, app.worldState.portraitBindings, app.worldState);
  const companion = { id, actorId, name: actor.label, level: app.bonds[id]?.level || 1,
    personality: resolvePersonality(resident.bondPack, stableCompanionIdentity(resident)),
    standee: !spriteSet?.idle && !!portrait,
    idleSrc: roomSpriteUrl(spriteSet?.idle) || portrait,
    happySrc: (resident.bondPack?.expressions?.happy ? bondAssetUrl(resident.bondPack.expressions.happy) : '') ||
      roomSpriteUrl(spriteSet?.happy) || portrait };
  scene.noteBondInteraction(actor);
  startRound({ chart, official: !chart, companion });
  return true;
}
function canOpenRoomPanel() {
  return ready && !disposed && !suspended && !renderer.pending &&
    renderer.active === scene && app.mode === 'roam';
}
const roomPanelOptions = { room: () => app.roomId, changed: syncLoop, fallbackFocus: focusViewport };
const minigames = createMinigames({
  ...roomPanelOptions,
  dialog: $('#minigames-panel'),
  roster: gamePartners,
  start: startSelectedGame,
});
$('#minigames-btn').onclick = event => {
  if (canOpenRoomPanel() && !overlayOpen()) minigames.open(event.currentTarget);
};
const bondJournal = createBondJournal({
  ...roomPanelOptions,
  dialog: $('#bond-guide'),
  stageOptions: partner => ({
    assets, rigs, entries: assetEntries, load: entries => assetQueue.load(entries, 2),
    playerSkin: resolvePlayerSkin(app.playerSkinId), portraits: scene.portraits, expressions: scene.bondSprites,
    catalog: app.worldState, colors,
    resident: store.residents().find(row => row.companionId === partner.id),
  }),
  roster: () => {
    const actors = new Map(scene.companions.map(actor => [actor.id, actor]));
    return store.residents().filter(resident => resident.companionId && !resident.welcome).map(resident => {
      const bond = app.bonds[resident.companionId];
      return {
        id: resident.companionId, name: actors.get(resident.id)?.label ?? resident.name,
        portrait: roomPartnerPortrait(resident, actors.get(resident.id)), bond,
        identity: stableCompanionIdentity(resident),
        personality: resolvePersonality(resident.bondPack, stableCompanionIdentity(resident)),
        customCallUser: hasCustomCallUser(resident.bondPack, bond?.level),
      };
    });
  },
});
function refreshBondGuide() { bondJournal.refresh(); }
$('#bond-guide-btn').onclick = event => {
  if (canOpenRoomPanel() && !overlayOpen()) bondJournal.open(event.currentTarget);
};
let trayBuilt = false;
function localizeRoomPanels() {
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = tr(node.dataset.i18n);
  for (const attr of ['aria-label', 'title', 'placeholder']) {
    for (const node of document.querySelectorAll('[data-i18n-' + attr + ']')) {
      node.setAttribute(attr, tr(node.getAttribute('data-i18n-' + attr)));
    }
  }
  if (!isEmbedded) document.documentElement.lang = globalThis.StarportI18n?.language === 'en' ? 'en' : 'zh-CN';
  minigames.localize();
  bondJournal.localize();
  lightChat.localize();
  if (trayBuilt) syncKeepsakeTray(true);
  pocket.sync();
}
localizeRoomPanels();
window.addEventListener('starport-language-changed', localizeRoomPanels, listenOptions);
const activityCanReturn = () => !hostHidden && (!!renderer.pending || renderer.activeCapabilities.kind !== 'hub');
attention = createHostAttention({
  dialog: $('#host-attention-overlay'),
  translate: tr,
  state: () => app,
  active: () => activityCanReturn() || (!hostHidden && renderer.active === scene && !!scene.lightChatShow),
  canReturnToHub: activityCanReturn,
  setPaused(paused) {
    if (paused) {
      advanceSceneInputSince();
      if (renderer.active === scene) scene.pauseLightChatForAttention();
    }
    renderer.setPaused('attention', paused);
    audioLease.reconcileApproval(paused);
  },
  process: routeAttention,
  closeOverlays() {
    for (const dialog of document.querySelectorAll('dialog[open]:not(#host-attention-overlay)')) dialog.close();
    globalThis.StarportMusic?.close?.();
    while (overlays.closeTop()) {}
  },
  returnToHub,
  report: handleError,
});
attention.localize();
window.addEventListener('starport-language-changed', () => attention.localize(), listenOptions);
$('#leave-scene-btn').onclick = returnToHub;
$('#scene-audio-mute').onclick = () => {
  audioLease.setMuted(!audioLease.settings.muted);
  $('#scene-audio-mute').setAttribute('aria-pressed', String(audioLease.settings.muted));
};

function renderAudioControls() {
  const { muted } = audioLease.settings;
  $('#scene-audio-mute').setAttribute('aria-pressed', String(muted));
  overlays?.renderAudioSettings();
}
for (const type of ['pointerdown', 'keydown']) {
  window.addEventListener(type, event => {
    if (event.isTrusted) audioLease.unlock();
  }, { ...listenOptions, capture: true });
}
function readLandmarkColors() {
  const style = getComputedStyle(document.documentElement);
  colors = Object.fromEntries(['panel', 'ink', 'accent'].map(key => [key, style.getPropertyValue('--' + key).trim()]));
}
readLandmarkColors();
renderAudioControls();

function routeAttention(target) {
  if (!hostPort) {
    overlays.showApprovalHostHint();
    return false;
  }
  cancelInput();
  const sent = sendHost({ type: 'approval', chatId: target.chatId });
  if (sent && !isEmbedded) window.opener?.focus();
  return sent;
}

function residentAttention(resident, work = store.residentLiveWork(resident)) {
  if (work?.status !== 'asking' && work?.status !== 'awaiting-approval') return null;
  return resolveAttentionTarget(app, work.deskChatId || work.chatId);
}

function interact(target, { action, keyEvent } = {}) {
  if (renderer.pending || renderer.active !== scene || overlayOpen()) return;
  if (action === 'bond') {
    bondJournal.open(viewport, { partnerId: target?.resident?.companionId, overview: true });
    return;
  }
  if (action === 'inviteGames') {
    startSelectedGame('minigame', target.id, scene.state.roomId);
    return;
  }
  if (action === 'inviteMusic') {
    const speaker = scene.furniture.find(item => item.kind === 'music-speaker');
    globalThis.StarportMusic?.quickWorldPlayback({ speakerId: speaker?.id, playOnly: true })
      .catch(handleError);
    return;
  }
  if (!target) return;
  if (target.resident) {
    const pending = residentAttention(target.resident);
    if (pending) routeAttention(pending);
    else if (scene.canPet(target)) scene.pat(target);
  } else if (target.kind === 'lounge-sofa' || target.kind === 'collab-roundtable') scene.sit(target);
  else if (target.kind === 'music-speaker') {
    globalThis.StarportMusic?.quickWorldPlayback({ speakerId: target.id }).then(result => {
      if (result === false) overlays.showToast(scene.context.translate('还没有可播放的音乐，请先在音乐播放器里添加曲目。'));
    }).catch(handleError);
  } else if (target.kind === 'host-pc') {
    for (const entry of deskOrnaments.values()) {
      if (entry.onHostInteract?.() === true) return;
    }
    const physical = !!keyEvent && (keyEvent.isTrusted || hostKeys.has(keyEvent)) &&
      keyEvent.code === app.keybinds.furniture && !keyEvent.repeat && !keyEvent.isComposing &&
      !keyEvent.altKey && !keyEvent.ctrlKey && !keyEvent.metaKey;
    if (app.immersive && (!physical || !scene.isAtHostPc(target))) {
      overlays.showToast($('#immersive-desc').textContent);
      return;
    }
    scene.pauseRoomBond();
    overlays.exitToHostDesktop({ viaPc: true, physical }).catch(handleError);
  }
}

const viewport = $('#viewport-wrap');
const playerStatusButton = $('#player-status-btn');
function localizePlayerStatus() {
  const busy = !!scene.playerBusy;
  const source = busy ? '在忙' : '空闲';
  const label = globalThis.StarportI18n?.t(source) ?? source;
  playerStatusButton.querySelector('span').textContent = label;
  playerStatusButton.title = label;
  playerStatusButton.setAttribute('aria-label', label);
  playerStatusButton.setAttribute('aria-pressed', String(busy));
}
playerStatusButton.addEventListener('click', () => {
  if (!canOpenRoomPanel()) return;
  scene.setPlayerBusy(!scene.playerBusy);
  localizePlayerStatus();
  focusViewport();
}, listenOptions);
window.addEventListener('starport-language-changed', localizePlayerStatus, listenOptions);
localizePlayerStatus();
const workbenchButton = $('#world-workbench-btn');
function syncPlace(place) {
  if (['full', 'split', 'window'].includes(place)) app.place = place;
  workbenchButton.hidden = isEmbedded ? app.place !== 'full' : !(hostPort || (window.opener && !window.opener.closed));
  overlays.renderWindowControls();
}
syncPlace(app.place);
function movingKey(code) {
  const action = globalThis.StarportWorldKeybinds.actionForCode(app.keybinds, code);
  return ['forward', 'back', 'left', 'right', 'dash', 'jump'].includes(action);
}

const point = event => {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
};
const buildItems = () => roomFurniture(app.layout?.room2d);
const selectedItem = () => buildItems().find(item => item.id === scene.selectedId);
const categories = [['all', '全部'], ['desk', '工位'], ['collab', '协作'], ['decor', '休憩与装饰'], ['keepsake', '纪念摆件']];
let buildCategory = 'all';

function updateBuildControls() {
  const status = store.layoutStatus();
  const active = app.mode === 'build';
  const selected = !!selectedItem() && !drag;
  $('#build-btn').setAttribute('aria-pressed', String(active));
  $('#layout-save').hidden = !status?.failure && !active;
  $('#retry-layout-btn').hidden = !status?.failure;
  const saveIndicator = $('#save-indicator');
  saveIndicator.dataset.i18n = status?.failure ? '保存失败' : status?.draft ? '保存中…' : '已保存';
  saveIndicator.textContent = tr(saveIndicator.dataset.i18n);
  $('#flip-furniture-btn').disabled = !selected;
  $('#remove-furniture-btn').disabled = !selected;
  $('#undo-btn').disabled = !status?.undo.length || !!drag;
  $('#redo-btn').disabled = !status?.redo.length || !!drag;
}

function populateBuildTray() {
  if (trayBuilt) return;
  trayBuilt = true;
  for (const [id, label] of categories) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'world-pill';
    if (id === 'keepsake') {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const star = document.createElementNS(svg.namespaceURI, 'path');
      star.setAttribute('d', 'M12 2.5 15 9l7 .8-5.1 4.6 1.4 7-6.3-3.5-6.3 3.5 1.4-7L2 9.8 9 9z');
      svg.append(star);
      button.append(svg);
    }
    const caption = document.createElement('span');
    caption.dataset.i18n = label;
    caption.textContent = tr(label);
    button.append(caption);
    button.dataset.category = id;
    button.addEventListener('click', () => { buildCategory = id; renderBuildTray(); });
    $('#build-categories').append(button);
  }
  for (const [kind, spec] of Object.entries(FURNITURE_2D)) {
    addBuildButton(kind, spec.label, assetEntries.get(spec.assetId));
  }
  syncKeepsakeTray();
  renderBuildTray();
}

function addBuildButton(kind, label, asset, footprint) {
  const button = document.createElement('button');
  const image = document.createElement('img');
  button.type = 'button';
  button.className = 'build-piece';
  button.dataset.kind = kind;
  image.loading = 'lazy';
  if (typeof asset === 'string') image.src = asset;
  else if (roomSpriteUrl(asset?.id)) void setAssetThumbnail(image, asset, lifecycle.signal);
  image.alt = '';
  image.addEventListener('load', () => { image.hidden = false; });
  image.hidden = !image.hasAttribute('src');
  image.addEventListener('error', () => {
    if (footprint && !image.src.endsWith('/keepsake-emblem.svg')) image.src = '/world/keepsake-emblem.svg';
    else image.hidden = true;
  });
  const caption = document.createElement('span');
  if (!kind.startsWith('keepsake:')) caption.dataset.i18n = label;
  caption.textContent = caption.dataset.i18n ? tr(label) : label;
  button.append(image, caption);
  button.addEventListener('click', () => {
    const items = buildItems();
    if (items.length >= 48) return overlays.showToast(tr('客厅最多容纳 48 件家具'));
    const center = { x: scene.player.x + 88, y: scene.player.y - 82 };
    const item = { id: 'f-' + newLayoutId(), kind, flipX: false, ...(footprint && { footprint }) };
    const next = nearestPlacement(item, items, center, scene.playerFloorPoint);
    if (!next) return overlays.showToast(tr('附近没有能放下这件家具的空位'));
    scene.selectedId = next.id;
    store.editLayout([...items, next]);
  });
  $('#build-palette').append(button);
}

let trayVersion;
function syncKeepsakeTray(force = false) {
  if (!force && trayVersion === app.keepsakeCatalogVersion) return;
  trayVersion = app.keepsakeCatalogVersion;
  for (const button of $('#build-palette').querySelectorAll('[data-kind^="keepsake:"]')) button.remove();
  for (const item of app.keepsakes) {
    addBuildButton(item.kind, keepsakeLabel(item, tr), furnitureDefinition(item.kind, app.keepsakes).assetId, item.footprint);
  }
  renderBuildTray();
}

function renderBuildTray() {
  for (const button of $('#build-categories').children) {
    button.setAttribute('aria-pressed', String(button.dataset.category === buildCategory));
  }
  for (const button of $('#build-palette').children) {
    button.hidden = buildCategory !== 'all' && furnitureDefinition(button.dataset.kind).category !== buildCategory;
  }
  $('#build-palette').scrollLeft = 0;
}

function flipFurniture() {
  const item = selectedItem();
  if (!item || drag) return;
  const next = { ...item, flipX: !item.flipX };
  const items = buildItems();
  const issue = placementIssue(next, items, scene.playerFloorPoint);
  if (issue) return overlays.showToast(tr(placementMessages[issue]));
  store.editLayout(items.map(row => row.id === item.id ? next : row));
}

function removeFurniture() {
  if (drag || !selectedItem()) return;
  const items = buildItems().filter(row => row.id !== scene.selectedId);
  if (!items.some(row => row.kind === 'host-pc')) return overlays.showToast(tr('客厅须保留至少一台电脑'));
  if (!hasReachableHost(items)) return overlays.showToast(tr('请保留一台能走近的电脑'));
  scene.selectedId = null;
  store.editLayout(items);
}

async function resetLayout() {
  const roomId = app.roomId;
  if (!await overlays.confirmInWorld('恢复星港客厅的默认家具与位置？', { title: '重置客厅布局', okText: '恢复默认' })) return;
  if (roomId !== app.roomId || app.mode !== 'build') return;
  scene.selectedId = null;
  store.editLayout(DEFAULT_FURNITURE);
}

$('#build-tray-toggle').onclick = () => {
  const panel = $('#build-tray');
  panel.hidden = !panel.hidden;
  $('#build-tray-toggle').setAttribute('aria-expanded', String(!panel.hidden));
};
$('#flip-furniture-btn').onclick = flipFurniture;
$('#remove-furniture-btn').onclick = removeFurniture;
$('#undo-btn').onclick = () => store.editHistory('undo');
$('#redo-btn').onclick = () => store.editHistory('redo');
$('#reset-layout-btn').onclick = () => resetLayout().catch(handleError);
$('#retry-layout-btn').onclick = () => store.retryLayout();

const placementMessages = {
  overlap: '这个位置与其他家具重叠',
  spawn: '请留出客厅中央的出生点',
  host: '请留出从客厅中央走到电脑的通道',
  player: '请留出从当前位置走到电脑的通道',
  seat: '请留出家具入座通道',
};

function finishBuildDrag(commit) {
  if (!drag) return;
  const preview = scene.buildPreview;
  scene.buildPreview = null;
  drag = null;
  if (commit && preview) {
    const items = buildItems();
    const current = items.find(row => row.id === preview.item.id);
    if (!current) overlays.showToast(tr('这件家具已被移除'));
    else {
      const { x, y } = preview.item;
      const issue = placementIssue({ ...current, x, y }, items, scene.playerFloorPoint);
      if (issue) overlays.showToast(tr(placementMessages[issue]));
      else store.editLayout(patchFurniturePosition(items, current.id, { x, y }));
    }
  }
  sync();
}

function previewDrag(point, free) {
  if (!drag) return;
  drag.point = point;
  const item = scene.furniture.find(row => row.id === drag.item.id);
  if (item) scene.previewPlacement(item, { x: point.x + drag.dx, y: point.y + drag.dy }, !free);
}

function advanceSceneInputSince() {
  sceneInputSince = Math.max(sceneInputSince, performance.timeOrigin + performance.now());
}
function focusViewport() {
  advanceSceneInputSince();
  viewport.focus({ preventScroll: true });
}
function cancelInput() {
  advanceSceneInputSince();
  cancelRoomInput();
  renderer.cancelInput();
}
function cancelRoomInput() {
  gesture = null;
  revealRoomCursor();
  canvas.style.cursor = '';
  finishBuildDrag(false);
}

window.addEventListener('pointerdown', event => {
  if (!hostHidden && renderer.active === scene && scene.trackRoomTouch(event)) cancelInput();
}, { ...listenOptions, capture: true });
for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, event => {
    if (renderer.active === scene) scene.trackRoomTouch(event);
  }, { ...listenOptions, capture: true });
}

canvas.addEventListener('contextmenu', event => {
  if (renderer.active === scene || renderer.activeCapabilities.supportsSecondaryPointer) event.preventDefault();
}, listenOptions);
canvas.addEventListener('pointerdown', event => {
  const acceptedButton = event.button === 0 || (event.button === 2 && (renderer.activeCapabilities.supportsSecondaryPointer ||
    (renderer.active === scene && app.mode === 'roam')));
  if (!ready || renderer.pending || overlayOpen() || !acceptedButton) return;
  const scope = renderer.activeScope;
  if (renderer.active !== scene) {
    if (!event.isPrimary && !renderer.activeCapabilities.supportsMultiTouch) return;
    focusViewport();
    if (renderer.handlePointerDown(point(event), event) && renderer.activeScope === scope) scenePointers.capture(event, scope);
    return;
  }
  if (!event.isPrimary || gesture || drag || scene.roomTouches.size > 1) return;
  lightChat.close();
  focusViewport();
  scene.cancelApproach();
  const start = point(event);
  const at = camera.toWorld(start);
  if (app.mode === 'build') {
    const item = scene.hit(at);
    scene.selectedId = item?.id ?? null;
    if (item) drag = { item, id: event.pointerId, dx: item.x - at.x, dy: item.y - at.y };
    else gesture = { id: event.pointerId, start, panOrigin: { x: camera.x, y: camera.y } };
    updateBuildControls();
  } else {
    const ornament = event.button === 0 ? hitDeskOrnament(at) : null;
    if (ornament) {
      gesture = { id: event.pointerId, start, at, scale: camera.scale, ornament,
        floor: false, dragged: false, lastPlan: -Infinity };
    } else {
      const hit = scene.hit(at);
      gesture = { id: event.pointerId, start, at, scale: camera.scale, targetId: scene.interactionId(hit),
        floor: event.button === 0 && at.y >= FLOOR.top && !hit, dragged: false, lastPlan: -Infinity };
    }
  }
  scenePointers.capture(event, scope);
});
canvas.addEventListener('pointermove', event => {
  if (!ready || renderer.pending || overlayOpen()) return;
  if (!scenePointers.canMove(event, renderer.activeScope)) return;
  const p = point(event);
  if (renderer.active !== scene) { renderer.handlePointerMove(p, event); return; }
  if (drag) {
    if (event.pointerId !== drag.id) return;
    const at = camera.toWorld(p);
    previewDrag(at, event.shiftKey);
    return;
  }
  if (!gesture) {
    if (event.isPrimary) {
      const hoveredOrnament = app.mode === 'roam' ? hitDeskOrnament(camera.toWorld(p)) : null;
      if (hoveredOrnament) {
        canvas.dataset.deskOrnament = hoveredOrnament.id;
        canvas.style.cursor = 'pointer';
      } else {
        delete canvas.dataset.deskOrnament;
        renderer.handlePointerMove(p, event);
      }
    }
    return;
  }
  if (gesture.id !== event.pointerId) return;
  if (gesture.panOrigin) {
    camera.pan(gesture.panOrigin, p.x - gesture.start.x, p.y - gesture.start.y);
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) >= 10) gesture.dragged = true;
  if (!gesture.dragged || !gesture.floor) return;
  // Keep the pointer anchored to the camera transform at press time.
  gesture.target = {
    x: gesture.at.x + (p.x - gesture.start.x) / gesture.scale,
    y: gesture.at.y + (p.y - gesture.start.y) / gesture.scale,
  };
  replanDrag();
});

function replanDrag() {
  if (!gesture?.target || performance.now() - gesture.lastPlan < 95) return;
  const { x, y } = gesture.target;
  if (x === gesture.planned?.x && y === gesture.planned?.y) return;
  gesture.lastPlan = performance.now();
  gesture.planned = gesture.target;
  scene.walkTo(gesture.target, { dragging: true });
}

function stopPointer(event) {
  if (!scenePointers.finish(event, renderer.activeScope)) return;
  if (renderer.active !== scene) {
    if (event.type === 'pointerup') renderer.handlePointerUp(point(event), event);
    else renderer.handlePointerCancel(point(event), event);
    return;
  }
  if (drag?.id === event.pointerId) {
    finishBuildDrag(event.type === 'pointerup' && !overlayOpen());
    return;
  }
  if (gesture?.id !== event.pointerId) return;
  const current = gesture;
  gesture = null;
  if (current.panOrigin) { canvas.style.cursor = ''; return; }
  if (event.type !== 'pointerup' || overlayOpen()) { scene.cancelInput(); return; }
  scene.endDragWalk();
  const up = point(event);
  if (!current.dragged && Math.hypot(up.x - current.start.x, up.y - current.start.y) < 10) {
    if (current.ornament) {
      current.ornament.onClick?.({
        screenRect: worldCircleToClientRect(current.ornament.getAnchor?.(lastDeskTransform)),
      });
      return;
    }
    renderer.handlePointerDown(up, event, current.targetId);
  }
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(event, stopPointer);
let cursorIdleTimer;
let cursorPoint;
const cursorAfterimage = document.createElement('span');
cursorAfterimage.className = 'world-cursor-fade';
viewport.append(cursorAfterimage);
function revealRoomCursor() {
  clearTimeout(cursorIdleTimer);
  cursorIdleTimer = null;
  canvas.classList.remove('keyboard-cursor-idle');
  cursorAfterimage.getAnimations().forEach(animation => animation.cancel());
}
for (const type of ['pointermove', 'pointerdown', 'wheel']) {
  viewport.addEventListener(type, event => {
    if (event.target === canvas && event.pointerType !== 'touch') cursorPoint = { x: event.clientX, y: event.clientY };
    else cursorPoint = null;
    revealRoomCursor();
  }, { ...listenOptions, passive: true });
}
function idleRoomCursor() {
  if (cursorIdleTimer || canvas.classList.contains('keyboard-cursor-idle')) return;
  cursorIdleTimer = setTimeout(() => {
    cursorIdleTimer = null;
    if (!hostHidden && !overlayOpen() && !gesture && renderer.active === scene && app.mode === 'roam') {
      if (cursorPoint && document.elementFromPoint(cursorPoint.x, cursorPoint.y) === canvas && !motion.matches) {
        const bounds = viewport.getBoundingClientRect();
        cursorAfterimage.style.transform = 'translate(' + (cursorPoint.x - bounds.left) + 'px,' +
          (cursorPoint.y - bounds.top) + 'px)';
        cursorAfterimage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 210, easing: 'ease-out' });
      }
      canvas.classList.add('keyboard-cursor-idle');
    }
  }, 1250);
}
viewport.addEventListener('wheel', event => {
  if (ready && !renderer.pending && !overlayOpen() && app.mode === 'roam' &&
      renderer.active !== scene && renderer.handleWheel(event)) event.preventDefault();
}, { ...listenOptions, passive: false });

function onWorldKeyDown(event) {
  if (app.immersive && event.code === 'F11') {
    if (desktopFullscreen) desktopFullscreen.guardImmersiveKey(event);
    else event.preventDefault();
    return;
  }
  if (hostHidden || !ready || event.defaultPrevented || isChatComposition(event)) return;
  if (!event.ctrlKey && !event.metaKey && !event.altKey && attention.handleKey(event, app.keybinds.interact)) return;
  const dialog = document.querySelector('dialog[open]');
  if (dialog) {
    if (event.code === 'Escape' && hostKeys.has(event)) {
      const active = document.activeElement?.closest('dialog[open]') ??
        Array.from(document.querySelectorAll('dialog[open]')).at(-1);
      if (active.requestClose) active.requestClose();
      else if (active.dispatchEvent(new Event('cancel', { cancelable: true }))) active.close();
    }
    return;
  }
  if (actionDebug.handleKey(event)) return;
  if (pocket.navigate(event)) { event.preventDefault(); return; }
  if (lightChat.handleKey(event)) return;
  if (overlays.captureKey(event)) { event.preventDefault(); return; }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && !localInputFocused() &&
      actionForCode(app.keybinds, event.code) === 'lightChat' && !overlayOpen() && app.mode === 'roam' &&
      !renderer.pending && renderer.active === scene) {
    if (!event.repeat) lightChat.open();
    event.preventDefault();
    return;
  }
  if (event.code === 'Escape') {
    if (globalThis.StarportMusic?.isOpen()) return;
    if (event.repeat) { event.preventDefault(); return; }
    if ((renderer.pending || renderer.active !== scene) && !overlayOpen()) {
      returnToHub();
      event.preventDefault();
      return;
    }
    if (!overlays.closeTop()) void overlays.handleRoamEscape().catch(handleError);
    event.preventDefault();
  } else if (!overlayOpen() && !event.target?.matches?.('input,textarea,select,[contenteditable]')) {
    if (renderer.activeCapabilities.supportsBuild && app.mode === 'build') {
      if (drag && event.key === 'Shift' && drag.point) previewDrag(drag.point, true);
      const command = event.ctrlKey || event.metaKey;
      const code = event.code;
      if (command && (code === 'KeyZ' || code === 'KeyY')) {
        event.preventDefault();
        if (!drag && !event.repeat) store.editHistory(code === 'KeyY' || event.shiftKey ? 'redo' : 'undo');
      } else if (!command && ['KeyR', 'Delete', 'Backspace'].includes(code)) {
        event.preventDefault();
        if (!drag && !event.repeat) {
          if (code === 'KeyR') flipFurniture();
          else removeFurniture();
        }
      }
    } else if ((event.code === 'Space' || event.code === 'Enter') &&
        event.target instanceof Element && event.target.closest('button, a[href], summary, [role=button]')) {
      return;
    } else if (renderer.handleKeyDown(event)) {
      if (renderer.active === scene && movingKey(event.code)) idleRoomCursor();
      renderFrozen();
      event.preventDefault();
    }
  }
}
window.addEventListener('keydown', onWorldKeyDown, listenOptions);
window.addEventListener('keyup', event => {
  if (hostHidden) return;
  renderer.handleKeyUp(event);
  if (isEmbedded) keyReleases.set(event.code, performance.timeOrigin + event.timeStamp);
  if (drag && event.key === 'Shift' && drag.point) previewDrag(drag.point, event.shiftKey);
}, listenOptions);
window.addEventListener('blur', () => {
  if (!ready) return;
  if (renderer.active === scene) scene.roomTouches.clear();
  cancelInput();
  syncLoop();
}, listenOptions);
window.addEventListener('focus', syncLoop, listenOptions);
document.addEventListener('visibilitychange', syncLoop, listenOptions);
motion.addEventListener('change', syncLoop, listenOptions);
function syncTypingFocus() {
  if (scene.context) scene.reconcileEnvironmentBubble();
  clearBlockedIntimacy();
  audioLease.sync();
}
document.addEventListener('focusin', syncTypingFocus, listenOptions);
document.addEventListener('focusout', () => queueMicrotask(syncTypingFocus), listenOptions);
if (isEmbedded && window.parent !== window) {
  window.parent.document.addEventListener('starport-world-coverage', syncHostVisibility, listenOptions);
}
const overlayObserver = new MutationObserver(records => {
  if (records.some(record => record.target.matches('dialog, #esc-menu, .sp-music-overlay'))) syncLoop();
  if (records.some(record => record.target.id === 'world-light-chat')) syncFirstEntryHint();
});
overlayObserver.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open', 'hidden'] });

function handleError(error) { overlays.showToast(globalThis.StarportI18n?.notice?.(error.message) ?? tr(error.message)); }
let startupRefreshPending = false;
async function refresh() {
  if (hostHidden) return;
  if (!ready) {
    startupRefreshPending = true;
    return;
  }
  const version = attentionVersion;
  try {
    if (await store.refreshStates() && !hostHidden && version === attentionVersion) {
      attentionPending = approvalOutstanding();
      attention.reconcile(app.hubState);
      audioLease.reconcileApproval(attention.blocking);
    }
  } catch (error) { handleError(error); }
}
let entryContext;
const hostContext = createHostContextQueue({
  canApply: () => !suspended && !hostHidden && !renderer.pending && renderer.active === scene,
  apply(data) {
    if (data.chatId) app.selectedChatId = data.chatId;
    void refresh();
  },
});
function updateHostContext(data) {
  hostContext.receive({...data,roomId:app.roomId});
}
function syncHostVisibility() {
  setHostHidden(window.parent.StarportWorldDock?.isEmbedVisible?.() === false);
}
function setHostHidden(hidden) {
  if (disposed) return;
  if (hostHidden === hidden) {
    if (hidden) releaseCanvas();
    return;
  }
  hostHidden = hidden;
  lightChat.sync();
  audioLease.setHostSuspended(hidden);
  notifyWorldPluginState();
  if (hidden) {
    actionDebug.suspend();
    overlays.dismissFirstEntryHint();
    scene.pauseRoomBond();
    scene.interruptBullCharge();
    scene.interruptEmbrace();
    loop.setFrozen(true);
    loop.setTargetFps(0);
    releaseCanvas();
    renderer.setPaused('host-coverage', true);
    scene.player.gesture = scene.teaseCombo = null;
    cancelInput();
    clearTimeout(assetRecoveryTimer);
    clearTimeout(backgroundTimer);
    overlays.suspend();
    window.__spmUnlockCleanup?.();
    planet.setActive(false);
    closeLive();
    store.suspendRefresh();
  } else {
    const theme = globalThis.StarportTheme;
    // A suspended frame can miss storage and server events. Paint the host's
    // committed theme on the first frame while refreshing from the server.
    const hostTheme = isEmbedded && window.parent.StarportTheme;
    if (theme && hostTheme && !hostTheme.previewing && hostTheme.revision > theme.revision) {
      theme.accept({ activeId: hostTheme.activeId, revision: hostTheme.revision, theme: structuredClone(hostTheme.config) });
    }
    void theme?.pull();
    app.theme = theme?.theme ?? app.theme;
    readLandmarkColors();
    if (!ready) {
      resize();
      return;
    }
    sync();
    connectLive();
    scheduleRoomDetails();
    resumeAssetRecovery();
    focusViewport();
    syncLoop();
    if (!roundParams) ensureMusicOnEntry();
  }
}

const hostWindow = isEmbedded ? window.parent : window.opener;
function connectHost() {
  if (!hostId || !hostWindow) return;
  hostWindow.postMessage({ type: 'starport-world-connect', host: hostId, roomId: app.roomId,
    chatId: app.selectedChatId || '' }, location.origin);
}
if (hostId && hostWindow) {
  window.addEventListener('message', event => {
    if (event.source !== hostWindow || event.origin !== location.origin) return;
    const { data } = event;
    if (data?.type === 'starport-world-reconnect' && !isEmbedded) {
      connectHost();
      return;
    }
    if (data?.type !== 'starport-world-connected' || data.host !== hostId || !event.ports[0]) return;
    hostPort?.close();
    hostPort = event.ports[0];
    queueWorldSnapshot(data.snapshot);
    resolveHostConnection();
    syncPlace(data.place);
    if (isEmbedded) {
      app.immersive = data.immersive;
      overlays.applyImmersive();
    } else if (data.immersive !== app.immersive || data.immersive) {
      overlays.setWindowImmersive(data.immersive);
    }
    setHostHidden(!event.data.visible);
    hostPort.onmessage = ({ data }) => {
      if (data.type === 'visibility') {
        if (data.release === true) {
          const port = hostPort;
          disposeWorld('host-release');
          port?.postMessage({ type: 'released', releaseId: data.releaseId });
          port?.close();
        } else if (data.suspend === true || data.visible === false) setHostHidden(true);
        else if (data.visible === true) {
          if (isEmbedded) syncHostVisibility();
          else setHostHidden(false);
        }
      }
      else if (data.type === 'resume') {
        if (!isEmbedded) setHostHidden(false);
        const reofferPending = renderer.active === scene && !!scene.lightChatShow;
        attention.returnFromWorkbench({ reofferPending });
        audioLease.reconcileApproval(attention.blocking);
        renderer.active?.resumeAfterWorkbench?.();
        if (!overlayOpen()) focusViewport();
        syncLoop();
        if (reofferPending) void refresh();
      } else if (data.type === 'context') {
        if (ready) updateHostContext(data);
        else entryContext = data;
      } else if (data.type === 'restore-snapshot') queueWorldSnapshot(data.snapshot);
      else if (data.type === 'placed') syncPlace(data.place);
      else if (data.type === 'host-typing' && !hostHidden) {
        audioLease.hostTyping(data);
        clearBlockedIntimacy();
      }
      else if (data.type === 'immersive') {
        const immersive = data.immersive !== false;
        if (isEmbedded) {
          app.immersive = immersive;
          if (immersive) overlays.immersiveChanged();
          else { overlays.applyImmersive(); sync(); }
        } else overlays.setWindowImmersive(immersive);
        if (immersive) focusViewport();
      } else if (data.type === 'exit' && !isEmbedded) {
        void overlays.exitWindow().catch(handleError);
      } else if (data.type === 'keydown' && !hostHidden) {
        const { code, pressedAt } = data;
        const escape = code === 'Escape';
        if (!escape) {
          if (!document.hasFocus() || renderer.pending) return;
          const oneShot = ['lightChat','useItem','pocket'].includes(actionForCode(app.keybinds, code));
          if (pressedAt < sceneInputSince || (!oneShot && keyReleases.get(code) >= pressedAt)) return;
        }
        const key = new KeyboardEvent('keydown', {
          code, key: data.key, shiftKey: data.shiftKey, cancelable: true,
        });
        hostKeys.add(key);
        // Escape also goes through the music panel's window listener.
        if (escape) window.dispatchEvent(key);
        else onWorldKeyDown(key);
      }
    };
  }, listenOptions);
  connectHost();
}

channel?.addEventListener('message', ({ data }) => {
  if (data?.type === 'host-typing' && !hostHidden) {
    audioLease.hostTyping(data);
    clearBlockedIntimacy();
  } else if (data?.type === 'opener-ready' && !isEmbedded) connectHost();
  else if (data?.type === 'theme') void globalThis.StarportTheme?.pull();
  else if (data?.type === 'roster-changed') refresh();
}, listenOptions);

function applyTheme(theme) {
  return globalThis.StarportTheme?.set(theme);
}
let appliedTheme;
globalThis.StarportTheme?.subscribe(() => {
  const controller = globalThis.StarportTheme;
  const identity = [controller.theme, controller.activeId, controller.revision].join(':');
  if (identity === appliedTheme) return;
  appliedTheme = identity;
  app.theme = controller.theme;
  readLandmarkColors();
  if (ready) sync();
});
window.addEventListener('storage', event => {
  const { key, newValue } = event;
  if (key === BLUR_FPS_KEY) { blurFps.value = normalizeBlurFps(newValue); syncLoop(); }
  else if (key === KEYBIND_STORAGE_KEY) {
    overlays.saveKeybinds(parseSavedKeybinds(newValue), false);
  } else if (key === MOVEMENT_STORAGE_KEY) {
    app.movementStyle = normalizeMovementStyle(newValue);
    sync();
  } else if (key === 'starport-language' || key === null) {
    const i18n = globalThis.StarportI18n;
    let saved = null;
    try { saved = localStorage.getItem('starport-language'); } catch {}
    const language = saved === 'zh' ? 'zh' : 'en';
    if (key !== null && newValue !== null && i18n && i18n.language !== language) i18n.setLanguage(language);
    else localizeRoomPanels();
  }
}, listenOptions);

function releaseCanvas() {
  canvas.width = 0;
  canvas.height = 0;
}

function resize() {
  if (hostHidden || suspended || disposed) return;
  const { width, height } = viewport.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = Math.min(2, Math.max(1, devicePixelRatio));
  if (!canvas.width || !canvas.height || renderer.viewport?.width !== width || renderer.viewport?.height !== height || renderer.viewport?.dpr !== dpr) {
    renderer.resize({ width, height, dpr });
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (ready) renderer.render(ctx, 1);
  }
}
const resizeObserver = new ResizeObserver(resize);
resizeObserver.observe(viewport);

function renderFrozen() {
  if (!disposed && !hostHidden && !suspended && canvas.width && canvas.height && ready && loop.frozen) {
    renderer.render(ctx, 1);
  }
}

const assetQueue = createAssetQueue({
  decode: loadAssetImage,
  commit(entry, image) {
    const asset = { ...entry, image };
    if (entry.category !== 'floor') Object.assign(asset, sampleAlphaMask(image, entry.width, entry.height, maskEdgeFor(entry)));
    assets.set(entry.id, asset);
    renderFrozen();
  },
  failed(entry, error) {
    console.warn('客厅素材加载失败', entry.id, error);
    queueMicrotask(scheduleAssetRecovery);
  },
});

let disconnectLive;
function closeLive() {
  disconnectLive?.();
  disconnectLive = null;
}
function suspendWorld(reason) {
  planet.pageHide();
  suspended = true;
  overlays.dismissFirstEntryHint();
  loop.setFrozen(true);
  loop.setTargetFps(0);
  releaseCanvas();
  audioLease.suspend({ keepPin: true });
  lightChat.sync();
  attention.dismiss();
  clearTimeout(assetRecoveryTimer);
  closeLive();
  cancelEntry();
  renderer.shutdown(reason);
}
function disposeWorld(reason) {
  if (disposed) return;
  disposed = true;
  suspendWorld(reason);
  audioLease.dispose();
  lifecycle.abort();
  resizeObserver.disconnect();
  overlayObserver.disconnect();
  pocketVisibility.disconnect();
  overlays.dispose();
  planet.dispose();
  store.dispose();
  clearTimeout(backgroundTimer);
  assetQueue.dispose();
  assets.clear();
  channel?.close();
}
addEventListener('beforeunload', () => {
  loop.setFrozen(true);
  releaseCanvas();
  audioLease.suspend({ keepPin: true });
}, listenOptions);
addEventListener('pagehide', event => {
  if (event.persisted) suspendWorld('pagehide');
  else {
    if (!isEmbedded) sendHost({ type: 'popup-pagehide' });
    disposeWorld('pagehide');
    hostPort?.close();
  }
}, listenOptions);
addEventListener('pageshow', event => {
  if (!event.persisted) return;
  suspended = false;
  audioLease.setHostSuspended(hostHidden);
  resize();
  if (ready) {
    renderer.switchScene('living-room');
    connectLive();
    scheduleRoomDetails();
    resumeAssetRecovery();
    void refresh();
  } else enterRoom();
  syncLoop();
}, listenOptions);
addEventListener('online', () => {
  resumeAssetRecovery();
  for (const id of missingRoomArt) {
    if (!roomArtPending.has(id)) roomArtAttempted.delete(id);
  }
  if (ready) void syncRoomAssets(store.residents());
}, listenOptions);
addEventListener('online', () => planet.reconnect(), listenOptions);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(assetRecoveryTimer);
  else resumeAssetRecovery();
}, listenOptions);

const floorId = 'living_room_floor_topdown';
const assetEntries = new Map();
let manifestLoaded = false;
let backgroundTimer;
let backgroundReady = false;
let starterWebp = false;
function starterArt() {
  return starterWebp ? (app.worldState?.starterWorldArt || []) : [];
}
let previousPlan = '';
let wantedAssets = new Set();
let primaryAssets = new Set();
let assetRecoveryTimer;
const requestedPoses = new Map();
let registeredPlayerAssets = new Set();
const roomArtPending = new Set();
const roomArtAttempted = new Set();
let missingRoomArt = new Set();
const artStatus = $('#world-art-status');
const artRetry = $('#world-art-retry');

function syncWorldArtStatus() {
  if (!artStatus || !artRetry) return;
  const loading = [...missingRoomArt].some(id => roomArtPending.has(id));
  const missing = missingRoomArt.size > 0;
  artStatus.hidden = !missing;
  artStatus.querySelector('span').textContent = tr(loading ? '正在下载小星球素材' : '小星球素材尚未就绪');
  artRetry.hidden = loading || !missing;
}

async function loadWorldArt(ids, retry = false) {
  if (disposed || suspended || hostHidden) return;
  const requested = [...ids].filter(id => !roomArtPending.has(id) && (retry || !roomArtAttempted.has(id)));
  if (!requested.length) return;
  for (const id of requested) {
    roomArtAttempted.add(id);
    roomArtPending.add(id);
  }
  syncWorldArtStatus();
  try {
    await api('/world/art', 'POST', { ids: requested, retry });
    if (!disposed && !suspended) await refresh();
  } catch {
    // Keep the room usable and leave the retry available.
  } finally {
    for (const id of requested) roomArtPending.delete(id);
    syncWorldArtStatus();
  }
}

if (artRetry) artRetry.onclick = () => void loadWorldArt(missingRoomArt, true);
addEventListener('starport-language-changed', syncWorldArtStatus, listenOptions);

function refreshPlayerSkins() {
  return Promise.resolve().then(() => globalThis.StarportWorldPlayerSkins?.reloadWorkshopPlayerSkins?.()).catch(() => {});
}
addEventListener('starport-player-skins-changed', () => {
  app.playerSkinId = readPlayerSkinId();
  void sync();
}, listenOptions);

function requestPoseAsset(id) {
  if (!wantedAssets.has(id) || requestedPoses.has(id) || assets.has(id) || (assetQueue.retryIn(id) ?? 0) > 0) return;
  const request = assetQueue.load([assetEntries.get(id)], 2);
  requestedPoses.set(id, request);
  void request.then(() => {
    if (requestedPoses.get(id) === request) requestedPoses.delete(id);
  });
}

function scheduleAssetRecovery() {
  clearTimeout(assetRecoveryTimer);
  if (!ready || suspended || disposed || document.hidden || navigator.onLine === false) return;
  let delay = Infinity;
  for (const id of wantedAssets) {
    if (backgroundReady || primaryAssets.has(id)) {
      delay = Math.min(delay, assetQueue.retryIn(id, { automatic: true }) ?? Infinity);
    }
  }
  if (Number.isFinite(delay)) assetRecoveryTimer = setTimeout(recoverAssets, delay);
}

function recoverAssets() {
  if (!ready || suspended || disposed || document.hidden || navigator.onLine === false) return;
  const primary = [], secondary = [];
  for (const id of wantedAssets) {
    if (assetQueue.retryIn(id, { automatic: true }) !== 0) continue;
    if (primaryAssets.has(id)) primary.push(assetEntries.get(id));
    else if (backgroundReady) secondary.push(assetEntries.get(id));
  }
  void assetQueue.load(primary, 2);
  void assetQueue.load(secondary, 0);
  scheduleAssetRecovery();
}

function resumeAssetRecovery() {
  if (!ready || suspended || disposed || document.hidden || navigator.onLine === false) return;
  assetQueue.resumeRetries();
  recoverAssets();
}

function syncRoomAssets(residents) {
  const player = resolvePlayerSkin(app.playerSkinId);
  const playerAssets = new Set((player.workshopAssets || []).map(entry => entry.id));
  for (const id of registeredPlayerAssets) {
    if (!playerAssets.has(id)) assetEntries.delete(id);
  }
  registeredPlayerAssets = playerAssets;
  for (const entry of player.workshopAssets || []) assetEntries.set(entry.id, entry);
  const sprites = [player, ...residents.map(resolveCompanionSpriteSet)].filter(Boolean);
  const primary = new Set([
    floorId, ...sprites.map(set => set.idle),
    ...roomFurniture(app.layout?.room2d).map(item => furnitureDefinition(item.kind).assetId),
  ].filter(id => assetEntries.has(id)));
  const activeRigs = [
    resolveCharacterRig(player, rigs),
    ...residents.map(resident => resolveCharacterRig(resolveCompanionSpriteSet(resident), rigs, companionRigBase(resident) ?? null)),
  ].filter(Boolean);
  const secondary = new Set([
    ...sprites.flatMap(set => [set.sit, set.happy]),
    ...activeRigs.flatMap(rig => [rig.happyHead,...rig.parts.flatMap(part => [part.assetId,part.bentAssetId])]),
  ].filter(id => assetEntries.has(id) && !primary.has(id)));
  const pairedArt = residents.flatMap(resident => {
    const pair = resolveTietiePair(player, resident);
    return pair ? [pair.c1, pair.c2].filter(id => assetEntries.has(id)) : [];
  });
  const managed = Array.isArray(app.worldState.worldArt);
  const available = new Set([...(app.worldState.worldArt || []), ...starterArt()]);
  const desired = [...primary, ...secondary, ...(backgroundReady ? pairedArt : [])];
  missingRoomArt = new Set(managed ? desired.filter(id => !playerAssets.has(id))
    .map(worldAssetPack).filter(id => !available.has(id)) : []);
  syncWorldArtStatus();
  void loadWorldArt(missingRoomArt);
  const usable = id => !managed || playerAssets.has(id) || available.has(worldAssetPack(id));
  const foregroundIds = [...primary].filter(usable);
  const backgroundIds = [...secondary, ...pairedArt].filter(usable);
  const plan = JSON.stringify([app.roomId, player.id, foregroundIds, backgroundIds, backgroundReady]);
  if (plan === previousPlan) return;
  previousPlan = plan;
  requestedPoses.clear();
  primaryAssets = new Set(foregroundIds);
  wantedAssets = new Set([...foregroundIds, ...backgroundIds]);
  assetQueue.retain(wantedAssets);
  for (const id of assets.keys()) if (!wantedAssets.has(id)) assets.delete(id);
  const foreground = assetQueue.load(foregroundIds.map(id => assetEntries.get(id)), 2);
  if (backgroundReady) void assetQueue.load(backgroundIds.map(id => assetEntries.get(id)), 0);
  scheduleAssetRecovery();
  return foreground;
}

async function loadManifest(entrySignal, attempt) {
  if (manifestLoaded) return;
  const version = $('meta[name="world-assets-version"]')?.content;
  const query = new URLSearchParams();
  if (version) query.set('v', version);
  // A stalled document preload can outlive the fetch that was waiting on it.
  if (attempt > 1) query.set('retry', String(attempt));
  const deadline = requestLifetime(10_000, entrySignal);
  try {
    const manifest = await untilAbort(deadline.signal, async () => {
      const response = await fetch('/world/assets/manifest.json?' + query, { signal: deadline.signal });
      if (!response.ok) throw new Error('无法读取客厅素材清单');
      return response.json();
    });
    deadline.signal.throwIfAborted();
    for (const [base, rig] of Object.entries(manifest.rigs || {})) rigs.set(base, rig);
    for (const entry of manifest.assets || []) assetEntries.set(entry.id, entry);
    manifestLoaded = true;
  } catch (error) {
    if (deadline.signal.reason?.name === 'TimeoutError') throw new Error('读取客厅素材清单超时');
    throw error;
  } finally {
    deadline.dispose();
  }
}

function scheduleRoomDetails() {
  clearTimeout(backgroundTimer);
  backgroundTimer = setTimeout(() => {
    if (disposed || suspended || hostHidden) return;
    backgroundReady = true;
    void syncRoomAssets(store.residents());
  }, 350);
}

function firstLiveSnapshot(signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let waiting = true;
    function finish() {
      waiting = false;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
    function abort() {
      finish();
      reject(signal.reason);
    }
    function proceed() {
      if (!waiting || signal.aborted) return false;
      finish();
      resolve();
      return true;
    }
    const timer = setTimeout(proceed, 400);
    signal.addEventListener('abort', abort, { once: true });
    connectLive(proceed);
  });
}

async function boot(signal, attempt) {
  const statesReady = firstLiveSnapshot(signal).then(() => {
    signal.throwIfAborted();
    return store.refreshStates(signal);
  });
  const manifest = loadManifest(signal, attempt);
  const webp = supportsWebp();
  await Promise.all([statesReady, manifest]);
  starterWebp = await webp;
  signal.throwIfAborted();
  if (!app.layout) throw new Error('无法读取小星球布局');
  const localArt = syncRoomAssets(store.residents());
  if (!Array.isArray(app.worldState?.worldArt)) await localArt;
  signal.throwIfAborted();
  resize();
  if (hostId && hostWindow) {
    let timer;
    try { await Promise.race([hostConnected, new Promise(resolve => { timer = setTimeout(resolve, 350); })]); }
    finally { clearTimeout(timer); }
    signal.throwIfAborted();
  }
  renderer.switchScene('living-room');
  ready = true;
  syncSceneChrome();
  sync();
  renderer.render(ctx, 1);
  $('#entry-curtain').hidden = true;
  canvas.dataset.ready = 'true';
  if (!hostHidden) focusViewport();
  syncLoop();
  scheduleRoomDetails();
  scheduleAssetRecovery();
  if (entryContext) {
    const context = entryContext;
    entryContext = null;
    updateHostContext(context);
  }
  if (!suspended && !hostHidden) {
    ensureMusicOnEntry();
    connectLive();
    syncBondPresence();
    if (startupRefreshPending) {
      startupRefreshPending = false;
      void refresh();
    }
  }
}

function sendBondPresence(lease, state, companionIds = []) {
  const payload = { windowId: presenceWindowId, leaseId: lease.id, sequence: ++presenceSequence,
    roomId: lease.roomId, state, companionIds };
  void api('/intimacy/presence', 'POST', payload, false, { keepalive: state === 'stop' })
    .then(result => { if (state === 'ping' && Object.keys(result.bonds || {}).length) store.receiveBonds(result.bonds); })
    .catch(() => {});
}
function stopBondPresence() {
  if (!presenceLease) return;
  const lease = presenceLease;
  presenceLease = null;
  sendBondPresence(lease, 'stop');
}
function syncBondPresence(heartbeat = false) {
  if (!ready || renderer.active !== scene || !disconnectLive || suspended || document.hidden || app.mode === 'build' ||
      (isEmbedded && window.parent.StarportWorldDock?.isEmbedVisible?.() === false)) {
    stopBondPresence();
    return;
  }
  const roomId = app.roomId;
  if (presenceLease?.roomId === roomId && heartbeat !== true) return;
  if (presenceLease?.roomId !== roomId) {
    stopBondPresence();
    presenceLease = { id: ++presenceLeaseId, roomId };
  }
  const companionIds = [...new Set((app.layout?.residents || []).map(row => row.companionId)
    .filter(id => id && Object.hasOwn(app.bonds, id)))].slice(0, 32);
  sendBondPresence(presenceLease, 'ping', companionIds);
}
for (const action of ['pat', 'greet', 'nudge', 'tietie']) {
  worldHooks.events.addEventListener('companion:' + action, ({ detail }) => {
    if (detail.dryRun || !detail.companionId || !Object.hasOwn(app.bonds, detail.companionId) ||
        (action === 'nudge' && (!detail.yielded || !Number.isFinite(detail.movedDistance) || detail.movedDistance <= .01))) return;
    const payload = { ...detail, action, clientEventId: detail.clientEventId || newLayoutId() };
    const send = () => api('/intimacy/interact', 'POST', payload);
    void send().catch(error => error.status && error.status < 500 ? null : send()).then(result => {
      if (result) receiveBondUpdate(result);
    }).catch(() => {});
  });
}
const levelUpRevisions = new Map();
const completionReceipts = new Map();
function completionReceipt({ companionId, chatId, runId }) {
  const key = JSON.stringify([companionId, chatId, runId]);
  let receipt = completionReceipts.get(key);
  if (!receipt) {
    receipt = { epoch: roomFeedbackAllowed() ? audioLease.playbackEpoch : null, consumed: false };
    completionReceipts.set(key, receipt);
    if (completionReceipts.size > 128) completionReceipts.delete(completionReceipts.keys().next().value);
  }
  return receipt;
}
function receiveBondUpdate(packet) {
  const { companionId, bond, deleted, leveledUp, prevLevel } = packet;
  const old = app.bonds[companionId];
  store.receiveBonds(companionId && bond ? { [companionId]: bond } : null, deleted ? companionId : undefined, packet);
  // Direct cowork feedback is decided by the live completion packet, which carries
  // the settlement outcome even if this SSE is delayed or arrives first.
  if (packet.completionChatId && packet.completionRunId) {
    completionReceipt({ companionId, chatId: packet.completionChatId, runId: packet.completionRunId });
    return;
  }
  if (!leveledUp || !Number.isInteger(prevLevel) || !Number.isInteger(bond?.level) || bond.level <= prevLevel ||
      !Number.isInteger(bond.revision) || bond.revision < (old?.revision ?? -1) ||
      bond.revision <= (levelUpRevisions.get(companionId) ?? -1)) return;
  levelUpRevisions.set(companionId, bond.revision);
  if (!roomFeedbackAllowed()) return;
  const actor = scene.companions.find(row => row.resident.companionId === companionId && !row.resident.welcome);
  if (!actor) return;
  scene.receiveLevelUp(actor, packet.completionRunId);
}

function receiveWorkCompletion(packet) {
  const { roomCompletion: completion, chatId, runId, run, message } = packet;
  if (!completion || run || !chatId || !runId || completion.chatId !== chatId || completion.runId !== runId ||
      !packet.chat || message?.role !== 'assistant' ||
      message.status !== 'complete' || message.details?.runId !== runId ||
      !completion.companionId || message.details.companionId !== completion.companionId) return;
  const receipt = completionReceipt(completion);
  if (receipt.consumed) return;
  receipt.consumed = true;
  const update = completion.bondUpdate;
  if (update) receiveBondUpdate(update);
  if (receipt.epoch == null || receipt.epoch !== audioLease.playbackEpoch ||
      !roomFeedbackAllowed() || !Number.isInteger(completion.busy?.busyVersion) || !Array.isArray(completion.busy.busyCompanionIds)) return;
  store.receiveBusy(completion.busy);
  const actor = scene.companions.find(row => row.resident.companionId === completion.companionId && !row.resident.welcome);
  if (actor) scene.receiveWorkCompletion(actor, completion, receipt.epoch);
}

function captureMemorySnapshot(actor) {
  if (!canvas.width || !canvas.height || document.hidden || hostHidden) return;
  try {
    const { player } = scene;
    const portrait = [player,actor];
    const xs=portrait.map(p=>p.x), ys=portrait.map(p=>p.y);
    const leftFoot=Math.min(...xs),rightFoot=Math.max(...xs),topFoot=Math.min(...ys),bottomFoot=Math.max(...ys);
    const { scale, dpr, offset } = camera;
    const projectX = x => (x * scale + offset.x) * dpr;
    const projectY = y => (y * scale + offset.y) * dpr;
    const width = Math.min(canvas.width, canvas.height * 4 / 3,
      Math.max(320, rightFoot-leftFoot + 180, (bottomFoot-topFoot + 172) * 4 / 3) * scale * dpr);
    const height = width * 3 / 4;
    const left = Math.max(0, Math.min(canvas.width - width, projectX((leftFoot+rightFoot) / 2) - width / 2));
    const top = Math.max(0, Math.min(canvas.height - height, projectY((topFoot+bottomFoot) / 2 - 64) - height / 2));
    const photo = document.createElement('canvas');
    const maxEncodedLength = 524288;
    for (const size of [480, 320, 240]) {
      photo.width = size;
      photo.height = size * 3 / 4;
      const frame = photo.getContext('2d');
      if (!frame) return;
      frame.drawImage(canvas, left, top, width, height, 0, 0, photo.width, photo.height);
      const result = /^data:(image\/(?:webp|png));base64,(.+)$/.exec(photo.toDataURL('image/webp', .78));
      if (result && result[2].length <= maxEncodedLength) return { type: result[1], dataBase64: result[2] };
    }
  } catch {
    // Environments without an exportable canvas still record the memory and its context.
  }
}

const pendingDiscoveries = new Set();
worldHooks.events.addEventListener('companion:discovery', ({ detail: {
  companionId, roomId, discovery, dryRun, pocket, snapshot: livePhoto, variant, quote,
} }) => {
  if (dryRun) {
    const memory = BOND_DISCOVERIES[memoryBase(discovery)];
    if (memory) overlays.showToast(tr('[试演] 触发回忆「{title}」（未写入正式存档）', { title: tr(memory[0]) }));
    return;
  }
  const bond = app.bonds[companionId];
  const base = memoryBase(discovery);
  if (renderer.active !== scene || roomId !== app.roomId || !bond || recordedMemory(bond.discoveries, base)) return;
  const actor = scene.companions.find(row => row.resident.companionId === companionId && !row.resident.welcome);
  if (!actor) return;
  const key = companionId + ':' + base;
  if (pendingDiscoveries.has(key)) return;
  pendingDiscoveries.add(key);
  const { minute, phase, weather, clockMode, location } = scene.environment ?? {};
  const clockMinute = Number.isFinite(minute) ? Math.floor(minute) % 1440 : null;
  const twoDigits = value => String(value).padStart(2, '0');
  const details = {
    quote: pocket ? quote : actor.reaction?.until > scene.time ? actor.reaction.text : undefined,
    variant,
    locationName: '小星球',
    timePhase: phase, weather,
    planetTime: clockMinute === null ? undefined : twoDigits(Math.floor(clockMinute / 60)) + ':' + twoDigits(clockMinute % 60),
  };
  const environment = base === 'rainyTide' ? {
    clockMode, phase, weather, location: location && { name: location.name, lat: location.lat, lon: location.lon },
  } : undefined;
  const run = async () => {
    // Let the current interaction render, including its bubble and the opening of its pose.
    if (!pocket && !document.hidden) await new Promise(resolve => setTimeout(resolve, 170));
    const snapshot = pocket ? livePhoto : renderer.active === scene && roomId === app.roomId && scene.companions.includes(actor)
      ? captureMemorySnapshot(actor) : undefined;
    const send = photo => api('/intimacy/discover', 'POST',
      { companionId, roomId, action: discovery, details, environment, snapshot: photo });
    const result = await send(snapshot).catch(error => {
      if (snapshot && [400, 413].includes(error.status)) return send();
      return error.status && error.status < 500 ? null : send(snapshot);
    });
    if (result?.bond) store.receiveBonds({ [companionId]: result.bond });
    if (result?.inserted && result.appliedDelta > 0 && roomId === app.roomId && renderer.active === scene) {
      const message = pocket ? '收录《{title}》 · 羁绊 +{points}' : '收录回忆「{title}」 +{points}';
      overlays.showToast(tr(message, { title: tr(BOND_DISCOVERIES[base][0]), points: result.appliedDelta }));
    }
  };
  void run().catch(() => {}).finally(() => pendingDiscoveries.delete(key));
});
function connectLive(initialOpen) {
  if (disconnectLive || (hostHidden && !initialOpen)) return;
  const presenceTimer = setInterval(() => syncBondPresence(true), 60_000);
  const closeStream = subscribeHub({
    refresh, initialOpen,
    onOpen: refreshPlayerSkins,
    workshop(packet) {
      if (packet.item?.type === 'player' || (!packet.item && packet.action === 'remove')) void refreshPlayerSkins();
      if (WORLD_ART_PACK_ID.test(packet.id) && packet.action === 'remove') roomArtAttempted.add(packet.id);
      if (packet.item?.type === 'world' && !Array.isArray(app.worldState?.worldArt)) resumeAssetRecovery();
      if (packet.id === 'planet-room' && ['install', 'update', 'remove'].includes(packet.action) && trayBuilt) {
        $('#build-palette').replaceChildren();
        $('#build-categories').replaceChildren();
        trayBuilt = false;
        trayVersion = undefined;
      }
      return packet.item?.type === 'world' || WORLD_ART_PACK_ID.test(packet.id);
    },
    intimacy: receiveBondUpdate,
    busy: store.receiveBusy,
    message(packet) {
      const needsAttention = attentionKinds(packet).size > 0;
      const attentionUpdate = needsAttention || ((attentionPending || approvalOutstanding()) &&
        (Object.hasOwn(packet, 'run') || packet.patch?.unset?.includes('questions')));
      if (attentionUpdate) attentionVersion++;
      if (needsAttention) {
        attentionPending = true;
        attention.record(packet);
        clearBlockedIntimacy();
        audioLease.reconcileApproval(attention.blocking);
      }
      const wasActive = app.hubState.active?.includes(packet.chatId);
      const edited = store.recordLivePacketFileEdit(packet);
      sync();
      receiveWorkCompletion(packet);
      return attentionUpdate || edited || (Object.hasOwn(packet, 'run') && wasActive !== !!packet.run);
    },
  });
  disconnectLive = () => {
    closeStream();
    stopBondPresence();
    clearInterval(presenceTimer);
  };
  syncBondPresence();
}
const entryRetry = $('#entry-retry');
let entryAttempt;
let entryNumber = 0;
function cancelEntry() {
  if (!entryAttempt) return;
  const previous = entryAttempt;
  entryAttempt = null;
  previous.abort();
  closeLive();
  assetQueue.retain(new Set());
  assets.clear();
  wantedAssets.clear();
  primaryAssets.clear();
  requestedPoses.clear();
  previousPlan = '';
}

function enterRoom() {
  cancelEntry();
  const controller = entryAttempt = new AbortController();
  const attempt = ++entryNumber;
  const deadline = requestLifetime(35_000, controller.signal);
  startupRefreshPending = false;
  entryRetry.hidden = true;
  const entryLabel = $('#entry-curtain span');
  entryLabel.dataset.i18n = '正在进入客厅';
  entryLabel.textContent = tr(entryLabel.dataset.i18n);
  void untilAbort(deadline.signal, () => boot(deadline.signal, attempt)).then(() => {
    if (entryAttempt === controller) entryAttempt = null;
  }, error => {
    if (entryAttempt !== controller || disposed) return;
    cancelEntry();
    $('link[rel="preload"][href^="/world/assets/manifest.json"]')?.remove();
    const message = error.name === 'TimeoutError' ? '进入客厅超时，请重试' : error.message;
    delete entryLabel.dataset.i18n;
    entryLabel.textContent = tr('客厅加载失败 · {error}', { error: tr(message) });
    entryRetry.hidden = false;
    handleError(new Error(message));
  }).finally(deadline.dispose);
}
planetUi = mountPlanetSettings($('#planet-settings'), planet, lifecycle.signal);
function ensureMusicOnEntry() {
  const speaker = roomFurniture(app.layout?.room2d).find(item => item.kind === 'music-speaker');
  globalThis.StarportMusic?.ensureWorldAutoPlay?.({ speakerId: speaker?.id || '' });
}
function syncPlanetActivity() {
  planet.setActive(ready && !disposed && !suspended && !hostHidden && !document.hidden && renderer.active === scene && !renderer.pending);
}
addEventListener('storage', event => planet.onStorage(event.key), listenOptions);
planet.start();
entryRetry.onclick = enterRoom;
enterRoom();
