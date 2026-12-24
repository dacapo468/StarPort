import { assertDirectTarget, hasGearModel, requireSelectedModel } from './run-model.mjs';
import { migrateBuiltinGears } from './workflows/builtin-gears.mjs';
import { retireDefaultOllama } from './workflows/retire-ollama.mjs';
import { isDeepStrictEqual } from 'node:util';
// Companions, room rosters, reusable workflows and their project or conversation mounts.
// Every workflow step runs in a fresh hidden desk conversation through the normal
// runner; saved run-card outputs are shared with the conversation's own model.
//
// The pieces live in ./workflows/: records (validation), planning (@-mentions and verdicts),
// cards (run-card text), prompts, desk (unattended runs), ledger, exam (seat folders and
// checks), schema, migrate, routes.
import { themeGrant } from './themes/turn.mjs';
import { withTx } from './intimacy.mjs';
import { stableCompanionIdentity } from '../public/world/catalog.js';
import { defaultPersonalityFor } from '../public/world/engine/bond-pack.js';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { providerDefinition, validateOptions } from './providers.mjs';
import { isCustomAcpProviderId, isProviderId } from './provider-ids.mjs';
import { registeredProviderIds, isRegisteredProvider, requireRegisteredProvider } from './custom-acp.mjs';
import { intersectCompanionPermissions } from './provider-preferences.mjs';
import { writeAntigravitySandbox } from './adapters/antigravity-startup.mjs';
import { redact } from './process.mjs';
import { splitTrace } from './message-trace.mjs';
import { userFolders } from './folders.mjs';
import { CompanionClock, companionLimits, validateCompanionLimits, CALL_IDLE_STOP_MINUTES, COLLAB_CONSECUTIVE_FAILURE_LIMIT } from './companion-limits.mjs';
import { fail, now, newId, clip, tail, sleep, localTime, text, oneLine } from './workflows/common.mjs';
import { KNOWLEDGE, EXAM_LIMITS, examMinutes, examSource, resolveSource, placements, prepareSeats, auditSeat, strayCalls, freshFolder, seatFolder, safeName, sizeText } from './workflows/exam.mjs';
import { ACCESS, DESK_FIELDS, accessFor, deskFieldsFor, DEFAULT_PLANNERS, companionOptions, isReadOnlyRoomConfig, retargetRoomPermissions, companionData, memberConfigData, gearId, gearFields, orderedCompanionGears, roomGearTuning, deskOptions, workflowData, triggerData, nextSlot, assignmentsFor, worldChatSettings } from './workflows/records.mjs';
import { MAIN, parseMentions, verdict } from './workflows/planning.mjs';
import { cardText, runContext, conclusionStep, fitExcerpt, foldLegacyCalls } from './workflows/cards.mjs';
import * as prompts from './workflows/prompts.mjs';
import { runUnattended } from './workflows/desk.mjs';
import { Ledger, DEFAULT_PLAN_TEMPLATE, splitLedger } from './workflows/ledger.mjs';
import { ensureSchema } from './workflows/schema.mjs';
import { clearLegacyCompanionRoles, migrateBrowserData, renameDefaultHunyuan } from './workflows/migrate.mjs';
import { handleWorkflowRoutes } from './workflows/routes.mjs';
import { CollaborationStore } from './workflows/collab-store.mjs';
import { collaborationCallRestriction, collaborationCallees, prepareCollaboration, recordAbandonedCall, runCollaboration } from './workflows/collab-run.mjs';
import { starportGuide } from './starport-guide.mjs';
import { CALL_MODES, gearAllowed, readCallPolicy, requestsCollaboration, validateCallAllowlist } from './workflows/call-policy.mjs';
import { collaborationPrompt, hidesConversation, isBlindReviewer } from './workflows/collab.mjs';
import { cleanupOrphanSwarmWorktrees } from './workflows/swarm-worktree.mjs';

export { ACCESS, DESK_FIELDS, DEFAULT_PLANNERS, companionOptions, companionData, memberConfigData, deskOptions, workflowData, triggerData, nextSlot } from './workflows/records.mjs';
export { MAIN, parseMentions, verdict } from './workflows/planning.mjs';
export { planTable, cardText } from './workflows/cards.mjs';
export { DEFAULT_PLAN_TEMPLATE, splitLedger } from './workflows/ledger.mjs';

const TICK_MS=20000,GRACE_MS=2*60*1000;
// Calls nest at most this deep; one caller's turn makes at most CALL_LIMIT calls, CALL_PARALLEL at once.
const CALL_DEPTH=3,CALL_LIMIT=8,CALL_PARALLEL=4;

// Order and memory defaults for activated built-ins seeded into a new room.
export const DEFAULT_NEW_ROOM_COMPANIONS=Object.freeze([
  Object.freeze({id:'default_claude',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_chatgpt',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_gemini',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_deepseek',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_kimi',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_glm',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_qwen',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_grok',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_codebuddy',memoryRead:true,memoryPropose:true}),
  Object.freeze({id:'default_minimax',memoryRead:true,memoryPropose:true}),
]);

export class Workflows {
  // examRoot is where exam folders go; by default StarPortExams on the user's desktop.
  constructor({store,runner,broadcast=()=>{},dataDir,registry=null,antigravitySettingsFile,defaultWorkspace='',examRoot=null,recoverOnInit=true,clockFactory=options=>new CompanionClock(options)}){
    this.store=store;this.db=store.db;this.runner=runner;this.broadcastRaw=broadcast;this.registry=registry;this.defaultWorkspace=defaultWorkspace;this.clockFactory=clockFactory;
    this.dataDir=dataDir;this.examRoot=examRoot;this.starting=new Set();this.deletingProjects=new Set();
    this.antigravitySettingsFile=antigravitySettingsFile;
    this.runs=new Map();this.collabCalls=new Map();this.deskQueues=new Map();this.pendingFinishes=new Set();this.finishRetryTimer=null;
    this.ledger=new Ledger({db:this.db,store,root:join(dataDir,'ledgers'),mount:id=>this.mount(id),companionName:id=>this.companion(id)?.name});
    ensureSchema(this.db);
    store.workbench.initializeRosters();
    if(!Array.isArray(store.setting('workbench.personalRoster'))){
      const residents=store.setting('world.sceneLayout',{})?.residents;
      const active=store.setting('world.activatedCompanions',[]);
      const members=Array.isArray(residents)?residents.filter(r=>r.kind==='companion'&&r.companionId).map(r=>r.companionId):active;
      store.setSetting('workbench.personalRoster',[...new Set(members)]);
      store.setSetting('workbench.welcomedCompanions',[...new Set([...active,...members])]);
    }
    this.collaborationStore=new CollaborationStore(this);
    retireDefaultOllama(this.db, dataDir);
    withTx(this.db,()=>migrateBuiltinGears(store));
    const savedCalls=store.setting('workflows.settings')||{};
    if(!Object.hasOwn(savedCalls,'companionCallAllowlist'))
      store.setSetting('workflows.settings',{...savedCalls,...readCallPolicy(savedCalls,this.companions())});
    clearLegacyCompanionRoles(this.db);
    renameDefaultHunyuan(this.db);
    this.migrateProjectCompanionScopes();
    this.migrateChatPermissionCeilings();
    this.migrateCompanionMemoryScopes();
    this.collaborationStore.migrateInheritance();
    if(recoverOnInit)this.recover();
    runner.resolveRunRef=(chatId,ref)=>this.runReference(chatId,ref);
    runner.proposeExam=(chatId,args)=>this.proposeExam(chatId,args);
    runner.starportGuide=(chatId,args)=>starportGuide(this,chatId,args);
    runner.companionCalls={grant:(chat,options)=>this.callGrant(chat,options),session:grant=>this.callSession(grant)};
    // The queue waits for workflow and collaboration runs too, and sends collaboration drafts back to their seat.
    runner.workflows=this;
  }
  broadcast(reason,chatId=null){this.broadcastRaw('workflows',{reason,...chatId?{chatId}:{}});}
  start(){
    if(this.timer)return;
    this.timer=setInterval(()=>this.tick(),TICK_MS);this.timer.unref?.();
    const first=setTimeout(()=>this.tick(),3000);first.unref?.();
  }
  migrateCompanionMemoryScopes(){
    const key='workbench.companionMemoryScopes';
    if(this.store.setting(key,false))return;
    withTx(this.db,()=>{
      this.db.exec(`INSERT OR IGNORE INTO project_companion_memory
        SELECT m.group_id,m.companion_id,m.memory_read,m.memory_propose FROM project_members m
        JOIN workbench_projects p ON p.id=m.group_id
        WHERE m.memory_read<>1 OR m.memory_propose<>1;
        INSERT OR IGNORE INTO chat_companion_memory
        SELECT c.id,m.companion_id,m.memory_read,m.memory_propose FROM chats c
        JOIN room_members m ON m.group_id=c.group_id
        WHERE c.project_bound=0 AND json_extract(c.options,'$.desk') IS NULL
          AND (m.memory_read<>1 OR m.memory_propose<>1);`);
      this.store.setSetting(key,true);
    });
  }
  companionMemoryPolicy(chat,companionId){
    const project=chat.project_bound&&chat.project_id&&this.db.prepare(
      'SELECT memory_read,memory_propose FROM project_companion_memory WHERE project_id=? AND companion_id=?'
    ).get(chat.project_id,companionId);
    const conversation=this.db.prepare(
      'SELECT memory_read,memory_propose FROM chat_companion_memory WHERE chat_id=? AND companion_id=?'
    ).get(chat.id,companionId);
    return {
      read:project?.memory_read!==0&&conversation?.memory_read!==0,
      propose:project?.memory_propose!==0&&conversation?.memory_propose!==0
    };
  }
  migrateProjectCompanionScopes(){
    const key='workbench.companionScopesV2';
    if(this.store.setting(key,false))return;
    withTx(this.db,()=>{
      const rows=this.db.prepare(`SELECT group_id,companion_id,member_config FROM project_members WHERE json_valid(member_config)
        UNION ALL SELECT group_id,companion_id,member_config FROM room_members WHERE json_valid(member_config)`).all();
      const overrides=new Map();
      for(const row of rows){
        const list=overrides.get(row.companion_id)||[];
        list.push(JSON.parse(row.member_config));
        overrides.set(row.companion_id,list);
      }
      // A single unambiguous appearance can fill an unset global binding.
      for(const [field,setting] of [
        ['portrait','world.portraitBindings'],['vrm','world.avatarBindings'],['behavior','world.companionBehaviors'],
      ]){
        const bindings={...this.store.setting(setting,{})};
        let changed=false;
        for(const [id,configs] of overrides){
          if(Object.hasOwn(bindings,id))continue;
          const values=configs.map(config=>config[field]).filter(value=>value);
          if(values.length&&values.every(value=>isDeepStrictEqual(value,values[0]))){
            bindings[id]=values[0];
            changed=true;
          }
        }
        if(changed)this.store.setSetting(setting,bindings);
      }
      const bindings=this.store.setting('world.chatCompanions',{});
      for(const [chatId,id] of Object.entries(bindings)){
        const chat=this.store.chat(chatId),companion=this.companion(id);
        if(!chat||!companion||chat.options?.desk)continue;
        const config=this.memberConfig(chat.project_id||chat.group_id,id)||{};
        const current=chat.options?.[chat.provider]||{};
        if(!this.chatGearIds(chatId)[id]){
          const gear=companion.gears.find(item=>item.provider===chat.provider&&
            (item.model||'')===(current.model||'')&&(item.effort||'')===(current.effort||'')&&
            (chat.provider!=='deepseek'||(item.service||'')===(current.provider||'')));
          if(gear)this.recordChatGear(chat,id,gear.id);
        }
        if(!Object.hasOwn(config,'access')&&!Object.hasOwn(config,'options'))continue;
        const local=this.deskOptionsFor(this.memberPermissions(companion,config,chat.provider));
        const global=this.deskOptionsFor(this.memberPermissions(companion,{},chat.provider));
        const ceiling=intersectCompanionPermissions(chat.provider,global,local);
        const constrained=intersectCompanionPermissions(chat.provider,current,ceiling);
        this.db.prepare('UPDATE chats SET options=? WHERE id=?')
          .run(JSON.stringify({...chat.options,[chat.provider]:{...current,...constrained}}),chatId);
        const saveQueue=this.db.prepare('UPDATE queued_messages SET details=? WHERE id=?');
        for(const row of this.store.queue.list(chatId)){
          const details=row.details;
          if(row.provider!==chat.provider||details.workflow||details.collab||!details.options||
            (details.companion?.id&&details.companion.id!==id))continue;
          const options={...details.options,...intersectCompanionPermissions(row.provider,details.options,ceiling)};
          if(!isDeepStrictEqual(details.options,options))saveQueue.run(JSON.stringify({...details,options}),row.id);
        }
      }
      for(const mount of this.collaborationStore.mounts()){
        const chat=this.store.chat(mount.chatId);
        const seatGears={...mount.seatGears};
        for(const [seat,id] of Object.entries(mount.assignments||{})){
          const scope=chat?.project_id||chat?.group_id;
          if(id&&scope&&!Object.hasOwn(seatGears,seat)&&this.memberConfig(scope,id)){
            seatGears[seat]=this.collaborationStore.initialSeatGear(scope,id);
          }
        }
        if(!isDeepStrictEqual(seatGears,mount.seatGears||{}))this.collaborationStore.writeMount({...mount,seatGears});
      }
      for(const mount of this.mounts()){
        const chat=this.store.chat(mount.chatId);
        const scope=mount.projectId||chat?.project_id||chat?.group_id;
        if(!scope)continue;
        const seatGears={...mount.seatGears};
        for(const [seat,id] of Object.entries(mount.assignments||{})){
          if(id&&!Object.hasOwn(seatGears,seat)&&this.memberConfig(scope,id))
            seatGears[seat]=this.collaborationStore.initialSeatGear(scope,id);
        }
        if(!isDeepStrictEqual(seatGears,mount.seatGears||{}))this.saveMount({...mount,seatGears});
        if(!mount.projectId&&chat?.project_id&&this.store.workbench.get(chat.project_id)){
          this.db.prepare(`UPDATE workflow_mounts SET project_id=?,data=json_set(data,
            '$.outputMode','fixed_chat','$.targetChatMissing',json('false'),'$.lastChatId',
            CASE WHEN json_extract(data,'$.lastMessageId') IS NOT NULL THEN chat_id END) WHERE id=?`).run(chat.project_id,mount.id);
        }
      }
      this.store.setSetting(key,true);
    });
  }
  migrateChatPermissionCeilings(){
    const key='workbench.chatPermissionCeilingsV1';
    if(this.store.setting(key,false))return;
    withTx(this.db,()=>{
      const save=this.db.prepare('INSERT OR IGNORE INTO chat_companion_permission_ceilings VALUES(?,?,?)');
      const restrict=(chat,id)=>{
        const companion=this.companion(id);
        const scope=chat.project_bound?chat.project_id||chat.group_id:chat.group_id;
        const config=this.memberConfig(scope,id);
        if(!config||!companion||(!Object.hasOwn(config,'access')&&!Object.hasOwn(config,'options')))return;
        const {access,options,provider,permissionProvider,readOnlyLocked}=config;
        save.run(chat.id,id,JSON.stringify({access,options,permissionProvider:permissionProvider||provider||companion.provider,readOnlyLocked}));
      };
      for(const [chatId,id] of Object.entries(this.store.setting('world.chatCompanions',{}))){
        const chat=this.store.chat(chatId);
        if(chat&&!chat.options?.desk)restrict(chat,id);
      }
      const inherited=this.db.prepare(`SELECT c.id, c.group_id, c.project_bound, m.companion_id
        FROM chats c JOIN room_members m USING(group_id)
        WHERE c.project_bound=0 AND c.world_visible=1 AND json_extract(c.options,'$.desk') IS NULL
          AND json_valid(m.member_config) AND (
            json_type(m.member_config,'$.access') IS NOT NULL OR json_type(m.member_config,'$.options') IS NOT NULL)`).all();
      for(const chat of inherited)restrict(chat,chat.companion_id);
      this.store.setSetting(key,true);
    });
  }
  chatPermissionCeiling(chatId,id,provider){
    const saved=this.db.prepare('SELECT config FROM chat_companion_permission_ceilings WHERE chat_id=? AND companion_id=?').get(chatId,id);
    if(!saved)return null;
    return this.deskOptionsFor(this.memberPermissions(this.companion(id),JSON.parse(saved.config),provider));
  }
  async close(){
    clearInterval(this.timer);this.timer=null;this.closing=true;
    clearTimeout(this.finishRetryTimer);this.finishRetryTimer=null;
    for(const run of this.runs.values()){
      try{this.stopRun(run.id,'星港正在关闭，这次运行已停止');}
      catch(error){console.warn(redact(error.message));}
    }
    await Promise.allSettled([...this.runs.values()].map(run=>run.promise));
    this.flushPendingFinishes();
    for(const run of this.pendingFinishes){
      console.warn('关闭时未能保存运行终态：'+run.finishError);
      run.pendingFinish=false;this.runs.delete(run.id);
    }
    this.pendingFinishes.clear();
  }
  // A restart interrupts the desks; their cards must not stay "running" forever.
  recover(){
    const swarmRecovery=cleanupOrphanSwarmWorktrees(this.dataDir,new Set(this.runs.keys()));
    const rows=this.db.prepare("SELECT id,chat_id FROM messages WHERE role='assistant' AND json_extract(details,'$.workflowRun.status') IN ('planning','running')").all();
    for(const row of rows){
      const message=this.store.messageById(row.chat_id,row.id),run=message.details.workflowRun;
      run.status='stopped';run.ended=now();run.notes=[...run.notes||[],'星港重启，这次运行被中断。'];
      for(const step of run.steps||[]){if(['waiting','running'].includes(step.status))step.status='stopped';delete step.queued;}
      if(run.kind==='collab'||run.collabRunId)this.settleCowork(run,row.chat_id);
      message.status='complete';this.saveCard({card:message},{publish:false});
      if(run.kind==='workflow'&&run.mountId){
        const mount=this.mount(run.mountId);
        if(mount?.projectId&&mount.lastMessageId===message.id){mount.lastStatus=run.status;this.saveMount(mount);}
      }
    }
    this.reportSwarmRecovery(swarmRecovery);
  }
  reportSwarmRecovery(report){
    const reportTransaction=(runId,note)=>{
      console.warn('[swarm recovery]',runId,note);
      const row=this.db.prepare("SELECT id,chat_id FROM messages WHERE role='assistant' AND json_extract(details,'$.workflowRun.id')=?").get(runId);
      if(!row)return;
      const message=this.store.messageById(row.chat_id,row.id),card=message?.details?.workflowRun;
      if(!card||card.notes?.includes(note))return;
      card.notes=[...card.notes||[],note];
      if(card.swarmBoard){
        const seq=(card.swarmBoard.at(-1)?.seq||0)+1;
        card.swarmBoard.push({seq,id:'sb_'+seq,kind:'system',text:note,createdAt:now()});
      }
      this.saveCard({card:message},{publish:false});
    };
    for(const runId of report.recoveredTransactions){
      reportTransaction(runId,'星港重启后已恢复未完成写回的原文件。事务目录：'+join(this.dataDir,'swarm-worktrees',runId));
    }
    for(const transaction of report.preservedTransactions){
      reportTransaction(transaction.runId,'星港重启时发现未完成的写回，请手动检查保留目录：'+transaction.preservedDir);
    }
    const unfinished=new Set(report.unfinishedTransactions);
    for(const worktree of report.retainedWorktrees){
      if(unfinished.has(worktree.runId)){
        reportTransaction(worktree.runId,'星港重启时发现未完成的写回，请手动检查保留目录：'+worktree.path);
      }else{
        console.warn('[swarm recovery] retained worktree',worktree.path,worktree.error);
      }
    }
  }

