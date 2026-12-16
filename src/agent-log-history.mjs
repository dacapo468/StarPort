import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { finishRead, historyDate } from './antigravity-history.mjs';
import { redact } from './process.mjs';

const LOG_LIMIT = 32 * 1024 * 1024;
const META_LIMIT = 256 * 1024;
const PAGE_SIZE = 30;
const NATIVE_ID = /^[a-z0-9_-]{1,160}$/i;
const IMPORT_ID = /^[a-z]+-[a-f0-9]{64}$/;
const absent = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']);

function snapshot(root, parts, directory = false) {
  try {
    const base = lstatSync(root);
    if (!base.isDirectory() || base.isSymbolicLink()) return null;
    let path = root, stat = base;
    for (const [index, part] of parts.entries()) {
      if (!part || part === '.' || part === '..' || /[\\/:\x00]/.test(part)) return null;
      path = join(path, part);
      stat = lstatSync(path);
      if (stat.isSymbolicLink() || (directory || index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) return null;
    }
    if (relative(realpathSync(root), realpathSync(path)) !== relative(root, path)) return null;
    return { path, stat };
  } catch (error) {
    if (absent.has(error.code)) return null;
    throw error;
  }
}

function entries(root, parts) {
  const directory = snapshot(root, parts, true);
  if (!directory) return [];
  try {
    return readdirSync(directory.path, { withFileTypes: true });
  } catch (error) {
    if (absent.has(error.code)) return [];
    throw error;
  }
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

function readBounded(root, parts, limit) {
  const file = snapshot(root, parts);
  if (!file) return null;
  if (file.stat.size > limit) throw new Error('本地对话记录过大，无法导入');
  // Recheck the opened file before reading. The explicit byte count also bounds files that grow after stat.
  const fd = openSync(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd), current = snapshot(root, parts);
    if (!current || !stat.isFile() || stat.nlink !== 1 || !sameFile(file.stat, stat) || !sameFile(current.stat, stat)) return null;
    if (stat.size > limit) throw new Error('本地对话记录过大，无法导入');
    const buffer = Buffer.allocUnsafe(stat.size);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (length !== buffer.length || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error('本地对话记录正在变化，请稍后重试');
    }
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function readLines(root, parts) {
  const text = readBounded(root, parts, LOG_LIMIT);
  if (text === null) return null;
  const rows = [], lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(index === 0 ? line.replace(/^\uFEFF/, '') : line);
      if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row);
    } catch {
      if (index === lines.length - 1) return { rows, incomplete: true };
      throw new Error('本地对话记录格式无法识别，未导入');
    }
  }
  return { rows, incomplete: false };
}

