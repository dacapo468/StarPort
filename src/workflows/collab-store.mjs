import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { fail, newId, now } from './common.mjs';
import { BUILTIN_COLLAB_IDS, builtinCollaboration, collabData, collabPolicy, collabPolicyLimits, parsePortableCollaborations, portableCollaboration, portableCollaborations, positiveCollabInteger, retainSelfCallDepth, validateCollabTemplateSave } from './collab.mjs';
import { roomGearTuning, seatGearData } from './records.mjs';
import { isRegisteredProvider } from '../custom-acp.mjs';

const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const inheritanceMarker='workbench.collabInheritanceMigrated';
const globalScope='default';

function digest(value){
  const ordered=item=>Array.isArray(item)?item.map(ordered):object(item)
    ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,ordered(item[key])])):item;
  return createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
}

function executionFingerprint({engine,roles,links,policy,result}){
  return digest({engine,roles,links,policy,result});
}

function tuningFingerprint({provider,model,effort,service}){
  return {provider,model,effort,service};
}

const snapshotError=message=>Object.assign(fail(message,409),{seatSnapshotInvalid:true});

function cleanSeatParallel(template,raw){
  if(template?.engine!=='swarm'||!object(raw))return {};
  const out={};
  for(const role of template.roles){
    if(role.kind!=='worker')continue;
    const cap=positiveCollabInteger(raw[role.id]);
    if(cap!==null)out[role.id]=cap;
  }
  return out;
}

function clampOverrides(overrides,template){
  if(!object(overrides))return {};
  const {engine,roles}=template;
  const {selfCallDepth}=retainSelfCallDepth(overrides,template);
  const limits=collabPolicyLimits(engine),next={};
  for(const [key,value] of Object.entries(overrides)){
    if(Object.hasOwn(limits,key)){
      const [min,max]=limits[key];
      if(max===null){
        const integer=positiveCollabInteger(value);
        if(integer!==null)next[key]=integer;
      }else if(Number.isInteger(value)){
        next[key]=Math.min(max,Math.max(min,value));
      }
    }else if(['isolated','blindReview','peerReview'].includes(key)&&typeof value==='boolean'){
      next[key]=value;
    }
  }
  if(selfCallDepth!==undefined)next.selfCallDepth=selfCallDepth;
  return collabPolicy(next,{},true,engine,roles);
}

function upgradeCouncilDefaults(id,data,builtin){
  if(id!=='builtin_council'||data.engine!=='council'||Object.hasOwn(data.policy,'peerReview'))return data;
  const panels=data.roles.filter(role=>role.kind==='panelist');
  const legacyIsolation=data.policy.isolated===true&&panels.every(role=>
    builtin.roles.some(seat=>seat.id===role.id&&seat.kind==='panelist')&&role.visibility==='isolated');
  // Earlier snapshots saved the inherited isolation and the four-call default.
  // The policy stored on each mount remains an explicit override.
  return {...data,roles:legacyIsolation?data.roles.map(role=>role.kind==='panelist'?{...role,visibility:'conversation'}:role):data.roles,
    policy:{...data.policy,...legacyIsolation?{isolated:false}:{},
      maxCalls:data.policy.maxCalls===4?builtin.policy.maxCalls:data.policy.maxCalls,peerReview:builtin.policy.peerReview}};
}

export class CollaborationStore {
  constructor(workflows){this.workflows=workflows;this.db=workflows.db;}

