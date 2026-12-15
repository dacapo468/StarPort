import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  closeSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// --- StarPort Local Music Player Plugin (3 Default StarPort Original Tracks, Local Song Storage, Playlists & 3D Speaker Binding) ---

const MUSIC_SETTINGS_KEY = 'music.library.v1';
const BUILTIN_SUITE_VERSION = 2;
const LEGACY_BUILTIN_TRACK_ID = 'track_warm_breeze';
const LEGACY_BUILTIN_FILENAME = 'builtin_starport_warm_breeze.wav';
const BUNDLED_MUSIC_DIR = fileURLToPath(new URL('../../public/world/music', import.meta.url));

export const BUILTIN_TRACKS = Object.freeze([
  {
    id: 'track_sunlit_starport_home',
    title: 'Sunlit Starport Home',
    artist: 'StarPort 默认原声',
    filename: 'builtin_sunlit_starport_home.m4a',
    mime: 'audio/mp4',
    durationSec: 154.6,
  },
  {
    id: 'track_luminous_starport_haven',
    title: 'Luminous Starport Haven',
    artist: 'StarPort 默认原声',
    filename: 'builtin_luminous_starport_haven.m4a',
    mime: 'audio/mp4',
    durationSec: 169.2,
  },
  {
    id: 'track_luminous_sanctuary_bgm',
    title: 'Luminous Sanctuary BGM',
    artist: 'StarPort 默认原声',
    filename: 'builtin_luminous_sanctuary_bgm.m4a',
    mime: 'audio/mp4',
    durationSec: 160.8,
  },
]);

export const BUILTIN_TRACK_ID = BUILTIN_TRACKS[0].id;
export const BUILTIN_TRACK_FILENAME = BUILTIN_TRACKS[0].filename;
export const DEFAULT_PLAYLIST_ID = 'pl_cozy_default';
export const DEFAULT_PLAYLIST_NAME = '星港默认歌单';
export const DEFAULT_PLAYLIST_NAME_EN = 'Starport BGM';
export const PLAY_MODES = ['sequence', 'shuffle', 'single'];

const AUDIO_EXT_MIMES = Object.freeze({
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
});

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// --- Folder-bound library (v2): the music box reads a real folder on disk,
// user playlists live next to the audio as .m3u8. The built-in playlist lives in settings.
const FOLDER_SETTINGS_KEY = 'music.library.v2';
const FOLDER_VERSION = 2;
const ALL_PLAYLIST_ID = '__all__';
const ALL_PLAYLIST_NAME = '全部本地音乐';
const LEGACY_DEFAULT_PLAYLIST_NAME = '尘歌暖居 · 默认歌单';
const PLAYLIST_FILE_EXT = '.m3u8';
const PLAYLIST_ID_HEADER = /^#STARPORT-ID:\s*(\S+)/i;
const PLAYLIST_BUILTIN_HEADER = /^#STARPORT-BUILTIN:\s*(\S+)$/i;
const MAX_SCAN_DEPTH = 4;
const BUILTIN_TRACK_IDS = BUILTIN_TRACKS.map(track => track.id);
const BUILTIN_CREATED_AT = '2026-11-28T00:00:00.000Z';

