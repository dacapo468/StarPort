const defaults = {
  4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  6: ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
};
const arrows = ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'];
const symbols = { ArrowLeft: '←', ArrowDown: '↓', ArrowUp: '↑', ArrowRight: '→',
  Space: 'Space', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\' };
export const SPLIT_WIDTHS = Object.freeze({ small: 12, medium: 22, large: 34 });
const MAX_GAP_PERCENT = 12;
export const rhythmSettingsKey = laneCount => 'starport-rhythm-settings-' + laneCount + 'k';

export const isRhythmKey = code => typeof code === 'string' &&
  (Object.hasOwn(symbols, code) || /^(?:Key[A-Z]|(?:Digit|Numpad)[0-9])$/.test(code));
export const rhythmKeyLabel = code => symbols[code] ?? code.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num ');

export function defaultRhythmSettings(laneCount) {
  return { keys: [...defaults[laneCount]], split: { enabled: laneCount === 6, after: laneCount / 2, width: 'medium' }, hitSound: true };
}

export function validateRhythmSettings(laneCount, raw) {
  const settings = defaultRhythmSettings(laneCount);
  if (Array.isArray(raw?.keys) && raw.keys.length === laneCount &&
      raw.keys.every(isRhythmKey) && new Set(raw.keys).size === laneCount) settings.keys = [...raw.keys];
  const split = raw?.split;
  if (typeof split?.enabled === 'boolean') settings.split.enabled = split.enabled;
  if (Number.isInteger(split?.after) && split.after > 0 && split.after < laneCount) settings.split.after = split.after;
  if (Object.hasOwn(SPLIT_WIDTHS, split?.width)) settings.split.width = split.width;
  if (typeof raw?.hitSound === 'boolean') settings.hitSound = raw.hitSound;
  return settings;
}

export function loadRhythmSettings(laneCount, storage) {
  try {
    return validateRhythmSettings(laneCount, JSON.parse((storage ?? globalThis.localStorage)?.getItem(rhythmSettingsKey(laneCount))));
  } catch { return defaultRhythmSettings(laneCount); }
}

export function saveRhythmSettings(laneCount, raw, storage) {
  const settings = validateRhythmSettings(laneCount, raw);
  try { (storage ?? globalThis.localStorage)?.setItem(rhythmSettingsKey(laneCount), JSON.stringify(settings)); } catch {}
  return settings;
}

export function rebindRhythmKey(keys, lane, code) {
  if (!isRhythmKey(code) || !Number.isInteger(lane) || lane < 0 || lane >= keys.length) return keys;
  const next = [...keys];
  const oldLane = keys.indexOf(code);
  if (oldLane >= 0) next[oldLane] = keys[lane];
  next[lane] = code;
  return next;
}

export function rhythmInputLanes(keys) {
  const mappings = keys.length === 4 && keys.every((key, lane) => key === defaults[4][lane]) ? arrows : [];
  return new Map([...mappings.map((key, lane) => [key, lane]), ...keys.map((key, lane) => [key, lane])]);
}

export function rhythmLaneColumns(laneCount, split) {
  const lanes = count => `repeat(${count}, minmax(0, 1fr))`;
  return split.enabled
    ? `${lanes(split.after)} min(${MAX_GAP_PERCENT}%, ${SPLIT_WIDTHS[split.width]}px) ${lanes(laneCount - split.after)}`
    : lanes(laneCount);
}

export const rhythmLaneColumn = (lane, split) => lane + 1 + Number(split.enabled && lane >= split.after);

export function rhythmLaneLayout(width, laneCount, split) {
  const gap = split.enabled ? Math.min(width * MAX_GAP_PERCENT / 100, SPLIT_WIDTHS[split.width]) : 0;
  const cell = (width - gap) / laneCount;
  const splitX = split.after * cell;
  return {
    cell, gap, splitX,
    left: lane => lane * cell + (lane >= split.after ? gap : 0),
    laneAt(x) {
      if (width <= 0 || x < 0 || x >= width || (x >= splitX && x < splitX + gap)) return -1;
      return Math.min(laneCount - 1, Math.floor((x < splitX ? x : x - gap) / cell));
    },
  };
}
