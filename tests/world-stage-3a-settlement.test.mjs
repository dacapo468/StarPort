import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { withTx } from '../src/intimacy.mjs';

const endpoint = '/api/intimacy/minigame/';
const official = { gameId: 'starport-rhythm', chartId: 'sunlit-starport-home', cartridgeType: 'official' };
const chart = JSON.parse(await readFile(new URL('../public/world/rhythm/sunlit-starport-home.json', import.meta.url), 'utf8'));
const chart6 = JSON.parse(await readFile(new URL('../public/world/rhythm/sunlit-starport-home-6k.json', import.meta.url), 'utf8'));
const registry = { list: async () => [], resolve: () => null, record() {}, probe: async () => ({}) };

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-stage3a-bond-'));
  let monotonic = 0, clock = +new Date(2026, 9, 1, 12);
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, registry,
    intimacyClock: { now: () => clock, monotonic: () => monotonic } });
  t.after(async () => { await hub.close(); await rm(dataDir, { recursive: true, force: true }); });
  const companionId = hub.workflows.createCompanion({ name: '陪伴验收', provider: 'codex' }).id;
  const local = 'http://127.0.0.1:' + await hub.listen();
  const roster = await fetch(local + '/api/world/default-roster', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': hub.token },
    body: JSON.stringify({ companionId }),
  });
  assert.equal(roster.status, 200);
  const raw = (action, body, { base = local, token = hub.token, origin = base } = {}) => fetch(base + endpoint + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token, Origin: origin },
    body: JSON.stringify(body),
  });
  const request = async (action, body, status = 200) => {
    const response = await raw(action, body);
    assert.equal(response.status, status);
    return response.json();
  };
  const input = { ...official, companionId };
  const begin = (clientSessionKey, extra = {}) => request('begin', { ...input, clientSessionKey, ...extra });
  const settle = (sessionId, extra = {}) => request('settle', { ...official, sessionId, activePlayMs: 30_000,
    notesHit: 12, completed: false, ...extra });
  return { hub, raw, request, input, begin, settle, tick: ms => monotonic += ms,
    wallTick: ms => clock += ms, summary: () => hub.intimacy.summary(companionId) };
}

test('6K settles against its own official chart and shares the same bond ledger as 4K', async t => {
  const f = await fixture(t);
  const identity = { ...official, chartId: chart6.id };
  const { sessionId } = await f.begin('official-six', identity);
  assert.ok(sessionId);
  f.tick(chart6.durationMs);
  const score = { activePlayMs: chart6.durationMs, notesHit: chart6.notes.length, completed: true };
  const result = await f.settle(sessionId, { ...identity, ...score });
  assert.equal(result.eligible, true);
  assert.equal(result.appliedDelta, 10);
  assert.equal((await f.settle(sessionId, { ...identity, ...score })).appliedDelta, 10);
  const four = await f.begin('official-four');
  f.tick(chart.durationMs);
  assert.equal((await f.settle(four.sessionId, score)).reason, 'invalid_note_count');
  assert.equal(f.summary().todayBuckets.minigame, 10);
  const row = f.hub.store.db.prepare("SELECT meta FROM companion_bond_events WHERE source='minigame'").get();
  assert.equal(JSON.parse(row.meta).chartId, chart6.id);
  assert.equal((await f.begin('external-six', { ...identity, cartridgeType: 'community' })).eligible, false);
});

test('official settlement requires loopback authorization and rejects community metadata even with official IDs', async t => {
  const f = await fixture(t);
  assert.equal((await f.raw('begin', {}, { token: '' })).status, 401);
  assert.equal((await f.raw('begin', {}, { origin: 'http://outside.invalid' })).status, 403);
  f.hub.mobileServer.listen(0, '127.0.0.1');
  await once(f.hub.mobileServer, 'listening');
  const base = 'http://127.0.0.1:' + f.hub.mobileServer.address().port;
  for (const action of ['begin', 'pause', 'resume', 'cancel', 'settle']) {
    const response = await f.raw(action, {}, { base });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: '此操作仅限电脑端' });
  }
  for (const extra of [{ cartridgeType: 'community', hostSource: 'official-host' },
    { hostSource: 'official-host' }, { chartId: 'imported-chart' }, { gameId: 'starport-arena' },
    { chart: { ...chart } }, { cartridgeType: undefined }]) {
    assert.equal((await f.begin('forgery', extra)).reason, 'community_cartridge_excluded');
  }
  assert.equal(f.hub.intimacy.worldMinigames.size, 0);
  const { sessionId } = await f.begin('official');
  f.tick(30_000);
  assert.equal((await f.settle(sessionId, { cartridgeType: 'community' })).reason, 'community_cartridge_excluded');
  assert.equal((await f.settle(sessionId)).appliedDelta, 5);
});

