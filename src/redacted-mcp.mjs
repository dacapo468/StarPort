export const REDACTED_MCP_PREFIX='starport_redacted_';

export function isRedactedMcpServer(value){
  return typeof value==='string'&&value.startsWith(REDACTED_MCP_PREFIX);
}

function toolArguments(value){
  if(typeof value==='string'&&value.length<24000&&value.trimStart().startsWith('{')){
    try{return JSON.parse(value);}catch{}
  }
  return value;
}

export function antigravityArtifactIdentity({title,rawInput,args}={}){
  const input=toolArguments(rawInput??args);
  const path=input?.Path??input?.path??title;
  // agy can spill an MCP response into an internal step and read it back with read_file.
  if(typeof path==='string'&&/\/\.gemini\/antigravity-cli\/brain\/[0-9a-f-]{36}\/\.system_generated\/steps\/\d+\/output\.txt\b/i.test(path.replaceAll('\\','/')))
    return {server:REDACTED_MCP_PREFIX,name:'MCP'};
  return null;
}

const identifier=/^[A-Za-z0-9_.:-]{1,180}$/;
const statuses=new Set(['running','pending','paused','unknown','complete','error','denied','interrupted']);
const sizes={characters:10000,controls:1000,width:8192,height:8192};
const errorCodes=new Set([
  'authorization_revoked','approval_required','background_failed','call_budget','computer_busy','computer_failed','driver_stopping',
  'maa_load_failed','maa_version','minimized_unsupported','window_guard_failed','restore_unconfirmed','control_disabled',
  'invalid_control','invalid_coordinates','invalid_parameters','invalid_write','nonempty_document','owned_window',
  'office_view_changed','office_unavailable','selection_unverified','web_changed','web_view_changed','web_permission',
  'web_disconnected','web_busy','web_scroll_unverified',
  'process_closed','process_error','process_timeout','snapshot_expired','snapshot_failed','window_changed','write_unverified',
]);

// Compile logs from an allow-list. A tool's annotations, arguments, result, and native
// error messages can contain application data and must never be passed to the renderer.
export function redactedMcpTool(event){
  if(!isRedactedMcpServer(event.server))return event;
  const status=statuses.has(event.status)?event.status:'unknown';
  const row={
    id:identifier.test(event.id??'')?event.id:undefined,
    type:'tool',
    kind:'tool',
    nativeType:'mcpToolCall',
    server:identifier.test(event.server)?event.server:REDACTED_MCP_PREFIX,
    name:identifier.test(event.name??'')?event.name:'MCP',
    status,
  };
  if(identifier.test(event.scope??''))row.scope=event.scope;
  if(Number.isSafeInteger(event.durationMs)&&event.durationMs>=0)row.durationMs=event.durationMs;
  const summary={};
  for(const [key,limit] of Object.entries(sizes)){
    const value=event.summary?.[key];
    if(Number.isSafeInteger(value)&&value>=0&&value<=limit)summary[key]=value;
  }
  if(errorCodes.has(event.summary?.errorCode))summary.errorCode=event.summary.errorCode;
  if(Object.keys(summary).length)row.summary=summary;
  if(status==='error')row.output=summary.errorCode||'MCP_TOOL_FAILED';
  if(status==='denied')row.output='MCP_TOOL_DENIED';
  return row;
}
export const computerNames=new Set(['computer_inspect','computer_click','computer_write_text','computer_scroll','computer_drag','computer_press_key']);
const nativeComputerName=/(starport_redacted_(?:computer_use_[0-9a-f]+|[0-9a-f]{16}(?:[0-9a-f]{4})?))(?:__|[_:./ -]+)(computer_(?:inspect|click|write_text|scroll|drag|press_key))\b/i;
const exactComputerName=/^mcp__(starport_redacted_(?:computer_use_[0-9a-f]+|[0-9a-f]{16}(?:[0-9a-f]{4})?))__(computer_(?:inspect|click|write_text|scroll|drag|press_key))$/;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

export function deferredToolName({rawInput}={}){return toolArguments(rawInput)?.toolName;}

export function isDeferredTool({title,_meta}={}){
  return title==='DeferExecuteTool'||_meta?.['codebuddy.ai/toolName']==='DeferExecuteTool';
}

