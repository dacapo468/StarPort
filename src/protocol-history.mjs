import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { finishRead, historyDate } from './antigravity-history.mjs';
import { customAcpEntry } from './custom-acp.mjs';
import { isCustomAcpProviderId } from './provider-ids.mjs';
import { redact, startProcess, stopProcess } from './process.mjs';

const PAGE = 30;
const CATALOG_LIMIT = 600;
const LOG_LIMIT = 32 * 1024 * 1024;
const WIRE_LIMIT = 12 * 1024 * 1024;
const FRAME_LIMIT = 1024 * 1024;
const TIMEOUT = 15000;
const SOURCE_ID = /^protocol-[0-9a-f]{64}$/;
const EPOCH = new Date(0).toISOString();
const META_LIMIT = 256 * 1024;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const idFor = (provider, id) => `protocol-${createHash('sha256').update(`${provider}\0${id}`).digest('hex')}`;
const validString = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
const empty = () => ({ data: [], nextCursor: null });
const excluded = (row, exclude) => exclude.has(row.nativeId) || exclude.has(row.source.id);

function validateCursor(cursor) {
  if (cursor != null && (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,6})$/.test(cursor))) throw new Error('搜索条件无效');
}

function clean(value) {
  if (typeof value !== 'string') return '';
  return redact(value
    .replace(/<(system-reminder|teammate-message|task-notification|thinking|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[已隐藏凭据]')
    .replace(/\b(?:gh[pousr]_[\w]{16,}|github_pat_[\w]{16,}|AKIA[A-Z0-9]{16}|AIza[\w-]{35})\b/gi, '[已隐藏凭据]')
    .replace(/(\b[\w-]{0,64}(?:api[_-]?key|token|secret|password|authorization|cookie)["']?[ \t]*[:=][ \t]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|Bearer[ \t]+[^\s,;]+|[^\s,;]+)/gi, '$1[已隐藏]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s\/@]+:[^\s\/@]+@/gi, '$1[已隐藏凭据]@')).trim();
}

function date(value, fallback) {
  return typeof value === 'number' && Math.abs(value) > 8.64e15 ? fallback : historyDate(value, fallback);
}

function pageOf(rows, { cursor = null, search = '', exclude = new Set(), archived = false }) {
  validateCursor(cursor);
  const offset = Number(cursor ?? 0), keyword = search.trim().toLocaleLowerCase();
  const matches = rows.filter(row => !excluded(row, exclude) && (!archived || row.archived) && (!keyword ||
    row.source.title.toLocaleLowerCase().includes(keyword) || row.source.workspace.toLocaleLowerCase().includes(keyword)));
  return { rows: matches.slice(offset, offset + PAGE), nextCursor: offset + PAGE < matches.length ? String(offset + PAGE) : null };
}

function message(provider, role, content, created) {
  return { role, content, created, status: 'complete', details: { source: { provider } } };
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function fileInfo(path, limit) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !samePath(await realpath(path), path)) throw new Error('本机对话记录不是可读取的普通文件');
  if (stat.size > BigInt(limit)) throw new Error('本机对话记录过大，无法导入');
  return stat;
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) => sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

async function readFile(path, limit) {
  const before = await fileInfo(path, limit);
  const file = await open(path, OPEN_FLAGS);
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || !unchanged(before, stat) || !unchanged(stat, await fileInfo(path, limit))) {
      throw new Error('本机对话记录正在变化，请刷新列表');
    }
    const buffer = Buffer.alloc(Number(stat.size));
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position, position);
      if (!bytesRead) throw new Error('本机对话记录正在变化，请刷新列表');
      position += bytesRead;
    }
    if (!unchanged(stat, await file.stat({ bigint: true }))) throw new Error('本机对话记录正在变化，请刷新列表');
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

async function dirs(path, pattern) {
  try {
    if (!(await lstat(path)).isDirectory() || !samePath(await realpath(path), path)) return [];
    return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory() && pattern.test(entry.name))
      .map(entry => entry.name).sort().reverse();
  } catch {
    return [];
  }
}

async function* miniMaxDirectories(path, depth = 0) {
  const shapes = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/, /^\d{2}-\d{2}-\d{2}-\d{3}-session_[\w-]{1,180}$/];
  for (const entry of await dirs(path, shapes[depth])) {
    const child = join(path, entry);
    if (depth === 3) yield child;
    else yield* miniMaxDirectories(child, depth + 1);
  }
}

async function listManifest(home, dir) {
  try {
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), META_LIMIT));
    const nativeId = manifest?.sessionId;
    if (manifest?.schemaVersion !== 1 || manifest.layout !== 'v2-final-dated-session' || !validString(nativeId, 200)) return null;
    if (!dir.endsWith(`-session_${Buffer.from(nativeId).toString('base64url').slice(0, 180)}`)) return null;
    const path = join(dir, 'messages.jsonl'), stat = await fileInfo(path, LOG_LIMIT);
    return stat.size > 0n ? { home, path, nativeId, manifest, stat } : null;
  } catch {
    return null;
  }
}

