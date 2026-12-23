import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('first contact in five isolated tool environments', { skip: !existsSync(edge), timeout: 90000 }, async t => {
  const cases = [
    { name: 'zero tools', providerId: null },
    { name: 'Claude only', providerId: 'claude', companion: 'default_claude', model: 'claude-sonnet-4-6' },
    { name: 'Codex only', providerId: 'codex', companion: 'default_chatgpt', model: 'gpt-5' },
    { name: 'DeepSeek only', providerId: 'deepseek', companion: 'default_deepseek', model: 'deepseek-v4-flash' },
    { name: 'Ollama only', providerId: 'ollama', model: 'llama3.2' }
  ];
  for (const { name, providerId, companion, model } of cases) await t.test(name, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-first-contact-'));
    const ready = providerId ? { installed: true, status: 'installed', version: '1.0',
      loggedIn: providerId === 'deepseek' || providerId === 'ollama' ? null : true,
      ...(providerId === 'ollama' ? { hasModels: true } : {}) } : null;
    const registry = { list: async () => Object.values(PROVIDERS).map(p => ({
      ...p, ...(p.id === providerId ? ready : { installed: false, status: 'missing' })
    })), resolve: () => null, probe: async () => ready, record() {} };
    const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true, registry,
      seedBuiltinWorkbenchCompanions: true });
    let browser;
    t.after(async () => {
      try { await browser?.close(); }
      finally {
        await hub.close();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      }
    });
    const url = 'http://127.0.0.1:' + await hub.listen();
    browser = await startEdge(join(dir, 'profile'));
    const { call, click, evaluate, wait, viewport, escape } = browser;
    const q = JSON.stringify;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      localStorage.setItem('hub-provider', 'codex');
      const original = window.fetch;
      window.firstContact = ${q(ready)};
      window.fetch = (url, options) => {
        if (url === '/api/providers/setup/check') {
          const { id } = JSON.parse(options.body);
          return Promise.resolve(Response.json({ ...provider(id), ...window.firstContact }));
        }
        if (String(url).startsWith('/api/providers/' + ${q(providerId)} + '/models')) {
          const models = window.fixtureModels || [${q(model)}];
          return new Promise(resolve => setTimeout(() => resolve(Response.json({ source: 'native', models: models.map(id => ({ id, label: id,
            ...(${q(providerId)} === 'deepseek' ? { provider: 'deepseek-official' } : {}) })) })), window.fixtureCatalogDelay || 0));
        }
        return original(url, options);
      };
    })()` });
    await viewport(430, 850);
    await call('Page.navigate', { url });
    await wait('!!document.querySelector(".first-theme-dialog[open]") && !!document.querySelector(".welcome-companion-card")');
    await click('.first-theme-dialog [data-theme-choice="sea"]');
    await wait('!document.querySelector(".first-theme-dialog")');
    assert.deepEqual(await evaluate('[currentId(), $("#composer-permission").hidden, $("#context-indicator").hidden, $("#welcome-setup-intro").hidden]'),
      [null, true, true, Boolean(providerId)]);
    await evaluate('$("#prompt").value = "Keep this draft"; $("#prompt").dispatchEvent(new Event("input", { bubbles: true }));');
    await click('#send');
    await wait('!!$("#room-provider-popover")');
    assert.equal(await evaluate('!!document.querySelector(".setup-dialog[open]")'), false);
    assert.equal(await evaluate('$("#prompt").value'), 'Keep this draft');
    if (companion) {
      assert.equal(await evaluate('$("#room-provider-popover .gear-person").dataset.companionId'), companion);
      await click(`#room-provider-popover [data-companion-id="${companion}"] .gear-person-pick`);
      await wait('!!document.querySelector(".gear-settings-dialog[open]")');
      assert.equal(await evaluate('document.querySelector(".gear-settings-dialog select").value'), providerId);
      assert.equal(await evaluate('$("#prompt").value'), 'Keep this draft');
      await escape();
    } else await escape();

    if (['claude', 'codex'].includes(providerId)) {
      await evaluate('StarportWorkflows.ensureChat({requireModel:false})');
      const container = await evaluate('state.chat.id');
      assert.equal(hub.store.chat(container).options.placeholderProvider, true);
      await call('Page.reload');
      await wait(`globalThis.StarportWorkflows?.status === "ready" && state.chat?.id === ${q(container)}`);
      assert.deepEqual(await evaluate('[$("#composer-provider").textContent, $("#composer-permission").hidden, $("#context-indicator").hidden]'),
        ['Select a model', true, true]);
      await evaluate(`(() => {
        $("#prompt").value = "Keep the empty chat draft";
        $("#prompt").dispatchEvent(new Event("input", {bubbles:true}));
        const request = window.fetch;
        window.messagePosts = [];
        window.fetch = (url, options) => {
          if (options?.method === "POST" && String(url).endsWith("/messages")) messagePosts.push(url);
          return request(url, options);
        };
      })()`);
      await click('#send');
      await wait('!!$("#room-provider-popover")');
      assert.deepEqual(await evaluate('messagePosts'), []);
      assert.equal(await evaluate('!!document.querySelector(".setup-dialog[open]")'), false);
      await escape();

      if (providerId === 'claude') {
        await click('#prompt-enhance');
        await wait('$("#enhance-dialog").open');
        assert.equal(await evaluate('$("#enhance-run").textContent'), 'Choose companion & model');
        await click('#enhance-run');
        await wait('!!$("#room-provider-popover")');
        assert.equal(await evaluate('!!document.querySelector(".setup-dialog[open]")'), false);
        assert.equal(await evaluate('$("#room-provider-popover .gear-person").dataset.companionId'), companion);
        await escape();
      } else {
        await evaluate('switchProvider("codex")');
        await wait('!unselectedContainer() && !$("#composer-permission").hidden && !$("#context-indicator").hidden');
        assert.equal(hub.store.chat(container).options.placeholderProvider, undefined);
        assert.equal(hub.store.chat(container).options.directToolSelected, true);
      }
      assert.equal(await evaluate('$("#prompt").value'), 'Keep the empty chat draft');
      assert.equal(hub.store.messages(container).length, 0);
    }

    if (providerId === 'ollama') {
      await wait('StarportSetup.readiness("deepseek", "deepseek", null).probes.some(probe => probe[2] === "confirmed")');
      assert.equal(await evaluate('document.querySelectorAll("#welcome-providers [data-readiness=connect]").length'), 10);
      await evaluate('window.fixtureModels = ["llama3.2", "qwen3"]; window.fixtureCatalogDelay = 2000; StarportProviderCatalog.invalidate("ollama"); StarportAgentsRoom.scheduleRender()');
      await click('#composer-provider');
      await wait('StarportSetup.readiness("qwen", "qwen", null).probes.some(probe => probe[2] === "timeout")');
      assert.equal(await evaluate('$("#welcome-providers [data-companion-id=default_qwen]").dataset.readiness'), 'connect');
      await wait('$("#room-provider-popover .gear-person")?.dataset.companionId === "default_qwen"');
      assert.equal(await evaluate('$("#welcome-providers [data-companion-id=default_qwen]").dataset.readiness'), 'select-model');
      await escape();
      await click('#composer-provider');
      assert.deepEqual(await evaluate('[...document.querySelectorAll("#room-provider-popover > :not(.gear-person)")].map(node => node.textContent)'),
        ['＋ New companion']);
      await click('#room-provider-popover .gear-add');
      await wait('!!document.querySelector("#agent-desk-dialog[open]")');
      assert.equal(await evaluate('document.querySelector("#agent-desk-dialog select").value'), 'ollama');
      await escape();
      const extra = '.welcome-connection-links button:first-child';
      assert.match(await evaluate(`$(${q(extra)}).textContent`), /Use Ollama/);
      await click(extra);
      await wait('!!document.querySelector(".companion-settings-dialog[open]") || !!$("#agent-desk-dialog[open]")');
      await escape();
      await evaluate('StarportAgentsRoom.selectProviderOrCompanion("ollama")');
      await wait('currentId() === "ollama"');
      assert.deepEqual(await evaluate('[$("#context-indicator").hidden, $("#composer-permission").hidden]'), [true, true]);
      await evaluate('state.options.ollama = {model:"llama3.2"}; StarportContext.render()');
      await click('#context-indicator');
      await wait('$("#context-dialog").open');
      await evaluate('state.options.ollama.model = ""; renderFeatures()');
      assert.deepEqual(await evaluate('[$("#context-indicator").hidden, $("#context-dialog").open]'), [true, false]);
      await evaluate('newChat(); Object.assign(provider("ollama"), {version:"",hasModels:false}); window.firstContact = {version:"", hasModels:false}; StarportAgentsRoom.scheduleRender()');
      await wait('!$("#welcome-setup-intro").hidden');
      await click(extra);
      await wait('document.querySelector(".setup-dialog[open]")?.dataset.state === "offline"');
      await escape();
      await evaluate('createDraftChat({requireModel:false}).then(() => renderView())');
      const container = await evaluate('state.chat.id');
      assert.equal(hub.store.chat(container).options.placeholderProvider, true);
      await evaluate('$("#prompt").value = "Keep empty container draft"; $("#prompt").dispatchEvent(new Event("input", {bubbles:true}))');
      await click('#send');
      await wait('!!$("#room-provider-popover")');
      assert.equal(await evaluate('state.chat.id'), container);
      assert.equal(await evaluate('$("#prompt").value'), 'Keep empty container draft');
      assert.equal(hub.store.messages(container).length, 0);
      assert.equal(await evaluate('!!document.querySelector(".setup-dialog[open]")'), false);
      await escape();
    }

    if (providerId === 'claude') {
      const chat = hub.store.newChat({ title: 'Existing', provider: 'claude', project_bound: 1, world_visible: 0,
        options: { directToolSelected: true } });
      await evaluate(`refreshList().then(() => openChat(${q(chat.id)}))`);
      await evaluate(`Object.assign(provider("claude"), {installed:false,status:"missing"}); window.firstContact = {installed:false,status:"missing"};
        $("#prompt").value = "Keep the existing chat draft"; $("#prompt").dispatchEvent(new Event("input", {bubbles:true}));`);
      await click('#send');
      await wait('document.querySelector(".setup-dialog[open]")?.dataset.state === "missing"');
      await evaluate('window.firstContact = { installed:true, status:"installed", loggedIn:true, verification:{ok:false} }');
      await click('.setup-probe');
      await wait('document.querySelector(".setup-dialog[data-state=failed] .primary-button")?.textContent === "Select a model"');
      await click('.setup-dialog .primary-button');
      await wait('!!document.querySelector(".gear-settings-dialog[open]")');
      await wait(`!!document.querySelector('.gear-settings-dialog option[value="${model}"]')`);
      await evaluate(`(() => {
        const select = document.querySelector('.gear-settings-dialog select[aria-label=Model]');
        select.value = ${q(model)};
        select.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await click('.gear-settings-dialog button[type=submit]');
      await wait(`state.chat?.id === ${q(chat.id)} && opts().model === ${q(model)}`);
      assert.equal(await evaluate('$("#prompt").value'), 'Keep the existing chat draft');
      assert.equal(hub.store.messages(chat.id).length, 0);
      ready.verification = { ok: true };
      await evaluate('refreshList().then(() => newChat())');
      await click('#welcome-providers [data-companion-id=default_claude] .welcome-companion-pick');
      await wait('!state.chat && currentId() === "claude"');
      ready.loggedIn = false;
      await call('Page.reload');
      await wait('typeof state !== "undefined" && state.loaded && globalThis.StarportWorkflows?.status === "ready" && currentId() === "claude"');
      await wait('$("#welcome-providers [data-companion-id=default_claude]")?.dataset.readiness === "login"');
    }

    if (!providerId) {
      for (const theme of ['sea', 'port', 'deep-space', 'light']) {
        await evaluate(`StarportTheme.set(${q(theme)})`);
        for (const width of [320, 390, 430, 1440]) {
          await viewport(width, 850);
          for (const language of ['en', 'zh']) {
            await evaluate(`applyLanguage(${q(language)}); new Promise(resolve => requestAnimationFrame(resolve))`);
            assert.ok(await evaluate(`[...document.querySelectorAll('#welcome, .welcome-companion-card, .welcome-companion-waiting')]
              .every(node => node.scrollWidth <= node.clientWidth + 1) && document.documentElement.scrollWidth <= innerWidth`),
            `${theme}/${width}/${language}`);
          }
        }
      }
    }
    assert.equal(hub.store.db.prepare('SELECT count(*) AS n FROM chats').get().n, providerId === 'claude' ? 2 : ['codex', 'ollama'].includes(providerId) ? 1 : 0);
    assert.deepEqual(browser.errors, []);
  });
});

test('draft send stays with its chosen gear across a connection failure and preserves attachments', {
  skip: !existsSync(edge), timeout: 35000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-send-target-'));
  const registry = { list: async () => ['claude', 'codex'].map(id => ({ ...PROVIDERS[id], installed: true, loggedIn: true })),
    resolve: () => null, record() {} };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true, registry });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });
  const comp = hub.workflows.createCompanion({ name: 'Two providers', provider: 'claude', gears: [
    { id: 'primary', provider: 'claude', name: 'My Claude', model: 'claude-fixture' },
    { id: 'backup', provider: 'codex', name: 'My Codex', model: 'gpt-5' }
  ] });
  const q = JSON.stringify;
  const url = 'http://127.0.0.1:' + await hub.listen();
  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, wait } = browser;
  await call('Page.navigate', { url });
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="sea"]');
  await wait('!document.querySelector(".first-theme-dialog") && currentId() === "claude"');
  await evaluate(`$("#prompt").value = "Private draft";
    $("#prompt").dispatchEvent(new Event("input",{bubbles:true}));
    StarportComposer.ids = () => ["attachment-fixture"];
    StarportComposer.beforeSend = () => new Promise(resolve => { window.releaseSend = resolve; });`);
  await click('#send');
  await wait('typeof window.releaseSend === "function"');
  await evaluate('provider("claude").verification = { ok: false }; StarportAgentsRoom.scheduleRender()');
  const card = '#welcome-providers [data-companion-id="' + comp.id + '"]';
  await wait(`document.querySelector(${q('#sidebar-companion-list [data-companion-id="' + comp.id + '"] .room-member-status')})?.textContent.match(/Last request failed|上次调用失败/)`);
  assert.equal(await evaluate(`$(${q(card)}).dataset.readiness`), 'ready');
  assert.match(await evaluate(`$(${q(card + ' .welcome-companion-gear')}).textContent`), /My Claude/);
  assert.deepEqual(await evaluate('[currentId(), $("#composer-provider").dataset.readiness]'), ['claude', 'ready']);
  await evaluate('window.releaseSend()');
  await wait('!sendingMessage');
  assert.deepEqual(await evaluate('[state.chat, $("#prompt").value, StarportComposer.ids()]'),
    [null, 'Private draft', ['attachment-fixture']]);
  assert.match(await evaluate('$("#toast").textContent'), /confirm|确认/i);
  const expectedTarget = { companionId: comp.id, gearId: 'primary', provider: 'claude',
    model: 'claude-fixture', effort: '', service: '' };
  const post = (path, data) => fetch(url + '/api' + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token }, body: JSON.stringify(data) });
  const body = { companionId: comp.id, gearId: 'primary', provider: 'claude', expectedTarget };
  const created = await post('/workbench/chats', body);
  assert.equal(created.status, 201, await created.clone().text());
  const chat = await created.json();
  hub.workflows.updateCompanion(comp.id, { gears: comp.gears.map(gear =>
    gear.id === 'primary' ? { ...gear, model: 'claude-different' } : gear) });
  assert.equal((await post('/workbench/chats', body)).status, 409);
  assert.equal((await post('/chats/' + chat.id + '/messages', { ...body, text: 'Private draft' })).status, 409);
  assert.equal(hub.store.messages(chat.id).length, 0);
  assert.equal(hub.store.db.prepare('SELECT count(*) AS n FROM chats').get().n, 1);
  assert.deepEqual(browser.errors, []);
});

test('one failed request keeps its companion selectable, and only a real setup problem asks to connect', {
  skip: !existsSync(edge), timeout: 45000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-failed-call-'));
  const verified = {};
  let revision = 0, fail = true;
  const statuses = ['claude', 'codex'].map(id => ({ ...PROVIDERS[id], installed: true, status: 'installed', loggedIn: true }));
  const registry = {
    list: async () => statuses.map(p => ({ ...p, verification: verified[p.id] || null })),
    probe: async id => ({ ...statuses.find(p => p.id === id), verification: verified[id] || null }),
    models: async () => ({ models: [] }), verifications: () => verified,
    resolve: () => ({ command: process.execPath, prefixArgs: [], source: 'fixture' }),
    record: (id, ok, error) => { verified[id] = { ok, error, date: new Date().toISOString(), revision: ++revision }; }
  };
  const reply = async ({ emit }) => {
    if (fail) throw Error('Temporary upstream timeout');
    emit({ type: 'delta', text: 'Fixture reply' });
  };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true, registry,
    implementations: { codex: reply, claude: reply } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });
  const gpt = hub.workflows.createCompanion({ name: 'Failing GPT', provider: 'codex',
    gears: [{ id: 'gpt', provider: 'codex', name: 'My GPT', model: 'gpt-5' }] });
  const other = hub.workflows.createCompanion({ name: 'Other companion', provider: 'claude',
    gears: [{ id: 'other', provider: 'claude', name: 'My Claude', model: 'claude-fixture' }] });
  const url = 'http://127.0.0.1:' + await hub.listen();
  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, wait } = browser;
  const q = JSON.stringify;
  const row = comp => '#sidebar-companion-list [data-companion-id="' + comp.id + '"]';
  const status = comp => `document.querySelector(${q(row(comp) + ' .room-member-status')})?.textContent.trim()`;
  const link = comp => `!!document.querySelector(${q(row(comp) + ' .companion-setup-link')})`;
  const pick = async comp => {
    await click(row(comp) + ' .room-member-main');
    await wait(`StarportAgentsRoom.activeCompanion()?.id === ${q(comp.id)}`);
    assert.equal(await evaluate('!!document.querySelector(".setup-dialog[open]")'), false);
    // Let the switch settle: a click milliseconds later could meet the previous switch's late refresh.
    await evaluate('refresh().then(() => true)');
    await wait(`currentId() === ${q(comp.provider)} && (!state.chat || state.chat.provider === ${q(comp.provider)})`);
  };
  // A refresh is dropped when a live update overtakes it, so ask again until the page agrees.
  const settled = (expression, message) => wait(`refreshList().then(() => new Promise(requestAnimationFrame)).then(() => ${expression})`, message);
  await call('Page.navigate', { url });
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await click('.first-theme-dialog [data-theme-choice="sea"]');
  await wait(`!document.querySelector(".first-theme-dialog") && !!document.querySelector(${q(row(gpt))})`);
  await evaluate('applyLanguage("zh")');
  await pick(gpt);
  const send = async text => {
    await evaluate(`$("#prompt").value = ${q(text)}; $("#prompt").dispatchEvent(new Event("input", {bubbles:true}))`);
    await click('#send');
  };
  await send('First question');
  await wait('provider("codex").verification?.ok === false && !state.run');
  await wait(`${link(gpt)} || ${status(gpt)} === "上次调用失败"`);
  assert.equal(await evaluate(link(gpt)), false, 'one failed request must not ask to connect again');

  // Leave and come back: the click selects the companion instead of opening the connection check.
  await pick(other);
  await pick(gpt);

  // The next successful reply clears the hint without a refresh.
  fail = false;
  await send('Second question');
  await wait('provider("codex").verification?.ok === true && !state.run');
  await wait(status(gpt) + ' !== "上次调用失败"');
  assert.equal(await evaluate(link(gpt)), false);

  // Signed out, missing or unable to start still asks the user to connect.
  const codex = statuses.find(p => p.id === 'codex');
  for (const problem of [{ loggedIn: false }, { installed: false, status: 'missing' }, { status: 'check-failed' }]) {
    Object.assign(codex, { installed: true, status: 'installed', loggedIn: true });
    await settled('!' + link(gpt), 'usable again');
    Object.assign(codex, problem);
    await settled(link(gpt), JSON.stringify(problem));
  }
  await click(row(gpt) + ' .companion-setup-link');
  await wait('!!document.querySelector(".setup-dialog[open]")');
  assert.deepEqual(browser.errors, []);
});

test('late model catalogs only update their own workspace cache', {
  skip: !existsSync(edge), timeout: 35000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-late-catalog-'));
  const registry = { list: async () => [{ ...PROVIDERS.ollama, installed: true, version: '1', hasModels: true }],
    resolve: () => null, record() {} };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true, registry });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });
  const url = 'http://127.0.0.1:' + await hub.listen();
  browser = await startEdge(join(dir, 'profile'));
  const { call, evaluate, wait } = browser;
  await call('Page.navigate', { url });
  await wait('typeof state !== "undefined" && state.loaded && !!provider("ollama")');
  await evaluate(`window.catalogResult = runtimeId => ({
      runtimeId, verification: {ok: runtimeId === "new"}, models: [{id:"llama3.2"}], source:"native"
    });
    window.catalogRequest = url => new URLSearchParams(url.split("?")[1]).get("workspace") === "old"
      ? new Promise(resolve => { window.finishOldCatalog = () => resolve(catalogResult("old")); })
      : Promise.resolve(catalogResult("new"));
    state.workspace = "old";
    void (window.oldCatalog = StarportProviderCatalog.fetch("ollama", "old", catalogRequest));`);
  await wait('typeof window.finishOldCatalog === "function"');
  await evaluate('state.workspace = "new"; StarportProviderCatalog.fetch("ollama", "new", catalogRequest)');
  const status = '[provider("ollama").runtimeId, provider("ollama").verification?.ok]';
  assert.deepEqual(await evaluate(status), ['new', true]);
  await evaluate(`finishOldCatalog(); oldCatalog.then(() => {
    document.dispatchEvent(new CustomEvent("starport-model-catalog",
      { detail: {provider:"ollama", workspace:"new", data:catalogResult("superseded")} }));
  })`);
  assert.equal(await evaluate('StarportProviderCatalog.peek("ollama", "old")?.runtimeId'), 'old');
  assert.deepEqual(await evaluate(status), ['new', true]);
  assert.deepEqual(browser.errors, []);
});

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
