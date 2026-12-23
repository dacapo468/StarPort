// A scripted ACP agent with the guidance extensions of OpenCode, CodeBuddy and Grok.
// Usage: steer-acp-cli.mjs <provider> <scenario> <log file or ->
import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const [provider,scenario,log]=process.argv.slice(2);
const send=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const update=value=>send({method:'session/update',params:{sessionId:'s1',update:value}});
const chunk=(text,messageId)=>update({sessionUpdate:'agent_message_chunk',content:{type:'text',text},messageId});
const note=value=>send({method:'_x.ai/session_notification',params:{sessionId:'s1',update:value}});
const stepDone=()=>{if(provider==='grok')note({sessionUpdate:'response_completed'});};
let prompts=0,turn=null,steps=0;

function finish(){
  const {id}=turn;turn=null;
  send({id,result:{stopReason:'end_turn'}});
}
const reply=text=>{chunk(text,'m'+ ++steps);stepDone();};

function steer({id,params}){
  const blocks=params.prompt||params.contentBlocks||params.content,text=blocks[0].text;
  const accept=()=>send({id,result:provider==='opencode'?{outcome:'injected'}:provider==='codebuddy'?{steered:true,ownerRequestId:'r1'}:{result:{status:'queued'}}});
  const refuse=()=>send({id,result:provider==='opencode'?{outcome:'promptRequired',reason:'noRunningTurn'}:{steered:false,reason:'idle'}});
  if(scenario==='old'){
    send({id,error:{code:-32601,message:'Method not found'}});
    return setTimeout(finish,60);
  }
  if(scenario==='failing')return send({id,error:{code:-32000,message:'Fixture failure'}});
  if(scenario==='silent')return;
  if(scenario==='refused'){refuse();return finish();}
  // The answer to the guidance request is only written after the turn has ended.
  if(scenario==='late'){finish();return setTimeout(refuse,60);}
  if(scenario==='unread'){accept();return finish();}
  if(scenario==='background'){
    finish();accept();
    const prompt='interject-fallback-1';
    send({method:'_x.ai/queue/changed',params:{sessionId:'s1',entries:[],runningPromptId:prompt,runningText:text,runningKind:'prompt'}});
    return setTimeout(()=>{
      reply('background '+text);
      note({sessionUpdate:'turn_completed',prompt_id:prompt,stop_reason:'end_turn',usage:{inputTokens:3,outputTokens:4}});
    },60);
  }
  accept();
  if(provider==='codebuddy')update({sessionUpdate:'user_message_chunk',content:{type:'text',text},_meta:{'codebuddy.ai/messageId':params.clientUserMessageId}});
  stepDone();
  reply('guided '+text);
  finish();
}

createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line),{id,method,params}=request;
  if(log!=='-')appendFileSync(log,line+'\n');
  if(method==='initialize')return send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}},
    ...provider==='opencode'&&scenario!=='undeclared'?{_meta:{steering:{supported:true}}}:{}}});
  if(method==='session/new')return send({id,result:{sessionId:'s1'}});
  if(method==='session/set_config_option')return send({id,result:{configOptions:[]}});
  if(method==='session/prompt'){
    turn={id};
    chunk(++prompts===1?'first':'follow-up '+params.prompt[0].text,'m'+ ++steps);
    if(prompts>1||scenario==='undeclared'){stepDone();finish();}
    return;
  }
  if(['_session/steering','session/steer','_x.ai/interject'].includes(method))return steer(request);
  if(id!=null)send({id,error:{code:-32601,message:'Method not found: '+method}});
});
