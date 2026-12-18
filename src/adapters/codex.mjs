import {computerNames} from '../redacted-mcp.mjs';
import {computerAuthorizationError,computerModelMatches} from '../computer-use/capabilities.mjs';
import { retryWindow, retryTimeoutMessage } from './retry-window.mjs';
import { JsonRpc } from '../process.mjs';
import { codexPermissions } from '../codex-permissions.mjs';
import { codexContext, contextSample } from '../context.mjs';
import { parseCodexActivity, recordCodexChild } from './codex-events.mjs';
import { companionWaitFollowUp } from '../companion-limits.mjs';

export async function connectCodex(runtime, cwd, handlers={}) {
  const {initializeTimeoutMs=60000,...callbacks}=handlers;
  const rpc=new JsonRpc(runtime.command,[...runtime.prefixArgs,'app-server','--stdio'],{cwd,...callbacks,env:{...runtime.env,...callbacks.env}});
  try {
    const initialized=await rpc.request('initialize',{clientInfo:{name:'harness_hub',title:'Harness Hub',version:'0.1.0'},capabilities:{experimentalApi:true}},initializeTimeoutMs);
    if(!initialized||typeof initialized!=='object'||Array.isArray(initialized))throw new Error('initialize 未返回 App Server 响应对象');
    rpc.notify('initialized');return rpc;
  } catch(e) {await rpc.close().catch(()=>{});throw new Error('App Server initialize · '+e.message,{cause:e});}
}

