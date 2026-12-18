import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {runClaude} from '../src/adapters/claude.mjs';
import {runAcp} from '../src/adapters/acp.mjs';
import {createHub} from '../src/server.mjs';
import {parseClaudeEvent} from '../src/adapters/claude-events.mjs';
import {convertClaudeMessages} from '../src/claude-history.mjs';
import {convertAntigravityTranscript} from '../src/antigravity-history.mjs';
import {recoverActivity} from '../src/activity-history.mjs';
import {computerSupport} from '../src/computer-use/capabilities.mjs';
import {computerApprovalTarget,computerToolIdentity,exactComputerToolIdentity} from '../src/redacted-mcp.mjs';
import {openTurnMcp} from '../src/turn-mcp.mjs';

const name='starport_redacted_computer_use_0123456789ab';
const toolName='mcp__'+name+'__computer_write_text';
const privateInput={token:'fixture',text:'PRIVATE_CANARY'};
const choices={application:'notepad',actions:{computer_write_text:'向空白正文写入文字'}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const acpFixture=fileURLToPath(new URL('./fixtures/computer-use-acp.mjs',import.meta.url));
const claudeModel='claude-opus-5-5';
const claudeProbeResult=uuid=>({type:'result',subtype:'success',user_message_uuid:uuid,num_turns:0,
  usage:{input_tokens:0,output_tokens:0,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

test('capabilities pin verified versions, ACP path, partner and effective permission mode',()=>{
  for(const provider of ['kimi','qoder','qodercn','deepseek','custom-acp-agent'])assert.equal(computerSupport({provider}).supported,false);
  assert.equal(computerSupport({provider:'codex',options:{permissionMode:'full-access'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337 (Claude Code)',options:{permissionMode:'acceptEdits'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337',options:{permissionMode:'auto'}}).supported,false);
  assert.match(computerSupport({provider:'claude',version:'2.1.338'}).reason,/Claude Code 为 2\.1\.338.*2\.1\.337/);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:false}).supported,false);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:true,options:{permissionMode:'allow-all'}}).supported,false);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:true,options:{permissionMode:'configured',mode:'auto'}}).supported,true);
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',options:{permissionMode:'plan',model:'hy4std'}}).supported,true);
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',options:{permissionMode:'bypassPermissions'}}).supported,false);
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',companionId:'default_deepseek',options:{model:'deepseek-v4.1-flash'}}).supported,false);
});

test('host MCP publishes an HTTP header without an environment entry and supports a compact agy name',async t=>{
  const signal=new AbortController();
  const server=await openTurnMcp('computer-use',{hostApproval:true,tools:[],approve(){},call(){throw Error('no execution');}},signal.signal);
  t.after(()=>signal.abort());
  assert.equal(server.env,undefined);
  assert.equal(server.envKey,undefined);
  const headers=Object.fromEntries(server.http.headers.map(({name,value})=>[name,value]));
  assert.match(headers.Authorization,/^Bearer [a-f0-9]{64}$/);
  assert.equal((await fetch(server.url,{method:'POST'})).status,403);
  const compact=await openTurnMcp('computer-use',{hostApproval:true,compactName:true,tools:[]},signal.signal);
  const qualified='mcp__'+compact.name+'__computer_write_text';
  assert.equal(qualified.length,64);
  assert.deepEqual(computerToolIdentity({name:qualified,args:privateInput}),{
    server:compact.name,name:'computer_write_text',input:privateInput,
  });
  assert.ok(computerToolIdentity({name:'foreign_'+qualified,args:privateInput}));
  assert.equal(exactComputerToolIdentity({name:'foreign_'+qualified,args:privateInput},'claude'),null);
  assert.equal(exactComputerToolIdentity({rawInput:{ServerName:compact.name,ToolName:'prefix_computer_write_text',Arguments:privateInput}},'antigravity'),null);
});

