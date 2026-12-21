import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {Store,buildContext} from '../src/storage.mjs';
import {Runner} from '../src/runner.mjs';
import {createHub} from '../src/server.mjs';
const gate=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:()=>resolve()};};
const until=async check=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}throw Error('Fixture did not reach expected state');};
const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),list:async()=>[],record:()=>{}};
const selected=(provider='codex')=>({[provider]:{model:'fixture-model',...(provider==='deepseek'?{provider:'deepseek-account'}:{})}});
function fixture(provider='codex',failure=false){
  const store=new Store(':memory:'),release=gate(),calls=[],steered=[];
  const runner=new Runner(store,registry,()=>{},{[provider]:async({emit,setControl,prompt,session,signal})=>{
    calls.push({prompt,session});emit({type:'session',id:'resident'});setControl({inputMode:['codex','claude'].includes(provider)?'steer':'queue',steer:async text=>{steered.push(text);return {delivery:'accepted'};},stop:release.resolve});
    if(calls.length===1){await release.promise;if(signal.aborted)throw Object.assign(Error('stopped'),{canceled:true});if(failure)throw Error('native failure');}
    emit({type:'replace',text:'Final '+calls.length});
  }});
  const chat=store.newChat({provider,workspace:process.cwd(),options:selected(provider)});
  return {store,runner,chat,release,calls,steered,async close(){release.resolve();await runner.close();store.close();}};
}
const add=(f,text,id=randomUUID())=>f.runner.enqueue(f.chat.id,{text,clientId:id,runId:f.runner.state(f.chat.id)?.id}).queued;

test('missing final model or DeepSeek channel stops direct sends and preserves legacy queued drafts',async()=>{
  const store=new Store(':memory:'),calls=[];
  let probes=0;
  const runner=new Runner(store,{...registry,probe:async()=>{probes++;return {loggedIn:true};}},()=>{}, {
    deepseek:async({options,emit})=>{calls.push(options);emit({type:'replace',text:'Selected model replied'});}
  });
  const missing={status:409,message:'请选择模型'};
  try{
    const empty=store.newChat({provider:'codex',workspace:process.cwd(),options:{codex:{model:'  '}}});
    await assert.rejects(runner.start(empty.id,'Choose a model'),missing);
    assert.throws(()=>runner.enqueue(empty.id,{text:'Unselected',clientId:'unselected'}),missing);
    assert.deepEqual(store.queue.list(empty.id),[]);
    const chat=store.newChat({provider:'deepseek',workspace:process.cwd(),options:{deepseek:{model:'fixture-model'}}});
    await assert.rejects(runner.start(chat.id,'Choose a channel'),missing);
    const row=store.queue.add(chat.id,{text:'Legacy queued message',clientId:'legacy'});
    await assert.rejects(runner.dispatchQueue(chat.id,row.id,row.revision),missing);
    const held=store.queue.get(chat.id,row.id);
    assert.equal(held.state,'held');
    assert.equal(held.details.error,'请选择模型');
    assert.deepEqual(store.messages(empty.id),[]);
    assert.deepEqual(store.messages(chat.id),[]);
    assert.equal(probes,0);

    store.updateChat(chat.id,{options:selected('deepseek')});
    const sent=await runner.dispatchQueue(chat.id,held.id,held.revision);
    await sent.done;
    assert.equal(calls.length,1);
    assert.equal(calls[0].model,'fixture-model');
    assert.equal(calls[0].provider,'deepseek-account');
    assert.deepEqual(store.queue.list(chat.id),[]);
    assert.equal(store.messages(chat.id)[0].content,'Legacy queued message');
  }finally{await runner.close();store.close();}
});

test('a frozen legacy collaboration with a missing selection cannot consume its queued message',async()=>{
  const store=new Store(':memory:');
  const runner=new Runner(store,registry,()=>{});
  runner.workflows={busy:()=>false,runCollab:()=>assert.fail('Invalid seat reached collaboration execution')};
  try{
    const chat=store.newChat({provider:'codex',workspace:process.cwd(),options:selected()});
    const row=store.queue.add(chat.id,{text:'Legacy collaboration',clientId:'legacy-collab',collab:{collabId:'review',
      snapshot:{tuning:{reviewer:{provider:'deepseek',model:'fixture-model',service:''}}}}});
    await assert.rejects(runner.dispatchQueue(chat.id,row.id,row.revision),{status:409,message:'请选择模型'});
    const held=store.queue.get(chat.id,row.id);
    assert.equal(held.state,'held');
    assert.equal(held.details.seatSnapshotInvalid,true);
    assert.equal(held.content,row.content);
    assert.deepEqual(store.messages(chat.id),[]);
  }finally{await runner.close();store.close();}
});

test('unselected chat and queue requests return 409 before accepting a user message',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-unselected-send-'));
  const hub=createHub({port:0,mobilePort:0,dataDir:folder,registry,
    implementations:{codex:()=>assert.fail('Unselected model reached the adapter')}});
  t.after(()=>hub.close());
  const port=await hub.listen();
  const chat=hub.store.newChat({provider:'codex',workspace:folder});
  for(const path of ['messages','queue']){
    const response=await fetch(`http://127.0.0.1:${port}/api/chats/${chat.id}/${path}`,{
      method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},
      body:JSON.stringify({text:'Keep this draft',clientId:'no-model'})
    });
    assert.equal(response.status,409);
    assert.equal((await response.json()).error,'请选择模型');
  }
  assert.deepEqual(hub.store.messages(chat.id),[]);
  assert.deepEqual(hub.store.queue.list(chat.id),[]);
});

test('queue moves persist through reopen and backup, including rows from the old schema',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-order-')),file=join(folder,'hub.sqlite');
  let store=new Store(file);
  const chat=store.newChat({provider:'codex',workspace:folder});
  const other=store.newChat({provider:'codex',workspace:folder});
  const first=store.queue.add(chat.id,{text:'first',clientId:'first'});
  store.queue.add(other.id,{text:'other',clientId:'other'});
  const second=store.queue.add(chat.id,{text:'second',clientId:'second'});
  const restored=new Store(':memory:');
  try{
    store.queue.change(store.queue.list(other.id)[0],'held',{error:'当前任务已停止，请确认后继续发送。'});
    // Emulate a database written before ordering was supported.
    if(store.db.prepare('PRAGMA table_info(queued_messages)').all().some(row=>row.name==='position'))
      store.db.exec('ALTER TABLE queued_messages DROP COLUMN position');
    store.db.exec('ALTER TABLE queue_versions DROP COLUMN paused; ALTER TABLE queue_versions DROP COLUMN pause_reason');
    store.close();
    store=new Store(file);
    const version=store.queue.snapshot(chat.id).queueVersion;
    assert.equal(store.queue.snapshot(other.id).queuePauseReason,'服务已重新启动');
    assert.equal(store.queue.list(other.id)[0].details.error,undefined);
    assert.deepEqual(store.queue.list(chat.id).map(row=>row.id),[first.id,second.id]);
    store.queue.move(chat.id,{id:second.id,overId:first.id,queueVersion:version});
    assert.equal(store.queue.snapshot(chat.id).queueVersion,version+1);
    store.queue.add(chat.id,{text:'third',clientId:'third'});
    store.close();
    store=new Store(file);
    const contents=(source,id)=>source.queue.list(id).map(row=>row.content);
    assert.deepEqual(contents(store,chat.id),['second','first','third']);
    assert.deepEqual(contents(store,other.id),['other']);
    const backup=store.export();
    restored.import(backup);
    const chats=restored.db.prepare('SELECT id FROM chats').all();
    assert.ok(chats.some(({id})=>JSON.stringify(contents(restored,id))===JSON.stringify(['second','first','third'])));
  }finally{store.close();restored.close();await rm(folder,{recursive:true,force:true});}
});

test('queue order route rejects stale and blocked moves and dispatches each message in saved order',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-order-api-')),release=gate();
  const hub=createHub({port:0,dataDir:folder,registry,implementations:{codex:async()=>{await release.promise;}}});
  try{
    const port=await hub.listen(),chat=hub.store.newChat({provider:'codex',workspace:folder,options:selected()});
    const url='http://127.0.0.1:'+port+'/api/chats/'+chat.id+'/queue';
    const {queue}=hub.store;
    const send=(data,token=hub.token)=>fetch(url,{method:'PATCH',headers:{
      'X-Hub-Token':token,'Content-Type':'application/json'},body:JSON.stringify(data)});
    await hub.runner.start(chat.id,'initial');
    const [a,b,c]=['A','B','C'].map(text=>hub.runner.enqueue(chat.id,{text,clientId:text}).queued);
    const request={id:c.id,overId:a.id,queueVersion:queue.snapshot(chat.id).queueVersion};
    assert.equal((await send(request,'')).status,401);
    assert.equal((await send({...request,id:'unknown'})).status,409);
    queue.beginEdit(chat.id,b.id,b.revision);
    assert.equal((await send(request)).status,409);
    assert.equal((await send({...request,queueVersion:queue.snapshot(chat.id).queueVersion})).status,409);
    queue.change(queue.get(chat.id,b.id),'dispatching');
    assert.equal((await send({...request,queueVersion:queue.snapshot(chat.id).queueVersion})).status,409);
    queue.change(queue.get(chat.id,b.id),'queued');
    const beforeAppend=queue.snapshot(chat.id).queueVersion;
    const d=hub.runner.enqueue(chat.id,{text:'D',clientId:'D'}).queued;
    assert.equal((await send({...request,queueVersion:beforeAppend})).status,409);
    const current={...request,queueVersion:queue.snapshot(chat.id).queueVersion};
    const response=await send(current);
    assert.equal(response.status,200);
    const changed=await response.json();
    assert.equal(changed.queueVersion,current.queueVersion+1);
    assert.deepEqual(changed.queue.map(row=>row.id),[c.id,a.id,b.id,d.id]);
    assert.equal((await send(current)).status,409);
    release.resolve();
    await until(()=>!queue.list(chat.id).length&&!hub.runner.active.has(chat.id));
    assert.deepEqual(hub.store.messages(chat.id).filter(row=>row.role==='user').map(row=>row.content),['initial','C','A','B','D']);
  }finally{release.resolve();await hub.close();}
});

