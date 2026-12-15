import { randomUUID } from 'node:crypto';
import { JsonRpc } from '../process.mjs';
import { effortChoices } from '../effort.mjs';
import { nativeApprovals } from './native-approvals.mjs';
import { companionWaitFollowUp } from '../companion-limits.mjs';

const workspaceFor=cwd=>({workspacePath:cwd,workspaceKey:cwd});
const modelId=ref=>ref?.providerId&&ref?.modelId?`${ref.providerId}/${ref.modelId}`:'';

function connect(runtime,cwd,handlers={},env={}){
  return new JsonRpc(runtime.command,[...runtime.prefixArgs,'app-server','--stdio'],{cwd,env:{...runtime.env,...env},rpcVersion:null,...handlers});
}

function newSession(rpc,cwd,options={}){
  return rpc.request('session/create',{workspace:workspaceFor(cwd),persistence:'deferred',titleGenerationEnabled:false,...options},30000);
}

export function zcodeCatalog(settings={}){
  const available=settings.model?.available||[],current=modelId(settings.model?.current);
  const models=available.filter(row=>!row.disabledReason&&modelId(row.ref)).map(row=>({id:modelId(row.ref),
    label:row.providerLabel?`${row.label} · ${row.providerLabel}`:row.label,
    effort:effortChoices(row.reasoning?.levels||[],{defaultLevel:row.reasoning?.defaultLevel})}));
  return {models,source:'native',effort:models.find(row=>row.id===current)?.effort||null};
}

export async function zcodeModels(runtime,cwd){
  const rpc=connect(runtime,cwd,{onRequest:request=>rpc.respondError(request.id,'模型列表探测不授权任何操作')});
  try{
    const snapshot=await newSession(rpc,cwd);
    if(!snapshot?.session?.sessionId)throw new Error('session/create 未返回 ZCode 会话 ID');
    return snapshot.settings?.model?zcodeCatalog(snapshot.settings):{models:[],source:'manual'};
  }finally{await rpc.close().catch(()=>{});}
}

