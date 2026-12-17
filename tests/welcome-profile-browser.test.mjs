import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Edge keeps the first-chat name hint optional, live and free of loading flashes',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-profile-welcome-'));
    const registry = {
      list: async () => [{ ...PROVIDERS.claude, installed: true, loggedIn: true }],
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      record() {},
    };
    const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry,
      seedBuiltinWorkbenchCompanions: true,
      implementations: { claude: async ({ emit }) => emit({ type: 'replace', text: 'Fixture reply' }) } });
    let browser;
    t.after(async () => {
      try { await browser?.close(); }
      finally {
        try { await hub.close(); }
        finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
      }
    });
    const origin = 'http://127.0.0.1:' + await hub.listen();
    await hub.plugins.queue;
    hub.workflows.updateCompanion('default_claude', {gears:[
      {id:'picked',name:'Sonnet',provider:'claude',model:'sonnet',effort:''}
    ]});
    browser = await startEdge(join(dir, 'profile'));
    const { call, evaluate, click, wait, viewport } = browser;
    const hint = 'document.querySelector("#welcome-profile-hint")';
    const button = '#welcome-profile-hint-btn';
    const label = 'document.querySelector(' + JSON.stringify(button) + ').textContent';
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.hintUnhidden = false;
      new MutationObserver(records => {
        const hint = ${hint};
        if (hint && (!hint.hidden || records.some(record => record.target === hint && record.oldValue === null))) {
          window.hintUnhidden = true;
        }
      }).observe(document, { attributes: true, attributeOldValue: true, attributeFilter: ['hidden'], subtree: true });
    ` });
    await viewport(1440, 900);
    await call('Page.navigate', { url: origin });
    await wait('!' + hint + '?.hidden && !!' + hint, 'A fresh workbench shows the name hint');
    await wait('!!document.querySelector(".first-theme-dialog[open]")');
    await click('.first-theme-dialog [data-theme-choice="sea"]');
    await wait('!document.querySelector(".first-theme-dialog[open]")');
    await evaluate('applyLanguage("zh")');
    assert.equal(await evaluate(label), '设置你的称呼');
    assert.equal(await evaluate('document.querySelector("#user-profile-dialog").open'), false);
    assert.ok(await evaluate(hint + '.previousElementSibling.id === "welcome-providers"'));
    await evaluate('openThemeCover()');
    assert.equal(await evaluate(hint + '.hidden'), true);
    await evaluate('closeThemeCover(false)');
    assert.equal(await evaluate(hint + '.hidden'), false);
    await click('#sidebar-projects-btn');
    assert.equal(await evaluate(hint + '.hidden'), true);
    await click('#new-chat');
    assert.equal(await evaluate(hint + '.hidden'), false);

    await viewport(390, 850);
    await evaluate('applyLanguage("en")');
    assert.equal(await evaluate(label), 'Set your name');
    for (const theme of ['sea', 'port', 'deep-space', 'light']) {
      await evaluate('StarportTheme.set(' + JSON.stringify(theme) + ')');
      assert.ok(await evaluate(`${hint}.checkVisibility() && document.documentElement.scrollWidth <= innerWidth`));
    }
    await viewport(1440, 900);
    await evaluate('applyLanguage("zh")');

    const peer = await browser.newWindow();
    await peer.call('Page.navigate', { url: origin });
    await peer.wait('!!' + hint + ' && !' + hint + '.hidden');
    await peer.evaluate(`{
      const receive = StarportUserProfile.receive;
      StarportUserProfile.receive = profile => { window.sseProfile = profile.name; receive(profile); };
    }`);
    await call('Page.bringToFront');
    await click(button);
    await wait('document.querySelector("#user-profile-dialog").open && document.activeElement.id === "profile-input"');
    await wait('!document.querySelector("#profile-save").disabled');
    await evaluate('document.querySelector("#profile-input").value = "Nova"');
    await click('#profile-save');
    await wait('document.querySelector("#user-profile-name").textContent === "Nova"', 'The profile editor saves the name');
    await wait('!document.querySelector("#user-profile-dialog").open', 'The profile editor closes after saving');
    assert.equal(await evaluate(hint + '.hidden'), true);
    await wait('document.activeElement.id === "prompt"', 'Closing the editor returns focus to the composer');
    await peer.wait(`window.sseProfile === "Nova" && ${hint}.hidden`, 'A second window hides the hint via SSE');

    await call('Page.reload');
    await wait('document.querySelector("#user-profile-name")?.textContent === "Nova" && state.loaded');
    for (const milliseconds of [0, 30, 120, 300]) {
      assert.equal(await evaluate(`new Promise(resolve => setTimeout(() => resolve(${hint}.hidden && !window.hintUnhidden), ${milliseconds}))`),
        true, 'An existing name keeps the hint hidden throughout reload');
    }

    const profile = await evaluate('api("/user-profile")');
    await evaluate('api("/user-profile", "PATCH", ' + JSON.stringify({ revision: profile.revision, name: '' }) + ')');
    await wait('!' + hint + '.hidden', 'A blank name can show the hint before the first chat');
    const offline = await browser.newWindow();
    await offline.viewport(390, 850);
    await offline.call('Network.enable');
    await offline.call('Network.setBlockedURLs', { urls: ['*/api/user-profile'] });
    await offline.call('Page.navigate', { url: origin });
    await offline.wait('typeof state !== "undefined" && state.loaded');
    assert.equal(await offline.evaluate(hint + '.hidden'), true);
    await call('Page.bringToFront');

    const pick = '#welcome-providers .welcome-companion-card:not(.pending)[data-companion-id="default_claude"] .welcome-companion-pick';
    await wait('!!document.querySelector(' + JSON.stringify(pick) + ')');
    await click(pick);
    await wait('document.querySelector(' + JSON.stringify(pick) + ').getAttribute("aria-pressed") === "true"');
    await evaluate(`{
      const prompt = document.querySelector('#prompt');
      prompt.value = 'First message';
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    await wait('!document.querySelector("#send").disabled');
    await click('#send');
    const sent = 'state.messages.some(message => message.role === "user" && message.content === "First message")';
    try { await wait(sent, 'The first chat contains the sent message'); }
    catch (error) {
      const status = await evaluate(`({ chat: state.chat?.id, messages: state.messages.length,
        modals: [...document.querySelectorAll('dialog:modal')].map(dialog => dialog.textContent.trim().slice(0, 120)),
        toast: document.querySelector('#toast')?.textContent })`);
      throw new Error(JSON.stringify(status), { cause: error });
    }
    await wait('state.chats.some(chat => chat.id === state.chat?.id)');
    await click('#new-chat');
    assert.ok(await evaluate(`!state.chat && !document.querySelector("#welcome").hidden && ${hint}.hidden`));
  });
