import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/storage.mjs';
import {Runner} from '../src/runner.mjs';
import {Workflows} from '../src/workflows.mjs';
import {Attachments} from '../src/attachments.mjs';
import {GUIDE_TOPICS} from '../src/starport-guide.mjs';
import {CONTEXT_TOOLS,contextToolHost,contextToolInstructions,GUIDE_TOOL} from '../src/context-tools.mjs';

const registry={models:async()=>({source:'cli',models:['claude-sonnet-4-6','gemini-3-pro','deepseek-v4-pro','gpt-6.2-sol','third-lead','third-worker'].map(id=>({id,effort:{choices:['low','medium','high'].map(value=>({value}))}}))}),resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true,nativeAutoReview:true}),record(){}};
const reply=(emit,text='好的')=>{emit({type:'final-answer',text});};
function fixture(t,implementation=async({emit})=>reply(emit)){
  const workspace=mkdtempSync(join(tmpdir(),'starport-guide-'));
  const store=new Store(':memory:');
  const runner=new Runner(store,registry,()=>{},Object.fromEntries(['codex','claude','antigravity'].map(id=>[id,implementation])));
  runner.attachments=new Attachments(store,workspace);
  const workflows=new Workflows({store,runner,dataDir:workspace,registry});
  t.after(async()=>{await workflows.close();await runner.close();store.close();rmSync(workspace,{recursive:true,force:true});});
  const room=store.group('指南测试'),chat=store.newChat({group_id:room.id,workspace,options:{codex:{model:'test-model'}}});
  const companion=(id,name=id,provider='codex')=>workflows.createCompanion({name,provider,model:'test-model'},{id}).id;
  const request=async(method,path,data)=>(await workflows.handle(method,'/api'+path,async()=>data)).data;
  const guide=(args,id=chat.id)=>runner.starportGuide(id,args);
  return {store,runner,workflows,room,chat,companion,request,guide};
}
const finished=async(f,text,extra={})=>(await f.runner.start(f.chat.id,text,[],extra)).done;
const until=async check=>{for(let i=0;i<400;i++){const value=check();if(value)return value;await new Promise(r=>setTimeout(r,10));}throw Error('等待超时');};

test('the index is short, every topic is short, and ordinary words find their topic',t=>{
  const f=fixture(t),index=f.guide({});
  assert.deepEqual(index.topics.map(row=>row.topic),GUIDE_TOPICS.map(topic=>topic.id));
  assert.match(index.architectures,/艾尔文和里维.*你们互相检查一下/);
  assert.ok(JSON.stringify(index).length<2000,String(JSON.stringify(index).length));
  for(const topic of GUIDE_TOPICS){
    assert.ok(topic.text.length<=1000,topic.id+' '+topic.text.length);
    for(const name of [topic.id,topic.title,...topic.aliases])assert.equal(f.guide({topic:name}).topic,topic.id,name);
  }
  assert.equal(f.guide({topic:'星港有哪些协作架构'}).topic,'collaboration');
  assert.equal(f.guide({topic:'怎么换主题'}).topic,'themes');
  const unknown=f.guide({topic:'量子引擎'});
  assert.match(unknown.notice,/不要猜测/);assert.equal(unknown.topics.length,GUIDE_TOPICS.length);
  assert.throws(()=>f.guide({topic:3}),/简短文字/);
  assert.throws(()=>f.guide({topic:'x'.repeat(201)}),/简短文字/);
});

test('architectures are read live, and unavailable ones stay listed with the reason',async t=>{
  const f=fixture(t),id='builtin_erwin_levi',row=()=>f.guide({topic:'架构'}).architectures.find(item=>item.id===id);
  const before=row();
  assert.equal(before.available,false);assert.ok(before.reason);
  assert.ok(before.seats.every(seat=>/未安排/.test(seat)));
  f.companion('lead','甲');f.companion('worker','乙','claude');
  await f.request('PUT',`/chats/${f.chat.id}/collab`,{collabId:id,assignments:{erwin:'lead',levi:'worker'}});
  const ready=row();
  assert.equal(ready.available,true,JSON.stringify(ready));assert.equal(ready.reason,undefined);
  assert.match(ready.seats.join('|'),/甲.*\|.*乙/);
  f.workflows.registry={...registry,cache:new Map([['claude',{value:{status:'missing'}}]])};delete f.runner.implementations.claude;
  const broken=row();assert.equal(broken.available,false);assert.match(broken.reason,/Claude.*现在不可用/);
  const custom=await f.request('POST','/collaborations',{name:'我的专属复核',engine:'review',
    roles:[{id:'reviewer',name:'复核员',kind:'reviewer',required:true,prompt:'找错',visibility:'conversation'}]});
  const listed=f.guide({topic:'协作架构',name:'专属'}).architectures;
  assert.deepEqual(listed.map(item=>[item.id,item.source,item.engine]),[[(custom.collaboration||custom).id,'用户添加','复核']]);
  assert.match(f.guide({topic:'协作架构',name:'不存在的'}).note,/没有名称包含.*艾尔文和里维/);
});

