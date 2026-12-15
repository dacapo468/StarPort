import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorldWeather } from '../src/world-weather.mjs';
import { WorldRealm } from '../src/plugins/world.mjs';
import { createHub } from '../src/server.mjs';
import { createPlanetController } from '../public/world/shell/planet-controller.js';
import { planetDurationHint } from '../public/world/shell/planet-settings.js';
import { PLANET_ENV_KEY, LEGACY_LIGHT_KEY, normalizePlanet, cycleAt, customEnvironment, realEnvironment, solarLight,
  localCalendar, weatherPercent, manualEnvironment, customSunWindow } from '../public/world/engine/planet-environment.js';
import { lightFrame, drawWindow, drawFloorLight, drawLampCore, lightTextureCount } from '../public/world/engine/planet-lighting.js';
import { LivingRoomScene } from '../public/world/scenes/living-room.js';

const path = '/api/world/weather';
const minutes = 60_000;
const time = Date.parse('2026-12-04T15:00Z');
const forecast = {
  timezone: 'America/New_York', utc_offset_seconds: -18000,
  current: { time: '2026-12-04T10:00', weather_code: 71, is_day: 1, temperature_2m: -1 },
  daily: { time: ['2026-12-04', '2026-12-05'], sunrise: ['2026-12-04T07:07', null], sunset: ['2026-12-04T16:30', null] },
};
const snow = (wall = time) => Response.json({ ...forecast, current: { ...forecast.current,
  time: new Date(wall - 5 * 60 * minutes).toISOString().slice(0, 16) } });
const city = { lat: 40.7, lon: -74, timezone: 'America/New_York', name: 'New York' };
const result = { ok: true, source: 'open-meteo', weather: 'rain', fetchedAt: time, observedAt: time, ...city, daily: [] };
const query = (lat = '0', lon = '0') => new URLSearchParams({ lat, lon });
const weather = async (service, params = query(), signal) => (await service.handle(path, 'GET', params, signal)).data;
const cities = async (service, q = '北京') => (await service.handle(path + '/cities', 'GET', new URLSearchParams({ q, lang: 'zh' }))).data;
const turn = () => new Promise(resolve => setImmediate(resolve));

function setupController(entries = {}, options = {}) {
  const map = new Map(Object.entries(entries));
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
  const changes = [];
  let timeNow = time;
  const controller = createPlanetController({ storage, update: (...args) => changes.push(args),
    now: () => timeNow, seed: () => 91, request: async () => ({}), ...options });
  controller.start();
  controller.setActive(true);
  return { controller, map, storage, changes, timeAt: value => { timeNow = value; controller.start(); } };
}

test('migration preserves fixed day and evening without an implicit request or location prompt', () => {
  for (const legacy of [null, 'day', 'evening']) {
    const f = setupController(legacy ? { [LEGACY_LIGHT_KEY]: legacy } : {}, {
      request: () => assert.fail('implicit weather request'), geolocation: () => assert.fail('implicit location prompt'),
    });
    try {
      assert.equal(f.controller.config.mode, 'manual');
      assert.equal(f.controller.environment.phase, legacy || 'day');
      assert.equal(f.map.has(PLANET_ENV_KEY), false);
      f.controller.setMode('real');
      assert.equal(f.controller.environment.source, 'local');
      f.controller.setMode('custom');
      f.map.set(LEGACY_LIGHT_KEY, 'evening');
      f.controller.onStorage(LEGACY_LIGHT_KEY);
      assert.equal(f.controller.config.mode, 'custom');
    } finally { f.controller.dispose(); }
  }
});