  transaction(body){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=body();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  template(id,{includeInactive=false}={}){
    if(typeof id!=='string')return null;
    const builtin=builtinCollaboration(id);
    const row=this.db.prepare("SELECT * FROM collaborations WHERE id=? AND (? OR id NOT IN (SELECT record_id FROM workshop_data_inactive WHERE type='workflow'))").get(id,Number(includeInactive));
    if(row){
      let data=this.workflows.decode(row);
      if(id==='builtin_swarm'&&data.nameEn==="All hands! / Let's roll!")data={...data,nameEn:builtin.nameEn};
      if(id==='builtin_all_hands'){
        const names={};
        if(data.name==='伙计们！出动！')names.name=builtin.name;
        if(data.nameEn==="All hands! / Let's roll!")names.nameEn=builtin.nameEn;
        if(Object.keys(names).length){
          this.db.prepare('UPDATE collaborations SET data=? WHERE id=? AND data=?')
            .run(JSON.stringify({...JSON.parse(row.data),...names}),id,row.data);
          data={...data,...names};
        }
      }
      return {...upgradeCouncilDefaults(id,data,builtin),builtin:!!builtin,customized:!!builtin};
    }
    return builtin?{id,...builtin,builtin:true,customized:false,created:null,updated:null}:null;
  }
  list(){
    return [...BUILTIN_COLLAB_IDS.map(id=>this.template(id)),
      ...this.db.prepare("SELECT * FROM collaborations WHERE id NOT IN (SELECT record_id FROM workshop_data_inactive WHERE type='workflow') ORDER BY created,rowid").all().filter(row=>!BUILTIN_COLLAB_IDS.includes(row.id))
        .map(row=>({...this.workflows.decode(row),builtin:false,customized:false}))];
  }
  requireTemplate(id){
    const template=this.template(id);if(!template)throw fail('协作模板不存在',404);
    return template;
  }
  writeTemplate(id,data){
    const time=now();
    this.db.prepare('INSERT INTO collaborations VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated')
      .run(id,JSON.stringify(data),time,time);
  }
  create(raw){
    const id=newId('collab_');this.writeTemplate(id,validateCollabTemplateSave(collabData(raw)));
    this.workflows.broadcast('collaborations');return this.template(id);
  }
  update(id,raw){
    const old=this.requireTemplate(id);
    const reset=raw?.resetBuiltin===true;
    if(reset&&(!old.builtin||Object.keys(raw).length!==1))throw fail('只能单独恢复内置协作模板的默认设置');
    const data=reset?builtinCollaboration(id):validateCollabTemplateSave(collabData(raw,old));
    this.transaction(()=>{
      if(reset)this.db.prepare('DELETE FROM collaborations WHERE id=?').run(id);
      else this.writeTemplate(id,data);
      for(const mount of this.mounts().filter(item=>item.collabId===id)){
        mount.assignments=this.assignments(data,{},mount.assignments);
        if(mount.seatGears)mount.seatGears=Object.fromEntries(
          Object.entries(mount.seatGears).filter(([roleId])=>mount.assignments[roleId]));
        const parallel=cleanSeatParallel(data,mount.seatParallel);
        if(Object.keys(parallel).length)mount.seatParallel=parallel;
        else delete mount.seatParallel;
        mount.overrides=clampOverrides(mount.overrides,data);
        this.writeMount(mount);
      }
      this.cleanRememberedSeats(id);
    });
    this.workflows.broadcast('collaborations');return this.template(id);
  }
  delete(id){
    if(this.requireTemplate(id).builtin)throw fail('不能删除内置协作模板');
    if([...this.workflows.runs.values()].some(run=>run.collab?.template.id===id))throw fail('这个协作模板正在运行，请先停止',409);
    this.transaction(()=>{
      this.db.prepare('DELETE FROM collaboration_mounts WHERE collab_id=?').run(id);
      this.db.prepare('DELETE FROM last_collab_seats WHERE collab_id=?').run(id);
      this.db.prepare('DELETE FROM collaborations WHERE id=?').run(id);
    });
    this.workflows.broadcast('collaborations');return {ok:true};
  }
  import(raw){
    const templates=parsePortableCollaborations(raw).map(validateCollabTemplateSave);
    const ids=this.transaction(()=>templates.map(data=>{
      const id=newId('collab_');this.writeTemplate(id,data);return id;
    }));
    this.workflows.broadcast('collaborations');return ids.map(id=>this.template(id));
  }
  export(id){
    return id===undefined?portableCollaborations(this.list()):portableCollaboration(this.requireTemplate(id));
  }

  mountRow(row){
    return row?{id:row.id,chatId:row.chat_id,collabId:row.collab_id,...JSON.parse(row.data),created:row.created,updated:row.updated}:null;
  }
  mounts(groupId){
    const rows=groupId===undefined?this.db.prepare('SELECT * FROM collaboration_mounts ORDER BY created,rowid').all()
      :this.db.prepare('SELECT m.* FROM collaboration_mounts m JOIN chats c ON c.id=m.chat_id WHERE (CASE WHEN c.project_bound=1 THEN c.project_id ELSE c.group_id END)=? ORDER BY m.created,m.rowid').all(groupId);
    return rows.map(row=>this.mountRow(row));
  }
  mountsForChat(chatId){
    return this.db.prepare('SELECT * FROM collaboration_mounts WHERE chat_id=? ORDER BY created,rowid').all(chatId)
      .map(row=>this.mountRow(row));
  }
  mountById(id){if(typeof id!=='string')return null;return this.mountRow(this.db.prepare('SELECT * FROM collaboration_mounts WHERE id=?').get(id));}
  mountForChatAndCollab(chatId,collabId){
    if(typeof collabId!=='string')return null;
    return this.mountRow(this.db.prepare('SELECT * FROM collaboration_mounts WHERE chat_id=? AND collab_id=?').get(chatId,collabId));
  }
  mount(chatId,mountId=null){
    if(mountId===null)return this.mountsForChat(chatId)[0]||null;
    const mount=this.mountById(mountId);
    return mount?.chatId===chatId?mount:null;
  }
  writeMount({id,chatId,collabId,assignments,seatGears,seatParallel,active,overrides,created}){
    this.db.prepare(`INSERT INTO collaboration_mounts VALUES(?,?,?,?,?,?) ON CONFLICT(id)
      DO UPDATE SET collab_id=excluded.collab_id,data=excluded.data,updated=excluded.updated`)
      .run(id,chatId,collabId,JSON.stringify({assignments,active,overrides,
        ...(seatGears&&Object.keys(seatGears).length?{seatGears}:{}),
        ...(seatParallel&&Object.keys(seatParallel).length?{seatParallel}:{})}),created,now());
  }
  assignments(template,raw={},old={}){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw fail('位置安排无效');
    return Object.fromEntries(template.roles.map(role=>{
      const picked=Object.hasOwn(raw,role.id)?raw[role.id]:Object.hasOwn(old,role.id)?old[role.id]:null;
      const value=picked===''||picked===undefined?null:picked;
      if(value!==null&&!this.workflows.companion(value))throw fail(`「${role.name}」的伙伴不存在`);
      return [role.id,value];
    }));
  }
  blockers(mount){
    const chat=this.workflows.store.chat(mount.chatId),template=this.template(mount.collabId),blockers=[];
    if(!chat)return ['对话不存在'];
    if(!template)return [...blockers,'协作模板已删除'];
    const empty=[],absent=[];
    for(const role of template.roles){
      const id=mount.assignments?.[role.id],companion=id&&this.workflows.companion(id);
      if(id&&!companion)absent.push(companion?.name||role.name);
      if(companion){
        const gear=this.effectiveSeatGear(id,mount.seatGears?.[role.id],chat);
        try{this.workflows.snapshotSpec(id,gear,chat);}
        catch(error){
          if(error.status!==400)throw error;
          blockers.push(`「${role.name}」${error.message}`);
        }
      }
      if(!companion&&role.required)empty.push(role.name);
    }
    if(empty.length)blockers.push(`位置空缺：${empty.join('、')}`);
    if(absent.length)blockers.push(`${absent.join('、')} 已从伙伴列表移除`);
    return blockers;
  }
  view(mount){
    const run=this.workflows.running(mount.id);
    const snapshot=this.mountedSnapshot(mount);
    return {...mount,configVersion:this.configVersion(snapshot,mount.active),seatVersion:this.seatVersion(snapshot),blockers:this.blockers(mount),runningId:run?.id||null,runningMessageId:run?.card.id||null};
  }
  reconcileCompanionGearReferences(id,providerChanged,removedIds,previousFirst,first){
    let changed=false;
    for(const mount of this.mounts()){
      const roles=Object.keys(mount.seatGears||{}).filter(roleId=>{
        const gear=mount.seatGears[roleId];
        return mount.assignments[roleId]===id&&
          (!first||(gear===null&&previousFirst!==first)||(gear?.mode==='adhoc'&&!gear.provider&&providerChanged)||
            (gear?.mode==='preset'&&removedIds.has(gear.gearId)));
      });
      if(!roles.length)continue;
      const chat=this.workflows.store.chat(mount.chatId);
      for(const roleId of roles){
        if(!first){delete mount.seatGears[roleId];continue;}
        if(chat?.project_bound&&mount.seatGears[roleId]!==null){
          delete mount.seatGears[roleId];
          continue;
        }
        const gearId=mount.seatGears[roleId]===null&&previousFirst&&!removedIds.has(previousFirst)?previousFirst:first;
        mount.seatGears[roleId]={mode:'preset',gearId};
      }
      this.writeMount(mount);
      changed=true;
    }
    this.cleanRememberedSeats(null,{id,providerChanged,previousFirst,first});
    return changed;
  }
  initialSeatGear(groupId,id){
    const base=this.workflows.companion(id);
    if(!base?.gears.length)return undefined;
    const first={mode:'preset',gearId:base.gears[0].id};
    const room=groupId&&(groupId!=='default'||this.workflows.members(groupId).includes(id))
      ?this.workflows.memberConfig(groupId,id):null;
    if(!room)return first;
    const tuning=roomGearTuning(base,room);
    if(tuning&&!tuning.gearTemporary)return tuning.gearId?{mode:'preset',gearId:tuning.gearId}:first;
    const {provider=base.provider,model=base.model,effort=base.effort,service=base.service}=tuning||room;
    const target={mode:'adhoc',provider:provider||base.provider,model:model??base.model,effort:effort??base.effort,
      service};
    if(!tuning&&target.provider===base.provider&&target.model===base.model&&target.effort===base.effort&&
      (target.service||'')===(base.service||''))return first;
    try{return seatGearData(target,base,{allowUnselected:true});}
    catch(error){if(error.status!==400)throw error;return first;}
  }

  workbenchSeatGear(chat,id){
    return this.inheritedSeatGear(id,chat,chat?.project_id);
  }

  inheritedSeatGear(id,chat,projectId){
    const gear=this.workflows.workbenchGear(this.workflows.companion(id),chat,projectId);
    return gear?{mode:'preset',gearId:gear.id}:undefined;
  }

  validSeats(template,seats,{includeInactive=false}={}){
    const assignments={},seatGears={};
    for(const {id:roleId} of template.roles){
      const id=seats?.assignments?.[roleId];
      const companion=this.workflows.companion(id,{includeInactive});
      assignments[roleId]=companion?id:null;
      const gear=seats?.seatGears?.[roleId];
      if(!companion?.gears.length||gear===undefined)continue;
      try{
        const valid=seatGearData(gear,companion,{allowUnselected:true});
        if(valid?.mode==='adhoc'&&!isRegisteredProvider(this.workflows.store,valid.provider||companion.provider))continue;
        seatGears[roleId]=valid;
      }catch(error){if(error.status!==400)throw error;}
    }
    const seatParallel=cleanSeatParallel(template,seats?.seatParallel);
    return {assignments,seatGears,...(Object.keys(seatParallel).length?{seatParallel}:{})};
  }

  lastCollabSeats(){
    const scopes=Object.create(null);
    for(const row of this.db.prepare('SELECT * FROM last_collab_seats').all()){
      const template=this.template(row.collab_id);
      if(template)(scopes[row.scope_id]??=Object.create(null))[row.collab_id]=this.validSeats(template,JSON.parse(row.data));
    }
    return scopes;
  }

  resolvedSeats(collabId,{chat=null,projectId=chat?.project_id}={}){
    const template=this.requireTemplate(collabId);
    const row=this.db.prepare('SELECT data FROM last_collab_seats WHERE scope_id=? AND collab_id=?');
    const mount=chat&&this.mountForChatAndCollab(chat.id,collabId);
    const project=mount?null:projectId&&row.get(projectId,collabId);
    const global=mount||project?null:row.get(globalScope,collabId);
    const remembered=project||global;
    const seats=this.validSeats(template,mount||(remembered&&JSON.parse(remembered.data)));
    for(const [roleId,id] of Object.entries(seats.assignments)){
      if(!id||Object.hasOwn(seats.seatGears,roleId))continue;
      const gear=this.inheritedSeatGear(id,chat,projectId);
      if(gear)seats.seatGears[roleId]=gear;
    }
    return {...seats,source:mount?'chat':project?'project':global?'global':'empty'};
  }

  writeRememberedSeats(scopeId,collabId,seats,updated=now()){
    this.db.prepare(`INSERT INTO last_collab_seats VALUES(?,?,?,?) ON CONFLICT(scope_id,collab_id)
      DO UPDATE SET data=excluded.data,updated=excluded.updated`).run(scopeId,collabId,JSON.stringify(seats),updated);
  }

  rememberSeats(projectId,collabId,assignments,seatGears,seatParallel){
    const seats={assignments,seatGears,...(seatParallel&&Object.keys(seatParallel).length?{seatParallel}:{})};
    const updated=now();
    this.writeRememberedSeats(globalScope,collabId,seats,updated);
    if(projectId&&this.workflows.store.workbench.get(projectId))this.writeRememberedSeats(projectId,collabId,seats,updated);
  }

  cleanRememberedSeats(collabId=null,gearChange=null){
    const rows=this.db.prepare('SELECT * FROM last_collab_seats WHERE ? IS NULL OR collab_id=?').all(collabId,collabId);
    for(const row of rows){
      const template=this.template(row.collab_id,{includeInactive:true});
      if(!template)this.db.prepare('DELETE FROM last_collab_seats WHERE scope_id=? AND collab_id=?').run(row.scope_id,row.collab_id);
      else{
        const seats=this.validSeats(template,JSON.parse(row.data),{includeInactive:true});
        if(gearChange)for(const [roleId,id] of Object.entries(seats.assignments)){
          if(id!==gearChange.id)continue;
          const gear=seats.seatGears[roleId];
          if(gearChange.providerChanged&&gear?.mode==='adhoc'&&!gear.provider)delete seats.seatGears[roleId];
          if(gear===null&&gearChange.previousFirst&&gearChange.first!==gearChange.previousFirst&&
            this.workflows.companion(id)?.gears.some(item=>item.id===gearChange.previousFirst)){
            seats.seatGears[roleId]={mode:'preset',gearId:gearChange.previousFirst};
          }
        }
        if(JSON.stringify(seats)!==row.data)this.writeRememberedSeats(row.scope_id,row.collab_id,seats,row.updated);
      }
    }
  }

  migrateInheritance(){
    const store=this.workflows.store;
    if(store.setting(inheritanceMarker,false))return;
    this.transaction(()=>{
      if(store.setting(inheritanceMarker,false))return;
      const rows=this.db.prepare(`SELECT m.*,c.project_id FROM collaboration_mounts m JOIN chats c ON c.id=m.chat_id
        WHERE c.project_bound=1 AND json_extract(c.options,'$.desk') IS NULL AND json_valid(m.data)
        ORDER BY m.updated DESC,m.rowid DESC`).all();
      const insert=this.db.prepare('INSERT OR IGNORE INTO last_collab_seats VALUES(?,?,?,?)');
      for(const row of rows){
        const template=this.template(row.collab_id);
        if(!template)continue;
        const seats=this.validSeats(template,this.mountRow(row));
        if(!Object.values(seats.assignments).some(Boolean))continue;
        const data=JSON.stringify(seats);
        insert.run(globalScope,row.collab_id,data,row.updated);
        if(row.project_id&&store.workbench.get(row.project_id))insert.run(row.project_id,row.collab_id,data,row.updated);
      }
      store.setSetting(inheritanceMarker,true);
    });
  }

  assertExpectedAssignments(assignments,expected){
    if(expected===undefined)return;
    if(!object(expected))throw fail('预期席位无效');
    for(const [roleId,companionId] of Object.entries(expected)){
      if(!Object.hasOwn(assignments,roleId)||(assignments[roleId]??null)!==companionId){
        throw fail('协作席位已在其他窗口换人，请刷新后重试',409);
      }
    }
  }

  mergeSeats(template,previous,{assignments,seatGears,seatParallel},initialGear){
    const next=this.assignments(template,assignments,previous?.assignments);
    if(seatGears!==undefined&&!object(seatGears))throw fail('席位档位无效');
    if(seatParallel!==undefined&&!object(seatParallel))throw fail('单席并发上限无效');
    const requested=seatGears||{};
    for(const roleId of Object.keys(requested)){
      if(!Object.hasOwn(next,roleId))throw fail('协作席位不存在');
    }
    const gears=Object.fromEntries(Object.entries(next).flatMap(([roleId,id])=>{
      const sameCompanion=previous?.assignments[roleId]===id;
      const oldGear=sameCompanion?previous.seatGears?.[roleId]:undefined;
      const gear=Object.hasOwn(requested,roleId)
        ?seatGearData(requested[roleId],this.workflows.companion(id),{allowUnselected:isDeepStrictEqual(requested[roleId],oldGear)})
        :sameCompanion?oldGear:id?initialGear(id):null;
      // Missing entries preserve pre-gear room behavior; null selects the default.
      return id&&gear!==undefined?[[roleId,gear]]:[];
    }));
    let parallel=cleanSeatParallel(template,previous?.seatParallel);
    if(seatParallel!==undefined){
      const entries=Object.entries(seatParallel);
      if(!entries.length){
        parallel={};
      }else{
        if(template.engine!=='swarm')throw fail('只有蜂群协作的行动席支持设置单席并发上限');
        const workerIds=new Set(template.roles.filter(role=>role.kind==='worker').map(role=>role.id));
        for(const [roleId,cap] of entries){
          if(!workerIds.has(roleId))throw fail('只有蜂群协作的行动席支持设置单席并发上限');
          const integer=positiveCollabInteger(cap);
          if(integer===null)throw fail('单席并发上限应为大于或等于 1 的整数');
          parallel[roleId]=integer;
        }
        parallel=cleanSeatParallel(template,parallel);
      }
    }
    return {assignments:next,seatGears:gears,...(Object.keys(parallel).length?{seatParallel:parallel}:{})};
  }

  savePreferences(collabId,raw){
    if(!object(raw))throw fail('协作席位无效');
    const {projectId=null,assignments,seatGears,seatParallel,expectedAssignments,expectedConfig,seatWriteExpiresAt}=raw;
    if(projectId!==null&&(typeof projectId!=='string'||!this.workflows.store.workbench.get(projectId)))throw fail('项目不存在',404);
    if(this.workflows.deletingProjects?.has(projectId))throw fail('项目正在删除',409);
    const seats=this.transaction(()=>{
      this.assertSeatWriteWindow(seatWriteExpiresAt);
      this.assertExpectedConfig(expectedConfig,()=>this.preferenceVersion(collabId,projectId));
      const template=this.requireTemplate(collabId);
      const {assignments:previousAssignments,seatGears:previousGears,seatParallel:previousParallel}=this.resolvedSeats(collabId,{projectId});
      const previous={assignments:previousAssignments,seatGears:previousGears,...(previousParallel?{seatParallel:previousParallel}:{})};
      this.assertExpectedAssignments(previous.assignments,expectedAssignments);
      if(assignments===undefined&&seatGears===undefined&&seatParallel===undefined)return previous;
      const next=this.mergeSeats(template,previous,{assignments,seatGears,seatParallel},id=>this.inheritedSeatGear(id,null,projectId));
      if(JSON.stringify(next)!==JSON.stringify(previous))this.rememberSeats(projectId,collabId,next.assignments,next.seatGears,next.seatParallel);
      return next;
    });
    this.workflows.broadcast('collaborations');
    return {...seats,configVersion:this.preferenceVersion(collabId,projectId)};
  }

  saveMount(chatId,{mountId,collabId,assignments,seatGears,seatParallel,expectedAssignments,expectedConfig,seatWriteExpiresAt,active,overrides}={}){
    const chat=this.workflows.store.chat(chatId);
    if(!chat||chat.options?.desk)throw fail('对话不存在',404);
    if(this.workflows.deletingProjects?.has(chat.project_id))throw fail('项目正在删除',409);
    const mount=this.transaction(()=>{
      this.assertSeatWriteWindow(seatWriteExpiresAt);
      const old=mountId!==undefined?(typeof mountId==='string'?this.mount(chatId,mountId):null):
        collabId!==undefined?this.mountForChatAndCollab(chatId,collabId):this.mount(chatId);
      if(mountId!==undefined&&!old)throw fail('协作挂载不存在',404);
      if(old&&this.workflows.running(old.id)&&((collabId!==undefined&&collabId!==old.collabId)||
        (active!==undefined&&active!==old.active)))throw fail('协作正在运行，请先停止',409);
      const template=this.requireTemplate(collabId===undefined?old?.collabId:collabId);
      this.assertExpectedConfig(expectedConfig,()=>old?this.mountVersion(old):this.preferenceVersion(template.id,chat.project_id,chat));
      const duplicate=this.mountForChatAndCollab(chatId,template.id);
      if(duplicate&&duplicate.id!==old?.id)throw fail('该协作模板已挂在此对话上');
      const previous=template.id===old?.collabId?old:null;
      const seed=chat.project_bound?
        previous?this.validSeats(template,previous):this.resolvedSeats(template.id,{chat}):previous;
      this.assertExpectedAssignments(seed?.assignments||{},expectedAssignments);
      if(active!==undefined&&typeof active!=='boolean')throw fail('启用状态无效');
      const mount={id:old?.id||newId('cm_'),chatId,collabId:template.id,created:old?.created||now(),
        active:active??previous?.active??true,
        overrides:overrides===undefined?previous?.overrides||{}:collabPolicy(overrides,{},true,template.engine,template.roles)};
      const seats=this.mergeSeats(template,seed,{assignments,seatGears,seatParallel},
        id=>this.workbenchSeatGear(chat,id));
      Object.assign(mount,seats);
      this.writeMount(mount);
      const priorSeats={assignments:seed?.assignments,seatGears:seed?.seatGears||{},
        ...(seed?.seatParallel&&Object.keys(seed.seatParallel).length?{seatParallel:seed.seatParallel}:{})};
      if(chat.project_bound&&(assignments!==undefined||seatGears!==undefined||seatParallel!==undefined)&&
        JSON.stringify(seats)!==JSON.stringify(priorSeats)){
        this.rememberSeats(chat.project_id,template.id,seats.assignments,seats.seatGears,seats.seatParallel);
      }
      return mount;
    });
    this.workflows.broadcast('rooms',chatId);
    return this.view(this.mountById(mount.id));
  }
  runMountIdentity(chatId,{mountId,collabId}={}){
    const chat=this.workflows.store.chat(chatId);
    if(!chat||chat.options?.desk)throw fail('对话不存在',404);
    if(this.workflows.deletingProjects?.has(chat.project_id))throw fail('项目正在删除',409);
    let mount=mountId!==undefined?this.mount(chatId,mountId):
      collabId!==undefined?this.mountForChatAndCollab(chatId,collabId):this.mount(chatId);
    if(mountId!==undefined&&typeof mountId!=='string')mount=null;
    if(!mount&&mountId===undefined&&collabId!==undefined&&chat.project_bound){
      mount={id:null,chatId,collabId,active:true,overrides:{},created:now()};
    }
    if(!mount)throw fail('协作挂载不存在',404);
    if(collabId!==undefined&&collabId!==mount.collabId)throw fail('协作挂载与模板不一致',409);
    if(!mount.active)throw fail('协作已暂停',409);
    return {chat,mount};
  }
  checkedRunMount(chatId,{mountId,collabId,expectedConfig}={}){
    let {chat,mount}=this.runMountIdentity(chatId,{mountId,collabId});
    if(chat.project_bound)mount={...mount,...this.resolvedSeats(mount.collabId,{chat})};
    this.assertExpectedConfig(expectedConfig,()=>this.configVersion(this.seatSnapshot(mount,chat),mount.active));
    const blockers=this.blockers(mount);
    if(blockers.length)throw fail(blockers.join('；'),409);
    return {chat,mount};
  }
  effectiveSeatGear(id,gear,chat=null,projectId=chat?.project_id){
    if(gear?.mode==='adhoc')return {...gear,provider:gear.provider||this.workflows.companion(id)?.provider};
    if(gear?.mode==='preset')return gear;
    return this.inheritedSeatGear(id,chat,projectId);
  }

  seatSnapshot(mount,chat=null,projectId=chat?.project_id,{strict=false}={}){
    const template=this.requireTemplate(mount.collabId);
    const assignments={},seatGears={},tuning={},seatParallel={},seats=[];
    for(const role of template.roles){
      const id=assignments[role.id]=mount.assignments?.[role.id]??null;
      const capacity=template.engine==='swarm'&&role.kind==='worker'
        ?(mount.seatParallel?.[role.id]??role.maxParallel??2):null;
      if(capacity!==null)seatParallel[role.id]=capacity;
      const person=id&&this.workflows.companion(id);
      if(!person)continue;
      const gear=seatGears[role.id]=this.effectiveSeatGear(id,mount.seatGears?.[role.id],chat,projectId);
      let spec;
      try{spec=this.workflows.snapshotSpec(id,gear,chat);}
      catch(error){
        if(strict||error.status!==400)throw error;
        continue;
      }
      if(strict&&!isRegisteredProvider(this.workflows.store,spec.provider))throw fail(`${person.name} 的工具已移除`,409);
      tuning[role.id]=tuningFingerprint(spec);
      seats.push({roleId:role.id,roleName:role.name,roleNameEn:role.nameEn,companionId:id,
        companionName:spec.name,avatar:spec.avatar,avatarImage:spec.avatarImage,gearName:spec.gearName,capacity});
    }
    return {mountId:mount.id,assignments,seatGears,tuning,seatParallel,overrides:mount.overrides,
      templateFingerprint:executionFingerprint(template),seats};
  }

  configVersion({seats,mountId,...configuration},active){
    // Materializing inherited seats can preserve the exact configuration the window saw.
    // Queued runs still validate the actual mount ID independently.
    return digest({...configuration,active});
  }
  seatVersion({assignments,seatGears,tuning}){
    return digest({assignments,seatGears,tuning});
  }
  mountedSnapshot(mount){
    const chat=this.workflows.store.chat(mount.chatId);
    const effective=chat?.project_bound?{...mount,...this.resolvedSeats(mount.collabId,{chat})}:mount;
    return this.seatSnapshot(effective,chat);
  }
  mountVersion(mount){
    return this.configVersion(this.mountedSnapshot(mount),mount.active);
  }
  preferenceVersion(collabId,projectId,chat=null){
    const resolved=this.resolvedSeats(collabId,{chat,projectId});
    return this.configVersion(this.seatSnapshot({...resolved,id:null,collabId,overrides:{}},chat,projectId),true);
  }
  preferenceVersions(remembered){
    return Object.fromEntries([...new Set([globalScope,...Object.keys(remembered),
      ...this.workflows.store.workbench.list().map(project=>project.id)])].map(scope=>[scope,
      Object.fromEntries(this.list().map(({id})=>[id,this.preferenceVersion(id,scope===globalScope?null:scope)]))]));
  }
  chatPreferenceVersions(chatId,bindings){
    if(!chatId)return {};
    // Only this conversation can use its binding or pinned gears.
    if(!bindings[chatId]&&!this.db.prepare('SELECT 1 FROM chat_companion_gears WHERE chat_id=? LIMIT 1').get(chatId))return {};
    const chat=this.workflows.store.chat(chatId);
    if(!chat?.project_bound||chat.options?.desk)return {};
    const mounted=new Set(this.mountsForChat(chatId).map(mount=>mount.collabId));
    return {[chatId]:Object.fromEntries(this.list().filter(template=>!mounted.has(template.id))
      .map(template=>[template.id,this.preferenceVersion(template.id,chat.project_id,chat)]))};
  }
  assertSeatWriteWindow(expiresAt){
    if(expiresAt!==undefined&&(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()))
      throw fail('席位保存超时，请核对当前席位后重试',409);
  }
  assertExpectedConfig(expected,actual){
    if(expected!==undefined&&expected!==actual())throw fail('协作配置已在其他窗口更改，请刷新后重试',409);
  }

  checkedSnapshotMount(chatId,collab){
    const snapshot=collab.snapshot;
    if(!snapshot.mountId||(collab.mountId&&collab.mountId!==snapshot.mountId))
      throw snapshotError('协作挂载与排队时不一致，请改用当前席位');
    const current=this.mount(chatId,snapshot.mountId);
    if(!current||current.collabId!==collab.collabId)
      throw snapshotError('排队时的协作挂载已卸下或更换，请改用当前席位');
    if(!current.active)throw fail('协作已暂停，请启用后继续发送',409);
    const template=this.template(collab.collabId);
    if(!template||executionFingerprint(template)!==snapshot.templateFingerprint)
      throw snapshotError('协作模板的执行配置已变更，请改用当前席位');
    const {chat,mount}=this.runMountIdentity(chatId,{mountId:snapshot.mountId,collabId:collab.collabId});
    let overrides;
    try{overrides=collabPolicy(snapshot.overrides,{},true,template.engine,template.roles);}
    catch(error){
      if(error.status!==400)throw error;
      throw snapshotError('排队时的协作策略无效，请改用当前席位');
    }
    const frozen={...mount,assignments:snapshot.assignments,seatGears:snapshot.seatGears,
      seatParallel:snapshot.seatParallel,overrides};
    for(const {id:roleId,name} of template.roles){
      const id=frozen.assignments[roleId];
      if(!id)continue;
      const person=this.workflows.companion(id);
      const label=snapshot.seats.find(seat=>seat.roleId===roleId)?.companionName||name;
      if(!person)throw snapshotError(`${label} 已从伙伴列表移除`);
      let spec;
      try{
        seatGearData(frozen.seatGears[roleId],person);
        spec=this.workflows.snapshotSpec(id,frozen.seatGears[roleId],chat);
      }catch(error){
        if(error.status!==400)throw error;
        throw snapshotError(`「${name}」的档位已移除或失效`);
      }
      if(!isRegisteredProvider(this.workflows.store,spec.provider)||
        digest(tuningFingerprint(spec))!==digest(snapshot.tuning[roleId]||null))
        throw snapshotError(`「${name}」的档位配置已变更`);
    }
    const blockers=this.blockers(frozen);
    if(blockers.length)throw snapshotError(blockers.join('；'));
    return {chat,mount:frozen};
  }

  prepareRunMount(mount){return {...mount,id:newId('cm_')};}
  materializeRunMount(mount){
    const saved=this.prepareRunMount(mount);
    this.writeMount(saved);
    return saved;
  }
  updateMount(mountId,raw){
    const mount=this.mountById(mountId);
    if(!mount)throw fail('协作挂载不存在',404);
    return this.saveMount(mount.chatId,{...raw,mountId});
  }
  deleteMount(chatId,mountId=null){
    const mount=this.mount(chatId,mountId);
    if(!mount)throw fail('协作挂载不存在',404);
    return this.deleteMountById(mount.id);
  }
  deleteMountById(mountId){
    const mount=this.mountById(mountId);
    if(!mount)throw fail('协作挂载不存在',404);
    if(this.workflows.running(mount.id))throw fail('协作正在运行，请先停止',409);
    this.db.prepare('DELETE FROM collaboration_mounts WHERE id=?').run(mount.id);
    this.workflows.broadcast('collaborations',mount.chatId);return {ok:true};
  }
}
