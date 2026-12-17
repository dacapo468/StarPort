import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Attachments } from '../src/attachments.mjs';
import { MessageQueue } from '../src/message-queue.mjs';
import { Runner } from '../src/runner.mjs';
import { Store } from '../src/storage.mjs';
import { Workflows } from '../src/workflows.mjs';

const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),record(){}};
const templateId='builtin_review';
const chosen=gearId=>({mode:'preset',gearId});

function fixture(t){
  const workspace=mkdtempSync(join(tmpdir(),'starport-collab-inheritance-'));
  const store=new Store(':memory:'),events=[];
  const adapter=async({emit})=>{
    emit({type:'replace',text:'通过'});
    emit({type:'final-answer',text:'通过'});
  };
  const runner=new Runner(store,registry,()=>{},{codex:adapter});
  runner.attachments=new Attachments(store,workspace);
  const workflows=new Workflows({store,runner,registry,dataDir:workspace,broadcast:(...event)=>events.push(event)});
  const records=workflows.collaborationStore;
  const project=(name,id)=>store.workbench.create({name,workspaces:[workspace]},id);
  const chat=(projectId=null,options={})=>store.newChat({workspace,project_id:projectId,project_bound:1,world_visible:0,...options});
  const partner=(name,id)=>workflows.createCompanion({name,provider:'codex',gearVersion:2,gears:[
    {id:'first',name:'First',model:'local-first'},{id:'second',name:'Second',model:'local-second'}]},{id});
  const request=async(method,path,body)=>(await workflows.handle(method,'/api'+path,async()=>body)).data;
  const preferences=(projectId,body,collabId=templateId)=>request('PUT','/workbench/collab-preferences/'+collabId,{projectId,...body});
  const mount=(chatId,body={},collabId=templateId)=>request('POST',`/chats/${chatId}/collabs`,{collabId,...body});
  const run=(chatId,body)=>request('POST',`/chats/${chatId}/collab/run`,body);
  t.after(async()=>{await workflows.close();await runner.close();store.close();rmSync(workspace,{force:true,recursive:true});});
  return {store,workflows,records,runner,project,chat,partner,preferences,mount,run,events};
}

test('workbench collaboration seats inherit chat, project and global settings with independent gear memory',async t=>{
  const {store,workflows,records,project,chat,partner,preferences,mount,events}=fixture(t);
  const a=project('A'),b=project('B'),x=partner('X'),y=partner('Y'),z=partner('Z');
  const aChat=chat(a.id),bChat=chat(b.id);
  workflows.rememberWorkbenchGear(b.id,z.id,'second');
  await preferences(null,{assignments:{reviewer_1:x.id,reviewer_2:y.id},seatGears:{reviewer_1:chosen('second')}});
  await preferences(a.id,{assignments:{reviewer_2:z.id}});
  assert.deepEqual(records.lastCollabSeats()[a.id][templateId].seatGears,{reviewer_1:chosen('second'),reviewer_2:chosen('second')});
  const saved=await mount(aChat.id,{seatGears:{reviewer_1:chosen('first')},expectedAssignments:{reviewer_1:x.id}});
  assert.equal(saved.assignments.reviewer_2,z.id);
  await preferences(null,{assignments:{reviewer_1:y.id}});
  assert.equal(records.resolvedSeats(templateId,{chat:aChat}).assignments.reviewer_1,x.id);
  assert.equal(records.resolvedSeats(templateId,{chat:aChat}).source,'chat');
  assert.equal(records.resolvedSeats(templateId,{projectId:a.id}).assignments.reviewer_1,x.id);
  assert.equal(records.resolvedSeats(templateId,{projectId:a.id}).source,'project');
  assert.equal(records.resolvedSeats(templateId,{chat:bChat}).assignments.reviewer_1,y.id);
  assert.equal(records.resolvedSeats(templateId).assignments.reviewer_1,y.id);
  assert.equal(records.resolvedSeats(templateId).source,'global');
  const old=JSON.stringify(records.lastCollabSeats());
  records.updateMount(saved.id,{overrides:{maxCalls:1},active:false});
  await mount(bChat.id);
  assert.equal(JSON.stringify(records.lastCollabSeats()),old);
  await assert.rejects(preferences(a.id,{seatGears:{reviewer_1:chosen('second')},expectedAssignments:{reviewer_1:y.id}}),
    error=>error.status===409);
  assert.equal(workflows.lastDirectGearIds(true)[b.id][z.id],'second');
  assert.equal(workflows.lastDirectGearIds(true)[a.id],undefined);
  assert.deepEqual(workflows.state(true).lastCollabSeats,records.lastCollabSeats());
  assert.equal(workflows.state(true).collabInheritance,true);
  assert.equal(workflows.state().lastCollabSeats,undefined);
  assert.ok(events.some(([type,event])=>type==='workflows'&&event.reason==='collaborations'));
  store.workbench.remove(a.id);
  assert.equal(records.lastCollabSeats()[a.id],undefined);
  assert.ok(records.lastCollabSeats().default[templateId]);
});

