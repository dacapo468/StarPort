import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, toNamespacedPath } from 'node:path';
import { SwarmWorkspaceManager, cleanupOrphanSwarmWorktrees } from '../src/workflows/swarm-worktree.mjs';

function git(directory, ...args) {
  return execFileSync('git', [
    '-C', directory, '-c', 'core.autocrlf=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args
  ], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

async function put(root, rel, bytes) {
  const file = join(root, rel);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

async function fixture(t, files, { subPath = '', prepare, unborn = false, mode = 'worktree' } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'swarm-safety-')));
  const repo = join(root, 'repo');
  const dataDir = join(root, 'data');
  await mkdir(repo);
  const manager = new SwarmWorkspaceManager({
    workflows: { dataDir, store: {} },
    chat: { workspace: join(repo, subPath) },
    runId: 'safety-test'
  });
  t.after(async () => {
    await manager.cleanup();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  git(repo, 'init');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [rel, bytes] of Object.entries(files)) await put(repo, rel, bytes);
  git(repo, 'add', '-A');
  if (!unborn) git(repo, 'commit', '-m', 'baseline');
  await prepare?.(repo);
  const index = await readFile(join(repo, '.git/index')).catch(() => null);
  const init = await manager.init();
  assert.equal(init.mode, mode, JSON.stringify(init));
  assert.deepEqual(await readFile(join(repo, '.git/index')).catch(() => null), index);
  return { root, repo, dataDir, manager, init };
}

async function worker(manager, instanceId = 'worker-1') {
  return (await manager.ensureWorkerWorkspace(instanceId)).swarmRoot;
}

async function stage(manager, ...ids) {
  const result = await manager.preMergeWave(ids.length ? ids : ['worker-1']);
  assert.deepEqual(result, { changed: true, ok: true, conflicts: [] });
}

async function readManifest(directory) {
  return JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
}

const linkDirectory = (target, path) => symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir');
const absent = path => assert.rejects(lstat(path), { code: 'ENOENT' });

test('a file blocking an ancestor rejects the whole writeback before deletion', async t => {
  const { repo, manager } = await fixture(t, { old: 'original' });
  const wt = await worker(manager);
  await rm(join(wt, 'old'));
  await put(wt, 'z/a', 'new');
  await stage(manager);
  await put(repo, 'z', 'user file');

  const result = await manager.writeBackToLive();
  assert.equal(result.ok, false);
  assert.deepEqual(result.userConflicts, ['z/a']);
  assert.equal(await readFile(join(repo, 'old'), 'utf8'), 'original');
  assert.equal(await readFile(join(repo, 'z'), 'utf8'), 'user file');
  assert.deepEqual((await readManifest(result.preservedDir)).userConflicts, ['z/a']);
});

test('a mid-write I/O failure restores overwritten and deleted bytes and removes new paths', async t => {
  const { repo, manager } = await fixture(t, { 'a-overwrite': 'old A', 'b-delete': 'old B' });
  const wt = await worker(manager);
  await put(wt, 'a-overwrite', 'new A');
  await rm(join(wt, 'b-delete'));
  await put(wt, 'c-new/deep/ok', 'created');
  await put(wt, 'z-fail/deep/no', 'not installed');
  await stage(manager);

  const original = fs.link;
  const fault = t.mock.method(fs, 'link', async (from, to) => {
    if (to === join(repo, 'z-fail/deep/no')) {
      assert.equal(await readFile(join(repo, 'a-overwrite'), 'utf8'), 'new A');
      await absent(join(repo, 'b-delete'));
      assert.equal(await readFile(join(repo, 'c-new/deep/ok'), 'utf8'), 'created');
      throw Object.assign(new Error('injected late write failure'), { code: 'EIO' });
    }
    return original(from, to);
  });
  syncBuiltinESMExports();
  try {
    const result = await manager.writeBackToLive();
    assert.equal(result.ok, false);
    assert.equal(result.written, 0);
    assert.deepEqual(result.userConflicts, ['z-fail/deep/no']);
    assert.deepEqual(result.rollbackFailures, []);
    assert.equal(await readFile(join(repo, 'a-overwrite'), 'utf8'), 'old A');
    assert.equal(await readFile(join(repo, 'b-delete'), 'utf8'), 'old B');
    await absent(join(repo, 'c-new'));
    await absent(join(repo, 'z-fail'));
    const manifest = await readManifest(result.preservedDir);
    assert.deepEqual(manifest.rollbackBackups.map(entry => entry.path), ['a-overwrite', 'b-delete']);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a hash change after preflight blocks replacement and rolls back earlier writes', async t => {
  const { repo, manager } = await fixture(t, { a: 'old A', z: 'old Z' });
  const wt = await worker(manager);
  await put(wt, 'a', 'new A');
  await put(wt, 'z', 'new Z');
  await stage(manager);
  const original = fs.rename;
  const fault = t.mock.method(fs, 'rename', async (from, to) => {
    await original(from, to);
    if (to === join(repo, 'a') && (await readFile(to, 'utf8')) === 'new A') await put(repo, 'z', 'user edit');
  });
  syncBuiltinESMExports();
  try {
    const result = await manager.writeBackToLive();
    assert.equal(result.ok, false);
    assert.deepEqual(result.userConflicts, ['z']);
    assert.deepEqual(result.rollbackFailures, []);
    assert.equal(await readFile(join(repo, 'a'), 'utf8'), 'old A');
    assert.equal(await readFile(join(repo, 'z'), 'utf8'), 'user edit');
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
});

test('writeback rejects an ancestor junction for writes, deletions and new directories', async t => {
  const { root, repo, manager } = await fixture(t, { 'sub/mounted/edit': 'old', 'sub/mounted/delete': 'keep' });
  const wt = await worker(manager);
  await put(wt, 'sub/mounted/edit', 'new');
  await rm(join(wt, 'sub/mounted/delete'));
  await put(wt, 'sub/mounted/deep/add', 'new');
  await stage(manager);
  const outside = join(root, 'outside');
  await fs.rename(join(repo, 'sub/mounted'), outside);
  await linkDirectory(outside, join(repo, 'sub/mounted'));
  try {
    const result = await manager.writeBackToLive();
    assert.equal(result.ok, false);
    assert.deepEqual(result.userConflicts, ['sub/mounted/deep/add', 'sub/mounted/delete', 'sub/mounted/edit']);
    assert.equal(await readFile(join(outside, 'edit'), 'utf8'), 'old');
    assert.equal(await readFile(join(outside, 'delete'), 'utf8'), 'keep');
    await absent(join(outside, 'deep'));
  } finally {
    await fs.unlink(join(repo, 'sub/mounted'));
  }
});

test('writeback rechecks ancestor junctions created after preflight', async t => {
  const { root, repo, manager } = await fixture(t, { a: 'old', 'sub/mounted/keep': 'inside' });
  const wt = await worker(manager);
  await put(wt, 'a', 'new');
  await put(wt, 'sub/mounted/add', 'swarm');
  await stage(manager);
  const outside = join(root, 'outside');
  const mounted = join(repo, 'sub/mounted');
  const original = fs.rename;
  const fault = t.mock.method(fs, 'rename', async (from, to) => {
    await original(from, to);
    if (to === join(repo, 'a') && (await readFile(to, 'utf8')) === 'new') {
      await original(mounted, outside);
      await linkDirectory(outside, mounted);
    }
  });
  syncBuiltinESMExports();
  try {
    const result = await manager.writeBackToLive();
    assert.equal(result.ok, false);
    assert.deepEqual(result.userConflicts, ['sub/mounted/add']);
    assert.equal(await readFile(join(repo, 'a'), 'utf8'), 'old');
    await absent(join(outside, 'add'));
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
    if ((await lstat(mounted)).isSymbolicLink()) await fs.unlink(mounted);
  }
});

test('binary writeback compares bytes without newline normalization', async t => {
  const { repo, manager } = await fixture(t, {
    '.gitattributes': '*.bin binary\n', 'raw.bin': Buffer.from([255, 10, 1])
  });
  await put(await worker(manager), 'raw.bin', Buffer.from([255, 2]));
  await stage(manager);
  const user = Buffer.from([255, 13, 10, 1]);
  await put(repo, 'raw.bin', user);
  const result = await manager.writeBackToLive();
  assert.equal(result.ok, false);
  assert.deepEqual(result.userConflicts, ['raw.bin']);
  assert.deepEqual(await readFile(join(repo, 'raw.bin')), user);
});

test('binary and delete/modify conflicts bypass the coordinator and preserve staged versions and patches', async t => {
  for (const [name, original, first, second, expectedStages] of [
    ['binary', Buffer.from([0, 1]), Buffer.from([0, 2]), Buffer.from([0, 3]), ['1', '2', '3']],
    ['delete/modify', 'base\n', null, 'changed\n', ['1', '3']]
  ]) {
    await t.test(name, async t => {
      const { repo, manager } = await fixture(t, { file: original, 'manifest.json': '{"original":true}' });
      const a = await worker(manager, 'a');
      const b = await worker(manager, 'b');
      if (first) await put(a, 'file', first);
      else await rm(join(a, 'file'));
      await put(b, 'file', second);
      const merged = await manager.preMergeWave(['a', 'b'], {
        onConflict: () => assert.fail('Non-text conflict invoked the coordinator')
      });
      assert.deepEqual(merged, { changed: true, ok: false, conflicts: ['file'] });
      const denied = await manager.writeBackToLive();
      assert.equal(denied.ok, false);
      const preserved = denied.preservedDir;
      const manifest = await readManifest(preserved);
      assert.equal(manifest.runId, manager.runId);
      assert.equal(manifest.repoRoot, await realpath(repo));
      assert.equal(manifest.baseCommit, manager.initialBaseCommit);
      assert.ok(manifest.instructions.includes('git apply --check'));
      assert.equal(await readFile(join(preserved, manifest.stagingManifest), 'utf8'), '{"original":true}');
      assert.deepEqual(manifest.workers.map(entry => entry.instanceId), ['a', 'b']);
      for (const item of manifest.workers) {
        assert.ok(item.commit);
        const diff = await readFile(join(preserved, item.patch), 'utf8');
        assert.match(diff, /diff --git a\/file b\/file/);
        if (name === 'binary') assert.match(diff, /GIT binary patch/);
      }
      const [conflict] = manifest.conflicts;
      assert.equal(conflict.path, 'file');
      assert.deepEqual(Object.keys(conflict.stages), expectedStages);
      assert.deepEqual(await readFile(join(preserved, conflict.stages[1].file)), Buffer.from(original));
      assert.deepEqual(await readFile(join(preserved, conflict.stages[3].file)), Buffer.from(second));
      assert.deepEqual(await readFile(join(repo, 'file')), Buffer.from(original));
    });
  }
});

test('text conflict resolution requires a new marker-free result', async t => {
  for (const [choice, content, accepted] of [
    ['unchanged side', 'ours\n', false],
    ['intentional reversion to base', 'base\n', true],
    ['new content', 'ours and theirs\n', true]
  ]) {
    await t.test(choice, async t => {
      const { repo, manager } = await fixture(t, { file: 'base\n' });
      await put(await worker(manager, 'a'), 'file', 'ours\n');
      await put(await worker(manager, 'b'), 'file', 'theirs\n');
      let called = false;
      const merge = await manager.preMergeWave(['a', 'b'], {
        onConflict: async ({ conflictFiles, stagingDir }) => {
          called = true;
          assert.deepEqual(conflictFiles, ['file']);
          await put(stagingDir, 'file', content);
          return true;
        }
      });
      assert.equal(called, true);
      assert.equal(merge.ok, accepted);
      const result = await manager.writeBackToLive();
      assert.equal(result.ok, accepted);
      assert.equal(await readFile(join(repo, 'file'), 'utf8'), accepted ? content : 'base\n');
    });
  }
});

test('writeback refuses text with conflict markers even after a clean merge', async t => {
  const { repo, manager } = await fixture(t, { old: 'original' });
  const wt = await worker(manager);
  await rm(join(wt, 'old'));
  await put(wt, 'new', '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n');
  await stage(manager);
  const result = await manager.writeBackToLive();
  assert.equal(result.ok, false);
  assert.deepEqual(result.userConflicts, ['new']);
  assert.equal(await readFile(join(repo, 'old'), 'utf8'), 'original');
  await absent(join(repo, 'new'));
});

test('worker rollback restores HEAD, index, modified and untracked files from the checkpoint', async t => {
  const { manager } = await fixture(t, { base: 'baseline', '.gitignore': 'node_modules/\nignored-output/\n' });
  const wt = await worker(manager);
  await put(wt, 'base', 'staged');
  git(wt, 'add', 'base');
  await put(wt, 'base', 'previous working bytes');
  await put(wt, 'draft', 'previous untracked');
  await put(wt, '.starport/keep', 'history');
  const token = await manager.beginWorkerCall('worker-1');
  assert.equal(token.head, git(wt, 'rev-parse', 'HEAD'));
  assert.equal(git(wt, 'show', ':base'), 'staged');
  await put(wt, 'base', 'failed bytes');
  await rm(join(wt, 'draft'));
  await put(wt, 'failed', 'failed file');
  await put(wt, 'ignored-output/failed', 'ignored failed file');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-m', 'failed work');

  await manager.rollbackWorkerCall('worker-1', token);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), token.head);
  assert.equal(git(wt, 'show', ':base'), 'staged');
  assert.equal(await readFile(join(wt, 'base'), 'utf8'), 'previous working bytes');
  assert.equal(await readFile(join(wt, 'draft'), 'utf8'), 'previous untracked');
  assert.match(git(wt, 'status', '--porcelain'), /\?\? draft/);
  assert.equal(await readFile(join(wt, '.starport/keep'), 'utf8'), 'history');
  await absent(join(wt, 'failed'));
  await absent(join(wt, 'ignored-output'));
});

test('first failed call discards its work without deleting shared node_modules contents', async t => {
  const { manager, repo } = await fixture(t, { base: 'original', '.gitignore': 'node_modules/\n' }, {
    prepare: repo => put(repo, 'node_modules/pkg/original', 'keep')
  });
  const token = await manager.beginWorkerCall('worker-1');
  assert.equal(token, null);
  const wt = await worker(manager);
  assert.equal((await lstat(join(wt, 'node_modules'))).isSymbolicLink(), true);
  await put(wt, 'node_modules/pkg/through-link', 'linked write');
  await put(wt, 'base', 'not accepted');
  await put(wt, 'failed-only', 'not accepted');

  await manager.rollbackWorkerCall('worker-1', token);
  assert.equal(await manager.captureWorkerCommit('worker-1'), null);
  assert.equal((await lstat(join(wt, 'node_modules'))).isSymbolicLink(), true);
  await absent(join(wt, 'failed-only'));
  await manager.cleanup();
  assert.equal(await readFile(join(repo, 'node_modules/pkg/original'), 'utf8'), 'keep');
  assert.equal(await readFile(join(repo, 'node_modules/pkg/through-link'), 'utf8'), 'linked write');
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').split(/\r?\n/).filter(line => line.startsWith('worktree ')).length, 1);
});

test('a move out of the mounted subdirectory blocks the entire writeback', async t => {
  const { repo, manager } = await fixture(t, { 'pkg/old': 'original', 'pkg/keep': 'keep' }, { subPath: 'pkg' });
  const wt = await worker(manager);
  await fs.rename(join(wt, 'pkg/old'), join(wt, 'moved'));
  await put(wt, 'pkg/keep', 'also changed');
  await stage(manager);
  const result = await manager.writeBackToLive();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'out-of-scope');
  assert.equal(result.committed, false);
  assert.equal(result.written, 0);
  assert.deepEqual(result.outOfScope, ['moved']);
  assert.equal(await readFile(join(repo, 'pkg/old'), 'utf8'), 'original');
  assert.equal(await readFile(join(repo, 'pkg/keep'), 'utf8'), 'keep');
  await absent(join(repo, 'moved'));
  assert.deepEqual((await readManifest(result.preservedDir)).outOfScope, result.outOfScope);
  assert.equal(await readFile(join(result.preservedDir, 'moved'), 'utf8'), 'original');
});

