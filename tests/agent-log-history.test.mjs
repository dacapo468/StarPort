import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, realpath, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { agentLogHistory } from '../src/agent-log-history.mjs';

const iso = '2026-12-11T08:00:00.000Z';
const time = Date.parse(iso);
const part = text => ({ type: 'text', text });

async function fixture(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'starport-agent-logs-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const roots = Object.fromEntries(['kimiHome', 'kimiLegacyHome', 'qwenHome', 'copilotHome'].map(key => [key, join(home, key)]));
  return { ...roots, home, history: agentLogHistory(roots) };
}

async function write(path, rows, suffix = '') {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n' + suffix);
}

const copilot = (sessionId, tail, context = {}) => [
  { type: 'session.start', timestamp: iso, data: { sessionId, context } }, ...tail,
];

test('Kimi Code imports main wire text once and filters snapshots, injections, agent logs and credentials', async t => {
  const f = await fixture(t), dir = join(f.kimiHome, 'sessions', 'wd_demo_abc', 'session_native-kimi');
  const wire = join(dir, 'agents', 'main', 'wire.jsonl');
  await write(wire, [
    { type: 'metadata', created_at: time }, { type: 'config.update', cwd: '/Example/Kimi', systemPrompt: 'hidden-system' },
    { type: 'turn.prompt', origin: { kind: 'user' }, input: [part('Ask about the workspace')], time },
    { type: 'context.append_message', message: { role: 'user', content: [part('duplicate prompt')] } },
    { type: 'context.append_message', message: { role: 'user', origin: { kind: 'injection' }, content: [part('hidden injection')] } },
    { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'think', think: 'hidden reasoning' } } },
    { type: 'context.append_loop_event', event: { type: 'content.part', part: part('stream fragment') } },
    { type: 'context.append_loop_event', agentId: 'agent-0', event: { type: 'content.part', part: part('hidden agent') } },
    { type: 'context.append_message', time: time + 2, message: { role: 'assistant', content: [part('Answer api_key="hello secret value"'), { type: 'image', data: 'hidden attachment' }] } },
    { type: 'turn.ended', reason: 'completed' },
    { type: 'turn.prompt', origin: { kind: 'user' }, input: [part('Another question')], time: time + 3 },
    { type: 'context.append_loop_event', time: time + 4, event: { type: 'content.part', part: part('Stream-only answer') } },
    { type: 'turn.ended', reason: 'completed' },
  ]);
  await write(join(dir, 'state.json'), [{ title: 'Kimi fixture', updatedAt: iso }]);
  await write(join(dir, 'agents', 'agent-0', 'wire.jsonl'), [{ type: 'turn.prompt', origin: { kind: 'user' }, input: [part('hidden file')] }]);
  await write(join(dir, 'context.jsonl'), [{ role: 'user', content: 'stale context' }]);
  const rows = await f.history.kimi.list({ search: 'example/kimi' });
  assert.equal(rows.data.length, 1);
  const [summary] = rows.data;
  assert.match(summary.id, /^kimi-[a-f0-9]{64}$/);
  assert.equal(summary.title, 'Kimi fixture');
  assert.equal(summary.created, iso);
  assert.equal(summary.updated, iso);
  assert.deepEqual(await f.history.kimi.list({ exclude: new Set(['native-kimi']) }), { data: [], nextCursor: null });
  assert.deepEqual(await f.history.kimi.list({ exclude: new Set(['session_native-kimi']) }), { data: [], nextCursor: null });
  const source = await f.history.kimi.read(summary.id);
  assert.deepEqual(source.messages.map(row => [row.role, row.content, row.status]), [
    ['user', 'Ask about the workspace', 'complete'], ['assistant', 'Answer api_key=[已隐藏]', 'complete'],
    ['user', 'Another question', 'complete'], ['assistant', 'Stream-only answer', 'complete'],
  ]);
  assert.ok(source.messages.every(row => row.details.source.provider === 'kimi'));
  assert.equal((await f.history.kimi.list()).data[0].id, summary.id);
});

test('Kimi legacy supports TurnBegin wires and old flat context files', async t => {
  const f = await fixture(t), workdir = join(f.kimiLegacyHome, 'sessions', 'legacy-hash');
  const event = (type, payload) => ({ timestamp: time / 1000, message: { type, payload } });
  await write(join(workdir, 'old-wire', 'wire.jsonl'), [
    { type: 'metadata', protocol_version: '1.9' }, event('TurnBegin', { user_input: 'Legacy question' }),
    event('ContentPart', { type: 'think', think: 'private' }), event('ContentPart', part('Old ')),
    event('ContentPart', part('reply')), event('TurnEnd', {}),
  ]);
  await write(join(workdir, 'old-context.jsonl'), [
    { role: '_system_prompt', content: 'system-only' }, { role: 'user', content: [part('Context question')] },
    { role: 'user', content: [part('<system>CHECKPOINT 0</system>')] },
    { role: 'user', content: [part('<system-reminder>Injected reminder</system-reminder>')] },
    { role: 'tool', content: 'private tool output' }, { role: 'assistant', content: [part('Context answer')] },
  ]);
  const { data } = await f.history.kimi.list();
  assert.equal(data.length, 2);
  for (const [title, expected] of [['Legacy question', 'Old reply'], ['Context question', 'Context answer']]) {
    const { id } = data.find(row => row.title === title);
    assert.deepEqual((await f.history.kimi.read(id)).messages.map(row => row.content), [title, expected]);
  }
});