for(const provider of ['codex','claude','antigravity','deepseek'])test(provider+' queue is editable, never reaches live native input and drains FIFO after completion',async()=>{
  const f=fixture(provider);
  try{
    await f.runner.start(f.chat.id,'initial');await until(()=>f.calls.length===1);
    const one=add(f,'one'),deleted=add(f,'delete me'),three=add(f,'third');
    f.runner.editQueued(f.chat.id,one.id,{revision:one.revision,text:'edited'});f.runner.deleteQueued(f.chat.id,deleted.id,{revision:deleted.revision});
    assert.deepEqual(f.steered,[]);assert.equal(f.calls.length,1);assert.equal(f.store.messages(f.chat.id).length,2);
    assert.doesNotMatch(buildContext(f.store.messages(f.chat.id)).text,/edited|delete me|third/);
    f.release.resolve();await until(()=>f.calls.length===3&&!f.runner.active.has(f.chat.id));
    assert.match(f.calls[1].prompt,/edited$/);assert.match(f.calls[2].prompt,/third$/);
    assert.equal(f.calls[1].session,'resident');
    assert.equal(f.store.queue.list(f.chat.id).length,0);assert.doesNotMatch(JSON.stringify(f.store.messages(f.chat.id)),/delete me/);
    assert.equal(f.store.messages(f.chat.id).filter(row=>row.role==='user').length,3);assert.ok(three.id);
  }finally{await f.close();}
});

test('editing pauses dispatch at the current task boundary until the changed text is saved',async()=>{
  const f=fixture();
  try{
    await f.runner.start(f.chat.id,'initial');await until(()=>f.calls.length);const row=add(f,'original');
    f.runner.beginQueuedEdit(f.chat.id,row.id,{revision:row.revision});const editing=f.store.queue.get(f.chat.id,row.id);
    assert.equal(editing.state,'editing');await assert.rejects(()=>f.runner.steerQueued(f.chat.id,row.id,{revision:editing.revision,runId:f.runner.state(f.chat.id).id}),/保存或取消/);
    f.release.resolve();await f.runner.active.get(f.chat.id).done;
    assert.equal(f.calls.length,1);await f.runner.dispatchQueue(f.chat.id);assert.equal(f.calls.length,1);
    assert.throws(()=>f.runner.editQueued(f.chat.id,row.id,{revision:row.revision,text:'stale'}),/改变/);
    f.runner.editQueued(f.chat.id,row.id,{revision:editing.revision,text:'confirmed edit'});
    await until(()=>f.calls.length===2&&!f.runner.active.has(f.chat.id));assert.match(f.calls[1].prompt,/confirmed edit$/);assert.doesNotMatch(f.calls[1].prompt,/original/);
  }finally{await f.close();}
});

for(const provider of ['codex','claude'])test('only explicit steer sends a queued message to the same running '+provider+' task',async()=>{
  const f=fixture(provider);
  try{
    const initial=await f.runner.start(f.chat.id,'initial');await until(()=>f.runner.state(f.chat.id).inputReady);const row=add(f,'now');
    assert.deepEqual(f.steered,[]);assert.equal(f.store.queue.list(f.chat.id).length,1);
    await assert.rejects(()=>f.runner.steerQueued(f.chat.id,row.id,{revision:row.revision,runId:'stale'}),/暂不/);
    await f.runner.steerQueued(f.chat.id,row.id,{revision:row.revision,runId:initial.id});
    assert.deepEqual(f.steered,['now']);assert.equal(f.runner.state(f.chat.id).id,initial.id);assert.equal(f.calls.length,1);assert.equal(f.store.queue.list(f.chat.id).length,0);
    assert.equal(f.store.messages(f.chat.id).at(-1).content,'now');assert.equal(f.store.messages(f.chat.id).at(-1).details.guidance.state,'accepted');
    assert.equal(f.runner.enqueue(f.chat.id,{text:'now',clientId:row.client_id,runId:initial.id}).queued.state,'delivered');assert.deepEqual(f.steered,['now']);assert.equal(f.store.queue.list(f.chat.id).length,0);
  }finally{await f.close();}
});

test('removing a queue head being edited lets remaining ready messages send after completion',async()=>{
  const f=fixture();
  try{
    await f.runner.start(f.chat.id,'initial');await until(()=>f.calls.length);const head=add(f,'paused');add(f,'next');
    f.runner.beginQueuedEdit(f.chat.id,head.id,{revision:0});f.release.resolve();await f.runner.active.get(f.chat.id).done;assert.equal(f.calls.length,1);
    const editing=f.store.queue.get(f.chat.id,head.id);f.runner.deleteQueued(f.chat.id,head.id,{revision:editing.revision});
    await until(()=>f.calls.length===2&&!f.runner.active.has(f.chat.id));assert.match(f.calls[1].prompt,/next$/);assert.doesNotMatch(f.calls[1].prompt,/paused/);assert.equal(f.store.queue.list(f.chat.id).length,0);
  }finally{await f.close();}
});

test('in-flight steering is protected against delete/edit while a completion races the acknowledgement',async()=>{
  const store=new Store(':memory:'),release=gate(),ack=gate();let calls=0;
  const runner=new Runner(store,registry,()=>{},{codex:async({setControl,emit})=>{
    calls++;setControl({inputMode:'steer',steer:async()=>{await ack.promise;return {delivery:'accepted'};},stop:release.resolve});
    if(calls===1)await release.promise;emit({type:'replace',text:'done'});
  }});
  try{
    const chat=store.newChat({provider:'codex',workspace:process.cwd(),options:selected()}),initial=await runner.start(chat.id,'initial');await until(()=>runner.state(chat.id).inputReady);
    const one=runner.enqueue(chat.id,{text:'steer',clientId:'one',runId:initial.id}).queued;
    runner.enqueue(chat.id,{text:'next',clientId:'two',runId:initial.id});
    const steering=runner.steerQueued(chat.id,one.id,{revision:0,runId:initial.id});await until(()=>store.messages(chat.id).some(row=>row.details.guidance));
    const row=store.queue.get(chat.id,one.id);assert.equal(row.state,'steering');assert.throws(()=>runner.deleteQueued(chat.id,one.id,{revision:row.revision}),/正在发送/);
    release.resolve();await new Promise(r=>setImmediate(r));assert.equal(calls,1);
    ack.resolve();await steering;await until(()=>calls===2&&!runner.active.has(chat.id));assert.equal(store.queue.list(chat.id).length,0);
    assert.equal(store.messages(chat.id).filter(row=>row.content==='steer').length,1);assert.equal(store.messages(chat.id).filter(row=>row.content==='next').length,1);
  }finally{ack.resolve();release.resolve();await runner.close();store.close();}
});

test('failed steering pauses the remaining queue and keeps the error on that message',async()=>{
  const f=fixture(),{store,runner,chat:{id}}=f;
  try{
    const run=await runner.start(id,'initial');
    await until(()=>runner.state(id).inputReady);
    runner.active.get(id).control.steer=async()=>{throw Error('native input unavailable');};
    const first=add(f,'steer me');
    add(f,'later');
    await assert.rejects(runner.steerQueued(id,first.id,{revision:first.revision,runId:run.id}),/native input unavailable/);
    const snapshot=store.queue.snapshot(id);
    assert.equal(snapshot.queuePauseReason,'引导未送达');
    assert.deepEqual(snapshot.queue.map(row=>[row.state,row.details.error]),[['held','native input unavailable'],['held',undefined]]);
    const done=runner.active.get(id).done;
    f.release.resolve();await done;
    assert.equal(f.calls.length,1);
  }finally{await f.close();}
});

for(const failure of [false,true])test((failure?'failure':'stop')+' holds queued drafts instead of starting more work',async()=>{
  const f=fixture('codex',failure);
  try{
    await f.runner.start(f.chat.id,'initial');await until(()=>f.calls.length);const row=add(f,'keep queued');const run=f.runner.active.get(f.chat.id);
    if(failure)f.release.resolve();else await f.runner.stop(f.chat.id);await run.done;
    assert.equal(f.calls.length,1);assert.equal(f.store.queue.get(f.chat.id,row.id).state,'held');assert.equal(f.store.messages(f.chat.id).length,2);
    const snapshot=f.store.queue.snapshot(f.chat.id);
    assert.equal(snapshot.queuePaused,true);
    assert.equal(snapshot.queuePauseReason,failure?'当前任务已失败':'当前任务已停止');
    assert.equal(snapshot.queue[0].details.error,undefined);
    if(!failure)assert.equal(snapshot.queueVersion,2,'stop and finalization pause only once');
    await f.runner.dispatchQueue(f.chat.id);assert.equal(f.calls.length,1);
    const held=f.store.queue.get(f.chat.id,row.id);await f.runner.dispatchQueue(f.chat.id,row.id,held.revision);await until(()=>f.calls.length===2&&!f.runner.active.has(f.chat.id));assert.equal(f.store.queue.list(f.chat.id).length,0);
  }finally{await f.close();}
});

