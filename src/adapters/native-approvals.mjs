// Protocol decisions are expressed by each adapter. The UI only grants a single call.
export function nativeApprovals(provider, emit, unattended){
  const pending=new Map();
  function finish(id, decision, answers){
    const entry=pending.get(id);
    if(!entry)throw new Error('该请求已失效');
    if(!['accept','decline'].includes(decision)&&!(decision==='skip'&&entry.questions))throw new Error('无效的审批选项');
    const selection=decision==='accept'?entry.selectAnswer?.(answers):undefined;
    pending.delete(id);
    emit({type:'tool',id:entry.toolId,status:decision==='accept'?'running':'denied'});
    entry.reply(decision,selection);
    emit({type:'approval-resolved',id});
  }
  return {
    request({id,toolId,name,input,reason,method,reply,questions,selectAnswer,metadata}){
      if(unattended){
        emit({type:'tool',id:toolId,name,input,status:'denied'});
        reply('decline');return;
      }
      pending.set(id,{toolId,reply,questions,selectAnswer});
      emit({type:'tool',id:toolId,name,input,status:'pending'});
      emit({type:'approval',request:{id,provider,kind:questions?'question':'permission',method,params:{toolName:name,input,reason,questions,...metadata}}});
    },
    answer(id,{decision,answers}){
      finish(String(id),decision,answers);
    },
    expire(id){if(pending.has(id))finish(id,'decline');},
    cancel(){for(const id of pending.keys())try{finish(id,'decline');}catch{}}
  };
}
