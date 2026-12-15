import { modalText as t, modalElement, localizeModal, partnerPortrait, setupWorldModal } from './world-modal.js';
import { isOfficialRhythmChart, loadOfficialChart, MAX_CHART_BYTES, parseRhythmChart, rhythmChartBondReason } from '../rhythm/chart.js';
import { defaultRhythmSettings, isRhythmKey, loadRhythmSettings, rebindRhythmKey, rhythmKeyLabel,
  rhythmLaneColumn, rhythmLaneColumns, saveRhythmSettings } from '../rhythm/preferences.js';

const game = 'minigame';

export function rhythmBondStatus(chart, partner) {
  const local = chart && !isOfficialRhythmChart(chart);
  const reason = local && rhythmChartBondReason(chart);
  if (reason) return { eligible: false, note: reason + ' · 本局不计羁绊' };
  if (partner && !partner.countsForBond) return { eligible: false, note: '迎宾体验 · 本局不计羁绊' };
  return { eligible: true, note: local ? '导入谱面 · 达到参与要求可计羁绊' : '内置曲目 · 达到参与要求可计羁绊' };
}

export function rhythmChartSummary(chart) {
  if (!chart) return t('内置原声 · 100 BPM · 1:09 · 124 音符') + ' · 4K';
  const seconds = Math.ceil(chart.durationMs / 1000);
  const label = isOfficialRhythmChart(chart) ? '内置原声 · {bpm} BPM · {duration} · {count} 音符' :
    '导入谱面 · {bpm} BPM · {duration} · {count} 音符';
  return t(label, {
    bpm: chart.bpm, duration: Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'),
    count: chart.notes.length,
  }) + ' · ' + (chart.laneCount ?? 4) + 'K';
}

function createRhythmOptions(mount, selectMode) {
  const node = modalElement;
  const root = node('div', null, 'rhythm-options');
  const modes = node('div', null, 'rhythm-mode-select');
  modes.setAttribute('role', 'group');
  const preview = node('div', null, 'rhythm-key-preview');
  preview.setAttribute('role', 'group');
  const button = (text, action) => {
    const el = node('button', text);
    el.type = 'button';
    el.onclick = action;
    return el;
  };
  const modeButtons = [4, 6].map(lanes => button(lanes + 'K', () => selectMode(lanes)));
  modes.append(...modeButtons);
  const hint = node('p', null, 'rhythm-key-hint');
  hint.setAttribute('aria-live', 'polite');
  const reset = button(null, () => {
    const { keys } = defaultRhythmSettings(laneCount);
    update({ keys });
  });
  const split = node('input');
  const hits = node('input');
  split.type = hits.type = 'checkbox';
  const after = node('select'), width = node('select');
  const label = control => {
    const copy = node('span');
    const wrapper = node('label', null, 'rhythm-option');
    wrapper.append(copy, control);
    return { wrapper, copy };
  };
  const splitLabel = label(split), hitsLabel = label(hits), afterLabel = label(after), widthLabel = label(width);
  const controls = node('div', null, 'rhythm-options-controls');
  controls.append(splitLabel.wrapper, afterLabel.wrapper, widthLabel.wrapper, hitsLabel.wrapper);
  const keyRow = node('div', null, 'rhythm-key-row');
  keyRow.append(hint, reset);
  root.append(modes, preview, keyRow, controls);
  mount.append(root);
  let laneCount, settings, editing = null, rejected = false, keys = [];

  function update(patch) {
    settings = saveRhythmSettings(laneCount, { ...settings, ...patch });
    render();
  }
  function cancelEdit() {
    if (editing === null) return;
    editing = null;
    rejected = false;
    render();
  }
  function render() {
    preview.style.gridTemplateColumns = rhythmLaneColumns(laneCount, settings.split);
    keys.forEach((key, lane) => {
      const label = rhythmKeyLabel(settings.keys[lane]);
      key.style.gridColumn = String(rhythmLaneColumn(lane, settings.split));
      key.style.gridRow = '1';
      key.textContent = label;
      key.setAttribute('aria-label', t('修改第 {lane} 轨按键：{key}', { lane: lane + 1, key: label }));
      key.setAttribute('aria-pressed', String(lane === editing));
    });
    const message = t(editing === null ? '点击轨道改键' : rejected ? '此键不可用，请换一个' : '按下新键，按 Esc 取消');
    if (hint.textContent !== message) hint.textContent = message;
    split.checked = settings.split.enabled;
    hits.checked = settings.hitSound;
    after.disabled = width.disabled = !split.checked;
    after.value = String(settings.split.after);
    width.value = settings.split.width;
  }
  function setLanes(lanes) {
    if (laneCount === lanes) return;
    cancelEdit();
    laneCount = lanes;
    settings = loadRhythmSettings(lanes);
    for (const [index, mode] of modeButtons.entries()) mode.setAttribute('aria-pressed', String(lanes === (index ? 6 : 4)));
    keys = settings.keys.map((_, lane) => {
      const key = button('', () => {
        if (editing === lane) return cancelEdit();
        editing = lane;
        rejected = false;
        render();
      });
      key.onblur = () => { if (editing === lane) cancelEdit(); };
      key.onkeydown = event => {
        if (editing !== lane) return;
        if (event.code === 'Tab') return cancelEdit();
        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (event.code === 'Escape') return cancelEdit();
        if (!isRhythmKey(event.code)) {
          rejected = true;
          render();
          return;
        }
        editing = null;
        rejected = false;
        update({ keys: rebindRhythmKey(settings.keys, lane, event.code) });
      };
      return key;
    });
    preview.replaceChildren(...keys);
    after.replaceChildren(...Array.from({ length: lanes - 1 }, (_, i) => {
      const position = i + 1;
      const option = node('option', position + ' | ' + (lanes - position));
      option.value = String(position);
      return option;
    }));
    render();
  }
  split.onchange = () => update({ split: { ...settings.split, enabled: split.checked } });
  after.onchange = () => update({ split: { ...settings.split, after: Number(after.value) } });
  width.onchange = () => update({ split: { ...settings.split, width: width.value } });
  hits.onchange = () => update({ hitSound: hits.checked });
  function localize() {
    modes.setAttribute('aria-label', t('键数'));
    preview.setAttribute('aria-label', t('轨道与键位预览'));
    reset.textContent = t('恢复默认键位');
    splitLabel.copy.textContent = t('谱面分缝');
    afterLabel.copy.textContent = t('位置');
    widthLabel.copy.textContent = t('缝宽');
    hitsLabel.copy.textContent = t('打击音效');
    width.replaceChildren(...[['small', '小'], ['medium', '中'], ['large', '大']].map(([value, text]) => {
      const option = node('option', t(text));
      option.value = value;
      return option;
    }));
    if (laneCount) render();
  }
  localize();
  return { setLanes, cancelEdit, localize };
}

