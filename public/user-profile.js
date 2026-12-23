'use strict';

globalThis.StarportUserProfile = (() => {
  const dialog = $('#user-profile-dialog');
  const avatarPicker = $('#user-avatar-picker-dialog');
  const choose = $('#profile-choose-avatar');
  const field = $('#profile-input');
  const picker = $('#profile-avatar-file');
  const save = $('#profile-save');
  const preview = $('#profile-preview');
  const errorLabel = $('#profile-error');
  const welcomeHint = $('#welcome-profile-hint');
  const welcomeButton = $('#welcome-profile-hint-btn');
  const defaultAvatar = $('#user-profile-avatar').getAttribute('src');
  const builtinPresets = [
    ['navigator-male', '男领航员', defaultAvatar],
    ['navigator-female', '女领航员', '/world/player-avatars/navigator-female.png'],
  ];
  const companionPresets = [
    ['deepseek', '小肥鱼'], ['claude', 'Claude'], ['codex', 'GPT', 'chatgpt'],
    ['antigravity', 'Gemini', 'gemini'], ['kimi', 'Kimi'], ['glm', 'GLM'],
    ['qwen', '千问'], ['grok', 'Grok'], ['hunyuan', 'Hunyuan'], ['minimax', 'MiniMax'],
  ].map(([id, label, file = id]) => ['companion:' + id, label, '/world/companion-avatars/' + file + '.png']);
  const presetByUrl = new Map([...builtinPresets, ...companionPresets].map(row => [row[2], row[0]]));
  let current, editing, returnFocus, selectedFile, draftUrl, avatarUrl, avatarKey;
  let draftPreset = null, busy = false, opening = 0;

  function message(text) {
    errorLabel.textContent = text;
    errorLabel.hidden = !text;
  }

  function updateControls() {
    save.disabled = busy || !editing;
    choose.disabled = busy || !editing;
    field.readOnly = busy || !editing;
    for (const button of dialog.querySelectorAll('[data-close]')) button.disabled = busy;
  }

  function clearSelection() {
    if (draftUrl?.startsWith('blob:')) URL.revokeObjectURL(draftUrl);
    draftUrl = null;
    selectedFile = null;
    draftPreset = null;
    picker.value = '';
  }

  function renderAvatar() {
    const source = avatarUrl || defaultAvatar;
    for (const image of [$('#user-profile-avatar'), $('#settings-profile-avatar'),
      ...document.querySelectorAll('.message-user-avatar'), preview]) {
      const requested = image === preview && draftUrl ? draftUrl : source;
      image.onerror = () => {
        if (avatarUrl === requested) avatarUrl = null;
        image.onerror = null;
        image.src = defaultAvatar;
      };
      image.src = requested;
    }
  }

  async function loadAvatar(key) {
    avatarKey = key;
    if (avatarUrl?.startsWith('blob:')) URL.revokeObjectURL(avatarUrl);
    avatarUrl = key?.startsWith('/world/') ? key : null;
    renderAvatar();
    if (!key?.startsWith('/api/')) return;
    try {
      const response = await fetch(key, { headers: { 'X-Hub-Token': token } });
      if (!response.ok) throw Error('avatar');
      const image = await response.blob();
      if (avatarKey !== key) return;
      avatarUrl = URL.createObjectURL(image);
      renderAvatar();
    } catch {
      if (avatarKey === key) avatarKey = undefined;
    }
  }

  function syncWelcomeHint() {
    welcomeHint.hidden = !current || !!current.name || !state.loaded ||
      !!state.chat || coverOpen || projectsViewOpen || state.chats.some(chat => !chat.options?.desk);
  }

  function receive(profile) {
    if (current && current.revision > profile.revision) return;
    current = profile;
    for (const id of ['#user-profile-name', '#settings-profile-name']) {
      const name = $(id);
      if (profile.name) delete name.dataset.i18n;
      else name.dataset.i18n = '用户';
      name.textContent = profile.name || t('用户');
    }
    if (avatarKey !== profile.avatarUrl) loadAvatar(profile.avatarUrl);
    syncWelcomeHint();
  }

  function editLatest() {
    clearSelection();
    editing = current;
    field.value = editing.name;
    renderAvatar();
    updateControls();
  }

  async function open(button) {
    if (dialog.open) return;
    const sequence = ++opening;
    editing = null;
    returnFocus = button?.closest('#sidebar-more-menu') ? $('#sidebar-more-trigger') : button;
    field.value = '';
    message('');
    updateControls();
    dialog.showModal();
    field.focus();
    try {
      receive(await api('/user-profile'));
      if (sequence === opening && dialog.open) editLatest();
    } catch (error) {
      if (sequence === opening && dialog.open) message(t(error.message));
    }
  }

  for (const button of [$('#edit-user-profile'), $('#settings-edit-user-profile')]) {
    button.onclick = () => open(button);
  }
  welcomeButton.onclick = () => open(welcomeButton);
  function pickerMessage(text) {
    const label = $('#profile-avatar-picker-error');
    label.textContent = text;
    label.hidden = !text;
  }

  function pickPreset(id, src) {
    clearSelection();
    draftPreset = id;
    draftUrl = src;
    message('');
    renderAvatar();
    avatarPicker.close();
  }

  function avatarOption(id, label, src, active, chooseAvatar) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'profile-avatar-option';
    button.dataset.avatarPreset = id;
    button.setAttribute('aria-pressed', String(active));
    const picture = document.createElement('span');
    picture.className = 'profile-avatar-option-picture';
    const image = document.createElement('img');
    image.src = src;
    image.alt = '';
    image.onerror = () => { button.hidden = true; };
    const caption = document.createElement('span');
    caption.textContent = t(label);
    picture.append(image);
    button.append(picture, caption);
    button.onclick = chooseAvatar;
    return button;
  }

  async function deleteAvatar() {
    if (busy || !editing) return;
    if (selectedFile) {
      clearSelection();
      renderAvatar();
      drawPicker();
      return;
    }
    if (!window.confirm(t('删除自定义头像？会换回默认头像。'))) return;
    busy = true;
    updateControls();
    pickerMessage('');
    try {
      receive(await api('/user-profile/avatar', 'DELETE', { revision: editing.revision }));
      // Keep the name being typed and any preset already picked.
      editing = current;
      drawPicker();
    } catch (error) {
      pickerMessage(t(error.message));
    } finally {
      busy = false;
      updateControls();
    }
  }

  function drawPicker() {
    const currentPreset = draftPreset ?? (!selectedFile && presetByUrl.get(editing.avatarUrl || defaultAvatar));
    const option = ([id, label, src]) => avatarOption(id, label, src, currentPreset === id, () => pickPreset(id, src));
    $('#profile-avatars-builtin').replaceChildren(...builtinPresets.map(option));
    $('#profile-avatars-companions').replaceChildren(...companionPresets.map(option));
    const savedCustom = editing.avatarUrl?.startsWith('/api/') && avatarKey === editing.avatarUrl && avatarUrl;
    const custom = selectedFile ? draftUrl : savedCustom;
    const customGroup = $('#profile-avatars-custom');
    customGroup.replaceChildren();
    customGroup.hidden = !custom;
    if (custom) {
      const tile = avatarOption('custom', '自定义头像', custom, !draftPreset, () => {
        if (draftPreset && savedCustom) {
          clearSelection();
          renderAvatar();
          avatarPicker.close();
        } else picker.click();
      });
      customGroup.append(globalThis.StarportUI.removableTile(tile, t('删除头像'), deleteAvatar));
    }
    pickerMessage('');
  }

  choose.onclick = () => {
    if (busy || !editing || avatarPicker.open) return;
    drawPicker();
    avatarPicker.showModal();
    (avatarPicker.querySelector('[aria-pressed="true"]') || avatarPicker.querySelector('.profile-avatar-option'))?.focus();
  };
  $('#profile-upload-avatar').onclick = () => picker.click();
  avatarPicker.addEventListener('close', () => { if (!avatarPicker.open && dialog.open && !busy) choose.focus(); });
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) return pickerMessage(t('图片大小不能超过 4 MiB。'));
    if (!['image/png','image/jpeg','image/gif','image/webp'].includes(file.type)) {
      return pickerMessage(t('请选择 PNG、JPEG、WebP 或 GIF 图片。'));
    }
    clearSelection();
    selectedFile = file;
    draftUrl = URL.createObjectURL(file);
    message('');
    renderAvatar();
    updateControls();
    avatarPicker.close();
  };
  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  $('#user-profile-form').onsubmit = async event => {
    event.preventDefault();
    if (busy || !editing) return;
    const name = field.value.trim();
    if (Array.from(name).length > 64) return message(t('名称最多 64 个字符。'));
    const body = { revision: editing.revision, name };
    busy = true;
    updateControls();
    message('');
    try {
      if (selectedFile) {
        body.dataBase64 = await readBase64(selectedFile);
        receive(await api('/user-profile/avatar', 'POST', body));
      } else if (draftPreset) {
        body.preset = draftPreset;
        receive(await api('/user-profile/avatar', 'POST', body));
      } else if (name !== editing.name) {
        receive(await api('/user-profile', 'PATCH', body));
      }
      dialog.close();
    } catch (error) {
      if (error.status === 409) {
        try {
          receive(await api('/user-profile'));
          editLatest();
          message(t('个人资料已在其他窗口修改。请核对最新资料后再编辑。'));
        } catch (refreshError) { message(t(refreshError.message)); }
      } else message(t(error.message));
    } finally {
      busy = false;
      updateControls();
    }
  };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    // HTML queues the close event. A new editor may already be open.
    if (dialog.open) return;
    ++opening;
    if (avatarPicker.open) avatarPicker.close();
    clearSelection();
    renderAvatar();
    for (const target of [returnFocus, $('#prompt'), $('#sidebar-more-trigger')]) {
      if (!target?.getClientRects().length || target.matches(':disabled') ||
          getComputedStyle(target).visibility !== 'visible') continue;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) break;
    }
    returnFocus = null;
  });
  function refresh() { return api('/user-profile').then(receive).catch(() => {}); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
  return { open, receive, refresh, syncWelcomeHint, avatarSrc: () => avatarUrl || defaultAvatar };
})();