test('initial pause and interruptions are removed from monotonic active time, with idempotent clock edges', async t => {
  const f = await fixture(t);
  const parked = await f.begin('parked', { paused: true });
  f.tick(31_000);
  f.wallTick(3_600_000);
  const parkedReceipt = await f.settle(parked.sessionId);
  assert.equal(parkedReceipt.reason, 'duration_too_short');
  assert.equal(parkedReceipt.serverActiveMs, 0);
  const { sessionId } = await f.begin('interrupted', { paused: true });
  const edge = (action, edgeSeq, status) => f.request(action, { sessionId, edgeSeq }, status);
  await edge('resume', 2, 409);
  assert.equal((await edge('resume', 1)).paused, false);
  f.tick(14_000);
  assert.equal((await edge('pause', 2)).paused, true);
  f.tick(15_000);
  assert.equal((await edge('pause', 2)).paused, true);
  f.tick(10_000);
  assert.equal((await edge('resume', 3)).paused, false);
  assert.equal((await edge('pause', 2)).paused, false);
  f.tick(16_000);
  const receipt = await f.settle(sessionId);
  assert.equal(receipt.serverActiveMs, 30_000);
  assert.equal(receipt.appliedDelta, 5);
});

test('replaying a lost resume receipt excludes a 14 or 20 minute wait from play and the run deadline', async t => {
  for (const minutes of [14, 20]) await t.test(`${minutes} minutes`, async t => {
    const f = await fixture(t);
    const { sessionId } = await f.begin('lost-receipt', { paused: true });
    const input = { sessionId, edgeSeq: 1 };
    await f.request('resume', { ...input, attempt: 1 });
    f.tick(250);
    await f.request('resume', { ...input, attempt: 2 });
    f.tick(minutes * 60_000);
    assert.deepEqual(await f.request('resume', { ...input, attempt: 3 }),
      { ok: true, eligible: true, edgeSeq: 1, paused: false });
    f.tick(chart.durationMs);
    const score = { activePlayMs: chart.durationMs, notesHit: chart.notes.length, completed: true };
    const receipt = await f.settle(sessionId, score);
    assert.equal(receipt.appliedDelta, 10);
    assert.equal(receipt.serverActiveMs, chart.durationMs);
    assert.deepEqual(await f.settle(sessionId, score), receipt);
    assert.equal(f.summary().minigameCount, 1);
  });
});

test('late, duplicate and legacy resume requests cannot move the confirmed playback clock', async t => {
  const f = await fixture(t);
  const { sessionId } = await f.begin('reordered-resume', { paused: true });
  const input = { sessionId, edgeSeq: 1 };
  f.tick(250);
  const confirmation = await f.request('resume', { ...input, attempt: 2 });
  assert.deepEqual(confirmation, { ok: true, eligible: true, edgeSeq: 1, paused: false });
  const session = f.hub.intimacy.worldMinigames.get(sessionId);
  const start = session.activeSince;
  f.tick(4000);
  for (const duplicate of [{ ...input, attempt: 1 }, { ...input, attempt: 2 }, input]) {
    assert.deepEqual(await f.request('resume', duplicate), confirmation);
    assert.equal(session.activeSince, start);
    assert.equal(session.lastAttempt, 2);
  }
  f.tick(chart.durationMs - 4000);
  const score = { activePlayMs: chart.durationMs, notesHit: chart.notes.length, completed: true };
  const receipt = await f.settle(sessionId, score);
  assert.equal(receipt.serverActiveMs, chart.durationMs);
  assert.equal(receipt.appliedDelta, 10);
});

