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

const chromium = process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const screenshots = process.env.STARPORT_CONTEXT_SCREENSHOTS;

async function until(check, failure) {
  const end = Date.now() + 9000;
  do {
    if (await check()) return;
    await delay(40);
  } while (Date.now() < end);
  assert.fail(failure);
}

test('context settings preserve legacy budgets, save presets, and open from both conversation shortcuts', {
  skip: !existsSync(chromium) && 'Chromium required',
  timeout: 65000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-context-settings-'));
  const hub = createHub({
    dataDir: join(dir, 'data'), port: 0, mobilePort: 0,
    registry: { list: async () => [
      { ...PROVIDERS.codex, installed: true }, { ...PROVIDERS.antigravity, installed: false }
    ], resolve: () => null, record() {}, probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [{ id: 'test-codex', label: 'Codex test model' }] }) }
  });
  let child, exited, socket;
  t.after(async () => {
    socket?.close();
    if (child?.exitCode === null) child.kill();
    await exited;
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  hub.store.setSetting('context.settings', { enabled: false, budgets: { codex: 450, antigravity: 100, ollama: 60 } });
  const worker = hub.workflows.createCompanion({
    name: 'Fixture partner', gearVersion: 2,
    gears: [
      { id: 'fixture-sol', name: 'Sol', provider: 'codex', model: 'test-codex' },
      { id: 'fixture-astra', name: 'Astra', provider: 'codex', model: 'test-codex' }
    ]
  });
  const room = hub.store.workbench.create({name:'History handoff', workspace:dir});
  const chat = hub.store.newChat({ project_id:room.id, project_bound:1, world_visible:0, workspace: dir, provider: 'codex' });
  hub.store.message(chat.id, 'user', null, 'New session');
  hub.store.message(chat.id, 'assistant', 'codex', 'History omitted', 'complete', {
    contextPack: { omitted: 12 },
    notices: ['较早的 12 条消息未直接附带给本次模型，完整记录仍保存在本地。', '最新请求或本轮材料超过原工具的传输上限，模型收到的是摘录。']
  });
  const appPort = await hub.listen();
  assert.notEqual(appPort, 3210);
  t.diagnostic('Isolated context hub port ' + appPort);
  const origin = 'http://127.0.0.1:' + appPort;
  const profile = join(dir, 'browser');
  child = spawn(chromium, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run',
    '--disable-background-networking', '--disable-gpu', '--no-sandbox', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  exited = once(child, 'exit');
  let port;
  await until(async () => {
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch {}
    return port;
  }, 'Chromium did not start');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  const pending = new Map();
  let sequence = 0;
  socket.onmessage = event => {
    const result = JSON.parse(event.data);
    pending.get(result.id)?.(result);
  };
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(Error('DevTools timeout: ' + method));
    }, method === 'Page.navigate' ? 20000 : 5000);
    pending.set(id, ({ result, error }) => {
      clearTimeout(timeout);
      pending.delete(id);
      if (error) reject(Error(error.message));
      else resolve(result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const data = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (data.exceptionDetails) throw Error(data.exceptionDetails.exception?.description || data.exceptionDetails.text);
    return data.result.value;
  };
  const viewport = (width, height, mobile = false) =>
    call('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });

  const readSettings = () => evaluate("api('/context/settings')");
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const screenshot = async name => {
    if (!screenshots) return;
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(screenshots, name), Buffer.from(data, 'base64'));
  };
  await viewport(1280, 780);
  await call('Page.navigate', { url: origin });
  await until(() => evaluate('document.readyState === "complete" && state.chats.length'), 'Workbench did not load');
  await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
  await evaluate("applyLanguage('zh')");

  const rings = await evaluate(`(async () => {
    await StarportContext.refresh();
    const original = state.context;
    const button = document.getElementById('context-indicator');
    const samples = [
      {status:'waiting'}, {status:'ready',usedTokens:0,modelWindowTokens:100},
      {status:'ready',usedTokens:75,modelWindowTokens:100}, {status:'ready',usedTokens:90,modelWindowTokens:100},
      {status:'ready',usedTokens:12}, {status:'ready',usedTokens:101,modelWindowTokens:100},
      {status:'compacting'}, {status:'unavailable'}
    ];
    try {
      return samples.map(sample => {
        state.context = {binding:original.binding,...sample};
        StarportContext.render();
        const svg = button.querySelector('svg');
        for (const animation of button.getAnimations()) if (animation.transitionProperty === 'color') animation.finish();
        return { state:button.dataset.contextState, level:button.dataset.level, width:svg.getBoundingClientRect().width,
          offset:svg.querySelector('.context-ring-progress')?.getAttribute('stroke-dashoffset') ?? null,
          hitWidth:button.getBoundingClientRect().width, color:getComputedStyle(button).color, text:button.textContent };
      });
    } finally { state.context = original; StarportContext.render(); }
  })()`);
  assert.deepEqual(rings.map(r => [r.state,r.offset]), [
    ['waiting',null],['ready','100'],['ready','25'],['ready','10'],
    ['used-only',null],['inconsistent',null],['compacting',null],['unavailable',null]
  ]);
  assert.deepEqual(rings.slice(1,4).map(r => r.level), ['normal','warning','danger']);
  assert.equal(new Set(rings.slice(1,4).map(r => r.color)).size, 3);
  assert.ok(rings.slice(0,-1).every(r => r.width === 16 && r.hitWidth >= 24 && r.text === ''));
  assert.equal(rings.at(-1).hitWidth, 0);

  await click('#context-indicator');
  await click('#context-dialog .context-settings-link');
  await until(() => evaluate('!!document.querySelector("#context-settings-form")'), 'Context panel did not open');
  assert.equal(await evaluate('document.querySelector("#settings-dialog").open && StarportSettings.tab'), 'context');
  assert.equal(await evaluate('document.querySelector("#context-dialog").open'), false);
  assert.match(await evaluate('document.querySelector(".context-preset-current").textContent'), /自定义/);
  assert.equal(await evaluate('document.querySelectorAll("[data-context-budget]").length'), 1);
  assert.equal(await evaluate('document.querySelector("[data-context-budget=codex]").value'), '450');
  assert.equal(await evaluate('document.querySelector("#context-settings-save").disabled'), true);
  const cardCopy = () => evaluate('Array.from(document.querySelectorAll(".context-preset p"), card => card.textContent)');
  const budgetCopy = () => evaluate('document.querySelector(".context-preset-grid").parentElement.textContent');
  const advancedCopy = () => evaluate('document.querySelector(".context-settings-section .context-settings-details").textContent');
  assert.match(await budgetCopy(), /60k 表示最多约 6 万估算 token.+内容和工具限制/);
  const chineseCards = await cardCopy();
  assert.match(chineseCards[0], /换人接手.+少带近期原文/);
  assert.match(chineseCards[1], /平常接着做任务.+近期细节/);
  assert.match(chineseCards[2], /核对刚讨论过的细节.+减少回查/);
  await screenshot('01-context-overview.png');
  await click('.context-settings-composition summary');
  assert.equal(await evaluate('document.querySelectorAll(".context-composition-legend dt").length'), 5);
  await screenshot('04-context-composition.png');
  await click('.context-settings-composition summary');

  await evaluate(`
    const backgroundToggle = document.querySelector('#context-settings-form .context-settings-section:last-child select');
    backgroundToggle.value = 'on';
    backgroundToggle.dispatchEvent(new Event('change', { bubbles: true }));
  `);
  await click('#context-settings-save');
  await until(async () => (await readSettings()).enabled, 'Could not save background setting');
  assert.equal((await readSettings()).budgets.codex, 450);
  assert.equal((await readSettings()).budgets.ollama, 60);
  await until(() => evaluate('document.querySelector("#context-settings-status").textContent === "已保存上下文设置"'),
    'Save result did not render');

  await click('.context-settings-section .context-settings-details summary');
  assert.match(await advancedCopy(), /陆续接入.+100 和 60.+同一档位使用同一预算/);
  await evaluate('document.querySelector(".context-settings-section .context-settings-details").scrollIntoView({ block: "center" })');
  await screenshot('06-context-copy-advanced.png');
  await click('.context-settings-details .room-text-action');
  assert.ok(await evaluate('document.querySelectorAll("[data-context-budget]").length > 3'));
  const antigravityInput = 'document.querySelector("[data-context-budget=antigravity]")';
  assert.equal(await evaluate(antigravityInput + '.valueAsNumber'), 100);
  const limits = await readSettings();
  assert.equal(await evaluate(antigravityInput + '.min'), String(limits.minBudget));
  assert.equal(await evaluate(antigravityInput + '.max'), String(limits.maxBudgets.antigravity));
  assert.match(await evaluate('document.querySelector(".context-settings-section .context-settings-details").textContent'),
    /Antigravity.+184,000 个 UTF-8 字节/);
  await click('.context-preset:nth-child(3)');
  assert.equal(await evaluate(antigravityInput + '.valueAsNumber'), 90);
  await evaluate(`
    const antigravityBudget = ${antigravityInput};
    antigravityBudget.value = '91';
    antigravityBudget.dispatchEvent(new Event('input', { bubbles: true }));
    antigravityBudget.value = '90';
    antigravityBudget.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  assert.equal(await evaluate(antigravityInput + '.validity.valid'), true);
  await click('#context-settings-save');
  await until(() => evaluate('document.querySelector("#context-settings-status").textContent === "已保存上下文设置"'),
    'Rich preset save result did not render');
  const rich = await readSettings();
  assert.equal(rich.preset, 'rich');
  assert.equal(rich.budgets.antigravity, 90);
  assert.equal(await evaluate(antigravityInput + '.valueAsNumber'), 90);
  await evaluate('document.querySelector("#context-budget-grid").scrollIntoView({ block: "center" })');
  await screenshot('05-context-advanced.png');

  await click('.context-preset:nth-child(2)');
  await evaluate(`
    const codexBudget = document.querySelector('[data-context-budget="codex"]');
    codexBudget.value = '1001';
    codexBudget.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  assert.equal(await evaluate('document.querySelector("#context-settings-save").disabled'), true);
  await evaluate(`
    codexBudget.value = '34';
    codexBudget.dispatchEvent(new Event('input', { bubbles: true }));
  `);
  await click('#context-settings-save');
  await until(async () => (await readSettings()).budgets.codex === 34, 'Individual budget did not save');
  let saved = await readSettings();
  assert.equal(saved.preset, 'balanced');
  assert.deepEqual(saved.overrides, { codex: 34 });
  assert.equal(saved.budgets.ollama, saved.presets.balanced.ollama);
  await until(() => evaluate('document.querySelector("#context-settings-status").textContent === "已保存上下文设置"'),
    'Individual save result did not render');

  await click('.context-preset:first-child');
  await click('#context-settings-save');
  await until(async () => (await readSettings()).preset === 'lean', 'Lean preset did not save');
  saved = await readSettings();
  assert.deepEqual(saved.overrides, {});
  assert.deepEqual(saved.budgets, saved.presets.lean);

  await evaluate('document.querySelector("#settings-dialog").close()');
  await until(() => evaluate('!document.querySelector("#context-settings-actions").matches(":not([hidden])")'), 'Settings did not close');
  await until(() => evaluate('!!document.querySelector(".notice .context-settings-link")'), 'Missing truncation shortcut');
  await click('.notice .context-settings-link');
  await until(() => evaluate('document.querySelector(".context-preset[aria-pressed=true]")?.textContent.includes("精简")'),
    'Omission shortcut did not restore the saved preset');
  await screenshot('02-lean-selected.png');

  await viewport(390, 780);
  await evaluate('document.querySelector("#settings-tab-context").scrollIntoView({ block: "nearest", inline: "nearest" })');
  assert.equal(await evaluate(`
    (() => {
      const panel = document.querySelector('#settings-dialog .settings-panels');
      return panel.scrollWidth <= panel.clientWidth;
    })()
  `), true);
  await screenshot('03-context-mobile.png');

  await evaluate('document.querySelector("#settings-dialog").close()');
  await evaluate("applyLanguage('en')");
  await until(() => evaluate('document.querySelector("#context-settings-actions").hidden'), 'Settings did not close before language switch');
  await evaluate(`
    window.contextTestOriginalFetch = window.fetch;
    window.fetch = (url, ...options) => url === '/api/context/settings'
      ? Promise.resolve(new Response('{"error":"Missing endpoint"}', { status: 404 }))
      : window.contextTestOriginalFetch(url, ...options);
  `);
  await evaluate("StarportSettings.open('context')");
  await until(() => evaluate('!document.querySelector("#context-update-status").hidden'), 'Older backend update status did not render');
  await evaluate('window.fetch = window.contextTestOriginalFetch');
  await until(() => evaluate('document.querySelector(".context-settings-intro")?.textContent.includes("How a new session picks up")'),
    'Context settings did not load in English after the backend became available');
  assert.match(await budgetCopy(), /up to about 60,000 estimated tokens.+content and tool limits/);
  const englishCards = await cardCopy();
  assert.match(englishCards[0], /quicker first reply after a handoff.+fewer recent messages/);
  assert.match(englishCards[1], /routine work.+recent detail/);
  assert.match(englishCards[2], /revisit details.+reduce lookups/);
  await click('.context-settings-section .context-settings-details summary');
  assert.match(await advancedCopy(), /different defaults as tools were added.+100k and 60k.+same budget within each preset/);

  await t.test('context model modes save and reopen in both languages', async () => {
    const tab = 'context', panel = '#settings-context';
    const key = 'summarizers', savedMessage = '已保存上下文设置';
    const selector = suffix => panel + ' ' + suffix;
    const get = suffix => 'document.querySelector(' + JSON.stringify(selector(suffix)) + ')';
    const mode = value => '[data-model-mode=' + value + ']';
    const group = get('.settings-model-modes');
    const picker = get('.wf-planners');
    const provider = get('.wf-planner > select:first-of-type');
    const model = get('.wf-planner .room-field-stack select');
    const save = '#context-settings-save';
    const status = '#context-settings-status';
    const stored = readSettings;
    const open = async language => {
      await evaluate(`(() => {
        if (document.querySelector('#settings-dialog').open) document.querySelector('#settings-dialog').close();
      })()`);
      await until(() => evaluate('!document.querySelector("#settings-dialog").open && document.querySelector("#context-settings-actions").hidden'),
        'Settings did not close');
      await evaluate(`applyLanguage(${JSON.stringify(language)}); StarportSettings.open(${JSON.stringify(tab)})`);
      await until(() => evaluate(`!!${group}?.getBoundingClientRect().width`), 'Model mode group did not open');
    };
    const expectMode = async value => {
      assert.equal(await evaluate(`${group}.querySelector('[aria-pressed=true]').dataset.modelMode`), value);
      assert.equal(await evaluate(`getComputedStyle(${picker}).display === 'none'`), value === 'main');
    };
    const clear = panel + ' .room-field-head > .room-text-action';
    const clearVisible = () => evaluate(`!!document.querySelector(${JSON.stringify(clear)}).getBoundingClientRect().width`);
    const hint = () => evaluate(get('.settings-model-modes + [role=status]') + '.textContent');
    const saveDisabled = () => evaluate(`document.querySelector(${JSON.stringify(save)}).disabled`);
    const scrollToModes = () => evaluate(`${group}.scrollIntoView({ block: 'center' })`);
    const saveModels = async expected => {
      await click(save);
      await until(() => evaluate(`document.querySelector(${JSON.stringify(status)}).textContent === ${JSON.stringify(savedMessage)}`),
        'Model configuration did not finish saving');
      assert.deepEqual((await stored())[key], expected);
    };
    const choose = async () => {
      await evaluate(`${provider}.value = 'codex'; ${provider}.dispatchEvent(new Event('change', { bubbles: true }));`);
      await until(() => evaluate(`!!${model}.querySelector('option[value=test-codex]')`), 'Codex test model did not load');
      await evaluate(`${model}.value = 'test-codex'; ${model}.dispatchEvent(new Event('change', { bubbles: true }));`);
    };
    const codex = [{ provider: 'codex', model: 'test-codex', effort: '' }];
    const layout = async narrow => {
      const info = await evaluate(`(() => {
        const modes = ${group};
        const [main, custom] = Array.from(modes.children, node => node.getBoundingClientRect());
        const panel = modes.closest('.settings-panels');
        return {
          equal: Math.abs(main.width - custom.width) < 1 && Math.abs(main.height - custom.height) < 1 && main.width > 0,
          stacked: main.top < custom.top,
          fits: [modes, panel, ${picker}].every(node => node.scrollWidth <= node.clientWidth)
        };
      })()`);
      assert.deepEqual(info, { equal: true, stacked: narrow, fits: true });
    };

    await viewport(1280, 900);
    await open('zh');
    assert.deepEqual((await stored())[key], []);
    await expectMode('main');
    assert.equal(await clearVisible(), false);
    assert.match(await hint(), /使用当前对话的伙伴.+指定专用模型/);
    await layout(false);
    await scrollToModes();
    await screenshot(`10-${tab}-main-sea.png`);
    await click(selector(mode('custom')));
    await expectMode('custom');
    assert.equal(await clearVisible(), false);
    assert.match(await hint(), /请至少选一个模型后再保存/);
    assert.equal(await saveDisabled(), true);
    await choose();
    assert.equal(await clearVisible(), true);
    await evaluate('window.modelTestPicker = ' + provider);
    await saveModels(codex);
    assert.equal(await evaluate(`window.modelTestPicker === ${provider}`), true);
    await open('zh');
    await expectMode('custom');
    await evaluate('window.modelTestPicker = ' + provider);
    await click(selector(mode('main')));
    await expectMode('main');
    assert.equal(await clearVisible(), false);
    await click(selector(mode('custom')));
    await expectMode('custom');
    assert.equal(await evaluate(`window.modelTestPicker === ${provider} && ${provider}.value === 'codex'`), true);
    await layout(false);
    await scrollToModes();
    await screenshot(`11-${tab}-custom-sea.png`);

    await click(selector(mode('main')));
    assert.equal(await saveDisabled(), false);
    await saveModels([]);
    await expectMode('main');
    assert.equal(await evaluate(provider + '.value'), '');
    assert.equal(await evaluate(model + '.disabled'), true);
    await open('zh');
    await expectMode('main');
    await click(selector(mode('custom')));
    await choose();
    await saveModels(codex);
    await click(clear);
    await expectMode('custom');
    assert.equal(await evaluate(provider + '.value'), '');
    assert.equal(await clearVisible(), false);
    assert.match(await hint(), /保存后将切回「跟随当前对话的伙伴」/);
    await saveModels([]);
    await expectMode('main');
    await open('en');
    await expectMode('main');
    assert.match(await evaluate(get(mode('main')) + '.textContent'), /^Use the current conversation’s companionInitial setting\./);
    assert.match(await evaluate(get(mode('custom')) + '.textContent'), /^Choose dedicated modelsChoose 1–3 models/);
    assert.match(await hint(), /Using the current companion at its default reasoning effort/);
    await scrollToModes();
    await screenshot(`12-${tab}-english.png`);

    await click(selector(mode('custom')));
    await choose();
    await viewport(390, 820);
    await evaluate(`document.querySelector('#settings-tab-${tab}').scrollIntoView({ block: 'nearest', inline: 'nearest' })`);
    for (const theme of ['sea', 'port', 'deep-space']) {
      await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await layout(true);
      await scrollToModes();
      await screenshot(`13-${tab}-narrow-${theme}.png`);
    }
    await evaluate("document.documentElement.dataset.theme = 'sea'");
  });

  await t.test('workflow settings save modes, individual presets and the shared limit in both languages', async () => {
    const panel = '#workflow-settings-content';
    const field = selector => 'document.querySelector(' + JSON.stringify(panel + ' ' + selector) + ')';
    const content = "document.querySelector('#workflow-settings-content')";
    const dialog = "document.querySelector('#settings-dialog')";
    const check = expression => until(() => evaluate(expression), expression);
    const open = async language => {
      await check('!' + dialog + '.open');
      await evaluate("applyLanguage(" + JSON.stringify(language) + "); StarportSettings.open('general')");
      await click('#settings-tab-workflows');
      await check(content + "?.querySelector('form')?.getBoundingClientRect().width > 0");
    };
    const settings = () => evaluate("api('/workflows/state?surface=workbench').then(data => data.settings)");
    const status = "document.querySelector('#workflow-settings-status')";
    const mode = value => `[name="companion-call-mode"][value="${value}"]`;
    const currentMode = () => evaluate(field('[name="companion-call-mode"]:checked') + '.value');
    const parent = language => language === 'zh'
      ? 'input[aria-label="允许调用 Fixture partner 的所有档位"]'
      : 'input[aria-label="Allow all presets for Fixture partner"]';
    const gears = '.workflow-call-gears input';
    const allowAll = '.workflow-call-allowlist-actions input';
    const limit = 'input[type=number]';
    const limitToggle = language => language === 'zh'
      ? 'input[aria-label="启用单步时限"]'
      : 'input[aria-label="Set a time limit per step"]';
    const readGears = () => evaluate(`Array.from(${content}.querySelectorAll('${gears}'), input => [input.labels[0].textContent.trim(), input.checked])`);
    const clickFooter = async selector => {
      const { x, y } = await evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        const rect = button.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        if (!button.contains(document.elementFromPoint(x, y))) throw Error('Footer button is not visible');
        return { x, y };
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    };

    await evaluate(dialog + '.close()');
    await open('zh');
    const defaults = await settings();
    assert.equal(defaults.companionCallMode, 'explicit');
    assert.equal(defaults.companionCallAllowlist, null);
    assert.equal(await currentMode(), 'explicit');
    assert.deepEqual(await evaluate(`Array.from(${content}.querySelectorAll('[name="companion-call-mode"]'),
      input => document.getElementById(input.getAttribute('aria-labelledby')).textContent)`),
    ['仅限协作架构', '明确要求时协作', '自主协作']);
    assert.match(await evaluate(content + '.innerText'), /允许调用的伙伴与档位/);
    assert.match(await evaluate(content + '.innerText'), /原话直接发给每位收件人，无需排程模型改写/);
    assert.match(await evaluate(content + '.innerText'), /各自并行独立回复，本轮不开放伙伴互调/);
    assert.equal(await evaluate(content + ".querySelectorAll('.wf-planners, [data-model-mode]').length"), 0);
    await click(panel + ' ' + mode('auto'));
    await click(panel + ' .workflow-call-companion summary');
    assert.deepEqual(await readGears(), [['Sol', true], ['Astra', true]]);
    await click(panel + ' .workflow-call-gears label:nth-child(2) input');
    assert.deepEqual(await readGears(), [['Sol', true], ['Astra', false]]);
    assert.equal(await evaluate(field(parent('zh')) + '.indeterminate'), true);
    assert.equal(await evaluate(field(allowAll) + '.checked'), false);
    await evaluate(dialog + ".querySelector('.settings-panels').scrollTop = 0");
    assert.equal(await evaluate(dialog + ".querySelector('.settings-panels').scrollHeight > " +
      dialog + ".querySelector('.settings-panels').clientHeight"), true);
    await screenshot('14-workflow-settings-footer.png');
    await clickFooter('#workflow-settings-save');
    await check(status + ".textContent === '已保存多伙伴调度设置'");
    const allowedSol = { [worker.id]: ['fixture-sol'] };
    const firstSave = await settings();
    assert.equal(firstSave.companionCallMode, 'auto');
    assert.deepEqual(firstSave.companionCallAllowlist, allowedSol);
    assert.equal(firstSave.stepLimitEnabled, false);
    await clickFooter('#settings-done');

    await open('en');
    assert.match(await evaluate(content + '.innerText'), /each receives your exact message.+replies independently in parallel.+companion calls are disabled/i);
    assert.match(await evaluate(content + '.innerText'), /Allowed companions and presets/);
    assert.deepEqual(await evaluate(`Array.from(${content}.querySelectorAll('[name="companion-call-mode"]'),
      input => document.getElementById(input.getAttribute('aria-labelledby')).textContent)`),
    ['Collaboration structures only', 'Collaborate on explicit request', 'Autonomous collaboration']);
    assert.equal(await currentMode(), 'auto');
    assert.equal(await evaluate(field(parent('en')) + '.indeterminate'), true);
    await click(panel + ' .workflow-call-companion summary');
    assert.deepEqual(await readGears(), [['Sol', true], ['Astra', false]]);
    await click(panel + ' ' + parent('en'));
    assert.deepEqual(await readGears(), [['Sol', true], ['Astra', true]]);
    await click(panel + ' ' + parent('en'));
    assert.deepEqual(await readGears(), [['Sol', false], ['Astra', false]]);
    await click(panel + ' .workflow-call-gears label:nth-child(2) input');
    await click(panel + ' ' + mode('architecture'));
    await click(panel + ' ' + limitToggle('en'));
    await evaluate(field(limit) + ".value = '2'");
    await clickFooter('#settings-done');
    assert.equal(await evaluate(dialog + '.open'), true);
    assert.deepEqual((await settings()).companionCallAllowlist, allowedSol);
    await evaluate(field(limit) + ".value = '45'");
    await click('#settings-tab-general');
    assert.equal(await evaluate("document.querySelector('#workflow-settings-actions').hidden"), true);
    await clickFooter('#settings-done');
    await check('!' + dialog + '.open');
    const saved = await settings();
    assert.equal(saved.companionCallMode, 'architecture');
    assert.deepEqual(saved.companionCallAllowlist, { [worker.id]: ['fixture-astra'] });
    assert.equal(saved.stepLimitEnabled, true);
    assert.equal(saved.stepMinutes, 45);

    await open('zh');
    assert.equal(await currentMode(), 'architecture');
    assert.equal(await evaluate(field(limit) + '.value'), '45');
    assert.equal(await evaluate(field(limitToggle('zh')) + '.checked'), true);
    assert.deepEqual(await readGears(), [['Sol', false], ['Astra', true]]);
    assert.equal(await evaluate(content + '.scrollWidth <= ' + content + '.clientWidth'), true);
  });
});

