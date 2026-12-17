import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LivePatch } from '../src/live-patch.mjs';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Edge keeps code copy controls stable while a reply streams', { skip: !existsSync(edge), timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-stream-code-copy-'));
  const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, registry: {
    list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
    resolve: () => ({ command: process.execPath }), probe: async () => ({ loggedIn: true }), record() {}
  } });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  });

  const { store, workflows } = hub;
  const project = store.workbench.create({ name: 'Streaming code', workspace: dir });
  const chat = store.newChat({ project_id: project.id, project_bound: 1, world_visible: 0,
    provider: 'codex', workspace: dir, title: 'Streaming code' });
  store.message(chat.id, 'user', 'codex', 'Show two code blocks.');
  const reply = store.message(chat.id, 'assistant', 'codex', '```text\nclosed <tag>&\n```\n\n> ~~~text\n> growing',
    'running', { liveRevision: 1 });
  const stream = new LivePatch(reply);
  stream.sent();
  browser = await startEdge(join(dir, 'edge'));
  const { call, evaluate, wait, viewport, errors } = browser;
  await viewport(1280, 940);
  const origin = 'http://127.0.0.1:' + await hub.listen();
  await call('Page.navigate', { url: origin });
  await wait('document.readyState === "complete" && state.chats.some(chat => chat.id === ' + JSON.stringify(chat.id) + ')');
  await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
  await wait('document.querySelectorAll("#messages .native-final-answer .code-copy").length === 2');
  assert.equal(await evaluate(`
    ['/activity.js', '/code-copy.js'].every(path =>
      [...document.scripts].some(script => {
        const url = new URL(script.src || location.href);
        return url.pathname === path && /^[a-f0-9]{16}$/.test(url.searchParams.get('v'));
      }))
  `), true);
  await evaluate(`
    window.codeBoxes = () => [...document.querySelectorAll('#messages .native-final-answer .code-box')];
    window.codeButtons = () => codeBoxes().map(box => box.querySelector('.code-copy'));
    window.originalBoxes = codeBoxes();
    window.originalButtons = codeButtons();
    window.copyOpacity = index => getComputedStyle(codeButtons()[index]).opacity;
    window.clipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => clipboardWrites.push(text) } });
  `);
  const publish = async (chunk, status = 'running') => {
    reply.content += chunk;
    reply.status = status;
    reply.details.liveRevision++;
    store.saveMessage(reply);
    const payload = status === 'running' ? { patch: stream.next() } : { message: reply };
    workflows.broadcastRaw('message', { chatId: chat.id, chat: store.chat(chat.id), ...payload });
    await wait(`state.messages.some(row => row.id === ${JSON.stringify(reply.id)} && row.details.liveRevision === ${reply.details.liveRevision})`);
  };
  const move = (x, y) => call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const clickCopy = async index => {
    const { x, y } = await evaluate(`(() => {
      const bounds = codeButtons()[${index}].getBoundingClientRect();
      return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    })()`);
    await move(x, y);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  };
  const hoverBox = async index => {
    const { x, y } = await evaluate(`(() => {
      const box = codeBoxes()[${index}];
      box.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const bounds = box.getBoundingClientRect();
      return { x: bounds.left + 20, y: bounds.top + 15 };
    })()`);
    await move(x, y);
    await wait(`copyOpacity(${index}) === '1' && codeBoxes()[${index}].matches(':hover')`);
  };
  const stable = async index => {
    assert.equal(await evaluate('codeBoxes().every((box, index) => box === originalBoxes[index]) && ' +
      'codeButtons().every((button, index) => button === originalButtons[index])'), true, 'The stream replaced a code box or button');
    assert.equal(await evaluate(`copyOpacity(${index})`), '1');
  };
  const key = async (key, windowsVirtualKeyCode) => {
    await call('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code: key, windowsVirtualKeyCode, text: key === 'Enter' ? '\r' : ''
    });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode });
  };

  await hoverBox(1);
  for (const chunk of [' <now>', '\n>   two', ' & three', '\n> four']) {
    await publish(chunk);
    await stable(1);
  }
  assert.equal(await evaluate('codeBoxes()[1].classList.contains("single-line")'), false);
  await clickCopy(1);
  await wait("originalButtons[1].dataset.state === 'done'");
  for (const chunk of ['\n> last', '\n> ~~~', '\n\nProse after the closed blocks.']) {
    await publish(chunk);
    await stable(1);
  }
  await hoverBox(0);
  for (const chunk of [' More prose.', '\n\nA second paragraph.']) {
    await publish(chunk);
    await stable(0);
  }
  await move(2, 2);
  await evaluate('document.activeElement.blur()');
  await wait("copyOpacity(0) === '0' && copyOpacity(1) === '0'");

  await evaluate('codeButtons()[0].focus()');
  await key('Tab', 9);
  await wait("document.activeElement === codeButtons()[1] && copyOpacity(1) === '1'");
  await publish(' Continuation.');
  await stable(1);
  assert.equal(await evaluate('document.activeElement === originalButtons[1] && originalButtons[1].matches(":focus-visible")'), true);
  await key('Enter', 13);
  await wait("originalButtons[1].dataset.state === 'done'");
  await publish(' Still streaming.');
  assert.equal(await evaluate('originalButtons[1].dataset.state'), 'done');
  assert.deepEqual(await evaluate('clipboardWrites'), [
    'growing <now>\n  two & three\nfour',
    'growing <now>\n  two & three\nfour\nlast'
  ]);

  await publish('\n\n- Example\n  ~~~text\n  nested code');
  await wait('codeBoxes().length === 3');
  await evaluate('originalBoxes.push(codeBoxes()[2]); originalButtons.push(codeButtons()[2])');
  await hoverBox(2);
  await publish('\n  ~~~\n\n  Continued in the same list item.');
  await stable(2);
  assert.equal(await evaluate('codeBoxes()[2].nextElementSibling?.textContent'), 'Continued in the same list item.');
  await wait("originalButtons[1].dataset.state === 'idle'");

  await publish('', 'complete');
  await wait('codeButtons().length === 3 && !document.querySelector("#messages .native-workflow[data-status=running]")');
  await call('Emulation.setTouchEmulationEnabled', { enabled: true });
  await wait("matchMedia('(hover: none)').matches && copyOpacity(0) === '1' && copyOpacity(1) === '1'");
  await evaluate('codeButtons()[0].click()');
  await wait('clipboardWrites.length === 3');
  assert.equal(await evaluate('clipboardWrites[2]'), 'closed <tag>&');
  await evaluate(`
    window.finishCopy = null;
    navigator.clipboard.writeText = () => new Promise(resolve => finishCopy = resolve);
    codeButtons()[0].focus();
    codeButtons()[0].click();
    document.querySelector('#prompt').focus();
  `);
  await wait('!!finishCopy');
  await call('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await evaluate("finishCopy(); true");
  await call('Input.insertText', { text: '你' });
  assert.equal(await evaluate("document.activeElement === document.querySelector('#prompt') && document.activeElement.value.endsWith('你')"), true);
  assert.deepEqual(errors, []);
});
