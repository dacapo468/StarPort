import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectCodex } from './adapters/codex.mjs';
import { temporaryAntigravityStartup } from './adapters/antigravity-startup.mjs';
import { exec, childEnvironment } from './process.mjs';
import { claudeModels } from './claude-models.mjs';
import { effortChoices } from './effort.mjs';
import { isDeepseekDesktop, deepseekDesktopMetadata } from './deepseek-desktop.mjs';
import { ollamaHost, ollamaModels } from './adapters/ollama.mjs';
import { isAcpProviderId } from './provider-ids.mjs';
import { acpModels } from './adapters/acp.mjs';
import { realFile } from './cli-identity.mjs';
import { zcodeModels } from './adapters/zcode.mjs';

export function parseAntigravityModels(stdout) {
  return stdout.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).flatMap(line=>{
    const match=/^([\w][\w.:/-]*)\t+(.+)$/.exec(line.trim());
    return match?[{id:match[1],label:match[2].trim()}]:[];
  });
}

export async function codexModels(runtime,cwd,{wait=delay,connect=connectCodex}={}) {
  for(let attempt=0;;attempt++){
    try {
      const rpc=await connect(runtime,cwd);
      let models,hiddenModels;
      try {
        models=[];hiddenModels=[];const seen=new Set();let cursor;
        do {
          const page=await rpc.request('model/list',{limit:100,includeHidden:true,...cursor?{cursor}:{}},20000);
          if(!Array.isArray(page?.data))throw new Error('model/list 未返回模型数组');
          for(const model of page.data){
            const entry={id:model.model||model.id,label:model.displayName||model.model||model.id,
              effort:Array.isArray(model.supportedReasoningEfforts)?effortChoices(model.supportedReasoningEfforts.map(e=>({value:e.reasoningEffort,description:e.description})),{defaultLevel:model.defaultReasoningEffort,labels:{xhigh:'Extra high'}}):null,
              ...(Array.isArray(model.serviceTiers)?{serviceTiers:model.serviceTiers}:{}),
              ...(typeof model.defaultServiceTier==='string'?{defaultServiceTier:model.defaultServiceTier}:{})};
            if(model.hidden)hiddenModels.push(entry);else models.push(entry);
          }
          cursor=page.nextCursor;
          if(cursor&&seen.has(cursor))throw new Error('Repeated model cursor');
          if(cursor)seen.add(cursor);
          if(seen.size>20)throw new Error('Model catalog is too large');
        }while(cursor);
      }finally{
        try{rpc.child?.stdin?.end?.();}catch{}
        await Promise.race([rpc.closed,wait(300,undefined,{ref:false})]);
        // Windows process cleanup can time out after the catalog has arrived.
        await rpc.close().catch(()=>{});
      }
      if(!models.length&&attempt<1){await wait(500);continue;}
      return {models,...(hiddenModels.length?{hiddenModels}:{}),source:'native'};
    }catch(error){
      if(attempt<1){await wait(500);continue;}
      throw error;
    }
  }
}

export function deepseekConfiguredModels(settings={},bundled=[]) {
  const models=[],add=(m,provider)=>{if(typeof m?.id==='string')models.push({id:m.id,label:m.name||m.id,provider});};
  for(const model of settings['llm-deepseek']?.models??bundled)add(model,'deepseek-official');
  for(const [provider,config] of Object.entries(settings['llm-pi-ai']?.providers||{}))
    for(const model of config.models||[])add(model,provider);
  const saved=settings['agent-default-model'];
  if(saved?.model&&saved?.provider&&!models.some(m=>m.id===saved.model&&m.provider===saved.provider))add({id:saved.model},saved.provider);
  return models;
}

const deepseekMetadataScript=fileURLToPath(new URL('../scripts/deepseek-cli-metadata.mjs',import.meta.url));

