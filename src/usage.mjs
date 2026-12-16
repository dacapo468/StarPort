import {stripVTControlCharacters} from 'node:util';
import {connectCodex} from './adapters/codex.mjs';
import {claudeControl} from './claude-control.mjs';
import {deepseekBalance} from './deepseek-usage.mjs';
import {startProcess,stopProcess,redact} from './process.mjs';
import {ollamaHost,ollamaRequest} from './adapters/ollama.mjs';
import {runtimeIdentity} from './cli-identity.mjs';
import {readKimiUsage,KIMI_USAGE_SOURCES} from './kimi-usage.mjs';
import {readPlanUsage,planUsageIdentity,PLAN_USAGE_SOURCES} from './plan-usage.mjs';
import {readSdkUsage,SDK_USAGE_SOURCES} from './sdk-usage.mjs';

export const USAGE_SOURCES={
  codex:{label:'Codex · account/rateLimits/read',url:'https://learn.chatgpt.com/docs/app-server'},
  claude:{label:'Claude Code · /usage',url:'https://code.claude.com/docs/en/costs#using-the-usage-command'},
  antigravity:{label:'Antigravity · usage + /credits',url:'https://antigravity.google/docs/cli/commands/usage/'},
  deepseek:{label:'DeepSeek · /user/balance',url:'https://api-docs.deepseek.com/api/get-user-balance/'},
  ollama:{label:'Ollama · /api/ps',url:'https://docs.ollama.com/api/ps'},
  ...PLAN_USAGE_SOURCES,
  ...KIMI_USAGE_SOURCES,
  ...SDK_USAGE_SOURCES
};
const finite=value=>typeof value==='number'&&Number.isFinite(value);
export function usageWindow(label,used,resetAt,extra={}){
  return {label,usedPercent:finite(used)?used:null,remainingPercent:finite(used)?Math.max(0,Math.min(100,100-used)):null,resetAt:resetAt??null,...extra};
}
export function codexUsage(native){
  if(!native?.rateLimits||typeof native.rateLimits!=='object'||Array.isArray(native.rateLimits))throw new Error('厂商返回了无法识别的用量格式');
  const buckets=Object.entries(native.rateLimitsByLimitId||{}),windows=[];
  for(const [key,bucket] of buckets.length?buckets:[['Codex',native.rateLimits]]){
    if(!bucket)continue;
    for(const slot of ['primary','secondary'])if(bucket[slot]){
      const w=bucket[slot];windows.push(usageWindow(bucket.limitName||bucket.limitId||key,w.usedPercent,w.resetsAt,{durationMinutes:w.windowDurationMins??null,slot}));
    }
    if(bucket.individualLimit){const w=bucket.individualLimit;windows.push(usageWindow('个人支出限额',finite(w.remainingPercent)?100-w.remainingPercent:null,w.resetsAt));}
  }
  const {accountId,...details}=native;
  return {status:'ok',windows,native:details};
}
export function claudeUsage(report){
  if(!report||typeof report.rate_limits_available!=='boolean')throw new Error('厂商返回了无法识别的用量格式');
  const {session,...native}=report,limits=report.rate_limits,windows=[];
  const labels={five_hour:'5 小时限额',seven_day:'每周限额',seven_day_opus:'Opus · 每周限额',seven_day_sonnet:'Sonnet · 每周限额',seven_day_oauth_apps:'OAuth 应用 · 每周限额',session:'5 小时限额',weekly_all:'每周限额'};
  // New CLIs expose the exact visible /usage rows, including model scope and labels.
  if(Array.isArray(limits?.limits))for(const row of limits.limits){
    windows.push(usageWindow(row.display_name||row.label||[labels[row.kind]||row.kind,row.scope?.display_name||row.scope?.model||typeof row.scope==='string'&&row.scope].filter(Boolean).join(' · '),row.percent,row.resets_at,{severity:row.severity,isActive:row.is_active}));
  }else for(const [key,row] of Object.entries(limits||{})){
    if(key==='extra_usage')continue;
    if(key==='model_scoped'&&Array.isArray(row))for(const m of row)windows.push(usageWindow(m.display_name,m.utilization,m.resets_at));
    else if(row&&typeof row==='object'&&'utilization'in row)windows.push(usageWindow(labels[key]||key,row.utilization,row.resets_at));
  }
  return {status:report.rate_limits_available?(limits?'ok':'error'):'unavailable',...report.rate_limits_available&&limits?{}:{reason:report.rate_limits_available?'Claude 已识别订阅，但额度接口暂未返回数据，请检查原工具的网络/代理后重试':'当前登录方式未提供订阅剩余额度'},windows,native,
    notes:[native.behaviors?'账号限额来自原工具；本机用量归因只覆盖此电脑的历史，不包含其他设备。':'账号限额来自原工具。']};
}

