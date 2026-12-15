import { deskClockWorldPoint, renderDeskClockOrnament } from './clock-ornament.js';

const CHANNEL_NAME = 'starport-focus-timer';
const LOCK_NAME = 'starport-focus-timer-chime';
const STORAGE_PULSE_KEY = 'starport-focus-timer-pulse';
const PRESETS = [
  { minutes: 15, label: '15m' },
  { minutes: 25, label: '25m' },
  { minutes: 45, label: '45m' },
  { minutes: 60, label: '1h' },
];
export const SOUND_OPTIONS = Object.freeze([
  { id: 'celesta', label: '星琴', title: '星琴轻铃' },
  { id: 'musicbox', label: '八音盒', title: '八音盒' },
  { id: 'twinbell', label: '双铃', title: '复古双铃' },
  { id: 'windchime', label: '风铃', title: '海风风铃' },
  { id: 'singingbowl', label: '颂钵', title: '颂钵余韵' },
]);
const MAX_DURATION_SECONDS = 12 * 3600;
const MAX_CHIME_PULSES = 10;
const CHIME_INTERVAL_MS = 3200;
const ELECTION_SETTLE_MS = 80;

const STYLES = `
.sp-focus-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.sp-focus-timer-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.sp-focus-icon {
  flex-shrink: 0;
}
.sp-focus-timer-btn.has-readout {
  width: auto;
  min-width: 32px;
  padding-inline: 10px;
}
.world-pill.sp-focus-timer-btn.has-readout {
  width: auto;
  padding-inline: 11px;
}
.sp-focus-timer-time {
  font-family: var(--mono);
  font-variant-ligatures: none;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: -0.01em;
}
.sp-focus-timer-btn.is-running {
  color: var(--ink);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.sp-focus-timer-btn.is-paused {
  color: var(--muted);
}
.sp-focus-timer-btn.is-ringing {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 18%, var(--surface-control));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent);
  animation: sp-focus-pulse 1.6s ease-in-out infinite;
}
.sp-focus-timer-btn.is-ringing .sp-focus-icon {
  transform-origin: 50% 22%;
  animation: sp-focus-bell 0.9s ease-in-out infinite;
}
.sp-focus-notes {
  position: absolute;
  inset: 4px -10px auto;
  height: 28px;
  pointer-events: none;
  overflow: visible;
}
.sp-focus-note {
  position: absolute;
  width: 12px;
  height: 12px;
  color: var(--accent);
  opacity: 0;
}
.sp-focus-timer-btn.is-ringing .sp-focus-note-1 {
  left: -4px;
  animation: sp-focus-note-left 2.0s ease-out infinite;
}
.sp-focus-timer-btn.is-ringing .sp-focus-note-2 {
  right: -2px;
  animation: sp-focus-note-right 2.0s ease-out 0.95s infinite;
}
@keyframes sp-focus-pulse {
  0%, 100% { background: color-mix(in srgb, var(--accent) 15%, var(--surface-control)); }
  50% { background: color-mix(in srgb, var(--accent) 28%, var(--surface-control)); }
}
@keyframes sp-focus-bell {
  0%, 100% { transform: rotate(0deg); }
  20% { transform: rotate(11deg); }
  40% { transform: rotate(-10deg); }
  60% { transform: rotate(6deg); }
  80% { transform: rotate(-4deg); }
}
@keyframes sp-focus-note-left {
  0% { opacity: 0; transform: translate(4px, 4px) scale(0.8); }
  25% { opacity: 0.95; }
  100% { opacity: 0; transform: translate(-10px, 18px) scale(1.05); }
}
@keyframes sp-focus-note-right {
  0% { opacity: 0; transform: translate(-2px, 4px) scale(0.8); }
  25% { opacity: 0.95; }
  100% { opacity: 0; transform: translate(9px, 18px) scale(1.05); }
}
@media (prefers-reduced-motion: reduce) {
  .sp-focus-timer-btn.is-ringing,
  .sp-focus-timer-btn.is-ringing .sp-focus-icon,
  .sp-focus-timer-btn.is-ringing .sp-focus-note-1,
  .sp-focus-timer-btn.is-ringing .sp-focus-note-2 {
    animation: none;
  }
}
.sp-focus-popover {
  position: fixed;
  z-index: 1200;
  width: 262px;
  padding: 13px;
  border-radius: var(--radius-md);
  background: var(--surface-popover);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--shadow-popover);
  color: var(--ink);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sp-focus-popover[hidden] {
  display: none;
}
.sp-focus-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.sp-focus-title {
  font-weight: 600;
  color: var(--ink);
}
.sp-focus-status {
  color: var(--muted);
  font-size: 11px;
}
.sp-focus-popover.is-ringing .sp-focus-status {
  color: var(--accent);
  font-weight: 500;
}
.sp-focus-time-editor {
  display: inline-flex;
  align-items: baseline;
  align-self: flex-start;
  gap: 1px;
  padding: 2px 4px;
  margin-left: -4px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  font-family: var(--mono);
  font-variant-ligatures: none;
  font-variant-numeric: tabular-nums;
  font-size: 26px;
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--ink);
  transition: border-color 0.14s ease, background 0.14s ease;
}
.sp-focus-time-editor.is-editable:hover {
  background: var(--surface-hover);
  border-color: var(--border-hairline);
}
.sp-focus-time-editor:focus-within {
  background: var(--surface-control);
  border-color: var(--border-focus);
}
.sp-focus-time-seg {
  width: 2.1ch;
  min-block-size: 0;
  border: 0;
  box-shadow: none;
  padding: 0;
  margin: 0;
  background: transparent;
  color: inherit;
  font-family: var(--mono);
  font-variant-ligatures: none;
  font-variant-numeric: tabular-nums;
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
  letter-spacing: inherit;
  text-align: center;
  outline: none;
  border-radius: var(--radius-xs);
}
.sp-focus-time-editor.is-editable .sp-focus-time-seg {
  cursor: text;
}
.sp-focus-time-seg[readonly] {
  cursor: default;
}
.sp-focus-time-seg:focus {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
}
.sp-focus-time-colon {
  color: var(--muted);
  user-select: none;
  padding-inline: 1px;
}
.sp-focus-track {
  height: 2px;
  width: 100%;
  border-radius: var(--radius-pill);
  background: var(--divider-subtle);
  overflow: hidden;
}
.sp-focus-fill {
  height: 100%;
  width: 0%;
  background: var(--accent);
  transition: width 0.22s linear;
}
.sp-focus-presets {
  display: flex;
  align-items: center;
  gap: 5px;
}
.sp-focus-preset {
  flex: 1 1 0;
  height: 27px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-hairline);
  background: var(--surface-control);
  color: var(--ink);
  font-family: var(--mono);
  font-variant-ligatures: none;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  cursor: pointer;
}
.sp-focus-preset:hover {
  background: var(--surface-hover);
}
.sp-focus-preset[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border-hairline));
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-control));
  color: var(--ink);
  font-weight: 600;
}
.sp-focus-sounds {
  display: flex;
  align-items: center;
  gap: 4px;
}
.sp-focus-sound-chip {
  flex: 1 1 0;
  min-width: 0;
  height: 25px;
  padding: 0 3px;
  border-radius: var(--radius-xs);
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.sp-focus-sound-chip:hover {
  color: var(--ink);
  background: var(--surface-hover);
}
.sp-focus-sound-chip[aria-pressed="true"] {
  color: var(--ink);
  font-weight: 500;
  background: color-mix(in srgb, var(--accent) 13%, var(--surface-control));
  border-color: color-mix(in srgb, var(--accent) 44%, var(--border-hairline));
}
.sp-focus-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sp-focus-actions .sp-btn {
  flex: 1 1 0;
  justify-content: center;
  height: 30px;
  font-size: 12.5px;
}
`;

