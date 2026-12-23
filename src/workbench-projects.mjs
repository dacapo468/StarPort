import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function migratedId(...parts) {
  const h = hash(['starport-workbench-v1', ...parts]);
  return [h.slice(0,8), h.slice(8,12), '8'+h.slice(13,16), 'a'+h.slice(17,20), h.slice(20,32)].join('-');
}
// Copies made from a legacy folder keep this ID shape on every synced computer.
export const isMigratedId = id => id[14] === '8';
const missing = () => Object.assign(new Error('工作台项目不存在'), {status:404});
const fingerprint = row => hash([row.kind,row.title,row.content,row.status,row.origin,row.evidence,row.source_title,row.source_provider]);
export {fingerprint as legacyMemoryFingerprint};
// A deduplicated source can point at another source's real copy, or merely at
// a pre-existing independent note. Only the first destination has an ownership baseline.
export const provenLegacyDestination = `EXISTS (SELECT 1 FROM legacy_memory_copies owner
  WHERE owner.new_project_id=c.new_project_id AND owner.new_memory_id=c.new_memory_id
    AND owner.copied_hash<>'' AND owner.source_hash<>'kept-deletion')`;
const candidateBase = row => hash([row.kind,row.title,row.content,row.project_id]);
const rulesLimit = 12000;
export const legacyCopyFingerprint = row => hash([fingerprint(row),row.revision,!!row.user_edited]);
function boundedRules(value) {
  if(!value||value.length<=rulesLimit)return value;
  // Older E versions joined complete source documents with blank lines. Keep
  // complete paragraphs active; the exact document is available for review.
  const end=value.lastIndexOf('\n\n',rulesLimit);
  return end<0?'':value.slice(0,end);
}
function assembleRules(base, sources) {
  const overflow=new Set();
  function assemble(field, initial) {
    const parts=initial?[initial]:[];
    const included=new Set(parts);
    let length=initial?.length||0;
    for(const source of sources) {
      const text=source[field];
      if(!text||included.has(text))continue;
      const next=length+(parts.length?2:0)+text.length;
      if(next>rulesLimit){overflow.add(source.old_project_id);continue;}
      parts.push(text);included.add(text);length=next;
    }
    return parts.length?parts.join('\n\n'):initial;
  }
  return {content:assemble('content',base.base_content),pending_content:assemble('pending_content',base.base_pending),overflow};
}
const sameRules=(a,b)=>a.content===b.content&&a.pending_content===b.pending_content;
const changeHash=r=>hash([r.old_project_id,r.new_project_id,r.previous_content,r.previous_pending_content,r.content,r.pending_content]);

