import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Edge renders bilingual provider setup guidance and keeps diagnostics available', {
  skip: !existsSync(edge), timeout: 90000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-setup-edge-'));
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: false, status: 'missing' })) }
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
  const { call, click, evaluate, escape, screenshot, viewport, wait } = browser;
  await viewport(1440, 900);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="sea"]');
  await wait('!!document.querySelector("[data-companion-id=default_claude] .welcome-companion-pick")');
  await evaluate(`(() => {
    const realFetch = window.fetch;
    window.fetch = (url, options) => {
      if (url !== '/api/providers/setup/check') return realFetch(url, options);
      const { id } = JSON.parse(options.body);
      return Promise.resolve(Response.json({ ...provider(id), installed: false, status: 'missing',
        loggedIn: false, version: '', missingCommand: '', error: '', ...window.probeResult }));
    };
  })()`);

  const dialog = 'document.querySelector(".setup-dialog[open]")';
  const primary = dialog + '.querySelector(".primary-button")';
  const output = process.env.STARPORT_PROVIDER_SETUP_SCREENSHOTS;
  if (output) await mkdir(output, { recursive: true });
  async function capture(name, detail = false) {
    if (!output) return;
    const file = resolve(output, name + '.png');
    await screenshot(file);
    if (detail) {
      const clip = await evaluate(`(() => {
        const {x,y,width,height} = ${dialog}.getBoundingClientRect();
        return {x:x-16,y:y-16,width:width+32,height:height+32,scale:2};
      })()`);
      const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true, clip });
      await writeFile(resolve(output, name + '-detail.png'), Buffer.from(data, 'base64'));
    }
    t.diagnostic(file);
  }
  async function open(id, result = {}, phase = 'missing', selection) {
    await evaluate('window.probeResult = ' + JSON.stringify(result));
    if (selection) await evaluate(`StarportSetup.open(${JSON.stringify(id)}, { origin: 'gear', selection: ${JSON.stringify(selection)} })`);
    else if (['ollama', 'opencode', 'copilot'].includes(id)) {
      await click('.welcome-connection-links button:nth-child(2)');
      const action = '#connection-list [data-provider=' + id + '] .setup-actions';
      await wait('!!document.querySelector(' + JSON.stringify(action) + ')');
      await click(action);
    } else {
      await click('[data-companion-id=default_' + id + '] .welcome-companion-pick');
    }
    await wait(`${dialog}?.dataset.state === ${JSON.stringify(phase)} && !${dialog}.querySelector(".setup-probe").disabled`);
  }
  async function close() {
    await escape();
    await wait('!' + dialog);
    await evaluate('document.querySelector("#settings-dialog[open]")?.close()');
  }
  async function singleHint(expected) {
    assert.deepEqual(await evaluate(`[...${dialog}.querySelectorAll(".setup-hint p")].map(p => p.textContent)`), [expected]);
  }
  async function assertFits() {
    assert.ok(await evaluate(`(() => {
      const panel = ${dialog};
      const bounds = panel.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight &&
        [panel, ...panel.querySelectorAll(".dialog-body, .dialog-footer")].every(el => el.scrollWidth <= el.clientWidth + 1);
    })()`));
  }
  const login = { installed: true, status: 'installed', loggedIn: false, version: '2.1.0' };
  const zhMissing = '去官网装好并登录一下，我就能来星港和你碰头了。';
  const zhLogin = '就差最后一步了——在 Claude Code 里登一下账号，切回来就能聊。';

  await evaluate('applyLanguage("zh")');
  await open('claude');
  await singleHint(zhMissing);
  assert.equal(await evaluate(primary + '.textContent'), '官网安装');
  for (const theme of ['sea', 'port', 'deep-space', 'light']) {
    await evaluate(`StarportTheme.set(${JSON.stringify(theme)})`);
    await assertFits();
    await capture(theme + '-zh-install', true);
  }
  await evaluate('StarportTheme.set("sea"); window.probeResult = ' + JSON.stringify(login));
  await click('.setup-probe');
  await wait(dialog + '?.dataset.state === "login"');
  await singleHint(zhLogin);
  await capture('sea-zh-login', true);
  await close();

  await viewport(320, 500);
  await open('deepseek', login, 'login', { service: 'deepseek-official', model: 'deepseek-chat' });
  await singleHint('就差最后一步了——在 DeepSeek Harness 里配好 API Key，切回来就能聊。');
  assert.equal(await evaluate(dialog + '.querySelector(".setup-hint a").href'), 'https://platform.deepseek.com/api_keys');
  await assertFits();
  await capture('sea-zh-deepseek-api-320');
  await close();
  await open('deepseek', login, 'login');
  await singleHint('就差最后一步了——在 DeepSeek Harness 里登录或配置 API Key，切回来就能聊。');
  await close();

  await open('opencode', { missingCommand: '/gone/opencode' });
  await singleHint('指定的程序路径已失效。请更正路径，或清空后保存以恢复自动查找。');
  assert.ok(await evaluate(dialog + '.querySelector(".setup-path").open'));
  await assertFits();
  await close();
  await open('claude', { ...login, status: 'check-failed', error: 'Git Bash not found' }, 'error');
  await singleHint('无法启动 Git Bash。请检查 Git for Windows。');
  await click('.setup-hint details summary');
  assert.equal(await evaluate(dialog + '.querySelector(".setup-hint details[open] .sp-mono").textContent'), 'Git Bash not found');
  await assertFits();
  await close();

  await viewport(430, 780);
  await evaluate('applyLanguage("en"); StarportTheme.set("deep-space")');
  await open('claude');
  await singleHint('Install it from the official site and sign in so we can meet in Starport.');
  assert.equal(await evaluate(primary + '.textContent'), 'Install guide');
  await assertFits();
  await capture('deep-space-en-install-430');
  await close();
  await open('claude', login, 'login');
  await singleHint('One last step—sign in to Claude Code, then come back to chat.');
  await capture('deep-space-en-login-430');
  await close();
  for (const [id, guidance] of [
    ['ollama', 'Download and install Ollama, then return to Starport to check again.'],
    ['kimi', 'Install the CLI from the official site and sign in so we can meet in Starport.'],
    ['opencode', 'Install the OpenCode CLI and connect a model provider, then return to Starport to check again.'],
    ['deepseek', 'Install DeepSeek Harness, then sign in or set up an API key so we can meet in Starport.'],
    ['copilot', 'Install GitHub Copilot CLI from the official site and sign in, then return to Starport to check again.']
  ]) {
    await open(id);
    await singleHint(guidance);
    await assertFits();
    await close();
  }
  await open('copilot', login, 'login');
  await singleHint('Sign in to GitHub Copilot CLI, then return to Starport to check again.');
  await close();
});

