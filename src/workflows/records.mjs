// Validation for companions, workflows and triggers, and the tool options a desk runs with.
import { hasGearModel } from '../run-model.mjs';
import { sanitizeBondPack } from '../../public/world/engine/bond-pack.js';
import { PROVIDERS, providerDefinition, validateOptions } from '../providers.mjs';
import { isCustomAcpProviderId, isProviderId } from '../provider-ids.mjs';
import { fail, text, slug, newId } from './common.mjs';

// Unattended desks must never wait for a person: anything that still asks is
// declined automatically. A companion picks its tool's own 工作方式; these presets
// are the older three-level setting, kept for older companions and the planner.
export const ACCESS={
  readonly:{claude:{permissionMode:'dontAsk'},codex:{mode:'chat',permissionMode:'read-only'},antigravity:{mode:'auto',permissionMode:'configured',sandbox:true},
    grok:{permissionMode:'plan'},kimi:{permissionMode:'plan'},qwen:{permissionMode:'plan'},codebuddy:{permissionMode:'plan'},qoder:{permissionMode:'default'},qodercn:{permissionMode:'default'},mcode:{permissionMode:'plan'},zcode:{permissionMode:'plan'},
    deepseek:{},ollama:{}},
  workspace:{claude:{permissionMode:'acceptEdits'},codex:{mode:'chat',permissionMode:'ask'},antigravity:{mode:'accept-edits',permissionMode:'configured',sandbox:true},qoder:{permissionMode:'acceptEdits'},qodercn:{permissionMode:'acceptEdits'},mcode:{permissionMode:'default'},deepseek:{},ollama:{}},
  full:{claude:{permissionMode:'bypassPermissions'},codex:{mode:'chat',permissionMode:'full-access'},antigravity:{mode:'accept-edits',permissionMode:'allow-all',sandbox:false},
    grok:{permissionMode:'bypassPermissions'},kimi:{permissionMode:'yolo'},qwen:{permissionMode:'yolo'},codebuddy:{permissionMode:'bypassPermissions'},qoder:{permissionMode:'bypassPermissions'},qodercn:{permissionMode:'bypassPermissions'},mcode:{permissionMode:'bypassPermissions'},zcode:{permissionMode:'yolo'},
    deepseek:{},ollama:{}}
};
// Every vendor that exposes a work mode or permission gets the same desk controls.
// Missing this list previously made CodeBuddy/Kimi/Qwen/Grok/ZCode settings disappear
// from companion dialogs and from collaboration desks.
const acpAccess={readonly:{permissionMode:'plan'},workspace:{permissionMode:'acceptEdits'},full:{permissionMode:'bypassPermissions'}};
for(const [access,options] of Object.entries(acpAccess)){
  for(const id of ['opencode','copilot'])ACCESS[access][id]=options;
}
export const accessFor=(access,provider)=>ACCESS[access]?.[provider]??(isCustomAcpProviderId(provider)?acpAccess[access]:undefined);

const DESK_KEYS=Object.fromEntries(Object.keys(PROVIDERS).map(provider=>[provider,
  (PROVIDERS[provider].fields||[]).map(field=>field.key).filter(key=>['mode','permissionMode','sandbox'].includes(key))]));