const newInstanceId = () => globalThis.crypto?.randomUUID?.() ??
  `ft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function createClockIcon(strokeWidth) {
  const svg = svgEl('svg', {
    class: 'sp-focus-icon',
    viewBox: '0 0 24 24',
    width: '18',
    height: '18',
    fill: 'none',
    'aria-hidden': 'true',
  });
  const group = {
    stroke: 'currentColor',
    'stroke-width': String(strokeWidth),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  };
  svg.append(
    svgEl('path', { ...group, d: 'M10 2.75h4M12 2.75v2.1M17.8 6.2l1.2-1.2' }),
    svgEl('circle', { ...group, cx: '12', cy: '13', r: '7.75' }),
    svgEl('path', { ...group, d: 'M12 9.2v4.1l2.6 1.6' }),
  );
  return svg;
}

function createFloatingNotes() {
  const wrap = document.createElement('span');
  wrap.className = 'sp-focus-notes';
  wrap.setAttribute('aria-hidden', 'true');
  for (const index of [1, 2]) {
    const note = svgEl('svg', {
      class: `sp-focus-note sp-focus-note-${index}`,
      viewBox: '0 0 16 16',
      fill: 'none',
    });
    note.append(
      svgEl('path', {
        d: 'M6 12V4.2l6-1.4v7.6',
        stroke: 'currentColor',
        'stroke-width': '1.5',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
      svgEl('circle', { cx: '4.5', cy: '12', r: '1.8', fill: 'currentColor' }),
      svgEl('circle', { cx: '10.5', cy: '10.6', r: '1.8', fill: 'currentColor' }),
    );
    wrap.append(note);
  }
  return wrap;
}

export function splitHms(ms) {
  const totalSeconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return { hours, minutes, seconds, totalSeconds };
}

export function formatRemaining(ms, { alwaysHours = false } = {}) {
  const { hours, minutes, seconds } = splitHms(ms);
  const pad = value => String(value).padStart(2, '0');
  if (alwaysHours || hours > 0) return `${alwaysHours ? pad(hours) : hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

// 5 distinct, warm, non-annoying procedural Web Audio chimes
const CHIME_RECIPES = {
  // 1. 星琴轻铃 (Warm E5 -> B5 celesta bell)
  celesta: volume => [
    { freq: 659.25, offset: 0, duration: 0.74, peak: 0.13 * volume, partials: [[1, 1, 'sine'], [2, 0.22, 'triangle']] },
    { freq: 987.77, offset: 0.17, duration: 1.08, peak: 0.11 * volume, partials: [[1, 1, 'sine'], [2, 0.20, 'triangle']] },
  ],
  // 2. 八音盒 (Sparkling C5 -> E5 -> G5 -> C6 pentatonic music-box arpeggio)
  musicbox: volume => [
    { freq: 523.25, offset: 0.00, duration: 0.62, peak: 0.10 * volume, partials: [[1, 1, 'sine'], [3, 0.14, 'sine']] },
    { freq: 659.25, offset: 0.14, duration: 0.66, peak: 0.10 * volume, partials: [[1, 1, 'sine'], [3, 0.13, 'sine']] },
    { freq: 783.99, offset: 0.28, duration: 0.72, peak: 0.105 * volume, partials: [[1, 1, 'sine'], [3, 0.12, 'sine']] },
    { freq: 1046.50, offset: 0.43, duration: 1.05, peak: 0.11 * volume, partials: [[1, 1, 'sine'], [2, 0.16, 'triangle']] },
  ],
  // 3. 复古双铃 (Playful soft brass twin-bell 叮-铃-叮-铃-叮-铃 taps, warm & rounded)
  twinbell: volume => [0, 1, 2, 3, 4, 5].map(step => ({
    freq: step % 2 === 0 ? 783.99 : 932.33,
    offset: step * 0.075,
    duration: step === 5 ? 0.62 : 0.16,
    peak: (step === 5 ? 0.115 : 0.092) * volume,
    attack: 0.008,
    partials: [[1, 1, 'triangle'], [2.4, 0.14, 'sine']],
  })),
  // 4. 海风风铃 (Airy seaside glass wind-chime shimmer F#5 -> A5 -> C#6 -> E6)
  windchime: volume => [
    { freq: 739.99, offset: 0.00, duration: 1.10, peak: 0.088 * volume, partials: [[1, 1, 'sine'], [2, 0.15, 'sine']] },
    { freq: 880.00, offset: 0.18, duration: 1.15, peak: 0.088 * volume, partials: [[1, 1, 'sine'], [2, 0.14, 'sine']] },
    { freq: 1108.73, offset: 0.33, duration: 1.22, peak: 0.092 * volume, partials: [[1, 1, 'sine'], [2, 0.12, 'sine']] },
    { freq: 1318.51, offset: 0.52, duration: 1.38, peak: 0.085 * volume, partials: [[1, 1, 'sine'], [1.5, 0.10, 'sine']] },
  ],
  // 5. 颂钵余韵 (Deep meditative warm singing-bowl strike D4 + A4 + F#5)
  singingbowl: volume => [
    { freq: 293.66, offset: 0, duration: 2.15, peak: 0.135 * volume, attack: 0.045, partials: [[1, 1, 'sine'], [1.004, 0.45, 'sine']] },
    { freq: 440.00, offset: 0.01, duration: 1.85, peak: 0.072 * volume, attack: 0.04, partials: [[1, 1, 'sine']] },
    { freq: 739.99, offset: 0.015, duration: 1.45, peak: 0.045 * volume, attack: 0.03, partials: [[1, 1, 'sine']] },
  ],
};

function createChimeSynth() {
  let ctx = null;
  const activeNodes = new Set();

  function ensureContext() {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx || ctx.state === 'closed') ctx = new AudioCtx();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    return ctx;
  }

  function stopImmediate() {
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const entry of [...activeNodes]) {
      try {
        entry.gain.gain.cancelScheduledValues(now);
        entry.gain.gain.setValueAtTime(Math.max(0.0001, entry.gain.gain.value || 0.0001), now);
        entry.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.02);
        entry.osc.stop(now + 0.025);
      } catch {}
      activeNodes.delete(entry);
    }
  }

  function playChime(soundId = 'celesta', volume = 0.75) {
    const audio = ensureContext();
    if (!audio || volume <= 0) return false;
    stopImmediate();
    const now = audio.currentTime;
    const recipe = CHIME_RECIPES[soundId] || CHIME_RECIPES.celesta;
    const notes = recipe(volume);
    for (const note of notes) {
      const attack = note.attack ?? 0.018;
      for (const [harmonic, ratio, wave] of note.partials) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(note.freq * harmonic, now + note.offset);
        const peak = Math.max(0.0002, note.peak * ratio);
        gain.gain.setValueAtTime(0.0001, now + note.offset);
        gain.gain.linearRampToValueAtTime(peak, now + note.offset + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.offset + note.duration);
        osc.connect(gain);
        gain.connect(audio.destination);
        const entry = { osc, gain };
        activeNodes.add(entry);
        osc.onended = () => activeNodes.delete(entry);
        osc.start(now + note.offset);
        osc.stop(now + note.offset + note.duration + 0.035);
      }
    }
    return true;
  }

  function dispose() {
    stopImmediate();
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
    ctx = null;
  }

  return { unlock: ensureContext, playChime, stopImmediate, dispose };
}

