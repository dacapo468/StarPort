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


test('sidebar navigation, search and project view in isolated Edge', {
  skip: !existsSync(edge), timeout: 60000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-sidebar-top-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'),
    registry: { list: async () => [{ ...PROVIDERS.codex, installed: true }],
      resolve: () => null, probe: async () => ({ loggedIn: true }), record() {} } });
  t.after(() => hub.close());
  const project = hub.store.workbench.create({ name: 'Research atlas' });
  const older = hub.store.newChat({ project_bound: 1, world_visible: 0, project_id: project.id, workspace: dir, title: 'Field notes' });
  hub.store.message(older.id, 'user', null, 'Some field notes');
  const chat = hub.store.newChat({ project_bound: 1, world_visible: 0, project_id: project.id, workspace: dir, title: 'Spectral notes' });
  const desk = hub.store.newChat({ project_bound: 1, world_visible: 0, project_id: project.id, title: 'Hidden desk', options: { desk: { parentChatId: chat.id } } });
  hub.store.message(desk.id, 'user', null, 'zirconium hidden');
  hub.store.message(chat.id, 'user', null, 'A long observation from the telescope. '.repeat(8) +
    'The zirconium line is visible from the north observatory.');
  hub.store.message(chat.id, 'assistant', 'codex', 'Observation recorded.');
  const { evaluate, call, errors } = await browser(t, join(dir, 'browser'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await until(() => evaluate(`!!document.querySelector('[data-chat-id="${chat.id}"] .chat-text')`), 'Workbench did not load');
  const screenshotDir = join(tmpdir(), 'starport-sidebar-top-verify');
  await mkdir(screenshotDir, { recursive: true });
  const screenshot = async name => {
    await evaluate('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))');
    const shot = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(screenshotDir, name + '.png'), Buffer.from(shot.data, 'base64'));
  };
  const point = selector => evaluate(`(() => { const box = $(${JSON.stringify(selector)}).getBoundingClientRect(); return {x: box.x + box.width/2, y: box.y + box.height/2}; })()`);
  const move = (x, y) => call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const hover = async selector => { const { x, y } = await point(selector); await move(x, y); };
  const click = async selector => {
    const { x, y } = selector ? await point(selector) : { x: 5, y: 5 };
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };
  const virtualKeys = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, k: 75 };
  const key = async (key, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', { type, key, modifiers, windowsVirtualKeyCode: virtualKeys[key] });
    }
  };
  const searchOpen = () => evaluate("$('#workbench-search-dialog').open");
  const setQuery = async value => {
    await evaluate("$('#workbench-search-input').focus(); $('#workbench-search-input').select()");
    if (value) await call('Input.insertText', { text: value });
    else await evaluate("$('#workbench-search-input').value = ''; $('#workbench-search-input').dispatchEvent(new Event('input'))");
  };
  const addOpacity = () => evaluate("getComputedStyle($('#add-group')).opacity");
  const visibleProjects = () => evaluate("!$('#projects-view').hidden");
  const selectProject = () => click('#sidebar-projects-btn');
  const closeModal = async () => {
    await key('Escape');
    await until(() => evaluate("!document.querySelector('dialog[open]')"), 'Dialog did not close');
  };
  const activeCategory = () => evaluate("$('.workbench-search-tabs [aria-pressed=true]').dataset.category");
  const language = await evaluate("document.documentElement.lang");
  assert.ok(['en', 'zh-CN', 'zh'].includes(language));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.sidebar-nav-link')].map(button => button.id)"),
    ['new-chat', 'sidebar-search-btn', 'sidebar-projects-btn', 'sidebar-plugins-btn', 'sidebar-workshop-btn']);
  for (const width of [248, 180, 520]) {
    const positions = await evaluate(`$('.app-shell').style.setProperty('--sidebar-width', '${width}px');
      [...document.querySelectorAll('.sidebar-nav-link svg, #groups .group-name, #groups .chat-text')].map(node => node.getBoundingClientRect().left)`);
    assert.ok(Math.max(...positions) - Math.min(...positions) <= 1, 'Navigation alignments: ' + positions);
    assert.equal(await evaluate("$('#sidebar').offsetWidth"), width);
    const edge = await evaluate("Math.abs($('#add-group').getBoundingClientRect().right - $('.group-actions').getBoundingClientRect().right)");
    assert.ok(edge <= 1, 'Action edge delta: ' + edge);
  }
  await evaluate("$('.app-shell').style.setProperty('--sidebar-width','248px'); state.chats.find(c => c.id === '" + chat.id + "').unread = true; renderGroups()");
  await move(700, 50);
  assert.equal(await addOpacity(), '0');
  await hover('#sidebar-projects-btn');
  assert.equal(await addOpacity(), '1');
  const projectCount = () => evaluate('state.projects.length');
  const previousCount = await projectCount();
  // The row must be editable even if the refresh broadcast's state fetch takes longer.
  await evaluate(`(() => {
    const original = api;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    api = async (path, ...args) => {
      if (path === '/state?surface=workbench') await gate;
      return original(path, ...args);
    };
    globalThis.releaseProjectListRefresh = () => { api = original; release(); };
  })()`);
  await click('#add-group');
  const newProjectEditor = () => evaluate("document.activeElement.matches('.group-heading .sidebar-name-input')");
  try {
    await until(newProjectEditor, 'Created project name is not ready to edit with the state fetch delayed');
  } finally {
    await evaluate('releaseProjectListRefresh()');
  }
  assert.equal(await projectCount(), previousCount + 1);
  assert.equal(await evaluate('document.activeElement.value'), language === 'en' ? 'New project' : '新建项目');
  assert.equal(await evaluate("!!$('dialog[open]')"), false);
  assert.equal(await visibleProjects(), false);
  await call('Input.insertText', { text: 'Draft project' });
  await key('Enter');
  await until(() => evaluate("state.projects.some(project => project.name === 'Draft project') && !$('.sidebar-name-input')"), 'Inline project name was not saved');
  await selectProject();
  await move(700, 50);
  assert.equal(await addOpacity(), '0');
  assert.equal(await visibleProjects(), true);
  await evaluate("$('#sidebar-projects-btn').focus()");
  await key('Tab');
  assert.equal(await evaluate("document.activeElement.id"), 'add-group');
  assert.equal(await addOpacity(), '1');
  assert.equal(await evaluate("$('.projects-intro').hidden"), true);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.project-item-name')].map(node => node.textContent).sort()"),
    ['Draft project', 'Research atlas']);
  await evaluate("[...document.querySelectorAll('.project-item-name')].find(node => node.textContent === 'Research atlas').closest('button').click()");
  assert.equal(await evaluate("$('#projects-view-heading').textContent"), 'Research atlas');
  assert.equal(await evaluate("document.querySelectorAll('.project-actions button').length"), 4);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.project-item-name')].map(node => node.textContent).sort()"),
    ['Field notes', 'Spectral notes']);
  await click('.project-back');
  assert.equal(await projectCount(), previousCount + 1);

  await click('#sidebar-search-btn');
  assert.equal(await searchOpen(), true);
  assert.equal(await evaluate("document.activeElement.id"), 'workbench-search-input');
  assert.equal(await evaluate("$('.workbench-search-title').textContent"), 'Spectral notes · Research atlas');
  assert.ok(await evaluate("!!$('.workbench-search-row .search-unread')"));
  assert.equal(await evaluate("$('#workbench-search-results').textContent.includes('Hidden desk')"), false);
  await key('ArrowRight');
  assert.equal(await activeCategory(), 'chat');
  assert.equal(await evaluate("$('[data-category=chat]').textContent"), language === 'en' ? 'Chats' : '对话');
  await click('[data-category=message]');
  assert.equal(await activeCategory(), 'message');
  assert.ok(await evaluate("!!$('.workbench-search-empty')"));
  await setQuery('zirconium');
  await until(() => evaluate("$('.workbench-search-snippet mark')?.textContent === 'zirconium'"), 'Full-text match not highlighted');
  assert.ok(await evaluate("$('.workbench-search-snippet').firstChild.textContent.length <= 33"));
  assert.equal(await evaluate("document.querySelectorAll('.workbench-search-row').length"), 1);
  await key('ArrowRight');
  assert.equal(await activeCategory(), 'message');
  await key('ArrowRight', 1);
  assert.equal(await activeCategory(), 'project');
  await key('ArrowLeft', 1);
  await key('Enter');
  await until(() => evaluate("!!$('.history-highlight')"), 'Citation did not highlight the message');
  assert.equal(await visibleProjects(), false);
  assert.equal(await searchOpen(), false);

  await selectProject();
  await evaluate("$('.history-highlight').classList.remove('history-highlight')");
  await key('k', 2);
  await click('[data-category=message]');
  await setQuery('zirconium');
  await until(() => evaluate("!!$('.workbench-search-snippet mark')"), 'Same chat message was not found');
  await key('Enter');
  await until(() => evaluate("!$('#conversation').hidden && !!$('.history-highlight')"), 'Same chat citation did not restore the conversation');

  await selectProject();
  assert.ok(await evaluate("$('#conversation').hidden && $('#welcome').hidden && $('.composer-region').hidden && getComputedStyle($('#features')).display === 'none'"));
  assert.ok(await evaluate("$('#export-chat').hidden && !$('#chat-settings') && $('#features-toggle').hidden && $('.breadcrumb .slash').hidden && $('#chat-title').hidden"));
  assert.equal(await evaluate("$('#sidebar-projects-btn').getAttribute('aria-current')"), 'page');
  assert.equal(await evaluate("!!$('#groups .chat-row.active')"), false);
  await click('#chat-back');
  assert.equal(await visibleProjects(), false);
  assert.equal(await evaluate("$('#groups .chat-row.active').dataset.chatId"), chat.id);
  await selectProject();
  await click('[data-chat-id="' + chat.id + '"] .chat-link');
  await until(() => visibleProjects().then(open => !open), 'Current chat click did not leave projects');
  await selectProject();
  await click('#new-chat');
  assert.equal(await visibleProjects(), false);
  assert.equal(await evaluate('state.chat'), null);

  await key('k', 2);
  assert.equal(await searchOpen(), true);
  await key('ArrowDown');
  assert.equal(await evaluate("$('[aria-selected=true] .workbench-search-title').textContent"), 'Field notes · Research atlas');
  await key('ArrowUp');
  await key('Enter', 1);
  assert.ok(await evaluate("!$('#workbench-search-menu').hidden && $('#workbench-search-menu').closest('dialog').open"));
  await key('Escape');
  assert.equal(await searchOpen(), true);
  assert.ok(await evaluate("$('#workbench-search-menu').hidden"));
  await click('[aria-selected=true] .workbench-search-more');
  assert.ok(await evaluate("!$('#workbench-search-menu').hidden"));
  const rename = '#workbench-search-menu button:nth-child(2)';
  assert.ok(await evaluate(`(() => { const node = $('${rename}'), r = node.getBoundingClientRect(); return document.elementFromPoint(r.x + 4, r.y + 4) === node })()`));
  await click(rename);
  assert.equal(await searchOpen(), false);
  assert.ok(await evaluate("$('#chat-action-dialog').open"));
  await closeModal();
  await click('#sidebar-search-btn');
  await setQuery('Spectral');
  assert.ok(await evaluate("$('.workbench-search-title').textContent.startsWith('Spectral notes')"));
  assert.equal(await evaluate("$('.workbench-search-label').textContent"), language === 'en' ? 'Chats' : '对话');
  await evaluate(`window.searchRequests = [];
    window.originalSearchApi = api;
    api = (path, method, payload) => {
      if (path !== '/context/history/search') return originalSearchApi(path, method, payload);
      searchRequests.push(payload);
      if (payload.query === 'slow history') return new Promise(resolve => { window.finishSearch = resolve; });
      return Promise.reject(Error('Disconnected'));
    };`);
  await setQuery('slow history');
  await until(() => evaluate('!!window.finishSearch'), 'Delayed history request was not issued');
  await setQuery('!!');
  await delay(220);
  assert.equal(await evaluate('searchRequests.length'), 1);
  await setQuery('Spectral');
  await until(() => evaluate('searchRequests.length === 2'), 'Current history request was not issued');
  assert.deepEqual(await evaluate('searchRequests[1]'), { query: 'Spectral', all: true, workbenchOnly: true, limit: 12 });
  await evaluate("finishSearch({ items: [{ id:'obsolete', title:'Obsolete result', snippet:'slow history' }] })");
  assert.equal(await evaluate("$('#workbench-search-results').textContent.includes('Obsolete result')"), false);
  assert.ok(await evaluate("$('.workbench-search-title').textContent.startsWith('Spectral notes') && $('#toast').hidden"));
  await evaluate('api = originalSearchApi');
  await setQuery('Research atlas');
  await click('[data-category=project]');
  await key('Enter');
  assert.ok(await evaluate("document.activeElement.matches('.group-toggle')"));
  await click('#sidebar-search-btn');
  await click();
  assert.equal(await searchOpen(), false);
  assert.equal(await evaluate("document.activeElement.id"), 'sidebar-search-btn');

  await click('#sidebar-plugins-btn');
  await until(() => evaluate("$('#settings-dialog').open && !!$('#settings-dialog [data-panel=plugins]:not([hidden]), #settings-dialog [data-settings-panel=plugins]:not([hidden]), #settings-dialog [data-settings-tab=plugins][aria-selected=true]')"), 'Plugins settings tab did not open');
  await key('k', 2);
  assert.equal(await searchOpen(), false);
  await closeModal();

  for (const theme of ['sea', 'port', 'deep-space']) {
    await evaluate(`StarportTheme.set('${theme}'); document.activeElement.blur()`);
    await move(700, 50);
    await screenshot(theme + '-sidebar');
    await hover('#sidebar-projects-btn');
    await screenshot(theme + '-project-hover');
    await click('#sidebar-search-btn');
    await screenshot(theme + '-search');
    await closeModal();
    await selectProject();
    assert.equal(await evaluate("getComputedStyle($('#sidebar')).paddingTop"), '8px');
    await until(() => evaluate("Number(getComputedStyle($('#main'), '::before').opacity) <= .08"), 'Project background did not dim');
    await move(700, 50);
    assert.equal(await addOpacity(), '0');
    await screenshot(theme + '-projects');
    await click('#new-chat');
  }

  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 820, deviceScaleFactor: 1, mobile: true });
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await evaluate("StarportTheme.set('sea'); applyLanguage('zh')");
  await click('#sidebar-toggle');
  await until(() => evaluate("$('#sidebar').classList.contains('open') && $('#sidebar').getBoundingClientRect().left === 0"), 'Mobile drawer did not open');
  assert.ok(await evaluate("$('#sidebar-search-btn').offsetHeight >= 40"));
  assert.equal(await addOpacity(), '1');
  await screenshot('mobile-drawer');
  await click('#sidebar-search-btn');
  assert.equal(await searchOpen(), true);
  assert.equal(await evaluate("$('#workbench-search-input').placeholder"), '搜索');
  assert.ok(await evaluate("$('#workbench-search-dialog').getBoundingClientRect().width < innerWidth"));
  await screenshot('mobile-search');
  await closeModal();
  await selectProject();
  assert.equal(await visibleProjects(), true);
  assert.ok(await evaluate("!$('#sidebar').classList.contains('open')"));
  assert.equal(await evaluate("getComputedStyle($('#features')).display"), 'none');
  assert.ok(await evaluate("$('#group-label').getClientRects().length && $('#group-label').textContent === '项目'"));
  await until(() => evaluate("Number(getComputedStyle($('#main'), '::before').opacity) <= .08"), 'Mobile project background did not dim');
  await screenshot('mobile-projects');
  assert.deepEqual(errors, []);
});

