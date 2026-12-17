import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PROVIDERS,validateOptions} from '../src/providers.mjs';
import {runClaude} from '../src/adapters/claude.mjs';
import {createHub} from '../src/server.mjs';

function nativeQuery(observe=()=>{},actualMode){
  return ({prompt,options})=>({close(){},async *[Symbol.asyncIterator](){
    observe(options);await prompt[Symbol.asyncIterator]().next();
    yield {type:'system',subtype:'init',session_id:'permission-session',model:'fixture',permissionMode:actualMode??options.permissionMode};
    yield {type:'result',subtype:'success',session_id:'permission-session',result:'Done'};
  }});
}
const base={runtime:{command:process.execPath,prefixArgs:[]},prompt:'test',cwd:process.cwd(),emit:()=>{},setControl:()=>{}};

test('Claude forwards the companion speed to native session settings',async()=>{
  for(const fastMode of [true,false]){
    let settings;
    await runClaude({...base,options:validateOptions('claude',{fastMode}),makeQuery:nativeQuery(options=>settings=options.settings)});
    assert.equal(settings.fastMode,fastMode);
  }
});

test('Claude exposes both native higher modes while preserving defaults and rejecting unknown modes',()=>{
  const field=PROVIDERS.claude.fields.find(f=>f.key==='permissionMode');
  for(const permissionMode of ['default','plan','dontAsk','acceptEdits','auto','bypassPermissions'])assert.equal(validateOptions('claude',{permissionMode}).permissionMode,permissionMode);
  assert.ok(field.choices.find(c=>c.value==='auto').description);
  assert.ok(field.choices.find(c=>c.value==='bypassPermissions').description);
  assert.equal(validateOptions('claude').permissionMode,'plan');
  assert.throws(()=>validateOptions('claude',{permissionMode:'allow-all'}),/选项无效/);
});

test('saved permissions reach a resumed native session and lowering permissions removes bypass capability',async t=>{
  const observed=[];
  const registry={resolve:()=>base.runtime,probe:async()=>({loggedIn:true}),record:()=>{},list:async()=>Object.values(PROVIDERS)};
  const hub=createHub({port:0,dataDir:mkdtempSync(join(tmpdir(),'starport-claude-permissions-')),registry,
    implementations:{claude:args=>runClaude({...args,makeQuery:nativeQuery(options=>observed.push(options))})}});
  const chat=hub.store.newChat({provider:'claude',workspace:process.cwd(),options:{claude:{model:'sonnet',permissionMode:'acceptEdits'}}});
  const other=hub.store.newChat({provider:'claude',workspace:process.cwd(),options:{claude:{model:'sonnet'}}});
  const partner=hub.workflows.createCompanion({name:'Speed test',avatar:'S',avatarImage:'speed.png',provider:'claude',model:'sonnet',options:{fastMode:true}});
  hub.store.setSetting('world.chatCompanions',{[chat.id]:partner.id});
  const port=await hub.listen();t.after(()=>hub.close());
  const url=`http://127.0.0.1:${port}/api/chats/${chat.id}`,headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};
  for(const permissionMode of ['bypassPermissions','auto','acceptEdits','default','plan','dontAsk']){
    const fastMode=observed.length===0;
    hub.workflows.updateCompanion(partner.id,{options:{permissionMode,fastMode}});
    const queued=hub.runner.resolveQueueTarget(chat.id,{provider:'claude',companion:{id:partner.id}});
    assert.equal(queued.options.fastMode,fastMode);
    const patch=await fetch(url,{method:'PATCH',headers,body:JSON.stringify({options:{permissionMode:'bypassPermissions'}})});
    assert.equal(patch.status,200);
    const saved=await(await fetch(url,{headers})).json();assert.equal(saved.chat.options.claude.permissionMode,'bypassPermissions');
    const start=await hub.runner.start(chat.id,'Check permissions');await hub.runner.active.get(chat.id).done;
    const message=hub.store.messages(chat.id).find(m=>m.id===start.assistant.id);
    assert.equal(message.status,'complete');
    assert.deepEqual(message.details.replyAuthor,{id:partner.id,name:partner.name,avatar:'S',avatarImage:'speed.png',gearName:partner.gears[0].name});
    const native=observed.at(-1);assert.equal(native.permissionMode,permissionMode);
    assert.equal(native.allowDangerouslySkipPermissions,permissionMode==='bypassPermissions');
    assert.equal(native.permissionPrompts,'host');assert.equal(typeof native.canUseTool,'function');
    assert.deepEqual(native.settingSources,['user','project','local']);
    assert.equal(native.settings.fastMode,fastMode);
    if(observed.length>1)assert.equal(native.resume,'permission-session');
  }
  assert.equal(validateOptions('claude',hub.store.chat(other.id).options.claude).permissionMode,'plan');
});

