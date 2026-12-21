import { requestLifetime } from '../shell/request-lifetime.js';
import { createClipLoader, createSafetyLimiter, TIER_1_CLIPS, TIER_2_CLIPS } from './sound-bank.js';
import { effectClips, previewClips, voiceClips } from './sound-cues.js';

// Root pitch, beat, vowels, vocal tract scale, attack, breath and onset sequence.
const instruments = {
  deepseek: [1.14, .142, 'oia', 1.07, .021, .08, 'pwy'],
  claude: [.99, .172, 'oea', .91, .032, .16, 'hwm'],
  chatgpt: [1.08, .132, 'eio', 1.03, .012, .04, 'ktp'],
  gemini: [1.27, .108, 'aei', 1.17, .019, .08, 'ypt'],
  grok: [.88, .119, 'oae', .95, .014, .05, 'bkp'],
  kimi: [1.34, .161, 'iue', 1.09, .034, .18, 'fhy'],
  qwen: [1.17, .134, 'eao', .97, .023, .12, 'whk'],
  glm: [.94, .112, 'uoa', .87, .011, .04, 'tkm'],
  hunyuan: [1.43, .179, 'uai', 1.14, .039, .14, 'yhn'],
  minimax: [1.49, .101, 'aoi', 1.19, .014, .06, 'pyt'],
};
const aliases = { xiaofeiyu: 'deepseek', gpt: 'chatgpt', openai: 'chatgpt', doubao: 'minimax', codex: 'chatgpt', antigravity: 'gemini' };
const hashKey = value => [...String(value || '')].reduce((hash, ch) => (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0, 0);
function canonicalIdentity(identity) {
  const key = String(identity || '').toLowerCase().replace(/_idle$/, '');
  return Object.hasOwn(aliases, key) ? aliases[key] : key;
}
function instrument(identity) {
  const key = canonicalIdentity(identity);
  return Object.hasOwn(instruments, key) ? instruments[key] : undefined;
}
function voiceTimbre(identity) {
  const hash = hashKey(identity);
  return instrument(identity) ?? [
    .81 + (hash % 49) / 100, .123 + ((hash >>> 5) % 53) / 1000,
    ['eau', 'iou', 'oae', 'uie', 'aeo'][hash % 5],
    .86 + ((hash >>> 8) % 29) / 100, .018 + ((hash >>> 12) % 21) / 1000,
    .05 + ((hash >>> 16) % 9) / 100,
  ];
}
export function voiceProfile(identity) {
  const [pitchScale, cadence, , , attack] = voiceTimbre(identity);
  return { pitchScale, cadence, waveform: attack < .027 ? 'triangle' : 'sine' };
}

// Approximate first and second vowel formants in Hz. Interpolate during each syllable.
const vowels = { a: [740, 1330], e: [510, 1980], i: [345, 2450], o: [500, 1000], u: [350, 810] };

// Semitone contour, final glide, duration scale, gain scale.
const gestures = {
  pat: [[0, 5, 2], 1.04, .92, .9], tietie: [[-4, 3, 7], 1.14, 1.30, .82],
  patBack: [[-3, 1, -2], .97, 1.31, .69],
  shareOnigiri: [[-2, 2, 4], .98, 1.14, .77],
  stepPractice: [[0, 7, 4], 1.04, .85, .78],
  pajamaDance: [[2, 7, 12], 1.06, .79, .82],
  airBullet: [[-6, 9, -1], .90, .82, .80],
  friendTrain: [[-2, 5, 9], 1.03, 1.01, .82],
  highFive: [[4, 9, 7], 1.05, .81, .84],
  reversePat: [[-1, 4, 2], .98, 1.23, .75],
  sofaInvite: [[-4, 0, 5], 1.04, 1.34, .72],
  lateNightCare: [[-3, -5, -7], .96, 1.56, .62],
  tailWag: [[1, 7, 5], 1.07, .84, .77],
  tease_playful: [[3, -1, 8], 1.09, .77, .82],
  tease_warning: [[1, -2, -5], .94, 1.05, .78],
  retaliation: [[-5, 4, 8], .96, .73, .85],
  sulking: [[-1, -4, -8], .93, 1.25, .70],
  beckon: [[-2, 2, 7], 1.05, 1.13, .75],
  trainJoin: [[0, 4, 9], 1.08, .84, .79],
  maxPat: [[2, 9, 14], 1.03, 1.26, .88],
  inviteMusic: [[0, 4, 9], 1.02, 1.40, .79], inviteGames: [[-2, 5, 10], 1.08, .83, .85],
  nudge: [[-5, 3, 0], 1.09, .72, .83], nudge_blocked: [[-7, -11, -12], .90, .70, .70],
  contest: [[-3, -5, 2], 1.08, 1.06, .85], greet: [[0, 4, 7], 1.06, .91, .80],
  social: [[-2, 5, 3], 1.05, .89, .74], idle: [[-5, 0, -3], .99, 1.36, .64],
  levelUp: [[0, 7, 16], 1.04, 1.58, .91], workDone: [[3, 7, 0], .99, 1.34, .80],
};
export const voiceIdentities = Object.keys(instruments);
export const voiceActions = Object.keys(gestures);
const signatures = voiceIdentities.map(identity => 'sig_' +
  ({ deepseek: 'xiaofeiyu', chatgpt: 'gpt' }[identity] ?? identity));

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const pentatonic = [0, 2, 4, 7, 9];
const interval = steps => 2 ** (steps / 12);

// Match the original slope at 880 Hz, then approach the ceiling without flattening glides.
const softenHighPitch = hz => hz <= 880 ? hz : 880 - 160 * Math.expm1((880 - hz) / 160);

export function voicePlan(identity, action = 'greet', level = 1, { profile = {}, random = () => .5 } = {}) {
  level = Number.isFinite(level) ? clamp(Math.trunc(level), 1, 5) : 1;
  const [pitch, cadence, vowelsUsed, shift, attack, air, onsets = 'mhp'] = voiceTimbre(identity);
  const positive = (value, fallback) => Number.isFinite(value) && value > 0 ? value : fallback;
  const [steps, glide, length, strength] = Object.hasOwn(gestures, action) ? gestures[action] : gestures.greet;
  const familiarLift = level >= 5 && ['tietie', 'pat'].includes(action) ? 2 : 0;
  const count = level >= 4 ? 4 : level >= 2 ? 3 : 2;
  const beat = clamp(positive(profile?.cadence, cadence) * Math.sqrt(length), .088, .215);
  const root = clamp(370 * clamp(positive(profile?.pitchScale, pitch), .55, 1.6), 220, 620);
  const brightness = profile?.waveform === 'sine' ? .98 : 1;
  const spread = clamp(1.18 - (root - 290) / 720, .72, 1);
  let at = 0;
  const syllables = Array.from({ length: count }, (_, i) => {
    const tail = i === count - 1;
    const duration = beat * (tail ? 1.22 + level * .022 : i % 2 ? .72 : .94);
    const vowel = (i + (level >= 5 ? 1 : 0)) % 3;
    const onset = onsets[vowel];
    const semitones = tail ? steps[2] + familiarLift : steps[Math.min(i, 1)] + (i === 2 ? -2 : 0);
    const fundamental = root * interval(semitones * spread);
    const hz = softenHighPitch(fundamental);
    const endHz = softenHighPitch(fundamental * (tail ? glide : 1.025));
    const bend = ['p', 'b'].includes(onset) ? .79 : onset === 'm' || onset === 'n' ? .94 : .98;
    const crest = softenHighPitch(fundamental * (tail && glide < 1 ? 1.012 : 1.055));
    const curve = [[0, softenHighPitch(fundamental * bend)], [.23, crest], [.56, hz], [.94, endHz]];
    const top = Math.max(hz, endHz, crest) * 1.16;
    const from = vowels[vowelsUsed[vowel]], to = vowels[vowelsUsed[(vowel + 1) % 3]];
    const scale = shift * brightness;
    const f1 = [Math.max(top, from[0] * scale), Math.max(top + 15, (.56 * from[0] + .44 * to[0]) * scale)];
    const f2 = [Math.max(f1[0] + 480, from[1] * scale),
      Math.max(f1[1] + 490, (.65 * from[1] + .35 * to[1]) * scale)];
    const unit = { at, duration, hz, endHz, curve, onset, formants: [f1, f2],
      attack: Math.min(attack, duration * .29), gain: strength * (tail ? .92 : 1),
      air: air * (i % 2 ? .7 : 1) };
    at += duration + (tail ? 0 : .016 + attack * .32 + (i % 2 ? .018 : .004) + .006 * random());
    return unit;
  });
  return { syllables, duration: at, cutoff: 3900 * shift * brightness,
    // Airy lips favour a round core. Plucked consonants retain more upper partials.
    rolloff: 'hfmn'.includes(onsets[0]) ? 1.95 : 'tk'.includes(onsets[0]) ? 1.50 : 1.72,
    waveform: profile?.waveform ?? voiceProfile(identity).waveform };
}

// Frequencies in a bend are reached at fractions of the note's duration.
const tone = (start, end, duration, gain, at = 0, style = {}) =>
  ({ start, bends: [[.72, end]], duration, gain, at, cutoff: 2900, ...style });
const air = (cutoff, endCutoff, duration, gain, at = 0, style = {}) =>
  ({ cutoff, endCutoff, duration, gain, at, attack: .009, ...style });
const felt = (hz, gain, at = 0) => [
  tone(hz, hz * .74, .115, gain, at, { bends: [[.21, hz * 1.08], [.82, hz * .74]], hold: .065, cutoff: 1850 }),
  air(2950, 840, .048, gain * .92, at, { attack: .004 }),
];
const mallet = (hz, gain, at = 0, duration = .095) =>
  tone(hz, hz * .96, duration, gain, at, { fm: { ratio: 3, index: .56, decay: .030 }, attack: .003 });
const tap = (hz, gain, at = 0) => air(5600, 2100, .035, gain, at,
  { attack: .002, band: hz, endBand: hz * .7, q: .95 });
const silk = (from, to, duration, gain, at = 0, style = {}) =>
  air(5700, 3800, duration, gain, at, { band: from, endBand: to, q: 3.5, attack: duration * .16, sustain: .55, ...style });
const rubber = (from, middle, end, duration, gain, at = 0, depth = 28) =>
  tone(from, end, duration, gain, at, { bends: [[.18, middle], [.61, end * 1.13], [.94, end]],
    hold: duration * .48, wobble: { rate: 10, depth }, fm: { ratio: 2, index: .32, decay: .037 } });

// One pentatonic collection for the entire room. Degrees may span octaves.
const bellRoot = 523.2511;
function bellHz(degree) {
  const octave = Math.floor(degree / pentatonic.length);
  return bellRoot * 2 ** octave * interval(pentatonic[degree - octave * pentatonic.length]);
}
const star = (degree, at, gain, duration = .135, pan = 0) => ({
  degree, pan, start: bellHz(degree), at, gain, duration, bends: [], cutoff: 7450, attack: .003,
  fm: { ratio: 2, index: .68, decay: .041 },
});
const rugFootstep = [tone(178, 119, .062, .238, 0, { cutoff: 1100 }), air(1480, 420, .075, .476)];
const effects = {
  footstep: [mallet(273, .295, 0, .061), tap(1820, .76), air(1920, 640, .051, .398, .018)],
  sit: [...felt(201, .30), silk(920, 470, .105, .25, .024)],
  pat: [...felt(292, .425), tap(1740, .39), star(1, .048, .092)],
  tease: [rubber(334, 506, 303, .10, .33, 0, 15), tap(2480, .38), star(1, .057, .074)],
  nudge: [mallet(323, .25), ...felt(204, .18, .029)],
  nudge_blocked: [...felt(182, .34), mallet(243, .16, .054)],
  skid: [silk(2780, 960, .16, .58), rubber(650, 1050, 426, .157, .17, .018, 12)],
  dash: [silk(610, 2810, .17, .90), tone(285, 640, .124, .14, .01, { attack: .019, hold: .057 })],
  land: [...felt(178, .33), mallet(280, .13, .038, .068)],
  comic_land: [...felt(146, .39), rubber(286, 514, 224, .175, .22, .028)],
  highFive: [tap(2950, 1.15), ...felt(251, .31), tap(1920, .65, .017), star(3, .044, .085)],
  tailWag: [silk(790, 1840, .106, .90), silk(1980, 840, .120, .78, .107), mallet(399, .214, .132)],
  ui: [mallet(464, .412, 0, .063), star(3, .028, .103, .091)],
  // The two scrapes coincide with the visible dust kicks. The horn gathers pitch between them.
  bull_charge_windup: [tone(138, 343, .592, .205, 0, { attack: .102, hold: .24,
    bends: [[.24, 155], [.55, 203], [.85, 267], [.98, 343]], fm: { ratio: 1, index: 1.3, decay: .25 } }),
    ...felt(168, .235, .128), silk(1090, 560, .096, .68, .128),
    ...felt(202, .29, .412), silk(1500, 670, .116, .84, .412), star(4, .538, .082, .08)],
  bull_charge_rush: [silk(560, 2510, .88, .98, 0, { tremolo: 8.5 }),
    ...[.02, .167, .292, .397].map((at, i) => mallet(196 + 19 * i, .24 - i * .023, at, .071))],
  bull_charge_catch: [...felt(193, .28), rubber(171, 531, 412, .221, .32, .018, 41)],
  bull_charge_loop: [silk(900, 900, 3.23, 1.05, 0, { attack: .084, tremolo: 6.7 })],
  bull_charge_impact: [tone(159, 59, .22, .395, 0, { attack: .003, hold: .15 }),
    tap(2480, .815), air(4800, 540, .088, .475), rubber(238, 478, 196, .188, .21, .055),
    ...[4, 7, 5, 2].map((n, i) => star(n, .096 + i * .039, .113 - i * .012, .165, [-.30, .19, .32, -.13][i]))],
  dizzy_stars: [4, 6, 8, 7, 5, 3, 6].map((n, i) => star(n, i * .086, .260 - i * .015, .175, .34 * Math.sin(i * Math.PI / 3))),
  show_windup: [silk(770, 1990, .174, .67), rubber(191, 327, 291, .144, .18, 0, 12)],
  slap_launch: [tap(3110, .82), air(5730, 840, .059, .61, 0, { attack: .002 }),
    ...felt(259, .28), tone(380, 1490, .285, .205, .038, { bends: [[.25, 605], [.78, 1490], [.99, 1140]], hold: .12 }),
    silk(1090, 3380, .27, .69, .037)],
  bonk_flatten: [mallet(343, .465, 0, .109), tap(2600, .94), ...felt(150, .19, .014),
    rubber(202, 498, 184, .34, .30, .076, 85)],
  tackle_pin: [...felt(166, .343), air(2220, 380, .183, .607, .008, { attack: .018 }),
    rubber(207, 282, 156, .14, .16, .063, 17)],
  chase_bonk: [mallet(398, .36), tap(2310, .93), ...felt(178, .19, .025), star(3, .054, .079)],
  chase_miss: [silk(1410, 3280, .204, .79), tone(511, 280, .266, .225, .024,
    { bends: [[.27, 970], [.49, 892], [.97, 280]], hold: .144 })],
  patBack: [...[0,.50,1.03].flatMap((at,i) => [...felt(204+i*9,.27-i*.015,at),
    silk(780,460,.10,.18,at+.025)]), star(0,1.09,.075,.19)],
  riceBite: [rubber(245,388,177,.13,.26,0,10), air(1300,480,.09,.23,.04),
    rubber(193,273,207,.12,.17,.19,9), ...felt(177,.10,.34)],
  airPuff: [rubber(183,340,214,.12,.27), silk(630,1830,.34,.63,.06),
    star(2,.18,.07), ...felt(151,.24,.63), air(1780,440,.10,.32,.63)],
  trainWhistle: [air(1900,790,.16,.25), tone(402,441,.34,.19,.035,{attack:.046}),
    tone(504,552,.32,.13,.05,{attack:.052}), ...[.40,.57,.74].flatMap(at=>felt(212,.17,at)), star(3,.81,.09)],
  stepPractice: [mallet(294,.31), ...felt(202,.16,.04), mallet(370,.28,.52), star(3,.60,.095)],
  pajamaDance: [...[0,.22,.48,.72].flatMap((at,i)=>felt(178+i*13,.21,at)),
    ...[0,2,3,5].map((n,i)=>star(n,.80+i*.083,.13-i*.014))],
  sofaPat: [...felt(167,.30), ...felt(180,.25,.27), star(1,.36,.10,.20)],
  trainJoin: [rubber(217,401,273,.16,.26), star(1,.09,.10),star(3,.20,.12)],
  trainRally: [mallet(330,.26),mallet(415,.24,.13),star(2,.27,.17,.20)],
  greetWave: [silk(760,1390,.19,.33),silk(1200,620,.14,.23,.18),star(2,.22,.11)],
  beckon: [mallet(392,.26,0,.13),mallet(523,.22,.21,.16)],
  syncMusic: [star(0,0,.064,.32),star(3,.07,.047,.35)],
  workDoneChime: [mallet(392,.23),star(1,.12,.15),star(3,.25,.14,.23)],
  levelUpChime: [0,2,3,4,5].map((n,i)=>star(n,i*.09,.18-i*.012,.23)),
  lateNightChime: [tone(392,390,.37,.15,0,{attack:.04}),star(-3,.38,.085,.34)],
  pocketOpen: [silk(570,1270,.14,.34),rubber(182,322,224,.13,.19,.05,9)],
  pocketSelect: [...felt(254,.18),mallet(349,.13,.055,.07)],
  tietie: [silk(580, 1870, .186, .83), rubber(279, 526, 442, .171, .23), ...felt(196, .32, .169)],
  spin_celebrate: [...[0, 1, 3, 4].flatMap((degree, i) => {
    const at = (i + .5) * Math.PI / 18;
    return [silk(930, 2690, .14, 1.04, at), star(degree, at + .028, .252, .18)];
  }), star(5, .785, .279, .225), star(7, .845, .176, .22)],
  go_to_sofa: [mallet(303, .333), star(1, .074, .101), star(3, .164, .116)],
  drag_to_pc: [rubber(229, 384, 338, .151, .29), silk(600, 1220, .11, .43, .054)],
  drag_to_pc_setdown: [...felt(184, .32), mallet(257, .17, .031), tap(1590, .48)],
  sulking_turn: [tone(367, 191, .205, .235, 0, { bends: [[.25, 392], [.79, 204], [.98, 191]], hold: .11 }),
    silk(1280, 540, .13, .51, .044)],
  nod_react: [mallet(355, .241), ...felt(275, .146, .052), star(3, .091, .047)],
};
export const effectNames = Object.keys(effects);
const effectDucking = { bull_charge_impact: .61, slap_launch: .50, bonk_flatten: .50, tackle_pin: .52, chase_bonk: .54 };
const polyphony = { footstep: 2, pat: 3, tease: 3, comic_land: 4 };
export const effectMix = name => ({ duck: effectDucking[name] ?? 1, voices: polyphony[name] ?? 1 });
// High-pass, low-pass, and peak gain for the window sound bed.
const weatherTones = {
  clear: [85, 480, .075], cloudy: [70, 390, .082], rain: [440, 2900, .12],
  storm: [220, 2300, .15], snow: [160, 680, .045], meteor: [100, 730, .055],
};
const previews = new Set(['master', 'music', 'sfx', 'voice']);
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PCM = 16 * 1024 * 1024;
const MAX_CUE_SECONDS = 5;
const MAX_RECORDING_SECONDS = 12;
const BAD_VOICE_TTL = 20_000;
const fixedFailure = message => Object.assign(new Error(message), { fixed: true });

function checkWavDuration(data) {
  if (data.byteLength < 12) return;
  const view = new DataView(data);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return;
  let bytesPerSecond, audioBytes;
  for (let offset = 12; offset + 8 <= data.byteLength;) {
    const id = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (size > data.byteLength - start) throw fixedFailure('Invalid WAV chunk');
    if (id === 0x666d7420 && size >= 16) bytesPerSecond = view.getUint32(start + 8, true);
    if (id === 0x64617461) audioBytes = (audioBytes ?? 0) + size;
    offset = start + size + (size % 2);
  }
  if (!bytesPerSecond || !audioBytes) throw fixedFailure('Invalid WAV format');
  if (audioBytes / bytesPerSecond > MAX_RECORDING_SECONDS) throw fixedFailure('Voice is too long');
}

async function readVoice(response) {
  const oversized = Number(response.headers?.get('content-length')) > MAX_BYTES;
  if (!response.ok || oversized) {
    try { await response.body?.cancel(); } catch {}
    if (oversized || [400, 404, 413, 415, 422].includes(response.status)) throw fixedFailure('Voice response unavailable');
    throw new Error('Voice response unavailable');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Voice stream unavailable');
  try {
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw fixedFailure('Voice response too large');
      chunks.push(value);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return data.buffer;
  } finally {
    try { await reader.cancel(); } catch {} finally { reader.releaseLock(); }
  }
}

export function createWorldSound({ Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext,
  fetchVoice = globalThis.fetch, fetchAudio, audioBaseUrl = new URL('../audio/', import.meta.url).href,
  now = Date.now, random = Math.random,
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let context, master, limiter, sfxBus, voiceBus, ambientBus, roomInput, room;
  const clipLoader = createClipLoader({ fetchAudio, baseUrl: audioBaseUrl, now });
  let weatherToken = 0, weatherRequest;
  let mixLevels = { sfx: 1, voice: 1, ambient: 1 };
  const voiceWaves = new Map();
  let voice, pink, brown, windBuffer, thunderBuffer, ambient;
  let disposed = false, pcmBytes = 0;
  const active = new Set();
  const retiring = new Set();
  const combos = new Map();
  let bellLoad = 0, bellClock = 0;
  const duckListeners = new Set();
  let ducking = 1, duckTimer;
  const duckTarget = () => Math.min(1, ...[...active].map(cue => cue.duck));
  function publishDuck(next) {
    if (next === ducking) return;
    ducking = next;
    for (const listener of duckListeners) listener(next);
  }
  function clearDuckHold() {
    if (duckTimer !== undefined) clearTimer(duckTimer);
    duckTimer = undefined;
  }
  function updateDucking(reset = false) {
    const next = reset ? 1 : duckTarget();
    if (reset || next <= ducking) {
      clearDuckHold();
      publishDuck(next);
    } else if (next > ducking && duckTimer === undefined) {
      duckTimer = setTimer(() => {
        duckTimer = undefined;
        publishDuck(duckTarget());
      }, 200);
    }
  }
  const cache = new Map();
  const loading = new Map();
  const failed = new Map();
  const lifecycle = new AbortController();
  function syncDictationGain() {
    if (context && master && !disposed) target(master.gain, globalThis.StarportVoiceMix?.gain ?? 1, context.currentTime, .012);
  }
  globalThis.addEventListener?.('starport-dictation-gain', syncDictationGain, { signal: lifecycle.signal });

  function valueAt(param, value, at) {
    if (!param) return;
    if (param.setValueAtTime) param.setValueAtTime(value, at);
    else param.value = value;
  }
  function linear(param, value, at) {
    if (param?.linearRampToValueAtTime) param.linearRampToValueAtTime(value, at);
    else valueAt(param, value, at);
  }
  function glide(param, hz, at) {
    if (param?.exponentialRampToValueAtTime) param.exponentialRampToValueAtTime(hz, at);
    else linear(param, hz, at);
  }
  function target(param, value, at, speed) {
    if (param?.setTargetAtTime) param.setTargetAtTime(value, at, speed);
    else valueAt(param, value, at);
  }
  function filter(type, hz) {
    const node = context.createBiquadFilter?.();
    if (node) {
      node.type = type;
      if (node.frequency) node.frequency.value = hz;
      if (node.Q) node.Q.value = .707;
    }
    return node;
  }
  function makeRoom() {
    if (room || !context.createConvolver || !context.createBuffer || !context.createBiquadFilter) return;
    const rate = context.sampleRate;
    const ir = context.createBuffer(2, Math.round(.24 * rate), rate);
    const lead = Math.round(.010 * rate);
    for (let channel = 0; channel < 2; channel++) {
      const data = ir.getChannelData(channel);
      let low = 0;
      for (let i = lead; i < data.length; i++) {
        const time = (i - lead) / rate;
        const white = random() * 2 - 1;
        low += (white - low) * .24 * Math.exp(-7 * time);
        data[i] = .040 * Math.sqrt(44100 / rate) * low * Math.exp(-22 * time);
      }
    }
    const high = filter('highpass', 250);
    const reverb = context.createConvolver();
    reverb.normalize = false;
    reverb.buffer = ir;
    roomInput.connect(high);
    high.connect(reverb);
    reverb.connect(master);
    room = { high, reverb };
  }
  function clearRoom() {
    roomInput?.disconnect();
    room?.high.disconnect();
    room?.reverb.disconnect();
    room = null;
  }
  function unlock() {
    if (disposed || !Audio) return;
    try {
      if (!context) {
        context = new Audio();
        master = context.createGain();
        master.gain.value = globalThis.StarportVoiceMix?.gain ?? 1;
        limiter = createSafetyLimiter(context);
        master.connect(limiter ?? context.destination);
        sfxBus = context.createGain();
        voiceBus = context.createGain();
        ambientBus = context.createGain();
        roomInput = context.createGain();
        for (const bus of [sfxBus, voiceBus, ambientBus]) bus.connect(master);
        if (clipLoader.supports(context)) {
          void clipLoader.preload(context, TIER_1_CLIPS).then(() => {
            if (!disposed) return clipLoader.preload(context, TIER_2_CLIPS);
          });
        }
      }
      makeRoom();
      if (context.state !== 'running') return context.resume?.()?.catch(() => {});
    } catch {}
  }
  function cleanup(phrase, hard) {
    retiring.delete(phrase);
    if (phrase.retireTimer !== undefined) clearTimer(phrase.retireTimer);
    phrase.retireTimer = undefined;
    for (const source of phrase.sources) {
      source.onended = null;
      if (hard) try { source.stop(); } catch {}
    }
    for (const node of phrase.nodes) node.disconnect?.();
  }
  function stop(phrase, natural = false, hard = false) {
    if (!phrase || !active.delete(phrase)) return;
    if (voice === phrase) voice = null;
    if (natural || hard || context.state !== 'running' || !phrase.sources.size) cleanup(phrase, !natural);
    else {
      retiring.add(phrase);
      const at = context.currentTime;
      const end = at + .018;
      const gain = phrase.output.gain;
      gain.cancelScheduledValues?.(at);
      valueAt(gain, phrase.volume, at);
      if (gain.linearRampToValueAtTime) linear(gain, 0, end);
      else if (gain.setTargetAtTime) target(gain, 0, at, .002);
      else if (gain.exponentialRampToValueAtTime) glide(gain, .00001, end);
      // A source stopped before its start, or a failed second stop, may not signal onended.
      phrase.retireTimer = setTimer(() => cleanup(phrase, true), 80);
      for (const source of phrase.sources) {
        if (phrase.finished.has(source)) continue;
        try { source.stop(end); } catch {}
      }
    }
    updateDucking();
  }
  function sourceNode(phrase, node, at, duration, slice) {
    phrase.nodes.push(node);
    phrase.sources.add(node);
    node.onended = () => {
      phrase.finished.add(node);
      if (phrase.finished.size !== phrase.sources.size) return;
      if (retiring.has(phrase)) cleanup(phrase, false);
      else stop(phrase, true);
    };
    if (slice === undefined) node.start(at);
    else node.start(at, slice, duration);
    node.stop(at + duration);
  }
  function envelope(param, peak, at, duration, attack, hold = 0, tail = .018) {
    const end = at + duration;
    const rise = at + Math.min(attack, duration * .32);
    valueAt(param, 0, at);
    linear(param, peak, rise);
    if (hold) linear(param, peak * .83, Math.max(rise, end - hold));
    glide(param, peak * tail, end - Math.min(.004, duration * .1));
    linear(param, 0, end);
  }
  function chain(phrase, source, filters, gain) {
    let from = source;
    for (const node of [...filters.filter(Boolean), gain]) {
      from.connect(node);
      phrase.nodes.push(node);
      from = node;
    }
    from.connect(phrase.output);
  }
  function phrase(channel, volume, draw, { name, owner, key, priority, delay = 0, pan = 0, distance = 0, duck = 1 } = {}) {
    if (disposed || !(volume > 0) || context?.state !== 'running' || !master) return false;
    if (channel === 'voice') stop(voice);
    if (channel === 'effect') {
      const running = [...active].filter(row => row.channel === 'effect');
      const same = running.filter(row => key == null ? row.name === name : row.owner === owner && row.key === key);
      if (same.length >= (key == null ? polyphony[name] ?? 1 : 1)) {
        const victim = same.reduce((a, b) => a.priority <= b.priority ? a : b);
        if (victim.priority > priority) return false;
        stop(victim);
      } else if (running.length >= 10) {
        const victim = running.reduce((a, b) => a.priority <= b.priority ? a : b);
        if (victim.priority > priority) return false;
        stop(victim);
      }
    }
    distance = clamp(distance, 0, 1);
    const level = Math.min(1, volume) * 10 ** (-8 * distance / 20);
    const output = context.createGain();
    output.gain.value = level;
    const listener = pan && context.createStereoPanner?.();
    const nodes = [output];
    if (listener) {
      if (listener.pan) listener.pan.value = clamp(pan, -.28, .28);
      output.connect(listener);
      nodes.push(listener);
    }
    const spatial = listener || output;
    spatial.connect(channel === 'voice' ? voiceBus : sfxBus);
    const mixTrack = channel === 'voice' ? 'voice' : 'sfx';
    const sendLevel = (channel === 'voice' ? .043 : .098) + distance * .040;
    let send;
    if (room) {
      send = context.createGain();
      send.gain.value = sendLevel * mixLevels[mixTrack];
      spatial.connect(send);
      send.connect(roomInput);
      nodes.push(send);
    }
    const current = { channel, name, owner, key, priority, duck, output, send, sendLevel, mixTrack, volume: level,
      at: context.currentTime + .014 + clamp(delay, 0, 4), sources: new Set(), finished: new Set(), nodes };
    active.add(current);
    if (channel === 'voice') voice = current;
    try {
      draw(current);
      if (!current.sources.size) {
        stop(current, true);
        return false;
      }
      updateDucking();
      return true;
    } catch {
      stop(current, false, true);
      return false;
    }
  }
  function playSamples(current, cues, loop = false) {
    if (!cues || !clipLoader.supports(context) || !context.createBufferSource) return false;
    const buffers = cues.map(([name]) => {
      const buffer = clipLoader.get(name);
      if (!buffer) void clipLoader.load(context, name);
      return buffer;
    });
    // Commit the whole phrase to one renderer so a late layer cannot double the fallback.
    if (buffers.some(buffer => !buffer)) return false;
    cues.forEach(([, offset, gain, rate = 1], index) => {
      const source = context.createBufferSource(), level = context.createGain();
      const at = current.at + offset;
      source.buffer = buffers[index];
      source.playbackRate.value = rate;
      source.loop = loop;
      if (loop) {
        valueAt(level.gain, 0, at);
        linear(level.gain, gain, at + .022);
        valueAt(level.gain, gain, at + 4.46);
        linear(level.gain, 0, at + 4.50);
      } else valueAt(level.gain, gain, at);
      chain(current, source, [], level);
      sourceNode(current, source, at, loop ? 4.50 : source.buffer.duration / rate);
    });
    return true;
  }
  function noiseBuffer(useBrown) {
    if (!context.createBuffer || !context.createBufferSource) return;
    if (useBrown ? brown : pink) return useBrown ? brown : pink;
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(rate * 2.43), rate);
    const samples = buffer.getChannelData(0);
    let a = 0, b = 0, c = 0, mean = 0;
    for (let i = 0; i < samples.length; i++) {
      const white = random() * 2 - 1;
      if (useBrown) {
        a = .990 * a + white * .051;
        samples[i] = a;
      } else {
        a = .997 * a + white * .026;
        b = .963 * b + white * .091;
        c = .63 * c + white * .222;
        samples[i] = (a + b + c + white * .10) * .73;
      }
      mean += samples[i];
    }
    mean /= samples.length;
    for (let i = 0; i < samples.length; i++) samples[i] -= mean;
    if (useBrown) brown = buffer;
    else pink = buffer;
    return buffer;
  }
  function playNoise(current, layer, cutoffRatio, carry) {
    const buffer = noiseBuffer(layer.brown);
    if (!buffer) return;
    const { at, attack, duration, gain, cutoff, endCutoff, tremolo } = layer;
    const time = current.at + at;
    const source = context.createBufferSource();
    source.buffer = buffer;
    const low = filter('lowpass', cutoff * cutoffRatio);
    valueAt(low?.frequency, cutoff * cutoffRatio, time);
    glide(low?.frequency, endCutoff * cutoffRatio, time + duration * (carry ? 1 : .9));
    const high = filter('highpass', layer.brown ? 48 : 115);
    const band = layer.band && filter('bandpass', layer.band * cutoffRatio);
    if (band?.Q) band.Q.value = layer.q ?? 1.15;
    if (band) {
      valueAt(band.frequency, layer.band * cutoffRatio, time);
      if (!carry) glide(band.frequency, (layer.endBand ?? layer.band) * cutoffRatio, time + duration * .9);
    }
    const level = context.createGain();
    if (carry) {
      const { elapsed, release } = carry;
      const segments = Math.ceil(duration / .012);
      valueAt(level.gain, 0, time);
      for (let i = 1; i < segments; i++) {
        const t = duration * i / segments;
        const fade = Math.sin(Math.PI / 2 * Math.min(1, t / attack, (duration - t) / release));
        const phase = 2 * Math.PI * tremolo * (elapsed + t);
        const pulse = .65 + .23 * Math.cos(phase) + .12 * Math.cos(2 * phase + .5);
        linear(band?.frequency, layer.band * cutoffRatio * (1 + .21 * Math.sin(phase)), time + t);
        linear(level.gain, gain * fade * pulse, time + t);
      }
      linear(level.gain, 0, time + duration);
    } else if (tremolo) {
      const param = level.gain;
      const cycles = Math.floor(duration * tremolo);
      valueAt(param, 0, time);
      linear(param, gain * .63, time + Math.min(attack, .72 / tremolo));
      for (let i = 1; i < cycles; i++) {
        const beat = time + i / tremolo;
        const fade = Math.min(1, (duration - i / tremolo) / .13);
        linear(param, gain * fade, beat);
        linear(param, gain * .52 * fade, beat + .45 / tremolo);
      }
      linear(param, 0, time + duration);
    } else envelope(level.gain, gain, time, duration, attack,
      layer.sustain ? duration * layer.sustain : 0, layer.sustain ? .075 : .018);
    chain(current, source, [high, band, low], level);
    const offset = .001 + random() * Math.max(0, buffer.duration - duration - .003);
    sourceNode(current, source, time, duration, offset);
  }
  function wobble(current, param, time, duration, rate, depth) {
    if (!param || duration <= 0 || !depth) return;
    const lfo = context.createOscillator();
    const amount = context.createGain();
    valueAt(lfo.frequency, rate, time);
    envelope(amount.gain, depth, time, duration, Math.min(.012, duration * .15), 0, .025);
    lfo.connect(amount);
    amount.connect(param);
    current.nodes.push(amount);
    sourceNode(current, lfo, time, duration);
  }
  function playEffect(current, layers, ratio = 1, degree = 0, bellGain = 1) {
    const variation = interval((random() - .5) * .45);
    const color = .93 + .14 * random();
    for (const layer of layers) {
      if (!layer.start) {
        if (layer.duration > 2.4) {
          const seam = 1.51, overlap = .22;
          const hzAt = t => layer.cutoff * (layer.endCutoff / layer.cutoff) ** (t / layer.duration);
          playNoise(current, { ...layer, duration: seam + overlap, endCutoff: hzAt(seam + overlap) },
            color, { elapsed: 0, release: overlap });
          playNoise(current, { ...layer, duration: layer.duration - seam, at: layer.at + seam,
            cutoff: hzAt(seam), attack: overlap }, color, { elapsed: seam, release: .16 });
        } else playNoise(current, layer, color);
        continue;
      }
      const { start, bends, duration, gain, at, cutoff, fm } = layer;
      const bell = layer.degree !== undefined;
      const hz = bell ? bellHz(layer.degree + degree) : start * ratio * variation;
      const time = current.at + at;
      const osc = context.createOscillator();
      valueAt(osc.frequency, hz, time);
      for (const [fraction, next] of bends) glide(osc.frequency, next * ratio * variation, time + duration * fraction);
      const level = context.createGain();
      envelope(level.gain, gain * (bell ? bellGain : 1), time, duration, layer.attack ?? .005, layer.hold);
      const panner = layer.pan ? context.createStereoPanner?.() : null;
      if (panner) valueAt(panner.pan, layer.pan, time);
      chain(current, osc, [filter('lowpass', cutoff * (bell ? 1 : color)), panner], level);
      sourceNode(current, osc, time, duration);
      if (fm) {
        const mod = context.createOscillator();
        const index = context.createGain();
        const decay = Math.min(fm.decay, duration);
        valueAt(mod.frequency, hz * fm.ratio, time);
        envelope(index.gain, hz * fm.ratio * fm.index, time, decay, .002);
        mod.connect(index);
        index.connect(osc.frequency);
        current.nodes.push(index);
        sourceNode(current, mod, time, decay);
      }
      if (layer.wobble) wobble(current, osc.frequency, time, duration, layer.wobble.rate, layer.wobble.depth);
    }
  }
  function voiceWave(rolloff) {
    if (!context.createPeriodicWave) return;
    if (voiceWaves.has(rolloff)) return voiceWaves.get(rolloff);
    const real = new Float32Array(10), imag = new Float32Array(10);
    for (let h = 1; h < imag.length; h++) imag[h] = h ** -rolloff;
    const wave = context.createPeriodicWave(real, imag);
    voiceWaves.set(rolloff, wave);
    return wave;
  }
  function speak(current, profile, action, level, identity) {
    const plan = voicePlan(identity, action, level, { profile, random });
    const osc = context.createOscillator();
    const wave = osc.setPeriodicWave && voiceWave(plan.rolloff);
    if (wave) osc.setPeriodicWave(wave);
    else osc.type = plan.waveform === 'sine' ? 'sine' : 'triangle';
    const mouth = context.createGain();
    if (mouth.gain) mouth.gain.value = 0;
    osc.connect(mouth);
    current.nodes.push(mouth);
    const output = filter('lowpass', plan.cutoff);
    if (output) {
      output.connect(current.output);
      current.nodes.push(output);
    }
    const resonances = [];
    let core;
    for (const [type, frequency, q, mix] of [
      ['lowpass', plan.cutoff * .39, .63, .80],
      ['bandpass', 620, 2.4, .58], ['bandpass', 1650, 3.7, .60],
    ]) {
      const band = filter(type, frequency);
      if (type === 'lowpass') core = band;
      else resonances.push(band);
      if (!band && type === 'bandpass') continue;
      const weight = context.createGain();
      valueAt(weight.gain, mix, current.at);
      if (band) {
        if (band.Q) band.Q.value = q;
        mouth.connect(band);
        band.connect(weight);
        current.nodes.push(band);
      } else mouth.connect(weight);
      weight.connect(output || current.output);
      current.nodes.push(weight);
    }
    sourceNode(current, osc, current.at, plan.duration);
    for (const syllable of plan.syllables) {
      const { at, duration, hz, curve, onset, formants, gain, attack, air: breath } = syllable;
      const time = current.at + at;
      valueAt(osc.frequency, curve[0][1], time);
      for (const [fraction, frequency] of curve.slice(1)) glide(osc.frequency, frequency, time + duration * fraction);
      const nasal = onset === 'm' || onset === 'n';
      valueAt(core?.frequency, nasal ? hz * 1.18 : plan.cutoff * .39, time);
      if (nasal) glide(core?.frequency, plan.cutoff * .39, time + duration * .55);
      resonances.forEach((node, band) => {
        const [from, to] = formants[band];
        valueAt(node?.frequency, from, time);
        glide(node?.frequency, to, time + duration * ('yw'.includes(onset) ? .32 : .77));
      });
      envelope(mouth.gain, .36 * gain, time, duration, attack, duration * .36, .035);
      if ('hf'.includes(onset)) {
        playNoise(current, air(3200, 1400, .046, breath * 1.6, at, { attack: .009 }), 1);
      } else if ('tk'.includes(onset)) {
        playNoise(current, { ...air(4800, 2100, .015, .26, at, { attack: .002 }), band: 2900 }, 1);
      } else if ('pb'.includes(onset)) {
        const lip = context.createOscillator(), puff = context.createGain();
        valueAt(lip.frequency, hz * .48, time);
        glide(lip.frequency, hz * .91, time + .028);
        envelope(puff.gain, .10, time, .034, .006);
        chain(current, lip, [], puff);
        sourceNode(current, lip, time, .034);
      }
      if (syllable === plan.syllables.at(-1) && duration >= .19) {
        wobble(current, osc.frequency, time + duration * .50, duration * .49, 8, Math.min(7, hz * .009));
      }
    }
  }
  function weatherBuffer(thunder) {
    const rate = thunder ? 8000 : Math.min(context.sampleRate, 22050);
    const duration = thunder ? 37 : 11;
    const buffer = context.createBuffer(1, Math.round(duration * rate), rate);
    const samples = buffer.getChannelData(0);
    let previous = 0;
    for (let i = 0; i < samples.length; i++) {
      const at = i / rate;
      const noise = random() * 2 - 1;
      previous = .92 * previous + .08 * noise;
      const edge = Math.min(1, at / .025, (duration - at) / .025);
      if (thunder) {
        const rumble = Math.exp(-((at - 22) ** 2) / 2.2) * .72 + Math.exp(-((at - 24.6) ** 2) / 1.5) * .26;
        samples[i] = edge * rumble * (.44 * previous + .18 * Math.sin(at * 2 * Math.PI * 47) +
          .08 * Math.sin(at * 2 * Math.PI * 63));
      } else {
        const swell = .88 + .12 * Math.sin(at * 2 * Math.PI / duration);
        samples[i] = edge * swell * (.55 * noise + .45 * previous);
      }
    }
    return buffer;
  }
  function startAmbientLayer(buffer, offset = 0) {
    const source = context.createBufferSource();
    const high = context.createBiquadFilter(), low = context.createBiquadFilter(), gain = context.createGain();
    high.type = 'highpass';
    low.type = 'lowpass';
    source.buffer = buffer;
    source.loop = true;
    valueAt(gain.gain, 0, context.currentTime);
    source.connect(high);
    high.connect(low);
    low.connect(gain);
    gain.connect(ambientBus);
    source.start(0, offset);
    return { source, high, low, gain };
  }
  function disconnectLayer(layer) {
    layer.source.onended = null;
    for (const node of [layer.source, layer.high, layer.low, layer.gain]) node?.disconnect();
    fadingLayers.delete(layer);
  }
  const fadingLayers = new Set();
  function rampWeatherGain(gain, volume, at) {
    if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(at);
    else {
      gain.cancelScheduledValues?.(at);
      valueAt(gain, gain.value, at);
    }
    linear(gain, volume, at + .15);
  }
  function stopLayer(layer, fade) {
    if (!layer) return;
    if (fade) {
      const at = context.currentTime;
      const gain = layer.gain.gain;
      if (layer.sample) rampWeatherGain(gain, 0, at);
      else target(gain, 0, at, .05);
      fadingLayers.add(layer);
      layer.source.onended = () => disconnectLayer(layer);
      layer.source.stop(at + (layer.sample ? .15 : .24));
    } else {
      disconnectLayer(layer);
      try { layer.source.stop(); } catch {}
    }
  }
  function stopWeather(fade = false) {
    weatherToken++;
    weatherRequest = undefined;
    if (ambient) {
      stopLayer(ambient.sample, fade);
      stopLayer(ambient.wind, fade);
      stopLayer(ambient.thunder, fade);
      ambient = null;
    }
    if (!fade) for (const layer of fadingLayers) stopLayer(layer, false);
  }
  function setAmbient(weather, volume, { previewThunder = false } = {}) {
    if (disposed || !Object.hasOwn(weatherTones, weather) || !(volume > 0) || context?.state !== 'running') {
      stopWeather(context?.state === 'running');
      return;
    }
    const level = Math.min(1, volume);
    if (weatherRequest?.weather !== weather) {
      weatherRequest = { weather, level, token: ++weatherToken };
      const request = weatherRequest;
      const name = 'weather_' + weather;
      const activate = buffer => {
        if (!buffer || request.token !== weatherToken || disposed || context.state !== 'running') return;
        stopLayer(ambient?.sample, true);
        stopLayer(ambient?.wind, true);
        stopLayer(ambient?.thunder, true);
        const source = context.createBufferSource(), gain = context.createGain();
        const at = context.currentTime;
        source.buffer = buffer;
        source.loop = true;
        valueAt(gain.gain, 0, at);
        linear(gain.gain, request.level * .90, at + .15);
        source.connect(gain);
        gain.connect(ambientBus);
        source.start(at);
        ambient = { weather, level: request.level, sample: { source, gain, sample: true } };
      };
      if (clipLoader.supports(context) && context.createBufferSource) {
        const cached = clipLoader.get(name);
        if (cached) activate(cached);
        else void clipLoader.load(context, name).then(activate).catch(() => {});
      }
    }
    weatherRequest.level = level;
    if (ambient?.weather === weather && ambient.level === level) return;
    if (ambient?.sample && ambient.weather === weather) {
      rampWeatherGain(ambient.sample.gain.gain, level * .90, context.currentTime);
      ambient.level = level;
      return;
    }
    if (ambient?.sample) {
      stopLayer(ambient.sample, true);
      ambient = null;
    }
    if (!ambient) {
      if (!context.createBuffer || !context.createBufferSource || !context.createBiquadFilter) return;
      windBuffer ??= weatherBuffer(false);
      ambient = { wind: startAmbientLayer(windBuffer) };
    }
    const at = context.currentTime;
    const [high, low, strength] = weatherTones[weather];
    function shape(layer, lowCut, highCut, loudness) {
      target(layer.high.frequency, lowCut, at, .13);
      target(layer.low.frequency, highCut, at, .13);
      target(layer.gain.gain, loudness, at, .15);
    }
    shape(ambient.wind, high, low, level * strength);
    if (weather === 'storm') {
      thunderBuffer ??= weatherBuffer(true);
      ambient.thunder ??= startAmbientLayer(thunderBuffer, previewThunder ? 21 : 0);
      shape(ambient.thunder, 24, 132, level * .22);
    } else if (ambient.thunder) {
      stopLayer(ambient.thunder, true);
      ambient.thunder = null;
    }
    ambient.weather = weather;
    ambient.level = level;
  }
  function pruneVoiceLoads() {
    for (const [url, entry] of loading) {
      if (entry.decoding || entry.current()) continue;
      loading.delete(url);
      entry.controller.abort();
    }
  }
  function voiceBuffer(url, isCurrent) {
    if (disposed || context?.state !== 'running' || !master || !context.decodeAudioData) return Promise.resolve(null);
    const shared = loading.get(url);
    if (shared) {
      // Replace the playback consumer before pruning. The download and decode are shared.
      shared.current = isCurrent;
      return shared.promise;
    }
    pruneVoiceLoads();
    if (cache.has(url)) {
      const entry = cache.get(url);
      cache.delete(url);
      cache.set(url, entry);
      return Promise.resolve(entry.buffer);
    }
    if ((failed.get(url) ?? 0) > now()) return Promise.resolve(null);
    failed.delete(url);
    if (loading.size >= 2) return Promise.resolve(null);
    const controller = new AbortController();
    const entry = { current: isCurrent, controller, decoding: false };
    const wanted = () => !disposed && !controller.signal.aborted && entry.current();
    loading.set(url, entry);
    const promise = (async () => {
      const { signal, dispose } = requestLifetime(3500, lifecycle.signal, controller.signal);
      try {
        const data = await readVoice(await fetchVoice(url, { signal }));
        if (!wanted() || signal.aborted || context?.state !== 'running') return null;
        checkWavDuration(data);
        entry.decoding = true;
        dispose();
        let buffer;
        try { buffer = await context.decodeAudioData(data); }
        catch (error) {
          if (context?.state !== 'running' || error?.name === 'InvalidStateError') return null;
          throw fixedFailure('Voice cannot be decoded');
        }
        if (!wanted()) return null;
        const size = buffer.length * buffer.numberOfChannels * 4;
        if (size > MAX_PCM || !Number.isFinite(buffer.duration) ||
            buffer.duration <= 0 || buffer.duration > MAX_RECORDING_SECONDS) throw fixedFailure('Invalid decoded voice');
        while (pcmBytes + size > MAX_PCM || cache.size >= 16) {
          const oldest = cache.keys().next().value;
          pcmBytes -= cache.get(oldest).size;
          cache.delete(oldest);
        }
        pcmBytes += size;
        cache.set(url, { size, buffer });
        return buffer;
      } catch (error) {
        if (!wanted()) return null;
        if (error?.fixed && !signal.aborted && context?.state === 'running') {
          failed.set(url, now() + BAD_VOICE_TTL);
          if (failed.size > 32) failed.delete(failed.keys().next().value);
        }
        throw error;
      } finally {
        dispose();
        if (loading.get(url) === entry) loading.delete(url);
      }
    })();
    entry.promise = promise;
    return promise;
  }
  function stopCues() {
    for (const current of active) if (current.channel !== 'preview') stop(current);
    combos.clear();
    bellLoad = 0;
    updateDucking(true);
  }
  const cancelPreview = () => { for (const current of active) if (current.channel === 'preview') stop(current); };
  const stopAll = () => { stopCues(); cancelPreview(); stopWeather(true); };
  function clearDevice() {
    for (const row of active) stop(row, false, true);
    for (const row of retiring) cleanup(row, true);
    combos.clear();
    bellLoad = 0;
    updateDucking(true);
    stopWeather();
    clearRoom();
  }
  return {
    setMixerLevels({sfx = 1, voice = 1, ambient = 1} = {}) {
      if (!context) return;
      mixLevels = {sfx:clamp(sfx,0,1),voice:clamp(voice,0,1),ambient:clamp(ambient,0,1)};
      for (const cue of active) {
        if (cue.send) target(cue.send.gain,cue.sendLevel * mixLevels[cue.mixTrack],context.currentTime,.012);
      }
      for (const [bus, level] of [[sfxBus,sfx],[voiceBus,voice],[ambientBus,ambient]]) {
        target(bus.gain, clamp(level,0,1), context.currentTime, .012);
      }
    },
    unlock, stopAll, stopCues, cancelPreview, setAmbient, voiceBuffer, pruneVoiceLoads,
    stopOwner(owner) {
      if (owner == null) return;
      for (const current of active) if (current.owner === owner) stop(current);
    },
    suspend() {
      clearDevice();
      for (const entry of loading.values()) entry.controller.abort();
      loading.clear();
      if (context && context.state !== 'closed') void context.suspend?.()?.catch(() => {});
    },
    preview(channel, volume) {
      if (!previews.has(channel)) return false;
      cancelPreview();
      return phrase('preview', volume, current => {
        if (playSamples(current, previewClips[channel])) return;
        if (channel === 'sfx') playEffect(current, effects.pat);
        else if (channel === 'voice') speak(current, {}, 'greet', 1, 'deepseek');
        else if (channel === 'master') playEffect(current, [...felt(262, .31), star(2, .084, .084)]);
        else playEffect(current, [mallet(bellHz(-5), .26, 0, .20), star(2, .083, .138), star(3, .177, .102)]);
      });
    },
    onDuckChange(listener) {
      duckListeners.add(listener);
      return () => duckListeners.delete(listener);
    },
    get voicePlaying() { return !!voice; },
    cancelVoice: () => stop(voice),
    clip(buffer, volume, options = {}) {
      if (!buffer || !(buffer.duration > 0)) return false;
      const duration = Math.min(buffer.duration, MAX_CUE_SECONDS);
      return phrase('voice', volume, current => {
        const source = context.createBufferSource();
        source.buffer = buffer;
        const level = context.createGain();
        envelope(level.gain, .87, current.at, duration, .016, Math.min(.065, duration * .35), .026);
        chain(current, source, [filter('lowpass', 4200)], level);
        sourceNode(current, source, current.at, duration);
      }, { ...options, duck: .78 });
    },
    effect(name, { rug = false, foot = 0, volume = 1, pitch = 0, upset = false, shoulder = false,
      source, owner, key, delay, pan, distance, bite, action } = {}) {
      if (!Object.hasOwn(effects, name)) return false;
      if (!Number.isFinite(pitch)) pitch = 0;
      const heavy = Object.hasOwn(effectDucking, name);
      const priority = name === 'footstep' ? 0 : source && source !== 'user' ? 1 : heavy ? 3 : 2;
      return phrase('effect', volume, current => {
        let steps = name === 'footstep' ? (foot % 2 ? -.52 : .30) : 0;
        let degree = 0;
        if (name === 'pat' || name === 'tease') {
          const previous = combos.get(name);
          const age = current.at - (previous?.at ?? -Infinity);
          degree = age >= 0 && age <= 1.4 ? (previous.count + 1) % pentatonic.length : 0;
          combos.set(name, { at: current.at, count: degree });
          steps = pentatonic[degree] + (name === 'tease' ? clamp(pitch, -2, 2) - (upset || shoulder ? 4 : 0) : 0);
        }
        if (clipLoader.supports(context) && playSamples(current,
          effectClips(name, { rug, foot, upset, shoulder, pitch, bite, action, key }, degree, random),
          name === 'bull_charge_loop')) return;
        let layers = effects[name];
        if (rug && name === 'footstep') layers = rugFootstep;
        if (rug && name === 'land') layers = felt(148, .255);
        let bellGain = 1;
        if (layers.some(layer => layer.degree !== undefined)) {
          const clock = context.currentTime;
          bellLoad *= Math.exp(-Math.max(0, clock - bellClock) / .85);
          bellGain = (1 - .055 * degree) / (1 + .13 * bellLoad);
          bellLoad = Math.min(4, bellLoad + 1);
          bellClock = clock;
        }
        playEffect(current, layers, interval(steps), degree, bellGain);
      }, { name, owner, key, priority, delay, pan, distance, duck: effectDucking[name] ?? 1 });
    },
    voice(profile, volume, { action = 'greet', level = 1, identity, identityKey, personality, ...options } = {}) {
      const key = identity || [identityKey, personality].filter(Boolean).join(':');
      return phrase('voice', volume, current => {
        const index = voiceIdentities.indexOf(canonicalIdentity(identity));
        const hash = hashKey(key);
        const signature = signatures[index < 0 ? hash % signatures.length : index];
        const rate = index < 0 ?
          clamp(1 + ((profile?.pitchScale ?? 1) - 1) * .18 + ((hash >>> 8) % 11 - 5) * .008, .93, 1.08) : 1;
        if (!playSamples(current, voiceClips(action, signature, rate))) speak(current, profile, action, level, key);
      }, { ...options, duck: .78 });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifecycle.abort();
      clipLoader.clear();
      clearDevice();
      duckListeners.clear();
      cache.clear();
      failed.clear();
      loading.clear();
      pcmBytes = 0;
      pink = brown = windBuffer = thunderBuffer = null;
      voiceWaves.clear();
      for (const node of [sfxBus, voiceBus, ambientBus, master, limiter]) node?.disconnect();
      if (context) void context.close?.()?.catch(() => {});
    },
  };
}