test('location requires a click, coarsens at callback entry, and obsolete results never restore location', async () => {
  const pulls = [], callbacks = [];
  const f = setupController({}, {
    geolocation: () => ({ getCurrentPosition(ok, fail, options) { callbacks.push({ ok, fail, options }); } }),
    request: (url, signal) => {
      const pending = Promise.withResolvers();
      pulls.push({ url, signal, ...pending });
      return pending.promise;
    },
  });
  const a = f.controller;
  const b = createPlanetController({ storage: f.storage, now: () => time, seed: () => 91, update() {},
    request: async () => ({}) });
  try {
    a.setMode('real');
    b.onStorage(PLANET_ENV_KEY);
    assert.equal(b.config.mode, 'real');
    assert.equal(callbacks.length, 0);
    a.locate();
    a.locate();
    assert.equal(callbacks.length, 1);
    assert.deepEqual(callbacks[0].options, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
    callbacks[0].fail();
    assert.equal(a.status, 'denied');
    a.locate();
    a.chooseLocation(city);
    await turn();
    callbacks[1].ok({ coords: { latitude: 1.234567, longitude: 2.345678 } });
    assert.equal(pulls.length, 1);
    assert.match(pulls[0].url, /lat=40\.7&lon=-74\.0$/);
    b.onStorage(PLANET_ENV_KEY);
    b.chooseLocation(null);
    a.onStorage(PLANET_ENV_KEY);
    assert.equal(pulls[0].signal.aborted, true);
    pulls[0].resolve(result);
    await turn();
    assert.equal(a.config.location, null);
    assert.equal(a.environment.weather, 'clear');

    a.locate();
    a.chooseLocation(null);
    callbacks[2].ok({ coords: { latitude: 31.234567, longitude: 121.5456 } });
    assert.equal(a.config.location, null);
    a.locate();
    callbacks[3].ok({ coords: { latitude: 31.234567, longitude: 121.5456 } });
    await turn();
    assert.match(pulls[1].url, /lat=31\.2&lon=121\.5$/);
    assert.doesNotMatch(f.map.get(PLANET_ENV_KEY), /234567|5456/);
    a.chooseLocation(city);
    assert.equal(pulls[1].signal.aborted, true);
    await turn();
    pulls[1].resolve({ ...result, weather: 'snow' });
    pulls[2].resolve(result);
    await turn();
    assert.equal(a.environment.weather, 'rain');
    a.pageHide();
    a.setActive(true);
    assert.equal(pulls.length, 3, 'fresh snapshot survives suspend/resume');
    a.chooseLocation({ ...city, lat: 41 });
    await turn();
    assert.equal(pulls.length, 4);
    a.pageHide();
    assert.equal(pulls[3].signal.aborted, true);
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('city timeout and interrupted search fall back locally; denial leaves manual selection usable', async () => {
  const f = setupController({}, { geolocation: () => null, request: async () => { throw new Error('offline'); } });
  const c = f.controller;
  try {
    c.setMode('real');
    c.locate();
    assert.equal(c.status, 'unavailable');
    c.chooseLocation(city);
    await turn();
    assert.equal(c.environment.weather, 'clear');
    assert.equal(c.status, 'disconnected');
    assert.equal(c.environment.source, 'local');
    assert.equal((await c.search('伦敦', 'zh'))[0].timezone, 'Europe/London');
    assert.deepEqual(await c.search('   ', 'zh'), []);
  } finally { c.dispose(); }
});

test('custom endpoints and weights hold across edits, cold starts, multiple days and clock rollback', () => {
  const f = setupController();
  const c = f.controller;
  let cold;
  try {
    c.setMode('custom');
    c.editCustom('dayLengthMinutes', 2);
    c.editCustom('dayMinutes', 0);
    assert.equal(c.environment.phase, 'night');
    c.editCustom('nightMinutes', 0);
    assert.equal(c.environment.phase, 'day');
    assert.equal(c.config.custom.dayMinutes, 2);
    for (const key of Object.keys(c.config.custom.weights)) c.editCustom(key, 0);
    assert.equal(c.environment.weather, 'clear');
    c.editCustom('snow', 1000);
    assert.equal(c.environment.weather, 'snow');
    assert.equal(weatherPercent(c.config.custom.weights).snow, 100);
    c.editCustom('rain', Infinity);
    assert.equal(c.config.custom.weights.rain, 0);
    const invalid = normalizePlanet({ custom: { weights: { snow: -1, rain: '100', storm: null } } }, time, 91);
    assert.equal(weatherPercent(invalid.custom.weights).clear, 100);
    const later = time + 823_000;
    f.timeAt(later);
    const before = c.environment;
    assert.ok(before.dayIndex > 3);
    c.editCustom('dayLengthMinutes', 1440);
    assert.equal(c.environment.minute, before.minute);
    assert.equal(c.environment.dayIndex, before.dayIndex);
    assert.equal(c.environment.slotIndex, before.slotIndex);
    assert.equal(c.config.custom.dayMinutes, 1440);
    f.timeAt(time - 4000);
    assert.equal(c.environment.dayIndex, before.dayIndex);
    cold = createPlanetController({ storage: f.storage, now: () => later, update() {}, seed: () => 12, request() {} });
    cold.start();
    assert.deepEqual(cold.environment, c.environment);
    assert.equal(cycleAt(c.config.custom, later), c.config.custom.anchorCycle);
    assert.equal(customEnvironment(c.config.custom, 24.75).slotIndex, 2);
    c.jumpToPhase('dawn');
    assert.equal(c.environment.minute, 360);
    assert.equal(c.environment.phase, 'day');
  } finally { c.dispose(); cold?.dispose(); }
});

test('the custom clock centers daylight at noon and explains its duration', () => {
  const { custom } = normalizePlanet({}, time, 91);
  assert.deepEqual(customSunWindow(custom), { riseMinute: 270, setMinute: 1170, polar: null });
  for (const [minute, phase] of [[270, 'dawn'], [720, 'day'], [1170, 'evening'], [1426, 'night']]) {
    assert.equal(customEnvironment(custom, minute / 1440).phase, phase);
  }
  assert.equal(planetDurationHint(custom), '现实 1 分钟 ≈ 星球 1 小时 · 日出 04:30 · 日落 19:30');
  assert.equal(planetDurationHint({ ...custom, dayLengthMinutes: 12, dayMinutes: 0 }),
    '现实 1 分钟 ≈ 星球 2 小时 · 极夜 · 光影全天为星空');
  assert.match(planetDurationHint({ ...custom, dayLengthMinutes: 48, dayMinutes: 48 }), /现实 2 分钟.*极昼/);
});

test('custom name and time jumps persist across tabs, advancing even after a wall clock rollback', () => {
  const f = setupController();
  const a = f.controller;
  const b = createPlanetController({ storage: f.storage, now: () => time, seed: () => 92, update() {} });
  try {
    a.setMode('custom');
    a.setCustomName('  ' + String.fromCodePoint(0x1f319).repeat(24) + '\u202e\n X  ');
    b.onStorage(PLANET_ENV_KEY);
    const name = String.fromCodePoint(0x1f319).repeat(24);
    assert.equal(a.config.custom.name, name);
    assert.equal(b.config.custom.name, name);
    a.setCustomName('  小\u0000鲸\t星  ');
    assert.equal(a.config.custom.name, '小鲸星');
    assert.equal(normalizePlanet({ custom: { name: '<b>小鲸星</b>' } }, time, 91).custom.name, '<b>小鲸星</b>');
    for (const [phase, minute] of [['evening', 1170], ['dawn', 270], ['day', 720], ['night', 0]]) {
      const before = a.config.custom.anchorCycle;
      a.jumpToPhase(phase);
      assert.equal(Math.round(a.environment.minute), minute);
      assert.equal(a.environment.phase, phase);
      assert.ok(a.config.custom.anchorCycle >= before);
    }
    f.timeAt(time - minutes);
    assert.equal(a.environment.minute, 0);
    b.onStorage(PLANET_ENV_KEY);
    b.start();
    assert.equal(b.environment.minute, 0);
    assert.equal(b.config.custom.name, '小鲸星');
    f.timeAt(time + minutes);
    assert.equal(Math.round(a.environment.minute), 60);
  } finally { a.dispose(); b.dispose(); }
});

test('manual weather redraw seeks a different eligible weather and skips single-weather tables', () => {
  const { controller: c, map } = setupController();
  try {
    c.setMode('custom');
    for (const key of Object.keys(c.config.custom.weights)) c.editCustom(key, 0);
    c.editCustom('rain', 50);
    const record = map.get(PLANET_ENV_KEY);
    assert.equal(c.rerollWeather(), false);
    assert.equal(map.get(PLANET_ENV_KEY), record);
    c.editCustom('clear', 50);
    for (let i = 0; i < 10; i++) {
      const old = c.environment.weather;
      assert.equal(c.rerollWeather(), true);
      assert.notEqual(c.environment.weather, old);
      assert.ok(['clear', 'rain'].includes(c.environment.weather));
    }
  } finally { c.dispose(); }
});

test('real calendar uses target dates, half hours, DST, midnight arcs and guarded polar evidence', () => {
  const instant = Date.parse('2026-06-22T23:30Z');
  assert.deepEqual(localCalendar(instant, 'Asia/Kolkata'), { date: '2026-06-23', minute: 300 });
  assert.deepEqual(localCalendar(instant, 'bogus', 19800), { date: '2026-06-23', minute: 300 });
  assert.equal(localCalendar(instant, 'America/New_York').minute, 1170);
  assert.equal(localCalendar(Date.parse('2026-12-22T23:30Z'), 'America/New_York').minute, 1110);
  assert.equal(solarLight(30, 1200, 180).phase, 'day');
  assert.equal(solarLight(600, 1200, 180).phase, 'night');
  const location = { lat: 69.6, timezone: 'Europe/Oslo' };
  const daily = [{ date: '2026-06-23', sunriseMinuteOfDay: null, sunsetMinuteOfDay: null }];
  const snap = { source: 'open-meteo', weather: 'rain', fetchedAt: instant, observedAt: instant, daily, isDay: true };
  const polar = realEnvironment(instant, location, snap);
  assert.equal(polar.phase, 'day');
  assert.equal(polar.date, '2026-06-23');
  const winter = Date.parse('2026-12-22T12:00Z');
  assert.equal(realEnvironment(winter, location, { ...snap, fetchedAt: winter, observedAt: winter, isDay: false,
    daily: [{ ...daily[0], date: '2026-12-22' }] }).phase, 'night');
  assert.equal(realEnvironment(instant, { lat: 40, timezone: 'Europe/Oslo' }, { ...snap, fetchedAt: instant - 90 * minutes }).phase, 'night');
  assert.equal(realEnvironment(instant + 181 * minutes, location, snap).weather, 'clear');
  assert.equal(realEnvironment(instant, location, { ...snap, daily: [{ date: '2026-06-22', sunriseMinuteOfDay: 10, sunsetMinuteOfDay: 200 }] }).phase, 'night');
});

test('HTTP weather routes use desktop and mobile authentication before outbound dispatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-task4-http-'));
  const seen = [];
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: dir, worldWeatherOptions: {
    now: () => time,
    fetch: async (url, init) => { seen.push({ url: url.href, redirect: init.redirect, credentials: init.credentials }); return snow(); },
  } });
  try {
    const port = await hub.listen();
    hub.mobileLink.config.enabled = true;
    await new Promise((resolve, reject) => hub.mobileServer.once('error', reject).listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + port;
    const mobile = 'http://127.0.0.1:' + hub.mobileServer.address().port;
    const header = { 'X-Hub-Token': hub.token };
    const request = (host, url, headers, method = 'GET') => fetch(host + url, { method, headers });
    assert.equal((await request(base, path + '?lat=0&lon=0')).status, 401);
    assert.equal((await request(mobile, path + '?lat=0&lon=0')).status, 401);
    assert.equal((await request(base, path + '?lat=0&lon=0', { ...header, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await request(base, path, header, 'POST')).status, 405);
    for (const q of ['lat=1', 'lat=&lon=1', 'lat=%20&lon=1', 'lat=1&lat=1&lon=1',
      'lat=NaN&lon=1', 'lat=90.01&lon=1', 'lat=1&lon=-180.01', 'lat=1&lon=Infinity', 'lat=1&lon=2&upstream=x']) {
      assert.equal((await request(base, path + '?' + q, header)).status, 400, q);
    }
    assert.equal((await request(base, path + '/cities?q=x&lang=fr', header)).status, 400);
    assert.equal(seen.length, 0);
    const landing = await fetch(base + '/world/');
    assert.match(landing.headers.get('content-security-policy'), /connect-src 'self' data: blob:/);
    const cookie = landing.headers.get('set-cookie').split(';')[0];
    await landing.text();
    const zero = await (await request(base, path + '?lat=0&lon=0', { Cookie: cookie })).json();
    assert.deepEqual([zero.lat, zero.lon, zero.weather], [0, 0, 'snow']);
    assert.equal(zero.daily[1].sunriseMinuteOfDay, null);
    assert.equal((await request(base, path + '?lat=0&lon=0', header)).status, 200);
    const pairData = { method: 'POST', headers: { ...header, 'Content-Type': 'application/json' }, body: '{"requestId":"task4"}' };
    const { qrSecret } = await (await fetch(base + '/api/mobile/pair-code', pairData)).json();
    const { deviceToken } = await (await fetch(mobile + '/api/mobile/pair', { ...pairData, body: JSON.stringify({ qrSecret }) })).json();
    const paired = await request(mobile, path + '?lat=31.234567&lon=121.5444', { 'X-Starport-Device': deviceToken });
    assert.equal(paired.status, 200);
    assert.deepEqual([...(seen.map(row => new URL(row.url).hostname))], ['api.open-meteo.com', 'api.open-meteo.com']);
    assert.equal(seen[1].redirect, 'error');
    assert.equal(seen[1].credentials, 'omit');
    assert.doesNotMatch(JSON.stringify(seen) + await paired.text(), /234567|5444/);
    assert.match(seen[1].url, /latitude=31\.2&longitude=121\.5/);
  } finally { await hub.close(); await rm(dir, { recursive: true, force: true }); }
});

test('coarse same-key waiters share a fetch; last disconnect and realm close cancel it', async () => {
  const tasks = [];
  const realm = new WorldRealm(null, { weatherOptions: { now: () => time, fetch: (url, { signal }) => {
    const deferred = Promise.withResolvers();
    tasks.push({ url, signal, ...deferred });
    return deferred.promise;
  } } });
  const handle = (q, signal) => realm.handle(path, 'GET', null, { url: new URL('http://localhost' + path + '?' + q), signal });
  try {
    const a = new AbortController(), b = new AbortController();
    const first = handle('lat=1.012&lon=3.014', a.signal);
    const second = handle('lat=1.028&lon=3.046', b.signal);
    assert.equal(tasks.length, 1);
    a.abort();
    await assert.rejects(first, { name: 'AbortError' });
    assert.equal(tasks[0].signal.aborted, false);
    tasks[0].resolve(snow());
    assert.equal((await second).data.weather, 'snow');
    const c = new AbortController(), d = new AbortController();
    const third = handle('lat=2&lon=3', c.signal), fourth = handle('lat=2&lon=3', d.signal);
    c.abort(); d.abort();
    assert.equal(tasks[1].signal.aborted, true);
    await Promise.all([assert.rejects(third), assert.rejects(fourth)]);
    const fifth = handle('lat=2&lon=3');
    realm.close();
    assert.equal(tasks[2].signal.aborted, true);
    assert.equal((await fifth).data.source, 'fallback');
  } finally { realm.close(); }
});

test('hard timeout covers response headers and the full body with a stalled stream', { timeout: 6500 }, async () => {
  let streamCancelled = false;
  const signals = [];
  const service = createWorldWeather({ fetch: async (url, { signal }) => {
    signals.push(signal);
    return url.searchParams.get('latitude') === '0.0' ? new Promise(() => {}) : new Response(new ReadableStream({
      start(stream) { stream.enqueue(new Uint8Array(25)); },
      cancel() { streamCancelled = true; },
    }));
  } });
  try {
    const start = performance.now();
    const [a, b] = await Promise.all([weather(service), weather(service, query('1'))]);
    assert.equal(a.reason, 'timeout');
    assert.equal(b.reason, 'timeout');
    assert.ok(performance.now() - start >= 4450);
    assert.ok(signals.every(signal => signal.aborted));
    assert.equal(streamCancelled, true);
  } finally { service.close(); }
});

test('upstream redirect, malformed payload and excessive streamed bytes produce structured degradation', async () => {
  let aborted;
  const service = createWorldWeather({ fetch: async (url, options) => {
    assert.equal(options.redirect, 'error');
    switch (url.searchParams.get('latitude')) {
      case '0.0': return new Response('{', { status: 200 });
      case '1.0': return Response.redirect('https://example.invalid', 302);
      case '2.0': aborted = options.signal; return new Response(new ReadableStream({
        start(stream) { stream.enqueue(new Uint8Array(32_768)); stream.enqueue(new Uint8Array(32_769)); },
      }));
      default: return new Response(null, { status: 429 });
    }
  } });
  try {
    for (const [i, reason] of ['invalid-data', 'upstream-status', 'body-limit', 'upstream-limit'].entries()) {
      const data = await weather(service, query(String(i)));
      assert.deepEqual([data.ok, data.source, data.weather, data.reason], [true, 'fallback', 'clear', reason]);
    }
    assert.equal(aborted.aborted, true);
    assert.equal((await cities(service)).cities[0].name, '北京');
  } finally { service.close(); }
});

test('TTL, stale boundary, cooldown, and search isolation preserve the last successful timestamp', async () => {
  let clock = time, fail = false, calls = 0;
  const service = createWorldWeather({ now: () => time, monotonicNow: () => clock, fetch: async url => {
    calls++;
    if (url.pathname.endsWith('search')) return Response.json({ results: [{ name: 'Test', latitude: 28.64567,
      longitude: 77.22345, timezone: 'Asia/Kolkata' }] });
    return fail ? new Response(null, { status: 503 }) : snow();
  } });
  try {
    const fresh = await weather(service);
    fail = true;
    clock = time + 15 * minutes - 1;
    assert.equal((await weather(service)).cached, true);
    assert.equal(calls, 1);
    clock++;
    const stale = await weather(service);
    assert.deepEqual([stale.stale, stale.degraded, stale.fetchedAt], [true, true, fresh.fetchedAt]);
    await weather(service);
    assert.equal(calls, 2);
    const found = await cities(service);
    assert.deepEqual(found.cities.map(({ name, lat, lon }) => [name, lat, lon]),
      [['北京', 39.9, 116.4], ['Test', 28.6, 77.2]]);
    clock = time + 180 * minutes;
    assert.equal((await weather(service)).fetchedAt, time);
    clock++;
    assert.equal((await weather(service)).source, 'fallback');
    assert.equal((await weather(service)).fetchedAt, null);
  } finally { service.close(); }
});

test('minute and daily caps are independent, check caches first, and never evict in-flight waiters', async () => {
  let clock = time;
  const service = createWorldWeather({ now: () => time, monotonicNow: () => clock, fetch: async url =>
    url.pathname.endsWith('search') ? Response.json({ generationtime_ms: 1 }) : snow() });
  try {
    for (let i = 0; i < 12; i++) assert.equal((await weather(service, query(i))).degraded, false);
    assert.equal((await weather(service, query(12))).reason, 'rate-limit');
    assert.equal((await weather(service)).cached, true);
    for (let i = 0; i < 15; i++) assert.equal((await cities(service, 'City ' + i)).degraded, false);
    assert.equal((await cities(service, 'Beijing')).cities[0].name, '北京');
    for (let batch = 1; batch < 100; batch++) {
      clock += minutes;
      for (let i = 0; i < 12; i++) {
        const lon = batch < 2 ? 1 : batch;
        assert.equal((await weather(service, query(i, lon))).degraded, false);
      }
    }
    assert.equal((await weather(service, query(1, 100))).reason, 'rate-limit');
    assert.equal((await weather(service, query(1, 99))).cached, true);
    assert.equal((await cities(service, 'London')).degraded, false);
  } finally { service.close(); }
});

test('environmental bubbles respect ambiance, work, approval, intimacy and build without catch-up', () => {
  const scene = new LivingRoomScene();
  let attention = false, typing = false;
  scene.context = { greetingBlocked: () => attention, intimacyBlocked: () => typing };
  scene.state = { mode: 'roam', bonds: {} };
  scene.player = { x: 0, y: 0 };
  scene.interaction = {};
  const actor = { resident: { id: 'custom' }, x: 80, y: 80, activity: { type: 'idle' }, behavior: {} };
  scene.companions = [actor];
  scene.socialAvailable = () => true;
  let count = 0;
  scene.showBubble = (_, source, feedback) => { count++; assert.equal(source, 'environment'); return feedback; };
  scene.setEnvironment(manualEnvironment('night', 'rain'), 'evening');
  const step = time => { scene.time = time; scene.stepEnvironmentBubble(); };
  scene.ambiance = 'quiet';
  step(1); step(200);
  assert.equal(count, 0);
  scene.ambiance = 'daily';
  step(201); step(350);
  assert.equal(count, 0);
  step(351);
  assert.equal(count, 1);
  assert.match(actor.reaction.text, /雨/);
  const weatherLine = actor.reaction;
  typing = true;
  scene.context.keepChatBubbles = () => true;
  step(352);
  assert.equal(actor.reaction, weatherLine);
  assert.equal(count, 1);
  typing = false;
  scene.context.keepChatBubbles = () => false;
  for (const toggle of [
    on => { actor.activity.type = on ? 'running' : 'idle'; },
    on => { attention = on; },
    on => { typing = on; },
    on => { scene.state.mode = on ? 'build' : 'roam'; },
  ]) {
    const at = scene.time + 300;
    toggle(true);
    step(at);
    assert.equal(actor.reaction, null);
    toggle(false);
    step(at + 1);
    assert.equal(count, 1);
  }
  scene.ambiance = 'lively';
  scene.clearEnvironmentBubbles();
  const at = scene.time;
  step(at + 1); step(at + 86);
  assert.equal(count, 2);
  for (const property of ['intimacy', 'social', 'reaction', 'lightChatBubble']) {
    const deadline = scene.environmentBubbleAt;
    const ongoing = { text: 'Already speaking', until: deadline + 1 };
    actor[property] = ongoing;
    step(deadline);
    assert.equal(count, 2);
    assert.equal(actor[property], ongoing);
    actor[property] = null;
    step(deadline + 1);
    assert.equal(count, 2);
  }
  scene.setAmbiance('quiet');
  assert.equal(actor.reaction, null);
});

test('precipitation stands still with reduced motion and dragging does not grow texture cache', () => {
  function mock(record) {
    return new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) }, {
      get: (target, key) => target[key] ?? ((...args) => record?.push([key, ...args])),
    });
  }
  for (const weather of ['rain', 'storm', 'snow', 'meteor']) {
    const frame = lightFrame(manualEnvironment('night', weather));
    const records = [[], [], []];
    drawWindow(mock(records[0]), frame, 1, false);
    drawWindow(mock(records[1]), frame, 13, false);
    drawWindow(mock(records[2]), frame, 13, true);
    assert.deepEqual(records[0], records[1]);
    assert.notDeepEqual(records[0], records[2]);
  }
  const frame = lightFrame(manualEnvironment('night'));
  const context = mock();
  const lamp = { kind: 'floor-lamp', x: 580, y: 500 };
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class { getContext() { return context; } };
  try {
    drawFloorLight(context, [lamp], frame);
    drawLampCore(context, lamp, frame);
    const count = lightTextureCount();
    assert.ok(count > 0);
    for (let i = 0; i < 1000; i++) {
      lamp.x++;
      lamp.flipX = i % 2 === 0;
      drawFloorLight(context, [lamp], frame);
      drawLampCore(context, lamp, frame);
    }
    assert.equal(lightTextureCount(), count);
  } finally { globalThis.OffscreenCanvas = previous; }
});

