import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, buildContext } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Attachments } from '../src/attachments.mjs';
import { Workflows } from '../src/workflows.mjs';
import { ensureSchema } from '../src/workflows/schema.mjs';
import { collabPolicy } from '../src/workflows/collab.mjs';
import { runContext, cardText } from '../src/workflows/cards.mjs';
import { createHub } from '../src/server.mjs';
import { Intimacy } from '../src/intimacy.mjs';
import { CompanionClock } from '../src/companion-limits.mjs';
import { formatChatMarkdown } from '../src/chat-markdown.mjs';
import { formatChatHtml } from '../src/chat-html.mjs';
import { historyMessage, historyRows } from '../src/history-context.mjs';

const registry={models:async()=>({source:'cli',models:['claude-sonnet-4-6','gemini-3-pro','deepseek-v4-pro','gpt-6.2-sol','third-lead','third-worker'].map(id=>({id,effort:{choices:['low','medium','high'].map(value=>({value}))}}))}),resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true,nativeAutoReview:true}),record(){}};
const reply=(emit,value)=>{emit({type:'replace',text:value});emit({type:'final-answer',text:value});};
const rejects=(promise,status)=>assert.rejects(promise,error=>error.status===status);

function fixture(t,implementation=async({emit})=>reply(emit,'已完成')){
  const workspace=mkdtempSync(join(tmpdir(),'starport-collab-'));
  const store=new Store(':memory:'),runner=new Runner(store,registry,()=>{},Object.fromEntries(['codex','ollama','codebuddy','claude','antigravity','deepseek'].map(id=>[id,implementation])));
  const attachments=new Attachments(store,workspace);runner.attachments=attachments;
  const workflows=new Workflows({store,runner,dataDir:workspace,registry});
  t.after(async()=>{await workflows.close();await runner.close();store.close();rmSync(workspace,{recursive:true,force:true});});
  const room=store.group('协作测试'),chat=store.newChat({group_id:room.id,workspace,options:{codex:{model:'test-model'}}});
  const route=(method,path,data)=>workflows.handle(method,`/api${path}`,async()=>data);
  const request=async(...args)=>(await route(...args)).data;
  const companion=(id,name=id,provider='codex')=>workflows.createCompanion({name,provider,model:'test-model',...(provider==='deepseek'?{service:'deepseek-account'}:{})},{id}).id;
  const mount=(collabId,assignments,extra={})=>request('PUT',`/chats/${chat.id}/collab`,{collabId,assignments,...extra});
  const run=(text,attachments)=>route('POST',`/chats/${chat.id}/collab/run`,{text,attachments});
  async function finish({data}){
    await workflows.runs.get(data.run)?.promise;
    const message=store.messageById(chat.id,data.message.id);
    return {message,card:message.details.workflowRun};
  }
  return {store,runner,workflows,room,chat,attachments,route,request,companion,mount,run,finish};
}

function role(id,kind,overrides={}){
  return {id,name:id,kind,required:true,prompt:`分工 ${id}`,visibility:'conversation',...overrides};
}
function customReview(){return {name:'自定义复核',engine:'review',roles:[role('reviewer','reviewer')]};}
const call=(tools,companion,task)=>tools.call('starport_companion_call',{companion,task});
const collect=(tools,callId)=>tools.call('starport_companion_wait',{callId,seconds:3});
const delegate=async(tools,companion,task)=>collect(tools,(await call(tools,companion,task)).callId);
const expectDone=result=>assert.equal(result.status,'done',JSON.stringify(result));
function callSteps({store,chat},runId,positionId){
  const runs=store.messages(chat.id).map(message=>message.details?.workflowRun).filter(Boolean);
  assert.equal(runs.filter(card=>card.kind==='call'&&card.collabRunId===runId).length,0);
  return runs.find(card=>card.id===runId)?.steps.filter(step=>step.callId&&step.positionId===positionId)||[];
}
const proposal=(evidence,content=evidence)=>({kind:'preference',title:'共同记忆候选',content,evidence});
const propose=(tools,...args)=>tools.call('starport_memory_propose',proposal(...args));
const memoryBlock=(answer,...proposals)=>`${answer}\n\n\`\`\`starport-memory\n${JSON.stringify(proposals)}\n\`\`\``;
function assertReadOnly(prompt,tools){
  const names=tools.definitions.map(row=>row.name);
  assert.ok(names.includes('starport_memory_search')&&names.includes('starport_memory_read'));
  assert.ok(!names.includes('starport_memory_propose'));
  assert.doesNotMatch(prompt,/星港候选记忆约定/);
}

test('built-ins have stable identities, independent role definitions and restorable overrides',async t=>{
  const {request}=fixture(t);
  const {collaborations}=await request('GET','/collaborations');
  assert.deepEqual(collaborations.map(({id,name,nameEn,engine,roles,license,builtin,customized})=>
    [id,name,nameEn,engine,roles.map(role=>[role.id,role.kind,role.required]),license,builtin,customized]),[
    ['builtin_erwin_levi','艾尔文和里维','Erwin & Levi','orchestrate',[['erwin','lead',true],['levi','worker',true]],'MIT',true,false],
    ['builtin_all_hands','军师点头再动手','Scout, aim, fire!','orchestrate',[['commander','lead',true],['scout','worker',false],['designer','worker',false],['builder','worker',true],['inspector','worker',false]],'MIT',true,false],
    ['builtin_swarm','伙伴们！出动！',"All hands! Let's roll!",'swarm',[['coordinator','lead',true],['worker_1','worker',true],['worker_2','worker',false],['worker_3','worker',false],['verifier','reviewer',false]],'MIT',true,false],
    ['builtin_council','让我们好好聊聊',"Let's talk it through",'council',[['panel_1','panelist',true],['panel_2','panelist',true],['panel_3','panelist',false],['panel_4','panelist',false],['host','synthesizer',true]],'MIT',true,false],
    ['builtin_review','你们互相检查一下',"Let's check it out",'review',[['author','author',false],['reviewer_1','reviewer',true],['reviewer_2','reviewer',false]],'MIT',true,false],
    ['builtin_maker_checker','调顺手了再收工','Maker & Checker','review',[['planner','lead',false],['maker','author',true],['checker','reviewer',true],['experience','reviewer',false]],'MIT',true,false]
  ]);
  const hands=collaborations.find(template=>template.id==='builtin_all_hands');
  assert.equal(hands.description,'总指挥统筹拆解，按需并行委派调研、创作与设计、执行与副脑（方案审计与漏洞排查）协同作战（跨厂商多角色编排）。');
  assert.equal(hands.roles[0].prompt,'拆解任务和依赖，并行派发互不阻塞的任务。已安排「副脑 · 方案审计与漏洞排查」伙伴时：复杂任务或高风险改动在派发执行前先请副脑审计方案、吸收合理意见；在关键节点、疑难排查或交付前再续用同一副脑深挖漏洞、边界风险、回归问题与逻辑盲区，确认高风险问题闭环后再汇总交付。已安排「创作与设计」伙伴时：涉及视觉、交互、叙事或玩法体验的任务，先请创作席出方案或样板，再交核心执行实现；交付前请创作席对照设计意图检查实际效果。创作席与核心执行共用工作区，派活时划清各自写入的目录，同一文件串行交接。');
  const designer=hands.roles.find(role=>role.id==='designer');
  assert.deepEqual([designer.name,designer.nameEn,designer.kind,designer.required,designer.accessHint],['创作与设计','Create & Design','worker',false,'workspace']);
  assert.match(designer.prompt,/剧情叙事、世界观与角色/);
  assert.deepEqual(hands.roles.find(role=>role.id==='inspector'),{
    id:'inspector',name:'副脑 · 方案审计与漏洞排查',nameEn:'Second Brain · Audit & Flaw Check',kind:'worker',required:false,visibility:'conversation',accessHint:'readonly',
    prompt:'作为总指挥的批判性副脑，贯通事前方案审计与事后漏洞排查。执行前对照用户目标与约束审查拟定方案，指出逻辑漏洞、隐含假设、边界风险与遗漏依赖并给出改进建议；执行中与交付前深挖实现、推导与交付物中的隐蔽漏洞、逻辑断层、边界失效、回归风险及与用户约束的偏离，遇疑难卡点时协助定位根因。按严重度给出可复现证据或反例与针对性修补建议，复查时确认既有问题与事前风险点均已真正闭合且未引入新坑。'
  });
  assert.deepEqual(hands.links,['scout','designer','builder','inspector'].map(to=>({from:'commander',to,action:'delegate'})));
  assert.equal(hands.policy.maxCalls,16);
  assert.equal(hands.result.synthesizer,'commander');
  assert.equal(hands.result.includeDissents,true);
  const path='/collaborations/builtin_erwin_levi';
  const changed=await request('PATCH',path,{name:'规划搭档'});
  assert.equal(changed.customized,true);assert.equal(changed.builtin,true);assert.equal(changed.name,'规划搭档');
  assert.deepEqual(await request('PATCH',path,{resetBuiltin:true}),collaborations[0]);
  await rejects(request('DELETE',path),400);
});

test('custom CRUD, portable round trips, strict schemas and atomic import',async t=>{
  const {request,route}=fixture(t);
  const {data:created,status}=await route('POST','/collaborations',customReview());
  assert.equal(status,201);assert.equal(created.builtin,false);
  const path=`/collaborations/${created.id}`;
  assert.equal((await request('PATCH',path,{author:'A'})).author,'A');
  const portable=await request('GET',`${path}/export`);
  assert.equal(portable.format,'starport-collaboration');assert.equal(portable.schemaVersion,1);
  assert.equal('id' in portable,false);assert.equal(portable.policy.maxCalls,8);
  const imported=await route('POST','/collaborations/import',portable);
  assert.equal(imported.status,201);
  const [copy]=imported.data.collaborations;
  assert.notEqual(copy.id,created.id);
  assert.deepEqual(await request('GET',`/collaborations/${copy.id}/export`),portable);
  const bundle=await request('GET','/collaborations/export');
  assert.equal(bundle.format,'starport-collaborations');assert.equal(bundle.collaborations.length,8);
  const batch=await request('POST','/collaborations/import',bundle);
  assert.equal(batch.collaborations.length,8);assert.ok(batch.collaborations.every(item=>!item.builtin));
  for(const bad of [
    {...portable,command:'untrusted'},
    {...portable,policy:{token:'untrusted'}},
    {...portable,roles:[{...portable.roles[0],plugin:'untrusted'}]},
    {...portable,roles:[{...portable.roles[0],required:'true'}]},
    {...portable,roles:[portable.roles[0],portable.roles[0]]},
    {...portable,roles:[{...portable.roles[0],kind:'author'}]},
    {...portable,links:[{from:'reviewer',to:'reviewer',action:'review'}]},
    {...portable,result:{synthesizer:'missing'}},
    {...portable,policy:{maxParallel:0}},
    {...portable,schemaVersion:2}
  ])await rejects(request('POST','/collaborations/import',{...bundle,collaborations:[portable,bad]}),400);
  assert.equal((await request('GET','/collaborations')).collaborations.length,16);
  await rejects(request('PATCH',path,{resetBuiltin:true}),400);
  await request('DELETE',path);
  await rejects(request('PATCH',path,{name:'已删除'}),404);
});

test('all built-in architectures save unbounded calls and concurrency and restore their defaults',async t=>{
  const {request}=fixture(t);
  const {collaborations}=await request('GET','/collaborations');
  const huge='9'.repeat(350);
  for(const template of collaborations){
    const path=`/collaborations/${template.id}`;
    for(const maxCalls of [17,100,huge]){
      const {policy}=await request('PATCH',path,{policy:{...template.policy,maxCalls,maxParallel:huge}});
      assert.deepEqual(policy,{...template.policy,maxCalls,maxParallel:huge});
      assert.deepEqual((await request('GET',`${path}/export`)).policy,policy);
    }
    assert.deepEqual(await request('PATCH',path,{resetBuiltin:true}),template);
  }
  const invalid=[0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'1e9','1.5',' 12','12\n',true,null];
  for(const key of ['maxCalls','maxParallel'])for(const value of invalid)
    await rejects(request('POST','/collaborations',{...customReview(),policy:{[key]:value}}),400);
  for(const maxDepth of [...invalid,4,huge])
    await rejects(request('POST','/collaborations',{...customReview(),policy:{maxDepth}}),400);
});

function recursiveTemplate(policy){
  return {name:'执行席自调用',engine:'orchestrate',
    roles:[role('lead','lead'),role('worker','worker'),role('tail','worker'),role('spare','worker')],
    links:[{from:'lead',to:'worker',action:'delegate'}],policy};
}

test('self-call rules validate by seat and template edits remove invalidated entries',async t=>{
  const f=fixture(t);
  const {request}=f;
  const huge='9'.repeat(320);
  const defaults=await request('POST','/collaborations',recursiveTemplate());
  assert.equal(defaults.policy.maxDepth,2);
  assert.equal(Object.hasOwn(defaults.policy,'selfCallDepth'),false);
  const template=await request('POST','/collaborations',recursiveTemplate({selfCallDepth:{worker:huge,tail:'002',spare:false}}));
  const path=`/collaborations/${template.id}`;
  assert.deepEqual(template.policy.selfCallDepth,{worker:huge,tail:2,spare:false});
  const overrides={maxParallel:12,selfCallDepth:{worker:false,tail:huge}};
  const mount=await f.mount(template.id,{}, {overrides});
  assert.deepEqual(collabPolicy(mount.overrides,template.policy,false,template.engine).selfCallDepth,{worker:false,tail:huge,spare:false});
  const mountPath=`/collab-mounts/${mount.id}`;
  const portable=JSON.parse(JSON.stringify(await request('GET',`${path}/export`)));
  const {collaborations:[copy]}=await request('POST','/collaborations/import',portable);
  assert.deepEqual(copy.policy,template.policy);
  const invalid=[
    false,true,null,[],1,'2',{worker:0},{worker:true},{worker:null},{worker:{}},
    {worker:1.5},{worker:'2e10'},{worker:'2\n'},{worker:Number.MAX_SAFE_INTEGER+1},
    {lead:1},{missing:false},JSON.parse('{"__proto__":1}')
  ];
  for(const selfCallDepth of invalid){
    await rejects(request('PATCH',path,{policy:{selfCallDepth}}),400);
    await rejects(request('PATCH',mountPath,{overrides:{selfCallDepth}}),400);
    await rejects(request('POST','/collaborations/import',{...portable,policy:{selfCallDepth}}),400);
  }
  for(const collabId of ['builtin_swarm','builtin_council','builtin_review']){
    await rejects(request('PATCH',`/collaborations/${collabId}`,{policy:{selfCallDepth:{worker:1}}}),400);
    await rejects(f.mount(collabId,{}, {overrides:{selfCallDepth:{worker:1}}}),400);
  }
  const roles=[role('lead','lead'),role('worker','worker'),role('spare','reviewer')];
  const edited=await request('PATCH',path,{roles});
  assert.deepEqual(edited.policy.selfCallDepth,{worker:huge});
  const records=f.workflows.collaborationStore;
  assert.deepEqual(records.mountById(mount.id).overrides,{maxParallel:12,selfCallDepth:{worker:false}});
  const restoredRoles=await request('PATCH',path,{roles:template.roles});
  assert.deepEqual(restoredRoles.policy.selfCallDepth,{worker:huge});
  assert.deepEqual(records.mountById(mount.id).overrides,{maxParallel:12,selfCallDepth:{worker:false}});
  const swarm=await request('PATCH',path,{engine:'swarm'});
  assert.equal(Object.hasOwn(swarm.policy,'selfCallDepth'),false);
  assert.deepEqual(records.mountById(mount.id).overrides,{maxParallel:12});
});

test('queued and restored mounts preserve per-seat self-call overrides and inherit other seats',async t=>{
  const f=fixture(t);
  const huge='9'.repeat(320);
  const template=await f.request('POST','/collaborations',recursiveTemplate({selfCallDepth:{worker:1,tail:huge,spare:false}}));
  const overrides={selfCallDepth:{worker:false,spare:huge},maxParallel:huge};
  const assignments=Object.fromEntries(template.roles.map(({id})=>[id,f.companion(id)]));
  const mount=await f.mount(template.id,assignments,{overrides});
  const queued=f.runner.enqueue(f.chat.id,{text:'排队时的自调用规则',clientId:'self-call-rules',collab:{mountId:mount.id}}).queued;
  assert.deepEqual(queued.details.collab.snapshot.overrides,overrides);

  const backup=f.store.export();
  const restored=new Store(':memory:');
  t.after(()=>restored.close());
  restored.import(backup);
  const storedTemplate=restored.db.prepare('SELECT data FROM collaborations WHERE id=?').get(template.id);
  assert.deepEqual(JSON.parse(storedTemplate.data).policy,template.policy);
  const storedMount=restored.db.prepare('SELECT data FROM collaboration_mounts WHERE collab_id=?').get(template.id);
  assert.deepEqual(JSON.parse(storedMount.data).overrides,overrides);

  const badBackup=structuredClone(backup);
  const badMount=badBackup.collabMounts.find(row=>row.id===mount.id);
  badMount.data=JSON.stringify({...JSON.parse(badMount.data),overrides:{selfCallDepth:{missing:1}}});
  const rejected=new Store(':memory:');
  t.after(()=>rejected.close());
  ensureSchema(rejected.db);
  assert.throws(()=>rejected.import(badBackup),/只有编排协作的执行席/);
  assert.equal(rejected.db.prepare('SELECT data FROM collaboration_mounts WHERE collab_id=?').get(template.id),undefined);

  const records=f.workflows.collaborationStore;
  records.updateMount(mount.id,{overrides:{selfCallDepth:{worker:7}}});
  const {mount:frozen}=records.checkedSnapshotMount(f.chat.id,queued.details.collab);
  assert.deepEqual(frozen.overrides,overrides);
  assert.deepEqual(collabPolicy(frozen.overrides,template.policy,false,template.engine).selfCallDepth,{worker:false,tail:huge,spare:huge});
  const invalidSnapshot=structuredClone(queued.details.collab);
  invalidSnapshot.snapshot.overrides.selfCallDepth.lead=1;
  assert.throws(()=>records.checkedSnapshotMount(f.chat.id,invalidSnapshot),error=>error.seatSnapshotInvalid===true&&/协作策略无效/.test(error.message));
  await f.request('PATCH',`/collaborations/${template.id}`,{policy:{selfCallDepth:{worker:2}}});
  assert.throws(()=>records.checkedSnapshotMount(f.chat.id,queued.details.collab),error=>error.seatSnapshotInvalid===true&&/模板的执行配置已变更/.test(error.message));
});

