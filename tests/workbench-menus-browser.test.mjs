import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FileActions } from '../src/files.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

const output = process.env.STARPORT_MENU_SCREENSHOTS;
const js = JSON.stringify;
const chatMenu = '#chat-actions-menu';
const fileMenu = '#file-actions-menu';
const messageMenu = '#message-actions-menu';
const panel = '#mounted-folders-popover';
const searchMenu = '#workbench-search-menu';
const addMenu = '#add-menu';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=';

test('workbench menus in isolated Edge', { skip: !existsSync(edge), timeout: 120_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'starport-menus-'));
  const workspace = join(temp, 'chat-workspace');
  const defaults = join(temp, 'project-workspace');
  const folder = join(workspace, 'drafts');
  await mkdir(folder, { recursive: true });
  await mkdir(defaults);
  const file = join(workspace, 'notes.txt');
  await writeFile(file, 'Isolated notes');
  await writeFile(join(workspace, 'diagram.png'), Buffer.from(png, 'base64'));
  await writeFile(join(workspace, 'sample.cmd'), '@echo off\n');
  const opened = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: join(temp, 'data'),
    registry: {
      list: async () => [
        { ...PROVIDERS.codex, nativeGoal: true, nativePlan: true, installed: true, loggedIn: true },
        { ...PROVIDERS.ollama, installed: true, loggedIn: true }
      ],
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({}), models: async () => ({ models: [] }), record() {}
    },
    implementations: {
      codex: async ({ emit }) => { await hold; emit({ type: 'final-answer', text: 'Fixture finished.' }); }
    },
    fileActions: new FileActions({ launch: async (action, path) => { opened.push([action, path]); return {}; } }),
    seedBuiltinWorkbenchCompanions: false
  });
  let browser;
  t.after(async () => {
    release();
    try { await browser?.close(); } finally {
      try { await hub.close(); } finally { await rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 }); }
    }
  });
  const { store, attachments } = hub;
  const project = store.workbench.create({ name: 'Project atlas', workspace: defaults });
  const chat = store.newChat({
    title: 'Field notes from the test workspace',
    project_id: project.id, project_bound: 1, workspace, world_visible: 0, provider: 'codex',
    options: { codex: { model: 'gpt-5.5' } }
  });
  const plainChat = store.newChat({
    title: 'Minimal provider', project_bound: 1, workspace, world_visible: 0, provider: 'ollama'
  });
  const folderAttachment = await attachments.folder(folder);
  const imageAttachment = await attachments.upload({ name: 'picture.png', data: png });
  const fileAttachment = await attachments.upload({ name: 'letter.txt', data: 'aGk=' });
  const user = store.message(chat.id, 'user', 'codex', 'A selected phrase can still use the browser menu.', 'complete', {
    attachments: [folderAttachment, imageAttachment, fileAttachment]
  });
  const reply = store.message(chat.id, 'assistant', 'codex',
    'A reply with [website](https://example.org/), [file](notes.txt#L1), [folder](./drafts), [image](diagram.png) and [script](sample.cmd).');
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  t.diagnostic('Temporary Edge and hub port ' + port);
  browser = await startEdge(join(temp, 'edge'));
  const { call, click, evaluate, wait, viewport, screenshot, escape } = browser;
  if (output) await mkdir(output, { recursive: true });
  const shot = name => output ? screenshot(join(output, name + '.png')) : null;
  await viewport(1440, 900);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { window.copied = text; },
      write: async ([item]) => {
        if (item.types.includes('image/png')) {
          window.copiedImage = (await item.getType('image/png')).size;
          return;
        }
        window.copiedHtml = await (await item.getType('text/html')).text();
        window.copied = await (await item.getType('text/plain')).text();
      }
    } });
  ` });
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('typeof state !== "undefined" && state.chats.length && window.StarportWorkflows?.status === "ready"');
  await evaluate(`applyLanguage("zh"); openChat(${js(chat.id)})`);
  const chatRow = `.chat-row[data-chat-id="${chat.id}"]`;
  const projectRow = `.group-heading[data-group-id="${project.id}"]`;
  const userRow = `[data-message-id="${user.id}"]`;
  const replyRow = `[data-message-id="${reply.id}"]`;
  const visible = selector => `$(${js(selector)})?.getClientRects().length > 0`;
  const labels = menu => evaluate(`[...$(${js(menu)}).querySelectorAll('[role^=menuitem]')].map(item => item.textContent.trim())`);
  const choose = (menu, label) => evaluate(`[...$(${js(menu)}).querySelectorAll('button')].find(item => item.textContent.trim() === ${js(label)}).click()`);
  const rightClick = async selector => {
    const point = await evaluate(`(() => {
      const target = $(${js(selector)});
      target.scrollIntoView({ block: 'nearest' });
      const r = target.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, ...point, button: 'right', clickCount: 1 });
    }
  };
  const allowed = selector => evaluate(`$(${js(selector)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  const withinViewport = selector => evaluate(`(() => {
    const r = $(${js(selector)}).getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  })()`);
  await wait(visible(userRow + ' .message-body'));

  await t.test('sidebar right-click and more agree across themes, including narrow layout', async () => {
    const chatLabels = ['重命名', '移动到项目', '导出对话', '工作文件夹', '知识库', '删除对话'];
    const projectLabels = ['重命名', '文件夹与工具', '项目记忆', '知识库', '工作流', '删除项目'];
    for (const theme of ['sea', 'port', 'deep-space', 'light']) {
      await evaluate(`StarportTheme.set(${js(theme)})`);
      await rightClick(chatRow + ' .chat-link');
      await wait(visible(chatMenu));
      assert.deepEqual(await labels(chatMenu), chatLabels);
      assert.equal(await withinViewport(chatMenu), true);
      await shot(theme + '-chat');
      await escape();
      await click(chatRow + ' .chat-more');
      assert.deepEqual(await labels(chatMenu), chatLabels);
      await escape();
      await rightClick(projectRow + ' .group-toggle');
      assert.deepEqual(await labels(chatMenu), projectLabels);
      await escape();
      await click(projectRow + ' [aria-haspopup=menu]');
      assert.deepEqual(await labels(chatMenu), projectLabels);
      if (theme === 'sea') await shot('sea-project');
      await escape();
    }
    await viewport(430, 820);
    await wait('innerWidth === 430 && $("#features").getBoundingClientRect().left >= 429');
    if (!(await evaluate('$("#sidebar").classList.contains("open")'))) await click('#sidebar-toggle');
    await wait('$("#sidebar").getBoundingClientRect().left >= -1');
    await click(chatRow + ' .chat-more');
    assert.deepEqual(await labels(chatMenu), chatLabels);
    assert.equal(await withinViewport(chatMenu), true);
    await shot('narrow-chat');
    await escape();
    if (await evaluate('$("#sidebar").classList.contains("open")')) await click('#sidebar-toggle');
    await wait('$("#sidebar").getBoundingClientRect().right <= 1');
    await wait(visible('#mobile-topbar-more'));
    await click('#mobile-topbar-more');
    assert.ok(!(await labels('#mobile-topbar-menu')).includes('对话设置'));
    await shot('narrow-overflow');
    await escape();
    await viewport(1440, 900);
    await evaluate('StarportTheme.set("sea")');
    await wait('innerWidth === 1440');
  });

  await t.test('project tools, instructions and search remain reachable', async () => {
    await click(projectRow + ' [aria-haspopup=menu]');
    await choose(chatMenu, '文件夹与工具');
    await wait(visible(panel));
    assert.deepEqual(await evaluate(`[...$(${js(panel)}).querySelectorAll('.wf-tab')].map(item => item.textContent)`), ['工作文件夹', '项目工具']);
    await click(panel + ' [data-folder-tab=tools]');
    await wait(visible(panel + ' .external-tools-panel'));
    await shot('sea-project-tools');
    await escape();
    await click(projectRow + ' [aria-haspopup=menu]');
    await choose(chatMenu, '项目记忆');
    await click('#project-rules summary');
    await wait('$("#project-rules").open && !$("#project-rules-content").disabled');
    await shot('sea-project-instructions');
    await escape();
    await click('#sidebar-search-btn');
    const query = text => evaluate(`$("#workbench-search-input").value = ${js(text)}; $("#workbench-search-input").dispatchEvent(new Event("input"))`);
    await query('Field notes');
    await wait(visible('.workbench-search-more'));
    await click('.workbench-search-more');
    assert.deepEqual(await labels(searchMenu), ['在侧栏中定位', '重命名', '移动到项目', '导出对话']);
    assert.ok(await evaluate(`(() => {
      const menu = $(${js(searchMenu)}).getBoundingClientRect();
      const trigger = $('.workbench-search-more').getBoundingClientRect();
      return Math.abs(menu.right - trigger.right) <= 1 && Math.abs(menu.top - trigger.bottom - 5) <= 1;
    })()`));
    await shot('sea-search-chat');
    await choose(searchMenu, '在侧栏中定位');
    await wait('!$("#workbench-search-dialog").open && document.activeElement.matches(".chat-link")');
    await click('#sidebar-search-btn');
    await click('[data-category=project]');
    await query('Project atlas');
    await wait(visible('.workbench-search-more'));
    await click('.workbench-search-more');
    assert.deepEqual(await labels(searchMenu), ['在此项目新建对话', '项目记忆', '工作流']);
    await shot('sea-search-project');
    await escape();
    await escape();
  });

  await t.test('message and file actions take precedence while selection, editing and websites stay native', async () => {
    await rightClick(userRow + ' .message-body');
    await wait(visible(messageMenu));
    assert.deepEqual(await labels(messageMenu), ['复制', '分支', '编辑']);
    await shot('sea-message');
    await choose(messageMenu, '复制');
    await wait(`window.copied?.includes("selected phrase")`);
    await wait('localStorage.getItem("starport-message-clipboard") !== null');
    const entry = await evaluate('JSON.parse(localStorage.getItem("starport-message-clipboard"))');
    assert.ok((await evaluate('window.copiedHtml')).includes('data-starport-copy="' + entry.id + '"'));
    const attachmentIds = entry.attachments.map(row => row.id);
    assert.deepEqual(attachmentIds, [folderAttachment.id, imageAttachment.id, fileAttachment.id]);
    await rightClick(userRow + ' .message-body');
    await choose(messageMenu, '编辑');
    await wait(visible(userRow + ' textarea'));
    assert.equal(await allowed(userRow + ' textarea'), true);
    await escape();
    await rightClick(replyRow + ' .message-body p');
    assert.deepEqual(await labels(messageMenu), ['复制', '分支']);
    await escape();

    const target = text => replyRow + ` [data-file-reference=${js(text)}]`;
    const fileLink = target('notes.txt#L1');
    await rightClick(fileLink);
    assert.deepEqual(await labels(fileMenu), ['打开', '打开方式', '在文件夹中显示', '复制路径']);
    await shot('sea-file');
    await choose(fileMenu, '复制路径');
    await wait(`window.copied === ${js(file)}`);
    await rightClick(target('./drafts'));
    await wait(`$(${js(fileMenu)})?.querySelector('button')?.textContent === "打开文件夹"`);
    assert.deepEqual(await labels(fileMenu), ['打开文件夹', '复制路径']);
    await choose(fileMenu, '打开文件夹');
    await wait('$("#toast").hidden');
    assert.deepEqual(opened.at(-1), ['open-folder', folder]);
    await rightClick(target('diagram.png'));
    assert.deepEqual(await labels(fileMenu), ['复制图片', '打开', '打开方式', '在文件夹中显示', '复制路径']);
    await choose(fileMenu, '复制图片');
    await wait('window.copiedImage > 0');
    await rightClick(target('sample.cmd'));
    assert.equal((await labels(fileMenu)).at(-1), '运行文件');
    await escape();
    for (const [index, expected] of [
      [1, ['打开文件夹', '复制路径']],
      [2, ['复制图片', '打开', '打开方式', '在文件夹中显示', '复制路径']],
      [3, ['打开', '打开方式', '在文件夹中显示', '复制路径']]
    ]) {
      await rightClick(userRow + ` .attachment-chip:nth-child(${index}) .attachment-open`);
      assert.deepEqual(await labels(fileMenu), expected);
      await escape();
    }
    assert.equal(await allowed(replyRow + ' a[target=_blank]'), true);
    assert.equal(await allowed('#prompt'), true);
    await evaluate(`getSelection().removeAllRanges();
      const selected = document.createRange();
      selected.selectNodeContents($(${js(userRow + ' .message-body')}));
      getSelection().addRange(selected);`);
    assert.equal(await allowed(userRow + ' .message-body'), true);
    await evaluate('getSelection().removeAllRanges()');
    for (const selector of ['#sidebar', '.topbar', '#messages', '#features', '#add-context']) {
      assert.equal(await allowed(selector), false, selector);
    }
    await click('#sidebar-search-btn');
    assert.equal(await allowed('#workbench-search-dialog'), false);
    assert.equal(await allowed('#workbench-search-input'), true);
    await escape();
  });

  await t.test('a running conversation keeps folder inspection and locks mutations live', async () => {
    await click(chatRow + ' .chat-more');
    await choose(chatMenu, '工作文件夹');
    await wait(visible(panel + ' .wf-add'));
    const unlocked = `[...$(${js(panel)}).querySelectorAll('[data-folder-mutation]')].every(button => !button.disabled)`;
    assert.equal(await evaluate(unlocked), true);
    await evaluate(`api('/chats/' + state.chat.id + '/messages', 'POST', { text: 'Hold the fixture run', disableContextTools: true })`);
    await wait('!!state.run');
    await wait(`[...$(${js(panel)}).querySelectorAll('[data-folder-mutation]')].every(button => button.disabled)`);
    await shot('sea-running-folders');
    await click(panel + ' .wf-open');
    await click(panel + ' .wf-open[title="复制路径"]');
    await wait(`window.copied === ${js(workspace)}`);
    assert.deepEqual(opened.at(-1), ['open-folder', workspace]);
    await escape();
    await click(chatRow + ' .chat-more');
    assert.deepEqual(await evaluate(`[...$(${js(chatMenu)}).querySelectorAll('button:disabled')].map(button => button.textContent)`),
      ['重命名', '删除对话']);
    await choose(chatMenu, '工作文件夹');
    await wait(visible(panel + ' .wf-busy'));
    release();
    await wait('!state.run');
    await wait(unlocked);
    await choose(panel, '加入项目默认文件夹');
    await wait(`state.projects.find(item => item.id === ${js(project.id)}).workspaces.includes(${js(workspace)})`);
    assert.equal(await evaluate(`state.projects.find(item => item.id === ${js(project.id)}).workspace`), defaults);
    await escape();
  });

  await t.test('composer capabilities and desktop toolbar overflow follow the layout', async () => {
    await evaluate('applyLanguage("en")');
    await wait('document.documentElement.lang === "en" && $("#desktop-topbar-more").hidden');
    assert.equal(await evaluate('!$("#chat-settings") && $("#chat-title").tagName === "SPAN"'), true);
    await click('#add-context');
    assert.deepEqual((await labels(addMenu)).slice(0, 3), ['Add files or images', 'Add folder', 'Draw']);
    assert.equal(await evaluate('!!$("#add-goal") && !!$("#add-plan") && !$("#add-menu small")'), true);
    await shot('sea-composer-en');
    await escape();
    await evaluate(`StarportComposer.registerMenuItem({ id: 'fixture-plugin', label: 'Fixture plugin…', description: 'Plugin details', onClick() {} });
      openChat(${js(plainChat.id)});`);
    await wait(`state.chat?.id === ${js(plainChat.id)} && currentId() === 'ollama'`);
    await click('#add-context');
    assert.equal((await labels(addMenu)).at(-1), 'Fixture plugin');
    assert.equal(await evaluate('!!$("#add-fixture-plugin").title'), true);
    assert.equal(await evaluate('!$("#add-goal") && !$("#add-plan")'), true);
    await escape();
    await evaluate(`openChat(${js(chat.id)})`);
    await wait(`state.chat?.id === ${js(chat.id)}`);
    await evaluate(`for (let i = 0; i < 24; i++) {
      $('[data-plugin-slot="chat-toolbar"]').append(el('button', { class: 'icon-button', title: 'Fixture tool ' + i }));
    }`);
    await wait(visible('#desktop-topbar-more'));
    await click('#desktop-topbar-more');
    assert.ok((await labels('#desktop-topbar-menu')).some(label => label.startsWith('Fixture tool')));
    assert.equal(await withinViewport('#desktop-topbar-menu'), true);
    await shot('sea-desktop-overflow');
    await escape();
    await evaluate(`document.querySelectorAll('[title^="Fixture tool "]').forEach(button => button.remove())`);
    await wait('$("#desktop-topbar-more").hidden');
  });
});
