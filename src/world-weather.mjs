import { cityNames, coarseCoordinate, nearbyCityCoordinates, normalizeCityName, offlineCities } from '../public/world/engine/planet-cities.js';
import { exactCityAlias, prefixCityAlias } from './world-city-aliases.mjs';

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const CITIES = 'https://geocoding-api.open-meteo.com/v1/search';
const han = /\p{Script=Han}/u;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const BODY_LIMIT = 64 * 1024;
const TIMEOUT = 4500;
const control = /[\p{Cc}\p{Cf}]/gu;
const weatherCodes = new Map([
  [0, 'clear'], [1, 'clear'], ...[2, 3, 45, 48].map(code => [code, 'cloudy']),
  ...[51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].map(code => [code, 'rain']),
  ...[71, 73, 75, 77, 85, 86].map(code => [code, 'snow']),
  ...[95, 96, 99].map(code => [code, 'storm']),
]);
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

class WeatherUpstreamError extends Error {}
const problem = reason => new WeatherUpstreamError(reason);

function timezone(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_+/-]{1,80}$/.test(value)) return null;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return value; } catch { return null; }
}

function parseSun(value, date) {
  if (value == null) return [null, null];
  const match = typeof value === 'string' && timePattern.exec(value);
  if (!match || match[1] !== date) throw problem('invalid-data');
  return [value, Number(match[2]) * 60 + Number(match[3])];
}

function observation(value, zone, offset, receivedAt) {
  if (typeof value !== 'string' || !timePattern.test(value)) throw problem('invalid-data');
  const civil = Date.parse(value + 'Z');
  if (!Number.isFinite(civil) || new Date(civil).toISOString().slice(0, 16) !== value) throw problem('invalid-data');
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const localMinute = instant => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
    return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
  };
  // Around a DST transition the current observation can use yesterday's offset
  // or belong to either occurrence of a repeated local time.
  const offsets = new Set([offset * 1000]);
  for (const instant of [receivedAt - 2 * HOUR, receivedAt + MINUTE]) {
    offsets.add(Date.parse(localMinute(instant) + 'Z') - Math.floor(instant / MINUTE) * MINUTE);
  }
  const candidates = [...offsets].map(ms => civil - ms)
    .filter(instant => instant >= receivedAt - 90 * MINUTE && instant <= receivedAt + 5 * MINUTE && localMinute(instant) === value);
  const observedAt = candidates.sort((a, b) => Math.abs(receivedAt - a) - Math.abs(receivedAt - b))[0];
  if (observedAt === undefined) throw problem('observation-out-of-window');
  return { observedAt, observedDate: value.slice(0, 10), today: localMinute(receivedAt).slice(0, 10) };
}

function forecast(data, receivedAt) {
  const current = data?.current;
  const daily = data?.daily;
  const zone = timezone(data?.timezone);
  const offset = data?.utc_offset_seconds;
  const weather = weatherCodes.get(current?.weather_code);
  if (!weather || ![0, 1].includes(current.is_day) || !Number.isFinite(current.temperature_2m) ||
      !zone || !Number.isInteger(offset) || Math.abs(offset) > 14 * 3600 ||
      !Array.isArray(daily?.time) || daily.time.length < 1 || daily.time.length > 2 ||
      !['sunrise', 'sunset'].every(key => daily[key] == null ||
        (Array.isArray(daily[key]) && daily[key].length === daily.time.length))) throw problem('invalid-data');
  const { observedAt, observedDate, today } = observation(current.time, zone, offset, receivedAt);
  const todayEpoch = Date.parse(today + 'T00:00Z');
  const days = daily.time.map((date, index) => {
    if (typeof date !== 'string' || !datePattern.test(date) ||
        new Date(date + 'T00:00Z').toJSON()?.slice(0, 10) !== date ||
        (index > 0 && Date.parse(date + 'T00:00Z') - Date.parse(daily.time[index - 1] + 'T00:00Z') !== DAY)) {
      throw problem('invalid-data');
    }
    if (Math.abs(Date.parse(date + 'T00:00Z') - todayEpoch) > DAY) throw problem('forecast-out-of-window');
    const [sunriseIso, sunriseMinuteOfDay] = parseSun(daily.sunrise?.[index], date);
    const [sunsetIso, sunsetMinuteOfDay] = parseSun(daily.sunset?.[index], date);
    return { date, sunriseIso, sunsetIso, sunriseMinuteOfDay, sunsetMinuteOfDay };
  });
  if (!days.some(day => day.date === today || day.date === observedDate)) throw problem('forecast-out-of-window');
  return { observedAt, timezone: zone, utcOffsetSeconds: offset, weather, weatherCode: current.weather_code,
    isDay: current.is_day === 1, temperatureC: current.temperature_2m, daily: days };
}