test('stop while editing keeps the updated draft held and never resumes it implicitly',async()=>{
  const f=fixture();
  try{
    await f.runner.start(f.chat.id,'initial');await until(()=>f.calls.length);const row=add(f,'old');f.runner.beginQueuedEdit(f.chat.id,row.id,{revision:0});
    const run=f.runner.active.get(f.chat.id);await f.runner.stop(f.chat.id);await run.done;const held=f.store.queue.get(f.chat.id,row.id);
    assert.equal(held.details.editingFrom,undefined);
    f.runner.beginQueuedEdit(f.chat.id,row.id,{revision:held.revision});const editing=f.store.queue.get(f.chat.id,row.id);assert.equal(editing.details.editingFrom,'held');
    f.runner.editQueued(f.chat.id,row.id,{revision:editing.revision,text:'saved after stop'});assert.equal(f.store.queue.get(f.chat.id,row.id).state,'held');assert.equal(f.calls.length,1);
  }finally{await f.close();}
});

test('queue pause and resume routes drain in order whether the conversation is idle or running',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-pause-'));
  const gates=[gate(),gate(),gate()];
  let nativeCalls=0;
  const hub=createHub({port:0,dataDir:folder,registry,muteAlerts:true,implementations:{
    codex:async({emit,setControl})=>{
      const block=gates[nativeCalls++];
      setControl({inputMode:'queue',stop:()=>block?.resolve()});
      if(block)await block.promise;
      emit({type:'replace',text:'Done'});
    }
  }});
  try{
    const {store,runner}=hub;
    const base='http://127.0.0.1:'+await hub.listen();
    const {id}=store.newChat({provider:'codex',workspace:folder,options:selected()});
    const route=base+'/api/chats/'+id+'/queue';
    const post=(action,headers={})=>fetch(route+'/'+action,{method:'POST',headers:{'X-Hub-Token':hub.token,...headers}});
    const press=async action=>{const result=await post(action);assert.equal(result.status,200);return result.json();};
    const users=()=>store.messages(id).filter(row=>row.role==='user').map(row=>row.content);
    const enqueue=(text,run)=>runner.enqueue(id,{text,clientId:text,runId:run.id}).queued;
    assert.equal((await post('pause',{'X-Hub-Token':''})).status,401);
    assert.equal((await post('resume',{Origin:'https://example.invalid'})).status,403);
    await runner.stop(id);
    assert.equal(store.queue.meta(id),undefined);
    const first=await runner.start(id,'initial');
    await until(()=>nativeCalls===1);
    enqueue('one',first);enqueue('two',first);
    const paused=await press('pause');
    assert.equal(paused.queuePaused,true);
    assert.equal(paused.queuePauseReason,null);
    assert.equal((await press('pause')).queueVersion,paused.queueVersion);
    assert.equal(runner.state(id).id,first.id);
    const firstDone=runner.active.get(id).done;
    gates[0].resolve();await firstDone;
    assert.deepEqual(users(),['initial']);
    const resumed=await press('resume');
    assert.equal(resumed.queuePaused,false);
    assert.deepEqual(users(),['initial','one']);
    await until(()=>nativeCalls===2);
    assert.equal((await press('pause')).queuePaused,true);
    assert.equal((await press('resume')).queuePaused,false);
    assert.deepEqual(users(),['initial','one']);
    gates[1].resolve();await until(()=>nativeCalls===3);
    gates[2].resolve();await until(()=>!runner.waiting(id));
    assert.deepEqual(users(),['initial','one','two']);
    assert.equal(store.queue.snapshot(id).queue.length,0);
  }finally{
    for(const gate of gates)gate.resolve();
    await hub.close();
    await rm(folder,{recursive:true,force:true});
  }
});

test('new tasks, reordering and queue edits preserve the paused state until an explicit resume',async()=>{
  const f=fixture();
  const {store,runner,chat:{id}}=f;
  const queue=store.queue;
  const users=()=>store.messages(id).filter(row=>row.role==='user').map(row=>row.content);
  try{
    const first=await runner.start(id,'first');
    await until(()=>f.calls.length===1);
    const one=add(f,'one'),two=add(f,'two'),extra=add(f,'extra');
    queue.hold(id,'当前任务已停止');
    const firstDone=runner.active.get(id).done;
    f.release.resolve();await firstDone;
    const another=await runner.start(id,'another');
    const three=runner.enqueue(id,{text:'three',clientId:'three',runId:another.id}).queued;
    assert.equal(three.state,'held');
    await until(()=>!runner.waiting(id));
    assert.deepEqual(users(),['first','another']);
    const assertPaused=()=>{
      const snapshot=queue.snapshot(id);
      assert.equal(snapshot.queuePaused,true);
      assert.equal(snapshot.queuePauseReason,'当前任务已停止');
    };
    assertPaused();
    runner.moveQueued(id,{id:two.id,overId:one.id,queueVersion:queue.snapshot(id).queueVersion});
    const {revision:rev}=queue.get(id,one.id);
    const edited=queue.beginEdit(id,one.id,rev);
    runner.editQueued(id,one.id,{revision:edited.revision,text:'updated one'});
    const editing=queue.beginEdit(id,extra.id,queue.get(id,extra.id).revision);
    runner.cancelQueuedEdit(id,extra.id,{revision:editing.revision});
    runner.deleteQueued(id,extra.id,{revision:queue.get(id,extra.id).revision});
    assertPaused();
    const head=queue.beginEdit(id,two.id,queue.get(id,two.id).revision);
    assert.equal(runner.pauseQueue(id).queue[0].revision,head.revision);
    const resumed=await runner.resumeQueue(id);
    assert.equal(resumed.queuePaused,false);
    assert.equal(resumed.queue[0].state,'editing');
    assert.deepEqual(users(),['first','another']);
    runner.editQueued(id,two.id,{revision:head.revision,text:'updated two'});
    await until(()=>users().length===5&&!runner.waiting(id));
    assert.deepEqual(users(),['first','another','updated two','updated one','three']);
    const last=queue.add(id,{text:'last',clientId:'last'});
    const lastEdit=queue.beginEdit(id,last.id,last.revision);
    const paused=runner.pauseQueue(id);
    assert.equal(paused.queuePaused,true);
    assert.equal(paused.queue[0].state,'editing');
    assert.equal(paused.queue[0].revision,lastEdit.revision);
    runner.deleteQueued(id,last.id,{revision:lastEdit.revision});
    assert.equal(queue.meta(id).paused,0);
    assert.equal(queue.snapshot(id).queuePauseReason,null);
    const offline=runner.enqueue(id,{text:'new queue',clientId:'new-queue'},{offlineText:true});
    assert.equal(offline.queued.state,'queued');
    await until(()=>users().at(-1)==='new queue'&&!runner.waiting(id));
  }finally{await f.close();}
});

test('failed claims preserve concurrent pauses and explicit retries suppress duplicate failure notifications',async()=>{
  const f=fixture(),{store,runner,chat:{id}}=f;
  const queue=store.queue,notices=[];
  runner.onFinished=notice=>notices.push(notice);
  const change=queue.change.bind(queue);
  try{
    queue.add(id,{text:'issue',clientId:'issue',workflow:{mountId:'missing'}});
    queue.add(id,{text:'wait',clientId:'wait'});
    queue.change=(row,state,...args)=>{
      if(state==='dispatching')queue.pause(id);
      return change(row,state,...args);
    };
    await assert.rejects(runner.dispatchQueue(id),{status:409});
    assert.equal(notices.length,0);
    assert.equal(queue.snapshot(id).queuePauseReason,null);
    assert.ok(queue.list(id).every(row=>!row.details.error));
    queue.change=change;
    await assert.rejects(runner.resumeQueue(id),/工作流已卸下/);
    const failed=queue.snapshot(id);
    assert.equal(failed.queuePaused,true);
    assert.equal(failed.queuePauseReason,'上一条未发送成功');
    assert.match(failed.queue[0].details.error,/工作流已卸下/);
    assert.equal(failed.queue[1].details.error,undefined);
    assert.equal(notices.length,0);
    runner.editQueued(id,failed.queue[0].id,{revision:failed.queue[0].revision,text:'fixed',target:{provider:'codex'}});
    assert.equal(queue.snapshot(id).queuePaused,true);
    f.release.resolve();await runner.resumeQueue(id);
    await until(()=>f.calls.length===2&&!runner.waiting(id));
    assert.deepEqual(store.messages(id).filter(row=>row.role==='user').map(row=>row.content),['fixed','wait']);
  }finally{await f.close();}
});

test('stopping during queued provider startup keeps the stop reason and unsent drafts',async()=>{
  const store=new Store(':memory:'),probing=gate(),probed=gate(),notices=[];
  const runner=new Runner(store,{...registry,probe:async()=>{
    probing.resolve();
    await probed.promise;
    return {loggedIn:true};
  }},()=>{},{});
  runner.onFinished=notice=>notices.push(notice);
  try{
    const {id}=store.newChat({provider:'codex',workspace:process.cwd(),options:selected()});
    store.queue.add(id,{text:'starting',clientId:'starting'});
    store.queue.add(id,{text:'waiting',clientId:'waiting'});
    const dispatch=assert.rejects(runner.dispatchQueue(id),{name:'AbortError'});
    await probing.promise;
    await runner.stop(id);
    probed.resolve();
    await dispatch;
    const snapshot=store.queue.snapshot(id);
    assert.equal(snapshot.queuePauseReason,'当前任务已停止');
    assert.deepEqual(snapshot.queue.map(row=>[row.state,row.details.error]),[['held',undefined],['held',undefined]]);
    assert.deepEqual(notices,[]);
    assert.equal(store.messages(id).length,0);
  }finally{probed.resolve();await runner.close();store.close();}
});

