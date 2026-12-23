import sharp from 'sharp';
import { isDeepStrictEqual } from 'node:util';
import { check, sha256, themeBounds } from '../workshop/archive.mjs';
import { imageOperationError } from '../workshop/data.mjs';
import { engine } from './engine.mjs';
import { imageLimit, inspectSourceImage, staticEdge, staticPixels } from './images.mjs';
import { inboxBytes, originalLimit, readInbox, scanInbox, seedInbox } from './inbox.mjs';
import { mediaId, mediaUses, verifyThemeMedia } from './pack.mjs';
import { themeTarget } from './turn.mjs';
import { svgLimit } from './svg.mjs';
import { measureBackdrops } from './backdrops.mjs';
import { videoLimit } from './video.mjs';

const inputPixels = 32_000_000;
const pictures = /\.(?:png|webp|jpe?g)$/;
const jpeg = /\.jpe?g$/;
const dimensions = info => info ? { width: info.width, height: info.height } : null;
const extension = name => name.split('.').at(-1);
const defaultSource = name => ({ method: name.endsWith('.svg') ? 'vector' : 'native' });

function roles(theme) {
  const refs = new Map();
  const add = (name, key, role) => {
    if (!name) return;
    if (!refs.has(name)) refs.set(name, []);
    refs.get(name).push({ key, role });
  };
  add(theme.wallpaper.asset, 'wallpaper.asset', 'wallpaper');
  add(theme.wallpaper.poster, 'wallpaper.poster', 'poster');
  for (const [view, scene] of Object.entries(engine.scenes(theme) || {})) {
    for (const [index, layer] of scene.layers.entries()) {
      const key = view + '.' + layer.id;
      add(layer.asset, key + '.asset', index === 0 && layer.fit === 'cover' ? 'background' : 'foreground');
      add(layer.poster, key + '.poster', 'poster');
      add(layer.still, key + '.still', 'still');
    }
  }
  if (theme.mascot) {
    for (const [state, name] of Object.entries(theme.mascot.states)) add(name, 'mascot.' + state, 'mascot');
    add(theme.mascot.still, 'mascot.still', 'still');
  }
  return refs;
}
const roleSignature = keys => [...new Set(keys.map(key => key.split(':').at(-1)))].sort();
const slotKeys = (slots, types) => [...slots.map(({ key, role }) => key + ':' + role), ...types].sort();

async function pictureInfo(name, bytes, original = false) {
  const animated = inspectSourceImage(name, bytes);
  let info;
  try {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: inputPixels });
    info = await image.metadata();
    if (original && (info.pages || 1) === 1) await image.timeout({ seconds: 5 }).removeAlpha().greyscale().raw().toBuffer();
  } catch (error) {
    if (imageOperationError(error)) throw error;
    check(false, '无法解码主题素材 ' + name, 422);
  }
  const format = jpeg.test(name) ? 'jpeg' : extension(name);
  const { pages = 1, orientation = 1 } = info;
  const { width, height } = info.autoOrient || info;
  check(info.format === format && width > 0 && width <= 8192 && height > 0 && height <= 8192 &&
    width * height <= inputPixels && animated === (pages > 1) && (!original || !animated), '主题原图格式、尺寸或页数无效 ' + name, 422);
  return { width, height, pages, orientation };
}

export function coverSize({ width, height }, viewport, cover) {
  const { targetW, targetH } = themeTarget(viewport);
  const requested = cover ? Math.max(1, targetW / width, targetH / height) : 1;
  const scale = Math.min(requested, staticEdge / Math.max(width, height), Math.sqrt(staticPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale + 1e-9)),
    height: Math.max(1, Math.floor(height * scale + 1e-9)) };
}
async function encode(name, bytes, info, output) {
  const growing = output.width > info.width || output.height > info.height;
  for (const quality of [94, 88, 80]) {
    let pipeline = sharp(bytes, { failOn: 'warning', limitInputPixels: inputPixels }).timeout({ seconds: 8 }).autoOrient();
    if (output.width !== info.width || output.height !== info.height) {
      // The dimensions have already been calculated from a single isotropic scale.
      pipeline = pipeline.resize(output.width, output.height, { fit: 'fill', kernel: growing ? 'cubic' : 'lanczos3' });
      if (growing) pipeline = pipeline.sharpen({ sigma: .6, m1: .4, m2: .8 });
    }
    let clean;
    try { clean = await pipeline.webp({ quality, effort: 4 }).toBuffer(); }
    catch (error) {
      if (imageOperationError(error)) throw error;
      check(false, '无法处理主题图片 ' + name, 422);
    }
    if (clean.length <= imageLimit) return clean;
  }
  check(false, '主题成片超过 8 MiB ' + name, 413);
}
export async function thumbnail(bytes) {
  return sharp(bytes, { limitInputPixels: staticPixels }).timeout({ seconds: 5 })
    .resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
}

