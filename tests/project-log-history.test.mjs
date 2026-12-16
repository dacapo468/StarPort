import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { appendFile, link, mkdir, mkdtemp, open, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { projectLogHistory } from '../src/project-log-history.mjs';

const started = '2026-07-01T10:00:00.000Z';
const later = '2026-07-01T10:01:00.000Z';
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'starport-project-log-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const roots = Object.fromEntries(['codebuddy', 'qoder', 'qodercn', 'grok'].map(id => [id, join(base, id)]));
  return { base, roots, histories: projectLogHistory({ roots }) };
}

async function write(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

function buddy(role, text, extras = {}) {
  return {
    type: 'message', role, cwd: '/synthetic/codebuddy', timestamp: Date.parse(started),
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }], ...extras,
  };
}

function qoder(role, content, extras = {}) {
  return { type: role, cwd: '/synthetic/qoder', timestamp: started, message: { role, content }, ...extras };
}

const textBlock = text => ({ type: 'text', text });

function grok(id, sessionUpdate, content, meta = {}, extras = {}) {
  return {
    timestamp: Date.parse(started) / 1000, method: 'session/update',
    params: { sessionId: id, update: { sessionUpdate, content }, _meta: meta },
    ...extras,
  };
}

async function grokSession(root, nativeId, events, fields = {}) {
  const path = join(root, '%2Fsynthetic%2Fgrok', nativeId);
  await write(join(path, 'summary.json'), JSON.stringify({
    info: { id: nativeId, cwd: '/synthetic/grok' }, created_at: started, updated_at: later, ...fields,
  }));
  await write(join(path, 'updates.jsonl'), jsonl(events));
  return path;
}

test('CodeBuddy reads Responses items and drops hidden records and credentials', async t => {
  const { roots, histories } = await fixture(t);
  const nativeId = 'synthetic-buddy-run';
  const path = join(roots.codebuddy, 'project', nativeId + '.jsonl');
  const original = jsonl([
    { type: 'ai-title', aiTitle: 'Auto title' },
    { type: 'custom-title', customTitle: 'Named thread', timestamp: Date.parse(later) },
    buddy('user', 'Hook output', { providerData: { skipRun: true } }),
    buddy('user', 'Compaction instruction', { providerData: { agent: 'compact' } }),
    buddy('assistant', 'Teammate response', { providerData: { isSidechain: true } }),
    buddy('user', '<system-reminder>private context</system-reminder>Visible question'),
    { type: 'reasoning', content: 'private reasoning' },
    { type: 'function_call', name: 'Write', arguments: 'never replay' },
    { type: 'function_call_result', output: 'private tool result' },
    buddy('assistant', 'Visible answer\n{"api_key":"arbitrary private value","ok":true}', {
      providerData: { authToken: 'private metadata' },
    }),
    { type: 'topic', topic: 'Low-priority title' },
  ]);
  await write(path, original);
  await write(join(roots.codebuddy, 'project', nativeId + '.meta.json'), '{"api_key":"private sidecar"}');
  await write(join(roots.codebuddy, 'project', 'hub-fragment.jsonl'), jsonl([buddy('user', 'Starport fragment')]));
  const { data, nextCursor } = await histories.codebuddy.list({ search: ' NAMED ' });
  const id = data[0].id;
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.notEqual(id, nativeId);
  assert.deepEqual(data, [{ id, title: 'Named thread', workspace: '/synthetic/codebuddy', created: started, updated: later }]);
  assert.equal(nextCursor, null);
  const full = await histories.codebuddy.read(id);
  assert.equal((await histories.codebuddy.list()).data.length, 1);
  assert.deepEqual(full.messages.map(({ role, content }) => [role, content]), [
    ['user', 'Visible question'], ['assistant', 'Visible answer\n{"api_key":"[已隐藏]","ok":true}'],
  ]);
  assert.deepEqual(full.messages[1].details, { source: { provider: 'codebuddy', type: 'message' } });
  assert.doesNotMatch(JSON.stringify(full), /private |never replay|Teammate|Compaction|synthetic-buddy-run/);
  assert.equal(await readFile(path, 'utf8'), original);
  assert.equal((await histories.codebuddy.list({ exclude: new Set([nativeId]) })).data.length, 0);
  assert.equal((await histories.codebuddy.list({ exclude: new Set([id]) })).data.length, 0);
  await assert.rejects(histories.codebuddy.read(nativeId), /标识无效/);
});

