import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';

import { edge as chromium, startEdge } from './edge-session.mjs';

const heightKey = 'starport-sidebar-list-height';

async function until(check, failure) {
  const end = Date.now() + 9000;
  do {
    if (await check()) return;
    await delay(40);
  } while (Date.now() < end);
  assert.fail(failure);
}

async function openSidebar(t, extraGears=[], implementations={}) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-companion-list-'));
  const hub = createHub({
    dataDir: join(dir, 'data'), port: 0, mobilePort: 0, implementations,
    registry: { list: async () => [{ ...PROVIDERS.codex, installed: true }], resolve: provider => implementations[provider] ? {command:process.execPath,prefixArgs:[]} : null,
      probe: async () => ({ loggedIn: true }), record() {} }
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
  const rooms = [10, 2].map(count => {
    const room = hub.store.workbench.create({name:'Resize project ' + count, workspace:dir});
    return { room, count, chat: hub.store.newChat({ project_bound:1, world_visible:0, project_id: room.id, workspace: dir, provider: 'codex', options: { codex: { model: 'gpt-5' } } }) };
  });
  const companions = Array.from({ length: 10 }, (_, i) => hub.workflows.createCompanion({
    name: 'Companion ' + (i + 1), provider: 'codex',
    gears: ['First', 'Second'].map(name => ({ id: name.toLowerCase(), name, provider: 'codex', model: 'gpt-5' })).concat(extraGears)
  }).id);
  for (const { room, count } of rooms) {
    for (const id of companions.slice(0, count)) hub.workflows.addMember(room.id, id);
  }
  const portNumber = await hub.listen();
  assert.notEqual(portNumber, 3210);
  t.diagnostic('Isolated workbench port ' + portNumber);
  const origin = 'http://127.0.0.1:' + portNumber;
  const portrait = await readFile(new URL('../public/world/assets/gpt_idle.png', import.meta.url));
  const upload = await fetch(origin + '/api/world/portrait', {
    method: 'POST', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({
      companionId: companions[0], name: 'list-resize.png', data: 'data:image/png;base64,' + portrait.toString('base64')
    })
  });
  assert.ok(upload.ok, await upload.text());
  browser = await startEdge(join(dir, 'browser'));
  const { call, evaluate, viewport, errors, listeners } = browser;
  const load = async () => {
    await call('Page.navigate', { url: origin });
    await until(() => evaluate('document.readyState === "complete" && StarportWorkflows?.status === "ready" && state.chats.length'),
      'Workbench did not load');
  };
  await call('Runtime.enable');
  await viewport(1280, 740);
  await load();
  return { call, evaluate, load, viewport, rooms, companions, hub, errors, listeners };
}

async function polishScreenshot(call, name) {
  const dir = process.env.STARPORT_POLISH_SCREENSHOTS;
  if (!dir) return;
  await mkdir(dir, {recursive:true});
  const {data} = await call('Page.captureScreenshot', {format:'png'});
  await writeFile(join(dir, name+'.png'), Buffer.from(data,'base64'));
}

test('composer and conversation share both edges and sidebar actions share the status slot', async t => {
  const {hub, rooms, call, evaluate, viewport} = await openSidebar(t);
  const {room, chat} = rooms[0];
  const closed = hub.store.workbench.create({name:'Archive'});
  const reference = hub.store.workbench.create({name:'Reference'});
  const sibling = hub.store.newChat({project_bound:1, world_visible:0, project_id:room.id, workspace:chat.workspace, title:'Notes'});
  hub.store.message(sibling.id, 'assistant', 'codex', 'Review notes');
  hub.store.message(chat.id, 'user', null, 'Review the workbench layout');
  hub.store.message(chat.id, 'assistant', 'codex', 'The conversation and the composer share the same margins.');
  await viewport(1360,850);
  await evaluate(`(async () => {
    await openChat('${chat.id}'); applyStateList(await api('/state?surface=workbench'));
    setGroupCollapsed('${closed.id}',true);
    setGroupCollapsed('${reference.id}',true);
    setGroupCollapsed('${room.id}',true);
    renderGroups();
    window.heading=()=>document.querySelector('[data-group-id="${room.id}"]');
    window.rect=e=>e.getBoundingClientRect();
    window.typeDraft=text=>{const p=$('#prompt');p.value=text;p.dispatchEvent(new Event('input',{bubbles:true}));};
  })()`);
  const shot = name=>polishScreenshot(call,name);
  const move = (x,y)=>call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
  const aligned = () => evaluate(`['#messages','#composer-toolbar'].every(id=>{
    const a=rect($(id)), b=rect($('#composer'));return Math.abs(a.left-b.left)<=1 && Math.abs(a.right-b.right)<=1;
  })`);
  const geometry=()=>evaluate(`['#composer','#composer-toolbar','#prompt','.composer-measure','#messages','.main','.composer-region'].map(id=>{
    const e=$(id),s=getComputedStyle(e),r=rect(e);return [id,r.x,r.y,r.width,r.height,s.minHeight,s.lineHeight,s.justifyContent];
  })`);
  t.diagnostic(JSON.stringify(await geometry()));
  await until(aligned,'Open sidebar alignment');
  await until(()=>evaluate("$('#prompt').offsetHeight===30 && $('#prompt').rows===1"),'Empty single line');
  await shot('01-composer-empty-and-toolbar');
  await evaluate("typeDraft(['Review the input layout.','Keep the attachment action on the final line.','Check both edges.'].join(String.fromCharCode(10)))");
  await until(()=>evaluate("!$('#prompt').getAnimations().length && $('#prompt').offsetHeight>60"),'Draft grows');
  await shot('02-composer-multiline-plus-bottom');
  await evaluate("$('#add-context').click()");
  assert.ok(await evaluate("rect($('#add-menu')).bottom <= rect($('#add-context')).top && rect($('#add-menu')).left>=0 && rect($('#add-menu')).right<=innerWidth"));
  await evaluate("$('#add-context').click(); typeDraft('')");
  const photo = await readFile(new URL('../public/world/assets/gpt_idle.png', import.meta.url));
  for(let i=0;i<10;i++){
    const item=await evaluate(`api('/attachments','POST',{name:'portrait-${i}.png',data:'${photo.toString('base64')}'})`);
    await evaluate(`StarportComposer.attach(${JSON.stringify(item)})`);
  }
  await evaluate("Promise.all([...$('#composer-attachments').querySelectorAll('img')].map(img=>img.decode()))");
  await shot('03-composer-attachments-scrollbar');
  await evaluate("$('.composer-attachment-count').click(); $('#composer-clear-attachments').click()");
  const status = ()=>evaluate("getComputedStyle(heading().querySelector('.room-status')).visibility");
  await move(600,140);
  assert.equal(await status(),'visible');
  assert.equal(await evaluate("getComputedStyle(heading().querySelector('.icon-button')).opacity"),'0');
  await shot('04-sidebar-rest');
  const [x,y]=await evaluate("(()=>{const b=rect(heading());return [b.right-12,b.top+b.height/2]})()");
  await move(x,y);
  assert.equal(await status(),'hidden');
  assert.ok(await evaluate(`(()=>{
    const b=rect(heading().querySelector('.icon-button:last-child')), s=rect(heading().querySelector('.room-status'));
    const svg=rect(heading().querySelector('.icon-button:last-child svg'));
    return Math.abs((b.left+b.right-s.left-s.right)/2)<.5 && Math.abs((b.left+b.right-svg.left-svg.right)/2)<.5 &&
      Math.abs((b.top+b.bottom-svg.top-svg.bottom)/2)<.5;
  })()`));
  await shot('04-sidebar-hover-overlay');
  const hoveredFill = await evaluate("getComputedStyle(heading()).backgroundColor");
  await evaluate("heading().querySelector('.group-actions button:last-child').click(); renderGroups()");
  await move(600,140);
  assert.equal(await status(),'hidden');
  assert.equal(await evaluate("getComputedStyle(heading()).backgroundColor"), hoveredFill);
  await evaluate("heading().querySelector('.group-actions button:last-child').click()");
  assert.ok(await evaluate("$('#chat-actions-menu').hidden"));
  assert.equal(await status(),'visible');
  assert.ok(await evaluate(`heading().parentElement.querySelectorAll('.chat-row').length===1 &&
    getComputedStyle(heading().parentElement.querySelector('.chat-row.active .chat-more')).opacity==='1' &&
    parseFloat(getComputedStyle(heading().parentElement).marginBottom)>parseFloat(getComputedStyle(document.querySelector('[data-group-id="${closed.id}"]').parentElement).marginBottom)`));
  assert.ok(await evaluate(`(() => {
    const a = document.querySelector('[data-group-id="${closed.id}"]').parentElement;
    const b = document.querySelector('[data-group-id="${reference.id}"]').parentElement;
    return (a.nextElementSibling === b || b.nextElementSibling === a) &&
      [a,b].every(group => !group.querySelector('.chat-row') && getComputedStyle(group).marginBottom === '4px');
  })()`), 'Screenshot contains two adjacent compact rooms');
  await shot('05-sidebar-collapsed-active-and-spacing');
  await evaluate("$('#sidebar-toggle').click()");
  await until(aligned,'Collapsed sidebar alignment');
  await shot('06-sidebar-collapsed-main-aligned');
  await evaluate("$('#sidebar-toggle').click()");
  for(const [theme,name] of [['deep-space','07-theme-deep-space'],['port','08-theme-port']]){
    await evaluate(`(async () => {
      StarportTheme.set('${theme}');
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(document.getAnimations()
        .filter(animation => animation instanceof CSSTransition)
        .map(animation => animation.finished));
      await new Promise(requestAnimationFrame);
    })()`);
    assert.ok(await aligned());
    await shot(name);
  }
});

test('gear menus share actions, preserve project history and allow first and last gear changes', {
  skip: !existsSync(chromium), timeout: 80000
}, async t => {
  const { hub, rooms, companions, evaluate, viewport, call } = await openSidebar(t);
  const [owner, empty] = companions;
  const room = rooms[1];
  let catalogModel = 'native-before';
  hub.registry.modelsForMenu = async () => ({source:'native', models:[{id:catalogModel}]});
  hub.workflows.updateCompanion(empty, {gears: []});
  hub.workflows.rememberDirectGear(room.room.id, owner, 'second');
  await evaluate('(async () => { await StarportWorkflows.load(); await openChat(' + JSON.stringify(room.chat.id) + '); applyLanguage("zh") })()');
  const wait = expression => until(() => evaluate(expression), expression);
  // Menus re-render after a save reloads the gears, so wait for the target before clicking it.
  const click = async selector => {
    const query = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await wait('!!' + query);
    return evaluate(query + '.click()');
  };
  const key = async key => {
    for (const type of ['keyDown','keyUp']) await call('Input.dispatchKeyEvent', {type, key});
  };
  const clickText = text => evaluate('[...document.querySelectorAll("dialog[open] button")].find(b => b.textContent.trim()===' + JSON.stringify(text) + ').click()');
  const exists = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth';
  const point = selector => evaluate('(() => { const r = document.querySelector(' + JSON.stringify(selector) +
    ').getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2} })()');
  const shot = async name => {
    if (!process.env.STARPORT_SCREENSHOT_DIR) return;
    const dir = process.env.STARPORT_SCREENSHOT_DIR;
    await mkdir(dir, {recursive:true});
    const {data} = await call('Page.captureScreenshot', {format:'png'});
    await writeFile(join(dir, name+'.png'), Buffer.from(data,'base64'));
  };
  const person = id => '.gear-person[data-companion-id="'+id+'"]';
  const left = '.room-provider-popover';
  const menu = '.gear-actions-menu';
  const dialog = '#agent-desk-dialog.gear-settings-dialog[open]';
  const name = dialog + ' input[name=gearName]';
  const rename = value => evaluate('(() => { const input = document.querySelector(' + JSON.stringify(name) + '); input.value=' +
    JSON.stringify(value) + '; input.dispatchEvent(new Event("input", {bubbles:true})) })()');
  const checkRing = async () => {
    await evaluate('document.querySelector(".gear-actions-menu .gear-pick").focus()');
    const metrics = await evaluate(`(() => {
      const b = document.activeElement, css = getComputedStyle(b), r = b.getBoundingClientRect();
      const clip = b.closest('.gear-rows').getBoundingClientRect();
      return { visible:b.matches(':focus-visible'), style:css.outlineStyle,
        width:parseFloat(css.outlineWidth), offset:parseFloat(css.outlineOffset),
        fits: r.left >= clip.left-.5 && r.top >= clip.top-.5 && r.right <= clip.right+.5 && r.bottom <= clip.bottom+.5 };
    })()`);
    assert.ok(metrics.visible && metrics.fits && metrics.style === 'solid' && metrics.width >= 1 &&
      metrics.offset <= -metrics.width, JSON.stringify(metrics));
  };
  await viewport(1440,850);
  await click('#composer-provider');
  await wait(exists(person(owner)));
  await evaluate('document.querySelector('+JSON.stringify(person(owner)+' .gear-person-pick')+').focus()');
  const ordered = await evaluate('[...document.querySelectorAll(".gear-person")].map(row => row.dataset.companionId)');
  await key('ArrowDown');
  assert.equal(await evaluate('document.activeElement.closest(".gear-person")?.dataset.companionId'), ordered[ordered.indexOf(owner) + 1]);
  await key('ArrowUp');
  assert.equal(await evaluate('document.activeElement.closest(".gear-person")?.dataset.companionId'), owner);
  assert.match(await evaluate('document.querySelector('+JSON.stringify(person(owner))+').textContent'), /Second/);
  await click(person(owner)+' .gear-person-pick');
  await wait('!('+exists(left)+') && document.activeElement.id==="prompt" && $("#composer-provider").textContent.includes("Second")');
  await click('#composer-provider');
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...await point(person(owner))});
  await wait(exists(menu+' .gear-pick'));
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...await point(menu+' .gear-pick')});
  await delay(350);
  assert.ok(await evaluate(exists(menu)));
  assert.ok(await evaluate(`(() => {
    const sub = $('.gear-actions-menu').getBoundingClientRect(), list = $('.room-provider-popover').getBoundingClientRect();
    return sub.left >= list.right - 1 && sub.top >= 8 &&
      sub.bottom <= $('#composer-toolbar').getBoundingClientRect().top + 5;
  })()`), 'the submenu opens to the right and clears the composer toolbar');
  await shot('gears-composer');
  await polishScreenshot(call,'09-composer-provider-menu-right');
  await key('Escape');
  await click(person(empty)+' .gear-person-pick');
  await wait('!('+exists(left)+')');
  assert.match(await evaluate('$("#composer-provider").textContent'), /Second/);
  await wait(exists(name));
  await rename('首档');
  const modelSelect = dialog+' select[aria-label="模型"]';
  const customInput = dialog+' input[aria-label="模型 ID"]';
  await wait('!!document.querySelector('+JSON.stringify(modelSelect+' option[value="native-before"]')+')');
  await evaluate('(() => {const select=document.querySelector('+JSON.stringify(modelSelect)+'); select.value="__custom__"; select.onchange(); '+
    'const input=document.querySelector('+JSON.stringify(customInput)+'); input.value="custom-unsaved"; input.oninput(); input.focus()})()');
  catalogModel = 'native-after';
  hub.runner.broadcast('model-catalog', {provider:'codex',cwd:room.chat.workspace});
  await wait('!!document.querySelector('+JSON.stringify(modelSelect+' option[value="native-after"]')+')');
  assert.deepEqual(await evaluate('[document.activeElement.value,document.querySelector('+JSON.stringify(name)+').value]'), ['custom-unsaved','首档']);
  await clickText('保存');
  await wait('!('+exists(dialog)+')');
  const saved = () => hub.workflows.companion(empty);
  assert.equal(saved().gears[0].name, '首档');
  assert.equal(saved().gears[0].model,'custom-unsaved');
  await evaluate('StarportAgentsRoom.selectCompanion(StarportWorkflows.companion('+JSON.stringify(empty)+'))');
  const right = '.companion-gear-list-trigger';
  assert.match(await evaluate('$(".companion-gear-list-trigger").textContent'), /首档/);
  await wait('$(".companion-nameplate")?.textContent.includes("Companion 2")');
  assert.equal(await evaluate('!!$("#companion-gear-adjustment") || !!$("#companion-gears .companion-gear-spec")'),false);
  assert.equal(await evaluate('$(".companion-nameplate")?.textContent.includes("首档")'),false);
  for (const theme of ['sea','port','deep-space']) {
    await evaluate('StarportTheme.set('+JSON.stringify(theme)+')');
    await click(right);
    await wait(exists(menu+' .gear-edit'));
    await key('ArrowDown');
    await key('ArrowUp');
    await checkRing();
    await shot('gears-'+theme);
    await key('Escape');
    await wait('!('+exists(menu)+')');
  }
  await click(right);
  await click(menu+' .gear-edit');
  await wait(exists(name));
  assert.equal(await evaluate('document.querySelector('+JSON.stringify(name)+').value'), '首档');
  assert.ok(await evaluate(`(() => {
    const dialog = $('.gear-settings-dialog[open]');
    const picker = dialog.querySelector('.companion-gear-fields');
    const name = dialog.querySelector('input[name="gearName"]');
    return picker.getBoundingClientRect().bottom < name.getBoundingClientRect().top &&
      !dialog.querySelector('.gear-dialog-permissions') && !dialog.textContent.includes('复制为新档位');
  })()`), 'the model controls precede the name and the dialog has no permission controls');
  await clickText('取消');
  await click(right);
  await click(menu+' .gear-add');
  await wait(exists(name));
  assert.equal(await evaluate('document.querySelector('+JSON.stringify(name)+').value'), '');
  await wait('!!document.querySelector('+JSON.stringify(modelSelect+' option[value="native-after"]')+')');
  await evaluate('(() => {const select=document.querySelector('+JSON.stringify(modelSelect)+'); select.value="native-after"; select.dispatchEvent(new Event("change",{bubbles:true}));})()');
  assert.equal(await evaluate('document.querySelector('+JSON.stringify(name)+').value'), 'native-after');
  await shot('gear-dialog');
  await clickText('保存');
  await wait('!('+exists(dialog)+')');
  assert.equal(saved().gears.length,2);
  await click(right);
  await click(menu+' .gear-edit');
  await wait(exists(name));
  await rename('重命名');
  await clickText('保存');
  await wait('!('+exists(dialog)+')');
  assert.equal(saved().gears[0].name,'重命名');
  for (const count of [2,1]) {
    await click(right);
    await click(menu+' .gear-remove');
    await wait(exists('dialog[open] .danger-button'));
    if (count===1) {
      assert.match(await evaluate('document.querySelector("dialog[open]").textContent'),/请选择模型/);
      await clickText('取消');
      assert.equal(saved().gears.length,1);
      await click(right);
      await click(menu+' .gear-remove');
    }
    await click('dialog[open] .danger-button');
    await wait('!('+exists('dialog[open] .danger-button')+')');
    assert.equal(saved().gears.length,count-1);
  }
  await wait('$(".companion-gear-list-trigger").textContent.includes("请选择模型")');
  await click(right);
  await wait(exists(menu+' .gear-add'));
  assert.equal(await evaluate('document.querySelectorAll(".gear-actions-menu .gear-pick").length'),0);
  await key('Escape');
  await viewport(390,844,true);
  await call('Emulation.setTouchEmulationEnabled',{enabled:true});
  await delay(350);
  await click('#composer-provider');
  const tap = async selector => {
    const location = await point(selector);
    await call('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[location]});
    await call('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  };
  await tap(person(empty)+' .gear-person-pick');
  await wait(exists(dialog));
  await clickText('取消');
  await wait('!('+exists(dialog)+')');
  await click('#composer-provider');
  const expandOwner = person(owner)+' .gear-person-expand';
  await evaluate('document.querySelector('+JSON.stringify(expandOwner)+').scrollIntoView({block:"nearest"})');
  const center = await point(expandOwner);
  assert.equal(await evaluate('document.elementFromPoint('+center.x+','+center.y+')?.closest(".gear-person")?.dataset.companionId'), owner);
  await tap(expandOwner);
  await wait(exists(menu+' .gear-pick'));
  assert.ok(await evaluate('(() => {const r=$(".gear-actions-menu").getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()'));
  await key('ArrowDown');
  await key('ArrowUp');
  await checkRing();
  await shot('gears-mobile');
  await call('Emulation.setTouchEmulationEnabled',{enabled:false});
  await key('Escape');
  await key('Escape');
  await viewport(1440,850);
  await evaluate('StarportAgentsRoom.selectCompanion(StarportWorkflows.companion('+JSON.stringify(owner)+'))');
  await wait(exists('#companion-portrait-img'));
  await click('#companion-portrait-stage button.companion-portrait-open');
  await wait(exists('.companion-media-lightbox[open]'));
  await shot('gear-portrait');
  assert.equal(await evaluate('$("#companion-portrait-stage").textContent.includes("去小星球见她")'), false);
  await evaluate('openChat('+JSON.stringify(rooms[0].chat.id)+')');
  assert.equal(await evaluate('state.chat.project_id'), rooms[0].room.id);
  await clickText('去小星球见她');
  await wait('!$(".companion-media-lightbox").open && !$("#world-dock").hidden');
  assert.deepEqual(await evaluate('[state.chat.project_id, new URL($("#world-frame").src).searchParams.get("room")]'),
    [rooms[0].room.id,null]);
});

test('rapid chat history clicks reverse, skip deleted targets and roll back after delayed HTTP errors', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { call, evaluate, rooms, hub, listeners } = await openSidebar(t);
  const [a, b] = rooms.map(room => room.chat.id);
  const create = () => hub.store.newChat({ project_bound:1, world_visible:0, project_id: rooms[0].room.id, provider: 'codex' }).id;
  const c = create(), d = create();
  await evaluate('refreshList()');
  for (const id of [a,b,c,d]) await evaluate('openChat(' + JSON.stringify(id) + ')');
  await evaluate(`window.pendingTestOpens = 0;
    const originalOpen = openChat;
    openChat = async (...args) => {
      window.pendingTestOpens++;
      try { return await originalOpen(...args); }
      finally { window.pendingTestOpens--; }
    };`);
  const paused = [];
  listeners.addEventListener('Fetch.requestPaused', ({ detail }) => paused.push(detail));
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/chats/*?paged=1', requestStage: 'Response' }] });
  const click = async (name, id) => {
    assert.equal(await evaluate("$('#chat-" + name + "').disabled"), false, name);
    await evaluate("$('#chat-" + name + "').click()");
    return take(id);
  };
  async function take(id) {
    await until(() => paused.some(item => new URL(item.request.url).pathname === '/api/chats/' + id),
      'No paused HTTP response for ' + id);
    return paused.splice(paused.findIndex(item => new URL(item.request.url).pathname === '/api/chats/' + id), 1)[0].requestId;
  }
  const release = requestId => call('Fetch.continueRequest', {requestId});
  const fail = (requestId, responseCode) => call('Fetch.fulfillRequest', {requestId, responseCode,
    responseHeaders: [{name: 'Content-Type', value: 'application/json'}],
    body: Buffer.from(JSON.stringify({ error: 'test navigation error' })).toString('base64')});
  const shown = async id => until(() => evaluate(
    'state.chat?.id === ' + JSON.stringify(id) + ' && !state.openingChat && !chatNavigation.pending'), 'Expected ' + id);
  const c1 = await click('back', c);
  const b1 = await click('back', b);
  const c2 = await click('forward', c);
  const d1 = await click('forward', d);
  await release(d1); await shown(d);
  await release(b1); await fail(c1, 404); await release(c2);
  await until(() => evaluate('!pendingTestOpens'), 'stale HTTP responses did not settle');
  await shown(d);
  assert.deepEqual(await evaluate('chatNavigation.entries.map(entry => entry.id)'), [a,b,c,d]);
  const failed = await click('back', c);
  await fail(failed, 500); await shown(d);
  assert.equal(await evaluate("$('#chat-forward').disabled"), true);
  const missing = await click('back', c);
  await fail(missing, 404);
  await release(await take(b)); await shown(b);
  assert.deepEqual(await evaluate('chatNavigation.entries.map(entry => entry.id)'), [a,b,d]);
  const abandoned = await click('back', a);
  await evaluate('newChat()');
  await release(abandoned);
  await call('Fetch.disable');
  await until(() => evaluate('!pendingTestOpens && !state.openingChat && !chatNavigation.pending && !state.chat'), 'draft navigation cancelled');
  assert.equal(await evaluate("$('#chat-back').disabled"), false);
});

test('fused caption pointer actions and per-window chat history', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { call, evaluate, viewport, rooms, hub } = await openSidebar(t);
  const [first, second] = rooms.map(room => room.chat.id);
  const third = hub.store.newChat({ project_bound:1, world_visible:0, project_id: rooms[0].room.id, workspace: rooms[0].room.workspace, provider: 'codex' }).id;
  await evaluate('refreshList()');
  const open = id => evaluate('openChat(' + JSON.stringify(id) + ')');
  const expectChat = id => until(() => evaluate('state.chat?.id === ' + JSON.stringify(id) + ' && !state.openingChat'), id);
  await open(first);
  await open(second);
  await open(second);
  await evaluate("$('#chat-back').click()");
  await expectChat(first);
  assert.equal(await evaluate("$('#chat-back').disabled"), true);
  await evaluate("$('#chat-forward').click()");
  await expectChat(second);
  await evaluate("$('#chat-back').click()");
  await expectChat(first);
  await open(third);
  assert.equal(await evaluate("$('#chat-forward').disabled"), true);
  await open(second);
  hub.store.deleteChat(third);
  await evaluate('refreshList()');
  await evaluate("$('#chat-back').click()");
  await expectChat(first);
  const late = await evaluate(`(async () => {
    const saved = api;
    let release, started, timer;
    const blocked = new Promise((resolve, reject) => {
      started = resolve;
      timer = setTimeout(() => reject(new Error('Previous chat load did not reach the gate')), 5000);
    });
    api = async (path, ...args) => {
      const data = await saved(path, ...args);
      if (path.startsWith('/chats/' + ${JSON.stringify(second)} + '?')) {
        started(); await new Promise(resolve => { release = resolve; });
      }
      return data;
    };
    try {
      const previous = openChat(${JSON.stringify(second)});
      await blocked;
      await openChat(${JSON.stringify(first)});
      release(); await previous;
      return [state.chat.id, $('#chat-forward').disabled];
    } finally {
      clearTimeout(timer);
      release?.();
      api = saved;
    }
  })()`);
  assert.deepEqual(late, [first, false]);
  const chrome = await readFile(new URL('../scripts/windows/chrome.js', import.meta.url), 'utf8');
  await evaluate("window.captionActions = []; window.chrome.webview = Object.assign(new EventTarget(), { postMessage(m) { captionActions.push(m.action); } })");
  await evaluate(chrome.replace('/* STARPORT_CONFIG */ null', "{ origins: [location.origin], fullscreen: false, doubleClickTime: 1200 }"));
  const pressAt = async (point, clickCount = 1) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount });
  };
  const press = async locator => pressAt(await evaluate(`(() => {
    const r = (${locator}).getBoundingClientRect();
    return {x: r.x + r.width / 2, y: r.y + r.height / 2};
  })()`));
  const caption = "document.querySelector('starport-window-caption')";
  const events = () => evaluate('captionActions.splice(0)');
  const captionHeight = () => evaluate(caption + '.offsetHeight');
  await until(async () => await captionHeight() === 44, 'wide caption');
  assert.ok(await evaluate(`(() => {
    const bar = ${caption};
    const toolbar = $('.topbar').getBoundingClientRect();
    const actions = $('.top-actions').getBoundingClientRect();
    const keys = [...bar.shadowRoot.querySelectorAll('button')];
    return bar.hasAttribute('fused') && toolbar.height === 44 && keys.length === 3 && keys.every(button => {
      const rect = button.getBoundingClientRect();
      const key = button.querySelector('.key').getBoundingClientRect();
      const svg = [...button.querySelectorAll('svg')].find(icon => icon.getBoundingClientRect().width).getBoundingClientRect();
      return rect.left - actions.right >= 10 && rect.height === 32 && rect.top === toolbar.top + 6 &&
        key.width === 20 && key.height === 20 && svg.width === 11 && svg.height === 11;
    });
  })()`));
  await polishScreenshot(call, 'topbar-fused');
  await events();
  for (const [key, expected] of [['minimize','minimize'], ['size','toggleMaximize'], ['close','close']]) {
    await press(caption + ".shadowRoot.querySelector('." + key + "')");
    assert.deepEqual(await events(), [expected]);
  }
  const gap = await evaluate(`(() => {
    const forward = $('#chat-forward').getBoundingClientRect();
    const planet = $('#theme-cover-button').getBoundingClientRect();
    const x = (forward.right + planet.left) / 2;
    const y = forward.top + forward.height / 2;
    return planet.left - forward.right >= 24 && document.elementFromPoint(x, y) === $('.topbar-left') ? {x, y} : null;
  })()`);
  assert.ok(gap, 'expanded sidebar has a draggable gap between the navigation and planet buttons');
  await pressAt(gap);
  assert.deepEqual(await events(), []);
  await pressAt(gap, 2);
  assert.deepEqual(await events(), ['toggleMaximize']);
  const mouse = (type, point, button, buttons) => call('Input.dispatchMouseEvent', { type, ...point, button, buttons, clickCount: 1 });
  // CDP can acknowledge mouseMoved before Chromium dispatches the frame-aligned pointer event.
  await evaluate(`window.captionMoves = 0;
    window.addEventListener('pointermove', event => {
      if (!event.isTrusted || !event.isPrimary) return;
      window.captionPointer = { id: event.pointerId, buttons: event.buttons };
      captionMoves++;
    }, true);`);
  const move = async point => {
    const before = await evaluate('captionMoves');
    await mouse('mouseMoved', point, 'left', 1);
    await until(() => evaluate('captionMoves > ' + before), 'caption pointer move delivered');
  };
  await mouse('mousePressed', gap, 'left', 1);
  await move({ x: gap.x + 2, y: gap.y });
  assert.deepEqual(await events(), []);
  // Chromium reports the capture change while processing the next pointer input.
  assert.equal(await evaluate(`(() => {
    const bar = $('.topbar'), id = captionPointer.id;
    if (!bar.hasPointerCapture(id)) return false;
    bar.addEventListener('lostpointercapture', event => {
      window.captionCaptureLost = event.isTrusted && event.pointerId === id;
    }, { once: true });
    bar.releasePointerCapture(id);
    return true;
  })()`), true, 'the caption captured the pressed pointer');
  const outside = { x: gap.x, y: gap.y + 40 };
  await move(outside);
  assert.equal(await evaluate('captionCaptureLost === true && captionPointer.buttons === 1'), true,
    'the caption lost capture while the left button was still held');
  assert.deepEqual(await events(), ['startDrag']);
  await mouse('mouseReleased', outside, 'left', 0);
  await pressAt(gap);
  assert.deepEqual(await events(), []);
  // This button is inside the same fused bar and must break the click sequence.
  await press("$('#sidebar-toggle')");
  assert.deepEqual(await events(), []);
  await evaluate("$('#sidebar-toggle').click()");
  await pressAt(gap);
  assert.deepEqual(await events(), []);
  await evaluate("document.body.classList.add('world-fullscreen')");
  await until(async () => await captionHeight() === 32, 'planet fallback caption');
  assert.equal(await evaluate("$('.topbar').offsetHeight"), 0);
  const fallbackPoint = { x: 100, y: 16 };
  await pressAt(fallbackPoint);
  await pressAt(fallbackPoint, 2);
  await pressAt(fallbackPoint, 3);
  assert.deepEqual(await events(), ['toggleMaximize']);
  await pressAt(fallbackPoint, 4);
  assert.deepEqual(await events(), ['toggleMaximize']);
  // Native dblclick can still be valid when its click box differs from the CSS coordinates.
  await pressAt(fallbackPoint);
  await pressAt({ x: fallbackPoint.x + 15, y: fallbackPoint.y }, 2);
  assert.deepEqual(await events(), ['toggleMaximize']);
  await mouse('mousePressed', fallbackPoint, 'left', 1);
  await move({ x: fallbackPoint.x, y: 35 });
  await mouse('mouseReleased', { x: fallbackPoint.x, y: 35 }, 'left', 0);
  assert.deepEqual(await events(), ['startDrag']);
  await evaluate("document.body.classList.remove('world-fullscreen')");
  await viewport(650, 800);
  await until(async () => await captionHeight() === 32, 'narrow caption');
  await viewport(651, 800);
  await until(async () => await captionHeight() === 44, 'wide caption');

  const declared = { x: 170, y: 90 };
  await evaluate(`(() => {
    const header = document.createElement('header');
    header.dataset.starportWindowBar = '';
    header.style.cssText = 'position:fixed;top:70px;left:60px;width:360px;height:44px;z-index:99999999';
    header.innerHTML = '<label><input type="checkbox">Visible</label> Editor title';
    document.body.append(header);
  })()`);
  await pressAt(declared);
  await pressAt(declared, 2);
  assert.deepEqual(await events(), ['toggleMaximize']);
  const label = await evaluate(`(() => {
    const {right, top} = document.querySelector('[data-starport-window-bar] label').getBoundingClientRect();
    return {x: right - 5, y: top + 5};
  })()`);
  await pressAt(label);
  await pressAt(label, 2);
  assert.deepEqual(await events(), []);
  await evaluate(`chrome.webview.dispatchEvent(new MessageEvent('message', {
    data: { channel: 'starport-window', state: { fullscreen: true, maximized: false } }
  }))`);
  await pressAt(declared);
  await pressAt(declared, 2);
  await mouse('mousePressed', declared, 'left', 1);
  await mouse('mouseMoved', { x: declared.x, y: declared.y + 20 }, 'none', 1);
  await mouse('mouseReleased', declared, 'left', 0);
  assert.deepEqual(await events(), []);
});

