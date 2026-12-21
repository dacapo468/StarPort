import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('isolated workbench renders compile-time version, new-chat copy and stable MaaFramework progress', {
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
  await hub.plugins.setEnabled('computer-use', true);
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

  await viewport(1120, 800);
  await evaluate('import("/plugins/computer-use/computer-use.js").then(module => (window.computerUi=module,true))');
  await evaluate([
    'window.downloadFixture = { version: 1, supported: true, installed: false, driverVersion: "6.0.0", target: { supported: true } };',
    'window.installDone = undefined;',
    'computerUi.mount(document.createElement("div"), {',
    '  slot: "composer-menu", getToken: () => true, api: async (_path, _method, body) => {',
    '    if (body.action === "install") {',
    '      downloadFixture.downloading = true; window.installAttempts = (window.installAttempts || 0) + 1; window.installDone = Promise.withResolvers();',
    '      return installDone.promise;',
    '    }',
    '    return structuredClone(downloadFixture);',
    '  }, el, t, toast, composer: StarportComposer, getContext: () => ({ chatId: null, provider: "codex" }),',
    '  registerMenuItem: item => { window.openComputer = item.onClick; }, onServerEvent() {}, onDispose() {}',
    '}); openComputer(); true'
  ].join('\n'));
  await wait('[...document.querySelectorAll(".sp-computer-options button")].some(b => b.textContent === "下载驱动")');
  await evaluate('[...document.querySelectorAll(".sp-computer-options button")].find(b => b.textContent === "下载驱动").click();true');
  await evaluate('downloadFixture.driverProgress={taskId:"fixture",phase:"download",received:12*1048576,total:81*1048576,proxy:"windows"};window.cancelNode=$(".sp-computer-download button");true');
  await wait('$(".sp-computer-download p").textContent.includes("12.0 / 81.0 MiB")');
  await evaluate('$(".sp-computer-dialog details").open = true; true');
  if (output) await screenshot(join(output, '10-maa-download-offline.png'));
  await evaluate('downloadFixture.driverProgress.received=19*1048576;true');
  await wait('$(".sp-computer-download p").textContent.includes("19.0 / 81.0 MiB")');
  assert.equal(await evaluate('cancelNode===$(".sp-computer-download button")'), true);
  await evaluate('downloadFixture.driverProgress.phase="verify";true');
  await wait('$(".sp-computer-download p").textContent.includes("正在校验 MaaFramework")');
  await evaluate('$(".sp-computer-dialog").closest("dialog").close(); openComputer(); true');
  await wait('[...document.querySelectorAll("dialog[open] .sp-computer-download p")].some(p => p.textContent.includes("正在校验 MaaFramework"))');
  await evaluate([
    'downloadFixture.downloading=false;',
    'downloadFixture.driverProgress={...downloadFixture.driverProgress,phase:"failed",error:"download_failed",reason:"proxy_unreachable"};',
    'installDone.resolve(structuredClone(downloadFixture)); true'
  ].join('\n'));
  await wait('[...document.querySelectorAll(".sp-computer-options button")].some(b => b.textContent === "重新下载")');
  assert.match(await evaluate('document.querySelector("dialog[open] .sp-computer-download").textContent'), /无法连接代理.*Windows 系统代理/);
  if (output) await screenshot(join(output, '11-maa-download-retry.png'));
  await evaluate('[...document.querySelectorAll("dialog[open] .sp-computer-options button")].find(b => b.textContent === "重新下载").click(); true');
  await wait('window.installAttempts === 2 && downloadFixture.downloading');
  await evaluate('downloadFixture.downloading=false; delete downloadFixture.driverProgress; installDone.resolve(structuredClone(downloadFixture)); true');
  assert.deepEqual(browser.errors, []);
});
