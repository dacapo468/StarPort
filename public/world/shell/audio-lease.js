export const AMBIANCE_PROFILES = Object.freeze({
  quiet: Object.freeze({ autonomous: false, leisure: [24, 36], seatChance: .82 }),
  daily: Object.freeze({ autonomous: true, leisure: [12, 22], social: [75, 110], socialRadius: 120,
    intimacyStart: 115, intimacy: [150, 210], inviteStart: 240, invite: [330, 480],
    visitStart: 135, visit: [100, 200], sofaStart: 20, sofa: [24, 24],
    environment: [150, 300], passBy: 70, seatChance: .65, ambientMs: 40_000, interactionMs: 1200 }),
  lively: Object.freeze({ autonomous: true, leisure: [6, 11], social: [27, 43], socialRadius: 165,
    intimacyStart: 20, intimacy: [38, 58], inviteStart: 68, invite: [95, 145],
    visitStart: 40, visit: [38, 64], sofaStart: 12, sofa: [14, 20],
    environment: [85, 170], passBy: 40, seatChance: .88, ambientMs: 6000, interactionMs: 650 }),
});
export const AMBIANCES = Object.keys(AMBIANCE_PROFILES);
export const ambianceDelay = ([min, max]) => min + Math.random() * (max - min);

const keys = {
  ambiance: 'starport-world-ambiance', muted: 'starport-world-audio-muted',
  volume: 'starport-world-audio-volume', pin: 'starport-world-audio-pin',
  musicVolume: 'starport-world-audio-music', sfxVolume: 'starport-world-audio-sfx',
  voiceVolume: 'starport-world-audio-voice',
};
const volumeDefaults = { volume: .7, musicVolume: .72, sfxVolume: .85, voiceVolume: .85 };
const channelVolume = { music: 'musicVolume', sfx: 'sfxVolume', voice: 'voiceVolume' };
const clampVolume = value => Math.max(0, Math.min(1, value));
const ambientGain = { quiet: 0, daily: .65, lively: .92 };
const PREVIEW_THROTTLE = 200;
const PREVIEW_WINDOW = 420;
const LOCK = 'starport-world-audio-playback';
// A clean close keeps the preference enabled without naming a window.
const PIN_AVAILABLE = 'enabled';
const PIN_PROBE_MS = 300;
const newId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const compare = (a, b) => a.priority - b.priority || a.at - b.at || a.id.localeCompare(b.id);
const PEER_DISCOVERY_MS = 100;
const PEER_HEARTBEAT_MS = 700;
const PEER_TIMEOUT_MS = 4 * PEER_HEARTBEAT_MS;

function createPeerAudioLease(channel, id, now, onOwnership) {
  const peers = new Map();
  let claim = { id, priority: 0, at: 0 };
  let owned = false, timer;
  let readyAt = Infinity, heartbeatAt = Infinity;

  function sync({ publish = false, probe = false } = {}) {
    clearTimeout(timer);
    const time = now();
    let nextExpiry = Infinity, blocked = false;
    for (const [peerId, peer] of peers) {
      if (peer.expires <= time) peers.delete(peerId);
      else {
        nextExpiry = Math.min(nextExpiry, peer.expires);
        if (compare(peer, claim) > 0 || (!owned && peer.owned)) blocked = true;
      }
    }
    const eligible = !!claim.priority && time >= readyAt && !blocked;
    const changed = owned !== eligible;
    if (changed) {
      owned = eligible;
      // An incumbent must stop its sources before it announces the release.
      onOwnership(owned);
    }
    if (publish || changed || time >= heartbeatAt) {
      channel.postMessage({ type: 'fallback-audio-claim', ...claim, owned, probe });
      heartbeatAt = claim.priority ? time + PEER_HEARTBEAT_MS : Infinity;
    }
    if (claim.priority) {
      const next = Math.min(time < readyAt ? readyAt : Infinity, heartbeatAt, nextExpiry);
      timer = setTimeout(sync, Math.max(1, next - time));
    }
  }

  return {
    get owned() { return owned; },
    update(next) {
      const changed = next.priority !== claim.priority || next.at !== claim.at;
      const probe = !!next.priority && !claim.priority;
      if (probe) readyAt = now() + PEER_DISCOVERY_MS;
      else if (!next.priority) readyAt = Infinity;
      claim = next;
      if (changed) sync({ publish: true, probe });
    },
    receive(data) {
      if (data.id === id || typeof data.id !== 'string' || ![0, 1, 2].includes(data.priority) ||
          !Number.isFinite(data.at) || typeof data.owned !== 'boolean') return;
      if (data.priority) peers.set(data.id, { ...data, expires: now() + PEER_TIMEOUT_MS });
      else peers.delete(data.id);
      if (claim.priority) sync({ publish: data.probe === true });
    },
    dispose() {
      this.update({ ...claim, priority: 0 });
      clearTimeout(timer);
      peers.clear();
    },
  };
}

