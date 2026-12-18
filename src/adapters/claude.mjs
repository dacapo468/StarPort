import { retryWindow, retryTimeoutMessage } from './retry-window.mjs';
import { randomUUID } from 'node:crypto';
import {computerAuthorizationError,computerCapability,computerMode,computerModelMatches} from '../computer-use/capabilities.mjs';
import {computerToolIdentity,exactComputerToolIdentity,isAuthorizedComputerTool,redactNativeTool} from '../redacted-mcp.mjs';
import { CALL_TOOLS } from '../context-tools.mjs';
import { companionWaitFollowUp } from '../companion-limits.mjs';
import { loadClaudeSdk } from '../claude-sdk.mjs';
import {z} from 'zod';
import { childEnvironment, startProcess, stopProcess, redact } from '../process.mjs';
import { parseEvent } from './cli.mjs';
import { isPreviousSessionTaskNotice } from './claude-events.mjs';
import { prepareExternalClaude, editDenyRule } from '../external-tools/claude-launch.mjs';
import { externalToolServers } from '../external-tools/claude-tools.mjs';
import {requireClaudeNetworkProtection} from '../claude-network.mjs';

// Claude Code can report background task results in a later native turn.
const HOLDING_TASKS=new Set(['local_agent','local_workflow']);
const ENDED_TASKS=new Set(['completed','failed','killed','stopped']);
const SHELL_TASKS=new Set(['local_bash','local_monitor']);
const SERVER_ARGS={
  npm:/^(?:run(?:-script)?\s+)?(?:dev|serve|start|watch)(?:[:_-][\w-]+)?(?:\s|$)/,
  node:/^(?:--watch(?:-path)?(?:[=\s]|$)|(?:\S*\/)?(?:server|dev-server|daemon)\.[cm]?js(?:\s|$))/,
  python:/^(?:-m\s+(?:http\.server|uvicorn|gunicorn)(?:\s|$)|(?:\S*\/)?manage\.py\s+runserver(?:\s|$))/,
  vite:/^(?:$|-|(?:dev|serve|preview)(?:\s|$))/,
  next:/^(?:dev|start)(?:\s|$)/,
  flask:/^run(?:\s|$)/,
  php:/^-S(?:\s|$)/,
  dotnet:/^watch(?:\s|$)/,
  rails:/^(?:s|server)(?:\s|$)/,
  kubectl:/^port-forward(?:\s|$)/,
  ollama:/^serve(?:\s|$)/,
  tail:/(?:^|\s)(?:--follow(?:[=\s]|$)|--retry(?:\s|$)|-[a-z]*[fF][a-z]*(?:\s|$))/,
  journalctl:/(?:^|\s)(?:--follow(?:\s|$)|-[a-z]*f[a-z]*(?:\s|$))/,
};
const SERVER_PROGRAM=/^(?:watch|nodemon|uvicorn|gunicorn|hypercorn|serve|http-server|live-server|webpack-dev-server|nginx|httpd|redis-server|mysqld|mongod|sshd)$/;