test('queue survives reopening and backups while cancelled drafts and unrelated chats stay separate',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-')),file=join(folder,'hub.sqlite');let store=new Store(file);
  const chat=store.newChat({provider:'codex',workspace:process.cwd()}),other=store.newChat({provider:'claude',workspace:process.cwd()});
  const row=store.queue.add(chat.id,{text:'retained draft',clientId:'id'}),otherRow=store.queue.add(other.id,{text:'other draft',clientId:'other'});
  store.close();store=new Store(file);const restored=new Store(':memory:');
  try{
    assert.equal(store.queue.get(chat.id,row.id).state,'held');assert.equal(store.queue.get(other.id,row.id),null);
    assert.equal(store.queue.snapshot(chat.id).queuePauseReason,'服务已重新启动');
    assert.equal(store.queue.get(chat.id,row.id).details.error,undefined);
    restored.import(store.export());assert.equal(restored.queue.db.prepare('SELECT count(*) AS n FROM queued_messages').get().n,2);
    assert.ok(restored.queue.db.prepare("SELECT count(*) AS n FROM queued_messages WHERE state!='held'").get().n===0);
    for(const {chat_id} of restored.db.prepare('SELECT DISTINCT chat_id FROM queued_messages').all()){
      const snapshot=restored.queue.snapshot(chat_id);
      assert.equal(snapshot.queuePauseReason,'已从备份恢复');
      assert.equal(snapshot.queue[0].details.error,undefined);
    }
    store.queue.remove(chat.id,row.id,store.queue.get(chat.id,row.id).revision);assert.equal(store.queue.get(other.id,otherRow.id).content,'other draft');
    store.deleteChat(other.id);assert.equal(store.queue.list(other.id).length,0);assert.equal(store.queue.snapshot(other.id).queueVersion,0);
  }finally{store.close();restored.close();await rm(folder,{recursive:true,force:true});}
});

test('an edited queued request is idempotent even after automatic delivery',async()=>{
  const f=fixture();
  try{
    const initial=await f.runner.start(f.chat.id,'initial');await until(()=>f.calls.length);const data={text:'original',clientId:'retry',runId:initial.id},one=f.runner.enqueue(f.chat.id,data).queued;
    f.runner.editQueued(f.chat.id,one.id,{revision:0,text:'edited'});assert.equal(f.runner.enqueue(f.chat.id,data).queued.id,one.id);
    f.release.resolve();await until(()=>f.calls.length===2&&!f.runner.active.has(f.chat.id));
    assert.equal(f.runner.enqueue(f.chat.id,data).queued.state,'delivered');assert.equal(f.calls.length,2);assert.equal(f.store.queue.list(f.chat.id).length,0);
    assert.throws(()=>f.runner.enqueue(f.chat.id,{...data,text:'another'}),/标识/);
  }finally{await f.close();}
});

test('dispatch failure retains a queued draft, rolls back switched provider, and never delivers to another provider',async()=>{
  const store=new Store(':memory:'),probed=[];
  const localRegistry={...registry,probe:async provider=>{probed.push(provider);throw Error('offline');}};
  const runner=new Runner(store,localRegistry,()=>{},{});
  try{
    const chat=store.newChat({provider:'codex',workspace:process.cwd(),options:selected()}),row=store.queue.add(chat.id,{text:'keep',clientId:'keep'});
    store.queue.add(chat.id,{text:'after',clientId:'after'});
    await assert.rejects(()=>runner.dispatchQueue(chat.id),/offline/);
    assert.equal(store.queue.get(chat.id,row.id).state,'held');
    const snapshot=store.queue.snapshot(chat.id);
    assert.equal(snapshot.queuePauseReason,'上一条未发送成功');
    assert.deepEqual(snapshot.queue.map(row=>[row.state,row.details.error]),[['held','offline'],['held',undefined]]);
    assert.equal(store.messages(chat.id).length,0);
    store.updateChat(chat.id,{provider:'claude'});
    store.setSetting('world.chatCompanions',{[chat.id]:'c_claude'});
    const held=store.queue.get(chat.id,row.id);
    // Dispatching routes to the draft's own provider ('codex'), never silently to 'claude',
    // and rolls chat.provider & chatCompanions back to 'claude' on pre-consumption failure.
    await assert.rejects(()=>runner.dispatchQueue(chat.id,row.id,held.revision),/offline/);
    assert.deepEqual(probed,['codex','codex']);
    assert.equal(store.messages(chat.id).length,0);
    assert.equal(store.queue.get(chat.id,row.id).provider,'codex');
    assert.equal(store.queue.get(chat.id,row.id).state,'held');
    assert.equal(store.chat(chat.id).provider,'claude');
    assert.equal(store.setting('world.chatCompanions')[chat.id],'c_claude');
  }finally{await runner.close();store.close();}
});

for(const provider of ['codex','claude'])test('a placeholder survives failed queued '+provider+' launch and clears on acceptance',async()=>{
  const store=new Store(':memory:');
  let offline=true;
  const runner=new Runner(store,{...registry,probe:async id=>{
    assert.equal(id,provider);
    assert.equal(store.chat(chat.id).options.placeholderProvider,undefined);
    if(offline)throw Error('fixture offline');
    return {loggedIn:true};
  }},()=>{},{[provider]:async({emit})=>emit({type:'replace',text:'Queued reply'})});
  const original={placeholderProvider:true,...selected(provider)};
  const chat=store.newChat({provider:'codex',project_bound:1,workspace:process.cwd(),options:original});
  try{
    // No option changes are needed when the selected queue target is the placeholder's own provider.
    const row=store.queue.add(chat.id,{provider,text:'Queued direct turn',clientId:'first-direct'});
    await assert.rejects(runner.dispatchQueue(chat.id),/fixture offline/);
    assert.equal(store.chat(chat.id).provider,'codex');
    assert.deepEqual(store.chat(chat.id).options,original);
    assert.deepEqual(store.messages(chat.id),[]);
    const held=store.queue.get(chat.id,row.id);
    assert.equal(held.state,'held');
    offline=false;
    const accepted=await runner.dispatchQueue(chat.id,held.id,held.revision);
    await accepted.done;
    assert.equal(store.chat(chat.id).provider,provider);
    assert.equal(store.chat(chat.id).options.placeholderProvider,undefined);
    assert.equal(store.messages(chat.id).at(-1).content,'Queued reply');
    assert.deepEqual(store.queue.list(chat.id),[]);
  }finally{await runner.close();store.close();}
});

test('a first direct turn clears its placeholder without a companion gear',async()=>{
  const store=new Store(':memory:');
  const runner=new Runner(store,registry,()=>{},{codex:async({emit})=>emit({type:'replace',text:'Direct reply'})});
  try{
    const chat=store.newChat({provider:'codex',project_bound:1,workspace:process.cwd(),
      options:{placeholderProvider:true,...selected()}});
    const background=await runner.start(chat.id,'Background turn',[],{background:true});
    await background.done;
    assert.equal(store.chat(chat.id).options.placeholderProvider,true);
    const direct=await runner.start(chat.id,'Direct turn');
    await direct.done;
    assert.equal(store.chat(chat.id).options.placeholderProvider,undefined);
    assert.equal(store.messages(chat.id).at(-1).content,'Direct reply');
  }finally{await runner.close();store.close();}
});

test('queued chat items switch provider, model, effort and companion per item in FIFO order and guard steer',async()=>{
  const store=new Store(':memory:'),release=gate(),calls=[],steered=[];
  const modelCatalog={
    codex:{source:'cli',models:[
      {id:'gpt-5.3',label:'GPT-5.3',effort:{choices:[{value:'low',label:'低'},{value:'high',label:'高'}]}},
      {id:'gpt-5.4',label:'GPT-5.4',effort:{choices:[{value:'medium',label:'中'},{value:'high',label:'高'}]}}
    ]},
    claude:{source:'cli',models:[
      {id:'claude-opus-4-6',label:'Opus 4.6',effort:{choices:[{value:'medium',label:'中'},{value:'high',label:'高'}]}},
      {id:'claude-sonnet-4-6',label:'Sonnet 4.6',effort:{choices:[{value:'medium',label:'中'}]}}
    ]},
    deepseek:{source:'cli',models:[{id:'deepseek-reasoner',label:'Reasoner',provider:'direct'}]}
  };
  const richRegistry={...registry,models:async id=>modelCatalog[id]||{source:'cli',models:[]}};
  const makeImpl=provider=>async({emit,setControl,prompt,options})=>{
    calls.push({provider,model:options.model||'',effort:options.effort||'',service:options.provider||'',prompt});
    setControl({inputMode:provider==='codex'?'steer':'queue',steer:async text=>{steered.push(text);return {delivery:'accepted'};},stop:release.resolve});
    if(calls.length===1)await release.promise;
    emit({type:'replace',text:`reply-${provider}-${calls.length}`});
  };
  const runner=new Runner(store,richRegistry,()=>{},{codex:makeImpl('codex'),claude:makeImpl('claude'),deepseek:makeImpl('deepseek')});
  try{
    const chat=store.newChat({provider:'codex',workspace:process.cwd(),options:{codex:{model:'gpt-5.3',effort:'low'}}});
    const initial=await runner.start(chat.id,'first codex');
    await until(()=>runner.state(chat.id)?.inputReady);
    assert.equal(runner.state(chat.id).model,'gpt-5.3');
    assert.equal(runner.state(chat.id).effort,'low');

    const qClaude=runner.enqueue(chat.id,{text:'ask claude',clientId:'q-claude',runId:initial.id,provider:'claude',options:{model:'claude-opus-4-6',effort:'high'},companion:{id:'default_claude',name:'Claude'}}).queued;
    const qCodexNew=runner.enqueue(chat.id,{text:'ask codex 5.4',clientId:'q-codex-new',runId:initial.id,provider:'codex',options:{model:'gpt-5.4',effort:'medium'}}).queued;
    const qDeepSeek=runner.enqueue(chat.id,{text:'ask deepseek',clientId:'q-ds',runId:initial.id,provider:'deepseek',options:{model:'deepseek-reasoner',provider:'direct'}}).queued;
    const qSame=runner.enqueue(chat.id,{text:'steer same codex',clientId:'q-same',runId:initial.id,provider:'codex',options:{model:'gpt-5.3',effort:'low'}}).queued;

    // Cross-provider and cross-model items cannot steer the running Codex turn.
    await assert.rejects(()=>runner.steerQueued(chat.id,qClaude.id,{revision:qClaude.revision,runId:initial.id}),/其他工具/);
    await assert.rejects(()=>runner.steerQueued(chat.id,qCodexNew.id,{revision:qCodexNew.revision,runId:initial.id}),/模型设置/);
    // Matching provider + model + effort steers normally.
    await runner.steerQueued(chat.id,qSame.id,{revision:qSame.revision,runId:initial.id});
    assert.deepEqual(steered,['steer same codex']);

    // Edit qDeepSeek target inline from deepseek -> claude sonnet before release.
    const edited=runner.editQueued(chat.id,qDeepSeek.id,{revision:qDeepSeek.revision,text:'ask claude sonnet instead',target:{mode:'chat',provider:'claude',options:{model:'claude-sonnet-4-6',effort:'medium'},companion:{id:'default_claude',name:'Claude'}}});
    const updatedRow=edited.queue.find(r=>r.id===qDeepSeek.id);
    assert.equal(updatedRow.provider,'claude');
    assert.equal(updatedRow.details.options.model,'claude-sonnet-4-6');

    release.resolve();
    await until(()=>calls.length===4&&!runner.active.has(chat.id));
    assert.deepEqual(calls.map(c=>[c.provider,c.model,c.effort]),[
      ['codex','gpt-5.3','low'],
      ['claude','claude-opus-4-6','high'],
      ['codex','gpt-5.4','medium'],
      ['claude','claude-sonnet-4-6','medium']
    ]);
    assert.equal(store.chat(chat.id).provider,'claude');
    assert.equal(store.chat(chat.id).options.claude.model,'claude-sonnet-4-6');
    assert.equal(store.setting('world.chatCompanions')[chat.id],'default_claude');
    assert.equal(store.queue.list(chat.id).length,0);
    // Original clientId remains idempotent after edited target delivery.
    assert.equal(runner.enqueue(chat.id,{text:'ask deepseek',clientId:'q-ds',provider:'deepseek',options:{model:'deepseek-reasoner',provider:'direct'}}).queued.state,'delivered');
  }finally{release.resolve();await runner.close();store.close();}
});

