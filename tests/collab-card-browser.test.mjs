import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';

const edge=process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
async function until(check,label){
  const end=Date.now()+12000;
  do{if(await check())return;await delay(60);}while(Date.now()<end);
  assert.fail(label);
}

async function browser(t,profile){
  const child=spawn(edge,['--headless=new', '--mute-audio','--remote-debugging-port=0','--no-first-run','--disable-background-networking',
    '--disable-gpu','--no-sandbox','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
  const exited=once(child,'exit');
  let socket;
  t.after(async()=>{socket?.close();if(child.exitCode===null)child.kill();await exited;});
  let port;
  await until(async()=>{
    try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{}
    return port;
  },'Headless Chromium did not start');
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await once(socket,'open',{signal:AbortSignal.timeout(8000)});
  const errors=[],pending=new Map();
  let id=0;
  socket.onmessage=event=>{
    const data=JSON.parse(event.data);
    if(data.method==='Runtime.exceptionThrown')errors.push(data.params.exceptionDetails.text+': '+data.params.exceptionDetails.exception?.description);
    if(data.method==='Runtime.consoleAPICalled'&&data.params.type==='error')
      errors.push(data.params.args.map(arg=>arg.value??arg.description).join(' '));
    pending.get(data.id)?.(data);
  };
  const call=(method,params)=>new Promise((resolve,reject)=>{
    const current=++id;
    const timer=setTimeout(()=>{pending.delete(current);reject(Error('DevTools timeout: '+method));},12000);
    pending.set(current,data=>{
      clearTimeout(timer);pending.delete(current);
      if(data.error)reject(Error(data.error.message));else resolve(data.result);
    });
    socket.send(JSON.stringify({id:current,method,params}));
  });
  const evaluate=async expression=>{
    const data=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description||data.exceptionDetails.text);
    return data.result.value;
  };
  await call('Page.enable');await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
  return {call,evaluate,errors};
}

test('Edge opens a planner dispatch and isolates a broken message row during a chat switch',
  {skip:!existsSync(edge),timeout:50000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-planner-card-'));
  const registry={list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({}),probe:async()=>({loggedIn:true}),record(){}};
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry});
  t.after(()=>hub.close());
  const {store,workflows}=hub;
  const room=store.workbench.create({name:'排程验收',workspace:dir});
  const old=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'旧对话',workspace:dir});
  const oldMessage=store.message(old.id,'user',null,'这行属于上一条对话');
  const chat=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'点名排程验收',workspace:dir});
  const companion=workflows.createCompanion({model:'fixture-model',name:'台账审核',provider:'codex'},{id:'ledger_reviewer'});
  const workflow=workflows.createWorkflow({name:'台账验收',ledger:true,
    stages:[{name:'审核',positions:[{id:'review',name:'审核',task:'复核结果'}]}]});
  const mount=workflows.createMount(chat.id,{workflowId:workflow.id,trigger:{type:'manual'},assignments:{review:companion.id}});
  const time=new Date().toISOString();
  const run={
    id:'planner_dispatch',kind:'adhoc',trigger:'dispatch',title:'点名两位伙伴',status:'done',started:time,ended:time,
    plan:{source:'planner',planner:{provider:'codex',model:'gpt-6.2-sol',effort:'medium'},attempts:[],
      rows:['Claude','ChatGPT'].map((name,index)=>({companionId:name,companionName:name,order:index+1,task:name+' 的历史任务'}))},
    steps:['Claude','ChatGPT'].map(name=>({key:name,companionId:name,companionName:name,status:'done',output:`${name} 的完整答复`}))
  };
  const messages=[
    store.message(chat.id,'user','antigravity','请讨论宣传视频。'),
    store.message(chat.id,'assistant','antigravity','先确认宣传对象。','complete',{replyAuthor:{name:'Gemini'}}),
    store.message(chat.id,'user',null,'请两位伙伴分别给方案。','complete',{dispatch:{}}),
    store.message(chat.id,'assistant',null,'','complete',{liveRevision:1,workflowRun:run})
  ];
  const card=messages.at(-1);
  const {evaluate,call,errors}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  const js=JSON.stringify;
  const check=async(expression,label)=>until(()=>evaluate(expression),label);
  const open=id=>evaluate(`(async()=>{ try { await openChat(${js(id)}); } catch(error) { toast(error.message); throw error; } })()`);
  const rows=()=>evaluate(`[...document.querySelectorAll('#messages > [data-message-id]')].map(row=>row.dataset.messageId)`);
  const assertChat=async()=>{
    assert.equal(await evaluate(`document.querySelector('#chat-title').textContent`),chat.title);
    assert.deepEqual(await rows(),messages.map(message=>message.id));
  };
  await call('Page.navigate',{url:'http://127.0.0.1:'+await hub.listen()});
  await check('typeof openChat==="function" && typeof state!=="undefined" && state.chats.length && !!globalThis.StarportWorkflows?.renderCard','Desktop boot');
  await open(old.id);
  assert.deepEqual(await rows(),[oldMessage.id]);
  await evaluate(`window.plannerTestToasts=[]; const originalPlannerToast=toast; toast=(...args)=>{plannerTestToasts.push(args[0]);originalPlannerToast(...args);}; applyLanguage('zh')`);
  await open(chat.id);
  await assertChat();
  assert.deepEqual(await evaluate(`(() => {
    const [prompt, reply] = state.messages;
    const userRow = messageRow(prompt);
    const step = messageRow({...prompt, details:{dispatchStep:{task:'分配的任务'}}});
    const author = {name:'Gemini',gearName:'当前档位',model:'切换后的模型'};
    const modelLabel = details => {
      const label = messageRow({...reply,details},author).querySelector('.message-model');
      return label && [label.textContent,label.title];
    };
    return [
      userRow.getAttribute('aria-label'), !!userRow.querySelector('.message-header'),
      step.querySelector('.provider-mark').textContent, step.querySelector('.message-header strong').textContent,
      modelLabel({}), modelLabel({replyAuthor:{gearName:'历史档'},model:'模型'}),
      modelLabel({model:'历史模型'}), modelLabel({context:{model:'历史上下文模型'}})
    ];
  })()`),['你',false,'@','点名里交给当前对话伙伴的部分',null,['历史档','历史档 · 模型'],['历史模型','历史模型'],['历史上下文模型','历史上下文模型']]);
  assert.deepEqual(await evaluate(`(() => {
    const message = structuredClone(state.messages.at(-1));
    const started = new Date(2025,6,11,11,34).toISOString();
    message.created = started;
    Object.assign(message.details.workflowRun,{kind:'collab',trigger:'collab',started,ended:started,isolated:true,timeLimitMinutes:5});
    const meta = () => StarportWorkflows.renderCard(message).querySelector('.wf-card-meta').textContent;
    const header = StarportWorkflows.cardHeader(message).textContent;
    const sameTime = meta();
    message.details.workflowRun.started = new Date(2025,6,10,11,34).toISOString();
    return [header.includes('7/11 11:34'), sameTime.includes('协作'),sameTime.includes('11:34'),
      ['单向可见','5 分钟','用时'].every(label=>sameTime.includes(label)),meta().includes('7/10 11:34')];
  })()`),[false,false,false,true,true]);
  assert.equal(await evaluate(`document.querySelector('.wf-card-head').getAttribute('aria-expanded')`),'true');
  assert.equal(await evaluate(`document.querySelector('.wf-plan-note').textContent`),'执行顺序由 Codex · gpt-6.2-sol 排出');
  await evaluate(`document.querySelector('.wf-card-head').click()`);
  assert.equal(await evaluate(`document.querySelector('.wf-card-body').hidden`),true);
  await evaluate(`document.querySelector('.wf-card-head').click()`);
  assert.equal(await evaluate(`document.querySelector('.wf-card-body').hidden`),false);
  assert.deepEqual(await evaluate(`(() => {
    const actions = card => [...card.querySelectorAll('.wf-card-actions button')].map(button => button.textContent.trim());
    const message = structuredClone(state.messages.at(-1));
    const run = message.details.workflowRun;
    const planned = actions(document.querySelector('.wf-card'));
    Object.assign(run,{kind:'workflow',ledger:true,mountId:${js(mount.id)}});
    const ledger = actions(StarportWorkflows.renderCard(message));
    run.mountId = 'missing-mount';
    return [planned,ledger,!!StarportWorkflows.renderCard(message).querySelector('.wf-card-actions')];
  })()`),[['保存为工作流'],['台账'],false]);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.wf-plan-note')].map(note=>note.innerText)`),['执行顺序由 Codex · gpt-6.2-sol 排出']);
  assert.equal(await evaluate(`document.querySelectorAll('.wf-mention-reply .message-body').length`),2);
  assert.deepEqual(await evaluate(`state.messages.at(-1).details.workflowRun.steps.map(step=>step.output)`),card.details.workflowRun.steps.map(step=>step.output));

  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.wf-assignment-preview')].map(node=>node.textContent)`),
    ['Claude 的历史任务','ChatGPT 的历史任务']);
  assert.deepEqual(await evaluate(`(() => {
    const msg=structuredClone(state.messages.at(-1));
    const run=msg.details.workflowRun, task='@Claude @主模型 原话讨论';
    run.plan={source:'direct',rows:['Claude','main'].map(companionId=>({order:1,companionId,task}))};
    run.steps=run.plan.rows.map(row=>({...row,key:row.companionId+':1',status:'waiting'}));
    run.status='running';
    const render=()=>StarportWorkflows.renderCard(msg);
    const card=render();
    run.steps[0].output='我负责：主动说明';
    run.steps[0].status='done';
    return {
      plan:card.querySelectorAll('.wf-plan').length,
      repeatedDuty:card.querySelectorAll('.wf-step-duty').length,
      explicitDuty:render().querySelector('.wf-mention-reply .native-final-answer .message-body')?.textContent.trim(),
      preview:[...StarportWorkflows.planTable(run,msg,{includeDirect:true}).querySelectorAll('.wf-plan-order')].map(node=>node.textContent)
    };
  })()`),{plan:0,repeatedDuty:0,explicitDuty:'我负责：主动说明',preview:['1','1']});

  const note=plan=>evaluate(`(() => {
    const msg=structuredClone(state.messages.at(-1));
    msg.details.workflowRun.plan=${js(plan)};
    const note=StarportWorkflows.renderCard(msg).querySelector('.wf-plan-note');
    return {text:note.textContent,title:note.title};
  })()`);
  assert.deepEqual(await note({source:'fallback',attempts:[{provider:'codex',model:'test-model',error:'offline'},{error:'timeout'}]}),{
    text:'排程模型都没有排成，按原话的先后排了顺序 · 2 个排程模型没接通',
    title:'一选 Codex · test-model：offline\n二选 未知模型：timeout'
  });
  assert.deepEqual(await note({source:'planner'}),{text:'执行顺序已排定',title:''});
  assert.deepEqual(await note({source:'planner',planner:{model:'test-model'}}),{text:'执行顺序由 test-model 排出',title:''});
  assert.deepEqual(await note({source:'planner',planner:{provider:'constructor'}}),{text:'执行顺序由 constructor 排出',title:''});
  assert.deepEqual(await evaluate('plannerTestToasts'),[]);
  assert.deepEqual(errors,[]);

  await open(old.id);
  await evaluate(`(() => {
    const original=StarportWorkflows.renderCard;
    window.restorePlannerCard=()=>{StarportWorkflows.renderCard=original;};
    StarportWorkflows.renderCard=msg=>{
      if(msg.id===${js(card.id)})throw Error('Injected planner card error');
      return original(msg);
    };
    previousMessageRows.rows.delete(${js(card.id)});
  })()`);
  await call('Emulation.setFocusEmulationEnabled',{enabled:true});
  await open(chat.id);
  await assertChat();
  const fallback=`#messages > [data-message-id="${card.id}"]`;
  assert.equal(await evaluate(`document.querySelector(${js(fallback+' .message-header strong')}).textContent`),card.details.workflowRun.title);
  assert.match(await evaluate(`document.querySelector(${js(fallback+' .error-note')}).textContent`),/这条消息无法显示.*Injected planner card error/);
  const plainText=await evaluate(`document.querySelector(${js(fallback+' .plain-text')}).textContent`);
  assert.ok(plainText.includes(card.content || card.details.workflowRun.steps[0].output));
  assert.equal(await evaluate(`messageRowsChat===${js(chat.id)} && !messageRows.has(${js(card.id)}) && previousMessageRows.chatId===${js(old.id)}`),true);
  await check(`api('/chats/'+${js(chat.id)}+'?paged=1').then(data=>!data.chat.unread)`,
    'Opening a chat with a broken card still clears unread');
  assert.deepEqual(await evaluate('plannerTestToasts'),[]);
  assert.ok(errors.length>0);
  assert.ok(errors.every(error=>error.includes('Could not render message') && error.includes('Injected planner card error')),errors.join('\n'));
  await evaluate('restorePlannerCard()');
  await open(old.id);
  assert.deepEqual(await rows(),[oldMessage.id]);
  await open(chat.id);
  await assertChat();
  assert.equal(await evaluate(`!!document.querySelector(${js(fallback+' .wf-card')})`),true);
});

