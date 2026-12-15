import { isWorldEnglish, modalText as t } from '../shell/world-modal.js';
import { loadRhythmSettings, rhythmKeyLabel, rhythmLaneColumn, rhythmLaneColumns, rhythmLaneLayout } from './preferences.js';

const GRADES = { perfect: 'Perfect', great: 'Great', good: 'Good', miss: 'Miss' };
const TRAVEL_MS = 1770;
const drawOrigin = 0.86;

const node = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
};
const button = (label, className, handler, options) => {
  const element = node('button', className, label);
  element.type = 'button';
  element.addEventListener('click', handler, options);
  return element;
};

export function createRhythmView({ mount, signal, chart, companion, official,
  settings = loadRhythmSettings(chart.laneCount ?? 4), onContinue, onReturn, onRestart, onSettle, press, release }) {
  const options = { signal };
  const laneCount = chart.laneCount ?? 4;
  const root = node('section', 'rhythm-layout');
  root.setAttribute('aria-label', t('留声音响 · 节拍'));
  const board = node('section', 'rhythm-board');
  const header = node('header', 'rhythm-header');
  const heading = node('div', 'rhythm-heading');
  const bondNotice = node('small', '', t(official ? '星港原声' : '导入谱面'));
  bondNotice.setAttribute('role', 'status');
  heading.append(node('h1', '', chart.title), node('small', 'rhythm-mode', laneCount + 'K'), bondNotice);
  const progress = node('progress', 'rhythm-progress');
  progress.max = chart.durationMs;
  progress.value = 0;
  progress.setAttribute('aria-label', t('本局进度'));
  const combo = node('div', 'rhythm-combo', t('{count} 连击', { count: 0 }));
  header.append(heading, combo, progress);
  const field = node('div', 'rhythm-field');
  const canvas = node('canvas', 'rhythm-highway');
  canvas.setAttribute('aria-hidden', 'true');
  const feedback = node('div', 'rhythm-feedback');
  feedback.setAttribute('aria-hidden', 'true');
  const input = node('div', 'rhythm-lane-inputs');
  input.style.gridTemplateColumns = rhythmLaneColumns(laneCount, settings.split);
  if (settings.split.enabled) {
    const gap = node('span', 'rhythm-lane-gap');
    gap.setAttribute('aria-hidden', 'true');
    gap.style.gridColumn = String(settings.split.after + 1);
    gap.style.gridRow = '1';
    input.append(gap);
  }
  const laneButtons = settings.keys.map((code, lane) => {
    const letter = rhythmKeyLabel(code);
    const key = button(letter, 'rhythm-key', event => {
      if (event.detail === 0) { press(lane, key); release(key); }
    }, options);
    key.style.gridColumn = String(rhythmLaneColumn(lane, settings.split));
    key.style.gridRow = '1';
    key.setAttribute('aria-label', t('第 {lane} 轨：{key}', { lane: lane + 1, key: letter }));
    input.append(key);
    return key;
  });
  // Each lane is a touch target. Capture each pointer
  // independently, including when another finger leaves first.
  const captured = new Set();
  field.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !(event.target === field || event.target === canvas || input.contains(event.target))) return;
    const { left, width } = field.getBoundingClientRect();
    const lane = rhythmLaneLayout(width, laneCount, settings.split).laneAt(event.clientX - left);
    if (lane < 0) return;
    field.setPointerCapture(event.pointerId);
    captured.add(event.pointerId);
    press(lane, event.pointerId);
    event.preventDefault();
  }, options);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    field.addEventListener(name, event => {
      captured.delete(event.pointerId);
      release(event.pointerId);
    }, options);
  }
  function releasePointers() {
    for (const id of captured) if (field.hasPointerCapture(id)) field.releasePointerCapture(id);
    captured.clear();
  }
  field.append(canvas, feedback, input);

  const status = node('section', 'rhythm-status');
  const statusTitle = node('h2');
  const statusDescription = node('p');
  const start = button(t('继续本局'), 'rhythm-primary sp-primary', onContinue, options);
  const settle = button(t('结算本局'), 'rhythm-quiet', onSettle, options);
  settle.hidden = true;
  const back = button(t('返回客厅'), 'rhythm-quiet', onReturn, options);
  const retry = button(t('再来一局'), 'rhythm-quiet', onRestart, options);
  const actions = node('div', 'rhythm-actions sp-window-controls');
  actions.append(start, settle, back, retry);
  const result = node('dl', 'rhythm-results');
  const resultGrades = {};
  for (const [grade, label] of Object.entries(GRADES)) {
    const row = node('div');
    const count = node('dd', '', '0');
    row.append(node('dt', '', label), count);
    resultGrades[grade] = count;
    result.append(row);
  }
  const receipt = node('p', 'rhythm-receipt');
  receipt.setAttribute('role', 'status');
  status.append(statusTitle, statusDescription, result, receipt, actions);
  board.append(header, field, status);

  const stage = node('section', 'rhythm-stage');
  stage.setAttribute('aria-label', t('伙伴舞台'));
  const message = node('p', 'rhythm-companion-line');
  message.setAttribute('role', 'status');
  const figure = node('div', 'rhythm-figure');
  const artwork = companion.standee ? node('div', 'rhythm-standee-art') : figure;
  const sprite = node('img', 'rhythm-idle');
  sprite.alt = '';
  const idleSource = companion.idleSrc || companion.happySrc;
  if (idleSource) sprite.src = idleSource;
  artwork.append(sprite);
  if (companion.happySrc && companion.happySrc !== idleSource) {
    const happy = node('img', 'rhythm-happy');
    happy.alt = '';
    happy.addEventListener('load', () => { stage.dataset.happyReady = 'true'; }, options);
    happy.src = companion.happySrc;
    artwork.append(happy);
  }
  const aura = node('div', 'rhythm-aura');
  aura.setAttribute('aria-hidden', 'true');
  figure.prepend(aura);
  if (artwork !== figure) figure.append(artwork);
  stage.append(message, figure, node('strong', 'rhythm-companion-name', companion.name || (isWorldEnglish() ? 'Companion' : '伙伴')));
  root.append(board, stage);
  mount.append(root);

  const context = canvas.getContext('2d');
  let width = 0, height = 0, dpr = 1;
  let noteColor, lineColor, hotColor, idleColor, gapColor;
  let layout;
  let renderedTime = -1;
  let renderedCombo = -1;
  let visibleNote = 0;
  function readPalette() {
    const style = getComputedStyle(root);
    noteColor = style.getPropertyValue('--rhythm-note').trim();
    hotColor = style.getPropertyValue('--rhythm-highlight').trim();
    lineColor = style.getPropertyValue('--rhythm-line').trim();
    idleColor = style.getPropertyValue('--rhythm-idle-lane').trim();
    gapColor = style.getPropertyValue('--rhythm-gap-fill').trim();
  }
  const theme = new MutationObserver(readPalette);
  theme.observe(document.documentElement, { attributes: true });
  theme.observe(document.body, { attributes: true });
  signal.addEventListener('abort', () => theme.disconnect(), { once: true });
  readPalette();

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    const nextDpr = Math.min(2, devicePixelRatio);
    if (width === bounds.width && height === bounds.height && dpr === nextDpr) return;
    width = bounds.width;
    height = bounds.height;
    dpr = nextDpr;
    layout = rhythmLaneLayout(width, laneCount, settings.split);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    readPalette();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    canvas.width = canvas.height = 0;
  }, { once: true });
  const draw = (time, judge) => {
    if (!width || !height) return;
    const line = Math.round(height * drawOrigin);
    const { cell, gap, splitX, left: columnLeft } = layout;
    const noteWidth = Math.min(cell * .78, 67);
    const rate = line / TRAVEL_MS;
    context.clearRect(0, 0, width, height);
    if (gap) {
      context.fillStyle = gapColor;
      context.fillRect(splitX, 0, gap, height);
    }
    for (let lane = 0; lane < laneCount; lane++) {
      const x = columnLeft(lane);
      context.fillStyle = lineColor;
      if (lane) context.fillRect(x, 0, 1, height);
      const held = judge.isHeld(lane);
      const key = laneButtons[lane];
      if (held) {
        context.fillStyle = idleColor;
        context.fillRect(x + 1, 0, Math.max(0, cell - 1), height);
      }
      if ((key.dataset.held === 'true') !== held) key.dataset.held = held;
    }
    context.fillStyle = hotColor;
    if (gap) {
      context.fillRect(0, line, splitX, 1);
      context.fillRect(splitX + gap, line, width - splitX - gap, 1);
    } else context.fillRect(0, line, width, 1);
    while (visibleNote < chart.notes.length && judge.results[visibleNote] === 2) visibleNote++;
    for (let index = visibleNote; index < chart.notes.length; index++) {
      if (judge.results[index] === 2) continue;
      const note = chart.notes[index];
      const y = line - (note.timeMs - time) * rate;
      if (y < -7) break;
      const left = columnLeft(note.lane) + (cell - noteWidth) / 2;
      const holding = judge.results[index] === 1;
      const head = holding ? line : y;
      if (note.holdMs) {
        const tail = Math.max(0, y - note.holdMs * rate);
        context.fillStyle = idleColor;
        context.fillRect(left + noteWidth * .31, tail, noteWidth * .38, head - tail);
      }
      context.fillStyle = holding ? hotColor : noteColor;
      context.beginPath();
      context.roundRect(left, head - 4.5, noteWidth, 9, 3);
      context.fill();
    }
    if (Math.abs(time - renderedTime) > 80 || time === chart.durationMs) {
      progress.value = time;
      renderedTime = time;
    }
    if (judge.stats.combo !== renderedCombo) {
      renderedCombo = judge.stats.combo;
      combo.textContent = t('{count} 连击', { count: renderedCombo });
    }
  };
  function showStatus(type, title = '', description = '', canStart = false) {
    root.dataset.phase = type;
    status.hidden = type === 'playing';
    const finished = type === 'result';
    settle.hidden = true;
    statusTitle.textContent = title;
    statusDescription.textContent = description;
    start.hidden = !canStart;
    back.hidden = !finished;
    back.className = 'rhythm-primary sp-primary';
    retry.hidden = !finished;
    result.hidden = !finished;
    receipt.hidden = !finished;
  }
  function showResults(stats, completed = true) {
    showStatus('result', t(completed ? '一曲听完' : '中途结算'), t('最高连击 {count}', { count: stats.bestCombo }));
    for (const grade of Object.keys(GRADES)) resultGrades[grade].textContent = stats[grade];
    back.focus({ preventScroll: true });
  }
  return { root, stage, statusTitle, message, start, settle, receipt, bondNotice, showStatus, showResults, releasePointers, resize, draw,
    showGrade(grade) {
      feedback.textContent = GRADES[grade];
      feedback.dataset.grade = grade;
    },
    clearGrade() { feedback.textContent = ''; },
  };
}
