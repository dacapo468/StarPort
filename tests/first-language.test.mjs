import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanMobileNetwork } from '../src/mobile-network.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

const marker = /<meta name="starport-first-language" content="([a-z]*)">/;
const languageDialog = '#first-language-dialog';
const modal = JSON.stringify(languageDialog + ':modal');
const themeModal = '.first-theme-dialog:modal';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-first-language-'));
  let hub, origin;
  const browsers = [];
  t.after(async () => {
    try { await Promise.all(browsers.map(browser => browser.close())); }
    finally {
      try { await hub?.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  return {
    get origin() { return origin; },
    get hub() { return hub; },
    async start(firstLanguage) {
      await hub?.close();
      hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, muteAlerts: true, firstLanguage,
        seedBuiltinWorkbenchCompanions: true,
        registry: { list: async () => [] }, mobileOptions: {
          scan: () => scanMobileNetwork({ Ethernet: [{ address: '192.168.1.10', internal: false }] }),
          probe: async () => ({ magicDns: 'fixture.network.ts.net' }),
        } });
      const port = await hub.listen();
      assert.notEqual(port, 3210);
      origin = 'http://127.0.0.1:' + port;
    },
    async browser() {
      const browser = await startEdge(join(dir, 'profile-' + browsers.length));
      browsers.push(browser);
      return browser;
    },
    async html(path = '/') {
      const response = await fetch(origin + path);
      assert.equal(response.status, 200, path);
      return response.text();
    },
    api(path, method = 'GET', body) {
      return fetch(origin + '/api/' + path, { method, headers: {
        'X-Hub-Token': hub.token, 'Content-Type': 'application/json',
      }, body: JSON.stringify(body) });
    },
  };
}

test('first-language eligibility is recorded only when creating a database for normal startup', async t => {
  const f = await fixture(t);
  await f.start(false);
  assert.doesNotMatch(await f.html(), marker);
  await f.start(true);
  assert.doesNotMatch(await f.html(), marker);
  assert.match(await f.html(), /name="starport-first-theme"/);
});

test('pending language survives a server restart and is only sent to the local workbench', async t => {
  const f = await fixture(t);
  await f.start(true);
  assert.equal((await f.html()).match(marker)?.[1], '');
  await f.start(true);
  assert.equal((await f.html('/index.html')).match(marker)?.[1], '');
  for (const path of ['/latex/', '/world/']) assert.doesNotMatch(await f.html(path), marker, path);

  const config = await f.api('mobile/config', 'PATCH', { enabled: true });
  assert.equal(config.status, 200, await config.text());
  const { qrSecret } = await (await f.api('mobile/pair-code', 'POST')).json();
  const mobile = 'http://127.0.0.1:' + f.hub.mobileServer.address().port;
  const pair = await fetch(mobile + '/api/mobile/pair', { method: 'POST', body: JSON.stringify({ qrSecret }) });
  assert.equal(pair.status, 200);
  const { deviceToken } = await pair.json();
  const remote = await fetch(mobile + '/', { headers: { 'X-Starport-Device': deviceToken } });
  assert.equal(remote.status, 200);
  const html = await remote.text();
  assert.match(html, /name="starport-mobile-channel"/);
  assert.doesNotMatch(html, marker);
});

async function navigate(browser, url) {
  await Promise.all([
    once(browser.listeners, 'Page.loadEventFired', { signal: AbortSignal.timeout(15000) }),
    browser.call('Page.navigate', { url }),
  ]);
}

test('Edge first launch uses the current theme and saves Chinese from the keyboard',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const f = await fixture(t);
    await f.start(true);
    const browser = await f.browser();
    const { call, click, evaluate, wait, viewport, escape, screenshot } = browser;
    await viewport(1440, 900);
    await navigate(browser, f.origin);
    await wait(`!!document.querySelector(${modal})`);
    assert.deepEqual(await evaluate(`[
      StarportTheme.theme, document.activeElement.id, !!document.querySelector('${themeModal}'),
      localStorage.getItem('starport-language')
    ]`), ['sea', 'first-language-title', false, null]);
    assert.equal((await (await f.api('workbench/draft-meta')).json()).language, null);

    const screenshots = process.env.STARPORT_LANGUAGE_SCREENSHOTS;
    const shot = async name => {
      if (!screenshots) return;
      await mkdir(screenshots, { recursive: true });
      await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
      await screenshot(join(screenshots, name + '.png'));
    };
    await shot('sea-desktop');
    for (const theme of ['port', 'deep-space', 'light']) {
      await evaluate(`StarportTheme.set('${theme}')`);
      await shot(theme + '-desktop');
    }
    await viewport(320, 568);
    await evaluate("StarportTheme.set('sea')");
    assert.equal(await evaluate(`(() => {
      const dialog = document.querySelector(${modal});
      const {left, right} = dialog.getBoundingClientRect();
      const [zh, en] = dialog.querySelectorAll('button');
      return left >= 12 && right <= innerWidth - 12 && zh.offsetWidth === en.offsetWidth && zh.offsetHeight >= 36;
    })()`), true);
    await shot('sea-narrow');

    await escape();
    assert.deepEqual(await evaluate(`[document.querySelector(${modal})?.open ?? false, !!document.querySelector('${themeModal}')]`), [true, false]);
    assert.equal(await evaluate("localStorage.getItem('starport-language')"), null);
    assert.equal((await (await f.api('workbench/draft-meta')).json()).language, null);
    await call('Page.bringToFront');
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    assert.equal(await evaluate('document.activeElement.value'), 'zh');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await wait(`!!document.querySelector('${themeModal}')`);
    assert.deepEqual(await evaluate(`[
      document.documentElement.lang, localStorage.getItem('starport-language'),
      document.querySelector('.first-theme-dialog h2').textContent
    ]`), ['zh-CN', 'zh', '选择界面主题']);
    await wait(`api('/workbench/draft-meta').then(meta => meta.language === 'zh')`);
    await click('.first-theme-dialog [data-theme-choice="sea"]');
    await wait(`!document.querySelector('${themeModal}')`);
    await navigate(browser, f.origin);
    await wait('globalThis.StarportWorkflows?.status === "ready"');
    assert.deepEqual(await evaluate(`[!!document.querySelector(${modal}), document.documentElement.lang]`), [false, 'zh-CN']);

    await f.start(true);
    await navigate(browser, f.origin);
    await wait('globalThis.StarportWorkflows?.status === "ready"');
    assert.deepEqual(await evaluate(`[!!document.querySelector(${modal}), document.documentElement.lang]`), [false, 'zh-CN']);
  });