test('orphan recovery ignores external metadata paths and never follows a linked ancestor', async t => {
  const { repo, dataDir, root, manager } = await fixture(t, { '.gitignore': 'node_modules/\n', base: 'initial' }, {
    prepare: repo => put(repo, 'node_modules/pkg/file', 'live dependency')
  });
  const wt = await worker(manager);
  const external = join(root, 'external');
  await mkdir(external);
  const externalLink = join(external, 'user-link');
  await linkDirectory(join(repo, 'node_modules'), externalLink);
  await linkDirectory(external, join(wt, 'outside'));
  try {
    const meta = JSON.parse(await readFile(join(manager.tempRoot, 'meta.json')));
    await put(manager.tempRoot, 'meta.json', JSON.stringify({
      ...meta, junctions: [externalLink, join(wt, 'outside/user-link')]
    }));
    cleanupOrphanSwarmWorktrees(dataDir, new Set([manager.runId]));
    assert.equal((await lstat(wt)).isDirectory(), true);
    assert.deepEqual(cleanupOrphanSwarmWorktrees(dataDir).retainedWorktrees, []);
    await absent(manager.tempRoot);
    manager.cleaned = true;
    assert.equal((await lstat(externalLink)).isSymbolicLink(), true);
    assert.equal(await readFile(join(externalLink, 'pkg/file'), 'utf8'), 'live dependency');
    assert.equal(git(repo, 'worktree', 'list', '--porcelain').split(/\r?\n/).filter(line => line.startsWith('worktree ')).length, 1);
  } finally {
    await fs.unlink(externalLink);
  }
});

