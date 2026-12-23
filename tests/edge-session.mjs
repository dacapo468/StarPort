import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const edge = process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

export async function until(check, message, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(60);
  } while (Date.now() < deadline);
  assert.fail(message);
}

export async function startEdge(profile, { syntheticMic = false, sandbox = false, args = [] } = {}) {
  const child = spawn(edge, ['--headless=new', '--mute-audio', '--remote-debugging-port=0', '--no-first-run',
    ...(syntheticMic ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : []),
    '--disable-background-networking', '--disable-gpu', ...(sandbox ? [] : ['--no-sandbox']), ...args,
    '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore','ignore','pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-1000); });
  const exited = once(child, 'exit');
  const sockets = [];
  const close = async () => {
    for (const socket of sockets) socket.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    // A Chromium utility may inherit stderr and outlive the test browser.
    // Once the browser has exited there is nothing left to diagnose here.
    child.stderr.destroy();
  };
  try {
    const port = await until(async () => {
      if (child.exitCode !== null) throw Error('Edge exited ' + child.exitCode + ' ' + stderr);
      try { return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
      catch { return null; }
    }, 'Edge did not start');
    const list = async () => (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const connect = async page => {
      const socket = new WebSocket(page.webSocketDebuggerUrl);
      sockets.push(socket);
      await once(socket, 'open', { signal: AbortSignal.timeout(12000) });
      const pending = new Map();
      const errors = [];
      const listeners = new EventTarget();
      let sequence = 0;
      let firstWaitAfterNavigation = false;
      socket.onmessage = event => {
        const response = JSON.parse(event.data);
        if (response.method) listeners.dispatchEvent(new CustomEvent(response.method, { detail: response.params }));
        if (response.method === 'Runtime.consoleAPICalled' && response.params.type === 'error') {
          errors.push(response.params.args.map(arg => arg.description || arg.value).join(' '));
        }
        if (response.method === 'Runtime.exceptionThrown') {
          const details = response.params.exceptionDetails;
          errors.push(details.exception?.description || details.text);
        }
        pending.get(response.id)?.(response);
      };
      function call(method, params = {}) {
        if (method === 'Page.navigate' || method === 'Page.reload') firstWaitAfterNavigation = true;
        return new Promise((resolve, reject) => {
          const id = ++sequence;
          const timeout = setTimeout(() => {
            pending.delete(id);
            reject(Error('DevTools timeout ' + method));
          }, method === 'Page.navigate' ? 30000 : 15000);
          pending.set(id, ({result, error}) => {
            clearTimeout(timeout);
            pending.delete(id);
            if (error) reject(Error(error.message));
            else resolve(result);
          });
          socket.send(JSON.stringify({id, method, params}));
        });
      }
      async function evaluate(expression) {
        const {result, exceptionDetails} = await call('Runtime.evaluate', {
          expression, returnByValue: true, awaitPromise: true
        });
        if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      }
      // A cold browser can still be loading deferred scripts after Page.navigate returns.
      const wait = (expression, message = expression) => {
        const timeout = firstWaitAfterNavigation ? 30000 : 15000;
        firstWaitAfterNavigation = false;
        return until(() => evaluate(expression), message, timeout);
      };
      const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
      const viewport = (width, height, mobile = false) => call('Emulation.setDeviceMetricsOverride',
        {width, height, mobile, deviceScaleFactor: 1});
      async function screenshot(file) {
        await evaluate('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))');
        const {data} = await call('Page.captureScreenshot', {format:'png', fromSurface:true});
        await writeFile(file, Buffer.from(data,'base64'));
      }
      async function escape() {
        for (const type of ['keyDown','keyUp']) {
          await call('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        }
      }
      await call('Runtime.enable');
      await call('Page.enable');
      return {call, evaluate, click, wait, viewport, screenshot, escape, errors, listeners};
    };
    const first = await connect((await list()).find(page => page.type === 'page'));
    const newWindow = async () => {
      const {targetId} = await first.call('Target.createTarget', {url:'about:blank', newWindow:true});
      const page = await until(async () => (await list()).find(page => page.id === targetId), 'New Edge window did not start');
      return connect(page);
    };
    return {...first, close, newWindow};
  } catch (error) {
    await close();
    throw error;
  }
}
