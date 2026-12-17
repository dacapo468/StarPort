import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Workflows } from '../src/workflows.mjs';
import { COLLAB_CONSECUTIVE_FAILURE_LIMIT } from '../src/companion-limits.mjs';

const registry={
  models:async()=>({source:'cli',models:[]}),
  resolve:()=>({command:process.execPath,prefixArgs:[]}),
  probe:async()=>({loggedIn:true,nativeAutoReview:true}),
  record(){},
};

function fixture(t,implementation){
  const workspace=mkdtempSync(join(tmpdir(),'starport-collab-self-call-'));
  const store=new Store(':memory:');
  const runner=new Runner(store,registry,()=>{},{codex:implementation});
  const workflows=new Workflows({store,runner,dataDir:workspace,registry});
  t.after(async()=>{
    await workflows.close();
    await runner.close();
    store.close();
    rmSync(workspace,{recursive:true,force:true});
  });
  const chat=store.newChat({group_id:store.group('Self-call test').id,workspace});
  const request=async(method,path,data)=>(await workflows.handle(method,`/api${path}`,async()=>data)).data;
  const mount=(collabId,assignments,extra={})=>request('PUT',`/chats/${chat.id}/collab`,{collabId,assignments,...extra});
  const companion=(id,options={})=>workflows.createCompanion({name:id,provider:'codex',model:'test-model',...options},{id}).id;
  const template=(roles,links,policy)=>request('POST','/collaborations',{name:'Self-call test',engine:'orchestrate',
    roles:roles.map(id=>({id,name:id,kind:id==='lead'?'lead':'worker',required:true,prompt:`Responsibility of ${id}`,visibility:'conversation'})),
    links:links.map(([from,to])=>({from,to,action:'delegate'})),policy});
  async function run(text){
    const started=await request('POST',`/chats/${chat.id}/collab/run`,{text});
    await workflows.runs.get(started.run)?.promise;
    const card=store.messageById(chat.id,started.message.id).details.workflowRun;
    assert.equal(card.status,'done',card.failureReason);
    assert.equal(workflows.collabCalls.size,0);
    return card;
  }
  return {chat,store,workflows,request,mount,companion,template,run};
}

const call=(tools,companion,task)=>tools.call('starport_companion_call',{companion,task});
const collect=(tools,callId)=>tools.call('starport_companion_wait',{callId,seconds:3});
async function done(tools,callId){
  const result=await collect(tools,callId);
  assert.equal(result.status,'done',JSON.stringify(result));
}
async function delegate(tools,companion,task){
  const {callId}=await call(tools,companion,task);
  await done(tools,callId);
}
const reply=emit=>emit({type:'final-answer',text:'Completed'});
const hasCalls=tools=>Boolean(tools?.definitions.some(tool=>tool.name==='starport_companion_call'));
const at=(prompt,id)=>prompt.includes(`位置是「${id}」`);
const tasked=(prompt,task)=>prompt.includes(`\n${task}\n`);

test('a leaf worker has no self-call tool by default or when disabled by the conversation', {timeout:10000},async t=>{
  const observed=[];
  const f=fixture(t,async({goalObjective,contextTools:tools,emit})=>{
    if(at(goalObjective,'lead')){
      await assert.rejects(call(tools,'lead','forbidden'),/不能调用/);
      await delegate(tools,'worker','initial assignment');
    }else{
      assert.doesNotMatch(goalObjective,/private conversation history/);
      assert.ok(!tools?.definitions.some(tool=>tool.name.startsWith('starport_history_')));
      observed.push(hasCalls(tools));
      if(hasCalls(tools))await delegate(tools,'worker','recursive assignment');
    }
    reply(emit);
  });
  const {id}=await f.template(['lead','worker'],[['lead','worker']],{isolated:true});
  const seats={lead:f.companion('lead'),worker:f.companion('worker')};
  f.store.message(f.chat.id,'user',null,'private conversation history');
  await f.mount(id,seats);
  assert.equal((await f.run('Default off')).steps.length,2);
  await f.request('PATCH',`/collaborations/${id}`,{policy:{isolated:true,selfCallDepth:{worker:1}}});
  await f.mount(id,seats,{overrides:{selfCallDepth:{worker:false}}});
  assert.equal((await f.run('Override off')).steps.length,2);
  await f.mount(id,seats,{overrides:{maxDepth:1}});
  assert.equal((await f.run('Inherit depth one')).steps.length,3);
  assert.deepEqual(observed,[false,false,true,false]);
});

