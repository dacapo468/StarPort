import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { protocolHistory } from '../src/protocol-history.mjs';

const timestamp = Date.parse('2026-12-11T12:00:00.000Z');
const date = new Date(timestamp).toISOString();
const provider = 'acp-fixture';
const primary = 'native-primary';

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'starport-protocol-history-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const mcodeHome = join(root, 'minimax');
  const excludes = new Set();
  const store = { setting: (_, fallback) => store.registered ? [{ id: provider }] : fallback, nativeSessionIds: () => excludes, registered: true };
  return { root, mcodeHome, store, excludes };
}

async function mcodeFile(f, id, day = '11', records) {
  const dir = join(f.mcodeHome, 'v2', 'sessions', '2026', '12', day, `12-00-00-000-session_${Buffer.from(id).toString('base64url')}`);
  await mkdir(dir, { recursive: true });
  const outside = join(f.root, 'outside-do-not-open');
  const manifest = { schemaVersion: 1, sessionId: id, layout: 'v2-final-dated-session', createdAtMs: timestamp,
    updatedAtMs: timestamp, paths: { messages: outside } };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(outside, 'outside fixture');
  const path = join(dir, 'messages.jsonl');
  const input = records ?? [
    { message_id: 'msg-user', turn_id: 'turn-1', turn_config: { system_prompt: 'hidden prompt', model: { apiKey: 'raw model secret' } },
      message: { role: 'user', content: 'Visible question', timestamp } },
    { message_id: 'msg-worker', turn_id: 'turn-1', message: { role: 'assistant', subagentId: 'worker', content: 'hidden worker', timestamp } },
    { message_id: 'msg-compact', turn_id: 'turn-1', message: { role: 'user', archonCompaction: {}, content: 'hidden compaction', timestamp } },
    { message_id: 'msg-assistant', turn_id: 'turn-1', message: { role: 'assistant', timestamp,
      content: [{ type: 'thinking', thinking: 'hidden reasoning' }, { type: 'text', text: 'Visible reply api_key="secret value"' }] } },
    { message_id: 'msg-tool', turn_id: 'turn-1', message: { role: 'toolResult', content: 'hidden tool data', timestamp } },
  ];
  await writeFile(path, input.map(row => JSON.stringify(row)).join('\n') + '\n');
  return path;
}

