import { constants, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { atomicWrite, directory, regularFile } from '../workshop/storage.mjs';
import { check, sha256 } from '../workshop/archive.mjs';
import { accountSnapshot, engine } from './engine.mjs';
import { exportThemePack, importThemePack, mediaId, mediaRefs, mediaUses, themeLimit, verifyThemeMedia } from './pack.mjs';
import { cleanImage, imageLimit } from './images.mjs';
import { svgCsp, svgLimit } from './svg.mjs';
import { verifyVideo, videoLimit } from './video.mjs';
import { thumbnail } from './ingest.mjs';
import { ThemeProposals } from './proposals.mjs';
import { measureBackdrops } from './backdrops.mjs';

const mime = { png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', svg: 'image/svg+xml' };
const localId = /^local-[a-f0-9-]{36}$/;
const setting = 'custom-themes';
const uploadLife = 24 * 60 * 60 * 1000;
const leaseSetting = 'custom-themes.media-leases';
export class Themes {
  installed = new Map();
  previews = new Map();
  queue = Promise.resolve();

  constructor({ dataDir, store, notify, appVersion = '0.5.0', clock = Date.now }) {
    this.dataDir = dataDir;
    this.store = store;
    this.notify = notify;
    this.appVersion = appVersion;
    this.clock = clock;
    this.proposals = new ThemeProposals(this);
    this.uploads = new Map(Object.entries(store.setting(leaseSetting, {})));
    this.state = store.setting(setting, { activeId: null, revision: 0, local: {} });
  }
  serial(action) {
    const next = this.queue.then(action);
    this.queue = next.catch(() => {});
    return next;
  }
  folder() { return directory(this.dataDir, 'themes', true).then(path => directory(path, 'media', true)); }
  get(id) { return this.installed.get(id) || (Object.hasOwn(this.state.local, id) ? this.state.local[id] : null); }
  snapshot() {
    const { activeId, revision } = this.state;
    return { activeId, revision, theme: this.get(activeId) };
  }
  list() {
    return { ...this.snapshot(), local: this.state.local, installed: Object.fromEntries(this.installed) };
  }
  commit(changes) {
    const state = { ...this.state, ...changes, revision: this.state.revision + 1 };
    this.store.setSetting(setting, state);
    this.state = state;
    this.publishAccountTheme();
    this.notify(this.snapshot());
  }
  publishAccountTheme() {
    const { activeId, theme } = this.snapshot();
    const file = join(this.dataDir, accountSnapshot);
    const temporary = file + '.' + randomUUID();
    const entry = theme ? { theme: engine.accountTheme(theme) } : { activeId };
    try {
      writeFileSync(temporary, JSON.stringify(entry), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
    } catch {
      try { unlinkSync(temporary); } catch {}
      try { unlinkSync(file); } catch {}
    }
  }
  revision(value) { check(value === this.state.revision, '主题已在其他窗口更新，请重试', 409); }
  // Workshop calls these on either side of its durable installation pointer.
  prepare(payload) { return this.serial(() => this.writeMedia(payload.media, true)); }
  track(id, theme, { hydrating = false } = {}) {
    const key = 'workshop-' + id;
    const previous = this.installed.get(key);
    if (theme) this.installed.set(key, theme);
    else this.installed.delete(key);
    try {
      if (!hydrating) this.commit(this.state.activeId === key && !theme ? { activeId: previous?.base === 'light' ? 'light' : 'sea' } : {});
    } catch (error) {
      if (previous) this.installed.set(key, previous);
      else this.installed.delete(key);
      throw error;
    }
    if (previous) void this.serial(() => this.cleanup(mediaRefs(previous))).catch(() => {});
  }
  async ready() {
    if (this.state.activeId?.startsWith('workshop-') && !this.installed.has(this.state.activeId)) this.commit({ activeId: 'sea' });
    this.publishAccountTheme();
    await this.serial(() => this.sweep());
    if (!this.timer) {
      this.timer = setInterval(() => { void this.serial(() => this.sweep()).catch(() => {}); }, 60 * 60 * 1000);
      this.timer.unref();
    }
  }
  async close() {
    clearInterval(this.timer);
    await this.proposals.queue;
    await this.queue;
  }
  async sweep() {
    await this.cleanup();
    await this.proposals.reapInboxes();
  }
  async proposalAvailable(proposal) {
    const media = new Set(mediaRefs(proposal.theme));
    const origins = new Set((proposal.assets || []).map(asset => asset.originalId).filter(Boolean));
    if (!media.size && !origins.size) return true;
    const present = async (dir, id) => {
      const info = await lstat(join(dir, id)).catch(() => null);
      return !!info?.isFile() && !info.isSymbolicLink() && info.size > 0;
    };
    const retained = this.retained();
    const originalRefs = this.proposals.retainedOriginals();
    const folder = await this.folder();
    for (const id of media) {
      if (!engine.asset.test(id) || !retained.has(id) || !await present(folder, id)) return false;
    }
    if (origins.size) {
      const dir = await this.proposals.folder();
      for (const id of origins) {
        if (!/^[a-f0-9]{64}\.(?:png|webp|jpe?g)$/.test(id) || !originalRefs.has(id) || !await present(dir, id)) return false;
      }
    }
    return true;
  }
  async seedAssetSize(id, original) {
    check((original ? /^[a-f0-9]{64}\.(?:png|webp|jpe?g)$/ : engine.asset).test(id), '基版素材无效', 422);
    const dir = original ? await this.proposals.folder() : await this.folder();
    const info = await lstat(join(dir, id));
    check(info.isFile() && !info.isSymbolicLink() && info.size > 0, '基版素材无效', 422);
    return info.size;
  }
  async repairProposalThumbnails(proposal) {
    for (const view of ['home', 'chat']) {
      const layer = engine.sceneForView(proposal.theme, view)?.layers[0] ?? proposal.theme.wallpaper;
      const source = layer?.poster || layer?.asset;
      const id = proposal.thumbnails?.[view] || proposal.thumbnail;
      if (!source || !id || !engine.asset.test(id) || await this.seedAssetSize(id, false).catch(() => 0)) continue;
      try {
        const bytes = await thumbnail(await this.readMedia(source));
        if (mediaId(bytes, 'webp') === id && this.retained().has(id))
          await this.serial(() => this.writeMedia(new Map([[id, bytes]]), false));
      } catch { /* Card can still use the proposal without a thumbnail. */ }
    }
  }
  readMedia(id) { return this.folder().then(dir => this.readAsset(dir, id, videoLimit)); }
  async readAsset(dir, id, limit) {
    const bytes = await regularFile(dir, id, limit);
    check(sha256(bytes) === id.split('.')[0], '主题素材已损坏', 422);
    return bytes;
  }
  lease(ids) {
    const expires = this.clock() + uploadLife;
    // Renewal extends the aggregate lease for identical bytes. Saves and removals
    // cannot invalidate a lease another window still holds.
    const leases = new Map(this.uploads);
    for (const id of ids) leases.set(id, Math.max(leases.get(id) || 0, expires));
    this.store.setSetting(leaseSetting, Object.fromEntries(leases));
    this.uploads = leases;
  }
  retained() {
    const ids = new Set([...Object.values(this.state.local), ...this.installed.values()].flatMap(mediaRefs));
    for (const [id, expires] of this.uploads) {
      if (expires > this.clock()) ids.add(id);
    }
    for (const id of this.proposals.retainedMedia()) ids.add(id);
    return ids;
  }
  async cleanup(candidates) {
    const dir = await this.folder();
    const retained = this.retained();
    const files = new Set(candidates || await readdir(dir));
    const expired = [];
    for (const id of files) {
      if (engine.asset.test(id) && !retained.has(id)) {
        const path = join(dir, id);
        try {
          if (!candidates && !this.uploads.has(id) && this.clock() - (await lstat(path)).mtimeMs < uploadLife) continue;
          await unlink(path);
        } catch (error) {
          // A locked file stays on disk and keeps its lease record until a later pass.
          if (error.code !== 'ENOENT') continue;
        }
      }
      if (this.uploads.has(id) && this.uploads.get(id) <= this.clock()) expired.push(id);
    }
    if (!candidates) for (const id of this.uploads.keys()) {
      if (!files.has(id) && this.uploads.get(id) <= this.clock()) expired.push(id);
    }
    if (expired.length) {
      const leases = new Map(this.uploads);
      for (const id of expired) leases.delete(id);
      this.store.setSetting(leaseSetting, Object.fromEntries(leases));
      this.uploads = leases;
    }
    if (!candidates) await this.proposals.cleanupOriginals();
  }
  async writeMedia(media, temporary, signal) {
    if (!media.size) return;
    const dir = await this.folder();
    for (const [id, bytes] of media) {
      signal?.throwIfAborted();
      const current = await regularFile(dir, id, videoLimit).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!current || sha256(current) !== id.split('.')[0]) await atomicWrite(join(dir, id), bytes, () => !signal?.aborted);
    }
    if (temporary) this.lease(media.keys());
  }
  update({ revision, action, id, theme, activate, sourceMessageId, sourceThemeId }) {
    return this.serial(async () => {
      this.revision(revision);
      if (action === 'activate') {
        check(engine.official.includes(id) || this.get(id), '找不到主题', 404);
        if (id !== this.state.activeId) this.commit({ activeId: id });
        return this.list();
      }
      const local = { ...this.state.local };
      const origins = { ...this.state.origins };
      const previousOrigins = origins[id] || {};
      const previous = this.get(id);
      if (action === 'delete') {
        check(localId.test(id) && previous, '找不到本地主题', 404);
        delete local[id];
        delete origins[id];
        this.commit({ local, origins, ...(id === this.state.activeId ? { activeId: previous.base === 'light' ? 'light' : 'sea' } : {}) });
      } else {
        check(action === 'save', '主题操作无效');
        if (id != null) check(localId.test(id) && previous, '找不到本地主题', 404);
        else { check(Object.keys(local).length < 128, '本地主题数量已达上限', 409); id = 'local-' + randomUUID(); }
        const valid = engine.validate(engine.withoutBackdrops(theme));
        const retained = this.retained();
        check(valid && mediaRefs(valid).every(asset => retained.has(asset)), '主题或媒体引用无效', 422);
        const dir = await this.folder();
        for (const [asset, types] of mediaUses(valid)) {
          const bytes = await regularFile(dir, asset, videoLimit);
          check(sha256(bytes) === asset.split('.')[0], '主题媒体已损坏', 422);
          if (/\.(webp|png)$/.test(asset) || types.has('still') && asset.endsWith('.svg')) {
            await verifyThemeMedia(valid, asset, bytes, types);
          }
        }
        const outputs = mediaRefs(valid);
        const proposal = sourceMessageId ? this.store.themeSource?.(valid, sourceMessageId, outputs) : null;
        check(!sourceMessageId || proposal, '主题来源提案已失效', 422);
        const unchanged = isDeepStrictEqual(valid, engine.withoutBackdrops(previous));
        local[id] = unchanged && (engine.hasAdvanced(valid) ? previous.backdrops?.version === 3 :
          previous.backdrops?.version !== 1) ? previous : await measureBackdrops(valid, async asset => {
          const bytes = await regularFile(dir, asset, videoLimit);
          return sha256(bytes) === asset.split('.')[0] ? bytes : null;
        }, { viewport: proposal?.viewport });
        // Workshop changes can advance the revision while a file is read.
        this.revision(revision);
        const source = sourceMessageId ? this.store.themeSource?.(valid, sourceMessageId, outputs)?.origins :
          (sourceThemeId && Object.hasOwn(origins, sourceThemeId) ? origins[sourceThemeId] : this.store.themeSource?.(local[id], null, outputs)?.origins);
        check(!sourceMessageId || source, '主题来源提案已失效', 422);
        const keep = Object.fromEntries(outputs.flatMap(asset => {
          const refs = source?.[asset] || previousOrigins[asset];
          return refs?.length ? [[asset, refs]] : [];
        }));
        if (Object.keys(keep).length) origins[id] = keep;
        else delete origins[id];
        this.commit({ local, origins, ...(activate === true ? { activeId: id } : {}) });
      }
      await this.cleanup(mediaRefs(previous)).catch(() => {});
      const oldOriginals = Object.values(previousOrigins).flat();
      if (oldOriginals.length) await this.proposals.cleanupOriginals(oldOriginals).catch(() => {});
      return this.list();
    });
  }
  async import(bytes, revision) {
    const payload = await importThemePack(bytes, this.appVersion);
    return this.serial(async () => {
      this.revision(revision);
      check(Object.keys(this.state.local).length < 128, '本地主题数量已达上限', 409);
      await this.writeMedia(payload.media, false);
      this.revision(revision);
      const id = 'local-' + randomUUID();
      this.commit({ local: { ...this.state.local, [id]: payload.theme } });
      return { ...this.list(), importedId: id };
    });
  }
  export(id, draft) {
    return this.serial(async () => {
      const theme = id ? this.get(id) : engine.validate(draft);
      check(theme, '找不到主题', 404);
      const dir = await this.folder();
      const registered = this.retained();
      return exportThemePack(theme, asset => {
        check(registered.has(asset), '找不到主题媒体', 404);
        return regularFile(dir, asset, videoLimit);
      });
    });
  }
  async upload(bytes, type, poster) {
    if (type === 'image') {
      const { clean, colors } = await cleanImage(bytes);
      const id = mediaId(clean, 'webp');
      await this.serial(() => this.writeMedia(new Map([[id, clean]]), true));
      return { id, ...colors };
    }
    check(['webm', 'mp4'].includes(type) && typeof poster === 'string' && /^[a-f0-9]{64}\.webp$/.test(poster), '视频需要 WebP 海报', 422);
    verifyVideo(bytes, type);
    const id = mediaId(bytes, type);
    await this.serial(async () => {
      check(this.retained().has(poster), '找不到海报', 404);
      const picture = await regularFile(await this.folder(), poster, imageLimit);
      await verifyThemeMedia({ schemaVersion: 1 }, poster, picture, new Set(['poster']));
      await this.writeMedia(new Map([[id, bytes]]), false);
      this.lease([id, poster]);
    });
    return { id, poster };
  }
  // Theme cards show many wallpapers at once, so they get a small copy instead of the full picture.
  async preview(id) {
    check(/^[a-f0-9]{64}\.(?:webp|png)$/.test(id) && this.retained().has(id), '找不到主题媒体', 404);
    let picture = this.previews.get(id);
    if (!picture) {
      picture = this.readMedia(id).then(thumbnail);
      this.previews.set(id, picture);
      if (this.previews.size > 64) this.previews.delete(this.previews.keys().next().value);
      picture.catch(() => { if (this.previews.get(id) === picture) this.previews.delete(id); });
    }
    return picture;
  }
  async serve(req, res, id) {
    check(engine.asset.test(id) && this.retained().has(id), '找不到主题媒体', 404);
    const ext = id.split('.').at(-1);
    const path = join(await this.folder(), id);
    const info = await lstat(path);
    check(info.isFile() && !info.isSymbolicLink() && info.size <= (ext === 'svg' ? svgLimit : videoLimit), '找不到主题媒体', 404);
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await file.stat();
      check(stat.isFile() && stat.ino === info.ino && stat.dev === info.dev && stat.size === info.size, '找不到主题媒体', 404);
      const size = stat.size;
      const headers = { 'Content-Type': mime[ext], 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=31536000, immutable' };
      if (ext === 'svg') headers['Content-Security-Policy'] = svgCsp;
      const raw = req.headers.range;
      let start = 0, end = size - 1;
      if (raw) {
        const range = /^bytes=(\d*)-(\d*)$/.exec(raw);
        if (range && (range[1] || range[2])) {
          if (range[1]) {
            start = Number(range[1]);
            if (range[2]) end = Math.min(end, Number(range[2]));
          } else start = Math.max(0, size - Number(range[2]));
        } else start = size;
        if (!Number.isSafeInteger(start) || start >= size || start > end) {
          res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size, 'Content-Length': 0 });
          res.end();
          return;
        }
        headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      }
      res.writeHead(raw ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') res.end();
      else await pipeline(file.createReadStream({ start, end }), res).catch(error => {
        if (!res.destroyed) throw error;
      });
    } finally { await file.close(); }
  }
}

export async function binary(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    check(false, '主题文件过大', 413);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); check(false, '主题文件过大', 413); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function handleThemes({ themes, req, res, url, remote, json, body }) {
  const path = url.pathname, method = req.method;
  if (path === '/api/themes/active' && method === 'GET') return json(res, themes.snapshot());
  const asset = /^\/api\/themes\/media\/([\w.]+)$/.exec(path);
  if (asset && ['GET', 'HEAD'].includes(method)) return themes.serve(req, res, asset[1]);
  check(!remote, '此操作仅限电脑端', 403);
  const preview = /^\/api\/themes\/previews\/([\w.]+)$/.exec(path);
  if (preview && method === 'GET') {
    const bytes = await themes.preview(preview[1]);
    res.writeHead(200, { 'Content-Type': mime.webp, 'Content-Length': bytes.length, 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=31536000, immutable' });
    return res.end(bytes);
  }
  const status = /^\/api\/themes\/proposals\/([\w-]+)\/([\w-]+)$/.exec(path);
  if (status && method === 'GET') {
    const row = themes.store.messageById(status[1], status[2]);
    const proposal = row?.details?.themeProposal;
    res.setHeader('Cache-Control', 'no-store');
    const available = !!(row?.status === 'complete' && proposal?.assistantMessageId === row.id &&
      proposal.runId === row.details.runId && await themes.proposalAvailable(proposal));
    if (available && url.searchParams.has('repairThumbnail')) await themes.repairProposalThumbnails(proposal);
    return json(res, { available });
  }
  const original = /^\/api\/themes\/originals\/([\w.]+)$/.exec(path);
  if (original && method === 'GET') {
    const bytes = await themes.proposals.readOriginal(original[1]);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="' + original[1] + '"',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': bytes.length });
    return res.end(bytes);
  }
  if (path === '/api/themes' && method === 'GET') return json(res, themes.list());
  if (path === '/api/themes' && method === 'PUT') return json(res, await themes.update(await body(engine.limits.configBytes, '主题配置过大')));
  if (path === '/api/themes/media' && method === 'POST') {
    const type = url.searchParams.get('type');
    return json(res, await themes.upload(await binary(req, type === 'image' ? imageLimit : videoLimit), type, url.searchParams.get('poster')), 201);
  }
  if (path === '/api/themes/import' && method === 'POST') {
    return json(res, await themes.import(await binary(req, themeLimit), Number(url.searchParams.get('revision') ?? NaN)), 201);
  }
  if (path === '/api/themes/export' && method === 'POST') {
    const { id, theme } = await body(engine.limits.configBytes, '主题配置过大');
    const bytes = await themes.export(id, theme);
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="starport-theme.zip"', 'Content-Length': bytes.length });
    return res.end(bytes);
  }
  return json(res, { error: '找不到主题接口' }, 404);
}
