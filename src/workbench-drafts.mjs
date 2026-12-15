const idPattern = /^[\w-]{1,100}$/;
export const draftClientId = id => typeof id === 'string' && idPattern.test(id);
const empty = () => ({ text: '', revision: 0, editedAt: 0, clientId: null, opId: null });
const missing = () => Object.assign(new Error('对话不存在'), { status: 404 });
const nonnegative = number => Number.isSafeInteger(number) && number >= 0;
const recentAge = 7 * 86400000;

export class WorkbenchDrafts {
  constructor(store, publish, now = Date.now) {
    this.store = store;
    this.publish = publish;
    this.now = now;
    const { db } = store;
    db.exec(`
      CREATE TABLE IF NOT EXISTS workbench_drafts (
        chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        text TEXT NOT NULL, revision INTEGER NOT NULL, editedAt INTEGER NOT NULL,
        clientId TEXT NOT NULL, opId TEXT NOT NULL, consumedOp TEXT,
        ordinal INTEGER NOT NULL DEFAULT 0, appendId TEXT, removed INTEGER NOT NULL DEFAULT 0, conflictRevision INTEGER
      );
      CREATE TABLE IF NOT EXISTS workbench_draft_ops (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL, op_id TEXT NOT NULL, status TEXT NOT NULL,
        base_revision INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
        ordinal INTEGER NOT NULL DEFAULT 0, append_id TEXT, prefix_length INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(chat_id,client_id,op_id)
      );
      CREATE TABLE IF NOT EXISTS workbench_draft_writer_cutoffs (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL, ordinal INTEGER NOT NULL, legacy_floor INTEGER NOT NULL,
        PRIMARY KEY(chat_id, client_id)
      );
    `);
    const addColumns = (table, columns) => {
      const existing = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(row => row.name));
      for (const [name, type] of Object.entries(columns)) {
        if (!existing.has(name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type);
      }
    };
    const counter = 'INTEGER NOT NULL DEFAULT 0';
    addColumns('workbench_drafts', { ordinal: counter, appendId: 'TEXT', removed: counter, conflictRevision: 'INTEGER' });
    addColumns('workbench_draft_ops', {
      base_revision: counter, created_at: counter, ordinal: counter, append_id: 'TEXT', prefix_length: counter
    });
    db.exec('CREATE INDEX IF NOT EXISTS workbench_draft_consumptions ON workbench_draft_ops(chat_id,client_id,status,ordinal DESC)');
    this.getRow = db.prepare('SELECT text,revision,editedAt,clientId,opId,consumedOp,ordinal,appendId,removed,conflictRevision FROM workbench_drafts WHERE chat_id=?');
    this.putRow = db.prepare(`INSERT INTO workbench_drafts (chat_id,text,revision,editedAt,clientId,opId,consumedOp,ordinal,appendId,removed,conflictRevision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(chat_id) DO UPDATE SET text=excluded.text,revision=excluded.revision,
        editedAt=excluded.editedAt,clientId=excluded.clientId,opId=excluded.opId,consumedOp=excluded.consumedOp,
        ordinal=excluded.ordinal,appendId=excluded.appendId,removed=excluded.removed,conflictRevision=excluded.conflictRevision`);
    this.getOp = db.prepare('SELECT status FROM workbench_draft_ops WHERE chat_id=? AND client_id=? AND op_id=?');
    this.getFence = db.prepare(`SELECT ordinal,append_id,prefix_length FROM workbench_draft_ops
      WHERE chat_id=? AND client_id=? AND status='consumed' AND ordinal>0 ORDER BY ordinal DESC LIMIT 1`);
    this.putOp = db.prepare(`INSERT INTO workbench_draft_ops
      (chat_id,client_id,op_id,status,base_revision,created_at,ordinal,append_id,prefix_length) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(chat_id,client_id,op_id) DO UPDATE SET status=excluded.status,ordinal=excluded.ordinal,
        append_id=excluded.append_id,prefix_length=excluded.prefix_length,base_revision=excluded.base_revision,created_at=excluded.created_at`);
    this.getFloor = db.prepare('SELECT ordinal,legacy_floor FROM workbench_draft_writer_cutoffs WHERE chat_id=? AND client_id=?');
    this.putFloor = db.prepare(`INSERT INTO workbench_draft_writer_cutoffs VALUES (?,?,?,?)
      ON CONFLICT(chat_id,client_id) DO UPDATE SET ordinal=MAX(ordinal,excluded.ordinal),
        legacy_floor=MAX(legacy_floor,excluded.legacy_floor)`);
    this.prunable = db.prepare(`SELECT rowid,client_id,ordinal,base_revision FROM workbench_draft_ops AS op
      WHERE chat_id=? AND base_revision<? AND op_id<>? AND op_id<>?
      AND rowid < (SELECT rowid FROM workbench_draft_ops WHERE chat_id=? ORDER BY rowid DESC LIMIT 1 OFFSET 63)
      AND (created_at<? OR rowid < (SELECT rowid FROM workbench_draft_ops WHERE chat_id=? ORDER BY rowid DESC LIMIT 1 OFFSET 1023))
      AND (status<>'consumed' OR ordinal=0 OR ordinal < (
        SELECT MAX(ordinal) FROM workbench_draft_ops WHERE chat_id=op.chat_id AND client_id=op.client_id AND status='consumed'
      ))
      ORDER BY rowid LIMIT 128`);
    this.deleteOp = db.prepare('DELETE FROM workbench_draft_ops WHERE rowid=?');
    this.operationCounts = new Map();
  }