test('queue HTTP actions enforce token, chat, revision and native steer capability',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-api-')),release=gate();let steers=0;
  const hub=createHub({port:0,dataDir:folder,registry,implementations:{codex:async({setControl})=>{setControl({inputMode:'steer',steer:async()=>{steers++;return {delivery:'accepted'};},stop:release.resolve});await release.promise;}}});
  try{
    const port=await hub.listen(),base='http://127.0.0.1:'+port,chat=hub.store.newChat({provider:'codex',workspace:process.cwd(),options:selected()}),other=hub.store.newChat({provider:'codex',workspace:process.cwd()}),initial=await hub.runner.start(chat.id,'initial');
    await until(()=>hub.runner.state(chat.id).inputReady);const url=base+'/api/chats/'+chat.id+'/queue',headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};
    const send=(path,method,data,head=headers)=>fetch(path,{method,headers:head,body:data?JSON.stringify(data):undefined});
    assert.equal((await send(url,'POST',{text:'test',clientId:'one',runId:initial.id},{})).status,401);
    assert.equal((await send(url,'POST',{text:'test',clientId:'one',runId:initial.id},{...headers,Origin:'https://evil.example'})).status,403);
    const response=await send(url,'POST',{text:'test',clientId:'one',runId:initial.id});assert.equal(response.status,202);const row=(await response.json()).queued;assert.equal(steers,0);
    assert.equal((await send(base+'/api/chats/'+other.id+'/queue/'+row.id,'DELETE',{revision:0})).status,404);
    assert.equal((await send(url+'/'+row.id,'PATCH',{text:'edited',revision:99})).status,409);
    const edit=await send(url+'/'+row.id,'PATCH',{text:'edited',revision:0});assert.equal(edit.status,200);
    assert.equal((await send(url+'/'+row.id+'/steer','POST',{revision:1,runId:initial.id})).status,200);assert.equal(steers,1);assert.equal(hub.runner.state(chat.id).id,initial.id);
    assert.equal((await send(url,'GET')).status,200);
  }finally{release.resolve();await hub.close();}
});

test('late queue snapshots cannot restore deleted entries and queued question answers reappear after removal',async()=>{
  const context=vm.createContext({});vm.runInContext(await readFile(new URL('../public/live.js',import.meta.url),'utf8'),context);vm.runInContext(await readFile(new URL('../public/questions.js',import.meta.url),'utf8'),context);
  const question='Which mode?\n- A\n- B',message={id:'assistant',role:'assistant',status:'complete',content:question,details:{}},questions=context.StarportQuestions.extract(question),state={chat:{id:'chat'},messages:[message],queue:[],queueVersion:0,run:null,active:[]};
  const row={id:'q',details:{replyTo:{messageId:message.id,questions:[questions[0].id]}}};
  context.StarportLive.applyUpdate(state,{chatId:'chat',queue:[row],queueVersion:1});assert.equal(context.StarportQuestions.latest(state).questions.length,0);
  context.StarportLive.applyUpdate(state,{chatId:'chat',queue:[],queueVersion:2});context.StarportLive.applyUpdate(state,{chatId:'chat',queue:[row],queueVersion:1});
  assert.equal(state.queue.length,0);assert.equal(context.StarportQuestions.latest(state).questions.length,1);
});

test('live queue state tracks metadata-only pauses and ignores stale snapshots',async()=>{
  const context=vm.createContext({});
  vm.runInContext(await readFile(new URL('../public/live.js',import.meta.url),'utf8'),context);
  const state={chat:{id:'chat'},messages:[],queue:[],queueVersion:0};
  const queue=[{id:'q',state:'editing'}];
  const apply=(queueVersion,metadata)=>context.StarportLive.applyUpdate(state,{chatId:'chat',queue,queueVersion,...metadata});
  apply(1,{queuePaused:false});
  assert.equal(apply(2,{queuePaused:true,queuePauseReason:'当前任务已停止'}).currentChanged,true);
  apply(1,{queuePaused:false,queuePauseReason:null});
  assert.equal(state.queuePaused,true);
  assert.equal(state.queuePauseReason,'当前任务已停止');
  assert.equal(apply(3,{queuePaused:false}).currentChanged,true);
  assert.equal(state.queuePauseReason,null);
  apply(2,{queuePaused:true,queuePauseReason:'当前任务已停止'});
  assert.equal(state.queuePaused,false);
  context.StarportLive.applyUpdate(state,{chatId:'chat',queue:[{id:'q',state:'held'}],queueVersion:4});
  assert.equal(state.queuePaused,true);
  assert.equal(state.queuePauseReason,null);
});

test('queue UI collapses to a single preview header bar and persists collapsed state across updates',async()=>{
  const store=new Map();
  const makeNode=(tag,attrs={},children=[])=>{
    const classes=new Set(),attrMap=new Map(),node={
      tag,attrs,children:[],hidden:false,dataset:{},textContent:attrs.text||'',
      classList:{toggle:(c,on)=>on?classes.add(c):classes.delete(c),has:c=>classes.has(c)},
      setAttribute:(k,v)=>attrMap.set(k,String(v)),getAttribute:k=>attrMap.get(k),
      append:(...items)=>node.children.push(...items),appendChild:item=>node.children.push(item),
      replaceChildren:(...items)=>{node.children=[...items];},
      replaceChild:(next,old)=>{node.children[node.children.indexOf(old)]=next;},
      addEventListener:()=>{},
      focus:()=>{},
      contains:()=>false,querySelectorAll:sel=>{
        const out=[],walk=n=>{for(const c of n.children||[]){if(c&&typeof c==='object'){if(sel==='.queue-item'&&c.attrs?.class==='queue-item')out.push(c);walk(c);}}};
        walk(node);return out;
      }
    };
    if(attrs.class)for(const c of String(attrs.class).split(/\s+/))if(c)classes.add(c);
    for(const [k,v] of Object.entries(attrs)){if(k!=='class'&&k!=='text')attrMap.set(k,String(v));}
    for(const c of Array.isArray(children)?children:[children])if(c)node.children.push(c);
    return node;
  };
  const context=vm.createContext({
    document:{activeElement:null,createElementNS:(_ns,tag)=>makeNode(tag)},
    localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v))}
  });
  vm.runInContext(await readFile(new URL('../public/queue.js',import.meta.url),'utf8'),context);
  const root=makeNode('section');
  const t=(s,v={})=>s.replace(/\{(\w+)\}/g,(_,k)=>String(v[k]??''));
  const state={chat:{id:'c1'},run:{id:'r1',inputMode:'queue',inputReady:false},queue:[{id:'q1',state:'queued',revision:0,content:'第一条排队消息',details:{attachments:[{id:'a1'}]}}]};
  const opts={state,el:makeNode,t,language:'zh',action:async()=>{},onError:()=>{}};
  const toggle=()=>root.children[0].children.find(node=>node.attrs.class==='queue-toggle');
  context.StarportQueue.render(root,opts);
  assert.equal(root.hidden,false);
  assert.equal(root.classList.has('collapsed'),false);
  assert.equal(root.querySelectorAll('.queue-item').length,1);
  assert.equal(toggle().getAttribute('aria-expanded'),'true');
  toggle().onclick();
  assert.equal(root.classList.has('collapsed'),true);
  assert.equal(store.get('starport-queue-collapsed'),'1');
  assert.equal(root.querySelectorAll('.queue-item').length,0);
  assert.equal(toggle().getAttribute('aria-expanded'),'false');
  const preview=toggle().children[0].children.find(n=>n.attrs?.class==='queue-preview');
  assert.match(preview.textContent,/第一条排队消息.*1 个附件/);
  state.queue=[...state.queue,{id:'q2',state:'queued',revision:0,content:'第二条排队消息',details:{}}];
  context.StarportQueue.render(root,opts);
  assert.equal(root.classList.has('collapsed'),true);
  assert.equal(root.querySelectorAll('.queue-item').length,0);
  toggle().onclick();
  assert.equal(root.classList.has('collapsed'),false);
  assert.equal(root.querySelectorAll('.queue-item').length,2);

  // A collaboration at work has no chat run of its own: its drafts wait for it with edit and delete only.
  const labels=node=>[node.textContent||'',...(node.children||[]).flatMap(labels)].filter(Boolean);
  state.run=null;state.collabRunning=true;
  context.StarportQueue.render(root,opts);
  const [firstItem]=root.querySelectorAll('.queue-item');
  const actions=labels(firstItem).filter(text=>['修改','删除','发送','引导'].includes(text));
  assert.deepEqual(actions,['修改','删除']);
  assert.ok(!labels(firstItem).includes('当前协作完成后发送'));
  state.collabRunning=false;
  context.StarportQueue.render(root,opts);
  assert.ok(!labels(root.querySelectorAll('.queue-item')[0]).includes('发送'));
  assert.ok(!labels(root.querySelectorAll('.queue-item')[0]).includes('引导'));
});

