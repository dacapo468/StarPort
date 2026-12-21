import {mkdtemp,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {JsonRpc} from '../process.mjs';
import {requireClaudeNetworkProtection} from '../claude-network.mjs';
import {computerAuthorizationError} from '../computer-use/capabilities.mjs';
import {computerNames,computerResultSummary,redactedMcpTool} from '../redacted-mcp.mjs';

const channel='starport.computer/1';
const plugin=fileURLToPath(new URL('./deepseek-computer-plugin.mjs',import.meta.url));
const invalid=()=>computerAuthorizationError('DeepSeek Harness 未确认主代理、模型或权限');
const sameIdentity=(a,b)=>!!a&&!!b&&['provider','model','sandbox','preset','approval','observation'].every(key=>a[key]===b[key]);

// The extra profile layer contains just the absolute plugin path. Arguments,
// results and tool schemas travel on a private parent/child IPC pipe. There is
// no bearer token, shared MCP configuration or listening port in this adapter.
export async function deepseekComputerOverlay(){
  const dir=await mkdtemp(join(tmpdir(),'starport-dsh-'));
  const file=join(dir,'computer.yml');
  const close=async()=>{
    await unlink(file).catch(()=>{});
    await rmdir(dir).catch(()=>{});
  };
  try{
    await writeFile(file,JSON.stringify([{insert:[{id:'starport-computer',name:plugin}]}]),{flag:'wx',mode:0o600});
    return {dir,args:['--patch',file],close};
  }catch(error){await close();throw error;}
}

// A plain initialize + IPC exchange does not create a session or send a prompt.
// The real agent must additionally prove its scoped tool list on every turn.
export async function probeDeepseekComputer(runtime,{provider,model},signal){
  signal?.throwIfAborted();
  await requireClaudeNetworkProtection(runtime);
  const overlay=await deepseekComputerOverlay();
  let rpc;
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(15000)].filter(Boolean));
  const cancel=()=>rpc?.finish(invalid());
  try{
    timeout.throwIfAborted();
    rpc=new JsonRpc(runtime.command,[...runtime.prefixArgs,'--profile','sdk',...overlay.args],{
      cwd:overlay.dir,env:runtime.env,ipc:true});
    timeout.addEventListener('abort',cancel,{once:true});
    await rpc.request('initialize',{cwd:overlay.dir,provider,model},15000);
    const identity=await connectDeepseekComputer(rpc,{provider,model});
    await rpc.request('shutdown',{},3000);
    return identity;
  }finally{
    timeout.removeEventListener('abort',cancel);
    try{await rpc?.close();}finally{await overlay.close();}
  }
}

export function deepseekComputerOptions(options,identity){
  return {...options,computerNativeMode:identity.preset,computerSandbox:identity.sandbox,
    computerToolPolicy:identity.approval,computerObservation:identity.observation};
}

export async function armDeepseekComputer(rpc,{sessionId,resumed,options,authorizedModel,turnMcp,emit}){
  if(!authorizedModel||authorizedModel!==options.model||!options.provider||!turnMcp.call||
    turnMcp.observation!==options.computerObservation)throw invalid();
  let lazy=false;
  if(!resumed){
    // Older SDKs only support creating a session inside session/prompt. Allow
    // that explicit method-absence response, never an arbitrary open failure.
    try{await rpc.request('session/working-directory/get',{sessionId},15000);}
    catch(error){
      if(!missingDeepseekMethod(error,'session/working-directory/get'))throw error;
      lazy=true;
    }
  }
  const {provider,model}=options;
  const expected={provider,model,preset:options.computerNativeMode,sandbox:options.computerSandbox,
    approval:options.computerToolPolicy,observation:options.computerObservation};
  const prefix=turnMcp.name+'__';
  const bridge=await connectDeepseekComputer(rpc,{provider,model,sessionId,expected,lazy,prefix,tools:turnMcp.tools},turnMcp,emit);
  return {...bridge,instructions:'本轮仅使用前缀为 '+prefix+' 的电脑工具。先调用 '+prefix+'computer_inspect。'+
    '点击控件时只传 {"token":"控件 token"}，不填 snapshot、x、y。填写空白字段用 token 和 text。追加或替换须有 editModes，并提供 mode 和 expected 原文。滚动控件用 computer_scroll，传 token 和 steps。按键用 computer_press_key，传 token 和该控件列出的 key。'+
    (expected.observation==='image'?'拖动用 computer_drag，传 snapshot、x、y、toX、toY。':'仅控件模式。带 range 的滑块可用 computer_drag 和 token、value 调节。Excel 可按观察说明用单元格地址选区。')+'旧名称和旧 token 已失效。\n\n'};
}

