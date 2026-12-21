import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

const original = '我原先想做两个安装包，但担心新手选错。能否只做一个，首次启动再下载？先聊聊。';
const improved = '先聊聊星港的安装方案。我担心两个安装包会让新手选错。能否只保留一个安装包，把可选资源留到首次启动时下载？';
const question = '首次对话期间需要暂停下载吗？';

test('prompt preview stays opt-in and reversible, preserves mentions and never sends',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-enhance-'));
    const shots = process.env.STARPORT_ENHANCE_SCREENSHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    const requests = [];
    let reply = () => ({ text: JSON.stringify({ text: improved, suggestions: [question] }) });
    const registry = { list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true },
      { ...PROVIDERS.ollama, installed: true, hasModels: true, version: '1.0' }],
      resolve: () => null, probe: async () => ({ loggedIn: true }), models: async () => ({ source: 'manual' }) };
    const hub = createHub({ dataDir: dir, port: 0, mobilePort: 0, registry, muteAlerts: true,
      seedBuiltinWorkbenchCompanions: true, workshopOptions: { autoRefresh: false }, pluginAi: { runOnce: async input => {
        requests.push(input);
        return reply(input);
      } } });
    let browser;
    t.after(async () => {
      await browser?.close();
      await hub.close();
      await rm(dir, { force: true, recursive: true, maxRetries: 12, retryDelay: 150 });
    });
    const url = 'http://127.0.0.1:' + await hub.listen();
    assert.notEqual(hub.server.address().port, 3210);
    const project = hub.store.workbench.create({ name: 'Design', workspace: dir });
    const chat = hub.store.newChat({ project_bound: 1, project_id: project.id, world_visible: 0,
      title: '安装体验', workspace: dir, provider: 'codex', options: { codex: { model: 'gpt-5' } } });
    const second = hub.store.newChat({ project_bound: 1, project_id: project.id, world_visible: 0, title: '其他对话', workspace: dir, provider: 'codex', options: { codex: { model: 'gpt-5' } } });
    hub.store.message(chat.id, 'user', 'codex', '星港要保留音乐播放器。', 'complete');
    hub.store.message(chat.id, 'assistant', 'codex', '可以保留播放器，插件和立绘按需下载。', 'complete');
    browser = await startEdge(join(dir, 'edge'));
    const { call, evaluate: js, wait, click, viewport, screenshot, escape } = browser;
    const shot = name => shots && screenshot(join(shots, name + '.png'));
    const draft = value => js('$("#prompt").value=' + JSON.stringify(value) + ';$("#prompt").dispatchEvent(new Event("input",{bubbles:true}))');
    const open = async () => {
      await click('#prompt-enhance');
      await wait('$("#enhance-dialog").open');
    };
    const generate = async () => {
      await click('#enhance-run');
      await wait('!$("#enhance-run").disabled');
    };
    await viewport(1440, 900);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("starport-language","zh");' });
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && !!window.StarportComposer');
    await wait('globalThis.StarportWorkflows?.status === "ready"');

    const mention = hub.workflows.createCompanion({ name: '同名', provider: 'codex' });
    hub.workflows.createCompanion({ name: '同名', provider: 'codex' });
    await js('StarportWorkflows.load({fresh:true})');
    await draft('@同名 先聊聊。');
    await js('StarportMentionPicker.bind(' + JSON.stringify({ id: mention.id, name: mention.name }) + ',0)');
    await wait('$("#composer-provider").hidden');
    await js('$("#prompt").setSelectionRange(5,7)');
    await open();
    assert.equal(await js('$("#enhance-model").textContent'), '尚未选择伙伴和模型');
    assert.equal(await js('$("#enhance-run").textContent'), '选择伙伴和模型');
    await click('#enhance-run');
    await wait('!!$("#room-provider-popover") && !$("#enhance-dialog").open');
    assert.equal(await js('$("#prompt-enhance").getAttribute("aria-expanded")'), 'true');
    await click('#room-provider-popover [data-companion-id=default_chatgpt] .gear-person-pick');
    await wait('!!document.querySelector(".gear-settings-dialog[open]")');
    await js(`(() => {
      const select = document.querySelector('.gear-settings-dialog select[aria-label="模型"]');
      select.value = '__custom__';
      select.dispatchEvent(new Event('change', {bubbles:true}));
      const model = document.querySelector('.gear-settings-dialog input[aria-label="模型 ID"]');
      model.value = 'fixture-enhancer';
      model.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await click('.gear-settings-dialog button[type=submit]');
    await wait('$("#enhance-dialog").open');
    assert.equal(requests.length, 0);
    assert.deepEqual(await js('[document.activeElement.id, $("#prompt").selectionStart, $("#prompt").selectionEnd, $("#composer-provider").hidden]'), ['enhance-run', 5, 7, true]);
    assert.deepEqual(await js('StarportMentionPicker.refs($("#prompt").value)'), [{ companionId: mention.id, start: 0, end: 3 }]);
    assert.match(await js('$("#enhance-model").textContent'), /fixture-enhancer/);
    await escape();
    await draft('');
    await js('openChat(' + JSON.stringify(chat.id) + ')');
    await wait('!document.querySelector("dialog[open]") && !state.openingChat && state.chat?.id===' + JSON.stringify(chat.id));
    assert.equal(await js('$("#prompt-enhance").disabled && getComputedStyle($("#prompt-enhance")).visibility === "hidden"'), true);
    const widthBeforeTyping = await js('$("#prompt").offsetWidth');
    await draft(original);
    await wait('!$("#prompt-enhance").disabled && $("#prompt-enhance").offsetWidth > 0');
    assert.equal(await js('$("#prompt").offsetWidth'), widthBeforeTyping);
    await shot('composer');
    await open();
    assert.match(await js('$("#enhance-model").textContent'), /Codex.*gpt-5/);
    assert.equal(await js('$("#enhance-context").checked'), true);
    assert.equal(requests.length, 0);
    await shot('preview-start');
    await generate();
    assert.equal(await js('$("#enhance-apply").hidden'), false, await js('$("#enhance-status").textContent'));
    assert.equal(requests.length, 1);
    assert.equal(JSON.parse(requests[0].prompt).recent.length, 2);
    assert.equal(await js('$("#enhance-output").textContent'), improved);
    assert.equal(await js('$("#enhance-source").textContent'), original);
    assert.equal(await js('$("#enhance-tips li").textContent'), question);
    assert.equal(await js('$("#prompt").value'), original);
    for (const [theme, width, lang] of [['sea', 1440, 'zh'], ['port', 1024, 'zh'], ['deep-space', 1280, 'en'],
      ['light', 1150, 'zh'], ['deep-space', 430, 'zh'], ['light', 320, 'en']]) {
      await viewport(width, 840);
      await js('StarportTheme.set("' + theme + '");applyLanguage("' + lang + '")');
      await wait('!!$("#enhance-dialog").open && !$("#enhance-apply").hidden');
      assert.equal(await js('$("#enhance-heading").textContent'), lang === 'en' ? 'Enhance prompt' : '增强提示词');
      assert.equal(await js('$("#enhance-run").textContent'), lang === 'en' ? 'Try again' : '重新生成');
      assert.match(await js('$("#enhance-status").textContent'), lang === 'en' ? /when to send/ : /不会发送/);
      assert.equal(await js('["#enhance-dialog","#enhance-dialog .dialog-body","#enhance-dialog .dialog-footer","#composer",".composer-input-row"].every(id=>{const node=$(id);return node.clientWidth>0 && node.scrollWidth <= node.clientWidth+1})'), true, theme + ' ' + width);
      await shot(theme + '-' + width);
    }
    await viewport(1280, 840);
    await js('applyLanguage("zh")');
    await click('#enhance-dismiss');
    assert.equal(await js('$("#prompt").value'), original);
    await open();
    await click('#enhance-context');
    await generate();
    assert.deepEqual(JSON.parse(requests.at(-1).prompt).recent, []);
    await click('#enhance-apply');
    assert.equal(await js('$("#prompt").value'), improved);
    assert.equal(await js('StarportDrafts.text()'), improved);
    assert.equal(await js('$("#enhance-dialog").open'), false);
    assert.equal(await js('$("#enhance-source").textContent'), '');
    assert.equal(hub.store.messages(chat.id).length, 2);
    assert.equal(await js('document.execCommand("undo");$("#prompt").value'), original);

    reply = () => ({ text: JSON.stringify({ text: '我决定只发一个安装包，现在就开始做。' }) });
    await open();
    await generate();
    assert.equal(await js('$("#enhance-source").textContent'), original);
    assert.match(await js('$("#enhance-status").textContent'), /核对/);
    assert.match(await js('$("#enhance-source mark").textContent'), /担心|能否|先聊聊/);
    assert.equal(await js('$("#enhance-output mark").textContent'), '决定');
    await shot('review-intent');
    await click('#enhance-context');
    assert.equal(await js('$("#enhance-source mark")'), null);
    assert.ok(await js('$("#enhance-apply").hidden'));
    await click('#enhance-dismiss');

    await draft('输入栏的动画保持 120 FPS。');
    reply = () => ({ text: JSON.stringify({ text: '输入栏的动画保持 60 FPS。' }) });
    await open();
    await generate();
    assert.equal(await js('$("#enhance-source mark").textContent'), '120 FPS');
    assert.equal(await js('$("#enhance-output mark").textContent'), '60 FPS');
    await click('#enhance-dismiss');
    await draft(original);

    reply = () => ({ text: 'not valid' });
    await open();
    await generate();
    assert.equal(await js('$("#enhance-apply").hidden'), true);
    assert.match(await js('$("#enhance-status").textContent'), /重试/);
    reply = () => ({ text: JSON.stringify({ text: '<img src=x onerror=alert(1)>', suggestions: ['<strong>plain</strong>'] }) });
    await generate();
    assert.equal(await js('$("#enhance-output img") || $("#enhance-tips strong")'), null);
    assert.match(await js('$("#enhance-output").textContent'), /^<img/);
    await escape();
    await wait('!$("#enhance-dialog").open');
    assert.equal(await js('$("#prompt").value'), original);

    const delayed = Promise.withResolvers();
    reply = () => delayed.promise;
    await open();
    const previous = requests.length;
    await click('#enhance-run');
    await until(() => requests.length > previous, 'preview request started');
    await escape();
    await until(() => requests.at(-1).signal.aborted, 'escape cancels inference');
    delayed.resolve({ text: JSON.stringify({ text: improved }) });
    assert.equal(await js('$("#prompt").value'), original);

    reply = () => ({ text: JSON.stringify({ text: improved }) });
    await open();
    await generate();
    await draft('从另一个窗口同步来的内容');
    assert.equal(await js('$("#enhance-dialog").open'), false);
    await click('#enhance-apply');
    assert.equal(await js('$("#prompt").value'), '从另一个窗口同步来的内容');
    await open();
    await generate();
    await js('openChat(' + JSON.stringify(second.id) + ')');
    await wait('!$("#enhance-dialog").open && !state.openingChat');
    assert.equal(await js('$("#prompt").value'), '');
    assert.equal(hub.store.messages(second.id).length, 0);

    const name = '林';
    const person = hub.workflows.createCompanion({ name, provider: 'codex', model: 'mock' }, { id: 'lin' });
    hub.workflows.createCompanion({ name, provider: 'codex', model: 'mock2' }, { id: 'lin2' });
    await js('StarportWorkflows.load()');
    await draft('@林 先讨论。');
    await js('StarportMentionPicker.bind(' + JSON.stringify({ id: person.id, name }) + ',0)');
    reply = () => ({ text: JSON.stringify({ text: '请 @另一位 先讨论。' }) });
    await open();
    await generate();
    assert.equal(await js('$("#enhance-apply").hidden'), true);
    assert.match(await js('$("#enhance-status").textContent'), /点名/);
    reply = () => ({ text: JSON.stringify({ text: '请 @林 先讨论一下这两种选择。' }) });
    await generate();
    assert.equal(await js('$("#enhance-apply").hidden'), false);
    await click('#enhance-apply');
    assert.deepEqual(await js('StarportMentionPicker.refs($("#prompt").value)'),
      [{ companionId: person.id, start: 2, end: 4 }]);
    assert.equal(await js('document.execCommand("undo");$("#prompt").value'), '@林 先讨论。');
    assert.deepEqual(await js('StarportMentionPicker.refs($("#prompt").value)'),
      [{ companionId: person.id, start: 0, end: 2 }]);
    assert.equal(await js('document.execCommand("redo");$("#prompt").value'), '请 @林 先讨论一下这两种选择。');
    assert.deepEqual(await js('StarportMentionPicker.refs($("#prompt").value)'),
      [{ companionId: person.id, start: 2, end: 4 }]);
    assert.equal(hub.store.messages(second.id).length, 0);

    await js('newChat();StarportAgentsRoom.selectCompanion(StarportWorkflows.companion("lin2"))');
    await wait('!state.chat && !state.openingChat && !document.querySelector("dialog[open]")');
    const chatCount = hub.store.db.prepare('SELECT COUNT(*) AS n FROM chats').get().n;
    await draft('帮我比较一下这两种方式。');
    reply = () => ({ text: JSON.stringify({ text: '请比较这两种方式的取舍。', suggestions: [] }) });
    await open();
    assert.equal(await js('$("#enhance-scope").hidden'), true);
    assert.match(await js('$("#enhance-model").textContent'), /Codex.*mock2/);
    await generate();
    assert.deepEqual(JSON.parse(requests.at(-1).prompt).recent, []);
    assert.equal(requests.at(-1).model, 'mock2');
    await click('#enhance-apply');
    assert.equal(await js('$("#prompt").value'), '请比较这两种方式的取舍。');
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM chats').get().n, chatCount);
    await draft(original);
    reply = () => { throw Error('fixture unavailable'); };
    await open();
    await generate();
    assert.equal(await js('$("#enhance-recover").textContent'), '去接入');
    assert.equal(await js('$("#enhance-source").textContent'), original);
    await click('#enhance-recover');
    await wait('!!document.querySelector(".setup-dialog[open]")');
    assert.equal(await js('$("#prompt").value'), original);
    await escape();
    const unsupported = hub.store.newChat({ project_bound: 1, world_visible: 0, title: 'Unsupported',
      provider: 'mcode', options: { mcode: { model: 'minimax' } } });
    await js('refreshList().then(() => openChat(' + JSON.stringify(unsupported.id) + '))');
    await draft(original);
    const originalQueue = await js('state.queueTarget');
    await js('window.normalDefer = queueTargetShouldDefer; queueTargetShouldDefer = () => true');
    await open();
    assert.equal(await js('$("#enhance-run").hidden && $("#enhance-recover").hidden'), true);
    assert.match(await js('$("#enhance-status").textContent'), /当前任务运行中/);
    await js('$("#enhance-run").click()');
    assert.equal(await js('!!$("#room-provider-popover")'), false);
    assert.deepEqual(await js('state.queueTarget'), originalQueue);
    await escape();
    await js('queueTargetShouldDefer = window.normalDefer');
    const template = hub.workflows.state({ surface: 'workbench' }).collaborations.find(item => item.engine === 'orchestrate');
    const assignments = Object.fromEntries(template.roles.map(role => [role.id, role.kind === 'lead' ? person.id : 'lin2']));
    await js(`api('/workbench/collab-preferences/' + ${JSON.stringify(template.id)}, 'PUT', ${JSON.stringify({ assignments })})
      .then(() => StarportWorkflows.load({fresh:true})).then(() => StarportAgentsRoom.setCollabMode(state.chat.id, ${JSON.stringify(template.id)}))`);
    await wait('StarportAgentsRoom.composerMode() === "collab"');

    const before = requests.length;
    const beginSwitch = async () => {
      await open();
      assert.equal(await js('$("#enhance-run").textContent'), '切换伙伴');
      await click('#enhance-run');
      await wait('!!$("#room-provider-popover")');
    };
    const editGear = (selector) => click('.gear-actions-menu ' + selector);
    const openGearMenu = () => click('#room-provider-popover [data-companion-id=lin2] .gear-person-expand');
    const saveModel = async (dialog, model) => {
      await wait(`!!document.querySelector(${JSON.stringify(dialog + ' select[aria-label="模型"]')})`);
      await js(`(() => {
        const form = document.querySelector(${JSON.stringify(dialog)});
        const name = form.querySelector('input[name=gearName]');
        if (name) { name.value = ${JSON.stringify(model)}; name.dispatchEvent(new Event('input',{bubbles:true})); }
        const select = form.querySelector('select[aria-label="模型"]');
        select.value = '__custom__';
        select.dispatchEvent(new Event('change',{bubbles:true}));
        const input = form.querySelector('input[aria-label="模型 ID"]');
        input.value = ${JSON.stringify(model)};
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await click(dialog + ' button[type=submit]');
    };
    const assertRecovered = async (model, mode = 'collab') => {
      await wait('$("#enhance-dialog").open');
      assert.match(await js('$("#enhance-model").textContent'), new RegExp(model));
      assert.equal(await js('$("#enhance-source").textContent'), await js('$("#prompt").value'));
      assert.equal(await js('StarportAgentsRoom.composerMode()'), mode);
      assert.equal(requests.length, before);
      await escape();
    };
    const resetMain = async () => {
      await wait('!queueTargetShouldDefer()');
      await js(`api('/workbench/chats/' + state.chat.id + '/companion', 'POST', {companionId:null})
        .then(() => api('/chats/' + state.chat.id, 'PATCH', {provider:'mcode',options:{model:'minimax'}}))
        .then(() => openChat(${JSON.stringify(unsupported.id)}))`);
      await wait('state.chat?.provider === "mcode" && !state.openingChat && !queueTargetShouldDefer()');
    };

    await beginSwitch();
    await openGearMenu();
    await editGear('.gear-add');
    await js('window.deferBeforeSave = queueTargetShouldDefer; queueTargetShouldDefer = () => true');
    await saveModel('.gear-settings-dialog[open]', 'recovery-became-busy');
    await wait('!document.querySelector(".gear-settings-dialog[open]")');
    assert.deepEqual(await js('state.queueTarget'), originalQueue);
    assert.equal(await js('state.chat.provider'), 'mcode');
    assert.equal(await js('$("#enhance-dialog").open'), false);
    await js('queueTargetShouldDefer = window.deferBeforeSave');

    await beginSwitch();
    await openGearMenu();
    await editGear('.gear-add');
    await saveModel('.gear-settings-dialog[open]', 'recovery-added');
    await assertRecovered('recovery-added');

    await resetMain();
    await beginSwitch();
    await openGearMenu();
    await editGear('.gear-edit');
    await saveModel('.gear-settings-dialog[open]', 'recovery-edited');
    await assertRecovered('recovery-edited');

    await resetMain();
    await beginSwitch();
    await click('#room-provider-popover .gear-add:not(.gear-extra-tool)');
    await wait('!!$("#agent-desk-dialog[open]")');
    await js(`(() => {
      const name = document.querySelector('#agent-desk-dialog[open] input[maxlength="40"]');
      name.value = 'Recovery companion';
      name.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await click('#agent-desk-dialog[open] button[type=submit]');
    await saveModel('#agent-desk-dialog[open]', 'recovery-new');
    await assertRecovered('recovery-new');

    await resetMain();
    await draft('@林 先讨论。');
    await js('StarportMentionPicker.bind(' + JSON.stringify({ id: person.id, name }) + ',0)');
    await beginSwitch();
    await click('#room-provider-popover .gear-extra-tool[data-provider=ollama]');
    await wait('!!$("#agent-desk-dialog[open]")');
    await click('#agent-desk-dialog[open] button[type=submit]');
    await saveModel('#agent-desk-dialog[open]', 'recovery-ollama');
    await assertRecovered('recovery-ollama', 'dispatch');
    assert.deepEqual(await js('StarportMentionPicker.refs($("#prompt").value)'),
      [{ companionId: person.id, start: 0, end: 2 }]);
    assert.equal(requests.length, before);
    assert.equal(await js('state.chat.id'), unsupported.id);
    assert.deepEqual(browser.errors, []);
  });
