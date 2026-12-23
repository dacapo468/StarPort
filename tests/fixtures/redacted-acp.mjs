import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';

// A resumed CodeBuddy conversation whose model still asks for a computer tool StarPort no longer mounts.
const sessionId='fixture-session';
const input={toolName:'mcp__starport_redacted_computer_use_0123456789ab__computer_write_text',
  params:{token:'fixture',text:'PRIVATE_CANARY'}};
const meta={'codebuddy.ai/toolName':'DeferExecuteTool'};
const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
const update=fields=>send({method:'session/update',params:{sessionId,update:{toolCallId:'fixture-write',...fields}}});
let promptId;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params,result}=JSON.parse(line);
  const reply=value=>send({id,result:value});
  if(method==='initialize')
    reply({protocolVersion:1,agentInfo:{version:'2.191.2'},agentCapabilities:{loadSession:true,mcpCapabilities:{http:true}}});
  else if(method==='session/load'){
    assert.equal(params.sessionId,sessionId);
    assert.deepEqual(params.mcpServers,[]);
    reply({sessionId,models:{currentModelId:'hy4std',availableModels:[{modelId:'hy4std'}]},
      modes:{currentModeId:'default',availableModes:[{id:'default'}]}});
  }else if(method==='session/prompt'){
    promptId=id;
    update({sessionUpdate:'tool_call',title:'DeferExecuteTool',rawInput:{params:input.params},_meta:meta});
    update({sessionUpdate:'tool_call_update',rawInput:{toolName:'mcp__starport_',params:input.params},_meta:meta});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ordinary checkpoint'}});
    const sampled=process.env.STARPORT_REDACTED_ACP_SAMPLED;
    for(let attempt=0;attempt<350&&!existsSync(sampled);attempt++)await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(existsSync(sampled),'timed out waiting for SQLite checkpoint sampling');
    update({sessionUpdate:'tool_call_update',rawInput:input,content:{type:'text',text:'PRIVATE_CANARY'},_meta:meta});
    send({id:1,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'fixture-write',rawInput:input,_meta:meta},
      options:[{kind:'allow_once',optionId:'approve'},{kind:'reject_once',optionId:'reject'}]}});
  }else if(id===1){
    assert.equal(result.outcome.optionId,'reject');
    update({sessionUpdate:'tool_call_update',status:'failed',rawOutput:{type:'text',text:'PRIVATE_CANARY'}});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reject'}});
    send({id:promptId,result:{stopReason:'end_turn'}});
  }
}