test('queue UI renders target badges, gates steer per row, and edits target model/architecture inline',async()=>{
  const makeNode=(tag,attrs={},children=[])=>{
    const classes=new Set(),attrMap=new Map(),node={
      tag,attrs,children:[],hidden:false,dataset:{},textContent:attrs.text||'',value:attrs.value??'',disabled:!!attrs.disabled,
      classList:{toggle:(c,on)=>on?classes.add(c):classes.delete(c),has:c=>classes.has(c)},
      setAttribute:(k,v)=>attrMap.set(k,String(v)),getAttribute:k=>attrMap.get(k),
      append:(...items)=>node.children.push(...items),appendChild:item=>node.children.push(item),
      replaceChildren:(...items)=>{node.children=[...items];},
      replaceChild:(next,old)=>{node.children[node.children.indexOf(old)]=next;},
      addEventListener:()=>{},
      focus:()=>{},
      contains:()=>false,
      querySelector:sel=>{
        const hits=node.querySelectorAll(sel);return hits[0]||null;
      },
      querySelectorAll:sel=>{
        const out=[],walk=n=>{for(const c of n.children||[]){if(c&&typeof c==='object'){
          const cls=(c.attrs?.class||'').split(/\s+/);
          if((sel.startsWith('.')&&cls.includes(sel.slice(1)))||c.tag===sel)out.push(c);
          walk(c);
        }}};
        walk(node);return out;
      }
    };
    if(attrs['data-queue-id'])node.dataset.queueId=attrs['data-queue-id'];
    if(attrs.class)for(const c of String(attrs.class).split(/\s+/))if(c)classes.add(c);
    for(const [k,v] of Object.entries(attrs)){if(k!=='class'&&k!=='text')attrMap.set(k,String(v));}
    for(const c of Array.isArray(children)?children:[children])if(c)node.children.push(c);
    return node;
  };
  const context=vm.createContext({
    document:{activeElement:null,createElementNS:(_ns,tag)=>makeNode(tag)},
    localStorage:{getItem:()=>'0',setItem:()=>{}}
  });
  vm.runInContext(await readFile(new URL('../public/queue.js',import.meta.url),'utf8'),context);
  const root=makeNode('section');
  const t=(s,v={})=>s.replace(/\{(\w+)\}/g,(_,k)=>String(v[k]??''));
  const labels=node=>[node.textContent||'',...(node.children||[]).flatMap(labels)].filter(Boolean);
  const actions=[];
  const state={
    chat:{id:'c1'},
    run:{id:'r1',provider:'codex',model:'gpt-5.3',effort:'low',inputMode:'steer',inputReady:true,steerableQueueIds:['q1']},
    queue:[
      {id:'q1',chat_id:'c1',provider:'codex',state:'queued',revision:0,content:'same codex',details:{options:{model:'gpt-5.3',effort:'low'}}},
      {id:'q2',chat_id:'c1',provider:'claude',state:'queued',revision:0,content:'switch to claude',details:{options:{model:'claude-opus-4-6',effort:'high'},companion:{id:'c_cl',name:'Claude'}}},
      {id:'q3',chat_id:'c1',provider:'codex',state:'queued',revision:0,content:'run all hands',details:{collab:{mountId:'cm_all',collabId:'builtin_all_hands'}}},
      {id:'q4',chat_id:'c1',provider:'codex',state:'queued',revision:0,content:'read-only target',details:{options:{model:'gpt-5.3',effort:'low',sandbox:'read-only'}}}
    ]
  };
  const choices={
    collabs:[{mountId:'cm_all',collabId:'builtin_all_hands',name:'伙计们！出动！'}],
    workflows:[{mountId:'wf_1',workflowId:'w1',name:'回归检查'}],
    companions:[{id:'c_cl',name:'Claude',provider:'claude',model:'claude-opus-4-6',effort:'high'}],
    providers:[{id:'codex',name:'Codex'},{id:'claude',name:'Claude'}],
    getModels:pid=>pid==='claude'?{models:[{id:'claude-opus-4-6',label:'Opus 4.6',effort:{choices:[{value:'high',label:'高'},{value:'medium',label:'中'}]}}]}:{models:[{id:'gpt-5.3',label:'GPT-5.3'}]},
    fetchModels:async()=>null,
    defaultOptions:()=>({})
  };
  const opts={
    state,el:makeNode,t,language:'zh',
    describeTarget:row=>row.details?.collab?'协作 · 伙计们！出动！':`对话 · ${row.details?.companion?.name||row.provider}${row.details?.options?.model?' · '+row.details.options.model:''}`,
    targetChoices:()=>choices,
    onError:err=>{throw err;},
    action:async(type,row,payload)=>{
      actions.push({type,id:row.id,payload});
      if(type==='begin-edit'){
        const idx=state.queue.findIndex(r=>r.id===row.id);
        state.queue[idx]={...state.queue[idx],state:'editing',revision:row.revision+1};
      }
      return {queue:state.queue};
    }
  };
  context.StarportQueue.render(root,opts);
  const items=root.querySelectorAll('.queue-item');
  assert.equal(items.length,4);
  assert.ok(labels(items[0]).includes('引导'),'matching provider+model+effort can steer');
  assert.ok(!labels(items[1]).includes('引导'),'cross-provider item hides steer');
  assert.ok(!labels(items[2]).includes('引导'),'collab item hides steer');
  assert.ok(!labels(items[3]).includes('引导'),'matching model settings do not override server eligibility');
  assert.match(labels(items[1]).join(' '),/对话 · Claude · claude-opus-4-6/);
  assert.match(labels(items[2]).join(' '),/协作 · 伙计们！出动！/);

  // Click 修改 on q2 (Claude chat) and switch its target to 协作 · 伙计们！出动！
  const editBtn=items[1].querySelectorAll('button').find(b=>b.textContent==='修改');
  await editBtn.onclick();
  const editingItem=root.querySelectorAll('.queue-item')[1];
  const selects=editingItem.querySelectorAll('.queue-target-select');
  assert.ok(selects.length>=3,'mode, companion/provider, model selects rendered');
  selects[0].value='collab:cm_all';
  selects[0].onchange();
  const updatedItem=root.querySelectorAll('.queue-item')[1];
  const saveBtn=updatedItem.querySelectorAll('button').find(b=>b.textContent==='保存');
  await saveBtn.onclick();
  const saveAction=actions.find(a=>a.type==='edit');
  assert.deepEqual(JSON.parse(JSON.stringify(saveAction.payload)),{text:'switch to claude',attachments:[],target:{mode:'collab',collab:{mountId:'cm_all'}}});

  const pilot={id:'pilot',name:'Pilot',provider:'codex',gearId:'remote',gears:[
    {id:'first',name:'First',provider:'codex',model:'local'},
    {id:'remote',name:'Remote',provider:'deepseek',model:'reasoner',effort:'high',service:'direct'}
  ]};
  choices.companions.push(pilot);
  const switchBack=async id=>{
    context.StarportQueue.render(root,opts);
    const item=()=>root.querySelectorAll('.queue-item').find(node=>node.dataset.queueId===id);
    const button=label=>item().querySelectorAll('button').find(node=>node.textContent===label);
    await button('修改').onclick();
    const mode=item().querySelectorAll('select')[0];
    mode.value='chat';mode.onchange();
    const selects=item().querySelectorAll('select').map(node=>node.value);
    await button('保存').onclick();
    return {selects,target:JSON.parse(JSON.stringify(actions.at(-1).payload.target))};
  };
  const collab=await switchBack('q3');
  assert.deepEqual(collab.selects,['chat','comp:pilot','remote']);
  assert.deepEqual(collab.target,{mode:'chat',provider:'deepseek',options:{model:'reasoner',effort:'high',provider:'direct'},
    companion:{id:'pilot',name:'Pilot',gearId:'remote',gearName:'Remote'}});
  // A workflow whose stored provider has no room companion falls back to the first companion.
  choices.companions=[pilot];
  state.queue.push({id:'q5',chat_id:'c1',provider:'claude',state:'held',revision:0,content:'workflow',
    details:{workflow:{mountId:'wf_1',workflowId:'w1'}}});
  const workflow=await switchBack('q5');
  assert.deepEqual(workflow,collab);
  choices.companions=[];
  state.queue.push({...state.queue.at(-1),id:'q6'});
  const bare=await switchBack('q6');
  assert.equal(bare.selects[1],'prov:claude');
  assert.equal(bare.target.companion,null);
});

