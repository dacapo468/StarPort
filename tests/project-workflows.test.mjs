import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';
import { Workflows } from '../src/workflows.mjs';

const definition={name:'项目检查',stages:[{positions:[{id:'check',task:'检查当前结果'}]}]};
const registry={list:async()=>[],resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),record(){}};

async function fixture(t,implementation){
  const root=await mkdtemp(join(tmpdir(),'starport-project-workflow-'));
  const workspace=join(root,'project'),extra=join(root,'extra');
  await Promise.all([mkdir(workspace),mkdir(extra)]);
  const hub=createHub({port:0,mobilePort:0,dataDir:join(root,'data'),registry,implementations:{codex:implementation}});
  const base='http://127.0.0.1:'+await hub.listen();
  t.after(async()=>{await hub.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {store,workflows}=hub;
  const project=store.workbench.create({name:'项目',workspaces:[workspace,extra]});
  const other=store.workbench.create({name:'其他项目'});
  const companion=workflows.createCompanion({name:'检查员',provider:'codex',model:'test-model'});
  const workflow=workflows.createWorkflow(definition);
  const call=async(path,method='GET',data)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json','X-Hub-Token':hub.token},body:data===undefined?undefined:JSON.stringify(data)});
    const json=await response.json();
    if(!response.ok)throw Object.assign(new Error(json.error),{status:response.status});
    return json;
  };
  const mount=data=>call('/workbench/projects/'+project.id+'/mounts','POST',{workflowId:workflow.id,assignments:{check:companion.id},...data});
  const chat=(owner=project.id,overrides={})=>store.newChat({project_id:owner,project_bound:1,world_visible:0,...overrides});
  return {hub,root,store,workflows,project,other,workflow,mount,call,chat,workspace,extra};
}

test('project workflow runs open a fresh inherited chat and keep the previous conclusion',{timeout:12000},async t=>{
  const prompts=[];
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;}),firstStep=new Promise(resolve=>{started=resolve;});
  t.after(release);
  const {store,workflows,project,mount,call,workspace,extra,workflow}=await fixture(t,async({prompt,emit})=>{
    prompts.push(prompt);
    if(prompts.length===1){started();await gate;}
    emit({type:'final-answer',text:'核对数值正确'});
  });
  const attached=await mount({outputMode:'new_chat'});
  assert.equal(attached.chatId,null);
  assert.deepEqual(attached.blockers,[]);
  assert.equal(attached.ledgerPath,join(workspace,'.starport','ledgers',workflow.id));
  assert.equal(store.list('workbench').chats.length,0);
  const state=await call('/workbench/workflows/state');
  assert.equal(state.projectWorkflows,true);
  assert.deepEqual(state.mounts.map(row=>row.id),[attached.id]);
  assert.deepEqual((await call('/workflows/state')).mounts,[]);
  const path='/mounts/'+attached.id+'/run';
  const request={text:'请先核对',requestId:'new-chat-first'};
  const first=await call(path,'POST',request);
  const firstRun=workflows.running(attached.id);
  const earlyEnd=firstRun?.promise.then(()=>assert.fail(JSON.stringify(store.messageById(first.chatId,first.message.id)?.details.workflowRun)));
  await Promise.race(earlyEnd?[firstStep,earlyEnd]:[firstStep]);
  assert.deepEqual(await call(path,'POST',request),first);
  await assert.rejects(call(path,'POST',{text:'重叠运行'}),{status:409});
  assert.equal(workflows.mount(attached.id).lastMessageId,first.message.id);
  assert.equal(first.chatId,first.chat.id);
  assert.equal(first.chat.project_id,project.id);
  assert.equal(first.chat.follow_project,1);
  assert.equal(first.chat.world_visible,0);
  assert.deepEqual(first.chat.workspaces,[workspace,extra]);
  assert.match(first.chat.title,/^项目检查 · .+/);
  release();
  await firstRun.promise;
  const second=await call(path,'POST',{});
  await workflows.running(attached.id)?.promise;
  assert.notEqual(second.chatId,first.chatId);
  assert.match(prompts[1],/上次运行的结论.*\n.*核对数值正确/);
  const latest=workflows.mount(attached.id);
  assert.equal(latest.chatId,null);
  assert.equal(latest.lastChatId,second.chatId);
  assert.equal(latest.lastMessageId,second.message.id);
  assert.equal(latest.lastStatus,'done');
});

