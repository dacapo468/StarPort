import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_COMPANION_SPECS } from './workflows/builtin-gears.mjs';

const DEFAULT_DIR = fileURLToPath(new URL('../public/world/companion-portraits', import.meta.url));
const SERIES = 'https://www.bilibili.com/video/BV1tE9XBbErS/';
const SETTING = 'world.portraitGallery';
const CUSTOM_FILE = /^[a-f0-9]{64}\.(?:png|webp|jpe?g|gif)$/;
const validId = id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id);
const exists = (dir, file) => statSync(join(dir, file), { throwIfNoEntry: false })?.isFile() === true;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const savedFor = (all, id) => Object.hasOwn(all, id) ? all[id] : undefined;

// Keep the portrait used by the workbench independent of Little Planet's character matching.
export function customPortraitDirectory(worldDir, id) {
  if (!validId(id)) throw fail('伙伴标识无效');
  return join(worldDir, 'gallery-portraits', id);
}

export function exportedPortrait(store, id, fallback) {
  const saved = savedFor(store.setting(SETTING, {}), id);
  if (!saved) return { filename: fallback };
  const selected = saved.selected || '';
  if (selected.startsWith('legacy:') && selected.slice(7) === fallback) return { filename: fallback };
  const file = selected.slice(7);
  if (selected.startsWith('custom:') && CUSTOM_FILE.test(file) && Object.hasOwn(saved.uploads || {}, file)) {
    return { filename: file, custom: true };
  }
  // Do not export a stale private image after switching to a built-in or restoring defaults.
  return { filename: '' };
}

function classic(key) {
  const sources = { deepseek: 'https://www.pixiv.net/artworks/131969442',
    minimax: 'https://www.pixiv.net/artworks/148186519' };
  const file = key + '.png';
  return { id: 'builtin:' + file, file, name: '经典立绘', nameEn: 'Classic',
    credit: key === 'hunyuan' ? '星港绘制' : key === 'deepseek' ? '原设 · 上善无形 / ZipZipPipe' : '原设 · ZipZipPipe',
    source: key === 'hunyuan' ? '' : sources[key] || SERIES, src: '/world/companion-portraits/' + file };
}

function catalog(dir) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(dir, 'gallery.json'), 'utf8')); }
  catch { manifest = {}; }
  const entries = new Map();
  for (const spec of BUILTIN_COMPANION_SPECS) {
    const key = basename(spec.avatarImage, '.png');
    const { featured, items } = manifest?.[key] || {};
    const original = exists(dir, spec.avatarImage) ? classic(key) : null;
    const extras = [];
    for (const row of Array.isArray(items) ? items : []) {
      const { file, name, nameEn, artist, source } = row || {};
      if (typeof file !== 'string' || !file.startsWith(key + '-') || !/^[\w-]+\.png$/.test(file) ||
          ![name, nameEn, artist].every(value => typeof value === 'string' && value.trim()) ||
          !/^https:\/\/(?:www\.bilibili\.com|github\.com)\//.test(source) ||
          !exists(join(dir, 'gallery'), file) || extras.some(item => item.file === file)) continue;
      extras.push({ id: 'builtin:' + file, file, name, nameEn, credit: '原画 · ' + artist, source,
        src: '/world/companion-portraits/gallery/' + file });
    }
    const featuredItem = extras.find(item => item.file === featured);
    entries.set(spec.id, {
      original,
      recommended: featuredItem?.id || original?.id || null,
      items: [featuredItem, original, ...extras.filter(item => item !== featuredItem)].filter(Boolean)
    });
  }
  return entries;
}

export class PortraitGallery {
  constructor(store, worldDir, dir = DEFAULT_DIR) {
    this.store = store;
    this.worldDir = worldDir;
    this.dir = dir;
    this.catalog = catalog(dir);
    this.classicCopies = new Map();
  }