const INHERIT_KEYS=new Set(['permissionMode']);
const UNATTENDED={
  claude:{default:'需要审批的操作会被自动拒绝。',plan:'只读分析，不修改文件、不运行命令。',dontAsk:'只做原工具规则已允许的操作，其余直接拒绝。',
    acceptEdits:'可编辑工作目录里的文件；运行命令（如 Python）仍需审批，会被自动拒绝。','bypassPermissions':'尽量直接执行；仍需服从系统权限与原工具限制。'},
  codex:{'read-only':'只读取文件、运行只读命令，不修改工作目录。',ask:'在工作目录内读写、运行命令；需要额外权限的操作会被自动拒绝。',
    'auto-review':'由 Codex 自动审核；无人值守时仍可能被拒绝。','full-access':'尽量直接执行；仍需服从系统与组织策略。'},
  antigravity:{configured:'按原工具的权限规则执行；需要审批的操作会被拒绝。','allow-all':'尽量直接执行；终端沙箱仍按下方开关生效。'},
  grok:{plan:'只读分析，不修改文件、不运行命令。','bypassPermissions':'尽量直接执行；仍需服从系统权限与原工具限制。'},
  kimi:{plan:'只读分析，不修改文件、不运行命令。',yolo:'尽量直接执行；仍需服从系统权限与原工具限制。'},
  qwen:{plan:'只读分析，不修改文件、不运行命令。','auto-edit':'可编辑工作目录里的文件；其余操作仍受原工具规则限制。',yolo:'尽量直接执行；仍需服从系统权限与原工具限制。'},
  codebuddy:{plan:'只读分析，不修改文件、不运行命令。','acceptEdits':'可编辑工作目录里的文件；其余操作仍受原工具规则限制。',
    'bypassPermissions':'尽量直接执行；仍需服从系统权限与原工具限制。'},
  qoder:{default:'需要审批的操作会被自动拒绝。',acceptEdits:'可编辑工作目录里的文件；其余操作仍受原工具规则限制。'},
  qodercn:{default:'需要审批的操作会被自动拒绝。',acceptEdits:'可编辑工作目录里的文件；其余操作仍受原工具规则限制。'},
  mcode:{default:'需要审批的操作会被自动拒绝。',plan:'内置写入工具仅可修改会话计划文件。需要审批的操作会被自动拒绝。',
    auto:'由 MiniMax Code 自动判断权限；仍需审批的操作会被自动拒绝。',bypassPermissions:'尽量直接执行；仍需服从系统权限与原工具限制。'},
  zcode:{plan:'只读分析，不修改文件、不运行命令。',edit:'可编辑工作目录里的文件；其余操作仍受原工具规则限制。',yolo:'尽量直接执行；仍需服从系统权限与原工具限制。'}
};
export const DESK_FIELDS=Object.fromEntries(Object.entries(DESK_KEYS).map(([provider,keys])=>[provider,keys.map(key=>{
  const field=PROVIDERS[provider].fields.find(item=>item.key===key),notes=UNATTENDED[provider]||{};
  let choices=field.choices;
  if(provider==='codex'&&key==='mode')choices=choices.filter(choice=>choice.value!=='goal');
  if(provider==='codex'&&key==='permissionMode')choices=[{value:'read-only',label:'只读'},...choices];
  return {key,label:field.label,type:field.type,default:ACCESS.readonly[provider]?.[key],inherit:INHERIT_KEYS.has(key),
    ...(choices?{choices:choices.map(choice=>notes[choice.value]?{...choice,description:notes[choice.value]}:choice)}:{})};
})]));
for(const provider of Object.values(PROVIDERS)){
  if(provider.fastMode)DESK_FIELDS[provider.id].push({key:'fastMode',label:'快速模式',type:'checkbox',default:false,inherit:true});
}
export const deskFieldsFor=provider=>DESK_FIELDS[provider]||(isCustomAcpProviderId(provider)?DESK_FIELDS.opencode:[]);
export const DEFAULT_PLANNERS=[];

export function mainDeskModel(chat){
  const provider=chat.provider;
  const options=chat.options?.[provider]??chat.options??{};
  return {provider,model:options.model||chat.options?.model||'',effort:'',
    ...(provider==='deepseek'&&(options.provider||options.service)?{service:options.provider||options.service}:{})};
}