function defaultBuiltinPlaylist(timestamp = BUILTIN_CREATED_AT) {
  return {
    id: DEFAULT_PLAYLIST_ID,
    name: DEFAULT_PLAYLIST_NAME,
    customName: false,
    builtin: true,
    trackIds: [...BUILTIN_TRACK_IDS],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function resolveAutoPlayPlaylistId(id, validIds) {
  if (validIds.has(id)) return id;
  return validIds.has(DEFAULT_PLAYLIST_ID) ? DEFAULT_PLAYLIST_ID : ALL_PLAYLIST_ID;
}

const shortHash = (value, length = 12) =>
  createHash('sha1').update(String(value)).digest('hex').slice(0, length);

const normalizeRelPath = value =>
  String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');

const trackIdFromRelPath = relPath => 'f_' + shortHash(normalizeRelPath(relPath).toLowerCase());

// "001 秋秋／于奕 - 只对你有感觉.mp3" -> { artist: '秋秋／于奕', title: '只对你有感觉' }
const AUTO_PLAY_MODES = ['boot-first', 'every-entry', 'never'];

function readAutoPlayMode(state) {
  return AUTO_PLAY_MODES.includes(state.autoPlayMode)
    ? state.autoPlayMode : state.autoPlayInWorld === false ? 'never' : 'boot-first';
}

function hasAutoPlayTrack(state, id) {
  if (typeof id !== 'string' || !state.tracks.some(track => track.id === id &&
      (state.playerState.autoPlayPlaylistId !== ALL_PLAYLIST_ID || state.mode !== 'folder' || !track.builtin))) {
    return false;
  }
  const playlistId = state.playerState.autoPlayPlaylistId;
  return playlistId === ALL_PLAYLIST_ID ||
    !!state.playlists.find(playlist => playlist.id === playlistId)?.trackIds.includes(id);
}

function clearUnavailableAutoPlayTrack(state) {
  if (!hasAutoPlayTrack(state, state.playerState.autoPlayTrackId)) state.playerState.autoPlayTrackId = null;
}

function parseTrackName(filename) {
  const stem = basename(String(filename || ''), extname(String(filename || ''))).trim();
  const base = stem.replace(/^\d{1,4}\s+/, '').trim() || stem;
  const splitAt = base.search(/\s+[-–—]\s+/);
  if (splitAt > 0) {
    const artist = base.slice(0, splitAt).trim();
    const title = base.slice(splitAt).replace(/^\s*[-–—]\s*/, '').trim();
    if (artist && title) {
      return { title: title.slice(0, 120), artist: artist.slice(0, 80) };
    }
  }
  return { title: (base || '未命名曲目').slice(0, 120), artist: '' };
}

function sanitizePlaylistName(name) {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || '未命名歌单';
}

const midiToFreq = midi => 440 * Math.pow(2, (midi - 69) / 12);

// Synthesizes a 16-bar (76 BPM, ~50.5s) seamless-looping warm acoustic felt-piano, celesta, fingerpicked harp & warm cello piece:
// 《星港暖风 · 尘歌小筑》 (StarPort Warm Breeze) — 100% MIT original composition.
export function generateWarmCozyTrackWav({ sampleRate = 32000, bars = 16 } = {}) {
  const bpm = 76;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const durationSec = bars * barSec;
  const totalFrames = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  // Add a warm felt-piano note with circular wrap so bar 16 flows seamlessly back into bar 1
  const addFeltPiano = (startBeat, midi, durBeats, vel = 0.7, pan = 0) => {
    const f0 = midiToFreq(midi);
    const startSample = Math.floor(startBeat * beatSec * sampleRate);
    const noteSec = Math.max(0.45, durBeats * beatSec * 1.38);
    const nSamples = Math.min(totalFrames, Math.floor(noteSec * sampleRate));
    const gainL = vel * 0.135 * Math.cos((pan + 1) * Math.PI * 0.25);
    const gainR = vel * 0.135 * Math.sin((pan + 1) * Math.PI * 0.25);
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const w2 = w0 * 2.0007;
    const w3 = w0 * 3.0022;
    const w4 = w0 * 4.0048;
    const attackInv = 1 / Math.max(1, Math.floor(0.010 * sampleRate));
    const decayFast = 3.4 / noteSec;
    const decaySlow = 1.25 / noteSec;
    const bright = 0.28 + vel * 0.35;

    for (let i = 0; i < nSamples; i++) {
      const t = i / sampleRate;
      const att = i < sampleRate * 0.010 ? i * attackInv : 1.0;
      const env = att * (0.58 * Math.exp(-t * decaySlow) + 0.42 * Math.exp(-t * decayFast));
      // Gentle tail fade over last 40ms to guarantee zero click
      const rem = (nSamples - i) / (0.04 * sampleRate);
      const tailFade = rem < 1 ? rem : 1;
      const hDecay = Math.exp(-t * 4.2);
      const sig =
        Math.sin(w0 * i) +
        0.36 * bright * Math.sin(w2 * i + 0.3) * (0.45 + 0.55 * hDecay) +
        0.13 * bright * Math.sin(w3 * i + 0.9) * hDecay +
        0.045 * bright * Math.sin(w4 * i + 1.4) * hDecay * hDecay;
      const v = sig * env * tailFade;
      const idx = (startSample + i) % totalFrames;
      left[idx] += v * gainL;
      right[idx] += v * gainR;
    }
  };

  // Delicate music-box / celesta bell voice for crystalline warmth
  const addCelesta = (startBeat, midi, durBeats, vel = 0.5, pan = 0.2) => {
    const f0 = midiToFreq(midi);
    const startSample = Math.floor(startBeat * beatSec * sampleRate);
    const noteSec = Math.max(0.5, durBeats * beatSec * 1.45);
    const nSamples = Math.min(totalFrames, Math.floor(noteSec * sampleRate));
    const gainL = vel * 0.072 * Math.cos((pan + 1) * Math.PI * 0.25);
    const gainR = vel * 0.072 * Math.sin((pan + 1) * Math.PI * 0.25);
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const wBell = w0 * 2.756;
    const attackInv = 1 / Math.max(1, Math.floor(0.004 * sampleRate));
    for (let i = 0; i < nSamples; i++) {
      const t = i / sampleRate;
      const att = i < sampleRate * 0.004 ? i * attackInv : 1.0;
      const env = att * Math.exp(-t * 2.35);
      const sig = Math.sin(w0 * i) + 0.22 * Math.sin(w0 * 2 * i) * Math.exp(-t * 5.0) + 0.09 * Math.sin(wBell * i) * Math.exp(-t * 9.5);
      const idx = (startSample + i) % totalFrames;
      left[idx] += sig * env * gainL;
      right[idx] += sig * env * gainR;
    }
  };

  // Warm bowed string / cello-pad cushion underneath chords
  const addWarmPad = (startBeat, midis, durBeats, vel = 0.45) => {
    const startSample = Math.floor(startBeat * beatSec * sampleRate);
    const noteSec = durBeats * beatSec * 1.08;
    const nSamples = Math.min(totalFrames, Math.floor(noteSec * sampleRate));
    const attSamples = Math.floor(0.38 * sampleRate);
    const relSamples = Math.floor(0.45 * sampleRate);
    for (const [mIdx, midi] of midis.entries()) {
      const f0 = midiToFreq(midi);
      const wA = (2 * Math.PI * f0 * 0.9985) / sampleRate;
      const wB = (2 * Math.PI * f0 * 1.0015) / sampleRate;
      const pan = (mIdx / Math.max(1, midis.length - 1) - 0.5) * 0.55;
      const gL = vel * 0.042 * Math.cos((pan + 1) * Math.PI * 0.25);
      const gR = vel * 0.042 * Math.sin((pan + 1) * Math.PI * 0.25);
      for (let i = 0; i < nSamples; i++) {
        let env = 1.0;
        if (i < attSamples) env = 0.5 - 0.5 * Math.cos((Math.PI * i) / attSamples);
        else if (i > nSamples - relSamples) env = 0.5 - 0.5 * Math.cos((Math.PI * (nSamples - i)) / relSamples);
        const vib = 1 + 0.0012 * Math.sin((2 * Math.PI * 4.6 * i) / sampleRate);
        const sig = 0.62 * (Math.sin(wA * i * vib) + Math.sin(wB * i)) * 0.5 + 0.18 * Math.sin(wA * 2 * i);
        const idx = (startSample + i) % totalFrames;
        left[idx] += sig * env * gL;
        right[idx] += sig * env * gR;
      }
    }
  };

  // 16-bar F-major nostalgic progression (4 beats per bar -> 64 beats total)
  // MIDI reference: F2=41, C3=48, D3=50, E3=52, F3=53, G3=55, A3=57, Bb3=58, C4=60, D4=62, E4=64, F4=65, G4=67, A4=69, Bb4=70, C5=72, D5=74, E5=76, F5=77, G5=79, A5=81
  const progression = [
    // Section A (Bars 0..7): Warm afternoon sunlight in the courtyard
    { bass: 53, arp: [53, 60, 64, 69, 64, 60, 67, 60], pad: [53, 57, 64] }, // 0: Fmaj9
    { bass: 52, arp: [52, 60, 64, 67, 64, 60, 67, 64], pad: [52, 55, 60] }, // 1: C/E
    { bass: 50, arp: [50, 57, 60, 64, 65, 60, 57, 60], pad: [50, 57, 62] }, // 2: Dm9
    { bass: 48, arp: [48, 55, 60, 64, 60, 55, 64, 60], pad: [48, 55, 60] }, // 3: Am7/C
    { bass: 46, arp: [46, 53, 58, 62, 65, 62, 58, 53], pad: [46, 53, 58] }, // 4: Bbmaj7
    { bass: 45, arp: [45, 53, 57, 60, 65, 60, 57, 53], pad: [45, 53, 60] }, // 5: F/A
    { bass: 43, arp: [43, 50, 55, 58, 62, 58, 55, 50], pad: [43, 50, 58] }, // 6: Gm9
    { bass: 48, arp: [48, 55, 58, 62, 60, 58, 55, 52], pad: [48, 55, 58] }, // 7: C9sus4 -> C7
    // Section B (Bars 8..15): Lantern glow & gentle conversation on the sofa
    { bass: 46, arp: [46, 53, 57, 62, 65, 62, 57, 53], pad: [46, 53, 57, 62] }, // 8: Bbmaj9
    { bass: 48, arp: [48, 55, 60, 64, 67, 64, 60, 55], pad: [48, 55, 60, 64] }, // 9: C6/9
    { bass: 45, arp: [45, 52, 57, 60, 64, 60, 57, 52], pad: [45, 52, 60] },     // 10: Am7
    { bass: 50, arp: [50, 57, 62, 65, 69, 65, 62, 57], pad: [50, 57, 64] },     // 11: Dm9
    { bass: 43, arp: [43, 50, 55, 58, 62, 65, 62, 58], pad: [43, 50, 58] },     // 12: Gm9
    { bass: 45, arp: [45, 53, 57, 60, 46, 53, 58, 62], pad: [46, 53, 60] },     // 13: F/A -> Bbmaj7
    { bass: 48, arp: [48, 55, 58, 62, 65, 64, 60, 55], pad: [48, 55, 60] },     // 14: C13 -> C7
    { bass: 41, arp: [41, 48, 53, 57, 60, 64, 65, 69], pad: [41, 53, 57, 64] }, // 15: Fmaj9 warm home cadence
  ];

  for (let bar = 0; bar < Math.min(bars, progression.length); bar++) {
    const ch = progression[bar];
    const b0 = bar * 4;
    // Deep warm piano bass root on beat 0
    addFeltPiano(b0, ch.bass, 3.8, 0.72, -0.22);
    // Flowing eighth-note felt-piano arpeggios with gentle human micro-timing & velocity breathe
    for (let step = 0; step < 8; step++) {
      const micro = (step % 2 === 1 ? 0.016 : 0.004);
      const vStep = step === 0 ? 0.56 : step === 4 ? 0.52 : 0.42 + (step % 3) * 0.03;
      const note = ch.arp[step];
      const pan = -0.25 + ((note - 45) / 36) * 0.5;
      addFeltPiano(b0 + step * 0.5 + micro, note, 1.35, vStep, pan);
    }
    // Warm bowed string pad (subtle in Section A bars 4..7, fuller in Section B bars 8..15)
    if (bar >= 4) {
      addWarmPad(b0, ch.pad, 4.0, bar >= 8 ? 0.58 : 0.36);
    }
  }

  // Lyrical right-hand melody: [startBeat, midi, durBeats, velocity, alsoCelesta]
  const melody = [
    // Phrase 1 (Bars 0..3)
    [0.5, 69, 1.5, 0.78, false], [2.0, 72, 1.0, 0.80, false], [3.0, 69, 1.0, 0.72, false],
    [4.0, 67, 2.5, 0.78, false], [6.5, 64, 0.5, 0.65, false], [7.0, 67, 1.0, 0.70, false],
    [8.0, 65, 1.5, 0.76, false], [9.5, 69, 0.5, 0.72, false], [10.0, 72, 1.5, 0.82, true], [11.5, 74, 0.5, 0.74, false],
    [12.0, 72, 3.2, 0.76, true],
    // Phrase 2 (Bars 4..7)
    [16.0, 74, 1.5, 0.80, false], [17.5, 72, 0.5, 0.72, false], [18.0, 69, 1.0, 0.76, false], [19.0, 65, 1.0, 0.70, false],
    [20.0, 69, 2.0, 0.78, true], [22.0, 67, 1.0, 0.72, false], [23.0, 65, 1.0, 0.68, false],
    [24.0, 62, 1.5, 0.74, false], [25.5, 65, 0.5, 0.70, false], [26.0, 69, 1.5, 0.78, false], [27.5, 67, 0.5, 0.70, false],
    [28.0, 67, 2.5, 0.75, true], [30.5, 69, 0.75, 0.72, false], [31.25, 72, 0.75, 0.76, false],
    // Section B soaring warm melody + starlight celesta duet (Bars 8..15)
    [32.0, 74, 1.5, 0.86, true], [33.5, 77, 0.5, 0.82, false], [34.0, 76, 1.0, 0.84, true], [35.0, 72, 1.0, 0.76, false],
    [36.0, 79, 2.0, 0.88, true], [38.0, 76, 1.0, 0.80, false], [39.0, 72, 1.0, 0.75, false],
    [40.0, 76, 1.5, 0.84, true], [41.5, 74, 0.5, 0.76, false], [42.0, 72, 1.0, 0.80, false], [43.0, 69, 1.0, 0.74, false],
    [44.0, 74, 2.5, 0.85, true], [46.5, 72, 0.75, 0.74, false], [47.25, 69, 0.75, 0.72, false],
    [48.0, 70, 1.5, 0.82, true], [49.5, 69, 0.5, 0.76, false], [50.0, 67, 1.0, 0.78, false], [51.0, 69, 1.0, 0.80, false],
    [52.0, 72, 1.5, 0.84, true], [53.5, 69, 0.5, 0.76, false], [54.0, 74, 1.5, 0.86, true], [55.5, 72, 0.5, 0.78, false],
    [56.0, 69, 1.5, 0.80, false], [57.5, 67, 0.5, 0.74, false], [58.0, 65, 1.0, 0.76, false], [59.0, 64, 1.0, 0.72, false],
    [60.0, 65, 3.6, 0.84, true], [61.5, 72, 2.2, 0.62, true], [62.5, 77, 1.5, 0.58, true],
  ];

  for (const [beat, midi, dur, vel, useCelesta] of melody) {
    if (beat >= bars * 4) continue;
    addFeltPiano(beat + 0.012, midi, dur * 1.15, vel, 0.16);
    if (useCelesta) {
      addCelesta(beat + 0.018, midi + 12, dur, vel * 0.68, -0.24);
    }
  }

  // Circular Stereo Warm Wooden-Room Reverb (2 circular comb delays per channel so loop seam is 100% continuous!)
  const delaysL = [Math.floor(0.031 * sampleRate), Math.floor(0.047 * sampleRate)];
  const delaysR = [Math.floor(0.037 * sampleRate), Math.floor(0.053 * sampleRate)];
  const wetL = new Float32Array(left);
  const wetR = new Float32Array(right);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < totalFrames; i++) {
      const d1 = wetL[(i - delaysL[0] + totalFrames) % totalFrames];
      const d2 = wetR[(i - delaysL[1] + totalFrames) % totalFrames];
      wetL[i] = left[i] + 0.24 * d1 + 0.16 * d2;
      const r1 = wetR[(i - delaysR[0] + totalFrames) % totalFrames];
      const r2 = wetL[(i - delaysR[1] + totalFrames) % totalFrames];
      wetR[i] = right[i] + 0.24 * r1 + 0.16 * r2;
    }
  }

  // Build 16-bit Stereo RIFF WAV buffer with gentle analog tape warmth
  const dataBytes = totalFrames * 4;
  const wav = Buffer.allocUnsafe(44 + dataBytes);
  wav.write('RIFF', 0, 4, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 4, 'ascii');
  wav.write('fmt ', 12, 4, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(2, 22); // Stereo
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 4, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < totalFrames; i++) {
    const sL = Math.tanh((left[i] * 0.72 + wetL[i] * 0.34) * 1.15);
    const sR = Math.tanh((right[i] * 0.72 + wetR[i] * 0.34) * 1.15);
    wav.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sL * 30500))), off);
    wav.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sR * 30500))), off + 2);
    off += 4;
  }

  return { wav, durationSec: Math.round(durationSec * 10) / 10 };
}

