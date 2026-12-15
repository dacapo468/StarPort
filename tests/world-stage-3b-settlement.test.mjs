import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHub } from '../src/server.mjs';
import { withTx } from '../src/intimacy.mjs';
import { createArenaSession } from '../public/world/arena/session.js';

const arena = { gameId: 'starport-arena', chartId: 'arena-relaxed', cartridgeType: 'official' };
const rhythm = { ...arena, gameId: 'starport-rhythm', chartId: 'sunlit-starport-home' };

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-arena-test-'));
  let now = 0;
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, intimacyClock: { monotonic: () => now },
    registry: { list: async () => [], resolve: () => ({ command: process.execPath, prefixArgs: [] }), record() {} } });
  t.after(async () => { await hub.close(); await rm(dataDir, { recursive: true, force: true }); });
  const roomId = 'legacy-client';
  const companionId = hub.workflows.createCompanion({ name: '验收伙伴', provider: 'codex' }).id;
  const port = await hub.listen(), base = 'http://127.0.0.1:' + port;
  assert.notEqual(port, 3210);
  async function request(action, body, status = 200) {
    const response = await fetch(base + '/api/intimacy/minigame/' + action, {
      method: 'POST', headers: { Origin: base, 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    return response.json();
  }
  const place = async present => {
    const response = await fetch(base + '/api/world/default-roster', {
      method: 'POST', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ companionId, present }),
    });
    assert.equal(response.status, 200);
  };
  await place(true);
  const player = { roomId, companionId };
  return { hub, player, place, request, tick(ms) { now += ms; },
    start: (key, extra = {}, status = 200) => request('begin', { ...arena, ...player, clientSessionKey: key, ...extra }, status),
    finish: (sessionId, stats, status) => request('settle', { ...arena, sessionId, activePlayMs: 22_000, actionsHit: 6,
      outcome: 'win', completed: true, ...stats }, status),
  };
}

test('arena validates completion, active time, hits, outcome and membership on the official route', async t => {
  const f = await fixture(t);
  for (const [index, server, stats, reason] of [
    [0, 19_999, { activePlayMs: 19_999 }, 'duration_too_short'],
    [1, 22_000, { activePlayMs: 23_501 }, 'invalid_active_play_time'],
    [2, 182_000, { activePlayMs: 181_501 }, 'invalid_active_play_time'],
    [3, 22_000, { completed: false }, 'completion_too_short'],
    [4, 22_000, { actionsHit: 5 }, 'insufficient_participation'],
    [5, 22_000, { actionsHit: 67 }, 'invalid_action_count'],
  ]) {
    const { sessionId } = await f.start('reject-' + index);
    f.tick(server);
    assert.equal((await f.finish(sessionId, stats)).reason, reason);
  }
  const { sessionId } = await f.start('valid');
  f.tick(22_000);
  await f.finish(sessionId, { outcome: 'abort' }, 400);
  assert.equal((await f.finish(sessionId, { notesHit: 6 })).reason, 'community_cartridge_excluded');
  assert.equal((await f.finish(sessionId)).appliedDelta, 10);
  const removed = await f.start('membership-lost');
  f.tick(22_000);
  await f.place(false);
  assert.equal((await f.finish(removed.sessionId)).reason, 'companion_not_in_scene');
  await f.start('cannot-rebegin-after-leaving', {}, 403);
});

test('session and terminal receipt identities reject reusing keys across games or modes', async t => {
  const f = await fixture(t);
  const { sessionId } = await f.start('identity', { paused: true });
  const wrongMode = { ...arena, chartId: 'arena-spirited' };
  await f.start('identity', rhythm, 409);
  await f.start('identity', { ...wrongMode, paused: true }, 409);
  await f.start('identity', { paused: false }, 409);
  assert.equal((await f.start('other', rhythm)).reason, 'session_in_progress');
  await f.request('cancel', { ...wrongMode, ...f.player, clientSessionKey: 'identity', paused: true }, 409);
  await f.request('cancel', { ...arena, ...f.player, clientSessionKey: 'identity', paused: false }, 409);
  await f.finish(sessionId, wrongMode, 409);
  await f.request('settle', { ...rhythm, sessionId, activePlayMs: 68900, notesHit: 124, completed: true }, 409);
  await f.request('resume', { sessionId, edgeSeq: 1, attempt: 1 });
  f.tick(22_000);
  const receipt = await f.finish(sessionId, { outcome: 'lose' });
  assert.equal(receipt.appliedDelta, 10);
  assert.deepEqual(await f.finish(sessionId, { outcome: 'lose' }), receipt);
  await f.finish(sessionId, wrongMode, 409);
  await f.start('identity', rhythm, 409);
  for (const key of ['cancelled-first', 'cancelled-after']) {
    if (key === 'cancelled-after') await f.start(key, { paused: true });
    const cancelled = await f.request('cancel', { ...arena, ...f.player, clientSessionKey: key, paused: true });
    assert.equal(cancelled.reason, 'cancelled');
    assert.deepEqual(await f.start(key, { paused: true }), cancelled);
    await f.start(key, { ...wrongMode, paused: true }, 409);
  }
  assert.equal((await f.start('invalid-chart', { chartId: rhythm.chartId })).reason, 'community_cartridge_excluded');
});

