const collaborationMountColumns = `(id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  collab_id TEXT NOT NULL, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, UNIQUE(chat_id, collab_id))`;

const workflowMountColumns = `(id TEXT PRIMARY KEY, chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE, data TEXT NOT NULL,
  created TEXT NOT NULL, updated TEXT NOT NULL, project_id TEXT REFERENCES workbench_projects(id) ON DELETE CASCADE,
  CHECK (project_id IS NOT NULL OR chat_id IS NOT NULL))`;

// Tables for companions, room rosters, workflows, their mounts, companion desks and prediction scores.
export function ensureSchema(db){
  if(db.prepare('PRAGMA table_info(last_direct_gears)').all().some(column=>column.name==='room_id')){
    db.exec('ALTER TABLE last_direct_gears RENAME COLUMN room_id TO scope_id');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS companions (id TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workshop_data_inactive (type TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY(type, record_id));
    CREATE TABLE IF NOT EXISTS last_direct_gears (scope_id TEXT NOT NULL, companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE, gear_id TEXT NOT NULL, PRIMARY KEY(scope_id,companion_id));
    CREATE TABLE IF NOT EXISTS chat_companion_gears (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE,
      gear_id TEXT NOT NULL, PRIMARY KEY(chat_id,companion_id));
    CREATE TRIGGER IF NOT EXISTS forget_room_direct_gears AFTER DELETE ON groups BEGIN DELETE FROM last_direct_gears WHERE scope_id=OLD.id; END;
    CREATE TABLE IF NOT EXISTS project_companion_memory (
      project_id TEXT NOT NULL REFERENCES workbench_projects(id) ON DELETE CASCADE,
      companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE,
      memory_read INTEGER NOT NULL CHECK(memory_read IN (0,1)), memory_propose INTEGER NOT NULL CHECK(memory_propose IN (0,1)),
      PRIMARY KEY(project_id,companion_id));
    CREATE TABLE IF NOT EXISTS chat_companion_memory (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE,
      memory_read INTEGER NOT NULL CHECK(memory_read IN (0,1)), memory_propose INTEGER NOT NULL CHECK(memory_propose IN (0,1)),
      PRIMARY KEY(chat_id,companion_id));
    CREATE TABLE IF NOT EXISTS chat_companion_permission_ceilings (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE,
      config TEXT NOT NULL, PRIMARY KEY(chat_id,companion_id));
    CREATE TABLE IF NOT EXISTS room_members (group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE,
      added TEXT NOT NULL, PRIMARY KEY(group_id,companion_id));
    CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS collaborations (id TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS collaboration_mounts ${collaborationMountColumns};
    CREATE TABLE IF NOT EXISTS last_collab_seats (scope_id TEXT NOT NULL, collab_id TEXT NOT NULL,
      data TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(scope_id,collab_id));
    CREATE TABLE IF NOT EXISTS workflow_mounts ${workflowMountColumns};
    CREATE TABLE IF NOT EXISTS companion_desks (companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      desk_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, cursor TEXT, PRIMARY KEY(companion_id,chat_id));
    -- One-way calls use a separate desk whose session never sees the conversation.
    CREATE TABLE IF NOT EXISTS companion_isolated_desks (companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      desk_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, PRIMARY KEY(companion_id,chat_id));
    CREATE TABLE IF NOT EXISTS prediction_scores (mount_id TEXT NOT NULL, claim_id TEXT NOT NULL, companion_id TEXT NOT NULL, probability REAL NOT NULL,
      outcome INTEGER NOT NULL, brier REAL NOT NULL, resolved TEXT NOT NULL, PRIMARY KEY(mount_id,claim_id));
    DROP TABLE IF EXISTS project_calls;
    DROP TABLE IF EXISTS room_calls;
    CREATE TRIGGER IF NOT EXISTS desk_chats_follow_parent AFTER DELETE ON chats BEGIN
      DELETE FROM chats WHERE json_extract(options,'$.desk.parentChatId')=OLD.id; END;`);
  const outer=db.isTransaction;
  if(!outer)db.exec('BEGIN IMMEDIATE');
  try {
    const workflowColumns=db.prepare('PRAGMA table_info(workflow_mounts)').all();
    if(!workflowColumns.some(column=>column.name==='project_id')){
      db.exec(`CREATE TABLE workflow_mounts_new ${workflowMountColumns};
        INSERT INTO workflow_mounts_new(id,chat_id,workflow_id,data,created,updated)
          SELECT id,chat_id,workflow_id,data,created,updated FROM workflow_mounts ORDER BY rowid;
        DROP TABLE workflow_mounts;
        ALTER TABLE workflow_mounts_new RENAME TO workflow_mounts;`);
      migrateProjectWorkflowMounts(db);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS workflow_mounts_chat ON workflow_mounts(chat_id);
      CREATE INDEX IF NOT EXISTS workflow_mounts_project ON workflow_mounts(project_id);
      CREATE TRIGGER IF NOT EXISTS detach_workflow_mounts_before_chat_delete BEFORE DELETE ON chats BEGIN
        DELETE FROM workflow_mounts WHERE chat_id=OLD.id AND project_id IS NULL;
        UPDATE workflow_mounts SET data=json_set(data,'$.targetChatMissing',json('true')),
          updated=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE chat_id=OLD.id AND project_id IS NOT NULL AND json_extract(data,'$.outputMode')='fixed_chat';
      END;
      CREATE TRIGGER IF NOT EXISTS detach_workflow_mounts_after_chat_move AFTER UPDATE OF project_id,project_bound ON chats BEGIN
        UPDATE workflow_mounts SET chat_id=NULL,data=json_set(data,'$.targetChatMissing',json('true')),
          updated=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE chat_id=NEW.id AND project_id IS NOT NULL AND (NEW.project_bound<>1 OR project_id IS NOT NEW.project_id)
          AND json_extract(data,'$.outputMode')='fixed_chat';
      END;`);
    const legacy = db.prepare("SELECT name FROM pragma_index_list('collaboration_mounts') WHERE [unique] = 1")
      .all().some(({name}) => {
        const columns = db.prepare('SELECT name FROM pragma_index_info(?)').all(name);
        return columns.length === 1 && columns[0].name === 'chat_id';
      });
    if (legacy) {
      db.exec(`CREATE TABLE collaboration_mounts_new ${collaborationMountColumns};
        INSERT INTO collaboration_mounts_new SELECT id, chat_id, collab_id, data, created, updated
          FROM collaboration_mounts ORDER BY rowid;
        DROP TABLE collaboration_mounts;
        ALTER TABLE collaboration_mounts_new RENAME TO collaboration_mounts;`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS collaboration_mounts_chat ON collaboration_mounts(chat_id)');
    if(!outer)db.exec('COMMIT');
  } catch (error) {
    if(!outer)db.exec('ROLLBACK');
    throw error;
  }
  // Per room, each companion may read confirmed long-term memory, propose candidates, and hold room-specific model/provider overrides.
  const columns=new Set(db.prepare('PRAGMA table_info(room_members)').all().map(row=>row.name));
  if(!columns.has('memory_read'))db.exec('ALTER TABLE room_members ADD COLUMN memory_read INTEGER NOT NULL DEFAULT 1');
  if(!columns.has('memory_propose'))db.exec('ALTER TABLE room_members ADD COLUMN memory_propose INTEGER NOT NULL DEFAULT 0');
  if(!columns.has('member_config'))db.exec('ALTER TABLE room_members ADD COLUMN member_config TEXT DEFAULT NULL');
  if(!columns.has('sort_order'))db.exec('ALTER TABLE room_members ADD COLUMN sort_order INTEGER DEFAULT NULL');
}

function migrateProjectWorkflowMounts(db){
  db.exec(`UPDATE workflow_mounts AS m SET project_id=c.project_id,
    data=json_set(m.data,'$.outputMode','fixed_chat','$.targetChatMissing',json('false'),
      '$.lastChatId',CASE WHEN json_extract(m.data,'$.lastMessageId') IS NOT NULL THEN c.id END)
    FROM chats c JOIN workbench_projects p ON p.id=c.project_id
    WHERE c.id=m.chat_id AND c.project_bound=1 AND json_extract(c.options,'$.desk') IS NULL AND m.project_id IS NULL`);
}
