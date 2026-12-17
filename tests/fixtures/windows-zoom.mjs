import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitFor(check, label) {
  const deadline = Date.now() + 12000;
  do {
    const result = await check();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for ' + (typeof label === 'function' ? label() : label));
}

export async function listen(server) {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return server.address().port;
}

function pageMarkup(path, slow = false) {
  const frame = path === '/nested' ? '<iframe id="frame" src="/editor"></iframe>'
    : path === '/editor' ? '' : '<iframe id="frame" src="' + (slow ? '/slow-frame' : '/nested') + '"></iframe>';
  return '<!doctype html><title>StarPort Zoom Test</title>' +
    '<style>body { margin: 0 } .topbar { height: 44px }' +
    'button { width: 110px; height: 38px } iframe { display:block;width: 350px;height: 220px;border:0 }</style>' +
    '<main class="app-shell"><header class="topbar"></header>' +
    '<button id="normal">Source</button><button id="local">PDF</button>' + frame + '</main>' +
    '<script>window.localWheels = 0; document.querySelector("#local").addEventListener("wheel", event => {' +
    'if (event.ctrlKey) { event.preventDefault(); window.localWheels++; } }, {passive:false});' +
    'window.zoomMessages = []; chrome.webview?.addEventListener("message", ({data}) => {' +
    'if (typeof data?.zoom === "number") window.zoomMessages.push(data.zoom); });</script>';
}

// Let this isolated WebView reserve its own port. A port chosen by a temporary
// Node server may be reallocated before WebView2 finishes starting.
export async function webViewPort(dir) {
  return waitFor(async () => {
    const info = await readFile(join(dir, 'EBWebView', 'DevToolsActivePort'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const port = Number(info?.split('\n')[0]);
    return Number.isInteger(port) && port > 0 && port <= 65535 && port;
  }, 'the isolated WebView2 DevTools port after successful navigation');
}

export async function connect(debugPort, url) {
  let status = 'no response';
  const target = await waitFor(async () => {
    try {
      const response = await fetch('http://127.0.0.1:' + debugPort + '/json/list', { signal: AbortSignal.timeout(1500) });
      if (!response.ok) { status = 'HTTP ' + response.status; return false; }
      const pages = await response.json();
      status = 'available targets: ' + pages.map(page => page.type + ' ' +
        (page.url.startsWith(new URL(url).origin + '/') ? new URL(page.url).pathname : 'other origin')).join(', ');
      return pages.find(page => page.url === url && page.webSocketDebuggerUrl);
    } catch (error) {
      status = error.cause?.code || error.name;
      return false;
    }
  }, () => 'DevTools target ' + new URL(url).pathname + ' (' + status + ')');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map();
  let serial = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
  };
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(method + ' timed out'));
      }, 4000);
      pending.set(id, ({ result, error }) => {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(Error(method + ': ' + error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  return {
    send,
    close: () => socket.close(),
    async js(expression) {
      const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      return reply.result.value;
    }
  };
}

const hud = 'document.querySelector("starport-zoom-hud")';
const caption = 'document.querySelector("starport-window-caption")';
const fused = 'document.documentElement.hasAttribute("data-starport-fused")';
const hiddenHud = '!' + hud + '?.hasAttribute("visible")';

export async function verifyWindowsZoom(t, exe) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-webview-zoom-'));
  let heldFrame;
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    if (pathname === '/slow-frame') {
      heldFrame = res;
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end(pageMarkup(pathname, searchParams.has('slow')));
  });
  let app, exit, page;
  try {
    const origin = 'http://127.0.0.1:' + await listen(server);
    const store = join(dir, 'starport-zoom.json');
    const ready = join(dir, 'ready');
    const preset = factor => writeFile(store, JSON.stringify({
      [origin]: { Factor: factor, ChangedAt: 1 }
    }));
    const savedFactor = async () => JSON.parse(await readFile(store, 'utf8'))[origin].Factor;
    await preset(1.35);
    app = spawn(exe, ['--url', origin + '/', '--user-data-dir', dir, '--ready-file', ready], {
      env: {
        ...process.env,
        STARPORT_MUTE_ALERTS: '1',
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
          process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
          '--remote-debugging-port=0', '--disable-background-networking', '--mute-audio'
        ].filter(Boolean).join(' ')
      }
    });
    exit = once(app, 'exit');
    await Promise.race([waitFor(async () => {
      const status = await readFile(ready, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (status?.startsWith('failed:')) throw Error(status);
      return status === 'ready';
    }, 'isolated WebView2 readiness'), exit.then(result => { throw Error('Early StarPort exit: ' + result); })]);
    page = await connect(await webViewPort(dir), origin + '/');

    // Reset to calibrate the effective device scale independently of monitor DPI.
    const reset = ['0', 'Digit0', 48];
    const plus = ['=', 'Equal', 187];
    const shiftedPlus = ['+', 'Equal', 187, 10];
    const minus = ['-', 'Minus', 189];
    const shiftedMinus = ['_', 'Minus', 189, 10];
    const padPlus = ['+', 'NumpadAdd', 107];
    const padMinus = ['-', 'NumpadSubtract', 109];
    async function key([key, code, vk, modifiers = 2], repeat = false) {
      const params = { key, code, modifiers, windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk, isKeypad: code.startsWith('Numpad') };
      await page.send('Input.dispatchKeyEvent', { ...params, type: 'rawKeyDown', autoRepeat: repeat });
      await page.send('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
    }
    async function feedback(factor, action) {
      const before = await page.js('zoomMessages.length');
      await action();
      await waitFor(async () => (await page.js('zoomMessages.length')) > before, 'zoom feedback at ' + factor);
      assert.deepEqual(await page.js('zoomMessages.slice(' + before + ')'), [factor]);
      assert.equal(await page.js(hud + '.shadowRoot.textContent'), Math.round(factor * 100) + '%');
      assert.equal(await page.js(hiddenHud), false);
      assert.equal(await savedFactor(), factor);
    }
    assert.deepEqual(await page.js('zoomMessages'), [], 'startup restore is silent');
    assert.equal(await page.js(hiddenHud), true);
    const startupDpr = await page.js('devicePixelRatio');
    await feedback(1, () => key(reset));
    await waitFor(async () => Math.abs(startupDpr / await page.js('devicePixelRatio') - 1.35) < 0.002,
      'startup zoom restoration and reset');
    const baseDpr = await page.js('devicePixelRatio');
    async function applied(factor) {
      await waitFor(async () => Math.abs((await page.js('devicePixelRatio')) / baseDpr - factor) < 0.002, 'actual zoom ' + factor);
    }
    for (const [input, factor] of [
      [plus, 1.05], [shiftedPlus, 1.10], [minus, 1.05], [padPlus, 1.10],
      [padMinus, 1.05], [shiftedMinus, 1], [reset, 1], [padPlus, 1.05]
    ]) {
      await feedback(factor, () => key(input));
      await applied(factor);
    }
    await feedback(1.10, () => key(plus, true));
    await key(reset, true);
    await delay(120);
    assert.equal(await savedFactor(), 1.10, 'reset repeat ignored');
    await feedback(1, () => key(reset));
    t.diagnostic('Trusted WebView2 keyboard input: OEM plus/minus with Shift, keypad, reset, and repeats');

    async function wheel(selector, deltaY, depth = 0) {
      const point = await page.js('(() => { let frame = window, x = 0, y = 0;' +
        'for (let i = 0; i < ' + depth + '; i++) {' +
        'const child = frame.document.querySelector("#frame"), rect = child.getBoundingClientRect();' +
        'x += rect.left; y += rect.top; frame = child.contentWindow; }' +
        'const rect = frame.document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect();' +
        'return {x:x + rect.left + rect.width / 2,y:y + rect.top + rect.height / 2}; })()');
      await page.send('Input.dispatchMouseEvent', { ...point, type: 'mouseWheel', modifiers: 2, deltaX: 0, deltaY });
    }
    async function quiet(action) {
      const before = await page.js('zoomMessages.length');
      const factor = await savedFactor();
      await action();
      await delay(120);
      assert.equal(await page.js('zoomMessages.length'), before);
      assert.equal(await savedFactor(), factor);
      await applied(factor);
    }
    await quiet(() => page.js(`(() => {
      const source = document.querySelector('#normal');
      source.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120 }));
      source.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, code: 'Equal' }));
      window.__STARPORT_ZOOM__('close');
    })()`));
    await quiet(async () => {
      await page.js(`(() => {
        const frame = document.createElement('iframe');
        frame.sandbox = 'allow-scripts';
        frame.srcdoc = '<script>let blocked = false; try { top.__STARPORT_ZOOM__("zoomIn"); } catch { blocked = true; }' +
          'top.postMessage({blocked, channel: "starport-window", action: "zoomIn"}, "*");<\/script>';
        window.addEventListener('message', event => {
          if (event.source === frame.contentWindow) window.sandboxRelayBlocked = event.data.blocked;
        });
        document.body.append(frame);
      })()`);
      await waitFor(() => page.js('window.sandboxRelayBlocked === true'), 'sandboxed frame relay rejection');
    });
    const shownAt = Date.now();
    await feedback(1.05, () => wheel('#normal', -120));
    await applied(1.05);
    assert.equal(await page.js('getComputedStyle(' + hud + ').opacity'), '1');
    await delay(550);
    assert.equal(await page.js(hiddenHud), false);
    await waitFor(() => page.js(hiddenHud), '~1s HUD hold');
    assert.ok(Date.now() - shownAt < 1500, 'HUD hold should be about 1s');
    await waitFor(() => page.js('getComputedStyle(' + hud + ').visibility === "hidden"'), 'HUD fade');
    for (const [depth, frame] of ['window', 'frames[0]', 'frames[0].frames[0]'].entries()) {
      await quiet(() => wheel('#local', -120, depth));
      assert.equal(await page.js(frame + '.localWheels'), 1);
      if (depth) {
        assert.equal(await page.js('!!' + frame + '.document.querySelector("starport-window-caption, starport-zoom-hud")'), false);
        await feedback(depth === 1 ? 1.10 : 1.15, () => wheel('#normal', -120, depth));
        await applied(depth === 1 ? 1.10 : 1.15);
      }
    }
    await page.js('frames[0].frames[0].document.querySelector("#normal").focus()');
    await feedback(1.10, () => key(minus));
    await page.js('document.querySelector("#normal").focus()');
    await quiet(() => wheel('#normal', -20));
    await delay(200);
    await quiet(() => wheel('#normal', -20));
    await quiet(() => wheel('#normal', 20));
    await feedback(1.05, async () => {
      for (let i = 0; i < 4; i++) await wheel('#normal', 12);
    });
    t.diagnostic('Ctrl+wheel stepped once per notch, accumulated small deltas, and honored local cancellation at top and both frame depths');

    let navId = 0;
    const documentReady = (url, state) => waitFor(() => page.js('location.href === ' + JSON.stringify(url) +
      ' && document.readyState === ' + JSON.stringify(state) + ' && !!' + caption).catch(() => false), url + ' ' + state);
    function silentRestore() {
      return page.js('({ messages: zoomMessages, hidden: ' + hiddenHud + ' })').then(result => {
        assert.deepEqual(result, { messages: [], hidden: true }, 'navigation restore is silent');
      });
    }
    async function navigate(factor, slow = false) {
      await preset(factor);
      const url = origin + '/next?n=' + ++navId + (slow ? '&slow' : '');
      await page.send('Page.navigate', { url });
      if (slow) await waitFor(() => heldFrame, 'held iframe request');
      await documentReady(url, slow ? 'interactive' : 'complete');
      await applied(factor);
      await silentRestore();
      return url;
    }
    async function releaseFrame(url) {
      heldFrame.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      heldFrame.end('<!doctype html><title>Slow frame loaded</title>');
      heldFrame = null;
      await documentReady(url, 'complete');
    }

    const edited = await navigate(1.30, true);
    await feedback(1.35, () => key(plus));
    await feedback(1, () => key(reset));
    await feedback(1.05, () => wheel('#normal', -120));
    await applied(1.05);
    assert.equal(await page.js('document.readyState'), 'interactive');
    // A different factor on disk distinguishes skipping the restore from reapplying the just-saved value.
    await preset(1.70);
    await releaseFrame(edited);
    assert.equal((await page.js('window.__STARPORT_DESKTOP__.fullscreen("status")')).ok, true);
    await delay(120);
    const afterLoad = await page.js('devicePixelRatio');
    assert.ok(Math.abs(afterLoad / baseDpr - 1.05) < 0.002, 'load completion preserves the user-edited zoom');
    assert.deepEqual(await page.js('zoomMessages'), [1.35, 1, 1.05]);

    const untouched = await navigate(1.20, true);
    await preset(1.45);
    await releaseFrame(untouched);
    await applied(1.45);
    await silentRestore();
    t.diagnostic('Step, reset, and Ctrl+wheel take effect before a slow iframe loads; completion preserves edits and silently restores untouched navigation');

    async function checkGeometry() {
      const result = await page.js('(() => { const hud = ' + hud + ', bar = ' + caption +
        ', rect = hud.getBoundingClientRect(), label = hud.shadowRoot.querySelector("span");' +
        'return { below: rect.top > (bar.hidden ? 0 : bar.getBoundingClientRect().bottom),' +
        'inside: rect.left > 0 && rect.right < innerWidth,' +
        'font: Number.parseFloat(getComputedStyle(label).fontSize) * devicePixelRatio / ' + baseDpr +
        ' * Number(getComputedStyle(hud).getPropertyValue("--hud-scale")), pointer: getComputedStyle(hud).pointerEvents }; })()');
      assert.ok(result.below && result.inside, 'HUD should fit below the active caption');
      assert.ok(Math.abs(result.font - 13) < 0.1, 'HUD stays readable at every zoom');
      assert.equal(result.pointer, 'none');
    }
    for (const [start, end, input, theme, accent] of [
      [0.55, 0.50, minus, 'sea', '#a0d4f3'], [1.05, 1, reset, 'port', '#5fd8ff'],
      [1.45, 1.50, plus, 'deep-space', '#dfb87d'], [2.10, 2, minus, 'sea', '#a0d4f3']
    ]) {
      await navigate(start);
      await page.js('document.documentElement.dataset.theme = ' + JSON.stringify(theme));
      await feedback(end, () => key(input));
      await applied(end);
      await checkGeometry();
      if (end === 1) assert.equal(await page.js(fused), true, 'fused 44px caption');
      assert.equal(await page.js('getComputedStyle(' + hud + ').getPropertyValue("--hud-accent").trim()'), accent);
    }
    // Layout changes must move the overlay independently of its timer.
    await page.js('document.body.classList.add("world-fullscreen")');
    await waitFor(() => page.js('!' + fused), 'unfused caption');
    assert.equal(await page.js(caption + '.getBoundingClientRect().height'), 32);
    await feedback(1.95, () => key(minus));
    await checkGeometry();
    await page.js('window.__STARPORT_DESKTOP__.fullscreen("enter")');
    await waitFor(() => page.js(caption + '.hidden'), 'fullscreen caption hidden');
    await feedback(2, () => key(plus));
    await applied(2);
    await checkGeometry();
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal(await page.js('getComputedStyle(' + hud + ').transitionDuration'), '0s');
    for (const [factor, input] of [[0.25, minus], [5, plus]]) {
      await navigate(factor);
      await feedback(factor, () => key(input));
    }
    t.diagnostic('HUD geometry verified at 50%, 100%, 150%, 200%, in each theme and in fullscreen; limits still show feedback');
  } finally {
    heldFrame?.destroy();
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