test('Edge opens the first DeepSeek gear while provider refresh and model reads are slow', {
  skip: !existsSync(edge), timeout: 60000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-deepseek-gear-edge-'));
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: false, status: 'missing' })) }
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
  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, viewport, wait } = browser;
  await viewport(1440, 900);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="sea"]');
  await wait('globalThis.StarportWorkflows?.status === "ready" && !!document.querySelector("[data-companion-id=default_deepseek] .welcome-companion-pick")');
  await evaluate(`(() => {
    applyLanguage('en');
    const realFetch = window.fetch;
    const models = ['deepseek-account', 'deepseek-official'].map(provider => ({ id: 'flash', label: 'Flash', provider }));
    const workbenchReady = new Promise(resolve => { window.releaseWorkbench = resolve; });
    window.modelReads = [];
    window.fetch = (url, options) => {
      if (url === '/api/providers/setup/check') return Promise.resolve(Response.json({ ...provider('deepseek'),
        installed: true, status: 'installed', loggedIn: null, version: '0.3.0-rc.3' }));
      if (url === '/api/state?surface=workbench' || url.startsWith('/api/workflows/state?')) {
        return workbenchReady.then(() => realFetch(url, options));
      }
      if (url.startsWith('/api/providers/deepseek/models?')) return new Promise(resolve => {
        modelReads.push(() => resolve(Response.json({ source: 'native', models })));
      });
      if (url.startsWith('/api/providers/codex/models?')) {
        return Promise.resolve(Response.json({ source: 'native', models: [{ id: 'gpt-fixture' }] }));
      }
      return realFetch(url, options);
    };
  })()`);

  const gear = 'document.querySelector("#agent-desk-dialog.gear-settings-dialog[open]")';
  const model = gear + '?.querySelector("select[aria-label=Model]")';
  const paint = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const openGear = async ({ fromSetup = false } = {}) => {
    await click('[data-companion-id=default_deepseek] .welcome-companion-pick');
    if (fromSetup) {
      await wait('document.querySelector(".setup-dialog[open] .primary-button")?.textContent === "Select a model"');
      await click('.setup-dialog[open] .primary-button');
    }
    await paint();
    assert.equal(await evaluate(gear + '?.querySelector("h2").textContent'), 'Preset settings');
    assert.equal(await evaluate('!!document.querySelector(".setup-dialog[open]")'), false);
  };
  await openGear({ fromSetup: true });
  await wait('modelReads.length === 1');
  assert.equal(await evaluate(model + '?.selectedOptions[0].textContent'), 'Loading models…');
  assert.equal(await evaluate(model + '?.value'), '');

  await evaluate(`(() => {
    const select = ${model};
    select.value = '__custom__';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const inputs = ${gear}.querySelectorAll('.companion-gear-fields input, input[name=gearName]');
    for (const [index, value] of ['custom-id', 'deepseek-official', 'My gear'].entries()) {
      inputs[index].value = value;
      inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    }
    modelReads[0]();
  })()`);
  await wait(model + '?.options.length === 4');
  assert.deepEqual(await evaluate(`[...${model}.options].filter(o => o.value === 'flash')
    .map(o => [o.dataset.service, o.textContent])`), [
    ['deepseek-account', 'DeepSeek account · Flash (flash)'], ['deepseek-official', 'DeepSeek API · Flash (flash)']
  ]);
  assert.equal(await evaluate(model + '?.value'), '__custom__');
  assert.deepEqual(await evaluate(`[...${gear}.querySelectorAll('.companion-gear-fields input, input[name=gearName]')]
    .map(input => input.value)`), ['custom-id', 'deepseek-official', 'My gear']);
  await click('#agent-desk-dialog .secondary-button');

  // The first probe found the CLI, so the card now opens its empty preset directly.
  await openGear();
  assert.equal(await evaluate(model + '?.value'), '');
  assert.equal(await evaluate(gear + '?.querySelector("input[name=gearName]").value'), '');
  await wait(model + '?.options.length === 4');
  const selectApiModel = () => evaluate(`(() => {
    [...${model}.options].find(o => o.dataset.service === 'deepseek-official').selected = true;
    ${model}.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await selectApiModel();
  assert.equal(await evaluate(gear + '?.querySelector("input[name=gearName]").value'), 'flash');
  await click('#agent-desk-dialog .companion-gear-fields .room-text-action');
  await wait('modelReads.length === 2');
  await evaluate(`(() => {
    const select = ${gear}.querySelector('.companion-gear-fields select');
    select.value = 'codex';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(model + '?.options[1]?.value === "gpt-fixture"');
  await evaluate('modelReads[1]()');
  await paint();
  assert.deepEqual(await evaluate(`[...${model}.options].map(o => o.value)`), ['', 'gpt-fixture', '__custom__']);

  await click('#agent-desk-dialog .secondary-button');
  await openGear();
  await wait('modelReads.length === 3');
  await evaluate('window.closedPicker = ' + model);
  await click('#agent-desk-dialog .secondary-button');
  await evaluate('modelReads[2]()');
  await paint();
  assert.equal(await evaluate('!!' + gear), false);
  assert.equal(await evaluate('closedPicker.options.length'), 2);
  assert.deepEqual(hub.workflows.companion('default_deepseek').gears, []);

  await evaluate('releaseWorkbench()');
  await openGear();
  await wait(model + '?.options.length === 4');
  await selectApiModel();
  await click('#agent-desk-dialog button[type=submit]');
  await wait('!' + gear);
  const [saved] = hub.workflows.companion('default_deepseek').gears;
  assert.deepEqual([saved.name, saved.model, saved.service], ['flash', 'flash', 'deepseek-official']);
});
