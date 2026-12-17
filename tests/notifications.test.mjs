import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, ROOT } from '../src/server.mjs';
import { excerpt, chimeWav, Notifications, QUESTION_CHIME } from '../src/notifications.mjs';

const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true,nativeAutoReview:true}),models:async()=>({models:[]}),record(){},list:async()=>[]};
const until=async check=>{for(let i=0;i<400;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}throw Error('Fixture did not reach expected state');};
const gate=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:()=>resolve()};};

test('popup text is a short plain summary of the Markdown reply',()=>{
  assert.equal(excerpt('**闭合误差**已经算完：在 $L=64$ 时误差降到 $3.2\\times10^{-3}$，$\\epsilon$ 很小。'),'闭合误差已经算完：在 L=64 时误差降到 3.2×10⁻³，ϵ 很小。');
  assert.equal(excerpt('# 结果\n\n- 第一项 `fit.py`\n- 见 [文档](http://example.com)\n\n```python\nprint(1)\n```\n$$E=mc^2$$\n完成 *好*'),'结果 第一项 fit.py 见 文档 [code] [formula] 完成 好');
  assert.equal(excerpt('```js\nconsole.log(1)\n```','120','en'),'[code]');
  const long=excerpt('长'.repeat(300));
  assert.equal([...long].length,120);assert.ok(long.endsWith('…'));
});

test('the chime is a short, quiet WAV',()=>{
  const wav=chimeWav();
  assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.toString('ascii',8,12),'WAVE');
  const rate=wav.readUInt32LE(24),samples=(wav.length-44)/2;
  assert.ok(samples/rate>0.4&&samples/rate<0.8,'about half a second');
  let peak=0;for(let i=44;i<wav.length;i+=2)peak=Math.max(peak,Math.abs(wav.readInt16LE(i)));
  assert.ok(peak>0.1*32767&&peak<0.3*32767,'audible but well below full scale');
  assert.ok(Math.abs(wav.readInt16LE(wav.length-2))<200,'ends without a click');
});

async function fixture({language='zh',native=true,implementations,hubOptions={muteAlerts:false}}={}){
  const dataDir=await mkdtemp(join(tmpdir(),'starport-notify-')),holds=new Map();
  const notifier={available:native,shown:[],audio:[],previews:[],dismissed:0,
    show(item,sound){this.shown.push(item);this.audio.push(sound);},preview(sound){this.previews.push(sound);},
    dismiss(){this.dismissed++;},close(){}};
  // Fresh sessions receive the request in section 1. Native continuations append it at the end.
  const codex=async({emit,prompt:full,signal})=>{
    const prompt=full.match(/^## 1 最新用户请求[^\n]*\n([^\n]*)/m)?.[1]??full.slice(-60);
    if(prompt.includes('等一等')){const hold=gate();holds.set(prompt.match(/等一等(\w+)/)[1],hold);await Promise.race([hold.promise,new Promise(r=>signal.addEventListener('abort',r))]);}
    if(signal.aborted)throw Object.assign(new Error('已停止'),{canceled:true});
    if(prompt.includes('失败'))throw new Error('模拟的工具错误：python fit.py 返回 1');
    const text='**闭合误差**已经算完，宏观层基本自洽。';emit({type:'replace',text});emit({type:'final-answer',text});
  };
  const hub=createHub({port:0,dataDir,registry,implementations:{codex,...implementations},notifier,...hubOptions});
  if(language)hub.notifications.report('fixture-language',{language});
  const port=await hub.listen(),base='http://127.0.0.1:'+port,headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};
  const api=async(path,method='GET',data)=>{const response=await fetch(base+'/api'+path,{method,headers,body:data?JSON.stringify(data):undefined});return {status:response.status,data:await response.json()};};
  const room=hub.store.group('科研');
  const chat=hub.store.newChat({group_id:room.id,provider:'codex',workspace:dataDir,title:'计算衍生论',options:{codex:{model:'fixture-model'}}});
  const other=hub.store.newChat({provider:'codex',workspace:dataDir,title:'拓扑序数值验证',options:{codex:{model:'fixture-model'}}});
  // An open page: its event stream, and what it reports about itself.
  const page=async(client)=>{
    const controller=new AbortController(),response=await fetch(base+'/api/events?client='+client,{headers,signal:controller.signal});
    const reader=response.body.getReader(),decoder=new TextDecoder();let text='';
    (async()=>{try{for(;;){const {value,done}=await reader.read();if(done)break;text+=decoder.decode(value);}}catch{}})();
    await until(()=>hub.notifications.live().length>0);
    return {get text(){return text;},report:data=>api('/presence','POST',{client,...data}),close:()=>controller.abort()};
  };
  const run=async(id,text)=>{const started=await hub.runner.start(id,text);await started.done.catch(()=>{});await until(()=>!hub.runner.active.has(id));return started;};
  const audio=(query,extraHeaders)=>fetch(base+'/api/notifications/sound?'+new URLSearchParams(query),{headers:{...headers,...extraHeaders}});
  return {hub,notifier,api,audio,chat,other,page,run,holds,dataDir,async close(){await hub.close();await rm(dataDir,{recursive:true,force:true});}};
}

