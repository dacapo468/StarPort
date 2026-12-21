import { constants, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { atomicWrite, directory, regularFile } from '../workshop/storage.mjs';
import { check, sha256 } from '../workshop/archive.mjs';
import { accountSnapshot, engine } from './engine.mjs';
import { exportThemePack, importThemePack, mediaId, mediaRefs, themeLimit } from './pack.mjs';
import { cleanImage, imageLimit } from './images.mjs';
import { verifyVideo, videoLimit } from './video.mjs';

const mime = { png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' };
const localId = /^local-[a-f0-9-]{36}$/;
const setting = 'custom-themes';
const uploadLife = 24 * 60 * 60 * 1000;
const leaseSetting = 'custom-themes.media-leases';
export class Themes {
  installed = new Map();
  queue = Promise.resolve();

  constructor({ dataDir, store, notify, appVersion = '0.5.0', clock = Date.now }) {
    this.dataDir = dataDir;
    this.store = store;
    this.notify = notify;
    this.appVersion = appVersion;
    this.clock = clock;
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
    const entry = theme ? { theme: { ...theme, name: 'Account', description: '', wallpaper: { kind: 'none' } } } : { activeId };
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
    await this.serial(() => this.cleanup());
    if (!this.timer) {
      this.timer = setInterval(() => { void this.serial(() => this.cleanup()).catch(() => {}); }, 60 * 60 * 1000);
      this.timer.unref();
    }
  }
  async close() {
    clearInterval(this.timer);
    await this.queue;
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
  }
  async writeMedia(media, temporary) {
    if (!media.size) return;
    const dir = await this.folder();
    for (const [id, bytes] of media) {
      const current = await regularFile(dir, id, videoLimit).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!current || sha256(current) !== id.split('.')[0]) await atomicWrite(join(dir, id), bytes);
    }
    if (temporary) this.lease(media.keys());
  }
  update({ revision, action, id, theme, activate }) {
    return this.serial(async () => {
      this.revision(revision);
      if (action === 'activate') {
        check(engine.official.includes(id) || this.get(id), '找不到主题', 404);
        if (id !== this.state.activeId) this.commit({ activeId: id });
        return this.list();
      }
      const local = { ...this.state.local };
      const previous = this.get(id);
      if (action === 'delete') {
        check(localId.test(id) && previous, '找不到本地主题', 404);
        delete local[id];
        this.commit({ local, ...(id === this.state.activeId ? { activeId: previous.base === 'light' ? 'light' : 'sea' } : {}) });
      } else {
        check(action === 'save', '主题操作无效');
        if (id != null) check(localId.test(id) && previous, '找不到本地主题', 404);
        else { check(Object.keys(local).length < 128, '本地主题数量已达上限', 409); id = 'local-' + randomUUID(); }
        const valid = engine.validate(theme);
        check(valid && mediaRefs(valid).every(asset => this.retained().has(asset)), '主题或媒体引用无效', 422);
        for (const asset of mediaRefs(valid)) {
          const bytes = await regularFile(await this.folder(), asset, videoLimit);
          check(sha256(bytes) === asset.split('.')[0], '主题媒体已损坏', 422);
        }
        // Workshop changes can advance the revision while a file is read.
        this.revision(revision);
        local[id] = valid;
        this.commit({ local, ...(activate === true ? { activeId: id } : {}) });
      }
      await this.cleanup(mediaRefs(previous)).catch(() => {});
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
      await this.writeMedia(new Map([[id, bytes]]), false);
      this.lease([id, poster]);
    });
    return { id, poster };
  }
  async serve(req, res, id) {
    check(engine.asset.test(id) && this.retained().has(id), '找不到主题媒体', 404);
    const path = join(await this.folder(), id);
    const info = await lstat(path);
    check(info.isFile() && !info.isSymbolicLink() && info.size <= videoLimit, '找不到主题媒体', 404);
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await file.stat();
      check(stat.isFile() && stat.ino === info.ino && stat.dev === info.dev && stat.size === info.size, '找不到主题媒体', 404);
      const size = stat.size, ext = id.split('.').at(-1);
      const headers = { 'Content-Type': mime[ext], 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=31536000, immutable' };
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
  if (path === '/api/themes' && method === 'GET') return json(res, themes.list());
  if (path === '/api/themes' && method === 'PUT') return json(res, await themes.update(await body(8192, '主题配置超过 8 KiB')));
  if (path === '/api/themes/media' && method === 'POST') {
    const type = url.searchParams.get('type');
    return json(res, await themes.upload(await binary(req, type === 'image' ? imageLimit : videoLimit), type, url.searchParams.get('poster')), 201);
  }
  if (path === '/api/themes/import' && method === 'POST') {
    return json(res, await themes.import(await binary(req, themeLimit), Number(url.searchParams.get('revision') ?? NaN)), 201);
  }
  if (path === '/api/themes/export' && method === 'POST') {
    const { id, theme } = await body(8192, '主题配置超过 8 KiB');
    const bytes = await themes.export(id, theme);
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="starport-theme.zip"', 'Content-Length': bytes.length });
    return res.end(bytes);
  }
  return json(res, { error: '找不到主题接口' }, 404);
}
