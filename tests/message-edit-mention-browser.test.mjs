import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('editing and resending mentions in Edge preserves the selected recipients and visibility',
  {skip:!existsSync(edge),timeout:90000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'starport-edit-mention-edge-'));
    const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,muteAlerts:true,
      registry:{list:async()=>[{...PROVIDERS.codex,installed:true,loggedIn:true}],
        resolve:()=>({command:process.execPath}),probe:async()=>({loggedIn:true,nativeAutoReview:true}),
        models:async()=>({models:[]}),record(){}},
      implementations:{codex:async({emit})=>emit({type:'final-answer',text:'Fixture answer'})}});
    let browser;
    t.after(async()=>{
      try{await browser?.close();}
      finally{
        await hub.close();
        await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});
      }
    });
    const {store,workflows}=hub;
    const project=store.workbench.create({name:'Mention edits',workspace:dir});
    const chat=store.newChat({project_bound:1,project_id:project.id,world_visible:0,workspace:dir,
      title:'Mention edit fixture',provider:'codex',options:{codex:{model:'fixture'}}});
    const partner=(name,id)=>{
      const member=workflows.createCompanion({name,provider:'codex',model:'fixture'},{id});
      workflows.setPersonalPresence(id,true);
      return member;
    };
    const current=partner('Current','edit-current'), other=partner('Reviewer','edit-reviewer');
    partner('Namesake','namesake-first');
    const namesake=partner('Namesake','namesake-second');
    store.setSetting('world.chatCompanions',{[chat.id]:current.id});
    const mount=workflows.collaborationStore.saveMount(chat.id,{
      collabId:'builtin_council',assignments:{host:current.id,panel_1:other.id,panel_2:namesake.id}});
    const origin='http://127.0.0.1:'+await hub.listen();
    const initial=await workflows.dispatch(chat.id,{text:'@Reviewer initial request'});
    await workflows.runs.get(initial.message.details.workflowRun.id)?.promise;
    browser=await startEdge(join(dir,'edge'));
    const {call,evaluate,click,wait,escape}=browser;
    const q=JSON.stringify;
    await browser.viewport(1280,780);
    await call('Page.navigate',{url:origin});
    await wait('typeof state!=="undefined" && state.loaded && globalThis.StarportWorkflows?.status==="ready" && !!globalThis.StarportAgentsRoom');
    await evaluate(`applyLanguage('zh'); openChat(${q(chat.id)})`);
    await wait(`state.chat?.id===${q(chat.id)} && !StarportWorkflows.chatBusy(state.chat.id)`);
    await evaluate(`StarportAgentsRoom.setCollabMode(${q(chat.id)},${q(mount.collabId)})`);
    assert.equal(await evaluate(`StarportAgentsRoom.selectedCollabRunTarget(${q(chat.id)})?.collabId`),mount.collabId);

    const form='.message-edit-form', area=form+' textarea', toggle=form+' .room-one-way';
    const field=`$(${q(area)})`;
    const begin=async user=>{
      const button=`[data-message-id="${user.id}"] .message-edit`;
      await wait(`!!$(${q(button)}) && !state.run && !StarportWorkflows.chatBusy(state.chat.id)`);
      await click(button);
      await wait(`document.activeElement===${field}`);
    };
    const replace=text=>evaluate(`(() => {
      const field=${field};
      field.value=${q(text)};field.setSelectionRange(field.value.length,field.value.length);
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    const pressed=()=>evaluate(`$(${q(toggle)}).getAttribute('aria-pressed')`);
    const hint=()=>evaluate(`$(${q(form+' .message-edit-recipients')}).textContent`);
    const save=async(text,kind)=>{
      await click(form+' [type=submit]');
      await wait(`!$(${q(form)}) && state.messages.some(row=>row.role==='user'&&row.content===${q(text)})
        && state.messages.at(-1)?.status==='complete' && !state.run && !StarportWorkflows.chatBusy(state.chat.id)`);
      const rows=store.messages(chat.id), card=rows.at(-1).details.workflowRun;
      assert.equal(card?.kind,kind);
      assert.equal(await evaluate(`Boolean($('.wf-card'))`),Boolean(kind));
      return {user:rows.at(-2),card};
    };
    await begin(initial.user);
    assert.equal(await hint(),'点名：Reviewer');
    assert.equal(await pressed(),'false');
    assert.equal(await evaluate(`$(${q(toggle)}).hidden`),false);
    await replace('@Reviewer revised request');
    const revised=await save('@Reviewer revised request','adhoc');
    assert.equal(revised.card.steps[0].companionId,other.id);

    await begin(revised.user);
    await replace('@Current independent review');
    await evaluate(`$(${q(toggle)}).focus(); $(${q(toggle)}).click();
      window.originalEditor=${field};
      state.messages=state.messages.map(row=>row.id===${q(revised.user.id)}?{...row,content:row.content+' '}:row);
      renderMessages({stickToBottom:false});`);
    assert.equal(await evaluate(`${field}===window.originalEditor`),true);
    assert.equal(await pressed(),'true');
    assert.equal(await hint(),'点名：Current');
    const isolated=await save('@Current independent review','adhoc');
    assert.equal(isolated.card.isolated,true);

    await begin(isolated.user);
    assert.equal(await pressed(),'true');
    await replace('@Current still independent');
    const isolatedAgain=await save('@Current still independent','adhoc');
    assert.equal(isolatedAgain.card.isolated,true);
    assert.notEqual(isolatedAgain.card.steps[0].deskChatId,isolated.card.steps[0].deskChatId);

    await begin(isolatedAgain.user);
    await click(toggle);
    assert.equal(await pressed(),'false');
    assert.equal(await hint(),'');
    await replace('@Current shared review');
    const direct=await save('@Current shared review',undefined);
    assert.equal(direct.user.details.dispatch,undefined);

    await begin(direct.user);
    await evaluate(`$('#conversation').scrollTop=0; ${field}.select()`);
    const type=text=>call('Input.insertText',{text});
    await type('@');
    const list=form+' .mention-picker';
    await wait(`!!$(${q(list)})`);
    assert.equal(await evaluate(`$(${q(list)}).classList.contains('opens-below') &&
      $(${q(list)}).getBoundingClientRect().top>${field}.getBoundingClientRect().bottom &&
      $(${q(list)}).getBoundingClientRect().height>=42 &&
      $(${q(list)}).getBoundingClientRect().bottom<$('#conversation').getBoundingClientRect().bottom`),true);
    await escape();
    assert.equal(await evaluate(`!!$(${q(form)}) && !$(${q(list)})`),true);
    await type('Namesake');
    const options=list+' [role=option]';
    await wait(`document.querySelectorAll(${q(options)}).length===2`);
    await click(form+' [type=submit]');
    await wait(`!!$(${q(form)}) && $('#toast').textContent.includes('同名伙伴')`);
    const key=async(key,windowsVirtualKeyCode)=>{
      for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode});
    };
    if(!(await evaluate(`$(${q(options+'[aria-selected="true"]')}).textContent.includes(${q(namesake.id.slice(-6))})`)))
      await key('ArrowDown',40);
    await key('Tab',9);
    await type('selected by identity');
    const bound=await save('@Namesake selected by identity','adhoc');
    assert.equal(bound.card.steps[0].companionId,namesake.id);
    assert.deepEqual(bound.user.details.mentionRefs,[{start:0,end:9,companionId:namesake.id}]);

    await begin(bound.user);
    assert.equal(await hint(),'点名：Namesake');
    await evaluate(`${field}.setSelectionRange(0,0)`);
    await type('Prefix ');
    const shifted=await save('Prefix @Namesake selected by identity','adhoc');
    assert.equal(shifted.card.steps[0].companionId,namesake.id);
    assert.deepEqual(shifted.user.details.mentionRefs,[{start:7,end:16,companionId:namesake.id}]);

    await begin(shifted.user);
    await evaluate(`${field}.select()`);
    await type('@Namesake');
    await wait(`document.querySelectorAll(${q(options)}).length===2`);
    const point=await evaluate(`(() => {
      const row=[...document.querySelectorAll(${q(options)})].find(row=>row.textContent.includes('first'));
      const {left,top,width,height}=row.getBoundingClientRect();
      return {x:left+width/2,y:top+height/2};
    })()`);
    for(const type of ['mousePressed','mouseReleased'])
      await call('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    await type('picked by click');
    const clicked=await save('@Namesake picked by click','adhoc');
    assert.equal(clicked.card.steps[0].companionId,'namesake-first');

    assert.equal(await evaluate(`StarportAgentsRoom.selectedCollabRunTarget(${q(chat.id)})?.collabId`),mount.collabId);
    await begin(clicked.user);
    await replace('Review through the selected collaboration');
    const collab=await save('Review through the selected collaboration','collab');
    assert.equal(collab.card.collabId,mount.collabId);
    assert.equal(collab.card.status,'done',collab.card.failureReason);

    const unbound=store.newChat({project_bound:1,project_id:project.id,world_visible:0,workspace:dir,
      title:'Unbound mention edit fixture',provider:'codex',options:{codex:{model:'fixture'}}});
    const plain=store.message(unbound.id,'user','codex','Original question');
    await browser.viewport(390,844,true);
    await evaluate(`applyLanguage('en'); openChat(${q(unbound.id)})`);
    await wait(`state.chat?.id===${q(unbound.id)} && innerWidth===390 &&
      StarportWorkflows.status==='ready' && !StarportAgentsRoom.activeCompanion()`);
    await begin(plain);
    await replace('@Reviewer English review');
    assert.equal(await hint(),'Mentioning Reviewer');
    assert.deepEqual(await evaluate(`(() => {
      const actions=$('.message-edit-actions');
      const bounds=actions.getBoundingClientRect();
      const buttons=[...actions.querySelectorAll('button')].filter(button=>!button.hidden);
      return {
        labels:buttons.map(button=>button.textContent),
        wrap:getComputedStyle(actions).flexWrap,
        fits:buttons.every(button=>{
          const box=button.getBoundingClientRect();
          return box.width>0 && box.height>0 && box.left>=Math.max(0,bounds.left)-1 &&
            box.right<=Math.min(innerWidth,bounds.right)+1;
        })
      };
    })()`),{labels:['One-way','Cancel','Save and resend'],wrap:'wrap',fits:true});

    await replace('@Reviewer @主模型 English review');
    assert.equal(await hint(),'Mentioning Reviewer, Current conversation companion');
    assert.equal(await evaluate(`$(${q(toggle)}).hidden`),true);

    await replace('@Reviewer English review');
    await click(toggle);
    await replace('@Reviewer @主模型 English review');
    assert.equal(await pressed(),'true');
    assert.equal(await evaluate(`$(${q(toggle)}).hidden`),false);
    await click(toggle);
    assert.equal(await evaluate(`$(${q(toggle)}).hidden`),true);
    assert.deepEqual(browser.errors,[]);
  });
