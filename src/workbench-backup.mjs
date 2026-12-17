import { randomUUID } from 'node:crypto';
import { ensureSchema } from './workflows/schema.mjs';
import { ACCESS, assignmentsFor, companionData, companionOptions, seatGearData, triggerData, workflowData } from './workflows/records.mjs';
import { builtinCollaboration, collabData, collabPolicy, positiveCollabInteger } from './workflows/collab.mjs';
import * as migration from './workbench-projects.mjs';
import { isProviderId } from './provider-ids.mjs';

const invalid=()=>new Error('工作台备份中的归属或数据无效');
export function backupId(id){
  if(typeof id!=='string'||!/^[-\w]{1,160}$/.test(id))throw invalid();
  return id;
}
function lookup(map,id){
  if(!map.has(id))throw invalid();
  return map.get(id);
}
function list(data,key){
  const rows=data[key]??[];
  if(!Array.isArray(rows))throw invalid();
  return rows;
}
function validateRejection(row){
  if(!row||typeof row.digest!=='string'||!/^[a-f0-9]{64}$/.test(row.digest)||typeof row.created!=='string')throw invalid();
}
function flag(v){if(v!==0&&v!==1)throw invalid();return v;}
const hasTable=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);

function restoreProjectWorkflows(store,sourceMessages,definitions,rows,projects,companions,chats,messages){
  if(!definitions.length&&!rows.length)return;
  const {db}=store,workflows=new Map(),mounts=new Map(),companionIds=new Set(companions.values());
  for(const row of definitions){
    const old=backupId(row.id);
    if(workflows.has(old))throw invalid();
    const definition=workflowData(JSON.parse(row.data)),data=JSON.stringify(definition);
    const local=db.prepare('SELECT data FROM workflows WHERE id=?').get(old);
    const id=local&&local.data!==data?'w_'+randomUUID():old;
    if(!local||id!==old)db.prepare('INSERT INTO workflows VALUES(?,?,?,?)').run(id,data,row.created,row.updated);
    workflows.set(old,{id,definition});
  }
  for(const row of rows){
    const old=backupId(row.id);
    if(mounts.has(old))throw invalid();
    const project=row.project_id==null?null:lookup(projects,row.project_id),workflow=lookup(workflows,row.workflow_id),data=JSON.parse(row.data);
    if(project&&data.outputMode!=='fixed_chat'&&data.outputMode!=='new_chat')throw invalid();
    const chatId=row.chat_id===null?null:lookup(chats,row.chat_id);
    if(!project&&!chatId)throw invalid();
    if(project&&chatId){
      const chat=store.chat(chatId);
      if(data.outputMode!=='fixed_chat'||data.targetChatMissing||!chat?.project_bound||chat.project_id!==project)throw invalid();
    }
    const lastChatId=chats.get(data.lastChatId)||null,lastMessage=messages.get(data.lastMessageId);
    const assignments=Object.fromEntries(Object.entries(data.assignments||{}).map(([position,id])=>[position,id===null?null:lookup(companions,id)]));
    const restored={...data,trigger:triggerData(data.trigger),assignments:assignmentsFor(workflow.definition,assignments,{},id=>companionIds.has(id)),
      targetChatMissing:data.outputMode==='fixed_chat'&&data.targetChatMissing===true,lastChatId,lastMessageId:lastMessage?.chat_id===(lastChatId||chatId)?lastMessage?.id||null:null};
    const id=db.prepare('SELECT 1 FROM workflow_mounts WHERE id=?').get(old)?'m_'+randomUUID():old;
    db.prepare('INSERT INTO workflow_mounts(id,chat_id,workflow_id,data,created,updated,project_id) VALUES(?,?,?,?,?,?,?)')
      .run(id,chatId,workflow.id,JSON.stringify(restored),row.created,row.updated,project);
    mounts.set(old,{id,workflowId:workflow.id,sourceWorkflowId:row.workflow_id});
  }
  for(const source of sourceMessages){
    const run=source.details?.workflowRun,mount=mounts.get(run?.mountId);
    if(!mount||run.kind!=='workflow'||mount.sourceWorkflowId!==run.workflowId||source.role!=='assistant')continue;
    const link=messages.get(source.id),message=link&&store.messageById(link.chat_id,link.id);
    if(!message||!Array.isArray(run.steps)||run.steps.some(step=>!object(step)||step.output!=null&&typeof step.output!=='string'))continue;
    const steps=run.steps.map(({deskChatId,companionId,...step})=>({...step,companionId:companions.get(companionId)||companionId}));
    const {workId,userMessageId,plan,...details}=run;
    const interrupted=run.status==='running'||run.status==='planning';
    message.details.workflowRun={...details,...(interrupted?{status:'stopped'}:{}),mountId:mount.id,workflowId:mount.workflowId,steps,
      userMessageId:messages.get(userMessageId)?.id||undefined,
      ...(Array.isArray(plan?.rows)?{plan:{...plan,rows:plan.rows.filter(object).map(row=>({...row,companionId:companions.get(row.companionId)||row.companionId}))}}:{})};
    store.saveMessage(message);
  }
}