test('Qoder editions use distinct roots and ids with Claude-style message records', async t => {
  const { roots, histories } = await fixture(t);
  for (const provider of ['qoder', 'qodercn']) {
    await write(join(roots[provider], 'same-project', 'same-session.jsonl'), jsonl([
      { type: 'session_meta', sessionId: 'same-session', cwd: '/synthetic/qoder', timestamp: started },
      { type: 'ai-title', sessionId: 'same-session', aiTitle: provider + ' title' },
      qoder('user', provider + ' question'),
      qoder('assistant', [textBlock('visible'), { type: 'thinking', text: 'hidden thought' },
        { type: 'tool_use', input: 'private command' }, textBlock('reply')], { timestamp: later }),
      qoder('user', [{ type: 'tool_result', content: [textBlock('hidden result')] }]),
      qoder('assistant', [textBlock('foreign child')], { sessionId: 'other-session' }),
      qoder('assistant', [textBlock('inline child')], { parentToolUseId: 'child-call' }),
      qoder('assistant', 'summary', { isCompactSummary: true }),
    ]));
    await write(join(roots[provider], 'same-project', 'agent-child.jsonl'), jsonl([qoder('user', 'child file')]));
    await write(join(roots[provider], 'same-project', 'same-session', 'subagents', 'other-child.jsonl'),
      jsonl([qoder('user', 'nested file')]));
    await write(join(roots[provider], 'same-project', 'sidechain.jsonl'), jsonl([
      { type: 'session_meta', data: { content: { session_type: 'subagent' } } }, qoder('user', 'hidden child'),
    ]));
  }
  const [intl, cn] = await Promise.all([histories.qoder.list(), histories.qodercn.list()]);
  assert.equal(intl.data.length, 1);
  assert.equal(cn.data.length, 1);
  assert.notEqual(intl.data[0].id, cn.data[0].id);
  const result = await histories.qodercn.read(cn.data[0].id, { preview: true });
  assert.equal(result.title, 'qodercn title');
  assert.equal(result.updated, later);
  assert.equal(result.partial, false);
  assert.deepEqual(result.messages.map(row => row.content), ['qodercn question', 'visible\n\nreply']);
  assert.equal(result.messages[1].details.source.provider, 'qodercn');
  await assert.rejects(histories.qoder.read(cn.data[0].id), /未找到/);
  assert.equal((await histories.qoder.list({ exclude: new Set(['same-session']) })).data.length, 0);
  assert.equal((await histories.qodercn.list({ search: '/synthetic/QODER' })).data.length, 1);
});

