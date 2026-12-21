import {createRequire} from 'node:module';
import {installedRelease} from './install-layout.mjs';
import { queuedMessageReceipt } from './message-queue.mjs';
import { withTx } from './intimacy.mjs';
import { AntigravitySubagents, mergeSubagent, settleSubagents } from './subagents.mjs';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { buildContext, writeHistoryArchive, historyArchivePath, estimateTokens } from './storage.mjs';
import { validateOptions, providerDefinition } from './providers.mjs';
import { assertDirectTarget, requireSelectedModel } from './run-model.mjs';
import { parseMentions } from './workflows/planning.mjs';
import { ProviderPreferences, intersectCompanionPermissions } from './provider-preferences.mjs';
import { runCodex } from './adapters/codex.mjs';
import { runCli } from './adapters/cli.mjs';
import { runDeepseek, findDeepseekModel } from './adapters/deepseek.mjs';
import {deepseekComputerOptions,probeDeepseekComputer} from './adapters/deepseek-computer.mjs';
import { ollamaComputerSelection,runOllama } from './adapters/ollama.mjs';
import { runClaude } from './adapters/claude.mjs';
import { computerAcpSelection,probeComputerAcp,runAcp } from './adapters/acp.mjs';
import { runAntigravity } from './adapters/antigravity.mjs';
import { runZCode } from './adapters/zcode.mjs';
import { isAcpProviderId, isCustomAcpProviderId } from './provider-ids.mjs';
import { customAcpEntry, requireRegisteredProvider } from './custom-acp.mjs';
import { mergeActivity, settleActivity } from './activity.mjs';
import {computerApproval,computerAuthorizationError,computerCapability,computerGoal,computerMode,computerModelId,computerSupport,COMPUTER_COMPATIBILITY_RULES,COMPUTER_PARTNER_UNSUPPORTED} from './computer-use/capabilities.mjs';
import { isRedactedMcpServer, redactedMcpTool } from './redacted-mcp.mjs';
import { TurnMcp } from './turn-mcp.mjs';
import { LivePatch } from './live-patch.mjs';
import { computeChatPromptCache } from './prompt-cache.mjs';
import { ActivityHistory, recoverActivity } from './activity-history.mjs';
import { redact } from './process.mjs';
import { selectedEffort, validateEffort } from './effort.mjs';
import { contextBinding, emptyContext, sessionFingerprint, legacySessionFingerprint, effectiveContext } from './context.mjs';
import { validateInput, validateReply } from './interactions.mjs';
import { contextToolHost,contextCommandBridge,usesContextBridge,contextToolInstructions,callInstructions,HISTORY_READ_TOOLS,MEMORY_READ_TOOLS,MEMORY_PROPOSE_TOOLS,CALL_TOOLS,COLLABORATION_TOOLS,KNOWLEDGE_TOOLS } from './context-tools.mjs';
import { insideFolder } from './knowledge.mjs';
import { describeTheme, requireThemeReference, themeRequest, themeText, finishTheme } from './themes/turn.mjs';
import { PromptParts } from './prompt-parts.mjs';
import { isMemoryEvidence, MODEL_MEMORY_BOUNDARY, stripMemoryProposals } from './memory.mjs';

const nativeCliAdapters={codex:runCodex,claude:runClaude,deepseek:runDeepseek,ollama:runOllama,zcode:runZCode,antigravity:runAntigravity};

// Starport transport guard after an observed truncation near 192,000 UTF-8 bytes.
// This is a conservative compatibility limit, not the model context window or a verified
// universal agy limit. Keep it until the installed transport is verified with larger inputs.
export const INPUT_BYTE_LIMITS={antigravity:184000};
const attachmentIds=row=>(row.details.attachments||[]).map(item=>item.id);
// Native sessions keep the tools they started with, so whom a model may call is part of its session.
const callSuffix=grant=>{
  if(!grant)return '';
  const roster=createHash('sha256').update(JSON.stringify(grant.callees)).digest('hex').slice(0,16);
  return ':companion-call-v2='+roster+(grant.canRunCollaboration?':collaboration':'')+':calls='+grant.callees.map(c=>c.id).sort().join(',');
};
// Codex keeps the tools a thread started with, so whether it may save to knowledge is part of its session.
const knowledgeSuffix=(provider,targets)=>provider==='codex'&&targets.length?':knowledge-save':'';
// Earlier DeepSeek IDs belonged to per-turn sessions with only a partial handoff.
const nativeSessionSuffix=(provider,computer=false)=>provider==='deepseek'?
  (computer?':deepseek-window-v1':':deepseek-resume-v1'):'';
const completedReply=row=>row.status==='complete'&&!!String(row.details.finalAnswer||row.content||'').trim();
const streaming=row=>['running','pending'].includes(row.status);

function matchesTuning(tuning, provider, options, fallbackProvider) {
  return (tuning.provider || fallbackProvider) === provider &&
    (tuning.model || '') === (options?.model || '') &&
    (tuning.effort || '') === (options?.effort || '') &&
    (provider !== 'deepseek' || (tuning.service || '') === (options?.provider || ''));
}

function matchingGear(companion, provider, options, preferred) {
  const matches = (companion?.gears || []).filter(gear => matchesTuning(gear, provider, options, companion.provider));
  if (preferred?.gearId) return matches.find(gear => gear.id === preferred.gearId);
  return matches.find(gear => gear.name === preferred?.gearName) ||
    matches.find(gear => gear.id === companion.gearId) || matches[0];
}

function requireSelectedSeats(snapshot) {
  for(const {provider,model,service} of Object.values(snapshot?.tuning||{})){
    try{requireSelectedModel(provider,{model,provider:service});}
    catch(error){error.seatSnapshotInvalid=true;throw error;}
  }
}

const require=createRequire(import.meta.url);
const computerSdkVersion=installedRelease()?.claudeSdk??require('../package.json').dependencies['@anthropic-ai/claude-agent-sdk'];
const computerCheckMessage={
  customProtocol:'自定义 CLI 未完成 ACP v1 握手，请检查启动命令和参数。',
  customMode:'自定义 ACP 未确认可写的询问模式，请检查权限设置。',
  customModel:'自定义 ACP 未确认当前模型，请选择模型后重新检测。',
  customConfig:'自定义 ACP 未确认所选模型、思考档或权限，请检查设置。',
  customScope:'自定义 ACP 在连接检查期间创建了子任务或请求了工具，无法使用电脑操作。',
  protocol:'ACP 协议或 HTTP MCP 能力不匹配，请更新适配器。',
  resume:'CLI 未声明原生会话恢复能力。',
  image:'CLI 未声明图片传输能力。',
  session:'CLI 未返回有效的探测会话。',
  mount:'未确认 CLI 已发现回环工具。',
  isolation:'CLI 待行为验收：原生隔离回报缺失或冲突。',
  config:'CLI 未报告已隔离的会话配置、模型或权限模式。',
  unavailable:'兼容性检测未完成，请检查登录状态后重试。',
  timeout:'兼容性检测超时，请稍后重试。',
};
// Only an in-process check can attach this reference. Chat options or API
// fields supplied by a client cannot masquerade as a successful check.
const customComputerCheck=Symbol('custom ACP computer check');
const customObservation=selected=>selected.visual||selected.imageCheck==='passed'?'image':'controls';
const claudeChecksSetting='computerUse.claudeSdkChecks';

export class Runner {
  promptCacheMemo = new Map();
  computerCapability=computerCapability;