test('the proxy shares its global concurrency cap and weather LRU stays bounded', async () => {
  const jobs = [];
  let alwaysRespond = false;
  let clock = time;
  const service = createWorldWeather({ now: () => time, monotonicNow: () => clock, fetch: async url => {
    if (alwaysRespond) return snow();
    const pending = Promise.withResolvers();
    jobs.push({ ...pending, search: url.pathname.endsWith('search') });
    return pending.promise;
  } });
  try {
    const requests = [weather(service), weather(service, query(1)), cities(service, 'A'), cities(service, 'B')];
    const shared = weather(service);
    assert.equal(jobs.length, 4);
    assert.equal((await weather(service, query(2))).reason, 'rate-limit');
    assert.equal((await cities(service)).reason, 'rate-limit');
    for (const task of jobs) task.resolve(task.search ? Response.json({ generationtime_ms: 1 }) : snow());
    assert.ok((await Promise.all([...requests, shared])).every(row => !row.degraded));
    alwaysRespond = true;
    for (let lat = 2; lat <= 64; lat++) {
      if (lat % 10 === 2) clock += minutes;
      assert.equal((await weather(service, query(lat))).degraded, false);
    }
    assert.equal((await weather(service, query(64))).cached, true);
    assert.equal((await weather(service)).cached, false, 'oldest entry was evicted inside its TTL');
  } finally { service.close(); }
});

