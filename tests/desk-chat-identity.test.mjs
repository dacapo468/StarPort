import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHub } from '../src/server.mjs';
import { historyArchivePath } from '../src/storage.mjs';

test('project move and export preserve conversations renamed with a desk prefix', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-desk-identity-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  const browser = {};
  runInNewContext(readFileSync(new URL('../public/live.js', import.meta.url), 'utf8'), browser);
  t.after(async () => { await hub.close(); rmSync(dataDir, { recursive: true, force: true }); });
  async function api(path, method = 'GET', body) {
    const response = await fetch('http://127.0.0.1:' + port + '/api' + path, {
      method, headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  for (const mode of ['move', 'export']) {
    const { store } = hub, room = store.workbench.create({name:'project-' + mode});
    const newChat = options => store.newChat({ project_id: room.id, project_bound: 1, world_visible: 0, workspace: dataDir, title: '周会', options });
    const chat = newChat({}), desk = newChat({ desk: { parentChatId: chat.id } }), legacyDesk = newChat({ desk: true });
    const title = '[工位] 周会', text = '会议记录 ' + mode;
    store.message(chat.id, 'user', 'codex', text);
    const file = historyArchivePath(chat);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    await api('/chats/' + chat.id, 'PATCH', { title });
    const state = await api('/state?surface=workbench'), backup = await api('/export');
    assert.deepEqual(state.chats.find(c => c.id === chat.id).options, {});
    state.messages = [];
    browser.StarportLive.applyUpdate(state, await api('/live?surface=workbench'));
    for (const list of [state.chats, backup.chats]) {
      assert.equal(list.find(c => c.id === chat.id)?.title, title);
      assert.ok(!list.some(c => c.id === desk.id || c.id === legacyDesk.id));
    }
    assert.ok(backup.messages.some(m => m.chat_id === chat.id && m.content === text));
    const result = await api('/workbench/projects/' + room.id + '/delete', 'POST', { mode, exportDir: dataDir });
    assert.equal(!!store.chat(desk.id),mode==='move');
    assert.ok(store.chat(legacyDesk.id).options.desk);
    if (mode === 'move') {
      assert.equal(store.chat(chat.id).project_id, null);
      assert.equal(store.messages(chat.id)[0].content, text);
      assert.equal(readFileSync(file, 'utf8'), text);
    } else {
      assert.equal(store.chat(chat.id), null);
      assert.equal(existsSync(file), false);
      assert.equal(result.exportedCount, 1);
      const files = readdirSync(result.exportedPath);
      assert.equal(files.length, 3);
      for (const entry of files) assert.ok(readFileSync(join(result.exportedPath, entry), 'utf8').includes(text));
    }
  }
  const failed = hub.store.workbench.create({name:'incomplete-export'});
  const chat = hub.store.newChat({ project_id: failed.id, project_bound: 1, world_visible: 0, workspace: dataDir, title: '[工位] 有附件' });
  hub.store.message(chat.id, 'user', 'codex', '附件记录', 'complete', { attachments: [{ id: 'missing' }] });
  await assert.rejects(api('/workbench/projects/' + failed.id + '/delete', 'POST', { mode: 'export', exportDir: dataDir }), /附件缺失/);
  assert.equal(hub.store.chat(chat.id).project_id, failed.id);
  assert.equal(hub.store.messages(chat.id)[0].content, '附件记录');
});

test('project export preserves same-title UUIDs and aborts deletion on a stale or damaged export', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-room-export-'));
  const dest = join(dataDir, 'exports');
  mkdirSync(dest);
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  const { store } = hub;
  t.after(async () => { await hub.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const ids = ['abcdef00-0000-4000-8000-000000000001', 'abcdef00-0000-4000-8000-000000000002'];
  const title = '[工位] 周会';
  const room = store.workbench.create({name:'同名项目'}), messages = [];
  for (const [index, id] of ids.entries()) {
    const now = new Date().toISOString();
    store.db.prepare('INSERT INTO chats(id,project_id,title,workspace,provider,options,created,updated,project_bound,world_visible) VALUES(?,?,?,?,?,?,?,?,1,0)')
      .run(id, room.id, title, dataDir, 'codex', '{}', now, now);
    messages.push(store.message(id, 'user', 'codex', '议程 ' + (index + 1)));
  }
  const request = async () => {
    const response = await fetch('http://127.0.0.1:' + port + '/api/workbench/projects/' + room.id + '/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token },
      body: JSON.stringify({ mode: 'export', exportDir: dest })
    });
    return { status: response.status, result: await response.json() };
  };
  const priorDirs = new Set();
  const latestPath = () => {
    const fresh = readdirSync(dest).filter(dir => !priorDirs.has(dir));
    assert.equal(fresh.length, 1);
    priorDirs.add(fresh[0]);
    return join(dest, fresh[0]);
  };
  // Deterministic final-write races after the export has written files and before its SQLite lock.
  const removeProject = store.workbench.remove.bind(store.workbench);
  let intervene;
  store.workbench.remove = (...args) => { intervene?.(); return removeProject(...args); };
  intervene = () => {
    messages[0].content = '会议议程已修订';
    store.saveMessage(messages[0]); // An in-place edit leaves chat.updated unchanged.
  };
  assert.equal((await request()).status, 409);
  const first = latestPath();
  const firstFiles = new Map(readdirSync(first).map(name => [name, readFileSync(join(first, name))]));
  assert.equal(firstFiles.size, 6);
  assert.equal(store.messages(ids[0])[0].content, '会议议程已修订');

  let extra;
  intervene = () => { extra = store.newChat({ project_id: room.id, project_bound: 1, world_visible: 0, workspace: dataDir, title: '刚加入' }); };
  assert.equal((await request()).status, 409);
  latestPath();
  assert.equal(store.chat(extra.id).project_id, room.id);

  intervene = () => {
    const path = join(latestPath(), title + '_' + ids[0] + '.starport.json');
    const content = JSON.parse(readFileSync(path));
    content.chat.id = ids[1];
    writeFileSync(path, JSON.stringify(content));
  };
  const damaged = await request();
  assert.ok(damaged.status >= 400);
  assert.match(JSON.stringify(damaged.result), /校验失败/);
  assert.ok(ids.every(id => store.chat(id)));

  intervene = null;
  const { status, result } = await request();
  assert.equal(status, 200, JSON.stringify(result));
  assert.equal(result.exportedCount, 3);
  assert.equal(result.exportedPath, latestPath());
  const finalNames = readdirSync(result.exportedPath);
  assert.equal(finalNames.length, 9);
  for (const [index, id] of ids.entries()) {
    const base = title + '_' + id;
    const portable = JSON.parse(readFileSync(join(result.exportedPath, base + '.starport.json')));
    assert.equal(portable.chat.id, id);
    assert.equal(portable.messages[0].content, messages[index].content);
    for (const suffix of ['.html', '.md']) {
      assert.ok(readFileSync(join(result.exportedPath, base + suffix), 'utf8').includes(messages[index].content));
    }
    assert.equal(store.chat(id), null);
  }
  for (const [name, bytes] of firstFiles) assert.deepEqual(readFileSync(join(first, name)), bytes);
});
