import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

const GIT_CONFIG_ARGS = [
  '-c', 'core.safecrlf=false',
  '-c', 'core.quotepath=false',
  '-c', 'user.name=Starport',
  '-c', 'user.email=swarm@starport.local'
];

const MAX_SINGLE_UNTRACKED_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_UNTRACKED_BYTES = 200 * 1024 * 1024;

function git(cwd, args, { buffer = false, timeout = 30000, env = {} } = {}) {
  return new Promise((resolveOut, rejectOut) => {
    execFile('git', ['-C', cwd, ...GIT_CONFIG_ARGS, ...args], {
      encoding: buffer ? 'buffer' : 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      timeout,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...env }
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || error.message);
        rejectOut(Object.assign(new Error(detail.trim() || error.message), { code: error.code }));
      } else {
        resolveOut(stdout);
      }
    });
  });
}

function splitNul(buf) {
  if (!buf || !buf.length) return [];
  const str = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
  return str.split('\0').filter(Boolean);
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function hashWorktreeFile(cwd, relPosix, file = join(cwd, relPosix)) {
  return (await git(cwd, ['hash-object', `--path=${relPosix}`, '--', file])).trim();
}

function stripWindowsPathPrefix(path) {
  if (process.platform !== 'win32') return path;
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
}

function normPathKey(path) {
  const resolved = resolve(stripWindowsPathPrefix(path));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function nativePath(path) {
  return stripWindowsPathPrefix(realpathSync.native(path));
}

function canonicalDataDirectory(path) {
  const absolute = resolve(stripWindowsPathPrefix(path));
  if (process.platform !== 'win32') return absolute;
  const { root } = parse(absolute);
  const parts = absolute.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const [index, part] of parts.entries()) {
    const next = join(current, part);
    if (!directoryExists(next)) return join(next, ...parts.slice(index + 1));
    const info = lstatSync(next);
    if (!info.isDirectory()) throw new Error('数据目录包含联接或非目录：' + next);
    const resolved = nativePath(next);
    const expanded = lstatSync(resolved);
    if (normPathKey(dirname(resolved)) !== normPathKey(current) ||
        !expanded.isDirectory() || expanded.dev !== info.dev || expanded.ino !== info.ino) {
      throw new Error('数据目录祖先已变化：' + next);
    }
    current = resolved;
  }
  return current;
}

function isInside(root, child) {
  const rel = relative(normPathKey(root), normPathKey(child));
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function pathParts(relPosix) {
  const parts = relPosix.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' ||
    (process.platform === 'win32' && /[\\:]|[. ]$/.test(part)))) {
    throw new Error('不安全的工作区路径');
  }
  return parts;
}

async function lstatIfPresent(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

async function requireDirectory(root, path, info) {
  const resolved = info?.isDirectory() ? await realpath(path) : '';
  if (!resolved || normPathKey(resolved) !== normPathKey(path) ||
    (normPathKey(path) !== normPathKey(root) && !isInside(root, resolved))) {
    throw new Error('目录已被替换或指向工作区外');
  }
}

// Walk from the canonical root, rejecting links and non-directory ancestors.
async function inspectParent(root, relPosix, { createParents = false, beforeMkdir, afterMkdir } = {}) {
  const parts = pathParts(relPosix);
  await requireDirectory(root, root, await lstat(root));
  let dir = root;
  for (const name of parts.slice(0, -1)) {
    const next = join(dir, name);
    let info = await lstatIfPresent(next);
    if (!info) {
      if (!createParents) return null;
      await requireDirectory(root, dir, await lstat(dir));
      const relDir = relative(root, next).split(sep).join('/');
      beforeMkdir?.(relDir);
      await mkdir(next);
      afterMkdir?.(relDir);
      syncDirectory(dir);
      info = await lstat(next);
    }
    await requireDirectory(root, next, info);
    dir = next;
  }
  return dir;
}

async function inspectFile(root, relPosix, options) {
  if (!await inspectParent(root, relPosix, options)) return null;
  const path = join(root, relPosix);
  const info = await lstatIfPresent(path);
  if (!info) return null;
  if (!info.isFile() || normPathKey(await realpath(path)) !== normPathKey(path) || !isInside(root, path)) {
    throw new Error('目标已被替换或指向工作区外');
  }
  const bytes = await readFile(path);
  return { bytes, hash: sha256(bytes), mode: info.mode };
}

function sameFile(current, expected) {
  return current?.hash === expected?.hash && current?.mode === expected?.mode;
}

function requireUnchanged(current, expected) {
  if (!sameFile(current, expected)) throw new Error('目标已在写回期间发生变化');
}

// Replace atomically from the same directory. link() creates a new name without
// overwriting a file that appeared after the last inspection.
async function installFile(root, relPosix, tempRel, bytes, mode, expected, beforeInstall) {
  const target = join(root, relPosix);
  const tmp = join(root, tempRel);
  await inspectFile(root, relPosix);
  let created = false;
  try {
    const handle = await open(tmp, 'wx', mode & 0o777);
    created = true;
    try {
      await handle.writeFile(bytes);
      if (process.platform !== 'win32') await handle.chmod(mode & 0o777);
      await handle.sync();
    } finally {
      await handle.close();
    }
    requireUnchanged(await inspectFile(root, relPosix), expected);
    beforeInstall();
    if (expected) await rename(tmp, target);
    else await link(tmp, target);
  } finally {
    if (created && await inspectFile(root, tempRel)) await unlink(tmp);
    if (created) syncDirectory(dirname(target));
  }
}

function isExcludedRelPath(relPosix) {
  const cleaned = String(relPosix || '').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return true;
  const parts = (process.platform === 'win32' ? cleaned.toLowerCase() : cleaned).split('/');
  return parts.includes('.git') || parts.includes('.starport');
}

export function hasConflictMarkers(content) {
  return /^(?:<{7,}(?: |$)|={7,}\r?$|>{7,}(?: |$))/m.test(String(content || ''));
}

function hasConflictBlock(content) {
  return /^<{7,}(?: |\r?$)[\s\S]*?^={7,}\r?$[\s\S]*?^>{7,}(?: |\r?$)/m.test(content);
}

async function unbindJunctionPath(dst) {
  let st;
  try { st = await lstat(dst); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!st.isSymbolicLink()) return;
  try { await unlink(dst); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    if (process.platform !== 'win32' || !(await lstatIfPresent(dst))?.isSymbolicLink()) throw error;
    await rmdir(dst);
  }
}

function unbindJunctionPathSync(dst) {
  let st;
  try { st = lstatSync(dst); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!st.isSymbolicLink()) return;
  try { unlinkSync(dst); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    if (process.platform !== 'win32' || !lstatSync(dst).isSymbolicLink()) throw error;
    rmdirSync(dst);
  }
}

function unlinkAllSymlinksInTreeSync(dir, root = dir) {
  let entries;
  try {
    const resolved = nativePath(dir);
    if (!lstatSync(dir).isDirectory() || normPathKey(resolved) !== normPathKey(dir) ||
      (dir !== root && !isInside(root, resolved))) return;
    entries = readdirSync(dir, { withFileTypes: true });
  } catch { return; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    let st;
    try { st = lstatSync(full); }
    catch { continue; }
    if (st.isSymbolicLink()) {
      unbindJunctionPathSync(full);
    } else if (st.isDirectory()) {
      unlinkAllSymlinksInTreeSync(full, root);
    }
  }
}

async function copySnapshotTree(srcDir, dstDir) {
  await mkdir(dstDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.starport') continue;
    const srcPath = join(srcDir, entry.name);
    const st = await lstat(srcPath).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    const dstPath = join(dstDir, entry.name);
    if (st.isDirectory()) {
      await copySnapshotTree(srcPath, dstPath);
    } else if (st.isFile()) {
      await copyFile(srcPath, dstPath);
    }
  }
}

const TRANSACTION_LOG = 'writeback-transaction.json';
const TRANSACTION_MARKER = 'writeback-in-progress';
const RETAIN_MARKER = 'preserve-after-writeback-error';

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...GIT_CONFIG_ARGS, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']
  }).trimEnd();
}