test('ACP discovery requires both authenticated RPCs and gates calls before confirmation',async t=>{
  const abort=new AbortController();t.after(()=>abort.abort());
  let executed=0;
  const endpoint=await openTurnMcp('computer-use',{hostApproval:true,requireAcpDiscovery:true,tools:[],call(){executed++;return {content:[]};}},abort.signal);
  const headers={...Object.fromEntries(endpoint.http.headers.map(h=>[h.name,h.value])),Accept:'application/json, text/event-stream','Content-Type':'application/json'};
  const rpc=async (method,params)=>await (await fetch(endpoint.url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json();
  const checking=endpoint.confirmAcpMount();
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
  assert.equal((await rpc('tools/call',{name:'fixture'})).error.code,-32000);
  assert.equal(executed,0);
  await rpc('tools/list',{});
  assert.equal(await checking,true);
  await rpc('tools/call',{name:'fixture'});
  assert.equal(executed,1);
});

test('driver readiness precedes endpoint delivery and stop revokes it during startup',async()=>{
  const abort=new AbortController();
  let begin,finish,closed=false;
  const waiting=new Promise(resolve=>begin=resolve);
  const startup=new Promise(resolve=>finish=resolve);
  const opening=openTurnMcp('computer-use',{hostApproval:true,tools:[],ready(){begin();return startup;},close(){closed=true;}},abort.signal);
  const settled=assert.rejects(opening,/已撤销/);
  await waiting;
  abort.abort();
  assert.equal(closed,true);
  finish();
  await settled;
});

test('Claude releases prompt only after control mount, retains SDK servers, denies subagent and old tools',async()=>{
  const events=[],decisions=[],approvals=[];
  const token='PrivateFixtureTokenNotForArgv';
  const fixture={name,approval:choices,http:{url:'http://127.0.0.1:7/mcp',name,headers:[{name:'Authorization',value:'Bearer '+token}]},
    approve(action,input){approvals.push({action,input});return ()=>{};}};
  let control,receiveMount;
  const mount=new Promise(resolve=>receiveMount=resolve);
  let blocked=true,promptConsumed=false;
  const run=runClaude({turnMcp:fixture,runtime:{command:process.execPath,prefixArgs:[]},options:{permissionMode:'default'},authorizedModel:claudeModel,
    contextTools:{definitions:[]},prompt:'synthetic',cwd:process.cwd(),emit:event=>events.push(event),setControl:value=>control=value,
    makeQuery({prompt,options}){
      assert.equal(options.mcpServers[name],undefined);
      assert.doesNotMatch(JSON.stringify(options.env),new RegExp(token));
      assert.ok(options.disallowedTools.includes('Agent'));
      assert.ok(!options.disallowedTools.includes('Bash'));
      const input=prompt[Symbol.asyncIterator]();
      const queued=input.next().then(value=>{promptConsumed=true;return value;});
      return {close(){},async setMcpServers(all){
        assert.ok(all.starport_context&&all.starport_thinking);
        assert.equal(all[name].headers.Authorization,'Bearer '+token);
        await mount;blocked=false;return {added:[name],errors:{}};
      },async mcpServerStatus(){return [{name,status:'connected'}];},async *[Symbol.asyncIterator](){
        const probe=(await queued).value;
        assert.equal(blocked,false);assert.notEqual(probe.message.content,'synthetic');
        assert.equal((await options.hooks.UserPromptSubmit[0].hooks[0]({prompt:probe.message.content})).decision,'block');
        yield {type:'system',subtype:'init',model:claudeModel,permissionMode:'default',user_message_uuids:[probe.uuid]};
        yield claudeProbeResult(probe.uuid);
        const first=(await input.next()).value;
        assert.equal(first.message.content,'synthetic');
        assert.deepEqual(await options.hooks.UserPromptSubmit[0].hooks[0]({prompt:first.message.content}),{});
        const opts={signal:new AbortController().signal,toolUseID:'fixture-call'};
        decisions.push(await options.canUseTool(toolName,privateInput,opts));
        yield {...first,isReplay:true};
        decisions.push(await options.canUseTool(toolName,privateInput,{...opts,agentID:'child'}));
        decisions.push(await options.canUseTool(toolName.replace('0123456789ab','87654321abcd'),privateInput,opts));
        decisions.push(await options.canUseTool(toolName,privateInput,opts));
        yield {type:'result',subtype:'success',result:'done'};
      }};
    }});
  await tick();assert.equal(promptConsumed,false);receiveMount();await tick();
  const request=events.find(row=>row.type==='approval')?.request;
  assert.deepEqual(request.params,{toolName:'向空白正文写入文字',application:'notepad',defaultToNo:true});
  assert.equal(approvals.length,0);
  await control.answer(request.id,{decision:'accept'});await run;
  assert.deepEqual(decisions.map(row=>row.behavior),['deny','deny','deny','allow']);
  assert.deepEqual(approvals,[{action:'computer_write_text',input:privateInput}]);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
});

for(const scenario of ['different-init','missing-init','unrelated-init','unblocked-probe','second-init','drift'])test(`Claude revokes computer access on ${scenario}`,{timeout:10000},async()=>{
  const events=[],closures=[];
  const afterProbe=['second-init','drift'].includes(scenario);
  let actualInput,postProbe;
  await assert.rejects(runClaude({runtime:{command:process.execPath,prefixArgs:[]},options:{permissionMode:'default'},
    authorizedModel:claudeModel,turnMcp:{name,approval:choices,http:{url:'http://127.0.0.1:7/mcp',name,headers:[]},
      close(reason){closures.push(reason);},approve(){assert.fail('No approval expected');}},
    prompt:'private user prompt',cwd:process.cwd(),emit:event=>events.push(event),setControl(){},
    makeQuery({prompt,options}){
      const input=prompt[Symbol.asyncIterator]();
      return {close(){},async setMcpServers(){return {added:[name],errors:{}};},
        async mcpServerStatus(){return [{name,status:'connected'}];},async *[Symbol.asyncIterator](){
          const probe=(await input.next()).value;
          if(scenario!=='unblocked-probe')await options.hooks.UserPromptSubmit[0].hooks[0]({prompt:probe.message.content});
          postProbe=input.next();
          const init={type:'system',subtype:'init',model:claudeModel,permissionMode:'default'};
          if(scenario!=='missing-init')yield {...init,model:scenario==='different-init'?'claude-sonnet':claudeModel,
            user_message_uuids:[scenario==='unrelated-init'?'other-turn':probe.uuid]};
          yield claudeProbeResult(probe.uuid);
          if(!afterProbe)return;
          actualInput=(await postProbe).value.message.content;
          if(scenario==='second-init')yield {...init,model:'claude-sonnet'};
          else yield {type:'stream_event',event:{type:'message_start',message:{model:'claude-sonnet'}}};
        }};
    }
  }),error=>error.code==='computer_authorization_changed'&&error.beforeLaunch===!afterProbe);
  assert.deepEqual(closures,['revoke']);
  assert.equal(actualInput,afterProbe?'private user prompt':undefined);
  if(!afterProbe)assert.equal((await postProbe).done,true);
  assert.doesNotMatch(JSON.stringify(events),/private user prompt|claude-sonnet/);
});

test('redacts partial Claude input and historical Claude, agy and deferred ACP fields',()=>{
  const state={computerTurn:true},historyDate='2026-12-18T03:00:00.000Z';
  const tool={type:'tool_use',name:toolName,id:'write-call',input:privateInput};
  const completion={type:'user',message:{content:[{type:'tool_result',tool_use_id:tool.id,content:[
    {type:'text',text:'PRIVATE_CANARY'},{type:'image',source:{type:'base64',data:'PRIVATE_CANARY'}}]}]}};
  const parsed=[
    ...parseClaudeEvent({type:'stream_event',event:{type:'content_block_start',index:0,content_block:tool}},state),
    ...parseClaudeEvent({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'PRIVATE_CANARY'}}},state),
    ...parseClaudeEvent(completion,state),
    ...parseClaudeEvent({type:'result',subtype:'success',permission_denials:[{tool_name:toolName,tool_use_id:tool.id,tool_input:privateInput}]},state),
    ...parseClaudeEvent({type:'result',subtype:'error_during_execution',is_error:true,errors:['PRIVATE_CANARY']},state),
    ...parseClaudeEvent({type:'system',subtype:'task_started',task_id:'task',description:'PRIVATE_CANARY'},state),
  ];
  const claude=convertClaudeMessages([{type:'assistant',message:{content:[tool]}},completion],historyDate);
  const agy=convertAntigravityTranscript([
    {type:'PLANNER_RESPONSE',step_index:1,tool_calls:[{name:'mcp_tool',args:{ServerName:name,ToolName:'computer_write_text',Arguments:privateInput}}]},
    {type:'GENERIC',step_index:2,status:'SUCCEEDED',content:'PRIVATE_CANARY'},
    {type:'PLANNER_RESPONSE',step_index:3,tool_calls:[{name:'read_file',args:JSON.stringify({Path:'/C:/TestProfiles/fixture/.gemini/antigravity-cli/brain/00000000-0000-0000-0000-000000000001/.system_generated/steps/2/output.txt'})}]},
    {type:'GENERIC',step_index:4,status:'SUCCEEDED',content:'PRIVATE_CANARY'}
  ]);
  for(const value of [parsed,claude,agy])assert.doesNotMatch(JSON.stringify(value),/PRIVATE_CANARY/);
  const spill={id:'spill',type:'tool',name:'File /C:/TestProfiles/fixture/.gemini/antigravity-cli/brain/00000000-0000-0000-0000-000000000001/.system_generated/steps/2/output.txt',output:'PRIVATE_CANARY'};
  const recovered=recoverActivity({status:'complete',details:{tools:[{id:spill.id}]}},{messages:[{role:'assistant',details:{activity:[spill]}}]});
  assert.ok(recovered?.length);
  assert.doesNotMatch(JSON.stringify(recovered),/PRIVATE_CANARY|output\.txt/);
  for(const value of [parsed,claude,agy])assert.match(JSON.stringify(value),/computer_write_text/);
  const wrapped=computerToolIdentity({rawInput:{toolName,params:privateInput},_meta:{'codebuddy.ai/toolName':'DeferExecuteTool'}});
  assert.deepEqual(wrapped,{server:name,name:'computer_write_text',input:privateInput});
  assert.equal(computerApprovalTarget(wrapped,{name,approve(){},approval:choices},true),null);
  assert.equal(computerApprovalTarget(wrapped,null),null);
});

