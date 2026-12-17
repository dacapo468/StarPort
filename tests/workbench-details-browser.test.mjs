import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { edge, startEdge, until } from './edge-session.mjs';
import { FileActions } from '../src/files.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';

const quote = JSON.stringify;
const themes = ['sea', 'port', 'deep-space', 'light'];

test('global memory shortcut, conversation avatars and links in isolated Edge', { skip: !existsSync(edge) }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-workbench-details-'));
  const shots = process.env.STARPORT_STEP4_SCREENSHOTS;
  const file = join(dir, 'notes.md');
  const launches = [];
  const registry = {
    list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
    resolve: () => ({ command: process.execPath }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [] })
  };
  const hub = createHub({ port: 0, dataDir: join(dir, 'data'), registry,
    fileActions: new FileActions({ launch: async (action, path) => { launches.push({ action, path }); } })
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  });
  if (shots) await mkdir(shots, { recursive: true });
  await writeFile(file, 'Fixture for opening a local file from a message.');
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  t.diagnostic('Isolated workbench port ' + port);
  const origin = 'http://127.0.0.1:' + port;
  const webUrl = origin + '/health';
  const { store, workflows } = hub;
  const project = store.workbench.create({ name: '消息排版', workspace: dir });
  const chat = title => store.newChat({ project_id: project.id, project_bound: 1, world_visible: 0,
    workspace: dir, provider: 'codex', title });
  const destination = chat('排版记录');
  const note = store.message(destination.id, 'assistant', 'codex', '跨对话链接定位到这条消息。');
  const source = chat('消息格式验收');
  const people = [
    { name: 'ChatGPT', avatarImage: 'chatgpt.png' },
    { name: 'Claude', avatarImage: 'claude.png' }
  ].map((person, index) => workflows.createCompanion({model:'fixture-model', ...person, provider: 'codex', avatar: '✦' }, { id: 'layout_' + index }));
  store.message(source.id, 'user', 'codex', '请核对这段对话的头像、行高和链接。');
  store.message(source.id, 'user', 'codex', '长消息也要保持头像在气泡顶部。'.repeat(10));
  const reply = store.message(source.id, 'assistant', 'codex', [
    '三类引用都可以直接点击。',
    '',
    '- [普通网页](' + webUrl + ')',
    '- [本地文件](./notes.md)',
    '- [跨对话记录](#starport-chat=' + destination.id + '&message=' + note.id + ')'
  ].join('\n'), 'complete', { replyAuthor: people[0] });
  const addRun = (id, kind, trigger, title) => store.message(source.id, 'assistant', null, '', 'complete', {
    workflowRun: { id, kind, trigger, title, collabName: kind === 'collab' ? '艾尔文和里维' : undefined,
      status: 'done', started: new Date().toISOString(), steps: people.map(person => ({
        key: person.id, companionId: person.id, companionName: person.name, status: 'done',
        output: person.name + '已核对消息区头像与正文。'
      }))
    }
  });
  const dispatch = addRun('layout_dispatch', 'adhoc', 'dispatch', '多人点名');
  const collab = addRun('layout_collab', 'collab', 'collab', '协作「艾尔文和里维」');
  const row = message => '[data-message-id="' + message.id + '"]';

  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, wait, viewport, escape, screenshot } = browser;
  const setTheme = theme => evaluate('StarportTheme.set(' + quote(theme) + ')');
  const capture = name => shots && screenshot(join(shots, name + '.png'));
  const move = (x,y) => call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const key = async (name, code) => {
    for (const type of ['rawKeyDown', 'keyUp']) await call('Input.dispatchKeyEvent', {
      type, key: name, code: name, windowsVirtualKeyCode: code
    });
  };

  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await viewport(1440, 1020);
  await call('Page.navigate', { url: origin });
  await wait('globalThis.StarportWorkflows?.status === "ready" && state.chats.length > 0');
  await evaluate('applyLanguage("zh");openChat(' + quote(source.id) + ')');
  await wait('!!document.querySelector(' + quote(row(reply) + ' .message-body a') + ')');

  await click('#composer-provider');
  const companion = '#room-provider-popover [data-companion-id="' + people[0].id + '"] .gear-person-pick';
  await wait('!!document.querySelector(' + quote(companion) + ')');
  await click(companion);
  await wait('!!$(".composer-provider-avatar")');

  const menu = ['#edit-user-profile', '#global-memory', '#connections'];
  const openMenu = () => click('#sidebar-more-trigger');
  const checkMenu = async () => {
    const rows = await evaluate('[' + menu.map(selector => quote(selector)) + '].map(selector => {' +
      'const node = $(selector), icon = node.querySelector("svg"), label = node.querySelector("b");' +
      'const r = node.getBoundingClientRect(), i = icon.getBoundingClientRect(), l = label.getBoundingClientRect();' +
      'return [node.id, node.nextElementSibling?.id, r.left, r.width, r.height, r.top, r.bottom,' +
      'i.left, i.width, l.left, getComputedStyle(label).fontSize, i.top, i.bottom]; })');
    assert.deepEqual(rows.slice(0, 2).map(r => '#' + r[1]), menu.slice(1));
    for (const r of rows) {
      assert.ok(r[2] >= 0 && r[5] >= 0 && r[12] <= r[6] && r[11] >= r[5]);
      assert.deepEqual(r.slice(2, 5).concat(r.slice(7, 11)), rows[0].slice(2, 5).concat(rows[0].slice(7, 11)));
      assert.equal(r[8], 16);
    }
    assert.ok(rows[0][6] <= rows[1][5] && rows[1][6] <= rows[2][5]);
  };
  for (const theme of themes) {
    await setTheme(theme);
    await openMenu();
    await checkMenu();
    if (theme === 'sea') await capture('menu-desktop');
    await key('ArrowDown', 40);
    assert.equal(await evaluate('document.activeElement.id'), 'global-memory');
    await click('#global-memory');
    await wait('$("#settings-dialog").open && !$("#settings-memory").hidden && !!$("#memory-search")');
    assert.equal(await evaluate('$("#sidebar-more-menu").hidden && !$("#memory-dialog").open'), true);
    await escape();
    await wait('!$("#settings-dialog").open');
    assert.equal(await evaluate('document.activeElement.id'), 'sidebar-more-trigger');
  }

  await setTheme('sea');
  await viewport(430, 900);
  if (!(await evaluate('$("#sidebar").classList.contains("open")'))) await click('#sidebar-toggle');
  await wait('$("#sidebar").getBoundingClientRect().left >= -1');
  await openMenu();
  await checkMenu();
  await capture('menu-narrow');
  await evaluate("applyLanguage('en')");
  assert.equal(await evaluate('$("#global-memory").textContent.trim()'), 'Global memory');
  await click('#global-memory');
  await wait('$("#settings-dialog").open && !$("#settings-memory").hidden');
  await escape();
  await evaluate("applyLanguage('zh')");
  await viewport(1440, 1020);

  for (const message of [dispatch, collab]) {
    const details = row(message) + ' .wf-card-head[aria-expanded=false]';
    if (await evaluate('!!document.querySelector(' + quote(details) + ')')) await click(details);
  }
  const replyAvatar = ' .companion-reply-header .room-avatar';
  const avatarSelectors = ['.message-user-avatar', row(reply) + replyAvatar, row(dispatch) + replyAvatar,
    row(collab) + ' .wf-step-avatar', '.composer-provider-avatar'];
  for (const theme of themes) {
    await setTheme(theme);
    const metrics = await evaluate('[' + avatarSelectors.map(quote) + '].map(selector => [...document.querySelectorAll(selector)]' +
      '.map(node => [node.offsetWidth, node.offsetHeight, getComputedStyle(node).borderTopLeftRadius]))');
    assert.deepEqual(metrics.map(group => group.length), [2, 1, 2, 2, 1]);
    for (const [i, group] of metrics.entries()) {
      const size = i === avatarSelectors.length - 1 ? 24 : 28;
      for (const avatar of group) assert.deepEqual(avatar, [size, size, '50%'], theme);
    }
    assert.equal(await evaluate(`[...document.querySelectorAll(
      '.message-user-avatar, #user-profile-avatar, #sidebar-companion-list .room-avatar.has-image, #messages .room-avatar.has-image, .composer-provider-avatar.has-image'
    )].every(node => {
      const s = getComputedStyle(node);
      return s.borderTopWidth === '0px' && s.backgroundColor === 'rgba(0, 0, 0, 0)';
    })`), true, theme);
    assert.equal(await evaluate('[...document.querySelectorAll(".user-message-row")].every(row => ' +
      'Math.abs(row.querySelector("img").getBoundingClientRect().top - row.querySelector(".message-body").getBoundingClientRect().top) < 1)'), true);
  }
  const scroll = selector => evaluate('cancelStickToBottom();document.querySelector(' + quote(selector) + ').scrollIntoView({block:"start",behavior:"instant"})');
  await setTheme('sea');
  await scroll('#messages > .message');
  await capture('avatars-messages-and-composer');
  await scroll(row(dispatch));
  await capture('avatars-dispatch-and-collaboration');

  const linkSelectors = ['a[target=_blank]', '.local-file-link', '.starport-chat-link'].map(s => row(reply) + ' ' + s);
  const names = ['web', 'file', 'citation'];
  const normalColors = new Set();
  const styleOf = selector => evaluate('(() => {const s = getComputedStyle(document.querySelector(' + quote(selector) +
    ')); return [s.color,s.textDecorationLine,s.textDecorationColor,s.outlineStyle,s.outlineWidth,s.outlineColor];})()');
  for (const theme of themes) {
    await setTheme(theme);
    await scroll(row(reply));
    await move(1, 1);
    const normal = await styleOf(linkSelectors[0]);
    const [r, g, b] = normal[0].match(/\d+/g).map(Number);
    assert.ok(theme === 'deep-space' ? r > g && g > b : b > r && b > g, theme + ' ' + normal[0]);
    assert.equal(normal[1], 'underline');
    normalColors.add(normal[0]);
    await capture(theme + '-links');
    let hover;
    for (const [i, selector] of linkSelectors.entries()) {
      assert.deepEqual(await styleOf(selector), normal, theme + ' ' + names[i]);
      const point = await evaluate('(() => { const r = document.querySelector(' + quote(selector) +
        ').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];})()');
      await move(...point);
      await wait('document.querySelector(' + quote(selector) + ').matches(":hover")');
      const style = await styleOf(selector);
      assert.notEqual(style[0], normal[0]);
      assert.equal(style[2], style[0]);
      if (hover) assert.deepEqual(style, hover);
      hover = style;
      await capture(theme + '-hover-' + names[i]);
      await move(1, 1);
      // Switch to keyboard modality before focusing the next link.
      await key('Tab', 9);
      await evaluate('document.querySelector(' + quote(selector) + ').focus({preventScroll:true})');
      const focus = await styleOf(selector);
      assert.deepEqual(focus, [hover[0], 'underline', hover[0], 'solid', '2px', normal[0]]);
      await evaluate('document.activeElement.blur()');
    }
  }
  assert.equal(normalColors.size, themes.length);

  await click(linkSelectors[0]);
  const target = await until(async () => (await call('Target.getTargets')).targetInfos.find(page => page.url === webUrl),
    'Web link opens the destination in another tab');
  assert.equal(await evaluate('location.origin'), origin);
  await call('Target.closeTarget', { targetId: target.targetId });
  await click(linkSelectors[1]);
  await until(() => launches.length, 'File link reaches the file-opening service');
  assert.deepEqual(launches, [{ action: 'open', path: file }]);
  await click(linkSelectors[2]);
  await wait('state.chat.id === ' + quote(destination.id) + ' && document.querySelector(' +
    quote(row(note) + '.history-highlight') + ')');
  assert.deepEqual(browser.errors, []);
});
