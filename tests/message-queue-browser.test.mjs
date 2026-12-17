import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=';

const edgeOptions = { skip: !existsSync(edge), timeout: 60000 };

async function queueFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-queue-editor-'));
  const stop = Promise.withResolvers();
  let browser, stream;
  const runtime = { inputReady: true, sample: 0, label: 'opus-cc' };
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    seedBuiltinWorkbenchCompanions: false,
    registry: {
      list: async () => [{ ...PROVIDERS.claude, installed: true }],
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async () => ({ source: 'cli', models: [{ id: 'opus-cc', label: runtime.label }], stale: runtime.sample % 2 === 1 }),
      record() {}
    },
    implementations: { claude: async ({ emit, setControl }) => {
      setControl({ inputMode: 'steer', steer: async () => ({ delivery: 'accepted' }),
        canSend: () => runtime.inputReady, stop: stop.resolve });
      stream = text => emit({ type: 'replace', text });
      stream('隔离模拟任务正在流式输出');
      await stop.promise;
    } }
  });
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      stop.resolve();
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const project = hub.store.workbench.create({ name: '等待队列验证', workspace: dir });
  const chat = hub.store.newChat({options:{claude:{model:'fixture-model'}}, title: '等待队列验证', workspace: dir, provider: 'claude',
    project_id: project.id, project_bound: true, world_visible: false });
  await hub.runner.start(chat.id, '开始测试');
  const images = await Promise.all(['图一.png', '图二.png'].map(name => hub.attachments.upload({ name, data: png })));
  hub.store.queue.add(chat.id, { clientId: 'editor', provider: 'claude', options: { model: 'opus-cc' },
    text: Array.from({ length: 20 }, (_, i) => '第 ' + (i + 1) + ' 行。流式输出期间，排队消息的文字和附图应保持原位。').join('\n'),
    attachments: images });
  const second = hub.store.queue.add(chat.id, { clientId: 'second', text: '下一条排队消息' });
  browser = await startEdge(join(dir, 'edge'));
  const { evaluate, wait, call } = browser;
  await browser.viewport(1088, 860);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('document.readyState === "complete" && state.providers.length');
  await evaluate("i18n.setLanguage('zh')");
  await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
  await wait('state.run?.inputReady && state.queue.length === 2');
  await evaluate(`window.queueAction = (item, name) =>
    [...document.querySelectorAll('.queue-item')][item] &&
    [...document.querySelectorAll('.queue-item')[item].querySelectorAll('.queue-action')].find(b => b.textContent === name);
    queueAction(0, '修改').click();`);
  await wait(`document.querySelectorAll('.queue-item:first-child img').length === 2 &&
    [...document.querySelectorAll('.queue-item:first-child img')].every(img => img.naturalWidth > 0) &&
    document.querySelector('.queue-target-select[aria-label="模型"]')?.selectedOptions[0]?.textContent === 'opus-cc'`);
  return { hub, chat, second, browser, stream, runtime, finish: stop.resolve };
}