export const missingDeepseekMethod=(error,method)=>error.rpcCode===-32601||
  error.rpcCode===-32603&&error.message==='unknown DeepSeek Harness SDK runtime method: '+method;

async function connectDeepseekComputer(rpc,config,turnMcp,emit){
  const {child}=rpc;
  const {expected,sessionId}=config;
  const pending=new Map();
  const ready=Promise.withResolvers();
  let armed=false,bound=false,verified=false,ended=false,lastId=0;
  const close=()=>{
    if(ended)return;
    ended=true;
    turnMcp?.suspendIdentity();
    for(const controller of pending.values())controller.abort();
    pending.clear();
  };
  const fail=()=>{
    if(ended)return;
    close();
    turnMcp?.close('revoke');
    const error=invalid();
    if(armed)error.beforeLaunch=false;
    rpc.finish(error);
  };
  function send(data){
    if(ended)return;
    try{child.send({channel,...data},error=>{if(error)fail();});}catch{fail();}
  }
  async function call({tool,args,id}){
    const controller=new AbortController();
    pending.set(id,controller);
    const record={id:'dsh-computer-'+id,server:turnMcp.name,name:tool};
    try{
      emit(redactedMcpTool({...record,status:'running'}));
      const result=await turnMcp.call(tool,args,controller.signal);
      if(ended||controller.signal.aborted)return;
      emit(redactedMcpTool({...record,status:result.isError?'error':'complete',summary:computerResultSummary(result)}));
      send({kind:'result',id,content:result.content});
    }catch{fail();}
    finally{pending.delete(id);}
  }
  function receive(message){
    if(ended||message?.channel!==channel)return;
    const {kind,identity,id}=message;
    if(!turnMcp){
      if(kind!=='probe'||identity?.provider!==config.provider||identity?.model!==config.model||
        typeof identity.preset!=='string'||!identity.preset||!['controls','image'].includes(identity.observation))return fail();
      close();
      ready.resolve(identity);return;
    }
    if(kind==='end'&&armed&&bound){close();return;}
    if(kind==='cancel'){pending.get(id)?.abort();return;}
    if(!sameIdentity(identity,expected))return fail();
    if(kind==='bound'&&!bound&&message.sessionId===sessionId){
      bound=true;
      return;
    }
    if(kind==='armed'&&!armed&&message.bound===bound&&(bound||config.lazy)){
      armed=true;
      ready.resolve({close,confirmed:()=>verified});return;
    }
    if(kind==='verified'&&armed&&bound&&!verified&&message.sessionId===sessionId){
      verified=true;
      turnMcp.confirmIdentity();
      return;
    }
    if(kind==='call'&&verified&&message.sessionId===sessionId&&computerNames.has(message.tool)&&id===lastId+1){
      lastId=id;
      void call(message);return;
    }
    fail();
  }
  child.on('message',receive);
  child.once('disconnect',fail);
  const timer=setTimeout(fail,8000);
  send({kind:'configure',...config});
  try{return await Promise.race([ready.promise,rpc.closed.then(()=>{throw invalid();})]);}
  finally{clearTimeout(timer);}
}
