import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { edge, startEdge } from './edge-session.mjs';
import { listen } from './fixtures/windows-zoom.mjs';

const markup = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const tip = markup('#welcome-taskbar');
const pin = markup('#welcome-taskbar-pin');
const manual = markup('#welcome-taskbar-manual');

test('Windows welcome taskbar tip requires a trusted click, hides when pinned, and remembers dismissal', {
  skip: !existsSync(edge), timeout: 60000
}, async t => {
  const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
  const [html, chrome, tokens, style, cover, i18n] = await Promise.all([
    'public/index.html', 'scripts/windows/chrome.js', 'public/tokens.css',
    'public/style.css', 'public/cover.css', 'public/i18n.js'
  ].map(read));
  const welcome = html.match(/<section id="welcome"[\s\S]*?<\/section>/)[0];
  const server = createServer((req, res) => {
    if (req.url === '/i18n.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(i18n);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      '<!doctype html><html lang="en" data-theme="sea"><meta charset="utf-8"><title>Welcome</title>' +
      '<script defer src="/i18n.js"></script><style>' + tokens + style + cover + '</style>' +
      '<body><main class="app-shell"><header class="topbar"></header>' + welcome + '</main></body></html>'
    );
  });
  const origin = 'http://127.0.0.1:' + await listen(server);
  const dir = await mkdtemp(join(tmpdir(), 'starport-taskbar-welcome-'));
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await new Promise(resolve => server.close(resolve));
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  browser = await startEdge(join(dir, 'profile'));
  const { call, evaluate, wait, click, viewport } = browser;
  await viewport(900, 700);
  await call('Page.navigate', { url: origin });
  await wait(tip + '?.hidden');

  let scriptId;
  async function simulate(status, taskbarToken = 'test-capability', path = '/') {
    if (scriptId) await call('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
    const config = { origins: [origin], managed: true, title: 'Welcome', taskbarOrigin: origin, taskbarToken };
    const { identifier } = await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.taskbarMessages = [];
      const webview = chrome.webview = new EventTarget();
      webview.postMessage = message => {
        if (!message.action.startsWith('taskbar')) return;
        taskbarMessages.push(message);
        if (message.action === 'taskbarStatus') queueMicrotask(() => mockTaskbarReply(${JSON.stringify(status)}));
      };
      window.mockTaskbarReply = status => {
        const { channel, id } = taskbarMessages.at(-1);
        webview.dispatchEvent(new MessageEvent('message', { data: { channel, id, result: { status } } }));
      };
      ${chrome.replace('/* STARPORT_CONFIG */ null', JSON.stringify(config))}
    ` });
    scriptId = identifier;
    await call('Page.navigate', { url: origin + path });
    await wait(`!!window.__STARPORT_DESKTOP__ && !!${tip}`);
  }

  await simulate('ready', null);
  assert.equal(await evaluate(tip + '.hidden && !taskbarMessages.length'), true);
  await simulate('ready', 'test-capability', '/world/');
  assert.equal(await evaluate(tip + '.hidden && !taskbarMessages.length'), true);
  await simulate('pinned');
  await wait('taskbarMessages.length === 1');
  assert.equal(await evaluate(tip + '.hidden'), true);

  await simulate('ready');
  await wait('!' + pin + '.hidden');
  await click('#welcome-taskbar-pin');
  assert.deepEqual(await evaluate('taskbarMessages.map(message => message.action)'), ['taskbarStatus']);
  const point = await evaluate(`(() => {
    const { x, y, width, height } = ${pin}.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  }
  await wait('taskbarMessages.length === 2');
  assert.deepEqual(await evaluate('taskbarMessages.map(({ action, token }) => [action, token])'),
    [['taskbarStatus', 'test-capability'], ['taskbarPin', 'test-capability']]);
  assert.equal(await evaluate(pin + '.getAttribute("aria-disabled")'), 'true');
  await evaluate('mockTaskbarReply("pinned")');
  await wait(tip + '.hidden');

  await simulate('manual');
  await wait('!' + manual + '.hidden');
  assert.equal(await evaluate(pin + '.hidden'), true);
  await viewport(390, 760);
  for (const theme of ['sea', 'port', 'deep-space', 'light']) {
    await evaluate('document.documentElement.dataset.theme = ' + JSON.stringify(theme));
    assert.equal(await evaluate(`${manual}.checkVisibility() && document.documentElement.scrollWidth <= innerWidth`), true);
  }
  await evaluate('document.querySelector(".app-shell").classList.add("theme-cover-open")');
  assert.equal(await evaluate(tip + '.checkVisibility()'), false);
  await evaluate('document.querySelector(".app-shell").classList.remove("theme-cover-open")');
  await click('#welcome-taskbar-dismiss');
  assert.equal(await evaluate(tip + '.hidden'), true);
  await call('Page.reload');
  await wait(`!!window.__STARPORT_DESKTOP__ && !!${tip}`);
  assert.equal(await evaluate(tip + '.hidden && !taskbarMessages.length'), true);
});
