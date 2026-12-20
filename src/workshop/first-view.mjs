// Read-only assets and install media in the application. They are independent
// of the user's activated companions, installed packages and removal records.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { regularFile } from './storage.mjs';
import { bounds, check, sha256 } from './archive.mjs';
import { parseJson, verifyManifest } from './format.mjs';

export class FirstView {
  constructor(root, trustedItems) {
    this.dir = join(root, 'first-view');
    this.items = trustedItems;
    this.files = new Map();
    this.portraits = new Map();
    this.archives = new Set();
    this.world = [];
    this.enabled = existsSync(this.dir);
  }

  async verified(name, hash, maxBytes) {
    const bytes = await regularFile(this.dir, name, maxBytes);
    check(sha256(bytes) === hash, '安装包内的资源校验失败', 422);
    return bytes;
  }

  async preview(item) {
    const file = item?.preview;
    if (!this.enabled || !file || item.source !== 'official' ||
        this.items.get(item.id)?.preview?.sha256 !== file.sha256) return;
    try {
      return await this.verified(file.sha256 + '.webp', file.sha256, bounds.preview);
    } catch { /* Try the verified preview cache and online sources. */ }
  }

  async archive(item) {
    if (!this.archives.has(item.id) || item.source !== 'official' ||
        item.type !== 'plugin' || this.items.get(item.id)?.sha256 !== item.sha256) return;
    try {
      return await this.verified(item.id + '.zip', item.sha256, item.bytes);
    } catch {
      this.archives.delete(item.id);
      // A missing or corrupted copy must go through the normal download path.
    }
  }

  async manifest(item) {
    const bytes = await this.verified(item.id + '.json', item.manifestSha256, bounds.manifest);
    return verifyManifest(parseJson(bytes, bounds.manifest), item);
  }

  async prepareItem(item) {
    const { id, type } = item;
    if (item.source !== 'official') return;
    if (type === 'plugin') {
      // Verify availability before advertising an offline install. Check the
      // bytes again at install time in case the media changed after launch.
      await this.verified(id + '.zip', item.sha256, item.bytes);
      this.archives.add(id);
    } else if (type === 'portrait') {
      if (!item.target.default || !/^public\/world\/companion-portraits\/(?:gallery\/)?[\w-]+\.png$/.test(item.entry)) return;
      const hash = (await this.manifest(item)).files[item.entry];
      const name = id + '.png';
      await this.verified(name, hash, bounds.file);
      const path = item.entry.slice('public'.length);
      this.files.set(path, join(this.dir, name));
      this.portraits.set(id, path + '?v=' + hash.slice(0, 16));
    } else if (type === 'world') {
      const manifest = await this.manifest(item);
      const paths = new Map();
      for (const [path, hash] of Object.entries(manifest.files)) {
        if (!/^public\/world\/assets\/[a-z0-9_]+\.webp$/.test(path)) continue;
        const name = hash + '.webp';
        await this.verified(name, hash, bounds.file);
        paths.set(path.slice('public'.length), join(this.dir, name));
      }
      // Only advertise a complete group to the scene loader.
      if (!paths.size) return;
      for (const [path, file] of paths) this.files.set(path, file);
      this.world.push(id);
    }
  }

  async prepare() {
    if (!this.enabled) return;
    const items = [...this.items.values()];
    for (let i = 0; i < items.length; i += 6) {
      await Promise.all(items.slice(i, i + 6).map(item => this.prepareItem(item).catch(() => {
        // A damaged group must not prevent unrelated assets from loading.
      })));
    }
    this.world.sort();
  }
}
