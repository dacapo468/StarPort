import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import '../public/i18n.js';
import { bondProgress } from '../public/world/shell/bond-journal.js';
import { bondGuideDetails, bondMemories, bondRules, bondTodaySources } from '../public/world/shell/bond-guide.js';
import { rhythmBondStatus, rhythmChartSummary } from '../public/world/shell/minigames.js';
import { modalText } from '../public/world/shell/world-modal.js';
import { companionKeepsakes, keepsakeLabel, resolveBondBubble } from '../public/world/engine/bond-pack.js';
import { parseRhythmChart } from '../public/world/rhythm/chart.js';

const read = path => readFileSync(new URL('../public/world/' + path, import.meta.url), 'utf8');
const html = read('index.html');
const main = read('main.js');
const css = read('shell/world-modals.css');
const between = id => html.match(new RegExp('<dialog id="' + id + '"[^>]*>[\\s\\S]*?</dialog>'))[0];

test('the two native dialogs use the shared backdrop without reducing the room canvas', () => {
  assert.doesNotMatch(html + main + read('shell/stage-3a.css'), /world-edge-panel|edgeReserve|edgePanel/);
  for (const id of ['minigames-panel', 'bond-guide']) {
    assert.match(between(id), /class="world-modal sp-dialog"/);
    assert.match(between(id), /data-close[\s\S]*?stroke="currentColor"/);
  }
  assert.match(css, /dialog\.world-modal\[open\]\s*\{\s*display: flex/);
  assert.match(read('../primitives.css'), /dialog\.sp-dialog::backdrop \{\s*background: var\(--surface-backdrop\)/);
  assert.doesNotMatch(main, /dockReserve|--canvas-reserve/);
});

test('arcade tabs own real views, with a single game and a separate import to preparation', () => {
  const arcade = between('minigames-panel');
  assert.match(arcade, /role="tablist"/);
  for (const id of ['arcade-games', 'arcade-carts', 'arcade-community']) {
    assert.match(arcade, new RegExp('aria-controls="' + id + '"'));
    assert.match(arcade, new RegExp('id="' + id + '"[^>]*role="tabpanel"'));
  }
  assert.deepEqual([...html.matchAll(/data-game="([^"]+)"/g)].map(match => match[1]), ['minigame']);
  assert.equal([...html.matchAll(/id="minigames-btn"/g)].length, 1);
  assert.match(arcade, /type="file" accept="\.json,application\/json"/);
  assert.match(arcade, /data-partner-step[\s\S]*data-rhythm[\s\S]*data-party[\s\S]*data-play class="sp-btn primary-button"/);
  assert.doesNotMatch(main, /registerLoader\('arena'/);
});

test('built-in, imported and welcome charts report eligibility and localized metadata', () => {
  const official = read('rhythm/sunlit-starport-home.json');
  const chart = parseRhythmChart(official);
  assert.equal(chart.notes.length, 124);
  assert.equal(chart.bpm, 100);
  assert.throws(() => parseRhythmChart('{"notes":[]}'));
  try {
    StarportI18n.setLanguage('zh');
    assert.deepEqual(rhythmBondStatus(undefined, { countsForBond: true }),
      { eligible: true, note: '内置曲目 · 达到参与要求可计羁绊' });
    assert.deepEqual(rhythmBondStatus(undefined, { countsForBond: false }),
      { eligible: false, note: '迎宾体验 · 本局不计羁绊' });
    assert.deepEqual(rhythmBondStatus(chart, { countsForBond: true }),
      { eligible: true, note: '导入谱面 · 达到参与要求可计羁绊' });
    assert.deepEqual(rhythmBondStatus({ ...chart, durationMs: 29_999 }, { countsForBond: true }),
      { eligible: false, note: '谱面时长不足 30 秒 · 本局不计羁绊' });
    assert.deepEqual(rhythmBondStatus({ ...chart, notes: chart.notes.slice(0, 11) }, { countsForBond: true }),
      { eligible: false, note: '谱面音符不足 12 个 · 本局不计羁绊' });
    assert.match(rhythmChartSummary(chart), /100 BPM.*1:09.*124 音符/);
    StarportI18n.setLanguage('en');
    assert.match(rhythmChartSummary(), /Built-in soundtrack/);
    assert.match(rhythmChartSummary(chart), /Imported chart.*124 notes/);
  } finally { StarportI18n.setLanguage('en'); }
});

test('fresh room modals follow the active language and respect both stored preferences', () => {
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prefs = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: {
      getItem: key => prefs.get(key) ?? null,
      setItem: (key, value) => prefs.set(key, value),
    },
  });
  try {
    StarportI18n.setLanguage('en');
    prefs.delete('starport-language');
    assert.equal(modalText('小游戏游乐厅'), 'Arcade');
    assert.equal(modalText('已收录 {count} / {total}', { count: 0, total: 14 }), '0 / 14 collected');
    StarportI18n.setLanguage('zh');
    assert.equal(modalText('小游戏游乐厅'), '小游戏游乐厅');
    assert.equal(modalText('已收录 {count} / {total}', { count: 0, total: 14 }), '已收录 0 / 14');
    StarportI18n.setLanguage('en');
    assert.equal(modalText('小游戏游乐厅'), 'Arcade');
    assert.equal(modalText('已收录 {count} / {total}', { count: 2, total: 14 }), '2 / 14 collected');
  } finally {
    if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage);
    else delete globalThis.localStorage;
  }
});

test('English keepsake and greeting templates preserve custom names and dialogue', () => {
  const name = '小艾、Li';
  const opts = { language: 'en', translate: StarportI18n.t };
  const emblem = companionKeepsakes({ name })[0];
  assert.equal(keepsakeLabel(emblem, opts.translate), StarportI18n.t('{name}的星光徽章', { name }));
  assert.equal(keepsakeLabel({ name: '回来啦。' }, opts.translate), '回来啦。');
  const pack = { stages: { 2: { callUser: name } } };
  const greeting = resolveBondBubble(pack, 2, 'greet', opts);
  assert.equal(greeting, 'Welcome back, 小艾、Li!');
  assert.equal(resolveBondBubble({}, 2, 'greet', opts), 'Welcome back, Partner!');
  pack.stages[2].bubbles = { greet: ['回来啦。'] };
  assert.equal(resolveBondBubble(pack, 2, 'greet', opts), '回来啦。');
});

test('the journal has a collapsed growth section and handles legacy and max-level progress', () => {
  const journal = between('bond-guide');
  assert.match(journal, /data-journal-roster[\s\S]*data-journal-profile[\s\S]*<details class="sp-disclosure" data-rules>[^]*data-memories/);
  assert.doesNotMatch(journal + read('shell/bond-journal.js'), /closeup|特写/);
  assert.deepEqual(bondProgress(), { level: 1, name: '初识', points: 0, next: 100, ratio: 0 });
  assert.equal(bondProgress({ level: 2, points: 250 }).ratio, .5);
  assert.equal(bondProgress({ level: 5, points: 2218, nextLevelPoints: null }).ratio, 1);
});

test('journal and legacy details share discovered titles and keep hidden clues private', () => {
  class Element extends EventTarget {
    constructor(name) { super(); this.name = name; this.children = []; this.dataset = {}; }
    setAttribute() {}
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    get text() { return (this.textContent ?? '') + this.children.map(child => child.text ?? child).join(''); }
  }
  globalThis.document = {
    createElement: tag => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
  };
  try {
    const sources = bondTodaySources({ todayBuckets: { cowork: 35, presence: 10, interaction: 18, minigame: 7 } });
    assert.deepEqual(sources.children.map(row => row.children.map(cell => cell.textContent)),
      [['共事', 35], ['陪伴', 10], ['互动', 18], ['小游戏', 7]]);
    assert.match(bondRules().text, /每日共享 70 点上限.*里程碑奖励另计/);
    const empty = bondMemories().children[1];
    assert.ok(empty.children.every(row => row.dataset.found === 'false'));
    assert.match(empty.text, /掌心落下时，发梢也安静了/);
    assert.doesNotMatch(empty.text, /第一次摸头|轻声打趣|红脸转身|窗边双人看风景/);
    const locked = empty.children.map(row => row.children[1].children[2]);
    assert.ok(locked.every(clue => clue.name === 'details' && !clue.open && clue.children[1].hidden));
    const windowClue = locked.find(clue => /站着摸完/.test(clue.children[1].text));
    assert.equal(windowClue.children[0].text, '查看线索');
    assert.match(windowClue.children[1].text, /反摸头/);
    windowClue.open = true;
    windowClue.dispatchEvent(new Event('toggle'));
    assert.equal(windowClue.children[1].hidden, false);
    windowClue.open = false;
    windowClue.dispatchEvent(new Event('toggle'));
    assert.equal(windowClue.children[1].hidden, true);
    assert.ok(locked.every(clue => !/冷却|倒计时|\b\d+\s*(秒|分钟)/.test(clue.text)));
    const bond = { identity: 'deepseek', personality: 'gentle',
      discoveries: ['pat', 'hug', 'nuzzle', 'dodge:gentle', 'dodge:tsundere', 'windowView', 'comfort', 'maxHug', 'claudeTea'] };
    const { details, refresh } = bondGuideDetails(() => bond);
    details.open = true;
    refresh();
    const legacy = details.children[1].children[1].children[1];
    const journal = bondMemories(bond, { collected: (count, total) => count + '/' + total });
    const found = list => list.children.filter(row => row.dataset.found === 'true').map(row => row.children[0].text);
    assert.deepEqual(found(journal.children[1]), ['落于发梢的温度', '停泊']);
    assert.deepEqual(found(legacy), found(journal.children[1]));
    assert.doesNotMatch(journal.text, /意外的小插曲/);
    assert.match(journal.children[0].text, /2\/19/);
    assert.match(journal.text, /最后一个泡泡飘了回来/);
    assert.doesNotMatch(journal.text, /没扔掉的便签|机翼上多了一个小圆圈|她把书往你身边挪了一点/);
  } finally { delete globalThis.document; }
});