test('insecure contexts and iframe policy denial do not reach the browser geolocation API', () => {
  const keys = ['isSecureContext', 'document', 'navigator'];
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const set = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true });
  let controller, platformReads = 0;
  try {
    set('navigator', { get geolocation() { platformReads++; return null; } });
    set('isSecureContext', false);
    const fixture = setupController();
    controller = fixture.controller;
    controller.setMode('real');
    controller.locate();
    assert.equal(controller.status, 'unavailable');
    set('isSecureContext', true);
    set('document', { featurePolicy: { allowsFeature: feature => feature !== 'geolocation' } });
    controller.locate();
    assert.equal(controller.status, 'unavailable');
    assert.equal(platformReads, 0);
  } finally {
    controller?.dispose();
    for (const [i, key] of keys.entries()) {
      if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
      else delete globalThis[key];
    }
  }
});

test('shared revisions defeat a withheld storage event, city changes, and clear/reselect ABA', async () => {
  for (const action of ['clear', 'switch-city', 'same-city-again']) {
    const geolocation = [], pending = [];
    const fixture = setupController({}, {
      geolocation: () => ({ getCurrentPosition(ok) { geolocation.push(ok); } }),
      request: (url, signal) => {
        const task = Promise.withResolvers();
        pending.push({ url, signal, ...task });
        return task.promise;
      },
    });
    const a = fixture.controller;
    const b = createPlanetController({ storage: fixture.storage, update() {}, now: () => time, seed: () => 92, request() {} });
    try {
      a.setMode('real');
      a.chooseLocation(city);
      await turn();
      assert.equal(pending.length, 1);
      a.locate();
      const previous = a.config.revision;
      b.onStorage(PLANET_ENV_KEY);
      b.chooseLocation(action === 'switch-city' ? { ...city, lat: 51.5, lon: -.1 } : null);
      if (action === 'same-city-again') b.chooseLocation(city);
      const saved = fixture.map.get(PLANET_ENV_KEY);
      assert.ok(JSON.parse(saved).revision > previous);
      geolocation[0]({ coords: { latitude: 35.712345, longitude: 139.712345 } });
      pending[0].resolve({ ...result, weather: 'snow' });
      await turn();
      a.onStorage(PLANET_ENV_KEY);
      assert.equal(fixture.map.get(PLANET_ENV_KEY), saved, action);
      assert.equal(a.environment.weather, 'clear');
      assert.equal(pending.length, 1, 'obsolete work emitted no other request');
      assert.equal(a.config.revision, b.config.revision);
    } finally { a.dispose(); b.dispose(); }
  }
});