test('orchestration can run five concurrent workers within the usual delegation depth and call budget',async t=>{
  const workerIds=Array.from({length:4},(_,index)=>`worker_${index+1}`);
  const roleIds=['lead',...workerIds];
  const huge='9'.repeat(320);
  const batch=Promise.withResolvers();
  let active=0,peak=0;
  const f=fixture(t,async({contextTools,emit,goalObjective})=>{
    const position=roleIds.findIndex(id=>goalObjective.includes(`位置是「${id}」`));
    assert.ok(position>=0&&position<4);
    if(position===0){
      expectDone(await delegate(contextTools,workerIds[0],'执行下一层'));
      const calls=[];
      try{
        for(let i=0;i<5;i++)calls.push(await call(contextTools,workerIds[0],'并发执行'));
        await until(()=>active===5,'five concurrent workers');
      }finally{batch.resolve();}
      for(const {callId} of calls)expectDone(await collect(contextTools,callId));
      await assert.rejects(call(contextTools,workerIds[0],'超过总预算'),/最多调用 8 次伙伴/);
    }else if(goalObjective.includes('并发执行')){
      peak=Math.max(peak,++active);
      await batch.promise;
      active--;
    }else if(position<3){
      expectDone(await delegate(contextTools,roleIds[position+1],'执行下一层'));
    }else{
      assert.ok(!contextTools?.definitions.some(tool=>tool.name==='starport_companion_call'));
    }
    reply(emit,`完成 ${roleIds[position]}`);
  });
  const template=await f.request('POST','/collaborations',{
    name:'深层协作',engine:'orchestrate',
    roles:roleIds.map((id,index)=>role(id,index?'worker':'lead')),
    links:workerIds.map((to,index)=>({from:roleIds[index],to,action:'delegate'})),
    policy:{maxCalls:8,maxParallel:huge,maxDepth:3}
  });
  const path=`/collaborations/${template.id}`;
  const portable=JSON.parse(JSON.stringify(await f.request('GET',`${path}/export`)));
  const {collaborations:[copy]}=await f.request('POST','/collaborations/import',portable);
  assert.deepEqual(copy.policy,template.policy);
  const mounted=await f.mount(copy.id,Object.fromEntries(roleIds.map(id=>[id,f.companion(id)])),
    {overrides:{maxParallel:huge,maxDepth:3}});
  assert.deepEqual(mounted.overrides,{maxParallel:huge,maxDepth:3});
  const {card}=await f.finish(await f.run('验证并发、普通委派深度与总预算'));
  assert.equal(card.status,'done',card.steps.at(-1)?.error||card.failureReason);
  assert.equal(peak,5);
  assert.equal(card.steps.filter(step=>step.callId&&step.status==='done').length,8);
});

test('mounts track assignments, pause, movement and companion deletion',async t=>{
  const {store,workflows,room,chat,mount,companion,run,request}=fixture(t);
  const a=companion('a'),b=companion('b'),c=companion('c');
  const first=await mount('builtin_erwin_levi',{erwin:a,levi:'',ignored:b});
  assert.deepEqual(first.assignments,{erwin:a,levi:null});
  assert.match(first.blockers[0],/里维/);
  assert.deepEqual(workflows.members(room.id),[]);
  await rejects(run('有空位'),409);
  await rejects(run(''),400);
  const filled=await mount('builtin_erwin_levi',{levi:b},{active:false,overrides:{maxCalls:1}});
  assert.equal(filled.id,first.id);assert.deepEqual(filled.blockers,[]);assert.deepEqual(workflows.members(room.id),[]);
  await rejects(run('暂停'),409);
  await rejects(mount('builtin_erwin_levi',{levi:'unknown'}),400);
  assert.equal((await mount(undefined,undefined,{active:true})).overrides.maxCalls,1);
  await mount(undefined,{levi:c});
  workflows.deleteCompanion(a);
  let current=(await request('GET','/workflows/state')).collabMounts[0];
  assert.deepEqual(current.assignments,{erwin:null,levi:c});
  const next=store.group('新房间');store.updateChat(chat.id,{group_id:next.id});
  assert.deepEqual(workflows.members(next.id),[]);
  assert.equal(workflows.collaborationStore.mount(chat.id).assignments.levi,c);
  store.updateChat(chat.id,{group_id:null});
  assert.match(workflows.collabBlockers(workflows.collaborationStore.mount(chat.id))[0],/艾尔文/);
  const desk=store.newChat({workspace:chat.workspace,options:{desk:{parentChatId:chat.id}}});
  await rejects(request('PUT',`/chats/${desk.id}/collab`,{collabId:'builtin_review'}),404);
  const custom=await request('POST','/collaborations',customReview());
  await mount(custom.id,{reviewer:c});
  await request('DELETE',`/collaborations/${custom.id}`);
  assert.equal(workflows.collaborationStore.mountForChatAndCollab(chat.id,custom.id),null);
  await mount('builtin_review',{reviewer_1:c});
  await request('DELETE',`/chats/${chat.id}/collab`);
  assert.equal(workflows.collaborationStore.mount(chat.id).collabId,'builtin_review');
  await mount('builtin_review',{reviewer_1:c});
  store.deleteChat(chat.id);
  assert.equal(workflows.collaborationStore.mount(chat.id),null);
});

test('orchestrate delegates via template edges, snapshots companion configuration and enforces shared limits',async t=>{
  let f,release;
  const continueWorker=new Promise(resolve=>{release=resolve;});
  t.after(release);
  f=fixture(t,async({prompt,emit,contextTools,options})=>{
    if(prompt.includes('位置是「lead」')){
      assert.match(prompt,/对话背景标记/);assert.match(prompt,/副手（worker）/);
      f.workflows.updateCompanion('worker',{model:'after-run'});
      await assert.rejects(call(contextTools,'旁观','越权'),/不能调用/);
      await assert.rejects(contextTools.call('starport_companion_call',{companion:'worker',gear:'Sol',task:'覆盖席位档位'}),/模板绑定的档位/);
      const {callId}=await call(contextTools,'worker','执行子任务');
      await assert.rejects(call(contextTools,'tail','并发调用'),/最多进行 1 个调用/);
      const result=await collect(contextTools,callId);assert.equal(result.status,'done');
      assert.equal(result.output,'副手结果');
      const next=await call(contextTools,'worker','执行子任务 2');
      assert.equal((await collect(contextTools,next.callId)).status,'done');
      await assert.rejects(call(contextTools,'worker','再调用'),/最多调用 2 次伙伴/);
      reply(emit,'指挥验收交付');
    }else{
      await continueWorker;
      assert.match(prompt,/分工 worker/);assert.match(prompt,/执行子任务/);assert.doesNotMatch(prompt,/对话背景标记/);
      assert.equal(options.model,'before-run');
      assert.ok(!contextTools?.definitions.some(tool=>tool.name==='starport_companion_call'));
      reply(emit,'副手结果');
    }
  });
  const {store,workflows,chat,room,request,companion,mount,run,finish}=f;
  const lead=companion('lead','主控'),worker=companion('worker','副手'),tail=companion('tail','末席'),outsider=companion('outsider','旁观');
  workflows.addMember(room.id,outsider);workflows.addMember(room.id,lead);
  workflows.saveSettings({companionCallMode:'architecture',
    companionCallAllowlist:{[outsider]:workflows.companion(outsider).gears.map(gear=>gear.id)}});
  assert.ok(!workflows.callableCompanions(lead).some(c=>c.id===worker));
  store.message(chat.id,'user',null,'对话背景标记');
  const template=await request('POST','/collaborations',{name:'调度测试',engine:'orchestrate',
    roles:[role('lead','lead'),role('worker','worker',{visibility:'isolated'}),role('tail','worker')],
    links:[['lead','worker'],['lead','tail'],['worker','tail']].map(([from,to])=>({from,to,action:'delegate'})),
    policy:{maxCalls:2,maxParallel:1,maxDepth:1}});
  const mounted=await mount(template.id,{lead,worker,tail});
  workflows.updateCompanion(worker,{model:'before-run'});
  workflows.addMember(room.id,worker);
  workflows.setMemberConfig(room.id,worker,{model:'room-only'});
  const started=await run('一次编排');assert.equal(started.status,202);
  assert.deepEqual(started.data.user.details.dispatch,{collabId:template.id,collabMountId:mounted.id});
  const view=(await request('GET','/workflows/state')).collabMounts[0];
  assert.equal(view.runningId,started.data.run);assert.equal(view.runningMessageId,started.data.message.id);
  try{
    await rejects(request('DELETE',`/collaborations/${template.id}`),409);
    await rejects(run('重复启动'),409);
  }finally{release();}
  const {card,message}=await finish(started);
  assert.equal(card.status,'done',message.content);assert.equal(card.kind,'collab');assert.equal(card.trigger,'collab');
  assert.match(message.content,/指挥验收交付/);
  assert.equal(store.chat(card.steps[0].deskChatId).options.desk.collabRoleId,'lead');
  assert.equal(store.chat(card.steps[0].deskChatId).options.desk.collabRunId,started.data.run);
  const workers=callSteps(f,started.data.run,'worker');
  assert.equal(new Set(workers.map(step=>step.deskChatId)).size,2);
  for(const step of workers)assert.equal(store.chat(step.deskChatId).options.desk.reusable,undefined);
});

test('collaboration seats use the companion template or the tool-wide permission, never a stale empty setting',async t=>{
  const seen=[];
  const f=fixture(t,async({emit,options})=>{seen.push(options.permissionMode);reply(emit,'验收：通过\n完成复核');});
  const {workflows,room,runner,request,mount,run,finish}=f;
  const cb=workflows.createCompanion({name:'Kimi',provider:'codebuddy',model:'test-model'},{id:'cb'}).id;
  const template=await request('POST','/collaborations',customReview());
  await mount(template.id,{reviewer:cb});
  // A stale scene override does not replace the active permission.
  workflows.addMember(room.id,cb);
  workflows.setMemberConfig(room.id,cb,{provider:'codebuddy',options:{permissionMode:''}});
  runner.preferences.remember('codebuddy',{permissionMode:'bypassPermissions'});
  assert.equal(workflows.companion(cb).rawOptions.permissionMode,'');
  assert.equal(workflows.companion(cb).options.permissionMode,'bypassPermissions');
  assert.equal(workflows.effectiveCompanion(cb,room.id).options.permissionMode,'bypassPermissions');
  await finish(await run('全局权限一'));
  assert.equal(seen.at(-1),'bypassPermissions');
  runner.preferences.remember('codebuddy',{permissionMode:'plan'});
  await finish(await run('全局权限二'));
  assert.equal(seen.at(-1),'plan');
  // An explicit companion choice is still an override, and clearing it returns to global.
  workflows.updateCompanion(cb,{options:{permissionMode:'bypassPermissions'}});
  workflows.setMemberConfig(room.id,cb,{options:{permissionMode:'plan'}});
  await finish(await run('伙伴覆盖'));
  assert.equal(seen.at(-1),'bypassPermissions');
  workflows.updateCompanion(cb,{options:{permissionMode:''}});
  await finish(await run('恢复跟随全局'));
  assert.equal(seen.at(-1),'plan');
});

test('orchestrate resumes the same native desk, records separate turns and renews nested delegation',async t=>{
  const history='主对话长背景'.repeat(80),request='我一直偏好简洁的协作报告',fileText='附件资料标记';
  const observed=[];
  const f=fixture(t,async({prompt,goalObjective,emit,contextTools,ephemeral,session,images})=>{
    if(goalObjective.includes('位置是「lead」')){
      assert.equal(ephemeral,true);
      assert.match(goalObjective,/再次调用非隔离席位.*并发调用同一席位/);
      assert.match(prompt,/星港候选记忆约定/);
      assert.equal((await contextTools.call('starport_memory_search',{query:'简洁回复'})).items.length,1);
      await assert.rejects(propose(contextTools,'主对话长背景'),/本次收到的用户原话/);
      expectDone(await delegate(contextTools,'worker','第一轮任务'));
      await assert.rejects(propose(contextTools,'第一轮任务'),/本次收到的用户原话/);
      assert.equal((await propose(contextTools,request)).status,'candidate');
      // The same tail is also reachable by a different path.
      expectDone(await delegate(contextTools,'tail','指挥直接委派'));
      expectDone(await delegate(contextTools,'worker','按新要求修订'));
    }else if(goalObjective.includes('位置是「worker」')){
      const revision=goalObjective.includes('按新要求修订');
      assertReadOnly(prompt,contextTools);
      assert.match(goalObjective,/内部委派指令，不是用户原话/);
      await assert.rejects(propose(contextTools,request),/星港工具参数无效/);
      const {items}=await contextTools.call('starport_memory_search',{query:'简洁回复'});
      assert.equal((await contextTools.call('starport_memory_read',{ids:[items[0].id],reason:'核对回复风格'})).items.length,1);
      observed.push({session,ephemeral,images:images.length});
      assert.match(goalObjective,/当前可委派的席位[\s\S]*tail/);
      if(revision){
        assert.match(goalObjective,/续用同一工位.*保留上一轮上下文/);
        assert.doesNotMatch(prompt,/主对话长背景|我一直偏好简洁的协作报告|附件资料标记|第一轮任务/);
      }else{
        assert.ok(prompt.includes(history));
        assert.ok(prompt.includes(request));
        assert.ok(prompt.includes(fileText));
        emit({type:'session',id:'worker-native',ephemeral});
      }
      expectDone(await delegate(contextTools,'tail',revision?'嵌套修订':'嵌套首轮'));
      return reply(emit,memoryBlock(revision?'修订结果':'首轮结果',proposal(request,'执行位越权提议')));
    }else if(goalObjective.includes('指挥直接委派')){
      assert.equal(session,undefined);
      emit({type:'session',id:'direct-native',ephemeral});
    }else if(goalObjective.includes('嵌套首轮')){
      assert.equal(session,undefined);
      emit({type:'session',id:'nested-native',ephemeral});
    }else{
      assert.match(goalObjective,/嵌套修订/);
      assert.equal(session,'nested-native');
    }
    reply(emit,'完成');
  });
  const template=await f.request('POST','/collaborations',{name:'嵌套协作',engine:'orchestrate',
    roles:[role('lead','lead'),role('worker','worker'),role('tail','worker')],
    links:[['lead','worker'],['lead','tail'],['worker','tail']].map(([from,to])=>({from,to,action:'delegate'})),
    policy:{maxCalls:5,maxParallel:2,maxDepth:2}});
  await f.mount(template.id,{lead:f.companion('lead'),worker:f.companion('worker'),tail:f.companion('tail')});
  f.store.memory.create(proposal('简洁回复'),{confirmed:true});
  f.store.message(f.chat.id,'user',null,history);
  const knowledge=mkdtempSync(join(tmpdir(),'starport-collab-knowledge-'));
  t.after(()=>rmSync(knowledge,{recursive:true,force:true}));
  f.store.knowledge.add('chat',f.chat.id,knowledge);
  assert.equal(f.store.knowledge.writeTargets(f.chat).length,1);
  const doc=await f.attachments.upload({name:'evidence.txt',data:Buffer.from(fileText).toString('base64')});
  const img=await f.attachments.upload({name:'evidence.png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII='});
  const first=await f.run(request,[doc.id,img.id]);
  const {card}=await f.finish(first);
  assert.equal(card.status,'done',JSON.stringify(card));
  assert.deepEqual(f.store.memory.list({view:'candidate'}).items.map(row=>[row.content,row.source_message]),[[request,first.data.user.id]]);
  assert.deepEqual(observed,[{session:undefined,ephemeral:false,images:1},{session:'worker-native',ephemeral:false,images:0}]);
  const [before,after]=callSteps(f,first.data.run,'worker');
  assert.equal(before.deskChatId,after.deskChatId);
  assert.deepEqual([before,after].map(step=>[step.dispatchOrder,step.callSeq,step.caller.roleId,step.parentCallId]),
    [[1,1,'lead',null],[4,2,'lead',null]]);
  assert.notEqual(before.key,after.key);
  assert.notEqual(before.deskMessageId,after.deskMessageId);
  for(const [step,task,output] of [[before,'第一轮任务','首轮结果'],[after,'按新要求修订','修订结果']]){
    const turn=f.workflows.deskTurn(step.deskChatId,step.deskMessageId);
    assert.ok(turn.prompt.includes(task));assert.equal(turn.message.content,output);
    assert.equal(turn.message.details.finalAnswer,output);
    assert.equal(step.output,output);
  }
  const desk=f.store.chat(after.deskChatId);
  assert.equal(desk.options.desk.reusable,true);assert.equal(desk.options.desk.persistent,undefined);
  assert.deepEqual(f.store.knowledge.writeTargets(desk),[]);
  assert.equal(f.store.resumableSessionIds('codex').has('worker-native'),false);
  const [nested,direct,nestedRevision]=callSteps(f,first.data.run,'tail');
  assert.equal(nested.deskChatId,nestedRevision.deskChatId);
  assert.deepEqual([nested,direct,nestedRevision].map(step=>step.parentCallId),[before.callId,null,after.callId]);
  assert.deepEqual(card.steps.slice(1).map(step=>step.dispatchOrder),[1,2,3,4,5]);
  assert.notEqual(nested.deskChatId,direct.deskChatId);
});