test('companion divider resizes the list in an isolated Chromium workbench', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { call, evaluate, load, viewport, rooms, companions, hub, errors, listeners } = await openSidebar(t);
  const list = '$("#sidebar-companion-list")';
  const handle = '$("#companion-list-resizer")';
  const panel = '$("#features-body")';
  const moving = 'document.body.classList.contains("resizing-companion-list")';
  const saved = async () => evaluate(`localStorage.getItem('${heightKey}')`);
  const measure = () => evaluate(`({
    height: ${list}.offsetHeight, content: ${list}.scrollHeight,
    min: +${handle}.getAttribute('aria-valuemin'), max: +${handle}.getAttribute('aria-valuemax'),
    now: +${handle}.getAttribute('aria-valuenow'),
    fullRows: [...${list}.children].filter(row => row.offsetTop + row.offsetHeight <= ${list}.clientHeight).length
  })`);
  const measurePortrait = () => evaluate(`({
    portrait: $('#companion-portrait-img')?.getBoundingClientRect().height ??
      $('#companion-portrait-stage').getBoundingClientRect().height,
    settingsBottom: $('#companion-pack-btn').getBoundingClientRect().bottom,
    panelBottom: ${panel}.getBoundingClientRect().bottom,
    cap: ${panel}.style.getPropertyValue('--companion-portrait-max'),
    gearHeight: $('#companion-gears').getBoundingClientRect().height
  })`);
  const room = async (index, active = companions[0]) => {
    await evaluate(`openChat(${JSON.stringify(rooms[index].chat.id)})`);
    await evaluate(`${panel}.scrollTop = 0; ${list}.scrollTop = 0`);
    await evaluate(`StarportAgentsRoom.selectCompanion(StarportWorkflows.companion(${JSON.stringify(active)}))`);
    await until(() => evaluate(`${list}.querySelectorAll('.sidebar-companion-item').length === ${companions.length}`),
      'Room list did not render');
    await frame();
  };
  const frame = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const point = async (selector = '#companion-list-resizer') => evaluate(`(() => {
    const rect = $(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  const shifted = (point, dy) => ({ ...point, y: point.y + dy });
  const mouse = (type, p, extra) => call('Input.dispatchMouseEvent', { type, ...p, button: 'left', ...extra });
  const down = async (p, clickCount = 1) => {
    await mouse('mouseMoved', p, { button: 'none' });
    await mouse('mousePressed', p, { buttons: 1, clickCount });
  };
  const move = p => mouse('mouseMoved', p, { buttons: 1 });
  const up = (p, clickCount = 1) => mouse('mouseReleased', p, { clickCount });
  const key = async (key, modifiers = 0) => {
    const tab = key === 'Tab' ? { code: 'Tab', windowsVirtualKeyCode: 9 } : {};
    for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key, modifiers, ...tab });
    await frame();
  };
  const focus = () => evaluate(`${handle}.focus({ preventScroll: true })`);
  const drag = async delta => {
    const p = await point();
    await down(p);
    await move(shifted(p, delta));
    await up(shifted(p, delta));
    await frame();
  };

  await room(0);
  const initial = await measure();
  assert.equal(initial.fullRows, 4, JSON.stringify(initial));
  assert.equal(initial.height, initial.now);
  assert.equal(await saved(), null);
  const before = await point();
  await down(before);
  await move(shifted(before, 1));
  await up(shifted(before, 1));
  assert.equal(await saved(), null);
  assert.equal((await measure()).height, initial.height);

  await t.test('fits four rows, portrait and character settings at the default height', async subtest => {
    await until(() => evaluate("$('#companion-portrait-img')?.naturalWidth > 0"), 'Portrait did not load');
    for (const [width, height] of [[1280, 688], [1280, 740], [1440, 900]]) {
      await viewport(width, height);
      await frame();
      const layout = await measurePortrait();
      subtest.diagnostic(width + '×' + height + ' ' + JSON.stringify(layout));
      assert.equal((await measure()).fullRows, 4);
      assert.ok(layout.portrait >= 180 && layout.portrait <= 316);
      assert.ok(layout.settingsBottom <= layout.panelBottom);
      if (height === 900) {
        assert.equal(layout.cap, '316px');
        assert.equal(Math.round(layout.portrait), 316);
      }
    }
    await viewport(1280, 740);
    await frame();
  });

  await t.test('portrait follows zoom, resizes independently and remembers the chosen height', async () => {
    const grip = '#companion-portrait-resizer';
    const anchor = () => evaluate("localStorage.getItem('starport-sidebar-portrait-height')");
    const height = async () => Math.round((await measurePortrait()).portrait);
    const resizePortrait = async (delta, cancel = false) => {
      const p = await point(grip);
      await down(p);
      await move(shifted(p, delta));
      await frame();
      if (cancel) await key('Escape');
      await up(shifted(p, delta));
      await frame();
    };
    // Model the same 1440 x 800 display at different WebView zoom factors.
    const checkZoom = async () => {
      const sizes = [];
      for (const zoom of [0.8, 1, 1.25, 1]) {
        await call('Emulation.setDeviceMetricsOverride', {
          width: 1440 / zoom, height: 800 / zoom, deviceScaleFactor: zoom, mobile: false
        });
        await frame();
        sizes.push(await height() * zoom);
      }
      assert.ok(sizes[0] < sizes[1] && sizes[1] < sizes[2], JSON.stringify(sizes));
      assert.equal(sizes[1], sizes[3]);
    };
    await checkZoom();
    const start = await height();
    await resizePortrait(-60);
    assert.equal(await height(), start - 60);
    await resizePortrait(20);
    assert.equal(await height(), start - 40);
    await resizePortrait(30, true);
    assert.equal(await height(), start - 40);
    assert.equal(await anchor(), String(start - 40));
    assert.equal(await saved(), null);
    assert.equal((await measure()).height, initial.height);
    await checkZoom();
    await load();
    await room(0);
    await until(() => evaluate("$('#companion-portrait-img')?.naturalWidth > 0"), 'Portrait did not reload');
    assert.equal(await height(), start - 40);
    await evaluate("$('#companion-portrait-resizer').focus()");
    await key('ArrowDown');
    assert.equal(await height(), start - 24);
    const p = await point(grip);
    await down(p, 2);
    await up(p, 2);
    await frame();
    assert.equal(await anchor(), null);
    assert.equal(await height(), start);
    // At maximum size, cross both responsive rail breakpoints (1550 and 1150).
    await resizePortrait(640);
    const largest = await height();
    assert.ok(largest > start);
    let previous = 0;
    for (const zoom of [0.9, 0.95, 1.2, 1.25, 1.3]) {
      await call('Emulation.setDeviceMetricsOverride', {
        width: Math.round(1440 / zoom), height: Math.round(800 / zoom), deviceScaleFactor: zoom, mobile: false
      });
      await frame();
      const scaled = await height() * zoom;
      assert.ok(scaled > previous, `At ${zoom}× the portrait changed from ${previous} to ${scaled}`);
      previous = scaled;
    }
    assert.equal(await anchor(), String(largest));
    await evaluate("$('#companion-portrait-resizer').focus()");
    await key('Home');
    assert.equal(await anchor(), null);
    await viewport(1280, 740);
    await frame();
  });

  await t.test('gear count, deferred portrait and bond loading keep the layout stable', async () => {
    await viewport(1280, 688);
    await frame();
    const expected = await measurePortrait();
    const id = companions[0];
    const gears = hub.workflows.companion(id).gears;
    for (const count of [1, 0, gears.length]) {
      hub.workflows.updateCompanion(id, { gears: gears.slice(0, count) });
      await evaluate('StarportWorkflows.load({fresh: true})');
      await until(() => evaluate(`StarportWorkflows.companion(${JSON.stringify(id)}).gears.length === ${count}`),
        'Updated companion gear count did not load');
      await frame();
      assert.deepEqual(await measurePortrait(), expected);
    }

    const paused = [];
    const collect = ({ detail }) => paused.push(detail);
    listeners.addEventListener('Fetch.requestPaused', collect);
    const portraitPath = new URL(await evaluate("$('#companion-portrait-img').src")).pathname;
    await call('Network.setCacheDisabled', { cacheDisabled: true });
    await call('Fetch.enable', { patterns: [{ urlPattern: '*' + portraitPath + '*' }] });
    try {
      await room(0, companions[1]);
      assert.ok(await evaluate("!!$('#companion-portrait-stage .companion-portrait-empty')"));
      assert.equal(await evaluate("$('#companion-portrait-resizer').offsetHeight"), 0);
      const empty = await measurePortrait();
      assert.equal(empty.portrait, 180);
      assert.equal(empty.cap, expected.cap);
      const bondView = () => evaluate("$('#companion-sidebar-bond').textContent");
      const beforeBond = await bondView();
      await evaluate(`(async () => {
        const companionId = ${JSON.stringify(companions[1])};
        const { bond } = await api('/intimacy/companions/' + companionId);
        StarportWorkflows.receiveBond({ companionId, bond: { ...bond, points: 19, revision: bond.revision + 1 } });
      })()`);
      assert.notEqual(await bondView(), beforeBond);
      await frame();
      assert.deepEqual(await measurePortrait(), empty);

      await room(0);
      await until(() => paused.length > 0, 'Portrait request did not pause');
      assert.equal(await evaluate("$('#companion-portrait-img').naturalWidth"), 0);
      assert.equal((await measurePortrait()).cap, expected.cap);
      await call('Fetch.continueRequest', { requestId: paused[0].requestId });
      await until(() => evaluate("$('#companion-portrait-img').naturalWidth > 0"), 'Deferred portrait did not load');
      for (let i = 0; i < 4; i++) {
        await frame();
        assert.deepEqual(await measurePortrait(), expected);
      }
    } finally {
      await call('Fetch.disable');
      await call('Network.setCacheDisabled', { cacheDisabled: false });
      listeners.removeEventListener('Fetch.requestPaused', collect);
    }
    await viewport(1280, 740);
    await frame();
  });

  await t.test('grows to ten rows, shrinks to one, and restores the saved height after reload', async () => {
    await evaluate('$("#prompt").focus({ preventScroll: true })');
    const portrait = (await measurePortrait()).portrait;
    const start = await point();
    await down(start);
    for (const delta of [70, 200, 510]) {
      await move(shifted(start, delta));
      await frame();
      assert.equal((await measurePortrait()).portrait, portrait);
    }
    await up(shifted(start, 510));
    await frame();
    await mouse('mouseMoved', { x: 5, y: 5 }, { button: 'none' });
    await until(() => evaluate(`getComputedStyle(${handle}, '::after').opacity === '0'`),
      'Divider highlight did not fade after the mouse moved away');
    assert.equal(await evaluate('document.activeElement.id'), 'prompt');
    assert.equal(await evaluate(`${handle}.matches(':focus-visible')`), false);
    assert.deepEqual(await evaluate(`[
      getComputedStyle(${handle}).outlineStyle, getComputedStyle(${handle}, '::after').outlineStyle
    ]`), ['none', 'none']);
    const expanded = await measure();
    assert.equal(expanded.height, expanded.max);
    assert.equal(expanded.height, expanded.content);
    assert.equal(expanded.fullRows, 10);
    assert.ok(await evaluate(`${panel}.scrollHeight > ${panel}.clientHeight`));
    assert.ok(await evaluate(`${panel}.scrollTop = ${panel}.scrollHeight; ${panel}.scrollTop > 0 &&
      $('#companion-pack-btn').getBoundingClientRect().bottom <= ${panel}.getBoundingClientRect().bottom`));
    assert.equal(await saved(), String(expanded.height));
    await load();
    await room(0);
    assert.equal((await measure()).height, expanded.height);
    await drag(-510);
    const collapsed = await measure();
    assert.equal(collapsed.height, collapsed.min);
    assert.equal(collapsed.fullRows, 1);
    await load();
    await room(0);
    assert.equal((await measure()).height, collapsed.height);
    assert.deepEqual(errors.filter(error => error.includes('ResizeObserver')), []);
  });

  await t.test('short rosters and viewports preserve the anchor, and dragging starts at the visible height', async subtest => {
    await drag(510);
    const anchor = await saved();
    const originalOrder = hub.workflows.workbenchOrder;
    subtest.after(() => { hub.workflows.workbenchOrder = originalOrder; });
    const show = async count => {
      // Serve a stable roster to every refresh, including live updates during the drag.
      hub.workflows.workbenchOrder = function () { return originalOrder.call(this).slice(0, count); };
      await evaluate('StarportWorkflows.load()');
      await until(() => evaluate(`${list}.querySelectorAll('.sidebar-companion-item').length === ${count}`),
        'Updated global roster did not render');
      await frame();
    };
    await show(2);
    const small = await measure();
    assert.equal(small.fullRows, 2);
    assert.equal(small.height, small.content);
    assert.equal(await saved(), anchor);
    await show(companions.length);
    assert.equal((await measure()).height, +anchor);
    await viewport(1280, 430);
    await frame();
    assert.equal((await measure()).height, (await measure()).max);
    assert.ok((await measure()).height < +anchor);
    assert.equal(await saved(), anchor);
    await viewport(1280, 740);
    await frame();
    assert.equal((await measure()).height, +anchor);
    await show(2);
    await drag(-7);
    assert.equal((await measure()).height, small.height - 7);
    assert.equal(await saved(), String(small.height - 7));
    await show(companions.length);
    assert.equal((await measure()).height, small.height - 7);
  });

  await t.test('supports scroll compensation, cancellation, keyboard steps and resets', async () => {
    await focus();
    await key('Home');
    await drag(170);
    const anchor = await saved();
    for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture']) {
      const p = await point();
      await call('Runtime.evaluate', { expression: `${handle}.onpointerdown = event => { window.resizePointer = event.pointerId }` });
      await down(p);
      await move(shifted(p, -30));
      assert.equal(await evaluate(moving), true);
      assert.equal(await evaluate(`getComputedStyle(${list}).scrollSnapType`), 'none');
      assert.equal((await measure()).height, +anchor - 30);
      if (cancel === 'Escape') await key('Escape');
      else if (cancel === 'lostpointercapture') {
        await evaluate(`${handle}.releasePointerCapture(window.resizePointer)`);
        await move(shifted(p, -31));
      } else {
        await evaluate(`${handle}.dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.resizePointer }))`);
      }
      await frame();
      assert.equal(await evaluate(moving), false);
      assert.equal((await measure()).height, +anchor);
      await up(shifted(p, -30));
      assert.equal(await saved(), anchor);
    }
    await viewport(1280, 540);
    await frame();
    const p = await point();
    await down(p);
    await move(shifted(p, -30));
    const tabTop = () => evaluate('$("#features-mode-tabs").getBoundingClientRect().top');
    const fixedTop = await tabTop();
    const scrolled = await evaluate(`${panel}.scrollTop += 12; ${panel}.scrollTop`);
    assert.ok(scrolled > 0);
    await frame();
    assert.equal(await tabTop(), fixedTop);
    assert.equal((await measure()).height, +anchor - 30 + scrolled);
    await key('Escape');
    await up(shifted(p, -30));
    await viewport(1280, 740);
    await frame();
    await evaluate(`${panel}.scrollTop = 0`);
    await evaluate('$(".companion-gear-list-trigger").focus({ preventScroll: true })');
    await key('Tab', 8);
    assert.equal(await evaluate(`document.activeElement === ${handle} && ${handle}.matches(':focus-visible')`), true);
    assert.deepEqual(await evaluate(`[
      getComputedStyle(${handle}).outlineStyle,
      getComputedStyle(${handle}, '::after').outlineStyle,
      getComputedStyle(${handle}, '::after').outlineOffset
    ]`), ['none', 'solid', '2px']);
    await key('ArrowUp');
    assert.equal(await saved(), String(+anchor - 16));
    await key('ArrowDown', 8);
    assert.equal(await saved(), String(+anchor + 20));
    await key('Home');
    assert.equal(await saved(), null);
    assert.equal((await measure()).height, initial.height);
    await key('ArrowDown');
    assert.equal(await saved(), String(initial.height + 16));
    await key('0');
    assert.equal(await saved(), null);
    await key('ArrowDown');
    const reset = await point();
    for (const count of [1, 2]) { await down(reset, count); await up(reset, count); }
    await frame();
    assert.equal(await saved(), null);
    assert.equal((await measure()).height, initial.height);
  });

  await t.test('keeps gear controls, tabs, active-row reveal and row sorting usable', async () => {
    await room(0);
    await focus();
    await key('Home');
    await room(0, companions.at(-1));
    await until(() => evaluate(`${list}.scrollTop > 0`), 'Active row was not revealed');
    await room(0);
    const trigger = '$(".companion-gear-list-trigger")';
    await evaluate(`${trigger}.click()`);
    assert.equal(await evaluate(`${trigger}.getAttribute('aria-expanded')`), 'true');
    const p = await point();
    await down(p);
    assert.equal(await evaluate(`${trigger}.getAttribute('aria-expanded')`), 'false');
    await move(shifted(p, 215));
    await up(shifted(p, 215));
    const anchor = await saved();
    assert.equal(await evaluate('!!$("#companion-gear-adjustment")'), false);
    assert.equal((await measure()).height, +anchor);
    await evaluate('$("#tab-btn-desks").click()');
    assert.equal(await evaluate('$("#companion-upper-zone").hidden'), true);
    await evaluate('$("#tab-btn-companion").click()');
    await frame();
    assert.equal((await measure()).height, +anchor);
    const row = await point('.sidebar-companion-item:first-child .room-member-main');
    await down(row);
    await move(shifted(row, 115));
    assert.equal(await evaluate('document.body.classList.contains("sorting-companions")'), true);
    assert.equal(await evaluate(moving), false);
    await up(shifted(row, 115));
    await until(() => evaluate(`${list}.firstElementChild.dataset.companionId !== ${JSON.stringify(companions[0])}`),
      'Companion order did not change');
    assert.equal(await saved(), anchor);
  });

  await t.test('preserves the themed 1px rule and keeps hit regions clear in both languages', async () => {
    await evaluate(`${panel}.scrollTop = 0`);
    const geometry = () => evaluate(`(() => {
      const rect = ${handle}.getBoundingClientRect();
      const line = ${handle}.firstElementChild;
      const style = getComputedStyle(line);
      const container = getComputedStyle(${handle});
      const x = rect.left + rect.width / 2;
      return {
        height: rect.height, lineHeight: line.getBoundingClientRect().height,
        color: style.backgroundColor, image: style.backgroundImage,
        surface: container.backgroundColor, cursor: container.cursor, touch: container.touchAction,
        hit: [rect.top + 1, rect.bottom - 1].every(y => document.elementFromPoint(x, y) === ${handle}),
        between: rect.top >= ${list}.getBoundingClientRect().bottom &&
          rect.bottom <= $('#companion-gears').getBoundingClientRect().top,
        name: ${handle}.getAttribute('aria-label'), title: ${handle}.title
      };
    })()`);
    for (const theme of ['sea', 'port', 'deep-space']) {
      await evaluate(`StarportTheme.set('${theme}')`);
      for (const locale of ['zh', 'en']) {
        await evaluate(`applyLanguage('${locale}')`);
        await frame();
        const actual = await geometry();
        assert.equal(actual.height, 13);
        assert.equal(actual.lineHeight, 1);
        assert.equal(actual.surface, 'rgba(0, 0, 0, 0)');
        assert.equal(actual.cursor, 'row-resize');
        assert.equal(actual.touch, 'none');
        assert.equal(actual.hit && actual.between, true, JSON.stringify(actual));
        assert.equal(actual.name, locale === 'en' ? 'Resize companion list' : '调节伙伴列表高度');
        assert.match(actual.title, locale === 'en' ? /Double-click/ : /双击恢复自动/);
        assert.equal(actual.image, 'none', theme);
        assert.equal(actual.color, await evaluate('getComputedStyle($(".feature-divider")).backgroundColor'), theme);
      }
    }
    await call('Emulation.setTouchEmulationEnabled', { enabled: true });
    await frame();
    assert.equal(await evaluate('matchMedia("(pointer: coarse)").matches'), true);
    const touch = await geometry();
    assert.equal(touch.height, 17);
    assert.equal(touch.hit && touch.between, true);
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal(await evaluate(`getComputedStyle(${handle}, '::after').transitionDuration`), '0s');
    const prior = await measure();
    const anchor = await saved();
    await evaluate('$("#prompt").focus({ preventScroll: true })');
    for (const finish of ['touchCancel', 'touchEnd']) {
      const p = await point();
      await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
      await call('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [shifted(p, -25)] });
      assert.equal(await evaluate(moving), true);
      assert.equal((await measure()).height, prior.height - 25);
      assert.equal(await saved(), anchor);
      await call('Input.dispatchTouchEvent', { type: finish, touchPoints: [] });
      await frame();
      assert.equal(await evaluate(moving), false);
      assert.equal(await evaluate('document.activeElement.id'), 'prompt');
      assert.equal((await measure()).height, finish === 'touchEnd' ? prior.height - 25 : prior.height);
      assert.equal(await saved(), finish === 'touchEnd' ? String(prior.height - 25) : anchor);
    }
  });

  await t.test('invalid saved height falls back to automatic sizing', async () => {
    await evaluate(`localStorage.setItem('${heightKey}', 'Infinity')`);
    await load();
    await room(0);
    assert.equal((await measure()).height, initial.height);
  });
  await t.test('desktop overflow preserves plugin ownership, state, keyboard navigation and title space', async () => {
    await viewport(1440, 820);
    await evaluate(`(() => {
      const slot = $('[data-plugin-slot="chat-toolbar"]');
      for (let i = 0; i < 24; i++) {
        const wrapper = document.createElement('span');
        wrapper.className = 'plugin-slot-item';
        wrapper.style.display = 'contents';
        const source = document.createElement('button');
        source.title = 'Test tool ' + i;
        source.className = 'icon-button';
        source.onclick = () => { source.dataset.called = 'yes'; };
        wrapper.append(source);
        slot.append(wrapper);
      }
    })()`);
    await frame();
    const more = '$("#desktop-topbar-more")';
    const menu = '$("#desktop-topbar-menu")';
    const plugin = '$("[title=\\"Test tool 23\\"]")';
    assert.ok(await evaluate(`!${more}.hidden && !$("#chat-settings") && $("#features-toggle").offsetWidth`));
    const visibleCount = () => evaluate(`[...document.querySelectorAll('.top-actions button')].filter(b =>
      b.offsetWidth && !['desktop-topbar-more','features-toggle','runtime-update-pill','world-return-room','mobile-computers'].includes(b.id)).length`);
    assert.ok(await visibleCount() < 24);
    await evaluate(`${more}.focus()`);
    await key('ArrowDown');
    assert.ok(await evaluate(`!${menu}.hidden && ${menu}.contains(document.activeElement)`));
    await key('End');
    assert.equal(await evaluate("document.activeElement.source.title"), 'Test tool 23');
    await key('Home');
    await key('ArrowDown');
    await key('ArrowUp');
    await key('Escape');
    assert.ok(await evaluate(`${menu}.hidden && document.activeElement === ${more}`));
    await evaluate(`${more}.click(); ${plugin}.disabled = true; ${plugin}.setAttribute('aria-pressed','true');`);
    await frame();
    const proxy = `[...${menu}.children].find(item => item.source === ${plugin})`;
    assert.ok(await evaluate(`${proxy}.disabled && ${proxy}.getAttribute('aria-checked') === 'true'`));
    await evaluate(`${plugin}.disabled = false`);
    await frame();
    await evaluate(`${proxy}.click()`);
    assert.equal(await evaluate(`${plugin}.dataset.called`), 'yes');
    await evaluate(`${more}.focus()`);
    await key('ArrowUp');
    await key('Tab');
    assert.ok(await evaluate(`${menu}.hidden && document.activeElement !== ${more}`));
    await evaluate(`${more}.click()`);
    await down({ x: 20, y: 15 });
    await up({ x: 20, y: 15 });
    assert.ok(await evaluate(`${menu}.hidden`));
    await evaluate(`$("#chat-title").textContent = 'Long title '.repeat(60)`);
    await viewport(1024, 768);
    await frame();
    assert.equal(await visibleCount(), 0);
    assert.equal(await evaluate("getComputedStyle($('.top-actions-separator')).display"), 'none');
    assert.ok(await evaluate(`$('.top-actions').getBoundingClientRect().left - $('#chat-title').getBoundingClientRect().right >= 10`));
    await viewport(650, 768);
    await frame();
    assert.ok(await evaluate(`${more}.hidden && !${plugin}.hasAttribute('data-toolbar-folded')`));
  });

  await t.test('mobile safe area and centered drawer header', async () => {
    await viewport(390, 720, true);
    await call('Emulation.setSafeAreaInsetsOverride', { insets: { top: 31, right: 13, bottom: 17, left: 0 } });
    try {
      await evaluate('$("#features-toggle").click()');
      await frame();
      const layout = await evaluate(`(() => {
        const style = getComputedStyle($('#features'));
        const center = node => node.getBoundingClientRect().top + node.offsetHeight / 2;
        return { padding: [style.paddingTop, style.paddingRight, style.paddingBottom],
          difference: Math.abs(center($('#features-mode-tabs')) - center($('#features-close'))) };
      })()`);
      assert.deepEqual(layout.padding, ['31px', '13px', '17px']);
      assert.ok(layout.difference <= 0.5, 'tabs and close control must share a centerline');
    } finally {
      await evaluate('$("#features-close").click()');
      await call('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    }
  });

  await t.test('message controls reveal together without moving the message', async () => {
    await call('Emulation.setTouchEmulationEnabled', { enabled: false });
    await viewport(1280, 740);
    await room(0);
    await evaluate(`const sample = el('article', { id: 'action-sample', class: 'message' }, [
      el('details', { class: 'message-tools' }, [el('summary', { text: 'Tool' })]),
      el('div', { class: 'message-actions' }, [el('button', { class: 'message-copy', text: 'Copy' }),
        el('button', { class: 'message-branch', text: 'Branch' })])]);
      $('#messages').after(sample);
      sample.scrollIntoView({ block: 'center' });`);
    const height = () => evaluate("$('#action-sample').getBoundingClientRect().height");
    const opacity = selector => evaluate("getComputedStyle(document.querySelector('#action-sample " + selector + "')).opacity");
    const reveal = value => until(async () => await opacity('.message-actions') === value, 'expected action opacity ' + value);
    const away = () => mouse('mouseMoved', { x: 1, y: 1 }, { button: 'none' });
    await away();
    await reveal('0');
    const initial = await height();
    await mouse('mouseMoved', await point('#action-sample summary'), { button: 'none' });
    await reveal('1');
    assert.equal(await height(), initial);
    await away();
    await reveal('0');
    await evaluate("$('#action-sample summary').focus()");
    await key('Tab');
    assert.ok(await evaluate("document.activeElement.matches('#action-sample .message-copy')"));
    await reveal('1');
    await until(async () => await opacity('.message-branch') === '1', 'branch hidden while copy has focus');
    assert.equal(await height(), initial);
    for (const theme of ['sea', 'port', 'deep-space']) {
      await evaluate('document.documentElement.dataset.theme = ' + JSON.stringify(theme));
      const appearance = await evaluate(`(() => {
        const css = getComputedStyle($('#action-sample details'));
        return [css.backgroundColor, css.backgroundImage, css.borderTopWidth,
          css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth];
      })()`);
      assert.deepEqual(appearance, ['rgba(0, 0, 0, 0)', 'none', '0px', '0px', '0px', '0px'], theme);
    }
    await evaluate('sample.remove()');
  });

  await t.test('windowed drawer, docked rail and message controls', async () => {
    const shot = async name => {
      const directory = process.env.STARPORT_SCREENSHOT_DIR;
      if (!directory) return;
      await mkdir(directory, { recursive: true });
      const { data } = await call('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(directory, name + '.png'), Buffer.from(data, 'base64'));
    };
    await viewport(1280, 740);
    await room(0);
    await evaluate("delete document.documentElement.dataset.sidebar");
    await viewport(823, 545);
    await frame();
    const visible = selector => evaluate('!!document.querySelector(' + JSON.stringify(selector) + ').offsetWidth');
    const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
    assert.equal(await visible('#features'), false);
    for (const width of [651,950]) {
      await viewport(width,545);await frame();await click('#features-toggle');await frame();
      assert.deepEqual(await evaluate("[$('.topbar').offsetHeight,$('.topbar').getBoundingClientRect().bottom,$('#features').getBoundingClientRect().top]"),[44,44,44]);
      await click('#features-close');
    }
    await viewport(823,545);await frame();
    await shot('windowed-chat');
    const centered = await evaluate(`(() => {
      const button = $('#add-context').getBoundingClientRect();
      const icon = $('#add-context svg').getBoundingClientRect();
      return Math.abs(button.left + button.width/2 - icon.left - icon.width/2) < .5 &&
        Math.abs(button.top + button.height/2 - icon.top - icon.height/2) < .5;
    })()`);
    assert.ok(centered, 'attachment icon is off center');
    for (const theme of ['sea', 'port', 'deep-space']) {
      await evaluate('document.documentElement.dataset.theme = ' + JSON.stringify(theme));
      await click('#features-toggle');
      await frame();
      assert.ok(await visible('#features-close') && await visible('.drawer-backdrop'));
      assert.deepEqual(await evaluate("[$('.topbar').getBoundingClientRect().bottom,$('#features').getBoundingClientRect().top]"),[44,44]);
      assert.equal(await evaluate('getComputedStyle($("#features-mode-tabs")).backgroundColor'), 'rgba(0, 0, 0, 0)');
      assert.ok(await evaluate('document.elementFromPoint(innerWidth-20, 45).closest("#features") !== null'));
      const quiet = await evaluate(`[...document.querySelectorAll('#composer-toolbar :is(.room-mode-trigger, .composer-snippets, .provider-pill)')]
        .filter(node => node.offsetWidth && !node.matches(':hover, .is-active, [aria-expanded=true]'))
        .every(node => getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)')`);
      assert.ok(quiet, theme + ' composer control retained a background');
      await shot('drawer-' + theme);
      await click(theme === 'port' ? '.drawer-backdrop' : '#features-close');
      assert.equal(await evaluate('document.activeElement.id'), 'features-toggle');
    }
    await click('#features-toggle');
    await key('Escape');
    assert.equal(await visible('#features'), false);
    await click('#sidebar-toggle');
    await frame();
    assert.equal(await evaluate('getComputedStyle($("#features")).position'), 'relative');
    assert.ok(await visible('#features-resizer'));
    assert.ok(await evaluate('$("#main").getBoundingClientRect().right <= $("#features").getBoundingClientRect().left + 1'));
    assert.equal(await visible('.drawer-backdrop'), false);
    await shot('windowed-docked');
    await click('#features-toggle');
    assert.equal(await visible('#features'), false);
    await click('#features-toggle');
    await click('#sidebar-toggle');
    await frame();
    assert.equal(await visible('#features'), false);

    // Measure glyph bounds at the rightmost scroll position for both markup shapes.
    for (const tag of ['code', null]) {
      const gap = await evaluate(`(() => {
        const root = document.createElement('div');
        root.className = 'message-body';
        root.style.cssText = 'width:260px;position:fixed;left:20px;top:40px';
        const pre = document.createElement('pre');
        root.append(pre);
        const line = ${tag ? "pre.appendChild(document.createElement('code'))" : 'pre'};
        line.textContent = 'abcdefghijklmnop'.repeat(30);
        document.body.append(root);
        StarportCodeCopy.decorate(root);
        pre.scrollLeft = pre.scrollWidth;
        const range = document.createRange();
        const text = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT).nextNode();
        range.setStart(text, text.length - 1);
        range.setEnd(text, text.length);
        const end = range.getBoundingClientRect().right;
        const result = pre.scrollLeft > 0 && Math.min(pre.getBoundingClientRect().right, root.querySelector('button').getBoundingClientRect().left) - end;
        root.remove();
        return result;
      })()`);
      assert.ok(typeof gap === 'number' && gap >= 0, 'last character overlaps or failed to scroll: ' + gap);
    }
    await evaluate(`cancelStickToBottom(); const filler = document.createElement('div');
      filler.style.height = '2000px'; $('#messages').append(filler);
      $('#conversation').scrollTop = $('#conversation').scrollHeight`);
    await frame();
    const scrollUp = async amount => {
      await evaluate(`(box => box.scrollTo({
        top: box.scrollHeight - box.clientHeight - ${amount}, behavior: 'instant'
      }))($('#conversation'))`);
      await until(() => evaluate(`(box => Math.abs(box.scrollHeight - box.scrollTop - box.clientHeight - ${amount}) <= 1)($('#conversation'))`),
        'Conversation did not reach the requested scroll position');
    };
    await scrollUp(115);
    await until(async () => !await visible('#scroll-to-bottom'), 'Return button stayed visible close to the bottom');
    await scrollUp(400);
    await frame();
    assert.ok(await visible('#scroll-to-bottom'));
    await evaluate('openThemeCover()');
    await frame();
    assert.equal(await visible('#scroll-to-bottom'), false);
    await evaluate('closeThemeCover()');
    await frame();
    assert.ok(await visible('#scroll-to-bottom'));
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    // Simulate a platform that never dispatches scrollend for an instant scroll.
    await evaluate(`const suppressScrollEnd = e => e.stopImmediatePropagation();
      $('#conversation').addEventListener('scrollend', suppressScrollEnd, true)`);
    await click('#scroll-to-bottom');
    await frame();
    assert.equal(await visible('#scroll-to-bottom'), false);
    await scrollUp(400);
    await frame();
    assert.ok(await visible('#scroll-to-bottom'), 'instant return must release even without scrollend');
    await click('#scroll-to-bottom');
    await until(() => evaluate('$("#conversation").scrollHeight - $("#conversation").clientHeight - $("#conversation").scrollTop < 2'), 'did not reach bottom');
    assert.equal(await visible('#scroll-to-bottom'), false);

    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const conversation = await point('#conversation');
    await call('Input.dispatchMouseEvent', { type: 'mouseWheel', ...conversation, deltaX: 0, deltaY: -700 });
    await until(() => visible('#scroll-to-bottom'), 'scrolling up must release follow mode');
    // Some Windows hosts turn even explicit smooth scrolls into instant ones.
    // Hold the smooth request so cancellation always happens while it is pending.
    const cancelled = await evaluate(`(() => {
      const box = $('#conversation'), button = $('#scroll-to-bottom');
      let target, stopped = false;
      const scrollTo = box.scrollTo.bind(box);
      box.scrollTo = options => {
        if (options.behavior === 'smooth') { target = options.top; return; }
        stopped = options.behavior === 'instant' && options.top === box.scrollTop;
        scrollTo(options);
      };
      try {
        button.click();
        const pending = target === box.scrollHeight && button.hidden;
        cancelStickToBottom();
        return pending && stopped;
      } finally { delete box.scrollTo; }
    })()`);
    assert.equal(cancelled, true, 'the smooth return must stop at the current position');
    await until(() => visible('#scroll-to-bottom'), 'cancelling an in-flight return must restore the button');
    await evaluate("$('#conversation').removeEventListener('scrollend', suppressScrollEnd, true)");

    const chrome = await readFile(new URL('../scripts/windows/chrome.js', import.meta.url), 'utf8');
    await evaluate("window.chrome.webview = Object.assign(new EventTarget(), { postMessage() {} });");
    await evaluate(chrome.replace('/* STARPORT_CONFIG */ null', "{ origins: [location.origin], title: 'StarPort', fullscreen: false }"));
    const safeGap = () => evaluate(`(() => {
      const caption=document.querySelector('starport-window-caption');
      const native=caption.shadowRoot.querySelector('.minimize').getBoundingClientRect();
      const actions=$('.top-actions').getBoundingClientRect();
      return caption.hasAttribute('fused') && native.left - actions.right >= 10;
    })()`);
    await frame();
    assert.ok(await safeGap());
    await click('#features-toggle');
    await frame();
    assert.deepEqual(await evaluate("[$('.topbar').getBoundingClientRect().bottom,$('#features').getBoundingClientRect().top]"),[44,44]);
    assert.ok(await safeGap());
    await shot('framed-drawer');
    await click('#features-close');
    await frame();
    assert.ok(await safeGap());
    await click('#sidebar-toggle');
    await frame();
    assert.ok(await safeGap());
  });

});