test('a shared change stops dispatch before the request microtask and stops a response already in flight', async () => {
  const pending = [];
  const fixture = setupController({}, { request: (url, signal) => {
    const task = Promise.withResolvers();
    pending.push({ url, signal, ...task });
    return task.promise;
  } });
  const a = fixture.controller, b = createPlanetController({ storage: fixture.storage, update() {},
    now: () => time, seed: () => 92, request() {} });
  try {
    a.setMode('real');
    a.chooseLocation(city);
    b.chooseLocation(null);
    await turn();
    assert.equal(pending.length, 0);
    assert.equal(a.config.location, null);
    a.chooseLocation(city);
    await turn();
    b.chooseLocation(null);
    b.chooseLocation(city);
    pending[0].resolve({ ...result, weather: 'snow' });
    await turn();
    assert.equal(a.config.location.lat, city.lat);
    assert.equal(a.environment.weather, 'clear');
    assert.equal(pending.length, 1);
    assert.equal(a.config.revision, b.config.revision);
  } finally { a.dispose(); b.dispose(); }
});

test('future weather timestamps and a sixty-minute browser rollback use bounded refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let wall = time, calls = 0;
  const f = setupController({}, {
    now: () => wall,
    request: async () => {
      calls++;
      if (calls === 1) return result;
      return calls === 2 ? { ...result, fetchedAt: wall, observedAt: wall + minutes }
        : { ...result, fetchedAt: wall, observedAt: wall };
    },
  });
  const a = f.controller;
  try {
    a.setMode('real');
    a.chooseLocation(city);
    await turn();
    assert.equal(a.environment.weather, 'rain');
    wall -= 60 * minutes;
    t.mock.timers.tick(10_000);
    assert.equal(a.environment.weather, 'clear');
    assert.equal(a.status, 'offline');
    t.mock.timers.tick(59_999);
    await turn();
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await turn();
    assert.equal(calls, 2);
    assert.equal(a.environment.weather, 'clear', 'future observedAt is rejected even with a current fetchedAt');
    t.mock.timers.tick(60_000);
    await turn();
    assert.equal(calls, 3);
    assert.equal(a.environment.weather, 'rain');
  } finally { a.dispose(); t.mock.timers.reset(); }
});

