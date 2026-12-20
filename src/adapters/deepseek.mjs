import { randomUUID } from 'node:crypto';
import { JsonRpc } from '../process.mjs';
import { nativeSubagentStatus } from '../subagents.mjs';
import { DeepseekLifecycle } from './deepseek-lifecycle.mjs';
import { isDeepseekDesktop, deepseekDesktopMetadata, deepseekCliMetadata } from '../deepseek-desktop.mjs';
import {requireClaudeNetworkProtection} from '../claude-network.mjs';
import {companionWaitFollowUp} from '../companion-limits.mjs';
import {deepseekContext} from '../context.mjs';
import {redactNativeTool} from '../redacted-mcp.mjs';
import {computerAuthorizationError} from '../computer-use/capabilities.mjs';
import {armDeepseekComputer,deepseekComputerOverlay,missingDeepseekMethod} from './deepseek-computer.mjs';

export function findDeepseekModel(catalog,{provider,model}) {
  const match=row=>row.id===model&&row.provider===provider;
  return catalog?.models?.find(match)||catalog?.hiddenModels?.find(match);
}

export async function deepseekSelection(options,runtime,cwd,signal,cachedModel) {
  const {provider,model}=requireDeepseekSelection(options);
  signal?.throwIfAborted();
  if(cachedModel?.provider===provider&&cachedModel.id===model)return resolveDeepseekSelection(options,[cachedModel]);
  const catalog=await (isDeepseekDesktop(runtime)
    ? deepseekDesktopMetadata(runtime,cwd,undefined,{provider,model,signal})
    : deepseekCliMetadata(runtime,cwd,{provider,model,signal})).catch(()=>null);
  signal?.throwIfAborted();
  return resolveDeepseekSelection({provider,model,effort:options.effort},catalog?.models);
}

function requireDeepseekSelection({provider,model}={}) {
  if(typeof provider!=='string'||!provider.trim())throw new Error('请在 DeepSeek 档位中选择服务渠道后再发送。');
  if(typeof model!=='string'||!model.trim())throw new Error('请在 DeepSeek 档位中选择模型后再发送。');
  return {provider,model};
}

export function resolveDeepseekSelection(options,models=[]) {
  const {provider,model}=requireDeepseekSelection(options);
  // The SDK retains a same-model prior effort when initialize omits this field.
  const match=models.find(entry=>entry.provider===provider&&entry.id===model);
  const effort=options.effort||match?.effort?.defaultLevel;
  return {provider,model,...effort?{reasoningEffort:effort}:{},
    ...Number.isSafeInteger(match?.contextWindow)&&match.contextWindow>0?{contextWindow:match.contextWindow}:{}};
}

