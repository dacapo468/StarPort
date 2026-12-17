import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, ROOT } from '../src/server.mjs';
import { Intimacy, localDay, withTx } from '../src/intimacy.mjs';
import { Store } from '../src/storage.mjs';
import { BOND_LEVELS, mergeBonds, resolveBondBubble, sanitizeBondPack } from '../public/world/engine/bond-pack.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';

const pack = { schemaVersion: 1, unlockPolicy: 'free_preview', stages: { 2: {
  callUser: '远航者', toneHint: 'BOND_PRIVATE_SENTINEL', bubbles: { greet: ['{callUser}，一起看星星。'] },
} } };
const registry = {
  list: async () => [], resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true, nativeAutoReview: true }), models: async () => ({ models: [] }), record() {},
};
const reply = async ({ emit }) => {
  emit({ type: 'replace', text: '完成工程复核。' });
  emit({ type: 'final-answer', text: '完成工程复核。' });
};
const eventually = async check => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('等待运行落盘超时');
};
async function fixture(t, implementations = { codex: reply }) {
  let now = +new Date(2026, 10, 2, 12), monotonic = 0;
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-intimacy-'));
  const hub = createHub({ port: 0, dataDir, registry, implementations, intimacyClock: {
    now: () => now, monotonic: () => monotonic,
  } });
  t.after(() => hub.close());
  const { intimacy: bond, store, workflows } = hub;
  const room = store.group('验收甲'), second = store.group('验收乙');
  const companion = workflows.createCompanion({model:'fixture-model', name: '远航助手', provider: 'codex', bondPack: pack });
  workflows.addMember(room.id, companion.id);
  workflows.addMember(second.id, companion.id);
  const chat = store.newChat({options:{codex:{model:'fixture-model'}}, group_id: room.id, provider: 'codex', workspace: ROOT });
  let base;
  const request = async (path, method = 'GET', data) => {
    base ||= 'http://127.0.0.1:' + await hub.listen();
    const response = await fetch(base + '/api' + path, {
      method, headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token, Origin: base },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    return result;
  };
  const id = companion.id, summary = () => bond.summary(id);
  await request('/world/default-roster', 'POST', { companionId: id });
  const award = (source, delta, key, overrides = {}) => withTx(store.db, () => bond.awardTx({
    companionId: id, roomId: room.id, source, delta, dedupeKey: key, ...overrides,
  }));
  const interact = (action, input = {}) => bond.interact({ action, roomId: room.id, companionId: id, ...input });
  return { hub, bond, store, workflows, room, second, chat, companion, id, summary, request, award, interact, dataDir,
    advance: ms => now += ms, date: (...params) => now = +new Date(...params), tick: ms => monotonic += ms };
}

test('V1 pack validates recursively and resolves only earned stages', () => {
  assert.deepEqual(BOND_LEVELS.map(x => x.points), [0, 100, 400, 1000, 2200]);
  const custom = sanitizeBondPack(pack);
  assert.equal(resolveBondBubble(custom, 1, 'greet'), resolveBondBubble(null, 1, 'greet'));
  assert.equal(resolveBondBubble(custom, 2, 'greet'), '远航者，一起看星星。');
  assert.equal(resolveBondBubble(custom, 5, 'greet'), '远航者，一起看星星。');
  for (const value of [
    JSON.parse('{"schemaVersion":1,"stages":{"2":{"__proto__":{}}}}'),
    { schemaVersion: 1, constructor: {} }, { schemaVersion: 1, prototype: {} },
    { schemaVersion: 2 }, { schemaVersion: '1' }, { schemaVersion: 1, mystery: true },
    ...['https://example.org/test.png', 'assets/../test.png', 'assets/a.js', 'assets/a.html', 'assets/a.svg']
      .map(path => ({ schemaVersion: 1, expressions: { happy: path } })),
  ]) assert.throws(() => sanitizeBondPack(value), { status: 400 });
  const media = new Set();
  sanitizeBondPack({ schemaVersion: 1, expressions: { happy: 'assets/yes.png' } }, { media });
  assert.deepEqual([...media], ['assets/yes.png']);
});

test('one persisted identity follows scene placement, harness and appearance changes; retirement is permanent', async t => {
  const f = await fixture(t);
  f.interact('pat');
  assert.equal(f.bond.summary(f.id).points, 10);
  f.workflows.updateCompanion(f.id, { name: '新名字', provider: 'claude', model: 'm', avatarImage: 'new.png' });
  await f.request('/world/default-roster', 'POST', { companionId: f.id, present: false });
  assert.equal(f.summary().points, 10);
  assert.throws(() => f.interact('greet'), { status: 403 });
  await f.request('/world/default-roster', 'POST', { companionId: f.id });
  const other = f.workflows.createCompanion({model:'fixture-model', name: '同行伙伴', provider: 'codex' });
  await f.request('/world/default-roster', 'POST', { companionId: other.id });
  await f.request('/companions/' + f.id, 'DELETE', { clearBond: false });
  const { layout } = await f.request('/world/state');
  assert.deepEqual(layout.residents.filter(row => row.kind === 'companion').map(row => row.companionId), [other.id]);
  assert.equal(f.summary().points, 10);
  assert.ok(f.summary().archivedAt);
  assert.throws(() => f.bond.interact({ action: 'pat', companionId: f.id, roomId: f.second.id }), { status: 403 });
  const rebuilt = f.workflows.createCompanion({model:'fixture-model', name: '新名字', provider: 'claude' }, { id: f.id });
  assert.notEqual(rebuilt.id, f.id);
  assert.equal(f.bond.summary(rebuilt.id).points, 0);
  await f.request('/world/companions/seed', 'POST', {});
  f.bond.recordCowork({ companionId: 'default_claude', workId: 'original' });
  await f.request('/companions/default_claude', 'DELETE', { clearBond: false });
  assert.ok(f.store.setting('world.deletedDefaultCompanions').includes('default_claude'));
  const reborn = (await f.request('/world/companions/seed', 'POST', {})).companions.find(row => row.builtinKey === 'default_claude');
  assert.match(reborn.id, /^c_/);
  assert.equal(f.bond.summary(reborn.id).points, 0);
  assert.equal(f.bond.summary(reborn.id).level, 1);
});

test('cap, zero-point statistics, cooldown, milestones and transaction rollback', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 6; i++) f.award('cowork', 7, 'cowork' + i);
  f.award('presence', 6, 'presence');
  for (let i = 0; i < 4; i++) { f.interact('pat'); f.advance(60_000); }
  f.award('minigame', 15, 'game');
  assert.deepEqual(f.summary().todayBuckets, { cowork: 42, presence: 6, interaction: 20, minigame: 2 });
  assert.equal(f.summary().todayPoints, 70);
  assert.equal(f.summary().points, 90);
  assert.equal(f.summary().interactionCount, 4);
  f.advance(60_000);
  assert.equal(f.interact('pat').appliedDelta, 0);
  assert.equal(f.interact('pat').reason, 'cooldown');
  assert.equal(f.bond.detail(f.id).recentEvents[0].applied_delta, 0);
  const db = f.store.db;
  const before = f.summary();
  for (const [operation, table] of [
    ['UPDATE','companion_bonds'], ['UPDATE','companion_bond_daily'], ['INSERT','companion_bond_events'],
  ]) {
    db.exec("CREATE TRIGGER test_intimacy_fail BEFORE " + operation + " ON " + table + " BEGIN SELECT RAISE(ABORT, 'fault'); END");
    assert.throws(() => f.award('cowork', 10, 'fail'), /fault/);
    assert.deepEqual(f.summary(), before);
    assert.equal(db.prepare("SELECT count(*) AS n FROM companion_bond_events WHERE dedupe_key='fail'").get().n, 0);
    db.exec('DROP TRIGGER test_intimacy_fail');
  }
  const newId = f.workflows.createCompanion({model:'fixture-model', name: '触发初次共事里程碑' }).id;
  db.exec("CREATE TRIGGER test_unlock_fail BEFORE INSERT ON companion_bond_unlocks BEGIN SELECT RAISE(ABORT, 'unlock fault'); END");
  assert.throws(() => f.award('cowork', 10, 'unlock-fault', { companionId: newId }), /unlock fault/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_bonds WHERE companion_id=?').get(newId).n, 0);
  db.exec('DROP TRIGGER test_unlock_fail');
  f.bond.broadcast = () => { throw new Error('SSE fault'); };
  f.bond.recordCowork({ companionId: f.id, workId: 'once' });
  f.bond.recordCowork({ companionId: f.id, workId: 'once' });
  assert.equal(f.summary().coWorkCount, 7);
  const seq = [1, 2, 3].map(i => f.award('cowork', 10, 'more' + i));
  assert.equal(seq.at(-1).bond.level, 2);
  assert.ok(seq.at(-1).bond.unlocks.some(row => row.key === 'level_2'));
});