export async function readClaudeUsage(runtime,cwd,control=claudeControl,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  const read=session=>{
    const method=session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if(typeof method!=='function')throw new Error('当前 Claude Code 版本未提供用量查询，请更新原工具');
    return method.call(session,{skipBehaviors:true});
  };
  let report=await control(runtime,cwd,read);
  // A missing report for an eligible subscription is a failed native fetch,
  // not an unsupported login. Reopen once so a transient failure is not memoized.
  if(report?.rate_limits_available===true&&report.rate_limits===null){await wait(400);report=await control(runtime,cwd,read);}
  return claudeUsage(report);
}

// Only built-in reporting commands are accepted. Abort on login rather than
// completing OAuth or letting a background report wait for interactive input.
export async function nativeUsageText(runtime,cwd,command,spawn=startProcess,timeoutMs=25000){
  if(!['/usage','/credits'].includes(command))throw new Error('无效的用量查询命令');
  return redact(await nativeUsageReport(runtime,cwd,['--print',command,'--output-format','text'],spawn,timeoutMs));
}

async function nativeUsageReport(runtime,cwd,args,spawn=startProcess,timeoutMs=25000){
  // Keep the native authentication environment. Injecting SSH markers makes agy
  // switch from the OS keyring to file-based credentials, hiding a valid login.
  const child=spawn(runtime.command,[...runtime.prefixArgs,...args],{cwd});
  let timer,out='',diagnostic='';
  try{return await new Promise((resolve,reject)=>{
    const inspect=()=>{if(/authentication required|starting OAuth|sign in to continue|(?:not logged|not authenticated)(?![^\n]*trying silent auth)/i.test(out+'\n'+diagnostic))reject(Object.assign(new Error('Antigravity CLI 未能读取有效登录，请在原工具中检查账号后重试'),{status:'login_required'}));};
    timer=setTimeout(()=>reject(new Error('原生查询超时，请稍后重试')),timeoutMs);
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdin.on('error',()=>{});child.stdin.end();
    child.stdout.on('data',text=>{out+=text;if(out.length>512000)reject(new Error('用量报告过大'));inspect();});
    child.stderr.on('data',text=>{diagnostic=(diagnostic+text).slice(-16000);inspect();});
    child.on('error',reject);child.on('close',code=>{
      const unsupported=/(unknown|unrecognized|unsupported|invalid) (command|flag|argument|option)|unexpected argument/i.test(out+'\n'+diagnostic);
      if(code!==0)reject(Object.assign(new Error('Antigravity 原生用量查询失败，请在原工具检查登录和网络'),{unsupported}));
      else if(!out.trim())reject(new Error('厂商暂未返回用量数据'));
      else resolve(stripVTControlCharacters(out).trim());
    });
  });}finally{clearTimeout(timer);await stopProcess(child);}
}