test('proxy TTL, cooldown and budget are independent of a sixty-minute wall-clock rollback', async () => {
  let wall = time, monotonic = 0, calls = 0, offline = false;
  const service = createWorldWeather({ now: () => wall, monotonicNow: () => monotonic, fetch: async () => {
    calls++;
    return offline ? new Response(null, { status: 503 }) : snow(wall);
  } });
  try {
    const first = await weather(service);
    assert.equal(first.observedAt, time);
    for (let i = 1; i < 12; i++) assert.equal((await weather(service, query(i))).degraded, false);
    wall -= 60 * minutes;
    monotonic = minutes - 1;
    assert.equal((await weather(service, query(12))).reason, 'rate-limit');
    assert.equal((await weather(service)).fetchedAt, time);
    monotonic = 15 * minutes;
    offline = true;
    const stale = await weather(service);
    assert.equal(stale.stale, true);
    assert.equal(stale.fetchedAt, time);
    wall += 60 * minutes;
    assert.equal((await weather(service)).reason, 'upstream-status');
    assert.equal(calls, 13);
    monotonic += minutes;
    offline = false;
    assert.equal((await weather(service)).degraded, false);
    assert.equal(calls, 14);
  } finally { service.close(); }
});

test('forecast verifies city-local observation and daily dates through midnight and DST', async () => {
  let wall = Date.parse('2026-12-04T18:19Z'), monotonic = 0;
  let data = {
    ...forecast, timezone: 'Asia/Kathmandu', utc_offset_seconds: 20700, current: { ...forecast.current, time: '2026-12-04T23:55' },
    daily: { time: ['2026-12-04', '2026-12-05'], sunrise: [null, null], sunset: [null, null] },
  };
  const service = createWorldWeather({ now: () => wall, monotonicNow: () => monotonic, fetch: async () => Response.json(data) });
  try {
    const accepted = await weather(service);
    assert.equal(accepted.observedAt, Date.parse('2026-12-04T18:10Z'));
    assert.equal(accepted.fetchedAt, wall);
    monotonic = 15 * minutes;
    data = { ...data, daily: { time: ['2020-12-04'], sunrise: [null], sunset: [null] } };
    const stale = await weather(service);
    assert.deepEqual([stale.reason, stale.stale, stale.observedAt], ['forecast-out-of-window', true, accepted.observedAt]);
    assert.equal((await weather(service, query(1))).source, 'fallback');
    data = { ...data, current: { ...data.current, time: '2020-12-04T23:55' } };
    assert.equal((await weather(service, query(2))).reason, 'observation-out-of-window');
    data = { ...forecast, current: { ...forecast.current, time: '2026-06-04T10:00' },
      daily: { time: ['2026-06-04'] } };
    wall = Date.parse('2026-06-04T14:04Z');
    assert.equal((await weather(service, query(3))).observedAt, Date.parse('2026-06-04T14:00Z'));
  } finally { service.close(); }
});

