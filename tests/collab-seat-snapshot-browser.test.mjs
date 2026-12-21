import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

test('Edge saves seats before sending and keeps each queue row and running card tied to its own seats',
  {skip:!existsSync(edge),timeout:65000},async t=>{
    const folder=await mkdtemp(join(tmpdir(),'starport-seat-browser-'));
    const output=process.env.STARPORT_SEAT_SCREENSHOTS;
    if(output)await mkdir(output,{recursive:true});
    const registry={list:async()=>[{...PROVIDERS.codex,installed:true,loggedIn:true}],
      resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),record(){}};
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    const hub=createHub({dataDir:join(folder,'data'),port:0,mobilePort:0,registry,muteAlerts:true,
      implementations:{codex:async({emit,signal})=>{
        await Promise.race([gate,new Promise(resolve=>signal?.addEventListener('abort',resolve,{once:true}))]);
        emit({type:'replace',text:'隔离回执'});emit({type:'final-answer',text:'隔离回执'});
      }},mobileOptions:{scan:()=>({lan:[{name:'Loopback',ip:'127.0.0.1'}]}),probe:async()=>({})}});
    const browsers=[];
    t.after(async()=>{
      release();
      for(const browser of browsers.reverse())await browser.close();
      await hub.close();
      await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});
    });
    const {store,workflows}=hub;
    const records=workflows.collaborationStore;
    const chat=store.newChat({options:{codex:{model:'fixture-model'}},title:'席位快照验收',workspace:folder,project_bound:true,world_visible:false});
    const people=['Claude','Sol','Gemini','DeepSeek','第三组名称很长的测试伙伴 Long Name'].map((name,index)=>{
      const person=workflows.createCompanion({name,provider:'codex',avatar:['C','S','G','D','T'][index],
        gearVersion:2,gears:[{id:'main',name:'Standard',model:'isolated-'+index}]},{id:'person'+index});
      workflows.setPersonalPresence(person.id,true);
      return person.id;
    });
    const [claude,sol,gemini,deepseek,long]=people;
    const pair=records.saveMount(chat.id,{collabId:'builtin_erwin_levi',assignments:{erwin:claude,levi:sol}});
    const four=records.saveMount(chat.id,{collabId:'builtin_all_hands',assignments:{
      commander:long,scout:gemini,builder:long,inspector:deepseek}});
    const swarm=records.saveMount(chat.id,{collabId:'builtin_swarm',
      assignments:{coordinator:long,worker_1:gemini,worker_2:deepseek,worker_3:long,verifier:sol},
      seatParallel:{worker_1:3,worker_2:1,worker_3:4}});
    const port=await hub.listen();
    assert.notEqual(port,3210);
    const origin='http://127.0.0.1:'+port;
    const admin=(suffix,method,body)=>fetch(origin+'/api/mobile/'+suffix,{method,
      headers:{'X-Hub-Token':hub.token},body:body&&JSON.stringify(body)});
    const q=JSON.stringify;
    const desktop=await startEdge(join(folder,'desktop'));browsers.push(desktop);
    const enter=async browser=>{
      await browser.wait("globalThis.StarportWorkflows?.status==='ready' && state.loaded");
      await browser.evaluate("applyLanguage('zh'); document.querySelector('[data-theme-choice=sea]')?.click()");
      await browser.evaluate("openChat("+q(chat.id)+")");
      await browser.wait("state.chat?.id==="+q(chat.id));
    };
    const show=browser=>browser.evaluate("StarportAgentsRoom.setCollabMode("+q(chat.id)+","+q(pair.collabId)+"); StarportAgentsRoom.showCollab("+q(pair.collabId)+")");
    const shot=(browser,name)=>output&&browser.screenshot(join(output,name+'.png'));
    const label=id=>'.queue-item[data-queue-id="'+id+'"] .queue-target';
    const noOverlap=browser=>browser.evaluate(`[...document.querySelectorAll('.queue-target-row')].every(row=>{
      const label=row.querySelector('.queue-target').getBoundingClientRect();
      const buttons=row.querySelector('.queue-actions').getBoundingClientRect();
      return label.right<=buttons.left && buttons.right<=innerWidth;
    })`);
    const type=(browser,text)=>browser.evaluate(`document.querySelector('#prompt').value=${q(text)};
      document.querySelector('#prompt').dispatchEvent(new Event('input',{bubbles:true}));`);
    const pick=async(role,name)=>{
      await desktop.click('.collab-sidebar-seat[data-role-id="'+role+'"] .collab-seat-picker');
      const choice=`[...document.querySelectorAll('.collab-seat-popover [role=option]')].find(node=>node.textContent.includes(${q(name)}))`;
      await desktop.wait('!!('+choice+')');
      await desktop.evaluate(choice+'.click()');
    };
    await desktop.viewport(1440,950);
    await desktop.call('Page.navigate',{url:origin});
    await desktop.wait('typeof state!=="undefined" && state.loaded');
    await enter(desktop);
    await show(desktop);
    await type(desktop,'正在运行的任务');
    await desktop.evaluate('void sendInput()');
    const running=await until(()=>workflows.running(pair.id),'running pair');
    await desktop.wait("!!document.querySelector('.wf-card-actions button') && !document.querySelector('.collab-seat-picker').disabled");
    assert.equal(await desktop.evaluate("[...document.querySelectorAll('.collab-sidebar-seats button')].some(node=>node.textContent==='停止')"),false);
    assert.equal(await desktop.evaluate("!!document.querySelector('.collab-sidebar-hint[title]')"),false);
    const ruleChange=workflows.updateCollabMount(pair.id,{overrides:{maxCalls:4}});
    await desktop.evaluate('StarportWorkflows.load({fresh:true})');
    await desktop.wait('StarportWorkflows.collabMount('+q(pair.id)+')?.configVersion==='+q(ruleChange.configVersion));
    await desktop.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await t.test('rules alone do not show a different lineup',async()=>{
      assert.equal(await desktop.evaluate("!!document.querySelector('.collab-sidebar-hint[title]')"),false);
      await shot(desktop,'rules-only-no-lineup-hint');
    });
    await shot(desktop,'01-desktop-before-change-sea');
    const desktopSeatMenu=await desktop.evaluate(`(() => {
      document.querySelector('.collab-sidebar-seat[data-role-id="erwin"] .collab-seat-picker').click();
      const opened=!!document.querySelector('.collab-seat-popover');
      document.querySelector('#conversation').dispatchEvent(new Event('scroll'));
      return {opened,closed:!document.querySelector('.collab-seat-popover')};
    })()`);
    assert.deepEqual(desktopSeatMenu,{opened:true,closed:true});

    await desktop.evaluate(`(() => {
      const real=window.fetch;
      window.seatWrites=[];
      window.fetch=async(...args)=>{
        if(args[1]?.method==='PATCH'&&String(args[0]).includes('/collab-mounts/')){
          const body=JSON.parse(args[1].body);
          window.seatWrites.push(body);
          if(window.seatWrites.length===1)await new Promise(resolve=>window.releaseSeat=resolve);
        }
        return real(...args);
      };
    })()`);
    await pick('erwin','Gemini');
    await desktop.wait('!!window.releaseSeat');
    await pick('levi','DeepSeek');
    await type(desktop,'下一轮');
    await desktop.evaluate("document.querySelector('#prompt').focus()");
    for(const type of ['keyDown','keyUp'])await desktop.call('Input.dispatchKeyEvent',
      {type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await pick('erwin','第三组名称很长');
    assert.equal(await desktop.evaluate('window.seatWrites.length'),1);
    assert.equal(store.queue.list(chat.id).length,0);
    await desktop.evaluate('window.releaseSeat()');
    const queued=await until(()=>store.queue.list(chat.id)[0],'queue arrives after saved seats').catch(async error=>{
      const detail=await desktop.evaluate('({writes:window.seatWrites,toast:document.querySelector("#toast").textContent,prompt:document.querySelector("#prompt").value})');
      throw Error(error.message+': '+JSON.stringify(detail),{cause:error});
    });
    assert.deepEqual(queued.details.collab.snapshot.assignments,{erwin:gemini,levi:deepseek});
    await until(()=>records.mount(chat.id,pair.id).assignments.erwin===long,'later seat is saved');
    await desktop.wait("document.querySelector("+q(label(queued.id))+")?.title.includes('Gemini')");
    await desktop.wait("document.querySelector('.collab-sidebar-hint[title]')?.textContent.includes('Claude · Sol')");
    assert.match(await desktop.evaluate("document.querySelector("+q(label(queued.id))+").title"),/Gemini/);
    assert.deepEqual(running.seatSummary.seats.map(seat=>seat.companionId),[claude,sol]);

    const fourRow=hub.runner.enqueue(chat.id,{text:'四席，同一伙伴占两席',clientId:'four',collab:{mountId:four.id}}).queued;
    const swarmRow=hub.runner.enqueue(chat.id,{text:'蜂群行动席',clientId:'swarm',collab:{mountId:swarm.id}}).queued;
    await desktop.wait('!!document.querySelector('+q(label(swarmRow.id))+')');
    assert.match(await desktop.evaluate('document.querySelector('+q(label(swarmRow.id))+').title'),/×3/);
    const fourSeats=label(fourRow.id)+' + .queue-seats .queue-seat-avatar';
    assert.equal(await desktop.evaluate('document.querySelectorAll('+q(fourSeats)+').length'),4);
    assert.equal(await desktop.evaluate('[...document.querySelectorAll('+q(fourSeats)+')].filter(node=>node.title.includes("Long Name")).length'),2);
    for(const theme of ['sea','deep-space','light']){
      await desktop.evaluate('StarportTheme.set('+q(theme)+')');
      assert.equal(await noOverlap(desktop),true);
      await shot(desktop,'02-desktop-after-'+theme);
    }

    assert.equal((await admin('config','PATCH',{enabled:true})).status,200);
    const mobile='http://127.0.0.1:'+hub.mobileServer.address().port;
    const {code}=await (await admin('pair-code','POST')).json();
    const paired=await (await fetch(mobile+'/api/mobile/pair',{method:'POST',body:JSON.stringify({code})})).json();
    const phone=await startEdge(join(folder,'phone'));browsers.push(phone);
    await phone.viewport(390,844,true);
    await phone.call('Network.enable');
    await phone.call('Network.setCookie',{url:mobile,name:'starport_device',value:paired.deviceToken,httpOnly:true});
    await phone.call('Page.navigate',{url:mobile});
    await phone.wait('typeof state!=="undefined" && state.loaded');
    await enter(phone);
    await phone.wait('!!document.querySelector('+q(label(swarmRow.id))+')');
    for(const theme of ['sea','deep-space','light']){
      await phone.evaluate("applyLanguage('en'); StarportTheme.set("+q(theme)+")");
      assert.equal(await noOverlap(phone),true);
      await shot(phone,'03-phone-390-'+theme);
    }
    await show(phone);
    await phone.wait("document.querySelector('.collab-sidebar-hint[title]')?.textContent.includes('Claude · Sol')");
    await phone.wait("document.querySelector('#features').getBoundingClientRect().right <= innerWidth + 1");
    await shot(phone,'04-phone-390-sidebar');
    await phone.call('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await type(phone,'Offline collaboration draft');
    await phone.evaluate('void sendInput()');
    await phone.wait("document.querySelector('#toast').textContent.length>0");
    assert.equal(await phone.evaluate("document.querySelector('#prompt').value"),'Offline collaboration draft');
    assert.equal(store.queue.list(chat.id).length,3);
    assert.deepEqual(await phone.evaluate('StarportMobileOffline.exportOutbox()'),[]);

    await desktop.evaluate(`(() => {
      const transport=window.fetch;
      window.fetch=(...args)=>{
        if(args[1]?.method==='PATCH'&&String(args[0]).includes('/collab-mounts/'))
          return new Promise(resolve=>{ window.rejectSeatSave=()=>resolve(
            new Response(JSON.stringify({error:'隔离验收：席位保存失败'}),{status:409})); });
        return transport(...args);
      };
      window.restoreTransport=()=>{window.fetch=transport;};
    })()`);
    await pick('erwin','Gemini');
    // Keep the save in flight until sendInput has joined it. Sending after an already
    // rejected save is a different operation, exercised by the retry below.
    await desktop.wait('typeof window.rejectSeatSave==="function"');
    await type(desktop,'保留这条草稿');
    await desktop.evaluate('void sendInput()');
    assert.equal(store.queue.list(chat.id).length,3);
    await desktop.evaluate('window.rejectSeatSave()');
    await desktop.wait("document.querySelector('#toast').textContent.includes('席位保存失败')");
    assert.equal(await desktop.evaluate("document.querySelector('#prompt').value"),'保留这条草稿');
    assert.equal(store.queue.list(chat.id).length,3);
    await desktop.evaluate('window.restoreTransport()');
    await t.test('a later send works after a seat save failed and its draft survived',async()=>{
      await desktop.evaluate('void sendInput()');
      await until(()=>store.queue.list(chat.id).some(row=>row.content==='保留这条草稿'),'retry after a failed seat save');
    });

    await t.test('a failed save releases the send while refresh events keep arriving',async()=>{
      await desktop.evaluate(`(() => {
        const real=window.fetch;
        window.delayedReads=0;
        window.fetch=async(...args)=>{
          const [url,options]=args;
          if(String(url).includes('/workflows/state?surface=workbench')){
            window.delayedReads++;
            await new Promise(resolve=>setTimeout(resolve,240));
          }
          if(options?.method==='PATCH'&&String(url).includes('/collab-mounts/'))
            return new Response(JSON.stringify({error:'隔离验收：持续刷新保存失败'}),{status:409});
          return real(...args);
        };
        window.refreshTimer=setInterval(()=>void StarportWorkflows.load(),160);
        window.stopRefresh=()=>{clearInterval(window.refreshTimer);window.fetch=real;};
        void StarportWorkflows.load();
        void StarportWorkflows.load();
      })()`);
      try{
        await pick('erwin','Gemini');
        await type(desktop,'反复刷新时保留');
        await desktop.evaluate('void sendInput()');
        const released=await desktop.evaluate(`new Promise(resolve=>{
          setTimeout(()=>resolve(document.querySelector('#toast').textContent.includes('持续刷新保存失败')),2000);
        })`);
        assert.equal(released,true);
        assert.equal(await desktop.evaluate("document.querySelector('#prompt').value"),'反复刷新时保留');
      }finally{await desktop.evaluate('window.stopRefresh()');}
    });

    const stop='.wf-card-actions button';
    const head='.wf-card-head';
    await desktop.evaluate("document.querySelector('.wf-card-head')?.click()");
    assert.equal(await desktop.evaluate("document.querySelector('.wf-card-head').getAttribute('aria-expanded')"),'false');
    await desktop.click(stop);
    await until(()=>!workflows.running(pair.id),'correct collapsed card stops');
    assert.equal(store.queue.list(chat.id).every(row=>row.state==='held'),true);
    const {data:other}=await workflows.handle('POST','/api/chats/'+chat.id+'/collab/run',
      async()=>({mountId:four.id,text:'另一个挂载'}));
    const {data:second}=await workflows.handle('POST','/api/chats/'+chat.id+'/collab/run',
      async()=>({mountId:pair.id,text:'展开卡片停止测试'}));
    const card='[data-message-id="'+second.message.id+'"]';
    await desktop.wait('!!document.querySelector('+q(card+' '+stop)+')');
    const expanded=card+' '+head;
    if(await desktop.evaluate('document.querySelector('+q(expanded)+').getAttribute("aria-expanded")')==='false')
      await desktop.click(expanded);
    await desktop.click(card+' '+stop);
    await until(()=>!workflows.running(pair.id),'correct expanded card stops');
    assert.equal(workflows.running(four.id)?.id,other.run);

  });

test('Edge retries a lost queue receipt on the original route after the collaboration is idle',
  {skip:!existsSync(edge),timeout:45000},async t=>{
    const folder=await mkdtemp(join(tmpdir(),'starport-seat-replay-'));
    const registry={list:async()=>[{...PROVIDERS.codex,installed:true,loggedIn:true}],
      resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),record(){}};
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    let calls=0;
    const hub=createHub({root:process.env.STARPORT_SEAT_BROWSER_ROOT,dataDir:join(folder,'data'),port:0,mobilePort:0,registry,muteAlerts:true,
      implementations:{codex:async({emit})=>{
        if(++calls===1)await gate;
        emit({type:'replace',text:'验收：通过'});emit({type:'final-answer',text:'验收：通过'});
      }}});
    const browser=await startEdge(join(folder,'desktop'));
    t.after(async()=>{
      release();
      await browser.close();
      await hub.close();
      await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});
    });
    const {store,runner,workflows}=hub;
    const chat=store.newChat({options:{codex:{model:'fixture-model'}},title:'重放测试',workspace:folder,project_bound:true,world_visible:false});
    const reviewer=workflows.createCompanion({model:'fixture-model',name:'Reviewer',provider:'codex'}).id;
    const other=workflows.createCompanion({model:'fixture-model',name:'Other',provider:'codex'}).id;
    workflows.setPersonalPresence(reviewer,true);
    const mount=workflows.saveCollabMount(chat.id,{collabId:'builtin_review',assignments:{reviewer_1:reviewer}});
    const q=JSON.stringify;
    await browser.call('Page.navigate',{url:'http://127.0.0.1:'+await hub.listen()});
    await browser.wait('typeof state!=="undefined" && state.loaded && globalThis.StarportWorkflows?.status==="ready"');
    await browser.evaluate("document.querySelector('[data-theme-choice=sea]')?.click(); openChat("+q(chat.id)+")");
    await browser.evaluate("StarportAgentsRoom.setCollabMode("+q(chat.id)+","+q(mount.collabId)+")");
    const submit=text=>browser.evaluate(`(() => {
      const prompt=document.querySelector('#prompt');
      prompt.value=${q(text)};prompt.dispatchEvent(new Event('input',{bubbles:true}));
      void sendInput();
    })()`);
    await submit('首轮');
    await until(()=>calls===1,'first run');
    await browser.wait('StarportWorkflows.chatBusy('+q(chat.id)+')');
    await browser.evaluate(`(() => {
      const real=window.fetch;
      window.lost=0;window.retryWrites=[];
      window.fetch=async(...args)=>{
        const [url,options]=args;
        if(options?.method==='POST'&&(/\\/queue$|\\/collab\\/run$/).test(String(url))){
          window.retryWrites.push({url,body:JSON.parse(options.body)});
          const response=await real(...args);
          if(String(url).endsWith('/queue')&&window.lost<2&&response.ok){
            window.lost++;throw new TypeError('隔离测试丢失回执');
          }
          window.retryAck=response.ok;
          return response;
        }
        return real(...args);
      };
    })()`);
    await submit('只应跑一次');
    await browser.wait('window.lost === 2');
    const first=await browser.evaluate('window.retryWrites[0]');
    assert.equal(first.body.clientId,(await browser.evaluate('window.retryWrites[1]')).body.clientId);
    release();
    await until(()=>calls===2&&workflows.runs.size===0&&store.queue.list(chat.id).length===0,'queued request already ran');
    workflows.updateCollabMount(mount.id,{assignments:{reviewer_1:other}});
    await browser.evaluate('StarportWorkflows.load({fresh:true})');
    await browser.wait('!StarportWorkflows.chatBusy('+q(chat.id)+')');
    await submit('只应跑一次');
    await browser.wait('window.retryWrites.length===3');
    await browser.wait('window.retryAck===true');
    const retry=await browser.evaluate('window.retryWrites[2]');
    assert.equal(retry.url,first.url);
    assert.deepEqual(retry.body,first.body);
    assert.equal(store.messages(chat.id).filter(row=>row.role==='user'&&row.content==='只应跑一次').length,1);
    assert.equal(store.messages(chat.id).filter(row=>row.details?.workflowRun?.kind==='collab').length,2);
    assert.equal(calls,2);

    await t.test('an intervening accepted message lets identical text start a new run',async()=>{
      await browser.evaluate('window.lost=0; window.retryWrites=[]');
      runner.dispatching.add(chat.id);
      try{
        await assert.rejects(browser.evaluate("StarportWorkflows.queueCollab("+q(chat.id)+
          ","+q({mountId:mount.id})+",'继续',{fromComposer:false})"),/丢失回执/);
      }finally{runner.dispatching.delete(chat.id);}
      const [old]=store.queue.list(chat.id);
      const sent=await runner.dispatchQueue(chat.id,old.id,old.revision);
      await workflows.runs.get(sent.run)?.promise;
      const before=store.messages(chat.id).filter(row=>row.role==='user'&&row.content==='继续').length;
      workflows.updateCollabMount(mount.id,{assignments:{reviewer_1:reviewer}});
      await browser.evaluate('StarportWorkflows.load({fresh:true})');
      await submit('不同的一条');
      await until(()=>store.messages(chat.id).some(row=>row.content==='不同的一条'),'different request accepted');
      await until(()=>workflows.runs.size===0,'intervening run finishes');
      await browser.wait("document.querySelector('#prompt').value === '' && !StarportWorkflows.chatBusy("+q(chat.id)+")");
      await submit('继续');
      await browser.wait('window.retryWrites.length===4');
      const writes=await browser.evaluate('window.retryWrites');
      assert.equal(writes[3].url.endsWith('/collab/run'),true);
      assert.notEqual(writes[3].body.requestId,writes[0].body.clientId);
      await until(()=>store.messages(chat.id).filter(row=>row.role==='user'&&row.content==='继续').length===before+1,
        'the second intentional submission executes');
    });
    workflows.updateCollabMount(mount.id,{assignments:{reviewer_1:other}});
    await browser.evaluate('StarportWorkflows.load({fresh:true})');

    await t.test('workflow retries keep the queued transport when retried through Run',async()=>{
      const workflow=workflows.createWorkflow({name:'重放工作流',stages:[{name:'执行',
        positions:[{id:'reviewer',name:'复核席',task:'检查请求'}]}]});
      const mounted=workflows.createMount(chat.id,{workflowId:workflow.id,assignments:{reviewer}});
      await browser.evaluate('StarportWorkflows.load({fresh:true})');
      runner.dispatching.add(chat.id);
      try{
        await browser.evaluate('window.lost=0; window.retryWrites=[]');
        assert.match(await browser.evaluate("StarportWorkflows.queueWorkflow("+q(chat.id)+","+q(mounted.id)+
          ",'工作流只应跑一次',{fromComposer:false}).catch(error=>error.message)"),/丢失回执/);
      }finally{runner.dispatching.delete(chat.id);}
      const queued=store.queue.list(chat.id)[0];
      const sent=await runner.dispatchQueue(chat.id,queued.id,queued.revision);
      await workflows.runs.get(sent.run)?.promise;
      await browser.evaluate("StarportWorkflows.runMount("+q(mounted.id)+",'工作流只应跑一次')");
      const writes=await browser.evaluate('window.retryWrites');
      assert.equal(writes.length,3);
      assert.deepEqual(writes[2],writes[0]);
      assert.equal(store.messages(chat.id).filter(row=>row.role==='user'&&row.content==='工作流只应跑一次').length,1);
      assert.equal(store.messages(chat.id).filter(row=>row.details?.workflowRun?.workflowId===workflow.id).length,1);
    });

    await t.test('a hung seat save times out, rejects a late write, and leaves other chats free to send',async()=>{
      const secondChat=store.newChat({options:{codex:{model:'fixture-model'}},title:'另一个对话',workspace:folder,project_bound:true,world_visible:false});
      workflows.saveCollabMount(secondChat.id,{collabId:mount.collabId,assignments:{reviewer_1:reviewer}});
      const snapshots=process.env.STARPORT_SEAT_SCREENSHOTS;
      if(snapshots)await mkdir(snapshots,{recursive:true});
      await browser.viewport(1440,950);
      await browser.evaluate(`(async()=>{
        applyLanguage('zh');
        await refresh();
        await StarportWorkflows.load({fresh:true});
        const real=window.fetch;
        window.fetch=(url,options)=>{
          if(window.seatTimedOut&&String(url).includes('/workflows/state?surface=workbench')){
            return new Promise((resolve,reject)=>{
              window.releaseSeatCheck=()=>{window.fetch=real;resolve(real(url,options));};
              options.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});
            });
          }
          if(options?.method==='PATCH'&&String(url).includes('/collab-mounts/')){
            window.seatStartedAt=performance.now();
            window.deliverLateSeat=()=>real(url,{...options,signal:undefined}).then(res=>res.status);
            return new Promise((resolve,reject)=>options.signal?.addEventListener('abort',()=>{
              window.seatTimedOut=true;reject(new DOMException('aborted','AbortError'));
            },{once:true}));
          }
          return real(url,options);
        };
        StarportAgentsRoom.showCollab(${q(mount.collabId)});
      })()`);
      await browser.click('.collab-sidebar-seat[data-role-id="reviewer_1"] .collab-seat-picker');
      await browser.wait("[...document.querySelectorAll('.collab-seat-popover [role=option]')].some(node=>node.textContent.includes('Reviewer'))");
      await browser.evaluate("[...document.querySelectorAll('.collab-seat-popover [role=option]')].find(node=>node.textContent.includes('Reviewer')).click()");
      await browser.wait('!!window.deliverLateSeat');
      await submit('保存超时保留这条');
      await until(()=>browser.evaluate("document.querySelector('#composer-seat-wait:not([hidden])')?.textContent.includes('正在核对席位')"),'desktop waiting hint',2400);
      if(snapshots){
        await browser.wait("document.querySelector('#toast').hidden");
        await browser.screenshot(join(snapshots,'01-desktop-seat-check.png'));
      }
      await browser.evaluate('openChat('+q(secondChat.id)+')');
      assert.equal(await browser.evaluate("document.querySelector('#composer-seat-wait').hidden"),true);
      await browser.evaluate('StarportAgentsRoom.setCollabMode('+q(secondChat.id)+','+q(mount.collabId)+')');
      await submit('另一个对话及时发送');
      await until(()=>store.messages(secondChat.id).some(row=>row.content==='另一个对话及时发送'),'another chat can send');
      assert.equal(await browser.evaluate('!!window.seatTimedOut'),false);
      await browser.evaluate('openChat('+q(chat.id)+')');
      await browser.wait('window.seatTimedOut === true');
      await until(()=>browser.evaluate("window.releaseSeatCheck && document.querySelector('#toast').textContent.includes('暂时无法核对')"),'save and reconciliation finish within the budget',4000);
      assert.ok(await browser.evaluate('performance.now()-window.seatStartedAt < 16700'));
      await browser.wait("document.querySelector('#composer-seat-wait').hidden");
      await browser.evaluate('window.releaseSeatCheck()');
      assert.equal(await browser.evaluate('window.deliverLateSeat()'),409);
      assert.equal(workflows.collaborationStore.mountById(mount.id).assignments.reviewer_1,other);
      assert.equal(await browser.evaluate("document.querySelector('#prompt').value"),'保存超时保留这条');
      await browser.evaluate('void sendInput()');
      await until(()=>store.messages(chat.id).some(row=>row.content==='保存超时保留这条'),'send succeeds after timeout');
    });

  });