test('workspace menu, toolbar and queue editor across all themes', {skip:!existsSync(chromium),timeout:60000}, async t=>{
  const {hub,rooms,companions,errors,viewport,call,evaluate}=await openSidebar(t,[
    {id:'remote',name:'Remote',provider:'claude',model:'sonnet',effort:'high'}
  ]);
  const chat=rooms[0].chat;
  hub.store.message(chat.id,'user',null,'Can you check the draft?');
  hub.store.message(chat.id,'assistant','codex','I checked the draft and marked the two paragraphs that need sources.','complete',{
    replyAuthor:{name:'Companion 1',gearName:'First'},
    activity:[{id:'review',kind:'tool',name:'Read',status:'complete',input:'draft.md'}]
  });
  const row=hub.store.queue.add(chat.id,{text:'Review this draft',clientId:'browser-edit',provider:'codex',
    companion:{id:companions[0],name:'Companion 1',gearId:'first',gearName:'First'},options:{model:'gpt-5'}});
  hub.store.queue.change(row,'held');
  await evaluate(`openChat(${JSON.stringify(chat.id)})`);
  await evaluate("applyLanguage('en')");
  const frame=()=>evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const wait=(expr)=>until(()=>evaluate(expr),expr);
  const shot=async name=>{
    const dir=process.env.STARPORT_SCREENSHOT_DIR;if(!dir)return;
    await mkdir(dir,{recursive:true});
    const {data}=await call('Page.captureScreenshot',{format:'png'});
    await writeFile(join(dir,name+'.png'),Buffer.from(data,'base64'));
  };
  for(const theme of ['sea','port','deep-space']){
    await viewport(1720,920);await evaluate(`StarportTheme.set('${theme}')`);await frame();
    await evaluate("Promise.allSettled($('#chat-title').getAnimations().map(animation => animation.finished))");
    const geometry=()=>evaluate(`(()=>{
      const bar=$('.topbar'),box=bar.getBoundingClientRect(),crumb=$('.breadcrumb').getBoundingClientRect();
      const navigation=$('#theme-cover-button').getBoundingClientRect();
      return [box.height,getComputedStyle(bar).borderBottomWidth,crumb.left >= navigation.right,
        crumb.left - Math.max(navigation.right, $('.topbar-left').getBoundingClientRect().right) <= 24,crumb.right<=$('.top-actions').getBoundingClientRect().left,
        document.documentElement.scrollWidth<=innerWidth];
    })()`);
    assert.deepEqual(await geometry(),[44,'0px',true,true,true,true],theme);
    const toolbar = await evaluate(`(() => {
      const bar = $('.topbar');
      const title = $('#chat-title');
      const project = $('#group-label');
      const sample = document.createElement('span');
      bar.append(sample);
      const themeColor = token => {
        sample.style.color = 'var(' + token + ')';
        return getComputedStyle(sample).color;
      };
      const ink = themeColor('--ink');
      const muted = themeColor('--muted');
      sample.remove();
      const buttons = [...bar.querySelectorAll('.icon-button')].filter(button => button.offsetWidth);
      const left = $('.topbar-left').getBoundingClientRect();
      const planet = $('#theme-cover-button').getBoundingClientRect();
      const edge = left.right - planet.right;
      return {
        title: [getComputedStyle(title).fontSize, getComputedStyle(title).fontWeight, getComputedStyle(title).color],
        project: [getComputedStyle(project).fontSize, getComputedStyle(project).color, getComputedStyle(project).display],
        ink, muted, first: $('.topbar-left').firstElementChild.id, edge, gap: planet.left - $('#chat-forward').getBoundingClientRect().right,
        buttons: buttons.map(button => ({
          id: button.id, width: button.offsetWidth, height: button.offsetHeight,
          icons: [...button.querySelectorAll('svg')].map(svg => [getComputedStyle(svg).width, getComputedStyle(svg).height])
        }))
      };
    })()`);
    assert.deepEqual(toolbar.title, ['14px', '500', toolbar.ink], theme);
    assert.deepEqual(toolbar.project, ['14px', toolbar.muted, 'block'], theme);
    assert.notEqual(toolbar.ink, toolbar.muted, theme);
    assert.equal(toolbar.first, 'sidebar-toggle', theme);
    assert.ok(toolbar.edge >= 0 && toolbar.edge <= 12 && toolbar.gap >= 24, theme);
    assert.ok(toolbar.buttons.some(button => button.id === 'features-toggle'), theme);
    for (const { id, width, height, icons } of toolbar.buttons) {
      assert.deepEqual([width, height], [30, 30], theme + ' ' + id);
      assert.ok(icons.length, id);
      for (const icon of icons) assert.deepEqual(icon, ['18px', '18px'], theme + ' ' + id);
    }
    await shot('workbench-'+theme);
    await click('#sidebar-more-trigger');
    assert.equal(await evaluate("document.activeElement.id"),'edit-user-profile');
    assert.equal(await evaluate("$('#user-profile-name').textContent"),'User');
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'End'});
    assert.equal(await evaluate("document.activeElement.id"),'workflow-templates-btn');
    await shot('workspace-'+theme);
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
    assert.deepEqual(await evaluate("[$('#sidebar-more-menu').hidden,document.activeElement.id]"),[true,'sidebar-more-trigger']);
    await viewport(760,800);await frame();
    assert.deepEqual(await geometry(),[44,'0px',true,true,true,true],theme+' narrow');
    assert.equal(await evaluate("getComputedStyle($('#group-label')).display"), 'none', theme);
    await viewport(390,844,true);await frame();
    assert.equal((await geometry())[0], 54, theme);
    assert.ok(await evaluate("$('#mobile-planet-row').childElementCount === 1 && $('#mobile-planet-row').contains($('#theme-cover-button'))"), theme);
    await click('#mobile-topbar-more');
    assert.ok(await evaluate(`(() => {
      const menu = $('#mobile-topbar-menu');
      const bounds = menu.getBoundingClientRect();
      const icons = [...menu.querySelectorAll('svg')].filter(svg => svg.getClientRects().length);
      return !menu.hidden && bounds.left >= 0 && bounds.right <= innerWidth && icons.length > 0 &&
        icons.every(svg => svg.getBoundingClientRect().width === 16 && svg.getBoundingClientRect().height === 16);
    })()`), theme);
    await shot('topbar-mobile-menu-'+theme);
    await click('#mobile-topbar-more');
    const footer = await evaluate(`(() => {
      const bar = $('#composer-toolbar');
      const controls = [...bar.querySelectorAll('button')].filter(b => b.offsetWidth);
      return controls.length > 0 && controls.every(b => {
        const r = b.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      }) && document.documentElement.scrollWidth <= innerWidth;
    })()`);
    assert.ok(footer, theme + ' mobile composer controls must fit inside the viewport');
    await shot('workbench-mobile-'+theme);
    await click('#sidebar-toggle');await frame();await click('#sidebar-more-trigger');await frame();
    await wait("(()=>{const r=$('#sidebar-more-menu').getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()");
    await shot('workspace-drawer-'+theme);await click('#sidebar-more-trigger');await click('#sidebar-toggle');
  }
  await viewport(1440,850);await frame();
  assert.equal(await evaluate("!!$('#permissions-trigger')"),false);
  assert.equal(await evaluate("$('#prompt').placeholder===t(state.messages.length?'写下你想继续的事…':'想让伙伴帮你做什么？')"),true);
  if(await evaluate("$('.queue-toggle').getAttribute('aria-expanded')==='false'"))await click('.queue-toggle');
  const action=async label=>evaluate(`[...document.querySelectorAll('.queue-action')].find(b=>b.textContent===t(${JSON.stringify(label)})).click()`);
  await action('修改');await wait("!!$('.queue-editor')");
  assert.equal(await evaluate("document.querySelectorAll('.queue-target-select').length"),3);
  await evaluate("const gear=$('.queue-target-editor select:last-child');gear.value='second';gear.onchange()");
  const paste=()=>evaluate(`(()=>{
    const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j35kAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'sample.png',{type:'image/png'}));
    $('.queue-editor').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:dt}));
  })()`);
  await paste();await wait("!!$('.queue-item .attachment-remove')");await shot('queue-edit');
  await call('Emulation.setTouchEmulationEnabled',{enabled:true});
  await wait("getComputedStyle($('.queue-item .attachment-remove'),'::after').top==='-4px'");
  await call('Emulation.setTouchEmulationEnabled',{enabled:false});
  await evaluate(`const dt=new DataTransfer();dt.items.add(new File(['dropped'],'drop.txt'));
    $('.queue-item').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));`);
  await wait("document.querySelectorAll('.queue-item .attachment-remove').length===2");
  await evaluate(`const picked=new DataTransfer();picked.items.add(new File(['selected'],'picked.txt'));
    const picker=$('.queue-item input[type=file]');picker.files=picked.files;picker.dispatchEvent(new Event('change'));`);
  await wait("document.querySelectorAll('.queue-item .attachment-remove').length===3");
  await action('取消');await wait("!$('.queue-editor')");
  assert.equal(hub.store.queue.get(chat.id,row.id).details.attachments,undefined);
  await action('修改');await wait("!!$('.queue-editor')");await paste();await wait("!!$('.attachment-remove')");
  await evaluate("const select=$('.queue-target-editor select:last-child');select.value='remote';select.onchange()");
  await evaluate("$('.queue-editor').value='';$('.queue-editor').oninput()");
  await action('保存');await wait("!$('.queue-editor')");
  assert.ok(await evaluate(`(()=>{
    const preview=$('.queue-preview-row'), text=preview.querySelector('.queue-content');
    const strip=preview.querySelector('.attachment-list');
    text.textContent='Long preview '.repeat(100);
    for(let i=1;i<16;i++)strip.append(strip.firstElementChild.cloneNode(true));
    const chips=[...strip.children];
    return text.scrollWidth>text.clientWidth && text.clientWidth>0 && strip.scrollWidth>strip.clientWidth &&
      text.getBoundingClientRect().right<=strip.getBoundingClientRect().left &&
      chips.every(chip=>chip.offsetWidth===32 && chip.offsetTop===chips[0].offsetTop);
  })()`));
  const saved=hub.store.queue.get(chat.id,row.id);
  assert.equal(saved.details.attachments.length,1);assert.equal(saved.provider,'claude');
  assert.equal(saved.details.options.model,'sonnet');assert.equal(saved.details.options.effort,'high');
  assert.equal(saved.details.companion.gearId,'remote');assert.equal(saved.details.companion.gearName,'Remote');
  await action('修改');await wait("!!$('.queue-editor')");await click('.queue-item .attachment-remove');await action('保存');await wait("!$('.queue-editor')");
  assert.equal(hub.store.queue.get(chat.id,row.id).details.attachments,undefined);
  const stream=await evaluate(`(()=>{
    applyLanguage('zh');
    // Exercise the active queue after the preceding edit paused delivery.
    state.queuePaused=false;
    const started=new Date().toISOString(),runId='preview-run';
    const msg={id:'preview-reply',role:'assistant',status:'running',content:'',created:started,provider:'codex',
      details:{runId,activity:[],replyAuthor:{name:'Pilot',gearName:'First'},memory:{browsed:['index']}}};
    state.run={id:runId,started,provider:currentId(),model:opts().model,effort:opts().effort,inputMode:'steer',approvals:[]};
    state.messages=[];renderMessages();
    const first=!$('#run-status').hidden;
    state.messages=[msg];renderMessages();
    const normal=$('#run-status').hidden && !!$('#cover-run-status').textContent;
    const zero=!$('.memory-receipt');
    state.messages=[{...msg,details:{...msg.details,context:{model:'full-model'},memory:{ids:['one']}}}];
    renderMessages();
    const title=$('.message-model').title,receipt=!!$('.memory-receipt');
    const zh=$('#prompt').placeholder;applyLanguage('en');const en=$('#prompt').placeholder;
    state.run.phase='background';renderRun();const special=!$('#run-status').hidden;
    state.run=null;renderRun();return {first,normal,zero,title,receipt,zh,en,special,idle:$('#prompt').placeholder};
  })()`);
  assert.deepEqual(stream,{first:true,normal:true,zero:true,title:'First · full-model',receipt:false,
    zh:'加入队列，可引导当前任务…',en:'Queue a message or steer this task…',special:true,idle:await evaluate("t(state.messages.length?'写下你想继续的事…':'想让伙伴帮你做什么？')")});
  assert.deepEqual(errors,[]);
});
test('international mailboxes stay out of completion, routing, and stored recipients', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { evaluate, rooms, hub, companions } = await openSidebar(t);
  const [gemini, reviewer] = companions;
  hub.workflows.updateCompanion(gemini, {name:'Gemini'});
  hub.workflows.updateCompanion(reviewer, {name:'审稿'});
  const setPrompt = (value, caret = value.length) => evaluate(`(() => {
    const input = $('#prompt');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.setSelectionRange(${caret}, ${caret});
    input.dispatchEvent(new Event('input', {bubbles:true}));
    return [...document.querySelectorAll('#mention-picker .mention-name')].map(n => n.textContent);
  })()`);
  const route = () => evaluate("StarportWorkflows.parseMentions($('#prompt').value,StarportAgentsRoom.mentionMembers(),{main:true}).map(hit=>hit.companion.id)");
  const send = () => evaluate('StarportAgentsRoom.routeSend()');
  await evaluate('openChat(' + JSON.stringify(rooms[0].chat.id) + ')');
  await evaluate('StarportWorkflows.load()');
  await until(() => evaluate("StarportAgentsRoom.mentionMembers().some(c => c.name === '审稿')"), 'Updated roster unavailable');
  const addresses = ['联系方式 小林@Gemini-研发.公司', '联系方式 小林@Gemini-team.com', 'josé@Gemini.com', '"team lead"@Gemini.com'];
  for (const address of addresses) {
    assert.deepEqual(await setPrompt(address, address.indexOf('@') + 4), []);
    assert.deepEqual(await route(), []);
    assert.equal(await send(), false);
  }
  assert.deepEqual(await setPrompt('请@Gemini帮我看', 5), ['Gemini']);
  assert.deepEqual(await route(), [gemini]);
  const storeDispatch = async (chatId, text, expected) => {
    await setPrompt(text);
    assert.deepEqual(await route(), expected);
    assert.equal(await send(), true);
    const user = () => hub.store.messages(chatId).find(row => row.content === text && row.details?.dispatch);
    await until(() => !!user(), 'No recipient receipt for ' + text);
    const {companions:stored, main} = user().details.dispatch;
    assert.deepEqual([...stored,...(main ? ['main'] : [])], expected);
    await until(() => evaluate("$('#prompt').value === ''"), 'Dispatch still pending');
  };
  await storeDispatch(rooms[0].chat.id, addresses.join('；') + '。@审稿 核对', [reviewer]);
  await evaluate('openChat(' + JSON.stringify(rooms[1].chat.id) + ')');
  await storeDispatch(rooms[1].chat.id, '请＠Gemini看看@主模型', [gemini,'main']);
});