function persistentBash(command){
  // Inspect simple commands in a chain while preserving quoted arguments.
  // Unrecognized shell syntax still gets the bounded background wait.
  const tokens=/#[^\r\n]*|(?:\r?\n|[;&|])|\d*(?:[<>]&\d+|>>|>|<)|(?:'[^'\r\n]*'|"(?:\\.|[^"\\])*"|\\[^\r\n]|[^\s"'\\;&|<>()])+/g;
  let words=[],redirect=false;
  for(const [token] of (command+'\n').matchAll(tokens)){
    if(token.startsWith('#'))continue;
    if(/^(?:\r?\n|[;&|])$/.test(token)){
      if(words.length&&persistentCommand(words))return true;
      words=[];
      redirect=false;
    }else if(/^\d*[<>]/.test(token)){
      redirect=!/[<>]&\d+$/.test(token);
    }else{
      const word=token.replace(/^(['"])(.*)\1$/,'$2');
      if(!redirect&&(words.length||!/^[A-Za-z_]\w*=/.test(word)))words.push(word);
      redirect=false;
    }
  }
  return false;
}

function persistentCommand(words){
  const [program='',...args]=words;
  let name=program.split('/').at(-1).replace(/\.(?:cmd|exe)$/i,'');
  if(['pnpm','yarn','bun'].includes(name))name='npm';
  if(/^python(?:3(?:\.\d+)?)?$/.test(name))name='python';
  if(name==='npx'||name==='npm'&&args[0]==='exec')
    return persistentCommand(args.filter(arg=>!['exec','--','--yes','-y'].includes(arg)));
  if(!name||args.some(arg=>/^--(?:help|version)$/.test(arg)))return false;
  const options=args.join(' ');
  return SERVER_PROGRAM.test(name)||(Object.hasOwn(SERVER_ARGS,name)&&SERVER_ARGS[name].test(options))||
    name==='docker'&&/^compose\s+up(?:\s|$)/.test(options)&&!args.some(arg=>arg==='-d'||arg==='--detach')||
    ['npm','node','tsc','jest','vitest','vite','webpack','playwright'].includes(name)&&args.some(arg=>
      /^--watch(?:All|Mode|Files)?(?:$|=(?!(?:false|0)$))|(?:^|[:_-])watch(?:$|[:_-])/.test(arg)||
      ['tsc','vitest','webpack'].includes(name)&&arg==='-w');
}

// Every current Claude model stops one response, thinking included, at 128k
// output tokens, and Claude Code drops reasoning cut off there rather than
// resuming it. Thinking before a tool call stays in context and the next
// response gets a fresh limit, so a no-op checkpoint lets deep reasoning run
// on in stages instead of being shortened.
export const CHECKPOINT_TOOL='mcp__starport_thinking__checkpoint';
export const LONG_REASONING_PROMPT=['# Long reasoning',
  'One response, thinking included, stops at 128,000 output tokens. If your thinking reaches that before the response produces text or a tool call, the whole stretch is discarded and cannot be resumed.',
  'Thinking that comes before a tool call stays in context, and the next response starts with a fresh limit.',
  `So split long derivations and analyses instead of shortening them: once one stretch of thinking has run for roughly 40,000 tokens and you are not about to write the answer, call ${CHECKPOINT_TOOL} with what you have established, what is still open and what you will do next, then continue reasoning.`,
  'Any other tool call you need anyway (reading a file, running a calculation, writing notes) works the same way.',
  'Keep the depth the task needs; checkpoints only make long reasoning survive.'].join('\n');
const thinkingServer=({createSdkMcpServer,tool})=>createSdkMcpServer({name:'starport_thinking',version:'1.0.0',alwaysLoad:true,tools:[
  tool('checkpoint','Record progress partway through a long stretch of reasoning, so it is not lost to the per-response output limit. Does nothing else; continue reasoning once it returns.',
    {progress:z.string().min(1).max(20000).describe('What is established so far, what is still open, and the next step.')},
    async()=>({content:[{type:'text',text:'Checkpoint recorded. Continue your reasoning from here.'}]}),
    {annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}})]});

export async function runClaude({runtime,options,session,initialContext,prompt,contextTools,contextEnv={},images=[],cwd,signal,emit,setControl,knowledgeDirs=[],roomDirs=[],makeQuery,sdkOptions={},requireCompanionTools=false,backgroundSettleMs=30000,backgroundBashWaitMs=60*60_000,retryTimeoutMs,turnMcp,authorizedModel,claudeCompatibilityCheck}) {
  let stream,child,finishInput,wakeInput,externalCleanup,externalTools,canceled=false,accepting=true,failure='';
  const queued=[],inFlight=new Map();
  const abortController=new AbortController(),pending=new Map();
  const inputDone=new Promise(resolve=>finishInput=resolve);
  const retry=retryWindow(emit,()=>{
    failure=retryTimeoutMessage;
    abortController.abort();
    stream?.close();
  },retryTimeoutMs);
  const isolated=!!turnMcp?.computer;
  if(isolated&&!computerCapability('claude').modes.includes(computerMode('claude',options)))throw new Error('当前 Claude 权限模式不支持电脑操作。');
  let releaseMount,releasePrompt;
  const mountReady=isolated?new Promise(resolve=>releaseMount=resolve):null;
  const promptReady=isolated?new Promise(resolve=>releasePrompt=resolve):null;
  const probeId=isolated?randomUUID():null;
  const probeText=isolated?'StarPort local model check '+probeId:null;
  const usageKeys=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens'];
  let compatStarted=false;
  let probeBlocked=false,probeFinished=false,probeTimer,probeFailure,modelConfirmed=false;
  let computerInputSent=false,computerInputDelivered=false;
  function finishComputerCheck(outcome){
    if(!compatStarted)return;
    claudeCompatibilityCheck.finish(outcome);
    compatStarted=false;
  }
  function invalidModel(){
    turnMcp.close?.('revoke');
    const error=computerAuthorizationError('Claude 实际模型已变更或无法确认');
    error.beforeLaunch=!computerInputSent;
    return error;
  }
  const delegateTools=['Agent','Task','TaskOutput','TaskStop','Skill','Monitor','SendMessage','TeamCreate','TeamDelete','CronCreate','ScheduleWakeup','Workflow'];
  const state={computerTurn:isolated,model:initialContext?.model,windowTokens:initialContext&&Object.hasOwn(initialContext,'modelWindowTokens')?initialContext.modelWindowTokens:initialContext?.windowTokens};
  const initialId=randomUUID();
  let initialPending=true,modelActivity=false,previousTaskNotice=false,unrelatedResults=0;
  // Keep task membership separate from the tool call metadata. The snapshot
  // may arrive on either side of the edge and has no tool_use_id.
  const background=new Map(),shellCalls=new Map(),shellTaskCalls=new Map();
  let bashWaitTimer=null,bashWaitExpired=false,waitedForBash=false;
  let backgroundLevel=false,waiting=false,turnActive=true,settled=false,settleTimer=null,phase='answering',separate=false,lost='';
  const userContent=(text,images)=>{
    const content=images.length?[{type:'text',text},...images.map(image=>({type:'image',source:{type:'base64',media_type:image.mime,data:image.data}}))]:text;
    if(Buffer.byteLength(JSON.stringify(content))>10*1024*1024)throw new Error('Claude 图片输入超过 10 MB，请减少附件');
    return content;
  };
  const content=userContent(prompt,images);
  async function* input(){
    if(isolated){
      if(!await mountReady)return;
      // The pinned CLI emits system:init only after processing an input. Its
      // local hook blocks this marker while the real prompt stays in StarPort.
      yield {type:'user',uuid:probeId,message:{role:'user',content:probeText},parent_tool_use_id:null,session_id:session||''};
      if(!await promptReady)return;
      computerInputSent=true;
    }
    yield {type:'user',uuid:initialId,message:{role:'user',content},parent_tool_use_id:null,session_id:session||''};
    while(accepting&&!canceled){
      if(!queued.length){await Promise.race([new Promise(resolve=>wakeInput=resolve),inputDone]);wakeInput=null;}
      if(!accepting||canceled)break;
      const item=queued.shift();if(!item)continue;
      if(item.internal)item.sent=true;
      // `next` folds into the running turn at a tool boundary; `now` can abort it.
      yield {type:'user',message:{role:'user',content:item.content},uuid:item.id,parent_tool_use_id:null,session_id:state.sessionId||session||'',priority:'next'};
    }
  }
  function confirmInput(id){
    const item=inFlight.get(id);if(!item||item.delivered)return;
    item.delivered=true;if(!item.internal)emit({type:'input-consumed',id});
  }
  function trackBackground(message){
    if(message.parent_tool_use_id)return;
    if(message.type==='user'&&!message.isReplay&&message.tool_use_result){
      const output=message.tool_use_result;
      const results=Array.isArray(message.message?.content)?message.message.content.filter(block=>block.type==='tool_result'):[];
      if(results.length!==1||results[0].is_error)return;
      const toolUseId=results[0].tool_use_id,call=shellCalls.get(toolUseId);
      if(!call)return;
      const taskId=call.monitor?output.taskId:output.backgroundTaskId;
      if(!taskId)return;
      if(output.persistent||output.backgroundEndsWithFinalResponse)call.persistent=true;
      shellTaskCalls.set(taskId,toolUseId);
      if(!backgroundLevel&&!ENDED_TASKS.has(state.tasks?.[taskId]?.status)&&!state.tasks?.[taskId]?.hidden)
        background.set(taskId,{type:call.monitor?'local_monitor':'local_bash',
          description:background.get(taskId)?.description||call.description});
      return;
    }
    if(message.type!=='system')return;
    if(message.subtype==='background_tasks_changed'&&Array.isArray(message.tasks)){
      // Level signal with replace semantics; a missed edge cannot wedge it.
      backgroundLevel=true;background.clear();
      for(const task of message.tasks)if(!task.ambient&&!task.skip_transcript&&!task.awaited)background.set(task.task_id,{type:task.task_type,description:task.description});
      return;
    }
    if(message.subtype==='task_started'&&SHELL_TASKS.has(message.task_type)&&message.tool_use_id&&!message.owned_by_subagent)
      shellTaskCalls.set(message.task_id,message.tool_use_id);
    if(backgroundLevel)return;
    // Older CLIs only send the task edges.
    const task=state.tasks?.[message.task_id];
    if(message.subtype==='task_started'&&message.is_backgrounded&&!message.owned_by_subagent&&!message.ambient&&!message.skip_transcript)
      background.set(message.task_id,{type:message.task_type,description:message.description});
    if(message.subtype==='task_updated'&&message.patch?.is_backgrounded&&task&&!task.hidden)background.set(message.task_id,{type:task.taskType,description:task.task});
    if(message.subtype==='task_notification'||message.subtype==='task_updated'&&ENDED_TASKS.has(message.patch?.status))background.delete(message.task_id);
  }
  const holdingBash=()=>!bashWaitExpired&&[...background].some(([id,task])=>
    SHELL_TASKS.has(task.type)&&!shellCalls.get(shellTaskCalls.get(id))?.persistent);
  const holding=()=>holdingBash()||[...background.values()].some(task=>HOLDING_TASKS.has(task.type));
  function watch(){
    const waitingForBash=waiting&&holdingBash();
    if(waitingForBash&&!bashWaitTimer){
      waitedForBash=true;
      bashWaitTimer=setTimeout(()=>{bashWaitExpired=true;watch();},backgroundBashWaitMs);
      bashWaitTimer.unref?.();
    }
    if(!waitingForBash&&bashWaitTimer){clearTimeout(bashWaitTimer);bashWaitTimer=null;}
    const idle=waiting&&!turnActive&&!inFlight.size&&!holding();
    // The CLI starts its follow-up turn as the task settles. Without one, the
    // request is complete: finish rather than wait on a turn that never comes.
    if(idle&&!settleTimer){settleTimer=setTimeout(()=>{settled=true;accepting=false;finishInput();stream?.close();},backgroundSettleMs);settleTimer.unref?.();}
    if(!idle&&settleTimer){clearTimeout(settleTimer);settleTimer=null;}
    const next=waiting&&!turnActive?'background':'answering';
    if(next!==phase){phase=next;emit({type:'phase',phase});}
  }
  function releaseBackground(){
    const exit=lost?`Claude Code 在等待后台任务时提前退出（${redact(lost).slice(0,300)}）。`:'';
    if(!background.size){if(exit)emit({type:'notice',text:exit});return;}
    const now=Date.now(),names=[];
    for(const [id,item] of background){
      names.push(String(item.description||item.type||id).replace(/\s+/g,' ').slice(0,80));
      const task=state.tasks?.[id];if(!task||task.hidden)continue;
      emit({type:'activity',item:{id:'claude-task:'+id,kind:'task',status:'interrupted',scope:task.scope}});
      if(task.taskType==='local_agent')emit({type:'subagent',id,status:'interrupted',updatedAt:now,source:'claude-sdk'});
    }
    const list=names.slice(0,5).join('、')+(names.length>5?` 等 ${names.length} 个`:'');
    const shells=[...background.values()].every(item=>item.type==='local_bash');
    emit({type:'notice',text:canceled
      ?`已停止等待后台任务；这些任务随本轮一起停止，结果不会再返回：${list}。`
      :`${exit}${bashWaitExpired?'等待后台命令已达时间上限。':''}本轮结束时仍在运行的后台${shells?'命令':'任务'}已随本轮停止：${list}。`+
        (shells?'星港在每轮结束时关闭 Claude Code，需要持续运行的服务请在终端里单独启动。':'')});
    background.clear();
  }
  function resolveRequest(id,result){
    const request=pending.get(id);if(!request)return;
    pending.delete(id);request.signal?.removeEventListener('abort',request.abort);
    clearTimeout(request.timer);
    request.resolve(result);emit({type:'approval-resolved',id});
  }
  // The plan-mode CLI can ask again for an SDK MCP tool despite allowedTools.
  // Only a lead's registered call/wait capabilities are safe to answer here.
  const delegatedTools=new Set(requireCompanionTools
    ? (contextTools?.definitions||[]).filter(def=>CALL_TOOLS.includes(def.name)).map(def=>'mcp__starport_context__'+def.name)
    : []);
  const computerRequestIds=new Set();
  const canUseTool=(toolName,toolInput,metadata)=>new Promise(resolve=>{
    const id=randomUUID(),toolUseID=metadata.toolUseID;
    const deny=message=>({behavior:'deny',message,toolUseID,decisionClassification:'user_reject'});
    if(canceled||metadata.signal?.aborted){resolve(deny('用户已停止本次执行。'));return;}
    const identity=computerToolIdentity({name:toolName,rawInput:toolInput});
    const exact=exactComputerToolIdentity({name:toolName,rawInput:toolInput},'claude');
    const computer=isAuthorizedComputerTool(exact,turnMcp,!!(metadata.agentID||metadata.agentId||metadata.parentToolUseID));
    if(identity&&(!computer||!computerInputDelivered)){resolve(deny('电脑操作工具未获本轮授权。'));return;}
    if(computer){
      if(!toolUseID||computerRequestIds.has(toolUseID)||computerRequestIds.size>=96){
        turnMcp.close?.('revoke');
        resolve(deny('重复或无效的电脑操作请求。'));return;
      }
      computerRequestIds.add(toolUseID);
      resolve({behavior:'allow',updatedInput:toolInput,toolUseID});return;
    }
    // Read-only and touches nothing; asking would stall the reasoning it protects.
    if(toolName===CHECKPOINT_TOOL||delegatedTools.has(toolName)){resolve({behavior:'allow',updatedInput:toolInput,toolUseID});return;}
    if(turnMcp?.compatibility==='compatible'){
      resolve(deny('兼容模式拒绝未识别的原生工具。'));return;
    }
    const questions=toolName==='AskUserQuestion'?(toolInput.questions||[]).map((q,index)=>({...q,id:String(index)})):null;
    const request={id,resolve,input:toolInput,questions,toolUseID,signal:metadata.signal,deny};
    request.abort=()=>resolveRequest(id,deny('该权限请求已由原工具取消。'));
    pending.set(id,request);metadata.signal?.addEventListener('abort',request.abort,{once:true});
    if(computer)request.timer=setTimeout(request.abort).unref();
    emit(redactNativeTool({type:'tool',id:toolUseID||id,name:toolName,status:'pending',input:toolInput,nativeType:'tool_use',scope:metadata.agentID},state.redactedTools??=new Map()));
    const params={toolName,input:toolInput,toolUseID,
      questions,title:metadata.title,description:metadata.description,reason:metadata.decisionReason,blockedPath:metadata.blockedPath,defaultToNo:metadata.defaultToNo,scope:metadata.agentID};
    emit({type:'approval',request:{id,provider:'claude',kind:questions?'question':'permission',unattendedFallback:true,method:'canUseTool',params}});
  });
  const stop=async()=>{
    if(canceled)return;
    canceled=true;accepting=false;
    for(const [id,request] of pending)resolveRequest(id,request.deny('用户已停止本次执行。'));
    releaseMount?.(false);releasePrompt?.(false);finishInput();abortController.abort();stream?.close();if(child)await stopProcess(child);
  };
  setControl({stop,inputMode:isolated?'queue':'steer',canSend:()=>!isolated&&accepting&&!canceled,steer:async(text,{id,images=[]})=>{
    if(isolated||!accepting||canceled)throw new Error('当前任务已结束；输入已保留，请重新发送。');
    const item={id,text,content:userContent(text,images),delivered:false};inFlight.set(id,item);queued.push(item);wakeInput?.();watch();return {delivery:'queued'};
  },answer:async(id,answer)=>{
    const request=pending.get(String(id));if(!request)throw new Error('该请求已失效');
    if(!['accept','decline','skip'].includes(answer.decision)||answer.decision==='skip'&&!request.questions)throw new Error('无效的审批选项');
    if(answer.decision==='decline'){
      emit({type:'tool',id:request.toolUseID||id,status:'denied'});
      resolveRequest(id,request.deny('用户在星港中拒绝了这次操作。'));return;
    }
    let updatedInput=request.input;
    if(request.questions&&answer.decision==='skip'){
      updatedInput={...request.input,answers:{},response:'用户跳过了这些问题，没有选择任何选项。请根据已有信息继续；涉及必须确认的操作时不要把跳过视为授权。'};
    }else if(request.questions){
      const answers={};
      for(const q of request.questions){
        const value=answer.answers?.[q.id];
        if(!(typeof value==='string'||q.multiSelect&&Array.isArray(value)&&value.every(v=>typeof v==='string'))||!value.length||JSON.stringify(value).length>10000)throw new Error('请输入问题的回答');
        // The SDK matches questions by their original question text.
        answers[q.question]=Array.isArray(value)?value.join(', '):value;
      }
      updatedInput={...request.input,answers};
    }
    emit({type:'tool',id:request.toolUseID||id,status:'running'});
    resolveRequest(id,{behavior:'allow',updatedInput,toolUseID:request.toolUseID,decisionClassification:'user_temporary'});
  }});
  signal?.addEventListener('abort',stop,{once:true});
  try{
    if(signal?.aborted){await stop();throw Object.assign(new Error('已停止'),{canceled:true});}
    await requireClaudeNetworkProtection(runtime);
    const sdk=await loadClaudeSdk({progress:text=>emit({type:'notice',text})});
    const {createSdkMcpServer,tool}=sdk;
    makeQuery??=sdk.query;
    const external=await prepareExternalClaude(runtime,cwd);runtime=external.runtime;externalCleanup=external.cleanup;
    const contextMcp=contextTools?createSdkMcpServer({name:'starport_context',version:'1.0.0',tools:contextTools.definitions.map(def=>{
      const shape={};for(const [key,schema]of Object.entries(def.inputSchema.properties)){let value=schema.enum?z.enum(schema.enum):schema.type==='array'?z.array(z.string()).min(schema.minItems||0).max(schema.maxItems||100):schema.type==='integer'?z.number().int():z.string();if(!(def.inputSchema.required||[]).includes(key))value=value.optional();shape[key]=value;}
      return tool(def.name,def.description,shape,async args=>{try{return {content:[{type:'text',text:JSON.stringify(await contextTools.call(def.name,args))}]};}catch(error){return {isError:true,content:[{type:'text',text:error.message}]};}});
    })}):null;
    externalTools=externalToolServers({sdk,runtime,cwd,signal:abortController.signal,canUseTool,emit});
    const hostServers={...sdkOptions.mcpServers,...contextMcp?{starport_context:contextMcp}:{},...externalTools.servers,starport_thinking:thinkingServer(sdk)};
    const hostAllowed=[...(sdkOptions.allowedTools||[]),...contextMcp?contextTools.definitions.map(def=>'mcp__starport_context__'+def.name):[],...externalTools.allowed,CHECKPOINT_TOOL];
    const denyTools=[...sdkOptions.disallowedTools||[],...knowledgeDirs.map(editDenyRule),...isolated?delegateTools:[]];
    const modelProbeHook=async({prompt})=>{
      if(prompt!==probeText&&modelConfirmed&&computerInputSent)return {};
      if(prompt===probeText)probeBlocked=true;
      return {decision:'block',reason:'StarPort local model check'};
    };
    const computerHook=async({tool_name,tool_input,agent_id,agent_type})=>{
      const identity=computerToolIdentity({name:tool_name,rawInput:tool_input});
      const child=!!(agent_id||agent_type);
      if(delegateTools.includes(tool_name)||tool_input?.run_in_background||
         identity&&(!computerInputDelivered||!isAuthorizedComputerTool(exactComputerToolIdentity({name:tool_name,rawInput:tool_input},'claude'),turnMcp,child)))
        return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'本轮电脑操作仅限主对话。'}};
      return {};
    };
    stream=makeQuery({prompt:input(),options:{pathToClaudeCodeExecutable:runtime.command,cwd,abortController,
      settingSources:['user','project','local'],systemPrompt:{type:'preset',preset:'claude_code',append:LONG_REASONING_PROMPT},env:childEnvironment(),
      includePartialMessages:true,forwardSubagentText:true,permissionMode:options.permissionMode,permissionPrompts:'host',canUseTool,
      allowDangerouslySkipPermissions:options.permissionMode==='bypassPermissions',
      ...(options.model?{model:options.model}:{}),...(options.effort?{effort:options.effort}:{}),...(session?{resume:session}:{}),
      ...sdkOptions,env:childEnvironment({...runtime.env,...sdkOptions.env,...contextEnv}),
      ...(typeof options.fastMode==='boolean'?{settings:{...sdkOptions.settings,fastMode:options.fastMode}}:{}),
      extraArgs:{...(!session&&options.worktree?{worktree:null}:{}),...sdkOptions.extraArgs,'replay-user-messages':null},
      mcpServers:hostServers,allowedTools:hostAllowed,
      ...isolated?{
        strictMcpConfig:true,hooks:{...sdkOptions.hooks,
          UserPromptSubmit:[{hooks:[modelProbeHook]},...sdkOptions.hooks?.UserPromptSubmit||[]],
          PreToolUse:[{hooks:[computerHook]},...sdkOptions.hooks?.PreToolUse||[]]},
      }:{},
      // Room co-working folders are readable & writable; knowledge folders remain read-only (edits denied).
      ...(roomDirs.length||knowledgeDirs.length)?{additionalDirectories:[...sdkOptions.additionalDirectories||[],...roomDirs,...knowledgeDirs]}:{},
      ...denyTools.length?{disallowedTools:denyTools}:{},
      spawnClaudeCodeProcess:({args,cwd,env,signal})=>(child=sdkOptions.spawnClaudeCodeProcess?sdkOptions.spawnClaudeCodeProcess({args,cwd,env,signal}):startProcess(runtime.command,[...(runtime.prefixArgs||[]),...args],{cwd,env,signal}))}});
    async function mountComputer(){
      const {name,url,headers}=turnMcp.http;
      let timeout;
      try{
        const [mounted,servers]=await Promise.race([
          (async()=>{
            const result=await stream.setMcpServers({...hostServers,[name]:{type:'http',url,headers:Object.fromEntries(headers.map(({name,value})=>[name,value]))}});
            return [result,await stream.mcpServerStatus()];
          })(),
          new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('电脑操作工具挂载超时。')),15000);timeout.unref();}),
        ]);
        if(!mounted?.added?.includes(name)||Object.keys(mounted.errors||{}).length||
           !servers.some(server=>server.name===name&&server.status==='connected')||canceled)
          throw new Error('电脑操作工具挂载未获确认。');
      }catch{
        throw Object.assign(new Error('Claude 电脑操作工具未能安全挂载，本轮未发送。'),{beforeLaunch:true});
      }finally{clearTimeout(timeout);}
    }
    if(isolated){
      await mountComputer();
      probeTimer=setTimeout(()=>{
        probeFailure=invalidModel();
        abortController.abort();stream.close();
      },15000);
      probeTimer.unref();
      compatStarted=claudeCompatibilityCheck?.begin()===true;
      releaseMount(true);
    }
    try{for await(const message of stream){
      if(isolated&&!message.parent_tool_use_id){
        const init=message.type==='system'&&message.subtype==='init';
        const ownsProbe=message.user_message_uuid===probeId||message.user_message_uuids?.includes(probeId);
        if(!probeFinished&&ownsProbe){
          const usage=message.usage??message.event?.message?.usage??message.message?.usage;
          if(message.num_turns>0||message.total_cost_usd>0||usageKeys.some(key=>usage?.[key]>0)){
            finishComputerCheck('abnormal');
            throw invalidModel();
          }
        }
        if(init&&(probeFinished||ownsProbe)){
          if(!computerModelMatches('claude',authorizedModel,message.model))throw invalidModel();
          if(message.permissionMode!==(options.permissionMode??'default')){
            turnMcp.close?.('revoke');
            throw computerAuthorizationError('Claude 实际权限模式与窗口授权不一致');
          }
          modelConfirmed=true;
        }
        const fallback=message.type==='system'&&message.subtype==='model_refusal_fallback'&&message.scope!=='local';
        const model=fallback?(message.direction==='revert'?message.original_model:message.fallback_model):
          message.type==='stream_event'&&message.event?.type==='message_start'?message.event.message?.model:
          message.type==='assistant'&&!message.error?message.message?.model:undefined;
        if((fallback||model&&model!=='<synthetic>')&&!computerModelMatches('claude',authorizedModel,model))throw invalidModel();
        if(!probeFinished){
          if(message.type==='result'&&ownsProbe){
            const usage=message.usage;
            const complete=message.subtype==='success'&&!message.is_error&&message.num_turns===0&&usageKeys.every(key=>usage?.[key]===0);
            if(complete&&!probeBlocked)finishComputerCheck('unblocked');
            if(!complete||!probeBlocked||!modelConfirmed)throw invalidModel();
            clearTimeout(probeTimer);
            finishComputerCheck('passed');
            probeFinished=true;
            releasePrompt(true);
          }
          continue;
        }
      }
      if(isolated&&!probeFinished)continue;
      // Native echoes acknowledge delivery; a result identifies which inputs it
      // actually handled. Keep the process alive for a send racing the last result.
      if(message.type==='user'&&message.isReplay){
        if(message.uuid===initialId){
          computerInputDelivered=true;
          turnMcp?.confirmIdentity?.();
        }
        confirmInput(message.uuid);
      }
      if(isPreviousSessionTaskNotice(message,state))previousTaskNotice=true;
      const result=message.type==='result'&&!message.parent_tool_use_id;
      if(!message.parent_tool_use_id&&(result||['assistant','stream_event'].includes(message.type)||message.type==='system'&&message.subtype==='init'))turnActive=!result;
      const receiptIds=Array.isArray(message.user_message_uuids)&&message.user_message_uuids.length
        ?message.user_message_uuids:message.user_message_uuid?[message.user_message_uuid]:[];
      const ownsResult=receiptIds.some(id=>id===initialId||inFlight.has(id));
      const failed=result&&(message.is_error||message.subtype!=='success');
      if(!message.parent_tool_use_id&&message.type==='system'&&message.subtype==='api_retry'){
        retry.start();
        continue;
      }
      // Resuming can finish a synthetic task-notification turn before the user's
      // queued prompt. A native result ends THAT turn, not necessarily this send.
      // Old CLIs have no UUID receipt: recognize only the observed no-model result,
      // with evidence of a previous task or a user prompt still in the native queue.
      const zeroWorkResult=result&&message.num_turns===0&&!message.local_command&&
        message.usage&&['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens'].every(key=>!message.usage[key]);
      // Current-turn output may already be interleaved with the old result.
      // Its presence does not make a previous worker's empty result our own.
      // While waiting, a result with model work is the background follow-up turn.
      if(result&&!failed&&!ownsResult&&(waiting?zeroWorkResult:receiptIds.length||zeroWorkResult&&(previousTaskNotice||message.queued_turn_count>0))){
        unrelatedResults++;
        if(message.session_id){state.sessionId=message.session_id;emit({type:'session',id:message.session_id});}
        emit({type:'diagnostic',code:'claude-unrelated-result',message:'忽略非本次请求的结束事件，继续等待用户请求。',resultIndex:message.result_index});
        watch();continue;
      }
      if(!message.parent_tool_use_id&&(result||message.type==='stream_event'&&message.event?.type==='message_start'||
        message.type==='assistant'&&!message.error))retry.clear();
      if(zeroWorkResult&&!modelActivity&&!failed)throw new Error('Claude Code 未对本次请求产生回答（零轮次、零用量）。请重试；任务没有被标记为完成。');
      if(!message.parent_tool_use_id&&(message.type==='assistant'||message.type==='stream_event'&&
        ['content_block_start','content_block_delta'].includes(message.event?.type)))modelActivity=true;
      if(!isolated&&message.type==='system'&&message.subtype==='init'&&message.permissionMode&&message.permissionMode!==options.permissionMode){
        if(options.permissionMode==='auto')throw new Error('Claude Code 未启用自动审核，请检查原工具的账号、模型和权限设置。');
        if(options.permissionMode==='bypassPermissions')throw new Error('Claude Code 未启用跳过权限审批，请检查原工具的权限设置。');
      }
      for(const event of parseEvent('claude',message,state)){
        if(event.type==='session')state.sessionId=event.id;
        if(event.type==='tool'&&!event.scope&&event.input&&['assistant','stream_event'].includes(message.type)){
          const name=event.name||(message.type==='stream_event'?state.streams.root?.blocks?.[message.event.index]?.name:null);
          if(name==='Bash'&&typeof event.input.command==='string'||name==='Monitor')
            shellCalls.set(event.id,{monitor:name==='Monitor',persistent:name==='Bash'&&persistentBash(event.input.command),description:event.input.description});
        }
        // A continuation turn streams after the previous result's text.
        if(event.type==='delta'&&separate){separate=false;emit({type:'delta',text:'\n\n'});}
        if(event.type==='error')failure=event.message;
        else if(isolated&&event.type==='tool'&&!event.server)emit({type:'tool',id:event.id,status:event.status});
        else emit(event);
      }
      // Task state is read after parsing so edge events can use its names.
      if(!isolated)trackBackground(message);
      if(state.terminal){
        initialPending=false;
        if(isolated){computerInputDelivered=false;turnMcp.suspendIdentity?.();accepting=false;finishInput();break;}
        // A Bash completion can race a user's guidance turn. Its result can
        // arrive before the native notification gets a turn of its own.
        const guidanceBeforeBashReport=waiting&&waitedForBash&&!bashWaitExpired&&
          (ownsResult||!receiptIds.length&&[...inFlight.values()].some(item=>item.delivered));
        if(Array.isArray(message.user_message_uuids)){
          for(const id of message.user_message_uuids){confirmInput(id);inFlight.delete(id);}
          // The native UUID list is capped at 64; folded-input echoes remain
          // authoritative for acknowledged messages omitted from a full list.
          if(message.user_message_uuids.length>=64)for(const [id,item]of inFlight)if(item.delivered)inFlight.delete(id);
        }else{
          // Older CLIs echo folded messages but omit the full result UUID list.
          for(const [id,item]of inFlight)if(item.delivered||id===message.user_message_uuid||item.internal&&item.sent&&modelActivity&&!receiptIds.length){confirmInput(id);inFlight.delete(id);}
        }
        if(!failure&&!inFlight.size&&!holding()&&!guidanceBeforeBashReport&&!canceled){
          const followUp=isolated?null:companionWaitFollowUp(contextTools,emit);
          if(followUp){
            const item={id:randomUUID(),content:followUp.prompt,internal:true};
            inFlight.set(item.id,item);queued.push(item);wakeInput?.();
            waiting=false;
          }
        }
        if(failure||!inFlight.size&&!holding()&&!guidanceBeforeBashReport){accepting=false;finishInput();break;}
        if(!inFlight.size)waiting=true;
        state.terminal=false;
        modelActivity=false;separate=true;
      }
      watch();
    }}catch(error){
      // The answer is in: Stop, the settle timer or an exit only end the wait.
      if(failure)throw new Error(redact(failure));
      if(!waiting)throw error;
      if(!canceled&&!settled)lost=error.message||String(error);
    }
    if(canceled&&!waiting)throw Object.assign(new Error('已停止'),{canceled:true});
    if(failure)throw new Error(redact(failure));
    if(initialPending&&unrelatedResults)throw new Error('Claude Code 只返回了其他轮次的通知，本次请求尚未完成。请重试；星港没有自动重复执行任务。');
    if(!state.terminal&&!waiting)throw new Error('工具未返回完整的结束事件，结果已保留。');
    releaseBackground();
  }catch(error){
    if(probeFailure&&!canceled)throw probeFailure;
    if(isolated&&!canceled&&error.code==='computer_authorization_changed')throw error;
    if(isolated)throw Object.assign(new Error(canceled?'已停止':error.beforeLaunch?'Claude 电脑操作工具未能安全挂载，本轮未发送。':'Claude 电脑操作轮次未正常结束。'),
      {canceled,beforeLaunch:error.beforeLaunch===true});
    if(canceled)error.canceled=true;throw error;
  }
  finally{
    retry.clear();
    clearTimeout(settleTimer);
    clearTimeout(bashWaitTimer);
    turnMcp?.suspendIdentity?.();
    clearTimeout(probeTimer);
    abortController.abort();
    accepting=false;signal?.removeEventListener('abort',stop);releaseMount?.(false);releasePrompt?.(false);finishInput();
    for(const [id,request] of pending)resolveRequest(id,request.deny('本次执行已结束，权限请求失效。'));
    try{
      try{stream?.close();if(child)await stopProcess(child);await externalTools?.settled();}finally{await externalCleanup?.();}
    }catch(error){
      if(isolated)throw Object.assign(new Error(canceled?'已停止':'Claude 电脑操作轮次清理失败。'),{canceled});
      throw error;
    }finally{
      finishComputerCheck('unknown');
    }
  }
}