for(const mobile of [false,true])test(`Edge starts a new collaboration after ${mobile?'mobile outbox delivery':'editing and resending'}`,
  {skip:!existsSync(edge),timeout:55000},async t=>{
    const directory=await mkdtemp(join(tmpdir(),'starport-collab-ack-'));
    const registry={list:async()=>[{...PROVIDERS.codex,installed:true,loggedIn:true}],
      resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),record(){}};
    const events=[];
    const hub=createHub({dataDir:join(directory,'data'),port:0,mobilePort:0,registry,muteAlerts:true,
      implementations:{codex:async({emit,goalObjective})=>{
        events.push(goalObjective);
        emit({type:'replace',text:'验收：通过'});emit({type:'final-answer',text:'验收：通过'});
      }},mobileOptions:{scan:()=>({lan:[{name:'Loopback',ip:'127.0.0.1'}]}),probe:async()=>({})}});
    const browser=await startEdge(join(directory,'edge'));
    t.after(async()=>{
      await browser.close();
      await hub.close();
      await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:200});
    });
    const {workflows,store}=hub;
    const chat=store.newChat({options:{codex:{model:'fixture-model'}},workspace:directory,title:'重试接收验收',project_bound:true,world_visible:false,provider:'codex'});
    const reviewer=workflows.createCompanion({model:'fixture-model',name:'Reviewer',provider:'codex'}).id;
    workflows.setPersonalPresence(reviewer,true);
    if(mobile){
      const second=workflows.createCompanion({model:'fixture-model',name:'Mobile Reviewer',provider:'codex'}).id;
      workflows.setPersonalPresence(second,true);
    }
    const mount=workflows.saveCollabMount(chat.id,{collabId:'builtin_review',assignments:{reviewer_1:reviewer}});
    const port=await hub.listen();
    assert.notEqual(port,3210);
    let origin='http://127.0.0.1:'+port;
    if(mobile){
      const admin=(suffix,method,body)=>fetch(origin+'/api/mobile/'+suffix,{method,
        headers:{'X-Hub-Token':hub.token},body:body&&JSON.stringify(body)});
      assert.equal((await admin('config','PATCH',{enabled:true})).status,200);
      const {code}=await (await admin('pair-code','POST')).json();
      origin='http://127.0.0.1:'+hub.mobileServer.address().port;
      const paired=await (await fetch(origin+'/api/mobile/pair',{method:'POST',body:JSON.stringify({code})})).json();
      await browser.viewport(390,844,true);
      await browser.call('Network.enable');
      await browser.call('Network.setCookie',{url:origin,name:'starport_device',value:paired.deviceToken,httpOnly:true});
    }
    const q=JSON.stringify;
    await browser.call('Page.navigate',{url:origin});
    await until(()=>browser.evaluate('typeof state!=="undefined" && state.loaded && globalThis.StarportWorkflows?.status==="ready"'),
      'Collaboration workbench did not finish starting',30000);
    await browser.evaluate('openChat('+q(chat.id)+')');
    await browser.wait('state.chat?.id==='+q(chat.id));
    const choose=()=>browser.evaluate('StarportAgentsRoom.setCollabMode('+q(chat.id)+','+q(mount.collabId)+')');
    await choose();
    await browser.evaluate(`(() => {
      const real=window.fetch;
      window.responsesLost=0;window.workPosts=[];
      window.fetch=async(url,opts)=>{
        const watched=opts?.method==='POST'&&(/\\/collab\\/run$|\\/queue$|\\/edit$/).test(String(url));
        const entry=watched&&{url,body:JSON.parse(opts.body)};
        if(entry)window.workPosts.push(entry);
        const response=await real(url,opts);
        if(entry){
          entry.status=response.status;
          if(response.ok&&String(url).endsWith('/collab/run')&&window.responsesLost<2){
            window.responsesLost++;
            throw new TypeError('隔离丢失回执');
          }
        }
        return response;
      };
    })()`);
    const submit=text=>browser.evaluate(`(() => {
      const prompt=document.querySelector('#prompt');
      prompt.value=${q(text)};prompt.dispatchEvent(new Event('input',{bubbles:true}));
      void sendInput();
    })()`);
    const rows=text=>store.messages(chat.id).filter(row=>row.role==='user'&&row.content===text);
    await submit('续一个 A');
    await browser.wait('window.responsesLost===2');
    await until(()=>rows('续一个 A').length===1&&workflows.runs.size===0,'initial collaboration ran once');
    const first=rows('续一个 A')[0];
    const afterFirst=events.length;
    if(mobile){
      await browser.wait('StarportMobileOffline.online');
      await browser.evaluate('StarportAgentsRoom.clearCollabMode('+q(chat.id)+','+q(mount.collabId)+')');
      await submit('中间消息 B');
      await browser.wait("window.workPosts.some(p=>p.body.text==='中间消息 B'&&p.body.clientId?.startsWith('mobile-')&&p.status===202)");
      await browser.wait("document.querySelector('#mobile-outbox').hidden && document.querySelector('#prompt').value === ''");
    }else{
      await browser.wait(`!!document.querySelector('[data-message-id="${first.id}"] .message-edit')`);
      await browser.evaluate(`(() => {
        document.querySelector('[data-message-id="${first.id}"] .message-edit').click();
        const area=document.querySelector('.message-edit-form textarea');
        area.value='中间消息 B';area.dispatchEvent(new Event('input',{bubbles:true}));
        document.querySelector('.message-edit-form').requestSubmit();
      })()`);
      await browser.wait("!document.querySelector('.message-edit-form')");
    }
    await until(()=>rows('中间消息 B').length===1&&!hub.runner.active.has(chat.id)&&workflows.runs.size===0,'intervening message accepted');
    await choose();
    await browser.wait('!StarportWorkflows.chatBusy('+q(chat.id)+') && !state.run');
    await submit('续一个 A');
    await browser.wait("window.workPosts.filter(p=>p.body.text==='续一个 A').length===3");
    const writes=await browser.evaluate("window.workPosts.filter(p=>p.body.text==='续一个 A')");
    assert.equal(writes[0].body.requestId,writes[1].body.requestId);
    assert.notEqual(writes[2].body.requestId,writes[0].body.requestId);
    await until(()=>rows('续一个 A').length===(mobile?2:1)&&events.length>afterFirst+1&&workflows.runs.size===0,
      'the new A actually executes');
    await browser.wait("document.querySelector('#prompt').value === ''");
    if(mobile)await t.test('390px mobile shows and clears the delayed seat check next to the composer',async()=>{
      await browser.evaluate(`(async()=>{
        applyLanguage('zh'); StarportTheme.set('sea');
        await StarportWorkflows.load({fresh:true});
        const real=window.fetch;
        window.fetch=async(url,options)=>{
          if(options?.method==='PATCH'&&String(url).includes('/collab-mounts/'))
            await new Promise(resolve=>window.releaseMobileSeat=resolve);
          return real(url,options);
        };
        StarportAgentsRoom.showCollab(${q(mount.collabId)});
      })()`);
      const menu='.collab-seat-popover';
      const choice=`[...document.querySelectorAll(${q(menu+' [role=option]')})]
        .find(node=>node.textContent.includes('Mobile Reviewer'))`;
      assert.equal(await browser.evaluate(`(() => {
        document.querySelector('.collab-sidebar-seat[data-role-id="reviewer_1"] .collab-seat-picker').click();
        return !!(${choice});
      })()`),true,'the seat menu opened');
      await browser.evaluate(`document.querySelector('#conversation').dispatchEvent(new Event('scroll'))`);
      assert.equal(await browser.evaluate('!!('+choice+')'),true,'message pane scroll leaves the seat menu open');
      await browser.evaluate(choice+'.click()');
      await browser.wait('!!window.releaseMobileSeat');
      await browser.evaluate("if(document.querySelector('#features').classList.contains('open')) document.querySelector('#features-toggle').click()");
      await submit('手机核对后发送');
      try{
        await until(()=>browser.evaluate("document.querySelector('#composer-seat-wait:not([hidden])')?.textContent.includes('正在核对席位')"),'mobile waiting hint',2400);
        assert.ok(await browser.evaluate(`(() => {
          const hint=document.querySelector('#composer-seat-wait').getBoundingClientRect();
          const input=document.querySelector('#prompt').getBoundingClientRect();
          return hint.top>=0 && hint.bottom<=input.top && hint.right<=innerWidth;
        })()`));
        const snapshots=process.env.STARPORT_SEAT_SCREENSHOTS;
        if(snapshots){
          await mkdir(snapshots,{recursive:true});
          await browser.wait("document.querySelector('#toast').hidden");
          await browser.screenshot(join(snapshots,'02-mobile-390-seat-check.png'));
        }
      }finally{await browser.evaluate('window.releaseMobileSeat()');}
      await until(()=>rows('手机核对后发送').length===1,'mobile sends after the save');
      await browser.wait("document.querySelector('#composer-seat-wait').hidden");
    });
  });