test('each source can fill the shared daily quota on its own', async t => {
  const f = await fixture(t);
  for (const [index, source] of ['cowork', 'presence', 'interaction', 'minigame'].entries()) {
    f.date(2026, 10, 2 + index, 12);
    assert.equal(f.award(source, 60, source + '-first').appliedDelta, 60);
    assert.equal(f.award(source, 20, source + '-partial').appliedDelta, 10);
    assert.equal(f.award(source, 1, source + '-full').appliedDelta, 0);
    const { bond } = await f.request('/intimacy/companions/' + f.id);
    assert.equal(bond.dailyCap, 70);
    assert.equal(bond.todayPoints, 70);
    assert.deepEqual(bond.todayBuckets, { cowork: 0, presence: 0, interaction: 0, minigame: 0, [source]: 70 });
  }
  const state = await f.request('/intimacy/state');
  assert.equal(state.config.dailyCap, 70);
  assert.deepEqual(state.config.buckets, { cowork: 70, presence: 70, interaction: 70, minigame: 70 });
});

test('startup migrates a legacy daily ledger once and preserves historical rows and constraints', async t => {
  const f = await fixture(t);
  const { db } = f.store;
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE name='companion_bond_daily'").get().sql;
  db.exec('DROP TABLE companion_bond_daily; ' + tableSql
    .replace('cowork_points <= 70', 'cowork_points <= 35')
    .replace(/((?:presence|interaction|minigame)_points <= )70/g, (_, prefix) => prefix + '15'));
  f.award('cowork', 35, 'old-cowork');
  f.date(2026, 10, 3, 12);
  f.award('interaction', 15, 'old-interaction');
  const rows = connection => connection.prepare('SELECT * FROM companion_bond_daily ORDER BY day_key').all();
  const historical = rows(db);
  assert.equal(historical.length, 2);
  assert.throws(() => db.exec('UPDATE companion_bond_daily SET interaction_points=16 WHERE interaction_points=15'), /CHECK constraint failed/);
  const store = new Store(join(f.dataDir, 'hub.sqlite'));
  t.after(() => store.close());
  const options = { store, now: f.bond.now };
  const migrated = new Intimacy(options);
  assert.deepEqual(rows(store.db), historical);
  const schemaVersion = () => store.db.prepare('PRAGMA schema_version').get().schema_version;
  const version = schemaVersion();
  new Intimacy(options);
  assert.equal(schemaVersion(), version);
  assert.deepEqual(rows(store.db), historical);
  const { appliedDelta, bond } = withTx(store.db, () => migrated.awardTx({
    companionId: f.id, source: 'interaction', delta: 60, dedupeKey: 'after-migration',
  }));
  assert.equal(appliedDelta, 55);
  assert.equal(bond.todayBuckets.interaction, 70);
  assert.throws(() => store.db.exec('UPDATE companion_bond_daily SET total_points=71'), /CHECK constraint failed/);
  assert.throws(() => store.db.exec('UPDATE companion_bond_daily SET interaction_points=-1'), /CHECK constraint failed/);
  assert.throws(() => store.db.exec('INSERT INTO companion_bond_daily SELECT * FROM companion_bond_daily'), /UNIQUE constraint failed/);
  assert.throws(() => store.db.prepare('INSERT INTO companion_bond_daily(companion_id,day_key,updated_at) VALUES(?,?,?)')
    .run('orphan', historical[0].day_key, historical[0].updated_at), /FOREIGN KEY constraint failed/);
  store.db.prepare('DELETE FROM companion_bonds WHERE companion_id=?').run(f.id);
  assert.deepEqual(rows(store.db), []);
});

test('calendar dates, 04:59 boundary and one sampled timestamp per event', async t => {
  const f = await fixture(t);
  f.date(2026, 10, 1, 23, 59);
  assert.equal(f.award('cowork', 10, 'before').bond.points, 25);
  f.advance(60_000);
  assert.equal(f.award('cowork', 10, 'after').bond.todayPoints, 10);
  assert.equal(f.summary().points, 50);
  const days = f.store.db.prepare('SELECT day_key FROM companion_bond_daily ORDER BY day_key').all().map(r => r.day_key);
  assert.deepEqual(days, ['2026-11-01', '2026-11-02']);
  f.date(2026, 10, 2, 4, 59);
  const sample = f.bond.now();
  let sampled = 0;
  f.bond.now = () => sample + sampled++ * 60_000;
  const other = f.workflows.createCompanion({model:'fixture-model', name: '深夜' }).id;
  assert.equal(f.award('cowork', 10, 'last-hour', { companionId: other }).bond.points, 40);
  assert.equal(sampled, 1);
  const another = f.workflows.createCompanion({model:'fixture-model', name: '早晨' }).id;
  assert.equal(f.award('cowork', 10, 'early', { companionId: another }).bond.points, 25);
  assert.equal(localDay(new Date(2026, 2, 8, 3)), '2026-03-08');
});