async function hasWal(path) {
  try {
    const stat = await lstat(`${path}-wal`);
    return !stat.isFile() || stat.nlink !== 1 || stat.size !== 0;
  } catch (error) {
    return error.code !== 'ENOENT';
  }
}

async function miniMaxIndex(home, files) {
  if (!files.length) return null;
  const path = join(home, 'v2', 'sqlite', 'runtime-state.sqlite');
  let db;
  try {
    const stat = await fileInfo(path, 256 * 1024 * 1024);
    // Immutable SQLite can omit live WAL pages. Only trust its metadata after checkpointing.
    if (await hasWal(path)) return null;
    const url = pathToFileURL(path);
    url.searchParams.set('immutable', '1');
    db = new DatabaseSync(url.href, { readOnly: true });
    db.exec('PRAGMA trusted_schema=OFF');
    const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='local_runtime_sessions'").get();
    if (!/^CREATE TABLE\b/i.test(schema?.sql ?? '')) return null;
    const statement = db.prepare(`SELECT session_kind kind, visibility, parent_session_id parent, origin_cron_id cron,
      substr(purpose, 1, 128) purpose, substr(agent_name, 1, 128) agent, archived, substr(title, 1, 300) title,
      substr(workspace_dir, 1, 4000) cwd, created_at_ms created, updated_at_ms updated
      FROM local_runtime_sessions WHERE session_id=?`);
    const metadata = new Map(files.map(file => [file.nativeId, statement.get(file.nativeId)]));
    return !await hasWal(path) && unchanged(stat, await fileInfo(path, 256 * 1024 * 1024)) ? metadata : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function miniMaxMain(meta) {
  return meta?.kind === 'conversation' && meta.visibility === 'visible' && !meta.parent && !meta.cron &&
    !/^(?:local-task:|local-background-task:|team-plan:|bunny-assignment:)/i.test(meta.purpose?.trim() ?? '') &&
    !/^(?:explore|worker|verifier)$/i.test(meta.agent?.trim() ?? '');
}

function miniMaxSource(file, meta = {}) {
  const fallback = date(Number(file.stat.mtimeMs), EPOCH);
  const created = date(meta.created ?? file.manifest.createdAtMs, fallback);
  return { id: idFor('mcode', file.nativeId), title: clean(meta.title).slice(0, 300) || 'MiniMax Code 对话',
    workspace: clean(meta.cwd).slice(0, 4000), created, updated: date(meta.updated ?? file.manifest.updatedAtMs, fallback) };
}

async function readMiniMax(file, known, preview) {
  const text = await readFile(file.path, LOG_LIMIT), messages = [], seen = new Set();
  let partial = false;
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start), line = text.slice(start, end < 0 ? text.length : end).trim();
    start = end < 0 ? text.length : end + 1;
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); }
    catch {
      if (end >= 0 || !preview) throw new Error('MiniMax Code 对话记录尚不完整或格式无法识别');
      partial = true;
      break;
    }
    const record = row?.message;
    if (typeof row?.message_id !== 'string' || seen.has(row.message_id) || !['user', 'assistant'].includes(record?.role)) continue;
    seen.add(row.message_id);
    if (row.history_artifact || row.hidden || row.parentAgentId || record.hidden || record.isSynthetic || record.isMeta ||
        record.archonCompaction || record.parentAgentId || record.subagentId || record.visibility === 'hidden') continue;
    const value = typeof record.content === 'string' ? record.content : (Array.isArray(record.content) ? record.content : [])
      .filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('');
    const content = clean(value);
    if (content) messages.push(message('mcode', record.role, content, date(record.timestamp, known.created)));
  }
  if (!messages.some(row => row.role === 'user')) throw new Error('这段 MiniMax Code 对话没有可导入的用户消息');
  const result = finishRead(known, messages, preview);
  if (partial) result.partial = true;
  return result;
}