export class WorkbenchProjects {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    store.memory.atomic(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS workbench_projects (
        id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        folders TEXT NOT NULL DEFAULT '[]', manual_review INTEGER NOT NULL DEFAULT 0)`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS legacy_project_links(
        old_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        new_project_id TEXT NOT NULL REFERENCES workbench_projects(id) ON DELETE CASCADE,
        evidence TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(old_project_id,new_project_id));
        CREATE TABLE IF NOT EXISTS legacy_memory_copies(
        old_project_id TEXT NOT NULL, old_memory_id TEXT NOT NULL, new_project_id TEXT NOT NULL,
        new_memory_id TEXT NOT NULL, source_hash TEXT NOT NULL, copied_hash TEXT NOT NULL,
        PRIMARY KEY(old_project_id,old_memory_id,new_project_id),
        FOREIGN KEY(old_project_id,new_project_id) REFERENCES legacy_project_links ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS legacy_memory_destination ON legacy_memory_copies(new_project_id,new_memory_id);
        CREATE TABLE IF NOT EXISTS legacy_requirement_copies(
        old_project_id TEXT NOT NULL, new_project_id TEXT NOT NULL, content TEXT NOT NULL, pending_content TEXT, overflow INTEGER NOT NULL,
        PRIMARY KEY(old_project_id,new_project_id),
        FOREIGN KEY(old_project_id,new_project_id) REFERENCES legacy_project_links ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS legacy_requirement_history(
        id TEXT PRIMARY KEY,new_project_id TEXT NOT NULL REFERENCES workbench_projects(id) ON DELETE CASCADE,
        content TEXT NOT NULL,pending_content TEXT,created TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS legacy_requirement_merges(
        new_project_id TEXT PRIMARY KEY REFERENCES workbench_projects(id) ON DELETE CASCADE,
        base_content TEXT NOT NULL,base_pending TEXT,diverged INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS legacy_requirement_changes(
        old_project_id TEXT NOT NULL,new_project_id TEXT NOT NULL,previous_content TEXT NOT NULL,previous_pending_content TEXT,
        content TEXT NOT NULL,pending_content TEXT,PRIMARY KEY(old_project_id,new_project_id),
        FOREIGN KEY(old_project_id,new_project_id) REFERENCES legacy_project_links ON DELETE CASCADE);`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS legacy_deleted_copies(
        old_project_id TEXT NOT NULL,source_name TEXT NOT NULL,source_workspace TEXT NOT NULL,old_memory_id TEXT NOT NULL,
        new_project_id TEXT NOT NULL REFERENCES workbench_projects(id) ON DELETE CASCADE,new_memory_id TEXT NOT NULL,
        detected_revision INTEGER NOT NULL,detected_status TEXT NOT NULL,decision TEXT NOT NULL CHECK(decision IN ('pending','keep','delete')),
        PRIMARY KEY(old_project_id,old_memory_id,new_project_id,new_memory_id))`);
      const columns = this.db.prepare('PRAGMA table_info(chats)').all();
      for (const [name,initial] of [['world_visible',1],['project_bound',0],['follow_project',0]]) {
        if (!columns.some(c => c.name === name)) this.db.exec('ALTER TABLE chats ADD COLUMN '+name+' INTEGER NOT NULL DEFAULT '+initial);
      }
      const previouslyMigrated=store.setting('workbench.migrated',false);
      if (!previouslyMigrated) {
        const rooms=store.rooms();
        this.migrateRooms(rooms);
        store.setSetting('workbench.projectOrder',rooms.map(room=>migratedId('room',room.id)));
        this.db.exec("UPDATE chats SET project_id=NULL,project_bound=1 WHERE project_bound=0 AND json_extract(options,'$.desk') IS NULL");
        store.setSetting('workbench.migrated',true);
      }
      if (!store.setting('workbench.legacyLedger',false)) {
        if(previouslyMigrated)this.recoverLegacyLinks();
        store.setSetting('workbench.legacyLedger',true);
      }
      if(!store.setting('workbench.projectScopesV2',false)){
        const order=new Set(store.setting('workbench.projectOrder',[]));
        const removed=new Set();
        const pending=this.db.prepare('SELECT 1 FROM chats WHERE group_id=? AND project_bound=0 AND project_id IS NULL LIMIT 1');
        const rooms=store.rooms().filter(room=>{
          const id=this.migratedRoomId(room.id);
          if(order.has(id)&&!this.get(id)){
            removed.add(room.id);
            return false;
          }
          return pending.get(room.id);
        });
        if(rooms.length)this.migrateRooms(rooms,null,{onlyUnbound:true});
        this.db.prepare(`UPDATE chats SET project_bound=1,follow_project=0
          WHERE project_bound=0 AND json_extract(options,'$.desk') IS NULL
          AND (project_id IS NULL OR project_id IN (SELECT id FROM workbench_projects))
          AND (group_id IS NULL OR group_id NOT IN (SELECT value FROM json_each(?)))`)
          .run(JSON.stringify([...removed]));
        store.setSetting('workbench.projectScopesV2',true);
      }
      // SQLite length() counts code points. A valid editor budget counts UTF-16
      // units, so include rows with astral characters in the candidate scan.
      const candidates=this.db.prepare(`SELECT p.id FROM workbench_projects p JOIN context_instructions r ON r.scope='project:'||p.id
        WHERE length(r.content)>? OR length(r.pending_content)>?`).all(rulesLimit/2,rulesLimit/2);
      for(const {id} of candidates)this.repairRequirements(id);
    });
  }
  initializeRosters() {
    this.store.memory.atomic(()=>{
      this.db.exec(`CREATE TABLE IF NOT EXISTS project_members (
        group_id TEXT NOT NULL REFERENCES workbench_projects(id) ON DELETE CASCADE,
        companion_id TEXT NOT NULL REFERENCES companions(id) ON DELETE CASCADE,added TEXT NOT NULL,
        memory_read INTEGER NOT NULL DEFAULT 1,memory_propose INTEGER NOT NULL DEFAULT 0,
        member_config TEXT,sort_order INTEGER,PRIMARY KEY(group_id,companion_id));`);
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS forget_project_direct_gears AFTER DELETE ON workbench_projects BEGIN
        DELETE FROM last_direct_gears WHERE scope_id=OLD.id; END;`);
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS forget_project_collab_seats AFTER DELETE ON workbench_projects BEGIN
        DELETE FROM last_collab_seats WHERE scope_id=OLD.id; END;`);
      if(!this.store.setting('workbench.directGearScopesV2',false)){
        for(const room of this.store.rooms()){
          const scope=this.migratedRoomId(room.id);
          if(this.get(scope))this.db.prepare(`INSERT OR IGNORE INTO last_direct_gears
            SELECT ?,companion_id,gear_id FROM last_direct_gears WHERE scope_id=?`).run(scope,room.id);
        }
        this.store.setSetting('workbench.directGearScopesV2',true);
      }
      if(this.store.setting('workbench.rostersMigrated',false))return;
      for(const room of this.store.rooms()){
        const id=migratedId('room',room.id);
        if(!this.get(id))continue;
        this.db.prepare('INSERT INTO project_members SELECT ?,companion_id,added,memory_read,memory_propose,member_config,sort_order FROM room_members WHERE group_id=?').run(id,room.id);
      }
      this.store.setSetting('workbench.rostersMigrated',true);
    });
  }
  migrateKnowledge(){
    this.store.memory.atomic(()=>{
      this.db.exec('DROP TRIGGER IF EXISTS knowledge_follow_room');
      const matches=this.db.prepare('SELECT id FROM knowledge_folders WHERE scope=? AND owner=? AND canonical=?');
      const update=this.db.prepare('UPDATE knowledge_folders SET scope=?,owner=? WHERE id=?');
      const remove=this.db.prepare('DELETE FROM knowledge_folders WHERE id=?');
      for(const row of this.db.prepare("SELECT * FROM knowledge_folders WHERE scope='room'").all()){
        const projectId=this.migratedRoomId(row.owner);
        if(this.get(projectId)){
          if(matches.get('project',projectId,row.canonical))remove.run(row.id);
          else update.run('project',projectId,row.id);
          continue;
        }
        // A detached legacy group has no project. Preserve its mounted
        // reference on each conversation that originally used it.
        const chats=this.db.prepare("SELECT id FROM chats WHERE group_id=? AND json_extract(options,'$.desk') IS NULL").all(row.owner);
        const insert=this.db.prepare("INSERT OR IGNORE INTO knowledge_folders VALUES(?,'chat',?,?,?,?,?)");
        for(const {id} of chats){
          if(!matches.get('chat',id,row.canonical))insert.run(migratedId('knowledge',id,row.id),id,row.path,row.canonical,row.name,row.created);
        }
        // Keep an orphaned attachment for migration recovery if every owner was removed.
        if(chats.length)remove.run(row.id);
      }
    });
  }
  link(source,id,evidence) {
    this.db.prepare('INSERT OR IGNORE INTO legacy_project_links VALUES(?,?,?,?)').run(source,id,evidence,new Date().toISOString());
  }
  legacyMemories(source) {
    return this.db.prepare('SELECT * FROM shared_memories WHERE project_id=? ORDER BY created,id').all(source);
  }
  sourceCopies(source,id) {
    return new Map(this.db.prepare('SELECT * FROM legacy_memory_copies WHERE old_project_id=? AND new_project_id=?').all(source,id).map(row=>[row.old_memory_id,row]));
  }
  preserveSharedCopyOwnership(source,copy=null) {
    // The primary source mapping is about to be cleared. A sibling that reused
    // its copy still owns that destination, without gaining an editable baseline.
    this.db.prepare(`UPDATE legacy_memory_copies AS c SET copied_hash='shared-copy'
      WHERE c.copied_hash='' AND c.source_hash<>'kept-deletion' AND EXISTS (
        SELECT 1 FROM legacy_memory_copies owner WHERE owner.old_project_id=?
        AND (? IS NULL OR owner.new_memory_id=?) AND owner.new_project_id=c.new_project_id
        AND owner.new_memory_id=c.new_memory_id AND owner.copied_hash<>'' AND owner.source_hash<>'kept-deletion')`)
      .run(source,copy,copy);
  }
  rememberDeletedProject(source) {
    // Capture the source identity and each outstanding decision inside the same
    // transaction as the v1 project tombstone, before its ownership links cascade.
    this.preserveSharedCopyOwnership(source);
    this.db.prepare(`INSERT OR IGNORE INTO legacy_deleted_copies
      SELECT p.id,p.name,p.workspace,c.old_memory_id,c.new_project_id,m.id,m.revision,m.status,
        CASE WHEN c.source_hash='kept-deletion' THEN 'keep' ELSE 'pending' END
      FROM legacy_memory_copies c JOIN projects p ON p.id=c.old_project_id
      JOIN shared_memories m ON m.id=c.new_memory_id AND m.project_id=c.new_project_id
      WHERE c.old_project_id=? AND (c.source_hash='kept-deletion' OR ${provenLegacyDestination})
      AND NOT EXISTS(SELECT 1 FROM shared_memories o WHERE o.id=c.old_memory_id AND o.project_id=p.id)`).run(source);
  }
  deletedSources(targetId=null,sourceId=null) {
    const rows=this.db.prepare(`SELECT d.old_project_id AS id,MAX(d.source_name) AS name,MAX(d.source_workspace) AS workspace,
      COUNT(*) FILTER (WHERE d.decision='pending' AND m.id IS NOT NULL) AS deleted_count
      FROM legacy_deleted_copies d LEFT JOIN shared_memories m ON m.id=d.new_memory_id AND m.project_id=d.new_project_id
      WHERE NOT EXISTS(SELECT 1 FROM projects p WHERE p.id=d.old_project_id) AND (? IS NULL OR d.new_project_id=?)
        AND (? IS NULL OR d.old_project_id=?) GROUP BY d.old_project_id HAVING ? IS NOT NULL OR deleted_count>0`)
      .all(targetId,targetId,sourceId,sourceId,sourceId);
    return rows.map(row=>({...row,source_deleted:true,confirmed_count:0,candidate_count:0,conflict_count:0,has_requirements:false}));
  }
  deletedCopies(source,id) {
    return this.db.prepare(`SELECT c.old_memory_id,m.id,m.title,m.content,m.status,m.revision,m.revision AS detected_revision,m.status AS detected_status
      FROM legacy_memory_copies c JOIN shared_memories m ON m.id=c.new_memory_id AND m.project_id=c.new_project_id
      WHERE c.old_project_id=? AND c.new_project_id=? AND c.source_hash<>'kept-deletion' AND ${provenLegacyDestination} AND NOT EXISTS
      (SELECT 1 FROM shared_memories old WHERE old.id=c.old_memory_id AND old.project_id=c.old_project_id)
      AND NOT EXISTS(SELECT 1 FROM legacy_deleted_copies d WHERE d.old_project_id=c.old_project_id AND d.new_project_id=c.new_project_id
        AND d.old_memory_id=c.old_memory_id AND d.new_memory_id=c.new_memory_id)
      UNION ALL SELECT d.old_memory_id,m.id,m.title,m.content,m.status,m.revision,d.detected_revision,d.detected_status
      FROM legacy_deleted_copies d JOIN shared_memories m ON m.id=d.new_memory_id AND m.project_id=d.new_project_id
      WHERE d.old_project_id=? AND d.new_project_id=? AND d.decision='pending' ORDER BY title,id`).all(source,id,source,id);
  }
  resolveDeletion(source,{project_id:id,old_memory_id:original,id:copy,revision,action}) {
    if(!['keep','delete'].includes(action))throw new Error('请选择保留或删除副本');
    if(!this.get(id))throw missing();
    return this.store.memory.atomic(()=>{
      const row=this.deletedCopies(source,id).find(r=>r.old_memory_id===original&&r.id===copy);
      if(!row||row.revision!==revision)throw Object.assign(new Error('这项差异已改变，请刷新后核对'),{status:409});
      this.preserveSharedCopyOwnership(source,copy);
      this.db.prepare("UPDATE legacy_deleted_copies SET decision=? WHERE old_project_id=? AND old_memory_id=? AND new_project_id=? AND new_memory_id=? AND decision='pending'").run(action,source,original,id,copy);
      if(action==='keep'){
        this.db.prepare("UPDATE legacy_memory_copies SET source_hash='kept-deletion',copied_hash='' WHERE old_project_id=? AND old_memory_id=? AND new_project_id=?").run(source,original,id);
        return {ok:true,deleted:false};
      }
      this.db.prepare('DELETE FROM legacy_memory_copies WHERE old_project_id=? AND old_memory_id=? AND new_project_id=?').run(source,original,id);
      const other=this.db.prepare(`SELECT 1 FROM legacy_memory_copies WHERE new_project_id=? AND new_memory_id=?
        UNION ALL SELECT 1 FROM legacy_deleted_copies WHERE new_project_id=? AND new_memory_id=? AND decision<>'delete' LIMIT 1`).get(id,copy,id,copy);
      if(!other)this.store.memory.remove(copy,revision,{legacyDeletion:true});
      return {ok:true,deleted:!other};
    });
  }
  remoteMemoryConflicts(space,source=null,target=null) {
    if(!space||!this.hasTable('memory_sync_copy_sources'))return [];
    // The legacy entity can have two heads before it has any local memory row.
    // The v2 copy's local row is addressed through its own entity mapping.
    return this.db.prepare(`SELECT p.old_project_id,p.new_project_id,COALESCE(src.local_id,p.source_entity) AS old_memory_id,
      m.id,m.title,m.content,m.status,m.user_edited,src.entity
      FROM memory_sync_copy_sources p JOIN memory_sync_entities src
        ON src.space=p.space AND src.entity='memory:'||p.source_entity AND src.conflict=1
      JOIN memory_sync_entities dst ON dst.space=p.space AND dst.entity='memory:'||p.copy_entity
      JOIN shared_memories m ON m.id=dst.local_id AND m.project_id=p.new_project_id
      WHERE p.space=? AND (? IS NULL OR p.old_project_id=?) AND (? IS NULL OR p.new_project_id=?)
      AND EXISTS(SELECT 1 FROM memory_sync_changes history WHERE history.space=p.space AND history.entity=src.entity
        AND json_extract(history.payload,'$.version')=1 AND json_extract(history.payload,'$.value.project_id')=p.old_project_id)
      ORDER BY m.title,src.entity`).all(space,source,source,target,target);
  }
  blockedMemoryIds(direct) {
    const space=this.store.setting('memory.sync',{})?.space;
    if(!direct){
      if(!space||!this.hasTable('memory_sync_entities'))return new Set();
      direct=new Set(this.db.prepare("SELECT local_id FROM memory_sync_entities WHERE space=? AND conflict=1 AND entity LIKE 'memory:%'").all(space).map(row=>row.local_id));
    }
    if(!direct.size)return direct;
    // A v1 conflict also applies to inherited copies until their owner edits them independently.
    const copies=this.db.prepare(`SELECT DISTINCT m.id FROM legacy_memory_copies c
      JOIN shared_memories m ON m.id=c.new_memory_id AND m.project_id=c.new_project_id
      WHERE m.user_edited=0 AND c.source_hash<>'kept-deletion' AND ${provenLegacyDestination}
      AND c.old_memory_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...direct]));
    for(const {id} of copies)direct.add(id);
    for(const row of this.remoteMemoryConflicts(space))if(!row.user_edited)direct.add(row.id);
    return direct;
  }
  memoryConflicts(source,target,includeVersions=true) {
    const sync=this.store.memorySync,space=this.store.setting('memory.sync',{})?.space;
    if(!space||!this.hasTable('memory_sync_entities'))return [];
    const local=this.db.prepare(`SELECT c.old_memory_id,m.id,m.title,m.content,m.status,m.user_edited,s.entity
      FROM legacy_memory_copies c JOIN shared_memories m ON m.id=c.new_memory_id AND m.project_id=c.new_project_id
      JOIN memory_sync_entities s ON s.local_id=c.old_memory_id AND s.space=? AND s.conflict=1 AND s.entity LIKE 'memory:%'
      WHERE c.old_project_id=? AND c.new_project_id=? AND c.source_hash<>'kept-deletion' AND ${provenLegacyDestination}
      ORDER BY m.title,c.old_memory_id`).all(space,source,target);
    const combined=new Map();
    for(const row of [...local,...this.remoteMemoryConflicts(space,source,target)])combined.set(row.entity+'@'+row.id,row);
    const rows=[...combined.values()];
    if(!includeVersions)return rows;
    const persisted=this.db.prepare(`SELECT h.payload FROM memory_sync_entities s JOIN json_each(s.heads) head
      JOIN memory_sync_changes h ON h.space=s.space AND h.id=head.value AND h.entity=s.entity WHERE s.space=? AND s.entity=?`);
    return rows.map(({entity,...row})=>({...row,versions:(sync?.heads?.(entity)||persisted.all(space,entity).map(h=>JSON.parse(h.payload)))
      .filter(op=>op.version===1&&(!op.value||op.value.project_id===source))
      .map(op=>({id:op.id,deviceName:op.deviceName,title:op.value?.title||'',content:op.value?.content||'',deleted:op.value===null}))}));
  }
  legacyProjects(targetId=null) {
    const projects=[];
    const blocked=this.store.memorySync?.blockedMemoryIds()||new Set();
    const space=this.store.setting('memory.sync',{})?.space;
    const remote=space&&this.hasTable('memory_sync_copy_sources')?this.db.prepare(`SELECT p.old_project_id,p.new_project_id,
      COALESCE(s.local_id,p.source_entity) AS old_memory_id FROM memory_sync_copy_sources p
      LEFT JOIN memory_sync_entities s ON s.space=p.space AND s.entity='memory:'||p.source_entity
      WHERE p.space=?`).all(space):[];
    for(const project of this.store.projects()) {
      const rows=this.legacyMemories(project.id),rules=this.store.instructions.get(project.id);
      const localLinks=this.db.prepare('SELECT new_project_id FROM legacy_project_links WHERE old_project_id=?').all(project.id);
      const remoteLinks=remote.filter(p=>p.old_project_id===project.id);
      const targets=new Set([...localLinks,...remoteLinks].map(p=>p.new_project_id));
      const changed=new Set();
      let hasRules=false,deletedCount=0,conflictCount=0;
      for(const id of targets.size?targets:[null]) {
        if(targetId&&id&&targetId!==id)continue;
        if(id)deletedCount+=this.deletedCopies(project.id,id).length;
        if(id)conflictCount+=this.memoryConflicts(project.id,id,false).length;
        const copies=this.sourceCopies(project.id,id);
        const received=new Set(remoteLinks.filter(p=>p.new_project_id===id).map(p=>p.old_memory_id));
        for(const row of rows){
          const copy=copies.get(row.id);
          if(!copy&&received.has(row.id))continue;
          if(copy?.source_hash!==fingerprint(row))changed.add(row.id);
          else if((blocked.has(row.id)||this.syncRow(row.id)?.conflict)&&this.db.prepare(`SELECT 1 FROM legacy_memory_copies c
            JOIN shared_memories m ON m.id=c.new_memory_id AND m.project_id=c.new_project_id WHERE c.old_memory_id=? AND c.new_project_id=?
            AND m.status='confirmed' AND ${provenLegacyDestination}`).get(row.id,id))changed.add(row.id);
        }
        const prior=this.db.prepare('SELECT content,pending_content FROM legacy_requirement_copies WHERE old_project_id=? AND new_project_id=?').get(project.id,id);
        if(rules.content!==(prior?.content||'')||rules.pending_content!==(prior?.pending_content??null))hasRules=true;
      }
      if(changed.size||hasRules||deletedCount||conflictCount)projects.push({...project,conflict_count:conflictCount,deleted_count:deletedCount,confirmed_count:rows.filter(r=>changed.has(r.id)&&r.status==='confirmed').length,
        candidate_count:rows.filter(r=>changed.has(r.id)&&r.status==='candidate').length,has_requirements:hasRules});
    }
    const combined=projects.concat(this.deletedSources(targetId));
    const missingSources=new Map();
    const present=new Set(projects.map(p=>p.id));
    for(const {old_project_id:id} of this.remoteMemoryConflicts(space,null,targetId))
      if(!present.has(id))missingSources.set(id,(missingSources.get(id)||0)+1);
    for(const [id,count] of missingSources){
      const archived=combined.find(p=>p.id===id);
      if(archived){archived.conflict_count=count;continue;}
      const last=this.db.prepare(`SELECT json_extract(payload,'$.value.name') AS name FROM memory_sync_changes
        WHERE space=? AND entity=? AND json_extract(payload,'$.version')=1 AND json_extract(payload,'$.value.name') IS NOT NULL
        ORDER BY rowid DESC LIMIT 1`).get(space,'project:'+id);
      combined.push({id,name:last?.name||id,workspace:'',source_unavailable:true,conflict_count:count,
        confirmed_count:0,candidate_count:0,deleted_count:0,has_requirements:false});
    }
    return combined;
  }
  requirementSources(id) {
    const sources=this.db.prepare('SELECT c.old_project_id,p.name,c.content,c.pending_content FROM legacy_requirement_copies c JOIN projects p ON p.id=c.old_project_id WHERE c.new_project_id=? AND c.overflow=1 ORDER BY p.name,p.id').all(id);
    const history=this.db.prepare('SELECT h.id,p.name,h.content,h.pending_content,h.created FROM legacy_requirement_history h JOIN projects p ON p.id=h.new_project_id WHERE h.new_project_id=? ORDER BY h.created,h.id').all(id);
    const changes=this.db.prepare('SELECT c.*,p.name FROM legacy_requirement_changes c JOIN projects p ON p.id=c.old_project_id WHERE c.new_project_id=? ORDER BY p.name,p.id').all(id)
      .map(row=>({...row,kind:'change',change_hash:changeHash(row)}));
    return [...changes,...sources,...history];
  }
  repairRequirements(id) {
    const original=this.store.instructions.get(id);
    const content=boundedRules(original.content),pending=boundedRules(original.pending_content);
    if(content===original.content&&pending===original.pending_content)return original;
    const now=new Date().toISOString(),key=migratedId('requirements-history',id,original.content,original.pending_content);
    this.db.prepare('INSERT OR IGNORE INTO legacy_requirement_history VALUES(?,?,?,?,?)').run(key,id,original.content,original.pending_content,original.updated||now);
    this.db.prepare('UPDATE context_instructions SET content=?,pending_content=?,revision=revision+1,updated=? WHERE scope=?')
      .run(content,pending,now,original.scope);
    return this.store.instructions.get(id);
  }
  mergeRequirements(source,id) {
    const incoming=this.store.instructions.get(source),target=this.repairRequirements(id);
    const select=this.db.prepare('SELECT * FROM legacy_requirement_copies WHERE new_project_id=? ORDER BY rowid');
    const snapshots=select.all(id),prior=snapshots.find(r=>r.old_project_id===source);
    if(!prior&&!incoming.content&&!incoming.pending_content||prior&&sameRules(prior,incoming))return;
    let base=this.db.prepare('SELECT * FROM legacy_requirement_merges WHERE new_project_id=?').get(id);
    if(!base) {
      // Previous releases saved each contribution but not the pre-merge document.
      // Only a fully reconstructed document can be replaced without involving its owner.
      base=snapshots.length?{base_content:'',base_pending:null}:{base_content:target.content,base_pending:target.pending_content};
      this.db.prepare('INSERT INTO legacy_requirement_merges VALUES(?,?,?,0)').run(id,base.base_content,base.base_pending);
    }
    const diverged=base.diverged||!sameRules(target,assembleRules(base,snapshots));
    this.db.prepare(`INSERT INTO legacy_requirement_copies VALUES(?,?,?,?,0) ON CONFLICT(old_project_id,new_project_id)
      DO UPDATE SET content=excluded.content,pending_content=excluded.pending_content,overflow=0`).run(source,id,incoming.content,incoming.pending_content);
    if(diverged) {
      this.db.prepare('UPDATE legacy_requirement_merges SET diverged=1 WHERE new_project_id=?').run(id);
      const pending=this.db.prepare('SELECT previous_content AS content,previous_pending_content AS pending_content FROM legacy_requirement_changes WHERE old_project_id=? AND new_project_id=?').get(source,id);
      if(pending&&sameRules(pending,incoming)){
        this.db.prepare('DELETE FROM legacy_requirement_changes WHERE old_project_id=? AND new_project_id=?').run(source,id);
        return;
      }
      this.db.prepare(`INSERT INTO legacy_requirement_changes VALUES(?,?,?,?,?,?) ON CONFLICT(old_project_id,new_project_id)
        DO UPDATE SET content=excluded.content,pending_content=excluded.pending_content`)
        .run(source,id,prior?.content||'',prior?.pending_content??null,incoming.content,incoming.pending_content);
      return;
    }
    const result=assembleRules(base,select.all(id));
    if(!sameRules(target,result))this.db.prepare('INSERT OR REPLACE INTO context_instructions VALUES(?,?,?,?,?)')
      .run('project:'+id,result.content,target.revision+1,result.pending_content,new Date().toISOString());
    this.db.prepare('UPDATE legacy_requirement_copies SET overflow=0 WHERE new_project_id=? AND overflow<>0').run(id);
    const saveOverflow=this.db.prepare('UPDATE legacy_requirement_copies SET overflow=1 WHERE old_project_id=? AND new_project_id=?');
    for(const oldId of result.overflow)saveOverflow.run(oldId,id);
  }
  resolveRequirementChange(id,source,decision) {
    if(!this.get(id))throw missing();
    if(!decision||!['keep','merge'].includes(decision.decision))throw new Error('项目规范审核操作无效');
    return this.store.memory.atomic(()=>{
      const target=this.store.instructions.get(id);
      const delta=this.db.prepare('SELECT * FROM legacy_requirement_changes WHERE old_project_id=? AND new_project_id=?').get(source,id);
      const observed=this.db.prepare('SELECT * FROM legacy_requirement_copies WHERE old_project_id=? AND new_project_id=?').get(source,id);
      if(!delta||!observed||target.revision!==decision.revision||changeHash(delta)!==decision.change_hash||!sameRules(this.store.instructions.get(source),observed))
        throw Object.assign(new Error('项目规范已改变，请刷新后重试'),{status:409});
      if(decision.decision==='merge')this.store.instructions.update(id,{revision:target.revision,content:decision.content});
      this.db.prepare('DELETE FROM legacy_requirement_changes WHERE old_project_id=? AND new_project_id=?').run(source,id);
      const result=this.store.instructions.get(id);
      const base=this.db.prepare('SELECT * FROM legacy_requirement_merges WHERE new_project_id=?').get(id);
      const snapshots=this.db.prepare('SELECT * FROM legacy_requirement_copies WHERE new_project_id=? ORDER BY rowid').all(id);
      if(base&&sameRules(result,assembleRules(base,snapshots))&&!this.db.prepare('SELECT 1 FROM legacy_requirement_changes WHERE new_project_id=?').get(id))
        this.db.prepare('UPDATE legacy_requirement_merges SET diverged=0 WHERE new_project_id=?').run(id);
      return result;
    });
  }
  claim(source,id) {
    if(!this.get(id)||!this.store.project(source)||this.get(source))throw missing();
    const linked=this.db.prepare('SELECT 1 FROM legacy_project_links WHERE old_project_id=? AND new_project_id=?').get(source,id);
    if(!linked&&!this.legacyProjects().some(p=>p.id===source))throw missing();
    return this.store.memory.atomic(()=>{
      this.link(source,id,'claim');
      this.copyMemories([source],id);
      this.mergeRequirements(source,id);
      this.store.memory.bump();
      return {ok:true};
    });
  }
  list() {
    const placed=new Map(this.store.setting('workbench.projectOrder',[]).map((id,index)=>[id,index]));
    return this.db.prepare('SELECT p.*,w.folders,w.manual_review FROM workbench_projects w JOIN projects p USING(id) ORDER BY p.created,p.id').all()
      .map(p=>this.decode(p)).sort((a,b)=>(placed.get(a.id)??Infinity)-(placed.get(b.id)??Infinity));
  }
  decode(p) {
    if (!p) return null;
    const {folders,...project}=p;
    return {...project,workspaces:JSON.parse(folders),manual_review:!!p.manual_review};
  }
  get(id) {
    return this.decode(this.db.prepare('SELECT p.*,w.folders,w.manual_review FROM workbench_projects w JOIN projects p USING(id) WHERE p.id=?').get(id));
  }
  validate({name,workspace,workspaces,manual_review}) {
    if (typeof name!=='string'||!name.trim()||name.trim().length>120) throw new Error('项目名称应为 1–120 字符');
    if (!Array.isArray(workspaces)||workspaces.length>24||workspaces.some(p=>typeof p!=='string'||!isAbsolute(p)||p.includes('\0'))) throw new Error('项目文件夹无效');
    if (typeof manual_review!=='boolean') throw new Error('项目记忆审核设置无效');
    if (workspace!==undefined && (typeof workspace!=='string'||workspace&&(!isAbsolute(workspace)||workspace.includes('\0'))))throw new Error('主目录无效');
    return this.store._dedupFolders([workspace,...workspaces]);
  }
  create({name,workspaces=[],workspace=workspaces[0]||'',manual_review=false},id=randomUUID(),created=new Date().toISOString()) {
    const dirs=this.validate({name,workspace,workspaces,manual_review});
    return this.store.memory.atomic(()=>{
      this.db.prepare('INSERT INTO projects(id,name,workspace,created) VALUES(?,?,?,?)').run(id,name.trim(),workspace,created);
      this.db.prepare('INSERT INTO workbench_projects VALUES(?,?,?)').run(id,JSON.stringify(dirs),Number(manual_review));
      return this.get(id);
    });
  }
  update(id,patch) {
    const old=this.get(id); if (!old) throw missing();
    const next={...old,...patch};
    if(!Object.hasOwn(patch,'workspace')&&Array.isArray(patch.workspaces))next.workspace=patch.workspaces[0]||'';
    const dirs=this.validate(next);
    return this.store.archives.batch(()=>this.store.memory.atomic(()=>{
      this.db.prepare('UPDATE projects SET name=?, workspace=? WHERE id=?').run(next.name.trim(),next.workspace,id);
      this.db.prepare('UPDATE workbench_projects SET folders=?,manual_review=? WHERE id=?').run(JSON.stringify(dirs),Number(next.manual_review),id);
      if (old.workspace!==next.workspace || JSON.stringify(old.workspaces)!==JSON.stringify(dirs)) {
        for (const chat of this.db.prepare('SELECT id FROM chats WHERE project_id=? AND follow_project=1').all(id)) this.folders(chat.id,null);
      }
      return this.get(id);
    }));
  }
  folders(id,folders,primary) {
    const chat=this.store.chat(id);
    if (!chat?.project_bound) throw new Error('对话不属于工作台');
    const project=this.get(chat.project_id);
    const dirs=folders??project?.workspaces??[];
    const workspace=folders===null?project?.workspace||'':primary??dirs[0]??'';
    const mounts=this.validate({name:'chat',workspace,workspaces:dirs,manual_review:false});
    return this.store.updateChat(id,{workspace,_keepFoldersList:mounts,follow_project:Number(folders===null&&!!chat.project_id)});
  }
  reorder(id,before) {
    this.store.reorder(()=>this.list().map(p=>p.id),id,before,'项目不存在',ids=>this.store.setSetting('workbench.projectOrder',ids));
  }
  moveChat(id,projectId) {
    const chat=this.store.chat(id);
    if(!chat?.project_bound||chat.options?.desk)throw missing();
    const project=projectId===null?null:this.get(projectId);
    if(projectId!==null&&!project)throw missing();
    return this.store.archives.batch(()=>this.store.memory.atomic(()=>{
      if(chat.project_id!==projectId)this.db.prepare("DELETE FROM sessions WHERE chat_id=? OR chat_id IN (SELECT id FROM chats WHERE json_extract(options,'$.desk.parentChatId')=?)").run(id,id);
      const patch={project_id:projectId};
      if(chat.follow_project&&project)Object.assign(patch,{workspace:project.workspace,_keepFoldersList:project.workspaces,follow_project:1});
      this.store.updateChat(id,patch);
      // A saved place belongs to the old project; start at the top of the new one.
      if(chat.project_id!==projectId)this.store.touchChatActivity(id);
      if(!project)this.db.prepare('UPDATE chats SET follow_project=0 WHERE id=?').run(id);
      this.store.projectFolders?.sync([id]);
      return this.store.chat(id);
    }));
  }
  remove(id, { mode = 'move', verifyBeforeDelete } = {}) {
    if(!this.get(id))throw missing();
    this.store.archives.batch(()=>this.store.memory.atomic(()=>{
      verifyBeforeDelete?.();
      this.db.prepare("DELETE FROM sessions WHERE chat_id IN (SELECT id FROM chats WHERE project_id=? OR json_extract(options,'$.desk.parentChatId') IN (SELECT id FROM chats WHERE project_id=?))").run(id,id);
      if (mode === 'delete') {
        const chats = this.db.prepare(`SELECT id, world_visible FROM chats
          WHERE project_id=? AND json_extract(options,'$.desk') IS NULL`).all(id);
        const detach = this.db.prepare(`UPDATE chats SET project_bound=0,project_id=NULL,follow_project=0
          WHERE id=? OR json_extract(options,'$.desk.parentChatId')=?`);
        for (const chat of chats) {
          if (chat.world_visible) {
            detach.run(chat.id, chat.id);
          } else {
            this.store.deleteChat(chat.id);
          }
        }
      }
      this.db.prepare('UPDATE chats SET project_id=NULL,follow_project=0 WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM shared_memories WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM context_instructions WHERE scope=?').run('project:'+id);
      if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='last_direct_gears'").get())this.db.prepare('DELETE FROM last_direct_gears WHERE scope_id=?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id=?').run(id);
      this.store.memory.bump();
    }));
    return {ok:true};
  }
  migratedRoomId(roomId) {
    return migratedId('room',roomId);
  }
  migrateRooms(rooms,batch,{onlyUnbound=false}={}) {
    const oldProjects=batch?[...batch.projectIds].map(id=>this.store.project(id)).filter(p=>p&&!this.get(p.id)):this.store.projects();
    const legacy=new Map(oldProjects.map(p=>[p.id,p]));
    for(const room of rooms) {
      const id=room.targetId||migratedId('room',room.id);
      const defaults=room.workspaces||this.store.roomFolders(room.id);
      if(!this.get(id)) {
        this.db.prepare('INSERT INTO projects(id,name,workspace,created) VALUES(?,?,?,?)').run(id,room.name,defaults[0]||'',room.created);
        this.db.prepare('INSERT INTO workbench_projects(id,folders) VALUES(?,?)').run(id,JSON.stringify(defaults));
      }
      const chatSql="SELECT * FROM chats WHERE group_id=? AND json_extract(options,'$.desk') IS NULL"+(onlyUnbound?' AND project_bound=0 AND project_id IS NULL':'');
      const chats=batch?this.db.prepare("SELECT * FROM chats WHERE id IN (SELECT value FROM json_each(?)) AND project_bound=0").all(JSON.stringify(batch.groupChats.get(room.id)||[]))
        :this.db.prepare(chatSql).all(room.id);
      const paths=new Set([...defaults,...chats.map(c=>c.workspace)].filter(Boolean).map(p=>this.store._normFolderKey(p)));
      const sources=new Map();
      for(const p of legacy.values()) {
        if(p.group_id===room.id||batch?.groupProjects.get(room.id)?.includes(p.id))sources.set(p.id,'room');
        else if(p.workspace&&paths.has(this.store._normFolderKey(p.workspace)))sources.set(p.id,'folder');
      }
      for(const chat of chats) {
        if(legacy.has(chat.project_id))sources.set(chat.project_id,'chat');
        const evidenceSql='SELECT project_id FROM shared_memories WHERE source_chat=?';
        const evidence=batch?this.db.prepare(evidenceSql+' AND id IN (SELECT value FROM json_each(?))').all(chat.id,JSON.stringify([...batch.memoryIds]))
          :this.db.prepare(evidenceSql).all(chat.id);
        for(const row of evidence) {
          if(legacy.has(row.project_id))sources.set(row.project_id,'memory');
        }
        const follow=chat.workspace===(defaults[0]||'')&&JSON.stringify(this.store.chatFoldersFromRow(chat))===JSON.stringify(defaults);
        this.db.prepare('UPDATE chats SET project_id=?,project_bound=1,follow_project=? WHERE id=?').run(id,Number(follow),chat.id);
      }
      for(const [source,evidence] of sources)this.link(source,id,evidence);
      this.copyMemories([...sources.keys()],id,batch);
      for(const source of sources.keys())if(!batch||batch.requirementScopes.has('project:'+source))this.mergeRequirements(source,id);
    }
  }
  recoverLegacyLinks() {
    // Older installations didn't record individual copies. Reconstruct only associations
    // with persisted evidence; a changed source must still show up for explicit review.
    const old=this.store.projects(),rooms=this.store.rooms();
    const rowIds=new Map(old.map(p=>[p.id,this.legacyMemories(p.id).map(row=>row.id)]));
    for(const project of this.list()) {
      const room=rooms.find(r=>this.migratedRoomId(r.id)===project.id);
      const destIds=new Set(this.legacyMemories(project.id).map(row=>row.id));
      const dirs=new Set(room?[...this.store.roomFolders(room.id),...this.db.prepare('SELECT workspace FROM chats WHERE group_id=?').all(room.id).map(r=>r.workspace)]
        .filter(Boolean).map(p=>this.store._normFolderKey(p)):[]);
      for(const source of old) {
        const matched=rowIds.get(source.id).some(id=>destIds.has(migratedId(project.id,id)));
        if(!matched&&!(room&&(source.group_id===room.id||source.workspace&&dirs.has(this.store._normFolderKey(source.workspace)))))continue;
        this.link(source.id,project.id,matched?'memory':'folder');
        this.copyMemories([source.id],project.id,null,true);
        const r=this.store.instructions.get(source.id),t=this.store.instructions.get(project.id);
        if((r.content||r.pending_content)&&(!r.content||t.content.includes(r.content))&&(!r.pending_content||t.pending_content?.includes(r.pending_content))) {
          this.db.prepare('INSERT OR IGNORE INTO legacy_requirement_copies VALUES(?,?,?,?,0)').run(source.id,project.id,r.content,r.pending_content);
        }
      }
    }
  }
  syncRow(sourceId) {
    const space=this.store.setting('memory.sync',{})?.space;
    if(!space||!this.hasTable('memory_sync_entities'))return null;
    return this.db.prepare("SELECT entity,conflict FROM memory_sync_entities WHERE space=? AND local_id=? AND entity LIKE 'memory:%' ORDER BY conflict DESC,entity LIMIT 1").get(space,sourceId);
  }
  hasTable(name) {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  }
  copyMemories(sources,id,batch=null,recover=false) {
    if(!sources.length)return;
    const restriction=batch?' AND id IN (SELECT value FROM json_each(?))':'';
    const args=[JSON.stringify(sources)];
    if(batch)args.push(JSON.stringify([...batch.memoryIds]));
    const rows=this.db.prepare('SELECT * FROM shared_memories WHERE project_id IN (SELECT value FROM json_each(?))'+restriction
      +" ORDER BY status='confirmed' DESC,supersedes IS NOT NULL,created,id").all(...args);
    const originals=new Map(rows.map(r=>[r.id,r]));
    const copied=new Map();
    const getCopy=this.db.prepare('SELECT * FROM legacy_memory_copies WHERE old_project_id=? AND old_memory_id=? AND new_project_id=?');
    const byId=this.db.prepare('SELECT * FROM shared_memories WHERE id=? AND project_id=?');
    const byDigest=this.db.prepare('SELECT * FROM shared_memories WHERE digest=?');
    const countOwners=this.db.prepare('SELECT count(*) AS n FROM legacy_memory_copies WHERE new_project_id=? AND new_memory_id=?');
    const ownsCopy=this.db.prepare(`SELECT 1 FROM legacy_memory_copies c WHERE c.new_project_id=? AND c.new_memory_id=? AND ${provenLegacyDestination}`);
    const track=this.db.prepare('INSERT OR REPLACE INTO legacy_memory_copies VALUES(?,?,?,?,?,?)');
    const hasBases=this.hasTable('memory_sync_candidate_bases');
    const baseLookup=hasBases&&this.db.prepare('SELECT hash FROM memory_sync_candidate_bases WHERE id=?');
    const blocked=this.store.memorySync?.blockedMemoryIds()||new Set();
    for(const row of rows) {
      const prior=getCopy.get(row.project_id,row.id,id);
      const sourceHash=fingerprint(row);
      const sync=this.syncRow(row.id);
      const stable=migratedId(id,sync?.entity.slice(7)||row.id);
      const legacyId=migratedId(id,row.id);
      let prev=byId.get(prior?.new_memory_id||stable,id)||byId.get(legacyId,id);
      const conflict=!!sync?.conflict||blocked.has(row.id);
      // Independent project text stays active. The divergent v1 versions remain reviewable.
      if(conflict&&prev&&(prev.user_edited||prior&&!ownsCopy.get(id,prev.id)))continue;
      const rejected=this.store.memory.wasRejected(id,row.content);
      if(prev?.status==='confirmed'&&(conflict||rejected&&prev.content===row.content)){
        this.db.prepare("UPDATE shared_memories SET status='candidate',revision=revision+1,updated=? WHERE id=?").run(new Date().toISOString(),prev.id);
        prev=byId.get(prev.id,id);
        this.store.memory.bump();
      }
      if(rejected){
        track.run(row.project_id,row.id,id,prior?.new_memory_id||stable,sourceHash,prior?.copied_hash||'');
        continue;
      }
      if(prior?.source_hash===sourceHash){
        copied.set(row.id,prev);
        continue;
      }
      const digest=hash([id,row.content]);
      const sameContent=byDigest.get(digest);
      if(recover&&!prev&&!sameContent)continue;

      let supersedes=null,targetRevision=null;
      const oldTarget=originals.get(row.supersedes),target=copied.get(row.supersedes);
      if(oldTarget&&target&&row.target_revision_verified&&oldTarget.project_id===row.project_id&&oldTarget.revision===row.target_revision
        &&target.status==='confirmed'&&oldTarget.status==='confirmed'&&target.kind===oldTarget.kind
        &&target.title===oldTarget.title&&target.content===oldTarget.content) {
        const base=baseLookup&&baseLookup.get(row.id);
        if(!base||base.hash===candidateBase(oldTarget)) {
          supersedes=target.id;
          targetRevision=target.revision;
        }
      }

      const originalChat=row.source_chat&&(!batch||batch.chatIds.has(row.source_chat))&&this.db.prepare('SELECT id,title,project_id,project_bound FROM chats WHERE id=?').get(row.source_chat);
      const sourceChat=originalChat?.project_bound&&originalChat.project_id===id?originalChat:null;
      const sourceMessage=sourceChat&&row.source_message&&this.db.prepare('SELECT id FROM messages WHERE id=? AND chat_id=?').get(row.source_message,sourceChat.id);
      const copy={...row,id:stable,digest,project_id:id,source_chat:sourceChat?.id||null,source_message:sourceMessage?.id||null,source_title:row.source_title||originalChat?.title||null,
        status:conflict?'candidate':row.status,supersedes,target_revision:targetRevision,target_revision_verified:1,review_related_id:null,
        user_edited:0,source_user_edited:Number(!!(row.user_edited||row.source_user_edited))};
      let result=sameContent;
      // A later v1 edit can advance its own untouched v2 copy. An independent edit or
      // another source using the same destination must survive an explicit claim.
      const sole=prev&&(prev.id===stable||prev.id===legacyId)&&countOwners.get(id,prev.id).n<=1;
      const untouched=prior&&prev&&!prev.user_edited&&(prior.copied_hash===legacyCopyFingerprint(prev)||prior.copied_hash===fingerprint(prev));
      const advance=!recover&&untouched&&sole&&(!sameContent||sameContent.id===prev.id);
      // Preserve the baseline of a local fork even when a title-only change shares its digest.
      if(prior&&prev&&!untouched&&sameContent?.id===prev.id){
        copied.set(row.id,prev);
        continue;
      }
      if(advance) {
        const keys=Object.keys(copy).filter(k=>!['id','project_id','created','revision'].includes(k));
        this.db.prepare('UPDATE shared_memories SET '+keys.map(k=>k+'=?').join(',')+',revision=revision+1 WHERE id=?')
          .run(...keys.map(k=>copy[k]),prev.id);
        result=byId.get(prev.id,id);
      } else if(recover) {
        result=prev||sameContent;
        if(prev) {
          // Fix old source links and detach unsafe candidate replacements in place.
          const changedStatus=conflict?'candidate':prev.status;
          this.db.prepare('UPDATE shared_memories SET source_chat=?,source_message=?,supersedes=?,target_revision=?,status=?,target_revision_verified=1,review_related_id=NULL WHERE id=?')
            .run(copy.source_chat,copy.source_message,prev.status==='candidate'?supersedes:null,prev.status==='candidate'?targetRevision:null,changedStatus,prev.id);
          result=byId.get(prev.id,id);
        }
      } else if(!sameContent) {
        if(prev) {
          copy.id=migratedId(id,sync?.entity.slice(7)||row.id,sourceHash);
          copy.status='candidate';
        }
        const keys=Object.keys(copy);
        this.db.prepare('INSERT INTO shared_memories('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')').run(...keys.map(k=>copy[k]));
        result=byId.get(copy.id,id);
      }
      copied.set(row.id,result);
      const remembered=recover&&prev&&fingerprint(prev)!==sourceHash?fingerprint(prev):sourceHash;
      // Only newly written or positively reconstructed copies establish an editable baseline.
      // A digest collision may resolve to an existing independent copy, including a local fork.
      const ownsBaseline=advance||!sameContent&&!recover||recover&&prev&&fingerprint(prev)===sourceHash;
      const baseline=ownsBaseline?legacyCopyFingerprint(result):prior?.new_memory_id===result.id?prior.copied_hash:'';
      track.run(row.project_id,row.id,id,result.id,remembered,baseline);
      if(hasBases&&(advance||!sameContent||recover&&prev)) {
        this.db.prepare('DELETE FROM memory_sync_candidate_bases WHERE id=?').run(result.id);
        if(result.supersedes&&target)this.db.prepare('INSERT INTO memory_sync_candidate_bases VALUES(?,?)').run(result.id,candidateBase(target));
      }
    }
  }
}
