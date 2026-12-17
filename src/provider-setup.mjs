import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { WindowsProviderPath } from './windows-provider-path.mjs';
import { PROVIDER_IDS } from './provider-ids.mjs';

const failure = (message, status = 400) => Object.assign(new Error(message), { status });

// Finder-launched apps do not inherit the usual Homebrew and user CLI directories.
export class SetupProviderPath extends WindowsProviderPath {
  current() {
    const path = super.current();
    if (process.platform !== 'darwin') return path;
    return [...new Set([...path.split(delimiter).filter(Boolean), join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])].join(delimiter);
  }
}

export function createProviderSetup({ registry, recipes, platform = process.platform }) {
  const checks = new Map();

  function providerId(body, fields) {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== fields.length || !fields.every(key=>Object.hasOwn(body,key)) ||
        typeof body.id !== 'string') throw failure('接入请求参数无效');
    const { id } = body;
    if (!PROVIDER_IDS.includes(id) || !Object.hasOwn(recipes, id)) throw failure('未知的内置工具');
    return id;
  }

  async function check(id) {
    if (!checks.has(id)) {
      const pending = (async () => {
        await registry.searchPath?.refresh(true);
        const config = JSON.stringify(registry.configuration(id));
        const snapshot = await registry.snapshot(id, undefined, { allowUnreachable: true });
        const checkFingerprint = () => {
          if (config !== JSON.stringify(registry.configuration(id)) || snapshot.fingerprint !== registry.identity(id))
            throw failure('工具设置已变化，请重新检测。', 409);
        };
        checkFingerprint();
        registry.invalidate(id);
        const provider = await registry.probe(id, true, snapshot);
        checkFingerprint();
        const saved = registry.configuration(id);
        const paths = registry.setupPaths?.(id,snapshot.runtime);
        // Only the local setup dialog receives alternate paths.
        return {...provider, ...(paths ? {paths} : {}),
          ...(provider.status === 'missing' && saved?.command ? {missingCommand:saved.command} : {})};
      })().finally(() => checks.delete(id));
      checks.set(id, pending);
    }
    return checks.get(id);
  }

  return {
    info(local = true) { return { platform, recipes, local }; },
    async check(body) { return check(providerId(body,['id'])); },
    async path(body) {
      const id = providerId(body,['id','command','prefixArgs']);
      const {command,prefixArgs} = body;
      if (typeof command !== 'string' || command.length > 2000 || !Array.isArray(prefixArgs) ||
          prefixArgs.some(arg=>typeof arg !== 'string' || arg.length > 2000)) throw failure('程序路径或前置参数无效');
      if(checks.has(id))throw failure('正在检测工具，请稍后重试。',409);
      registry.configure(id,{command,prefixArgs:command?prefixArgs:[]});
      return check(id);
    }
  };
}