function miniMaxHomes(registry, root, override) {
  if (override) return (Array.isArray(override) ? override : [override]).map(path => resolve(path));
  const runtime = registry?.resolve('mcode', root), env = { ...process.env, ...runtime?.env };
  const home = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
  if (home) return [resolve(home)];
  const profile = env.MINIMAX_PROFILE;
  if (profile && profile !== 'default' && /^[a-z0-9_-]{1,48}$/i.test(profile)) return [join(homedir(), `.minimax-${profile}`)];
  return [join(homedir(), '.minimax')];
}

async function miniMaxFiles(homes) {
  const files = new Map(), trusted = new Map(), ambiguous = new Set();
  for (const home of homes) {
    const candidates = [];
    let inspected = 0;
    for await (const dir of miniMaxDirectories(join(home, 'v2', 'sessions'))) {
      if (++inspected > 2 * CATALOG_LIMIT) break;
      const file = await listManifest(home, dir);
      if (file) candidates.push(file);
    }
    const index = await miniMaxIndex(home, candidates);
    for (const file of candidates) {
      const id = idFor('mcode', file.nativeId);
      if (files.has(id)) ambiguous.add(id);
      files.set(id, file);
      const meta = index?.get(file.nativeId);
      if (miniMaxMain(meta)) trusted.set(id, { ...file, source: miniMaxSource(file, meta), archived: !!meta.archived });
    }
  }
  for (const id of ambiguous) { files.delete(id); trusted.delete(id); }
  return { files, trusted };
}

// This transport keeps both per-frame and total input bounds before JSON decoding.
// Reusing the general conversation RPC would allow unbounded line buffering.
async function withAcp(runtime, cwd, timeoutMs, work) {
  const args = [...(runtime.prefixArgs ?? []), ...(runtime.acpArgs ?? ['acp'])];
  const child = startProcess(runtime.command, args, { cwd, env: runtime.env });
  let pending, failure, nextId = 1, bytes = 0, frameBytes = 0, parts = [], updates = 0;
  const fail = error => {
    failure ??= error;
    pending?.reject(failure);
    pending = null;
  };
  const timer = setTimeout(() => fail(new Error('ACP 历史请求超时')), timeoutMs);
  const send = payload => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
  const disconnect = () => fail(new Error('ACP 历史连接已关闭'));
  child.on('error', disconnect);
  child.on('close', disconnect);
  child.stdin.on('error', disconnect);
  child.stdout.on('error', disconnect);
  child.stdout.on('end', disconnect);
  child.stderr.resume();
  function dispatch(buffer) {
    const line = buffer.toString('utf8').trim();
    if (!line) return;
    const frame = JSON.parse(line);
    if (frame?.jsonrpc !== '2.0') throw new Error('ACP 历史响应格式无效');
    if (typeof frame.method === 'string') {
      if (typeof frame.id === 'number' || validString(frame.id, 200)) {
        send(frame.method === 'session/request_permission'
          ? { id: frame.id, result: { outcome: { outcome: 'cancelled' } } }
          : { id: frame.id, error: { code: -32601, message: 'Unsupported by history import' } });
      } else if (!Object.hasOwn(frame, 'id') && pending?.onUpdate && frame.method === 'session/update') {
        if (++updates > 15000) throw new Error('ACP 历史更新数量超过限制');
        pending.onUpdate(frame.params);
      }
      return;
    }
    if (!pending || frame.id !== pending.id) return;
    const request = pending;
    pending = null;
    if (frame.error || !Object.hasOwn(frame, 'result')) {
      request.reject(Object.assign(new Error('ACP 工具未能提供对话历史'), { rpcCode: frame.error?.code }));
    } else request.resolve(frame.result);
  }
  child.stdout.on('data', chunk => {
    if (failure) return;
    if ((bytes += chunk.length) > WIRE_LIMIT) return fail(new Error('ACP 历史返回量超过限制'));
    try {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start), part = chunk.subarray(start, end < 0 ? chunk.length : end);
        frameBytes += part.length;
        if (frameBytes > FRAME_LIMIT) throw new Error('ACP 历史单条响应超过限制');
        parts.push(part);
        if (end < 0) break;
        dispatch(Buffer.concat(parts, frameBytes));
        parts = [];
        frameBytes = 0;
        start = end + 1;
      }
    } catch (error) {
      fail(error instanceof SyntaxError ? new Error('ACP 历史响应无法解析') : error);
    }
  });
  const request = (method, params, onUpdate) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    const id = nextId++;
    pending = { id, resolve, reject, onUpdate };
    try { send({ id, method, params }); } catch { disconnect(); }
  });
  try {
    const hello = await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'starport', version: '1.0.0' } });
    if (hello?.protocolVersion !== 1) throw new Error('此工具未提供 ACP v1 历史回放');
    const capabilities = hello.agentCapabilities;
    if (capabilities?.loadSession !== true || !capabilities.sessionCapabilities?.list) return null;
    return await work(request);
  } finally {
    clearTimeout(timer);
    await stopProcess(child);
  }
}