  // --- records ---
  decode(row){return row?{id:row.id,...JSON.parse(row.data),created:row.created,updated:row.updated}:null;}
  companions(){return this.db.prepare("SELECT * FROM companions WHERE id NOT IN (SELECT record_id FROM workshop_data_inactive WHERE type='companion') ORDER BY created,rowid").all().map(row=>this.companionView(row));}
  companion(id,{includeInactive=false}={}){return typeof id==='string'?this.companionView(this.db.prepare("SELECT * FROM companions WHERE id=? AND (? OR id NOT IN (SELECT record_id FROM workshop_data_inactive WHERE type='companion'))").get(id,Number(includeInactive))):null;}
  // Who an @-request step belongs to: a companion, or the conversation's own model.
  participant(id){return id===MAIN.id?MAIN:this.companion(id);}
  // The tool's global permission is the shared default for every companion that does
  // not explicitly override it. This is the same setting the composer and right sidebar save.
  providerPermissionDefaults(provider){
    try{return this.runner?.preferences?.all?.()?.[provider]||{};}catch{return {};}
  }
  resolveCompanionOptions(provider,rawOptions,access){
    return companionOptions(provider,rawOptions,access,{defaults:this.providerPermissionDefaults(provider),resolve:true});
  }
  companionOptionsForProvider(companion,provider){
    if(companion.legacyReadOnly)return this.resolveCompanionOptions(provider,null,'readonly');
    if(provider===companion.provider)return companion.options;
    return this.resolveCompanionOptions(provider,{},companion.access);
  }
  // Older companions only have a preset; a choice the tool no longer offers falls back to it too.
  companionView(row){
    const companion=this.decode(row);if(!companion)return null;
    try{companion.rawOptions=companionOptions(companion.provider,companion.options,companion.access);}
    catch{companion.rawOptions=companionOptions(companion.provider,null,companion.access);}
    companion.options=companion.legacyReadOnly?this.companionOptionsForProvider(companion,companion.provider)
      :this.resolveCompanionOptions(companion.provider,companion.rawOptions,companion.access);
    companion.gears=orderedCompanionGears(companion);
    companion.gearVersion=2;
    if(!companion.gears.length)Object.assign(companion,{model:'',effort:'',service:''});
    Object.assign(companion,worldChatSettings(companion,companion.gears));
    const defaultBondPersonality = defaultPersonalityFor(stableCompanionIdentity(companion));
    if (defaultBondPersonality !== 'gentle') companion.defaultBondPersonality = defaultBondPersonality;
    return companion;
  }
  withProviderPermissions(fn){
    let sandbox,restore;
    try{
      return withTx(this.db,()=>{
        const result=fn(enabled=>{sandbox=enabled;});
        if(this.antigravitySettingsFile&&typeof sandbox==='boolean')
          restore=writeAntigravitySandbox(this.antigravitySettingsFile,sandbox);
        return result;
      });
    }catch(error){
      if(restore)restore();
      throw error;
    }
  }
  syncProviderPermissions(provider,raw,{applyToChats=true,partial=false,quiet=false,setNativeSandbox}={}){
    const sandboxEdit=provider==='antigravity'&&Object.hasOwn(raw,'sandbox');
    if(sandboxEdit&&typeof raw.sandbox!=='boolean')throw fail('终端沙箱设置必须是布尔值。');
    let roomsChanged=false;
    const transact=setNativeSandbox?fn=>withTx(this.db,()=>fn(setNativeSandbox)):fn=>this.withProviderPermissions(fn);
    const saved=transact(setSandbox=>{
      const preferences=this.runner.preferences;
      const selection=preferences.remember(provider,partial?{...preferences.all()[provider],...raw}:raw);
      if(!Object.keys(selection).length)return selection;
      if(!applyToChats)return selection;
      const patch={...selection};
      if(provider==='codex'||provider==='antigravity')patch.mode??=provider==='codex'?'chat':'auto';
      if(providerDefinition(provider).fastMode)patch.fastMode??=false;
      if(partial){
        const codexPermissions=provider==='codex'&&(Object.hasOwn(raw,'permissionMode')||Object.hasOwn(raw,'sandbox'));
        for(const key of Object.keys(patch)){
          if(!Object.hasOwn(raw,key)&&!(codexPermissions&&(key==='permissionMode'||key==='sandbox')))delete patch[key];
        }
        if(!Object.keys(patch).length)return selection;
      }
      const companionRows=this.db.prepare("SELECT id,data FROM companions WHERE json_extract(data,'$.provider')=?").all(provider);
      const saveCompanion=this.db.prepare('UPDATE companions SET data=? WHERE id=?');
      for(const row of companionRows){
        const data=JSON.parse(row.data);
        const options=partial?(data.options??companionOptions(provider,null,data.access)):{};
        for(const key of Object.keys(patch))delete options[key];
        saveCompanion.run(JSON.stringify({...data,options}),row.id);
      }
      roomsChanged=this.clearRoomPermissionOverrides(provider,partial?Object.keys(patch):null);
      if(sandboxEdit){
        setSandbox(patch.sandbox);
        // A migrated workspace override must follow an explicit global sandbox edit.
        // Read-only ceilings still protect the conversation, including across providers.
        const ceilings=this.db.prepare(`SELECT chat_id,companion_id,config FROM chat_companion_permission_ceilings
          WHERE json_extract(config,'$.permissionProvider')=?`).all(provider);
        const inherit=this.db.prepare('UPDATE chat_companion_permission_ceilings SET config=? WHERE chat_id=? AND companion_id=?');
        for(const row of ceilings){
          const config=JSON.parse(row.config);
          if(isReadOnlyRoomConfig(config,provider))continue;
          const options=config.options??companionOptions(provider,null,config.access);
          if(!Object.hasOwn(options,'sandbox'))continue;
          delete options.sandbox;
          inherit.run(JSON.stringify({...config,options}),row.chat_id,row.companion_id);
        }
      }
      const path='$.'+provider;
      this.db.prepare(`UPDATE chats SET options=json_set(options,?,json_patch(json_extract(options,?),?))
        WHERE json_type(options,?)='object' AND json_type(options,'$.desk') IS NULL`)
        .run(path,path,JSON.stringify(patch),path);
      // Refresh bound permission snapshots even when only speed was edited.
      const bound=this.store.setting('world.chatCompanions',{});
      const update=this.db.prepare("UPDATE chats SET options=json_set(options,?,json_patch(coalesce(json_extract(options,?),'{}'),?)) WHERE id=?");
      for(const [chatId,id] of Object.entries(bound||{})){
        const chat=this.store.chat(chatId);
        if(!chat||chat.options.desk||(!chat.options[provider]&&chat.provider!==provider))continue;
        const effective=!chat.project_bound&&chat.group_id?this.effectiveCompanion(id,chat.group_id):this.companion(id);
        if(effective?.provider!==provider)continue;
        const roomOptions=this.deskOptionsFor(effective);
        const options={...roomOptions,...intersectCompanionPermissions(provider,validateOptions(provider,chat.options[provider]),roomOptions)};
        const keys=new Set(Object.keys(patch));
        if(sandboxEdit&&partial){
          const ceiling=this.chatPermissionCeiling(chatId,id,provider);
          if(ceiling)options.sandbox=options.sandbox||ceiling.sandbox;
        }else for(const key of ['permissionMode','sandbox','mode'])keys.add(key);
        update.run(path,path,JSON.stringify(Object.fromEntries([...keys].filter(key=>Object.hasOwn(options,key)).map(key=>[key,options[key]]))),chatId);
      }
      return selection;
    });
    if(!quiet){
      this.broadcast('companions');
      if(roomsChanged)this.broadcast('rooms');
    }
    return saved;
  }
  clearRoomPermissionOverrides(provider,keys){
    const clear=(id,config)=>{
      if(!config||(!Object.hasOwn(config,'options')&&!Object.hasOwn(config,'access')&&!config.permissionProvider))return null;
      const origin=config.permissionProvider||config.provider||this.companion(id)?.provider;
      if(origin!==provider||isReadOnlyRoomConfig(config,origin))return null;
      const next={...config};
      const options=keys?{...(config.options??companionOptions(provider,null,config.access))}:{};
      for(const key of keys||[])delete options[key];
      const fields=deskFieldsFor(provider);
      if(fields.some(({key})=>options[key]!=null&&options[key]!==''))next.options=options;
      else {
        delete next.options;
        delete next.access;
        delete next.permissionProvider;
      }
      return isDeepStrictEqual(config,next)?null:next;
    };
    let roomsChanged=false;
    for(const [groupId,members] of Object.entries(this.roomConfigs())){
      const update=this.db.prepare(`UPDATE ${this.memberTable(groupId)} SET member_config=? WHERE group_id=? AND companion_id=?`);
      for(const [id,config] of Object.entries(members)){
        const next=clear(id,config);
        if(!next)continue;
        update.run(Object.keys(next).length?JSON.stringify(next):null,groupId,id);
        roomsChanged=true;
      }
    }
    const workbench=this.workbenchConfigs();
    let workbenchChanged=false;
    for(const [id,config] of Object.entries(workbench)){
      const next=clear(id,config);
      if(!next)continue;
      if(Object.keys(next).length)workbench[id]=next;
      else delete workbench[id];
      workbenchChanged=true;
    }
    if(workbenchChanged)this.store.setSetting('workflows.workbenchConfigs',workbench);
    return roomsChanged||workbenchChanged;
  }
  workflows(){return this.db.prepare('SELECT * FROM workflows ORDER BY created,rowid').all().map(row=>this.decode(row));}
  workflow(id){return typeof id==='string'?this.decode(this.db.prepare('SELECT * FROM workflows WHERE id=?').get(id)):null;}
  mountRow(row){
    return row?{...JSON.parse(row.data),id:row.id,chatId:row.chat_id,workflowId:row.workflow_id,created:row.created,updated:row.updated,
      ...(row.project_id?{projectId:row.project_id,targetChatId:row.chat_id}:{})}:null;
  }
  mounts(chatId=null){return (chatId?this.db.prepare('SELECT * FROM workflow_mounts WHERE chat_id=? ORDER BY created').all(chatId):this.db.prepare('SELECT * FROM workflow_mounts ORDER BY created').all()).map(row=>this.mountRow(row));}
  mount(id){return typeof id==='string'?this.mountRow(this.db.prepare('SELECT * FROM workflow_mounts WHERE id=?').get(id)):null;}
  saveMount(mount){
    const {id,chatId,projectId,targetChatId,workflowId,created,updated,...data}=mount;
    this.db.prepare('UPDATE workflow_mounts SET chat_id=?,data=?,updated=? WHERE id=?').run(chatId,JSON.stringify(data),now(),id);
  }
  memberTable(groupId){return groupId&&this.store.workbench.get(groupId)?'project_members':'room_members';}
  members(groupId){return groupId?this.db.prepare(`SELECT companion_id FROM ${this.memberTable(groupId)} WHERE group_id=? ORDER BY sort_order IS NULL, sort_order, added, rowid`).all(groupId).map(row=>row.companion_id):[];}
  workbenchOrder(){
    const ids=new Set(this.companions().map(c=>c.id));
    const saved=this.store.setting('workflows.workbenchOrder',[]);
    const ordered=Array.isArray(saved)?saved.filter(id=>ids.delete(id)):[];
    return [...ordered,...ids];
  }
  personalRoster(){
    const saved=this.store.setting('workbench.personalRoster',null);
    if(!Array.isArray(saved))return [];
    const companions=new Set(this.companions().map(c=>c.id));
    return saved.filter(id=>companions.has(id));
  }
  setPersonalPresence(id,present){
    if(!this.companion(id))throw fail('伙伴不存在',404);
    const saved=this.store.setting('workbench.personalRoster',[]);
    const members=Array.isArray(saved)?saved:[];
    if(present&&!members.includes(id))members.push(id);
    if(!present&&members.includes(id))members.splice(members.indexOf(id),1);
    this.store.setSetting('workbench.personalRoster',members);
    const welcomed=this.store.setting('workbench.welcomedCompanions',[]);
    if(!welcomed.includes(id))this.store.setSetting('workbench.welcomedCompanions',[...welcomed,id]);
    this.broadcast('workbench');
    return {members:this.personalRoster()};
  }
  workbenchOrderCustom(){
    const saved=this.store.setting('workflows.workbenchOrder',null);
    return Array.isArray(saved)&&saved.length>0;
  }
  movePersonalMember(id,before,{baseOrder,expectedCustom}={}){
    if(before!==null&&typeof before!=='string')throw fail('目标位置无效');
    this.store.reorder(()=>{
      const custom=this.workbenchOrderCustom();
      if(expectedCustom===false&&custom)throw fail('列表刚刚有变化，请再拖一次',409);
      const current=this.workbenchOrder();
      if(baseOrder===undefined)return current;
      if(custom){
        if(!Array.isArray(baseOrder)||baseOrder.length!==current.length||!current.every((id,index)=>baseOrder[index]===id))
          throw fail('列表刚刚有变化，请再拖一次',409);
        return current;
      }
      const ids=new Set(current);
      if(!Array.isArray(baseOrder)||baseOrder.length!==ids.size||!baseOrder.every(id=>ids.delete(id)))
        throw fail('列表刚刚有变化，请再拖一次',409);
      return baseOrder;
    },id,before,'伙伴不存在',
      ids=>this.store.setSetting('workflows.workbenchOrder',ids));
    this.broadcast('workbench');
    return {members:this.workbenchOrder(),workbenchOrderCustom:this.workbenchOrderCustom()};
  }
  moveMember(groupId,companionId,before){
    if(before!==null&&typeof before!=='string')throw fail('目标位置无效');
    if(groupId&&this.store.workbench.get(groupId))return this.movePersonalMember(companionId,before);
    if(!groupId||groupId==='default'){
      let members;
      if(this.store.moveDefaultWorkbenchMember){
        members=this.store.moveDefaultWorkbenchMember(companionId,before);
      }else{
        this.store.reorder(()=>this.workbenchOrder(),companionId,before,'这位伙伴不在个人工作台里',ids=>{
          this.store.setSetting('workflows.workbenchOrder',ids);
          members=ids;
        });
      }
      this.broadcast('workbench');
      return {ok:true,members};
    }
    this.store.reorder(()=>{
      if(!this.db.prepare('SELECT 1 FROM groups WHERE id=? UNION ALL SELECT 1 FROM projects JOIN workbench_projects USING(id) WHERE id=?').get(groupId,groupId))throw fail('项目来源不存在',404);
      return this.members(groupId);
    },companionId,before,'没有这位伙伴的旧配置',ids=>{
      const update=this.db.prepare(`UPDATE ${this.memberTable(groupId)} SET sort_order=? WHERE group_id=? AND companion_id=?`);
      ids.forEach((id,index)=>update.run(index,groupId,id));
    });
    this.broadcast('rooms');
    return {ok:true,members:this.members(groupId)};
  }
  workbenchConfigs(){
    const saved=this.store.setting('workflows.workbenchConfigs',null);
    return saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};
  }
  roomConfigs(workbench=false){
    const result={};
    for(const row of this.db.prepare(`SELECT group_id,companion_id,member_config FROM ${workbench?'project_members':'room_members'} WHERE member_config IS NOT NULL`).all()){
      try{const parsed=JSON.parse(row.member_config);if(parsed&&typeof parsed==='object')(result[row.group_id]||={})[row.companion_id]=parsed;}catch{}
    }
    return result;
  }
  memberConfig(groupId,companionId){
    if(!companionId)return null;
    if(!groupId||groupId==='default')return this.workbenchConfigs()[companionId]||null;
    const row=this.db.prepare(`SELECT member_config FROM ${this.memberTable(groupId)} WHERE group_id=? AND companion_id=?`).get(groupId,companionId);
    if(!row?.member_config)return null;
    try{const parsed=JSON.parse(row.member_config);return parsed&&typeof parsed==='object'?parsed:null;}catch{return null;}
  }
  memberPermissions(base,ov,provider=roomGearTuning(base,ov)?.provider||(isProviderId(ov.provider)?ov.provider:base.provider)){
    const access=ov.access||base.access||'readonly';
    const origin=ov.permissionProvider||ov.provider||base.provider;
    const explicit=Object.hasOwn(ov,'options')||Object.hasOwn(ov,'access');
    let roomOptions={};
    if(explicit){
      try{roomOptions=companionOptions(origin,ov.options,access);}
      catch{roomOptions=companionOptions(origin,null,access);}
      if(origin!==provider){
        roomOptions=isReadOnlyRoomConfig(ov,origin)?companionOptions(provider,null,'readonly'):{};
      }
    }
    const rawOptions={...(provider===base.provider?base.rawOptions||{}:{})};
    for(const [key,value] of Object.entries(roomOptions)){
      if(value!==''&&value!=null)rawOptions[key]=value;
      else if(!(key in rawOptions))rawOptions[key]=value;
    }
    const options=this.resolveCompanionOptions(provider,rawOptions,access);
    return {provider,access,rawOptions,options};
  }
  requireCompanion(id){
    if(id&&!this.companion(id))throw fail('伙伴不存在',404);
  }
  effectiveCompanion(id,groupId=null){
    const base=this.companion(id);if(!base)return null;
    const ov=this.memberConfig(groupId,id);
    if(!ov)return {...base,hasRoomOverride:false};
    const {provider,access,rawOptions,options}=this.memberPermissions(base,ov);
    const tuning=roomGearTuning(base,ov);
    return {
      ...base,
      name:typeof ov.name==='string'&&ov.name.trim()?ov.name.trim():base.name,
      avatar:typeof ov.avatar==='string'&&ov.avatar.trim()?ov.avatar.trim():base.avatar,
      avatarImage:ov.avatarImage!==undefined?ov.avatarImage:(base.avatarImage||''),
      role:ov.role!==undefined?ov.role:(base.role||''),
      persona:ov.persona!==undefined?ov.persona:(base.persona||''),
      provider,
      model:ov.model??base.model??'',
      effort:ov.effort??base.effort??'',
      service:typeof ov.service==='string'?ov.service:base.service||'',
      ...tuning,
      access,
      rawOptions,
      options,
      ...(ov.portrait!==undefined?{portrait:ov.portrait}:{}),
      ...(ov.vrm!==undefined?{vrm:ov.vrm}:{}),
      ...(ov.behavior&&typeof ov.behavior==='object'?{behavior:ov.behavior}:{}),
      hasRoomOverride:true,
      defaultProvider:base.provider,
      defaultModel:base.model,
      defaultEffort:base.effort,
      defaultService:base.service
    };
  }
  chatCompanions(){
    return this.workbenchOrder().map(id=>this.companion(id));
  }
  chatGearIds(chatId){
    return Object.fromEntries(this.db.prepare('SELECT companion_id,gear_id FROM chat_companion_gears WHERE chat_id=?')
      .all(chatId).map(row=>[row.companion_id,row.gear_id]));
  }
  workbenchGear(companion,chat=null,projectId=chat?.project_id){
    const gears=companion?.gears||[];
    if(!gears.length)return null;
    const find=id=>gears.find(gear=>gear.id===id);
    if(chat){
      const pinned=find(this.chatGearIds(chat.id)[companion.id]);
      if(pinned)return pinned;
      if(this.store.setting('world.chatCompanions',{})?.[chat.id]===companion.id){
        const options=chat.options?.[chat.provider]||{};
        const matching=gears.find(gear=>(gear.provider||companion.provider)===chat.provider&&
          (gear.model||'')===(options.model||'')&&(gear.effort||'')===(options.effort||'')&&
          (chat.provider!=='deepseek'||(gear.service||'')===(options.provider||'')));
        if(matching)return matching;
      }
    }
    const last=this.db.prepare('SELECT gear_id FROM last_direct_gears WHERE scope_id=? AND companion_id=?');
    return (projectId&&find(last.get(projectId,companion.id)?.gear_id))||
      find(last.get('default',companion.id)?.gear_id)||gears[0];
  }
  rememberWorkbenchGear(projectId,id,gearId){
    withTx(this.db,()=>{
      this.rememberDirectGear('default',id,gearId);
      if(projectId)this.rememberDirectGear(projectId,id,gearId);
    });
  }
  recordChatGear(chat,id,gearId,{remember=false}={}){
    if(gearId){
      this.db.prepare(`INSERT INTO chat_companion_gears VALUES(?,?,?) ON CONFLICT(chat_id,companion_id)
        DO UPDATE SET gear_id=excluded.gear_id`).run(chat.id,id,gearId);
      if(remember)this.rememberWorkbenchGear(chat.project_id,id,gearId);
    }
    const bindings={...this.store.setting('world.chatCompanions',{})};
    if(id)bindings[chat.id]=id;else delete bindings[chat.id];
    this.store.setSetting('world.chatCompanions',bindings);
  }
  companionTarget(chat,companion,gear,overrides={}){
    requireSelectedModel(gear?.provider||companion.provider,{model:gear?.model,provider:gear?.service});
    const provider=gear.provider||companion.provider;
    const tuning={...companion,provider,model:gear.model,effort:gear.effort||'',service:gear.service||'',
      ...(provider===companion.provider?{}:{rawOptions:{},options:this.companionOptionsForProvider(companion,provider)})};
    const options=validateOptions(provider,{...chat.options?.[provider],...overrides,...this.deskOptionsFor(tuning),
      model:tuning.model,effort:tuning.effort,...(provider==='deepseek'?{provider:tuning.service}:{})});
    const ceiling=this.chatPermissionCeiling(chat.id,companion.id,provider);
    if(ceiling)Object.assign(options,intersectCompanionPermissions(provider,options,ceiling));
    return {provider,options:{...chat.options,[provider]:options}};
  }
  bindWorkbenchCompanion(chat,{companionId,gearId,options,expectedTarget}){
    return withTx(this.db,()=>{
      if(gearId&&!companionId)throw fail('请选择伙伴');
      this.requireCompanion(companionId);
      if(companionId){
        const companion=this.companion(companionId);
        const gear=gearId?companion.gears.find(item=>item.id===gearId):this.workbenchGear(companion,chat);
        if(gearId&&!gear)throw fail('档位已改变，请重新选择模型',409);
        const target=this.companionTarget(chat,companion,gear,options);
        requireRegisteredProvider(this.store,target.provider);
        assertDirectTarget(expectedTarget,target.provider,target.options[target.provider],companionId,gear.id);
        delete target.options.placeholderProvider;
        this.store.updateChat(chat.id,target);
        this.recordChatGear(chat,companionId,gear?.id,{remember:!!gearId});
      }else this.recordChatGear(chat,null,null);
      return {...this.store.chat(chat.id),boundCompanionId:companionId||null,companionGears:this.chatGearIds(chat.id)};
    });
  }
  snapshotSpec(id,seatGear=undefined,chat=null){
    const eff=this.companion(id);
    if(!eff)return null;
    const preset=seatGear?.mode==='preset'?eff.gears.find(gear=>gear.id===seatGear.gearId):null;
    if(seatGear?.mode==='preset'&&!preset)throw fail(`「${eff.name}」的档位已失效，请选择模型`);
    const inherited=!seatGear?this.workbenchGear(eff,chat):null;
    const tuning=seatGear?.mode==='adhoc'?seatGear:preset||inherited;
    if(!hasGearModel(tuning,eff.provider))throw fail(`「${eff.name}」请选择模型`);
    const gearName=seatGear?.mode==='adhoc'?'临时切档':tuning.name;
    const provider=tuning.provider||eff.provider;
    const options=this.companionOptionsForProvider(eff,provider);
    return {
      name:eff.name,
      avatar:eff.avatar,
      avatarImage:eff.avatarImage||'',
      persona:eff.persona||'',
      provider,
      model:tuning.model||'',
      effort:tuning.effort||'',
      gearId:preset?.id||inherited?.id||null,gearName,rawOptions:options,
      service:provider==='deepseek'?tuning.service||'':'',
      access:eff.access,
      options
    };
  }
  setMemberConfig(groupId,companionId,raw={}){
    const result=withTx(this.db,()=>this.writeMemberConfig(groupId,companionId,raw));
    if(!result.skipped)this.broadcast('rooms');
    return result;
  }
  writeMemberConfig(groupId,companionId,raw){
    const base=this.companion(companionId);if(!base)throw fail('伙伴不存在',404);
    const isWorkbench=!groupId||groupId==='default';
    if(!isWorkbench){
      if(!this.db.prepare('SELECT id FROM groups WHERE id=? UNION ALL SELECT id FROM projects JOIN workbench_projects USING(id) WHERE id=?').get(groupId,groupId))throw fail('项目来源不存在',404);
      if(!this.db.prepare(`SELECT 1 FROM ${this.memberTable(groupId)} WHERE group_id=? AND companion_id=?`).get(groupId,companionId))throw fail('没有这位伙伴的旧配置',404);
    }
    const existingOv=this.memberConfig(groupId,companionId);
    const current=this.effectiveCompanion(companionId,groupId);
    if(raw&&((Object.hasOwn(raw,'expectedConfig')&&!isDeepStrictEqual(existingOv,raw.expectedConfig))||
      (Object.hasOwn(raw,'ifProvider')&&current.provider!==raw.ifProvider)||
      (Object.hasOwn(raw,'ifGearId')&&(!Object.hasOwn(current,'gearId')||current.gearId!==raw.ifGearId)))){
      return {config:existingOv,companion:current,skipped:true};
    }
    if(raw===null||raw?.reset===true){
      if(isWorkbench){
        const next={...this.workbenchConfigs()};delete next[companionId];
        this.store.setSetting('workflows.workbenchConfigs',next);
      }else{
        this.db.prepare(`UPDATE ${this.memberTable(groupId)} SET member_config=NULL WHERE group_id=? AND companion_id=?`).run(groupId,companionId);
      }
      return {config:null,companion:this.effectiveCompanion(companionId,groupId)};
    }
    const selecting=Object.hasOwn(raw,'gearId');
    const gearOnly=Object.keys(raw).every(key=>['gearId','ifGearId','ifProvider','expectedConfig','model','effort','service'].includes(key));
    const appearanceKeys=['name','avatar','avatarImage','portrait','vrm','behavior'];
    const appearanceOnly=raw.appearanceOnly===true;
    let config;
    if(appearanceOnly){
      config={...existingOv};
      if(raw.resetRuntime===true){
        for(const key of ['provider','model','effort','service','access','options','permissionProvider','readOnlyLocked'])delete config[key];
      }
      if(raw.resetRuntime===true||!existingOv)Object.assign(config,{gearId:null,gearProvider:base.provider,gearTemporary:false});
      const validated=memberConfigData(raw,current,existingOv);
      for(const key of appearanceKeys)if(Object.hasOwn(raw,key))config[key]=validated[key];
    }else if(selecting||gearOnly){
      if(!gearOnly)throw fail('档位格式无效');
      config={...existingOv};
      const id=selecting?raw.gearId:current.gearId??null;
      const gear=id===null?null:base.gears?.find(gear=>gear.id===gearId(id));
      if(selecting&&id!==null&&!gear)throw fail('该伙伴没有这个档位');
      const ref=gear||base;
      const provider=selecting?(ref.provider||base.provider):current.provider;
      const tuning=selecting?ref:{model:raw.model??current.model,effort:raw.effort??current.effort,service:raw.service??current.service};
      if(!selecting&&Object.hasOwn(raw,'service')&&provider!=='deepseek')throw fail('模型服务只适用于 DeepSeek');
      if((Object.hasOwn(config,'options')||Object.hasOwn(config,'access'))&&!config.permissionProvider){
        config.permissionProvider=config.provider||base.provider;
      }
      const {model,effort}=selecting?tuning:gearFields(tuning,provider);
      const service=provider==='deepseek'?text(tuning.service,200,'模型服务'):'';
      Object.assign(config,{provider,model,effort,service,gearId:gear?.id??null,gearProvider:provider,
        gearTemporary:!selecting&&(model!==ref.model||effort!==ref.effort||service!==(ref.service||''))});
      if(!selecting&&provider!==(ref.provider||base.provider)){
        delete config.gearId;delete config.gearProvider;delete config.gearTemporary;
      }
    }else{
      config=memberConfigData(raw,current,existingOv);
      if(Object.hasOwn(existingOv||{},'gearId')&&config.provider===current.provider){
        const ref=base.gears?.find(gear=>gear.id===current.gearId)||base;
        Object.assign(config,{gearId:current.gearId,gearProvider:current.provider,
          gearTemporary:config.model!==ref.model||config.effort!==ref.effort||config.service!==(ref.service||'')});
      }
    }
    if(!appearanceOnly){
      const tuningChanged=selecting||['provider','model','effort','service'].some(key=>
        Object.hasOwn(raw,key)&&(config[key]||'')!==(current[key]||''));
      if(tuningChanged&&!hasGearModel(config))throw fail('请选择模型');
      requireRegisteredProvider(this.store,config.provider);
    }
    if(isWorkbench){
      const next={...this.workbenchConfigs(),[companionId]:config};
      this.store.setSetting('workflows.workbenchConfigs',next);
    }else{
      this.db.prepare(`UPDATE ${this.memberTable(groupId)} SET member_config=? WHERE group_id=? AND companion_id=?`).run(JSON.stringify(config),groupId,companionId);
    }
    return {config,companion:this.effectiveCompanion(companionId,groupId)};
  }
  roomCompanions(groupId){return this.members(groupId).map(id=>this.effectiveCompanion(id,groupId)).filter(Boolean);}
  rooms(workbench=false){
    const rooms={};
    for(const row of this.db.prepare(`SELECT group_id,companion_id FROM ${workbench?'project_members':'room_members'} ORDER BY sort_order IS NULL, sort_order, added, rowid`).all())(rooms[row.group_id]||=[]).push(row.companion_id);
    return rooms;
  }
  callProviderReady(provider){
    if(!isRegisteredProvider(this.store,provider))return false;
    if(this.runner.implementations?.[provider])return true;
    const status=this.registry?.cache?.get(provider)?.value;
    return !status||(!status.retired&&status.status!=='missing'&&status.status!=='check-failed'&&!status.temporarilyUnavailable&&status.loggedIn!==false);
  }
  callableCompanions(callerId,{chain=[],companions=this.companions(),allowlist=this.settings().companionCallAllowlist}={}){
    if(callerId&&!companions.some(companion=>companion.id===callerId))return [];
    return companions.filter(companion=>companion.id===callerId||!chain.includes(companion.id))
      .map(companion=>({...companion,gears:companion.gears.filter(gear=>
        hasGearModel(gear,companion.provider)&&gearAllowed(allowlist,companion.id,gear.id)&&this.callProviderReady(gear.provider||companion.provider))}))
      .filter(companion=>companion.gears.length);
  }
  companionCallSettings(companions){
    const ready=this.callableCompanions(null,{companions,allowlist:null});
    return {
      readyIds:ready.map(companion=>companion.id),
      customIds:companions.filter(companion=>Array.isArray(companion.callTargets)).map(companion=>companion.id),
      hasTargets:this.callableCompanions(null,{companions}).length>0
    };
  }
  validateCallTargets(id,raw){
    if(!Array.isArray(raw.callTargets))return;
    if(raw.callTargets.some(target=>target!==id&&!this.companion(target)))throw fail('可调用的伙伴不存在');
  }
  settings(){
    const saved=this.store.setting('workflows.settings',null)||{};
    const policy=readCallPolicy(saved,Object.hasOwn(saved,'companionCallAllowlist')?[]:this.companions());
    return {planners:[],companionCallsEnabled:policy.companionCallMode!=='architecture',...policy,...companionLimits(saved)};
  }
  saveSettings(raw={}){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw fail('多伙伴调度设置无效');
    const previous=this.settings();
    if(Object.hasOwn(raw,'companionCallsEnabled')&&typeof raw.companionCallsEnabled!=='boolean')throw fail('伙伴互调开关无效');
    const mode=Object.hasOwn(raw,'companionCallMode')?raw.companionCallMode:
      raw.companionCallsEnabled===undefined?previous.companionCallMode:raw.companionCallsEnabled?'explicit':'architecture';
    if(!CALL_MODES.includes(mode))throw fail('伙伴协作模式无效');
    const allowlist=Object.hasOwn(raw,'companionCallAllowlist')?
      validateCallAllowlist(raw.companionCallAllowlist,id=>this.companion(id)):previous.companionCallAllowlist;
    const limits=validateCompanionLimits(raw,previous);
    this.store.setSetting('workflows.settings',{planners:[],companionCallMode:mode,companionCallAllowlist:allowlist,...limits});this.broadcast('settings');
    return this.settings();
  }
  pruneCallGears(companionId,gears){
    const saved=this.store.setting('workflows.settings')||{},allowlist=saved.companionCallAllowlist;
    if(!allowlist||!Object.hasOwn(allowlist,companionId)||!Array.isArray(allowlist[companionId]))return;
    const allowed=allowlist[companionId].filter(id=>gears.some(gear=>gear.id===id));
    if(allowed.length===allowlist[companionId].length)return;
    const next={...allowlist};
    if(allowed.length)next[companionId]=allowed;
    else delete next[companionId];
    this.store.setSetting('workflows.settings',{...saved,companionCallAllowlist:next});
  }
  // Minutes a desk may run, or 0 when the user has not turned the step limit on.
  stepMinutes(){const limits=this.settings();return limits.stepLimitEnabled?limits.stepMinutes:0;}
  scores(){
    const scores={};
    for(const row of this.db.prepare('SELECT companion_id,COUNT(*) AS n,AVG(brier) AS brier FROM prediction_scores GROUP BY companion_id').all())scores[row.companion_id]={n:row.n,brier:Math.round(row.brier*1000)/1000};
    return scores;
  }
  running(mountId){return [...this.runs.values()].find(run=>run.mountId===mountId)||null;}
  usesRunningProvider(id){
    return [...this.runs.values()].some(run=>{
      if([...run.desks].some(deskId=>this.store.chat(deskId)?.provider===id))return true;
      const pending=(run.card.details.workflowRun.steps||[]).filter(step=>['pending','queued','running'].includes(step.status));
      return pending.some(step=>step.provider===id||step.spec?.provider===id||this.companion(step.companionId)?.provider===id);
    });
  }
  busy(chatId){return [...this.runs.values()].some(run=>run.chatId===chatId);}
  blockers(mount){
    const chat=this.store.chat(mount.chatId);
    const projectId=mount.projectId;
    if(projectId){
      if(!this.store.workbench.get(projectId))return ['项目不存在'];
      if(mount.outputMode==='fixed_chat'&&(mount.targetChatMissing||mount.chatId&&(!chat?.project_bound||chat.project_id!==projectId||chat.options?.desk)))
        return ['固定输出对话已删除或移出项目，请重新选择输出对话'];
    }else if(!chat)return ['对话不存在'];
    const workflow=this.workflow(mount.workflowId);if(!workflow)return ['工作流已删除'];
    const scope=projectId||chat?.project_id;
    const empty=[],unavailable=[],unselected=[];
    for(const stage of workflow.stages)for(const position of stage.positions){
      const id=mount.assignments?.[position.id],companion=id?this.companion(id):null;
      if(!companion){empty.push(position.name);continue;}
      const seatGear=mount.seatGears?.[position.id];
      const gear=seatGear?.mode==='adhoc'?seatGear:seatGear?.mode==='preset'
        ?companion.gears.find(gear=>gear.id===seatGear.gearId):this.workbenchGear(companion,chat,scope);
      if(!hasGearModel(gear,companion.provider))unselected.push(companion.name);
      else if(!isRegisteredProvider(this.store,gear.provider||companion.provider))unavailable.push(companion.name);
    }
    return [...empty.length?[`位置空缺：${empty.join('、')}`]:[],...unavailable.length?[unavailable.join('、')+' 的工具已删除或尚未添加']:[],
      ...unselected.length?[unselected.join('、')+' 请选择模型']:[]];
  }
  mountView(mount){
    const run=this.running(mount.id),target=this.ledger.target(mount),pending=this.ledger.proposals(target,mount).filter(p=>p.status==='pending').length;
    return {...mount,blockers:this.blockers(mount),runningId:run?.id||null,runningChatId:run?.chatId||null,runningMessageId:run?.card.id||null,pendingProposals:pending,ledgerPath:target.dir,ledgerProject:target.project?.name||null};
  }
  rememberDirectGear(scopeId,companionId,id){
    const companion=this.companion(companionId);
    if(!companion?.gears.some(gear=>gear.id===id&&hasGearModel(gear,companion.provider)))throw fail('请选择模型');
    this.db.prepare(`INSERT INTO last_direct_gears VALUES(?,?,?) ON CONFLICT(scope_id,companion_id)
      DO UPDATE SET gear_id=excluded.gear_id`).run(scopeId||'default',companionId,id);
  }
  lastDirectGearIds(workbench=false){
    const byRoom=Object.create(null);
    for(const {scope_id,companion_id,gear_id} of this.db.prepare('SELECT * FROM last_direct_gears WHERE scope_id=? OR (scope_id IN (SELECT id FROM workbench_projects))=?').all('default',Number(workbench))){
      (byRoom[scope_id]??=Object.create(null))[companion_id]=gear_id;
    }
    return byRoom;
  }
  workbenchBindings(){
    const bound=this.store.setting('world.chatCompanions',{})||{};
    const visible=this.db.prepare("SELECT id FROM chats WHERE project_bound=1 AND json_extract(options,'$.desk') IS NULL").all();
    return Object.fromEntries(visible.filter(row=>Object.hasOwn(bound,row.id)).map(row=>[row.id,bound[row.id]]));
  }
  state(workbench=false,chatId=null){
    const visible=new Set(this.db.prepare(workbench?"SELECT id FROM chats WHERE project_bound=1":"SELECT id FROM chats WHERE world_visible=1").all().map(c=>c.id));
    const companions=this.companions();
    const bondState=this.intimacy?.state();
    const lastCollabSeats=workbench?this.collaborationStore.lastCollabSeats():null;
    const chatCompanions=workbench?this.workbenchBindings():null;
    const providerIds=registeredProviderIds(this.store);
    return {bonds:bondState?.bonds||{},keepsakes:bondState?.keepsakes||[],keepsakeCatalogVersion:bondState?.keepsakeCatalogVersion||0,
      ...this.intimacy?.busySnapshot(),companions,companionCallSettings:this.companionCallSettings(companions),workbenchConfigs:this.workbenchConfigs(),lastDirectGearIds:this.lastDirectGearIds(workbench),workflows:this.workflows(),mounts:this.mounts().filter(mount=>mount.projectId?workbench&&this.store.workbench.get(mount.projectId):visible.has(mount.chatId)).map(mount=>this.mountView(mount)),
      collaborations:this.collaborationStore.list(),collabMounts:this.collaborationStore.mounts().filter(mount=>visible.has(mount.chatId)).map(mount=>this.collaborationStore.view(mount)),
      ...(workbench?{collabInheritance:true,lastCollabSeats,collabPreferenceVersions:this.collaborationStore.preferenceVersions(lastCollabSeats),
        collabChatVersions:this.collaborationStore.chatPreferenceVersions(visible.has(chatId)?chatId:null,chatCompanions),
        collabChatVersionChatId:chatId,collabServerTime:Date.now()}:{}),
      settings:this.settings(),deskFields:Object.fromEntries(providerIds.map(id=>[id,deskFieldsFor(id)])),
      accessPresets:Object.fromEntries(Object.entries(ACCESS).map(([access,presets])=>[access,{
        ...presets,...Object.fromEntries(providerIds.filter(isCustomAcpProviderId).map(id=>[id,accessFor(access,id)]))
      }])),
      permissionDefaults:Object.fromEntries(providerIds.map(provider=>[provider,this.providerPermissionDefaults(provider)])),
      scores:this.scores(),migrated:!!this.store.setting('workflows.migrated'),defaults:{planTemplate:DEFAULT_PLAN_TEMPLATE,planners:DEFAULT_PLANNERS},
      // The page offers the one-way switch only when this is present: a server not yet restarted would ignore it.
      oneWay:true,companionGears:true,equalCompanionGears:true,crossProviderGears:true,atomicGearPermissions:true,partialProviderPermissions:true,companionOrder:true,workbenchOrder:this.workbenchOrder(),workbenchOrderCustom:this.workbenchOrderCustom(),
      ...(workbench?{chatCompanions,projectWorkflows:true}:{}),
      // Steps at work now, so the room can show each companion's live clock or that it is queued.
      running:[...this.runs.values()].filter(run=>visible.has(run.chatId)&&(!run.workflowId||workbench===!!run.projectId)).map(run=>({id:run.id,chatId:run.chatId,mountId:run.mountId,collabRunId:run.card.details.workflowRun.collabRunId||(run.card.details.workflowRun.kind==='collab'?run.id:undefined),kind:run.card.details.workflowRun.kind,messageId:run.card.id,started:run.card.details.workflowRun.started,companions:[...run.companions],
        ...(run.seatSummary?{seats:run.seatSummary.seats,seatVersion:run.seatVersion}:{}),
        steps:(run.card.details.workflowRun.steps||[]).filter(step=>step.status==='running').map(step=>({companionId:step.companionId,deskChatId:step.deskChatId,started:step.started,queued:!!step.queued,
          ...(step.roleId?{roleId:step.roleId,gearName:step.gearName,model:step.model}:{}),
          ...(step.instanceId?{instanceId:step.instanceId,label:step.label}:{})}))}))};
  }

  // --- companions and rosters ---
  createCompanion(raw,{id=null,groupId=null,allowLegacyGears=false,legacyReadOnly=false}={}){
    const data=companionData(raw,null,{allowLegacyGears});
    if(legacyReadOnly)data.legacyReadOnly=true;
    requireRegisteredProvider(this.store,data.provider);
    for(const gear of data.gears)requireRegisteredProvider(this.store,gear.provider);
    const preferred=id&&/^[\w-]{1,40}$/.test(id)?id:null;
    const cid=this.intimacy?.allocateCompanionId(preferred)||(preferred&&!this.companion(preferred)?preferred:newId('c_')),time=now();
    this.validateCallTargets(cid,raw);
    this.db.prepare('INSERT INTO companions VALUES(?,?,?,?)').run(cid,JSON.stringify(data),time,time);
    if(groupId)this.addMember(groupId,cid,{quiet:true});
    this.broadcast('companions');return this.companion(cid);
  }
  updateCompanion(id,raw){
    const {roomsChanged,keepsakesChanged}=this.withProviderPermissions(setNativeSandbox=>{
      const old=this.companion(id);if(!old)throw fail('伙伴不存在',404);
      const tuning={model:old.model||'',effort:old.effort||'',service:old.service||''};
      if((Object.hasOwn(raw,'expectedProvider')&&old.provider!==raw.expectedProvider)||
        (Object.hasOwn(raw,'expectedTuning')&&!isDeepStrictEqual(tuning,raw.expectedTuning))||
        (Object.hasOwn(raw,'expectedOptions')&&!isDeepStrictEqual(old.rawOptions??old.options??{},raw.expectedOptions))){
        throw fail('伙伴设置已在其他窗口修改，请刷新后核对再保存',409);
      }
      if((Object.hasOwn(raw,'gears')||Object.hasOwn(raw,'provider'))&&Object.hasOwn(raw,'expectedGears')&&
        !isDeepStrictEqual(old.gears??[],Array.isArray(raw.expectedGears)
          ? raw.expectedGears.map(gear=>gear&&({...gear,provider:gear.provider||old.provider})) : raw.expectedGears)){
        throw fail('常用档位已在其他窗口修改，请刷新后核对再保存',409);
      }
      const {id:_,created,updated,...previous}=old,data=companionData(raw,previous);
      if(old.legacyReadOnly&&!Object.hasOwn(raw,'options')&&!Object.hasOwn(raw,'access')&&!raw.permissionEdit)
        data.legacyReadOnly=true;
      this.validateCallTargets(id,raw);
      for(const gear of data.gears){
        if(!old.gears.some(previous=>previous.id===gear.id&&previous.provider===gear.provider))
          requireRegisteredProvider(this.store,gear.provider);
      }
      if(raw.provider!==undefined)requireRegisteredProvider(this.store,data.provider);
      const providerChanged=data.provider!==old.provider;
      this.db.prepare('UPDATE companions SET data=?,updated=? WHERE id=?').run(JSON.stringify(data),now(),id);
      const nextById=new Map((data.gears||[]).map(gear=>[gear.id,gear]));
      const removedIds=new Set((old.gears||[]).map(gear=>gear.id).filter(gid=>!nextById.has(gid)));
      if(removedIds.size)this.pruneCallGears(id,data.gears);
      const changedProviderGears=new Set((old.gears||[]).filter(gear=>{
        const nextGear=nextById.get(gear.id);
        return nextGear&&(gear.provider||old.provider)!==(nextGear.provider||data.provider);
      }).map(gear=>gear.id));
      const firstChanged=old.gears[0]?.id!==data.gears[0]?.id;
      const roomsChanged=(providerChanged||removedIds.size>0||firstChanged||changedProviderGears.size>0)&&
        this.reconcileCompanionGearReferences(id,old,data,providerChanged,removedIds,changedProviderGears);
      if(removedIds.size||changedProviderGears.size)this.reconcileTemplateGears?.(id,data.gears[0],removedIds,nextById);
      if(raw.permissionEdit){
        const {gearId,expected,changes}=raw.permissionEdit;
        const gear=nextById.get(gearId);
        if(!gear||!Array.isArray(raw.expectedGears)||!Array.isArray(raw.gears))throw fail('请指定要保存的档位');
        if(!isDeepStrictEqual(expected,this.providerPermissionDefaults(gear.provider)))throw fail('供应商权限已在其他窗口修改，请重新打开设置',409);
        const fields=deskFieldsFor(gear.provider);
        if(!changes||typeof changes!=='object'||Array.isArray(changes)||Object.keys(changes).some(key=>
          !fields.some(field=>field.key===key)&&!(gear.provider==='codex'&&key==='sandbox'&&Object.hasOwn(changes,'permissionMode')))){
          throw fail('供应商权限设置无效');
        }
        this.syncProviderPermissions(gear.provider,changes,{partial:true,quiet:true,setNativeSandbox});
      }
      return {roomsChanged:roomsChanged||!!raw.permissionEdit,keepsakesChanged:this.intimacy?.syncKeepsakeUnlocksTx({...data,id})};
    });
    if(keepsakesChanged)this.intimacy.broadcast('intimacy',this.intimacy.keepsakeCatalog());
    this.broadcast('companions');
    if(roomsChanged)this.broadcast('rooms');
    return this.companion(id);
  }
  reconcileCompanionGearReferences(id,old,data,providerChanged,removedIds,changedProviderGears=new Set()){
    const previousFirst=old.gears[0]?.id??null,first=data.gears[0]?.id??null;
    const nextById=new Map((data.gears||[]).map(gear=>[gear.id,gear]));
    const removedChats=[];
    for(const gid of removedIds){
      removedChats.push(...this.db.prepare('SELECT chat_id FROM chat_companion_gears WHERE companion_id=? AND gear_id=?').all(id,gid));
      this.db.prepare('DELETE FROM last_direct_gears WHERE companion_id=? AND gear_id=?').run(id,gid);
      this.db.prepare('DELETE FROM chat_companion_gears WHERE companion_id=? AND gear_id=?').run(id,gid);
    }
    const bindings=this.store.setting('world.chatCompanions',{});
    const companion=this.companion(id);
    for(const {chat_id} of removedChats){
      const chat=this.store.chat(chat_id);
      if(!chat||bindings[chat_id]!==id)continue;
      const gear=this.workbenchGear(companion,chat);
      if(!hasGearModel(gear,companion.provider))continue;
      const target=this.companionTarget(chat,companion,gear);
      if(isRegisteredProvider(this.store,target.provider))this.store.updateChat(chat.id,target);
      this.recordChatGear(chat,id,gear.id);
    }
    let changed=this.collaborationStore.reconcileCompanionGearReferences(id,providerChanged,removedIds,previousFirst,first);
    const reset=config=>{
      if(!config)return null;
      if(!first){
        const next={...config,provider:data.provider,gearProvider:data.provider,gearId:null,model:'',effort:'',service:'',gearTemporary:false};
        const origin=config.permissionProvider||config.provider||old.provider;
        if(origin!==data.provider)retargetRoomPermissions(next,origin,data.provider);
        return next;
      }
      if(!Object.hasOwn(config,'gearId'))return null;
      const ref=config.gearId??previousFirst??first;
      const removed=removedIds.has(ref);
      const gearProviderChanged=!removed&&changedProviderGears.has(ref);
      const nullFollowingFirst=!removed&&config.gearId===null&&ref===first&&providerChanged;
      if(!removed&&!gearProviderChanged&&!nullFollowingFirst){
        if(config.gearId===null&&ref&&ref!==first)return {...config,gearId:ref};
        return null;
      }
      const targetGear=removed?data.gears[0]:nextById.get(ref)||data.gears[0];
      const targetProvider=targetGear.provider||data.provider;
      const nextGearId=removed?first:config.gearId===null?(ref===first?null:ref):config.gearId;
      const next={...config,gearId:nextGearId,gearProvider:targetProvider,provider:targetProvider};
      if(removed||gearProviderChanged||providerChanged||!config.gearTemporary||config.gearProvider!==targetProvider){
        Object.assign(next,{model:targetGear.model||'',effort:targetGear.effort||'',service:targetGear.service||'',gearTemporary:false});
      }
      if(config.provider!==targetProvider||(config.permissionProvider&&config.permissionProvider!==targetProvider)||providerChanged&&nextGearId===null){
        const origin=config.permissionProvider||config.provider||old.provider;
        retargetRoomPermissions(next,origin,targetProvider);
      }
      return next;
    };
    const rows=this.db.prepare('SELECT group_id FROM room_members WHERE companion_id=? AND member_config IS NOT NULL UNION ALL SELECT group_id FROM project_members WHERE companion_id=? AND member_config IS NOT NULL').all(id,id);
    for(const {group_id} of rows){
      const update=this.db.prepare(`UPDATE ${this.memberTable(group_id)} SET member_config=? WHERE group_id=? AND companion_id=?`);
      const config=reset(this.memberConfig(group_id,id));
      if(!config)continue;
      update.run(JSON.stringify(config),group_id,id);
      changed=true;
    }
    const configs=this.workbenchConfigs(),config=reset(configs[id]);
    if(config){
      this.store.setSetting('workflows.workbenchConfigs',{...configs,[id]:config});
      changed=true;
    }
    return changed;
  }
  deleteCompanion(id,{clearBond=false}={}){
    const old=this.companion(id);
    if(!old)throw fail('伙伴不存在',404);
    if([...this.runs.values()].some(run=>run.companions.has(id)))throw fail('这位伙伴正在工作，请先停止它参与的运行',409);
    const desks=this.db.prepare('SELECT desk_id FROM companion_desks WHERE companion_id=? UNION SELECT desk_id FROM companion_isolated_desks WHERE companion_id=?').all(id,id).map(row=>row.desk_id);
    withTx(this.db,()=>{
      this.intimacy?.handleCompanionDeletedTx(old,clearBond===true);
      for(const mount of this.mounts()){
        let changed=false;for(const [position,holder] of Object.entries(mount.assignments||{}))if(holder===id){mount.assignments[position]=null;changed=true;}
        if(changed)this.saveMount(mount);
      }
      for(const mount of this.collaborationStore.mounts()){
        const seats=Object.keys(mount.assignments).filter(roleId=>mount.assignments[roleId]===id);
        for(const roleId of seats){
          mount.assignments[roleId]=null;
          if(mount.seatGears)delete mount.seatGears[roleId];
        }
        if(seats.length)this.collaborationStore.writeMount(mount);
      }
      const workbenchConfigs=this.workbenchConfigs();
      if(Object.hasOwn(workbenchConfigs,id)){
        delete workbenchConfigs[id];
        this.store.setSetting('workflows.workbenchConfigs',workbenchConfigs);
      }
      const builtinKey=old.builtinKey||(DEFAULT_NEW_ROOM_COMPANIONS.some(spec=>spec.id===id)?id:null);
      if(builtinKey){
        const deleted=new Set(this.store.setting('world.deletedDefaultCompanions',[]));
        deleted.add(builtinKey);
        this.store.setSetting('world.deletedDefaultCompanions',[...deleted]);
      }
      this.db.prepare('DELETE FROM companions WHERE id=?').run(id);
      this.pruneCallGears(id,[]);
      const prune=this.db.prepare('UPDATE companions SET data=json_set(data,\'$.callTargets\',json(?)),updated=? WHERE id=?');
      for(const row of this.db.prepare("SELECT id,data FROM companions WHERE json_type(data,'$.callTargets')='array'").all()){
        const {callTargets}=JSON.parse(row.data);
        if(callTargets.includes(id))prune.run(JSON.stringify(callTargets.filter(target=>target!==id)),now(),row.id);
      }
      this.collaborationStore.cleanRememberedSeats();
      this.store.knowledge.removeOwner('companion',id);
      for(const desk of desks)this.db.prepare('DELETE FROM chats WHERE id=?').run(desk);
    });
    this.intimacy?.publishDeletion(id);
    this.broadcast('companions');return {ok:true};
  }
  addMember(groupId,companionId,{quiet=false,snapshot=false,memberConfig=null}={}){
    if(!this.db.prepare('SELECT id FROM groups WHERE id=? UNION ALL SELECT id FROM projects JOIN workbench_projects USING(id) WHERE id=?').get(groupId,groupId))throw fail('项目来源不存在',404);
    const base=this.companion(companionId);
    if(!base)throw fail('伙伴不存在',404);
    this.db.prepare(`INSERT OR IGNORE INTO ${this.memberTable(groupId)}(group_id,companion_id,added) VALUES(?,?,?)`).run(groupId,companionId,now());
    if(memberConfig&&typeof memberConfig==='object'){
      const cfg=memberConfigData(memberConfig,base,null);
      requireRegisteredProvider(this.store,cfg.provider);
      this.db.prepare(`UPDATE ${this.memberTable(groupId)} SET member_config=? WHERE group_id=? AND companion_id=?`).run(JSON.stringify(cfg),groupId,companionId);
    }else if(snapshot){
      const existing=this.memberConfig(groupId,companionId);
      if(!existing){
        const pBindings=this.store.setting('world.portraitBindings',{})||{};
        const aBindings=this.store.setting('world.avatarBindings',{})||{};
        const bBindings=this.store.setting('world.companionBehaviors',{})||{};
        const cfg={
          name:base.name,avatar:base.avatar,avatarImage:base.avatarImage||'',role:base.role||'',persona:base.persona||'',
          provider:base.provider,model:base.model||'',effort:base.effort||'',service:base.service||'',
          gearId:base.gears[0]?.id??null,gearProvider:base.provider,gearTemporary:false,
          ...(pBindings[companionId]?{portrait:pBindings[companionId]}:{}),
          ...(aBindings[companionId]?{vrm:aBindings[companionId]}:{}),
          ...(bBindings[companionId]?{behavior:bBindings[companionId]}:{})
        };
        this.db.prepare(`UPDATE ${this.memberTable(groupId)} SET member_config=? WHERE group_id=? AND companion_id=?`).run(JSON.stringify(cfg),groupId,companionId);
      }
    }
    if(!quiet)this.broadcast('rooms');return {ok:true,members:this.members(groupId)};
  }
  // Kept for Little Planet’s existing presence records until its layout migration.
  removeMember(sceneId,companionId){
    if(!this.store.rooms().some(scene=>scene.id===sceneId))throw fail('小星球布置不存在',404);
    this.db.prepare('DELETE FROM room_members WHERE group_id=? AND companion_id=?').run(sceneId,companionId);
    this.broadcast('companions');
    return {ok:true,members:this.members(sceneId)};
  }

  // --- workflows and mounts ---
  createWorkflow(raw){
    const data=workflowData(raw),id=newId('w_'),time=now();
    this.db.prepare('INSERT INTO workflows VALUES(?,?,?,?)').run(id,JSON.stringify(data),time,time);
    this.broadcast('workflows');return this.workflow(id);
  }
  updateWorkflow(id,raw){
    const old=this.workflow(id);if(!old)throw fail('工作流不存在',404);
    const {id:_,created,updated,...previous}=old,data=workflowData(raw,previous);
    this.db.prepare('UPDATE workflows SET data=?,updated=? WHERE id=?').run(JSON.stringify(data),now(),id);
    const positions=new Set(data.stages.flatMap(stage=>stage.positions.map(p=>p.id)));
    for(const mount of this.mounts().filter(m=>m.workflowId===id)){
      for(const key of Object.keys(mount.assignments||{}))if(!positions.has(key))delete mount.assignments[key];
      for(const key of positions)if(!(key in mount.assignments))mount.assignments[key]=null;
      this.saveMount(mount);
    }
    this.broadcast('workflows');return this.workflow(id);
  }
  deleteWorkflow(id){
    if(!this.workflow(id))throw fail('工作流不存在',404);
    if([...this.runs.values()].some(run=>run.workflowId===id))throw fail('这个工作流正在运行，请先停止',409);
    this.db.prepare('DELETE FROM workflows WHERE id=?').run(id);this.broadcast('workflows');return {ok:true};
  }
  assignments(workflow,raw={},old={}){return assignmentsFor(workflow,raw,old,id=>!!this.companion(id));}
  createMount(chatId,raw={}){
    const chat=this.store.chat(chatId);if(!chat||chat.options?.desk)throw fail('对话不存在',404);
    if(chat.project_bound&&chat.project_id){
      return this.createProjectMount(chat.project_id,{...raw,outputMode:'fixed_chat',targetChatId:chatId});
    }
    return this.insertMount(chat,null,raw);
  }
  createProjectMount(projectId,raw={}){
    if(!this.store.workbench.get(projectId))throw fail('项目不存在',404);
    if(this.deletingProjects.has(projectId))throw fail('项目正在删除',409);
    return this.insertMount(null,projectId,raw);
  }
  mountOutput(projectId,raw,mount){
    const outputMode=raw.outputMode===undefined?mount?.outputMode??'fixed_chat':raw.outputMode;
    if(outputMode!=='fixed_chat'&&outputMode!=='new_chat')throw fail('工作流输出方式无效');
    const chatId=raw.targetChatId===undefined?mount?.chatId??null:raw.targetChatId;
    if(outputMode==='new_chat')return {outputMode,chatId:null,targetChatMissing:false};
    if(chatId!==null){
      const chat=this.store.chat(chatId);
      if(!chat?.project_bound||chat.project_id!==projectId||chat.options?.desk)throw fail('请选择当前项目的对话');
    }
    return {outputMode,chatId,targetChatMissing:false};
  }
  insertMount(chat,projectId,raw){
    const workflow=this.workflow(raw.workflowId);if(!workflow)throw fail('工作流不存在',404);
    const {chatId,...output}=projectId?this.mountOutput(projectId,raw):{chatId:chat.id};
    const data={enabled:raw.enabled===true,trigger:triggerData(raw.trigger||{type:'manual'}),missed:raw.missed==='skip'?'skip':'once',
      assignments:this.assignments(workflow,raw.assignments),nextAt:null,lastRunAt:null,lastStatus:null,lastMessageId:null,lastNote:'',proposals:[],
      ...(projectId?{...output,lastChatId:null}:{})};
    data.nextAt=data.enabled?nextSlot(data.trigger,Date.now()):null;
    const id=newId('m_'),time=now();
    this.db.prepare('INSERT INTO workflow_mounts(id,chat_id,workflow_id,data,created,updated,project_id) VALUES(?,?,?,?,?,?,?)').run(id,chatId,workflow.id,JSON.stringify(data),time,time,projectId);
    if(workflow.ledger)this.ledger.ensure(this.mount(id),workflow).catch(()=>{});
    this.broadcast('mounts',chatId);return this.mountView(this.mount(id));
  }
  updateMount(id,raw={}){
    const mount=this.mount(id);if(!mount)throw fail('挂载不存在',404);
    const workflow=this.workflow(mount.workflowId);
    if(raw.outputMode!==undefined||raw.targetChatId!==undefined){
      if(this.running(id))throw fail('这个工作流正在运行，请先停止',409);
      if(!mount.projectId)throw fail('请选择工作台项目');
      Object.assign(mount,this.mountOutput(mount.projectId,raw,mount));
    }
    if(raw.trigger!==undefined)mount.trigger=triggerData(raw.trigger);
    if(raw.missed!==undefined)mount.missed=raw.missed==='skip'?'skip':'once';
    if(raw.enabled!==undefined){if(typeof raw.enabled!=='boolean')throw fail('启用状态无效');mount.enabled=raw.enabled;}
    if(raw.assignments!==undefined){
      const assignments=this.assignments(workflow,raw.assignments,mount.assignments);
      for(const seat of Object.keys(mount.seatGears||{}))if(mount.assignments[seat]!==assignments[seat])delete mount.seatGears[seat];
      mount.assignments=assignments;
    }
    if(raw.trigger!==undefined||raw.enabled!==undefined)mount.nextAt=mount.enabled?nextSlot(mount.trigger,Date.now()):null;
    this.saveMount(mount);
    this.broadcast('mounts',mount.chatId);return this.mountView(this.mount(id));
  }
  deleteMount(id){
    const mount=this.mount(id);if(!mount)throw fail('挂载不存在',404);
    if(this.running(id))throw fail('这个工作流正在运行，请先停止',409);
    this.db.prepare('DELETE FROM workflow_mounts WHERE id=?').run(id);this.broadcast('mounts',mount.chatId);return {ok:true};
  }
  saveCollabMount(chatId,raw){return this.collaborationStore.saveMount(chatId,raw);}
  updateCollabMount(mountId,raw){return this.collaborationStore.updateMount(mountId,raw);}
  deleteCollabMount(mountId){return this.collaborationStore.deleteMountById(mountId);}
  runCollabMount(mountId,raw){
    const mount=this.collaborationStore.mountById(mountId);
    if(!mount)throw fail('协作挂载不存在',404);
    return this.runCollab(mount.chatId,{...raw,mountId});
  }
  collabBlockers(mount){return this.collaborationStore.blockers(mount);}
  deleteCollaboration(id){return this.collaborationStore.delete(id);}
  runCollab(chatId,raw,edit){return runCollaboration(this,chatId,raw,edit);}

  // --- scheduler ---
  tick(time=Date.now()){
    if(this.closing)return;
    this.flushPendingFinishes();
    for(const mount of this.mounts()){
      if(this.deletingProjects.has(mount.projectId))continue;
      if(!mount.enabled||mount.trigger.type==='manual')continue;
      if(!mount.nextAt){mount.nextAt=nextSlot(mount.trigger,time);this.saveMount(mount);continue;}
      if(mount.nextAt>time)continue;
      const late=time-mount.nextAt>GRACE_MS,blockers=this.blockers(mount);
      mount.nextAt=nextSlot(mount.trigger,time);
      const sharing=this.workflow(mount.workflowId)?.ledger?this.ledgerRun(this.ledger.target(mount).key):null;
      if(this.running(mount.id))mount.lastNote=`${localTime(time)} 到点时上次运行仍在进行，本次跳过`;
      else if(sharing)mount.lastNote=`${localTime(time)} 到点时同项目的对话「${clip(this.store.chat(sharing.chatId)?.title||'',30)}」正在用同一份台账运行，本次跳过`;
      else if(blockers.length)mount.lastNote=`${localTime(time)} 未运行：${blockers.join('；')}`;
      else if(late&&mount.missed==='skip')mount.lastNote=`${localTime(time)} 错过的运行已按设置跳过`;
      else{this.saveMount(mount);this.runMount(mount.id,{trigger:late?'catchup':'schedule'}).catch(()=>{});continue;}
      this.saveMount(mount);this.broadcast('mounts',mount.chatId);
    }
  }

  // --- runs ---
  createRun(chat,meta,{makeUser,receipt,targets,includeChat=false,deferPublish=false,edit}={}){
    const runId=newId('r_'),workId=meta.workId||'run:'+runId;
    const create=()=>{
      if(edit)this.runner.assertCanEdit(chat.id);
      const user=makeUser?.(workId);
      const workflowRun={id:runId,status:'running',started:now(),ended:null,notes:[],steps:[],
        timeLimitMinutes:this.stepMinutes(),...meta,workId,...user?{userMessageId:user.id}:{}};
      const card=this.store.message(chat.id,'assistant',null,cardText(workflowRun),'running',{liveRevision:0,workflowRun});
      const response={...meta.kind==='adhoc'?{}:{run:runId},message:includeChat?structuredClone(card):card,...user?{user}:{},
        ...(includeChat?{chatId:chat.id,chat:this.store.chat(chat.id)}:{})};
      receipt?.(response,targets);
      return {card,user,response};
    };
    const created=receipt||edit?withTx(this.db,create):create();
    const run={id:runId,workId,chatId:chat.id,mountId:meta.mountId||null,workflowId:meta.workflowId||null,...created,desks:new Set(),companions:new Set(),stopped:false};
    if(!deferPublish)this.publishRun(run,{truncated:!!edit});
    return run;
  }
  publishRun(run,{truncated=false}={}){
    const {id,chatId,card,user}=run;
    this.runs.set(id,run);
    const queue=this.store.queue?.snapshot?.(chatId)||{};
    this.broadcastRaw('message',{chatId,...user?{inputs:[user]}:{},message:card,chat:this.store.chat(chatId),...queue});
    this.broadcastRaw('refresh',{chatId,...truncated?{truncated:true}:{}});this.broadcast('runs',chatId);
  }
  // A step started, queued or ended: the card changes, and so does who is at work in the room.
  stepChanged(run,{publish=true}={}){this.saveCard(run,{publish});if(publish)this.broadcast('runs',run.chatId);}
  saveCard(run,{publish=true}={}){
    const card=run.card;card.details.workflowRun.updatedAt=now();card.details.liveRevision=(card.details.liveRevision||0)+1;card.content=cardText(card.details.workflowRun);
    const save=()=>this.store.saveMessage(card);
    const settlements=card.details.workflowRun.bondSettlements;
    if(settlements?.length&&this.intimacy)this.intimacy.saveCompletion(save,settlements);
    else save();
    if(publish)this.broadcastRaw('message',{chatId:card.chat_id,message:card,chat:this.store.chat(card.chat_id)});
  }
  stopCollabChildren(root,owner,note){
    for(const child of root.collab.children)
      if(child.parent===owner)this.stopCollabCall(child,note);
  }
  stopCollabCall(call,note){
    if(call.settled||call.stopped)return;
    call.stopped=true;call.stopNote=note;call.step.notes.push(note);
    call.swarmStopController?.abort();
    for(const desk of call.desks)this.runner.stop(desk).catch(()=>{});
    this.stopCollabChildren(call.root,call,note);
  }
  stopRun(runId,note='已手动停止'){
    const run=this.runs.get(runId);
    if(!run){
      const call=this.collabCalls.get(runId);if(!call)throw fail('这次运行已经结束',404);
      this.stopCollabCall(call,note);this.saveCard(call.root);
      return {ok:true};
    }
    if(run.pendingFinish)return {ok:true};
    if(run.swarmWritebackInProgress){
      run.swarmDeferredStop=true;
      return {ok:true};
    }
    if(!run.stopped){
      run.stopped=true;run.card.details.workflowRun.notes.push(note);
      run.swarmStopController?.abort();
      for(const desk of run.desks)this.runner.stop(desk).catch(()=>{});
      if(this.runner.active.get(run.chatId)?.dispatchCardId===run.card.id)
        this.runner.stop(run.chatId).catch(()=>{});
      if(run.collab){
        run.collab.closing=true;
        this.stopCollabChildren(run,run,note);
        this.saveCard(run);
      }
      // Drafts waiting behind a stopped run wait for the user instead of starting on their own.
      if(run.card.details.workflowRun.kind!=='call'&&!run.collab?.modelGrant){
        this.store.queue.hold(run.chatId,'当前任务已停止');
        this.broadcastRaw('message',this.runner.packet(run.chatId));
      }
    }
    return {ok:true};
  }
  async stopChat(chatId){
    const runs=[...this.runs.values()].filter(run=>run.chatId===chatId);
    for(const run of runs)this.stopRun(run.id,'对话被删除，运行已停止');
    await Promise.allSettled(runs.map(run=>run.promise));
  }
  async stopProject(projectId,remove){
    if(this.deletingProjects.has(projectId))throw fail('项目正在删除',409);
    this.deletingProjects.add(projectId);
    try{
      const runs=[...this.runs.values()].filter(run=>run.projectId===projectId||this.store.chat(run.chatId)?.project_id===projectId);
      for(const run of runs)this.stopRun(run.id,'项目被删除，运行已停止');
      await Promise.allSettled(runs.map(run=>run.promise));
      return await remove?.();
    }finally{this.deletingProjects.delete(projectId);}
  }
  settleCowork(result,chatId){
    if(!this.intimacy||result.kind==='exam'||result.planner)return;
    const ids=new Set((result.steps||[]).filter(step=>step.status==='done'&&step.output?.trim()&&!step.directReply&&step.companionId!==MAIN.id).map(step=>step.companionId));
    const workId=result.workId||'run:'+result.id;
    const settlements=[...ids].map(companionId=>this.intimacy.coworkSettlement({companionId,workId,chatId,runId:result.id})).filter(Boolean);
    if(settlements.length)result.bondSettlements=settlements;
  }
  finish(run){
    if(!this.runs.has(run.id)||run.pendingFinish)return;
    const result=run.card.details.workflowRun;
    if(run.stopped)result.status='stopped';
    else if(result.status==='running'||result.status==='planning')result.status=(result.steps||[]).some(s=>s.verify&&s.verdict==='pass')?'passed':'done';
    result.ended=now();run.card.status='complete';
    run.pendingFinish=true;this.pendingFinishes.add(run);
    this.persistFinish(run);
  }
  flushPendingFinishes(){
    for(const run of this.pendingFinishes)this.persistFinish(run);
  }
  persistFinish(run){
    const card=run.card,result=card.details.workflowRun;
    try{
      if(!result.bondSettlements)this.settleCowork(result,run.chatId);
      this.saveCard(run,{publish:false});
    }catch(error){
      run.finishError=redact(error.message);
      if(!this.closing&&!this.finishRetryTimer){
        this.finishRetryTimer=setTimeout(()=>{
          this.finishRetryTimer=null;
          this.flushPendingFinishes();
        },250);
        this.finishRetryTimer.unref?.();
      }
      return;
    }
    this.pendingFinishes.delete(run);run.pendingFinish=false;delete run.finishError;
    if(!this.pendingFinishes.size){clearTimeout(this.finishRetryTimer);this.finishRetryTimer=null;}
    this.runs.delete(run.id);
    if(run.workflowId&&run.mountId){
      try{
        const mount=this.mount(run.mountId);
        if(mount){
          mount.lastStatus=result.status;mount.lastMessageId=card.id;
          if(mount.projectId)mount.lastChatId=run.chatId;
          this.saveMount(mount);
        }
      }catch(error){console.warn(redact(error.message));}
    }
    try{
      this.broadcastRaw('message',{chatId:run.chatId,message:card,chat:this.store.chat(run.chatId)});
      this.broadcastRaw('refresh',{chatId:run.chatId});this.broadcast('runs',run.chatId);
    }catch(error){console.warn(redact(error.message));}
    // Inspect the queue before dispatch can consume its head. Failed runs
    // hold the remaining drafts for a manual decision.
    if(!this.closing&&result.kind!=='call'&&!run.collab?.modelGrant){
      const failed=['failed','verify-failed','needs-attention'].includes(result.status);
      if(failed||run.stopped){
        try{
          const reason=run.stopped?'当前任务已停止':result.status==='needs-attention'?'当前任务需要处理':'当前任务已失败';
          const current=run.stopped?this.store.queue.snapshot(run.chatId):null;
          if(!current||current.queue.length&&current.queuePauseReason!==reason){
            this.store.queue.hold(run.chatId,reason);
            this.broadcastRaw('message',this.runner.packet(run.chatId));
          }
        }catch(error){console.warn(redact(error.message));}
      }
      const steps=result.steps||[],last=conclusionStep(result);
      // An orchestration can retry the same seat. Its latest result is the
      // one that counts. Parallel panel stages are separate assignments.
      const participants=result.collabEngine==='orchestrate'
        ?[...new Map(steps.filter(step=>step.callId).map(step=>[step.positionId,step])).values()]
        :result.collabEngine==='swarm'
          ?[...new Map(steps.map(step=>[step.instanceId||step.positionId,step])).values()]
          :steps;
      const missing=participants.some(step=>['failed','stopped'].includes(step.status));
      const partial=missing&&(!failed||result.kind==='adhoc'&&steps.some(step=>step.status==='done'));
      const status=partial&&!run.stopped?'partial':result.status;
      const reason=failed&&(result.failureReason||steps.findLast(step=>step.status==='failed')?.error||result.notes.at(-1));
      try{this.onFinished?.({chatId:run.chatId,completionId:run.id,kind:'workflow',status,label:result.title||'',text:reason||last?.output||last?.error||result.notes.at(-1)||''});}catch{}
      if(!failed&&!run.stopped)this.runner.dispatchQueue(run.chatId).catch(()=>{});
    }
  }
  // Runs the body in the background; any error fails the card, and the card is always finished.
  launch(run,body){
    run.promise=(async()=>{
      try{await body();}
      catch(error){
        const card=run.card.details.workflowRun,reason=redact(error.message).slice(0,2000);
        card.status='failed';card.notes.push(reason);
        if(card.kind==='collab')card.failureReason=reason;
      }
      finally{this.finish(run);}
    })();
  }
  addStep(run,row,attempt=0){
    const companion=this.participant(row.companionId);
    const stepName=row.spec?.name||row.companionName||companion?.name||'（已删除的伙伴）';
    const stepAvatar=row.spec?.avatar||companion?.avatar||'';
    const stepAvatarImage=row.spec?.avatarImage!==undefined?row.spec.avatarImage:(companion?.avatarImage||'');
    const step={key:row.key||row.companionId,order:row.order,positionId:row.positionId||null,label:row.label||'',stageName:row.stageName||'',
      task:row.task,verify:!!row.verify,companionId:row.companionId,companionName:stepName,avatar:stepAvatar,avatarImage:stepAvatarImage,
      ...(row.instanceId?{instanceId:row.instanceId}:{}),
      ...(row.instanceLabel?{instanceLabel:row.instanceLabel}:{}),
      ...(row.instanceLabelEn?{instanceLabelEn:row.instanceLabelEn}:{}),
      ...(row.isSwarmConclusion?{isSwarmConclusion:true}:{}),
      ...(row.spec?{spec:{...row.spec}}:{}),
      ...(row.directReply?{directReply:true}:{}),
      ...(row.spec?.gearName?{roleId:row.positionId,gearName:row.spec.gearName,provider:row.spec.provider,model:row.spec.model}:{}),
      ...(row.callId?{callId:row.callId,roleId:row.positionId,dispatchOrder:row.dispatchOrder,callSeq:row.callSeq,caller:row.caller,parentCallId:row.parentCallId}:{}),
      status:'waiting',attempt,deskChatId:null,deskMessageId:null,output:'',error:'',verdict:null,notes:[],ledger:null,started:null,ended:null,...row.seat?{seat:{...row.seat}}:{}};
    run.card.details.workflowRun.steps.push(step);if(companion&&!companion.main&&!row.directReply)run.companions.add(companion.id);
    return step;
  }
  async resolveRunAttachments(rawAttachments=[]){
    if(rawAttachments==null)return {ids:[],imageIds:[],details:{}};
    const rows=this.runner.checkAttachments(rawAttachments);
    if(!rows.length)return {ids:[],imageIds:[],details:{}};
    const ids=rows.map(r=>r.id);
    const attached=this.runner.attachments?await this.runner.attachments.resolve(ids):rows;
    const attachmentContext=this.runner.attachments?.context(attached)||'';
    const details={
      attachments:attached.map(r=>this.runner.attachments.metadata(r)),
      ...(attachmentContext?{attachmentContext}:{})
    };
    const imageIds=attached.filter(r=>r.mime?.startsWith('image/')).map(r=>r.id);
    return {ids,imageIds,details};
  }
  // A manual run may carry one instruction (and optional attachments) from the input box; it goes to every position of this run only.
  async runMount(mountId,{trigger='manual',text:request='',attachments:rawAttachments=[],queued=null,workId=null,receipt}={},edit){
    if(request!=null&&typeof request!=='string'||String(request||'').length>100000)throw fail('本次要求最多 100000 字符');
    request=String(request||'').trim();
    const attached=rawAttachments!=null&&(!Array.isArray(rawAttachments)||rawAttachments.length)
      ?await this.resolveRunAttachments(rawAttachments)
      :{ids:[],imageIds:[],details:{}};
    const syntheticRequest=!request&&attached.ids.length>0;
    if(syntheticRequest)request='请查看这些附件。';
    const mount=this.mount(mountId);if(!mount)throw fail('挂载不存在',404);
    if(this.deletingProjects.has(mount.projectId))throw fail('项目正在删除',409);
    if(this.running(mountId))throw fail('这个工作流正在运行',409);
    const blockers=this.blockers(mount);if(blockers.length)throw fail(blockers.join('；'),409);
    const workflow=this.workflow(mount.workflowId);
    const ledger=workflow.ledger?this.ledger.target(mount):null,sharing=ledger&&this.ledgerRun(ledger.key);
    if(sharing)throw fail(`同项目的对话「${clip(this.store.chat(sharing.chatId)?.title||'',30)}」正在运行这个工作流，它们共用一份台账，请等它结束`,409);
    workId ||= queued?.details?.workId || (queued?'queue:'+queued.chat_id+':'+(queued.client_id||queued.id):null);
    const dispatch={mountId,...syntheticRequest?{syntheticRequest}:{}};
    const {run,chat,history}=withTx(this.db,()=>{
      let chat=this.store.chat(mount.chatId);
      if((queued||edit)&&(queued?.chat_id||edit.chatId)!==chat?.id)throw fail('工作流输出对话已更改，请重新发送',409);
      if(mount.projectId&&!chat){
        const project=this.store.workbench.get(mount.projectId);
        chat=this.store.newChat({project_id:project.id,project_bound:1,world_visible:0,follow_project:1,
          workspace:project.workspace,workspaces:project.workspaces,
          title:mount.outputMode==='new_chat'?`${workflow.name} · ${localTime(Date.now())}`:workflow.name},{discoverProject:false});
      }
      const makeUser=workId=>{
        const user=queued?this.store.queue.consume(queued,{...attached.details,dispatch})
          :request?this.store.message(chat.id,'user',null,request,'complete',{...attached.details,dispatch,workId},{editId:edit?.messageId}):null;
        if(user&&chat.title==='新对话')chat=this.store.updateChat(chat.id,{title:request.replace(/\s+/g,' ').slice(0,36)});
        return user;
      };
      const rows=workflow.stages.flatMap((stage,index)=>stage.positions.map(position=>{
        const companion=this.companion(mount.assignments[position.id]);
        const spec=this.snapshotSpec(companion.id,mount.seatGears?.[position.id],chat);
        return {key:position.id,order:index+1,positionId:position.id,stageName:stage.name,label:position.name,task:position.task,verify:position.verify,companionId:companion.id,companionName:companion.name,...(spec?{spec}:{})};
      }));
      const run=this.createRun(chat,{kind:'workflow',workId,title:`工作流「${workflow.name}」`,mountId,workflowId:workflow.id,workflowName:workflow.name,trigger,plan:{source:'workflow',rows},ledger:workflow.ledger},
        {makeUser,receipt,includeChat:true,deferPublish:true,edit,targets:{mountId,seats:rows.map(({positionId,companionId})=>({positionId,companionId}))}});
      const output=mount.projectId?{lastChatId:chat.id,lastMessageId:run.card.id,
        ...(mount.outputMode==='fixed_chat'?{chatId:chat.id}:{})}:{};
      this.saveMount({...mount,...output,lastRunAt:now(),lastNote:''});
      return {run,chat,history:prompts.userNotes(edit?.prior??this.store.messages(chat.id),mount.lastMessageId)};
    });
    run.projectId=mount.projectId;run.ledgerKey=ledger?.key||null;
    const context={mode:'workflow',mount,workflow,ledger,trigger,request,attachmentIds:attached.ids,retries:workflow.retries,ledgerLog:[],history};
    this.publishRun(run,{truncated:!!edit});this.broadcast('mounts',chat.id);
    this.launch(run,async()=>{
      if(ledger)await this.ledger.ensure(mount,workflow,ledger);
      await this.executeRows(run,chat,context);
      if(ledger)await this.ledger.close(run,ledger,workflow,context);
    });
    return run.response;
  }
  async dispatch(chatId,raw={},workId=null,receipt,edit=null){
    const value=raw.text, texQuote=raw.texQuote ?? '';
    if(typeof texQuote!=='string')throw fail('TeX 引用必须是文本');
    if(typeof value!=='string'||!value.trim()||value.length+texQuote.length>100000)throw fail('请输入 1–100000 字符的消息');
    const chat=this.store.chat(chatId);if(!chat||chat.options?.desk)throw fail('对话不存在',404);
    const attached=raw.attachments!=null&&(!Array.isArray(raw.attachments)||raw.attachments.length)
      ?await this.resolveRunAttachments(raw.attachments)
      :{ids:[],imageIds:[],details:{}};
    const directTarget=edit?{companionId:raw.companionId,gearId:raw.gearId}:{};
    const reply=this.runner.replyCompanion(chat,directTarget);
    const mentions=parseMentions(value,this.chatCompanions(chat),{main:true,current:reply,refs:raw.mentionRefs});
    // Single-direction dispatch uses an isolated desk even for the currently bound companion.
    if(raw.isolated===true)for(const mention of mentions)if(mention.companion.main){
      if(mention.companion.id===MAIN.id)throw fail('单向可见需要点名具体伙伴');
      mention.companion={...mention.companion,main:false};
    }
    const unique=[...new Map(mentions.map(m=>[m.companion.id,m])).values()],main=unique.some(m=>m.companion.main);
    if(!unique.length)throw fail('没有点名要收到消息的伙伴');
    if(main&&unique.length===1){
      const started=await this.runner.start(chatId,texQuote+value,attached.ids,{workId,
        ...(edit?{editId:edit.messageId,editHistory:edit.prior,themeCommand:true,runRef:edit.runRef,...directTarget}:{}),
        receipt:receipt&&(({user,assistant},targets)=>receipt({user,message:assistant},targets))});
      return {...(edit?{id:started.id}:{}),user:started.user,message:started.assistant};
    }
    if(main)requireSelectedModel(chat.provider,this.runner.turnOptions(chat,{}).options);
    // Snapshot the selected gear for each mention at send time.
    const sendTimeSpecs=new Map();
    for(const m of unique)if(!m.companion.main)sendTimeSpecs.set(m.companion.id,this.snapshotSpec(m.companion.id,undefined,chat));
    // One-way: the companions get only this message; their answers still come back to the conversation.
    const isolated=raw.isolated===true,flag=isolated?{isolated:true}:{};
    const makeUser=workId=>{
      const details={...attached.details,workId,dispatch:{companions:unique.filter(m=>!m.companion.main).map(m=>m.companion.id),...main?{main:true}:{},...flag}};
      if(raw.mentionRefs?.length)details.mentionRefs=raw.mentionRefs.map(ref=>({
        companionId:ref.companionId,start:ref.start+texQuote.length,end:ref.end+texQuote.length
      }));
      const user=this.store.message(chatId,'user',null,texQuote+value,'complete',details,{editId:edit?.messageId});
      if(chat.title==='新对话')this.store.updateChat(chatId,{title:value.replace(/\s+/g,' ').slice(0,36)});
      return user;
    };
    const multiMention=unique.length>1;
    const directOptions=chat.options?.[chat.provider]||{};
    const directAuthor=reply||(main&&this.companions().find(person=>person.id.startsWith('default_')&&person.provider===chat.provider));
    const directGear=reply?.gears?.find(gear=>
      (gear.provider||reply.provider)===chat.provider&&gear.model===(directOptions.model||'')&&
      (gear.effort||'')===(directOptions.effort||'')&&
      (chat.provider!=='deepseek'||(gear.service||'')===(directOptions.provider||'')));
    const directSpec={name:directAuthor?.name||providerDefinition(chat.provider).name,
      avatar:directAuthor?.avatar||'',avatarImage:directAuthor?.avatarImage||'',
      provider:chat.provider,model:directOptions.model||'',gearName:directGear?.name||''};
    const names=unique.map(({companion})=>companion.main?directSpec.name:companion.name);
    const plan={source:'direct',rows:unique.map(({companion})=>({
      order:1,key:companion.id+':1',companionId:companion.id,companionName:companion.main?directSpec.name:companion.name,task:value,verify:false,
      ...(companion.main?{directReply:true,spec:directSpec}:{spec:sendTimeSpecs.get(companion.id)})
    }))};
    const run=this.createRun(chat,{kind:'adhoc',workId,title:'点名 '+names.join('、'),trigger:'dispatch',...flag,status:'running',plan},
      {makeUser,receipt,deferPublish:true,edit,targets:{seats:[...sendTimeSpecs.keys()].map(companionId=>({companionId}))}});
    const {user}=run;
    for(const mention of unique)if(!mention.companion.main)run.companions.add(mention.companion.id);
    const context={mode:'adhoc',isolated,disableCompanionCalls:multiMention,directCompanionId:main?reply?.id:undefined,text:value,texQuote,userMessageId:user.id,cardId:run.card.id,attachmentIds:attached.ids};
    this.publishRun(run,{truncated:!!edit});
    this.launch(run,()=>this.executeRows(run,chat,context));
    return edit?{...run.response,run:run.id}:run.response;
  }
  // --- calls between companions ---
  // Who calls from this chat, and whom it may call. A desk calls as its companion, for the
  // conversation it works for; exam seats and Starport's own desks (planners, summaries) never
  // call. A companion may call itself, but cannot call back into another ancestor.
  callGrant(chat,{disableCompanionCalls=false,companionId=this.runner.replyCompanion?.(chat,{})?.id??null,options,requestText='',themeBrief=null,userMessageId=null}={}){
    if(!chat||disableCompanionCalls)return null;
    const desk=chat?.options?.desk;
    if(desk?.collabRunId){
      const root=this.runs.get(desk.collabRunId),session=root?.collab;
      const owner=desk.runId===root?.id?root:this.collabCalls.get(desk.runId);
      if(!session||session.closing||session.template.engine!=='orchestrate'||root.stopped||!owner?.desks.has(chat.id)||owner.stopped
        ||(owner!==root&&(owner.root!==root||owner.step.positionId!==desk.collabRoleId)))return null;
      const seat=session.seats.get(desk.collabRoleId),parent=this.store.chat(root.chatId);
      if(!parent||!seat||seat.companionId!==desk.companionId||!this.companion(seat.companionId))return null;
      // A live call owns its ancestry. Ignore supplied chain metadata for collaboration desks.
      const path=owner.chain??[seat.role.id];
      const callees=collaborationCallees(session,path).filter(callee=>{
        if(!this.companion(callee.id))return false;
        if(!session.modelGrant)return true;
        try{this.assertModelCollabSeat(session.modelGrant,session.seats.get(callee.roleId));return true;}
        catch(error){if(error.status===409)return false;throw error;}
      });
      if(!callees.length)return null;
      const callerOptions=options??validateOptions(chat.provider,chat.options?.[chat.provider]);
      return {chat:parent,callerId:seat.companionId,callerName:seat.spec.name,callerRoleId:seat.role.id,callerRoleName:seat.role.name,callerGearName:seat.spec.gearName,
        callees,workId:root.workId,collabRoot:root,deskId:chat.id,owner,callerOptions};
    }
    if(desk&&(!desk.companionId||desk.exam||desk.isolated||desk.mountId))return null;
    const parent=desk?this.store.chat(desk.parentChatId):chat;
    const owner=this.runs.get(desk?.runId);
    const parentCall=desk?.call&&owner?.desks.has(chat.id)?owner:null;
    if(desk?.call&&(!parentCall||parentCall.stopped||parentCall.themeCall))return null;
    const chain=parentCall?.callChain||[];
    const {companionCallMode:mode,companionCallAllowlist:allowlist}=this.settings();
    if(!parent||chain.length>=CALL_DEPTH||mode==='architecture')return null;
    const callerId=desk?desk.companionId:companionId;
    const companions=this.companions();
    const caller=companions.find(person=>person.id===callerId);
    const callees=this.callableCompanions(callerId,{chain,companions,allowlist});
    if(!callees.length)return null;
    const explicit=themeBrief!==null?false:parentCall?parentCall.callExplicit:!!requestText&&requestsCollaboration(requestText,[
      ...callees.filter(person=>person.id!==callerId).flatMap(person=>[person.name,...person.gears.map(gear=>gear.name)]),
      ...this.collaborationStore.list().flatMap(template=>[template.name,template.nameEn])
    ]);
    if(themeBrief===null&&!this.callModePermits(explicit,mode))return null;
    const grant={chat:parent,callerId,callerName:caller?.name||'当前对话的伙伴',
      chain:[...chain,callerId],parentCallId:parentCall?.id||null,
      explicit,userMessageId,mode,canRunCollaboration:!parentCall,
      workId:desk?.workId||owner?.workId||this.runner.active.get(chat.id)?.workId,
      callerRuntime:{provider:chat.provider,access:caller?.access,options:options??validateOptions(chat.provider,chat.options?.[chat.provider])},
      callees:callees.map(({id,name,avatar,role,gears})=>({id,name,avatar,role,gears:gears.map(({id,name})=>({id,name}))}))};
    return themeGrant(grant,themeBrief,companions);
  }
  callModePermits(explicit,mode=this.settings().companionCallMode){
    return mode==='auto'||mode==='explicit'&&explicit===true;
  }
  assertModelCollabSeat(grant,{companionId,spec,role}){
    const settings=this.settings(),person=this.companion(companionId);
    if(!this.callModePermits(grant.explicit)||!person?.gears.some(gear=>gear.id===spec.gearId)||
      !gearAllowed(settings.companionCallAllowlist,companionId,spec.gearId)||!this.callProviderReady(spec.provider))
      throw fail(`「${role.name}」的档位无法用于伙伴发起的协作，请检查名单、档位和工具状态`,409);
  }
  callSpec(chat,callee,gear=null){
    const companion=this.companion(callee.id);
    const preferred=this.workbenchGear(companion,chat);
    const tuning=gear||callee.gears.find(item=>item.id===preferred?.id)||callee.gears[0];
    if(!tuning)throw fail('该档位尚未就绪，请指定已就绪的档位');
    return this.snapshotSpec(callee.id,{mode:'preset',gearId:tuning.id},chat);
  }
  // One caller's turn: the calls it hands out, which it collects with wait. When the turn ends,
  // whatever it never collected is stopped.
  callSession(grant){
    const calls=new Map(),collected=new Set();let count=0,closed=false,launching=false,collaborationLaunch=null;
    const assertActive=()=>{
      if(closed||!this.store.chat(grant.chat.id)||!this.callModePermits(grant.explicit))throw fail('本轮没有伙伴调用权限',409);
    };
    const checkBudget=()=>{
      if(count>=CALL_LIMIT)throw fail(`这一轮最多调用 ${CALL_LIMIT} 次伙伴`);
      if([...calls.values()].filter(call=>this.runs.has(call.run.id)).length+Number(launching)>=CALL_PARALLEL)
        throw fail(`同时最多 ${CALL_PARALLEL} 个调用在进行，先取回已有的结果`);
    };
    const modelGrant={...grant,assertActive};
    const collaboration=grant.canRunCollaboration?{
      list:()=>{
        assertActive();
        const architectures=[];
        for(const {id} of this.collaborationStore.list()){
          let selection;
          try{selection=prepareCollaboration(this,grant.chat.id,{collabId:id,modelGrant});}
          catch(error){if(error.status>=400&&error.status<500)continue;throw error;}
          const {template,seats}=selection;
          architectures.push({id,name:template.name,description:template.description,engine:template.engine,
            seats:[...seats.values()].map(({role,companionId,spec})=>({roleId:role.id,role:role.name,
              companionId,companion:spec.name,gearId:spec.gearId,gear:spec.gearName}))});
        }
        return {architectures};
      },
      start:async({collabId,task}={})=>{
        assertActive();checkBudget();
        if(typeof collabId!=='string'||!collabId||typeof task!=='string'||!task.trim()||task.length>20000)
          throw fail('请指定协作架构 ID 和 1–20000 字符的任务');
        if(launching||[...calls.values()].some(call=>call.architecture&&this.runs.has(call.run.id)))
          throw fail('请先取回当前协作架构的结果',409);
        launching=true;count++;
        const launch=runCollaboration(this,grant.chat.id,{collabId,text:task,workId:grant.workId},undefined,modelGrant)
          .then(run=>{
            const {id}=run,card=run.card.details.workflowRun;
            calls.set(id,{run,architecture:true,callee:{name:card.collabName},step:card});
            if(closed)this.stopRun(id,'发起协作的回合已结束');
            return {callId:id,collabId,architecture:card.collabName,status:'running'};
          }).catch(error=>{count--;throw error;}).finally(()=>{launching=false;});
        collaborationLaunch=launch;
        return launch;
      }
    }:null;
    return {callees:grant.callees,collab:!!grant.collabRoot,collaboration,
      start:async(args={})=>{
        if(closed)throw fail('本次调用已结束',409);
        const name=String(args.companion||'').trim().replace(/^@/,''),task=typeof args.task==='string'?args.task.trim():'';
        if(!task||task.length>20000)throw fail('任务说明应为 1–20000 字符');
        if(args.gear!==undefined&&typeof args.gear!=='string')throw fail('档位应为名称或 ID');
        const gearInput=args.gear?.trim().toLowerCase();
        const chat=this.store.chat(grant.chat.id);
        if(grant.collabRoot){
          if(gearInput)throw fail('协作使用模板绑定的档位，请在协作席位设置中调整');
          const seats=grant.callees;
          const matches=seats.filter(c=>c.id===name||c.name===name);
          const callee=seats.find(c=>c.roleId===name)||(matches.length===1?matches[0]:null);
          if(!callee)throw fail('不能调用「'+name+'」。当前可委派的席位：'+(seats.map(c=>c.roleId).join('、')||'无'));
          const call=this.startCall(chat,grant,callee,task);calls.set(call.id,call);
          return {callId:call.id,companion:callee.name,roleId:callee.roleId,gearName:callee.gearName,provider:callee.provider,model:callee.model,status:'running'};
        }
        assertActive();
        const available=this.callableCompanions(grant.callerId,{chain:grant.chain}).map(callee=>({
          ...callee,gears:callee.gears.filter(gear=>grant.callees.find(offered=>offered.id===callee.id)?.gears.some(item=>item.id===gear.id))
        })).filter(callee=>callee.gears.length);
        const named=available.find(c=>c.id===name);
        const matches=named?[named]:available.filter(c=>!name||c.name===name);
        const gearMatches=gearInput?matches.flatMap(callee=>{
          const gear=callee.gears.find(gear=>gear.id.toLowerCase()===gearInput)||
            callee.gears.find(gear=>gear.name.toLowerCase()===gearInput);
          return gear?[{callee,gear}]:[];
        }):[];
        if(gearMatches.length>1||!gearInput&&matches.length>1)throw fail('有多个匹配的伙伴，请指明伙伴名称或 ID');
        if(name&&!matches.length||!available.length)
          throw fail('不能调用「'+name+'」。当前可调用的伙伴：'+(available.map(c=>c.name).join('、')||'无'));
        if(gearInput&&!gearMatches.length)throw fail('当前可调用的伙伴未配置档位「'+args.gear.trim()+'」');
        if(!name&&!gearInput)throw fail('请指定伙伴或档位');
        const {callee,gear}=gearMatches[0]||{callee:matches[0]};
        const spec=this.callSpec(chat,callee,gear);
        checkBudget();
        const call=this.startCall(chat,grant,callee,task,spec);calls.set(call.run.id,call);
        count++;
        return {callId:call.run.id,companion:callee.name,gearName:spec.gearName,provider:spec.provider,model:spec.model,status:'running'};
      },
      wait:async(args={},signal)=>{
        const call=calls.get(args.callId);if(!call)throw fail('没有这个调用；callId 来自 starport_companion_call 的返回');
        const seconds=Number.isInteger(args.seconds)?Math.min(120,Math.max(1,args.seconds)):60;
        let timer,abort;
        try{
          if(!signal?.aborted)await Promise.race([call.promise||call.run.promise,new Promise(resolve=>{timer=setTimeout(resolve,seconds*1000);abort=resolve;signal?.addEventListener('abort',abort);})]);
        }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
        const result=this.callResult(call,grant.collabRoot?.collab);
        if(!closed&&!signal?.aborted&&result.status!=='running'){
          collected.add(args.callId);
          if(result.status==='done'&&grant.collabRoot&&grant.owner===grant.collabRoot)grant.collabRoot.collab.delegationCollected=true;
        }
        return result;
      },
      uncollected:()=>{
        if(closed||grant.collabRoot?.stopped||grant.owner?.stopped||grant.collabRoot?.collab?.closing)return [];
        const pending=[];
        for(const [callId,call] of calls){
          if(collected.has(callId))continue;
          const {run,callee,step}=call;
          const stopped=run?run.stopped:call.stopped;
          const running=!stopped&&(run?this.runs.has(run.id):!call.settled);
          pending.push({callId,companion:callee.name,roleId:callee.roleId,label:step.label,
            running,status:running?'running':['done','passed'].includes(step.status)?'done':stopped||step.status==='stopped'?'stopped':'failed'});
        }
        return pending;
      },
      close:()=>{
        if(closed)return;
        closed=true;
        const note=`${grant.callerName} 这一轮已结束，没取回的调用已停止`;
        if(grant.collabRoot){
          if(grant.owner===grant.collabRoot&&!grant.collabRoot.stopped){
            for(const call of calls.values()){
              const wasRunning=!call.settled&&!call.stopped;
              if(wasRunning||!collected.has(call.id))recordAbandonedCall(grant.collabRoot.collab,call,wasRunning);
            }
          }
          this.stopCollabChildren(grant.collabRoot,grant.owner,note);
        }else{
          for(const call of calls.values())if(this.runs.has(call.run.id))this.stopRun(call.run.id,note);
          return Promise.allSettled([...calls.values()].map(call=>call.run.promise).concat(
            collaborationLaunch?.then(({callId})=>calls.get(callId)?.run.promise)||[]));
        }
      }
    };
  }
  // A call is a run card in the conversation with one step, worked at a fresh desk.
  startCall(chat,grant,callee,task,spec){
    if(grant.collabRoot)return this.startCollabCall(chat,grant,callee,task);
    const row={order:1,companionId:callee.id,companionName:callee.name,task,verify:false,key:callee.id,...(spec?{spec}:{})};
    const run=this.createRun(chat,{kind:'call',workId:grant.workId,title:`${grant.callerName} 调用 ${callee.name}`,trigger:'call',caller:{id:grant.callerId,name:grant.callerName},
      parentCallId:grant.parentCallId??null,plan:{source:'direct',rows:[row]}});
    run.callChain=grant.chain;run.callExplicit=grant.explicit;run.themeCall=grant.themeCall===true;
    const step=this.addStep(run,row);this.saveCard(run);
    this.launch(run,async()=>{
      await this.runStep(run,chat,step,{mode:'call',callerName:grant.callerName,chain:grant.chain,
        selfCallRuntime:callee.id===grant.callerId?grant.callerRuntime:null});
      if(step.status==='failed')run.card.details.workflowRun.status='failed';
    });
    return {run,step,callee};
  }
  startCollabCall(chat,grant,callee,task){
    const root=grant.collabRoot,session=root.collab,{policy}=session;
    const owner=grant.owner;
    if(!this.runs.has(root.id)||session.closing||root.stopped||owner.stopped||!owner.desks.has(grant.deskId)
      ||(owner!==root&&this.collabCalls.get(owner.id)!==owner))throw fail('本次协作调用已结束',409);
    const seat=session.seats.get(callee.roleId);
    if(!chat||seat?.companionId!==callee.id||!this.companion(callee.id)||!this.companion(grant.callerId))
      throw fail(`当前协作的席位已变更，现在不能委派给「${callee.name}」`,409);
    if(session.modelGrant)this.assertModelCollabSeat(session.modelGrant,seat);
    const chain=owner.chain??[grant.callerRoleId];
    const restriction=collaborationCallRestriction(session,chain,callee.roleId);
    if(restriction)throw fail(restriction);
    const selfCall=callee.roleId===chain.at(-1);
    // The same seat can be executing several unrelated subtrees. A failed self-call
    // affects retries by its own caller, without changing the seat's ordinary streak.
    const health=selfCall?(owner.selfCallHealth??=new Map()):session.companionHealth;
    if(health.get(callee.roleId)?.disabled){
      const subject=selfCall?'当前工位的自调用':`伙伴「${callee.name}」的 ${callee.roleId} 席位`;
      throw fail(`${subject}已连续失败 ${COLLAB_CONSECUTIVE_FAILURE_LIMIT} 次，请改派其他可用席位，或自行兜底并说明原因。`,409);
    }
    if(session.callCount>=BigInt(policy.maxCalls))throw fail(`本次协作最多调用 ${policy.maxCalls} 次伙伴`);
    if(session.children.size>=policy.maxParallel)throw fail(`本次协作同时最多进行 ${policy.maxParallel} 个调用，请先取回结果`);
    const dispatchOrder=session.callCount+1;
    const {role,spec}=seat;
    const id=newId('call_'),previousSeq=session.callSeq.get(role.id),callSeq=(previousSeq||0)+1;
    const card=root.card,workflowRun=card.details.workflowRun;
    const {content}=card,{liveRevision}=card.details,{updatedAt}=workflowRun;
    const caller={id:grant.callerId,name:grant.callerName,roleId:grant.callerRoleId,roleName:grant.callerRoleName,gearName:grant.callerGearName};
    const step=this.addStep(root,{key:`${role.id}:${id}`,callId:id,dispatchOrder,callSeq,caller,parentCallId:owner===root?null:owner.id,
      positionId:role.id,label:role.name,order:1,companionId:callee.id,task,spec,verify:false});
    const call={id,root,parent:owner,chain:[...chain,role.id],selfCall,recursiveBranchId:selfCall?id:owner.recursiveBranchId,
      card:root.card,workId:root.workId,chatId:root.chatId,step,callee,health,desks:new Set(),stopped:false,settled:false};
    session.callCount=dispatchOrder;session.callSeq.set(role.id,callSeq);
    session.children.add(call);this.collabCalls.set(id,call);
    try{
      withTx(this.db,()=>this.stepChanged(root,{publish:false}));
    }catch(error){
      workflowRun.steps.pop();
      workflowRun.updatedAt=updatedAt;card.content=content;card.details.liveRevision=liveRevision;
      session.callCount=dispatchOrder-1;
      if(previousSeq===undefined)session.callSeq.delete(role.id);else session.callSeq.set(role.id,previousSeq);
      session.children.delete(call);this.collabCalls.delete(id);
      throw error;
    }
    const recordSaveFailure=error=>{
      workflowRun.notes.push(`伙伴「${callee.name}」的调用结果保存失败：${redact(error.message).slice(0,1000)}`);
    };
    call.promise=Promise.resolve().then(async()=>{
      try{
        if(!call.stopped)await this.runStep(call,chat,step,{mode:'collab',collabRunId:root.id,session,chain,callerName:grant.callerName,
          selfCallOptions:selfCall?grant.callerOptions:null,attachmentIds:session.attachmentIds});
      }catch(error){
        step.status='failed';step.error=redact(error.message).slice(0,2000);
      }finally{
        try{
          this.stopCollabChildren(root,call,`${callee.name} 这一轮已结束，没取回的调用已停止`);
          await Promise.allSettled([...session.children].filter(child=>child.parent===call).map(child=>child.promise));
          if(call.stopped&&step.status!=='done')step.status='stopped';
          step.ended??=now();
          this.recordCollabCallResult(call);
        }finally{
          call.settled=true;
          session.children.delete(call);this.collabCalls.delete(id);
          try{this.stepChanged(root);}
          catch(error){
            recordSaveFailure(error);
            // Root completion will save the note if the retry fails as well.
            try{this.saveCard(root);}catch{}
          }
        }
      }
    }).catch(recordSaveFailure);
    return call;
  }
  recordCollabCallResult({step,callee,stopped,stopNote,health:healthBySeat}){
    if(step.status==='stopped'||stopped&&step.status!=='done')return;
    const key=callee.roleId||callee.id;
    let health=healthBySeat.get(key);
    if(!health){
      health={id:callee.id,roleId:callee.roleId,name:callee.name,consecutiveFailures:0,failures:0,successes:0,disabled:false,lastError:''};
      healthBySeat.set(key,health);
    }
    if(step.status==='done'){
      health.successes++;
      if(!health.disabled){health.consecutiveFailures=0;health.lastError='';}
    }else{
      health.failures++;
      health.consecutiveFailures++;
      health.lastError=step.error||stopNote||'没有完成';
      if(health.consecutiveFailures>=COLLAB_CONSECUTIVE_FAILURE_LIMIT)health.disabled=true;
    }
  }
  callResult(call,session){
    const {run,step,callee}=call;
    const running=run?this.runs.has(run.id):!call.settled;
    if(call.architecture){
      const status=running?'running':run.stopped||step.status==='stopped'?'stopped':
        ['done','passed'].includes(step.status)?'done':'failed';
      const conclusion=conclusionStep(step);
      const output=step.collabEngine==='review'?step.steps.filter(item=>item.attempt===conclusion?.attempt&&item.output)
        .map(item=>`${item.label}：\n${item.output}`).join('\n\n'):conclusion?.output;
      return {callId:run.id,collabId:step.collabId,architecture:callee.name,status,
        ...!running&&output?{output:clip(output,20000)}:{},
        ...['failed','stopped'].includes(status)?{error:step.failureReason||step.notes.at(-1)||'协作没有完成'}:{}};
    }
    const status=running?'running':step.status==='done'?'done':step.status==='stopped'||run?.stopped?'stopped':'failed';
    const result={callId:run?.id||call.id,companion:callee.name,status,
      ...(callee.roleId?{roleId:callee.roleId,gearName:callee.gearName}:{}),
      ...status==='done'?{output:clip(step.output,20000)}:{},
      ...['failed','stopped'].includes(status)?{error:step.error||call.stopNote||run?.card.details.workflowRun.notes.at(-1)||'没有完成'}:{},
      ...status==='running'?{notice:'还在做；可以先做别的，再调用 starport_companion_wait 取结果'}:{}};
    if(!session||status!=='failed')return result;

    // Ordinary calls share seat health. Self-calls share health with this caller's retries.
    const health=call.health.get(callee.roleId||callee.id),maxConsecutiveFailures=COLLAB_CONSECUTIVE_FAILURE_LIMIT;
    const consecutiveFailures=health?.consecutiveFailures??0,exhausted=Boolean(health?.disabled);
    const budgetLeft=BigInt(session.policy.maxCalls)-BigInt(session.callCount),budgetExhausted=budgetLeft<=0n;
    const retryLimit=Math.max(0,maxConsecutiveFailures-consecutiveFailures);
    const remainingRetries=exhausted||budgetExhausted?0:budgetLeft<BigInt(retryLimit)?Number(budgetLeft):retryLimit;
    const subject=call.selfCall?'当前工位的自调用':`伙伴「${callee.name}」`;
    const streak=`${subject}已连续失败 ${consecutiveFailures}/${maxConsecutiveFailures} 次`;
    let notice;
    if(exhausted)notice=`${streak}，${call.selfCall?'当前工位无法继续自调用':'本轮协作不再尝试调用该伙伴'}。请改派其他可用伙伴，或自行兜底完成并在答复中说明原因。`;
    else if(!consecutiveFailures)notice='本次调用失败，但该伙伴已有更新的成功调用，连续失败计数已清零。如有需要且仍有调用额度，可重新委派。';
    else if(budgetExhausted)notice=`${streak}，已达到本次协作总调用上限（${session.policy.maxCalls} 次），无法继续重试。请基于已有结果完成，或自行兜底并在答复中说明原因。`;
    else notice=`${streak}。不要一次失败就放弃调用该伙伴，请结合错误信息调整或重新调用再试（还可重试 ${remainingRetries} 次）。连续失败满 ${maxConsecutiveFailures} 次后停止调用该伙伴，可改派或自行兜底。`;
    return {...result,consecutiveFailures,maxConsecutiveFailures,exhausted,budgetExhausted,remainingRetries,notice};
  }
  // Steps sharing an order run in parallel; later orders see earlier output.
  async executeRows(run,chat,context){
    const result=run.card.details.workflowRun,orders=[...new Set(result.plan.rows.map(row=>row.order))].sort((a,b)=>a-b);
    const groups=orders.map(order=>result.plan.rows.filter(row=>row.order===order));
    let outputs=[],attempts=0,retry=null;
    for(let index=0;index<groups.length;index++){
      if(run.stopped)return;
      const steps=groups[index].map(row=>this.addStep(run,context.mode==='adhoc'?{...row,verify:false}:row,attempts));
      this.saveCard(run);
      await this.runGroup(run,chat,steps,{...context,rows:result.plan.rows,outputs,feedback:retry?.index===index?retry.text:''});
      if(run.stopped)return;
      // Exam seats answer side by side; one seat failing does not void the others.
      if(context.mode==='exam'){
        const failed=steps.filter(step=>step.status==='failed').length;
        if(failed===steps.length)result.status='failed';else if(failed)result.notes.push(`${failed} 个考位没有完成，其余考位已交卷`);
        return;
      }
      if(steps.some(step=>step.status==='failed')){result.status='failed';return;}
      const rejected=context.mode==='workflow'?steps.filter(step=>step.verify&&step.verdict==='fail'):[];
      if(rejected.length){
        let back=index-1;while(back>=0&&groups[back].every(row=>row.verify))back--;
        if(attempts>=context.retries||back<0){result.status='verify-failed';return;}
        attempts++;retry={index:back,text:rejected.map(step=>`${step.companionName}：${clip(step.output,4000)}`).join('\n\n')};
        result.notes.push(`验收未通过，从第 ${groups[back][0].order} 步重做（第 ${attempts} 次重试）`);
        outputs=outputs.filter(item=>item.index<back);index=back-1;continue;
      }
      outputs=[...outputs,...steps.filter(step=>step.output).map(step=>({index,order:step.order,label:step.label,companionName:step.companionName,avatar:step.avatar,output:step.output}))];
    }
  }
  async runGroup(run,chat,steps,context){
    const lanes=new Map();
    for(const step of steps){const key=context.mode==='adhoc'?step.companionId:step.key;if(!lanes.has(key))lanes.set(key,[]);lanes.get(key).push(step);}
    await Promise.all([...lanes.values()].map(async lane=>{for(const step of lane){if(run.stopped){step.status='stopped';continue;}await this.runStep(run,chat,step,context);}}));
  }
  newDesk(chat,{provider,options,title,meta,workspace=chat.workspace}){
    requireRegisteredProvider(this.store,provider);
    return this.store.newChat({group_id:null,title,provider,workspace,world_visible:chat.world_visible,project_bound:chat.project_bound,project_id:chat.project_id&&this.store.project(chat.project_id)?chat.project_id:null,options:{[provider]:options,desk:{parentChatId:chat.id,...meta}}});
  }
  deskOptionsFor(companion){
    const rawOptions=companion.legacyReadOnly?companionOptions(companion.provider,null,'readonly'):companion.rawOptions;
    return deskOptions(companion.provider,{...companion,rawOptions,defaults:this.providerPermissionDefaults(companion.provider)});
  }
  callRuntimeReadOnly(runtime){
    return !!runtime&&isReadOnlyRoomConfig(runtime,runtime.provider);
  }
  callDeskOptions(companion,chat,selfCallRuntime){
    const options=this.deskOptionsFor(companion);
    if(!selfCallRuntime)return options;
    // A fresh self-call desk inherits the caller's restrictions on its own permissions.
    const {provider}=companion;
    const ceiling=this.chatPermissionCeiling(chat.id,companion.id,provider);
    if(ceiling)Object.assign(options,intersectCompanionPermissions(provider,options,ceiling));
    if(selfCallRuntime.provider===provider)
      Object.assign(options,intersectCompanionPermissions(provider,options,selfCallRuntime.options));
    else if(this.callRuntimeReadOnly(selfCallRuntime)){
      const readOnly=deskOptions(provider,{access:'readonly'});
      Object.assign(options,intersectCompanionPermissions(provider,options,readOnly));
    }
    return options;
  }
  // A companion keeps one persistent desk per conversation for ad-hoc requests, and a second one
  // for one-way requests, whose session never receives the conversation.
  companionDesk(companion,chat,{isolated=false}={}){
    const table=isolated?'companion_isolated_desks':'companion_desks';
    const row=this.db.prepare(`SELECT * FROM ${table} WHERE companion_id=? AND chat_id=?`).get(companion.id,chat.id),options=this.deskOptionsFor(companion);
    let desk=row?this.store.chat(row.desk_id):null;
    if(!desk){
      desk=this.newDesk(chat,{provider:companion.provider,options,title:`[工位] ${companion.name}${isolated?' · 单向':''}`,meta:{companionId:companion.id,persistent:true,...isolated?{isolated:true}:{}}});
      this.db.prepare(`INSERT OR REPLACE INTO ${table}(companion_id,chat_id,desk_id) VALUES(?,?,?)`).run(companion.id,chat.id,desk.id);
      return {desk,cursor:null};
    }
    if(!this.runner.active.has(desk.id)&&(desk.provider!==companion.provider||desk.workspace!==chat.workspace||JSON.stringify(desk.options[companion.provider])!==JSON.stringify(options)))
      desk=this.store.updateChat(desk.id,{provider:companion.provider,workspace:chat.workspace,options:{...desk.options,[companion.provider]:options}});
    return {desk,cursor:row.cursor??null};
  }
  // Requests to one companion share its desk, so they take turns. A later one shows as queued
  // and its clock starts when its turn comes. Returns the release for the caller's finally.
  async takeDesk(run,deskId,step){
    const queue=this.deskQueues.get(deskId)||[],turn={};queue.push(turn);this.deskQueues.set(deskId,queue);
    const release=()=>{const index=queue.indexOf(turn);if(index>=0)queue.splice(index,1);if(!queue.length&&this.deskQueues.get(deskId)===queue)this.deskQueues.delete(deskId);};
    const waiting=()=>queue[0]!==turn||this.runner.active.has(deskId);
    if(waiting()){
      step.queued=true;this.stepChanged(run);
      while(waiting()&&!run.stopped&&!this.closing)await sleep(this.deskPollMs??1000);
      delete step.queued;if(!run.stopped){step.started=now();this.stepChanged(run);}
    }
    return release;
  }
  // The card owns the display and cancellation; the original conversation owns the attended session.
  async runMainStep(run,chat,step,context){
    step.status='running';this.stepChanged(run);
    const release=await this.takeDesk(run,chat.id,step);
    try{
      let started=null;
      while(!started){
        if(run.stopped||this.closing){step.status='stopped';return;}
        if(this.runner.active.has(chat.id)){
          if(!step.queued){step.queued=true;this.stepChanged(run);}
          await sleep(this.deskPollMs??1000);continue;
        }
        delete step.queued;step.started=now();
        const current=this.store.chat(chat.id);if(!current)throw new Error('对话不存在');
        if(context.directCompanionId&&this.runner.replyCompanion(current,{})?.id!==context.directCompanionId)
          throw fail('当前对话的伙伴已切换，请重新点名');
        step.provider=current.provider;step.model=current.options?.[current.provider]?.model||null;this.stepChanged(run);
        try{started=await this.runner.start(chat.id,prompts.mainPrompt({context}),context.attachmentIds||[],{workId:run.workId,disableCompanionCalls:context.disableCompanionCalls,dispatchStep:{runId:run.id,cardId:run.card.id,userMessageId:context.userMessageId,task:step.task},...step.attempt>0?{memory:{proposeBlocked:true}}:{}});}
        // The user sent something in the moment between the check and the start: wait for it.
        catch(error){if(error.status!==409||!this.runner.active.has(chat.id))throw error;}
      }
      step.mainMessageId=started.assistant.id;
      const gear=started.assistant.details?.replyAuthor?.gearName;
      if(gear)step.gearName=gear;
      this.saveCard(run);
      await started.done?.catch(()=>{});
      const message=this.store.messageById(chat.id,started.assistant.id);
      const promptCache=this.runner.messagePromptCache?.(chat.id,started.assistant.id);
      if(promptCache)step.promptCache=promptCache;
      step.output=clip(String(message?.details?.finalAnswer||message?.content||'').trim(),40000);
      if(message?.status!=='complete'){step.status=run.stopped?'stopped':'failed';step.error=message?.details?.error||(message?.status==='interrupted'?'当前对话的伙伴已停止回复':'没有完成');return;}
      if(!step.output){step.status='failed';step.error='当前对话的伙伴没有返回内容';return;}
      step.status='done';
      if(step.verify)step.verdict=verdict(step.output)||'unclear';
    }catch(error){step.status=run.stopped?'stopped':'failed';if(!run.stopped)step.error=redact(error.message).slice(0,2000);}
    finally{release();delete step.queued;step.ended=now();this.stepChanged(run);}
  }
  async runStep(run,chat,step,context){
    if(step.directReply||step.companionId===MAIN.id)return this.runMainStep(run,chat,step,context);
    const exam=context.mode==='exam',minutes=exam?context.minutes:this.stepMinutes();
    const collab=context.mode==='collab',session=context.session,role=collab?session.seats.get(step.positionId).role:null;
    const peerReview=collab&&!!context.peerEvidence;
    const blind=collab&&(peerReview||isBlindReviewer(role,session.policy));
    const isolated=(context.mode==='adhoc'&&context.isolated===true)
      ||(collab&&(blind||hidesConversation(role,session.policy,session.template.engine)));
    step.timeLimitMinutes=minutes;step.status='running';step.started=now();this.stepChanged(run);
    const reusable=collab&&(session.template.engine==='orchestrate'&&!!context.callerName&&!isolated&&!run.selfCall
      ||session.template.engine==='review'&&role.kind==='author'&&session.policy.maxRetries>0);
    const seatDeskKey=reusable?`${role.id}:${(context.chain||[]).join(',')}:${run.recursiveBranchId??''}`:null;
    let releaseDesk=null,claimedSlot=null,continuing=false;
    try{
      const baseCompanion=this.companion(step.companionId);if(!baseCompanion)throw new Error('这个位置的伙伴已不存在');
      const companion=step.spec?{...baseCompanion,...step.spec}:baseCompanion;
      if(collab&&session.modelGrant)this.assertModelCollabSeat(session.modelGrant,session.seats.get(role.id));
      let desk,cursor=null;
      if(context.mode==='adhoc'){
        releaseDesk=await this.takeDesk(run,this.companionDesk(companion,chat,{isolated:context.isolated}).desk.id,step);
        if(run.stopped){step.status='stopped';return;}
        // Read the desk again after waiting: the earlier request moved its cursor.
        ({desk,cursor}=this.companionDesk(companion,chat,{isolated:context.isolated}));
      }
      // A seat is a copy made for this exam, so an examinee may always write and run things in it.
      else if(exam){
        const seat=companion.access==='readonly'?{...companion,options:null,rawOptions:null,access:'workspace',defaults:this.providerPermissionDefaults(companion.provider)}:companion;
        const options=deskOptions(companion.provider,seat);
        if(providerDefinition(companion.provider).fastMode)options.fastMode=companion.options?.fastMode===true;
        desk=this.newDesk(chat,{provider:companion.provider,options,title:`[考位] ${companion.name} · ${context.exam.name}`,
          workspace:step.seat.dir,meta:{companionId:companion.id,runId:run.id,exam:true}});
      }
      else if(collab){
        const slot=reusable?session.seatDesks.get(seatDeskKey):null;
        const parentCallId=step.parentCallId;
        if(slot&&!slot.busy&&!this.runner.active.has(slot.desk.id)){
          claimedSlot=slot;
          slot.busy=true;
          const options=slot.desk.options;
          desk=slot.desk=this.store.updateChat(slot.desk.id,{options:{...options,desk:{...options.desk,runId:run.id,parentCallId}}});
          continuing=slot.turns>0;
        }else{
          const options=this.callDeskOptions(companion,chat,session.modelGrant?.callerRuntime);
          if(context.selfCallOptions)Object.assign(options,intersectCompanionPermissions(companion.provider,options,context.selfCallOptions));
          desk=this.newDesk(chat,{provider:companion.provider,options,
            title:`[工位] ${companion.name} · ${role.name}`,meta:{companionId:companion.id,runId:run.id,workId:run.workId,collabRunId:context.collabRunId,collabRoleId:role.id,parentCallId,
              ...isolated?{isolated:true}:{},...reusable&&!slot?{reusable:true}:{}}});
          if(reusable&&!slot){
            claimedSlot={desk,busy:true,turns:0};
            session.seatDesks.set(seatDeskKey,claimedSlot);
          }
        }
      }
      // A call gets a desk of its own, so it never waits behind (or for) the callee's other work.
      else if(context.mode==='call')desk=this.newDesk(chat,{provider:companion.provider,options:this.callDeskOptions(companion,chat,context.selfCallRuntime),
        title:`[工位] ${companion.name} · ${context.callerName} 调用`,meta:{companionId:companion.id,runId:run.id,workId:run.workId,call:true}});
      else desk=this.newDesk(chat,{provider:companion.provider,options:this.deskOptionsFor(companion),title:`[工位] ${companion.name} · ${context.workflow.name}`,meta:{companionId:companion.id,runId:run.id,workId:run.workId,mountId:context.mount.id}});
      if(desk.options?.desk?.workId!==run.workId)desk=this.store.updateChat(desk.id,{options:{...desk.options,desk:{...desk.options.desk,workId:run.workId}}});
      step.deskChatId=desk.id;step.provider=companion.provider;step.model=companion.model;
      // A seat that sees the conversation also gets its task projection of the shared state
      // (context-pack.mjs); isolated and blind seats get neither.
      const projection=collab&&!isolated?this.runner.contextPack?.seatProjection(chat,blind?'blind':role.kind,{steps:role.kind==='panelist'?[step]:step.callId?[step]:run.card.details.workflowRun.steps.filter(item=>!item.callId),own:step})||'':'';
      const prompt=context.mode==='adhoc'?this.adhocPrompt(chat,companion,context,cursor)
        :peerReview?prompts.councilPeerPrompt(context.anonymize(session.request),context.peerEvidence)
        :collab?collaborationPrompt({role,step,companion:isolated&&role.kind!=='panelist'?{...companion,persona:''}:companion,collab:session.template,request:session.request,
          peerReport:context.peerReport,plan:context.plan,
          history:!isolated||context.directReview?session.history:'',upstream:context.upstream,issues:context.issues,caller:context.callerName,blind,continued:continuing,projection})
        :context.mode==='call'?this.callPrompt(chat,companion,step,context,run)
        :exam?prompts.examPrompt({companion,instruction:context.exam.instruction,seat:step.seat.dir,knowledge:step.seat.knowledge})
        :this.workflowPrompt(chat,companion,step,context);
      if(context.mode==='adhoc'&&!context.isolated)this.db.prepare('UPDATE companion_desks SET cursor=? WHERE companion_id=? AND chat_id=?').run(context.userMessageId,companion.id,chat.id);
      this.saveCard(run);
      const userMessageId=collab?session.userMessageId:run.card.details.workflowRun.userMessageId;
      const modelOnly=context.mode==='call'||(collab&&(!!session.modelGrant||!!context.callerName||role.kind==='reviewer'&&context.upstream?.length>0))
        ||(context.mode==='workflow'&&!userMessageId);
      const feedback=step.attempt>0||continuing;
      const memory=exam||isolated?null:this.companionMemoryPolicy(chat,companion.id);
      if(memory){
        // A reusable author keeps the original tool registration, but feedback turns cannot write.
        memory.propose=memory.propose&&!modelOnly&&(!feedback||reusable);
        memory.proposeBlocked=feedback&&memory.propose;
        if(collab||context.mode==='workflow')memory.userMessageIds=userMessageId?[userMessageId]:[];
      }
      function updateProgress(change){
        if(step.ended||run.settled||run.card.details.workflowRun.ended)return;
        change();
      }
      // An examinee gets no memory and none of the user's standing preferences: only the exam.
      // A called companion that falls silent is handed back as failed, so its caller can go on.
      const result=await this.execDesk(run,desk.id,prompt,{attachments:exam||continuing||peerReview?[]:(context.attachmentIds||[]),minutes,idleStopMinutes:context.mode==='call'||(collab&&context.callerName)?CALL_IDLE_STOP_MINUTES:0,
        memory,historyRead:!exam&&!isolated,bare:exam||isolated,userCompanionTurn:context.mode==='adhoc',
        callUserMessageId:context.mode==='adhoc'?context.userMessageId:null,disableCompanionCalls:context.disableCompanionCalls,seat:collab&&blind?'blind':null,includeFailureTrace:!step.callId,
        requireCompanionTools:!!(collab&&session.template.engine==='orchestrate'&&role.kind==='lead'&&!context.callerName),
        onRuntime:runtime=>updateProgress(()=>{step.runtime=runtime;step.deskMessageId=runtime.messageId;this.saveCard(run);}),
        onCheckpoint:checkpoint=>updateProgress(()=>{step.checkpoint=checkpoint;this.saveCard(run);}),
        onNote:note=>updateProgress(()=>{step.notes.push(note);this.saveCard(run);})});
      step.deskMessageId=result.messageId;this.mergeMemory(run,result.memory);
      if(result.promptCache)step.promptCache=result.promptCache;
      if(collab&&result.model)step.model=result.model;
      if(exam)await this.checkSeat(step,desk.id,result.messageId,context);
      const usesLedger=context.mode==='workflow'&&context.workflow.ledger;
      const split=usesLedger?splitLedger(result.output):{text:result.output,ops:null,error:''};
      const output=peerReview?context.anonymize(split.text.trim()):split.text.trim();
      step.output=collab?fitExcerpt(output,40000):clip(output,40000);
      if(context.mode==='adhoc'&&typeof result.replyText==='string'&&result.status!=='complete')
        step.replyText=clip(result.replyText.trim(),40000);
      // A timeout or crash fails the step so nothing downstream runs on missing input.
      if(result.status!=='complete'||collab&&(run.stopped||result.error)){step.status=run.stopped?'stopped':'failed';step.error=result.error||(run.stopNote?'':result.status==='interrupted'?'被中断（超时或工具退出）':'没有完成');return;}
      // An empty answer usually has a reason the tool reported, such as a declined command.
      if(!step.output){step.status='failed';step.error=result.notices.at(-1)||'没有返回内容';return;}
      step.status='done';
      if(step.verify){
        const conclusion=collab?split.text.trimEnd().split('\n').at(-1):step.output;
        step.verdict=verdict(conclusion)||'unclear';
      }
      if(split.error)step.notes.push(split.error);
      if(usesLedger){
        step.ledger=split.ops?await this.ledger.apply(context.ledger,companion.id,split.ops,run):{added:[],status:[],verifiers:[],proposal:null,rejected:[]};
        context.ledgerLog.push({step,log:step.ledger.log||null});
      }
    }catch(error){step.status='failed';step.error=redact(error.message).slice(0,2000);}
    finally{
      if(claimedSlot){
        if(step.status==='done')claimedSlot.turns++;
        else if(session.seatDesks.get(seatDeskKey)===claimedSlot)session.seatDesks.delete(seatDeskKey);
        claimedSlot.busy=false;
      }
      releaseDesk?.();step.ended=now();
      if(!step.callId)this.stepChanged(run);
    }
  }
  // One step's turn at a desk, for its run card: the prompt it was given and its answer so far.
  deskTurn(deskId,messageId,{outline=false}={}){
    const live=this.runner.active.get(deskId)?.message;
    const message=live?.id===messageId?live:this.store.messageById(deskId,messageId,{trace:!outline});
    if(!message||message.role!=='assistant')throw Object.assign(new Error('没有这次工作记录'),{status:404});
    if(outline){
      const {details,trace}=splitTrace(message.details);
      return {message:{...message,details,...trace?{deferredTrace:true}:{}}};
    }
    return {prompt:this.store.promptBefore(deskId,messageId)?.content||'',message};
  }
  execDesk(run,deskId,prompt,options){return runUnattended(this,run,deskId,prompt,options);}
  // After a seat hands in, or stops: compare it with the paper and look for calls outside it.
  async checkSeat(step,deskId,messageId,context){
    try{
      const audit=await auditSeat(step.seat.dir,context.manifest,{knowledge:step.seat.knowledge});
      const siblings=context.rows.filter(row=>row.key!==step.key).map(row=>basename(row.seat.dir));
      audit.stray=strayCalls(this.store.messageById(deskId,messageId,{trace:true})?.details,{seat:step.seat.dir,forbidden:context.forbidden,siblings});
      step.seat.audit=audit;
    }catch(error){step.notes.push('交卷检查没有完成：'+redact(error.message).slice(0,300));}
  }
  // Memories a desk read or proposed show on the run card, where the user can review them.
  mergeMemory(run,memory){
    if(!memory?.ids?.length&&!memory?.candidates?.length)return;
    const target=run.card.details.memory||={epoch:memory.epoch,ids:[],omitted:0,candidates:[],sources:[],browsed:[],reads:[],projectId:memory.projectId||null};
    for(const key of ['ids','candidates'])target[key]=[...new Set([...target[key],...memory[key]||[]])];
    for(const item of memory.browsed||[])if(!target.browsed.some(old=>old.id===item.id))target.browsed.push(item);
    target.reads.push(...memory.reads||[]);
  }
  // --- exams: the conversation's model proposes, the user starts (files and checks: ./workflows/exam.mjs) ---
  async examFolder(){
    if(this.examRoot)return this.examRoot;
    const desktop=(await userFolders()).find(place=>place.label==='桌面')?.path;
    return join(desktop||homedir(),'StarPortExams');
  }
  // Seats name companions by id or name; the same companion may take more than one seat.
  examSeats(raw,{knowledge}){
    if(!Array.isArray(raw)||!raw.length)throw fail('请至少安排一个考位');
    if(raw.length>EXAM_LIMITS.seats)throw fail(`考位最多 ${EXAM_LIMITS.seats} 个`);
    const all=this.companions();
    return raw.map(item=>{
      const ref=String((typeof item==='string'?item:item?.companionId)||'').trim().replace(/^@/,'');
      const companion=all.find(c=>c.id===ref)||all.find(c=>c.name===ref)||all.find(c=>c.name.toLowerCase()===ref.toLowerCase());
      if(!companion)throw fail(`没有叫「${clip(ref,40)}」的伙伴。现有伙伴：${all.map(c=>c.name).join('、')||'（还没有伙伴）'}`);
      const open=typeof item?.knowledge==='boolean'?item.knowledge:true;
      return {companionId:companion.id,companionName:companion.name,avatar:companion.avatar,knowledge:knowledge&&open};
    });
  }
  async examSources(paperPath,knowledgePaths){
    const exclude=[await this.examFolder()];
    const paper=await examSource(paperPath,{label:'试卷',folderOnly:true,exclude}),names=new Set(),knowledge=[];
    for(const path of knowledgePaths){
      const item=await examSource(path,{label:'知识库',exclude}),base=safeName(basename(path));
      let name=base;for(let n=2;names.has(name.toLowerCase());n++)name=`${base}-${n}`;
      names.add(name.toLowerCase());knowledge.push({...item,name});
    }
    const files=paper.files.length+knowledge.reduce((sum,item)=>sum+item.files.length,0),bytes=paper.bytes+knowledge.reduce((sum,item)=>sum+item.bytes,0);
    if(files>EXAM_LIMITS.files||bytes>EXAM_LIMITS.bytes)throw fail(`试卷和知识库合计超过 ${EXAM_LIMITS.files} 个文件或 ${sizeText(EXAM_LIMITS.bytes)}，请只放考生需要的材料`);
    if(knowledge.length&&paper.files.some(file=>file.rel===KNOWLEDGE||file.rel.startsWith(KNOWLEDGE+'/')))throw fail(`试卷里已有「${KNOWLEDGE}」；开卷资料会放在这个位置，请给试卷里的改个名字`);
    return {paper,knowledge};
  }
  // A proposal is only a card: nothing is copied and no examinee hears anything until the user
  // presses 开考 on it.
  async proposeExam(chatId,raw={}){
    const chat=this.store.chat(chatId);if(!chat||chat.options?.desk)throw fail('对话不存在',404);
    const instruction=text(raw.instruction,100000,'题目说明',true),listed=raw.knowledge??[];
    if(!Array.isArray(listed)||listed.length>EXAM_LIMITS.sources)throw fail(`知识库最多 ${EXAM_LIMITS.sources} 项`);
    const {paper,knowledge}=await this.examSources(resolveSource(raw.paper,chat.workspace,'试卷'),listed.map(value=>resolveSource(value,chat.workspace,'知识库')));
    const seats=this.examSeats(raw.seats,{knowledge:knowledge.length>0}),minutes=examMinutes(raw.minutes);
    const name=text(raw.name,40,'考场名称')||clip(oneLine(instruction),24);
    const exam={name,instruction,minutes,seats,
      paper:{path:paper.path,files:paper.files.length,bytes:paper.bytes,top:[...new Set(paper.files.map(file=>file.rel.split('/')[0]))].slice(0,40)},
      knowledge:knowledge.map(item=>({path:item.path,name:item.name,kind:item.kind,files:item.files.length,bytes:item.bytes}))};
    const workflowRun={id:newId('r_'),kind:'exam',title:`考场「${name}」`,trigger:'exam',status:'proposed',started:now(),ended:null,notes:[],steps:[],plan:null,exam};
    const card=this.store.message(chat.id,'assistant',null,cardText(workflowRun),'complete',{liveRevision:0,workflowRun});
    this.broadcastRaw('message',{chatId:chat.id,message:card,chat:this.store.chat(chat.id)});this.broadcastRaw('refresh',{chatId:chat.id});
    return {status:'proposed',messageId:card.id,title:workflowRun.title,paper:{path:paper.path,files:paper.files.length,size:sizeText(paper.bytes)},
      knowledge:exam.knowledge.map(item=>item.path),seats:seats.map(seat=>seat.companionName+(seat.knowledge?'（开卷）':'')),minutes,
      notice:'考场提议卡片已放进对话，等用户核对后按「开考」；在那之前考生收不到任何内容。不要重复提议。考完后结果会以考场卡片回到这个对话。'};
  }
  examCard(chatId,messageId){
    const chat=this.store.chat(chatId);if(!chat||chat.options?.desk)throw fail('对话不存在',404);
    const card=this.store.messageById(chatId,messageId),result=card?.details?.workflowRun;
    if(result?.kind!=='exam')throw fail('考场不存在',404);
    if(result.status!=='proposed'||this.starting.has(result.id))throw fail('这个考场已经开考或取消了',409);
    return {chat,card,result};
  }
  // The user may change the seats and the time limit on the card before starting.
  async startExam(chatId,messageId,raw={}){
    const {chat,card,result}=this.examCard(chatId,messageId),exam=result.exam;
    this.starting.add(result.id);
    try{
      const seats=this.examSeats(raw.seats??exam.seats,{knowledge:exam.knowledge.length>0}),minutes=examMinutes(raw.minutes??exam.minutes);
      // Listed again: the paper may have changed since it was proposed.
      const {paper,knowledge}=await this.examSources(exam.paper.path,exam.knowledge.map(item=>item.path));
      const folder=await freshFolder(await this.examFolder(),exam.name);
      Object.assign(exam,{seats,minutes,folder,paper:{...exam.paper,files:paper.files.length,bytes:paper.bytes}});
      const rows=seats.map((seat,index)=>({key:'seat'+(index+1),order:1,companionId:seat.companionId,companionName:seat.companionName,label:`考位 ${index+1}`,task:'独立作答',
        seat:{dir:join(folder,seatFolder(index,seat.companionName)),knowledge:seat.knowledge}}));
      // The card stays a finished message: the page never turns a finished message back into a
      // running one, so the exam's progress lives only in workflowRun.status.
      Object.assign(result,{status:'running',started:now(),plan:{source:'exam',rows},timeLimitMinutes:minutes,preparing:true});
      const run={id:result.id,chatId,mountId:null,workflowId:null,card,desks:new Set(),companions:new Set(seats.map(seat=>seat.companionId)),stopped:false};
      this.runs.set(run.id,run);this.saveCard(run);this.broadcastRaw('refresh',{chatId});this.broadcast('runs',chatId);
      // Places an examinee should not reach; its own seat inside the exam folder is taken out first.
      const context={mode:'exam',exam,minutes,manifest:null,forbidden:[chat.workspace,paper.path,...knowledge.map(item=>item.path),this.dataDir,folder]};
      this.launch(run,async()=>{
        try{context.manifest=await prepareSeats(placements(paper,knowledge),rows.map(row=>row.seat));}
        finally{delete result.preparing;}
        if(run.stopped)return;
        await this.executeRows(run,chat,context);
      });
      return {message:card};
    }finally{this.starting.delete(result.id);}
  }
  cancelExam(chatId,messageId){
    const {card,result}=this.examCard(chatId,messageId);
    Object.assign(result,{status:'cancelled',ended:now(),updatedAt:now()});
    card.details.liveRevision=(card.details.liveRevision||0)+1;card.content=cardText(result);this.store.saveMessage(card);
    this.broadcastRaw('message',{chatId,message:card,chat:this.store.chat(chatId)});this.broadcastRaw('refresh',{chatId});
    return {message:card};
  }

  // --- prompts ---
  identity(companion,chat,{isolated=false}={}){return prompts.identity(companion,{title:chat.title,isolated});}
  adhocPrompt(chat,companion,context,cursor){
    const history=context.isolated?'':prompts.progressSince(this.store.messages(chat.id),cursor,{exclude:new Set([context.userMessageId,context.cardId]),companionId:cursor?companion.id:null});
    return prompts.adhocPrompt({intro:this.identity(companion,chat,{isolated:context.isolated}),history,cursor,companion,context});
  }
  // A fresh desk remembers nothing, so it gets the whole conversation so far (bounded), not a delta.
  callPrompt(chat,companion,step,context,run){
    const history=prompts.progressSince(this.store.messages(chat.id),null,{exclude:new Set([run.card.id])});
    return prompts.callPrompt({intro:this.identity(companion,chat),history,caller:context.callerName,step,companion});
  }
  workflowPrompt(chat,companion,step,context){
    const {workflow,mount}=context,intro=this.identity(companion,chat);
    const background=workflow.ledger?this.ledger.section(context.ledger||this.ledger.target(mount))
      :prompts.lastConclusion(mount.lastMessageId?this.store.messageById(mount.lastChatId||mount.chatId,mount.lastMessageId)?.details?.workflowRun:null);
    return prompts.workflowPrompt({intro,step,companion,context,background});
  }

  // --- ledger (files and git live in ./workflows/ledger.mjs) ---
  // The run, if any, currently writing to this ledger (possibly from another conversation).
  ledgerRun(key){return [...this.runs.values()].find(run=>run.ledgerKey===key)||null;}
  sharedMounts(target){
    if(!target.project)return [];
    return this.mounts().filter(m=>m.id!==target.mountId&&this.ledger.target(m).key===target.key);
  }
  ledgerView(mountId){
    const mount=this.mount(mountId);if(!mount)throw fail('挂载不存在',404);
    const target=this.ledger.target(mount);
    const ledger=this.ledger.read(target);
    const sharedWith=this.sharedMounts(target).map(m=>({mountId:m.id,chatId:m.chatId,title:this.store.chat(m.chatId)?.title||''}));
    return {...ledger,changelog:tail(ledger.changelog,40000),proposals:this.ledger.proposals(target,mount),workflowId:mount.workflowId,chatId:mount.chatId,project:target.project,sharedWith};
  }
  async editLedger(mountId,raw={}){
    const mount=this.mount(mountId);if(!mount)throw fail('挂载不存在',404);
    const workflow=this.workflow(mount.workflowId);if(!workflow)throw fail('工作流不存在',404);
    const target=this.ledger.target(mount);
    if(this.running(mountId)||this.ledgerRun(target.key))throw fail('运行中不能修改台账，请等这次运行结束',409);
    await this.ledger.ensure(mount,workflow,target);
    await this.ledger.edit(target,mount,raw);
    this.broadcast('mounts',mount.chatId);return this.ledgerView(mountId);
  }

  // --- replying to a run card attaches that run to the user's message ---
  runReference(chatId,ref){
    if(typeof ref!=='string'||!/^[\w-]{1,100}$/.test(ref))throw fail('引用的运行无效');
    const card=this.store.messageById(chatId,ref),run=card?.details?.workflowRun;if(!run)throw fail('引用的运行不存在');
    if(['planning','running'].includes(run.status))throw fail('这次运行还没结束');
    const projected=run.kind==='collab'?foldLegacyCalls(this.store.messages(chatId),chatId).find(row=>row.id===ref)?.details.workflowRun:run;
    const {label,context}=runContext(projected||run);
    return {ref:{messageId:ref,label},context};
  }
  saveAsWorkflow(chatId,messageId,raw={}){
    const run=this.store.messageById(chatId,messageId)?.details?.workflowRun;
    // Workflows run only at companions' desks, so the conversation model's part is left out.
    const rows=(run?.plan?.rows||[]).filter(r=>!r.directReply&&r.companionId!==MAIN.id);
    if(!rows.length)throw fail('这张卡片没有可保存的执行顺序');
    const orders=[...new Set(rows.map(r=>r.order))].sort((a,b)=>a-b),assignments={};
    const stages=orders.map((order,index)=>({name:`第 ${index+1} 步`,positions:rows.filter(r=>r.order===order).map(row=>{
      const companion=this.companion(row.companionId),id=newId('p_');assignments[id]=companion?.id||null;
      return {id,name:row.label||companion?.name||'位置',task:row.task?.length>6000?clip(row.task,5999):row.task,verify:!!row.verify};
    })}));
    const workflow=this.createWorkflow({name:text(raw.name,80,'工作流名称')||clip(run.title,60),description:typeof raw.description==='string'?raw.description:'',stages,ledger:false});
    return {workflow,assignments};
  }

  migrate(raw={},workbench=false){return migrateBrowserData(this,raw,workbench);}
  handle(method,path,read,chatId,local){return handleWorkflowRoutes(this,method,path,read,chatId,local);}
}