function seedPlan(items) {
  const assets = [], copies = new Map(), results = new Map();
  for (const item of items) {
    const source = item.partner;
    if (item.originalId && !copies.has(item.originalId + ':original'))
      copies.set(item.originalId + ':original', { id: item.originalId, original: true,
        name: 'base-original-' + copies.size + '.' + extension(item.originalId) });
    const original = item.originalId && copies.get(item.originalId + ':original').name;
    const key = JSON.stringify([item.id, original, source?.method, source?.note, roleSignature(item.keys)]);
    let name = results.get(key);
    if (!name) {
      name = 'base-result-' + copies.size + '.' + extension(item.id);
      results.set(key, name);
      copies.set(key, { id: item.id, name, original: false });
    }
    assets.push({ ...item, name, partner: original ? { ...source, original } : source });
  }
  check(copies.size <= 64, '基版素材超过本轮收件项数', 413);
  return { copies: [...copies.values()], assets };
}

export async function seedBase(themes, inbox, base, signal) {
  const { copies, assets } = seedPlan(base.assets || []);
  const sources = Object.create(null), keys = new Map();
  const theme = structuredClone(engine.withoutBackdrops(base.theme));
  const retained = themes.retained(), originals = themes.proposals.retainedOriginals();
  let bytesTotal = 0;
  for (const copy of copies) {
    signal.throwIfAborted();
    check(copy.original ? originals.has(copy.id) : retained.has(copy.id), '基版成片已失效', 422);
    copy.size = await themes.seedAssetSize(copy.id, copy.original);
    bytesTotal += copy.size;
    check(bytesTotal <= inboxBytes, '基版素材超过本轮收件容量', 413);
  }
  for (const item of assets) {
    for (const key of item.keys.filter(key => key.includes(':'))) keys.set(key.split(':')[0], item.name);
    sources[item.name] = item.partner;
  }
  for (const key of keys.keys()) {
    const [scope, section, field] = key.split('.');
    if (scope === 'wallpaper') theme.wallpaper[section] = keys.get(key);
    else if (scope === 'mascot') {
      if (section === 'still') theme.mascot.still = keys.get(key);
      else theme.mascot.states[section] = keys.get(key);
    } else {
      const layer = theme.scene[scope].layers.find(layer => layer.id === section);
      layer[field] = keys.get(key);
    }
  }
  check(engine.validate(theme, name => Object.hasOwn(sources, name)), '基版素材清单无效', 422);
  try {
    for (const { id, name, original, size } of copies) {
      signal.throwIfAborted();
      const bytes = original ? await themes.proposals.readOriginal(id) : await themes.readMedia(id);
      check(bytes.length === size, '基版素材已变更', 422);
      await seedInbox(inbox, name, bytes);
    }
  } catch (error) { throw Object.assign(new Error('无法准备主题基版素材', { cause: error }), { seedWrite: true }); }
  return { theme, sources, assets };
}