function sanitizeAudioExt(filename) {
  const ext = extname(String(filename || '').trim()).toLowerCase();
  if (!Object.hasOwn(AUDIO_EXT_MIMES, ext)) {
    throw fail('不支持该音频格式（支持 mp3 / wav / flac / ogg / m4a / aac / opus / webm）');
  }
  return ext;
}

function defaultTitleFromFilename(filename) {
  const base = basename(String(filename || ''), extname(String(filename || ''))).trim();
  return (base || '未命名曲目').slice(0, 80);
}

export class MusicPlayerService {
  constructor(store, { rootDir = null, builtinBars = 16 } = {}) {
    this.store = store;
    this.builtinBars = builtinBars;
    this.bootSessionId = randomUUID();
    this.shuffleSeed = this.bootSessionId;
    this.bootWorldAutoPlayed = false;
    this.tempDir = null;
    if (rootDir) {
      this.musicDir = rootDir;
    } else if (store?.dataDir) {
      this.musicDir = join(store.dataDir, 'music');
    } else {
      this.tempDir = mkdtempSync(join(tmpdir(), 'starport-music-'));
      this.musicDir = this.tempDir;
    }
    this.tracksDir = join(this.musicDir, 'tracks');
    this.uploadsDir = join(this.musicDir, 'uploads');
    mkdirSync(this.tracksDir, { recursive: true });
    mkdirSync(this.uploadsDir, { recursive: true });
    this._scan = null;
    this.ensureBuiltinTrack();
  }

  close() {
    if (this.tempDir) {
      try { rmSync(this.tempDir, { recursive: true, force: true }); } catch {}
      this.tempDir = null;
    }
  }

  ensureBuiltinTrack() {
    let copiedAny = false;
    for (const def of BUILTIN_TRACKS) {
      const target = join(this.tracksDir, def.filename);
      let size = 0;
      try { size = statSync(target).size; } catch {}
      if (size > 1024) {
        copiedAny = true;
        continue;
      }
      const bundled = join(BUNDLED_MUSIC_DIR, def.filename);
      if (existsSync(bundled)) {
        copyFileSync(bundled, target);
        copiedAny = true;
      }
    }
    if (!copiedAny) {
      const fallbackTarget = join(this.tracksDir, LEGACY_BUILTIN_FILENAME);
      if (!existsSync(fallbackTarget)) {
        const { wav, durationSec } = generateWarmCozyTrackWav({ sampleRate: 32000, bars: this.builtinBars });
        writeFileSync(fallbackTarget, wav);
        this.builtinDurationSec = durationSec;
      }
    }
  }

  readRawData() {
    const saved = this.store?.setting?.(MUSIC_SETTINGS_KEY, null);
    return saved && typeof saved === 'object' ? saved : null;
  }

  readBuiltinTrack(def) {
    const path = join(this.tracksDir, def.filename);
    if (!existsSync(path)) return null;
    return { ...def, size: statSync(path).size, builtin: true, createdAt: BUILTIN_CREATED_AT };
  }

  writeRawData(data) {
    this.store?.setSetting?.(MUSIC_SETTINGS_KEY, data);
    return data;
  }

  // --- Folder-bound library internals ---

  folderConfig() {
    const saved = this.store?.setting?.(FOLDER_SETTINGS_KEY, null);
    if (!saved || typeof saved !== 'object') return null;
    return typeof saved.root === 'string' && saved.root.trim() ? saved : null;
  }

  // Cheap change detector: root folder mtime + every .m3u8 mtime. Adding/removing audio
  // files touches the folder mtime, editing a playlist touches its own mtime.
  folderSignature(root) {
    const parts = [];
    try { parts.push(String(statSync(root).mtimeMs)); } catch { return 'missing'; }
    for (const name of readdirSync(root)) {
      if (!name.toLowerCase().endsWith(PLAYLIST_FILE_EXT)) continue;
      try {
        const stat = statSync(join(root, name));
        parts.push(`${name}:${stat.mtimeMs}:${stat.size}`);
      } catch {}
    }
    return parts.join('|');
  }

