import {computerAuthorizationError,computerCapability,computerCliVersion,computerMode,computerModelMatches,computerVersionStatus} from '../computer-use/capabilities.mjs';
import {computerResultSummary,computerToolIdentity,exactComputerToolIdentity,isAuthorizedComputerTool,deferredToolName,isDeferredTool,redactNativeTool} from '../redacted-mcp.mjs';
import { requireSelectedModel } from '../run-model.mjs';
import { randomUUID } from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTurnMcp} from '../turn-mcp.mjs';
import { childEnvironment, exec, JsonRpc, redact } from '../process.mjs';
import { effortChoices } from '../effort.mjs';
import { nativeApprovals } from './native-approvals.mjs';
import { observeKimiTurn } from './kimi-status.mjs';
import { companionWaitFollowUp } from '../companion-limits.mjs';
import { contextSample } from '../context.mjs';
import { DENIED_FOLLOW_UP, DENIED_FOLLOW_UPS } from './cli.mjs';
import { temporaryAntigravityStartup } from './antigravity-startup.mjs';
import { transientAntigravityError } from './antigravity-events.mjs';

import { isCustomAcpProviderId } from '../provider-ids.mjs';
import {createAcpComputerHost,createAcpImageCheck,customAcpIdentity,customAcpViolation,customPolicyConflict,customSessionConflict} from './custom-acp-computer.mjs';

const args={grok:['agent','stdio'],kimi:['acp'],qwen:['--acp'],codebuddy:['--acp'],qoder:['--acp'],qodercn:['--acp'],mcode:['acp'],opencode:['acp'],copilot:['--acp','--stdio']};
const mcodeModelMeta='minimax-code/model';
const copilotEfforts=['low','medium','high','xhigh','max'];
const buddyEfforts=new Set(['minimal','low','medium','high','xhigh','max']);
const roles={model:['model'],effort:['thought_level','thinking_level','reasoning_effort','reasoningEffort','effort','thinking'],
  permission:['mode','permission_mode','permissionMode','approval_mode','approvalMode']};
const modeAliases={default:['default','normal','ask','standard','user'],auto:['auto'],plan:['plan'],
  acceptEdits:['acceptEdits','accept_edits','auto-edit'],'auto-edit':['auto-edit','acceptEdits','accept_edits'],
  dontAsk:['dontAsk','dont_ask','dont-ask'],yolo:['yolo','always-approve','bypassPermissions'],
  bypassPermissions:['bypassPermissions','bypass_permissions','always-approve','yolo']};

function aliases(provider,value){
  const native=computerCapability(provider)?.acp?.permissionAliases;
  if(native?.[value])return native[value];
  const standard=modeAliases[value]||[value];
  if(!Object.hasOwn(loginInstructions,provider)&&!isCustomAcpProviderId(provider))return standard;
  if(value==='default')return [...standard.filter(id=>id!=='ask'),'agent','build','interactive','code','ask'];
  if(value==='plan')return [...standard,'readonly','read-only'];
  return standard;
}

function configFor(state,role){
  const keys=roles[role];
  return Array.isArray(state.configOptions)?state.configOptions.find(config=>keys.includes(config.id)||keys.includes(config.category)):undefined;
}

function choices(config){
  return (config?.options||[]).flatMap(value=>Array.isArray(value.options)?choices(value):[value]);
}

function modelRows(state){
  const config=configFor(state,'model');
  return config?choices(config):state.models?.availableModels||[];
}

function currentModel(state){
  return configFor(state,'model')?.currentValue||state.models?.currentModelId;
}

function observedConfigValues(payload,role,excludeId){
  const keys=roles[role];
  return Array.isArray(payload?.configOptions)?payload.configOptions.filter(config=>(!excludeId||config?.id!==excludeId)&&
    (keys.includes(config?.id)||keys.includes(config?.category)))
    .map(config=>config.currentValue??null):[];
}
function observeModel(state,payload,required=false){
  if(!state.verifyModel)return;
  const configs=payload?.configOptions;
  const ids=[...observedConfigValues(payload,'model'),
    payload?.models?.currentModelId,payload?.currentModelId,payload?.modelId].filter(id=>id!==undefined);
  // Some clients still include a legacy model-effort ID next to separate
  // model and thinking selectors. Only accept an explicitly matched pair.
  if(state.hostActions&&configs&&ids.length>1){
    const model=configFor(payload,'model'),effort=configFor(payload,'effort');
    const combined=model?.currentValue+'-'+effort?.currentValue;
    if(model?.currentValue&&effort?.currentValue&&payload.models?.currentModelId===combined&&
      choices(model).some(row=>row.value===model.currentValue)&&!choices(model).some(row=>row.value===combined)&&
      choices(effort).some(row=>row.value===effort.currentValue))
      ids[observedConfigValues(payload,'model').length]=model.currentValue;
  }
  if(ids.length||required||configs!==undefined)
    state.observedModel=typeof ids[0]==='string'&&ids.every(id=>id===ids[0])?ids[0]:null;
}

function observeMode(state,payload,required=false){
  if(!state.verifyModel)return;
  const values=[...observedConfigValues(payload,'permission',state.excludeToolPolicy),payload?.modes?.currentModeId,
    payload?.currentModeId,payload?.modeId].filter(value=>value!==undefined);
  if(values.length||required){
    state.observedMode=typeof values[0]==='string'&&values.every(value=>value===values[0])?values[0]:null;
  }
}

function readToolPolicy(configOptions,policy){
  if(!policy||!Array.isArray(configOptions))return undefined;
  const rows=configOptions.filter(option=>option.id===policy.id);
  return rows.length===1&&policy.values.includes(rows[0].currentValue)?rows[0].currentValue:undefined;
}

const configObserver=Symbol('ACP configuration notification');
function applyConfigUpdate(state,update){
  if(update.sessionUpdate==='config_option_update'||Array.isArray(update.configOptions))state.configOptions=update.configOptions;
  if(update.sessionUpdate==='current_mode_update'||configFor(state,'permission'))state.reportedMode=true;
  // A legacy single-selector event can carry the other selector too. Honor
  // that evidence without clearing a value that was legitimately omitted.
  const requireModel=update.sessionUpdate!=='current_mode_update';
  const requireMode=update.sessionUpdate!=='current_model_update'||Array.isArray(update.configOptions);
  if(requireModel||state.hostActions)observeModel(state,update,requireModel);
  if(requireMode||state.hostActions)observeMode(state,update,requireMode);
  state[configObserver]?.();
}

async function configureCustomComputer(rpc,state,options){
  // Legacy selectors can acknowledge with {} and report the actual change in
  // session/update, before or just after the response. Never assume success.
  async function select(role,value,confirmed){
    if(!value||confirmed())return;
    const changed=Promise.withResolvers();
    let timer;
    state[configObserver]=()=>{if(confirmed())changed.resolve();};
    try{
      await setConfig(rpc,state,role,value);
      if(!confirmed()){
        timer=setTimeout(changed.resolve,650);
        await changed.promise;
      }
    }finally{clearTimeout(timer);delete state[configObserver];}
  }
  // No change to native defaults unless the user actually selected a value.
  await select('model',options.model,()=>options.model===state.observedModel);
  if(options.effort)await setConfig(rpc,state,'effort',options.effort);
  await select('permission',options.permissionMode,()=>aliases(state.provider,options.permissionMode).includes(state.observedMode));
}

function customSelection(init,state,options){
  const model=state.observedModel,mode=state.observedMode;
  const profile=computerCapability(state.provider).acp;
  const allowed=profile.permissionAliases[computerMode(state.provider,{...options,computerNativeMode:mode})];
  if(!allowed?.includes(mode))return {problem:'customMode'};
  if(typeof model!=='string'||!model||model.trim()!==model||model.length>500||/[\p{Cc}\p{Cf}]/u.test(model)||options.model&&options.model!==model)
    return {problem:'customModel'};
  const rows=[...state.models?.availableModels??[],...modelRows(state)]
    .filter(row=>(row.modelId??row.value)===model);
  const inputs=rows.map(row=>row._meta?.inputModalities).filter(Array.isArray);
  const images=init.agentCapabilities?.promptCapabilities?.image===true;
  const visual=images&&inputs.length>0&&inputs.every(list=>list.includes('image'));
  return customAcpIdentity(init,state,{model,mode,visual,canTestImage:images&&!inputs.length});
}