test('presence merges overlapping windows, resets gaps and enforces real rosters', async t => {
  const f = await fixture(t);
  const ping = () => f.bond.presence({ windowId: 'first-window', leaseId: 1, roomId: f.room.id, companionIds: [f.id] });
  f.date(2026, 10, 1, 23, 59, 59, 999);
  ping(); f.advance(2); ping();
  assert.equal(f.summary().presenceMinutes, 0);
  f.advance(96_000); ping();
  assert.equal(f.store.db.prepare('SELECT accumulated_ms FROM companion_presence_state').get().accumulated_ms, 0);
  for (let i = 0; i < 5; i++) { f.advance(60_000); ping(); ping(); }
  assert.equal(f.summary().presenceMinutes, 5);
  assert.equal(f.summary().points, 3);
  const outsider = f.workflows.createCompanion({model:'fixture-model', name: '未入房' });
  assert.throws(() => f.interact('greet', { companionId: outsider.id }), { status: 403 });
  assert.throws(() => f.interact('greet', { companionId: outsider.id, roomId: 'default' }), { status: 403 });
  for (const outcome of ['blocked', 'playful']) {
    assert.equal(f.interact('nudge', { outcome, movedDistance: 0, yielded: false }).reason, 'no_movement');
  }
  assert.equal(f.interact('nudge', { outcome: 'yielded', movedDistance: 22, yielded: true }).appliedDelta, 2);
  await f.request('/world/default-roster', 'POST', { companionId: f.id, present: false });
  assert.throws(ping, { status: 403 });
});

test('official gameplay uses the host monotonic clock and excludes community lookalikes', async t => {
  const f = await fixture(t);
  const input = { gameId: 'starport-rhythm', companionId: f.id, roomId: f.room.id, hostSource: 'official-host' };
  const fake = { ...input, cartridgeType: 'community' };
  assert.equal(f.bond.beginOfficialMinigameSession(fake).reason, 'community_cartridge_excluded');
  assert.equal(f.bond.settleOfficialMinigame(fake).appliedDelta, 0);
  const quick = f.bond.beginOfficialMinigameSession(input);
  f.advance(900_000); f.tick(29_999);
  assert.equal(f.bond.finishOfficialMinigameSession(quick.sessionId, { completed: true }).reason, 'duration_too_short');
  const timed = f.bond.beginOfficialMinigameSession(input);
  f.tick(30_000);
  const result = f.bond.finishOfficialMinigameSession(timed.sessionId, { completed: true });
  assert.equal(result.appliedDelta, 10);
  assert.deepEqual(f.bond.finishOfficialMinigameSession(timed.sessionId, { completed: false }), result);
  assert.equal(f.summary().minigameCount, 1);
});

test('HTTP messages reserve one work and return a 409 for a conflicting request', async t => {
  const f = await fixture(t);
  const path = '/chats/' + f.chat.id + '/messages';
  const payload = { text: '检查生产力路径', requestId: 'one', companionId: f.id };
  const first = await f.request(path, 'POST', payload);
  const again = await f.request(path, 'POST', payload);
  assert.equal(first.id, again.id);
  assert.equal(first.user.details.workId, first.assistant.details.workId);
  assert.equal(first.user.details.companionId, f.id);
  await assert.rejects(f.request(path, 'POST', { ...payload, text: 'different' }), { status: 409 });
  await eventually(() => f.summary().coWorkCount === 1);
  assert.equal(f.summary().points, 23);
  assert.equal(f.store.messages(f.chat.id).length, 2);
  const dispatch = '/chats/' + f.chat.id + '/dispatch';
  const dispatchPayload = { text: '@远航助手 请复核', clientId: 'd1' };
  const sent = await f.request(dispatch, 'POST', dispatchPayload);
  assert.equal((await f.request(dispatch, 'POST', dispatchPayload)).message.id, sent.message.id);
  await eventually(() => f.summary().coWorkCount === 2);
});

test('outbox survives a ledger error, retries once and drops removed companions', async t => {
  const f = await fixture(t);
  const db = f.store.db;
  db.exec("CREATE TRIGGER test_fail BEFORE INSERT ON companion_bond_events BEGIN SELECT RAISE(ABORT, 'offline'); END");
  const sent = await f.request('/chats/' + f.chat.id + '/messages', 'POST', { text: '工程任务', companionId: f.id });
  await eventually(() => f.store.messageById(f.chat.id, sent.assistant.id)?.status === 'complete');
  assert.equal(f.summary().points, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_bond_pending').get().n, 1);
  db.exec('DROP TRIGGER test_fail');
  f.bond.flushPending(); f.bond.flushPending();
  assert.equal(f.summary().points, 23);
  f.bond.presence({ windowId: 'first-window', leaseId: 1, roomId: f.room.id, companionIds: [f.id] });
  f.workflows.deleteCompanion(f.id, { clearBond: true });
  assert.equal(f.store.messageById(f.chat.id, sent.assistant.id)?.content, '完成工程复核。');
  f.bond.recordCowork({ companionId: f.id, workId: 'late' });
  for (const table of ['companion_bonds', 'companion_bond_daily', 'companion_bond_events', 'companion_bond_unlocks', 'companion_presence_state', 'companion_bond_pending']) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE companion_id=?').get(f.id).n, 0);
  }
});

test('portable templates strip local progress, and invalid batches leave no media or records', async t => {
  const f = await fixture(t);
  f.award('cowork', 10, 'first');
  f.store.db.prepare('UPDATE companion_bonds SET points=2200,level=5 WHERE companion_id=?').run(f.id);
  const single = await f.request('/templates/companions/' + f.id + '/export');
  assert.equal(single.template.id, undefined);
  assert.equal(single.template.points, undefined);
  assert.equal(single.template.bondPack.stages[2].callUser, '远航者');
  const batch = await f.request('/templates/companions/export');
  assert.ok(batch.items.every(x => !Object.hasOwn(x.template, 'id') && !Object.hasOwn(x.template, 'bond')));
  const avatar = { filename: 'must-not-remain.png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WlX8AAAAASUVORK5CYII=' };
  const count = f.workflows.companions().length;
  await assert.rejects(f.request('/templates/companions/import', 'POST', {
    format: 'starport-companion-pack', items: [
      { ...single, assets: { avatarImage: avatar } },
      { ...single, template: { ...single.template, bondPack: { schemaVersion: 1, wrong: true } } },
    ],
  }), { status: 400 });
  assert.equal(f.workflows.companions().length, count);
  assert.ok(!readdirSync(join(f.dataDir, 'world', 'companion-avatars')).includes(avatar.filename));
  const withMedia = { ...single, template: { ...single.template, bondPack: {
    ...single.template.bondPack, expressions: { happy: 'assets/happy.png' },
  } } };
  await assert.rejects(f.request('/templates/companions/import', 'POST', {
    ...withMedia, assets: { bond: { 'assets/happy.png': { dataBase64: 'bm90IGEgcG5n' } } },
  }), { status: 400 });
  const media = { 'assets/happy.png': { dataBase64: avatar.dataBase64 } };
  const imported = (await f.request('/templates/companions/import', 'POST', {
    ...withMedia, assets: { bond: media },
    template: { ...withMedia.template, id: f.id, points: 2200, bond: { level: 5 } },
  })).imported[0];
  const again = await f.request('/templates/companions/' + imported.id + '/export');
  assert.equal(Object.values(again.assets.bond)[0].dataBase64, avatar.dataBase64);
  assert.notEqual(imported.id, f.id);
  assert.equal(f.bond.summary(imported.id).points, 0);
  const historicalBundle = {
    format:'starport-room-template',version:1,template:{name:'旧合包',
      members:[{slotId:'first',companionId:f.id,config:{...withMedia.template,bondPack:pack,points:2200}}],
      layout:{realm:'floating-isle',items:[],residents:[]}},
  };
  const { bundles:[converted] }=await f.request('/templates/companions/import','POST',historicalBundle);
  const [{id:newId}]=converted.companions;
  assert.notEqual(newId,f.id);
  assert.equal(f.bond.summary(newId).points,0);
  assert.deepEqual(f.workflows.companion(newId).bondPack,sanitizeBondPack(pack));

});

