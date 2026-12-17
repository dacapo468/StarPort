import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/storage.mjs';
import { createHub } from '../src/server.mjs';

test('editing preflights the run and atomically replaces its suffix above the old sequence', async t => {
  const dir = await mkdtemp(join(tmpdir(),'starport-edit-'));
  const gate = Promise.withResolvers();
  let available = false, launch;
  const registry = {list:async()=>[],resolve:()=>available && {command:process.execPath},
    probe:async()=>({nativeAutoReview:true}),models:async()=>({models:[]}),record(){}};
  const hub = createHub({port:0,dataDir:dir,registry,implementations:{codex:async args=>{
    launch=args; await gate.promise; args.emit({type:'final-answer',text:'replacement'});
  }}});
  const base='http://127.0.0.1:'+await hub.listen();
  t.after(async()=>{gate.resolve();await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const {store,runner,workflows}=hub;
  const project=store.workbench.create({name:'Edit',workspace:dir});
  const chat=store.newChat({project_id:project.id,project_bound:1,world_visible:0,workspace:dir,provider:'codex',options:{codex:{model:'fixture-model'}}});
  const old=store.message(chat.id,'assistant','codex','kept');
  const attachment=await runner.attachments.upload({name:'note.txt',data:Buffer.from('file body').toString('base64')});
  const target=store.message(chat.id,'user','codex','discard original','complete',{attachments:[attachment]});
  const tail=store.message(chat.id,'assistant','codex','discard reply');
  const card=store.message(chat.id,'assistant','codex','','complete',{workflowRun:{id:'exam-start'}});

  target.details.runRef={messageId:card.id};store.saveMessage(target);
  store.chatStatus.read(chat.id,card.id);
  store.updateChat(chat.id,{options:{...chat.options,branch:{chatId:chat.id,messageId:old.id,at:tail.id}}});
  store.saveSession(chat.id,'claude','old-session',tail.id,'old');
  store.saveSession(chat.id,'codex','codex-session',tail.id,'old');
  store.db.prepare('INSERT INTO chat_summaries(chat_id,boundary_id,summary,covered,created) VALUES(?,?,?,?,?)')
    .run(chat.id,tail.id,'discard summary',3,tail.created);
  store.db.prepare('INSERT INTO chat_context_state(chat_id,version,content_json,updated_at) VALUES(?,?,?,?)')
    .run(chat.id,1,'{}',tail.created);
  store.db.prepare("INSERT INTO chat_context_episodes(chat_id,episode_index,start_message_id,end_message_id,token_estimate,content,provider,model,status,created,updated) VALUES(?,0,?,?,3,'discard episode','codex','','done',?,?)")
    .run(chat.id,target.id,tail.id,tail.created,tail.created);
  store.db.prepare("INSERT INTO chat_context_jobs(job_id,chat_id,status,phase,created_at,updated_at) VALUES('old-job',?,'paused','segment',?,?)")
    .run(chat.id,tail.created,tail.created);
  store.db.prepare("INSERT INTO message_traces VALUES(?,'{}')").run(tail.id);
  const request=(id,text,workbench=false,chatId=chat.id)=>fetch(base+'/api/'+(workbench?'workbench/':'')+'chats/'+chatId+'/messages/'+id+'/edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Hub-Token':hub.token},body:JSON.stringify({text})});
  for(const flag of ['dispatchStep','guidance','nativeQuestionReply']){
    const special=store.message(chat.id,'user','codex','special','complete',{[flag]:{}});
    assert.equal((await request(special.id,'change')).status,400);
    assert.throws(()=>store.branchChat(chat.id,special.id));
  }
  const bare=store.message(chat.id,'user','codex','no attachments');
  assert.equal((await request(bare.id,'   ')).status,400);
  assert.equal((await request(tail.id,'x')).status,400);
  assert.equal((await request('unknown','x')).status,400);
  const desk=store.newChat({options:{desk:{parentChatId:chat.id}}});
  assert.equal((await request(target.id,'x',false,desk.id)).status,404);
  workflows.starting.add('exam-start');
  assert.equal((await request(target.id,'x')).status,409);workflows.starting.clear();
  runner.dispatching.add(chat.id);
  assert.equal((await request(target.id,'x')).status,409);runner.dispatching.delete(chat.id);
  const before=store.messages(chat.id);
  const max=store.db.prepare('SELECT MAX(rowid) AS n FROM messages').get().n;
  assert.ok(!(await request(target.id,'failed')).ok);
  assert.deepEqual(store.messages(chat.id),before);
  assert.equal(store.session(chat.id,'codex').native_id,'codex-session');
  available=true;
  // A failure after the DELETE but before insertion must roll back the entire transaction.
  store.db.exec("CREATE TEMP TRIGGER fail_edit BEFORE INSERT ON messages WHEN NEW.content='reject insertion' BEGIN SELECT RAISE(ABORT,'test insert failed'); END");
  assert.ok(!(await request(target.id,'reject insertion')).ok);
  assert.deepEqual(store.messages(chat.id),before);
  assert.ok(store.session(chat.id,'claude'));
  store.db.exec('DROP TRIGGER fail_edit');
  const response=await request(target.id,'   ',true);
  const result=await response.json();assert.equal(response.status,202,JSON.stringify(result));
  assert.deepEqual(result.messages.map(row=>row.id),[old.id,result.user.id,result.assistant.id]);
  assert.equal(result.page.totalCount,3);assert.equal(result.run.id,result.id);
  assert.equal(result.user.content,'请查看这些附件。');
  assert.deepEqual(result.user.details.attachments.map(item=>item.id),[attachment.id]);assert.ok(!result.user.details.runRef);
  assert.ok(!result.chat.options.branch);assert.equal(result.chat.read_message_id,old.id);
  assert.ok(result.chat.last_assistant_sequence>=max+2);
  assert.equal(store.db.prepare('SELECT rowid FROM messages WHERE id=?').get(result.user.id).rowid,max+1);
  for(const table of ['sessions','chat_context_state','chat_context_episodes','chat_context_jobs','chat_summaries']){
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM '+table+' WHERE chat_id=?').get(chat.id).n,0,table);
  }
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM message_traces WHERE message_id=?').get(tail.id).n,0);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM chat_history_fts WHERE chat_history_fts MATCH 'discard'").get().n,0);
  assert.equal(launch.session,undefined);assert.match(launch.prompt,/kept/);assert.match(launch.prompt,/file body/);
  assert.doesNotMatch(launch.prompt,/discard original|discard reply|discard summary|discard episode/);
  assert.equal((await request(result.user.id,'busy')).status,409);
  gate.resolve();await runner.active.get(chat.id)?.done;
});