export function packetNeedsAttention(packet) {
  const details = packet?.message?.details;
  const patch = packet?.patch;
  const fields = patch?.fields;
  return [packet?.run, packet, details, patch, fields, patch?.details, fields?.details,
    ...[patch?.appendDetails, fields?.appendDetails].filter(Boolean)].some(value =>
    ['approvals', 'questions', 'awaitingApproval', 'asking'].some(key => Array.isArray(value?.[key]) && value[key].length));
}

export function createAudioLease({
  sound, embedded = false, hostId, state = () => ({}), onChange = () => {}, onActivityLoss = () => {}, onPlaybackInvalidated = () => {},
  win = window, doc = document, storage = localStorage, locks = navigator.locks,
  openChannel = name => typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null,
  now = Date.now, id = newId(), music = () => globalThis.StarportMusic,
}) {
  const channel = openChannel('starport-world-audio');
  const lifecycle = new AbortController();
  const options = { signal: lifecycle.signal };
  let settings, held, pending, paused = false, disposed = false, unlocked = false, hostSuspended = false;
  let weather = 'clear', deviceSuspended = false, preview, previewTimer, previewTailTimer, lastPreview = -Infinity;
  let activatedAt = 0;
  let claim = { id, priority: 0, at: activatedAt };
  let approval = false, typingTimer, peerTimer, peerClaim;
  let pinProbe, pinProbeSequence = 0;
  let activityAudible = false;
  let effectsAudible = false;
  const effectRevocations = new Set();
  const typingHosts = new Map();
  function typing() {
    const time = now();
    for (const entry of typingHosts.values()) if (entry.until > time) return true;
    return false;
  }
  let spatial, duckCore;
  function syncDucking(gain) {
    const core = gain < 1 && ownsAudio() && desired() ? music()?._core : null;
    if (duckCore && duckCore !== core) {
      duckCore.setDucking?.(1, id);
      duckCore = null;
    }
    if (core?.setDucking?.(gain, id)) duckCore = core;
  }
  const unlistenDucking = sound.onDuckChange?.(syncDucking);
  let lastInteraction = -Infinity, lastAmbient = now(), lastBackground = -Infinity;
  let playbackEpoch = 0, pendingVoice, activeVoice;
  let feedbackWasAllowed = false;
  function invalidatePlayback({ keepAmbient = false } = {}) {
    playbackEpoch++;
    syncDucking(1);
    pendingVoice = null;
    activeVoice = null;
    sound.pruneVoiceLoads?.();
    if (keepAmbient && sound.stopCues) sound.stopCues();
    else sound.stopAll();
    onPlaybackInvalidated();
  }
  const fallback = !locks && channel ? createPeerAudioLease(channel, id, now, owned => {
    if (owned) reconcilePermissions();
    else release();
    if (!disposed) onChange();
  }) : null;
  const ownsAudio = () => !!held || !!fallback?.owned;

  function get(key) {
    try { return storage.getItem(keys[key]); } catch { return null; }
  }
  function save(key, value) {
    try {
      storage.setItem(keys[key], String(value));
      return true;
    } catch { return false; }
  }
  const pinActive = () => !paused && !hostSuspended && !disposed;
  function clearPinProbe() {
    clearTimeout(pinProbe?.timer);
    pinProbe = undefined;
  }
  function probePin(owner) {
    const request = ++pinProbeSequence;
    const timer = setTimeout(() => {
      clearPinProbe();
      refreshSettings(owner);
    }, PIN_PROBE_MS);
    pinProbe = { owner, request, timer };
    channel.postMessage({ type: 'pin-probe', owner, requester: id, request });
  }
  function read(reclaim) {
    const ambiance = get('ambiance');
    const volumes = Object.fromEntries(Object.entries(volumeDefaults).map(([key, fallback]) => {
      const stored = get(key);
      return [key, stored != null && String(stored).trim() && Number.isFinite(Number(stored)) ? clampVolume(Number(stored)) : fallback];
    }));
    let pin = get('pin') || '';
    if (ambiance === 'quiet') {
      if (pin) save('pin', '');
      pin = '';
    } else if (pinActive() && (pin === PIN_AVAILABLE || (pin && pin === reclaim))) {
      // Re-read at the point of claiming: another window may have claimed,
      // disabled, or transferred the preference during the probe.
      if (get('pin') === pin && save('pin', id)) {
        pin = id;
        queueMicrotask(() => {
          if (!disposed) channel?.postMessage({ type: 'settings' });
        });
      } else pin = get('pin') || '';
    }
    if (pin === PIN_AVAILABLE) pin = '';
    if (pinProbe?.owner !== pin || !pinActive()) clearPinProbe();
    if (channel && pinActive() && pin && pin !== id && !pinProbe) probePin(pin);
    return { ambiance: AMBIANCES.includes(ambiance) ? ambiance : 'daily', muted: get('muted') === '1',
      ...volumes, pin };
  }
  function refreshSettings(reclaim) { applySettings(read(reclaim)); }
  function releasePin() {
    if (get('pin') !== id) return false;
    return save('pin', get('ambiance') === 'quiet' ? '' : PIN_AVAILABLE);
  }
  function update(next) {
    for (const [key, value] of Object.entries(next)) {
      save(key, key === 'muted' ? Number(value) : value);
    }
    if (Object.hasOwn(next, 'pin')) clearPinProbe();
    applySettings({ ...settings, ...next });
    channel?.postMessage({ type: 'settings' });
  }
  function applySettings(next) {
    const changed = key => settings[key] !== next[key];
    if (['ambiance', 'volume', 'sfxVolume', 'voiceVolume', 'pin'].some(changed)) invalidatePlayback({ keepAmbient: true });
    if (changed('muted') && next.muted) cancelPreview();
    const musicChanged = ['volume', 'musicVolume', 'muted'].some(changed);
    settings = next;
    if (musicChanged) music()?.refreshWorldMix?.();
    sync();
  }
  function environment({ requireUnlock = true, settingsPreview = false } = {}) {
    const flags = state();
    let visible = !doc.hidden && !paused && !hostSuspended;
    let focused = doc.hasFocus();
    if (embedded) {
      try {
        const frame = win.frameElement;
        const host = win.parent.document;
        visible = visible && !host.hidden && !!frame?.clientWidth && !!frame?.clientHeight &&
          win.parent.StarportWorldDock?.isEmbedVisible?.() !== false;
        focused = focused && host.hasFocus() && host.activeElement === frame;
      } catch { visible = false; }
    }
    const pinned = settings.pin === id;
    return { focused, visible, blocked: disposed || (requireUnlock && !unlocked) || !settings.volume ||
      settings.muted || flags.switching || flags.building || flags.approval || approval ||
      (!settingsPreview && (flags.overlay || (!pinned && typing()))) };
  }
  function roomFeedbackAllowed() {
    const { visible, blocked } = environment({ requireUnlock: false });
    return visible && !blocked && settings.ambiance !== 'quiet';
  }
  function desired() {
    const { visible, blocked, focused } = environment();
    if (!visible || blocked) return 0;
    if (focused) return 2;
    return !state().activity && !state().activitySfx && settings.ambiance !== 'quiet' && settings.pin === id ? 1 : 0;
  }

  function activityAllowed() {
    return !!state().activity && foregroundPermission();
  }
  function foregroundPermission() {
    if ((locks || fallback) && !ownsAudio()) return false;
    const { focused, visible, blocked } = environment();
    return focused && visible && !blocked && !(peerClaim && compare(claim, peerClaim) <= 0);
  }
  function effectsAllowed() {
    return !!state().activitySfx && !!gainFor('sfx') && ownsAudio() && foregroundPermission();
  }
  const gainFor = channel => settings.volume * (channel === 'master' ? 1 : settings[channelVolume[channel]]);
  function canPreview(channel) {
    const { visible, focused, blocked } = environment({ requireUnlock: false, settingsPreview: true });
    return visible && focused && !blocked && gainFor(channel) > 0;
  }
  const previewWanted = () => preview && now() <= preview.until && canPreview(preview.channel);
  const leasePriority = () => previewWanted() ? 2 : desired();
  function cancelPreview() {
    clearTimeout(previewTailTimer);
    clearTimeout(previewTimer);
    if (preview) sound.cancelPreview?.();
    preview = undefined;
  }
  function tryPreview() {
    if (!previewWanted() || !preview.ready || preview.played || ((locks || fallback) && !ownsAudio()) ||
        (peerClaim && compare(claim, peerClaim) <= 0)) return;
    const volume = gainFor(preview.channel);
    if (preview.draw ? preview.draw(volume) : sound.preview?.(preview.channel, volume)) {
      preview.played = true;
      preview.volume = volume;
    }
  }
  function previewChannel(channel, { trailing = false, draw, owner } = {}) {
    clearTimeout(previewTailTimer);
    if (channel === 'volume') channel = 'master';
    if (channel !== 'master' && !Object.hasOwn(channelVolume, channel)) return false;
    const at = now();
    if (!canPreview(channel) || !(draw || sound.preview)) return false;
    if (trailing && preview?.channel === channel && preview.played && preview.volume === gainFor(channel)) return false;
    const wait = PREVIEW_THROTTLE - (at - lastPreview);
    if (wait > 0 && !draw) {
      if (trailing) {
        const overlay = Boolean(state().overlay);
        previewTailTimer = setTimeout(() => {
          if (Boolean(state().overlay) === overlay) previewChannel(channel, { trailing: true });
        }, wait);
      }
      return false;
    }
    cancelPreview();
    lastPreview = activatedAt = at;
    const job = preview = { channel, until: at + PREVIEW_WINDOW, ready: false, played: false, draw, owner };
    previewTimer = setTimeout(() => { cancelPreview(); sync(); }, PREVIEW_WINDOW);
    unlocked = true;
    deviceSuspended = false;
    const wake = sound.unlock();
    if (wake?.then) void wake.then(() => {
      if (preview !== job) return;
      job.ready = true;
      sync();
    }, () => {});
    else job.ready = true;
    sync();
    return true;
  }
  function syncWeather() {
    const priority = desired();
    const flags = state();
    const level = ownsAudio() && priority && !flags.activity && !flags.activitySfx ?
      gainFor('sfx') * ambientGain[settings.ambiance] * (priority === 1 ? .72 : 1) : 0;
    sound.setAmbient?.(weather, level);
  }
  function suspendDevice() {
    cancelPreview();
    invalidatePlayback();
    deviceSuspended = true;
    sound.suspend?.();
  }
  function resumeDevice() {
    if (!deviceSuspended || !desired()) return;
    deviceSuspended = false;
    const wake = sound.unlock();
    void wake?.then?.(syncWeather, () => {});
  }
  function reconcileEffects(allowed) {
    const lost = effectsAudible && !allowed;
    effectsAudible = allowed;
    if (lost) {
      for (const revoke of effectRevocations) {
        try { revoke(); } catch (error) { console.error(error); }
      }
    }
  }
  function reconcilePermissions() {
    reconcileActivity(activityAllowed());
    reconcileEffects(effectsAllowed());
    resumeDevice();
    syncWeather();
    tryPreview();
  }

  function reconcileActivity(allowed) {
    const lost = activityAudible && !allowed;
    activityAudible = allowed;
    if (lost) {
      try { onActivityLoss(); } catch (error) { console.error(error); }
    }
  }
  function releaseSpatialGain() {
    const old = spatial;
    spatial = null;
    if (old?.core.__spSpatialOwner !== id) return;
    delete old.core.__spSpatialOwner;
    if (old.music._core === old.core) old.music.setSpatialGain(1);
    else old.core.setSpatialGain?.(1);
  }
  function release() {
    reconcileEffects(false);
    reconcileActivity(false);
    if (pending) {
      pending.abort();
      pending = null;
    }
    invalidatePlayback();
    releaseSpatialGain();
    if (held) {
      const done = held;
      held = null;
      done();
    }
  }
  function acquire() {
    if (!locks || held || pending || (peerClaim && compare(claim, peerClaim) <= 0)) return;
    const controller = pending = new AbortController();
    void locks.request(LOCK, { mode: 'exclusive', signal: controller.signal }, async () => {
      if (pending === controller) pending = null;
      if (controller.signal.aborted || !leasePriority()) return;
      await new Promise(resolve => {
        held = resolve;
        reconcilePermissions();
        onChange();
      });
    }).catch(() => {}).finally(() => {
      if (pending === controller) pending = null;
    });
  }
  let foreground = false;
  function updateForeground(priority) {
    if (foreground && priority < 2) invalidatePlayback({ keepAmbient: priority > 0 });
    foreground = priority === 2;
  }

  function revalidateVoice() {
    if (pendingVoice && !pendingVoice.valid()) {
      pendingVoice = null;
      sound.pruneVoiceLoads?.();
    }
    if (activeVoice && (!sound.voicePlaying || !activeVoice.valid())) {
      if (sound.voicePlaying) sound.cancelVoice?.();
      activeVoice = null;
    }
  }
  function sync() {
    if (disposed) return;
    if (preview && !previewWanted()) cancelPreview();
    const feedbackAllowed = roomFeedbackAllowed();
    if (feedbackWasAllowed && !feedbackAllowed) invalidatePlayback();
    feedbackWasAllowed = feedbackAllowed;
    revalidateVoice();
    const priority = leasePriority();
    updateForeground(desired());
    if (priority !== claim.priority || (priority && activatedAt !== claim.at)) {
      claim = { id, priority, at: activatedAt };
      if (fallback) fallback.update(claim);
      else channel?.postMessage({ type: 'yield-request', ...claim });
    }
    if (peerClaim && compare(claim, peerClaim) > 0) {
      peerClaim = null;
      clearTimeout(peerTimer);
    }
    reconcilePermissions();
    if (!priority) {
      if (held || pending || spatial) release();
    } else acquire();
    onChange();
  }
  function receive({ data }) {
    if (disposed || !data) return;
    if (data.type === 'pin-probe' && data.owner === id) {
      if (pinActive() && get('pin') === id && get('ambiance') !== 'quiet') {
        channel.postMessage({ ...data, type: 'pin-present' });
      }
      return;
    }
    if (data.type === 'pin-present' && data.requester === id &&
        pinProbe?.owner === data.owner && pinProbe?.request === data.request) {
      clearTimeout(pinProbe.timer);
      return;
    }
    if (hostSuspended && data.type !== 'settings') return;
    if (data.type === 'settings') refreshSettings();
    else if (data.type === 'host-typing') hostTyping(data);
    else if (data.type === 'fallback-audio-claim') fallback?.receive(data);
    else if (data.type === 'yield-request' && data.id !== id &&
        typeof data.id === 'string' && [0, 1, 2].includes(data.priority) && Number.isFinite(data.at)) {
      if (peerClaim?.id === data.id && compare(data, claim) <= 0) {
        peerClaim = null;
        clearTimeout(peerTimer);
        sync();
      } else if (claim.priority && compare(data, claim) > 0 &&
          (!peerClaim || peerClaim.id === data.id || compare(data, peerClaim) > 0)) {
        peerClaim = data;
        // Stop the current sound and restore its music core before releasing the lock.
        release();
        clearTimeout(peerTimer);
        peerTimer = setTimeout(() => { peerClaim = null; sync(); }, 1000);
        onChange();
      }
    }
  }
  function scheduleTyping() {
    clearTimeout(typingTimer);
    const next = Math.min(...[...typingHosts.values()].filter(entry => entry.until > now()).map(entry => entry.until));
    if (Number.isFinite(next)) typingTimer = setTimeout(() => { scheduleTyping(); sync(); }, next - now());
  }
  function hostTyping(data) {
    if (embedded && data.hostId !== hostId) return;
    if (data.state && (typeof data.hostId !== 'string' || !['active', 'end'].includes(data.state))) return;
    if (!Number.isFinite(data.at) || !Number.isFinite(data.ttlMs)) return;
    const key = data.hostId || '';
    for (const [id, entry] of typingHosts) if (now() - entry.at > 10_000) typingHosts.delete(id);
    const previous = typingHosts.get(key);
    if (data.at < (previous?.at ?? -Infinity) || Math.abs(now() - data.at) > 4000 ||
        (previous?.at === data.at && previous.until === 0 && data.state !== 'end')) return;
    const until = data.state === 'end' ? 0 : Math.min(now() + 4000, data.at + Math.max(0, Math.min(data.ttlMs, 4000)));
    typingHosts.set(key, { at: data.at, until });
    scheduleTyping();
    sync();
  }
  function playback(category, channel) {
    const priority = desired();
    if (!ownsAudio() || !priority) return null;
    updateForeground(priority);
    const background = priority === 1;
    if (background && (category !== 'ambient' || now() - lastBackground < 14_000)) return null;
    const volume = gainFor(channel) * (background ? .72 : 1);
    return volume > 0 ? { background, volume } : null;
  }
  function unlock() {
    if (disposed || paused || hostSuspended) return;
    unlocked = true;
    activatedAt = now();
    deviceSuspended = false;
    const wake = sound.unlock();
    void wake?.then?.(syncWeather, () => {});
    sync();
  }
  function pagehide(event) {
    paused = true;
    clearPinProbe();
    clearTimeout(typingTimer);
    clearTimeout(peerTimer);
    peerClaim = null;
    sync();
    suspendDevice();
    if (!event.persisted) dispose();
  }
  function pageshow() {
    paused = false;
    scheduleTyping();
    refreshSettings();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPreview();
    if (fallback?.owned) fallback.dispose();
    else { fallback?.dispose(); release(); }
    lifecycle.abort();
    clearTimeout(typingTimer);
    clearTimeout(peerTimer);
    clearPinProbe();
    if (releasePin()) channel?.postMessage({ type: 'settings' });
    channel?.close();
    unlistenDucking?.();
    sound.dispose();
  }
  win.addEventListener('focus', () => { activatedAt = now(); sync(); }, options);
  for (const event of ['blur', 'resize']) win.addEventListener(event, sync, options);
  if (embedded) {
    try {
      win.parent.addEventListener('focus', sync, options);
      win.parent.addEventListener('blur', sync, options);
      win.parent.document.addEventListener('focusin', sync, options);
      win.parent.document.addEventListener('starport-world-coverage', sync, options);
    } catch {}
  }
  win.addEventListener('pagehide', pagehide, options);
  win.addEventListener('pageshow', pageshow, options);
  win.addEventListener('starport-music-volume', () => refreshSettings(), options);
  win.addEventListener('storage', event => {
    if (!event.key || Object.values(keys).includes(event.key)) refreshSettings();
  }, options);
  doc.addEventListener('visibilitychange', () => {
    sync();
    if (doc.hidden) suspendDevice();
  }, options);
  channel?.addEventListener('message', receive, options);
  settings = read();

  function setPin(enabled) {
    if (!pinActive() || settings.ambiance === 'quiet') return;
    if (enabled) update({ pin: id });
    else if (get('pin') === id) update({ pin: '' });
  }
  function setHostSuspended(next, { keepPin = false } = {}) {
    if (hostSuspended === next) return;
    hostSuspended = next;
    if (next) {
      clearTimeout(typingTimer);
      clearTimeout(peerTimer);
      clearPinProbe();
      typingHosts.clear();
      peerClaim = null;
      suspendDevice();
      sync();
      if (!keepPin && releasePin()) {
        refreshSettings();
        channel?.postMessage({ type: 'settings' });
      }
    } else {
      refreshSettings();
    }
  }
  const setLevel = (key, value) => { if (Number.isFinite(value)) update({ [key]: clampVolume(value) }); };

  return {
    id, get settings() { return { ...settings }; }, get owned() { return ownsAudio(); }, get typing() { return typing(); },
    get playbackEpoch() { return playbackEpoch; },
    get roomFeedbackAllowed() { return roomFeedbackAllowed(); },
    get activityAllowed() { return activityAllowed(); },
    get activityVolume() { return activityAllowed() ? gainFor('music') : null; },
    get activityEffectVolume() { return effectsAllowed() ? gainFor('sfx') : null; },
    onActivityEffectRevoked(revoke) {
      effectRevocations.add(revoke);
      return () => effectRevocations.delete(revoke);
    },
    get intimacyTyping() { return Boolean(hostId && typingHosts.get(hostId)?.until > now()); },
    unlock, sync, hostTyping, dispose, releaseSpatialGain, invalidatePlayback, revalidateVoice,
    setAmbiance(ambiance) {
      if (AMBIANCES.includes(ambiance)) update(ambiance === 'quiet' ? { ambiance, pin: '' } : { ambiance });
    },
    setHostSuspended,
    suspend: (options) => setHostSuspended(true, options),
    setWeather(next) {
      if (next !== weather) { weather = next; syncWeather(); }
    },
    setMuted(muted) { update({ muted: !!muted }); },
    setVolume: value => setLevel('volume', value),
    setMusicVolume: value => setLevel('musicVolume', value),
    setSfxVolume: value => setLevel('sfxVolume', value),
    setVoiceVolume: value => setLevel('voiceVolume', value),
    previewChannel,
    setPin,
    togglePin() { setPin(settings.pin !== id); },
    suppressForApproval() { approval = true; sync(); },
    reconcileApproval(outstanding) { approval = outstanding; sync(); },
    auditionVoice: (profile, options) =>
      previewChannel('voice', { owner: options.owner, draw: volume => sound.voice(profile, volume, options) }),
    auditionEffect: (name, owner) =>
      previewChannel('sfx', { owner, draw: volume => sound.effect(name, { source: 'user', owner, volume }) }),
    stopOwner(owner) {
      if (owner != null && preview?.owner === owner) {
        cancelPreview();
        sync();
      }
      sound.stopOwner?.(owner);
    },
    effect(name, { source, volume = 1, ...details } = {}) {
      if (settings.ambiance === 'quiet' && source !== 'user') return false;
      const play = playback('interaction', 'sfx');
      return !!play && sound.effect(name, { ...details, source, volume: clampVolume(volume) * play.volume * (settings.ambiance === 'quiet' ? .35 : 1) });
    },
    voice(profile, category, { url, valid = () => true, onStart, ...options } = {}) {
      const ambient = category === 'ambient';
      const eligible = () => {
        if (!valid() || (settings.ambiance === 'quiet' && options.action !== 'tietie') ||
            (ambient && (pendingVoice?.category === 'interaction' || (activeVoice?.category === 'interaction' && sound.voicePlaying)))) return null;
        const play = playback(category, 'voice');
        if (!play) return null;
        const profile = AMBIANCE_PROFILES[settings.ambiance];
        const interval = ambient ? (play.background ? Math.max(profile.ambientMs, 14_000) : profile.ambientMs) : profile.interactionMs;
        return ['tietie', 'levelUp'].includes(options.action) ||
          now() - (ambient ? lastAmbient : lastInteraction) >= interval ? play : null;
      };
      const play = eligible();
      if (!play) return false;
      pendingVoice = null;
      const voiceVolume = permission => permission.volume * (settings.ambiance === 'quiet' ? .35 : 1);
      const started = permission => {
        const time = now();
        if (ambient) lastAmbient = time;
        else lastInteraction = time;
        if (permission.background) lastBackground = time;
        activeVoice = { category, valid };
        onStart?.();
        return true;
      };
      if (!url || !sound.voiceBuffer) {
        sound.pruneVoiceLoads?.();
        return !!sound.voice(profile, voiceVolume(play), options) && started(play);
      }
      const token = pendingVoice = { epoch: playbackEpoch, category, valid };
      const current = () => {
        if (token !== pendingVoice || token.epoch !== playbackEpoch) return null;
        const permission = eligible();
        return token.epoch === playbackEpoch ? permission : null;
      };
      const attempt = buffer => {
        const permission = current();
        if (!permission) return;
        pendingVoice = null;
        const volume = voiceVolume(permission);
        const played = (buffer && sound.clip(buffer, volume, options)) ||
          (token.epoch === playbackEpoch && valid() && sound.voice(profile, volume, options));
        if (played) started(permission);
      };
      const buffer = sound.voiceBuffer(url, current);
      sound.pruneVoiceLoads?.();
      void buffer.then(attempt, () => attempt(null)).finally(() => {
        if (pendingVoice === token) pendingVoice = null;
      });
      return false;
    },
    spatialGain(gain) {
      if (!ownsAudio() || !desired() || state().building || state().activity || state().activitySfx) return releaseSpatialGain();
      const player = music();
      const core = player?._core;
      if (spatial && spatial.core !== core) releaseSpatialGain();
      if (!core || (core.__spSpatialOwner && core.__spSpatialOwner !== id)) return;
      core.__spSpatialOwner = id;
      spatial = { core, music: player };
      player.setSpatialGain(gain);
    },
  };
}