// A companion's stored 工作方式. An empty permission value means “follow the tool's
// global permission”; resolve=true turns that into the concrete value used by a desk.
export function companionOptions(provider,options,access='readonly',{defaults={},resolve=false}={}){
  if(options!=null&&(typeof options!=='object'||Array.isArray(options)))throw fail('工作方式格式无效');
  if(resolve&&options!=null&&['codex','antigravity'].includes(provider)){
    defaults={...defaults,mode:defaults.mode??(provider==='codex'?'chat':'auto')};
  }
  const preset=accessFor(access,provider)??(access==='workspace'?{}:accessFor('readonly',provider))??{},result={};
  for(const field of deskFieldsFor(provider)){
    let value=options==null?preset[field.key]:Object.hasOwn(options,field.key)?options[field.key]:undefined;
    if(field.key==='fastMode'&&(value===undefined||value===''||value===null)&&(!resolve||defaults.fastMode!==true))continue;
    if(value===undefined||value===''||value===null){
      if(resolve)value=defaults[field.key]??preset[field.key]??field.default??field.choices?.[0]?.value;
      else if(field.inherit)value='';
      else if(value===undefined)continue;
    }
    if(provider==='codex'&&field.key==='permissionMode'&&value==='ask'&&
      (options?.sandbox??(resolve&&(!options?.permissionMode)?defaults.sandbox:undefined))==='read-only')value='read-only';
    if(field.type==='select'){
      if(field.inherit&&value===''){result[field.key]='';continue;}
      if(!field.choices.some(choice=>choice.value===value))throw fail(`${field.label}选项无效`);
    }
    if(field.type==='checkbox'&&typeof value!=='boolean')throw fail(`${field.label}格式无效`);
    result[field.key]=value;
  }
  if(provider==='codex'&&result.permissionMode==='auto-review'&&
    (options?.sandbox??(resolve&&!options?.permissionMode?defaults.sandbox:undefined))==='read-only')result.sandbox='read-only';
  return result;
}
// This predicate preserves room permission intent across providers.
// A native planning mode may still write its own plan file.
export function isReadOnlyRoomConfig(config,origin){
  if(config.readOnlyLocked===true)return true;
  const {permissionMode,mode,sandbox}=config.options??{};
  if(origin==='mcode')return permissionMode==='plan'||config.access==='readonly'&&config.options==null;
  return mode==='plan'||sandbox==='read-only'||['read-only','plan','dontAsk'].includes(permissionMode)||
    (config.access==='readonly'&&(config.options==null||['ollama','deepseek'].includes(origin)||
      ((origin==='qoder'||origin==='qodercn')&&permissionMode==='default')||
      (origin==='antigravity'&&permissionMode==='configured'&&sandbox===true)));
}

export function retargetRoomPermissions(config,origin,provider){
  if(isReadOnlyRoomConfig(config,origin)){
    Object.assign(config,{access:'readonly',permissionProvider:provider,readOnlyLocked:true,
      options:companionOptions(provider,null,'readonly')});
  }else{
    for(const key of ['options','access','permissionProvider','readOnlyLocked'])delete config[key];
  }
}

// Match recognizable native IDs without reserving broad prefixes used by custom models.
const GEAR_MODEL_TOOLS=[
  [/^gpt-\d+(?:\.\d+)?(?:-(?:codex(?:-mini|-max)?|sol|astra|luna|neon|mini|nano|pro|turbo))?(?:-\d{4}-\d{2}-\d{2})?$/i,['codex']],
  [/^claude-(?:opus|sonnet|haiku|fable)-\d+(?:-\d{1,2})?(?:-\d{8})?(?:\[1m\])?$/i,['claude','antigravity']],
  [/^gemini-\d+(?:\.\d+)?-(?:pro|flash(?:-lite)?)(?:-(?:low|medium|high|preview))?$/i,['antigravity']],
  [/^deepseek-(?:flash|pro|chat|reasoner)$/i,['deepseek','codebuddy','ollama']]
];

export function gearFields(raw,provider){
  const model=text(raw.model,200,'模型');
  const effort=text(raw.effort,100,'思考强度');
  if(effort&&!/^[\w-]+$/.test(effort))throw fail('思考强度格式无效');
  const qualifier=model.match(/^([\w-]+)\//)?.[1];
  const knownTools=GEAR_MODEL_TOOLS.find(([pattern])=>pattern.test(model))?.[1];
  const multiVendor=isCustomAcpProviderId(provider)||['opencode','copilot'].includes(provider);
  if(!multiVendor&&((provider!=='mcode'&&qualifier&&Object.hasOwn(PROVIDERS,qualifier)&&qualifier!==provider)||
    (knownTools&&!knownTools.includes(provider))))throw fail('模型与所选厂商不匹配');
  if(/[\x00-\x1f\x7f]/.test(model))throw fail('模型格式无效');
  return {model,effort};
}

function gearObject(raw,keys){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!keys.includes(key)))throw fail('档位格式无效');
}

export function gearId(value){
  if(typeof value!=='string'||!/^[\w-]{1,40}$/.test(value))throw fail('档位标识无效');
  return value;
}

