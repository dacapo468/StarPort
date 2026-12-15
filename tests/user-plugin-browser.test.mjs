import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Settings imports an inactive user plugin and reversibly enables, disables and removes it', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-user-plugin-'));
  const output = process.env.STARPORT_USER_PLUGIN_SCREENSHOTS;
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });

  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  const route = '/api/user-plugins/demo/status';
  const fixture = join(dir, 'demo.mjs');
  await writeFile(fixture, `
export const name = 'demo';
export const meta = { title: 'Browser Demo', description: 'User plugin test fixture' };
export const inject = ['routes'];
export function apply(ctx) {
  ctx.effect(() => ctx.routes.add(${JSON.stringify(route)}, () => ({
    status: 200, data: { running: true },
  })), 'demo route');
}
`);

  if (output) await mkdir(output, { recursive: true });
  browser = await startEdge(join(dir, 'edge'));
  const { call, click, evaluate, viewport, wait } = browser;
  const node = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const visible = selector => `!!${node(selector)}?.getClientRects().length`;
  const screenshot = name => output && browser.screenshot(join(output, name + '.png'));
  const file = '#settings-user-plugin-file';
  const importButton = '#settings-user-plugin-import';
  const toggle = '[data-plugin-switch="demo"]';
  const remove = '[data-plugin-remove="demo"]';
  const dialog = '#agent-desk-dialog';
  const confirm = dialog + ' .dialog-footer [type="submit"]';
  const cancel = dialog + ' .dialog-footer [type="button"]';
  const checked = value => `${node(toggle)}?.getAttribute('aria-checked') === '${value}' && !${node(toggle)}.disabled`;
  const plugin = () => evaluate("api('/plugins/catalog').then(catalog => catalog.plugins.find(plugin => plugin.id === 'demo') || null)");
  const getRoute = () => fetch(origin + route, { headers: { 'X-Hub-Token': hub.token } });
  const routeStatus = () => getRoute().then(response => response.status);
  const selectFile = async () => {
    const { root } = await call('DOM.getDocument');
    const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: file });
    assert.ok(nodeId, 'The file input is available');
    await call('DOM.setFileInputFiles', { nodeId, files: [fixture] });
    await wait(visible(confirm));
  };

  await viewport(1440, 900);
  await call('Page.navigate', { url: origin });
  await wait('typeof state !== "undefined" && state.loaded && !!globalThis.StarportSettings');
  await evaluate("applyLanguage('zh'); StarportSettings.open('general')");
  await click('#settings-tab-plugins');
  await wait(visible(importButton));
  await selectFile();
  await screenshot('01-import-confirmation');
  assert.equal(await plugin(), null);
  await click(cancel);
  await wait(`!${node(dialog)}.open`);
  assert.equal(await plugin(), null);
  await selectFile();
  await click(confirm);
  await wait(checked(false));
  const imported = await plugin();
  assert.equal(imported.source, 'user');
  assert.equal(imported.enabled, false);
  assert.equal(imported.active, false);
  assert.equal(await routeStatus(), 404);

  await evaluate(`${node(toggle)}.scrollIntoView({ block: 'nearest' })`);
  const chineseImport = await evaluate(`${node(importButton)}.textContent.trim()`);
  for (const theme of ['sea', 'port', 'deep-space', 'light']) {
    await evaluate(`StarportTheme.set(${JSON.stringify(theme)})`);
    await wait(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`);
    assert.equal(await evaluate(visible(toggle)), true);
    await screenshot('02-' + theme);
  }
  await evaluate("StarportTheme.set('sea')");
  await click(toggle);
  await wait(visible(confirm));
  await screenshot('04-enable-confirmation');
  assert.equal(await routeStatus(), 404);
  await click(cancel);
  await wait(checked(false) + ` && !${node(dialog)}.open`);
  await click(toggle);
  await wait(visible(confirm));
  await click(confirm);
  await wait(checked(true));
  assert.equal(await plugin().then(entry => entry.active), true);
  assert.deepEqual(await getRoute().then(response => response.json()), { running: true });

  await click(toggle);
  await wait(checked(false));
  assert.equal(await routeStatus(), 404);
  await click(toggle);
  await wait(checked(true));
  assert.equal(await routeStatus(), 200);

  await evaluate("applyLanguage('en')");
  await wait(`${node(importButton)}.textContent.trim() !== ${JSON.stringify(chineseImport)}`);
  await viewport(430, 820, true);
  await evaluate(`${node(remove)}.scrollIntoView({ block: 'nearest' })`);
  assert.equal(await evaluate(`(() => {
    const { left, right } = ${node('#settings-dialog')}.getBoundingClientRect();
    const button = ${node(remove)}.getBoundingClientRect();
    return innerWidth === 430 && left >= 0 && right <= innerWidth &&
      button.width > 0 && button.left >= left && button.right <= right;
  })()`), true);
  await screenshot('03-narrow-en');

  await click(remove);
  await wait(visible(confirm));
  await click(confirm);
  await wait(`!${node(toggle)}`);
  assert.equal(await plugin(), null);
  assert.equal(await routeStatus(), 404);
});