  // Older installers auto-bound a copy of <character>.png. A user's own file can have
  // precisely the same name, so compare the bytes once per revision before following updates.
  isClassicCopy(local, original) {
    if (!original || local.filename.toLowerCase() !== original.file) return false;
    const { filename, updatedAt, size } = local;
    const cached = this.classicCopies.get(filename);
    if (cached?.updatedAt === updatedAt && cached.size === size) return cached.same;
    const builtin = join(this.dir, original.file);
    let same = false;
    try {
      same = statSync(builtin).size === size &&
        readFileSync(builtin).equals(readFileSync(join(this.worldDir, 'portraits', filename)));
    } catch { return false; }
    this.classicCopies.set(filename, { updatedAt, size, same });
    return same;
  }

  gallery(comp, portraits, bindings, saved) {
    const { items: builtins = [], recommended = null, original } = this.catalog.get(comp.builtinKey || comp.id) || {};
    const items = [...builtins];
    const file = bindings[comp.id] ?? comp.portrait;
    let legacy;
    if (typeof file === 'string' && file) {
      const local = portraits.find(item => item.filename === file);
      const other = BUILTIN_COMPANION_SPECS.find(spec => spec.avatarImage === file.toLowerCase());
      const prior = this.catalog.get(other?.id)?.original;
      if (local && !this.isClassicCopy(local, prior)) {
        legacy = { src: local.url };
      } else if (prior && prior !== original) {
        legacy = { src: prior.src, credit: prior.credit, source: prior.source };
      }
      if (legacy) {
        legacy = { ...legacy, id: 'legacy:' + file, name: '旧版自定义立绘', file };
        items.push(legacy);
      }
    }
    for (const [file, name] of Object.entries(saved?.uploads || {})) {
      if (!CUSTOM_FILE.test(file) || !exists(customPortraitDirectory(this.worldDir, comp.id), file)) continue;
      const query = new URLSearchParams({ name: file, companion: comp.id });
      items.push({ id: 'custom:' + file, name, file, src: '/api/world/portrait?' + query });
    }
    const explicit = saved ? saved.selected : legacy?.id || null;
    const current = items.find(item => item.id === explicit)?.id || recommended;
    return { items, recommended, explicit, current };
  }

  all(companions, portraits, bindings) {
    const saved = this.store.setting(SETTING, {});
    return Object.fromEntries(companions.map(comp => [comp.id,
      this.gallery(comp, portraits, bindings, savedFor(saved, comp.id))]));
  }

  save(comp, portraits, bindings, selection, upload) {
    if (!comp || !validId(comp.id)) throw fail('伙伴不存在', 404);
    const all = this.store.setting(SETTING, {});
    const previous = savedFor(all, comp.id);
    const uploads = { ...previous?.uploads };
    let selected = selection;
    if (upload) {
      const { name, bytes } = upload;
      const file = createHash('sha256').update(bytes).digest('hex') + extname(name).toLowerCase();
      const dir = customPortraitDirectory(this.worldDir, comp.id);
      mkdirSync(dir, { recursive: true });
      try { writeFileSync(join(dir, file), bytes, { flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      uploads[file] = basename(name, extname(name));
      selected = 'custom:' + file;
    } else if (selection !== null) {
      const gallery = this.gallery(comp, portraits, bindings, previous);
      if (!gallery.items.some(item => item.id === selection)) throw fail('该立绘不在此伙伴的立绘库中');
    }
    const saved = { selected, uploads };
    this.store.setSetting(SETTING, { ...all, [comp.id]: saved });
    return this.gallery(comp, portraits, bindings, saved);
  }

  read(id, file) {
    const saved = savedFor(this.store.setting(SETTING, {}), id);
    if (validId(id) && CUSTOM_FILE.test(file) && Object.hasOwn(saved?.uploads || {}, file)) {
      try { return readFileSync(join(customPortraitDirectory(this.worldDir, id), file)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    throw fail('立绘文件不存在', 404);
  }

  forget(id) {
    const all = this.store.setting(SETTING, {});
    if (!Object.hasOwn(all, id)) return;
    const next = { ...all };
    delete next[id];
    this.store.setSetting(SETTING, next);
  }
}