test('an edit clears native sessions in a standalone Store without context tables', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({title:'Standalone'});
  const target = store.message(chat.id,'user','codex','old');
  const tail = store.message(chat.id,'assistant','codex','answer');
  store.saveSession(chat.id,'codex','native',tail.id,'fixture');
  assert.equal(store.db.prepare("SELECT name FROM sqlite_master WHERE name='chat_context_jobs'").get(),undefined);
  // A partial installation may have only one of the derived tables.
  store.db.exec('CREATE TABLE chat_summaries (chat_id TEXT)');
  store.db.prepare('INSERT INTO chat_summaries VALUES (?)').run(chat.id);
  store.db.exec('BEGIN');
  store.replaceEditedUser(target.id,{...target,id:'replacement',content:'edited'});
  store.db.exec('COMMIT');
  assert.deepEqual(store.messages(chat.id).map(row=>row.content),['edited']);
  assert.equal(store.session(chat.id,'codex'),undefined);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM chat_summaries').get().n,0);
});

test('mounted workflow edits replace attachments and roll back if the run card cannot be written', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-edit-workflow-'));
  const gate=Promise.withResolvers();
  const registry={list:async()=>[],resolve:()=>({command:process.execPath}),
    probe:async()=>({nativeAutoReview:true}),models:async()=>({models:[]}),record(){}};
  const hub=createHub({port:0,mobilePort:0,dataDir:dir,registry,implementations:{codex:async({emit})=>{
    await gate.promise;emit({type:'final-answer',text:'工作流执行完成'});
  }}});
  const base='http://127.0.0.1:'+await hub.listen();
  t.after(async()=>{gate.resolve();await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const {store,runner,workflows}=hub;
  const chat=store.newChat({workspace:dir,provider:'codex'});
  const partner=workflows.createCompanion({name:'Reviewer',provider:'codex',model:'fixture-model'});
  const workflow=workflows.createWorkflow({name:'Edit workflow',stages:[{name:'Review',positions:[{id:'review',name:'Review',task:'Review the request'}]}]});
  const mount=workflows.createMount(chat.id,{workflowId:workflow.id,trigger:{type:'manual'},assignments:{review:partner.id}});
  const upload=(name,body)=>runner.attachments.upload({name,data:Buffer.from(body).toString('base64')});
  const original=await upload('original.txt','original file'), replacement=await upload('replacement.txt','replacement file');
  const kept=store.message(chat.id,'user','codex','retained prefix');
  const target=store.message(chat.id,'user','codex','old request','complete',{attachments:[original]});
  const tail=store.message(chat.id,'assistant','codex','old reply');
  const edit=(id,fields={})=>fetch(base+'/api/chats/'+chat.id+'/messages/'+id+'/edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Hub-Token':hub.token},
    body:JSON.stringify({text:'new request',workflow:{mountId:mount.id},...fields})
  });
  const before=store.messages(chat.id);
  assert.equal((await edit(target.id,{workflow:{mountId:'unknown'}})).status,404);
  store.saveSession(chat.id,'codex','old-session',tail.id,'old');
  store.db.exec("CREATE TEMP TRIGGER reject_edit_card BEFORE INSERT ON messages WHEN NEW.chat_id='"+chat.id+"' AND NEW.role='assistant' BEGIN SELECT RAISE(ABORT,'card write failed'); END");
  assert.ok(!(await edit(target.id)).ok);
  assert.deepEqual(store.messages(chat.id),before);
  assert.equal(store.session(chat.id,'codex').native_id,'old-session');
  assert.equal(workflows.busy(chat.id),false);
  store.db.exec('DROP TRIGGER reject_edit_card');

  const response=await edit(target.id,{text:'',attachments:[replacement.id]});
  const result=await response.json();
  assert.equal(response.status,202,JSON.stringify(result));
  assert.equal(result.user.content,'请查看这些附件。');
  assert.equal(result.user.details.dispatch.syntheticRequest,true);
  assert.deepEqual(result.user.details.attachments.map(row=>row.id),[replacement.id]);
  assert.deepEqual(result.messages.map(row=>row.id),[kept.id,result.user.id,result.assistant.id]);
  assert.equal(result.assistant.details.workflowRun.workflowId,workflow.id);
  assert.equal(result.assistant.details.workflowRun.userMessageId,result.user.id);
  assert.equal(store.session(chat.id,'codex'),undefined);
  assert.equal((await edit(result.user.id)).status,409);
  gate.resolve();
  await workflows.runs.get(result.id)?.promise;
  assert.equal(workflows.busy(chat.id),false);
  assert.equal(store.messageById(chat.id,result.assistant.id).details.workflowRun.status,'done');

  const retained=await (await edit(result.user.id)).json();
  assert.deepEqual(retained.user.details.attachments.map(row=>row.id),[replacement.id]);
  await workflows.runs.get(retained.id)?.promise;
  const removed=await (await edit(retained.user.id,{attachments:[]})).json();
  assert.deepEqual(removed.user.details.attachments||[],[]);
  await workflows.runs.get(removed.id)?.promise;
  assert.deepEqual(store.messages(chat.id).map(row=>row.id),[kept.id,removed.user.id,removed.assistant.id]);
});
