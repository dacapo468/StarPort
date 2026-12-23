import sharp from 'sharp';
import { check } from '../workshop/archive.mjs';
import { imageOperationError, verifyImage } from '../workshop/data.mjs';
import { engine } from './engine.mjs';

export const imageLimit = 8 * 1024 * 1024;
export const staticEdge = 3840;
export const staticPixels = 9_216_000;
const pictureChunks = new Set(['VP8 ', 'VP8L', 'ALPH']);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
function webpChunks(bytes, start, end) {
  const chunks = [];
  for (let offset = start; offset < end;) {
    check(offset + 8 <= end, 'WebP 数据不完整', 422);
    const size = bytes.readUInt32LE(offset + 4);
    const data = offset + 8, next = data + size + (size % 2);
    check(next <= end && chunks.length < 245, 'WebP 区块无效', 422);
    chunks.push({ type: bytes.toString('latin1', offset, offset + 4), start: data, end: data + size });
    offset = next;
  }
  return chunks;
}

export function inspectSourceImage(name, bytes) {
  if (name.endsWith('.png')) {
    check(bytes.subarray(0, 8).equals(pngSignature), 'PNG 签名不符 ' + name, 422);
    let offset = 8;
    for (let count = 0; offset + 12 <= bytes.length && count < 65536; count++) {
      const size = bytes.readUInt32BE(offset), type = bytes.toString('latin1', offset + 4, offset + 8);
      offset += 12 + size;
      check(offset <= bytes.length && !['acTL', 'fcTL', 'fdAT'].includes(type), 'PNG 数据不完整或包含不受支持的动画 ' + name, 422);
      if (type === 'IEND' && size === 0 && offset === bytes.length) return false;
    }
    check(false, 'PNG 文件结束标记无效 ' + name, 422);
  }
  if (name.endsWith('.webp')) {
    check(bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('latin1', 8, 12) === 'WEBP',
    'WebP 签名或文件长度不符 ' + name, 422);
    return webpChunks(bytes, 12, bytes.length).some(chunk => chunk.type === 'ANIM' || chunk.type === 'ANMF');
  }
  check(bytes.length > 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9,
    'JPEG 签名或结束标记不符 ' + name, 422);
  return false;
}

export async function verifyThemeImage(name, bytes, { still = false, normalize = false } = {}) {
  check(bytes.length > 0 && bytes.length <= imageLimit, '图片超过 8 MiB', 413);
  const webp = bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('latin1', 8, 12) === 'WEBP';
  check(name.endsWith('.webp') ? webp : name.endsWith('.png') && bytes.subarray(0, 8).equals(pngSignature),
    '主题图片格式与扩展名不符', 422);
  try {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: staticPixels });
    const { format, width, height, pages = 1 } = await image.metadata();
    const edge = pages === 1 ? staticEdge : 2560;
    const pixels = pages === 1 ? staticPixels : 150_000_000;
    check(['png', 'webp'].includes(format) && name.endsWith('.' + format) && width > 0 && width <= edge &&
      height > 0 && height <= edge && pages >= 1 && pages <= 240 && width * height * pages <= pixels,
    '主题图片尺寸、帧数或累计像素超限', 422);
    if (pages === 1) {
      if (!normalize) await verifyImage('theme.' + format, bytes);
      return { animated: false };
    }
    check(!still && format === 'webp', '海报与静帧须为静态图片', 422);
    const chunks = webpChunks(bytes, 12, bytes.length);
    check(chunks.length === pages + 2 && chunks[0].type === 'VP8X' && chunks[1].type === 'ANIM' &&
      chunks[0].end - chunks[0].start === 10 && (bytes[chunks[0].start] & ~0x12) === 0 &&
      chunks[1].end - chunks[1].start === 6, '动态 WebP 只允许帧与动画数据', 422);
    for (const frame of chunks.slice(2)) {
      check(frame.type === 'ANMF' && frame.end > frame.start + 16, '动态 WebP 帧区块无效', 422);
      const picture = webpChunks(bytes, frame.start + 16, frame.end);
      check(picture.length >= 1 && picture.length <= 2 && picture.every(chunk => pictureChunks.has(chunk.type)) &&
        /^(?:VP8 |VP8L|ALPHVP8 )$/.test(picture.map(chunk => chunk.type).join('')), '动态 WebP 像素区块无效', 422);
    }
    await sharp(bytes, { animated: true, failOn: 'warning', limitInputPixels: 150_000_000 })
      .timeout({ seconds: 5 }).removeAlpha().greyscale().raw().toBuffer();
    return { animated: true };
  } catch (error) {
    if (imageOperationError(error) || error.status) throw error;
    check(false, '无法解码主题图片', 422);
  }
}
export async function cleanImage(bytes) {
  check(bytes.length > 0 && bytes.length <= imageLimit, '图片超过 8 MiB', 413);
  try {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 4096 ** 2 });
    const { format, width, height, pages = 1 } = await image.metadata();
    check(['jpeg', 'webp', 'png'].includes(format) && pages === 1 && width <= 4096 && height <= 4096,
      '请选择不超过 4096 × 4096 的静态 PNG、WebP 或 JPG', 422);
    const clean = await image.rotate().webp({ quality: 88 }).toBuffer();
    check(clean.length <= imageLimit, '图片超过 8 MiB', 413);
    return { clean, colors: await palette(sharp(clean)) };
  } catch (error) {
    if (imageOperationError(error) || error.status) throw error;
    check(false, '无法解码静态图片', 422);
  }
}
export async function referencePalette(bytes) {
  check(bytes.length > 0 && bytes.length <= imageLimit, '图片超过 8 MiB', 413);
  const image = sharp(bytes, { page: 0, pages: 1, failOn: 'warning', limitInputPixels: 4096 ** 2 });
  const { format, width, height, pageHeight } = await image.metadata();
  check(['jpeg', 'png', 'webp', 'gif', 'heif', 'tiff', 'avif'].includes(format) &&
    width <= 4096 && (pageHeight || height) <= 4096, '参考图格式或尺寸无效', 422);
  return palette(image);
}
async function palette(image) {
  const { data, info } = await image.resize(48, 48, { fit: 'inside' }).flatten({ background: '#808080' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const clusters = new Map();
  let lightness = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const channels = [...data.subarray(i, i + 3)];
    const color = '#' + channels.map(v => v.toString(16).padStart(2, '0')).join('');
    lightness += engine.luminance(color);
    const min = Math.min(...channels), max = Math.max(...channels);
    if (max - min < 20 || max - min > 222 || max < 45 || min > 218) continue;
    const key = channels.map(v => v >> 5).join(',');
    const bin = clusters.get(key) || { n: 0, sum: [0, 0, 0] };
    bin.n++;
    channels.forEach((v, j) => { bin.sum[j] += v; });
    clusters.set(key, bin);
  }
  const light = lightness / (data.length / info.channels) > .44;
  const draft = engine.sample(light ? 2 : 0);
  const bin = [...clusters.values()].sort((a, b) => b.n - a.n)[0];
  if (bin) {
    const accent = '#' + bin.sum.map(v => Math.round(v / bin.n).toString(16).padStart(2, '0')).join('');
    for (const key of ['canvas', 'rail', 'card', 'code']) draft.colors[key] = engine.mix(draft.colors[key], accent, .24);
    draft.colors.accent = accent;
  }
  return { base: draft.base, colors: draft.colors };
}