test('native fallback from a requested higher mode reports failure instead of silently running with another mode',async()=>{
  for(const permissionMode of ['auto','bypassPermissions']){
    const events=[];let closed=false;
    const makeQuery=args=>{const stream=nativeQuery(()=>{},'default')(args);stream.close=()=>closed=true;return stream;};
    await assert.rejects(()=>runClaude({...base,options:{permissionMode},makeQuery,emit:e=>events.push(e)}),/Claude Code 未启用/);
    assert.equal(closed,true);assert.ok(!events.some(e=>e.type==='delta'||e.type==='replace'||e.type==='tool'));
  }
});

test('higher modes retain native forced approval and user-question callbacks',async()=>{
  for(const permissionMode of ['auto','bypassPermissions'])for(const toolName of ['PowerShell','AskUserQuestion']){
    let request,control,decision;
    const input=toolName==='AskUserQuestion'?{questions:[{question:'Which theme?',options:[{label:'Sea'}]}]}:{command:'node --version'};
    const makeQuery=({prompt,options})=>({close(){},async *[Symbol.asyncIterator](){
      await prompt[Symbol.asyncIterator]().next();
      yield {type:'system',subtype:'init',session_id:'forced',permissionMode};
      decision=await options.canUseTool(toolName,input,{signal:new AbortController().signal,toolUseID:'forced-tool',decisionReason:'Explicit native ask rule'});
      yield {type:'result',subtype:'success',result:'Done'};
    }});
    const running=runClaude({...base,options:{permissionMode},makeQuery,setControl:value=>control=value,emit:event=>{if(event.type==='approval')request=event.request;}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(request.kind,toolName==='AskUserQuestion'?'question':'permission');
    assert.equal(request.params.reason,'Explicit native ask rule');
    await control.answer(request.id,{decision:'decline'});await running;
    assert.equal(decision.behavior,'deny');
  }
});

test('plan-mode collaboration lead can call and wait through the registered MCP tools only', async () => {
  const names = ['starport_companion_call', 'starport_companion_wait'];
  const definitions = names.map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }));
  const denied = [];
  let control;
  await runClaude({
    ...base, options: { permissionMode: 'plan' }, contextTools: { definitions }, requireCompanionTools: true,
    setControl: value => control = value,
    emit(event) {
      if (event.type !== 'approval') return;
      denied.push(event.request.params.toolName);
      void control.answer(event.request.id, { decision: 'decline' });
    },
    makeQuery: ({ prompt, options }) => ({ close() {}, async *[Symbol.asyncIterator]() {
      await prompt[Symbol.asyncIterator]().next();
      const check = tool => options.canUseTool(tool, {}, { signal: new AbortController().signal, toolUseID: tool });
      for (const name of names) assert.equal((await check('mcp__starport_context__' + name)).behavior, 'allow');
      for (const name of ['Bash', 'mcp__other__starport_companion_call', 'mcp__starport_context__starport_history_read'])
        assert.equal((await check(name)).behavior, 'deny');
      yield { type: 'result', subtype: 'success', result: 'Done' };
    } })
  });
  assert.deepEqual(denied, ['Bash', 'mcp__other__starport_companion_call', 'mcp__starport_context__starport_history_read']);
});
