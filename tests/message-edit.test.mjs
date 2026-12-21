import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildContext, Store } from '../src/storage.mjs';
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

async function mentionEditFixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'starport-edit-mention-'));
  const launches=[];
  let adapterGate=null;
  const registry={list:async()=>[],resolve:()=>({command:process.execPath}),
    probe:async()=>({nativeAutoReview:true}),models:async()=>({models:[]}),record(){}};
  const hub=createHub({port:0,mobilePort:0,dataDir:dir,registry,implementations:{codex:async args=>{
    launches.push(args);
    await adapterGate;
    const answer='Fixture reply '+launches.indexOf(args);
    args.emit({type:'session',id:args.session||'native-'+launches.indexOf(args)});
    args.emit({type:'final-answer',text:answer});
  }}});
  t.after(async()=>{await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const origin='http://127.0.0.1:'+await hub.listen();
  const {store,runner,workflows}=hub;
  const chat=store.newChat({workspace:dir,provider:'codex',options:{codex:{model:'fixture-model'}}});
  const partner=(name,model='fixture-model')=>workflows.createCompanion({name,provider:'codex',model});
  const current=partner('Current'), other=partner('Reviewer');
  store.setSetting('world.chatCompanions',{[chat.id]:current.id});
  const settle=async(id,message)=>{
    await (workflows.runs.get(id)?.promise || runner.active.get(chat.id)?.done);
    return store.messageById(chat.id,message.id);
  };
  const send=async raw=>{
    const sent=await workflows.dispatch(chat.id,raw);
    sent.message=await settle(sent.message.details.workflowRun?.id,sent.message);
    return sent;
  };
  const request=(target,raw)=>fetch(origin+'/api/chats/'+chat.id+'/messages/'+target.id+'/edit',{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Hub-Token':hub.token},
    body:JSON.stringify(raw)
  });
  const edit=async(target,raw)=>{
    const response=await request(target,raw), result=await response.json();
    assert.equal(response.status,202,JSON.stringify(result));
    assert.ok(result.id);
    result.assistant=await settle(result.id,result.assistant);
    return result;
  };
  return {store,runner,workflows,chat,current,other,partner,launches,send,request,edit,
    holdAdapters() {
      const gate=Promise.withResolvers();
      adapterGate=gate.promise;
      t.after(gate.resolve);
      return gate.resolve;
    }};
}

test('mention edits reset desks and read the retained prefix, including the same companion reply',async t=>{
  const {store,workflows,chat,other,launches,send,edit}=await mentionEditFixture(t);
  const kept=await send({text:'@Reviewer retained question'});
  const old=await send({text:'@Reviewer discarded question'});
  const firstDesk=kept.message.details.workflowRun.steps[0].deskChatId;
  assert.equal(old.message.details.workflowRun.steps[0].deskChatId,firstDesk);
  assert.ok(store.session(firstDesk,'codex'));
  const published=[];
  const broadcast=workflows.broadcastRaw;
  workflows.broadcastRaw=(event,data)=>{
    if(event==='refresh'&&data.chatId===chat.id&&data.truncated)
      published.push([...workflows.runs.values()].flatMap(run=>[...run.companions]));
    return broadcast(event,data);
  };
  const result=await edit(old.user,{text:'@Reviewer edited question',dispatch:{}});
  const card=result.assistant.details.workflowRun;
  assert.deepEqual(published,[[other.id]]);
  assert.equal(result.id,card.id);
  assert.equal(card.kind,'adhoc');
  assert.deepEqual(result.user.details.dispatch,{companions:[other.id]});
  assert.equal(card.steps[0].companionId,other.id);
  assert.notEqual(card.steps[0].deskChatId,firstDesk);
  assert.equal(launches.at(-1).session,undefined);
  assert.match(launches.at(-1).prompt,/retained question/);
  assert.match(launches.at(-1).prompt,/Fixture reply 0/);
  assert.doesNotMatch(launches.at(-1).prompt,/discarded question|Fixture reply 1/);
  assert.deepEqual(store.messages(chat.id).map(row=>row.id),[kept.user.id,kept.message.id,result.user.id,result.assistant.id]);
  assert.match(store.search.read({chatId:firstDesk},store.chat(firstDesk).project_id).text,/Fixture reply 0/);

  const direct=await edit(result.user,{text:'ordinary edited question'});
  assert.equal(direct.assistant.details.workflowRun,undefined);
  assert.equal(direct.assistant.status,'complete');
  const newMention=await edit(direct.user,{text:'@Reviewer added to an ordinary turn'});
  assert.equal(newMention.assistant.details.workflowRun.steps[0].companionId,other.id);
});

test('editing a one-way mention of the current companion keeps isolation unless explicitly disabled',async t=>{
  const {store,chat,current,launches,send,edit}=await mentionEditFixture(t);
  store.message(chat.id,'user','codex','private prefix');
  const old=await send({text:'@Current original isolated question',isolated:true});
  const firstDesk=old.message.details.workflowRun.steps[0].deskChatId;
  const result=await edit(old.user,{text:'@Current revised isolated question'});
  const card=result.assistant.details.workflowRun;
  assert.match(result.assistant.content,/\*\*点名 Current\*\* · 单向可见/);
  assert.equal(card.isolated,true);
  assert.equal(result.user.details.dispatch.isolated,true);
  assert.equal(card.steps[0].companionId,current.id);
  assert.notEqual(card.steps[0].deskChatId,firstDesk);
  assert.equal(launches.at(-1).session,undefined);
  assert.match(launches.at(-1).prompt,/revised isolated question/);
  assert.doesNotMatch(launches.at(-1).prompt,/private prefix|original isolated question/);

  const direct=await edit(result.user,{text:'@Current revised shared question',
    companionId:current.id,gearId:current.gears[0].id,dispatch:{isolated:false}});
  assert.equal(direct.assistant.details.workflowRun,undefined);
  assert.equal(direct.assistant.details.replyAuthor.name,'Current');
  assert.match(launches.at(-1).prompt,/private prefix/);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM companion_isolated_desks WHERE chat_id=?').get(chat.id).n,0);
});

test('a multi-mention edit runs the other desk and the main reply in parallel on one card',async t=>{
  const {store,workflows,chat,current,other,launches,holdAdapters,request}=await mentionEditFixture(t);
  const old=store.message(chat.id,'user','codex','old direct question');
  const release=holdAdapters();
  try {
    const response=await request(old,{text:'@Reviewer @主模型 joint review',dispatch:{}});
    const result=await response.json();
    assert.equal(response.status,202,JSON.stringify(result));
    const run=workflows.runs.get(result.id);
    const deadline=Date.now()+5000;
    while(launches.length<2&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(launches.length,2,'both adapters started before either was released');
    assert.deepEqual(result.user.details.dispatch,{companions:[other.id],main:true});
    release();
    await run.promise;
    const messages=store.messages(chat.id),cards=messages.filter(row=>row.details?.workflowRun);
    assert.equal(cards.length,1);
    const card=cards[0].details.workflowRun;
    assert.equal(card.kind,'adhoc');
    assert.deepEqual(card.steps.map(step=>[step.companionId,!!step.directReply,step.status]),
      [[other.id,false,'done'],[current.id,true,'done']]);
    const main=store.messageById(chat.id,card.steps[1].mainMessageId);
    assert.equal(main.details.dispatchStep.cardId,cards[0].id);
    const history=buildContext(messages).text;
    for(const step of card.steps)assert.ok(history.includes(step.output),step.output);
  }finally{release();}
});

test('mention preflight and card write errors preserve chat messages, sessions and both desk mappings',async t=>{
  const {store,chat,partner,other,send,request,edit}=await mentionEditFixture(t);
  const normal=await send({text:'@Reviewer original shared request'});
  const isolated=await send({text:'@Current original private request',isolated:true});
  const tail=store.message(chat.id,'assistant','codex','original tail');
  store.saveSession(chat.id,'codex','original-session',tail.id,'fixture');
  partner('NoModel','');
  const namesake=partner('Reviewer');
  const refs=[{start:0,end:'@Reviewer'.length,companionId:namesake.id}];
  const texQuote='> Formula reference\n\n';
  const quoted=await send({text:'@Reviewer quoted request',texQuote,mentionRefs:refs});
  assert.deepEqual(quoted.user.details.mentionRefs,
    refs.map(ref=>({...ref,start:ref.start+texQuote.length,end:ref.end+texQuote.length})));
  const state=()=>[store.messages(chat.id),...['sessions','companion_desks','companion_isolated_desks']
    .map(table=>store.db.prepare('SELECT * FROM '+table+' WHERE chat_id=?').all(chat.id))];
  const before=state();
  const attempts=[
    [{text:'@NoModel new request',dispatch:{}},400],
    [{text:'@Reviewer ambiguous request'},400],
    [{text:'@主模型 requires a concrete desk',dispatch:{isolated:true},companionId:null},400],
    [{text:'@Reviewer conflict',dispatch:{},collab:{}},400],
    [{text:'@Reviewer malformed',dispatch:[]},400]
  ];
  for(const [body,status] of attempts){
    const response=await request(normal.user,body);
    assert.equal(response.status,status,await response.text());
    assert.deepEqual(state(),before);
  }
  store.db.exec(`CREATE TEMP TRIGGER reject_mention_card BEFORE INSERT ON messages
    WHEN NEW.chat_id='${chat.id}' AND NEW.role='assistant' BEGIN SELECT RAISE(ABORT,'card write failed'); END`);
  const body={text:'@Reviewer unambiguous replacement',dispatch:{mentionRefs:refs}};
  const rejected=await request(normal.user,body);
  assert.ok(!rejected.ok);
  assert.match((await rejected.json()).error,/card write failed/);
  assert.deepEqual(state(),before);
  store.db.exec('DROP TRIGGER reject_mention_card');

  const replacement=await edit(normal.user,body);
  assert.deepEqual(replacement.user.details.mentionRefs,refs);
  const step=replacement.assistant.details.workflowRun.steps[0];
  assert.equal(step.companionId,namesake.id);
  assert.notEqual(step.companionId,other.id);
  assert.ok(store.chat(isolated.message.details.workflowRun.steps[0].deskChatId));
});
