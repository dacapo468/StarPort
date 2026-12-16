import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

const dialog = '#agent-desk-dialog.gear-settings-dialog';
const menu = '.permission-menu';
const toggle = '#composer-permission';
const usage = '#usage-dialog';

test('Edge verifies gear names, global permissions, background quota and ACP context', {
  skip: !existsSync(edge), timeout: 65000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-phase2-edge-'));
  const shots = process.env.STARPORT_PHASE2_SCREENSHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const requests = [];
  let finish = Promise.withResolvers(), fail = false;
  const providers = ['codex','antigravity','deepseek','grok'].map(id => ({ ...PROVIDERS[id], installed: true, nativeAutoReview: false }));
  const registry = {
    list: async () => providers, resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ version: 'fixture' }), record() {},
    models: async id => ({ source: 'native', models: [{ id: id==='antigravity'?'gemini-fixture':'fixture-model' }],
      ...(id==='grok'?{permissionModes:['agent','plan']}:{}) }),
    async usage(id, _cwd, options) {
      requests.push({ id, refresh: options.refresh });
      if (requests.length===1) await finish.promise;
      if (fail) throw new Error('Fixture quota is offline');
      return {
        provider: id, status: 'ok', queriedAt: '2026-12-10T18:12:00Z', cached: options.refresh!==true,
        source: { url: 'https://antigravity.google/docs/cli/commands/usage/', label: 'Antigravity · usage' },
        windows: [{ label: 'Gemini · 5h', usedPercent: 19, remainingPercent: 81, resetAt: '2026-12-10T21:00:00Z' }],
        reports: [{ label: 'AI Credits', text: '100 credits available' }]
      };
    }
  };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry,
    seedBuiltinWorkbenchCompanions: true });
  let browser;
  t.after(async () => {
    finish.resolve();
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const project = hub.store.workbench.create({ name: 'Fixture project', workspace: dir });
  const chat = hub.store.newChat({ project_id: project.id, project_bound: 1, world_visible: 0, workspace: dir,
    provider: 'antigravity', options: { antigravity: { permissionMode: 'configured', sandbox: true } } });
  const other = hub.store.newChat({ project_id: project.id, project_bound: 1, world_visible: 0, workspace: dir,
    provider: 'antigravity', options: { antigravity: { permissionMode: 'configured', sandbox: true } } });
  const worker = hub.workflows.createCompanion({ name: 'Worker', provider: 'codex', model: 'fixture-model' });
  browser = await startEdge(join(dir, 'edge'));
  const { call, viewport, evaluate, wait, click, escape, screenshot } = browser;
  const q = JSON.stringify;
  const has = selector => '!!document.querySelector(' + q(selector) + ')';
  const hidden = selector => 'document.querySelector(' + q(selector) + ')?.hidden === true';
  const shot = name => shots && screenshot(join(shots, name + '.png'));
  const choose = async (selector, value) => {
    await evaluate('(()=>{const input=document.querySelector('+q(selector)+');input.value='+q(value)+';input.dispatchEvent(new Event("change",{bubbles:true}));})()');
  };
  const key = async (key, code) => {
    for (const type of ['keyDown','keyUp']) await call('Input.dispatchKeyEvent', {type,key,code:key,windowsVirtualKeyCode:code});
  };
  await viewport(1360,850);
  await call('Page.navigate', { url: origin });
  await wait('typeof state!== "undefined" && !!state.providers.length && globalThis.StarportWorkflows?.status==="ready"');
  await evaluate('applyLanguage("zh"); openChat('+q(chat.id)+')');
  await wait('state.chat?.id==='+q(chat.id)+' && !$("#composer-permission").hidden');
  assert.equal(await evaluate("!!$('#query-usage')"),false);

  for (const theme of ['sea','deep-space','port']) {
    await evaluate('StarportTheme.set('+q(theme)+')');
    await click(toggle);
    await wait(has(menu));
    assert.match(await evaluate('$(".permission-menu .wf-menu-heading").textContent'), /Antigravity 全局权限/);
    assert.ok(await evaluate('$(".permission-menu").getBoundingClientRect().bottom <= $("#composer-permission").getBoundingClientRect().top'));
    assert.equal(await evaluate('$(".permission-menu [data-value=configured]").getAttribute("aria-checked")'),'true');
    await shot('02-permissions-'+theme);
    await key('ArrowDown',40);
    assert.ok(await evaluate('document.activeElement.closest(".permission-menu")!==null'));
    await escape();
    assert.equal(await evaluate('document.activeElement.id'),'composer-permission');
  }
  await click(toggle);
  await click(menu+' [data-value="allow-all"]');
  await wait('state.providerPermissions.antigravity?.permissionMode==="allow-all" && !StarportPermissions.busy');
  assert.equal(hub.store.chat(other.id).options.antigravity.permissionMode,'allow-all');
  assert.equal(await evaluate('StarportWorkflows.data.permissionDefaults.antigravity.permissionMode'),'allow-all');
  await click(toggle);
  await click(menu+' [data-value="sandbox"]');
  await wait('state.options.antigravity?.sandbox===false && !StarportPermissions.busy');
  assert.equal(hub.store.chat(other.id).options.antigravity.sandbox,false);
  await evaluate('switchProvider("codex")');
  await evaluate('switchProvider("antigravity")');
  await click(toggle);
  assert.equal(await evaluate('$(".permission-menu [data-value=sandbox]").getAttribute("aria-checked")'),'false');
  await escape();
  await call('Page.reload');
  await wait('typeof state!=="undefined" && state.chat?.id==='+q(chat.id)+' && typeof StarportPermissions!=="undefined"');
  await click(toggle);
  assert.equal(await evaluate('$(".permission-menu [data-value=sandbox]").getAttribute("aria-checked")'),'false');
  await escape();

  const openGear = () => evaluate('StarportAgentsRoom.openGearDialog({id:"fixture",name:"Gemini",provider:"antigravity",gears:[]})');
  await evaluate('StarportTheme.set("sea")');
  await openGear();
  const gearUsage = dialog+' .companion-gear-connection button:last-child';
  const gearProvider = dialog+' select:has(option[value="grok"])';
  await choose(gearProvider,'grok');
  assert.ok(await evaluate(hidden(gearUsage)));
  await choose(gearProvider,'antigravity');
  assert.ok(await evaluate('!('+hidden(gearUsage)+')'));
  const model=dialog+' select[aria-label="模型"]';
  await wait(has(model+' option[value="gemini-fixture"]'));
  assert.equal(await evaluate('document.activeElement.tagName'),'SELECT');
  assert.equal(await evaluate('document.querySelector('+q(dialog+' input[name=gearName]')+').value'),'Antigravity');
  await choose(model,'gemini-fixture');
  assert.ok(await evaluate('(()=>{const d=$(".gear-settings-dialog"), name=d.querySelector("[name=gearName]");return name.value==="gemini-fixture" && d.querySelector(".companion-gear-fields").getBoundingClientRect().bottom<name.getBoundingClientRect().top && !d.textContent.includes("复制为新档位") && !d.querySelector(".gear-dialog-permissions");})()'));
  await shot('01-gear');
  await click(gearUsage);
  await until(()=>requests.length===1,'the quota request reached the isolated hub');
  assert.ok(await evaluate('document.querySelector('+q(gearUsage)+').getAttribute("aria-busy")==="true" && !$("#usage-dialog").open'));
  await shot('03-usage-background');
  await escape();
  assert.equal(await evaluate('$("#agent-desk-dialog").open'),false);
  await evaluate('StarportAgentsRoom.openCompanionConfig(null,{defaultProvider:"grok",initialTab:"gears"})');
  const config = '#agent-desk-dialog.companion-settings-dialog';
  const configUsage = config+' .companion-gear-connection button:first-child';
  const configProvider = config+' select:has(option[value="grok"])';
  assert.ok(await evaluate(hidden(configUsage)));
  await choose(configProvider,'antigravity');
  assert.ok(await evaluate('!('+hidden(configUsage)+')'));
  await click(configUsage);
  await wait('document.querySelector('+q(configUsage)+').getAttribute("aria-busy")==="true" && !$("#usage-dialog").open');
  assert.equal(requests.length,1);
  finish.resolve();
  await wait('$("#usage-dialog").open && document.activeElement.closest("#usage-dialog")!==null');
  assert.match(await evaluate('$("#usage-dialog").textContent'), /剩余 81%.*AI Credits.*来自短时缓存|来自短时缓存.*剩余 81%.*AI Credits/s);
  assert.equal(await evaluate('document.querySelector('+q(configUsage)+').hasAttribute("aria-busy")'),false);
  assert.equal(requests.length,1);
  await shot('04-usage-result');
  await evaluate('[...$("#usage-dialog").querySelectorAll("button")].find(b=>b.textContent==="刷新用量").click()');
  await until(()=>requests.length===2,'manual refresh reaches the isolated hub');
  assert.equal(requests[1].refresh,true);
  await wait('$("#usage-dialog progress")?.value===19 && !$("#usage-dialog").textContent.includes("来自短时缓存")');
  await evaluate('$("#usage-dialog").close()');
  await escape();
  fail=true;
  await openGear();
  await click(gearUsage);
  await wait('$("#usage-dialog").open && $("#usage-dialog").textContent.includes("Fixture quota is offline")');
  await evaluate('$("#usage-dialog").close()');
  await escape();

  const openWorker = () => evaluate('StarportAgentsRoom.openCompanionConfig(StarportWorkflows.companion('+q(worker.id)+'),{initialTab:"gears"})');
  await openWorker();
  await wait(has(config + ' input[name=gearName]'));
  assert.equal(await evaluate(has(config + ' .companion-call-controls')), false);
  assert.doesNotMatch(await evaluate('$(".companion-settings-dialog").innerText'), /可以调用的伙伴/);
  await escape();
  await evaluate('applyLanguage("en")');
  await openWorker();
  await wait(has(config + ' input[name=gearName]'));
  assert.doesNotMatch(await evaluate('$(".companion-settings-dialog").innerText'), /Callable companions|Companions you can call/);
  await escape();
  await evaluate('StarportSettings.open("workflows")');
  await wait(has('#workflow-settings-content input[aria-label="Allow all presets for Worker"]'));
  assert.equal(await evaluate('$("#workflow-settings-content input[name=companion-call-mode]:checked").value'), 'explicit');
  await escape();
  await evaluate('applyLanguage("zh")');

  await evaluate('state.context={binding:JSON.stringify(["antigravity",state.chat.workspace,false,"",""]),status:"ready",usedTokens:24000,windowTokens:100000,basis:"acp-usage",updatedAt:"2099-01-01T00:00:00.000Z"}; StarportContext.render()');
  await wait('$("#context-indicator").title.includes("24%")');
  await shot('05-context-indicator');
  await click('#context-indicator');
  await wait('$("#context-dialog").open && $("#context-body").textContent.includes("ACP 会话报告")');
  await shot('05-context-acp');
  await escape();

  await viewport(390,844);
  await wait('innerWidth===390');
  await evaluate('applyLanguage("en"); StarportTheme.set("deep-space"); $("#toast").hidden=true');
  await wait('!$("#features").classList.contains("open") && $("#features").getBoundingClientRect().left>=innerWidth-1');
  await click(toggle);
  await wait(has(menu));
  assert.match(await evaluate('$(".permission-menu").textContent'), /Global permissions for Antigravity/);
  assert.ok(await evaluate('(()=>{const r=$(".permission-menu").getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0})()'));
  await shot('06-permissions-narrow-en');
  await viewport(500,844);
  await wait('!$(".permission-menu")');

  await evaluate('switchProvider("deepseek")');
  await wait('$("#composer-permission").hidden');
  await evaluate('switchProvider("codex")');
  await wait('!$("#composer-permission").hidden');
  assert.equal(await evaluate("!!$('#query-usage')"),false);
  await click(toggle);
  assert.ok(await evaluate('$(".permission-menu [data-value=auto-review]").disabled'));
  await evaluate('document.body.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
  await wait('!$(".permission-menu")');
  await evaluate('switchProvider("grok")');
  await wait('peekProviderModels("grok")?.permissionModes?.includes("plan")');
  await click(toggle);
  assert.deepEqual(await evaluate('[$(".permission-menu [data-value=plan]").disabled,$(".permission-menu [data-value=auto]").disabled]'),[false,true]);
  assert.ok(await evaluate(`(() => {
    state.run = {id: 'fixture'};
    try {
      StarportPermissions.render();
      return $("#composer-permission").disabled && !$(".permission-menu");
    } finally {
      state.run = null;
      StarportPermissions.render();
    }
  })()`));
  assert.deepEqual(browser.errors, []);
});
