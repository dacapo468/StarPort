const SETTING_KEY = 'plugins.focus-timer.state';
export const DEFAULT_DURATION_MS = 25 * 60 * 1000;
export const MIN_DURATION_MS = 1000;
export const MAX_DURATION_MS = 12 * 60 * 60 * 1000;
export const RING_AUTO_STOP_MS = 5 * 60 * 1000;
export const FOCUS_SOUND_IDS = Object.freeze(['celesta', 'musicbox', 'twinbell', 'windchime', 'singingbowl']);
export const DEFAULT_SOUND_ID = 'celesta';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function clampDuration(raw) {
  const value = Math.round(Number(raw));
  if (!Number.isFinite(value) || value < MIN_DURATION_MS || value > MAX_DURATION_MS) {
    throw fail('专注时长应在 1 秒到 12 小时之间');
  }
  return value;
}

function parseSoundId(raw, fallback = DEFAULT_SOUND_ID) {
  if (raw === undefined) return fallback;
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!FOCUS_SOUND_IDS.includes(id)) throw fail('不支持的专注钟铃声');
  return id;
}

function parseDurationInput(input = {}) {
  if (input.durationMs !== undefined) return clampDuration(input.durationMs);
  if (input.hours !== undefined || (input.minutes !== undefined && input.seconds !== undefined)) {
    const h = Number(input.hours ?? 0);
    const m = Number(input.minutes ?? 0);
    const s = Number(input.seconds ?? 0);
    if (![h, m, s].every(Number.isFinite) || h < 0 || m < 0 || s < 0) {
      throw fail('专注时长应在 1 秒到 12 小时之间');
    }
    return clampDuration(Math.round((h * 3600 + m * 60 + s) * 1000));
  }
  if (input.minutes !== undefined) return clampDuration(Number(input.minutes) * 60 * 1000);
  if (input.seconds !== undefined) return clampDuration(Number(input.seconds) * 1000);
  return undefined;
}

function normalizeStored(raw) {
  const baseDuration = Number.isFinite(raw?.durationMs) && raw.durationMs >= MIN_DURATION_MS && raw.durationMs <= MAX_DURATION_MS
    ? Math.round(raw.durationMs)
    : DEFAULT_DURATION_MS;
  const soundId = FOCUS_SOUND_IDS.includes(raw?.soundId) ? raw.soundId : DEFAULT_SOUND_ID;
  const status = ['idle', 'running', 'paused', 'ringing'].includes(raw?.status) ? raw.status : 'idle';
  const revision = Number.isInteger(raw?.revision) && raw.revision >= 0 ? raw.revision : 0;
  if (status === 'running' && Number.isFinite(raw?.endsAt)) {
    return {
      status: 'running',
      durationMs: baseDuration,
      remainingMs: Math.max(0, Math.round(raw.endsAt - (Number.isFinite(raw.startedAt) ? raw.startedAt : raw.endsAt - baseDuration))),
      startedAt: Number.isFinite(raw.startedAt) ? Math.round(raw.startedAt) : null,
      endsAt: Math.round(raw.endsAt),
      ringingAt: null,
      soundId,
      revision,
    };
  }
  if (status === 'paused' && Number.isFinite(raw?.remainingMs) && raw.remainingMs > 0) {
    return {
      status: 'paused',
      durationMs: baseDuration,
      remainingMs: Math.min(baseDuration, Math.max(MIN_DURATION_MS, Math.round(raw.remainingMs))),
      startedAt: null,
      endsAt: null,
      ringingAt: null,
      soundId,
      revision,
    };
  }
  if (status === 'ringing' && Number.isFinite(raw?.ringingAt)) {
    return {
      status: 'ringing',
      durationMs: baseDuration,
      remainingMs: 0,
      startedAt: null,
      endsAt: null,
      ringingAt: Math.round(raw.ringingAt),
      soundId,
      revision,
    };
  }
  return {
    status: 'idle',
    durationMs: baseDuration,
    remainingMs: baseDuration,
    startedAt: null,
    endsAt: null,
    ringingAt: null,
    soundId,
    revision,
  };
}

export class FocusTimerService {
  constructor({ store, onChange = () => {}, now = Date.now, muteAlerts = process.env.STARPORT_MUTE_ALERTS === '1' } = {}) {
    this.store = store;
    this.onChange = onChange;
    this.now = now;
    this.muteAlerts = Boolean(muteAlerts);
    this.closed = false;
    this.timer = null;
    this.state = normalizeStored(this.store?.setting?.(SETTING_KEY, null));
    this.reconcile(this.now(), { emit: false });
    this.arm();
  }

  persist() {
    this.store?.setSetting?.(SETTING_KEY, this.state);
  }

  clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  arm() {
    this.clearTimer();
    if (this.closed) return;
    const current = this.now();
    let delayMs = null;
    if (this.state.status === 'running' && Number.isFinite(this.state.endsAt)) {
      delayMs = Math.max(0, this.state.endsAt - current);
    } else if (this.state.status === 'ringing' && Number.isFinite(this.state.ringingAt)) {
      delayMs = Math.max(0, this.state.ringingAt + RING_AUTO_STOP_MS - current);
    }
    if (delayMs === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.closed) return;
      this.reconcile(this.now(), { emit: true });
      this.arm();
    }, delayMs);
    this.timer.unref?.();
  }

  reconcile(at = this.now(), { emit = true } = {}) {
    let changed = false;
    if (this.state.status === 'running' && Number.isFinite(this.state.endsAt) && at >= this.state.endsAt) {
      const ringingAt = this.state.endsAt;
      if (at >= ringingAt + RING_AUTO_STOP_MS) {
        this.state = {
          ...this.state,
          status: 'idle',
          remainingMs: this.state.durationMs,
          startedAt: null,
          endsAt: null,
          ringingAt: null,
          revision: this.state.revision + 1,
        };
      } else {
        this.state = {
          ...this.state,
          status: 'ringing',
          remainingMs: 0,
          startedAt: null,
          endsAt: null,
          ringingAt,
          revision: this.state.revision + 1,
        };
      }
      changed = true;
    } else if (this.state.status === 'ringing' && Number.isFinite(this.state.ringingAt) &&
               at >= this.state.ringingAt + RING_AUTO_STOP_MS) {
      this.state = {
        ...this.state,
        status: 'idle',
        remainingMs: this.state.durationMs,
        startedAt: null,
        endsAt: null,
        ringingAt: null,
        revision: this.state.revision + 1,
      };
      changed = true;
    }
    if (changed) {
      this.persist();
      if (emit && !this.closed) this.onChange(this.snapshot(at));
    }
    return changed;
  }

  snapshot(at = this.now()) {
    const state = this.state.status === 'running' && Number.isFinite(this.state.endsAt)
      ? { ...this.state, remainingMs: Math.max(0, this.state.endsAt - at) }
      : { ...this.state };
    return {
      state,
      serverNow: at,
      muteAlerts: this.muteAlerts,
    };
  }

  view() {
    const at = this.now();
    this.reconcile(at, { emit: true });
    this.arm();
    return this.snapshot(at);
  }

  act(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('专注钟指令格式无效');
    const at = this.now();
    this.reconcile(at, { emit: false });
    const action = typeof input.action === 'string' ? input.action.trim() : '';
    const customDuration = parseDurationInput(input);
    const soundId = parseSoundId(input.soundId, this.state.soundId || DEFAULT_SOUND_ID);
    let next = null;

    if (action === 'start') {
      const durationMs = customDuration ?? this.state.durationMs;
      const runMs = customDuration !== undefined
        ? durationMs
        : (this.state.status === 'paused' && this.state.remainingMs > 0 ? this.state.remainingMs : durationMs);
      next = {
        status: 'running',
        durationMs,
        remainingMs: runMs,
        startedAt: at,
        endsAt: at + runMs,
        ringingAt: null,
        soundId,
        revision: this.state.revision + 1,
      };
    } else if (action === 'pause') {
      if (this.state.status === 'running' && Number.isFinite(this.state.endsAt)) {
        const remainingMs = Math.max(MIN_DURATION_MS, this.state.endsAt - at);
        next = {
          ...this.state,
          status: 'paused',
          remainingMs,
          startedAt: null,
          endsAt: null,
          ringingAt: null,
          soundId,
          revision: this.state.revision + 1,
        };
      }
    } else if (['dismiss', 'stop', 'reset'].includes(action)) {
      const durationMs = customDuration ?? this.state.durationMs;
      if (this.state.status !== 'idle' || durationMs !== this.state.durationMs ||
          this.state.remainingMs !== durationMs || soundId !== this.state.soundId) {
        next = {
          status: 'idle',
          durationMs,
          remainingMs: durationMs,
          startedAt: null,
          endsAt: null,
          ringingAt: null,
          soundId,
          revision: this.state.revision + 1,
        };
      }
    } else if (action === 'preset') {
      if (customDuration === undefined) throw fail('请提供专注时长');
      if (this.state.durationMs !== customDuration || this.state.status !== 'idle' ||
          this.state.remainingMs !== customDuration || soundId !== this.state.soundId) {
        next = {
          status: 'idle',
          durationMs: customDuration,
          remainingMs: customDuration,
          startedAt: null,
          endsAt: null,
          ringingAt: null,
          soundId,
          revision: this.state.revision + 1,
        };
      }
    } else if (action === 'sound') {
      if (input.soundId === undefined) throw fail('请选择专注钟铃声');
      if (soundId !== this.state.soundId) {
        next = {
          ...this.state,
          soundId,
          revision: this.state.revision + 1,
        };
      }
    } else {
      throw fail('不支持的专注钟操作');
    }

    if (next) {
      this.state = next;
      this.persist();
      this.arm();
      const snap = this.snapshot(at);
      if (!this.closed) this.onChange(snap);
      return snap;
    }
    this.arm();
    return this.snapshot(at);
  }

  close() {
    this.closed = true;
    this.clearTimer();
  }
}
