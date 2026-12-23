import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

// A development checkout always links the LaTeX files. An installed release without
// that plugin does not, so the core layout has to hold on its own.
test('Edge keeps the composer in view for a long chat when no optional plugin is installed',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-installed-layout-'));
    const registry = {
      list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: false, loggedIn: false })),
      resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: false }), record() {}
    };
    const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry, muteAlerts: true,
      seedBuiltinWorkbenchCompanions: true,
      workshopOptions: { managed: true, autoRefresh: false, fetcher: async () => { throw Error('offline'); } } });
    let browser;
    t.after(async () => {
      try { await browser?.close(); }
      finally {
        try { await hub.close(); }
        finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
      }
    });
    const origin = 'http://127.0.0.1:' + await hub.listen();
    assert.notEqual(new URL(origin).port, '3210');
    const chat = hub.store.newChat({ title: 'Long chat', provider: 'codex', workspace: dir });
    hub.store.message(chat.id, 'user', 'codex', 'Please check this.');
    hub.store.message(chat.id, 'assistant', 'codex',
      Array.from({ length: 80 }, (_, i) => 'Paragraph ' + i + ' of a long reply.').join('\n\n'));

    browser = await startEdge(join(dir, 'profile'));
    const { call, evaluate, wait, viewport } = browser;
    await viewport(1420, 760);
    await call('Page.navigate', { url: origin });
    await wait('typeof openChat === "function" && state.loaded');
    assert.equal(await evaluate('document.querySelectorAll(\'link[href*="latex-dock.css"]\').length'), 0, 'the plugin stylesheet is absent');
    await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
    await wait('document.querySelectorAll("#messages .message").length >= 2');
    for (const [width, height] of [[1420, 760], [1920, 1040], [1000, 600], [420, 780]]) {
      await viewport(width, height);
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const seen = await evaluate(`(() => {
        const composer = document.querySelector('#composer').getBoundingClientRect();
        const main = document.querySelector('#main').getBoundingClientRect();
        const area = document.querySelector('#workarea').getBoundingClientRect();
        const chat = document.querySelector('#conversation');
        return { top: composer.top, bottom: composer.bottom, view: innerHeight, scrolls: chat.scrollHeight > chat.clientHeight + 100,
          filled: Math.abs(main.width - area.width) < 2 };
      })()`);
      const label = width + 'x' + height + ' ' + JSON.stringify(seen);
      assert.ok(seen.top > 0 && seen.bottom <= seen.view, 'the composer left the window at ' + label);
      assert.ok(seen.scrolls, 'the conversation does not scroll at ' + label);
      assert.ok(seen.filled, 'the conversation does not fill its area at ' + label);
    }
  });
