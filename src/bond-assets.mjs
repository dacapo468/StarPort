import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { extname, join, sep } from 'node:path';

export const MEMORY_SNAPSHOT_LIMIT = 384 * 1024;
export const BOND_ASSET_LIMIT = 8 * 1024 * 1024;
const BOND_TEMPLATE_FILE_LIMIT = 24 * 1024 * 1024;
export const BOND_PACK_LIMIT = 48 * 1024 * 1024;
const assetLimit = slot => slot === 'image' ? BOND_ASSET_LIMIT : BOND_TEMPLATE_FILE_LIMIT;
const namePattern = /^[a-zA-Z0-9._-]{1,120}\.[a-z0-9]+$/i;
const extensions = {
  image: ['.png', '.webp', '.gif'],
  moment: ['.png', '.webp', '.gif', '.mp4', '.webm'],
  voice: ['.m4a', '.mp3', '.wav', '.ogg'],
};
const validName = (name, slot) => typeof name === 'string' && namePattern.test(name) &&
  !name.includes('..') && extensions[slot]?.includes(extname(name).toLowerCase());
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const oversized = slot => fail(`羁绊媒体单文件超过 ${assetLimit(slot) / (1024 * 1024)} MiB`, 413);

function safeDirectory(dataDir, create) {
  const root = realpathSync(dataDir);
  let directory = root;
  for (const segment of ['world', 'bond-assets']) {
    directory = join(directory, segment);
    if (create) {
      try { mkdirSync(directory); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    const stat = lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory() || !realpathSync(directory).startsWith(root + sep)) {
      throw fail('羁绊媒体目录无效');
    }
  }
  return directory;
}

function safeTarget(dataDir, name, slot, create = false) {
  if (!validName(name, slot)) throw fail('羁绊媒体文件名无效');
  const directory = safeDirectory(dataDir, create);
  return { directory, target: join(directory, name) };
}

function dimensions(width, height) {
  return width >= 1 && height >= 1 && width <= 4096 && height <= 4096 && width * height <= 16_777_216;
}

function validGif(bytes) {
  if (bytes.length < 14 || !dimensions(bytes.readUInt16LE(6), bytes.readUInt16LE(8))) return false;
  const tableSize = packed => packed & 128 ? 3 * (2 << (packed & 7)) : 0;
  let cursor = 13 + tableSize(bytes[10]), frames = 0;
  while (cursor < bytes.length) {
    const block = bytes[cursor++];
    if (block === 0x3b) return frames > 0;
    if (block === 0x2c) {
      if (++frames > 60 || cursor + 9 >= bytes.length ||
          !dimensions(bytes.readUInt16LE(cursor + 4), bytes.readUInt16LE(cursor + 6))) return false;
      cursor += 10 + tableSize(bytes[cursor + 8]);
    } else if (block === 0x21) cursor++;
    else return false;
    let size;
    do {
      size = bytes[cursor++];
      if (size === undefined) return false;
      cursor += size;
    } while (size);
  }
  return false;
}

function webpSize(bytes) {
  if (bytes.length < 25 || bytes.readUInt32LE(4) + 8 !== bytes.length) return [];
  const type = bytes.toString('ascii', 12, 16);
  const chunk = bytes.readUInt32LE(16);
  if (chunk + 20 > bytes.length) return [];
  if (type === 'VP8X' && chunk >= 10) return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
  if (type === 'VP8L' && chunk >= 5 && bytes[20] === 0x2f) {
    const shape = bytes.readUInt32LE(21);
    return [(shape & 0x3fff) + 1, ((shape >>> 14) & 0x3fff) + 1];
  }
  if (type === 'VP8 ' && chunk >= 10 && bytes.readUIntLE(23, 3) === 0x2a019d) {
    return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  }
  return [];
}

function validPng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      !dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return false;
  let hasData = false;
  for (let cursor = 33; cursor + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(cursor);
    const type = bytes.toString('ascii', cursor + 4, cursor + 8);
    cursor += size + 12;
    if (cursor > bytes.length) return false;
    if (type === 'IDAT' && size) hasData = true;
    if (type === 'IEND') return hasData && !size && cursor === bytes.length;
  }
  return false;
}

