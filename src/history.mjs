import { Worker } from 'node:worker_threads';
import { connectCodex } from './adapters/codex.mjs';
import { ClaudeHistory } from './claude-history.mjs';
import { AntigravityHistory } from './antigravity-history.mjs';
import { DeepseekHistory } from './deepseek-history.mjs';
import { parseCodexActivity } from './adapters/codex-events.mjs';
import { mergeActivity, settleActivity } from './activity.mjs';
import { projectLogHistory } from './project-log-history.mjs';
import { databaseHistory } from './database-history.mjs';
import { protocolHistory } from './protocol-history.mjs';
import { requireRegisteredProvider } from './custom-acp.mjs';
import { isCustomAcpProviderId, PROVIDER_IDS } from './provider-ids.mjs';

const iso=(value,fallback)=>Number.isFinite(value)&&value>0?new Date(value*1000).toISOString():fallback;
export function historySummary(thread) {
  const created=iso(thread.createdAt,new Date().toISOString());
  return {id:thread.id,title:(thread.name?.trim()||thread.preview?.trim()||'Codex 对话').slice(0,300),
    workspace:thread.cwd||'',created,updated:iso(thread.updatedAt,created)};
}

// Historical input remains message data. Never execute tools, load mentioned files,
// inherit approvals, or attach the original native session to the copied chat.
export function convertTurns(turns, fallback) {
  const messages=[];
  for(const turn of turns){let lastAssistant=null,pending=[];const activityState={};for(const item of turn.items||[]){
    let content='',role,notices=[];
    if(item.type==='userMessage'){
      role='user';content=(item.content||[]).map(part=>{
        if(part.type==='text')return part.text||'';
        if(['mention','skill'].includes(part.type))return [part.name,part.path].filter(Boolean).join(' · ');
        notices.push('原对话的图片、音频和文件未复制；保留文字与附件引用。');
        return `[${part.type}${part.path?': '+part.path:''}]`;
      }).join('\n\n');
    }else if(['agentMessage','plan'].includes(item.type)){role='assistant';content=item.text||'';}
    else {
      if(!['reasoning','commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabToolCall','webSearch','contextCompaction','subAgentActivity','enteredReviewMode','exitedReviewMode'].includes(item.type))continue;
      const target=lastAssistant?.details.activity||pending;
      for(const event of parseCodexActivity('item/completed',{item},activityState))mergeActivity(target,event);
      continue;
    }
    if(!content.trim())continue;
    const status=role==='user'||turn.status==='completed'?'complete':turn.status==='failed'?'error':'interrupted';
    const message={role,content,status,created:iso(role==='user'?turn.startedAt:turn.completedAt,iso(turn.startedAt,fallback)),
      details:{source:{provider:'codex',turnId:turn.id,itemId:item.id,type:item.type},
        ...(notices.length?{notices:[...new Set(notices)]}:{})}};
    if(role==='assistant'){
      message.details.activity=pending;pending=[];lastAssistant=message;
      for(const event of parseCodexActivity('item/completed',{item},activityState))mergeActivity(message.details.activity,event);
    }else lastAssistant=null;
    messages.push(message);
  }
    if(pending.length)messages.push({role:'assistant',content:'',status:turn.status==='completed'?'complete':'interrupted',created:iso(turn.completedAt,fallback),details:{source:{provider:'codex',turnId:turn.id},activity:pending}});
    for(const message of messages.filter(row=>row.details.source?.turnId===turn.id))settleActivity(message.details,message.status);
  }
  return messages;
}

function agentLogWorker(options) {
  let active, sequence = 0;
  const pending = new Map();
  function stop(worker, error) {
    if (active !== worker) return;
    active = null;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
    return worker.terminate();
  }
  function getWorker() {
    if (active) return active;
    const worker = new Worker(new URL('./history-worker.mjs', import.meta.url), { workerData: options, execArgv: [] });
    active = worker;
    worker.on('message', ({ id, data, error }) => {
      if (active !== worker || !pending.has(id)) return;
      const request = pending.get(id);
      pending.delete(id);
      clearTimeout(request.timer);
      if (!pending.size) worker.unref();
      if (error) request.reject(new Error(error));
      else request.resolve(data);
    });
    worker.on('error', error => { void stop(worker, error); });
    worker.on('exit', () => { void stop(worker, new Error('历史读取已中断，请重试')); });
    return worker;
  }
  async function run(provider, method, args) {
    if (pending.size >= 16) throw new Error('历史读取请求过多，请稍后重试');
    const worker = getWorker(), id = ++sequence;
    worker.ref();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { void stop(worker, new Error('读取本机历史超时，请重试')); }, 30000);
      pending.set(id, { timer, resolve, reject });
      try { worker.postMessage({ id, provider, method, args }); }
      catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        if (!pending.size) worker.unref();
        reject(error);
      }
    });
  }
  return {
    adapters: Object.fromEntries(['kimi', 'qwen', 'copilot'].map(provider => [provider, {
      list: options => run(provider, 'list', [options]),
      read: (id, options) => run(provider, 'read', [id, options]),
    }])),
    close: () => active && stop(active, new Error('工具连接已关闭')),
  };
}

