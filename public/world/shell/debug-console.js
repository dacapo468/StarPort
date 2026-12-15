import { effectNames, voiceActions, voiceIdentities } from '../engine/sound.js';
import { DEBUG_ACTIONS, clearActionCooldowns, playDebugAction, setDebugMood, stepDebugAction,
  stopDebugAction } from '../scenes/debug-actions.js';

const personalities = Object.entries({
  '': '默认性格', gentle: '温柔', clingy: '软萌粘人', tsundere: '傲娇',
  energetic: '元气', cool: '高冷沉稳', chill: '随性',
});
const moods = { idle: '空闲', pensive: '有心事', busy: '在忙' };
const inputSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export function createDebugSequence(now = () => performance.now()) {
  let buffer = '';
  let last = -Infinity;
  const reset = () => { buffer = ''; last = -Infinity; };
  return {
    reset,
    push(event, { settingsOpen = false, capturing = false } = {}) {
      if (!settingsOpen) { reset(); return false; }
      if (capturing || event.target?.closest?.(inputSelector) || event.isComposing || event.keyCode === 229) {
        reset();
        return false;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return false;
      if (buffer && now() - last > 2500) reset();
      if (!/^[a-z]$/i.test(event.key)) {
        if (event.key !== 'Shift') reset();
        return false;
      }
      last = now();
      buffer = (buffer + event.key.toLowerCase()).slice(-5);
      if (buffer !== 'debug') return false;
      reset();
      return true;
    },
  };
}

export function mountActionDebug({ panel, menu, scene, tr, toast, closeSettings, focusViewport, capturing, available, auditionEffect, auditionVoice, stopAudition }) {
  if (!panel || !menu) return { sync() {}, suspend() {}, handleKey() { return false; } };
  const sequence = createDebugSequence();
  const nodes = [];
  const element = (tag, parent, label) => {
    const node = panel.ownerDocument.createElement(tag);
    if (label) nodes.push([node, label]);
    parent.append(node);
    return node;
  };
  const button = (parent, label, action) => {
    const node = element('button', parent, label);
    node.type = 'button';
    node.onclick = action;
    return node;
  };
  const select = (parent, label, options) => {
    const row = element('label', parent);
    element('span', row, label);
    const node = element('select', row);
    for (const [value, title] of options) {
      const option = element('option', node, title);
      option.value = value;
    }
    return node;
  };
  const checkbox = (parent, label, checked) => {
    const row = element('label', parent);
    row.className = 'world-action-debug-check';
    const input = element('input', row);
    input.type = 'checkbox';
    input.checked = checked;
    element('span', row, label);
    return input;
  };
  const title = element('header', panel);
  const collapse = element('details', panel);
  collapse.open = true;
  const summary = element('summary', collapse, '动作调试台');
  const body = element('div', collapse);
  body.className = 'world-action-debug-body';
  const rows = element('div', body);
  rows.className = 'world-action-debug-controls';
  const companion = select(rows, '伙伴', []);
  const status = element('output', rows);
  status.setAttribute('aria-live', 'polite');
  const personality = select(rows, '临时性格', personalities);
  const cooldowns = element('div', body);
  cooldowns.className = 'world-action-debug-row';
  const zero = checkbox(cooldowns, '零冷却模式', false);
  const dry = checkbox(body, '试演不写入正式存档', true);
  const action = select(body, '动作', DEBUG_ACTIONS);
  const actions = element('div', body);
  actions.className = 'world-action-debug-row';
  const audition = element('details', body);
  element('summary', audition, '音效试听');
  const soundRows = element('div', audition);
  soundRows.className = 'world-action-debug-controls';
  const options = values => values.map(value => [value, value]);
  const effectName = select(soundRows, '音效', options(effectNames));
  const identity = select(soundRows, '伙伴', options(voiceIdentities));
  const voiceAction = select(soundRows, '动作', options(voiceActions));
  const level = select(soundRows, '亲密度', options([1, 2, 3, 4, 5]));
  const soundButtons = element('div', audition);
  soundButtons.className = 'world-action-debug-row';
  const owner = {};
  const taps = new Set();
  function clearTaps() {
    for (const timer of taps) clearTimeout(timer);
    taps.clear();
  }
  function playTaps(count) {
    if (!available()) return;
    clearTaps();
    const name = effectName.value;
    auditionEffect?.(name, owner);
    for (let i = 1; i < count; i++) {
      const timer = setTimeout(() => {
        taps.delete(timer);
        if (!panel.hidden && available()) auditionEffect?.(name, owner);
      }, i * 180);
      taps.add(timer);
    }
  }
  button(soundButtons, '试听', () => playTaps(1));
  button(soundButtons, '连点 ×4', () => playTaps(4));
  button(soundButtons, '试听拟声', () => {
    if (available()) auditionVoice?.(identity.value, voiceAction.value, Number(level.value), owner);
  });
  const actors = () => (scene.companions ?? []).filter(actor => actor.resident?.companionId && !actor.resident.welcome);
  const selected = () => actors().find(actor => actor.resident.companionId === companion.value);
  function close(restoreFocus = true) {
    sequence.reset();
    clearTaps();
    stopAudition?.(owner);
    stopDebugAction(scene);
    panel.hidden = true;
    scene.debugDryRun = false;
    if (restoreFocus) focusViewport();
  }
  const closeButton = button(title, '', () => close());
  closeButton.textContent = '×';
  closeButton.className = 'world-action-debug-close';
  const idle = button(rows, '设为空闲', () => { setDebugMood(scene, selected(), 'idle'); sync(); });
  const pensive = button(rows, '设为有心事', () => { setDebugMood(scene, selected(), 'pensive'); sync(); });
  const clear = button(cooldowns, '一键清冷却', () => {
    const actor = selected();
    if (actor) { clearActionCooldowns(scene, actor); toast(tr('已清除动作冷却')); }
  });
  const play = button(actions, '播放', () => {
    if (!available()) return;
    const failure = playDebugAction(scene, selected(), action.value, dry.checked);
    if (failure) toast(tr(failure));
    sync();
  });
  button(actions, '停止当前动作', () => stopDebugAction(scene));
  dry.onchange = () => { scene.debugDryRun = dry.checked; };
  companion.onchange = sync;
  personality.onchange = () => {
    const actor = selected();
    if (actor && personality.value) actor.debugPersonality = personality.value;
    else if (actor) delete actor.debugPersonality;
  };
  let lastActorList = [];
  let refreshAt = 0;
  function sync() {
    if (panel.hidden) return;
    const rows = actors();
    if (rows.length !== lastActorList.length || rows.some((actor, index) => actor !== lastActorList[index])) {
      const id = companion.value;
      companion.replaceChildren();
      for (const { resident } of rows) {
        const option = element('option', companion);
        option.value = resident.companionId;
        option.textContent = resident.name || resident.companionId;
      }
      if (rows.some(actor => actor.resident.companionId === id)) companion.value = id;
      lastActorList = rows;
    }
    const actor = selected();
    const mood = actor && scene.companionMood(actor);
    status.textContent = mood ? tr(moods[mood] ?? moods.idle) : tr('小星球暂无伙伴');
    idle.disabled = pensive.disabled = !actor || mood === 'busy';
    personality.disabled = clear.disabled = !actor;
    play.disabled = !actor || mood === 'busy' || scene.playerBusy;
    personality.value = actor?.debugPersonality ?? '';
    for (const [node, label] of nodes) node.textContent = tr(label);
    closeButton.setAttribute('aria-label', tr('关闭动作调试台'));
    panel.setAttribute('aria-label', tr('动作调试台'));
  }
  new MutationObserver(() => { if (menu.hidden) sequence.reset(); })
    .observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  let roomId;
  scene.debugTick = () => {
    if (panel.hidden) return;
    if (roomId !== undefined && roomId !== scene.state.roomId) { close(); return; }
    stepDebugAction(scene);
    const actor = selected();
    if (zero.checked && actor) clearActionCooldowns(scene, actor);
    if (performance.now() >= refreshAt) { refreshAt = performance.now() + 350; sync(); }
  };
  panel.addEventListener('pointerdown', event => event.stopPropagation());
  panel.addEventListener('wheel', event => event.stopPropagation());
  return {
    sync,
    suspend() { if (!panel.hidden) close(false); },
    handleKey(event) {
      const fromPanel = !panel.hidden && panel.contains(event.target);
      if (fromPanel && menu.hidden) {
        if (event.key === 'Escape') { event.preventDefault(); close(); }
        return true;
      }
      if (!sequence.push(event, { settingsOpen: !menu.hidden, capturing: capturing() })) return false;
      event.preventDefault();
      if (!panel.hidden) close();
      else {
        closeSettings();
        if (!available()) return true;
        roomId = scene.state.roomId;
        panel.hidden = false;
        scene.debugDryRun = dry.checked;
        sync();
        summary.focus();
        toast(tr('已开启隐藏动作调试台'));
      }
      return true;
    },
  };
}
