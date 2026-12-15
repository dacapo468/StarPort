import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store } from '../src/storage.mjs';

test('former titles stay bounded, normalize Unicode and disappear with their chat', t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-former-titles-'));
  const store = new Store(join(dir, 'hub.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const room = store.group('Research');
  const chat = store.newChat({ workspace: dir, group_id: room.id });
  const rename = title => store.updateChat(chat.id, { title }).former_titles;
  assert.deepEqual(chat.former_titles, []);
  assert.deepEqual(rename('  同一个标题  '), []);
  assert.deepEqual(rename('同一个标题'), []);
  const long = '甲\n' + '𠮷'.repeat(55);
  assert.deepEqual(rename(long), ['同一个标题']);
  const short = '甲 ' + '𠮷'.repeat(38);
  assert.deepEqual(rename('中间名'), [short, '同一个标题']);
  assert.deepEqual(rename('第四个名字'), ['中间名', short, '同一个标题']);
  assert.deepEqual(rename('同一个标题'), ['第四个名字', '中间名', short]);
  assert.deepEqual(rename('最终名字'), ['同一个标题', '第四个名字', '中间名']);
  assert.equal([...short].length, 40);
  const message = store.message(chat.id, 'assistant', 'codex', 'Research answer', 'complete');
  const read = store.search.read({ chatId: chat.id }, null, { groupId: room.id });
  assert.equal(read.chatId, chat.id);
  assert.equal(read.title, '最终名字');
  assert.equal(read.created, chat.created);
  assert.equal(read.citation, '#starport-chat=' + chat.id);
  assert.deepEqual(read.formerTitles, ['同一个标题', '第四个名字', '中间名']);
  assert.throws(() => store.search.read({ chatId: '#1' }, null, { groupId: room.id }), { status: 404 });
  const branch = store.branchChat(chat.id, message.id);
  assert.deepEqual(branch.former_titles, []);
  store.db.prepare('UPDATE chats SET former_titles=? WHERE id=?').run('invalid json', branch.id);
  assert.deepEqual(store.chat(branch.id).former_titles, []);
  store.deleteChat(chat.id);
  assert.equal(store.db.prepare('SELECT former_titles FROM chats WHERE id=?').get(chat.id), undefined);
  store.deleteGroup(room.id, { mode: 'delete' });
  assert.equal(store.db.prepare('SELECT former_titles FROM chats WHERE id=?').get(branch.id), undefined);
});

test('2D conversation list and live labels contain no numeric chat references', () => {
  for (const file of ['main.js', 'shell/store.js']) {
    const source = readFileSync(new URL('../public/world/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /roomNumber|chat-num-badge|chatNum|编号对话/);
  }
});