test('first send creates one chat mount and template-targeted drafts validate and persist their mount atomically',async t=>{
  const {store,runner,workflows,records,project,chat,partner,preferences,run}=fixture(t);
  const p=project('P'),a=chat(p.id),b=chat(p.id),c=chat(p.id),x=partner('X');
  const marker=JSON.stringify(records.lastCollabSeats());
  assert.equal(records.resolvedSeats(templateId,{projectId:p.id}).source,'empty');
  await assert.rejects(run(a.id,{text:'missing',collabId:templateId}),error=>error.status===409);
  assert.throws(()=>runner.enqueue(b.id,{text:'missing',clientId:'invalid',collab:{collabId:templateId}}),error=>error.status===409);
  assert.equal(records.mounts().length,0);
  assert.equal(JSON.stringify(records.lastCollabSeats()),marker);
  await preferences(p.id,{assignments:{reviewer_1:x.id}});
  const remembered=JSON.stringify(records.lastCollabSeats());
  const direct=await run(a.id,{text:'first',collabId:templateId});
  assert.equal(records.mountsForChat(a.id).length,1);
  assert.equal(records.mountsForChat(a.id)[0].id,direct.message.details.workflowRun.mountId);
  await workflows.runs.get(direct.run)?.promise;

  runner.dispatching.add(b.id);
  assert.throws(()=>runner.enqueue(b.id,{text:'queued',clientId:'bad id',collab:{collabId:templateId}}));
  assert.equal(records.mountsForChat(b.id).length,0);
  const inheritedVersion=records.preferenceVersion(templateId,p.id);
  const queued=runner.enqueue(b.id,{text:'queued',clientId:'ready',collab:{collabId:templateId}}).queued;
  const [mounted]=records.mountsForChat(b.id);
  assert.equal(queued.details.collab.collabId,templateId);
  assert.equal(queued.details.collab.snapshot.mountId,mounted.id);
  assert.equal(records.view(mounted).configVersion,inheritedVersion);
  assert.deepEqual(runner.resolveQueueTarget(b.id,{collab:{mountId:mounted.id}}).collab,{mountId:mounted.id,collabId:templateId});
  assert.throws(()=>runner.resolveQueueTarget(c.id,{collab:{mountId:mounted.id}}),error=>error.status===404);
  runner.dispatching.add(c.id);
  const ready=runner.enqueue(c.id,{text:'send by template',clientId:'second-ready',collab:{collabId:templateId}}).queued;
  runner.dispatching.delete(c.id);
  const sent=await runner.dispatchQueue(c.id);
  await workflows.runs.get(sent.run)?.promise;
  assert.equal(store.queue.get(c.id,ready.id),null);
  assert.equal(sent.user.details.dispatch.collabMountId,records.mountsForChat(c.id)[0].id);
  assert.equal(JSON.stringify(records.lastCollabSeats()),remembered);
  records.updateMount(mounted.id,{assignments:{reviewer_1:null}});
  runner.dispatching.delete(b.id);
  const frozen=await runner.dispatchQueue(b.id);
  await workflows.runs.get(frozen.run)?.promise;
  assert.equal(frozen.message.details.workflowRun.steps[0].companionId,x.id);
  assert.equal(store.queue.get(b.id,queued.id),null);
  assert.equal(JSON.stringify(records.lastCollabSeats()).includes(x.id),false);
  assert.ok(remembered.includes(x.id));
});

test('inheritance backfill uses the newest eligible workbench mount and respects the one-time marker',async t=>{
  const {store,records,project,chat,partner}=fixture(t);
  const a=project('A'),b=project('B'),x=partner('X'),y=partner('Y'),z=partner('Z');
  const rows=[
    [chat(a.id),x.id,'2026-01-01'],[chat(a.id),y.id,'2026-02-01'],
    [chat(b.id),z.id,'2026-03-01'],[chat(a.id),'deleted','2026-04-01'],
    [chat(null,{project_bound:0,world_visible:1}),x.id,'2026-05-01']
  ];
  const insert=store.db.prepare('INSERT INTO collaboration_mounts VALUES(?,?,?,?,?,?)');
  for(const [c,id,stamp] of rows)insert.run(c.id,c.id,templateId,JSON.stringify({assignments:{reviewer_1:id,old_role:x.id},seatGears:{reviewer_1:chosen('missing')},active:true}),stamp,stamp);
  store.setSetting('workbench.collabInheritanceMigrated',false);
  records.migrateInheritance();
  assert.equal(records.lastCollabSeats()[a.id][templateId].assignments.reviewer_1,y.id);
  assert.equal(records.lastCollabSeats()[b.id][templateId].assignments.reviewer_1,z.id);
  assert.equal(records.lastCollabSeats().default[templateId].assignments.reviewer_1,z.id);
  assert.deepEqual(records.resolvedSeats(templateId,{projectId:b.id}).seatGears,{reviewer_1:chosen('first')});
  assert.equal('old_role' in records.resolvedSeats(templateId,{projectId:a.id}).assignments,false);
  store.db.exec('DELETE FROM last_collab_seats');
  records.migrateInheritance();
  assert.equal(Object.keys(records.lastCollabSeats()).length,0);
});