function gearProvider(value,fallback){
  if(value===undefined||value===null||value==='')return fallback;
  if(!isProviderId(value))throw fail('未知工具');
  return value;
}

function gearService(raw,provider){
  return provider==='deepseek'?text(raw.service,200,'模型服务'):'';
}

function companionGears(raw,fallbackProvider){
  if(!Array.isArray(raw))throw fail('常用档必须为数组');
  if(raw.length>7)throw fail('档位最多 7 个');
  const ids=new Set(),names=new Set();
  return raw.map(item=>{
    gearObject(item,['id','name','provider','model','effort','service']);
    const provider=gearProvider(item.provider,fallbackProvider);
    const id=gearId(item.id),name=text(item.name,Infinity,'档位名称',true);
    if([...name].length>48)throw fail('档位名称最多 48 字');
    if(ids.has(id)||names.has(name))throw fail('档位名称和标识不能重复');
    ids.add(id);names.add(name);
    const service=gearService(item,provider);
    return {id,name,provider,...gearFields(item,provider),...(service?{service}:{})};
  });
}

// Legacy records store the first gear in the companion's top-level tuning fields.
export function orderedCompanionGears(companion){
  const gears=(companion.gears||[]).map(gear=>({...gear,provider:gear.provider||companion.provider,
    model:gear.model||'',effort:gear.effort||''}));
  if(companion.gearVersion===2&&Array.isArray(companion.gears))return gears;
  const ids=new Set(gears.map(gear=>gear.id)),names=new Set(gears.map(gear=>gear.name));
  let id='default',name='默认档';
  for(let i=2;ids.has(id);i++)id='default-'+i;
  for(let i=2;names.has(name);i++)name='默认档 '+i;
  return [{id,name,provider:companion.provider,model:companion.model||'',effort:companion.effort||'',
    ...(companion.service?{service:companion.service}:{})},...gears];
}

export function worldChatSettings(raw, gears, strict = false) {
  const id = raw.worldChatProfileId ?? '';
  const effort = raw.worldChatEffort ?? '';
  if (strict && ((id && !gears.some(gear => gear.id === id)) || typeof id !== 'string')) {
    throw fail('小星球轻聊档位无效');
  }
  if (strict && (typeof effort !== 'string' || !/^[\w-]{0,100}$/.test(effort))) {
    throw fail('小星球轻聊思考强度无效');
  }
  return {
    worldChatProfileId: gears.some(gear => gear.id === id) ? id : '',
    worldChatEffort: typeof effort === 'string' && /^[\w-]{0,100}$/.test(effort) ? effort : '',
  };
}

export function seatGearData(raw,companion,{allowUnselected=false}={}){
  if(raw===null)return null;
  if(!companion)throw fail('请先为席位选择伙伴');
  if(raw?.mode==='preset'){
    gearObject(raw,['mode','gearId']);
    const id=gearId(raw.gearId);
    const gear=companion.gears?.find(gear=>gear.id===id);
    if(!gear)throw fail('该伙伴没有这个档位');
    if(!allowUnselected&&!hasGearModel(gear,companion.provider))throw fail('请选择模型');
    return {mode:'preset',gearId:id};
  }
  if(raw?.mode==='adhoc'){
    gearObject(raw,['mode','provider','model','effort','service']);
    const provider=gearProvider(raw.provider,companion.provider),service=gearService(raw,provider);
    const tuning=gearFields(raw,provider);
    if(!allowUnselected&&!hasGearModel({...tuning,service},provider))throw fail('请选择模型');
    return {mode:'adhoc',...(raw.provider?{provider}:{}),...tuning,...(service?{service}:{})};
  }
  throw fail('席位档位无效');
}

export function roomGearTuning(base,override){
  if(base.gearVersion===2&&Array.isArray(base.gears)&&!base.gears.length)return {provider:base.provider,model:'',effort:'',service:'',gearId:null,gearTemporary:false};
  if(!Object.hasOwn(override,'gearId'))return null;
  const gears=base.gearVersion===2?base.gears:orderedCompanionGears(base);
  const gear=override.gearId?gears.find(item=>item.id===override.gearId):null;
  const ref=gear||base,provider=ref.provider||base.provider;
  const gearTemporary=override.gearProvider===provider&&(!override.gearId||!!gear)&&override.gearTemporary===true;
  const {model,effort,service}=gearTemporary?override:ref;
  return {provider,model,effort,service:provider==='deepseek'?service||'':'',gearId:gear?.id??null,gearTemporary};
}