  visible(id) {
    if (!draftClientId(id)) return false;
    return this.store.workbenchVisible(this.store.chat(id));
  }

  read(id) {
    if (!this.visible(id)) throw missing();
    return this.getRow.get(id) ?? empty();
  }

  meta() {
    const last = this.store.setting('workbench.lastDesktopChat', null);
    return { serverTime: this.now(), language: this.store.setting('workbench.desktopLanguage', null),
      lastChatId: this.visible(last) ? last : null };
  }

  updateMeta(input) {
    const update = (key, value) => {
      const last = this.store.setting(key + 'Stamp', 0);
      const stamp = nonnegative(input.stamp) ? Math.min(input.stamp, (this.now() + 1000) * 1000) : 0;
      if (last && stamp <= last) return;
      this.store.setSetting(key, value);
      if (stamp) this.store.setSetting(key + 'Stamp', stamp);
    };
    if (Object.hasOwn(input, 'lastChatId')) {
      if (!this.visible(input.lastChatId)) throw missing();
      update('workbench.lastDesktopChat', input.lastChatId);
    }
    if (['en', 'zh'].includes(input.language) &&
        (!input.initialize || !this.store.setting('workbench.desktopLanguage', null))) {
      update('workbench.desktopLanguage', input.language);
    }
    return this.meta();
  }

  validOp(input) {
    return input && draftClientId(input.clientId) && draftClientId(input.opId) &&
      nonnegative(input.baseRevision) && nonnegative(input.editedAt) &&
      (input.ordinal == null || (nonnegative(input.ordinal) && draftClientId(input.appendId)));
  }

  pruned(id, clientId, ordinal, baseRevision) {
    const floor = this.getFloor.get(id, clientId);
    return floor && (ordinal ? ordinal <= floor.ordinal : baseRevision < floor.legacy_floor);
  }

