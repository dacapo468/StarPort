// Reads the public ACP agent registry (agentclientprotocol.com) and turns its entries into
// ready-to-save custom ACP CLI settings. The registry is untrusted input: every field is
// validated, and binaries are never downloaded — binary-only agents must already be on PATH.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const TTL = 6 * 3600 * 1000;
const MAX_BYTES = 2 * 1024 * 1024;

// Registry IDs StarPort already ships as built-in providers (or retired on purpose).
const BUILTIN = Object.freeze({
  'antigravity-acp': 'antigravity', 'claude-acp': 'claude', 'codex-acp': 'codex', 'codebuddy-code': 'codebuddy',
  'github-copilot-cli': 'copilot', 'grok-build': 'grok', kimi: 'kimi', 'kimi-code': 'kimi', 'minimax-code': 'mcode',
  opencode: 'opencode', 'opencode-v2': 'opencode', qoder: 'qoder', 'qwen-code': 'qwen',
  // Cursor CLI was retired from StarPort; its successor is the built-in Grok provider.
  cursor: 'grok'
});

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const NPM_SPEC = /^(?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*(?:@[\w.+-]+)?$/i;
const PY_SPEC = /^[A-Za-z0-9][\w.-]*(?:(?:==|>=|<=|~=|@)[\w.+-]+)?$/;
const text = (value, max) => typeof value === 'string' ? value.replace(/[\0\r\n]+/g, ' ').trim().slice(0, max) : '';
const url = value => {
  try { const parsed = new URL(value); return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : ''; }
  catch { return ''; }
};
const args = value => Array.isArray(value) && value.length <= 32 &&
  value.every(arg => typeof arg === 'string' && arg.length <= 500 && !arg.includes('\0')) ? [...value] : null;
function env(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 32 || entries.some(([key, val]) => !ENV_KEY.test(key) || typeof val !== 'string' || val.length > 2000 || val.includes('\0'))) return null;
  return Object.fromEntries(entries);
}

export function platformKey(platform = process.platform, arch = process.arch) {
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform];
  const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch];
  return os && cpu ? os + '-' + cpu : null;
}

// One launch plan per entry, preferring npx > uvx > an already-installed binary.
function plan(distribution, onPath, platform) {
  if (!distribution || typeof distribution !== 'object') return null;
  const { npx, uvx, binary } = distribution;
  const packaged = (spec, kind, pattern, launcher) => {
    const extra = args(spec.args ?? []), vars = env(spec.env);
    if (typeof spec.package !== 'string' || !pattern.test(spec.package) || !extra || !vars) return null;
    const command = onPath(launcher);
    // The package goes in prefixArgs so the version probe runs `npx -y pkg --version`.
    return { kind, package: spec.package, command: launcher, prefixArgs: [...(kind === 'npx' ? ['-y'] : []), spec.package], args: extra, env: vars,
      ready: !!command, needs: command ? '' : kind === 'npx' ? 'node' : 'uv' };
  };
  const candidates = [];
  if (npx && typeof npx === 'object') candidates.push(packaged(npx, 'npx', NPM_SPEC, 'npx'));
  if (uvx && typeof uvx === 'object') candidates.push(packaged(uvx, 'uvx', PY_SPEC, 'uvx'));
  const target = binary && typeof binary === 'object' && platform ? binary[platform] : null;
  if (target && typeof target === 'object' && typeof target.cmd === 'string') {
    const name = basename(target.cmd.replaceAll('\\', '/')).replace(/\.(exe|cmd|bat)$/i, '');
    const extra = args(target.args ?? []), vars = env(target.env);
    if (/^[\w.+-]{1,100}$/.test(name) && extra && vars) {
      const command = onPath(name);
      candidates.push({ kind: 'binary', command: command || name, prefixArgs: [], args: extra, env: vars, ready: !!command, needs: command ? '' : 'install', binaryName: name });
    }
  }
  const valid = candidates.filter(Boolean);
  return valid.find(item => item.ready) || valid[0] || null;
}

