import {createHash} from 'node:crypto';
import {legacyCopyFingerprint,legacyMemoryFingerprint,provenLegacyDestination} from './workbench-projects.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest=/^[0-9a-f]{64}$/;
export const copySourceKey=key=>key.startsWith('copy-source:');

export function validateCopySource(key,value,version){
  const [prefix,copy,project,source,...rest]=key.split(':');
  if(version!==2||prefix!=='copy-source'||rest.length||![copy,project,source].every(id=>uuid.test(id))
    ||copy===source||!value||!uuid.test(value.project_id)||project===value.project_id
    ||value.baseline!==null&&!digest.test(value.baseline)||typeof value.source_user_edited!=='boolean')
    throw Object.assign(new Error('同步来源记录无效'),{status:400});
  const clean={project_id:value.project_id,baseline:value.baseline,source_user_edited:value.source_user_edited};
  if(JSON.stringify(clean)!==JSON.stringify(value))throw Object.assign(new Error('同步来源记录包含未知字段'),{status:400});
  return clean;
}

// Revision numbers and chat/message IDs are local. This proof covers the shareable material only.
function material(row){
  return createHash('sha256').update(JSON.stringify([row.kind,row.title,row.content,row.origin,row.evidence,row.source_title,row.source_provider])).digest('hex');
}

export function ensureCopySourceTables(db){
  db.exec(`CREATE TABLE IF NOT EXISTS memory_sync_copy_sources(
    space TEXT NOT NULL,old_project_id TEXT NOT NULL,source_entity TEXT NOT NULL,
    new_project_id TEXT NOT NULL,copy_entity TEXT NOT NULL,baseline TEXT,source_user_edited INTEGER NOT NULL,
    PRIMARY KEY(space,copy_entity,old_project_id,source_entity));
    CREATE INDEX IF NOT EXISTS memory_sync_copy_source_origin ON memory_sync_copy_sources(space,old_project_id,source_entity);
    CREATE TABLE IF NOT EXISTS memory_sync_remote_edit_marks(
      space TEXT NOT NULL,entity TEXT NOT NULL,local_id TEXT NOT NULL,revision INTEGER NOT NULL,
      PRIMARY KEY(space,entity));`);
}

export class CopySourceSync{
  constructor(sync){this.sync=sync;ensureCopySourceTables(sync.db);}
  capture(){
    const sync=this.sync,aliases=new Map();
    for(const state of sync.states())if(state.entity.startsWith('memory:'))aliases.set(state.local_id,state.entity.slice(7));
    const copies=sync.sql(`SELECT m.*,c.old_project_id,c.old_memory_id,c.copied_hash
      FROM legacy_memory_copies c JOIN shared_memories m ON m.id=c.new_memory_id AND m.project_id=c.new_project_id
      WHERE c.source_hash<>'kept-deletion' AND ${provenLegacyDestination}`).all();
    const inherited=new Set(copies.filter(row=>row.copied_hash===legacyCopyFingerprint(row)||row.copied_hash===legacyMemoryFingerprint(row)).map(row=>row.id));
    for(const row of copies){
      const copy=aliases.get(row.id)||row.id,source=aliases.get(row.old_memory_id)||row.old_memory_id;
      const key='copy-source:'+copy+':'+row.old_project_id+':'+source;
      const value={project_id:row.project_id,baseline:!row.user_edited&&inherited.has(row.id)?material(row):null,source_user_edited:!!row.source_user_edited};
      const ops=sync.ops(key);
      if(ops.some(op=>JSON.stringify(op.value)===JSON.stringify(value)))continue;
      sync.captureValue(key,value,sync.heads(key).map(op=>op.id),copy);
    }
  }
  hasRemoteSource(copy,project){
    // Read incoming operations as well as materialized rows: memory entities can
    // be applied earlier than their source declarations within the same transaction.
    return !!this.sync.sql(`SELECT 1 FROM memory_sync_changes WHERE space=? AND entity LIKE ?
      AND json_extract(payload,'$.value.project_id')=? LIMIT 1`).get(this.sync.config().space,'copy-source:'+copy+':%',project);
  }
  rememberRemoteEdit(key,old,id){
    const sync=this.sync,space=sync.config().space;
    const prior=sync.sql('SELECT revision FROM memory_sync_remote_edit_marks WHERE space=? AND entity=? AND local_id=?').get(space,key,id);
    if(old?.user_edited&&old.revision!==prior?.revision)return;
    sync.sql('INSERT OR REPLACE INTO memory_sync_remote_edit_marks VALUES(?,?,?,?)').run(space,key,id,(old?.revision||0)+1);
  }
  reconcile(key,heads){
    const sync=this.sync,space=sync.config().space,[,copy,sourceProject,source]=key.split(':');
    const [first]=heads,values=heads.map(op=>op.value);
    const mismatch=values.some(value=>value.project_id!==first.value.project_id);
    const baseline=values.every(value=>value.baseline===first.value.baseline)?first.value.baseline:null;
    const inherited=values.some(value=>value.source_user_edited);
    if(mismatch)sync.sql('DELETE FROM memory_sync_copy_sources WHERE space=? AND copy_entity=? AND old_project_id=? AND source_entity=?').run(space,copy,sourceProject,source);
    else sync.sql(`INSERT INTO memory_sync_copy_sources VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(space,copy_entity,old_project_id,source_entity) DO UPDATE SET baseline=excluded.baseline,source_user_edited=excluded.source_user_edited
      WHERE baseline IS NOT excluded.baseline OR source_user_edited<>excluded.source_user_edited`)
      .run(space,sourceProject,source,first.value.project_id,copy,baseline,Number(inherited));
    const previous=sync.state(key),ids=heads.map(op=>op.id),value={project_id:first.value.project_id,baseline,source_user_edited:inherited};
    sync.save(key,copy,value,ids,mismatch,mismatch?'旧副本的来源项目不一致，请核对':'');
    return !previous||JSON.stringify(ids)!==previous.heads;
  }
  restoreInheritedFlags(){
    const sync=this.sync,space=sync.config().space;
    const rows=sync.sql(`SELECT m.*,a.baseline,a.copy_entity,e.snapshot,r.revision AS remote_revision
      FROM memory_sync_copy_sources a
      JOIN memory_sync_entities e ON e.space=a.space AND e.entity='memory:'||a.copy_entity
      JOIN shared_memories m ON m.id=e.local_id AND m.project_id=a.new_project_id
      LEFT JOIN memory_sync_remote_edit_marks r ON r.space=e.space AND r.entity=e.entity AND r.local_id=m.id
      WHERE a.space=? AND a.source_user_edited=1 AND m.user_edited=1 AND a.baseline IS NOT NULL`).all(space);
    for(const row of rows){
      if(material(row)!==row.baseline)continue;
      // Old v2 flattened source and local edits into one flag. Only correct the flag on
      // a positively identified, unmodified remote revision. Later local edits retain it.
      const initial=row.id===row.copy_entity&&row.revision===1&&JSON.parse(row.snapshot)?.user_edited===true;
      if(!initial&&row.remote_revision!==row.revision)continue;
      sync.sql('UPDATE shared_memories SET user_edited=0,source_user_edited=1 WHERE id=?').run(row.id);
    }
  }
}