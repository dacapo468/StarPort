import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { edge, startEdge } from './edge-session.mjs';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';

test('message layout, citation, avatars, draft forks and edit across two windows', {skip:!existsSync(edge),timeout:80000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-message-ui-'));
  const shots=process.env.STARPORT_MESSAGE_SCREENSHOTS;
  const registry={list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({command:process.execPath}),
    probe:async()=>({nativeAutoReview:true}),models:async()=>({models:[]}),record(){}};
  const hub=createHub({port:0,dataDir:join(dir,'data'),registry,implementations:{codex:async({emit})=>emit({type:'final-answer',text:'Edited answer'})}});
  const clients=[];
  t.after(async()=>{await Promise.all(clients.map(c=>c.close()));await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200});});
  const port=await hub.listen();assert.notEqual(port,3210);t.diagnostic('Isolated workbench port '+port);
  const {store}=hub;
  const project=store.workbench.create({name:'Message area',workspace:dir});
  const chat=title=>store.newChat({options:{codex:{model:'fixture-model'}},project_id:project.id,project_bound:1,world_visible:0,workspace:dir,provider:'codex',title});
  const other=chat('资料'), note=store.message(other.id,'assistant','codex','引用位置');
  const source=chat('消息区');
  const link='[《资料》](#starport-chat='+other.id+'&message='+note.id+')';
  const dates=[new Date(),new Date(),new Date(),new Date()];
  dates[0].setDate(dates[0].getDate()-1);dates[0].setHours(23,59,0,0);
  dates[1].setHours(0,1,0,0);dates[2].setHours(0,10,59,999);dates[3].setHours(0,20,59,999);
  const rows=['原问题','前文见'+link,'继续讨论','稍后再看'].map((content,i)=>{
    const role=i%2?'assistant':'user';
    const msg=store.message(source.id,role,i===1?'claude':'codex',content,i===3?'interrupted':'complete',i===1?{
      usage:{input_tokens:14,cache_read_input_tokens:86},
      memory:{ids:['one'],sources:[{title:'资料'}]},notices:['较早的 13 条消息未直接附带给本次模型。',
        '摘要之后另有 4 条消息未直接附带给本次模型。','有 2 条较早的消息既未经整理也未附带。',
        '最新请求或本轮材料超过原工具的传输上限。','知识目录不可用。']}: {});
    store.db.prepare('UPDATE messages SET created=? WHERE id=?').run(dates[i].toISOString(),msg.id);return msg;
  });
  const open=async(label)=>{
    const c=await startEdge(join(dir,label));clients.push(c);
    await c.viewport(1280,820);await c.call('Page.navigate',{url:'http://127.0.0.1:'+port});
    await c.wait('document.readyState==="complete" && state.chats.length');
    await c.evaluate('openChat('+JSON.stringify(source.id)+')');return c;
  };
  const c=await open('first'),otherWindow=await open('second');
  const {evaluate,click,wait}=c;
  await evaluate("applyLanguage('zh')");
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.message-time-divider time'),n=>[n.textContent,!!n.dateTime,!!n.title])"),
    [['昨天 23:59',true,true],['00:01',true,true],['00:20',true,true]]);
  assert.equal(await evaluate("const divider=$('.message-time-divider');renderMessages();divider===$('.message-time-divider')"),true);
  assert.equal(await evaluate("applyLanguage('en');$('.message-time-divider').innerText"),'Yesterday 23:59');
  assert.equal(await evaluate("!!$('#messages .history-sources, #messages .memory-receipt, .message-header time, .message.user .message-header')"),false);
  assert.equal(await evaluate("document.querySelectorAll('#messages .notice').length"),2);
  assert.ok(await evaluate("!!$('.notice .context-settings-link') && !!$('.message-status-note')"));
  const sampleDates = () => evaluate("(()=>{const today=new Date(2025,8,18), at=d=>dividerFor({id:'fixture',created:d.toISOString()},d,today).textContent;return [at(new Date(2025,8,16,3,4)),at(new Date(2024,11,31,23,5))]})()");
  assert.deepEqual(await sampleDates(),['Sep 16, 03:04','Dec 31, 2024, 23:05']);
  await evaluate("applyLanguage('zh')");
  assert.deepEqual(await sampleDates(),['9月16日 03:04','2024年12月31日 23:05']);
  const selector=(i,rest)=>'[data-message-id="'+rows[i].id+'"] '+rest;
  const actions=i=>evaluate('Array.from(document.querySelectorAll('+JSON.stringify(selector(i,'.message-actions button'))+'),b=>[b.className,b.title===b.getAttribute("aria-label")&&!!b.title])');
  assert.deepEqual(await actions(0),[['message-branch',true],['message-edit',true],['message-copy',true]]);
  assert.deepEqual(await actions(1),[['message-copy',true],['message-branch',true]]);
  const sizes=()=>evaluate("Array.from(document.querySelectorAll('.message-actions button:not([hidden])'),b=>[b.offsetWidth,b.offsetHeight])");
  assert.ok((await sizes()).every(([w,h])=>w===28 && h===28));
  await c.call('Emulation.setTouchEmulationEnabled',{enabled:true});
  await wait("matchMedia('(pointer: coarse)').matches");
  assert.ok((await sizes()).every(([w,h])=>w>=44 && h>=44));
  await c.call('Emulation.setTouchEmulationEnabled',{enabled:false});
  await wait("matchMedia('(hover: hover)').matches");

  // Keyboard focus keeps the first toolbar visible while the pointer reveals the second.
  await evaluate("$('#conversation').scrollTo(0,0);$('.message.user .message-copy').focus({preventScroll:true})");
  const point=await evaluate("(()=>{const r=$('.message.assistant .message-copy').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
  await c.call('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await wait("[...document.querySelectorAll('.message-actions')].slice(0,2).every(n=>getComputedStyle(n).opacity==='1')");
  assert.match(await evaluate("$('.message-cache-stat').innerText"),/86%/);
  if(shots)await c.screenshot(join(shots,'hover-actions.png'));
  await evaluate("document.activeElement.blur()");
  await c.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  for(const theme of ['sea','port','deep-space']){
    await evaluate('StarportTheme.set('+JSON.stringify(theme)+')');
    // Wait for the theme transition. Deep Space uses an amber link and the other two use blue.
    await wait(`(() => {
      const link = $('.starport-chat-link');
      const sample = document.createElement('span');
      sample.style.color = 'var(--chat-link-blue)';
      document.body.append(sample);
      const expected = getComputedStyle(sample).color;
      sample.remove();
      return getComputedStyle(link).color === expected;
    })()`, 'Link did not settle on the ' + theme + ' theme color');
    const [color,notice,bar]=await evaluate("[getComputedStyle($('.starport-chat-link')).color,getComputedStyle($('.notice')).backgroundColor,getComputedStyle($('.notice')).borderLeftWidth]");
    const rgb=color.match(/\d+/g).map(Number);
    assert.ok(theme==='deep-space' ? rgb[0]>rgb[1] && rgb[1]>rgb[2] : rgb[2]>rgb[0],theme+' '+color);
    assert.match(notice,/0\.07/);assert.equal(bar,'2px');
    if(shots)await c.screenshot(join(shots,theme+'.png'));
  }
  await c.viewport(390,800);
  await wait("(()=>{const img=$('.message-user-avatar'), r=img.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===img;})()", 'Narrow layout settled');
  assert.ok(await evaluate("(()=>{const rect=s=>document.querySelector('.message.user '+s).getBoundingClientRect(),b=rect('.message-body'),a=rect('.message-actions'),v=rect('img'); return Math.abs(v.top-b.top)<1 && Math.abs(a.right-b.right)<1 && Math.abs(v.left-b.right-10)<1 && v.width===28 && v.right<=innerWidth;})()"));
  if(shots)await c.screenshot(join(shots,'narrow.png'));
  await c.viewport(1280,820);
  await evaluate("api('/user-profile/avatar','POST',{revision:0,dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII='}).then(StarportUserProfile.receive)");
  await wait("Array.from(document.querySelectorAll('.message-user-avatar')).every(img=>img.src.startsWith('blob:')&&img.naturalWidth===2)");
  await evaluate("api('/user-profile/avatar','DELETE',{revision:1}).then(StarportUserProfile.receive)");
  await wait("$('.message-user-avatar').src.endsWith('navigator-male.png')");
  await click('.starport-chat-link');
  await wait('state.chat.id==='+JSON.stringify(other.id)+' && !!$(".history-highlight")');
  await evaluate('openChat('+JSON.stringify(source.id)+')');
  await click(selector(0,'.message-branch'));
  await wait("!!$('.branch-origin') && $('#prompt').value==='原问题' && document.activeElement===$('#prompt')");
  assert.equal(await evaluate("localStorage.getItem(draftKey())"),'原问题');
  assert.equal(await evaluate("state.messages.length"),0);
  await evaluate('openChat('+JSON.stringify(source.id)+')');
  await click(selector(0,'.message-edit'));assert.ok(await evaluate("document.activeElement===$('.message-edit-form textarea') && !!$('.message-edit-form small')"));
  assert.ok(await evaluate("const area=$('.message-edit-form textarea');area.selectionStart===area.value.length && area.selectionEnd===area.value.length && !area.closest('.user-message-main').querySelector('.message-actions')"));
  for(const theme of ['sea','port','deep-space']){
    await evaluate('StarportTheme.set('+JSON.stringify(theme)+')');
    assert.ok(await evaluate("(()=>{const [cancel,save]=$('.message-edit-buttons').children; const style=getComputedStyle(area);return style.boxSizing==='border-box' && style.outlineStyle!=='none' && getComputedStyle(cancel).backgroundColor!==getComputedStyle(save).backgroundColor})()"));
  }
  await c.call('Input.imeSetComposition',{text:'ni',selectionStart:2,selectionEnd:2});
  await evaluate("state.chat.title+='!';renderMessages({stickToBottom:false});true");
  assert.ok(await evaluate("area.isConnected && document.activeElement===area && area.value.endsWith('ni')"));
  await c.call('Input.insertText',{text:'你'});
  assert.ok(await evaluate("area.value.endsWith('你')"));
  await evaluate("$('.message-edit-form').scrollIntoView({block:'center',behavior:'instant'})");
  await wait("(()=>{const box=$('#conversation').getBoundingClientRect(),form=$('.message-edit-form').getBoundingClientRect();return form.top>=box.top && form.bottom<=box.bottom})()");
  if(shots){
    await wait("$('#toast').hidden");
    await c.screenshot(join(shots,'edit-form.png'));
  }
  await c.escape();await wait("!$('.message-edit-form')");
  for(const flag of ['collabRunning','workflowRunning']){
    const blocked=await evaluate("(()=>{const flag="+JSON.stringify(flag)+", previous=state[flag];state[flag]=true;try{document.querySelector("+JSON.stringify(selector(0,'.message-edit'))+").click();return !$('.message-edit-form')}finally{state[flag]=previous}})()");
    assert.ok(blocked,flag);
  }
  await click(selector(0,'.message-edit'));
  await evaluate("window.editRequestBody=null;const originalApi=api;api=(path,method,body,...rest)=>{if(path.endsWith('/edit'))window.editRequestBody=body;return originalApi(path,method,body,...rest)}");
  await evaluate("const field=$('.message-edit-form textarea');field.value='Edited question';field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))");
  for(const page of [c,otherWindow])await page.wait("state.messages.length===2 && state.messages[0].content==='Edited question' && state.messages[1].status==='complete' && !$('.message-edit-form')");
  assert.equal(await evaluate("document.querySelectorAll('#messages > .message').length"),2);
  assert.deepEqual(await evaluate('window.editRequestBody'),{text:'Edited question'});
  assert.deepEqual(c.errors,[]);assert.deepEqual(otherWindow.errors,[]);
});
