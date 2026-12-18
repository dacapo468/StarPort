import {antigravityModelSelection} from '../antigravity-model.mjs';

export const COMPUTER_MODE_UNSUPPORTED='当前权限模式不支持电脑操作，请切到询问审批。';
export const COMPUTER_PARTNER_UNSUPPORTED='当前伙伴暂不支持电脑操作。';

export function computerAuthorizationError(reason){
  return Object.assign(new Error(`电脑操作授权已失效（${reason}），请重新授权后再发送。`),{
    status:409,code:'computer_authorization_changed',beforeLaunch:true,
  });
}

export const computerCapabilities=Object.freeze({
  codex:{path:'app-server',label:'ChatGPT'},
  claude:{path:'sdk',label:'Claude',version:'2.1.337',modes:['default','acceptEdits']},
  antigravity:{path:'acp',label:'Gemini',version:'1.6.0',modes:['default','accept-edits','auto']},
  codebuddy:{path:'acp',label:'Hunyuan',version:'2.191.2',modes:['default','acceptEdits','plan'],blockedModel:/deepseek/i},
});

export function computerModelMatches(provider,authorized,actual){
  return typeof authorized==='string'&&authorized.length>0&&actual===authorized&&
    !computerCapabilities[provider]?.blockedModel?.test(actual);
}

export function computerMode(provider,options={}){
  if(provider==='antigravity'){
    if(options.permissionMode==='allow-all')return 'allow-all';
    const mode=options.mode??'default';
    return mode==='auto'&&options.sandbox===false?'default':mode;
  }
  return options.permissionMode??'default';
}

export const computerGoal=(provider,options)=>provider==='codex'&&options?.mode==='goal';

export function computerModelId(provider,value,catalog){
  const model=typeof value==='string'?value.trim():'';
  const rows=[...(catalog?.models||[]),...(catalog?.hiddenModels||[])];
  const exact=rows.find(row=>row.id===model);
  if(exact?.resolvedModel)return exact.resolvedModel;
  if(provider==='antigravity')return antigravityModelSelection(model,{models:rows}).model;
  return model;
}

export function computerSupport({provider,version,options,nativeAcp,companionId,profileReady=true}){
  const capability=computerCapabilities[provider];
  if(!capability||provider==='codebuddy'&&companionId==='default_deepseek'||capability.blockedModel?.test(options?.model||''))return {supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
  if(computerGoal(provider,options))return {supported:false,reason:'目标模式暂不支持电脑操作。'};
  const actual=String(version??'').trim();
  const exactVersion=/^(\d+\.\d+\.\d+)(?:\s+\(Claude Code\))?$/.exec(actual)?.[1];
  if(capability.version&&exactVersion!==capability.version){
    const cli={claude:'Claude Code',antigravity:'agy',codebuddy:'CodeBuddy'}[provider];
    const reported=/\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/.exec(actual)?.[0]||'未知版本';
    return {supported:false,reason:`当前 ${cli} 为 ${reported}，电脑操作已验证至 ${capability.version}，兼容性确认前暂不可用。`};
  }
  if(provider==='antigravity'&&(!nativeAcp||!profileReady))
    return {supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
  if(capability.modes&&!capability.modes.includes(computerMode(provider,options)))
    return {supported:false,reason:COMPUTER_MODE_UNSUPPORTED};
  return {supported:true};
}