test('actual adapter receives identical project prompt and authorization with an equipped Lv.5 pack', async t => {
  const seen = [];
  const f = await fixture(t, { codex: async args => {
    seen.push({ prompt: args.prompt.replace(/messageId=[\w-]+/g, 'messageId=<id>'),
      toolInstructions: args.toolInstructions, options: args.options,
      tools: args.contextTools?.definitions, workspace: args.cwd });
    await reply(args);
  } });
  f.store.updateChat(f.chat.id, { title: '工程检查' });
  f.workflows.updateCompanion(f.id, { bondPack: null });
  const run = await f.hub.runner.start(f.chat.id, '做同一份工程检查', [], { companionId: f.id });
  await run.done;
  f.store.db.prepare('DELETE FROM messages WHERE chat_id=?').run(f.chat.id);
  f.store.db.prepare('UPDATE companion_bonds SET points=2200,level=5 WHERE companion_id=?').run(f.id);
  f.workflows.updateCompanion(f.id, { bondPack: pack });
  await (await f.hub.runner.start(f.chat.id, '做同一份工程检查', [], { companionId: f.id })).done;
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0], seen[1]);
  assert.ok(!seen[1].prompt.includes('BOND_PRIVATE_SENTINEL'));
  assert.ok(!Object.hasOwn(f.workflows.snapshotSpec(f.id, undefined, f.chat), 'bondPack'));
});

test('entry greeting honors blockers and keeps SSE revision monotonic', () => {
  const bonds = Object.create(null);
  mergeBonds(bonds, { helper: { level: 2, revision: 7 } });
  mergeBonds(bonds, { helper: { level: 1, revision: 6 } });
  const events = [];
  let blocked = true;
  const scene = Object.create(LivingRoomScene.prototype);
  const actor = { x: 500, y: 650, resident: { companionId: 'helper', bondPack: pack }, activity: { type: 'idle' },
    route: [] };
  Object.assign(scene, { time: 36, entryGreetingUntil: 40, ambiance: 'daily', companions: [actor], interaction: {}, state: { mode: 'roam', bonds }, boxes: [], player: { x: 400, y: 650 },
    context: { greetingBlocked: () => blocked, voice: () => events.push('voice') },
    emitCompanion: event => events.push(event) });
  scene.stepEntryGreeting([actor]);
  assert.equal(actor.reaction, undefined);
  blocked = false;
  scene.state.mode = 'build'; scene.stepEntryGreeting([actor]);
  assert.equal(actor.reaction, undefined);
  scene.state.mode = 'roam'; scene.stepEntryGreeting([actor]);
  assert.equal(actor.reaction.text, '远航者，一起看星星。');
  assert.deepEqual(events, ['bubble', 'greet', 'discovery', 'voice']);
});

test('queue edit and native recovery preserve the original identity even after rebinding', async t => {
  let refuse = false;
  const f = await fixture(t, { codex: async args => {
    if (refuse) throw Object.assign(new Error('native writer busy'), { codexWriterConflict: true });
    args.emit({ type: 'session', id: 'native-demo' });
    await reply(args);
  } });
  const other = f.workflows.createCompanion({model:'fixture-model', name: '新绑定' });
  f.workflows.addMember(f.room.id, other.id);
  f.store.setSetting('world.chatCompanions', { [f.chat.id]: f.id });
  const base = await f.hub.runner.start(f.chat.id, '保留原会话');
  await base.done;
  refuse = true;
  const start = await f.hub.runner.start(f.chat.id, '准备恢复', [], { workId: 'recovery-original' });
  await start.done;
  const failure = f.store.lastAssistant(f.chat.id);
  assert.equal(failure.details.nativeConflict?.companionId, f.id);
  assert.equal(failure.details.nativeConflict?.workId, 'recovery-original');
  f.store.setSetting('world.chatCompanions', { [f.chat.id]: other.id });
  refuse = false;
  const recovered = await f.hub.runner.recoverNativeSession(f.chat.id, { messageId: failure.id, action: 'independent' });
  await recovered.done;
  assert.equal(recovered.assistant.details.workId, 'recovery-original');
  assert.equal(recovered.assistant.details.companionId, f.id);
  assert.equal(f.summary().coWorkCount, 2);
  assert.equal(f.bond.summary(other.id).coWorkCount, 0);

  const queue = f.store.queue;
  const row = queue.add(f.chat.id, { provider: 'codex', text: '编辑前', clientId: 'accepted-queue', companion: { id: f.id, name: f.companion.name } });
  const editing = queue.beginEdit(f.chat.id, row.id, row.revision);
  const edited = queue.edit(f.chat.id, row.id, editing.revision, '编辑后');
  const turn = await f.hub.runner.dispatchQueue(f.chat.id, edited.id, edited.revision);
  await turn.done;
  assert.equal(turn.user.content, '编辑后');
  assert.equal(turn.user.details.companionId, f.id);
  assert.equal(turn.user.details.workId, row.details.workId);
  assert.equal(f.summary().coWorkCount, 3);
});

test('workflow mount retries and mixed success share one work; exam and background do not award', async t => {
  const f = await fixture(t, { codex: async args => {
    if (args.threadName.includes('第二席')) throw new Error('fixture failure');
    await reply(args);
  } });
  const other = f.workflows.createCompanion({model:'fixture-model', name: '第二席' });
  f.workflows.addMember(f.room.id, other.id);
  const wf = await f.request('/workflows', 'POST', { name: '重复工位', stages: [
    { name: '先交付', positions: [{ id: 'one', name: '阶段1', task: '第一件事' }] },
    { name: '再交付', positions: [{ id: 'two', name: '阶段2', task: '第二件事' }] },
    { name: '后失败', positions: [{ id: 'three', name: '失败项', task: '必定失败' }] },
  ] });
  const mount = await f.request('/chats/' + f.chat.id + '/mounts', 'POST', {
    workflowId: wf.id, trigger: { type: 'manual' }, assignments: { one: f.id, two: f.id, three: other.id },
  });
  const path = '/mounts/' + mount.id + '/run';
  const payload = { requestId: 'mount-one', text: '完成测试工位' };
  const result = await f.request(path, 'POST', payload);
  await f.workflows.runs.get(result.run)?.promise;
  const saved = f.store.messageById(f.chat.id,result.message.id).details.workflowRun;
  assert.deepEqual(saved.steps.map(step=>step.status), ['done','done','failed'], JSON.stringify(saved.steps));
  assert.equal((await f.request(path, 'POST', payload)).run, result.run);
  await assert.rejects(f.request(path, 'POST', { ...payload, text: '冲突' }), { status: 409 });
  assert.equal(f.summary().coWorkCount, 1);
  assert.equal(f.bond.summary(other.id).coWorkCount, 0);
  const exam = f.workflows.createRun(f.chat, { kind: 'exam', exam: { paper: { path: 'fixture', files: 0 } } });
  exam.card.details.workflowRun.steps.push({ companionId: f.id, status: 'done', output: '盲考产出' });
  f.workflows.finish(exam);
  const planner = f.workflows.createRun(f.chat, { kind: 'adhoc', planner: true });
  planner.card.details.workflowRun.steps.push({ companionId: f.id, status: 'done', output: '排程产出' });
  f.workflows.finish(planner);
  await (await f.hub.runner.start(f.chat.id, '后台整理', [], { companionId: f.id, background: true })).done;
  await (await f.hub.runner.start(f.chat.id, '点名主模型', [], { companionId: f.id, dispatchStep: true })).done;
  assert.equal(f.summary().coWorkCount, 1);
});

