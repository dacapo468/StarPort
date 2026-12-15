import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Edge keeps the deepest working call visible above completed descendants in both cards', {
  skip: !existsSync(edge), timeout: 45000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-working-depth-'));
  const hub = createHub({ dataDir: join(dir, 'data'), pluginDir: join(dir, 'plugins'), port: 0,
    mobilePort: 0, muteAlerts: true, registry: { list: async () => [] } });
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  });
  browser = await startEdge(join(dir, 'profile'));
  await browser.viewport(390, 850, true);
  await browser.call('Page.navigate', { url: 'http://127.0.0.1:' + await hub.listen() });
  await browser.wait('document.readyState === "complete" && StarportWorkflows.status === "ready"');
  await browser.evaluate(`(() => {
    applyLanguage('zh');
    const host = document.createElement('div');
    document.body.append(host);
    const started = new Date().toISOString();
    const chain = Array.from({ length: 8 }, (_, index) => ({
      key: 'call-' + (index + 1), callId: 'call-' + (index + 1),
      parentCallId: index ? 'call-' + index : null,
      companionId: 'worker', companionName: '里维', provider: 'codex',
      status: index < 6 ? 'running' : 'done', started
    }));
    window.inspectWorkingCalls = (mode, workingDepth, fork) => {
      chain[5].status = workingDepth === 6 ? 'running' : 'done';
      chain[7].status = workingDepth === 8 ? 'running' : 'done';
      const steps = fork ? [...chain, { ...chain[7], key: 'side', callId: 'side', parentCallId: 'call-4' }] : chain;
      const message = { id: mode, chat_id: 'test-chat', status: 'running', created: started };
      let card;
      if (mode === 'direct') {
        const author = { name: '艾尔文' };
        message.companionCalls = steps.map(step => ({
          id: step.callId, status: step.status === 'running' ? 'running' : 'complete', details: { workflowRun: {
            id: step.callId, kind: 'call', status: step.status, parentCallId: step.parentCallId, steps: [step]
          } }
        }));
        card = StarportWorkflows.directCallCard(message, author, [StarportWorkflows.directCallList(message, author)]);
      } else {
        message.details = { workflowRun: {
          id: 'collaboration', kind: 'collab', collabEngine: 'orchestrate', status: 'running', started, steps
        } };
        card = StarportWorkflows.renderCard(message);
      }
      host.replaceChildren(card);
      return [...card.querySelectorAll('[data-call-depth] > [data-call-id]')]
        .filter(row => row.getClientRects().length)
        .map(row => ({ id: row.dataset.callId, depth: Number(row.parentElement.dataset.callDepth),
          label: row.querySelector('.wf-call-depth')?.textContent, left: row.parentElement.getBoundingClientRect().left }));
    };
  })()`);

  for (const mode of ['direct', 'collaboration']) {
    await t.test(mode, async () => {
      const inspect = (depth, fork = false) => browser.evaluate(`inspectWorkingCalls('${mode}', ${depth}, ${fork})`);
      const rows = await inspect(6);
      assert.deepEqual(rows.map(row => row.depth), [1, 2, 6, 8]);
      assert.match(rows[2].label, /第\s*6\s*层/);
      assert.match(rows[3].label, /第\s*8\s*层/);
      assert.equal(rows[2].left, rows[3].left);
      assert.equal(new Set(rows.map(row => row.left)).size, 3);
      assert.deepEqual((await inspect(5)).map(row => row.depth), [1, 2, 5, 8]);
      assert.deepEqual((await inspect(8)).map(row => row.depth), [1, 2, 8]);
      assert.deepEqual((await inspect(6, true)).map(row => row.id), ['call-1', 'call-2', 'call-4', 'call-6', 'call-8', 'side']);
    });
  }
  assert.deepEqual(browser.errors, []);
});