// `ephemeral` asks for a thread Codex keeps out of its saved history (and so out of the Codex
// app), for one-off desks nobody resumes. A server without the option just saves it as usual.
export async function runCodex({runtime,options,session,threadName,ephemeral=false,prompt,contextTools,turnMcp,authorizedModel,contextEnv={},images=[],goalObjective,cwd,roomDirs=[],signal,emit,setControl,reconcileIntervalMs=15000,reconcileAfterMs=45000,retryTimeoutMs}) {
  const permissions=codexPermissions(options,cwd,roomDirs);
  let modelDrift;
  let rpc,threadId,turnId,canceled=false,pendingTurn=null,goal=null,paused=false,model=null;
  // Turns that already ended. Their late deltas must not append to the answer.
  const parts=new Map(), approvals=new Map(), activityState={}, doneTurns=new Set(),computerRequestIds=new Set();
  let lastNativeEventAt=Date.now(),reconcileTimer=null,checking=null,probeError=null,probeDisabled=false;
  const text=()=>[...parts.values()].filter(Boolean).join('\n\n');
  const endTurn=(turn)=>{if(pendingTurn){const resolve=pendingTurn;pendingTurn=null;resolve(turn);}};
  const retry=retryWindow(emit,()=>endTurn({status:'failed',error:{message:retryTimeoutMessage}}),retryTimeoutMs);
  const stop=async()=>{
    canceled=true;
    if(rpc && threadId && options.mode==='goal') {
      try { const r=await rpc.request('thread/goal/set',{threadId,status:'paused'},5000);emit({type:'goal',goal:r.goal}); }catch{}
    }
    if(rpc && threadId && turnId) try {await rpc.request('turn/interrupt',{threadId,turnId},5000);}catch{}
    if(rpc) await rpc.close();
  };
  const onAbort=()=>{stop().catch(()=>{});};
  const revokeModel=()=>{
    modelDrift=computerAuthorizationError('Codex 实际模型已变更或无法确认');
    modelDrift.beforeLaunch=false;
    turnMcp.close?.('revoke');
    endTurn({status:'failed'});
    onAbort();
  };
  const childUpdate=(id,fields,options)=>{
    const event=recordCodexChild(activityState,id,fields,options);
    if(event)emit(event);
  };
  const onEvent=(method,p)=>{
    if(method==='account/updated'){emit({type:'account-changed'});return;}
    if(method==='account/rateLimits/updated'){emit({type:'rate-limits',snapshot:p});return;}
    const spawn=p.thread?.source?.subAgent?.thread_spawn;
    if(method==='thread/started'&&spawn&&threadId&&(spawn.parent_thread_id===threadId||activityState.children?.[spawn.parent_thread_id])){
      const id=p.thread.id;
      childUpdate(id,{parentId:spawn.parent_thread_id,
        name:activityState.children?.[id]?.name||spawn.agent_nickname||spawn.agent_role||p.thread.agentNickname||p.thread.agentRole,
        depth:Number.isFinite(spawn.depth)?Math.max(0,spawn.depth-1):undefined,status:'running'},{spawn:true});
      return;
    }
    if(p.threadId && threadId && p.threadId!==threadId){
      const child=activityState.children?.[p.threadId];
      if(!child)return;
      for(const event of parseCodexActivity(method,p,activityState)){
        if(event.type==='tool')emit({...event,id:p.threadId+':'+event.id,scope:p.threadId});
        if(event.type==='activity')emit({...event,item:{...event.item,id:p.threadId+':'+event.item.id,scope:p.threadId}});
        if(event.type==='subagent')emit(event);
      }
      if(method==='turn/started'&&child.turnId!==p.turn?.id){
        childUpdate(p.threadId,{status:'running',turnId:p.turn?.id,result:''},{restart:true});
      }
      if(method==='turn/completed'&&(!child.turnId||child.turnId===p.turn?.id)){
        const status=p.turn?.status==='completed'?'complete':p.turn?.status==='interrupted'?'interrupted':p.turn?.status==='failed'?'error':'unknown';
        childUpdate(p.threadId,{status,turnId:p.turn?.id});
      }
      // Some servers expose the child reply without a turn/completed notification.
      if(method==='item/completed'&&p.item?.type==='agentMessage'&&p.item.phase==='final_answer'&&p.item.text&&
        (!child.turnId||!p.turnId||child.turnId===p.turnId)&&['running','unknown'].includes(child.status)){
        childUpdate(p.threadId,{status:'complete',turnId:p.turnId});
      }
      return;
    }
    if(p.turnId&&turnId&&p.turnId!==turnId)return;
    if(method==='turn/completed'&&p.turn?.id&&turnId&&p.turn.id!==turnId)return;
    if(doneTurns.has(p.turnId)||method==='turn/completed'&&doneTurns.has(p.turn?.id))return;
    lastNativeEventAt=Date.now();
    if(method.startsWith('item/')||method==='thread/tokenUsage/updated'||method==='turn/completed')retry.clear();
    if(method==='turn/started'){
      turnId=p.turn?.id;
      if(pendingTurn&&threadId&&p.threadId===threadId&&turnId)turnMcp?.confirmIdentity?.();
      emit({type:'input-state'});
    }
    for(const event of parseCodexActivity(method,p,activityState))emit(event);
    if(method==='serverRequest/resolved'){
      const id=String(p.requestId);if(approvals.delete(id))emit({type:'approval-resolved',id});
    }
    if(method==='item/agentMessage/delta'||method==='item/plan/delta') {
      const id=p.itemId || 'message';parts.set(id,(parts.get(id)||'')+(p.delta||''));emit({type:'replace',text:text()});
    }
    if(method==='item/started' || method==='item/completed') {
      const item=p.item || {};
      if(item.type==='contextCompaction')emit({type:'context',context:contextSample({model,basis:'codex-last',status:method==='item/started'?'compacting':'waiting'})});
      if(['agentMessage','plan'].includes(item.type) && typeof item.text==='string') {parts.set(item.id,item.text);emit({type:'replace',text:text()});}
    }
    if(method==='thread/tokenUsage/updated') {emit({type:'usage',usage:p.tokenUsage});emit({type:'context',context:codexContext(p.tokenUsage,model)});}
    if(method==='model/rerouted'){
      model=p.toModel;
      if(turnMcp?.confirmIdentity&&!computerModelMatches('codex',authorizedModel,model)){revokeModel();return;}
      emit({type:'context',context:contextSample({model,basis:'codex-last',status:'waiting'})});
    }
    if(method==='thread/goal/updated') {goal=p.goal;emit({type:'goal',goal});}
    if(method==='thread/goal/cleared') {goal=null;emit({type:'goal',goal:null});}
    if(method==='error') {
      const nativeError=turnMcp?'Codex 电脑操作轮次执行失败':p.error?.message;
      if(p.willRetry&&pendingTurn)retry.start();
      else if(p.willRetry===false)retry.clear();
      else emit({type:'notice',text:nativeError || 'Codex 报告执行错误'});
      emit({type:'diagnostic',kind:'native-error',turnId:p.turnId||turnId,willRetry:p.willRetry,error:nativeError||'',code:turnMcp?undefined:p.error?.codexErrorInfo});
      if(p.willRetry===false&&pendingTurn)endTurn({id:p.turnId||turnId,status:'failed',error:turnMcp?{message:nativeError}:p.error});
    }
    if(method==='turn/completed'){turnMcp?.suspendIdentity?.();if(p.turn?.id)doneTurns.add(p.turn.id);turnId=null;emit({type:'input-state'});endTurn(p.turn);}
  };
  const onRequest=async(request)=>{
    const {id,method,params={}}=request;
    if(method==='item/tool/call'&&contextTools){
      if(turnMcp&&(params.threadId!==threadId||params.turnId&&params.turnId!==turnId)){
        rpc.respond(id,{success:false,contentItems:[{type:'inputText',text:'工具仅供当前主会话轮次调用'}]});
        return;
      }
      try{const output=await contextTools.call(params.tool,params.arguments);rpc.respond(id,{success:true,contentItems:[{type:'inputText',text:JSON.stringify(output)}]});}
      catch(error){rpc.respond(id,{success:false,contentItems:[{type:'inputText',text:error.message}]});}
    }else if(['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/tool/requestUserInput','tool/requestUserInput'].includes(method)) {
      approvals.set(String(id),request);
      const question=method.endsWith('requestUserInput');
      // The native reviewer owns escalations in this mode. Questions always need host input.
      emit({type:'approval',request:{id:String(id),provider:'codex',kind:question?'question':'permission',
        unattendedFallback:question||permissions.approvalsReviewer==='user',method,params}});
    } else if(method==='item/permissions/requestApproval') {
      rpc.respond(id,{permissions:{},scope:'turn'});
      emit({type:'notice',text:'工具请求额外权限，当前界面尚未支持此类授权，已保持原权限。'});
    } else if(method==='mcpServer/elicitation/request') {
      if(turnMcp?.computer&&params.serverName===turnMcp.name){
        // The native form has no arguments. It only allows the call to reach the gateway.
        const key=String(id),metadata=params._meta?.tool_name;
        if(computerRequestIds.has(key)||computerRequestIds.size>=96){
          turnMcp.close?.('revoke');
          rpc.respond(id,{action:'decline',content:null});
          return;
        }
        computerRequestIds.add(key);
        const names=[...computerNames].filter(name=>metadata===name||
          (params.message||'').includes('__'+name)||
          new RegExp('(?:^|[^a-z0-9_])'+name+'(?:$|[^a-z0-9_])','i').test(params.message||''));
        const accepted=!canceled&&params.threadId===threadId&&turnId&&(!params.turnId||params.turnId===turnId)&&params.mode==='form'&&
          params.requestedSchema?.type==='object'&&!Object.keys(params.requestedSchema.properties??{}).length&&names.length===1;
        rpc.respond(id,{action:accepted?'accept':'decline',content:accepted?{}:null});
        return;
      }
      rpc.respond(id,{action:'cancel'});emit({type:'notice',text:'MCP 请求交互认证，请在原工具完成配置后重试。'});
    } else rpc.respondError(id,`Harness Hub 尚不支持 ${method}`);
  };
  try {
    if(turnMcp){
      let original;
      try{
        original=await connectCodex(runtime,cwd);
        const settings=await original.request('config/read',{cwd,includeLayers:false},8000);
        const existing=settings.config?.shell_environment_policy?.exclude;
        const exclude=[...(Array.isArray(existing)?existing:[]),turnMcp.envKey];
        signal?.throwIfAborted();
        const overrides=[
          `mcp_servers.${turnMcp.name}.url=${JSON.stringify(turnMcp.url)}`,
          `mcp_servers.${turnMcp.name}.bearer_token_env_var=${JSON.stringify(turnMcp.envKey)}`,
          `mcp_servers.${turnMcp.name}.tool_timeout_sec=${Math.ceil((turnMcp.requestTimeoutMs??52000)/1000)+3}`,
          `shell_environment_policy.exclude=${JSON.stringify(exclude)}`,
          // Native Codex computer use takes the foreground; this turn uses StarPort's background tools.
          'features.computer_use=false',
          'features.multi_agent=false',
          'features.multi_agent_v2={enabled=false, max_concurrent_threads_per_session=1}',
          'agents.enabled=false',
          'agents.max_depth=0',
        ];
        runtime={...runtime,prefixArgs:[...runtime.prefixArgs,...overrides.flatMap(value=>['-c',value])]};
      }finally{await original?.close();}
    }
    rpc=await connectCodex(runtime,cwd,{env:{...contextEnv,...turnMcp?.env},onEvent,onRequest});
    if(turnMcp){
      const incompatible='当前 Codex 版本无法确认电脑操作的隔离配置，请更新 Codex 后重试';
      const [{config},{data:features}]=await Promise.all([
        rpc.request('config/read',{cwd,includeLayers:false},8000),
        rpc.request('experimentalFeature/list',{limit:200},8000),
      ]).catch(()=>{throw Error(incompatible);});
      if(config?.agents?.enabled!==false||config.agents.max_depth!==0||
        !['multi_agent','multi_agent_v2'].every(name=>features?.some(feature=>feature.name===name&&feature.enabled===false))||
        features.some(feature=>feature.name==='computer_use'&&feature.enabled!==false)||
        !config?.shell_environment_policy?.exclude?.includes(turnMcp.envKey))
        throw Error(incompatible);
    }
    signal?.addEventListener('abort',onAbort,{once:true});
    if(signal?.aborted){await stop();throw Object.assign(new Error('已停止'),{canceled:true});}
    const config={cwd,approvalPolicy:permissions.approvalPolicy,approvalsReviewer:permissions.approvalsReviewer,sandbox:permissions.sandbox};
    if(contextTools&&!session)config.dynamicTools=(contextTools.sessionDefinitions||contextTools.definitions).map(def=>({type:'function',...def}));
    if(options.model)config.model=options.model;
    let result;
    try {
      result=await rpc.request(session?'thread/resume':'thread/start',session?{...config,threadId:session}:{...config,experimentalRawEvents:false,...ephemeral?{ephemeral:true}:{}});
    } catch(error) {
      // Only a refusal of this exact resume proves that no turn was sent.
      // Never retry an uncertain turn/start, interrupt the owner, or remove its lock.
      const writer=error.message.match(/^thread (\S+) already has an active writer[.!]?$/i);
      if(session&&writer?.[1]===session&&!signal?.aborted)
        throw Object.assign(new Error('Codex 底层会话正被另一个窗口或工具占用。本条消息未送达；释放占用后可重试连接，或在独立会话中继续。'),{codexWriterConflict:true});
      throw error;
    }
    threadId=result.thread.id;activityState.rootThreadId=threadId;model=result.model;
    if(turnMcp?.confirmIdentity){
      if(!computerModelMatches('codex',authorizedModel,model)){
        turnMcp.close?.('revoke');
        throw computerAuthorizationError('Codex 实际模型与授权不一致');
      }
      const reviewer=result.approvalsReviewer==='guardian_subagent'?'auto_review':result.approvalsReviewer;
      if(result.approvalPolicy!==permissions.approvalPolicy||reviewer!==permissions.approvalsReviewer||
          result.sandbox?.type!==permissions.sandboxPolicy.type){
        turnMcp.close?.('revoke');
        throw computerAuthorizationError('Codex 实际权限模式与授权不一致');
      }
    }
    // Trust what the server made, not what was asked: only a thread it confirms as ephemeral
    // is unnamed, left unresumable and spared the status check (it cannot list its turns).
    const unsaved=!session&&result.thread.ephemeral===true;
    if(unsaved)probeDisabled=true;
    emit({type:'session',id:threadId,model,...unsaved?{ephemeral:true}:{}});
    // Name only the thread Starport is using, never the source of an import.
    // Preserve a custom name set elsewhere; repair old unnamed Starport threads.
    if(threadName&&!unsaved&&(!session||!result.thread.name||result.thread.name.startsWith('StarPort · '))) {
      try {await rpc.request('thread/name/set',{threadId,name:threadName},5000);}
      catch {emit({type:'notice',text:'未能设置 Codex 会话名称，连接仍可继续。'});}
    }
    const reconcileTurn=()=>{
      if(checking||probeDisabled||rpc.ended||canceled||!pendingTurn||!turnId||approvals.size||Date.now()-lastNativeEventAt<reconcileAfterMs)return;
      const expectedTurnId=turnId;
      checking=(async()=>{
        try{
          const snapshot=await rpc.request('thread/read',{threadId,includeTurns:true},10000);
          if(canceled||!pendingTurn||turnId!==expectedTurnId||snapshot.thread?.id!==threadId)return;
          const turn=snapshot.thread.turns?.find(row=>row.id===expectedTurnId);
          if(!turn||!['completed','failed','interrupted'].includes(turn.status))return;
          // Trust only the terminal status of this exact turn. Silence or an
          // idle process alone is not a reason to stop thinking or tools.
          for(const item of turn.items||[])onEvent('item/completed',{threadId,turnId:expectedTurnId,item});
          emit({type:'diagnostic',kind:'recovered-terminal',turnId:expectedTurnId,status:turn.status});
          onEvent('turn/completed',{threadId,turn});
        }catch(error){
          if(canceled||!pendingTurn||turnId!==expectedTurnId||rpc.ended)return;
          if(probeError!==error.message){probeError=error.message;emit({type:'diagnostic',kind:'status-check-failed',turnId:expectedTurnId,error:error.message});}
          if(/unknown method|method not found|not supported|unsupported/i.test(error.message))probeDisabled=true;
        }finally{checking=null;}
      })();
    };
    reconcileTimer=setInterval(reconcileTurn,reconcileIntervalMs);reconcileTimer.unref();
    setControl({stop,inputMode:'steer',canSend:()=>!turnMcp?.computer&&!!turnId&&!canceled,
      steer:async(text,{images=[]}={})=>{
        if(!turnId||canceled)throw new Error('当前任务已结束；输入已保留，请重新发送。');
        const input=[{type:'text',text,text_elements:[]},...images.map(image=>({type:'localImage',path:image.path}))];
        const expectedTurnId=turnId,result=await rpc.request('turn/steer',{threadId,expectedTurnId,input},15000);
        if(result.turnId!==expectedTurnId)throw new Error('原工具未确认补充消息的目标任务');
        return {delivery:'accepted'};
      },
      answer:async(id,answer)=>{
        const request=approvals.get(String(id));if(!request)throw new Error('该请求已失效');
        if(request.method.endsWith('requestUserInput')) {
          if(!['accept','skip'].includes(answer.decision))throw new Error('无效的审批选项');
          const response={};
          for(const q of answer.decision==='skip'?[]:request.params.questions || []) {
            const value=answer.answers?.[q.id];
            if(!(typeof value==='string'||Array.isArray(value)&&value.every(v=>typeof v==='string')) || !value.length || JSON.stringify(value).length>10000)throw new Error('请输入问题的回答');
            response[q.id]={answers:Array.isArray(value)?value:[value]};
          }
          rpc.respond(request.id,{answers:response});
        } else {
          if(!['accept','acceptForSession','decline','cancel'].includes(answer.decision))throw new Error('无效的审批选项');
          rpc.respond(request.id,{decision:answer.decision});
        }
        approvals.delete(String(id));emit({type:'approval-resolved',id:String(id)});
      },
      goal:async(action)=>{
        if(action==='pause') {paused=true;const r=await rpc.request('thread/goal/set',{threadId,status:'paused'});goal=r.goal;emit({type:'goal',goal});if(turnId)await rpc.request('turn/interrupt',{threadId,turnId});}
        else if(action==='clear'){paused=true;await rpc.request('thread/goal/clear',{threadId});goal=null;emit({type:'goal',goal:null});}
        else throw new Error('无效目标操作');
      }
    });
    if(options.mode==='goal') {
      const current=await rpc.request('thread/goal/get',{threadId});
      const requested=options.objective?.trim();
      const params={threadId,status:'active'};
      if(!current.goal || ['complete','budgetLimited'].includes(current.goal.status) || (requested && requested!==current.goal.objective)) params.objective=requested||goalObjective||prompt;
      if(options.tokenBudget)params.tokenBudget=options.tokenBudget;
      const r=await rpc.request('thread/goal/set',params);goal=r.goal;emit({type:'goal',goal});
    } else {
      const current=await rpc.request('thread/goal/get',{threadId}).catch(()=>({goal:null}));
      if(current.goal?.status==='active'){const r=await rpc.request('thread/goal/set',{threadId,status:'paused'});emit({type:'goal',goal:r.goal});}
    }
    let nextPrompt=prompt,firstTurn=true,followedUp=false;
    while(!canceled) {
      const complete=new Promise(resolve=>{pendingTurn=resolve;});
      // Send the boundary on every turn, including resumed threads and goal continuation.
      // This also revokes any broader policy retained by a previously full-access session.
      const params={threadId,approvalPolicy:permissions.approvalPolicy,approvalsReviewer:permissions.approvalsReviewer,sandboxPolicy:permissions.sandboxPolicy,input:[{type:'text',text:nextPrompt,text_elements:[]},...(firstTurn?images.map(image=>({type:'localImage',path:image.path})):[])]};
      if(options.mode==='plan'||options.mode==='chat'||options.mode==='goal')params.collaborationMode={mode:options.mode==='plan'?'plan':'default',settings:{model:options.model||result.model,reasoning_effort:options.effort||result.reasoningEffort||null,developer_instructions:null}};
      if(options.effort)params.effort=options.effort;
      if(typeof options.fastMode==='boolean')params.serviceTierForTurn=options.fastMode?'priority':'default';
      if(options.model)params.model=options.model;
      const started=await rpc.request('turn/start',params);
      if(modelDrift)throw modelDrift;
      turnId=started.turn.id;
      if(!doneTurns.has(turnId))turnMcp?.confirmIdentity?.();
      emit({type:'input-state'});
      firstTurn=false;
      const completed=await Promise.race([complete,rpc.closed.then(error=>{throw error;})]);
      turnId=null;
      if(modelDrift)throw modelDrift;
      if(canceled)throw Object.assign(new Error('已停止'),{canceled:true});
      if(completed?.status==='failed')throw new Error(turnMcp?'Codex 电脑操作轮次执行失败':completed.error?.message||'Codex 执行失败');
      if(completed?.status==='interrupted' && !paused)throw Object.assign(new Error('执行已中断'),{canceled:true});
      if(!paused&&completed?.status==='completed'){
        const followUp=!turnMcp&&companionWaitFollowUp(contextTools,emit);
        if(followUp){
          followedUp=true;
          // The next text event replaces the previous draft without flashing
          // an empty answer while the model is working.
          parts.clear();
          nextPrompt=followUp.prompt;
          continue;
        }
      }
      if(options.mode!=='goal' || paused)break;
      const current=await rpc.request('thread/goal/get',{threadId});goal=current.goal;emit({type:'goal',goal});
      if(!goal || goal.status!=='active')break;
      emit({type:'notice',text:'当前目标仍有效，继续下一步。'});
      nextPrompt='继续完成当前已设置的目标。核实完成条件；完成后更新目标状态。若需要用户决策或外部条件，请明确说明并按原生目标规则处理，不要重复无效尝试。';
      await new Promise(resolve=>setTimeout(resolve,300));
    }
    if(followedUp&&!canceled){
      const answer=text();
      if(!answer)emit({type:'replace',text:answer});
      emit({type:'final-answer',text:answer});
    }
  } catch(e) {if(canceled)e.canceled=true;throw e;}
  finally {turnMcp?.suspendIdentity?.();retry.clear();clearInterval(reconcileTimer);signal?.removeEventListener('abort',onAbort);if(rpc)await rpc.close();if(checking)await checking;}
}