// These readers filter native IDs in their catalogs. Verify a selected opaque ID
// against the same exclusion set before reading when Starport owns native sessions.
function checkListed(adapter, currentExclusions) {
  const listed = new Set();
  let snapshot = null;
  const key = exclude => JSON.stringify([...exclude].sort());
  return {
    async list(options) {
      const result = await adapter.list(options);
      const current = key(options.exclude);
      if (snapshot !== current) { snapshot = current; listed.clear(); }
      for (const row of result.data) {
        listed.delete(row.id);
        listed.add(row.id);
        if (listed.size > 4096) listed.delete(listed.values().next().value);
      }
      return result;
    },
    async read(id, options) {
      const verify = exclude => {
        if (exclude.size && (snapshot !== key(exclude) || !listed.has(id))) {
          throw new Error('请刷新对话列表并选择一段可导入的对话');
        }
      };
      verify(options.exclude);
      const result = await adapter.read(id, options);
      verify(currentExclusions());
      return result;
    },
  };
}

export class HistoryImporter {
  constructor(store,registry,root,connect=connectCodex,claudeHistory=new ClaudeHistory(),{
    antigravity=new AntigravityHistory(),deepseek=new DeepseekHistory(),agentLogs,projectLogs,databases,protocol,
  }={}){
    this.store=store;this.registry=registry;this.root=root;this.connect=connect;this.claudeHistory=claudeHistory;
    const worker=agentLogWorker(agentLogs);
    const {mcode,custom}=protocolHistory({...protocol,store,registry,root});
    this.custom=custom;this.worker=worker;this.connections=new Set();this.closing=false;
    const catalogOnly={...projectLogHistory(projectLogs),...databaseHistory(databases)};
    this.local=Object.assign(Object.create(null),{claude:claudeHistory,antigravity,deepseek,mcode},worker.adapters);
    for(const [provider,adapter] of Object.entries(catalogOnly)){
      this.local[provider]=checkListed(adapter,()=>this.store.nativeSessionIds(provider));
    }
  }
  validateProvider(provider){
    if(this.closing)throw new Error('工具连接已关闭');
    if(isCustomAcpProviderId(provider))requireRegisteredProvider(this.store,provider);
    else if(!PROVIDER_IDS.includes(provider))throw new Error('未知导入来源。请选择 Codex、Claude Code、Antigravity、DeepSeek 等内置工具，或已添加的自定义 ACP 工具。');
  }
  localAdapter(provider){
    return this.local[provider] ?? (isCustomAcpProviderId(provider) ? this.custom(provider) : null);
  }
  validateId(id){if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,200}$/.test(id))throw new Error('对话标识无效');}
  async use(provider,work){
    this.validateProvider(provider);if(this.closing)throw new Error('工具连接已关闭');
    const runtime=this.registry.resolve(provider);if(!runtime)throw new Error('未找到 Codex，请在AI接入中检查工具');
    const rpc=await this.connect(runtime,this.root);
    if(this.closing){await rpc.close();throw new Error('工具连接已关闭');}
    this.connections.add(rpc);
    try{return await work(rpc);}finally{this.connections.delete(rpc);await rpc.close();}
  }
  async list(provider,{cursor=null,search='',archived=false,workbench=false}={}){
    this.validateProvider(provider);
    if(typeof search!=='string'||search.length>300||cursor!==null&&(typeof cursor!=='string'||cursor.length>4000)||typeof archived!=='boolean')throw new Error('搜索条件无效');
    const adapter=this.localAdapter(provider);
    if(adapter){
      // Claude's own history source handles Starport sessions differently.
      const exclude=provider==='claude'?undefined:this.store.nativeSessionIds(provider);
      const result=await adapter.list({cursor,search,archived,exclude});
      this.validateProvider(provider);
      return {...result,data:result.data.map(row=>({...row,importedChatId:this.store.historyImport(provider,row.id,workbench)?.chat_id||null}))};
    }
    return this.use(provider,async rpc=>{
      const result=await rpc.request('thread/list',{limit:30,cursor,searchTerm:search.trim()||null,archived,modelProviders:[],sortKey:'updated_at',useStateDbOnly:true});
      return {data:result.data.map(thread=>({...historySummary(thread),importedChatId:this.store.historyImport(provider,thread.id,workbench)?.chat_id||null})),nextCursor:result.nextCursor||null};
    });
  }
  async read(provider,id,{preview=false,managedActivity=false}={}){
    this.validateProvider(provider);this.validateId(id);
    const adapter=this.localAdapter(provider);
    if(adapter){
      const exclude=provider==='claude'?undefined:this.store.nativeSessionIds(provider);
      if(exclude?.has(id)&&!(managedActivity&&provider==='antigravity'))throw new Error('这段对话已由星港管理');
      const result=await adapter.read(id,{preview,exclude});
      this.validateProvider(provider);
      if(result.id!==id)throw new Error('历史工具返回了不匹配的对话');
      return result;
    }
    return this.use(provider,async rpc=>{
      const {thread}=await rpc.request('thread/read',{threadId:id,includeTurns:false});
      if(thread.id!==id)throw new Error('Codex 返回了不匹配的对话');
      const source={...historySummary(thread),messages:[]};
      let cursor=null,bytes=0;const seen=new Set(),turnIds=new Set();
      for(let page=0;page<1000;page++){
        const result=await rpc.request('thread/turns/list',{threadId:id,limit:preview?3:20,sortDirection:'asc',itemsView:'full',cursor});
        for(const turn of result.data){
          if(turnIds.has(turn.id))throw new Error('Codex 历史分页重复，请稍后重试');
          turnIds.add(turn.id);
          if(turn.itemsView&&turn.itemsView!=='full')throw new Error('Codex 未返回完整消息，请升级 Codex 后重试');
        }
        const messages=convertTurns(result.data,source.created);
        if(!preview&&messages.some(m=>m.content.length>2000000))throw new Error('单条消息过长，无法完整导入');
        bytes+=messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0);
        if(bytes>64*1024*1024)throw new Error('对话文字超过 64 MB，无法一次导入');
        source.messages.push(...messages);
        if(preview){const shown=source.messages.slice(0,12).map(m=>({...m,content:m.content.slice(0,6000)}));return {...source,messages:shown,partial:!!result.nextCursor||source.messages.length>12||source.messages.some(m=>m.content.length>6000)};}
        cursor=result.nextCursor;
        if(!cursor)return source;
        if(seen.has(cursor))throw new Error('Codex 历史分页重复，请稍后重试');
        seen.add(cursor);
      }
      throw new Error('对话轮次过多，无法一次导入');
    });
  }
  async import(provider,{id,group_id=null,project_id=null}={},workbench=false){
    this.validateProvider(provider);this.validateId(id);
    if(workbench && (group_id !== null || project_id !== null && (typeof project_id !== 'string' || !this.store.workbench.get(project_id)))) throw new Error('目标项目不存在，请重新选择');
    if(group_id!==null&&(typeof group_id!=='string'||!this.store.db.prepare('SELECT id FROM groups WHERE id=?').get(group_id)))throw new Error('目标分组不存在，请重新选择');
    const existing=this.store.historyImport(provider,id,workbench);
    if(existing)return {status:'skipped',chatId:existing.chat_id};
    const source=await this.read(provider,id);
    return this.store.importHistory(provider,source,group_id,{workbench,projectId:project_id});
  }
  // Desk threads earlier versions left in Codex's list, before one-off desks went ephemeral.
  // Match only native IDs recorded for real desks. Collect pages before archiving.
  async archiveCodexDesks({before,keep=new Set()}){
    const pending=new Set(this.store.db.prepare('SELECT native_id FROM codex_desk_threads').all().map(row=>row.native_id).filter(id=>!keep.has(id)));
    if(!pending.size)return {archived:0,failed:0};
    return this.use('codex',async rpc=>{
      const targets=[],seen=new Set();let cursor=null;
      for(let page=0;page<1000;page++){
        const result=await rpc.request('thread/list',{limit:100,cursor,archived:false,modelProviders:[],sortKey:'updated_at',useStateDbOnly:true});
        for(const thread of result.data||[])if(pending.has(thread.id)){
          pending.delete(thread.id);
          if(thread.updatedAt<before)targets.push(thread.id);
        }
        cursor=result.nextCursor;if(!cursor)break;
        if(seen.has(cursor))throw new Error('Codex 历史分页重复，请稍后重试');
        seen.add(cursor);
      }
      let archived=0,failed=0;
      const forget=this.store.db.prepare('DELETE FROM codex_desk_threads WHERE native_id=?');
      // All pages were read: missing IDs are already archived or gone.
      if(!cursor)for(const id of pending)forget.run(id);
      for(const threadId of new Set(targets)){
        if(this.closing)break;
        if(!this.store.db.prepare('SELECT 1 FROM codex_desk_threads WHERE native_id=?').get(threadId)||this.store.resumableSessionIds('codex').has(threadId))continue;
        try{await rpc.request('thread/archive',{threadId});forget.run(threadId);archived++;}catch{failed++;}
      }
      return {archived,failed};
    });
  }
  async close(){
    this.closing=true;
    await Promise.allSettled([this.worker.close(),...Array.from(this.connections,rpc=>rpc.close())]);
  }
}
