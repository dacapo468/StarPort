import { $, api, channel, isEmbedded, desktopFullscreen } from './api.js';
import { CHAT_STATUS_LABELS, DEFAULT_KEYBINDS, KEYBIND_ACTIONS, KEYBIND_STORAGE_KEY, MOVEMENT_STORAGE_KEY,
  bindKeyAction, formatKeyCodeLabel, serializeKeybinds, mountPlayerSkinCards, normalizeKeybinds } from '../catalog.js';
import { roomFurniture } from '../engine/room-geometry.js';

function isEnglish() {
  const i18n = globalThis.StarportI18n;
  let saved = null;
  try { saved = globalThis.localStorage?.getItem?.('starport-language') ?? null; } catch {}
  if (saved === 'zh') return false;
  if (saved === 'en') return true;
  return i18n?.language === 'en';
}

function t(text, values = {}) {
  const i18n = globalThis.StarportI18n;
  if (isEnglish() && i18n) {
    if (i18n.language === 'en') return i18n.t(text, values);
    return String(i18n.english?.[text] ?? text ?? '')
      .replace(/\{(\w+)\}/g, (token, key) => Object.hasOwn(values, key) ? String(values[key]) : token);
  }
  return String(text ?? '').replace(/\{(\w+)\}/g, (token, key) => Object.hasOwn(values, key) ? String(values[key]) : token);
}

function noticeError(error) {
  const message = error?.message ?? error;
  const i18n = globalThis.StarportI18n;
  if (isEnglish() && i18n?.notice && i18n.language === 'en') return i18n.notice(message);
  return t(message);
}

function renderMuteButton(button, muted) {
  button.setAttribute('aria-pressed', String(muted));
  button.setAttribute('aria-label', t(muted ? '取消静音' : '一键静音'));
  button.title = t(muted ? '取消静音' : '静音');
  button.querySelector('span').textContent = t(muted ? '已静音' : '静音');
  const speaker = 'M3 10h4l5-4v12l-5-4H3z';
  button.querySelector('path').setAttribute('d', speaker + (muted
    ? ' M16 9l5 6 M21 9l-5 6' : ' M16 9a4 4 0 0 1 0 6 M19 6a8 8 0 0 1 0 12'));
}