test('ordinary delegation and consecutive self-call depth use separate counts on each branch', {timeout:10000},async t=>{
  const veryLarge='9'.repeat(320);
  const branchesStarted=Promise.withResolvers();
  const f=fixture(t,async({goalObjective:p,contextTools:tools,emit,options,session})=>{
    if(at(p,'lead')){
      await delegate(tools,'worker','initial');
    }else if(at(p,'worker')){
      assert.equal(options.model,'worker-sol');
      assert.equal(options.sandbox,'read-only');
      assert.equal(session,undefined);
      assert.match(p,/Responsibility of worker/);
      await assert.rejects(call(tools,'lead','cycle'),/不能调用/);
      if(tasked(p,'initial')){
        assert.match(p,/当前席位，可自调用/);
        await assert.rejects(tools.call('starport_companion_call',{companion:'worker',task:'wrong gear',gear:'other'}),/模板绑定的档位/);
        f.workflows.updateCompanion('worker',{options:{permissionMode:'full-access',sandbox:'danger-full-access'}});
        const branches=await Promise.all([call(tools,'worker','branch A'),call(tools,'worker','branch B')]);
        branchesStarted.resolve(branches.map(({callId})=>callId));
        await Promise.all(branches.map(({callId})=>done(tools,callId)));
      }else if(tasked(p,'branch A')||tasked(p,'branch B')){
        const [a,b]=await branchesStarted.promise;
        await assert.rejects(collect(tools,tasked(p,'branch A')?b:a),/没有这个调用/);
        await delegate(tools,'worker','last worker self-call');
      }else{
        assert.doesNotMatch(p,/当前席位，可自调用/);
        await assert.rejects(call(tools,'worker','self-depth exceeded'),/不能调用/);
        await delegate(tools,'tail','ordinary delegation from worker');
      }
    }else if(tasked(p,'ordinary delegation from worker')){
      assert.match(p,/当前席位，可自调用/);
      await assert.rejects(call(tools,'worker','cross-seat cycle'),/不能调用/);
      await assert.rejects(call(tools,'extra','ordinary depth exceeded'),/不能调用/);
      await delegate(tools,'tail','tail self-call');
    }else{
      assert.ok(tasked(p,'tail self-call'));
    }
    reply(emit);
  });
  const {id}=await f.template(['lead','worker','tail','extra'],
    [['lead','worker'],['worker','lead'],['worker','tail'],['tail','worker'],['tail','extra']],
    {maxDepth:2,maxParallel:veryLarge,maxCalls:9,selfCallDepth:{worker:2,tail:veryLarge}});
  await f.mount(id,{lead:f.companion('lead'),worker:f.companion('worker',{
    options:{permissionMode:'ask',sandbox:'read-only'},
    gears:[{id:'other',name:'Other',model:'worker-other'},{id:'sol',name:'Sol',model:'worker-sol'}],
  }),tail:f.companion('tail'),extra:f.companion('extra')},{seatGears:{worker:{mode:'preset',gearId:'sol'}}});
  const card=await f.run('Mixed parallel tree');
  const steps=card.steps.slice(1);
  assert.equal(steps.length,9);
  assert.ok(steps.every(step=>step.status==='done'));
  assert.equal(new Set(steps.map(step=>step.deskChatId)).size,steps.length);
  const initial=steps.find(step=>step.task==='initial');
  for(const task of ['branch A','branch B']){
    const branch=steps.find(step=>step.task===task);
    assert.equal(branch.parentCallId,initial.callId);
    const descendants=['last worker self-call','ordinary delegation from worker','tail self-call'];
    let parent=branch;
    for(const subtask of descendants){
      const step=steps.find(step=>step.parentCallId===parent.callId);
      assert.equal(step?.task,subtask);
      const desk=f.store.chat(step.deskChatId).options.desk;
      assert.equal(desk.parentCallId,parent.callId);
      assert.equal(desk.runId,step.callId);
      assert.equal(desk.parentChatId,f.chat.id);
      assert.equal(desk.collabRoleId,step.positionId);
      assert.equal(step.caller.roleId,parent.positionId);
      parent=step;
    }
  }
});

