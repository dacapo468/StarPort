import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SOUND_LIMIT = 2 * 1024 * 1024;
export const SOUND_KINDS = ['complete', 'question'];
export const QUESTION_CHIME = [[1046.5, 0], [880, 0.1], [1174.66, 0.2]];
const COMPLETE_CHIME = [[783.99, 0], [1046.5, 0.11]];
const ERROR_PRESET = 'run-failed';
const DEFAULT_PRESET = { complete: 'classic-complete', question: 'classic-question' };
const PRESETS = {
  'classic-complete': { label: '经典完成音', notes: COMPLETE_CHIME },
  'classic-question': { label: '经典提问音', notes: QUESTION_CHIME },
  'dew': { label: '露珠', notes: [[698.46, 0], [880, 0.14]], level: 0.11 },
  'shore': { label: '潮汐', notes: [[523.25, 0], [659.25, 0.16], [587.33, 0.31]], level: 0.10 },
  'starlight': { label: '星光', notes: [[659.25, 0], [783.99, 0.12], [1046.5, 0.24]], level: 0.09 }
};
const FORMATS = { wav: 'audio/wav', mp3: 'audio/mpeg' };
const cache = new Map();
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function chimeWav(rate = 44100, notes = COMPLETE_CHIME, level = 0.2) {
  const length = Math.round(rate * (notes.at(-1)[1] + 0.51)), data = Buffer.alloc(length * 2);
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    let value = 0;
    for (const [frequency, start] of notes) {
      const local = t - start;
      if (local < 0) continue;
      const attack = Math.min(1, local / 0.006), decay = Math.exp(-local / 0.16);
      value += attack * decay * (Math.sin(2 * Math.PI * frequency * local) + 0.18 * Math.sin(4 * Math.PI * frequency * local));
    }
    const fade = Math.min(1, (length - i) / (rate * 0.04));
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value * level * fade)) * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function presetAudio(preset) {
  const failure = preset === ERROR_PRESET;
  if (!failure && !Object.hasOwn(PRESETS, preset)) throw fail('提示音预设无效');
  if (!cache.has(preset)) {
    const { notes, level } = failure ? { notes: [[587.33, 0], [392, 0.19]], level: 0.15 } : PRESETS[preset];
    cache.set(preset, { bytes: chimeWav(44100, notes, level), extension: 'wav', type: FORMATS.wav, revision: `${preset}-1` });
  }
  return cache.get(preset);
}

function pcmWav(bytes) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE' ||
      bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  let alignment = 0, sampleBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.length) return false;
    if (id === 'fmt ' && size >= 16) {
      const format = bytes.readUInt16LE(start), channels = bytes.readUInt16LE(start + 2);
      const rate = bytes.readUInt32LE(start + 4), bits = bytes.readUInt16LE(start + 14);
      if (format !== 1 || ![1, 2].includes(channels) || ![8, 16, 24, 32].includes(bits) || rate < 8000 || rate > 96000) return false;
      alignment = channels * bits / 8;
      if (bytes.readUInt16LE(start + 12) !== alignment || bytes.readUInt32LE(start + 8) !== alignment * rate) return false;
    }
    if (id === 'data') sampleBytes = size;
  }
  return alignment > 0 && sampleBytes > 0 && sampleBytes % alignment === 0;
}

function mp3FrameLength(bytes, offset) {
  if (offset + 4 > bytes.length || bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe6) !== 0xe2) return 0;
  const version = (bytes[offset + 1] >> 3) & 3;
  const rateIndex = (bytes[offset + 2] >> 2) & 3, bitrateIndex = bytes[offset + 2] >> 4;
  if (version === 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) return 0;
  const rate = [44100, 48000, 32000][rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const bitrates = version === 3 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] :
    [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  return Math.floor((version === 3 ? 144000 : 72000) * bitrates[bitrateIndex] / rate) + ((bytes[offset + 2] >> 1) & 1);
}

function mp3(bytes) {
  let start = 0;
  if (bytes.toString('ascii', 0, 3) === 'ID3') {
    if (bytes.length < 10 || ![2, 3, 4].includes(bytes[3]) || bytes.subarray(6, 10).some(byte => byte > 127)) return false;
    start = 10 + bytes.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0);
    if (bytes[3] === 4 && (bytes[5] & 0x10)) start += 10;
  }
  const first = mp3FrameLength(bytes, start);
  const second = first ? mp3FrameLength(bytes, start + first) : 0;
  return second > 0 && start + first + second <= bytes.length;
}

