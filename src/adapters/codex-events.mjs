import { nativeStatus, blockText } from '../activity.mjs';
import { REDACTED_MCP_PREFIX, isRedactedMcpServer, redactedMcpTool } from '../redacted-mcp.mjs';

const terminal=new Set(['complete','error','interrupted']);
const childStatuses={completed:'complete',errored:'error',interrupted:'interrupted',shutdown:'unknown',notFound:'unknown',running:'running',pendingInit:'running'};

export function recordCodexChild(state,id,fields,{spawn=false,restart=false}={}){
  if(typeof id!=='string'||!id||id===state.rootThreadId)return;
  const children=state.children??=Object.create(null),previous=children[id];
  if((!previous&&!spawn)||id===fields.parentId)return;
  const update={...fields};
  if(previous?.parentId)delete update.parentId;
  if(terminal.has(previous?.status)&&!restart&&['running','unknown'].includes(update.status))delete update.status;
  for(const key of Object.keys(update))if(update[key]===undefined||previous?.[key]===update[key])delete update[key];
  if(previous&&!Object.keys(update).length)return;
  const updatedAt=Math.max(Date.now(),(previous?.updatedAt??0)+1);
  children[id]={...previous,...update,updatedAt};
  return {type:'subagent',id,...update,updatedAt,source:'codex-app-server'};
}

function parseChildItem(item,p,state){
  const legacy=item.type==='collabAgentToolCall',spawn=legacy?item.tool==='spawnAgent':item.kind==='started';
  if(!legacy&&!['started','completed','interrupted'].includes(item.kind))return [];
  const parentId=item.senderThreadId||p.threadId;
  const ids=legacy?item.receiverThreadIds||[]:[item.agentThreadId];
  return [...new Set(ids)].flatMap(id=>{
    const native=item.agentsStates?.[id];
    const status=legacy?(Object.hasOwn(childStatuses,native?.status)?childStatuses[native.status]:spawn?'running':undefined)
      :item.kind==='started'?'running':item.kind==='completed'?'complete':'interrupted';
    const scope=p.threadId&&state.rootThreadId&&p.threadId!==state.rootThreadId?p.threadId+':'+item.id:item.id;
    const event=recordCodexChild(state,id,{
      status,
      ...(spawn?{parentId,scope,task:item.prompt||undefined}:{}),
      ...(!legacy?{name:item.agentPath||undefined,model:item.model||undefined,reasoningEffort:item.reasoningEffort||undefined}:{}),
      ...(typeof native?.message==='string'&&native.message?{[status==='complete'?'result':'activity']:native.message}:{}),
    },{spawn:spawn&&item.agentPath!=='/root'});
    return event?[event]:[];
  });
}

export function parseCodexActivity(method,p,state={}) {
  const out=[],activity=item=>out.push({type:'activity',item});
  if(method==='item/agentMessage/delta'||method==='item/plan/delta')out.push({type:'activity',item:{id:p.itemId,turnId:p.turnId,kind:method==='item/plan/delta'?'plan':'text',nativeType:method==='item/plan/delta'?'plan':'agentMessage',status:'running'},delta:p.delta||''});
  if(method==='item/reasoning/summaryTextDelta'){
    state.summaries??={};const row=state.summaries[p.itemId]??=[];
    row[p.summaryIndex??0]=(row[p.summaryIndex??0]||'')+(p.delta||'');
    activity({id:p.itemId,kind:'thinking',nativeType:'reasoning',text:row.filter(Boolean).join('\n\n'),status:'running'});
  }
  // item/reasoning/textDelta and item.reasoning.content are raw protocol blocks.
  // Codex's public UI uses only the exposed summary.
  if(method==='item/commandExecution/outputDelta')out.push({type:'activity',item:{id:p.itemId,kind:'tool',nativeType:'commandExecution',status:'running'},field:'output',delta:p.delta||''});
  if(method==='turn/plan/updated')activity({id:'plan:'+p.turnId,kind:'plan',nativeType:'turnPlan',plan:p.plan||[],text:p.explanation||'',status:'complete'});
  if(method==='turn/diff/updated')activity({id:'diff:'+p.turnId,kind:'diff',nativeType:'turnDiff',text:p.diff||'',status:'complete'});
  if(method==='item/started'||method==='item/completed'){
    const item=p.item||{},done=method==='item/completed',status=nativeStatus(item.status,done,item.success===false||done&&Number(item.exitCode)!==0&&item.exitCode!=null);
    if(['agentMessage','plan'].includes(item.type))activity({id:item.id,turnId:p.turnId,kind:item.type==='plan'?'plan':'text',nativeType:item.type,text:item.text,phase:item.phase,status});
    else if(item.type==='reasoning'){
      const summaries=(item.summary||[]).map(part=>typeof part==='string'?part:part.text||'').filter(Boolean);
      if(summaries.length){state.summaries??={};state.summaries[item.id]=summaries;}
      activity({id:item.id,kind:'thinking',nativeType:'reasoning',...(summaries.length?{text:summaries.join('\n\n')}:{}) ,status});
    }else if(item.type!=='userMessage'){
      const name=typeof item.tool==='string'?item.tool:item.tool?.name||item.name||item.agentPath||item.type;
      if(item.type==='mcpToolCall'&&(!item.server||isRedactedMcpServer(item.server))){
        const denied=item.error?.message==='user rejected MCP tool call';
        out.push(redactedMcpTool({id:item.id,name,server:item.server||REDACTED_MCP_PREFIX,status:denied?'denied':item.result?.isError?'error':status,
          durationMs:item.durationMs,summary:item.result?.structuredContent?.summary}));
        return out;
      }
      out.push({type:'tool',id:item.id,name,kind:['subAgentActivity','enteredReviewMode','exitedReviewMode','contextCompaction'].includes(item.type)?'step':'tool',nativeType:item.type,status,
        input:item.arguments??item.command??item.query??item.changes??item.prompt??item.file??item.input,
        output:item.aggregatedOutput??item.error?.message??(typeof item.result==='string'?item.result:item.result?.output)??(item.contentItems?.length?blockText(item.contentItems):undefined)??item.output,
        cwd:item.cwd,exitCode:item.exitCode,durationMs:item.durationMs,changes:item.changes,action:item.action,server:item.server,
        note:item.type==='subAgentActivity'?item.kind:undefined,scope:item.parentId||item.parentToolCallId});
      if(item.type==='collabAgentToolCall'||item.type==='subAgentActivity')out.push(...parseChildItem(item,p,state));
    }
  }
  return out;
}
