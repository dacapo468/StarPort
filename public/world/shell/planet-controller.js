import { requestLifetime, untilAbort } from './request-lifetime.js';
import { coarseCoordinate, offlineCities } from '../engine/planet-cities.js';
import { PLANET_ENV_KEY, LEGACY_LIGHT_KEY, PHASES, WEATHERS, WEATHER_TTL, normalizePlanet, normalizeLocation,
  normalizePlanetName, normalizeWeights, cycleAt, cycleForCustomPhase, customEnvironment, sampleWeather,
  realEnvironment, weatherSnapshotAge, manualEnvironment, legacyProjection } from '../engine/planet-environment.js';

const WEATHER_RETRY = 60_000;

function permittedGeolocation() {
  if (!globalThis.isSecureContext) return null;
  const policy = document.permissionsPolicy ?? document.featurePolicy;
  if (policy?.allowsFeature('geolocation') === false) return null;
  return navigator.geolocation;
}

export function createPlanetController({ storage, request, update, now = Date.now,
  seed = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0],
  geolocation = permittedGeolocation }) {
  const read = key => {
    try { return storage.getItem(key); } catch { return null; }
  };
  const write = (key, value) => {
    try { storage.setItem(key, value); return true; } catch { return false; }
  };
  function parse(raw) {
    try { return JSON.parse(raw); } catch { return null; }
  }

  let raw = read(PLANET_ENV_KEY);
  const initialSeed = seed();
  let config = normalizePlanet(parse(raw), now(), initialSeed, read(LEGACY_LIGHT_KEY));
  let cycle = config.custom.cycleFloor;
  let snapshot = null;
  let status = '';
  let locating = false;
  let active = false;
  let disposed = false;
  let epoch = 0;
  let timer, refreshTimer, weatherRequest, cityRequest;
  let rendered, projection;

  async function readWeather(path, signal, beforeAttempt) {
    const lifetime = requestLifetime(6500, signal);
    try {
      return await untilAbort(lifetime.signal, () => {
        if (!beforeAttempt()) throw new DOMException('Planet settings changed', 'AbortError');
        return request(path, lifetime.signal, beforeAttempt);
      });
    }
    finally { lifetime.dispose(); }
  }

  function persist() {
    config.custom.cycleFloor = cycle;
    const next = JSON.stringify(config);
    if (write(PLANET_ENV_KEY, next)) raw = next;
  }
  if (raw !== null && raw !== JSON.stringify(config) && read(PLANET_ENV_KEY) === raw) persist();

  // Storage notifications are asynchronous. Check the shared value at the point
  // of use, including subsequent attempts after authentication refresh.
  function isCurrent(generation, revision, expectedRaw) {
    if (disposed || generation !== epoch) return false;
    const latest = read(PLANET_ENV_KEY);
    if (latest === expectedRaw && revision === config.revision) return true;
    onStorage(PLANET_ENV_KEY, true);
    return false;
  }

  function invalidate() {
    epoch++;
    locating = false;
    clearTimeout(refreshTimer);
    clearTimeout(timer);
    weatherRequest?.abort();
    weatherRequest = undefined;
    cancelSearch();
  }

  function render() {
    clearTimeout(timer);
    const time = now();
    let env;
    if (config.mode === 'custom') {
      cycle = cycleAt(config.custom, time, cycle);
      env = customEnvironment(config.custom, cycle);
      // Checkpoint completed slots so a backward system clock cannot replay them after reload.
      const previous = customEnvironment(config.custom, config.custom.cycleFloor);
      const advanced = env.dayIndex !== previous.dayIndex || env.slotIndex !== previous.slotIndex || env.phase !== previous.phase;
      if (active && advanced && read(PLANET_ENV_KEY) === raw) persist();
    } else if (config.mode === 'real') {
      if (snapshot && !Number.isFinite(weatherSnapshotAge(snapshot, time))) {
        snapshot = null;
        if (active && !weatherRequest && !locating && config.location) {
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(refreshWeather, WEATHER_RETRY);
        }
        if (status !== 'locating' && status !== 'denied' && status !== 'disconnected') status = 'offline';
      }
      env = realEnvironment(time, status === 'disconnected' ? null : config.location, snapshot);
    } else {
      env = manualEnvironment(config.preset);
    }
    const next = legacyProjection(env.phase);
    if (projection !== next) {
      projection = next;
      if (read(LEGACY_LIGHT_KEY) !== next) write(LEGACY_LIGHT_KEY, next);
    }
    rendered = env;
    const location = config.mode === 'real' && status !== 'disconnected' ? config.location : null;
    update({ ...env, clockMode: config.mode, location }, next);
    if (active && config.mode !== 'manual') timer = setTimeout(render, config.mode === 'custom' ? 1000 : 10_000);
  }

  async function refreshWeather() {
    clearTimeout(refreshTimer);
    if (!active || config.mode !== 'real' || !config.location || weatherRequest || locating) return;
    const generation = epoch, revision = config.revision, expectedRaw = raw;
    const current = () => isCurrent(generation, revision, expectedRaw);
    if (!current()) return;
    const { lat, lon } = config.location;
    const controller = weatherRequest = new AbortController();
    let delay = WEATHER_RETRY;
    try {
      const query = new URLSearchParams({ lat: lat.toFixed(1), lon: lon.toFixed(1) });
      const data = await readWeather('/world/weather?' + query, controller.signal, current);
      if (!current()) return;
      const age = weatherSnapshotAge(data, now());
      if (data?.ok && data.lat === lat && data.lon === lon && Number.isFinite(age) && Array.isArray(data.daily)) {
        snapshot = data;
        status = data.degraded ? 'stale' : '';
        if (!data.degraded) delay = Math.max(WEATHER_RETRY, Math.min(WEATHER_TTL, WEATHER_TTL - age));
      } else {
        if (snapshot) snapshot = { ...snapshot, degraded: true };
        status = 'offline';
      }
    } catch {
      if (!current()) return;
      snapshot = null;
      status = 'disconnected';
    } finally {
      if (weatherRequest === controller) weatherRequest = undefined;
      if (active && current()) {
        refreshTimer = setTimeout(refreshWeather, delay);
        render();
      }
    }
  }

  function restart(deferWeather = false) {
    clearTimeout(refreshTimer);
    render();
    if (!active || config.mode !== 'real' || !config.location) return;
    const age = weatherSnapshotAge(snapshot, now());
    if (deferWeather) {
      refreshTimer = setTimeout(refreshWeather, WEATHER_RETRY);
    } else if (!snapshot?.degraded && age < WEATHER_TTL) {
      refreshTimer = setTimeout(refreshWeather, WEATHER_TTL - age);
    } else void refreshWeather();
  }

  function change(patch) {
    invalidate();
    config = { ...config, ...patch, revision: config.revision + 1 };
    status = '';
    snapshot = null;
    persist();
    restart();
  }

  function chooseLocation(location) {
    onStorage(PLANET_ENV_KEY, true);
    if (config.mode !== 'real') return;
    location = normalizeLocation(location);
    change({ location });
  }

  function locate() {
    onStorage(PLANET_ENV_KEY, true);
    if (!active || config.mode !== 'real' || locating) return;
    let api;
    try { api = geolocation(); } catch {}
    if (typeof api?.getCurrentPosition !== 'function') {
      status = 'unavailable';
      render();
      return;
    }
    invalidate();
    locating = true;
    const generation = epoch, revision = config.revision, expectedRaw = raw;
    const current = () => isCurrent(generation, revision, expectedRaw);
    status = 'locating';
    render();
    function failed() {
      if (!current()) return;
      locating = false;
      status = 'denied';
      restart();
    }
    try {
      api.getCurrentPosition(({ coords }) => {
        const lat = coarseCoordinate(coords.latitude, 90), lon = coarseCoordinate(coords.longitude, 180);
        if (!current()) return;
        if (lat === null || lon === null) return failed();
        change({ location: normalizeLocation({ lat, lon }) });
      }, failed, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
    } catch { failed(); }
  }

  function cancelSearch() {
    cityRequest?.abort();
    cityRequest = undefined;
  }

  async function search(q, lang) {
    onStorage(PLANET_ENV_KEY, true);
    cancelSearch();
    if (!active || config.mode !== 'real') return null;
    const controller = cityRequest = new AbortController();
    const generation = epoch, revision = config.revision, expectedRaw = raw;
    const current = () => isCurrent(generation, revision, expectedRaw);
    q = q.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().normalize('NFKC');
    if (![...q].length || [...q].length > 60) { cityRequest = undefined; return []; }
    try {
      const data = await readWeather('/world/weather/cities?' + new URLSearchParams({ q, lang }), controller.signal, current);
      if (cityRequest !== controller || !current()) return null;
      return Array.isArray(data?.cities) ? data.cities.slice(0, 10).flatMap(row => {
        const city = normalizeLocation(row);
        return city?.name ? [{ ...city, region: typeof row.region === 'string' ? row.region.slice(0, 204) : '' }] : [];
      }) : offlineCities(q, lang);
    } catch {
      return cityRequest === controller && current() ? offlineCities(q, lang) : null;
    } finally {
      if (cityRequest === controller) cityRequest = undefined;
    }
  }

  function onStorage(key, deferWeather = false) {
    if (disposed) return;
    const latest = read(PLANET_ENV_KEY);
    if (key === LEGACY_LIGHT_KEY && (latest !== null || raw !== null)) return;
    if (key !== PLANET_ENV_KEY && key !== LEGACY_LIGHT_KEY && key !== null) return;
    if (key === PLANET_ENV_KEY && latest === raw) return;
    const next = normalizePlanet(parse(latest), now(), initialSeed, read(LEGACY_LIGHT_KEY));
    const sameAnchor = next.custom.anchorRealMs === config.custom.anchorRealMs && next.custom.anchorCycle === config.custom.anchorCycle;
    const checkpointOnly = latest !== null && sameAnchor &&
      JSON.stringify({ ...next, custom: { ...next.custom, cycleFloor: config.custom.cycleFloor } }) === JSON.stringify(config);
    raw = latest;
    cycle = sameAnchor ? Math.max(cycle, next.custom.cycleFloor) : next.custom.cycleFloor;
    config = next;
    if (checkpointOnly) return;
    invalidate();
    status = '';
    snapshot = null;
    restart(deferWeather);
  }

  return {
    get config() { return config; },
    get environment() { return rendered; },
    get status() { return status; },
    start() { if (!disposed) restart(); },
    reconnect() { void refreshWeather(); },
    exportSnapshot() {
      onStorage(PLANET_ENV_KEY, true);
      if (config.mode === 'custom') {
        cycle = cycleAt(config.custom, now(), cycle);
        if (cycle > config.custom.cycleFloor && read(PLANET_ENV_KEY) === raw) persist();
        return { mode: 'custom', anchorRealMs: config.custom.anchorRealMs,
          anchorCycle: config.custom.anchorCycle, cycleFloor: cycle };
      }
      return config.mode === 'real' && Number.isFinite(weatherSnapshotAge(snapshot, now()))
        ? { mode: 'real', location: config.location, weather: snapshot } : null;
    },
    applySnapshot(state) {
      if (!state || state.mode !== config.mode) return;
      if (state.mode === 'custom' && state.anchorRealMs === config.custom.anchorRealMs &&
          state.anchorCycle === config.custom.anchorCycle && Number.isFinite(state.cycleFloor)) {
        cycle = Math.max(cycle, state.cycleFloor);
      } else if (state.mode === 'real' && JSON.stringify(state.location) === JSON.stringify(config.location) &&
          weatherSnapshotAge(state.weather, now()) < weatherSnapshotAge(snapshot, now())) {
        snapshot = state.weather;
      } else return;
      restart(true);
    },
    setActive(enabled) {
      if (disposed || enabled === active) return;
      active = enabled;
      invalidate();
      if (active) {
        onStorage(PLANET_ENV_KEY);
        if (status === 'locating') status = '';
        restart();
      }
    },
    pageHide() {
      if (config.mode === 'custom' && raw !== null && read(PLANET_ENV_KEY) === raw) {
        cycle = cycleAt(config.custom, now(), cycle);
        if (cycle > config.custom.cycleFloor) persist();
      }
      active = false;
      invalidate();
      if (status === 'locating') status = '';
    },
    dispose() { active = false; disposed = true; invalidate(); snapshot = null; },
    setMode(mode) {
      onStorage(PLANET_ENV_KEY, true);
      if (mode !== config.mode && ['manual', 'real', 'custom'].includes(mode)) change({ mode });
    },
    setPreset(preset) {
      onStorage(PLANET_ENV_KEY, true);
      if (PHASES.includes(preset)) change({ mode: 'manual', preset });
    },
    chooseLocation,
    locate,
    search,
    cancelSearch,
    onStorage,
    setCustomName(value) {
      onStorage(PLANET_ENV_KEY, true);
      const name = normalizePlanetName(value);
      if (config.mode !== 'custom' || name === config.custom.name) return;
      config = { ...config, custom: { ...config.custom, name } };
      persist();
      render();
    },
    jumpToPhase(phase) {
      onStorage(PLANET_ENV_KEY, true);
      if (config.mode !== 'custom' || !PHASES.includes(phase)) return;
      const time = now(), custom = config.custom;
      cycle = cycleForCustomPhase(custom, cycleAt(custom, time, cycle), phase);
      config = { ...config, custom: { ...custom, anchorRealMs: time, anchorCycle: cycle } };
      persist();
      render();
    },
    editCustom(key, value) {
      onStorage(PLANET_ENV_KEY, true);
      if (config.mode !== 'custom' || !Number.isFinite(value)) return;
      const custom = { ...config.custom };
      if (key === 'dayLengthMinutes') {
        const length = Math.min(1440, Math.max(2, value));
        if (length === custom.dayLengthMinutes) return;
        const time = now();
        cycle = cycleAt(custom, time, cycle);
        custom.dayMinutes = length * (custom.dayMinutes / custom.dayLengthMinutes);
        Object.assign(custom, { dayLengthMinutes: length, anchorRealMs: time, anchorCycle: cycle });
      } else if (key === 'dayMinutes' || key === 'nightMinutes') {
        const minutes = Math.min(custom.dayLengthMinutes, Math.max(0, value));
        const day = key === 'dayMinutes' ? minutes : custom.dayLengthMinutes - minutes;
        if (day === custom.dayMinutes) return;
        custom.dayMinutes = day;
      } else if (WEATHERS.includes(key)) {
        custom.weights = normalizeWeights({ ...custom.weights, [key]: value });
      } else return;
      config = { ...config, custom };
      persist();
      render();
    },
    rerollWeather() {
      onStorage(PLANET_ENV_KEY, true);
      if (config.mode !== 'custom') return false;
      const custom = config.custom;
      if (WEATHERS.filter(key => custom.weights[key] > 0).length < 2) return false;
      cycle = cycleAt(custom, now(), cycle);
      const { weather, dayIndex, slotIndex } = customEnvironment(custom, cycle);
      let seed = (custom.seed + 1) >>> 0;
      let changed = false;
      for (let offset = 1; offset <= 32; offset++) {
        const candidate = (custom.seed + offset) >>> 0;
        if (sampleWeather(custom.weights, candidate, dayIndex, slotIndex) === weather) continue;
        seed = candidate;
        changed = true;
        break;
      }
      config = { ...config, custom: { ...custom, seed } };
      persist();
      render();
      return changed;
    },
  };
}