test('fixed workflow destinations survive removal as a schedule blocker and can be retargeted',async t=>{
  const {store,workflows,project,other,mount,call,chat,workspace,workflow}=await fixture(t,async({emit})=>emit({type:'final-answer',text:'完成'}));
  const selected=chat(),foreign=chat(other.id);
  await assert.rejects(mount({targetChatId:foreign.id}),{status:400});
  const fixed=await mount({outputMode:'fixed_chat',targetChatId:selected.id,enabled:true,trigger:{type:'interval',every:5,unit:'minutes'}});
  assert.equal(fixed.targetChatId,selected.id);
  await call('/workbench/chats/'+selected.id+'/project','PUT',{project_id:other.id});
  let mountRow=workflows.mount(fixed.id);
  assert.equal(mountRow.chatId,null);
  assert.equal(mountRow.targetChatMissing,true);
  assert.equal(mountRow.nextAt,fixed.nextAt);
  assert.equal(mountRow.enabled,true);
  workflows.tick(fixed.nextAt);
  assert.match(workflows.mount(fixed.id).lastNote,/固定输出对话/);
  await assert.rejects(call('/mounts/'+fixed.id+'/run','POST',{}),{status:409});
  const repaired=await call('/mounts/'+fixed.id,'PATCH',{targetChatId:null});
  assert.equal(repaired.targetChatMissing,false);
  const first=await call('/mounts/'+fixed.id+'/run','POST',{});
  await workflows.running(fixed.id)?.promise;
  assert.equal(first.chat.workspace,workspace);
  assert.equal(first.chat.title,'项目检查');
  const second=await call('/mounts/'+fixed.id+'/run','POST',{});
  await workflows.running(fixed.id)?.promise;
  assert.equal(first.chatId,second.chatId);
  assert.equal(workflows.mount(fixed.id).targetChatId,first.chatId);
  await call('/chats/'+first.chatId,'DELETE');
  mountRow=workflows.mount(fixed.id);
  assert.equal(mountRow.targetChatMissing,true);
  assert.equal(mountRow.enabled,true);
  assert.equal(workflows.ledgerView(fixed.id).path,join(workspace,'.starport','ledgers',workflow.id));
  assert.deepEqual(workflows.mounts().filter(mount=>mount.projectId===project.id).map(row=>row.id),[fixed.id]);
  await call('/workbench/projects/'+project.id,'DELETE');
  assert.equal(workflows.mount(fixed.id),null);
  assert.ok(store.chat(selected.id));
});