export async function ingestTheme({ proposal, sources }, { inbox, viewport, base, baseMessageId, signal, brief = '', readMedia, readOriginal }) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  signal.throwIfAborted();
  const refs = mediaUses(proposal.theme);
  check(!refs.size || inbox, '本轮工具没有可用的主题收件目录，请改用无媒体主题', 422);
  const entries = inbox ? await scanInbox(inbox, signal) : new Map();
  const slots = roles(proposal.theme), outputs = new Map(), originals = new Map(), mapping = new Map();
  const assets = [];
  let totalPixels = 0;
  for (const [name, types] of refs) {
    signal.throwIfAborted();
    const explicitSource = sources[name];
    const keys = slotKeys(slots.get(name), types);
    const roles = roleSignature(keys);
    let partner = explicitSource || defaultSource(name);
    const originalName = partner.original || name;
    const inputName = !entries.has(name) && partner.method === 'native' && name.endsWith('.webp') &&
      jpeg.test(originalName) ? originalName : name;
    const isImage = pictures.test(inputName);
    check(!partner.original || (isImage && pictures.test(originalName)), '仅静态图片可关联单独原图 ' + name, 422);
    check(partner.method !== 'vector' || inputName.endsWith('.svg'), '矢量素材须使用 SVG ' + name, 422);
    const limit = isImage ? originalLimit : inputName.endsWith('.svg') ? svgLimit : videoLimit;
    const input = await readInbox(inbox, entries, inputName, limit, signal);
    const inputSha256 = sha256(input);
    const matching = base?.assets.filter(asset => isDeepStrictEqual(roleSignature(asset.keys), roles) &&
      (asset.sha256 === inputSha256 || asset.inputSha256 === inputSha256)) || [];
    const fromBase = matching.find(asset => isDeepStrictEqual(asset.keys, keys)) ??
      matching.find(asset => asset.name === name) ?? (matching.length === 1 ? matching[0] : null);
    const uploadedOriginal = partner.original && originalName !== inputName ?
      await readInbox(inbox, entries, originalName, originalLimit, signal) : input;
    const submittedId = isImage ? mediaId(uploadedOriginal, extension(originalName)) : null;
    const prior = fromBase ?? matching.find(asset => asset.originalId && asset.originalId === submittedId) ?? matching[0];
    if (!explicitSource && prior) partner = prior.partner || partner;
    const inherit = !explicitSource?.original && prior?.originalId;
    // A seeded original is a writable copy. Inherit the verified archive directly.
    const original = inherit ? await readOriginal(inherit) : uploadedOriginal;
    const originalId = inherit || submittedId;
    const role = slots.get(name).map(slot => slot.role).join('/');
    let id, clean, originalInfo, output, method, animated, archived = null;
    if (prior) {
      // seedBase verified the stored digest. The submitted independent copy must match it.
      ({ id, method, output, animated, original: originalInfo, originalId: archived } = prior);
      clean = inputSha256 === prior.sha256 ? input : await readMedia(id);
      if (explicitSource?.original && archived !== originalId) {
        originalInfo = dimensions(await pictureInfo(originalName, original, true));
        totalPixels += originalInfo.width * originalInfo.height;
        check(totalPixels <= 180_000_000, '主题素材累计解码像素超限', 413);
        archived = originalId;
      }
      check(!isImage || !animated || !partner.original && partner.method === 'native', '动态图片须直接提交原始动画 ' + name, 422);
    } else {
      let info;
      if (isImage) {
        info = await pictureInfo(inputName, input);
        totalPixels += info.width * info.height * info.pages;
        check(totalPixels <= 180_000_000, '主题素材累计解码像素超限', 413);
        if (info.pages === 1) {
          if (originalName !== inputName) {
            originalInfo = dimensions(await pictureInfo(originalName, original, true));
            totalPixels += originalInfo.width * originalInfo.height;
            check(totalPixels <= 180_000_000, '主题素材累计解码像素超限', 413);
          } else originalInfo = dimensions(info);
          archived = originalId;
          const cover = slots.get(name).every(slot => slot.role === 'background');
          output = coverSize(info, viewport, cover);
        } else {
          check(!partner.original && partner.method === 'native', '动态图片须直接提交原始动画 ' + name, 422);
          originalInfo = output = dimensions(info);
        }
      }
      let validated;
      const resizing = output && (output.width !== info.width || output.height !== info.height);
      const normalize = isImage && info.pages === 1 && (resizing || jpeg.test(inputName) || info.orientation !== 1);
      if (!normalize) {
        try { validated = await verifyThemeMedia(proposal.theme, name, input, types); }
        catch (error) { if (imageOperationError(error) || !isImage || info.pages !== 1) throw error; }
      }
      if (!validated) {
        check(info?.pages === 1, '仅可转码静态图片', 422);
        clean = await encode(name, input, info, output);
        validated = await verifyThemeMedia(proposal.theme, 'asset.webp', clean, types);
      }
      ({ id, bytes: clean, animated } = validated);
      animated ||= types.has('video');
      if (!isImage) originalInfo = output = validated.dimensions;
      method = resizing ? output.width > info.width || output.height > info.height ? 'cubic-sharpen' : 'lanczos3-downscale' :
        clean.equals(input) ? 'unchanged' : isImage ? 'webp-encode' : 'svg-normalize';
    }
    if (archived) originals.set(archived, original);
    mapping.set(name, id);
    outputs.set(id, clean);
    assets.push({ name, id, role, keys, original: originalInfo || null, output: output || null,
      method, animated: !!animated, partner, sha256: id.split('.')[0], inputSha256: prior?.inputSha256 || inputSha256, ...(archived ? { originalId: archived } : {}) });
  }
  const canonical = engine.validate(engine.mapMediaRefs(engine.withoutBackdrops(proposal.theme), name => mapping.get(name)));
  check(canonical, '最终主题配置无效', 422);
  const theme = await measureBackdrops(canonical, id => outputs.get(id), { viewport, signal });
  preflight(theme, outputs);
  check(seedPlan(assets).copies.reduce((total, { id, original }) =>
    total + (original ? originals : outputs).get(id).length, 0) <= inboxBytes, '主题素材超过下次编辑的收件容量', 413);
  const diff = base ? describeDiff(base, theme, assets, brief) : null;
  const thumbnails = {}, prepared = new Map();
  for (const view of ['home', 'chat']) {
    const scene = engine.sceneForView(theme, view);
    const layer = scene ? scene.layers[0] : theme.wallpaper;
    const image = layer?.poster || layer?.asset;
    if (!image || engine.video(image)) continue;
    signal.throwIfAborted();
    if (!prepared.has(image)) {
      const small = await thumbnail(outputs.get(image)).catch(error => {
        if (imageOperationError(error)) throw error;
        return null;
      });
      if (small) {
        const id = mediaId(small, 'webp');
        outputs.set(id, small);
        prepared.set(image, id);
      }
    }
    if (prepared.has(image)) thumbnails[view] = prepared.get(image);
  }
  signal.throwIfAborted();
  return { proposal: { ...proposal, theme, baseMessageId: baseMessageId || null, viewport, assets, thumbnails,
    thumbnail: thumbnails.home || thumbnails.chat || null, ...(diff ? { diff } : {}) }, media: outputs, originals };
}