test('STARPORT_MUTE_ALERTS disables native delivery and broadcasts silent alerts',async()=>{
  const saved=process.env.STARPORT_MUTE_ALERTS;
  try{
    for(const muted of [true,false]){
      if(muted)process.env.STARPORT_MUTE_ALERTS='1';
      else delete process.env.STARPORT_MUTE_ALERTS;
      const f=await fixture({hubOptions:{nativeNotifications:true}});
      let page;
      try{
        page=await f.page('mute-alerts-test');
        const updated=await f.api('/notifications','PUT',{sound:true});
        assert.equal(updated.data.sound,!muted);
        assert.equal(updated.data.native,!muted);
        assert.equal(f.hub.notifications.settings().sound,true);
        await f.run(f.chat.id,'Finish in the background');
        await until(()=>page.text.includes('event: notification\n'));
        const event=JSON.parse(page.text.match(/event: notification\ndata: (.+)/)[1]);
        assert.equal(event.sound,!muted);
        assert.equal(event.native,!muted);
        assert.equal(event.soundRevision,muted?null:'classic-complete-1');
        assert.equal(f.notifier.shown.length,muted?0:1);
        const preview=await f.api('/notifications/sound/complete/preview','POST',{});
        assert.equal(preview.status,muted?409:200);
        assert.equal(f.notifier.previews.length,muted?0:1);
      }finally{page?.close();await f.close();}
    }
  }finally{
    if(saved===undefined)delete process.env.STARPORT_MUTE_ALERTS;
    else process.env.STARPORT_MUTE_ALERTS=saved;
  }
});

test('new installations notify in English and retain an explicit Chinese preference',async()=>{
  const f=await fixture({language:null});
  try{
    assert.equal(f.hub.notifications.look.language,'en');
    await f.run(f.chat.id,'A fresh installation');
    assert.equal(f.notifier.shown[0].language,'en');
    assert.equal(f.notifier.shown[0].state,'Done');
    f.hub.notifications.report('fixture-language',{language:'zh'});
    const restored=new Notifications({store:f.hub.store});
    assert.equal(restored.look.language,'zh');
  }finally{await f.close();}
});

test('a finished task reports its chat, room and result, plays the chime and flashes the taskbar',async()=>{
  const f=await fixture();
  try{
    await f.run(f.chat.id,'自洽闭合误差最小是什么意思？');
    assert.equal(f.notifier.shown.length,1);
    const item=f.notifier.shown[0];
    assert.equal(item.chatId,f.chat.id);assert.equal(item.title,'计算衍生论');assert.equal(item.source,'星港 · 科研');
    assert.equal(item.state,'已完成');assert.equal(item.tone,'complete');assert.equal(item.body,'闭合误差已经算完，宏观层基本自洽。');
    assert.equal(item.sound,true);assert.equal(item.flash,true,'no Starport window is in front');
    assert.equal(item.theme,'sea');assert.equal(item.language,'zh');

    await f.run(f.other.id,'这一步会失败');
    const failed=f.notifier.shown[1];
    assert.equal(failed.tone,'error');assert.equal(failed.state,'出错了');assert.equal(failed.source,'星港');
    assert.match(failed.body,/模拟的工具错误/);
  }finally{await f.close();}
});

test('nothing is shown for the chat in front of the user, a stopped task, a desk run, or while do-not-disturb is on',async()=>{
  const f=await fixture();
  try{
    const page=await f.page('page-watching-1');
    await page.report({focused:true,visible:true,chatId:f.chat.id,theme:'port',language:'zh'});
    await f.run(f.chat.id,'看着它完成');
    assert.equal(f.notifier.shown.length,0,'the user is looking at this chat');

    await f.run(f.other.id,'另一个对话');
    assert.equal(f.notifier.shown.length,1,'another chat still notifies');
    assert.equal(f.notifier.shown[0].flash,false,'Starport is already in front, so the taskbar stays calm');
    assert.equal(f.notifier.shown[0].theme,'port','the popup follows the page theme');

    await page.report({focused:false,visible:true,chatId:f.chat.id});
    await f.run(f.chat.id,'切走以后完成');
    assert.equal(f.notifier.shown.length,2,'a page in the background does not count as watching');
    assert.equal(f.notifier.shown[1].flash,true);

    await page.report({focused:true,visible:true,chatId:f.chat.id});
    page.close();
    await until(()=>f.hub.notifications.live().length===0);
    await f.run(f.chat.id,'窗口关掉以后完成');
    assert.equal(f.notifier.shown.length,3,'a closed window never keeps notifications quiet');

    const started=await f.hub.runner.start(f.other.id,'等一等stop');
    await until(()=>f.holds.has('stop'));
    await f.hub.runner.stop(f.other.id);await started.done.catch(()=>{});
    await until(()=>!f.hub.runner.active.has(f.other.id));
    assert.equal(f.notifier.shown.length,3,'a stop the user pressed is not news');

    const desk=f.hub.store.newChat({provider:'codex',workspace:process.cwd(),title:'[工位] 甲',options:{codex:{model:'fixture-model'},desk:{parentChatId:f.chat.id}}});
    const deskRun=await f.hub.runner.start(desk.id,'工位任务',[],{desk:true});await deskRun.done;
    await until(()=>!f.hub.runner.active.has(desk.id));
    assert.equal(f.notifier.shown.length,3,'workflow desks report through their run card');

    assert.equal((await f.api('/notifications','PUT',{enabled:'no'})).status,400);
    const off=await f.api('/notifications','PUT',{enabled:false});
    assert.deepEqual(off.data,{...f.hub.notifications.status(),enabled:false,sound:true,native:true});
    assert.equal(f.notifier.dismissed,1,'turning on do-not-disturb clears popups on screen');
    await f.run(f.chat.id,'勿扰时完成');
    assert.equal(f.notifier.shown.length,3);
    assert.deepEqual((await f.api('/notifications')).data,{...off.data,open:null},'the setting survives');

    await f.api('/notifications','PUT',{enabled:true,sound:false});
    await f.run(f.chat.id,'静音时完成');
    assert.equal(f.notifier.shown.length,4);assert.equal(f.notifier.shown[3].sound,false);
  }finally{await f.close();}
});

