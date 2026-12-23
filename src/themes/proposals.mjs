import { lstat, opendir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { check, sha256 } from '../workshop/archive.mjs';
import { atomicWrite, directory, regularFile } from '../workshop/storage.mjs';
import { openInbox, originalLimit, recoverInbox, removeInbox } from './inbox.mjs';
import { engine } from './engine.mjs';
import { ingestTheme } from './ingest.mjs';

const inboxSetting = 'custom-themes.inboxes';
const originalId = /^[a-f0-9]{64}\.(?:png|webp|jpe?g)$/;
const originalBudget = 2 * 1024 ** 3;
const mediaBudget = 4 * 1024 ** 3;

async function checkBudget(dir, incoming, limit, format, message, signal) {
  let total = 0;
  for (const bytes of incoming.values()) total += bytes.length;
  const list = await opendir(dir);
  for await (const entry of list) {
    signal.throwIfAborted();
    if (!format.test(entry.name) || incoming.has(entry.name)) continue;
    total += (await lstat(join(dir, entry.name))).size;
    check(total <= limit, message, 507);
  }
  check(total <= limit, message, 507);
}

export class ThemeProposals {
  queue = Promise.resolve();
  pending = 0;
  staging = new Set();
  activeInboxes = new Set();
  cleanupCursor = '';

  constructor(themes) {
    this.themes = themes;
    this.store = themes.store;
  }
  async createInbox(workspace, id, mode) {
    const inbox = await openInbox(this.themes.dataDir, workspace, id, mode);
    if (!inbox) return null;
    const { dev, ino } = inbox.chain.at(-1).info;
    this.activeInboxes.add(id);
    try {
      this.store.setSetting(inboxSetting, { ...this.store.setting(inboxSetting, {}), [id]: { path: inbox.path, mode, dev, ino } });
      return inbox;
    } catch (error) {
      this.activeInboxes.delete(id);
      await removeInbox(inbox).catch(() => {});
      throw error;
    }
  }
  forgetInbox(id) {
    const entries = this.store.setting(inboxSetting, {});
    delete entries[id];
    this.store.setSetting(inboxSetting, entries);
  }
  async closeInbox(id, inbox) {
    if (!inbox) return;
    try { await removeInbox(inbox); this.forgetInbox(id); }
    catch {} // A bounded later pass retries locked files and interrupted cleanup.
    finally { this.activeInboxes.delete(id); }
  }
  async reapInboxes() {
    const entries = Object.entries(this.store.setting(inboxSetting, {})).filter(([id]) => !this.activeInboxes.has(id));
    entries.sort(([a], [b]) => a.localeCompare(b));
    const offset = Math.max(0, entries.findIndex(([id]) => id.localeCompare(this.cleanupCursor) > 0));
    for (const [id, entry] of [...entries.slice(offset), ...entries.slice(0, offset)].slice(0, 64)) {
      this.cleanupCursor = id;
      try { await recoverInbox(entry.path, entry.mode, entry); this.forgetInbox(id); }
      catch (error) { if (error.code === 'ENOENT') this.forgetInbox(id); }
    }
  }
  async prepare(candidate, options) {
    const payload = await ingestTheme(candidate, { ...options, readOriginal: id => this.readOriginal(id) });
    options.signal.throwIfAborted();
    check(options.isCurrent(), '主题回合已失效', 422);
    return payload;
  }
  ingest(candidate, options) {
    if (options.dryRun) return this.prepare(candidate, options);
    check(this.pending < 8, '主题素材处理队列已满，请稍后重试', 429);
    this.pending++;
    const next = this.queue.then(async () => {
      const payload = await this.prepare(candidate, options);
      if (payload.media.size || payload.originals.size) return this.stage(payload, options.signal);
      return payload;
    }).finally(() => { this.pending--; });
    this.queue = next.catch(() => {});
    return next;
  }
  async folder() {
    return directory(await directory(this.themes.dataDir, 'themes', true), 'originals', true);
  }
  retainedMedia() {
    const ids = new Set(this.store.themeProposalAssets?.('media') || []);
    for (const staged of this.staging) for (const id of staged.media) ids.add(id);
    return ids;
  }
  retainedOriginals() {
    const ids = new Set(this.store.themeProposalAssets?.('original') || []);
    for (const group of Object.values(this.themes.state.origins || {})) {
      for (const id of Object.values(group).flat()) ids.add(id);
    }
    for (const staged of this.staging) for (const id of staged.originals) ids.add(id);
    return ids;
  }
  async readOriginal(id) {
    check(originalId.test(id) && this.retainedOriginals().has(id), '找不到主题原图', 404);
    return this.themes.readAsset(await this.folder(), id, originalLimit);
  }
  async cleanupOriginals(candidates) {
    const retained = this.retainedOriginals();
    const dir = await this.folder();
    for (const id of candidates || await readdir(dir)) {
      if (!originalId.test(id) || retained.has(id)) continue;
      try {
        const path = join(dir, id);
        if (candidates || this.themes.clock() - (await lstat(path)).mtimeMs >= 86400000) await unlink(path);
      } catch {} // Locked originals are retried by the regular sweep.
    }
  }
  stage(payload, signal) {
    return this.themes.serial(async () => {
      signal.throwIfAborted();
      const staged = { media: new Set(payload.media.keys()), originals: new Set(payload.originals.keys()) };
      this.staging.add(staged);
      const release = async () => {
        this.staging.delete(staged);
        await this.themes.cleanup(staged.media);
        if (staged.originals.size) await this.cleanupOriginals(staged.originals);
      };
      try {
        if (payload.media.size) await checkBudget(await this.themes.folder(), payload.media, mediaBudget, engine.asset,
          '本机主题成片库已满，请清理旧提案或主题', signal);
        if (payload.originals.size) await this.writeOriginals(payload.originals, signal);
        signal.throwIfAborted();
        await this.themes.writeMedia(payload.media, false, signal);
        signal.throwIfAborted();
        return { ...staged, proposal: payload.proposal, release: () => this.themes.serial(release) };
      } catch (error) {
        await release().catch(() => {});
        throw error;
      }
    });
  }
  async writeOriginals(originals, signal) {
    const dir = await this.folder();
    await checkBudget(dir, originals, originalBudget, originalId, '本机主题原图归档已满，请清理旧提案或主题', signal);
    for (const [id, bytes] of originals) {
      signal.throwIfAborted();
      const current = await regularFile(dir, id, originalLimit).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!current || sha256(current) !== id.split('.')[0]) await atomicWrite(join(dir, id), bytes, () => !signal.aborted);
    }
  }
}