test('malformed attempt numbers cannot renew a running interval', async t => {
  const f = await fixture(t);
  const { sessionId } = await f.begin('invalid-attempt', { paused: true });
  await f.request('resume', { sessionId, edgeSeq: 1, attempt: 1 });
  f.tick(4000);
  for (const attempt of [0, -1, 1.5, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    await f.request('resume', { sessionId, edgeSeq: 1, attempt }, 400);
  }
  await f.request('resume', { sessionId, attempt: 2 }, 400);
  const session = f.hub.intimacy.worldMinigames.get(sessionId);
  assert.equal(session.lastAttempt, 1);
  assert.equal(session.activeSince, 0);
});

test('a repeated current resume preserves earlier play, and older edges cannot reset the clock', async t => {
  const f = await fixture(t);
  const { sessionId } = await f.begin('banked-play', { paused: true });
  const edge = (action, edgeSeq, attempt) => f.request(action, { sessionId, edgeSeq, attempt });
  await edge('resume', 1);
  f.tick(13_000);
  await edge('pause', 2);
  assert.equal((await edge('resume', 1)).paused, true);
  await edge('resume', 3, 1);
  f.tick(20 * 60_000);
  assert.equal((await edge('resume', 1)).reason, 'session_expired');
  assert.equal((await edge('resume', 4)).reason, 'session_expired');
  await edge('resume', 3, 2);
  f.tick(17_000);
  assert.equal((await f.settle(sessionId)).serverActiveMs, 30_000);
});

test('a stale running round cannot settle or retake its slot after another window starts', async t => {
  const f = await fixture(t);
  const idle = await f.begin('idle', { paused: true });
  await f.request('resume', { sessionId: idle.sessionId, edgeSeq: 1 });
  f.tick(20 * 60_000);
  const score = { activePlayMs: chart.durationMs, notesHit: chart.notes.length, completed: true };
  const expired = await f.settle(idle.sessionId, score);
  assert.equal(expired.reason, 'session_expired');
  assert.equal(expired.appliedDelta, 0);
  assert.equal((await f.request('resume', { sessionId: idle.sessionId, edgeSeq: 1 })).reason, 'session_expired');
  const stale = await f.begin('stale', { paused: true });
  await f.request('resume', { sessionId: stale.sessionId, edgeSeq: 1 });
  f.tick(15 * 60_000 - 1);
  assert.equal((await f.begin('too-soon')).reason, 'session_in_progress');
  f.tick(1);
  const next = await f.begin('other-window', { paused: true });
  assert.equal(next.eligible, true);
  assert.equal((await f.request('resume', { sessionId: stale.sessionId, edgeSeq: 1 })).reason, 'session_expired');
  assert.equal((await f.begin('third-window')).reason, 'session_in_progress');
  assert.equal(f.summary().minigameCount, 0);
});

test('retrying a running interval never extends the two-hour session lifetime', async t => {
  const f = await fixture(t);
  const { sessionId } = await f.begin('total-lifetime', { paused: true });
  const input = { sessionId, edgeSeq: 1 };
  await f.request('resume', { ...input, attempt: 1 });
  f.tick(2 * 60 * 60_000 - 1);
  assert.equal((await f.request('resume', { ...input, attempt: 2 })).eligible, true);
  f.tick(1);
  assert.equal((await f.request('resume', { ...input, attempt: 3 })).reason, 'session_expired');
  assert.equal((await f.begin('fresh')).eligible, true);
});

test('settlement rejects time inflation, early completion, idle participation and impossible hit totals', async t => {
  const f = await fixture(t);
  const cases = [
    ['zero-hit', { notesHit: 0 }, 'insufficient_participation'],
    ['too-many', { notesHit: chart.notes.length }, 'invalid_note_count'],
    ['wall-clock', { activePlayMs: 31_501 }, 'invalid_active_play_time'],
    ['early-completion', { completed: true }, 'completion_too_short'],
  ];
  for (const [key, extra, reason] of cases) {
    const { sessionId } = await f.begin(key);
    f.tick(30_000);
    const receipt = await f.settle(sessionId, extra);
    assert.equal(receipt.eligible, false);
    assert.equal(receipt.reason, reason);
    assert.deepEqual(await f.settle(sessionId), receipt);
  }
  assert.equal(f.summary().minigameCount, 0);
});

test('a duplicate begin is stable and losing a companion slot cannot disturb its owner', async t => {
  const f = await fixture(t);
  const [first, competing] = await Promise.all([f.begin('window-a'), f.begin('window-b')]);
  const [owner, rejected] = first.eligible ? [first, competing] : [competing, first];
  const key = first.eligible ? 'window-a' : 'window-b';
  assert.equal(rejected.reason, 'session_in_progress');
  assert.deepEqual(await f.begin(key), owner);
  assert.deepEqual(await f.begin(key, { roomId: 'old-link' }), owner);
  await f.request('begin', { ...f.input, companionId: 'another-companion', clientSessionKey: key }, 409);
  f.tick(30_000);
  const final = await f.settle(owner.sessionId);
  assert.equal(final.appliedDelta, 5);
  assert.deepEqual(await f.begin(key), owner);
  assert.deepEqual(await f.settle(owner.sessionId, { notesHit: 13 }), final);
  const cancellable = await f.begin('cancel');
  const payload = { sessionId: cancellable.sessionId };
  const cancelled = await f.request('cancel', payload);
  assert.equal(cancelled.reason, 'cancelled');
  assert.deepEqual(await f.request('cancel', payload), cancelled);
  assert.equal((await f.begin('next')).eligible, true);
  assert.equal(f.summary().minigameCount, 1);
});

test('pagehide can cancel a begin whose server response has yet to reach the client', async t => {
  const f = await fixture(t);
  const { roomId, companionId } = f.input;
  const beforeBegin = { clientSessionKey: 'cancel-first', roomId, companionId };
  const early = await f.request('cancel', beforeBegin);
  assert.equal(early.reason, 'cancelled');
  assert.deepEqual(await f.begin(beforeBegin.clientSessionKey, { paused: true }), early);
  assert.deepEqual(await f.request('cancel', beforeBegin), early);
  const { sessionId } = await f.begin('begin-first', { paused: true });
  const cancel = { clientSessionKey: 'begin-first', roomId, companionId };
  await f.request('cancel', { ...cancel, companionId: 'another-companion' }, 409);
  assert.equal((await f.request('cancel', cancel)).reason, 'cancelled');
  assert.equal((await f.settle(sessionId)).reason, 'cancelled');
  assert.equal((await f.begin('next-tab')).eligible, true);
});

test('successful play counts once after the daily award cap is reached and expiry releases the active slot', async t => {
  const f = await fixture(t);
  withTx(f.hub.store.db, () => f.hub.intimacy.awardTx({
    companionId: f.input.companionId, source: 'cowork', delta: 45, dedupeKey: 'cowork',
  }));
  const old = await f.begin('old');
  f.tick(15 * 60_000);
  const expectedDeltas = [10, 10, 5, 0];
  for (const [index, delta] of expectedDeltas.entries()) {
    const { sessionId } = await f.begin('play-' + index);
    assert.ok(sessionId);
    f.tick(chart.durationMs);
    const score = { activePlayMs: chart.durationMs, notesHit: chart.notes.length, completed: true };
    const [first, replay] = await Promise.all([f.settle(sessionId, score), f.settle(sessionId, score)]);
    assert.equal(first.appliedDelta, delta);
    assert.equal(first.eligible, true);
    assert.equal(first.reason, delta === 0 ? 'daily_cap_reached' : undefined);
    assert.deepEqual(first, replay);
  }
  assert.equal((await f.settle(old.sessionId)).reason, 'session_expired');
  assert.equal(f.summary().minigameCount, 4);
  assert.equal(f.summary().todayBuckets.minigame, 25);
  const events = f.hub.store.db.prepare("SELECT requested_delta,applied_delta,meta FROM companion_bond_events WHERE source='minigame' ORDER BY rowid").all();
  assert.deepEqual(events.map(row => [row.requested_delta, row.applied_delta]), [[10, 10], [10, 10], [10, 5], [10, 0]]);
  assert.deepEqual(JSON.parse(events[3].meta), { hostSource: 'official-host', chartId: chart.id,
    serverActiveMs: chart.durationMs, activePlayMs: chart.durationMs, notesHit: chart.notes.length, completed: true });
});

test('a long authorized pause holds the slot and preserves the active clock, with a bounded total lifetime', async t => {
  const f = await fixture(t);
  const { sessionId } = await f.begin('long-pause');
  f.tick(13_000);
  await f.request('pause', { sessionId, edgeSeq: 1 });
  f.tick(20 * 60_000);
  assert.equal((await f.begin('competing')).reason, 'session_in_progress');
  assert.equal((await f.request('resume', { sessionId, edgeSeq: 2 })).paused, false);
  f.tick(17_000);
  const score = await f.settle(sessionId);
  assert.equal(score.serverActiveMs, 30_000);
  assert.equal(score.appliedDelta, 5);
  const abandoned = await f.begin('abandoned', { paused: true });
  f.tick(24 * 60 * 60_000);
  assert.equal((await f.begin('next-day')).eligible, true);
  assert.equal((await f.request('resume', { sessionId: abandoned.sessionId })).reason, 'session_expired');
});

test('terminal receipts are bounded and their expiry never releases the newer active slot', async t => {
  const f = await fixture(t);
  const { intimacy } = f.hub;
  let first;
  for (let index = 0; index < 520; index++) {
    const { sessionId } = intimacy.worldMinigame('begin', { ...f.input, clientSessionKey: 'cancel-' + index });
    first ??= sessionId;
    intimacy.worldMinigame('cancel', { sessionId });
  }
  assert.equal(intimacy.worldMinigameReceipts.size, 512);
  assert.equal((await f.settle(first)).reason, 'unknown_session');
  f.tick(60 * 60_000);
  const { sessionId } = await f.begin('current');
  assert.equal(intimacy.worldMinigameReceipts.size, 0);
  assert.equal((await f.request('cancel', { sessionId: first })).reason, 'unknown_session');
  assert.equal((await f.begin('too-late')).reason, 'session_in_progress');
  assert.equal(intimacy.worldMinigames.get(sessionId).hostSource, 'official-host');
});

test('imported charts bind their validated notes to the session and share the daily cap', async t => {
  const f = await fixture(t);
  const local = { ...official, cartridgeType: 'local' };
  const chartJson = JSON.stringify(chart);
  const begin = (key, extra) => f.begin(key, { ...local, chartJson, ...extra });
  const score = { ...local, activePlayMs: chart.durationMs, notesHit: chart.notes.length, completed: true };
  assert.equal((await begin('community-copy', { cartridgeType: 'community' })).reason, 'community_cartridge_excluded');
  assert.equal((await begin('sparse-chart', { chartJson: JSON.stringify({ ...chart, notes: chart.notes.slice(0, 11) }) })).reason,
    'chart_below_bond_minimum');
  for (const bad of ['{', ' '.repeat(96 * 1024 + 1), JSON.stringify({ ...chart, id: 'other-chart' })]) {
    await f.request('begin', { ...f.input, ...local, clientSessionKey: 'invalid', chartJson: bad }, 400);
  }
  const { sessionId } = await begin('imported');
  assert.equal((await begin('imported')).sessionId, sessionId);
  await f.request('begin', { ...f.input, ...local, clientSessionKey: 'imported',
    chartJson: JSON.stringify({ ...chart, title: 'Different chart' }) }, 409);
  f.tick(30_000);
  assert.equal((await f.settle(sessionId, { ...local, notesHit: chart.notes.length })).reason, 'invalid_note_count');
  const early = await begin('early');
  f.tick(30_000);
  assert.equal((await f.settle(early.sessionId, local)).appliedDelta, 5);
  for (let i = 0; i < 7; i++) {
    const start = i === 0 ? await f.begin('built-in') : await begin('complete-' + i);
    f.tick(chart.durationMs);
    const receipt = await f.settle(start.sessionId, i === 0 ? { ...score, cartridgeType: 'official' } : score);
    assert.equal(receipt.appliedDelta, i === 6 ? 5 : 10);
  }
  assert.equal(f.summary().todayBuckets.minigame, 70);
});
