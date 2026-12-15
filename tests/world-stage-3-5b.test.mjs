import assert from 'node:assert/strict';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { BOND_ACTION_LEVELS, BOND_DISCOVERIES, BOND_LEVELS, canCollectMemory } from '../public/world/engine/bond-pack.js';
import { isCoastalCity, isRainyCoastalNight, PLANET_CITIES } from '../public/world/engine/planet-cities.js';
import { createHub } from '../src/server.mjs';

async function placeCompanions(hub,port,ids) {
  for(const companionId of ids) {
    const response=await fetch('http://127.0.0.1:'+port+'/api/world/default-roster',{
      method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},
      body:JSON.stringify({companionId}),
    });
    assert.equal(response.status,200);
  }
}

test('pre-discovery SQLite opens additively and scene-authorized discoveries reward outside the daily cap', async () => {
  const temporary = await realpath(tmpdir());
  const dataDir = await mkdtemp(join(temporary, 'starport-test-bond-discovery-'));
  const options = { dataDir, port: 0, mobilePort: 0, nativeNotifications: false,
    registry: { list: async () => [], resolve: () => null, record() {}, probe: async () => ({}) } };
  let hub = createHub(options);
  try {
    const first = hub.store.group('客厅 A');
    const second = hub.store.group('客厅 B');
    const { id: outsider } = hub.workflows.createCompanion({ name: '未出场的伙伴' });
    const { id } = hub.workflows.createCompanion({ name: '同名伙伴' });
    const { id: unrelatedId } = hub.workflows.createCompanion({ name: '同名伙伴' });
    hub.intimacy.ensureTx(id, new Date().toISOString());
    const points = BOND_LEVELS[4].points;
    hub.store.db.prepare('UPDATE companion_bonds SET points=?,level=? WHERE companion_id=?')
      .run(points, BOND_ACTION_LEVELS.maxPat, id);
    hub.store.db.exec('DROP TABLE companion_bond_discoveries');
    await hub.close();
    hub = createHub(options);
    const port = await hub.listen();
    assert.notEqual(port, 3210);
    await placeCompanions(hub,port,[id,unrelatedId]);
    const base = 'http://127.0.0.1:' + port + '/api/intimacy';
    const send = (path, payload, token = hub.token) => fetch(base + path, {
      method: 'POST', headers: { 'X-Hub-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const discover = (action, roomId = first.id, companionId = id, token) =>
      send('/discover', { action, roomId, companionId }, token);
    const old = hub.intimacy.summary(id);
    assert.equal(old.points, points);
    assert.equal(old.level, 5);
    assert.deepEqual(old.discoveries, []);
    assert.ok(hub.intimacy.detail(id).keepsakes.length);
    assert.equal((await discover('made-up')).status, 400);
    assert.equal((await discover('dodge:cool')).status, 400);
    assert.equal((await discover('comfort')).status, 400);
    assert.equal((await discover('tietie', undefined, outsider)).status, 403);
    assert.ok([401, 403].includes((await discover('pat', first.id, id, 'invalid-token')).status));
    hub.intimacy.ensureTx(unrelatedId, new Date().toISOString());
    const setLevel = level => hub.store.db.prepare('UPDATE companion_bonds SET points=?,level=? WHERE companion_id=?')
      .run(BOND_LEVELS[level - 1].points, level, unrelatedId);
    setLevel(3);
    assert.equal((await (await discover('tietie', first.id, unrelatedId)).json()).reason, 'level_locked');
    setLevel(4);
    assert.equal((await (await discover('tietie', first.id, unrelatedId)).json()).inserted, true);

    const scored = await (await send('/interact', { companionId: id, roomId: first.id, action: 'pat' })).json();
    assert.ok(scored.appliedDelta > 0);
    assert.deepEqual(scored.bond.discoveries, []);
    const repeat = await (await send('/interact', { companionId: id, roomId: first.id, action: 'pat' })).json();
    assert.equal(repeat.reason, 'cooldown');
    const day = hub.store.db.prepare('SELECT day_key FROM companion_bond_daily WHERE companion_id=?').get(id).day_key;
    hub.store.db.prepare(`UPDATE companion_bond_daily SET total_points=70, cowork_points=30, presence_points=15,
      interaction_points=15, minigame_points=10 WHERE companion_id=? AND day_key=?`).run(id, day);
    const capped = await (await send('/interact', { companionId: id, roomId: first.id, action: 'tietie', clientEventId: 'hug-capped' })).json();
    assert.equal(capped.appliedDelta, 0);
    const scoredPoints = hub.intimacy.summary(id).points;
    const [firstWrite, duplicate] = await Promise.all([
      discover('pat').then(r => r.json()), discover('pat', second.id).then(r => r.json()),
    ]);
    assert.equal(Number(firstWrite.inserted) + Number(duplicate.inserted), 1);
    for (const key of ['maxPat', 'maxHug', 'nudge', 'familiarGreeting', 'companionPoke']) {
      assert.equal((await discover(key)).status, 400);
      hub.store.db.prepare('INSERT INTO companion_bond_discoveries (companion_id,discovery_key,discovered_at) VALUES(?,?,?)')
        .run(id, key, new Date().toISOString());
    }
    for (const key of ['hug', 'nuzzle', 'dodge:gentle']) {
      hub.store.db.prepare('INSERT INTO companion_bond_discoveries (companion_id,discovery_key,discovered_at) VALUES(?,?,?)')
        .run(id, key, new Date().toISOString());
    }
    assert.equal((await (await discover('tietie')).json()).inserted, false);
    const latest = await (await fetch(base + '/companions/' + id, { headers: { 'X-Hub-Token': hub.token } })).json();
    assert.equal(latest.bond.points, scoredPoints + 5);
    assert.equal(latest.bond.todayPoints, 70);
    assert.equal(latest.bond.discoveryDetails.pat.rewardPoints, 5);
    const milestones = latest.recentEvents.filter(row => row.source === 'milestone' && row.sub_type.startsWith('discovery:'));
    assert.equal(milestones.length, 1);
    assert.deepEqual(latest.bond.discoveries, ['pat', 'tietie']);
    assert.deepEqual(hub.intimacy.summary(unrelatedId).discoveries, ['tietie']);
    await hub.close();
    hub = createHub(options);
    assert.deepEqual(hub.intimacy.summary(id).discoveries, latest.bond.discoveries);
  } finally {
    try { await hub.close(); }
    finally {
      assert.equal(dirname(await realpath(dataDir)), temporary);
      await rm(dataDir, { recursive: true, force: true });
    }
  }
});

test('the catalog awards the exact first-collection amounts and only counts attainable memories', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(BOND_DISCOVERIES).map(([key, row]) => [key, row[4]])), {
    bubbleQueue: 20, bookmarkPage: 20, keptNote: 20, planeReturns: 20,
    patBack:8, shareOnigiri:12, whiteOnigiri:20, stepPractice:10, pajamaDance:15, friendTrain:15,
    pat: 5, greet: 3, highFive: 8, syncMusic: 10, tietie: 15, reversePat: 15,
    sofaInvite: 20, lateNightCare: 20, inviteMusic: 20, inviteGames: 20, tailWag: 25, rainyTide: 35,
  });
  for (const [identity, personality, count] of [
    ['deepseek', 'clingy', 19], ['deepseek', 'gentle', 19], ['claude', 'tsundere', 16],
    ['codex', 'cool', 16], ['antigravity', 'gentle', 16], ['custom', 'gentle', 15],
  ]) {
    assert.equal(Object.keys(BOND_DISCOVERIES).filter(key => canCollectMemory(key, identity, personality)).length, count);
  }
});

