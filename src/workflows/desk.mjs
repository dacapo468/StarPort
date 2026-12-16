// Runs one prompt in a desk nobody is watching. Approval requests are declined and questions
// skipped; the step time limit, when the user set one, is enforced with saved checkpoints.
// `idleStopMinutes` stops a desk that has shown no activity at all for that long (called companions).
import { redact } from '../process.mjs';
import { historyMessage } from '../history-context.mjs';
import { companionCheckpoint } from '../companion-limits.mjs';
import { clip, oneLine } from './common.mjs';

function describe(request){
  const params=request?.params||{},input=params.input||{};
  return clip(oneLine(params.command||input.command||input.file_path||params.toolName||request?.method||'权限请求'),160);
}

// `bare` leaves out the user's standing preferences and project instructions (exam seats).
// `callUserMessageId` is the source user message for a direct mention desk.
// `seat` names a collaboration seat with a restriction of its own ('blind': no Starport tool).
export async function runUnattended({runner,store,clockFactory},run,deskId,prompt,{attachments=[],minutes=0,idleStopMinutes=0,memory=null,historyRead=false,bare=false,callUserMessageId=null,disableCompanionCalls=false,seat=null,requireCompanionTools=false,userCompanionTurn=false,includeFailureTrace=true,onNote=()=>{},onRuntime=()=>{},onCheckpoint=()=>{}}={}){
  let started,watch,timer,monitorError,stopTask,stopError,stopRequested=false,checkpointSaved=false;
  function stopDesk(){
    stopRequested=true;
    return stopTask??=Promise.resolve().then(()=>runner.stop(deskId)).catch(error=>{
      stopError=error;stopTask=null;
    });
  }
  const retryStop=()=>{
    if(!stopTask&&runner.active.has(deskId))void stopDesk();
  };
  const monitor=handler=>()=>{
    if(stopRequested){retryStop();return;}
    if(monitorError)return;
    try{handler();}
    catch(error){monitorError=error;void stopDesk();}
  };
  const fallbackAnswered=request=>{
    onNote(request.kind==='question'?'伙伴提了问题；无人值守，已跳过':'需要审批的操作已自动拒绝：'+describe(request));
  };
  run.desks.add(deskId);
  try{
    started=await runner.start(deskId,prompt,attachments,{desk:true,fallbackAnswered,historyRead,...bare?{bare:true}:{},memory,callUserMessageId,disableCompanionCalls,requireCompanionTools,userCompanionTurn,...(seat?{seat}:{})});
    // Notices already present are Starport's own (context trimming); the tool's arrive later.
    const preset=started.assistant.details?.notices?.length||0;
    // Each time the tool was asked to carry on after stopping mid-turn, the card says so too.
    const continued=new Map();
    const forwardContinues=message=>{
      for(const entry of message?.details?.diagnostics||[]){
        if(!['antigravity-continued','companion-wait-nudged'].includes(entry.kind)||!(entry.attempt>(continued.get(entry.kind)||0)))continue;
        continued.set(entry.kind,entry.attempt);onNote(entry.note);
      }
    };
    const clock=clockFactory({minutes,idleStopMinutes}),runtime=()=>({...clock.snapshot(),messageId:started.assistant.id});
    onRuntime(runtime());
    const checkpoint=reason=>{
      const message=runner.active.get(deskId)?.message||store.messageById(deskId,started.assistant.id);
      if(!message)return false;
      const saved=companionCheckpoint(message,reason);
      message.details.checkpoints=[...(message.details.checkpoints||[]),saved].slice(-4);
      message.details.liveRevision=(message.details.liveRevision||0)+1;store.saveMessage(message);onCheckpoint(saved);
      return true;
    };
    const checkpointAndStop=reason=>{
      let checkpointError;
      try{checkpointSaved=checkpoint(reason);}
      catch(error){checkpointError=error;}
      finally{void stopDesk();}
      if(checkpointError)onNote('停止前的进度保存失败：'+redact(checkpointError.message));
      return checkpointSaved;
    };
    const inspect=()=>{
      const active=runner.active.get(deskId);if(!active||active.message?.status!=='running')return;
      for(const event of clock.poll(Date.now(),active.lastEventAt)){
        if(event.type==='idle')onNote(idleStopMinutes
          ?`连续 ${event.idleMinutes} 分钟未收到新活动，任务仍在运行；满 ${idleStopMinutes} 分钟仍无活动将停止，并以失败交回。`
          :`连续 ${event.idleMinutes} 分钟未收到新活动，任务仍在运行；不会因无活动自动停止。`);
        if(event.type==='resumed')onNote('已收到新的活动，伙伴继续工作。');
        if(event.type==='warning'){
          checkpoint('deadline-warning');
          onNote(`即将达到你设置的 ${minutes} 分钟时限，剩余约 ${Math.ceil(event.remainingSeconds/60)} 分钟；到时将停止，已有进度和执行记录会保留。`);
        }
        if(event.type==='deadline'){
          const saved=checkpointAndStop('deadline');
          onNote(`达到你设置的 ${minutes} 分钟时限，正在停止`+(saved?'；已有进度和执行记录已保存。':'。'));
        }
        if(event.type==='idle-stop'){
          const saved=checkpointAndStop('idle-stop');
          onNote(`连续 ${event.minutes} 分钟没有任何活动，正在停止并以失败交回`+(saved?'；已有进度和执行记录已保存。':'。'));
        }
        onRuntime(runtime());
      }
    };
    watch=setInterval(monitor(()=>{
      const active=runner.active.get(deskId);if(!active)return;
      forwardContinues(active.message);
      inspect();
    }),800);watch.unref?.();
    timer=clock.deadlineAt===null?null:setTimeout(monitor(inspect),Math.max(0,clock.deadlineAt-Date.now()));timer?.unref?.();
    if(run.stopped)void stopDesk();
    await started.done?.catch(()=>{});
    await stopTask;
    if(monitorError)throw monitorError;
    if(stopError)onNote('停止请求遇到错误：'+redact(stopError.message));
    // A turn that stopped hands on its tool calls (historyMessage), so it is read with its log.
    const message=store.messageById(deskId,started.assistant.id,{trace:true});
    forwardContinues(message);
    const replyText=message?.details?.finalAnswer||message?.content||'';
    const output=message?.status==='complete'||!includeFailureTrace?replyText:message?historyMessage(message)?.content||replyText:'';
    const progress=checkpointSaved?'进度和执行记录已保留。':'停止前的进度保存失败。';
    const error=clock.expired?`达到你设置的 ${minutes} 分钟时限，已停止；${progress}`
      :clock.idleStopped?`连续 ${idleStopMinutes} 分钟没有任何活动，已停止；${progress}`
      :message?.details?.error||'';
    return {status:message?.status||'error',output,replyText,error,notices:(message?.details?.notices||[]).slice(preset),messageId:started.assistant.id,
      model:message?.details?.model,memory:message?.details?.memory||null,
      promptCache:runner.messagePromptCache?.(deskId,started.assistant.id)||null};
  }catch(error){
    if(started){
      monitorError=error;
      // Initialization can fail before the regular watch is installed.
      clearInterval(watch);
      watch=setInterval(retryStop,175);watch.unref?.();
      await stopDesk();
      await started.done?.catch(()=>{});
    }
    throw error;
  }finally{
    clearInterval(watch);clearTimeout(timer);run.desks.delete(deskId);
  }
}