test('Grok reads summary and joins visible ACP chunks across non-message updates', async t => {
  const { roots, histories } = await fixture(t);
  const nativeId = 'synthetic-grok';
  const sessionPath = await grokSession(roots.grok, nativeId, [
    grok(nativeId, 'user_message_chunk', textBlock('排查'), { promptIndex: 0 }),
    grok(nativeId, 'user_message_chunk', textBlock('一下'), { promptIndex: 0 }),
    grok(nativeId, 'agent_message_chunk', textBlock('回答 xai-'), { promptId: 'one' }),
    grok(nativeId, 'agent_thought_chunk', textBlock('hidden thought')),
    grok(nativeId, 'tool_call', textBlock('hidden tool')),
    grok('foreign-child', 'agent_message_chunk', textBlock('hidden child')),
    grok(nativeId, 'agent_message_chunk', [{ type: 'image', data: 'hidden image' },
      textBlock('abcdefghijklmnopqrstuvwxyz')], { promptId: 'one' }),
    grok(nativeId, 'agent_message_chunk', textBlock(' New reply'), { promptId: 'two' }, {
      timestamp: Date.parse(later), method: '_x.ai/session/update',
    }),
    grok(nativeId, 'turn_completed', undefined, {}, { method: '_x.ai/session/update' }),
    grok(nativeId, 'user_message_chunk', textBlock('Follow-up'), { promptIndex: 1 }, {
      timestamp: undefined,
      params: {
        sessionId: nativeId, _meta: { agentTimestampMs: Date.parse(later) },
        update: { sessionUpdate: 'user_message_chunk', _meta: { promptIndex: 1 }, content: textBlock('Follow-up') },
      },
    }),
  ], { generated_title: 'Pinned', session_summary: 'Fallback', session_kind: 'fork', parent_session_id: 'parent' });
  await write(join(sessionPath, 'chat_history.jsonl'), jsonl([{ role: 'system', content: 'hidden system prompt' }]));
  for (const child of ['subagent', 'subagent_fork', 'subagent_resume']) {
    await grokSession(roots.grok, child, [grok(child, 'user_message_chunk', textBlock('hidden subtask'))], {
      session_kind: child,
    });
  }
  await grokSession(roots.grok, 'mismatched', [grok('mismatched', 'user_message_chunk', textBlock('hidden mismatch'))], {
    info: { id: 'other-native-id', cwd: '/synthetic/grok' },
  });
  await grokSession(roots.grok, 'invisible', [grok('invisible', 'user_message_chunk', textBlock('hidden conversation'))], {
    hidden: true,
  });
  const { data } = await histories.grok.list();
  assert.equal(data.length, 1);
  assert.deepEqual(data[0], { id: data[0].id, title: 'Pinned', workspace: '/synthetic/grok', created: started, updated: later });
  const full = await histories.grok.read(data[0].id);
  assert.deepEqual(full.messages.map(row => [row.role, row.content, row.created]), [
    ['user', '排查一下', started], ['assistant', '回答 [已隐藏凭据]', started],
    ['assistant', 'New reply', later], ['user', 'Follow-up', later],
  ]);
  assert.doesNotMatch(JSON.stringify(full), /hidden|synthetic-grok|abcdefghijklmnopqrstuvwxyz/);
  assert.equal((await histories.grok.list({ exclude: new Set([nativeId]) })).data.length, 0);
});

test('pagination, stable ids, and preview limits follow other local adapters', async t => {
  const { roots, histories } = await fixture(t);
  for (let i = 0; i < 33; i++) {
    const timestamp = new Date(Date.parse(started) + i * 1000).toISOString();
    const rows = Array.from({ length: 13 }, (_, index) => qoder(index === 0 ? 'user' : 'assistant',
      index === 1 ? 'x'.repeat(6001) : 'Thread ' + i, { timestamp }));
    await write(join(roots.qoder, 'project', 'session-' + i + '.jsonl'), jsonl(rows));
  }
  const first = await histories.qoder.list();
  const next = await histories.qoder.list({ cursor: first.nextCursor });
  assert.equal(first.data.length, 30);
  assert.equal(first.nextCursor, '30');
  assert.equal(next.data.length, 3);
  assert.equal(next.nextCursor, null);
  assert.equal(first.data[0].title, 'Thread 32');
  assert.equal(next.data.at(-1).title, 'Thread 0');
  const id = first.data[0].id;
  const preview = await histories.qoder.read(id, { preview: true });
  assert.equal(preview.partial, true);
  assert.equal(preview.messages.length, 12);
  assert.equal(preview.messages[1].content.length, 6000);
  assert.equal((await histories.qoder.read(id)).messages.length, 13);
  await appendFile(join(roots.qoder, 'project', 'session-32.jsonl'), jsonl([
    { type: 'custom-title', customTitle: 'Reloaded title', timestamp: later },
  ]));
  assert.deepEqual((await projectLogHistory({ roots }).qoder.list({ search: 'Reloaded' })).data.map(row => row.id), [id]);
  assert.equal((await histories.qoder.list()).data[0].title, 'Reloaded title');
  await assert.rejects(histories.qoder.list({ cursor: '03' }), /搜索条件无效/);
  await assert.rejects(histories.qoder.list({ archived: true }), /不区分归档/);
});

