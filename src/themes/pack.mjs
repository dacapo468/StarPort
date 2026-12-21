import { bounds, themeBounds, check, sha256, packZip, unpackZip } from '../workshop/archive.mjs';
import { makeManifest, parseJson, verifyManifest } from '../workshop/format.mjs';
import semver from 'semver';
import { publicText } from '../workshop/privacy.mjs';
import { verifyImage } from '../workshop/data.mjs';
import { engine } from './engine.mjs';
import { imageLimit } from './images.mjs';
import { verifyVideo } from './video.mjs';

export const themeLimit = themeBounds.zip;
export function mediaId(bytes, extension) { return sha256(bytes) + '.' + extension; }
export function mediaRefs(theme) {
  const w = theme?.wallpaper;
  return [w?.asset, w?.poster].filter(Boolean);
}
export async function validateThemePack(manifest, files) {
  check(manifest.type === 'theme', '请选择星港主题包');
  check(files.size < themeBounds.count && [...files.values()].reduce((total, bytes) => total + bytes.length, 0) <= themeLimit, '主题包过大', 413);
  const refs = new Set();
  check(files.has('theme.json'), '主题包缺少 theme.json', 422);
  const theme = engine.validate(parseJson(files.get('theme.json'), 8192), (name, type) => {
    if (typeof name !== 'string' || !files.has(name)) return false;
    if (type === 'poster' && name !== 'poster.webp' || type === 'image' && !/\.(png|webp)$/.test(name) ||
        type === 'video' && !/\.(mp4|webm)$/.test(name)) return false;
    refs.add(name);
    return true;
  });
  check(theme, '主题配置或媒体引用无效', 422);
  for (const [name, bytes] of files) {
    if (refs.has(name) || name === 'theme.json') continue;
    check(/\.(md|txt)$/i.test(name) && bytes.length <= 128 * 1024, '主题包含未引用的媒体', 422);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { check(false, '主题说明必须为 UTF-8 文本', 422); }
    publicText(text, 128 * 1024, false, { creditLinks: true });
    check(!/[\x00-\x08\x0b\x0c\x0e-\x1f]|<\/?(?:script|style|svg|iframe)\b|(?:https?|file|javascript|data):|(?:^|[\s(])\/\/[a-z0-9]|url\s*\(|[\x60~]{3,}\s*(?:css|js|javascript|svg)\b/i.test(text),
      '主题说明只能包含纯文本和 Markdown，不能包含代码或外链', 422);
  }
  const media = new Map(), ids = new Map();
  for (const name of refs) {
    const bytes = files.get(name), ext = name.split('.').at(-1);
    if (ext === 'webp' || ext === 'png') {
      check(bytes.length <= imageLimit, '图片超过 8 MiB', 413);
      await verifyImage(name, bytes);
    } else verifyVideo(bytes, ext);
    const id = mediaId(bytes, ext);
    ids.set(name, id);
    media.set(id, bytes);
  }
  for (const key of ['asset', 'poster']) if (theme.wallpaper[key]) theme.wallpaper[key] = ids.get(theme.wallpaper[key]);
  return { theme, media };
}

export async function importThemePack(bytes, appVersion = '0.5.0') {
  const files = await unpackZip(bytes, themeBounds);
  check(files.has('starport.json'), '主题包缺少 starport.json', 422);
  const manifest = verifyManifest(parseJson(files.get('starport.json'), bounds.manifest));
  check(semver.satisfies(appVersion, manifest.engine), '主题包与当前星港版本不兼容', 409);
  files.delete('starport.json');
  check(files.size === Object.keys(manifest.files).length, '主题包文件缺失或多余', 422);
  for (const [name, data] of files) check(manifest.files[name] === sha256(data), '主题包文件哈希不符', 422);
  return validateThemePack(manifest, files);
}
export async function exportThemePack(config, read) {
  const theme = engine.validate(config);
  check(theme, '主题无效');
  const files = new Map();
  for (const key of ['asset', 'poster']) {
    const id = theme.wallpaper[key];
    if (!id) continue;
    const name = key === 'poster' ? 'poster.webp' : 'wallpaper.' + id.split('.').at(-1);
    files.set(name, await read(id));
    theme.wallpaper[key] = name;
  }
  files.set('theme.json', Buffer.from(JSON.stringify(theme)));
  const manifest = makeManifest({ id: 'custom-theme', version: '1.0.0', engine: '>=0.5.0 <1.0.0',
    entry: 'theme.json', type: 'theme', capabilities: [], dependencies: {} }, files);
  await validateThemePack(verifyManifest(manifest), files);
  files.set('starport.json', Buffer.from(JSON.stringify(manifest)));
  const bytes = packZip(files);
  check(bytes.length <= themeLimit, '主题包过大', 413);
  return bytes;
}
