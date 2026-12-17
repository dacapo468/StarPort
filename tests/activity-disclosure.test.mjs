import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {parseClaudeEvent} from '../src/adapters/claude-events.mjs';
import {parseCodexActivity} from '../src/adapters/codex-events.mjs';
import {parseAntigravityEvent} from '../src/adapters/antigravity-events.mjs';
import {parseDeepseekEvent} from '../src/adapters/deepseek.mjs';
import {mergeActivity} from '../src/activity.mjs';
import {Store} from '../src/storage.mjs';
import {Runner} from '../src/runner.mjs';
import {runCodex} from '../src/adapters/codex.mjs';

const source=readFileSync(new URL('../public/activity-model.js',import.meta.url),'utf8');
function load(saved=new Map()){
  const sandbox={localStorage:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)}};
  runInNewContext(source,sandbox);return sandbox.StarportActivityModel;
}
const model=load(),message=(activity,fields={})=>({id:'message',status:'complete',content:'',details:{activity},...fields});

test('display preference persists independently of provider and rejects unknown levels',()=>{
  const saved=new Map(),first=load(saved);assert.equal(first.level,'overview');first.setLevel('hidden');
  const next=load(saved);assert.equal(next.level,'hidden');next.setLevel('invented');assert.equal(next.level,'hidden');next.setLevel('full');assert.equal(load(saved).level,'full');
});
test('terminal transition folds a manually opened running workflow exactly once, including stop/failure',()=>{
  for(const outcome of ['complete','error','interrupted']){
    const views=new model.DisclosureState();assert.equal(views.root('m','running'),true);views.set('m',true);
    assert.equal(views.root('m',outcome),false);views.set('m',true);assert.equal(views.root('m',outcome),true);
    assert.equal(views.root('other',outcome),false);
  }
});
test('saved authoritative final answer keeps all blocks while earlier commentary remains in the workflow',()=>{
  const final='First paragraph\n\nSecond paragraph\n\n$$E=mc^2$$';
  const msg=message([{id:'intro',kind:'text',text:'Checking'},{id:'a',kind:'text',text:'First paragraph'},{id:'b',kind:'text',text:'Second paragraph'}],{content:'Checking'+final,details:{finalAnswer:final,activity:[{id:'intro',kind:'text',text:'Checking'}]}});
  assert.equal(model.answer(msg).text,final);assert.equal(model.entries(msg)[0].record.text,'Checking');
  assert.equal(msg.content,'Checking'+final,'display does not rewrite the saved message');
});
test('Codex goal history displays only the last turn final answer and retains previous answers as activity',()=>{
  const msg=message([{id:'f1',kind:'text',text:'First result',phase:'final_answer',turnId:'1'},{id:'t',kind:'tool',name:'Continue'},{id:'f2a',kind:'text',text:'Final A',phase:'final_answer',turnId:'2'},{id:'f2b',kind:'text',text:'Final B',phase:'final_answer',turnId:'2'}]);
  assert.equal(model.answer(msg).text,'Final A\n\nFinal B');assert.ok(model.entries(msg).some(entry=>entry.record?.id==='f1'));
});
test('legacy accumulated messages separate final text after the last root step, keeping scoped replies out',()=>{
  const msg=message([{id:'s1',kind:'step'},{id:'intro',kind:'text',text:'Later'},{id:'child',kind:'text',text:'Child reply',scope:'child'},{id:'s2',kind:'step'},{id:'final',kind:'text',text:'Final'}],{content:'Later\n\nFinal\n\n'});
  msg.details.subagents=[{id:'child',status:'complete'}];
  assert.equal(model.answer(msg).text,'Final');assert.equal(model.entries(msg).find(entry=>entry.type==='agent').agent.records[0].text,'Child reply');
});
test('Claude companion tool scopes stay in the process on live events and saved replies',()=>{
  const state={},activity=[],subagents=[];
  for(const verb of ['call','wait']){
    const id='tool-'+verb,name='mcp__starport_context__starport_companion_'+verb;
    const parsed=parseClaudeEvent({type:'tool_progress',tool_use_id:id,tool_name:name,parent_tool_use_id:id,elapsed_time_seconds:2},state);
    for(const event of parsed){
      if(event.type==='subagent')subagents.push(event);
      mergeActivity(activity,event);
    }
    assert.equal(activity.at(-1).scope,undefined);
  }
  assert.deepEqual(subagents,[]);
  const msg=message(activity,{provider:'claude',status:'running'});
  msg.details.subagents=subagents;
  assert.deepEqual(Array.from(model.entries(msg),entry=>entry.record?.id),['tool-call','tool-wait']);
  msg.status='complete';
  for(const record of activity)record.scope=record.id;
  assert.deepEqual(Array.from(model.entries(msg),entry=>entry.record?.id),['tool-call','tool-wait']);
});
test('a legacy Claude Agent tool with scoped output can identify the child without SDK task events',()=>{
  const msg=message([{id:'delegate',kind:'tool',nativeType:'tool_use',name:'Agent',input:{prompt:'Check the layout'}},
    {id:'summary',kind:'text',scope:'delegate',text:'Layout checked'}],{provider:'claude'});
  const [entry]=model.entries(msg);
  assert.equal(entry.agent.task,'Check the layout');
  assert.equal(entry.agent.records.length,2);
});
test('Claude lifecycle task ids and native tool scopes form one agent view without duplicate cards',()=>{
  const event=parseClaudeEvent({type:'system',subtype:'task_started',task_id:'task',task_type:'local_agent',subagent_type:'Explore',tool_use_id:'delegate',description:'Check layout'},{}) .find(event=>event.type==='subagent');
  assert.equal(event.scope,'delegate');
  const msg=message([{id:'delegate',kind:'tool',name:'Agent'},{id:'think',kind:'thinking',scope:'delegate',text:'Exposed summary'},{id:'claude-task:task',kind:'task',scope:'delegate'}],{status:'running'});msg.details.subagents=[event];
  const entries=model.entries(msg);assert.equal(entries.length,1);assert.equal(entries[0].agent.id,'task');assert.equal(entries[0].agent.records.length,3);
});
test('nested child records stay with their owner and malformed parent cycles cannot recurse',()=>{
  const msg=message([{id:'a-tool',kind:'tool',scope:'a'},{id:'b-tool',kind:'tool',scope:'b'}]);
  msg.details.subagents=[{id:'a',status:'complete'},{id:'b',parentId:'a',status:'complete'}];
  let entries=model.entries(msg);assert.equal(entries.length,1);assert.equal(entries[0].agent.children[0].records[0].id,'b-tool');
  msg.details.subagents[0].parentId='b';entries=model.entries(msg);assert.equal(entries.length,2);assert.equal(entries[0].agent.children.length,0);
});
test('unconfirmed children never become successful just because the parent finished',()=>{
  const msg=message([{id:'child-tool',kind:'tool',scope:'child',status:'complete'}]);msg.details.subagents=[{id:'child',status:'running'}];
  assert.equal(model.entries(msg)[0].agent.status,'unknown');msg.status='interrupted';assert.equal(model.entries(msg)[0].agent.status,'interrupted');
});
test('saved Codex history keeps five real children and their results when interaction created a false root',()=>{
  const scoped={id:'reply-1',kind:'text',scope:'child-1',phase:'final_answer',status:'complete',text:'Child result'};
  const msg=message([scoped,{id:'communication',kind:'step',scope:'root',nativeType:'subAgentActivity',note:'interacted'},
    {id:'reply-2',kind:'text',phase:'final_answer',text:'Root result'}],{provider:'codex'});
  const childSource='codex-app-server';
  msg.details.subagents=[...Array.from({length:5},(_,i)=>({id:'child-'+i,name:'/root/worker-'+i,parentId:'root',status:'complete',source:childSource})),
    {id:'root',parentId:'child-0',name:'/root',status:'running',source:childSource}];
  // An old message to a sibling could overwrite that sibling's parentId, too.
  Object.assign(msg.details.subagents[1],{parentId:'child-0',status:'unknown',result:'Child result'});
  Object.assign(msg.details.subagents[2],{status:'error',result:'Saved result'});
  const before=structuredClone(msg),entries=model.entries(msg),agents=entries.filter(entry=>entry.type==='agent').map(entry=>entry.agent);
  assert.equal(agents.length,5);
  assert.ok(agents.every(agent=>agent.parentId==='root'&&agent.children.length===0));
  assert.deepEqual(Array.from(agents.find(agent=>agent.id==='child-1').records,record=>record.text),['Child result']);
  assert.equal(agents.find(agent=>agent.id==='child-1').status,'complete');
  const failed=agents.find(agent=>agent.id==='child-2');
  assert.equal(failed.status,'error');
  assert.equal(failed.records[0].text,'Saved result');
  assert.equal(failed.records[0].phase,'final_answer');
  assert.equal(model.answer(msg).text,'Root result');
  assert.ok(entries.some(entry=>entry.record?.id==='communication'));
  assert.deepEqual(msg,before);
});
test('a live native plan is running even though its update event is committed; unfinished plans remain unconfirmed',()=>{
  const plan={kind:'plan',status:'complete',plan:[{step:'Check',status:'completed'},{step:'Verify',status:'inProgress'}]};
  assert.equal(model.status(plan,{status:'running'}),'running');assert.equal(model.status(plan,{status:'complete'}),'unknown');
});
test('late legacy tool metadata cannot discard earlier blocks of a final answer',()=>{
  const msg=message([{id:'a',kind:'text',text:'First paragraph'},{id:'b',kind:'text',text:'Second paragraph'},{id:'late',kind:'tool',status:'denied'}],{content:'First paragraph\n\nSecond paragraph'});
  assert.equal(model.answer(msg).text,msg.content);
});
test('native final outcomes expose authoritative answers without exposing child replies or signature blocks',()=>{
  const cc=parseClaudeEvent({type:'result',subtype:'success',result:'Complete answer',session_id:'cc'},{});
  assert.equal(cc.find(event=>event.type==='final-answer').text,'Complete answer');
  const agy=parseAntigravityEvent({event:'result',result:{status:'SUCCESS',response:'Agy answer'}},{});
  assert.equal(agy.find(event=>event.type==='final-answer').text,'Agy answer');
  const state={};parseDeepseekEvent({type:'assistant/message',data:{message:{content:[{type:'reasoning',text:'Exposed summary'},{type:'text',text:'Part 1'},{type:'text',text:' Part 2'}]}}},state);
  assert.equal(state.lastAssistantText,'Part 1 Part 2');
});
test('Codex collaboration retains native child status and scoped delegation without treating shutdown as success',()=>{
  const state={},events=parseCodexActivity('item/completed',{threadId:'parent',item:{id:'delegate',type:'collabAgentToolCall',tool:'spawnAgent',status:'completed',senderThreadId:'parent',receiverThreadIds:['a','b'],prompt:'Inspect',agentsStates:{a:{status:'running'},b:{status:'errored',message:'Failed'}}}},state);
  assert.equal(events.find(event=>event.type==='subagent'&&event.id==='a').scope,'delegate');assert.equal(events.find(event=>event.type==='subagent'&&event.id==='b').status,'error');
  const interaction=parseCodexActivity('item/completed',{threadId:'a',item:{id:'ping',type:'subAgentActivity',kind:'interacted',agentThreadId:'b',agentPath:'/root/b'}},state);
  assert.equal(interaction.length,1);
  assert.equal(interaction[0].note,'interacted');
  const stopped=parseCodexActivity('item/completed',{threadId:'parent',item:{id:'close',type:'collabAgentToolCall',tool:'closeAgent',status:'completed',senderThreadId:'parent',receiverThreadIds:['a'],agentsStates:{a:{status:'shutdown'}}}},state);
  assert.equal(stopped.find(event=>event.type==='subagent').status,'unknown');
});
test('Runner persists final answer separately while retaining all raw commentary and activity',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'starport-final-answer-')),store=new Store(join(directory,'hub.sqlite'));
  const registry={resolve:()=>({command:process.execPath}),probe:async()=>({}),record:()=>{}};
  const runner=new Runner(store,registry,()=>{},{deepseek:async({emit})=>{
    emit({type:'delta',text:'Checking\n\nFinal'});emit({type:'activity',item:{id:'intro',kind:'text',text:'Checking'}});emit({type:'final-answer',text:'Final'});
  }});t.after(async()=>{await runner.close();store.close();rmSync(directory,{recursive:true,force:true});});
  const chat=store.newChat({options:{deepseek:{model:'fixture-model',provider:'fixture-service'}},provider:'deepseek',workspace:process.cwd()});await runner.start(chat.id,'hi');await runner.active.get(chat.id).done;
  const saved=store.messages(chat.id).at(-1);assert.equal(saved.details.finalAnswer,'Final');assert.equal(saved.content,'Checking\n\nFinal');assert.equal(saved.details.activity[0].text,'Checking');
});

