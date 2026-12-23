import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { check } from '../workshop/archive.mjs';

export const inboxBytes = 128 * 1024 * 1024;
export const originalLimit = 32 * 1024 * 1024;
export const inboxEntries = 64;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.ino !== 0;
const stable = (a, b) => same(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs && a.nlink === b.nlink;
const safePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

export function shortName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}\.(?:png|webp|jpe?g|svg|mp4|webm)$/.test(name) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)\./.test(name);
}
async function ancestry(path) {
  const dirs = [];
  for (let cursor = resolve(path);; cursor = dirname(cursor)) {
    dirs.unshift(cursor);
    if (dirname(cursor) === cursor) break;
  }
  const chain = [];
  for (const part of dirs) {
    const info = await lstat(part);
    check(info.isDirectory() && !info.isSymbolicLink() && info.ino !== 0 &&
      safePath(await realpath(part), part), '主题收件路径包含链接或目录异常', 422);
    chain.push({ part, info });
  }
  return chain;
}
async function confirm(chain) {
  for (const { part, info } of chain) {
    const current = await lstat(part);
    check(current.isDirectory() && !current.isSymbolicLink() && same(current, info) &&
      safePath(await realpath(part), part), '主题收件目录已变更', 422);
  }
}
export const themeReadOnly = options => options.sandbox === 'read-only' || options.mode === 'plan' || /^(?:plan|read[-_]?only|ask-only|chat)$/i.test(options.permissionMode || '');
export function inboxMode(provider, options, { workspaceWriter = false } = {}) {
  if (themeReadOnly(options)) return null;
  if (['codex', 'claude', 'antigravity'].includes(provider)) return 'additional';
  // DeepSeek runs its native project tools in cwd. Ollama has no local file tools.
  if (provider === 'ollama') return null;
  if (provider === 'deepseek' || workspaceWriter ||
      /^(?:build|edit|auto-edit|acceptEdits|yolo|bypassPermissions|allow-all|always-approve|full-access)$/i.test(options.permissionMode || '')) return 'workspace';
  return null;
}
export async function openInbox(dataDir, workspace, id, mode) {
  if (!mode) return null;
  check(uuid.test(id), '主题收件编号无效');
  const root = resolve(mode === 'additional' ? dataDir : workspace);
  await ancestry(root);
  let path = root;
  const parts = mode === 'additional' ? ['themes', 'inbox', id] : ['.starport-theme-' + id];
  for (const [index, name] of parts.entries()) {
    path = join(path, name);
    await mkdir(path, { mode: 0o700 }).catch(error => {
      if (index === parts.length - 1 || error.code !== 'EEXIST') throw error;
    });
    await ancestry(path);
  }
  return { path, mode, chain: await ancestry(path) };
}
export async function scanInbox(inbox, signal) {
  signal?.throwIfAborted();
  await confirm(inbox.chain);
  const entries = new Map();
  let size = 0;
  const dir = await opendir(inbox.path, { bufferSize: 8 });
  for await (const entry of dir) {
    signal?.throwIfAborted();
    check(entries.size < inboxEntries, '主题收件目录超过 64 项', 413);
    const path = join(inbox.path, entry.name);
    const info = await lstat(path);
    check(info.isFile() && info.nlink === 1 && !info.isSymbolicLink() &&
      safePath(await realpath(path), path), '主题收件目录含链接、子目录或非普通文件', 422);
    const key = entry.name.toLowerCase();
    check(!entries.has(key), '主题收件目录包含大小写重名', 422);
    entries.set(key, { name: entry.name, info });
    size += info.size;
    check(size <= inboxBytes, '主题收件目录超过 128 MiB', 413);
  }
  await confirm(inbox.chain);
  return entries;
}
export async function readInbox(inbox, entries, name, limit, signal) {
  signal?.throwIfAborted();
  check(shortName(name), '主题素材必须使用平铺短文件名', 422);
  const entry = entries.get(name);
  check(entry?.name === name, '缺少主题素材 ' + name, 422);
  check(entry.info.size > 0 && entry.info.size <= limit, '主题素材大小超限 ' + name, 413);
  const path = join(inbox.path, name);
  await confirm(inbox.chain);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.nlink === 1 && stable(stat, entry.info) &&
      safePath(await realpath(path), path), '主题素材已变更 ' + name, 422);
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, Math.min(1024 * 1024, bytes.length - offset), offset);
      check(bytesRead > 0, '主题素材读取不完整 ' + name, 422);
      offset += bytesRead;
    }
    check(stable(await file.stat(), stat) && stable(await lstat(path), stat), '主题素材已变更 ' + name, 422);
    await confirm(inbox.chain);
    return bytes;
  } finally {
    await file.close();
  }
}
export async function seedInbox(inbox, name, bytes) {
  check(shortName(name), '主题基版素材名无效', 422);
  await confirm(inbox.chain);
  await writeFile(join(inbox.path, name), bytes, { flag: 'wx', mode: 0o600 });
  await confirm(inbox.chain);
}
export async function removeInbox(inbox) {
  await confirm(inbox.chain);
  let count = 0;
  const dir = await opendir(inbox.path, { bufferSize: 8 });
  for await (const entry of dir) {
    if (entry.isDirectory() || /[\\/:]|[ .]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(entry.name)) {
      console.warn('Theme inbox retained entry:', JSON.stringify(entry.name));
      continue;
    }
    if (++count > 256) break;
    await confirm(inbox.chain);
    // Unlink the entry itself without following a link or descending into a directory.
    await unlink(join(inbox.path, entry.name)).catch(error => {
      if (error.code !== 'ENOENT') console.warn('Theme inbox retained entry:', JSON.stringify(entry.name), error.code);
    });
  }
  await confirm(inbox.chain);
  await rmdir(inbox.path);
}
export async function recoverInbox(path, mode, identity) {
  const chain = await ancestry(path);
  check(same(chain.at(-1).info, identity), '主题收件目录已变更', 422);
  await removeInbox({ path, mode, chain });
}
