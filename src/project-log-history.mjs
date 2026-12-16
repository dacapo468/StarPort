import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { finishRead, historyDate } from './antigravity-history.mjs';

const PAGE_SIZE = 30;
const LOG_LIMIT = 32n * 1024n * 1024n;
const SUMMARY_LIMIT = 1024n * 1024n;
const NATIVE_ID = /^(?!(?:agent|hub)-)[\w-]{1,200}$/i;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const INTERNAL_TEXT = /<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr|command-name|command-message|command-args|teammate-message|task-notification|thinking|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

function sanitize(text) {
  // Structured credential fields never reach this path. Mask recognizable credentials
  // pasted into otherwise visible conversation text before deriving any preview or title.
  return text.replace(INTERNAL_TEXT, '')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[已隐藏凭据]')
    .replace(/(["']?\b(?:[\w-]{1,64}[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|secret[_-]?(?:access[_-]?)?key)["']?\s*[:=][ \t]*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;`"'}]+)/gi,
      (_, prefix, secret) => {
        const quote = secret[0] === '"' || secret[0] === "'" ? secret[0] : '';
        return prefix + quote + '[已隐藏]' + quote;
      })
    .replace(/\b(?:(?:sk|xai)-[\w-]{12,}|Bearer[ \t]+[\w.-]{12,}|gh[pousr]_[\w]{16,}|github_pat_[\w]{16,}|AKIA[A-Z0-9]{16}|AIza[\w-]{35})/gi, '[已隐藏凭据]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s\/@]+:[^\s\/@]+@/gi, '$1[已隐藏凭据]@').trim();
}

const clean = value => typeof value === 'string' ? sanitize(value) : '';
const roleIsVisible = role => role === 'user' || role === 'assistant';
const isSubagentKind = value => typeof value === 'string' && /^subagent(?:\b|_)/i.test(value);
const sameFile = (a, b) => a.ino === b.ino && a.dev === b.dev;
const fingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function date(value, fallback = null) {
  if (typeof value === 'number' && Math.abs(value) > 8.64e15) return fallback;
  return historyDate(value, fallback);
}

const latest = (current, candidate) => candidate && (!current || candidate > current) ? candidate : current;

async function directoryEntries(path) {
  try {
    if (!(await lstat(path)).isDirectory() || !samePath(await realpath(path), path)) return [];
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function checkedFile(path, limit) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !samePath(await realpath(path), path)) {
    throw new Error('本机对话记录不是可读取的普通文件');
  }
  if (stat.size > limit) throw new Error('本机对话记录过大，无法导入');
  return stat;
}

async function fileText(path, before, limit) {
  const handle = await open(path, OPEN_FLAGS);
  try {
    const opened = await handle.stat({ bigint: true });
    const current = await checkedFile(path, limit);
    if (!sameFile(before, opened) || !sameFile(opened, current) || !opened.isFile() || opened.nlink !== 1n) {
      throw new Error('本机对话记录已变动，请刷新列表');
    }
    if (opened.size > limit) throw new Error('本机对话记录过大，无法导入');
    // Read only the bytes present when opened, even if a live session keeps appending.
    const bytes = Buffer.alloc(Number(opened.size));
    let position = 0;
    while (position < bytes.length) {
      const { bytesRead } = await handle.read(bytes, position, bytes.length - position, position);
      if (!bytesRead) throw new Error('本机对话记录已变动，请刷新列表');
      position += bytesRead;
    }
    return bytes.toString('utf8');
  } finally {
    await handle.close();
  }
}

function* records(text) {
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start);
    const line = text.slice(start, end === -1 ? text.length : end).trim();
    start = end === -1 ? text.length : end + 1;
    if (!line) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      // The last, unterminated line may still be getting written.
      if (end === -1) return;
      throw new Error('本机对话记录格式无法识别');
    }
    if (value && typeof value === 'object') yield value;
  }
}

function visibleText(content, textType, separator = '\n\n') {
  const parts = Array.isArray(content) ? content : [content];
  return parts.filter(part => part?.type === textType && typeof part.text === 'string')
    .map(part => part.text).join(separator);
}

function subagent(record) {
  return record?.isSidechain || record?.isSubagent || record?.parent_agent_id ||
    record?.parentAgentId || record?.parent_tool_use_id || record?.parentToolUseId ||
    record?.subagent_type || record?.subagent_depth > 0 || isSubagentKind(record?.session_kind);
}

function internal(record) {
  return subagent(record) || record?.isMeta || record?.isSynthetic || record?.isCompactSummary ||
    record?.isCompactInternal || record?.isCompacted || record?.isSummary || record?.compactType ||
    record?.teammateMessage || record?.synthetic_reason;
}

