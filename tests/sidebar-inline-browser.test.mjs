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

test('a companion call keeps the running mark until its parent answers and the dot clears when opened', {
  skip: !existsSync(edge), timeout: 55000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'starport-call-status-browser-'));
  let finishMain;
  const hub = createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),muteAlerts:true,
    registry:{list:async()=>[{...PROVIDERS.codex,installed:true},{...PROVIDERS.claude,installed:true}],
      resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),models:async()=>({models:[]}),record(){}},
    implementations:{
      codex:async({emit})=>emit({type:'final-answer',text:'Worker settled'}),
      claude:async({contextTools,emit})=>{
        const {callId}=await contextTools.call('starport_companion_call',{companion:'Worker',task:'Check the fixture'});
        const result=await contextTools.call('starport_companion_wait',{callId,seconds:20});
        assert.equal(result.status,'done',result.error);
        await new Promise(resolve=>{finishMain=resolve;});
        emit({type:'final-answer',text:'Parent settled'});
      }
    }
  });
  t.after(()=>{finishMain?.();return hub.close();});
  const {store,workflows,runner}=hub;
  const project=store.workbench.create({name:'Call status'});
  const scope={project_bound:1,world_visible:0,project_id:project.id,workspace:dir};
  workflows.createCompanion({model:'fixture-model',name:'Worker',provider:'codex'});
  const lead=workflows.createCompanion({model:'fixture-model',name:'Lead',provider:'claude'});
  const chat=store.newChat({...scope,provider:'claude',title:'Calling companion'});
  const other=store.newChat({...scope,provider:'codex',title:'Other chat'});
  const {evaluate,call}=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  await call('Page.navigate',{url:'http://127.0.0.1:'+await hub.listen()});
  const mark='document.querySelector(\'[data-chat-id="' + chat.id + '"] .chat-status\')';
  await until(()=>evaluate(`!!document.querySelector('[data-chat-id="${chat.id}"]') &&
    document.readyState === 'complete' && state.loaded && !!liveSync`),'Chat did not load');
  // Read receipts require a visible, focused document. Apply focus to the workbench
  // after navigation, not the initial about:blank target.
  await call('Page.bringToFront');
  await call('Emulation.setFocusEmulationEnabled',{enabled:true});
  await evaluate(`openChat('${other.id}')`);
  await until(()=>evaluate(`state.chat?.id === '${other.id}' && !state.openingChat &&
    !document.hidden && document.hasFocus()`),'The other conversation did not become active');
  const background=await runner.start(chat.id,'Please ask Worker to check the fixture.',[],{companionId:lead.id});
  await until(()=>finishMain,'Child did not settle');
  await until(()=>evaluate(`${mark}?.classList.contains('running')`),'Running mark missing after child completion');
  assert.equal(await evaluate(`${mark}?.classList.contains('unread')`),false);
  finishMain();
  await background.done;
  await until(()=>evaluate(`${mark}?.classList.contains('unread')`),'Main completion did not show a dot');
  await evaluate(`document.querySelector('[data-chat-id="${chat.id}"] .chat-link').click()`);
  await until(()=>evaluate(`state.chat?.id === '${chat.id}' && !state.openingChat &&
    !document.hidden && document.hasFocus()`),'The completed conversation did not open in the foreground');
  await until(()=>store.chat(chat.id).read_message_id===background.assistant.id,'Opening the chat did not mark the main reply read');
  await until(()=>evaluate(`!${mark}?.classList.contains('unread')`),'Read dot did not clear');

  await evaluate(`window.unreadFlashed=false;
    new MutationObserver(records=>{
      for(const record of records)for(const node of record.addedNodes)
        if(node.nodeType===1 && node.querySelector('[data-chat-id="${chat.id}"] .chat-status.unread')) window.unreadFlashed=true;
    }).observe(document.querySelector('#groups'),{childList:true,subtree:true})`);
  finishMain=null;
  const foreground=await runner.start(chat.id,'Please ask Worker to check the fixture again.',[],{companionId:lead.id});
  await until(()=>finishMain,'Second child did not settle');
  finishMain();
  await foreground.done;
  await until(()=>store.chat(chat.id).read_message_id===foreground.assistant.id,'Visible parent reply was not marked read');
  assert.equal(await evaluate('window.unreadFlashed'),false);
});