test('a project conversation uses the project’s remembered seats and names the empty ones',async t=>{
  const f=fixture(t),id='builtin_erwin_levi';
  const project=f.store.workbench.create({name:'论文',workspace:f.chat.workspace});
  const chat=f.store.newChat({workspace:f.chat.workspace,project_id:project.id,project_bound:1,options:{codex:{model:'test-model'}}});
  const row=()=>f.guide({topic:'架构'},chat.id).architectures.find(item=>item.id===id);
  assert.match(row().reason,/规划与验收/);
  f.companion('lead','甲');f.companion('worker','乙');
  f.workflows.collaborationStore.rememberSeats(project.id,id,{erwin:'lead',levi:'worker'},{});
  const ready=row();
  assert.equal(ready.available,true,JSON.stringify(ready));assert.match(ready.seats.join('|'),/甲.*\|.*乙/);
  await f.request('POST','/workflows',{name:'周报',stages:[{name:'写',positions:[{name:'执笔',task:'写周报'}]}]});
  const [workflow]=f.workflows.workflows();
  f.workflows.createProjectMount(project.id,{workflowId:workflow.id,enabled:true,trigger:{type:'daily',time:'09:00',days:[1,2]}});
  assert.deepEqual(f.guide({topic:'工作流'},chat.id).workflows[0].here,['周一、周二 09:00']);
  assert.deepEqual(f.guide({topic:'工作流'}).workflows[0].here,['未添加'],'another conversation does not see this project’s schedule');
});

test('a long list stays bounded and says what was left out',t=>{
  const f=fixture(t);
  for(let i=0;i<150;i++)f.companion('many_'+i,'伙伴'+i);
  const result=f.guide({topic:'伙伴'});
  assert.ok(result.companions.length<150);assert.match(result.note,/还有 \d+ 项未列出/);
  assert.ok(JSON.stringify(result).length<9000,String(JSON.stringify(result).length));
  assert.deepEqual(f.guide({topic:'伙伴',name:'伙伴149'}).companions.map(row=>row.name),['伙伴149']);
});

test('workflows show stages and whether this conversation has them',async t=>{
  const f=fixture(t);
  await f.request('POST','/workflows',{name:'每日复盘',stages:[{name:'收集',positions:[{name:'扫描',task:'看一遍'}]}]});
  const [row]=f.guide({topic:'工作流'}).workflows;
  assert.equal(row.name,'每日复盘');assert.deepEqual(row.stages,['收集：扫描']);assert.deepEqual(row.here,['未添加']);
});

test('a plain question can read the guide in every mode without gaining launch tools',async t=>{
  const seen=[];
  const f=fixture(t,async({contextTools,toolInstructions,emit})=>{
    const names=contextTools?.definitions.map(row=>row.name)||[];
    seen.push({names,toolInstructions,guide:names.includes(GUIDE_TOOL)?await contextTools.call(GUIDE_TOOL,{topic:'协作架构'}):null});
    reply(emit);
  });
  for(const [mode,label] of [['architecture','仅限协作架构'],['explicit','明确要求时协作']]){
    f.workflows.saveSettings({companionCallMode:mode});
    const count=seen.length;
    await finished(f,'星港有哪些协作架构？');
    const turn=seen[count];
    assert.ok(turn.names.includes(GUIDE_TOOL),mode);
    assert.ok(!turn.names.includes('starport_collaboration_run'),mode);
    assert.match(turn.guide.mode,new RegExp(label));assert.equal(turn.guide.architectures.length,5);
    assert.match(turn.guide.launch,/不代表获准启动/);
  }
  assert.match(seen[0].toolInstructions,/先用 starport_guide 查星港指南/);
});