test('writeback retains raw recovery data when the snapshot destination is unavailable', async t => {
  const { repo, dataDir, manager } = await fixture(t, { file: 'original' });
  const wt = await worker(manager);
  await put(wt, 'file', 'swarm');
  await stage(manager);
  await put(repo, 'file', 'user edit');
  await put(dataDir, 'swarm-preserved', 'directory blocked');

  const result = await manager.writeBackToLive();
  assert.equal(result.ok, false);
  assert.equal(result.preservedDir, manager.tempRoot);
  assert.equal(typeof result.preservationError, 'string');
  assert.equal(await readFile(join(repo, 'file'), 'utf8'), 'user edit');
  try {
    await manager.cleanup();
    cleanupOrphanSwarmWorktrees(dataDir);
    assert.equal(await readFile(join(manager.stagingDir, 'file'), 'utf8'), 'swarm');
  } finally {
    manager.retainTempRoot = false;
    await manager.cleanup();
  }
});

test('worker checkpoint and rollback are no-ops without an isolated worktree', async () => {
  const manager = new SwarmWorkspaceManager({ workflows: {}, chat: {}, runId: 'no-worktree' });
  for (const mode of ['none', 'lock', 'readonly']) {
    manager.mode = mode;
    assert.equal(await manager.beginWorkerCall('worker-1'), null);
    await manager.rollbackWorkerCall('worker-1', null);
  }
});

