import { bounds, themeBounds, check, checkPath, sha256, packZip, unpackZip } from '../workshop/archive.mjs';
import { makeManifest, parseJson, verifyManifest } from '../workshop/format.mjs';
import semver from 'semver';
import { publicText } from '../workshop/privacy.mjs';
import { verifyImage } from '../workshop/data.mjs';
import { engine } from './engine.mjs';
import { cleanImage, imageLimit, verifyThemeImage } from './images.mjs';
import { inspectSvg } from './svg.mjs';
import { verifyVideo } from './video.mjs';
import { measureBackdrops } from './backdrops.mjs';

export const themeLimit = themeBounds.zip;
export function mediaId(bytes, extension) { return sha256(bytes) + '.' + extension; }
export const { mediaRefs, mapMediaRefs } = engine;

export async function verifyThemeMedia(theme, name, bytes, types, normalize = false) {
  let extension = name.split('.').at(-1);
  let animated = false, dimensions;
  if (extension === 'svg') {
    const picture = inspectSvg(bytes);
    bytes = picture.bytes;
    animated = picture.animations > 0;
    const root = bytes.toString('utf8').split('>', 1)[0];
    const viewBox = /\bviewBox="([^"]+)"/.exec(root)?.[1];
    if (viewBox) {
      const [, , width, height] = viewBox.split(/[\s,]+/).map(Number);
      dimensions = { width, height, unit: 'viewBox' };
    } else dimensions = { width: parseFloat(/\bwidth="([^"]+)"/.exec(root)?.[1]), height: parseFloat(/\bheight="([^"]+)"/.exec(root)?.[1]), unit: 'svg' };
    check(!types.has('still') || !animated, '静帧 SVG 不能包含动画', 422);
  } else if (extension === 'webp' || extension === 'png') {
    check(bytes.length <= imageLimit, '图片超过 8 MiB', 413);
    if (theme.schemaVersion === 1 && !normalize) await verifyImage(name, bytes);
    else ({ animated } = await verifyThemeImage(name, bytes, {
      still: theme.schemaVersion === 1 || types.has('image') || types.has('still') || types.has('poster'), normalize,
    }));
    if (normalize && !animated) {
      bytes = (await cleanImage(bytes)).clean;
      extension = 'webp';
    }
  } else dimensions = verifyVideo(bytes, extension);
  return { id: mediaId(bytes, extension), bytes, animated, dimensions };
}
export function mediaUses(theme) {
  const refs = new Map();
  mapMediaRefs(theme, (name, type) => {
    if (!refs.has(name)) refs.set(name, new Set());
    refs.get(name).add(type);
    return name;
  });
  return refs;
}
export async function validateThemePack(manifest, files, { normalize = false, measure = true, warn = () => {} } = {}) {
  check(manifest.type === 'theme', '请选择星港主题包');
  check(files.size + 1 <= themeBounds.count && [...files.values()].reduce((total, bytes) => total + bytes.length, 0) <= themeLimit, '主题包过大', 413);
  check(files.has('theme.json'), '主题包缺少 theme.json', 422);
  const config = engine.withoutBackdrops(parseJson(files.get('theme.json'), engine.limits.configBytes));
  const theme = engine.validate(config, (name, type) =>
    files.has(name) && (type !== 'poster' || config.schemaVersion === 2 || normalize || name === 'poster.webp'));
  check(theme, '主题配置或媒体引用无效', 422);
  const refs = mediaUses(theme);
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
  const media = new Map(), ids = new Map(), animated = new Set();
  for (const [name, types] of refs) {
    checkPath(name);
    let validated;
    try { validated = await verifyThemeMedia(theme, name, files.get(name), types, normalize); }
    catch (error) { error.message = name + '：' + error.message; throw error; }
    const { id, bytes } = validated;
    if (validated.animated) animated.add(name);
    ids.set(name, id);
    media.set(id, bytes);
  }
  for (const [view, scene] of Object.entries(engine.scenes(theme) || {})) for (const layer of scene.layers) {
    if (animated.has(layer.asset) && !layer.still) warn(view + '/' + layer.id + ' 缺少 still：' + layer.asset);
  }
  if (theme.mascot && !theme.mascot.still) for (const [state, name] of Object.entries(theme.mascot.states)) {
    if (animated.has(name)) warn('mascot/' + state + ' 缺少 still：' + name);
  }
  const mapped = mapMediaRefs(theme, name => ids.get(name));
  return { theme: measure ? await measureBackdrops(mapped, id => media.get(id)) : mapped, media };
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
  const theme = engine.validate(engine.withoutBackdrops(config));
  check(theme, '主题无效');
  const files = new Map();
  const names = new Map();
  const ids = mediaRefs(theme);
  check(ids.length + 2 <= themeBounds.count, '主题包包含过多文件', 413);
  for (const id of ids) {
    const name = theme.schemaVersion === 2 ? 'assets/' + id :
      id === theme.wallpaper.poster ? 'poster.webp' : 'wallpaper.' + id.split('.').at(-1);
    names.set(id, name);
    files.set(name, await read(id));
  }
  files.set('theme.json', Buffer.from(JSON.stringify(mapMediaRefs(theme, id => names.get(id)))));
  const manifest = makeManifest({ id: 'custom-theme', version: '1.0.0', engine: '>=0.5.0 <1.0.0',
    entry: 'theme.json', type: 'theme', capabilities: [], dependencies: {} }, files);
  await validateThemePack(verifyManifest(manifest), files, { measure: false });
  files.set('starport.json', Buffer.from(JSON.stringify(manifest)));
  check(files.size <= themeBounds.count && [...files.values()].reduce((size, file) => size + file.length, 0) <= themeBounds.expanded,
    '主题包过大', 413);
  const bytes = packZip(files);
  check(bytes.length <= themeLimit, '主题包过大', 413);
  return bytes;
}