  constructor(store,registry,broadcast,implementations={},attachments=null,history=null) {this.store=store;this.registry=registry;this.broadcast=broadcast;this.active=new Map();this.dispatching=new Set();this.implementations=implementations;this.attachments=attachments;this.subagentReader=new AntigravitySubagents();this.activityHistory=history?new ActivityHistory(history):null;this.turnMcp=new TurnMcp();this.preferences=new ProviderPreferences(store,()=>this.turnMcp.selectionChanged());this.prompts=new PromptParts();}
  checkAttachments(ids=[]){
    if(!this.attachments){if(Array.isArray(ids)&&!ids.length)return [];throw new Error('附件不可用');}
    return this.attachments.rows(ids);
  }
  // takesAttachments: the page is served from disk and can be newer than a server not yet
  // restarted; it offers attachments during a task only to a server that keeps them.
  state(chatId,chat,queue) {
    const run=this.active.get(chatId);
    if(!run)return null;
    const inputReady=this.inputReady(run),inputMode=run.turnMcp?.computer?null:run.control?.inputMode||null;
    let steerableQueueIds=[];
    if(inputReady&&inputMode==='steer'){
      const rows=queue??this.store.queue.list(chatId);
      if(rows.length){
        const current=chat??this.store.chat(chatId);
        steerableQueueIds=rows.filter(row=>['queued','held'].includes(row.state)&&!this.queueSteerIssue(current,run,row)).map(row=>row.id);
      }
    }
    return {id:run.id,...(run.dispatchCardId?{dispatchCardId:run.dispatchCardId}:{}),provider:run.provider,companionId:run.steerCompanionId,model:run.options?.model||'',effort:run.options?.effort||'',...(run.options?.fastMode?{fastMode:true}:{}),...(run.provider==='deepseek'?{service:run.options?.provider||''}:{}),started:run.started,lastEventAt:run.lastEventAt||run.started,stalled:!!run.stalled,phase:run.phase||'answering',approvals:[...run.approvals.values()],goal:run.goal,inputMode,takesAttachments:true,inputReady,steerableQueueIds};
  }
  inputReady(run){return !run.turnMcp?.computer&&!run.finalizing&&!run.controller.signal.aborted&&typeof run.control?.steer==='function'&&run.control.canSend?.()!==false;}
  // Conversations whose model has stopped to ask the user a question and is waiting for the answer.
  asking(){return this.foreground().filter(([,run])=>[...run.approvals.values()].some(request=>request.kind==='question')).map(([chatId])=>chatId);}
  awaitingApproval(){
    return this.foreground().filter(([,run])=>[...run.approvals.values()].some(request=>request.kind!=='question')).map(([chatId])=>chatId);
  }
  // The runs that are the user's work. A background maintenance desk (context-maintenance.mjs)
  // is not one: it yields to any of these, and never makes Starport look busy.
  foreground(){return [...this.active].filter(([,run])=>!run.background);}
  // follow: messages the page still shows as running. A run card above the latest reply is not
  // the last assistant message, so a page that missed its end would otherwise never learn of it.
  // have: the running reply's id and revision the page already holds, from GET /api/live.
  live(chatId,follow=[],have=null){
    const chat=chatId?this.store.chat(chatId):null;
    const run=chatId?this.active.get(chatId):null;
    const message=run?.message||(chat?.last_assistant_id?this.store.messageById(chatId,chat.last_assistant_id):null);let reply={message};
    if(run&&message&&have?.id===message.id){
      const revision=message.details.liveRevision,base=run.patch?.base?.revision;
      if(have.revision===revision)reply={};
      else if(Number.isFinite(base)&&base<=have.revision&&have.revision<revision)reply={patch:run.patch.diff()};
    }
    const runId=run?.id||message?.details?.runId||null;
    const followed=chat?this.decoratePromptCache(chatId,follow.filter(id=>id!==message?.id).map(id=>this.store.messageById(chatId,id)).filter(Boolean)):[];
    if(reply.message&&!streaming(reply.message)) [reply.message]=this.decoratePromptCache(chatId,[reply.message]);
    const queue=chat?this.store.queue.snapshot(chatId):{};
    const seenInput=new Set(),inputs=[];
    const addInput=row=>{if(row&&!seenInput.has(row.id)){seenInput.add(row.id);inputs.push(row);}};
    if(chat){
      for(const row of [...followed,message]){
        const userId=row?.details?.workflowRun?.userMessageId||row?.details?.userMessageId;
        if(userId)addInput(this.store.messageById(chatId,userId));
      }
      for(const row of this.store.interactionMessages(chatId,runId))addInput(row);
    }
    return {chatId:chat?.id||null,chat,active:this.foreground().map(([id])=>id),asking:this.asking(),awaitingApproval:this.awaitingApproval(),providerVerifications:this.registry.verifications?.()||{},...reply,...followed.length?{followed}:{},inputs,...queue,runId,run:chat?this.state(chatId,chat,queue.queue):null,context:chat?this.context(chatId):null};
  }
  // What every page is sent: a running reply goes as its changes since the last push, which all
  // pages have had (live-patch.mjs). Packets that name another message keep using live().
  packet(chatId){
    const data=this.live(chatId),run=chatId?this.active.get(chatId):null;
    if(run?.patch&&data.message===run.message){const patch=run.patch.next();if(patch){delete data.message;data.patch=patch;}}
    return data;
  }
  // A running reply comes whole, since the page shows it open, and from memory, since saves trail
  // it by up to a second; the others with an outline of their logs, read when opened (store.trace).
  withActiveReply(chatId, rows){
    const reply=this.active.get(chatId)?.message;
    return this.decoratePromptCache(chatId,rows.map(row=>{
      if(row.id===reply?.id)return reply;
      if(!streaming(row))return row;
      // History recovery can yield while a reply finishes. Reread that row only.
      const latest=this.store.messageById(chatId,row.id);
      return latest?(streaming(latest)?this.store.attachTrace(latest):latest):row;
    }));
  }
  snapshot(chatId, rows=this.store.messages(chatId,{trace:streaming})){
    const messages=this.withActiveReply(chatId,rows);
    const chat=this.store.chat(chatId);
    const companionGears=chat?.project_bound?this.workflows?.chatGearIds?.(chatId)||{}:undefined;
    const workbench=companionGears?{companionGears,boundCompanionId:this.store.setting('world.chatCompanions',{})?.[chatId]||null}:null;
    return {chat:workbench?{...chat,...workbench}:chat,...companionGears?{companionGears}:{},messages,...this.store.queue.snapshot(chatId),run:this.state(chatId),context:this.context(chatId)};
  }
  async messagePage(chatId, options){
    const chat=options?.before==null?this.store.chat(chatId):null;
    // A long list of calls can push the enclosing reply out of the initial tail.
    const turn=chat?.unread||chat?.last_assistant_status==='running'
      ?this.store.messageById(chatId,chat.last_assistant_id):null;
    // Historical collaboration calls already support appearing on a later page than their card.
    const kind=turn?.details.workflowRun?.kind;
    const anchor=!kind||kind==='adhoc'?turn?.id:null;
    const {messages,page,nextCreated}=this.store.messagePage(chatId,{...options,anchor,trace:streaming});
    return {messages:await this.prepareMessages(chatId,messages,{nextCreated}),page};
  }
  promptCacheSnapshot(chatId, provider) {
    const version=this.store.promptCacheVersion(chatId);
    const run=this.active.get(chatId), message=run?.message;
    const active=message&&{
      id:message.id, provider:message.provider, created:message.created, status:message.status,
      usage:message.details.usage, sessionId:message.details.sessionId??run.promptCacheSessionId,
      model:message.details.model??message.details.context?.model??(run.options?.model||null),
      hasContextPack:!!message.details.contextPack, compacted:!!message.details.compacted
    };
    let memo=this.promptCacheMemo.get(chatId);
    // A turn settles by updating an existing row, so count and max(rowid) stay the same.
    if(!memo||memo.version!==version||memo.activeId!==active?.id){
      memo={version,activeId:active?.id,rows:this.store.promptCacheRows(chatId),results:new Map()};
      this.promptCacheMemo.delete(chatId);
      this.promptCacheMemo.set(chatId,memo);
      if(this.promptCacheMemo.size>32)this.promptCacheMemo.delete(this.promptCacheMemo.keys().next().value);
    }
    const activeKey=active?JSON.stringify(active):null;
    if(memo.activeKey!==activeKey){memo.activeKey=activeKey;memo.results.clear();}
    if(!memo.results.has(provider)){
      const rows=active?memo.rows.map(row=>row.id===active.id?active:row):memo.rows;
      memo.results.set(provider,computeChatPromptCache(rows,provider));
    }
    return memo.results.get(provider);
  }
  messagePromptCache(chatId,messageId){
    return this.promptCacheSnapshot(chatId,this.store.chat(chatId)?.provider).byMessageId.get(messageId)??null;
  }
  decoratePromptCache(chatId,rows){
    let metrics;
    return rows.map(row=>{
      if(row.role!=='assistant'||streaming(row)||row.details?.workflowRun)return row;
      metrics??=this.promptCacheSnapshot(chatId,this.store.chat(chatId)?.provider).byMessageId;
      const promptCache=metrics.get(row.id);
      return promptCache?{...row,promptCache}:row;
    });
  }
  async refreshContext(chatId,refresh=false){
    const chat=this.store.chat(chatId);if(!chat)return null;
    const options=validateOptions(chat.provider,chat.options[chat.provider]),sample=this.context(chatId);
    await this.registry.contextLimits?.(chat.provider,chat.workspace,sample.model||options.model,refresh);
    // Maintenance (context-maintenance.mjs) is reported apart from the window usage.
    return { ...this.context(chatId), maintenance: this.maintenance ? this.maintenance.status(chatId) : undefined };
  }
  context(chatId,{includePromptCache=true}={}) {
    const chat=this.store.chat(chatId);if(!chat)return null;
    const options=validateOptions(chat.provider,chat.options[chat.provider]);
    // The meter is redrawn on every push of a running reply; a resolution a few seconds old serves it.
    const binding=contextBinding(chat,options),runtime=(this.registry.cachedResolve||this.registry.resolve).call(this.registry,chat.provider,chat.workspace);
    const active=this.active.get(chatId),session=this.store.session(chatId,chat.provider);
    const cursorMessage=session?this.store.messageById(chatId,session.cursor):null;
    const requestId=cursorMessage?.details?.userMessageId||session?.cursor;
    const request=requestId?this.store.messageById(chatId,requestId):null;
    const suffix=nativeSessionSuffix(chat.provider,cursorMessage?.details?.computerOperation)+(chat.options?.desk?'':knowledgeSuffix(chat.provider,chat.provider==='codex'?this.store.knowledge.writeTargets(chat):[])+callSuffix(this.companionCalls?.grant(chat,{requestText:request?.role==='user'?request.content:''})||null));
    const priorEpoch=cursorMessage?.details?.memory?.epoch??this.store.lastAssistant(chatId)?.details?.memory?.epoch;
    const current=value=>this.compatibleFingerprint(value,runtime,chat,options,suffix,priorEpoch);
    const message=active?.message||(current(session?.fingerprint)?cursorMessage:null);
    const saved=message?.details?.context,activeFingerprint=active?.message?.details?.context?.fingerprint;
    const valid=saved&&saved.binding===binding&&(activeFingerprint?saved.fingerprint===activeFingerprint:current(saved.fingerprint))&&(!session||active||message.details.sessionId===session.native_id);
    const sample={provider:chat.provider,binding,...valid?saved:emptyContext(chat.provider)};
    const promptCache=includePromptCache&&this.promptCacheSnapshot(chatId,chat.provider).summary;
    if(promptCache)sample.promptCache=promptCache;
    if(active?.phase==='compacting')Object.assign(sample,{status:'compacting',usedTokens:null});
    return effectiveContext(sample,this.compactor?.settings().budgets[chat.provider]*1000,
      this.registry.cachedContextLimits?.(chat.provider,chat.workspace,sample.model||options.model),INPUT_BYTE_LIMITS[chat.provider]);
  }
  // Existing native sessions saved before sessionFingerprint dropped memoryEpoch /
  // instructionFingerprint remain resumable across the upgrade and move to the new fingerprint
  // once their next turn completes.
  compatibleFingerprint(value,runtime,chat,options,suffix='',priorEpoch=null){
    if(!value||!runtime)return false;
    if(value===sessionFingerprint(runtime,chat,options)+suffix)return true;
    if(runtime.sessionBinding&&value===sessionFingerprint({...runtime},chat,options)+suffix)return true;
    if(chat.project_bound)return false;
    const epochs=new Set([this.store.memory.epoch,...(Number.isInteger(priorEpoch)?[priorEpoch]:[])]);
    const currentFp=this.store.instructions.fingerprint(chat.project_id||null);
    const globalFp=chat.project_id?this.store.instructions.fingerprint(null):null;
    for(const epoch of epochs){
      if(value===legacySessionFingerprint(runtime,chat,options,epoch,currentFp)+suffix)return true;
      if(chat.project_id&&value===legacySessionFingerprint(runtime,{...chat,project_id:null},options,epoch,globalFp)+suffix)return true;
    }
    return false;
  }
  recoverNativeSession(chatId,{messageId,action}={}) {
    if(typeof messageId!=='string'||!messageId||messageId.length>200||!['retry','independent'].includes(action))
      throw Object.assign(new Error('这条连接恢复操作已失效，请查看最新消息。'),{status:409});
    const conflict=this.store.messageById(chatId,messageId),receipt=conflict?.details?.nativeConflict;
    const user=receipt&&this.store.messageById(chatId,receipt.userId);
    if(!['retry','independent'].includes(action)||this.store.chat(chatId)?.provider!=='codex'||
      conflict?.role!=='assistant'||conflict.status!=='error'||receipt?.kind!=='active-writer'||
      receipt.delivery!=='not-delivered'||receipt.recoverable===false||user?.role!=='user'||user.provider!=='codex'||
      this.store.messages(chatId).at(-1)?.id!==messageId)
      throw Object.assign(new Error('这条连接恢复操作已失效，请查看最新消息。'),{status:409});
    return this.start(chatId,user.content,attachmentIds(user),{disableContextTools:!!receipt.disableContextTools,companionId:receipt.companionId??user.details?.companionId??null,workId:receipt.workId??user.details?.workId??('chat:'+user.id),nativeRecovery:{messageId,action,userId:user.id,receipt}});
  }
  replyCompanion(chat,metadata={},bound=this.store.setting?.('world.chatCompanions',null)?.[chat.id]){
    if(metadata.desk||chat.options?.desk)return null;
    const queued=metadata.queued;
    const requested=queued?.details?.companion?.id??metadata.companionId;
    const candidates=requested===null?[]:metadata.nativeRecovery||queued&&requested?[requested]:[requested,bound];
    for(const id of candidates){
      const companion=typeof id==='string'&&this.turnCompanion(chat,id);
      if(companion&&(metadata.nativeRecovery||companion.provider===chat.provider||matchingGear(companion,chat.provider,chat.options?.[chat.provider],queued?.details?.companion)))return companion;
    }
    return null;
  }
  turnCompanion(chat,id){
    return this.workflows?.companion?.(id);
  }
  turnOptions(chat,metadata,boundId=this.store.setting('world.chatCompanions',{})?.[chat.id]){
    const {provider}=chat;
    const options=validateOptions(provider,chat.options[provider]);
    const desk=metadata.desk||chat.options?.desk;
    if(desk)return {options,desk};
    if(provider==='antigravity'&&chat.options[provider]?.sandbox==null)
      options.sandbox=this.preferences.all()[provider].sandbox;
    if(providerDefinition(provider).fastMode&&!Object.hasOwn(options,'fastMode')){
      const fastMode=this.preferences.all()[provider]?.fastMode;
      if(typeof fastMode==='boolean')options.fastMode=fastMode;
    }
    const partner=this.replyCompanion(chat,metadata,boundId);
    const bound=boundId===partner?.id?partner:boundId&&this.turnCompanion(chat,boundId);
    const gear=matchingGear(partner,provider,options,metadata.queued?.details?.companion);
    const selected=partner?.provider===provider?partner:gear?{
      ...partner, provider, model:gear.model, effort:gear.effort, service:gear.service,
      ...this.workflows.memberPermissions(this.workflows.companion(partner.id),{},provider)
    }:null;
    const boundPartner=bound?.provider===provider?bound:null;
    for(const cap of new Set([selected,boundPartner])){
      if(!cap)continue;
      const settings=this.workflows.deskOptionsFor(cap);
      Object.assign(options,intersectCompanionPermissions(provider,options,settings));
      const ceiling=this.workflows.chatPermissionCeiling?.(chat.id,cap.id,provider);
      if(ceiling)Object.assign(options,intersectCompanionPermissions(provider,options,ceiling));
      if(!metadata.queued&&Object.hasOwn(settings,'fastMode'))options.fastMode=settings.fastMode;
    }
    const companionId=metadata.nativeRecovery?(partner?.id??metadata.companionId):(selected||boundPartner)?.id;
    return {options,desk,boundId,partner,companionId:companionId??null};
  }
  directGear(chat,metadata,options,partner){
    if(metadata.desk&&!metadata.publicDeskSend||metadata.dispatchStep||metadata.systemTurn||metadata.background)return null;
    const queued=metadata.queued;
    const requested=queued?.details?.companion?.id??metadata.companionId;
    const preferred=queued?.details?.companion||metadata;
    const desk=chat.options?.desk;
    if(desk){
      if(!desk.companionId||!this.workflows)return null;
      const owner=this.workflows.companion(desk.companionId);
      if(!owner?.gears.length)throw Object.assign(new Error('请选择模型'),{status:409,code:'model_required'});
      if((requested&&requested!==owner.id)||!matchingGear(owner,chat.provider,options,preferred))
        throw Object.assign(new Error('工位档位已改变，请重新选择模型'),{status:409});
      return null;
    }
    const id=requested||partner?.id||this.store.setting('world.chatCompanions',{})?.[chat.id];
    if(chat.project_bound&&requested!==null)this.workflows?.requireCompanion(id);
    const companion=id&&this.turnCompanion(chat,id);
    if(requested===null&&companion?.provider!==chat.provider)return null;
    if((companion&&Array.isArray(companion.gears)&&!companion.gears.length)||(!companion&&(preferred.gearId||requested&&this.workflows?.effectiveCompanion)))
      throw Object.assign(new Error('请选择模型'),{status:409,code:'model_required'});
    if(metadata.nativeRecovery||requested===null)return null;
    const gear=matchingGear(companion,chat.provider,options,preferred);
    if(!gear&&(preferred.gearId||requested&&Array.isArray(companion?.gears))){
      const legacyOverride=!preferred.gearId&&companion?.hasRoomOverride&&
        (companion.gearTemporary||!Object.hasOwn(companion,'gearId'))&&matchesTuning(companion,chat.provider,options);
      // Older queues can store a custom model snapshot without any named preset.
      // Its provider must still be the partner's effective provider, with the current companion permissions.
      const legacyQueue=!preferred.gearId&&queued?.details?.targetVersion==null&&queued?.details?.options&&preferred.id===companion?.id&&companion.provider===chat.provider;
      if(!legacyOverride&&!legacyQueue)throw Object.assign(new Error('档位已改变，请重新选择模型'),{status:409});
    }
    return gear;
  }
  editBusy(chatId) {
    return this.workflows?.busy(chatId) || (this.workflows?.starting?.size &&
      this.store.messages(chatId).some(row=>this.workflows.starting.has(row.details?.workflowRun?.id)));
  }
  assertCanEdit(chatId) {
    if(this.closing)throw Object.assign(new Error('星港正在关闭'),{status:503});
    if(this.waiting(chatId)||this.editBusy(chatId))throw Object.assign(new Error('请先停止当前任务后再编辑消息'),{status:409});
  }
  async editMessage(chatId,messageId,data,{workbench=false}={}) {
    const chat=this.store.chat(chatId);
    if(!chat||chat.options?.desk||workbench&&!chat.project_bound)throw Object.assign(new Error('对话不存在'),{status:404});
    this.assertCanEdit(chatId);
    const rows=this.store.messages(chatId), end=rows.findIndex(row=>row.id===messageId), target=rows[end];
    if(!this.store.editableUser(target))throw Object.assign(new Error('只能编辑普通用户消息'),{status:400});
    const ids=Object.hasOwn(data,'attachments')?this.checkAttachments(data.attachments).map(row=>row.id):
      (target.details?.attachments||[]).map(item=>item.id).filter(id=>this.attachments?.get(id));
    if(typeof data.text!=='string')throw Object.assign(new Error('请输入消息'),{status:400});
    const text=data.text.trim()?data.text:ids.length?'请查看这些附件。':'';
    if(!text)throw Object.assign(new Error('请输入消息'),{status:400});
    const prior=rows.slice(0,end), ref=target.details?.runRef?.messageId;
    const edit={chatId,messageId,prior,runRef:prior.some(row=>row.id===ref)?ref:null};
    const dispatched=Object.hasOwn(data,'dispatch');
    const routed=Object.hasOwn(data,'collab')||Object.hasOwn(data,'workflow');
    if(dispatched&&(routed||!data.dispatch||Object.getPrototypeOf(data.dispatch)!==Object.prototype||!this.workflows))
      throw Object.assign(new Error('点名发送参数无效'),{status:400});
    const companionTarget={companionId:data.companionId,gearId:data.gearId};
    const isolated=dispatched?data.dispatch.isolated===true:
      Object.hasOwn(data,'isolated')?data.isolated===true:target.details?.dispatch?.isolated===true;
    let dispatch=dispatched;
    if(!dispatched&&!routed&&this.workflows){
      const current=this.replyCompanion(chat,companionTarget);
      const mentions=parseMentions(text,this.workflows.chatCompanions(chat),{main:true,current});
      dispatch=mentions.length>0&&(isolated||mentions.some(({companion})=>!companion.main));
    }
    let result;
    if(dispatch){
      await this.maintenance?.running.get(chatId)?.done;
      const run=await this.workflows.dispatch(chatId,{text,attachments:ids,isolated,
        mentionRefs:data.dispatch?.mentionRefs,...companionTarget},null,undefined,edit);
      result={id:run.run||run.id,user:run.user,assistant:run.message};
    }else if(routed){
      const {collab,workflow}=this.resolveQueueTarget(chatId,data);
      if(!collab&&!workflow)throw Object.assign(new Error('请选择协作架构或工作流'),{status:400});
      await this.maintenance?.running.get(chatId)?.done;
      const input={text:data.text,attachments:ids};
      const run=collab
        ?await this.workflows.runCollab(chatId,{...input,...collab},edit)
        :await this.workflows.runMount(workflow.mountId,input,edit);
      result={id:run.run,user:run.user,assistant:run.message};
    }else{
      result=await this.start(chatId,text,ids,{editId:messageId,editHistory:prior,themeCommand:true,
        runRef:edit.runRef,...companionTarget});
    }
    const {messages,page}=await this.messagePage(chatId);
    return {...result,...this.snapshot(chatId,messages),page};
  }
  directChatTarget(chat,metadata){
    const requestedId=metadata.companionId===undefined?this.store.setting?.('world.chatCompanions',{})?.[chat.id]:metadata.companionId;
    if(chat.project_bound&&!chat.options?.desk&&!metadata.nativeRecovery&&!metadata.queued&&requestedId&&this.workflows?.workbenchGear){
      const companion=this.workflows.companion(requestedId);
      const gear=metadata.gearId?companion?.gears.find(item=>item.id===metadata.gearId):this.workflows.workbenchGear(companion,chat);
      if(!gear)throw Object.assign(new Error('请选择模型'),{status:409,code:'model_required'});
      return {...chat,...this.workflows.companionTarget(chat,companion,gear)};
    }
    return chat;
  }
  computerBinding(chat,companionId,partner,runtimeId=this.registry.identity?.(chat.provider),modelId,options,compatibility){
    const capability=this.computerCapability(chat.provider);
    return {provider:chat.provider,companionId:companionId??null,runtimeId,modelId,mode:options&&computerMode(chat.provider,options,capability),
      approval:options&&computerApproval(chat.provider,options,capability),approveInspect:capability?.approveInspect,
      compatibility,name:partner?.name||capability?.label,
      observation:options?.computerObservation,observationNotice:capability?.observationNotice,
      toolPolicy:options&&(capability?.bindingPolicy?.(options)??options.computerToolPolicy),modelDigest:options?.computerModelDigest,
      modelRouter:capability?.routedModel?.test(modelId||'')||capability?.routedDefault&&!!options?.computerNativeModel?capability.label:undefined};
  }
  computerSelectionKey(chatId,metadata={},canonical=true){
    try{
      const source=this.store.chat(chatId);
      if(!source||source.options?.desk)return null;
      const chat=this.directChatTarget(source,metadata);
      const capability=this.computerCapability(chat.provider);
      if(!capability)return null;
      const {options,companionId}=this.turnOptions(chat,metadata);
      const catalog=canonical&&capability.catalog?this.registry.knownModels?.(chat.provider,undefined,chat.workspace):undefined;
      return JSON.stringify([chat.provider,companionId,canonical?computerModelId(chat.provider,options.model,catalog):options.model,
        computerMode(chat.provider,options,capability),options.mode??null,
        capability.selectModel||capability.acp?.hostActions?options.permissionMode:null,options.allowAll??null,options.sandbox??null,options.provider??null,
        ...(capability.acp?.hostActions?[this.registry.identity(chat.provider)]:[])]);
    }catch{return null;}
  }
  async computerModel(chat,options){
    const {provider,workspace}=chat;
    const catalog=this.computerCapability(provider)?.catalog?await this.registry.models(provider,workspace):undefined;
    return computerModelId(provider,options.model,catalog);
  }
  // The approval belongs to one waiting tool call and cannot issue a reusable grant.
  // The detail (control name, write preview) stays in memory for the local card only.
  computerApprovalDetail(chatId,id,runId){
    const run=this.active.get(chatId);
    return run&&run.id===runId?run.computerApprovalDetails?.get(String(id))??null:null;
  }
  requestComputerApproval(run,emit,params,signal,timeoutMs=35000,detail){
    if(signal.aborted||run.controller.signal.aborted||this.active.get(run.chatId)!==run)return false;
    const id='computer-'+randomUUID(),turnSignal=run.controller.signal;
    run.computerApprovals??=new Map();
    run.computerApprovalDetails??=new Map();
    if(detail)run.computerApprovalDetails.set(id,detail);
    return new Promise(resolve=>{
      const cancel=()=>finish('decline');
      const expiresAt=Date.now()+timeoutMs;
      const timeout=setTimeout(cancel,timeoutMs).unref();
      const finish=decision=>{
        run.computerApprovalDetails.delete(id);
        if(!run.computerApprovals.delete(id))return;
        clearTimeout(timeout);
        signal.removeEventListener('abort',cancel);
        turnSignal.removeEventListener('abort',cancel);
        resolve(decision==='accept'&&Date.now()<expiresAt&&!signal.aborted&&!turnSignal.aborted);
        emit({type:'approval-resolved',id});
      };
      run.computerApprovals.set(id,finish);
      signal.addEventListener('abort',cancel,{once:true});
      turnSignal.addEventListener('abort',cancel,{once:true});
      emit({type:'approval',request:{id,provider:run.provider,kind:'permission',method:'computer/gateway',params:{...params,expiresAt,availableDecisions:['accept','decline']}}});
    });
  }
  async computerTarget(chatId,metadata){
    const source=this.store.chat(chatId);
    if(!source||source.options?.desk)return {supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
    const chat=this.directChatTarget(source,metadata);
    const capability=this.computerCapability(chat.provider);
    if(!capability)return {supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
    if(metadata?.customImageCheck!=null&&!capability.acp?.hostActions)
      return {supported:false,reason:'检测状态已变更，请重新检测自定义 ACP。'};
    const {options,companionId,partner}=this.turnOptions(chat,metadata);
    // Rendering the composer must not spawn an arbitrary user-supplied CLI.
    const probe=capability.acp?.hostActions?{runtimeId:this.registry.identity(chat.provider)}:
      capability.path==='app-server'?{}:await this.registry.probe(chat.provider);
    const selection=await this.computerOptions(chat.provider,probe,options,companionId,{retry:metadata?.retryComputerCheck===true,
      background:true,imageCheckId:metadata?.customImageCheck});
    if(selection.failure)return selection.failure;
    const effective=selection.options;
    const support=this.computerRuntimeSupport(chat.provider,probe,effective,companionId,{schedule:true,retry:metadata?.retryComputerCheck===true});
    if(!support.supported)return support;
    const modelId=await this.computerModel(chat,effective);
    if(probe.runtimeId&&this.registry.identity(chat.provider)!==probe.runtimeId)
      return {supported:false,reason:'CLI 已更新，请重新检测后授权。'};
    const binding=this.computerBinding(chat,companionId,partner,probe.runtimeId||undefined,modelId,effective,support.compatibility);
    if(capability.acp?.hostActions){
      const cli=customAcpEntry(this.store,chat.provider)?.name||capability.label;
      binding.name=partner?.name||cli;
      binding.observationNotice='获准查看的内容会发送给所选 CLI，可能保留在它的原生会话中。请只使用你信任的 CLI。';
      if(!options.model||/^(auto|default|.+_latest)$/i.test(modelId))binding.modelRouter=cli;
    }
    return {...support,binding};
  }
  #computerChecks=new Map();
  #computerAcpSelections=new Map();
  #dshWindowSessions=new WeakMap();
  #activeClaudeChecks=new Set();
  async computerOptions(provider,probe,options,companionId,settings){
    const capability=this.computerCapability(provider);
    if(capability?.path==='dsh')return this.computerDshOptions(provider,probe,options,settings);
    if(capability?.path!=='direct')return this.computerAcpOptions(provider,probe,options,companionId,settings);
    if(!computerSupport({...probe,provider,options,companionId,capability}).supported)return {options};
    try{
      const {digest,observation}=await ollamaComputerSelection(this.registry.resolve(provider),options.model?.trim());
      return {options:{...options,computerModelDigest:digest,computerObservation:observation}};
    }catch(error){return {failure:{supported:false,reason:error.code==='computer_authorization_changed'?error.message:'无法检查本机 Ollama 模型。'}};}
  }
  async computerDshOptions(provider,probe,options,{retry=false,background=false}={}){
    const support=computerSupport({...probe,provider,options});
    if(!support.checking)return {failure:support};
    const runtime=this.registry.resolve(provider);
    const matches=()=>runtime&&probe.runtimeId&&this.registry.identity(provider,runtime)===probe.runtimeId&&
      this.registry.identity(provider)===probe.runtimeId;
    const changed={failure:{supported:false,reason:'CLI 已更新，请重新检测后授权。'}};
    if(this.closing||!matches())return changed;
    const key=JSON.stringify([provider,probe.runtimeId,options.provider,options.model]);
    let entry=this.#computerChecks.get(key);
    if(!entry||entry.expires<=Date.now()||retry&&entry.result!==undefined){
      if(this.#computerChecks.size>=32&&!entry){
        const old=[...this.#computerChecks].find(([,item])=>item.result);
        if(!old)return {failure:{supported:false,reason:'CLI 状态检查繁忙，请稍后重试。'}};
        this.#computerChecks.delete(old[0]);
      }
      entry={controller:new AbortController()};
      this.#computerChecks.set(key,entry);
      entry.cleanup=probeDeepseekComputer(runtime,options,entry.controller.signal).catch(()=>null).then(identity=>{
        if(this.closing||this.#computerChecks.get(key)!==entry)return;
        entry.result=identity??'unavailable';
        entry.expires=Date.now()+(identity?300000:30000);
        this.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed'});
      });
    }
    if(entry.result===undefined&&background)return {failure:support};
    await entry.cleanup;
    if(!matches()||this.#computerChecks.get(key)!==entry)return changed;
    if(!entry.result||entry.result==='unavailable')return {failure:{supported:false,retryable:true,reason:'未确认 DeepSeek Harness 的会话工具能力，请检查连接后重新检测。'}};
    return {options:deepseekComputerOptions(options,entry.result)};
  }
  async customComputerOptions(provider,probe,options,capability,support,{retry,background,imageCheckId}){
    if(support.compatibility!=='pending')return {failure:support};
    const runtimeId=probe.runtimeId;
    const key=JSON.stringify([provider,runtimeId,options.model||'',options.effort||'',options.permissionMode||'']);
    let entry=this.#computerChecks.get(key);
    const unavailable={failure:{supported:false,retryable:true,reason:'CLI 已更新，请重新检测后授权。'}};
    if(this.closing||!runtimeId||this.registry.identity(provider)!==runtimeId)return unavailable;
    // Sending a test image consumes one model prompt. Tie this explicit action to
    // the last non-billable check, and replace its ID before starting any I/O.
    if(imageCheckId!=null&&(entry?.id!==imageCheckId||!entry.result?.canTestImage||entry.result.imageCheck))
      return {failure:{supported:false,retryable:true,reason:'检测状态已变更，请重新检测自定义 ACP。'}};
    if(retry&&(!entry||entry.result)){
      const runtime=this.registry.resolve(provider);
      if(!runtime||this.registry.identity(provider,runtime)!==runtimeId)return unavailable;
      if(!entry&&this.#computerChecks.size>=32){
        const oldest=[...this.#computerChecks].find(([,item])=>item.result);
        if(!oldest)return {failure:{supported:false,retryable:true,reason:'CLI 状态检查繁忙，请稍后重试。'}};
        this.#computerChecks.delete(oldest[0]);
      }
      const imageIdentity=imageCheckId?entry.result.identity:undefined;
      const controller=new AbortController();
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(imageIdentity?70000:23000)]);
      entry={controller,runtimeId,key,id:randomUUID(),imageProbe:!!imageIdentity};
      this.#computerChecks.set(key,entry);
      entry.cleanup=computerAcpSelection(provider,runtime,null,capability,options,signal,imageIdentity)
        .catch(()=>({problem:'unavailable'})).then(result=>{
          if(this.closing||this.#computerChecks.get(key)!==entry)return;
          if(this.registry.identity(provider)!==runtimeId)this.#computerChecks.delete(key);
          else entry.result=signal.aborted?{problem:'timeout'}:result;
          this.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed'});
        });
    }
    if(!entry)return {failure:support};
    if(!entry.result&&background)return {failure:{supported:false,checking:true,reason:entry.imageProbe?
      '正在用测试图检测识图能力…':'正在检测 CLI 电脑操作兼容性…'}};
    await entry.cleanup;
    if(this.#computerChecks.get(key)!==entry||this.registry.identity(provider)!==runtimeId)return unavailable;
    const selected=entry.result;
    if(!selected?.identity){
      const problem=selected?.problem;
      const reason=problem==='login'?'CLI 未登录，请在终端完成登录。':
        computerCheckMessage[problem==='protocol'?'customProtocol':problem]||computerCheckMessage.unavailable;
      return {failure:{supported:false,retryable:true,reason}};
    }
    return {options:{...options,model:selected.model,computerNativeMode:selected.mode,computerNativeModel:options.model?undefined:selected.model,
      computerToolPolicy:selected.identity,computerObservation:customObservation(selected),[customComputerCheck]:entry}};
  }
  async computerAcpOptions(provider,probe,options,companionId,{retry=false,background=false,imageCheckId}={}){
    const capability=this.computerCapability(provider);
    if(!capability?.resolveAcpDefaults)return {options};
    const support=computerSupport({...probe,provider,options,companionId,capability});
    if(capability.acp.hostActions)return this.customComputerOptions(provider,probe,options,capability,support,{retry,background,imageCheckId});
    if(!support.supported&&!support.probeRequired&&!support.checkLogin)return {options};
    const key=this.computerKey(provider,probe,options);
    const runtime=this.registry.resolve(provider);
    const matches=()=>key&&runtime&&this.registry.identity(provider)===probe.runtimeId;
    if(!matches())return {failure:{supported:false,reason:'CLI 已更新，请重新检测后授权。'}};
    const now=Date.now();
    for(const [id,entry] of this.#computerAcpSelections)if(entry.until<=now)this.#computerAcpSelections.delete(id);
    let entry=this.#computerAcpSelections.get(key);
    if(!entry||retry&&entry.until!==Infinity){
      if(this.#computerAcpSelections.size>=32)return {failure:{supported:false,reason:'CLI 状态检查繁忙，请稍后重试。'}};
      entry={until:Infinity};
      entry.result=computerAcpSelection(provider,runtime,probe.version,capability,options)
        .catch(()=>({problem:'unavailable'}))
        .finally(()=>{entry.until=Date.now()+30000;});
      this.#computerAcpSelections.set(key,entry);
    }
    const selected=await entry.result;
    if(!matches())return {failure:{supported:false,reason:'CLI 已更新，请重新检测后授权。'}};
    if(selected.problem){
      const blocked=selected.problem==='login'?computerSupport({...probe,provider,options,companionId,capability,loggedIn:false}):null;
      return {failure:blocked||{supported:false,reason:computerCheckMessage[selected.problem]}};
    }
    if(support.checkLogin)return {options};
    const policy=capability.acp?.toolPolicy;
    const toolPolicy=policy?.select?.(options)||options.allowAll||selected.toolPolicy;
    if(policy&&!policy.values.includes(toolPolicy))return {failure:{supported:false,reason:computerCheckMessage.config}};
    if((!options.permissionMode&&!selected.mode)||(!options.model&&!selected.model))
      return {failure:{supported:false,reason:computerCheckMessage.config}};
    if(!selected.visual&&!capability.controlsOnly)
      return {failure:{supported:false,reason:computerCheckMessage.image}};
    return {options:{...options,model:options.model||selected.model,permissionMode:options.permissionMode||selected.mode,
      computerNativeModel:options.model?undefined:selected.model,computerNativeMode:options.permissionMode?undefined:selected.mode,
      computerToolPolicy:toolPolicy,computerObservation:selected.visual?'image':'controls'}};
  }
  computerKey(provider,probe,options){
    const profile=this.computerCapability(provider);
    const fingerprint=probe.runtimeId;
    if(!fingerprint)return null;
    return JSON.stringify([provider,fingerprint,probe.version,COMPUTER_COMPATIBILITY_RULES,
      profile.path==='sdk'?computerSdkVersion:null,
      profile.acp?.launchArgs,profile.acp?.launchArgsBeforeCommand,profile.acp?.launchEnv,profile.acp?.isolationEvidence,
      !!profile.acp?.createAgent,!!profile.acp?.serverToolArgs,profile.compactName,
      profile.acp?.toolPolicy,profile.path==='acp'?[options.sandbox??null,options.model??null,options.effort??null,
        options.allowAll??null,computerMode(provider,options,profile)]:null]);
  }
  computerRuntimeSupport(provider,probe,options,companionId,{schedule=false,retry=false}={}){
    const capability=this.computerCapability(provider);
    const support=computerSupport({...probe,provider,companionId,options,capability});
    if(capability?.acp?.hostActions){
      const entry=options[customComputerCheck],selected=entry?.result;
      if(support.compatibility!=='pending'||!selected?.identity||entry.runtimeId!==probe.runtimeId||
        this.#computerChecks.get(entry.key)!==entry||selected.model!==options.model||selected.mode!==options.computerNativeMode||
        selected.identity!==options.computerToolPolicy||options.computerObservation!==customObservation(selected))return support;
      return {supported:true,compatibility:'host',imageCheck:selected.imageCheck,
        imageCheckId:selected.canTestImage&&!selected.imageCheck?entry.id:undefined};
    }
    const checkSdk=support.supported&&capability.path==='sdk';
    if(!support.probeRequired&&!checkSdk)return support;
    const key=this.computerKey(provider,probe,options);
    if(!key||this.registry.identity?.(provider)!==probe.runtimeId)
      return {supported:false,reason:'CLI 已更新，请重新检测后授权。'};
    if(checkSdk){
      const checks=this.store.setting(claudeChecksSetting,{});
      const state=checks[key];
      if(state==='abnormal')return {supported:false,reason:'Claude 本机检查产生了模型用量。请更新适配器。'};
      if(state==='unblocked')return {supported:false,reason:'Claude 未拦截本机检查标记。请更新适配器。'};
      if(this.#activeClaudeChecks.has(key))return {supported:false,checking:true,reason:'正在检查 Claude 本机钩子…'};
      if(state==='pending'||state==='unknown'){
        if(!retry)return {supported:false,retryable:true,reason:'Claude 本机检查结果未知，可重新检测。'};
        const next={...checks};
        delete next[key];
        this.store.setSetting(claudeChecksSetting,next);
        this.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed'});
      }
      return {...support,checkKey:key};
    }
    let check=this.#computerChecks.get(key);
    if(check?.expires<=Date.now()){this.#computerChecks.delete(key);check=undefined;}
    if(check?.result==='discovered')return {supported:true,compatibility:'compatible'};
    if(check?.result)return {supported:false,reason:computerCheckMessage[check.result],
      ...check.result==='isolation'?{compatibility:'pending'}:{}};
    if(!check&&schedule)this.scheduleComputerAcp(provider,probe,options,key);
    return {supported:false,checking:true,reason:support.reason};
  }
  scheduleComputerAcp(provider,probe,options,key){
    const runtime=this.registry.resolve(provider);
    const matches=()=>runtime&&this.registry.identity(provider)===probe.runtimeId&&
      this.registry.identity(provider,runtime)===probe.runtimeId;
    if(!matches()||this.#computerChecks.size>=32&&[...this.#computerChecks.values()].every(entry=>!entry.result))return;
    if(this.#computerChecks.size>=32){
      const [completed]=[...this.#computerChecks].find(([,entry])=>entry.result);
      this.#computerChecks.delete(completed);
    }
    const controller=new AbortController();
    const check={expires:Infinity,controller};
    this.#computerChecks.set(key,check);
    const deadline=AbortSignal.timeout(23000);
    const signal=AbortSignal.any([controller.signal,deadline]);
    const settle=result=>{
      if(this.closing||this.#computerChecks.get(key)!==check||check.result)return;
      if(!matches())this.#computerChecks.delete(key);
      else Object.assign(check,{result,expires:Date.now()+(result==='discovered'?3600000:30000)});
      this.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed'});
    };
    const timeout=()=>settle('timeout');
    signal.addEventListener('abort',timeout,{once:true});
    check.cleanup=probeComputerAcp(provider,runtime,probe.version,{sandbox:options.sandbox,signal,capability:this.computerCapability(provider)})
      .then(settle,()=>settle('unavailable')).finally(()=>signal.removeEventListener('abort',timeout));
  }
  claudeComputerCheck(key){
    return {
      begin:()=>{
        const checks=this.store.setting(claudeChecksSetting,{});
        if(checks[key]&&checks[key]!=='passed')throw computerAuthorizationError('Claude 本机检查尚未通过');
        this.store.setSetting(claudeChecksSetting,{...checks,[key]:'pending'});
        this.#activeClaudeChecks.add(key);
        return true;
      },
      finish:state=>{
        this.store.setSetting(claudeChecksSetting,{...this.store.setting(claudeChecksSetting,{}),[key]:state});
        this.#activeClaudeChecks.delete(key);
        this.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed'});
      },
    };
  }
  async start(chatId,text,attachmentIds=[],metadata={}) {
    if(this.closing)throw Object.assign(new Error('星港正在关闭'),{status:503});
    if(this.active.has(chatId))throw Object.assign(new Error('这个对话正在运行，请先停止或等待完成'),{status:409});
    let chat=this.store.chat(chatId);if(!chat)throw new Error('对话不存在');
    if(chat.options?.desk){
      const {isolated,exam,planner}=chat.options.desk;
      metadata={...metadata,desk:true,bare:metadata.bare||isolated||exam||planner||metadata.seat==='blind'};
    }
    chat=this.directChatTarget(chat,metadata);
    validateInput(text);const replyTo=validateReply(this.store,chatId,metadata.replyTo);
    // A reply to a workflow run card carries that run's result into this turn only.
    const runRef=metadata.runRef!=null?(this.resolveRunRef?this.resolveRunRef(chatId,metadata.runRef):null):null;
    if(metadata.runRef!=null&&!runRef)throw new Error('引用的运行无效');
    if(isCustomAcpProviderId(chat.provider))requireRegisteredProvider(this.store,chat.provider);
    const definition=providerDefinition(chat.provider,customAcpEntry(this.store,chat.provider));
    let runtime, snapshot, providerVersion=definition.name;
    const {options,desk,partner,boundId,companionId:steerCompanionId}=this.turnOptions(chat,metadata);
    assertDirectTarget(metadata.expectedTarget,chat.provider,options,partner?.id,metadata.gearId);
    const brief=metadata.themeCommand&&!desk&&!metadata.desk&&!metadata.replyTo&&!metadata.dispatchStep&&!metadata.systemTurn&&!metadata.background&&!metadata.bare&&!metadata.nativeRecovery?describeTheme(text):null;
    if(brief==='')requireThemeReference(brief,this.checkAttachments(attachmentIds));
    const computerBinding=this.computerBinding(chat,steerCompanionId,partner);
    const computerAuthorizationVersion=brief===null&&metadata.localDirect===true&&!computerGoal(chat.provider,options)?metadata.computerAuthorizationVersion:null;
    const capturedMcp=Number.isSafeInteger(computerAuthorizationVersion)&&!desk&&!metadata.desk&&!chat.options?.desk&&
      !metadata.queued&&!metadata.nativeRecovery&&!metadata.background&&!metadata.dispatchStep&&!metadata.systemTurn&&!metadata.bare?
      this.turnMcp.capture({chatId,binding:computerBinding,selectionKey:this.computerSelectionKey(chatId,metadata),computerAuthorizationVersion}).filter(entry=>entry.authorization):[];
    if(computerAuthorizationVersion!=null&&!capturedMcp.length)
      throw computerAuthorizationError('窗口或伙伴已变更');
    const computerProfile=capturedMcp.length?this.computerCapability(chat.provider):undefined;
    const computerAcp=computerProfile?.acp;
    const omitComputerContext=computerAcp?.omitContextTools||computerProfile?.omitContextTools;
    // Reserve before any asynchronous provider work to reject concurrent sends.
    const ready=Promise.withResolvers();
    const run={id:randomUUID(),workId:metadata.workId||chat.options?.desk?.workId||null,chatId,provider:chat.provider,options,steerCompanionId:steerCompanionId??null,started:new Date().toISOString(),lastEventAt:Date.now(),stalled:false,approvals:new Map(),goal:null,background:!!metadata.background,ready:ready.promise,dispatchCardId:metadata.dispatchStep?.cardId,
      controller:new AbortController(),control:null,inputs:new Map(),guidanceRequests:new Map(),inputChain:Promise.resolve()};
    this.active.set(chatId,run);
    const releaseRun=()=>{if(this.active.get(chatId)===run)this.active.delete(chatId);};
    const requestedFastMode=options.fastMode;
    const prepareLaunch=async()=>{
      for(let attempt=0;attempt<3;attempt++){
        run.controller.signal.throwIfAborted();
        const candidate=await this.registry.snapshot?.(chat.provider,chat.workspace,{waitForInstall:true,allowUnreachable:true});
        const executable=candidate?candidate.runtime:this.registry.resolve(chat.provider,chat.workspace);
        if(!executable)throw new Error(providerVersion+' · 启动 · 未找到程序，请检查连接设置或等待更新完成');
        const changed=()=>candidate&&this.registry.identity(chat.provider)!==candidate.fingerprint;
        let probe=await this.registry.probe(chat.provider,false,candidate),catalog;
        if(changed())continue;
        if(options.effort){
          catalog=await this.registry.models(chat.provider,chat.workspace);
          if(!selectedEffort(catalog,options,chat.provider)&&(options.model||catalog?.source==='unavailable')){
            catalog=await this.registry.models(chat.provider,chat.workspace,true);
          }
          if(catalog?.source!=='manual'&&!selectedEffort(catalog,options,chat.provider)){
            const known=this.registry.knownModels?.(chat.provider,executable,chat.workspace);
            if(selectedEffort(known,options,chat.provider))catalog=known;
          }
        }
        let fastMode=requestedFastMode;
        if(chat.provider==='codex'&&fastMode===true&&options.model){
          catalog??=this.registry.knownModels?.(chat.provider,executable,chat.workspace)
            ||await this.registry.models?.(chat.provider,chat.workspace);
          const findModel=list=>[...(list?.models||[]),...(list?.hiddenModels||[])].find(model=>model.id===options.model);
          const selected=findModel(catalog)||(catalog?.source==='unavailable'
            ?findModel(this.registry.knownModels?.(chat.provider,executable,chat.workspace)):null);
          if(Array.isArray(selected?.serviceTiers)&&!selected.serviceTiers.some(tier=>(tier?.id??tier)==='priority'))fastMode=false;
        }
        // Claude can be signed in outside Starport while this probe is cached.
        if(chat.provider==='claude'&&probe.loggedIn===false)probe=await this.registry.probe(chat.provider,true,candidate);
        if(changed()||candidate&&catalog?.runtimeId&&catalog.runtimeId!==candidate.fingerprint)continue;
        providerVersion=definition.name+' '+(probe.version||'版本未知');
        if(probe.temporarilyUnavailable)throw new Error(probe.error||providerVersion+' · 启动 · 工具文件暂不可用');
        if(chat.provider==='claude'&&probe.loggedIn===false)throw new Error('Claude Code 尚未登录，请先在 Claude Code 中登录，再重新检查工具');
        if(catalog?.error)throw new Error(catalog.error);
        if(options.effort)validateEffort(catalog,options,chat.provider);
        if(options.mode==='goal'&&!probe.nativeGoal)throw new Error(probe.error||providerVersion+' · app-server · 当前版本未提供目标接口');
        if(chat.provider==='codex'&&options.mode==='plan'&&!probe.nativePlan)throw new Error(probe.error||providerVersion+' · app-server · 当前版本未提供计划模式');
        if(chat.provider==='codex'&&options.permissionMode==='auto-review'&&!probe.nativeAutoReview)
          throw new Error(providerVersion+' · app-server · 暂不支持自动审核'+(probe.error?'。'+probe.error:''));
        const deepseekModel=chat.provider==='deepseek'?(findDeepseekModel(catalog,options)||
          findDeepseekModel(this.registry.knownModels?.(chat.provider,executable,chat.workspace),options)):undefined;
        return {runtime:executable,snapshot:candidate,fastMode,nativeNoPrompts:!!probe.nativeNoPrompts,nativeAcp:probe.nativeAcp===true,version:probe.version,deepseekModel};
      }
      throw new Error(providerVersion+' · 启动 · 工具正在更新，请稍后重试');
    };
    let nativeAcp=false,deepseekModel,runtimeVersion;
    const acceptRuntime=prepared=>{
      runtime=prepared.runtime;
      snapshot=prepared.snapshot;
      nativeAcp=prepared.nativeAcp;runtimeVersion=prepared.version;
      deepseekModel=prepared.deepseekModel;
      if(prepared.fastMode!==undefined)options.fastMode=prepared.fastMode;
      if(chat.provider==='claude')options.nativeNoPrompts=prepared.nativeNoPrompts;
    };
    const runtimeChanged=()=>snapshot&&this.registry.identity(chat.provider)!==snapshot.fingerprint;
    const prepareAuthorizedLaunch=()=>prepareLaunch().catch(error=>{
      if(capturedMcp.length&&!run.controller.signal.aborted)throw computerAuthorizationError('无法确认当前运行时');
      throw error;
    });
    try {
      if(!run.background)this.maintenance?.yieldToForeground();
      if(computerProfile?.resolveAcpDefaults||computerProfile?.transport==='direct'){
        const signal=run.controller.signal;
        const stopped=Promise.withResolvers();
        const abort=()=>stopped.reject(signal.reason);
        signal.throwIfAborted();
        signal.addEventListener('abort',abort,{once:true});
        try{
          const optionsReady=(async()=>{
            const probe=await this.registry.probe(chat.provider);
            signal.throwIfAborted();
            return this.computerOptions(chat.provider,probe,options,steerCompanionId);
          })();
          const selection=await Promise.race([optionsReady,stopped.promise]);
          signal.throwIfAborted();
          if(selection.failure)throw computerAuthorizationError(selection.failure.reason);
          Object.assign(options,selection.options);
        }finally{signal.removeEventListener('abort',abort);}
      }
      const deskInfo=chat.options?.desk;
      // Maintenance desks may still follow the main conversation's existing model settings.
      const maintenanceTurn=!metadata.publicDeskSend&&!metadata.queued&&(deskInfo?.compact||deskInfo?.maintain||deskInfo?.memoryScan);
      if(!maintenanceTurn)requireSelectedModel(chat.provider,options);
      if(!chat.workspace){
        chat.workspace=this.store.executionFolder(chat);
        if(chat.workspace)mkdirSync(chat.workspace,{recursive:true});
      }
      if(!isAbsolute(chat.workspace)||!existsSync(chat.workspace)||!statSync(chat.workspace).isDirectory())throw new Error('工作目录不存在，请在对话的工作文件夹面板中选择有效目录');
      const gear=this.directGear(chat,metadata,options,partner)||matchingGear(partner,chat.provider,options,metadata.queued?.details?.companion||metadata);
      const replyAuthor=partner?{id:partner.id,name:partner.name,avatar:partner.avatar,avatarImage:partner.avatarImage,...(gear?{gearName:gear.name}:{})}:undefined;
      acceptRuntime(await prepareAuthorizedLaunch());
      const attached=this.attachments?await this.attachments.resolve(attachmentIds):[];
      run.controller.signal.throwIfAborted();
      if(runtimeChanged())acceptRuntime(await prepareAuthorizedLaunch());
      const rememberPreferences = !desk && !partner && !boundId && !metadata.queued;
      if(rememberPreferences && !metadata.editId)this.preferences.remember(chat.provider,options,{updateFastMode:false});
      const creation=brief!==null?await themeRequest(brief,attached,()=>this.registry.models(chat.provider,chat.workspace),options.model,chat.provider==='deepseek'?options.provider:undefined):null;
      const modelAttachments=creation?.attached??attached;
      const attachmentContext=this.attachments?.context(modelAttachments)||'';
      let rawThemeReply='', rawThemeFinal;
      // Desk turns are Starport's own machinery. The active turn grants the companion memory reading
      // and/or proposals; history tools stay off. Memory is scoped to, and evidence comes from,
      // the conversation the desk works for, never the assembled desk prompt.
      // An isolated collaboration desk can only use the live run's delegated edges.
      const sourceUserId=metadata.dispatchStep?.userMessageId||metadata.callUserMessageId||metadata.nativeRecovery?.userId;
      const sourceChatId=chat.options?.desk?.parentChatId||chat.id;
      const sourceUser=sourceUserId?this.store.messageById(sourceChatId,sourceUserId):null;
      const requestText=sourceUser?.role==='user'?sourceUser.content:
        !sourceUserId&&!chat.options?.desk?text:'';
      const availableGrant=omitComputerContext||(metadata.disableCompanionCalls&&!metadata.dispatchStep)||(metadata.bare&&!chat.options?.desk?.collabRunId)||metadata.disableContextTools||metadata.seat==='blind'||metadata.systemTurn||metadata.background?null:
        this.companionCalls?.grant(chat,{companionId:replyAuthor?.id??null,options,requestText,userMessageId:sourceUser?.id})||null;
      const grant=metadata.disableCompanionCalls?null:availableGrant;
      if(grant?.collabRoot)text+='\n\n'+callInstructions(chat.provider,grant.callees,{collab:true});
      // Knowledge folders this turn may save into, when the user asks for it (knowledge.mjs).
      if(metadata.requireCompanionTools&&!grant)throw new Error('指挥席没有当前可委派的席位，请检查席位绑定和委派连线。');
      const swarmReadOnly=chat.options?.desk?.swarmReadOnly===true;
      const knowledgeTargets=swarmReadOnly||metadata.bare||metadata.disableContextTools||metadata.seat==='blind'?[]:this.store.knowledge.writeTargets(chat);
      // A blind reviewer seat is offered no Starport tool at all, history tools included: its
      // restriction is enforced here, not only asked for in its prompt.
      const parentChat=metadata.desk?this.store.chat(chat.options?.desk?.parentChatId):null;
      const memoryChat=metadata.desk?(parentChat?.options?.desk||parentChat?.id===chat.id?null:parentChat):chat;
      const allowContext=!!memoryChat&&!metadata.bare&&!metadata.disableContextTools&&metadata.seat!=='blind'&&!chat.options?.desk?.isolated;
      const deskTools=metadata.desk?new Set(metadata.seat==='blind'?[]:[
        ...allowContext&&metadata.historyRead===true?HISTORY_READ_TOOLS:[],
        ...allowContext&&metadata.memory?.read?MEMORY_READ_TOOLS:[],
        ...allowContext&&metadata.memory?.propose?MEMORY_PROPOSE_TOOLS:[],
        ...grant?CALL_TOOLS:[],...grant?.canRunCollaboration?COLLABORATION_TOOLS:[],...knowledgeTargets.length?KNOWLEDGE_TOOLS:[]
      ]):null;
      const noContextTools=omitComputerContext||metadata.disableContextTools||(deskTools?deskTools.size===0:!allowContext);
      const memoryProjectId=memoryChat?.project_id||null;
      const memoryUserIds=metadata.memory?.userMessageIds?new Set(metadata.memory.userMessageIds):null;
      const parentUsers=()=>memoryChat?this.store.messages(memoryChat.id).filter(isMemoryEvidence):[];
      const memoryUsers=()=>memoryUserIds?parentUsers().filter(row=>memoryUserIds.has(row.id)):parentUsers();
      const readMemory=allowContext&&(!metadata.desk||metadata.memory?.read);
      const proposeBlocked=!!metadata.memory?.proposeBlocked||!memoryChat;
      const canPropose=allowContext&&!proposeBlocked&&(!metadata.desk||!!metadata.memory?.propose);
      // One-off desks have their own chat and should never reuse an old native ID.
      const oneOffDesk=!!chat.options?.desk&&!chat.options.desk.persistent&&!chat.options.desk.reusable;
      // An attended mention reuses the conversation's session. The bridge below still enforces
      // the current turn's grant, including when a resumed client retains its old tool menu.
      // DSH replays prior tool images on resume, even after the extension is
      // gone. Scope its native history to this exact grant. Other turns receive
      // the ordinary StarPort handoff, which contains no tool images.
      const windowGrant=computerProfile?.path==='dsh'?capturedMcp[0].authorization:null;
      const deskSuffix=nativeSessionSuffix(chat.provider,!!windowGrant)+(deskTools?':'+[...deskTools].sort().join(','):knowledgeSuffix(chat.provider,knowledgeTargets))+callSuffix(availableGrant),binding=contextBinding(chat,options);
      const fingerprint=sessionFingerprint(runtime,chat,options)+deskSuffix;
      let session=metadata.editId||computerAcp?.freshSession?null:this.store.session(chatId,chat.provider);
      if(session&&windowGrant&&this.#dshWindowSessions.get(windowGrant)!==session.native_id)session=null;
      const allMessages=metadata.editHistory??this.store.messages(chatId);
      if(creation&&session&&allMessages.some(row=>row.details?.sessionId===session.native_id&&row.details?.computerOperation))session=null;
      const priorEpoch=session?(allMessages.findLast(row=>row.role==='assistant'&&row.details?.sessionId===session.native_id&&row.details?.memory)?.details.memory.epoch??null):null;
      if(session&&!this.compatibleFingerprint(session.fingerprint,runtime,chat,options,deskSuffix,priorEpoch))session=null;
      // A fallback answer started without the older history. Do not keep resuming that
      // incomplete native context forever; rebuild it on the next ordinary turn.
      if(session&&!metadata.desk&&allMessages.some(row=>row.details?.sessionId===session.native_id&&row.details?.contextCompaction?.status==='error'))session=null;
      if(providerDefinition(chat.provider)?.sessions===false||chat.provider==='deepseek'&&oneOffDesk)session=null;
      if(metadata.nativeRecovery){
        const {action,receipt}=metadata.nativeRecovery;
        if(action==='retry'&&(!session||session.native_id!==receipt.nativeId||session.cursor!==receipt.cursor||session.fingerprint!==receipt.fingerprint))
          throw Object.assign(new Error('连接设置已变化，请选择在独立会话中继续。'),{status:409});
        if(action==='independent')session=null;
      }
      const attachmentDetails=attached.length?{attachments:attached.map(row=>this.attachments.metadata(row)),attachmentContext}:{};
      const companionId=replyAuthor?.id??(metadata.nativeRecovery?metadata.companionId:null);
      const deskCompanionId=chat.options?.desk?.companionId;
      const worldCompanionId=deskCompanionId||(metadata.companionId===null?null:companionId||boundId||null);
      const directConversation=!metadata.background&&!metadata.dispatchStep&&!metadata.systemTurn&&
        (desk?metadata.userCompanionTurn===true&&!!deskCompanionId:!metadata.companionId||!!companionId);
      const worldConversation=directConversation&&chat.world_visible!==0;
      const reference=runRef?{runRef:runRef.ref,runContext:runRef.context}:{};
      const userDetails={...attachmentDetails,...reference,...metadata.mobileSubmission?{mobileSubmission:metadata.mobileSubmission}:{},
        ...(replyTo?{replyTo}:{}),...(metadata.dispatchStep?{dispatchStep:metadata.dispatchStep}:{})};
      const queued=metadata.queued;
      if(queued)Object.assign(userDetails,{
        workId:queued.details.workId||('queue:'+chatId+':'+queued.client_id),
        queuedMessage:queuedMessageReceipt(queued)
      });
      let pendingUser=!metadata.nativeRecovery&&!!(metadata.editId||metadata.receipt||queued||gear);
      const user=metadata.nativeRecovery?this.store.messageById(chatId,metadata.nativeRecovery.userId)
        :pendingUser?{id:randomUUID(),chat_id:chatId,role:'user',provider:chat.provider,content:text,status:'complete',
          details:userDetails,created:new Date().toISOString()}
        :this.store.message(chatId,'user',chat.provider,text,'complete',userDetails);
      run.workId ||= user.details?.workId || 'chat:'+user.id;
      run.companionId=companionId;
      run.gearId=gear?.id;
      if(grant)grant.workId ||= run.workId;
      if(grant&&!desk)grant.userMessageId ||= user.id;
      if(!metadata.nativeRecovery){
        Object.assign(user.details,{workId:run.workId,companionId});
        if(!pendingUser)this.store.saveMessage(user);
      }
      const workingMessages=()=>{
        const rows=pendingUser&&metadata.editId?metadata.editHistory:this.store.messages(chatId);
        return pendingUser?[...rows,user]:rows;
      };
      // A conversation's own model may propose an exam; only the user can start it.
      const proposeExam=!metadata.desk&&this.proposeExam?args=>this.proposeExam(chatId,args):null;
      const captureEnabled=canPropose&&this.store.memory.config().capture;
      // These settings are shared by resumed prompts and fresh handoffs.
      const evidencePrompt=captureEnabled&&memoryUserIds?'候选记忆只能依据触发本次运行的用户消息。对话近况中的旧消息不可作为本次候选的证据。\n':'';
      const instructionState=this.store.instructions.activeState(chat.project_id||null);
      const knowledge=chat.provider==='ollama'?{folders:[],notices:[]}:this.store.knowledge.forRun(chat,{bare:!!metadata.bare});
      const knowledgeSave=knowledgeTargets.length>0;
      let priorKnowledge,toolInstructions,preamble,memoryChanges,recall,deliveredUserName;
      const preparePreamble=async(messages)=>{
        const sessionTurns=session?allMessages.filter(row=>row.role==='assistant'&&row.details?.sessionId===session.native_id&&row.details?.memory&&(row.status==='complete'||row.status==='interrupted'&&row.details?.goal?.status==='paused')):[];
        const priorMemory=sessionTurns.at(-1)?.details?.memory||null,resumed=!!priorMemory;
        memoryChanges=resumed&&readMemory?this.store.memory.sessionChanges(sessionTurns,{projectId:memoryProjectId}):{text:'',notified:[]};
        recall=readMemory?this.store.memory.recall(text,{projectId:memoryProjectId,recentMessages:messages,compact:resumed}):{items:[],index:[],epoch:this.store.memory.epoch,text:'',omitted:0};
        const capturePrompt=metadata.bare?'':proposeBlocked?`本轮禁止提出候选记忆，请勿调用 starport_memory_propose 或输出 starport-memory 代码块。${MODEL_MEMORY_BOUNDARY}\n`
          :!canPropose?'':!resumed||priorMemory.capture===false&&captureEnabled?this.store.memory.instructions()
          :priorMemory.capture!==false&&!captureEnabled?'星港候选记忆更新：候选记忆提炼已关闭，请勿调用 starport_memory_propose 或输出 starport-memory 代码块。\n':'';
        const instructionPrompt=metadata.bare?'':this.store.instructions.sessionPrompt(chat.project_id||null,priorMemory,instructionState);
        // Bare turns leave any previously delivered nickname in native history.
        deliveredUserName=metadata.bare?(priorMemory?.customUserName||''):instructionState.customUserName;
        priorKnowledge=resumed?sessionTurns.at(-1)?.details?.knowledge||{}:null;
        const knowledgePrompt=this.store.knowledge.sessionPrompt(knowledge.folders,priorKnowledge,{save:knowledgeSave});
        const pluginPrompt=metadata.bare||chat.provider==='ollama'?'':await this.prompts.text({chat,resumed,desk:!!metadata.desk});
        toolInstructions=noContextTools?'':contextToolInstructions(chat.provider,deskTools,{parentChatId:memoryChat?.id,exam:!!proposeExam,callees:grant?.collabRoot?null:grant?.callees,collaboration:grant?.canRunCollaboration,mode:grant?.mode,knowledge:knowledgeSave,compact:resumed,proposeBlocked});
        preamble=(creation?creation.prompt+'\n\n':'')+capturePrompt+evidencePrompt+instructionPrompt+knowledgePrompt+pluginPrompt+memoryChanges.text+recall.text+toolInstructions;
      };
      const inputCap=INPUT_BYTE_LIMITS[chat.provider];
      const toolChatId=noContextTools||deskTools&&!deskTools.has('starport_history_read')?null:memoryChat?.id;
      // Fresh sessions receive a context pack within the tool's budget.
      // Continuing sessions already hold their history and desks use their own prompts.
      let fresh;
      // What isn't given verbatim goes to a file in the workspace, which even a sandboxed tool can read.
      const historyFile=historyArchivePath(chat);
      let context=null,prompt='',archived=false,assembledMessages;
      const buildPrompt=(messages,ollamaLimits)=>{
        const historyTool=!!toolChatId&&(ollamaLimits?.historyTool??true);
        const room=inputCap?inputCap-Buffer.byteLength(preamble):Infinity;
        const limits=fresh&&this.compactor?this.compactor.limits(chat.provider,preamble):{maxBytes:room};
        if(ollamaLimits){
          limits.maxTokens=Math.min(limits.maxTokens??Infinity,ollamaLimits.maxTokens-estimateTokens(preamble));
          limits.maxBytes=Math.min(limits.maxBytes,ollamaLimits.maxBytes-Buffer.byteLength(preamble));
        }
        const build=file=>fresh
          ?(()=>{const pack=this.contextPack.build({chat,messages,omitDerived:!!metadata.editId,request:{id:user.id,text},limits,historyTool,
              historyFile:chat.provider==='ollama'&&!historyTool?null:file,
              retrieveHistory:!historyTool&&!metadata.disableContextTools&&!metadata.bare});
            return {text:pack.text,omitted:pack.omitted,summarized:0,earlier:pack.earlier,trimmed:pack.trimmed,pack};})()
          :buildContext(messages,session?.cursor,{...limits,chatId:toolChatId,historyFile:file});
        context=build(historyFile);archived=false;
        try{archived=writeHistoryArchive(historyFile,chat,context);}catch{}
        if(!archived&&(context.earlier.length||context.trimmed))context=build(null);
        prompt=preamble+context.text;
        if(inputCap&&Buffer.byteLength(prompt)>inputCap)
          throw new Error('本次输入超过原工具的传输上限，请减少随附材料后重试。');
      };
      const assemble=async(omitId)=>{
        assembledMessages=workingMessages().filter(row=>row.id!==omitId && (!metadata.dispatchStep ||
          (row.id!==metadata.dispatchStep.cardId&&row.id!==metadata.dispatchStep.userMessageId)));
        await preparePreamble(assembledMessages);
        fresh=!session&&!metadata.desk&&!!this.contextPack;
        buildPrompt(assembledMessages);
      };
      // The user is told what the model did not receive; the pack itself tells the model where to read it.
      const contextNotices=ollamaLimits=>{
        const where=archived&&!(chat.provider==='ollama'&&ollamaLimits&&!ollamaLimits.historyTool)
          ?'，已另存为工作目录下的 .starport/history 文件供它读取':'，完整记录仍保存在本地';
        const pack=fresh?context.pack:null;
        return [
          pack&&pack.omitted?`较早的 ${pack.omitted} 条消息未直接附带给本次模型${where}。`:null,
          pack&&pack.trimmed?`最新请求或本轮材料超过${ollamaLimits?'Ollama 可用的上下文空间':'原工具的传输上限'}，模型收到的是摘录${where}。`:null,
          !pack&&context.omitted?`${context.summarized?'摘要之后另有':'较早的'} ${context.omitted} 条消息未直接附带给本次模型${where}。`:null,
          pack&&pack.watermark.omittedUnorganized?`有 ${pack.watermark.omittedUnorganized} 条较早的消息既未经整理也未附带，只保存在${archived?'工作目录的 .starport/history 文件':'本地记录'}里。`:null,
          ...knowledge.notices
        ].filter(Boolean);
      };
      await assemble();
      run.phase='answering';
      // contextPack records what the handoff consisted of; with a legacy summary still present its
      // size is kept beside the pack's, as a cheap comparison for diagnostics.
      const contextPackDetails=()=>{
        const legacy=!metadata.editId&&this.compactor?.current(chat.id);
        const {tokens,kept,omitted,quotes,episodes,watermark}=context.pack;
        return {tokens,kept,omitted,trimmed:!!context.trimmed,quotes:quotes.length,episodes:episodes.length,watermark,
          ...(legacy?{legacySummaryTokens:estimateTokens(legacy.text)}:{})};
      };
      const makeAssistant=()=>this.store.message(chatId,'assistant',chat.provider,'','running',{runId:run.id,workId:run.workId,companionId,worldConversation,worldCompanionId,liveRevision:0,activity:[],tools:[],subagents:[],notices:contextNotices(),
        ...(user?.id&&!metadata.nativeRecovery?{userMessageId:user.id}:{}),
        ...(metadata.dispatchStep?{dispatchStep:metadata.dispatchStep}:{}),
        ...(replyAuthor?{replyAuthor}:{}),
        ...(options.model?{model:options.model}:{}),
        ...(fresh?{contextPack:contextPackDetails()}:{})});
      // Tools that can enforce it get read-only access to the knowledge folders: Claude through
      // extra working directories with edits denied, its sandboxed terminal through read grants,
      // agy through --add-dir. Codex's sandbox already reads outside the working folder.
      const knowledgeDirs=knowledge.folders.map(folder=>folder.canonical);
      const normDirKey=p=>process.platform==='win32'?String(p||'').replace(/[\\/]+$/,'').toLowerCase():String(p||'').replace(/\/+$/,'');
      const swarmIsolated=chat.options?.desk?.swarmIsolated===true;
      const swarmRoot=swarmIsolated&&typeof chat.options?.desk?.swarmRoot==='string'?chat.options.desk.swarmRoot:'';
      const folderOwnerId=(chat.options?.desk?.exam||chat.options?.desk?.memoryScan||swarmIsolated)?null:(metadata.desk?chat.options?.desk?.parentChatId||chat.id:chat.id);
      const chatMountedDirs=swarmIsolated?(swarmRoot?[swarmRoot]:[]):(folderOwnerId?(this.store.chatFolders?.(folderOwnerId)||[]):[]);
      const roomDirs=chatMountedDirs.filter(dir=>isAbsolute(dir)&&existsSync(dir)&&statSync(dir).isDirectory()&&normDirKey(dir)!==normDirKey(chat.workspace)&&!insideFolder(dir,chat.workspace));
      // Claude's host tools include a terminal that can write to the project.
      const knowledgeRuntime=()=>swarmReadOnly&&runtime.externalTools
        ?{...runtime,externalTools:undefined}
        :knowledgeDirs.length&&runtime.externalTools
        ?{...runtime,externalTools:{...runtime.externalTools,knowledge:knowledgeDirs.filter(dir=>!insideFolder(dir,chat.workspace))}}:runtime;
      const implementation=this.implementations[chat.provider]||nativeCliAdapters[chat.provider]||(isAcpProviderId(chat.provider)?runAcp:runCli);
      const receivedUsers=()=>this.store.messages(chatId).filter(row=>isMemoryEvidence(row)&&(prompt.includes(row.content)||row.details?.nativeQuestionReply?.runId===run.id||row.details?.guidance?.runId===run.id&&['accepted','delivered'].includes(row.details.guidance.state)));
      const recordSavedMemory=id=>{
        const saved=assistant.details.memory.saved;
        if(!saved.includes(id))saved.push(id);
      };
      const contextTools=noContextTools?null:contextToolHost({store:this.store,chat:memoryChat,isDesk:!!metadata.desk,excludeMessageId:metadata.desk?null:user.id,provider:chat.provider,messages:metadata.desk?memoryUsers:receivedUsers,tools:deskTools,proposeBlocked,exam:proposeExam,
        calls:grant?this.companionCalls.session(grant):null,
        reservedCallees:chat.provider==='codex'&&availableGrant&&!grant?availableGrant.callees:null,
        reserveCollaboration:chat.provider==='codex'&&availableGrant&&!grant&&availableGrant.canRunCollaboration,
        // What the user said this turn must ask for a save: their own message and anything they
        // added while it ran; at a desk, the conversation message it works on.
        knowledge:knowledgeSave?{targets:knowledgeTargets,workspace:chat.workspace,requestText:()=>metadata.desk?parentUsers().at(-1)?.content||''
          :[user.content,...this.store.messages(chatId).filter(row=>row.role==='user'&&(row.details?.guidance?.runId===run.id||row.details?.nativeQuestionReply?.runId===run.id)).map(row=>row.content)].join('\n')}:null,
        localControl:metadata.desk?null:this.localControl,signal:run.controller.signal,isActive:()=>!run.finalizing&&!run.ended,onEvent:event=>emit(event),
        onBrowse:items=>{for(const item of items)if(!assistant.details.memory.browsed.some(old=>old.id===item.id))assistant.details.memory.browsed.push({id:item.id,title:item.title,kind:item.kind});},
        onMemories:(items,reason)=>{for(const item of items){if(!assistant.details.memory.ids.includes(item.id))assistant.details.memory.ids.push(item.id);assistant.details.memory.reads.push({id:item.id,revision:item.revision,reason});}},
        onSaved:recordSavedMemory,
        onCandidate:id=>{if(!assistant.details.memory.candidates.includes(id))assistant.details.memory.candidates.push(id);},
        onSources:sources=>{for(const source of sources)if(!assistant.details.memory.sources.some(old=>old.citation===source.citation)&&assistant.details.memory.sources.length<80)assistant.details.memory.sources.push(source);}});
      if(contextTools&&usesContextBridge(chat.provider))run.contextBridge=await contextCommandBridge(contextTools,{
        mcp:chat.provider==='antigravity'?nativeAcp:chat.provider!=='deepseek'});
      if(metadata.editId){
        await this.maintenance?.running.get(chatId)?.done;
        if(runtimeChanged())throw Object.assign(new Error('连接设置已变化，请重试'),{status:409});
      }
      const assistant=withTx(this.store.db,()=>{
        const acceptedGear=this.directGear(chat,metadata,options,partner);
        if(queued){
          const current=this.store.queue.get(chatId,queued.id);
          if(current?.state!=='dispatching'||current.revision!==queued.revision)throw Object.assign(new Error('排队消息已改变'),{status:409});
          this.store.queue.erase(current);
        }
        if(metadata.editId){
          run.controller.signal.throwIfAborted();
          if(this.editBusy(chatId))throw Object.assign(new Error('请先停止当前任务后再编辑消息'),{status:409});
          this.store.replaceEditedUser(metadata.editId,user);
          if(rememberPreferences)this.preferences.remember(chat.provider,options,{updateFastMode:false});
        }else if(pendingUser)this.store.insertMessage(user);
        const recordGear=acceptedGear&&companionId&&chat.project_bound&&this.workflows?.recordChatGear;
        const leavePlaceholder=chat.options?.placeholderProvider===true&&!desk&&!metadata.desk&&!metadata.dispatchStep&&
          !metadata.systemTurn&&!metadata.background&&!metadata.bare&&!metadata.nativeRecovery&&!metadata.replyTo;
        if(recordGear||leavePlaceholder){
          const options={...chat.options};
          if(leavePlaceholder)delete options.placeholderProvider;
          this.store.updateChat(chat.id,{provider:chat.provider,options});
        }
        if(acceptedGear&&companionId){
          if(recordGear){
            this.workflows.recordChatGear(chat,companionId,acceptedGear.id,{remember:true});
          }else this.workflows?.rememberWorkbenchGear?.(chat.project_id,companionId,acceptedGear.id);
          replyAuthor.gearName=acceptedGear.name;
          run.gearId=acceptedGear.id;
        }
        const reply=makeAssistant();
        metadata.receipt?.({id:run.id,user,assistant:reply},{companionId});
        return reply;
      });
      if(gear&&companionId&&!desk&&!metadata.dispatchStep&&!metadata.systemTurn&&!metadata.nativeRecovery)this.broadcast('workflows',{reason:'directGear'});
      pendingUser=false;
      if(metadata.nativeRecovery)assistant.details.nativeRecovery={messageId:metadata.nativeRecovery.messageId,action:metadata.nativeRecovery.action};
      assistant.details.context={...session?this.context(chatId,{includePromptCache:false}):emptyContext(chat.provider),binding,fingerprint};
      if(knowledge.folders.length||priorKnowledge?.fingerprint)
        assistant.details.knowledge={fingerprint:this.store.knowledge.fingerprint(knowledge.folders,knowledgeSave),folders:knowledge.folders.map(({scope,name,path})=>({scope,name,path}))};
      const memoryDetails=()=>({epoch:recall.epoch,ids:recall.items.map(row=>row.id),omitted:recall.omitted,candidates:[],saved:[],sources:[],browsed:(recall.index||[]).map(({id,title,kind})=>({id,title,kind})),reads:[],notifiedChanges:memoryChanges.notified,capture:captureEnabled,projectId:memoryProjectId,instructionProjectId:instructionState.instructionProjectId,preferencesRevision:instructionState.preferencesRevision,projectRevision:instructionState.projectRevision,instructionsFingerprint:metadata.bare?'':instructionState.fingerprint,globalActive:metadata.bare?false:instructionState.globalActive,projectActive:metadata.bare?false:instructionState.projectActive,customUserName:deliveredUserName});
      assistant.details.memory=memoryDetails();
      run.message=assistant;run.patch=new LivePatch(assistant);run.promptCacheSessionId=session?.native_id;
      if(chat.title==='新对话')this.store.updateChat(chatId,{title:text.replace(/\s+/g,' ').slice(0,36)});
      this.broadcast('message',this.packet(chatId));
      this.broadcast('refresh',{chatId,...metadata.editId?{truncated:true}:{}});
      let nativeId=session?.native_id,unsavedSession=false;
      const freshPrompt=chat.provider==='deepseek'&&session?async()=>{
        // The adapter calls this only after a failed restore, before sending model input.
        this.store.clearSession(chatId,chat.provider);
        session=null;
        nativeId=undefined;
        run.promptCacheSessionId=undefined;
        await assemble(assistant.id);
        assistant.details.notices=contextNotices();
        assistant.details.memory=memoryDetails();
        if(!knowledge.folders.length)delete assistant.details.knowledge;
        if(fresh)assistant.details.contextPack=contextPackDetails();
        return prompt;
      }:undefined;
      // A push carries what changed since the last one (live-patch.mjs), so it stays small however
      // long the reply grows. Pushes are still coalesced to about 2 MB/s, at most a second apart, in
      // case one is large; approvals and phase changes go out at once.
      let pushTimer=null,pushSize=0;
      const pushNow=()=>{
        clearTimeout(pushTimer);pushTimer=null;
        const patch=run.patch.next(),reply=patch?{patch}:{message:assistant};
        pushSize=this.broadcast('message',{chatId,runId:run.id,...reply,run:this.state(chatId),context:this.context(chatId)})||0;
      };
      const push=urgent=>{
        if(urgent)return pushNow();
        if(pushTimer)return;
        pushTimer=setTimeout(pushNow,Math.min(1000,Math.max(40,pushSize/2048)));pushTimer.unref?.();
      };
      // Saving rewrites the whole reply with its process log, so a turn saved on every token kept the
      // server too busy to answer anyone. Saves wait up to a second; the end of the turn saves at once.
      let saveTimer=null;
      const saveNow=()=>{clearTimeout(saveTimer);saveTimer=null;this.store.saveMessage(assistant);};
      const save=urgent=>{
        if(urgent)return saveNow();
        if(!saveTimer){saveTimer=setTimeout(saveNow,1000);saveTimer.unref?.();}
      };
      // A model can quote an argument before calling the tool. Keep its text and
      // activity in memory until the write arguments for this turn are known.
      const computerReply=capturedMcp.length?{content:'',writes:new Set(),activity:[],subagents:[],notices:[],diagnostics:[]}:null;
      const computerWritePattern=()=>computerReply?.writes.size?new RegExp([...computerReply.writes]
        .sort((a,b)=>b.length-a.length).map(value=>RegExp.escape(value)).join('|'),'gu'):null;
      const withoutComputerWrites=(value,pattern)=>pattern?value.replace(pattern,'[电脑操作文字已隐藏]'):value;
      const publishComputerReply=()=>{
        if(!computerReply)return;
        const pattern=computerWritePattern();
        const clean=value=>{
          if(!pattern)return value;
          if(typeof value==='string')return withoutComputerWrites(value,pattern);
          if(Array.isArray(value))return value.map(clean);
          if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,clean(item)]));
          return value;
        };
        const cleanRow=row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,
          ['id','kind','status','nativeType','server','phase','scope','parentId','turnId','source'].includes(key)?value:clean(value)]));
        assistant.content=clean(computerReply.content);
        if(computerReply.finalAnswer!==undefined)assistant.details.finalAnswer=clean(computerReply.finalAnswer);
        if(creation){
          // Use only redacted text. If writes were captured, discard the protocol
          // too, since JSON escapes can encode write text that the raw filter misses.
          rawThemeReply=pattern?'':assistant.content;
          rawThemeFinal=computerReply.finalAnswer===undefined?undefined:pattern?'':assistant.details.finalAnswer;
          assistant.content=themeText(rawThemeReply);
          if(rawThemeFinal!==undefined)assistant.details.finalAnswer=themeText(rawThemeFinal);
        }
        assistant.details.activity=creation&&pattern?[]:computerReply.activity.map(cleanRow);
        assistant.details.subagents=computerReply.subagents.map(cleanRow);
        assistant.details.notices.push(...computerReply.notices.map(clean));
        if(computerReply.diagnostics.length)assistant.details.diagnostics=computerReply.diagnostics.map(cleanRow);
        computerReply.content='';computerReply.finalAnswer=undefined;
        computerReply.activity.length=0;computerReply.subagents.length=0;
        computerReply.notices.length=0;computerReply.diagnostics.length=0;
      };
      const emit=e=>{
        if(run.ended||this.active.get(chatId)!==run)return;
        if(chat.provider==='codex'&&['rate-limits','account-changed'].includes(e.type)){
          this.registry.observeCodexUsage?.(runtime,e,snapshot?.fingerprint);return;
        }
        if(e.type==='input-consumed'){
          const input=run.inputs.get(e.id);if(!input)return;
          input.status='complete';input.details.guidance.state='delivered';input.details.liveRevision++;run.cursor=input.id;this.store.saveMessage(input);
          this.broadcast('message',{...this.live(chatId),message:input});return;
        }
        assistant.details.liveRevision++;
        run.lastEventAt=Math.max(run.lastEventAt,e.type==='subagent'?(e.updatedAt??Date.now()):Date.now());
        run.stalled=Date.now()-run.lastEventAt>3*60*1000;
        if(!computerReply&&creation&&['delta','replace','final-answer'].includes(e.type)){
          if(e.type==='delta')rawThemeReply+=e.text||'';
          if(e.type==='replace')rawThemeReply=e.text||'';
          if(e.type==='final-answer')rawThemeFinal=e.text||'';
          assistant.content=themeText(rawThemeReply);
          if(rawThemeFinal!==undefined)assistant.details.finalAnswer=themeText(rawThemeFinal);
          run.patch.replaced();
        }else if(computerReply&&['delta','replace','final-answer'].includes(e.type)){
          if(e.type==='delta')computerReply.content+=e.text||'';
          if(e.type==='replace')computerReply.content=e.text||'';
          if(e.type==='final-answer')computerReply.finalAnswer=e.text||'';
        }else{
          if(e.type==='delta')assistant.content+=e.text||'';
          if(e.type==='replace'){assistant.content=e.text||'';run.patch.replaced();}
          if(e.type==='final-answer')assistant.details.finalAnswer=e.text||'';
        }
        // agy names its conversation on every step; only a new one is worth saving at once.
        const newSession=e.type==='session'&&nativeId!==e.id;
        if(e.type==='session'){
          if(newSession)assistant.details.context={...emptyContext(chat.provider),provider:chat.provider,binding,fingerprint};
          nativeId=e.id;unsavedSession=!!e.ephemeral;assistant.details.sessionId=e.id;if(e.model)assistant.details.model=e.model;
        }
        if(e.type==='usage')assistant.details.usage=e.usage;
        if(e.type==='context'){
          assistant.details.context={...e.context,sessionId:nativeId,provider:chat.provider,binding,fingerprint};
          if(e.context?.status==='compacting')assistant.details.compacted=true;
        }
        if(e.type==='tool'){
          if(run.turnMcp?.confirmIdentity&&!isRedactedMcpServer(e.server))
            e={type:'tool',id:e.id,status:e.status,scope:e.scope};
          const previous=assistant.details.tools.find(t=>t.id===e.id);
          if(isRedactedMcpServer(e.server)||isRedactedMcpServer(previous?.server)){
            e=redactedMcpTool({...e,server:isRedactedMcpServer(e.server)?e.server:previous.server});
            if(previous)for(const key of Object.keys(previous))if(!Object.hasOwn(e,key))delete previous[key];
          }
          const event=JSON.parse(redact(JSON.stringify(e)));delete event.type;
          const old=assistant.details.tools.find(t=>t.id===event.id);
          if(old?.status==='denied'&&event.status==='error')event.status='denied';
          old?Object.assign(old,event):assistant.details.tools.push(event);
          mergeActivity(assistant.details.activity,e);
          if(computerReply)mergeActivity(computerReply.activity,e);
          run.patch.touch('tools',event.id);run.patch.touch('activity',e.id);
        }
        if(e.type==='activity'&&!(creation&&e.item?.kind==='text')){
          if(computerReply){
            if(e.item?.kind!=='thinking')mergeActivity(computerReply.activity,e);
          }else{
            mergeActivity(assistant.details.activity,e);run.patch.touch('activity',e.item?.id);
          }
        }
        if(e.type==='subagent')mergeSubagent(computerReply?.subagents??assistant.details.subagents,e);
        if(e.type==='notice')(computerReply?.notices??assistant.details.notices).push(redact(e.text).slice(0,5000));
        if(e.type==='connection-retry'){
          if(e.active)assistant.details.connectionRetry=true;
          else delete assistant.details.connectionRetry;
        }
        if(e.type==='diagnostic'){
          const {type,...entry}=JSON.parse(redact(JSON.stringify(e)));
          const diagnostics={...entry,at:new Date().toISOString()};
          if(computerReply){
            computerReply.diagnostics.push(diagnostics);
            if(computerReply.diagnostics.length>40)computerReply.diagnostics.shift();
          }else assistant.details.diagnostics=[...(assistant.details.diagnostics||[]),diagnostics].slice(-40);
        }
        if(e.type==='goal'){run.goal=e.goal;assistant.details.goal=e.goal;}
        if(e.type==='phase'&&['answering','background'].includes(e.phase))run.phase=e.phase;
        if(e.type==='approval'){
          const request=e.request;
          if(run.approvals.has(request.id))return;
          run.approvals.set(request.id,request);
          if(request.kind==='question'&&!metadata.desk)this.onQuestion?.({chatId,request});
          if(metadata.fallbackAnswered&&request.unattendedFallback){
            // The adapter has explicitly handed off the human prompt to an unattended host.
            const decision=request.kind==='question'?'skip':'decline';
            void this.answer(chatId,request.id,{decision},request).then(answered=>{
              if(answered)metadata.fallbackAnswered(request);
            }).catch(()=>{});
          }
        }
        if(e.type==='approval-resolved')run.approvals.delete(e.id);
        const urgent=['approval','approval-resolved','phase','goal','connection-retry'].includes(e.type);
        save(urgent||newSession);push(urgent);
      };
      let polling=null,watching=true;
      const pollSubagents=()=>{
        if(run.turnMcp?.computer||chat.provider!=='antigravity'||!nativeId||polling||!watching)return polling;
        polling=this.subagentReader.snapshot(nativeId,{since:Date.parse(run.started)}).then(rows=>{
          for(const row of rows){
            const old=assistant.details.subagents.find(item=>item.id===row.id);
            if(!old||Object.entries(row).some(([key,value])=>old[key]!==value))emit({type:'subagent',...row});
          }
        }).catch(()=>{}).finally(()=>{polling=null;});
        return polling;
      };
      const subagentTimer=chat.provider==='antigravity'?setInterval(pollSubagents,2000):null;
      subagentTimer?.unref?.();
      const fitHandoff=chat.provider==='ollama'&&fresh?ollamaLimits=>{
        if(!ollamaLimits.historyTool&&toolInstructions) preamble=preamble.replace(toolInstructions,'');
        buildPrompt(assembledMessages,ollamaLimits);
        assistant.details.notices=contextNotices(ollamaLimits);
        assistant.details.contextPack=contextPackDetails();
        return prompt;
      }:undefined;
      // Stall watchdog: surface long silences WITHOUT killing anything. A single
      // long step must never be mistaken for a dead process — the UI warns and
      // the user decides; the only kill paths are the stop button and the tool's
      // own limits. Any event (text, tool, step, usage…) counts as activity.
      const STALL_WARN_MS=3*60*1000;
      const watchdog=setInterval(()=>{
        if(!this.active.has(chatId)) return clearInterval(watchdog);
        const stalled=Date.now()-run.lastEventAt>STALL_WARN_MS;
        if(stalled!==run.stalled){run.stalled=stalled;pushNow();}
      },15000);
      watchdog.unref?.();
      // The last check is before invoking the adapter. After that point it may have sent
      // work to the vendor, so a runtime change never replays the request.
      run.done=Promise.resolve().then(async()=>{
        let authorizedModel,claudeCompatibilityCheck;
        run.controller.signal.throwIfAborted();
        if(runtimeChanged()){
          try{
            const prepared=await prepareLaunch();
            if(sessionFingerprint(prepared.runtime,chat,options)+deskSuffix!==fingerprint)
              throw new Error('连接配置和会话不再匹配，请检查连接设置后重试');
            acceptRuntime(prepared);
          }catch(error){if(capturedMcp.length)throw computerAuthorizationError('运行时已变更');error.beforeLaunch=true;throw error;}
        }
        run.controller.signal.throwIfAborted();
        if(capturedMcp.length){
          const support=this.computerRuntimeSupport(chat.provider,{nativeAcp,version:runtimeVersion,
            runtimeId:snapshot?.fingerprint??this.registry.identity?.(chat.provider)},options,steerCompanionId);
          if(!support.supported)throw computerAuthorizationError(support.reason);
          const modelId=await this.computerModel(chat,options).catch(()=>{throw computerAuthorizationError('无法确认当前模型');});
          authorizedModel=modelId;
          if(runtimeChanged())throw computerAuthorizationError('运行时已变更');
          run.controller.signal.throwIfAborted();
          const binding=this.computerBinding(chat,steerCompanionId,partner,snapshot?.fingerprint,modelId,options,support.compatibility);
          if(support.checkKey)claudeCompatibilityCheck=this.claudeComputerCheck(support.checkKey);
          run.turnMcp=await this.turnMcp.open({chatId,binding,capability:this.computerCapability(chat.provider),runId:run.id,signal:run.controller.signal,
            runtimeCurrent:computerAcp?.hostActions?()=>this.registry.identity(chat.provider)===binding.runtimeId:undefined,
            requireNativeIdentity:true,recordWriteText:text=>{
              computerReply.writes.add(text);
              computerReply.writes.add(text.replace(/\r\n?/g,'\n'));
            },requestApproval:(params,signal,timeoutMs,detail)=>this.requestComputerApproval(run,emit,params,signal,timeoutMs,detail),stop:()=>this.stop(chatId)},capturedMcp)
            .catch(()=>{throw computerAuthorizationError('无法启动轮次工具');});
          if(!run.turnMcp||runtimeChanged()){
            run.turnMcp?.close('revoke');
            throw computerAuthorizationError('窗口、模型、权限模式或运行时已变更');
          }
          if(run.turnMcp.computer)assistant.details.computerOperation=true;
        }
        const launchedPrompt=run.turnMcp?.instructions?run.turnMcp.instructions+'\n\n'+prompt:prompt;
        return implementation({provider:chat.provider,runtime:knowledgeRuntime(),runtimeVersion,nativeAcp,antigravitySettingsFile:this.workflows?.antigravitySettingsFile,knowledgeDirs,roomDirs,options,session:session?.native_id,threadName:'StarPort · '+this.store.chat(chatId).title.replace(/\s+/g,' ').trim().slice(0,200),ephemeral:oneOffDesk,freshPrompt,fitHandoff,initialContext:assistant.details.context,prompt:launchedPrompt,toolInstructions,contextTools,contextMcp:run.contextBridge?.mcp,turnMcp:run.turnMcp,capability:run.turnMcp?.computer?this.computerCapability(chat.provider):undefined,authorizedModel,claudeCompatibilityCheck,requireCompanionTools:!!metadata.requireCompanionTools,contextEnv:noContextTools?{STARPORT_CONTEXT_URL:'',STARPORT_CONTEXT_TOKEN:''}:run.contextBridge?.env||{},images:this.attachments?.images(modelAttachments)||[],goalObjective:text.trim(),cwd:chat.workspace,unattended:!!metadata.desk,
        deepseekModel,signal:run.controller.signal,emit,setControl:control=>{run.control=control;if(run.controller.signal.aborted)Promise.resolve(control.stop?.()).catch(()=>{});this.broadcast('message',this.packet(chatId));}});
      })
        .then(async()=>{
          run.finalizing=true;
          publishComputerReply();
          assistant.status=run.controller.signal.aborted?'interrupted':'complete';
          if(completedReply(assistant)){
            if(chat.provider==='ollama'&&snapshot)await this.registry.snapshot(chat.provider,undefined,{allowUnreachable:true}).catch(()=>{});
            this.registry.record(chat.provider,true,'',snapshot?.fingerprint);
          }
        }).catch(error=>{
          if(!run.finalizing)publishComputerReply();
          run.finalizing=true;
          assistant.status=error.canceled||run.controller.signal.aborted?'interrupted':'error';
          assistant.details.error=redact((snapshot&&assistant.status==='error'?providerVersion+' · '+(nativeId?'执行':'启动或会话初始化')+' · ':'')+withoutComputerWrites(String(error.message),computerWritePattern())).slice(0,8000);
          // Explicitly paused native goals retain their identity and accumulated budget.
          if(assistant.status==='interrupted' && nativeId && chat.provider==='codex' && assistant.details.goal?.status==='paused')
            this.store.saveSession(chatId,chat.provider,nativeId,assistant.id,fingerprint);
          else if(chat.provider==='codex' && error.codexWriterConflict && session) {
            assistant.details.nativeConflict={kind:'active-writer',delivery:'not-delivered',nativeId:session.native_id,cursor:session.cursor,fingerprint:session.fingerprint,userId:user.id,companionId,workId:run.workId,recoverable:!metadata.desk,disableContextTools:!!noContextTools};
            this.store.saveSession(chatId,chat.provider,session.native_id,session.cursor,session.fingerprint);
          }
          else if(chat.provider==='antigravity' && error.antigravityStartupFailure && session) {
            // No native events or tools were run. Keep the old cursor so the
            // next request can resume without replaying the native history.
            this.store.saveSession(chatId,chat.provider,session.native_id,session.cursor,session.fingerprint);
          }
          else if(!error.beforeLaunch) this.store.clearSession(chatId,chat.provider);
          if(assistant.status==='error'&&!assistant.details.nativeConflict&&!error.beforeLaunch)this.registry.record(chat.provider,false,assistant.details.error,snapshot?.fingerprint);
        }).finally(async()=>{
          run.turnMcp?.close(assistant.status==='complete'?undefined:'revoke');
          computerReply?.writes.clear();
          await run.inputChain.catch(()=>{});
          // The native input can finish before its queued draft is erased or held.
          if(run.queueSteers)await Promise.all(run.queueSteers);
          clearInterval(watchdog);clearInterval(subagentTimer);
          if(polling)await polling;
          await pollSubagents();watching=false;
          run.ended=true;clearTimeout(pushTimer);clearTimeout(saveTimer);assistant.details.liveRevision++;
          // Calls this turn handed out and never collected would keep working for nobody.
          try{await contextTools?.close();}catch{}
          if(run.controller.signal.aborted){
            assistant.status='interrupted';
            if(chat.provider==='deepseek')this.store.clearSession(chatId,chat.provider);
          }
      if(creation)finishTheme(assistant,user.id,run.id,rawThemeReply,rawThemeFinal);
      assistant.details.endedAt=Date.now();
      settleActivity(assistant.details,assistant.status);run.approvals.clear();
          settleSubagents(assistant.details.subagents,assistant.status,assistant.details.endedAt);
          if(!canPropose)stripMemoryProposals(assistant);
          else if(assistant.status==='complete'){
            try{
              const candidates=this.store.memory.capture(memoryChat,assistant,metadata.desk?memoryUsers():receivedUsers(),recordSavedMemory,{observedRevision:contextTools?.observedRevision});
              assistant.details.memory.candidates=[...new Set([...assistant.details.memory.candidates,...candidates])];
            }
            catch{assistant.details.notices.push('候选记忆暂未保存，可以稍后手动添加。');}
          }
          for(const input of run.inputs.values())if(input.status==='pending'){
            input.status=assistant.status==='interrupted'?'interrupted':'error';input.details.guidance.state='not-delivered';input.details.liveRevision++;
            input.details.error='任务已结束，这条追加消息尚未交给原工具；请确认后重新发送。';this.store.saveMessage(input);
            this.broadcast('message',{...this.live(chatId),message:input});
          }
          // An ephemeral session is gone once its process ends; a later turn starts afresh.
          if(assistant.status==='complete'&&nativeId&&computerAcp?.freshSession)this.store.clearSession(chatId,chat.provider);
          if(assistant.status==='complete'&&nativeId&&!unsavedSession){
            if(run.cursor){const input=this.store.messageById(chatId,run.cursor);if(input){input.details.context=assistant.details.context;input.details.sessionId=nativeId;this.store.saveMessage(input);}}
            this.store.saveSession(chatId,chat.provider,nativeId,run.cursor||assistant.id,fingerprint);
            if(windowGrant&&typeof windowGrant==='object')this.#dshWindowSessions.set(windowGrant,nativeId);
          }
          const hasReply=completedReply(assistant);
          let rosterChanged=false;
          const save=()=>{
            const activate=hasReply&&directConversation&&(chat.world_visible===0?this.store.activateWorkbenchCompanion:this.store.activateWorldCompanion);
            if(activate){
              try{
                rosterChanged=withTx(this.store.db,()=>{
                  this.store.saveMessage(assistant);
                  return activate({provider:chat.provider,companionId:worldCompanionId});
                });
                return;
              }catch(error){console.warn('World companion activation:',redact(error.message));}
            }
            this.store.saveMessage(assistant);
          };
          const roomCompletion=companionId&&!chat.options?.desk&&!metadata.desk&&!metadata.background&&!metadata.dispatchStep&&
            assistant.status==='complete';
          const settlement=roomCompletion&&hasReply
            ?this.intimacy?.coworkSettlement({companionId,workId:run.workId,runId:run.id,chatId,delta:8}):null;
          let bondUpdate;
          if(settlement){
            assistant.details.bondSettlement=settlement;
            bondUpdate=this.intimacy.saveCompletion(save,[settlement],settlement.dedupeKey);
          }else save();
          if(rosterChanged)this.broadcast('workflows',{reason:'workbench'});
          await run.contextBridge?.close();
          releaseRun();
          if(assistant.status!=='complete')this.store.queue.hold(chatId,assistant.status==='interrupted'?'当前任务已停止':'当前任务已失败');
          // Send the saved, settled state directly. Completion must not wait for
          // provider discovery, full history recovery or an optional refresh hint.
          // The reply goes with its settled process log, which the page already shows.
          const settled=this.live(chatId);
          [settled.message]=this.decoratePromptCache(chatId,[assistant]);
          settled.runId=run.id;
          if(roomCompletion&&chat.world_visible!==0)settled.roomCompletion={chatId,runId:run.id,companionId,bondUpdate};
          this.broadcast('message',settled);this.broadcast('refresh',{chatId});
          if(!metadata.desk&&!metadata.dispatchStep&&!metadata.background&&!metadata.systemTurn&&!this.closing)
            try{this.onFinished?.({chatId,completionId:run.id,status:assistant.status,
              text:assistant.status==='error'?assistant.details.error:assistant.details.finalAnswer||assistant.content});}catch{}
          if(assistant.status==='complete'&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});
        });
      const result={id:run.id,user,assistant};Object.defineProperty(result,'done',{value:run.done});
      return result;
    } catch(error) {
      try{await run.contextBridge?.close();}
      finally{releaseRun();this.broadcast('message',this.packet(chatId));}
      throw error;
    }
    finally{ready.resolve();}
  }
  async messages(chatId){
    return this.prepareMessages(chatId,this.store.messages(chatId,{trace:streaming}));
  }
  async prepareMessages(chatId,messages,{nextCreated}={}){
    for(let index=0;index<messages.length;index++){
      const message=messages[index];
      if(this.activityHistory&&!this.active.has(chatId)&&['codex','claude','antigravity'].includes(message.provider)&&message.role==='assistant'&&message.details.sessionId&&
        !message.details.activity?.length&&!message.details.computerOperation&&!message.details.tools?.some(item=>isRedactedMcpServer(item.server))){
        try{
          const source=await this.activityHistory.read(message.provider,message.details.sessionId),activity=recoverActivity(message,source);
          // Saved with its tool list in full, not the outline it was read with.
          if(activity){this.store.attachTrace(message);message.details.activity=activity;message.details.activityRecovered=true;this.store.saveMessage(message);}
        }catch{}
      }
      if(message.provider!=='antigravity'||message.role!=='assistant'||!message.details.sessionId||message.details.subagents!==undefined)continue;
      if(this.active.has(chatId))continue;
      const until=message.details.endedAt??Date.parse(messages[index+1]?.created??nextCreated??new Date().toISOString());
      try{
        const rows=await this.subagentReader.snapshot(message.details.sessionId,{since:Date.parse(message.created),until});
        if(!rows.length)continue;
        // An old run has ended. Never count an unconfirmed child as successful.
        settleSubagents(rows,message.status,Math.max(...rows.map(row=>row.updatedAt)));
        message.details.subagents=rows;this.store.saveMessage(message);
      }catch{}
    }
    return this.decoratePromptCache(chatId,messages);
  }
  async stop(chatId){
    let holdError;
    try{this.store.queue.hold(chatId,'当前任务已停止');}
    catch(error){holdError=error;}
    const run=this.active.get(chatId);
    try{
      run?.controller.abort();
      try{if(!holdError)this.broadcast('message',this.packet(chatId));}
      finally{await run?.control?.stop?.();}
    }finally{if(holdError)throw holdError;}
  }
  // A conversation is busy while its own model works, a queued item is being dispatched, or a workflow/collaboration holds it.
  waiting(chatId){return this.active.has(chatId)||this.dispatching.has(chatId)||!!this.workflows?.busy(chatId);}
  resolveQueueTarget(chatId,data,{allowEmpty=false,existingRow=null,refreshSeats=false}={}){
    if(!data||typeof data!=='object')return allowEmpty?null:{collab:null,workflow:null};
    const hasMountId=typeof data.collab?.mountId==='string'&&data.collab.mountId;
    const hasCollab=hasMountId||typeof data.collab?.collabId==='string'&&data.collab.collabId;
    const hasWorkflow=data.workflow&&typeof data.workflow==='object'&&typeof data.workflow.mountId==='string'&&data.workflow.mountId;
    if(hasCollab&&hasWorkflow)throw new Error('不能同时指定协作架构和工作流');
    if(hasCollab){
      const records=this.workflows?.collaborationStore;
      if(!records)throw Object.assign(new Error('协作挂载不存在'),{status:404});
      const old=existingRow?.details?.collab;
      const mountId=old?.snapshot?.mountId||old?.mountId;
      const collabId=old?.collabId||records.mount(chatId,mountId)?.collabId;
      if(old&&!refreshSeats&&
        (hasMountId?(hasMountId===mountId||(!mountId&&records.mount(chatId,hasMountId)?.collabId===collabId)):
          data.collab.collabId===collabId)&&(!data.collab.collabId||data.collab.collabId===collabId))return null;
      const {mount}=records.checkedRunMount(chatId,data.collab);
      return {collab:{...hasMountId?{mountId:mount.id}:{},collabId:mount.collabId,
        ...data.collab.expectedConfig!==undefined?{expectedConfig:data.collab.expectedConfig}:{}},
        workflow:null,provider:null,options:null,companion:null};
    }
    if(hasWorkflow){
      const mount=this.workflows?.mount(data.workflow.mountId);
      if(!mount||mount.chatId!==chatId)throw Object.assign(new Error('工作流挂载不存在'),{status:404});
      const blockers=this.workflows.blockers(mount);
      if(blockers.length)throw Object.assign(new Error(blockers.join('；')),{status:409});
      return {collab:null,workflow:{mountId:mount.id,workflowId:mount.workflowId},provider:null,options:null,companion:null};
    }
    const targetKeys=['mode','collab','workflow','provider','options','companion'];
    if(allowEmpty&&!targetKeys.some(key=>Object.hasOwn(data,key)))return null;
    const chat=this.store.chat(chatId);if(!chat)throw Object.assign(new Error('对话不存在'),{status:404});
    const explicitProvider=typeof data.provider==='string'&&data.provider!=='';
    if(data.provider!=null&&data.provider!=='')requireRegisteredProvider(this.store,data.provider);
    const fallbackProvider=existingRow&&!existingRow.details?.collab&&!existingRow.details?.workflow?existingRow.provider:chat.provider;
    const targetProvider=explicitProvider?data.provider:fallbackProvider;
    requireRegisteredProvider(this.store,targetProvider);
    let options;
    if(Object.hasOwn(data,'options')){
      if(data.options===null)options=null;
      else{
        validateOptions(targetProvider,data.options);
        const base=chat.options?.[targetProvider]||this.preferences.all()[targetProvider]||{};
        options=validateOptions(targetProvider,{...base,...data.options});
      }
    }
    let companion;
    const boundId=!allowEmpty&&!explicitProvider&&!Object.hasOwn(data,'companion')&&this.store.setting('world.chatCompanions',{})?.[chatId];
    const retainTarget=existingRow?.provider===targetProvider&&!existingRow.details.collab&&!existingRow.details.workflow;
    if(boundId)data={...data,companion:{id:boundId}};
    else if(retainTarget&&!Object.hasOwn(data,'companion')&&Object.hasOwn(existingRow.details,'companion')){
      data={...data,companion:existingRow.details.companion};
    }
    if(Object.hasOwn(data,'companion')){
      if(data.companion===null)companion=null;
      else if(data.companion&&typeof data.companion==='object'&&!Array.isArray(data.companion)){
        const cid=typeof data.companion.id==='string'?data.companion.id.trim().slice(0,100):'';
        const eff=cid&&this.workflows?.effectiveCompanion?this.turnCompanion(chat,cid):null;
        if(options===undefined&&retainTarget)options=existingRow.details.options;
        const tuning=options||chat.options?.[targetProvider]||this.preferences.all()[targetProvider]||{};
        const name=eff?.name||(typeof data.companion.name==='string'?data.companion.name.trim().slice(0,80):'');
        if(eff?.provider===targetProvider && providerDefinition(targetProvider).fastMode && !Object.hasOwn(data.options??(retainTarget?existingRow.details.options:null)??{},'fastMode')){
          options={...tuning,fastMode:eff.options?.fastMode===true};
        }
        // Validate new selections as direct turns. The legacy queued snapshot exception
        // only applies when delivering an unchanged record from an older database.
        const gear=cid||data.companion.gearId?this.directGear({...chat,provider:targetProvider},
          {companionId:cid,gearId:data.companion.gearId,gearName:data.companion.gearName},tuning,eff)||matchingGear(eff,targetProvider,tuning,data.companion):null;
        companion=cid||name?{...(cid?{id:cid}:{}),...(name?{name}:{}),...(gear?{gearId:gear.id,gearName:gear.name}:{})}:null;
      }else throw new Error('伙伴参数无效');
    }
    if(data.runRef!=null){
      const ref=this.resolveRunRef?this.resolveRunRef(chatId,data.runRef):null;
      if(!ref)throw new Error('引用的运行无效');
    }
    return {collab:null,workflow:null,provider:explicitProvider?targetProvider:(allowEmpty?targetProvider:null),
      ...(options!==undefined?{options}:{}),...(companion!==undefined?{companion}:{}),
      ...(data.runRef!=null?{runRef:data.runRef}:{})};
  }
  writeQueuedTarget(chatId,target,write){
    const collab=target?.collab,records=this.workflows?.collaborationStore;
    if(!collab)return write(target);
    let materialized;
    const result=withTx(this.store.db,()=>{
      const {chat,mount}=records.checkedRunMount(chatId,collab);
      const prepared=mount.id?mount:records.prepareRunMount(mount);
      const snapshot=records.seatSnapshot(prepared,chat,chat.project_id,{strict:true});
      requireSelectedSeats(snapshot);
      const row=write({...target,collab:{...collab,snapshot}});
      if(!mount.id&&!['delivered','accepted'].includes(row.state)){
        records.writeMount(prepared);
        materialized=true;
      }
      return row;
    });
    if(materialized)this.workflows.broadcast('collaborations',chatId);
    return result;
  }
  enqueue(chatId,data,{offlineText=false}={}){
    const replay=this.store.queue.replay(chatId,data);
    if(replay)return {queued:replay,...replay.message?{user:replay.message}:{},...this.store.queue.snapshot(chatId)};
    const run=this.active.get(chatId);if(run&&!offlineText&&data.runId!=null&&data.runId!==run.id)throw Object.assign(new Error('当前任务已改变，请重新发送'),{status:409});
    const target=this.resolveQueueTarget(chatId,data);
    if(!target.collab&&!target.workflow){
      const chat=this.store.chat(chatId),provider=target.provider||chat.provider;
      const options=this.queuedProviderOptions(chat,{provider,details:target});
      requireSelectedModel(provider,options);
      // Keep the explicit model when an editor later changes only the text or attachments.
      if (!target.options) target.options = {model:options.model, effort:options.effort || '',
        ...(provider==='deepseek'?{provider:options.provider}:{})};
    }
    const attachments=this.checkAttachments(data.attachments).map(row=>this.attachments.metadata(row));
    if(!target.collab&&!target.workflow&&!data.replyTo&&!this.store.chat(chatId)?.options?.desk)
      requireThemeReference(describeTheme(data.text),attachments);
    const row=this.writeQueuedTarget(chatId,target,prepared=>this.store.queue.add(chatId,{text:data.text,clientId:data.clientId,replyTo:data.replyTo,...prepared,attachments,request:data}));
    if(row.state!=='accepted'){
      this.broadcast('message',this.packet(chatId));
      if(!run&&!this.waiting(chatId)&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});
    }
    return {queued:row,...row.message?{user:row.message}:{},...this.store.queue.snapshot(chatId)};
  }
  publishQueueAction(chatId,row){
    this.broadcast('message',{...this.packet(chatId),queueActionClientId:row.client_id});
  }
  moveQueued(chatId,data){
    const result=this.store.queue.move(chatId,data);
    if(result.queueVersion!==data.queueVersion)this.broadcast('message',this.packet(chatId));
    return result;
  }
  pauseQueue(chatId){
    const result=this.store.queue.pause(chatId);
    this.broadcast('message',this.packet(chatId));
    return result;
  }
  async resumeQueue(chatId){
    const {queue:[head]}=this.store.queue.resume(chatId);
    this.broadcast('message',this.packet(chatId));
    if(head&&!this.waiting(chatId)&&!this.closing){
      try{await this.dispatchQueue(chatId,null,null,{notify:false});}
      finally{if(!this.store.queue.get(chatId,head.id))this.publishQueueAction(chatId,head);}
    }
    return this.store.queue.snapshot(chatId);
  }
  editQueued(chatId,id,data){
    const existingRow=this.store.queue.get(chatId,id);
    const targetInput=data?.target&&typeof data.target==='object'?data.target:data;
    const target=this.resolveQueueTarget(chatId,targetInput,{allowEmpty:true,existingRow});
    const attachments=Object.hasOwn(data,'attachments')?this.checkAttachments(data.attachments).map(row=>this.attachments.metadata(row)):undefined;
    const text=data.text??existingRow?.content;
    const route=target??existingRow?.details;
    if(describeTheme(text)===''&&!route?.collab&&!route?.workflow&&!existingRow?.details?.replyTo&&!this.store.chat(chatId)?.options?.desk)
      requireThemeReference('',attachments??this.checkAttachments(existingRow?attachmentIds(existingRow):[]));
    const row=this.writeQueuedTarget(chatId,target,prepared=>this.store.queue.edit(chatId,id,data.revision,text,prepared,attachments));
    this.publishQueueAction(chatId,row);
    if(!this.waiting(chatId)&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});return this.store.queue.snapshot(chatId);
  }
  refreshQueuedSeats(chatId,id,{revision,expectedConfig}={}){
    const row=this.store.queue.editable(chatId,id,revision);
    const collabId=row.details.collab?.collabId;
    if(!['held','queued'].includes(row.state)||!row.details.seatSnapshotInvalid||!collabId)
      throw Object.assign(new Error('这条消息无需重新选择席位'),{status:409});
    const input={collab:{collabId,expectedConfig}};
    const target=this.resolveQueueTarget(chatId,input,{allowEmpty:true,existingRow:row,refreshSeats:true});
    const updated=this.writeQueuedTarget(chatId,target,prepared=>this.store.queue.edit(chatId,id,revision,row.content,prepared));
    this.publishQueueAction(chatId,updated);
    return this.store.queue.snapshot(chatId);
  }
  beginQueuedEdit(chatId,id,data){this.store.queue.beginEdit(chatId,id,data.revision);this.broadcast('message',this.packet(chatId));return this.store.queue.snapshot(chatId);}
  cancelQueuedEdit(chatId,id,data){const row=this.store.queue.cancelEdit(chatId,id,data.revision);this.publishQueueAction(chatId,row);if(!this.waiting(chatId)&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});return this.store.queue.snapshot(chatId);}
  deleteQueued(chatId,id,data){const row=this.store.queue.editable(chatId,id,data.revision);this.store.queue.erase(row);this.publishQueueAction(chatId,row);if(!this.waiting(chatId)&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});return this.store.queue.snapshot(chatId);}
  queuedProviderOptions(chat,queued){
    const provider=queued.provider,current=chat.options?.[provider],options=queued.details?.options;
    if(!options&&(current||provider===chat.provider))return current;
    return validateOptions(provider,{...(current||this.preferences.all()[provider]),...options});
  }
  async dispatchQueue(chatId,id=null,revision=null,{notify=true}={}){
    if(this.closing||this.waiting(chatId)){if(id)throw Object.assign(new Error('请等待当前任务结束，或选择引导'),{status:409});return;}
    if(!id&&this.store.queue.isPaused(chatId))return;
    const queued=id?this.store.queue.editable(chatId,id,revision):this.store.queue.list(chatId)[0];if(!queued||!id&&queued.state!=='queued')return;
    if(queued.state==='editing')throw Object.assign(new Error('请先保存或取消修改'),{status:409});
    this.dispatching.add(chatId);
    let row,launchRun;
    try{
      row=this.store.queue.change(queued,'dispatching',{...queued.details,error:undefined,seatSnapshotInvalid:undefined});
      // A draft queued in collaboration or workflow mode keeps its seat and runs in that architecture.
      if(row.details?.collab)return await this.dispatchCollab(chatId,row);
      if(row.details?.workflow)return await this.dispatchWorkflow(chatId,row);
      const chat=this.store.chat(chatId);if(!chat)throw Object.assign(new Error('对话不存在'),{status:404});
      const targetProvider=queued.provider;
      requireRegisteredProvider(this.store,targetProvider);
      const prevProvider=chat.provider,prevOptions=chat.options;
      const canBindCompanion=typeof this.store.setting==='function'&&typeof this.store.setSetting==='function';
      const prevCompanions=canBindCompanion?this.store.setting('world.chatCompanions',null):null;
      const prevCompanionId=prevCompanions&&typeof prevCompanions==='object'?prevCompanions[chatId]:undefined;
      if(chat.project_bound)this.workflows?.requireCompanion(queued.details?.companion?.id);
      const prepared=this.queuedProviderOptions(chat,queued);
      const leavePlaceholder=chat.options?.placeholderProvider===true;
      const nextOptions=!leavePlaceholder&&JSON.stringify(chat.options?.[targetProvider])===JSON.stringify(prepared)?chat.options:
        {...chat.options,[targetProvider]:prepared};
      if(leavePlaceholder)delete nextOptions.placeholderProvider;
      let chatSwitched=false,companionSwitched=false;
      if(targetProvider!==chat.provider||nextOptions!==chat.options){
        this.store.updateChat(chatId,{provider:targetProvider,options:nextOptions});
        chatSwitched=true;
      }
      const targetCompanionId=queued.details?.companion?.id||undefined;
      if((targetCompanionId||queued.details?.companion===null)&&canBindCompanion&&prevCompanionId!==targetCompanionId){
        const next={...(prevCompanions&&typeof prevCompanions==='object'?prevCompanions:{})};
        if(targetCompanionId)next[chatId]=targetCompanionId;else delete next[chatId];
        this.store.setSetting('world.chatCompanions',next);
        companionSwitched=true;
      }
      const broadcastTarget=()=>{
        if(chatSwitched||companionSwitched)this.broadcast('refresh',{chatId});
        if(companionSwitched)this.workflows?.broadcast?.('chat-companion',chatId);
      };
      this.broadcast('message',this.packet(chatId));
      broadcastTarget();
      try{
        const starting=this.start(chatId,row.content,attachmentIds(row),{queued:row,themeCommand:!chat.options?.desk,companionId:row.details.companion?.id??null,replyTo:row.details.replyTo,...(row.details.runRef!=null?{runRef:row.details.runRef}:{})});
        launchRun=this.active.get(chatId);
        return await starting;
      }catch(error){
        const remaining=this.store.queue.get(chatId,row.id);
        if(remaining){
          if(chatSwitched)this.store.updateChat(chatId,{provider:prevProvider,options:prevOptions});
          if(companionSwitched){
            const current={...(this.store.setting('world.chatCompanions',{})||{})};
            if(prevCompanionId===undefined)delete current[chatId];
            else current[chatId]=prevCompanionId;
            this.store.setSetting('world.chatCompanions',current);
          }
          broadcastTarget();
        }
        throw error;
      }
    }catch(error){
      // A rejected claim can mean a competing edit, delete or pause already changed the row.
      if(row){
        const remaining=this.store.queue.get(chatId,row.id);
        const stopped=launchRun?.controller.signal.aborted;
        this.store.memory.atomic(()=>{
          if(remaining)this.store.queue.change(remaining,'held',stopped?remaining.details:{
            ...remaining.details,error:redact(error.message),...(error.seatSnapshotInvalid?{seatSnapshotInvalid:true}:{})
          });
          this.store.queue.hold(chatId,stopped?'当前任务已停止':'上一条未发送成功');
        });
        this.broadcast('message',this.packet(chatId));
        if(remaining&&!stopped&&notify&&!id&&!this.closing)
          try{this.onFinished?.({chatId,completionId:'queue:'+queued.id+':'+queued.revision,status:'error',text:redact(error.message)});}catch{}
      }
      throw error;
    }finally{this.dispatching.delete(chatId);}
  }
  async dispatchCollab(chatId,row){
    const {mountId,collabId,snapshot}=row.details.collab;
    if(!snapshot&&mountId&&this.workflows?.collaborationStore?.mount(chatId,mountId)==null)
      throw Object.assign(new Error('协作架构已卸下，请重新添加后再发送。'),{status:409});
    requireSelectedSeats(snapshot);
    this.broadcast('message',this.packet(chatId));
    return this.workflows.runCollab(chatId,{text:row.content,attachments:attachmentIds(row),mountId,collabId,queued:row});
  }
  async dispatchWorkflow(chatId,row){
    const mountId=row.details.workflow.mountId,mount=this.workflows?.mount(mountId);
    if(!mount||mount.chatId!==chatId)
      throw Object.assign(new Error('工作流已卸下，请重新添加后再发送。'),{status:409});
    this.broadcast('message',this.packet(chatId));
    return this.workflows.runMount(mountId,{text:row.content,attachments:attachmentIds(row),queued:row});
  }
  queueSteerIssue(chat,run,queued){
    if(!chat?.options?.desk&&!queued.details?.replyTo&&describeTheme(queued.content)!==null)return '主题创作需要独立回合，消息仍在队列中';
    if(queued.details?.collab||queued.details?.workflow)return '这条排队消息属于协作架构或工作流，不能引导到当前任务';
    if(queued.provider!==run.provider)return '这条排队消息指定了其他工具，不能引导到当前任务';
    const boundaryIssue='这条排队消息的目标伙伴或权限与当前任务不同，不能引导';
    if(!chat)return boundaryIssue;
    const explicit=queued.details?.companion?.id;
    const bound=explicit||this.store.setting('world.chatCompanions',{})?.[chat.id];
    let effective;
    try{
      const target={...chat,provider:queued.provider,options:{...chat.options,[queued.provider]:this.queuedProviderOptions(chat,queued)}};
      effective=this.turnOptions(target,{queued},bound);
      const gear=this.directGear(target,{queued},effective.options,effective.partner);
      if(queued.details?.companion?.gearId&&gear?.id!==run.gearId)return boundaryIssue;
    }catch{return boundaryIssue;}
    const {options:qOpts,companionId}=effective;
    try{requireSelectedModel(queued.provider,qOpts);}catch(error){return error.message;}
    if((explicit&&explicit!==companionId)||(companionId??null)!==run.steerCompanionId)return boundaryIssue;
    const rOpts=run.options;
    if(qOpts.model!==rOpts.model||qOpts.effort!==rOpts.effort||!!qOpts.fastMode!==!!rOpts.fastMode||
      (run.provider==='deepseek'&&qOpts.provider!==rOpts.provider))return '这条排队消息切换了模型设置，不能引导到当前任务';
    if(['permissionMode','sandbox','mode','worktree'].some(key=>qOpts[key]!==rOpts[key]))return boundaryIssue;
    return null;
  }
  requireLocalInput(run,source){
    if(run?.turnMcp&&source!=='local')throw Object.assign(new Error('此轮审批和引导仅限本机'),{status:403});
  }
  async steerQueued(chatId,id,{revision,runId}={}, {source}={}){
    const run=this.active.get(chatId);
    this.requireLocalInput(run,source);
    if(!run||run.id!==runId||run.control?.inputMode!=='steer'||!this.inputReady(run))throw Object.assign(new Error('当前任务暂不支持引导，消息仍在队列中'),{status:409});
    const queued=this.store.queue.editable(chatId,id,revision);
    const checkTarget=()=>{
      const issue=this.queueSteerIssue(this.store.chat(chatId),run,queued);
      if(issue)throw Object.assign(new Error(issue),{status:409,code:'STEER_TARGET_CHANGED'});
    };
    checkTarget();
    if(queued.state==='editing')throw Object.assign(new Error('请先保存或取消修改'),{status:409});
    const row=this.store.queue.change(queued,'steering');this.broadcast('message',this.packet(chatId));
    const settled=Promise.withResolvers();
    (run.queueSteers??=new Set()).add(settled.promise);
    try{
      const result=await this.guidance(chatId,{text:row.content,runId,clientId:row.id+'-'+revision,replyTo:row.details.replyTo,attachments:attachmentIds(row)},checkTarget,{source});
      if(['not-delivered','unconfirmed'].includes(result.delivery))throw new Error(result.user?.details?.error||'未确认送达');
      result.user.details.queuedMessage={...queuedMessageReceipt(row),revised:true};
      result.user.details.liveRevision=(result.user.details.liveRevision||0)+1;this.store.saveMessage(result.user);
      this.store.queue.erase(row);this.publishQueueAction(chatId,row);
      // If the native turn finished during steering, continue the next waiting item.
      if(!this.active.has(chatId)&&this.store.lastAssistant(chatId)?.status==='complete'&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});
      return {user:result.user,...this.store.queue.snapshot(chatId)};
    }catch(error){
      const remaining=this.store.queue.get(chatId,id),targetChanged=error.code==='STEER_TARGET_CHANGED';
      this.store.memory.atomic(()=>{
        if(remaining)this.store.queue.change(remaining,targetChanged&&!this.store.queue.isPaused(chatId)?'queued':'held',{...remaining.details,error:redact(error.message)});
        if(!targetChanged)this.store.queue.hold(chatId,'引导未送达');
      });
      this.broadcast('message',this.packet(chatId));
      if(targetChanged&&!this.waiting(chatId)&&!this.closing)this.dispatchQueue(chatId).catch(()=>{});
      throw error;
    }finally{run.queueSteers.delete(settled.promise);settled.resolve();}
  }
  async answer(chatId,id,answer,fallbackRequest=null,{source}={}){
    const run=this.active.get(chatId);
    this.requireLocalInput(run,source);
    if((run?.turnMcp||answer.runId!=null)&&answer.runId!==run?.id)throw Object.assign(new Error('此批准请求已过期'),{status:409});
    const request=run?.approvals.get(String(id)),computerAnswer=run?.computerApprovals?.get(String(id));
    if(!request||!computerAnswer&&!run?.control?.answer)throw new Error('请求已失效');
    if(answer.decision==='skip'&&request?.kind!=='question')throw new Error('无效的审批选项');
    const promise=run.inputChain.catch(()=>{}).then(async()=>{
      if(this.active.get(chatId)!==run||run.approvals.get(String(id))!==request||run.controller.signal.aborted){
        if(fallbackRequest)return false;
        throw new Error('请求已失效');
      }
      if(fallbackRequest&&fallbackRequest!==request)return false;
      this.requireLocalInput(run,source);
      if(computerAnswer){
        if(!['accept','decline'].includes(answer.decision))throw new Error('无效的审批选项');
        if(run.computerApprovals.get(String(id))!==computerAnswer)throw new Error('请求已失效');
        computerAnswer(answer.decision);
      }else await run.control.answer(id,answer);
      if(run.approvals.get(String(id))===request){
        run.approvals.delete(String(id));
        this.broadcast('message',this.packet(chatId));
      }
      if(request?.kind==='question'&&['accept','skip'].includes(answer.decision)){
        const skipped=answer.decision==='skip';
        const text=skipped?'已跳过助手的问题。':(request.params.questions||[]).map(q=>q.question+'\n'+[].concat(answer.answers?.[q.id]||[]).join('、')).join('\n\n');
        const user=this.store.message(chatId,'user',run.provider,text,'complete',{workId:run.workId,companionId:run.companionId,nativeQuestionReply:{requestId:String(id),runId:run.id,...skipped?{skipped:true}:{}}});run.cursor=user.id;
        this.broadcast('message',{...this.live(chatId),message:user});
      }
      return true;
    });
    run.inputChain=promise;return promise;
  }
  skipQuestions(chatId,replyTo){
    const reply=validateReply(this.store,chatId,replyTo);
    if(!reply||this.store.lastAssistant(chatId)?.id!==reply.messageId)throw new Error('问题已失效，请重新打开对话');
    const message=this.active.get(chatId)?.message||this.store.messageById(chatId,reply.messageId);
    if(message.id!==reply.messageId)throw new Error('问题已失效，请重新打开对话');
    const skipped=new Set(message.details.skippedQuestions||[]);
    for(const id of reply.questions)skipped.add(id);
    if(skipped.size>64)throw new Error('跳过的问题过多');
    message.details.skippedQuestions=[...skipped];message.details.liveRevision=(message.details.liveRevision||0)+1;
    this.store.saveMessage(message);const snapshot=this.live(chatId);this.broadcast('message',this.packet(chatId));return snapshot;
  }
  // Attachments join the running task as they would a new message: images go to tools that take
  // them natively, and each attachment's description (path, file text) follows the text.
  async guidance(chatId,{text,runId,clientId,replyTo,attachments=[]}={},checkTarget,{source}={}){
    this.requireLocalInput(this.active.get(chatId),source);
    validateInput(text);
    if(typeof clientId!=='string'||!/^[-\w]{1,100}$/.test(clientId)||typeof runId!=='string')throw new Error('补充消息标识无效');
    const rows=this.checkAttachments(attachments),ids=rows.map(row=>row.id).join();
    const brief=!this.store.chat(chatId)?.options?.desk&&!replyTo?describeTheme(text):null;
    if(brief!==null){
      requireThemeReference(brief,rows);
      throw Object.assign(new Error('主题创作需要独立回合，消息仍在队列中'),{status:409});
    }
    const previous=this.store.guidanceReceipt(chatId,clientId),run=this.active.get(chatId),cached=run?.guidanceRequests.get(clientId);
    if(cached){if(cached.text!==text||cached.ids!==ids||run.id!==runId)throw new Error('补充消息标识已用于另一条消息');return cached.promise;}
    if(previous){if(previous.content!==text||(previous.details.attachments||[]).map(row=>row.id).join()!==ids||previous.details.guidance.runId!==runId)throw new Error('补充消息标识已用于另一条消息');return {user:previous,delivery:previous.details.guidance.state};}
    if(!run||run.id!==runId||!this.inputReady(run))throw Object.assign(new Error('当前任务暂不接收补充消息；输入已保留，请稍后再试。'),{status:409});
    requireSelectedModel(run.provider,run.options);
    if(run.guidanceRequests.size>=64)throw new Error('本次任务的追加消息已达上限，请等待任务完成。');
    const attachmentContext=rows.length?this.attachments.context(rows):'';
    const reply=validateReply(this.store,chatId,replyTo);
    const recordInput=()=>{
      const user=this.store.message(chatId,'user',run.provider,text,'pending',{liveRevision:0,workId:run.workId,companionId:run.companionId,guidance:{runId,clientId,state:'sending'},...(rows.length?{attachments:rows.map(row=>this.attachments.metadata(row)),attachmentContext}:{}),...(reply?{replyTo:reply}:{})});
      run.inputs.set(user.id,user);this.broadcast('message',{...this.live(chatId),message:user});
      return user;
    };
    // A queue item remains the sole record until its target is rechecked at delivery.
    let user=checkTarget?null:recordInput();
    const promise=run.inputChain.catch(()=>{}).then(async()=>{
      if(run.controller.signal.aborted||run.finalizing)throw Object.assign(new Error('当前任务已结束；输入已保留，请重新发送。'),{status:409});
      const attached=rows.length?await this.attachments.resolve(rows.map(row=>row.id)):[];
      this.requireLocalInput(run,source);
      checkTarget?.();
      user??=recordInput();
      const result=await run.control.steer(attachmentContext?text+'\n\n'+attachmentContext:text,{id:user.id,images:attached.length?this.attachments.images(attached):[]});
      if(user.status==='pending'){
        user.details.guidance.state=result?.delivery==='queued'?'queued':'accepted';
        if(user.details.guidance.state==='accepted'){user.status='complete';run.cursor=user.id;}
      }
      user.details.liveRevision++;this.store.saveMessage(user);this.broadcast('message',{...this.live(chatId),message:user});
      return {user,delivery:user.details.guidance.state};
    }).catch(error=>{
      if(!user)throw error;
      user.status='error';user.details.liveRevision++;user.details.guidance.state=/timeout|timed out|connection|disconnected|断开|超时/i.test(error.message)?'unconfirmed':'not-delivered';user.details.error=redact(error.message).slice(0,2000);this.store.saveMessage(user);
      this.broadcast('message',{...this.live(chatId),message:user});throw error;
    });
    run.inputChain=promise;run.guidanceRequests.set(clientId,{text,ids,promise});return promise;
  }
  async goal(chatId,action){const run=this.active.get(chatId);if(!run?.control?.goal)throw new Error('当前没有运行中的目标');await run.control.goal(action);}
  async close(){
    this.closing=true;
    const checks=[...this.#computerChecks.values()];
    this.#computerChecks.clear();
    for(const check of checks)check.controller.abort();
    const runs=[...this.active];
    await Promise.allSettled(runs.map(([id])=>this.stop(id)));
    await Promise.allSettled([...checks.map(check=>check.cleanup),...runs.map(async([,run])=>{await run.ready;await run.done;})]);
  }
}