test('a mentioned companion can use the guide and keeps its session; called desks and bare turns cannot',async t=>{
  const seen=[];
  const f=fixture(t,async({contextTools,toolInstructions,session,unattended,emit})=>{
    const names=contextTools?.definitions.map(row=>row.name)||[];
    const turn={names,toolInstructions,session,unattended:!!unattended};seen.push(turn);
    if(names.includes(GUIDE_TOOL))turn.guide=await contextTools.call(GUIDE_TOOL,{topic:'伙伴'});
    if(names.includes('starport_companion_call')&&!unattended){
      const {callId}=await contextTools.call('starport_companion_call',{companion:'甲',task:'核对一下'});
      let result;do{result=await contextTools.call('starport_companion_wait',{callId,seconds:1});}while(result.status==='running');
      assert.equal(result.status,'done',JSON.stringify(result));
    }
    emit({type:'session',id:session||'native-guide-'+seen.length});emit({type:'final-answer',text:'好的'});
  });
  f.companion('a','甲');f.workflows.addMember(f.room.id,'a');
  const settled=()=>!f.workflows.runs.size&&!f.runner.active.size;
  const mention=async()=>{const count=seen.length;await f.workflows.dispatch(f.chat.id,{text:'@甲 星港有哪些伙伴？'});await until(settled);assert.equal(seen.length,count+1);return seen[count];};
  const first=await mention();
  assert.ok(first.unattended&&first.names.includes(GUIDE_TOOL));
  assert.match(first.toolInstructions,/星港指南/);
  assert.deepEqual(first.guide.companions.find(row=>row.id==='a').name,'甲');
  const desk=f.store.db.prepare("SELECT id FROM chats WHERE json_extract(options,'$.desk.companionId')='a'").get().id;
  assert.doesNotMatch(f.store.session(desk,'codex').fingerprint,/starport_guide/,'earlier sessions of a mentioned companion stay usable');
  const again=await mention();
  assert.ok(again.session,'the second mention resumes the native session');
  assert.doesNotMatch(again.toolInstructions,/先用 starport_guide/);

  f.workflows.saveSettings({companionCallMode:'auto'});
  const count=seen.length;
  await finished(f,'帮我核对');await until(settled);
  const [main,called]=seen.slice(count);
  assert.ok(main.names.includes(GUIDE_TOOL));
  assert.ok(called.unattended&&!called.names.includes(GUIDE_TOOL)&&!/星港指南/.test(called.toolInstructions));

  await finished(f,'只答一句',{bare:true});
  assert.ok(!seen.at(-1).names.includes(GUIDE_TOOL));
});

test('dispatched desks are not offered the guide, and the prompt stays small',()=>{
  const store=new Store(':memory:');
  try{
    const chat=store.newChat({}),guide=()=>({}),base={store,chat,messages:()=>[],guide};
    assert.ok(contextToolHost(base).definitions.some(row=>row.name===GUIDE_TOOL));
    assert.ok(!contextToolHost({...base,guide:null}).definitions.some(row=>row.name===GUIDE_TOOL));
    assert.ok(!contextToolHost({...base,tools:new Set(['starport_history_read'])}).definitions.some(row=>row.name===GUIDE_TOOL));
    assert.ok(!CONTEXT_TOOLS.some(row=>row.name===GUIDE_TOOL));
    const added=(provider,options={})=>contextToolInstructions(provider,null,{...options,guide:true}).length-contextToolInstructions(provider,null,options).length;
    assert.ok(added('claude')<=120,String(added('claude')));
    assert.equal(added('claude',{compact:true}),0);
    assert.ok(added('antigravity',{compact:true})<=20);
    assert.match(contextToolInstructions('antigravity',null,{guide:true}),/starport_guide --topic/);
    const definition=contextToolHost(base).definitions.find(row=>row.name===GUIDE_TOOL);
    assert.ok(JSON.stringify(definition).length<=600,String(JSON.stringify(definition).length));
    const desk=new Set([GUIDE_TOOL,'starport_history_search','starport_history_read']);
    assert.match(contextToolInstructions('codex',desk,{guide:true}),/星港指南/);
    assert.doesNotMatch(contextToolInstructions('codex',desk,{guide:true,compact:true}),/星港指南/);
  }finally{store.close();}
});

test('every button and page the notes name still exists in the interface',()=>{
  const root=new URL('../public/',import.meta.url);
  const page=readFileSync(new URL('index.html',root),'utf8')+
    readdirSync(root).filter(name=>name.endsWith('.js')&&!/(i18n|translations)\.js$/.test(name)).map(name=>readFileSync(new URL(name,root),'utf8')).join('\n');
  const labels=new Set(GUIDE_TOPICS.flatMap(topic=>[...topic.text.matchAll(/「([^」]+)」/g)].flatMap(match=>match[1].split(' → '))));
  assert.ok(labels.size>20);
  for(const label of labels)assert.ok(page.includes(label),label);
  assert.doesNotMatch(GUIDE_TOPICS.map(topic=>topic.text).join(''),/电脑操作/);
});