function readState(root, parts) {
  if (!parts) return {};
  try {
    return JSON.parse(readBounded(root, parts, META_LIMIT) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function safeText(value) {
  if (typeof value !== 'string') return '';
  return redact(value
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[已隐藏凭据]')
    .replace(/\b(?:gh[pousr]_[a-z0-9]{16,}|github_pat_[a-z0-9_]{16,}|AIza[\w-]{30,}|AKIA[A-Z0-9]{16})\b/gi, '[已隐藏凭据]')
    .replace(/(\b[\w-]{0,80}(?:api[_-]?key|token|secret|password|authorization|cookie)["']?\s*[:=]\s*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|Bearer[ \t]+[^\s,;]+|[^\s,;]+)/gi, '$1[已隐藏]'));
}

function partText(content, qwen = false) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part && (qwen ? !part.thought && !part.functionCall && !part.functionResponse && !part.inlineData && !part.fileData : part.type === 'text'))
    .map(part => typeof part.text === 'string' ? part.text : '').join('');
}

function kimiContextInput(content) {
  const text = partText(content);
  // Kimi's older context ledger stores checkpoint and reminder text as user-role input.
  return /^\s*<system(?:-reminder)?>/.test(text) ? '' : text;
}

function transcript(provider, fallback) {
  const messages = [];
  return {
    messages,
    add(role, text, time, status = 'complete') {
      const content = safeText(text);
      if (content.trim()) messages.push({ role, content, status, created: historyDate(time, messages.at(-1)?.created ?? fallback), details: { source: { provider } } });
    },
  };
}

function kimiModern(rows, state, fallback) {
  const out = transcript('kimi', fallback);
  const rootRows = rows.filter(row => row.agentId === undefined || row.agentId === 'main');
  const hasPrompts = rootRows.some(row => row.type === 'turn.prompt');
  let workspace = state.cwd, active = false, text = '', textTime;
  const flush = (value = text, time = textTime, status) => {
    if (active) out.add('assistant', value, time, status);
    text = '';
    textTime = undefined;
  };
  for (const row of rootRows) {
    const { type, time, message, event } = row;
    if (type === 'config.update') workspace ||= row.cwd;
    if (type === 'turn.prompt') {
      flush();
      active = row.origin?.kind === 'user';
      if (active) out.add('user', partText(row.input), time);
    }
    if (type === 'context.append_message' && message?.role === 'user' && !hasPrompts && kimiContextInput(message.content).trim()) {
      flush();
      active = message.origin === undefined || message.origin?.kind === 'user';
      if (active) out.add('user', kimiContextInput(message.content), time);
    }
    if (active && type === 'context.append_loop_event' && event?.type === 'content.part' && event.part?.type === 'text') {
      text += partText([event.part]);
      textTime = time;
    }
    if (type === 'context.append_message' && message?.role === 'assistant') flush(partText(message.content) || text, time);
    if (type === 'turn.ended') {
      const status = row.reason === 'failed' ? 'error' : row.reason === 'completed' || !row.reason ? 'complete' : 'interrupted';
      const count = out.messages.length;
      flush(text, textTime, status);
      if (active && count === out.messages.length && out.messages.at(-1)?.role === 'assistant') out.messages.at(-1).status = status;
      active = false;
    }
  }
  flush(text, textTime, 'interrupted');
  return { messages: out.messages, workspace, title: state.title, created: state.createdAt ?? rows[0]?.created_at, updated: state.updatedAt, archived: state.archived === true };
}

function kimiLegacy(rows, state, fallback, format) {
  const out = transcript('kimi', fallback);
  let text = '', time, active = false;
  const flush = () => { if (active) out.add('assistant', text, time); text = ''; };
  for (const row of rows) {
    if (format === 'context') {
      if (row.agentId || row.parentAgentId) continue;
      if (row.role === 'user' && (!row.origin || row.origin.kind === 'user')) {
        const input = kimiContextInput(row.content);
        if (input.trim()) {
          out.add('user', input, row.timestamp);
          active = true;
        }
      }
      if (active && row.role === 'assistant') out.add('assistant', partText(row.content), row.timestamp);
      continue;
    }
    const { type, payload } = row.message ?? {};
    if (type === 'TurnBegin') {
      flush();
      active = !payload?.origin || payload.origin.kind === 'user';
      if (active) out.add('user', partText(payload?.user_input), row.timestamp);
    }
    if (active && type === 'ContentPart' && payload?.type === 'text') {
      text += partText([payload]);
      time = row.timestamp;
    }
    if (type === 'TurnEnd') { flush(); active = false; }
  }
  flush();
  return { messages: out.messages, title: state.title ?? state.custom_title, workspace: state.cwd, archived: state.archived === true };
}

function qwenTranscript(rows, fallback, nativeId) {
  if (rows.some(row => row.subtype === 'parent_session' && row.systemPayload?.parentSessionId)) return {};
  const session = rows.filter(row => !row.sessionId || row.sessionId === nativeId);
  const main = session.filter(row => !row.isSidechain && !row.agentId);
  const byId = new Map(session.filter(row => typeof row.uuid === 'string').map(row => [row.uuid, row]));
  let chain = main;
  // A rewind re-roots parentUuid. Follow the active branch rather than appending the abandoned branch.
  const leaf = main.findLast(row => ['user', 'assistant', 'tool_result'].includes(row.type) || ['rewind', 'session_clear'].includes(row.subtype));
  if (leaf?.uuid && Object.hasOwn(leaf, 'parentUuid')) {
    chain = [];
    const seen = new Set();
    for (let row = leaf; row && !seen.has(row.uuid); row = byId.get(row.parentUuid)) {
      if (row.subtype === 'session_clear') break;
      seen.add(row.uuid);
      chain.push(row);
    }
    chain.reverse();
  }
  const out = transcript('qwen', fallback);
  let active = false;
  for (const row of chain) {
    if (row.isSidechain || row.agentId) continue;
    if (row.type === 'user') {
      active = (!row.provenance || row.provenance === 'real_user') && !['notification', 'cron', 'slash_command'].includes(row.subtype);
      if (active) out.add('user', typeof row.systemPayload?.displayText === 'string' ? row.systemPayload.displayText : partText(row.message?.parts, true), row.timestamp);
    }
    if (active && row.type === 'assistant' && (!row.provenance || row.provenance === 'assistant_output')) {
      out.add('assistant', partText(row.message?.parts, true), row.timestamp);
    }
  }
  return { messages: out.messages, workspace: main.find(row => row.cwd)?.cwd,
    title: main.findLast(row => row.subtype === 'custom_title')?.systemPayload?.customTitle };
}

function copilotRewoundEvents(rows) {
  const seen = new Map(), removed = new Set();
  for (const [index, row] of rows.entries()) {
    if (row.id) seen.set(row.id, index);
    if (row.agentId || row.type !== 'session.snapshot_rewind') continue;
    const data = row.data ?? {};
    if (Array.isArray(data.eventIds)) {
      for (const id of data.eventIds) if (seen.has(id)) removed.add(seen.get(id));
    } else {
      const target = seen.get(data.upToEventId);
      if (target !== undefined) for (let i = target; i < index; i++) removed.add(i);
    }
  }
  return rows.filter((_, index) => !removed.has(index));
}

function copilotTranscript(rows, fallback, nativeId) {
  const out = transcript('copilot', fallback);
  const start = rows.find(row => row.type === 'session.start');
  if (!start || start.data?.detachedFromSpawningParentSessionId || start.data?.sessionId && start.data.sessionId !== nativeId) return {};
  let title, active = false;
  const seen = new Set();
  for (const row of copilotRewoundEvents(rows)) {
    const data = row.data ?? {};
    if (row.agentId || data.parentToolCallId || data.parentAgentTaskId) continue;
    if (row.type === 'session.title_changed') title = data.title;
    if (row.type === 'user.message') {
      active = !data.agentAuthored && !data.isAutopilotContinuation && (!data.source || ['user', 'human', 'cli', 'sdk'].includes(data.source));
      if (active) out.add('user', data.content, row.timestamp);
    }
    if (active && row.type === 'assistant.message' && !row.ephemeral) {
      const key = data.messageId ? `${data.messageId}:${data.chunkIndex ?? ''}` : row.id;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.add('assistant', data.content, row.timestamp);
    }
  }
  return { messages: out.messages, title, workspace: start.data?.context?.cwd, created: start.data?.startTime ?? start.timestamp };
}

function candidates(provider, root, legacyRoot) {
  const found = [];
  const add = (home, parts, nativeId, format, state, archived = false) => {
    if (!NATIVE_ID.test(nativeId)) return;
    const file = snapshot(home, parts);
    if (!file || !file.stat.size || file.stat.size > LOG_LIMIT) return;
    const id = `${provider}-${createHash('sha256').update(nativeId).digest('hex')}`;
    found.push({ id, nativeId, root: home, parts, format, state, archived, ...file });
  };
  if (provider === 'copilot') {
    for (const dir of entries(root, ['session-state'])) if (dir.isDirectory()) {
      add(root, ['session-state', dir.name, 'events.jsonl'], dir.name, 'copilot');
    }
  } else if (provider === 'qwen') {
    for (const project of entries(root, ['projects'])) if (project.isDirectory()) {
      const chats = ['projects', project.name, 'chats'];
      for (const parts of [chats, [...chats, 'archive']]) {
        for (const file of entries(root, parts)) if (file.isFile() && file.name.endsWith('.jsonl')) {
          add(root, [...parts, file.name], file.name.slice(0, -6), 'qwen', null, parts.length > chats.length);
        }
      }
    }
  } else {
    for (const home of new Set([root, legacyRoot])) {
      for (const folder of entries(home, ['sessions'])) if (folder.isDirectory()) {
        const path = ['sessions', folder.name];
        for (const session of entries(home, path)) {
          if (session.isDirectory()) {
            const parts = [...path, session.name], nativeId = session.name.replace(/^session_/, ''), state = [...parts, 'state.json'];
            add(home, [...parts, 'agents', 'main', 'wire.jsonl'], nativeId, 'modern', state);
            add(home, [...parts, 'wire.jsonl'], nativeId, 'legacy', state);
            add(home, [...parts, 'context.jsonl'], nativeId, 'context', state);
          } else if (session.isFile() && session.name.endsWith('.jsonl')) {
            add(home, [...path, session.name], session.name.slice(0, -6), 'context');
          }
        }
      }
    }
  }
  return found;
}

function load(row) {
  const log = readLines(row.root, row.parts);
  if (!log) return null;
  const state = readState(row.root, row.state), fallback = row.stat.mtime.toISOString();
  let parsed;
  if (row.format === 'qwen') parsed = qwenTranscript(log.rows, fallback, row.nativeId);
  else if (row.format === 'copilot') parsed = copilotTranscript(log.rows, fallback, row.nativeId);
  else if (row.format === 'modern') parsed = kimiModern(log.rows, state, fallback);
  else parsed = kimiLegacy(log.rows, state, fallback, row.format);
  const first = parsed.messages?.find(message => message.role === 'user');
  if (!first) return null;
  const source = { id: row.id, title: (safeText(parsed.title).trim() || first.content.trim().split('\n')[0]).slice(0, 300),
    workspace: safeText(parsed.workspace).slice(0, 4000), created: historyDate(parsed.created, first.created),
    updated: historyDate(parsed.updated, parsed.messages.at(-1).created) };
  return { source, messages: parsed.messages, archived: row.archived || parsed.archived, incomplete: log.incomplete };
}

function adapter(provider, root, legacyRoot) {
  const cache = new Map();
  const scan = () => candidates(provider, root, legacyRoot);
  function excluded(row, exclude) {
    return exclude.has(row.nativeId) || exclude.has(row.id) || provider === 'kimi' && exclude.has(`session_${row.nativeId}`);
  }
  function summary(row) {
    const metadata = row.state && snapshot(row.root, row.state)?.stat;
    const key = `${row.stat.ino}:${row.stat.size}:${row.stat.mtimeMs}:${row.stat.ctimeMs}:${metadata?.mtimeMs}:${metadata?.size}`;
    if (cache.get(row.path)?.key === key) return cache.get(row.path).value;
    let value = null;
    try {
      const result = load(row);
      if (result) value = { source: result.source, archived: result.archived };
    } catch {
      return null;
    }
    if (cache.size >= 2048) cache.delete(cache.keys().next().value);
    cache.set(row.path, { key, value });
    return value;
  }
  return {
    async list({ cursor = null, search = '', exclude = new Set(), archived = false } = {}) {
      if (cursor !== null && (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,6})$/.test(cursor))) throw new Error('搜索条件无效');
      const term = search.trim().toLocaleLowerCase(), offset = Number(cursor ?? 0), unique = new Map();
      for (const row of scan()) {
        if (unique.has(row.id) || excluded(row, exclude)) continue;
        const result = summary(row);
        if (result && (!archived || result.archived)) unique.set(row.id, result.source);
      }
      const rows = [...unique.values()].filter(row => !term || row.title.toLocaleLowerCase().includes(term) || row.workspace.toLocaleLowerCase().includes(term))
        .sort((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
      return { data: rows.slice(offset, offset + PAGE_SIZE), nextCursor: offset + PAGE_SIZE < rows.length ? String(offset + PAGE_SIZE) : null };
    },
    async read(id, { preview = false, exclude = new Set() } = {}) {
      if (typeof id !== 'string' || !IMPORT_ID.test(id) || !id.startsWith(`${provider}-`)) throw new Error('对话标识无效');
      for (const row of scan()) {
        if (row.id !== id || excluded(row, exclude)) continue;
        const result = load(row);
        if (!result) continue;
        if (result.incomplete && !preview) throw new Error('本地对话最后一条记录尚不完整，请稍后重试');
        const response = finishRead(result.source, result.messages, preview);
        if (preview && result.incomplete) response.partial = true;
        return response;
      }
      throw new Error('本机未找到可导入的对话，请刷新列表');
    },
  };
}

export function agentLogHistory({
  kimiHome = process.env.KIMI_CODE_HOME || join(homedir(), '.kimi-code'),
  kimiLegacyHome = process.env.KIMI_SHARE_DIR || join(homedir(), '.kimi'),
  qwenHome = process.env.QWEN_HOME || join(homedir(), '.qwen'),
  copilotHome = process.env.COPILOT_HOME || join(homedir(), '.copilot'),
} = {}) {
  return {
    kimi: adapter('kimi', resolve(kimiHome), kimiLegacyHome ? resolve(kimiLegacyHome) : resolve(kimiHome)),
    qwen: adapter('qwen', resolve(qwenHome)),
    copilot: adapter('copilot', resolve(copilotHome)),
  };
}
