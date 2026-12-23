import {randomUUID,createHash} from 'node:crypto';
import {validateInput,validateReply} from './interactions.mjs';
import {isProviderId} from './provider-ids.mjs';
const conflict=message=>Object.assign(new Error(message),{status:409});
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
const requestDigest=({runId,draftReceipt,...request})=>createHash('sha256').update(JSON.stringify(stable(request))).digest('hex');
function receiptData(receipt){
  if(!receipt||typeof receipt!=='object')return null;
  const fields=['clientId','opId','baseRevision','editedAt','ordinal','appendId','length','source'];
  return Object.fromEntries(fields.flatMap(key=>{
    const value=receipt[key];
    return (typeof value==='string'&&value.length<=100)||Number.isSafeInteger(value)?[[key,value]]:[];
  }));
}
const legacyRequestDigest=request=>createHash('sha256').update(JSON.stringify(request)).digest('hex');

function normalizeCollab(collab){
  const mountId=typeof collab?.mountId==='string'&&collab.mountId.slice(0,100);
  const collabId=typeof collab?.collabId==='string'&&collab.collabId.slice(0,100);
  return mountId||collabId?{...mountId?{mountId}:{},...collabId?{collabId}:{},...collab.snapshot?{snapshot:collab.snapshot}:{}}:null;
}
function normalizeWorkflow(workflow){
  return workflow&&typeof workflow==='object'&&typeof workflow.mountId==='string'&&workflow.mountId
    ?{mountId:workflow.mountId.slice(0,100),...(typeof workflow.workflowId==='string'&&workflow.workflowId?{workflowId:workflow.workflowId.slice(0,100)}:{})}:null;
}
function normalizeCompanion(companion){
  if(!companion||typeof companion!=='object'||Array.isArray(companion))return null;
  const id=typeof companion.id==='string'&&companion.id.trim()?companion.id.trim().slice(0,100):'';
  const name=typeof companion.name==='string'&&companion.name.trim()?companion.name.trim().slice(0,80):'';
  const gearId=typeof companion.gearId==='string'?companion.gearId.trim().slice(0,100):'';
  const gearName=typeof companion.gearName==='string'?[...companion.gearName.trim()].slice(0,48).join(''):'';
  return id||name?{...id?{id}:{},...name?{name}:{},...gearId?{gearId}:{},...gearName?{gearName}:{}}:null;
}
function normalizeOptions(options){
  return options&&typeof options==='object'&&!Array.isArray(options)?{...options}:null;
}
function hashTarget({collab,workflow,provider,explicitProvider,options,companion,runRef}){
  if(collab)return '\0collab:'+(collab.mountId||collab.collabId);
  if(workflow)return '\0workflow:'+workflow.mountId;
  const parts=[];
  if(explicitProvider)parts.push('provider:'+provider);
  if(options)parts.push('options:'+JSON.stringify(Object.entries(options).sort(([a],[b])=>a.localeCompare(b))));
  if(companion)parts.push('companion:'+(companion.id||companion.name));
  if(runRef!=null)parts.push('runRef:'+String(runRef));
  return parts.length?'\0chat:'+parts.join('\0'):'';
}

// Unsent drafts are separate from conversation history and native input queues.
export function queuedMessageReceipt(row){
  const {inputHash,hashVersion,revised}=row.details;
  return {id:row.id,clientId:row.client_id,inputHash,hashVersion,...revised?{revised:true}:{}};
}