async function mcodeIndex(f, rows) {
  const path = join(f.mcodeHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  await mkdir(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY, session_kind TEXT, visibility TEXT,
      parent_session_id TEXT, origin_cron_id TEXT, purpose TEXT, agent_name TEXT, archived INTEGER,
      title TEXT, workspace_dir TEXT, created_at_ms INTEGER, updated_at_ms INTEGER)`);
    const insert = db.prepare('INSERT INTO local_runtime_sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const row of rows) insert.run(row.id, row.kind ?? 'conversation', row.visibility ?? 'visible', row.parent ?? null,
      null, row.purpose ?? null, row.agent ?? 'minimax', row.archived ?? 0, row.title ?? 'MiniMax fixture', f.root, timestamp, timestamp);
  } finally { db.close(); }
  return path;
}

async function acpFixture(f, mode = 'normal') {
  const file = join(f.root, 'agent-fixture.mjs'), evidence = join(f.root, 'requests.jsonl');
  await writeFile(file, String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [log, mode, cwd] = process.argv.slice(2);
const send = frame => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...frame})+'\n');
const response = (id,result) => send({id,result});
const listRow = (id, title, extra={}) => ({sessionId:id,cwd,title,updatedAt:'2026-12-11T12:00:00.000Z',...extra});
const lines = createInterface({input:process.stdin});
for await (const line of lines) {
  const request = JSON.parse(line);
  appendFileSync(log, JSON.stringify(request)+'\n');
  if (request.method === 'initialize') {
    if (mode === 'stall') continue;
    if (mode === 'overflow') { process.stdout.write('x'.repeat(2*1024*1024)); continue; }
    response(request.id,{protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:mode==='unsupported'?{}:{list:{}}}});
  } else if (request.method === 'session/list') {
    if (!request.params.cursor) {
      response(request.id,{sessions:[listRow('native-primary','Acp fixture'),listRow('native-private','Hidden',{parentSessionId:'parent'}),
        listRow('native-relative','Invalid workspace',{cwd:'relative'}),listRow('native-dupe','Ambiguous')],nextCursor:'cursor-from-agent'});
    } else {
      response(request.id,{sessions:[listRow('native-other','Other fixture'),listRow('native-dupe','Ambiguous',{cwd:cwd+'/different'})]});
    }
  } else if (request.method === 'session/load') {
    const sid=request.params.sessionId;
    const update = (sessionUpdate,text,extra={},sessionId=sid) => send({method:'session/update',params:{sessionId,
      update:{sessionUpdate,content:{type:'text',text},...extra}}});
    send({id:'permission',method:'session/request_permission',params:{sessionId:sid,options:[{optionId:'allow',kind:'allow_once'}]}});
    send({id:'read',method:'fs/read_text_file',params:{path:cwd+'/excluded-secret'}});
    send({id:'write',method:'fs/write_text_file',params:{path:cwd+'/should-not-exist',content:'test'}});
    send({id:'terminal',method:'terminal/create',params:{command:'do-not-run'}});
    update('user_message_chunk','Question ',{messageId:'u'});
    update('user_message_chunk','text',{messageId:'u'});
    update('agent_thought_chunk','hidden reasoning');
    update('agent_message_chunk','hidden other session',{},'another-session');
    update('agent_message_chunk','hidden agent',{agentId:'worker'});
    update('agent_message_chunk','hidden resource',{content:{type:'resource',resource:{text:'private'}}});
    update('agent_message_chunk','Answer ',{messageId:'a'});
    update('agent_message_chunk','api_key="test secret"',{messageId:'a'});
    // Wait for every client denial before completing so the fixture records it.
    globalThis.loadId = request.id;
  } else if (request.id === 'terminal') {
    response(globalThis.loadId,{});
    send({method:'session/update',params:{sessionId:'native-primary',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'late output'}}}});
  }
}
`);
  let version = 1;
  const registry = { resolve() { return { command: process.execPath, prefixArgs: [file, evidence, mode, f.root], acpArgs: [], env: { FIXTURE_VERSION: String(version) } }; } };
  return { registry, bump: () => version++, async evidence() {
    try { return (await readFile(evidence, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  } };
}

test('MiniMax uses canonical messages without launching ACP and filters hidden and delegated sessions', async t => {
  const f = await fixture(t);
  const path = await mcodeFile(f, primary);
  await mcodeFile(f, 'hidden-task');
  await mcodeFile(f, 'hidden-agent');
  await mcodeFile(f, 'unclassified');
  await mcodeIndex(f, [{ id: primary }, { id: 'hidden-task', kind: 'task' }, { id: 'hidden-agent', agent: 'worker' }]);
  const history = protocolHistory({ ...f, registry: { resolve() { assert.fail('local import must not launch ACP'); } } }).mcode;
  const { data } = await history.list({ search: 'minimax fixture' });
  assert.equal(data.length, 1);
  assert.match(data[0].id, /^protocol-[a-f0-9]{64}$/);
  assert.equal(data[0].created, date);
  assert.equal(data[0].workspace, f.root);
  const before = await readFile(path, 'utf8');
  const source = await history.read(data[0].id, { preview: true });
  assert.deepEqual(source.messages.map(row => [row.role, row.content]), [['user', 'Visible question'], ['assistant', 'Visible reply api_key=[已隐藏]']]);
  assert.equal(source.partial, false);
  assert.equal(await readFile(path, 'utf8'), before);
  f.excludes.add(primary);
  assert.deepEqual((await history.list()).data, []);
  await assert.rejects(history.read(data[0].id), /已由星港管理/);
});

test('MiniMax revalidates paths, rejects links, oversized logs and mismatched manifest identities', async t => {
  const f = await fixture(t);
  const readable = await mcodeFile(f, primary), oversized = await mcodeFile(f, 'oversized');
  await truncate(oversized, 32 * 1024 * 1024 + 1);
  const misplaced = await mcodeFile(f, 'misplaced');
  await writeFile(join(dirname(misplaced), 'manifest.json'), JSON.stringify({ schemaVersion: 1, layout: 'v2-final-dated-session', sessionId: 'another' }));
  await mcodeIndex(f, [{ id: primary }, { id: 'oversized' }, { id: 'another' }]);
  const { mcode } = protocolHistory(f);
  const { data } = await mcode.list();
  assert.equal(data.length, 1);
  const outside = join(f.root, 'copy.jsonl');
  await writeFile(outside, await readFile(readable));
  await rm(readable);
  await link(outside, readable);
  const linkedHome = join(f.root, 'linked-home');
  await symlink(f.mcodeHome, linkedHome, 'junction');
  assert.deepEqual((await mcode.list()).data, []);
  assert.deepEqual((await protocolHistory({ ...f, mcodeHome: linkedHome }).mcode.list()).data, []);
  await assert.rejects(mcode.read(data[0].id), /请从/);
  await assert.rejects(mcode.read('../messages.jsonl'), /标识无效/);
});

test('custom ACP only loads published IDs with the agent-listed cwd and denies all reverse operations', async t => {
  const f = await fixture(t), cli = await acpFixture(f);
  const adapter = protocolHistory({ ...f, registry: cli.registry }).custom(provider);
  await assert.rejects(adapter.read(primary), /标识无效/);
  await assert.rejects(adapter.read(`protocol-${'0'.repeat(64)}`), /请从/);
  await assert.rejects(adapter.list({ cursor: '../1' }), /搜索条件无效/);
  assert.deepEqual(await cli.evidence(), []);
  const { data } = await adapter.list({ search: 'acp fixture' });
  assert.deepEqual(data.map(row => row.title), ['Acp fixture']);
  const [selected] = data;
  const source = await adapter.read(selected.id);
  assert.deepEqual(source.messages.map(row => row.content), ['Question text', 'Answer api_key=[已隐藏]']);
  const calls = await cli.evidence();
  assert.deepEqual(calls.filter(row => row.method).map(row => row.method), ['initialize', 'session/list', 'session/list', 'initialize', 'session/load']);
  assert.deepEqual(calls.find(row => row.method === 'session/load').params, { sessionId: primary, cwd: f.root, mcpServers: [] });
  assert.deepEqual(calls.find(row => row.id === 'permission').result, { outcome: { outcome: 'cancelled' } });
  for (const id of ['read', 'write', 'terminal']) assert.equal(calls.find(row => row.id === id).error.code, -32601);
  f.excludes.add(primary);
  await assert.rejects(adapter.read(selected.id), /请从/);
  f.excludes.clear();
  cli.bump();
  await assert.rejects(adapter.read(selected.id), /配置已变动/);
  f.store.registered = false;
  assert.deepEqual(await adapter.list(), { data: [], nextCursor: null });
});

test('MiniMax falls back to official ACP for identity when a live WAL makes the local index incomplete', async t => {
  const f = await fixture(t), cli = await acpFixture(f);
  await mcodeFile(f, primary);
  const db = await mcodeIndex(f, [{ id: primary }]);
  await writeFile(`${db}-wal`, 'synthetic WAL marker');
  const history = protocolHistory({ ...f, registry: cli.registry }).mcode;
  const { data: [row] } = await history.list({ search: 'acp fixture' });
  assert.deepEqual((await history.read(row.id)).messages.map(msg => msg.content), ['Visible question', 'Visible reply api_key=[已隐藏]']);
  assert.ok(!(await cli.evidence()).some(row => row.method === 'session/load'));
  assert.equal(await readFile(`${db}-wal`, 'utf8'), 'synthetic WAL marker');
});

test('custom ACP handles unsupported capabilities, timeouts and overlong frames', async t => {
  for (const [mode, pattern] of [['unsupported'], ['stall', /超时/], ['overflow', /超过限制/]]) {
    const f = await fixture(t), cli = await acpFixture(f, mode);
    const adapter = protocolHistory({ ...f, registry: cli.registry, timeoutMs: mode === 'stall' ? 300 : 3000 }).custom(provider);
    if (pattern) await assert.rejects(adapter.list(), pattern);
    else assert.deepEqual(await adapter.list(), { data: [], nextCursor: null });
  }
});