test('both games share the daily cap, with full reward for every arena outcome', async t => {
  for (const outcome of ['win', 'lose', 'draw']) await t.test(outcome, async t => {
    const f = await fixture(t);
    withTx(f.hub.store.db, () => f.hub.intimacy.awardTx({
      companionId: f.player.companionId, source: 'cowork', delta: 45, dedupeKey: 'cowork',
    }));
    const { sessionId } = await f.start('arena');
    f.tick(22_000);
    assert.equal((await f.finish(sessionId, { outcome })).appliedDelta, 10);
    const rhythmRun = await f.start('rhythm', rhythm);
    f.tick(68_900);
    assert.equal((await f.request('settle', { ...rhythm, sessionId: rhythmRun.sessionId, activePlayMs: 68_900,
      notesHit: 124, completed: true })).appliedDelta, 10);
    const last = await f.start('last-points');
    f.tick(22_000);
    assert.equal((await f.finish(last.sessionId, { outcome })).appliedDelta, 5);
    const next = await f.start('after-cap');
    f.tick(22_000);
    assert.equal((await f.finish(next.sessionId, { outcome })).appliedDelta, 0);
  });
});

test('arena clock retries after 14 and 20 minute waits, ignoring old and equal attempts', async t => {
  const f = await fixture(t);
  for (const wait of [14, 20]) {
    const { sessionId } = await f.start('retry-' + wait, { paused: true });
    const edge = { sessionId, edgeSeq: 1 };
    await f.request('resume', { ...edge, attempt: 1 });
    await f.request('resume', { ...edge, attempt: 2 });
    f.tick(wait * 60_000);
    await f.request('resume', { ...edge, attempt: 3 });
    const session = f.hub.intimacy.worldMinigames.get(sessionId);
    const start = session.activeSince;
    f.tick(4000);
    for (const attempt of [undefined, 1, 2, 3]) await f.request('resume', { ...edge, attempt });
    assert.equal(session.activeSince, start);
    f.tick(18_000);
    await f.request('pause', { sessionId, edgeSeq: 2 });
    f.tick(22_000);
    const result = await f.finish(sessionId);
    assert.equal(result.serverActiveMs, 22_000);
    assert.equal(result.eligible, true);
  }
});

test('client retries an immutable arena settlement without cancelling or reallocating the round', async () => {
  const calls = [];
  let dropped = 0;
  const api = async (path, method, body) => {
    const action = path.split('/').at(-1);
    calls.push({ action, body });
    if (action === 'begin') return { sessionId: 'session' };
    if (action === 'resume') return { ok: true, edgeSeq: body.edgeSeq, paused: false };
    if (action === 'settle' && ++dropped <= 2) throw new TypeError('lost reply');
    return { eligible: true, appliedDelta: 10 };
  };
  const client = createArenaSession({ api, roomId: 'room', companion: { id: 'c', official: true } });
  client.open();
  await client.edge(false);
  await assert.rejects(client.finish({ actionsHit: 6, activePlayMs: 22000, outcome: 'win' }), /lost reply/);
  assert.equal((await client.finish({ actionsHit: 99, activePlayMs: 50000, outcome: 'draw' })).appliedDelta, 10);
  client.cancel();
  const settlements = calls.filter(call => call.action === 'settle');
  assert.equal(settlements.length, 3);
  assert.deepEqual(settlements[0], settlements[2]);
  assert.equal(calls.some(call => call.action === 'cancel'), false);
});

test('leaving a completed arena dispatches its original settlement with keepalive', async () => {
  const calls = [];
  const pending = Promise.withResolvers();
  const client = createArenaSession({ roomId: 'room', companion: { id: 'c', official: true },
    api(path, method, body, retried, options) {
      const action = path.split('/').at(-1);
      calls.push({ action, body, options });
      if (action === 'begin') return Promise.resolve({ sessionId: 'session' });
      if (action === 'resume') return Promise.resolve({ ok: true, edgeSeq: body.edgeSeq, paused: false });
      return options.keepalive ? Promise.resolve({ eligible: true }) : pending.promise;
    },
  });
  client.open();
  await client.edge(false);
  const finish = client.finish({ actionsHit: 8, activePlayMs: 25000, outcome: 'lose' });
  await new Promise(resolve => setImmediate(resolve));
  client.cancel();
  client.cancel();
  const settlement = calls.filter(call => call.action === 'settle');
  assert.equal(settlement.length, 2);
  assert.equal(settlement[1].options.keepalive, true);
  assert.deepEqual(settlement[1].body, settlement[0].body);
  assert.equal(calls.some(call => call.action === 'cancel'), false);
  pending.resolve({ eligible: true });
  await finish;
});

test('two dropped pauses replay the same edge, report server expiry after 20m, and allow a fresh start', async t => {
  const f = await fixture(t);
  const edges = [];
  const make = () => createArenaSession({
    roomId: f.player.roomId, companion: { id: f.player.companionId, official: true },
    async api(path, method, body) {
      const action = path.split('/').at(-1);
      if (action === 'pause') {
        edges.push(body.edgeSeq);
        if (edges.length <= 2) throw new TypeError('pause not delivered');
      }
      return f.request(action, body);
    },
  });
  const client = make();
  client.open();
  assert.ok((await client.edge(false)).eligible);
  await assert.rejects(client.edge(true), /pause not delivered/);
  f.tick(20 * 60_000);
  const expired = await client.edge(false);
  assert.equal(expired.eligible, false);
  assert.equal(expired.reason, 'session_expired');
  assert.deepEqual(edges, [2, 2, 2]);
  const next = make();
  next.open();
  assert.ok((await next.edge(false)).eligible);
});
