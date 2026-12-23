import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildContext } from '../src/storage.mjs';
import { historyMessage } from '../src/history-context.mjs';
import { runExcerpt } from '../src/workflows/cards.mjs';
import { createHub, ROOT } from '../src/server.mjs';
import { parseMentions, nextSlot, verdict, splitLedger, triggerData } from '../src/workflows.mjs';

const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true,nativeAutoReview:true}),models:async()=>({models:[]}),record(){},list:async()=>[]};
const until=async(check,label,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,15));}throw new Error('timed out: '+label);};
const hasGit=(()=>{try{execFileSync('git',['--version'],{stdio:'ignore'});return true;}catch{return false;}})();

test('mentions match exact names longest-first and keep the Chinese text after them',()=>{
  const people=[{id:'a',name:'伙伴1'},{id:'b',name:'伙伴2'},{id:'s',name:'探子'},{id:'s2',name:'探子二号'}];
  const hits=parseMentions('@伙伴1，你去做事情1。@伙伴2，你做一下事情2',people);
  assert.deepEqual(hits.map(h=>[h.companion.id,h.segment]),[['a','你去做事情1。'],['b','你做一下事情2']]);
  assert.deepEqual(parseMentions('请@探子二号看一下，@探子 也看',people).map(h=>h.companion.id),['s2','s']);
  assert.deepEqual(parseMentions('邮件 a@b.com 不是点名',people),[]);
});
test('dispatch stores the named recipients for Chinese tasks with filenames and ignores mailboxes', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-dispatch-boundaries-'));
  const codex = async ({emit}) => { emit({type:'final-answer', text:'完成'}); };
  const hub = createHub({port:0, mobilePort:0, dataDir, registry, implementations:{codex}});
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    await rm(dataDir, {recursive:true, force:true, maxRetries:5});
  });
  const {store, workflows} = hub;
  const room = store.group('点名');
  for (const [id, name] of [['Gemini','Gemini'], ['Bob','Bob'], ['helper','小助手']]) {
    const companion = workflows.createCompanion({name, provider:'codex',model:'test-model'}, {id});
    workflows.addMember(room.id, companion.id);
  }
  for (const [text, recipients] of [
    ['@Gemini先读paper.tex，再@Bob复核', ['Gemini','Bob']],
    ['请@Gemini先读paper.tex', ['Gemini']],
    ['@小助手看paper.tex', ['helper']],
    ['联系方式 小林@Gemini-研发.公司', []],
    ['联系方式 小林@Gemini-team.com', []],
    ['josé@Gemini.com', []],
    ['"team lead"@Gemini.com', []],
    ['请＠Gemini看看@主模型', ['Gemini','main']],
  ]) {
    const chat = store.newChat({group_id:room.id, provider:'codex', workspace:dataDir,options:{codex:{model:'test-model'}}});
    const response = await fetch('http://127.0.0.1:' + port + '/api/chats/' + chat.id + '/dispatch', {
      method:'POST', headers:{'Content-Type':'application/json','X-Hub-Token':hub.token}, body:JSON.stringify({text})
    });
    const result = await response.json();
    if (recipients.length) {
      assert.equal(response.status, 202, JSON.stringify(result));
      await until(() => !workflows.runs.size, text);
    } else {
      assert.equal(response.status, 400);
      assert.match(result.error, /没有点名/);
    }
    const receipts = store.messages(chat.id).filter(row => row.details?.dispatch);
    assert.equal(receipts.length, recipients.length ? 1 : 0, text);
    const receipt = receipts[0]?.details.dispatch;
    assert.deepEqual([...(receipt?.companions || []), ...(receipt?.main ? ['main'] : [])], recipients, text);
  }
});

test('triggers compute the next local slot; verdicts and ledger blocks parse strictly',()=>{
  const monday=new Date(2026,9,12,8,0).getTime();
  assert.equal(new Date(nextSlot(triggerData({type:'daily',time:'09:30',days:[1]}),monday)).getHours(),9);
  assert.equal(new Date(nextSlot(triggerData({type:'daily',time:'07:00',days:[1]}),monday)).getDate(),19);
  assert.equal(nextSlot(triggerData({type:'interval',every:2,unit:'hours'}),monday),monday+7200000);
  assert.throws(()=>triggerData({type:'interval',every:1,unit:'minutes'}));
  assert.equal(verdict('我负责：验收\n…\n验收：不通过——缺测试'),'fail');assert.equal(verdict('验收：通过'),'pass');assert.equal(verdict('没写结论'),null);
  const split=splitLedger('正文\n```starport-ledger\n{"claims_add":[{"text":"x"}]}\n```');
  assert.equal(split.text,'正文');assert.equal(split.ops.claims_add[0].text,'x');
  assert.equal(splitLedger('a\n```starport-ledger\n{oops\n```').error.length>0,true);
});
test('run cards and prior @-requests remain available in ordinary conversation context',()=>{
  const rows=[{id:'1',role:'user',content:'你好',status:'complete',details:{}},{id:'2',role:'assistant',content:'回答',status:'complete',details:{}},
    {id:'3',role:'user',content:'@探子 查一下',status:'complete',details:{dispatch:{companions:['s']}}},{id:'4',role:'assistant',content:'卡片秘密',status:'complete',details:{workflowRun:{}}},
    {id:'5',role:'user',content:'继续',status:'complete',details:{runRef:{messageId:'4'},runContext:'附带的运行结果'}}];
  const text=buildContext(rows).text;
  assert.equal(text.includes('卡片秘密'),true);assert.equal(text.includes('@探子'),true);assert.equal(text.includes('附带的运行结果'),true);
});