test('writeback uses Git clean and checkout attributes for tracked CRLF text', async t => {
  const { repo, manager } = await fixture(t, { '.gitattributes': '*.txt text eol=crlf\n', 'origin.txt': 'old\r\n' });
  await put(await worker(manager), 'origin.txt', 'new\nline\n');
  await stage(manager);
  await put(repo, 'origin.txt', 'old\n');
  const result = await manager.writeBackToLive();
  assert.equal(result.ok, true);
  assert.equal(result.committed, true);
  assert.equal(await readFile(join(repo, 'origin.txt'), 'utf8'), 'new\r\nline\r\n');
  await absent(join(manager.tempRoot, 'writeback-in-progress'));
});

test('dirty tracked and untracked files use their opening disk bytes even with CRLF attributes', async t => {
  const { repo, manager } = await fixture(t, { '.gitattributes': '*.txt text eol=crlf\n', 'tracked.txt': 'old\r\n' }, {
    prepare: async repo => {
      await put(repo, 'tracked.txt', 'draft\r\n');
      await put(repo, 'untracked.txt', 'draft\r\n');
    }
  });
  const wt = await worker(manager);
  for (const path of ['tracked.txt', 'untracked.txt']) {
    await put(wt, path, 'result\n');
    await put(repo, path, 'draft\n');
  }
  await stage(manager);
  const result = await manager.writeBackToLive();
  assert.equal(result.committed, false);
  assert.deepEqual(result.userConflicts, ['tracked.txt', 'untracked.txt']);
});

