// Request exactly one typed action OR stop from a local GGUF model. No
// tool executor, Python process, API token, cloud path, or free-form reply.
import {request} from 'node:http';
import {localModel} from '../BackgroundAgent/apps/background-agent/practice.ollama.mjs';
const name='qwen3.5:4b';
const remote=row=>!!(row?.remote_host||row?.remote_model||row?.remoteHost||row?.remoteModel||row?.cloud);
const problem=()=>Object.assign(Error('invalid local response'),{publicMessage:'本机模型没有返回完整可用的单步指令。'});
const shape=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export function schema(tools){
  const entries=tools.map(t=>shape({name:{type:'string',enum:[t.function.name]},arguments:t.function.parameters}));
  entries.push(shape({name:{type:'string',enum:['stop']},arguments:shape({})}));
  return {oneOf:entries};
}
const rules=[
 '你是单步决策器。回复只能是一个 JSON 对象，包含 name 和 arguments。',
 '检查用户任务和已派发动作。先前派发过的步骤即使控件文字没变也不要再做。只决定下一个未执行的动作。',
 '任务已没有剩余步骤或不能确定时，必须给出 {"name":"stop","arguments":{}}。不要添加说明或额外步骤。',
 '只使用当前列出的动作及其参数。按键用 press_key，横向滚动传 axis 为 x。坐标拖动用 drag_points。',
].join('\n');
export function payload(messages,tools){
  const options={temperature:0,seed:107,num_ctx:16384,num_predict:980};
  const format=schema(tools);
  const help=tools.map(({function:f})=>f.name+'   '+f.description+'   参数 '+f.parameters.required.join(',')+
    (Object.keys(f.parameters.properties).some(p=>!f.parameters.required.includes(p))?'   可选 '+Object.keys(f.parameters.properties).filter(k=>!f.parameters.required.includes(k)).join(','):''));
  const system=[messages[0].content,rules,...help].join('\n');
  return {model:name,format,stream:false,keep_alive:'1m',think:false,options,
    messages:[{role:'system',content:system},messages[1]]};
}
export function parse(data){
  if(!data?.done||data.model!==name||remote(data)||data.error||data.message?.tool_calls?.length||
    data.done_reason!=='stop'||typeof data.message?.content!=='string'||data.message.content.length>4800||
    !Number.isInteger(data.prompt_eval_count)||data.prompt_eval_count>=15000)throw problem();
  let call;
  try{call=JSON.parse(data.message.content);}catch{throw problem();}
  if(!call||typeof call!=='object'||Object.keys(call).sort().join(',')!=='arguments,name'||
    typeof call.name!=='string'||!call.arguments||typeof call.arguments!=='object'||Array.isArray(call.arguments))throw problem();
  if(call.name==='stop'){
    if(Object.keys(call.arguments).length)throw problem();
    return [];
  }
  return [{function:call}];
}
function next(body,signal){
  return new Promise((resolve,reject)=>{
    const data=Buffer.from(JSON.stringify(body));
    const fail=()=>reject(problem());
    const req=request({host:'127.0.0.1',port:11434,path:'/api/chat',method:'POST',agent:false,
      signal:AbortSignal.any([signal,AbortSignal.timeout(95000)]),
      headers:{'Content-Type':'application/json','Content-Length':data.length}},res=>{
        res.on('error',fail);
        if(res.statusCode!==200){res.destroy();fail();return;}
        let length=0;const chunks=[];
        res.on('data',chunk=>{
          length+=chunk.length;
          if(length>512*1024){res.destroy();fail();return;}
          chunks.push(chunk);
        });
        res.on('end',()=>{
          try{resolve(parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))));}catch{fail();}
        });
      });
    req.on('error',fail);
    req.end(data);
  });
}

export async function predictor(signal){
  // Verify presence and local GGUF metadata with the portable client's
  // exact local-only checks. No pull, login, or fallback to a cloud model.
  await localModel(name,signal);
  return (messages,tools)=>next(payload(messages,tools),signal);
}
