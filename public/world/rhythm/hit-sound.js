import { createClipLoader, createSafetyLimiter, RHYTHM_CLIPS } from '../engine/sound-bank.js';

// The short pitch drop gives each tap a wooden attack, with a quieter tone for empty lanes.
const tones = {
  perfect: ['triangle', 1290, 870, .075, .038],
  great: ['triangle', 1050, 740, .065, .033],
  good: ['sine', 850, 580, .055, .027],
  empty: ['sine', 520, 210, .033, .016],
};
const MAX_VOICES = 6;
export const MAX_MUSIC_WITH_HIT_SOUND = 1 - MAX_VOICES * tones.perfect[4];

export function createRhythmHitSound(scope, enabled, Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext,
  { fetchAudio, audioBaseUrl } = {}) {
  const voices = new Map();
  const clips = createClipLoader({ fetchAudio, baseUrl: audioBaseUrl });
  let context, limiter, epoch = 0, disposed = false;

  function prepare() {
    if (!enabled || disposed || !Audio || context) return;
    context = new Audio({ latencyHint: 'interactive' });
    limiter = createSafetyLimiter(context);
    if (clips.supports(context)) void clips.preload(context, RHYTHM_CLIPS);
  }
  function preload() {
    try { prepare(); } catch {}
  }
  const volume = () => enabled && !disposed ? scope.getActivityEffectVolume?.() : null;

  function disconnect(source, gain) {
    source.onended = null;
    source.disconnect();
    gain.disconnect();
    voices.delete(source);
  }
  function stop() {
    epoch++;
    for (const [source, gain] of voices) {
      disconnect(source, gain);
      try { source.stop(); } catch {}
    }
    if (context && context.state !== 'closed') void context.suspend().catch(() => {});
  }
  function strike(grade) {
    const level = Math.min(1, volume() ?? 0);
    if (!(level > 0) || context?.state !== 'running' || voices.size >= MAX_VOICES) return;
    const [shape, from, to, duration, peak] = tones[grade];
    const name = 'rhythm_' + grade;
    const buffer = clips.get(name);
    if (!buffer && clips.supports(context)) void clips.load(context, name);
    const source = buffer ? context.createBufferSource() : context.createOscillator();
    const gain = context.createGain(), now = context.currentTime;
    if (buffer) {
      source.buffer = buffer;
      gain.gain.setValueAtTime(.50 * level, now);
    } else {
      source.type = shape;
      source.frequency.setValueAtTime(from, now);
      source.frequency.exponentialRampToValueAtTime(to, now + duration * .6);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(peak * level, now + .003);
      gain.gain.exponentialRampToValueAtTime(.0001, now + duration);
    }
    source.connect(gain).connect(limiter ?? context.destination);
    voices.set(source, gain);
    source.onended = () => disconnect(source, gain);
    source.start(now);
    if (!buffer) source.stop(now + duration);
  }
  function play(grade) {
    if (!Audio || !volume() || !Object.hasOwn(tones, grade)) return;
    try {
      prepare();
      if (context.state === 'running') strike(grade);
      else {
        const turn = epoch;
        void context.resume().then(() => {
          if (turn === epoch) strike(grade);
        }).catch(() => {});
      }
    } catch {}
  }
  const unlisten = scope.onActivityEffectRevoked?.(stop);
  function dispose() {
    if (disposed) return;
    disposed = true;
    clips.clear();
    stop();
    unlisten?.();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    limiter?.disconnect();
    context = limiter = null;
  }
  scope.onDispose(dispose);
  return { preload, play, stop, dispose, get active() { return voices.size; } };
}