test('ACP handles wrapped approval, rejection, child calls and an unmounted old tool across load',async()=>{
  for(const scenario of ['allow','deny','child','child-envelope','stale','prefixed','model-switch','model-wrong','model-error','model-mismatch','model-unknown','undiscovered']){
    const events=[],prompts=[],issued=[];
    const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{STARPORT_COMPUTER_ACP_CASE:scenario}};
    const fixture={name,approval:choices,http:{url:'http://127.0.0.1:7/mcp',name,headers:[{name:'Authorization',value:'fixture-header-private'}]},
      confirmAcpMount:async()=>scenario!=='undiscovered',approve(action,input){issued.push({action,input});return ()=>{};}};
    let control;
    const decisions=[];
    const result=runAcp({runtime,provider:'codebuddy',options:{model:'hy4std',permissionMode:'default'},authorizedModel:'hy4std',session:'fixture-session',prompt:'synthetic',cwd:process.cwd(),
      turnMcp:scenario==='stale'?undefined:fixture,setControl:value=>control=value,emit:event=>{
        events.push(event);
        if(event.type==='approval'){
          prompts.push(event.request);
          decisions.push(control.answer(event.request.id,{decision:scenario==='allow'?'accept':'decline'}));
        }
      }});
    if(['model-wrong','model-error','model-mismatch','model-unknown','undiscovered'].includes(scenario)){
      await assert.rejects(result,error=>error.code==='computer_authorization_changed'&&!error.message.includes('PRIVATE_CANARY'));
      assert.deepEqual(prompts,[]);
      assert.deepEqual(issued,[]);
      continue;
    }
    await result;
    await Promise.all(decisions);
    assert.equal(prompts.length,['allow','deny','model-switch'].includes(scenario)?1:0);
    assert.deepEqual(issued,scenario==='allow'?[{action:'computer_write_text',input:privateInput}]:[]);
    if(prompts.length)assert.deepEqual(JSON.parse(JSON.stringify(prompts[0].params)),{toolName:'向空白正文写入文字',application:'notepad',defaultToNo:true});
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
    assert.equal(events.find(event=>event.item?.kind==='thinking')?.delta,scenario==='stale'?'ordinary thought':undefined);
    assert.equal(events.find(row=>row.type==='final-answer')?.text,
      scenario==='allow'?'approve':scenario==='stale'?'ordinary checkpointreject':'reject');
  }
});