function cities(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      (data.results === undefined ? !Number.isFinite(data.generationtime_ms) : !Array.isArray(data.results))) {
    throw problem('invalid-data');
  }
  return (data.results || []).slice(0, 10).flatMap(row => {
    const lat = coarseCoordinate(row?.latitude, 90);
    const lon = coarseCoordinate(row?.longitude, 180);
    const zone = timezone(row?.timezone);
    const clean = value => typeof value === 'string' ? value.replace(control, '').trim().slice(0, 100) : '';
    const name = clean(row?.name);
    return lat === null || lon === null || !zone || !name ? [] : [{
      name, region: [...new Set([clean(row.admin1), clean(row.country)].filter(label => label && label !== name))].join(' · '),
      lat, lon, timezone: zone, utcOffsetSeconds: null,
    }];
  });
}

function cityUrl(name, lang) {
  const url = new URL(CITIES);
  url.search = new URLSearchParams({ name, language: lang, count: '10' });
  return url;
}

function mergeCities(online, local, q, lang, alias) {
  const query = normalizeCityName(q);
  const merged = [];
  for (const row of [...online, ...local]) {
    const city = alias?.keys.has(normalizeCityName(row.name))
      ? { ...row, zh: alias.zh, en: alias.en, name: alias[lang] } : row;
    const names = cityNames(city);
    const duplicate = merged.find(entry => nearbyCityCoordinates(entry.city, city) &&
      names.some(name => entry.names.includes(name)));
    if (!duplicate) {
      merged.push({ city, names });
    } else {
      const { city: first } = duplicate;
      // Keep upstream coordinates and zone, enriching them with any preset labels.
      if (city.zh && !first.zh) Object.assign(first, { zh: city.zh, en: city.en, name: city[lang] });
      if (city.region && !first.region) first.region = city.region;
      duplicate.names = [...new Set([...duplicate.names, ...names])];
    }
  }
  const exact = ({ names }) => names.includes(query) || names.some(name => alias?.keys.has(name));
  // Stable for equally ranked results, including the upstream ordering.
  return merged.sort((a, b) => Number(exact(b)) - Number(exact(a))).slice(0, 10).map(entry => entry.city);
}