  scanFolder(root) {
    const rootAbs = resolve(root);
    let rootStat;
    try { rootStat = statSync(rootAbs); } catch { throw fail('音乐库文件夹不存在或无法访问'); }
    if (!rootStat.isDirectory()) throw fail('音乐库路径必须是一个文件夹');

    const signature = this.folderSignature(rootAbs);
    if (this._scan && this._scan.root === rootAbs && this._scan.signature === signature) {
      return this._scan;
    }

    const relPaths = [];
    const walk = (dirRel, depth) => {
      let entries;
      try { entries = readdirSync(dirRel ? join(rootAbs, dirRel) : rootAbs, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const relPath = dirRel ? `${dirRel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (depth < MAX_SCAN_DEPTH) walk(relPath, depth + 1);
          continue;
        }
        if (AUDIO_EXT_MIMES[extname(entry.name).toLowerCase()]) relPaths.push(relPath);
      }
    };
    walk('', 0);
    relPaths.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));

    const tracks = [];
    for (const relPath of relPaths) {
      let size = 0;
      try { size = statSync(join(rootAbs, relPath)).size; } catch { continue; }
      const ext = extname(relPath).toLowerCase();
      const { title, artist } = parseTrackName(relPath);
      tracks.push({
        id: trackIdFromRelPath(relPath),
        title,
        artist,
        album: '',
        filename: basename(relPath),
        relPath: normalizeRelPath(relPath),
        mime: AUDIO_EXT_MIMES[ext],
        size,
        durationSec: null,
        builtin: false,
        createdAt: null,
      });
    }

    const byRelPath = new Map(tracks.map(t => [t.relPath.toLowerCase(), t]));
    const playlists = this.readPlaylistFiles(rootAbs, byRelPath);
    this._scan = { root: rootAbs, signature, tracks, playlists };
    return this._scan;
  }

  readPlaylistFiles(root, byRelPath) {
    let names = [];
    try { names = readdirSync(root).filter(n => n.toLowerCase().endsWith(PLAYLIST_FILE_EXT)); } catch { return []; }
    names.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));

    const rootAbs = resolve(root);
    const usedIds = new Set([ALL_PLAYLIST_ID, DEFAULT_PLAYLIST_ID]);
    const playlists = [];
    for (const name of names) {
      let text = '';
      try { text = readFileSync(join(rootAbs, name), 'utf8'); } catch { continue; }
      let id = '';
      const trackIds = [];
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('#')) {
          const header = PLAYLIST_ID_HEADER.exec(line);
          if (header && !id) id = header[1];
          const builtinId = PLAYLIST_BUILTIN_HEADER.exec(line)?.[1];
          if (BUILTIN_TRACK_IDS.includes(builtinId)) trackIds.push(builtinId);
          continue;
        }
        let relPath = normalizeRelPath(line);
        if (/^[a-zA-Z]:\//.test(relPath) || relPath.startsWith('/')) {
          const abs = resolve(relPath);
          if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) continue;
          relPath = normalizeRelPath(relative(rootAbs, abs));
        }
        const track = byRelPath.get(relPath.toLowerCase());
        if (track) trackIds.push(track.id);
      }
      if (!id || usedIds.has(id)) id = 'pl_' + shortHash(name);
      let unique = id;
      for (let n = 2; usedIds.has(unique); n++) unique = `${id}_${n}`;
      usedIds.add(unique);
      const playlistName = basename(name, extname(name));
      playlists.push({
        id: unique,
        name: playlistName,
        customName: true,
        file: name,
        trackIds: [...new Set(trackIds)],
        createdAt: null,
        updatedAt: null,
      });
    }
    return playlists;
  }

  writePlaylistFile(root, playlist, trackById) {
    const lines = ['#EXTM3U', `#STARPORT-ID:${playlist.id}`];
    for (const id of playlist.trackIds) {
      const track = trackById.get(id);
      if (track?.builtin) lines.push('#STARPORT-BUILTIN:' + track.id);
      else if (track?.relPath) lines.push(track.relPath);
    }
    writeFileSync(join(root, playlist.file), lines.join('\n') + '\n', 'utf8');
  }

  pinPlaylistFileId(root, playlist) {
    const path = this.safeFolderPath(root, playlist.file);
    const text = readFileSync(path, 'utf8');
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const index = lines.findIndex(line => PLAYLIST_ID_HEADER.test(line.trim()));
    if (index !== -1 && PLAYLIST_ID_HEADER.exec(lines[index].trim())[1] === playlist.id) return;
    const header = `#STARPORT-ID:${playlist.id}`;
    if (index !== -1) lines[index] = header;
    else lines.splice(lines[0].trim() === '#EXTM3U' ? 1 : 0, 0, header);
    writeFileSync(path, (text.startsWith('\uFEFF') ? '\uFEFF' : '') + lines.join(newline), 'utf8');
    this._scan = null;
  }

  createPlaylistFile(root, name, trackIds, trackById, id = 'pl_' + randomUUID().slice(0, 10)) {
    const safeName = sanitizePlaylistName(name);
    let file = safeName + PLAYLIST_FILE_EXT;
    for (let n = 2; existsSync(join(root, file)); n++) file = `${safeName} (${n})${PLAYLIST_FILE_EXT}`;
    const now = new Date().toISOString();
    const playlist = {
      id,
      name: basename(file, PLAYLIST_FILE_EXT),
      file,
      trackIds: Array.isArray(trackIds) ? [...new Set(trackIds)] : [],
      createdAt: now,
      updatedAt: now,
    };
    this.writePlaylistFile(root, playlist, trackById);
    return playlist;
  }

  safeFolderPath(root, relPath) {
    const rootAbs = resolve(root);
    const abs = resolve(rootAbs, normalizeRelPath(relPath));
    if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) throw fail('非法的音乐库路径');
    return abs;
  }

  loadFolderState() {
    const conf = this.folderConfig();
    if (!conf) return null;
    this.ensureBuiltinTrack();

    let scan;
    let libraryError = '';
    try {
      scan = this.scanFolder(conf.root);
    } catch (err) {
      libraryError = err?.status ? err.message : '音乐库文件夹无法访问';
      scan = { tracks: [], playlists: [] };
    }

    const durations = conf.durations && typeof conf.durations === 'object' ? conf.durations : {};
    const folderTracks = scan.tracks.map(track => {
      const saved = Number(durations[track.id]);
      return {
        ...track,
        durationSec: Number.isFinite(saved) && saved > 0 ? Math.round(saved * 10) / 10 : null,
      };
    });
    const builtinTracks = BUILTIN_TRACKS.map(def => this.readBuiltinTrack(def)).filter(Boolean);
    const tracks = [...folderTracks, ...builtinTracks];
    const trackIds = new Set(tracks.map(t => t.id));
    const playlists = scan.playlists.map(p => ({
      ...p,
      trackIds: p.trackIds.filter(id => trackIds.has(id)),
    }));
    let builtinPlaylist = null;
    if (conf.builtinPlaylist !== null) {
      builtinPlaylist = defaultBuiltinPlaylist();
      const saved = conf.builtinPlaylist;
      if (saved) {
        const name = typeof saved.name === 'string' && saved.name.trim() ? saved.name.trim().slice(0, 60) : DEFAULT_PLAYLIST_NAME;
        builtinPlaylist.name = saved.customName !== true && name === LEGACY_DEFAULT_PLAYLIST_NAME ? DEFAULT_PLAYLIST_NAME : name;
        builtinPlaylist.customName = saved.customName === true || builtinPlaylist.name !== DEFAULT_PLAYLIST_NAME;
        if (Array.isArray(saved.trackIds)) builtinPlaylist.trackIds = [...new Set(saved.trackIds.filter(id => typeof id === 'string'))];
        builtinPlaylist.createdAt = saved.createdAt || builtinPlaylist.createdAt;
        builtinPlaylist.updatedAt = saved.updatedAt || builtinPlaylist.updatedAt;
      }
      playlists.unshift(builtinPlaylist);
    }

    const validPlaylists = new Set([ALL_PLAYLIST_ID, ...playlists.map(p => p.id)]);
    const ps = conf.playerState && typeof conf.playerState === 'object' ? conf.playerState : {};
    const playMode = PLAY_MODES.includes(ps.playMode) ? ps.playMode : 'sequence';
    const activePlaylistId = validPlaylists.has(ps.activePlaylistId) ? ps.activePlaylistId : ALL_PLAYLIST_ID;
    const activeTrackId = activePlaylistId === ALL_PLAYLIST_ID
      ? folderTracks[0]?.id
      : playlists.find(p => p.id === activePlaylistId)?.trackIds.find(id => trackIds.has(id));
    const currentTrackId = trackIds.has(ps.currentTrackId) ? ps.currentTrackId : (activeTrackId || null);
    const volume = Number.isFinite(Number(ps.volume)) ? Math.max(0, Math.min(1, Number(ps.volume))) : 0.72;

    const speakerBindings = {};
    const rawBindings = conf.speakerBindings && typeof conf.speakerBindings === 'object' ? conf.speakerBindings : {};
    for (const [spkId, cfg] of Object.entries(rawBindings)) {
      if (!cfg || typeof cfg !== 'object' || !/^[\w:.-]{1,120}$/.test(spkId)) continue;
      speakerBindings[spkId] = {
        playlistId: validPlaylists.has(cfg.playlistId) ? cfg.playlistId : activePlaylistId,
        playMode: PLAY_MODES.includes(cfg.playMode) ? cfg.playMode : playMode,
        volume: Number.isFinite(Number(cfg.volume)) ? Math.max(0, Math.min(1, Number(cfg.volume))) : volume,
        spatialAudio: cfg.spatialAudio !== false,
        label: typeof cfg.label === 'string' ? cfg.label.trim().slice(0, 60) : '',
      };
    }

    const autoPlayMode = readAutoPlayMode(ps);
    const state = {
      mode: 'folder',
      root: conf.root,
      libraryError,
      tracks,
      playlists,
      builtinPlaylist,
      durations: { ...durations },
      playerState: {
        playMode,
        activePlaylistId,
        currentTrackId,
        volume,
        spatialAudio: ps.spatialAudio !== false,
        autoPlayMode,
        autoPlayInWorld: autoPlayMode !== 'never',
        autoPlayPlaylistId: libraryError && typeof ps.autoPlayPlaylistId === 'string'
          ? ps.autoPlayPlaylistId : resolveAutoPlayPlaylistId(ps.autoPlayPlaylistId, validPlaylists),
        autoPlayTrackId: typeof ps.autoPlayTrackId === 'string' ? ps.autoPlayTrackId : null,
        playing: !!ps.playing,
      },
      speakerBindings,
    };
    if (!libraryError) clearUnavailableAutoPlayTrack(state);
    return state;
  }

  bindLibrary({ root } = {}) {
    const raw = String(root || '').trim().replace(/^["']|["']$/g, '');
    if (!raw) throw fail('请输入音乐库文件夹路径');
    const abs = resolve(raw);
    let stat;
    try { stat = statSync(abs); } catch { throw fail(`文件夹不存在：${abs}`); }
    if (!stat.isDirectory()) throw fail('请选择一个文件夹作为音乐库');
    this.scanFolder(abs);

    const prev = this.folderConfig();
    this.store?.setSetting?.(FOLDER_SETTINGS_KEY, {
      version: FOLDER_VERSION,
      root: abs,
      builtinPlaylist: prev?.builtinPlaylist,
      durations: prev?.durations && typeof prev.durations === 'object' ? prev.durations : {},
      playerState: prev?.playerState && typeof prev.playerState === 'object'
        ? prev.playerState
        : {
            playMode: 'sequence',
            activePlaylistId: ALL_PLAYLIST_ID,
            currentTrackId: null,
            volume: 0.72,
            spatialAudio: true,
            autoPlayMode: 'never',
            autoPlayTrackId: null,
            autoPlayInWorld: false,
            playing: false,
          },
      speakerBindings: prev?.speakerBindings && typeof prev.speakerBindings === 'object' ? prev.speakerBindings : {},
    });
    return this.publicPayload(this.loadState());
  }

  rescanLibrary() {
    this._scan = null;
    return this.publicPayload(this.loadState());
  }

  loadState() {
    const folder = this.loadFolderState();
    if (folder) return folder;
    this.ensureBuiltinTrack();
    const raw = this.readRawData();
    const isLegacyV1 = !!raw && (!raw.builtinSuiteVersion || Number(raw.builtinSuiteVersion) < BUILTIN_SUITE_VERSION);

    let tracks = Array.isArray(raw?.tracks)
      ? raw.tracks.filter(t => t && typeof t.id === 'string' && typeof t.filename === 'string')
      : [];

    if (isLegacyV1) {
      tracks = tracks.filter(t => t.id !== LEGACY_BUILTIN_TRACK_ID);
      try { unlinkSync(join(this.tracksDir, LEGACY_BUILTIN_FILENAME)); } catch {}
    }

    const deletedBuiltinIds = isLegacyV1
      ? []
      : (Array.isArray(raw?.deletedBuiltinIds)
          ? raw.deletedBuiltinIds.filter(id => BUILTIN_TRACKS.some(b => b.id === id))
          : []);

    const missingBuiltins = [];
    for (const def of BUILTIN_TRACKS) {
      if (deletedBuiltinIds.includes(def.id)) continue;
      const builtin = this.readBuiltinTrack(def);
      if (!builtin) continue;
      const existing = tracks.find(t => t.id === def.id);
      if (!existing) {
        missingBuiltins.push(builtin);
      } else {
        existing.builtin = true;
      }
    }
    if (missingBuiltins.length) {
      tracks = [...missingBuiltins, ...tracks];
    }

    // Keep only tracks whose audio file exists on local disk
    tracks = tracks.filter(t => existsSync(join(this.tracksDir, basename(t.filename))));
    const trackIdSet = new Set(tracks.map(t => t.id));
    const seededBuiltinIds = BUILTIN_TRACKS.map(b => b.id).filter(id => trackIdSet.has(id));

    let migratedPlaylistName = false;
    let playlists = Array.isArray(raw?.playlists)
      ? raw.playlists
          .filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && p.name.trim())
          .map(p => {
            let rawIds = Array.isArray(p.trackIds) ? p.trackIds : [];
            if (isLegacyV1 && (p.id === DEFAULT_PLAYLIST_ID || rawIds.includes(LEGACY_BUILTIN_TRACK_ID))) {
              rawIds = [...seededBuiltinIds, ...rawIds.filter(id => id !== LEGACY_BUILTIN_TRACK_ID)];
            }
            let name = p.name.trim().slice(0, 60);
            if (p.id === DEFAULT_PLAYLIST_ID && p.customName !== true && name === LEGACY_DEFAULT_PLAYLIST_NAME) {
              name = DEFAULT_PLAYLIST_NAME;
              migratedPlaylistName = true;
            }
            return {
              id: p.id,
              name,
              customName: p.customName === true || !(p.id === DEFAULT_PLAYLIST_ID && name === DEFAULT_PLAYLIST_NAME),
              trackIds: [...new Set(rawIds.filter(id => trackIdSet.has(id)))],
              createdAt: p.createdAt || new Date().toISOString(),
              updatedAt: p.updatedAt || new Date().toISOString(),
            };
          })
      : null;

    if (!playlists) {
      playlists = [
        {
          id: DEFAULT_PLAYLIST_ID,
          name: DEFAULT_PLAYLIST_NAME,
          customName: false,
          trackIds: seededBuiltinIds.length ? seededBuiltinIds : tracks.slice(0, 5).map(t => t.id),
          createdAt: '2026-11-28T00:00:00.000Z',
          updatedAt: '2026-11-28T00:00:00.000Z',
        },
      ];
    }

    const validPlaylistIds = new Set(['__all__', ...playlists.map(p => p.id)]);
    const ps = raw?.playerState && typeof raw.playerState === 'object' ? raw.playerState : {};
    const playMode = PLAY_MODES.includes(ps.playMode) ? ps.playMode : 'sequence';
    const autoPlayPlaylistId = resolveAutoPlayPlaylistId(ps.autoPlayPlaylistId, validPlaylistIds);
    const activePlaylistId = validPlaylistIds.has(ps.activePlaylistId)
      ? ps.activePlaylistId
      : (playlists[0]?.id || '__all__');
    const currentTrackId = trackIdSet.has(ps.currentTrackId)
      ? ps.currentTrackId
      : (tracks[0]?.id || null);
    const volume = Number.isFinite(Number(ps.volume)) ? Math.max(0, Math.min(1, Number(ps.volume))) : 0.72;
    const spatialAudio = ps.spatialAudio !== false;
    const autoPlayMode = readAutoPlayMode(ps);
    const playing = !!ps.playing;

    const rawBindings = raw?.speakerBindings && typeof raw.speakerBindings === 'object' ? raw.speakerBindings : {};
    const speakerBindings = {};
    for (const [spkId, cfg] of Object.entries(rawBindings)) {
      if (!cfg || typeof cfg !== 'object' || !/^[\w:.-]{1,120}$/.test(spkId)) continue;
      const spkPlaylistId = validPlaylistIds.has(cfg.playlistId) ? cfg.playlistId : activePlaylistId;
      speakerBindings[spkId] = {
        playlistId: spkPlaylistId,
        playMode: PLAY_MODES.includes(cfg.playMode) ? cfg.playMode : playMode,
        volume: Number.isFinite(Number(cfg.volume)) ? Math.max(0, Math.min(1, Number(cfg.volume))) : volume,
        spatialAudio: cfg.spatialAudio !== false,
        label: typeof cfg.label === 'string' ? cfg.label.trim().slice(0, 60) : '',
      };
    }

    const stateObj = {
      mode: 'managed',
      builtinSuiteVersion: BUILTIN_SUITE_VERSION,
      deletedBuiltinIds,
      tracks,
      playlists,
      playerState: {
        playMode,
        activePlaylistId,
        currentTrackId,
        volume,
        spatialAudio,
        autoPlayMode,
        autoPlayInWorld: autoPlayMode !== 'never',
        autoPlayPlaylistId,
        autoPlayTrackId: ps.autoPlayTrackId ?? null,
        playing,
      },
      speakerBindings,
    };
    clearUnavailableAutoPlayTrack(stateObj);
    if (isLegacyV1 || migratedPlaylistName || (raw && autoPlayPlaylistId !== ps.autoPlayPlaylistId)) {
      this.writeRawData(stateObj);
    }
    return stateObj;
  }

  saveState(state) {
    if (state.mode === 'folder') {
      this.store?.setSetting?.(FOLDER_SETTINGS_KEY, {
        version: FOLDER_VERSION,
        root: state.root,
        builtinPlaylist: state.builtinPlaylist,
        durations: state.durations || {},
        playerState: state.playerState,
        speakerBindings: state.speakerBindings,
      });
      return this.publicPayload(state);
    }
    this.writeRawData(state);
    return this.publicPayload(state);
  }

  publicPayload(state = this.loadState()) {
    const folder = state.mode === 'folder';
    const trackIds = new Set(state.tracks.map(t => t.id));
    return {
      bootSessionId: this.bootSessionId,
      shuffleSeed: this.shuffleSeed,
      bootWorldAutoPlayed: this.bootWorldAutoPlayed,
      tracks: state.tracks.map(t => ({
        ...t,
        url: `/api/music/stream?id=${encodeURIComponent(t.id)}`,
      })),
      // Keep unavailable references in settings so a disconnected folder can return later.
      playlists: state.playlists.map(p => folder && p.builtin
        ? { ...p, trackIds: p.trackIds.filter(id => trackIds.has(id)) }
        : p),
      playerState: {
        ...state.playerState,
        autoPlayPlaylistId: resolveAutoPlayPlaylistId(state.playerState.autoPlayPlaylistId,
          new Set([ALL_PLAYLIST_ID, ...state.playlists.map(playlist => playlist.id)])),
        autoPlayTrackId: hasAutoPlayTrack(state, state.playerState.autoPlayTrackId)
          ? state.playerState.autoPlayTrackId : null,
      },
      speakerBindings: state.speakerBindings,
      library: {
        mode: state.mode || 'managed',
        root: state.mode === 'folder' ? state.root : this.musicDir,
        error: state.libraryError || '',
        trackCount: folder ? state.tracks.filter(t => !t.builtin).length : state.tracks.length,
        playlistCount: state.playlists.length,
        allPlaylistId: ALL_PLAYLIST_ID,
        allPlaylistName: ALL_PLAYLIST_NAME,
      },
    };
  }

  updatePlayerAndSpeaker(patch = {}) {
    if (patch.claimBootAutoPlay === true && (this.bootWorldAutoPlayed ||
        (patch.bootSessionId && patch.bootSessionId !== this.bootSessionId))) {
      throw fail('当前启动会话无法领取小星球自动播放', 409);
    }
    const st = this.loadState();
    const enteringShuffle = patch.playMode === 'shuffle' && st.playerState.playMode !== 'shuffle';
    const validPlaylists = new Set(['__all__', ...st.playlists.map(p => p.id)]);
    const validTracks = new Set(st.tracks.map(t => t.id));

    if (patch.playMode !== undefined) {
      if (!PLAY_MODES.includes(patch.playMode)) throw fail('播放模式无效（仅支持 sequence / shuffle / single）');
      st.playerState.playMode = patch.playMode;
    }
    if (patch.activePlaylistId !== undefined) {
      if (!validPlaylists.has(patch.activePlaylistId)) throw fail('指定的歌单不存在');
      st.playerState.activePlaylistId = patch.activePlaylistId;
    }
    if (patch.currentTrackId !== undefined) {
      if (patch.currentTrackId !== null && !validTracks.has(patch.currentTrackId)) throw fail('指定的歌曲不存在');
      st.playerState.currentTrackId = patch.currentTrackId;
    }
    if (patch.volume !== undefined) {
      const v = Number(patch.volume);
      if (!Number.isFinite(v)) throw fail('音量数值无效');
      st.playerState.volume = Math.max(0, Math.min(1, Math.round(v * 1000) / 1000));
    }
    if (patch.spatialAudio !== undefined) {
      st.playerState.spatialAudio = !!patch.spatialAudio;
    }
    const player = st.playerState;
    if (patch.autoPlayMode !== undefined) {
      if (!AUTO_PLAY_MODES.includes(patch.autoPlayMode)) throw fail('自动播放模式无效');
      player.autoPlayMode = patch.autoPlayMode;
    } else if (patch.autoPlayInWorld !== undefined) {
      if (!patch.autoPlayInWorld) player.autoPlayMode = 'never';
      else if (player.autoPlayMode !== 'every-entry') player.autoPlayMode = 'boot-first';
    }
    player.autoPlayInWorld = player.autoPlayMode !== 'never';

    if (patch.autoPlayPlaylistId !== undefined) {
      if (!validPlaylists.has(patch.autoPlayPlaylistId)) throw fail('指定的歌单不存在');
      player.autoPlayPlaylistId = patch.autoPlayPlaylistId;
    }
    if (patch.autoPlayTrackId !== undefined) {
      const id = patch.autoPlayTrackId;
      if (id !== null && id !== '' && !hasAutoPlayTrack(st, id)) throw fail('指定的歌曲不在自动播放歌单中');
      player.autoPlayTrackId = id || null;
    } else if (patch.autoPlayPlaylistId !== undefined) {
      clearUnavailableAutoPlayTrack(st);
    }
    if (patch.autoPlayPlaylistId !== undefined && st.mode === 'folder') {
      const playlist = st.playlists.find(p => p.id === patch.autoPlayPlaylistId);
      if (playlist?.file) this.pinPlaylistFileId(st.root, playlist);
    }
    if (patch.playing !== undefined) {
      st.playerState.playing = !!patch.playing;
    }

    if (typeof patch.speakerId === 'string' && /^[\w:.-]{1,120}$/.test(patch.speakerId)) {
      const prev = st.speakerBindings[patch.speakerId] || {};
      st.speakerBindings[patch.speakerId] = {
        playlistId: validPlaylists.has(patch.speakerPlaylistId)
          ? patch.speakerPlaylistId
          : (patch.activePlaylistId !== undefined ? st.playerState.activePlaylistId : (prev.playlistId || st.playerState.activePlaylistId)),
        playMode: PLAY_MODES.includes(patch.speakerPlayMode)
          ? patch.speakerPlayMode
          : (patch.playMode !== undefined ? st.playerState.playMode : (prev.playMode || st.playerState.playMode)),
        volume: patch.volume !== undefined ? st.playerState.volume : (prev.volume ?? st.playerState.volume),
        spatialAudio: patch.spatialAudio !== undefined ? st.playerState.spatialAudio : (prev.spatialAudio ?? st.playerState.spatialAudio),
        label: typeof patch.speakerLabel === 'string' ? patch.speakerLabel.trim().slice(0, 60) : (prev.label || ''),
      };
    }

    const saved = this.saveState(st);
    if (patch.claimBootAutoPlay === true) {
      this.bootWorldAutoPlayed = true;
      saved.bootWorldAutoPlayed = true;
    }
    if (enteringShuffle) {
      this.shuffleSeed = randomUUID();
      saved.shuffleSeed = this.shuffleSeed;
    }
    return saved;
  }

  createPlaylist({ name, trackIds = [] } = {}) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) throw fail('请输入歌单名称');
    if (cleanName.length > 60) throw fail('歌单名称不能超过 60 个字');
    const st = this.loadState();
    if (st.playlists.length >= 100) throw fail('最多创建 100 个歌单');
    const validTracks = new Set(st.tracks.map(t => t.id));
    if (st.mode === 'folder') {
      const trackById = new Map(st.tracks.map(t => [t.id, t]));
      const wanted = Array.isArray(trackIds) ? trackIds.filter(id => validTracks.has(id)) : [];
      const created = this.createPlaylistFile(st.root, cleanName, wanted, trackById);
      this._scan = null;
      const next = this.loadState();
      return {
        ...this.publicPayload(next),
        createdPlaylist: next.playlists.find(p => p.id === created.id) || created,
      };
    }
    const now = new Date().toISOString();
    const pl = {
      id: 'pl_' + randomUUID().slice(0, 10),
      name: cleanName,
      customName: true,
      trackIds: Array.isArray(trackIds) ? [...new Set(trackIds.filter(id => validTracks.has(id)))] : [],
      createdAt: now,
      updatedAt: now,
    };
    st.playlists.push(pl);
    const payload = this.saveState(st);
    return { ...payload, createdPlaylist: pl };
  }

  updatePlaylist({ id, name, trackIds, addTrackId, removeTrackId } = {}) {
    const st = this.loadState();
    const pl = st.playlists.find(p => p.id === id);
    if (!pl) throw fail('歌单不存在', 404);
    const validTracks = new Set(st.tracks.map(t => t.id));

    if (st.mode === 'folder' && pl.file) {
      const trackById = new Map(st.tracks.map(t => [t.id, t]));
      let file = pl.file;
      if (name !== undefined) {
        const cleanName = String(name || '').trim();
        if (!cleanName) throw fail('歌单名称不能为空');
        if (cleanName.length > 60) throw fail('歌单名称不能超过 60 个字');
        const safeName = sanitizePlaylistName(cleanName);
        let nextFile = safeName + PLAYLIST_FILE_EXT;
        if (nextFile !== file) {
          const otherNames = new Set(readdirSync(st.root).filter(entry => entry !== file).map(entry => entry.toLowerCase()));
          for (let n = 2; otherNames.has(nextFile.toLowerCase()); n++) {
            nextFile = `${safeName} (${n})${PLAYLIST_FILE_EXT}`;
          }
          this.pinPlaylistFileId(st.root, pl);
          renameSync(join(st.root, file), join(st.root, nextFile));
          file = nextFile;
        }
      }
      if (Array.isArray(trackIds)) {
        pl.trackIds = [...new Set(trackIds.filter(tid => validTracks.has(tid)))];
      }
      if (typeof addTrackId === 'string' && validTracks.has(addTrackId) && !pl.trackIds.includes(addTrackId)) {
        pl.trackIds.push(addTrackId);
      }
      if (typeof removeTrackId === 'string') {
        pl.trackIds = pl.trackIds.filter(tid => tid !== removeTrackId);
      }
      if (Array.isArray(trackIds) || typeof addTrackId === 'string' || typeof removeTrackId === 'string') {
        this.writePlaylistFile(st.root, { id: pl.id, file, trackIds: pl.trackIds }, trackById);
      }
      this._scan = null;
      const next = this.loadState();
      const payload = st.playerState.autoPlayTrackId !== next.playerState.autoPlayTrackId
        ? this.saveState(next) : this.publicPayload(next);
      return { ...payload, updatedPlaylistId: pl.id };
    }

    if (name !== undefined) {
      const cleanName = String(name || '').trim();
      if (!cleanName) throw fail('歌单名称不能为空');
      if (cleanName.length > 60) throw fail('歌单名称不能超过 60 个字');
      pl.name = cleanName;
      pl.customName = true;
    }
    if (Array.isArray(trackIds)) {
      pl.trackIds = [...new Set(trackIds.filter(tid => validTracks.has(tid)))];
    }
    if (typeof addTrackId === 'string' && validTracks.has(addTrackId)) {
      if (!pl.trackIds.includes(addTrackId)) pl.trackIds.push(addTrackId);
    }
    if (typeof removeTrackId === 'string') {
      pl.trackIds = pl.trackIds.filter(tid => tid !== removeTrackId);
    }
    pl.updatedAt = new Date().toISOString();
    if (id === st.playerState.autoPlayPlaylistId && (Array.isArray(trackIds) || removeTrackId !== undefined)) {
      // Folder-backed built-in playlists may contain temporarily unavailable tracks.
      if (!pl.trackIds.includes(st.playerState.autoPlayTrackId)) st.playerState.autoPlayTrackId = null;
    }
    const payload = this.saveState(st);
    return pl.builtin ? { ...payload, updatedPlaylistId: pl.id } : payload;
  }

  deletePlaylist({ id } = {}) {
    const st = this.loadState();
    if (id === st.playerState.autoPlayPlaylistId) {
      throw fail('当前歌单被设为自动播放歌单，不能删除；请先切换自动播放歌单后再删除');
    }
    const idx = st.playlists.findIndex(p => p.id === id);
    if (idx < 0) throw fail('歌单不存在', 404);
    if (st.mode === 'folder' && st.playlists[idx].file) {
      const [removed] = st.playlists.splice(idx, 1);
      try {
        unlinkSync(this.safeFolderPath(st.root, removed.file));
      } catch (err) {
        if (err?.code !== 'ENOENT') throw fail('删除文件失败：' + (err?.message || err));
      }
      this._scan = null;
      return this.publicPayload(this.loadState());
    }
    st.playlists.splice(idx, 1);
    if (st.mode === 'folder') st.builtinPlaylist = null;
    if (st.playerState.activePlaylistId === id) {
      st.playerState.activePlaylistId = st.playlists[0]?.id || '__all__';
    }
    for (const spk of Object.values(st.speakerBindings)) {
      if (spk.playlistId === id) spk.playlistId = st.playerState.activePlaylistId;
    }
    return this.saveState(st);
  }

  registerUploadedBuffer({ buffer, filename, title, artist, durationSec, playlistId }) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 32) throw fail('音频文件内容为空或已损坏');
    if (buffer.length > 120 * 1024 * 1024) throw fail('单首音频文件最大支持 120 MB');
    const ext = sanitizeAudioExt(filename);