function message(provider, role, content, created, type, status = 'complete') {
  return { role, content, status, created, details: { source: { provider, type } } };
}

function projectMessages(provider, nativeId, text, fallback) {
  const codebuddy = provider === 'codebuddy';
  const messages = [];
  const titles = new Map();
  let workspace = '', created = null, updated = null;
  for (const record of records(text)) {
    if (record.sessionId && record.sessionId !== nativeId) continue;
    if (record.type === 'session_meta' || record.type === 'session-meta') {
      if (subagent(record) || subagent(record.data?.content) || isSubagentKind(record.data?.content?.session_type)) return null;
      workspace ||= clean(record.cwd);
      created ||= date(record.timestamp);
      continue;
    }
    if (internal(record)) continue;
    if (['custom-title', 'ai-title', 'topic'].includes(record.type)) {
      const field = { 'custom-title': 'customTitle', 'ai-title': 'aiTitle', topic: 'topic' }[record.type];
      const title = clean(record[field]) || clean(record.title);
      if (title) titles.set(record.type, title);
      updated = latest(updated, date(record.timestamp));
      continue;
    }
    const role = codebuddy ? record.role : record.type;
    if (!roleIsVisible(role)) continue;
    const payload = codebuddy ? record : record.message;
    if (codebuddy) {
      const data = record.providerData;
      if (record.type !== 'message' || internal(data) || data?.skipRun || data?.agent === 'compact') continue;
    } else if (!payload || payload.role && payload.role !== role) continue;
    const raw = payload.content;
    const type = codebuddy ? role === 'user' ? 'input_text' : 'output_text' : 'text';
    const content = sanitize(!codebuddy && typeof raw === 'string' ? raw : visibleText(raw, type));
    if (!content) continue;
    const timestamp = date(record.timestamp);
    workspace ||= clean(record.cwd);
    created ||= timestamp;
    updated = latest(updated, timestamp);
    const status = role === 'assistant' && (record.isApiErrorMessage || record.status === 'failed') ? 'error' :
      role === 'assistant' && ['incomplete', 'in_progress'].includes(record.status) ? 'interrupted' : 'complete';
    messages.push(message(provider, role, content, timestamp || created || fallback, record.type, status));
  }
  return { messages, workspace, created, updated, title: titles.get('custom-title') || titles.get('ai-title') || titles.get('topic') };
}

function grokMessages(nativeId, text, fallback) {
  const messages = [];
  let pending = null, created = null, updated = null;
  function flush() {
    if (!pending) return;
    const content = sanitize(pending.parts.join(''));
    if (content) messages.push(message('grok', pending.role, content, pending.created, pending.type));
    pending = null;
  }
  for (const record of records(text)) {
    if (record.method !== 'session/update' && record.method !== '_x.ai/session/update') continue;
    const params = record.params;
    if (params?.sessionId !== nativeId) continue;
    const update = params.update;
    const type = update?.sessionUpdate;
    if (type === 'turn_completed' || type === 'response_completed') {
      flush();
      continue;
    }
    const role = type === 'user_message_chunk' ? 'user' : type === 'agent_message_chunk' ? 'assistant' : null;
    if (!role || internal(update) || internal(update._meta) || internal(params._meta)) continue;
    const meta = update._meta;
    const outer = params._meta;
    const key = role === 'user' ? meta?.promptIndex ?? outer?.promptIndex : meta?.promptId ?? outer?.promptId;
    const rawTime = record.timestamp;
    const timestamp = date(typeof rawTime === 'number' && rawTime < 1e11 ? rawTime * 1000 : rawTime,
      date(outer?.agentTimestampMs ?? meta?.agentTimestampMs));
    if (pending && (pending.role !== role || pending.key !== key)) flush();
    const part = visibleText(update.content, 'text', '\n\n');
    if (!part) continue;
    created ||= timestamp;
    updated = latest(updated, timestamp);
    pending ??= { role, key, created: timestamp || created || fallback, type, parts: [] };
    pending.parts.push(part);
  }
  flush();
  return { messages, created, updated };
}

function candidate(provider, project, nativeId, file, metadata) {
  // The relative project and filename identify a session without exposing paths or native
  // identifiers. A wire ID is only ever compared to this hash, never interpreted as a path.
  const id = createHash('sha256').update(JSON.stringify([provider, project, nativeId])).digest('hex');
  return { id, nativeId, file, metadata };
}

async function* sessions(provider, root) {
  for (const project of await directoryEntries(root)) {
    if (!project.isDirectory() || /[\\/:]/.test(project.name)) continue;
    const path = join(root, project.name);
    for (const entry of await directoryEntries(path)) {
      if (provider === 'grok') {
        if (!entry.isDirectory() || !NATIVE_ID.test(entry.name)) continue;
        const dir = join(path, entry.name);
        yield candidate(provider, project.name, entry.name, join(dir, 'updates.jsonl'), join(dir, 'summary.json'));
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const nativeId = entry.name.slice(0, -6);
        if (NATIVE_ID.test(nativeId)) yield candidate(provider, project.name, nativeId, join(path, entry.name));
      }
    }
  }
}