test('Edge keeps the queue editor still while a reply streams and the model catalog refreshes', edgeOptions, async t => {
  const { browser, stream, runtime, second } = await queueFixture(t);
  const { evaluate, wait, screenshot } = browser;
  const output = process.env.STARPORT_QUEUE_SCREENSHOTS;
  await evaluate(`(() => {
    const root = document.querySelector('#message-queue');
    const editor = root.querySelector('textarea');
    const list = root.querySelector('.queue-items');
    const images = [...root.querySelectorAll('img')];
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(10, 19, 'backward');
    editor.scrollTop = 100;
    list.scrollTop = 22;
    let replacements = 0, catalogEvents = 0, updates = 0;
    const replacement = root.replaceChildren;
    root.replaceChildren = function (...children) { replacements++; return replacement.apply(this, children); };
    document.addEventListener('starport-model-catalog', event => {
      if (event.detail.provider === 'claude') catalogEvents++;
    });
    const queueRender = StarportQueue.render;
    const inputs = [];
    StarportQueue.render = (element, options) => {
      const { run } = options.state;
      updates++;
      inputs.push({ ready: run?.inputReady, steerable: run?.steerableQueueIds });
      return queueRender(element, options);
    };
    window.queueFrame = () => {
      const text = root.querySelector('textarea'), rows = root.querySelector('.queue-items');
      const thumbs = [...root.querySelectorAll('img')];
      return { replacements, catalogEvents, updates, inputs, sameEditor: text === editor,
        sameImages: thumbs.length === images.length && thumbs.every((img, i) => img === images[i]),
        selection: [text.selectionStart, text.selectionEnd, text.selectionDirection],
        focused: document.activeElement === text,
        textScroll: text.scrollTop, listScroll: rows.scrollTop, width: text.clientWidth,
        height: text.offsetHeight, listHeight: rows.offsetHeight,
        imageY: thumbs[0].getBoundingClientRect().y, imageHeight: thumbs[0].offsetHeight };
    };
  })()`);
  if (output) await mkdir(output, { recursive: true });
  const frames = [];
  async function frame(phase) {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    frames.push({ phase, ...await evaluate('queueFrame()') });
  }
  await frame('initial');
  if (output) await screenshot(join(output, 'initial.png'));
  for (let index = 1; index <= 3; index++) {
    stream('稳定流式输出 ' + index);
    await wait(`state.messages.some(m => m.content === '稳定流式输出 ${index}')`);
    await frame('stream ' + index);
  }
  for (let index = 1; index <= 6; index++) {
    const inputReady = runtime.inputReady = !runtime.inputReady;
    stream('引导状态变化 ' + index);
    await wait(`state.run?.inputReady === ${inputReady} && state.messages.some(m => m.content === '引导状态变化 ${index}')`);
    await wait(`!!queueAction(1, '引导') === ${inputReady}`);
    await frame('steer ' + index);
  }
  for (let sample = 1; sample <= 4; sample++) {
    runtime.sample = sample;
    await evaluate(`StarportProviderCatalog.changed({provider:'claude',cwd:state.chat.workspace})`);
    await wait(`StarportModelCatalog.peek('claude')?.stale === ${sample % 2 === 1}`);
    await frame('catalog metadata ' + sample);
  }
  if (output) await screenshot(join(output, 'after-background-updates.png'));
  runtime.label = 'Opus CC';
  await evaluate(`StarportProviderCatalog.changed({provider:'claude',cwd:state.chat.workspace})`);
  await wait(`document.querySelector('.queue-target-select[aria-label="模型"]')?.selectedOptions[0]?.textContent === 'Opus CC'`);
  await frame('catalog label changed');
  if (output) {
    await screenshot(join(output, 'after-model-update.png'));
    await writeFile(join(output, 'frames.json'), JSON.stringify(frames, null, 2));
  }
  const [initial, ...later] = frames;
  assert.ok(initial.textScroll > 0 && initial.listScroll > 0);
  assert.ok(later.at(-1).updates > initial.updates);
  assert.ok(later.at(-1).catalogEvents > initial.catalogEvents);
  for (const { phase, ...snapshot } of later) {
    const rebuild = phase === 'catalog label changed';
    assert.equal(snapshot.replacements, initial.replacements + Number(rebuild), phase);
    for (const field of ['sameImages', 'focused', 'selection', 'textScroll', 'listScroll', 'width', 'height',
      'listHeight', 'imageY', 'imageHeight']) {
      assert.deepEqual(snapshot[field], initial[field], phase + ': ' + field);
    }
    assert.equal(snapshot.sameEditor, !rebuild, phase);
  }
  assert.equal(await evaluate(`state.run.steerableQueueIds.includes(${JSON.stringify(second.id)})`), true);
  assert.ok(await evaluate(`(() => {
    const steer = queueAction(1, '引导'), editor = document.querySelector('.queue-editor');
    const run = state.run;
    state.run = { ...run, id: run.id + '-next' };
    try {
      renderRun();
      return steer !== queueAction(1, '引导') && editor === document.querySelector('.queue-editor');
    } finally {
      state.run = run;
      renderRun();
    }
  })()`), 'a new run gets a new steer button without replacing the editor');
});

