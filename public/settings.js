'use strict';
// The 设置 dialog: options that apply to the whole app, one tab per kind.
// The panels are static in index.html; theme, language and activity controls
// keep their own handlers (theme.js, app.js, activity.js).
globalThis.StarportSettings = (() => {
  const dialog = document.getElementById('settings-dialog');
  const tabs = [...dialog.querySelectorAll('[data-settings-tab]')];
  const modelManagerTab = tabs.findIndex(tab => tab.dataset.settingsTab === 'model-manager');
  if (modelManagerTab >= 0 && document.querySelector('meta[name="starport-mobile-channel"][content="1"]')) {
    tabs.splice(modelManagerTab, 1)[0].hidden = true;
  }
  const workflowActions = document.getElementById('workflow-settings-actions');
  const done = document.getElementById('settings-done');
  let current = 'general';
  done.onclick = event => {
    if (done.form && (current === 'workflows' || done.form.hasPendingChanges())) {
      if (current !== 'workflows') select('workflows');
      return;
    }
    event.preventDefault();
    dialog.close();
  };
  let contextTimer = null, contextChecking = false;
  let capturingWorldAction = null;

  const { KEYBIND_STORAGE_KEY, DEFAULT_KEYBINDS, KEYBIND_ACTIONS, formatKeyCodeLabel,
    bindKeyAction, parseSavedKeybinds, serializeKeybinds } = globalThis.StarportWorldKeybinds;
  const worldChannel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('starport-world') : null;
  const skinCards = globalThis.StarportWorldPlayerSkins.mountPlayerSkinCards(
    document.getElementById('settings-world-player-skins'), { channel: worldChannel, translate: label => t(label) });
  window.addEventListener('starport-language-changed', () => skinCards.render());
  let latexKeys, latexChannel;
  let capturingLatexKey = false, latexKeyStatus = '';

  function loadWorldKeybinds() {
    try { return parseSavedKeybinds(localStorage.getItem(KEYBIND_STORAGE_KEY)); } catch { return DEFAULT_KEYBINDS; }
  }

  function saveWorldKeybinds(next) {
    try { localStorage.setItem(KEYBIND_STORAGE_KEY, serializeKeybinds(next)); } catch {}
    renderWorldKeybinds();
  }

  function setWorldKeyStatus(msg) {
    const note = document.getElementById('settings-world-keybind-status');
    if (!note) return;
    note.hidden = !msg;
    note.textContent = msg || '';
  }

  function renderWorldKeybinds() {
    const grid = document.getElementById('settings-world-keybinds');
    if (!grid) return;
    const kb = loadWorldKeybinds();
    grid.replaceChildren();
    for (const act of KEYBIND_ACTIONS) {
      const actionLabel = typeof t === 'function' ? t(act.label) : act.label;
      const btn = document.createElement('button');
      btn.type = 'button';
      const isCap = capturingWorldAction === act.id;
      btn.className = 'world-keybind-row' + (isCap ? ' capturing' : '');
      const span = document.createElement('span');
      span.textContent = actionLabel;
      const kbd = document.createElement('kbd');
      kbd.textContent = isCap ? t('请按键…') : formatKeyCodeLabel(kb[act.id]);
      btn.append(span, kbd);
      btn.addEventListener('click', () => {
        cancelLatexCapture();
        capturingWorldAction = capturingWorldAction === act.id ? null : act.id;
        setWorldKeyStatus(capturingWorldAction ? t('请按下新的「{action}」按键（按 ESC 取消）…', { action:actionLabel }) : '');
        renderWorldKeybinds();
      });
      grid.append(btn);
    }
  }

  globalThis.window?.addEventListener('keydown', event => {
    if (!dialog.open || !capturingWorldAction) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.code === 'Escape') {
      capturingWorldAction = null;
      setWorldKeyStatus('');
      renderWorldKeybinds();
      return;
    }
    const target = capturingWorldAction;
    capturingWorldAction = null;
    const result = bindKeyAction(loadWorldKeybinds(), target, event.code);
    if (!result.ok) {
      setWorldKeyStatus(t(result.reason));
      renderWorldKeybinds();
      return;
    }
    const code = result.keybinds[target];
    saveWorldKeybinds(result.keybinds);
    const actMeta = KEYBIND_ACTIONS.find(a => a.id === target);
    const swapMeta = KEYBIND_ACTIONS.find(a => a.id === result.swappedWith);
    const values = { action:t(actMeta.label), key:formatKeyCodeLabel(code), other:swapMeta ? t(swapMeta.label) : '' };
    setWorldKeyStatus(t(swapMeta
      ? '已将「{action}」设为 {key}（与「{other}」自动互换）。'
      : '已将「{action}」按键设为 {key}。', values));
  }, true);

  document.getElementById('settings-world-reset-keys')?.addEventListener('click', () => {
    capturingWorldAction = null;
    saveWorldKeybinds(DEFAULT_KEYBINDS);
    setWorldKeyStatus(t('已恢复默认按键（方向键移动 · C 跳跃 · 左 Shift 冲刺）。'));
  });

  worldChannel?.addEventListener('message', ({ data }) => {
    if (data?.type === 'keybinds' && dialog.open && current === 'world') renderWorldKeybinds();
  });
  globalThis.window?.addEventListener('storage', e => {
    if (e.key === KEYBIND_STORAGE_KEY && dialog.open && current === 'world') renderWorldKeybinds();
  });

  dialog.addEventListener('close', () => {
    // The browser queues this event. A sidebar shortcut can reopen the dialog first.
    if (dialog.open) return;
    globalThis.StarportModelManager?.hide();
    globalThis.StarportWorkshop?.setVisible(false);
    clearInterval(contextTimer);
    contextTimer = null;
    globalThis.StarportContextSettings?.reset();
    capturingWorldAction = null;
    setWorldKeyStatus('');
    cancelLatexCapture();
    latexKeyStatus = '';
    if (userPluginNote) userPluginStatus('');
  });

  const pluginList = document.getElementById('settings-plugins-list');
  const pluginNote = document.getElementById('settings-plugins-status');
  const userPluginActions = document.getElementById('settings-user-plugin-actions');
  const userPluginInput = document.getElementById('settings-user-plugin-file');
  const userPluginImport = document.getElementById('settings-user-plugin-import');
  const userPluginOpen = document.getElementById('settings-user-plugin-open');
  const userPluginReload = document.getElementById('settings-user-plugin-reload');
  const userPluginNote = document.getElementById('settings-user-plugin-status');
  const pluginRemote = document.querySelector?.('meta[name="starport-mobile-channel"]')?.content === '1';
  let pluginCatalog, pluginRefresh = 0;
  let userPluginBusy = false;
  let userPluginMessage = '';
  let userPluginFailures = [];
  const pluginPending = new Set();
  const workshopBrowse = document.getElementById('workshop-browse');
  const workshopManage = document.getElementById('workshop-manage');
  const settingsHeading = document.querySelector?.('#settings-heading [data-i18n]');

  function setPluginView(view, type = 'all') {
    const browsing = view === 'browse';
    if (browsing) cancelLatexCapture();
    dialog.classList.toggle('browsing-workshop', browsing);
    const management = document.getElementById('workshop-plugin-management');
    if (management) management.hidden = browsing;
    globalThis.StarportWorkshop?.setVisible(browsing, type);
    setSettingsHeading(browsing ? '创意工坊' : '插件');
    dialog.querySelector('.settings-panels').scrollTop = 0;
    if (!browsing && pluginList) void refreshPlugins();
  }

  function setSettingsHeading(label) {
    if (!settingsHeading) return;
    settingsHeading.dataset.i18n = label;
    settingsHeading.textContent = t(label);
  }

  workshopBrowse?.addEventListener('click', () => {
    setPluginView('browse', 'plugin');
    document.getElementById('workshop-search')?.focus();
  });
  workshopManage?.addEventListener('click', () => {
    setPluginView('manage');
    workshopBrowse?.focus();
  });

  function updateLatexKeyControls() {
    if (!latexKeys) return;
    const controls = pluginList?.querySelector('.settings-latex-keys');
    if (!controls) return;
    const binding = latexKeys.readKeybind();
    const button = controls.querySelector('.settings-latex-record');
    button.classList.toggle('capturing', capturingLatexKey);
    button.setAttribute('aria-pressed', String(capturingLatexKey));
    button.querySelector('kbd').textContent = capturingLatexKey ? t('请按组合键…') : latexKeys.formatLatexShortcut(binding);
    const status = latexKeyStatus || (capturingLatexKey ? '按 Esc 取消录制。' : '');
    const conflict = latexKeys.shortcutConflict(binding);
    controls.querySelector('.settings-latex-key-status').textContent = [status && t(status),
      conflict && t(conflict, { shortcut: binding.meta ? 'Cmd+Shift+L' : 'Ctrl+Shift+L' })].filter(Boolean).join(' ');
  }

  function cancelLatexCapture() {
    if (!capturingLatexKey) return;
    capturingLatexKey = false;
    updateLatexKeyControls();
  }

  function saveLatexKey(binding) {
    capturingLatexKey = false;
    try {
      localStorage.setItem(latexKeys.KEYBIND_STORAGE_KEY, latexKeys.serializeKeybinds(binding));
      latexChannel?.postMessage({ type: 'keybinds' });
      latexKeyStatus = binding ? '已保存快捷键。' : '已恢复默认快捷键。';
    } catch {
      latexKeyStatus = '无法保存快捷键。';
    }
    updateLatexKeyControls();
  }

  function latexKeyControls() {
    const disabled = pluginRemote || pluginPending.has('latex');
    const record = el('button', { type: 'button', class: 'world-keybind-row settings-latex-record', disabled }, [
      el('span', { text: t('定位到 PDF') }), el('kbd')
    ]);
    record.onclick = () => {
      capturingWorldAction = null;
      setWorldKeyStatus('');
      capturingLatexKey = !capturingLatexKey;
      latexKeyStatus = '';
      updateLatexKeyControls();
    };
    const reset = el('button', { type: 'button', class: 'world-keybind-row settings-latex-reset', text: t('恢复默认'), disabled });
    reset.onclick = () => saveLatexKey(null);
    return el('div', { class: 'settings-latex-keys' }, [record, reset,
      el('p', { class: 'settings-latex-key-status', role: 'status', 'aria-live': 'polite' })]);
  }

  globalThis.window?.addEventListener('keydown', event => {
    if (!dialog.open || current !== 'plugins' || !capturingLatexKey) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const result = latexKeys.captureShortcut(event);
    if (result.status === 'waiting') return;
    if (result.status === 'saved') return saveLatexKey(result.binding);
    latexKeyStatus = result.error || '';
    if (result.status === 'cancelled') capturingLatexKey = false;
    updateLatexKeyControls();
  }, true);

  function refreshLatexKeyControls() {
    latexKeyStatus = '';
    updateLatexKeyControls();
  }
  function connectLatexKeys() {
    const keys = globalThis.StarportLatexKeybinds;
    if (keys === latexKeys) return;
    cancelLatexCapture();
    latexChannel?.close();
    latexKeys = keys;
    latexChannel = latexKeys && 'BroadcastChannel' in globalThis ? new BroadcastChannel('starport-latex') : null;
    latexChannel?.addEventListener('message', ({ data }) => {
      if (data?.type === 'keybinds') refreshLatexKeyControls();
    });
    if (pluginCatalog && dialog.open && current === 'plugins') renderPlugins();
  }
  document.addEventListener?.('starport-latex-keys-ready', connectLatexKeys);
  connectLatexKeys();
  globalThis.window?.addEventListener('storage', event => {
    if (latexKeys && (event.key === latexKeys.KEYBIND_STORAGE_KEY || event.key === null)) refreshLatexKeyControls();
  });

  function pluginStatus(text) {
    pluginNote.textContent = text;
    pluginNote.hidden = !text;
  }

  function userPluginStatus(message, failures = []) {
    userPluginMessage = message;
    userPluginFailures = failures;
    userPluginNote.textContent = [notice(message), ...failures.map(({ file, error }) =>
      t('{file}：{error}', { file, error: notice(error) }))].join('\n');
    userPluginNote.hidden = !message || !dialog.open || current !== 'plugins';
  }

  function confirmUserPlugin(title, text, confirm, action) {
    globalThis.StarportUI.confirmDialog({
      title, text, confirm: t(confirm), danger: true,
      action: async () => {
        try {
          await action();
          globalThis.StarportUI.closeDialog();
        } catch (error) {
          throw new Error(notice(error.message));
        }
      }
    });
  }

  const userPluginRisk = () => t('插件启用后将以星港进程的完整本机权限运行，可以读写文件和访问网络。请仅使用你信任的插件。');

  async function applyPluginChange(result) {
    showPluginCatalog(result.catalog);
    await globalThis.StarportPluginSlots?.receive(result.manifest);
  }

  async function manageUserPlugin(action, success) {
    userPluginBusy = true;
    userPluginImport.disabled = userPluginOpen.disabled = userPluginReload.disabled = true;
    userPluginStatus('');
    try {
      const result = await action();
      if (result.catalog) await applyPluginChange(result);
      userPluginStatus(result.failed?.length ? '部分插件加载失败。' : success, result.failed);
    } catch (error) {
      userPluginStatus(error.message);
      throw error;
    } finally {
      userPluginBusy = false;
      userPluginImport.disabled = userPluginOpen.disabled = userPluginReload.disabled = false;
      renderPlugins();
    }
  }

  if (userPluginActions && !pluginRemote) {
    userPluginActions.hidden = false;
    userPluginImport.onclick = () => userPluginInput.click();
    userPluginInput.onchange = async () => {
      const file = userPluginInput.files[0];
      userPluginInput.value = '';
      if (!file || userPluginBusy) return;
      userPluginStatus('');
      if (!/^[a-z0-9][a-z0-9-]{0,40}\.mjs$/.test(file.name)) {
        userPluginStatus('文件名需以小写字母或数字开头，使用最多 41 个小写字母、数字或短横线，并以 .mjs 结尾。');
        return;
      }
      if (file.size > 1024 * 1024) {
        userPluginStatus('插件文件不得超过 1 MiB。');
        return;
      }
      confirmUserPlugin(t('导入「{name}」', { name: file.name }),
        userPluginRisk() + ' ' + t('导入后默认停用。'), '导入', () =>
          manageUserPlugin(async () => {
            let source;
            try {
              source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
            } catch {
              throw new Error('无法读取插件文件。请使用 UTF-8 编码。');
            }
            return api('/plugins/user/import', 'POST', { filename: file.name, source, confirmed: true });
          }, '插件已导入，默认停用。'));
    };
    userPluginOpen.onclick = async () => {
      try {
        await manageUserPlugin(() => api('/plugins/user/open', 'POST', {}), '已打开插件文件夹。');
      } catch {}
    };
    userPluginReload.onclick = async () => {
      try {
        await manageUserPlugin(() => api('/plugins/user/reload', 'POST', {}), '插件已重新加载。');
      } catch {}
    };
  }

  function renderPlugins() {
    if (!pluginCatalog || !pluginList) return;
    const focused = document.activeElement?.dataset.pluginSwitch;
    const focusedRemove = document.activeElement?.dataset.pluginRemove;
    const keyFocus = ['.settings-latex-record', '.settings-latex-reset'].find(selector => document.activeElement?.matches?.(selector));
    if (!pluginCatalog.plugins.some(plugin => plugin.id === 'latex' && plugin.active)) cancelLatexCapture();
    let nextFocus;
    pluginList.replaceChildren(...pluginCatalog.plugins.map(plugin => {
      const user = plugin.source === 'user';
      const sourceLabel = user ? '自制插件' : plugin.source === 'community' ? '社区插件' : '官方插件';
      const status = plugin.error
        ? (user && plugin.active ? '更新失败，旧版仍在运行' : '加载失败')
        : (plugin.active ? '已启用' : '已停用');
      const title = t(plugin.title);
      const filename = plugin.id + '.mjs';
      const label = user ? (title === plugin.id ? filename : title + ' (' + filename + ')') : title;
      const detail = el('p', { text: t(plugin.description), id: 'plugin-description-' + plugin.id });
      const toggle = el('button', {
        type: 'button', class: 'settings-switch sp-switch', role: 'switch', disabled: pluginRemote || pluginPending.has(plugin.id),
        'aria-label': label, 'aria-describedby': detail.id, 'aria-checked': String(plugin.enabled)
      }, [el('span')]);
      toggle.dataset.pluginSwitch = plugin.id;
      toggle.onclick = () => togglePlugin(plugin, toggle);
      if (focused === plugin.id) nextFocus = toggle;
      const copy = el('div', { class: 'settings-text' }, [
        el('h3', { class: user && title === plugin.id ? 'sp-mono' : null, text: user && title === plugin.id ? filename : title }),
        user && title !== plugin.id ? el('p', { class: 'sp-mono', text: filename }) : null,
        el('p', { class: 'settings-plugin-status', text: t(sourceLabel) + ' · ' + t(status) }),
        detail
      ]);
      if (plugin.error) copy.append(el('p', { class: 'settings-plugin-error', text: notice(plugin.error) }));
      if (plugin.id === 'latex' && plugin.active && latexKeys) copy.append(latexKeyControls());
      const actions = el('div', { class: 'settings-plugin-row-actions' }, [toggle]);
      if (user && !pluginRemote) {
        const remove = el('button', {
          type: 'button', class: 'secondary-button sp-btn sp-btn-ghost', text: t('移除'),
          'aria-label': t('移除「{name}」', { name: filename }), disabled: userPluginBusy || pluginPending.has(plugin.id)
        });
        remove.dataset.pluginRemove = plugin.id;
        remove.onclick = () => confirmUserPlugin(t('移除「{name}」', { name: filename }),
          t('此操作将从用户插件文件夹删除此插件文件。'), '移除', () =>
            manageUserPlugin(() => api('/plugins/user/' + encodeURIComponent(plugin.id), 'DELETE'), '插件已移除。'));
        if (focusedRemove === plugin.id) nextFocus = remove;
        actions.prepend(remove);
      } else if (!pluginRemote && ['official', 'community'].includes(plugin.source)) {
        // Only Workshop packages are removable. Built-in switches have no source.
        const name = t('卸载「{name}」', { name: title });
        const remove = el('button', {
          type: 'button', class: 'secondary-button sp-btn sp-btn-ghost', text: t('卸载'),
          'aria-label': name, disabled: pluginPending.has(plugin.id)
        });
        remove.dataset.pluginRemove = plugin.id;
        remove.onclick = () => confirmUserPlugin(name, t('卸载后可在创意工坊重新安装。'), '卸载', async () => {
          await api('/workshop/' + encodeURIComponent(plugin.id), 'DELETE');
          await refreshPlugins();
        });
        if (focusedRemove === plugin.id) nextFocus = remove;
        actions.prepend(remove);
      }
      return el('div', { class: 'settings-row settings-plugin-row' }, [copy, actions]);
    }));
    updateLatexKeyControls();
    (nextFocus || (keyFocus && pluginList.querySelector(keyFocus)))?.focus();
  }

  function showPluginCatalog(catalog) {
    if (pluginCatalog && catalog.version < pluginCatalog.version) return;
    pluginCatalog = catalog;
    pluginStatus(pluginRemote ? t('请在电脑端管理插件。') :
      catalog.plugins.length ? '' : t('暂无官方可选插件。'));
    renderPlugins();
  }

  async function refreshPlugins() {
    const revision = ++pluginRefresh;
    if (!pluginCatalog) pluginStatus(t('正在加载插件…'));
    try {
      const catalog = await api('/plugins/catalog');
      if (revision === pluginRefresh) showPluginCatalog(catalog);
    } catch (error) {
      if (revision === pluginRefresh) pluginStatus(notice(error.message));
    }
  }

  async function togglePlugin(plugin, toggle) {
    const enabled = !plugin.enabled;
    if (enabled && plugin.needsConfirmation) {
      confirmUserPlugin(t('启用「{name}」', { name: plugin.id + '.mjs' }), userPluginRisk(), '启用',
        () => savePluginToggle(plugin, toggle, enabled, true));
      return;
    }
    await savePluginToggle(plugin, toggle, enabled);
  }

  async function savePluginToggle(plugin, toggle, enabled, confirmed = false) {
    if (plugin.source === 'user') userPluginStatus('');
    pluginPending.add(plugin.id);
    if (plugin.id === 'latex' && !enabled) {
      cancelLatexCapture();
      for (const button of pluginList.querySelectorAll('.settings-latex-keys button')) button.disabled = true;
    }
    toggle.disabled = true;
    toggle.setAttribute('aria-checked', String(enabled));
    try {
      const result = await api('/plugins/' + encodeURIComponent(plugin.id), 'PATCH', confirmed ? { enabled, confirmed } : { enabled });
      if (plugin.id === 'voice-input') globalThis.StarportVoiceSettings?.pluginChanged?.();
      await applyPluginChange(result);
      const updated = result.catalog.plugins.find(entry => entry.id === plugin.id);
      if (enabled && updated?.error) toast(updated.error);
      else toast(enabled ? '已启用「{name}」' : '已停用「{name}」', { name: t(plugin.title) });
    } catch (error) {
      toggle.setAttribute('aria-checked', String(plugin.enabled));
      if (plugin.source === 'user') await refreshPlugins();
      if (confirmed) throw error;
      toast(error.message);
    } finally {
      pluginPending.delete(plugin.id);
      renderPlugins();
      if (dialog.open && current === 'plugins' &&
          (!document.activeElement || document.activeElement === document.body || document.activeElement === toggle)) {
        pluginList.querySelector('[data-plugin-switch="' + plugin.id + '"]')?.focus();
      }
    }
  }

  if (pluginList) {
    globalThis.StarportPluginSlots?.onChange(manifest => {
      if (manifest?.plugins && !manifest.plugins.some(plugin => plugin.id === 'latex')) cancelLatexCapture();
      if (dialog.open && current === 'plugins') void refreshPlugins();
    });
    globalThis.window?.addEventListener('starport-language-changed', () => {
      if (userPluginNote) userPluginStatus(userPluginMessage, userPluginFailures);
      if (pluginCatalog && dialog.open && current === 'plugins') showPluginCatalog(pluginCatalog);
    });
  }

  function select(name, focus = false, pluginView = 'manage') {
    if (name !== current) {
      if (current === 'plugins' && userPluginNote) userPluginStatus('');
      cancelLatexCapture();
      capturingWorldAction = null;
      setWorldKeyStatus('');
      latexKeyStatus = '';
    }
    current = tabs.some(tab => tab.dataset.settingsTab === name) ? name : 'general';
    for (const tab of tabs) {
      const active = tab.dataset.settingsTab === current;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
      if (active && focus) tab.focus();
    }
    if (current === 'model-manager') globalThis.StarportModelManager?.show();
    else globalThis.StarportModelManager?.hide();
    if (current === 'connections') renderConnections();
    if (current === 'notifications') globalThis.StarportNotifications?.render();
    if (current === 'memory') globalThis.StarportMemory?.settings().catch(error => toast(error.message));
    if (current === 'world') { renderWorldKeybinds(); skinCards.render(); }
    workflowActions.hidden = current !== 'workflows';
    if (current === 'workflows' && !done.form?.hasPendingChanges()) void globalThis.StarportWorkflows?.renderSettings();
    if (current === 'plugins') setPluginView(pluginView);
    else {
      dialog.classList.remove('browsing-workshop');
      globalThis.StarportWorkshop?.setVisible(false);
      setSettingsHeading('设置');
    }
    globalThis.StarportContextSettings?.showActions(current === 'context');
    if (current === 'context') void globalThis.StarportContextSettings?.load();
    dialog.querySelector('.settings-panels').scrollTop = 0;
  }
  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab.dataset.settingsTab));
    tab.addEventListener('keydown', event => {
      const index = tabs.indexOf(tab), step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      const target = step ? tabs[(index + step + tabs.length) % tabs.length] : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : null;
      if (!target) return;
      event.preventDefault();
      select(target.dataset.settingsTab, true);
    });
  }
  function open(name = current, focus = false, pluginView = 'manage') {
    if (!dialog.open) globalThis.StarportWorkshop?.setVisible(false);
    if (!dialog.open && done.form) {
      done.form.remove();
      workflowActions.replaceChildren();
    }
    select(name, false, pluginView);
    if (!dialog.open) dialog.showModal();
    if (focus && current === 'plugins' && pluginView === 'browse') document.getElementById('workshop-search')?.focus();
    else if (focus) tabs.find(tab => tab.dataset.settingsTab === current)?.focus();
    globalThis.StarportRuntime?.refresh();
  }
  async function refreshContextStatus() {
    if(contextChecking||!dialog.open)return;
    contextChecking=true;
    const status=document.getElementById('context-update-status');
    try{
      try {
        const settings = await api('/context/settings');
        if (!dialog.open) return;
        status.hidden = true;
        clearInterval(contextTimer);
        contextTimer = null;
        if (current === 'context') void globalThis.StarportContextSettings?.load(settings);
        return;
      } catch (error) {
        if (error.status !== 404 && !/没有这个接口|\(404\)/.test(error.message)) throw error;
      }
      const remote=document.querySelector?.('meta[name="starport-mobile-channel"]')?.content==='1';
      const [live,health,pending]=await Promise.all([
        api('/live'),remote?null:fetch('/health',{cache:'no-store'}).then(r=>r.json()),
        remote?null:
          fetch('/runtime-update-'+(location.port||'80')+'.json',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null)
      ]);
      const queued=pending&&pending.serverPid===health?.pid&&Date.now()-Date.parse(pending.at)<25000&&['waiting-for-idle','restarting'].includes(pending.state);
      const busy=live.active?.length||0;
      status.textContent=queued
        ? t('后台待更新：还有 {count} 个对话任务。所有对话和工作流结束后会自动更新，无需反复关闭窗口。',{count:busy})
        : busy?t('后台仍是旧版本，还有 {count} 个对话任务在运行。关闭窗口不会停止后台任务；请在任务结束后从桌面图标打开星港。',{count:busy})
        : t('后台仍是旧版本。请从桌面图标重新打开星港，启动器会检查并加载更新。');
    }catch(error){status.textContent=t('正在等待后台更新，稍后会自动重新检查。');}
    finally{contextChecking=false;}
  }
  function contextUnavailable(){
    const status=document.getElementById('context-update-status');
    status.hidden=false;status.textContent=t('正在检查后台更新状态…');
    if (contextTimer) return;
    contextTimer=setInterval(refreshContextStatus,3000);
    void refreshContextStatus();
  }
  return { open, select, contextUnavailable, get tab() { return current; } };
})();
