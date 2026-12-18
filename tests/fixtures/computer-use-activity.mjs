import {strict as assert} from 'node:assert';
import {createInterface} from 'node:readline';

const [wire,text]=process.argv.slice(2);
const sessionId='activity-fixture',turnId='turn-fixture';
const send=packet=>console.log(JSON.stringify({jsonrpc:'2.0',...packet}));

for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  const reply=result=>send({id,result});
  if(wire==='acp'){
    const update=fields=>send({method:'session/update',params:{sessionId,update:{...fields,content:{type:'text',text}}}});
    if(method==='initialize')reply({protocolVersion:1,agentCapabilities:{}});
    else if(method==='session/new')reply({sessionId});
    else if(method==='session/prompt'){
      update({sessionUpdate:'agent_message_chunk'});
      update({sessionUpdate:'agent_thought_chunk'});
      reply({stopReason:'end_turn'});
    }else assert.fail('Unexpected fixture method: '+method);
  }else{
    const event=(type,payload)=>send({method:'session/event',params:{sessionId,turnId,type,payload}});
    if(method==='session/create')reply({session:{sessionId}});
    else if(method==='session/subscribe')reply({});
    else if(method==='session/send'){
      reply({accepted:true});
      event('turn.started',{inputId:params.inputId});
      event('part.delta',{partId:'zcode-text',field:'text',delta:text});
      event('part.delta',{partId:'zcode-thought',field:'reasoning',delta:text});
      event('turn.completed',{resultType:'success'});
    }else assert.fail('Unexpected fixture method: '+method);
  }
}
