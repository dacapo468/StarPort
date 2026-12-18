import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';

const argv=process.argv.slice(2);
if(argv.includes('--version')){console.log('1.5.28');process.exit(0);}
if(argv.includes('--help')){console.log('Start the Agent Client Protocol (ACP) stdio server');process.exit(0);}
const sessionId='agy-native-session',scenario=process.env.STARPORT_AGY_ACP_SCENARIO;
const computerModelCheck=scenario.startsWith('computer-model-');
const computerAllowAll=scenario==='computer-allow-all',computerMount=computerModelCheck||computerAllowAll;
const computerHttp={name:'starport_fixture_computer',type:'http',url:'http://127.0.0.1:7/mcp',headers:[]};
const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
const update=(sessionUpdate,fields={},id=sessionId)=>send({method:'session/update',params:{sessionId:id,update:{sessionUpdate,...fields}}});
const configs=[
  {id:'model',options:scenario==='model-tiers'||computerMount?['old','gemini-4-neon','gemini-4-carbon','gemini-4-neon-high-edition-high']:['old','new'],currentValue:'old'},
  {id:'thought_level',options:scenario==='model-tiers'||computerMount?['low','high','xhigh']:['low','high'],currentValue:'low'},
  {id:'mode',options:['default','auto','accept-edits','plan'],currentValue:scenario==='sandbox-off'?'auto':'default'}
].map(config=>({...config,options:config.options.map(value=>({value,name:value}))}));
let turn=0,requestId;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params,result}=JSON.parse(line);
  const reply=result=>send({id,result});
  if(method==='initialize'){
    assert.equal(argv[0],'acp');
    // Allow all tools is a launch flag; agy still reports its ordinary working mode.
    assert.equal(argv.includes('--dangerously-skip-permissions'),computerAllowAll);
    reply({protocolVersion:1,agentInfo:{version:'1.6.0'},agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}},
      mcpCapabilities:{http:scenario!=='no-http'},promptCapabilities:{image:true}}});
  }else if(method==='session/new'||method==='session/resume'||method==='session/load'){
    if(scenario==='load'&&method==='session/resume'){send({id,error:{code:-32601,message:'Method not found'}});continue;}
    if(method!=='session/new')assert.equal(params.sessionId,sessionId);
    assert.deepEqual(params.mcpServers,scenario==='no-http'||scenario==='continue'?[]:[
      {name:'starport',type:'http',url:'http://127.0.0.1:9/mcp',headers:[]},...computerMount?[computerHttp]:[]]);
    assert.equal(params._meta,undefined);
    update('usage_update',{used:3,size:100});
    update('usage_update',{used:99,size:100},'another-session');
    update('usage_update',{used:-1,size:100});
    reply({sessionId,configOptions:scenario==='no-mode'?configs.filter(config=>config.id!=='mode'):configs});
  }else if(method==='session/set_config_option'){
    const config=configs.find(entry=>entry.id===params.configId);
    assert.ok(config.options.some(entry=>entry.value===params.value));
    config.currentValue=params.value;
    if(scenario==='computer-model-'+config.id)configs[0].currentValue='gemini-4-carbon';
    reply({configOptions:configs});
    update('usage_update',{used:4,size:200});
    if(scenario==='computer-model-discovery'&&config.id==='mode')
      setTimeout(()=>update('config_option_update',{configOptions:[]}),200);
  }else if(method==='session/prompt'){
    if(scenario==='computer-model-drift'){
      update('current_model_update',{currentModelId:'gemini-4-carbon'});
      continue;
    }
    assert.ok(!computerModelCheck,'Mismatched authorization must not send a prompt');
    turn++;
    if(scenario==='sandbox-off'){
      assert.ok(!argv.includes('--sandbox'));
      assert.equal(configs.find(config=>config.id==='mode').currentValue,'default');
    }
    if(scenario==='continue'&&params.prompt[0].text==='hello'){reply({stopReason:'max_tokens'});continue;}
    if(scenario==='continue')assert.match(params.prompt[0].text,/接着做/);
    if(scenario==='deny'&&turn===1||scenario==='approve'){
      requestId=id;
      send({id:97,method:'session/request_permission',params:{sessionId,
        _meta:{antigravity:{autoReview:{reason:'native reason'}}},
        toolCall:{title:'Run harmless fixture',toolCallId:'tool-1'},
        options:[{kind:'allow_once',optionId:'allow'},{kind:'reject_once',optionId:'deny'}]}});
      continue;
    }
    if(scenario==='deny')assert.match(params.prompt[0].text,/无人值守/);
    if(scenario==='queue'&&turn===1)assert.equal(params.prompt[1].type,'image');
    if(scenario==='queue'&&turn===2)assert.equal(params.prompt[0].text,'next');
    if(scenario==='queue-silent'&&turn===2){
      assert.equal(params.prompt[0].text,'next');
      reply({stopReason:'end_turn'});
      continue;
    }
    update('agent_thought_chunk',{content:{type:'text',text:'thinking'}});
    const text=scenario==='model-tiers'?configs.slice(0,2).map(config=>config.currentValue).join(' / '):'turn '+turn;
    update('agent_message_chunk',{content:{type:'text',text}});
    reply({stopReason:'end_turn',usage:{inputTokens:80,outputTokens:1,cachedReadTokens:20}});
  }else if(id===97){
    assert.equal(result.outcome.optionId,scenario==='deny'?'deny':'allow');
    if(scenario==='approve')update('agent_message_chunk',{content:{type:'text',text:'approved'}});
    send({id:requestId,result:{stopReason:'end_turn'}});
  }
}