test('rejects oversized files, damaged logs, hard links and path-shaped ids', async t => {
  const { base, roots, histories } = await fixture(t);
  const path = join(roots.qoder, 'project', 'active.jsonl');
  const row = jsonl([qoder('user', 'One message')]);
  await write(path, row + '{"type":');
  const [{ id }] = (await histories.qoder.list()).data;
  assert.equal((await histories.qoder.read(id)).messages.length, 1);
  await writeFile(path, row + '{damaged}\n' + row);
  await assert.rejects(histories.qoder.read(id), /格式无法识别/);
  const file = await open(path, 'r+');
  try {
    await file.truncate(32 * 1024 * 1024 + 1);
  } finally {
    await file.close();
  }
  assert.deepEqual((await histories.qoder.list()).data, []);
  await assert.rejects(histories.qoder.read(id), /过大/);
  const outsidePath = join(base, 'outside.jsonl');
  await write(outsidePath, row);
  await rm(path);
  await link(outsidePath, path);
  assert.deepEqual((await histories.qoder.list()).data, []);
  await assert.rejects(histories.qoder.read(id), /普通文件/);
  for (const traversal of ['../outside', '..\\outside', '%2e%2e%2foutside', outsidePath]) {
    await assert.rejects(histories.qoder.read(traversal), /标识无效/);
  }
});

test('rejects linked roots, project folders and Grok session folders after replacement', async t => {
  const { base, roots, histories } = await fixture(t);
  const path = join(roots.qoder, 'project');
  await write(join(path, 'session.jsonl'), jsonl([qoder('user', 'One message')]));
  const [{ id }] = (await histories.qoder.list()).data;
  const outsideRoot = join(base, 'outside');
  const outside = join(outsideRoot, 'project');
  await mkdir(outsideRoot);
  await rename(path, outside);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(outsideRoot, roots.qodercn, type);
  await symlink(outside, path, type);
  assert.deepEqual((await histories.qoder.list()).data, []);
  assert.deepEqual((await histories.qodercn.list()).data, []);
  await assert.rejects(histories.qoder.read(id), /未找到/);

  const grokPath = await grokSession(roots.grok, 'grok-session', [
    grok('grok-session', 'user_message_chunk', textBlock('One message')),
  ]);
  const [grokRow] = (await histories.grok.list()).data;
  const grokOutside = join(base, 'grok-outside');
  await rename(grokPath, grokOutside);
  await symlink(grokOutside, grokPath, type);
  assert.deepEqual((await histories.grok.list()).data, []);
  await assert.rejects(histories.grok.read(grokRow.id), /未找到/);
  assert.ok(existsSync(join(grokOutside, 'updates.jsonl')));
});

test('rejects a symlink replacing a Grok summary or a project transcript', async t => {
  const { base, roots, histories } = await fixture(t);
  const nativeId = 'grok-session';
  const session = await grokSession(roots.grok, nativeId, [grok(nativeId, 'user_message_chunk', textBlock('Hi'))]);
  const summary = join(session, 'summary.json');
  const outside = join(base, 'metadata.json');
  await rename(summary, outside);
  try {
    await symlink(outside, summary, 'file');
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    t.skip('The filesystem requires permission for file symlinks');
    return;
  }
  assert.deepEqual((await histories.grok.list()).data, []);
  const path = join(roots.qoder, 'project', 'session.jsonl');
  const log = join(base, 'external.jsonl');
  await write(log, jsonl([qoder('user', 'Hi')]));
  await mkdir(dirname(path), { recursive: true });
  await symlink(log, path, 'file');
  assert.deepEqual((await histories.qoder.list()).data, []);
});