test('rainy coast detection recognizes offline cities, online aliases and limited coordinate matches', () => {
  assert.equal(PLANET_CITIES.filter(isCoastalCity).length, 12);
  for (const name of ['青岛市', 'Xiamen', 'Tromsø', 'Naples, Italy', '里约热内卢', 'Hong Kong']) {
    assert.equal(isCoastalCity({ name }), true, name);
  }
  for (const name of ['Beijing', '成都', 'New Delhi', 'London', '巴黎', 'Seoul']) {
    assert.equal(isCoastalCity({ name }), false, name);
  }
  assert.equal(isCoastalCity({ lat: 47.6, lon: -122.4 }), true);
  assert.equal(isCoastalCity({ lat: 39.9, lon: 116.4 }), false);
  const environment = { clockMode: 'real', phase: 'night', weather: 'storm', location: { name: 'Qingdao' } };
  assert.equal(isRainyCoastalNight(environment), true);
  for (const patch of [{ clockMode: 'custom' }, { phase: 'evening' }, { weather: 'snow' }, { location: { name: 'Paris' } }]) {
    assert.equal(isRainyCoastalNight({ ...environment, ...patch }), false);
  }
});

const webp = 'UklGRjwAAABXRUJQVlA4IDAAAAAwAwCdASooAB4APm02l0ikIqIhJWgAgA2JaQDO7BBF2G4AAP7svTV2/42v6XAAAAA=';
test('the bubble pilot awards once across rooms and restarts, preserving the first quote and photo', async t => {
  const temporary = await realpath(tmpdir());
  const dataDir = await mkdtemp(join(temporary, 'starport-pocket-'));
  const options = { dataDir, port: 0, mobilePort: 0, nativeNotifications: false };
  let hub = createHub(options);
  t.after(async () => {
    try { await hub.close(); }
    finally {
      assert.equal(dirname(await realpath(dataDir)), temporary);
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  const first = hub.store.group('First room', dataDir).id;
  const second = hub.store.group('Second room', dataDir).id;
  const { id: outsider } = hub.workflows.createCompanion({ name: 'Not on Little Planet' });
  const fish = hub.workflows.createCompanion({ name: 'Renamed fish', provider: 'deepseek' }, { id: 'default_deepseek' }).id;
  const lookalike = hub.workflows.createCompanion({ name: '小肥鱼', provider: 'deepseek' }).id;
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  await placeCompanions(hub,port,[fish,lookalike]);
  const origin = 'http://127.0.0.1:' + port;
  const post = payload => fetch(origin + '/api/intimacy/discover', {
    method: 'POST', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'bubbleQueue', companionId: fish, roomId: first, ...payload }),
  });
  assert.equal((await (await post()).json()).reason, 'level_locked');
  assert.equal((await post({ companionId: outsider })).status, 403);
  assert.equal((await post({ companionId: lookalike })).status, 400);
  hub.intimacy.ensureTx(fish, new Date().toISOString());
  hub.store.db.prepare('UPDATE companion_bonds SET points=100,level=2 WHERE companion_id=?').run(fish);
  const busy = hub.intimacy.busyCompanionIds.bind(hub.intimacy);
  hub.intimacy.busyCompanionIds = () => [fish];
  assert.equal((await (await post()).json()).reason, 'companion_busy');
  hub.intimacy.busyCompanionIds = busy;
  const details = { timePhase: 'evening', weather: 'cloudy', quote: '这个给你。先别戳呀！', variant: 'familiar' };
  const responses = await Promise.all([first, second].map(roomId => post({
    roomId, details, snapshot: { type: 'image/webp', dataBase64: webp },
  }).then(response => response.json())));
  const collected = responses.find(result => result.inserted);
  assert.equal(responses.filter(result => result.inserted).length, 1);
  assert.equal(collected.appliedDelta, 20);
  assert.equal(collected.bond.points, 120);
  assert.equal(collected.bond.todayPoints, 0);
  const saved = collected.bond.discoveryDetails.bubbleQueue;
  assert.equal(saved.quote, details.quote);
  assert.equal(saved.timePhase, details.timePhase);
  assert.equal(saved.weather, details.weather);
  assert.equal(saved.variant, undefined);
  assert.match(saved.snapshot, /^memory_[0-9a-f-]+\.webp$/);
  await hub.close();
  hub = createHub(options);
  assert.deepEqual(hub.intimacy.summary(fish).discoveryDetails.bubbleQueue, saved);
  assert.equal(hub.intimacy.discover({ action: 'bubbleQueue', companionId: fish, roomId: second }).inserted, false);
  assert.equal(hub.intimacy.summary(fish).points, 120);
});

test('exclusive memories enforce identity, environment, level and a fresh Claude receipt; snapshots are immutable', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-memory-assets-'));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, nativeNotifications: false });
  try {
    const companion = (key, id) => hub.workflows.createCompanion({ name: key, provider: key }, { id }).id;
    const deepseek = companion('deepseek', 'default_deepseek'), codex = companion('codex', 'default_chatgpt');
    const claude = companion('claude', 'default_claude'), gemini = companion('antigravity', 'default_gemini');
    const roomId='old-bookmark';
    const port=await hub.listen();
    assert.notEqual(port,3210);
    await placeCompanions(hub,port,[deepseek,codex,claude,gemini]);
    const discover = (companionId, action, extra) => hub.intimacy.discover({ companionId, roomId, action, ...extra });
    const level = (id, value) => {
      hub.intimacy.ensureTx(id, new Date().toISOString());
      hub.intimacy.db.prepare('UPDATE companion_bonds SET points=?,level=? WHERE companion_id=?')
        .run(BOND_LEVELS[value - 1].points, value, id);
    };
    const environment = { clockMode: 'real', phase: 'night', weather: 'rain', location: { name: 'Shanghai' } };
    assert.throws(() => discover(codex, 'tailWag'), /发现记录无效/);
    assert.equal(discover(deepseek, 'tailWag').reason, 'level_locked');
    assert.equal(discover(deepseek, 'rainyTide', { environment }).reason, 'level_locked');
    assert.throws(() => discover(codex, 'hornTip'));
    assert.throws(() => discover(claude, 'claudeTea'));
    for (const [owner, key] of [[codex, 'keptNote'], [claude, 'bookmarkPage'], [gemini, 'planeReturns']]) {
      assert.throws(() => discover(deepseek, key), /发现记录无效/);
      assert.equal(discover(owner, key).reason, 'level_locked');
      level(owner, 2);
      const first = discover(owner, key);
      assert.equal(first.appliedDelta, 20);
      assert.equal(first.bond.discoveryDetails[key].rewardPoints, 20);
      assert.equal(discover(owner, key).inserted, false);
      assert.equal(hub.intimacy.summary(owner).points, 120);
    }
    level(deepseek, 5);
    level(codex, 5);
    assert.throws(()=>discover(codex,'whiteOnigiri'),/发现记录无效/);
    for(const key of ['patBack','shareOnigiri','whiteOnigiri','stepPractice','pajamaDance','friendTrain']){
      assert.equal(discover(deepseek,key).appliedDelta,BOND_DISCOVERIES[key][4],key);
      assert.equal(discover(deepseek,key).inserted,false,key);
    }
    assert.equal(discover(deepseek, 'rainyTide', { environment: { ...environment, clockMode: 'custom' } }).reason,
      'memory_trigger_unavailable');
    assert.equal(discover(deepseek, 'rainyTide', { environment }).appliedDelta, 35);
    const base = 'http://127.0.0.1:' + port + '/api/intimacy/';
    const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
    const post = payload => fetch(base + 'discover', { method: 'POST', headers, body: JSON.stringify({
      action: 'tailWag', companionId: deepseek, roomId, ...payload,
    }) });
    const snapshot = { type: 'image/webp', dataBase64: webp };
    const details = { quote: 'First quote', locationName: 'Little Planet', timePhase: 'night', weather: 'storm', planetTime: '23:58' };
    assert.equal((await post({ snapshot: { ...snapshot, type: 'image/svg+xml' } })).status, 400);
    assert.equal((await post({ snapshot: { ...snapshot, dataBase64: 'no-image' } })).status, 400);
    assert.equal(hub.intimacy.summary(deepseek).discoveries.includes('tailWag'), false);
    const first = await (await post({ snapshot, details })).json();
    assert.equal(first.appliedDelta, 25);
    const record = first.bond.discoveryDetails.tailWag;
    assert.deepEqual({ ...record, snapshot: undefined, personality: undefined, discoveredAt: undefined },
      { ...details, snapshot: undefined, personality: undefined, discoveredAt: undefined, rewardPoints: 25 });
    assert.match(record.snapshot, /^memory_[0-9a-f-]+\.webp$/);
    const repeat = await (await post({ snapshot: { type: 'invalid' }, details: { quote: 'New quote' } })).json();
    assert.equal(repeat.inserted, false);
    assert.deepEqual(repeat.bond.discoveryDetails.tailWag, record);
    assert.deepEqual((await readdir(join(dataDir, 'world', 'bond-assets'))).filter(name => name.startsWith('memory_')), [record.snapshot]);
    const asset = await fetch(base + 'asset?file=' + record.snapshot, { headers });
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/webp');
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(Buffer.from(await asset.arrayBuffer()).toString('base64'), webp);
    assert.ok(!(await fetch(base + 'asset?file=..%2F' + record.snapshot, { headers })).ok);
    hub.store.db.prepare('INSERT INTO companion_bond_discoveries VALUES (?, ?, ?, ?)').run(
      deepseek, 'dodge:gentle', record.discoveredAt, JSON.stringify({ snapshot: record.snapshot, roomName: 'Legacy room' }),
    );
    const album = hub.intimacy.summary(deepseek);
    assert.ok(!album.discoveries.includes('dodge:gentle'));
    assert.ok(album.memoryPhotos.some(photo => photo.locationName === 'Legacy room' && photo.snapshot === record.snapshot));
  } finally {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