test('seat cleanup and backup restore handle companion, project and template changes',async t=>{
  const source=fixture(t),dest=fixture(t),fresh=fixture(t);
  const p=source.project('source','same-project'),x=source.partner('source reviewer','same-partner');
  const collab=source.records.create({name:'Custom review',engine:'review',roles:[
    {id:'reviewer',name:'Reviewer',prompt:'Review independently',kind:'reviewer',required:true,visibility:'isolated'},
    {id:'author',name:'Author',prompt:'Respond to feedback',kind:'author',required:false,visibility:'conversation'}]});
  await source.preferences(p.id,{assignments:{reviewer:x.id,author:x.id},seatGears:{reviewer:chosen('second')}},collab.id);
  source.records.update(collab.id,{roles:collab.roles.slice(0,1)});
  assert.deepEqual(source.records.lastCollabSeats()[p.id][collab.id].assignments,{reviewer:x.id});
  dest.project('local',p.id);
  dest.partner('local reviewer',x.id);
  dest.records.writeTemplate(collab.id,{...JSON.parse(source.store.db.prepare('SELECT data FROM collaborations WHERE id=?').get(collab.id).data),name:'Different review'});
  const backup=source.store.export();
  dest.store.import(backup);
  fresh.store.import(backup);
  const mappedProject=dest.store.workbench.list().find(item=>item.name==='source').id;
  const mappedPartner=dest.workflows.companions().find(item=>item.name===x.name).id;
  const imported=dest.records.list().find(item=>item.name===collab.name);
  assert.notEqual(mappedProject,p.id);
  assert.notEqual(mappedPartner,x.id);
  assert.notEqual(imported.id,collab.id);
  assert.deepEqual(dest.records.resolvedSeats(imported.id,{projectId:mappedProject}),{
    assignments:{reviewer:mappedPartner},seatGears:{reviewer:chosen('second')},source:'project'});
  assert.equal(fresh.records.resolvedSeats(collab.id,{projectId:p.id}).assignments.reviewer,x.id);
  source.workflows.updateCompanion(x.id,{gears:x.gears.filter(item=>item.id!=='second'),expectedGears:x.gears});
  assert.deepEqual(source.records.lastCollabSeats()[p.id][collab.id].seatGears,{});
  assert.deepEqual(source.records.resolvedSeats(collab.id,{projectId:p.id}).seatGears,{reviewer:chosen('first')});
  source.workflows.deleteCompanion(x.id);
  assert.deepEqual(source.records.resolvedSeats(collab.id,{projectId:p.id}).assignments,{reviewer:null});
  source.records.delete(collab.id);
  assert.equal(source.records.lastCollabSeats()[p.id],undefined);
});

test('backup restore keeps a historical empty seat pending until its gear is completed',async t=>{
  const source=fixture(t),dest=fixture(t);
  const partner=source.partner('Pending');
  await source.preferences(null,{assignments:{reviewer_1:partner.id},seatGears:{reviewer_1:chosen('first')}});
  source.store.db.prepare("UPDATE companions SET data=json_set(data,'$.gears[0].model','') WHERE id=?").run(partner.id);
  dest.store.import(source.store.export());
  const {records,workflows}=dest;
  assert.deepEqual(records.resolvedSeats(templateId).seatGears,{reviewer_1:chosen('first')});
  assert.throws(()=>workflows.snapshotSpec(partner.id,chosen('first')),/请选择模型/);
  const restored=workflows.companion(partner.id);
  workflows.updateCompanion(partner.id,{gears:[{...restored.gears[0],model:'selected-model'},restored.gears[1]]});
  assert.equal(workflows.snapshotSpec(partner.id,chosen('first')).model,'selected-model');
});