test('ordinary and collaboration calls record each companion only once per root work', async t => {
  let worker;
  const f = await fixture(t, { codex: async args => {
    const collabLead = args.goalObjective.includes('位置是「艾尔文');
    if (!args.unattended || collabLead) {
      for (let i = 0; i < 2; i++) {
        const called = await args.contextTools.call('starport_companion_call', {
          companion: collabLead ? 'levi' : worker, task: '独立执行第 ' + i + ' 件事',
        });
        assert.ok(called.callId, JSON.stringify(called));
        const completed = await args.contextTools.call('starport_companion_wait', { callId: called.callId });
        assert.equal(completed.status, 'done', JSON.stringify(completed));
      }
    }
    await reply(args);
  } });
  worker = f.workflows.createCompanion({model:'fixture-model', name: '委派工位' }).id;
  f.workflows.addMember(f.room.id, worker);
  const ordinary = await f.hub.runner.start(f.chat.id, '请调用伙伴，先走普通委派', [], { companionId: f.id });
  await ordinary.done;
  assert.equal(f.store.lastAssistant(f.chat.id).details.workflowRun?.kind ?? 'call', 'call');
  assert.equal(f.bond.summary(worker).coWorkCount, 1);
  assert.equal(f.summary().coWorkCount, 1);
  const mount = await f.request('/chats/' + f.chat.id + '/collab', 'PUT', {
    collabId: 'builtin_erwin_levi', assignments: { erwin: f.id, levi: worker },
  });
  const payload = { requestId: 'collab-root', text: '校核协作' };
  const result = await f.request('/chats/' + f.chat.id + '/collab/run', 'POST', { ...payload, mountId: mount.id });
  await f.workflows.runs.get(result.run)?.promise;
  assert.equal((await f.request('/collab-mounts/' + mount.id + '/run', 'POST', payload)).run, result.run);
  assert.equal(f.bond.summary(worker).coWorkCount, 2);
  assert.equal(f.summary().coWorkCount, 2);
  const calls = f.store.messages(f.chat.id).filter(m => m.details.workflowRun?.kind === 'call');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(m => m.details.workflowRun.workId === ordinary.user.details.workId));
  const root = f.store.messageById(f.chat.id, result.message.id).details.workflowRun;
  assert.equal(root.workId, result.user.details.workId);
  assert.deepEqual(root.steps.filter(step => step.callId).map(step => step.companionId), [worker, worker]);
});


test('two accepted interactions compete atomically for the final point', async t => {
  const f = await fixture(t);
  f.award('cowork', 35, 'cowork');
  f.award('presence', 15, 'presence');
  f.award('minigame', 15, 'game');
  f.award('interaction', 4, 'previous-interaction');
  await f.request('/intimacy/state');
  const payload = { companionId: f.id, roomId: f.room.id };
  const results = await Promise.all(['pat','greet'].map(action => f.request('/intimacy/interact', 'POST', {
    ...payload, action, clientEventId: 'once-' + action,
  })));
  assert.deepEqual(results.map(r => r.appliedDelta).sort(), [0,1]);
  assert.equal(f.summary().todayPoints, 70);
  assert.equal(f.summary().interactionCount, 3);
  const duplicate = await f.request('/intimacy/interact', 'POST', { ...payload, action: 'pat', clientEventId: 'once-pat' });
  assert.deepEqual(duplicate, results[0]);
  assert.equal(f.summary().interactionCount, 3);
});

test('failed receipt persistence rolls back user and assistant together', async t => {
  const f = await fixture(t);
  const db = f.store.db;
  const path = '/chats/' + f.chat.id + '/messages';
  const payload = { text: '原子请求', requestId: 'atomic', companionId: f.id };
  db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON request_receipts BEGIN SELECT RAISE(ABORT,'receipt fault'); END");
  await assert.rejects(f.request(path, 'POST', payload), /receipt fault/);
  assert.equal(f.store.messages(f.chat.id).length, 0);
  assert.equal(f.summary().coWorkCount, 0);
  db.exec('DROP TRIGGER fail_receipt');
  const run = await f.request(path, 'POST', payload);
  await f.hub.runner.active.get(f.chat.id)?.done;
  assert.equal(f.summary().coWorkCount, 1);
  assert.equal((await f.request(path, 'POST', payload)).id, run.id);
});