export async function deepseekCliMetadata(runtime,cwd){
  const entry=realFile(runtime.command);
  const script=runtime.prefixArgs.find(arg=>/\.[cm]?js$/i.test(arg))||
    (/\.[cm]?js$/i.test(entry)?entry:null);
  if(!script)return {models:[],source:'manual',selection:{}};
  const result=await exec(process.execPath,[deepseekMetadataScript,script],{
    cwd,env:childEnvironment(runtime.env),timeout:15000,maxBuffer:2*1024*1024,windowsHide:true
  });
  return JSON.parse(result.stdout);
}

export async function antigravityModels(runtime,cwd,{run=exec,wait=delay}={}) {
  const delays=[800,2000];
  for(let attempt=0;;attempt++){
    try{
      const result=await run(runtime.command,[...runtime.prefixArgs,'models'],{cwd,timeout:30000,maxBuffer:2*1024*1024,windowsHide:true,env:childEnvironment(runtime.env)});
      const models=parseAntigravityModels(result.stdout||'');
      if(!models.length&&attempt<delays.length&&temporaryAntigravityStartup(`${result.stderr||''}\n${result.stdout||''}`)){
        await wait(delays[attempt]);continue;
      }
      return {models,source:'native',effort:effortChoices(['low','medium','high','xhigh','max'],{source:'cli',labels:{xhigh:'Extra high'}})};
    }catch(error){
      const detail=`${error?.stderr||''}\n${error?.stdout||''}\n${error?.message||''}`;
      if(attempt<delays.length&&temporaryAntigravityStartup(detail)){
        await wait(delays[attempt]);continue;
      }
      throw error;
    }
  }
}

export async function loadModels(id,runtime,cwd,root) {
  if(id==='claude')return claudeModels(runtime,cwd);
  if(!runtime)return {models:[],source:'unavailable'};
  if(id==='codex')return codexModels(runtime,cwd);
  if(id==='antigravity')return antigravityModels(runtime,cwd);
  if(id==='deepseek'){
    const {selection,...catalog}=await (isDeepseekDesktop(runtime)?deepseekDesktopMetadata(runtime,cwd):deepseekCliMetadata(runtime,cwd));
    return catalog;
  }
  if(id==='zcode')return zcodeModels(runtime,cwd);
  if(isAcpProviderId(id))return acpModels(id,runtime,cwd);
  if(id==='ollama'){
    const labels={off:'不思考',on:'思考'};
    const models=(await ollamaModels(ollamaHost(runtime.env))).map(({effortLevels,...row})=>({...row,effort:effortChoices(effortLevels,{labels})}));
    // Which model "default" means depends on what is installed, so its thinking modes are unknown.
    return {models,source:'native',effort:effortChoices([])};
  }
  throw new Error('Unknown provider');
}

