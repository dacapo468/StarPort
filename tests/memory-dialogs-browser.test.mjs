import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';
import { MemorySync } from '../src/memory-sync.mjs';
import { fixtureHistoryConnect } from './fixtures/history.mjs';

const edge = process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const screenshots = process.env.STARPORT_MEMORY_SCREENSHOTS;
const browserOptions = { skip: !existsSync(edge) && 'Edge required', timeout: 65000 };

async function until(check, message) {
  for (let end = Date.now() + 8000; Date.now() < end;) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  assert.fail(message);
}

async function openWorkbench(t,{projectName='Dialog fixture', historyConnect, implementations}={}) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-memory-dialogs-'));
  const hub = createHub({
    dataDir: join(dir, 'data'), port: 0, mobilePort: 0, historyConnect, implementations,
    registry: { list: async () => [{ ...PROVIDERS.codex, installed: true }],
      resolve: () => historyConnect ? {command: process.execPath, prefixArgs: []} : null,
      probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {} }
  });
  let child, exited, socket;
  t.after(async () => {
    socket?.close();
    if (child?.exitCode === null) child.kill();
    await exited;
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const project = hub.store.workbench.create({name:projectName,workspace:dir});
  const chat = hub.store.newChat({ provider: 'codex', workspace: dir, project_id:project.id, project_bound:1, world_visible:0 });
  const source = hub.store.newChat({ provider: 'codex', workspace: dir, project_id:project.id, project_bound:1, world_visible:0 });
  hub.store.message(source.id, 'user', null, 'neutron dialog history');
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const profile = join(dir, 'browser');
  child = spawn(edge, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run',
    '--disable-background-networking', '--disable-gpu', '--no-sandbox',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  exited = once(child, 'exit');
  const port = await until(async () => {
    try { return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
    catch { return null; }
  }, 'Edge did not start');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  const pending = new Map(), contexts = new Map();
  let sequence = 0;
  socket.onmessage = event => {
    const response = JSON.parse(event.data);
    const context = response.method === 'Runtime.executionContextCreated' && response.params.context;
    if (context?.auxData?.isDefault) contexts.set(context.auxData.frameId, context.id);
    pending.get(response.id)?.(response);
  };
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(Error('DevTools timeout: ' + method));
      }, 5000);
      pending.set(id, ({ result, error }) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (error) reject(Error(error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression, contextId) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', {
      expression, contextId, returnByValue: true, awaitPromise: true
    });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  const viewport = (width, height) =>
    call('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 1 });
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const wait = (expression, message = expression) => until(() => evaluate(expression), message);
  async function screenshot(name, clip) {
    if (!screenshots) return;
    const { data } = await call('Page.captureScreenshot', { format: 'png', clip });
    await writeFile(join(screenshots, name + '.png'), Buffer.from(data, 'base64'));
  }
  async function escape() {
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
  await call('Runtime.enable');
  await viewport(1280, 720);
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await call('Page.navigate', { url: origin });
  await wait('document.readyState === "complete" && state.chats.length', 'Workbench did not load');
  await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
  await evaluate("applyLanguage('zh')");
  async function tap(selector){
    const point=await evaluate(`(() => {
      const node=document.querySelector(${JSON.stringify(selector)});
      node.scrollIntoView({block:'center'});const rect=node.getBoundingClientRect();
      const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      return {x,y,visible:node.contains(document.elementFromPoint(x,y))};
    })()`);
    assert.ok(point.visible,selector+' is not clickable');
    for(const type of ['mousePressed','mouseReleased'])await call('Input.dispatchMouseEvent',{type,x:point.x,y:point.y,button:'left',clickCount:1});
  }
  return { call, contexts, evaluate, click, tap, wait, viewport, screenshot, escape, hub, project, chat, source, dir };
}

test('opt-in extraction on import and a second scan use the same checkpoint', browserOptions, async t => {
  const evidence = '本项目采样结果统一用秒记录';
  const historyConnect = async () => {
    const rpc = await fixtureHistoryConnect()();
    return { ...rpc, async request(method, params) {
      const result = await rpc.request(method, params);
      if (method === 'thread/turns/list' && !params.cursor)
        result.data[0].items[0].content = [{ type: 'text', text: evidence }];
      return result;
    }};
  };
  const prompts = [];
  const implementations = { async codex({ prompt, emit }) {
    prompts.push(prompt);
    const text = JSON.stringify([{ scope:'project', kind:'knowledge', title:'采样单位', content:evidence, evidence }]);
    emit({type:'replace', text});
    emit({type:'final-answer', text});
  }};
  const { evaluate, click, tap, wait, hub, viewport, escape, screenshot } = await openWorkbench(t, {historyConnect, implementations});
  await click('#import-conversations');
  await wait("!!$('.history-row input')");
  assert.equal(await evaluate("$('#history-auto-scan').checked"), false);
  await click('.history-row input');
  await click('#history-auto-scan');
  await wait("!$('.history-memory .scan-settings button').disabled");
  await tap('#history-dialog .dialog-footer .primary-button');
  await wait("$('.scan-progress').innerText.includes('新增候选 1')");
  assert.equal(hub.store.memory.list({view:'candidate'}).total, 1);
  await evaluate("(() => { const review=$('.scan-progress select'); review.selectedIndex=1; review.dispatchEvent(new Event('change')); })()");
  await wait("$('#memory-dialog').open && !!$('#memory-dialog .memory-source blockquote')");
  assert.equal(await evaluate("$('#memory-dialog .memory-source blockquote').textContent"), evidence);
  await escape();
  await wait("!$('#memory-dialog').open");
  await click('#import-conversations');
  await wait("!!$('.history-row input')");
  await new Promise(resolve => setTimeout(resolve, 400));
  // The finished run from the previous visit is not shown again.
  assert.equal(await evaluate("$('#history-dialog .scan-progress').hidden"), true);
  await click('#history-scan-open');
  await wait("!!$('.scan-list input')");
  await wait("!$('#history-scan-dialog .scan-settings button').disabled");
  assert.equal(await evaluate("$('#history-scan-dialog .scan-progress').hidden"), true);
  assert.equal(await evaluate("$('#scan-title').textContent"), '从已导入对话提炼记忆');
  assert.equal(await evaluate("$('#history-scan-start').disabled"), true);
  await click('.scan-filters input');
  await screenshot('history-scan');
  assert.equal(await evaluate("$('.scan-list input').checked"), true);
  await tap('#history-scan-start');
  await wait("$('.scan-progress').innerText.includes('无新内容 1')");
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0], /Second page answer|missing\.png/);
  await escape();
  await wait("!$('#history-scan-dialog')");
  await escape();
  await wait("!$('#history-dialog').open");
  await evaluate("applyLanguage('en')");
  await viewport(390,760);
  await click('#import-conversations');
  await wait("!!$('.history-row input')");
  await click('#history-scan-open');
  await wait("!!$('.scan-list input')");
  await screenshot('history-scan-en');
  assert.equal(await evaluate("$('#history-scan-start').textContent"), 'Extract');
  assert.ok(await evaluate("$('#history-scan-dialog .history-body').scrollWidth <= $('#history-scan-dialog .history-body').clientWidth + 1"));
});

const memory = '#settings-dialog';
const projectMemory = '#memory-dialog';
const context = '#shared-context-dialog';
const sync = '#memory-sync-dialog';
const phone = '#mobile-connect-dialog';
const cross = id => id + ' .dialog-heading button';
const active = id => `$(${JSON.stringify(id)}).open`;
const instructions = "!!$('#context-instructions')";
const setInstructions = value => `(() => {
  const field = $('#context-instructions');
  field.value = ${JSON.stringify(value)};
  field.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

test('memory close, cancel, save, drafts and citation follow the entry path', browserOptions, async t => {
  const { evaluate, click, wait, escape, hub, project, chat, source, dir } = await openWorkbench(t);
  const assertAt = id => wait(`Array.from(document.querySelectorAll('dialog:modal')).at(-1)?.id === ${JSON.stringify(id?.slice(1))}`);
  const showMemory = async () => { await click('#sidebar-more-trigger'); await click('#connections'); await click('#settings-tab-memory'); await assertAt(memory); };
  const checkCross = async id => {
    for (const [lang, label] of [['zh', '关闭'], ['en', 'Close'], ['zh', '关闭']]) {
      await evaluate(`applyLanguage('${lang}')`);
      assert.deepEqual(await evaluate(`(() => {
        const button = $(${JSON.stringify(cross(id))});
        const icon = getComputedStyle(button, '::before').maskImage;
        return [button.textContent, icon.startsWith('url('), button.classList.contains('icon-button'),
          button.getAttribute('aria-label'), button.hasAttribute('data-i18n')];
      })()`), ['', true, true, label, false]);
    }
  };
  const editActions = async () => {
    await wait(instructions);
    assert.deepEqual(await evaluate(
      "Array.from($('.context-content .memory-actions').children, button => button.textContent)"
    ), ['保存要求']);
  };
  const save = () => click('.context-content button[type=submit]');
  const preferences = () => click('#context-preferences');
  await showMemory();
  assert.equal(await evaluate("$('#settings-tab-memory').getAttribute('aria-selected')"),'true');
  await preferences();
  await editActions();
  await checkCross(context);
  await evaluate(setInstructions('Draft survives closing'));
  await click(cross(context));
  await assertAt(memory);
  await preferences();
  await editActions();
  assert.equal(await evaluate("$('#context-instructions').value"), 'Draft survives closing');
  await escape();
  await assertAt(memory);
  await preferences();
  await editActions();
  await save();
  await assertAt(memory);
  assert.equal(hub.store.instructions.get().content, 'Draft survives closing');

  await evaluate(`window.dialogTestApi = api;
    window.delayPreferences = () => {
      api = (...args) => args[0] === '/context/preferences'
        ? new Promise(resolve => { window.finishPreferences = resolve; }) : dialogTestApi(...args);
    };`);
  for (const close of [escape, () => click(cross(context))]) {
    await evaluate('delayPreferences()');
    await preferences();
    await assertAt(context);
    assert.equal(await evaluate(instructions), false);
    await close();
    await assertAt(memory);
    await evaluate("finishPreferences({ content: 'Late response', pending_content: null, revision: 1 }); api = dialogTestApi");
    assert.equal(await evaluate(instructions), false);
  }
  await evaluate(`api = (...args) => args[0] === '/context/preferences'
    ? Promise.reject(Error('Fixture failure')) : dialogTestApi(...args)`);
  for (const close of [() => click(cross(context)), escape]) {
    await preferences();
    await wait("$('.context-content .memory-error')?.textContent === 'Fixture failure'");
    await close();
    await assertAt(memory);
  }
  await evaluate('api = dialogTestApi');

  await click(cross(memory));
  const openRules=async()=>{
    await click('.group-heading[data-group-id="' + project.id + '"] [aria-haspopup=menu]');
    await evaluate("[...$('#chat-actions-menu').querySelectorAll('button')].find(button => button.textContent === t('项目记忆')).click()");
    await click('#project-rules summary');
    await wait("$('#memory-dialog').open && $('#project-rules').open && !$('#project-rules-content').disabled");
  };
  await openRules();
  await checkCross(projectMemory);
  await evaluate("$('#project-rules-content').value='Saved from project memory'; $('#project-rules-content').dispatchEvent(new Event('input'))");
  await escape();
  await openRules();
  assert.equal(await evaluate("$('#project-rules-content').value"),'Saved from project memory');
  await click('#project-rules button[type=submit]');
  await wait("$('#project-rules-preview').textContent==='Saved from project memory'");
  assert.equal(hub.store.instructions.get(project.id).content, 'Saved from project memory');
  await click(cross(projectMemory));
  await showMemory();
  for (const [button, id] of [['#context-history', context], ['#context-sync', sync]]) {
    for (const close of [() => click(cross(id)), escape]) {
      await click(button);
      await assertAt(id);
      await checkCross(id);
      await close();
      await assertAt(memory);
    }
  }
  await click('#context-history');
  await evaluate(`$('#history-scope').value = 'all'; $('#history-query').value = 'neutron';
    $('.history-query').requestSubmit();`);
  await wait("!!$('.history-source-title')");
  await click('.history-source-title');
  await wait(`state.chat.id === ${JSON.stringify(source.id)}`);
  await assertAt(null);
});

test('memory and phone close buttons stay clickable above scrolling content in all themes', browserOptions, async t => {
  const { call, evaluate, click, wait, viewport, screenshot, hub, source, project } = await openWorkbench(t);
  await evaluate(`window.memoryLayoutApi = api;
    api = (...args) => args[0].startsWith('/mobile/config') ? Promise.resolve({
      running: true, devices: [], name: 'Dialog fixture', tailscale: { state: 'running', installed: true },
      publicUrl: 'https://starport.example', urls: ['https://starport.example'],
      funnel: { active: false, phase: 'off' }, apk: { available: true, fileName: 'StarPort-Mobile.apk', sizeBytes: 342444 }
    }) : memoryLayoutApi(...args);`);
  for (let index = 0; index < 24; index++) {
    hub.store.memory.create({ project_id:project.id, kind: 'preference', title: 'Preference ' + index, content: 'Keep the close button in view for preference ' + index },
      { confirmed: true });
    hub.store.message(source.id, 'user', null, 'neutron history result ' + index);
  }

  const phoneCross = '#mobile-connect-close';
  const geometry = (id, button, body) => evaluate(`(() => {
    const dialog = $(${JSON.stringify(id)}), close = $(${JSON.stringify(button)});
    const scroll = $(${JSON.stringify(body)}), rect = close.getBoundingClientRect();
    const frame = dialog.getBoundingClientRect(), bounds = scroll.getBoundingClientRect();
    return {
      x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      visible: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === close,
      right: frame.right - rect.right, top: rect.top - frame.top, outerScroll: dialog.scrollTop,
      scroll: scroll.scrollTop, maxScroll: scroll.scrollHeight - scroll.clientHeight,
      wheelX: Math.round(bounds.left + bounds.width / 2), wheelY: Math.round(bounds.bottom - 30)
    };
  })()`);
  async function fixed(id, body, button = cross(id), wheel = false) {
    await evaluate(`$(${JSON.stringify(body)}).scrollTop = 0`);
    const before = await geometry(id, button, body);
    assert.ok(before.maxScroll > 0 && before.visible, JSON.stringify({ id, before }));
    if (wheel) {
      await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: before.wheelX, y: before.wheelY,
        deltaX: 0, deltaY: 2000, modifiers: 0 });
      await wait(`$(${JSON.stringify(body)}).scrollTop > 0`, id + ' did not respond to the mouse wheel');
    }
    await evaluate(`(() => { const body = $(${JSON.stringify(body)}); body.scrollTop = body.scrollHeight; })()`);
    const after = await geometry(id, button, body);
    for (const key of ['x', 'y', 'width', 'height']) assert.equal(after[key], before[key], id + ' moved ' + key);
    assert.ok(after.visible && after.right >= 0 && after.right < 40 && after.top >= 0 && after.top < 40,
      JSON.stringify({ id, after }));
    assert.equal(after.outerScroll, 0, id);
    assert.ok(after.scroll >= after.maxScroll - 1, JSON.stringify({ id, after }));
  }
  const preferences = () => click('#context-preferences');
  const openPhone = async () => {
    await click('#mobile-connect');
    await wait(`${active(phone)} && !$('#mobile-pairing').hidden`);
  };
  async function checkJump(button, title) {
    await click(button);
    const bounds = await evaluate(`(() => {
      const nav = $('.mobile-progress').getBoundingClientRect();
      const heading = $(${JSON.stringify(title)}).getBoundingClientRect();
      return { sticky: nav.top - $('.mobile-connect-header').getBoundingClientRect().bottom,
        headingTop: heading.top, headingBottom: heading.bottom,
        progressBottom: nav.bottom, bodyBottom: $('.mobile-connect-body').getBoundingClientRect().bottom,
        background: getComputedStyle($('.mobile-connect-header')).backgroundColor,
        dialogBackground: getComputedStyle($('#mobile-connect-dialog')).backgroundColor };
    })()`);
    assert.ok(Math.abs(bounds.sticky) < 1, JSON.stringify({ title, bounds }));
    assert.equal(bounds.background, bounds.dialogBackground);
    assert.ok(bounds.headingTop >= bounds.progressBottom && bounds.headingBottom <= bounds.bodyBottom,
      JSON.stringify({ title, bounds }));
  }

  for (const [theme, width, height, lang] of [
    ['sea', 1280, 720, 'zh'], ['port', 1280, 560, 'en'], ['deep-space', 390, 720, 'en']
  ]) {
    t.diagnostic(`${theme} ${width}×${height} ${lang}`);
    await viewport(width, height);
    await evaluate(`StarportTheme.set('${theme}'); applyLanguage('${lang}'); document.fonts.ready.then(() => true)`);
    await evaluate('StarportMemory.project('+JSON.stringify(project.id)+')');
    await wait("document.querySelectorAll('#memory-panel .memory-row').length >= 20");
    await fixed(projectMemory, '#memory-panel', cross(projectMemory), true);
    await screenshot(theme + '-memory');

    for (const entry of ['.memory-toolbar button', '.memory-row .memory-actions .secondary-button']) {
      await click(entry);
      await wait("!$('#memory-editor').hidden");
      await evaluate("$('#memory-editor textarea').style.height = '1200px'");
      await fixed(projectMemory, '#memory-editor');
      await click('#memory-editor .memory-actions .secondary-button');
    }

    await click('#project-rules summary');
    await wait("!$('#project-rules-content').disabled");
    await click(cross(projectMemory));
    await click('#sidebar-more-trigger'); await click('#connections'); await click('#settings-tab-memory');
    await preferences();
    await wait(instructions);
    await evaluate("$('#context-instructions').style.height = '1200px'");
    await fixed(context, '.context-content');
    await screenshot(theme + '-preferences');
    await click(cross(context));

    await click('#context-history');
    await evaluate(`$('#history-scope').value = 'all'; $('#history-query').value = 'neutron';
      $('.history-query').requestSubmit();`);
    await wait("document.querySelectorAll('.history-result').length >= 10");
    await fixed(context, '.context-content');
    await click(cross(context));

    await click('#context-sync');
    await wait("!$('#memory-sync-enable').disabled");
    await fixed(sync, '.memory-sync-body');
    await click(cross(sync));
    await click(cross(memory));

    await openPhone();
    await fixed(phone, '.mobile-connect-body', phoneCross, true);
    for (const [index, step] of [[1, 'tail'], [2, 'install'], [3, 'scan']]) {
      await checkJump('#mobile-progress-' + index, '#mobile-' + step + '-title');
    }
    await checkJump('#mobile-jump-devices', '#mobile-devices-title');
    await screenshot(theme + '-phone');
    await click(phoneCross);
    await openPhone();
    assert.equal(await evaluate("$('.mobile-connect-body').scrollTop"), 0);
    await click(phoneCross);
  }
});

test('project and long-term memory editors isolate searches, candidates and profile changes', browserOptions, async t => {
  const {evaluate,click,wait,hub,project}=await openWorkbench(t);
  const add=(title,project_id,confirmed=true)=>hub.store.memory.create({title,content:title+' details',kind:'preference',project_id},{confirmed});
  const other=hub.store.workbench.create({name:'Other fixture'});
  add('Long-term fixture',null);
  add('Other project fixture',other.id);
  add('Review this item',project.id,false);
  await evaluate('StarportMemory.refresh()');
  assert.equal(await evaluate("$('#sidebar-memory-dot').hidden"),true);
  await evaluate('StarportMemory.project('+JSON.stringify(project.id)+')');
  await wait("!$('#project-manual-review').disabled");
  assert.equal(await evaluate("$('#project-manual-review').checked"),false);
  await click('#project-manual-review');
  await wait("!$('#project-manual-review').disabled");
  assert.equal(hub.store.workbench.get(project.id).manual_review,true);
  const input=(selector,value)=>evaluate(`(() => {const field=$(${JSON.stringify(selector)});field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const save=()=>click('#memory-editor [type=submit]');
  await click('.memory-toolbar button');
  await input('#memory-edit-title','Manual project memory');
  await input('#memory-edit-content','Kept in this project');
  await save();
  await wait("$('.memory-row h3')?.textContent==='Manual project memory'");
  await click('.memory-row .secondary-button');
  await input('#memory-edit-title','Edited project memory');
  await save();
  await wait("$('.memory-row h3')?.textContent==='Edited project memory'");
  await input('#memory-search','Missing search phrase');
  await wait("!$('.memory-row')");
  await input('#memory-search','');
  await wait("!!$('.memory-row')");
  await evaluate("$('#memory-tab-confirmed').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
  await wait("$('#memory-tab-candidate').getAttribute('aria-selected')==='true'");
  await wait("$('.memory-row h3')?.textContent==='Review this item'");
  await click('.memory-row .memory-confirm');
  await wait("!$('.memory-row')");
  await click('#memory-tab-confirmed');
  await wait("document.querySelectorAll('.memory-row').length===2");
  await input('#memory-search','Edited project memory');
  await wait("document.querySelectorAll('.memory-row').length===1");
  await click('.memory-row .memory-actions button:last-child');
  await click('.memory-row .memory-confirm');
  await wait("!$('.memory-row')");
  assert.equal(hub.store.memory.list({projectId:project.id}).total,1);
  await evaluate("StarportMemory.open('profile')");
  await wait("$('#settings-memory .memory-row h3')?.textContent==='Long-term fixture'");
  assert.equal(await evaluate("document.querySelectorAll('#settings-memory .memory-row').length"),1);
  assert.equal(await evaluate("document.querySelectorAll('#memory-panel').length"),1);
});

test('candidate review reasons fit every theme and approval checks the displayed original', browserOptions, async t => {
  const {evaluate,click,wait,viewport,screenshot,hub,project,chat}=await openWorkbench(t,{projectName:'实验记录'});
  const {store}=hub, {memory}=store;
  store.workbench.update(project.id,{manual_review:true});
  const user=store.message(chat.id,'user','codex','每周核对测量记录，更新后保留一份摘要。');
  const fields={kind:'preference',title:'测量记录',project_id:project.id};
  const original=memory.create({...fields,content:'每月核对测量记录。'},{confirmed:true,origin:'assistant'});
  const proposed={...fields,evidence:user.content,content:'每周核对测量记录，保留摘要。'};
  const update=memory.applyProposal(chat,{...proposed,supersedes:original.id},[user]).row;
  store.workbench.update(project.id,{manual_review:false});
  const collision=memory.applyProposal(chat,{...proposed,content:'每周核对另一份测量记录。'},[user]).row;
  const selector=id=>`[data-memory-id="${id}"]`;
  const originalSelector=selector(update.id)+' .memory-update';
  const reasonSelector=selector(collision.id)+' .memory-review-reason';
  const approve=selector(update.id)+' .memory-confirm';
  await evaluate(`StarportMemory.project(${JSON.stringify(project.id)},'candidate')`);
  for (const [theme,width,height,name] of [
    ['sea',1280,800,'sea'],['port',1280,800,'port'],['deep-space',1280,800,'deep-space'],
    ['light',1280,800,'light'],['light',430,850,'narrow'],
  ]) {
    await viewport(width,height);
    await evaluate(`StarportTheme.set('${theme}'); applyLanguage('zh'); document.fonts.ready.then(() => true)`);
    await wait(`document.querySelector(${JSON.stringify(reasonSelector)})?.textContent.includes('提交时与一条已有记忆同名（现名《测量记录》）')`);
    await wait(`document.querySelector(${JSON.stringify(selector(update.id)+' .memory-review-reason')})?.textContent.includes('提交时项目开着手动审核')`);
    await wait(`document.querySelector(${JSON.stringify(originalSelector)})?.textContent.includes('每月核对')`);
    assert.equal(await evaluate(`(() => {
      const panel=$('#memory-panel').getBoundingClientRect();
      return Array.from(document.querySelectorAll('.memory-review-reason')).every(node=>{
        const rect=node.getBoundingClientRect();
        return rect.left>=panel.left&&rect.right<=panel.right&&node.scrollWidth<=node.clientWidth+1;
      });
    })()`),true);
    if(name==='port')await evaluate(`document.querySelector(${JSON.stringify(selector(update.id))}).scrollIntoView({block:'start'})`);
    if(!process.env.STARPORT_MEMORY_SCREENSHOT_THEME||process.env.STARPORT_MEMORY_SCREENSHOT_THEME===name)await screenshot('review-'+name);
  }
  await evaluate("applyLanguage('en')");
  await wait(`document.querySelector(${JSON.stringify(reasonSelector)})?.textContent.includes('the title matched an existing memory')`);
  await wait(`!document.querySelector(${JSON.stringify(approve)}).disabled`);
  memory.update(original.id,{revision:original.revision,content:'用户刚手动更新的原文。'});
  await click(approve);
  await wait(`document.querySelector(${JSON.stringify(originalSelector)})?.textContent.includes('用户刚手动更新的原文')`);
  assert.equal(memory.get(update.id).status,'candidate');
  assert.equal(memory.get(original.id).content,'用户刚手动更新的原文。');
  await click(approve);
  await wait(`!document.querySelector(${JSON.stringify(selector(update.id))})`);
  assert.equal(memory.get(original.id).content,proposed.content);
  assert.equal(memory.get(original.id).user_edited,1);
});

test('a project previews unclaimed legacy notes and copies them on explicit claim', browserOptions, async t => {
  const {evaluate,click,wait,hub,project}=await openWorkbench(t);
  const legacy=hub.store.addProject('Unclaimed archive','');
  hub.store.memory.create({kind:'knowledge',title:'Archive title',content:'Archived knowledge',project_id:legacy.id},{confirmed:true});
  const rules=hub.store.instructions.get(legacy.id);
  hub.store.instructions.update(legacy.id,{revision:rules.revision,content:'Legacy rules'});
  await evaluate('StarportMemory.project('+JSON.stringify(project.id)+')');
  await wait("!$('.legacy-project-claims').hidden");
  await click('.legacy-project-claims > summary');
  await click('.legacy-project summary');
  await wait("$('.legacy-project section').textContent.includes('Archived knowledge')");
  assert.match(await evaluate("$('.legacy-project section').textContent"),/Legacy rules/);
  assert.equal(hub.store.memory.list({projectId:project.id}).total,0);
  await click('.legacy-project > button');
  await wait("$('.memory-row h3')?.textContent==='Archive title' && $('.legacy-project-claims').hidden");
  assert.equal(hub.store.instructions.get(project.id).content,'Legacy rules');
  assert.equal(hub.store.memory.list({projectId:legacy.id}).total,1);
});

test('review deleted source memories with real clicks and reject stale deletion confirmations',browserOptions,async t=>{
  const {evaluate,tap,wait,hub,project}=await openWorkbench(t);
  const {store}=hub,legacy=store.addProject('Legacy source','');
  const originals=['Keep me','Remove me'].map(title=>store.memory.create({kind:'fact',title,content:title+' content',project_id:legacy.id},{confirmed:true}));
  const peer=store.workbench.create({name:'Independent copy'});
  for(const id of [project.id,peer.id]){
    store.workbench.link(legacy.id,id,'room');
    store.workbench.claim(legacy.id,id);
  }
  const copies=store.memory.list({projectId:project.id}).items;
  for(const row of originals)store.memory.remove(row.id,row.revision);
  hub.memorySync.apply('project:'+legacy.id,null,legacy.id,new Date().toISOString());
  assert.equal(store.workbench.legacyProjects(project.id).find(p=>p.id===legacy.id)?.source_deleted,true);
  await evaluate('StarportMemory.project('+JSON.stringify(project.id)+')');
  await wait("!$('.legacy-deleted-copies').hidden");
  await tap('.legacy-deleted-copies > summary');
  await tap('.legacy-deleted-source > summary');
  const remove=copies.find(row=>row.title==='Remove me'),keep=copies.find(row=>row.title==='Keep me');
  const item=id=>'[data-copy-id="'+id+'"]',action=(id,name)=>item(id)+' [data-review-action="'+name+'"]';
  await wait('!!document.querySelector('+JSON.stringify(item(remove.id))+')');
  await tap(action(remove.id,'delete'));
  store.memory.update(remove.id,{revision:remove.revision,content:'Updated after confirmation was opened'});
  await tap(action(remove.id,'confirm-delete'));
  await wait("$('.legacy-deleted-source')?.textContent.includes('Updated after confirmation was opened')");
  assert.equal(store.memory.get(remove.id).revision,remove.revision+1);
  await tap(action(remove.id,'delete'));await tap(action(remove.id,'confirm-delete'));
  await wait('!!document.querySelector('+JSON.stringify(item(keep.id))+') && !document.querySelector('+JSON.stringify(item(remove.id))+')');
  assert.throws(()=>store.memory.get(remove.id));
  await evaluate("applyLanguage('en')");
  assert.equal(await evaluate("$('.legacy-deleted-copies > summary').textContent"),'Source deleted · Review project copies');
  await tap(action(keep.id,'keep'));
  await wait("$('.legacy-deleted-copies').hidden");
  assert.equal(store.memory.get(keep.id).content,'Keep me content');
  assert.equal(store.memory.list({projectId:peer.id}).total,2);
});

test('project review shows inherited conflicts and independently edited copies, then opens sync review',browserOptions,async t=>{
  const {evaluate,tap,wait,hub,dir}=await openWorkbench(t);
  const sender=new Store(join(dir,'sender.sqlite')),sync=new MemorySync(sender);
  const folder=await mkdtemp(join(dir,'sync-'));
  const project=sender.workbench.create({name:'Shared project'});
  try{
    const source=sender.addProject('Shared source','');
    const rows=['Inherited note','Edited note'].map(title=>sender.memory.create(
      {kind:'fact',title,content:title,project_id:source.id},{confirmed:true}));
    sender.workbench.claim(source.id,project.id);
    const edited=sender.memory.list({projectId:project.id}).items.find(row=>row.title==='Edited note');
    sender.memory.update(edited.id,{revision:edited.revision,title:'My edited title',content:'My separate note'});
    await sync.configure({enabled:true,folder});
    await hub.memorySync.configure({enabled:true,folder});
    await evaluate('StarportMemory.project('+JSON.stringify(project.id)+')');
    await wait("document.querySelector('.legacy-memory-conflicts')?.hidden===true");
    for(const row of rows){
      const [parent]=sync.heads('memory:'+row.id);
      for(const choice of ['Version one','Version two']){
        sync.enqueue(parent.key,{...parent.value,content:choice},[parent.id],row.id);
      }
    }
    // Publish both competing heads before the sender captures its next local state.
    await sync.flush(join(folder,'StarportMemory'));
    assert.equal((await hub.memorySync.sync()).conflicts.length,2);
  }finally{await sync.close();sender.close();}
  await wait("!$('.legacy-memory-conflicts').hidden");
  await tap('.legacy-memory-conflicts > summary');
  await wait("$('.legacy-memory-conflicts').textContent.includes('My edited title')");
  await evaluate("applyLanguage('en')");
  const text=await evaluate("$('.legacy-memory-conflicts').innerText");
  assert.match(text,/Inherited note/);
  assert.match(text,/Your edits remain active/);
  assert.match(text,/excluded from recall/);
  await tap('.legacy-memory-conflicts > button');
  await wait("document.querySelector('#memory-sync-conflicts .memory-sync-conflict')?.isConnected");
  const choices=await evaluate("document.querySelector('#memory-sync-conflicts').innerText");
  assert.match(choices,/Version one/);
  assert.match(choices,/Version two/);
});

test('review changed and cleared source requirements while preserving the target draft and stale merge text',browserOptions,async t=>{
  const {evaluate,tap,wait,hub,project}=await openWorkbench(t);
  const {store}=hub,legacy=store.addProject('Historical project','');
  const write=(id,content)=>store.instructions.update(id,{revision:store.instructions.get(id).revision,content});
  write(legacy.id,'Use A.');store.workbench.claim(legacy.id,project.id);
  write(project.id,'Keep local constraints.');write(legacy.id,'Do not use A.');store.workbench.claim(legacy.id,project.id);
  const openProject=()=>evaluate('StarportMemory.project('+JSON.stringify(project.id)+')');
  const review='.legacy-rules-review',button=name=>review+' [data-rule-action="'+name+'"]';
  await openProject();await wait("!$('.legacy-rules-review').hidden");await tap(review+' > summary');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.legacy-rules-review pre')].map(n=>n.textContent)"),['Use A.','Do not use A.','Keep local constraints.']);
  await tap('#project-rules summary');
  await evaluate("$('#project-rules-content').value='My current draft'; $('#project-rules-content').dispatchEvent(new Event('input'))");
  await tap(button('keep'));
  assert.match(await evaluate("$('.legacy-rules-review .memory-error').textContent"),/请先保存/);
  assert.equal(store.instructions.get(project.id).content,'Keep local constraints.');
  await tap('#project-rules button[type=submit]');
  await wait("$('.legacy-rules-review').textContent.includes('My current draft')");
  await tap(button('merge'));
  const setDraft=value=>evaluate(`(() => {const node=$('.legacy-rules-review textarea');node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input'));})()`);
  await setDraft('User-reviewed merge');
  write(project.id,'Concurrent local revision');
  await tap(review+' button[type=submit]');
  await wait("$('.legacy-rules-review').textContent.includes('Concurrent local revision')");
  assert.equal(store.instructions.get(project.id).content,'Concurrent local revision');
  await tap(button('merge'));
  assert.equal(await evaluate("$('.legacy-rules-review textarea').value"),'User-reviewed merge');
  await setDraft('Concurrent local revision. Do not use A.');await tap(review+' button[type=submit]');
  await wait("$('.legacy-rules-review').hidden");
  assert.equal(store.instructions.get(project.id).content,'Concurrent local revision. Do not use A.');
  write(legacy.id,'');store.workbench.claim(legacy.id,project.id);
  await evaluate('StarportMemory.refresh()');await wait("!$('.legacy-rules-review').hidden");
  await evaluate("applyLanguage('en')");
  assert.ok(await evaluate("$('.legacy-rules-review').textContent.includes('Source instructions were cleared')"));
  if(!await evaluate("$('.legacy-rules-review').open"))await tap(review+' > summary');
  await tap(button('keep'));
  await wait("$('.legacy-rules-review').hidden");
  assert.equal(store.instructions.get(project.id).content,'Concurrent local revision. Do not use A.');
});

test('global candidate dots stay in sync and the visible menu dot preserves the menu layout', browserOptions, async t => {
  const { evaluate, tap, wait, viewport, hub, project } = await openWorkbench(t);
  const add = (title, project_id) => hub.store.memory.create({ kind: 'fact', title, content: title, project_id });
  const bothHidden = "$('#sidebar-memory-dot').hidden && $('#global-memory-dot').hidden";
  const profiles = [['sea', 1280], ['port', 1150], ['deep-space', 430], ['light', 430]];
  const openMenu = async width => {
    await wait(`innerWidth === ${width}`);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    if (width === 430 && !await evaluate("$('#sidebar').classList.contains('open')")) await tap('#sidebar-toggle');
    await tap('#sidebar-more-trigger');
    await wait("!$('#sidebar-more-menu').hidden");
  };
  const layout = () => evaluate(`['#edit-user-profile', '#global-memory', '#connections'].map(selector => {
    const node = $(selector);
    const { left, width, height } = node.getBoundingClientRect();
    return { left, width, height, iconLeft: node.querySelector('svg').getBoundingClientRect().left,
      labelLeft: node.querySelector('b').getBoundingClientRect().left };
  })`);
  const dotLabels = () => evaluate(`['#sidebar-memory-dot', '#global-memory-dot'].map(selector => {
    const dot = $(selector);
    return [dot.title, dot.getAttribute('aria-label')];
  })`);
  const textByLanguage = [['zh', '全局记忆', '2 条候选等待确认'], ['en', 'Global memory', '2 candidates awaiting review']];
  const baseline = new Map();

  add('Project candidate', project.id);
  await evaluate('StarportMemory.refresh()');
  assert.ok(await evaluate(bothHidden));
  for (const [theme, width] of profiles) {
    await viewport(width, 900);
    await evaluate(`StarportTheme.set('${theme}')`);
    await openMenu(width);
    for (const [lang, label] of textByLanguage) {
      await evaluate(`applyLanguage('${lang}')`);
      assert.equal(await evaluate("$('#global-memory').textContent.trim()"), label);
      assert.equal(await evaluate("getComputedStyle($('#global-memory-dot')).display"), 'none');
      baseline.set(`${theme}/${lang}`, await layout());
    }
    await tap('#sidebar-more-trigger');
  }

  const confirm = add('Confirm global candidate');
  const discard = add('Discard global candidate');
  await evaluate('StarportMemory.refresh()');
  for (const [theme, width] of profiles) {
    await viewport(width, 900);
    await evaluate(`StarportTheme.set('${theme}')`);
    await openMenu(width);
    assert.deepEqual(await evaluate("[...$('#sidebar-more-menu').querySelectorAll('button')].slice(0, 3).map(button => button.id)"),
      ['edit-user-profile', 'global-memory', 'connections']);
    for (const [lang, label, message] of textByLanguage) {
      await evaluate(`applyLanguage('${lang}')`);
      assert.deepEqual(await dotLabels(), [[message, message], [message, message]]);
      assert.equal(await evaluate("$('#global-memory').textContent.trim()"), label);
      const rows = await layout();
      assert.deepEqual(rows, baseline.get(`${theme}/${lang}`));
      assert.deepEqual(rows, [rows[1], rows[1], rows[1]]);
      assert.deepEqual(await evaluate(`(() => {
        const dot = $('#global-memory-dot'), triggerDot = $('#sidebar-memory-dot');
        const box = element => element.getBoundingClientRect();
        const { width, height, left, right, top } = box(dot);
        const row = box($('#global-memory')), centerY = top + height / 2;
        return { size: [width, height], triggerSize: [box(triggerDot).width, box(triggerDot).height],
          visible: document.elementFromPoint(left + width / 2, centerY) === dot,
          alignedRight: left >= box($('#global-memory b')).right && right === box($('#connections kbd')).right && right <= row.right,
          centered: centerY === row.top + row.height / 2,
          sameColor: getComputedStyle(dot).backgroundColor === getComputedStyle(triggerDot).backgroundColor };
      })()`), { size: [6, 6], triggerSize: [6, 6], visible: true, alignedRight: true, centered: true, sameColor: true });
    }
    await tap('#sidebar-more-trigger');
  }

  await viewport(1280, 900);
  await openMenu(1280);
  await tap('#global-memory');
  await wait("$('#settings-dialog').open && !$('#settings-memory').hidden && !!$('#memory-tab-candidate')");
  await tap('#memory-tab-candidate');
  const confirmButton = `[data-memory-id="${confirm.id}"] .memory-confirm`;
  const discardButton = `[data-memory-id="${discard.id}"] .memory-actions button:last-child`;
  await wait(`!!$(${JSON.stringify(confirmButton)})`);
  await tap(confirmButton);
  await wait("$('#sidebar-memory-dot').title === '1 candidate awaiting review' && $('#global-memory-dot').title === $('#sidebar-memory-dot').title");
  assert.equal(await evaluate(`!$('#sidebar-memory-dot').hidden && !$('#global-memory-dot').hidden`), true);
  await tap(discardButton);
  await wait(bothHidden);
  await tap(cross(memory));
  await openMenu(1280);
  assert.equal(await evaluate("$('#global-memory-dot').getBoundingClientRect().width"), 0);
});

test('profile menu, shared-memory reminder and settings editor share focus and profile state', browserOptions, async t => {
  const { evaluate, click, wait, hub, screenshot } = await openWorkbench(t);
  const arrow = () => evaluate("JSON.stringify($('.sidebar-chevron').getBoundingClientRect().toJSON())");
  const before = await arrow();
  await click('#sidebar-more-trigger');
  assert.equal(await arrow(), before);
  await screenshot('profile-menu');
  assert.equal(await evaluate('document.activeElement.id'), 'edit-user-profile');
  await click('#connections');
  await click('#settings-tab-memory');
  await wait("!$('#settings-memory').hidden");
  await click(cross(memory));
  hub.store.memory.create({kind:'fact',title:'Profile fixture',content:'A pending memory for the profile menu test.'});
  await evaluate('StarportMemory.refresh()');
  assert.deepEqual(await evaluate("[$('#sidebar-memory-dot').hidden,$('#sidebar-mobile-dot').hidden]"),[false,true]);
  await click('#sidebar-more-trigger');
  await click('#edit-user-profile');
  await wait("!$('#profile-save').disabled && document.activeElement.id==='profile-input'");
  await screenshot('profile-editor');
  await click('#profile-choose-avatar');
  await wait("$('#user-avatar-picker-dialog').open && $('#profile-avatars-companions').childElementCount===10");
  await screenshot('avatar-picker');
  await click('[data-avatar-preset="navigator-female"]');
  await wait("!$('#user-avatar-picker-dialog').open && $('#profile-preview').src.endsWith('navigator-female.png')");
  assert.equal(await evaluate("localStorage.getItem('starport-world-2d-player')"), null);
  await click('#user-profile-dialog .dialog-footer [data-close]');
  assert.ok(await evaluate("$('#user-profile-avatar').src.endsWith('navigator-male.png')"));
  await click('#sidebar-more-trigger');
  await click('#edit-user-profile');
  await wait("!$('#profile-save').disabled");
  await click('#profile-choose-avatar');
  await click('[data-avatar-preset="companion:codex"]');
  await click('#profile-save');
  await wait("$('#user-profile-avatar').src.endsWith('chatgpt.png') && !$('#user-profile-dialog').open");
  await click('#sidebar-more-trigger');
  await click('#edit-user-profile');
  await wait("!$('#profile-save').disabled");
  await click('#profile-choose-avatar');
  await evaluate(`(async () => {
    const canvas=document.createElement('canvas'); canvas.width=canvas.height=12;
    const blob=await new Promise(resolve => canvas.toBlob(resolve));
    const transfer=new DataTransfer();transfer.items.add(new File([blob],'avatar.png',{type:'image/png'}));
    const input=$('#profile-avatar-file');input.files=transfer.files;input.dispatchEvent(new Event('change'));
    $('#profile-input').value='Nova';
  })()`);
  await click('#profile-save');
  await wait("!$('#user-profile-dialog').open && $('#user-profile-name').textContent==='Nova'");
  await wait("document.activeElement.id==='sidebar-more-trigger'");
  await wait("$('#user-profile-avatar').src.startsWith('blob:') && $('#user-profile-avatar').naturalWidth===12");
  await click('#sidebar-more-trigger');
  await click('#connections');
  await click('#settings-tab-general');
  await click('#settings-edit-user-profile');
  await wait("!$('#profile-save').disabled && $('#profile-input').value==='Nova'");
  // A second window changes the same revision while the editor is open.
  await evaluate("api('/user-profile').then(p=>api('/user-profile','PATCH',{revision:p.revision,name:'Altair'}))");
  await evaluate("$('#profile-input').value='Stale'");
  await click('#profile-save');
  await wait("$('#profile-input').value==='Altair' && !$('#profile-error').hidden");
  await click('#profile-choose-avatar');
  await wait("!!$('[data-avatar-preset=custom]')");
  await click('[data-avatar-preset="navigator-male"]');
  await evaluate("applyLanguage('en'); $('#profile-input').value=''");
  await click('#profile-save');
  await wait("$('#user-profile-name').textContent==='User' && document.activeElement.id==='settings-edit-user-profile'");
  assert.equal(await evaluate("$('#settings-profile-name').textContent"),'User');
  assert.equal(await evaluate("$('#user-profile-avatar').getAttribute('src')"),'/world/player-avatars/navigator-male.png');
  assert.equal(await evaluate("localStorage.getItem('starport-world-2d-player')"), null);
});

test('Little Planet character cards switch both ways and render the selected navigator and embrace', browserOptions, async t => {
  const { evaluate, click, wait, screenshot, hub, call, contexts } = await openWorkbench(t);
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const companionId = hub.workflows.createCompanion({ name:'GPT', provider:'codex' }, {id:'default_chatgpt'}).id;
  const member = await fetch('http://127.0.0.1:' + hub.server.address().port + '/api/world/default-roster', {
    method:'POST', headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'}, body:JSON.stringify({companionId}),
  });
  assert.equal(member.ok, true);
  await evaluate(`(async () => {
    const profile = await api('/user-profile');
    await api('/user-profile/avatar', 'POST', {revision:profile.revision,preset:'companion:qwen'});
  })()`);
  await click('#connections');
  await click('#settings-tab-world');
  await wait("!$('#settings-world').hidden && $('#settings-world-player-skins').childElementCount===2");
  await screenshot('settings-world-skins');
  await evaluate(`(() => {
    const frame = window.skinWorld = document.createElement('iframe');
    frame.style = 'position:fixed;inset:0;z-index:9999;width:100%;height:100%;border:0';
    frame.src=${JSON.stringify('/world/?place=window&room=previous-location')};
    document.body.append(frame);
  })()`);
  await wait("skinWorld.contentDocument?.querySelector?.('#entry-curtain')?.hidden", 'Little Planet did not load');
  const selected = (root, id) => `${root}.querySelector('[data-skin-id="${id}"]').getAttribute('aria-pressed')==='true'`;
  const workbench = "$('#settings-world-player-skins')";
  const world = "skinWorld.contentDocument.querySelector('#player-skin-cards')";
  await click('#settings-world-player-skins [data-skin-id=navigator-female]');
  await wait(selected(world,'navigator-female'));
  await wait("skinWorld.contentWindow.performance.getEntriesByType('resource').some(r => r.name.includes('protagonist_female_idle'))");
  assert.ok(await evaluate(selected(workbench,'navigator-female')));
  await click(cross(memory));
  await evaluate(`(() => {
    const w = skinWorld.contentWindow, d = w.document;
    d.querySelector('#world-first-entry-hint button')?.click();
    d.querySelector('#system-btn').click();
  })()`);
  await wait("!skinWorld.contentDocument.querySelector('#esc-menu').hidden");
  await screenshot('world-esc-skins');
  await evaluate(`${world}.querySelector('[data-skin-id=navigator-default]').click()`);
  await wait(selected(workbench,'navigator-default'));
  assert.equal(await evaluate("api('/user-profile').then(p=>p.avatarUrl)"),'/world/companion-avatars/qwen.png');
  await evaluate(`${world}.querySelector('[data-skin-id=navigator-female]').click()`);
  await wait(selected(workbench,'navigator-female'));
  const { frameTree } = await call('Page.getFrameTree');
  const frameId = frameTree.childFrames.find(({frame}) => new URL(frame.url).pathname === '/world/').frame.id;
  const worldContext = await until(() => contexts.get(frameId), 'Little Planet browser context');
  await evaluate(`(async () => {
    const { LivingRoomScene } = await import('/world/scenes/living-room.js');
    const render = LivingRoomScene.prototype.render, step=LivingRoomScene.prototype.fixedUpdate;
    LivingRoomScene.prototype.render = function (...args) {
      window.skinScene = this;
      return render.apply(this,args);
    };
    LivingRoomScene.prototype.fixedUpdate = function (dt) {
      if (!window.freezeReview) return step.call(this,dt);
    };
    document.querySelector('#esc-resume-btn').click();
  })()`, worldContext);
  await wait(`(() => {
    const scene=skinWorld.contentWindow.skinScene, partner=scene?.companions[0];
    if (!partner || scene.rigFor(scene.player)?.baseAssetId!=='protagonist_female_idle') return false;
    const {assets}=scene.context;
    return [scene.player,partner].every(actor => {
      const rig=scene.rigFor(actor);
      return rig && assets.get(rig.happyHead)?.mask && rig.parts.every(part =>
        assets.get(part.assetId)?.mask && (!part.bentAssetId || assets.get(part.bentAssetId)?.mask));
    });
  })()`, 'Both rigs and their expressions loaded');
  await screenshot('world-female-roam');
  const capture = fallback => evaluate(`(async () => {
    const { resetMovement, setFacing } = await import('/world/engine/movement.js');
    const { registerPlayerSkin, resolveTietiePair } = await import('/world/catalog.js');
    const { tietieFrame } = await import('/world/engine/tietie.js');
    const { restoreEmbrace } = await import('/world/engine/intimacy-actions.js');
    const s = window.skinScene, player = s.player, partner = s.companions[0];
    window.freezeReview = true;
    s.state.mode = 'roam';
    if (${fallback}) {
      registerPlayerSkin({ ...s.playerSkin, id:'qa-female-rig', tier:2, source:'character-pack' });
      s.state.playerSkinId='qa-female-rig';
    }
    player.seat = partner.seat = player.transition = partner.transition = null;
    resetMovement(player,{x:610,y:622});
    resetMovement(partner,{x:664,y:616});
    setFacing(player,1); setFacing(partner,-1);
    player.gesture = partner.reaction = null;
    const pair = resolveTietiePair(s.playerSkin,partner.spriteSet);
    if (pair) {
      const entries=(await (await fetch('/world/assets/manifest.json')).json()).assets;
      await Promise.all([pair.c1,pair.c2].map(async id => {
        if (s.context.assets.has(id)) return;
        const entry=entries.find(a=>a.id===id);
        const image=new Image(); image.src='/world/assets/'+entry.webp; await image.decode();
        s.context.assets.set(id,{...entry,image});
      }));
    }
    if (!restoreEmbrace(s,partner,{name:'tietie',age:1.16,left:1.24,manual:true,forced:true},new Map()))
      throw Error('unable to restore embrace in fixture');
    const art=tietieFrame(s.context.assets,player,partner,s.time,true,s.playerSkin);
    s.stepInteractionFeedback(partner);
    s.effects.update(.23);
    const rows=s.spriteRows(1).rows;
    const actors=rows.filter(r=>[player,partner].includes(r.entity.original));
    const front = s.layerHugArms(rows,true);
    s.render(s.context.canvas.getContext('2d'),1);
    return { asset:art?.asset.id ?? null, arms:[...(front?.values() ?? [])].flat().length,
      hearts:s.effects.effects.some(effect=>effect.text==='♡' && effect.color==='#ffc1ce'),
      warm:s.effects.effects.some(effect=>effect.warm),
      happy:actors.map(r=>r.transform.layers?.find(layer=>layer.id==='head')?.asset.id.endsWith('_happy') ?? false) };
  })()`, worldContext);
  const exact = await capture(false);
  assert.equal(exact.asset, 'protagonist_female_gpt_tietie_c2');
  const clip = {x:465,y:366,width:300,height:250,scale:2};
  await screenshot('world-female-tietie', clip);
  const fallback = await capture(true);
  assert.equal(fallback.asset, null);
  assert.deepEqual(fallback.happy, [true,true]);
  assert.ok(fallback.arms >= 2);
  assert.equal(fallback.hearts, true);
  assert.equal(fallback.warm, true);
  await screenshot('world-fallback-tietie', clip);
});

test('a visible workbench recovers missed profile changes after an SSE disconnect', browserOptions, async t => {
  const { evaluate, click, wait, hub } = await openWorkbench(t);
  const base = 'http://127.0.0.1:' + hub.server.address().port;
  const update = async (name, revision) => {
    const response = await fetch(base + '/api/user-profile', {
      method: 'PATCH', headers: { 'X-Hub-Token': hub.token, 'Content-Type':'application/json' },
      body: JSON.stringify({name, revision})
    });
    assert.equal(response.status, 200);
  };
  await wait("typeof liveSync?.receive==='function'");
  await update('Before', 0);
  await wait("$('#user-profile-name').textContent==='Before'");
  await click('#sidebar-more-trigger');
  await click('#edit-user-profile');
  await wait("!$('#profile-save').disabled");
  await evaluate("$('#profile-input').value='Unsaved'; $('#profile-input').setSelectionRange(1,4)");
  // The desktop test client writes during EventSource's reconnect delay.
  assert.ok(hub.mobileLink.clients.size > 0);
  for (const stream of hub.mobileLink.clients) stream.end();
  await update('After', 1);
  await wait("$('#user-profile-name').textContent==='After' && $('#settings-profile-name').textContent==='After'");
  assert.deepEqual(await evaluate("[$('#profile-input').value,$('#profile-input').selectionStart,$('#profile-input').selectionEnd]"),['Unsaved',1,4]);
});