test('five HTTP entry points reuse the original receipt after binding, name and mount changes', async t => {
  const f = await fixture(t);
  const other = f.workflows.createCompanion({model:'fixture-model', name: '第二席' });
  f.workflows.addMember(f.room.id, other.id);
  const chat = '/chats/' + f.chat.id;
  const receipts = f.store.db.prepare('SELECT companion_id,targets_json FROM request_receipts WHERE request_id=?');
  const replay = async (path, payload, first) => {
    const again = await f.request(path, 'POST', payload);
    assert.equal(again.user?.id, first.user?.id);
    assert.equal(again.assistant?.id || again.message?.id, first.assistant?.id || first.message?.id);
    await assert.rejects(f.request(path, 'POST', { ...payload, text: '不同的原始载荷' }), { status: 409 });
  };

  f.store.setSetting('world.chatCompanions', { [f.chat.id]: f.id });
  const messagePayload = { text: '原绑定任务', requestId: 'replay-message' };
  const message = await f.request(chat + '/messages', 'POST', messagePayload);
  await f.hub.runner.active.get(f.chat.id)?.done;
  f.store.setSetting('world.chatCompanions', { [f.chat.id]: other.id });
  await replay(chat + '/messages', messagePayload, message);
  await assert.rejects(f.request(chat + '/messages', 'POST', { ...messagePayload, companionId: other.id }), { status: 409 });
  assert.equal(receipts.get(messagePayload.requestId).companion_id, f.id);

  const dispatchPayload = { text: '@远航助手 请复核', requestId: 'replay-dispatch' };
  const dispatch = await f.request(chat + '/dispatch', 'POST', dispatchPayload);
  await f.workflows.runs.get(dispatch.message.details.workflowRun.id)?.promise;
  f.workflows.updateCompanion(f.id, { name: '改名的远航助手' });
  await replay(chat + '/dispatch', dispatchPayload, dispatch);
  assert.equal(receipts.get(dispatchPayload.requestId).companion_id, f.id);

  const workflow = await f.request('/workflows', 'POST', { name: '冻结席位', stages: [
    { name: '复核', positions: [{ id: 'verify', name: '复核席', task: '检查数据' }] },
  ] });
  const mount = await f.request(chat + '/mounts', 'POST', {
    workflowId: workflow.id, trigger: { type: 'manual' }, assignments: { verify: f.id },
  });
  const mountPath = '/mounts/' + mount.id;
  const workPayload = { text: '原工位任务', requestId: 'replay-workflow' };
  const work = await f.request(mountPath + '/run', 'POST', workPayload);
  await f.workflows.runs.get(work.run)?.promise;
  await f.request(mountPath, 'PATCH', { assignments: { verify: other.id } });
  await replay(mountPath + '/run', workPayload, work);
  await f.request(mountPath, 'DELETE');
  await replay(mountPath + '/run', workPayload, work);
  assert.deepEqual(JSON.parse(receipts.get(workPayload.requestId).targets_json).seats, [{ positionId: 'verify', companionId: f.id }]);

  const collab = await f.request(chat + '/collab', 'PUT', {
    collabId: 'builtin_erwin_levi', assignments: { erwin: f.id, levi: other.id },
  });
  const collabPath = '/collab-mounts/' + collab.id;
  const chatPayload = { text: '从对话发起', requestId: 'replay-chat-collab', mountId: collab.id };
  const collabPayload = { text: '从挂载发起', requestId: 'replay-mounted-collab' };
  const chatRun = await f.request(chat + '/collab/run', 'POST', chatPayload);
  await f.workflows.runs.get(chatRun.run)?.promise;
  const mountedRun = await f.request(collabPath + '/run', 'POST', collabPayload);
  await f.workflows.runs.get(mountedRun.run)?.promise;
  await f.request(collabPath, 'PATCH', { assignments: { erwin: other.id, levi: f.id } });
  await replay(chat + '/collab/run', chatPayload, chatRun);
  await replay(collabPath + '/run', collabPayload, mountedRun);
  await f.request(collabPath, 'DELETE');
  await replay(chat + '/collab/run', chatPayload, chatRun);
  await replay(collabPath + '/run', collabPayload, mountedRun);
  await replay(collabPath + '/run', { text: chatPayload.text, requestId: chatPayload.requestId }, chatRun);
  const target = JSON.parse(receipts.get(collabPayload.requestId).targets_json);
  assert.deepEqual(target.seats, [{ roleId: 'erwin', companionId: f.id }, { roleId: 'levi', companionId: other.id }]);
});