test('Edge keeps collaboration settings readable across modes, seat changes, languages and themes',
  {skip:!existsSync(edge),timeout:50000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-collab-options-'));
  const screenshots=process.env.STARPORT_COLLAB_OPTIONS_SCREENSHOTS;
  if(screenshots)await mkdir(screenshots,{recursive:true});
  const registry={list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({}),probe:async()=>({loggedIn:true}),record(){}};
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry});
  t.after(()=>hub.close());
  const {store,workflows}=hub;
  const room=store.workbench.create({name:'协作配置验收',workspace:dir});
  const chat=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'配置验收',workspace:dir});
  const newChat=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'添加协作验收',workspace:dir});
  const people=['艾尔文','里维','达芬奇','米娅','明灯'].map((name,index)=>
    workflows.createCompanion({model:'fixture-model',name,provider:'codex',avatar:['🧭','⚙️','📘','✦','💡'][index]},{id:'options_'+index}).id);
  const [lead,worker,scout,inspector,host]=people;
  const templates={
    builtin_council:{panel_1:lead,panel_2:worker,panel_3:scout,host},
    builtin_review:{author:lead,reviewer_1:worker,reviewer_2:inspector},
    builtin_all_hands:{commander:lead,builder:worker,scout,inspector},
    builtin_swarm:{coordinator:lead,worker_1:worker,worker_2:scout,verifier:inspector},
    builtin_erwin_levi:{erwin:lead,levi:worker}
  };
  const mounts={};
  for(const [collabId,assignments] of Object.entries(templates)){
    const {data}=await workflows.handle('POST',`/api/chats/${chat.id}/collabs`,async()=>({collabId,assignments,active:true}));
    mounts[collabId]=data.id;
  }
  const {evaluate,call,errors}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  const js=JSON.stringify;
  const open=id=>evaluate(`StarportWorkflows.openCollabMount({chatId:${js(chat.id)},mountId:${js(mounts[id])}}); true`);
  const add=()=>evaluate(`StarportWorkflows.openCollabMount({chatId:${js(newChat.id)},collabId:'builtin_erwin_levi'}); true`);
  const body='dialog[open] .collab-mount-summary';
  const summary=()=>evaluate(`document.querySelector(${js(body)}).innerText`);
  const viewport=(width,height)=>call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const frame=()=>evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  const capture=async name=>{
    await frame();
    if(!screenshots)return;
    const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true});
    await writeFile(join(screenshots,name+'.png'),Buffer.from(data,'base64'));
  };
  const fit=async()=>assert.deepEqual(await evaluate(`(() => {
    const dialog=document.querySelector('dialog[open]');
    const nodes=dialog.querySelectorAll(
      '.room-dialog-body, .wf-seat-stage, .collab-core-options, .collab-policy-grid, .collab-gear-editor');
    return [dialog,...nodes].filter(node=>node.getClientRects().length && (node.scrollWidth>node.clientWidth+1 ||
      node.getBoundingClientRect().left<-1 || node.getBoundingClientRect().right>innerWidth+1)).map(node=>node.className);
  })()`),[]);
  const order=async()=>assert.equal(await evaluate(`(() => {
    const body=document.querySelector('dialog[open] .room-dialog-body');
    const sections=['.template-toolbar-row','.collab-mount-summary','.wf-seat-stage','.collab-core-options',
      '.collab-policy-details','.room-check'].map(selector=>body.querySelector(selector));
    return sections.every((node,index)=>{
      const previous=sections[index-1];
      return node && (!previous || (
        Boolean(previous.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        previous.getBoundingClientRect().bottom<=node.getBoundingClientRect().top+1
      ));
    });
  })()`),true,'Collaboration sections follow the same order in the DOM and on screen');
  const scrollTo=selector=>evaluate(`document.querySelector(${js('dialog[open] '+selector)}).scrollIntoView({block:'end',behavior:'instant'})`);
  const change=async(index,value)=>evaluate(`(() => {
    const select=document.querySelectorAll('dialog[open] .collab-core-options select')[${index}];
    select.value=${js(value)};select.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await call('Page.navigate',{url:'http://127.0.0.1:'+await hub.listen()});
  await until(()=>evaluate('typeof openChat==="function" && typeof state!=="undefined" && !!state.chats.length && !!globalThis.StarportWorkflows?.data?.collaborations?.length'),'Desktop boot');
  await evaluate(`openChat(${js(chat.id)})`);
  await until(()=>evaluate(`state.chat?.id===${js(chat.id)}`),'Test chat opened');
  await evaluate("applyLanguage('zh')");
  await open('builtin_council');
  assert.match(await summary(),/3 阶段.*匿名互评/);
  assert.match(await summary(),/预计 7 次调用/);
  assert.equal(await evaluate(`document.querySelector('dialog[open] .collab-policy-details').open`),false);
  await order();
  await fit();
  await scrollTo('.collab-core-options');
  await capture('01-council-default');
  await change(0,'false');
  assert.match(await summary(),/2 阶段.*直接综合/);
  assert.match(await summary(),/预计 4 次调用/);
  await capture('02-council-direct-synthesis');
  await open('builtin_review');
  assert.match(await summary(),/盲审.*修订 2 轮/);
  assert.match(await summary(),/2 位复核方并行/);
  await capture('03-review-default');
  await change(0,'false');
  assert.match(await summary(),/独立隔离/);
  await change(1,'false');
  await evaluate(`document.querySelector('dialog[open] .wf-companion-trigger').click();
    [...document.querySelectorAll('[role=option]')].find(node=>node.textContent.includes('留空，直接复核已有内容')).click()`);
  assert.match(await summary(),/复核共享上下文.*直接复核/);
  assert.doesNotMatch(await summary(),/产出方起草|修订 2 轮/);
  await capture('04-review-direct');
  await open('builtin_all_hands');
  assert.match(await summary(),/副脑已选/);
  await capture('05-all-hands');
  await open('builtin_swarm');
  assert.match(await summary(),/2 个行动席 · 最多 4 路并发.*独立验收/);
  await order();
  await fit();
  await evaluate(`(() => {
    const input=document.querySelector('dialog[open] .collab-dialog-parallel');
    input.focus();
    input.select();
  })()`);
  await call('Input.insertText',{text:'1'});
  assert.match(await summary(),/2 个行动席 · 最多 3 路并发/);
  await open('builtin_erwin_levi');
  assert.match(await summary(),/空闲时续聊/);
  await order();
  await capture('06-erwin-levi');
  await add();
  assert.match(await evaluate(`document.querySelector('dialog[open] .dialog-heading').innerText`),/添加协作架构/);
  await order();
  await fit();
  await scrollTo('.collab-core-options');
  await capture('12-add-erwin-levi-desktop');
  await viewport(1440,1400);
  await evaluate(`StarportWorkflows.openCollabLibrary({chatId:${js(chat.id)}}); true`);
  assert.equal(await evaluate(`document.querySelectorAll('dialog[open] .collab-library-flow').length`),6);
  await fit();
  await capture('07-template-library');
  await viewport(1440,1100);
  await evaluate("applyLanguage('en'); StarportTheme.set('port')");
  await open('builtin_review');
  assert.match(await summary(),/Blind review.*2 revision rounds/);
  await fit();
  await capture('08-review-en-spaceport');
  await viewport(390,844);
  await evaluate("StarportTheme.set('sea')");
  await open('builtin_council');
  await order();
  await fit();
  await scrollTo('.collab-core-options');
  await capture('09-council-narrow-star-sea');
  assert.equal(await evaluate(`(() => {
    const body=document.querySelector('dialog[open] .room-dialog-body');
    const options=body.querySelector('.collab-core-options').getBoundingClientRect();
    const viewport=body.getBoundingClientRect();
    return body.scrollTop>0 && options.top>=viewport.top-1 && options.bottom<=viewport.bottom+1;
  })()`),true,'The working mode can be scrolled fully into view');
  assert.equal(await evaluate(`(() => {
    const body=document.querySelector('dialog[open] .room-dialog-body');
    body.querySelector('.collab-policy-details').open=true;
    body.scrollTop=body.scrollHeight;
    const toggle=body.querySelector('.room-check').getBoundingClientRect();
    const viewport=body.getBoundingClientRect();
    return toggle.top>=viewport.top-1 && toggle.bottom<=viewport.bottom+1;
  })()`),true,'The narrow dialog scrolls through the expanded limits to the enable control');
  await order();
  await fit();
  await capture('13-seats-settings-narrow-limits');
  await evaluate(`(() => {
    const gear=document.querySelector('dialog[open] .collab-gear-button');
    gear.scrollIntoView({block:'start',behavior:'instant'});
    gear.click();
  })()`);
  const gearEditor='.collab-gear-editor:not([hidden])';
  assert.equal(await evaluate(`!!document.querySelector(${js('dialog[open] '+gearEditor)})`),true);
  await order();
  await fit();
  await scrollTo(gearEditor);
  await capture('14-seats-settings-narrow-gear');
  await add();
  assert.match(await evaluate(`document.querySelector('dialog[open] .dialog-heading').innerText`),/Add collaboration/);
  await order();
  await fit();
  await scrollTo('.collab-core-options');
  await capture('15-add-erwin-levi-narrow');
  await evaluate(`document.querySelector('dialog[open] .wf-companion-trigger')
    .scrollIntoView({block:'center',behavior:'instant'})`);
  await frame();
  await evaluate(`document.querySelector('dialog[open] .wf-companion-trigger').click()`);
  await frame();
  assert.equal(await evaluate(`(() => {
    const trigger=document.querySelector('dialog[open] .wf-companion-trigger');
    const list=document.querySelector('dialog[open] .wf-companion-list');
    if(!list)return false;
    const bounds=list.getBoundingClientRect();
    return trigger.getAttribute('aria-expanded')==='true' && bounds.height>0 && bounds.left>=0 &&
      bounds.right<=innerWidth+1 && bounds.top>=0 && bounds.bottom<=innerHeight+1 &&
      list.scrollWidth<=list.clientWidth+1;
  })()`),true,'The companion picker stays within the narrow viewport');
  await capture('16-add-erwin-levi-narrow-picker');
  await viewport(700,950);
  await evaluate("StarportTheme.set('deep-space')");
  await open('builtin_review');
  await fit();
  await capture('10-review-narrow-deep-space');
  await viewport(1440,1100);
  await evaluate(`document.querySelector('dialog[open]').close(); applyLanguage('zh'); StarportTheme.set('sea');
    document.querySelector('#tab-btn-desks').click()`);
  await evaluate("StarportAgentsRoom.showCollab('builtin_council')");
  await until(()=>evaluate(`document.querySelector('.collab-architecture-row.active')?.dataset.collabId==='builtin_council' &&
    document.querySelectorAll('.collab-sidebar-seat').length>=3`),'Sidebar shows the selected council seats');
  await capture('11-mounted-sidebar');
  assert.deepEqual(errors,[]);
});

test('Edge shows one collaboration card, folds legacy rows, and retries an interrupted tail refresh',
  {skip:!existsSync(edge),timeout:50000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-collab-browser-'));
  const screenshots=process.env.STARPORT_COLLAB_SCREENSHOTS;
  if(screenshots)await mkdir(screenshots,{recursive:true});
  const release=Promise.withResolvers();
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const output='已核对导出、回复引用和长对话分页。调用结果按派发顺序回到同一张协作卡，每次调用都有独立子步骤。在旧对话里，即使主卡下翻后才出现，旧版调用也能即时归并，并保留原有引用、备注和记忆回执。这里记录的是本次检查的结果。';
  const implementation=async({contextTools,goalObjective,emit,signal})=>{
    if(goalObjective.includes('位置是「艾尔文')){
      const start=task=>contextTools.call('starport_companion_call',{companion:'levi',task});
      const wait=({callId})=>contextTools.call('starport_companion_wait',{callId,seconds:10});
      assert.equal((await wait(await start('第一次检查'))).status,'failed');
      const stopped=await start('等待用户停止');
      const active=await start('核对导出');
      assert.equal((await wait(stopped)).status,'stopped');
      assert.equal((await wait(active)).status,'done');
      assert.equal((await wait(await start('复核历史记录'))).status,'done');
      return reply(emit,'### 最终结论\n此次协作已完成。导出、历史引用和分页结果一致。');
    }
    if(goalObjective.includes('第一次检查')){
      reply(emit,'已读到部分记录。');
      throw Error('首次连接超时，可重试');
    }
    if(goalObjective.includes('等待用户停止')){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return;
    }
    if(goalObjective.includes('核对导出')){
      emit({type:'subagent',id:'collab-desk-agent',name:'导出复核员',task:'核对导出',status:'running'});
    }
    await release.promise;
    if(goalObjective.includes('核对导出'))emit({type:'subagent',id:'collab-desk-agent',status:'complete'});
    reply(emit,Array.from({length:10},(_,index)=>`${index+1}. ${output}`).join('\n'));
  };
  const registry={list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({}),probe:async()=>({loggedIn:true,nativeAutoReview:true}),record(){}};
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry,implementations:{codex:implementation}});
  t.after(async()=>{release.resolve();await hub.close();});
  const {store,workflows}=hub;
  const room=store.workbench.create({name:'协作验收',workspace:dir});
  const chat=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'协作单卡验收',workspace:dir});
  const lead=workflows.createCompanion({model:'fixture-model',name:'艾尔文',provider:'codex',avatar:'🧭'},{id:'test_lead'}).id;
  const worker=workflows.createCompanion({model:'fixture-model',name:'里维',provider:'codex',avatar:'⚙'},{id:'test_worker'}).id;
  await workflows.handle('PUT',`/api/chats/${chat.id}/collab`,async()=>({collabId:'builtin_erwin_levi',assignments:{erwin:lead,levi:worker}}));
  const old=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'历史协作归并验收',workspace:dir});
  const step=(companionId,companionName,output)=>({key:companionId,companionId,companionName,output,status:'done',notes:[]});
  const time=new Date().toISOString();
  const oldRoot=store.message(old.id,'assistant',null,'','complete',{workflowRun:{
    id:'old_root',kind:'collab',collabEngine:'orchestrate',collabName:'艾尔文和里维',trigger:'collab',
    title:'协作「艾尔文和里维」',status:'done',started:time,steps:[step(lead,'艾尔文','旧版主指挥结论。')]
  }});
  for(let i=1;i<=90;i++)store.message(old.id,'user',null,`历史记录 ${i}。用来检查跨页加载以及独立调用卡回退。`);
  const oldChild=store.message(old.id,'assistant',null,'','complete',{liveRevision:1,memory:{ids:['saved-memory']},workflowRun:{
    id:'old_call',kind:'call',collabRunId:'old_root',collabName:'艾尔文和里维',trigger:'call',
    title:'艾尔文 调用 里维',caller:{id:lead,name:'艾尔文'},status:'done',started:time,
    steps:[step(worker,'里维','旧版独立调用结果。')],notes:['旧调用备注']
  }});
  const childSel=`#messages > [data-message-id="${oldChild.id}"]`;
  const origin='http://127.0.0.1:'+await hub.listen();
  t.diagnostic('Isolated hub '+origin);
  const {evaluate,call,errors}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  const js=JSON.stringify;
  const screenshot=async(name,selector,block='start')=>{
    if(!screenshots)return;
    await evaluate(`cancelStickToBottom(); document.querySelector(${js(selector)}).scrollIntoView({block:${js(block)},behavior:"instant"});
      new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true});
    await writeFile(join(screenshots,name+'.png'),Buffer.from(data,'base64'));
  };
  const check=async(expression,label)=>until(()=>evaluate(expression),label);
  await call('Page.navigate',{url:origin});
  await check('typeof openChat==="function" && typeof state!=="undefined" && !!state.chats.length && !!globalThis.StarportWorkflows?.data','Desktop boot');
  await evaluate('StarportWorkflows.openSettings()');
  await check('!!document.querySelector("#settings-dialog[open] #settings-workflows:not([hidden]) .workflow-settings-form")','Inline scheduling settings');
  assert.equal(await evaluate('!!document.querySelector("#agent-desk-dialog")?.open'),false);
  assert.equal(await evaluate('document.querySelectorAll("#settings-workflows .workflow-settings-section").length'),4);
  assert.equal(await evaluate('!!document.querySelector("#settings-workflows .workflow-settings-section #companion-call-allowlist-title")'),true);
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
  const narrow=await evaluate(`(() => {
    const panel=document.querySelector("#settings-dialog .settings-panels");
    return panel.scrollWidth <= panel.clientWidth + 1;
  })()`);
  assert.equal(narrow,true,'Inline scheduling fields fit on a narrow page');
  await evaluate('document.querySelector("#workflow-settings-save").click()');
  await check('document.querySelector("#settings-dialog").open && !!document.querySelector("#workflow-settings-status").textContent','Saving stays in settings');
  assert.deepEqual(workflows.settings().planners,[]);
  await evaluate('document.querySelector("#settings-dialog").close()');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
  await evaluate(`openChat(${js(chat.id)})`);
  const {data:started}=await workflows.handle('POST',`/api/chats/${chat.id}/collab/run`,async()=>({text:'核对协作结果的历史记录和导出。'}));
  await check('document.querySelectorAll(".wf-call-stop").length===2','Both independent stop buttons');
  assert.equal(await evaluate('document.querySelectorAll("#messages .wf-card").length'),1);
  assert.match(await evaluate('document.querySelector(".wf-card-summary").textContent'),/里维/);
  assert.equal(await evaluate('document.querySelector(".wf-card").classList.contains("failed-run")'),false);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.wf-card > .wf-card-actions button')]
    .map(button => button.textContent.trim())`),['Stop']);
  const stopId=started.message.details.workflowRun.steps.find(item=>item.task==='等待用户停止').callId;
  const activeId=started.message.details.workflowRun.steps.find(item=>item.task==='核对导出').callId;
  const agentRow=`[data-call-id="${activeId}"] > .wf-desk-native [data-subagent-id="collab-desk-agent"]`;
  await check(`!!document.querySelector(${js(agentRow)}) &&
    !!document.querySelector('[data-call-id="${activeId}"] .wf-call-toggle[aria-expanded="false"]')`,
    'A live collaboration desk shows the native agent while its call details are closed');
  await screenshot('05-collaboration-desk-live',agentRow,'center');
  await screenshot('01-sea-running','.wf-card > .wf-card-actions','end');
  await evaluate(`document.querySelector('[data-call-id="${stopId}"] .wf-call-stop').click()`);
  await check(`document.querySelector('[data-call-id="${stopId}"]').classList.contains("stopped") &&
    document.querySelectorAll(".wf-call-stop").length===1`,'Only the targeted call stopped');
  release.resolve();
  await workflows.runs.get(started.run)?.promise;
  const result=store.messageById(chat.id,started.message.id).details.workflowRun;
  assert.equal(result.status,'done',JSON.stringify(result));
  await check('!!document.querySelector(".wf-card.done")','The root completed after retry');
  await evaluate('document.querySelector(".wf-card-head[aria-expanded=false]")?.click()');
  const assertNoFooter=async(selector,open)=>{
    assert.deepEqual(await evaluate(`(() => {
      const card=document.querySelector(${js(selector)});
      const body=card.querySelector('.wf-card-body');
      return [body.hidden,!!card.querySelector('.wf-card-actions'),
        [...card.querySelectorAll('button')].some(button=>button.textContent.trim()==='回复')];
    })()`),[!open,false,false]);
  };
  await assertNoFooter('.wf-card.done',true);
  assert.equal(await evaluate('!!document.querySelector(".wf-card.done .wf-conclusion")'),true);
  assert.match(await evaluate('document.querySelector(".wf-card-summary").textContent'),/此次协作已完成/);
  assert.equal(await evaluate('document.querySelectorAll(".wf-chip").length'),2);
  assert.equal(await evaluate('document.querySelector(".wf-card").classList.contains("failed-run")'),false);
  assert.equal(await evaluate('document.querySelectorAll(".wf-step.failed").length'),1);
  assert.equal(await evaluate('document.querySelector(".wf-call-tree").open'),false);
  await evaluate(`document.querySelector('.wf-call-tree > summary').click();
    document.querySelectorAll('.wf-call-toggle').forEach(button=>button.click());`);
  await evaluate('StarportTheme.set("port")');
  await screenshot('02-port-completed-expanded', '.wf-card');
  await screenshot('02b-port-completed-bottom','.wf-card-collapse','end');
  const openLong='[...document.querySelectorAll(".wf-delegation")].filter(step=>step.querySelector(".clamped"))';
  assert.equal(await evaluate(openLong+'.length'),2);
  await evaluate(`${openLong}[0].querySelector(".wf-call-detail > .room-text-action").click()`);
  await check(openLong+'.length===1','Opening one output leaves the other clamped');
  await evaluate('StarportTheme.set("deep-space")');
  await screenshot('03-deep-space-independent-expansion','.wf-delegation.done:has(.clamped)','center');
  await evaluate('document.querySelector(".wf-delegation.done:has(.wf-step-output:not(.clamped)) .wf-call-detail > .room-text-action").click()');
  await check(openLong+'.length===2','Closing one output leaves both clamped');
  await evaluate('document.querySelector(".wf-card-collapse").click()');
  await assertNoFooter('.wf-card.done',false);
  await screenshot('04-deep-space-collapsed','.wf-card');
  await evaluate(`openChat(${js(old.id)})`);
  await check(`!!document.querySelector(${js(childSel)}) && state.messagePage.hasOlder`,'Old call falls back on latest page');
  const childCard=`${childSel} .wf-card`;
  await assertNoFooter(childCard,false);
  await evaluate(`document.querySelector(${js(childCard+' .wf-card-head')}).click()`);
  await assertNoFooter(childCard,true);
  await evaluate(`document.querySelector(${js(childCard+' .wf-card-collapse')}).click()`);
  assert.equal(await evaluate(`state.messages.some(row=>row.id===${js(oldRoot.id)})`),false);
  await evaluate('StarportTheme.set("port")');
  const pushedRoot=structuredClone(oldRoot);
  pushedRoot.details.liveRevision=9;
  pushedRoot.details.workflowRun.steps[0].output='分页前推送的最新主指挥结论。';
  workflows.broadcastRaw('message',{chatId:old.id,message:pushedRoot,chat:store.chat(old.id)});
  await check(`state.deferredMessages?.get(${js(oldRoot.id)})?.details.liveRevision===9`,'An out-of-window root is deferred');
  assert.equal(await evaluate(`state.messages.some(row=>row.id===${js(oldRoot.id)})`),false);
  assert.equal(await evaluate(`!!document.querySelector(${js(childSel)})`),true);
  await screenshot('05-port-legacy-fallback',childSel);
  const tie={id:'same_millisecond',chat_id:old.id,role:'user',provider:null,
    content:'与历史窗口首行同毫秒、但刚刚写入的新消息。',status:'complete',details:{},
    created:await evaluate('state.messages[0].created')};
  await evaluate(`(() => {
    const original = api;
    const gate = Promise.withResolvers();
    window.boundaryRefresh = { requests: 0, release: gate.resolve, restore: () => { api = original; } };
    api = async (path, ...args) => {
      const response = original(path, ...args);
      if (path !== '/state?surface=workbench' || ++boundaryRefresh.requests !== 1) return response;
      const snapshot = await response;
      boundaryRefresh.waiting = true;
      await gate.promise;
      return snapshot;
    };
  })()`);
  store.insertMessage(tie);
  workflows.broadcastRaw('message',{chatId:old.id,message:tie,chat:store.chat(old.id)});
  await check('boundaryRefresh.waiting','Boundary resync has an authoritative state response awaiting application');
  assert.equal(await evaluate('state.messages.some(row=>row.id==="same_millisecond")'),false);
  oldChild.details.liveRevision++;
  store.saveMessage(oldChild);
  workflows.broadcastRaw('message',{chatId:old.id,message:oldChild,chat:store.chat(old.id)});
  await check(`state.messages.find(row=>row.id===${js(oldChild.id)})?.details.liveRevision===${oldChild.details.liveRevision}`,
    'The loaded child receives a newer SSE revision while the boundary refresh is in flight');
  await evaluate('boundaryRefresh.release()');
  await check(`boundaryRefresh.requests>=2 && state.messages.at(-1)?.id==="same_millisecond" &&
    !!document.querySelector('[data-message-id="same_millisecond"]')`,
    'An invalidated boundary refresh retries and displays the authoritative tail');
  assert.equal(await evaluate('state.pendingWindowResyncChatId'),null);
  assert.equal(await evaluate('state.deferredMessages?.has("same_millisecond")'),false);
  await evaluate('boundaryRefresh.restore()');
  await evaluate(`loadOlderMessages({includeMessageId:${js(oldRoot.id)}})`);
  assert.equal(await evaluate(`state.messages[0].id===${js(oldRoot.id)} && state.messages[0].details.liveRevision===9`),true);
  assert.equal(await evaluate(`!!document.querySelector(${js(childSel)})`),false);
  assert.equal(await evaluate('state.messages.length'),93);
  assert.equal(await evaluate('state.messagePage.totalCount'),93);
  await evaluate(`StarportWorkflows.scrollToMessage(${js(oldChild.id)})`);
  const folded=`[data-legacy-message-id="${oldChild.id}"]`;
  await check(`document.querySelector(${js(folded)})?.classList.contains("wf-flash")`,'Old reference highlights its own step');
  assert.match(await evaluate(`document.querySelector(${js(folded)}).textContent`),/艾尔文 → 里维.*旧调用备注/s);
  assert.equal(await evaluate(`!!document.querySelector(${js(folded+' .memory-receipt')})`),false);
  oldChild.details.liveRevision++;
  oldChild.details.workflowRun.steps[0].output='旧调用迟到更新，已经显示在主卡。';
  store.saveMessage(oldChild);
  workflows.broadcastRaw('message',{chatId:old.id,message:oldChild,chat:store.chat(old.id)});
  await check(`document.querySelector(${js(folded)})?.textContent.includes("旧调用迟到更新")`,'Merged root invalidates on child revision');
  await evaluate(`StarportSharedContext.openCitation(${js('#starport-chat='+old.id+'&message='+oldChild.id)})`);
  await check(`document.querySelector(${js(folded)})?.classList.contains("history-highlight")`,'Citations highlight the folded step');
  await screenshot('06-port-legacy-folded',`[data-message-id="${oldRoot.id}"] .wf-card`);
  const quoted=store.message(old.id,'user',null,'请跟进这次旧委派','complete',
    {runRef:{messageId:oldChild.id,label:'引用旧委派'}});
  const answer=store.message(old.id,'assistant','codex','已检查分支引用。');
  const branch=store.branchChat(old.id,answer.id);
  const copies=store.messages(branch.id);
  const copiedRoot=copies.find(row=>row.details?.workflowRun?.kind==='collab');
  const copiedCall=copies.find(row=>row.details?.workflowRun?.kind==='call');
  const copiedQuote=copies.find(row=>row.content===quoted.content);
  assert.equal(copiedQuote.details.runRef.messageId,copiedCall.id);
  await evaluate(`openChat(${js(branch.id)},{includeMessageId:${js(copiedRoot.id)}})`);
  assert.equal(await evaluate(`document.querySelector('[data-message-id="${copiedQuote.id}"] .wf-ref').textContent.trim()`),'Reply to 引用旧委派');
  await evaluate(`document.querySelector('[data-message-id="${copiedQuote.id}"] .wf-ref').click()`);
  await check(`document.querySelector('[data-legacy-message-id="${copiedCall.id}"]')?.classList.contains("wf-flash")`,
    'A branch reference highlights the copied and folded call');
  assert.deepEqual(errors,[]);
});

