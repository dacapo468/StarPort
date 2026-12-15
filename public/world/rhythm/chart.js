export const OFFICIAL_CHART_ID = 'sunlit-starport-home';
export const OFFICIAL_CHART_IDS = Object.freeze({ 4: OFFICIAL_CHART_ID, 6: 'sunlit-starport-home-6k' });
export const RHYTHM_TRACK_ID = 'track_sunlit_starport_home';
export const MAX_CHART_BYTES = 96 * 1024;
export const RHYTHM_MUSIC_URL = '/api/music/stream?id=' + RHYTHM_TRACK_ID + '&builtin=1';
const officialCharts = new WeakSet();
const chartSources = new WeakMap();
export const rhythmChartSource = chart => chartSources.get(chart);
export const MIN_BOND_PLAY_MS = 30_000;
export const MIN_BOND_NOTES = 12;

export function rhythmChartBondReason(chart) {
  if (chart.durationMs < MIN_BOND_PLAY_MS) return '谱面时长不足 30 秒';
  if (chart.notes.length < MIN_BOND_NOTES) return '谱面音符不足 12 个';
  return '';
}
const topFields = ['schemaVersion', 'id', 'title', 'trackId', 'startSec', 'durationMs', 'bpm', 'beatOffsetMs',
  'tailFadeMs', 'notes', 'sections', 'laneCount'];

function invalid() { throw new Error('谱面格式无效'); }
function fields(value, allowed) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !allowed.includes(key))) invalid();
}
function inRange(value, min, max) { return Number.isFinite(value) && value >= min && value <= max; }
function isInt(value, min, max) { return Number.isInteger(value) && inRange(value, min, max); }

export function parseRhythmChart(text) {
  if (typeof text !== 'string' || text.length > MAX_CHART_BYTES ||
      new TextEncoder().encode(text).length > MAX_CHART_BYTES) throw new Error('谱面文件过大');
  let raw;
  try { raw = JSON.parse(text); } catch { invalid(); }
  fields(raw, topFields);
  if (raw.schemaVersion !== 1 || typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(raw.id) ||
      typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 64 ||
      /[\p{Cc}\p{Cf}]|:\/\/|^\s*\/\/|(?:javascript|data|https?):/iu.test(raw.title) ||
      raw.trackId !== RHYTHM_TRACK_ID || !inRange(raw.startSec, 0, 140) ||
      !isInt(raw.durationMs, 3000, 120_000) || !inRange(raw.bpm, 50, 220) ||
      !isInt(raw.beatOffsetMs, 0, Math.floor(60_000 / raw.bpm)) ||
      !isInt(raw.tailFadeMs, 200, 5000) || raw.tailFadeMs > raw.durationMs / 2 ||
      !Array.isArray(raw.notes) || raw.notes.length < 1 || raw.notes.length > 1800 ||
      !Array.isArray(raw.sections) || raw.sections.length < 1 || raw.sections.length > 32) invalid();

  const { laneCount = 4 } = raw;
  if (laneCount !== 4 && laneCount !== 6) invalid();
  const laneEnds = Array(laneCount).fill(-Infinity);
  let latestNote = -1;
  const notes = raw.notes.map(note => {
    fields(note, ['lane', 'timeMs', 'holdMs']);
    const { lane, timeMs, holdMs = 0 } = note;
    if (!isInt(lane, 0, laneCount - 1) || !isInt(timeMs, 500, raw.durationMs - 230) ||
        !isInt(holdMs, 0, 8000) || (holdMs !== 0 && holdMs < 180) ||
        timeMs < latestNote || timeMs - laneEnds[lane] < 180 ||
        timeMs + holdMs > raw.durationMs - 230) invalid();
    laneEnds[lane] = timeMs + holdMs;
    latestNote = timeMs;
    return Object.freeze({ lane, timeMs, holdMs });
  });
  let latestSection = -1;
  const sections = raw.sections.map(section => {
    fields(section, ['timeMs', 'mood']);
    const { timeMs, mood } = section;
    if (!isInt(timeMs, 0, raw.durationMs - 1) ||
        timeMs <= latestSection || !['calm', 'lift', 'climax'].includes(mood)) invalid();
    latestSection = timeMs;
    return Object.freeze({ timeMs, mood });
  });
  if (sections[0].timeMs !== 0) invalid();
  const chart = Object.freeze({ ...raw, laneCount, title: raw.title.trim(), notes: Object.freeze(notes), sections: Object.freeze(sections) });
  chartSources.set(chart, text);
  return chart;
}

export async function loadOfficialChart(signal, laneCount = 4) {
  const id = OFFICIAL_CHART_IDS[laneCount];
  if (laneCount !== 4 && laneCount !== 6) invalid();
  const response = await fetch(new URL('./' + id + '.json', import.meta.url), { signal });
  if (!response.ok) throw new Error('原声谱面暂不可用');
  const chart = parseRhythmChart(await response.text());
  if (chart.id !== id || chart.laneCount !== laneCount) throw new Error('原声谱面标识不匹配');
  officialCharts.add(chart);
  return chart;
}
export const isOfficialRhythmChart = chart => officialCharts.has(chart);