test('restart settles committed messages and cards even when the first outbox insert fails', async t => {
  const f = await fixture(t);
  const date = new Date(2026, 10, 2, 12);
  f.bond.flushPending = () => {};
  const one = await f.request('/chats/' + f.chat.id + '/messages', 'POST', {
    text: '终态与发件箱都落盘', companionId: f.id,
  });
  await f.hub.runner.active.get(f.chat.id)?.done;
  const db = f.store.db;
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_bond_pending').get().n, 1);
  assert.equal(f.store.messageById(f.chat.id, one.assistant.id).details.bondSettlement.companionId, f.id);
  db.exec("CREATE TRIGGER first_outbox_fault BEFORE INSERT ON companion_bond_pending BEGIN SELECT RAISE(ABORT,'first write failed'); END");
  const work = await f.request('/chats/' + f.chat.id + '/dispatch', 'POST', { text: '@远航助手 写入第二份终态' });
  await f.workflows.runs.get(work.message.details.workflowRun.id)?.promise;
  const card = f.store.messageById(f.chat.id, work.message.id);
  assert.equal(card.status, 'complete');
  assert.equal(card.details.workflowRun.bondSettlements[0].companionId, f.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_bond_pending').get().n, 1);
  assert.equal(f.summary().coWorkCount, 0);
  await f.hub.close();
  f.hub.close = async () => {};
  const restarted = createHub({ port: 0, dataDir: f.dataDir, registry, intimacyClock: { now: () => +date } });
  t.after(() => restarted.close());
  assert.equal(restarted.intimacy.summary(f.id).coWorkCount, 2);
  assert.equal(restarted.intimacy.summary(f.id).todayPoints, 18);
  restarted.intimacy.flushPending();
  assert.equal(restarted.intimacy.summary(f.id).coWorkCount, 2);
  assert.equal(restarted.store.db.prepare('SELECT count(*) AS n FROM companion_bond_pending').get().n, 0);
});

test('SSE failure leaves completed replies intact and advances the queue', async t => {
  const gate = Promise.withResolvers();
  let count = 0;
  const f = await fixture(t, { codex: async args => {
    if (++count === 1) await gate.promise;
    await reply(args);
  } });
  t.after(() => gate.resolve());
  f.bond.broadcast = () => { throw new Error('SSE down'); };
  const first = await f.hub.runner.start(f.chat.id, '先结算', [], { companionId: f.id });
  f.hub.runner.enqueue(f.chat.id, { clientId: 'next-while-sse-fails', text: '继续队列', provider: 'codex',
    companion: { id: f.id, name: f.companion.name } });
  gate.resolve();
  await first.done;
  await eventually(() => f.summary().coWorkCount === 2);
  assert.equal(f.store.queue.list(f.chat.id).length, 0);
  assert.equal(f.store.messages(f.chat.id).filter(row => row.role === 'assistant' && row.status === 'complete').length, 2);
});

test('two independent SQLite writers compete for one remaining daily point', async t => {
  const f = await fixture(t);
  f.award('cowork', 35, 'work');
  f.award('presence', 15, 'presence');
  f.award('minigame', 15, 'game');
  f.award('interaction', 4, 'interaction');
  const { Worker } = await import('node:worker_threads');
  const source = [
    "import { parentPort,workerData } from 'node:worker_threads';",
    "import { Store } from " + JSON.stringify(new URL('../src/storage.mjs', import.meta.url).href) + ';',
    "import { Intimacy } from " + JSON.stringify(new URL('../src/intimacy.mjs', import.meta.url).href) + ';',
    'const store=new Store(workerData.file), bond=new Intimacy({store,now:()=>workerData.now});',
    "parentPort.once('message',()=>{ const result=bond.interact(workerData.event); parentPort.postMessage(result.appliedDelta); store.close(); });",
    "parentPort.postMessage('ready');",
  ].join('\n');
  const url = new URL('data:text/javascript,' + encodeURIComponent(source));
  const workers = ['pat','greet'].map(action => new Worker(url, { workerData: {
    file: join(f.dataDir, 'hub.sqlite'), now: +new Date(2026, 10, 2, 12),
    event: { action, roomId: f.room.id, companionId: f.id, clientEventId: action + '-worker' },
  } }));
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  const listen = worker => new Promise((resolve,reject) => {
    const done = value => { worker.off('error',reject); resolve(value); };
    worker.once('message',done);
    worker.once('error',reject);
  });
  assert.deepEqual(await Promise.all(workers.map(listen)), ['ready','ready']);
  const finished = workers.map(listen);
  workers.forEach(worker => worker.postMessage('start'));
  assert.deepEqual((await Promise.all(finished)).sort(), [0,1]);
  assert.equal(f.summary().todayPoints, 70);
});

test('a single window rebuilds continuity after a lease change or a 20 second hide', async t => {
  const f = await fixture(t);
  let sequence = 0, leaseId = 1;
  const ping = (roomId, state = 'ping', seq = ++sequence) => f.bond.presence({
    windowId: 'single', leaseId, roomId, state, sequence: seq, companionIds: [f.id],
  });
  ping(f.room.id);
  for (let i = 0; i < 4; i++) { f.advance(60_000); ping(f.room.id); }
  f.advance(60_000);
  leaseId++;
  ping(f.second.id); // A replacement lease works without an earlier stop.
  assert.equal(f.summary().presenceMinutes, 0);
  assert.equal(f.store.db.prepare('SELECT room_id FROM companion_presence_leases').get().room_id, 'default');
  for (let i = 0; i < 4; i++) { f.advance(60_000); ping(f.second.id); }
  ping(f.second.id, 'stop');
  ping(f.second.id, 'ping', sequence - 1); // In-flight ping arrived after the stop.
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM companion_presence_leases').get().n, 0);
  f.advance(20_000);
  leaseId++;
  ping(f.second.id);
  f.advance(60_000);
  ping(f.second.id);
  assert.equal(f.summary().presenceMinutes, 0);
  for (let i = 0; i < 4; i++) { f.advance(60_000); ping(f.second.id); }
  assert.equal(f.summary().presenceMinutes, 5);
  leaseId++;
  ping(f.room.id, 'stop', sequence + 2); // New room was hidden before its first ping reached the server.
  ping(f.room.id, 'ping', sequence + 1);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM companion_presence_leases').get().n, 0);
});

test('another visible window keeps continuity across staggered and overlapping heartbeats', async t => {
  const f = await fixture(t);
  const ping = (windowId, roomId = f.room.id, state = 'ping', leaseId = 1) =>
    f.bond.presence({ windowId, leaseId, roomId, state, companionIds: [f.id] });
  ping('always-visible'); ping('travelling');
  for (let i = 0; i < 3; i++) { f.advance(60_000); ping('always-visible'); ping('travelling'); }
  f.advance(10_000); ping('travelling', f.room.id, 'stop');
  f.advance(10_000); ping('travelling', f.second.id, 'ping', 2);
  f.advance(30_000); ping('travelling', f.second.id, 'ping', 2);
  f.advance(10_000); ping('always-visible'); // Its interval bridges the temporary disjoint spans.
  f.advance(50_000); ping('travelling', f.second.id, 'ping', 2);
  f.advance(10_000); ping('always-visible');
  assert.equal(f.summary().presenceMinutes, 5);
  assert.equal(f.summary().points, 3);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM companion_bond_events WHERE source='presence'").get().n, 1);
});

for (const oldStop of ['late', 'lost']) {
  test(`a new presence generation starts at zero if the old stop is ${oldStop}`, async t => {
    const f = await fixture(t);
    const packet = (leaseId, sequence, state = 'ping') => ({
      windowId: 'recovering', leaseId, sequence, roomId: f.room.id, state, companionIds: [f.id],
    });
    const presence = args => f.bond.presence(args);
    const current = () => f.store.db.prepare('SELECT lease_id,stopped FROM companion_presence_windows').get();
    const accumulated = () => f.store.db.prepare('SELECT accumulated_ms FROM companion_presence_state').get().accumulated_ms;
    presence(packet(1, 1));
    for (let i = 2; i <= 5; i++) {
      f.advance(60_000);
      presence(packet(1, i));
    }
    assert.equal(accumulated(), 240_000);
    f.advance(80_000);
    presence(packet(2, 7));
    assert.equal(accumulated(), 0);
    assert.equal(f.summary().presenceMinutes, 0);
    const restarted = new Intimacy({ store: f.store, now: f.bond.now });
    if (oldStop === 'late') restarted.presence(packet(1, 6, 'stop'));
    restarted.presence(packet(1, 9)); // Older generation cannot replace the active one even with a higher sequence.
    assert.deepEqual({ ...current() }, { lease_id: 2, stopped: 0 });
    f.advance(60_000);
    restarted.presence(packet(2, 8));
    assert.equal(accumulated(), 60_000);
    assert.equal(f.summary().presenceMinutes, 0);
  });
}

test('a continuously visible window earns five minutes once while another resumes out of order', async t => {
  const f = await fixture(t);
  const ping = (windowId, leaseId, state = 'ping') => f.bond.presence({
    windowId, leaseId, state, roomId: f.room.id, companionIds: [f.id],
  });
  ping('visible', 1);
  ping('hiding', 1);
  for (let i = 0; i < 4; i++) {
    f.advance(60_000);
    ping('visible', 1);
    ping('hiding', 1);
  }
  f.advance(20_000);
  ping('hiding', 2);
  ping('hiding', 1, 'stop');
  assert.equal(f.summary().presenceMinutes, 0);
  f.advance(40_000);
  ping('visible', 1);
  assert.equal(f.summary().presenceMinutes, 5);
  f.advance(20_000);
  ping('hiding', 2);
  assert.equal(f.summary().presenceMinutes, 5);
  assert.equal(f.summary().points, 3);
  assert.equal(f.store.db.prepare('SELECT accumulated_ms FROM companion_presence_state').get().accumulated_ms, 20_000);
});

test('legacy template import preserves furniture and paired residents in the layout archive', async t => {
  const f = await fixture(t);
  const ids=['slot_1','slot_2'], refs=ids.map(id=>'comp:'+id);
  const layout={
    realm:'floating-isle',
    items:[
      {id:'single',kind:'desk-standard',x:-3,z:3,companionId:refs[0],companionIds:[]},
      {id:'shared',kind:'collab-roundtable',x:3,z:3,seats:4,companionId:refs[0],companionIds:refs},
    ],
    residents:ids.map((id,index)=>({id:refs[index],kind:'companion',companionId:id,name:'伙伴 '+index,
      mode:'pair-comb',pairPartnerId:refs[1-index],pairRole:index?'receiver':'giver',x:index,z:1})),
  };
  const pkg={format:'starport-room-template',version:1,template:{name:'旧布置',layout,
    members:ids.map((slotId,index)=>({slotId,config:{name:'伙伴 '+index,provider:'codex'}}))}};
  const {bundles:[bundle]}=await f.request('/templates/companions/import','POST',pkg);
  const [one,two]=bundle.companions.map(row=>row.id);
  assert.ok(!ids.includes(one)&&!ids.includes(two));
  const {layouts}=await f.request('/templates/layouts');
  const restored=layouts.find(row=>row.id===bundle.layoutId).layout;
  assert.equal(restored.items.find(item => item.id === 'single').companionId, 'comp:' + one);
  assert.deepEqual(restored.items.find(item => item.id === 'shared').companionIds, ['comp:' + one,'comp:' + two]);
  assert.equal(restored.residents.find(row => row.companionId === one).pairPartnerId, 'comp:' + two);
  assert.equal(restored.residents.find(row => row.companionId === two).pairPartnerId, 'comp:' + one);
  assert.equal(f.bond.summary(one).points, 0);
});


const workRequestClient = readFileSync(new URL('../public/work-request.js', import.meta.url), 'utf8');
const loadWorkRequests = () => runInNewContext(workRequestClient + '\nStarportWorkRequests', { crypto: { randomUUID } });

test('two lost acknowledgements and a manual workflow retry share one receipt and card', async t => {
  const f = await fixture(t);
  const workflow = await f.request('/workflows', 'POST', { name: '薄雾', stages: [
    { name: '核对', positions: [{ id: 'worker', name: '核对员', task: '复核' }] },
  ] });
  const mount = await f.request('/chats/' + f.chat.id + '/mounts', 'POST', {
    workflowId: workflow.id, trigger: { type: 'manual' }, assignments: { worker: f.id },
  });
  const client = loadWorkRequests();
  const path = '/mounts/' + mount.id + '/run';
  const body = { text: '按原样提交' };
  const sent = [];
  const api = async (path, method, payload) => {
    sent.push(payload.requestId);
    const accepted = await f.request(path, method, payload);
    if (sent.length <= 2) throw new TypeError('response lost');
    return accepted;
  };
  const cards = () => f.store.messages(f.chat.id).filter(row => row.details.workflowRun);
  await assert.rejects(client.post(api, path, body), /response lost/);
  assert.equal(cards().length, 1);
  assert.ok(client.has(path, { attachments: [], text: body.text }));
  const accepted = await client.post(api, path, { attachments: [], text: body.text });
  assert.equal(cards().length, 1);
  assert.equal(new Set(sent).size, 1);
  assert.equal(sent.length, 3);
  await f.workflows.runs.get(accepted.run)?.promise;
  assert.equal(client.has(path, body), false);
  const next = await client.post(api, path, body);
  await f.workflows.runs.get(next.run)?.promise;
  assert.notEqual(next.run, accepted.run);
  assert.notEqual(sent[3], sent[0]);
  assert.equal(cards().length, 2);
});

test('unconfirmed work is scoped to normalized payload and endpoint and cleared by explicit HTTP errors', async () => {
  const client = loadWorkRequests();
  const path = '/chats/qa/messages';
  const body = { text: 'hello', replyTo: { messageId: 'm1', questions: ['b', 'a'] } };
  const sent = [];
  const api = async (_, method, payload) => {
    assert.equal(method, 'POST');
    sent.push(payload.requestId);
    if (sent.length < 3) throw new SyntaxError('lost response body');
    if (sent.length === 3) throw Object.assign(new Error('confirmed 503'), { status: 503, network: true });
    return {};
  };
  await assert.rejects(client.post(api, path, body), /lost response body/);
  const same = { attachments: [], replyTo: { questions: ['b', 'a'], messageId: 'm1' }, text: 'hello' };
  assert.equal(client.has(path, same), true);
  assert.equal(client.has('/chats/qa/dispatch', same), false);
  assert.equal(client.has(path, { ...same, replyTo: { ...same.replyTo, questions: ['a', 'b'] } }), false);
  await assert.rejects(client.post(api, path, same), { status: 503 });
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent).size, 1);
  assert.equal(client.has(path, same), false);
  await client.post(api, path, same);
  assert.notEqual(sent[3], sent[0]);
});

