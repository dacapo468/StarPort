export const WINDOW_MS = 165;
export const HOLD_REGRIP_MS = 320;
const HOLD_RELEASE_MS = 100;
export const timingGrade = ms => Math.abs(ms) <= 55 ? 'perfect' :
  Math.abs(ms) <= 115 ? 'great' : Math.abs(ms) <= WINDOW_MS ? 'good' : 'miss';

export function createRhythmJudge(chart, onJudge = () => {}) {
  const { notes, laneCount = 4 } = chart;
  const laneNotes = Array.from({ length: laneCount }, () => []);
  const cursors = new Uint16Array(laneCount);
  const results = new Uint8Array(notes.length);
  const active = new Int32Array(laneCount).fill(-1);
  const recovering = new Float64Array(laneCount).fill(-1);
  const grades = Array(laneCount);
  const down = Array.from({ length: laneCount }, () => new Set());
  const sources = new Map();
  const stats = { perfect: 0, great: 0, good: 0, miss: 0, combo: 0, bestCombo: 0, notesHit: 0 };
  notes.forEach((note, index) => laneNotes[note.lane].push(index));
  let paused = false;

  function settle(index, grade, time) {
    if (results[index] === 2) return;
    results[index] = 2;
    const { lane } = notes[index];
    if (active[lane] === index) {
      active[lane] = -1;
      recovering[lane] = -1;
    }
    stats[grade]++;
    if (grade === 'miss') stats.combo = 0;
    else {
      stats.notesHit++;
      stats.bestCombo = Math.max(stats.bestCombo, ++stats.combo);
    }
    onJudge(grade, lane, time, stats);
  }
  function advance(time) {
    if (paused) return;
    for (let lane = 0; lane < laneCount; lane++) {
      const index = active[lane];
      if (index !== -1) {
        const end = notes[index].timeMs + notes[index].holdMs;
        if (recovering[lane] !== -1 && time > recovering[lane] && recovering[lane] < end) settle(index, 'miss', time);
        else if (time >= end) settle(index, grades[lane], time);
      }
      const list = laneNotes[lane];
      let cursor = cursors[lane];
      while (cursor < list.length && time - notes[list[cursor]].timeMs > WINDOW_MS) {
        settle(list[cursor++], 'miss', time);
      }
      cursors[lane] = cursor;
    }
  }
  function press(lane, source, time) {
    if (paused || !down[lane] || sources.has(source)) return;
    advance(time);
    const held = down[lane].size !== 0;
    sources.set(source, lane);
    down[lane].add(source);
    if (held) return;
    if (active[lane] !== -1) {
      recovering[lane] = -1;
      return;
    }
    const index = laneNotes[lane][cursors[lane]];
    if (index === undefined) return 'empty';
    const note = notes[index];
    const grade = timingGrade(time - note.timeMs);
    if (grade === 'miss') return 'empty';
    cursors[lane]++;
    if (note.holdMs) {
      active[lane] = index;
      grades[lane] = grade;
      results[index] = 1;
    } else settle(index, grade, time);
    return grade;
  }
  function release(source, time) {
    const lane = sources.get(source);
    if (lane === undefined) return;
    advance(time);
    sources.delete(source);
    down[lane].delete(source);
    const index = active[lane];
    if (!paused && index !== -1 && down[lane].size === 0) {
      const end = notes[index].timeMs + notes[index].holdMs;
      settle(index, time >= end - HOLD_RELEASE_MS ? grades[lane] : 'miss', time);
    }
  }
  function pause(time) {
    if (paused) return;
    advance(time);
    paused = true;
    sources.clear();
    for (const lane of down) lane.clear();
  }
  function resume(time) {
    if (!paused) return;
    for (let lane = 0; lane < laneCount; lane++) {
      if (active[lane] !== -1) recovering[lane] = time + HOLD_REGRIP_MS;
    }
    paused = false;
  }
  return { advance, press, release, pause, resume, stats, results,
    isHeld: lane => down[lane].size > 0, hasHold: () => active.some(index => index !== -1) };
}