test('restart holds both queue versions and only old rows resolve the current seats',async t=>{
  const {store,runner,workflows,records,chat,partner,mount}=fixture(t);
  const conversation=chat(), first=partner('First'), second=partner('Second');
  const saved=await mount(conversation.id,{assignments:{reviewer_1:first.id}});
  runner.dispatching.add(conversation.id);
  const collab={collabId:templateId,mountId:saved.id};
  const input={text:'snapshot retained after restart',clientId:'snapshot',collab};
  const frozen=runner.enqueue(conversation.id,input).queued;
  const oldInput={text:'legacy queue row',clientId:'legacy',collab};
  const legacy=store.queue.add(conversation.id,oldInput);
  store.db.prepare("UPDATE queued_messages SET details=json_set(details,'$.hashVersion',3) WHERE id=?").run(legacy.id);
  store.db.prepare("UPDATE queue_acceptances SET hash_version=3 WHERE queue_id=?").run(legacy.id);
  records.updateMount(saved.id,{assignments:{reviewer_1:second.id}});
  store.queue=new MessageQueue(store);
  runner.dispatching.delete(conversation.id);
  assert.deepEqual(store.queue.list(conversation.id).map(row=>row.state),['held','held']);
  assert.equal(runner.enqueue(conversation.id,input).queued.id,frozen.id);
  assert.equal(runner.enqueue(conversation.id,oldInput).queued.id,legacy.id);
  for(const [id,person] of [[frozen.id,first],[legacy.id,second]]){
    const row=store.queue.get(conversation.id,id);
    const sent=await runner.dispatchQueue(conversation.id,id,row.revision);
    await workflows.runs.get(sent.run)?.promise;
    assert.equal(sent.message.details.workflowRun.steps[0].companionId,person.id);
  }
});

test('an inherited collab checks the effective chat gear and keeps the version across first mount',async t=>{
  const {store,workflows,runner,records,chat,partner,preferences}=fixture(t);
  const room=chat(), reviewer=partner('Reviewer');
  await preferences(null,{assignments:{reviewer_1:reviewer.id},seatGears:{reviewer_1:null}});
  const version=records.preferenceVersion(templateId,null);
  workflows.recordChatGear(room,reviewer.id,'second');
  const data={text:'stale send',clientId:'stale',collab:{collabId:templateId,expectedConfig:version}};
  runner.dispatching.add(room.id);
  assert.throws(()=>runner.enqueue(room.id,data),error=>error.status===409);
  assert.equal(store.queue.list(room.id).length,0);
  const unrelated=chat();
  workflows.recordChatGear(unrelated,reviewer.id,'second');
  assert.deepEqual(workflows.state(true).collabChatVersions,{});
  const scoped=workflows.state(true,room.id).collabChatVersions;
  assert.deepEqual(Object.keys(scoped),[room.id]);
  const current=scoped[room.id][templateId];
  const queued=runner.enqueue(room.id,{...data,collab:{...data.collab,expectedConfig:current}}).queued;
  assert.equal(queued.details.collab.snapshot.seatGears.reviewer_1.gearId,'second');
  assert.equal(records.view(records.mountForChatAndCollab(room.id,templateId)).configVersion,current);
});

test('legacy template-only requests respect a paused existing mount',async t=>{
  const {store,runner,records,chat,partner,mount,run}=fixture(t);
  const room=chat(), reviewer=partner('Reviewer');
  const saved=await mount(room.id,{assignments:{reviewer_1:reviewer.id}});
  runner.dispatching.add(room.id);
  const legacy=store.queue.add(room.id,{text:'legacy',clientId:'legacy',collab:{collabId:templateId}});
  store.db.prepare("UPDATE queued_messages SET details=json_set(details,'$.hashVersion',3) WHERE id=?").run(legacy.id);
  records.updateMount(saved.id,{active:false});
  runner.dispatching.delete(room.id);
  await assert.rejects(run(room.id,{text:'legacy direct',collabId:templateId}),error=>error.status===409);
  await assert.rejects(runner.dispatchQueue(room.id),error=>error.status===409);
  assert.equal(store.queue.get(room.id,legacy.id).state,'held');
});

test('an expired seat write cannot alter the mounted or inherited configuration',async t=>{
  const {records,chat,partner,mount,preferences}=fixture(t);
  const room=chat(), first=partner('First'), second=partner('Second');
  await preferences(null,{assignments:{reviewer_1:first.id}});
  const saved=await mount(room.id);
  const seatWriteExpiresAt=Date.now()-1000;
  assert.throws(()=>records.updateMount(saved.id,{assignments:{reviewer_1:second.id},seatWriteExpiresAt}),error=>error.status===409);
  await assert.rejects(preferences(null,{assignments:{reviewer_1:second.id},seatWriteExpiresAt}),error=>error.status===409);
  assert.equal(records.mountById(saved.id).assignments.reviewer_1,first.id);
  assert.equal(records.resolvedSeats(templateId).assignments.reviewer_1,first.id);
});