function describeDiff(base, theme, assets, brief) {
  const fields = [], media = [];
  const shape = value => {
    const copy = engine.mapMediaRefs(engine.withoutBackdrops(value), () => null);
    if (!copy.scene) return copy;
    copy.scene = Object.fromEntries(Object.entries(copy.scene).map(([view, { layers }]) =>
      [view, { order: layers.map(layer => layer.id), layers: Object.fromEntries(layers.map(layer => [layer.id, layer])) }]));
    return copy;
  };
  function compare(before, after, path = '') {
    if (isDeepStrictEqual(before, after)) return;
    const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
    if (object(before) || object(after)) {
      for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {})]))
        compare(before?.[key], after?.[key], path ? path + '.' + key : key);
    } else fields.push(path);
  }
  compare(shape(base.theme), shape(theme));
  const bySlot = items => new Map(items.flatMap(item => item.keys.filter(key => key.includes(':')).map(key =>
    [key.split(':')[0], item])));
  const before = bySlot(base.assets), after = bySlot(assets);
  const treatment = item => item && [item.method, item.partner?.method, item.partner?.note];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(path), next = after.get(path);
    const bytesChanged = old?.id !== next?.id;
    const originalChanged = old?.originalId !== next?.originalId;
    const methodChanged = !isDeepStrictEqual(treatment(old), treatment(next));
    if (bytesChanged || originalChanged || methodChanged)
      media.push({ path, change: !old ? 'added' : !next ? 'removed' : 'changed', bytesChanged, originalChanged, methodChanged });
  }
  function backgroundFor(config, files, view) {
    const scene = engine.sceneForView(config, view);
    const layer = scene ? scene.layers[0] : config.wallpaper;
    if (!layer || layer.kind === 'none') return { visible: false, path: null, images: [] };
    const slot = scene ? view + '.' + layer.id : 'wallpaper';
    const path = slot + '.asset';
    const images = ['asset', 'poster', 'still'].map(key => files.get(slot + '.' + key));
    const { x, y, fit, blur, opacity, blend, strength, kind, effect, focus } = layer;
    return { visible: opacity !== 0, path, images, builtIn: kind === 'animated',
      source: effect || kind || (engine.video(layer.asset) ? 'video' : 'image'),
      display: { x, y, fit: fit || 'cover', blur, opacity: opacity ?? 1, blend: blend || 'normal', strength, focus } };
  }
  const pairs = ['home', 'chat'].map(view => ({
    view, old: backgroundFor(base.theme, before, view), current: backgroundFor(theme, after, view)
  }));
  const views = Object.fromEntries(pairs.map(({ view, old, current }) => {
    const visibilityChanged = old.visible !== current.visible;
    const comparable = old.visible && current.visible;
    const changed = selector => comparable && !isDeepStrictEqual(old.images.map(selector), current.images.map(selector));
    const source = old.images[0]?.originalId;
    return [view, {
      paths: [...new Set([old.path, current.path].filter(Boolean))],
      visibilityChanged, visible: current.visible,
      ...(visibilityChanged ? {
        visibilityKind: current.visible ? old.path ? 'shown' : 'added' : current.path ? 'hidden' : 'removed',
        builtIn: (current.visible ? current : old).builtIn === true
      } : {}),
      bytesChanged: changed(item => item?.id),
      mainBytesChanged: comparable && old.images[0]?.id !== current.images[0]?.id,
      sourceChanged: comparable && old.source !== current.source,
      displayChanged: comparable && !isDeepStrictEqual(old.display, current.display),
      framingChanged: comparable && ['x', 'y', 'fit', 'focus'].some(key => !isDeepStrictEqual(old.display[key], current.display[key])),
      softnessChanged: comparable && ['blur', 'opacity', 'blend', 'strength'].some(key => old.display[key] !== current.display[key]),
      methodChanged: changed(treatment), originalChanged: changed(item => item?.originalId),
      sameOriginal: comparable && !!source && source === current.images[0]?.originalId,
      partnerMethod: current.images[0]?.partner?.method || null
    }];
  }));
  const deltas = Object.values(views);
  const background = {
    views,
    presentInBoth: deltas.some(view => view.visible && !view.visibilityChanged),
    bytesChanged: deltas.some(view => view.bytesChanged),
    methodChanged: deltas.some(view => view.methodChanged)
  };
  const enhancementUnchanged = /(?:再清楚一点|更清楚|高清重绘|超分|make it clearer|super[- ]resolution)/iu.test(brief.trim()) &&
    pairs.some(({ old }) => old.images[0]) &&
    pairs.every(({ old, current }) => [0, 1, 2].every(index => old.images[index]?.id === current.images[index]?.id));
  return { fields, media, background, enhancementUnchanged };
}

function preflight(theme, outputs) {
  const refs = engine.mediaRefs(theme);
  const packaged = engine.mapMediaRefs(engine.withoutBackdrops(theme), id => 'assets/' + id);
  const config = Buffer.byteLength(JSON.stringify(packaged));
  // Reserve manifest/ZIP overhead separately from the compressed image data.
  const overhead = 8192;
  check(config <= engine.limits.configBytes && Buffer.byteLength(JSON.stringify(theme)) + 256 <= engine.limits.configBytes &&
    refs.length + 2 <= themeBounds.count &&
    refs.reduce((total, id) => total + outputs.get(id).length, config + overhead) <= themeBounds.expanded,
  '主题素材或配置超过可保存和导出的上限，请减少图层或缩小素材', 413);
}