function observeCustomReply(state,reply){
  if(reply?.configOptions!==undefined)state.configOptions=reply.configOptions;
  observeModel(state,reply);
  observeMode(state,reply,reply?.configOptions!==undefined);
}

export async function computerAcpSelection(provider,runtime,version,capability,options={},signal,imageIdentity){
  const {model:selectedModel,permissionMode}=options;
  const cwd=await mkdtemp(join(tmpdir(),'starport-acp-selection-'));
  const profile=capability.acp;
  const host=profile.hostActions===true;
  let rpc,init,sessionId;
  const abort=()=>rpc?.finish(new Error('连接检查已停止'));
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();
    let violation=false,imageCheck,checkingState;
    rpc=acpConnection(provider,runtime,cwd,{onRequest:request=>{
      if(host)violation=true;
      rpc.respondError(request.id,'连接检查不授权操作');
    },onEvent(method,params){
      if(!host)return;
      const update=params?.update;
      if(customAcpViolation(method,params,sessionId))violation=true;
      if(!checkingState||method!=='session/update'||violation)return;
      if(imageCheck&&update.sessionUpdate==='agent_message_chunk')imageCheck.append(update.content);
      if(['config_option_update','current_model_update','current_mode_update'].includes(update.sessionUpdate)){
        applyConfigUpdate(checkingState,update);
        if(imageCheck&&customSelection(init,checkingState,options).identity!==imageIdentity)violation=true;
      }
    }},
      {},{},null,true,capability);
    init=await initialize(rpc,host);
    if(!host&&!computerAcpProtocol(init,profile,version))return {problem:'protocol'};
    const info=await rpc.request('session/new',sessionParams(cwd),15000);
    sessionId=info?.sessionId;
    if(typeof sessionId!=='string'||!sessionId)return {problem:'session'};
    const state={...info,provider,verifyModel:true,hostActions:host,excludeToolPolicy:profile.toolPolicy?.id};
    observeModel(state,info,true);
    observeMode(state,info,true);
    if(host){
      if(customSessionConflict(info,sessionId))return {problem:customPolicyConflict(info)?'customMode':'customScope'};
      checkingState=state;
      try{await configureCustomComputer(rpc,state,options);}
      catch{return {problem:'customConfig'};}
      if(violation)return {problem:'customScope'};
      const selected=customSelection(init,state,options);
      if(!imageIdentity)return selected;
      if(!selected.canTestImage||selected.identity!==imageIdentity)return {problem:'customConfig'};
      imageCheck=createAcpImageCheck();
      try{
        const {reply,passed}=await imageCheck.run(rpc,sessionId,signal);
        if(violation||customSessionConflict(reply,sessionId))return {problem:'customScope'};
        observeCustomReply(state,reply);
        if(customSelection(init,state,options).identity!==imageIdentity)return {problem:'customConfig'};
        return {...selected,imageCheck:passed?'passed':'failed'};
      }catch{
        return violation?{problem:'customScope'}:{...selected,imageCheck:'failed'};
      }
    }
    if(profile.toolPolicy?.followsWorkMode&&permissionMode)
      await setConfig(rpc,state,'permission',permissionMode);
    const model=selectedModel||state.observedModel;
    const config=configFor(state,'model');
    const metadata={...state.models?.availableModels?.find(item=>item.modelId===model)?._meta,
      ...choices(config).find(item=>item.value===model)?._meta};
    const modalities=metadata.inputModalities;
    const visual=init.agentCapabilities?.promptCapabilities?.image===true&&
      (Array.isArray(modalities)?modalities.includes('image'):capability.visionModels?.includes(model)===true);
    return {model:state.observedModel,mode:state.observedMode??profile.workMode,visual,
      toolPolicy:readToolPolicy(state.configOptions,profile.toolPolicy)};
  }catch(error){
    if(connectionError(provider,error,rpc?.log||'').code==='ACP_AUTH_REQUIRED'||
      /auth(?:entication)? (?:is )?required|not (?:logged|signed) in|login required/i.test(error.message))return {problem:'login'};
    return {problem:error.code==='ACP_PROTOCOL_VERSION'?'protocol':'unavailable'};
  }finally{
    signal?.removeEventListener('abort',abort);
    if(rpc&&sessionId&&!rpc.ended)for(const method of ['close','delete'])
      if(init?.agentCapabilities?.sessionCapabilities?.[method])
        await rpc.request('session/'+method,{sessionId},1500).catch(()=>{});
    try{await rpc?.close();}finally{await rm(cwd,{recursive:true,force:true});}
  }
}

export function acpCatalog(state){
  const effort=configFor(state,'effort');
  const thinking=effort?effortChoices(choices(effort).map(row=>({value:row.value,label:row.name,description:row.description})),{defaultLevel:effort.currentValue}):null;
  const current=currentModel(state);
  const nativeModes=configFor(state,'permission');
  const modeIds=nativeModes?choices(nativeModes).map(row=>row.value):state.modes?.availableModes?.map(row=>row.id);
  const knownModes=new Set([...Object.keys(modeAliases),...Object.keys(computerCapability(state.provider)?.acp?.permissionAliases||{})]);
  const permissionModes=!modeIds?null:state.provider==='mcode'
    ? [...new Set([...modeIds,...(state.modes?.availableModes?.some(row=>row.id==='plan')?['plan']:[])])]
    : [...knownModes].filter(id=>aliases(state.provider,id).some(alias=>modeIds.includes(alias)));
  const models=modelRows(state).map(row=>{
    const id=row.value||row.modelId;
    const meta={...state.models?.availableModels?.find(model=>model.modelId===id)?._meta,...row._meta};
    const nativeThinking=meta[mcodeModelMeta]?.thinking;
    const levels=meta?.reasoningEfforts;
    const capability=Object.hasOwn(meta,mcodeModelMeta)
      ? effortChoices(Array.isArray(nativeThinking?.effortOptions)?nativeThinking.effortOptions:[],{defaultLevel:nativeThinking?.defaultEffort})
      : Array.isArray(levels)?effortChoices(levels,{defaultLevel:levels.find(level=>level.default)?.value||meta.reasoningEffort}):
      meta?.supportsReasoningEffort===false?effortChoices([]):id===current?thinking:null;
    const inputModalities=Array.isArray(meta.inputModalities)?meta.inputModalities.filter(value=>value==='text'||value==='image'):null;
    return {id,label:row.name||id,...capability?{effort:capability}:{},...inputModalities?{inputModalities}:{}};
  });
  return {source:'native',models,effort:models.find(model=>model.id===current)?.effort||thinking,permissionModes};
}

export function acpLaunchArgs(provider,options={},runtime={}){
  if(provider==='antigravity')return ['acp',
    ...options.permissionMode==='allow-all'?['--dangerously-skip-permissions']:[],
    ...options.sandbox?['--sandbox']:[],
    ...options.agent?['--agent',options.agent]:[],
    ...(options.additionalDirs||[]).flatMap(dir=>['--add-dir',dir])];
  if(isCustomAcpProviderId(provider))return runtime.acpArgs??['acp'];
  const buddy=provider==='codebuddy'?Object.entries({model:'--model',effort:'--effort',permissionMode:'--permission-mode'})
    .flatMap(([key,flag])=>options[key]&&(key!=='effort'||buddyEfforts.has(options[key]))?[flag,options[key]]:[]):[];
  const grok=provider==='grok'&&options.permissionMode?['--permission-mode',options.permissionMode]:[];
  const copilot=provider==='copilot'&&copilotEfforts.includes(options.effort)?['--effort='+options.effort]:[];
  return [...grok,...args[provider],...buddy,...copilot];
}
function acpConnection(provider,runtime,cwd,callbacks={},env={},options={},contextMcp=null,computer=false,capability=computerCapability(provider),turnMcp){
  const profile=capability?.acp;
  // Resolve the context server's key from the process environment.
  const config=profile?.contextViaLaunch&&contextMcp?['--mcp-config',JSON.stringify({mcpServers:{
    [contextMcp.name]:{type:'stdio',command:contextMcp.stdio.command,args:contextMcp.stdio.args,
      env:Object.fromEntries(contextMcp.stdio.env.map(({name})=>[name,'${'+name+'}']))}
  }}),'--allowedTools',contextMcp.toolNames.map(name=>'mcp__'+contextMcp.name+'__'+name).join(',')]:[];
  const limits=computer?[...(profile?.launchArgs??[]),...(turnMcp?.name?profile?.serverToolArgs?.(turnMcp.name)??[]:[])]:[];
  const command=profile?.args??acpLaunchArgs(provider,options,runtime);
  const args=profile?.launchArgsBeforeCommand?[...limits,...command,...config]:[...command,...config,...limits];
  return new JsonRpc(runtime.command,[...(runtime.prefixArgs||[]),...args],
    {cwd,env:{...runtime.env,...env,...computer?profile?.launchEnv:{}},...callbacks});
}

