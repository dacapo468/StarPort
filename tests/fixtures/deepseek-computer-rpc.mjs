// A tiny SDK profile that loads the actual overlay (including its private IPC
// channel) without installing DSH, submitting prompts or touching the desktop.
import {appendFileSync,existsSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const scenario=process.env.STARPORT_DSH_CASE;
const log=data=>appendFileSync(process.env.STARPORT_DSH_LOG,JSON.stringify(data)+'\n');
const send=message=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
const patch=process.argv.indexOf('--patch');
const listeners=new Map(),agents=new Map();
const writable=scenario!=='read-only';
const auto=scenario==='full';
const preset=!writable?'read-only':auto?'danger-full-access':'workspace-write';
const spec={sandbox:preset,approval:auto?'never':'ask'};
const globals=['read','write','edit','subagent','workflow','schedule_create','plugin_manager'];
let selected,sessionId,agent;
const ctx={
  on:(name,handler)=>listeners.set(name,handler),
  llm:{
    resolveCallConfig:({provider,model})=>({provider,model}),
    resolveModelInfo:(provider,id)=>({provider,id,inputModalities:scenario==='text'?['text']:['text','image']}),
  },
  agents:{get:id=>agents.get(id)},
  planMode:{get:()=>({active:scenario==='plan'})},
  approval:{overrideOf:()=>spec.approval},
  permissionPresets:{defaultPreset:preset,current:()=>preset,resolve:()=>spec},
  tools:{
    register(){throw Error('global registration');},restrict(){throw Error('global restriction');},
    schemas:current=>(current?[...current.global,...current.local.keys()]:globals).map(name=>({name})),
  },
  get:key=>key==='attachments'?{saveImages:async images=>images.map(()=>({attachmentId:'image-ref'}))}:undefined,
};
if(patch>=0){
  const file=process.argv[patch+1];
  const data=JSON.parse(readFileSync(file,'utf8'));
  const entry=data[0].insert[0];
  assert.deepEqual(data,[{insert:[{id:'starport-computer',name:entry.name}]}]);
  assert.ok(process.connected);
  log({file});
  const plugin=await import(pathToFileURL(entry.name));
  if(scenario==='no-scope')delete ctx.tools.restrict;
  plugin.apply(ctx);
}else assert.ok(!process.send);

function create(id,child=false){
  const route={...selected};
  if(scenario==='service-changed')route.provider='different-service';
  if(scenario==='model-changed')route.model='different-model';
  const header={id,...(child||scenario==='child-session')?{origin:'subagent',delegationDepth:1}:{}};
  const a={id,options:route,session:{id,header,requestHeader:()=>({config:route})},global:globals.slice(),local:new Map()};
  if(scenario!=='legacy')a.model={current:()=>route};
  a.ctx={tools:{
    restrict({allow}){if(scenario!=='unrestricted')a.global=a.global.filter(name=>allow.includes(name));},
    register(def){a.local.set(def.name,def);},
  }};
  agents.set(id,a);
  listeners.get('agent/created')?.({agent:a});
  return a;
}
function event(type,data){
  listeners.get('session/event')?.(agent.session,{type,data});
  send({method:'session.event',params:{sessionId,event:{type,data}}});
}
const status=status=>send({method:'session.status',params:{sessionId,status}});
async function prompt(){
  const controller=new AbortController();
  const child=create('unrelated',true);
  log({prompt:true,main:[...agent.local.keys()].map(name=>name.split('__').at(-1)).sort(),
    child:child.local.size,delegation:agent.global.includes('subagent')});
  status('running');
  event('turn/start',{turn:1});
  if(patch>=0){
    const config=await listeners.get('agent/request')({agent},async()=>selected);
    const tools=ctx.tools.schemas(agent);
    if(scenario==='bad-header')tools.pop();
    event('request/header',{header:{config,tools}});
    if(scenario==='bad-header')return;
    let callId=0;
    async function call(action,args){
      const definition=[...agent.local.values()].find(tool=>tool.name.endsWith('__'+action));
      const id='tool_'+(++callId);
      const exec={signal:controller.signal,name:definition.name,agent:scenario==='child-call'?child:agent,
        callId:id,rootCallId:id,...scenario==='nested'?{parent:{}}:{}};
      event('tool/call',{name:definition.name,callId:id,arguments:JSON.stringify(args)});
      const value=await definition.execute(args,exec);
      const content=definition.output.render(args,value);
      event('tool/result',{message:{toolCallId:id,content},meta:{secret:'private-native-result'}});
      return content;
    }
    const content=await call('computer_inspect',{});
    const observation=JSON.parse(content[0].text.split('\n').at(-1));
    const token=observation.controls.find(control=>control.editable)?.token;
    log({gotToken:!!token,image:content.some(part=>part.type==='image')});
    const writing=call('computer_write_text',{token,text:'private-dsh-body'});
    if(scenario==='drift'||scenario==='permission'||scenario==='cancel'){
      // The test releases this phase only once the gateway card exists.
      const timer=setInterval(()=>{
        if(!existsSync(process.env.STARPORT_DSH_LOG+'.go'))return;
        clearInterval(timer);
        if(scenario==='drift')event('model/selection',{...selected,model:'different-model'});
        if(scenario==='permission')event('approval/policy',{policy:'never'});
        if(scenario==='cancel')controller.abort();
      },10);
    }
    await writing;
    if(scenario==='native-error'){
      event('turn/end',{turn:1,reason:{kind:'error',error:{message:'private-native-result'}}});status('idle');return;
    }
  }
  event('assistant/message',{message:{content:[{type:'text',text:'OK'}]}});
  event('turn/end',{turn:1,reason:{kind:'completed'}});
  status('idle');
}
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  log({method});
  if(scenario==='legacy'&&['session/resume','session/working-directory/get'].includes(method)){
    send({id,error:{code:-32603,message:'unknown DeepSeek Harness SDK runtime method: '+method}});continue;
  }
  if(method==='initialize')selected={provider:params.provider,model:params.model};
  if(method==='session/resume'&&scenario==='broken-resume'){
    send({id,error:{code:-32603,message:'private-native-result'}});continue;
  }
  if(params.sessionId&&!agent){sessionId=params.sessionId;agent=create(sessionId);}
  send({id,result:{}});
  if(method==='shutdown')break;
  if(method==='session/prompt')void prompt().catch(()=>{
    event('turn/end',{turn:1,reason:{kind:'error',error:{message:'private-native-result'}}});status('idle');
  });
}
process.disconnect?.();