function lruSet(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

async function readJson(response, controller) {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw problem(response.status === 429 ? 'upstream-limit' : 'upstream-status');
  }
  if (!response.body) throw problem('invalid-data');
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  controller.signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read().catch(() => { throw controller.signal.reason ?? problem('upstream-body'); });
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) {
        controller.abort(problem('body-limit'));
        throw controller.signal.reason;
      }
      body += decoder.decode(value, { stream: true });
    }
    complete = true;
    return JSON.parse(body + decoder.decode());
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw problem('invalid-data');
    throw error;
  } finally {
    controller.signal.removeEventListener('abort', cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}

function subscribe(entry, signal) {
  entry.waiters++;
  return new Promise((resolve, reject) => {
    function release() {
      signal?.removeEventListener('abort', abort);
      if (--entry.waiters === 0 && !entry.settled) entry.controller.abort(problem('cancelled'));
    }
    function abort() {
      release();
      reject(signal.reason);
    }
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    entry.promise.then(value => {
      if (signal?.aborted) return;
      release();
      resolve(value);
    }, error => {
      if (signal?.aborted) return;
      release();
      reject(error);
    });
  });
}

export function createWorldWeather({ fetch: outbound = globalThis.fetch, now = Date.now, monotonicNow = () => performance.now() } = {}) {
  const makeLane = (ttl, limit, minute, day) => ({
    ttl, limit, minute, day, cache: new Map(), failures: new Map(), sent: [],
  });
  const lanes = { forecast: makeLane(15 * MINUTE, 64, 12, 1200), cities: makeLane(HOUR, 128, 15, 800) };
  const inFlight = new Map();
  let active = 0;
  let closed = false;

  function takeBudget(lane, time, retry = false) {
    while (lane.sent.length && lane.sent[0] <= time - DAY) lane.sent.shift();
    if ((!retry && active >= 4) || lane.sent.length >= lane.day ||
        lane.sent.slice(-lane.minute).filter(at => at > time - MINUTE).length >= lane.minute) return false;
    lane.sent.push(time);
    return true;
  }

  function start(lane, key, load) {
    const controller = new AbortController();
    const { signal } = controller;
    const entry = { controller, waiters: 0, settled: false };
    active++;
    inFlight.set(key, entry);
    const timer = setTimeout(() => controller.abort(problem('timeout')), TIMEOUT);
    const upstream = async url => {
      signal.throwIfAborted();
      let response;
      try { response = await outbound(url, { signal, redirect: 'error', credentials: 'omit' }); }
      catch { throw signal.reason ?? problem('unavailable'); }
      if (signal.aborted) {
        void response.body?.cancel().catch(() => {});
        throw signal.reason;
      }
      return readJson(response, controller);
    };
    let abort;
    const aborted = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    entry.promise = Promise.race([aborted, load(upstream, signal)]).then(data => {
      signal.throwIfAborted();
      return { success: data };
    }).catch(error => {
      if (!(error instanceof WeatherUpstreamError)) throw error;
      return { reason: error.message };
    }).then(result => {
      // A local bookkeeping failure must reach the route's internal-error handler.
      if (result.success) {
        if (signal.aborted) return { reason: signal.reason.message };
        lruSet(lane.cache, key, { data: result.success, at: monotonicNow() }, lane.limit);
        lane.failures.delete(key);
      } else if (!closed && !['cancelled', 'rate-limit'].includes(result.reason)) {
        lruSet(lane.failures, key, { at: monotonicNow(), reason: result.reason }, 64);
      }
      return result;
    }).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      entry.settled = true;
      active--;
      if (inFlight.get(key) === entry) inFlight.delete(key);
    });
    return entry;
  }

  function searchCities(q, lang, lane) {
    const chinese = han.test(q);
    const exact = chinese ? exactCityAlias(q) : undefined;
    const local = offlineCities(exact?.zh ?? q, lang);
    const firstQuery = exact?.query ?? q;
    const exactRetry = exact && !local.length ? (lang === 'zh' ? q : exact.en) : null;
    // A Chinese fallback uses the original spelling, which can index a different upstream result.
    const shareAlias = exact && (lang === 'en' || !exactRetry);
    const key = 'cities:' + lang + ':' + (shareAlias ? 'alias:' + exact.zh : 'query:' + q.toLowerCase());
    const load = async (upstream, signal) => {
      let alias = exact;
      let online = cities(await upstream(cityUrl(firstQuery, lang)));
      if (!online.length && chinese) {
        signal.throwIfAborted();
        let retry = exactRetry;
        if (!exact) {
          alias = prefixCityAlias(q);
          retry = alias?.query ?? (q.endsWith('市') ? q.slice(0, -1).trimEnd() : q + '市');
        }
        if (retry && retry !== firstQuery) {
          if (!takeBudget(lane, monotonicNow(), true)) throw problem('rate-limit');
          online = cities(await upstream(cityUrl(retry, lang)));
          if (exact && exact.query !== exact.en) {
            // Without the qualifier, a shared romanization cannot identify one city.
            alias = lang === 'en' ? undefined
              : { ...exact, keys: new Set([...exact.keys].filter(name => han.test(name))) };
          }
        }
      }
      return { cities: mergeCities(online, local, q, lang, alias), fetchedAt: now() };
    };
    return { key, fallback: () => ({ cities: local }), load };
  }

  async function handle(path, method, query, signal) {
    if (method !== 'GET') return { status: 405, data: { error: 'Method not allowed' } };
    const search = path.endsWith('/cities');
    const keys = search ? ['q', 'lang'] : ['lat', 'lon'];
    const bad = { status: 400, data: { error: 'Invalid weather query' } };
    if ([...query.keys()].some(key => !keys.includes(key)) || keys.some(key => query.getAll(key).length !== 1)) return bad;
    const lane = search ? lanes.cities : lanes.forecast;
    let key, fallback, load;
    let coordinates = {};
    if (search) {
      const q = query.get('q').replace(control, '').trim().normalize('NFKC');
      const lang = query.get('lang');
      if (![...q].length || [...q].length > 60 || !['zh', 'en'].includes(lang)) return bad;
      ({ key, fallback, load } = searchCities(q, lang, lane));
    } else {
      const number = (name, limit) => {
        const raw = query.get(name).trim();
        return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) ? coarseCoordinate(Number(raw), limit) : null;
      };
      const lat = number('lat', 90), lon = number('lon', 180);
      if (lat === null || lon === null) return bad;
      key = 'forecast:' + lat + ',' + lon;
      coordinates = { lat, lon };
      const url = new URL(FORECAST);
      url.search = new URLSearchParams({ latitude: lat.toFixed(1), longitude: lon.toFixed(1),
        current: 'weather_code,is_day,temperature_2m', daily: 'sunrise,sunset', timezone: 'auto', forecast_days: '2' });
      fallback = () => ({ lat, lon, timezone: null, utcOffsetSeconds: null, weather: 'clear',
        observedAt: null, weatherCode: null, isDay: null, temperatureC: null, daily: [] });
      load = async upstream => {
        const data = await upstream(url);
        const fetchedAt = now();
        return { ...forecast(data, fetchedAt), fetchedAt };
      };
    }
    const respond = (value, { reason = null, cached = false, stale = false, source = 'open-meteo' } = {}) => ({
      status: 200, data: { ok: true, degraded: !!reason, stale, cached, source, reason, ...coordinates, ...value },
    });
    signal?.throwIfAborted();
    const time = monotonicNow();
    const hit = lane.cache.get(key);
    if (hit) lruSet(lane.cache, key, hit, lane.limit);
    if (hit && time - hit.at < lane.ttl) return respond(hit.data, { cached: true });

    let entry = inFlight.get(key);
    if (entry?.controller.signal.aborted) entry = null;
    const failure = lane.failures.get(key);
    let reason;
    if (closed) reason = 'unavailable';
    else if (!entry && failure && time - failure.at < MINUTE) reason = failure.reason;
    else if (!entry && !takeBudget(lane, time)) reason = 'rate-limit';
    else {
      entry ||= start(lane, key, load);
      const result = await subscribe(entry, signal);
      if (result.success) return respond(result.success);
      reason = result.reason;
    }
    if (!search && hit && monotonicNow() - hit.at <= 3 * HOUR) return respond(hit.data, { reason, cached: true, stale: true });
    return respond({ ...fallback(), fetchedAt: null }, { reason, source: 'fallback' });
  }

  return {
    handle,
    close() {
      closed = true;
      for (const entry of inFlight.values()) entry.controller.abort(problem('cancelled'));
      inFlight.clear();
      for (const lane of Object.values(lanes)) { lane.cache.clear(); lane.failures.clear(); }
    },
  };
}