export class MessageQueue {
  constructor(store){
    this.store=store;this.db=store.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS queued_messages (
      id TEXT PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,content TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL,
      client_id TEXT NOT NULL,details TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL,position INTEGER,
      UNIQUE(chat_id,client_id));
      CREATE INDEX IF NOT EXISTS queue_chat ON queued_messages(chat_id,created);
      CREATE TABLE IF NOT EXISTS queue_versions (
      chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS queue_acceptances (
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL, queue_id TEXT NOT NULL, input_hash TEXT NOT NULL, hash_version INTEGER NOT NULL, request_hash TEXT, draft_receipt TEXT,
        PRIMARY KEY(chat_id,client_id));`);
    if(!this.db.prepare('PRAGMA table_info(queued_messages)').all().some(column=>column.name==='position'))
      this.db.exec('ALTER TABLE queued_messages ADD COLUMN position INTEGER');
    const versions=new Set(this.db.prepare('PRAGMA table_info(queue_versions)').all().map(column=>column.name));
    if(!versions.has('paused'))this.db.exec('ALTER TABLE queue_versions ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
    if(!versions.has('pause_reason'))this.db.exec('ALTER TABLE queue_versions ADD COLUMN pause_reason TEXT');
    const columns=new Set(this.db.prepare('PRAGMA table_info(queue_acceptances)').all().map(column=>column.name));
    if(!columns.has('request_hash'))this.db.exec('ALTER TABLE queue_acceptances ADD COLUMN request_hash TEXT');
    if(!columns.has('draft_receipt'))this.db.exec('ALTER TABLE queue_acceptances ADD COLUMN draft_receipt TEXT');
    this.accepted=this.db.prepare('SELECT queue_id,input_hash,hash_version,request_hash,draft_receipt FROM queue_acceptances WHERE chat_id=? AND client_id=?');
    this.remember=this.db.prepare('INSERT OR IGNORE INTO queue_acceptances (chat_id,client_id,queue_id,input_hash,hash_version,request_hash,draft_receipt) VALUES(?,?,?,?,?,?,?)');
    this.rememberTruncated=this.db.prepare(`INSERT OR IGNORE INTO queue_acceptances (chat_id,client_id,queue_id,input_hash,hash_version)
      SELECT chat_id,json_extract(details,'$.queuedMessage.clientId'),json_extract(details,'$.queuedMessage.id'),
        json_extract(details,'$.queuedMessage.inputHash'),COALESCE(json_extract(details,'$.queuedMessage.hashVersion'),0)
      FROM messages WHERE chat_id=? AND rowid>=? AND json_extract(details,'$.queuedMessage.clientId') IS NOT NULL
        AND json_extract(details,'$.queuedMessage.id') IS NOT NULL AND json_extract(details,'$.queuedMessage.inputHash') IS NOT NULL`);
    for(const {chat_id,ready,pause_reason} of this.db.prepare(`SELECT q.chat_id,MAX(q.state!='held') AS ready,v.pause_reason
      FROM queued_messages q LEFT JOIN queue_versions v ON v.chat_id=q.chat_id
      GROUP BY q.chat_id HAVING ready OR COALESCE(v.paused,0)=0`).all()){
      this.store.memory.atomic(()=>{
        // Old versions copied these queue-wide reasons into each row.
        this.db.prepare(`UPDATE queued_messages SET details=json_remove(details,'$.error')
          WHERE chat_id=? AND json_extract(details,'$.error') IN (
            '当前任务已停止，请确认后继续发送。','当前任务已停止或失败，请确认后继续发送。',
            '当前任务已失败，请确认后继续发送。','当前任务需要处理，请确认后继续发送。',
            '服务已重新启动，请确认后继续发送。','已从备份恢复，请确认后继续发送。',
            '未发送成功，请确认后继续发送。')`).run(chat_id);
        this.hold(chat_id,ready?'服务已重新启动':pause_reason||'服务已重新启动',true);
      });
    }
  }
  decode(row){return row?{...row,details:JSON.parse(row.details)}:null;}
  list(chatId){return this.db.prepare('SELECT * FROM queued_messages WHERE chat_id=? ORDER BY position,rowid').all(chatId).map(row=>this.decode(row));}
  get(chatId,id){return this.decode(this.db.prepare('SELECT * FROM queued_messages WHERE chat_id=? AND id=?').get(chatId,id));}
  receipt(chatId,clientId){return this.decode(this.db.prepare('SELECT * FROM queued_messages WHERE chat_id=? AND client_id=?').get(chatId,clientId));}
  meta(chatId){return this.db.prepare('SELECT version,paused,pause_reason FROM queue_versions WHERE chat_id=?').get(chatId);}
  snapshot(chatId){
    const queue=this.list(chatId),meta=this.meta(chatId);
    const queuePaused=queue.length>0&&(!!meta?.paused||queue.some(row=>row.state==='held'));
    return {queue,queueVersion:meta?.version||0,queuePaused,queuePauseReason:queuePaused?meta?.pause_reason||null:null};
  }
  isPaused(chatId){
    return !!this.db.prepare(`SELECT 1 FROM queued_messages q LEFT JOIN queue_versions v ON v.chat_id=q.chat_id
      WHERE q.chat_id=? AND (v.paused=1 OR q.state='held') LIMIT 1`).get(chatId);
  }
  bump(chatId){this.db.prepare('INSERT INTO queue_versions (chat_id,version) VALUES(?,1) ON CONFLICT(chat_id) DO UPDATE SET version=version+1').run(chatId);}
  setPause(chatId,paused,reason){
    this.db.prepare('UPDATE queue_versions SET paused=?,pause_reason=? WHERE chat_id=?').run(paused?1:0,reason,chatId);
  }
  move(chatId,{id,overId,queueVersion}={}){
    return this.store.memory.atomic(()=>{
      const current=this.snapshot(chatId),rows=current.queue;
      if(queueVersion!==current.queueVersion)throw conflict('等待队列已改变，请重新排序。');
      const from=rows.findIndex(row=>row.id===id),to=rows.findIndex(row=>row.id===overId);
      if(from<0||to<0)throw conflict('等待队列已改变，请重新排序。');
      if(from===to)return current;
      if(rows.slice(Math.min(from,to),Math.max(from,to)+1).some(row=>!['queued','held'].includes(row.state)))
        throw conflict('正在修改或发送的条目不能移动或越过。');
      const [moved]=rows.splice(from,1);
      rows.splice(to,0,moved);
      const save=this.db.prepare('UPDATE queued_messages SET position=? WHERE chat_id=? AND id=?');
      rows.forEach((row,index)=>save.run(index+1,chatId,row.id));
      this.bump(chatId);
      return this.snapshot(chatId);
    });
  }
  delivered(chatId,clientId){
    const row=this.db.prepare("SELECT * FROM messages WHERE chat_id=? AND json_extract(details,'$.queuedMessage.clientId')=? ORDER BY rowid DESC LIMIT 1").get(chatId,clientId);
    return this.decode(row);
  }
  acceptedDraft(chatId,request){
    if(!request.draftReceipt||typeof request.clientId!=='string')return null;
    const saved=this.accepted.get(chatId,request.clientId)?.draft_receipt;
    if(!saved)return null;
    const receipt=JSON.parse(saved);
    return receipt?.clientId===request.draftReceipt.clientId&&receipt?.opId===request.draftReceipt.opId?receipt:null;
  }
  replay(chatId,request){
    if(typeof request.clientId!=='string')return null;
    const accepted=this.accepted.get(chatId,request.clientId);
    if(!accepted?.request_hash)return null;
    if(accepted.request_hash!==requestDigest(request)&&accepted.request_hash!==legacyRequestDigest(request)){
      if(accepted.hash_version<4)return null;
      throw conflict('消息标识已用于另一条消息');
    }
    const row=this.receipt(chatId,request.clientId);
    if(row)return row;
    // A cancelled or replaced message has already been accepted. Its original target may have changed.
    const message=this.delivered(chatId,request.clientId);
    return message?{id:accepted.queue_id,state:'delivered',message}:{id:accepted.queue_id,state:'accepted'};
  }
  // attachments: metadata of rows the caller has already checked; they go out with the message.
  // collab / workflow / provider+options: the target architecture or model this draft waits to run with.
  add(chatId,{text,clientId,replyTo,attachments=[],collab=null,workflow=null,provider=null,options=null,companion,runRef=null,request=null,themeTurn=null}={}){
    validateInput(text);if(typeof clientId!=='string'||!/^[-\w]{1,100}$/.test(clientId))throw new Error('排队消息标识无效');
    const collabTarget=normalizeCollab(collab),workflowTarget=normalizeWorkflow(workflow);
    if(collabTarget&&workflowTarget)throw new Error('不能同时指定协作架构和工作流');
    const explicitProvider=!collabTarget&&!workflowTarget&&provider!=null&&provider!=='';
    if(explicitProvider&&!isProviderId(provider))throw new Error('未知工具');
    const cleanOpts=!collabTarget&&!workflowTarget?normalizeOptions(options):null;
    const cleanComp=!collabTarget&&!workflowTarget?normalizeCompanion(companion):null;
    const explicitTool=!collabTarget&&!workflowTarget&&companion===null;
    const cleanRunRef=!collabTarget&&!workflowTarget&&runRef!=null?String(runRef).slice(0,100):null;
    const targetKey=hashTarget({collab:collabTarget,workflow:workflowTarget,provider,explicitProvider,options:cleanOpts,companion:cleanComp,runRef:cleanRunRef});
    const original=(attachments.length?text+'\0'+attachments.map(row=>row.id).join(','):text)+targetKey;
    const hash=(version)=>createHash('sha256').update(original+(version>=2&&cleanComp?.gearId?'\0gear:'+cleanComp.gearId:'')+
      (version>=3&&explicitTool?'\0bare-tool':'')+
      (version>=4&&collabTarget?.snapshot?'\0seats:'+JSON.stringify(stable(collabTarget.snapshot)):'')+
      (version>=5&&themeTurn?'\0theme:'+JSON.stringify(stable(themeTurn)):'')).digest('hex');
    const hashVersion=themeTurn?5:4,inputHash=hash(hashVersion);
    const old=this.receipt(chatId,clientId);
    if(old){
      if((old.details.inputHash||createHash('sha256').update(old.content).digest('hex'))!==hash(old.details.hashVersion))throw conflict('消息标识已用于另一条消息');
      return old;
    }
    const message=this.delivered(chatId,clientId);
    if(message){
      const receipt=message.details.queuedMessage;
      if(receipt.inputHash!==hash(receipt.hashVersion))throw conflict('消息标识已用于另一条消息');
      return {id:receipt.id,state:'delivered',message};
    }
    const accepted=this.accepted.get(chatId,clientId);
    if(accepted){
      if(accepted.input_hash!==hash(accepted.hash_version))throw conflict('消息标识已用于另一条消息');
      return {id:accepted.queue_id,state:'accepted'};
    }
    const chat=this.store.chat(chatId);if(!chat)throw Object.assign(new Error('对话不存在'),{status:404});
    if(this.list(chatId).length>=64)throw conflict('队列已满，请先处理待发送消息');
    const reply=!collabTarget&&!workflowTarget?validateReply(this.store,chatId,replyTo):null,now=new Date().toISOString(),id=randomUUID();
    const rowProvider=explicitProvider?provider:chat.provider;
    const details={inputHash,hashVersion,targetVersion:1,...themeTurn?{themeTurn}:{},workId:'queue:'+chatId+':'+clientId,...reply?{replyTo:reply}:{},...attachments.length?{attachments}:{},
      ...collabTarget?{collab:collabTarget}:{},...workflowTarget?{workflow:workflowTarget}:{},
      ...cleanOpts?{options:cleanOpts}:{},...(cleanComp||explicitTool)?{companion:cleanComp}:{},...cleanRunRef?{runRef:cleanRunRef}:{}};
    return this.store.memory.atomic(()=>{
      this.db.prepare(`INSERT INTO queued_messages (id,chat_id,provider,content,state,revision,client_id,details,created,updated,position)
        VALUES(?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM queued_messages WHERE chat_id=?))`)
        .run(id,chatId,rowProvider,text,this.isPaused(chatId)?'held':'queued',0,clientId,JSON.stringify(details),now,now,chatId);
      this.remember.run(chatId,clientId,id,inputHash,details.hashVersion,request?requestDigest(request):null,JSON.stringify(receiptData(request?.draftReceipt)));
      this.store.touchChatActivity(chatId,now);
      this.bump(chatId);
      return this.get(chatId,id);
    });
  }
  editable(chatId,id,revision){
    const row=this.get(chatId,id);if(!row)throw Object.assign(new Error('排队消息已发送或删除'),{status:404});
    if(!Number.isSafeInteger(revision)||row.revision!==revision||!['queued','held','editing'].includes(row.state))throw conflict('消息已改变或正在发送，请刷新队列');
    return row;
  }
  change(row,state,details=row.details,content=row.content,provider=row.provider){
    const updated=this.db.prepare('UPDATE queued_messages SET state=?,provider=?,details=?,content=?,revision=revision+1,updated=? WHERE id=? AND chat_id=? AND revision=?').run(state,provider,JSON.stringify(details),content,new Date().toISOString(),row.id,row.chat_id,row.revision);
    if(!updated.changes)throw conflict('消息已改变，请刷新队列');this.bump(row.chat_id);
    if(state==='held'&&!this.meta(row.chat_id).paused)this.setPause(row.chat_id,true,null);
    return this.get(row.chat_id,row.id);
  }
  beginEdit(chatId,id,revision){const row=this.editable(chatId,id,revision);return this.change(row,'editing',{...row.details,editingFrom:row.state==='editing'?row.details.editingFrom||'held':row.state});}
  cancelEdit(chatId,id,revision){const row=this.editable(chatId,id,revision);return row.state==='editing'?this.change(row,this.isPaused(chatId)?'held':'queued',{...row.details,editingFrom:undefined,revised:true}):row;}
  edit(chatId,id,revision,text,target=null,attachments,themeTurn){
    const row=this.editable(chatId,id,revision);
    if(typeof text==='string'&&!text.trim()&&(attachments??row.details.attachments)?.length)text='请查看这些附件。';
    validateInput(text);
    const nextState=this.isPaused(chatId)?'held':'queued';
    const details={...row.details,editingFrom:undefined,revised:true};
    if(themeTurn!==undefined){if(themeTurn)details.themeTurn=themeTurn;else delete details.themeTurn;}
    if(!row.details.seatSnapshotInvalid||target){delete details.error;delete details.seatSnapshotInvalid;}
    // inputHash identifies the original enqueue request, including after an edit/retry.
    if(attachments!==undefined){
      if(attachments.length)details.attachments=attachments;else delete details.attachments;
    }
    let provider=row.provider;
    if(target&&typeof target==='object'){
      details.targetVersion=1;
      const chat=this.store.chat(chatId);
      const collabTarget=normalizeCollab(target.collab),workflowTarget=normalizeWorkflow(target.workflow);
      if(collabTarget&&workflowTarget)throw new Error('不能同时指定协作架构和工作流');
      if(collabTarget){
        provider=chat?.provider||row.provider;
        details.collab=collabTarget;
        delete details.workflow;delete details.options;delete details.companion;delete details.replyTo;delete details.runRef;
      }else if(workflowTarget){
        provider=chat?.provider||row.provider;
        details.workflow=workflowTarget;
        delete details.collab;delete details.options;delete details.companion;delete details.replyTo;delete details.runRef;
      }else{
        const nextProvider=target.provider||chat?.provider||row.provider;
        if(!isProviderId(nextProvider))throw new Error('未知工具');
        const changedProvider=nextProvider!==row.provider||!!row.details.collab||!!row.details.workflow;
        provider=nextProvider;
        delete details.collab;delete details.workflow;
        if(Object.hasOwn(target,'options')){
          const opts=normalizeOptions(target.options);
          if(opts)details.options=opts;else delete details.options;
        }else if(changedProvider)delete details.options;
        if(Object.hasOwn(target,'companion')){
          const comp=normalizeCompanion(target.companion);
          if(comp||target.companion===null)details.companion=comp;else delete details.companion;
        }else if(changedProvider)delete details.companion;
      }
    }
    return this.change(row,nextState,details,text,provider);
  }
  remove(chatId,id,revision){const row=this.editable(chatId,id,revision);this.erase(row);}
  erase(row){
    this.store.memory.atomic(()=>{
      // Rows created before acceptance tracking still need to acknowledge any later retry.
      const inputHash=row.details.inputHash||createHash('sha256').update(row.content).digest('hex');
      this.remember.run(row.chat_id,row.client_id,row.id,inputHash,row.details.hashVersion??0,null,null);
      this.db.prepare('DELETE FROM queued_messages WHERE id=? AND chat_id=?').run(row.id,row.chat_id);
      this.bump(row.chat_id);
      if(!this.db.prepare('SELECT 1 FROM queued_messages WHERE chat_id=? LIMIT 1').get(row.chat_id))
        this.setPause(row.chat_id,false,null);
    });
  }
  hold(chatId,reason='',all=false){
    this.store.memory.atomic(()=>{
      if(!this.db.prepare('SELECT 1 FROM queued_messages WHERE chat_id=? LIMIT 1').get(chatId))return;
      const meta=this.meta(chatId),pauseReason=reason||null;
      const changed=this.db.prepare("UPDATE queued_messages SET state='held',revision=revision+1,details=json_remove(details,'$.editingFrom'),updated=? WHERE chat_id=? AND "+(all?"state!='held'":"state IN ('queued','editing')"))
        .run(new Date().toISOString(),chatId);
      if(changed.changes||!meta?.paused||meta.pause_reason!==pauseReason){
        this.bump(chatId);
        this.setPause(chatId,true,pauseReason);
      }
    });
  }
  pause(chatId,reason=null){
    return this.store.memory.atomic(()=>{
      const current=this.snapshot(chatId);
      if(!current.queue.length||current.queuePaused&&!current.queue.some(row=>row.state==='queued'))return current;
      this.db.prepare("UPDATE queued_messages SET state='held',revision=revision+1,updated=? WHERE chat_id=? AND state='queued'")
        .run(new Date().toISOString(),chatId);
      this.bump(chatId);
      this.setPause(chatId,true,reason||null);
      return this.snapshot(chatId);
    });
  }
  resume(chatId){
    return this.store.memory.atomic(()=>{
      const current=this.snapshot(chatId);
      if(!current.queue.length){
        this.setPause(chatId,false,null);
        return current;
      }
      if(!current.queuePaused)return current;
      this.db.prepare(`UPDATE queued_messages SET state='queued',revision=revision+1,updated=?,
        details=CASE WHEN json_extract(details,'$.seatSnapshotInvalid') THEN details ELSE json_remove(details,'$.error') END
        WHERE chat_id=? AND state='held'`).run(new Date().toISOString(),chatId);
      this.bump(chatId);
      this.setPause(chatId,false,null);
      return this.snapshot(chatId);
    });
  }
  consume(row,details={}){
    return this.store.memory.atomic(()=>{
      const current=this.get(row.chat_id,row.id);if(!current||current.revision!==row.revision||current.state!=='dispatching')throw conflict('排队消息已改变');
      const user=this.store.message(row.chat_id,'user',row.provider,row.content,'complete',{...details,workId:row.details.workId||('queue:'+row.chat_id+':'+(row.client_id||row.id)),companionId:row.details.companion?.id??null,queuedMessage:queuedMessageReceipt(row),...row.details.replyTo?{replyTo:row.details.replyTo}:{}});
      this.erase(row);return user;
    });
  }
}