test('deleting a project stops a running project workflow and removes its mount', {timeout:12000},async t=>{
  let started;
  const stepStarted=new Promise(resolve=>{started=resolve;});
  const {project,store,workflows,mount,call}=await fixture(t,async({signal})=>{
    started();
    if(!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  });
  const attached=await mount({outputMode:'new_chat'});
  const response=await call('/mounts/'+attached.id+'/run','POST',{});
  const run=workflows.running(attached.id);
  await Promise.race([stepStarted,run.promise.then(()=>assert.fail('Workflow ended before its companion started'))]);
  for(const patch of [{outputMode:'fixed_chat'},{targetChatId:response.chatId}]){
    await assert.rejects(call('/mounts/'+attached.id,'PATCH',patch),{
      status:409,message:'这个工作流正在运行，请先停止'
    });
  }
  assert.equal(workflows.mount(attached.id).outputMode,'new_chat');
  assert.equal(workflows.mount(attached.id).chatId,null);
  const removeProject=store.workbench.remove.bind(store.workbench);
  store.workbench.remove=(id,options)=>{
    assert.equal(workflows.running(attached.id),null);
    assert.equal(store.messageById(response.chatId,response.message.id).details.workflowRun.status,'stopped');
    return removeProject(id,options);
  };
  await call('/workbench/projects/'+project.id,'DELETE');
  assert.equal(workflows.mount(attached.id),null);
  assert.equal(workflows.running(attached.id),null);
  assert.equal(store.chat(response.chatId).project_id,null);
  assert.equal(store.messageById(response.chatId,response.message.id).details.workflowRun.status,'stopped');
});

test('schema migration moves workbench mounts to their project and retains legacy chat deletion',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-workflow-migration-'));
  const store=new Store(join(root,'db.sqlite'));
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const owner=store.workbench.create({name:'项目',workspace:root}),room=store.group('房间');
  const linked=store.newChat({project_id:owner.id,project_bound:1,world_visible:0}),legacy=store.newChat({group_id:room.id});
  const card=store.message(linked.id,'assistant',null,'以前的结果');
  store.db.exec(`CREATE TABLE workflows (id TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE workflow_mounts (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE INDEX workflow_mounts_chat ON workflow_mounts(chat_id);`);
  store.db.prepare('INSERT INTO workflows VALUES(?,?,?,?)').run('workflow',JSON.stringify(definition),'today','today');
  const insert=store.db.prepare('INSERT INTO workflow_mounts VALUES(?,?,?,?,?,?)');
  insert.run('project',linked.id,'workflow',JSON.stringify({assignments:{},lastMessageId:card.id}),'today','today');
  insert.run('legacy',legacy.id,'workflow',JSON.stringify({assignments:{}}),'today','today');
  const workflows=new Workflows({store,runner:{},dataDir:root});
  const projectMount=workflows.mount('project');
  assert.equal(projectMount.projectId,owner.id);
  assert.equal(projectMount.outputMode,'fixed_chat');
  assert.equal(projectMount.targetChatId,linked.id);
  assert.equal(projectMount.lastChatId,linked.id);
  assert.deepEqual(workflows.state().mounts.map(row=>row.id),['legacy']);
  store.deleteChat(legacy.id);
  assert.equal(workflows.mount('legacy'),null);
  store.deleteChat(linked.id);
  assert.equal(workflows.mount('project').targetChatMissing,true);
  assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('backup remaps workflow destinations and their saved result cards',async t=>{
  const {store,workflows,root,mount,chat,call}=await fixture(t,async({emit})=>emit({type:'final-answer',text:'备份前的结论'}));
  const output=chat(),fixed=await mount({targetChatId:output.id}),fresh=await mount({outputMode:'new_chat'});
  const results=[];
  for(const attached of [fixed,fresh]){
    results.push(await call('/mounts/'+attached.id+'/run','POST',{}));
    await workflows.running(attached.id)?.promise;
  }
  const restored=new Store(':memory:');
  t.after(()=>restored.close());
  const backup=store.export();
  restored.import(backup);
  restored.import(backup);
  const flows=new Workflows({store:restored,runner:{},dataDir:join(root,'restore')});
  assert.equal(flows.mounts().length,4);
  assert.equal(new Set(flows.mounts().map(row=>row.projectId)).size,2);
  for(const row of flows.mounts()){
    assert.equal(restored.chat(row.lastChatId).project_id,row.projectId);
    assert.equal(row.targetChatId,row.outputMode==='fixed_chat'?row.lastChatId:null);
    assert.ok(results.every(result=>result.chatId!==row.lastChatId&&result.message.id!==row.lastMessageId));
    const run=restored.messageById(row.lastChatId,row.lastMessageId).details.workflowRun;
    assert.equal(run.mountId,row.id);
    assert.equal(run.workflowId,row.workflowId);
    assert.equal(run.steps[0].output,'备份前的结论');
  }
});