function acpRow(provider, row) {
  if (!validString(row?.sessionId, 200) || !validString(row.cwd, 4000) || !isAbsolute(row.cwd) ||
      row.parentSessionId || row.isSubagent || row.visibility === 'hidden') return null;
  const updated = date(row.updatedAt, EPOCH);
  return { nativeId: row.sessionId, cwd: row.cwd, archived: row.archived === true,
    source: { id: idFor(provider, row.sessionId), title: clean(row.title).slice(0, 300) || 'ACP 对话',
      workspace: clean(row.cwd).slice(0, 4000), created: date(row.createdAt, updated), updated } };
}

async function listAcp(provider, request) {
  const rows = new Map(), seen = new Set(), ambiguous = new Set();
  let cursor;
  for (let page = 0; page < 12; page++) {
    let result;
    try { result = await request('session/list', cursor === undefined ? {} : { cursor }); }
    catch (error) { if (error.rpcCode === -32601) return []; throw error; }
    if (!Array.isArray(result?.sessions)) throw new Error('ACP 工具返回了无效的对话列表');
    for (const item of result.sessions) {
      const row = acpRow(provider, item);
      if (!row) continue;
      const id = row.source.id;
      if (rows.has(id) && rows.get(id).cwd !== row.cwd) ambiguous.add(id);
      if (rows.size < CATALOG_LIMIT && !rows.has(id)) rows.set(id, row);
    }
    cursor = result.nextCursor;
    if (!validString(cursor, 3000) || rows.size >= CATALOG_LIMIT) break;
    if (seen.has(cursor)) throw new Error('ACP 对话列表分页重复');
    seen.add(cursor);
  }
  return [...rows.values()].filter(row => !ambiguous.has(row.source.id)).sort((a, b) =>
    b.source.updated.localeCompare(a.source.updated) || a.source.id.localeCompare(b.source.id));
}

function replayAcp(provider, row, request, preview) {
  const captured = [];
  let bytes = 0;
  return request('session/load', { sessionId: row.nativeId, cwd: row.cwd, mcpServers: [] }, params => {
    const update = params?.update;
    if (params?.sessionId !== row.nativeId || params.agentId || params.parentSessionId || !update || update.agentId ||
        update.parentToolCallId || update.parentSessionId || update.isSubagent || update.content?.type !== 'text') return;
    const role = { user_message_chunk: 'user', agent_message_chunk: 'assistant' }[update.sessionUpdate];
    if (typeof role !== 'string' || typeof update.content.text !== 'string') return;
    if ((bytes += Buffer.byteLength(update.content.text)) > 6 * 1024 * 1024) throw new Error('ACP 对话正文超过限制');
    const last = captured.at(-1), key = update.messageId;
    if (last?.role === role && (last.key === key || key === undefined && last.key === undefined)) last.parts.push(update.content.text);
    else captured.push({ role, key, parts: [update.content.text] });
  }).then(() => {
    const messages = captured.map(entry => message(provider, entry.role, clean(entry.parts.join('')), row.source.created))
      .filter(entry => entry.content);
    if (!messages.some(entry => entry.role === 'user')) throw new Error('ACP 未回放可导入的用户消息');
    return finishRead(row.source, messages, preview);
  });
}

