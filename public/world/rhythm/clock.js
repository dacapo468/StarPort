import { RHYTHM_MUSIC_URL } from './chart.js';

function untilMedia(media, events, ready, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const stop = (error) => {
      clearTimeout(deadline);
      listeners.abort();
      if (error) reject(error);
      else resolve();
    };
    const update = () => { if (ready()) stop(); };
    const options = { signal: listeners.signal };
    const deadline = setTimeout(() => stop(new Error('等待原声音频超时')), 6500);
    for (const event of events) media.addEventListener(event, update, options);
    media.addEventListener('error', () => stop(new Error('无法播放原声')), options);
    signal.addEventListener('abort', () => stop(signal.reason), options);
  });
}

function resumeContext(context, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    };
    const cancel = () => finish(signal.reason);
    const deadline = setTimeout(() => finish(new Error('等待音频设备超时')), 3500);
    signal.addEventListener('abort', cancel, { once: true });
    context.resume().then(() => finish(), finish);
  });
}

export function createRhythmClock({ chart, signal, AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext,
  createMedia = () => new Audio(), fetchAudio = fetch } = {}) {
  let context;
  let buffer;
  let source;
  let gain;
  let media;
  let run;
  let token = 0;
  let started = false;
  let pausedAtMs = 0;
  let contextStart = 0;
  let volume = 0;

  async function prepare() {
    if (!AudioContext) return;
    try {
      context = new AudioContext();
      const response = await fetchAudio(RHYTHM_MUSIC_URL, { signal });
      if (!response.ok) throw new Error('原声流不可用');
      const decoded = await context.decodeAudioData(await response.arrayBuffer());
      signal.throwIfAborted();
      buffer = decoded;
    } catch (error) {
      if (signal.aborted) throw error;
      await context?.close().catch(() => {});
      context = null;
    }
    if (buffer && chart.startSec + chart.durationMs / 1000 > buffer.duration + .005) {
      throw new Error('谱面超出原声音频长度');
    }
  }

  const tailGain = time => Math.min(1, Math.max(0, (chart.durationMs - time) / chart.tailFadeMs));
  function now() {
    if (!started) return pausedAtMs;
    const elapsed = source ? pausedAtMs + (context.currentTime - contextStart) * 1000 :
      (media.currentTime - chart.startSec) * 1000;
    return Math.min(chart.durationMs, Math.max(pausedAtMs, elapsed));
  }
  function stop() {
    pausedAtMs = now();
    token++;
    run?.abort();
    run = null;
    started = false;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch {}
      source.disconnect();
      gain.disconnect();
      source = gain = null;
    }
    if (media) {
      media.muted = true;
      media.pause();
    }
    return pausedAtMs;
  }
  async function start(time, currentVolume, onEnd, onFault) {
    stop();
    signal.throwIfAborted();
    const generation = token;
    const controller = run = new AbortController();
    const running = AbortSignal.any([signal, controller.signal]);
    const valid = () => generation === token && !running.aborted;
    pausedAtMs = time;
    volume = currentVolume;
    if (buffer) {
      try { await resumeContext(context, running); } catch {
        if (!valid()) return false;
        buffer = null;
        await context.close().catch(() => {});
        context = null;
      }
      if (!valid()) return false;
    }
    if (buffer) {
      source = context.createBufferSource();
      source.buffer = buffer;
      gain = context.createGain();
      source.connect(gain).connect(context.destination);
      contextStart = context.currentTime + .035;
      const duration = (chart.durationMs - time) / 1000;
      const fadeAt = Math.max(contextStart, contextStart + duration - chart.tailFadeMs / 1000);
      gain.gain.setValueAtTime(tailGain(time) * volume, contextStart);
      gain.gain.setValueAtTime(tailGain(time) * volume, fadeAt);
      gain.gain.linearRampToValueAtTime(0, contextStart + duration);
      source.onended = () => { if (valid()) onEnd(); };
      context.addEventListener('statechange', () => {
        if (valid() && context.state !== 'running') onFault(new Error('音频已暂停'));
      }, { signal: running });
      source.start(contextStart, chart.startSec + time / 1000, duration);
    } else {
      if (!media) {
        media = createMedia();
        media.preload = 'auto';
        media.src = RHYTHM_MUSIC_URL;
      }
      media.muted = true;
      const target = chart.startSec + time / 1000;
      // Call play while the control gesture is live. The muted player remains gated
      // until the requested seek and actual playback are both confirmed.
      const playback = media.play();
      await Promise.all([playback, untilMedia(media, ['loadedmetadata'], () => media.readyState > 0, running)]);
      if (!valid()) return false;
      if (chart.startSec + chart.durationMs / 1000 > media.duration + .005) throw new Error('谱面超出原声音频长度');
      if (Math.abs(media.currentTime - target) > .015) media.currentTime = target;
      await untilMedia(media, ['seeked', 'playing', 'canplay'], () =>
        !media.seeking && !media.paused && media.readyState >= 3, running);
      if (!valid()) return false;
      media.volume = volume * tailGain(time);
      media.muted = false;
      media.addEventListener('ended', () => { if (valid()) onEnd(); }, { signal: running });
      media.addEventListener('error', () => { if (valid()) onFault(new Error('无法播放原声')); }, { signal: running });
    }
    started = true;
    return true;
  }
  function dispose() {
    stop();
    if (media) {
      media.removeAttribute('src');
      media.load();
      media = null;
    }
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    context = buffer = null;
  }
  function tick(nextVolume) {
    if (!started) return;
    if (Number.isFinite(nextVolume) && nextVolume !== volume) {
      volume = nextVolume;
      if (source) {
        const time = now();
        const at = Math.max(context.currentTime, contextStart);
        const end = contextStart + (chart.durationMs - pausedAtMs) / 1000;
        const fadeAt = Math.max(at, end - chart.tailFadeMs / 1000);
        gain.gain.cancelScheduledValues(at);
        gain.gain.setValueAtTime(tailGain(time) * volume, at);
        if (end > at) {
          gain.gain.setValueAtTime(tailGain(time) * volume, fadeAt);
          gain.gain.linearRampToValueAtTime(0, end);
        }
      }
    }
    if (!source && media) media.volume = tailGain(now()) * volume;
  }
  return { prepare, start, stop, now, dispose, tick, get nodes() { return source ? 2 : Number(!!media && started); } };
}