export function parseDeepseekEvent(event,state={}) {
  const data=event.data||{},out=[];
  if(event.type==='assistant/message'){
    const text=(data.message?.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('');
    if(text)state.lastAssistantText=text;
    if(text)out.push({type:'delta',text:text+'\n\n'});
    state.messageIndex=(state.messageIndex||0)+1;
    const id=data.message?.id||`ds:${data.turn??state.turn??1}:${data.step??state.step??1}:${event.seq??state.messageIndex}`;
    for(const [index,block] of (data.message?.content||[]).entries()){
      if(['text','reasoning'].includes(block.type))out.push({type:'activity',item:{id:id+':'+index,kind:block.type==='reasoning'?'thinking':'text',nativeType:block.type,text:block.text||'',status:data.interrupted?'interrupted':'complete',stepIndex:data.step}});
    }
    if(data.usage){
      out.push({type:'usage',usage:data.usage});
      const context=deepseekContext(data.usage,state.contextWindow,state.model);
      if(context)out.push({type:'context',context});
    }
  }
  if(event.type==='step/start'){
    state.turn=data.turn;state.step=data.step;state.messageIndex=0;
    const step={type:'tool',id:`step-${data.turn}-${data.step}`,kind:'step',name:`步骤 ${data.step}`,status:'running'};
    if(data.turn>1)step.note=`第 ${data.turn} 轮`;
    out.push(step);
  }
  if(event.type==='step/end')out.push({type:'tool',id:`step-${data.turn}-${data.step}`,kind:'step',name:`步骤 ${data.step}`,status:'complete'});
  if(event.type==='tool/call'){
    const call={type:'tool',id:data.callId,kind:'tool',name:data.name,input:data.arguments,status:'running'};
    out.push(redactNativeTool(call,state.privateTools??=new Map()));
  }
  if(event.type==='tool/result'){
    // Real SDK shape (captured from live sessions): the call id lives on the
    // nested tool-result block (and on message.source.callId), and the text is
    // nested one level deeper; isError sits on the block, not on message.
    const msg=data.message||{};
    const block=msg.content?.find(b=>b.type==='tool-result');
    const id=block?.toolCallId||msg.toolCallId||msg.source?.callId;
    const text=((block?.content||msg.content)||[]).filter(b=>b.type==='text').map(b=>b.text).join('');
    if(id){
      const result={type:'tool',id,status:block?.isError||msg.isError?'error':'complete'};
      const record=redactNativeTool({...result,name:block?.toolName??data.name},state.privateTools);
      out.push(record.server?record:{...result,output:text||(data.meta?JSON.stringify(data.meta,null,2):''),
        ...(data.meta?{meta:data.meta}:{})});
    }
  }
  if(event.type==='turn/end')out.push({type:'end',reason:typeof data.reason==='string'?{kind:data.reason}:data.reason});
  return out;
}
const promptBlocks=(text,images=[])=>[{type:'text',text},...images.map(image=>({type:'image',data:image.data,mimeType:image.mime}))];

function resumeUnavailable(error,sessionId) {
  if(error.rpcCode===-32601)return true;
  if(!Number.isInteger(error.rpcCode))return false;
  const message=error.message;
  if(/^(?:method not found(?:: session\/resume)?|unknown DeepSeek Harness SDK runtime method: session\/resume)$/i.test(message))return true;
  // rc.5 serializes persistence errors as -32603 with only Error.message.
  const session=`session "${sessionId}"`;
  return message===session+' not found'||message.startsWith(session+' uses log format ')||
    message.startsWith(session+' contains ')&&message.includes('refusing to interpret the log')||
    message.startsWith(session+': stored log ')||message.startsWith('stored '+session+' failed validation:')||
    message.startsWith('cannot resume: session persistence is not configured');
}

export async function runDeepseek({runtime,options,deepseekModel,prompt,session,ephemeral=false,freshPrompt,contextTools,contextEnv={},images=[],cwd,signal,emit,setControl,turnMcp,authorizedModel}) {
  signal?.throwIfAborted();
  requireDeepseekSelection(options);
  await requireClaudeNetworkProtection(runtime);
  const resumeId=ephemeral?null:session;
  const computer=!!turnMcp?.computer;
  let sessionId=resumeId||'hub-'+randomUUID(),lifecycle,overlay,bridge;
  let rpc,canceled=false,accepting=false,finished=false,dispatching=false,resolveEnd,completionCheck,closing,replacing=false;
  let prePromptWork=false;
  const eventState={},queued=[];
  const complete=new Promise(resolve=>{resolveEnd=resolve;});
  const finish=reason=>{finished=true;accepting=false;resolveEnd(reason);};
  const close=()=>closing??=(rpc?rpc.close():Promise.resolve());
  const stop=async()=>{canceled=true;bridge?.close();await close();};
  const onAbort=()=>{stop().catch(()=>{});};
  const checkCompletion=()=>{
    clearImmediate(completionCheck);
    // Fold the current notification batch first. Completion still requires
    // native idle, settled children and their parent result handoff, never a
    // silence timeout or an assistant's promise to return later.
    completionCheck=setImmediate(async()=>{
      const reason=lifecycle.completion();if(!reason||canceled||finished||dispatching)return;
      if(!computer&&reason.kind==='completed'){
        const next=queued.shift();
        const followUp=next?null:companionWaitFollowUp(contextTools,emit);
        if(!next&&!followUp){finish(reason);return;}
        if(followUp)replacing=true;
        dispatching=true;
        lifecycle.parent.requiredTurn=Math.max(lifecycle.parent.requiredTurn,lifecycle.parent.turn+1);
        try{
          await rpc.request('session/prompt',{sessionId,contentBlocks:next?promptBlocks(next.text,next.images):promptBlocks(followUp.prompt)});
          if(next)emit({type:'input-consumed',id:next.id});
        }catch(error){finish({kind:'error',error:{message:error.message}});}
        finally{dispatching=false;checkCompletion();}return;
      }
      finish(reason);
    });
  };
  try{
    const {contextWindow,...selection}=await deepseekSelection(options,runtime,cwd,signal,deepseekModel);
    Object.assign(eventState,{contextWindow,model:selection.model});
    signal?.throwIfAborted();
    if(computer)overlay=await deepseekComputerOverlay();
    signal?.throwIfAborted();
    rpc=new JsonRpc(runtime.command,[...runtime.prefixArgs,'--profile','sdk',...(overlay?.args??[])],{cwd,ipc:computer,env:{...runtime.env,...contextEnv,DSH_MAX_TOKENS_AS_SUCCESS:'false'},
      onEvent(method,params){
        if(computer){
          const starting=method==='session.event'&&params.event?.type==='turn/start';
          if(method==='subagent.started'||starting&&(!lifecycle||sessionId!==params.sessionId||lifecycle.parent.started)){
            turnMcp.close('revoke');
            rpc.finish(computerAuthorizationError('DeepSeek Harness 代理或轮次已改变'));
            return;
          }
          // The IPC handler emits the only tool records for these turns.
          if(method==='session.event'&&['tool/call','tool/result','subagent/catalog'].includes(params.event?.type))return;
        }
        if(!lifecycle){
          // Resume can publish restoration events before the new prompt is sent.
          if(params.sessionId===resumeId&&params.event?.type==='turn/start')prePromptWork=true;
          return;
        }
        const {children}=lifecycle;
        lifecycle.observe(method,params);checkCompletion();
        if(method==='subagent.started'&&(params.parentSessionId===sessionId||children.has(params.parentSessionId))){
          emit({type:'subagent',id:params.childSessionId,parentId:params.parentSessionId,name:'Subagent',depth:children.get(params.childSessionId).depth,status:'running',updatedAt:Date.now(),source:'deepseek-sdk'});return;
        }
        if(method==='subagent.finished'&&children.has(params.childSessionId)){
          emit({type:'subagent',id:params.childSessionId,status:params.stopReason==='aborted'?'interrupted':params.status==='ok'?'complete':'error',activity:params.stopReason||'',updatedAt:Date.now(),source:'deepseek-sdk'});return;
        }
        const child=children.get(params.sessionId);
        if(params.sessionId!==sessionId&&!child)return;
        if(method==='session.status'&&child){emit({type:'subagent',id:params.sessionId,...params.status==='running'?{status:nativeSubagentStatus(params.status)}:{activity:params.status},updatedAt:Date.now(),source:'deepseek-sdk'});return;}
        if(method==='session.event'){
          if(!child&&params.event.type==='turn/start')eventState.lastAssistantText='';
          if(!child&&params.event.type==='turn/end'&&eventState.lastAssistantText)
            emit({type:'final-answer',text:eventState.lastAssistantText});
          if(params.event.type==='subagent/catalog'){
            const known=children.get(params.event.data?.childId);
            if(known?.name)emit({type:'subagent',id:params.event.data.childId,name:known.name,task:known.name,updatedAt:Date.now(),source:'deepseek-sdk'});
          }
          for(const event of parseDeepseekEvent(params.event,child?.state||eventState)){
            if(child){
              if(event.type==='tool')emit({...event,id:params.sessionId+':'+event.id,scope:params.sessionId});
              if(event.type==='activity')emit({...event,item:{...event.item,id:params.sessionId+':'+event.item.id,scope:params.sessionId}});
              continue;
            }
            if(replacing&&event.type==='delta'){replacing=false;emit({...event,type:'replace'});}
            else if(event.type!=='end')emit(event);
          }
        }
      },onRequest(request){rpc.respondError(request.id,'此 SDK 接口尚未提供交互审批支持');}
    });
    setControl(computer?{stop}:{stop,inputMode:'queue',canSend:()=>accepting&&!canceled,steer:async(text,{id,images=[]})=>{
      if(!accepting||canceled)throw new Error('当前任务已结束；输入已保留，请重新发送。');
      queued.push({text,id,images});return {delivery:'queued'};
    }});signal?.addEventListener('abort',onAbort,{once:true});
    if(signal?.aborted){await stop();throw Object.assign(new Error('已停止'),{canceled:true});}
    await rpc.request('initialize',{cwd,...selection},120000);
    signal?.throwIfAborted();
    if(canceled)throw new Error('已停止');
    if(resumeId){
      try{
        await rpc.request('session/resume',{sessionId:resumeId});
      }catch(error){
        if(computer&&!missingDeepseekMethod(error,'session/resume'))throw error;
        if(canceled||signal?.aborted||prePromptWork||!freshPrompt||!resumeUnavailable(error,resumeId))throw error;
        prompt=await freshPrompt();
        if(computer&&turnMcp.instructions)prompt=turnMcp.instructions+'\n\n'+prompt;
        if(prePromptWork)throw error;
        sessionId='hub-'+randomUUID();
      }
    }
    signal?.throwIfAborted();
    if(canceled)throw new Error('已停止');
    if(computer){
      bridge=await armDeepseekComputer(rpc,{sessionId,resumed:sessionId===resumeId,options,authorizedModel,turnMcp,emit});
      prompt=bridge.instructions+prompt;
    }
    lifecycle=new DeepseekLifecycle(sessionId);
    emit({type:'session',id:sessionId,model:selection.model,ephemeral});
    signal?.throwIfAborted();
    if(canceled)throw new Error('已停止');
    await rpc.request('session/prompt',{sessionId,contentBlocks:promptBlocks(prompt,images)});
    accepting=!finished;emit({type:'input-state'});
    const reason=await Promise.race([complete,rpc.closed.then(error=>{throw error;})]);
    if(computer&&!bridge.confirmed())throw computerAuthorizationError('DeepSeek Harness 未确认会话隔离');
    if(reason?.kind!=='completed')throw new Error(reason?.error?.message||`DeepSeek 执行未完成：${reason?.kind||'unknown'}`);
    bridge?.close();
    await rpc.request('shutdown',{},15000);
  }catch(error){
    if(computer){
      turnMcp.close('revoke');
      if(canceled||signal?.aborted)throw Object.assign(new Error('已停止'),{canceled:true});
      if(error.code!=='computer_authorization_changed')throw lifecycle
        ?new Error('DeepSeek Harness 电脑操作未正常结束。')
        :computerAuthorizationError('DeepSeek Harness 未确认主代理、模型或权限');
    }
    if(canceled)error.canceled=true;throw error;
  }finally{
    accepting=false;clearImmediate(completionCheck);signal?.removeEventListener('abort',onAbort);
    bridge?.close();
    try{await close();}finally{await overlay?.close();}
  }
}