  write(id, input) {
    if (!this.validOp(input) || typeof input.text !== 'string' || input.text.length > 100000) {
      throw Object.assign(new Error('草稿格式无效或超过 100000 字符'), { status: 400 });
    }
    let updated;
    const result = this.store.memory.atomic(() => {
      const draft = this.read(id);
      const { clientId, opId, baseRevision, editedAt, ordinal = 0, appendId = null } = input;
      const previous = this.getOp.get(id, clientId, opId);
      if (previous) return { draft, status: previous.status };
      if (baseRevision > draft.revision || this.pruned(id, clientId, ordinal, baseRevision))
        return { draft, status: 'superseded' };
      const fence = ordinal && this.getFence.get(id, clientId);
      if (fence && ordinal <= fence.ordinal) return { draft, status: 'consumed' };
      const removed = fence && appendId === fence.append_id ? fence.prefix_length : 0;
      const timestamp = Math.min(editedAt, this.now() + 1000);
      const sameWriter = ordinal && draft.ordinal && clientId === draft.clientId;
      const wins = !(input.migration && draft.revision) && !(sameWriter && ordinal <= draft.ordinal) &&
        (baseRevision === draft.revision || timestamp > draft.editedAt || (sameWriter && timestamp === draft.editedAt));
      const status = wins ? 'written' : 'superseded';
      if (wins) {
        const text = removed ? input.text.slice(removed).trimStart() : input.text;
        updated = { text, revision: draft.revision + 1, editedAt: Math.max(timestamp, draft.editedAt),
          clientId, opId, consumedOp: null, ordinal, appendId, removed: input.text.length - text.length,
          conflictRevision: input.sendSuffix === true && baseRevision < draft.revision && draft.clientId !== clientId &&
            draft.text && text !== draft.text ? draft.revision : draft.conflictRevision };
        this.save(id, updated);
      }
      this.putOp.run(id, clientId, opId, status, baseRevision, this.now(), ordinal, appendId, 0);
      this.prune(id, updated ?? draft);
      return { draft: updated ?? draft, status };
    });
    if (updated) this.publish(id, updated.revision, updated.clientId);
    return result;
  }

  save(id, row) {
    this.putRow.run(id, row.text, row.revision, row.editedAt, row.clientId, row.opId,
      row.consumedOp, row.ordinal || 0, row.appendId ?? null, row.removed || 0, row.conflictRevision ?? null);
  }

  consume(id, input) {
    if (!this.validOp(input) || !this.visible(id)) return;
    const { clientId, opId, baseRevision, editedAt, appendId = null } = input;
    // A window sending a synced draft from another writer may consume that exact version.
    const owned = !input.source || input.source === clientId;
    const ordinal = owned && nonnegative(input.length) && input.length <= 100000 ? input.ordinal || 0 : 0;
    const length = ordinal ? input.length : 0;
    const updated = this.store.memory.atomic(() => {
      const draft = this.read(id);
      const old = this.getOp.get(id, clientId, opId);
      const exact = draft.opId === opId && draft.clientId === clientId;
      if (old?.status === 'consumed' || (!old && !exact && this.pruned(id, clientId, ordinal, baseRevision))) return;
      const fence = ordinal && this.getFence.get(id, clientId);
      if (fence && ordinal <= fence.ordinal) return;
      if (baseRevision > draft.revision && !exact) return;
      this.putOp.run(id, clientId, opId, 'consumed', baseRevision, this.now(), ordinal, appendId, length);
      const sameWriter = ordinal && draft.ordinal && draft.clientId === clientId;
      const prefix = sameWriter && draft.ordinal > ordinal && draft.appendId === appendId;
      // Older in-flight versions of this writer belong to the same editing history.
      const clear = exact || (sameWriter && draft.ordinal <= ordinal) || (!old && draft.revision === baseRevision);
      if (!prefix && !clear) { this.prune(id, draft); return; }
      const time = Math.max(draft.editedAt, Math.min(editedAt, this.now() + 1000));
      const remaining = prefix ? draft.text.slice(Math.max(0, length - draft.removed)).trimStart() : '';
      const next = prefix
        ? { ...draft, text: remaining, removed: draft.removed + draft.text.length - remaining.length }
        : { text: '', clientId, opId: 'sent-' + opId, ordinal, appendId, removed: length };
      Object.assign(next, { revision: draft.revision + 1, editedAt: time, consumedOp: opId,
        conflictRevision: draft.conflictRevision });
      this.save(id, next);
      this.prune(id, next);
      return next;
    });
    if (updated) this.publish(id, updated.revision, draftClientId(input.source) ? input.source : clientId);
  }

  prune(id, draft) {
    const count = (this.operationCounts.get(id) || 0) + 1;
    if (count < 16) { this.operationCounts.set(id, count); return; }
    this.operationCounts.delete(id);
    const rows = this.prunable.all(id, draft.revision, draft.opId ?? '', draft.consumedOp ?? '',
      id, this.now() - recentAge, id);
    for (const row of rows) {
      this.putFloor.run(id, row.client_id, row.ordinal, row.ordinal ? 0 : row.base_revision + 1);
      this.deleteOp.run(row.rowid);
    }
  }
}