test('queued messages notify once, after the last reply',async()=>{
  const f=await fixture();
  try{
    const first=await f.hub.runner.start(f.chat.id,'等一等first');
    await until(()=>f.holds.has('first')&&f.hub.runner.state(f.chat.id)?.id);
    f.hub.runner.enqueue(f.chat.id,{text:'接着第二条',clientId:'queued-1',runId:first.id});
    f.holds.get('first').resolve();await first.done;
    await until(()=>f.notifier.shown.length>0&&!f.hub.runner.active.has(f.chat.id));
    await new Promise(r=>setTimeout(r,50));
    assert.equal(f.notifier.shown.length,1);
    assert.equal(f.hub.store.messages(f.chat.id).filter(m=>m.role==='assistant').length,2);
  }finally{await f.close();}
});

test('a workflow run notifies once with its label and last result, unless it was stopped',async()=>{
  const f=await fixture();
  try{
    const run=f.hub.workflows.createRun(f.chat,{kind:'adhoc',title:'点名 甲',trigger:'dispatch',status:'running',plan:null});
    run.card.details.workflowRun.steps.push({output:'**结论**：闭合成立',error:'',verify:false});
    f.hub.workflows.finish(run);
    assert.equal(f.notifier.shown.length,1);
    assert.equal(f.notifier.shown[0].body,'点名 甲：结论：闭合成立');assert.equal(f.notifier.shown[0].state,'已完成');assert.equal(f.notifier.shown[0].kind,'workflow');

    const failed=f.hub.workflows.createRun(f.chat,{kind:'workflow',title:'工作流「验证」',trigger:'manual',plan:null});
    failed.card.details.workflowRun.status='failed';failed.card.details.workflowRun.notes.push('伙伴不可用');
    f.hub.workflows.finish(failed);
    assert.equal(f.notifier.shown[1].tone,'error');assert.equal(f.notifier.shown[1].state,'运行失败');assert.equal(f.notifier.shown[1].body,'工作流「验证」：伙伴不可用');

    const stopped=f.hub.workflows.createRun(f.chat,{kind:'adhoc',title:'点名 乙',trigger:'dispatch',plan:null});
    stopped.stopped=true;f.hub.workflows.finish(stopped);
    assert.equal(f.notifier.shown.length,2);
  }finally{await f.close();}
});

test('ordinary, workflow and queue dispatch use one completion decision per run',async t=>{
  const f=await fixture();
  t.after(()=>{f.holds.get('next')?.resolve();return f.close();});
  const {runner,workflows,notifications}=f.hub,chatId=f.chat.id;
  const root=workflows.createRun(f.chat,{kind:'adhoc',title:'点名 甲',plan:null});
  runner.enqueue(chatId,{text:'等一等next',clientId:'notification-sequence'});
  workflows.finish(root);
  await until(()=>f.holds.has('next'));
  assert.equal(notifications.completionEvents.get(root.id).decision,'queue-continuing');
  workflows.finish(root);
  assert.equal(f.notifier.shown.length,0);
  const run=runner.active.get(chatId);
  f.holds.get('next').resolve();
  await run.done;
  assert.deepEqual(f.notifier.shown.map(({id,soundKind})=>[id,soundKind]),[[run.id,'complete']]);
  notifications.finished({chatId,completionId:run.id,status:'error'});
  assert.equal(f.notifier.shown.length,1,'the same terminal event cannot change tone or play again');

  const failed=workflows.createRun(f.chat,{kind:'workflow',title:'验收',plan:null,status:'verify-failed'});
  runner.enqueue(chatId,{text:'需手动发送',clientId:'after-verification'});
  workflows.finish(failed);
  assert.equal(f.hub.store.queue.list(chatId)[0].state,'held');
  assert.equal(f.notifier.shown.at(-1).soundKind,'error');
  assert.equal(f.notifier.shown.at(-1).state,'验收未通过');
});

for(const outcome of ['done','failed','partial','stopped']){
  test(`a real @ round settles all named desks before notifying (${outcome})`,async t=>{
    const slow=gate(),entered=gate();
    const f=await fixture({implementations:{
      codex:async({emit})=>{
        if(outcome==='failed'||outcome==='partial')throw Error('甲运行失败');
        emit({type:'replace',text:'甲完成'});
      },
      claude:async({emit,signal})=>{
        entered.resolve();
        await Promise.race([slow.promise,new Promise(r=>signal.addEventListener('abort',r,{once:true}))]);
        if(outcome==='failed')throw Error('乙运行失败');
        emit({type:'replace',text:'乙完成'});
      }
    }});
    t.after(()=>{slow.resolve();return f.close();});
    const {workflows}=f.hub;
    for(const [id,name,provider] of [['a','甲','codex'],['b','乙','claude']]){
      workflows.createCompanion({name,provider,model:'fixture-model',...(provider==='deepseek'?{service:'deepseek-account'}:{})},{id});workflows.addMember(f.chat.group_id,id);
    }
    const started=await workflows.dispatch(f.chat.id,{text:'@甲 核对 @乙 复核'});
    const run=workflows.runs.get(started.message.details.workflowRun.id);
    await entered.promise;
    assert.equal(f.notifier.shown.length,0);
    if(outcome==='stopped')workflows.stopRun(run.id);
    slow.resolve();
    await run.promise;
    assert.deepEqual(f.notifier.shown.map(({state,soundKind})=>[state,soundKind]),{
      done:[['已完成','complete']],failed:[['运行失败','error']],partial:[['部分未完成','error']],stopped:[]
    }[outcome]);
  });
}