export function normalizeRegistry(raw, { onPath = () => null, platform = platformKey(), added = new Map() } = {}) {
  if (!raw || !Array.isArray(raw.agents)) throw Object.assign(new Error('ACP 注册表格式无效'), { status: 502 });
  const agents = [];
  for (const agent of raw.agents.slice(0, 500)) {
    if (!agent || typeof agent !== 'object' || !ID.test(agent.id) || BUILTIN[agent.id]) continue;
    const name = text(agent.name, 60);
    const launch = plan(agent.distribution, onPath, platform);
    if (!name || !launch) continue;
    agents.push({
      id: agent.id, name, description: text(agent.description, 300), version: text(agent.version, 40),
      website: url(agent.website) || url(agent.repository), license: text(agent.license, 60),
      kind: launch.kind, ready: launch.ready, needs: launch.needs, binaryName: launch.binaryName || '',
      addedAs: added.get(agent.id) || null
    });
  }
  return agents.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

// Settings for saveCustomAcp(); built server-side so the client can never choose the command.
export function customAcpFromRegistry(raw, id, { onPath = () => null, platform = platformKey() } = {}) {
  const agent = Array.isArray(raw?.agents) ? raw.agents.find(item => item?.id === id) : null;
  if (!agent || !ID.test(id) || BUILTIN[id]) throw Object.assign(new Error('注册表里没有这个工具'), { status: 404 });
  const launch = plan(agent.distribution, onPath, platform);
  if (!launch) throw Object.assign(new Error('这个工具不支持当前系统'), { status: 400 });
  if (!launch.ready) throw Object.assign(new Error(
    launch.needs === 'node' ? '需要先安装 Node.js（提供 npx）' :
    launch.needs === 'uv' ? '需要先安装 uv（提供 uvx）' : '请先按官网说明安装 ' + launch.binaryName + '，再回来添加'), { status: 409 });
  const version = text(agent.version, 40);
  return {
    name: text(agent.name, 60), command: launch.kind === 'binary' ? onPath(launch.binaryName) : launch.command,
    prefixArgs: launch.prefixArgs, args: launch.args, env: launch.env, registryId: id,
    source: url(agent.website) || url(agent.repository),
    notes: text(('来自 ACP 注册表' + (version ? ' · v' + version : '') + '。' + text(agent.description, 300)), 400)
  };
}

export class AcpRegistry {
  constructor(dataDir, { fetchImpl = globalThis.fetch, now = Date.now, url: source = ACP_REGISTRY_URL } = {}) {
    this.file = join(dataDir, 'acp-registry.json');
    this.fetch = fetchImpl; this.now = now; this.url = source;
    this.memory = null; this.pending = null;
  }
  cached() {
    if (this.memory) return this.memory;
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      if (saved && typeof saved.fetchedAt === 'number' && Array.isArray(saved.data?.agents)) this.memory = saved;
    } catch {}
    return this.memory;
  }
  async load(refresh = false) {
    const cached = this.cached();
    if (cached && !refresh && this.now() - cached.fetchedAt < TTL) return { ...cached, stale: false };
    this.pending ||= this.download().finally(() => { this.pending = null; });
    try { return { ...(await this.pending), stale: false }; }
    catch (error) {
      if (cached) return { ...cached, stale: true, error: error.message };
      throw Object.assign(new Error('无法读取 ACP 注册表：' + error.message), { status: 502 });
    }
  }
  async download() {
    const response = await this.fetch(this.url, { signal: AbortSignal.timeout(12000), headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const body = await response.text();
    if (body.length > MAX_BYTES) throw new Error('注册表过大');
    const data = JSON.parse(body);
    if (!Array.isArray(data?.agents)) throw new Error('注册表格式无效');
    const saved = { fetchedAt: this.now(), data };
    this.memory = saved;
    try {
      if (!existsSync(dirname(this.file))) mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(saved));
    } catch {}
    return saved;
  }
}