export async function runZCode({runtime,options,session,prompt,images=[],cwd,contextTools,contextEnv,contextMcp,signal,emit,setControl,unattended,ephemeral}){
  let sessionId,inputId,turnId,completion,active=false,canceled=false,output='',replacing=false;
  const approvals=nativeApprovals('zcode',emit,unattended);
  const rpc=connect(runtime,cwd,{onEvent(method,event){
    if(!active||method!=='session/event'||event.sessionId!==sessionId)return;
    const payload=event.payload||{};
    if(event.type==='turn.started'&&payload.inputId===inputId)turnId=event.turnId;
    if(!turnId||event.turnId!==turnId&&payload.inputId!==inputId)return;
    if(event.type==='part.delta'&&payload.field==='text'&&payload.delta){
      output+=payload.delta;
      emit({type:replacing?'replace':'delta',text:payload.delta});replacing=false;
    }
    if(event.type==='part.delta'&&payload.field==='reasoning'&&payload.delta)
      emit({type:'activity',item:{id:payload.partId,kind:'thinking',status:'running'},delta:payload.delta});
    if(event.type==='tool.updated'&&payload.toolCallId){
      const status={scheduled:'pending',started:'running',progress:'running',result:'complete',error:'error'}[payload.kind];
      const output=payload.result??payload.error?.message??payload.stdoutTail;
      if(status)emit({type:'tool',id:payload.toolCallId,...payload.toolName?{name:payload.toolName}:{},status,
        ...payload.input!==undefined?{input:payload.input}:{},...output!==undefined?{output}:{}});
    }
    if(event.type==='turn.completed'||event.type==='turn.failed')completion.resolve({type:event.type,payload});
  },onRequest(request){
    if(request.method!=='interaction/requestPermission')return rpc.respondError(request.id,'星港没有启用此客户端能力');
    const p=request.params||{},allow=p.options?.find(option=>option.response?.decision==='allow'&&!option.response.permissionUpdates?.length&&!option.response.modifiedInput);
    const reply=decision=>rpc.respond(request.id,decision==='accept'?allow.response:{decision:'deny'});
    if(!active||canceled||p.sessionId!==sessionId||!allow)return reply('decline');
    const id=`zcode-${request.id}`;
    approvals.request({id,toolId:p.toolCallId||id,name:p.toolName||'工具操作',input:p.input,reason:p.reason,method:request.method,reply});
  }},contextEnv);
  const stop=async()=>{
    if(canceled)return;
    canceled=true;approvals.cancel();
    try{if(sessionId)await rpc.request('session/stop',{sessionId},1500);}catch{}
    await rpc.close();
  };
  const abort=()=>{stop().catch(()=>{});};
  setControl({stop,answer:approvals.answer});
  signal?.addEventListener('abort',abort,{once:true});
  try{
    if(signal?.aborted)await stop();
    const connectSession=mcpServers=>session
      ?rpc.request('session/resume',{sessionId:session,workspace:workspaceFor(cwd),...mcpServers?{mcpServers}:{}},30000)
      :newSession(rpc,cwd,{...options.permissionMode?{mode:options.permissionMode}:{},...mcpServers?{mcpServers}:{}});
    const mcpServers=contextMcp?[{...contextMcp.stdio,alwaysLoad:true,isolation:'session',timeoutMs:660000}]:null;
    const snapshot=await connectSession(mcpServers).catch(async error=>{
      if(!mcpServers||!/mcpServers|alwaysLoad|isolation|timeoutMs/.test(error.message))throw error;
      // Older clients reject the optional MCP fields. The turn-scoped command bridge still works.
      emit({type:'notice',text:'此 ZCode 版本无法注册星港 MCP，本轮可使用随会话提供的星港工具命令。'});
      return connectSession(null);
    });
    sessionId=snapshot.session?.sessionId;
    if(!sessionId)throw new Error('ZCode 没有返回会话 ID。');
    const settings=snapshot.settings||{};
    const current=settings.model?.current;
    const chosen=options.model?settings.model?.available?.find(row=>modelId(row.ref)===options.model&&!row.disabledReason)?.ref:current;
    if(options.model&&!chosen)throw new Error('当前 ZCode 账号无法选择该模型，请刷新模型列表。');
    const model=chosen?{...chosen,...options.effort?{options:{...chosen.options,reasoningLevel:options.effort}}:{}}:null;
    if(model&&(options.model||options.effort))await rpc.request('session/setModel',{sessionId,model,persistAsWorkspaceLastUsed:false},15000);
    if(session&&options.permissionMode&&settings.mode?.current!==options.permissionMode)
      await rpc.request('session/setMode',{sessionId,mode:options.permissionMode},15000);
    await rpc.request('session/subscribe',{sessionId,deliveryKind:'desktop-continuous',includeSnapshot:false},15000);
    emit({type:'session',id:sessionId,model:modelId(model),ephemeral});
    let nextPrompt=prompt,turnImages=images;
    for(;;){
      inputId=randomUUID();turnId=null;completion=Promise.withResolvers();active=true;
      await rpc.request('session/send',{sessionId,inputId,content:nextPrompt,...turnImages.length?{attachments:turnImages.map(image=>({kind:'image',mimeType:image.mime,dataBase64:image.data,filename:image.name||'image'}))}:{}},30000);
      const {type,payload}=await Promise.race([completion.promise,rpc.closed.then(error=>{throw error;})]);
      if(canceled||payload.resultType==='cancelled')throw Object.assign(new Error('已停止'),{canceled:true});
      if(type==='turn.failed'||payload.resultType!=='success')throw new Error(payload.error?.message||payload.resultType||'ZCode 执行失败');
      if(payload.usage)emit({type:'usage',usage:payload.usage});
      const followUp=companionWaitFollowUp(contextTools,emit);
      if(!followUp){
        const text=payload.response||output;
        if(!text.trim())throw new Error('ZCode 未输出文字回复。');
        if(text!==output)emit({type:'replace',text});
        emit({type:'final-answer',text});
        break;
      }
      nextPrompt=followUp.prompt;turnImages=[];output='';replacing=true;
    }
  }finally{
    active=false;approvals.cancel();signal?.removeEventListener('abort',abort);await rpc.close();
  }
}
