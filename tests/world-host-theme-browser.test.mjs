import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Edge updates the mounted host screen and paints the new theme on the first frame after reveal',
  { skip: !existsSync(edge), timeout: 60000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-world-host-theme-'));
    const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data') });
    let browser;
    t.after(async () => {
      try { await browser?.close(); }
      finally {
        try { await hub.close(); }
        finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
      }
    });
    const origin = 'http://127.0.0.1:' + await hub.listen();
    const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
    const scenePath = '/world/' + main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)[1];
    browser = await startEdge(join(dir, 'profile'));
    const { call, evaluate, wait, viewport } = browser;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      if (location.pathname === '/world/') {
        addEventListener('storage', event => {
          if (window.deferThemeStorage && event.key === 'starport-theme') event.stopImmediatePropagation();
        }, true);
        // Keep both sync channels delayed until reveal, including the new server-side theme event.
        window.EventSource = class extends EventSource {
          constructor(...args) {
            super(...args);
            this.addEventListener('themes', event => {
              if (window.deferThemeStorage) event.stopImmediatePropagation();
            });
          }
        };
        import(${JSON.stringify(scenePath)}).then(({ LivingRoomScene }) => {
          const render = LivingRoomScene.prototype.render;
          LivingRoomScene.prototype.render = function (...args) {
            window.hostTestScene = this;
            window.revealThemes?.push(this.state.theme);
            return render.apply(this, args);
          };
        });
      }
    ` });
    await viewport(1440, 900);
    await call('Network.enable');
    await call('Network.setBlockedURLs', { urls: ['*/api/desktop/fullscreen'] });
    await call('Page.navigate', { url: origin });
    await wait('!!globalThis.StarportWorldDock && state.loaded');
    await evaluate('StarportWorldDock.open("split")');
    const frame = 'document.querySelector("#world-frame")';
    const world = frame + '.contentWindow';
    const canvas = frame + '.contentDocument.querySelector("#world-canvas")';
    const scene = world + '.hostTestScene';
    await wait(scene + '?.state?.theme === "sea"');
    await evaluate('void (window.originalWorld = ' + scene + ')');
    for (const theme of ['port', 'deep-space', 'light', 'sea']) {
      await evaluate('StarportTheme.set(' + JSON.stringify(theme) + ')');
      await wait(scene + '.state.theme === ' + JSON.stringify(theme));
      assert.equal(await evaluate(scene + ' === originalWorld'), true);
    }

    await evaluate(`${scene}.context.interact(${scene}.furniture.find(item => item.kind === 'host-pc'))`);
    await wait(`!StarportWorldDock.isEmbedVisible() && ${canvas}.width === 0`, 'The computer suspends the existing iframe');
    await evaluate(`${world}.deferThemeStorage = true; StarportTheme.set('deep-space');`);
    assert.equal(await evaluate(scene + '.state.theme'), 'sea');
    assert.equal(await evaluate(world + '.StarportTheme.theme'), 'sea');
    await evaluate(`${world}.revealThemes = []; StarportWorldDock.open('split');`);
    await wait(world + '.revealThemes.length > 0');
    assert.equal(await evaluate(world + '.revealThemes[0]'), 'deep-space');
    assert.equal(await evaluate(scene + ' === originalWorld'), true);
  });
