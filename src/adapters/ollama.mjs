import { randomUUID } from 'node:crypto';
import { contextSample } from '../context.mjs';
import { companionWaitFollowUp } from '../companion-limits.mjs';
import { estimateTokens } from '../history-context.mjs';

// Ollama runs on this machine and keeps no conversation state between requests:
// Starport supplies the history and returns function results as tool messages within the turn.
export function ollamaHost(env){
  let host=String(env?.OLLAMA_HOST||process.env.OLLAMA_HOST||'').trim();
  if(!host)return 'http://127.0.0.1:11434';
  if(!/^https?:\/\//i.test(host))host='http://'+host;
  const url=new URL(host);
  // A server bound to every interface is still reached through loopback.
  if(['0.0.0.0','[::]'].includes(url.hostname))url.hostname='127.0.0.1';
  if(!url.port&&url.protocol==='http:')url.port='11434';
  return url.origin;
}

const unreachable=()=>Object.assign(new Error('连不上本机 Ollama 服务。请先打开 Ollama 应用，或在终端运行 ollama serve。'),{status:503});
export async function ollamaRequest(host,path,{body,signal,timeout=15000}={}){
  const timer=AbortSignal.timeout(timeout),combined=signal?AbortSignal.any([signal,timer]):timer;
  let response;
  try{response=await fetch(host+path,{method:body?'POST':'GET',headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:combined});}
  catch(error){if(signal?.aborted)throw error;throw unreachable();}
  if(!response.ok){
    let message='';try{message=(await response.json()).error||'';}catch{}
    throw ollamaError(message||`Ollama 返回 HTTP ${response.status}`);
  }
  return response.json();
}
export function ollamaError(message){
  const missing=/model ['"]?([^'"]+?)['"]? not found/i.exec(message);
  if(missing)return new Error(`本机 Ollama 里没有模型 ${missing[1]}。请先在终端运行 ollama pull ${missing[1]}。`);
  return new Error('Ollama：'+message);
}

// Thinking models take on/off; gpt-oss also takes a level.
export function ollamaEffortLevels(name,capabilities=[]){
  if(!capabilities.includes('thinking'))return [];
  return /gpt-oss/i.test(name)?['low','medium','high']:['off','on'];
}
export function ollamaThink(effort){
  if(!effort)return undefined;
  return effort==='off'?false:effort==='on'?true:effort;
}
export function contextLength(info){
  const metadata=info?.model_info||{},architecture=metadata['general.architecture'];
  const valid=value=>Number.isSafeInteger(value)&&value>0;
  if(typeof architecture==='string'){
    const length=metadata[architecture+'.context_length'];
    return valid(length)?length:null;
  }
  const lengths=Object.entries(metadata).filter(([key,value])=>key.endsWith('.context_length')&&valid(value));
  return lengths.length===1?lengths[0][1]:null;
}
const FALLBACK_WINDOW=8192;
const inputEstimate=text=>Math.max(estimateTokens(text),Math.ceil(Buffer.byteLength(text)/3));
// Fixed steps, so a conversation rarely makes Ollama reload the model with a new window.
export function contextWindow(prompt,limit,reserve=4096){
  const estimate=inputEstimate(prompt)+reserve;
  let size=FALLBACK_WINDOW;while(size<estimate)size*=2;
  return limit?Math.min(size,limit):size;
}

export async function ollamaModels(host,signal){
  const {models=[]}=await ollamaRequest(host,'/api/tags',{signal});
  return Promise.all(models.map(async row=>{
    let capabilities=[];
    try{capabilities=(await ollamaRequest(host,'/api/show',{body:{model:row.name},signal})).capabilities||[];}catch{}
    const size=row.details?.parameter_size,levels=ollamaEffortLevels(row.name,capabilities);
    return {id:row.name,label:size?`${row.name} · ${size}`:row.name,effortLevels:levels};
  }));
}

export async function runOllama({runtime,options,prompt,fitHandoff,toolInstructions='',images=[],contextTools,requireCompanionTools=false,signal,emit,setControl}){
  const host=ollamaHost(runtime?.env),controller=new AbortController();
  let canceled=false;
  const stop=async()=>{canceled=true;controller.abort();};
  const onAbort=()=>{stop();};
  signal?.addEventListener('abort',onAbort,{once:true});
  setControl?.({stop});
  try{
    if(signal?.aborted)throw Object.assign(new Error('已停止'),{canceled:true});
    let model=options.model;
    if(!model){
      const {models=[]}=await ollamaRequest(host,'/api/tags',{signal:controller.signal});
      model=models[0]?.name;
      if(!model)throw new Error('本机 Ollama 里还没有模型。请先在终端运行 ollama pull <模型名>，例如 ollama pull qwen3:4b。');
    }
    const info=await ollamaRequest(host,'/api/show',{body:{model},signal:controller.signal});
    const think=info.capabilities?.includes('thinking')?ollamaThink(options.effort):undefined;
    const limit=contextLength(info),definitions=contextTools?.definitions||[];
    const tools=info.capabilities?.includes('tools')?definitions.map(({name,description,inputSchema})=>({
      type:'function',function:{name,description,parameters:inputSchema}
    })):[];
    if(requireCompanionTools&&!tools.some(tool=>tool.function.name==='starport_companion_call'))
      throw new Error('当前 Ollama 模型不支持工具调用。请选择支持 Tools 的模型作为指挥席。');
    if(!tools.length&&definitions.some(tool=>tool.name==='starport_companion_call'))
      emit({type:'notice',text:'当前 Ollama 模型不支持星港工具调用。'});
    const schemas=tools.length?JSON.stringify(tools):'';
    const window=limit??FALLBACK_WINDOW;
    const reserve=Math.min(4096,Math.floor(window/4));
    if(fitHandoff){
      const maxTokens=window-reserve-inputEstimate(schemas);
      prompt=fitHandoff({maxTokens,maxBytes:maxTokens*3,historyTool:tools.some(tool=>tool.function.name==='starport_history_read')});
      if(inputEstimate(prompt)>maxTokens)
        throw new Error('本次输入超过 Ollama 可用的上下文空间，请缩短输入或换用窗口更大的模型。');
    }else if(!tools.length&&toolInstructions)prompt=prompt.replace(toolInstructions,'');
    const num_ctx=fitHandoff?contextWindow(prompt+schemas,window,reserve):contextWindow(prompt+schemas,limit);
    emit({type:'session',id:'ollama-'+randomUUID(),model});
    const messages=[{role:'user',content:prompt,...images.length?{images:images.map(image=>image.data)}:{}}];
    let visibleAnswer='',totalInput=null,totalOutput=null,followUps=0,replacing=false;
    const emitRound=event=>{
      if(replacing&&event.type==='delta'){replacing=false;emit({...event,type:'replace'});}
      else emit(event);
    };
    for(let round=0;round<=80+followUps;round++){
      if(controller.signal.aborted)throw controller.signal.reason;
      const {answer,thinking,toolCalls,done}=await chatResponse(host,{model,messages,stream:true,...tools.length?{tools}:{},
        ...think===undefined?{}:{think},options:{num_ctx}},controller.signal,emitRound,round);
      visibleAnswer+=answer;
      const input=done.prompt_eval_count??null,output=done.eval_count??null;
      if(input!==null)totalInput=(totalInput||0)+input;
      if(output!==null)totalOutput=(totalOutput||0)+output;
      if(!toolCalls.length){
        if(controller.signal.aborted)throw controller.signal.reason;
        const followUp=tools.length?companionWaitFollowUp(contextTools,emit):null;
        if(followUp){
          messages.push({role:'assistant',content:answer,...thinking?{thinking}:{}},{role:'user',content:followUp.prompt});
          followUps++;visibleAnswer='';replacing=true;
          continue;
        }
        if(totalInput!==null||totalOutput!==null)emit({type:'usage',usage:{input_tokens:totalInput,output_tokens:totalOutput}});
        if(input!==null)emit({type:'context',context:contextSample({usedTokens:input+(output||0),windowTokens:num_ctx,model,basis:'ollama-request'})});
        emit({type:'final-answer',text:answer||visibleAnswer});
        return;
      }
      if(!tools.length||round===80+followUps||toolCalls.length>80)throw new Error('Ollama 工具调用超过本轮可用范围。');
      messages.push({role:'assistant',content:answer,...thinking?{thinking}:{},tool_calls:toolCalls});
      contextTools.beginToolBatch?.();
      try{for(const call of toolCalls){
        if(controller.signal.aborted)throw controller.signal.reason;
        const name=call.function?.name;
        let content;
        try{
          if(!tools.some(tool=>tool.function.name===name))throw new Error('星港未向本轮提供此工具');
          content=JSON.stringify(await contextTools.call(name,call.function.arguments??{}));
        }catch(error){content=JSON.stringify({error:error.message});}
        messages.push({role:'tool',tool_name:name||'unknown',content});
      }}finally{contextTools.endToolBatch?.();}
    }
  }catch(error){if(canceled||signal?.aborted)error.canceled=true;throw error;}
  finally{signal?.removeEventListener('abort',onAbort);}
}

async function chatResponse(host,body,signal,emit,round){
  let response;
  try{
    response=await fetch(host+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify(body)});
  }catch(error){if(signal.aborted)throw error;throw unreachable();}
  if(!response.ok){let text='';try{text=(await response.json()).error||'';}catch{}throw ollamaError(text||'Ollama 返回 HTTP '+response.status);}
  let answer='',thinking='',buffer='',done=null;
  const toolCalls=[],decoder=new TextDecoder(),thoughtId=round?'ollama-thinking-'+round:'ollama-thinking';
  const handle=line=>{
    if(!line.trim())return;
    const chunk=JSON.parse(line);
    if(chunk.error)throw ollamaError(chunk.error);
    const part=chunk.message||{};
    if(part.thinking){thinking+=part.thinking;emit({type:'activity',item:{id:thoughtId,kind:'thinking',text:thinking,status:'running'}});}
    if(part.content){answer+=part.content;emit({type:'delta',text:part.content});}
    if(Array.isArray(part.tool_calls))toolCalls.push(...part.tool_calls);
    if(chunk.done)done=chunk;
  };
  for await(const bytes of response.body){
    buffer+=decoder.decode(bytes,{stream:true});
    const lines=buffer.split('\n');buffer=lines.pop();
    for(const line of lines)handle(line);
  }
  handle(buffer+decoder.decode());
  if(thinking)emit({type:'activity',item:{id:thoughtId,kind:'thinking',text:thinking,status:'complete'}});
  if(!done)throw new Error('Ollama 回复意外中断');
  return {answer,thinking,toolCalls,done};
}