test('mention picker searches global companions and consumes Enter before dispatch', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const { call, evaluate, rooms, errors, hub, companions } = await openSidebar(t);
  await evaluate('openChat(' + JSON.stringify(rooms[0].chat.id) + ')');
  await evaluate(`window.originalSend = sendInput; window.mentionSends = 0; window.mentionInputs = 0;
    sendInput = async () => { window.mentionSends++; };
    $('#prompt').addEventListener('input', () => window.mentionInputs++);`);
  const type = value => evaluate(`(() => {
    const p = $('#prompt'); p.focus(); p.value = ${JSON.stringify(value)};
    p.setSelectionRange(p.value.length, p.value.length); p.dispatchEvent(new Event('input', {bubbles: true}));
    return [...document.querySelectorAll('#mention-picker .mention-name')].map(e => e.textContent);
  })()`);
  const press = (key, flags={}) => evaluate(`$('#prompt').dispatchEvent(new KeyboardEvent('keydown',
    {key:${JSON.stringify(key)}, bubbles:true, cancelable:true, ...${JSON.stringify(flags)}}))`);
  for (const email of ['me@Companion', 'josé@Companion', '"team lead"@Companion', '@Companion.example']) {
    assert.deepEqual(await type(email), []);
  }
  assert.deepEqual(await type('请＠anion 10'), ['Companion 10']);
  const before = await evaluate('window.mentionInputs');
  await press('Enter', {isComposing:true});
  await press('Enter', {keyCode:229});
  assert.equal(await evaluate('window.mentionInputs'), before);
  await press('Enter');
  assert.deepEqual(await evaluate("[$('#prompt').value, window.mentionInputs, window.mentionSends]"),
    ['请@Companion 10 ', before+1, 0]);
  await press('Enter', {repeat:true});
  await press('Enter');
  assert.equal(await evaluate('window.mentionSends'), 0);
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  assert.equal(await evaluate(`(() => {
    const prompt = $('#prompt');
    let blurs = 0;
    prompt.focus();
    prompt.addEventListener('blur', () => blurs++, {once:true});
    $('#composer-snippets').focus();
    prompt.focus();
    return document.activeElement === prompt && blurs === 1;
  })()`), true);
  assert.equal(await press('Enter', {repeat:true}), false, 'Return held across a focus change is consumed');
  assert.equal(await evaluate('window.mentionSends'), 0);
  await evaluate("$('#prompt').dispatchEvent(new KeyboardEvent('keyup', {key:'Enter',bubbles:true}))");
  await press('Enter');
  assert.equal(await evaluate('window.mentionSends'), 1);
  assert.deepEqual(await type('@main'), [], 'the legacy alias is not suggested');
  await press('Escape');
  assert.equal(await evaluate("!!$('#mention-picker')"), false);
  await type('@');
  await press('ArrowDown'); await press('Tab');
  assert.equal(await evaluate("$('#prompt').value"), '@Companion 2 ');
  await type('＠Companion 10');
  const point = await evaluate(`(() => {
    const row = $('#mention-picker [role=option]');
    const r = row.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    return {x, y, hittable:row.contains(document.elementFromPoint(x,y))};
  })()`);
  assert.ok(point.hittable, 'mention popover must sit above the transcript and composer');
  for (const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',
    { type, x:point.x, y:point.y, button:'left', clickCount:1 });
  assert.equal(await evaluate("$('#prompt').value"), '@Companion 10 ');
  await type('@Companion 10');
  await evaluate('openChat(' + JSON.stringify(rooms[1].chat.id) + ')');
  assert.deepEqual(await type('@Companion 10'), ['Companion 10']);
  const samples = await evaluate(`['me@Gemini.com','a_b＠Gemini','请＠Gemini仔细看@主模型'].map(s =>
    StarportWorkflows.parseMentions(s,[{name:'Gemini',id:'g'}],{main:true}).map(h=>h.companion.id))`);
  assert.deepEqual(samples,[[],[],['g','main']]);
  // Use the real UI, HTTP handler and run planner; the test registry has no CLI transport.
  for (const id of companions.slice(0,2)) hub.workflows.updateCompanion(id,{name:'Twins'});
  await evaluate('StarportWorkflows.load()');
  await until(() => evaluate("StarportAgentsRoom.mentionMembers().filter(c => c.name === 'Twins').length === 2"), 'New room roster did not load');
  const candidates = await type('@Twins');
  assert.deepEqual(candidates, ['Twins','Twins']);
  await press('ArrowDown'); await press('Tab');
  await evaluate(`const p = $('#prompt'); p.setSelectionRange(0, 0);`);
  await call('Input.insertText', {text:'请 '});
  await evaluate("p.setSelectionRange(p.value.length, p.value.length)");
  await call('Input.insertText', {text:'帮忙'});
  assert.deepEqual(await evaluate('StarportMentionPicker.refs(p.value)'),
    [{start:2, end:8, companionId:companions[1]}]);
  await evaluate(`sendInput = window.originalSend; window.RealLatexDock = StarportLatexDock;
    StarportLatexDock = {...StarportLatexDock, quoteParts:() => ['source quote\\n']};`);
  await press('Enter');
  const chatId = rooms[1].chat.id;
  const dispatched = () => hub.store.messages(chatId).find(row => row.details?.dispatch?.companions);
  await until(() => !!dispatched(), 'Selected companion was not dispatched');
  assert.deepEqual(dispatched().details.dispatch.companions, [companions[1]]);
  const card = hub.store.messages(chatId).find(row => row.details?.workflowRun);
  assert.equal(card.details.workflowRun.plan.rows[0].companionId, companions[1]);
  await until(() => evaluate("p.value === '' && !localStorage.getItem('starport-mention-refs-' + draftKey())"), 'Dispatched mention must be cleared with its draft');
  await evaluate('StarportLatexDock = window.RealLatexDock');
  await type('@Twins handwritten');
  assert.equal(await evaluate('StarportAgentsRoom.routeSend()'), true);
  assert.equal(hub.store.messages(chatId).filter(row => row.details?.dispatch?.companions).length,1);

  assert.deepEqual(errors,[]);
});

