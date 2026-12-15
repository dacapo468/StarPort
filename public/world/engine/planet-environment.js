import { coarseCoordinate } from './planet-cities.js';

export const PLANET_ENV_KEY = 'starport-world-planet-env';
export const LEGACY_LIGHT_KEY = 'starport-world-2d-lighting';
export const PHASES = ['dawn', 'day', 'evening', 'night'];
export const WEATHERS = ['clear', 'cloudy', 'rain', 'storm', 'snow', 'meteor'];
const defaultWeights = { clear: 62, cloudy: 22, rain: 8, storm: 2, snow: 3, meteor: 3 };
export const WEATHER_TTL = 15 * 60_000;
export const WEATHER_MAX_AGE = 12 * WEATHER_TTL;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const mod = (v, n) => (v % n + n) % n;
const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;

export function normalizeLocation(value) {
  const lat = coarseCoordinate(value?.lat, 90), lon = coarseCoordinate(value?.lon, 180);
  if (lat === null || lon === null) return null;
  const label = text => typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100) : '';
  const timezone = typeof value.timezone === 'string' && /^[A-Za-z0-9_+/-]{1,80}$/.test(value.timezone) ? value.timezone : null;
  return { lat, lon, name: label(value.name), zh: label(value.zh), en: label(value.en), timezone,
    utcOffsetSeconds: Number.isInteger(value.utcOffsetSeconds) && Math.abs(value.utcOffsetSeconds) <= 50400 ? value.utcOffsetSeconds : null };
}

export function normalizeWeights(weights) {
  return Object.fromEntries(WEATHERS.map(key => [key, clamp(finite(weights?.[key], 0), 0, 100)]));
}

export function weatherPercent(weights) {
  const sum = WEATHERS.reduce((total, key) => total + weights[key], 0);
  return Object.fromEntries(WEATHERS.map(key => [key, sum ? 100 * weights[key] / sum : key === 'clear' ? 100 : 0]));
}

export function normalizePlanetName(value) {
  return typeof value === 'string' ? [...value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 24).join('').trimEnd() : '';
}

export function normalizePlanet(value, now, seed, legacy) {
  const custom = value?.custom;
  const dayLengthMinutes = clamp(finite(custom?.dayLengthMinutes, 24), 2, 1440);
  const validCycle = cycle => Number.isFinite(cycle) && cycle >= 0 && cycle < Number.MAX_SAFE_INTEGER / 4;
  const validAnchor = Number.isFinite(custom?.anchorRealMs) && Math.abs(custom.anchorRealMs) <= 8.64e15 &&
    validCycle(custom.anchorCycle);
  const anchorCycle = validAnchor ? custom.anchorCycle : 0.25;
  return {
    revision: Number.isSafeInteger(value?.revision) && value.revision >= 0 ? value.revision : 0,
    mode: ['manual', 'real', 'custom'].includes(value?.mode) ? value.mode : 'manual',
    preset: PHASES.includes(value?.preset) ? value.preset : legacy === 'evening' ? 'evening' : 'day',
    location: normalizeLocation(value?.location),
    custom: {
      name: normalizePlanetName(custom?.name),
      dayLengthMinutes, dayMinutes: clamp(finite(custom?.dayMinutes, dayLengthMinutes * 15 / 24), 0, dayLengthMinutes),
      weights: normalizeWeights(custom?.weights ?? defaultWeights),
      anchorRealMs: validAnchor ? custom.anchorRealMs : now, anchorCycle,
      cycleFloor: validCycle(custom?.cycleFloor) ? Math.max(custom.cycleFloor, anchorCycle) : anchorCycle,
      seed: Number.isInteger(custom?.seed) ? custom.seed >>> 0 : seed >>> 0,
    },
  };
}

export function cycleAt(custom, now, floor = custom.cycleFloor) {
  return Math.max(floor, custom.anchorCycle + Math.max(0, now - custom.anchorRealMs) / (custom.dayLengthMinutes * 60_000));
}

function hash(seed, day, slot) {
  let h = seed ^ Math.imul(day, 0x9e3779b1) ^ Math.imul(Math.floor(day / 4294967296), 0x85ebca77) ^ Math.imul(slot + 1, 0xc2b2ae3d);
  h = Math.imul(h ^ h >>> 16, 0x7feb352d);
  h = Math.imul(h ^ h >>> 15, 0x846ca68b);
  return (h ^ h >>> 16) >>> 0;
}

export function sampleWeather(weights, seed, day, slot) {
  const total = WEATHERS.reduce((sum, key) => sum + weights[key], 0);
  let target = hash(seed, day, slot) / 4294967296 * total;
  for (const key of WEATHERS) {
    target -= weights[key];
    if (target < 0) return key;
  }
  return 'clear';
}

const phaseAt = { dawn: 6 * 60, day: 12 * 60, evening: 18 * 60 + 30, night: 22 * 60 };

export function customSunWindow(custom) {
  const ratio = custom.dayMinutes / custom.dayLengthMinutes;
  if (ratio === 0 || ratio === 1) return { riseMinute: null, setMinute: null, polar: ratio ? 'day' : 'night' };
  return { riseMinute: (0.5 - ratio / 2) * 1440, setMinute: (0.5 + ratio / 2) * 1440, polar: null };
}

export function cycleForCustomPhase(custom, currentCycle, targetPhase) {
  if (!PHASES.includes(targetPhase)) return currentCycle;
  const { riseMinute, setMinute, polar } = customSunWindow(custom);
  const minute = polar ? phaseAt[targetPhase] : { dawn: riseMinute, day: 720, evening: setMinute, night: 0 }[targetPhase];
  const candidate = Math.floor(currentCycle) + minute / 1440;
  return candidate < currentCycle ? candidate + 1 : candidate;
}

