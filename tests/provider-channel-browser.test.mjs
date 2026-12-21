import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

// Qwen Code is missing, but Qoder CN is signed in and lists a Qwen model.
const qoder = { installed: true, status: 'installed', loggedIn: true, version: '1.0.62' };
const registry = Object.values(PROVIDERS).map(p => p.id === 'qodercn' ? { ...p, ...qoder } : { ...p, installed: false, status: 'missing' });

test('Edge restarts an invalidated channel probe and ignores superseded results', {
  skip: !existsSync(edge), timeout: 45000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-channel-refresh-edge-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    seedBuiltinWorkbenchCompanions: true, registry: { list: async () => registry.map(p => ({ ...p })) } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const url = 'http://127.0.0.1:' + await hub.listen();
  browser = await startEdge(join(dir, 'profile'));
  const { call, evaluate, wait } = browser;
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.channelRequests = [];
    const request = window.fetch;
    window.channelResult = id => ({ source:'native', models:[{id, label:id}] });
    window.fetch = (url, options) => String(url).startsWith('/api/providers/qodercn/models')
      ? new Promise(resolve => { channelRequests.push(id => resolve(Response.json(channelResult(id)))); })
      : request(url, options);
  })()` });
  await call('Page.navigate', { url });
  const card = 'document.querySelector("#welcome-providers [data-companion-id=default_qwen]")';
  await wait(card + '?.dataset.readiness === "connect" && channelRequests.length === 1');

  await t.test('refresh during detection starts the replacement without another interaction', async () => {
    await evaluate('void StarportProviderCatalog.fetch("qodercn", modelWorkspace(), api, true)');
    await evaluate('StarportProviderCatalog.invalidate("qodercn")');
    await wait('channelRequests.length === 2');
    await evaluate('channelRequests[1]("qwen3-coder-plus")');
    await wait(card + '?.dataset.readiness === "select-model"');
    await evaluate('channelRequests[0]("unrelated-model")');
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await evaluate(card + '.dataset.readiness'), 'select-model');
    assert.equal(await evaluate('channelRequests.length'), 2);
    assert.equal(await evaluate('StarportProviderCatalog.peek("qodercn", modelWorkspace()).models[0].id'), 'qwen3-coder-plus');
  });

  await t.test('a stale catalog event from the current directory cannot confirm a channel', async () => {
    await evaluate('StarportProviderCatalog.invalidate()');
    await wait('channelRequests.length === 3');
    await evaluate('channelRequests[2]("unrelated-model")');
    await wait(card + '?.dataset.readiness === "connect" && StarportProviderCatalog.peek("qodercn", modelWorkspace())?.models[0]?.id === "unrelated-model"');
    await evaluate(`document.dispatchEvent(new CustomEvent("starport-model-catalog", { detail: {
      provider:"qodercn", workspace:modelWorkspace(), data:channelResult("qwen3-coder-plus")
    } }));`);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(await evaluate(card + '.dataset.readiness'), 'connect');
    assert.equal(await evaluate('StarportSetup.readiness("qwen", "qwen", null).alternate'), undefined);
  });
  assert.deepEqual(browser.errors, []);
});

test('Edge lets a companion connect through another tool that runs its model', {
  skip: !existsSync(edge), timeout: 90000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-channel-edge-'));
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => registry.map(p => ({ ...p })) }
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, screenshot, viewport, wait, escape } = browser;
  await viewport(1440, 900);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="deep-space"]');
  await wait('!!document.querySelector("[data-companion-id=default_qwen] .welcome-companion-pick")');
  await evaluate(`(() => {
    const realFetch = window.fetch;
    window.channelStatus = { qodercn: ${JSON.stringify(qoder)}, opencode: ${JSON.stringify(qoder)} };
    window.fetch = (url, options) => {
      if (url === '/api/providers/setup/check') {
        const { id } = JSON.parse(options.body);
        const found = window.channelStatus[id] || { installed: false, status: 'missing', loggedIn: false, version: '' };
        return Promise.resolve(Response.json({ ...provider(id), missingCommand: '', error: '', ...found }));
      }
      if (String(url).startsWith('/api/providers/qodercn/models')) {
        return Promise.resolve(Response.json({ source: 'native', runtimeId: 'cli-v2:' + 'a'.repeat(64),
          models: [{ id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus' }, { id: 'deepseek-v4-flash', label: 'DeepSeek Flash' }] }));
      }
      if (String(url).startsWith('/api/providers/opencode/models')) {
        return Promise.resolve(Response.json({ source: 'native', models: [{ id: 'openai/gpt-6', label: 'GPT-6' }] }));
      }
      return realFetch(url, options);
    };
  })()`);
  await evaluate('StarportProviderCatalog.invalidate("qodercn"); applyLanguage("zh"); StarportAgentsRoom.scheduleRender()');
  const dialog = 'document.querySelector(".setup-dialog[open]")';
  const output = process.env.STARPORT_PROVIDER_SETUP_SCREENSHOTS;
  if (output) await mkdir(output, { recursive: true });
  async function capture(name) {
    if (!output) return;
    const file = resolve(output, name + '.png');
    await screenshot(file);
    t.diagnostic(file);
  }

  // The Qwen card stays lit because a connected tool can already run Qwen.
  await wait('document.querySelector("[data-companion-id=default_qwen]").classList.contains("installed")');
  assert.equal(await evaluate('document.querySelector("[data-companion-id=default_kimi]").classList.contains("installed")'), false);
  await evaluate('Object.assign(provider("opencode"), window.channelStatus.opencode); StarportAgentsRoom.scheduleRender()');
  await wait('document.querySelector("#welcome-providers [data-companion-id=default_chatgpt]").dataset.readiness === "select-model"');
  await click('[data-companion-id=default_qwen] .welcome-companion-pick');
  await wait(`${dialog}?.dataset.state === "pending" && !${dialog}.querySelector(".setup-probe").disabled`);
  assert.equal(await evaluate(dialog + '.querySelector("#setup-title").textContent'), 'Qwen');
  assert.match(await evaluate(dialog + '.querySelector(".setup-channel").textContent'), new RegExp(PROVIDERS.qodercn.name));
  assert.equal(await evaluate(dialog + '.querySelector(".primary-button").textContent'), '选择模型');
  await capture('deep-space-zh-1440');

  await click('.setup-channel');
  await wait('!!document.querySelector(".setup-channel-menu")');
  const items = await evaluate(`[...document.querySelectorAll(".setup-channel-menu button")].map(b => [b.firstChild.textContent, b.querySelector(".menu-hint")?.textContent || "", b.getAttribute("aria-checked")])`);
  assert.deepEqual(items.map(([name]) => name), ['qwen', 'qodercn', 'ollama'].map(id => PROVIDERS[id].name));
  assert.match(items[0][1], /官方（推荐）/);
  assert.match(items[1][1], /已连接/);
  assert.equal(items[1][2], 'true');
  assert.match(items[2][1], /本机运行/);
  await capture('deep-space-zh-menu-1440');

  await evaluate('document.querySelector(".setup-channel-menu button").click()');
  await wait(`${dialog}?.dataset.state === "missing" && !${dialog}.querySelector(".setup-probe").disabled`);
  assert.match(await evaluate(dialog + '.querySelector(".setup-channel").textContent'), new RegExp(PROVIDERS.qwen.name));
  assert.deepEqual(await evaluate(`[...${dialog}.querySelectorAll(".setup-hint p")].map(p => p.textContent)`),
    ['去官网装好并登录一下，我就能来星港和你碰头了。']);
  assert.equal(await evaluate(dialog + '.querySelector(".primary-button").textContent'), '官网安装');

  await escape();
  await wait('!' + dialog);
  await click('.sidebar-companion-item[data-companion-id=default_qwen] .companion-setup-link');
  await wait(`${dialog}?.dataset.state === "pending" && !${dialog}.querySelector(".setup-probe").disabled`);
  assert.match(await evaluate(dialog + '.querySelector(".setup-channel").textContent'), new RegExp(PROVIDERS.qodercn.name));
  await escape();
  await wait('!' + dialog);
  await viewport(320, 700);
  await evaluate(`StarportTheme.set("light"); applyLanguage("en");
    window.channelStatus.qodercn.loggedIn = false;
    Object.assign(provider("qodercn"), window.channelStatus.qodercn);`);
  await click('[data-companion-id=default_qwen] .welcome-companion-pick');
  await wait(`${dialog}?.dataset.state === "login" && !${dialog}.querySelector(".setup-probe").disabled`);
  assert.match(await evaluate(dialog + '.querySelector(".setup-hint").textContent'), /sign in to Qoder CLI CN/);
  assert.equal(await evaluate(dialog + '.querySelector(".primary-button").textContent'), 'Sign in');
  await capture('light-en-sign-in-320');
  await click('.setup-channel');
  await wait('!!document.querySelector(".setup-channel-menu")');
  assert.match(await evaluate('document.querySelector(".setup-channel-menu [aria-checked=true] .menu-hint").textContent'), /Installed, signed out/);
  await capture('light-en-menu-320');
  await escape();
  await evaluate('window.channelStatus.qodercn.loggedIn = true');
  await click('.setup-probe');
  await wait(`${dialog}?.dataset.state === "pending" && !${dialog}.querySelector(".setup-probe").disabled`);
  assert.equal(await evaluate(dialog + '.querySelector(".primary-button").textContent'), 'Select a model');
  const original = await evaluate('StarportWorkflows.companion("default_qwen").gears');
  await click('.setup-dialog[open] .primary-button');
  await wait('!!document.querySelector(".gear-settings-dialog select")');
  assert.equal(await evaluate('document.querySelector(".gear-settings-dialog select").value'), 'qodercn');
  assert.ok(await evaluate('document.querySelector(".gear-settings-dialog").textContent.includes("Qwen")'));
  await wait('!!document.querySelector(".gear-settings-dialog option[value=qwen3-coder-plus]")');
  await evaluate(`(() => {
    const model = document.querySelector(".gear-settings-dialog select[aria-label=Model]");
    model.value = 'qwen3-coder-plus';
    model.dispatchEvent(new Event('change'));
  })()`);
  await click('.gear-settings-dialog button[type=submit]');
  await wait('!document.querySelector(".gear-settings-dialog[open]")');
  await wait('StarportWorkflows.companion("default_qwen").gears.some(g => g.provider === "qodercn" && g.model === "qwen3-coder-plus")');
  const saved = await evaluate('StarportWorkflows.companion("default_qwen").gears');
  assert.deepEqual(saved.slice(0, original.length), original);

  await click('[data-companion-id=default_codebuddy] .welcome-companion-pick');
  await wait(`${dialog}?.dataset.state === "missing" && !${dialog}.querySelector(".setup-probe").disabled`);
  assert.equal(await evaluate('!!document.querySelector(".setup-channel")'), false);
});