test('All hands reuses the second brain desk from plan audit to flaw checking unless globally isolated',async t=>{
  const observed=[];
  let isolated=false;
  const f=fixture(t,async({goalObjective,prompt,emit,contextTools,ephemeral,session})=>{
    const historyTools=contextTools?.definitions.filter(tool=>tool.name.startsWith('starport_history_')).map(tool=>tool.name)||[];
    assert.deepEqual(historyTools,isolated?[]:['starport_history_search','starport_history_read']);
    if(!isolated)assert.ok(prompt.includes(f.chat.id)&&prompt.includes('不得借旧前文擅自扩项'));
    if(goalObjective.includes('位置是「总指挥')){
      expectDone(await delegate(contextTools,'inspector','审计拟定方案'));
      expectDone(await delegate(contextTools,'builder','落实方案'));
      expectDone(await delegate(contextTools,'inspector','排查实现漏洞'));
    }else{
      const nativeId=`seat-native-${observed.length}`;
      observed.push({ephemeral,session,goalObjective,prompt,nativeId});
      emit({type:'session',id:nativeId,ephemeral});
    }
    reply(emit,'完成');
  });
  const history='主对话上下文标记';
  f.store.message(f.chat.id,'user',null,history);
  const assignments={commander:f.companion('lead'),builder:f.companion('builder'),inspector:f.companion('inspector')};
  await f.mount('builtin_all_hands',assignments);
  const first=await f.run('默认上下文续聊');
  assert.equal((await f.finish(first)).card.status,'done');
  const steps=callSteps(f,first.data.run,'inspector');
  assert.equal(steps.length,2);
  assert.equal(steps[0].deskChatId,steps[1].deskChatId);
  assert.notEqual(steps[0].deskMessageId,steps[1].deskMessageId);
  const [round1,round2]=observed.filter(turn=>turn.goalObjective.includes('位置是「副脑 · 方案审计与漏洞排查」'));
  assert.equal(round1.ephemeral,false);
  assert.equal(round1.session,undefined);
  assert.ok(round1.prompt.includes(history));
  assert.match(round1.goalObjective,/审计拟定方案/);
  assert.equal(round2.ephemeral,false);
  assert.equal(round2.session,round1.nativeId);
  assert.match(round2.goalObjective,/排查实现漏洞/);
  assert.match(round2.goalObjective,/续用同一工位.*保留上一轮上下文/);
  const localTurnCount=observed.length;
  isolated=true;
  await f.mount('builtin_all_hands',assignments,{overrides:{isolated:true}});
  const next=await f.run('全部隔离');
  assert.equal((await f.finish(next)).card.status,'done');
  const global=['builder','inspector'].flatMap(id=>callSteps(f,next.data.run,id));
  assert.equal(new Set(global.map(step=>step.deskChatId)).size,3);
  for(const {ephemeral,session,prompt} of observed.slice(localTurnCount)){
    assert.equal(ephemeral,true);
    assert.equal(session,undefined);
    assert.ok(!prompt.includes(history));
    assert.doesNotMatch(prompt,/续用同一工位/);
  }
});

