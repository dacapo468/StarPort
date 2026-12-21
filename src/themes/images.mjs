import sharp from 'sharp';
import { check } from '../workshop/archive.mjs';
import { engine } from './engine.mjs';

export const imageLimit = 8 * 1024 * 1024;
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
    if (error.status) throw error;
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