    // Folder-bound library: an import is a real file dropped into the library folder.
    const current = this.loadState();
    if (current.mode === 'folder') {
      const rawName = basename(String(filename || '')).replace(/[\\/:*?"<>|]/g, ' ').trim();
      const stem = (rawName ? basename(rawName, extname(rawName)) : '').trim() || '未命名曲目';
      let diskName = `${stem}${ext}`;
      for (let n = 2; existsSync(join(current.root, diskName)); n++) diskName = `${stem} (${n})${ext}`;
      writeFileSync(join(current.root, diskName), buffer);
      this._scan = null;
      let next = this.loadState();
      const track = next.tracks.find(t => !t.builtin && t.relPath?.toLowerCase() === diskName.toLowerCase());
      if (track) {
        if (Number.isFinite(Number(durationSec)) && Number(durationSec) > 0) {
          next.durations[track.id] = Math.round(Number(durationSec) * 10) / 10;
        }
        if (!next.playerState.currentTrackId) next.playerState.currentTrackId = track.id;
        if (playlistId && playlistId !== ALL_PLAYLIST_ID) {
          const target = next.playlists.find(p => p.id === playlistId);
          if (target && !target.trackIds.includes(track.id)) {
            target.trackIds.push(track.id);
            target.updatedAt = new Date().toISOString();
            if (target.file) {
              this.writePlaylistFile(next.root, target, new Map(next.tracks.map(t => [t.id, t])));
              this._scan = null;
            }
          }
        }
        this.saveState(next);
        next = this.loadState();
      }
      const uploaded = next.tracks.find(t => t.id === track?.id) || null;
      return {
        ...this.publicPayload(next),
        uploadedTrack: uploaded ? { ...uploaded, url: `/api/music/stream?id=${encodeURIComponent(uploaded.id)}` } : null,
      };
    }

    const id = 'trk_' + randomUUID().slice(0, 12);
    const diskName = `${id}${ext}`;
    const fullPath = join(this.tracksDir, diskName);
    writeFileSync(fullPath, buffer);

    const st = this.loadState();
    const track = {
      id,
      title: (typeof title === 'string' && title.trim() ? title.trim() : defaultTitleFromFilename(filename)).slice(0, 80),
      artist: typeof artist === 'string' ? artist.trim().slice(0, 60) : '本地导入',
      filename: diskName,
      mime: AUDIO_EXT_MIMES[ext],
      size: buffer.length,
      durationSec: Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Math.round(Number(durationSec) * 10) / 10 : null,
      builtin: false,
      createdAt: new Date().toISOString(),
    };
    st.tracks.push(track);

    if (playlistId && playlistId !== '__all__') {
      const pl = st.playlists.find(p => p.id === playlistId);
      if (pl && !pl.trackIds.includes(id)) {
        pl.trackIds.push(id);
        pl.updatedAt = new Date().toISOString();
      }
    }
    if (!st.playerState.currentTrackId) {
      st.playerState.currentTrackId = id;
    }
    const payload = this.saveState(st);
    return { ...payload, uploadedTrack: { ...track, url: `/api/music/stream?id=${encodeURIComponent(id)}` } };
  }

  uploadSingle({ filename, title, artist, durationSec, playlistId, dataBase64 } = {}) {
    if (typeof dataBase64 !== 'string' || !dataBase64.length) throw fail('缺少音频数据');
    const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    return this.registerUploadedBuffer({ buffer: buf, filename, title, artist, durationSec, playlistId });
  }

  uploadChunk({ uploadId, index = 0, dataBase64 } = {}) {
    const uid = typeof uploadId === 'string' && /^[\w-]{6,64}$/.test(uploadId) ? uploadId : '';
    if (!uid) throw fail('上传会话标识无效');
    if (typeof dataBase64 !== 'string' || !dataBase64.length) throw fail('分片数据为空');
    const tmpFile = join(this.uploadsDir, `${uid}.part`);
    const chunk = Buffer.from(dataBase64, 'base64');
    if (Number(index) === 0) {
      writeFileSync(tmpFile, chunk);
    } else {
      if (!existsSync(tmpFile)) throw fail('上传分片顺序异常，请重新上传');
      const curSize = statSync(tmpFile).size;
      if (curSize + chunk.length > 120 * 1024 * 1024) {
        try { unlinkSync(tmpFile); } catch {}
        throw fail('单首音频文件最大支持 120 MB');
      }
      appendFileSync(tmpFile, chunk);
    }
    return { ok: true, uploadId: uid, receivedBytes: statSync(tmpFile).size };
  }

  completeChunkedUpload({ uploadId, filename, title, artist, durationSec, playlistId } = {}) {
    const uid = typeof uploadId === 'string' && /^[\w-]{6,64}$/.test(uploadId) ? uploadId : '';
    const tmpFile = uid ? join(this.uploadsDir, `${uid}.part`) : '';
    if (!tmpFile || !existsSync(tmpFile)) throw fail('未找到待合并的上传音频文件');
    let buf;
    try {
      buf = readFileSync(tmpFile);
    } finally {
      try { unlinkSync(tmpFile); } catch {}
    }
    return this.registerUploadedBuffer({ buffer: buf, filename, title, artist, durationSec, playlistId });
  }

  updateTrack({ id, title, artist, durationSec } = {}) {
    const st = this.loadState();
    const tr = st.tracks.find(t => t.id === id);
    if (!tr) throw fail('歌曲不存在', 404);
    if (st.mode === 'folder') {
      if (durationSec !== undefined && Number.isFinite(Number(durationSec)) && Number(durationSec) > 0) {
        st.durations[id] = Math.round(Number(durationSec) * 10) / 10;
        this.saveState(st);
        return this.publicPayload(st);
      }
      throw fail('文件夹曲库的歌名来自文件名，请在资源管理器里改名后点「重新扫描」');
    }
    if (title !== undefined) {
      const clean = String(title || '').trim();
      if (!clean) throw fail('歌曲名称不能为空');
      tr.title = clean.slice(0, 80);
    }
    if (artist !== undefined) {
      tr.artist = String(artist || '').trim().slice(0, 60);
    }
    if (durationSec !== undefined && Number.isFinite(Number(durationSec)) && Number(durationSec) > 0) {
      tr.durationSec = Math.round(Number(durationSec) * 10) / 10;
    }
    return this.saveState(st);
  }

  deleteTrack({ id, deleteFile = false } = {}) {
    const st = this.loadState();
    const idx = st.tracks.findIndex(t => t.id === id);
    if (idx < 0) throw fail('歌曲不存在', 404);
    if (st.playerState.autoPlayTrackId === id) st.playerState.autoPlayTrackId = null;

    if (st.mode === 'folder') {
      const removed = st.tracks[idx];
      if (removed.builtin) throw fail('星港内置原声独立于外部文件夹，不能删除文件；如需从歌单移除请点「移出歌单」');
      if (!deleteFile) throw fail('要从歌单里移除请用「移出歌单」；彻底删除请确认删除本地文件');
      try {
        unlinkSync(this.safeFolderPath(st.root, removed.relPath));
      } catch (err) {
        if (err?.code !== 'ENOENT') throw fail('删除文件失败：' + (err?.message || err));
      }
      if (st.builtinPlaylist?.trackIds.includes(id)) {
        st.builtinPlaylist.trackIds = st.builtinPlaylist.trackIds.filter(tid => tid !== id);
        st.builtinPlaylist.updatedAt = new Date().toISOString();
      }
      if (st.playerState.currentTrackId === id) st.playerState.currentTrackId = null;
      delete st.durations[id];
      this.saveState(st);
      const trackById = new Map(st.tracks.map(t => [t.id, t]));
      try {
        for (const pl of st.playlists) {
          if (!pl.file || !pl.trackIds.includes(id)) continue;
          pl.trackIds = pl.trackIds.filter(tid => tid !== id);
          this.writePlaylistFile(st.root, pl, trackById);
        }
      } finally {
        this._scan = null;
      }
      return this.publicPayload(this.loadState());
    }

    const [removed] = st.tracks.splice(idx, 1);
    if (BUILTIN_TRACKS.some(b => b.id === removed.id)) {
      if (!Array.isArray(st.deletedBuiltinIds)) st.deletedBuiltinIds = [];
      if (!st.deletedBuiltinIds.includes(removed.id)) st.deletedBuiltinIds.push(removed.id);
    } else {
      try { unlinkSync(join(this.tracksDir, basename(removed.filename))); } catch {}
    }
    for (const pl of st.playlists) {
      pl.trackIds = pl.trackIds.filter(tid => tid !== id);
    }
    if (st.playerState.currentTrackId === id) {
      st.playerState.currentTrackId = st.tracks[0]?.id || null;
    }
    return this.saveState(st);
  }

  restoreBuiltinTrack() {
    const st = this.loadState();
    if (st.mode === 'folder') {
      const now = new Date().toISOString();
      if (!st.builtinPlaylist) {
        st.builtinPlaylist = defaultBuiltinPlaylist(now);
        st.playlists.unshift(st.builtinPlaylist);
      } else {
        const playlist = st.builtinPlaylist;
        playlist.trackIds = [...new Set([...playlist.trackIds, ...BUILTIN_TRACK_IDS])];
        playlist.updatedAt = now;
      }
      return this.saveState(st);
    }
    st.deletedBuiltinIds = [];
    this.writeRawData(st);
    const next = this.loadState();
    const targetPl = next.playlists.find(p => p.id === DEFAULT_PLAYLIST_ID) || next.playlists[0];
    if (targetPl) {
      const builtinIds = BUILTIN_TRACKS.map(b => b.id).filter(id => next.tracks.some(t => t.id === id));
      targetPl.trackIds = [...new Set([...builtinIds, ...targetPl.trackIds])];
    }
    return this.saveState(next);
  }

  streamTrack(trackId, request = {}) {
    if (request.url?.searchParams?.get('builtin') === '1') {
      const track = BUILTIN_TRACKS.find(entry => entry.id === trackId);
      if (!track) throw fail('内置音频曲目不存在', 404);
      return this.streamFile(join(BUNDLED_MUSIC_DIR, track.filename), track.mime, request);
    }
    const state = this.loadState();
    const track = state.tracks.find(entry => entry.id === trackId);
    if (!track) throw fail('音频曲目不存在', 404);
    const fullPath = state.mode === 'folder' && !track.builtin
      ? this.safeFolderPath(state.root, track.relPath)
      : join(this.tracksDir, basename(track.filename));
    const mime = track.mime || AUDIO_EXT_MIMES[extname(track.filename).toLowerCase()] || 'audio/mpeg';
    return this.streamFile(fullPath, mime, request);
  }

  streamFile(fullPath, mime, request) {
    if (!existsSync(fullPath)) throw fail('本地音频文件缺失', 404);
    const total = statSync(fullPath).size;

    // Support HTTP Range header (when forwarded) or ?range=start-end query slicing;
    // omit Accept-Ranges on 200 when headers aren't forwarded so Chromium caches full local buffer for instant seek.
    const queryRange = request?.url?.searchParams?.get('range') || '';
    const rangeSpec = request?.headers?.range
      ? String(request.headers.range).trim()
      : (queryRange ? `bytes=${queryRange}` : '');
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeSpec);
    if (m) {
      const start = m[1] ? Math.min(total - 1, parseInt(m[1], 10)) : 0;
      const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
      if (start <= end && start >= 0) {
        const len = end - start + 1;
        const buf = Buffer.allocUnsafe(len);
        const fd = openSync(fullPath, 'r');
        try { readSync(fd, buf, 0, len, start); } finally { closeSync(fd); }
        return {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(len),
          },
          body: buf,
        };
      }
    }