// Coalesce requests: SSE refreshes and multiple tabs should not start duplicate CLIs.
export class ModelCatalog {
  constructor(root,loader=loadModels){this.root=root;this.loader=loader;this.cache=new Map();this.known=new Map();}
  invalidate(provider){
    for(const key of this.cache.keys())if(!provider||JSON.parse(key)[0]===provider)this.cache.delete(key);
    for(const key of this.known.keys())if(!provider||JSON.parse(key)[0]===provider)this.known.delete(key);
  }
  recordKnown(id,identity,cwd,result){
    if(!result||['unavailable','aliases'].includes(result.source))return;
    const rows=[...(result.models||[]),...(result.hiddenModels||[])].filter(model=>
      model?.effort||(id==='codex'&&Array.isArray(model?.serviceTiers)));
    const key=JSON.stringify([id,identity,cwd]);
    this.known.delete(key);
    if(!rows.length&&!result.effort)return;
    let entry=this.known.get(key);
    if(!entry){
      if(this.known.size>=64)this.known.delete(this.known.keys().next().value);
      entry={models:new Map(),effort:null};
      this.known.set(key,entry);
    }
    for(const model of rows){
      const identity=JSON.stringify([model.provider||'',model.id]);
      if(entry.models.size>=256&&!entry.models.has(identity))entry.models.delete(entry.models.keys().next().value);
      entry.models.set(identity,model);
    }
    if(result.effort)entry.effort=result.effort;
  }
  forget(id,identity,cwd) {
    const key=JSON.stringify([id,identity,cwd]);
    this.known.delete(key);
    const entry=this.cache.get(key);
    if(!entry?.pending && !(entry?.ticket && !entry.promise))this.cache.delete(key);
  }
  confirm(id,identity,cwd,ticket,data,{forgetKnown=false,reprobe=false}={}) {
    const key=JSON.stringify([id,identity,cwd]),entry=this.cache.get(key);
    if(!entry || entry.ticket!==ticket)return;
    if(forgetKnown)this.known.delete(key);
    this.recordKnown(id,identity,cwd,data);
    if(reprobe){this.cache.delete(key);return;}
    entry.promise=Promise.resolve(data);
    entry.expires=Date.now()+(['unavailable','aliases'].includes(data.source)?4000:30000);
  }
  knownWorkspaces(id,identity){
    return [...this.known.keys()].reverse().map(key=>JSON.parse(key))
      .filter(([provider,stamp])=>provider===id&&stamp===identity).map(([, ,cwd])=>cwd);
  }
  knownCatalog(id,runtime,identity=JSON.stringify(runtime),cwd){
    const entry=cwd===undefined?[...this.known].reverse().find(([key])=>{
      const [provider,stamp]=JSON.parse(key);return provider===id&&stamp===identity;
    })?.[1]:this.known.get(JSON.stringify([id,identity,cwd]));
    if(!entry)return null;
    return {source:'known',models:[...entry.models.values()],...(entry.effort?{effort:entry.effort}:{})};
  }
  async get(id,runtime,cwd,refresh=false,identity=JSON.stringify(runtime),isCurrent=()=>true,probe){
    const key=JSON.stringify([id,identity,cwd]),cached=this.cache.get(key);
    if(cached?.pending&&(!refresh||cached.forcing||!cached.started)||(!refresh&&cached&&Date.now()<cached.expires)){
      if(cached.pending)probe?.join(cached.ticket);
      return cached.promise;
    }
    if(this.cache.size>=64)for(const [old,value]of this.cache)if(!value.pending){this.cache.delete(old);break;}
    const entry={pending:true,expires:0,forcing:refresh,started:false,ticket:probe?.begin()};
    entry.promise=Promise.resolve().then(()=>{
      entry.started=true;
      return this.loader(id,runtime,cwd,this.root);
    }).then(result=>{
      const seen=new Set();
      const clean=list=>(list||[]).filter(model=>{
        if(!model)return false;
        const identity=JSON.stringify([model.provider||'',model.id]);
        if(typeof model.id!=='string'||!model.id||model.id.length>500||seen.has(identity))return false;
        seen.add(identity);return true;
      });
      const models=clean(result.models);
      const hiddenModels=Array.isArray(result.hiddenModels)?clean(result.hiddenModels):[];
      if(!models.length&&!hiddenModels.length)return {models:[],source:result.source==='manual'?'manual':'unavailable'};
      const next={...result,models};
      if(hiddenModels.length)next.hiddenModels=hiddenModels;else delete next.hiddenModels;
      if(!entry.ticket&&this.cache.get(key)===entry&&isCurrent())this.recordKnown(id,identity,cwd,next);
      return models.length?next:{...next,source:'unavailable'};
    }).catch(error=>({models:[],source:'unavailable',...['ACP_PROTOCOL_VERSION','ACP_AUTH_REQUIRED','ACP_INITIALIZE_TIMEOUT'].includes(error?.code)?{error:error.message}:{}})).then(result=>{
      if(this.cache.get(key)!==entry)return this.cache.get(key)?.promise||{models:[],source:'unavailable'};
      entry.pending=false;
      // A durable probe's caller checks the disk epoch before admitting its
      // result into either the TTL cache or the capability fallback.
      if(entry.ticket){entry.promise=null;entry.expires=0;}
      else entry.expires=Date.now()+(['unavailable','aliases'].includes(result.source)?4000:id==='ollama'?4000:30000);
      return result;
    });
    this.cache.set(key,entry);return entry.promise;
  }
}
