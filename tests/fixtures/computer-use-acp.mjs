import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {appendFileSync,existsSync} from 'node:fs';

const argv=process.argv.slice(2),scenario=process.env.STARPORT_COMPUTER_ACP_CASE;
const driftFile=process.env.STARPORT_COMPUTER_ACP_DRIFT_FILE;
const compatLog=process.env.STARPORT_COMPUTER_ACP_COMPAT_LOG;
const sessionId='fixture-session';
let serverName='starport_redacted_computer_use_0123456789ab';
const input={toolName:(scenario==='prefixed'?'foreign_':'')+'mcp__'+serverName+'__computer_write_text',
  params:{token:process.env.STARPORT_COMPUTER_ACP_ACTION_TOKEN||'fixture',text:'PRIVATE_CANARY'}};
const marker='fixture-header-private';
assert.ok(!argv.join(' ').includes(marker));
assert.ok(!Object.values(process.env).includes(marker));
const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
const update=fields=>send({method:'session/update',params:{sessionId,update:{toolCallId:'fixture-write',...fields}}});
let mounted;
async function mcp(server,method,params){
  const headers={...Object.fromEntries(server.headers.map(({name,value})=>[name,value])),
    Accept:'application/json, text/event-stream','Content-Type':'application/json'};
  return await (await fetch(server.url,{method:'POST',headers,
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json();
}
async function verifyActions(observed){
  assert.equal(observed.isError,undefined);
  const token=observed.structuredContent.observation.controls[0].token;
  const write=()=>mcp(mounted,'tools/call',{name:'computer_write_text',arguments:{token,text:'TEST'}});
  assert.equal((await write()).result.structuredContent.summary.errorCode,'approval_required');
  assert.equal((await write()).result.isError,undefined);
  assert.equal((await write()).result.structuredContent.summary.errorCode,'approval_required');
}

let promptId,actionToken;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params,result}=JSON.parse(line);
  const reply=value=>send({id,result:value});
  if(scenario==='copilot-selection'){
    const base='https://agentclientprotocol.com/protocol/session-modes#';
    const current=(workMode,toolPolicy)=>[{id:'model',currentValue:'auto'},{id:'mode',category:'mode',currentValue:base+workMode,
      options:['agent','autopilot','plan'].map(mode=>({value:base+mode}))},{id:'allow_all',currentValue:toolPolicy}];
    if(compatLog)appendFileSync(compatLog,method+'\n');
    if(method==='initialize')reply({protocolVersion:1,agentInfo:{version:'1.0.121'},agentCapabilities:{
      promptCapabilities:{image:true},mcpCapabilities:{http:true}}});
    else if(method==='session/new')reply({sessionId,configOptions:current('agent','off')});
    else if(method==='session/set_config_option'){
      assert.deepEqual(params,{sessionId,configId:'mode',value:base+'autopilot'});
      reply({configOptions:current('autopilot','on')});
    }else assert.fail('Unexpected Copilot check method: '+method);
    continue;
  }
  if(scenario?.startsWith('standard-')){
    const late=scenario.startsWith('standard-late-');
    const verified=scenario.startsWith('standard-late-verified')||scenario==='standard-mount-missing';
    if(method==='initialize'){
      assert.deepEqual(argv,['acp']);
      if(compatLog)appendFileSync(compatLog,method+'\n');
      reply({protocolVersion:1,agentInfo:{version:verified?'1.2.3':'1.2.4'},
        agentCapabilities:{loadSession:true,promptCapabilities:{image:true},mcpCapabilities:{http:true},subagents:false}});
    }else if(method==='session/new'||method==='session/load'){
      if(compatLog)appendFileSync(compatLog,method+'\n');
      mounted=params.mcpServers[0];
      if(scenario==='standard-ordinary')assert.deepEqual(params.mcpServers,[]);
      if(mounted){
        await mcp(mounted,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
        if(scenario!=='standard-mount-missing'){
          const names=(await mcp(mounted,'tools/list',{})).result.tools.map(tool=>tool.name).sort();
          assert.deepEqual(names,scenario==='standard-probe'?['computer_write_text']:
            ['computer_click','computer_drag','computer_inspect','computer_press_key','computer_scroll','computer_write_text']);
        }
      }
      const selected=scenario.startsWith('standard-selection');
      reply({sessionId,models:{currentModelId:'fixture-model',...selected?{availableModels:[
        {modelId:'fixture-model',...scenario==='standard-selection-unknown'?{}:{_meta:{inputModalities:
          scenario==='standard-selection-vision'?['text','image']:['text']}}},
      ]}:{}},modes:{currentModeId:selected?'auto':'default',availableModes:[{id:'default'},{id:'plan'}]},
        configOptions:[{id:'delegation',currentValue:'disabled'}]});
    }else if(method==='session/set_mode'){
      assert.equal(scenario,'standard-mode-unconfirmed');
      reply({});
    }else if(method==='session/prompt'){
      assert.notEqual(scenario,'standard-mode-unconfirmed');
      assert.notEqual(scenario,'standard-probe');
      assert.notEqual(scenario,'standard-mount-missing');
      if(!mounted){
        update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'unmounted'}});
        reply({stopReason:'end_turn'});
        continue;
      }
      promptId=id;
      if(['standard-unnamed','standard-new-wrapper','standard-unannounced'].includes(scenario)){
        if(scenario==='standard-unnamed')update({sessionUpdate:'tool_call',status:'pending',rawInput:{text:'PRIVATE_CANARY'}});
        if(scenario==='standard-new-wrapper')update({sessionUpdate:'tool_call',title:'vNext wrapper',rawInput:{details:'PRIVATE_CANARY'}});
        await verifyActions((await mcp(mounted,'tools/call',{name:'computer_inspect',arguments:{}})).result);
        update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fixture finished'}});
        reply({stopReason:'end_turn'});
        continue;
      }
      update({sessionUpdate:'tool_call',toolCallId:'opaque',title:'native wrapper',
        rawInput:{text:'PRIVATE_CANARY'},rawOutput:{text:'PRIVATE_CANARY'}});
      const name=verified?'computer_write_text':'computer_inspect';
      if(verified){
        const response=(await mcp(mounted,'tools/call',{name:'computer_inspect',arguments:{}})).result;
        actionToken=response.structuredContent.observation.controls[0].token;
      }
      send({id:71,method:'session/request_permission',params:{sessionId,
        toolCall:{toolCallId:'standard-private',title:'mcp__'+mounted.name+'__'+name,rawInput:verified?{token:actionToken,text:'TEST'}:{}},
        options:[{kind:'allow_once',optionId:'forward'},{kind:'reject_once',optionId:'reject'}]}});
    }else if(id===71){
      assert.equal(result.outcome.optionId,'forward');
      const read=verified?
        mcp(mounted,'tools/call',{name:'computer_write_text',arguments:{token:actionToken,text:'TEST'}}):
        mcp(mounted,'tools/call',{name:'computer_inspect',arguments:{}});
      if(late){
        void read.catch(()=>{});
        for(let attempt=0;attempt<500&&!existsSync(driftFile);attempt++)await new Promise(resolve=>setTimeout(resolve,10));
        assert.ok(existsSync(driftFile),'fixture never scheduled child attribution');
        update({sessionUpdate:'tool_call_update',toolCallId:verified?'standard-private':'unknown-private',_meta:{parentToolCallId:'late-parent'}});
        continue;
      }
      if(scenario==='standard-drift'||scenario==='standard-mode-drift'){
        void read.catch(()=>{});
        await new Promise(resolve=>setTimeout(resolve,200));
        update(scenario==='standard-drift'?{sessionUpdate:'current_model_update',currentModelId:'other-model'}:
          {sessionUpdate:'current_mode_update',currentModeId:'plan'});
        continue;
      }
      if(scenario==='standard-stop'){await read.catch(()=>{});continue;}
      const observed=(await read).result;
      if(scenario==='standard-timeout'){
        assert.equal(observed.structuredContent.summary.errorCode,'approval_required');
      }else await verifyActions(observed);
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fixture finished'}});
      send({id:promptId,result:{stopReason:'end_turn'}});
    }
    continue;
  }
  if(compatLog){
    appendFileSync(compatLog,method+'\n');
    if(method==='initialize'){
      assert.ok(argv.includes('ToolSearch,DeferExecuteTool'));
      assert.equal(process.env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS,'1');
      reply({protocolVersion:scenario==='bad-protocol'?2:1,agentInfo:{version:'2.191.3'},
        agentCapabilities:{loadSession:true,promptCapabilities:{image:true},mcpCapabilities:{http:true},multitaskSupport:scenario==='bad-isolation'}});
    }else if(method==='session/new'){
      const [server]=params.mcpServers;
      await mcp(server,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
      assert.deepEqual((await mcp(server,'tools/list',{})).result.tools.map(tool=>tool.name),['computer_write_text']);
      assert.ok((await mcp(server,'tools/call',{name:'computer_write_text'})).error);
      reply({sessionId,models:{currentModelId:'hy4std'},modes:{currentModeId:'default'},
        configOptions:scenario==='missing-isolation'?[]:scenario==='conflicting-isolation'?
          [{id:'multitask',currentValue:'False'},{id:'multitask',currentValue:'True'}]:[{id:'multitask',currentValue:'False'}]});
    }else assert.fail('Unexpected probe method: '+method);
    continue;
  }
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
    const expected=['allow','deny','model-switch'].includes(scenario)||driftFile?'approve':'reject';
    assert.equal(result.outcome.optionId,expected);
    if(driftFile){
      if(process.env.STARPORT_COMPUTER_ACP_NATIVE_READY)appendFileSync(process.env.STARPORT_COMPUTER_ACP_NATIVE_READY,'forwarded');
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
