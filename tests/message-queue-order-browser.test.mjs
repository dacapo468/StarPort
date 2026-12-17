import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

const js=JSON.stringify;
test('Edge reorders the queue by mouse, touch and keyboard, persists and syncs the order', {skip:!existsSync(edge),timeout:95000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-queue-order-edge-'));
  const release=Promise.withResolvers();
  const hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),muteAlerts:true,registry:{
    list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({command:process.execPath}),
    probe:async()=>({loggedIn:true}),models:async()=>({models:[]}),record(){}
  },implementations:{codex:async({emit})=>{await release.promise;emit({type:'replace',text:'隔离回执'});}},
  mobileOptions:{scan:()=>({lan:[{name:'Loopback',ip:'127.0.0.1'}]}),probe:async()=>({})}});
  let browser;
  t.after(async()=>{release.resolve();await browser?.close();await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});});
  const origin='http://127.0.0.1:'+await hub.listen();
  const {store,runner,workflows}=hub;
  store.setSetting('workbench.firstTheme',false);
  const chat=store.newChat({options:{codex:{model:'fixture-model'}},title:'等待队列排序',provider:'codex',workspace:dir});
  const records=workflows.collaborationStore;
  const people=['Claude','ChatGPT','Gemini','DeepSeek'].map((name,index)=>{
    const person=workflows.createCompanion({name,provider:'codex',avatar:name[0],gearVersion:2,
      gears:[{id:'main',name:'Standard',model:'isolated-'+index}]},{id:'person'+index});
    workflows.setPersonalPresence(person.id,true);
    return person.id;
  });
  const mount=records.saveMount(chat.id,{collabId:'builtin_all_hands',assignments:{
    commander:people[0],scout:people[1],builder:people[2],inspector:people[3]}});
  await runner.start(chat.id,'先执行当前任务');
  const a=runner.enqueue(chat.id,{clientId:'first',text:'第一条排队消息'}).queued;
  const b=runner.enqueue(chat.id,{clientId:'second',text:'第二条排队消息'}).queued;
  const team=runner.enqueue(chat.id,{clientId:'team',text:'协作排队消息',collab:{mountId:mount.id}}).queued;
  const selector=row=>'.queue-item[data-queue-id="'+row.id+'"]';
  const handle=row=>selector(row)+' .queue-grip';
  browser=await startEdge(join(dir,'edge'));
  const {evaluate,call,wait}=browser;
  const enter=async(page,url=origin)=>{
    await page.call('Page.navigate',{url});
    await page.wait('typeof state!=="undefined" && state.loaded');
    await page.evaluate("applyLanguage('zh');openChat("+js(chat.id)+")");
    await page.wait("document.querySelectorAll('.queue-item').length>=3");
  };
  const readOrder=page=>page.evaluate("[...document.querySelectorAll('.queue-item')].map(row=>row.dataset.queueId)");
  const assertOrder=async(page,expected)=>{
    const ids=expected.map(row=>row.id);
    await until(async()=>js(await readOrder(page))===js(ids),'queue DOM order '+ids.join(', '));
    assert.deepEqual(store.queue.list(chat.id).map(row=>row.id),ids);
  };
  const center=async(page,sel)=>{
    const point=await page.evaluate(`(() => {
      const node=document.querySelector(${js(sel)});
      if(!node)return null;
      const rect=node.getBoundingClientRect();
      return {x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)};
    })()`);
    assert.ok(point,'expected '+sel);
    return point;
  };
  const mouse=(type,point)=>call('Input.dispatchMouseEvent',{type,...point,button:'left',
    buttons:type==='mouseReleased'?0:1,clickCount:1});
  const mouseDrag=async(from,to)=>{
    const start=await center(browser,handle(from)),end=await center(browser,handle(to));
    assert.ok(await evaluate(`!!document.elementFromPoint(${start.x},${start.y})?.closest('.queue-grip')`),'drag handle must be visible');
    await mouse('mousePressed',start);
    await mouse('mouseMoved',end);
    await wait("!!document.querySelector('.queue-drop-before,.queue-drop-after')");
    return end;
  };
  await browser.viewport(1440,900);
  await enter(browser);
  const admin=(path,method,body)=>fetch(origin+'/api/mobile/'+path,{method,headers:{
    'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:body&&js(body)});
  assert.equal((await admin('config','PATCH',{enabled:true,computerName:'隔离验收'})).status,200);
  const mobile='http://127.0.0.1:'+hub.mobileServer.address().port;
  const {code}=await (await admin('pair-code','POST')).json();
  const paired=await (await fetch(mobile+'/api/mobile/pair',{method:'POST',body:js({code})})).json();
  const observer=await browser.newWindow();
  await observer.viewport(390,844,true);
  await observer.call('Network.enable');
  await observer.call('Network.setCookie',{url:mobile,name:'starport_device',value:paired.deviceToken,httpOnly:true});
  await observer.call('Emulation.setTouchEmulationEnabled',{enabled:true});
  await enter(observer,mobile);
  const touch=(type,point)=>observer.call('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]});
  await call('Page.bringToFront');
  assert.equal(await evaluate("document.querySelectorAll('.queue-seat-avatar').length"),4);
  const output=process.env.STARPORT_QUEUE_ORDER_SCREENSHOTS;
  if(output){
    await mkdir(output,{recursive:true});
    for(const [width,height] of [[1440,900],[700,860]]){
      await browser.viewport(width,height);
      for(const theme of ['sea','port','deep-space','light']){
        await evaluate('StarportTheme.set('+js(theme)+')');
        await evaluate("document.querySelector('.queue-items').scrollTop=0");
        const end=await mouseDrag(team,b);
        await browser.screenshot(join(output,theme+'-'+width+'-drag.png'));
        await browser.escape();
        await mouse('mouseReleased',end);
      }
    }
    await browser.viewport(1440,900);
    await observer.call('Page.bringToFront');
    for(const theme of ['sea','port','deep-space','light']){
      await observer.evaluate('StarportTheme.set('+js(theme)+');document.querySelector(".queue-items").scrollTop=0');
      await touch('touchStart',await center(observer,handle(team)));
      await touch('touchMove',await center(observer,handle(b)));
      await observer.wait("!!document.querySelector('.queue-drop-before')");
      await observer.screenshot(join(output,theme+'-390-drag.png'));
      await touch('touchCancel');
    }
    await call('Page.bringToFront');
  }
  const end=await mouseDrag(team,a);
  await mouse('mouseReleased',end);
  await assertOrder(browser,[team,a,b]);
  await assertOrder(observer,[team,a,b]);
  await observer.call('Page.bringToFront');
  const start=await center(observer,handle(a)),target=await center(observer,handle(b));
  await touch('touchStart',start);
  await touch('touchMove',target);
  await observer.wait("!!document.querySelector('.queue-drop-after')");
  await touch('touchEnd');
  await assertOrder(browser,[team,b,a]);
  await assertOrder(observer,[team,b,a]);
  await call('Page.bringToFront');
  await evaluate('document.querySelector('+js(handle(b))+').focus()');
  for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',
    {type,key:'ArrowUp',code:'ArrowUp',windowsVirtualKeyCode:38,modifiers:1});
  await assertOrder(browser,[b,team,a]);
  await wait('document.activeElement.matches('+js(handle(b))+')');
  await enter(browser);
  await assertOrder(browser,[b,team,a]);

  const stale=await mouseDrag(b,team);
  const d=runner.enqueue(chat.id,{clientId:'fourth',text:'第四条排队消息'}).queued;
  await assertOrder(browser,[b,team,a,d]);
  await wait("!document.querySelector('.queue-drop-before,.queue-drop-after')");
  await mouse('mouseReleased',stale);
  await assertOrder(observer,[b,team,a,d]);

  const action=(row,label)=>evaluate(`[...document.querySelector(${js(selector(row))}).querySelectorAll('.queue-action')]
    .find(button=>button.textContent===t(${js(label)})).click()`);
  await action(team,'删除');
  await assertOrder(browser,[b,a,d]);
  await action(a,'修改');
  await wait("!!document.querySelector('.queue-editor')");
  assert.equal(await evaluate("document.querySelectorAll('.queue-grip:not(:disabled)').length"),0);
  await evaluate(`(() => {
    const row=document.querySelector(${js(selector(a))}),data=new DataTransfer();
    data.items.add(new File(['test'], 'dropped.txt', {type:'text/plain'}));
    const event=new DragEvent('dragover',{dataTransfer:data,bubbles:true,cancelable:true});
    row.dispatchEvent(event);
    if(!event.defaultPrevented)throw Error('File dragover was not accepted');
    row.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
  })()`);
  await wait("!!document.querySelector('.queue-editor') && !!document.querySelector('.queue-item .attachment-chip')");
  await action(a,'保存');
  await wait("!document.querySelector('.queue-editor')");
  assert.equal(store.queue.get(chat.id,a.id).details.attachments[0].name,'dropped.txt');
  release.resolve();
  await until(()=>!runner.active.has(chat.id)&&!store.queue.list(chat.id).length,'queue drains');
  assert.deepEqual(store.messages(chat.id).filter(row=>row.role==='user').map(row=>row.content),
    ['先执行当前任务',b.content,a.content,d.content]);
});
