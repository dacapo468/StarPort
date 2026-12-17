import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PROVIDER_IDS } from '../src/provider-ids.mjs';
import { createHub } from '../src/server.mjs';

test('history scan goes through a separate model desk for every import source and never auto-confirms', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-scan-api-'));
  const calls = [];
  const hub = createHub({
    dataDir: dir, port: 0, mobilePort: 0,
    registry: {
      list: async () => [], resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {}
    },
    implementations: {
      async codex({ prompt, options, emit, contextTools, session, ephemeral }) {
        calls.push({ prompt, options, contextTools, session, ephemeral });
        const evidence = prompt.match(/采样记录第\d+组统一使用秒为单位/)?.[0];
        const text = JSON.stringify([{ kind: 'knowledge', scope: 'project', title: evidence, content: evidence, evidence }]);
        emit({ type: 'replace', text });
        emit({ type: 'final-answer', text });
      }
    }
  });
  t.after(async () => {
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const project = hub.store.workbench.create({ name: 'Sampling', workspace: dir, manual_review: false });
  const sources = [...PROVIDER_IDS, 'acp-fixture'];
  const created = new Date().toISOString();
  const imports = sources.map((provider, i) => {
    const evidence = '采样记录第' + i + '组统一使用秒为单位';
    const messages = [evidence, 'Assistant-only marker'].map((content, j) => ({
      role: j ? 'assistant' : 'user', content, created, status: 'complete', details: { source: { provider } }
    }));
    const { chatId } = hub.store.importHistory(provider, {
      id: 'sample', title: 'Sample', messages, created, updated: created
    }, null, { workbench: true, projectId: project.id });
    return { provider, chatId, evidence };
  });
  const url = 'http://127.0.0.1:' + await hub.listen() + '/api/workbench/memory-scan';
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const request = async (path = '', data) => {
    const res = await fetch(url + path, data ? { method: 'POST', headers, body: JSON.stringify(data) } : { headers });
    const body = await res.json();
    assert.ok(res.ok, JSON.stringify(body));
    return body;
  };
  assert.equal((await fetch(url + '/chats')).status, 401);
  const chatIds = imports.map(row => row.chatId);
  assert.deepEqual(new Set((await request('/chats')).items.map(row => row.id)), new Set(chatIds));
  const scan = async () => {
    let job = await request('', { chatIds, model: { provider: 'codex', model: 'scan-fixture' } });
    for (let i = 0; job.status === 'running' && i < 500; ++i) {
      await delay(20);
      job = await request();
    }
    assert.equal(job.status, 'completed', JSON.stringify(job));
    assert.equal(job.failed, 0, JSON.stringify(job));
    return job;
  };
  assert.equal((await scan()).created, sources.length);
  const memory = hub.store.memory;
  assert.equal(memory.list({ view: 'confirmed' }).total, 0);
  const candidates = memory.list({ view: 'candidate' }).items;
  assert.equal(candidates.length, sources.length);
  for (const { provider, chatId, evidence } of imports) {
    const row = candidates.find(item => item.source_chat === chatId);
    assert.equal(row.source_provider, provider);
    assert.equal(row.project_id, project.id);
    assert.equal(row.evidence, evidence);
    assert.equal(hub.store.messageById(chatId, row.source_message).content, evidence);
  }
  assert.equal((await scan()).skipped, sources.length);
  assert.equal(calls.length, sources.length);
  for (const call of calls) {
    assert.doesNotMatch(call.prompt, /Assistant-only marker/);
    assert.equal(call.options.model, 'scan-fixture');
    assert.equal(call.options.sandbox, 'read-only');
    assert.ok(call.ephemeral && !call.contextTools && !call.session);
  }
});