export function mountOverlays({ closePocket, store, sendHost, hasHost, captureSnapshot, changed, syncLoop, audioLease, applyTheme, focusViewport }) {
  const { app, currentRoomName, flushPendingSave } = store;
  const firstEntryHint = $('#world-first-entry-hint');
  const firstEntryMessage = firstEntryHint.querySelector('[data-activation-message]');
  const firstEntryButton = firstEntryHint.querySelector('button');
  let hintPresented = false;
  let hintDismissed = false;
  let hintPersisted = false;

  function persistFirstEntryHint() {
    if (!hintPersisted) {
      void api('/world/first-entry-hint', 'POST', undefined, false, { keepalive: true })
        .then(() => { hintPersisted = true; })
        .catch(() => {});
    }
  }

  function syncFirstEntryHint(visible) {
    const show = visible && !hintDismissed && (hintPresented || app.worldState.firstEntryActivationHintShown === false);
    if (firstEntryHint.hidden === !show) return;
    firstEntryHint.hidden = !show;
    firstEntryMessage.textContent = show ? t(firstEntryMessage.dataset.activationMessage) : '';
    if (show && !hintPresented) {
      hintPresented = true;
      persistFirstEntryHint();
    }
  }

  function dismissFirstEntryHint() {
    if (!hintPresented || hintDismissed) return;
    hintDismissed = true;
    syncFirstEntryHint(false);
    persistFirstEntryHint();
  }

  firstEntryButton.onclick = () => {
    const hadFocus = document.activeElement === firstEntryButton;
    dismissFirstEntryHint();
    if (hadFocus) focusViewport();
  };
  const escKey = 'starport-world-esc-action';
  const escControl = $('#world-esc-action');
  const fullscreenWindow = isEmbedded ? window.parent : window;
  const fullscreenDocument = fullscreenWindow.document;
  const windowModes = [...document.querySelectorAll('[data-place]')];
  let escAction;
  let suspending = false;

  function readEscAction() {
    let saved;
    try { saved = localStorage.getItem(escKey); } catch {}
    escAction = ['suspend', 'menu', 'exit'].includes(saved) ? saved : 'suspend';
  }
  readEscAction();

  function renderWindowControls() {
    escControl.value = escAction;
    const canReturn = isEmbedded || (window.opener && !window.opener.closed);
    $('#esc-exit-desc').textContent = t(escAction === 'suspend' && !canReturn
      ? '从文字版打开时，Esc 暂离回对话。当前独立页面按 Esc 打开设置。' : {
      suspend: '漫游按 Esc 暂离回文字版，客厅保留在后台。',
      menu: '漫游按 Esc 打开设置菜单。',
      exit: '漫游按 Esc 彻底退出小星球并释放资源。',
    }[escAction]);
    for (const [id, text] of [
      ['#world-workbench-btn', escAction === 'suspend' ? '返回对话 · 暂离 (Esc)' : '返回对话 · 暂离'],
      ['#system-btn', app.immersive || escAction === 'menu' || (!canReturn && escAction === 'suspend') ? '设置 (Esc)' : '设置'],
    ]) {
      $(id).title = t(text);
      $(id).setAttribute('aria-label', t(text));
    }
    for (const button of windowModes) {
      const selected = button.dataset.place === app.place;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    const fullscreen = Boolean(fullscreenDocument.fullscreenElement || document.fullscreenElement || desktopFullscreen?.fullscreen);
    $('#toggle-fullscreen-btn').textContent = t(fullscreen ? '退出全屏' : '进入全屏');
    $('#toggle-fullscreen-btn').setAttribute('aria-pressed', String(fullscreen));
  }

  async function suspendToWorkbench() {
    if (app.immersive || suspending) return;
    const opener = !isEmbedded && window.opener;
    if (opener && !opener.closed && hasHost()) {
      suspending = true;
      try {
        await flushPendingSave();
        if (app.immersive) return;
        if (app.mode === 'build') setMode('roam');
        const snapshot = captureSnapshot();
        const release = desktopFullscreen?.releaseLease();
        if (release) await release;
        if (app.immersive) return;
        if (!opener.closed && sendHost({ type: 'workbench', snapshot })) return;
      } finally {
        suspending = false;
      }
    }
    if ((isEmbedded && sendHost({ type: 'workbench' })) || (opener && !opener.closed)) {
      if (opener && !opener.closed) opener.focus();
      if (!$('#esc-menu').hidden) show('#esc-menu', false);
    } else {
      if ($('#esc-menu').hidden) toggleSystem();
      showToast(t('请从文字版打开小星球，即可暂离回对话。'));
    }
  }

  async function handleRoamEscape() {
    if (app.immersive || escAction === 'menu') toggleSystem();
    else if (escAction === 'exit') await exitToHostDesktop();
    else await suspendToWorkbench();
  }

  async function toggleFullscreen() {
    if (app.immersive) return;
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (fullscreenDocument.fullscreenElement) await fullscreenDocument.exitFullscreen();
    else {
      const native = await desktopFullscreen?.toggle();
      if (!native || native.reason === 'unsupported') await fullscreenDocument.documentElement.requestFullscreen?.();
    }
    renderWindowControls();
  }
  let toastTimer;
  function showToast(text) {
    const toast = $('#world-toast');
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
  }
  function showApprovalHostHint() {
    showToast(t('请从文字版打开小星球，以处理审批'));
  }

  function show(menu, open) {
    $(menu).hidden = !open;
    if (open) $(menu).querySelector('button')?.focus({ preventScroll: true });
    else $('#viewport-wrap').focus({ preventScroll: true });
    syncLoop();
  }
  function toggleSystem() {
    const open = $('#esc-menu').hidden;
    if (open) renderSystem();
    app.capturingKeyAction = null;
    show('#esc-menu', open);
  }
  function setMode(mode) {
    app.mode = mode;
    $('#layout-toolbar').hidden = mode !== 'build';
    changed();
  }
  function closeTop() {
    if (closePocket?.()) return true;
    if (!$('#esc-menu').hidden) { toggleSystem(); return true; }
    if (app.mode === 'build') { setMode('roam'); return true; }
    return false;
  }
  async function openMusic(item) {
    const speaker = item || roomFurniture(app.layout?.room2d).find(it => it.kind === 'music-speaker');
    const pending = globalThis.StarportMusic?.open({
      speakerId: speaker?.id || '',
      speakerLabel: speaker?.label || '',
      onClose: syncLoop,
    });
    syncLoop();
    await pending;
    syncLoop();
  }
  function applyImmersive() {
    document.body.classList.toggle('immersive-mode', app.immersive);
    $('#immersive-desc').textContent = t(app.immersive
      ? '走到电脑前按 {furnitureKey} 退出，或在此直接关闭'
      : '开启后将只能通过与电脑交互退出',
    { furnitureKey: formatKeyCodeLabel(app.keybinds.furniture) });
    $('#restore-fs-btn').hidden = !app.immersive;
    $('#restore-fs-btn').textContent = t('恢复全屏显示');
    $('#immerse-btn').textContent = t(app.immersive ? '关闭沉浸模式' : '开启沉浸模式');
    $('#immerse-btn').setAttribute('aria-pressed', String(app.immersive));
    renderWindowControls();
  }
  function toggleImmersive() {
    if (app.immersive) {
      if (!sendHost({ type: 'unimmerse' }) && !isEmbedded) setWindowImmersive(false);
    } else enterImmersive();
  }
  function enterImmersive() {
    if (app.immersive || sendHost({ type: 'immerse' }) || isEmbedded) return;
    if (!window.opener) setWindowImmersive(true);
  }
  function immersiveChanged() {
    applyImmersive();
    show('#esc-menu', false);
    changed();
  }
  function setWindowImmersive(next) {
    const wasImmersive = app.immersive;
    app.immersive = next;
    if (next) {
      sessionStorage.setItem('starport-world-window-immersive', '1');
      desktopFullscreen?.setWorldActive(true);
      if (!wasImmersive) immersiveChanged();
      else applyImmersive();
    } else {
      sessionStorage.removeItem('starport-world-window-immersive');
      applyImmersive();
      changed();
      return desktopFullscreen?.setWorldActive(false);
    }
  }
  async function exitWindow() {
    await setWindowImmersive(false);
    sendHost({ type: 'unload' });
    if (window.opener) window.close();
    else location.assign('/');
  }
  async function exitToHostDesktop({ viaPc = false, physical = false } = {}) {
    if (app.immersive && !(viaPc && physical)) { showToast($('#immersive-desc').textContent); return; }
    if (viaPc && !app.immersive && sendHost({ type: 'pc', physical })) return;
    await flushPendingSave();
    if (isEmbedded || (app.immersive && window.opener)) {
      sendHost({ type: viaPc ? 'pc' : 'unload', physical });
    } else await exitWindow();
  }
  function renderKeybinds() {
    const { forward, back, left, right, jump, dash, furniture } = app.keybinds;
    $('#world-canvas').ariaLabel = t('星港客厅，{movement} 移动，{jump} 跳跃，{dash} 冲刺，{furniture} 使用家具，也可点击地面移动', {
      movement: [forward, back, left, right].map(formatKeyCodeLabel).join(' / '),
      jump: formatKeyCodeLabel(jump), dash: formatKeyCodeLabel(dash), furniture: formatKeyCodeLabel(furniture),
    });
    const grid = $('#esc-keybinds-grid');
    grid.replaceChildren();
    for (const action of KEYBIND_ACTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'keybind-btn';
      const key = document.createElement('kbd');
      key.textContent = app.capturingKeyAction === action.id ? t('请按键…') : formatKeyCodeLabel(app.keybinds[action.id]);
      button.append(t(action.label), key);
      button.onclick = () => { app.capturingKeyAction = action.id; renderKeybinds(); };
      grid.append(button);
    }
  }
  function saveKeybinds(next, notify = true) {
    app.keybinds = normalizeKeybinds(next);
    if (notify) {
      localStorage.setItem(KEYBIND_STORAGE_KEY, serializeKeybinds(app.keybinds));
    }
    renderKeybinds();
    applyImmersive();
    changed();
  }
  function captureKey(event) {
    if (!app.capturingKeyAction) return false;
    if (event.code !== 'Escape') {
      const result = bindKeyAction(app.keybinds, app.capturingKeyAction, event.code);
      if (result.ok) saveKeybinds(result.keybinds);
      else showToast(t(result.reason));
    }
    app.capturingKeyAction = null;
    renderKeybinds();
    return true;
  }
  const muteSetting = $('#audio-muted-setting');
  const pinSetting = $('#audio-pin-setting');
  const sliders = [
    ['volume', 'setVolume', 'master', '#audio-volume'],
    ['musicVolume', 'setMusicVolume', 'music', '#audio-music-volume'],
    ['sfxVolume', 'setSfxVolume', 'sfx', '#audio-sfx-volume'],
    ['voiceVolume', 'setVoiceVolume', 'voice', '#audio-voice-volume'],
  ].map(([level, setter, channel, id]) => ({ level, setter, channel, input: $(id), output: $(id + '-value') }));
  function renderAudioSettings() {
    const settings = audioLease.settings;
    const { muted, pin } = settings;
    renderMuteButton(muteSetting, muted);
    pinSetting.disabled = false;
    pinSetting.checked = pin === audioLease.id;
    for (const { level, input, output } of sliders) {
      const value = settings[level];
      if (input.valueAsNumber !== value) input.value = value;
      const text = Math.round(value * 100) + '%';
      if (output.value !== text) output.value = text;
    }
    $('#world-audio-status').textContent = t(muted ? '已静音' :
      pin === audioLease.id ? '窗口失焦时仍会保留本客厅陪伴声' :
      pin ? '当前由另一扇星港窗口保留失焦陪伴声' : '仅在窗口聚焦时播放');
  }

  function renderSystem() {
    renderAudioSettings();
    $('#esc-title').textContent = t(currentRoomName()) + ' · ' + t('客厅设置');
    skinCards.render();
    $('#movement-style-select').value = app.movementStyle;
    for (const button of document.querySelectorAll('[data-esc-theme]')) {
      const active = button.dataset.escTheme === app.theme;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    renderKeybinds();
    applyImmersive();
  }
  const localizedText = [...document.querySelectorAll(
     '#esc-subtitle, #esc-resume-btn, .world-audio-settings legend, .world-audio-mixer label, .world-esc-action span, ' +
    '#world-esc-action option, #esc-exit-row [data-place], #suspend-world, #exit-world, ' +
    '.world-audio-options label span, .world-audio-pin-toggle span, ' +
    '#esc-menu .esc-label-block strong, #esc-menu .esc-label-block small:not(#immersive-desc):not(#esc-exit-desc), ' +
    '#movement-style-select option, #reset-keybinds-btn, [data-esc-theme]'
  )].flatMap(node => [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim())
    .map(child => [child, child.textContent.trim()]));
  const localizedModalText = [...document.querySelectorAll('.world-blur-fps [data-modal-text]')];
  const sfxDetail = $('.world-audio-mixer label small');
  const localizedLabels = [...document.querySelectorAll(
    '#roam-hud, #roam-hud .world-icon-btn, #esc-menu, #layout-toolbar'
  )].map(node => [node, node.getAttribute('aria-label')]);
  function localize() {
    for (const [node, text] of localizedText) node.textContent = t(text);
    for (const node of localizedModalText) node.textContent = t(node.dataset.modalText);
    firstEntryButton.textContent = t('知道了');
    if (!firstEntryHint.hidden) firstEntryMessage.textContent = t(firstEntryMessage.dataset.activationMessage);
    sfxDetail.textContent = t('撞击、天气、交互');
    for (const [node, text] of localizedLabels) {
      const translation = t(text);
      node.setAttribute('aria-label', translation);
      if (node.dataset.i18nTitle) node.title = t(node.dataset.i18nTitle);
      else if (node.classList.contains('world-icon-btn')) node.title = translation;
    }
    $('#esc-title').textContent = t(currentRoomName()) + ' · ' + t('客厅设置');
    renderAudioSettings();
    renderKeybinds();
    applyImmersive();
  }
  function onLanguageStorage(event) {
    if (event.key !== 'starport-language' && event.key !== null) return;
    const i18n = globalThis.StarportI18n;
    let saved = null;
    try { saved = localStorage.getItem('starport-language'); } catch {}
    const language = saved === 'zh' ? 'zh' : 'en';
    if (event.key !== null && event.newValue !== null && i18n && i18n.language !== language) i18n.setLanguage(language);
    else localize();
  }

  function refresh() {
    if (!$('#esc-menu').hidden) renderSystem();
  }

  function confirmInWorld(text, { title = '确认', okText = '确定', cancelText = '取消' } = {}) {
    const dlg = $('#world-confirm-dialog');
    if (!dlg) return Promise.resolve(false);
    if (dlg.open) dlg.close();
    $('#wc-dlg-title').textContent = t(title);
    $('#wc-dlg-text').textContent = t(text);
    $('#wc-dlg-ok').textContent = t(okText);
    $('#wc-dlg-cancel').textContent = t(cancelText);
    dlg.returnValue = '';
    return new Promise(resolve => {
      const settle = value => {
        dlg.returnValue = value;
        dlg.close();
      };
      const onClose = () => {
        dlg.removeEventListener('close', onClose);
        dlg.onkeydown = null;
        resolve(dlg.returnValue === 'ok');
      };
      $('#wc-dlg-ok').onclick = () => settle('ok');
      $('#wc-dlg-cancel').onclick = () => settle('cancel');
      $('#wc-dlg-close').onclick = () => settle('cancel');
      dlg.onkeydown = e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          settle('cancel');
        }
      };
      dlg.addEventListener('close', onClose);
      dlg.showModal();
      $('#wc-dlg-ok').focus();
    });
  }

  muteSetting.onclick = () => audioLease.setMuted(!audioLease.settings.muted);
  pinSetting.onchange = () => audioLease.setPin(pinSetting.checked);
  for (const { setter, channel, input } of sliders) input.oninput = () => {
    audioLease[setter](input.valueAsNumber);
    // A drag returning to its starting value can finish without a change event.
    audioLease.previewChannel(channel, { trailing: true });
  };
  escControl.onchange = () => {
    try { localStorage.setItem(escKey, escControl.value); } catch {}
    escAction = escControl.value;
    renderWindowControls();
  };
  function onEscStorage(event) {
    if (event.key === escKey || event.key === null) {
      readEscAction();
      renderWindowControls();
    }
  }
  window.addEventListener('storage', onEscStorage);
  fullscreenWindow.addEventListener('starport-desktop-fullscreen', renderWindowControls);
  fullscreenDocument.addEventListener('fullscreenchange', renderWindowControls);
  if (isEmbedded) document.addEventListener('fullscreenchange', renderWindowControls);

  $('#system-btn').onclick = toggleSystem;
  $('#esc-resume-btn').onclick = toggleSystem;
  $('#esc-menu').addEventListener('pointerdown', event => {
    if (event.target === $('#esc-menu')) closeTop();
  });
  $('#music-btn').onclick = () => openMusic().catch(error => showToast(noticeError(error)));
  const skinCards = mountPlayerSkinCards($('#player-skin-cards'), { channel, translate: t, onChange(skinId) {
    app.playerSkinId = skinId;
    changed();
  } });
  $('#reset-keybinds-btn').onclick = () => saveKeybinds(DEFAULT_KEYBINDS);
  $('#movement-style-select').onchange = event => {
    app.movementStyle = event.target.value;
    localStorage.setItem(MOVEMENT_STORAGE_KEY, app.movementStyle);
    changed();
  };
  $('#finish-build-btn').onclick = () => { setMode('roam'); flushPendingSave(); };
  $('#build-btn').onclick = () => { if (app.mode === 'build') $('#finish-build-btn').click(); else setMode('build'); };
  $('#immerse-btn').onclick = toggleImmersive;
  $('#suspend-world').onclick = $('#world-workbench-btn').onclick =
    () => suspendToWorkbench().catch(error => showToast(noticeError(error)));
  $('#exit-world').onclick = () => exitToHostDesktop();
  $('#restore-fs-btn').onclick = () => desktopFullscreen?.enter();
  $('#toggle-fullscreen-btn').onclick = () => toggleFullscreen().catch(error => showToast(noticeError(error)));
  for (const button of document.querySelectorAll('[data-place], [data-esc-theme]')) {
    const { place, escTheme } = button.dataset;
    button.onclick = async () => {
      if (place && !app.immersive) {
        const snapshot = captureSnapshot?.();
        show('#esc-menu', false);
        if (!isEmbedded && place !== 'window') await desktopFullscreen?.setWorldActive(false);
        if (!sendHost({ type: 'dock', place, snapshot }) && !isEmbedded && place !== 'window') location.assign('/');
      } else if (escTheme) {
        applyTheme(escTheme);
        channel?.postMessage({ type: 'theme', theme: escTheme });
      }
      renderSystem();
    };
  }

  window.addEventListener('storage', onLanguageStorage);
  window.addEventListener('starport-language-changed', localize);
  localize();
  return { renderWindowControls, handleRoamEscape, showToast, showApprovalHostHint, syncFirstEntryHint, dismissFirstEntryHint,
    suspend() { clearTimeout(toastTimer); $('#world-toast').hidden = true; }, openMusic, closeTop, toggleSystem, captureKey, saveKeybinds,
    renderAudioSettings, refresh, exitToHostDesktop, exitWindow, setWindowImmersive, setMode, applyImmersive, immersiveChanged,
    confirmInWorld, dispose() {
      skinCards.dispose();
      window.removeEventListener('storage', onEscStorage);
      fullscreenWindow.removeEventListener('starport-desktop-fullscreen', renderWindowControls);
      fullscreenDocument.removeEventListener('fullscreenchange', renderWindowControls);
      if (isEmbedded) document.removeEventListener('fullscreenchange', renderWindowControls);
      window.removeEventListener('storage', onLanguageStorage);
      window.removeEventListener('starport-language-changed', localize);
      clearTimeout(toastTimer);
    },
  };
}