test('Edge keeps folded collaboration formulas from extending the conversation',
  {skip:!existsSync(edge),timeout:50000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-collab-math-'));
  const registry={list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({}),probe:async()=>({loggedIn:true}),record(){}};
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry});
  t.after(()=>hub.close());
  const {store}=hub;
  const project=store.workbench.create({name:'折叠公式验收',workspace:dir});
  const chat=store.newChat({project_id:project.id,project_bound:1,world_visible:0,workspace:dir,title:'折叠公式验收'});
  const started=new Date().toISOString();
  const paragraphs='这一段说明推导的步骤，并记录每一步使用的条件。\n\n'.repeat(42);
  const wideFormula=Array(70).fill('x^2').join('+');
  const output=paragraphs+'最后得到 $E=mc^2$。\n\n$$\n'+wideFormula+'\n$$';
  const table='| 展开式 | 结果 |\n| --- | --- |\n| $'+String.raw`\underbrace{${wideFormula}}_{n}`+'$ | $y$ |';
  const seat={companionId:'reviewer',companionName:'复核伙伴'};
  store.message(chat.id,'user',null,'请两位伙伴分别检查推导。');
  store.message(chat.id,'assistant',null,'','complete',{workflowRun:{
    id:'exam_math',kind:'exam',trigger:'exam',status:'proposed',title:'公式考场',started,steps:[],
    exam:{instruction:paragraphs+'计算 $a^2+b^2$。\n\n'+table,seats:[seat],paper:{path:dir,files:1}}
  }});
  store.message(chat.id,'assistant',null,'','complete',{workflowRun:{
    id:'collab_math',kind:'collab',collabEngine:'council',trigger:'collab',title:'推导复核',status:'done',started,
    steps:[
      {key:'reviewer',...seat,status:'done',output:'已核对推导的前提。'},
      {key:'writer',companionId:'writer',companionName:'推导伙伴',status:'done',output}
    ]
  }});
  const {evaluate,call,errors}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:760,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:'http://127.0.0.1:'+await hub.listen()});
  await until(()=>evaluate('typeof openChat==="function" && state.chats.length && globalThis.StarportWorkflows?.status==="ready"'),'Desktop boot');
  await evaluate(`openChat(${JSON.stringify(chat.id)})`);
  const card='[data-run-id="collab_math"]';
  const reply=card+' .wf-step:last-of-type .wf-step-output';
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await until(()=>evaluate(`!!document.querySelector(${JSON.stringify(card+' .wf-card-head')})`),'Collaboration header');
  await click(card+' .wf-card-head');
  await until(()=>evaluate(`document.querySelectorAll(${JSON.stringify(reply+' .katex-mathml')}).length===2`),
    'The last reply renders both KaTeX formulas');
  await evaluate('document.fonts.ready.then(() => true)');

  const measureBottom=()=>evaluate(`(() => {
    const conversation=document.querySelector('#conversation');
    const card=document.querySelector(${JSON.stringify(card)});
    const output=document.querySelector(${JSON.stringify(reply)});
    cancelStickToBottom();
    conversation.scrollTo({top:conversation.scrollHeight,behavior:'instant'});
    const outputBottom=output.getBoundingClientRect().bottom;
    return {
      height:conversation.scrollHeight,
      scrollRange:conversation.scrollHeight-conversation.clientHeight,
      atBottom:Math.abs(conversation.scrollHeight-conversation.clientHeight-conversation.scrollTop)<=1,
      bottomGap:conversation.getBoundingClientRect().bottom-card.getBoundingClientRect().bottom,
      padding:parseFloat(getComputedStyle(conversation).paddingBottom),
      clamped:output.classList.contains('clamped'),
      mathBelowOutput:[...output.querySelectorAll('.katex-mathml')].filter(node=>node.getBoundingClientRect().top>outputBottom).length,
      mathContained:[...output.querySelectorAll('.katex-mathml')].every(node=>node.offsetParent && output.contains(node.offsetParent))
    };
  })()`);
  const assertBottom=layout=>{
    assert.ok(layout.scrollRange>0 && layout.atBottom,JSON.stringify(layout));
    assert.ok(Math.abs(layout.bottomGap-layout.padding)<=2,JSON.stringify(layout));
  };
  const folded=await measureBottom();
  assert.equal(folded.clamped,true);
  assert.equal(folded.mathBelowOutput,2);
  assertBottom(folded);
  assert.equal(folded.mathContained,true);

  const toggle=reply+' + .room-text-action';
  await click(toggle);
  const expanded=await measureBottom();
  assert.equal(expanded.clamped,false);
  assert.equal(expanded.mathBelowOutput,0);
  assert.ok(expanded.height>folded.height);
  assertBottom(expanded);
  assert.deepEqual(await evaluate(`(() => {
    const display=document.querySelector(${JSON.stringify(reply+' .katex-display')});
    const conversation=document.querySelector('#conversation');
    const outerWidth=conversation.scrollWidth;
    display.scrollLeft=display.scrollWidth;
    return {
      contained:display.querySelector('.katex-mathml').offsetParent===display,
      localScroll:display.scrollLeft>0,
      outerFits:outerWidth===conversation.clientWidth && outerWidth===conversation.scrollWidth
    };
  })()`),{contained:true,localScroll:true,outerFits:true});

  await click(toggle);
  const refolded=await measureBottom();
  assertBottom(refolded);
  assert.deepEqual(refolded,folded);

  await click('[data-run-id="exam_math"] .wf-exam-task > summary');
  assert.deepEqual(await evaluate(`(() => {
    const task=document.querySelector('.wf-exam-task-body');
    task.scrollTo({top:task.scrollHeight,behavior:'instant'});
    const table=task.querySelector('table');
    table.scrollLeft=table.scrollWidth;
    return {
      contained:task.querySelector('p .katex-mathml').offsetParent===task,
      localScroll:task.scrollTop>0,
      tableScroll:table.scrollLeft>0,
      tableContained:table.querySelector('td:last-child .katex-mathml').offsetParent===table,
      taskFits:task.scrollWidth===task.clientWidth
    };
  })()`),{contained:true,localScroll:true,tableScroll:true,tableContained:true,taskFits:true});
  assertBottom(await measureBottom());
  assert.deepEqual(errors,[]);
});