    return {
      status: 200,
      headers: {
        'Content-Type': mime,
        ...(request?.headers ? { 'Accept-Ranges': 'bytes' } : {}),
        'Content-Length': String(total),
      },
      body: readFileSync(fullPath),
    };
  }

  async handle(path, method, read, request = {}) {
    if (path === '/api/music/state') {
      if (method === 'GET') return { status: 200, data: this.publicPayload() };
      if (method === 'PATCH') return { status: 200, data: this.updatePlayerAndSpeaker(await read()) };
      throw fail('请求方法无效', 405);
    }
    if (path === '/api/music/playlists') {
      if (method === 'POST') return { status: 200, data: this.createPlaylist(await read()) };
      if (method === 'PATCH') return { status: 200, data: this.updatePlaylist(await read()) };
      if (method === 'DELETE') return { status: 200, data: this.deletePlaylist(await read()) };
      throw fail('请求方法无效', 405);
    }
    if (path === '/api/music/tracks') {
      if (method === 'POST') return { status: 200, data: this.uploadSingle(await read()) };
      if (method === 'PATCH') return { status: 200, data: this.updateTrack(await read()) };
      if (method === 'DELETE') return { status: 200, data: this.deleteTrack(await read()) };
      throw fail('请求方法无效', 405);
    }
    if (path === '/api/music/library') {
      if (method === 'GET') return { status: 200, data: { library: this.publicPayload().library } };
      if (method === 'POST') return { status: 200, data: this.bindLibrary(await read()) };
      throw fail('请求方法无效', 405);
    }
    if (path === '/api/music/library/rescan' && method === 'POST') {
      await read();
      return { status: 200, data: this.rescanLibrary() };
    }
    if (path === '/api/music/tracks/restore-builtin' && method === 'POST') {
      await read();
      return { status: 200, data: this.restoreBuiltinTrack() };
    }
    if (path === '/api/music/upload-chunk' && method === 'POST') {
      return { status: 200, data: this.uploadChunk(await read()) };
    }
    if (path === '/api/music/upload-complete' && method === 'POST') {
      return { status: 200, data: this.completeChunkedUpload(await read()) };
    }
    if (path === '/api/music/stream' && method === 'GET') {
      const id = request.url?.searchParams?.get('id') || '';
      return this.streamTrack(id, request);
    }
    throw fail('未知音乐接口', 404);
  }
}

export const MUSIC_ROUTES = [
  '/api/music/state',
  '/api/music/library',
  '/api/music/library/rescan',
  '/api/music/playlists',
  '/api/music/tracks',
  '/api/music/tracks/restore-builtin',
  '/api/music/upload-chunk',
  '/api/music/upload-complete',
  '/api/music/stream',
];

export const name = 'music-library';
export const inject = ['store', 'routes'];
export function apply(ctx) {
  const music = new MusicPlayerService(ctx.store);
  for (const path of MUSIC_ROUTES) {
    ctx.effect(
      () => ctx.routes.add(path, (method, read, request) => music.handle(path, method, read, request)),
      'route ' + path
    );
  }
  ctx.effect(() => () => music.close(), 'music close');
}
