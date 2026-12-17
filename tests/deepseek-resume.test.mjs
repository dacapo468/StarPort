import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {resolveDeepseekSelection,runDeepseek} from '../src/adapters/deepseek.mjs';
import {ContextPacks} from '../src/context-pack.mjs';
import {sessionFingerprint} from '../src/context.mjs';
import {Runner} from '../src/runner.mjs';
import {Workflows} from '../src/workflows.mjs';
import {Store} from '../src/storage.mjs';

// Run a separate stdio server for each turn, like the installed SDK.
const rpcFixture=`
import {createInterface} from 'node:readline';
import {appendFileSync,readFileSync} from 'node:fs';
const {DSH_TEST_LOG,DSH_TEST_MODE}=process.env;
const mode=readFileSync(DSH_TEST_MODE,'utf8');
const send=body=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...body})+'\\n');
const event=(sessionId,type,data)=>send({method:'session.event',params:{sessionId,event:{type,data}}});
const idle=sessionId=>send({method:'session.status',params:{sessionId,status:'idle'}});
let resumed;
createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line),{id,method,params}=request;
  appendFileSync(DSH_TEST_LOG,line+'\\n');
  const result=value=>send({id,result:value});
  const fail=(code,message)=>send({id,error:{code,message}});
  const {sessionId}=params;
  if(method==='initialize'){
    if(mode==='init-auth')return fail(-32603,'Authentication failed');
    return result({serverInfo:{name:'fake-dsh'}});
  }
  if(method==='session/resume'){
    if(mode==='old-code')return fail(-32601,'Unsupported');
    if(mode==='old-message')return fail(-32603,'method not found: session/resume');
    if(mode==='missing')return fail(-32603,'session "'+sessionId+'" not found');
    if(mode==='corrupt')return fail(-32603,'session "'+sessionId+'": stored log is corrupt: Error: corrupt session log: header line is not valid JSON (raw log: test.jsonl.zstd)');
    if(mode==='resume-network')return fail(-32603,'Network error: gateway not found');
    if(mode==='resume-cancel')return;
    resumed=sessionId;
    event(sessionId,'tool/result',{message:{toolCallId:'old-tool',content:[{type:'text',text:'repaired output'}]}});
    event(sessionId,'assistant/message',{message:{content:[{type:'text',text:'repaired old answer'}]}});
    event(sessionId,'turn/end',{turn:6,reason:{kind:'aborted'}});
    idle(sessionId);
    return result({});
  }
  if(method==='session/prompt'){
    if(resumed&&resumed!==sessionId)throw new Error('Unexpected session ID after resume');
    if(mode==='prompt-error')return fail(-32601,'method not found');
    const turn=resumed?7:1;
    send({method:'session.status',params:{sessionId,status:'running'}});
    event(sessionId,'turn/start',{turn});
    event(sessionId,'step/start',{turn,step:1});
    result({messageId:'receipt'});
    event(sessionId,'assistant/message',{turn,step:1,usage:{inputTokens:22},message:{content:[{type:'text',text:'Reply in turn '+turn}]}});
    if(mode==='active-cancel')return;
    event(sessionId,'step/end',{turn,step:1});
    event(sessionId,'turn/end',{turn,reason:mode==='execution-error'?{kind:'error',error:{message:'session "'+sessionId+'" not found'}}:{kind:'completed'}});
    return idle(sessionId);
  }
  if(method==='shutdown')result({});
});
`;

function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),'starport-dsh-resume-'));
  const log=join(cwd,'rpc.jsonl'),modeFile=join(cwd,'mode'),script=join(cwd,'fake-dsh.mjs');
  writeFileSync(log,'');
  writeFileSync(modeFile,'success');
  writeFileSync(script,rpcFixture);
  const runtime={command:process.execPath,prefixArgs:[script],env:{DSH_TEST_LOG:log,DSH_TEST_MODE:modeFile}};
  const store=new Store(':memory:');
  const registry={resolve:()=>runtime,probe:async()=>({}),
    models:async()=>({effort:{choices:[{value:'high'},{value:'max'}]}}),record(){}};
  const runner=new Runner(store,registry,()=>{});
  runner.contextPack=new ContextPacks({store});
  store.instructions.update(null,{revision:0,content:'Full instructions marker'});
  const selection={provider:'fixture',model:'fixture-base',effort:'high'};
  const chat=store.newChat({provider:'deepseek',workspace:cwd,options:{deepseek:selection}});
  const read=()=>readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const send=async(text,mode='success')=>{
    writeFileSync(modeFile,mode);
    await runner.start(chat.id,text);
    await runner.active.get(chat.id)?.done;
    return store.lastAssistant(chat.id);
  };
  t.after(async()=>{await runner.close();store.close();rmSync(cwd,{recursive:true,force:true});});
  return {cwd,runtime,store,runner,chat,selection,read,send,modeFile};
}
const methods=requests=>requests.map(row=>row.method);
const prompt=requests=>requests.find(row=>row.method==='session/prompt').params;