function requireCanonicalDirectory(dir) {
  if (!lstatSync(dir).isDirectory() || normPathKey(nativePath(dir)) !== normPathKey(dir)) {
    throw new Error('目录已被替换或包含联接：' + dir);
  }
}

async function ensureCanonicalDirectory(dir) {
  if (!await lstatIfPresent(dir)) {
    await ensureCanonicalDirectory(dirname(dir));
    await mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error; });
  }
  requireCanonicalDirectory(dir);
}

function readCanonicalFile(path) {
  if (!lstatSync(path).isFile() || normPathKey(nativePath(path)) !== normPathKey(path)) {
    throw new Error('文件已被替换或包含联接：' + path);
  }
  return readFileSync(path);
}

function worktreeIdentity(tempRoot, repoRoot, worktreeAdminRoot, wtDir, expectedAdminDir) {
  try {
    requireCanonicalDirectory(tempRoot);
    requireCanonicalDirectory(wtDir);
    if (normPathKey(dirname(wtDir)) !== normPathKey(tempRoot)) throw new Error('工位不在本次运行目录内');
    readCanonicalFile(join(wtDir, '.git'));
    const [top, adminDir] = gitSync(wtDir, ['rev-parse', '--show-toplevel', '--absolute-git-dir']).split(/\r?\n/);
    if (normPathKey(nativePath(top)) !== normPathKey(wtDir) ||
      normPathKey(dirname(adminDir)) !== normPathKey(worktreeAdminRoot) ||
      (expectedAdminDir !== undefined && expectedAdminDir !== basename(adminDir))) {
      throw new Error('Git 工位登记不匹配');
    }
    requireCanonicalDirectory(repoRoot);
    requireCanonicalDirectory(adminDir);
    const commonDir = resolve(adminDir, readCanonicalFile(join(adminDir, 'commondir')).toString('utf8').trimEnd());
    if (normPathKey(join(nativePath(commonDir), 'worktrees')) !== normPathKey(worktreeAdminRoot) ||
      normPathKey(resolve(adminDir, readCanonicalFile(join(adminDir, 'gitdir')).toString('utf8').trimEnd())) !==
        normPathKey(join(wtDir, '.git'))) {
      throw new Error('Git 工位反向登记不匹配');
    }
    return basename(adminDir);
  } catch (error) {
    throw Object.assign(new Error('无法确认隔离工位身份：' + wtDir, { cause: error }), {
      code: 'SWARM_WORKTREE_IDENTITY', path: wtDir
    });
  }
}

function assertRepoIdentity(repoRoot, worktreeAdminRoot) {
  try {
    requireCanonicalDirectory(repoRoot);
    const [top, commonDir] = gitSync(repoRoot, [
      'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'
    ]).split(/\r?\n/);
    if (normPathKey(nativePath(top)) !== normPathKey(repoRoot) ||
        normPathKey(join(nativePath(commonDir), 'worktrees')) !== normPathKey(worktreeAdminRoot)) {
      throw new Error('Git 仓库登记已变化');
    }
  } catch (cause) {
    throw Object.assign(new Error('无法确认 Git 仓库身份：' + repoRoot, { cause }), {
      code: 'SWARM_WORKTREE_IDENTITY'
    });
  }
}