async function antigravityQuota(runtime,cwd,spawn){
  let stdout;
  try{stdout=await nativeUsageReport(runtime,cwd,['usage','--json'],spawn);}
  catch(error){
    if(!error.unsupported)throw error;
    return {reports:[{label:'模型配额',text:await nativeUsageText(runtime,cwd,'/usage',spawn)}]};
  }
  let native;
  try{native=JSON.parse(stdout);}
  catch{throw new Error('Antigravity 未返回有效的 JSON 用量报告');}
  // The CLI documents this output as the JSON form of the native /usage report.
  const report=native?.result&&typeof native.result==='object'?native.result:native;
  if(native?.error||native?.is_error||report?.error||report?.is_error||report?.status==='ERROR')
    throw new Error(redact(native?.error?.message||report?.error?.message||report?.error||'Antigravity 原生用量查询失败'));
  const body=typeof report==='string'?report:report?.response??report?.text??report?.result;
  if(!report||typeof report!=='string'&&(typeof report!=='object'||!Object.keys(report).length))throw new Error('Antigravity 未返回用量数据');
  const safe=JSON.parse(JSON.stringify(native,(key,value)=>{
    if(/^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|account[_-]?id|email)$/i.test(key))return undefined;
    return typeof value==='string'?redact(value):value;
  }));
  // Older CLI versions may wrap the same report in the print-mode response.
  const quota=safe?.result&&typeof safe.result==='object'?safe.result:safe;
  const windows=antigravityWindows(quota);
  if(windows.length){
    const notes=[quota.plan_name,quota.quota_note].filter(value=>typeof value==='string'&&value.trim());
    return {windows,native:safe,...notes.length?{notes}:{}};
  }
  const text=typeof body==='string'?redact(body):JSON.stringify(quota,null,2);
  if(!text.trim())throw new Error('Antigravity 未返回用量数据');
  return {reports:[{label:'模型配额',text}],native:safe};
}

function antigravityWindows(quota){
  const array=value=>Array.isArray(value)?value:[];
  const name=row=>[row?.display_name,row?.name,row?.label,row?.window,row?.model_id].find(value=>typeof value==='string'&&value.trim());
  const groups=array(quota?.groups).map(group=>[name(group),array(group?.buckets)]);
  const now=Date.now();
  const windows=rows=>rows.flatMap(([group,buckets])=>buckets.flatMap(bucket=>{
    const used=finite(bucket?.used_percentage)?bucket.used_percentage:
      finite(bucket?.remaining_percentage)?100-bucket.remaining_percentage:
      finite(bucket?.remaining_fraction)?100-bucket.remaining_fraction*100:null;
    if(used===null||used<0)return [];
    const hasReset=typeof bucket.reset_time==='string'&&bucket.reset_time.trim()||finite(bucket.reset_time);
    const reset=hasReset?bucket.reset_time:null;
    const resetAt=reset??(finite(bucket.reset_in_seconds)&&bucket.reset_in_seconds>=0&&
      bucket.reset_in_seconds<(8.64e15-now)/1000?new Date(now+bucket.reset_in_seconds*1000).toISOString():null);
    const label=[...new Set([group,name(bucket)].filter(Boolean))].join(' · ')||'模型配额';
    return [usageWindow(label,used,resetAt)];
  }));
  const grouped=windows(groups);
  if(grouped.length)return grouped;
  const buckets=windows([[null,array(quota?.buckets)]]);
  return buckets.length?buckets:windows([[null,array(quota?.quotas)]]);
}

export async function readAntigravityUsage(runtime,cwd,spawn=startProcess){
  const [quota,credits]=await Promise.allSettled([antigravityQuota(runtime,cwd,spawn),nativeUsageText(runtime,cwd,'/credits',spawn)]);
  if(quota.status==='rejected')throw quota.reason;
  const {reports=[],notes=[]}=quota.value;
  if(credits.status==='fulfilled')return {...quota.value,status:'ok',reports:[...reports,{label:'AI Credits',text:credits.value}]};
  return {...quota.value,status:'partial',notes:[...notes,'模型配额已读取，但 AI Credits 报告暂不可用。']};
}