for(const outcome of ['done','failed','partial','stopped']){
  test(`a collaboration notifies from its root after partner calls settle (${outcome})`,async t=>{
    const working=gate(),release=gate();
    const f=await fixture({implementations:{codex:async({contextTools,signal,emit})=>{
      if(contextTools?.definitions.some(tool=>tool.name==='starport_companion_call')){
        if(outcome==='failed')throw Error('指挥席失败');
        for(let i=0;i<(outcome==='partial'?3:1);i++){
          const {callId}=await contextTools.call('starport_companion_call',{companion:'levi',task:'实现'});
          await contextTools.call('starport_companion_wait',{callId,seconds:5});
        }
      }else{
        working.resolve();
        await Promise.race([release.promise,new Promise(r=>signal.addEventListener('abort',r,{once:true}))]);
        if(outcome==='partial')throw Error('执行席失败');
      }
      emit({type:'replace',text:'已交付'});
    }}});
    t.after(()=>{release.resolve();return f.close();});
    const {workflows}=f.hub,chatId=f.chat.id;
    for(const [id,name] of [['lead','指挥'],['worker','执行']]){
      workflows.createCompanion({name,provider:'codex',model:'fixture-model'},{id});workflows.addMember(f.chat.group_id,id);
    }
    const path='/chats/'+chatId+'/collab';
    const mount=await f.api(path,'PUT',{collabId:'builtin_erwin_levi',assignments:{erwin:'lead',levi:'worker'}});
    assert.equal(mount.status,200);
    const started=await f.api(path+'/run','POST',{text:'隔离协作验证'});
    assert.equal(started.status,202);
    const run=workflows.runs.get(started.data.run);
    if(outcome!=='failed'){
      await working.promise;
      assert.equal(f.notifier.shown.length,0,'worker desk is still active');
      if(outcome==='stopped')workflows.stopRun(run.id);
      release.resolve();
    }
    await run?.promise;
    assert.deepEqual(f.notifier.shown.map(({id,state,soundKind})=>[id,state,soundKind]),{
      done:[[started.data.run,'已完成','complete']],failed:[[started.data.run,'运行失败','error']],
      partial:[[started.data.run,'部分未完成','error']],stopped:[]
    }[outcome]);
  });
}

test('a queued target that fails to start produces just one failure alert',async t=>{
  const f=await fixture();
  t.after(()=>{f.holds.get('before')?.resolve();return f.close();});
  const {runner,store}=f.hub,chatId=f.chat.id;
  const first=await runner.start(chatId,'等一等before');
  await until(()=>f.holds.has('before'));
  const queued=runner.enqueue(chatId,{text:'要续跑',clientId:'notification-start-failure'}).queued;
  store.db.prepare('UPDATE queued_messages SET provider=? WHERE id=?').run('unavailable-fixture',queued.id);
  f.holds.get('before').resolve();
  await first.done;
  await until(()=>f.notifier.shown.length>0&&!runner.waiting(chatId));
  assert.equal(store.queue.list(chatId)[0].state,'held');
  assert.deepEqual(f.notifier.shown.map(({soundKind,state})=>[soundKind,state]),[['error','出错了']]);
});

test('finishing during a steer waits for the draft update before advancing the queue',async t=>{
  const turn=gate(),steered=gate(),commit=gate(),ready=gate();
  const f=await fixture({implementations:{codex:async({goalObjective,emit,setControl})=>{
    if(goalObjective==='初始任务'){
      setControl({inputMode:'steer',steer:async()=>{turn.resolve();return {delivery:'accepted'};}});
      ready.resolve();
      await turn.promise;
    }
    emit({type:'replace',text:goalObjective+' 完成'});
  }}});
  t.after(()=>{turn.resolve();commit.resolve();return f.close();});
  const {runner,notifications}=f.hub,chatId=f.chat.id;
  const first=await runner.start(chatId,'初始任务');
  await ready.promise;
  const draft=runner.enqueue(chatId,{text:'引导',clientId:'notification-race-steer'}).queued;
  runner.enqueue(chatId,{text:'最后一轮',clientId:'notification-race-next'});
  const guidance=runner.guidance.bind(runner);
  runner.guidance=async(...args)=>{
    const result=await guidance(...args);
    steered.resolve();
    await commit.promise;
    return result;
  };
  const steering=runner.steerQueued(chatId,draft.id,{revision:draft.revision,runId:first.id});
  await steered.promise;
  assert.equal(runner.active.get(chatId)?.id,first.id);
  assert.equal(f.notifier.shown.length,0);
  commit.resolve();
  await steering;
  await first.done;
  await until(()=>f.notifier.shown.length>0&&!runner.waiting(chatId));
  assert.equal(notifications.completionEvents.get(first.id).decision,'queue-continuing');
  assert.deepEqual(f.notifier.shown.map(({body})=>body),['最后一轮 完成']);
});