async function initialize(rpc,hostActions=false){
  const response=await rpc.request('initialize',{protocolVersion:1,clientInfo:{name:'starport',title:'Starport',version:'0.2.0'},
    clientCapabilities:hostActions?{subagents:{}}:{}},15000);
  if(response?.protocolVersion!==1){
    const version=typeof response?.agentInfo?.version==='string'?redact(response.agentInfo.version).slice(0,120):'';
    const received=Number.isSafeInteger(response?.protocolVersion)?response.protocolVersion:'未声明协议版本';
    throw Object.assign(new Error('initialize · '+(version?'CLI '+version+' · ':'')+'需要 ACP v1，厂商返回 '+received),{
      code:'ACP_PROTOCOL_VERSION'
    });
  }
  return response;
}

export async function acpHandshake(provider,runtime,cwd){
  const rpc=acpConnection(provider,runtime,cwd,{onRequest:request=>rpc.respondError(request.id,'连接检查不授权任何操作')});
  try{return await initialize(rpc);}
  catch(error){throw connectionError(provider,error,rpc.log);}
  finally{await rpc.close().catch(()=>{});}
}

function sessionParams(cwd,mcpServers=[]){return {cwd,mcpServers};}

const computerAgentName=()=> 'sp-computer-'+randomUUID().replaceAll('-','').slice(0,16);

function computerAcpProtocol(init,profile,reportedVersion){
  const observed=init.agentInfo?.version;
  const version=computerCliVersion(observed??reportedVersion);
  return init.agentCapabilities?.mcpCapabilities?.http===true&&!!version&&
    (observed!=null||profile.optionalAgentVersion)&&
    (reportedVersion==null||version===computerCliVersion(reportedVersion));
}

// The probe only exposes an inert, authenticated tool list. It never routes a
// request to the desktop gateway, sends a prompt, or resumes a user's session.
export async function probeComputerAcp(provider,runtime,version,{sandbox,signal=AbortSignal.timeout(23000),capability=computerCapability(provider)}={}){
  const profile=capability?.acp;
  if(!profile)return 'protocol';
  const cwd=await mkdtemp(join(tmpdir(),'starport-acp-'));
  const controller=new AbortController();
  let rpc,endpoint,sessionId,sessionCapabilities;
  const abort=()=>{
    controller.abort();
    rpc?.finish(Error('兼容性检测超时'));
  };
  signal.addEventListener('abort',abort,{once:true});
  try{
    signal.throwIfAborted();
    const agent=await profile.createAgent?.(cwd,computerAgentName());
    const options={sandbox,...agent?{agent:agent.name,additionalDirs:[agent.directory]}:{}};
    signal.throwIfAborted();
    rpc=acpConnection(provider,runtime,cwd,{onRequest:request=>rpc.respondError(request.id,'兼容性检测不授权操作')},
      {},options,null,true,capability);
    const init=await initialize(rpc);
    if(!computerAcpProtocol(init,profile,version))return 'protocol';
    const native=init.agentCapabilities;
    sessionCapabilities=native.sessionCapabilities;
    if(!native.loadSession&&!sessionCapabilities?.resume)return 'resume';
    if(native.promptCapabilities?.image!==true&&!capability.controlsOnly)return 'image';
    if(!isolationCapabilitiesAccepted(profile,native))return 'isolation';
    endpoint=await openTurnMcp('computer-use',{transport:'headers',compactName:capability.compactName,requireAcpDiscovery:true,
      tools:[{name:'computer_write_text',description:'Starport connection check',inputSchema:{type:'object'}}],
      call(){return {isError:true,content:[]};}},controller.signal);
    const result=await rpc.request('session/new',sessionParams(cwd,[endpoint.http]),15000);
    if(typeof result?.sessionId!=='string'||!result.sessionId)return 'session';
    sessionId=result.sessionId;
    if(!await endpoint.confirmAcpMount())return signal.aborted?'timeout':'mount';
    const observed={verifyModel:true};
    observeMode(observed,result,true);
    observeModel(observed,result,true);
    const model=observed.observedModel;
    if(!isolationConfigAccepted(profile,result))return 'isolation';
    if(!capability.modes.includes(observed.observedMode)||typeof model!=='string'||!model)
      return 'config';
    return 'discovered';
  }catch(error){
    return signal.aborted?'timeout':error.code==='ACP_PROTOCOL_VERSION'?'protocol':'unavailable';
  }finally{
    endpoint?.close();
    if(rpc&&sessionId&&!rpc.ended){
      for(const method of ['close','delete']){
        if(sessionCapabilities?.[method])await rpc.request('session/'+method,{sessionId},1500).catch(()=>{});
      }
    }
    try{await rpc?.close();}finally{
      // cwd belongs to this probe and is never a user's workspace.
      signal.removeEventListener('abort',abort);
      await rm(cwd,{recursive:true,force:true});
    }
  }
}

function isolationCapabilitiesAccepted(profile,native){
  return Object.entries(profile.isolationEvidence?.capabilities??{}).every(([key,value])=>native?.[key]===value);
}

function isolationConfigAccepted(profile,session){
  const requirements=Object.entries(profile.isolationEvidence?.config??{});
  return requirements.length>0&&Array.isArray(session.configOptions)&&requirements.every(([id,accepted])=>{
    const rows=session.configOptions.filter(config=>config.id===id);
    return rows.length===1&&accepted.includes(rows[0].currentValue);
  });
}

function checkConfigReply(state,reply){
  if(state.hostActions&&customSessionConflict(reply,state.sessionId))
    throw computerAuthorizationError('自定义 ACP 返回了冲突的会话或权限');
}

async function setConfig(rpc,state,role,value,timeout=15000){
  if(!value)return;
  const {sessionId}=state,config=configFor(state,role);
  if(config){
    const values=choices(config).map(option=>option.value);
    const desired=(role==='permission'?aliases(state.provider,value):[value]).find(id=>values.includes(id));
    if(!desired)throw new Error(`当前 CLI 会话不支持 ${value}，请刷新列表并重新选择。`);
    if(config.currentValue===desired)return;
    const params={sessionId,configId:config.id,value:desired};
    const updated=await rpc.request('session/set_config_option',params,timeout).catch(error=>{
      if(state.provider!=='grok'||error.rpcCode!==-32602)throw error;
      return rpc.request('session/set_config_option',{...params,value:{value:desired}},timeout);
    });
    checkConfigReply(state,updated);
    if(updated?.configOptions)state.configOptions=updated.configOptions;
    observeModel(state,updated,!state.hostActions&&role==='model');
    observeMode(state,updated,!state.hostActions&&role==='permission'||Array.isArray(updated?.configOptions));
    return;
  }
  if(role==='model'&&state.models?.currentModelId===value)return;
  if(role==='model'&&state.models?.availableModels?.some(row=>row.modelId===value)){
    if(state.models.currentModelId!==value){
      const updated=await rpc.request('session/set_model',{sessionId,modelId:value},timeout);
      checkConfigReply(state,updated);
      if(updated?.configOptions)state.configOptions=updated.configOptions;
      observeModel(state,updated,!state.hostActions);
      observeMode(state,updated);
      if(!state.verifyModel)state.models.currentModelId=value;
    }
    return;
  }
  if(role==='permission'&&state.modes?.availableModes){
    const desired=aliases(state.provider,value).find(id=>state.modes.availableModes.some(mode=>mode.id===id));
    if(desired){
      if(state.modes.currentModeId!==desired){
        if(state.verifyModel)state.observedMode=null;
        const updated=await rpc.request('session/set_mode',{sessionId,modeId:desired},timeout);
        checkConfigReply(state,updated);
        if(!state.verifyModel)state.modes.currentModeId=desired;
        if(state.verifyModel&&updated?.configOptions)state.configOptions=updated.configOptions;
        observeModel(state,updated);
        observeMode(state,updated);
      }
      return;
    }
  }
  if(role==='permission'&&state.provider==='grok'){
    // The process reads the native permission policy flag. ACP plan state is separate.
    if(value==='plan')await rpc.request('session/set_mode',{sessionId,modeId:'plan'},timeout);
    else await rpc.request('session/set_mode',{sessionId,modeId:'default'},timeout);
    return;
  }
  throw new Error(`当前 CLI 没有公开 ${value} 的设置接口，请检查工具版本。`);
}