for (const gesture of ['mouse', 'Space']) {
  test(`Edge cancels a held ${gesture} action when Steer becomes Send`, edgeOptions, async t => {
    const { browser, chat, second, hub, finish } = await queueFixture(t);
    const { evaluate, wait, call, screenshot } = browser;
    await wait("!!queueAction(1, '引导')");
    const point = await evaluate(`(() => {
      window.pressedButton = queueAction(1, '引导');
      window.originalEditor = document.querySelector('.queue-editor');
      window.originalList = document.querySelector('.queue-items');
      window.queuePosts = [];
      const fetchRequest = window.fetch;
      window.fetch = (url, options) => {
        if (options?.method === 'POST' && /\\/queue\\/[^/]+\\/(send|steer)$/.test(String(url))) queuePosts.push(String(url));
        return fetchRequest(url, options);
      };
      pressedButton.scrollIntoView({ block: 'nearest' });
      pressedButton.focus({ preventScroll: true });
      const rect = pressedButton.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    const mouse = type => call('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
    const space = type => call('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    if (gesture === 'mouse') await mouse('mousePressed');
    else await space('keyDown');
    finish();
    await wait("!state.run && !!queueAction(1, '发送')");
    const during = await evaluate(`({
      buttonReplaced: pressedButton !== queueAction(1, '发送'),
      focusTransferred: document.activeElement === queueAction(1, '发送'),
      editorPreserved: originalEditor === document.querySelector('.queue-editor'),
      listPreserved: originalList === document.querySelector('.queue-items')
    })`);
    if (gesture === 'mouse') await mouse('mouseReleased');
    else {
      await call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, autoRepeat: true });
      await space('keyUp');
    }
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const posts = await evaluate('queuePosts');
    const queueState = hub.store.queue.get(chat.id, second.id)?.state ?? null;
    const output = process.env.STARPORT_QUEUE_SCREENSHOTS;
    if (output) {
      await mkdir(output, { recursive: true });
      await screenshot(join(output, 'release-' + gesture + '.png'));
      await writeFile(join(output, 'release-' + gesture + '.json'), JSON.stringify({ during, posts, queueState }, null, 2));
    }
    assert.deepEqual(posts, [], 'releasing the gesture must not issue a queue action');
    assert.equal(queueState, 'queued');
    assert.deepEqual(during, { buttonReplaced: true, focusTransferred: true, editorPreserved: true, listPreserved: true });
    if (gesture === 'Space') {
      await evaluate("queueAction(1, '发送').focus({ preventScroll: true })");
      await space('keyDown');
      await space('keyUp');
      await wait('queuePosts.length === 1');
    }
  });
}

for (const missedStart of [false, true])
test('Edge commits IME text once when another queue row changes during composition' + (missedStart ? ' without compositionstart' : ''), edgeOptions, async t => {
  const { browser, hub, chat, second } = await queueFixture(t);
  const { evaluate, wait, call, screenshot } = browser;
  await evaluate(`(() => {
    const editor = window.composingEditor = document.querySelector('.queue-editor');
    editor.value = '';
    editor.dispatchEvent(new Event('input'));
    editor.focus();
  })()`);
  if (missedStart) await evaluate("window.addEventListener('compositionstart', e => e.stopImmediatePropagation(), {capture:true, once:true})");
  await call('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  await wait("composingEditor.value === 'nihao'");
  hub.store.queue.change(second, 'queued', { ...second.details, error: '隔离刷新' });
  hub.runner.broadcast('message', hub.runner.packet(chat.id));
  await wait("state.queue[1]?.details?.error === '隔离刷新'");
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const preserved = await evaluate("composingEditor === document.querySelector('.queue-editor')");
  await call('Input.insertText', { text: '你好' });
  await wait("document.querySelector('.queue-error')?.textContent === '隔离刷新'");
  const value = await evaluate("document.querySelector('.queue-editor').value");
  const output = process.env.STARPORT_QUEUE_SCREENSHOTS;
  if (output) {
    await mkdir(output, { recursive: true });
    await screenshot(join(output, 'ime-commit.png'));
    await writeFile(join(output, 'ime-commit.json'), JSON.stringify({ preserved, value }, null, 2));
  }
  assert.equal(value, '你好');
  assert.ok(preserved);
});

test('Edge restores manual model selection and throttles a failing catalog during queue rebuilds', edgeOptions, async t => {
  const { browser } = await queueFixture(t);
  const { evaluate, wait, call } = browser;
  await evaluate(`(() => {
    const model = document.querySelector('.queue-target-select[aria-label="模型"]');
    model.value = '__custom__';
    model.dispatchEvent(new Event('change'));
    window.originalModel = document.querySelector('input[aria-label="模型 ID"]');
    originalModel.focus();
    originalModel.setSelectionRange(4, 4);
  })()`);
  await call('Input.insertText', { text: 'X' });
  const focused = await evaluate(`(() => {
    renderRun();
    const current = document.querySelector('input[aria-label="模型 ID"]');
    return { replaced: current !== originalModel, focused: document.activeElement === current,
      value: current.value, selection: [current.selectionStart, current.selectionEnd] };
  })()`);
  await evaluate(`(() => {
    window.catalogAttempts = 0;
    window.catalogErrors = 0;
    StarportModelCatalog.peek = () => null;
    StarportModelCatalog.fetch = async () => { catalogAttempts++; throw new Error('model catalog unavailable'); };
    const render = StarportQueue.render;
    StarportQueue.render = (root, options) => render(root, { ...options, onError: () => catalogErrors++ });
    let revision = 0;
    window.rebuildQueue = () => {
      state.queue[1] = { ...state.queue[1], updated: 'refresh-' + ++revision };
      renderRun();
    };
    rebuildQueue();
  })()`);
  await wait('catalogErrors === 1');
  for (let index = 0; index < 5; index++) {
    await evaluate('rebuildQueue(); new Promise(resolve => setTimeout(resolve, 0))');
  }
  const catalog = await evaluate('({ attempts: catalogAttempts, errors: catalogErrors })');
  const output = process.env.STARPORT_QUEUE_SCREENSHOTS;
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'model-editor.json'), JSON.stringify({ focused, catalog }, null, 2));
  }
  assert.deepEqual(focused, { replaced: true, focused: true, value: 'opusX-cc', selection: [5, 5] });
  assert.deepEqual(catalog, { attempts: 1, errors: 1 });
});

async function beginQueueComposition(browser) {
  const { evaluate, call, wait } = browser;
  await evaluate(`(() => {
    const editor = window.composingEditor = document.querySelector('.queue-editor');
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
    window.queueRebuilds = 0;
    const root = document.querySelector('#message-queue');
    const replace = root.replaceChildren;
    root.replaceChildren = (...nodes) => { queueRebuilds++; return replace.apply(root, nodes); };
  })()`);
  await call('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
  await wait("composingEditor.value.endsWith('nihao')");
}

async function updateOtherQueueRow({ hub, chat, second, browser }) {
  hub.store.queue.change(second, 'queued', { ...second.details, error: '隔离刷新' });
  hub.runner.broadcast('message', hub.runner.packet(chat.id));
  await browser.wait("state.queue[1]?.details?.error === '隔离刷新'");
  await browser.evaluate('renderRun()');
}

async function queueEvidence(browser, name, data) {
  const output = process.env.STARPORT_QUEUE_SCREENSHOTS;
  if (!output) return;
  await mkdir(output, { recursive: true });
  await writeFile(join(output, name + '.json'), JSON.stringify(data, null, 2));
  await browser.screenshot(join(output, name + '.png'));
}

test('Edge refreshes the queue after blur when compositionend is lost', edgeOptions, async t => {
  const fixture = await queueFixture(t);
  const { browser } = fixture;
  const { evaluate, wait } = browser;
  await beginQueueComposition(browser);
  await evaluate(`document.addEventListener('compositionend', event => {
    if (event.target === composingEditor) {
      window.droppedCompositionEnd = true;
      event.stopImmediatePropagation();
    }
  }, { capture: true, once: true })`);
  await updateOtherQueueRow(fixture);
  await evaluate(`composingEditor.blur(); for (let i = 0; i < 100; i++) renderRun()`);
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const afterBlur = await evaluate(`({ dropped: !!window.droppedCompositionEnd,
    rebuilds: queueRebuilds, refreshed: document.querySelector('.queue-error')?.textContent === '隔离刷新' })`);
  await evaluate("queueAction(0, '取消').click()");
  await wait("state.queue[0]?.state === 'queued'");
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const editing = await evaluate("!!document.querySelector('.queue-editor')");
  await queueEvidence(browser, 'missing-compositionend', { afterBlur, editing });
  assert.deepEqual(afterBlur, { dropped: true, rebuilds: 1, refreshed: true });
  assert.equal(editing, false);
});

for (const [label, method, route] of [['保存', 'PATCH', ''], ['取消', 'POST', '/cancel-edit']]) {
  test(`Edge handles the first ${label} click while the queue editor is composing`, edgeOptions, async t => {
    const fixture = await queueFixture(t);
    const { browser } = fixture;
    const { evaluate, call } = browser;
    const pressed = await evaluate(`(() => {
      const button = window.editButton = queueAction(0, ${JSON.stringify(label)});
      button.scrollIntoView({ block: 'nearest' });
      const rect = button.getBoundingClientRect();
      window.editRequests = [];
      const send = window.fetch;
      const row = state.queue[0];
      const endpoint = '/api/chats/' + row.chat_id + '/queue/' + row.id + ${JSON.stringify(route)};
      window.fetch = (url, options) => {
        if (options?.method === ${JSON.stringify(method)} && String(url).endsWith(endpoint)) editRequests.push(endpoint);
        return send(url, options);
      };
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await beginQueueComposition(browser);
    await updateOtherQueueRow(fixture);
    const mouse = type => call('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...pressed });
    await mouse('mousePressed');
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const held = await evaluate(`({ buttonPreserved: editButton.isConnected, rebuilds: queueRebuilds,
      editorBlurred: document.activeElement !== composingEditor })`);
    await mouse('mouseReleased');
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const requests = await evaluate('editRequests.length');
    if (requests) await browser.wait("state.queue[0]?.state === 'queued' && !document.querySelector('.queue-editor')");
    const rowState = await evaluate('state.queue[0].state');
    await queueEvidence(browser, method === 'PATCH' ? 'first-save' : 'first-cancel', { held, requests, rowState });
    assert.deepEqual(held, { buttonPreserved: true, rebuilds: 0, editorBlurred: true });
    assert.equal(requests, 1);
    assert.equal(rowState, 'queued');
  });
}

test('Edge keeps the held Space gesture from starting an edit when Steer disappears', edgeOptions, async t => {
  const { browser, runtime, stream, hub, chat, second } = await queueFixture(t);
  const { evaluate, call, wait } = browser;
  await wait("!!queueAction(1, '引导')");
  await evaluate("queueAction(1, '引导').focus()");
  const space = (type, autoRepeat = false) => call('Input.dispatchKeyEvent',
    { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, autoRepeat });
  await space('keyDown');
  runtime.inputReady = false;
  stream('引导暂不可用');
  await wait("!state.run?.inputReady && !queueAction(1, '引导')");
  const fallback = await evaluate(`({
    container: document.activeElement === document.querySelectorAll('.queue-actions')[1],
    onEditButton: document.activeElement === queueAction(1, '修改')
  })`);
  // Move focus while Space is still held, as a keyboard user can do with Tab.
  await evaluate(`queueAction(1, '修改').focus();
    document.addEventListener('keyup', event => { window.blockedSpaceRelease = event.defaultPrevented; }, { once: true });`);
  await space('keyDown', true);
  await space('keyUp');
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const afterRelease = hub.store.queue.get(chat.id, second.id)?.state;
  const blockedRelease = await evaluate('blockedSpaceRelease');
  await queueEvidence(browser, 'held-space-edit', { fallback, blockedRelease, afterRelease });
  assert.equal(blockedRelease, true);
  assert.equal(afterRelease, 'queued');
  assert.deepEqual(fallback, { container: true, onEditButton: false });
  await space('keyDown');
  await space('keyUp');
  await wait("state.queue[1]?.state === 'editing'");
});

test('Edge flushes a deferred queue refresh after release inside an adjacent iframe', edgeOptions, async t => {
  const fixture = await queueFixture(t);
  const { browser, hub, chat } = fixture;
  const { evaluate, wait, call } = browser;
  const editing = hub.store.queue.list(chat.id)[0];
  const points = await evaluate(`(() => {
    const iframe = document.createElement('iframe');
    iframe.id = 'queue-adjacent-frame';
    iframe.style.cssText = 'position:fixed;top:120px;right:10px;width:150px;height:120px;z-index:9999';
    iframe.srcdoc = '<title>相邻面板</title><p>隔离测试 iframe</p>';
    iframe.onload = () => {
      iframe.contentDocument.addEventListener('pointerup', () => window.frameReleases++);
      window.frameReady = true;
    };
    window.frameReleases = 0;
    window.pageReleases = 0;
    window.saveRequests = 0;
    const send = window.fetch, row = state.queue[0];
    const endpoint = '/api/chats/' + row.chat_id + '/queue/' + row.id;
    window.fetch = (url, options) => {
      if (options?.method === 'PATCH' && String(url).endsWith(endpoint)) saveRequests++;
      return send(url, options);
    };
    document.addEventListener('pointerup', () => pageReleases++, true);
    document.body.append(iframe);
    const button = queueAction(0, '保存');
    button.scrollIntoView({ block: 'nearest' });
    const center = node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    };
    return { button: center(button), frame: center(iframe) };
  })()`);
  await wait('!!window.frameReady');
  await beginQueueComposition(browser);
  await updateOtherQueueRow(fixture);
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...points.button });
  const held = await evaluate('({ editorBlurred: document.activeElement !== composingEditor, rebuilds: queueRebuilds })');
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', buttons: 1, ...points.frame });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...points.frame });
  await wait('frameReleases === 1');
  // Remain in the iframe: the parent receives no pointerup or later pointermove.
  const afterRelease = await evaluate(`new Promise(resolve => setTimeout(() => resolve({
    frameReleases, pageReleases, saveRequests, rebuilds: queueRebuilds,
    refreshed: document.querySelector('.queue-error')?.textContent === '隔离刷新'
  }), 2200))`);
  const row = hub.store.queue.get(chat.id, editing.id);
  const unchanged = row.state === 'editing' && row.revision === editing.revision && row.content === editing.content;
  await queueEvidence(browser, 'iframe-release', { held, afterRelease, unchanged });
  assert.deepEqual(held, { editorBlurred: true, rebuilds: 0 });
  assert.deepEqual(afterRelease, { frameReleases: 1, pageReleases: 0, saveRequests: 0, rebuilds: 1, refreshed: true });
  assert.ok(unchanged, 'dragging into the iframe did not save the draft');
});
