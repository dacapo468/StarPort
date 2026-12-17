import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, listen, waitFor } from './windows-zoom.mjs';

const caption = 'document.querySelector("starport-window-caption")';
const shadow = caption + '.shadowRoot';
const area = shadow + '.querySelector(".drag")';
const size = shadow + '.querySelector(".size")';
const topbar = 'document.querySelector(".topbar")';
const toolbar = 'document.querySelector("#bar")';

function fixtureMarkup(path) {
  const fused = path === '/';
  const tools = '<header id="bar" data-starport-window-bar><button>Tool</button>' +
    '<label><input type="checkbox">Visible</label><span>Editor title</span></header>';
  return '<!doctype html><title>Caption gestures</title>' +
    '<style>body{margin:0}.topbar{height:44px}#bar{height:46px}label{display:inline-block;padding:0 16px}' +
    'iframe{display:block;border:0;width:400px;height:150px}</style>' +
    (fused ? '<main class="app-shell"><header class="topbar"><button>Action</button>' +
      '<span>Project title</span></header><textarea id="prompt"></textarea><iframe src="/embedded"></iframe>' + tools + '</main>'
      : path === '/world/' ? '<main>Planet</main>' : tools);
}

async function watchBridge(page) {
  await page.js(`(() => {
    const bridge = chrome.webview;
    const post = bridge.postMessage.bind(bridge);
    window.captionActions = [];
    window.captionMoves = 0;
    window.addEventListener('pointermove', () => captionMoves++, true);
    bridge.postMessage = message => {
      if (['toggleMaximize', 'startDrag'].includes(message.action)) window.captionActions.push(message.action);
      post(message);
    };
  })()`);
}

function gestures(page) {
  const maximized = `${size}.dataset.restored === 'true'`;
  const isMaximized = () => page.js(maximized);
  const view = () => page.js(`(() => {
    const max = ${maximized};
    const { innerWidth: width, innerHeight: height } = window;
    // screen is reported in DIPs, while the page uses zoomed CSS pixels.
    const scale = window.outerWidth / innerWidth;
    const availWidth = screen.availWidth / scale, availHeight = screen.availHeight / scale;
    // The first maximized resize can still include the native frame margins.
    if (max && (width > availWidth || height > availHeight ||
        Math.abs(width - availWidth) > 2 || Math.abs(height - availHeight) > 2)) return null;
    return { max, width, height };
  })()`);
  const actions = () => page.js('window.captionActions.splice(0)');
  const point = (locator, position = [0.45, 0.5]) => page.js(`(() => {
    const r = (${locator}).getBoundingClientRect();
    return {x: r.left + r.width * ${position[0]}, y: r.top + r.height * ${position[1]}};
  })()`);
  const mouse = (type, p, fields) => page.send('Input.dispatchMouseEvent', { type, ...p, ...fields });
  async function move(point) {
    const before = await page.js('captionMoves');
    await mouse('mouseMoved', point, { buttons: 1 });
    await waitFor(() => page.js('captionMoves > ' + before), 'caption pointer move delivered');
  }
  async function clicks(p, from, to) {
    for (let clickCount = from; clickCount <= to; clickCount++) {
      await mouse('mousePressed', p, { button: 'left', buttons: 1, clickCount });
      await mouse('mouseReleased', p, { button: 'left', buttons: 0, clickCount });
    }
  }
  const double = async locator => clicks(await point(locator), 1, 2);
  async function expectView(expected) {
    await waitFor(async () => {
      const actual = await view();
      return actual?.max === expected.max && actual.width === expected.width && actual.height === expected.height;
    }, 'window geometry ' + JSON.stringify(expected));
  }
  async function expectActions(...expected) {
    assert.deepEqual(await actions(), expected);
  }
  return { view, isMaximized, point, mouse, move, clicks, double, expectView, expectActions };
}

