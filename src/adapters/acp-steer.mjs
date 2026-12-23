// Mid-turn guidance for ACP clients. The protocol has no shared method for it, so each
// client that accepts input during a prompt describes its own extension here.
const REQUEST_TIMEOUT=15000;
const BACKGROUND_START_MS=2000;
const agentChunk=update=>['agent_message_chunk','agent_thought_chunk'].includes(update?.sessionUpdate);

export const steerSpecs={
  opencode:{
    method:'_session/steering',
    supported:init=>init?._meta?.steering?.supported===true,
    params:({sessionId,blocks})=>({sessionId,prompt:blocks}),
    accepted:result=>result?.outcome==='injected',
    // OpenCode does not echo the input; the next model step answers under a new message ID.
    mark:memory=>memory.messageId,
    seen(entry,memory,update){
      if(agentChunk(update)&&update.messageId)memory.messageId=update.messageId;
      return memory.messageId!==entry.mark;
    },
  },
  codebuddy:{
    method:'session/steer',
    params:({sessionId,blocks,id})=>({sessionId,contentBlocks:blocks,clientUserMessageId:id}),
    accepted:result=>result?.steered===true,
    seen:(entry,_memory,update)=>update?.sessionUpdate==='user_message_chunk'&&
      [update._meta,update.content?._meta].some(meta=>meta?.['codebuddy.ai/messageId']===entry.key),
  },
  grok:{
    method:'_x.ai/interject',
    params:({sessionId,blocks,text,id})=>({sessionId,text,interjectionId:id,content:blocks}),
    // Grok queues input even when idle and then answers it in a turn of its own.
    accepted:()=>true,
    observe(memory,method,params){
      const update=params.update;
      if(method==='_x.ai/session_notification'&&update?.sessionUpdate==='response_completed'||this.background(method,params)?.started)
        memory.betweenSteps=true;
      memory.stepStarted=method==='session/update'&&agentChunk(update)&&memory.betweenSteps===true;
      if(memory.stepStarted)memory.betweenSteps=false;
    },
    seen:(_entry,memory)=>memory.stepStarted===true,
    background(method,params){
      if(method==='_x.ai/queue/changed'&&String(params.runningPromptId).startsWith('interject-fallback-'))
        return {started:params.runningPromptId};
      const update=params.update;
      if(method==='_x.ai/session_notification'&&update?.sessionUpdate==='turn_completed')
        return {ended:update.prompt_id,result:{stopReason:update.stop_reason||'end_turn',usage:update.usage}};
      return null;
    },
  },
};

export function createSteering({rpc,spec,sessionId,onDelivered,onUnsupported,onUsage,backgroundStartMs=BACKGROUND_START_MS}){
  const memory={},entries=new Set(),sending=new Set(),background=new Map();
  let followUps=[],open=false,supported=true,sequence=0,wake=null;
  const lost=rpc.closed.then(error=>{throw error;});
  lost.catch(()=>{});
  const settleEntry=entry=>{
    if(!entry.accepted||!entry.seen||!entries.delete(entry))return;
    onDelivered(entry.id);
  };
  const turn=id=>{
    if(!background.has(id))background.set(id,Promise.withResolvers());
    return background.get(id);
  };
  async function deliver(entry){
    const {id,text,images}=entry;
    const blocks=[{type:'text',text},...images.map(image=>({type:'image',data:image.data,mimeType:image.mime}))];
    entry.mark=spec.mark?.(memory);
    entries.add(entry);
    try{
      const result=await rpc.request(spec.method,spec.params({sessionId,blocks,text,id:entry.key}),REQUEST_TIMEOUT);
      if(spec.accepted(result)){
        entry.accepted=true;
        settleEntry(entry);
        return;
      }
    }catch(error){
      entries.delete(entry);
      if(error.rpcCode!==-32601)throw error;
      supported=false;
      onUnsupported();
    }
    // The turn has just ended, or this version cannot steer: send it as the next prompt.
    entries.delete(entry);
    followUps.push(entry);
  }
  async function backgroundTurn(){
    if(!background.size&&spec.background&&entries.size){
      let timer;
      const started=new Promise(resolve=>{wake=resolve;timer=setTimeout(resolve,backgroundStartMs);});
      try{await Promise.race([started,lost]);}finally{clearTimeout(timer);wake=null;}
    }
    const [id]=background.keys();
    if(id===undefined)return null;
    open=true;
    const result=await Promise.race([background.get(id).promise,lost]);
    background.delete(id);
    onUsage(result);
    return result;
  }
  return {
    begin(){open=true;},
    async steer(text,{id,images=[]}){
      const entry={id,key:String(id),text,images,order:sequence++};
      if(!open||!supported)followUps.push(entry);
      else{
        const request=deliver(entry);
        sending.add(request);
        try{await request;}finally{sending.delete(request);}
      }
      return {delivery:'queued'};
    },
    observe(method,params){
      if(params.sessionId!==sessionId)return;
      const change=spec.background?.(method,params);
      if(change?.started){turn(change.started);wake?.();}
      if(change?.ended)background.get(change.ended)?.resolve(change.result);
      spec.observe?.(memory,method,params);
      const update=method==='session/update'?params.update:null;
      if(!update)return;
      for(const entry of [...entries])if(!entry.seen&&spec.seen(entry,memory,update)){
        entry.seen=true;
        settleEntry(entry);
      }
    },
    // Resolves once no guidance is in flight, with the result of the last turn that ran.
    async settle(result){
      for(;;){
        open=false;
        await Promise.allSettled([...sending]);
        const next=await backgroundTurn();
        if(!next)break;
        result=next;
        if(['cancelled','refusal'].includes(result.stopReason))return result;
      }
      // Accepted input that no model step picked up would otherwise be lost.
      followUps=[...entries,...followUps].sort((a,b)=>a.order-b.order);
      entries.clear();
      return result;
    },
    next(){return followUps.shift();},
  };
}
