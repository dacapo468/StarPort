import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('isolated workbench renders compile-time version and new-chat copy', {
  skip: !existsSync(edge), timeout: 50000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-round2-'));
  const registry = { list: async () => [], resolve: () => null, record() {} };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry, muteAlerts: true,
    workshopOptions: { autoRefresh: false } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await hub.close(); }
    finally { await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
  assert.equal((await (await fetch(origin + '/health')).json()).version, version);
  browser = await startEdge(join(dir, 'edge'));
  const { call, evaluate, wait, click, viewport, screenshot } = browser;
  const output = process.env.STARPORT_ROUND2_SCREENSHOTS;
  await viewport(430, 900, true);
  await call('Page.navigate', { url: origin });
  await wait('typeof state !== "undefined" && state.loaded && !!globalThis.StarportThemeCommand');
  await evaluate('applyLanguage("en");document.querySelector(".first-theme-dialog[open] button[aria-pressed=true], .first-theme-dialog[open] button")?.click();true');
  await wait('!document.querySelector("dialog[open]") && $("#prompt").placeholder === "What would you like your companion to help with?"');
  assert.equal(await evaluate('document.documentElement.scrollWidth'), 430);
  for (const width of [320, 360, 390, 481, 540, 570, 430]) {
    await viewport(width, 900, true);
    await wait('document.fonts.status === "loaded" && !$("#prompt").getAnimations().length && $("#prompt").scrollHeight <= $("#prompt").clientHeight');
    assert.equal(await evaluate('document.documentElement.scrollWidth'), width);
  }
  await wait('$("#prompt").clientHeight === 56');
  await evaluate('$("#prompt").focus(); $("#prompt").value="Hi"; $("#prompt").dispatchEvent(new Event("input",{bubbles:true}));true');
  await wait('$("#prompt").clientHeight === 32');
  await evaluate('$("#prompt").value=""; $("#prompt").dispatchEvent(new Event("input",{bubbles:true}));true');
  await wait('$("#prompt").clientHeight === 56 && document.activeElement === $("#prompt")');
  await evaluate('$("#prompt").blur();true');
  if (output) await screenshot(join(output, '13-new-chat-en-430.png'));
  await evaluate('StarportSettings.open("general"); document.querySelector("details.about").open = true; true');
  await evaluate('$("#starport-about-version").scrollIntoView({block:"center",behavior:"instant"}); true');
  await wait('$("#starport-about-version").getClientRects().length && $("#starport-about-version").textContent.includes(' + JSON.stringify(version) + ')');
  if (output) await screenshot(join(output, '14-about-version-en-430.png'));
  await evaluate('$("#settings-dialog").close();applyLanguage("zh");true');
  await wait('$("#prompt").placeholder === "想让伙伴帮你做什么？"');
  assert.deepEqual(browser.errors, []);
});
