import semver from 'semver';
import {antigravityModelSelection} from '../antigravity-model.mjs';
import {antigravityArtifactIdentity,computerNames,exactComputerToolIdentity} from '../redacted-mcp.mjs';
import {createComputerAgent} from './antigravity-profile.mjs';
import {isCustomAcpProviderId} from '../provider-ids.mjs';
import {codexPermissionSelection} from '../codex-permissions.mjs';

export const COMPUTER_MODE_UNSUPPORTED='当前权限模式不支持电脑操作，请换一种权限模式。';
export const COMPUTER_PARTNER_UNSUPPORTED='当前伙伴暂不支持电脑操作。';
// One rule: a partner that can write files may use the mouse and keyboard; one that cannot, may not.
export const COMPUTER_READ_ONLY_UNSUPPORTED='当前模式不能修改文件，因此不能操作电脑。请换一种可写入的权限模式。';
const untested=cli=>cli+' 未经实测，暂不开放电脑操作。';

export function computerAuthorizationError(reason){
  return Object.assign(new Error(`电脑操作授权已失效（${reason}），请重新授权后再发送。`),{
    status:409,code:'computer_authorization_changed',beforeLaunch:true,
  });
}

// Each entry describes a transport and the behavior tested with a real native turn.
// A compatible build uses stricter gateway approval rules in ask modes.
// autoApprove names the modes where the user already waived per-call approval for
// the partner's own tools (shell included). The gateway follows that choice.
const permissionMode=options=>options.permissionMode??'default';
const acpPermissionMode=options=>options.permissionMode||'default';
const modeIn=(...modes)=>options=>modes.includes(options.permissionMode);
const codexMode=options=>{
  try{const {permissionMode,sandbox}=codexPermissionSelection(options);return sandbox==='read-only'?'read-only':permissionMode;}
  catch{return 'invalid';}
};
const antigravityMode=options=>options.mode==='auto'&&options.sandbox===false?'default':options.mode;
const toolList=(mode,prefix='')=>[...computerNames].map(name=>prefix+name).join('、')+
  (mode==='controls'?'（仅调节带 range 的控件或使用 Excel 地址选区，不接受坐标拖动）':'');
const acpDefaults={
  toolAddress:(name,mode)=>`本轮电脑工具位于 MCP 服务器 ${name}，工具名前缀为 mcp__${name}__。先用 computer_inspect 查看窗口。本轮工具有 ${toolList(mode)}。\n\n`,
};
function acpProfile({acp,...profile}){
  return {path:'acp',transport:'headers',permissionMode,...profile,acp:{...acpDefaults,...acp}};
}
function standardAcp({ask,auto=[],acp,...profile}){
  return acpProfile({
    verifiedVersions:[],compactName:true,modes:[...ask,...auto],
    permissionMode:acpPermissionMode,autoApprove:modeIn(...auto),resolveAcpDefaults:true,controlsOnly:true,
    ...profile,acp:{observeEffectiveMode:true,freshSession:true,omitContextTools:true,...acp},
  });
}
const qoderProfile={
  pendingVersions:['1.1.107'],ask:['default','acceptEdits'],readOnlyModes:['plan'],auto:['auto','yolo'],
  permissionMode:options=>options.permissionMode==='bypassPermissions'?'yolo':acpPermissionMode(options),
  routedModel:/^(?:auto|fast|(?:[a-z]+model)_latest)$/,
  acp:{
    launchArgs:['--disallowed-tools','Agent,Workflow'],
    permissionAliases:{yolo:['yolo','bypassPermissions','bypass_permissions']},
    childMetadataNamespace:'qoder',
    exactIdentity:event=>exactComputerToolIdentity(event,'qoder'),
    toolAddress:(name,mode)=>`本轮电脑操作工具位于 MCP 服务器 ${name}。先使用 mcp_get 查找该服务器的 computer_inspect，再用 mcp_call 调用。本轮可用工具有 ${toolList(mode)}。\n\n`,
  },
};
const acpModeUri='https://agentclientprotocol.com/protocol/session-modes#';
const customEditModes=['acceptEdits','accept_edits','auto-edit','accept-edits'];
// A custom process never receives a live desktop MCP server. It proposes one
// action at a time to the host using its primary ACP session.
const customAcpProfile=standardAcp({label:'自定义 ACP',cli:'自定义 ACP',ask:['default','acceptEdits'],readOnlyModes:['plan'],
  permissionMode:options=>options.permissionMode||(customEditModes.includes(options.computerNativeMode)?'acceptEdits':'default'),
  transport:'direct',approveInspect:true,acp:{hostActions:true,permissionAliases:{
    default:['default','ask','agent','build',acpModeUri+'agent','normal','standard','interactive','code'],
    acceptEdits:customEditModes,
  }}});
