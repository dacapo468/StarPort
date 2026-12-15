import { ARENA_CLIPS, createClipLoader, createSafetyLimiter } from '../engine/sound-bank.js';

const tones = {
  hit: [270, 82, .083, 'triangle', .24],
  dodge: [210, 480, .105, 'sine', .10],
  cast: [300, 690, .135, 'triangle', .13],
  swing: [245, 150, .09, 'sine', .09],
  shield: [620, 400, .14, 'sine', .16],
  win: [513, 812, .22, 'sine', .14],
  lose: [514, 386, .20, 'sine', .11],
  draw: [438, 525, .19, 'triangle', .09],
};

export function createArenaAudio(scope, Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext,
  { fetchAudio, audioBaseUrl } = {}) {
  const nodes = new Map();
  const clips = createClipLoader({ fetchAudio, baseUrl: audioBaseUrl });
  let context, limiter, terminal = false, disposed = false;
  function closeContext() {
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    clips.clear();
    limiter?.disconnect();
    context = limiter = null;
  }
  function disconnect(source, gain) {
    source.onended = null;
    source.disconnect();
    gain.disconnect();
    nodes.delete(source);
    if (terminal && !nodes.size) closeContext();
  }
  function stop() {
    for (const [source, gain] of nodes) {
      try { source.stop(); } catch {}
      disconnect(source, gain);
    }
  }
  const unlisten = scope.onActivityEffectRevoked?.(stop);
  const audio = {
    get active() { return nodes.size; },
    unlock() {
      if (!Audio || disposed || terminal) return;
      try {
        if (!context) {
          context = new Audio();
          limiter = createSafetyLimiter(context);
          if (clips.supports(context)) void clips.preload(context, ARENA_CLIPS);
        }
        if (context.state === 'suspended') void context.resume().catch(() => {});
      } catch {}
    },
    play(name) {
      const volume = scope.getActivityEffectVolume?.();
      if (!volume || disposed || context?.state !== 'running' || nodes.size >= 12 || !Object.hasOwn(tones, name)) return;
      const [from, to, duration, shape, peak] = tones[name];
      const clip = 'arena_' + name;
      const buffer = clips.get(clip);
      if (!buffer && clips.supports(context)) void clips.load(context, clip);
      const source = buffer ? context.createBufferSource() : context.createOscillator();
      const gain = context.createGain(), now = context.currentTime;
      if (buffer) {
        source.buffer = buffer;
        gain.gain.setValueAtTime(.86 * volume, now);
      } else {
        source.type = shape;
        source.frequency.setValueAtTime(from, now);
        source.frequency.exponentialRampToValueAtTime(to, now + duration);
        gain.gain.setValueAtTime(.0001, now);
        gain.gain.exponentialRampToValueAtTime(volume * peak, now + .007);
        gain.gain.exponentialRampToValueAtTime(.0001, now + duration);
      }
      source.connect(gain).connect(limiter ?? context.destination);
      nodes.set(source, gain);
      source.onended = () => disconnect(source, gain);
      source.start(now);
      if (!buffer) source.stop(now + duration);
    },
    stop,
    finish(outcome) {
      if (terminal || disposed) return;
      stop();
      terminal = true;
      audio.play(outcome);
      if (!nodes.size) closeContext();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      unlisten?.();
      closeContext();
    },
  };
  scope.onDispose(audio.dispose);
  return audio;
}