test('concurrent calls to the same seat start independently, then later calls reuse the original desk',async t=>{
  const barrier=Promise.withResolvers();
  const timer=setTimeout(()=>barrier.resolve(false),2000);
  t.after(()=>clearTimeout(timer));
  const f=fixture(t,async({goalObjective,emit,contextTools,session,ephemeral})=>{
    if(goalObjective.includes('位置是「艾尔文')){
      const first=await call(contextTools,'levi','先启动');
      const second=await call(contextTools,'levi','并发启动');
      try{expectDone(await collect(contextTools,second.callId));}
      finally{barrier.resolve(true);}
      expectDone(await collect(contextTools,first.callId));
      expectDone(await delegate(contextTools,'levi','完成后再调'));
    }else if(goalObjective.includes('先启动')){
      assert.equal(ephemeral,false);
      assert.equal(await barrier.promise,true,'the concurrent desk started before the original was released');
      emit({type:'session',id:'primary-native',ephemeral});
    }else if(goalObjective.includes('并发启动')){
      assert.equal(ephemeral,true);assert.equal(session,undefined);
    }else{
      assert.match(goalObjective,/完成后再调/);
      assert.equal(ephemeral,false);assert.equal(session,'primary-native');
    }
    reply(emit,'完成');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')},{overrides:{maxParallel:2}});
  const started=await f.run('测试并发');
  const {card}=await f.finish(started);
  assert.equal(card.status,'done',JSON.stringify(card));
  const [primary,spillover,next]=callSteps(f,started.data.run,'levi');
  assert.deepEqual([primary,spillover,next].map(step=>step.dispatchOrder),[1,2,3]);
  assert.ok(spillover.ended<=primary.ended);
  assert.notEqual(primary.deskChatId,spillover.deskChatId);
  assert.equal(primary.deskChatId,next.deskChatId);
});

test('a failed or interrupted collaboration desk is evicted before the next call',{timeout:10000},async t=>{
  let f;
  const entered=Promise.withResolvers();
  f=fixture(t,async({goalObjective,emit,contextTools,session,ephemeral,signal})=>{
    if(goalObjective.includes('位置是「艾尔文')){
      expectDone(await delegate(contextTools,'levi','先完成一轮'));
      assert.equal((await delegate(contextTools,'levi','续聊后失败')).status,'failed');
      const interrupted=await call(contextTools,'levi','等待停止');
      await entered.promise;
      f.workflows.stopRun(interrupted.callId);
      assert.equal((await collect(contextTools,interrupted.callId)).status,'stopped');
      expectDone(await delegate(contextTools,'levi','全新一轮'));
    }else{
      assert.equal(ephemeral,false);
      if(goalObjective.includes('续聊后失败')){
        assert.equal(session,'initial-native');
        throw new Error('工位失败');
      }
      assert.equal(session,undefined);
      assert.doesNotMatch(goalObjective,/续用同一工位/);
      if(goalObjective.includes('等待停止')){
        entered.resolve();
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
        throw new Error('已停止');
      }
      emit({type:'session',id:goalObjective.includes('先完成一轮')?'initial-native':'new-native',ephemeral});
    }
    reply(emit,'完成');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const started=await f.run('测试工位淘汰');
  const {card}=await f.finish(started);
  assert.equal(card.status,'done',JSON.stringify(card));
  const [initial,failed,interrupted,next]=callSteps(f,started.data.run,'levi');
  assert.equal(initial.deskChatId,failed.deskChatId);
  assert.deepEqual([failed.status,interrupted.status,next.status],['failed','stopped','done']);
  assert.equal(new Set([failed,interrupted,next].map(step=>step.deskChatId)).size,3);
});

test('a seat without native sessions receives its previous desk turn in context',async t=>{
  const f=fixture(t,async({provider,goalObjective,prompt,emit,contextTools,session})=>{
    if(provider==='codex'){
      expectDone(await delegate(contextTools,'levi','第一轮要求'));
      expectDone(await delegate(contextTools,'levi','新一轮要求'));
    }else{
      assert.equal(session,undefined);
      if(goalObjective.includes('新一轮要求')){
        assert.match(prompt,/第一轮要求[\s\S]*前轮产出标记[\s\S]*新一轮要求/);
        assert.doesNotMatch(goalObjective,/用户的本次要求|对话近况/);
      }
      return reply(emit,'前轮产出标记');
    }
    reply(emit,'完成');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker','Worker','ollama')});
  const started=await f.run('无原生会话协作');
  const {card}=await f.finish(started);
  assert.equal(card.status,'done',JSON.stringify(card));
  const [first,next]=callSteps(f,started.data.run,'levi');
  assert.equal(first.deskChatId,next.deskChatId);
});

test('council with peer review disabled shares prior context and synthesizes directly',async t=>{
  let seen=0,release;
  const ready=new Promise(resolve=>{release=resolve;});
  const {store,chat,room,workflows,companion,mount,run,finish}=fixture(t,async({prompt,emit,contextTools})=>{
    if(prompt.includes('位置是「主持人')){
      assert.match(prompt,/座席产出一/);assert.match(prompt,/座席产出三/);assert.match(prompt,/二号席故障/);assert.match(prompt,/分歧/);
      await assert.rejects(propose(contextTools,'座席产出一'),/本次收到的用户原话/);
      await assert.rejects(propose(contextTools,'房间历史标记'),/本次收到的用户原话/);
      return reply(emit,memoryBlock('综合意见',proposal('我偏好分别列出不同观点'),proposal('座席产出三')));
    }
    assert.match(prompt,/我偏好分别列出不同观点/);
    assert.match(prompt,/房间历史标记/);
    assert.doesNotMatch(prompt,/座席产出|主持人/);
    if(prompt.includes('位置是「观点席 1」'))assert.match(prompt,/观点席语气标记/);
    if(++seen===3)release();
    await ready;
    if(prompt.includes('位置是「观点席 2」'))throw Error('二号席故障');
    reply(emit,prompt.includes('位置是「观点席 1」')?'座席产出一':'座席产出三');
  });
  store.message(chat.id,'user',null,'房间历史标记');
  await mount('builtin_council',{panel_1:companion('p1'),panel_2:companion('p2'),panel_3:companion('p3'),host:companion('host')},
    {overrides:{peerReview:false}});
  workflows.updateCompanion('p1',{persona:'观点席语气标记'});
  const started=await run('我偏好分别列出不同观点');
  // Bound the barrier so a failure to run in parallel is reported instead of hanging.
  const timer=setTimeout(release,2000);t.after(()=>clearTimeout(timer));
  const {card,message}=await finish(started);
  assert.equal(seen,3);assert.deepEqual(card.steps.map(step=>[step.order,step.status]),[[1,'done'],[1,'failed'],[1,'done'],[2,'done']],message.content);
  assert.equal(new Set(card.steps.map(step=>step.deskChatId)).size,4);
  assert.equal(card.status,'done');assert.match(card.notes.join(''),/二号席故障/);
  assert.equal(card.steps.at(-1).output,'综合意见');
  assert.deepEqual(store.memory.list({view:'candidate'}).items.map(row=>row.source_message),[started.data.user.id]);
  assert.ok(Date.parse(card.steps[2].started)<=Math.min(...card.steps.slice(0,3).map(step=>Date.parse(step.ended))));
});

test('the built-in council defaults to three stages with four anonymous reviewers',async t=>{
  const history='既有对话私有标记', peerPrompts=[];
  const f=fixture(t,async({prompt,emit,contextTools,ephemeral})=>{
    if(prompt.includes('位置是「主持人')){
      assert.match(prompt,new RegExp(history));
      assert.match(prompt,/观点伙伴甲|观点伙伴乙/);
      assert.match(prompt,/回答对应：/);
      assert.match(prompt,/平均排名：A: 1.5/);
      assert.match(prompt,/没有结构化排名但应保留的点评/);
      assert.match(prompt,/长点评末尾/);
      assert.match(prompt,/核心共识.*关键分歧与少数派理由.*未解风险与建议/);
      return reply(emit,'完整综合结果');
    }
    if(prompt.includes('针对原问题交叉评审')){
      assert.equal(contextTools,null);
      assert.equal(ephemeral,true);
      assert.doesNotMatch(prompt,/既有对话私有标记|观点伙伴|Panelist|panel_|gpt-test-seat|观点席 [1-4]|语气标记/);
      assert.deepEqual([...prompt.matchAll(/### 回答 ([A-D])/g)].map(match=>match[1]),['A','B','C','D']);
      for(const value of ['甲推论','乙推论','丙推论','丁推论'])assert.match(prompt,new RegExp(value));
      peerPrompts.push(prompt);
      if(peerPrompts.length===1)return reply(emit,'交叉点评一\n最终排名：A > B > C > D');
      if(peerPrompts.length===2)return reply(emit,'交叉点评二\n**FINAL RANKING:** B > A > D > C');
      if(peerPrompts.length===3)return reply(emit,'没有结构化排名但应保留的点评\n'+'证据'.repeat(4700)+'\n长点评末尾');
      throw new Error('匿名评审未完成');
    }
    assert.match(prompt,new RegExp(history));
    assert.match(prompt,/语气标记/);
    const number=Number(/位置是「观点席 (\d)」/.exec(prompt)[1]);
    const label='甲乙丙丁'[number-1];
    return reply(emit,'观点伙伴'+label+'；模型 gpt-test-seat；Panelist '+number+'（panel_'+number+'）。'+label+'推论');
  });
  f.store.message(f.chat.id,'user',null,history);
  const assignments={host:f.companion('host')};
  for(let number=1;number<=4;number++){
    const id=f.companion('p'+number,'观点伙伴'+'甲乙丙丁'[number-1]);
    f.workflows.updateCompanion(id,{model:'gpt-test-seat',persona:'语气标记'});
    assignments['panel_'+number]=id;
  }
  const mount=await f.mount('builtin_council',assignments);
  assert.deepEqual(mount.overrides,{});
  const {card,message}=await f.finish(await f.run('比较这些推论'));
  assert.equal(card.status,'done',message.content);
  assert.equal(card.steps.length,9);
  assert.equal(new Set(card.steps.map(step=>step.deskChatId)).size,9);
  assert.equal(peerPrompts.length,4);
  assert.equal(new Set(peerPrompts).size,1);
  assert.equal(card.steps.filter(step=>step.stageName==='第 2 阶段 · 匿名互评').length,4);
  assert.deepEqual(card.councilRanking.map(({label,average,reviews})=>[label,average,reviews]),
    [['A',1.5,2],['B',1.5,2],['C',3.5,2],['D',3.5,2]]);
  assert.equal(card.steps.at(-1).output,'完整综合结果');
});

test('council draft isolation keeps the persona but hides main chat history from panelists',async t=>{
  const history='无历史盲测标记';
  const persona='保留的观点席性格';
  const f=fixture(t,async({prompt,emit,contextTools})=>{
    if(prompt.includes('位置是「主持人')){
      assert.match(prompt,new RegExp(history));
      assert.ok(contextTools.definitions.some(tool=>tool.name==='starport_history_read'));
    }
    else {
      assert.match(prompt,new RegExp(persona));
      assert.doesNotMatch(prompt,new RegExp(history));
      assert.equal(contextTools,null);
    }
    reply(emit,'观点和依据');
  });
  f.store.message(f.chat.id,'user',null,history);
  const one=f.companion('p1'),two=f.companion('p2');
  for(const id of [one,two])f.workflows.updateCompanion(id,{persona});
  await f.mount('builtin_council',{panel_1:one,panel_2:two,host:f.companion('host')},
    {overrides:{isolated:true,peerReview:false}});
  const {card}=await f.finish(await f.run('请独立分析'));
  assert.equal(card.status,'done',card.failureReason);
  assert.ok(card.steps.every(step=>step.status==='done'));
});

test('old customized built-in council snapshots inherit the upgraded defaults and keep mount overrides',async t=>{
  const f=fixture(t), records=f.workflows.collaborationStore;
  const old=records.template('builtin_council');
  const mount=await f.mount(old.id,{panel_1:f.companion('p1'),panel_2:f.companion('p2'),host:f.companion('h')},
    {overrides:{isolated:true,peerReview:false}});
  delete old.policy.peerReview;
  Object.assign(old.policy,{maxCalls:4,isolated:true});
  for(const role of old.roles)if(role.kind==='panelist')role.visibility='isolated';
  old.description='保留用户修改的介绍';
  records.writeTemplate(old.id,old);
  const upgraded=records.template(old.id);
  assert.equal(upgraded.description,old.description);
  assert.deepEqual([upgraded.policy.maxCalls,upgraded.policy.isolated,upgraded.policy.peerReview],[9,false,true]);
  assert.ok(upgraded.roles.every(role=>role.visibility==='conversation'));
  assert.deepEqual(records.mount(f.chat.id,mount.id).overrides,{isolated:true,peerReview:false});
  old.policy.peerReview=false;
  records.writeTemplate(old.id,old);
  assert.equal(records.template(old.id).policy.peerReview,false);
});

test('council forwards attachment-only requests and skips synthesis after every panelist fails',async t=>{
  const observed=[];
  const {attachments,companion,mount,run,finish}=fixture(t,async({prompt})=>{
    observed.push(prompt);
    throw Error('观点未交付');
  });
  const attachment=await attachments.upload({name:'evidence.txt',data:Buffer.from('会诊材料标记').toString('base64')});
  await mount('builtin_council',{panel_1:companion('p1'),panel_2:companion('p2'),host:companion('host')});
  const started=await run('',[attachment.id]);
  assert.equal(started.data.user.details.attachments[0].id,attachment.id);
  const {card,message}=await finish(started);
  assert.equal(card.status,'failed',message.content);
  assert.equal(card.steps.length,2);assert.equal(card.notes.length,2);
  assert.equal(observed.length,2);
  for(const prompt of observed){assert.match(prompt,/会诊材料标记/);assert.match(prompt,/请查看这些附件/);}
});

test('review resumes the context-aware author, opens fresh blind review desks and supports direct cross-checks',async t=>{
  let drafts=0;
  const {store,chat,room,workflows,companion,mount,run,finish}=fixture(t,async({prompt,emit,contextTools,ephemeral,session})=>{
    if(prompt.includes('位置是「产出方」')){
      assert.equal(ephemeral,false);
      assert.doesNotMatch(prompt,/盲审姓名标记|复核方 [12]/);
      assert.match(prompt,/产出方性格标记/);
      if(!drafts)assert.match(prompt,/已有材料标记/);
      if(++drafts===2){
        assert.equal(session,'author-native');
        assert.match(prompt,/续用同一工位/);assert.match(prompt,/驳回意见/);assert.match(prompt,/遗漏边界/);
        assert.doesNotMatch(prompt,/用户的本次要求/);
      }else{
        assert.equal(session,undefined);
        emit({type:'session',id:'author-native',ephemeral});
      }
      return reply(emit,`独立草稿 ${drafts}`);
    }
    assert.equal(contextTools,null);
    assert.doesNotMatch(prompt,/共同记忆标记|产出方性格标记/);
    assert.equal(ephemeral,true);assert.equal(session,undefined);
    emit({type:'session',id:'reviewer-native',ephemeral});
    assert.match(prompt,/最后一行.*验收/);
    if(prompt.includes('直接复核问题')){
      assert.match(prompt,/已有材料标记/);assert.doesNotMatch(prompt,/待复核产出/);
      return reply(emit,'已逐项复核\n验收：通过');
    }
    assert.doesNotMatch(prompt,/已有材料标记|作者姓名标记/);
    assert.match(prompt,/复核意见会匿名转交给产出方/);
    if(prompt.includes('独立草稿 1')&&prompt.includes('位置是「复核方 1」'))return reply(emit,'验收：不通过——遗漏边界');
    assert.match(prompt,/待复核产出\n独立草稿 [12]/);
    reply(emit,'验收：通过');
  });
  store.message(chat.id,'user',null,'已有材料标记');
  const author=companion('author','作者姓名标记'),one=companion('r1','盲审姓名标记 1'),two=companion('r2','盲审姓名标记 2');
  workflows.updateCompanion(author,{persona:'产出方性格标记'});
  store.memory.create({kind:'preference',title:'共同记忆标记',content:'共同记忆标记'},{confirmed:true});
  await mount('builtin_review',{author,reviewer_1:one,reviewer_2:two});
  let {card,message}=await finish(await run('有作者的复核问题'));
  assert.equal(card.status,'passed',message.content);
  assert.deepEqual(card.steps.map(step=>[step.order,step.attempt,step.verdict]),[[1,0,null],[2,0,'fail'],[2,0,'pass'],[3,1,null],[4,1,'pass'],[4,1,'pass']]);
  const authorDesks=card.steps.filter(step=>!step.verify).map(step=>step.deskChatId);
  assert.equal(authorDesks[0],authorDesks[1]);
  const reviewerDesks=card.steps.filter(step=>step.verify).map(step=>step.deskChatId);
  assert.equal(new Set(reviewerDesks).size,4);
  assert.ok(!reviewerDesks.includes(authorDesks[0]));
  assert.match(runContext(card).context,/复核方 1 · 验收 不通过/);
  await mount('builtin_review',{author:null});
  ({card,message}=await finish(await run('直接复核问题')));
  assert.equal(card.status,'passed',message.content);assert.equal(drafts,2);
  assert.deepEqual(card.steps.map(step=>[step.order,step.verify]),[[1,true],[1,true]]);
});

test('Maker & Checker loops until the independent checks pass and works without the optional seats',async t=>{
  const seen=[];
  let planFails=false,builds=0,rejectFirst=true;
  const f=fixture(t,async({prompt,emit})=>{
    const seat=/位置是「([^」]+)」/.exec(prompt)[1];
    seen.push([seat,prompt]);
    if(seat==='策划'){
      if(planFails)throw new Error('策划额度不足');
      return reply(emit,'目标标记：打开就能用');
    }
    if(seat==='制作')return reply(emit,`成果 ${++builds}`);
    if(seat==='把关'&&rejectFirst){rejectFirst=false;return reply(emit,'打不开标记\n验收：不通过——打不开');}
    reply(emit,'验收：通过');
  });
  const maker=f.companion('maker'),checker=f.companion('checker');
  await f.mount('builtin_maker_checker',{planner:f.companion('planner'),maker,checker,experience:f.companion('experience')});
  let {card}=await f.finish(await f.run('做一个小工具'));
  assert.equal(card.status,'passed',card.failureReason);
  assert.deepEqual(card.steps.map(step=>[step.label,step.order,step.attempt,step.verdict]),[
    ['策划',1,0,null],['制作',2,0,null],['把关',3,0,'fail'],['体验把关',3,0,'pass'],
    ['制作',4,1,null],['把关',5,1,'pass'],['体验把关',5,1,'pass']]);
  const prompts=name=>seen.filter(([seat])=>seat===name).map(([,prompt])=>prompt);
  const [plan]=prompts('策划'),[build,rebuild]=prompts('制作'),[check,recheck]=prompts('把关');
  assert.doesNotMatch(plan,/## 收口/);
  for(const prompt of [build,check,recheck])assert.match(prompt,/## 开工前定下的目标与标准\n目标标记：打开就能用/);
  assert.match(check,/成果 1/);assert.match(recheck,/成果 2/);
  assert.match(rebuild,/续用同一工位/);assert.match(rebuild,/打不开标记/);
  // The desk's own history already holds the plan, so the follow-up does not repeat it.
  assert.equal(rebuild.split('## 开工前定下的目标与标准').length,2);
  const makerSteps=card.steps.filter(step=>step.label==='制作');
  assert.equal(makerSteps[0].deskChatId,makerSteps[1].deskChatId);

  // An optional planner that fails does not hold up the work.
  planFails=true;seen.length=0;
  ({card}=await f.finish(await f.run('再做一个')));
  assert.equal(card.status,'passed',card.failureReason);
  assert.match(card.notes.join('\n'),/目标与标准没有定成/);
  assert.ok(seen.filter(([seat])=>seat!=='策划').every(([,prompt])=>!prompt.includes('开工前定下的目标与标准')));

  await f.mount('builtin_maker_checker',{planner:null,maker,checker,experience:null});
  ({card}=await f.finish(await f.run('只用两席')));
  assert.equal(card.status,'passed',card.failureReason);
  assert.deepEqual(card.steps.map(step=>[step.label,step.order]),[['制作',1],['把关',2]]);
});

test('a plan reaches blind checkers separately from the work under review',async t=>{
  const f=fixture(t,async({prompt,emit})=>{
    if(prompt.includes('位置是「lead」'))return reply(emit,'计划正文');
    if(prompt.includes('位置是「author」'))return reply(emit,'草稿正文');
    assert.match(prompt,/## 开工前定下的目标与标准\n计划正文/);
    assert.match(prompt,/## 待复核产出\n草稿正文/);
    reply(emit,'验收：通过');
  });
  const template=await f.request('POST','/collaborations',{name:'先定标准再盲审',engine:'review',
    roles:[role('lead','lead'),role('author','author'),role('reviewer','reviewer')],policy:{blindReview:true,isolated:true}});
  await f.mount(template.id,{lead:f.companion('lead'),author:f.companion('author'),reviewer:f.companion('reviewer')});
  const {card}=await f.finish(await f.run('检查计划传递'));
  assert.equal(card.status,'passed',card.failureReason);
});

test('disabling both built-in review flags reveals the author and main chat context',async t=>{
  const history='复核对话历史标记';
  const authorName='公开作者身份标记';
  const prompts=[];
  const f=fixture(t,async({prompt,emit,contextTools})=>{
    if(prompt.includes('位置是「产出方」'))return reply(emit,'待检查的草稿');
    prompts.push(prompt);
    assert.match(prompt,new RegExp(history));
    assert.match(prompt,new RegExp(authorName));
    assert.match(prompt,/待检查的草稿/);
    assert.doesNotMatch(prompt,/复核意见会匿名转交/);
    assert.ok(contextTools.definitions.some(tool=>tool.name==='starport_memory_read'));
    reply(emit,'验收：通过');
  });
  f.store.message(f.chat.id,'user',null,history);
  const reviewer=f.companion('reviewer');
  await f.mount('builtin_review',{author:f.companion('author',authorName),reviewer_1:reviewer},
    {overrides:{isolated:false,blindReview:false}});
  const {card}=await f.finish(await f.run('检查结果'));
  assert.equal(card.status,'passed',card.failureReason);
  assert.equal(prompts.length,1);
});

test('non-isolated review limits evidence to this request and blocks proposals during native author retries',async t=>{
  const request='以后请给出测试结果',history='旧的用户要求';
  const f=fixture(t,async({prompt,goalObjective,emit,contextTools,ephemeral,session})=>{
    if(goalObjective.includes('位置是「author」')){
      if(!goalObjective.includes('上一轮驳回意见')){
        assert.equal(session,undefined);
        assert.match(prompt,/星港候选记忆约定/);
        await assert.rejects(propose(contextTools,history),/本次收到的用户原话/);
        assert.equal((await propose(contextTools,request)).status,'candidate');
        emit({type:'session',id:'review-memory-author',ephemeral});
        return reply(emit,'第一份草稿');
      }
      assert.equal(session,'review-memory-author');
      assert.match(prompt,/本轮禁止提出候选记忆/);
      assert.match(goalObjective,/驳回缺少数据/);
      assert.doesNotMatch(prompt,/星港候选记忆约定|等用户确认/);
      assert.ok(contextTools.definitions.some(row=>row.name==='starport_memory_propose'));
      await assert.rejects(propose(contextTools,request,'返工越权提议'),/本轮不能提出候选记忆/);
      return reply(emit,memoryBlock('第二份草稿',proposal(request,'返工代码块越权提议')));
    }
    if(goalObjective.includes('我一直习惯单独复核')){
      await assert.rejects(propose(contextTools,history),/本次收到的用户原话/);
      assert.equal((await propose(contextTools,'我一直习惯单独复核')).status,'candidate');
      return reply(emit,'验收：通过');
    }
    assertReadOnly(prompt,contextTools);
    await assert.rejects(propose(contextTools,request),/星港工具参数无效/);
    const verdict=goalObjective.includes('第一份草稿')?'验收：不通过——驳回缺少数据':'验收：通过';
    reply(emit,memoryBlock(verdict,proposal(request,'评审代码块越权提议')));
  });
  const template=await f.request('POST','/collaborations',{name:'可续用复核',engine:'review',
    roles:[role('author','author',{required:false}),role('reviewer','reviewer')],policy:{isolated:false,blindReview:false,maxRetries:1}});
  await f.mount(template.id,{author:f.companion('author'),reviewer:f.companion('reviewer')});
  f.store.message(f.chat.id,'user',null,history);
  const started=await f.run(request);
  const {card}=await f.finish(started);
  assert.equal(card.status,'passed',JSON.stringify(card));
  const [draft,review,revision,approval]=card.steps;
  assert.equal(revision.attempt,1);
  assert.equal(revision.deskChatId,draft.deskChatId);
  assert.equal(revision.output,'第二份草稿');
  assert.deepEqual([review.verdict,approval.verdict],['fail','pass']);
  assert.deepEqual(f.store.memory.list({view:'candidate'}).items.map(row=>[row.content,row.source_message]),[[request,started.data.user.id]]);

  await f.mount(template.id,{author:null});
  const direct=await f.run('我一直习惯单独复核');
  assert.equal((await f.finish(direct)).card.status,'passed');
  assert.deepEqual(new Set(f.store.memory.list({view:'candidate'}).items.map(row=>row.source_message)),new Set([started.data.user.id,direct.data.user.id]));
});

test('invalid desk parents cannot supply evidence from generated desk prompts',async t=>{
  const generated='模型派发给工位的指令';
  const {runner,store,chat}=fixture(t,async({contextTools,emit})=>{
    assert.equal(contextTools,null);
    reply(emit,memoryBlock('处理完毕',proposal(generated)));
  });
  const otherDesk=store.newChat({workspace:chat.workspace,options:{desk:{parentChatId:chat.id}}});
  store.message(otherDesk.id,'user',null,generated);
  for(const parentChatId of [undefined,'missing-parent',otherDesk.id]){
    const desk=store.newChat({workspace:chat.workspace,options:{codex:{model:'test-model'},desk:{parentChatId}}});
    const started=await runner.start(desk.id,generated,[],{desk:true,memory:{read:true,propose:true}});
    await started.done;
    const finished=store.messageById(desk.id,started.assistant.id);
    assert.equal(finished.status,'complete',finished.details.error);
    assert.equal(finished.content,'处理完毕');
    assert.deepEqual(finished.details.memory.candidates,[]);
  }
  assert.deepEqual(store.memory.list({view:'candidate'}).items,[]);
});

test('mounted workflows accept memory evidence only from explicit user input for this run',async t=>{
  const request='我习惯随结论看到出处',history='以前发送的用户内容',fallback='请查看这些附件。';
  let expected='manual';
  const f=fixture(t,async({prompt,emit,contextTools})=>{
    if(expected==='manual'){
      await assert.rejects(propose(contextTools,history),/本次收到的用户原话/);
      assert.equal((await propose(contextTools,request)).status,'candidate');
    }else if(expected==='attachment'){
      await assert.rejects(propose(contextTools,fallback),/本次收到的用户原话/);
    }else{
      assertReadOnly(prompt,contextTools);
      await assert.rejects(propose(contextTools,request),/星港工具参数无效/);
    }
    reply(emit,memoryBlock('处理完毕',proposal(history),proposal(fallback)));
  });
  const worker=f.companion('worker');
  const workflow=await f.request('POST','/workflows',{name:'工位证据检查',stages:[{name:'处理',positions:[{id:'p1',name:'处理',task:'按计划执行'}]}]});
  const mount=await f.request('POST',`/chats/${f.chat.id}/mounts`,{workflowId:workflow.id,trigger:{type:'manual'},assignments:{p1:worker}});
  f.store.message(f.chat.id,'user',null,history);
  const manual=await f.workflows.runMount(mount.id,{text:request});
  assert.equal((await f.finish({data:manual})).card.steps[0].output,'处理完毕');

  expected='attachment';
  const attachment=await f.attachments.upload({name:'evidence.txt',data:Buffer.from('附件内容').toString('base64')});
  const attachmentOnly=await f.workflows.runMount(mount.id,{attachments:[attachment.id]});
  assert.equal((await f.finish({data:attachmentOnly})).card.steps[0].output,'处理完毕');

  for(const trigger of ['schedule','catchup']){
    expected=trigger;
    const automatic=await f.workflows.runMount(mount.id,{trigger});
    const {card}=await f.finish({data:automatic});
    assert.equal(card.steps[0].output,'处理完毕');
    assert.equal(card.status,'done');
  }
  assert.deepEqual(f.store.memory.list({view:'candidate'}).items.map(row=>row.source_message),[manual.user.id]);
});

test('review honors the retry cap and requires a verdict on the final line',async t=>{
  let drafts=0,verifier='验收：不通过——缺证据';
  const {companion,mount,run,finish}=fixture(t,async({prompt,emit})=>{
    if(prompt.includes('位置是「产出方」'))reply(emit,`草稿 ${++drafts}`);
    else reply(emit,verifier);
  });
  await mount('builtin_review',{author:companion('author'),reviewer_1:companion('r1')},{overrides:{maxRetries:1}});
  let {card}=await finish(await run('测试有限重试'));
  assert.equal(card.status,'verify-failed');assert.equal(drafts,2);
  verifier='引用的旧结论为「验收：通过」。\n仍有待证事项';
  ({card}=await finish(await run('复核结论未给出')));
  assert.equal(card.status,'verify-failed');assert.equal(drafts,3);assert.equal(card.steps.at(-1).verdict,'unclear');
});


test('legacy inline and standalone UNIQUE(chat_id) migrate without losing stored mount fields',async t=>{
  for(const standalone of [false,true]){
    const {workflows,chat,mount,companion}=fixture(t);
    const {db}=workflows;
    const original=await mount('builtin_review',{reviewer_1:companion('old')},{active:false,overrides:{maxParallel:3}});
    db.exec('DROP TABLE collaboration_mounts');
    db.exec('CREATE TABLE collaboration_mounts (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL '+
      (standalone?'':'UNIQUE ')+'REFERENCES chats(id) ON DELETE CASCADE, collab_id TEXT NOT NULL, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL)');
    if(standalone)db.exec('CREATE UNIQUE INDEX old_mount ON collaboration_mounts(chat_id)');
    const {assignments,active,overrides,seatGears,...legacy}=original;
    assert.deepEqual(seatGears,{reviewer_1:{mode:'preset',gearId:'default'}});
    db.prepare('INSERT INTO collaboration_mounts VALUES(?,?,?,?,?,?)')
      .run(original.id,chat.id,original.collabId,JSON.stringify({assignments,active,overrides}),original.created,original.updated);
    ensureSchema(db);
    ensureSchema(db);
    assert.deepEqual(workflows.collaborationStore.view(workflows.collaborationStore.mount(chat.id)),{...legacy,assignments,active,overrides});
    await mount('builtin_erwin_levi',{});
    assert.equal(workflows.collaborationStore.mountsForChat(chat.id).length,2);
    assert.ok(db.prepare("SELECT name FROM pragma_index_list('collaboration_mounts')").all()
      .some(row=>row.name==='collaboration_mounts_chat'));
  }
});

test('HTTP migrates a single-mount chat and runs All hands and a custom collaboration alongside Erwin & Levi',async t=>{
  const dataDir=mkdtempSync(join(tmpdir(),'starport-collab-http-'));
  const legacy=new Store(join(dataDir,'hub.sqlite'));
  let room,chat;
  try {
    ensureSchema(legacy.db);
    room=legacy.group('HTTP 协作');
    chat=legacy.newChat({group_id:room.id,workspace:dataDir,options:{codex:{model:'test-model'}}});
    legacy.db.exec('DROP TABLE collaboration_mounts');
    legacy.db.exec(`CREATE TABLE collaboration_mounts (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
      collab_id TEXT NOT NULL, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL)`);
    legacy.db.prepare('INSERT INTO collaboration_mounts VALUES(?,?,?,?,?,?)')
      .run('cm_legacy',chat.id,'builtin_erwin_levi',JSON.stringify({assignments:{erwin:null,levi:null},active:false,overrides:{}}),
        '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  }finally{legacy.close();}

  const codex=async({prompt,contextTools,emit})=>{
    if(prompt.includes('位置是「总指挥」')){
      assert.doesNotMatch(prompt,/当前可委派的席位[\s\S]*（auditor）/);
      await assert.rejects(call(contextTools,'auditor','调用已移除的席位'),/不能调用「auditor」/);
      const seats=prompt.includes('完整席位')?['scout','builder','inspector']:['builder'];
      const jobs=await Promise.all(seats.map(seat=>call(contextTools,seat,`执行 ${seat}`)));
      for(const job of jobs)expectDone(await collect(contextTools,job.callId));
      reply(emit,'总指挥已汇总');
    }else{
      reply(emit,'验收：通过');
    }
  };
  const hub=createHub({port:0,mobilePort:0,dataDir,registry,implementations:{codex}});
  t.after(async()=>{await hub.close();rmSync(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen();
  async function request(method,path,body,status=200){
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result));
    return result;
  }
  const mounts=async()=> (await request('GET','/workflows/state')).collabMounts.filter(mount=>mount.chatId===chat.id);
  const [original]=await mounts();
  assert.equal(original.id,'cm_legacy');
  assert.equal(original.active,false);
  const seats={};
  for(const id of ['commander','scout','auditor','builder','inspector','reviewer']){
    seats[id]=(await request('POST','/companions',{name:id,provider:'codex',model:'test-model'},201)).id;
  }
  const add=(collabId,assignments)=>request('POST',`/chats/${chat.id}/collabs`,{collabId,assignments},201);
  const hands=await add('builtin_all_hands',{auditor:seats.auditor});
  assert.deepEqual(hands.assignments,{commander:null,scout:null,designer:null,builder:null,inspector:null});
  const run=(id,text,status=202)=>request('POST',`/collab-mounts/${id}/run`,{text},status);
  assert.deepEqual(await run('missing','不存在',404),{error:'协作挂载不存在'});
  assert.match((await run(hands.id,'空位未填',409)).error,/位置空缺.*总指挥.*核心执行/);
  const patch=assignments=>request('PATCH',`/collab-mounts/${hands.id}`,{assignments});
  const review=await request('POST','/collaborations',customReview(),201);
  const reviewPath='/collaborations/'+review.id;
  assert.equal((await request('PATCH',reviewPath,{name:'独立验收测试'})).name,'独立验收测试');
  const custom=await add(review.id,{reviewer:seats.reviewer});
  assert.deepEqual((await mounts()).map(mount=>mount.id),[original.id,hands.id,custom.id]);

  async function finish(started,status){
    await hub.workflows.runs.get(started.run)?.promise;
    const message=hub.store.messageById(chat.id,started.message.id);
    assert.equal(message.details.workflowRun.status,status,message.content);
    return started.run;
  }
  assert.deepEqual((await patch({commander:seats.commander,builder:seats.builder})).blockers,[]);
  const requiredRun=await finish(await run(hands.id,'只填必选位'),'done');
  const runSteps=(runId,id)=>callSteps({store:hub.store,chat},runId,id);
  assert.equal(runSteps(requiredRun,'builder').length,1);
  assert.equal(runSteps(requiredRun,'scout').length,0);
  assert.equal(runSteps(requiredRun,'auditor').length,0);

  // Simulate a legacy mount whose optional auditor has since left the room.
  hub.store.db.prepare("UPDATE collaboration_mounts SET data=json_set(data,'$.assignments.auditor',?) WHERE id=?").run(seats.auditor,hands.id);
  assert.ok(!hub.workflows.members(room.id).includes(seats.auditor));
  const legacyHands=(await mounts()).find(mount=>mount.id===hands.id);
  assert.equal(legacyHands.assignments.auditor,seats.auditor);
  assert.deepEqual(legacyHands.blockers,[]);
  const legacyRun=await finish(await run(hands.id,'旧挂载只填必选位'),'done');
  assert.equal(runSteps(legacyRun,'builder')[0]?.status,'done');
  assert.equal(runSteps(legacyRun,'auditor').length,0);

  const patched=await patch({scout:seats.scout,inspector:seats.inspector});
  assert.equal(Object.hasOwn(patched.assignments,'auditor'),false);
  const stored=JSON.parse(hub.store.db.prepare("SELECT data FROM collaboration_mounts WHERE id=?").get(hands.id).data);
  assert.equal(Object.hasOwn(stored.assignments,'auditor'),false);
  const allHandsRun=await finish(await run(hands.id,'完整席位'),'done');
  for(const id of ['scout','builder','inspector']){
    assert.equal(runSteps(allHandsRun,id)[0]?.status,'done',id);
  }
  await finish(await run(custom.id,'验收产物'),'passed');
  assert.deepEqual(hub.workflows.members(room.id),[]);
  await request('DELETE',reviewPath);
  assert.deepEqual((await mounts()).map(mount=>mount.id),[original.id,hands.id]);
});

test('per-mount API supports independent runs and mutations and preserves seats across a move',async t=>{
  let release;
  const work=new Promise(resolve=>{release=resolve;});
  const {store,workflows,chat,companion,route,request,finish}=fixture(t,async({emit,contextTools})=>{
    await work;
    if(contextTools?.definitions.some(tool=>tool.name==='starport_companion_call'))expectDone(await delegate(contextTools,'levi','实施'));
    reply(emit,'验收：通过');
  });
  const add=body=>route('POST','/chats/'+chat.id+'/collabs',body);
  const parent='/chats/'+chat.id+'/collab';
  const lead=companion('lead'),worker=companion('worker'),reviewer=companion('reviewer');
  const first=await add({collabId:'builtin_erwin_levi',assignments:{erwin:lead,levi:worker}});
  const second=await add({collabId:'builtin_review',assignments:{reviewer_1:reviewer}});
  assert.equal(first.status,201);
  assert.equal(second.status,201);
  const a='/collab-mounts/'+first.data.id, b='/collab-mounts/'+second.data.id;
  assert.notEqual(a,b);
  assert.equal((await add({collabId:'builtin_review'})).data.id,second.data.id);
  await rejects(request('PATCH',a,{collabId:'builtin_review'}),400);
  const other=store.newChat({workspace:chat.workspace});
  await rejects(request('PUT','/chats/'+other.id+'/collab',{mountId:first.data.id}),404);
  await rejects(request('POST','/chats/'+other.id+'/collab/run',{mountId:first.data.id,text:'Wrong chat'}),404);
  const newRoom=store.group('New room');
  store.updateChat(chat.id,{group_id:newRoom.id});
  assert.deepEqual(workflows.members(newRoom.id),[]);
  assert.deepEqual(workflows.collaborationStore.mountById(first.data.id).assignments,{erwin:lead,levi:worker});
  let startedA,startedB;
  try {
    startedA=await route('POST',a+'/run',{text:'First'});
    startedB=await route('POST',parent+'/run',{mountId:second.data.id,text:'Second'});
    assert.equal(startedA.status,202);
    assert.equal(startedB.status,202);
    assert.deepEqual(workflows.state().running.map(row=>[row.chatId,row.collabRunId]),
      [[chat.id,startedA.data.run],[chat.id,startedB.data.run]]);
    assert.equal(startedA.data.user.details.dispatch.collabMountId,first.data.id);
    assert.equal(startedB.data.user.details.dispatch.collabMountId,second.data.id);
    await rejects(request('PATCH',a,{active:false}),409);
    await rejects(request('DELETE',b),409);
  } finally { release(); }
  assert.equal((await finish(startedA)).card.status,'done');
  assert.equal((await finish(startedB)).card.status,'passed');
  assert.equal((await route('PATCH',a,{active:false})).status,200);
  assert.equal((await route('DELETE',a)).status,200);
  assert.equal(workflows.collaborationStore.mount(chat.id).id,second.data.id);
  const legacy=await route('POST',parent+'/run',{text:'Legacy'});
  assert.equal(legacy.data.user.details.dispatch.collabMountId,second.data.id);
  await finish(legacy);
  assert.equal((await route('DELETE',parent)).status,200);
  assert.deepEqual(workflows.collaborationStore.mountsForChat(chat.id),[]);
});

const until=async(check,label='state')=>{for(let i=0;i<300;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}throw Error('Fixture did not reach '+label);};

test('a collaboration draft waits in the queue, stays editable and runs as the same collaboration afterwards',async t=>{
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const calls=[];
  const f=fixture(t,async({emit,prompt,contextTools})=>{
    calls.push(prompt);
    if(calls.length===1)await waiting;
    if(contextTools?.definitions.some(tool=>tool.name==='starport_companion_call'))expectDone(await delegate(contextTools,'levi','实施'));
    reply(emit,'已完成');
  });
  const mounted=await f.request('PUT','/chats/'+f.chat.id+'/collab',{collabId:'builtin_erwin_levi',
    assignments:{erwin:f.companion('erwin'),levi:f.companion('levi')}});
  assert.throws(()=>f.runner.enqueue(f.chat.id,{text:'坏座位',clientId:'bad-seat',collab:{mountId:'cm_missing'}}),error=>error.status===404);
  const otherChat=f.store.newChat({workspace:f.chat.workspace});
  assert.throws(()=>f.runner.enqueue(otherChat.id,{text:'别人的座位',clientId:'bad-chat',collab:{mountId:mounted.id}}),error=>error.status===404);
  const started=await f.route('POST','/chats/'+f.chat.id+'/collab/run',{text:'先做这件事'});
  assert.equal(started.status,202);
  await until(()=>f.workflows.running(mounted.id),'the collaboration to start');
  const queued=f.runner.enqueue(f.chat.id,{text:'等他们做完再做这个',clientId:'wait-1',collab:{mountId:mounted.id}}).queued;
  assert.equal(queued.state,'queued');
  assert.equal(queued.details.collab.mountId,mounted.id);
  assert.equal(queued.details.collab.collabId,'builtin_erwin_levi');
  assert.equal(f.runner.active.has(f.chat.id),false,'queuing never starts a chat run');
  const edited=f.runner.editQueued(f.chat.id,queued.id,{revision:queued.revision,text:'等他们做完，再做这个（改过）'});
  assert.equal(edited.queue[0].content,'等他们做完，再做这个（改过）');
  assert.equal(edited.queue[0].state,'queued');
  assert.equal(f.runner.active.has(f.chat.id),false,'editing a waiting draft never starts a chat run');
  assert.equal(f.workflows.runs.size,1,'the working collaboration is left alone');
  release();
  await f.workflows.runs.get(started.data.run)?.promise;
  await until(()=>f.workflows.runs.size===0&&f.store.queue.list(f.chat.id).length===0,'the queued collaboration to finish');
  const userRows=f.store.messages(f.chat.id).filter(row=>row.role==='user');
  assert.deepEqual(userRows.map(row=>row.content),['先做这件事','等他们做完，再做这个（改过）']);
  assert.equal(userRows[1].details.queuedMessage.id,queued.id);
  assert.equal(userRows[1].details.dispatch.collabMountId,mounted.id);
  const cards=f.store.messages(f.chat.id).map(row=>row.details?.workflowRun).filter(run=>run?.kind==='collab');
  assert.equal(cards.length,2);
  assert.deepEqual(cards.map(run=>run.status),['done','done']);
  assert.equal(f.store.messages(f.chat.id).filter(row=>row.role==='assistant'&&!row.details?.workflowRun).length,0);
});

test('stopping a collaboration holds its queued drafts instead of starting them',async t=>{
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,async({emit})=>{
    await waiting;
    reply(emit,'已完成');
  });
  const mounted=await f.request('PUT','/chats/'+f.chat.id+'/collab',{collabId:'builtin_erwin_levi',
    assignments:{erwin:f.companion('erwin'),levi:f.companion('levi')}});
  const started=await f.route('POST','/chats/'+f.chat.id+'/collab/run',{text:'第一件事'});
  const queued=f.runner.enqueue(f.chat.id,{text:'不要再自动开始',clientId:'wait-2',collab:{mountId:mounted.id}}).queued;
  f.workflows.stopRun(started.data.run);
  release();
  await f.workflows.runs.get(started.data.run)?.promise;
  await new Promise(r=>setTimeout(r,30));
  assert.equal(f.store.queue.get(f.chat.id,queued.id).state,'held');
  const paused=f.store.queue.snapshot(f.chat.id);
  assert.equal(paused.queuePauseReason,'当前任务已停止');
  assert.equal(paused.queue[0].details.error,undefined);
  assert.equal(f.workflows.runs.size,0);
  assert.equal(f.store.messages(f.chat.id).filter(row=>row.role==='user').length,1);
  const held=f.store.queue.get(f.chat.id,queued.id);
  await f.runner.dispatchQueue(f.chat.id,queued.id,held.revision).catch(()=>{});
  await until(()=>f.workflows.runs.size===0,'the manually confirmed collaboration to finish');
  assert.equal(f.store.queue.list(f.chat.id).length,0);
  assert.equal(f.store.messages(f.chat.id).filter(row=>row.role==='user').length,2);
});

test('the collaboration card fails if the leader responds without collecting a Starport delegation',async t=>{
  const f=fixture(t,async({emit,contextTools})=>{
    assert.ok(contextTools.definitions.some(tool=>tool.name==='starport_companion_call'));
    reply(emit,'任务完成');
  });
  await f.request('PUT','/chats/'+f.chat.id+'/collab',{collabId:'builtin_erwin_levi',
    assignments:{erwin:f.companion('erwin'),levi:f.companion('levi')}});
  const started=await f.route('POST','/chats/'+f.chat.id+'/collab/run',{text:'Work together'});
  const {card}=await f.finish(started);
  assert.equal(card.status,'failed');
  assert.match(card.notes.join('\n'),/未通过星港调用工具取得任何伙伴/);
});

function expectFailedCall(result,consecutiveFailures,remainingRetries,{exhausted=false,budgetExhausted=false}={}){
  assert.equal(result.status,'failed',JSON.stringify(result));
  assert.ok(result.error);
  assert.equal(result.consecutiveFailures,consecutiveFailures);
  assert.equal(result.maxConsecutiveFailures,3);
  assert.equal(result.remainingRetries,remainingRetries);
  assert.equal(result.exhausted,exhausted);
  assert.equal(result.budgetExhausted,budgetExhausted);
  return result.notice;
}

test('collaboration retries count terminal failures once and reset on success',{timeout:10000},async t=>{
  const release=Promise.withResolvers();
  const f=fixture(t,async({goalObjective,contextTools,emit,prompt,signal})=>{
    if(!goalObjective.includes('位置是「艾尔文')){
      if(goalObjective.includes('伙伴成功')){
        await Promise.race([release.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);
        return reply(emit,'伙伴结果');
      }
      if(goalObjective.includes('空输出'))return;
      throw Error('测试调用失败');
    }
    assert.match(goalObjective,/当前可委派的席位[\s\S]*连续失败 3 次/);
    assert.match(prompt,/星港伙伴调用（协作委派）/);
    assert.match(contextTools.definitions.find(tool=>tool.name==='starport_companion_call').description,/3 consecutive failures/);
    const first=await delegate(contextTools,'levi','第一次失败');
    assert.match(expectFailedCall(first,1,2),/1\/3.*不要一次失败就放弃.*还可重试 2 次/);
    assert.deepEqual(await collect(contextTools,first.callId),first);
    const pending=await call(contextTools,'levi','空输出');
    const success=await call(contextTools,'levi','伙伴成功');
    const second=await collect(contextTools,pending.callId);
    assert.match(expectFailedCall(second,2,1),/2\/3.*还可重试 1 次/);
    release.resolve();
    expectDone(await collect(contextTools,success.callId));
    assert.match(expectFailedCall(await collect(contextTools,second.callId),0,3),/成功调用.*清零/);
    assert.match(expectFailedCall(await delegate(contextTools,'levi','成功后再失败'),1,2),/1\/3/);
    reply(emit,'指挥席汇总');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const started=await f.run('验证失败计数');
  const root=f.workflows.runs.get(started.data.run);
  const {card}=await f.finish(started);
  assert.equal(card.status,'done',JSON.stringify(card));
  assert.match(card.notes.join('\n'),/伙伴「worker」失败后未重试满 3 次/);
  assert.deepEqual(root.collab.companionHealth.get('levi'),{
    id:'worker',roleId:'levi',name:'worker',consecutiveFailures:1,failures:3,successes:1,disabled:false,lastError:'测试调用失败'
  });
});

test('ordinary room waits keep the original failure response shape',async t=>{
  const f=fixture(t,async()=>{throw Error('普通调用失败');});
  const worker=f.companion('worker');
  f.workflows.addMember(f.room.id,worker);
  const session=f.workflows.callSession(f.workflows.callGrant(f.chat,{requestText:'请调用伙伴'}));
  assert.equal(session.collab,false);
  const {callId}=await session.start({companion:worker,task:'验证普通调用'});
  assert.deepEqual(await session.wait({callId}),{callId,companion:'worker',status:'failed',error:'普通调用失败'});
});

test('current-turn consent gates model architecture calls and listed seats are enforced at launch',async t=>{
  const id='builtin_erwin_levi';
  const list='starport_collaboration_list',run='starport_collaboration_run';
  let architectures,answer,workerLaunches=0,rootLaunches=0;
  const f=fixture(t,async({unattended,goalObjective,contextTools,emit})=>{
    const names=contextTools?.definitions.map(tool=>tool.name)||[];
    if(unattended){
      assert.ok(!names.includes(run));
      if(goalObjective.includes('位置是「艾尔文')){
        rootLaunches++;
        const result=await delegate(contextTools,'levi','请核对结果');
        expectDone(result);
        return reply(emit,'团队汇总：'+result.output);
      }
      workerLaunches++;
      return reply(emit,'席位交付');
    }
    if(!names.includes(run)){
      await assert.rejects(contextTools.call(run,{collabId:id,task:'不应启动'}),/参数无效/);
      return reply(emit,'独立完成');
    }
    architectures=(await contextTools.call(list,{})).architectures;
    if(!architectures.some(item=>item.id===id)){
      await assert.rejects(contextTools.call(run,{collabId:id,task:'尝试被禁用席位'}),/无法用于伙伴发起的协作/);
      return reply(emit,'席位受限');
    }
    const started=await contextTools.call(run,{collabId:id,task:'运行协作架构'});
    answer=await collect(contextTools,started.callId);
    expectDone(answer);
    reply(emit,answer.output);
  });
  const lead=f.companion('lead'),worker=f.companion('worker');
  await f.mount(id,{erwin:lead,levi:worker});
  const allow=person=>f.workflows.companion(person).gears.map(gear=>gear.id);
  const ask=async text=>{
    const turn=await f.runner.start(f.chat.id,text);
    await turn.done;
    const response=f.store.messageById(f.chat.id,turn.assistant.id);
    assert.equal(response.status,'complete',response.details.error);
    return response.details.finalAnswer||response.content;
  };
  f.workflows.saveSettings({companionCallAllowlist:{[lead]:allow(lead)}});
  assert.equal(await ask('请解释星港怎么调用协作架构'),'独立完成');
  assert.equal(await ask('请调用协作架构一起完成'),'席位受限');
  assert.deepEqual(architectures,[]);
  assert.equal(rootLaunches,0);
  f.workflows.saveSettings({companionCallAllowlist:{[lead]:allow(lead),[worker]:allow(worker)}});
  assert.equal(await ask('请调用协作架构一起完成'),'团队汇总：席位交付');
  assert.equal(answer.collabId,id);
  assert.equal(workerLaunches,1);
  assert.equal(architectures[0].seats[1].gearId,allow(worker)[0]);
  assert.equal(f.store.messages(f.chat.id).filter(row=>row.role==='user').length,3);
  assert.equal(await ask('现在总结这次任务'),'独立完成');
  f.workflows.saveSettings({companionCallMode:'auto'});
  assert.equal(await ask('现在给出结果'),'团队汇总：席位交付');
  f.workflows.saveSettings({companionCallMode:'architecture',companionCallAllowlist:{}});
  assert.equal(await ask('请调用协作架构一起完成'),'独立完成');
  assert.equal((await f.finish(await f.run('手动启动'))).card.status,'done');
  assert.equal(workerLaunches,3);
});

test('a third failure opens the circuit before the budget check and allows leader fallback',async t=>{
  const f=fixture(t,async({goalObjective,contextTools,emit})=>{
    if(!goalObjective.includes('位置是「艾尔文'))throw Error('伙伴不可用');
    expectFailedCall(await delegate(contextTools,'levi','初次委派'),1,2);
    expectFailedCall(await delegate(contextTools,'levi','调整后重试'),2,1);
    assert.match(expectFailedCall(await delegate(contextTools,'levi','最后一次重试'),3,0,{exhausted:true,budgetExhausted:true}),
      /3\/3.*不再尝试调用.*改派.*兜底/);
    await assert.rejects(call(contextTools,'levi','第 4 次'),error=>error.status===409&&/连续失败 3 次.*自行兜底/.test(error.message));
    reply(emit,'指挥席接手完成');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')},{overrides:{maxCalls:3}});
  for(let round=0;round<2;round++){
    const started=await f.run('验证每轮独立熔断');
    const root=f.workflows.runs.get(started.data.run);
    const {card}=await f.finish(started);
    assert.equal(card.status,'done',JSON.stringify(card));
    assert.match(card.notes.join('\n'),/伙伴「worker」连续失败 3 次.*指挥席兜底完成/);
    assert.equal(root.collab.callCount,3);
    assert.equal(callSteps(f,root.id,'levi').length,3);
  }
});

test('one or two failures with calls left cannot justify leader fallback without a collected result',async t=>{
  for(const failures of [1,2]){
    await t.test(`leader stops after ${failures} failure(s)`,async t=>{
      const f=fixture(t,async({goalObjective,contextTools,emit})=>{
        if(!goalObjective.includes('位置是「艾尔文'))throw Error('伙伴失败');
        for(let i=1;i<=failures;i++)expectFailedCall(await delegate(contextTools,'levi',`委派 ${i}`),i,3-i);
        reply(emit,'指挥席提前接手');
      });
      await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
      const {card}=await f.finish(await f.run('验证提前结束'));
      assert.equal(card.status,'failed');
      assert.equal(card.steps[0].status,'done',JSON.stringify(card));
      assert.match(card.notes.join('\n'),/未通过星港调用工具取得任何伙伴.*伙伴「worker」未重试满 3 次/);
    });
  }
});

test('an exhausted shared call budget allows fallback before the companion circuit opens',async t=>{
  const f=fixture(t,async({goalObjective,contextTools,emit})=>{
    if(!goalObjective.includes('位置是「艾尔文'))throw Error('伙伴失败');
    expectFailedCall(await delegate(contextTools,'levi','首次委派'),1,1);
    assert.match(expectFailedCall(await delegate(contextTools,'levi','仅剩一次'),2,0,{budgetExhausted:true}),
      /2\/3.*总调用上限（2 次）.*无法继续重试.*自行兜底/);
    await assert.rejects(call(contextTools,'levi','额度已用尽'),/最多调用 2 次/);
    reply(emit,'用完调用额度后接手');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')},{overrides:{maxCalls:2}});
  const {card}=await f.finish(await f.run('验证总调用上限'));
  assert.equal(card.status,'done',JSON.stringify(card));
  assert.match(card.notes.join('\n'),/调用上限（2 次）.*指挥席兜底完成/);
});

test('a manual stop preserves the failure streak across waits and retries', {timeout:10000},async t=>{
  const entered=Promise.withResolvers();
  const f=fixture(t,async({goalObjective,contextTools,emit,signal})=>{
    if(!goalObjective.includes('位置是「艾尔文')){
      if(goalObjective.includes('等待手动停止')){
        entered.resolve();
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      }
      throw Error('测试调用中断');
    }
    const first=await delegate(contextTools,'levi','初次失败');
    expectFailedCall(first,1,2);
    const stopped=await call(contextTools,'levi','等待手动停止');
    await entered.promise;
    f.workflows.stopRun(stopped.callId);
    const result=await collect(contextTools,stopped.callId);
    assert.equal(result.status,'stopped');
    assert.equal(Object.hasOwn(result,'remainingRetries'),false);
    assert.deepEqual(await collect(contextTools,first.callId),first);
    expectFailedCall(await delegate(contextTools,'levi','停止后再失败'),2,1);
    reply(emit,'指挥席结束');
  });
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const started=await f.run('验证手动停止');
  const root=f.workflows.runs.get(started.data.run);
  const {card}=await f.finish(started);
  assert.equal(card.status,'failed');
  assert.equal(card.steps[0].status,'done',JSON.stringify(card));
  assert.equal(root.collab.companionHealth.get('levi').failures,2);
});

test('each seat of a shared companion has an independent circuit', {timeout:10000},async t=>{
  const release=Promise.withResolvers();
  const f=fixture(t,async({goalObjective,contextTools,emit,signal})=>{
    if(!goalObjective.includes('位置是「总指挥」')){
      if(goalObjective.includes('已有在途调用')){
        await Promise.race([release.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);
        return reply(emit,'在途调用结果');
      }
      if(goalObjective.includes('改派健康伙伴'))return reply(emit,'另一个伙伴结果');
      throw Error('同一伙伴调用失败');
    }
    try{
      const inFlight=await call(contextTools,'builder','已有在途调用');
      expectFailedCall(await delegate(contextTools,'scout','跨席位失败一'),1,2);
      expectFailedCall(await delegate(contextTools,'builder','另一席位首次失败'),1,2);
      expectFailedCall(await delegate(contextTools,'scout','原席位第二次失败'),2,1);
      const failed=await delegate(contextTools,'scout','原席位第三次失败');
      expectFailedCall(failed,3,0,{exhausted:true});
      release.resolve();
      assert.deepEqual(await collect(contextTools,inFlight.callId),{
        callId:inFlight.callId,companion:'shared',roleId:'builder',gearName:'默认档',status:'done',output:'在途调用结果'
      });
      assert.deepEqual(await collect(contextTools,failed.callId),failed);
      await assert.rejects(call(contextTools,'scout','已被熔断'),error=>error.status===409&&/连续失败 3 次/.test(error.message));
      expectDone(await delegate(contextTools,'builder','改派健康伙伴'));
      expectDone(await delegate(contextTools,'inspector','改派健康伙伴'));
    }finally{release.resolve();}
    reply(emit,'指挥席汇总');
  });
  const shared=f.companion('shared');
  await f.mount('builtin_all_hands',{commander:f.companion('lead'),builder:shared,scout:shared,inspector:f.companion('healthy')},
    {overrides:{maxParallel:2}});
  const started=await f.run('验证跨席位熔断');
  const root=f.workflows.runs.get(started.data.run);
  const {card}=await f.finish(started);
  assert.equal(card.status,'done',JSON.stringify(card));
  assert.match(card.notes.join('\n'),/伙伴「shared」连续失败 3 次，已停止继续调用/);
  assert.equal(root.collab.callCount,7);
  assert.deepEqual(root.collab.companionHealth.get('scout'),{
    id:shared,roleId:'scout',name:'shared',consecutiveFailures:3,failures:3,successes:0,disabled:true,lastError:'同一伙伴调用失败'
  });
  assert.equal(root.collab.companionHealth.get('builder').consecutiveFailures,0);
  assert.equal(root.collab.companionHealth.get('inspector').consecutiveFailures,0);
  assert.deepEqual(callSteps(f,root.id,'builder').map(step=>step.status),['done','failed','done']);
  assert.equal(callSteps(f,root.id,'scout').length,3);
});

test('running Erwin & Levi can queue a Claude chat followed by All hands and execute all three in FIFO order', {timeout:10000},async t=>{
  const workspace=mkdtempSync(join(tmpdir(),'starport-mixed-queue-'));
  const releaseFirst=Promise.withResolvers();
  const timeline=[];
  const store=new Store(':memory:');
  const modelCatalog={
    claude:{source:'cli',models:[{id:'claude-opus-4-6',label:'Opus 4.6',effort:{choices:[{value:'high',label:'高'}]}}]}
  };
  const customRegistry={...registry,models:async id=>modelCatalog[id]||{source:'cli',models:[]}};
  const broadcastEvents=[];
  const impl=provider=>async({emit,prompt,options,contextTools})=>{
    const isErwin=prompt.includes('协作「艾尔文和里维」')&&prompt.includes('位置是「艾尔文');
    const isAllHands=prompt.includes('协作「军师点头再动手」')&&prompt.includes('位置是「总指挥」');
    const isClaudeChat=provider==='claude'&&!prompt.includes('## 协作「');
    timeline.push({provider,model:options.model||'',effort:options.effort||'',kind:isErwin?'erwin':isAllHands?'all-hands':isClaudeChat?'claude-chat':'worker',prompt});
    if(isErwin){
      await releaseFirst.promise;
      expectDone(await delegate(contextTools,'levi','完成第一步'));
      return reply(emit,'艾尔文已验收第一步');
    }
    if(isAllHands){
      expectDone(await delegate(contextTools,'builder','执行第三步'));
      return reply(emit,'总指挥已完成伙计们出动');
    }
    if(isClaudeChat)return reply(emit,'Claude 已独立回复第二步');
    return reply(emit,'执行位已完成');
  };
  const runner=new Runner(store,customRegistry,(event,data)=>broadcastEvents.push([event,data]),{codex:impl('codex'),claude:impl('claude')});
  const attachments=new Attachments(store,workspace);runner.attachments=attachments;
  const workflows=new Workflows({store,runner,broadcast:(event,data)=>broadcastEvents.push([event,data]),dataDir:workspace,registry:customRegistry});
  t.after(async()=>{releaseFirst.resolve();await workflows.close();await runner.close();store.close();rmSync(workspace,{recursive:true,force:true});});

  const room=store.group('队列切换测试'),chat=store.newChat({group_id:room.id,provider:'codex',workspace,options:{codex:{model:'test-model'}}});
  const erwin=workflows.createCompanion({name:'Gemini',provider:'codex',model:'test-model'},{id:'c_erwin'}).id;
  const levi=workflows.createCompanion({name:'ChatGPT',provider:'codex',model:'test-model'},{id:'c_levi'}).id;
  const claudeGear={id:'opus-high',name:'Opus 高',provider:'claude',model:'claude-opus-4-6',effort:'high'};
  const claude=workflows.createCompanion({name:'Claude',provider:'claude',gears:[claudeGear]},{id:'c_claude'}).id;
  const route=(method,path,data)=>workflows.handle(method,`/api${path}`,async()=>data);
  const erwinMount=(await route('POST',`/chats/${chat.id}/collabs`,{collabId:'builtin_erwin_levi',assignments:{erwin,levi}})).data;
  const allHandsMount=(await route('POST',`/chats/${chat.id}/collabs`,{collabId:'builtin_all_hands',assignments:{commander:erwin,builder:levi}})).data;

  const started=await route('POST',`/collab-mounts/${erwinMount.id}/run`,{text:'第一步：艾尔文和里维先干'});
  assert.equal(started.status,202);
  await until(()=>workflows.running(erwinMount.id),'Erwin & Levi to start');

  // While Erwin & Levi is running, queue a Claude chat AND then an All hands task!
  const qClaude=runner.enqueue(chat.id,{
    text:'第二步：和 Claude 聊一下',
    clientId:'mix-1',
    provider:'claude',
    options:{model:'claude-opus-4-6',effort:'high'},
    companion:{id:claude,name:'Claude'}
  }).queued;
  const qAllHands=runner.enqueue(chat.id,{
    text:'第三步：伙计们出动落地',
    clientId:'mix-2',
    collab:{mountId:allHandsMount.id}
  }).queued;
  assert.equal(qClaude.provider,'claude');
  assert.equal(qClaude.details.companion.gearId,claudeGear.id);
  assert.equal(qClaude.details.options.model,'claude-opus-4-6');
  assert.equal(qAllHands.details.collab.mountId,allHandsMount.id);
  assert.equal(runner.active.has(chat.id),false,'Claude chat stays queued while Erwin & Levi runs');
  assert.equal(workflows.running(allHandsMount.id),null,'All hands stays queued while Erwin & Levi runs');

  releaseFirst.resolve();
  await until(()=>workflows.runs.size===0&&!runner.active.has(chat.id)&&store.queue.list(chat.id).length===0,'all three mixed queue tasks to finish');

  const majorKinds=timeline.filter(step=>step.kind!=='worker').map(step=>step.kind);
  assert.deepEqual(majorKinds,['erwin','claude-chat','all-hands']);
  const claudeStep=timeline.find(step=>step.kind==='claude-chat');
  assert.equal(claudeStep.model,'claude-opus-4-6');
  assert.equal(claudeStep.effort,'high');
  assert.match(claudeStep.prompt,/艾尔文已验收第一步/,'Claude receives Erwin & Levi output in shared history');
  const allHandsStep=timeline.find(step=>step.kind==='all-hands');
  assert.match(allHandsStep.prompt,/Claude 已独立回复第二步/,'All hands sees Claude chat output in shared history');
  assert.equal(store.chat(chat.id).provider,'claude');
  assert.equal(store.setting('world.chatCompanions')[chat.id],claude);
});

test('chat run can queue collaboration and workflow tasks, switch targets via edit, reject steer, and broadcast hold on stop', {timeout:10000},async t=>{
  const workspace=mkdtempSync(join(tmpdir(),'starport-wf-queue-'));
  const releaseChat=Promise.withResolvers();
  const events=[];
  const store=new Store(':memory:');
  const ran=[];
  const impl=async({emit,setControl,prompt,contextTools})=>{
    setControl({inputMode:'steer',steer:async()=>({delivery:'accepted'}),stop:releaseChat.resolve});
    if(prompt.includes('## 协作「艾尔文和里维」')&&prompt.includes('位置是「艾尔文')){
      ran.push('collab');
      expectDone(await delegate(contextTools,'levi','执行'));
      return reply(emit,'协作完成');
    }
    if(prompt.includes('## 工作流「回归流」')){
      ran.push('workflow');
      return reply(emit,'工作流完成');
    }
    if(!prompt.includes('## 协作「')&&!prompt.includes('## 工作流「')&&prompt.includes('先跑一段普通对话')){
      ran.push('chat');
      await releaseChat.promise;
      return reply(emit,'普通对话完成');
    }
    return reply(emit,'子步骤完成');
  };
  const runner=new Runner(store,registry,(event,data)=>events.push([event,data]),{codex:impl});
  const attachments=new Attachments(store,workspace);runner.attachments=attachments;
  const workflows=new Workflows({store,runner,broadcast:(event,data)=>events.push([event,data]),dataDir:workspace,registry});
  t.after(async()=>{releaseChat.resolve();await workflows.close();await runner.close();store.close();rmSync(workspace,{recursive:true,force:true});});

  const room=store.group('混合队列'),chat=store.newChat({group_id:room.id,provider:'codex',workspace,options:{codex:{model:'test-model'}}});
  const erwin=workflows.createCompanion({name:'Erwin',provider:'codex',model:'test-model'},{id:'c_e'}).id;
  const levi=workflows.createCompanion({name:'Levi',provider:'codex',model:'test-model'},{id:'c_l'}).id;
  const wf=workflows.createWorkflow({name:'回归流',stages:[{name:'检查',positions:[{id:'p1',name:'检查员',task:'核对'}]}]});
  const wfMount=workflows.createMount(chat.id,{workflowId:wf.id,assignments:{p1:levi}});
  const erwinMount=workflows.saveCollabMount(chat.id,{collabId:'builtin_erwin_levi',assignments:{erwin,levi}});

  const initial=await runner.start(chat.id,'先跑一段普通对话');
  await until(()=>runner.state(chat.id)?.inputReady,'chat run steer ready');

  // Enqueue collab without runId (race-safe) and workflow with runId while chat run is active.
  const q1=runner.enqueue(chat.id,{text:'协作任务',clientId:'c-1',collab:{mountId:erwinMount.id}}).queued;
  const q2=runner.enqueue(chat.id,{text:'工作流任务',clientId:'w-1',runId:initial.id,workflow:{mountId:wfMount.id}}).queued;
  await assert.rejects(()=>runner.steerQueued(chat.id,q1.id,{revision:q1.revision,runId:initial.id}),/协作架构或工作流/);
  await assert.rejects(()=>runner.steerQueued(chat.id,q2.id,{revision:q2.revision,runId:initial.id}),/协作架构或工作流/);

  // Edit q2 from workflow -> chat -> back to workflow.
  let snap=runner.editQueued(chat.id,q2.id,{revision:q2.revision,text:'暂改普通对话',target:{mode:'chat',provider:'codex'}});
  assert.equal(snap.queue[1].details.workflow,undefined);
  snap=runner.editQueued(chat.id,q2.id,{revision:snap.queue[1].revision,text:'改回工作流任务',target:{mode:'workflow',workflow:{mountId:wfMount.id}}});
  assert.equal(snap.queue[1].details.workflow.mountId,wfMount.id);

  releaseChat.resolve();
  await until(()=>ran.length===3&&workflows.runs.size===0&&!runner.active.has(chat.id)&&store.queue.list(chat.id).length===0,'chat + collab + workflow queue drain');
  assert.deepEqual(ran,['chat','collab','workflow']);

  // Verify stopping a running collaboration holds remaining queued items and broadcasts a message packet.
  const blockCollab=Promise.withResolvers();
  runner.implementations.codex=async({emit})=>{await blockCollab.promise;return reply(emit,'done');};
  const second=await workflows.runCollab(chat.id,{text:'停止测试',mountId:erwinMount.id});
  const heldTarget=runner.enqueue(chat.id,{text:'应被暂停',clientId:'hold-1',provider:'codex'}).queued;
  const before=events.length;
  workflows.stopRun(second.run);
  assert.equal(store.queue.get(chat.id,heldTarget.id).state,'held');
  assert.ok(events.slice(before).some(([type,data])=>type==='message'&&data.chatId===chat.id&&data.queue?.[0]?.state==='held'),'stopRun broadcasts held queue snapshot immediately');
  blockCollab.resolve();
  await workflows.runs.get(second.run)?.promise;
});

test('nested calls close their descendants synchronously and a single stop spares siblings and the chat queue',
  {timeout:10000},async t=>{
  for(const mode of ['close','single','root'])await t.test(mode,async t=>{
    const deepStarted=Promise.withResolvers(),siblingStarted=Promise.withResolvers(),releaseSibling=Promise.withResolvers();
    const tree=new Map(),aborted=new Set();
    const waitForAbort=(signal,name)=>new Promise(resolve=>{
      const stop=()=>{aborted.add(name);resolve();};
      if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
    });
    const f=fixture(t,async({goalObjective,contextTools,emit,signal})=>{
      const at=name=>goalObjective.includes(`位置是「${name}」`);
      async function assign(name){
        const pending=await call(contextTools,name,'处理 '+name);
        tree.set(name,pending.callId);
        return pending.callId;
      }
      if(at('lead')){
        const sibling=await assign('sibling');
        const middle=await assign('middle');
        await Promise.all([deepStarted.promise,siblingStarted.promise]);
        if(mode!=='close'){
          const root=[...f.workflows.runs.values()].find(run=>run.collab);
          f.workflows.stopRun(mode==='single'?middle:root.id,'用户停止测试');
          if(mode==='root')return;
        }
        const result=await collect(contextTools,middle);
        assert.equal(result.status,mode==='single'?'stopped':'done');
        assert.equal(f.workflows.runs.size,1);
        assert.equal(f.workflows.collabCalls.has(sibling),true);
        releaseSibling.resolve();
        expectDone(await collect(contextTools,sibling));
        return reply(emit,'根结论');
      }
      if(at('middle')){
        await assign('tail');
        await deepStarted.promise;
        if(mode==='close'){
          contextTools.close();
          await assert.rejects(call(contextTools,'tail','关门后的派发'),error=>error.status===409);
          return reply(emit,'中层完成');
        }
        await waitForAbort(signal,'middle');
      }else if(at('tail')){
        await assign('deep');
        await waitForAbort(signal,'tail');
      }else if(at('deep')){
        deepStarted.resolve();
        await waitForAbort(signal,'deep');
      }else{
        siblingStarted.resolve();
        await Promise.race([releaseSibling.promise,waitForAbort(signal,'sibling')]);
        if(!signal.aborted)reply(emit,'兄弟调用完成');
      }
    });
    const names=['lead','middle','tail','deep','sibling'];
    const template=await f.request('POST','/collaborations',{name:'三层委派',engine:'orchestrate',
      roles:names.map(name=>role(name,name==='lead'?'lead':'worker')),
      links:[['lead','middle'],['lead','sibling'],['middle','tail'],['tail','deep']].map(([from,to])=>({from,to,action:'delegate'})),
      policy:{maxCalls:8,maxDepth:3,maxParallel:4}});
    await f.mount(template.id,Object.fromEntries(names.map(name=>[name,f.companion(name)])));
    const notices=[];
    f.workflows.onFinished=notice=>notices.push(notice);
    const holds=[];
    const hold=f.store.queue.hold.bind(f.store.queue);
    f.store.queue.hold=(id,note)=>{holds.push(id);return hold(id,note);};
    const started=await f.run('验证子树生命周期');
    const {card,message}=await f.finish(started);
    assert.equal(card.status,mode==='root'?'stopped':'done',JSON.stringify(card));
    assert.deepEqual([...aborted].filter(name=>name!=='middle').sort(),mode==='root'?['deep','sibling','tail']:['deep','tail']);
    assert.deepEqual(holds.filter(id=>id===f.chat.id),mode==='root'?[f.chat.id]:[]);
    assert.equal(f.workflows.collabCalls.size,0);
    const leaf=card.steps.find(step=>step.callId===tree.get('deep'));
    assert.equal(leaf.parentCallId,tree.get('tail'));
    assert.equal(leaf.status,'stopped');
    if(mode==='single')assert.deepEqual(leaf.notes,['用户停止测试']);
    if(mode!=='root')assert.equal(notices[0].text,'根结论');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.store.messageById(f.chat.id,message.id).details.liveRevision,message.details.liveRevision);
  });
});

test('idle and deadline aborts count as call failures while retaining partial progress', {timeout:10000},async t=>{
  let timed=0;
  const f=fixture(t,async({goalObjective,contextTools,signal,emit})=>{
    if(!goalObjective.includes('位置是「艾尔文')){
      emit({type:'replace',text:'已有部分进度'});
      if(!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return;
    }
    const idle=await delegate(contextTools,'levi','空闲停止');
    assert.match(idle.error,/没有任何活动/);
    expectFailedCall(idle,1,2);
    const timeout=await delegate(contextTools,'levi','时限停止');
    assert.match(timeout.error,/时限/);
    expectFailedCall(timeout,2,1);
    reply(emit,'主指挥草稿');
  });
  f.workflows.stepMinutes=()=>1;
  f.workflows.clockFactory=({idleStopMinutes})=>{
    const clock=new CompanionClock({idleStopMinutes,minutes:idleStopMinutes&&++timed===2?1:0});
    if(idleStopMinutes){
      const poll=clock.poll.bind(clock);
      clock.poll=(now,last)=>poll(now+60*60000,last);
    }
    return clock;
  };
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const {card,message}=await f.finish(await f.run('验证超时和进度'));
  assert.equal(card.status,'failed',JSON.stringify(card));
  assert.deepEqual(card.steps.slice(1).map(step=>[step.status,step.checkpoint.reason]),[['failed','idle-stop'],['failed','deadline']]);
  const history=historyMessage(message).content;
  assert.match(history,/已有部分进度/);
  assert.match(history,/执行错误：.*没有任何活动/);
  assert.match(history,/未通过星港调用工具取得/);
});

test('recover settles successful steps once per partner and work ID',async t=>{
  const f=fixture(t);
  const worker=f.companion('worker'),lead=f.companion('lead');
  const intimacy=f.store.intimacy=f.workflows.intimacy=new Intimacy({store:f.store});
  const step=(companionId,status)=>({companionId,status,output:'持久化进度'});
  const message=f.store.message(f.chat.id,'assistant',null,'','running',{workflowRun:{
    id:'crashed',kind:'collab',title:'待恢复',status:'running',notes:[],
    steps:[step(lead,'running'),step(worker,'done'),step(worker,'done'),step(worker,'failed')]
  }});
  const count=()=>f.store.db.prepare("SELECT count(*) AS count FROM companion_bond_events WHERE dedupe_key=?")
    .get('cowork:run:crashed:worker').count;
  assert.equal(count(),0);
  f.workflows.recover();
  const card=f.store.messageById(f.chat.id,message.id).details.workflowRun;
  assert.equal(card.status,'stopped');
  assert.deepEqual(card.steps.map(step=>step.status),['stopped','done','done','failed']);
  assert.deepEqual(card.bondSettlements.map(item=>item.companionId),[worker]);
  f.workflows.recover();
  intimacy.flushPending();
  assert.equal(count(),1);
});

test('references keep the primary conclusion tail and both exports fold attributable legacy calls',async t=>{
  const f=fixture(t);
  const lead={companionId:'lead',companionName:'指挥',status:'done',output:'开头。'+'长'.repeat(60000)+'末尾结论。'};
  const child={callId:'child',companionId:'worker',companionName:'执行',label:'实施',callSeq:2,caller:{name:'指挥'},
    status:'failed',error:'失败原因',output:'部分产出',deskChatId:'worker_desk',deskMessageId:'worker_turn'};
  const card={kind:'collab',collabEngine:'orchestrate',id:'root',title:'协作测试',status:'done',
    notes:['已启用兜底'],steps:[lead,...Array.from({length:16},(_,i)=>({...child,callId:'call_'+i,output:'部分产出'+'X'.repeat(39800)+'全文独有标记'+i}))]};
  const ref=runContext(card).context;
  assert.ok(ref.length<=40000);
  assert.match(ref,/开头。.*末尾结论。$/s);
  assert.match(ref,/第 2 次.*deskChatId=worker_desk.*失败原因.*部分产出/s);
  for(let i=0;i<16;i++)assert.ok(ref.includes(`callId=call_${i} ·`),`call_${i}`);
  assert.match(ref,/deskMessageId=worker_turn/);
  const long={id:'long-root',chat_id:f.chat.id,role:'assistant',status:'complete',details:{workflowRun:card}};
  const compact=historyMessage(long).content;
  const next={id:'next',chat_id:f.chat.id,role:'user',status:'complete',content:'继续'};
  const context=buildContext([long,next],null,180000);
  assert.equal(context.omitted,0);
  assert.ok(compact.length<=60000);
  assert.match(context.text,/starport_history_read.*messageId=long-root/);
  assert.match(context.text,/开头。.*末尾结论。.*继续/s);
  for(let i=0;i<16;i++)assert.ok(context.text.includes(`callId=call_${i} ·`),`call_${i}`);
  assert.match(historyMessage(long,{full:true}).content,/全文独有标记15/);
  assert.match(cardText({...card,steps:[{...child,status:'stopped',error:''}]}),/第 2 次 · 已停止/);
  card.steps=[{...lead,output:'主结论'},child];
  const root=f.store.message(f.chat.id,'assistant',null,'','complete',{workflowRun:card});
  const old=f.store.message(f.chat.id,'assistant',null,'','complete',{workflowRun:{kind:'call',id:'old_call',collabRunId:card.id,
    title:'旧版独立调用',caller:{name:'旧派发人'},notes:['旧卡备注'],status:'failed',steps:[{...child,callId:undefined,callSeq:undefined,
      caller:undefined,output:'旧版部分产出',error:'旧版失败原因'}]}});
  for(const format of [formatChatMarkdown,formatChatHtml]){
    const out=format(f.chat,f.store.messages(f.chat.id));
    for(const value of ['指挥 → 执行','第 2 次','部分产出','失败原因','已启用兜底','旧派发人 → 执行','旧版部分产出','旧版失败原因','旧卡备注'])
      assert.ok(out.includes(value),value);
    assert.ok(!out.includes('旧版独立调用'));
  }
  assert.match(f.workflows.runReference(f.chat.id,root.id).context,/旧卡备注|旧版失败原因/);
  assert.match(f.workflows.runReference(f.chat.id,old.id).context,/旧版独立调用/);
  assert.equal(f.store.messages(f.chat.id).length,2);
  assert.match(historyMessage(root).content,/部分产出.*失败原因.*已启用兜底/s);
  const earlier={...root,created:'2026-01-01T00:00:00Z'};
  const legacy={...old,created:'2026-01-02T00:00:00Z'};
  const later={...next,created:'2026-01-03T00:00:00Z'};
  const raw=[earlier,legacy,later];
  assert.deepEqual(historyRows(raw).map(row=>row.id),[earlier.id,later.id]);
  assert.match(historyRows(raw)[0].content,/旧版部分产出.*旧版失败原因.*旧卡备注/s);
  assert.deepEqual(historyRows(raw,legacy.id).map(row=>row.id),[later.id]);
  assert.deepEqual(historyRows(raw,earlier.id).map(row=>row.id),[legacy.id,later.id]);
  assert.equal(earlier.details.workflowRun.steps.length,2);
});

test('a failed dispatch save rolls back the card, counters and registration before any work',async t=>{
  let executions=0,inject=true;
  const f=fixture(t,async({goalObjective,contextTools,emit})=>{
    if(!goalObjective.includes('位置是「艾尔文')){
      executions++;
      return reply(emit,'伙伴产出');
    }
    const root=[...f.workflows.runs.values()][0];
    await assert.rejects(call(contextTools,'levi','保存将失败'),/派发保存故障/);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(executions,0);
    assert.equal(root.collab.callCount,0);
    assert.equal(root.collab.callSeq.size,0);
    assert.equal(root.collab.children.size,0);
    assert.equal(f.workflows.collabCalls.size,0);
    assert.equal(root.card.details.workflowRun.steps.length,1);
    expectDone(await delegate(contextTools,'levi','保存恢复后再派发'));
    reply(emit,'正式完成');
  });
  const original=f.workflows.stepChanged.bind(f.workflows);
  f.workflows.stepChanged=(run,options)=>{
    original(run,options);
    if(inject&&options?.publish===false){inject=false;throw Error('派发保存故障');}
  };
  const start=f.workflows.startCollabCall.bind(f.workflows);
  f.workflows.startCollabCall=(chat,grant,...args)=>{
    const root=grant.collabRoot,revision=root.card.details.liveRevision;
    try{return start(chat,grant,...args);}
    catch(error){
      const saved=f.store.messageById(root.chatId,root.card.id);
      assert.equal(root.card.details.liveRevision,revision);
      assert.equal(saved.details.liveRevision,revision);
      assert.equal(saved.details.workflowRun.steps.length,1);
      throw error;
    }
  };
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const {card}=await f.finish(await f.run('保存回滚'));
  assert.equal(card.status,'done',JSON.stringify(card));
  assert.equal(executions,1);
  assert.deepEqual(card.steps.slice(1).map(step=>[step.dispatchOrder,step.callSeq]),[[1,1]]);
});

test('a terminal save failure is visible without wait and a late stop preserves a completed call',async t=>{
  let inject=true,handle;
  const f=fixture(t,async({goalObjective,contextTools,emit})=>{
    if(!goalObjective.includes('位置是「艾尔文'))return reply(emit,'已经完成的产出');
    const pending=await call(contextTools,'levi','完成后注入保存故障');
    handle=f.workflows.collabCalls.get(pending.callId);
    await until(()=>!f.workflows.collabCalls.has(pending.callId),'call cleanup with no wait');
    await new Promise(resolve=>setImmediate(resolve));
    reply(emit,'主指挥结束');
  });
  const originalRunStep=f.workflows.runStep.bind(f.workflows);
  f.workflows.runStep=async(run,...args)=>{
    await originalRunStep(run,...args);
    if(run.step?.callId)f.workflows.stopRun(run.id,'并发停止');
  };
  const original=f.workflows.stepChanged.bind(f.workflows);
  f.workflows.stepChanged=(run,options)=>{
    const call=run.card.details.workflowRun.steps.find(step=>step.callId);
    if(inject&&call?.ended&&!f.workflows.collabCalls.has(call.callId)){inject=false;throw Error('收尾写盘故障');}
    return original(run,options);
  };
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const {card}=await f.finish(await f.run('无人 wait'));
  assert.equal(card.status,'failed');
  assert.equal(handle.step.status,'done');
  assert.equal(handle.root.collab.companionHealth.get('levi').successes,1);
  assert.equal(handle.root.collab.children.size,0);
  assert.equal(f.workflows.collabCalls.size,0);
  assert.match(card.notes.join('\n'),/调用结果保存失败：收尾写盘故障/);
});

test('runtime and checkpoint faults stop the active desk and release every handle',{timeout:10000},async t=>{
  for(const mode of ['runtime','runtime-stop-retry','deadline','idle-stop'])await t.test(mode,async t=>{
    const stopped=[],handles=[];
    const runtimeFault=mode.startsWith('runtime'),retryStop=mode==='runtime-stop-retry';
    let sawAbort=false,holdFailed=false,controlStops=0,checkpointWriteFailed=false;
    const f=fixture(t,async({signal,goalObjective,contextTools,emit,setControl})=>{
      if(!goalObjective.includes('位置是「艾尔文')){
        const released=Promise.withResolvers();
        if(mode==='deadline')setControl({stop:()=>{
          if(++controlStops===1)throw Error('停止控制暂时失败');
          released.resolve();
        }});
        const exit=retryStop?AbortSignal.any([signal,AbortSignal.timeout(1500)]):signal;
        if(!exit.aborted)await new Promise(resolve=>exit.addEventListener('abort',resolve,{once:true}));
        sawAbort=signal.aborted;
        if(mode==='deadline')await released.promise;
        return;
      }
      const pending=await call(contextTools,'levi','验证工位回收');
      const result=await collect(contextTools,pending.callId);
      assert.equal(result.status,'failed');
      assert.match(result.error,runtimeFault?/首次运行回调故障/:mode==='deadline'?/时限/:/没有任何活动/);
      if(!runtimeFault){
        assert.match(result.error,/进度保存失败/);
        assert.doesNotMatch(result.error,/已保留/);
      }
      reply(emit,'主指挥结束');
    });
    const exec=f.workflows.execDesk.bind(f.workflows),stop=f.runner.stop.bind(f.runner);
    const hold=f.store.queue.hold.bind(f.store.queue),save=f.store.saveMessage.bind(f.store);
    f.runner.stop=async desk=>{
      stopped.push(desk);
      if(retryStop&&stopped.length===1)throw Error('首次停止请求未发出');
      return stop(desk);
    };
    f.store.queue.hold=(id,note)=>{
      if(!runtimeFault&&!holdFailed&&handles.some(handle=>handle.desk===id)){
        holdFailed=true;
        throw Error('队列挂起写入失败');
      }
      return hold(id,note);
    };
    f.store.saveMessage=row=>{
      if(mode==='deadline'&&!checkpointWriteFailed&&row.details?.checkpoints?.at(-1)?.reason==='deadline'){
        checkpointWriteFailed=true;
        throw Error('检查点写盘故障');
      }
      return save(row);
    };
    f.workflows.execDesk=(run,desk,prompt,options)=>{
      if(!run.step?.callId)return exec(run,desk,prompt,options);
      handles.push({run,desk});
      if(runtimeFault)return exec(run,desk,prompt,{...options,onRuntime(){throw Error('首次运行回调故障');}});
      if(mode==='idle-stop')return exec(run,desk,prompt,{...options,onCheckpoint(){throw Error('检查点回调故障');}});
      return exec(run,desk,prompt,options);
    };
    f.workflows.clockFactory=({idleStopMinutes})=>{
      const clock=new CompanionClock({idleStopMinutes,minutes:idleStopMinutes&&mode==='deadline'?1:0});
      if(idleStopMinutes&&!runtimeFault){
        const poll=clock.poll.bind(clock);
        clock.poll=(time,last)=>poll(time+60*60000,last);
      }
      return clock;
    };
    await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
    const {card}=await f.finish(await f.run('故障注入 '+mode));
    assert.equal(card.steps[0].status,'done',JSON.stringify(card));
    assert.equal(handles.length,1);
    const {run,desk}=handles[0];
    assert.deepEqual(stopped,retryStop||mode==='deadline'?[desk,desk]:[desk]);
    assert.equal(sawAbort,true);
    assert.equal(holdFailed,!runtimeFault);
    assert.equal(checkpointWriteFailed,mode==='deadline');
    if(mode==='deadline')assert.equal(controlStops,2);
    assert.equal(f.runner.active.size,0);
    assert.equal(run.desks.size,0);
    assert.equal(run.root.collab.children.size,0);
    assert.equal(f.workflows.collabCalls.size,0);
    if(!runtimeFault)assert.match(card.steps[1].notes.join('\n'),/停止前的进度保存失败：检查点(?:回调|写盘)故障/);
  });
});

test('council and review notify the actual terminal failure instead of earlier notes',async t=>{
  for(const engine of ['council','review'])await t.test(engine,async t=>{
    let drafts=0;
    const f=fixture(t,async({goalObjective,emit})=>{
      if(engine==='council'){
        if(goalObjective.includes('位置是「观点席 1」'))throw Error('先前观点席失败');
        if(goalObjective.includes('位置是「主持人'))throw Error('主持席汇总失败');
        return reply(emit,'第二观点席已完成');
      }
      if(goalObjective.includes('位置是「产出方」')){
        if(++drafts===2)throw Error('第二轮修订执行失败');
        return reply(emit,'初稿');
      }
      reply(emit,'需补全部分内容\n验收：不通过');
    });
    const notices=[];
    f.workflows.onFinished=notice=>notices.push(notice);
    const roles=engine==='council'?['panel_1','panel_2','host']:['author','reviewer_1'];
    await f.mount('builtin_'+engine,Object.fromEntries(roles.map(id=>[id,f.companion(id)])));
    const {card}=await f.finish(await f.run('终态错误来源'));
    const reason=engine==='council'?'主持席汇总失败':'第二轮修订执行失败';
    assert.equal(card.status,'failed',JSON.stringify(card));
    assert.match(card.notes.join(' '),engine==='council'?/先前观点席失败/:/第 1 轮验收未通过/);
    assert.equal(card.failureReason,reason);
    assert.equal(notices[0]?.text,reason);
  });
});

test('a collaboration retries terminal disk writes before releasing its real queued draft', {timeout:10000}, async t=>{
  const leadReady=Promise.withResolvers(),releaseLead=Promise.withResolvers();
  const notices=[],failures=[];
  let attempts=0,root,followed=false;
  const f=fixture(t,async({goalObjective,contextTools,unattended,emit})=>{
    if(!unattended){followed=true;return reply(emit,'队列已续跑');}
    if(goalObjective.includes('位置是「艾尔文')){
      leadReady.resolve();
      await releaseLead.promise;
      expectDone(await delegate(contextTools,'levi','已完成后注入写盘故障'));
      return reply(emit,'指挥终稿');
    }
    reply(emit,'执行结果');
  });
  f.workflows.onFinished=notice=>notices.push(notice);
  const save=f.workflows.saveCard.bind(f.workflows);
  f.workflows.saveCard=(run,options)=>{
    const result=run.card.details.workflowRun;
    const lead=result.steps[0],completedChild=result.steps.some(step=>step.callId&&step.status==='done');
    if(run===root&&completedChild&&(lead.status==='running'||run.pendingFinish)){
      attempts++;
      if(attempts<=3){
        failures.push(run.pendingFinish?'root':'child');
        throw Error('临时写盘故障');
      }
    }
    return save(run,options);
  };
  await f.mount('builtin_erwin_levi',{erwin:f.companion('lead'),levi:f.companion('worker')});
  const started=await f.run('根终态重试');
  root=f.workflows.runs.get(started.data.run);
  await leadReady.promise;
  f.runner.enqueue(f.chat.id,{text:'等协作落盘再续跑',clientId:'pending-finish'});
  releaseLead.resolve();
  await root.promise;
  assert.deepEqual(failures,['child','child','root']);
  assert.equal(root.pendingFinish,true);
  assert.equal(f.workflows.pendingFinishes.has(root),true);
  assert.equal(f.workflows.runs.get(root.id),root);
  assert.equal(f.store.messageById(f.chat.id,root.card.id).details.workflowRun.status,'running');
  assert.equal(f.store.queue.list(f.chat.id).length,1);
  assert.equal(f.runner.active.has(f.chat.id),false);
  assert.deepEqual(notices,[]);

  await until(()=>followed&&!f.runner.active.has(f.chat.id),'queued draft to finish after retry');
  assert.equal(attempts,4);
  assert.equal(root.pendingFinish,false);
  assert.equal(f.workflows.pendingFinishes.size,0);
  assert.equal(f.workflows.runs.size,0);
  assert.equal(f.store.messageById(f.chat.id,root.card.id).details.workflowRun.status,'done');
  assert.equal(f.store.queue.list(f.chat.id).length,0);
  assert.deepEqual(notices.map(item=>item.text),['指挥终稿']);
});

test('shutdown retries a pending terminal write without changing the result',async t=>{
  const f=fixture(t);
  const root=f.workflows.createRun(f.chat,{kind:'collab',title:'关闭前落盘'});
  const save=f.workflows.saveCard.bind(f.workflows);
  let writes=0;
  f.workflows.saveCard=(run,options)=>{
    if(run===root&&run.pendingFinish&&++writes===1)throw Error('临时写盘故障');
    return save(run,options);
  };
  f.workflows.launch(root,async()=>{});
  await root.promise;
  assert.equal(root.pendingFinish,true);
  await f.workflows.close();
  assert.equal(writes,2);
  assert.equal(f.workflows.pendingFinishes.size,0);
  assert.equal(f.workflows.runs.size,0);
  assert.equal(f.store.messageById(f.chat.id,root.card.id).details.workflowRun.status,'done');
});

test('queued back-to-back collaborations broadcast each consumed user message and updated queue over SSE', {timeout:10000}, async t=>{
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const liveCtx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../public/live.js', import.meta.url), 'utf8'), liveCtx);
  const firstReady = Promise.withResolvers(), releaseFirst = Promise.withResolvers();
  const events = [];
  const workspace = mkdtempSync(join(tmpdir(), 'starport-collab-sse-'));
  const store = new Store(':memory:');
  const broadcast = (type, data) => events.push([type, structuredClone(data)]);
  let runsSeen = 0;
  const impl = async ({ goalObjective, contextTools, emit }) => {
    if (goalObjective.includes('位置是「艾尔文')) {
      const turn = ++runsSeen;
      if (turn === 1) { firstReady.resolve(); await releaseFirst.promise; }
      expectDone(await delegate(contextTools, 'levi', `执行-${turn}`));
      return reply(emit, `完成-${turn}`);
    }
    reply(emit, '子步骤完成');
  };
  const runner = new Runner(store, registry, broadcast, { codex: impl });
  runner.attachments = new Attachments(store, workspace);
  const workflows = new Workflows({ store, runner, dataDir: workspace, registry, broadcast });
  t.after(async () => { releaseFirst.resolve(); await workflows.close(); await runner.close(); store.close(); rmSync(workspace, { recursive: true, force: true }); });
  const room = store.group('协作SSE'), chat = store.newChat({ group_id: room.id, workspace });
  const lead = workflows.createCompanion({ name: 'lead', provider: 'codex',model:'test-model' }, { id: 'lead' }).id;
  const worker = workflows.createCompanion({ name: 'worker', provider: 'codex',model:'test-model' }, { id: 'worker' }).id;
  const mountId = workflows.saveCollabMount(chat.id, { collabId: 'builtin_erwin_levi', assignments: { erwin: lead, levi: worker } }).id;

  await workflows.handle('POST', `/api/chats/${chat.id}/collab/run`, async () => ({ text: '第一条指令', mountId }));
  await firstReady.promise;
  runner.enqueue(chat.id, { text: '第二条指令', clientId: 'q-2', collab: { mountId } });
  runner.enqueue(chat.id, { text: '第三条指令', clientId: 'q-3', collab: { mountId } });
  releaseFirst.resolve();

  await until(() => store.messages(chat.id).length === 6 && workflows.runs.size === 0 && store.queue.list(chat.id).length === 0,
    'all three queued collaborations to finish');

  // Replay ONLY SSE `message` events (as when debounced `refresh()` is invalidated by live pushes).
  const clientState = { chat: { id: chat.id }, messages: [], queue: [], queueVersion: -1, run: null };
  for (const [type, data] of events) {
    if (type === 'message') liveCtx.StarportLive.applyUpdate(clientState, data);
  }
  assert.deepEqual(
    clientState.messages.map(m => [m.role, m.role === 'user' ? m.content : m.details?.workflowRun?.kind]),
    [['user', '第一条指令'], ['assistant', 'collab'], ['user', '第二条指令'], ['assistant', 'collab'], ['user', '第三条指令'], ['assistant', 'collab']],
  );
  assert.equal(clientState.queue.length, 0);
});

test('running and queued Erwin & Levi rounds keep distinct adapters, gears and delegation',async t=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const seen=[];
  const f=fixture(t,async({provider,options,emit,contextTools})=>{
    seen.push([provider,options.model,options.effort||'']);
    if(seen.length===1)await gate;
    if(contextTools?.definitions.some(tool=>tool.name==='starport_companion_call'))
      expectDone(await delegate(contextTools,'levi','实施'));
    reply(emit,'完成');
  });
  const records=f.workflows.collaborationStore;
  const lineup=[
    ['Claude','claude','claude-sonnet-4-6','high'],['Sol','codex','gpt-6.2-sol','high'],
    ['Gemini','antigravity','gemini-3-pro',''],['DeepSeek','deepseek','deepseek-v4-pro','high'],
    ['ThirdLead','codex','third-lead','medium'],['ThirdWorker','codex','third-worker','low']
  ];
  for(const [id,provider,model,effort] of lineup)
    f.workflows.createCompanion({name:id,provider,gearVersion:2,gears:[{id:'main',name:'常用',model,effort,...(provider==='deepseek'?{service:'deepseek-account'}:{})}]},{id});
  const collabId='builtin_erwin_levi';
  const mount=await f.mount(collabId,{erwin:'Claude',levi:'Sol'});
  const initial=await f.run('一次');
  try{
    await until(()=>seen.length===1||!f.workflows.running(mount.id),'first adapter');
    assert.ok(seen.length,JSON.stringify(f.store.messageById(f.chat.id,initial.data.message.id).details.workflowRun));
    const second=records.updateMount(mount.id,{assignments:{erwin:'Gemini',levi:'DeepSeek'},expectedConfig:mount.configVersion});
    assert.throws(()=>records.updateMount(mount.id,{overrides:{maxCalls:2},expectedConfig:mount.configVersion}),e=>e.status===409);
    assert.throws(()=>records.updateMount(mount.id,{active:false}),e=>e.status===409);
    assert.throws(()=>records.deleteMountById(mount.id),e=>e.status===409);
    const request={text:'二次',clientId:'second',collab:{collabId,expectedConfig:second.configVersion}};
    const queued=f.runner.enqueue(f.chat.id,request).queued;
    assert.equal(queued.details.hashVersion,4);
    assert.deepEqual(queued.details.collab.snapshot.assignments,{erwin:'Gemini',levi:'DeepSeek'});
    const third=records.updateMount(mount.id,{assignments:{erwin:'ThirdLead',levi:'ThirdWorker'},expectedConfig:second.configVersion});
    assert.equal(f.runner.enqueue(f.chat.id,{...request,runId:'irrelevant'}).queued.id,queued.id);
    assert.throws(()=>f.runner.enqueue(f.chat.id,{...request,collab:{collabId,expectedConfig:third.configVersion}}),e=>e.status===409);
    await rejects(f.route('POST','/chats/'+f.chat.id+'/collab/run',{text:'stale',collabId,expectedConfig:second.configVersion}),409);
    const edited=f.runner.editQueued(f.chat.id,queued.id,{revision:queued.revision,text:'二次，已编辑',target:{collab:{mountId:mount.id}}}).queue[0];
    assert.deepEqual(edited.details.collab.snapshot,queued.details.collab.snapshot);
    assert.equal(edited.details.inputHash,queued.details.inputHash);
    assert.equal(f.runner.enqueue(f.chat.id,request).queued.content,'二次，已编辑');
    f.runner.enqueue(f.chat.id,{text:'三次',clientId:'third',collab:{mountId:mount.id,expectedConfig:third.configVersion}});
    const live=f.workflows.state().running.find(row=>row.id===initial.data.run);
    assert.deepEqual(live.seats.map(seat=>seat.companionId),['Claude','Sol']);
    assert.equal(live.seatVersion,mount.seatVersion);
  }finally{release();}
  await until(()=>f.workflows.runs.size===0&&f.store.queue.list(f.chat.id).every(row=>row.state==='held'),'three collaborations finish');
  const cards=f.store.messages(f.chat.id).map(row=>row.details?.workflowRun).filter(card=>card?.kind==='collab');
  assert.equal(f.store.queue.list(f.chat.id).length,0,JSON.stringify(cards.map(card=>[card.failureReason,card.steps.map(step=>step.error)])));
  assert.deepEqual(cards.map(card=>card.steps.map(step=>step.companionId)),
    [['Claude','Sol'],['Gemini','DeepSeek'],['ThirdLead','ThirdWorker']]);
  assert.ok(cards.every(card=>card.status==='done'),JSON.stringify(cards.map(card=>card.failureReason)));
  assert.deepEqual(seen,lineup.map(([, ...options])=>options));
  assert.equal(new Set(cards.flatMap(card=>card.steps.map(step=>step.deskChatId))).size,6);
});

test('invalid collaboration snapshots hold with a reason and can use the current seats',async t=>{
  for(const kind of ['partner','gear','tuning','template','mount'])await t.test(kind,async t=>{
    const f=fixture(t), records=f.workflows.collaborationStore;
    const presets=[{id:'first',name:'初档',model:'first-model'},{id:'spare',name:'备用',model:'spare-model'}];
    const first=f.workflows.createCompanion({name:'原伙伴',provider:'codex',gears:presets}).id;
    const next=f.companion('replacement');
    const template=records.create(customReview());
    const mount=await f.mount(template.id,{reviewer:first},{seatGears:{reviewer:{mode:'preset',gearId:'first'}}});
    const input={text:'稍后复核',clientId:'wait',collab:{collabId:template.id}};
    f.runner.dispatching.add(f.chat.id);
    const queued=f.runner.enqueue(f.chat.id,input).queued;
    const follower=f.store.queue.add(f.chat.id,{text:'后续草稿',clientId:'follower'});
    if(kind==='partner')f.workflows.deleteCompanion(first);
    if(kind==='gear')f.workflows.updateCompanion(first,{gears:[presets[1]]});
    if(kind==='tuning')f.workflows.updateCompanion(first,{gears:[{...presets[0],model:'changed-model'},presets[1]]});
    if(kind==='template')records.update(template.id,{roles:[role('reviewer','reviewer',{prompt:'修改规则'})]});
    if(kind==='mount')records.deleteMountById(mount.id);
    const current=await f.mount(template.id,{reviewer:next});
    f.runner.dispatching.delete(f.chat.id);
    await rejects(f.runner.dispatchQueue(f.chat.id),409);
    const held=f.store.queue.get(f.chat.id,queued.id);
    assert.equal(held.state,'held');
    assert.equal(held.details.seatSnapshotInvalid,true,held.details.error);
    assert.match(held.details.error,{partner:/原伙伴.*移除/,gear:/档位.*移除/,tuning:/档位配置.*变更/,template:/模板.*变更/,mount:/挂载.*卸下/}[kind]);
    const snapshot=f.store.queue.snapshot(f.chat.id);
    assert.equal(snapshot.queuePauseReason,'上一条未发送成功');
    assert.equal(snapshot.queue[1].state,'held');
    assert.equal(snapshot.queue[1].details.error,undefined);
    f.store.queue.remove(f.chat.id,follower.id,snapshot.queue[1].revision);
    let editable=held;
    if(kind==='partner'){
      f.runner.dispatching.add(f.chat.id);
      try{
        const resumed=await f.runner.resumeQueue(f.chat.id);
        editable=resumed.queue[0];
        assert.equal(editable.state,'queued');
        assert.equal(editable.details.error,held.details.error);
        assert.equal(editable.details.seatSnapshotInvalid,true);
      }finally{f.runner.dispatching.delete(f.chat.id);}
    }
    const changed=f.runner.refreshQueuedSeats(f.chat.id,editable.id,{revision:editable.revision,expectedConfig:current.configVersion}).queue[0];
    assert.equal(changed.details.seatSnapshotInvalid,undefined);
    assert.equal(changed.details.inputHash,queued.details.inputHash);
    const sent=await f.runner.dispatchQueue(f.chat.id,changed.id,changed.revision);
    assert.equal((await f.finish({data:sent})).card.steps[0].companionId,next);
    assert.equal(f.runner.enqueue(f.chat.id,input).queued.state,'delivered');
  });
});

test('public collaboration routes ignore an injected claimed queue row',async t=>{
  const f=fixture(t);
  const mount=await f.mount('builtin_review',{reviewer_1:f.companion('reviewer')});
  f.runner.dispatching.add(f.chat.id);
  const queued=f.runner.enqueue(f.chat.id,{text:'queued',clientId:'wait',collab:{mountId:mount.id}}).queued;
  const claimed=f.store.queue.change(queued,'dispatching');
  for(const path of ['/chats/'+f.chat.id+'/collab/run','/collab-mounts/'+mount.id+'/run']){
    const result=await f.route('POST',path,{text:'public',queued:claimed});
    assert.equal(result.data.user.content,'public');
    assert.equal(result.data.user.details.queuedMessage,undefined);
    assert.equal(f.store.queue.get(f.chat.id,claimed.id).state,'dispatching');
    await f.finish(result);
  }
});

test('queue edits pin attachments to the original seats and replace snapshots on retargeting',async t=>{
  const f=fixture(t);
  const first=f.companion('first'),second=f.companion('second');
  const pair=await f.mount('builtin_erwin_levi',{erwin:first,levi:second});
  const review=await f.mount('builtin_review',{reviewer_1:second});
  const workflow=f.workflows.createWorkflow({name:'复核',stages:[{name:'执行',positions:[{id:'worker',name:'执行人',task:'复核材料'}]}]});
  const workflowMount=f.workflows.createMount(f.chat.id,{workflowId:workflow.id,assignments:{worker:first}});
  const attachment=await f.attachments.upload({name:'evidence.txt',data:Buffer.from('材料').toString('base64')});
  f.runner.dispatching.add(f.chat.id);
  const queued=f.runner.enqueue(f.chat.id,{text:'附件',clientId:'attach',collab:{mountId:pair.id}}).queued;
  const edit=(row,change)=>f.runner.editQueued(f.chat.id,row.id,{revision:row.revision,...change}).queue[0];
  f.workflows.updateCollabMount(pair.id,{assignments:{levi:first}});
  const attached=edit(queued,{attachments:[attachment.id],target:{collab:{collabId:pair.collabId}}});
  assert.equal(attached.details.attachments[0].id,attachment.id);
  assert.deepEqual(attached.details.collab.snapshot,queued.details.collab.snapshot);
  const retargeted=edit(attached,{target:{collab:{mountId:review.id,expectedConfig:review.configVersion}}});
  assert.deepEqual(retargeted.details.collab.snapshot.assignments,{author:null,reviewer_1:second,reviewer_2:null});
  const chat=edit(retargeted,{target:{mode:'chat',provider:'codex'}});
  assert.equal(chat.details.collab,undefined);
  const back=edit(chat,{target:{collab:{mountId:review.id}}});
  const mounted=edit(back,{target:{workflow:{mountId:workflowMount.id}}});
  assert.equal(mounted.details.collab,undefined);
  assert.equal(mounted.details.workflow.mountId,workflowMount.id);
  assert.equal(mounted.details.inputHash,queued.details.inputHash);
});

test('retrying a repaired snapshot clears the seat error when the mount is paused',async t=>{
  const f=fixture(t);
  const first=f.companion('first');
  const mount=await f.mount('builtin_review',{reviewer_1:first});
  f.runner.dispatching.add(f.chat.id);
  const queued=f.runner.enqueue(f.chat.id,{text:'keep original seats',clientId:'pause',collab:{mountId:mount.id}}).queued;
  f.runner.dispatching.delete(f.chat.id);
  f.workflows.updateCompanion(first,{model:'changed-model'});
  await rejects(f.runner.dispatchQueue(f.chat.id),409);
  assert.equal(f.store.queue.get(f.chat.id,queued.id).details.seatSnapshotInvalid,true);
  f.workflows.updateCompanion(first,{model:'test-model'});
  f.workflows.updateCollabMount(mount.id,{active:false});
  await rejects(f.runner.resumeQueue(f.chat.id),409);
  const held=f.store.queue.get(f.chat.id,queued.id);
  assert.equal(held.state,'held');
  assert.match(held.details.error,/暂停/);
  assert.equal(held.details.seatSnapshotInvalid,undefined);
  f.workflows.updateCollabMount(mount.id,{active:true});
  const sent=await f.runner.dispatchQueue(f.chat.id,held.id,held.revision);
  assert.equal((await f.finish({data:sent})).card.steps[0].companionId,first);
});