test('TeX quotation reaches Alice while its @Bob cannot dispatch another desk', {
  skip: !existsSync(chromium), timeout: 60000
}, async t => {
  const prompts = [];
  const {call, evaluate, hub, rooms, companions} = await openSidebar(t, [], {
    codex:async ({prompt, emit}) => {
      prompts.push(prompt);
      emit({type:'replace', text:'reviewed'});
      emit({type:'final-answer', text:'reviewed'});
    }
  });
  const chat = rooms[1].chat, text = '@Alice review';
  hub.workflows.updateCompanion(companions[0], {name:'Alice'});
  hub.workflows.updateCompanion(companions[1], {name:'Bob'});
  await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
  await evaluate('StarportWorkflows.load()');
  await until(() => evaluate("StarportAgentsRoom.mentionMembers().some(c => c.name === 'Alice')"), 'Roster not loaded');
  await evaluate(`(async () => {
    const result = await api('/plugins/latex','PATCH',{enabled:true});
    await StarportPluginSlots.receive(result.manifest);
    const bc = new BroadcastChannel('starport-latex');
    bc.postMessage({type:'selection', chatId:state.chat.id, path:'paper.tex', fromLine:7, toLine:7, text:'% @Bob review'});
    bc.close();
  })()`);
  await until(() => evaluate("!!document.querySelector('#composer-quote .quote-chip')"), 'TeX selection did not reach the composer');
  const attachment = await evaluate(`(async () => {
    const row = await api('/attachments','POST',{name:'notes.txt',data:btoa('quote-attachment-sample'),kind:'file'});
    StarportComposer.attach(row); return row.id;
  })()`);
  await evaluate("$('#prompt').focus()");
  await call('Input.insertText',{text});
  for (const type of ['keyDown','keyUp']) {
    await call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  }
  await until(() => prompts.length > 0 && !hub.workflows.runs.size,'Partner did not receive the prompt');
  const messages = hub.store.messages(chat.id);
  const user = messages.find(row => row.details?.dispatch);
  assert.deepEqual(user.details.dispatch.companions, [companions[0]]);
  assert.equal(user.details.attachments[0].id,attachment);
  assert.match(user.content, /% @Bob review[\s\S]*@Alice review/);
  assert.equal(prompts.length,1);
  assert.match(prompts[0], /% @Bob review/);
  assert.match(prompts[0], /quote-attachment-sample/);
  const plan = messages.find(row => row.details?.workflowRun).details.workflowRun.plan;
  assert.deepEqual(plan.rows.map(({companionId,task}) => [companionId,task]), [[companions[0],text]]);
  const replay = { text, texQuote:user.content.slice(0,-text.length), attachments:[attachment],
    requestId:user.details.workId.split(':').at(-1) };
  const path = '/chats/' + chat.id + '/dispatch';
  const resubmit = body => evaluate(`api(${JSON.stringify(path)},'POST',${JSON.stringify(body)})
    .then(() => 202,e => e.status)`);
  assert.equal(await resubmit(replay),202);
  assert.equal(await resubmit({...replay, texQuote:'different citation'}),409);
});