test('same-model DeepSeek gears keep the chosen service in the SDK, author and recent gear',async t=>{
  const f=fixture(t);
  const workflows=new Workflows({store:f.store,runner:f.runner,registry:f.runner.registry,dataDir:f.cwd});
  const room=f.store.group('Service choices');
  const gears=['primary','alternative'].map(id=>({id,name:'Harness '+id,provider:'deepseek',
    model:f.selection.model,effort:f.selection.effort,service:id}));
  const companion=workflows.createCompanion({name:'DeepSeek',provider:'deepseek',gearVersion:2,gears});
  workflows.addMember(room.id,companion.id);
  for(const gear of gears){
    workflows.setMemberConfig(room.id,companion.id,{gearId:gear.id});
    f.store.updateChat(f.chat.id,{group_id:room.id,options:{deepseek:{...f.selection,provider:gear.service}}});
    const offset=f.read().length;
    const run=await f.runner.start(f.chat.id,'Selected '+gear.name,[],{companionId:companion.id,gearId:gear.id});
    await run.done;
    const reply=f.store.lastAssistant(f.chat.id);
    assert.equal(reply.status,'complete');
    const initialize=f.read().slice(offset).find(row=>row.method==='initialize');
    assert.deepEqual(initialize.params,{cwd:f.cwd,provider:gear.service,model:gear.model,reasoningEffort:gear.effort});
    assert.equal(reply.details.replyAuthor.gearName,gear.name);
    assert.equal(workflows.lastDirectGearIds().default[companion.id],gear.id);
  }
  await workflows.close();
});

test('DeepSeek persists the new ID, then resumes before sending only the next turn with its chosen route',async t=>{
  const f=fixture(t);
  const first=await f.send('Original question marker');
  const id=f.store.session(f.chat.id,'deepseek').native_id;
  assert.match(id,/^hub-[0-9a-f-]{36}$/);
  assert.equal(first.details.sessionId,id);
  assert.equal(first.status,'complete');
  assert.deepEqual(methods(f.read()),['initialize','session/prompt','shutdown']);

  const selections=[{...f.selection,model:'fixture-other'},
    {...f.selection,model:'fixture-other',effort:'max'},
    {...f.selection,model:'fixture-other',effort:'max',provider:'fixture-alt'}];
  for(const [index,selection] of selections.entries()){
    f.store.updateChat(f.chat.id,{options:{deepseek:selection}});
    const offset=f.read().length,latest='Follow-up marker '+index;
    const reply=await f.send(latest),requests=f.read().slice(offset);
    assert.deepEqual(methods(requests),['initialize','session/resume','session/prompt','shutdown']);
    assert.deepEqual(requests[0].params,{cwd:f.cwd,provider:selection.provider,model:selection.model,reasoningEffort:selection.effort});
    assert.deepEqual(requests[1].params,{sessionId:id});
    assert.equal(prompt(requests).sessionId,id);
    assert.match(prompt(requests).contentBlocks[0].text,new RegExp(latest));
    assert.doesNotMatch(prompt(requests).contentBlocks[0].text,/Original question marker|Full instructions marker|Reply in turn/);
    assert.equal(f.store.session(f.chat.id,'deepseek').native_id,id);
    assert.equal(f.store.session(f.chat.id,'deepseek').cursor,reply.id);
    assert.equal(reply.status,'complete');
    assert.equal(reply.content.trim(),'Reply in turn 7');
    assert.equal(reply.details.finalAnswer,'Reply in turn 7');
    const tools=f.store.messages(f.chat.id,{trace:true}).at(-1).details.tools;
    assert.deepEqual(tools.map(tool=>tool.id),['step-7-1']);
  }
});

test('DeepSeek sends a known model default explicitly so resume can reset the effort',()=>{
  const options={provider:'fixture',model:'fixture-base',effort:''};
  const models=[{provider:'fixture',id:'fixture-base',effort:{defaultLevel:'high'}}];
  assert.equal(resolveDeepseekSelection(options,models).reasoningEffort,'high');
  assert.equal(resolveDeepseekSelection({...options,effort:'max'},models).reasoningEffort,'max');
  assert.equal(resolveDeepseekSelection({...options,provider:'other'},models).reasoningEffort,undefined);
});

test('DeepSeek reuses the cached effort and context of the selected channel on send and resume',async t=>{
  const f=fixture(t);
  const rows=[
    {id:f.selection.model,provider:'fixture',contextWindow:101000,effort:{defaultLevel:'high'}},
    {id:f.selection.model,provider:'fixture-alt',contextWindow:202000,effort:{defaultLevel:'off'}}
  ];
  let reads=0;
  f.runner.registry.knownModels=(id,runtime,cwd)=>{
    assert.equal(id,'deepseek');
    assert.equal(runtime,f.runtime);
    assert.equal(cwd,f.cwd);
    reads++;
    return {models:rows};
  };
  f.runner.registry.models=async()=>assert.fail('A cached default needs no full catalog reload');
  for(const row of rows){
    f.store.updateChat(f.chat.id,{options:{deepseek:{provider:row.provider,model:row.id}}});
    const offset=f.read().length;
    const reply=await f.send('Cached model capabilities');
    assert.equal(reply.status,'complete');
    assert.equal(reply.details.context.windowTokens,row.contextWindow);
    assert.deepEqual(f.read()[offset].params,{cwd:f.cwd,provider:row.provider,model:row.id,reasoningEffort:row.effort.defaultLevel});
  }
  assert.equal(reads,2);
});