test('an unborn repository gets an isolated seed and leaves HEAD and index intact', async t => {
  const { manager, repo } = await fixture(t, { staged: 'index bytes' }, {
    unborn: true,
    prepare: async repo => {
      await put(repo, 'staged', 'working bytes');
      await put(repo, 'draft', 'untracked bytes');
    }
  });
  assert.equal(git(repo, 'rev-list', '--parents', '-1', manager.seedCommit), manager.seedCommit);
  assert.throws(() => git(repo, 'rev-parse', '--verify', 'HEAD'));
  assert.equal(git(repo, 'show', ':staged'), 'index bytes');
  const wt = await worker(manager);
  assert.equal(await readFile(join(wt, 'staged'), 'utf8'), 'working bytes');
  assert.equal(await readFile(join(wt, 'draft'), 'utf8'), 'untracked bytes');
  await put(wt, 'staged', 'isolated result');
  await stage(manager);
  assert.equal((await manager.writeBackToLive()).committed, true);
  assert.equal(await readFile(join(repo, 'staged'), 'utf8'), 'isolated result');
  assert.equal(git(repo, 'show', ':staged'), 'index bytes');
});

test('oversize untracked files are reported and omitted without dropping isolation', async t => {
  const { manager, init, repo } = await fixture(t, { base: 'base' }, {
    prepare: async repo => {
      const oversized = await fs.open(join(repo, 'large'), 'w');
      await oversized.truncate(50 * 1024 * 1024 + 1);
      await oversized.close();
      await put(repo, 'small', 'keep this');
    }
  });
  const wt = await worker(manager);
  assert.deepEqual(init.skippedUntracked, ['large']);
  await absent(join(wt, 'large'));
  await absent(join(manager.stagingDir, 'large'));
  assert.equal(await readFile(join(wt, 'small'), 'utf8'), 'keep this');
  assert.equal((await fs.stat(join(repo, 'large'))).size, 50 * 1024 * 1024 + 1);
});

test('confirmed Git initialization failures expose read-only workspaces and no-op writes', async t => {
  for (const [reasonCode, prepare] of [
    ['operation-in-progress', repo => put(repo, '.git/MERGE_HEAD', git(repo, 'rev-parse', 'HEAD'))],
    ['index-conflicts', async repo => {
      const head = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'checkout', '-b', 'incoming');
      await put(repo, 'base', 'incoming');
      git(repo, 'commit', '-am', 'incoming change');
      git(repo, 'checkout', '--detach', head);
      await put(repo, 'base', 'local');
      git(repo, 'commit', '-am', 'local change');
      assert.throws(() => git(repo, 'merge', 'incoming'));
      assert.ok(git(repo, 'ls-files', '--unmerged'));
    }],
    ['worktree-create-failed', repo => put(repo, '.git/worktrees', 'worktree registration blocked')]
  ]) {
    await t.test(reasonCode, async t => {
      let opening;
      const { manager, repo, init } = await fixture(t, { base: 'original' }, {
        mode: 'readonly',
        prepare: async repo => {
          await prepare(repo);
          opening = await readFile(join(repo, 'base'), 'utf8');
        }
      });
      assert.equal(init.reasonCode, reasonCode);
      assert.ok(init.note);
      for (const workspace of [manager.stagingWorkspace(), await manager.ensureWorkerWorkspace('worker-1')]) {
        assert.equal(workspace.cwd, repo);
        assert.equal(workspace.readonly, true);
        assert.equal(workspace.useWriteLock, false);
      }
      assert.equal(await manager.beginWorkerCall('worker-1'), null);
      await manager.rollbackWorkerCall('worker-1', null);
      assert.deepEqual(await manager.preMergeWave(['worker-1']), { changed: false, ok: true, conflicts: [] });
      const result = await manager.writeBackToLive();
      assert.equal(result.committed, false);
      assert.equal(result.written, 0);
      assert.equal(await readFile(join(repo, 'base'), 'utf8'), opening);
    });
  }
});

test('a pre-existing linked run directory cannot become a writable tempRoot', async t => {
  let outside;
  const { init, manager, dataDir } = await fixture(t, { base: 'base' }, {
    mode: 'readonly',
    prepare: async repo => {
      const root = dirname(repo);
      outside = join(root, 'outside');
      await put(outside, 'keep', 'sibling contents');
      await mkdir(join(root, 'data/swarm-worktrees'), { recursive: true });
      await linkDirectory(outside, join(root, 'data/swarm-worktrees/safety-test'));
      t.after(() => fs.unlink(join(root, 'data/swarm-worktrees/safety-test')).catch(() => {}));
    }
  });
  assert.equal(init.reasonCode, 'unsafe-temp-root');
  await manager.cleanup();
  assert.deepEqual(cleanupOrphanSwarmWorktrees(dataDir).retainedWorktrees, []);
  assert.equal(await readFile(join(outside, 'keep'), 'utf8'), 'sibling contents');
  await absent(join(outside, 'meta.json'));
});