const transportProfiles=new Map([
  // Codex plan mode plans first and then works, so it stays available; the read-only sandbox does not.
  ['codex',{path:'app-server',transport:'process-env',label:'ChatGPT',goal:options=>options.mode==='goal',
    nativeVersionCheck:true,modes:['ask','auto-review','full-access'],readOnlyModes:['read-only'],permissionMode:codexMode,
    autoApprove:modeIn('full-access','auto-review')}],
  // DSH runs a scoped SDK extension. Its protocol and live identity are checked
  // instead of comparing the CLI/desktop build number with a release list.
  ['deepseek',{path:'dsh',transport:'direct',label:'DeepSeek',cli:'DeepSeek Harness',
    compactName:true,omitContextTools:true,permissionMode:options=>options.computerNativeMode,
    bindingPolicy:options=>JSON.stringify([options.provider,options.computerSandbox,options.computerToolPolicy]),
    // "never" alone rejects escalation. Only explicit full access or the
    // native Auto reviewer is an automatic mode for the authorized window.
    autoApprove:options=>options.computerSandbox==='danger-full-access'&&
      (options.computerNativeMode==='auto'||options.computerNativeMode==='danger-full-access'&&options.computerToolPolicy==='never')}],
  ['claude',{path:'sdk',transport:'headers',label:'Claude',cli:'Claude Code',verifiedVersions:['2.1.337'],
    catalog:true,modes:['default','acceptEdits','auto','bypassPermissions'],readOnlyModes:['plan'],permissionMode,
    autoApprove:modeIn('auto','bypassPermissions')}],
  ['antigravity',acpProfile({label:'Gemini',cli:'agy',verifiedVersions:['1.6.0'],
    catalog:true,nativeAcp:true,compactName:true,modes:['default','accept-edits','auto'],readOnlyModes:['plan'],
    // agy keeps its working mode separate from the tool permission switch.
    permissionMode:options=>antigravityMode(options)??'default',
    autoApprove:options=>options.permissionMode==='allow-all',
    selectModel:antigravityModelSelection,
    acp:{
      createAgent:createComputerAgent,artifactIdentity:antigravityArtifactIdentity,
      toolAddress:(name,mode)=>`本轮电脑操作的 MCP 服务器名为 ${name}。用 call_mcp_tool 调用这个服务器。computer_inspect 的 Arguments 是空对象。computer_write_text 填空白字段只传 token 和 text。追加或替换须有 editModes 并传 mode 和 expected 原文。普通单击控件只传 token。本轮工具有 ${toolList(mode)}。\n\n`,
      exactIdentity:event=>exactComputerToolIdentity(event,'antigravity'),
      childMetadataNamespace:'antigravity',
      permissionAliases:{auto:['auto','default'],'accept-edits':['accept-edits','acceptEdits','auto_edit','accept_edits']},
      getMode:antigravityMode,allowImplicitAuto:true,
    }})],
  ['codebuddy',acpProfile({label:'Hunyuan',cli:'CodeBuddy',verifiedVersions:['2.191.2'],
    modes:['default','acceptEdits','auto','bypassPermissions'],readOnlyModes:['plan'],permissionMode,
    autoApprove:modeIn('auto','bypassPermissions'),blockedModel:/deepseek/i,blockedCompanions:['default_deepseek'],
    acp:{
      launchArgs:['--tools','ToolSearch,DeferExecuteTool','--disallowedTools','Agent,Task,TaskOutput','--subagent-permission-mode','dontAsk'],
      launchEnv:{CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'},
      exactIdentity:event=>exactComputerToolIdentity(event,'codebuddy'),
      childMetadataKey:'codebuddy.ai/parentToolCallId',deferredTools:true,startsWithConfig:true,contextViaLaunch:true,
      optionalAgentVersion:true,isolationEvidence:{capabilities:{multitaskSupport:false},config:{multitask:[false,'false','False']}},
      toolAddress:(name,mode)=>`本轮电脑操作工具使用 mcp__${name}__ 前缀。请通过 ToolSearch 加载该前缀的 ${toolList(mode)}。历史中的名称和控件 token 在本轮已经失效。\n\n`,
    }})],
  ['qwen',standardAcp({
    label:'千问',cli:'Qwen Code',pendingVersions:['0.29.1'],pendingReason:untested('Qwen Code'),
    ask:['default','auto-edit'],auto:['auto','yolo'],
    acp:{
      launchArgs:['--exclude-tools','agent','background_agent','workflow','spawn_agent','collaborate','team_create',
        'list_agents','send_message','task_stop','cron_create','cron_delete','cron_list','loop_wakeup','monitor','-e','none'],
      launchEnv:{QWEN_CODE_DISABLE_WORKFLOWS:'1',QWEN_CODE_ENABLE_WORKFLOWS:'0',
        QWEN_CODE_ENABLE_AGENT_TEAM:'0',QWEN_CODE_ENABLE_AGENT_COLLABORATION:'0'},
      exactIdentity:event=>exactComputerToolIdentity(event,'qwen'),
    },
  })],
  ['qoder',standardAcp({...qoderProfile,label:'Qoder',cli:'Qoder CLI',loginCommand:'qoder login',pendingReason:untested('Qoder 国际版')})],
  ['qodercn',standardAcp({...qoderProfile,label:'Qoder CN',cli:'Qoder CLI CN',loginCommand:'qodercn login',
    verifiedVersions:['1.1.107'],pendingVersions:[],visionModels:['qmodel_latest']})],
  ['grok',standardAcp({
    label:'Grok',cli:'Grok Build',verifiedVersions:['1.0.92'],visionModels:['grok-4.7'],ask:['default','acceptEdits'],
    acp:{
      launchArgs:['--no-subagents','--disallowed-tools','workflow,Workflow'],launchArgsBeforeCommand:true,optionalAgentVersion:true,workMode:'default',
      launchEnv:{GROK_WORKFLOWS:'0'},
      requestingSessionKey:'x.ai/requestingSessionId',
      exactIdentity:event=>exactComputerToolIdentity(event,'grok'),
      toolAddress:(name,mode)=>`本轮电脑工具使用 ${toolList(mode,name+'__')}。\n\n`,
    },
  })],
  ['opencode',standardAcp({
    label:'OpenCode',cli:'OpenCode',pendingVersions:['2.4.5'],pendingReason:untested('OpenCode'),ask:['build'],readOnlyModes:['plan'],
    // The native default model is a vendor routing alias: it is bound as observed and shown as routed.
    routedDefault:true,
    permissionMode:options=>options.permissionMode==='plan'?'plan':
      !options.permissionMode||options.permissionMode==='default'?'build':options.permissionMode,
    acp:{
      permissionAliases:{default:['build'],build:['build'],plan:['plan']},
      childMetadataNamespace:'opencode',
      launchEnv:{OPENCODE_CONFIG_CONTENT:JSON.stringify({permissions:[{action:'subagent',resource:'*',effect:'deny'}]})},
      toolAddress:(name,mode)=>`本轮电脑操作的 MCP 服务器是 ${name}，使用该服务器中的 ${toolList(mode)}。在 Code Mode 中通过该服务器命名空间下的 execute 调用。\n\n`,
    },
  })],
  ['copilot',standardAcp({label:'Copilot',cli:'Copilot CLI',pendingVersions:['1.0.121'],pendingReason:untested('Copilot CLI'),visionModels:['auto'],
    ask:['default','agent','autopilot',acpModeUri+'agent',acpModeUri+'autopilot'],
    autoApprove:options=>['on','auto'].includes(options.computerToolPolicy),routedModel:/^auto$/,
    acp:{toolPolicy:{id:'allow_all',values:['off','auto','on'],followsWorkMode:true},
      permissionAliases:{default:[acpModeUri+'agent','default','agent'],agent:[acpModeUri+'agent','agent'],
        autopilot:[acpModeUri+'autopilot','autopilot'],plan:[acpModeUri+'plan','plan']},
      launchArgs:['--no-experimental','--disable-builtin-mcps','--excluded-tools','search_code_subagent'],
      serverToolArgs:name=>['--available-tools',...[...computerNames].map(tool=>`${name}-${tool}`)],
      exactIdentity:event=>exactComputerToolIdentity(event,'copilot'),permissionFromCallEvent:true,
      toolAddress:(name,mode)=>`本轮工具位于 MCP 服务器 ${name}。使用 ${toolList(mode,name+'-')}。\n\n`,
      childMetadataNamespace:'github.com/copilot'},
  })],
  // Tested on 0.34.0: its Agent sub-agent reaches the turn's MCP tools, the permission request carries no
  // child identity, and ACP offers no way to disable the tool. Closed until that changes.
  ['kimi',standardAcp({label:'Kimi',cli:'Kimi Code CLI',pendingVersions:['0.34.0'],ask:['default'],readOnlyModes:['plan'],
    unsupportedReason:'Kimi Code CLI 的子代理能调用电脑工具，且无法在 ACP 中关闭或区分，暂不开放电脑操作。',
    loginCommand:'kimi acp --login',acp:{toolAddress:(name,mode)=>`先使用 select_tools 加载 ${name} 中的 ${toolList(mode)}。\n\n`}})],
  ['mcode',standardAcp({label:'MiniMax',cli:'MiniMax Code',pendingVersions:['0.8.4'],pendingReason:untested('MiniMax Code'),
    ask:['default'],auto:['auto','bypassPermissions'],loginCommand:'mcode login',
    acp:{workMode:'default',toolPolicy:{id:'permissionMode',values:['default','auto','bypassPermissions'],select:options=>options.permissionMode},
      childMetadataNamespace:'minimax-code'}})],
  ['zcode',{path:'zcode',transport:'headers',label:'ZCode',cli:'ZCode',verifiedVersions:[],pendingVersions:['0.18.0'],
    modes:['build','guarded','edit','yolo'],permissionMode:options=>options.permissionMode||'build',autoApprove:modeIn('yolo'),
    pendingReason:untested('ZCode'),compactName:true,omitContextTools:true}],
  // Ollama has no file or shell tools in StarPort, so it cannot use the mouse and keyboard either.
  ['ollama',{path:'direct',transport:'direct',label:'Ollama',cli:'Ollama',
    unsupportedReason:'Ollama 在星港中不能修改文件，因此不能操作电脑。',
    modes:['default'],permissionMode:()=> 'default',approveInspect:true,controlsOnly:true,omitContextTools:true,
    observationNotice:'本地模型识图能力有限。'}],
]);

export const computerCapability=provider=>transportProfiles.get(provider)??(isCustomAcpProviderId(provider)?customAcpProfile:undefined);

export function computerModelMatches(provider,authorized,actual){
  return typeof authorized==='string'&&authorized.length>0&&actual===authorized&&
    !computerCapability(provider)?.blockedModel?.test(actual);
}

export function computerMode(provider,options={},capability=computerCapability(provider)){
  return capability?.permissionMode?.(options)??permissionMode(options);
}

export function computerApproval(provider,options={},capability=computerCapability(provider)){
  const effective=capability?.resolveAcpDefaults?{...options,permissionMode:computerMode(provider,options,capability)}:options;
  return capability?.autoApprove?.(effective)===true?'auto':'ask';
}

export const computerGoal=(provider,options)=>computerCapability(provider)?.goal?.(options||{})===true;

export function computerModelId(provider,value,catalog){
  const model=typeof value==='string'?value.trim():'';
  const rows=[...(catalog?.models||[]),...(catalog?.hiddenModels||[])];
  const exact=rows.find(row=>row.id===model);
  if(exact?.resolvedModel)return exact.resolvedModel;
  return computerCapability(provider)?.selectModel?.(model,{models:rows}).model??model;
}

export function computerCliVersion(version){
  const line=String(version??'').trim().split(/\r?\n/,1)[0];
  const copilot=/^GitHub Copilot CLI (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.$/.exec(line);
  return copilot?.[1]??/^(?:grok |opencode v?)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(?:\s+\((?:Claude Code|[a-f0-9]{7,40})\))?$/.exec(line)?.[1];
}

export const COMPUTER_COMPATIBILITY_RULES=9;

export function computerVersionStatus(capability,version){
  if(capability?.path==='app-server'&&capability.nativeVersionCheck===true)return 'verified';
  if(!Array.isArray(capability?.verifiedVersions))return 'unavailable';
  const reported=computerCliVersion(version);
  if(capability.verifiedVersions.includes(reported))return 'verified';
  if(capability.pendingVersions?.includes(reported))return 'pending';
  if(!reported||!semver.valid(reported)||semver.prerelease(reported))return 'unavailable';
  return capability.verifiedVersions.some(verified=>semver.valid(verified)&&!semver.prerelease(verified)&&
    semver.major(verified)===semver.major(reported)&&(semver.major(reported)!==0||semver.minor(verified)===semver.minor(reported))&&
    semver.gt(reported,verified))
    ?'candidate':'unavailable';
}

export function computerSupport({provider,version,options,nativeAcp,companionId,profileReady=true,installed,loggedIn,temporarilyUnavailable,capability=computerCapability(provider)}){
  if(!capability||capability.blockedCompanions?.includes(companionId)||capability.blockedModel?.test(options?.model||''))
    return {supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
  if(capability.unsupportedReason)return {supported:false,reason:capability.unsupportedReason};
  if(capability.goal?.(options||{})===true)return {supported:false,reason:'目标模式暂不支持电脑操作。'};
  if(loggedIn===false)
    return {supported:false,reason:capability.loginCommand?'CLI 未登录，请在终端运行 '+capability.loginCommand+'。':'CLI 未登录，请在终端完成登录。'};
  if(installed===false||temporarilyUnavailable||capability.nativeAcp&&(!nativeAcp||!profileReady))
    return {supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
  if(capability.path==='dsh'){
    if(typeof options?.provider!=='string'||!options.provider.trim()||typeof options.model!=='string'||!options.model.trim())
      return {supported:false,reason:'请先选择 DeepSeek 模型服务和模型。'};
    if(!options.computerNativeMode)return {supported:false,checking:true,reason:'正在检测 CLI 电脑操作兼容性…'};
    if(options.computerSandbox==='read-only')return {supported:false,reason:COMPUTER_READ_ONLY_UNSUPPORTED};
    if(!['workspace-write','danger-full-access'].includes(options.computerSandbox)||
       !['ask','never'].includes(options.computerToolPolicy)||!['controls','image'].includes(options.computerObservation))
      return {supported:false,reason:COMPUTER_MODE_UNSUPPORTED};
    return {supported:true,compatibility:'native'};
  }
  const mode=computerMode(provider,options,capability);
  if(capability.readOnlyModes?.includes(mode))return {supported:false,reason:COMPUTER_READ_ONLY_UNSUPPORTED};
  if(capability.modes&&!capability.modes.includes(mode))
    return {supported:false,reason:COMPUTER_MODE_UNSUPPORTED};
  if(capability.acp?.hostActions)return {supported:false,compatibility:'pending',retryable:true,
    reason:'请在电脑操作中检测自定义 ACP，再选择窗口。'};
  const status=computerVersionStatus(capability,version);
  if(status==='verified')return {supported:true,compatibility:capability.path==='app-server'?'native':'verified'};
  if(status==='pending')return {supported:false,compatibility:'pending',checkLogin:!!capability.loginCommand,
    reason:capability.pendingReason??untested(capability.cli)};
  if(status==='candidate'){
    if(capability.path==='sdk')return {supported:false,compatibility:'pending',reason:'Claude CLI 待行为验收：SDK 不报告完整的原生隔离配置。'};
    if(!Object.keys(capability.acp?.isolationEvidence?.config??{}).length)
      return {supported:false,compatibility:'pending',reason:'CLI 待行为验收：无法确认原生受限代理配置。'};
    return {supported:false,probeRequired:true,reason:'正在检测 CLI 电脑操作兼容性…'};
  }
  const versions=capability.verifiedVersions?.join('、');
  return {supported:false,reason:`当前 ${capability.cli} 版本需要更新适配器。${versions?`已验收版本：${versions}。`:''}`};
}