function windowKeys(page) {
  return page.js(`Array.from(${shadow}.querySelectorAll('button'), button => {
    const key = button.firstElementChild, style = getComputedStyle(key);
    return { name: button.className, title: button.title, label: button.ariaLabel,
      hitbox: [button.offsetWidth, button.offsetHeight], circle: [style.width, style.height],
      background: style.backgroundColor, color: style.color, glyphs: key.innerHTML };
  })`);
}

export async function verifyWindowsCaption(t, exe) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-webview-caption-'));
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end(fixtureMarkup(new URL(req.url, 'http://127.0.0.1').pathname));
  });
  let app, exit, page;
  const popups = [];
  try {
    const origin = 'http://127.0.0.1:' + await listen(server);
    const reserve = createServer();
    const debugPort = await listen(reserve);
    await new Promise(resolve => reserve.close(resolve));
    const ready = join(dir, 'ready');
    app = spawn(exe, ['--url', origin + '/', '--user-data-dir', dir, '--ready-file', ready], {
      env: {
        ...process.env,
        STARPORT_MUTE_ALERTS: '1', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--mute-audio --remote-debugging-port=' + debugPort + ' --disable-background-networking'
      }
    });
    exit = once(app, 'exit');
    // The parent and popup use their own DevTools page endpoints. Input stays within each WebView.
    await Promise.race([waitFor(async () => {
      const status = await readFile(ready, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (status?.startsWith('failed:')) throw Error(status);
      return status === 'ready';
    }, 'isolated caption WebView2 readiness'), exit.then(result => { throw Error('Early StarPort exit: ' + result); })]);
    page = await connect(debugPort, origin + '/');
    await waitFor(() => page.js(caption + '?.hasAttribute("fused")'), '44px fused caption');
    assert.equal(await page.js(caption + '.offsetHeight'), 44);
    await watchBridge(page);
    const parent = gestures(page);
    const normal = await parent.view();
    // Use the real .size control as the reference for both native window bounds and its glyph state,
    // while verifying window caption buttons never steal DOM focus away from #prompt.
    await page.js('document.querySelector("#prompt").focus(); true');
    assert.equal(await page.js('document.activeElement?.id'), 'prompt');
    const minPoint = await parent.point(shadow + '.querySelector(".minimize")');
    await parent.mouse('mousePressed', minPoint, { button: 'left', buttons: 1, clickCount: 1 });
    assert.equal(await page.js('document.activeElement?.id'), 'prompt');
    await parent.mouse('mouseReleased', { x: minPoint.x + 120, y: minPoint.y + 80 }, { button: 'left', buttons: 0, clickCount: 1 });
    await parent.clicks(await parent.point(size), 1, 1);
    assert.equal(await page.js('document.activeElement?.id'), 'prompt');
    const maximized = await waitFor(async () => {
      const view = await parent.view();
      return view?.max && (view.width > normal.width || view.height > normal.height) && view;
    }, 'size button enlarges the host');
    await parent.expectActions('toggleMaximize');
    assert.deepEqual(await page.js(`[${size}.title, ${size}.ariaLabel]`), ['还原', '还原']);
    await parent.clicks(await parent.point(size), 1, 1);
    await parent.expectView(normal);
    await parent.expectActions('toggleMaximize');
    const blank = await parent.point(topbar, [0.45, 0.5]);
    // A WebView2 window can receive WM_LBUTTONDBLCLK while the second press is
    // still held. Sending SC_MAXIMIZE before release can leave its bounds unchanged.
    await parent.clicks(blank, 1, 1);
    await parent.mouse('mousePressed', blank, { button: 'left', buttons: 1, clickCount: 2 });
    await parent.expectActions();
    await parent.expectView(normal);
    await parent.mouse('mouseReleased', blank, { button: 'left', buttons: 0, clickCount: 2 });
    await parent.expectView(maximized);
    await parent.expectActions('toggleMaximize');
    await parent.double(topbar);
    await parent.expectView(normal);
    await parent.expectActions('toggleMaximize');
    const mainKeys = new Map();
    for (const [theme, lang, titles] of [
      ['sea', 'zh-CN', ['最小化', '最大化', '关闭']],
      ['light', 'en', ['Minimize', 'Maximize', 'Close']]
    ]) {
      await page.js(`document.documentElement.lang = '${lang}'; document.documentElement.dataset.theme = '${theme}'; true`);
      const keys = await windowKeys(page);
      assert.deepEqual(keys.map(key => key.title), titles);
      assert.deepEqual(keys.map(key => key.label), titles);
      mainKeys.set(theme, keys);
    }
    assert.notEqual(mainKeys.get('sea')[0].color, mainKeys.get('light')[0].color);
    // Use the same point for all four clicks. It remains inside the toolbar after the native resize.
    await parent.clicks(blank, 1, 3);
    await parent.expectView(maximized);
    await parent.expectActions('toggleMaximize');
    await parent.clicks(blank, 4, 4);
    await parent.expectView(normal);
    await parent.expectActions('toggleMaximize');
    await parent.double(topbar);
    await parent.expectView(maximized);
    await parent.expectActions('toggleMaximize');
    await parent.double(topbar);
    await parent.expectView(normal);
    await parent.expectActions('toggleMaximize');
    await parent.double(topbar + '.querySelector("button")');
    await parent.expectView(normal);
    await parent.expectActions();

    await parent.mouse('mousePressed', blank, { button: 'left', buttons: 1, clickCount: 1 });
    await parent.move({ x: blank.x + 1, y: blank.y });
    await parent.expectActions();
    const below = { x: blank.x, y: 70 };
    await parent.move(below);
    // CDP produces trusted DOM input without setting GetAsyncKeyState or moving the real cursor.
    await parent.expectActions('startDrag');
    await parent.mouse('mouseReleased', below, { button: 'left', buttons: 0, clickCount: 1 });
    await parent.clicks(blank, 1, 1);
    await parent.expectActions();

    const framePoint = await parent.point('document.querySelector("iframe")', [0.7, 0.1]);
    await parent.clicks(framePoint, 1, 2);
    assert.equal(await page.js('!!frames[0].__STARPORT_DESKTOP__'), false);
    await parent.expectView(normal);
    await parent.expectActions();
    t.diagnostic('Fused caption, native button geometry, triple/quad clicks, drag threshold and iframe isolation');

    await waitFor(() => page.js('window.__STARPORT_DESKTOP__.fullscreen("enter").then(r => r.fullscreen)'), 'fullscreen');
    await waitFor(() => page.js(caption + '.hidden'), 'caption hidden in fullscreen');
    await parent.double(toolbar);
    await parent.expectActions();
    assert.equal(await page.js('document.documentElement.dataset.starportWindow'), 'fullscreen');
    await page.js('window.__STARPORT_DESKTOP__.fullscreen("toggle")');
    await parent.expectView(normal);
    await page.js('document.body.classList.add("world-fullscreen")');
    await waitFor(() => page.js(caption + '.offsetHeight === 32'), '32px fallback after fullscreen');
    await parent.double(area);
    await parent.expectView(maximized);
    await parent.expectActions('toggleMaximize');
    await parent.double(area);
    await parent.expectView(normal);
    await parent.expectActions('toggleMaximize');

    const texPath = '/latex/?chat=fixture';
    await page.js('void window.open(' + JSON.stringify(texPath) + ')');
    const child = await connect(debugPort, origin + texPath);
    popups.push(child);
    await waitFor(() => child.js(caption + '?.offsetHeight === 32'), '32px popup caption');
    assert.equal(await child.js('window.opener !== null'), true);
    await watchBridge(child);
    const tex = gestures(child);
    const childNormal = await tex.view();
    await tex.double(area);
    await waitFor(async () => {
      const view = await tex.view();
      return view?.max && (view.width > childNormal.width || view.height > childNormal.height) && view;
    }, 'popup maximized independently');
    await tex.expectActions('toggleMaximize');
    await parent.expectView(normal);
    await tex.double(toolbar);
    await tex.expectView(childNormal);
    await tex.expectActions('toggleMaximize');
    for (const selector of ['button', 'label', 'input']) {
      await tex.double(toolbar + '.querySelector(' + JSON.stringify(selector) + ')');
      await tex.expectActions();
      await tex.expectView(childNormal);
    }
    await child.js(`window.captionReset = false;
      chrome.webview.addEventListener('message', ({data}) => { if (data.zoom === 1) captionReset = true; });
      window.__STARPORT_ZOOM__('resetZoom')`);
    await waitFor(() => child.js('captionReset'), 'popup reset to 100%');
    const dpr = await child.js('devicePixelRatio');
    await child.js('for (let i = 0; i < 10; i++) window.__STARPORT_ZOOM__("zoomIn")');
    await waitFor(async () => Math.abs(await child.js('devicePixelRatio') / dpr - 1.5) < 0.002, '150% WebView zoom');
    await tex.double(toolbar);
    await waitFor(tex.isMaximized, 'popup maximize at 150%');
    await tex.expectActions('toggleMaximize');
    await tex.double(area);
    await waitFor(async () => !await tex.isMaximized(), 'popup restore at 150%');
    await tex.expectActions('toggleMaximize');
    await parent.expectView(normal);
    await parent.expectActions();
    t.diagnostic('32px caption, fullscreen guard, TeX toolbar and controls, popup isolation and 150% native zoom');

    for (const { path, open, hasOpener } of [
      {
        path: '/world/?place=window',
        open: path => `window.open('', 'starport-caption-world').location.href = ${path}`,
        hasOpener: true
      },
      {
        path: '/latex/?chat=noopener-fixture',
        open: path => `void window.open(${path}, '_blank', 'popup=yes,noopener')`,
        hasOpener: false
      }
    ]) {
      await page.js(open(JSON.stringify(path)));
      const popup = await connect(debugPort, origin + path);
      popups.push(popup);
      await waitFor(() => popup.js(caption + '?.offsetHeight === 32'), '32px popup caption for ' + path);
      assert.equal(await popup.js('window.opener !== null'), hasOpener);
      assert.equal(await popup.js('document.querySelectorAll("starport-window-caption").length'), 1);
      for (const [theme, lang] of [['sea', 'zh-CN'], ['light', 'en']]) {
        await popup.js(`document.documentElement.lang = '${lang}'; document.documentElement.dataset.theme = '${theme}'; true`);
        assert.deepEqual(await windowKeys(popup), mainKeys.get(theme));
      }
      await watchBridge(popup);
      const window = gestures(popup);
      const initial = await window.view();
      assert.equal(initial.max, false);
      await window.double(area);
      await waitFor(window.isMaximized, 'popup maximize for ' + path);
      await window.expectActions('toggleMaximize');
      assert.deepEqual(await popup.js(`[${size}.title, ${size}.ariaLabel]`), ['Restore', 'Restore']);
      await window.double(area);
      await window.expectView(initial);
      await window.expectActions('toggleMaximize');
      await parent.expectView(normal);
      await parent.expectActions();
    }
    t.diagnostic('Both a blank popup navigated to Little Planet and a direct noopener popup have independent caption gestures');
  } finally {
    for (const popup of popups) popup.close();
    if (page) {
      await page.js('void window.__STARPORT_DESKTOP__?.close()').catch(() => {});
      page.close();
    }
    if (app) {
      await Promise.race([exit.catch(() => {}), delay(1000, undefined, { ref: false })]);
      if (app.exitCode === null && app.signalCode === null) app.kill();
      await exit.catch(() => {});
    }
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