test('DeepSeek asks for the missing selection before launching the SDK',async t=>{
  const f=fixture(t);
  const run=options=>runDeepseek({runtime:f.runtime,cwd:f.cwd,options,prompt:'Fixture',emit(){},setControl(){}});
  await assert.rejects(run({model:'fixture-base'}),/选择服务渠道/);
  await assert.rejects(run({provider:'fixture'}),/选择模型/);
  assert.deepEqual(f.read(),[]);
});

for(const mode of ['old-code','old-message','missing','corrupt'])test('DeepSeek rebuilds the complete handoff after '+mode,async t=>{
  const f=fixture(t);
  const first=await f.send('Original question marker');
  const offset=f.read().length;
  const second=await f.send('Follow-up marker',mode),requests=f.read().slice(offset);
  assert.deepEqual(methods(requests),['initialize','session/resume','session/prompt','shutdown']);
  assert.deepEqual(requests[1].params,{sessionId:first.details.sessionId});
  const {sessionId,contentBlocks}=prompt(requests);
  assert.notEqual(sessionId,first.details.sessionId);
  assert.match(contentBlocks[0].text,/Original question marker[\s\S]*Reply in turn 1/);
  assert.match(contentBlocks[0].text,/Full instructions marker/);
  assert.match(contentBlocks[0].text,/Follow-up marker/);
  assert.equal(second.status,'complete');
  assert.ok(second.details.contextPack);
  assert.equal(f.store.session(f.chat.id,'deepseek').native_id,sessionId);
  assert.equal(f.store.messages(f.chat.id).length,4);
});

for(const [mode,expected] of [
  ['init-auth',['initialize']],['resume-network',['initialize','session/resume']],
  ['prompt-error',['initialize','session/resume','session/prompt']],
  ['execution-error',['initialize','session/resume','session/prompt']]
])test('DeepSeek clears the ID without retrying after '+mode,async t=>{
  const f=fixture(t);
  await f.send('Original question marker');
  const offset=f.read().length;
  const reply=await f.send('Follow-up marker',mode);
  assert.deepEqual(methods(f.read().slice(offset)),expected);
  assert.equal(reply.status,'error');
  assert.equal(f.store.session(f.chat.id,'deepseek'),undefined);
});

for(const [mode,last] of [['resume-cancel','session/resume'],['active-cancel','session/prompt']])test('DeepSeek clears the ID when stopped during '+last,async t=>{
  const f=fixture(t);
  await f.send('Original question marker');
  const offset=f.read().length;
  writeFileSync(f.modeFile,mode);
  await f.runner.start(f.chat.id,'Follow-up marker');
  const done=f.runner.active.get(f.chat.id).done;
  for(let i=0;i<200&&f.read().at(-1).method!==last;i++)await delay(10);
  assert.equal(f.read().at(-1).method,last);
  await f.runner.stop(f.chat.id);
  await done;
  assert.deepEqual(methods(f.read().slice(offset)),last==='session/resume'?['initialize',last]:['initialize','session/resume',last]);
  assert.equal(f.store.lastAssistant(f.chat.id).status,'interrupted');
  assert.equal(f.store.session(f.chat.id,'deepseek'),undefined);
});

test('DeepSeek starts with a complete handoff after upgrading an old per-turn session',async t=>{
  const f=fixture(t);
  const old=f.store.message(f.chat.id,'assistant','deepseek','Previous legacy answer');
  f.store.saveSession(f.chat.id,'deepseek','hub-old',old.id,sessionFingerprint(f.runtime,f.chat,f.selection));
  await f.send('Follow-up marker');
  assert.deepEqual(methods(f.read()),['initialize','session/prompt','shutdown']);
  assert.match(prompt(f.read()).contentBlocks[0].text,/Previous legacy answer/);
});

test('A one-off DeepSeek desk keeps its ID out of the session bindings',async t=>{
  const f=fixture(t);
  await f.send('Main question');
  const main=f.store.session(f.chat.id,'deepseek');
  const desk=f.store.newChat({provider:'deepseek',workspace:f.cwd,options:{deepseek:f.selection,desk:{parentChatId:f.chat.id}}});
  const offset=f.read().length;
  await f.runner.start(desk.id,'Desk question',[],{desk:true,disableContextTools:true});
  await f.runner.active.get(desk.id)?.done;
  assert.deepEqual(methods(f.read().slice(offset)),['initialize','session/prompt','shutdown']);
  assert.equal(f.store.lastAssistant(desk.id).status,'complete');
  assert.equal(f.store.session(desk.id,'deepseek'),undefined);
  assert.deepEqual(f.store.session(f.chat.id,'deepseek'),main);
});