export function companionData(raw={},old=null,{allowLegacyGears=false}={}){
  const next={...old,...raw};
  const fallbackProvider=next.provider||'codex';if(!isProviderId(fallbackProvider))throw fail('未知工具');
  const effort=text(next.effort,100,'思考强度');if(effort&&!/^[\w-]+$/.test(effort))throw fail('思考强度格式无效');
  const access=next.access||'readonly';if(!ACCESS[access])throw fail('权限预设无效');
  const avatarImage=text(next.avatarImage,260,'头像图片');
  if(avatarImage&&(!/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.(?:png|webp|jpe?g|gif)$/i.test(avatarImage)||avatarImage.includes('..')))throw fail('头像图片文件名无效');
  const tuning={model:text(next.model,200,'模型'),effort,service:gearService(next,fallbackProvider)};
  const previousGears=old?orderedCompanionGears(old):[];
  const legacyImport=allowLegacyGears&&!old;
  const legacyFormat=!old&&raw.gearVersion!==2;
  let gears;
  if(Object.hasOwn(raw,'gears')){
    gears=companionGears(raw.gears,fallbackProvider);
    if(legacyFormat&&(tuning.model||legacyImport)){
      if(gears.length>6)throw fail('常用档最多 6 个');
      gears=orderedCompanionGears({provider:fallbackProvider,...tuning,gears});
    }
  }else if(old){
    const [first,...rest]=previousGears;
    gears=first?[{id:first.id,name:first.name,provider:fallbackProvider,model:tuning.model,effort:tuning.effort,
      ...(tuning.service?{service:tuning.service}:{})},...rest]:tuning.model?orderedCompanionGears({provider:fallbackProvider,...tuning}):[];
  }else{
    gears=tuning.model||legacyImport?orderedCompanionGears({provider:fallbackProvider,...tuning}):[];
  }
  if(!legacyImport){
    for(const gear of gears){
      if(hasGearModel(gear,fallbackProvider))continue;
      const previous=previousGears.find(item=>item.id===gear.id);
      if(!previous||gear.model!==(previous.model||'')||gear.name!==previous.name||gear.provider!==previous.provider||
        gear.effort!==previous.effort||(gear.service||'')!==(previous.service||''))throw fail('请选择模型');
    }
  }
  const first=gears[0]||{provider:fallbackProvider,model:'',effort:'',service:''};
  const provider=first.provider;
  // A new companion starts by following the tool's global permission. Switching tools
  // without new choices falls back to that tool's safe preset, never the old tool's values.
  const previous=old?.provider===provider?(old.rawOptions??old.options):{};
  const options=companionOptions(provider,raw.options??previous,access);
  const removedWorldProfile = Object.hasOwn(raw,'gears') && old?.worldChatProfileId &&
    raw.worldChatProfileId===old.worldChatProfileId && !gears.some(gear=>gear.id===raw.worldChatProfileId);
  worldChatSettings(removedWorldProfile?{...raw,worldChatProfileId:''}:raw, gears, true);
  const callTargets=next.callTargets??null;
  if(callTargets!==null&&(!Array.isArray(callTargets)||callTargets.some(id=>typeof id!=='string'||!/^[-\w]{1,80}$/.test(id))))
    throw fail('可调用的伙伴名单无效');
  return {callTargets:callTargets===null?null:[...new Set(callTargets)],name:text(next.name,40,'名字',true),avatar:text(next.avatar,16,'头像')||'·',avatarImage,role:text(next.role,80,'角色'),persona:text(next.persona,4000,'性格'),
    provider,model:first.model,effort:first.effort,service:first.service||'',access,options,
    gearVersion:2,gears,...worldChatSettings(next,gears),
    bondPack:sanitizeBondPack(next.bondPack,{strict:Object.hasOwn(raw,'bondPack')}),...(old?.builtinKey?{builtinKey:old.builtinKey}:{})};
}
export function memberConfigData(raw={},fallback={},existingOverride=null){
  const next={...fallback,...raw};
  const provider=next.provider||fallback.provider||'codex';if(!isProviderId(provider))throw fail('未知工具');
  const effort=text(next.effort,100,'思考强度');if(effort&&!/^[\w-]+$/.test(effort))throw fail('思考强度格式无效');
  const prev=existingOverride&&typeof existingOverride==='object'?existingOverride:{};
  const readOnlyLocked=raw.readOnlyLocked===true||(!Object.hasOwn(raw,'readOnlyLocked')&&
    !Object.hasOwn(raw,'options')&&!Object.hasOwn(raw,'access')&&prev.readOnlyLocked===true);
  const access=readOnlyLocked?'readonly':next.access||fallback.access||'readonly';
  if(!ACCESS[access])throw fail('权限预设无效');
  const previous=fallback?.provider===provider?(fallback.rawOptions??fallback.options):null;
  const rawOptions=raw.options??previous;
  const needsReadonlyPreset=readOnlyLocked&&!isReadOnlyRoomConfig({access,options:rawOptions},provider);
  const options=companionOptions(provider,needsReadonlyPreset?null:rawOptions,access);
  if(needsReadonlyPreset&&typeof rawOptions?.fastMode==='boolean'&&providerDefinition(provider).fastMode)options.fastMode=rawOptions.fastMode;
  const out={provider,model:text(next.model,200,'模型'),effort,service:text(next.service,200,'模型服务'),access,options};
  if(readOnlyLocked)out.readOnlyLocked=true;


  if(raw.name!==undefined){out.name=text(raw.name,40,'名字',true);}
  else if(prev.name!==undefined){out.name=text(prev.name,40,'名字',true);}

  if(raw.avatar!==undefined){out.avatar=text(raw.avatar,16,'头像')||'·';}
  else if(prev.avatar!==undefined){out.avatar=text(prev.avatar,16,'头像')||'·';}

  if(raw.avatarImage!==undefined||prev.avatarImage!==undefined){
    const img=text(raw.avatarImage!==undefined?raw.avatarImage:prev.avatarImage,260,'头像图片');
    if(img&&(!/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.(?:png|webp|jpe?g|gif)$/i.test(img)||img.includes('..')))throw fail('头像图片文件名无效');
    out.avatarImage=img;
  }

  if(raw.role!==undefined){out.role=text(raw.role,80,'角色');}
  else if(prev.role!==undefined){out.role=text(prev.role,80,'角色');}

  if(raw.persona!==undefined){out.persona=text(raw.persona,4000,'性格');}
  else if(prev.persona!==undefined){out.persona=text(prev.persona,4000,'性格');}

  if(raw.portrait!==undefined||prev.portrait!==undefined){
    const pt=text(raw.portrait!==undefined?raw.portrait:prev.portrait,260,'立绘文件名');
    if(pt&&(!/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.(?:png|webp|jpe?g|gif)$/i.test(pt)||pt.includes('..')))throw fail('立绘文件名无效');
    out.portrait=pt;
  }

  if(raw.vrm!==undefined||prev.vrm!==undefined){
    const vrm=text(raw.vrm!==undefined?raw.vrm:prev.vrm,260,'VRM 文件名');
    if(vrm&&(!/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.vrm$/i.test(vrm)||vrm.includes('..')))throw fail('VRM 文件名无效');
    out.vrm=vrm;
  }

  if(raw.behavior!==undefined){
    if(raw.behavior&&typeof raw.behavior==='object'&&!Array.isArray(raw.behavior)){
      const mode=['desk','stroll','stand','random','pair-comb','pair-lap'].includes(raw.behavior.mode)?raw.behavior.mode:'desk';
      out.behavior={mode,...(raw.behavior.randomConfig&&typeof raw.behavior.randomConfig==='object'?{randomConfig:raw.behavior.randomConfig}:{})};
    }
  }else if(prev.behavior&&typeof prev.behavior==='object'){
    out.behavior=prev.behavior;
  }

  return out;
}
export function deskOptions(provider,{model='',effort='',service='',options=null,access='readonly',rawOptions=null,defaults={}}={}){
  const raw={...companionOptions(provider,rawOptions??options,access,{defaults,resolve:true}),model,effort};
  if(providerDefinition(provider).fastMode)raw.fastMode??=false;
  // 只读 is Codex's read-only sandbox; anything beyond it asks, and the desk declines.
  if(provider==='codex'&&raw.permissionMode==='read-only')Object.assign(raw,{permissionMode:'ask',sandbox:'read-only'});
  if(provider==='deepseek'&&service)raw.provider=service;
  return validateOptions(provider,raw);
}
export function workflowData(raw={},old=null){
  const next={...old,...raw};
  if(!Array.isArray(next.stages)||!next.stages.length||next.stages.length>12)throw fail('工作流需要 1–12 个阶段');
  const seen=new Set();
  const stages=next.stages.map((stage,i)=>{
    if(!stage||typeof stage!=='object'||!Array.isArray(stage.positions)||!stage.positions.length||stage.positions.length>8)throw fail(`第 ${i+1} 阶段需要 1–8 个位置`);
    return {id:slug(stage.id,'s_'),name:text(stage.name,60,'阶段名称')||`第 ${i+1} 阶段`,positions:stage.positions.map((position,j)=>{
      let id=slug(position?.id,'p_');if(seen.has(id))id=newId('p_');seen.add(id);
      return {id,name:text(position?.name,60,'位置名称')||`位置 ${j+1}`,task:text(position?.task,6000,`「${position?.name||'位置 '+(j+1)}」的任务`,true),verify:position?.verify===true};
    })};
  });
  const retries=Number(next.retries??0);if(!Number.isInteger(retries)||retries<0||retries>3)throw fail('验收失败重试次数应为 0–3');
  return {name:text(next.name,80,'工作流名称',true),description:text(next.description,4000,'说明'),acceptance:text(next.acceptance,4000,'验收标准'),
    ledger:next.ledger===true,retries,stages,planTemplate:text(next.planTemplate,20000,'台账模板')};
}
export function triggerData(raw){
  const type=raw?.type;
  if(type==='manual')return {type};
  if(type==='daily'){
    if(typeof raw.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time))throw fail('时间格式应为 HH:MM');
    const days=[...new Set((Array.isArray(raw.days)?raw.days:[1,2,3,4,5,6,7]).map(Number))].filter(d=>Number.isInteger(d)&&d>=1&&d<=7).sort((a,b)=>a-b);
    if(!days.length)throw fail('至少选择一天');
    return {type,time:raw.time,days};
  }
  if(type==='interval'){
    const unit=raw.unit==='hours'?'hours':'minutes',every=Number(raw.every);
    if(!Number.isInteger(every)||every<1||every>10000)throw fail('间隔应为正整数');
    if(unit==='minutes'&&every<5)throw fail('间隔至少 5 分钟');
    return {type,every,unit};
  }
  throw fail('触发方式无效');
}
// Days are ISO weekdays: 1 = Monday … 7 = Sunday, in the computer's local time.
export function nextSlot(trigger,from){
  if(trigger?.type==='daily'){
    const [hour,minute]=trigger.time.split(':').map(Number);
    for(let i=0;i<9;i++){
      const day=new Date(from);day.setDate(day.getDate()+i);day.setHours(hour,minute,0,0);
      if(day.getTime()>from&&trigger.days.includes((day.getDay()+6)%7+1))return day.getTime();
    }
    return null;
  }
  if(trigger?.type==='interval')return from+trigger.every*(trigger.unit==='hours'?3600000:60000);
  return null;
}
// Checks a position→companion map against a workflow; unknown companions are rejected.
export function assignmentsFor(workflow,raw,old,exists){
  if(raw&&(typeof raw!=='object'||Array.isArray(raw)))throw fail('位置安排无效');
  const result={};
  for(const stage of workflow.stages)for(const position of stage.positions){
    const value=raw&&Object.hasOwn(raw,position.id)?raw[position.id]:old[position.id]??null;
    if(value!==null&&(typeof value!=='string'||!exists(value)))throw fail(`「${position.name}」的伙伴不存在`);
    result[position.id]=value;
  }
  return result;
}
