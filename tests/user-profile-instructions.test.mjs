import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';

test('native turns receive a nickname only on change and preserve it across bare turns', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'starport-user-name-'));
  const store = new Store(join(workspace, 'hub.sqlite'));
  const registry = { resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }), models: async () => ({ models: [] }), record() {} };
  const calls = [];
  const runner = new Runner(store, registry, () => {}, { claude: async ({ prompt, session, emit }) => {
    calls.push({ prompt, session });
    emit({ type: 'session', id: 'native-profile-test' });
    emit({ type: 'replace', text: '收到。' });
  } });
  t.after(async () => { await runner.close(); store.close(); rmSync(workspace, { force: true, recursive: true }); });
  const chat = store.newChat({ workspace, provider: 'claude', options: {claude:{model:'fixture-model'}} });
  const turn = async (metadata = {}) => {
    await runner.start(chat.id, '继续', [], metadata);
    for (let attempt = 0; attempt < 100 && runner.active.has(chat.id); attempt++) await delay(10);
    assert.equal(store.lastAssistant(chat.id).status, 'complete');
    return calls.at(-1).prompt;
  };
  const profile = (name, revision, avatar = '') => store.setSetting('user.profile', { name, revision, avatar });
  const nickname = /星港个人资料|星港称呼更新/;
  assert.doesNotMatch(await turn(), nickname);
  profile('小雨', 1);
  assert.match(await turn(), /优先使用此昵称.*"小雨"/);
  const state = store.instructions.activeState();
  profile('小雨', 2, 'changed-avatar');
  assert.deepEqual(store.instructions.activeState(), state);
  assert.doesNotMatch(await turn(), nickname);
  profile('阿月', 3);
  assert.match(await turn(), /优先使用此昵称.*"阿月"/);
  profile(' User ', 4);
  assert.doesNotMatch(await turn({ bare: true }), nickname);
  assert.equal(store.lastAssistant(chat.id).details.memory.customUserName, '阿月');
  assert.match(await turn(), /星港称呼更新/);
  assert.doesNotMatch(await turn(), nickname);
  assert.ok(calls.slice(1).every(call => call.session === 'native-profile-test'));
});