test('a local cache commit error propagates and does not poison the upstream cooldown', async () => {
  let clockReads = 0, calls = 0;
  const service = createWorldWeather({ now: () => time, monotonicNow: () => {
    if (++clockReads === 2) throw new Error('test cache commit failure');
    return 0;
  }, fetch: async () => { calls++; return snow(); } });
  try {
    await assert.rejects(weather(service), /test cache commit failure/);
    assert.equal((await weather(service)).weather, 'snow');
    assert.equal(calls, 2);
  } finally { service.close(); }
});

test('weather auth retry rechecks the shared location before sending coordinates', async () => {
  const keys = ['document', 'location', 'window', 'fetch'];
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const set = (key, value) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const oldToken = 'a'.repeat(64), newToken = 'b'.repeat(64);
  set('document', { querySelector: () => ({ content: oldToken }) });
  set('location', { search: '' });
  set('window', {});
  try {
    for (const [action, challenge] of [['clear', 401], ['switch', 403], ['keep', 401]]) {
      const authStarted = Promise.withResolvers(), authResponse = Promise.withResolvers(), settled = Promise.withResolvers();
      const attempts = [];
      set('fetch', async (url, options) => {
        if (url === '/') {
          authStarted.resolve();
          return authResponse.promise;
        }
        assert.match(url, /^\/api\/world\/weather\?lat=40\.7&lon=-74\.0$/);
        attempts.push(options.headers['X-Hub-Token']);
        return attempts.length === 1 ? Response.json({ error: 'Expired credentials' }, { status: challenge }) : Response.json(result);
      });
      const { api, channel } = await import('../public/world/shell/api.js?weather-auth-' + action);
      const fixture = setupController({}, {
        request: (url, signal, beforeAttempt) => api(url, 'GET', undefined, false, { signal, beforeAttempt })
          .finally(settled.resolve),
      });
      const a = fixture.controller;
      const b = createPlanetController({ storage: fixture.storage, update() {}, now: () => time,
        seed: () => 92, request: () => assert.fail('inactive tab sent a weather request') });
      try {
        a.setMode('real');
        a.chooseLocation(city);
        await authStarted.promise;
        const oldRevision = a.config.revision;
        b.onStorage(PLANET_ENV_KEY);
        if (action === 'clear') b.chooseLocation(null);
        if (action === 'switch') b.chooseLocation({ ...city, lat: 51.5, lon: -.1 });
        const rawAfterChoice = fixture.map.get(PLANET_ENV_KEY);
        assert.equal(a.config.revision, oldRevision, 'withhold storage event from the original tab');
        authResponse.resolve(new Response('<meta name="hub-token" content="' + newToken + '">'));
        await settled.promise;
        await turn();
        assert.deepEqual(attempts, action === 'keep' ? [oldToken, newToken] : [oldToken], action);
        assert.equal(fixture.map.get(PLANET_ENV_KEY), rawAfterChoice, action);
        assert.equal(a.config.revision, b.config.revision, action);
        assert.equal(a.environment.weather, action === 'keep' ? 'rain' : 'clear', action);
      } finally {
        a.dispose();
        b.dispose();
        channel?.close();
      }
    }
  } finally {
    for (const [i, key] of keys.entries()) {
      if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
      else delete globalThis[key];
    }
  }
});