function fixedLight(phase) {
  return { phase, from: phase, to: phase, blend: 0 };
}

export function solarLight(minute, rise, set, period = 1440, maxWidth = 65) {
  const daylight = mod(set - rise, period);
  const width = Math.min(maxWidth, daylight / 2, (period - daylight) / 2);
  if (width <= 0) return fixedLight('day');
  const fromRise = mod(minute - rise + width, period) - width;
  const fromSet = mod(minute - set + width, period) - width;
  function transition(distance, before, mid, after) {
    const ratio = Math.abs(distance) / width;
    const ease = ratio * ratio * (3 - 2 * ratio);
    return { phase: ratio > .75 ? (distance < 0 ? before : after) : mid, from: mid,
      to: distance < 0 ? before : after, blend: ease };
  }
  if (fromRise < width) return transition(fromRise, 'night', 'dawn', 'day');
  if (fromSet < width) return transition(fromSet, 'day', 'evening', 'night');
  return fixedLight(fromRise < daylight ? 'day' : 'night');
}

export function customEnvironment(custom, cycle) {
  const dayIndex = Math.floor(cycle);
  const phase = cycle - dayIndex;
  const slotIndex = Math.floor(phase * 3);
  const { riseMinute, setMinute, polar } = customSunWindow(custom);
  const light = polar ? fixedLight(polar) : solarLight(phase, riseMinute / 1440, setMinute / 1440, 1, .075);
  return { ...light, weather: sampleWeather(custom.weights, custom.seed, dayIndex, slotIndex),
    minute: phase * 1440, dayIndex, slotIndex, source: 'custom' };
}

export function localCalendar(now, timezone, offsetSeconds, formatter) {
  if (timezone) {
    try {
      const format = formatter || new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
      const parts = Object.fromEntries(format.formatToParts(now).map(part => [part.type, part.value]));
      return { date: [parts.year, parts.month, parts.day].join('-'),
        minute: Number(parts.hour) * 60 + Number(parts.minute) + Number(parts.second) / 60 };
    } catch {}
  }
  const date = new Date(now + (offsetSeconds ?? 0) * 1000);
  const utc = Number.isFinite(offsetSeconds);
  const fields = utc
    ? [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
    : [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()];
  return { date: fields.slice(0, 3).map(value => String(value).padStart(2, '0')).join('-'),
    minute: fields[3] * 60 + fields[4] + fields[5] / 60 };
}

function polarPhase(date, latitude, isDay) {
  if (!Number.isFinite(latitude) || Math.abs(latitude) < 66 || typeof isDay !== 'boolean') return null;
  const ordinal = (Date.parse(date + 'T00:00Z') - Date.parse(date.slice(0, 4) + '-01-01T00:00Z')) / 86_400_000;
  const declination = 23.44 * Math.sin(2 * Math.PI * (ordinal - 79) / 365.2422) * Math.sign(latitude);
  // Require margin from the polar-circle boundary before interpreting absent events as polar day/night.
  const margin = 90 - Math.abs(latitude) + 2;
  if (isDay && declination > margin) return 'day';
  if (!isDay && declination < -margin) return 'night';
  return null;
}

export function weatherSnapshotAge(snapshot, now) {
  const age = now - snapshot?.fetchedAt;
  return snapshot?.source === 'open-meteo' && Number.isFinite(age) && age >= 0 && age <= WEATHER_MAX_AGE &&
    Number.isFinite(snapshot.observedAt) && snapshot.observedAt <= now ? age : Infinity;
}

export function realEnvironment(now, location, snapshot, formatter) {
  const age = weatherSnapshotAge(snapshot, now);
  const usable = Number.isFinite(age);
  const validWeather = usable && WEATHERS.slice(0, 5).includes(snapshot.weather);
  const zone = usable ? snapshot.timezone || location?.timezone : location?.timezone;
  const offset = usable ? snapshot.utcOffsetSeconds ?? location?.utcOffsetSeconds : location?.utcOffsetSeconds;
  const calendar = localCalendar(now, zone, offset, formatter);
  const day = usable && snapshot.daily?.find(row => row.date === calendar.date);
  const rise = day?.sunriseMinuteOfDay, set = day?.sunsetMinuteOfDay;
  const valid = value => Number.isFinite(value) && value >= 0 && value < 1440;
  let light = solarLight(calendar.minute, 360, 1110);
  if (valid(rise) && valid(set) && rise !== set) light = solarLight(calendar.minute, rise, set);
  else if (day) {
    const atFetch = localCalendar(snapshot.fetchedAt, zone, offset, formatter);
    const sameDate = atFetch.date === calendar.date;
    const polar = rise === null && set === null && sameDate && polarPhase(calendar.date, location?.lat, snapshot.isDay);
    if (polar) light = fixedLight(polar);
    else if (sameDate && age <= WEATHER_TTL && typeof snapshot.isDay === 'boolean') {
      light = fixedLight(snapshot.isDay ? 'day' : 'night');
    }
  }
  return { ...calendar, ...light, weather: validWeather ? snapshot.weather : 'clear',
    source: validWeather ? (snapshot.degraded || age >= WEATHER_TTL ? 'stale' : 'open-meteo') : zone || Number.isFinite(offset) ? 'city' : 'local' };
}

export function manualEnvironment(preset, weather = 'clear') {
  return { ...fixedLight(preset), minute: phaseAt[preset], weather, source: 'manual' };
}

export function legacyProjection(phase) {
  return phase === 'evening' || phase === 'night' ? 'evening' : 'day';
}