test('sidebar arrow, unread marks and in-place renaming in a real workbench', {
  skip: !existsSync(edge), timeout: 55000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-sidebar-inline-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'),
    registry: { list: async () => [{ ...PROVIDERS.codex, installed: true }],
      resolve: () => null, probe: async () => ({ loggedIn: true }), record() {} } });
  t.after(() => hub.close());
  const group = hub.store.workbench.create({ name: 'Resize room 10' });
  const otherGroup = hub.store.workbench.create({ name: 'Other room' });
  const neighbor = hub.store.newChat({ project_bound: 1, world_visible: 0, project_id: group.id, workspace: dir, title: 'Second conversation' });
  hub.store.message(neighbor.id, 'user', null, 'Sibling fixture');
  const chat = hub.store.newChat({ project_bound: 1, world_visible: 0, project_id: group.id, workspace: dir, title: 'Conversation name' });
  hub.store.message(chat.id, 'user', null, 'Sidebar fixture');
  const { evaluate, call } = await browser(t, join(dir, 'browser'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  await call('Page.navigate', { url: 'http://127.0.0.1:' + await hub.listen() });
  await until(() => evaluate(`!!document.querySelector('[data-chat-id="${chat.id}"] .chat-text')`), 'Sidebar did not load');
  await evaluate(`window.section = () => document.querySelector('[data-group-id="${group.id}"]').parentElement;
    window.part = selector => section().querySelector(selector);
    window.box = selector => { const r = part(selector).getBoundingClientRect(); return [r.x, r.y, r.width, r.height] };
    window.markUnread = () => { state.chats.find(c => c.id === '${chat.id}').unread = true; renderGroups() };
    window.patches = []; const realSidebarApi = api; api = (...args) => {
      if (args[1] === 'PATCH') {
        patches.push(args[0]);
        if (window.rejectNextEdit) { window.rejectNextEdit = false; return Promise.reject(Error('409 conflict')); }
      }
      return realSidebarApi(...args);
    };
    document.querySelector('.app-shell').style.setProperty('--sidebar-width','180px');
    markUnread()`);
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 125 });
  await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  if (process.env.STARPORT_SIDEBAR_SNAPSHOT) {
    const folder = join('output', 'workbench-step-one-20261209');
    await mkdir(folder, { recursive: true });
    const shot = await call('Page.captureScreenshot', { format: 'png', clip: { x:0, y:0, width:260, height:440, scale:1 } });
    await writeFile(join(folder, process.env.STARPORT_SIDEBAR_SNAPSHOT + '.png'), Buffer.from(shot.data, 'base64'));
  }
  for (const width of [180, 200, 220]) {
    await evaluate(`document.querySelector('.app-shell').style.setProperty('--sidebar-width','${width}px')`);
    const dimensions = await evaluate(`(() => {
      const name = part('.group-name');
      return [name.clientWidth, name.scrollWidth, document.querySelector('.sidebar').getBoundingClientRect().width];
    })()`);
    assert.equal(dimensions[2], width);
    assert.ok(dimensions[0] >= dimensions[1], 'Room name clipped at ' + width + 'px: ' + dimensions);
  }
  await evaluate("document.querySelector('.app-shell').style.setProperty('--sidebar-width','180px')");
  const groupX = await evaluate("box('.group-name')[0]");
  assert.equal(await evaluate("box('.chat-text')[0]"), groupX);
  assert.ok(await evaluate("markUnread(); Math.abs(box('.chat-more')[0] + box('.chat-more')[2]/2 - box('.chat-status')[0] - box('.chat-status')[2]/2) < 0.5"));
  assert.equal(await evaluate("!!part('.group-heading .room-status')"), false);
  const arrow = await evaluate("box('.group-chevron svg')");
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', x:arrow[0]+arrow[2]/2, y:arrow[1]+arrow[3]/2});
  assert.deepEqual(await evaluate("box('.group-chevron svg')"), arrow);
  const clockLayout = await evaluate(`(() => {
    const heading = part('.group-heading');
    const clock = document.createElement('button'); clock.type = 'button'; clock.className = 'room-presence-clock';
    heading.append(clock);
    const boxBefore = box('.group-chevron svg');
    const clockX = box('.room-presence-clock')[0];
    const buttons = [...heading.querySelectorAll('.icon-button')];
    for (const b of buttons) b.focus({preventScroll:true});
    const clockRect = clock.getBoundingClientRect();
    const layout = {
      clockX: [clockX, clockRect.x],
      arrowX: [boxBefore[0], box('.group-chevron svg')[0]],
      pointer: getComputedStyle(clock).pointerEvents,
      clockRight: clockRect.right,
      actionsLeft: buttons.map(b => b.getBoundingClientRect().left)
    };
    clock.remove();
    return layout;
  })()`);
  assert.ok(Math.abs(clockLayout.clockX[0] - clockLayout.clockX[1]) < 0.5 &&
    Math.abs(clockLayout.arrowX[0] - clockLayout.arrowX[1]) < 0.5 && clockLayout.pointer === 'auto' &&
    clockLayout.actionsLeft.every(left => left >= clockLayout.clockRight - 0.5), JSON.stringify(clockLayout));
  await evaluate("markUnread(); part('.group-chevron').click()");
  assert.deepEqual(await evaluate("box('.group-chevron svg')"), arrow);
  assert.equal(await evaluate("markUnread(); part('.group-heading .room-status').dataset.status"), 'unread');
  await evaluate("part('.group-chevron').click()");

  const doubleClick = async (selector, spacing = 0) => {
    const [x,y,w,h] = await evaluate(`box(${JSON.stringify(selector)})`);
    for (const clickCount of [1,2]) {
      if (clickCount === 2 && spacing) await delay(spacing);
      for (const type of ['mousePressed','mouseReleased']) {
        await call('Input.dispatchMouseEvent', { type, x:x+Math.min(6,w/2), y:y+h/2, button:'left', clickCount });
      }
    }
    await until(() => evaluate("document.activeElement.matches('.sidebar-name-input')"), 'Editor did not open');
  };
  await doubleClick('.group-name', 420);
  assert.equal(await evaluate("document.activeElement.selectionEnd"), group.name.length);
  assert.equal(await evaluate(`(() => { const input = document.activeElement; input.value = 'unfinished';
    input.setSelectionRange(2, 5);
    state.projects.find(g => g.id === '${otherGroup.id}').name = 'Live update'; renderGroups();
    if (!document.querySelector('[data-group-id="${otherGroup.id}"] .group-name')?.textContent.includes('Live update')) return false;
    return input === document.activeElement && input.selectionStart === 2 && input.selectionEnd === 5;
  })()`), true);
  await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
  assert.equal(await evaluate("part('.group-name').textContent"), group.name);
  assert.equal(await evaluate("patches.length"), 0);
  await doubleClick(`[data-chat-id="${chat.id}"] .chat-text`, 420);
  assert.ok(await evaluate(`(() => {
    const input = document.activeElement;
    input.value = 'Draft name';
    input.setSelectionRange(2, 5);
    state.awaitingApproval = [...(state.awaitingApproval || []), '${neighbor.id}'];
    renderGroups();
    return part('[data-chat-id="${neighbor.id}"] .chat-status.awaiting-approval') !== null &&
      input === document.activeElement && input.value === 'Draft name' &&
      input.selectionStart === 2 && input.selectionEnd === 5;
  })()`));
  await evaluate(`const renameInput = document.activeElement; renameInput.value = 'Edited title';
    renameInput.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', isComposing:true, bubbles:true}));`);
  assert.equal(await evaluate("patches.length"), 0);
  await evaluate(`renameInput.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); renameInput.blur()`);
  await until(() => evaluate("part('.chat-text')?.textContent === 'Edited title'"), 'Chat rename did not complete');
  assert.deepEqual(await evaluate("patches"), ['/chats/' + chat.id]);
  await doubleClick('.group-name');
  await evaluate("window.rejectNextEdit = true; document.activeElement.value = 'Edited room'; document.activeElement.blur()");
  await until(() => evaluate("document.activeElement.matches('.sidebar-name-input') && document.activeElement.value === 'Edited room' && !document.activeElement.readOnly"), 'Failed save lost the draft');
  await evaluate("document.activeElement.blur()");
  await until(() => evaluate("part('.group-name')?.textContent === 'Edited room'"), 'Room rename did not complete');
  assert.deepEqual(await evaluate("patches"), ['/chats/' + chat.id, '/workbench/projects/' + group.id, '/workbench/projects/' + group.id]);
  await call('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5});
  await call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 600, y: 125});
  await evaluate("document.activeElement.blur()");
  assert.ok(await evaluate(`(() => {
    const buttons = [...part('.group-actions').children, part('.chat-more')];
    return matchMedia('(pointer: coarse)').matches && buttons.every(b => {
      const r = b.getBoundingClientRect();
      return getComputedStyle(b).opacity === '1' && b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
    });
  })()`), 'Touch users can always reach room and conversation actions');
  await evaluate("markUnread()");
  assert.ok(await evaluate(`(() => {
    const status = part('.chat-row > .chat-status.unread'), row = status.parentElement;
    const mark = status.getBoundingClientRect();
    return getComputedStyle(status).visibility === 'visible' && mark.width > 0 &&
      row.querySelector('.chat-text').getBoundingClientRect().right <= mark.left &&
      mark.right <= row.querySelector('.chat-more').getBoundingClientRect().left;
  })()`), 'Touch chat status fits between the title and menu button');
  await evaluate("part('.group-toggle').click()");
  assert.ok(await evaluate(`(() => {
    const clock = document.createElement('button');
    clock.type = 'button'; clock.className = 'room-presence-clock';
    part('.group-heading').append(clock);
    const status = part('.room-status');
    const nodes = [part('.group-toggle'), clock, status, part('.group-actions')];
    return nodes.every((node, i) => {
      const r = node.getBoundingClientRect();
      return getComputedStyle(node).visibility === 'visible' && r.width > 0 &&
        (!i || nodes[i-1].getBoundingClientRect().right <= r.left);
    });
  })()`), 'Touch room title, presence clock, status and actions occupy separate visible slots');

});