test('Qwen imports the active UUID chain and filters sidechains, thoughts and tool data', async t => {
  const f = await fixture(t), id = 'qwen-native', dir = join(f.qwenHome, 'projects', 'workspace', 'chats', 'archive');
  const row = (uuid, parentUuid, type, extra = {}) => ({ uuid, parentUuid, type, sessionId: id, cwd: '/Qwen/Project', timestamp: iso, ...extra });
  await write(join(dir, `${id}.jsonl`), [
    row('q', null, 'user', { provenance: 'real_user', systemPayload: { displayText: 'User question' }, message: { parts: [{ text: 'hidden expanded prompt' }] } }),
    row('old', 'q', 'assistant', { message: { parts: [{ text: 'abandoned branch' }] } }),
    row('rewind', 'q', 'system', { subtype: 'rewind' }),
    row('a', 'rewind', 'assistant', { provenance: 'assistant_output', message: { parts: [
      { text: 'hidden thinking', thought: true }, { functionCall: { args: 'private tool inputs' } }, { text: 'Visible answer' },
    ] } }),
    row('tool', 'a', 'tool_result', { message: { parts: [{ functionResponse: { response: 'secret output' } }] } }),
    row('sub', 'old', 'assistant', { agentId: 'explore-1', isSidechain: true, message: { parts: [{ text: 'hidden sidechain' }] } }),
    row('title', 'tool', 'system', { subtype: 'custom_title', systemPayload: { customTitle: 'Qwen fixture' } }),
  ]);
  await write(join(dir, 'child.jsonl'), [
    { type: 'system', subtype: 'parent_session', systemPayload: { parentSessionId: id } },
    { type: 'user', message: { parts: [{ text: 'child prompt' }] } },
  ]);
  const { data } = await f.history.qwen.list({ archived: true });
  assert.equal(data.length, 1);
  assert.equal(data[0].title, 'Qwen fixture');
  assert.equal(data[0].workspace, '/Qwen/Project');
  assert.deepEqual((await f.history.qwen.read(data[0].id)).messages.map(row => row.content), ['User question', 'Visible answer']);
  assert.deepEqual((await f.history.qwen.list({ exclude: new Set([id]) })).data, []);
});

test('Copilot imports display text, handles duplicate messages and enforces preview limits', async t => {
  const f = await fixture(t), id = 'copilot-native', dir = join(f.copilotHome, 'session-state', id);
  const rows = copilot(id, [
    { type: 'session.title_changed', data: { title: 'Copilot fixture' } },
    { type: 'user.message', data: { source: 'user', content: 'User text', transformedContent: 'hidden transformed text', attachments: [{ path: 'private attachment' }] } },
    { type: 'assistant.reasoning', data: { content: 'hidden reasoning' } },
    { type: 'assistant.message', agentId: 'sub-1', data: { content: 'hidden subtask' } },
    { type: 'assistant.message', data: { messageId: 'reply', content: 'x'.repeat(6001) + ' ghp_abcdefghijklmnopqrstuvwxyz' } },
    { type: 'assistant.message', data: { messageId: 'reply', content: 'duplicate' } },
    ...Array.from({ length: 12 }, (_, i) => ({ type: 'assistant.message', data: { content: `Reply ${i}` } })),
  ], { cwd: '/Copilot/Project' });
  await write(join(dir, 'events.jsonl'), rows);
  const { data: [summary] } = await f.history.copilot.list();
  const preview = await f.history.copilot.read(summary.id, { preview: true });
  assert.equal(summary.title, 'Copilot fixture');
  assert.equal(summary.workspace, '/Copilot/Project');
  assert.equal(preview.partial, true);
  assert.equal(preview.messages.length, 12);
  assert.equal(preview.messages[1].content.length, 6000);
  const full = await f.history.copilot.read(summary.id);
  assert.equal(full.messages.length, 14);
  assert.match(full.messages[1].content, /\[已隐藏凭据\]$/);
  assert.deepEqual((await f.history.copilot.list({ exclude: new Set([id]) })).data, []);
});