test('a handoff checkpoints custom time and restores only the matching valid real weather', async () => {
  const world = setupController();
  const reopened = [];
  try {
    world.controller.setMode('custom');
    world.controller.editCustom('dayLengthMinutes', 12);
    world.timeAt(time + 16 * minutes);
    const clock = world.controller.exportSnapshot();
    assert.equal(clock.mode, 'custom');
    assert.ok(clock.cycleFloor > clock.anchorCycle);
    assert.equal(JSON.parse(world.map.get(PLANET_ENV_KEY)).custom.cycleFloor, clock.cycleFloor);
    const custom = setupController(Object.fromEntries(world.map));
    reopened.push(custom);
    custom.controller.applySnapshot(clock);
    assert.equal(custom.controller.exportSnapshot().cycleFloor, clock.cycleFloor);
    custom.controller.applySnapshot({ ...clock, anchorRealMs: clock.anchorRealMs + 1, cycleFloor: 500 });
    assert.equal(custom.controller.exportSnapshot().cycleFloor, clock.cycleFloor);

    const real = setupController({}, { request: async () => result });
    reopened.push(real);
    real.controller.setMode('real');
    real.controller.chooseLocation(city);
    await turn();
    const weather = real.controller.exportSnapshot();
    assert.equal(weather.weather.weather, 'rain');
    const copied = setupController(Object.fromEntries(real.map), { request: async () => ({}) });
    reopened.push(copied);
    copied.controller.applySnapshot({ ...weather, location: { ...weather.location, city: 'elsewhere' } });
    assert.notEqual(copied.controller.environment.weather, 'rain');
    copied.controller.applySnapshot(weather);
    assert.equal(copied.controller.environment.weather, 'rain');
  } finally {
    for (const row of [world, ...reopened]) row.controller.dispose();
  }
});