test('Edge starts fresh after changing, continuing or cancelling a queue entry with a lost receipt',
  {skip:!existsSync(edge),timeout:55000},async t=>{
    const folder=await mkdtemp(join(tmpdir(),'starport-seat-queue-actions-'));
    const registry={list:async()=>[{...PROVIDERS.codex,installed:true,loggedIn:true}],
      resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),record(){}};
    let calls=0;
    const hub=createHub({dataDir:join(folder,'data'),port:0,mobilePort:0,registry,muteAlerts:true,
      implementations:{codex:async({emit})=>{
        calls++;
        emit({type:'replace',text:'验收：通过'});emit({type:'final-answer',text:'验收：通过'});
      }}});
    const browser=await startEdge(join(folder,'edge'));
    t.after(async()=>{
      await browser.close();await hub.close();
      await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});
    });
    const {store,runner,workflows}=hub;
    const reviewer=workflows.createCompanion({model:'fixture-model',name:'Reviewer',provider:'codex'}).id;
    workflows.setPersonalPresence(reviewer,true);
    const actions=['edit-auto','send-ready','send-held','refresh-seats','delete','cancel-edit','dispatch-push'];
    const chats=actions.map(title=>store.newChat({options:{codex:{model:'fixture-model'}},title,workspace:folder,project_bound:true,world_visible:false}));
    const mounts=chats.map(chat=>workflows.saveCollabMount(chat.id,{collabId:'builtin_review',assignments:{reviewer_1:reviewer}}));
    const port=await hub.listen();
    assert.notEqual(port,3210);
    const q=JSON.stringify;
    await browser.call('Page.navigate',{url:'http://127.0.0.1:'+port});
    await browser.wait('typeof state!=="undefined" && state.loaded && globalThis.StarportWorkflows?.status==="ready"');
    await browser.evaluate(`(() => {
      applyLanguage('zh'); StarportTheme.set('sea');
      const real=window.fetch;
      window.fetch=async(url,options)=>{
        const path=String(url), watched=options?.method==='POST'&&(path.endsWith('/queue')||path.endsWith('/collab/run'));
        if(watched)window.queuePosts.push({url:path,body:JSON.parse(options.body)});
        const response=await real(url,options);
        if(watched&&path.endsWith('/queue')&&response.ok&&window.queueLosses++<2)
          throw new TypeError('lost queue acknowledgement');
        return response;
      };
    })()`);
    for(const [index,action] of actions.entries())await t.test(action,async()=>{
      const chat=chats[index],mount=mounts[index],text='重复 A '+action;
      await browser.evaluate('openChat('+q(chat.id)+')');
      await browser.wait('state.chat?.id==='+q(chat.id));
      await browser.evaluate('StarportAgentsRoom.setCollabMode('+q(chat.id)+','+q(mount.collabId)+'); window.queuePosts=[]; window.queueLosses=0');
      runner.dispatching.add(chat.id);
      try{
        assert.match(await browser.evaluate("StarportWorkflows.queueCollab("+q(chat.id)+","+q({mountId:mount.id})+","+
          q(text)+",{fromComposer:false}).catch(error=>error.message)"),/lost queue acknowledgement/);
      }finally{runner.dispatching.delete(chat.id);}
      const [row]=store.queue.list(chat.id);
      const button=(label)=>browser.evaluate(`[...document.querySelectorAll('.queue-item[data-queue-id="${row.id}"] button')]
        .find(node=>node.textContent.trim()===${q(label)} && !node.disabled)?.click()`);
      const count=text=>store.messages(chat.id).filter(message=>message.role==='user'&&message.content===text).length;
      const pendingExpression=`(() => {
        const {url,body:{clientId,...body}}=window.queuePosts[0];
        return StarportWorkRequests.has(url.slice(url.indexOf('/api/')+4),body);
      })()`;
      const assertRetired=async()=>assert.equal(await browser.evaluate(pendingExpression),false,'exact request is retired');
      await browser.wait(`!!document.querySelector('.queue-item[data-queue-id="${row.id}"]')`);
      assert.equal(await browser.evaluate(pendingExpression),true);
      if(action==='edit-auto'||action==='cancel-edit'){
        await button('修改');
        await browser.wait("!!document.querySelector('.queue-editor')");
        if(action==='cancel-edit')await button('取消');
        else {
          await browser.evaluate(`(() => {
            const field=document.querySelector('.queue-editor');
            field.value='修改为 B';field.dispatchEvent(new Event('input',{bubbles:true}));
          })()`);
          await button('保存');
        }
        await browser.wait("!document.querySelector('.queue-editor')");
        await until(()=>count(action==='edit-auto'?'修改为 B':text)===1,'changed queue entry dispatched');
      }else if(action==='delete'){
        await button('删除');
        await until(()=>!store.queue.get(chat.id,row.id),'queue entry cancelled');
      }else if(action==='dispatch-push'){
        store.queue.edit(chat.id,row.id,row.revision,'另一个窗口改为 B');
        const result=await runner.dispatchQueue(chat.id);
        await workflows.runs.get(result.run)?.promise;
        await browser.wait("state.messages.some(m=>m.content==='另一个窗口改为 B')");
      }else{
        if(action==='refresh-seats'){
          store.queue.change(row,'held',{...row.details,seatSnapshotInvalid:true});
          runner.broadcast('message',runner.packet(chat.id));
        }else if(action==='send-ready'){
          await browser.wait("document.querySelector('.queue-pause-toggle')?.textContent==='暂停队列'");
          await browser.evaluate("document.querySelector('.queue-pause-toggle').click()");
        }else{
          runner.pauseQueue(chat.id);
        }
        await browser.wait("state.queuePaused && document.querySelector('.queue-pause-toggle')?.textContent==='继续发送'");
        if(action==='refresh-seats'){
          await button('改用当前席位');
          await browser.wait("state.queue.some(item=>!item.details.seatSnapshotInvalid)");
          await assertRetired();
        }
        await browser.wait("!document.querySelector('.queue-pause-toggle')?.disabled");
        await browser.evaluate("document.querySelector('.queue-pause-toggle').click()");
        await until(()=>count(text)===1,'manually sent queue entry started');
        await until(async()=>!await browser.evaluate(pendingExpression),'resume retires the exact request');
      }
      await until(()=>!workflows.runs.size&&!runner.dispatching.has(chat.id),'the queue operation has settled');
      await browser.wait('!state.queue.length && !StarportWorkflows.chatBusy('+q(chat.id)+')');
      const originalCount=count(text),previousCalls=calls;
      await browser.evaluate(`(() => {
        const field=document.querySelector('#prompt');
        field.value=${q(text)};field.dispatchEvent(new Event('input',{bubbles:true}));
        void sendInput();
      })()`);
      await browser.wait('window.queuePosts.length===3');
      const [old,duplicate,current]=await browser.evaluate('window.queuePosts');
      assert.equal(old.body.clientId,duplicate.body.clientId);
      assert.equal(current.url.endsWith('/collab/run'),true);
      assert.notEqual(current.body.requestId,old.body.clientId);
      await until(()=>count(text)===originalCount+1&&calls>previousCalls,'the fresh submission actually executes');
    });
  });