export function createMinigames({ dialog, roster, room, start, changed, fallbackFocus }) {
  const find = selector => dialog.querySelector(selector);
  const tabs = [...dialog.querySelectorAll('[role=tab]')];
  const panels = tabs.map(tab => find('#' + tab.getAttribute('aria-controls')));
  const tablist = find('[role=tablist]');
  const preparation = find('[data-partner-step]');
  const party = find('[data-party]');
  const gameCard = find('[data-game]');
  const back = find('[data-back]');
  const title = find('[data-arcade-title]');
  const file = find('input[type=file]');
  const official = find('[data-official]');
  const play = find('[data-play]');
  const status = find('[data-rhythm] [role=status]');
  const localStatus = find('[data-local-error]');
  let openingRoom, selected, chart, error, rowKey;
  let officialLanes = 4, loadingOfficial;
  let nearby = new Map();
  let tabIndex = 0, version = 0, preparing = false, importing = false;
  const settings = createRhythmOptions(find('[data-rhythm]'), selectOfficial);
  const show = setupWorldModal(dialog, { changed, fallbackFocus, closed: invalidateImport });

  function invalidateImport() {
    ++version;
    loadingOfficial?.abort();
    loadingOfficial = undefined;
    settings.cancelEdit();
    importing = false;
    file.value = '';
  }

  function updateChart(rows) {
    find('[data-chart]').textContent = chart?.title ?? 'Sunlit Starport Home';
    const lanes = chart?.laneCount ?? officialLanes;
    find('[data-chart-meta]').textContent = chart || lanes === 4 ? rhythmChartSummary(chart) :
      t(loadingOfficial ? '正在加载内置谱面' : '内置谱面暂不可用') + ' · 6K';
    settings.setLanes(lanes);
    const { eligible, note } = rhythmBondStatus(chart, rows.find(row => row.id === selected));
    const eligibility = t(note);
    const message = error ? t(error) + ' · ' + eligibility : eligibility;
    if (status.textContent !== message) status.textContent = message;
    status.dataset.eligible = String(eligible);
    status.toggleAttribute('data-error', Boolean(error));
    localStatus.textContent = error && !preparing ? t(error) : '';
    official.hidden = !chart || isOfficialRhythmChart(chart);
    play.disabled = !selected || importing || !!loadingOfficial || (!chart && officialLanes === 6);
  }

  function refresh() {
    if (!dialog.open) return;
    if (openingRoom !== room()) { dialog.close(); return; }
    if (!preparing) return;
    const rows = roster();
    if (!rows.some(row => row.id === selected)) selected = undefined;
    const nextKey = JSON.stringify(rows.map(({ id, name, portrait, level, stageName, countsForBond }) =>
      [id, name, portrait, nearby.has(id), level, stageName, countsForBond]));
    if (nextKey !== rowKey) {
      rowKey = nextKey;
      const focused = document.activeElement?.dataset.partner;
      party.replaceChildren(...rows.map(row => {
        const button = modalElement('button', null, 'world-partner');
        button.type = 'button';
        button.dataset.partner = row.id;
        const copy = modalElement('span', null, 'world-partner-copy');
        copy.append(modalElement('strong', row.name), modalElement('small', 'Lv.' + row.level + ' ' + t(row.stageName)));
        if (!row.countsForBond || nearby.has(row.id)) copy.append(modalElement('small', t(row.countsForBond ? '就在身旁' : '迎宾体验')));
        button.append(partnerPortrait(row), copy);
        button.onclick = () => {
          selected = row.id;
          error = undefined;
          refresh();
        };
        return button;
      }));
      if (focused) {
        const restored = [...party.children].find(button => button.dataset.partner === focused);
        (restored || party.firstElementChild || back).focus({ preventScroll: true });
      }
    }
    for (const button of party.children) button.setAttribute('aria-pressed', String(button.dataset.partner === selected));
    find('[data-party-empty]').hidden = rows.length > 0;
    updateChart(rows);
  }

  function renderView() {
    title.textContent = t(preparing ? '星港节拍 · 音游' : '小游戏游乐厅');
    tablist.hidden = preparing;
    back.hidden = !preparing;
    preparation.hidden = !preparing;
    tabs.forEach((tab, index) => {
      const active = index === tabIndex;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
      panels[index].hidden = preparing || !active;
    });
  }
  function switchTab(index) {
    invalidateImport();
    error = undefined;
    localStatus.textContent = '';
    tabIndex = index;
    renderView();
    tabs[index].focus();
  }
  tabs.forEach((tab, index) => {
    tab.onclick = () => switchTab(index);
    tab.onkeydown = event => {
      const indexes = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 };
      if (!Object.hasOwn(indexes, event.key)) return;
      event.preventDefault();
      switchTab(indexes[event.key]);
    };
  });
  function prepare(imported) {
    preparing = true;
    chart = imported;
    officialLanes = 4;
    error = undefined;
    selected = roster().filter(row => nearby.has(row.id))
      .sort((a, b) => Number(b.countsForBond) - Number(a.countsForBond) || nearby.get(a.id) - nearby.get(b.id))[0]?.id;
    renderView();
    refresh();
    find('.arcade-setup').scrollTop = 0;
    // Keep the first view on the chart at short heights.
    back.focus({ preventScroll: true });
  }
  gameCard.onclick = () => prepare();
  back.onclick = () => {
    invalidateImport();
    preparing = false;
    renderView();
    (tabIndex === 0 ? gameCard : panels[tabIndex].querySelector('[data-import]')).focus();
  };
  for (const button of dialog.querySelectorAll('[data-import]')) button.onclick = () => file.click();
  async function selectOfficial(lanes) {
    invalidateImport();
    chart = error = undefined;
    officialLanes = lanes;
    if (lanes === 4) { refresh(); return; }
    const controller = loadingOfficial = new AbortController();
    const current = () => loadingOfficial === controller && dialog.open && openingRoom === room();
    refresh();
    try {
      const loaded = await loadOfficialChart(controller.signal, lanes);
      if (current()) chart = loaded;
    } catch (failure) {
      if (current()) error = failure.message;
    } finally {
      if (current()) {
        loadingOfficial = undefined;
        refresh();
      }
    }
  }
  official.onclick = () => {
    void selectOfficial(chart?.laneCount ?? 4);
    find('[data-rhythm] [data-import]').focus();
  };
  file.onchange = async () => {
    const picked = file.files[0];
    if (!picked) return;
    invalidateImport();
    const request = version;
    const current = () => request === version && dialog.open && openingRoom === room();
    importing = true;
    refresh();
    try {
      if (picked.size > MAX_CHART_BYTES) throw new Error('谱面文件过大');
      const imported = parseRhythmChart(await picked.text());
      if (!current()) return;
      if (preparing) { chart = imported; error = undefined; }
      else prepare(imported);
    } catch (failure) {
      if (current()) error = failure.message;
    } finally {
      if (current()) {
        importing = false;
        file.value = '';
        if (preparing) refresh();
        else updateChart([]);
      }
    }
  };
  play.onclick = () => {
    const actorId = selected;
    refresh();
    if (!actorId || actorId !== selected || !dialog.open || play.disabled) return;
    if (!start(game, actorId, openingRoom, chart)) {
      error = '客厅状态已变化，请稍后再试';
      refresh();
    }
  };
  return {
    refresh,
    localize() {
      localizeModal(dialog);
      settings.localize();
      rowKey = undefined;
      renderView();
      if (dialog.open) {
        if (preparing) refresh();
        else updateChart([]);
      }
    },
    open(trigger) {
      if (dialog.open) return;
      openingRoom = room();
      // Sample proximity before the modal freezes room interaction.
      nearby = new Map(roster().filter(row => row.near).map(row => [row.id, row.distance]));
      invalidateImport();
      preparing = false;
      chart = error = undefined;
      officialLanes = 4;
      localStatus.textContent = '';
      tabIndex = 0;
      renderView();
      panels[0].scrollTop = 0;
      show(trigger, gameCard);
    },
  };
}