function validateUpload(input) {
  const { filename, dataBase64 } = input ?? {};
  if (typeof filename !== 'string' || !filename.trim() || filename.length > 240 ||
      /[\\/:<>|?*"\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(filename) || filename.trim().startsWith('.')) {
    throw fail('音频文件名无效');
  }
  const name = filename.trim(), extension = name.split('.').at(-1).toLowerCase();
  if (!name.includes('.') || !Object.hasOwn(FORMATS, extension)) throw fail('仅支持 WAV（PCM）或 MP3 音频');
  if (typeof dataBase64 !== 'string' || !dataBase64) throw fail('音频文件为空');
  if (dataBase64.length > Math.ceil(SOUND_LIMIT / 3) * 4) throw fail('音频文件不能超过 2 MB', 413);
  if (dataBase64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) throw fail('音频数据无效');
  const bytes = Buffer.from(dataBase64, 'base64');
  if (bytes.length > SOUND_LIMIT) throw fail('音频文件不能超过 2 MB', 413);
  if (!(extension === 'wav' ? pcmWav(bytes) : mp3(bytes))) throw fail('音频内容无效或与扩展名不符');
  return { name, extension, bytes };
}

export class NotificationSounds {
  constructor(store, dataDir) {
    this.store = store;
    this.directory = dataDir && join(dataDir, 'notification-sounds');
  }

  path({ revision, extension }) {
    return join(this.directory, `${revision}.${extension}`);
  }

  tones() {
    const saved = this.store.setting('notification-sounds', {}) || {};
    return Object.fromEntries(SOUND_KINDS.map(kind => {
      const tone = saved[kind] || {};
      const preset = Object.hasOwn(PRESETS, tone.preset) ? tone.preset : DEFAULT_PRESET[kind];
      const asset = tone.custom;
      const custom = this.directory && typeof asset?.name === 'string' &&
        /^[a-f0-9-]{36}$/.test(asset.revision) && Object.hasOwn(FORMATS, asset.extension) &&
        existsSync(this.path(asset)) ? asset : null;
      const useCustom = !!custom && tone.useCustom === true;
      return [kind, { preset, custom, useCustom, revision: useCustom ? custom.revision : presetAudio(preset).revision }];
    }));
  }

  status() {
    return { maxBytes: SOUND_LIMIT, presets: Object.entries(PRESETS).map(([id, { label }]) => ({ id, label })), tones: this.tones() };
  }

  audio(kind, { preset = null, revision = null } = {}) {
    if (kind !== 'error' && !SOUND_KINDS.includes(kind)) throw fail('提示音类型无效');
    if (preset !== null && !Object.hasOwn(PRESETS, preset)) throw fail('提示音预设无效');
    const tone = kind !== 'error' && preset === null ? this.tones()[kind] : null;
    const selected = kind === 'error' ? presetAudio(ERROR_PRESET) : tone?.useCustom ? tone.custom : presetAudio(preset ?? tone.preset);
    if (revision !== null && revision !== selected.revision) throw fail('提示音已更新', 404);
    if (!tone?.useCustom) return selected;
    return { ...selected, type: FORMATS[selected.extension], bytes: readFileSync(this.path(selected)) };
  }

  select(kind, { preset } = {}) {
    const tones = this.tones(), tone = tones[kind];
    if (preset === 'custom') {
      if (!tone.custom) throw fail('请先上传提示音');
      tone.useCustom = true;
    } else {
      if (!Object.hasOwn(PRESETS, preset)) throw fail('提示音预设无效');
      tone.preset = preset;
      tone.useCustom = false;
    }
    this.store.setSetting('notification-sounds', tones);
  }

  upload(kind, input) {
    const { bytes, ...metadata } = validateUpload(input);
    const custom = { ...metadata, revision: randomUUID() };
    mkdirSync(this.directory, { recursive: true });
    const path = this.path(custom);
    try {
      writeFileSync(path, bytes, { flag: 'wx' });
      this.replace(kind, custom);
    } catch (error) {
      if (error.code !== 'EEXIST') {
        try { rmSync(path, { force: true }); } catch {}
      }
      throw error;
    }
  }

  replace(kind, custom) {
    const tones = this.tones(), previous = tones[kind];
    this.store.setSetting('notification-sounds', { ...tones, [kind]: { ...previous, custom, useCustom: !!custom } });
    try { if (previous.custom) rmSync(this.path(previous.custom), { force: true }); }
    catch (error) { this.store.setSetting('notification-sounds', tones); throw error; }
  }
}
