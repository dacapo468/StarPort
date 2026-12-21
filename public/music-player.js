'use strict';

// StarPort Local Music Player Plugin + Little Planet Speaker Controller
// Supports local song storage (.mp3/.wav/.flac/.ogg/.m4a/.aac), chunked large-file upload,
// custom named playlists, sequence/shuffle/single-loop modes, and seamless 2D<->3D iframe audio handoff.
(() => {
  const isChildWorldFrame = (() => {
    try {
      return window.parent && window.parent !== window && !!window.parent.StarportMusic;
    } catch {
      return false;
    }
  })();

  const isWorldPage = /^\/world(?:-3d)?\//.test(window.location.pathname);
  const worldMixKeys = {
    muted: 'starport-world-audio-muted',
    master: 'starport-world-audio-volume',
    music: 'starport-world-audio-music',
  };
  const hubToken = () =>
    document.querySelector('meta[name="hub-token"]')?.content || '';

  const DEFAULT_PLAYLIST_ID = 'pl_cozy_default';
  const DEFAULT_PLAYLIST_NAME = '星港默认歌单';
  const ALL_PLAYLIST = { id: '__all__', name: '全部本地音乐' };
  const AUTOPLAY_LABELS = {
    'boot-first': '冷启动星港后首次打开小星球时自动开始播放',
    'every-entry': '每次进入小星球时自动开始播放音乐',
    never: '不会自动开始播放音乐',
  };
  const AUTOPLAY_SETTING = '小星球自动播放设置';
  const AUTOPLAY_PICKER_LABEL = '选择自动播放歌单和歌曲';
  const AUTOPLAY_DEFAULT_TRACK = '按歌单默认顺序（不指定单曲）';
  const AUTOPLAY_DELETE_NOTICE = '当前歌单被设为自动播放歌单，不能删除；请先切换自动播放歌单后再删除';
  const TRACK_PLAYLIST_LABEL = '添加到歌单';
  const tr = (text, values) => globalThis.StarportI18n?.t(text, values) ??
    (values ? text.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match) : text);

  function displayTrackArtist(track) {
    if (track.builtin && track.artist === 'StarPort 默认原声') return tr('StarPort 默认原声');
    return track.artist || tr(track.builtin ? 'StarPort 原创' : '本地音乐');
  }

  function displayPlaylistName(playlist = ALL_PLAYLIST) {
    if (playlist.id === ALL_PLAYLIST.id ||
        (playlist.id === DEFAULT_PLAYLIST_ID && !playlist.customName && playlist.name === DEFAULT_PLAYLIST_NAME)) {
      return tr(playlist.name);
    }
    return playlist.name;
  }

  async function musicApi(path, method = 'GET', payload = undefined) {
    const headers = { 'X-Hub-Token': hubToken() };
    const opts = { method, headers };
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(payload);
    }
    const res = await fetch('/api/music' + path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data?.error || `请求失败 (${res.status})`), { status: res.status });
    return data;
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  }

  function matchesTrack(track, query) {
    return track.title.toLowerCase().includes(query) || (track.artist || '').toLowerCase().includes(query);
  }

  function bufferToBase64(uint8) {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < uint8.length; i += step) {
      binary += String.fromCharCode.apply(null, uint8.subarray(i, i + step));
    }
    return btoa(binary);
  }

  const PLAY_MODE_LABELS = {
    sequence: '顺序播放',
    shuffle: '随机播放',
    single: '单曲循环',
  };

  function shuffleRank(key) {
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) {
      hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
    }
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    return (hash ^ (hash >>> 16)) >>> 0;
  }

  // --- Shared Audio Core (lives on top window when embedded, or locally when standalone) ---
  function createAudioCore() {
    const audio = new Audio();
    audio.preload = isWorldPage ? 'none' : 'metadata';
    let initRequest;
    const bc = 'BroadcastChannel' in globalThis ? new BroadcastChannel('starport-music') : null;
    const listeners = new Set();
    let trackChange = 0;
    let trackSave = Promise.resolve();
    let nextQueueUid = 0;
    let resumeAnchor = null;
    let queueHistory = [];
    let pendingPlay = null;
    let fadeMode = '';
    let fadeTimer = null;
    let skipEnded = false;
    const coreId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    const remoteExclusives = new Map();
    const unlockCleanups = new Set();
    let localExclusive = null;
    let exclusiveSeq = 0;
    let suspension = null;
    let userIntentSeq = 0;
    let playbackEpoch = 0;
    let pageHiding = false;
    let spatialTarget = 1, spatialFrame = null;
    let duckTarget = 1, duckFrame = null, duckOwner = null;

    function resetDucking() {
      if (duckFrame !== null) window.cancelAnimationFrame(duckFrame);
      duckFrame = null;
      duckOwner = null;
      core.duckGain = duckTarget = 1;
    }
    const exclusive = () => !!localExclusive || remoteExclusives.size > 0;
    const now = () => globalThis.performance?.now?.() ?? Date.now();
    const eventTime = () => globalThis.performance?.timeOrigin != null
      ? globalThis.performance.timeOrigin + now() : Date.now();

    function announce(type, details = {}) {
      try { bc?.postMessage({ type, coreId, ...details }); } catch {}
    }

    function musicOutputGain() {
      try {
        const storage = window.localStorage;
        if (storage?.getItem(worldMixKeys.muted) === '1') return 0;
        const read = (key, fallback) => {
          const stored = storage?.getItem(key);
          return stored != null && String(stored).trim() ? unitGain(stored, fallback) : fallback;
        };
        return read(worldMixKeys.master, .7);
      } catch { return .7; }
    }
    const outputAllowed = () => musicOutputGain() * musicVolume() > 0;
    function musicVolume() {
      const fallback = unitGain(core.playerState.volume, 0);
      try {
        const stored = window.localStorage?.getItem(worldMixKeys.music);
        return stored != null && stored.trim() ? unitGain(stored, fallback) : fallback;
      } catch { return fallback; }
    }
    function storeMusicVolume(volume) {
      try { window.localStorage?.setItem(worldMixKeys.music, String(volume)); } catch {}
      window.dispatchEvent(new Event('starport-music-volume'));
    }

    function suspendPlayback() {
      if (suspension) return;
      playbackEpoch++;
      for (const cleanup of unlockCleanups) cleanup();
      const suspendedByLease = !!audio.src && (!audio.paused || !!pendingPlay);
      const intendedPlaying = suspendedByLease && fadeMode !== 'out' && !audio.ended;
      suspension = { src: audio.src, userIntentSeq, suspendedByLease, intendedPlaying, at: eventTime() };
      skipEnded = true;
      stopFade();
      if (suspendedByLease) audio.pause();
      core.emit();
    }

    function restorePlayback(allowed) {
      if (exclusive()) return;
      const previous = suspension;
      suspension = null;
      if (!pageHiding && allowed && audio.paused && previous?.intendedPlaying && previous.suspendedByLease &&
          previous.userIntentSeq === userIntentSeq && previous.src === audio.src && outputAllowed()) {
        void playAudio().catch(() => {});
      }
      core.emit();
    }

    function releaseExclusive(lease, { preempt = false, replace = false, notify = preempt } = {}) {
      if (localExclusive !== lease) return;
      localExclusive = null;
      let allowResume = !preempt;
      try {
        if (notify) lease.onPreempt?.();
        if (allowResume && lease.canResume) allowResume = lease.canResume() !== false;
      } catch (error) {
        allowResume = false;
        console.error(error);
      }
      if (replace) return;
      announce('exclusive-release', { leaseId: lease.id, allowResume, pagehide: pageHiding });
      restorePlayback(allowResume);
    }

    function registerUserIntent() {
      userIntentSeq++;
      playbackEpoch++;
      if (!exclusive()) return false;
      const lease = localExclusive;
      if (lease) releaseExclusive(lease, { preempt: true });
      return true;
    }

    function userPlayback() {
      if (pageHiding) return;
      const hadExclusive = registerUserIntent();
      announce('playback-intent', { at: eventTime() });
      // A peer clears its own hold after it has notified the activity to stop.
      if (!hadExclusive || !remoteExclusives.size) return;
      const waitingFor = new Map(remoteExclusives);
      return new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          bc?.removeEventListener('message', released);
          resolve();
        };
        const released = () => {
          if ([...waitingFor].every(([id, lease]) => remoteExclusives.get(id) !== lease)) finish();
        };
        const timer = setTimeout(() => {
          for (const [id, lease] of waitingFor) {
            if (remoteExclusives.get(id) === lease) remoteExclusives.delete(id);
          }
          restorePlayback(false);
          finish();
        }, 400);
        bc?.addEventListener('message', released);
      });
    }

    function unitGain(value, fallback) {
      const number = Number(value);
      return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
    }

    function stopFade(factor = 1) {
      if (fadeTimer !== null) clearTimeout(fadeTimer);
      fadeTimer = null;
      fadeMode = '';
      core.fadeFactor = factor;
      core.syncAudioVolume();
    }

    function startFade(mode, duration) {
      if (exclusive() || pageHiding) return;
      const from = unitGain(core.fadeFactor, 1);
      const started = now();
      const fadingOut = mode === 'out';
      stopFade(from);
      fadeMode = mode;
      const tick = () => {
        if (audio.paused) {
          stopFade();
          core.emit();
          return;
        }
        const elapsed = Math.max(0, now() - started);
        const p = Number.isFinite(duration) && duration > 0 ? Math.min(1, elapsed / duration) : 1;
        core.fadeFactor = fadingOut ? from * (1 - p) * (1 - p) : from + (1 - from) * p * p;
        core.syncAudioVolume();
        if (p < 1) {
          fadeTimer = setTimeout(tick, Math.min(16, Math.ceil(duration - elapsed)));
        } else {
          if (fadingOut) audio.pause();
          stopFade();
          if (fadingOut) core.emit();
        }
      };
      tick();
    }

    function playAudio() {
      if (pageHiding) return Promise.reject(new DOMException('The document is leaving', 'AbortError'));
      const playing = audio.play().finally(() => {
        if (pendingPlay === playing) pendingPlay = null;
      });
      pendingPlay = playing;
      return playing;
    }

    function savePlayback(change, patch) {
      trackSave = trackSave.then(async () => {
        if (change !== trackChange) return;
        const saved = await musicApi('/state', 'PATCH', patch).catch(() => null);
        if (saved && change === trackChange) {
          core.applyServerPayload(saved, { broadcast: true, preserveVolume: true });
        }
      });
      return trackSave;
    }

    function pruneQueue() {
      const ids = new Set(core.tracks.map(track => track.id));
      core.playQueue = core.playQueue.filter(item => ids.has(item.trackId));
      queueHistory = queueHistory.filter(id => ids.has(id));
      if (resumeAnchor?.trackId && !ids.has(resumeAnchor.trackId)) resumeAnchor.trackId = null;
    }

    function enqueueTrack(trackId, first) {
      if (!core.tracks.some(track => track.id === trackId)) return false;
      const item = { uid: String(++nextQueueUid), trackId };
      if (first) core.playQueue.unshift(item);
      else core.playQueue.push(item);
      core.emit();
      return true;
    }

    const core = {
      loaded: false,
      bootSessionId: '',
      shuffleSeed: '',
      bootWorldAutoPlayed: false,
      _claimedBootSessionId: '',
      _autoPlayInFlight: false,
      tracks: [],
      playlists: [],
      playQueue: [],
      playerState: {
        playMode: 'sequence',
        activePlaylistId: '__all__',
        currentTrackId: null,
        volume: 0.72,
        spatialAudio: true,
        autoPlayMode: 'boot-first',
        autoPlayTrackId: null,
        autoPlayInWorld: true,
        autoPlayPlaylistId: DEFAULT_PLAYLIST_ID,
        playing: false,
      },
      speakerBindings: {},
      library: {
        mode: 'managed',
        root: '',
        error: '',
        trackCount: 0,
        playlistCount: 0,
        allPlaylistId: '__all__',
        allPlaylistName: '全部本地音乐',
      },
      spatialGain: 1.0,
      fadeFactor: 1.0,
      duckGain: 1.0,
      uploadStatus: '',

      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },

      emit() {
        for (const fn of listeners) {
          try { fn(core); } catch {}
        }
      },

      acquireExclusivePlayback({ ownerId, onPreempt, canResume } = {}) {
        if (typeof ownerId !== 'string' || !ownerId) throw new TypeError('Playback owner is required');
        if (pageHiding) return null;
        if (localExclusive) releaseExclusive(localExclusive, { preempt: true, replace: true });
        const lease = { id: ++exclusiveSeq, ownerId, onPreempt, canResume };
        localExclusive = lease;
        suspendPlayback();
        announce('exclusive-acquire', { leaseId: lease.id, ownerId });
        return {
          get active() { return localExclusive === lease; },
          release() { releaseExclusive(lease); },
        };
      },

      applyServerPayload(data, { broadcast = false, preserveVolume = false } = {}) {
        if (!data || typeof data !== 'object') return;
        if (typeof data.bootSessionId === 'string') core.bootSessionId = data.bootSessionId;
        if (typeof data.shuffleSeed === 'string') core.shuffleSeed = data.shuffleSeed;
        if (typeof data.bootWorldAutoPlayed === 'boolean') core.bootWorldAutoPlayed = data.bootWorldAutoPlayed;
        if (Array.isArray(data.tracks)) core.tracks = data.tracks;
        if (Array.isArray(data.playlists)) core.playlists = data.playlists;
        if (data.playerState) {
          const volume = core.playerState.volume;
          core.playerState = { ...core.playerState, ...data.playerState };
          if (!data.playerState.autoPlayMode && data.playerState.autoPlayInWorld !== undefined) {
            core.playerState.autoPlayMode = data.playerState.autoPlayInWorld ? 'boot-first' : 'never';
          }
          if (preserveVolume) core.playerState.volume = volume;
          if (fadeMode === 'out') core.playerState.playing = false;
        }
        if (Array.isArray(data.tracks)) pruneQueue();
        if (resumeAnchor && resumeAnchor.playlistId !== core.playerState.activePlaylistId) core.resetQueuePlayback();
        if (data.speakerBindings) core.speakerBindings = data.speakerBindings;
        if (data.library && typeof data.library === 'object') core.library = { ...core.library, ...data.library };
        const firstLoad = !core.loaded;
        core.loaded = true;
        if (firstLoad) {
          try {
            if (window.localStorage?.getItem(worldMixKeys.music) == null) storeMusicVolume(musicVolume());
          } catch {}
        }
        const cur = core.getCurrentTrack();
        const wantUrl = cur ? new URL(cur.url, window.location.origin).href : '';
        if ((audio.src || '') !== wantUrl) {
          trackChange++;
          pendingPlay = null;
          if (fadeMode === 'out') audio.pause();
          stopFade();
          if (wantUrl) audio.src = wantUrl;
          else audio.removeAttribute('src');
        }
        core.syncAudioVolume();
        audio.loop = core.playerState.playMode === 'single';
        if (broadcast) {
          try { bc?.postMessage({ type: 'sync', payload: data }); } catch {}
        }
        core.emit();
      },

      async init() {
        if (core.loaded) return core;
        initRequest ??= musicApi('/state').then(data => {
          data.playerState = { ...(data.playerState || {}), playing: false };
          core.applyServerPayload(data);
        }).catch(err => console.warn('Music plugin init failed:', err))
          .finally(() => { initRequest = null; });
        await initRequest;
        return core;
      },

      syncAudioVolume() {
        const base = musicVolume();
        const sp = core.playerState.spatialAudio ? unitGain(core.spatialGain, 1) : 1;
        const fd = unitGain(core.fadeFactor ?? 1, 1);
        audio.volume = base * sp * fd * core.duckGain * musicOutputGain() * (window.StarportVoiceMix?.gain ?? 1);
      },

      refreshWorldMix() {
        core.syncAudioVolume();
        core.emit();
      },

      musicVolume,
      setMusicVolume(volume) {
        core.playerState.volume = volume;
        storeMusicVolume(volume);
        core.syncAudioVolume();
      },

      startSoftFadeIn(durationMs = 1400) {
        if (exclusive() || pageHiding) return;
        stopFade(0);
        startFade('in', durationMs);
      },

      async ensureWorldAutoPlay({ speakerId = '', unlockWindow = window } = {}) {
        // Pausing changes playback intent immediately; the media element is still
        // running during the fade-out.
        const pausedForEntry = () => audio.paused || fadeMode === 'out';
        if (core._autoPlayInFlight || !pausedForEntry() || exclusive() || pageHiding) return;
        const win = unlockWindow || window;
        const clearUnlock = () => win.__spmUnlockCleanup?.();
        const epoch = playbackEpoch;
        const intent = userIntentSeq;
        const current = () => epoch === playbackEpoch && intent === userIntentSeq && !exclusive() && !pageHiding;
        const needsAutoPlay = () => {
          const { autoPlayMode, autoPlayPlaylistId } = core.playerState;
          return current() && (!win.frameElement || win.parent.StarportWorldDock?.isEmbedVisible?.() !== false) &&
            pausedForEntry() && (autoPlayMode === 'every-entry' ||
            (autoPlayMode === 'boot-first' && !core.bootWorldAutoPlayed &&
              !(core.bootSessionId && core._claimedBootSessionId === core.bootSessionId))) &&
            core.getPlaylistTracks(autoPlayPlaylistId).length > 0;
        };
        core._autoPlayInFlight = true;
        try {
          const alreadyLoaded = core.loaded;
          await core.init();
          if (!current()) return;
          const refreshedAt = trackChange;
          const fresh = alreadyLoaded ? await musicApi('/state').catch(() => null) : null;
          if (refreshedAt !== trackChange || !current() || !pausedForEntry()) return;
          if (fresh) {
            core.applyServerPayload({
              ...fresh,
              playerState: { ...(fresh.playerState || {}), playing: core.isPlaying() },
            });
          }
          if (!needsAutoPlay()) {
            clearUnlock();
            return;
          }

          const spkCfg = speakerId ? core.speakerBindings?.[speakerId] : null;
          const effectiveMode = spkCfg?.playMode || core.playerState.playMode;
          if (effectiveMode !== core.playerState.playMode) {
            await core.updateSettings({ playMode: effectiveMode }).catch(() => null);
          }
          const start = async () => {
            // A browser gesture may arrive after the user changes the autoplay selection.
            if (!needsAutoPlay()) return;
            const { autoPlayMode, autoPlayPlaylistId: playlistId, autoPlayTrackId } = core.playerState;
            const claimBoot = autoPlayMode === 'boot-first';
            const order = core.playbackOrder(playlistId);
            const cur = order.find(track => track.id === autoPlayTrackId) || order[0];
            const change = ++trackChange;
            skipEnded = false;
            core.resetQueuePlayback();
            core.playerState.currentTrackId = cur.id;
            core.playerState.activePlaylistId = playlistId;
            const wantUrl = new URL(cur.url, window.location.origin).href;
            stopFade(0);
            if (audio.src !== wantUrl) audio.src = wantUrl;
            audio.currentTime = 0;
            audio.loop = core.playerState.playMode === 'single';
            try {
              await playAudio();
            } catch (err) {
              if (change !== trackChange || !current()) return;
              stopFade();
              core.emit();
              throw err;
            }
            if (change !== trackChange || !current()) return;
            if (!core.isPlaying()) {
              stopFade();
              return;
            }
            core.startSoftFadeIn(1400);
            if (fadeMode !== 'in') stopFade();
            const bootSessionId = core.bootSessionId;
            clearUnlock();
            trackSave = trackSave.then(async () => {
              if (change !== trackChange || !current() || !core.isPlaying()) return;
              let saved;
              try {
                saved = await musicApi('/state', 'PATCH', {
                  currentTrackId: cur.id,
                  activePlaylistId: playlistId,
                  playing: true,
                  ...(claimBoot ? { claimBootAutoPlay: true, bootSessionId } : {}),
                  ...(speakerId ? { speakerId, speakerPlaylistId: playlistId } : {}),
                });
                if (claimBoot) core._claimedBootSessionId = bootSessionId;
              } catch (err) {
                if (change !== trackChange || !current()) return;
                if (err.status === 409) {
                  skipEnded = true;
                  audio.pause();
                  stopFade();
                  core.playerState.playing = false;
                  core.emit();
                  saved = await musicApi('/state').catch(() => null);
                  if (saved) saved = { ...saved, playerState: { ...saved.playerState, playing: false } };
                }
              }
              if (change !== trackChange || !current()) return;
              if (saved) {
                core.applyServerPayload(saved, { broadcast: core.isPlaying(), preserveVolume: true });
              } else if (core.isPlaying()) {
                core.playerState.playing = true;
                if (claimBoot) core._claimedBootSessionId = bootSessionId;
                core.emit();
              }
            });
            await trackSave;
          };

          try {
            await start();
          } catch {
            if (!current() || win.__spmUnlockCleanup) return;
            const gestures = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
            const unlock = async event => {
              // A touch pointerdown can arrive before WebKit grants user activation.
              if (event?.type === 'pointerdown' && event.pointerType !== 'mouse') return;
              if (core._autoPlayInFlight) return;
              if (!needsAutoPlay()) {
                clearUnlock();
                return;
              }
              core._autoPlayInFlight = true;
              try {
                await start();
              } catch {} finally {
                core._autoPlayInFlight = false;
              }
            };
            const unload = event => { if (!event.persisted) clearUnlock(); };
            const cleanup = win.__spmUnlockCleanup = () => {
              for (const type of gestures) win.removeEventListener(type, unlock, true);
              win.removeEventListener('pagehide', unload);
              unlockCleanups.delete(cleanup);
              if (win.__spmUnlockCleanup === cleanup) delete win.__spmUnlockCleanup;
            };
            unlockCleanups.add(cleanup);
            for (const type of gestures) win.addEventListener(type, unlock, true);
            win.addEventListener('pagehide', unload);
          }
        } finally {
          core._autoPlayInFlight = false;
        }
      },

      setDucking(gain, owner) {
        if (!owner || pageHiding || (duckOwner !== null && duckOwner !== owner)) return false;
        duckTarget = unitGain(gain, 1);
        duckOwner = duckTarget < 1 ? owner : null;
        if (duckFrame !== null) window.cancelAnimationFrame(duckFrame);
        duckFrame = null;
        const from = core.duckGain;
        if (from === duckTarget || !window.requestAnimationFrame || document.hidden) {
          core.duckGain = duckTarget;
          core.syncAudioVolume();
          return true;
        }
        const target = duckTarget;
        const start = window.performance.now();
        const duration = target < from ? 65 : 460;
        const step = time => {
          const progress = Math.max(0, Math.min(1, (time - start) / duration));
          core.duckGain = from + (target - from) * (1 - (1 - progress) ** 2);
          core.syncAudioVolume();
          duckFrame = progress < 1 ? window.requestAnimationFrame(step) : null;
        };
        duckFrame = window.requestAnimationFrame(step);
        return true;
      },

      setSpatialGain(g) {
        const clamped = Number.isFinite(g) ? Math.max(0, Math.min(1, g)) : 1.0;
        spatialTarget = clamped;
        if (Math.abs(spatialTarget - core.spatialGain) <= .005 || spatialFrame !== null) return;
        if (!window.requestAnimationFrame) {
          core.spatialGain = spatialTarget;
          core.syncAudioVolume();
          return;
        }
        let previous = now();
        const step = time => {
          const progress = Math.min(1, Math.max(0, time - previous) / 120);
          previous = time;
          core.spatialGain += (spatialTarget - core.spatialGain) * progress;
          if (Math.abs(spatialTarget - core.spatialGain) <= .005) {
            core.spatialGain = spatialTarget;
            spatialFrame = null;
          } else spatialFrame = window.requestAnimationFrame(step);
          core.syncAudioVolume();
        };
        spatialFrame = window.requestAnimationFrame(step);
      },

      getAllLocalTracks() {
        return core.library?.mode === 'folder' ? core.tracks.filter(t => !t.builtin) : core.tracks;
      },

      getPlaylistTracks(playlistId = core.playerState.activePlaylistId) {
        if (!playlistId || playlistId === '__all__') return core.getAllLocalTracks();
        const pl = core.playlists.find(p => p.id === playlistId);
        if (!pl) return core.getAllLocalTracks();
        const map = new Map(core.tracks.map(t => [t.id, t]));
        return pl.trackIds.map(id => map.get(id)).filter(Boolean);
      },

      playbackOrder(playlistId = core.playerState.activePlaylistId) {
        const list = core.getPlaylistTracks(playlistId);
        const pool = list.length ? list : core.getAllLocalTracks();
        if (core.playerState.playMode !== 'shuffle' || pool.length < 2) return pool;
        const seed = core.shuffleSeed || core.bootSessionId;
        // Rank tracks independently so editing a playlist keeps the relative order of its remaining tracks.
        return pool.map(track => ({ track, rank: shuffleRank(JSON.stringify([seed, playlistId, track.id])) }))
          .sort((a, b) => a.rank - b.rank || a.track.id.localeCompare(b.track.id))
          .map(({ track }) => track);
      },

      getCurrentTrack() {
        return core.tracks.find(t => t.id === core.playerState.currentTrackId) ||
          (core.library?.mode === 'folder' ? core.getPlaylistTracks()[0] : core.tracks[0]) || null;
      },

      isPlaying() {
        return !audio.paused && !!audio.src && fadeMode !== 'out';
      },

      currentTime() {
        return audio.currentTime || 0;
      },

      duration() {
        const d = audio.duration;
        if (Number.isFinite(d) && d > 0) return d;
        return core.getCurrentTrack()?.durationSec || 0;
      },

      seekTo(sec) {
        const dur = core.duration();
        if (dur > 0 && Number.isFinite(sec)) {
          if (exclusive()) userIntentSeq++;
          audio.currentTime = Math.max(0, Math.min(dur - 0.05, sec));
          core.emit();
        }
      },

      playNext(trackId) {
        return enqueueTrack(trackId, true);
      },

      addToQueue(trackId) {
        return enqueueTrack(trackId, false);
      },

      getQueue() {
        return core.playQueue.map(item => ({ ...item }));
      },

      removeFromQueue(uid) {
        const index = core.playQueue.findIndex(item => item.uid === uid);
        if (index < 0) return;
        core.playQueue.splice(index, 1);
        core.emit();
      },

      clearQueue() {
        core.playQueue = [];
        core.emit();
      },

      resetQueuePlayback() {
        resumeAnchor = null;
        queueHistory = [];
      },

      async playQueuedItem(uid, { autoEnded = false, userIntent = !autoEnded } = {}) {
        if (userIntent) {
          const yielding = userPlayback();
          const intent = userIntentSeq;
          if (yielding) await yielding;
          if (intent !== userIntentSeq) return;
        }
        if (exclusive() || pageHiding) return;
        pruneQueue();
        const index = core.playQueue.findIndex(item => item.uid === uid);
        if (index < 0) return;
        const [item] = core.playQueue.splice(index, 1);
        resumeAnchor ??= {
          trackId: core.playerState.currentTrackId,
          playlistId: core.playerState.activePlaylistId || ALL_PLAYLIST.id,
        };
        queueHistory.push(item.trackId);
        await core.playTrack(item.trackId, { queuePlayback: true, restart: true, autoEnded, userIntent: false });
      },

      async playTrack(trackId, { playlistId, speakerId, queuePlayback = false, restart = false,
        autoEnded = false, userIntent = !autoEnded } = {}) {
        if (userIntent) {
          const yielding = userPlayback();
          const intent = userIntentSeq;
          if (yielding) await yielding;
          if (intent !== userIntentSeq) return;
        }
        if (exclusive() || pageHiding) return;
        const nextPl = playlistId || core.playerState.activePlaylistId || '__all__';
        const tr = core.tracks.find(t => t.id === trackId) || core.getPlaylistTracks(nextPl)[0] || core.getAllLocalTracks()[0];
        if (!tr) return;
        if (!queuePlayback) core.resetQueuePlayback();
        const change = ++trackChange;
        const epoch = playbackEpoch;
        core.playerState.currentTrackId = tr.id;
        core.playerState.activePlaylistId = nextPl;
        const wantUrl = new URL(tr.url, window.location.origin).href;
        const sourceChanged = audio.src !== wantUrl;
        const wasPaused = audio.paused;
        const wasFadingOut = fadeMode === 'out';
        const wasStartingSilently = pendingPlay !== null && core.fadeFactor === 0;
        const reversing = wasFadingOut && !wasPaused && !sourceChanged && !restart;
        skipEnded = false;
        if (sourceChanged || restart || wasPaused || wasFadingOut) {
          const fadeIn = !autoEnded && (wasPaused || wasFadingOut || wasStartingSilently);
          stopFade(fadeIn ? (reversing ? core.fadeFactor : 0) : 1);
        }
        if (sourceChanged) audio.src = wantUrl;
        if (sourceChanged || restart) audio.currentTime = 0;
        audio.loop = core.playerState.playMode === 'single';
        core.syncAudioVolume();
        const starting = sourceChanged || wasPaused ? playAudio() : pendingPlay;
        core.emit();
        if (starting) {
          try {
            await starting;
          } catch (err) {
            if (change !== trackChange || epoch !== playbackEpoch) return;
            stopFade();
            console.warn('Audio play blocked or failed:', err);
            core.emit();
          }
        }
        if (change !== trackChange || epoch !== playbackEpoch) return;
        if (audio.paused && core.fadeFactor !== 1) {
          stopFade();
        } else if (core.isPlaying() && fadeTimer === null && core.fadeFactor < 1) {
          startFade('in', 450 * (1 - core.fadeFactor));
        }
        await savePlayback(change, {
          currentTrackId: tr.id,
          activePlaylistId: nextPl,
          playing: core.isPlaying(),
          ...(speakerId ? { speakerId } : {}),
        });
      },

      async quickWorldPlayback({ speakerId, playOnly = false } = {}) {
        const intent = userIntentSeq;
        if (!core.loaded) await core.init();
        if (intent !== userIntentSeq || exclusive() || pageHiding || (playOnly && core.isPlaying())) return;
        if (!core.loaded) throw new Error(tr('音乐播放器暂不可用，请稍后再试。'));
        if (!core.tracks.length) return false;
        return core.togglePlay({ speakerId });
      },

      async togglePlay({ speakerId } = {}) {
        if (!core.tracks.length) return;
        const yielding = userPlayback();
        const intent = userIntentSeq;
        if (yielding) await yielding;
        if (intent !== userIntentSeq || exclusive() || pageHiding) return;
        if (core.isPlaying()) {
          const change = ++trackChange;
          const from = unitGain(core.fadeFactor, 1);
          const volume = musicVolume();
          skipEnded = true;
          core.playerState.playing = false;
          startFade('out', from <= 0.001 || volume === 0 ? 0 : 390 * from);
          core.emit();
          await savePlayback(change, {
            currentTrackId: core.playerState.currentTrackId,
            activePlaylistId: core.playerState.activePlaylistId,
            playing: false,
            ...(speakerId ? { speakerId } : {}),
          });
        } else {
          const cur = core.getCurrentTrack();
          if (cur) await core.playTrack(cur.id, { speakerId, queuePlayback: true, userIntent: false });
        }
      },

      async stepTrack(dir = 1, { autoEnded = false } = {}) {
        if (!autoEnded) {
          const yielding = userPlayback();
          const intent = userIntentSeq;
          if (yielding) await yielding;
          if (intent !== userIntentSeq) return;
        }
        if (exclusive() || pageHiding) return;
        const mode = core.playerState.playMode;
        let curId = core.playerState.currentTrackId;
        if (autoEnded && mode === 'single' && curId) {
          return core.playTrack(curId, { queuePlayback: true, restart: true, autoEnded, userIntent: false });
        }

        pruneQueue();
        if (dir > 0 && core.playQueue.length) return core.playQueuedItem(core.playQueue[0].uid, { autoEnded, userIntent: false });
        const playlistId = resumeAnchor?.playlistId || core.playerState.activePlaylistId;
        if (resumeAnchor) {
          if (dir < 0) {
            queueHistory.pop();
            if (queueHistory.length) {
              return core.playTrack(queueHistory.at(-1), { queuePlayback: true, restart: true, userIntent: false });
            }
            if (resumeAnchor.trackId) {
              return core.playTrack(resumeAnchor.trackId, { playlistId, restart: true, userIntent: false });
            }
          }
          curId = resumeAnchor.trackId;
          core.resetQueuePlayback();
        }

        const pool = core.playbackOrder(playlistId);
        if (!pool.length) return;
        const idx = pool.findIndex(t => t.id === curId);
        const nextIdx = idx < 0 ? 0 : (idx + dir + pool.length) % pool.length;
        await core.playTrack(pool[nextIdx].id, { playlistId, restart: autoEnded, autoEnded, userIntent: false });
      },

      async updateSettings(patch) {
        const change = trackChange;
        const volume = core.playerState.volume;
        const saved = await musicApi('/state', 'PATCH', patch);
        const playerState = { ...saved.playerState };
        // Settings responses can arrive while a new track is buffering or a pause is being saved.
        for (const key of ['currentTrackId', 'activePlaylistId', 'playing']) {
          if (patch[key] === undefined || change !== trackChange) delete playerState[key];
        }
        core.applyServerPayload({ ...saved, playerState }, {
          broadcast: true, preserveVolume: core.playerState.volume !== volume,
        });
        return saved;
      },

      async createPlaylist(name, trackIds = []) {
        const res = await musicApi('/playlists', 'POST', { name, trackIds });
        core.applyServerPayload(res, { broadcast: true });
        return res.createdPlaylist;
      },

      async updatePlaylist(patch) {
        const update = trackSave.then(async () => {
          const res = await musicApi('/playlists', 'PATCH', patch);
          const payload = { ...res, playerState: { ...res.playerState } };
          // A newer playback choice may already be active while its save waits for this edit.
          delete payload.playerState.currentTrackId;
          delete payload.playerState.activePlaylistId;
          delete payload.playerState.playing;
          core.applyServerPayload(payload, { broadcast: true });
          return res;
        });
        trackSave = update.catch(() => {});
        return update;
      },

      async deletePlaylist(id) {
        const res = await musicApi('/playlists', 'DELETE', { id });
        core.applyServerPayload(res, { broadcast: true });
        return res;
      },

      async deleteTrack(id, { deleteFile = false } = {}) {
        const wasCurrent = core.getCurrentTrack()?.id === id;
        const wasPlaying = core.isPlaying();
        if (wasCurrent) {
          trackChange++;
          skipEnded = true;
          stopFade();
          audio.pause();
        }
        const res = await musicApi('/tracks', 'DELETE', { id, deleteFile });
        core.applyServerPayload(res, { broadcast: true });
        if (wasCurrent && wasPlaying && core.tracks.length) {
          if (resumeAnchor) await core.stepTrack(1);
          else await core.playTrack(core.getCurrentTrack()?.id);
        }
        return res;
      },

      async renameTrack(id, title) {
        const res = await musicApi('/tracks', 'PATCH', { id, title });
        core.applyServerPayload(res, { broadcast: true });
        return res;
      },

      async restoreBuiltin() {
        const res = await musicApi('/tracks/restore-builtin', 'POST', {});
        core.applyServerPayload(res, { broadcast: true });
        return res;
      },

      async bindLibrary(root) {
        const res = await musicApi('/library', 'POST', { root });
        core.applyServerPayload(res, { broadcast: true });
        return res;
      },

      async rescanLibrary() {
        const res = await musicApi('/library/rescan', 'POST', {});
        core.applyServerPayload(res, { broadcast: true });
        return res;
      },

      async uploadFiles(fileList, targetPlaylistId) {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB chunks (< 4 MB plugin body limit!)
        let lastUploaded = null;

        for (let fi = 0; fi < files.length; fi++) {
          const file = files[fi];
          core.uploadStatus = tr('正在导入 ({current}/{total})：{file}…', { current: fi + 1, total: files.length, file: file.name });
          core.emit();

          const buf = new Uint8Array(await file.arrayBuffer());
          const uploadId = 'up_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
          const totalChunks = Math.max(1, Math.ceil(buf.length / CHUNK_BYTES));

          for (let ci = 0; ci < totalChunks; ci++) {
            const slice = buf.subarray(ci * CHUNK_BYTES, Math.min(buf.length, (ci + 1) * CHUNK_BYTES));
            if (totalChunks > 1) {
              const pct = Math.round(((ci + 1) / totalChunks) * 100);
              core.uploadStatus = tr('正在导入 ({current}/{total})：{file} ({percent}%)…', { current: fi + 1, total: files.length, file: file.name, percent: pct });
              core.emit();
            }
            await musicApi('/upload-chunk', 'POST', {
              uploadId,
              index: ci,
              dataBase64: bufferToBase64(slice),
            });
          }

          const res = await musicApi('/upload-complete', 'POST', {
            uploadId,
            filename: file.name,
            playlistId: targetPlaylistId && targetPlaylistId !== '__all__' ? targetPlaylistId : undefined,
          });
          core.applyServerPayload(res, { broadcast: true });
          lastUploaded = res.uploadedTrack;
        }

        core.uploadStatus = '';
        core.emit();
        return lastUploaded;
      },
    };

    audio.addEventListener('timeupdate', () => core.emit());
    audio.addEventListener('play', () => {
      if ((exclusive() || pageHiding) && !audio.paused) {
        audio.pause();
        return;
      }
      if (!audio.paused && fadeMode !== 'out') skipEnded = false;
      core.emit();
    });
    audio.addEventListener('pause', () => {
      if (audio.paused) stopFade();
      core.emit();
    });
    audio.addEventListener('loadedmetadata', () => {
      const cur = core.getCurrentTrack();
      if (!exclusive() && cur && !cur.durationSec && Number.isFinite(audio.duration) && audio.duration > 0) {
        musicApi('/tracks', 'PATCH', { id: cur.id, durationSec: audio.duration }).catch(() => {});
      }
      core.emit();
    });
    audio.addEventListener('ended', () => {
      if (exclusive() || pageHiding) return;
      // A media element can dispatch pause before ended at the end of the file.
      if (!skipEnded) return core.stepTrack(1, { autoEnded: true });
      skipEnded = false;
      if (!audio.paused) audio.pause();
      stopFade();
      core.emit();
    });

    bc?.addEventListener('message', ({ data }) => {
      if (data?.type === 'sync' && data.payload) {
        core.applyServerPayload(data.payload, { broadcast: false });
      } else if (data && typeof data.coreId === 'string' && data.coreId !== coreId) {
        if (data.type === 'exclusive-query' && localExclusive) {
          announce('exclusive-acquire', { leaseId: localExclusive.id, ownerId: localExclusive.ownerId });
        } else if (!pageHiding && data.type === 'exclusive-acquire' && Number.isSafeInteger(data.leaseId)) {
          remoteExclusives.set(data.coreId, data.leaseId);
          suspendPlayback();
        } else if (data.type === 'exclusive-release' && Number.isSafeInteger(data.leaseId) &&
            remoteExclusives.get(data.coreId) === data.leaseId) {
          remoteExclusives.delete(data.coreId);
          restorePlayback(data.allowResume === true && (data.pagehide !== true || !document.hidden));
        } else if (data.type === 'playback-intent' && exclusive() && data.at >= suspension?.at) {
          registerUserIntent();
        }
      }
    });
    announce('exclusive-query');
    window.addEventListener('starport-music-volume', core.refreshWorldMix);
    window.addEventListener('starport-dictation-gain', core.syncAudioVolume);
    window.addEventListener('storage', event => {
      if (!event.key || Object.values(worldMixKeys).includes(event.key)) core.refreshWorldMix();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden || duckFrame === null) return;
      window.cancelAnimationFrame(duckFrame);
      duckFrame = null;
      core.duckGain = duckTarget;
      core.syncAudioVolume();
    });
    window.addEventListener('pagehide', () => {
      pageHiding = true;
      if (spatialFrame !== null) window.cancelAnimationFrame(spatialFrame);
      spatialFrame = null;
      core.spatialGain = spatialTarget = 1;
      resetDucking();
      core.syncAudioVolume();
      playbackEpoch++;
      userIntentSeq++;
      if (localExclusive) releaseExclusive(localExclusive, { notify: true });
      for (const cleanup of unlockCleanups) cleanup();
      skipEnded = true;
      stopFade();
      if (!audio.paused || pendingPlay) audio.pause();
      remoteExclusives.clear();
      suspension = null;
    }, true);
    window.addEventListener('pageshow', () => {
      core.refreshWorldMix();
      if (!pageHiding) return;
      pageHiding = false;
      announce('exclusive-query');
    });

    return core;
  }

  const sharedCore = isChildWorldFrame ? window.parent.StarportMusic._core : createAudioCore();

  // --- Per-Window Modal UI (renders locally inside either 2D StarPort OR 3D Fullscreen World!) ---
  let overlayEl = null;
  const pendingTrackPlaylists = new Set();
  const rowTriggers = new Map();
  let rowMenuState = null;
  let queueOpen = false;
  let autoPlayDraft = null;
  let feedbackTimer;
  let uiState = {
    open: false,
    viewPlaylistId: null,
    speakerContext: null, // { id, label } when opened via [F] on a 3D speaker!
    showAddPicker: false,
    showAutoPlayModes: false,
    showTrackPlaylistPicker: false,
    creatingPlaylist: false,
    renamingPlaylist: false,
    pickerQuery: '',
    pickerFocused: false,
    onCloseCallback: null,
  };

  function setCreatingPlaylist(creating) {
    uiState.creatingPlaylist = creating;
    overlayEl.querySelector('#spm-new-pl-box').hidden = !creating;
    if (creating) overlayEl.querySelector('#spm-new-pl-input').focus();
  }

  function ensureModalDOM() {
    if (overlayEl) return overlayEl;
    const host = document.getElementById('viewport-wrap') || document.body;
    overlayEl = document.createElement('section');
    overlayEl.className = isWorldPage ? 'sp-music-overlay' : 'sp-music-overlay sp-window-controls';
    overlayEl.hidden = true;
    overlayEl.setAttribute('aria-label', tr('星港音乐播放器'));
    const panelClass = isWorldPage ? '' : ' sp-panel';
    const menuClass = isWorldPage ? '' : ' sp-menu';
    overlayEl.innerHTML = `
      <div class="sp-music-card${panelClass}" id="spm-card" role="dialog" aria-modal="true">
        <header class="sp-music-head">
          <div class="sp-music-brand">
            <div class="sp-music-disc-icon" id="spm-disc-icon">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </div>
            <div class="sp-music-title-wrap">
              <strong data-music-text="星港音乐播放器">星港音乐播放器</strong>
              <span class="sp-music-speaker-badge" id="spm-speaker-badge" data-music-text="本地曲库 · 与小星球音响实时联动">本地曲库 · 与小星球音响实时联动</span>
            </div>
          </div>
          <div class="sp-music-head-actions">
            <button type="button" class="sp-music-btn" id="spm-library-btn" title="打开星港的文件浏览器，选一个文件夹作为音乐库" data-music-title="打开星港的文件浏览器，选一个文件夹作为音乐库" data-music-text="曲库">曲库</button>
            <label class="sp-music-btn primary" title="选中的歌会复制一份到音乐库文件夹，原来的文件保留在原处" data-music-title="选中的歌会复制一份到音乐库文件夹，原来的文件保留在原处">
              <span data-music-text="＋ 导入本地音乐">＋ 导入本地音乐</span>
              <input type="file" id="spm-file-input" multiple accept=".mp3,.wav,.flac,.ogg,.m4a,.aac,.opus,.webm,audio/*" hidden>
            </label>
            <button type="button" class="sp-music-btn subtle" id="spm-close-btn" aria-label="关闭" data-music-aria-label="关闭">✕</button>
          </div>
        </header>

        <div class="sp-music-body">
          <aside class="sp-music-sidebar">
            <div class="sp-music-side-head">
              <span data-music-text="我的歌单">我的歌单</span>
              <button type="button" class="sp-music-btn subtle" id="spm-new-pl-toggle" style="padding:2px 7px;font-size:11.5px;" data-music-text="＋ 新建">＋ 新建</button>
            </div>
            <div class="sp-new-playlist-box" id="spm-new-pl-box" hidden>
              <input type="text" class="sp-music-input" id="spm-new-pl-input" maxlength="60" placeholder="输入新歌单名称…" data-music-placeholder="输入新歌单名称…">
              <button type="button" class="sp-music-btn primary" id="spm-new-pl-save" style="padding:5px 9px;" data-music-text="创建">创建</button>
            </div>
            <div class="sp-playlist-list" id="spm-playlist-list"></div>
          </aside>

          <div class="sp-music-main">
            <div class="sp-playlist-toolbar">
              <div class="sp-playlist-title-group" id="spm-pl-title-area"></div>
              <div class="sp-playlist-actions">
                <div class="sp-playlist-play-controls">
                  <input type="search" class="sp-music-input sp-playlist-search" id="spm-track-search"
                    placeholder="搜索当前歌单…" data-music-placeholder="搜索当前歌单…" aria-label="搜索当前歌单" data-music-aria-label="搜索当前歌单" aria-controls="spm-track-list"
                    autocomplete="off" spellcheck="false">
                  <button type="button" class="sp-music-btn primary" id="spm-play-playlist"></button>
                </div>
                <div class="sp-playlist-actions" id="spm-pl-actions"></div>
              </div>
            </div>
            <div class="sp-add-picker" id="spm-add-picker" hidden></div>
            <div class="sp-track-list" id="spm-track-list"></div>
          </div>
        </div>

        <footer class="sp-music-footer" id="spm-footer">
          <div class="sp-seek-row">
            <div class="sp-music-feedback" id="spm-feedback" role="status"></div>
            <span id="spm-time-cur">0:00</span>
            <input type="range" class="sp-seek-slider" id="spm-seek" min="0" max="1000" value="0">
            <span id="spm-time-tot">0:00</span>
          </div>
          <div class="sp-transport-row">
            <div class="sp-now-playing-group">
              <div class="sp-now-playing">
                <strong id="spm-now-title" data-music-text="未选择歌曲">未选择歌曲</strong>
                <small id="spm-now-sub">点击曲目开始播放</small>
              </div>
              <button type="button" class="sp-music-btn subtle sp-track-pl-trigger" id="spm-track-pl-trigger"
                  aria-haspopup="menu" aria-expanded="false" aria-controls="spm-track-pl-menu" disabled>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                    stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M3 5h12M3 9h9M3 13h5m4 1h6m-3-3v6"/>
                </svg>
              </button>
              <div id="spm-track-pl-menu" class="sp-autoplay-pl-menu sp-track-pl-menu${menuClass}" role="menu" hidden></div>
            </div>
            <div class="sp-transport-btns">
              <button type="button" class="sp-music-btn" id="spm-prev-btn" title="上一首" data-music-title="上一首">⏮</button>
              <button type="button" class="sp-music-btn primary sp-play-main-btn" id="spm-play-btn" title="播放 / 暂停" data-music-title="播放 / 暂停">▶</button>
              <button type="button" class="sp-music-btn" id="spm-next-btn" title="下一首" data-music-title="下一首">⏭</button>
            </div>
            <div class="sp-mode-vol-group">
              <div class="sp-mode-seg" id="spm-mode-seg" role="group" aria-label="播放模式" data-music-aria-label="播放模式">
                <button type="button" data-mode="sequence" title="按歌单顺序循环播放" data-music-title="按歌单顺序循环播放" data-music-text="顺序">顺序</button>
                <button type="button" data-mode="shuffle" title="在当前歌单内随机播放" data-music-title="在当前歌单内随机播放" data-music-text="随机">随机</button>
                <button type="button" data-mode="single" title="单曲循环当前曲目" data-music-title="单曲循环当前曲目" data-music-text="单曲">单曲</button>
              </div>
              <label class="sp-vol-wrap" title="调节音量" data-music-title="调节音量">
                <span data-music-text="音量">音量</span>
                <input type="range" class="sp-vol-slider" id="spm-vol" min="0" max="100" value="72">
              </label>
              <label class="sp-spatial-toggle" title="在小星球上按角色与音响的距离自然调节远近声场" data-music-title="在小星球上按角色与音响的距离自然调节远近声场">
                <input type="checkbox" id="spm-spatial">
                <span data-music-text="音响空间感">音响空间感</span>
              </label>
              <div class="sp-queue-control">
                <button type="button" class="sp-music-btn subtle sp-track-pl-trigger" id="spm-queue-trigger"
                    aria-haspopup="menu" aria-expanded="false" aria-controls="spm-queue-menu">
                  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                      stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                    <path d="M3 5h14M3 10h14M3 15h8"/>
                  </svg>
                  <span id="spm-queue-count" aria-hidden="true" hidden></span>
                </button>
                <div id="spm-queue-menu" class="sp-autoplay-pl-menu sp-track-pl-menu${menuClass}" role="menu" hidden></div>
              </div>
            </div>
          </div>
          <div class="sp-autoplay-setting-row">
            <span class="sp-autoplay-label" id="spm-autoplay-label" data-music-text="小星球自动播放">小星球自动播放</span>
            <div class="sp-autoplay-controls">
              <button type="button" class="sp-music-btn sp-autoplay-trigger" id="spm-autoplay-picker-trigger"
                aria-haspopup="dialog" aria-controls="spm-autoplay-dialog" aria-expanded="false" hidden>
                <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M3 5h9M3 9h9M3 13h5m8 1V6l2 1"/><ellipse cx="14" cy="14" rx="2" ry="1.5"/>
                </svg>
                <span id="spm-autoplay-picker-summary"></span>
              </button>
              <div class="sp-autoplay-mode">
                <button type="button" class="sp-music-btn sp-autoplay-trigger" id="spm-autoplay-mode-trigger"
                  aria-haspopup="listbox" aria-expanded="false" aria-controls="spm-autoplay-mode-menu">
                  <span id="spm-autoplay-mode-current"></span>
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg>
                </button>
                <div id="spm-autoplay-mode-menu" class="sp-autoplay-pl-menu sp-autoplay-mode-menu${menuClass}" role="listbox" hidden></div>
              </div>
            </div>
          </div>
        </footer>
        <div id="spm-row-menu" class="sp-autoplay-pl-menu sp-track-pl-menu${menuClass}" role="menu" hidden></div>
        <div id="spm-autoplay-backdrop" class="sp-autoplay-backdrop" hidden>
          <section id="spm-autoplay-dialog" class="sp-autoplay-dialog${panelClass}" role="dialog" aria-modal="true" aria-labelledby="spm-autoplay-title">
            <header class="sp-autoplay-dialog-head">
              <strong id="spm-autoplay-title"></strong>
              <button type="button" class="sp-music-btn subtle" id="spm-autoplay-close">
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>
              </button>
            </header>
            <div class="sp-autoplay-dialog-body">
              <div class="sp-autoplay-options" id="spm-autoplay-playlists" role="group"></div>
              <div class="sp-autoplay-songs">
                <input type="search" class="sp-music-input" id="spm-autoplay-search">
                <button type="button" class="sp-autoplay-option" id="spm-autoplay-default"></button>
                <div class="sp-autoplay-options" id="spm-autoplay-tracks" role="group"></div>
              </div>
            </div>
            <footer class="sp-autoplay-dialog-foot">
              <span id="spm-autoplay-preview" aria-live="polite"></span>
              <button type="button" class="sp-music-btn" id="spm-autoplay-cancel"></button>
              <button type="button" class="sp-music-btn primary" id="spm-autoplay-save"></button>
            </footer>
          </section>
        </div>
      </div>
    `;
    host.appendChild(overlayEl);
    localizePlayer();

    overlayEl.addEventListener('mousedown', e => {
      if (e.target !== overlayEl) return;
      if (autoPlayDraft) closeAutoPlayDialog();
      else if (!currentMenu()) closePlayer();
    });
    const trackList = overlayEl.querySelector('#spm-track-list');
    trackList.addEventListener('scroll', () => {
      if (rowMenuState && rowMenuState.listScrollTop !== trackList.scrollTop) closeRowMenu();
    });
    window.addEventListener('resize', () => positionRowMenu());
    overlayEl.querySelector('#spm-close-btn').onclick = () => closePlayer();
    overlayEl.querySelector('#spm-library-btn').onclick = () => pickLibraryFolder();

    const newPlInput = overlayEl.querySelector('#spm-new-pl-input');
    overlayEl.querySelector('#spm-new-pl-toggle').onclick = () => setCreatingPlaylist(!uiState.creatingPlaylist);
    const submitNewPl = async () => {
      const name = newPlInput.value.trim();
      if (!name) return;
      try {
        const pl = await sharedCore.createPlaylist(name, []);
        newPlInput.value = '';
        setCreatingPlaylist(false);
        if (pl?.id) {
          uiState.viewPlaylistId = pl.id;
          uiState.showAddPicker = true;
          renderModal();
        }
      } catch (err) {
        alert(err.message);
      }
    };
    overlayEl.querySelector('#spm-new-pl-save').onclick = submitNewPl;
    newPlInput.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') submitNewPl();
      else if (e.key === 'Escape') setCreatingPlaylist(false);
    });

    overlayEl.querySelector('#spm-play-btn').onclick = () =>
      sharedCore.togglePlay({ speakerId: uiState.speakerContext?.id });
    overlayEl.querySelector('#spm-prev-btn').onclick = () => sharedCore.stepTrack(-1);
    overlayEl.querySelector('#spm-next-btn').onclick = () => sharedCore.stepTrack(1);

    const seekEl = overlayEl.querySelector('#spm-seek');
    let seeking = false;
    seekEl.addEventListener('pointerdown', () => { seeking = true; });
    seekEl.addEventListener('change', () => {
      const dur = sharedCore.duration();
      if (dur > 0) sharedCore.seekTo((Number(seekEl.value) / 1000) * dur);
      seeking = false;
    });
    seekEl.dataset.seeking = () => seeking;
    overlayEl._isSeeking = () => seeking;

    const volEl = overlayEl.querySelector('#spm-vol');
    volEl.addEventListener('input', () => {
      const v = Number(volEl.value) / 100;
      sharedCore.setMusicVolume(v);
    });
    volEl.addEventListener('change', () => {
      sharedCore.updateSettings({
        volume: Number(volEl.value) / 100,
        ...(uiState.speakerContext?.id ? { speakerId: uiState.speakerContext.id } : {}),
      }).catch(() => {});
    });

    const spatialEl = overlayEl.querySelector('#spm-spatial');
    spatialEl.onchange = () => {
      sharedCore.updateSettings({
        spatialAudio: spatialEl.checked,
        ...(uiState.speakerContext?.id ? { speakerId: uiState.speakerContext.id } : {}),
      }).catch(() => {});
    };

    const modeTrigger = overlayEl.querySelector('#spm-autoplay-mode-trigger');
    const modeMenu = overlayEl.querySelector('#spm-autoplay-mode-menu');
    const openModes = () => {
      closeRowMenu();
      closeQueueMenu();
      uiState.showTrackPlaylistPicker = false;
      uiState.showAutoPlayModes = true;
      renderModal();
      modeMenu.querySelector('[aria-selected="true"]')?.focus();
    };
    modeTrigger.onclick = () => uiState.showAutoPlayModes ? closePlaylistPicker('autoplay-mode') : openModes();
    modeTrigger.addEventListener('keydown', e => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      openModes();
    });
    for (const [mode, label] of Object.entries(AUTOPLAY_LABELS)) {
      const option = document.createElement('button');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.onclick = async () => {
        closePlaylistPicker('autoplay-mode', { restoreFocus: true });
        try {
          await sharedCore.updateSettings({ autoPlayMode: mode });
        } catch (err) {
          alert(tr(err.message));
        }
      };
      option.textContent = tr(label);
      modeMenu.appendChild(option);
    }
    overlayEl.querySelector('#spm-autoplay-picker-trigger').onclick = openAutoPlayDialog;
    overlayEl.querySelector('#spm-autoplay-close').onclick = closeAutoPlayDialog;
    overlayEl.querySelector('#spm-autoplay-cancel').onclick = closeAutoPlayDialog;
    overlayEl.querySelector('#spm-autoplay-save').onclick = saveAutoPlayDraft;
    overlayEl.querySelector('#spm-autoplay-search').oninput = renderAutoPlayDialog;
    overlayEl.querySelector('#spm-autoplay-default').onclick = () => selectAutoPlayTrack(null);
    const autoPlayBackdrop = overlayEl.querySelector('#spm-autoplay-backdrop');
    autoPlayBackdrop.addEventListener('click', e => {
      if (e.target === autoPlayBackdrop) closeAutoPlayDialog();
    });
    const trackPlaylistMenu = overlayEl.querySelector('#spm-track-pl-menu');
    overlayEl.querySelector('#spm-track-pl-trigger').onclick = () => {
      if (!sharedCore.getCurrentTrack()) return;
      closeRowMenu();
      closeQueueMenu();
      uiState.showTrackPlaylistPicker = !uiState.showTrackPlaylistPicker;
      uiState.showAutoPlayModes = false;
      renderModal();
      if (uiState.showTrackPlaylistPicker) trackPlaylistMenu.querySelector('button')?.focus();
    };
    const queueMenu = overlayEl.querySelector('#spm-queue-menu');
    overlayEl.querySelector('#spm-queue-trigger').onclick = () => {
      if (queueOpen) return closeQueueMenu(true);
      closeRowMenu();
      closeFooterPickers();
      queueOpen = true;
      renderQueueMenu();
      queueMenu.querySelector('button')?.focus();
    };
    const rowMenu = overlayEl.querySelector('#spm-row-menu');
    for (const menu of [modeMenu, trackPlaylistMenu, queueMenu, rowMenu]) {
      menu.addEventListener('keydown', e => {
        if (menu === rowMenu && e.key === 'ArrowLeft' && rowMenuState?.selectingPlaylist) {
          e.preventDefault();
          e.stopPropagation();
          showRowPlaylists(false);
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const options = [...menu.querySelectorAll('button')].filter(button => !button.disabled);
        const index = options.indexOf(document.activeElement);
        const next = { Home: 0, End: options.length - 1, ArrowUp: Math.max(0, index - 1),
          ArrowDown: Math.min(options.length - 1, index + 1) }[e.key];
        options[next]?.focus();
      });
    }

    for (const btn of overlayEl.querySelectorAll('#spm-mode-seg button')) {
      btn.onclick = () => {
        const mode = btn.dataset.mode;
        sharedCore.updateSettings({
          playMode: mode,
          ...(uiState.speakerContext?.id ? { speakerId: uiState.speakerContext.id, speakerPlayMode: mode } : {}),
        }).catch(() => {});
      };
    }

    return overlayEl;
  }

  let lastStructureSig = '';

  // Opens StarPort's own file browser; 「选择此文件夹」 binds that folder as the music library.
  async function bindLibraryPath(path) {
    await sharedCore.bindLibrary(path);
    uiState.viewPlaylistId = '__all__';
    lastStructureSig = '';
    renderModal();
  }

  function pickLibraryFolder() {
    const start = sharedCore.library?.root || '';
    const options = { projects: false, modal: true };
    if (typeof globalThis.openFolderPicker === 'function') {
      globalThis.openFolderPicker(start, bindLibraryPath, '选择音乐库文件夹', options);
      return;
    }
    // Inside the 3D world iframe the picker lives in the top window; a modal dialog there
    // still paints above the world canvas, so reuse it instead of asking for a typed path.
    try {
      const parentPicker = window.parent !== window ? window.parent.openFolderPicker : null;
      if (typeof parentPicker === 'function') {
        parentPicker(start, bindLibraryPath, '选择音乐库文件夹', options);
        return;
      }
    } catch {}
    const typed = prompt(tr('音乐库文件夹的完整路径'), start);
    if (typed && typed.trim()) bindLibraryPath(typed.trim()).catch(err => alert(tr(err.message || '绑定音乐库失败')));
  }

  function renderTrackPlaylistPicker(curTrack) {
    const trigger = overlayEl.querySelector('#spm-track-pl-trigger');
    const menu = overlayEl.querySelector('#spm-track-pl-menu');
    const playlists = sharedCore.playlists.filter(pl => pl.id !== ALL_PLAYLIST.id);
    const inPlaylist = !!curTrack && playlists.some(pl => pl.trackIds.includes(curTrack.id));
    const label = tr(TRACK_PLAYLIST_LABEL);
    trigger.disabled = !curTrack;
    trigger.classList.toggle('in-playlist', inPlaylist);
    trigger.title = inPlaylist ? `${label} · ${tr('已加入歌单')}` : label;
    trigger.setAttribute('aria-label', trigger.title);
    trigger.setAttribute('aria-expanded', String(uiState.showTrackPlaylistPicker));
    menu.setAttribute('aria-label', label);
    menu.hidden = !uiState.showTrackPlaylistPicker;
    if (uiState.showTrackPlaylistPicker) renderPlaylistChoices(menu, curTrack);
  }

  function renderPlaylistChoices(menu, track, back) {
    const playlists = sharedCore.playlists.filter(pl => pl.id !== ALL_PLAYLIST.id);
    const label = tr(TRACK_PLAYLIST_LABEL);
    const focused = document.activeElement;
    const hadFocus = focused && menu.contains(focused);
    const scrollTop = menu.scrollTop;
    menu.dataset.trackId = track.id;
    menu.replaceChildren();

    if (back) menu.append(back);
    else {
      const heading = document.createElement('div');
      heading.className = 'sp-track-pl-heading';
      heading.setAttribute('aria-hidden', 'true');
      heading.textContent = label;
      menu.append(heading);
    }
    if (!playlists.length) {
      const empty = document.createElement('div');
      empty.className = 'sp-track-pl-empty';
      empty.textContent = tr('暂无可加入的歌单');
      const create = document.createElement('button');
      create.type = 'button';
      create.className = 'sp-track-pl-create';
      create.setAttribute('role', 'menuitem');
      create.textContent = tr('＋ 新建歌单');
      create.onclick = () => {
        if (back) closeRowMenu();
        else closePlaylistPicker('track');
        setCreatingPlaylist(true);
      };
      menu.append(empty, create);
      if (hadFocus) (focused.dataset.action === 'back' ? back : create)?.focus();
      return;
    }

    let focusTarget;
    for (const pl of playlists) {
      const checked = pl.trackIds.includes(track.id);
      const pendingKey = `${track.id}:${pl.id}`;
      const option = document.createElement('button');
      option.type = 'button';
      option.dataset.playlistId = pl.id;
      option.setAttribute('role', 'menuitemcheckbox');
      option.setAttribute('aria-checked', String(checked));
      option.setAttribute('aria-disabled', String(pendingTrackPlaylists.has(pendingKey)));
      const mark = document.createElement('span');
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = checked ? '✓' : '';
      const name = document.createElement('span');
      name.textContent = displayPlaylistName(pl);
      const count = document.createElement('small');
      count.textContent = String(pl.trackIds.length);
      option.append(mark, name, count);
      option.onclick = async () => {
        if (pendingTrackPlaylists.has(pendingKey)) return;
        pendingTrackPlaylists.add(pendingKey);
        syncPendingPlaylist(track.id, pl.id, true);
        const patch = checked ? { removeTrackId: track.id } : { addTrackId: track.id };
        try {
          await sharedCore.updatePlaylist({ id: pl.id, ...patch });
        } catch (err) {
          alert(tr(err.message));
        } finally {
          pendingTrackPlaylists.delete(pendingKey);
          syncPendingPlaylist(track.id, pl.id, false);
        }
      };
      menu.append(option);
      if (hadFocus && focused.dataset.playlistId === pl.id) focusTarget = option;
    }
    if (hadFocus) (focusTarget || menu.querySelector('button'))?.focus({ preventScroll: !!focusTarget });
    menu.scrollTop = scrollTop;
  }

  function syncPendingPlaylist(trackId, playlistId, pending) {
    for (const id of ['#spm-track-pl-menu', '#spm-row-menu']) {
      const menu = overlayEl.querySelector(id);
      if (menu.dataset.trackId !== trackId) continue;
      const option = [...menu.querySelectorAll('button')].find(row => row.dataset.playlistId === playlistId);
      option?.setAttribute('aria-disabled', String(pending));
    }
  }

  function menuButton(label, action, className = 'sp-menu-action') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = tr(label);
    button.setAttribute('role', 'menuitem');
    button.onclick = action;
    return button;
  }

  function closeFooterPickers() {
    if (uiState.showTrackPlaylistPicker) closePlaylistPicker('track');
    if (uiState.showAutoPlayModes) closePlaylistPicker('autoplay-mode');
  }

  function showFeedback(message, track) {
    const status = overlayEl.querySelector('#spm-feedback');
    status.textContent = tr(message, { title: track.title });
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { status.textContent = ''; }, 2200);
  }

  function closeRowMenu(restoreFocus = false) {
    if (!rowMenuState) return;
    const { trigger } = rowMenuState;
    rowMenuState = null;
    overlayEl.querySelector('#spm-row-menu').hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && trigger && overlayEl.querySelector('#spm-track-list').contains(trigger)) trigger.focus();
  }

  function positionRowMenu() {
    if (!rowMenuState) return;
    const card = overlayEl.querySelector('#spm-card');
    const menu = overlayEl.querySelector('#spm-row-menu');
    const rect = rowMenuState.trigger?.getBoundingClientRect?.() || rowMenuState.anchorRect;
    if (!rect || !card.getBoundingClientRect || !menu.getBoundingClientRect) return;
    rowMenuState.anchorRect = rect;
    const bounds = card.getBoundingClientRect();
    const left = Math.max(bounds.left, 0) + 8;
    const right = Math.min(bounds.right, window.innerWidth) - 8;
    const top = Math.max(bounds.top, 0) + 8;
    const footerTop = overlayEl.querySelector('#spm-footer').getBoundingClientRect?.().top ?? bounds.bottom;
    const bottom = Math.min(footerTop, bounds.bottom, window.innerHeight) - 8;
    menu.style.maxWidth = `${Math.max(0, right - left)}px`;
    const scrollTop = menu.scrollTop;
    menu.style.maxHeight = '';
    const { width, height } = menu.getBoundingClientRect();
    const spaceBelow = bottom - rect.bottom - 5;
    const spaceAbove = rect.top - top - 5;
    const flip = height > spaceBelow && spaceAbove > spaceBelow;
    const maxHeight = Math.max(0, flip ? spaceAbove : spaceBelow);
    if (height > maxHeight) menu.style.maxHeight = `${maxHeight}px`;
    const menuTop = flip ? rect.top - 5 - menu.getBoundingClientRect().height : rect.bottom + 5;
    menu.style.left = `${Math.max(left, Math.min(rect.right - width, right - width)) - bounds.left - card.clientLeft}px`;
    menu.style.top = `${menuTop - bounds.top - card.clientTop}px`;
    menu.scrollTop = scrollTop;
  }

  function showRowPlaylists(show) {
    rowMenuState.selectingPlaylist = show;
    renderRowMenu();
    const menu = overlayEl.querySelector('#spm-row-menu');
    (show ? menu.querySelector('button') : rowMenuState?.playlistAction)?.focus();
  }

  function renderRowMenu() {
    const state = rowMenuState;
    if (!state) return;
    const track = sharedCore.tracks.find(item => item.id === state.trackId);
    if (!track) return closeRowMenu();
    const menu = overlayEl.querySelector('#spm-row-menu');
    const folder = sharedCore.library?.mode === 'folder';
    const signature = JSON.stringify([
      state.selectingPlaylist, globalThis.StarportI18n?.language, track.title, folder, !!track.builtin,
      state.selectingPlaylist && sharedCore.playlists.map(pl =>
        [pl.id, displayPlaylistName(pl), pl.trackIds.length, pl.trackIds.includes(track.id)]),
    ]);
    if (state.signature === signature) {
      positionRowMenu();
      return;
    }
    state.signature = signature;
    menu.hidden = false;
    menu.setAttribute('aria-label', tr(state.selectingPlaylist ? TRACK_PLAYLIST_LABEL : '更多操作'));
    if (state.selectingPlaylist) {
      const back = menuButton('‹ 返回', () => showRowPlaylists(false));
      back.dataset.action = 'back';
      renderPlaylistChoices(menu, track, back);
    } else {
      const enqueue = (method, message) => () => {
        closeRowMenu(true);
        if (sharedCore[method](track.id)) showFeedback(message, track);
      };
      const first = menuButton('下一首播放', enqueue('playNext', '已设为下一首播放：{title}'));
      const last = menuButton('加入播放队列', enqueue('addToQueue', '已加入播放队列：{title}'));
      const playlist = menuButton(TRACK_PLAYLIST_LABEL, () => showRowPlaylists(true), 'sp-menu-action sp-menu-submenu');
      playlist.setAttribute('aria-haspopup', 'menu');
      state.playlistAction = playlist;
      menu.replaceChildren();
      menu.append(first, last, playlist);
      if (folder ? !track.builtin : state.viewPlaylistId === ALL_PLAYLIST.id) {
        const divider = document.createElement('div');
        divider.className = 'sp-menu-divider';
        divider.setAttribute('role', 'separator');
        menu.append(divider);
        if (!folder) {
          menu.append(menuButton('改名', () => {
            closeRowMenu(true);
            const next = prompt(tr('修改歌曲显示名称：'), track.title)?.trim();
            if (next && next !== track.title) sharedCore.renameTrack(track.id, next).catch(e => alert(tr(e.message)));
          }));
        }
        menu.append(menuButton(folder ? '删除文件' : '删除', async () => {
          closeRowMenu(true);
          const message = folder
            ? '删除本地文件？\n\n{title}\n\n文件会从磁盘永久删除，并从所有歌单中移除，无法撤销。'
            : '确定从本地曲库移除「{title}」吗？';
          if (!confirm(tr(message, { title: track.title }))) return;
          try {
            await sharedCore.deleteTrack(track.id, { deleteFile: folder });
          } catch (err) {
            alert(tr(err.message));
          }
        }, 'sp-menu-action danger'));
      }
    }
    positionRowMenu();
  }

  function closeQueueMenu(restoreFocus = false) {
    if (!queueOpen) return;
    queueOpen = false;
    renderQueueMenu();
    if (restoreFocus) overlayEl.querySelector('#spm-queue-trigger').focus();
  }

  function renderQueueMenu() {
    const menu = overlayEl.querySelector('#spm-queue-menu');
    const trigger = overlayEl.querySelector('#spm-queue-trigger');
    const count = overlayEl.querySelector('#spm-queue-count');
    const queue = sharedCore.playQueue;
    const label = tr('播放队列');
    const triggerLabel = queue.length ? `${label} (${queue.length})` : label;
    trigger.title = triggerLabel;
    trigger.setAttribute('aria-label', triggerLabel);
    trigger.setAttribute('aria-expanded', String(queueOpen));
    count.textContent = queue.length > 99 ? '99+' : String(queue.length);
    count.hidden = !queue.length;
    menu.hidden = !queueOpen;
    if (!queueOpen) return;

    const tracks = new Map(sharedCore.tracks.map(track => [track.id, track]));
    const signature = JSON.stringify([globalThis.StarportI18n?.language,
      queue.map(({ uid, trackId }) => [uid, tracks.get(trackId)?.title])]);
    if (menu.dataset.signature === signature) return;
    menu.dataset.signature = signature;
    menu.setAttribute('aria-label', label);
    const focused = document.activeElement;
    const hadFocus = focused && menu.contains(focused);
    const scrollTop = menu.scrollTop;
    menu.replaceChildren();
    if (!queue.length) {
      const empty = document.createElement('div');
      empty.className = 'sp-track-pl-empty';
      empty.textContent = tr('播放队列为空');
      menu.append(empty);
      if (hadFocus) trigger.focus();
      return;
    }
    let focusTarget;
    menu.append(menuButton('清空队列', () => sharedCore.clearQueue()));
    for (const { uid, trackId } of queue) {
      const track = tracks.get(trackId);
      if (!track) continue;
      const row = document.createElement('div');
      row.className = 'sp-queue-item';
      row.setAttribute('role', 'presentation');
      const play = menuButton('', () => {
        closeQueueMenu(true);
        return sharedCore.playQueuedItem(uid);
      }, 'sp-menu-action sp-queue-song');
      play.textContent = play.title = track.title;
      const remove = menuButton('×', () => sharedCore.removeFromQueue(uid), 'sp-menu-action sp-queue-remove');
      remove.title = tr('移出播放队列');
      remove.setAttribute('aria-label', `${remove.title} · ${track.title}`);
      play.dataset.queueAction = `play:${uid}`;
      remove.dataset.queueAction = `remove:${uid}`;
      if (focused?.dataset.queueAction === play.dataset.queueAction) focusTarget = play;
      if (focused?.dataset.queueAction === remove.dataset.queueAction) focusTarget = remove;
      row.append(play, remove);
      menu.append(row);
    }
    if (hadFocus) (focusTarget || menu.querySelector('button'))?.focus({ preventScroll: true });
    menu.scrollTop = scrollTop;
  }

  function renderAutoPlayControls(structureChanged) {
    const { autoPlayMode, autoPlayPlaylistId, autoPlayTrackId } = sharedCore.playerState;
    const trigger = overlayEl.querySelector('#spm-autoplay-mode-trigger');
    const menu = overlayEl.querySelector('#spm-autoplay-mode-menu');
    const modeLabel = tr(AUTOPLAY_LABELS[autoPlayMode]);
    overlayEl.querySelector('#spm-autoplay-label').textContent = tr('小星球自动播放');
    overlayEl.querySelector('#spm-autoplay-mode-current').textContent = modeLabel;
    trigger.title = modeLabel;
    trigger.setAttribute('aria-label', tr(AUTOPLAY_SETTING));
    trigger.setAttribute('aria-describedby', 'spm-autoplay-mode-current');
    trigger.setAttribute('aria-expanded', String(uiState.showAutoPlayModes));
    menu.hidden = !uiState.showAutoPlayModes;
    menu.setAttribute('aria-label', tr(AUTOPLAY_SETTING));
    Object.entries(AUTOPLAY_LABELS).forEach(([mode, label], index) => {
      const option = menu.children[index];
      option.textContent = tr(label);
      option.setAttribute('aria-selected', String(mode === autoPlayMode));
    });

    const picker = overlayEl.querySelector('#spm-autoplay-picker-trigger');
    if (autoPlayMode === 'never' && autoPlayDraft) {
      closeAutoPlayDialog(false);
      trigger.focus();
    }
    picker.hidden = autoPlayMode === 'never';
    const summary = autoPlaySummary(autoPlayPlaylistId, autoPlayTrackId, '默认首曲');
    overlayEl.querySelector('#spm-autoplay-picker-summary').textContent = summary;
    picker.title = `${tr(AUTOPLAY_PICKER_LABEL)} · ${summary}`;
    picker.setAttribute('aria-label', picker.title);
    if (autoPlayDraft && structureChanged) renderAutoPlayDialog();
  }

  function autoPlaySummary(playlistId, trackId, fallback) {
    const playlist = sharedCore.playlists.find(item => item.id === playlistId);
    const track = sharedCore.tracks.find(item => item.id === trackId);
    return `${displayPlaylistName(playlist)} · ${track?.title || tr(fallback)}`;
  }

  function setAutoPlayDialogOpen(open) {
    overlayEl.querySelector('#spm-autoplay-backdrop').hidden = !open;
    overlayEl.querySelector('#spm-autoplay-picker-trigger').setAttribute('aria-expanded', String(open));
    for (const selector of ['.sp-music-head', '.sp-music-body', '.sp-music-footer']) {
      overlayEl.querySelector(selector).inert = open;
    }
  }

  function openAutoPlayDialog() {
    if (sharedCore.playerState.autoPlayMode === 'never') return;
    closeRowMenu();
    closeQueueMenu();
    closeFooterPickers();
    const { autoPlayPlaylistId, autoPlayTrackId } = sharedCore.playerState;
    autoPlayDraft = { playlistId: autoPlayPlaylistId, trackId: autoPlayTrackId, saving: false };
    overlayEl.querySelector('#spm-autoplay-search').value = '';
    setAutoPlayDialogOpen(true);
    renderAutoPlayDialog();
    overlayEl.querySelector('#spm-autoplay-close').focus();
    for (const selector of ['#spm-autoplay-playlists', '#spm-autoplay-tracks']) {
      overlayEl.querySelector(selector).querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }

  function closeAutoPlayDialog(restoreFocus = true) {
    if (!autoPlayDraft) return;
    autoPlayDraft = null;
    setAutoPlayDialogOpen(false);
    if (restoreFocus) overlayEl.querySelector('#spm-autoplay-picker-trigger').focus();
  }

  async function saveAutoPlayDraft() {
    const draft = autoPlayDraft;
    if (!draft || draft.saving) return;
    const save = overlayEl.querySelector('#spm-autoplay-save');
    save.disabled = draft.saving = true;
    try {
      await sharedCore.updateSettings({ autoPlayPlaylistId: draft.playlistId, autoPlayTrackId: draft.trackId });
      if (autoPlayDraft === draft) closeAutoPlayDialog();
    } catch (err) {
      if (autoPlayDraft === draft) alert(tr(err.message));
    } finally {
      if (autoPlayDraft === draft) save.disabled = draft.saving = false;
    }
  }

  function autoPlayOption(text, detail) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'sp-autoplay-option';
    const label = document.createElement('span');
    label.textContent = text;
    const meta = document.createElement('small');
    meta.textContent = detail;
    option.title = `${text} · ${detail}`;
    option.append(label, meta);
    return option;
  }

  function selectAutoPlayTrack(trackId) {
    if (!autoPlayDraft || autoPlayDraft.saving) return;
    autoPlayDraft.trackId = trackId;
    updateAutoPlayPreview();
  }

  function updateAutoPlayPreview() {
    const { playlistId, trackId } = autoPlayDraft;
    overlayEl.querySelector('#spm-autoplay-default').setAttribute('aria-pressed', String(trackId === null));
    for (const option of overlayEl.querySelector('#spm-autoplay-tracks').children) {
      if (option.dataset.trackId) option.setAttribute('aria-pressed', String(option.dataset.trackId === trackId));
    }
    const preview = overlayEl.querySelector('#spm-autoplay-preview');
    preview.title = tr('当前选择：{selection}', {
      selection: autoPlaySummary(playlistId, trackId, '按歌单默认顺序'),
    });
    preview.textContent = preview.title;
  }

  function renderAutoPlayDialog() {
    if (!autoPlayDraft) return;
    const playlists = [ALL_PLAYLIST, ...sharedCore.playlists];
    if (!playlists.some(playlist => playlist.id === autoPlayDraft.playlistId)) {
      autoPlayDraft.playlistId = sharedCore.playerState.autoPlayPlaylistId;
    }
    const { playlistId } = autoPlayDraft;
    const songs = sharedCore.getPlaylistTracks(playlistId);
    if (!songs.some(track => track.id === autoPlayDraft.trackId)) autoPlayDraft.trackId = null;

    const search = overlayEl.querySelector('#spm-autoplay-search');
    search.placeholder = tr('搜索歌单中的歌曲');
    search.setAttribute('aria-label', search.placeholder);
    overlayEl.querySelector('#spm-autoplay-title').textContent = tr(AUTOPLAY_PICKER_LABEL);
    overlayEl.querySelector('#spm-autoplay-close').setAttribute('aria-label', tr('关闭'));
    overlayEl.querySelector('#spm-autoplay-cancel').textContent = tr('取消');
    const save = overlayEl.querySelector('#spm-autoplay-save');
    save.textContent = tr('确定');
    save.disabled = autoPlayDraft.saving;
    overlayEl.querySelector('#spm-autoplay-default').textContent = tr(AUTOPLAY_DEFAULT_TRACK);

    const playlistList = overlayEl.querySelector('#spm-autoplay-playlists');
    const trackList = overlayEl.querySelector('#spm-autoplay-tracks');
    const focusedIndex = [...playlistList.children].indexOf(document.activeElement);
    playlistList.setAttribute('aria-label', tr('选择歌单'));
    playlistList.replaceChildren(...playlists.map(playlist => {
      const count = playlist.trackIds?.length ?? sharedCore.getAllLocalTracks().length;
      const option = autoPlayOption(displayPlaylistName(playlist), String(count));
      option.setAttribute('aria-pressed', String(playlist.id === playlistId));
      option.onclick = () => {
        if (autoPlayDraft.saving || playlist.id === playlistId) return;
        autoPlayDraft.playlistId = playlist.id;
        autoPlayDraft.trackId = null;
        search.value = '';
        trackList.scrollTop = 0;
        renderAutoPlayDialog();
      };
      return option;
    }));
    if (focusedIndex >= 0) playlistList.children[focusedIndex]?.focus();

    const focusedTrackId = [...trackList.children].find(option => option === document.activeElement)?.dataset.trackId;
    trackList.setAttribute('aria-label', tr('选择歌曲'));
    const query = search.value.trim().toLowerCase();
    trackList.replaceChildren();
    songs.forEach((track, index) => {
      if (query && !matchesTrack(track, query)) return;
      const option = autoPlayOption(track.title, [
        displayTrackArtist(track), track.durationSec ? formatTime(track.durationSec) : '',
      ].filter(Boolean).join(' · ') || '—');
      const number = document.createElement('span');
      number.className = 'sp-autoplay-number';
      number.textContent = String(index + 1);
      option.prepend(number);
      option.dataset.trackId = track.id;
      option.onclick = () => selectAutoPlayTrack(track.id);
      option.ondblclick = () => {
        selectAutoPlayTrack(track.id);
        return saveAutoPlayDraft();
      };
      trackList.appendChild(option);
      if (track.id === focusedTrackId) option.focus();
    });
    if (!trackList.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'sp-autoplay-empty';
      empty.setAttribute('role', 'status');
      empty.textContent = tr(songs.length ? '当前歌单没有匹配的歌曲' : '该歌单还没有歌曲');
      trackList.appendChild(empty);
    }
    updateAutoPlayPreview();
  }


  function localizePlayer() {
    if (!overlayEl) return;
    overlayEl.setAttribute('aria-label', tr('星港音乐播放器'));
    for (const node of overlayEl.querySelectorAll('[data-music-text]')) node.textContent = tr(node.dataset.musicText);
    for (const attr of ['aria-label', 'title', 'placeholder']) {
      for (const node of overlayEl.querySelectorAll('[data-music-' + attr + ']')) {
        node.setAttribute(attr, tr(node.getAttribute('data-music-' + attr)));
      }
    }
  }

  function renderModal() {
    syncHeaderButtons();
    if (!overlayEl || overlayEl.hidden) return;

    const playing = sharedCore.isPlaying();
    const curTrack = sharedCore.getCurrentTrack();
    if (!curTrack) uiState.showTrackPlaylistPicker = false;
    renderQueueMenu();
    const viewPlId = uiState.viewPlaylistId || sharedCore.playerState.activePlaylistId || '__all__';
    const curPl = sharedCore.playlists.find(p => p.id === viewPlId) || null;
    const viewPlaylistName = displayPlaylistName(curPl || undefined);
    const folder = sharedCore.library?.mode === 'folder';
    const localTrackCount = sharedCore.getAllLocalTracks().length;

    overlayEl.querySelector('#spm-disc-icon').classList.toggle('spinning', playing);

    const badgeEl = overlayEl.querySelector('#spm-speaker-badge');
    if (sharedCore.uploadStatus) {
      badgeEl.textContent = sharedCore.uploadStatus;
    } else if (uiState.speakerContext) {
      badgeEl.textContent = tr('已绑定小星球音响「{speaker}」 · 当前歌单：{playlist} · {mode}', {
        speaker: tr(uiState.speakerContext.label || '星韵留声音响'), playlist: viewPlaylistName,
        mode: tr(PLAY_MODE_LABELS[sharedCore.playerState.playMode])
      });
    } else {
      badgeEl.textContent = tr('本地曲库 ({count} 首) · 与小星球的星韵音响实时绑定', { count: localTrackCount });
    }

    // Fast transport & progress update (runs smoothly on every timeupdate without rebuilding lists!)
    overlayEl.querySelector('#spm-play-btn').textContent = playing ? '⏸' : '▶';
    overlayEl.querySelector('#spm-now-title').textContent = curTrack ? curTrack.title : tr('暂无曲目');
    overlayEl.querySelector('#spm-now-sub').textContent = curTrack
      ? `${displayTrackArtist(curTrack)} · ${tr(PLAY_MODE_LABELS[sharedCore.playerState.playMode])}`
      : tr('点击右上角导入本地音乐');

    const curSec = sharedCore.currentTime();
    const totSec = sharedCore.duration();
    overlayEl.querySelector('#spm-time-cur').textContent = formatTime(curSec);
    overlayEl.querySelector('#spm-time-tot').textContent = formatTime(totSec);
    if (!overlayEl._isSeeking?.()) {
      overlayEl.querySelector('#spm-seek').value = totSec > 0 ? String(Math.round((curSec / totSec) * 1000)) : '0';
    }

    const volEl = overlayEl.querySelector('#spm-vol');
    if (document.activeElement !== volEl) {
      volEl.value = String(Math.round(sharedCore.musicVolume() * 100));
    }
    overlayEl.querySelector('#spm-spatial').checked = sharedCore.playerState.spatialAudio !== false;
    for (const btn of overlayEl.querySelectorAll('#spm-mode-seg button')) {
      btn.classList.toggle('active', btn.dataset.mode === sharedCore.playerState.playMode);
    }

    // Only rebuild playlist & track DOM when library/selection changes (prevents hover flicker during timeupdate!)
    const structSig = JSON.stringify({
      tracks: sharedCore.tracks.map(t => [t.id, t.title, t.artist, t.durationSec, !!t.builtin]),
      playlists: sharedCore.playlists.map(p => [p.id, p.name, p.customName, p.trackIds]),
      viewPlId,
      activePl: sharedCore.playerState.activePlaylistId,
      autoPlayPlaylistId: sharedCore.playerState.autoPlayPlaylistId,
      autoPlayTrackId: sharedCore.playerState.autoPlayTrackId,
      showTrackPlaylistPicker: uiState.showTrackPlaylistPicker,
      language: globalThis.StarportI18n?.language,
      curId: curTrack?.id,
      playing,
      picker: uiState.showAddPicker,
      renaming: uiState.renamingPlaylist,
      spk: uiState.speakerContext?.id || '',
      lib: `${sharedCore.library?.mode || ''}|${sharedCore.library?.root || ''}`,
    });
    renderAutoPlayControls(structSig !== lastStructureSig);
    if (structSig === lastStructureSig) return;
    lastStructureSig = structSig;
    overlayEl.querySelector('#spm-now-title').title = curTrack?.title || '';
    renderTrackPlaylistPicker(curTrack);

    const autoPlayPlaylistId = sharedCore.playerState.autoPlayPlaylistId;
    const playlists = [ALL_PLAYLIST, ...sharedCore.playlists];
    const libraryBtn = overlayEl.querySelector('#spm-library-btn');
    if (libraryBtn) {
      libraryBtn.title = sharedCore.library?.mode === 'folder'
        ? tr('当前音乐库：{path}（点击更换文件夹）', { path: sharedCore.library.root })
        : tr('打开星港的文件浏览器，选一个文件夹作为音乐库');
    }

    // 1. Sidebar Playlists
    const plListEl = overlayEl.querySelector('#spm-playlist-list');
    plListEl.replaceChildren();
    const makePlBtn = (id, name, count) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sp-playlist-item' + (viewPlId === id ? ' active' : '');
      const nm = document.createElement('span');
      nm.textContent = (sharedCore.playerState.activePlaylistId === id && playing ? '♪ ' : '') + name;
      const ct = document.createElement('small');
      ct.className = 'sp-playlist-count';
      ct.textContent = String(count);
      b.append(nm, ct);
      b.onclick = () => {
        closeRowMenu();
        uiState.viewPlaylistId = id;
        uiState.renamingPlaylist = false;
        uiState.showAddPicker = false;
        lastStructureSig = '';
        renderModal();
      };
      return b;
    };
    for (const pl of playlists) {
      plListEl.appendChild(makePlBtn(pl.id, displayPlaylistName(pl), pl.trackIds?.length ?? localTrackCount));
    }

    // 2. Playlist Header & Actions
    const titleArea = overlayEl.querySelector('#spm-pl-title-area');
    const actionsArea = overlayEl.querySelector('#spm-pl-actions');
    titleArea.replaceChildren();
    actionsArea.replaceChildren();

    if (curPl && uiState.renamingPlaylist) {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'sp-music-input';
      inp.value = viewPlaylistName;
      inp.maxLength = 60;
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'sp-music-btn primary';
      saveBtn.textContent = tr('保存名称');
      const commitRename = async () => {
        const nextName = inp.value.trim();
        if (nextName && nextName !== viewPlaylistName) {
          await sharedCore.updatePlaylist({ id: curPl.id, name: nextName }).catch(e => alert(e.message));
        }
        uiState.renamingPlaylist = false;
        lastStructureSig = '';
        renderModal();
      };
      saveBtn.onclick = commitRename;
      inp.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter') commitRename();
        if (e.key === 'Escape') { uiState.renamingPlaylist = false; lastStructureSig = ''; renderModal(); }
      });
      titleArea.append(inp, saveBtn);
      setTimeout(() => inp.focus(), 20);
    } else {
      const h3 = document.createElement('h3');
      h3.textContent = viewPlaylistName;
      titleArea.appendChild(h3);
    }

    const viewTracks = sharedCore.getPlaylistTracks(viewPlId);
    const trackSearch = overlayEl.querySelector('#spm-track-search');
    if (trackSearch.dataset.playlistId !== viewPlId) {
      trackSearch.dataset.playlistId = viewPlId;
      trackSearch.value = '';
    }
    const playPlBtn = overlayEl.querySelector('#spm-play-playlist');
    playPlBtn.hidden = !viewTracks.length;
    if (viewTracks.length) {
      playPlBtn.textContent = tr(uiState.speakerContext ? '用音响播放此歌单' : '▶ 播放此歌单');
      playPlBtn.onclick = async () => {
        const firstTrack = sharedCore.playbackOrder(viewPlId)[0];
        if (!firstTrack) return;
        await sharedCore.playTrack(firstTrack.id, {
          playlistId: viewPlId,
          speakerId: uiState.speakerContext?.id,
        });
      };
    }

    if (curPl) {
      const addSongBtn = document.createElement('button');
      addSongBtn.type = 'button';
      addSongBtn.className = 'sp-music-btn';
      addSongBtn.textContent = tr(uiState.showAddPicker ? '收起选歌' : '＋ 放入/管理歌曲');
      addSongBtn.onclick = () => {
        uiState.showAddPicker = !uiState.showAddPicker;
        lastStructureSig = '';
        renderModal();
      };
      const renBtn = document.createElement('button');
      renBtn.type = 'button';
      renBtn.className = 'sp-music-btn subtle';
      renBtn.textContent = tr('改名');
      renBtn.onclick = () => {
        uiState.renamingPlaylist = true;
        lastStructureSig = '';
        renderModal();
      };
      const delPlBtn = document.createElement('button');
      delPlBtn.type = 'button';
      delPlBtn.className = 'sp-music-btn subtle danger';
      delPlBtn.textContent = tr('删除歌单');
      delPlBtn.disabled = curPl.id === autoPlayPlaylistId;
      if (delPlBtn.disabled) delPlBtn.title = tr(AUTOPLAY_DELETE_NOTICE);
      delPlBtn.onclick = async () => {
        if (delPlBtn.disabled || !confirm(tr('确定删除歌单「{name}」吗？（本地歌曲文件仍会保留）',
          { name: viewPlaylistName }))) return;
        try {
          await sharedCore.deletePlaylist(curPl.id);
        } catch (err) {
          alert(tr(err.message));
          return;
        }
        if (uiState.viewPlaylistId === curPl.id) uiState.viewPlaylistId = '__all__';
        lastStructureSig = '';
        renderModal();
      };
      actionsArea.append(addSongBtn, renBtn, delPlBtn);
    } else if (folder ? !sharedCore.playlists.some(p => p.id === DEFAULT_PLAYLIST_ID)
      : sharedCore.tracks.filter(t => t.builtin).length < 3) {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'sp-music-btn subtle';
      restoreBtn.textContent = tr(folder ? '恢复星港默认歌单' : '恢复默认音乐');
      restoreBtn.title = tr(folder ? '重新显示内置的「星港默认歌单」（独立于外部音乐文件夹）' : '把 3 首星港原创背景音乐复制到曲库');
      restoreBtn.onclick = () => sharedCore.restoreBuiltin().catch(err => alert(tr(err.message)));
      actionsArea.appendChild(restoreBtn);
    }

    // 3. Add-Songs-to-Playlist Picker
    const pickerEl = overlayEl.querySelector('#spm-add-picker');
    if (curPl && uiState.showAddPicker) {
      pickerEl.hidden = false;
      pickerEl.replaceChildren();

      const inSet = new Set(curPl.trackIds);
      const tip = document.createElement('div');
      tip.className = 'sp-picker-tip';
      const grid = document.createElement('div');
      grid.className = 'sp-add-picker-grid';
      const search = document.createElement('input');
      search.type = 'text';
      search.className = 'sp-music-input sp-picker-search';
      search.spellcheck = false;
      search.placeholder = tr('搜索 {count} 首歌…', { count: sharedCore.tracks.length });
      search.value = uiState.pickerQuery || '';
      search.onfocus = () => { uiState.pickerFocused = true; };
      search.onblur = () => { uiState.pickerFocused = false; };

      const paint = () => {
        const query = (uiState.pickerQuery || '').trim().toLowerCase();
        const matched = query ? sharedCore.tracks.filter(tr => matchesTrack(tr, query)) : sharedCore.tracks;
        const shown = matched.slice(0, 150);
        grid.replaceChildren();
        for (const tr of shown) {
          const chip = document.createElement('button');
          chip.type = 'button';
          const inside = inSet.has(tr.id);
          chip.className = 'sp-add-chip' + (inside ? ' in-list' : '');
          chip.textContent = (inside ? '✓ ' : '＋ ') + (tr.artist ? `${tr.artist} - ${tr.title}` : tr.title);
          chip.title = tr.relPath || tr.title;
          // keep the search box focused so you can add a whole batch without re-clicking it
          chip.addEventListener('mousedown', e => e.preventDefault());
          chip.onclick = async () => {
            try {
              await sharedCore.updatePlaylist(
                inside ? { id: curPl.id, removeTrackId: tr.id } : { id: curPl.id, addTrackId: tr.id }
              );
              lastStructureSig = '';
              renderModal();
            } catch (err) {
              alert(err.message);
            }
          };
          grid.appendChild(chip);
        }
        if (!shown.length) {
          const none = document.createElement('div');
          none.className = 'sp-picker-empty';
          none.textContent = tr('没有匹配的歌曲');
          grid.appendChild(none);
          tip.textContent = tr('没有匹配「{query}」的歌曲 · 已在本歌单 {count} 首', { query, count: inSet.size });
        } else if (matched.length > shown.length) {
          tip.textContent = tr('匹配 {matched} 首，仅显示前 {shown} 首 · 输入关键词缩小范围 · 点击加入或移出「{playlist}」', { matched: matched.length, shown: shown.length, playlist: viewPlaylistName });
        } else {
          tip.textContent = tr('点击加入或移出「{playlist}」 · 已收录 {count} / {total} 首', { playlist: viewPlaylistName, count: inSet.size, total: sharedCore.tracks.length });
        }
      };

      search.oninput = () => {
        uiState.pickerQuery = search.value;
        paint();
      };
      pickerEl.append(tip, search, grid);
      paint();
      if (uiState.pickerFocused) setTimeout(() => search.focus(), 0);
    } else {
      pickerEl.hidden = true;
    }

    // Updating the filter only repaints the song rows, keeping the search field focused.
    const paintTracks = () => renderTrackList({
      viewTracks, curPl, viewPlId, curTrack, playing, query: trackSearch.value.trim().toLowerCase()
    });
    trackSearch.oninput = () => {
      closeRowMenu();
      paintTracks();
      overlayEl.querySelector('#spm-track-list').scrollTop = 0;
    };
    paintTracks();
    renderRowMenu();
  }

  function renderTrackList({ viewTracks, curPl, viewPlId, curTrack, playing, query }) {
    const trackListEl = overlayEl.querySelector('#spm-track-list');
    const scrollTop = trackListEl.dataset.playlistId === viewPlId ? trackListEl.scrollTop : 0;
    trackListEl.dataset.playlistId = viewPlId;
    if (rowMenuState) rowMenuState.trigger = null;
    rowTriggers.clear();
    trackListEl.replaceChildren();
    if (!viewTracks.length) {
      const empty = document.createElement('div');
      empty.className = 'sp-track-empty';
      if (curPl) {
        empty.textContent = tr('该歌单还没有歌曲，点上方「＋ 放入/管理歌曲」挑几首放进来吧');
      } else if ((sharedCore.library?.mode || 'managed') === 'folder') {
        empty.textContent = sharedCore.library?.root
          ? tr('这个文件夹里没有找到音频文件：{path}', { path: sharedCore.library.root })
          : tr('还没有绑定音乐库文件夹，点右上角「曲库」选一个文件夹');
      } else {
        empty.textContent = tr('曲库为空，点击右上角「＋ 导入本地音乐」存入你喜欢的歌曲吧');
      }
      trackListEl.appendChild(empty);
      if (rowMenuState) rowMenuState.listScrollTop = trackListEl.scrollTop;
      return;
    }

    const activePlId = sharedCore.playerState.activePlaylistId || '__all__';
    const moreActionsLabel = tr('更多操作');
    viewTracks.forEach((track, idx) => {
      if (query && !matchesTrack(track, query)) return;
      const isCur = curTrack?.id === track.id && activePlId === viewPlId;
      const row = document.createElement('div');
      row.className = 'sp-track-row' + (isCur ? ' current' : '');

      const num = document.createElement('div');
      num.className = 'sp-track-num';
      num.textContent = isCur && playing ? '♪' : String(idx + 1);

      const meta = document.createElement('div');
      meta.className = 'sp-track-meta';
      const ttl = document.createElement('div');
      ttl.className = 'sp-track-title';
      ttl.textContent = track.title;
      const sub = document.createElement('div');
      sub.className = 'sp-track-sub';
      sub.textContent = `${displayTrackArtist(track)}${track.durationSec ? ' · ' + formatTime(track.durationSec) : ''}`;
      meta.append(ttl, sub);

      const ops = document.createElement('div');
      ops.className = 'sp-track-ops';
      ops.onclick = e => e.stopPropagation();

      if (curPl) {
        const at = curPl.trackIds.indexOf(track.id);
        const move = (dir) => {
          const ids = [...curPl.trackIds];
          const to = at + dir;
          if (at < 0 || to < 0 || to >= ids.length) return;
          [ids[at], ids[to]] = [ids[to], ids[at]];
          sharedCore.updatePlaylist({ id: curPl.id, trackIds: ids }).catch(e => alert(e.message));
        };
        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'sp-music-btn subtle sp-move-btn';
        upBtn.textContent = '↑';
        upBtn.title = tr('在歌单里上移一位');
        upBtn.disabled = at <= 0;
        upBtn.onclick = () => move(-1);
        const downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'sp-music-btn subtle sp-move-btn';
        downBtn.textContent = '↓';
        downBtn.title = tr('在歌单里下移一位');
        downBtn.disabled = at < 0 || at >= curPl.trackIds.length - 1;
        downBtn.onclick = () => move(1);

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'sp-music-btn subtle';
        rmBtn.textContent = tr('移出歌单');
        rmBtn.title = tr('只把这首歌从这个歌单里去掉，文件仍在本地');
        rmBtn.onclick = () => sharedCore.updatePlaylist({ id: curPl.id, removeTrackId: track.id });
        ops.append(upBtn, downBtn, rmBtn);
      }

      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'sp-music-btn subtle sp-track-more-btn';
      more.textContent = '…';
      more.title = moreActionsLabel;
      more.setAttribute('aria-label', more.title);
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-controls', 'spm-row-menu');
      const isOpen = rowMenuState?.trackId === track.id;
      more.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) rowMenuState.trigger = more;
      more.onclick = e => {
        e.stopPropagation();
        const wasOpen = rowMenuState?.trackId === track.id;
        closeRowMenu();
        if (wasOpen) return;
        closeQueueMenu();
        closeFooterPickers();
        // Closing a footer picker may have repainted the rows.
        const trigger = trackListEl.contains(more) ? more : rowTriggers.get(track.id);
        rowMenuState = {
          trackId: track.id, viewPlaylistId: viewPlId, trigger,
          listScrollTop: trackListEl.scrollTop, selectingPlaylist: false,
        };
        trigger?.setAttribute('aria-expanded', 'true');
        renderRowMenu();
        overlayEl.querySelector('#spm-row-menu').querySelector('button')?.focus();
      };
      ops.append(more);
      rowTriggers.set(track.id, more);

      row.append(num, meta, ops);
      row.onclick = () => {
        closeRowMenu();
        sharedCore.resetQueuePlayback();
        const speakerId = uiState.speakerContext?.id;
        if (sharedCore.getCurrentTrack()?.id === track.id &&
            (sharedCore.playerState.activePlaylistId || '__all__') === viewPlId) {
          return sharedCore.togglePlay({ speakerId });
        }
        return sharedCore.playTrack(track.id, { playlistId: viewPlId, speakerId });
      };
      trackListEl.appendChild(row);
    });
    if (!trackListEl.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'sp-track-empty';
      empty.setAttribute('role', 'status');
      empty.textContent = tr('当前歌单没有匹配的歌曲');
      trackListEl.appendChild(empty);
    }
    trackListEl.scrollTop = scrollTop;
    if (rowMenuState) rowMenuState.listScrollTop = trackListEl.scrollTop;
  }

  function syncHeaderButtons() {
    const playing = sharedCore.isPlaying();
    const cur = sharedCore.getCurrentTrack();
    for (const btn of document.querySelectorAll('[data-open-music-player]')) {
      btn.classList.toggle('is-playing', playing);
      const eq = btn.querySelector('.music-eq-mini');
      if (eq) eq.hidden = !playing;
      if (cur && playing) {
        btn.title = tr('正在播放：{title}（点击打开音乐播放器）', { title: cur.title });
      } else {
        btn.title = tr('打开星港音乐播放器（管理本地歌曲、歌单与小星球音响）');
      }
    }
  }

  async function openPlayer({ speakerId = null, speakerLabel = '', onClose = null } = {}) {
    await sharedCore.init();
    // Opening the player always re-reads the library folder, so files added outside StarPort show up.
    await sharedCore.rescanLibrary().catch(() => {});
    ensureModalDOM();
    closeRowMenu();
    closeQueueMenu();
    closeAutoPlayDialog(false);
    uiState.open = true;
    uiState.speakerContext = speakerId ? { id: speakerId, label: speakerLabel || '星韵留声音响' } : null;
    uiState.onCloseCallback = typeof onClose === 'function' ? onClose : null;
    const spkCfg = speakerId ? sharedCore.speakerBindings?.[speakerId] : null;
    uiState.viewPlaylistId = spkCfg?.playlistId || sharedCore.playerState.activePlaylistId || '__all__';
    overlayEl.querySelector('#spm-track-search').value = '';
    setCreatingPlaylist(false);
    uiState.showAddPicker = false;
    uiState.showAutoPlayModes = false;
    uiState.showTrackPlaylistPicker = false;
    uiState.renamingPlaylist = false;
    lastStructureSig = '';
    overlayEl.hidden = false;
    renderModal();
  }

  function closePlayer() {
    if (!overlayEl || overlayEl.hidden) return;
    closeRowMenu();
    closeQueueMenu();
    clearTimeout(feedbackTimer);
    overlayEl.querySelector('#spm-feedback').textContent = '';
    closeAutoPlayDialog(false);
    overlayEl.hidden = true;
    uiState.open = false;
    uiState.showAutoPlayModes = false;
    uiState.showTrackPlaylistPicker = false;
    const cb = uiState.onCloseCallback;
    uiState.onCloseCallback = null;
    if (cb) cb();
  }

  function closePlaylistPicker(picker, { restoreFocus = false } = {}) {
    if (picker === 'track') uiState.showTrackPlaylistPicker = false;
    else uiState.showAutoPlayModes = false;
    renderModal();
    if (restoreFocus) overlayEl.querySelector(picker === 'track' ? '#spm-track-pl-trigger' : '#spm-autoplay-mode-trigger').focus();
  }

  function currentMenu() {
    if (rowMenuState) return 'row';
    if (queueOpen) return 'queue';
    if (uiState.showTrackPlaylistPicker) return 'track';
    if (uiState.showAutoPlayModes) return 'autoplay-mode';
    return null;
  }

  document.addEventListener('click', e => {
    const picker = currentMenu();
    if (!picker) return;
    const menuId = picker === 'track' ? 'track-pl' : picker;
    const menu = overlayEl.querySelector(`#spm-${menuId}-menu`);
    // A menu action can replace its button synchronously before the event reaches document.
    if (menu.contains(e.target) || e.composedPath?.().includes(menu)) return;
    const trigger = picker === 'row' ? rowMenuState.trigger : overlayEl.querySelector(`#spm-${menuId}-trigger`);
    if (trigger?.contains(e.target) || e.composedPath?.().includes(trigger)) return;
    if (picker === 'row') closeRowMenu();
    else if (picker === 'queue') closeQueueMenu();
    else closePlaylistPicker(picker);
  });

  window.addEventListener('keydown', e => {
    if (e.key === 'Tab' && autoPlayDraft) {
      const controls = [...overlayEl.querySelector('#spm-autoplay-dialog')
        .querySelectorAll('button:not(:disabled), input:not(:disabled)')];
      const edge = e.shiftKey ? controls[0] : controls.at(-1);
      if (document.activeElement === edge || !controls.includes(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }
    }
    if (e.key === 'Escape' && uiState.open && overlayEl && !overlayEl.hidden) {
      if (document.querySelector('dialog:modal')) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (autoPlayDraft) closeAutoPlayDialog();
      else if (rowMenuState) closeRowMenu(true);
      else if (queueOpen) closeQueueMenu(true);
      else if (uiState.showTrackPlaylistPicker) closePlaylistPicker('track', { restoreFocus: true });
      else if (uiState.showAutoPlayModes) closePlaylistPicker('autoplay-mode', { restoreFocus: true });
      else closePlayer();
    }
  }, true);

  function bindPageTriggers() {
    for (const btn of document.querySelectorAll('[data-open-music-player]')) {
      if (btn.dataset.musicBound) continue;
      btn.dataset.musicBound = '1';
      btn.addEventListener('click', () => openPlayer());
    }
    syncHeaderButtons();
  }

  const unsubscribePlayer = sharedCore.subscribe(renderModal);
  if (isChildWorldFrame) window.addEventListener('pagehide', event => {
    if (!event.persisted) unsubscribePlayer();
  });
  window.addEventListener('starport-language-changed', () => { localizePlayer(); renderModal(); });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bindPageTriggers();
      if (!isWorldPage) sharedCore.init();
    });
  } else {
    bindPageTriggers();
    if (!isWorldPage) sharedCore.init();
  }

  globalThis.StarportMusic = {
    _core: sharedCore,
    open: openPlayer,
    close: closePlayer,
    isOpen: () => !!(uiState.open && overlayEl && !overlayEl.hidden),
    isPlaying: () => sharedCore.isPlaying(),
    currentTrack: () => sharedCore.getCurrentTrack(),
    getCurrentTrack: () => sharedCore.getCurrentTrack(),
    getState: () => sharedCore,
    setSpatialGain: g => sharedCore.setSpatialGain(g),
    refreshWorldMix: () => sharedCore.refreshWorldMix?.(),
    acquireExclusivePlayback: options => sharedCore.acquireExclusivePlayback(options),
    ensureWorldAutoPlay: opts => sharedCore.ensureWorldAutoPlay({ ...opts, unlockWindow: window }),
    quickWorldPlayback: opts => sharedCore.quickWorldPlayback(opts),
    togglePlay: opts => sharedCore.togglePlay(opts),
  };
})();