function directoryExists(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

function removeRegisteredWorktrees(runDir, meta) {
  const entries = readdirSync(runDir, { withFileTypes: true })
    .filter(item => /^(?:staging|wt-[\w-]+)$/.test(item.name));
  const registrations = new Map(Object.entries(meta?.worktrees ?? {}));
  // Validate the full set before unbinding links or removing any worktree.
  for (const { name } of entries) {
    worktreeIdentity(runDir, meta?.repoRoot, meta?.worktreeAdminRoot, join(runDir, name), registrations.get(name) ?? null);
  }
  const missing = [...registrations.keys()].find(name => !entries.some(entry => entry.name === name));
  if (missing) {
    throw Object.assign(new Error('登记的隔离工位已消失：' + missing), { code: 'SWARM_WORKTREE_IDENTITY' });
  }
  if (entries.length) assertRepoIdentity(meta.repoRoot, meta.worktreeAdminRoot);
  for (const { name } of entries) {
    const wtDir = join(runDir, name);
    worktreeIdentity(runDir, meta.repoRoot, meta.worktreeAdminRoot, wtDir, registrations.get(name));
    unlinkAllSymlinksInTreeSync(wtDir);
    gitSync(meta.repoRoot, ['worktree', 'remove', '--force', wtDir]);
  }
}

function syncDirectory(dir) {
  // Node cannot open directory handles for fsync on Windows.
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function writeDurableFile(path, bytes, mode = 0o600) {
  const fd = openSync(path, 'wx', mode);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function saveTransaction(runDir, transaction) {
  requireCanonicalDirectory(runDir);
  const tmp = join(runDir, 'transaction-' + randomUUID());
  try {
    writeDurableFile(tmp, JSON.stringify(transaction, null, 2));
    renameSync(tmp, join(runDir, TRANSACTION_LOG));
    syncDirectory(runDir);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function clearTransaction(runDir) {
  unlinkSync(join(runDir, TRANSACTION_MARKER));
  syncDirectory(runDir);
}

function inspectFileSync(root, relPosix) {
  const parts = pathParts(relPosix);
  requireCanonicalDirectory(root);
  let path = root;
  for (const name of parts.slice(0, -1)) {
    path = join(path, name);
    if (!directoryExists(path)) return null;
    requireCanonicalDirectory(path);
  }
  path = join(path, parts.at(-1));
  if (!directoryExists(path)) return null;
  const bytes = readCanonicalFile(path);
  return { bytes, hash: sha256(bytes), mode: lstatSync(path).mode };
}

const RECOVERY_ENTRY_STATES = ['restored', 'skipped-unapplied', 'skipped-user-modified', 'restore-failed'];

function restoreTransaction(runDir, transaction, { afterCrash = false } = {}) {
  const { repoRoot, entries, createdDirs, pendingDirectory } = transaction;
  const failures = [];
  // If recovery itself crashes, its last file operation may already have happened.
  // Record intent before touching live files so the next startup can only report it.
  transaction.recovery = { state: 'recovering', failures };
  saveTransaction(runDir, transaction);
  if (pendingDirectory && directoryExists(join(repoRoot, pendingDirectory))) failures.push(pendingDirectory);
  for (const entry of [...entries].reverse()) {
    const { path, originalHash, originalMode, targetHash, targetMode, backup, state, temporary } = entry;
    if (RECOVERY_ENTRY_STATES.includes(entry.recoveryState)) continue;
    let outcome = 'restored';
    try {
      if (state === 'prepared') {
        outcome = 'skipped-unapplied';
        continue;
      }
      if (isExcludedRelPath(path)) throw new Error('事务路径已被排除');
      const live = inspectFileSync(repoRoot, path);
      const alreadyOriginal = (live?.hash ?? null) === originalHash && (live?.mode ?? null) === originalMode;
      // An apply failure can leave the entry at its original state or the user may
      // have raced the final precondition. Only an attempted mutation is recoverable.
      if (state === 'skipped' || alreadyOriginal) {
        if (state === 'skipped') outcome = 'skipped-unapplied';
        removeTransactionTemp(repoRoot, temporary, targetHash);
        removeTransactionTemp(repoRoot, temporary + '-restore', originalHash);
        continue;
      }
      const targetModeMatches = !live || process.platform === 'win32' || (live.mode & 0o7777) === targetMode;
      if ((live?.hash ?? null) !== targetHash || !targetModeMatches) {
        outcome = 'skipped-user-modified';
        throw new Error('写回后目标已发生变化');
      }
      const target = join(repoRoot, path);
      if (originalHash !== null) {
        if (!/^writeback-[A-Za-z0-9]+\/\d+$/.test(backup)) throw new Error('备份路径无效');
        const original = inspectFileSync(runDir, backup);
        if (original?.hash !== originalHash) throw new Error('备份哈希与事务记录不匹配');
        const restore = temporary + '-restore';
        removeTransactionTemp(repoRoot, restore, originalHash);
        const restorePath = join(repoRoot, restore);
        writeDurableFile(restorePath, original.bytes, originalMode & 0o7777);
        try {
          if (process.platform !== 'win32') {
            chmodSync(restorePath, originalMode & 0o7777);
            const fd = openSync(restorePath, 'r');
            try { fsyncSync(fd); }
            finally { closeSync(fd); }
          }
          requireUnchanged(inspectFileSync(repoRoot, path), live);
          if (live) renameSync(restorePath, target);
          else linkSync(restorePath, target);
        } finally {
          rmSync(restorePath, { force: true });
        }
      } else {
        requireUnchanged(inspectFileSync(repoRoot, path), live);
        unlinkSync(target);
      }
      syncDirectory(dirname(target));
      removeTransactionTemp(repoRoot, temporary, targetHash);
    } catch {
      if (outcome !== 'skipped-user-modified') outcome = 'restore-failed';
      failures.push(path);
    } finally {
      entry.recoveryState = outcome;
      saveTransaction(runDir, transaction);
    }
  }
  for (const dir of [...createdDirs].reverse()) {
    try {
      pathParts(dir);
      if (isExcludedRelPath(dir)) throw new Error('事务目录已被排除');
      const path = join(repoRoot, dir);
      if (!directoryExists(path)) continue;
      requireCanonicalDirectory(path);
      rmdirSync(path);
      syncDirectory(dirname(path));
    } catch (error) {
      if (error.code !== 'ENOENT' && (afterCrash || error.code !== 'ENOTEMPTY')) failures.push(dir);
    }
  }
  transaction.recovery.state = failures.length ? 'manual' : 'complete';
  saveTransaction(runDir, transaction);
  return failures;
}

function removeTransactionTemp(repoRoot, temporary, hash) {
  const file = inspectFileSync(repoRoot, temporary);
  if (!file) return;
  if (file.hash !== hash) throw new Error('写回临时文件哈希不匹配');
  const path = join(repoRoot, temporary);
  unlinkSync(path);
  syncDirectory(dirname(path));
}

function preserveRunDirectory(dataDir, runDir, details) {
  requireCanonicalDirectory(dataDir);
  const root = join(dataDir, 'swarm-preserved');
  if (!directoryExists(root)) mkdirSync(root);
  requireCanonicalDirectory(root);
  requireCanonicalDirectory(runDir);
  const destination = join(root, basename(runDir) + '-' + randomUUID());
  const manifest = join(runDir, 'manifest.json');
  const tmp = join(runDir, 'manifest-' + randomUUID());
  try {
    writeDurableFile(tmp, JSON.stringify({ runId: basename(runDir), ...details }, null, 2));
    renameSync(tmp, manifest);
  } finally {
    rmSync(tmp, { force: true });
  }
  syncDirectory(runDir);
  renameSync(runDir, destination);
  syncDirectory(root);
  syncDirectory(dirname(runDir));
  return destination;
}

export function cleanupOrphanSwarmWorktrees(dataDir, activeRunIds = new Set()) {
  const result = {
    unfinishedTransactions: [], recoveredTransactions: [], preservedTransactions: [], retainedWorktrees: []
  };
  if (!dataDir) return result;
  let root;
  let runDirs;
  try {
    dataDir = canonicalDataDirectory(dataDir);
    root = join(dataDir, 'swarm-worktrees');
    requireCanonicalDirectory(root);
    runDirs = readdirSync(root, { withFileTypes: true });
  } catch { return result; }
  for (const entry of runDirs) {
    if (!entry.isDirectory() || activeRunIds.has(entry.name)) continue;
    const runDir = join(root, entry.name);
    try {
      requireCanonicalDirectory(runDir);
      let meta;
      const unfinished = directoryExists(join(runDir, TRANSACTION_MARKER));
      try {
        if (directoryExists(join(runDir, 'meta.json'))) {
          meta = JSON.parse(readCanonicalFile(join(runDir, 'meta.json')));
        }
      } catch (error) {
        if (!unfinished) throw error;
      }
      if (unfinished) {
        result.unfinishedTransactions.push(entry.name);
        let failures = [];
        let error;
        try {
          const marker = readCanonicalFile(join(runDir, TRANSACTION_MARKER)).toString('utf8');
          const transaction = JSON.parse(readCanonicalFile(join(runDir, TRANSACTION_LOG)));
          if (marker !== entry.name || transaction.version !== 1 || transaction.runId !== entry.name ||
              transaction.repoRoot !== meta?.repoRoot || transaction.subPath !== meta?.subPath ||
              !validTransaction(transaction)) throw new Error('事务日志与运行记录不匹配');
          const recovery = transaction.recovery;
          if (recovery && recovery.state !== 'complete') {
            result.preservedTransactions.push({
              runId: entry.name, preservedDir: runDir, rollbackFailures: recovery.failures,
              ...(recovery.state === 'recovering' ? { error: '上次恢复被中断，请手动处理。' } : {})
            });
            if (recovery.state === 'recovering') {
              recovery.state = 'manual';
              try { saveTransaction(runDir, transaction); } catch { /* The durable intent already blocks replay. */ }
            }
            continue;
          }
          if (!recovery) {
            if (directoryExists(join(runDir, RETAIN_MARKER))) throw new Error('该写回事务需要手动处理。');
            assertRepoIdentity(transaction.repoRoot, meta.worktreeAdminRoot);
            failures = restoreTransaction(runDir, transaction, { afterCrash: true });
          }
          if (!failures.length) clearTransaction(runDir);
        } catch (cause) { error = cause.message; }
        if (failures.length || error) {
          const preserved = { runId: entry.name, preservedDir: runDir, rollbackFailures: failures, error };
          try {
            if (directoryExists(join(runDir, RETAIN_MARKER))) {
              result.preservedTransactions.push(preserved);
              continue;
            }
            preserved.preservedDir = preserveRunDirectory(dataDir, runDir, {
              reason: 'unfinished-writeback', journal: TRANSACTION_LOG, rollbackFailures: failures, error
            });
          } catch (cause) {
            preserved.preservationError = cause.message;
            try {
              writeDurableFile(join(runDir, RETAIN_MARKER), '');
              syncDirectory(runDir);
            } catch { /* A recorded recovery intent still blocks replay. */ }
          }
          result.preservedTransactions.push(preserved);
          continue;
        }
        result.recoveredTransactions.push(entry.name);
      }
      if (directoryExists(join(runDir, RETAIN_MARKER))) continue;
      removeRegisteredWorktrees(runDir, meta);
      unlinkAllSymlinksInTreeSync(runDir);
      rmSync(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    } catch (error) {
      result.retainedWorktrees.push({ runId: entry.name, path: runDir, code: error.code, error: error.message });
    }
  }
  return result;
}

function validTransaction({ repoRoot, subPath, entries, createdDirs, pendingDirectory, recovery }) {
  if (!isAbsolute(repoRoot) || typeof subPath !== 'string' ||
      !Array.isArray(entries) || !entries.length || !Array.isArray(createdDirs)) return false;
  const hash = value => value === null || /^[a-f\d]{64}$/.test(value);
  const withinMount = path => typeof path === 'string' && !isExcludedRelPath(path) &&
    (!subPath || path.startsWith(subPath + '/')) && pathParts(path).length > 0;
  const intendedDirectory = dir => typeof dir === 'string' && !isExcludedRelPath(dir) &&
    pathParts(dir).length > 0 && entries.some(entry => entry.path.startsWith(dir + '/'));
  return (recovery === undefined || !!recovery &&
    ['recovering', 'manual', 'complete'].includes(recovery.state) &&
    Array.isArray(recovery.failures) && recovery.failures.every(path => typeof path === 'string')) &&
    (pendingDirectory === null || intendedDirectory(pendingDirectory)) &&
    entries.every(entry => withinMount(entry.path) &&
    ['prepared', 'applying', 'applied', 'skipped'].includes(entry.state) &&
    (entry.recoveryState === undefined || RECOVERY_ENTRY_STATES.includes(entry.recoveryState)) &&
    hash(entry.originalHash) && hash(entry.targetHash) &&
    (entry.originalHash === null ? entry.originalMode === null && entry.backup === null :
      Number.isInteger(entry.originalMode) && /^writeback-[A-Za-z0-9]+\/\d+$/.test(entry.backup)) &&
    [0o644, 0o755].includes(entry.targetMode) &&
    entry.temporary === temporaryPath(entry.path, entry.id) && /^[a-f\d-]{36}$/.test(entry.id)) &&
    createdDirs.every(intendedDirectory);
}

function temporaryPath(path, id) {
  return path.split('/').slice(0, -1).concat('.starport-write-' + id).join('/');
}

function matchesMode(file, mode) {
  return process.platform === 'win32' || Boolean(file.mode & 0o100) === Boolean(mode & 0o100);
}

export class SwarmWorkspaceManager {
  constructor({ workflows, chat, runId, forceReadOnly = false }) {
    this.workflows = workflows;
    this.chat = chat;
    this.runId = runId;
    this.forceReadOnly = forceReadOnly;
    this.mode = 'none';
    this.degradeNote = '';
    this.effectiveWorkspace = '';
    this.repoRoot = '';
    this.subPath = '';
    this.subPathPosix = '';
    this.tempRoot = '';
    this.stagingDir = '';
    this.seedCommit = '';
    this.initialBaseCommit = '';
    this.initialBaseTree = '';
    this.currentBaseCommit = '';
    this.currentBaseTree = '';
    this.dirtyDiskHashes = new Map();
    this.junctionCandidates = [];
    this.worktreeAdminRoot = '';
    this.registrations = new Map();
    this.skippedUntracked = [];
    this.writebackPromise = null;
    this.workers = new Map();
    this.cleaned = false;
    this.mergeConflicts = [];
    this.mergeBlocked = false;
    this.retainTempRoot = false;
  }

  degrade(reasonCode, note) {
    this.mode = reasonCode === 'not-git' ? 'lock' : 'readonly';
    this.degradeNote = note;
    return { mode: this.mode, reasonCode, note, skippedUntracked: this.skippedUntracked };
  }

  metadata() {
    return {
      runId: this.runId,
      repoRoot: this.repoRoot,
      subPath: this.subPathPosix,
      worktreeAdminRoot: this.worktreeAdminRoot,
      worktrees: Object.fromEntries(this.registrations)
    };
  }

  async saveMeta() {
    requireCanonicalDirectory(this.tempRoot);
    const tmp = join(this.tempRoot, 'meta-' + randomUUID());
    try {
      writeDurableFile(tmp, JSON.stringify(this.metadata(), null, 2));
      renameSync(tmp, join(this.tempRoot, 'meta.json'));
      syncDirectory(this.tempRoot);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  assertWorktree(wtDir, registering = false) {
    try {
      return worktreeIdentity(this.tempRoot, this.repoRoot, this.worktreeAdminRoot, wtDir,
        registering ? undefined : this.registrations.get(basename(wtDir)) ?? null);
    } catch (error) {
      this.retainTempRoot = true;
      throw error;
    }
  }

  async addWorktree(wtDir, commit) {
    requireCanonicalDirectory(this.tempRoot);
    if (await lstatIfPresent(wtDir)) {
      // Only Git may create the new directory and its registration.
      this.assertWorktree(wtDir);
      throw new Error('工位路径已登记：' + wtDir);
    }
    await git(this.repoRoot, ['worktree', 'add', '--detach', wtDir, commit]);
    const adminDir = this.assertWorktree(wtDir, true);
    this.registrations.set(basename(wtDir), adminDir);
    await this.saveMeta();
  }

  async init() {
    const rawWs = this.chat.workspace || this.workflows.store.executionFolder?.(this.chat) || '';
    if (!rawWs) {
      this.mode = 'none';
      return { mode: 'none' };
    }
    const wsStat = await stat(rawWs).catch(() => null);
    if (!wsStat?.isDirectory()) {
      this.mode = 'none';
      return { mode: 'none' };
    }
    this.effectiveWorkspace = resolve(rawWs);
    if (this.forceReadOnly) {
      this.mode = 'readonly';
      return { mode: 'readonly' };
    }

    let topOut;
    try {
      topOut = await git(this.effectiveWorkspace, ['rev-parse', '--show-toplevel']);
    } catch (error) {
      let dir = this.effectiveWorkspace;
      while (true) {
        if (await lstatIfPresent(join(dir, '.git'))) {
          return this.degrade('git-discovery-failed', '无法确认 Git 工作区根路径。');
        }
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      if (/not a git repository/i.test(error.message)) {
        return this.degrade('not-git', '当前工作目录不是 Git 仓库，已自动切换为排队写锁模式。');
      }
      return this.degrade('git-discovery-failed', '无法确认 Git 工作区根路径。');
    }

    const repoRoot = await realpath(resolve(topOut.trim())).catch(() => resolve(topOut.trim()));
    const realWs = await realpath(this.effectiveWorkspace).catch(() => this.effectiveWorkspace);
    if (normPathKey(repoRoot) !== normPathKey(realWs) && !isInside(repoRoot, realWs)) {
      return this.degrade('workspace-outside-repo', '当前工作目录不在 Git 仓库根路径内。');
    }
    this.repoRoot = repoRoot;
    this.subPath = relative(repoRoot, realWs);
    this.subPathPosix = this.subPath.split(sep).join('/');

    try {
      const unmerged = (await git(repoRoot, ['ls-files', '--unmerged'])).trim();
      if (unmerged) return this.degrade('index-conflicts', 'Git 仓库存在未合并的索引冲突。');
      for (const marker of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply']) {
        const markerRel = (await git(repoRoot, ['rev-parse', '--git-path', marker])).trim();
        if (markerRel && await lstatIfPresent(resolve(repoRoot, markerRel))) {
          return this.degrade('operation-in-progress', 'Git 仓库正处于合并或变基过程中。');
        }
      }
    } catch {
      return this.degrade('index-state-unavailable', '无法确认 Git 仓库索引状态。');
    }

    let untrackedRaw;
    try {
      untrackedRaw = await git(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'], { buffer: true });
    } catch {
      return this.degrade('untracked-scan-failed', '扫描未跟踪文件失败。');
    }

    const nestedGitMemo = new Map();
    const hasNestedGit = dirPosix => {
      if (!dirPosix) return false;
      if (nestedGitMemo.has(dirPosix)) return nestedGitMemo.get(dirPosix);
      const found = existsSync(join(repoRoot, dirPosix, '.git'));
      nestedGitMemo.set(dirPosix, found);
      return found;
    };

    const untrackedFiles = [];
    let totalUntrackedBytes = 0;
    for (const rawEntry of splitNul(untrackedRaw)) {
      const trimmed = rawEntry.replace(/\/+$/, '');
      if (isExcludedRelPath(trimmed)) continue;
      if (rawEntry.endsWith('/') && hasNestedGit(trimmed)) continue;
      const parts = trimmed.split('/');
      let insideNested = false;
      for (let i = 1; i < parts.length; i++) {
        if (hasNestedGit(parts.slice(0, i).join('/'))) {
          insideNested = true;
          break;
        }
      }
      if (insideNested) continue;
      const fullPath = join(repoRoot, trimmed);
      const st = await lstatIfPresent(fullPath).catch(() => null);
      if (!st?.isFile()) continue;
      if (st.size > MAX_SINGLE_UNTRACKED_BYTES || totalUntrackedBytes + st.size > MAX_TOTAL_UNTRACKED_BYTES) {
        this.skippedUntracked.push(trimmed);
        continue;
      }
      totalUntrackedBytes += st.size;
      untrackedFiles.push(trimmed);
    }

    let reasonCode = 'unsafe-temp-root';
    try {
      const dataDir = canonicalDataDirectory(this.workflows.dataDir);
      const worktrees = join(dataDir, 'swarm-worktrees');
      await ensureCanonicalDirectory(worktrees);
      if (pathParts(this.runId).length !== 1 || /[\\:]/.test(this.runId)) throw new Error('运行编号无效');
      const runDir = join(worktrees, this.runId);
      await mkdir(runDir);
      requireCanonicalDirectory(runDir);
      this.tempRoot = runDir;

      reasonCode = 'snapshot-failed';
      const commonDir = (await git(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
      this.worktreeAdminRoot = join(await realpath(commonDir), 'worktrees');
      await this.saveMeta();
      const porcelain = await git(repoRoot, ['status', '--porcelain=v1', '--no-renames', '-z', '--untracked-files=no'], {
        buffer: true, env: { GIT_OPTIONAL_LOCKS: '0' }
      });
      for (const entry of splitNul(porcelain)) {
        const relPosix = entry.slice(3);
        if (!relPosix || isExcludedRelPath(relPosix)) continue;
        const live = await inspectFile(repoRoot, relPosix);
        this.dirtyDiskHashes.set(relPosix, live?.hash ?? null);
      }
      for (const relPosix of untrackedFiles) {
        const live = await inspectFile(repoRoot, relPosix);
        if (live) this.dirtyDiskHashes.set(relPosix, live.hash);
      }

      const head = (await git(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
        .catch(error => { if (error.code === 1 && !/fatal:/.test(error.message)) return ''; throw error; })).trim();
      const snapshotIndex = join(this.tempRoot, 'snapshot-index');
      const env = { GIT_INDEX_FILE: snapshotIndex };
      const liveIndex = (await git(repoRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim();
      if (await lstatIfPresent(liveIndex)) await copyFile(liveIndex, snapshotIndex);
      else await git(repoRoot, ['read-tree', ...(head ? [head] : ['--empty'])], { env });
      await git(repoRoot, ['add', '-u'], { env });
      const presentUntracked = untrackedFiles.filter(path => this.dirtyDiskHashes.has(path));
      if (presentUntracked.length) {
        const paths = join(this.tempRoot, 'snapshot-paths');
        await writeFile(paths, presentUntracked.join('\0') + '\0');
        await git(repoRoot, ['--literal-pathspecs', 'add', '-f', '-A', '--pathspec-from-file=' + paths, '--pathspec-file-nul'], { env });
        await rm(paths);
      }
      const seedTree = (await git(repoRoot, ['write-tree'], { env })).trim();
      this.seedCommit = (await git(repoRoot, ['commit-tree', seedTree, ...(head ? ['-p', head] : []), '-m', 'swarm-seed'])).trim();
      await rm(snapshotIndex);

      reasonCode = 'worktree-create-failed';
      this.stagingDir = join(this.tempRoot, 'staging');
      await this.addWorktree(this.stagingDir, this.seedCommit);

      const candidateRels = ['node_modules', ...(this.subPathPosix ? [`${this.subPathPosix}/node_modules`] : [])];
      this.junctionCandidates = [];
      for (const relPosix of candidateRels) {
        const src = join(repoRoot, relPosix);
        const srcStat = await stat(src).catch(() => null);
        if (!srcStat?.isDirectory()) continue;
        const dstStat = await lstat(join(this.stagingDir, relPosix)).catch(() => null);
        if (dstStat) continue;
        this.junctionCandidates.push({ relPosix, src });
      }

      reasonCode = 'snapshot-failed';
      await this.stripExcludedFromIndex(this.stagingDir);
      this.initialBaseTree = (await git(this.stagingDir, ['write-tree'])).trim();
      this.initialBaseCommit = (await git(this.stagingDir, ['commit-tree', this.initialBaseTree, '-p', this.seedCommit, '-m', 'swarm-baseline'])).trim();
      this.assertWorktree(this.stagingDir);
      await git(this.stagingDir, ['reset', '--hard', this.initialBaseCommit]);
      this.currentBaseTree = this.initialBaseTree;
      this.currentBaseCommit = this.initialBaseCommit;

      await this.bindJunctions(this.stagingDir);
      this.mode = 'worktree';
      return { mode: 'worktree', skippedUntracked: this.skippedUntracked };
    } catch (error) {
      if (error.code === 'SWARM_WORKTREE_IDENTITY') reasonCode = 'worktree-identity';
      await this.cleanup().catch(cleanupError => {
        if (cleanupError.code === 'SWARM_WORKTREE_IDENTITY') reasonCode = 'worktree-identity';
      });
      return this.degrade(reasonCode, '无法初始化隔离 Git 工位。');
    }
  }

  cleanExcludeArgs() {
    const paths = ['.starport', 'node_modules', ...this.junctionCandidates.map(candidate => candidate.relPosix)];
    return paths.flatMap(path => ['-e', path]);
  }

  async stripExcludedFromIndex(wtDir, options) {
    const explicit = ['.starport', ...(this.subPathPosix ? [`${this.subPathPosix}/.starport`] : []), ...this.junctionCandidates.map(c => c.relPosix)];
    await git(wtDir, ['--literal-pathspecs', 'rm', '-rf', '--cached', '--ignore-unmatch', '--', ...explicit], options);
    const indexed = splitNul(await git(wtDir, ['ls-files', '-z'], { ...options, buffer: true }));
    const extra = indexed.filter(relPosix => isExcludedRelPath(relPosix) ||
      this.junctionCandidates.some(c => relPosix === c.relPosix || relPosix.startsWith(c.relPosix + '/')));
    if (extra.length) {
      await git(wtDir, ['--literal-pathspecs', 'rm', '-rf', '--cached', '--ignore-unmatch', '--', ...extra], options);
    }
  }

  async bindJunctions(wtDir) {
    if (!this.junctionCandidates.length) return;
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    for (const { relPosix, src } of this.junctionCandidates) {
      const dst = join(wtDir, relPosix);
      const parent = await inspectParent(wtDir, relPosix, { createParents: true }).catch(() => null);
      if (!parent || await lstatIfPresent(dst)) continue;
      await symlink(src, dst, type).catch(() => {});
    }
  }

  async unbindJunctions(wtDir) {
    for (const { relPosix } of this.junctionCandidates) {
      const dst = join(wtDir, relPosix);
      const parent = await inspectParent(wtDir, relPosix);
      if (parent) await unbindJunctionPath(dst);
    }
  }

  stagingWorkspace() {
    if (this.mode === 'none') return { cwd: '', isolated: false, useWriteLock: false };
    if (this.mode === 'lock' || this.mode === 'readonly') {
      return { cwd: this.effectiveWorkspace, isolated: false, useWriteLock: false, ...(this.mode === 'readonly' ? { readonly: true } : {}) };
    }
    return {
      cwd: this.subPath ? join(this.stagingDir, this.subPath) : this.stagingDir,
      swarmRoot: this.stagingDir,
      isolated: true,
      useWriteLock: false
    };
  }

  async ensureWorkerWorkspace(instanceId, { readonly = false } = {}) {
    if (this.mode === 'none') return { cwd: '', isolated: false, useWriteLock: false, syncedLatestMerge: false };
    if (this.mode === 'lock') return { cwd: this.effectiveWorkspace, isolated: false, useWriteLock: !readonly, syncedLatestMerge: false };
    if (this.mode === 'readonly') return { ...this.stagingWorkspace(), syncedLatestMerge: false };

    let entry = this.workers.get(instanceId);
    if (!entry) {
      const name = String(instanceId).replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeId = name.length > 48 ? 'sha256-' + createHash('sha256').update(instanceId).digest('hex').slice(0, 32) : name;
      const wtDir = join(this.tempRoot, 'wt-' + safeId);
      await this.addWorktree(wtDir, this.currentBaseCommit);
      await this.bindJunctions(wtDir);
      entry = { instanceId, wtDir, forkBaseCommit: this.currentBaseCommit, forkBaseTree: this.currentBaseTree };
      this.workers.set(instanceId, entry);
      return {
        cwd: this.subPath ? join(wtDir, this.subPath) : wtDir,
        swarmRoot: wtDir,
        isolated: true,
        useWriteLock: false,
        syncedLatestMerge: false
      };
    }

    let syncedLatestMerge = false;
    this.assertWorktree(entry.wtDir);
    if (entry.forkBaseCommit !== this.currentBaseCommit) {
      await this.unbindJunctions(entry.wtDir);
      this.assertWorktree(entry.wtDir);
      await git(entry.wtDir, ['checkout', '-f', '--detach', this.currentBaseCommit]);
      this.assertWorktree(entry.wtDir);
      await git(entry.wtDir, ['clean', '-fd', ...this.cleanExcludeArgs()]);
      await this.bindJunctions(entry.wtDir);
      entry.forkBaseCommit = this.currentBaseCommit;
      entry.forkBaseTree = this.currentBaseTree;
      syncedLatestMerge = true;
    }

    return {
      cwd: this.subPath ? join(entry.wtDir, this.subPath) : entry.wtDir,
      swarmRoot: entry.wtDir,
      isolated: true,
      useWriteLock: false,
      syncedLatestMerge
    };
  }

  async beginWorkerCall(instanceId) {
    const entry = this.mode === 'worktree' ? this.workers.get(instanceId) : null;
    if (!entry) return null;
    const { wtDir, forkBaseCommit, forkBaseTree } = entry;
    this.assertWorktree(wtDir);
    const head = (await git(wtDir, ['rev-parse', 'HEAD'])).trim();
    const indexTree = (await git(wtDir, ['write-tree'])).trim();
    const index = join(this.tempRoot, 'checkpoint-' + randomUUID());
    const env = { GIT_INDEX_FILE: index };
    try {
      await git(wtDir, ['read-tree', indexTree], { env });
      await git(wtDir, ['add', '-A'], { env });
      await this.stripExcludedFromIndex(wtDir, { env });
      const tree = (await git(wtDir, ['write-tree'], { env })).trim();
      return { head, indexTree, tree, forkBaseCommit, forkBaseTree };
    } finally {
      await rm(index, { force: true });
    }
  }

  async rollbackWorkerCall(instanceId, token) {
    const entry = this.mode === 'worktree' ? this.workers.get(instanceId) : null;
    if (!entry) return;
    const { wtDir } = entry;
    this.assertWorktree(wtDir);
    await this.unbindJunctions(wtDir);
    try {
      await this.stripExcludedFromIndex(wtDir);
      this.assertWorktree(wtDir);
      await git(wtDir, ['checkout', '-f', '--detach', token?.head ?? entry.forkBaseCommit]);
      this.assertWorktree(wtDir);
      await git(wtDir, ['clean', '-fdx', ...this.cleanExcludeArgs()]);
      if (token) {
        this.assertWorktree(wtDir);
        await git(wtDir, ['read-tree', '--reset', '-u', token.tree]);
        await git(wtDir, ['read-tree', '--reset', token.indexTree]);
        entry.forkBaseCommit = token.forkBaseCommit;
        entry.forkBaseTree = token.forkBaseTree;
      }
    } finally {
      if (!this.retainTempRoot) await this.bindJunctions(wtDir);
    }
  }

  async captureWorkerCommit(instanceId) {
    if (this.mode !== 'worktree') return null;
    const entry = this.workers.get(instanceId);
    if (!entry) return null;
    this.assertWorktree(entry.wtDir);
    await git(entry.wtDir, ['add', '-A']);
    await this.stripExcludedFromIndex(entry.wtDir);
    const tree = (await git(entry.wtDir, ['write-tree'])).trim();
    if (tree === entry.forkBaseTree) return null;
    const commit = (await git(entry.wtDir, ['commit-tree', tree, '-p', entry.forkBaseCommit, '-m', `swarm-${instanceId}`])).trim();
    const captured = { instanceId, commit, tree, forkBaseCommit: entry.forkBaseCommit };
    entry.lastCaptured = captured;
    return captured;
  }

  async readMergeConflicts() {
    const rows = splitNul(await git(this.stagingDir, ['ls-files', '-u', '-z'], { buffer: true }));
    const conflicts = new Map();
    for (const row of rows) {
      const tab = row.indexOf('\t');
      const [mode, oid, stage] = row.slice(0, tab).split(' ');
      const path = row.slice(tab + 1);
      let entry = conflicts.get(path);
      if (!entry) {
        entry = { path, stages: {} };
        conflicts.set(path, entry);
      }
      entry.stages[stage] = { mode, oid };
    }
    return [...conflicts.values()];
  }

  async mergeFailures(entries, item, onConflict) {
    this.mergeConflicts = entries;
    if (!entries.length) {
      const unknown = '(未识别的合并冲突)';
      this.mergeConflicts = [{ path: unknown, stages: {} }];
      return [unknown];
    }

    const versions = new Map();
    for (const { path, stages } of entries) {
      const ordered = [stages[1], stages[2], stages[3]];
      if (ordered.some(stage => !/^100(?:644|755)$/.test(stage?.mode))) continue;
      const blobs = await Promise.all(ordered.map(stage =>
        git(this.stagingDir, ['cat-file', 'blob', stage.oid], { buffer: true })));
      const worktree = await inspectFile(this.stagingDir, path).catch(() => null);
      if (!worktree || blobs.some(blob => blob.includes(0)) ||
        worktree.bytes.includes(0) || !hasConflictBlock(worktree.bytes.toString('utf8'))) continue;
      versions.set(path, [stages[2].oid, stages[3].oid]);
    }
    const paths = entries.map(entry => entry.path);
    if (versions.size !== entries.length || !onConflict) return paths;

    await this.bindJunctions(this.stagingDir);
    const attempted = await onConflict({
      conflictFiles: paths,
      stagingDir: this.stagingDir,
      stagingCwd: this.subPath ? join(this.stagingDir, this.subPath) : this.stagingDir,
      instanceId: item.instanceId
    });
    if (!attempted) return paths;

    const unresolved = [];
    this.assertWorktree(this.stagingDir);
    for (const [path, sideIds] of versions) {
      const result = await inspectFile(this.stagingDir, path).catch(() => null);
      if (!result || result.bytes.includes(0) || hasConflictMarkers(result.bytes.toString('utf8')) ||
        sideIds.includes(await hashWorktreeFile(this.stagingDir, path))) unresolved.push(path);
    }
    if (!unresolved.length) this.mergeConflicts = [];
    return unresolved;
  }

  async preMergeWave(instanceIds, { onConflict } = {}) {
    if (this.mode !== 'worktree') return { changed: false, ok: true, conflicts: [] };
    const commits = [];
    for (const id of instanceIds) {
      const captured = await this.captureWorkerCommit(id);
      if (captured) commits.push(captured);
    }
    if (!commits.length) return { changed: false, ok: true, conflicts: [] };

    await this.resetStaging();

    for (let i = 0; i < commits.length; i++) {
      const item = commits[i];
      if (i === 0 && item.forkBaseCommit === this.currentBaseCommit) {
        await git(this.stagingDir, ['merge', '--ff-only', item.commit]);
        continue;
      }
      try {
        await git(this.stagingDir, ['merge', '--no-edit', '--no-ff', item.commit]);
      } catch {
        const entries = await this.readMergeConflicts().catch(() => []);
        const unresolved = await this.mergeFailures(entries, item, onConflict);
        if (unresolved.length) {
          this.mergeBlocked = true;
          return { changed: true, ok: false, conflicts: unresolved };
        }
        await this.unbindJunctions(this.stagingDir);
        const headNow = (await git(this.stagingDir, ['rev-parse', 'HEAD'])).trim();
        await git(this.stagingDir, ['add', '-A']);
        await this.stripExcludedFromIndex(this.stagingDir);
        const resolvedTree = (await git(this.stagingDir, ['write-tree'])).trim();
        const resolvedCommit = (await git(this.stagingDir, [
          'commit-tree', resolvedTree, '-p', headNow, '-p', item.commit, '-m', `swarm-resolve-${item.instanceId}`
        ])).trim();
        this.assertWorktree(this.stagingDir);
        await git(this.stagingDir, ['reset', '--hard', resolvedCommit]);
      }
    }

    this.currentBaseCommit = (await git(this.stagingDir, ['rev-parse', 'HEAD'])).trim();
    this.currentBaseTree = (await git(this.stagingDir, ['rev-parse', 'HEAD^{tree}'])).trim();
    await this.bindJunctions(this.stagingDir);
    return { changed: true, ok: true, conflicts: [] };
  }

  async resetStaging() {
    this.assertWorktree(this.stagingDir);
    await this.unbindJunctions(this.stagingDir);
    this.assertWorktree(this.stagingDir);
    await git(this.stagingDir, ['reset', '--hard', this.currentBaseCommit]);
    this.assertWorktree(this.stagingDir);
    await git(this.stagingDir, ['clean', '-fd', ...this.cleanExcludeArgs()]);
  }

  async stagingMatchesBase() {
    if (this.mode !== 'worktree') return { clean: true, changed: [] };
    this.assertWorktree(this.stagingDir);
    const index = join(this.tempRoot, 'verify-' + randomUUID());
    const env = { GIT_INDEX_FILE: index };
    try {
      await git(this.stagingDir, ['read-tree', this.currentBaseTree], { env });
      await git(this.stagingDir, ['add', '-A'], { env });
      await this.stripExcludedFromIndex(this.stagingDir, { env });
      const tree = (await git(this.stagingDir, ['write-tree'], { env })).trim();
      const changed = splitNul(await git(this.stagingDir, [
        'diff-tree', '-r', '--no-renames', '--name-only', '-z', this.currentBaseTree, tree
      ], { buffer: true }));
      return { clean: !changed.length, changed };
    } finally {
      await rm(index, { force: true });
    }
  }

  async preserveSnapshot({ outOfScope = [], userConflicts = [], rollbackFailures = [], journal = [] } = {}) {
    if (this.mode !== 'worktree' || !this.stagingDir) return '';
    this.assertWorktree(this.stagingDir);
    const root = join(canonicalDataDirectory(this.workflows.dataDir), 'swarm-preserved');
    await ensureCanonicalDirectory(root);
    let preservedDir = join(root, this.runId);
    try { await mkdir(preservedDir); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      preservedDir = await mkdtemp(preservedDir + '-');
    }
    await copySnapshotTree(this.stagingDir, preservedDir);
    const evidenceDir = await mkdtemp(join(preservedDir, 'swarm-evidence-'));
    const evidencePath = name => relative(preservedDir, join(evidenceDir, name)).split(sep).join('/');

    const workers = [];
    for (const [instanceId, entry] of this.workers) {
      const captured = entry.lastCaptured;
      const patch = 'worker-' + (workers.length + 1) + '.patch';
      const binaryDiff = captured ? await git(this.repoRoot, [
        'diff', '--binary', '--no-ext-diff', '--no-textconv', captured.forkBaseCommit, captured.commit, '--'
      ], { buffer: true }) : Buffer.alloc(0);
      await writeFile(join(evidenceDir, patch), binaryDiff);
      workers.push({
        instanceId, forkBaseCommit: captured?.forkBaseCommit ?? entry.forkBaseCommit,
        commit: captured?.commit ?? null, patch: evidencePath(patch)
      });
    }

    const conflicts = [];
    for (const { path, stages } of this.mergeConflicts) {
      const versions = {};
      for (const [stage, { oid, mode }] of Object.entries(stages)) {
        const file = 'conflict-' + (conflicts.length + 1) + '-stage-' + stage;
        const blob = mode === '160000' ? oid + '\n' :
          await git(this.stagingDir, ['cat-file', 'blob', oid], { buffer: true });
        await writeFile(join(evidenceDir, file), blob);
        versions[stage] = { oid, mode, file: evidencePath(file) };
      }
      conflicts.push({ path, stages: versions });
    }

    const rollbackBackups = [];
    for (const entry of journal) {
      if (!entry.backup) continue;
      const file = 'backup-' + (rollbackBackups.length + 1);
      await copyFile(entry.backup, join(evidenceDir, file));
      rollbackBackups.push({ path: entry.relPosix, file: evidencePath(file) });
    }

    const manifestPath = join(preservedDir, 'manifest.json');
    const stagedManifest = await lstatIfPresent(manifestPath);
    if (stagedManifest) await rename(manifestPath, join(evidenceDir, 'staging-manifest.json'));
    const manifest = {
      runId: this.runId,
      repoRoot: this.repoRoot,
      subPath: this.subPathPosix,
      baseCommit: this.initialBaseCommit,
      seedCommit: this.seedCommit,
      mergedCommit: this.currentBaseCommit,
      workers,
      conflicts,
      outOfScope,
      userConflicts,
      rollbackFailures,
      rollbackBackups,
      ...(stagedManifest ? { stagingManifest: evidencePath('staging-manifest.json') } : {}),
      instructions: '在独立副本中核对基准和各工位补丁。先执行 git apply --check <补丁>，再按需应用。冲突阶段 1、2、3 分别是共同基准、集结区和待合入一方。只将验收后的文件复制回工作区。'
    };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { flag: 'wx' });
    return preservedDir;
  }

  async writeBackToLive() {
    if (!this.writebackPromise) {
      this.writebackPromise = this.applyWriteback().finally(() => { this.writebackPromise = null; });
    }
    return this.writebackPromise;
  }

  async applyWriteback() {
    const outOfScope = [];
    const userConflicts = [];
    const rollbackFailures = [];
    const result = { ok: true, committed: false, written: 0, userConflicts, outOfScope };
    let transaction;
    const failed = async reason => {
      const failure = { ...result, ok: false, reason, rollbackFailures };
      const journal = (transaction?.entries ?? [])
        .filter(entry => entry.state === 'applied' && entry.backup)
        .map(entry => ({ relPosix: entry.path, backup: join(this.tempRoot, entry.backup) }));
      try {
        if (rollbackFailures.length) {
          this.retainTempRoot = true;
          failure.preservedDir = preserveRunDirectory(canonicalDataDirectory(this.workflows.dataDir), this.tempRoot, {
            reason, journal: TRANSACTION_LOG, userConflicts, outOfScope, rollbackFailures,
            rollbackBackups: transaction.entries.filter(entry => entry.backup)
              .map(entry => ({ path: entry.path, file: entry.backup }))
          });
        } else {
          failure.preservedDir = await this.preserveSnapshot({ outOfScope, userConflicts, rollbackFailures, journal });
        }
      } catch (error) {
        if (error.code === 'SWARM_WORKTREE_IDENTITY') throw error;
        this.retainTempRoot = true;
        failure.preservedDir = this.tempRoot;
        failure.preservationError = error.message;
        if (await lstatIfPresent(this.tempRoot)) {
          requireCanonicalDirectory(this.tempRoot);
          await writeFile(join(this.tempRoot, RETAIN_MARKER), JSON.stringify({
            ...failure, backups: journal
          }, null, 2), { flag: 'wx' }).catch(() => {});
        }
      }
      return failure;
    };
    if (this.mode !== 'worktree') return result;
    if (this.mergeBlocked) return failed('merge-conflict');
    this.assertWorktree(this.stagingDir);
    if (this.initialBaseTree === this.currentBaseTree) return result;

    const rawDiff = await git(this.repoRoot, [
      'diff-tree', '-r', '--no-renames', '--no-abbrev', '--raw', '-z', this.initialBaseTree, this.currentBaseTree
    ], { buffer: true });
    const tokens = splitNul(rawDiff);
    const changes = [];
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const path = tokens[i + 1];
      if (isExcludedRelPath(path) || this.junctionCandidates.some(c =>
        path === c.relPosix || path.startsWith(c.relPosix + '/'))) continue;
      if (this.subPathPosix && !path.startsWith(this.subPathPosix + '/')) {
        outOfScope.push(path);
        continue;
      }
      const [oldMode, newMode, oldId, , status] = tokens[i].slice(1).split(' ');
      changes.push({ path, oldMode, newMode, oldId, status });
    }
    if (outOfScope.length) return failed('out-of-scope');
    if (!changes.length) return result;

    // Re-materialize files through Git so checkout attributes (including eol and
    // smudge filters) determine the exact bytes installed in the live workspace.
    await this.resetStaging();
    const plan = [];
    const regularMode = mode => /^100(?:644|755)$/.test(mode);
    for (const { path, oldMode, newMode, oldId, status } of changes) {
      try {
        if ((status !== 'A' && !regularMode(oldMode)) || (status !== 'D' && !regularMode(newMode))) {
          throw new Error('不支持写回非普通文件');
        }
        const live = await inspectFile(this.repoRoot, path);
        const liveMatchesBase = this.dirtyDiskHashes.has(path)
          ? this.dirtyDiskHashes.get(path) === (live?.hash ?? null)
          : status === 'A' ? !live
            : live && matchesMode(live, oldMode === '100755' ? 0o755 : 0o644) &&
              await hashWorktreeFile(this.repoRoot, path) === oldId;
        if (!liveMatchesBase) throw new Error('用户文件已修改');

        let target = null;
        const mode = newMode === '100755' ? 0o755 : 0o644;
        if (status !== 'D') {
          this.assertWorktree(this.stagingDir);
          await inspectFile(this.stagingDir, path);
          await git(this.stagingDir, ['checkout-index', '--force', '--', path]);
          target = await inspectFile(this.stagingDir, path);
          if (!target || (!target.bytes.includes(0) && hasConflictMarkers(target.bytes.toString('utf8')))) {
            throw new Error('输出文件缺失或仍有冲突标记');
          }
        }
        if ((live?.hash ?? null) === (target?.hash ?? null) && (!live || matchesMode(live, mode))) continue;
        plan.push({ path, live, target, mode });
      } catch (error) {
        if (error.code === 'SWARM_WORKTREE_IDENTITY') throw error;
        userConflicts.push(path);
      }
    }
    await this.bindJunctions(this.stagingDir);
    if (userConflicts.length) return failed('user-conflict');
    if (!plan.length) return result;

    let applying;
    let markerCreated = false;
    let mutationAttempted = false;
    try {
      requireCanonicalDirectory(this.tempRoot);
      if (this.retainTempRoot || directoryExists(join(this.tempRoot, TRANSACTION_MARKER))) {
        throw new Error('运行目录已有待恢复的写回事务');
      }
      const backupDir = mkdtempSync(join(this.tempRoot, 'writeback-'));
      transaction = {
        version: 1, runId: this.runId, repoRoot: this.repoRoot, subPath: this.subPathPosix,
        entries: [], createdDirs: [], pendingDirectory: null
      };
      for (const { path, live, target, mode } of plan) {
        applying = path;
        const id = randomUUID();
        const backup = live ? basename(backupDir) + '/' + (transaction.entries.length + 1) : null;
        if (backup) writeDurableFile(join(this.tempRoot, backup), live.bytes);
        transaction.entries.push({
          path, id, originalHash: live?.hash ?? null, originalMode: live?.mode ?? null,
          targetHash: target?.hash ?? null, targetMode: mode,
          backup, temporary: temporaryPath(path, id), state: 'prepared'
        });
      }
      syncDirectory(backupDir);
      saveTransaction(this.tempRoot, transaction);
      writeDurableFile(join(this.tempRoot, TRANSACTION_MARKER), this.runId);
      markerCreated = true;
      syncDirectory(this.tempRoot);

      // After this point, finish the transaction even if the run is stopped.
      for (const [i, { path, live, target, mode }] of plan.entries()) {
        applying = path;
        mutationAttempted = false;
        const entry = transaction.entries[i];
        entry.state = 'applying';
        saveTransaction(this.tempRoot, transaction);
        const current = await inspectFile(this.repoRoot, path, {
          createParents: !!target,
          beforeMkdir: dir => {
            transaction.pendingDirectory = dir;
            saveTransaction(this.tempRoot, transaction);
          },
          afterMkdir: dir => {
            transaction.createdDirs.push(dir);
            transaction.pendingDirectory = null;
            saveTransaction(this.tempRoot, transaction);
          }
        });
        requireUnchanged(current, live);
        if (target) {
          await installFile(this.repoRoot, path, entry.temporary, target.bytes, mode, live, () => { mutationAttempted = true; });
        } else {
          mutationAttempted = true;
          await unlink(join(this.repoRoot, path));
          syncDirectory(dirname(join(this.repoRoot, path)));
        }
        entry.state = 'applied';
        saveTransaction(this.tempRoot, transaction);
      }
      clearTransaction(this.tempRoot);
    } catch {
      userConflicts.push(applying ?? '(写回备份目录)');
      if (markerCreated) {
        const entry = transaction.entries.find(entry => entry.state === 'applying');
        try {
          if (entry && !mutationAttempted) {
            entry.state = 'skipped';
            saveTransaction(this.tempRoot, transaction);
          }
          rollbackFailures.push(...restoreTransaction(this.tempRoot, transaction));
          if (!rollbackFailures.length) clearTransaction(this.tempRoot);
        } catch {
          rollbackFailures.push(TRANSACTION_LOG);
        }
      }
      return failed('writeback-error');
    }
    return { ...result, committed: true, written: plan.length };
  }

  async cleanup() {
    await this.writebackPromise?.catch(() => {});
    if (this.cleaned || this.retainTempRoot || !this.tempRoot) return;
    try {
      try { requireCanonicalDirectory(this.tempRoot); }
      catch (cause) {
        throw Object.assign(new Error('无法确认隔离运行目录身份：' + this.tempRoot, { cause }), {
          code: 'SWARM_WORKTREE_IDENTITY'
        });
      }
      if (directoryExists(join(this.tempRoot, TRANSACTION_MARKER)) ||
          directoryExists(join(this.tempRoot, RETAIN_MARKER))) return;
      removeRegisteredWorktrees(this.tempRoot, this.metadata());
      unlinkAllSymlinksInTreeSync(this.tempRoot);
      await rm(this.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      this.cleaned = true;
    } catch (error) {
      this.retainTempRoot = true;
      throw error;
    }
  }
}
