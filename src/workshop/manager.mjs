import { readFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';
import sharp from 'sharp';
import { check, failure, bounds, sha256 } from './archive.mjs';
import { parseJson, verifyCatalog, openPackage, isId, retiredIds } from './format.mjs';
import { catalogName, readSeed, validateCatalogEdition } from './catalog-version.mjs';
import { PackageStorage, atomicWrite, regularFile } from './storage.mjs';
import { FirstView } from './first-view.mjs';
import { PortraitDownloads, PortraitPreviewCache, portraitPreviewLimits } from './portrait-previews.mjs';
import { WorkshopSources } from './sources.mjs';
import { WorkshopData, validateWorkshopData, validateWorkshopPortraitCredits, verifyImage } from './data.mjs';
import { validateBondAsset } from '../bond-assets.mjs';
import { BUILTIN_COMPANION_SPECS } from '../workflows/builtin-gears.mjs';
import { companionWorldPack } from '../../public/world/art-packages.js';

const bundled = name => parseJson(readFileSync(new URL(name, import.meta.url)));
const keys = bundled('keys.json');
const moduleRoot = fileURLToPath(new URL('../..', import.meta.url));
const version = bundled('../../package.json').version;
const refreshInterval = 6 * 3600 * 1000;
const dataTypes = new Set(['workflow', 'companion', 'player']);
const artwork = item => item.source === 'official' && ['portrait', 'world'].includes(item.type);
const retired = item => item.source === 'official' && retiredIds.has(item.id);
const needsConsent = item => item.source === 'community' && item.type === 'plugin';

function message(error) {
  if (error.status && !/([A-Za-z]:[\\/]|\/(?:Users|home|var|private|tmp)\/)/.test(error.message)) return error.message.slice(0, 240);
  return '工坊操作未完成，请检查本地文件和可用空间后重试';
}
function sourceDir(root) {
  // Written by the installer only when a separate local mirror is present.
  try { return readFileSync(join(root, 'starport-workshop-local.txt'), 'utf8').trim(); }
  catch { return undefined; }
}
function legacyVersion(dataDir) {
  try {
    const { version } = parseJson(readFileSync(join(dataDir, 'packages', 'migrated-from.json')), 512);
    if (/^0\.3\.[0-5]$/.test(version)) return version;
  } catch { /* A clean installation has no legacy defaults. */ }
}
export async function validateData(item, manifest, files, themeOptions) {
  if (dataTypes.has(item.type) || item.type === 'theme') return validateWorkshopData(manifest, files, themeOptions);
  if (item.type === 'portrait' && item.source === 'community') {
    const bytes = files.get(manifest.entry);
    check(bytes?.length && bytes.length <= 16 * 1024 * 1024 && files.size <= 3, '立绘文件过大或缺失');
    validateWorkshopPortraitCredits(manifest, files);
    await verifyImage(basename(manifest.entry), bytes);
  }
}
function limitConcurrency(limit) {
  let busy = 0;
  const waiting = [];
  return async function run(operation) {
    if (busy >= limit) await new Promise(resolve => waiting.push(resolve));
    else busy++;
    try { return await operation(); }
    finally { if (waiting.length) waiting.shift()(); else busy--; }
  };
}

const cleanupError = '工坊包已卸载，但部分本地文件无法清理，请检查安装目录。';

export class Workshop {
  constructor({ root = moduleRoot, dataDir, store, release,
    managed = !!release || !existsSync(new URL('../../public/world/companion-portraits/chatgpt.png', import.meta.url)),
    initialCatalog, publicKeys = keys,
    appVersion = release?.version || version, localDir = sourceDir(root), fetcher, mirror, preferChina,
    autoRefresh = managed, avatarRetryDelays = [5_000, 20_000, 60_000, 300_000], themes, storage = new PackageStorage(dataDir, publicKeys) } = {}) {
    this.root = root;
    this.themes = themes;
    this.store = store;
    this.dataDir = dataDir;
    this.storage = storage;
    this.version = appVersion;
    this.managed = managed;
    this.legacyVersion = managed ? legacyVersion(dataDir) : undefined;
    this.autoRefresh = autoRefresh;
    this.keys = publicKeys;
    this.controller = new AbortController();
    const preferred = store?.setting('workshop.source', 'auto');
    const source = ['auto', 'cn', 'github'].includes(preferred) ? preferred : 'auto';
    this.sources = new WorkshopSources({ fetcher, mirror, localDir, preferChina, source, signal: this.controller.signal });
    this.records = new Map();
    this.inactive = new Map();
    this.removing = new Set();
    this.tombstones = new Set();
    this.cleanupPending = new Map();
    this.errors = new Map();
    this.listeners = new Set();
    this.assetFiles = new Map();
    this.downloading = new Map();
    this.previews = new Map();
    this.avatarPreviews = new Map();
    this.avatarRetryDelays = avatarRetryDelays;
    this.download = limitConcurrency(3);
    this.smallDownload = limitConcurrency(4);
    this.switching = Promise.resolve();
    this.edition = catalogName(this.version);
    let seed;
    if (initialCatalog) {
      const document = verifyCatalog(initialCatalog, this.keys);
      const legacy = this.edition === 'catalog-v2.json' && document.items.every(item =>
        item.type !== 'theme' && !semver.satisfies(this.version, item.engine));
      const name = legacy ? 'catalog.json' : this.edition;
      seed = { name, document: validateCatalogEdition(document, name) };
    } else seed = readSeed(moduleRoot, this.version, this.keys);
    this.activeEdition = seed.name;
    this.seed = seed.document;
    this.releaseItems = new Map(this.seed.items.filter(item => !retired(item)).map(item => [item.id, item]));
    this.firstView = managed && root ? new FirstView(root, this.releaseItems) : null;
    this.localItems = new Set(!managed ? [...this.releaseItems.values()].filter(item =>
      item.source === 'official' && existsSync(join(root, item.entry))).map(item => item.id) : []);
    this.portraitCache = new PortraitPreviewCache(dataDir);
    this.portraitDownloads = new PortraitDownloads((item, signal) => this.sources.get(item, { signal }),
      item => this.items.get(item.id)?.sha256 === item.sha256 && !this.removing.has(item.id));
    this.portraitRequests = new Map();
    this.runPortraitPreview = limitConcurrency(2);
    this.useCatalog(this.seed);
    this.ready = Promise.resolve();
  }

  useCatalog(document) {
    const previous = this.items;
    this.document = document;
    this.items = new Map(document.items.filter(item => !retired(item)).map(item => [item.id, item]));
    for (const original of this.releaseItems.values()) {
      const next = this.items.get(original.id);
      // A remote directory cannot reassign an official ID. Defaults and their
      // supported variants are fixed by this client release's gallery metadata.
      if (original.source === 'official' && (!next || next.source !== 'official' ||
          next.type !== original.type || semver.lt(next.version, original.version) ||
          (original.type === 'portrait' && next.target.companion !== original.target.companion) ||
          !semver.satisfies(this.version, next.engine))) this.items.set(original.id, original);
    }
    if (previous) {
      const changed = new Set([...previous.values()].filter(item =>
        item.type === 'portrait' && this.items.get(item.id)?.sha256 !== item.sha256).map(item => item.id));
      if (changed.size) void this.invalidatePortraits(changed);
    }
    this.view = null;
  }
  verifyNext(bytes, edition = this.activeEdition) {
    const next = validateCatalogEdition(verifyCatalog(parseJson(bytes), this.keys, this.document.sequence), edition);
    const promotion = edition === 'catalog-v2.json' && this.activeEdition === 'catalog.json';
    check(promotion || next.sequence !== this.document.sequence || next.signature === this.document.signature,
      '同一版工坊目录的内容不一致', 409);
    for (const item of next.items) {
      const before = this.items.get(item.id) || this.records.get(item.id) || this.inactive.get(item.id);
      if (!before) continue;
      check(before.source === item.source && before.type === item.type &&
        (before.version !== item.version || before.sha256 === item.sha256), '同一版本的工坊包不能替换文件', 409);
      check(!semver.lt(item.version, before.version), '下载源的目录版本过旧', 409);
    }
    return next;
  }
  start({ plugins, data, ...services }) {
    check(!this.controller.signal.aborted, '工坊已关闭', 503);
    this.plugins = plugins;
    this.data = data || new WorkshopData({ ...services, plugins, store: this.store, dataDir: this.dataDir, workshop: this });
    this.ready = this.restore().catch(error => { this.error = message(error); this.offline = true; });
    if (this.autoRefresh) {
      this.timer = setInterval(() => { void this.refresh({ background: true }); }, refreshInterval);
      this.timer.unref();
    }
    return this.ready;
  }
  async bundledReplacement(item) {
    const next = this.releaseItems.get(item.id);
    if (item.source !== 'official' || item.type !== 'plugin' || next?.source !== 'official' ||
        next.type !== item.type || !semver.gt(next.version, item.version) || !semver.satisfies(this.version, next.engine)) return null;
    const bytes = await this.firstView?.archive(next);
    if (!bytes) return null;
    const pkg = await openPackage(bytes, next);
    return { item: next, pkg };
  }
  canKeepLegacyArtwork(item) {
    const next = this.releaseItems.get(item.id);
    return artwork(item) && next?.source === 'official' &&
      item.type === next.type && item.entry === next.entry && isDeepStrictEqual(item.target, next.target) &&
      semver.satisfies('0.4.0', item.engine) && semver.satisfies(this.version, '>=0.5.0 <0.6.0') &&
      semver.satisfies(this.version, next.engine);
  }
  async restore() {
    await Promise.all([this.plugins?.queue, this.firstView?.prepare(), this.portraitCache.restore()]);
    const editions = this.edition === 'catalog-v2.json' ? [this.edition, 'catalog.json'] : [this.edition];
    for (const edition of editions) {
      if (edition === 'catalog.json' && this.activeEdition === 'catalog-v2.json') break;
      try {
        const root = await this.storage.open(false);
        const verified = this.verifyNext(await regularFile(root, this.cacheName(edition), bounds.catalog), edition);
        this.useCatalog(verified);
        this.activeEdition = edition;
        this.cachedAt = new Date(verified.sequence).toISOString();
        this.sources.activeSource = 'cache';
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') { this.error = message(error); this.offline = true; }
      }
    }
    const pending = new Map();
    for (const id of await this.storage.ids()) {
      try {
        const pointer = await this.storage.readPointer(id);
        if (!pointer) continue;
        if (pointer.removed) {
          this.tombstones.add(id);
          if (pointer.cleanup) {
            this.cleanupPending.set(id, pointer.cleanup);
            this.errors.set(id, cleanupError);
          }
          continue;
        }
        if (this.localItems.has(id)) continue;
        this.inactive.set(id, pointer.item);
        const { item, migrating } = pointer;
        // Its code is never read or started. The receipt stays so the user can remove it.
        if (retired(item)) { this.errors.set(id, retiredIds.get(id)); continue; }
        if (!semver.satisfies(this.version, item.engine) && !this.canKeepLegacyArtwork(item)) {
          const upgrade = await this.bundledReplacement(item);
          check(upgrade, '已安装的包与当前星港版本不兼容', 409);
          const { pkg, item: next } = upgrade;
          const payload = await validateData(next, pkg.manifest, pkg.files);
          pending.set(id, { record: next, payload, migrating, upgrade, previous: item });
          continue;
        }
        const { record, files } = await this.storage.readVersion(item);
        const payload = await validateData(record, record.manifest, files, { measure: pointer.adaptiveTheme === true });
        pending.set(id, { record, payload, migrating });
      } catch (error) { this.errors.set(id, message(error)); }
    }
    await this.data.reconcile([...pending.values()].map(({ record }) => record));
    while (pending.size) {
      const count = pending.size;
      for (const [id, value] of pending) {
        let { record } = value;
        const { payload, migrating, upgrade, previous } = value;
        if (Object.keys(record.dependencies).some(dependency => pending.has(dependency))) continue;
        pending.delete(id);
        try {
          this.dependencies(record);
          if (upgrade) record = await this.storage.stage(upgrade.item, upgrade.pkg);
          try {
            await this.activate({ ...record, hydrating: true, migrating }, payload);
            if (upgrade) {
              try { await this.storage.commit(id, { item: upgrade.item, ...(migrating ? { migrating: true } : {}),
                ...(record.type === 'theme' ? { adaptiveTheme: true } : {}) }); }
              catch (error) { await this.deactivate(record); throw error; }
            }
          } catch (error) {
            if (upgrade) await this.storage.discard(record).catch(() => {});
            throw error;
          }
          this.track(record);
          if (previous) await this.storage.discardInactive(previous).catch(() => {});
          if (record.type === 'theme') this.themes?.track(record.id, payload.theme, { hydrating: true });
        } catch (error) { this.errors.set(id, message(error)); }
      }
      if (pending.size === count) {
        for (const id of pending.keys()) this.errors.set(id, '工坊包依赖形成了循环');
        break;
      }
    }
    await this.data.reconcile(this.installed());
    this.view = null;
  }
  track(record) {
    this.inactive.delete(record.id);
    if (this.records.has(record.id)) this.untrack(this.records.get(record.id));
    this.records.set(record.id, record);
    if (artwork(record)) {
      for (const path of Object.keys(record.manifest.files)) {
        if (/^public\/world\/(?:assets|companion-portraits|companion-avatars)\/.*\.(?:png|webp)$/.test(path))
          this.assetFiles.set(path.slice('public'.length), join(record.dir, path));
      }
    }
    this.view = null;
  }
  untrack(record) {
    this.records.delete(record.id);
    if (artwork(record)) {
      for (const path of Object.keys(record.manifest.files)) this.assetFiles.delete(path.slice('public'.length));
    }
    this.view = null;
  }
  installed(type) {
    return [...this.records.values()].filter(record => !type || record.type === type);
  }
  // The workshop shows what is available. Consumers of installed assets must
  // keep using their own entry and target until the user completes an update.
  entries(type) {
    return this.catalog().items.filter(item => !type || item.type === type).map(item => {
      const record = this.records.get(item.id);
      if (!record) return item;
      const { dir, manifest, signature, preview, ...local } = record;
      return { ...item, ...local };
    });
  }
  async verifyPlugin(record) {
    const { dir, manifest, hydrating, migrating, ...item } = record;
    try {
      const verified = await this.storage.readVersion(item);
      check(verified.record.dir === dir, '安装目录与工坊包标识不符', 422);
      return verified.record;
    } catch (error) {
      // Never disturb a running previous version while staging an upgrade.
      const current = this.records.get(item.id);
      if (current?.sha256 === item.sha256 && !this.plugins?.packages?.get(item.id)?.fiber) {
        this.untrack(current);
        this.inactive.set(item.id, item);
        this.errors.set(item.id, message(error));
        this.emit(item.id, 'error');
      }
      throw error;
    }
  }
  file(id, path) {
    // Cordis publishes its manifest when a fiber becomes active. At that point
    // the package is verified and staged, but its durable pointer may still be
    // in flight. Serve the editor from the very same fiber, including rollback.
    const record = id === 'latex' ? this.plugins?.packages?.get(id)?.record : this.records.get(id);
    return record && Object.hasOwn(record.manifest.files, path) ? join(record.dir, path) : null;
  }
  asset(path) { return this.assetFiles.get(path) || this.firstView?.files.get(path) || null; }
  thumbnailItem(id) {
    const item = this.items.get(id) || this.records.get(id);
    const bundled = this.firstView?.enabled && this.releaseItems.get(id);
    return bundled?.type === 'portrait' && bundled.preview ? bundled : item;
  }
  preview(id) {
    const preview = this.thumbnailItem(id)?.preview;
    return preview ? '/api/workshop/preview/' + id + '?v=' + preview.sha256.slice(0, 16) : null;
  }
  // A workbench icon is requested before activation. Its small, hashed preview
  // must not install the character, fetch its portrait or stall first paint.
  async avatar(name) {
    check(!this.controller.signal.aborted, '工坊已关闭', 503);
    const spec = BUILTIN_COMPANION_SPECS.find(it => it.avatarImage === name);
    check(spec && this.managed, '头像图片不存在', 404);
    const id = companionWorldPack(name);
    const key = this.items.get(id)?.preview?.sha256;
    const picture = (bytes, placeholder) => ({ safe: name, bytes, mime: 'image/webp', placeholder });
    // Read this release's own picture directly. It must not wait for a download
    // slot, the network or the deadline below.
    const bundled = await this.bundledAvatar(id, name);
    if (bundled && (!key || key === bundled.sha256)) return picture(bundled.bytes);
    if (key) {
      let entry = this.avatarPreviews.get(id);
      if (entry?.key !== key) {
        clearTimeout(entry?.timer);
        entry = { key, attempts: 0 };
        this.avatarPreviews.set(id, entry);
        this.loadAvatar(id, entry);
      }
      // With a picture to show meanwhile, there is nothing to wait for.
      if (entry.loading && !bundled) {
        let timer;
        await Promise.race([entry.loading, new Promise(resolve => { timer = setTimeout(resolve, 1200); timer.unref(); })]);
        clearTimeout(timer);
      }
      if (entry.bytes) return picture(entry.bytes);
      // Tell open pages when the real picture arrives.
      entry.late = true;
    }
    if (bundled) return picture(bundled.bytes, true);
    return { mime: 'image/svg+xml', safe: name, placeholder: true,
      bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
        '<text x="32" y="46" font-size="42" text-anchor="middle" fill="#8295ad">' + spec.avatar + '</text></svg>') };
  }
  // Installed releases carry these pictures in first-view, a checkout in the art folder.
  async bundledAvatar(id, name) {
    const item = this.releaseItems.get(id);
    const file = item?.preview;
    if (!file || item.source !== 'official') return null;
    const packaged = await this.firstView?.preview(item);
    if (packaged) return { bytes: packaged, sha256: file.sha256 };
    try {
      const bytes = await regularFile(join(this.root, 'public/world/companion-avatars/default'),
        name.replace(/\.png$/, '.webp'), bounds.preview);
      return sha256(bytes) === file.sha256 ? { bytes, sha256: file.sha256 } : null;
    } catch { return null; }
  }
  loadAvatar(id, entry) {
    const current = () => !this.controller.signal.aborted && this.avatarPreviews.get(id) === entry;
    clearTimeout(entry.timer);
    entry.loading = this.previewBytes(id).then(bytes => {
      if (!current()) return;
      entry.bytes = bytes;
      if (entry.late) this.emit(id, 'avatar');
    }).catch(() => {
      if (!current()) return;
      const delay = this.avatarRetryDelays[Math.min(entry.attempts++, this.avatarRetryDelays.length - 1)];
      entry.timer = setTimeout(() => { if (current()) this.loadAvatar(id, entry); }, delay);
      entry.timer.unref();
    }).finally(() => { entry.loading = null; });
  }
  // Give consumers that cache by URL a new address once a late picture is ready.
  avatarVersion(name) {
    const entry = this.avatarPreviews.get(companionWorldPack(name));
    return entry?.late && entry.bytes ? entry.key.slice(0, 16) : '';
  }
  async previewBytes(id) {
    check(!this.controller.signal.aborted, '工坊已关闭', 503);
    const item = this.thumbnailItem(id);
    const file = item?.preview;
    check(file, '没有可用的预览图', 404);
    if (!this.previews.has(file.sha256)) {
      const active = () => !this.controller.signal.aborted && this.previews.get(file.sha256) === promise &&
        this.thumbnailItem(id)?.preview?.sha256 === file.sha256;
      const verifyActive = () => check(active(), '工坊预览已取消或超时', 503);
      const promise = Promise.resolve().then(() => this.smallDownload(async () => {
        verifyActive();
        const bundled = await this.firstView?.preview(item);
        verifyActive();
        if (bundled) return bundled;
        const path = 'preview-' + file.sha256 + '.webp';
        const cached = await this.storage.open(false).then(dir => regularFile(dir, path, bounds.preview)).catch(() => null);
        verifyActive();
        if (cached && sha256(cached) === file.sha256) return cached;
        const bytes = await this.sources.get(file, { preview: true });
        verifyActive();
        check(bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP', '预览图格式无效');
        const dir = await this.storage.open();
        await atomicWrite(join(dir, path), bytes, active).catch(() => {});
        verifyActive();
        return bytes;
      })).finally(() => this.previews.delete(file.sha256));
      this.previews.set(file.sha256, promise);
    }
    return this.previews.get(file.sha256);
  }
  invalidatePortraits(ids) {
    for (const [controller, request] of this.portraitRequests) if (!ids || ids.has(request.id)) controller.abort();
    this.portraitDownloads.invalidate(ids);
    return ids && this.portraitCache.remove(ids);
  }
  async portraitPreview(id, digest, signal) {
    check(!this.controller.signal.aborted, '工坊预览已取消或超时', 503);
    const item = this.items.get(id);
    check(item, '找不到工坊包', 404);
    check(item.type === 'portrait', '此工坊包不是立绘', 422);
    check(digest === undefined || digest === item.sha256, '工坊条目已更新，请重新确认', 409);
    check(!this.removing.has(id), '工坊包正在卸载，请稍后再试', 409);
    check(this.portraitRequests.size < 6, '立绘预览繁忙，请稍后重试', 503);
    const controller = new AbortController();
    const deadline = AbortSignal.any([controller.signal, this.controller.signal, AbortSignal.timeout(18000), signal].filter(Boolean));
    const active = () => !deadline.aborted && this.items.get(id)?.sha256 === item.sha256;
    const verifyActive = () => check(active(), '工坊预览已取消或超时', 503);
    const work = Promise.resolve().then(async () => {
      verifyActive();
      const record = this.records.get(id);
      const original = this.releaseItems.get(id);
      const bundled = this.firstView?.portraits.has(id) && this.firstView.files.get(original.entry.slice(6));
      const path = this.localItems.has(id) ? join(this.root, original.entry) : this.file(id, record?.entry) || bundled;
      if (path) {
        const body = await regularFile(dirname(path), basename(path), bounds.file);
        verifyActive();
        return { body, type: path.endsWith('.webp') ? 'image/webp' : 'image/png' };
      }
      check(item.bytes <= portraitPreviewLimits.zip, '立绘包过大，请下载后查看原图', 413);
      const body = await this.runPortraitPreview(async () => {
        verifyActive();
        const cached = await this.portraitCache.read(item);
        verifyActive();
        if (cached) return cached;
        const zip = await this.portraitDownloads.take(item, { preview: true, signal: deadline });
        verifyActive();
        const { manifest, files } = await openPackage(zip, item, portraitPreviewLimits);
        const image = files.get(manifest.entry);
        if (item.source === 'community') await validateData(item, manifest, files);
        else validateBondAsset(image, basename(manifest.entry));
        verifyActive();
        const preview = await sharp(image, { limitInputPixels: 16_000_000, failOn: 'warning' })
          .timeout({ seconds: 5 }).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 89, alphaQuality: 100, effort: 3 }).toBuffer();
        verifyActive();
        await this.portraitCache.write(item, preview, active);
        verifyActive();
        return preview;
      });
      return { body, type: 'image/webp' };
    }).finally(() => this.portraitRequests.delete(controller));
    this.portraitRequests.set(controller, { id, work });
    return work;
  }
  get(id) {
    const current = this.records.get(id) || this.inactive.get(id);
    const cleanup = this.cleanupPending.get(id);
    const raw = this.items.get(id) || current || cleanup;
    if (!raw) return;
    const { signature, dir, manifest, preview, ...item } = raw;
    const local = this.localItems.has(id);
    const original = this.releaseItems.get(id);
    const installedVersion = local ? original?.version : current?.version;
    // Default badges describe this build. A catalog aimed at a newer release
    // can offer extra choices, but cannot change this build's recommendation.
    if (item.source === 'official' && item.type === 'portrait') {
      item.target = { ...item.target, default: original?.target?.default === true };
    }
    const error = this.errors.get(id);
    const bundled = this.firstView && original?.sha256 === item.sha256 && original?.source === 'official';
    const hasPortrait = this.firstView?.portraits.has(id);
    const thumbnail = this.preview(id);
    return { ...item, ...(thumbnail ? { preview: thumbnail } : {}), local,
      included: !!(hasPortrait || (bundled && this.firstView.world.includes(id))),
      removing: this.removing.has(id), cleanupPending: Boolean(cleanup),
      offlineInstall: !!(bundled && this.firstView.archives.has(id)),
      installed: !!installedVersion, installedVersion, retired: retired(item), repair: this.inactive.has(id) && !retired(item),
      compatible: semver.satisfies(this.version, item.engine),
      updateAvailable: !!current && semver.gt(item.version, current.version),
      status: this.downloading.has(id) ? 'downloading' : error ? 'error' : installedVersion ? 'installed' : 'idle',
      ...(error ? { error } : {}) };
  }
  catalog() {
    this.view ??= [...new Set([...this.items.keys(), ...this.records.keys(), ...this.inactive.keys(), ...this.cleanupPending.keys()])].map(id => this.get(id));
    return { managed: this.managed, items: this.view, offline: !!this.offline, cachedAt: this.cachedAt || null,
      mirrorAvailable: this.sources.hasMirror, localAvailable: !!this.sources.localDir,
      refreshing: !!this.refreshing, error: this.error || '', source: this.sources.source, activeSource: this.sources.activeSource };
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(id, action, removed) {
    this.view = null;
    const event = { id, action, item: this.get(id) ?? (removed && { id, type: removed.type, installed: false }) };
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* A disconnected client cannot roll back a committed install. */ }
    }
  }
  touch() {
    if (this.autoRefresh && !this.refreshing && Date.now() - (this.lastAttempt || 0) > refreshInterval)
      void this.refresh({ background: true });
    return this.catalog();
  }
  cacheName(edition) {
    return this.edition === 'catalog-v2.json' && edition === 'catalog.json' ? 'catalog-v2-fallback.json' : edition;
  }
  async refresh({ background = false } = {}) {
    await this.ready;
    if (!this.refreshing && !this.controller.signal.aborted) {
      this.lastAttempt = Date.now();
      const load = async edition => ({ edition, next: await this.sources.get(null, { edition, validate: bytes => this.verifyNext(bytes, edition) }) });
      this.refreshing = load(this.edition).catch(error => {
        if (this.edition === 'catalog-v2.json' && this.activeEdition === 'catalog.json' && error.status === 404) return load('catalog.json');
        throw error;
      }).then(async ({ edition, next }) => {
        const active = () => !this.controller.signal.aborted;
        if (!active()) return;
        await atomicWrite(join(await this.storage.open(), this.cacheName(edition)), JSON.stringify(next), active);
        if (!active()) return;
        this.useCatalog(next);
        this.activeEdition = edition;
        // The source works again, so do not wait for the next scheduled attempt.
        for (const [id, entry] of this.avatarPreviews) if (!entry.bytes && !entry.loading) this.loadAvatar(id, entry);
        this.cachedAt = new Date().toISOString();
        this.error = '';
        this.offline = false;
      }).catch(error => {
        this.offline = true;
        const usableOffline = this.firstView?.enabled && [404, 503].includes(error.status);
        this.error = background && usableOffline ? '' : message(error);
        this.sources.activeSource = this.cachedAt ? 'cache' : 'bundled';
      }).finally(() => { this.refreshing = null; this.emit(null, 'catalog'); });
    }
    await this.refreshing;
    return this.catalog();
  }
  async chooseSource(source) {
    check(['auto', 'github'].includes(source) || (source === 'cn' && this.sources.hasMirror), '工坊下载源无效');
    await this.refreshing;
    check(!this.controller.signal.aborted, '工坊已关闭', 503);
    this.store?.setSetting('workshop.source', source);
    this.sources.source = source;
    this.sources.activeSource = this.cachedAt ? 'cache' : 'bundled';
    return this.refresh();
  }

  dependencies(item) {
    // Existing dependencies were already checked on activation. A replacement
    // can introduce a cycle if any transitive dependency leads back to this ID.
    const pending = Object.keys(item.dependencies), seen = new Set();
    while (pending.length) {
      const id = pending.pop();
      check(id !== item.id, '工坊包依赖形成了循环', 409);
      if (seen.has(id)) continue;
      seen.add(id);
      const record = this.records.get(id);
      if (record) pending.push(...Object.keys(record.dependencies));
    }
    for (const [id, range] of Object.entries(item.dependencies)) {
      const installed = this.get(id);
      check(installed?.installed && !installed.repair && semver.satisfies(installed.installedVersion, range),
        '请先安装兼容的依赖包 ' + id + ' ' + range, 409);
    }
    for (const other of this.records.values()) {
      const range = other.dependencies[item.id];
      check(!range || semver.satisfies(item.version, range), other.title + ' 仍需当前版本', 409);
    }
  }
  async activate(record, payload, previous) {
    if (record.type === 'plugin') await this.plugins.applyPackage(record, previous);
    if (record.type === 'theme') await this.themes?.prepare(payload);
    if (dataTypes.has(record.type)) await this.data.apply(record, payload, previous);
  }
  async deactivate(record) {
    if (record.type === 'plugin') await this.plugins.removePackage(record.id);
    if (dataTypes.has(record.type)) await this.data.remove(record);
  }
  async reactivate(previous) {
    const { dir, manifest, ...item } = previous;
    const { files } = await this.storage.readVersion(item);
    const payload = await validateData(previous, previous.manifest, files);
    await this.activate(previous, payload);
  }
  serialize(task) {
    const next = this.switching.then(task);
    this.switching = next.catch(() => {});
    return next;
  }
  async ensure(id) {
    await this.ready;
    if (this.records.has(id) || this.tombstones.has(id) || this.localItems.has(id)) return this.get(id);
    return this.install(id, { automatic: true });
  }
  async install(id, { version, sha256: digest, confirmed, automatic = false } = {}) {
    await this.ready;
    const item = this.items.get(id);
    check(isId(id) && item, '找不到工坊包', 404);
    check(!this.removing.has(id), '工坊包正在卸载，请稍后再试', 409);
    check(!this.controller.signal.aborted && !this.localItems.has(id), '当前文件由源码工作区管理', 409);
    check(!automatic || (artwork(item) && (item.type === 'world' || this.releaseItems.get(id)?.target.default)),
      '仅允许自动下载官方默认美术资源', 403);
    check((version === undefined || version === item.version) && (digest === undefined || digest === item.sha256),
      '工坊条目已更新，请重新确认', 409);
    if (needsConsent(item)) {
      check(confirmed === true && version === item.version && digest === item.sha256,
        '此插件以本机账号完整权限运行，请确认当前版本再安装', 403);
    }
    check(semver.satisfies(this.version, item.engine), '此工坊包与当前星港版本不兼容', 409);
    const before = this.records.get(id);
    const broken = this.inactive.get(id);
    check(!broken || (broken.source === item.source && broken.type === item.type &&
      (broken.sha256 === item.sha256 || semver.gt(item.version, broken.version))), '不能降级或替换同一版本的工坊包', 409);
    if (before?.sha256 === item.sha256 || (automatic && (before || this.tombstones.has(id)))) return this.get(id);
    check(!before || (semver.gt(item.version, before.version) && item.source === before.source &&
      item.type === before.type), '不能降级或替换同一版本的工坊包', 409);
    if (this.downloading.has(id)) return this.downloading.get(id);
    this.dependencies(item);
    this.errors.delete(id);
    // Join an existing preview before waiting for an installation slot.
    const shared = item.type === 'portrait' && this.portraitDownloads.has(item) ? this.portraitDownloads.take(item) : null;
    shared?.catch(() => {});
    const work = this.download(async () => {
      const bytes = item.type === 'portrait' ? await (shared || this.portraitDownloads.take(item))
        : await this.firstView?.archive(item) ?? await this.sources.get(item);
      const pkg = await openPackage(bytes, item);
      const payload = await validateData(item, pkg.manifest, pkg.files);
      const record = await this.storage.stage(item, pkg);
      try {
        await this.serialize(async () => {
          check(this.items.get(id)?.signature === item.signature && this.records.get(id) === before && this.inactive.get(id) === broken,
            '工坊包已变更，请重试', 409);
          this.dependencies(item);
          const previousPointer = record.type === 'theme' && (before || broken) ? await this.storage.readPointer(id) : null;
          await this.activate(record, payload, before);
          try {
            await this.storage.commit(id, { item, ...(needsConsent(item) ? { confirmedHash: item.sha256 } : {}),
              ...(record.type === 'theme' ? { adaptiveTheme: true } : {}) });
          } catch (error) {
            if (before) await this.reactivate(before);
            else await this.deactivate(record);
            throw error;
          }
          if (record.type === 'theme') {
            try { this.themes?.track(record.id, payload.theme); }
            catch (error) {
              await this.storage.commit(id, previousPointer || { removed: true });
              throw error;
            }
          }
          this.track(record);
          this.tombstones.delete(id);
          this.cleanupPending.delete(id);
        });
      } catch (error) {
        await this.storage.discard(record).catch(() => {});
        throw error;
      }
      if (before) await this.storage.discard(before).catch(() => {});
    }).catch(error => {
      this.errors.set(id, message(error));
      throw failure(message(error), error.status || 400);
    }).finally(() => {
      this.downloading.delete(id);
      this.emit(id, this.errors.has(id) ? 'error' : before ? 'update' : 'install');
    }).then(() => this.get(id));
    this.downloading.set(id, work);
    this.emit(id, 'downloading');
    return work;
  }
  async remove(id) {
    await this.ready;
    check(!this.controller.signal.aborted, '工坊已关闭', 503);
    check(!this.downloading.has(id) && !this.removing.has(id), '工坊包正在安装，请稍后再试', 409);
    this.removing.add(id);
    this.emit(id, 'removing');
    let removed;
    try { await this.serialize(async () => {
      const record = this.records.get(id);
      const pending = this.cleanupPending.get(id);
      const candidate = record || this.inactive.get(id) || pending;
      check(candidate, '找不到已安装的工坊包', 404);
      const { dir, manifest, ...listing } = candidate;
      if (record) {
        for (const other of this.records.values()) {
          check(!Object.hasOwn(other.dependencies, id), '请先卸载依赖此包的 ' + other.title, 409);
        }
        await this.deactivate(record);
      }
      if (!pending) {
        try { await this.storage.commit(id, { removed: true, cleanup: listing }); }
        catch (error) {
          if (record) await this.reactivate(record);
          throw error;
        }
      }
      if (record?.type === 'theme') {
        try { this.themes?.track(id, null); }
        catch (error) { await this.storage.commit(id, { item: listing }); throw error; }
      }
      if (record) this.untrack(record);
      this.inactive.delete(id);
      this.tombstones.add(id);
      this.cleanupPending.set(id, listing);
      removed = candidate;
      if (listing.type === 'portrait') await this.invalidatePortraits(new Set([id]));
      try {
        await this.storage.discardInactive(listing);
        // Its own page used to clear this download. Nothing else can now.
        if (retired(listing) && this.dataDir) await rm(join(this.dataDir, 'plugins', id), { recursive: true, force: true });
        await this.storage.commit(id, { removed: true });
        this.cleanupPending.delete(id);
        this.errors.delete(id);
      } catch {
        this.errors.set(id, cleanupError);
        throw failure(cleanupError, 409);
      }
    }); } finally {
      this.removing.delete(id);
      this.emit(id, removed ? 'remove' : 'remove-settled', removed);
    }
  }
  async close() {
    clearInterval(this.timer);
    this.controller.abort();
    for (const { timer } of this.avatarPreviews.values()) clearTimeout(timer);
    this.invalidatePortraits();
    await this.ready;
    for (;;) {
      const switching = this.switching;
      const cache = this.portraitCache.queue;
      await Promise.allSettled([this.refreshing, ...this.downloading.values(), ...this.previews.values(),
        ...[...this.portraitRequests.values()].map(request => request.work), switching]);
      await this.portraitDownloads.drained();
      await cache;
      if (!this.refreshing && !this.downloading.size && !this.previews.size && !this.portraitRequests.size &&
          switching === this.switching && cache === this.portraitCache.queue) break;
    }
    this.listeners.clear();
  }
}