export function exportWorkbench(store){
  const {db}=store;
  const projectDirectGears=hasTable(db,'last_direct_gears')?db.prepare('SELECT * FROM last_direct_gears WHERE scope_id IN (SELECT id FROM workbench_projects)').all():[];
  const chatCompanionGears=hasTable(db,'chat_companion_gears')?db.prepare(
    "SELECT g.* FROM chat_companion_gears g JOIN chats c ON c.id=g.chat_id WHERE json_extract(c.options,'$.desk') IS NULL").all():[];
  const bindings=store.setting('world.chatCompanions',{});
  const chatCompanions=db.prepare("SELECT id FROM chats WHERE json_extract(options,'$.desk') IS NULL").all()
    .filter(({id})=>bindings[id]&&hasTable(db,'companions')&&db.prepare('SELECT 1 FROM companions WHERE id=?').get(bindings[id]))
    .map(({id})=>({chat_id:id,companion_id:bindings[id]}));
  const globalDirectGears=hasTable(db,'last_direct_gears')?db.prepare("SELECT * FROM last_direct_gears WHERE scope_id='default'").all():[];
  const lastCollabSeats=hasTable(db,'last_collab_seats')?db.prepare(`SELECT * FROM last_collab_seats
    WHERE scope_id='default' OR scope_id IN (SELECT id FROM workbench_projects)`).all():[];
  const collabMounts=hasTable(db,'collaboration_mounts')?db.prepare('SELECT * FROM collaboration_mounts ORDER BY rowid').all():[];
  const seatTemplates=hasTable(db,'collaborations')?db.prepare('SELECT * FROM collaborations ORDER BY rowid').all():[];
  const projectWorkflowMounts=db.prepare("SELECT 1 FROM pragma_table_info('workflow_mounts') WHERE name='project_id'").get()
    ?db.prepare('SELECT * FROM workflow_mounts ORDER BY rowid').all():[];
  const projectWorkflows=hasTable(db,'workflows')?db.prepare('SELECT * FROM workflows ORDER BY rowid').all():[];
  const projectCompanions=hasTable(db,'companions')?db.prepare('SELECT * FROM companions ORDER BY rowid').all():[];
  const knowledgeFolders=db.prepare("SELECT * FROM knowledge_folders WHERE scope IN ('project','chat','companion') ORDER BY rowid").all();
  const projectCompanionMemory=hasTable(db,'project_companion_memory')?db.prepare('SELECT * FROM project_companion_memory').all():[];
  const chatCompanionMemory=hasTable(db,'chat_companion_memory')?db.prepare('SELECT * FROM chat_companion_memory').all():[];
  const chatPermissionCeilings=hasTable(db,'chat_companion_permission_ceilings')?db.prepare(
    "SELECT p.* FROM chat_companion_permission_ceilings p JOIN chats c ON c.id=p.chat_id WHERE json_extract(c.options,'$.desk') IS NULL").all():[];
  return {workbenchProjects:store.workbench.list(),projectCompanions,knowledgeFolders,projectCompanionMemory,chatCompanionMemory,chatPermissionCeilings,projectDirectGears,globalDirectGears,chatCompanionGears,chatCompanions,
    lastCollabSeats,seatTemplates,collabMounts,projectWorkflows,projectWorkflowMounts,
    rejectedMemoryHashes:db.prepare('SELECT * FROM rejected_memory_hashes ORDER BY digest').all(),
    rejectionBatches:db.prepare('SELECT DISTINCT batch FROM backup_rejection_scopes ORDER BY batch').all().map(({batch})=>({
      scopes:db.prepare('SELECT scope,original FROM backup_rejection_scopes WHERE batch=? ORDER BY scope').all(batch),
      hashes:db.prepare('SELECT digest,created FROM backup_rejection_hashes WHERE batch=? ORDER BY digest').all(batch)
    })),
    legacyProjectLinks:db.prepare('SELECT * FROM legacy_project_links ORDER BY rowid').all(),
    legacyDeletedCopies:db.prepare('SELECT * FROM legacy_deleted_copies ORDER BY rowid').all(),
    legacyMemoryCopies:db.prepare('SELECT * FROM legacy_memory_copies ORDER BY rowid').all(),
    legacyRequirementHistory:hasTable(db,'legacy_requirement_history')?db.prepare('SELECT * FROM legacy_requirement_history ORDER BY rowid').all():[],
    legacyRequirementMerges:db.prepare('SELECT * FROM legacy_requirement_merges ORDER BY rowid').all(),
    legacyRequirementChanges:db.prepare('SELECT * FROM legacy_requirement_changes ORDER BY rowid').all(),
    legacyRequirementCopies:db.prepare('SELECT * FROM legacy_requirement_copies ORDER BY rowid').all()};
}

