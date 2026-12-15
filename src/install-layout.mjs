import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import semver from 'semver';

export const appRoot = resolve(import.meta.dirname, '..');

export function installedRelease(root = appRoot) {
  try {
    const release = JSON.parse(readFileSync(join(root, 'starport-release.json'), 'utf8'));
    if (release.app === 'StarPort' && semver.valid(release.version) &&
      Number.isSafeInteger(release.schema) && release.schema > 0) return release;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
  throw Error('Invalid Starport release manifest');
}

export function dataDirectory(root = appRoot, {
  env = process.env, platform = process.platform, home = homedir(), release = installedRelease(root)
} = {}) {
  if (env.HARNESS_HUB_DATA) return resolve(env.HARNESS_HUB_DATA);
  if (!release) return join(root, '.data');
  switch (platform) {
    case 'win32': return resolve(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'StarPort');
    case 'darwin': return join(home, 'Library', 'Application Support', 'StarPort');
    default: return resolve(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'starport');
  }
}

export function needsVersionRestart(running, release) {
  if (!release) return false;
  if (!semver.valid(running)) throw Error('The running Starport release has an invalid version.');
  if (semver.gt(running, release.version)) throw Error('A newer Starport release is already running.');
  return semver.gt(release.version, running);
}
