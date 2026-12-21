'use strict';
globalThis.StarportPermissions = (() => {
  const button = $('#composer-permission');
  let saving = false, origin = '';
  const scope = p => t('{provider} 全局权限', { provider: p.name });
  const profiles = p => p?.fields?.find(field => field.key === 'permissionMode')?.choices || [];
  const isDirectChat = () => (globalThis.StarportAgentsRoom?.composerMode?.() ?? 'chat') === 'chat';
  const close = focus => {
    if (button.getAttribute('aria-expanded') === 'true') globalThis.StarportUI.closeMenu(focus);
  };

  const selected = () => {
    if (globalThis.unselectedComposerTarget?.()) return null;
    const p = provider(currentId());
    if (!p || p.retired) return null;
    if (state.chat) return p;
    return isDraftModelReady(p) ? p : null;
  };

  function render() {
    const p = selected();
    const view = JSON.stringify([state.chat?.id, p?.id]);
    button.hidden = !isDirectChat() || !profiles(p).length;
    button.disabled = !!state.run || saving;
    const sandbox = $('#option-sandbox');
    if (sandbox) sandbox.disabled = !!state.run || saving;
    if (button.hidden || button.disabled || view !== origin) close(false);
    origin = view;
    if (button.hidden) return;
    const choices = profiles(p);
    const current = opts(p.id);
    const legacyReadonly = p.id === 'codex' && current.sandbox === 'read-only';
    const label = legacyReadonly ? '只读' : choices.find(choice => choice.value === current.permissionMode)?.label || '跟随工具默认';
    button.textContent = t(label);
    button.title = scope(p);
    button.setAttribute('aria-label', scope(p) + ' · ' + button.textContent);
  }

  async function save(p, changes) {
    if (!p || saving || !isDirectChat() || state.run || selected()?.id !== p.id) return;
    if (!state.partialProviderPermissions) {
      toast('当前星港后台仍是旧版本，请先重启星港');
      return;
    }
    saving = true;
    render();
    const sandboxEdit = p.id === 'antigravity' && Object.hasOwn(changes, 'sandbox');
    const previous = Promise.allSettled([saveChain, preferenceChain]);
    const pending = previous.then(async () => {
      const saved = await api('/providers/' + encodeURIComponent(p.id) + '/permissions', 'PATCH',
        { ...changes, partial: true, applyToChats: true });
      state.providerPermissions[p.id] = saved;
      const defaults = globalThis.StarportWorkflows?.data?.permissionDefaults;
      if (defaults) defaults[p.id] = saved;
      const patch = Object.fromEntries(Object.keys(changes).filter(key => Object.hasOwn(saved, key)).map(key => [key, saved[key]]));
      if (!sandboxEdit && state.chat && !state.chat.options?.desk && (state.chat.provider === p.id || state.chat.options?.[p.id])) {
        state.chat.options ??= {};
        state.chat.options[p.id] = { ...state.chat.options[p.id], ...patch };
      }
      state.options[p.id] = { ...state.options[p.id], ...patch };
      const queue = activeQueueTarget();
      if (queue?.provider === p.id && queue.options?.[p.id])
        storeQueueTarget(queue.chatId, { ...queue, options: { ...queue.options, [p.id]: { ...queue.options[p.id], ...patch } } });
      renderFeatures();
      toast('权限已更新，下一条消息生效');
      return true;
    }).catch(error => toast(error.message));
    saveChain = preferenceChain = pending;
    try {
      if (await pending && sandboxEdit && state.chat) await refresh();
    }
    catch (error) { toast(error.message); }
    finally { saving = false; render(); }
  }

  function permissionItems(p) {
    const choices = profiles(p);
    const current = opts(p.id);
    const native = peekProviderModels(p.id)?.permissionModes;
    const legacyReadonly = p.id === 'codex' && current.sandbox === 'read-only';
    const items = choices.map(choice => ({
      label: t(choice.label), value: choice.value, role: 'menuitemradio', className: 'permission-menu-choice',
      checked: !legacyReadonly && (current.permissionMode ?? p.fields.find(field => field.key === 'permissionMode').default) === choice.value,
      title: p.id === 'codex' && choice.value === 'auto-review' && p.nativeAutoReview === false
        ? t('本机 Codex 暂不支持自动审核，请更新后重试或选择请求批准') : t(choice.description || ''),
      disabled: (p.id === 'codex' && choice.value === 'auto-review' && p.nativeAutoReview === false) ||
        (Array.isArray(native) && !!choice.value && !native.includes(choice.value)),
      action: () => {
        if (!legacyReadonly && choice.value === current.permissionMode) return;
        const changes = { permissionMode: choice.value };
        if (p.id === 'codex') changes.sandbox = choice.value === 'full-access' ? 'danger-full-access' : 'workspace-write';
        return save(p, changes);
      }
    }));
    if (p.id === 'antigravity') items.push('-', {
      label: t('启用终端沙箱'), value: 'sandbox', role: 'menuitemcheckbox', className: 'permission-menu-switch',
      title: t('此开关会写入 Antigravity CLI 的用户级设置。'),
      checked: !!current.sandbox, action: () => save(p, { sandbox: !current.sandbox })
    });
    return items;
  }

  function open() {
    const p = selected();
    if (!profiles(p).length || !isDirectChat() || state.run || saving) return;
    globalThis.StarportUI.menu(button, permissionItems(p), 'permission-menu', { heading: scope(p), above: true });
  }

  button.onclick = open;
  render();
  return { render, open, get busy() { return saving; } };
})();