test('bond points continue past Lv.5 (2200) and cap cleanly at 9,999,999', async t => {
  const f = await fixture(t);
  f.award('interaction', 5, 'seed-row');
  f.store.db.prepare('UPDATE companion_bonds SET points=?, level=5 WHERE companion_id=?').run(2200, f.id);
  const afterLv5 = f.award('interaction', 10, 'past-lv5');
  assert.equal(afterLv5.appliedDelta, 10);
  assert.equal(f.summary().points, 2210);
  assert.equal(f.summary().level, 5);

  f.store.db.prepare('UPDATE companion_bonds SET points=?, level=5 WHERE companion_id=?').run(9_999_995, f.id);
  const clamped = f.award('cowork', 8, 'near-cap');
  assert.equal(clamped.appliedDelta, 4);
  assert.equal(f.summary().points, 9_999_999);
  const milestoneEvent = f.store.db.prepare(
    "SELECT requested_delta, applied_delta FROM companion_bond_events WHERE dedupe_key=?",
  ).get(`milestone:${f.id}:first_cowork`);
  assert.equal(milestoneEvent.requested_delta, 15);
  assert.equal(milestoneEvent.applied_delta, 0);

  const atCap = f.award('milestone', 25, 'milestone-at-cap');
  assert.equal(atCap.appliedDelta, 0);
  assert.equal(f.summary().points, 9_999_999);
  assert.equal(f.summary().level, 5);
});

test('an accepted message retires older unconfirmed submissions in both lookup paths for its chat', async () => {
  const client = loadWorkRequests();
  const path = '/chats/qa/queue';
  const body = { text: 'Continue' };
  const lost = async () => { throw new TypeError('lost receipt'); };
  await assert.rejects(client.post(lost, path, body, { intent: 'collab-A' }), /lost receipt/);
  await assert.rejects(client.post(lost, '/chats/other/queue', body, { intent: 'other-chat' }), /lost receipt/);
  await client.post(async () => ({}), '/chats/qa/messages', { text: 'An intervening message' });
  assert.equal(client.has(path, body), false);
  assert.equal(client.retry('collab-A'), null);
  assert.equal(client.has('/chats/other/queue', body), true);
});

test('a delayed acknowledgement cannot retire a newer submission in the same chat', async () => {
  const client = loadWorkRequests();
  const path = '/chats/qa/messages';
  const oldOrder = client.started();
  const body = { text: 'newer work' };
  const loseReceipt = async () => { throw new TypeError('lost receipt'); };
  await assert.rejects(client.post(loseReceipt, path, body, { intent: 'newer' }), /lost receipt/);
  client.accepted('qa', oldOrder);
  client.accepted('qa', undefined);
  assert.equal(client.has(path, body), true);
  const laterOrder = client.started();
  client.accepted('qa', laterOrder);
  assert.equal(client.has(path, body), false);
  assert.equal(client.retry('newer'), null);
});

test('queue actions retire only the matching request and ignore its late callback', async () => {
  const client = loadWorkRequests();
  const path = '/chats/qa/queue';
  const gate = Promise.withResolvers();
  let oldId, accepted = false;
  const original = client.post(async (_path, _method, payload) => {
    oldId = payload.requestId;
    return gate.promise;
  }, path, { text: 'original' }, { intent: 'original', onAccepted: () => { accepted = true; } });
  const lost = async () => { throw new TypeError('lost receipt'); };
  await assert.rejects(client.post(lost, path, { text: 'newer' }, { intent: 'newer' }), /lost receipt/);
  client.retireQueued('different-chat', oldId);
  client.retireRevisedQueueMessage({ chat_id: 'qa', details: { queuedMessage: { clientId: oldId } } });
  assert.equal(client.has(path, { text: 'original' }), true);
  client.retireRevisedQueueMessage({ chat_id: 'qa', details: { queuedMessage: { clientId: oldId, revised: true } } });
  assert.equal(client.retry('original'), null);
  assert.equal(client.has(path, { text: 'original' }), false);
  gate.resolve({});
  await original;
  assert.equal(accepted, false);
  assert.equal(client.has(path, { text: 'newer' }), true);
});