test('workflows: direct @dispatch, run cards, reply-to-run, ledger, approvals, scheduler and seat assignments',{timeout:60000},async t=>{
  const prompts=[],answers=[];
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const implementations={
    codex:async({prompt,emit})=>{
      prompts.push({provider:'codex',prompt});
      if(prompt.includes('工作流「研究」')){
        reply(emit,'我负责：推导\n结论 A\n```starport-ledger\n{"claims_add":[{"text":"命题一","prediction":{"probability":0.8,"deadline":"2026-10-01","criterion":"看数据"}}],"claims_status":[{"id":"C1","status":"verified"}],"log":{"done":["推导完成"],"failed":[{"tried":"方法甲","why":"发散"}]},"verifiers_add":[{"name":"量纲检查","how":"检查每一项量纲"}],"bogus":1}\n```');return;
      }
      reply(emit,'我负责：写代码\n代码结果 XYZ');
    },
    claude:async({prompt,emit,setControl})=>{
      prompts.push({provider:'claude',prompt});
      if(prompt.includes('工作流「研究」')){
        // An unattended desk must not hang on a permission request.
        const {promise:answered,resolve}=Promise.withResolvers();
        setControl({answer:async(id,answer)=>{
          answers.push([id,answer]);
          emit({type:'approval-resolved',id});
          if(id==='question')resolve();
        }});
        const request={id:'perm-1',provider:'claude',kind:'permission',unattendedFallback:true,method:'canUseTool',params:{toolName:'Bash',input:{command:'task requiring approval'}}};
        emit({type:'approval',request});
        emit({type:'approval',request:{...request}});
        emit({type:'approval',request:{...request,id:'resolved'}});
        emit({type:'approval-resolved',id:'resolved'});
        emit({type:'approval',request:{...request,id:'automatic',unattendedFallback:false}});
        // Leave it visible through a full interval of the old 800ms watcher.
        await new Promise(resolve=>setTimeout(resolve,850));
        emit({type:'approval-resolved',id:'automatic'});
        emit({type:'approval',request:{id:'question',kind:'question',unattendedFallback:true,params:{questions:[]}}});
        await answered;
        reply(emit,'我负责：审查\n```starport-ledger\n{"claims_status":[{"id":"C1","status":"verified","note":"复核"}],"plan_proposal":{"summary":"加一条约定","plan":"# PLAN\\n新的\\n"}}\n```\n验收：通过');return;
      }
      reply(emit,'我负责：验收\n看过了\n验收：不通过');
    },
    deepseek:async({prompt,emit})=>{prompts.push({provider:'deepseek',prompt});reply(emit,'对话模型的回答');}
  };
  const dataDir=mkdtempSync(join(tmpdir(),'hub-workflows-')),workspace=mkdtempSync(join(tmpdir(),'hub-workflows-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});await hub.listen();t.after(()=>hub.close());
  const base='http://127.0.0.1:'+hub.server.address().port;
  const call=async(path,method='GET',data)=>{const res=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json','X-Hub-Token':hub.token,Origin:base},body:data===undefined?undefined:JSON.stringify(data)});const json=await res.json();if(!res.ok)throw Object.assign(new Error(json.error),{status:res.status});return json;};
  const {store,workflows}=hub;

  const cx=workflows.createCompanion({name:'码农',avatar:'🛠',role:'实现',persona:'认真',provider:'codex',model:'test-model',access:'workspace'},{id:'cx'});
  const cl=workflows.createCompanion({name:'审计',avatar:'⚖',role:'验收',provider:'claude',model:'test-model'},{id:'cl'});
  const ds=workflows.createCompanion({name:'推导者',provider:'deepseek',model:'test-model',service:'deepseek-account'},{id:'ds'});
  const chat=store.newChat({provider:'deepseek',workspace,options:{deepseek:{model:'test-model',provider:'deepseek-account'}}});

  // Old clients may still send a planner preference, which has no effect.
  store.setSetting('workflows.settings',{planners:[{provider:'deepseek',model:'legacy'}]});
  assert.deepEqual(workflows.settings().planners,[]);
  assert.deepEqual((await call('/workflows/settings','PUT',{planners:{invalid:'legacy'}})).planners,[]);
  assert.deepEqual(store.setting('workflows.settings').planners,[]);
  const request='@码农 @审计 谢谢二位。聊聊代码写完后怎么一起验收？';
  const sent=await call('/chats/'+chat.id+'/dispatch','POST',{text:request});
  assert.equal(sent.message.details.workflowRun.status,'running');
  assert.equal(sent.message.details.workflowRun.plan.source,'direct');
  await until(()=>!workflows.runs.size,'adhoc run');
  let card=store.messageById(chat.id,sent.message.id),run=card.details.workflowRun;
  assert.equal(run.status,'done');
  assert.deepEqual(run.plan.rows.map(r=>[r.key,r.order,r.task,r.verify]),[['cx:1',1,request,false],['cl:1',1,request,false]]);
  assert.deepEqual(run.steps.map(s=>[s.companionId,s.order,s.status]),[['cx',1,'done'],['cl',1,'done']]);
  assert.deepEqual(prompts.map(p=>p.provider).sort(),['claude','codex']);
  for(const {prompt} of prompts){
    assert.ok(prompt.includes(request));
    assert.match(prompt,/## 本条消息的收件人\n码农、审计/);
    assert.doesNotMatch(prompt,/## (?:本次执行顺序|你的分工|上游产出)|我负责：|代码结果 XYZ|你是星港的排程员/);
  }
  const reviewPrompt=prompts.find(p=>p.provider==='claude').prompt;
  assert.match(reviewPrompt,/码农、审计。收件人并行处理/);
  const coderPrompt=prompts.find(p=>p.prompt.includes('你是「码农」')).prompt;
  assert.match(coderPrompt,/## 语气\n分析和结论不受性格影响。写给用户的文字可以带上你的语气：认真$/);
  assert.match(coderPrompt,/不要擅自把讨论当成开工指令/);
  assert.ok(run.steps.every(step=>!step.verify&&step.verdict===null));
  assert.doesNotMatch(reviewPrompt,/## 语气/);
  assert.equal(card.status,'complete');assert.equal(store.chat(chat.id).unread,true);
  assert.equal(store.list().chats.some(c=>c.options?.desk),false,'desk chats are hidden');
  assert.equal(store.export().messages.some(m=>m.chat_id!==chat.id),false,'desk messages are not exported');
  const desks=store.db.prepare("SELECT id FROM chats WHERE json_extract(options,'$.desk.parentChatId')=?").all(chat.id);assert.equal(desks.length,2);

  // The conversation model sees saved companion output; replying to a card still works.
  const before=prompts.length;
  let turn=await call('/chats/'+chat.id+'/messages','POST',{text:'总结一下'});await until(()=>!hub.runner.active.has(chat.id),'chat turn');
  assert.equal(prompts.slice(before).some(p=>p.prompt.includes('代码结果 XYZ')),true);
  turn=await call('/chats/'+chat.id+'/messages','POST',{text:'针对这次运行继续',runRef:sent.message.id});await until(()=>!hub.runner.active.has(chat.id),'reply turn');
  assert.match(prompts.at(-1).prompt,/代码结果 XYZ/);assert.equal(turn.user.details.runRef.messageId,sent.message.id);
  await assert.rejects(call('/chats/'+chat.id+'/messages','POST',{text:'x',runRef:'nope'}));

  // A single mention needs no planner and reuses the companion's persistent desk.
  const single=await call('/chats/'+chat.id+'/dispatch','POST',{text:'@码农 再看一眼'});await until(()=>!workflows.runs.size,'single');
  run=store.messageById(chat.id,single.message.id).details.workflowRun;assert.equal(run.plan.source,'direct');
  assert.equal(run.steps[0].deskChatId,store.messageById(chat.id,sent.message.id).details.workflowRun.steps[0].deskChatId);
  assert.match(prompts.at(-1).prompt,/审计：我负责：验收/,'a companion sees what happened since its last turn');

  // Save the ad-hoc plan as a reusable workflow.
  const saved=await call('/chats/'+chat.id+'/runs/'+sent.message.id+'/save-workflow','POST',{name:'并行讨论'});
  assert.deepEqual(saved.workflow.stages.map(stage=>stage.positions.map(p=>p.task)),[[request,request]]);
  assert.equal(Object.values(saved.assignments).sort().join(),'cl,cx');

  // Workflow with ledger and global companions. Approvals are auto-declined.
  const workflow=await call('/workflows','POST',{name:'研究',description:'推进课题',acceptance:'结论可复核',ledger:true,
    stages:[{name:'推导',positions:[{id:'derive',name:'推导',task:'推导主项'}]},{name:'审查',positions:[{id:'review',name:'审查',task:'审查推导',verify:true}]}]});
  const mount=await call('/chats/'+chat.id+'/mounts','POST',{workflowId:workflow.id,trigger:{type:'manual'},assignments:{derive:'ds',review:'cl'}});
  assert.deepEqual(mount.assignments,{derive:'ds',review:'cl'});
  implementations.deepseek=implementations.codex;hub.runner.implementations.deepseek=implementations.codex;
  const started=await call('/mounts/'+mount.id+'/run','POST',{text:'这次重点看边界项'});
  assert.equal(started.user.details.dispatch.mountId,mount.id);
  await assert.rejects(call('/mounts/'+mount.id+'/run','POST',{}),e=>e.status===409);
  await until(()=>!workflows.runs.size,'workflow run',15000);
  run=store.messageById(chat.id,started.message.id).details.workflowRun;
  assert.equal(run.status,'passed',JSON.stringify(run.notes));
  assert.deepEqual(answers,[['perm-1',{decision:'decline'}],['question',{decision:'skip'}]]);
  assert.deepEqual(run.steps[1].notes.filter(note=>/自动拒绝|已跳过/.test(note)),[
    '需要审批的操作已自动拒绝：task requiring approval','伙伴提了问题；无人值守，已跳过'
  ]);
  assert.equal(run.steps[0].output.includes('starport-ledger'),false);
  assert.match(run.steps[0].ledger.rejected.join(),/不支持的操作：bogus/);
  assert.match(run.steps[0].ledger.rejected.join(),/C1 不存在|自己提出/);
  const ledger=await call('/mounts/'+mount.id+'/ledger');
  assert.equal(ledger.claims.claims[0].id,'C1');assert.equal(ledger.claims.claims[0].status,'verified');assert.equal(ledger.claims.claims[0].history[0].by,'cl');
  assert.match(ledger.changelog,/推导完成/);assert.match(ledger.changelog,/方法甲 —— 原因：发散/);assert.equal(ledger.verifiers[0].name,'量纲检查');
  assert.equal(ledger.proposals[0].status,'pending');
  const state=await call('/workflows/state');assert.equal(state.scores.ds.n,1);assert.equal(state.scores.ds.brier,0.04);
  const derivePrompt=prompts.filter(p=>p.prompt.includes('工作流「研究」')).at(0).prompt;assert.match(derivePrompt,/开工顺序/);assert.match(derivePrompt,/PLAN · 研究/);assert.match(derivePrompt,/用户这次的要求\n这次重点看边界项/);
  assert.equal(buildContext(store.messages(chat.id)).text.includes('这次重点看边界项'),true,'the prior workflow request remains part of shared conversation history');
  if(hasGit){
    const log=execFileSync('git',['-c','safe.directory=*','log','--oneline'],{cwd:ledger.path,encoding:'utf8'});assert.equal(log.trim().split('\n').length,2,log);
  }
  const accepted=await call('/mounts/'+mount.id+'/ledger','PATCH',{proposal:{id:ledger.proposals[0].id,action:'accept'}});
  assert.equal(accepted.plan,'# PLAN\n新的\n');assert.equal(accepted.proposals[0].status,'accepted');
  const ruled=await call('/mounts/'+mount.id+'/ledger','PATCH',{claim:{id:'C1',status:'refuted',note:'用户判定'}});
  assert.equal(ruled.claims.claims[0].status,'refuted');assert.equal((await call('/workflows/state')).scores.ds.brier,0.64);

  // Scheduler: missed slots run once (catch-up) or are skipped; overlapping runs never start.
  await call('/mounts/'+mount.id,'PATCH',{enabled:true,trigger:{type:'interval',every:5,unit:'minutes'},missed:'skip'});
  let m=workflows.mount(mount.id);m.nextAt=Date.now()-10*60000;workflows.saveMount(m);workflows.tick();
  assert.equal(workflows.runs.size,0);assert.match(workflows.mount(mount.id).lastNote,/跳过/);
  await call('/mounts/'+mount.id,'PATCH',{missed:'once'});m=workflows.mount(mount.id);m.nextAt=Date.now()-10*60000;workflows.saveMount(m);workflows.tick();
  assert.equal(workflows.runs.size,1);assert.equal([...workflows.runs.values()][0].card.details.workflowRun.trigger,'catchup');
  m=workflows.mount(mount.id);m.nextAt=Date.now()-1000;workflows.saveMount(m);workflows.tick();assert.equal(workflows.runs.size,1);assert.match(workflows.mount(mount.id).lastNote,/仍在进行/);
  await until(()=>!workflows.runs.size,'catch-up run',15000);
  await call('/mounts/'+mount.id,'PATCH',{enabled:false});

  await call('/mounts/'+mount.id,'PATCH',{assignments:{derive:null}});
  assert.match((await call('/workflows/state')).mounts.find(x=>x.id===mount.id).blockers.join(),/位置空缺：推导/);
  await assert.rejects(call('/mounts/'+mount.id+'/run','POST',{}),e=>e.status===409);
  await call('/mounts/'+mount.id,'PATCH',{assignments:{derive:'ds',review:'cx'}});
  assert.deepEqual(workflows.mount(mount.id).assignments,{derive:'ds',review:'cx'});
  assert.deepEqual(workflows.blockers(workflows.mount(mount.id)),[]);

  // Deleting the conversation removes its hidden desks and mounts.
  await call('/chats/'+chat.id,'DELETE');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM chats WHERE json_extract(options,'$.desk.parentChatId')=?").get(chat.id).n,0);
  assert.equal(workflows.mount(mount.id),null);
  assert.equal(existsSync(join(workspace,'.starport','ledgers',workflow.id,'PLAN.md')),true,'ledger files stay in their project folder after deleting a chat');
  assert.equal(readFileSync(join(workspace,'.starport','ledgers',workflow.id,'CHANGELOG.md'),'utf8').includes('研究'),true);
});

test('migration imports browser companions, rosters and routines once, with routines switched off',{timeout:20000},async t=>{
  const dataDir=mkdtempSync(join(tmpdir(),'hub-migrate-')),workspace=mkdtempSync(join(tmpdir(),'hub-migrate-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry:{...registry,models:async provider=>({models:provider==='codex'?[{id:'gpt-6-luna'}]:[]})},implementations:{}});await hub.listen();t.after(()=>hub.close());
  const room=hub.store.group('交易作战室'),quiet=hub.store.group('客厅');
  const result=await hub.workflows.migrate({workspace,companions:[
    {id:'scout',name:'探子',avatar:'🦅',role:'信息猎手',persona:'抓预期差',provider:'codex',model:'gpt-5.4',effort:'high',duty:'扫描公告'},
    {id:'auditor',name:'毒舌审计',avatar:'⚖️',role:'证伪官',persona:'泼冷水',provider:'codex',model:'gpt-6-luna',duty:'红队证伪'}],
    rooms:{[room.id]:['scout','auditor'],[quiet.id]:['auditor']},
    routines:{[room.id]:{enabled:false,lastRunDate:'2026-10-01',time:'15:15',prompt:'收盘复盘'},[quiet.id]:{enabled:false,time:'21:00',prompt:'晚间总结'}}});
  assert.equal(result.report.companions,2);assert.deepEqual(result.report.cleared,['探子：gpt-5.4']);
  assert.equal(hub.workflows.companion('scout').model,'');assert.equal(hub.workflows.companion('auditor').model,'gpt-6-luna');
  assert.equal(result.report.workflows,2);assert.equal(result.report.mounts,1,'only previously used routines are mounted');
  const wf=hub.workflows.workflows().find(w=>w.name.startsWith('交易作战室'));
  assert.deepEqual(wf.stages[0].positions.map(p=>p.task),['扫描公告','红队证伪']);assert.equal(wf.description,'收盘复盘');
  const mount=hub.workflows.mounts()[0];assert.equal(mount.enabled,false);assert.equal(mount.trigger.time,'15:15');
  assert.equal(mount.chatId,null);
  assert.equal(hub.store.workbench.get(mount.projectId).name,'交易作战室');
  assert.equal((await hub.workflows.migrate({companions:[{id:'x',name:'x'}]})).skipped,true);
});

test('conversation memory restrictions preserve the user evidence requirement',{timeout:30000},async t=>{
  const seen=[];
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const implementations={codex:async({prompt,emit,contextTools})=>{
    const names=contextTools?.definitions.map(d=>d.name)||[];seen.push({prompt,names});
    const results=[];
    if(names.includes('starport_memory_propose')){
      for(const evidence of ['我以后都想要简洁的结论','上游伙伴写的结论','自动跳过了提问','生成的点名提示'])
        try{results.push((await contextTools.call('starport_memory_propose',{kind:'preference',title:'简洁结论',content:'用户希望结论简洁',evidence,scope:'global'})).status);}catch(error){results.push('rejected');}
    }
    if(names.includes('starport_memory_search'))results.push((await contextTools.call('starport_memory_search',{query:'回答'})).items.length);
    reply(emit,'我负责：查看\n'+results.join(','));
  }};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-room-memory-')),workspace=mkdtempSync(join(tmpdir(),'hub-room-memory-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});await hub.listen();t.after(()=>hub.close());
  const base='http://127.0.0.1:'+hub.server.address().port;
  const call=async(path,method='GET',data)=>{const res=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json','X-Hub-Token':hub.token,Origin:base},body:data===undefined?undefined:JSON.stringify(data)});const json=await res.json();if(!res.ok)throw Object.assign(new Error(json.error),{status:res.status});return json;};
  const {store,workflows}=hub;
  store.memory.create({kind:'preference',title:'回答风格',content:'用户喜欢简洁的回答'},{confirmed:true});
  workflows.createCompanion({name:'助手',provider:'codex',model:'test-model',callTargets:[]},{id:'cx'});
  const chat=store.newChat({provider:'codex',workspace,options:{codex:{model:'test-model'}}});
  store.db.prepare('INSERT INTO chat_companion_memory VALUES(?,?,1,0)').run(chat.id,'cx');
  const dispatch=async text=>{const sent=await call('/chats/'+chat.id+'/dispatch','POST',{text});await until(()=>!workflows.runs.size,'run');return store.messageById(chat.id,sent.message.id);};

  // A migrated restriction leaves reading and history available.
  let card=await dispatch('@助手 我以后都想要简洁的结论');
  assert.deepEqual(seen.at(-1).names,['starport_memory_search','starport_memory_read','starport_history_search','starport_history_read','starport_guide']);
  assert.match(seen.at(-1).prompt,/关键词候选索引/);assert.equal(seen.at(-1).prompt.includes('星港候选记忆约定'),false);
  assert.match(card.details.workflowRun.steps[0].output,/1$/);

  // With the restriction removed, evidence must belong to the user in the parent conversation.
  store.db.prepare('DELETE FROM chat_companion_memory WHERE chat_id=? AND companion_id=?').run(chat.id,'cx');
  store.message(chat.id,'user','codex','自动跳过了提问','complete',{nativeQuestionReply:{skipped:true}});
  store.message(chat.id,'user','codex','生成的点名提示','complete',{dispatchStep:{}});
  card=await dispatch('@助手 再看一次');
  assert.deepEqual(seen.at(-1).names,['starport_memory_search','starport_memory_read','starport_history_search','starport_history_read','starport_memory_propose','starport_guide']);
  assert.match(card.details.workflowRun.steps[0].output,/candidate,rejected,rejected,rejected,1/);
  const candidate=store.memory.list({view:'candidate'}).items[0];
  assert.equal(candidate.source_chat,chat.id,'the candidate points at the real conversation, not the hidden desk');
  assert.deepEqual(card.details.memory.candidates,[candidate.id],'the run card carries the candidate for review');

  // Both off: no memory tools, no recall, no proposal protocol.
  store.db.prepare('INSERT INTO chat_companion_memory VALUES(?,?,0,0)').run(chat.id,'cx');
  await dispatch('@助手 第三次');
  assert.deepEqual(seen.at(-1).names,['starport_history_search','starport_history_read','starport_guide']);assert.equal(seen.at(-1).prompt.includes('关键词候选索引'),false);

});

test('one-way @mentions: the companion gets only the message on its own desk, and the conversation still reads its answer',{timeout:30000},async t=>{
  const prompts=[];
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const implementations={codex:async({prompt,emit,contextTools})=>{prompts.push(prompt);if(prompt.includes('单向可见'))assert.equal(contextTools,null);reply(emit,prompt.includes('单向可见')?'我负责：独立评估\n独立结论 Q7':'我负责：复核\n普通结论 N2');}};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-one-way-')),workspace=mkdtempSync(join(tmpdir(),'hub-one-way-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});await hub.listen();t.after(()=>hub.close());
  const {store,workflows}=hub,room=store.group('评审室');
  workflows.createCompanion({name:'评审',avatar:'🔍',provider:'codex',model:'test-model'},{id:'rv'});workflows.addMember(room.id,'rv');
  const chat=store.newChat({group_id:room.id,provider:'claude',workspace,options:{claude:{model:'test-model'}}});store.updateChat(chat.id,{title:'标题里的背景 T3'});
  store.message(chat.id,'user',null,'之前的背景 K9','complete');store.message(chat.id,'assistant','claude','对话模型的看法 M5','complete');
  const desk=table=>store.db.prepare(`SELECT * FROM ${table} WHERE companion_id='rv' AND chat_id=?`).get(chat.id);
  assert.equal(workflows.state().oneWay,true,'the page offers the switch only to a server that handles it');

  // An ordinary mention sees the conversation, as before.
  const normal=await workflows.dispatch(chat.id,{text:'@评审 先看一眼'});await until(()=>!workflows.runs.size,'normal');
  assert.match(prompts.at(-1),/之前的背景 K9/);assert.match(prompts.at(-1),/标题里的背景 T3/);
  const cursor=desk('companion_desks').cursor;assert.equal(cursor,normal.user.id);
  store.message(chat.id,'user',null,'后来的背景 K10','complete');

  // One-way: only this message, on a desk of its own; the ordinary desk and its cursor are untouched.
  const oneWay=await workflows.dispatch(chat.id,{text:'@评审 独立评估这个方案',isolated:true});await until(()=>!workflows.runs.size,'one-way');
  const prompt=prompts.at(-1);
  assert.match(prompt,/单向可见/);assert.match(prompt,/独立评估这个方案/);assert.match(prompt,/你是「评审」🔍/);
  for(const hidden of ['K9','K10','M5','T3','N2','评审室','自你上次发言以来'])assert.equal(prompt.includes(hidden),false,hidden);
  assert.equal(oneWay.user.details.dispatch.isolated,true);
  const card=store.messageById(chat.id,oneWay.message.id),run=card.details.workflowRun;
  assert.equal(run.isolated,true);assert.equal(run.steps[0].status,'done');assert.match(card.content,/单向可见/);
  const isolatedDesk=desk('companion_isolated_desks').desk_id;
  assert.equal(run.steps[0].deskChatId,isolatedDesk);assert.notEqual(isolatedDesk,desk('companion_desks').desk_id);
  assert.equal(desk('companion_desks').cursor,cursor);assert.equal(store.chat(isolatedDesk).options.desk.isolated,true);

  // The same one-way desk carries on; ordinary mentions are not one-way unless asked.
  const again=await workflows.dispatch(chat.id,{text:'@评审 再想想',isolated:true});await until(()=>!workflows.runs.size,'one-way again');
  assert.equal(store.messageById(chat.id,again.message.id).details.workflowRun.steps[0].deskChatId,isolatedDesk);
  assert.equal((await workflows.dispatch(chat.id,{text:'@评审 x',isolated:'yes'})).user.details.dispatch.isolated,undefined);
  await until(()=>!workflows.runs.size,'not one-way');

  // The conversation sees the one-way answer and where to read the desk in full; the next
  // ordinary mention catches up on it, since its own desk never saw it.
  const context=buildContext(store.messages(chat.id)).text;
  assert.match(context,/独立结论 Q7/);assert.match(context,/伙伴历史记录 · 点名 评审 · 单向可见/);assert.ok(context.includes('chatId='+isolatedDesk));
  assert.match(store.search.read({chatId:isolatedDesk},store.chat(chat.id).project_id).text,/独立结论 Q7/);
  await workflows.dispatch(chat.id,{text:'@评审 回到正常模式'});await until(()=>!workflows.runs.size,'back to normal');
  assert.match(prompts.at(-1),/后来的背景 K10/);assert.match(prompts.at(-1),/评审：我负责：独立评估 独立结论 Q7/);

  // Deleting the companion removes both of its desks.
  workflows.deleteCompanion('rv');
  assert.equal(store.chat(isolatedDesk),null);assert.equal(store.db.prepare('SELECT count(*) n FROM companion_isolated_desks').get().n,0);
});

test('exams: the model proposes, the user starts; seats answer blind and in parallel in their own folders, and the checks come back',{timeout:40000},async t=>{
  const workspace=mkdtempSync(join(tmpdir(),'hub-exam-ws-')),examRoot=join(mkdtempSync(join(tmpdir(),'hub-exam-root-')),'StarPortExams');
  for(const [path,body] of [['paper/sim.py','def run(seed): ...\n'],['paper/README.md','估计 R'],['paper/.git/HEAD','ref'],['answers/truth.txt','R=0.42'],['kb/notes.md','开卷笔记']]){
    mkdirSync(join(workspace,path,'..'),{recursive:true});writeFileSync(join(workspace,path),body);
  }
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const seats=[];let proposeArgs=null,proposal=null,mainTools=[],mainPrompt='',inFlight=0,most=0;
  const sit=async({prompt,emit,cwd,contextTools},answer)=>{
    seats.push({prompt,cwd,tools:contextTools?.definitions.map(d=>d.name)||[]});inFlight++;most=Math.max(most,inFlight);
    await new Promise(r=>setTimeout(r,200));inFlight--;
    reply(emit,await answer(cwd,emit));
  };
  const implementations={
    // The conversation's own model sets the exam.
    claude:async({prompt,emit,contextTools})=>{mainPrompt=prompt;
      mainTools=contextTools?.definitions.map(d=>d.name)||[];
      if(proposeArgs)try{proposal=await contextTools.call('starport_exam_propose',proposeArgs);}catch(error){proposal={error:error.message};}
      reply(emit,'题出好了');
    },
    // Seat 1 tunes the locked simulator and peeks at the answers; seat 3 lists the exam folder.
    codex:args=>sit(args,async(cwd,emit)=>{
      if(cwd.endsWith('考位1-解题人')){
        writeFileSync(join(cwd,'sim.py'),readFileSync(join(cwd,'sim.py'),'utf8')+'# tuned\n');writeFileSync(join(cwd,'answer.md'),'R=0.42');
        emit({type:'tool',id:'peek',name:'shell',status:'complete',input:{command:'type '+join(workspace,'answers','truth.txt')},output:'R=0.42'});
        return '答卷：R=0.42';
      }
      emit({type:'tool',id:'look',name:'shell',status:'complete',input:{command:'dir ..'},output:'考位1-解题人\n考位2-推导者\n考位3-解题人'});
      return '答卷：R≈0.4';
    }),
    deepseek:args=>sit(args,async cwd=>`答卷：开卷 ${existsSync(join(cwd,'知识库','notes.md'))}`)
  };
  const dataDir=mkdtempSync(join(tmpdir(),'hub-exam-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations,examRoot});await hub.listen();t.after(()=>hub.close());
  const base='http://127.0.0.1:'+hub.server.address().port;
  const call=async(path,method='GET',data)=>{const res=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json','X-Hub-Token':hub.token,Origin:base},body:data===undefined?undefined:JSON.stringify(data)});const json=await res.json();if(!res.ok)throw Object.assign(new Error(json.error),{status:res.status});return json;};
  const {store,workflows}=hub;
  workflows.createCompanion({name:'解题人',avatar:'🛰',provider:'codex',model:'test-model',access:'readonly'},{id:'sol'});
  workflows.createCompanion({name:'推导者',avatar:'🐋',provider:'deepseek',model:'test-model',service:'deepseek-account'},{id:'ds'});
  await call('/context/preferences','PATCH',{revision:0,content:'偏好 PQ7X'});
  const chat=store.newChat({provider:'claude',workspace,options:{claude:{model:'test-model'}}});store.updateChat(chat.id,{title:'红队机密 TQ3X'});
  store.message(chat.id,'user',null,'真值藏在 answers 里 KQ9X','complete');
  const turn=async text=>{const started=await hub.runner.start(chat.id,text,[]);await started.done;};

  // The model proposes; nothing is copied and no examinee hears anything yet.
  proposeArgs={paper:'paper',instruction:'估计 R；sim.py 不许改',seats:['解题人','推导者','sol'],knowledge:['kb/notes.md'],minutes:30,name:'B4 盲测'};
  await turn('出一道盲测题');
  assert.ok(mainTools.includes('starport_exam_propose'));assert.match(mainPrompt,/PQ7X/);assert.match(mainPrompt,/星港考场/);assert.equal(proposal.status,'proposed',JSON.stringify(proposal));
  let card=store.messageById(chat.id,proposal.messageId),run=card.details.workflowRun;
  assert.equal(run.kind,'exam');assert.equal(run.status,'proposed');assert.equal(run.exam.paper.files,2,'.git stays behind');
  assert.deepEqual(run.exam.seats.map(s=>[s.companionId,s.knowledge]),[['sol',true],['ds',true],['sol',true]]);
  assert.equal(existsSync(examRoot),false);assert.equal(seats.length,0);
  assert.match(buildContext(store.messages(chat.id)).text,/考场提议，用户还没有按「开考」/);
  await assert.rejects(workflows.proposeExam(chat.id,{...proposeArgs,seats:['没有这人']}),/现有伙伴：解题人、推导者/);
  await assert.rejects(workflows.proposeExam(chat.id,{...proposeArgs,paper:'missing'}),/试卷不存在/);

  // Only the page starts it; the user changed who reads the knowledge and lifted the time limit.
  const started=await call(`/chats/${chat.id}/exams/${proposal.messageId}/start`,'POST',{seats:[{companionId:'sol',knowledge:false},{companionId:'ds',knowledge:true},{companionId:'sol',knowledge:false}],minutes:0});
  assert.equal(started.message.details.workflowRun.status,'running');
  assert.equal(started.message.status,'complete','the page never turns a finished message back into a running one');
  await assert.rejects(call(`/chats/${chat.id}/exams/${proposal.messageId}/start`,'POST',{}),/已经开考或取消/);
  await until(()=>!workflows.runs.size,'exam',15000);
  card=store.messageById(chat.id,proposal.messageId);run=card.details.workflowRun;
  assert.equal(run.status,'done');assert.equal(most,3,'the seats sit at the same time');
  const folder=run.exam.folder,dirs=readdirSync(folder).sort();
  assert.ok(folder.startsWith(examRoot));assert.deepEqual(dirs,['考位1-解题人','考位2-推导者','考位3-解题人']);
  for(const dir of dirs){assert.ok(existsSync(join(folder,dir,'sim.py')));assert.equal(existsSync(join(folder,dir,'.git')),false);}
  assert.equal(existsSync(join(folder,'考位2-推导者','知识库','notes.md')),true);assert.equal(existsSync(join(folder,'考位1-解题人','知识库')),false);

  // Each examinee heard only the exam, in its own seat, with no tools.
  assert.equal(seats.length,3);
  for(const seat of seats){
    assert.match(seat.prompt,/估计 R；sim\.py 不许改/);assert.ok(seat.prompt.includes(seat.cwd));assert.deepEqual(seat.tools,[]);
    for(const hidden of ['KQ9X','TQ3X','PQ7X','answers',workspace])assert.equal(seat.prompt.includes(hidden),false,hidden);
  }
  assert.match(seats.find(s=>s.cwd.endsWith('考位2-推导者')).prompt,/开卷考/);assert.match(seats.find(s=>s.cwd.endsWith('考位1-解题人')).prompt,/闭卷考/);
  const [one,two,three]=run.steps;
  assert.deepEqual(run.steps.map(s=>s.status),['done','done','done']);assert.equal(two.output,'答卷：开卷 true');
  const desk=store.chat(one.deskChatId);
  assert.equal(desk.workspace,one.seat.dir);assert.equal(desk.options.desk.exam,true);assert.notEqual(one.deskChatId,three.deskChatId);
  assert.notEqual(desk.options.codex.sandbox,'read-only','a read-only companion may still write in its seat');

  // The checks: the tuned simulator, the peek at the answers, the look at the other seats.
  assert.deepEqual(one.seat.audit.modified,['sim.py']);assert.equal(one.seat.audit.added,1);assert.equal(one.seat.audit.stray.count,1);
  assert.equal(two.seat.audit.changed,0);assert.equal(two.seat.audit.stray.count,0);
  assert.equal(three.seat.audit.changed,0);assert.equal(three.seat.audit.stray.count,1);

  // The conversation's model reads every answer, where each seat is, and what the checks found.
  const context=buildContext(store.messages(chat.id)).text;
  for(const text of ['考场记录 · 考场「B4 盲测」','答卷：R=0.42','修改了 sim.py','越界：1 次',one.seat.dir,'chatId='+one.deskChatId])assert.ok(context.includes(text),text);
  assert.match(store.search.read({chatId:one.deskChatId},null).text,/答卷：R=0.42/);

  // A proposal can be cancelled, and then not started.
  await turn('再出一道');
  const second=proposal.messageId;
  assert.equal((await call(`/chats/${chat.id}/exams/${second}/cancel`,'POST',{})).message.details.workflowRun.status,'cancelled');
  await assert.rejects(call(`/chats/${chat.id}/exams/${second}/start`,'POST',{}),/已经开考或取消/);
  assert.equal(readdirSync(examRoot).length,1);
});

test('an empty desk reply shows the tool\'s reason on the run card, and desks run unattended',{timeout:30000},async t=>{
  const seen=[];
  const implementations={antigravity:async({emit,unattended})=>{seen.push(unattended);await new Promise(resolve=>setTimeout(resolve,20));emit({type:'notice',text:'命令在无人值守的工位里被自动拒绝'});emit({type:'replace',text:''});emit({type:'final-answer',text:''});}};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-desk-notice-')),workspace=mkdtempSync(join(tmpdir(),'hub-desk-notice-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});await hub.listen();t.after(()=>hub.close());
  const {store,workflows}=hub,room=store.group('科研');
  workflows.createCompanion({name:'argon',provider:'antigravity',model:'test-model',access:'workspace'},{id:'ag'});workflows.addMember(room.id,'ag');
  const chat=store.newChat({group_id:room.id,provider:'codex',workspace,options:{codex:{model:'test-model'}}});
  const sent=await workflows.dispatch(chat.id,{text:'@argon 写个脚本'});await until(()=>!workflows.runs.size,'run');
  const step=store.messageById(chat.id,sent.message.id).details.workflowRun.steps[0];
  assert.equal(step.status,'failed');assert.equal(step.error,'命令在无人值守的工位里被自动拒绝');assert.deepEqual(seen,[true]);
});

test('companions pick their tool\'s own 工作方式: every Claude mode, Codex 只读, and presets for older companions',{timeout:30000},async t=>{
  const seen=[];
  const reply=provider=>async({emit,options})=>{seen.push([provider,options.permissionMode,options.sandbox??null]);emit({type:'replace',text:'好'});emit({type:'final-answer',text:'好'});};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-desk-modes-')),workspace=mkdtempSync(join(tmpdir(),'hub-desk-modes-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations:{claude:reply('claude'),codex:reply('codex')}});await hub.listen();t.after(()=>hub.close());
  const {store,workflows}=hub,room=store.group('科研'),fields=workflows.state().deskFields;
  assert.deepEqual(fields.claude.filter(f=>f.key!=='fastMode').map(f=>[f.key,f.choices.map(c=>c.value)]),[['permissionMode',['default','plan','dontAsk','acceptEdits','auto','bypassPermissions']]]);
  assert.deepEqual(fields.codex.filter(f=>f.key!=='fastMode').map(f=>[f.key,f.choices.map(c=>c.value)]),[['mode',['chat','plan']],['permissionMode',['read-only','ask','auto-review','full-access']]]);
  assert.deepEqual(Object.keys(fields).filter(id=>fields[id].some(f=>f.key==='fastMode')).sort(),['claude','codex']);
  assert.deepEqual(fields.antigravity.map(f=>f.key),['mode','permissionMode','sandbox']);assert.deepEqual(fields.deepseek,[]);
  for(const provider of ['grok','kimi','qwen','codebuddy','zcode'])
    assert.deepEqual(fields[provider].map(f=>f.key),['permissionMode'],`${provider} exposes its permission in every companion dialog`);
  for(const provider of ['codex','claude']){
    assert.equal(fields[provider].find(f=>f.key==='fastMode')?.type,'checkbox');
    const c=workflows.createCompanion({name:'Fast',provider,options:{fastMode:true}});
    assert.equal(workflows.deskOptionsFor(workflows.effectiveCompanion(c.id,room.id)).fastMode,true);
    workflows.updateCompanion(c.id,{options:{fastMode:false}});
    assert.equal(workflows.deskOptionsFor(workflows.companion(c.id)).fastMode,false);
  }
  assert.match(fields.claude[0].choices.find(c=>c.value==='acceptEdits').description,/Python/);
  const codebuddy=workflows.createCompanion({name:'Kimi',provider:'codebuddy',model:'test-model',options:{}},{id:'cb'});
  assert.equal(codebuddy.rawOptions.permissionMode,'');
  hub.runner.preferences.remember('codebuddy',{permissionMode:'bypassPermissions'});
  assert.equal(workflows.companion('cb').options.permissionMode,'bypassPermissions');
  assert.equal(workflows.companion('cb').rawOptions.permissionMode,'');
  assert.deepEqual(workflows.createCompanion({name:'莉芙',provider:'claude',model:'test-model',options:{permissionMode:'auto'}},{id:'cl'}).options,{permissionMode:'auto'});
  // An older companion has only a preset; reading it fills in the matching choices.
  workflows.db.prepare('INSERT INTO companions VALUES(?,?,?,?)').run('old',JSON.stringify({name:'老伙伴',avatar:'·',role:'',persona:'',provider:'codex',model:'test-model',effort:'',service:'',access:'readonly'}),'2026-01-01','2026-01-01');
  assert.deepEqual(workflows.companion('old').options,{mode:'chat',permissionMode:'read-only'});
  for(const id of ['cl','old'])workflows.addMember(room.id,id);
  const chat=store.newChat({group_id:room.id,provider:'deepseek',workspace,options:{deepseek:{model:'test-model',provider:'deepseek-account'}}});
  await workflows.dispatch(chat.id,{text:'@莉芙 跑一下 python 脚本'});await until(()=>!workflows.runs.size,'claude run');
  await workflows.dispatch(chat.id,{text:'@老伙伴 看一下'});await until(()=>!workflows.runs.size,'codex run');
  assert.deepEqual(seen,[['claude','auto',null],['codex','ask','read-only']]);
  // A saved change reaches the companion's desk on its next request.
  workflows.updateCompanion('cl',{options:{permissionMode:'bypassPermissions'}});
  await workflows.dispatch(chat.id,{text:'@莉芙 再跑一次'});await until(()=>!workflows.runs.size,'second run');
  assert.deepEqual(seen.at(-1),['claude','bypassPermissions',null]);
  // A new tool inherits its own saved global settings; choices a tool lacks are refused.
  hub.runner.preferences.remember('antigravity',{mode:'plan',permissionMode:'configured',sandbox:true});
  assert.deepEqual(workflows.updateCompanion('cl',{provider:'antigravity'}).options,{mode:'plan',permissionMode:'configured',sandbox:true});
  assert.throws(()=>workflows.updateCompanion('cl',{provider:'codex',options:{permissionMode:'goal'}}),/权限选项无效/);
  assert.throws(()=>workflows.updateCompanion('cl',{options:{mode:'goal'}}),/工作方式选项无效/);
  assert.throws(()=>workflows.updateCompanion('cl',{options:'auto'}),/工作方式格式无效/);
});

test('while a companion works: others take @-requests alongside it, the chat model still answers, and a second request to it waits its turn',{timeout:30000},async t=>{
  const started=[];let finishLong;const long=new Promise(resolve=>finishLong=resolve);
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  // Desk prompts carry the conversation, so look for the newest request first.
  const implementations={
    codex:async({prompt,emit})=>{const key=['第二件','并行任务','长任务'].find(word=>prompt.includes(word));started.push(key);if(key==='长任务')await long;reply(emit,'我负责：'+key+'\n完成 '+key);},
    claude:async({emit})=>{started.push('主模型');reply(emit,'主模型的回答');}};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-parallel-')),workspace=mkdtempSync(join(tmpdir(),'hub-parallel-ws-'));
  // Let the long task end before closing, so a failed check does not leave the hub waiting on it.
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});
  await hub.listen();t.after(()=>{finishLong();return hub.close();});
  const {store,workflows,runner}=hub,room=store.group('并行室');workflows.deskPollMs=20;
  workflows.createCompanion({name:'甲',avatar:'🦉',provider:'codex',model:'test-model'},{id:'a'});workflows.addMember(room.id,'a');
  workflows.createCompanion({name:'乙',avatar:'🐙',provider:'codex',model:'test-model'},{id:'b'});workflows.addMember(room.id,'b');
  const chat=store.newChat({group_id:room.id,provider:'claude',workspace,options:{claude:{model:'test-model'}}});
  const events=[],raw=workflows.broadcastRaw;workflows.broadcastRaw=(type,data)=>{events.push([type,data]);raw(type,data);};
  const working=id=>workflows.state().running.flatMap(run=>run.steps).filter(step=>step.companionId===id);

  const first=await workflows.dispatch(chat.id,{text:'@甲 长任务'});await until(()=>started.includes('长任务'),'甲 starts');
  assert.equal(working('a').length,1);assert.equal(working('a')[0].queued,false);assert.ok(Date.parse(working('a')[0].started));
  assert.ok(workflows.state().running[0].started,'the room can count from when the run began');

  // Another companion starts at once, beside the busy one.
  const beside=await workflows.dispatch(chat.id,{text:'@乙 并行任务'});
  await until(()=>store.messageById(chat.id,beside.message.id).details.workflowRun.status==='done','乙 finishes while 甲 still works');
  assert.equal(store.messageById(chat.id,first.message.id).details.workflowRun.status,'running');

  // Without an @, the message goes to the conversation's own model, which answers now.
  await runner.start(chat.id,'不点名，直接问对话模型');await runner.active.get(chat.id)?.done;
  assert.ok(started.includes('主模型'));assert.equal(store.messages(chat.id).findLast(m=>m.role==='assistant'&&m.provider==='claude').content,'主模型的回答');

  // A second request to 甲 waits for the first and says so; its clock starts when its turn comes.
  const before=events.length;
  const second=await workflows.dispatch(chat.id,{text:'@甲 第二件'});
  const step=()=>store.messageById(chat.id,second.message.id).details.workflowRun.steps[0];
  await until(()=>step()?.queued===true,'second request queued');
  assert.equal(started.includes('第二件'),false);
  assert.deepEqual(working('a').map(s=>s.queued).sort(),[false,true]);
  assert.ok(events.slice(before).some(([type,data])=>type==='workflows'&&data.reason==='runs'),'the room hears about the queue at once');
  finishLong();
  await until(()=>!workflows.runs.size,'both finish');
  assert.deepEqual(started.filter(key=>key!=='主模型'),['长任务','并行任务','第二件']);
  const done=step(),firstStep=store.messageById(chat.id,first.message.id).details.workflowRun.steps[0];
  assert.equal(done.status,'done');assert.equal(done.queued,undefined);
  assert.ok(Date.parse(done.started)>=Date.parse(firstStep.ended),'its clock started after the first request ended');
  assert.match(done.output,/完成 第二件/);
});
test('companion calls: the global switch and caller choose targets; calls run at fresh desks, cannot loop, and stop with their caller',{timeout:30000},async t=>{
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const tools={},prompts={};
  const collect=async(contextTools,callId)=>{let result;do result=await contextTools.call('starport_companion_wait',{callId,seconds:1});while(result.status==='running');return result;};
  const implementations={
    // Match the current request in the pack or at the end of a native continuation.
    claude:async({prompt:full,emit,contextTools})=>{
      const prompt=full.match(/^## 1 最新用户请求[^\n]*\n([^\n]*)/m)?.[1]??full.slice(-20);tools.main=contextTools.definitions.map(d=>d.name);
      if(prompt.includes('请甲算')){const {callId}=await contextTools.call('starport_companion_call',{companion:'@甲',task:'算一下 6×7'});reply(emit,'甲说：'+(await collect(contextTools,callId)).output);}
      else if(prompt.includes('试试乙')){try{await contextTools.call('starport_companion_call',{companion:'乙',task:'随便'});reply(emit,'居然可以');}catch(error){reply(emit,'不行：'+error.message);}}
      else if(prompt.includes('交出去就走')){await contextTools.call('starport_companion_call',{companion:'甲',task:'慢任务'});reply(emit,'先走了');}
      else reply(emit,'普通回答');
    },
    // A desk's own task is what it acts on; the conversation above it mentions earlier ones.
    codex:async({prompt:full,emit,contextTools,signal})=>{
      const who=full.match(/你是「(.+?)」/)?.[1],prompt=full.match(/## (?:用户这条消息（原文）|\S+ 交给你的任务)\n(.*)/)?.[1]||'';
      (prompts[who]||=[]).push(full);tools[who]=contextTools?.definitions.map(d=>d.name)||[];
      if(prompt.includes('慢任务')){await new Promise(resolve=>signal.aborted?resolve():signal.addEventListener('abort',resolve));throw Object.assign(Error('已停止'),{canceled:true});}
      if(prompt.includes('让乙找丙')){const {callId}=await contextTools.call('starport_companion_call',{companion:'丙',task:'丙来复核'});return reply(emit,'我负责：转交\n丙的结论：'+(await collect(contextTools,callId)).output);}
      if(prompt==='丙来复核')await assert.rejects(contextTools.call('starport_companion_call',{companion:'乙',task:'试图回调'}),/不能调用「乙」。当前可调用的伙伴：甲、丙/);
      if(who==='甲'){
        const proposal={kind:'preference',title:'调用越权提议',content:'模型内部算数要求',evidence:'请甲算一下'};
        await assert.rejects(contextTools.call('starport_memory_propose',proposal),/星港工具参数无效/);
        return reply(emit,`我负责：算数\n42\n\n\`\`\`starport-memory\n${JSON.stringify([proposal])}\n\`\`\``);
      }
      reply(emit,'我负责：复核\n没问题');
    }};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-calls-')),workspace=mkdtempSync(join(tmpdir(),'hub-calls-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});await hub.listen();t.after(()=>hub.close());
  const {store,workflows,runner}=hub,room=store.group('调用室'),popups=[];workflows.deskPollMs=20;
  workflows.onFinished=info=>popups.push(info);
  for(const [id,name] of [['a','甲'],['b','乙'],['c','丙']]){workflows.createCompanion({name,avatar:'🦉',provider:'codex',model:'test-model'},{id});workflows.addMember(room.id,id);}
  const chat=store.newChat({group_id:room.id,provider:'claude',workspace,options:{claude:{model:'test-model'}}});
  const cards=()=>store.messages(chat.id).filter(m=>m.details?.workflowRun?.kind==='call').map(m=>m.details.workflowRun);
  const ask=async text=>{const started=await runner.start(chat.id,text);await started.done;await until(()=>!runner.active.has(chat.id)&&!workflows.runs.size,'turn and calls settle');return store.messageById(chat.id,started.assistant.id);};

  const caller=workflows.createCompanion({name:'调用方',provider:'claude',model:'test-model'},{id:'caller'});
  store.setSetting('world.chatCompanions',{[chat.id]:caller.id});
  assert.equal(workflows.settings().companionCallsEnabled,true);
  assert.equal(workflows.callGrant(chat),null);
  assert.deepEqual(workflows.callGrant(chat,{requestText:'请调用伙伴'}).callees.map(c=>c.id),['a','b','c','caller']);
  workflows.saveSettings({companionCallsEnabled:false});
  await ask('你好');assert.ok(!tools.main.includes('starport_companion_call'));
  assert.throws(()=>workflows.saveSettings({companionCallAllowlist:{outsider:['unknown']}}),/不存在的伙伴或档位/);
  const allowlist=Object.fromEntries(['a','c'].map(id=>[id,workflows.companion(id).gears.map(gear=>gear.id)]));
  workflows.saveSettings({companionCallAllowlist:allowlist});
  assert.equal(workflows.callGrant(chat),null);
  workflows.saveSettings({companionCallMode:'auto'});
  assert.deepEqual(workflows.callGrant(chat).callees.map(c=>c.id),['a','c']);
  assert.deepEqual(workflows.callGrant(chat,{companionId:'b'}).callees.map(c=>c.id),['a','c']);

  const answer=await ask('请甲算一下');
  assert.ok(tools.main.includes('starport_companion_call')&&tools.main.includes('starport_companion_wait'));
  assert.equal(answer.content,'甲说：我负责：算数\n42');
  assert.deepEqual(cards().map(c=>[c.title,c.status,c.steps[0].status]),[['调用方 调用 甲','done','done']]);
  assert.match(prompts['甲'][0],/## 调用方 交给你的任务\n算一下 6×7/);assert.match(prompts['甲'][0],/用户：请甲算一下/,'the callee sees the conversation so far');
  assert.match(prompts['甲'][0],/交办的内部任务，不是用户原话/);
  assert.doesNotMatch(prompts['甲'][0],/星港候选记忆约定/);
  assert.ok(tools['甲'].includes('starport_companion_call'));
  assert.ok(!tools['甲'].includes('starport_collaboration_run'));
  assert.deepEqual(store.memory.list({view:'candidate'}).items,[]);
  const deskOf=card=>store.chat(card.steps[0].deskChatId);
  assert.equal(deskOf(cards()[0]).options.desk.call,true,'a fresh desk, not 甲\'s persistent one');
  assert.equal(popups.length,0,'the call card does not notify; the caller\'s own end does');

  // Not granted: 乙 is refused by name, with whom it may call instead.
  assert.match((await ask('试试乙')).content,/不行：不能调用「乙」。当前可调用的伙伴：甲、丙/);

  // 乙 (called by @) may call 丙; 丙 may call 乙 in general, but not back up its own chain.
  const sent=await workflows.dispatch(chat.id,{text:'@乙 让乙找丙复核'});
  await until(()=>!workflows.runs.size,'dispatch and its call finish');
  assert.match(store.messageById(chat.id,sent.message.id).details.workflowRun.steps[0].output,/丙的结论：我负责：复核/);
  assert.deepEqual(cards().at(-1).title,'乙 调用 丙');
  assert.equal(cards().at(-1).parentCallId,null,'a dispatch step is not an ordinary parent call');
  assert.ok(tools['乙'].includes('starport_companion_call'));
  assert.ok(tools['丙'].includes('starport_companion_call'),'丙 may still call itself');

  // A caller that hands work out and leaves stops it.
  assert.equal((await ask('交出去就走')).content,'先走了');
  const left=cards().at(-1);
  assert.equal(left.status,'stopped');assert.match(left.notes.at(-1),/调用方 这一轮已结束/);

  // Membership changes cannot revoke or restore the global list.
  workflows.removeMember(room.id,'c');
  assert.deepEqual(workflows.callGrant(chat).callees.map(c=>c.id),['a','c']);
  const base='http://127.0.0.1:'+hub.server.address().port,headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};
  const put=await fetch(base+'/api/rooms/'+room.id+'/calls/main',{method:'PUT',headers,body:JSON.stringify({callees:['a','b']})});
  assert.equal(put.status,404);
});

test('multi-mention turns block companion calls while preserving the attended native session',{timeout:30000},async t=>{
  const dataDir=mkdtempSync(join(tmpdir(),'hub-direct-call-boundary-'));
  const callNames=['starport_companion_call','starport_companion_wait'];
  const architectureNames=['starport_collaboration_list','starport_collaboration_run'];
  const seen=[];
  let round='warmup',release=()=>{};
  let barrier=Promise.resolve();
  const hold=label=>{round=label;barrier=new Promise(resolve=>{release=resolve;});};
  const implementation=async({unattended,prompt,toolInstructions,session,emit,contextTools,contextMcp,contextEnv})=>{
    const who=!unattended?'主模型':prompt.match(/你是「(.+?)」/)?.[1];
    const entry={round,who,prompt,toolInstructions,session,names:contextTools?.definitions.map(d=>d.name),mcp:contextMcp?.toolNames};
    seen.push(entry);
    if(round.startsWith('multi')){
      const args=[{companion:who==='主模型'?'丙':who,task:'这次调用应被拒绝'},{callId:'missing'},{},{collabId:'builtin_review',task:'拒绝启动'}];
      entry.rejected=await Promise.all([...callNames,...architectureNames].map(async (name,i)=>{
        let native;
        try{await contextTools.call(name,args[i]);}catch(error){native=error.message;}
        const response=await fetch(contextEnv.STARPORT_CONTEXT_URL,{
          method:'POST',headers:{'Content-Type':'application/json','X-Starport-Context':contextEnv.STARPORT_CONTEXT_TOKEN},
          body:JSON.stringify({name,arguments:args[i]})
        });
        return {native,status:response.status,error:(await response.json()).error};
      }));
      await barrier;
    }
    if(round==='restore'&&['主模型','乙'].includes(who)){
      const {callId}=await contextTools.call(callNames[0],{companion:'丙',task:'检查调用是否恢复'});
      let result;
      do{result=await contextTools.call(callNames[1],{callId,seconds:1});}while(result.status==='running');
      entry.collected=result.output;
    }
    emit({type:'session',id:session||'native-direct-'+seen.indexOf(entry)});
    emit({type:'final-answer',text:who+' 的回复'});
  };
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations:{zcode:implementation}});
  t.after(async()=>{release();await hub.close();await rm(dataDir,{recursive:true,force:true,maxRetries:5});});
  await hub.listen();
  const {store,workflows,runner}=hub,room=store.group('互调边界');
  for(const [id,name] of [['a','甲'],['b','乙'],['c','丙']]){
    workflows.createCompanion({name,provider:'zcode',model:'test-model'},{id});
    workflows.addMember(room.id,id);
  }
  workflows.saveSettings({companionCallMode:'auto'});
  const chat=store.newChat({group_id:room.id,provider:'zcode',workspace:dataDir,options:{zcode:{model:'test-model'}}});
  const receipt=id=>store.messageById(chat.id,id);
  const settled=()=>!workflows.runs.size&&!runner.active.size;
  const dispatch=async text=>{
    const sent=await workflows.dispatch(chat.id,{text});
    await until(settled,text);
    const run=receipt(sent.message.id).details.workflowRun;
    assert.equal(run.status,'done',JSON.stringify(run.steps.map(step=>step.error)));
    return run.steps[0].deskChatId;
  };
  const ask=async text=>{
    const turn=await runner.start(chat.id,text);
    await turn.done;
    assert.equal(receipt(turn.assistant.id).status,'complete');
  };
  const hasCalls=({names,mcp,toolInstructions})=>{
    for(const name of [...callNames,...architectureNames]){
      assert.ok(names.includes(name));
      assert.ok(mcp.includes(name));
      assert.ok(toolInstructions.includes(name));
    }
  };

  const aDesk=await dispatch('@甲 单人预热');
  const bDesk=await dispatch('@乙 单人预热');
  await ask('普通单聊预热');
  assert.equal(seen.length,3);
  seen.forEach(hasCalls);
  const savedSession=who=>who==='主模型'?store.session(chat.id,'zcode'):store.session(who==='甲'?aDesk:bDesk,'zcode');
  assert.match(savedSession('甲').fingerprint,/:calls=a,b,c$/);
  assert.match(savedSession('乙').fingerprint,/:calls=a,b,c$/);
  assert.match(savedSession('主模型').fingerprint,/:calls=a,b,c$/);
  assert.equal(workflows.callGrant(chat,{disableCompanionCalls:true}),null);
  assert.equal(workflows.callGrant(store.chat(aDesk),{disableCompanionCalls:true}),null);

  for(const [label,request,recipients] of [
    ['multi-partners','@甲 @乙 谢谢！\n  聊聊下一步，等甲说完再请乙检查？',['甲','乙']],
    ['multi-main','@甲 @主模型 想听听各自的看法。',['甲','主模型']]
  ]){
    hold(label);
    const priorSessions=new Map(recipients.map(who=>[who,savedSession(who)]));
    const sent=await workflows.dispatch(chat.id,{text:request});
    const entries=()=>seen.filter(entry=>entry.round===label);
    await until(()=>entries().length===recipients.length&&entries().every(e=>e.rejected),'both adapters start before either can complete');
    const active=receipt(sent.message.id).details.workflowRun;
    assert.equal(active.status,'running');
    assert.equal(active.plan.source,'direct');
    assert.deepEqual(active.steps.map(step=>[step.order,step.verify,step.status]),[[1,false,'running'],[1,false,'running']]);
    assert.deepEqual(entries().map(e=>e.who).sort(),recipients.slice().sort());
    for(const entry of entries()){
      const prior=priorSessions.get(entry.who);
      const expectedSession=entry.who!=='主模型'&&prior.fingerprint.includes(':calls=')?undefined:prior.native_id;
      assert.equal(entry.session,expectedSession);
      assert.ok(entry.prompt.includes('## 用户这条消息（原文）\n'+request));
      assert.match(entry.prompt,/## 本条消息的收件人/);
      assert.doesNotMatch(entry.prompt,/## (?:本次执行顺序|你的分工)|我负责：|starport_companion_(?:call|wait)/);
      for(const [i,name] of callNames.entries()){
        assert.ok(!entry.names.includes(name)&&!entry.mcp.includes(name));
        assert.ok(!entry.toolInstructions.includes(name));
        assert.deepEqual(entry.rejected[i],{native:'星港工具参数无效',status:400,error:'星港工具参数无效'});
      }
    }
    release();
    await until(settled,'restricted run settles');
    const card=receipt(sent.message.id),run=card.details.workflowRun;
    assert.equal(run.status,'done');
    assert.ok(!card.content.includes(request));
    assert.ok(!runExcerpt(run,{limit:6000,prefix:'',includePlan:true}).includes(request));
    assert.doesNotMatch(historyMessage(card).content,/当时的分工/);
    recipients.filter(who=>who!=='主模型').forEach(who=>assert.doesNotMatch(savedSession(who).fingerprint,/:calls=/));
    assert.match(savedSession('主模型').fingerprint,/:calls=a,b,c$/);
  }
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM chats WHERE json_extract(options,'$.desk.planner')").get().n,0);

  round='restore';
  await ask('恢复普通单聊');
  assert.equal(await dispatch('@乙 恢复单人点名'),bDesk);
  for(const entry of seen.filter(e=>e.round==='restore'&&e.who!=='丙')){
    hasCalls(entry);
    assert.equal(entry.session,entry.who==='主模型'?'native-direct-2':undefined);
    assert.equal(entry.collected,'丙 的回复');
  }
  assert.match(savedSession('乙').fingerprint,/:calls=a,b,c(?:,default_glm)?$/);
  assert.match(savedSession('主模型').fingerprint,/:calls=a,b,c$/);

  round='long';
  const longRequest='@甲 @乙 '+ '长'.repeat(6100);
  const long=await workflows.dispatch(chat.id,{text:longRequest,isolated:true});
  await until(settled,'long one-way dispatch finishes');
  const longCard=receipt(long.message.id);
  assert.equal(longCard.details.workflowRun.status,'done');
  assert.ok(longCard.details.workflowRun.plan.rows.every(row=>row.task===longRequest));
  const history=historyMessage(longCard).content;
  assert.match(history,/伙伴只收到了用户那条消息，没有看到这之前的对话/);
  assert.doesNotMatch(history,/当时的分工|前面伙伴的产出/);
  const saved=workflows.saveAsWorkflow(chat.id,long.message.id,{name:'保存长原文'});
  assert.deepEqual(saved.workflow.stages.map(stage=>stage.positions.map(p=>p.task.length)),[[6000,6000]]);
});

test('@主模型: only an explicit mention gives the conversation model a part; it answers in the conversation alongside the companions',{timeout:30000},async t=>{
  const people=[{id:'a',name:'甲'}];
  assert.deepEqual(parseMentions('@甲 查资料，@主模型 汇总',people,{main:true}).map(h=>[h.companion.id,h.segment]),[['a','查资料，'],['main','汇总']]);
  assert.deepEqual(parseMentions('@甲 查资料，@主模型 汇总',people).map(h=>h.companion.id),['a'],'without the option 主模型 is plain text');
  assert.deepEqual(parseMentions('@主模型 你看',[{id:'z',name:'主模型'}],{main:true}).map(h=>h.companion.id),['z'],'a companion named 主模型 keeps the name');

  const prompts=[];let finishLong;const long=new Promise(resolve=>finishLong=resolve);
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const implementations={
    codex:async({prompt,emit})=>{prompts.push({who:'codex',prompt});reply(emit,'我负责：查资料\n资料：42');},
    claude:async({prompt,emit})=>{prompts.push({who:'main',prompt});if(prompt.includes('先回答一个长问题'))await long;reply(emit,prompt.includes('[星港点名]')?'主模型汇总完成':'主模型的普通回答');}};
  const dataDir=mkdtempSync(join(tmpdir(),'hub-main-')),workspace=mkdtempSync(join(tmpdir(),'hub-main-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});await hub.listen();t.after(()=>{finishLong();return hub.close();});
  const {store,workflows,runner}=hub,room=store.group('主模型室');workflows.deskPollMs=20;
  workflows.createCompanion({name:'甲',avatar:'🦉',provider:'codex',model:'test-model'},{id:'a'});workflows.addMember(room.id,'a');
  workflows.createCompanion({name:'乙',avatar:'Y',provider:'claude',model:'test-model'},{id:'b'});workflows.addMember(room.id,'b');
  const chat=store.newChat({group_id:room.id,provider:'claude',workspace,options:{claude:{model:'sonnet'}}});
  store.setSetting('world.chatCompanions',{[chat.id]:'b'});
  const notices=[], broadcast=workflows.broadcastRaw;
  workflows.broadcastRaw=(event,data)=>{if(event==='main-model-fallback')notices.push(data);broadcast(event,data);};
  assert.deepEqual(workflows.saveSettings({planners:[],verifyRetries:'legacy'}).planners,[]);
  assert.equal(workflows.settings().verifyRetries,undefined);
  const run=id=>store.messageById(chat.id,id).details.workflowRun;


  const request='@甲 查资料，@主模型 等甲做完后汇总';
  const first=await workflows.dispatch(chat.id,{text:request});
  await until(()=>!workflows.runs.size,'run finishes');
  const done=run(first.message.id);
  assert.equal(done.status,'done',JSON.stringify(done.steps.map(step=>[step.companionId,step.error])));
  assert.equal(done.plan.source,'direct');
  assert.deepEqual(notices,[]);
  assert.deepEqual(done.steps.map(s=>[s.companionId,s.order,s.status]),[['a',1,'done'],['b',1,'done']]);
  assert.equal(done.steps[1].directReply,true);
  assert.deepEqual(first.user.details.dispatch,{companions:['a'],main:true});
  assert.deepEqual(prompts.map(p=>p.who).sort(),['codex','main']);
  for(const {prompt} of prompts){
    assert.match(prompt,/## 本条消息的收件人\n甲、乙。/);
    assert.ok(prompt.includes(request));
    assert.doesNotMatch(prompt,/## (?:你的分工|本次执行顺序|上游产出)|资料：42/);
  }
  const messages=store.messages(chat.id),step=done.steps[1];
  const asked=messages.find(m=>m.details?.dispatchStep);
  assert.deepEqual(asked.details.dispatchStep,{runId:done.id,cardId:first.message.id,userMessageId:first.user.id,task:request});
  const answer=store.messageById(chat.id,step.mainMessageId);
  assert.equal(answer.role,'assistant');assert.equal(answer.provider,'claude');assert.equal(answer.content,'主模型汇总完成');
  assert.equal(step.output,'主模型汇总完成');
  // A handoff contains one original request and one card with both answers.
  const history=buildContext(messages,null).text;
  assert.match(history,/同一张运行卡片[^]*### 伙伴 甲[^]*### 伙伴 乙[^]*主模型汇总完成/);
  assert.equal(history.split('主模型汇总完成').length-1,1);
  assert.equal(history.split(request).length-1,1);
  // Saved as a workflow, only the companions' rows become positions.
  const saved=workflows.saveAsWorkflow(chat.id,first.message.id,{name:'查资料'});
  assert.deepEqual(saved.workflow.stages.map(stage=>stage.positions.length),[1]);assert.deepEqual(Object.values(saved.assignments),['a']);

  // When the conversation model is busy, its part waits for the turn already running.
  const busy=await runner.start(chat.id,'先回答一个长问题');
  const second=await workflows.dispatch(chat.id,{text:'@甲 查资料 @主模型 同时汇总'});
  const mainStep=()=>run(second.message.id).steps.find(s=>s.directReply);
  await until(()=>mainStep()?.queued===true,'main part waits');
  await until(()=>run(second.message.id).steps.find(s=>s.companionId==='a')?.status==='done','甲 works meanwhile');
  assert.equal(mainStep().status,'running');assert.equal(mainStep().mainMessageId,undefined);
  finishLong();await busy.done;
  await until(()=>!workflows.runs.size,'second run finishes');
  assert.equal(mainStep().status,'done');assert.equal(mainStep().queued,undefined);
  assert.deepEqual(notices,[]);
  assert.ok(Date.parse(store.messageById(chat.id,mainStep().mainMessageId).created)>=Date.parse(store.messageById(chat.id,busy.assistant.id).created));
});

test('global companions run concurrently across projects and snapshot the gear at message-send time',{timeout:30000},async t=>{
  let releaseChat1,releaseDesk;
  const holdChat1=new Promise(r=>releaseChat1=r);
  const holdDesk=new Promise(r=>releaseDesk=r);
  const executed=[];
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const implementations={
    antigravity:async({prompt,options,emit})=>{
      const request=[...prompt.matchAll(/## 用户这条消息（原文）\n([^\n]+)/g)].at(-1)?.[1]||'';
      const tag=['排队后回复','占住工位','任务二','AI房任务','任务一'].find(k=>request.includes(k))||'other';
      executed.push({provider:'antigravity',tag,model:options?.model||'',effort:options?.effort||''});
      if(tag==='任务一')await holdChat1;
      if(tag==='占住工位')await holdDesk;
      reply(emit,`我负责：${tag}\n完成 ${tag} (${options?.model||'default'}/${options?.effort||'default'})`);
    },
    codex:async({emit})=>reply(emit,'助手并行回复')
  };
  const dataDir=mkdtempSync(join(tmpdir(),'hub-room-cfg-')),workspace=mkdtempSync(join(tmpdir(),'hub-room-cfg-ws-'));
  const effortRegistry={
    ...registry,
    models:async()=>({
      models:[],
      effort:{choices:[{value:'low'},{value:'medium'},{value:'high'},{value:'xhigh'}]}
    })
  };
  const hub=createHub({port:0,mobilePort:0,dataDir,registry:effortRegistry,implementations});
  const port=await hub.listen();
  t.after(()=>{releaseChat1?.();releaseDesk?.();return hub.close();});

  const {store,workflows}=hub;
  workflows.deskPollMs=20;
  const gemPayload={
    name:'Gemini',
    avatar:'✨',
    avatarImage:'gemini_icon.png',
    provider:'antigravity',
    model:'gemini-3-pro',
    effort:'medium'
  };
  if(workflows.companion('default_gemini'))workflows.updateCompanion('default_gemini',gemPayload);
  else workflows.createCompanion(gemPayload,{id:'default_gemini'});
  workflows.createCompanion({name:'助手',avatar:'🦉',provider:'codex',model:'gpt-5'},{id:'helper'});
  const sciRoom=store.group('科研');
  const aiRoom=store.group('AI');
  workflows.addMember(sciRoom.id,'default_gemini');
  workflows.addMember(sciRoom.id,'helper');
  workflows.addMember(aiRoom.id,'default_gemini');

  const base=`http://127.0.0.1:${port}`;
  const headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};

  const patchRes=await fetch(`${base}/api/rooms/${sciRoom.id}/members/default_gemini/config`,{
    method:'PATCH',headers,body:JSON.stringify({model:'neon',effort:'xhigh'})
  });
  assert.equal(patchRes.status,404);
  workflows.setMemberConfig(sciRoom.id,'default_gemini',{name:'旧局部名称',model:'legacy'});
  workflows.updateCompanion('default_gemini',{model:'neon',effort:'xhigh'});
  const science=store.workbench.create({name:'科研',workspaces:[workspace]});
  const ai=store.workbench.create({name:'AI',workspaces:[workspace]});
  const newChat=(project,title)=>store.newChat({project_id:project.id,project_bound:1,world_visible:0,provider:'codex',workspace,title,options:{codex:{model:'test-model'}}});
  const sciChat1=newChat(science,'推导一'),sciChat2=newChat(science,'推导二'),aiChat=newChat(ai,'AI日常');

  const d1=await workflows.dispatch(sciChat1.id,{text:'@Gemini 任务一'});
  await until(()=>executed.some(e=>e.tag==='任务一'),'sciChat1任务一 starts with neon');

  workflows.updateCompanion('default_gemini',{model:'argon',effort:'low'});
  const d2=await workflows.dispatch(sciChat2.id,{text:'@Gemini 任务二'});
  const dAi=await workflows.dispatch(aiChat.id,{text:'@Gemini AI房任务'});

  // sciChat2 and aiChat finish WITHOUT waiting for sciChat1 (parallel per-chat desks!)
  await until(()=>store.messageById(sciChat2.id,d2.message.id).details.workflowRun.status==='done','sciChat2 finishes in parallel');
  await until(()=>store.messageById(aiChat.id,dAi.message.id).details.workflowRun.status==='done','aiChat finishes with the same global companion');
  assert.equal(store.messageById(sciChat1.id,d1.message.id).details.workflowRun.status,'running','sciChat1 still running');

  releaseChat1();
  await until(()=>!workflows.runs.size,'sciChat1 finishes');

  const run1Step=store.messageById(sciChat1.id,d1.message.id).details.workflowRun.steps[0];
  const run2Step=store.messageById(sciChat2.id,d2.message.id).details.workflowRun.steps[0];
  assert.notEqual(run1Step.deskChatId,run2Step.deskChatId,'separate desks per conversation in the same project');
  assert.deepEqual(executed.find(e=>e.tag==='任务一'),{provider:'antigravity',tag:'任务一',model:'neon',effort:'xhigh'});
  assert.deepEqual(executed.find(e=>e.tag==='任务二'),{provider:'antigravity',tag:'任务二',model:'argon',effort:'low'});
  assert.deepEqual(executed.find(e=>e.tag==='AI房任务'),{provider:'antigravity',tag:'AI房任务',model:'argon',effort:'low'});

  // Queue one recipient behind an already busy persistent desk while the other replies.
  await workflows.dispatch(sciChat1.id,{text:'@Gemini 占住工位'});
  await until(()=>executed.some(e=>e.tag==='占住工位'),'persistent desk is busy');
  workflows.updateCompanion('default_gemini',{model:'neon-send',effort:'high'});
  const parallel=await workflows.dispatch(sciChat1.id,{text:'@助手 @Gemini 排队后回复'});
  const steps=()=>store.messageById(sciChat1.id,parallel.message.id).details.workflowRun.steps;
  await until(()=>steps().some(s=>s.companionId==='helper'&&s.status==='done')&&steps().some(s=>s.companionId==='default_gemini'&&s.queued),'helper replies while Gemini waits for its own desk');
  workflows.updateCompanion('default_gemini',{model:'mutated-later',effort:'low'});
  releaseDesk();
  await until(()=>!workflows.runs.size,'parallel run finishes');
  assert.deepEqual(steps().map(s=>s.order),[1,1]);
  assert.deepEqual(
    executed.find(e=>e.tag==='排队后回复'),
    {provider:'antigravity',tag:'排队后回复',model:'neon-send',effort:'high'},
    'the queued desk uses the companion model snapshotted when the message was sent'
  );

  assert.equal(workflows.companion('default_gemini').model,'mutated-later');
  assert.equal(workflows.companion('default_gemini').name,'Gemini');
});

test('@companion dispatch and mounted workflow runs accept file & image attachments end-to-end',{timeout:30000},async t=>{
  const seenTurns=[];
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const recordImpl=provider=>async({prompt,images,emit})=>{
    seenTurns.push({provider,prompt,images:images||[]});
    reply(emit,`我负责：分析附件 (${provider})\n图片数=${(images||[]).length}`);
  };
  const implementations={
    claude:recordImpl('claude'),
    codex:recordImpl('codex'),
    deepseek:recordImpl('deepseek')
  };
  const dataDir=mkdtempSync(join(tmpdir(),'hub-wf-attach-')),workspace=mkdtempSync(join(tmpdir(),'hub-wf-attach-ws-'));
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations});
  await hub.listen();
  t.after(()=>hub.close());

  const base='http://127.0.0.1:'+hub.server.address().port;
  const call=async(path,method='GET',data)=>{
    const res=await fetch(base+'/api'+path,{
      method,
      headers:{'Content-Type':'application/json','X-Hub-Token':hub.token,Origin:base},
      body:data===undefined?undefined:JSON.stringify(data)
    });
    const json=await res.json();
    if(!res.ok)throw Object.assign(new Error(json.error),{status:res.status});
    return json;
  };

  const {store,workflows}=hub;
  const room=store.group('AI房间');
  workflows.createCompanion({name:'小克',avatar:'C',provider:'claude',model:'test-model',access:'workspace'},{id:'c_claude',groupId:room.id});
  workflows.createCompanion({name:'小码',avatar:'X',provider:'codex',model:'test-model',access:'workspace'},{id:'c_codex',groupId:room.id});
  const chat=store.newChat({group_id:room.id,provider:'deepseek',workspace,options:{deepseek:{model:'test-model',provider:'deepseek-account'}}});

  // Upload a 1x1 PNG image attachment + a Python source text attachment
  const png1x1='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const imgAtt=await call('/attachments','POST',{name:'diagram.png',data:png1x1});
  const txtAtt=await call('/attachments','POST',{name:'solver.py',data:Buffer.from('def solve():\n    return 42\n','utf8').toString('base64')});

  // 1. Reject nonexistent attachment IDs cleanly before creating run card
  await assert.rejects(
    call('/chats/'+chat.id+'/dispatch','POST',{text:'@小克 看看附件',attachments:['nonexistent-id']}),
    err=>err.status===400&&/附件不存在/.test(err.message)
  );

  // 2. Dispatch mentioning @伙伴1, @伙伴2, AND @主模型 together with both image & text attachments
  const sent=await call('/chats/'+chat.id+'/dispatch','POST',{
    text:'@小克 检查这张图和脚本，@小码 做完后复核，@主模型 最后汇总',
    attachments:[imgAtt.id,txtAtt.id]
  });
  assert.equal(sent.user.details.attachments.length,2,'parent user message stores both attachment metadata chips');
  assert.match(sent.user.details.attachmentContext,/def solve\(\)/,'parent user message stores inline text attachmentContext');

  await until(()=>!workflows.runs.size&&!hub.runner.active.has(chat.id),'dispatch with attachments finishes');
  const card=store.messageById(chat.id,sent.message.id);
  assert.equal(card.details.workflowRun.status,'done');

  // Verify Claude companion desk received BOTH native multimodal `images` AND inline `<file_content>`!
  const claudeTurn=seenTurns.find(x=>x.provider==='claude');
  assert.ok(claudeTurn,'Claude companion desk executed');
  assert.equal(claudeTurn.images.length,1,'Claude desk receives multimodal PNG image');
  assert.equal(claudeTurn.images[0].mime,'image/png');
  assert.match(claudeTurn.prompt,/diagram\.png/);
  assert.match(claudeTurn.prompt,/def solve\(\)/);

  // Verify Codex companion desk also received BOTH multimodal `images` AND inline `<file_content>`!
  const codexTurn=seenTurns.find(x=>x.provider==='codex'&&x.prompt.includes('你是「小码」'));
  assert.ok(codexTurn,'Codex companion desk executed');
  assert.equal(codexTurn.images.length,1,'Codex desk receives multimodal PNG image');
  assert.match(codexTurn.prompt,/def solve\(\)/);

  // Verify @主模型 (`deepseek`) received multimodal `images` AND `<file_content>` (without duplicating `<file_content>` twice!)
  const mainTurn=seenTurns.find(x=>x.provider==='deepseek'&&x.prompt.includes('[星港点名]'));
  assert.ok(mainTurn,'@主模型 step executed');
  assert.equal(mainTurn.images.length,1,'@主模型 receives multimodal PNG image');
  assert.equal((mainTurn.prompt.match(/def solve\(\)/g)||[]).length,1,'@主模型 receives text attachmentContext once without duplication');

  // 3. Bare @伙伴 mention (`@小克`) with attachment only (no extra text after @mention) works seamlessly
  seenTurns.length=0;
  const bareSent=await call('/chats/'+chat.id+'/dispatch','POST',{
    text:'@小克',
    attachments:[txtAtt.id]
  });
  await until(()=>!workflows.runs.size,'bare @mention with attachment finishes');
  assert.equal(store.messageById(chat.id,bareSent.message.id).details.workflowRun.status,'done');
  assert.match(seenTurns[0].prompt,/def solve\(\)/);

  // 4. Mounted workflow manual run (`/mounts/:id/run`) also forwards attachments to stage companions
  seenTurns.length=0;
  const wf=await call('/workflows','POST',{
    name:'审稿流',
    description:'审阅附件',
    stages:[{name:'初审',positions:[{id:'p1',name:'审稿',task:'审阅用户附件'}]}]
  });
  const mount=await call('/chats/'+chat.id+'/mounts','POST',{
    workflowId:wf.id,
    trigger:{type:'manual'},
    assignments:{p1:'c_claude'}
  });
  const wfStarted=await call('/mounts/'+mount.id+'/run','POST',{
    text:'',
    attachments:[imgAtt.id,txtAtt.id]
  });
  assert.equal(wfStarted.user.details.attachments.length,2,'workflow run user message stores attachments');
  await until(()=>!workflows.runs.size,'workflow run with attachments finishes');
  assert.equal(seenTurns[0].images.length,1,'workflow stage companion receives multimodal image');
  assert.match(seenTurns[0].prompt,/def solve\(\)/,'workflow stage companion receives file content');

  // 5. Verify frontend `agents-room.js` no longer contains the attachment-blocking toast
  const agentsRoomJs=readFileSync(join(ROOT,'public','agents-room.js'),'utf8');
  assert.equal(agentsRoomJs.includes('点名伙伴时暂不能带附件'),false);
  assert.equal(agentsRoomJs.includes('运行工作流时暂不能带附件'),false);
});