export function validateBondAsset(bytes, name, slot = 'image') {
  if (!validName(name, slot) || !Buffer.isBuffer(bytes) || !bytes.length) throw fail('羁绊媒体格式无效');
  if (bytes.length > assetLimit(slot)) throw oversized(slot);
  const ext = extname(name).toLowerCase();
  const chars = (a, b) => bytes.toString('ascii', a, b);
  if (ext === '.png' && validPng(bytes)) return 'image/png';
  if (ext === '.webp' && chars(0, 4) === 'RIFF' && chars(8, 12) === 'WEBP' && dimensions(...webpSize(bytes))) return 'image/webp';
  if (ext === '.gif' && ['GIF87a', 'GIF89a'].includes(chars(0, 6)) && validGif(bytes)) return 'image/gif';
  if (bytes.length >= 12 && chars(4, 8) === 'ftyp') {
    if (ext === '.mp4') return 'video/mp4';
    if (ext === '.m4a') return 'audio/mp4';
  }
  if (ext === '.webm' && bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))) return 'video/webm';
  if (ext === '.wav' && chars(0, 4) === 'RIFF' && chars(8, 12) === 'WAVE') return 'audio/wav';
  if (ext === '.ogg' && chars(0, 4) === 'OggS') return 'audio/ogg';
  if (ext === '.mp3' && (chars(0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224))) return 'audio/mpeg';
  throw fail('羁绊媒体格式或尺寸无效');
}

export function decodeBondAsset(data, slot = 'image') {
  if (typeof data !== 'string') throw fail('羁绊媒体编码无效');
  const limit = assetLimit(slot);
  if (data.length > Math.ceil(limit / 3) * 4) throw oversized(slot);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw fail('羁绊媒体编码无效');
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length > limit) throw oversized(slot);
  if (buffer.toString('base64') !== data) throw fail('羁绊媒体编码无效');
  return buffer;
}

export function readBondAsset(dataDir, name, slot = 'image') {
  try {
    const { directory, target } = safeTarget(dataDir, name, slot);
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || !realpathSync(target).startsWith(realpathSync(directory) + sep)) {
      throw fail('羁绊媒体文件无效');
    }
    if (stat.size > assetLimit(slot)) throw oversized(slot);
    const fd = openSync(target, 'r');
    try {
      const opened = fstatSync(fd);
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) throw fail('羁绊媒体文件无效');
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset);
        if (!count) throw fail('羁绊媒体文件无效');
        offset += count;
      }
      return { bytes, type: validateBondAsset(bytes, name, slot) };
    } finally { closeSync(fd); }
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export function importedBondAsset(name, data, slot = 'image') {
  const bytes = decodeBondAsset(data, slot);
  validateBondAsset(bytes, name, slot);
  return { bytes, name: createHash('sha256').update(bytes).digest('hex') + extname(name).toLowerCase() };
}

export function writeMemorySnapshot(dataDir, id, snapshot) {
  const ext = snapshot?.type === 'image/webp' ? '.webp' : snapshot?.type === 'image/png' ? '.png' : null;
  const encoded = snapshot?.dataBase64;
  if (!ext || typeof encoded !== 'string') throw fail('回忆底片格式无效');
  if (encoded.length > Math.ceil(MEMORY_SNAPSHOT_LIMIT / 3) * 4) throw fail('回忆底片过大', 413);
  const bytes = decodeBondAsset(encoded);
  if (bytes.length > MEMORY_SNAPSHOT_LIMIT) throw fail('回忆底片过大', 413);
  const filename = 'memory_' + id + ext;
  validateBondAsset(bytes, filename);
  const [width, height] = ext === '.webp' ? webpSize(bytes) : [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (width > 480 || height > 360 || width * 3 !== height * 4) throw fail('回忆底片尺寸无效');
  return { filename, path: writeBondAsset(dataDir, filename, bytes) };
}

export function writeBondAsset(dataDir, name, bytes, slot = 'image') {
  validateBondAsset(bytes, name, slot);
  const { target } = safeTarget(dataDir, name, slot, true);
  const existing = readBondAsset(dataDir, name, slot);
  if (existing?.bytes.equals(bytes)) return null;
  writeFileSync(target, bytes, { flag: 'wx' });
  return target;
}
