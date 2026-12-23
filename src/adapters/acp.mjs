import {acpProfile} from './acp-profiles.mjs';
import {createSteering} from './acp-steer.mjs';
import {computerResultSummary,computerToolIdentity,deferredToolName,isDeferredTool,isRetiredComputerTool,redactNativeTool} from '../redacted-mcp.mjs';
import { requireSelectedModel } from '../run-model.mjs';
import { randomUUID } from 'node:crypto';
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
  const native=acpProfile(provider)?.permissionAliases;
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

function readToolPolicy(configOptions,policy){
  if(!policy||!Array.isArray(configOptions))return undefined;
  const rows=configOptions.filter(option=>option.id===policy.id);
  return rows.length===1&&policy.values.includes(rows[0].currentValue)?rows[0].currentValue:undefined;
}

export function acpCatalog(state){
  const effort=configFor(state,'effort');
  const thinking=effort?effortChoices(choices(effort).map(row=>({value:row.value,label:row.name,description:row.description})),{defaultLevel:effort.currentValue}):null;
  const current=currentModel(state);
  const nativeModes=configFor(state,'permission');
  const modeIds=nativeModes?choices(nativeModes).map(row=>row.value):state.modes?.availableModes?.map(row=>row.id);
  const knownModes=new Set([...Object.keys(modeAliases),...Object.keys(acpProfile(state.provider)?.permissionAliases||{})]);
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
function acpConnection(provider,runtime,cwd,callbacks={},env={},options={},contextMcp=null){
  // Resolve the context server's key from the process environment.
  const config=acpProfile(provider)?.contextViaLaunch&&contextMcp?['--mcp-config',JSON.stringify({mcpServers:{
    [contextMcp.name]:{type:'stdio',command:contextMcp.stdio.command,args:contextMcp.stdio.args,
      env:Object.fromEntries(contextMcp.stdio.env.map(({name})=>[name,'${'+name+'}']))}
  }}),'--allowedTools',contextMcp.toolNames.map(name=>'mcp__'+contextMcp.name+'__'+name).join(',')]:[];
  return new JsonRpc(runtime.command,[...(runtime.prefixArgs||[]),...acpLaunchArgs(provider,options,runtime),...config],
    {cwd,env:{...runtime.env,...env},...callbacks});
}

async function initialize(rpc){
  const response=await rpc.request('initialize',{protocolVersion:1,clientInfo:{name:'starport',title:'Starport',version:'0.2.0'},
    clientCapabilities:{}},15000);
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
    if(updated?.configOptions)state.configOptions=updated.configOptions;
    return;
  }
  if(role==='model'&&state.models?.currentModelId===value)return;
  if(role==='model'&&state.models?.availableModels?.some(row=>row.modelId===value)){
    if(state.models.currentModelId!==value){
      const updated=await rpc.request('session/set_model',{sessionId,modelId:value},timeout);
      if(updated?.configOptions)state.configOptions=updated.configOptions;
      state.models.currentModelId=value;
    }
    return;
  }
  if(role==='permission'&&state.modes?.availableModes){
    const desired=aliases(state.provider,value).find(id=>state.modes.availableModes.some(mode=>mode.id===id));
    if(desired){
      if(state.modes.currentModeId!==desired){
        await rpc.request('session/set_mode',{sessionId,modeId:desired},timeout);
        state.modes.currentModeId=desired;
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

export async function runAcp({provider,runtime,options,session,prompt,images=[],cwd,signal,contextTools,contextEnv,contextMcp,unattended,ephemeral,emit,setControl,roomDirs=[],knowledgeDirs=[],startupQueue=[]}){
  if(provider==='qoder'||provider==='qodercn')requireSelectedModel(provider,options);
  const antigravity=provider==='antigravity',profile=acpProfile(provider);
  const privateCalls=new Map(),publicCalls=new Set(),opaqueCalls=new Set();
  const completeDeferredName=/^(?:mcp__[\w-]+__[\w-]+|(?!mcp__)[A-Za-z][\w-]*)$/;
  const launchOptions=antigravity?{...options,additionalDirs:[...roomDirs,...knowledgeDirs]}:options;
  let active=false,canceled=false,state,resultText='',replacing=false;
  let kimiStatus,stopping,requestedModel=options.model,ready=false,contextUpdate,denied=false,denialFollowUps=0,nativeWork=false;
  const earlyContext=new Map();
  let inputId,steering=null,separateReply=false;
  const consumeInput=()=>{
    if(!inputId)return;
    const id=inputId;
    inputId=undefined;
    emit({type:'input-consumed',id});
  };
  const publishContext=update=>emit({type:'context',context:contextSample({usedTokens:update.used,windowTokens:update.size,
    model:currentModel(state)||requestedModel||null,basis:'acp-usage'})});
  const emitUsage=value=>{
    const usage=value?.usage??value?._meta?.usage??(antigravity?value?._meta?.antigravity?.usage:null);
    if(usage&&typeof usage==='object'&&!Array.isArray(usage))emit({type:'usage',usage:antigravity?{...usage,scope:'acp-turn'}:usage});
  };
  const approvals=nativeApprovals(provider,emit,unattended);
  const approvalPrefix=provider==='mcode'||antigravity?`acp-${randomUUID()}-`:'acp-';
  const rpc=acpConnection(provider,runtime,cwd,{onEvent(method,params){
    if((provider==='mcode'||antigravity)&&method==='$/cancel_request'){
      if(params?.requestId!=null)queueMicrotask(()=>approvals.expire(approvalPrefix+params.requestId));
      return;
    }
    steering?.observe(method,params);
    if(method!=='session/update')return;
    const update=params.update||{};
    if(update.sessionUpdate==='usage_update'&&[update.used,update.size].every(n=>Number.isSafeInteger(n)&&n>=0)){
      if(!state){
        // Some agents notify before the session/new response reveals its ID.
        if(earlyContext.size<16||earlyContext.has(params.sessionId))earlyContext.set(params.sessionId,update);
      }else if(params.sessionId===state.sessionId){
        if(ready)publishContext(update);
        else contextUpdate=update;
      }
    }
    if(!state||params.sessionId!==state.sessionId)return;
    if(active)consumeInput();
    if(update.sessionUpdate==='config_option_update')state.configOptions=update.configOptions;
    if(!active)return;
    emitUsage(update);
    if(['agent_message_chunk','agent_thought_chunk','tool_call','tool_call_update'].includes(update.sessionUpdate))nativeWork=true;
    if(update.sessionUpdate==='agent_message_chunk'&&update.content?.type==='text'){
      // A reply to guidance follows what the model had already said in this run.
      const text=(separateReply&&resultText.trim()?'\n\n':'')+update.content.text;
      separateReply=false;resultText+=text;
      emit({type:replacing?'replace':'delta',text});replacing=false;
    }
    if(update.sessionUpdate==='agent_thought_chunk'&&update.content?.type==='text')
      emit({type:'activity',item:{id:'acp-thought',kind:'thinking'},delta:update.content.text});
    if(['tool_call','tool_call_update'].includes(update.sessionUpdate)&&update.toolCallId){
      const id=update.toolCallId;
      const matched=computerToolIdentity(update)??profile?.artifactIdentity?.(update);
      const recorded=privateCalls.get(id);
      const status=toolStatus[update.status];
      if(matched||recorded){
        const identity=matched?.name==='MCP'&&recorded?recorded:matched??recorded;
        emit(redactNativeTool({type:'tool',id,...identity,status,summary:computerResultSummary(update.rawOutput??update.content)},privateCalls));
        return;
      }
      if(isDeferredTool(update)&&(!publicCalls.has(id)||update.sessionUpdate==='tool_call'))opaqueCalls.add(id);
      if(opaqueCalls.has(id)){
        const name=deferredToolName(update);
        // CodeBuddy sends a pending tool_call snapshot after the argument fragments.
        if(update.sessionUpdate!=='tool_call'||update.status!=='pending'||typeof name!=='string'||
           !completeDeferredName.test(name))return;
        opaqueCalls.delete(id);
      }
      if(profile?.deferredTools&&!publicCalls.has(id)&&!update.title)return;
      if(update.title)publicCalls.add(id);
      emit({type:'tool',id,...update.title?{name:update.title}:{},
        ...toolStatus[update.status]?{status:toolStatus[update.status]}:{},
        ...update.rawInput!==undefined?{input:update.rawInput}:{},
        ...update.rawOutput!==undefined||update.content!==undefined?{output:summarize(update.rawOutput??update.content)}:{}});
    }
  },onRequest(request){
    if(request.method!=='session/request_permission')return rpc.respondError(request.id,'星港没有启用此客户端能力');
    const {toolCall={},options=[]}=request.params||{};
    const id=approvalPrefix+request.id;
    if(isRetiredComputerTool(computerToolIdentity(toolCall)??privateCalls.get(toolCall.toolCallId))){
      const rejected=options.find(option=>option.kind==='reject_once')?.optionId;
      return rpc.respond(request.id,{outcome:rejected?{outcome:'selected',optionId:rejected}:{outcome:'cancelled'}});
    }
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
  }},contextEnv,launchOptions,contextMcp);
  const stop=()=>{
    if(stopping)return stopping;
    canceled=true;approvals.cancel();
    try{if(state)rpc.notify('session/cancel',{sessionId:state.sessionId});}catch{}
    stopping=rpc.close();
    return stopping;
  };
  const abort=()=>{stop().catch(()=>{});};
  const answer=(id,answer)=>{
    if(rpc.ended)throw new Error('该请求已失效');
    return approvals.answer(id,answer);
  };
  setControl({stop,answer,...antigravity?{inputMode:'queue',canSend:()=>active&&!canceled,steer(text,{id,images=[]}){
    if(!active||canceled)throw new Error('Antigravity 当前无法接收新输入');
    startupQueue.push({id,text,images});return {delivery:'queued'};
  }}:{}});
  signal?.addEventListener('abort',abort,{once:true});
  try{
    if(signal?.aborted)await stop();
    if(canceled)throw Object.assign(new Error('已停止'),{canceled:true});
    const init=await initialize(rpc);
    const supportsResume=!!init.agentCapabilities?.sessionCapabilities?.resume;
    const supportsLoad=!!init.agentCapabilities?.loadSession;
    if(session&&!supportsResume&&!supportsLoad)throw new Error('此 CLI 版本不能恢复原生会话。');
    const mcpServer=contextMcp&&!profile?.contextViaLaunch?(init.agentCapabilities?.mcpCapabilities?.http?contextMcp.http:antigravity?null:contextMcp.stdio):null;
    if(contextMcp&&(mcpServer||profile?.contextViaLaunch)&&init.agentCapabilities?.promptCapabilities?.image===true){
      contextTools?.enableThemePreviewImages?.();
    }
    const params={...sessionParams(cwd,mcpServer?[mcpServer]:[]),...session?{sessionId:session}:{}};
    const openSession=p=>rpc.request(!session?'session/new':supportsResume?'session/resume':'session/load',p,30000).catch(error=>{
      if(!session||!supportsResume||!supportsLoad||error.rpcCode!==-32601)throw error;
      return rpc.request('session/load',p,30000);
    });
    const info=await openSession(params).catch(error=>{
      if(!mcpServer||!/mcp|runtime identity/i.test(error.message))throw error;
      emit({type:'notice',text:'此 CLI 无法注册星港 MCP，本轮可使用随会话提供的星港工具命令。'});
      return openSession({...params,mcpServers:[]});
    }).catch(error=>{
      if(antigravity&&session&&error.rpcCode===-32002)error.antigravityLegacySession=true;
      throw error;
    });
    state={...info,sessionId:info?.sessionId||session,provider};
    if(typeof state.sessionId!=='string'||!state.sessionId)throw new Error('CLI 没有返回会话 ID。');
    contextUpdate=earlyContext.get(state.sessionId);earlyContext.clear();
    if(requestedModel&&currentModel(state)&&requestedModel!==currentModel(state))contextUpdate=undefined;
    let effort=options.effort;
    if(profile?.selectModel&&requestedModel){
      const selected=profile.selectModel(requestedModel,{
        models:modelRows(state).map(row=>({id:row.value??row.modelId})),
        efforts:choices(configFor(state,'effort')).map(row=>row.value),
      });
      requestedModel=selected.model;
      effort||=selected.effort;
    }
    if(!profile?.startsWithConfig||configFor(state,'model')||state.models)await setConfig(rpc,state,'model',requestedModel);
    const launchEffort=provider==='copilot'&&copilotEfforts.includes(effort);
    if(configFor(state,'effort')||!profile?.startsWithConfig&&!launchEffort)await setConfig(rpc,state,'effort',effort);
    if(profile?.getMode){
      const mode=profile.getMode(options);
      if(!profile.allowImplicitAuto||mode!=='auto'||configFor(state,'permission')||state.modes?.availableModes?.length)
        await setConfig(rpc,state,'permission',mode);
    }
    else if(provider==='mcode')await setMcodePermissions(rpc,state,options.permissionMode);
    else if(!profile?.startsWithConfig||configFor(state,'permission')||state.modes)await setConfig(rpc,state,'permission',options.permissionMode);
    const chosenPolicy=options.allowAll;
    if(profile?.toolPolicy&&chosenPolicy){
      if(!profile.toolPolicy.values.includes(chosenPolicy))throw new Error('Copilot 权限设置无效。');
      if(readToolPolicy(state.configOptions,profile.toolPolicy)!==chosenPolicy){
        const updated=await rpc.request('session/set_config_option',{sessionId:state.sessionId,configId:profile.toolPolicy.id,value:chosenPolicy},15000);
        state.configOptions=updated?.configOptions;
        if(readToolPolicy(state.configOptions,profile.toolPolicy)!==chosenPolicy)throw new Error('Copilot 未确认工具权限。');
      }
    }
    const model=currentModel(state)||requestedModel;
    emit({type:'session',id:state.sessionId,model,ephemeral:ephemeral||!supportsLoad&&!supportsResume});
    ready=true;
    if(contextUpdate)publishContext(contextUpdate);
    if(canceled)throw Object.assign(new Error('已停止'),{canceled:true});
    if(images.length&&!init.agentCapabilities?.promptCapabilities?.image)throw new Error('当前 CLI 不支持图片输入。');
    active=true;
    if(antigravity)emit({type:'input-state'});
    const acceptsImages=!!init.agentCapabilities?.promptCapabilities?.image;
    if(profile?.steer&&profile.steer.supported?.(init)!==false){
      steering=createSteering({rpc,spec:profile.steer,sessionId:state.sessionId,onUsage:emitUsage,
        onDelivered(id){separateReply=true;emit({type:'input-consumed',id});},
        onUnsupported(){if(!canceled)setControl({stop,answer});}});
      setControl({stop,answer,inputMode:'steer',canSend:()=>active&&!canceled,async steer(text,input){
        if(!active||canceled)throw new Error('当前任务已结束');
        if(input.images?.length&&!acceptsImages)throw new Error('当前 CLI 不支持图片输入。');
        return steering.steer(text,input);
      }});
    }
    let nextPrompt=prompt,turnImages=images;
    for(;;){
      denied=false;
      if(provider==='kimi')kimiStatus=observeKimiTurn({sessionId:state.sessionId,env:{...process.env,...runtime.env,...contextEnv},emit});
      steering?.begin();
      const request=rpc.request('session/prompt',{sessionId:state.sessionId,prompt:[{type:'text',text:nextPrompt},
        ...turnImages.map(image=>({type:'image',data:image.data,mimeType:image.mime}))]},24*60*60*1000);
      let result=await (kimiStatus?kimiStatus.result(request):request);
      emitUsage(result);
      if(steering&&result?.stopReason&&!['cancelled','refusal'].includes(result.stopReason))result=await steering.settle(result);
      if(provider==='mcode'||antigravity)approvals.cancel();
      if(canceled||result?.stopReason==='cancelled')throw Object.assign(new Error('已停止'),{canceled:true});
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
      let next=steering?.next();
      const guided=!!next;
      if(guided)separateReply=true;
      else if(antigravity&&denied&&!resultText.trim()&&result.stopReason==='end_turn'&&denialFollowUps<DENIED_FOLLOW_UPS){
        denialFollowUps++;
        emit({type:'notice',text:'无人值守工位已拒绝审批请求，正在请 Antigravity 继续。'});
        next={text:DENIED_FOLLOW_UP};
      }else if(antigravity&&startupQueue.length)next=startupQueue.shift();
      else if(result.stopReason==='end_turn'){
        const followUp=companionWaitFollowUp(contextTools,emit);
        if(followUp)next={text:followUp.prompt};
      }
      if(!next){
        if(!resultText.trim())throw new Error(`CLI 未输出文字回复（${result.stopReason}）。`);
        emit({type:'final-answer',text:resultText});
        break;
      }
      kimiStatus?.close();kimiStatus=null;
      nextPrompt=next.text;turnImages=next.images||[];inputId=next.id;
      if(!guided){resultText='';replacing=true;}
      if(turnImages.length&&!init.agentCapabilities?.promptCapabilities?.image)throw new Error('当前 CLI 不支持图片输入。');
    }
  }catch(error){
    if(canceled)throw Object.assign(new Error('已停止',{cause:error}),{canceled:true});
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
    active=false;approvals.cancel();
    signal?.removeEventListener('abort',abort);
    await (stopping||rpc.close());
  }
}
