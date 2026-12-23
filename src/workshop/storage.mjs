import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { bounds, themeBounds, check, checkPath, sha256 } from './archive.mjs';
import { isId, parseJson, verifyItem, verifyManifest } from './format.mjs';

export async function atomicWrite(path, bytes, valid = () => true) {
  if (!valid()) return;
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
    if (valid()) await rename(temporary, path);
  }
  finally { await unlink(temporary).catch(() => {}); }
}
export async function directory(parent, name, create) {
  const path = join(parent, name);
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const info = await lstat(path);
  check(info.isDirectory() && !info.isSymbolicLink() &&
    relative(await realpath(parent), await realpath(path)) === name, '工坊目录无效或包含链接', 409);
  return path;
}
export async function regularFile(root, path, limit) {
  const name = join(root, path);
  const info = await lstat(name);
  check(info.isFile() && !info.isSymbolicLink() && info.size <= limit &&
    relative(await realpath(root), await realpath(name)).replaceAll('\\', '/') === path,
  '工坊文件无效或包含链接', 409);
  return readFile(name);
}

export class PackageStorage {
  constructor(dataDir, keys) {
    this.dataDir = dataDir;
    this.keys = keys;
    this.root = join(dataDir, 'packages');
  }
  async open(create = true) {
    return directory(this.dataDir, 'packages', create);
  }
  async folder(id, create = true) {
    check(isId(id), '工坊包标识无效');
    return directory(await this.open(create), id, create);
  }
  async ids() {
    try {
      const entries = await readdir(await this.open(false), { withFileTypes: true });
      return entries.filter(entry => entry.isDirectory() && isId(entry.name)).map(entry => entry.name);
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  async readPointer(id) {
    const dir = await this.folder(id, false);
    try {
      const pointer = parseJson(await regularFile(dir, 'current.json', 32 * 1024));
      if (pointer?.removed === true) {
        if (pointer.cleanup === undefined) return { removed: true };
        const cleanup = verifyItem(pointer.cleanup, this.keys);
        check(cleanup.id === id, '安装目录与工坊包标识不符', 422);
        return { removed: true, cleanup };
      }
      const item = verifyItem(pointer?.item, this.keys);
      check(item.id === id, '安装目录与工坊包标识不符', 422);
      if (item.source === 'community' && item.type === 'plugin') {
        check(pointer.confirmedHash === item.sha256, '社区代码插件尚未确认', 403);
      }
      return pointer;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async readVersion(item) {
    verifyItem(item, this.keys);
    const dir = await directory(await this.folder(item.id, false), item.version, false);
    const bytes = await regularFile(dir, 'starport.json', bounds.manifest);
    check(sha256(bytes) === item.manifestSha256, '已安装的工坊清单哈希不符', 422);
    const manifest = verifyManifest(parseJson(bytes, bounds.manifest), item);
    const names = Object.keys(manifest.files), files = new Map();
    const theme = item.type === 'theme';
    if (theme) check(names.length + 1 <= themeBounds.count, '主题包包含过多文件', 413);
    let total = 0;
    // Reject extra files as well: a dependency imported through relative paths
    // must not be allowed to pick up an unlisted script or package.json.
    const dirs = [dir];
    while (dirs.length) {
      const parent = dirs.pop();
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        const path = join(parent, entry.name);
        const name = relative(dir, path).replaceAll('\\', '/');
        check(!entry.isSymbolicLink() && (entry.isDirectory() ? names.some(file => file.startsWith(name + '/')) :
          entry.isFile() && (name === 'starport.json' || Object.hasOwn(manifest.files, name))),
        '安装目录含有未声明的文件或链接', 422);
        if (entry.isDirectory()) dirs.push(path);
      }
    }
    for (let i = 0; i < names.length; i += 8) {
      await Promise.all(names.slice(i, i + 8).map(async path => {
        const content = await regularFile(dir, path, theme ? themeBounds.file : bounds.file);
        total += content.length;
        check(total <= (theme ? themeBounds.expanded : bounds.expanded) && sha256(content) === manifest.files[path], '已安装工坊包的文件哈希不符', 422);
        if (!['plugin', 'world'].includes(item.type)) files.set(path, content);
      }));
    }
    return { record: { ...item, dir, manifest }, files };
  }
  async stage(item, { manifest, metadata, files }) {
    verifyItem(item, this.keys);
    const parent = await this.folder(item.id);
    const temp = await mkdtemp(join(parent, '.stage-'));
    const dir = join(parent, item.version);
    try {
      await writeFile(join(temp, 'starport.json'), metadata, { flag: 'wx', mode: 0o600 });
      const paths = [...files.keys()];
      for (let i = 0; i < paths.length; i += 8) {
        const pending = paths.slice(i, i + 8).map(async path => {
          const parts = checkPath(path).split('/');
          const leaf = parts.pop(), directory = join(temp, ...parts);
          await mkdir(directory, { recursive: true, mode: 0o700 });
          await writeFile(join(directory, leaf), files.get(path), { flag: 'wx', mode: 0o600 });
        });
        const error = (await Promise.allSettled(pending)).find(item => item.status === 'rejected');
        if (error) throw error.reason;
      }
      // A failed process may have left a complete but inactive directory. Only
      // the manager can elect an inactive version for replacement.
      const old = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (old) {
        await directory(parent, item.version, false);
        // Never erase unknown files (e.g. user edits or a damaged installation)
        // while repairing a failed version. A verified orphan can safely be reused.
        try {
          const verified = await this.readVersion(item);
          return verified.record;
        } catch { /* keep the previous bytes aside below */ }
        const inactive = join(parent, '.inactive-' + randomUUID());
        await rename(dir, inactive);
        try { await rename(temp, dir); }
        catch (error) { await rename(inactive, dir); throw error; }
      } else await rename(temp, dir);
      return { ...item, dir, manifest };
    } finally { await rm(temp, { recursive: true, force: true }).catch(() => {}); }
  }
  async commit(id, pointer) {
    await atomicWrite(join(await this.folder(id), 'current.json'), JSON.stringify(pointer) + '\n');
  }
  async discardInactive(item) {
    // Unload a broken receipt without following untrusted paths or removing
    // unrecognized content. Only an intact, verified package can be deleted.
    try {
      const { record } = await this.readVersion(item);
      await this.discard(record);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try { await directory(await this.folder(item.id, false), item.version, false); }
      catch (missing) {
        if (missing.code === 'ENOENT') return;
        throw missing;
      }
      throw error;
    }
  }
  async discard(record) {
    const folder = await this.folder(record.id, false);
    check(record.dir === join(folder, record.version), '工坊版本目录无效', 409);
    await directory(folder, record.version, false);
    await rm(record.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
