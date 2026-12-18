import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';

const argv=process.argv.slice(2),scenario=process.env.STARPORT_COMPUTER_ACP_CASE;
const driftFile=process.env.STARPORT_COMPUTER_ACP_DRIFT_FILE;
const sessionId='fixture-session';
let serverName='starport_redacted_computer_use_0123456789ab';
const input={toolName:(scenario==='prefixed'?'foreign_':'')+'mcp__'+serverName+'__computer_write_text',
  params:{token:process.env.STARPORT_COMPUTER_ACP_ACTION_TOKEN||'fixture',text:'PRIVATE_CANARY'}};
const marker='fixture-header-private';
assert.ok(!argv.join(' ').includes(marker));
assert.ok(!Object.values(process.env).includes(marker));
const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
const update=fields=>send({method:'session/update',params:{sessionId,update:{toolCallId:'fixture-write',...fields}}});
let promptId;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params,result}=JSON.parse(line);
  const reply=value=>send({id,result:value});
  if(method==='initialize'){
    assert.ok(argv.includes('--acp'));
    if(scenario!=='stale'){
      assert.ok(argv.includes('ToolSearch,DeferExecuteTool'));
      assert.equal(process.env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS,'1');
    }
    reply({protocolVersion:1,agentInfo:{version:'2.191.2'},agentCapabilities:{loadSession:true,mcpCapabilities:{http:true}}});
  }else if(method==='session/load'){
    assert.equal(params.sessionId,sessionId);
    if(scenario==='stale')assert.deepEqual(params.mcpServers,[]);
    else if(driftFile){
      const server=params.mcpServers[0];
      assert.match(server.headers[0].value,/^Bearer [a-f0-9]{64}$/);
      serverName=server.name;
      input.toolName='mcp__'+serverName+'__computer_write_text';
    }else assert.deepEqual(params.mcpServers[0].headers,[{name:'Authorization',value:marker}]);
    const actual=scenario==='model-unknown'?undefined:scenario.startsWith('model-')?'deepseek-v4.1-flash':'hy4std';
    const availableModels=[{modelId:'hy4std'},{modelId:'deepseek-v4.1-flash'}];
    reply({sessionId,models:{currentModelId:actual,availableModels},modes:{currentModeId:'default',availableModes:[{id:'default'}]}});
  }else if(method==='session/set_model'){
    assert.equal(params.modelId,'hy4std');
    if(scenario==='model-error')send({id,error:{code:-32602,message:'Native sample PRIVATE_CANARY'}});
    else if(scenario==='model-switch')reply({modelId:'hy4std'});
    else if(scenario==='model-mismatch')reply({modelId:'deepseek-v4.1-flash'});
    else reply({});
  }else if(method==='session/prompt'){
    promptId=id;
    if(scenario!=='stale')assert.ok(params.prompt[0].text.includes('mcp__'+serverName+'__'));
    update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:scenario==='stale'?'ordinary thought':'PRIVATE_CANARY'}});
    const meta={'codebuddy.ai/toolName':'DeferExecuteTool',...(scenario==='child'?{'codebuddy.ai/parentToolCallId':'child'}:{})};
    update({sessionUpdate:'tool_call',title:'DeferExecuteTool',rawInput:{params:input.params},_meta:meta});
    update({sessionUpdate:'tool_call_update',rawInput:{toolName:'mcp__starport_',params:input.params},_meta:meta});
    if(scenario==='stale'){
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ordinary checkpoint'}});
      const sampled=process.env.STARPORT_COMPUTER_ACP_SAMPLED;
      if(sampled){
        for(let attempt=0;attempt<350&&!existsSync(sampled);attempt++)await new Promise(resolve=>setTimeout(resolve,20));
        assert.ok(existsSync(sampled),'timed out waiting for SQLite checkpoint sampling');
      }else await new Promise(resolve=>setTimeout(resolve,1800));
    }
    update({sessionUpdate:'tool_call_update',rawInput:input,content:{type:'text',text:'PRIVATE_CANARY'},_meta:meta});
    send({id:1,method:'session/request_permission',params:{sessionId,
      toolCall:{toolCallId:'fixture-write',rawInput:input,_meta:meta},
      ...(scenario==='child-envelope'?{parentSessionId:'outer-session'}:{}),
      options:[{kind:'allow_once',optionId:'approve'},{kind:'reject_once',optionId:'reject'}]}});
  }else if(id===1){
    const expected=scenario==='allow'||driftFile?'approve':'reject';
    assert.equal(result.outcome.optionId,expected);
    if(driftFile){
      for(let attempt=0;attempt<500&&!existsSync(driftFile);attempt++)await new Promise(resolve=>setTimeout(resolve,10));
      assert.ok(existsSync(driftFile),'fixture never scheduled a model update');
      update({sessionUpdate:'config_option_update',configOptions:scenario==='drift-unknown'?[]:
        [{id:'model',currentValue:'deepseek-v4.1-flash'}]});
      continue;
    }
    update({sessionUpdate:'tool_call_update',status:expected==='approve'?'completed':'failed',
      rawOutput:{type:'text',text:'PRIVATE_CANARY'}});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:expected}});
    send({id:promptId,result:{stopReason:'end_turn'}});
  }
}