test('Copilot uses the last visible message time before the file modification time', async t => {
  const f = await fixture(t), root = join(f.copilotHome, 'session-state');
  const start = '2023-01-01T00:00:00.000Z';
  const lastReply = '2023-01-02T00:00:00.000Z';
  const copied = new Date('2026-12-15T00:00:00.000Z');
  const oldLog = join(root, 'old', 'events.jsonl');
  await write(oldLog, [
    { type: 'session.start', timestamp: start, data: { sessionId: 'old' } },
    { type: 'user.message', timestamp: start, data: { content: 'Old question' } },
    { type: 'assistant.message', timestamp: lastReply, data: { content: 'Old answer' } },
    { type: 'assistant.reasoning', timestamp: iso, data: { content: 'Hidden reasoning' } },
  ]);
  await utimes(oldLog, copied, copied);

  const undatedLog = join(root, 'undated', 'events.jsonl');
  await write(undatedLog, copilot('undated', [
    { type: 'user.message', data: { content: 'Undated question' } },
  ]));
  const modified = new Date('2024-01-01T00:00:00.000Z');
  await utimes(undatedLog, modified, modified);

  const { data } = await f.history.copilot.list();
  assert.deepEqual(data.map(({ title, updated }) => [title, updated]), [
    ['Undated question', modified.toISOString()], ['Old question', lastReply],
  ]);
  const old = await f.history.copilot.read(data[1].id);
  assert.equal(old.created, start);
  assert.equal(old.updated, lastReply);
  assert.equal((await f.history.copilot.read(data[0].id)).updated, modified.toISOString());
});

test('listing pages are stable and damaged or oversized logs cannot be imported', async t => {
  const f = await fixture(t), root = join(f.copilotHome, 'session-state');
  const user = { type: 'user.message', timestamp: iso, data: { content: 'Page fixture' } };
  for (let i = 0; i < 31; i++) await write(join(root, `s${i}`, 'events.jsonl'), copilot(`s${i}`, [user]));
  await write(join(root, 'torn', 'events.jsonl'), copilot('torn', [user]), '{"type":');
  await write(join(root, 'bad', 'events.jsonl'), copilot('bad', [user]), 'broken\n{}\n');
  const oversized = join(root, 'oversized', 'events.jsonl');
  await write(oversized, copilot('oversized', [user]));
  await truncate(oversized, 32 * 1024 * 1024 + 1);
  const first = await f.history.copilot.list(), second = await f.history.copilot.list({ cursor: first.nextCursor });
  assert.equal(first.data.length, 30);
  assert.equal(second.nextCursor, null);
  assert.equal(second.data.length, 2);
  assert.equal(new Set([...first.data, ...second.data].map(row => row.id)).size, 32);
  await assert.rejects(f.history.copilot.list({ cursor: '../30' }), /搜索条件无效/);
  await assert.rejects(f.history.copilot.read('../events.jsonl'), /对话标识无效/);
  const candidates = await f.history.copilot.list({ exclude: new Set(Array.from({ length: 31 }, (_, i) => `s${i}`)) });
  const [torn] = candidates.data;
  assert.equal((await f.history.copilot.read(torn.id, { preview: true })).partial, true);
  await assert.rejects(f.history.copilot.read(torn.id), /尚不完整/);
});

test('Copilot honors snapshot rewinds and excludes detached child sessions', async t => {
  const f = await fixture(t), root = join(f.copilotHome, 'session-state');
  await write(join(root, 'root', 'events.jsonl'), copilot('root', [
    { id: 'keep', type: 'user.message', data: { content: 'Kept prompt' } },
    { id: 'old-q', type: 'user.message', data: { content: 'Old prompt' } },
    { id: 'old-a', type: 'assistant.message', data: { content: 'Old answer' } },
    { type: 'session.snapshot_rewind', data: { upToEventId: 'old-q' } },
    { type: 'assistant.message', data: { content: 'New answer' } },
  ]));
  const child = copilot('child', [{ type: 'user.message', data: { content: 'Detached prompt' } }]);
  child[0].data.detachedFromSpawningParentSessionId = 'root';
  await write(join(root, 'child', 'events.jsonl'), child);
  const { data } = await f.history.copilot.list();
  assert.equal(data.length, 1);
  assert.deepEqual((await f.history.copilot.read(data[0].id)).messages.map(row => row.content), ['Kept prompt', 'New answer']);
});

test('directories, files and hard links cannot redirect discovery or a previously listed ID', async t => {
  const f = await fixture(t), root = join(f.copilotHome, 'session-state'), outside = join(f.home, 'elsewhere');
  const user = { type: 'user.message', data: { content: 'External content' } };
  await write(join(outside, 'events.jsonl'), copilot('valid', [user]));
  const candidate = join(root, 'valid', 'events.jsonl');
  await write(candidate, copilot('valid', [user]));
  const { data: [valid] } = await f.history.copilot.list();
  await rm(candidate);
  await link(join(outside, 'events.jsonl'), candidate);
  await symlink(outside, join(root, 'redirect'), 'junction');
  assert.deepEqual(await f.history.copilot.list(), { data: [], nextCursor: null });
  await assert.rejects(f.history.copilot.read(valid.id), /未找到/);
  const redirectedRoot = join(f.home, 'redirected-home');
  await symlink(f.copilotHome, redirectedRoot, 'junction');
  assert.deepEqual((await agentLogHistory({ copilotHome: redirectedRoot }).copilot.list()).data, []);
});