function acpAdapter(provider, configuration, cwd, timeoutMs) {
  let catalog, loading;
  const known = new Map();
  function fingerprint(runtime) {
    return createHash('sha256').update(JSON.stringify([runtime.command, runtime.prefixArgs, runtime.acpArgs, runtime.env])).digest('hex');
  }
  async function list(options = {}) {
    validateCursor(options.cursor);
    const runtime = configuration();
    if (!runtime?.command) return empty();
    const key = fingerprint(runtime);
    if (catalog?.key !== key || Date.now() - catalog.at > 15000) {
      if (loading?.key !== key) {
        const promise = withAcp(runtime, cwd, timeoutMs, request => listAcp(provider, request));
        loading = { key, promise };
      }
      const request = loading;
      try {
        const rows = await request.promise ?? [];
        if (loading === request) {
          catalog = { key, rows, at: Date.now() };
          const current = new Map(rows.map(row => [row.source.id, row.cwd]));
          for (const [id, entry] of known) if (entry.key !== key || current.get(id) !== entry.row.cwd) known.delete(id);
        }
      } finally {
        if (loading === request) loading = null;
      }
    }
    if (catalog?.key !== key) throw new Error('ACP 工具配置已变动，请刷新对话列表');
    const { rows, nextCursor } = pageOf(catalog.rows, options);
    for (const row of rows) {
      known.delete(row.source.id);
      known.set(row.source.id, { row, key, at: Date.now() });
    }
    for (const [id, item] of known) if (known.size > CATALOG_LIMIT || Date.now() - item.at > 15 * 60 * 1000) known.delete(id);
    return { data: rows.map(row => row.source), nextCursor };
  }
  function listed(id, exclude) {
    if (typeof id !== 'string' || !SOURCE_ID.test(id)) throw new Error('对话标识无效');
    const selection = known.get(id);
    if (!selection || Date.now() - selection.at > 15 * 60 * 1000 || excluded(selection.row, exclude)) {
      throw new Error('请从此 ACP 工具的对话列表选择一段对话');
    }
    const runtime = configuration();
    if (!runtime?.command || fingerprint(runtime) !== selection.key) throw new Error('ACP 工具配置已变动，请刷新对话列表');
    return { ...selection, runtime };
  }
  return {
    list, listed,
    async read(id, { preview = false, exclude = new Set() } = {}) {
      const { row, runtime } = listed(id, exclude);
      const result = await withAcp(runtime, cwd, timeoutMs, request => replayAcp(provider, row, request, preview));
      if (!result) throw new Error('此 ACP 工具不支持历史回放');
      return result;
    },
  };
}

export function protocolHistory({ store, registry, root = process.cwd(), mcodeHome, timeoutMs = TIMEOUT } = {}) {
  const acpRoot = resolve(root), adapters = new Map();
  const optionsFor = (provider, options) => ({ ...options, exclude: new Set([
    ...(options.exclude ?? []), ...(store?.nativeSessionIds?.(provider) ?? []),
  ]) });
  function setup(provider) {
    const configuration = () => provider === 'mcode' || store && customAcpEntry(store, provider)
      ? registry?.resolve(provider, acpRoot) : null;
    return acpAdapter(provider, configuration, acpRoot, timeoutMs);
  }
  const miniMaxAcp = setup('mcode');
  const local = () => miniMaxFiles(miniMaxHomes(registry, acpRoot, mcodeHome));
  return {
    mcode: {
      async list(options = {}) {
        validateCursor(options.cursor);
        options = optionsFor('mcode', options);
        const { trusted } = await local();
        if (!trusted.size) return miniMaxAcp.list(options);
        const selected = pageOf([...trusted.values()].sort((a, b) => b.source.updated.localeCompare(a.source.updated)), options);
        return { data: selected.rows.map(row => row.source), nextCursor: selected.nextCursor };
      },
      async read(id, options = {}) {
        if (typeof id !== 'string' || !SOURCE_ID.test(id)) throw new Error('对话标识无效');
        const { preview = false, exclude } = optionsFor('mcode', options);
        const { trusted, files } = await local(), verified = trusted.get(id);
        if (verified) {
          if (excluded(verified, exclude)) throw new Error('这段 MiniMax Code 对话已由星港管理');
          return readMiniMax(verified, verified.source, preview);
        }
        const { row } = miniMaxAcp.listed(id, exclude);
        const file = files.get(id);
        if (file && file.nativeId === row.nativeId) return readMiniMax(file, row.source, preview);
        return miniMaxAcp.read(id, { preview, exclude });
      },
    },
    custom(provider) {
      if (!isCustomAcpProviderId(provider)) return { list: async () => empty(), read: async () => { throw new Error('自定义 ACP 工具不存在'); } };
      if (!adapters.has(provider)) {
        const { list, read } = setup(provider);
        adapters.set(provider, {
          list: (options = {}) => list(optionsFor(provider, options)),
          read: (id, options = {}) => read(id, optionsFor(provider, options)),
        });
      }
      return adapters.get(provider);
    },
  };
}