export async function mount(container, host) {
  const isWorld = host.slot === 'world-toolbar';
  const instanceId = newInstanceId();
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  const synth = createChimeSynth();
  const tr = (text, values) => host.t(text, values);

  host.addStyle(STYLES);

  const anchor = document.createElement('span');
  anchor.className = 'sp-focus-anchor';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = isWorld
    ? 'world-pill world-stage1-btn world-icon-btn sp-focus-timer-btn'
    : 'icon-button sp-focus-timer-btn';
  button.dataset.focusTimerTrigger = isWorld ? 'world' : 'workbench';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');

  const icon = createClockIcon(isWorld ? 1.7 : 1.65);
  const timeBadge = document.createElement('span');
  timeBadge.className = 'sp-focus-timer-time';
  timeBadge.hidden = true;
  button.append(icon, timeBadge);
  if (isWorld) button.append(createFloatingNotes());

  const popover = document.createElement('div');
  popover.className = 'sp-focus-popover sp-panel sp-window-controls';
  popover.dataset.focusTimerPopover = isWorld ? 'world' : 'workbench';
  popover.setAttribute('role', 'dialog');
  popover.hidden = true;

  const head = document.createElement('div');
  head.className = 'sp-focus-head';
  const titleEl = document.createElement('span');
  titleEl.className = 'sp-focus-title';
  const statusEl = document.createElement('span');
  statusEl.className = 'sp-focus-status';
  head.append(titleEl, statusEl);

  // Direct click-to-type HH:MM:SS big readout at the top of the popover
  const timeEditor = document.createElement('div');
  timeEditor.className = 'sp-focus-time-editor is-editable';
  timeEditor.dataset.focusTimeEditor = 'true';

  function makeTimeSeg(part, maxVal) {
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.maxLength = 2;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.className = 'sp-focus-time-seg';
    input.dataset.focusTimeSeg = part;
    input.dataset.max = String(maxVal);
    input.value = '00';
    return input;
  }
  const makeColon = () => {
    const span = document.createElement('span');
    span.className = 'sp-focus-time-colon';
    span.textContent = ':';
    span.setAttribute('aria-hidden', 'true');
    return span;
  };

  const hoursSeg = makeTimeSeg('hours', 12);
  const minutesSeg = makeTimeSeg('minutes', 59);
  const secondsSeg = makeTimeSeg('seconds', 59);
  const timeSegs = [hoursSeg, minutesSeg, secondsSeg];
  timeEditor.append(hoursSeg, makeColon(), minutesSeg, makeColon(), secondsSeg);

  let editingTime = false;
  let typedDigits = '';

  function canEditTime() {
    return state.status === 'idle' || state.status === 'paused';
  }

  function commitEditedTime() {
    if (!canEditTime()) return;
    const h = Math.max(0, Math.min(12, parseInt(hoursSeg.value, 10) || 0));
    const m = Math.max(0, Math.min(999, parseInt(minutesSeg.value, 10) || 0));
    const s = Math.max(0, Math.min(999, parseInt(secondsSeg.value, 10) || 0));
    const totalSeconds = Math.max(1, Math.min(MAX_DURATION_SECONDS, h * 3600 + m * 60 + s));
    const nextMs = totalSeconds * 1000;
    if (nextMs !== state.durationMs || state.status === 'paused') {
      void sendAction({ action: 'preset', durationMs: nextMs });
    } else {
      render();
    }
  }

  for (let idx = 0; idx < timeSegs.length; idx++) {
    const seg = timeSegs[idx];
    seg.addEventListener('focus', () => {
      if (!canEditTime()) return;
      editingTime = true;
      typedDigits = '';
      queueMicrotask(() => { try { seg.select(); } catch {} });
    }, { signal });

    seg.addEventListener('click', event => {
      event.stopPropagation();
      if (!canEditTime()) return;
      try { seg.select(); } catch {}
    }, { signal });

    seg.addEventListener('input', () => {
      if (!canEditTime()) return;
      const digits = seg.value.replace(/\D+/g, '').slice(0, 2);
      seg.value = digits;
      typedDigits = digits;
      if (digits.length === 2 && idx < timeSegs.length - 1) {
        seg.value = digits.padStart(2, '0');
        timeSegs[idx + 1].focus();
        try { timeSegs[idx + 1].select(); } catch {}
      }
    }, { signal });

    seg.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        editingTime = false;
        render();
        setPopoverOpen(false, { restoreFocus: true });
        return;
      }
      if (!canEditTime()) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        editingTime = false;
        commitEditedTime();
        seg.blur();
        return;
      }
      if (event.key === ':' || (event.key === 'ArrowRight' && (seg.selectionStart ?? 2) >= seg.value.length)) {
        if (idx < timeSegs.length - 1) {
          event.preventDefault();
          seg.value = String(parseInt(seg.value, 10) || 0).padStart(2, '0');
          timeSegs[idx + 1].focus();
          try { timeSegs[idx + 1].select(); } catch {}
        }
        return;
      }
      if (event.key === 'ArrowLeft' && (seg.selectionStart ?? 0) === 0) {
        if (idx > 0) {
          event.preventDefault();
          seg.value = String(parseInt(seg.value, 10) || 0).padStart(2, '0');
          timeSegs[idx - 1].focus();
          try { timeSegs[idx - 1].select(); } catch {}
        }
        return;
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const max = Number(seg.dataset.max) || 59;
        const cur = parseInt(seg.value, 10) || 0;
        const delta = event.key === 'ArrowUp' ? 1 : -1;
        const nextVal = (cur + delta + (max + 1)) % (max + 1);
        seg.value = String(nextVal).padStart(2, '0');
        return;
      }
      if (event.key === 'Backspace' && seg.value === '' && idx > 0 && !typedDigits) {
        event.preventDefault();
        timeSegs[idx - 1].focus();
        try { timeSegs[idx - 1].select(); } catch {}
      }
    }, { signal });
  }

  timeEditor.addEventListener('focusout', event => {
    const nextTarget = event.relatedTarget;
    if (nextTarget && timeEditor.contains(nextTarget)) return;
    if (!editingTime) return;
    editingTime = false;
    commitEditedTime();
  }, { signal });

  const trackEl = document.createElement('div');
  trackEl.className = 'sp-focus-track';
  const fillEl = document.createElement('div');
  fillEl.className = 'sp-focus-fill';
  trackEl.append(fillEl);

  const presetsRow = document.createElement('div');
  presetsRow.className = 'sp-focus-presets';
  const presetButtons = PRESETS.map(({ minutes, label }) => {
    const presetBtn = document.createElement('button');
    presetBtn.type = 'button';
    presetBtn.className = 'sp-focus-preset';
    presetBtn.dataset.focusPreset = String(minutes);
    presetBtn.textContent = label;
    presetBtn.addEventListener('click', () => {
      synth.unlock();
      editingTime = false;
      void sendAction({ action: 'preset', minutes });
    }, { signal });
    presetsRow.append(presetBtn);
    return { minutes, button: presetBtn };
  });

  // 5 chime sound chips with instant one-tap preview
  const soundsRow = document.createElement('div');
  soundsRow.className = 'sp-focus-sounds';
  soundsRow.setAttribute('role', 'group');
  const soundButtons = SOUND_OPTIONS.map(option => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'sp-focus-sound-chip';
    chip.dataset.focusSound = option.id;
    chip.addEventListener('click', () => {
      synth.unlock();
      const { gain } = audioPriorityAndGain();
      if (!muteAlerts) synth.playChime(option.id, gain > 0 ? gain : 0.65);
      void sendAction({ action: 'sound', soundId: option.id });
    }, { signal });
    soundsRow.append(chip);
    return { ...option, button: chip };
  });

  const actionsRow = document.createElement('div');
  actionsRow.className = 'sp-focus-actions';
  const primaryBtn = document.createElement('button');
  primaryBtn.type = 'button';
  primaryBtn.className = 'sp-btn primary-button';
  primaryBtn.dataset.focusPrimary = 'true';
  const secondaryBtn = document.createElement('button');
  secondaryBtn.type = 'button';
  secondaryBtn.className = 'sp-btn sp-btn-ghost';
  secondaryBtn.dataset.focusReset = 'true';
  actionsRow.append(primaryBtn, secondaryBtn);

  popover.append(head, timeEditor, trackEl, presetsRow, soundsRow, actionsRow);
  anchor.append(button);
  document.body.append(popover);
  container.append(anchor);

  let state = {
    status: 'idle',
    durationMs: 25 * 60 * 1000,
    remainingMs: 25 * 60 * 1000,
    startedAt: null,
    endsAt: null,
    ringingAt: null,
    soundId: 'celesta',
    revision: -1,
  };
  let serverOffsetMs = 0;
  let muteAlerts = false;
  let tickTimer = null;
  let open = false;
  let popoverAnchorRect = null;
  let remindedRevision = -1;
  let clearCompanionBubble = null;
  let ornamentHandle = null;
  let unlistenWorld = null;

  const peerClaims = new Map();
  let chimeSession = null;

  const getWorldBridge = () => host.getWorld?.() || globalThis.StarportWorldPluginHost || null;

  function audioPriorityAndGain() {
    if (muteAlerts) return { priority: 0, gain: 0 };
    if (isWorld) {
      const world = getWorldBridge();
      const audio = world?.getAudioState?.();
      if (audio) {
        if (audio.muted || audio.hidden || audio.gain <= 0) return { priority: 0, gain: 0 };
        if (audio.focused) return { priority: 400, gain: audio.gain };
        if (audio.visible) return { priority: 260, gain: audio.gain };
        return { priority: 100, gain: audio.gain * 0.72 };
      }
      if (document.hidden) return { priority: 100, gain: 0.6 };
      return { priority: document.hasFocus() ? 400 : 260, gain: 0.75 };
    }
    const dnd = document.getElementById('notify-toggle')?.getAttribute('aria-pressed') === 'true';
    if (dnd) return { priority: 0, gain: 0 };
    const fullPlanetVisible = document.querySelector('.app-shell')?.classList.contains('world-full') &&
      globalThis.StarportWorldDock?.isEmbedVisible?.() === true;
    if (fullPlanetVisible) return { priority: 120, gain: 0.7 };
    if (!document.hidden && document.hasFocus()) return { priority: 390, gain: 0.78 };
    if (!document.hidden) return { priority: 240, gain: 0.75 };
    return { priority: 100, gain: 0.65 };
  }

  function winsPeerElection(revision, myPriority) {
    if (myPriority <= 0) return false;
    const cutoff = Date.now() - CHIME_INTERVAL_MS * 2;
    for (const [peerId, claim] of peerClaims) {
      if (claim.at < cutoff) {
        peerClaims.delete(peerId);
        continue;
      }
      if (claim.revision !== revision || claim.priority <= 0) continue;
      if (claim.priority > myPriority || (claim.priority === myPriority && peerId > instanceId)) {
        return false;
      }
    }
    return true;
  }

  function stopChimeSession() {
    if (!chimeSession) return;
    const prev = chimeSession;
    chimeSession = null;
    prev.stopped = true;
    clearTimeout(prev.electTimer);
    clearInterval(prev.pulseTimer);
    prev.releaseLock?.();
    synth.stopImmediate();
    if (channel) {
      try { channel.postMessage({ type: 'claim', id: instanceId, revision: prev.revision, priority: 0 }); } catch {}
    }
  }

  function startOrSyncChime() {
    if (state.status !== 'ringing') {
      stopChimeSession();
      return;
    }
    const { revision } = state;
    const { priority, gain } = audioPriorityAndGain();
    if (channel) {
      try { channel.postMessage({ type: 'claim', id: instanceId, revision, priority }); } catch {}
    }
    if (priority <= 0) {
      if (chimeSession) stopChimeSession();
      return;
    }
    if (chimeSession && chimeSession.revision === revision) {
      chimeSession.priority = priority;
      chimeSession.gain = gain;
      if (!winsPeerElection(revision, priority)) stopChimeSession();
      return;
    }
    stopChimeSession();
    const session = chimeSession = {
      revision,
      priority,
      gain,
      pulses: 0,
      stopped: false,
      electTimer: null,
      pulseTimer: null,
      releaseLock: null,
    };

    const runOwnedLoop = () => {
      if (session.stopped || chimeSession !== session || state.status !== 'ringing') {
        session.releaseLock?.();
        return;
      }
      const fire = () => {
        if (session.stopped || chimeSession !== session || state.status !== 'ringing') {
          stopChimeSession();
          return;
        }
        const current = audioPriorityAndGain();
        session.priority = current.priority;
        session.gain = current.gain;
        if (channel) {
          try { channel.postMessage({ type: 'claim', id: instanceId, revision, priority: current.priority }); } catch {}
        }
        if (!winsPeerElection(revision, current.priority) || session.pulses >= MAX_CHIME_PULSES) {
          stopChimeSession();
          return;
        }
        session.pulses++;
        synth.playChime(state.soundId || 'celesta', current.gain);
      };
      fire();
      if (!session.stopped && chimeSession === session) {
        session.pulseTimer = setInterval(fire, CHIME_INTERVAL_MS);
      }
    };

    session.electTimer = setTimeout(() => {
      if (session.stopped || chimeSession !== session || state.status !== 'ringing') return;
      const latest = audioPriorityAndGain();
      if (!winsPeerElection(revision, latest.priority)) return;
      if (navigator.locks?.request) {
        void navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async lock => {
          if (!lock || session.stopped || chimeSession !== session || state.status !== 'ringing') return;
          await new Promise(resolve => {
            session.releaseLock = resolve;
            runOwnedLoop();
          });
        }).catch(() => {});
      } else {
        runOwnedLoop();
      }
    }, ELECTION_SETTLE_MS);
  }

  function triggerWorldReminder() {
    if (!isWorld) return;
    if (state.status !== 'ringing') {
      clearCompanionBubble?.();
      clearCompanionBubble = null;
      return;
    }
    if (remindedRevision === state.revision) return;
    const world = getWorldBridge();
    if (!world?.notifyCompanion) return;
    const cleanup = world.notifyCompanion({
      text: tr('到点啦，起来伸个懒腰吧～'),
      duration: 4.0,
      tone: 'soft',
    });
    if (cleanup) {
      remindedRevision = state.revision;
      clearCompanionBubble?.();
      clearCompanionBubble = typeof cleanup === 'function' ? cleanup : null;
    }
  }

  function currentRemainingMs() {
    if (state.status === 'ringing') return 0;
    if (state.status === 'running' && Number.isFinite(state.endsAt)) {
      return Math.max(0, state.endsAt - (Date.now() + serverOffsetMs));
    }
    return Math.max(0, state.remainingMs ?? state.durationMs);
  }

  function positionPopover() {
    if (!open || popover.hidden) return;
    const width = 262;
    const approxHeight = 232;
    if (popoverAnchorRect) {
      const cx = (popoverAnchorRect.left + popoverAnchorRect.right) / 2;
      const left = Math.max(10, Math.min(window.innerWidth - width - 10, cx - width / 2));
      const preferAbove = popoverAnchorRect.top - approxHeight - 10;
      const top = preferAbove >= 10
        ? preferAbove
        : Math.min(window.innerHeight - approxHeight - 10, popoverAnchorRect.bottom + 8);
      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(Math.max(8, top))}px`;
      return;
    }
    const rect = button.getBoundingClientRect();
    const left = Math.max(10, Math.min(window.innerWidth - width - 10, rect.right - width));
    const top = Math.min(window.innerHeight - approxHeight - 10, rect.bottom + 8);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(Math.max(8, top))}px`;
  }

  function setPopoverOpen(next, { restoreFocus = false, anchorRect = null } = {}) {
    if (!next) {
      if (editingTime) {
        editingTime = false;
        commitEditedTime();
      }
      popoverAnchorRect = null;
    } else {
      popoverAnchorRect = anchorRect;
    }
    if (open === next) {
      if (open) positionPopover();
      return;
    }
    open = next;
    popover.hidden = !open;
    button.setAttribute('aria-expanded', String(open && !popoverAnchorRect));
    if (open) {
      render();
      positionPopover();
    } else if (restoreFocus) {
      button.focus({ preventScroll: true });
    }
  }

  function scheduleTick() {
    clearTimeout(tickTimer);
    tickTimer = null;
    if (state.status !== 'running' || !Number.isFinite(state.endsAt)) return;
    const remaining = currentRemainingMs();
    if (remaining <= 0) {
      applySnapshot({
        state: {
          ...state,
          status: 'ringing',
          remainingMs: 0,
          endsAt: null,
          ringingAt: state.endsAt,
          revision: state.revision + 1,
        },
      }, { localTransition: true });
      void refreshFromServer();
      return;
    }
    const nextBoundary = (remaining % 250) || 250;
    tickTimer = setTimeout(() => {
      render();
      scheduleTick();
    }, Math.min(250, Math.max(30, nextBoundary)));
  }

  function render() {
    const remaining = currentRemainingMs();
    const compact = formatRemaining(remaining, { alwaysHours: false });
    const hms = splitHms(remaining);
    const pad = value => String(value).padStart(2, '0');
    const active = state.status !== 'idle';
    const editable = canEditTime();

    button.classList.toggle('has-readout', active);
    if (isWorld) button.classList.toggle('world-icon-btn', !active);
    button.classList.toggle('is-running', state.status === 'running');
    button.classList.toggle('is-paused', state.status === 'paused');
    button.classList.toggle('is-ringing', state.status === 'ringing');
    popover.classList.toggle('is-ringing', state.status === 'ringing');

    timeBadge.hidden = !active;
    if (active) timeBadge.textContent = compact;

    const buttonLabel = state.status === 'ringing'
      ? tr('专注到点 · 点击关闭响铃')
      : state.status === 'running'
        ? tr('专注钟 · 剩余 {time}', { time: compact })
        : state.status === 'paused'
          ? tr('专注钟 · 已暂停 {time}', { time: compact })
          : tr('专注钟');
    button.title = buttonLabel;
    button.setAttribute('aria-label', buttonLabel);

    titleEl.textContent = tr('专注钟');
    popover.setAttribute('aria-label', tr('专注钟'));
    statusEl.textContent = state.status === 'running'
      ? tr('专注中')
      : state.status === 'paused'
        ? tr('已暂停')
        : state.status === 'ringing'
          ? tr('到点休息')
          : '';

    timeEditor.classList.toggle('is-editable', editable);
    timeEditor.title = editable ? tr('点击输入时、分、秒') : '';
    hoursSeg.setAttribute('aria-label', tr('小时'));
    minutesSeg.setAttribute('aria-label', tr('分钟'));
    secondsSeg.setAttribute('aria-label', tr('秒'));
    for (const seg of timeSegs) seg.readOnly = !editable;
    if (!editingTime) {
      hoursSeg.value = pad(hms.hours);
      minutesSeg.value = pad(hms.minutes);
      secondsSeg.value = pad(hms.seconds);
    }

    const total = Math.max(1000, state.durationMs || 1);
    const progress = state.status === 'idle'
      ? 0
      : state.status === 'ringing'
        ? 100
        : Math.max(0, Math.min(100, ((total - remaining) / total) * 100));
    fillEl.style.width = `${progress.toFixed(1)}%`;

    const exactMinutes = total % 60000 === 0 ? total / 60000 : null;
    for (const item of presetButtons) {
      const selected = exactMinutes === item.minutes;
      item.button.setAttribute('aria-pressed', String(selected));
      const labelText = item.minutes === 60
        ? tr('1 小时')
        : tr('{minutes} 分钟', { minutes: item.minutes });
      item.button.title = labelText;
      item.button.setAttribute('aria-label', labelText);
    }

    const currentSound = state.soundId || 'celesta';
    soundsRow.setAttribute('aria-label', tr('响铃音色'));
    for (const item of soundButtons) {
      const selected = item.id === currentSound;
      item.button.textContent = tr(item.label);
      item.button.title = tr(item.title);
      item.button.setAttribute('aria-label', tr(item.title));
      item.button.setAttribute('aria-pressed', String(selected));
    }

    if (state.status === 'ringing') {
      primaryBtn.textContent = tr('关闭响铃');
      primaryBtn.className = 'sp-btn primary-button';
      secondaryBtn.hidden = true;
    } else if (state.status === 'running') {
      primaryBtn.textContent = tr('暂停');
      primaryBtn.className = 'sp-btn';
      secondaryBtn.hidden = false;
      secondaryBtn.textContent = tr('重置');
    } else if (state.status === 'paused') {
      primaryBtn.textContent = tr('继续');
      primaryBtn.className = 'sp-btn primary-button';
      secondaryBtn.hidden = false;
      secondaryBtn.textContent = tr('重置');
    } else {
      primaryBtn.textContent = tr('开始专注');
      primaryBtn.className = 'sp-btn primary-button';
      secondaryBtn.hidden = true;
    }

    ornamentHandle?.setAnimating?.(state.status === 'ringing');
    if (state.status !== 'ringing') ornamentHandle?.repaint?.();
  }

  function applySnapshot(snapshot, { broadcast = false, localTransition = false } = {}) {
    if (!snapshot?.state) return;
    if (typeof snapshot.muteAlerts === 'boolean') muteAlerts = snapshot.muteAlerts;
    if (Number.isFinite(snapshot.serverNow)) serverOffsetMs = snapshot.serverNow - Date.now();
    const incoming = snapshot.state;
    if (!localTransition && Number.isInteger(incoming.revision) && incoming.revision < state.revision) return;
    state = { soundId: 'celesta', ...incoming };
    render();
    scheduleTick();
    startOrSyncChime();
    triggerWorldReminder();
    if (broadcast) {
      try { channel?.postMessage({ type: 'state', snapshot: { state, muteAlerts } }); } catch {}
      try { localStorage.setItem(STORAGE_PULSE_KEY, `${state.revision}:${Date.now()}`); } catch {}
    }
  }

  async function requestApi(method = 'GET', payload) {
    const headers = { 'X-Hub-Token': host.getToken() };
    const options = { method, headers, cache: 'no-store', signal };
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(payload);
    }
    const res = await fetch('/api/focus-timer', options);
    if (!res.ok) return null;
    return res.json().catch(() => null);
  }

  async function refreshFromServer() {
    const data = await requestApi('GET').catch(() => null);
    if (data) applySnapshot(data);
  }

  async function sendAction(payload) {
    if (['dismiss', 'stop', 'reset'].includes(payload?.action)) {
      stopChimeSession();
    }
    const data = await requestApi('POST', payload).catch(() => null);
    if (data) applySnapshot(data, { broadcast: true });
    return data;
  }

  button.addEventListener('click', event => {
    event.stopPropagation();
    synth.unlock();
    if (state.status === 'ringing') {
      setPopoverOpen(false);
      void sendAction({ action: 'dismiss' });
      return;
    }
    setPopoverOpen(!(open && !popoverAnchorRect), { anchorRect: null });
  }, { signal });

  primaryBtn.addEventListener('click', async () => {
    synth.unlock();
    if (editingTime) {
      editingTime = false;
      const h = Math.max(0, Math.min(12, parseInt(hoursSeg.value, 10) || 0));
      const m = Math.max(0, Math.min(999, parseInt(minutesSeg.value, 10) || 0));
      const s = Math.max(0, Math.min(999, parseInt(secondsSeg.value, 10) || 0));
      const nextMs = Math.max(1, Math.min(MAX_DURATION_SECONDS, h * 3600 + m * 60 + s)) * 1000;
      await sendAction({ action: 'start', durationMs: nextMs });
      return;
    }
    if (state.status === 'ringing') {
      setPopoverOpen(false, { restoreFocus: true });
      void sendAction({ action: 'dismiss' });
    } else if (state.status === 'running') {
      void sendAction({ action: 'pause' });
    } else {
      void sendAction({ action: 'start' });
    }
  }, { signal });

  secondaryBtn.addEventListener('click', () => {
    synth.unlock();
    editingTime = false;
    void sendAction({ action: 'reset' });
  }, { signal });

  document.addEventListener('pointerdown', event => {
    if (!open) return;
    const target = event.target;
    if (!popover.contains(target) && !anchor.contains(target)) {
      setPopoverOpen(false);
    }
  }, { signal });

  document.addEventListener('keydown', event => {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      editingTime = false;
      setPopoverOpen(false, { restoreFocus: true });
    }
  }, { signal, capture: true });

  window.addEventListener('resize', positionPopover, { signal });
  window.addEventListener('starport-language-changed', render, { signal });
  window.addEventListener('focus', () => {
    if (state.status === 'ringing') startOrSyncChime();
    else void refreshFromServer();
  }, { signal });
  window.addEventListener('blur', () => {
    if (state.status === 'ringing') startOrSyncChime();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (state.status === 'ringing') startOrSyncChime();
    else if (!document.hidden) void refreshFromServer();
  }, { signal });
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_PULSE_KEY) void refreshFromServer();
    else if (state.status === 'ringing') startOrSyncChime();
  }, { signal });

  channel?.addEventListener('message', ({ data }) => {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'state' && data.snapshot) {
      applySnapshot(data.snapshot);
    } else if (data.type === 'claim' && typeof data.id === 'string' && data.id !== instanceId) {
      peerClaims.set(data.id, {
        revision: data.revision,
        priority: Number(data.priority) || 0,
        at: Date.now(),
      });
      if (state.status === 'ringing' && chimeSession && !winsPeerElection(state.revision, chimeSession.priority)) {
        stopChimeSession();
      }
    }
  }, { signal });

  host.onServerEvent?.(packet => {
    if (packet?.pluginId === 'focus-timer' && packet.state) {
      applySnapshot(packet);
    }
  });

  function attachWorldBridge() {
    if (!isWorld || ornamentHandle) return;
    const world = getWorldBridge();
    if (!world) return;
    unlistenWorld = world.onStateChange?.(() => {
      if (state.status === 'ringing') {
        startOrSyncChime();
        triggerWorldReminder();
      }
      if (open && popoverAnchorRect) {
        popoverAnchorRect = ornamentHandle?.getScreenRect?.() || popoverAnchorRect;
        positionPopover();
      }
    }) || null;
    ornamentHandle = world.registerDeskOrnament?.({
      id: 'focus-timer',
      animating: state.status === 'ringing',
      getAnchor: transform => deskClockWorldPoint(transform),
      hitTest(worldPoint, transform) {
        const pt = deskClockWorldPoint(transform);
        return Boolean(pt && Math.hypot(worldPoint.x - pt.x, worldPoint.y - pt.y) <= pt.radius);
      },
      render(drawCtx, transform, light, time, allowMotion, opacity) {
        const remainingMs = currentRemainingMs();
        const total = Math.max(1000, state.durationMs || 1);
        renderDeskClockOrnament(drawCtx, transform, light, time, allowMotion, {
          status: state.status,
          remainingMs,
          ratio: state.status === 'idle' ? 0 : remainingMs / total,
        }, opacity);
      },
      onClick({ screenRect }) {
        synth.unlock();
        if (state.status === 'ringing') {
          setPopoverOpen(false);
          void sendAction({ action: 'dismiss' });
          return;
        }
        const toggleOpen = !(open && Boolean(popoverAnchorRect));
        setPopoverOpen(toggleOpen, { anchorRect: screenRect || null });
      },
      onHostInteract() {
        if (state.status !== 'ringing') return false;
        synth.unlock();
        setPopoverOpen(false);
        void sendAction({ action: 'dismiss' });
        return true;
      },
      interactLabel: () => (state.status === 'ringing' ? tr('关闭闹钟') : ''),
    }) || null;
    triggerWorldReminder();
  }

  if (isWorld) {
    attachWorldBridge();
    if (!ornamentHandle) {
      window.addEventListener('starport-world-host-ready', attachWorldBridge, { signal, once: true });
    }
  }

  render();
  void refreshFromServer();

  return () => {
    setPopoverOpen(false);
    clearTimeout(tickTimer);
    stopChimeSession();
    clearCompanionBubble?.();
    clearCompanionBubble = null;
    ornamentHandle?.dispose?.();
    ornamentHandle = null;
    unlistenWorld?.();
    unlistenWorld = null;
    lifecycle.abort();
    channel?.close();
    synth.dispose();
    popover.remove();
    anchor.remove();
  };
}
