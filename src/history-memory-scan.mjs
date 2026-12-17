import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as yieldToRequests } from 'node:timers/promises';
import { extractHistoryMemories } from './history-memory-extract.mjs';
import { isRegisteredProvider } from './custom-acp.mjs';
import { MAX_INPUT_CHARS } from './interactions.mjs';
import { gearFields } from './workflows/records.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
// A provider error may quote the prompt. Never expose it in a job status.
const retryNotice = '提炼未完成，请检查模型连接和候选记忆设置后重试';
const IDLE = { id: null, status: 'idle', total: 0, processed: 0, skipped: 0, created: 0, failed: 0, error: null };

function normalizeModel(store, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('请选择有效的提炼模型');
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  if (!provider || !isRegisteredProvider(store, provider)) throw fail('请选择有效的提炼模型');
  if (provider === 'mcode') throw fail('该工具未提供严格只读保证，不能用于记忆提炼');
  const { model, effort } = gearFields({ model: raw.model, effort: raw.effort }, provider);
  const rawService = raw.service == null ? '' : raw.service;
  if (typeof rawService !== 'string' || rawService.trim().length > 200 || rawService.includes('\0')) throw fail('模型服务格式无效');
  const service = rawService.trim();
  if (service && provider !== 'deepseek') throw fail('模型服务只适用于 DeepSeek');
  return { provider, model, effort, ...(service ? { service } : {}) };
}

export class HistoryMemoryScan {
  constructor({ store, compactor, broadcast = () => {} }) {
    this.store = store; this.db = store.db; this.compactor = compactor; this.broadcast = broadcast;
    this.closed = false; this.job = null; this.state = null;
    this.db.exec(`CREATE TABLE IF NOT EXISTS history_memory_scan_messages (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      scope TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY (chat_id, scope, message_id));
      CREATE INDEX IF NOT EXISTS history_memory_message ON history_memory_scan_messages(message_id)`);
    this.importOf = this.db.prepare('SELECT provider FROM history_imports WHERE chat_id=? LIMIT 1');
    this.unscanned = this.db.prepare(`SELECT m.rowid AS position, m.* FROM messages m
      WHERE m.chat_id=? AND m.rowid>? AND m.rowid<=? AND m.role='user' AND m.status='complete'
        AND NOT EXISTS (SELECT 1 FROM history_memory_scan_messages s
          WHERE s.chat_id=m.chat_id AND s.scope=? AND s.message_id=m.id)
      ORDER BY m.rowid LIMIT 128`);
    this.markDone = this.db.prepare('INSERT OR IGNORE INTO history_memory_scan_messages(chat_id,scope,message_id) VALUES(?,?,?)');
  }

  chats() {
    const items = this.db.prepare(`SELECT c.id, c.title, h.provider, c.project_id AS projectId, p.name AS projectTitle
      FROM history_imports h JOIN chats c ON c.id=h.chat_id
      LEFT JOIN projects p ON p.id=c.project_id
      WHERE c.project_bound=1 AND json_extract(c.options,'$.desk') IS NULL
        AND (c.project_id IS NULL OR c.project_id IN (SELECT id FROM workbench_projects))
      GROUP BY c.id ORDER BY c.updated DESC, c.id`).all();
    return { items };
  }

  status() { return { ...(this.state || IDLE), scopes: [...(this.scopes || [])] }; }

  get busy() { return !!this.job; }

  captureEnabled() {
    return this.store.memory.config().capture;
  }

  target(chatId) {
    if (typeof chatId !== 'string' || !chatId || chatId.length > 100) throw fail('对话不存在或不可扫描', 404);
    const chat = this.store.chat(chatId), imported = this.importOf.get(chatId);
    if (!chat || !this.store.workbenchVisible(chat) || !imported?.provider) throw fail('对话不存在或不可扫描', 404);
    const projectId = chat.project_id || null;
    if (projectId && !this.store.workbench.get(projectId)) throw fail('对话所属项目不可用', 404);
    return { id: chatId, provider: imported.provider, projectId, scope: projectId || '' };
  }