async function setMcodePermissions(rpc,state,value){
  const currentMode=state.modes?.currentModeId;
  if(!['default','plan'].includes(currentMode))throw new Error('MiniMax Code 未返回有效的会话模式。');
  const config=state.configOptions?.find(option=>option.id==='permissionMode');
  const modeId=value==='plan'||!value&&currentMode==='plan'?'plan':'default';
  const processMode=modeId==='plan'?'default':value||config?.currentValue||'default';
  if(!choices(config).some(option=>option.value===processMode))
    throw new Error(`MiniMax Code 未提供所需权限模式：${processMode}`);
  const changeMode=modeId==='plan'||currentMode==='plan';
  if(changeMode&&!state.modes?.availableModes?.some(mode=>mode.id===modeId))
    throw new Error(`MiniMax Code 未提供所需会话模式：${modeId}`);
  if(config.currentValue!==processMode){
    const updated=await rpc.request('session/set_config_option',{sessionId:state.sessionId,configId:config.id,value:processMode},15000);
    if(updated?.configOptions)state.configOptions=updated.configOptions;
    const confirmed=updated?.configOptions?.find(option=>option.id===config.id);
    if(confirmed?.currentValue!==processMode)throw new Error('MiniMax Code 未应用所选权限模式。');
  }
  // The transition is queued for the next prompt on this connection.
  if(changeMode)await rpc.request('session/set_mode',{sessionId:state.sessionId,modeId},15000);
}

export async function acpModels(provider,runtime,cwd){
  const rpc=acpConnection(provider,runtime,cwd,{onRequest:request=>rpc.respondError(request.id,'模型列表探测不授权任何操作')});
  try{
    await initialize(rpc);
    const state=await rpc.request('session/new',sessionParams(cwd),20000);
    state.provider=provider;
    const catalog=acpCatalog(state);
    // Model switches may replace the thought picker. Ask the CLI for each model's own options.
    // An explicit per-model answer, including an empty list, needs no switch.
    const canProbeEffort=!!configFor(state,'effort')||catalog.models.some(model=>model.effort?.choices.length)||provider==='mcode';
    for(const model of catalog.models){
      if(model.effort||!model.id||!canProbeEffort)continue;
      try{
        await setConfig(rpc,state,'model',model.id,2500);
        const config=configFor(state,'effort');
        if(config)model.effort=effortChoices(choices(config).map(row=>({value:row.value,label:row.name,description:row.description})),{defaultLevel:config.currentValue});
        else model.effort=effortChoices([]);
      }catch(error){
        const mapped=provider==='mcode'?mcodeError(error):error;
        if(mapped.code==='ACP_AUTH_REQUIRED')throw mapped;
        // Model capability is unknown if probing the selection fails.
      }
    }
    if(provider==='codebuddy'&&(!catalog.models.length||!catalog.effort)){
      const help=await exec(runtime.command,[...runtime.prefixArgs,'--help'],{cwd,timeout:10000,windowsHide:true,env:childEnvironment(runtime.env)})
        .catch(error=>{if(!catalog.models.length)throw error;return null;});
      if(!help)return catalog;
      const {stdout}=help;
      const split=value=>value?.split(',').map(id=>id.trim()).filter(id=>/^[\w./-]+$/.test(id))||[];
      const models=split(/--model <model>[^\r\n]*?Currently supported:\s*\(([^)]+)\)/i.exec(stdout)?.[1]);
      const levels=split(/--effort <level>[^\r\n]*?\(([^)]+)\)/i.exec(stdout)?.[1]);
      if(!catalog.models.length)catalog.models=models.map(id=>({id,label:id}));
      if(!catalog.effort&&levels.length)catalog.effort=effortChoices(levels,{source:'cli'});
    }
    return catalog.models.length?catalog:{...catalog,source:'manual'};
  }catch(error){throw connectionError(provider,error,rpc.log);}
  finally{await rpc.close().catch(()=>{});}
}

const toolStatus={pending:'pending',in_progress:'running',completed:'complete',failed:'error'};
function summarize(value){return typeof value==='string'?value:value==null?undefined:JSON.stringify(value).slice(0,16000);}

function errorDetails(raw){
  if(raw==null)return '';
  let message=typeof raw==='string'?raw:[raw.details,raw.error?.message,raw.message].find(value=>typeof value==='string'&&value.trim())||'';
  if(typeof raw==='string')try{
    const error=JSON.parse(raw);
    message=[error?.data?.details,error?.message].find(value=>typeof value==='string'&&value.trim())||message;
  }catch{}
  return redact(message.trim()).slice(0,4000);
}

function codeBuddyRefusal(result){
  const raw=result._meta?.['codebuddy.ai/errorMessage']??result.errorMessage;
  if(typeof raw!=='string'||!raw.trim())return 'CodeBuddy 拒绝了本次请求，未提供具体原因。';
  const details=errorDetails(raw);
  return details?`CodeBuddy 请求失败：${details}`:'CodeBuddy 拒绝了本次请求，未提供具体原因。';
}

const loginInstructions={
  opencode:'在终端运行 opencode auth login，或检查 OpenCode 的 BYOK 配置',
  copilot:'在终端运行 copilot 后输入 /login，或检查 Copilot 的 BYOK 配置'
};
function connectionError(provider,error,log=''){
  if(provider==='mcode')return mcodeError(error);
  const login=loginInstructions[provider]||(isCustomAcpProviderId(provider)?'在终端完成该 CLI 的登录或检查模型凭据':null);
  if(!login)return error;
  const details=error.message+' '+errorDetails(error.rpcData)+' '+log.slice(-2000);
  if(/auth(?:entication)? (?:is )?required|unauthorized|not (?:logged|signed) in|login required|please (?:log|sign) in|missing (?:an? )?api[ _-]?key|尚未登录/i.test(details))
    return Object.assign(new Error('CLI 尚未登录或缺少凭据，请'+login+'。',{cause:error}),{code:'ACP_AUTH_REQUIRED'});
  if(error.message==='initialize 响应超时')
    return Object.assign(new Error('ACP 启动超时，请检查启动参数、CLI 版本和登录状态。',{cause:error}),{code:'ACP_INITIALIZE_TIMEOUT'});
  return error;
}

function mcodeError(error){
  if(error.code==='ACP_AUTH_REQUIRED')return error;
  if(error.rpcCode===-32000||/authentication (?:is )?required|not (?:logged|signed) in/i.test(error.message+' '+errorDetails(error.rpcData)))
    return Object.assign(new Error('MiniMax Code 尚未登录，请在终端运行 mcode login 后重试。',{cause:error}),{code:'ACP_AUTH_REQUIRED'});
  if(error.message==='initialize 响应超时')
    return Object.assign(new Error('MiniMax Code 启动超时，请检查本机 CLI 与登录状态。',{cause:error}),{code:'ACP_INITIALIZE_TIMEOUT'});
  return error;
}

