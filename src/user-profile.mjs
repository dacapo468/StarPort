import { crc32 } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateBondAsset } from './bond-assets.mjs';

const key = 'user.profile';
const defaults = { revision: 0, name: '', avatar: '', avatarPreset: 'navigator-male' };
export const AVATAR_PRESETS = Object.freeze({
  'navigator-male': '',
  'navigator-female': '/world/player-avatars/navigator-female.png',
  'companion:deepseek': '/world/companion-avatars/deepseek.png',
  'companion:claude': '/world/companion-avatars/claude.png',
  'companion:codex': '/world/companion-avatars/chatgpt.png',
  'companion:antigravity': '/world/companion-avatars/gemini.png',
  'companion:kimi': '/world/companion-avatars/kimi.png',
  'companion:glm': '/world/companion-avatars/glm.png',
  'companion:qwen': '/world/companion-avatars/qwen.png',
  'companion:grok': '/world/companion-avatars/grok.png',
  'companion:hunyuan': '/world/companion-avatars/hunyuan.png',
  'companion:minimax': '/world/companion-avatars/minimax.png',
});
const types = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const limit = 4 * 1024 * 1024;
const encodedLimit = 4 * Math.ceil(limit / 3);
export const avatarBodyLimit = encodedLimit + 1024;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function normalizedName(value) {
  const name = value.trim();
  return /^(用户|user)$/iu.test(name) ? '' : name;
}

export function getCustomUserName(store) {
  return normalizedName(store?.setting?.(key, defaults)?.name || '');
}

function present({ name, avatar, revision, avatarPreset }) {
  const presetUrl = Object.hasOwn(AVATAR_PRESETS, avatarPreset) ? AVATAR_PRESETS[avatarPreset] : '';
  return { name, revision, avatarUrl: avatar ? '/api/user-profile/avatar?id=' + avatar : presetUrl };
}

export const userProfile = store => present(store.setting(key, defaults));

const pixelLimit = 4096 * 4096;
let decoding = 0;

function staticPng(bytes) {
  // validateBondAsset already checked chunk boundaries. The PNG loader decodes
  // only the default APNG frame, so never approve unexamined animation data.
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') return false;
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== bytes.readUInt32BE(offset + 8 + length)) return false;
    offset += length + 12;
  }
  return true;
}

async function avatarBytes(encoded) {
  if (typeof encoded !== 'string' || !encoded) throw fail('请选择 PNG、JPEG、WebP 或 GIF 图片');
  if (encoded.length > encodedLimit) throw fail('头像最大为 4 MiB', 413);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > limit) throw fail('头像最大为 4 MiB', 413);
  if (bytes.toString('base64') !== encoded) throw fail('头像编码无效');
  const ext = { 137: 'png', 71: 'gif', 82: 'webp', 255: 'jpeg' }[bytes[0]];
  if (decoding >= 2) throw fail('正在处理其他头像，请稍后重试', 429);
  decoding++;
  try {
    if (ext === 'jpeg') {
      if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw Error();
    } else {
      validateBondAsset(bytes, 'avatar.' + ext);
      if (ext === 'png' && !staticPng(bytes)) throw Error();
    }
    const { default: sharp } = await import('sharp').catch(() => { throw fail('头像解码器未安装，请运行 npm ci', 503); });
    const image = sharp(bytes, { animated: true, failOn: 'warning', limitInputPixels: pixelLimit });
    const { format, width, height, pageHeight, pages = 1 } = await image.metadata();
    if (format !== ext || width > 4096 || (pageHeight || height) > 4096 || pages > 60 || width * height > pixelLimit) throw Error();
    // Materialize every page without retaining a full RGBA copy. Reading just
    // metadata (or a thumbnail) would miss damaged compressed pixel data.
    await image.timeout({ seconds: 5 }).removeAlpha().greyscale().raw().toBuffer();
    return { bytes, ext };
  } catch (error) {
    if (error.status === 503) throw error;
    throw fail('头像格式、像素数据或尺寸无效');
  } finally { decoding--; }
}

function avatarFile(dataDir, filename, create = false) {
  if (!/^[0-9a-f-]{36}\.(png|jpeg|gif|webp)$/.test(filename)) throw fail('无效的头像', 404);
  const directory = join(realpathSync(dataDir), 'user-profile');
  if (create) mkdirSync(directory, { recursive: true });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('无效的头像目录');
  return join(directory, filename);
}

function discard(file) {
  try { unlinkSync(file); } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Avatar cleanup:', error.code);
  }
}

export async function updateUserProfile(store, dataDir, action, input) {
  if (!Number.isSafeInteger(input?.revision) || input.revision < 0) throw fail('请提供个人资料版本');
  if (store.setting(key, defaults).revision !== input.revision) throw fail('个人资料已在另一窗口更新，请重新载入', 409);
  const selectingPreset = action === 'upload' && Object.hasOwn(input, 'preset');
  if (selectingPreset && (typeof input.preset !== 'string' || !Object.hasOwn(AVATAR_PRESETS, input.preset) ||
      Object.hasOwn(input, 'dataBase64'))) throw fail('头像预设无效');
  // Decode outside the transaction. Recheck the revision under the write lock.
  const upload = action === 'upload' && !selectingPreset ? await avatarBytes(input.dataBase64) : null;
  let newFile, oldFile;
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const current = store.setting(key, defaults);
    if (current.revision !== input.revision) throw fail('个人资料已在另一窗口更新，请重新载入', 409);
    const next = { ...current };
    if (action === 'name' || Object.hasOwn(input, 'name')) {
      if (typeof input.name !== 'string') throw fail('名称无效');
      next.name = normalizedName(input.name);
      if ([...next.name].length > 64 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(next.name)) throw fail('名称须为单行且最多 64 个字');
    }
    if (action !== 'name') {
      if (current.avatar) oldFile = avatarFile(dataDir, current.avatar);
      next.avatar = '';
      next.avatarPreset = selectingPreset ? input.preset : defaults.avatarPreset;
      if (upload) {
        const { bytes, ext } = upload;
        next.avatar = randomUUID() + '.' + ext;
        const path = avatarFile(dataDir, next.avatar, true);
        const fd = openSync(path, 'wx', 0o600);
        newFile = path;
        try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
      }
    }
    if (next.name !== current.name || next.avatar !== current.avatar ||
        (next.avatarPreset ?? defaults.avatarPreset) !== (current.avatarPreset ?? defaults.avatarPreset)) {
      next.revision++;
      store.setSetting(key, next);
    }
    store.db.exec('COMMIT');
    if (oldFile) discard(oldFile);
    return present(next);
  } catch (error) {
    store.db.exec('ROLLBACK');
    if (newFile) discard(newFile);
    throw error;
  }
}

export function readAvatar(store, dataDir, id) {
  const { avatar } = store.setting(key, defaults);
  if (!avatar || (id !== null && id !== avatar)) throw fail('头像不存在', 404);
  const file = avatarFile(dataDir, avatar);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > limit) throw fail('头像不存在', 404);
  const fd = openSync(file, 'r');
  try {
    const opened = fstatSync(fd);
    if (stat.ino !== opened.ino || stat.dev !== opened.dev || stat.size !== opened.size) throw fail('头像已更新', 409);
    return { type: types[avatar.split('.').pop()], bytes: readFileSync(fd) };
  } finally { closeSync(fd); }
}