test('Edge leaves targeted views alone, accepts English, and skips profiles with a saved language',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const f = await fixture(t);
    await f.start(true);
    const browser = await f.browser();
    await navigate(browser, f.origin + '/?chat=target');
    await browser.wait(`!!document.querySelector('${themeModal}')`);
    assert.equal(await browser.evaluate(`!!document.querySelector(${modal})`), false);
    assert.equal(await browser.evaluate("localStorage.getItem('starport-language')"), null);
    await navigate(browser, f.origin);
    await browser.wait(`!!document.querySelector(${modal})`);
    const point = await browser.evaluate(`(() => {
      const rect = document.querySelector('${languageDialog} button[value="en"]').getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await browser.call('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
    }
    await browser.wait(`!!document.querySelector('${themeModal}')`);
    assert.equal(await browser.evaluate("localStorage.getItem('starport-language')"), 'en');
    await browser.wait(`api('/workbench/draft-meta').then(meta => meta.language === 'en')`);

    const saved = await f.browser();
    await saved.call('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('starport-language', 'zh')" });
    await navigate(saved, f.origin);
    await saved.wait(`!!document.querySelector('${themeModal}')`);
    assert.deepEqual(await saved.evaluate(`[!!document.querySelector(${modal}), document.documentElement.lang]`), [false, 'zh-CN']);
  });