test('a linked data directory ancestor cannot create new directories outside the run', async t => {
  const { root, repo } = await fixture(t, { base: 'base' });
  const outside = join(root, 'outside');
  const linked = join(root, 'linked');
  await mkdir(outside);
  await linkDirectory(outside, linked);
  try {
    const manager = new SwarmWorkspaceManager({
      workflows: { dataDir: join(linked, 'new-data'), store: {} },
      chat: { workspace: repo },
      runId: 'must-stay-inside'
    });
    const init = await manager.init();
    assert.equal(init.mode, 'readonly');
    assert.equal(init.reasonCode, 'unsafe-temp-root');
    await absent(join(outside, 'new-data'));
  } finally {
    await fs.unlink(linked);
  }
});

test('worker rollback and orphan cleanup reject a worktree replaced by an external junction', async t => {
  const { manager, dataDir, root, repo } = await fixture(t, { base: 'original' });
  const wt = await worker(manager);
  const moved = join(root, 'moved-worker');
  await fs.rename(wt, moved);
  await linkDirectory(repo, wt);
  await put(repo, 'user', 'user change');
  try {
    await assert.rejects(manager.rollbackWorkerCall('worker-1', null), { code: 'SWARM_WORKTREE_IDENTITY' });
    const recovery = cleanupOrphanSwarmWorktrees(dataDir);
    assert.equal(recovery.retainedWorktrees[0].code, 'SWARM_WORKTREE_IDENTITY');
    assert.equal((await lstat(manager.stagingDir)).isDirectory(), true);
    assert.equal(await readFile(join(repo, 'user'), 'utf8'), 'user change');
  } finally {
    await fs.unlink(wt);
    await fs.rename(moved, wt);
    manager.retainTempRoot = false;
  }
});

test('writeback and cleanup reject a staging directory with foreign Git registration', async t => {
  const { manager, root, repo } = await fixture(t, { base: 'original' });
  await put(await worker(manager), 'base', 'merged');
  await stage(manager);
  const later = await worker(manager, 'later');
  await put(later, 'base', 'another change');
  const staging = manager.stagingDir;
  const moved = join(root, 'moved-staging');
  await fs.rename(staging, moved);
  await put(staging, 'keep', 'foreign file');
  git(staging, 'init');
  try {
    await assert.rejects(manager.writeBackToLive(), { code: 'SWARM_WORKTREE_IDENTITY' });
    await assert.rejects(manager.preMergeWave(['later']), { code: 'SWARM_WORKTREE_IDENTITY' });
    manager.retainTempRoot = false;
    await assert.rejects(manager.cleanup(), { code: 'SWARM_WORKTREE_IDENTITY' });
    assert.equal(await readFile(join(staging, 'keep'), 'utf8'), 'foreign file');
    assert.equal(await readFile(join(repo, 'base'), 'utf8'), 'original');
  } finally {
    await rm(staging, { recursive: true });
    await fs.rename(moved, staging);
    manager.retainTempRoot = false;
  }
});

test('stagingMatchesBase reports worktree drift without modifying the real index or files', async t => {
  const { manager } = await fixture(t, { base: 'original', '.gitignore': 'ignored\n' });
  const staging = manager.stagingDir;
  const worktreeAdmin = git(staging, 'rev-parse', '--absolute-git-dir');
  assert.deepEqual(await manager.stagingMatchesBase(), { clean: true, changed: [] });
  await put(staging, 'base', 'staged but reverted on disk');
  git(staging, 'add', 'base');
  await put(staging, 'base', 'original');
  await put(staging, 'new', 'untracked drift');
  await put(staging, '.starport/nested/history', 'excluded');
  await put(staging, 'ignored', 'ignored');
  const before = await readFile(join(worktreeAdmin, 'index'));
  assert.deepEqual(await manager.stagingMatchesBase(), { clean: false, changed: ['new'] });
  assert.deepEqual(await readFile(join(worktreeAdmin, 'index')), before);
  assert.equal(await readFile(join(staging, 'new'), 'utf8'), 'untracked drift');
  assert.equal(await readFile(join(staging, 'base'), 'utf8'), 'original');
});

function crashDuringWriteback(repo, dataDir) {
  const child = String.raw`
    import fs, { readFile } from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const [moduleUrl, repo, dataDir] = process.argv.slice(1);
    const { SwarmWorkspaceManager } = await import(moduleUrl);
    const manager = new SwarmWorkspaceManager({
      workflows: { dataDir, store: {} }, chat: { workspace: repo }, runId: 'crash'
    });
    if ((await manager.init()).mode !== 'worktree') process.exit(90);
    const { swarmRoot } = await manager.ensureWorkerWorkspace('worker-1');
    await fs.writeFile(join(swarmRoot, 'a-edit'), 'new A');
    await fs.unlink(join(swarmRoot, 'b-delete'));
    await fs.mkdir(join(swarmRoot, 'c-created', 'deep'), { recursive: true });
    await fs.writeFile(join(swarmRoot, 'c-created/deep/file'), 'new C');
    await fs.writeFile(join(swarmRoot, 'z-crash'), 'new Z');
    if (!(await manager.preMergeWave(['worker-1'])).ok) process.exit(91);
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (to === join(repo, 'z-crash') && await readFile(to, 'utf8') === 'new Z') process.exit(86);
    };
    syncBuiltinESMExports();
    await manager.writeBackToLive();
    process.exit(92);
  `;
  assert.throws(() => execFileSync(process.execPath, [
    '--input-type=module', '-e', child, new URL('../src/workflows/swarm-worktree.mjs', import.meta.url).href, repo, dataDir
  ], { windowsHide: true, timeout: 90000, stdio: 'pipe' }), { status: 86 });
}