  start({ chatIds, model } = {}) {
    if (this.closed) throw fail('服务正在关闭', 503);
    if (this.job) throw fail('已有历史记忆扫描任务正在运行', 409);
    if (!this.captureEnabled()) throw fail('记忆候选采集已关闭，请先开启后再扫描', 409);
    const chosen = normalizeModel(this.store, model);
    if (!Array.isArray(chatIds) || !chatIds.length) throw fail('请选择要扫描的历史对话');
    // Exclude messages appended while another selected conversation is being scanned.
    const { through } = this.db.prepare('SELECT COALESCE(MAX(rowid),0) AS through FROM messages').get();
    const targets = [...new Set(chatIds)].map(id => ({ ...this.target(id), through }));
    const task = { id: randomUUID(), status: 'running', total: targets.length,
      processed: 0, skipped: 0, created: 0, failed: 0, error: null };
    const controller = new AbortController(), job = { id: task.id, controller, done: null };
    this.state = task; this.job = job; this.scopes = new Set();
    job.done = this.run(task, targets, chosen, controller.signal).catch(() => {
      task.status = 'failed'; task.error = retryNotice;
    }).finally(() => {
      if (controller.signal.aborted) { task.status = 'stopped'; task.error = null; }
      else if (task.status === 'running') task.status = task.failed ? 'failed' : 'completed';
      this.job = null;
      if (task.created && !this.closed) this.broadcast('refresh', {});
    });
    return this.status();
  }

  stop({ id } = {}) {
    if (typeof id !== 'string' || !id) throw fail('扫描任务不存在', 404);
    if (this.job?.id === id) {
      this.state.status = 'stopping';
      this.job.controller.abort();
      return this.status();
    }
    if (this.state?.id === id) return this.status();
    throw fail('扫描任务不存在', 404);
  }

  async close() {
    this.closed = true;
    const job = this.job;
    if (!job) return;
    job.controller.abort();
    await job.done;
  }

  async run(task, targets, model, signal) {
    for (const target of targets) {
      await yieldToRequests();
      if (signal.aborted || this.closed) break;
      if (!this.captureEnabled()) throw fail('记忆候选采集已关闭，无法继续扫描', 409);
      try {
        if (await this.scanChat(target, model, signal)) task.skipped++;
        task.processed++;
      } catch (error) {
        if (signal.aborted || this.closed) break;
        if (!this.captureEnabled()) throw error;
        task.failed++; task.processed++; task.error = retryNotice;
      }
    }
  }

  assertTarget(target) {
    const chat = this.store.chat(target.id), projectId = chat?.project_id || null;
    if (!chat || !this.store.workbenchVisible(chat) || this.importOf.get(target.id)?.provider !== target.provider ||
      projectId !== target.projectId || (projectId && !this.store.workbench.get(projectId)))
      throw fail('对话或所属项目已变化，请重新选择', 409);
    return chat;
  }

  async scanChat(target, model, signal) {
    const chat = this.assertTarget(target);
    const source = { ...chat, provider: target.provider };
    const generate = async prompt => {
      signal.throwIfAborted();
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_INPUT_CHARS) throw fail('提炼输入无效或超过单次上限');
      // Do not load project instructions or mount the source conversation's folders.
      const workspace = await mkdtemp(join(tmpdir(), 'starport-history-scan-'));
      let reply;
      try {
        signal.throwIfAborted();
        if (!this.captureEnabled()) throw fail('记忆候选采集已关闭', 409);
        this.assertTarget(target);
        reply = await this.compactor.runDesk({ id: source.id, workspace }, model, prompt, signal,
          { background: true, title: '[工位] 提炼历史记忆', meta: { memoryScan: true } });
      } finally {
        await rm(workspace, { recursive: true, force: true, maxRetries: 3 });
      }
      signal.throwIfAborted();
      this.assertTarget(target);
      return typeof reply === 'string' ? reply : '';
    };
    const checkpoint = (rows, created) => {
      for (const row of rows) this.markDone.run(target.id, target.scope, row.id);
      this.state.created += created.length;
      for (const scope of created) this.scopes.add(scope);
    };
    let after = 0;
    for (;;) {
      signal.throwIfAborted();
      const rows = this.unscanned.all(target.id, after, target.through, target.scope);
      if (!rows.length) return after === 0;
      after = rows.at(-1).position;
      const messages = rows.map(row => this.store.decode(row));
      await extractHistoryMemories({ store: this.store, chat: source, messages, generate, signal, checkpoint });
      signal.throwIfAborted();
      this.assertTarget(target);
      // Also skip filtered rows on subsequent scans.
      this.store.memory.atomic(() => checkpoint(messages, []));
      await yieldToRequests();
    }
  }
}