test('Edge adds and edits collaboration seats with the models shown in the partner menu',
  {skip:!existsSync(edge),timeout:50000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-collab-seat-gear-'));
  const screenshots=process.env.STARPORT_COLLAB_SEAT_GEAR_SCREENSHOTS;
  if(screenshots)await mkdir(screenshots,{recursive:true});
  const registry={list:async()=>['codex','claude','antigravity'].map(id=>({...PROVIDERS[id],installed:true})),
    resolve:()=>({}),probe:async()=>({loggedIn:true}),record(){}};
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry});
  let origin;
  t.after(async()=>{
    await hub.close();
    if(origin)await assert.rejects(fetch(origin,{signal:AbortSignal.timeout(2000)}));
  });
  const {store,workflows}=hub;
  const room=store.workbench.create({name:'席位档位验收',workspace:dir});
  const chat=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:'协作席位档位验收',workspace:dir});
  const chatgpt=workflows.createCompanion({name:'ChatGPT',provider:'codex',gearVersion:2,gears:[
    {id:'sol',name:'sol',model:'gpt-6.2-sol',effort:'medium'},
    {id:'astra',name:'astra',model:'gpt-6.2-astra',effort:'high'}
  ]},{id:'seat_chatgpt'});
  const claude=workflows.createCompanion({name:'Claude',provider:'claude',gearVersion:2,gears:[
    {id:'cc',name:'opus-cc',model:'opus',effort:'high'},
    {id:'agy',name:'opus-agy',provider:'antigravity',model:'claude-opus-5-5-high',effort:'high'}
  ]},{id:'seat_claude'});
  for(const person of [chatgpt,claude])workflows.addMember(room.id,person.id);
  workflows.rememberWorkbenchGear(room.id,claude.id,'agy');
  const {evaluate,call,errors}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  const js=JSON.stringify;
  const check=(expression,label)=>until(()=>evaluate(expression),label);
  const click=selector=>evaluate(`document.querySelector(${js(selector)}).click()`);
  const dialog='dialog[open]';
  const labeledButton=(selector,label)=>evaluate(`[...document.querySelectorAll(${js(selector)})]
    .find(node=>node.innerText.trim()===${js(label)}).click()`);
  const seat=(n,selector)=>`${dialog} .collab-dialog-seat:nth-child(${n}) ${selector}`;
  const trigger=n=>seat(n,'.wf-companion-trigger');
  const model=selector=>evaluate(`document.querySelector(${js(selector)}).querySelector('.wf-choice-model').textContent`);
  const row=name=>`[...document.querySelectorAll(${js(dialog+' [role=option]')})]
    .find(node=>node.querySelector('.wf-choice-name')?.textContent===${js(name)})`;
  const rowModel=name=>evaluate(`${row(name)}.querySelector('.wf-choice-model').textContent`);
  const dialogReady=()=>evaluate(`Promise.allSettled(document.querySelector(${js(dialog)})
    .getAnimations().map(animation=>animation.finished)).then(()=>true)`);
  const choose=async name=>{
    const {x,y,visible}=await evaluate(`(() => {
      const option=${row(name)};
      const bounds=option.getBoundingClientRect();
      const x=bounds.left+bounds.width/2,y=bounds.top+bounds.height/2;
      return {x,y,visible:option.contains(document.elementFromPoint(x,y))};
    })()`);
    assert.ok(visible,`${name} option is clickable`);
    await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
    await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
  };
  const capture=async file=>{
    if(!screenshots)return;
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true});
    await writeFile(join(screenshots,file+'.png'),Buffer.from(data,'base64'));
  };
  origin='http://127.0.0.1:'+await hub.listen();
  t.diagnostic('Isolated hub '+origin);
  await call('Page.navigate',{url:origin});
  await check('typeof openChat==="function" && typeof state!=="undefined" && state.chats.length && globalThis.StarportWorkflows?.data?.collaborations?.length','Desktop boot');
  await evaluate(`openChat(${js(chat.id)})`);
  await evaluate("applyLanguage('zh')");
  await check("!!document.querySelector('#tab-btn-desks')",'Collaboration tab');
  await click('#tab-btn-desks');
  await check("!!document.querySelector('#agent-desks-panel [data-collab-id=builtin_erwin_levi]')",'Global collaboration row');
  await evaluate(`StarportWorkflows.openCollabMount({chatId:${js(chat.id)},collabId:'builtin_erwin_levi'})`);
  await check(`!!document.querySelector(${js(dialog+' .template-toolbar-row select')})`,'Add dialog');
  await evaluate(`(() => {
    const template=document.querySelector(${js(dialog+' .template-toolbar-row select')});
    template.value='builtin_erwin_levi';
    template.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await dialogReady();
  await click(trigger(1));
  assert.equal(await rowModel('ChatGPT'),'gpt-6.2-sol');
  await click(trigger(1));
  workflows.rememberWorkbenchGear(room.id,chatgpt.id,'astra');
  workflows.broadcast('directGear');
  await check(`StarportWorkflows.data.lastDirectGearIds?.[${js(room.id)}]?.[${js(chatgpt.id)}]==='astra'`,'Recent gear arrived via live sync');
  await click(trigger(1));
  assert.equal(await rowModel('ChatGPT'),'gpt-6.2-astra');
  await capture('01-add-chatgpt-astra-menu');
  await choose('ChatGPT');
  assert.equal(await model(trigger(1)),'gpt-6.2-astra');
  await click(trigger(2));
  assert.equal(await rowModel('Claude'),'claude-opus-5-5-high');
  await choose('Claude');
  assert.equal(await model(trigger(2)),'claude-opus-5-5-high');
  await capture('02-add-actual-seat-models');
  await click(dialog+' button[type=submit]');
  await check("!!document.querySelector('#agent-desks-panel .collab-sidebar-seat') && !document.querySelector('dialog[open]')",'Collaboration saved');
  const seatGears=()=>workflows.collaborationStore.mount(chat.id).seatGears;
  assert.deepEqual(seatGears(),{erwin:{mode:'preset',gearId:'astra'},levi:{mode:'preset',gearId:'agy'}});
  const settings=()=>evaluate(`StarportWorkflows.openCollabMount({chatId:${js(chat.id)},collabId:'builtin_erwin_levi'})`);
  await settings();
  await dialogReady();
  assert.equal(await model(trigger(1)),'gpt-6.2-astra');
  assert.equal(await model(trigger(2)),'claude-opus-5-5-high');
  await click(seat(1,'.collab-gear-button'));
  await evaluate(`[...document.querySelectorAll(${js(seat(1,'.collab-gear-option'))})]
    .find(node=>node.innerText.includes('gpt-6.2-sol')).click()`);
  await click(trigger(1));
  assert.equal(await evaluate(`${row('ChatGPT')}.getAttribute('aria-selected')`),'true');
  assert.equal(await rowModel('ChatGPT'),await model(trigger(1)));
  assert.equal(await model(trigger(1)),'gpt-6.2-sol');
  await capture('03-settings-checked-sol');
  await choose('ChatGPT');
  await click(trigger(2));
  assert.equal(await rowModel('ChatGPT'),'gpt-6.2-astra');
  await choose('Claude');
  await click(dialog+' button[type=submit]');
  await check("!document.querySelector('dialog[open]')",'Seat settings saved');
  assert.deepEqual(seatGears(),{erwin:{mode:'preset',gearId:'sol'},levi:{mode:'preset',gearId:'agy'}});
  await settings();
  await dialogReady();
  assert.equal(await model(trigger(1)),'gpt-6.2-sol');
  assert.equal(await model(trigger(2)),'claude-opus-5-5-high');
  await capture('04-settings-reopened');
  assert.deepEqual(errors,[]);
});

test('Edge resends edited messages through the currently selected conversation target',
  {skip:!existsSync(edge),timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-edit-collab-edge-'));
  const screenshots=process.env.STARPORT_EDIT_RESEND_SCREENSHOTS;
  const registry={list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({command:process.execPath}),
    probe:async()=>({loggedIn:true,nativeAutoReview:true}),models:async()=>({models:[]}),record(){}};
  const launches=[];
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry,implementations:{codex:async({prompt,contextTools,emit})=>{
    launches.push(prompt);
    const seat=prompt.includes('位置是「艾尔文')?'levi':prompt.includes('位置是「总指挥」')?'builder':null;
    if(seat){
      const {callId}=await contextTools.call('starport_companion_call',{companion:seat,task:'执行隔离测试任务'});
      const result=await contextTools.call('starport_companion_wait',{callId,seconds:3});
      assert.equal(result.status,'done',JSON.stringify(result));
    }
    emit({type:'final-answer',text:seat?'协作任务完成':'伙伴回复完成'});
  }}});
  t.after(()=>hub.close());
  const {store,runner,workflows}=hub;
  const room=store.workbench.create({name:'编辑重发验收',workspace:dir});
  const lead=workflows.createCompanion({model:'fixture-model',name:'指挥伙伴',avatar:'🧭',provider:'codex'},{id:'edit_lead'}).id;
  const worker=workflows.createCompanion({model:'fixture-model',name:'执行伙伴',avatar:'⚙️',provider:'codex'},{id:'edit_worker'}).id;
  const templates={
    builtin_erwin_levi:{name:'艾尔文和里维',assignments:{erwin:lead,levi:worker}},
    builtin_all_hands:{name:'伙计们！出动！',assignments:{commander:lead,builder:worker}},
    chat:{name:'对话'}
  };
  const {evaluate,call}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  await call('Page.navigate',{url:'http://127.0.0.1:'+await hub.listen()});
  await until(()=>evaluate('typeof openChat==="function" && state.loaded && globalThis.StarportWorkflows?.status==="ready"'),'Desktop boot');
  await evaluate("applyLanguage('zh'); document.querySelector('.first-theme-dialog [data-theme-choice=sea]')?.click()");
  await until(()=>evaluate("!document.querySelector('.first-theme-dialog[open]')"),'Theme chooser dismissed');
  const js=JSON.stringify;
  const capture=async name=>{
    if(!screenshots)return;
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true});
    await writeFile(join(screenshots,name+'.png'),Buffer.from(data,'base64'));
  };
  for(const [mode,{name,assignments}] of Object.entries(templates)){
    for(const middle of [false,true]){
      await t.test(name+(middle?' · 中间消息':' · 最后一条用户消息'),async()=>{
        const chat=store.newChat({options:{codex:{model:'fixture-model'}},project_id:room.id,project_bound:1,world_visible:0,title:name+' · 编辑重发',workspace:dir,provider:'codex'});
        store.setSetting('world.chatCompanions',{...store.setting('world.chatCompanions',{}),[chat.id]:lead});
        if(assignments)workflows.saveCollabMount(chat.id,{collabId:mode,assignments});
        const kept=store.message(chat.id,'user','codex','应当保留的上下文');
        const target=store.message(chat.id,'user','codex','编辑前的原消息');
        const discarded=[store.message(chat.id,'assistant','codex','编辑前的原回复')];
        if(middle){
          const oldMode=mode==='builtin_all_hands'?'builtin_erwin_levi':'builtin_all_hands';
          const mount=workflows.saveCollabMount(chat.id,{collabId:oldMode,assignments:templates[oldMode].assignments});
          const old=await workflows.runCollab(chat.id,{mountId:mount.id,text:'应该截断的旧协作'});
          await workflows.runs.get(old.run)?.promise;
          discarded.push(old.user,old.message);
        }
        await evaluate(`(async()=>{await StarportWorkflows.load({fresh:true}); await openChat(${js(chat.id)});})()`);
        await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
        await evaluate(`(() => {
          if(state.chat.id!==${js(chat.id)})throw Error("Wrong conversation");
          document.querySelector('.room-mode-trigger').click();
          const option=[...document.querySelectorAll('.room-mode-popover [role=option]')].find(node=>node.dataset.choiceId===${js(mode)});
          if(!option)throw Error('Missing conversation target: '+${js(name)});
          option.click();
          const selected=StarportAgentsRoom.selectedCollabMount(state.chat.id)?.collabId || "chat";
          if(selected!==${js(mode)})throw Error("Selected "+selected+" in "+state.chat.id);
          document.querySelector('[data-message-id="'+${js(target.id)}+'"] .message-edit').click();
          const area=document.querySelector('.message-edit-form textarea');
          area.value='保存并重发后的内容';
          area.dispatchEvent(new Event('input',{bubbles:true}));
          const parseChatTarget = snapshotChatTarget;
          if (${js(!!assignments)}) snapshotChatTarget = () => { throw new Error('请选择模型'); };
          try { document.querySelector('.message-edit-form [type=submit]').click(); }
          finally { snapshotChatTarget = parseChatTarget; }
        })()`);
        await until(()=>evaluate(`state.chat.id===${js(chat.id)} && !document.querySelector('.message-edit-form') &&
          document.querySelector('#messages').innerText.includes('保存并重发后的内容') &&
          !document.querySelector('[data-message-id="'+${js(target.id)}+'"]')`),'Edited suffix visible');
        await until(()=>!runner.active.has(chat.id)&&!workflows.busy(chat.id),'Replacement finished');
        const rows=store.messages(chat.id);
        const cards=rows.filter(row=>row.details?.workflowRun);
        const shouldCollab=!!assignments;
        assert.equal(cards.length,shouldCollab?1:0);
        if(shouldCollab){
          const card=cards[0].details.workflowRun;
          assert.equal(card.collabId,mode);
          assert.equal(card.status,'done',JSON.stringify(card));
          assert.equal(card.userMessageId,rows[1].id);
          assert.ok(card.steps.some(step=>step.callId&&step.status==='done'));
        }else assert.equal(rows.at(-1).details.replyAuthor.id,lead);
        assert.equal(rows[0].id,kept.id);
        assert.deepEqual(rows.filter(row=>row.role==='user').map(row=>row.content),[kept.content,'保存并重发后的内容']);
        assert.ok(discarded.every(old=>rows.every(row=>row.id!==old.id)));
        const prompt=launches.findLast(text=>text.includes('保存并重发后的内容')&&text.includes(kept.content));
        assert.ok(prompt,'The replacement run sees the retained prefix');
        assert.doesNotMatch(prompt,/编辑前的原消息|编辑前的原回复|应该截断的旧协作/);
        await until(()=>evaluate(`document.querySelectorAll('#messages .wf-card').length===${cards.length} &&
          ${js(discarded.map(row=>row.id))}.every(id=>!document.querySelector('[data-message-id="'+id+'"]')) &&
          !state.run && !state.collabRunning && !state.workflowRunning`),'No stale cards or running state');
        await capture('after-'+mode+(middle?'-middle':'-last'));
      });
    }
  }
});
