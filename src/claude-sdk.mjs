import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join, dirname, delimiter } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { appRoot, dataDirectory, installedRelease } from './install-layout.mjs';

const exec = promisify(execFile);
const name = '@anthropic-ai/claude-agent-sdk';
const installs = new Map();

async function importPinned(directory, version) {
  const sdk = join(directory, 'node_modules', name);
  const manifest = JSON.parse(await readFile(join(sdk, 'package.json'), 'utf8'));
  if (manifest.version !== version) throw Error('Unexpected Claude Agent SDK version');
  return import(pathToFileURL(join(sdk, 'sdk.mjs')).href);
}

export async function loadClaudeSdk({ root = appRoot, data = dataDirectory(root), install = true,
  progress = () => {}, run = exec } = {}) {
  const release = installedRelease(root);
  if (!release) return import('@anthropic-ai/claude-agent-sdk');
  const version = release.claudeSdk;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid Claude Agent SDK release version');
  const parent = join(data, 'runtime', 'claude-sdk');
  const destination = join(parent, version);
  try { return await importPinned(destination, version); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!install) throw Object.assign(Error('Claude Agent SDK setup is required. Start a Claude conversation to install it.'), { code: 'CLAUDE_SDK_REQUIRED' });
  progress('Installing Claude Agent SDK. First use requires access to the npm registry… / 正在安装 Claude Agent SDK，首次使用需要连接 npm 源。');
  if (!installs.has(destination)) {
    const task = (async () => {
      await mkdir(parent, { recursive: true });
      const stage = await mkdtemp(join(parent, 'install-'));
      try {
        const npm = join(root, 'runtime', 'npm', 'bin', 'npm-cli.js');
        await run(process.execPath, [npm, 'install', '--prefix', stage, '--cache', join(parent, 'npm-cache'),
          '--no-audit', '--no-fund', '--ignore-scripts', '--fetch-retries=0', '--fetch-timeout=45000',
          '--save-exact', `${name}@${version}`], {
          cwd: stage, timeout: 300000, windowsHide: true,
          env: { ...process.env, PATH: dirname(process.execPath) + delimiter + (process.env.PATH || '') },
        });
        const pinned = JSON.parse(await readFile(join(stage, 'node_modules', name, 'package.json'), 'utf8'));
        if (pinned.version !== version) throw Error('Unexpected Claude Agent SDK version');
        try { await rename(stage, destination); }
        catch (error) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error; }
        return await importPinned(destination, version);
      } catch (error) {
        const code = error.stderr?.match(/npm error code ([\w-]+)/)?.[1] || error.code || 'INSTALL_FAILED';
        throw Object.assign(Error(`Claude Agent SDK setup failed (${code}). Check your network or npm registry, then retry Claude. / Claude Agent SDK 安装失败，请检查网络或 npm 源，然后重试 Claude。`),
          { code: 'CLAUDE_SDK_INSTALL_FAILED', cause: error });
      } finally { await rm(stage, { recursive: true, force: true }); }
    })();
    installs.set(destination, task);
    task.finally(() => installs.delete(destination)).catch(() => {});
  }
  const sdk = await installs.get(destination);
  progress('Claude Agent SDK is ready. / Claude Agent SDK 已就绪。');
  return sdk;
}