export async function loadUsage(id,runtime,cwd,root,options={}){
  if(!Object.hasOwn(USAGE_SOURCES,id))throw new Error('未知工具');
  if(Object.hasOwn(PLAN_USAGE_SOURCES,id))return readPlanUsage(id,runtime,cwd,root,options);
  if(Object.hasOwn(KIMI_USAGE_SOURCES,id))return readKimiUsage(id,runtime,cwd,root,options);
  if(Object.hasOwn(SDK_USAGE_SOURCES,id))return readSdkUsage(id,runtime,cwd,root,options);
  if(!runtime)return {status:'unavailable',reason:'未找到原工具，请先在连接与数据中配置'};
  if(id==='codex'){
    const rpc=await connectCodex(runtime,cwd);
    try{return codexUsage(await rpc.request('account/rateLimits/read',{},25000));}finally{await rpc.close();}
  }
  if(id==='claude')return readClaudeUsage(runtime,cwd);
  if(id==='deepseek'){
    try{return await deepseekBalance(runtime,cwd,root,options);}
    catch{throw new Error('DeepSeek 用量查询失败，请在原工具检查服务配置、凭据和网络');}
  }
  if(id==='ollama'){
    // Local models have no account quota; show which ones are loaded in memory instead.
    const {models=[]}=await ollamaRequest(ollamaHost(runtime.env),'/api/ps');
    const text=models.map(row=>`${row.name}  ${(row.size_vram/2**30).toFixed(1)} GB 显存  上下文 ${row.context_length??'—'}`).join('\n')||'当前没有加载中的模型';
    return {status:'ok',reason:'Ollama 在本机运行，没有账号配额。',reports:[{label:'已加载的模型',text}]};
  }
  if(id==='antigravity')return readAntigravityUsage(runtime,cwd);
  throw new Error('未知工具');
}

export class UsageReader{
  constructor(root,loader=loadUsage){
    this.root=root;this.loader=loader;this.pending=new Map();this.cache=new Map();
  }
  key(id,runtime,cwd,service){
    if(Object.hasOwn(PLAN_USAGE_SOURCES,id))return JSON.stringify([id,planUsageIdentity(id)]);
    if(Object.hasOwn(KIMI_USAGE_SOURCES,id))return JSON.stringify([id]);
    if(Object.hasOwn(SDK_USAGE_SOURCES,id))return JSON.stringify([id,runtimeIdentity(runtime)]);
    return JSON.stringify([id,runtimeIdentity(runtime),id==='codex'?'':cwd,service||'']);
  }
  entry(id,result){
    return {...result,provider:id,source:USAGE_SOURCES[id],queriedAt:new Date().toISOString()};
  }
  remember(key,value){
    const now=Date.now();
    for(const [old,entry] of this.cache)if(entry.expires<=now)this.cache.delete(old);
    this.cache.set(key,{value,expires:now+45000});
  }
  invalidate(id){
    for(const map of [this.cache,this.pending])for(const key of map.keys())
      if(JSON.parse(key)[0]===id)map.delete(key);
  }
  observeCodex(runtime,native){
    const key=this.key('codex',runtime);
    if(this.pending.has(key))return;
    try{
      const result=codexUsage(native);
      if(result.windows.length)this.remember(key,this.entry('codex',result));
    }catch{}
  }
  async get(id,runtime,cwd,options={}){
    if(!Object.hasOwn(USAGE_SOURCES,id))throw new Error('未知工具');
    const key=this.key(id,runtime,cwd,options.provider);
    if(this.pending.has(key))return this.pending.get(key);
    const cached=this.cache.get(key);
    if(options.refresh!==true&&cached?.expires>Date.now())return {...cached.value,cached:true};
    this.cache.delete(key);
    const promise=Promise.try(()=>this.loader(id,runtime,cwd,this.root,options)).catch(error=>error?.status==='login_required'
      ? {status:'login_required',reason:'请先在原工具中登录后重试'}
      : {status:'error',reason:'额度查询失败，请检查原工具的登录、版本和网络'})
      .then(result=>{
        const value=this.entry(id,result);
        if(this.pending.get(key)===promise&&['ok','partial'].includes(value.status)&&
          (!Object.hasOwn(PLAN_USAGE_SOURCES,id)||this.key(id,runtime,cwd,options.provider)===key))this.remember(key,value);
        return value;
      }).finally(()=>{if(this.pending.get(key)===promise)this.pending.delete(key);});
    this.pending.set(key,promise);return promise;
  }
}