test('a browser fallback goes to just one page, with no history on reconnect',async t=>{
  const f=await fixture({native:false});
  t.after(()=>f.close());
  const first=await f.page('page-fallback-a'),second=await f.page('page-fallback-b');
  t.after(()=>{first.close();second.close();});
  await first.report({visible:true,focused:false});
  await second.report({visible:true,focused:true,chatId:f.other.id});
  const run=await f.run(f.chat.id,'完成');
  await until(()=>second.text.includes('event: notification\ndata: '));
  assert.equal(first.text.includes('event: notification\ndata: '),false);
  assert.match(second.text,new RegExp('"id":"'+run.id+'"'));
  second.close();
  const reconnected=await f.page('page-fallback-b');
  t.after(()=>reconnected.close());
  await f.api('/chats/'+f.chat.id);
  await f.api('/notifications');
  assert.equal(reconnected.text.includes('event: notification\ndata: '),false);
});

test('an @-message notifies once everyone named is done, not when 主模型 finishes its own part',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'starport-notify-dispatch-')),companionDone=gate();
  const notifier={available:true,shown:[],show(item){this.shown.push(item);},dismiss(){},close(){}};
  const reply=(emit,text)=>{emit({type:'replace',text});emit({type:'final-answer',text});};
  const implementations={
    codex:async({emit})=>{
      await companionDone.promise;reply(emit,'我负责：查资料\n资料：42');
    },
    claude:async({emit})=>reply(emit,'主模型汇总完成')};
  const hub=createHub({port:0,dataDir,registry,implementations,notifier,muteAlerts:false});
  t.after(()=>{companionDone.resolve();return hub.close();});
  await hub.listen();
  const {store,workflows}=hub,room=store.group('点名室');workflows.deskPollMs=20;
  workflows.createCompanion({name:'甲',avatar:'🦉',provider:'codex',model:'fixture-model'},{id:'a'});workflows.addMember(room.id,'a');
  const chat=store.newChat({group_id:room.id,provider:'claude',workspace:dataDir,title:'汇总',options:{claude:{model:'fixture-model'}}});
  const sent=await workflows.dispatch(chat.id,{text:'@甲 查资料 @主模型 同时汇总'});
  const step=who=>store.messageById(chat.id,sent.message.id).details.workflowRun.steps.find(s=>s.companionId===who);
  await until(()=>step('main')?.status==='done'&&!hub.runner.active.has(chat.id));
  assert.equal(step('a').status,'running');
  assert.equal(notifier.shown.length,0,'甲 is still at work');
  assert.equal(store.chat(chat.id).last_assistant_id,sent.message.id);
  assert.equal(store.chat(chat.id).unread,false);
  companionDone.resolve();
  await until(()=>!workflows.runs.size);
  assert.equal(notifier.shown.length,1);
  assert.equal(store.chat(chat.id).unread,true);
  assert.equal(notifier.shown[0].kind,'workflow');assert.equal(notifier.shown[0].chatId,chat.id);assert.match(notifier.shown[0].body,/^点名 /);
});