export function restoreWorkbench(store,data,projects,memoryIds,chats,messages){
  const {db}=store;
  const workbench=new Map((data.workbenchProjects||[]).map(p=>[p.id,lookup(projects,p.id)]));
  const oldProjects=new Map((data.projects||[]).map(p=>[p.id,lookup(projects,p.id)]));
  const members=list(data,'projectMembers'),gears=list(data,'projectDirectGears');
  const projectMemory=list(data,'projectCompanionMemory'),chatMemory=list(data,'chatCompanionMemory');
  const chatPermissions=list(data,'chatPermissionCeilings');
  const chatGears=list(data,'chatCompanionGears'),bindings=list(data,'chatCompanions'),globalGears=list(data,'globalDirectGears');
  const collabSeats=list(data,'lastCollabSeats'),seatTemplates=list(data,'seatTemplates'),collabMounts=list(data,'collabMounts');
  const workflows=list(data,'projectWorkflows'),workflowMounts=list(data,'projectWorkflowMounts');
  const companions=new Map(), inserted=new Set();
  if(members.length||projectMemory.length||chatMemory.length||chatPermissions.length||gears.length||chatGears.length||bindings.length||globalGears.length||collabSeats.length||
    seatTemplates.length||collabMounts.length||workflows.length||workflowMounts.length||list(data,'projectCompanions').length){
    ensureSchema(db);
    store.workbench.initializeRosters();
    for(const row of list(data,'projectCompanions')){
      const old=backupId(row.id);
      if(companions.has(old))throw invalid();
      const raw=JSON.parse(row.data);
      companionData(raw,null,{allowLegacyGears:true});
      const local=db.prepare('SELECT data FROM companions WHERE id=?').get(old);
      const id=local&&local.data!==row.data?'c_'+randomUUID():old;
      if(!local||id!==old){
        db.prepare('INSERT INTO companions(id,data,created,updated) VALUES(?,?,?,?)').run(id,row.data,row.created,row.updated);
        inserted.add(id);
      }
      companions.set(old,id);
    }
    for(const row of list(data,'projectCompanions')){
      const id=companions.get(row.id);
      const raw=JSON.parse(row.data);
      if(!inserted.has(id)||!Array.isArray(raw.callTargets))continue;
      const callTargets=raw.callTargets.map(target=>companions.get(target)).filter(Boolean);
      if(JSON.stringify(callTargets)!==JSON.stringify(raw.callTargets))
        db.prepare('UPDATE companions SET data=? WHERE id=?').run(JSON.stringify({...raw,callTargets}),id);
    }
    const saveProjectMemory=db.prepare(`INSERT INTO project_companion_memory VALUES(?,?,?,?)
      ON CONFLICT(project_id,companion_id) DO UPDATE SET memory_read=MIN(memory_read,excluded.memory_read),
      memory_propose=MIN(memory_propose,excluded.memory_propose)`);
    for(const [rows,owner,lookupOwner] of [[members,'group_id',workbench],[projectMemory,'project_id',workbench]]){
      for(const row of rows){
        const read=flag(row.memory_read),propose=flag(row.memory_propose);
        if(!read||!propose)saveProjectMemory.run(lookup(lookupOwner,row[owner]),lookup(companions,row.companion_id),read,propose);
      }
    }
    const saveChatMemory=db.prepare(`INSERT INTO chat_companion_memory VALUES(?,?,?,?)
      ON CONFLICT(chat_id,companion_id) DO UPDATE SET memory_read=MIN(memory_read,excluded.memory_read),
      memory_propose=MIN(memory_propose,excluded.memory_propose)`);
    for(const row of chatMemory){
      const read=flag(row.memory_read),propose=flag(row.memory_propose);
      if(!read||!propose)saveChatMemory.run(lookup(chats,row.chat_id),lookup(companions,row.companion_id),read,propose);
    }
    for(const row of gears)db.prepare('INSERT INTO last_direct_gears VALUES(?,?,?)').run(lookup(workbench,row.scope_id??row.room_id),lookup(companions,row.companion_id),backupId(row.gear_id));
  }
  const bound={...store.setting('world.chatCompanions',{})};
  const chatId=row=>{
    const id=lookup(chats,row.chat_id);
    if(!store.chat(id))throw invalid();
    return id;
  };
  for(const row of chatPermissions){
    const config=JSON.parse(row.config);
    if(!config||!isProviderId(config.permissionProvider)||config.access!==undefined&&!Object.hasOwn(ACCESS,config.access))
      throw invalid();
    const {access,permissionProvider,readOnlyLocked}=config;
    const options=config.options==null?config.options:companionOptions(permissionProvider,config.options,access);
    db.prepare('INSERT INTO chat_companion_permission_ceilings VALUES(?,?,?)').run(
      chatId(row),lookup(companions,row.companion_id),JSON.stringify({access,permissionProvider,options,readOnlyLocked:readOnlyLocked===true}));
  }
  for(const row of chatGears)db.prepare('INSERT INTO chat_companion_gears VALUES(?,?,?)')
    .run(chatId(row),lookup(companions,row.companion_id),backupId(row.gear_id));
  for(const row of bindings){
    const id=chatId(row),companionId=lookup(companions,row.companion_id);
    bound[id]=companionId;
    const gearId=chatGears.find(gear=>gear.chat_id===row.chat_id&&gear.companion_id===row.companion_id)?.gear_id;
    const chat=store.chat(id),original=(data.chats||[]).find(chat=>chat.id===row.chat_id);
    const gear=gearId&&JSON.parse(db.prepare('SELECT data FROM companions WHERE id=?').get(companionId).data).gears?.find(gear=>gear.id===gearId);
    if(gear)store.updateChat(id,{options:{[chat.provider]:{model:gear.model||'',effort:gear.effort||'',
      ...(chat.provider==='deepseek'?{provider:gear.service||''}:{})}}});
    else if(original?.options?.[chat.provider]){
      const {model,effort,provider}=original.options[chat.provider];
      store.updateChat(id,{options:{[chat.provider]:{model,effort,...(chat.provider==='deepseek'?{provider}:{})}}});
    }
  }
  for(const row of list(data,'knowledgeFolders')){
    if(!['project','chat','companion'].includes(row.scope)||typeof row.path!=='string')throw invalid();
    const owner=lookup({project:workbench,chat:chats,companion:companions}[row.scope],row.owner);
    store.knowledge.restore(row.scope,owner,row.path,row.created);
  }
  if(bindings.length)store.setSetting('world.chatCompanions',bound);
  for(const row of globalGears)db.prepare("INSERT OR IGNORE INTO last_direct_gears VALUES('default',?,?)")
    .run(lookup(companions,row.companion_id),backupId(row.gear_id));
  restoreProjectWorkflows(store,data.messages,workflows,workflowMounts,workbench,companions,chats,messages);
  if(collabSeats.length||seatTemplates.length||collabMounts.length)restoreCollabSeats(db,collabSeats,seatTemplates,workbench,companions,collabMounts,chats);
  const rawHashes=list(data,'rejectedMemoryHashes');
  const restoredBatches=list(data,'rejectionBatches').slice();
  // Old tombstones contain only a one-way digest including the source project ID.
  // When identities collide, keep the hashes with their own imported namespace.
  if(rawHashes.length&&[...projects].some(([source,target])=>source!==target)){
    restoredBatches.push({scopes:[{scope:'',original:''},...[...projects.keys()].map(id=>({scope:id,original:id}))],hashes:rawHashes});
  }else{
    for(const row of rawHashes){
      validateRejection(row);
      db.prepare('INSERT OR IGNORE INTO rejected_memory_hashes(digest,created) VALUES(?,?)').run(row.digest,row.created);
    }
  }
  for(const group of restoredBatches){
    const batch=randomUUID();
    for(const {scope,original} of list(group,'scopes')){
      if((scope==='')!==(original===''))throw invalid();
      db.prepare('INSERT INTO backup_rejection_scopes(batch,scope,original) VALUES(?,?,?)').run(batch,scope===''?'':lookup(projects,scope),original===''?'':backupId(original));
    }
    for(const row of list(group,'hashes')){
      validateRejection(row);
      db.prepare('INSERT INTO backup_rejection_hashes(batch,digest,created) VALUES(?,?,?)').run(batch,row.digest,row.created);
    }
  }
  const owners=row=>[lookup(oldProjects,row.old_project_id),lookup(workbench,row.new_project_id)];
  for(const row of list(data,'legacyProjectLinks')){
    db.prepare('INSERT INTO legacy_project_links VALUES(?,?,?,?)').run(...owners(row),row.evidence,row.created);
  }
  const originals=new Map((data.sharedMemory?.items||[]).map(row=>[row.id,row]));
  // A deleted copy is an intentional tombstone. Give it an unused destination ID.
  function mappedMemory(id){
    if(!memoryIds.has(id))memoryIds.set(backupId(id),randomUUID());
    return memoryIds.get(id);
  }
  const orphanSources=new Map();
  for(const row of list(data,'legacyDeletedCopies')){
    const old=backupId(row.old_project_id),project=lookup(workbench,row.new_project_id);
    if(typeof row.source_name!=='string'||typeof row.source_workspace!=='string'||!['pending','keep','delete'].includes(row.decision)||
      !Number.isSafeInteger(row.detected_revision)||row.detected_revision<1||!['confirmed','candidate'].includes(row.detected_status))throw invalid();
    const original=originals.get(row.new_memory_id);
    if(original&&original.project_id!==row.new_project_id)throw invalid();
    if(!orphanSources.has(old)){
      const collision=store.project(old)||db.prepare('SELECT 1 FROM legacy_deleted_copies WHERE old_project_id=?').get(old);
      orphanSources.set(old,oldProjects.get(old)||(collision?randomUUID():old));
    }
    db.prepare('INSERT INTO legacy_deleted_copies VALUES(?,?,?,?,?,?,?,?,?)').run(orphanSources.get(old),row.source_name,row.source_workspace,
      memoryIds.get(row.old_memory_id)||backupId(row.old_memory_id),project,mappedMemory(row.new_memory_id),row.detected_revision,row.detected_status,row.decision);
  }
  function restoredHash(id,snapshot,copy=false){
    const original=originals.get(id);
    if(!original)return snapshot;
    const fingerprint=copy?migration.legacyCopyFingerprint:migration.legacyMemoryFingerprint;
    const compatible=copy&&!original.user_edited&&migration.legacyMemoryFingerprint(original)===snapshot;
    if(fingerprint(original)!==snapshot&&!compatible)return snapshot;
    return fingerprint(store.memory.get(lookup(memoryIds,id)));
  }
  for(const row of list(data,'legacyMemoryCopies')){
    const [oldId,newId]=owners(row);
    const oldMemory=mappedMemory(row.old_memory_id),newMemory=mappedMemory(row.new_memory_id);
    for(const [source,owner] of [[row.old_memory_id,row.old_project_id],[row.new_memory_id,row.new_project_id]])
      if(originals.has(source)&&originals.get(source).project_id!==owner)throw invalid();
    db.prepare('INSERT INTO legacy_memory_copies VALUES(?,?,?,?,?,?)').run(oldId,oldMemory,newId,newMemory,restoredHash(row.old_memory_id,row.source_hash),restoredHash(row.new_memory_id,row.copied_hash,true));
  }
  for(const row of list(data,'legacyRequirementHistory')){
    if(typeof row.content!=='string'||row.pending_content!==null&&typeof row.pending_content!=='string'||typeof row.created!=='string')throw invalid();
    db.prepare('INSERT INTO legacy_requirement_history(id,new_project_id,content,pending_content,created) VALUES(?,?,?,?,?)')
      .run(randomUUID(),lookup(workbench,row.new_project_id),row.content,row.pending_content,row.created);
  }
  for(const row of list(data,'legacyRequirementCopies')){
    const [oldId,newId]=owners(row);
    const original=data.contextInstructions?.items.find(r=>r.scope==='project:'+row.old_project_id);
    const reviewed=original&&original.content===row.content&&original.pending_content===row.pending_content;
    const snapshot=reviewed?store.instructions.get(oldId):row;
    db.prepare('INSERT INTO legacy_requirement_copies VALUES(?,?,?,?,?)').run(oldId,newId,snapshot.content,snapshot.pending_content,flag(row.overflow));
  }
  const validRule=value=>typeof value==='string'&&value.length<=12000&&!value.includes('\0');
  const validPending=value=>value===null||validRule(value);
  for(const row of list(data,'legacyRequirementMerges')){
    if(!validRule(row.base_content)||!validPending(row.base_pending))throw invalid();
    // The project itself is restored into the pending editor. Its intrinsic
    // contribution follows the same rule, so a later claim can't activate it.
    db.prepare('INSERT INTO legacy_requirement_merges VALUES(?,?,?,?)')
      .run(lookup(workbench,row.new_project_id),'',row.base_pending??(row.base_content||null),flag(row.diverged));
  }
  for(const row of list(data,'legacyRequirementChanges')){
    if(!validRule(row.previous_content)||!validPending(row.previous_pending_content)||!validRule(row.content)||!validPending(row.pending_content))throw invalid();
    db.prepare('INSERT INTO legacy_requirement_changes VALUES(?,?,?,?,?,?)').run(...owners(row),
      row.previous_content,row.previous_pending_content,row.content,row.pending_content);
  }
}