test('orphan recovery rolls back durable pre-crash replacements, deletions and additions', async t => {
  const { repo, dataDir, manager } = await fixture(t, { 'a-edit': 'old A', 'b-delete': 'old B', 'z-crash': 'old Z' });
  await manager.cleanup();
  crashDuringWriteback(repo, dataDir);
  const runDir = join(dataDir, 'swarm-worktrees/crash');
  const log = JSON.parse(await readFile(join(runDir, 'writeback-transaction.json')));
  assert.deepEqual(log.entries.map(entry => entry.state), ['applied', 'applied', 'applied', 'applying']);
  assert.equal(await readFile(join(runDir, log.entries[0].backup), 'utf8'), 'old A');
  assert.equal(await readFile(join(repo, 'a-edit'), 'utf8'), 'new A');
  await absent(join(repo, 'b-delete'));

  const active = cleanupOrphanSwarmWorktrees(dataDir, new Set(['crash']));
  assert.deepEqual(active.unfinishedTransactions, []);
  const recovery = cleanupOrphanSwarmWorktrees(dataDir);
  assert.deepEqual(recovery.unfinishedTransactions, ['crash']);
  assert.deepEqual(recovery.recoveredTransactions, ['crash']);
  assert.deepEqual(recovery.preservedTransactions, []);
  assert.deepEqual(recovery.retainedWorktrees, []);
  await absent(runDir);
  await absent(join(repo, 'c-created'));
  assert.equal(await readFile(join(repo, 'a-edit'), 'utf8'), 'old A');
  assert.equal(await readFile(join(repo, 'b-delete'), 'utf8'), 'old B');
  assert.equal(await readFile(join(repo, 'z-crash'), 'utf8'), 'old Z');
  assert.deepEqual(cleanupOrphanSwarmWorktrees(dataDir).unfinishedTransactions, []);
});

test('orphan recovery preserves altered live files and rejects corrupt backup hashes', async t => {
  const { repo, dataDir, manager } = await fixture(t, { 'a-edit': 'old A', 'b-delete': 'old B', 'z-crash': 'old Z' });
  await manager.cleanup();
  crashDuringWriteback(repo, dataDir);
  const runDir = join(dataDir, 'swarm-worktrees/crash');
  const log = JSON.parse(await readFile(join(runDir, 'writeback-transaction.json')));
  await put(runDir, log.entries[0].backup, 'corrupt backup');
  await put(repo, 'z-crash', 'user edit after crash');

  const recovery = cleanupOrphanSwarmWorktrees(dataDir);
  assert.deepEqual(recovery.unfinishedTransactions, ['crash']);
  assert.deepEqual(recovery.recoveredTransactions, []);
  const [preserved] = recovery.preservedTransactions;
  assert.equal(preserved.runId, 'crash');
  assert.equal(dirname(preserved.preservedDir), join(dataDir, 'swarm-preserved'));
  assert.deepEqual(preserved.rollbackFailures, ['z-crash', 'a-edit']);
  assert.equal((await readManifest(preserved.preservedDir)).reason, 'unfinished-writeback');
  assert.equal(await readFile(join(preserved.preservedDir, log.entries[0].backup), 'utf8'), 'corrupt backup');
  assert.equal(await readFile(join(repo, 'a-edit'), 'utf8'), 'new A');
  assert.equal(await readFile(join(repo, 'z-crash'), 'utf8'), 'user edit after crash');
  assert.equal(await readFile(join(repo, 'b-delete'), 'utf8'), 'old B');
  await absent(runDir);
});

test('writeback finishes committing after a stop and concurrent cleanup request', async t => {
  const { repo, manager } = await fixture(t, { a: 'old A', b: 'old B' });
  const wt = await worker(manager);
  await put(wt, 'a', 'new A');
  await put(wt, 'b', 'new B');
  await stage(manager);
  const controller = new AbortController();
  const rename = fs.rename;
  let cleanup;
  const fault = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (to === join(repo, 'a')) {
      controller.abort();
      cleanup = manager.cleanup();
    }
  });
  syncBuiltinESMExports();
  try {
    const result = await manager.writeBackToLive({ signal: controller.signal });
    assert.equal(controller.signal.aborted, true);
    assert.equal(result.committed, true);
    assert.equal(result.written, 2);
    await cleanup;
    assert.equal(await readFile(join(repo, 'b'), 'utf8'), 'new B');
    await absent(manager.tempRoot);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
});

