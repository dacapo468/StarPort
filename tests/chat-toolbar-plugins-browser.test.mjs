import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('the chat toolbar groups, persists and disables plugins across Edge windows', {
  skip: !existsSync(edge), timeout: 90000
}, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'starport-toolbar-'));
  const output = process.env.STARPORT_TOOLBAR_SCREENSHOTS;
  const startHub = () => createHub({ port: 0, mobilePort: 0, dataDir: join(folder, 'data'), muteAlerts: true });
  let hub = startHub(), first, second, origin;
  t.after(async () => {
    try { await first?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
    }
  });
  const listen = async () => {
    const port = await hub.listen();
    assert.notEqual(port, 3210);
    origin = 'http://127.0.0.1:' + port;
    t.diagnostic('Isolated Edge workbench on ' + origin);
  };
  await listen();
  if (output) await mkdir(output, { recursive: true });
  const chat = hub.store.newChat({ title: '插件顶栏验收', workspace: folder, project_bound: true, world_visible: false });
  const defaultOrder = ['latex', 'citation-check', 'focus-timer', 'music'];
  const reordered = ['music', 'latex', 'citation-check', 'focus-timer'];
  const q = JSON.stringify;
  const slot = '[data-plugin-slot="chat-toolbar"]';
  const plugin = id => `${slot} > [data-plugin-id="${id}"]`;
  const button = id => ['latex', 'music'].includes(id) ? plugin(id) : plugin(id) + ' button';
  const domOrder = `[...document.querySelector(${q(slot)}).children].map(node => node.dataset.pluginId)`;
  const menu = '#chat-toolbar-plugin-menu';
  const marker = '.chat-toolbar-drop-marker';
  const popover = '.sp-focus-popover';
  const node = selector => `document.querySelector(${q(selector)})`;
  const visible = selector => `!!${node(selector)}?.getClientRects().length`;
  const isOrder = order => `JSON.stringify(${domOrder}) === ${q(q(order))}`;
  const shot = file => output && first.screenshot(join(output, file + '.png'));
  const arrive = async (browser, order) => {
    await browser.wait('typeof state !== "undefined" && state.loaded && ' + isOrder(order));
    await browser.evaluate(`applyLanguage('zh'); openChat(${q(chat.id)})`);
    await browser.wait(`state.chat?.id === ${q(chat.id)} && ${visible(button('latex'))}`);
  };
  const centre = async (selector, fraction = .5) => first.evaluate(`(() => {
    const { left, top, width, height } = ${node(selector)}.getBoundingClientRect();
    return { x: left + width * ${fraction}, y: top + height / 2 };
  })()`);
  const mouse = (type, point, button = 'left') => first.call('Input.dispatchMouseEvent', {
    type, ...point, button: type === 'mouseMoved' ? 'none' : button,
    buttons: type === 'mouseReleased' ? 0 : button === 'right' ? 2 : 1, clickCount: 1
  });
  const click = async (selector, button) => {
    const point = await centre(selector);
    await mouse('mousePressed', point, button);
    await mouse('mouseReleased', point, button);
  };
  const startDrag = async (from, to, fraction) => {
    const start = await centre(button(from));
    const end = await centre(button(to), fraction);
    await mouse('mousePressed', start);
    await mouse('mouseMoved', end);
    await first.wait(visible(marker));
    return end;
  };
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await first.call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const assertSaved = async expected => {
    assert.deepEqual(await first.evaluate("api('/plugins').then(manifest => manifest.toolbarOrder)"), expected);
    assert.deepEqual(hub.store.setting('plugins.chatToolbarOrder'), expected);
  };
  const customCli=await hub.registry.createCustom({name:'Toolbar Test',command:process.execPath,
    prefixArgs:[fileURLToPath(new URL('./fixtures/custom-acp-computer.mjs',import.meta.url)),'check'],args:[]});
  first = await startEdge(join(folder, 'edge'));
  await first.viewport(1440, 900);
  await first.call('Page.navigate', { url: origin });
  await arrive(first, defaultOrder);
  await first.evaluate("StarportTheme.set('sea')");

  await t.test('computer approval cannot be implicitly submitted with Enter in any provider card',async()=>{
    for(const provider of ['codex','claude','antigravity','codebuddy']){
      const card='[data-approval-id="audit-approval"]';
      try{
        await first.evaluate(`(() => {
          globalThis.computerDecisions=[];
          const card=StarportApprovals.render({id:'audit-approval',provider:${q(provider)},
            params:{toolName:'写入',defaultToNo:true,expiresAt:Date.now()+35000,availableDecisions:['accept','decline']}},{el,t,answer:value=>computerDecisions.push(value.decision),onError(){}});
          const probe=document.createElement('input');
          card.prepend(probe);
          card.style.position='fixed';
          document.body.append(card);
          probe.focus();
          card.requestSubmit();
        })()`);
        assert.equal(await first.evaluate(`document.activeElement===${node(card+' input')}`),true);
        await key('Enter','Enter',13);
        assert.deepEqual(await first.evaluate('computerDecisions'),[]);
        assert.equal(await first.evaluate(`${node(card+' button')}.textContent`),'拒绝');
        assert.equal(await first.evaluate(`${node(card)}.querySelectorAll('button').length`),2);
        assert.match(await first.evaluate(`${node(card+' .approval-deadline')}.textContent`),/秒内批准/);
        await first.click(card+' .primary-button');
        assert.deepEqual(await first.evaluate('computerDecisions'),['accept']);
      }finally{await first.evaluate(`${node(card)}?.remove()`);}
    }
  });

  await t.test('computer use mounts its composer entry and removes it with the dialog and style', async () => {
    const composerBar='[data-plugin-slot="composer-bar"]';
    const entry='#add-computer-use';
    const dialog='#action-dialog';
    await first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:true}).then(result=>StarportPluginSlots.receive(result.manifest))`);
    await first.wait(`!!${node(composerBar)}?.querySelector('[data-plugin-id="computer-use"]')`);
    await click('#add-context');
    await first.wait(visible(entry));
    await click(entry);
    await first.wait(`${node(dialog)}.open && ${node(dialog)}.textContent.includes('MaaFramework 6.0.0 · LGPL-3.0')`);
    assert.deepEqual(await first.evaluate(domOrder),defaultOrder);
    await first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:false}).then(result=>StarportPluginSlots.receive(result.manifest))`);
    await first.wait(`!${node(composerBar)} && !${node(dialog)}.open`);
    assert.equal(await first.evaluate(`[...document.querySelectorAll('style')].some(style=>style.textContent.includes('.sp-computer-stop'))`),false);
    await click('#add-context');
    assert.equal(await first.evaluate(visible(entry)),false);
    await first.escape();
  });

  await t.test('custom ACP checks only on request and refreshes the open window dialog',
    {skip:process.platform!=='win32'||process.arch!=='x64'},async()=>{
    const provider=customCli.id;
    const target=hub.store.newChat({provider,workspace:folder,world_visible:false,
      options:{[provider]:{model:'demo-model',permissionMode:'default'}}});
    const dialog='#action-dialog .sp-computer-dialog',check=dialog+' .sp-computer-options .primary-button';
    try{
      await first.evaluate(`openChat(${q(target.id)})`);
      await first.wait(`state.chat?.id===${q(target.id)}`);
      await first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:true}).then(result=>StarportPluginSlots.receive(result.manifest))`);
      await first.wait(visible('[data-plugin-slot="composer-bar"] .sp-computer-bar'));
      await click('#add-context');
      await first.wait(visible('#add-computer-use'));
      await click('#add-computer-use');
      await first.wait(`${node(check)}?.textContent==='检测自定义 ACP'`);
      assert.equal((await hub.runner.computerTarget(target.id,{})).supported,false);
      await click(check);
      await first.wait(`${node(check)}?.textContent==='下载驱动' && ${node(dialog)}.textContent.includes('只使用你信任的 CLI')`);
      const text=await first.evaluate(`${node(dialog)}.textContent`);
      assert.match(text,/当前模型 · demo-model/);
      assert.match(text,/仅控件模式/);
      assert.match(text,/查看和操作均需在本机逐次批准/);
      assert.doesNotMatch(text,/自动批准|未经实测|正在检测/);
      await shot('custom-acp-computer');
      const imageButton=`[...${node(dialog)}.querySelectorAll('button')].find(b=>b.textContent.includes("调用模型 1 次"))`;
      await first.evaluate(`${imageButton}.click()`);
      await first.wait(`${node(dialog)}.textContent.includes("支持窗口截图、坐标点击、滚动和拖动。")`);
      assert.equal(await first.evaluate(`!!${imageButton}`),false);
      assert.doesNotMatch(await first.evaluate(`${node(dialog)}.textContent`),/仅控件模式|正在检测/);
      await shot('custom-acp-vision');
      // Pair without a desktop runtime. Only a local user can grant the tab
      // and the code must disappear as soon as the extension claims it.
      const action=text=>`[...${node(dialog)}.querySelectorAll('button')].find(b=>b.textContent.includes(${q(text)}))`;
      await first.evaluate(`${action('连接 Edge / Chrome')}.click()`);
      const field=node(dialog+' input[aria-label="本机配对码"]');
      await first.wait(`${field}?.readOnly && ${field}.value.length>=36`);
      assert.equal(await first.evaluate(`!!${action('清理驱动文件')}`),false);
      const [port,code]=(await first.evaluate(`${field}.value`)).split('.');
      assert.ok(/^\d{4,5}$/.test(port)&&/^[\w-]{32}$/.test(code));
      const ext='a'.repeat(32);
      const response=await fetch('http://127.0.0.1:'+port+'/pair',{method:'POST',headers:{
        'Content-Type':'application/json',Origin:'chrome-extension://'+ext,'X-Background-Extension':ext,
      },body:JSON.stringify({origin:'https://example.org',family:'Edge',code}),signal:AbortSignal.timeout(5000)});
      assert.equal(response.status,200);
      await response.json();
      await first.wait(`!!${action('授权网页')} && !${field}`);
      assert.equal(await first.evaluate('document.querySelector(".sp-computer-bar").dataset.computerAuthorization'),undefined);
      await first.evaluate(`${action('断开网页')}.click()`);
      await first.wait(`!!${action('连接 Edge / Chrome')} && !${action('授权网页')}`);
    }finally{
      await first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:false}).then(result=>StarportPluginSlots.receive(result.manifest))`);
      await arrive(first,defaultOrder);
    }
  });

  await t.test('computer emergency stop survives switching conversations and opening the selector',async()=>{
    const other=hub.store.newChat({title:'急停验收',workspace:folder,project_bound:true,world_visible:false});
    const peer=await startEdge(join(folder,'edge-computer-peer'));
    const bar='[data-plugin-slot="composer-bar"] .sp-computer-stop',modal='#action-dialog .sp-computer-stop';
    try{
      await peer.call('Page.navigate',{url:origin});
      await arrive(peer,defaultOrder);
      for(const browser of [first,peer])await browser.evaluate(`(() => {
        const original=globalThis.fetch;
        globalThis.auditComputer={version:1,active:true,supported:true,installed:true,driverVersion:'6.0.0',
          target:{supported:true},authorization:{chatId:${q(chat.id)},title:'Audit Window',version:1}};
        globalThis.fetch=async (path,options)=>{
          if(path==='/api/computer-use'||path==='/api/computer-use/stop')
            return Response.json(path.endsWith('/stop')?
              Object.assign(auditComputer,{version:3,active:false,authorization:null,notice:'已撤销权限'}):auditComputer);
          const response=await original(path,options);
          if(path===${q('/api/chats/'+chat.id+'/messages')}&&options?.method==='POST')
            globalThis.auditMessage={body:JSON.parse(options.body),status:response.status,error:(await response.clone().json()).error};
          return response;
        };
        globalThis.restoreAuditFetch=()=>{globalThis.fetch=original;};
      })()`);
      await first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:true}).then(result=>StarportPluginSlots.receive(result.manifest))`);
      await first.wait(visible(bar));
      await peer.wait(visible(bar));
      const unregister=hub.runner.turnMcp.add('observed-window-audit',()=>{assert.fail('stale authorization must not reach MCP open');},
        ({computerAuthorizationVersion})=>computerAuthorizationVersion===2?{version:2}:null);
      try{
        await peer.evaluate(`Object.assign(auditComputer,{version:2,authorization:{...auditComputer.authorization,version:2,title:'Other Window'}});
          StarportPluginSlots.dispatchEvent({pluginId:'computer-use',type:'computer-use-changed'})`);
        await peer.wait(`document.querySelector('.sp-computer-bar')?.dataset.computerAuthorization==='2'`);
        assert.equal(await first.evaluate(`document.querySelector('.sp-computer-bar').dataset.computerAuthorization`),'1');
        assert.equal(await first.evaluate(`(() => {
          const saved=state.chat.options;
          state.chat.options={...saved,codex:{...saved?.codex,mode:'goal'}};
          try{return Object.hasOwn(messageBody(state.chat.id,'goal fixture',[],'codex'),'computerAuthorizationVersion');}
          finally{state.chat.options=saved;}
        })()`),false);
        await first.evaluate(`currentProvider().installed=true; sendMessage('不应发给新窗口')`);
        const attempt=await first.evaluate('globalThis.auditMessage');
        assert.equal(attempt?.body.computerAuthorizationVersion,1);
        assert.equal(attempt?.status,409);
        assert.match(attempt.error,/电脑操作授权已失效/);
      }finally{unregister();}
      await peer.evaluate(`auditComputer.active=false;auditComputer.target={supported:false,reason:'当前权限模式不支持电脑操作，请换一种权限模式。'};
        StarportPluginSlots.dispatchEvent({pluginId:'computer-use',type:'computer-use-changed'})`);
      await peer.wait(`document.querySelector('.sp-computer-bar')?.textContent.includes('当前权限模式不支持电脑操作')`);
      assert.equal(await peer.evaluate(`document.querySelector('.sp-computer-bar').dataset.computerAuthorization`),undefined);
      await first.evaluate(`globalThis.originalAuditStop=${node(bar)};openChat(${q(other.id)})`);
      await first.wait(`state.chat?.id===${q(other.id)} && ${visible(bar)}`);
      assert.equal(await first.evaluate(`originalAuditStop===${node(bar)}`),true);
      await first.click('#add-context');
      await first.wait(visible('#add-computer-use'));
      await first.click('#add-computer-use');
      await first.wait(visible(modal));
      await click(modal);
      await first.wait('!'+visible(modal));
      await peer.evaluate(`Object.assign(auditComputer,{version:3,active:false,authorization:null})`);
      hub.runner.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed',version:3});
      await peer.wait('!'+visible(bar));
    }finally{
      await first.escape();
      await first.evaluate(`restoreAuditFetch?.();api('/plugins/computer-use','PATCH',{enabled:false}).then(result=>StarportPluginSlots.receive(result.manifest))`);
      await peer.close();
      await arrive(first,defaultOrder);
    }
  });

  for(const mode of ['pending','failed']){
    await t.test(`the window selector keeps emergency stop and refresh available with enumeration ${mode}`,async()=>{
      const target=hub.store.newChat({provider:'codex',title:'窗口枚举验收',workspace:folder,world_visible:false});
      const modal='#action-dialog .sp-computer-stop',refresh='#action-dialog .sp-computer-refresh';
      await first.evaluate(`openChat(${q(target.id)})`);
      await first.wait(`state.chat?.id===${q(target.id)}`);
      try{
        await first.evaluate(`(() => {
          const original=globalThis.fetch;
          const status={version:1,active:true,supported:true,installed:true,driverVersion:'6.0.0',target:{supported:true},
            authorization:{chatId:${q(target.id)},title:'Audit Window'}};
          const pending=new Set();
          globalThis.auditEnumeration={calls:0,stops:0,retryOk:false,status};
          globalThis.fetch=async(path,options)=>{
            if(path==='/api/computer-use/stop'){
              auditEnumeration.stops++;
              Object.assign(status,{version:status.version+1,active:false,authorization:null});
              return Response.json({...status,notice:'已撤销权限'});
            }
            if(path==='/api/computer-use'){
              const {action}=JSON.parse(options.body);
              if(action==='windows'){
                auditEnumeration.calls++;
                if(auditEnumeration.retryOk)return Response.json({...status,windows:[
                  {application:'notepad',title:'Window after retry',selectionToken:'fixture'}
                ]});
                if(${q(mode)}==='failed')return Response.json({error:'process_timeout'},{status:409});
                return new Promise(resolve=>pending.add(resolve));
              }
              return Response.json(status);
            }
            return original(path,options);
          };
          globalThis.restoreEnumerationFetch=()=>{
            globalThis.fetch=original;
            for(const resolve of pending)resolve(Response.json(status));
          };
        })()`);
        await first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:true}).then(result=>StarportPluginSlots.receive(result.manifest))`);
        await first.wait(visible('[data-plugin-slot="composer-bar"] .sp-computer-stop'));
        await click('#add-context');
        await first.wait(visible('#add-computer-use'));
        await click('#add-computer-use');
        const message=mode==='failed'?'无法加载窗口，请刷新重试。':'正在加载窗口…';
        await first.wait(`auditEnumeration.calls===1 && ${node('#action-dialog [role="status"]')}?.textContent===${q(message)}
          && ${visible(modal)} && ${visible(refresh)}`);
        await first.evaluate(`globalThis.enumerationStop=${node(modal)}`);
        if(mode==='failed'){
          await first.evaluate('auditEnumeration.retryOk=true');
          await click(refresh);
          await first.wait(`auditEnumeration.calls===2 && ${node('#action-dialog')}.textContent.includes('Window after retry')`);
        }else{
          await first.evaluate('Object.assign(auditEnumeration.status,{version:2,active:false})');
          hub.runner.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed',version:2});
          await first.wait('!'+visible(modal));
          await first.evaluate('Object.assign(auditEnumeration.status,{version:3,active:true})');
          hub.runner.broadcast('plugin-event',{pluginId:'computer-use',type:'computer-use-changed',version:3});
          await first.wait(visible(modal));
        }
        assert.equal(await first.evaluate(`enumerationStop===${node(modal)} && ${visible(modal)}`),true);
        await click(modal);
        await first.wait(`auditEnumeration.stops===1 && ${node('#action-dialog')}.open && !${visible(modal)}`);
        assert.equal(await first.evaluate('auditEnumeration.calls'),mode==='pending'?1:2);
      }finally{
        await first.escape();
        await first.evaluate(`globalThis.restoreEnumerationFetch?.();api('/plugins/computer-use','PATCH',{enabled:false}).then(result=>StarportPluginSlots.receive(result.manifest))`);
        await arrive(first,defaultOrder);
      }
    });
  }

  await t.test('drawing surfaces require a fresh local check and matching target in the window selector',async()=>{
    const box='#action-dialog .sp-computer-dialog',options=box+' .sp-computer-options';
    const grant=box+' .sp-computer-policy:last-of-type input';
    const choice=token=>`[...document.querySelectorAll(${q(options+' button')})].find(el=>el.textContent.endsWith(${q(token==='canvas'?'Local drawing':'Text only')}))`;
    const plugin=enabled=>first.evaluate(`api('/plugins/computer-use','PATCH',{enabled:${enabled}}).then(result=>StarportPluginSlots.receive(result.manifest))`);
    await first.evaluate(`(() => {
      const original=globalThis.fetch;
      globalThis.canvasChecks=[];
      globalThis.fetch=async (path,options)=>{
        if(path!=='/api/computer-use')return original(path,options);
        const req=JSON.parse(options.body);
        const status={version:1,supported:true,installed:true,driverVersion:'6.0.0',target:{supported:true,observation:'image'}};
        if(req.action==='windows')status.windows=[
          {application:'notepad',title:'Text only',selectionToken:'text'},
          {application:'drawing',title:'Local drawing',selectionToken:'canvas',canvasOption:true}];
        if(req.action==='authorize')canvasChecks.push([req.selectionToken,req.allowCanvas===true]);
        return Response.json(status);
      };
      globalThis.restoreCanvasFetch=()=>{globalThis.fetch=original;};
    })()`);
    try{
      await plugin(true);
      for(const token of ['text','canvas','canvas']){
        await click('#add-context');
        await first.wait(visible('#add-computer-use'));
        await click('#add-computer-use');
        await first.wait(visible(grant)+' && '+node(box)+".textContent.includes('增强静态画布') && "+"!!"+choice(token));
        assert.equal(await first.evaluate(node(grant)+'.checked'),false);
        if(await first.evaluate('canvasChecks.length')!==1)await first.evaluate(node(grant)+'.click()');
        await first.evaluate(choice(token)+'.click()');
        await first.wait('!'+node('#action-dialog')+'.open');
      }
      assert.deepEqual(await first.evaluate('canvasChecks'),[['text',false],['canvas',false],['canvas',true]]);
    }finally{
      if(await first.evaluate(node('#action-dialog')+'.open'))await first.escape();
      await first.evaluate('restoreCanvasFetch()');
      await plugin(false);
      await arrive(first,defaultOrder);
    }
  });

  await t.test('short press opens the timer and a drag moves the full plugin group without clicking', async () => {
    await click(button('focus-timer'));
    await first.wait(visible(popover));
    await first.escape();
    await first.wait('!' + visible(popover));
    const end = await startDrag('music', 'latex', .25);
    await shot('01-drag');
    assert.deepEqual(await first.evaluate(domOrder), defaultOrder);
    await mouse('mouseReleased', end);
    await first.wait(isOrder(reordered));
    await assertSaved(reordered);
    assert.equal(await first.evaluate('StarportMusic.isOpen()'), false);
    await first.call('Page.reload');
    await arrive(first, reordered);
  });

  await t.test('Escape and leaving the topbar cancel without opening the dragged action', async () => {
    const end = await startDrag('focus-timer', 'music', .25);
    await first.escape();
    await mouse('mouseMoved', await centre(button('focus-timer')));
    await mouse('mouseReleased', await centre(button('focus-timer')));
    assert.equal(await first.evaluate(visible(popover)), false);
    await startDrag('focus-timer', 'music', .25);
    await mouse('mouseMoved', { x: end.x, y: 100 });
    await mouse('mouseMoved', end);
    await mouse('mouseReleased', end);
    assert.equal(await first.evaluate(visible(marker)), false);
    assert.deepEqual(await first.evaluate(domOrder), reordered);
    await assertSaved(reordered);
  });

  await t.test('a touch drag moves both buttons of the same plugin together', async () => {
    await first.evaluate(`(() => {
      const extra = document.createElement('button');
      extra.id = 'toolbar-test-extra';
      extra.className = 'icon-button';
      extra.textContent = '+';
      ${node(plugin('focus-timer'))}.append(extra);
    })()`);
    const point = await centre('#toolbar-test-extra');
    const end = await centre(button('music'), .25);
    const touch = (type, touchPoints) => first.call('Input.dispatchTouchEvent', { type, touchPoints });
    await first.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await touch('touchStart', [point]);
    await touch('touchMove', [end]);
    await first.wait(visible(marker));
    await touch('touchEnd', []);
    const moved = ['focus-timer', 'music', 'latex', 'citation-check'];
    await first.wait(isOrder(moved));
    assert.equal(await first.evaluate(`${node('#toolbar-test-extra')}.closest('[data-plugin-id]').dataset.pluginId`), 'focus-timer');
    await assertSaved(moved);
    await first.call('Emulation.setTouchEmulationEnabled', { enabled: false });
    await first.evaluate(`${node('#toolbar-test-extra')}.remove()`);
    await mouse('mouseReleased', await startDrag('focus-timer', 'citation-check', .75));
    await first.wait(isOrder(reordered));
  });

  await t.test('mouse and keyboard menus use the theme and close on Escape, scroll or an outside press', async () => {
    await click('#notify-toggle', 'right');
    assert.equal(await first.evaluate(visible(menu)), false);
    await first.evaluate("StarportTheme.set('light')");
    await click(button('citation-check'), 'right');
    await first.wait(visible(menu));
    assert.equal(await first.evaluate(node(menu + ' button') + '.textContent'), '停用');
    await shot('02-context-light');
    await first.evaluate("document.dispatchEvent(new Event('scroll'))");
    assert.equal(await first.evaluate(visible(menu)), false);
    await first.evaluate(`${node(button('citation-check'))}.focus(); StarportTheme.set('deep-space')`);
    await key('F10', 'F10', 121, 8);
    await first.wait(visible(menu));
    await shot('03-context-dark');
    await first.escape();
    assert.equal(await first.evaluate(`document.activeElement === ${node(button('citation-check'))}`), true);
    await key('ContextMenu', 'ContextMenu', 93);
    await first.wait(visible(menu));
    await click('#chat-title', 'left');
    assert.equal(await first.evaluate(visible(menu)), false);
  });

  const switchFor = id => `[data-plugin-switch="${id}"]`;
  const checked = (id, value) => `${node(switchFor(id))}?.getAttribute('aria-checked') === '${value}'`;
  await t.test('disabling updates the other window and its open settings; settings restores the saved position', async () => {
    second = await first.newWindow();
    await second.viewport(1440, 900);
    await second.call('Page.navigate', { url: origin });
    await arrive(second, reordered);
    await second.evaluate("StarportSettings.open('plugins')");
    await second.wait(checked('citation-check', true));
    await first.call('Page.bringToFront');
    await click(button('citation-check'), 'right');
    await click(menu + ' button');
    await first.wait(`!${node(plugin('citation-check'))}`);
    await first.wait(`document.querySelector('#toast').textContent.includes('可在设置里重新开启')`);
    await shot('04-disabled');
    await second.wait(`!${node(plugin('citation-check'))} && ${checked('citation-check', false)}`);
    await second.click(switchFor('citation-check'));
    await second.wait(checked('citation-check', true));
    await first.wait(isOrder(reordered));
    await second.evaluate("document.querySelector('#settings-dialog').close()");
    await first.call('Page.bringToFront');
  });

  await t.test('overflow follows the saved order, folds a two-button plugin together and supports disable', async () => {
    const proxy = '#desktop-topbar-menu button';
    await first.evaluate(`(() => {
      const testButton = document.createElement('button');
      testButton.className = 'icon-button';
      testButton.id = 'toolbar-test-extra';
      testButton.textContent = 'Test';
      ${node(plugin('focus-timer'))}.append(testButton);
      document.querySelector('#chat-title').textContent = '长对话标题 '.repeat(35);
    })()`);
    await first.viewport(1024, 768);
    await first.wait(`${node(button('music'))}.hasAttribute('data-toolbar-folded')`);
    await first.click('#desktop-topbar-more');
    const items = await first.evaluate(`[...document.querySelectorAll(${q(proxy)})].map(
      item => item.source.closest('[data-plugin-id]')?.dataset.pluginId).filter(Boolean)`);
    assert.deepEqual(items, [...reordered, 'focus-timer']);
    await key('F10', 'F10', 121, 8);
    await first.wait(visible(menu));
    await first.escape();
    assert.equal(await first.evaluate(visible('#desktop-topbar-menu')), true);
    await click(proxy + '[aria-label="音乐播放器"]', 'right');
    await first.wait(visible(menu));
    await click(menu + ' button');
    await first.wait(`${node(button('music'))}.hidden`);
    assert.equal(await first.evaluate("api('/music/library').then(() => true)"), true);
    await first.viewport(390, 820, true);
    await first.click('#mobile-topbar-more');
    assert.equal(await first.evaluate(visible('#mobile-topbar-menu button:has([data-i18n="音乐播放器"])')), false);
    await first.escape();
  });

  await t.test('an isolated backend restart preserves both order and disabled state', async () => {
    await hub.close();
    hub = startHub();
    await listen();
    await first.viewport(1440, 900);
    await first.call('Page.navigate', { url: origin });
    await arrive(first, reordered);
    await assertSaved(reordered);
    assert.equal(await first.evaluate(node(button('music')) + '.hidden'), true);
    await first.evaluate("StarportSettings.open('plugins')");
    await first.wait(checked('music', false));
    await first.click(switchFor('music'));
    await first.wait(visible(button('music')));
    await assertSaved(reordered);
  });
});
