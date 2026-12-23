import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';
import { publisher } from './fixtures/workshop.mjs';

test('Workshop queues more installs while others download, and one failure does not hold up the rest', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-workshop-queue-'));
  const p = publisher();
  const item = (id, options) => p.release({ id, ...options });
  const items = [item('alpha'), item('bravo'), item('charlie'), item('delta'),
    item('echo', { dependencies: { delta: '^1.0.0' } }), item('foxtrot')];
  const requests = [], downloads = new Map();
  let hub, browser, finished = false;
  t.after(async () => {
    // The page keeps starting queued installs until it closes, so later downloads must fail too.
    finished = true;
    for (const { reject } of downloads.values()) reject(Error('Test finished'));
    try { await browser?.close(); }
    finally {
      try { await hub?.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), muteAlerts: true,
    registry: { list: async () => [], resolve: () => null },
    workshopOptions: { managed: true, autoRefresh: false, publicKeys: p.keys, initialCatalog: p.catalog(items), mirror: '',
      fetcher: async url => {
        const target = items.find(entry => entry.url === url.href);
        if (!target || finished) throw Error('Offline fixture');
        requests.push(target.id);
        const gate = Promise.withResolvers();
        downloads.set(target.id, gate);
        await gate.promise;
        return new Response(p.packets.get('/packages/' + target.sha256 + '.zip'));
      } } });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  browser = await startEdge(join(dir, 'edge'));
  const { call, click, evaluate, wait } = browser;
  await browser.viewport(1440, 1000);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port });
  await wait('typeof state !== "undefined" && state.loaded && !!globalThis.StarportWorkshop && !!globalThis.StarportAgentsRoom');
  await evaluate("applyLanguage('zh'); document.querySelector('.first-theme-dialog [data-theme-choice]')?.click()");

  const selector = (id, action = 'install') => `[data-workshop-focus="${action}:${id}"]`;
  const row = async id => evaluate(`(() => {
    const row = document.querySelector('${selector(id, 'details')}').closest('.workshop-item');
    const button = row.querySelector(':scope > .sp-btn');
    return { label: button?.textContent, disabled: button?.disabled, meta: row.querySelector('.workshop-meta').textContent };
  })()`);
  const started = (...ids) => until(() => ids.every(id => requests.includes(id)), 'Not started: ' + ids + ' / ' + requests);
  const installed = id => wait(`document.querySelector('${selector(id, 'details')}')?.closest('.workshop-item')
    .querySelector('.workshop-meta').textContent.includes('已安装')`);
  const queued = async id => {
    const { label, disabled, meta } = await row(id);
    assert.deepEqual([label, disabled], ['取消排队', false]);
    assert.match(meta, /排队中…/);
  };

  const install = async id => {
    await click(selector(id));
    await wait("$('#agent-desk-dialog').open");
    await click('#agent-desk-dialog .dialog-footer [type=submit]');
    await wait("!$('#agent-desk-dialog').open");
  };

  await click('#sidebar-workshop-btn');
  await wait(`!!document.querySelector('${selector('alpha')}')`);
  await install('alpha');
  await started('alpha');
  assert.equal((await row('alpha')).disabled, true);
  assert.match((await row('alpha')).meta, /正在下载…/);
  for (const id of ['bravo', 'charlie', 'delta', 'echo', 'foxtrot']) {
    assert.deepEqual([(await row(id)).label, (await row(id)).disabled], ['安装', false], id);
  }

  await install('bravo');
  await started('bravo');
  for (const id of ['charlie', 'delta', 'echo']) {
    await install(id);
    await queued(id);
  }
  assert.equal(await evaluate("$('#workshop-refresh').disabled && $('#workshop-source').disabled"), true);

  // A double-click keeps the item queued; a deliberate click takes it out.
  await evaluate(`document.querySelector('${selector('charlie')}').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))`);
  await queued('charlie');
  await click(selector('charlie'));
  assert.deepEqual([(await row('charlie')).label, (await row('charlie')).disabled], ['安装', false]);
  await install('charlie');
  await queued('charlie');

  await install('foxtrot');
  await queued('foxtrot');
  assert.deepEqual(requests, ['alpha', 'bravo']);

  // Closing the Workshop does not stop the queue.
  await click('#settings-done');
  downloads.get('alpha').resolve();
  await started('delta');
  await click('#sidebar-workshop-btn');
  await installed('alpha');
  await queued('echo');

  // Echo needs Delta, so the free slot goes to the next item instead.
  downloads.get('bravo').resolve();
  await started('charlie');
  await installed('bravo');
  await queued('echo');
  await queued('foxtrot');

  downloads.get('charlie').reject(Error('Fixture download interrupted'));
  await started('foxtrot');
  await wait(`document.querySelector('${selector('charlie')}')?.textContent === '重试'`);
  downloads.get('delta').resolve();
  await started('echo');
  downloads.get('foxtrot').resolve();
  downloads.get('echo').resolve();
  for (const id of ['delta', 'echo', 'foxtrot']) await installed(id);

  assert.deepEqual(items.map(({ id }) => [id, !!hub.workshop.get(id).installed]), [['alpha', true], ['bravo', true],
    ['charlie', false], ['delta', true], ['echo', true], ['foxtrot', true]]);
  assert.equal(await evaluate("document.querySelectorAll('.workshop-error').length"), 1);
  await wait("!$('#workshop-refresh').disabled && !$('#workshop-source').disabled");
  await install('charlie');
  await until(() => requests.filter(id => id === 'charlie').length === 2, 'Retry did not start');
  downloads.get('charlie').resolve();
  await installed('charlie');
  assert.deepEqual(browser.errors, []);
});