test('Codex child notifications survive a companion desk run and reload with nesting, scoped process and final answers',{timeout:10000},async t=>{
  const events=[],store=new Store(':memory:');
  const runtime={command:process.execPath,prefixArgs:[resolve('tests/fixtures/codex-child-activity-rpc.mjs')]};
  const registry={resolve:()=>runtime,probe:async()=>({}),record:()=>{}};
  const runner=new Runner(store,registry,()=>{},{codex:args=>runCodex({...args,emit:event=>{events.push(event);args.emit(event);}})});
  t.after(async()=>{await runner.close();store.close();});
  const chat=store.newChat({provider:'codex',workspace:process.cwd(),options:{codex:{model:'fixture-model'},desk:{call:true}}});
  await runner.start(chat.id,'fixture');
  await runner.active.get(chat.id)?.done;
  assert.equal(events.filter(event=>event.type==='replace').at(-1).text,'Parent final answer');
  assert.ok(events.some(event=>event.type==='activity'&&event.item.id==='child:reason'&&event.item.scope==='child'&&event.item.text==='Child public summary'));
  assert.ok(events.some(event=>event.type==='subagent'&&event.id==='child'&&event.status==='complete'));
  assert.ok(events.some(event=>event.type==='subagent'&&event.name==='Layout reviewer'));
  assert.ok(events.some(event=>event.type==='subagent'&&event.id==='nested'&&event.parentId==='child'&&event.model==='fixture-mini'));
  assert.equal(events.filter(event=>event.type==='subagent'&&event.id==='nested'&&event.name).length,1);
  assert.ok(events.some(event=>event.type==='subagent'&&event.id==='nested'&&event.status==='complete'));
  assert.ok(!events.some(event=>event.type==='subagent'&&['parent','unknown'].includes(event.id)));
  assert.equal(events.filter(event=>event.type==='usage').length,0);
  assert.doesNotMatch(JSON.stringify(events),/FOREIGN_MESSAGE|PRIVATE_REASONING/);
  const saved=store.messages(chat.id).at(-1);
  const [entry]=model.entries(saved).filter(value=>value.type==='agent');
  assert.equal(entry.agent.parentId,'parent');
  assert.equal(entry.agent.task,'Review layout');
  assert.equal(entry.agent.status,'complete');
  assert.equal(entry.agent.children.length,1);
  const nested=entry.agent.children[0];
  assert.equal(nested.parentId,'child');
  assert.equal(nested.status,'complete');
  assert.deepEqual(Array.from(nested.records.filter(record=>record.phase==='final_answer'),record=>record.text),['Nested result']);
  assert.equal(model.answer(saved).text,'Parent final answer');
  assert.ok(store.trace(chat.id,saved.id).activity.some(record=>record.id==='child:reason'&&record.text==='Child public summary'));
});