test('an isolated Claude iterator error omits raw native text',async()=>{
  const events=[];
  await assert.rejects(runClaude({runtime:{command:process.execPath,prefixArgs:[]},options:{permissionMode:'default'},
    turnMcp:{name,approval:choices,http:{url:'http://127.0.0.1:7/mcp',name,headers:[]},approve(){}},
    prompt:'synthetic',cwd:process.cwd(),emit:event=>events.push(event),setControl(){},
    makeQuery(){return {close(){},async setMcpServers(){return {added:[name],errors:{}};},
      async mcpServerStatus(){return [{name,status:'connected'}];},async *[Symbol.asyncIterator](){
        throw new Error('native PRIVATE_CANARY');
      }};}
  }),error=>/Claude/.test(error.message)&&!/PRIVATE_CANARY/.test(error.message));
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
});

test('delayed old CodeBuddy tool fragments stay off every SSE frame and intermediate SQLite rows',{timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-codebuddy-fragments-'));
  const sampled=join(root,'checkpoint-sampled');
  const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{
    STARPORT_COMPUTER_ACP_CASE:'stale',STARPORT_COMPUTER_ACP_SAMPLED:sampled,
  }};
  const registry={probe:async()=>({installed:true,loggedIn:true}),models:async()=>({models:[]}),resolve:()=>runtime,record(){}};
  const hub=createHub({port:0,dataDir:root,registry,implementations:{codebuddy:args=>runAcp({...args,
    session:'fixture-session',options:{model:'hy4std',permissionMode:'default'},contextMcp:null})}});
  const stream=new AbortController();
  t.after(async()=>{stream.abort();await hub.close();await rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+await hub.listen();
  const headers={'X-Hub-Token':hub.token,Origin:origin};
  const response=await fetch(origin+'/api/events',{headers,signal:stream.signal});
  assert.equal(response.status,200);
  let mark,interimSeen;
  const interim=new Promise(resolve=>mark=resolve),frames=[];
  const observed=(async()=>{
    const decoder=new TextDecoder();
    let pending='';
    for await(const bytes of response.body){
      pending+=decoder.decode(bytes,{stream:true});
      const complete=pending.split(/\r?\n\r?\n/);pending=complete.pop();
      for(const frame of complete){
        frames.push(frame);
        if(frame.includes('ordinary checkpoint'))mark();
        if(frame.includes('ordinary checkpointreject')&&frame.includes('"status":"complete"'))return;
      }
    }
  })();
  const chat=hub.store.newChat({provider:'codebuddy',workspace:root,options:{codebuddy:{model:'hy4std'}}});
  await hub.runner.start(chat.id,'stale transport');
  const done=hub.runner.active.get(chat.id).done;
  await Promise.race([interim,done.then(()=>{throw new Error('No intermediate SSE checkpoint');})]);
  const rows=()=>hub.store.db.prepare('SELECT content,details,status FROM messages WHERE chat_id=?').all(chat.id);
  // SSE can arrive almost a second before the batched SQLite save. Keep the
  // fixture at the partial tool name until we have checked the running row.
  for(let attempt=0;attempt<125&&!interimSeen;attempt++){
    const interimRows=rows();
    assert.doesNotMatch(JSON.stringify(interimRows),/PRIVATE_CANARY|mcp__starport_/);
    if(interimRows.some(row=>row.content.includes('ordinary checkpoint')&&row.status==='running'))interimSeen=true;
    if(!interimSeen)await delay(40);
  }
  await writeFile(sampled,'ok');
  assert.ok(interimSeen,'intermediate run data was sampled from disk');
  await done;
  await observed;
  const backup=await (await fetch(origin+'/api/export',{headers})).text();
  assert.ok(frames.some(frame=>frame.includes('ordinary checkpoint')));
  for(const medium of [...frames,JSON.stringify(rows()),backup])assert.doesNotMatch(medium,/PRIVATE_CANARY|mcp__starport_/);
});
