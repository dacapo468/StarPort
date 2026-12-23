import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_COMPANION_SPECS } from './workflows/builtin-gears.mjs';

const DEFAULT_DIR = fileURLToPath(new URL('../public/world/companion-portraits', import.meta.url));
const SERIES = 'https://www.bilibili.com/video/BV1tE9XBbErS/';
const SETTING = 'world.portraitGallery';
const CUSTOM_FILE = /^[a-f0-9]{64}\.(?:png|webp|jpe?g|gif)$/;
const LEGACY_WINTER = new Set(['chatgpt', 'gemini', 'deepseek', 'glm', 'minimax']);
// 0.3.5 classic portraits were sometimes copied to the writable portrait directory.
const LEGACY_CLASSIC_HASHES = {
  'chatgpt.png': '11bea070edb13a7eb7bb79b2e7fcf9ae016425e387be1f41f54adb679840ab07',
  'claude.png': '9c55008aa6f470656ac5c2e40823349e0dddb90de8012958ffc7380de466882f',
  'deepseek.png': 'bbc0c3bf5708093be34ad171c8e66ecd1309c1f859b6a7c88c76e090570d221c',
  'gemini.png': '7ed20f2318eb728945d2203e84363e6f71e84e5596aa2b40cc2c61b982a21747',
  'glm.png': '39d4a70321dd07facd197a3c1076ac87ee969172789d136510277f0c58b7d5b9',
  'grok.png': '1c653ebc781b19b2839cfd4d7091392583d8a323edb3a34f6dcfe2abcd0d3e03',
  'hunyuan.png': 'ed56e3b340d8bbc5fb4a4c7bcb64a4fe016758149fc514dfeeac4355b19ea36e',
  'kimi.png': '460c5e774c685e0006472da6b2a25a7496a7c37fae5ce6797147f45aa99e2aba',
  'minimax.png': 'fc75446247a081af7dee33b6d180ba1c66abbd22fdb4d6f6f42fa089d6965bd9',
  'qwen.png': '1ba7693a2a4e7073627c3897d33132f35b1f48c93f64bf9b1e256396d00a57e5',
};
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

export function readBuiltinPortraitCatalog(dir, { includeMissing = false } = {}) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(dir, 'gallery.json'), 'utf8')); }
  catch { manifest = {}; }
  const entries = new Map();
  for (const spec of BUILTIN_COMPANION_SPECS) {
    const key = basename(spec.avatarImage, '.png');
    const { featured, items } = manifest?.[key] || {};
    const original = includeMissing || exists(dir, spec.avatarImage) ? classic(key) : null;
    const extras = [];
    for (const row of Array.isArray(items) ? items : []) {
      const { file, name, nameEn, artist, source } = row || {};
      if (typeof file !== 'string' || !file.startsWith(key + '-') || !/^[\w-]+\.png$/.test(file) ||
          ![name, nameEn, artist].every(value => typeof value === 'string' && value.trim()) ||
          !/^https:\/\/(?:www\.bilibili\.com|github\.com)\//.test(source) ||
          (!includeMissing && !exists(join(dir, 'gallery'), file)) || extras.some(item => item.file === file)) continue;
      extras.push({ id: 'builtin:' + file, file, name, nameEn, credit: '原画 · ' + artist, source,
        src: '/world/companion-portraits/gallery/' + file });
    }
    const featuredItem = extras.find(item => item.file === featured);
    const all = [featuredItem, original, ...extras.filter(item => item !== featuredItem)].filter(Boolean);
    for (const item of all) item.packageId = 'portrait-' + basename(item.file, '.png');
    entries.set(spec.id, {
      original,
      recommended: featuredItem?.id || original?.id || null,
      items: all
    });
  }
  return entries;
}

export class PortraitGallery {
  constructor(store, worldDir, dir = DEFAULT_DIR, workshop) {
    this.store = store;
    this.worldDir = worldDir;
    this.dir = dir;
    this.workshop = workshop;
    this.catalog = readBuiltinPortraitCatalog(dir, { includeMissing: !!workshop });
    this.classicCopies = new Map();
  }