test('stopping one recursive branch leaves its sibling alive and frees shared concurrency', {timeout:10000},async t=>{
  const childrenReady=Promise.withResolvers(),releaseSibling=Promise.withResolvers();
  const stopped=[];
  let alive=0;
  const f=fixture(t,async({goalObjective:p,contextTools:tools,emit,signal})=>{
    if(at(p,'lead'))await delegate(tools,'worker','parent');
    else if(tasked(p,'parent')){
      const a=await call(tools,'worker','branch to stop');
      const b=await call(tools,'worker','sibling to keep');
      await childrenReady.promise;
      await assert.rejects(call(tools,'worker','parallel overflow'),/最多进行 4 个调用/);
      f.workflows.stopRun(a.callId);
      assert.equal((await collect(tools,a.callId)).status,'stopped');
      assert.equal(f.workflows.collabCalls.has(b.callId),true);
      assert.deepEqual(stopped.sort(),['branch','descendant']);
      await delegate(tools,'worker','replacement');
      releaseSibling.resolve();
      await done(tools,b.callId);
      await assert.rejects(call(tools,'worker','call budget overflow'),/最多调用 5 次伙伴/);
    }else if(tasked(p,'branch to stop')){
      await call(tools,'worker','descendant to stop');
      await waitForStop(signal,()=>stopped.push('branch'));
      return;
    }else if(tasked(p,'descendant to stop')){
      if(++alive===2)childrenReady.resolve();
      await waitForStop(signal,()=>stopped.push('descendant'));
      return;
    }else if(tasked(p,'sibling to keep')){
      if(++alive===2)childrenReady.resolve();
      await Promise.race([releaseSibling.promise,waitForStop(signal,()=>stopped.push('sibling'))]);
    }
    reply(emit);
  });
  const {id}=await f.template(['lead','worker'],[['lead','worker']],{maxCalls:5,maxParallel:4,selfCallDepth:{worker:2}});
  await f.mount(id,{lead:f.companion('lead'),worker:f.companion('worker')});
  const {steps}=await f.run('Stop only one subtree');
  assert.deepEqual(steps.filter(step=>step.status==='stopped').map(step=>step.task),['branch to stop','descendant to stop']);
});

function waitForStop(signal,onStop){
  return new Promise(resolve=>{
    const stop=()=>{onStop();resolve();};
    if(signal.aborted)stop();
    else signal.addEventListener('abort',stop,{once:true});
  });
}

test('recursive failures exhaust retries only for the worker instance that made the calls', {timeout:10000},async t=>{
  const f=fixture(t,async({goalObjective:p,contextTools:tools,emit})=>{
    if(at(p,'lead')){
      await delegate(tools,'worker','failure handling branch');
      await delegate(tools,'worker','independent branch');
    }else if(tasked(p,'failure handling branch')){
      for(let i=1;i<=COLLAB_CONSECUTIVE_FAILURE_LIMIT;i++){
        const failure=await call(tools,'worker','fail without output');
        const result=await collect(tools,failure.callId);
        assert.equal(result.status,'failed');
        assert.equal(result.consecutiveFailures,i);
      }
      await assert.rejects(call(tools,'worker','blocked retry'),/连续失败/);
    }else if(tasked(p,'independent branch')){
      await delegate(tools,'worker','successful self-call');
    }else if(tasked(p,'fail without output')){
      throw Error('Test task failed');
    }
    reply(emit);
  });
  const {id}=await f.template(['lead','worker'],[['lead','worker']],{selfCallDepth:{worker:1}});
  await f.mount(id,{lead:f.companion('lead'),worker:f.companion('worker')});
  const {steps}=await f.run('Retry isolation');
  const failed=steps.filter(step=>step.status==='failed');
  assert.equal(failed.length,COLLAB_CONSECUTIVE_FAILURE_LIMIT);
  assert.equal(new Set(failed.map(step=>step.deskChatId)).size,failed.length);
  assert.equal(steps.find(step=>step.task==='successful self-call')?.status,'done');
});