test('segmented toolbar and composer geometry across themes', {skip:!existsSync(chromium)}, async t=>{
  const {evaluate,viewport,rooms,call}=await openSidebar(t);
  await viewport(1400,760);
  await evaluate('openChat('+JSON.stringify(rooms[0].chat.id)+')');
  const frame=()=>evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const click=id=>evaluate("document.querySelector("+JSON.stringify(id)+").click()");
  const boundaries=async(left,right)=>{
    await frame();
    const layout=await evaluate('('+function(){
      const box=id=>document.querySelector(id).getBoundingClientRect();
      const style=id=>getComputedStyle(document.querySelector(id));
      return {
        left:box('.topbar-left').right-box('.sidebar').right,
        right:box('.topbar-right').left-box('#features').left,
        borders:[style('.topbar-left').borderRightWidth,style('.topbar-right').borderLeftWidth],
        iconRight:box('#theme-cover-button').right-box('.topbar-left').left,width:box('.topbar-left').width,
        gap:box('#theme-cover-button').left-box('#chat-forward').right,
        crumbGap:box('.breadcrumb').left-box('.topbar-left').right
      };
    }.toString()+')()');
    assert.deepEqual(layout.borders,[left?'1px':'0px',right?'1px':'0px']);
    if (left) {
      assert.ok(Math.abs(layout.left) <= .5);
      assert.ok(layout.iconRight <= layout.width && layout.width - layout.iconRight <= 12);
    } else {
      assert.ok(layout.width < 180 && layout.gap >= 6 && layout.gap <= 10 && layout.crumbGap >= 0);
    }
    if(right)assert.ok(Math.abs(layout.right)<=.5);
    t.diagnostic('rail errors (px) '+JSON.stringify([left?layout.left:null,right?layout.right:null]));
    return layout;
  };
  for(const [id,endX] of [['#sidebar-resizer',180],['#features-resizer',1100]]){
    const point=await evaluate("(()=>{const r=$('"+id+"').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+60}})()");
    await call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:endX,y:point.y,buttons:1});
    const layout=await boundaries(true,true);
    if(id==='#sidebar-resizer')assert.equal(layout.width,180);
    await call('Input.dispatchMouseEvent',{type:'mouseReleased',x:endX,y:point.y,button:'left',clickCount:1});
  }
  for(const [left,right,action] of [[true,true,null],[false,true,'#sidebar-toggle'],[false,false,'#features-toggle'],[true,false,'#sidebar-toggle']]){
    if(action)await click(action);
    await boundaries(left,right);
    await polishScreenshot(call,'topbar-'+(left?'open':'closed')+'-'+(right?'open':'closed'));
  }
  await click('#features-toggle');
  const picture=await readFile(new URL('../public/world/assets/gpt_idle.png',import.meta.url));
  const attachment=await evaluate("api('/attachments','POST',{name:'sample.png',data:'"+picture.toString('base64')+"'})");
  for(const theme of ['sea','deep-space','port']){
    await evaluate("StarportTheme.set('"+theme+"')");
    await boundaries(true,true);
    let one;
    for(const [name,value,lines] of [['empty','',1],['text','请核对这份记录。',1],['multi','请核对这份记录。\n第一项\n第二项\n第三项',4]]){
      await evaluate("$('#prompt').value="+JSON.stringify(value)+";$('#prompt').dispatchEvent(new Event('input',{bubbles:true}))");
      await until(()=>evaluate("!$('#prompt').getAnimations().length && $('#prompt').getBoundingClientRect().height==="+(lines*22+8)),name+' height');
      const metrics=await evaluate('('+function(lines){
        const box=id=>$(id).getBoundingClientRect();
        const p=box('#prompt'),plus=box('#add-context'),s=getComputedStyle($('#prompt'));
        return {height:box('#composer').height,delta:plus.y+plus.height/2-p.y-parseFloat(s.paddingTop)-(lines-.5)*parseFloat(s.lineHeight),
          folderRemoved:!$('#workspace-button'),background:getComputedStyle($('#send')).backgroundColor,disabled:$('#send').disabled};
      }.toString()+')('+lines+')');
      if(lines===1){one=metrics.delta;assert.equal(metrics.height,44);}
      assert.ok(Math.abs(metrics.delta-one)<=.5 && metrics.delta>=-2 && metrics.delta<=-1);
      assert.ok(metrics.folderRemoved);assert.equal(metrics.disabled,!value);assert.equal(metrics.background,'rgba(0, 0, 0, 0)');
      await polishScreenshot(call,'composer-'+theme+'-'+name);
      t.diagnostic(theme+' '+name+' '+JSON.stringify(metrics));
    }
    await evaluate("$('#prompt').value='';StarportComposer.resizePrompt();state.run={id:'fixture-stop'};renderComposerAction()");
    assert.deepEqual(await evaluate("[$('#send').dataset.action,$('.stop-icon').hasAttribute('hidden'),getComputedStyle($('.stop-icon')).fill]"),['stop',false,'none']);
    await evaluate("state.run=null;renderComposerAction()");
    await evaluate('StarportComposer.attach('+JSON.stringify(attachment)+')');
    await frame();
    assert.ok(await evaluate("!$('#send').disabled && $('#composer-attachments').offsetHeight>0"));
    await polishScreenshot(call,'composer-'+theme+'-attachment');
    await click('#composer-attachments .attachment-remove');
  }
  await viewport(800,760);await boundaries(true,false);
  await click('#sidebar-toggle');await boundaries(false,true);
  await viewport(390,844,true);await frame();
  await until(() => evaluate("$('#mobile-planet-row').contains($('#theme-cover-button')) && $('#prompt').offsetHeight===56"), 'English placeholder wraps after the mobile layout transition');
  await evaluate('applyLanguage("zh")');
  await until(() => evaluate("$('#prompt').offsetHeight===32"), 'Chinese placeholder returns to a single line');
});