  // Older installers auto-bound a copy of <character>.png. A user's own file can have
  // precisely the same name, so compare the bytes once per revision before following updates.
  isClassicCopy(local, original) {
    if (!original || local.filename.toLowerCase() !== original.file) return false;
    const { filename, updatedAt, size } = local;
    const cached = this.classicCopies.get(filename);
    if (cached?.updatedAt === updatedAt && cached.size === size) return cached.same;
    const builtin = this.workshop?.asset(original.src) || join(this.dir, original.file);
    let same = false;
    try {
      same = statSync(builtin).size === size &&
        readFileSync(builtin).equals(readFileSync(join(this.worldDir, 'portraits', filename)));
    } catch {
      const known = LEGACY_CLASSIC_HASHES[original.file];
      if (!known) return false;
      try {
        same = createHash('sha256').update(readFileSync(join(this.worldDir, 'portraits', filename))).digest('hex') === known;
      } catch { return false; }
    }
    this.classicCopies.set(filename, { updatedAt, size, same });
    return same;
  }

  gallery(comp, portraits, bindings, saved) {
    const companion = comp.builtinKey || comp.id;
    const { items: builtins = [], recommended = null, original } = this.catalog.get(companion) || {};
    const packages = new Map(this.workshop?.entries('portrait').map(record => [record.id, record]));
    const items = builtins.map(item => this.builtinItem(item, packages.get(item.packageId)));
    for (const item of packages.values()) {
      if (item.target?.companion !== companion || builtins.some(row => row.packageId === item.id)) continue;
      items.push({ id: 'workshop:' + item.id, packageId: item.id, file: basename(item.entry),
        name: item.title, nameEn: item.titleEn, credit: item.author,
        src: this.installedImage(item),
        ...this.packageState(item) });
    }
    const file = bindings[comp.id] ?? comp.portrait;
    let legacy;
    if (typeof file === 'string' && file) {
      const local = portraits.find(item => item.filename === file);
      const other = BUILTIN_COMPANION_SPECS.find(spec => spec.avatarImage === file.toLowerCase());
      const prior = this.catalog.get(other?.id)?.original;
      if (local && !this.isClassicCopy(local, prior)) {
        legacy = { src: local.url };
      } else if (prior && prior !== original) {
        legacy = this.builtinItem(prior, packages.get(prior.packageId));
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
    const candidates = [explicit, saved?.pinned, recommended].map(id => items.find(item => item.id === id));
    const current = candidates.find(item => item?.src)?.id || candidates.find(Boolean)?.id || recommended;
    return { items, recommended, explicit, current };
  }

  packageState(item) {
    if (!item) return {};
    return {
      status: item.status, downloadable: item.compatible !== false && !item.local,
      bytes: item.bytes, sha256: this.workshop.get?.(item.id)?.sha256 || item.sha256,
      installed: item.installed, included: item.included, local: item.local,
      removable: !!(item.installed && !item.local && !item.included), removing: item.removing,
      preview: item.preview || this.workshop.preview?.(item.id) || '',
    };
  }

  installedImage(record) {
    if (!record?.entry || !this.workshop.file(record.id, record.entry)) return '';
    // The manager has verified these package paths and file hashes.
    const path = '/api/workshop/files/' + record.id + '/' + record.entry;
    return record.sha256 ? path + '?v=' + record.sha256 : path;
  }

  builtinItem(item, record) {
    if (!this.workshop) return item;
    const local = !this.workshop.managed && exists(this.dir,
      item.src.startsWith('/world/companion-portraits/gallery/') ? 'gallery/' + item.file : item.file);
    const bundled = this.workshop.firstView?.portraits.get(item.packageId);
    return { ...item, downloadable: this.workshop.managed, ...this.packageState(record),
      src: local ? item.src : this.installedImage(record) || bundled || (this.workshop.asset(item.src) ? item.src : '') };
  }

  pin(comp, portraits, bindings, { legacy = false } = {}) {
    if (!this.workshop?.managed || !this.catalog.has(comp.builtinKey || comp.id)) return;
    const all = this.store.setting(SETTING, {});
    const saved = savedFor(all, comp.id);
    if (saved?.selected || saved?.pinned) return;
    const gallery = this.gallery(comp, portraits, bindings, saved);
    if (gallery.explicit?.startsWith('legacy:')) return;
    const spec = this.catalog.get(comp.builtinKey || comp.id);
    const key = basename(spec.original.file, '.png');
    const beforeGallery = /^0\.3\.[0-2]$/.test(this.workshop.legacyVersion);
    const oldDefault = 'builtin:' + (!beforeGallery && LEGACY_WINTER.has(key) ? key + '-winter.png' : spec.original.file);
    const pinned = legacy && gallery.items.some(item => item.id === oldDefault) ? oldDefault : gallery.current;
    if (pinned) this.store.setSetting(SETTING, { ...all, [comp.id]: { ...saved, pinned } });
  }

  async prepare(comp, portraits, bindings, selection, { allowDownload, digest } = {}) {
    if (!this.workshop || !comp) return;
    const saved = savedFor(this.store.setting(SETTING, {}), comp.id);
    const gallery = this.gallery(comp, portraits, bindings, saved);
    const item = gallery.items.find(item => item.id === (selection ?? gallery.recommended));
    if (!item?.packageId) return;
    const record = this.workshop.get(item.packageId);
    if (digest !== undefined && record?.sha256 !== digest) throw fail('工坊条目已更新，请重新确认', 409);
    if (item.src) return;
    if (!allowDownload) throw fail('此立绘已不在本机，请核对下载提示后重新保存。', 409);
    if (!digest || record?.sha256 !== digest) throw fail('工坊条目已更新，请重新确认', 409);
    if (!item.downloadable) throw fail('立绘暂不可下载', 409);
    try {
      await this.workshop.install(item.packageId, { sha256: digest, version: record?.version });
    } catch (error) {
      throw fail(error.message || '立绘暂不可下载', error.status || 503);
    }
    const updated = this.gallery(comp, portraits, bindings, saved).items.find(row => row.id === item.id);
    if (!updated?.src) throw fail('立绘暂不可下载', 409);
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
      const item = gallery.items.find(item => item.id === selection);
      if (!item) throw fail('该立绘不在此伙伴的立绘库中');
      if (item.packageId && (!item.src || item.removing)) throw fail('立绘暂不可下载', 409);
    }
    const saved = { selected, uploads };
    this.store.setSetting(SETTING, { ...all, [comp.id]: saved });
    return this.gallery(comp, portraits, bindings, saved);
  }

  // Deletes a picture the user uploaded for this companion. Bundled and Workshop portraits are not uploads.
  removeUpload(comp, portraits, bindings, selection) {
    if (!comp || !validId(comp.id)) throw fail('伙伴不存在', 404);
    const all = this.store.setting(SETTING, {});
    const saved = savedFor(all, comp.id);
    const file = typeof selection === 'string' && selection.startsWith('custom:') ? selection.slice(7) : '';
    if (!CUSTOM_FILE.test(file) || !Object.hasOwn(saved?.uploads || {}, file)) throw fail('立绘文件不存在', 404);
    rmSync(join(customPortraitDirectory(this.worldDir, comp.id), file), { force: true });
    const next = { ...saved, uploads: { ...saved.uploads } };
    delete next.uploads[file];
    if (next.selected === selection) next.selected = null;
    this.store.setSetting(SETTING, { ...all, [comp.id]: next });
    return this.gallery(comp, portraits, bindings, next);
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

  forgetPackage(id, companions, portraits, bindings) {
    const all = this.store.setting(SETTING, {});
    const selections = new Set(['workshop:' + id]);
    for (const { items } of this.catalog.values()) {
      for (const item of items) if (item.packageId === id) selections.add(item.id);
    }
    let changed = false;
    const next = { ...all };
    for (const [companion, saved] of Object.entries(all)) {
      if (!saved) continue;
      const clear = { ...saved };
      for (const key of ['selected', 'pinned']) {
        const selection = saved[key];
        const comp = selection?.startsWith('legacy:') && companions.find(row => row.id === companion);
        const linkedLegacy = comp && this.gallery(comp, portraits, bindings, saved).items
          .some(item => item.id === selection && item.packageId === id);
        if (selections.has(selection) || linkedLegacy) {
          delete clear[key];
          changed = true;
          next[companion] = clear;
        }
      }
    }
    if (changed) this.store.setSetting(SETTING, next);
  }
}