test('attachment edits preserve the original receipt and cross-provider gear through dispatch',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-gear-'));
  const release=gate();
  const hub=createHub({port:0,mobilePort:0,dataDir:folder,registry:{...registry,models:async()=>({source:'cli',models:[{id:'sonnet',effort:{choices:[{value:'high'}]}}]})},implementations:{
    codex:async()=>release.promise,claude:async({emit})=>emit({type:'replace',text:'done'})
  }});
  t.after(async()=>{release.resolve();await hub.close();await (await import('node:fs/promises')).rm(folder,{recursive:true,force:true});});
  const {runner,store,workflows}=hub,chat=store.newChat({provider:'codex',workspace:folder,options:selected()});
  const comp=workflows.createCompanion({name:'Pilot',provider:'codex',gears:[
    {id:'local',name:'Local',provider:'codex',model:'gpt-5'},
    {id:'away',name:'Away',provider:'claude',model:'sonnet',effort:'high'}
  ]});
  await runner.start(chat.id,'initial');
  const port=await hub.listen();
  const file=async name=>{
    const res=await fetch('http://127.0.0.1:'+port+'/api/attachments',{method:'POST',headers:{
      'Content-Type':'application/json','X-Hub-Token':hub.token
    },body:JSON.stringify({name,data:Buffer.from(name).toString('base64')})});
    assert.ok(res.ok);return (await res.json()).id;
  };
  const one=await file('one.txt'),two=await file('two.txt');
  const row=runner.enqueue(chat.id,{clientId:'gear',text:'original',attachments:[one],provider:'claude',
    options:{model:'sonnet',effort:'high'},companion:{id:comp.id,gearId:'away'}}).queued;
  const current=()=>store.queue.get(chat.id,row.id);
  const edit=data=>runner.editQueued(chat.id,row.id,{revision:current().revision,...data});
  const ids=()=>current().details.attachments?.map(a=>a.id);
  assert.deepEqual(current().details.companion,{id:comp.id,name:'Pilot',gearId:'away',gearName:'Away'});
  edit({text:'text only'});assert.deepEqual(ids(),[one]);
  edit({attachments:[one,two],text:''});assert.deepEqual(ids(),[one,two]);assert.ok(current().content);
  assert.throws(()=>edit({attachments:['missing']}));assert.deepEqual(ids(),[one,two]);
  edit({attachments:[two]});assert.deepEqual(ids(),[two]);
  edit({attachments:[]});assert.equal(ids(),undefined);
  assert.equal(current().details.inputHash,row.details.inputHash);
  release.resolve();
  await until(()=>!runner.active.has(chat.id)&&!current());
  const reply=store.messages(chat.id).at(-1);
  assert.equal(reply.provider,'claude');assert.equal(reply.details.replyAuthor.gearName,'Away');
  store.updateChat(chat.id,{provider:'codex',options:{codex:{model:'gpt-5'}}});
  const direct=await runner.start(chat.id,'direct',[],{companionId:comp.id});
  assert.equal(direct.assistant.details.replyAuthor.gearName,'Local');
  await runner.active.get(chat.id)?.done;
  store.updateChat(chat.id,{options:{codex:{model:'custom-config'}}});
  await assert.rejects(runner.start(chat.id,'custom',[],{companionId:comp.id}),{status:409});
  workflows.setMemberConfig('default',comp.id,{model:'custom-config'});
  await assert.rejects(runner.start(chat.id,'legacy override',[],{companionId:comp.id}),{status:409});
  assert.equal(workflows.lastDirectGearIds().default[comp.id],'local');
});


test('direct gear identity follows HTTP acceptance per project, independent of completion and browsing', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'starport-direct-gear-'));
  const slow = gate();
  let launches=0;
  const hub = createHub({port:0,mobilePort:0,dataDir:folder,registry,implementations:{
    codex:async ({emit}) => { if(++launches===1)await slow.promise; emit({type:'replace',text:'done'}); }
  }});
  t.after(async()=>{slow.resolve();await hub.close();await (await import('node:fs/promises')).rm(folder,{recursive:true,force:true});});
  const {workflows,store,runner}=hub;
  const buddy=workflows.createCompanion({name:'Twins',provider:'codex',gearVersion:2,gears:[
    {id:'first',name:'First',provider:'codex',model:'same'},
    {id:'second',name:'Second',provider:'codex',model:'same'}]});
  const project=store.workbench.create({name:'second project',workspaces:[folder]});
  const newChat=()=>store.newChat({provider:'codex',workspace:folder,options:{codex:{model:'same'}}});
  const first=newChat(),second=newChat(),other=store.newChat({project_id:project.id,project_bound:1,world_visible:0,provider:'codex',workspace:folder});
  const port=await hub.listen();
  const base='http://127.0.0.1:'+port+'/api/';
  const headers={'Content-Type':'application/json','X-Hub-Token':hub.token};
  const send=(chat,gearId,requestId)=>fetch(base+'chats/'+chat.id+'/messages',{
    method:'POST',headers,body:JSON.stringify({text:'pick',companionId:buddy.id,gearId,requestId})
  });
  const memory=async()=>(await (await fetch(base+'workflows/state?surface=workbench',{headers})).json()).lastDirectGearIds;
  const accepted=async(chat,id,requestId)=>{
    const response=await send(chat,id,requestId);
    const data=await response.json();
    assert.equal(response.status,202,JSON.stringify(data));
    return data;
  };
  const a=await accepted(first,'first','first-turn');
  assert.equal(a.assistant.details.replyAuthor.gearName,'First');
  const b=await accepted(second,'second','second-turn');
  assert.equal(b.assistant.details.replyAuthor.gearName,'Second');
  assert.equal((await send(second,'first','second-turn')).status,409);
  await runner.active.get(second.id)?.done;
  assert.ok(runner.active.has(first.id));
  assert.equal(store.lastAssistant(second.id).status,'complete');
  assert.equal((await memory()).default[buddy.id],'second');
  await accepted(other,'first','other-room');
  await runner.active.get(other.id)?.done;
  workflows.setMemberConfig('default',buddy.id,{gearId:'first'});
  slow.resolve();await runner.active.get(first.id)?.done;
  assert.equal((await memory()).default[buddy.id],'first');
  assert.equal((await memory())[project.id][buddy.id],'first');
  const dispatch=await runner.start(second.id,'workflow',[],{companionId:buddy.id,dispatchStep:{runId:'test'}});
  await dispatch.done;
  assert.equal((await memory()).default[buddy.id],'first');
  const bad=await send(second,'missing','bad-gear');
  assert.equal(bad.status,409);
  assert.equal((await memory()).default[buddy.id],'first');
});

test('a deleted queued gear cannot dispatch to its identical twin and keeps attachments and original target', async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-deleted-gear-')), release=gate();
  const hub=createHub({port:0,mobilePort:0,dataDir:folder,registry,implementations:{
    codex:async({emit})=>{await release.promise;emit({type:'replace',text:'done'});}
  }});
  t.after(async()=>{release.resolve();await hub.close();await (await import('node:fs/promises')).rm(folder,{recursive:true,force:true});});
  const {store,runner,workflows}=hub;
  const chat=store.newChat({provider:'codex',workspace:folder,options:{codex:{model:'same'}}});
  const companion=workflows.createCompanion({name:'Pilot',provider:'codex',gearVersion:2,gears:[
    {id:'a',name:'Twin',provider:'codex',model:'same'},{id:'b',name:'🚀'.repeat(48),provider:'codex',model:'same'}]});
  const initial=await runner.start(chat.id,'working');
  const port=await hub.listen();
  const response=await fetch('http://127.0.0.1:'+port+'/api/attachments',{method:'POST',headers:{
    'Content-Type':'application/json','X-Hub-Token':hub.token
  },body:JSON.stringify({name:'note.txt',data:Buffer.from('attached').toString('base64')})});
  const {id:attachment}=await response.json();
  const queued=runner.enqueue(chat.id,{text:'saved text',clientId:'queue-gear',provider:'codex',options:{model:'same'},
    companion:{id:companion.id,gearId:'b'},attachments:[attachment]}).queued;
  assert.equal(queued.details.companion.gearName,'🚀'.repeat(48));
  assert.throws(()=>runner.enqueue(chat.id,{text:'saved text',clientId:'queue-gear',provider:'codex',options:{model:'same'},
    companion:{id:companion.id,gearId:'a'},attachments:[attachment]}),/另一条消息/);
  workflows.updateCompanion(companion.id,{gears:[companion.gears[0]]});
  release.resolve();await initial.done;
  await until(()=>store.queue.get(chat.id,queued.id)?.state==='held');
  const held=store.queue.get(chat.id,queued.id);
  assert.equal(held.content,'saved text');
  assert.equal(held.details.attachments[0].id,attachment);
  assert.deepEqual(held.details.companion,queued.details.companion);
  assert.equal(store.messages(chat.id).length,2);
  workflows.updateCompanion(companion.id,{gears:[]});
  store.setSetting('world.chatCompanions',{[chat.id]:companion.id});
  await assert.rejects(runner.start(chat.id,'empty'),/请选择模型/);
  await assert.rejects(runner.dispatchQueue(chat.id,held.id,held.revision),/请选择模型/);
  assert.equal(store.queue.get(chat.id,queued.id).state,'held');
  await assert.rejects(runner.start(chat.id,'empty',[],{companionId:null}),/请选择模型/);
  store.setSetting('world.chatCompanions',{});
  const bare=await runner.start(chat.id,'raw',[],{companionId:null});
  await bare.done;
  assert.equal(bare.assistant.details.replyAuthor,undefined);
});