function restoreCollabSeats(db,rows,templates,projects,companions,mounts,chats){
  const seatTemplateIds=new Map();
  const templateRow=db.prepare('SELECT data FROM collaborations WHERE id=?');
  for(const row of templates){
    const old=backupId(row.id);
    if(seatTemplateIds.has(old))throw invalid();
    const original=JSON.stringify(collabData(JSON.parse(row.data)));
    const local=templateRow.get(old);
    const prior=local?collabData(JSON.parse(local.data)):builtinCollaboration(old);
    const id=prior&&JSON.stringify(prior)!==original?'collab_'+randomUUID():old;
    if(!prior||id!==old)db.prepare('INSERT INTO collaborations VALUES(?,?,?,?)').run(id,original,row.created,row.updated);
    seatTemplateIds.set(old,id);
  }
  const partnerRows=db.prepare('SELECT data FROM companions WHERE id=?');
  const decodeSeats=row=>{
    const source=backupId(row.collab_id),id=seatTemplateIds.get(source)||source;
    if(!seatTemplateIds.has(source)&&!builtinCollaboration(source))throw invalid();
    const local=templateRow.get(id),template=local?collabData(JSON.parse(local.data)):builtinCollaboration(id);
    if(!template||typeof row.updated!=='string')throw invalid();
    const data=JSON.parse(row.data);
    if(!object(data)||!object(data.assignments)||data.seatGears!==undefined&&!object(data.seatGears)||data.seatParallel!==undefined&&!object(data.seatParallel))throw invalid();
    const assignments={},seatGears={},seatParallel={};
    for(const {id:roleId} of template.roles){
      const previous=data.assignments[roleId]??null;
      const partner=previous===null?null:lookup(companions,previous);
      assignments[roleId]=partner;
      if(!partner||!Object.hasOwn(data.seatGears||{},roleId))continue;
      const companion=companionData(JSON.parse(partnerRows.get(partner).data),null,{allowLegacyGears:true});
      seatGears[roleId]=seatGearData(data.seatGears[roleId],companion,{allowUnselected:true});
    }
    if(data.seatParallel){
      const entries=Object.entries(data.seatParallel);
      if(entries.length&&template.engine!=='swarm')throw invalid();
      const workerIds=new Set(template.roles.filter(role=>role.kind==='worker').map(role=>role.id));
      for(const [roleId,cap] of entries){
        if(!workerIds.has(roleId)||positiveCollabInteger(cap)===null)throw invalid();
      }
      for(const role of template.roles){
        if(role.kind==='worker'&&Object.hasOwn(data.seatParallel,role.id))seatParallel[role.id]=positiveCollabInteger(data.seatParallel[role.id]);
      }
    }
    return {id,template,data,assignments,seatGears,seatParallel};
  };
  const remember=db.prepare('INSERT OR IGNORE INTO last_collab_seats VALUES(?,?,?,?)');
  for(const row of rows){
    const {id,assignments,seatGears,seatParallel}=decodeSeats(row);
    const scope=row.scope_id==='default'?'default':lookup(projects,row.scope_id);
    remember.run(scope,id,JSON.stringify({assignments,seatGears,...(Object.keys(seatParallel).length?{seatParallel}:{})}),row.updated);
  }
  const insert=db.prepare('INSERT INTO collaboration_mounts VALUES(?,?,?,?,?,?)');
  for(const row of mounts){
    backupId(row.id);
    const {id,template,data,assignments,seatGears,seatParallel}=decodeSeats(row);
    const chat=lookup(chats,row.chat_id);
    insert.run('co_'+randomUUID(),chat,id,JSON.stringify({assignments,seatGears,
      ...(Object.keys(seatParallel).length?{seatParallel}:{}),
      active:data.active!==false,overrides:collabPolicy(data.overrides,{},true,template.engine,template.roles)}),row.created,row.updated);
  }
}
