import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { Store } from '../src/storage.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

test('Edge verifies the companion welcome, chat gear inheritance and composer', { skip: !existsSync(edge), timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-welcome-edge-'));
  const output = join(dir, 'screenshots');
  await mkdir(output, { recursive: true });
  const connected = new Set();
  const signedOut = new Set();
  const registry = {
    list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: connected.has(p.id) || signedOut.has(p.id),
      ...p.id === 'ollama' ? {version:connected.has(p.id) ? '1' : '', hasModels:connected.has(p.id)} : {loggedIn:connected.has(p.id)} })),
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    record() {}
  };
  const complete = async ({ emit }) => emit({ type: 'replace', text: 'Fixture reply' });
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry,
    seedBuiltinWorkbenchCompanions: true, implementations: { codex: complete, claude: complete } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  assert.notEqual(new URL(origin).port, '3210');
  assert.deepEqual((await hub.plugins.queue).failed, []);
  const request = async (path, method = 'GET', body) => {
    const res = await fetch(origin + '/api/' + path, {
      method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.ok(res.ok, await res.clone().text());
    return res.json();
  };
  const { store, workflows } = hub;
  const first = workflows.companion('default_chatgpt');
  assert.ok(first);
  assert.deepEqual(first.gears, []);
  const longName = 'A very long gear for reviewing research drafts';
  const presets = [
    { id: 'short', name: 'Sol', provider: 'codex', model: 'gpt-5', effort: 'high' },
    { id: 'long', name: longName, provider: 'codex', model: 'gpt-5.2', effort: 'low' }
  ];
  const q = JSON.stringify;
  browser = await startEdge(join(dir, 'profile'));
  const { call, evaluate, click, wait, viewport, screenshot, escape } = browser;
  const count = selector => evaluate('document.querySelectorAll(' + q(selector) + ').length');
  const card = id => '#welcome-providers [data-companion-id="' + id + '"]';
  const pill = selector => 'document.querySelector("#composer-provider ' + selector + '")';
  const key = async (name, code, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
    }
  };
  const row = id => '#sidebar-companion-list [data-companion-id="' + id + '"] .room-member-main';
  const gearDialog = '#agent-desk-dialog[open]';
  const saveGear = async (name, model) => {
    await wait('!!document.querySelector(' + q(gearDialog) + ')');
    await evaluate(`(() => {
      const dialog = document.querySelector(${q(gearDialog)});
      const input = dialog.querySelector('input[name="gearName"]');
      input.value = ${q(name)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const modelId = ${q(model || '')};
      if (!modelId) return;
      const [provider, model] = dialog.querySelectorAll('.companion-gear-fields select');
      provider.value = 'codex';
      provider.dispatchEvent(new Event('change', { bubbles: true }));
      model.value = '__custom__';
      model.dispatchEvent(new Event('change', { bubbles: true }));
      const custom = dialog.querySelector('.companion-gear-fields input[aria-label="模型 ID"]');
      custom.value = modelId;
      custom.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click(gearDialog + ' button[type="submit"]');
    await wait('!document.querySelector(' + q(gearDialog) + ')', 'Gear editor did not save ' + name);
  };
  const assertSelection = async (id, gearName) => {
    await wait(pill('.composer-provider-gear') + '?.textContent === ' + q(gearName));
    await wait('document.querySelector(' + q(row(id)) + ')?.getAttribute("aria-pressed") === "true"');
    assert.equal(await evaluate('document.querySelector(' + q(card(id) + ' .welcome-companion-pick') + ')?.getAttribute("aria-pressed")'), 'true');
  };
  const paint = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const settleTheme = async () => {
    await paint();
    await evaluate('Promise.allSettled(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished))');
  };
  const picture = async file => { await paint(); await screenshot(join(output, file)); };
  const textOf = selector => 'document.querySelector(' + q(selector) + ')?.textContent.trim()';
  const assertText = (selector, text) => wait(textOf(selector) + ' === ' + q(text));
  const pendingLabel = '.welcome-companion-card.pending .welcome-companion-waiting';
  const createCompanion = '.welcome-connection-links button:nth-child(1)';
  const connectTool = '.welcome-connection-links button:nth-child(2)';
  const defaultOrder = workflows.workbenchOrder();
  assert.equal(defaultOrder.length, 10);
  assert.equal(defaultOrder.at(-1), 'default_codebuddy');
  const assertCards = async (order, ready, label, labels = {}) => {
    const cards = await evaluate(`[...document.querySelectorAll('.welcome-companion-grid > .welcome-companion-card')]
      .map(card => [card.dataset.companionId, card.classList.contains('pending'),
        card.querySelector('.welcome-companion-waiting')?.textContent ?? null,
        !!card.querySelector('.welcome-companion-gear')])`);
    assert.deepEqual(cards, order.map(id => [id, !ready.includes(id), ready.includes(id) ? null : labels[id] || label, ready.includes(id)]));
    assert.equal(await count('#welcome-providers details'), 0);
    assert.equal(await count('.welcome-companion-grid'), 1);
  };
  const assertGrid = async (width, height) => {
    await viewport(width, height);
    await paint();
    const metrics = await evaluate(`(() => {
      const grid = document.querySelector('.welcome-companion-grid');
      const cards = [...grid.children].map(card => card.getBoundingClientRect());
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        rows: new Set(cards.map(card => card.top)).size,
        cardHeights: new Set(cards.map(card => card.height)).size,
        fits: document.documentElement.scrollWidth <= innerWidth && cards.every(card => card.left >= 0 && card.right <= innerWidth),
        labelsFit: [...grid.querySelectorAll(${q(pendingLabel)})].every(label => label.scrollWidth <= label.clientWidth)
      };
    })()`);
    const columns = width === 390 ? 2 : 3;
    assert.deepEqual(metrics, { columns, rows: Math.ceil(defaultOrder.length / columns), cardHeights: 1,
      fits: true, labelsFit: true }, width + '×' + height);
  };
  const reviewDir = process.env.STARPORT_WELCOME_REVIEW_DIR;
  const reviewShot = async name => {
    if (!reviewDir) return;
    await settleTheme();
    const file = resolve(reviewDir, name + '.png');
    await screenshot(file);
    const clip = await evaluate(`(() => {
      const r = document.querySelector('.setup-dialog[open]')?.getBoundingClientRect();
      if (r && r.left > 24) return {x:r.left-24,y:r.top-24,width:r.width+48,height:r.height+48,scale:2};
    })()`);
    if (clip) {
      const {data} = await call('Page.captureScreenshot',{format:'png',fromSurface:true,clip});
      await writeFile(resolve(reviewDir,name+'-detail.png'), Buffer.from(data,'base64'));
    }
    t.diagnostic(file);
  };
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (window === top) {
      const original = console.error;
      console.error = (...args) => {
        const errors = JSON.parse(sessionStorage.getItem('starport-test-console-errors') || '[]');
        errors.push(args.map(String).join(' '));
        sessionStorage.setItem('starport-test-console-errors', JSON.stringify(errors));
        original.apply(console, args);
      };
    }
  ` });
  await viewport(1440, 950);
  await call('Page.navigate', { url: origin });
  await wait('typeof state !== "undefined" && globalThis.StarportWorkflows?.status === "ready" && !!document.querySelector(".welcome-companion-grid")');
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="port"]');
  await wait('!document.querySelector(".first-theme-dialog[open]")');
  await evaluate('applyLanguage("zh")');
  await assertText('#welcome h1', '选一位伙伴，开始新对话');
  await assertCards(defaultOrder, [], '去接入');
  assert.equal(await evaluate('currentId()'), null);
  assert.equal(await evaluate('$("#welcome-setup-intro").hidden'), false);
  await assertText(createCompanion, '创建新伙伴');
  await assertText(connectTool, '使用其他工具');
  assert.equal(await count('.welcome-connection-links button'), 2);
  const setupIds = Object.keys(PROVIDERS);
  const avatarFilter = id => evaluate('getComputedStyle(document.querySelector(' + q(card(id) + ' .room-avatar') + ')).filter');
  assert.notEqual(await avatarFilter('default_claude'), 'none');
  signedOut.add('claude');
  await evaluate('refreshList()');
  await wait('!!document.querySelector(' + q(card('default_claude') + '[data-readiness=login]') + ')');
  await assertCards(['default_claude', ...defaultOrder.filter(id => id !== 'default_claude')], [], '去接入', { default_claude: '去登录' });
  signedOut.clear();
  await evaluate('refreshList()');
  await wait('!document.querySelector(' + q(card('default_claude') + '.installed') + ')');
  assert.deepEqual(await evaluate(`[
    { installed:true, loggedIn:false, verification:{ok:true} },
    { installed:true, status:'check-failed', loggedIn:true },
    { installed:true, status:'installed', version:'1', id:'ollama', hasModels:false },
    { installed:true, status:'installed', version:'1', id:'ollama', hasModels:true },
    { installed:true, loggedIn:true, retired:true },
    { installed:true, status:'installed', version:'1', custom:true },
    { installed:true, status:'installed', version:'1', id:'mcode' },
    { installed:true, verification:{ok:true} }
  ].map(StarportSetup.connected)`), [false,false,false,true,false,true,false,true]);
  await evaluate('applyLanguage("en"); StarportTheme.set("sea")');
  for (const width of [320, 600, 850, 1280, 1281, 1282, 1440, 1920, 390]) {
    await viewport(width, 850);
    await paint();
    assert.ok(await evaluate(`[...document.querySelectorAll('.welcome-companion-card, #welcome')].every(el => el.scrollWidth <= el.clientWidth + 1)`), 'Setup fits at ' + width);
  }
  await settleTheme();
  if (reviewDir) await mkdir(reviewDir, { recursive: true });
  await reviewShot('sea-en-390x850-zero-ready');
  const buttonBounds = await evaluate(`(() => {
    const button = document.querySelector(${q(connectTool)});
    const r = button.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.bottom - 2);
    return { top: r.top, bottom: r.bottom, welcomeBottom: document.querySelector('#welcome').getBoundingClientRect().bottom,
      hit: hit?.id || hit?.className, hittable: button.contains(hit) };
  })()`);
  assert.ok(buttonBounds.top >= 0 && buttonBounds.bottom <= buttonBounds.welcomeBottom && buttonBounds.hittable,
    JSON.stringify(buttonBounds));
  await assertText(connectTool, 'Use other tools');
  await viewport(1440, 950);
  await evaluate('applyLanguage("zh"); StarportTheme.set("port")');
  await picture('welcome-empty-spaceport.png');
  await reviewShot('port-zh-zero');
  await evaluate('StarportTheme.set("light")');
  await reviewShot('light-zh-zero');
  await evaluate('StarportTheme.set("deep-space")');
  await reviewShot('deep-space-zh-zero');
  // Keep the production catalog. Stub only the local probes, never the UI.
  await evaluate(`(() => {
    window.realFetch = window.fetch;
    window.launches = [];
    window.setupState = {};
    window.fetch = (url, options) => {
      if (['launch','prepare','environment'].some(op=>url==='/api/providers/setup/'+op)) launches.push(url);
      if (url === '/api/providers/setup/check') {
        const {id} = JSON.parse(options.body);
        return Promise.resolve(Response.json({...provider(id),...setupState[id]}));
      }
      return realFetch(url, options);
    };
  })()`);
  const primary = '.setup-dialog[open] .primary-button';
  const recheck = '.setup-dialog .setup-probe';
  const guideState = expected => wait(`document.querySelector('.setup-dialog[open]')?.dataset.state === '${expected}' &&
    !document.querySelector('.setup-dialog .setup-probe:disabled')`);
  const openGuide = async id => {
    const comp = defaultOrder.find(companionId => workflows.companion(companionId).provider === id);
    if (comp) {
      await click(card(comp) + ' .welcome-companion-pick');
    } else {
      await click(connectTool);
      await wait('!!document.querySelector("#settings-dialog[open] #connection-list [data-provider=' + id + '] .setup-actions")');
      await click('#connection-list [data-provider=' + id + '] .setup-actions');
    }
    await guideState('missing');
  };
  for (const id of setupIds) {
    await openGuide(id);
    assert.equal(await count('.setup-dialog .setup-steps, .setup-dialog code'),0);
    assert.equal(await count('.setup-dialog a.primary-button[href^="https://"][target="_blank"]'),1);
    if (id === 'codex') {
      await reviewShot('deep-space-install');
      await evaluate('StarportTheme.set("port")');
      await reviewShot('port-install');
    }
    if (id === 'deepseek') {
      await evaluate('StarportTheme.set("sea")');
      await reviewShot('sea-install');
      await evaluate('setupState.deepseek = {installed:true,loggedIn:null,version:"1.0.0"}');
      await click(recheck);
      await guideState('pending');
      await assertText(primary,'选择模型');
      assert.equal(await evaluate('provider("deepseek").verification?.ok === true'),false);
      assert.equal(await count('.setup-services li'),2);
      assert.equal(await evaluate('document.querySelector(".setup-hint").textContent.includes("API Key")'),false);
      await reviewShot('deepseek-connect');
      for (const width of [320,390,430]) {
        await viewport(width,850);
        await paint();
        assert.ok(await evaluate(`[...document.querySelectorAll('.setup-dialog[open], .setup-dialog .dialog-footer, .setup-dialog .dialog-body')]
          .every(el => el.scrollWidth <= el.clientWidth + 1)`));
        if (width === 430) await reviewShot('deepseek-430');
      }
      await viewport(1440,950);
      await evaluate('setupState.deepseek = {installed:false,version:""}');
      await click(recheck);
      await guideState('missing');
    }
    await escape();
    await evaluate('document.querySelector("#settings-dialog[open]")?.close()');
  }
  await evaluate('setupState.deepseek = {installed:true,status:"installed",version:"1.0.0",loggedIn:null}');
  for (const [service, keyRequired] of [['deepseek-account',false],['deepseek-official',true]]) {
    await evaluate(`StarportSetup.open('deepseek',{origin:'gear',selection:{model:'flash',service:${q(service)}}})`);
    await guideState('pending');
    assert.equal(await evaluate('document.querySelector(".setup-hint").textContent.includes("API Key")'),keyRequired);
    assert.equal(await count('.setup-hint a[href="https://platform.deepseek.com/api_keys"]'),keyRequired ? 1 : 0);
    await escape();
  }
  await evaluate('setupState.deepseek = {installed:false,status:"missing",version:""}');
  // Check that missing and connected never share a signal color on any theme.
  await openGuide('claude');
  const dot = () => evaluate('getComputedStyle(document.querySelector(".setup-result"),"::before").backgroundColor');
  for (const theme of ['sea','port','deep-space','light']) {
    await evaluate('StarportTheme.set('+q(theme)+')');
    await settleTheme();
    const missingDot = await dot();
    await reviewShot(theme+'-missing');
    for (const [key,patch] of [
      ['pending',{installed:true,status:'installed',version:'2.1.0',loggedIn:null}],
      ['connected',{verification:{ok:true}}],
      ['login',{loggedIn:false}],
      ['error',{status:'check-failed',error:'Git Bash not found'}],
      ['missing',{installed:false,status:'missing',version:'',verification:null,error:''}]
    ]) {
      await evaluate('setupState.claude='+q(patch));
      await click(recheck);
      await guideState(key);
      if (key === 'connected') assert.notEqual(await dot(), missingDot);
      if (key === 'error') {
        assert.equal(await count('.setup-hint a[href^="https://git-scm.com/"]'),1);
        await assertText(card('default_claude') + ' .welcome-companion-waiting', '重新检测');
      }
      if (key === 'pending' || key === 'error') await reviewShot(theme+'-'+key);
    }
  }
  await escape();
  // A focus event while an old check is in flight must trigger a fresh check.
  await evaluate(`(() => {
    window.fastProbe = window.fetch;
    window.fetch = (url, options) => {
      if (url !== '/api/providers/setup/check') return fastProbe(url,options);
      window.fetch = fastProbe;
      return new Promise(resolve => {
        window.finishProbe = () => resolve(Response.json(provider('kimi')));
      });
    };
  })()`);
  await click(card('default_kimi') + ' .welcome-companion-pick');
  await wait('!!window.finishProbe');
  assert.equal(await evaluate('document.querySelector(".setup-dialog").dataset.state'),'checking');
  await evaluate(`(async () => {
    setupState.kimi = {installed:true,loggedIn:null};
    window.dispatchEvent(new Event('focus'));
    await new Promise(done => setTimeout(done,300));
    finishProbe();
  })()`);
  await guideState('pending');
  await evaluate('setupState.kimi = {installed:false,loggedIn:false}');
  await click(recheck);
  await guideState('missing');
  await escape();
  await evaluate('setupState.opencode = {missingCommand:"/old/opencode",status:"missing"}');
  await openGuide('opencode');
  assert.equal(await evaluate('document.querySelector(".setup-path input").value'),'/old/opencode');
  assert.equal(await evaluate('document.querySelector(".setup-path").open'),true);
  await escape();
  await evaluate('document.querySelector("#settings-dialog[open]")?.close()');
  await openGuide('ollama');
  for (const [key,patch] of [
    ['offline',{installed:true}], ['empty',{version:'1',hasModels:false}],
    ['pending',{hasModels:true}], ['connected',{verification:{ok:true}}],
    ['error',{status:'check-failed',error:'probe failed'}],
    ['missing',{installed:false,status:'missing',version:'',verification:null}]
  ]) {
    await evaluate('setupState.ollama = '+q(patch));
    await click(recheck);
    await guideState(key);
  }
  await escape();
  await evaluate('document.querySelector("#settings-dialog[open]")?.close(); StarportTheme.set("light")');
  await click(connectTool);
  await wait('!!document.querySelector("#settings-dialog[open]")');
  await wait('document.querySelectorAll("#connection-list .setup-actions").length === ' + setupIds.length);
  await assertText('#settings-tab-connections','AI接入');
  assert.equal(await count('#settings-general #export-all, #settings-general .about'),2);
  await reviewShot('settings-setup');
  await click('#connection-list [data-provider=claude] .setup-actions');
  await guideState('missing');
  await click('.setup-path summary');
  await evaluate('document.querySelector(".setup-path input").value="unfinished"');
  await click(recheck);
  await guideState('missing');
  assert.equal(await evaluate('document.querySelector(".setup-path input").value'),'unfinished');
  await evaluate('document.querySelector(".setup-path input").value=""');
  await reviewShot('light-path');
  await evaluate(`(() => {
    window.fetch = (url, options) => {
      if (url !== '/api/providers/setup/path' || options.method !== 'POST') return fastProbe(url,options);
      window.savedPath=JSON.parse(options.body);
      const {id,...configured} = savedPath;
      const active = configured.command ? configured : {command:'/automatic/claude',prefixArgs:[]};
      return Promise.resolve(Response.json({...provider(id),installed:true,status:'installed',loggedIn:false,
        paths:{configured:configured.command ? configured : null,active,programs:[
          {command:'/automatic/claude',prefixArgs:[],path:'/automatic/claude',active:!configured.command},
          {command:'/other/claude',prefixArgs:[],path:'/other/claude',active:configured.command === '/other/claude'}
        ]}}));
    };
    document.querySelector(".setup-path input").value='"/custom tools/claude"';
  })()`);
  await click('.setup-path button');
  await guideState('login');
  assert.deepEqual(await evaluate('savedPath'),{id:'claude',command:'/custom tools/claude',prefixArgs:[]});
  await click('.setup-programs summary');
  assert.equal(await evaluate('document.querySelector(".setup-programs .sp-mono").textContent'),'/custom tools/claude');
  await click('.setup-programs .setup-program-choice[title="/other/claude"]');
  await guideState('login');
  assert.equal(await evaluate('savedPath.command'),'/other/claude');
  await click('.setup-programs .room-text-action');
  await guideState('login');
  assert.equal(await evaluate('savedPath.command'),'');
  await evaluate('window.fetch=fastProbe; setupState.claude={installed:false,status:"missing",command:""}');
  await click(recheck);
  await guideState('missing');
  await escape();
  await evaluate('document.querySelector("#settings-dialog").close(); StarportTheme.set("sea")');
  await openGuide('codex');
  await evaluate('setupState.codex = {installed:true,loggedIn:false,version:"0.178.0"}; window.dispatchEvent(new Event("focus"))');
  await guideState('login');
  await assertText(primary,'登录指南');
  await reviewShot('sea-login');
  connected.add('codex');
  await evaluate('setupState.codex.loggedIn = true');
  await click(recheck);
  await guideState('pending');
  await assertText(primary,'选择模型');
  assert.equal(await evaluate('launches.length'),0);
  await evaluate('window.fetch = realFetch');
  await click('.setup-dialog .primary-button');
  await wait('!!document.querySelector(' + q(gearDialog) + ')');
  assert.deepEqual(workflows.companion(first.id).gears, []);
  assert.equal(await evaluate('document.querySelector(".companion-gear-fields select[aria-label=模型]").value'), '');
  await click(gearDialog + ' button[type="submit"]');
  assert.deepEqual(workflows.companion(first.id).gears, []);
  await saveGear('First', 'gpt-5');
  await evaluate('refreshList()');
  await wait(pill('.composer-provider-name') + '?.textContent === "ChatGPT"');
  await assertText('#welcome h1', '选一位伙伴，开始新对话');
  await assertText(connectTool, '使用其他工具');
  await assertCards(defaultOrder, [first.id], '去接入');
  assert.equal(workflows.companion(first.id).gears.length, 1);
  assert.deepEqual(store.setting('world.activatedCompanions', []), []);
  await evaluate('applyLanguage("en"); StarportTheme.set("sea")');
  for (const width of [390, 600, 1280, 1281, 1282, 1440, 1920]) await assertGrid(width, 850);
  await assertCards(defaultOrder, [first.id], 'Connect');
  if (reviewDir) {
    await assertGrid(390, 850);
    await reviewShot('sea-en-390x850-one-ready');
    await assertGrid(1280, 688);
    await wait('document.querySelector("#companion-portrait-img")?.naturalWidth > 0');
    await reviewShot('sea-en-1280x688');
    await evaluate('applyLanguage("zh")');
    for (const theme of ['sea', 'port', 'deep-space', 'light']) {
      await evaluate('StarportTheme.set(' + q(theme) + ')');
      await reviewShot(theme + '-zh-1280x688');
    }
    await assertGrid(1440, 900);
    await evaluate('StarportTheme.set("sea")');
    await reviewShot('sea-zh-1440x900');
  }
  await viewport(1440, 950);
  await evaluate('applyLanguage("zh")');

  connected.add('claude');
  await evaluate('refreshList()');
  const claude = await request('companions/default_claude', 'PATCH', {gears:[
    {id:'claude',provider:'claude',name:'Claude Code',model:'claude-sonnet-4-6',effort:''}
  ]});
  const placeholder = { id: 'default', name: '默认档', provider: 'codex', model: '', effort: '' };
  // Simulate an upgrade from a version that created a blank default on detection.
  store.db.prepare("UPDATE companions SET data=json_set(data,'$.gears',json(?),'$.model','') WHERE id=?")
    .run(JSON.stringify([placeholder]), first.id);
  await evaluate("StarportWorkflows.load({fresh:true});");
  const firstGearLabel = card(first.id) + ' .welcome-companion-gear';
  const pendingGear = card(first.id) + ' .welcome-companion-waiting';
  await assertText(card(claude.id) + ' .welcome-companion-gear', 'Claude Code');
  await assertText(pendingGear, '请选择模型');
  await click(card(first.id) + ' .welcome-companion-pick');
  await wait('!!document.querySelector(' + q(gearDialog) + ')');
  await evaluate('StarportUI.closeDialog()');
  for (const theme of ['port', 'sea', 'deep-space']) {
    await evaluate('StarportTheme.set(' + q(theme) + ')');
    await settleTheme();
    assert.ok(await evaluate(`[...document.querySelectorAll('.welcome-companion-grid.ready .welcome-companion-gear > span:first-child')]
      .every(label => label.scrollWidth <= label.clientWidth)`), theme);
  }
  await click(createCompanion);
  await wait(`document.querySelector(${q(gearDialog)})?.textContent.includes('新建伙伴')`);
  assert.equal(await count('#settings-dialog[open]'), 0);
  await evaluate('StarportUI.closeDialog()');
  if (process.env.STARPORT_WELCOME_SCREENSHOT) {
    const configured = { ...claude.gears[0], name: 'Sonnet', model: 'claude-sonnet-4-6' };
    await request('companions/' + claude.id, 'PATCH', { gears: [configured] });
    await assertText(card(claude.id) + ' .welcome-companion-gear', 'Sonnet');
    await evaluate('StarportTheme.set("sea")');
    await settleTheme();
    await screenshot(process.env.STARPORT_WELCOME_SCREENSHOT);
    await request('companions/' + claude.id, 'PATCH', { gears: claude.gears });
    await assertText(card(claude.id) + ' .welcome-companion-gear', 'Claude Code');
  }
  await assertCards([claude.id, ...defaultOrder.filter(id => id !== claude.id)], [claude.id], '去接入', { [first.id]: '请选择模型' });
  await viewport(390, 850);
  await evaluate('applyLanguage("en")');
  await assertText(pendingGear, 'Select a model');
  await assertText(createCompanion, 'Create new companion');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await viewport(1440, 950);
  await evaluate('applyLanguage("zh")');
  await assertText(pendingGear, '请选择模型');
  await click(pendingGear);
  await wait(`!!document.querySelector(${q(gearDialog + ' input[name="gearName"]')})`);
  assert.equal(await evaluate('document.querySelector(' + q(gearDialog + ' input[name="gearName"]') + ').value'), '');
  assert.equal(await count('.gear-actions-menu'), 0);
  // Installation from a gear editor must not replace the editor or reset its draft.
  await evaluate(`(() => {
    const dialog = document.querySelector('#agent-desk-dialog');
    const [provider, model] = dialog.querySelectorAll('.companion-gear-fields select');
    provider.value = 'kimi';
    provider.dispatchEvent(new Event('change',{bubbles:true}));
    model.value = '__custom__';
    model.dispatchEvent(new Event('change',{bubbles:true}));
    for (const [input,value] of [[dialog.querySelector('[aria-label="模型 ID"]'),'private-model'],
      [dialog.querySelector('[name=gearName]'),'unfinished']]) {
      input.value=value;
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    window.fetch = (url, options) => {
      if (url === '/api/providers/setup/check') return Promise.resolve(Response.json({...window.testTool,installed:true,loggedIn:true}));
      return realFetch(url, options);
    };
  })()`);
  await evaluate('window.testTool = provider("kimi")');
  const gearLink = gearDialog+' .setup-links button';
  await assertText(gearLink,'检测接入');
  assert.equal(await evaluate(`[...document.querySelectorAll('#agent-desk-dialog button')].some(b => b.textContent === '查询剩余用量' && !b.hidden)`),false);
  await reviewShot('gear-missing');
  await click(gearLink);
  await guideState('pending');
  await escape();
  await assertText(gearLink,'验证连接');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#agent-desk-dialog [aria-label="模型 ID"], #agent-desk-dialog [name=gearName]')].map(n=>n.value)`),['private-model','unfinished']);
  await evaluate('window.fetch = realFetch; Object.assign(provider("kimi"),testTool)');
  await saveGear('Codex starter', 'gpt-5');
  await assertSelection(first.id, 'Codex starter');
  await evaluate(`(() => {
    const p = currentProvider();
    window.originalProvider = {...p};
    p.installed = false;
    document.querySelector('#prompt').value = 'unsent draft';
    window.fetch = (url, options) => {
      if (url === '/api/providers/setup/check') return Promise.resolve(Response.json({...p,installed:false}));
      return realFetch(url,options);
    };
    return sendMessage('unsent draft');
  })()`);
  await guideState('missing');
  await reviewShot('send-recovery');
  await escape();
  assert.equal(await evaluate('document.querySelector("#prompt").value'),'unsent draft');
  await evaluate('window.fetch = realFetch; Object.assign(currentProvider(),originalProvider); document.querySelector("#prompt").value=""; renderWelcome()');
  await assertText(firstGearLabel, 'Codex starter');
  assert.equal(workflows.companion(first.id).gears[0].id, placeholder.id);
  await request('companions/' + first.id, 'PATCH', { gears: presets });
  await wait('document.querySelector(' + q(card(first.id) + ' .welcome-companion-gear') + ')?.textContent.includes("Sol")');
  await click(card(claude.id) + ' .welcome-companion-pick');
  await wait(pill('.composer-provider-name') + '?.textContent === "Claude"');
  await click(card(first.id) + ' .welcome-companion-pick');
  await wait(pill('.composer-provider-gear') + '?.textContent === "Sol"');
  await wait('document.querySelector(' + q('#sidebar-companion-list [data-companion-id="' + first.id + '"] .room-member-main') + ')?.getAttribute("aria-pressed") === "true"');
  const avatar = await evaluate('(() => { const n = ' + pill('.composer-provider-avatar') + '; const r = n.getBoundingClientRect(); return [r.width,r.height,getComputedStyle(n).borderRadius]; })()');
  assert.deepEqual(avatar, [24, 24, '50%']);
  await wait('document.querySelector("#companion-portrait-img")?.naturalWidth > 0');
  await assertCards([first.id, claude.id, ...defaultOrder.filter(id => ![first.id, claude.id].includes(id))], [first.id, claude.id], '去接入');
  for (const [theme, filename] of [['port', 'spaceport'], ['sea', 'star-sea'], ['deep-space', 'deep-space']]) {
    await evaluate('StarportTheme.set(' + q(theme) + ')');
    await settleTheme();
    const labels = await evaluate(`[...document.querySelectorAll('.welcome-companion-grid.ready .welcome-companion-gear > span:first-child')]
      .map(label => [label.textContent, label.scrollWidth <= label.clientWidth])`);
    assert.deepEqual(new Map(labels), new Map([['Sol · 高', true], ['Claude Code', true]]), filename);
    await picture('welcome-ready-' + filename + '.png');
  }

  await click(card(first.id) + ' .welcome-companion-gear');
  const option = label => 'Array.from(document.querySelectorAll(".gear-popup button")).find(n => n.textContent.includes(' + q(label) + '))';
  await evaluate(option(longName) + '.click()');
  await wait(pill('.composer-provider-gear') + '?.textContent === ' + q(longName));
  await until(() => workflows.lastDirectGearIds(true).default[first.id] === 'long', 'Draft gear was not remembered');
  assert.ok(await evaluate('document.querySelector("#composer-provider").title.includes(' + q(longName) + ')'));
  assert.ok(await evaluate('(() => { const gear = ' + pill('.composer-provider-gear') + '; const name = ' + pill('.composer-provider-name') + '; return gear.scrollWidth > gear.clientWidth && name.scrollWidth <= name.clientWidth; })()'));
  await click('#composer-provider');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#room-provider-popover > :not(.gear-person)")].map(node => node.className)'), ['gear-add']);
  assert.match(await evaluate('document.querySelector("#room-provider-popover").textContent'), /新建伙伴/);
  const newCompanionFocused = 'document.activeElement.matches("#room-provider-popover > .gear-add")';
  await key('End', 35);
  assert.ok(await evaluate(newCompanionFocused));
  await key('ArrowUp', 38);
  assert.ok(await evaluate('document.activeElement.matches("#room-provider-popover .gear-person-pick")'));
  await key('ArrowDown', 40);
  assert.ok(await evaluate(newCompanionFocused));
  await click('#room-provider-popover [data-companion-id="' + first.id + '"] .gear-person-expand');
  assert.ok(await evaluate('!!' + option(longName)));
  await picture('composer-pill-long-gear.png');
  await escape();

  const project = store.workbench.create({ name: 'Research', workspace: dir });
  const other = store.workbench.create({ name: 'New project', workspace: dir });
  const create = (projectId, gearId) => request('workbench/chats', 'POST', {
    project_id: projectId, workspace: dir, companionId: first.id, gearId
  });
  const a = await create(project.id, 'short');
  const b = await create(project.id, 'long');
  await request('workbench/chats/' + a.id + '/companion', 'POST', { companionId: first.id, gearId: 'short' });
  assert.equal((await request('chats/' + b.id)).chat.companionGears[first.id], 'long');
  assert.equal((await request('chats/' + a.id)).chat.companionGears[first.id], 'short');
  const branchPoint = store.message(b.id, 'user', null, 'Branch fixture');
  const branch = await request('workbench/chats/' + b.id + '/branch', 'POST', { messageId: branchPoint.id });
  assert.equal((await request('chats/' + branch.id)).chat.companionGears[first.id], 'long');
  const backup = store.export();
  assert.ok(backup.chatCompanionGears.some(row => row.chat_id === a.id && row.gear_id === 'short'));
  assert.ok(backup.chatCompanionGears.some(row => row.chat_id === branch.id && row.gear_id === 'long'));
  const restored = new Store(':memory:');
  try {
    restored.import(backup);
    const copied = restored.db.prepare('SELECT chat_id FROM chat_companion_gears WHERE gear_id=?').all('short');
    assert.equal(copied.length, 1);
    assert.equal(restored.setting('world.chatCompanions')[copied[0].chat_id], first.id);
    assert.equal(restored.chat(copied[0].chat_id).options.codex.model, 'gpt-5');
  } finally { restored.close(); }
  assert.equal((await create(project.id)).companionGears[first.id], 'short');
  await request('workbench/direct-gear', 'POST', { companionId: first.id, gearId: 'long' });
  const otherChat = await create(other.id);
  assert.equal(otherChat.companionGears[first.id], 'long');
  const floating = await create(null);
  await evaluate('refreshList()');
  await evaluate('openChat(' + q(a.id) + ')');
  await wait('state.chat?.project_id === ' + q(project.id));
  const order = workflows.workbenchOrder();
  const renderedOrder = 'Array.from(document.querySelectorAll("#sidebar-companion-list > [data-companion-id]"), row => row.dataset.companionId)';
  const visibleOrder = await evaluate(renderedOrder);
  assert.deepEqual(visibleOrder.slice(0, 2), [first.id, claude.id]);
  assert.notDeepEqual(visibleOrder, order);
  const expected = [visibleOrder[1], visibleOrder[0], ...visibleOrder.slice(2)];
  await evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (url, ...args) => {
      if (args[0]?.method !== 'POST' || !String(url).endsWith('/move')) return original(url, ...args);
      window.rosterMovePath = url;
      return new Promise(resolve => {
        window.releaseRosterMove = () => {
          window.fetch = original;
          resolve(original(url, ...args));
        };
      });
    };
    document.querySelector(${q(row(visibleOrder[1]))}).focus();
  })()`);
  try {
    await key('ArrowUp', 38, 1);
    assert.deepEqual(await evaluate(renderedOrder), expected);
    assert.deepEqual(workflows.workbenchOrder(), order);
    assert.equal(await evaluate('window.rosterMovePath'), '/api/workbench/roster/members/' + visibleOrder[1] + '/move');
  } finally {
    await evaluate('window.releaseRosterMove?.()');
  }
  await until(() => workflows.workbenchOrder()[0] === expected[0], 'Global roster move was not saved');
  await evaluate('openChat(' + q(otherChat.id) + ')');
  await wait('state.chat?.project_id === ' + q(other.id));
  const expectedOrder = 'JSON.stringify(' + renderedOrder + ') === ' + q(q(expected));
  await wait(expectedOrder);
  await evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (url, ...args) => {
      if (args[0]?.method !== 'POST' || !String(url).endsWith('/move')) return original(url, ...args);
      window.customMoveBody = JSON.parse(args[0].body);
      return new Promise(resolve => { window.releaseCustomMove = async () => {
        window.fetch = original;
        const response = await original(url, ...args);
        window.customMoveStatus = response.status;
        resolve(response);
      }; });
    };
    document.querySelector(${q(row(expected[1]))}).focus();
  })()`);
  await key('ArrowUp', 38, 1);
  assert.deepEqual(await evaluate('window.customMoveBody'), { before: expected[0], baseOrder: expected, expectedCustom: true });
  const winner = workflows.movePersonalMember(expected[2], expected[0], { baseOrder: expected, expectedCustom: true }).members;
  await evaluate('releaseCustomMove()');
  assert.equal(await evaluate('window.customMoveStatus'), 409);
  await wait('JSON.stringify(' + renderedOrder + ') === ' + q(q(winner)));
  assert.deepEqual(workflows.workbenchOrder(), winner);
  workflows.movePersonalMember(expected[2], expected[3], { baseOrder: winner, expectedCustom: true });
  await wait(expectedOrder, 'Global roster order did not render in the other project');
  await call('Page.reload');
  await wait('typeof state !== "undefined" && globalThis.StarportWorkflows?.status === "ready" && ' + expectedOrder,
    'Global roster order did not render after reload');

  await evaluate('applyLanguage("zh"); newChat()');
  const gemini = 'default_gemini';
  connected.add('antigravity');
  await evaluate('refreshList()');
  await wait('!!provider("antigravity")?.loggedIn');
  await assertCards(expected, [first.id, claude.id], '去接入', { [gemini]: '请选择模型' });
  await click(card(gemini) + '.pending .welcome-companion-waiting');
  await saveGear('Gemini via Codex', 'gpt-5');
  await assertSelection(gemini, 'Gemini via Codex');
  await assertCards(expected, [first.id, claude.id, gemini], '去接入');
  const deepseek = 'default_deepseek';
  connected.add('deepseek');
  await evaluate('refreshList()');
  const deepseekRow = '#sidebar-companion-list [data-companion-id="' + deepseek + '"]';
  await wait(`document.querySelector(${q(deepseekRow + ' .companion-setup-link')})?.title === '请选择模型'`);
  await evaluate(`document.querySelector(${q(row(deepseek))}).click()`);
  await saveGear('DeepSeek via Codex', 'gpt-5');
  await assertSelection(deepseek, 'DeepSeek via Codex');
  const firstGear = workflows.companion(deepseek).gears[0].id;
  const openGearMenu = () => click(card(deepseek) + ' .welcome-companion-gear');
  await openGearMenu();
  await click('.gear-actions-menu .gear-add');
  await saveGear('Research gear', 'gpt-5.2');
  await assertSelection(deepseek, 'Research gear');
  const secondGear = workflows.companion(deepseek).gears[1].id;
  const editGear = id => click('.gear-actions-menu [data-gear-id="' + id + '"] .gear-edit');
  await openGearMenu();
  await editGear(firstGear);
  await saveGear('Renamed inactive gear');
  await assertSelection(deepseek, 'Research gear');
  await openGearMenu();
  await editGear(secondGear);
  await saveGear('Renamed active gear', 'gpt-5');
  await assertSelection(deepseek, 'Renamed active gear');
  await until(() => workflows.lastDirectGearIds(true).default[deepseek] === secondGear, 'New gear selection was not remembered');
  assert.match(await evaluate('document.querySelector("#composer-provider").title'), /\bgpt-5(?:\s|$)/);

  await evaluate('openChat(' + q(floating.id) + ')');
  await wait('state.chat?.id === ' + q(floating.id));
  const mention = '#sidebar-companion-list [data-companion-id="' + claude.id + '"] .room-tool';
  assert.equal(await evaluate('document.querySelector(' + q(mention) + ').hidden'), false);
  const run = await request('chats/' + floating.id + '/dispatch', 'POST', { text: '@Claude Verify floating dispatch' });
  assert.ok(run);
  await viewport(390, 850, true);
  await evaluate('newChat(); applyLanguage("en");');
  await wait('!document.querySelector("#welcome").hidden');
  assert.equal(await evaluate('document.querySelector("#welcome h1").textContent'), 'Choose a companion to start a chat');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await request('companions/' + first.id, 'PATCH', { gears: [presets[0]] });
  assert.equal((await request('chats/' + b.id)).chat.companionGears[first.id], 'short');
  assert.equal(workflows.lastDirectGearIds(true).default?.[first.id], undefined);
  await request('companions/' + first.id, 'PATCH', { gears: [] });
  assert.deepEqual((await request('chats/' + b.id)).chat.companionGears, {});
  // With no factory companion, the tool name alone must not create a usable target.
  connected.clear();
  connected.add('ollama');
  await viewport(1440, 900);
  await evaluate('refreshList()');
  await wait('[...document.querySelectorAll(".welcome-connection-links button")].some(b=>b.textContent.includes("Ollama"))');
  assert.equal(await evaluate('[...document.querySelectorAll(".welcome-connection-links button")].some(b => b.textContent === "Use other tools" || b.textContent === "使用其他工具")'), false);
  await evaluate('[...document.querySelectorAll(".welcome-connection-links button")].find(b=>b.textContent.includes("Ollama")).click()');
  await wait('!!document.querySelector("#agent-desk-dialog[open] .primary-button")');
  await click('#agent-desk-dialog[open] button[type=submit]');
  await wait('!!document.querySelector("#agent-desk-dialog[open] select[aria-label=Model]")');
  await evaluate(`(() => {
    const form = document.querySelector('#agent-desk-dialog[open]');
    const select = form.querySelector('select[aria-label=Model]');
    select.value = '__custom__';
    select.dispatchEvent(new Event('change',{bubbles:true}));
    const input = form.querySelector('input[aria-label="Model ID"]');
    input.value = 'chosen:7b';
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await click('#agent-desk-dialog[open] button[type=submit]');
  await wait('StarportAgentsRoom.activeCompanion()?.name === "Ollama" && currentId() === "ollama"');
  assert.equal(await evaluate('StarportAgentsRoom.activeCompanion().gears.length'), 1);
  assert.deepEqual(await evaluate('JSON.parse(sessionStorage.getItem("starport-test-console-errors") || "[]")'), []);
  assert.deepEqual(browser.errors, []);
});