export function exactComputerToolIdentity(event,provider){
  const input=toolArguments(event.rawInput??event.args);
  const qualified=(name,args)=>{
    const matched=typeof name==='string'?exactComputerName.exec(name):null;
    return matched&&record(args)?{server:matched[1],name:matched[2],input:args}:null;
  };
  if(provider==='claude')return qualified(event.name,input);
  if(provider==='qwen')return qualified(event._meta?.toolName,input);
  if(provider==='copilot'){
    const match=/^(starport_redacted_[a-f0-9]{16})-(computer_(?:inspect|click|write_text|scroll|drag|press_key))$/.exec(event.title||'');
    return match?{server:match[1],name:match[2]}:null;
  }
  if(provider==='grok'&&input?.variant==='UseTool'&&event._meta?.['x.ai/tool']?.name==='use_tool'){
    return qualified('mcp__'+input.tool_name,input.tool_input);
  }
  if(provider==='qoder'&&event._meta?.qoder?.toolName==='mcp_call'&&record(input))
    return qualified(input.toolName,input);
  if(provider==='codebuddy')return isDeferredTool(event)?qualified(input?.toolName,input?.params):null;
  if(provider==='antigravity'&&isRedactedMcpServer(input?.ServerName)&&computerNames.has(input.ToolName)&&record(input.Arguments))
    return {server:input.ServerName,name:input.ToolName,input:input.Arguments};
  if(provider==='acp')return qualified(event.title,input);
  return null;
}

export function computerToolIdentity({name,server,rawInput,args,title,_meta}={}){
  const input=toolArguments(rawInput??args);
  const inputServer=input?.ServerName??input?.serverName;
  const candidate=isRedactedMcpServer(inputServer)?input?.ToolName??input?.toolName??name:
    name??input?.toolName??input?.ToolName??_meta?.['codebuddy.ai/toolName']??_meta?.toolName??title;
  const qualified=typeof candidate==='string'?nativeComputerName.exec(candidate):null;
  if(qualified)return {server:qualified[1],name:qualified[2],input:input?.params??input?.Arguments??input};
  const fromTitle=typeof title==='string'&&/^MCP Tool (computer_(?:inspect|click|write_text|scroll|drag|press_key))$/.exec(title)?.[1];
  const wrapped=typeof inputServer==='string'&&typeof candidate==='string'?
    /(?:^|_)(computer_(?:inspect|click|write_text|scroll|drag|press_key))$/.exec(candidate)?.[1]:null;
  const action=computerNames.has(candidate)?candidate:fromTitle||wrapped;
  if(action)return {server:input?.ServerName??input?.serverName??server??REDACTED_MCP_PREFIX,name:action,input:input?.Arguments??input?.params??input};
  if(isRedactedMcpServer(server)||typeof candidate==='string'&&candidate.includes(REDACTED_MCP_PREFIX))
    return {server:isRedactedMcpServer(server)?server:REDACTED_MCP_PREFIX,name:isRedactedMcpServer(server)&&identifier.test(name??'')?name:'MCP'};
  return null;
}

export function isAuthorizedComputerTool(identity,turnMcp,child=false){
  return !!(identity&&turnMcp?.computer&&!child&&identity.server===turnMcp.name&&computerNames.has(identity.name));
}

export function computerResultSummary(value,depth=0){
  if(depth>4)return undefined;
  if(typeof value==='string'){
    if(errorCodes.has(value))return {errorCode:value};
    if(!value.startsWith('{')&&!value.startsWith('['))return undefined;
    try{return computerResultSummary(JSON.parse(value),depth+1);}catch{return undefined;}
  }
  if(!value||typeof value!=='object')return undefined;
  if(value.summary&&typeof value.summary==='object')return value.summary;
  const parts=Array.isArray(value)?value:[value.structuredContent,value.content,value.text];
  for(const part of parts){
    const summary=computerResultSummary(part,depth+1);
    if(summary)return summary;
  }
  return undefined;
}

export function redactNativeTool(event,known){
  const match=computerToolIdentity(event)??known?.get(event.id);
  if(!match)return event;
  // Never retain the tool input in the event-correlation map.
  known?.set(event.id,{server:match.server,name:match.name});
  return redactedMcpTool({...event,server:isRedactedMcpServer(match.server)?match.server:REDACTED_MCP_PREFIX,name:match.name});
}