function mcodeQuestion(options,toolCall){
  const prefix=`questionnaire:${toolCall.toolCallId}:`;
  const allowed=options.filter(option=>option.kind==='allow_once');
  const byLabel=new Map();
  const ids=new Set(),visibleLabels=new Set();
  for(const option of allowed){
    const {optionId,name}=option;
    const visibleLabel=typeof name==='string'?name.trim().replace(/\s+/g,' ').normalize():'';
    if(typeof optionId!=='string'||!optionId.startsWith(prefix)||optionId===prefix||optionId===prefix+'cancel'||
      ids.has(optionId)||!visibleLabel||visibleLabels.has(visibleLabel))return null;
    ids.add(optionId);
    visibleLabels.add(visibleLabel);
    byLabel.set(name,optionId);
  }
  if(!allowed.length||typeof toolCall.title!=='string'||!toolCall.title.trim())return null;
  return {byLabel,questions:[{id:'choice',question:toolCall.title,allowOther:false,multiSelect:false,
    options:[...byLabel.keys()].map(label=>({label}))}]};
}

export async function runAcp({provider,runtime,runtimeVersion,options,session,prompt,images=[],cwd,signal,contextTools,contextEnv,contextMcp,unattended,ephemeral,emit,setControl,roomDirs=[],knowledgeDirs=[],startupQueue=[],turnMcp,authorizedModel,capability=computerCapability(provider)}){
  if(provider==='qoder'||provider==='qodercn')requireSelectedModel(provider,options);
  const antigravity=provider==='antigravity',isolated=!!turnMcp?.computer;
  const profile=capability?.acp;
  const hosted=isolated&&isCustomAcpProviderId(provider);
  if(hosted&&(!profile?.hostActions||!turnMcp.call||turnMcp.http||!options.computerToolPolicy||unattended))
    throw computerAuthorizationError('自定义 ACP 需要本机逐步确认');
  if(isolated&&(!profile||!capability.modes.includes(computerMode(provider,options,capability))))
    throw new Error('当前 ACP 权限模式不支持电脑操作。');
  if(isolated&&profile.freshSession&&session)
    throw computerAuthorizationError('受限 ACP 轮次需要新会话');
  const privateCalls=new Map(),exactCalls=new Map(),publicCalls=new Set(),opaqueCalls=new Set(),childCalls=new Set(),routedCalls=new Set(),approvalIds=new Set();
  const completeDeferredName=/^(?:mcp__[\w-]+__[\w-]+|(?!mcp__)[A-Za-z][\w-]*)$/;
  const childMeta=meta=>!!((profile?.childMetadataKey&&meta?.[profile.childMetadataKey])||meta?.parentToolCallId||meta?.parentSessionId||meta?.agentId||meta?.subagentId);
  const childEnvelope=packet=>{
    const requester=packet?._meta?.[profile?.requestingSessionKey];
    return childMeta(packet)||childMeta(packet?._meta)||childMeta(packet?._meta?.[profile?.childMetadataNamespace])||
      typeof requester==='string'&&requester!==state?.sessionId;
  };
  let agent;
  if(isolated&&profile.createAgent){
    if(!turnMcp.profileDir)throw new Error('星港受限主代理配置目录不可用。');
    agent=await profile.createAgent(turnMcp.profileDir,computerAgentName());
  }
  const launchOptions=antigravity||agent?{...options,additionalDirs:[...roomDirs,...knowledgeDirs,...agent?[agent.directory]:[]],...agent?{agent:agent.name}:{}}:options;
  let active=false,canceled=false,state,resultText='',replacing=false,host,hostInit;
  let kimiStatus,stopping,requestedModel=options.model,ready=false,contextUpdate,denied=false,denialFollowUps=0,nativeWork=false;
  let computerDenied=false,computerResult=false,modelDrift;
  const verifyModel=isolated;
  const validModel=()=>!verifyModel||computerModelMatches(provider,authorizedModel,state?.observedModel);
  let confirmedMode;
  const expectedMode=computerMode(provider,options,capability);
  const actualMode=()=>state?.observedMode??(state?.reportedMode===false?profile?.workMode:null);
  const validMode=()=>!isolated||
    (confirmedMode===undefined||actualMode()===confirmedMode)&&
    (profile.observeEffectiveMode||capability.modes.includes(actualMode()))&&
    aliases(provider,profile.workMode??expectedMode).includes(actualMode());
  const validAuthority=()=>validModel()&&validMode()&&
    (!hosted||customSelection(hostInit,state,options).identity===options.computerToolPolicy)&&
    (!profile?.toolPolicy||!!options.computerToolPolicy&&readToolPolicy(state?.configOptions,profile.toolPolicy)===options.computerToolPolicy)&&
    (turnMcp?.compatibility!=='compatible'||isolationConfigAccepted(profile,state));
  let confirmingMount=false;
  function revokeUnboundCall(){
    if(modelDrift)return;
    modelDrift=computerAuthorizationError(hosted?'自定义 ACP 会话已变化、调用了其他工具或连接中断':'原生工具归属变更或无法确认');
    modelDrift.beforeLaunch=!active;
    turnMcp.close('revoke');
    abort();
  }
  const earlyContext=new Map();
  let inputId,setupStage='协议初始化';
  const consumeInput=()=>{
    if(!inputId)return;
    const id=inputId;
    inputId=undefined;
    emit({type:'input-consumed',id});
  };
  const publishContext=update=>emit({type:'context',context:contextSample({usedTokens:update.used,windowTokens:update.size,
    model:verifyModel?state.observedModel:currentModel(state)||requestedModel||null,basis:'acp-usage'})});
  const emitUsage=value=>{
    const usage=value?.usage??value?._meta?.usage??(antigravity?value?._meta?.antigravity?.usage:null);
    if(usage&&typeof usage==='object'&&!Array.isArray(usage))emit({type:'usage',usage:antigravity?{...usage,scope:'acp-turn'}:usage});
  };
  const approvals=nativeApprovals(provider,emit,unattended);
  const approvalPrefix=provider==='mcode'||antigravity?`acp-${randomUUID()}-`:'acp-';
  let rpc;
  try{rpc=acpConnection(provider,runtime,cwd,{onEvent(method,params){
    if(hosted&&customAcpViolation(method,params,state?.sessionId)){
      revokeUnboundCall();
      return;
    }
    if((isolated||provider==='mcode'||antigravity)&&method==='$/cancel_request'){
      if(params?.requestId!=null)queueMicrotask(()=>{
        approvals.expire(approvalPrefix+params.requestId);
        if(routedCalls.has(String(params.requestId)))revokeUnboundCall();
      });
      return;
    }
    if(method!=='session/update')return;
    const update=params.update||{};
    if(isolated&&profile.observeEffectiveMode&&state&&(active||confirmingMount)&&params.sessionId!==state.sessionId&&
      (params.sessionId||childEnvelope(update)||childEnvelope(params))){
      revokeUnboundCall();
      return;
    }
    if(!hosted&&update.sessionUpdate==='usage_update'&&[update.used,update.size].every(n=>Number.isSafeInteger(n)&&n>=0)){
      if(!state){
        // Some agents notify before the session/new response reveals its ID.
        if(earlyContext.size<16||earlyContext.has(params.sessionId))earlyContext.set(params.sessionId,update);
      }else if(params.sessionId===state.sessionId){
        if(ready)publishContext(update);
        else contextUpdate=update;
      }
    }
    if(!state||params.sessionId!==state.sessionId)return;
    if(['tool_call','tool_call_update'].includes(update.sessionUpdate)&&(childEnvelope(update)||childEnvelope(params))){
      const toolId=update.toolCallId;
      if(toolId)childCalls.add(toolId);
      // A native tool ID cannot identify an HTTP call or its waiting card.
      // Close the endpoint before a late child attribution can be acted on.
      if(isolated&&(confirmingMount||active)){
        revokeUnboundCall();
        return;
      }
    }
    if(active)consumeInput();
    if(update.sessionUpdate==='config_option_update'||state.verifyModel&&['current_model_update','current_mode_update'].includes(update.sessionUpdate)){
      applyConfigUpdate(state,update);
      if((confirmingMount||active)&&!modelDrift&&!validAuthority()){
        modelDrift=computerAuthorizationError(validModel()?'实际权限模式已变更或无法确认':'实际模型已变更或无法确认');
        modelDrift.beforeLaunch=!active;
        turnMcp.close('revoke');
        abort();
      }
    }
    if(!active)return;
    if(hosted){
      // Keep proposals and native metadata out of activity, SSE and history.
      if(update.sessionUpdate==='agent_message_chunk'&&!host?.append(update.content))revokeUnboundCall();
      return;
    }
    emitUsage(update);
    if(['agent_message_chunk','agent_thought_chunk','tool_call','tool_call_update'].includes(update.sessionUpdate))nativeWork=true;
    if(update.sessionUpdate==='agent_message_chunk'&&update.content?.type==='text'){
      resultText+=update.content.text;
      emit({type:replacing?'replace':'delta',text:update.content.text});replacing=false;
    }
    // ACP reasoning chunks have no tool id and can repeat a private tool's input or output.
    if(!isolated&&update.sessionUpdate==='agent_thought_chunk'&&update.content?.type==='text')
      emit({type:'activity',item:{id:'acp-thought',kind:'thinking'},delta:update.content.text});
    if(['tool_call','tool_call_update'].includes(update.sessionUpdate)&&update.toolCallId){
      const id=update.toolCallId;
      if(isolated&&profile.permissionFromCallEvent&&update.sessionUpdate==='tool_call'&&!exactCalls.has(id)){
        const exact=profile.exactIdentity?.(update);
        if(exact?.server===turnMcp.name&&exactCalls.size<96)exactCalls.set(id,exact);
      }
      const matched=computerToolIdentity(update)??profile?.artifactIdentity?.(update);
      const recorded=privateCalls.get(id);
      const status=toolStatus[update.status];
      if(matched||recorded){
        const identity=matched?.name==='MCP'&&recorded?recorded:matched??recorded;
        if(isolated&&status==='complete'&&identity.name!=='MCP')computerResult=true;
        emit(redactNativeTool({type:'tool',id,...identity,status,summary:computerResultSummary(update.rawOutput??update.content)},privateCalls));
        return;
      }
      if(isDeferredTool(update)&&(!publicCalls.has(id)||update.sessionUpdate==='tool_call'))opaqueCalls.add(id);
      if(opaqueCalls.has(id)){
        const name=deferredToolName(update);
        // CodeBuddy sends a pending tool_call snapshot after the argument fragments.
        if(update.sessionUpdate!=='tool_call'||update.status!=='pending'||typeof name!=='string'||
           !completeDeferredName.test(name))return;
        if(isolated&&!contextMcp?.toolNames?.some(tool=>name===`mcp__${contextMcp.name}__${tool}`))return;
        opaqueCalls.delete(id);
      }
      if((isolated||profile?.deferredTools)&&!publicCalls.has(id)&&!update.title)return;
      if(update.title)publicCalls.add(id);
      if(isolated){emit({type:'tool',id,status});return;}
      emit({type:'tool',id,...update.title?{name:update.title}:{},
        ...toolStatus[update.status]?{status:toolStatus[update.status]}:{},
        ...update.rawInput!==undefined?{input:update.rawInput}:{},
        ...update.rawOutput!==undefined||update.content!==undefined?{output:summarize(update.rawOutput??update.content)}:{}});
    }
  },onRequest(request){
    if(hosted){
      if(!rpc.ended)rpc.respondError(request.id,'本轮仅允许星港执行已确认的窗口操作');
      revokeUnboundCall();
      return;
    }
    if(request.method!=='session/request_permission')return rpc.respondError(request.id,'星港没有启用此客户端能力');
    const {toolCall={},options=[]}=request.params||{};
    const id=approvalPrefix+request.id;
    const identity=computerToolIdentity(toolCall);
    const exact=profile?.permissionFromCallEvent?exactCalls.get(toolCall.toolCallId):
      profile?.exactIdentity?profile.exactIdentity(toolCall):exactComputerToolIdentity(toolCall,'acp');
    if(isolated){
      const key=String(request.id);
      if(approvalIds.has(key)||approvalIds.size>=96){
        turnMcp.close('revoke');
        abort();
        return;
      }
      approvalIds.add(key);
    }
    if(identity||privateCalls.has(toolCall.toolCallId)){
      const selection=(kind)=>options.find(option=>option.kind===kind)?.optionId;
      const respond=optionId=>{
        if(!rpc.ended)rpc.respond(request.id,{outcome:optionId?{outcome:'selected',optionId}:{outcome:'cancelled'}});
      };
      const reject=()=>{if(isolated)computerDenied=true;respond(selection('reject_once'));};
      const toolId=toolCall.toolCallId||id;
      if(identity)privateCalls.set(toolId,{server:identity.server,name:identity.name});
      if(!active||canceled||request.params?.sessionId!==state?.sessionId)return reject();
      const child=childCalls.has(toolId)||childEnvelope(toolCall)||childEnvelope(request.params);
      if(isolated&&profile.observeEffectiveMode&&child){
        reject();
        revokeUnboundCall();
        return;
      }
      const allow=selection('allow_once');
      if(!isAuthorizedComputerTool(exact,turnMcp,child)||!allow||signal?.aborted||!validAuthority())return reject();
      if(!toolCall.toolCallId){
        reject();
        revokeUnboundCall();
        return;
      }
      routedCalls.add(String(request.id));
      // Allow the native protocol to forward the tool. Local authorization
      // is requested by the actual MCP call, never by this RPC.
      respond(allow);
      return;
    }
    if(isolated&&(turnMcp.compatibility==='compatible'||profile.omitContextTools))
      return rpc.respond(request.id,{outcome:{outcome:'cancelled'}});
    if(profile?.deferredTools&&(isDeferredTool(toolCall)||opaqueCalls.has(toolCall.toolCallId))){
      const name=deferredToolName(toolCall);
      if(typeof name!=='string'||!completeDeferredName.test(name)){
        return rpc.respond(request.id,{outcome:{outcome:'cancelled'}});
      }
    }
    if(provider==='mcode'&&options.some(option=>String(option.optionId).startsWith('questionnaire:'))){
      const reply=optionId=>{
        if(!rpc.ended)rpc.respond(request.id,{outcome:optionId?{outcome:'selected',optionId}:{outcome:'cancelled'}});
      };
      if(!active||canceled||request.params.sessionId!==state.sessionId)return reply();
      const question=mcodeQuestion(options,toolCall);
      if(!question)return reply();
      return approvals.request({id,toolId:toolCall.toolCallId,name:toolCall.title,method:request.method,questions:question.questions,
        selectAnswer(answers){
          const value=answers?.choice;
          const label=Array.isArray(value)&&value.length===1?value[0]:value;
          const optionId=question.byLabel.get(label);
          if(optionId===undefined)throw new Error('请选择一个选项');
          return optionId;
        },
        reply(_decision,optionId){reply(optionId);}});
    }
    const allow=options.find(option=>option.kind==='allow_once');
    const deny=options.find(option=>option.kind==='reject_once');
    const reply=decision=>{
      const selected=decision==='accept'?allow:deny;
      if(!rpc.ended)rpc.respond(request.id,{outcome:selected?{outcome:'selected',optionId:selected.optionId}:{outcome:'cancelled'}});
    };
    const requestSession=request.params?.sessionId;
    if(!active||canceled||(antigravity||requestSession!=null)&&requestSession!==state.sessionId)return reply('decline');
    if(antigravity&&unattended)denied=true;
    if(!allow)return reply('decline');
    const review=antigravity?(request.params?._meta?.antigravity?.autoReview??toolCall._meta?.antigravity?.autoReview??
      request.params?._meta?.autoReview??toolCall._meta?.autoReview):null;
    approvals.request({id,toolId:toolCall.toolCallId||id,name:toolCall.title||toolCall.kind||'工具操作',
      input:toolCall.rawInput??toolCall.content??toolCall.locations,method:request.method,reply,
      reason:typeof review==='string'?review:typeof review?.reason==='string'?review.reason:undefined,
      metadata:review!=null?{autoReview:review}:undefined});
  }},contextEnv,launchOptions,contextMcp,isolated,capability,turnMcp);}catch(error){await agent?.close();throw error;}
  const stop=()=>{
    if(stopping)return stopping;
    canceled=true;approvals.cancel();
    try{if(state)rpc.notify('session/cancel',{sessionId:state.sessionId});}catch{}
    stopping=rpc.close();
    return stopping;
  };
  const abort=()=>{stop().catch(()=>{});};
  setControl({stop,...antigravity&&!isolated?{inputMode:'queue',canSend:()=>active&&!canceled,steer(text,{id,images=[]}){
    if(!active||canceled)throw new Error('Antigravity 当前无法接收新输入');
    startupQueue.push({id,text,images});return {delivery:'queued'};
  }}:{},answer(id,answer){
    if(rpc.ended)throw new Error('该请求已失效');
    return approvals.answer(id,answer);
  }});
  signal?.addEventListener('abort',abort,{once:true});
  if(hosted){
    turnMcp.signal.addEventListener('abort',abort,{once:true});
    rpc.closed.then(()=>{if(active&&!canceled)revokeUnboundCall();});
  }
  let sessionCapabilities;
  try{
    if(signal?.aborted||hosted&&turnMcp.signal.aborted)await stop();
    if(canceled)throw Object.assign(new Error('已停止'),{canceled:true});
    const init=await initialize(rpc,hosted);
    sessionCapabilities=init.agentCapabilities?.sessionCapabilities;
    if(hosted)hostInit=init;
    else if(isolated){
      const versionStatus=computerVersionStatus(capability,runtimeVersion??init.agentInfo?.version);
      if(!computerAcpProtocol(init,profile,runtimeVersion)||
        (turnMcp.compatibility==='compatible'?versionStatus!=='candidate':versionStatus!=='verified'))
        throw computerAuthorizationError('当前 CLI 无法安全挂载电脑操作工具');
      if(capability.resolveAcpDefaults&&turnMcp.observation!=='controls'&&init.agentCapabilities?.promptCapabilities?.image!==true)
        throw computerAuthorizationError('当前 CLI 未确认图片传输能力');
      if(turnMcp.compatibility==='compatible'&&!isolationCapabilitiesAccepted(profile,init.agentCapabilities))
        throw computerAuthorizationError('未确认原生 ACP 的隔离能力');
    }
    const supportsResume=!!init.agentCapabilities?.sessionCapabilities?.resume;
    const supportsLoad=!!init.agentCapabilities?.loadSession;
    if(session&&!supportsResume&&!supportsLoad)throw new Error('此 CLI 版本不能恢复原生会话。');
    const mcpServer=contextMcp&&!profile?.contextViaLaunch?(init.agentCapabilities?.mcpCapabilities?.http?contextMcp.http:antigravity?null:contextMcp.stdio):null;
    const servers=hosted?[]:[...mcpServer?[mcpServer]:[],...isolated?[turnMcp.http]:[]];
    const params={...sessionParams(cwd,servers),...session?{sessionId:session}:{}};
    const openSession=p=>rpc.request(!session?'session/new':supportsResume?'session/resume':'session/load',p,30000).catch(error=>{
      if(!session||!supportsResume||!supportsLoad||error.rpcCode!==-32601)throw error;
      return rpc.request('session/load',p,30000);
    });
    setupStage='会话与 MCP 注册';
    const info=await openSession(params).catch(error=>{
      if(isolated||!mcpServer||!/mcp|runtime identity/i.test(error.message))throw error;
      emit({type:'notice',text:'此 CLI 无法注册星港 MCP，本轮可使用随会话提供的星港工具命令。'});
      return openSession({...params,mcpServers:[]});
    }).catch(error=>{
      if(antigravity&&session&&error.rpcCode===-32002)error.antigravityLegacySession=true;
      throw error;
    });
    setupStage='模型与权限设置';
    state={...info,sessionId:info?.sessionId||session,provider,verifyModel,hostActions:hosted,excludeToolPolicy:profile?.toolPolicy?.id};
    state.reportedMode=!!(configFor(state,'permission')||info?.modes);
    observeModel(state,info,true);
    observeMode(state,info,true);
    if(isolated&&profile.observeEffectiveMode&&
      (options.computerNativeMode&&(!hosted||!options.permissionMode)&&actualMode()!==options.computerNativeMode||
        options.computerNativeModel&&state.observedModel!==options.computerNativeModel))
      throw computerAuthorizationError('原生默认模型或权限模式已变更');
    if(turnMcp?.compatibility==='compatible'&&!isolationConfigAccepted(profile,info))
      throw computerAuthorizationError('未确认原生会话的隔离配置');
    if(typeof state.sessionId!=='string'||!state.sessionId)throw new Error('CLI 没有返回会话 ID。');
    if(hosted){
      if(customSessionConflict(info,state.sessionId))throw computerAuthorizationError('自定义 ACP 的权限、模型或会话已变更');
      await configureCustomComputer(rpc,state,options);
      if(canceled||rpc.ended||!validAuthority())
        throw computerAuthorizationError('自定义 ACP 的模型、权限或连接已变更，请重新检测');
      if(images.length&&!init.agentCapabilities?.promptCapabilities?.image)throw new Error('当前 CLI 不支持图片输入。');
      confirmedMode=actualMode();
      host=createAcpComputerHost({rpc,sessionId:state.sessionId,signal,turnMcp,emit,
        current:reply=>{
          if(reply)observeCustomReply(state,reply);
          return active&&!canceled&&!rpc.ended&&!modelDrift&&validAuthority();
        }});
      active=true;
      turnMcp.confirmIdentity();
      await host.run(prompt,images);
      if(modelDrift)throw modelDrift;
      return;
    }
    contextUpdate=earlyContext.get(state.sessionId);earlyContext.clear();
    if(requestedModel&&currentModel(state)&&requestedModel!==currentModel(state))contextUpdate=undefined;
    let effort=options.effort;
    if(capability?.selectModel&&requestedModel){
      const selected=capability.selectModel(requestedModel,{
        models:modelRows(state).map(row=>({id:row.value??row.modelId})),
        efforts:choices(configFor(state,'effort')).map(row=>row.value),
      });
      if(authorizedModel!==undefined&&selected.model!==authorizedModel)
        throw computerAuthorizationError('准备启动的原生模型与窗口授权不一致');
      requestedModel=selected.model;
      effort||=selected.effort;
    }
    if(!profile?.startsWithConfig||configFor(state,'model')||state.models){
      try{await setConfig(rpc,state,'model',requestedModel);}
      catch(error){if(verifyModel)throw computerAuthorizationError('无法切换到窗口授权的模型');throw error;}
    }
    const launchEffort=provider==='copilot'&&copilotEfforts.includes(effort);
    if(configFor(state,'effort')||!profile?.startsWithConfig&&!launchEffort)await setConfig(rpc,state,'effort',effort);
    if(profile?.getMode){
      const mode=profile.getMode(options);
      if(!profile.allowImplicitAuto||mode!=='auto'||configFor(state,'permission')||state.modes?.availableModes?.length)
        await setConfig(rpc,state,'permission',mode);
    }
    else if(provider==='mcode')await setMcodePermissions(rpc,state,options.permissionMode);
    else if(isolated&&profile.observeEffectiveMode)
      await setConfig(rpc,state,'permission',profile.workMode??expectedMode);
    else if(!profile?.startsWithConfig||configFor(state,'permission')||state.modes)await setConfig(rpc,state,'permission',options.permissionMode);
    const chosenPolicy=isolated?options.computerToolPolicy:options.allowAll;
    if(profile?.toolPolicy&&provider==='copilot'&&chosenPolicy){
      if(!profile.toolPolicy.values.includes(chosenPolicy))throw new Error('Copilot 权限设置无效。');
      if(readToolPolicy(state.configOptions,profile.toolPolicy)!==chosenPolicy){
        const updated=await rpc.request('session/set_config_option',{sessionId:state.sessionId,configId:profile.toolPolicy.id,value:chosenPolicy},15000);
        state.configOptions=updated?.configOptions;
        observeModel(state,updated,true);
        observeMode(state,updated,true);
        if(readToolPolicy(state.configOptions,profile.toolPolicy)!==chosenPolicy)throw new Error('Copilot 未确认工具权限。');
      }
    }
    if(isolated){
      if(!validModel())throw computerAuthorizationError('实际模型与窗口授权不一致或无法确认');
      if(!validAuthority())throw computerAuthorizationError('原生权限模式或隔离配置未确认');
      confirmedMode=actualMode();
      confirmingMount=true;
      if(!await turnMcp.confirmAcpMount?.())
        throw computerAuthorizationError('ACP 未完成电脑操作工具发现');
      confirmingMount=false;
      if(!validAuthority())throw computerAuthorizationError('实际模型或权限模式在启动期间变更或无法确认');
    }
    const model=state.verifyModel?state.observedModel:currentModel(state)||requestedModel;
    emit({type:'session',id:state.sessionId,model,ephemeral:ephemeral||isolated&&profile.freshSession||!supportsLoad&&!supportsResume});
    ready=true;
    if(contextUpdate)publishContext(contextUpdate);
    if(canceled)throw Object.assign(new Error('已停止'),{canceled:true});
    if(images.length&&!init.agentCapabilities?.promptCapabilities?.image)throw new Error('当前 CLI 不支持图片输入。');
    active=true;
    turnMcp?.confirmIdentity?.();
    if(antigravity)emit({type:'input-state'});
    const toolAddress=isolated?profile.toolAddress?.(turnMcp.name,turnMcp.observation)??'':'';
    let nextPrompt=toolAddress+prompt,turnImages=images;
    for(;;){
      denied=false;
      if(provider==='kimi')kimiStatus=observeKimiTurn({sessionId:state.sessionId,env:{...process.env,...runtime.env,...contextEnv},emit});
      const request=rpc.request('session/prompt',{sessionId:state.sessionId,prompt:[{type:'text',text:nextPrompt},
        ...turnImages.map(image=>({type:'image',data:image.data,mimeType:image.mime}))]},24*60*60*1000);
      const result=await (kimiStatus?kimiStatus.result(request):request);
      emitUsage(result);
      if(isolated||provider==='mcode'||antigravity)approvals.cancel();
      if(canceled||result?.stopReason==='cancelled'&&!computerDenied)throw Object.assign(new Error('已停止'),{canceled:true});
      if(!result?.stopReason)throw new Error('CLI 未返回完整的结束事件。');
      consumeInput();
      if(provider==='codebuddy'&&result.stopReason==='refusal')throw new Error(codeBuddyRefusal(result));
      if(provider==='mcode'&&result.stopReason==='refusal'){
        const details=errorDetails(result.errorMessage??result._meta?.['minimax-code/errorMessage']);
        throw new Error(details?`MiniMax Code 请求失败：${details}`:'MiniMax Code 拒绝了本次请求，未提供具体原因。');
      }
      if((provider==='qoder'||provider==='qodercn')&&result.stopReason==='refusal'){
        const details=errorDetails(result.errorMessage);
        const name=provider==='qodercn'?'Qoder CN':'Qoder';
        throw new Error(details?`${name} 请求失败：${details}`:`${name} 拒绝了本次请求，未提供具体原因。`);
      }
      if(result.stopReason==='refusal'){
        const details=errorDetails(result.errorMessage??result._meta?.errorMessage??result._meta?.error);
        if(antigravity&&details)throw new Error(details);
        throw new Error(details?'ACP 请求失败：'+details:'ACP 工具拒绝了本次请求，未提供具体原因。');
      }
      if(antigravity&&result.stopReason==='max_tokens'&&unattended)
        throw Object.assign(new Error('Antigravity exceeded the output token limit'),{antigravityResumable:true});
      let next;
      if(!isolated&&antigravity&&denied&&!resultText.trim()&&result.stopReason==='end_turn'&&denialFollowUps<DENIED_FOLLOW_UPS){
        denialFollowUps++;
        emit({type:'notice',text:'无人值守工位已拒绝审批请求，正在请 Antigravity 继续。'});
        next={text:DENIED_FOLLOW_UP};
      }else if(!isolated&&antigravity&&startupQueue.length)next=startupQueue.shift();
      else if(!isolated&&result.stopReason==='end_turn'){
        const followUp=companionWaitFollowUp(contextTools,emit);
        if(followUp)next={text:followUp.prompt};
      }
      if(!next){
        if(!resultText.trim()&&computerDenied)resultText='电脑操作未获批准。';
        if(!resultText.trim()&&computerResult)resultText='电脑操作已返回，结果见工具记录。';
        if(!resultText.trim())throw new Error(`CLI 未输出文字回复（${result.stopReason}）。`);
        emit({type:'final-answer',text:resultText});
        break;
      }
      kimiStatus?.close();kimiStatus=null;
      nextPrompt=next.text;turnImages=next.images||[];inputId=next.id;resultText='';replacing=true;
      if(turnImages.length&&!init.agentCapabilities?.promptCapabilities?.image)throw new Error('当前 CLI 不支持图片输入。');
    }
  }catch(error){
    if(modelDrift)throw modelDrift;
    if(canceled)throw Object.assign(new Error('已停止',{cause:error}),{canceled:true});
    if(error.code==='computer_authorization_changed'){
      turnMcp?.close?.('revoke');
      throw error;
    }
    if(isolated){
      turnMcp.close('revoke');
      throw Object.assign(new Error(active?'电脑操作轮次未正常结束。':setupStage+'失败，电脑操作轮次未发送。'),
        {beforeLaunch:!active});
    }
    if(antigravity){
      const details=[error.message,errorDetails(error.rpcData),rpc.log].filter(Boolean);
      if(!nativeWork&&details.some(temporaryAntigravityStartup)){
        error.message=redact(details.join('\n')).slice(0,4000);
        error.antigravityStartupFailure=true;
      }else if(!active)error.beforeLaunch=true;
      if(active&&unattended&&details.some(transientAntigravityError))error.antigravityResumable=true;
    }
    error=connectionError(provider,error,rpc.log);
    if(provider==='qoder'&&/Authentication required|Authentication is required/i.test(error.message))
      throw new Error('Qoder CLI 尚未登录，请在终端运行 qoder login 后重试。',{cause:error});
    if(provider==='qoder'&&error.message==='initialize 响应超时')
      throw new Error('Qoder CLI 启动超时，请检查 Qoder 服务连接和本机 CLI 登录状态。',{cause:error});
    if(provider==='qodercn'&&/Authentication required|Authentication is required/i.test(error.message))
      throw new Error('Qoder CLI CN 尚未登录，请在终端运行 qodercn login 后重试。',{cause:error});
    if(provider==='qodercn'&&error.message==='initialize 响应超时')
      throw new Error('Qoder CLI CN 启动超时，请检查 Qoder CN 服务连接和本机 CLI 登录状态。',{cause:error});
    if(error.rpcCode===-32603&&/^internal error$/i.test(error.message)){
      const details=errorDetails(error.rpcData);
      if(details&&!/^internal error$/i.test(details))throw new Error(`CLI 请求失败：${details}`,{cause:error});
      if(rpc.log.trim())throw new Error(redact(rpc.log.trim().slice(-1600)),{cause:error});
    }
    throw error;
  }finally{
    kimiStatus?.close();
    active=false;turnMcp?.suspendIdentity?.();approvals.cancel();
    signal?.removeEventListener('abort',abort);
    if(hosted)turnMcp.signal.removeEventListener('abort',abort);
    if(isolated&&profile.freshSession&&state?.sessionId&&!stopping&&!rpc.ended){
      for(const method of ['close','delete'])if(sessionCapabilities?.[method])
        await rpc.request('session/'+method,{sessionId:state.sessionId},1500).catch(()=>{});
    }
    try{await (stopping||rpc.close());}finally{await agent?.close();}
  }
}