for(const outcome of ['background','child-failed','watching','stopped']){
  test(`a standalone turn owns the status and alert of nested companion calls (${outcome})`,async t=>{
    const callsSettled=gate(),allowMainEnd=gate(),stopChildStarted=gate();
    const delegate=async(contextTools,companion,signal)=>{
      const {callId}=await contextTools.call('starport_companion_call',{companion,task:'读取样例'});
      let result;
      do result=await contextTools.call('starport_companion_wait',{callId,seconds:1});
      while(result.status==='running'&&!signal.aborted);
      return result;
    };
    const f=await fixture({implementations:{
      claude:async({contextTools,emit,signal})=>{
        if(outcome==='stopped'){
          await contextTools.call('starport_companion_call',{companion:'执行',task:'等候停止'});
          if(!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
          return;
        }
        const result=await delegate(contextTools,'执行',signal);
        assert.equal(result.status,outcome==='child-failed'?'failed':'done',result.error);
        callsSettled.resolve();
        await allowMainEnd.promise;
        emit({type:'final-answer',text:'发起者的最终回复'});
      },
      codex:async({contextTools,emit,signal})=>{
        if(outcome==='stopped'){
          stopChildStarted.resolve();
          await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
          return;
        }
        const result=await delegate(contextTools,'复核',signal);
        assert.equal(result.status,'failed');
        if(outcome==='child-failed')throw new Error('执行席运行失败');
        emit({type:'final-answer',text:'执行席的回复'});
      },
      deepseek:async()=>{throw new Error('复核席运行失败');}
    }});
    const page=await f.page('page-companion-calls');
    t.after(async()=>{page.close();allowMainEnd.resolve();await f.close();});
    const {store,runner,workflows,notifications}=f.hub;
    const checker=workflows.createCompanion({name:'复核',provider:'deepseek',model:'fixture-model',service:'deepseek-account',callTargets:[]});
    const worker=workflows.createCompanion({name:'执行',provider:'codex',model:'fixture-model',callTargets:[checker.id]});
    const lead=workflows.createCompanion({name:'发起',provider:'claude',model:'fixture-model',callTargets:[worker.id]});
    const chat=store.newChat({title:'搭档回归',provider:'claude',workspace:f.dataDir,options:{claude:{model:'fixture-model'}}});
    await page.report({focused:true,visible:true,chatId:outcome==='watching'?chat.id:f.other.id});
    const turn=await runner.start(chat.id,'请调用伙伴检查搭档调用',[],{companionId:lead.id});
    if(outcome==='stopped')await stopChildStarted.promise;
    else await Promise.race([callsSettled.promise,turn.done]);
    const readStatus=async()=> (await f.api('/live?chatId='+chat.id)).data;
    const progress=await readStatus();
    assert.equal(progress.chat.last_assistant_id,turn.assistant.id);
    assert.equal(progress.chat.last_assistant_status,'running');
    assert.equal(progress.chat.unread,false);
    assert.ok(progress.active.includes(chat.id));
    assert.equal(notifications.completionEvents.size,0);
    assert.equal(f.notifier.shown.length,0);
    assert.doesNotMatch(page.text,/event: notification\n/);

    if(outcome==='stopped')await runner.stop(chat.id);
    else allowMainEnd.resolve();
    await turn.done;
    const final=await readStatus();
    assert.equal(final.message.id,turn.assistant.id);
    assert.equal(final.run,null);
    assert.equal(final.chat.last_assistant_status,outcome==='stopped'?'interrupted':'complete');
    assert.equal(final.chat.unread,outcome!=='stopped');
    const calls=store.messages(chat.id).filter(row=>row.details.workflowRun?.kind==='call');
    assert.deepEqual(calls.map(row=>row.details.workflowRun.status),outcome==='stopped'
      ?['stopped']:[outcome==='child-failed'?'failed':'done','failed']);
    assert.ok(calls.every(row=>row.details.workflowRun.workId===final.message.details.workId));
    assert.deepEqual([...notifications.completionEvents.keys()],[turn.id]);
    assert.deepEqual(f.notifier.shown.map(({id,body,sound})=>[id,body,sound]),['background','child-failed'].includes(outcome)
      ?[[turn.id,'发起者的最终回复',true]]:[]);
    if(outcome!=='stopped'){
      const narrowPage=(await f.api('/chats/'+chat.id+'?paged=1&min=1&max=1')).data;
      assert.ok(narrowPage.messages.some(message=>message.id===turn.assistant.id));
      assert.equal((await f.api('/chats/'+chat.id+'/read','POST',{messageId:calls.at(-1).id})).status,409);
      assert.equal((await f.api('/chats/'+chat.id+'/read','POST',{messageId:turn.assistant.id})).data.unread,false);
      assert.equal((await readStatus()).chat.unread,false);
    }
  });
}

test('clicking the popup opens its chat in the raised window, or in a new window once it loads',async()=>{
  const f=await fixture();
  try{
    f.hub.notifications.opened({chatId:f.chat.id,raised:false});
    assert.equal((await f.api('/notifications')).data.open,f.chat.id,'the new window picks the chat up on boot');
    assert.equal((await f.api('/notifications')).data.open,null,'only once');

    const page=await f.page('page-raised-1');
    f.hub.notifications.opened({chatId:f.chat.id,raised:true});
    await until(()=>page.text.includes('event: notification-open'));
    assert.match(page.text,new RegExp('"chatId":"'+f.chat.id+'"'));
    f.hub.notifications.opened({chatId:'missing',raised:true});
    assert.equal((await f.api('/notifications')).data.open,null);
    page.close();

    const sample=await f.api('/notifications/test','POST',{chatId:f.chat.id});
    assert.equal(sample.status,200);
    const item=f.notifier.shown.at(-1);
    assert.equal(item.kind,'test');assert.equal(item.chatId,f.chat.id);assert.equal(item.flash,false);assert.equal(item.title,'通知测试');

    const english=await f.page('page-english-1');
    await english.report({focused:false,visible:false,chatId:null,language:'en',theme:'deep-space'});
    await f.run(f.chat.id,'英文界面下完成');
    assert.equal(f.notifier.shown.at(-1).state,'Done');assert.equal(f.notifier.shown.at(-1).source,'Starport · 科研');assert.equal(f.notifier.shown.at(-1).theme,'deep-space');
    english.close();

    assert.equal((await f.api('/presence','POST',{client:'bad id'})).status,400);
    const chime=await fetch(f.hub.server.address().port&&'http://127.0.0.1:'+f.hub.server.address().port+'/api/notifications/chime.wav',{headers:{'X-Hub-Token':f.hub.token}});
    assert.equal(chime.headers.get('content-type'),'audio/wav');assert.equal((await chime.arrayBuffer()).byteLength,chimeWav().length);
  }finally{await f.close();}
});

test('the Windows notification helper parses and its window interop compiles', { skip: process.platform !== 'win32' }, () => {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile(
      (Join-Path $PWD 'scripts/notifier.ps1'), [ref]$null, [ref]$errors)
    if ($errors) { throw ($errors.Message -join [Environment]::NewLine) }
    $typeDefinition = $ast.Find({
      param($node)
      $node -is [System.Management.Automation.Language.CommandAst] -and
        $node.GetCommandName() -eq 'Add-Type' -and $node.CommandElements[1].ParameterName -eq 'TypeDefinition'
    }, $true)
    if (-not $typeDefinition) { throw 'Missing notifier interop class' }
    Add-Type -TypeDefinition $typeDefinition.CommandElements[2].Value
    [void][StarportWin]::Find([string[]]@())
  `], { cwd: new URL('../', import.meta.url), timeout: 15000, windowsHide: true });
});

test('the Windows helper gets one base64 JSON line per message and reports clicks back',async()=>{
  const { WindowsNotifier, WINDOW_TITLES } = await import('../src/notifier-windows.mjs');
  const { PassThrough } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const dataDir=await mkdtemp(join(tmpdir(),'starport-notifier-')),spawned=[];
  const spawnProcess=(command,args,options)=>{const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};child.lines=[];child.stdin.on('data',chunk=>child.lines.push(...String(chunk).trim().split('\n')));spawned.push({command,args,options,child});return child;};
  const notifier=new WindowsNotifier({root:ROOT,dataDir,url:()=>'http://127.0.0.1:3210/',spawnProcess,platform:'win32'});
  assert.equal(notifier.available,true);
  const opened=[];notifier.onOpen=event=>opened.push(event);
  const wav=chimeWav();
  notifier.show({id:'n1',chatId:'c1',title:'计算衍生论',body:'闭合误差已经算完',sound:true,flash:true},
    {extension:'wav',revision:'classic-complete-1',bytes:wav});
  notifier.show({id:'n2',chatId:'c2',title:'第二个',body:'',sound:false,flash:false});
  const mp3=silentMp3();
  notifier.preview({extension:'mp3',revision:'new-revision',bytes:mp3});
  assert.equal(spawned.length,1,'one helper serves every popup');
  assert.equal(spawned[0].command,'powershell.exe');assert.ok(spawned[0].args.includes('-STA'));assert.equal(spawned[0].options.windowsHide,true);
  await new Promise(r=>setImmediate(r));
  const [first,second,preview]=spawned[0].child.lines.map(line=>JSON.parse(Buffer.from(line,'base64').toString('utf8')));
  assert.equal(first.type,'show');assert.equal(first.title,'计算衍生论');assert.deepEqual(first.titles,WINDOW_TITLES);
  assert.ok(!first.launch.args.includes('--start-fullscreen'));
  assert.equal(first.chime.revision,'classic-complete-1');assert.match(first.icon,/starport-desktop-azure\.ico$/);
  assert.deepEqual(Buffer.from(first.chime.dataBase64,'base64'),wav);
  assert.equal(second.chime,null,'no sound when the chime is off');
  assert.deepEqual(preview,{type:'preview',chime:{revision:'new-revision',extension:'mp3',dataBase64:mp3.toString('base64')}});
  spawned[0].child.stdout.write(JSON.stringify({type:'open',id:'n1',chatId:'c1',raised:false})+'\n');
  await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(opened,[{type:'open',id:'n1',chatId:'c1',raised:false}]);
  notifier.close();
  assert.equal(new WindowsNotifier({root:ROOT,dataDir,url:()=>'',spawnProcess,platform:'darwin'}).available,false);
});

function silentMp3(){
  // MPEG-1 Layer III, 128 kbps, 44.1 kHz, silent frames with empty main data.
  const frame=Buffer.alloc(417);
  Buffer.from([0xff,0xfb,0x90,0x64]).copy(frame);
  return Buffer.concat(Array(16).fill(frame));
}

const soundPath=kind=>'/notifications/sound/'+kind;
const upload=(filename,bytes)=>({filename,dataBase64:bytes.toString('base64')});
const readAudio=async response=>Buffer.from(await response.arrayBuffer());

test('presets retain both original sounds, can be selected independently and can be read without caching',async t=>{
  const f=await fixture();
  t.after(()=>f.close());
  f.hub.store.setSetting('notifications',{enabled:true,sound:true});
  const initial=(await f.api('/notifications')).data.sounds;
  assert.deepEqual(initial.presets.map(preset=>preset.id),['classic-complete','classic-question','dew','shore','starlight']);
  assert.equal(initial.maxBytes,2*1024*1024);
  const {complete,question}=initial.tones;
  assert.equal(complete.preset,'classic-complete');assert.equal(question.preset,'classic-question');
  const done=await f.audio({kind:'complete',v:complete.revision});
  const ask=await f.audio({kind:'question',v:question.revision});
  for(const response of [done,ask]){
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'audio/wav');
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  assert.deepEqual(await readAudio(done),chimeWav());
  assert.deepEqual(await readAudio(ask),chimeWav(44100,QUESTION_CHIME));
  const prefix=await f.audio({kind:'complete',v:complete.revision},{Range:'bytes=0-3'});
  assert.equal(prefix.status,206);
  assert.equal(prefix.headers.get('cache-control'),'no-store');
  assert.equal(prefix.headers.get('content-range'),'bytes 0-3/'+chimeWav().length);
  assert.equal((await readAudio(prefix)).toString(),'RIFF');
  assert.equal((await f.audio({kind:'question'},{Range:'bytes=999999-'})).status,416);
  const candidate=await readAudio(await f.audio({kind:'question',preset:'shore'}));
  const changed=await f.api(soundPath('question'),'PUT',{preset:'shore'});
  assert.deepEqual(changed.data.sounds.tones.complete,complete);
  assert.notEqual(changed.data.sounds.tones.question.revision,question.revision);
  assert.deepEqual(await readAudio(await f.audio({kind:'question'})),candidate);
  assert.equal((await f.audio({kind:'question',v:question.revision})).status,404);
  assert.equal((await f.audio({kind:'invalid'})).status,400);
  assert.equal((await f.audio({kind:'complete',preset:'invalid'})).status,400);
});

test('uploads isolate the two kinds, version same-name replacements, and remove old files',async t=>{
  const f=await fixture();
  t.after(()=>f.close());
  const dir=join(f.dataDir,'notification-sounds'),mp3=silentMp3(),bytes=chimeWav(22050);
  await f.api(soundPath('complete'),'PUT',{preset:'dew'});
  const first=await f.api(soundPath('complete'),'POST',upload('提示.wav',bytes));
  assert.equal(first.status,201);
  const custom=first.data.sounds.tones.complete.custom;
  assert.equal(custom.name,'提示.wav');assert.equal(first.data.sounds.tones.complete.useCustom,true);
  assert.deepEqual(await readdir(dir),[custom.revision+'.wav']);
  const done=await f.audio({kind:'complete',v:custom.revision});
  assert.equal(done.headers.get('content-type'),'audio/wav');
  assert.deepEqual(await readAudio(done),bytes);

  const asked=await f.api(soundPath('question'),'POST',upload('问题.MP3',mp3));
  assert.equal(asked.status,201);
  const ask=await f.audio({kind:'question',v:asked.data.sounds.tones.question.revision});
  assert.equal(ask.headers.get('content-type'),'audio/mpeg');
  assert.equal(ask.headers.get('cache-control'),'no-store');
  assert.deepEqual(await readAudio(ask),mp3);

  const replacement=await f.api(soundPath('complete'),'POST',upload('提示.wav',chimeWav()));
  const next=replacement.data.sounds.tones.complete.custom;
  assert.notEqual(next.revision,custom.revision);
  assert.ok(!(await readdir(dir)).includes(custom.revision+'.wav'));
  assert.equal((await f.audio({kind:'complete',v:custom.revision})).status,404);
  assert.deepEqual(await readAudio(await f.audio({kind:'complete',v:next.revision})),chimeWav());
  const preset=await f.api(soundPath('complete'),'PUT',{preset:'starlight'});
  assert.equal(preset.data.sounds.tones.complete.useCustom,false);
  assert.deepEqual(preset.data.sounds.tones.complete.custom,next);
  assert.equal((await f.api(soundPath('complete'),'PUT',{preset:'custom'})).data.sounds.tones.complete.revision,next.revision);
  const removed=await f.api(soundPath('complete'),'DELETE');
  assert.equal(removed.data.sounds.tones.complete.custom,null);
  assert.equal(removed.data.sounds.tones.complete.preset,'starlight');
  assert.deepEqual(await readdir(dir),[asked.data.sounds.tones.question.revision+'.mp3']);
  assert.deepEqual(removed.data.sounds.tones.question,asked.data.sounds.tones.question);
});

test('invalid or oversized uploads cannot replace a saved pair of sounds',async t=>{
  const f=await fixture();
  t.after(()=>f.close());
  const route=soundPath('complete'),wav=chimeWav();
  const first=await f.api(route,'POST',upload('valid.wav',wav));
  for(const invalid of [
    upload('empty.wav',Buffer.alloc(0)),upload('wrong.ogg',wav),upload('wrong.wav',silentMp3()),
    upload('id3-only.mp3',Buffer.from('ID3')),upload('truncated.wav',wav.subarray(0,70)),
    upload('../escape.wav',wav),upload('..\\escape.wav',wav),upload('C:\\escape.wav',wav),
    {filename:'wrong.wav',dataBase64:'!!!!'}
  ]) assert.equal((await f.api(route,'POST',invalid)).status,400,invalid.filename);
  for(const length of [2*1024*1024+1,2*1024*1024+4096]){
    const oversized=await f.api(route,'POST',upload('large.wav',Buffer.alloc(length)));
    assert.equal(oversized.status,413);
    assert.match(oversized.data.error,/2 MB/);
  }
  assert.deepEqual((await f.api('/notifications')).data.sounds,first.data.sounds);
  assert.deepEqual(await readdir(join(f.dataDir,'notification-sounds')),[first.data.sounds.tones.complete.revision+'.wav']);
});

test('native preview, question notification, and browser fallback use the selected kinds',async t=>{
  const f=await fixture();
  t.after(()=>f.close());
  const mp3=silentMp3();
  const question=(await f.api(soundPath('question'),'POST',upload('question.mp3',mp3))).data.sounds.tones.question;
  const previewPath=soundPath('question')+'/preview';
  assert.deepEqual((await f.api(previewPath,'POST',{revision:question.revision})).data,{native:true});
  assert.equal(f.notifier.shown.length,0,'preview does not show a popup');
  assert.deepEqual(f.notifier.previews[0].bytes,mp3);
  f.hub.notifications.asked({chatId:f.chat.id});
  assert.equal(f.notifier.audio[0].revision,question.revision);
  f.hub.notifications.finished({chatId:f.chat.id,status:'error'});
  assert.equal(f.notifier.audio[1].revision,'run-failed-1');
  assert.notDeepEqual(f.notifier.audio[1].bytes,chimeWav());
  assert.deepEqual(await readAudio(await f.audio({kind:'error',v:'run-failed-1'})),f.notifier.audio[1].bytes);

  await f.api('/notifications','PUT',{enabled:false});
  assert.equal((await f.api(previewPath,'POST',{})).status,409);
  await f.api('/notifications','PUT',{enabled:true,sound:false});
  assert.equal((await f.api(previewPath,'POST',{})).status,409);
  assert.equal(f.notifier.previews.length,1);

  await f.api('/notifications','PUT',{sound:true});
  f.notifier.available=false;
  assert.deepEqual((await f.api(previewPath,'POST',{})).data,{native:false});
  const page=await f.page('browser-fallback');
  try{
    f.hub.notifications.asked({chatId:f.chat.id});
    f.hub.notifications.finished({chatId:f.chat.id,status:'error'});
    await until(()=>page.text.includes('run-failed-1'));
    const [event,failed]=[...page.text.matchAll(/event: notification\ndata: ([^\n]+)/g)].map(match=>JSON.parse(match[1]));
    assert.equal(event.native,false);
    assert.equal(event.soundKind,'question');
    assert.equal(event.soundRevision,question.revision);
    assert.equal(failed.soundKind,'error');
    assert.equal(failed.soundRevision,'run-failed-1');
  }finally{page.close();}
});