function historyAdapter(provider, root, name) {
  const cache = new Map();
  async function load(session, summaryOnly) {
    const { id, nativeId, file, metadata } = session;
    const stat = await checkedFile(file, LOG_LIMIT);
    const metaStat = metadata ? await checkedFile(metadata, SUMMARY_LIMIT) : null;
    const key = fingerprint(stat) + (metaStat ? ':' + fingerprint(metaStat) : '');
    const cached = cache.get(id);
    if (summaryOnly && cached?.key === key) return cached.source;
    const info = metaStat ? JSON.parse(await fileText(metadata, metaStat, SUMMARY_LIMIT)) : null;
    if (metaStat && (info?.info?.id !== nativeId || info.hidden === true || subagent(info) ||
        info.parent_session_id && info.session_kind !== 'fork' && !info.forked_at)) return null;
    const text = await fileText(file, stat, LOG_LIMIT);
    const fallback = date(info?.created_at, date(Number(stat.mtimeMs), '1970-01-01T00:00:00.000Z'));
    const parsed = info ? grokMessages(nativeId, text, fallback) : projectMessages(provider, nativeId, text, fallback);
    if (!parsed?.messages.length) return null;
    const first = parsed.messages.find(row => row.role === 'user') ?? parsed.messages[0];
    const title = clean(info?.generated_title) || clean(info?.session_summary) || parsed.title || first.content.split('\n', 1)[0];
    const source = {
      id, title: (title || name + ' 对话').slice(0, 300),
      workspace: (info ? clean(info.info.cwd) : parsed.workspace).slice(0, 4096),
      created: date(info?.created_at, parsed.created || fallback),
      updated: date(info?.updated_at, parsed.updated || fallback),
    };
    if (!summaryOnly) return { source, messages: parsed.messages };
    if (cache.size >= 2048 && !cache.has(id)) cache.delete(cache.keys().next().value);
    cache.set(id, { key, source });
    return source;
  }

  return {
    async list({ cursor = null, search = '', archived = false, exclude = new Set() } = {}) {
      if (archived) throw new Error(name + ' 本地历史不区分归档，请选择全部对话');
      if (typeof search !== 'string' || cursor !== null && (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,6})$/.test(cursor))) {
        throw new Error('搜索条件无效');
      }
      const offset = Number(cursor || 0), term = search.trim().toLocaleLowerCase();
      const rows = [];
      for await (const session of sessions(provider, root)) {
        if (exclude.has(session.nativeId) || exclude.has(session.id)) continue;
        const row = await load(session, true).catch(() => null);
        if (row && (!term || row.title.toLocaleLowerCase().includes(term) || row.workspace.toLocaleLowerCase().includes(term))) {
          rows.push({ ...row });
        }
      }
      rows.sort((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
      return {
        data: rows.slice(offset, offset + PAGE_SIZE),
        nextCursor: offset + PAGE_SIZE < rows.length ? String(offset + PAGE_SIZE) : null,
      };
    },
    async read(id, { preview = false } = {}) {
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('对话标识无效');
      for await (const session of sessions(provider, root)) {
        if (session.id !== id) continue;
        const result = await load(session, false).catch(error => {
          if (error.code || error instanceof SyntaxError) throw new Error('本机对话记录无法读取，请刷新列表');
          throw error;
        });
        if (!result) throw new Error('这段对话没有可导入的用户或助手消息');
        return finishRead(result.source, result.messages, preview);
      }
      throw new Error('本机未找到这段对话，请刷新列表');
    },
  };
}

// Overrides point directly to the provider's projects/ or sessions/ directory.
export function projectLogHistory({ roots = {} } = {}) {
  const home = homedir();
  const configs = {
    codebuddy: ['CodeBuddy Code', 'CODEBUDDY_CONFIG_DIR', '.codebuddy', 'projects'],
    qoder: ['Qoder CLI', 'QODER_CONFIG_DIR', '.qoder', 'projects'],
    qodercn: ['Qoder CLI CN', 'QODERCN_CONFIG_DIR', '.qoder-cn', 'projects'],
    grok: ['Grok Build', 'GROK_HOME', '.grok', 'sessions'],
  };
  return Object.fromEntries(Object.entries(configs).map(([provider, [name, env, dir, subdir]]) => {
    const root = resolve(roots[provider] ?? join(process.env[env] || join(home, dir), subdir));
    return [provider, historyAdapter(provider, root, name)];
  }));
}
