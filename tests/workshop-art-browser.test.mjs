import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Little Planet opens without images, remains interactive in four themes, and recovers on retry',
  { skip: !existsSync(edge), timeout: 60_000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-workshop-art-browser-'));
    const registry = { list: async () => [], resolve: () => null, record() {} };
    const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, muteAlerts: true,
      seedBuiltinWorkbenchCompanions: true, registry });
    let browser;
    t.after(async () => {
      try { await browser?.close(); }
      finally {
        try { await hub.close(); }
        finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
      }
    });
    const origin = 'http://127.0.0.1:' + await hub.listen();
    assert.deepEqual((await hub.plugins.queue).failed, []);
    browser = await startEdge(join(dir, 'profile'));
    const { call, evaluate, wait, click } = browser;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      if (location.pathname === '/world/') {
        const nativeFetch = window.fetch.bind(window);
        window.artInstalls = [];
        window.availableArt = new Set();
        window.fetch = async (resource, options) => {
          const url = new URL(resource, location.origin);
          if (url.pathname === '/api/world/art') {
            const request = JSON.parse(options.body);
            artInstalls.push(request);
            if (request.retry) for (const id of request.ids) availableArt.add(id);
            return Response.json({installed: [...availableArt]});
          }
          const response = await nativeFetch(resource, options);
          if (url.pathname === '/api/world/state' && response.ok) {
            return Response.json({...await response.json(), worldArt: [...availableArt]});
          }
          return response;
        };
        import('/world/scenes/living-room.js').then(({ LivingRoomScene }) => {
          const render = LivingRoomScene.prototype.render;
          LivingRoomScene.prototype.render = function (...args) {
            window.testRoomScene = this;
            return render.apply(this, args);
          };
        });
      }
    ` });
    await call('Page.navigate', { url: origin + '/world/' });
    await wait('document.querySelector("#world-canvas")?.dataset.ready === "true"');
    await wait('!document.querySelector("#world-first-entry-hint").hidden && !document.querySelector("#world-art-retry").hidden');
    assert.equal(await evaluate('testRoomScene.companions.length'), 0);
    assert.equal(await evaluate('testRoomScene.context.assets.has("living_room_floor_topdown")'), false);
    assert.deepEqual(await evaluate('artInstalls.flatMap(request => request.ids).sort()'), ['planet-navigator-male', 'planet-room']);
    await click('#world-first-entry-hint button');
    for (const theme of ['sea', 'port', 'deep-space', 'light']) {
      const actual = await evaluate(`StarportTheme.set(${JSON.stringify(theme)}).then(() => document.documentElement.dataset.theme)`);
      assert.equal(actual, theme);
      assert.equal(await evaluate('getComputedStyle(document.querySelector("#world-art-status")).display'), 'flex');
    }
    await click('#build-btn');
    await wait('document.querySelector("#build-btn").getAttribute("aria-pressed") === "true"');
    await click('#build-btn');
    await click('#world-art-retry');
    await wait('testRoomScene.context.assets.has("living_room_floor_topdown")');
    await wait('testRoomScene.context.assets.has("protagonist_idle")');
    assert.equal(await evaluate('document.querySelector("#world-art-status").hidden'), true);

    assert.equal(hub.store.activateWorldCompanion({ provider: 'codex' }), true);
    await evaluate(`window.testChannel = new BroadcastChannel('starport-world');
      testChannel.postMessage({ type: 'roster-changed' });`);
    await wait('testRoomScene.companions.length === 1');
    await wait('artInstalls.some(request => request.ids.includes("planet-hug-male-gpt"))');
    await wait('!document.querySelector("#world-art-retry").hidden');
    assert.equal(await evaluate('testRoomScene.context.assets.has("gpt_idle")'), false);
    await click('#world-art-retry');
    await wait('testRoomScene.context.assets.has("gpt_idle") && testRoomScene.context.assets.has("gpt_tietie_c2")');

    await evaluate(`localStorage.setItem('starport-world-2d-player', 'navigator-female');
      dispatchEvent(new Event('starport-player-skins-changed'));`);
    await wait('artInstalls.some(request => request.ids.includes("planet-hug-female-gpt"))');
    await wait('!document.querySelector("#world-art-retry").hidden');
    await click('#world-art-retry');
    await wait('testRoomScene.context.assets.has("protagonist_female_gpt_tietie_c2")');
    assert.equal(await evaluate('testRoomScene.context.assets.has("gpt_tietie_c2")'), false);
    assert.deepEqual(browser.errors, []);
  });