test('HTTP queue creation and target edits reject foreign tuning and recheck the current gear on dispatch',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-target-')),release=gate();
  const seen=[];
  const hub=createHub({port:0,mobilePort:0,dataDir:folder,registry,implementations:{
    codex:async({options,goalObjective,emit})=>{
      seen.push([goalObjective,options.model]);
      if(goalObjective==='busy')await release.promise;
      emit({type:'replace',text:'done'});
    }
  }});
  t.after(async()=>{release.resolve();await hub.close();await (await import('node:fs/promises')).rm(folder,{recursive:true,force:true});});
  const {store,workflows}=hub,room=store.group('Room override');
  const buddy=workflows.createCompanion({name:'Solo',provider:'codex',gearVersion:2,gears:[
    {id:'only',name:'Only',model:'new-model',provider:'codex'}]});
  workflows.addMember(room.id,buddy.id);
  const chat=store.newChat({provider:'codex',group_id:room.id,workspace:folder,options:{codex:{model:'foreign-model'}}});
  const port=await hub.listen(),root='http://127.0.0.1:'+port+'/api/chats/'+chat.id;
  const call=async(path,method,data)=>fetch(root+path,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
  const target=model=>({provider:'codex',options:{model},companion:{id:buddy.id}});
  const rejected=async response=>{assert.equal(response.status,409);assert.match((await response.json()).error,/档位|模型/);};
  await rejected(await call('/messages','POST',{text:'foreign direct',companionId:buddy.id}));
  assert.equal(store.messages(chat.id).length,0);
  await rejected(await call('/queue','POST',{text:'foreign queued',clientId:'invalid',...target('foreign-model')}));
  assert.equal(store.queue.list(chat.id).length,0);
  const initial=await call('/messages','POST',{text:'busy',companionId:null});
  assert.equal(initial.status,202);
  const raw=await call('/queue','POST',{text:'bare tool',clientId:'raw',...target('foreign-model'),companion:null});
  assert.equal(raw.status,202);
  const named=await call('/queue','POST',{text:'named',clientId:'named',...target('new-model')});
  assert.equal(named.status,202);
  const {queued}=await named.json(),path='/queue/'+queued.id;
  assert.equal(queued.details.companion.gearId,'only');
  for(const patch of [target('foreign-model'),{options:{model:'foreign-model'}}]){
    await rejected(await call(path,'PATCH',{revision:queued.revision,text:'bad edit',target:patch}));
    assert.deepEqual(store.queue.get(chat.id,queued.id),queued);
  }
  workflows.setMemberConfig(room.id,buddy.id,{model:'room-custom'});
  await rejected(await call(path,'PATCH',{revision:queued.revision,target:target('room-custom')}));
  await rejected(await call('/queue','POST',{text:'custom',clientId:'custom',...target('room-custom')}));
  workflows.updateCompanion(buddy.id,{gears:[{...buddy.gears[0],model:'current-model'}]});
  release.resolve();
  await until(()=>store.queue.get(chat.id,queued.id)?.state==='held');
  assert.deepEqual(seen,[['busy','foreign-model'],['bare tool','foreign-model']]);
  assert.equal(workflows.lastDirectGearIds().default?.[buddy.id],undefined);
  const kept=store.queue.get(chat.id,queued.id);
  assert.equal(kept.content,'named');assert.equal(kept.details.options.model,'new-model');
  const edited=await call(path,'PATCH',{revision:kept.revision,target:target('current-model')});
  assert.equal(edited.status,200);
  const resumed=await call(path+'/send','POST',{revision:store.queue.get(chat.id,queued.id).revision});
  assert.equal(resumed.status,200);
  await until(()=>!hub.runner.active.has(chat.id));
  assert.deepEqual(seen.at(-1),['named','current-model']);
  assert.equal(store.lastAssistant(chat.id).details.replyAuthor.id,buddy.id);
  assert.equal(store.lastAssistant(chat.id).details.replyAuthor.gearName,'Only');
  assert.equal(workflows.lastDirectGearIds().default[buddy.id],'only');
});

test('a mobile retry of a cancelled queue entry is acknowledged after reopening SQLite', async t => {
  const { rm } = await import('node:fs/promises');
  const folder = await mkdtemp(join(tmpdir(), 'starport-queue-receipt-'));
  const file = join(folder, 'hub.sqlite');
  let store = new Store(file);
  t.after(async () => { store.close(); await rm(folder, { recursive: true, force: true }); });
  const chat = store.newChat({ provider: 'codex' });
  const data = { text: 'Cancelled mobile message', clientId: 'mobile-' + 'a'.repeat(32) };
  const accepted = store.queue.add(chat.id, data);
  store.queue.remove(chat.id, accepted.id, accepted.revision);
  store.close();
  store = new Store(file);
  const retried = store.queue.add(chat.id, data);
  assert.deepEqual(retried, { id: accepted.id, state: 'accepted' });
  assert.deepEqual(store.queue.list(chat.id), []);
  assert.throws(() => store.queue.add(chat.id, { ...data, text: 'Different request' }), /标识/);
});

test('a mobile retry cannot resurrect a queued message replaced by edit and resend', async () => {
  const f = fixture();
  try {
    const data = { text: 'Original mobile message', clientId: 'mobile-' + 'b'.repeat(32) };
    const { queued } = f.runner.enqueue(f.chat.id, data);
    await until(() => f.calls.length === 1);
    f.release.resolve();
    await until(() => !f.runner.active.has(f.chat.id));
    const original = f.store.messages(f.chat.id).find(row => row.content === data.text);
    await f.runner.editMessage(f.chat.id, original.id, { text: 'Edited replacement' });
    await until(() => f.calls.length === 2 && !f.runner.active.has(f.chat.id));
    const retry = f.runner.enqueue(f.chat.id, data);
    assert.deepEqual(retry.queued, { id: queued.id, state: 'accepted' });
    assert.deepEqual(retry.queue, []);
    assert.equal(f.store.messages(f.chat.id).some(row => row.content === data.text), false);
    assert.equal(f.calls.length, 2);
    f.runner.resolveQueueTarget = () => { throw new Error('Original target is unavailable'); };
    assert.deepEqual(f.runner.enqueue(f.chat.id, data).queued, retry.queued);
  } finally { await f.close(); }
});

test('queue replay only consumes the draft receipt bound at acceptance',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-queue-draft-replay-'));
  const hub=createHub({port:0,mobilePort:0,dataDir:folder,registry,muteAlerts:true,implementations:{
    codex:async({emit})=>emit({type:'replace',text:'PASS'})
  }});
  t.after(async()=>{await hub.close();await (await import('node:fs/promises')).rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:50});});
  const {store,runner,workflows}=hub;
  const port=await hub.listen();
  const reviewer=workflows.createCompanion({name:'Reviewer',provider:'codex',model:'fixture-model'}).id;
  const request=async(path,method='GET',body)=>{
    const response=await fetch('http://127.0.0.1:'+port+'/api'+path,{method,
      headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
    assert.ok(response.ok,await response.clone().text());
    return response.json();
  };
  for(const disposition of ['waiting','delivered','cancelled','truncated','interrupted'])await t.test(disposition,async()=>{
    const chat=store.newChat({project_bound:true,world_visible:false,workspace:folder});
    const mount=workflows.saveCollabMount(chat.id,{collabId:'builtin_review',assignments:{reviewer_1:reviewer}});
    const draftPath='/workbench/drafts/'+chat.id,queuePath='/chats/'+chat.id+'/queue';
    const put=(text,ordinal,baseRevision)=>request(draftPath,'PUT',{
      text,ordinal,baseRevision,clientId:'writer',opId:'op'+ordinal,appendId:'line'+ordinal,editedAt:Date.now()
    });
    await put('A',1,0);
    const first={clientId:'message',text:'A',collab:{mountId:mount.id},draftReceipt:{
      clientId:'writer',opId:'op1',ordinal:1,appendId:'line1',baseRevision:0,editedAt:Date.now(),length:1
    }};
    runner.dispatching.add(chat.id);
    try{
      if(disposition==='interrupted'){
        runner.enqueue(chat.id,first);
        assert.equal((await request(draftPath)).draft.text,'A');
        await request(queuePath,'POST',first);
        assert.equal((await request(draftPath)).draft.text,'');
        return;
      }
      const {queued}=await request(queuePath,'POST',first);
      if(disposition==='cancelled')await request(queuePath+'/'+queued.id,'DELETE',{revision:queued.revision});
      if(disposition==='delivered'||disposition==='truncated'){
        runner.dispatching.delete(chat.id);
        const sent=await runner.dispatchQueue(chat.id,queued.id,queued.revision);
        await workflows.runs.get(sent.run)?.promise;
        if(disposition==='truncated'){
          const edit=await runner.editMessage(chat.id,sent.user.id,{text:'Replacement',collab:{mountId:mount.id}});
          await workflows.runs.get(edit.id)?.promise;
        }
      }
      const base=(await request(draftPath)).draft.revision;
      await put('B',2,base);
      const duplicate={...first,draftReceipt:{
        clientId:'writer',opId:'op2',ordinal:2,appendId:'line2',baseRevision:base,editedAt:Date.now(),length:1
      }};
      assert.equal((await request(queuePath,'POST',duplicate)).queued.id,queued.id);
      assert.equal((await request(draftPath)).draft.text,'B');
    }finally{runner.dispatching.delete(chat.id);}
  });
});