test('retained partial recovery never rolls back the user’s recreated or reapplied files', async t => {
  const { repo, dataDir, manager } = await fixture(t, { 'a-edit': 'old A', 'b-delete': 'old B', 'z-crash': 'old Z' });
  await manager.cleanup();
  crashDuringWriteback(repo, dataDir);
  const runDir = join(dataDir, 'swarm-worktrees/crash');
  const journal = join(runDir, 'writeback-transaction.json');
  await put(dataDir, 'swarm-preserved', 'blocked');
  await put(repo, 'z-crash', 'user edited Z');
  const first = cleanupOrphanSwarmWorktrees(dataDir);
  assert.equal(first.preservedTransactions[0].preservedDir, runDir);
  assert.deepEqual(first.preservedTransactions[0].rollbackFailures, ['z-crash']);
  assert.ok(first.preservedTransactions[0].preservationError);
  await absent(join(repo, 'c-created/deep/file'));
  assert.equal(await readFile(join(repo, 'a-edit'), 'utf8'), 'old A');
  const transaction = JSON.parse(await readFile(journal, 'utf8'));
  assert.equal(transaction.recovery.state, 'manual');
  assert.deepEqual(Object.fromEntries(transaction.entries.map(entry => [entry.path, entry.recoveryState])), {
    'a-edit': 'restored', 'b-delete': 'restored', 'c-created/deep/file': 'restored',
    'z-crash': 'skipped-user-modified'
  });
  await put(repo, 'c-created/deep/file', 'new C');
  await put(repo, 'a-edit', 'new A');
  await put(repo, 'z-crash', 'new Z');
  const second = cleanupOrphanSwarmWorktrees(dataDir);
  assert.equal(second.preservedTransactions[0].preservedDir, runDir);
  assert.deepEqual(second.preservedTransactions[0].rollbackFailures, ['z-crash']);
  assert.equal(await readFile(join(repo, 'c-created/deep/file'), 'utf8'), 'new C');
  assert.equal(await readFile(join(repo, 'a-edit'), 'utf8'), 'new A');
  assert.equal(await readFile(join(repo, 'z-crash'), 'utf8'), 'new Z');
});

test('crashing during a recovery journal write leaves the previous JSON intact and prevents replay', async t => {
  const { repo, dataDir, manager } = await fixture(t, { 'a-edit': 'old A', 'b-delete': 'old B', 'z-crash': 'old Z' });
  await manager.cleanup();
  crashDuringWriteback(repo, dataDir);
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const [moduleUrl, dataDir] = process.argv.slice(1);
    const write = fs.writeFileSync;
    fs.writeFileSync = function(file, data, ...args) {
      if (typeof file === 'number' && typeof data === 'string' &&
        data.includes('"state": "recovering"') && data.includes('"recoveryState": "restored"')) {
        write(file, data.slice(0, 25), ...args);
        process.exit(87);
      }
      return write(file, data, ...args);
    };
    syncBuiltinESMExports();
    const { cleanupOrphanSwarmWorktrees } = await import(moduleUrl);
    cleanupOrphanSwarmWorktrees(dataDir);
    process.exit(89);
  `;
  const moduleUrl = new URL('../src/workflows/swarm-worktree.mjs', import.meta.url).href;
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', script, moduleUrl, dataDir],
    { windowsHide: true, stdio: 'pipe' }), { status: 87 });
  const runDir = join(dataDir, 'swarm-worktrees/crash');
  assert.ok((await readdir(runDir)).some(name => name.startsWith('transaction-')));
  const journal = join(runDir, 'writeback-transaction.json');
  const transaction = JSON.parse(await readFile(journal, 'utf8'));
  assert.equal(transaction.recovery.state, 'recovering');
  assert.equal(transaction.entries.find(entry => entry.path === 'z-crash').state, 'applying');
  assert.equal(await readFile(join(repo, 'z-crash'), 'utf8'), 'old Z');
  await put(repo, 'z-crash', 'new Z');
  const recovery = cleanupOrphanSwarmWorktrees(dataDir);
  assert.equal(recovery.preservedTransactions[0].preservedDir, runDir);
  assert.equal(JSON.parse(await readFile(journal, 'utf8')).recovery.state, 'manual');
  assert.equal(await readFile(join(repo, 'z-crash'), 'utf8'), 'new Z');
});

for (const alias of ['extended prefix', '8.3 short name']) {
  test('Windows data directory accepts ' + alias + ' for setup, write-back and recovery', { skip: process.platform !== 'win32' }, async t => {
    const { repo, root } = await fixture(t, { base: 'old' });
    const longPath = join(root, 'Long data directory');
    await mkdir(longPath);
    const dataDir = alias === 'extended prefix' ? toNamespacedPath(longPath) : execFileSync('cmd.exe', [
      '/d', '/c', 'for %I in ("%STARPORT_SWARM_SHORT_PATH%") do @echo %~sI'
    ], {
      windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, STARPORT_SWARM_SHORT_PATH: longPath }
    }).trim();
    if (alias === '8.3 short name' && !/~\d+$/.test(dataDir)) {
      t.skip('NTFS did not return a short name for the data directory');
      return;
    }
    const manager = new SwarmWorkspaceManager({
      workflows: { dataDir, store: {} }, chat: { workspace: repo }, runId: 'alias-test'
    });
    const init = await manager.init();
    assert.equal(init.mode, 'worktree', JSON.stringify(init));
    const wt = await worker(manager);
    await put(wt, 'base', 'new');
    await stage(manager);
    assert.equal((await manager.writeBackToLive()).committed, true);
    assert.equal(await readFile(join(repo, 'base'), 'utf8'), 'new');
    assert.deepEqual(cleanupOrphanSwarmWorktrees(dataDir).retainedWorktrees, []);
    await absent(manager.tempRoot);
  });
}
