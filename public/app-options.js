'use strict';

// The right panel's tool tab: which tool a chat uses, its options, and the model and
// thinking-level fields; also the tool cards on the welcome page and the connection list in Settings.

const customModels = new Map();
const modelWorkspace = () => state.chat?.workspace || state.workspace || '';
let watchOptions, watchedOptions;

const modelDraftKey = () => JSON.stringify([state.chat?.id || 'new', currentId()]);
const modelValue = model => (model.provider ? JSON.stringify([model.provider, model.id]) : model.id);

function isPackedHarnessField(p, field) {
  if (!p || !field) return false;
  if (p.id === 'antigravity' && ['permissionMode', 'agent', 'sandbox'].includes(field.key)) return true;
  if (p.id === 'codex' && field.key === 'permissionMode') return true;
  if (p.id === 'claude' && field.key === 'worktree') return true;
  if (p.id === 'deepseek' && field.key === 'provider') return true;
  return false;
}

function providerSavedOptions(p) {
  return providerOptionValues(p);
}

function renderWelcome() {
  globalThis.StarportAgentsRoom?.renderWelcomeCompanions($('#welcome-providers'));
  globalThis.StarportUserProfile?.syncWelcomeHint?.();
}

function resolveProviderById(id) {
  if (typeof provider === 'function') return provider(id);
  if (typeof currentId === 'function' && id === currentId() && typeof currentProvider === 'function') return currentProvider();
  return (state.providers || []).find(item => item.id === id) || null;
}

const queueTargetPrefix = 'starport-queue-target-';
const queueTargets = new Map();
const finishingQueueTargets = new Map();
const queueTargetRetryAt = new Map();

function queueTargetFor(chatId) {
  if (!chatId) return null;
  if (!queueTargets.has(chatId)) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(queueTargetPrefix + chatId)); } catch {}
    if (saved?.chatId === chatId) queueTargets.set(chatId, saved);
  }
  return queueTargets.get(chatId) || null;
}

function storeQueueTarget(chatId, target) {
  if (target) queueTargets.set(chatId, target);
  else queueTargets.delete(chatId);
  if (state.chat?.id === chatId) state.queueTarget = target;
  try {
    if (target) localStorage.setItem(queueTargetPrefix + chatId, JSON.stringify(target));
    else localStorage.removeItem(queueTargetPrefix + chatId);
  } catch {}
}

function forgetQueueTarget(chatId) {
  queueTargetRetryAt.delete(chatId);
  storeQueueTarget(chatId, null);
}

function pruneQueueTargets(chats) {
  const listed = new Set(chats.map(chat => chat.id));
  const remembered = new Set(queueTargets.keys());
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(queueTargetPrefix)) remembered.add(key.slice(queueTargetPrefix.length));
  }
  for (const id of remembered) {
    if (!listed.has(id) && !queueTargetFor(id)?.outsideList) forgetQueueTarget(id);
  }
}

function queueTargetShouldDefer() {
  const id = state.chat?.id;
  const W = globalThis.StarportWorkflows;
  return !!id && (state.run || state.collabRunning || state.workflowRunning || state.cachedChat ||
    W?.status === 'loading' || W?.chatBusy?.(id) || W?.collabRunning?.(id) || finishingQueueTargets.has(id));
}

function chatCompanionBinding(chatId) {
  return globalThis.StarportAgentsRoom?.worldMeta?.chatCompanions?.[chatId] ?? null;
}

function setQueueTarget(providerId, { companionId = undefined, gearId = undefined, options = undefined, dirty = true } = {}) {
  const chat = state.chat;
  if (!chat?.id) return null;
  const prev = queueTargetFor(chat.id);
  const nextProvider = providerId || prev?.provider || chat.provider;
  const sameProvider = (prev?.provider || chat.provider) === nextProvider;
  const nextOptions = { ...(prev?.options || {}) };
  if (options && typeof options === 'object') nextOptions[nextProvider] = { ...options };
  const bound = globalThis.StarportWorkflows?.status === 'loading' ? undefined : chatCompanionBinding(chat.id);
  const nextCompanionId = companionId !== undefined ? companionId :
    sameProvider ? prev ? prev.companionId : bound : null;
  const target = {
    chatId: chat.id,
    ...(chat.options?.desk || (chat.world_visible === 1 && chat.project_bound === 0) ? { outsideList: true } : {}),
    baseProvider: prev?.baseProvider ?? chat.provider,
    baseCompanionId: prev ? prev.baseCompanionId : bound,
    provider: nextProvider,
    companionId: nextCompanionId,
    gearId: gearId !== undefined ? gearId : nextCompanionId && prev?.companionId === nextCompanionId ? prev.gearId : null,
    options: nextOptions,
    dirty
  };
  queueTargetRetryAt.delete(chat.id);
  storeQueueTarget(chat.id, target);
  return target;
}

function markQueueTargetSent(target, row) {
  if (!target || !row?.id || queueTargetFor(target.chatId) !== target) return;
  storeQueueTarget(target.chatId, { ...target, dirty: false, queueIds: [...new Set([...(target.queueIds || []), row.id])] });
}

function restoreDeletedQueueTarget(chatId, rowId) {
  const target = queueTargetFor(chatId);
  if (!target?.queueIds?.includes(rowId)) return;
  const queueIds = target.queueIds.filter(id => id !== rowId);
  storeQueueTarget(chatId, { ...target, dirty: !queueIds.length, queueIds });
}

const queueBlocksTarget = (rows, pending, forSend) => rows?.some(row =>
  ['queued', 'dispatching'].includes(row.state) ||
  (pending.queueIds?.includes(row.id) && !(forSend && row.state === 'held')));

function finishQueueTarget({ forSend = false } = {}) {
  const pending = state.queueTarget;
  const W = globalThis.StarportWorkflows;
  const room = globalThis.StarportAgentsRoom;
  const id = pending?.chatId;
  const idle = () => state.chat?.id === id && !state.cachedChat && !state.run &&
    !state.collabRunning && !state.workflowRunning && !W?.chatBusy?.(id) && !W?.collabRunning?.(id) &&
    !queueBlocksTarget(state.queue, pending, forSend);
  const sending = () => typeof sendingMessage !== 'undefined' && sendingMessage;
  if (!id) return;
  if (finishingQueueTargets.has(id)) return finishingQueueTargets.get(id);
  if (!idle() || !W || (!forSend && (sending() || W.status !== 'ready' ||
    (queueTargetRetryAt.get(id) || 0) > Date.now()))) return;
  const current = () => queueTargetFor(id) === pending;
  const discard = () => { if (current()) forgetQueueTarget(id); };
  const job = Promise.resolve().then(async () => {
    await saveChain.catch(() => {});
    if (!idle() || !current()) return;
    // The previous view or a queue dispatch may have changed either half of the binding.
    const [snapshot, loaded] = await Promise.all([api('/chats/' + id + '?paged=1'), W.load({ fresh: true })]);
    if (!loaded || !idle() || !current() || snapshot.run || queueBlocksTarget(snapshot.queue, pending, forSend)) return;
    const chat = snapshot.chat;
    const bound = chatCompanionBinding(id);
    const sendingPastHeld = forSend && snapshot.queue?.some(row => row.state === 'held' && pending.queueIds?.includes(row.id));
    if ((!pending.dirty && !sendingPastHeld) || chat.provider !== pending.baseProvider ||
      (pending.baseCompanionId !== undefined && bound !== pending.baseCompanionId)) {
      discard();
      if (state.chat?.id === id && chat.provider !== state.chat.provider) Object.assign(state.chat, { provider: chat.provider, options: chat.options });
      return;
    }
    const comp = pending.companionId && W.companion(pending.companionId);
    const gear = pending.gearId && comp?.gears?.find(item => item.id === pending.gearId);
    const expectedProvider = gear ? gear.provider || comp.provider : comp?.provider;
    if ((pending.companionId && (!comp || expectedProvider !== pending.provider)) || (pending.gearId && !gear)) {
      discard();
      return;
    }
    const rebase = (field, value) => {
      const latest = queueTargetFor(id);
      if (latest && latest[field] === pending[field]) {
        latest[field] = value;
        storeQueueTarget(id, latest);
      }
    };
    if (pending.companionId && pending.gearId) {
      await room.bindChatCompanionOnServer(id, pending.companionId, pending.gearId, pending.options?.[pending.provider]);
      rebase('baseCompanionId', pending.companionId);
      rebase('baseProvider', pending.provider);
      discard();
      return;
    }
    if (pending.companionId !== undefined && pending.companionId !== bound) {
      await room.bindChatCompanionOnServer(id, pending.companionId);
      rebase('baseCompanionId', pending.companionId);
      if (!current()) return;
    }
    const options = pending.options?.[pending.provider];
    if (pending.provider !== chat.provider || options) {
      const saved = await api('/chats/' + id, 'PATCH', { provider: pending.provider,
        ...(options ? { options, rememberPermissions: false } : {}) });
      rebase('baseProvider', saved.provider);
      if (state.chat?.id === id) Object.assign(state.chat, { provider: saved.provider, options: saved.options });
    }
    discard();
  }).catch(error => {
    if (error.status === 404) discard();
    else queueTargetRetryAt.set(id, Date.now() + 3000);
    throw error;
  }).finally(() => {
    finishingQueueTargets.delete(id);
    if (state.chat?.id === id && !current()) {
      renderFeatures();
      renderRun();
    }
  });
  finishingQueueTargets.set(id, job);
  if (!forSend) job.catch(error => {
    if (!sending() && error.status !== 404 && state.chat?.id === id) toast(error.message);
  });
  return job;
}

async function flushQueueTargetBeforeSend(chatId) {
  await finishingQueueTargets.get(chatId);
  while (state.chat?.id === chatId && state.queueTarget?.chatId === chatId) {
    const pending = state.queueTarget;
    await finishQueueTarget({ forSend: true });
    if (state.chat?.id === chatId && state.queueTarget === pending) throw new Error(t('档位正在保存，请稍后再试'));
  }
}

function saveOptions(p, updated) {
  const previous = opts(p.id);
  const changes = Object.fromEntries(Object.entries(updated).filter(([key, value]) =>
    key !== 'fastMode' && previous[key] !== value));
  if (!Object.keys(changes).length) return;
  if (queueTargetShouldDefer()) {
    setQueueTarget(p.id, { options: { ...previous, ...changes }, dirty: true });
    if (typeof renderRun === 'function') renderRun();
    return;
  }
  if (state.chat) {
    state.chat.options[p.id] = { ...state.chat.options[p.id], ...changes };
    queueSave({ options: changes });
  } else {
    if (state.providerPreferencesReady && !state.partialProviderPermissions) {
      const rejected = Object.keys(permissionEdits(p.id, changes));
      for (const key of rejected) delete changes[key];
      if (rejected.length) {
        toast('当前星港后台仍是旧版本，请先重启星港');
        if (!Object.keys(changes).length) { renderFeatures(); return; }
        queueMicrotask(() => renderFeatures());
      }
    }
    state.options[p.id] = { ...state.options[p.id], ...changes };
    rememberDraftPermissions(p.id, changes);
  }
  globalThis.StarportContext?.render();
}

function saveDirectFastMode(p, input) {
  const chatId = state.chat?.id;
  const draftOptions = state.chat ? null : state.options;
  const inView = () => state.chat?.id === chatId && currentId() === p.id;
  const reset = () => {
    if (inView()) input.checked = opts(p.id).fastMode === true;
  };
  if (!state.partialProviderPermissions) {
    reset();
    toast('当前星港后台仍是旧版本，请先重启星港');
    return;
  }
  const fastMode = input.checked;
  const previousTarget = queueTargetFor(chatId);
  const target = queueTargetShouldDefer() ? setQueueTarget(p.id, { options: { ...opts(), fastMode } }) : null;
  if (target && typeof renderRun === 'function') renderRun();
  const pending = Promise.all([saveChain.catch(() => {}), preferenceChain.catch(() => {})]).then(async () => {
    const saved = await api('/providers/' + p.id + '/permissions', 'PATCH', { fastMode, partial: true });
    state.providerPermissions[p.id] = saved;
    if (!chatId && !state.chat && draftOptions === state.options && draftOptions[p.id]) {
      draftOptions[p.id] = { ...draftOptions[p.id], fastMode };
    }
    if (target || !inView()) return;
    if (queueTargetShouldDefer()) {
      setQueueTarget(p.id, { options: { ...opts(), fastMode }, dirty: true });
      if (typeof renderRun === 'function') renderRun();
    } else if (state.chat) {
      state.chat.options[p.id] = { ...state.chat.options[p.id], fastMode };
    }
  }).catch(error => {
    if (target && queueTargetFor(chatId) === target) storeQueueTarget(chatId, previousTarget);
    reset();
    toast(error.message);
  });
  saveChain = preferenceChain = pending;
  return pending;
}

const sharedCatalog = globalThis.StarportProviderCatalog;
const invalidateOptionModels = provider => sharedCatalog.invalidate(provider);
function peekProviderModels(providerId) {
  return sharedCatalog.peek(providerId, modelWorkspace());
}

async function fetchProviderModels(providerId, refresh = false, reopen = false) {
  if (!resolveProviderById(providerId)) return null;
  return sharedCatalog.fetch(providerId, modelWorkspace(), api, refresh, reopen);
}
globalThis.StarportModelCatalog = { fetch: fetchProviderModels, peek: peekProviderModels };

const currentModelCatalog = ({ provider, workspace, data }) =>
  workspace === modelWorkspace() && !!data && data === peekProviderModels(provider);

document.addEventListener('starport-model-catalog', ({ detail }) => {
  if (!currentModelCatalog(detail)) return;
  const p = resolveProviderById(detail.provider);
  const { runtimeId, verification } = detail.data;
  if (p && runtimeId && !detail.data.loading) {
    if (p.runtimeId && p.runtimeId !== runtimeId) {
      p.error = '';
      p.version = '';
      p.statusLabel = '连接待验证';
    }
    p.runtimeId = runtimeId;
    p.verification = verification || null;
    refreshConnectionStatus(p);
  }
  globalThis.StarportAgentsRoom?.scheduleRender();
  if (detail.provider !== currentId()) return;
  renderModelField();
  renderEffortField();
  renderNativePermissionChoices();
  globalThis.StarportPermissions?.render();
});

function fetchModels(force = false, reopen = false) {
  const id = currentId(), workspace = modelWorkspace();
  const key = JSON.stringify([id, workspace]);
  if (!id) return null;
  if (watchedOptions !== key) {
    watchOptions?.();
    watchedOptions = key;
    watchOptions = sharedCatalog.watch(id, workspace, api, () => {}, () => true);
  }
  return fetchProviderModels(id, force, reopen);
}

const optionsPanel = $('#features');
if (optionsPanel && typeof MutationObserver === 'function') {
  const isOpen = () => optionsPanel.classList.contains('open') ||
    (!globalThis.matchMedia('(max-width: 950px)').matches && !optionsPanel.classList.contains('closed'));
  let wasOpen = isOpen();
  new MutationObserver(() => {
    const open = isOpen();
    if (open && !wasOpen) fetchModels(false, true);
    wasOpen = open;
  }).observe(optionsPanel, { attributes: true, attributeFilter: ['class'] });
}

function renderNativePermissionChoices() {
  const choices = peekProviderModels(currentId())?.permissionModes;
  const input = $('#option-permissionMode');
  if (!input) return;
  for (const option of input.options) option.disabled = Array.isArray(choices) && !!option.value && !choices.includes(option.value);
}

function renderModelField() {
  const root = $('#model-field');
  const p = currentProvider();
  if (!root || !p) return;
  const focused = root.contains(document.activeElement) ? document.activeElement : null;
  const caret = focused?.id === 'custom-model' ? [focused.selectionStart, focused.selectionEnd] : null;
  const data = peekProviderModels(currentId());
  const models = data?.models || [];
  const values = opts();
  const updateSpeedHint = model => {
    const hint = $('#option-fastMode-hint');
    if (hint) hint.textContent = globalThis.StarportUI.fastModeDescription(p.id, models, model, { global: true });
  };
  updateSpeedHint(values.model);
  const draftKey = modelDraftKey();
  const selected = models.find(m => m.id === values.model && (!m.provider || m.provider === values.provider));
  const custom = customModels.has(draftKey);

  const select = el(
    'select',
    {
      id: 'option-model',
      name: 'model'
    },
    [
      el('option', { value: '', text: t('请选择模型'), disabled: true }),
      ...models.map(m =>
        el('option', {
          value: modelValue(m),
          text: m.label + (m.provider ? ' · ' + (globalThis.StarportUI?.serviceName?.(m.provider) || m.provider) : ''),
          title: m.resolvedModel || m.id
        })
      ),
      values.model && !selected
        ? el('option', { value: '__saved__', text: values.model + ' · ' + t('当前设置') })
        : null,
      el('option', { value: '__custom__', text: t('自定义模型…') })
    ]
  );
  select.value = custom ? '__custom__' : selected ? modelValue(selected) : values.model ? '__saved__' : '';

  const refresh = el('button', {
    type: 'button',
    class: 'model-refresh',
    text: t(data?.loading ? '正在读取…' : '刷新列表'),
    disabled: !!data?.loading
  });
  refresh.onclick = () => {
    fetchModels(true);
    renderModelField();
    renderEffortField();
  };

  const headRow = el('div', { class: 'field-head-row' }, [
    el('label', { for: 'option-model', text: t('模型') }),
    refresh
  ]);

  const children = [headRow, select];
  if (custom) {
    const input = el('input', {
      id: 'custom-model',
      type: 'text',
      value: customModels.get(draftKey),
      placeholder: t('输入模型名称'),
      'aria-label': t('自定义模型'),
      maxlength: '500'
    });
    input.oninput = () => customModels.set(draftKey, input.value);
    input.onchange = () => {
      const next = { ...opts(), model: input.value.trim() };
      saveOptions(p, next);
      updateSpeedHint(next.model);
      globalThis.StarportAgentsRoom?.onPrimaryOptionsChanged?.(p.id, next);
      renderEffortField();
    };
    children.push(input);
    if (p.id === 'deepseek') {
      const channel = el('input', { type: 'text', value: values.provider || '', maxlength: '200',
        placeholder: t('模型服务'), 'aria-label': t('模型服务') });
      channel.onchange = () => saveOptions(p, { ...opts(), provider: channel.value.trim() });
      children.push(channel);
    }
  }
  if (!data?.loading && ['unavailable', 'manual', 'aliases'].includes(data?.source)) {
    children.push(
      el('small', {
        id: 'model-source',
        class: 'model-source',
        role: 'status',
        text: data.error ? (globalThis.StarportI18n?.notice(data.error) || data.error) : t({
          manual: '暂未取得模型列表，可刷新重试或手动输入模型 ID。',
          aliases: '未取得实际版本，暂显示模型别名；可点「刷新列表」重试。',
          unavailable: '暂未取得模型列表，可刷新重试或手动输入模型 ID。'
        }[data.source])
      })
    );
  }
  root.replaceChildren(...children);

  if (focused?.id) {
    const replacement = document.getElementById(focused.id);
    replacement?.focus({ preventScroll: true });
    if (caret && replacement) replacement.setSelectionRange(...caret);
  }

  select.onchange = () => {
    if (select.value === '__custom__') {
      customModels.set(draftKey, values.model);
      renderModelField();
      $('#custom-model').focus();
      return;
    }
    customModels.delete(draftKey);
    if (select.value === '__saved__') {
      renderModelField();
      return;
    }
    const chosen = models.find(m => modelValue(m) === select.value);
    const updated = { ...opts(), model: chosen?.id || '' };
    if (p.id === 'deepseek') updated.provider = chosen?.provider || '';
    saveOptions(p, updated);
    globalThis.StarportAgentsRoom?.onPrimaryOptionsChanged?.(p.id, updated);
    renderFeatures();
  };
}

function renderEffortField() {
  const root = $('#effort-field');
  const p = currentProvider();
  if (!root || !p) return;
  const focus = root.contains(document.activeElement);
  const data = peekProviderModels(currentId());
  const values = opts();
  const matchesModel = m =>
    (m.id === values.model || m.resolvedModel === values.model) && (!m.provider || m.provider === values.provider);
  const model = values.model ? data?.models?.find(matchesModel) || data?.hiddenModels?.find(matchesModel) : null;
  const capability = model?.effort || (currentId() === 'mcode' && values.model ? null : data?.effort);
  const choices = capability?.choices || [];
  const unavailable = !!values.effort && !choices.some(c => c.value === values.effort);

  const select = el(
    'select',
    {
      id: 'option-effort',
      name: 'effort',
      'aria-describedby': 'effort-status',
      'aria-invalid': String(unavailable && !data?.loading),
      disabled: !!data?.loading || (!choices.length && !values.effort)
    },
    [
      el('option', { value: '', text: t('跟随工具默认') }),
      ...choices.map(c =>
        el('option', {
          value: c.value,
          text:
            t(c.value === 'default' ? '模型默认' : c.label) +
            (c.value !== 'default' && c.value === capability.defaultLevel ? ' · ' + t('模型默认') : '') +
            (c.warning ? ' · ' + t(c.warning) : ''),
          title: c.description || c.label
        })
      ),
      unavailable
        ? el('option', { value: values.effort, text: values.effort + ' · ' + t('当前不可用'), disabled: true })
        : null
    ]
  );
  select.value = values.effort || '';

  const statusText = data?.loading
    ? '正在读取原生思考档位…'
    : unavailable
      ? '已选档位不适用于当前模型，请重新选择。'
      : !capability
        ? values.model
          ? '暂未取得此模型的档位，仅可跟随工具默认。'
          : '选择具体模型后，显示对应的思考档位。'
        : !choices.length
          ? '此模型不提供可调思考档位。'
          : '';

  const selected = choices.find(c => c.value === values.effort);
  const statusNode = el('small', {
    id: 'effort-status',
    class: 'effort-status' + (unavailable && !data?.loading ? ' error' : ''),
    role: 'status',
    text: statusText ? t(statusText) : ''
  });
  statusNode.hidden = !statusText;

  root.replaceChildren(
    el('label', { for: 'option-effort', text: t('思考强度') }),
    select,
    statusNode,
    ...(selected?.warning ? [el('small', { class: 'effort-warning', text: t(selected.warning) })] : [])
  );

  select.onchange = () => {
    const updated = { ...opts(), effort: select.value };
    saveOptions(p, updated);
    globalThis.StarportAgentsRoom?.onPrimaryOptionsChanged?.(p.id, updated);
    renderEffortField();
  };
  if (focus && !select.disabled) select.focus({ preventScroll: true });
}

function renderFeatures() {
  const p = globalThis.unselectedComposerTarget?.() ? null : currentProvider();
  const form = $('#provider-options');
  if (!p) {
    watchOptions?.();
    watchOptions = watchedOptions = null;
    delete form.dataset.provider;
    form.replaceChildren();
    $('#provider-note').textContent = '';
    globalThis.StarportAgentsRoom?.renderComposerProvider(null);
    globalThis.StarportComposer?.render();
    globalThis.StarportPermissions?.render();
    globalThis.StarportContext?.render();
    renderWelcome();
    globalThis.StarportAgentsRoom?.scheduleRender();
    return;
  }
  const values = opts();
  const restoreFastModeFocus = document.activeElement?.id === 'option-fastMode' && form.dataset.provider === p.id;
  form.dataset.provider = p.id;
  form.replaceChildren();

  for (const field of p.fields) {
    if (isPackedHarnessField(p, field)) continue;
    if (field.when && !Object.entries(field.when).every(([k, v]) => values[k] === v)) continue;
    if (field.key === 'model') {
      form.append(el('div', { id: 'model-field', class: 'model-field' }));
      continue;
    }
    if (field.key === 'effort') {
      form.append(el('div', { id: 'effort-field', class: 'effort-field' }));
      continue;
    }

    const displayLabel =
      field.key === 'permissionMode' && !p.fields.some(f => f.key === 'mode') ? '工作方式' : field.label;
    const label = el('label', { class: field.type === 'checkbox' ? 'checkbox' : '' });
    const id = 'option-' + field.key;
    let input;
    if (field.type === 'select') {
      input = el(
        'select',
        { id, name: field.key },
        field.choices.map(c => el('option', { value: c.value, text: t(c.label) }))
      );
      input.value = values[field.key];
    } else if (field.type === 'textarea') {
      input = el('textarea', {
        id,
        name: field.key,
        value: values[field.key],
        placeholder: t(field.placeholder || '')
      });
    } else {
      input = el('input', {
        id,
        name: field.key,
        type: field.type === 'checkbox' ? 'checkbox' : field.type === 'number' ? 'number' : 'text',
        value: values[field.key],
        placeholder: t(field.placeholder || '')
      });
    }
    input.disabled = false;
    if (field.type === 'number') input.min = '1';
    if (field.type === 'checkbox') {
      input.checked = !!values[field.key];
      label.append(input, t(displayLabel));
    } else {
      label.append(t(displayLabel), input);
    }

    const choiceHelp =
      field.type === 'select' && field.choices.some(choice => choice.description)
        ? el('small', {
            id: id + '-description',
            class: 'permission-summary',
            role: 'status',
            text: t(field.choices.find(choice => choice.value === input.value)?.description || '')
          })
        : null;
    if (choiceHelp) {
      input.setAttribute('aria-describedby', choiceHelp.id);
      label.append(choiceHelp);
    }

    input.onchange = () => {
      if (choiceHelp) {
        choiceHelp.textContent = t(field.choices.find(choice => choice.value === input.value)?.description || '');
      }
      const updated = {
        ...opts(),
        [field.key]: field.type === 'checkbox' ? input.checked : input.value
      };
      saveOptions(p, updated);
      globalThis.StarportAgentsRoom?.onPrimaryOptionsChanged?.(p.id, updated);
      if (field.key === 'mode') renderFeatures();
      else if (field.key === 'provider') {
        renderModelField();
        renderEffortField();
      }
    };
    form.append(label);
  }

  if (p.fastMode) {
    const { optionSwitch, fastModeDescription } = globalThis.StarportUI;
    const control = optionSwitch('快速模式', {
      id: 'option-fastMode',
      checked: values.fastMode === true,
      onchange: event => { if (event.isTrusted) return saveDirectFastMode(p, event.target); }
    }, fastModeDescription(p.id, peekProviderModels(p.id)?.models, values.model, { global: true }));
    form.append(control);
    if (restoreFastModeFocus) $('#option-fastMode').focus({ preventScroll: true });
  }

  if (!p.fields.length && !p.retired) {
    form.append(el('p', { class: 'muted', text: t('请选择模型') }));
  }
  $('#provider-note').textContent = p.custom ? customProviderNote(p) : t(p.notes);
  globalThis.StarportAgentsRoom?.renderComposerProvider(p);
  renderNativePermissionChoices();
  fetchModels();
  renderModelField();
  renderEffortField();
  globalThis.StarportComposer?.render();
  globalThis.StarportPermissions?.render();
  globalThis.StarportContext?.render();
  renderWelcome();
  globalThis.StarportAgentsRoom?.scheduleRender();
}

async function switchProvider(id) {
  if (queueTargetShouldDefer()) {
    setQueueTarget(id, { companionId: null, dirty: true });
    renderFeatures();
    renderRun();
    return;
  }
  if (state.run) {
    toast('请先停止当前执行，再切换工具。');
    return;
  }
  viewRevision++;
  if (state.chat) {
    const chatId = state.chat.id;
    state.chat.provider = id;
    const saved = await queueSave({ provider: id });
    if (state.chat?.id === chatId && state.chat.provider === id) state.chat.options = saved.options;
  } else {
    state.selected = id;
  }
  localStorage.setItem('hub-provider', id);
  renderFeatures();
  renderRun();
}

function connectionSummary(p) {
  if (!p.custom && !p.retired && globalThis.StarportSetup?.status) return StarportSetup.status(p);
  if (!p.installed || p.loggedIn === false || p.status === 'check-failed' || p.temporarilyUnavailable)
    return p.error || p.statusLabel;
  return p.verification ? p.verification.ok ? '最近一次对话成功' : p.verification.error || '最近一次调用失败'
    : p.error || p.statusLabel;
}

function refreshConnectionStatus(p) {
  const row = document.querySelector('.connection-item[data-provider="'+p.id+'"]');
  if (!row) return;
  const verified=p.verification;
  const status=row.querySelector('.status-text');
  status.textContent=notice(connectionSummary(p));
  status.classList.toggle('error',verified?.ok===false||!!p.error);
  row.querySelector('header small').textContent=p.version || (p.custom ? t(p.installed?'版本未知':'未安装') : '');
  globalThis.StarportSetup?.updateRow(row, p);
}

function renderConnections() {
  const root = $('#connection-list');
  root.replaceChildren();
  renderCustomAcpConnections();
  for (const p of state.providers.filter(item => !item.custom)) {
    const status = connectionSummary(p);
    const row = el('section', { class: 'connection-item', 'data-provider':p.id }, [
      el('header', {}, [
        StarportSetup.face(p),
        el('div', {class:'setup-description'}, [
          el('h3', {text:p.name}), el('small', {text:p.version || ''}),
          el('p', {class:'status-text',text:notice(status)})
        ])
      ])
    ]);
    StarportSetup.updateRow(row, p);
    root.append(row);
    sharedCatalog.watch(p.id, '', api, () => {}, () => row.isConnected && !root.closest('[hidden]') &&
      !!root.closest('dialog[open]'), status => {
      if (!status.details || !row.isConnected) return;
      const current = resolveProviderById(p.id);
      Object.assign(current, status.details, { verification: status.verification });
      refreshConnectionStatus(current);
    });
  }
}

function parseAcpArguments(raw) {
  const input = raw.trim();
  if (input.startsWith('[')) {
    let args;
    try { args = JSON.parse(input); } catch {}
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error(t('参数应为字符串数组'));
    return args;
  }
  const args = [];
  let quote = '', word = '', started = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === quote) quote = '';
    else if (!quote && (char === '"' || char === "'")) quote = char;
    else if (char === '\\' && input[i + 1] && input[i + 1] === quote) word += input[++i];
    else if (!quote && /\s/.test(char)) {
      if (started) args.push(word);
      word = '';
      started = false;
      continue;
    } else word += char;
    started = true;
  }
  if (quote) throw new Error(t('参数中的引号未闭合'));
  if (started) args.push(word);
  return args;
}

async function refreshCustomAcp(id) {
  sharedCatalog.invalidate(id);
  await Promise.all([refresh(), globalThis.StarportWorkflows?.load()]);
  renderCustomAcpConnections();
}

// Only the registry adds a localized prefix. Leave free-form notes and the editor untouched.
function customProviderNote(p) {
  const notes = p.notes || '';
  return p.registryId && notes.startsWith('来自 ACP 注册表') ? notice(notes) : notes;
}

function customAcpEditor(p, cancel) {
  const fields = {};
  const input = (key, label, value, attrs = {}) => {
    fields[key] = el('input', { name: key, value, ...attrs });
    return el('label', {}, [el('span', { 'data-i18n': label, text: t(label) }), fields[key]]);
  };
  const form = el('form', { class: 'custom-acp-form' }, [
    input('name', '名称', p?.name || '', { required: true, maxlength: 60 }),
    input('command', '程序路径或命令名', p?.configuredCommand || '', { required: true, maxlength: 2000, placeholder: 'node' }),
    input('args', 'ACP 启动参数', p ? JSON.stringify(p.acpArgs) : 'acp', { placeholder: '--acp --stdio · ["acp"]' }),
    el('details', { class: 'custom-acp-advanced' }, [
      el('summary', { 'data-i18n': '高级选项', text: t('高级选项') }),
      input('prefixArgs', '前置参数', JSON.stringify(p?.configuredPrefixArgs || []), { placeholder: '["path/to/bridge.mjs"]' }),
      input('source', '说明链接（可选）', p?.source || '', { type: 'url', placeholder: 'https://' }),
      input('notes', '说明（可选）', p?.notes || '', { maxlength: 400 })
    ])
  ]);
  const save = el('button', { type: 'submit', class: 'secondary-button', 'data-i18n': '保存并检查', text: t('保存并检查') });
  const error = el('p', { class: 'status-text error', role: 'alert', hidden: true });
  form.append(error, el('div', { class: 'custom-acp-actions' }, [
    save, cancel ? el('button', { type: 'button', class: 'secondary-button', onclick: cancel, text: t('取消') }) : null
  ]));
  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = true;
    error.hidden = true;
    try {
      const values = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
      for (const key of ['args', 'prefixArgs']) values[key] = parseAcpArguments(values[key]);
      const saved = await api(p ? '/providers/' + p.id : '/providers/custom', p ? 'PUT' : 'POST', values);
      if (cancel) cancel();
      await refreshCustomAcp(saved.id);
      $('#custom-acp-list').querySelector('[data-provider="' + saved.id + '"]')?.scrollIntoView({ block: 'nearest' });
      toast('已保存');
    } catch (e) {
      error.textContent = notice(e.message);
      error.hidden = false;
    } finally {
      save.disabled = false;
    }
  };
  return form;
}

function renderCustomAcpConnections() {
  const list = $('#custom-acp-list'), add = $('#add-custom-acp'), draft = $('#custom-acp-draft');
  if (!list || !add || !draft) return;
  add.onclick = () => {
    if (draft.firstElementChild) {
      draft.querySelector('[name=name]')?.focus();
      return;
    }
    draft.append(customAcpEditor(null, () => { draft.replaceChildren(); add.focus({ preventScroll: true }); }));
    draft.querySelector('[name=name]')?.focus();
  };
  const cards = state.providers.filter(p => p.custom).map(p => {
    const row = el('section', { class: 'connection-item custom-acp-item', 'data-provider': p.id }, [
      el('header', {}, [
        mark(p), el('h3', { text: p.name }), el('span', { class: 'custom-acp-tag', text: 'ACP' }),
        el('small', { text: p.version || t(p.installed ? '版本未知' : '未安装') })
      ]),
      el('p', { class: 'custom-acp-command' }, [el('code', { text:
        [p.configuredCommand, ...p.configuredPrefixArgs, ...p.acpArgs].map(arg =>
          !arg || /[\s"]/.test(arg) ? '"'+arg.replaceAll('"','\\"')+'"' : arg).join(' ')
      })]),
      el('p', { class: 'status-text', role: 'status' }),
      p.notes ? el('p', { class: 'muted', text: customProviderNote(p) }) : null,
      p.source ? el('a', { href: p.source, target: '_blank', rel: 'noopener noreferrer', text: t('查看接入说明') }) : null,
      el('details', {}, [el('summary', { text: t('编辑 ACP CLI') }), customAcpEditor(p)])
    ]);
    const remove = el('button', { type: 'button', class: 'secondary-button custom-acp-remove', text: t('删除'), onclick: async () => {
      await globalThis.StarportWorkflows?.load();
      const chats = state.chats.filter(chat => chat.provider === p.id).length;
      const workflowState = globalThis.StarportWorkflows?.data;
      const companions = new Set((workflowState?.companions || []).filter(companion =>
        companion.provider === p.id || companion.gears?.some(gear => gear.provider === p.id)).map(companion => companion.id));
      const counts = chats || companions.size ? ' ' + t('关联 {chats} 个对话、{companions} 位伙伴。', { chats, companions: companions.size }) : '';
      globalThis.StarportUI.confirmDialog({
        title: t('删除自定义 ACP CLI'), text: t('删除 {name}？历史记录仍可查看，请为相关对话和伙伴选择其他工具。', { name: p.name }) + counts,
        confirm: t('删除'), danger: true, action: async () => {
          await api('/providers/custom/' + p.id, 'DELETE');
          globalThis.StarportUI.closeDialog();
          await refreshCustomAcp(p.id);
          add.focus({ preventScroll: true });
        }
      });
    } });
    row.append(remove);
    return row;
  });
  list.replaceChildren(...cards);
  for (const p of state.providers.filter(item => item.custom)) {
    refreshConnectionStatus(p);
    const row = list.querySelector('[data-provider="' + p.id + '"]');
    sharedCatalog.watch(p.id, '', api, () => {}, () => row.isConnected && !!list.closest('dialog[open]') &&
      !list.closest('[hidden]'), status => {
      if (!status.details || !row.isConnected) return;
      const current = resolveProviderById(p.id);
      if (current) refreshConnectionStatus(Object.assign(current, status.details, { verification: status.verification }));
    });
  }
}

// --- ACP registry: one-click add for agents StarPort does not ship ---------------------------
let acpRegistryAdded = null;
let acpRegistryLoad = 0;
const acpKindLabel = { npx: 'npx', uvx: 'uvx', binary: '本机程序' };
const acpNeeds = {
  node: ['需要 Node.js', 'https://nodejs.org/'],
  uv: ['需要先安装 uv', 'https://docs.astral.sh/uv/getting-started/installation/']
};

function acpRegistryRow(agent, rerender) {
  const action = el('div', { class: 'acp-registry-action' });
  if (agent.addedAs) {
    action.append(el('span', { text: t('已添加') }));
  } else if (agent.ready) {
    const add = el('button', { type: 'button', class: 'secondary-button', text: t('添加') });
    const error = el('span', { class: 'status-text error', role: 'alert', hidden: true });
    add.onclick = async () => {
      const done = acpRegistryAdded;
      add.disabled = true;
      error.hidden = true;
      add.textContent = t('正在添加…');
      try {
        const saved = await api('/providers/acp-registry/' + agent.id, 'POST');
        await refreshCustomAcp(saved.id);
        toast('已添加 {name}', { name: saved.name || agent.name });
        // A different picker can own the dialog by the time this request finishes.
        if (done !== acpRegistryAdded || !$('#settings-dialog')?.open) return;
        acpRegistryAdded = null;
        if (done) {
          $('#settings-dialog')?.close();
          done(saved.id, saved.name || agent.name);
        } else rerender();
      } catch (e) {
        add.disabled = false;
        add.textContent = t('添加');
        error.textContent = notice(e.message);
        error.hidden = false;
      }
    };
    action.append(add, error);
  } else {
    const [label, href] = acpNeeds[agent.needs] || ['需先在本机安装', agent.website];
    action.append(el('span', { text: t(label) }));
    if (href) action.append(el('a', { href, target: '_blank', rel: 'noopener noreferrer', text: t(agent.needs === 'install' ? '去官网安装' : '安装说明') }));
  }
  // The install link already points at the website for tools that still need installing.
  const showSite = agent.website && (agent.ready || agent.addedAs || agent.needs !== 'install');
  return el('section', { class: 'acp-registry-item', 'data-registry-id': agent.id }, [
    el('h4', {}, [agent.name, el('span', { class: 'custom-acp-tag', text: t(acpKindLabel[agent.kind] || agent.kind) }),
      agent.version ? el('small', { text: 'v' + agent.version }) : null]),
    el('p', {}, [agent.description || '', ...(showSite ? [' ', el('a', { href: agent.website, target: '_blank', rel: 'noopener noreferrer', text: t('官网') })] : [])]),
    action
  ]);
}

async function openAcpRegistry({ refresh = false, focus = !refresh } = {}) {
  const panel = $('#acp-registry-panel');
  if (!panel) return;
  panel.hidden = false;
  const seq = ++acpRegistryLoad;
  const previousQuery = panel.querySelector('input[type=search]')?.value || '';
  const search = el('input', { type: 'search', value: previousQuery, placeholder: t('搜索名称或说明'), 'aria-label': t('搜索 ACP 注册表') });
  const reload = el('button', { type: 'button', class: 'secondary-button', text: t('刷新'), onclick: () => openAcpRegistry({ refresh: true }) });
  const close = el('button', { type: 'button', class: 'secondary-button', text: t('收起'), onclick: () => {
    panel.hidden = true;
    acpRegistryAdded = null;
    $('#open-acp-registry')?.focus({ preventScroll: true });
  } });
  const list = el('div', { class: 'acp-registry-list', role: 'list' }, [el('p', { class: 'muted', text: t('正在读取 ACP 注册表…') })]);
  const foot = el('p', { class: 'acp-registry-foot' });
  panel.replaceChildren(el('div', { class: 'acp-registry-toolbar' }, [search, reload, close]), list, foot);
  let data;
  try {
    data = await api('/providers/acp-registry' + (refresh ? '?refresh=1' : ''));
  } catch (e) {
    if (seq !== acpRegistryLoad) return;
    list.replaceChildren(el('p', { class: 'status-text error', role: 'alert', text: notice(e.message) }));
    return;
  }
  if (seq !== acpRegistryLoad) return;
  const draw = () => {
    const query = search.value.trim().toLowerCase();
    const shown = data.agents.filter(agent => !query ||
      [agent.name, agent.id, agent.description].some(value => value.toLowerCase().includes(query)));
    list.replaceChildren(...(shown.length ? shown.map(agent => acpRegistryRow(agent, () => openAcpRegistry())) :
      [el('p', { class: 'muted', text: t('没有匹配的工具') })]));
  };
  search.oninput = draw;
  draw();
  const when = new Date(data.fetchedAt).toLocaleString(i18n.language === 'en' ? 'en-US' : 'zh-CN');
  foot.textContent = data.stale
    ? t('暂时连不上 ACP 注册表，显示的是 {time} 的缓存。', { time: when })
    : t('数据来自 agentclientprotocol.com 的 ACP 注册表，已隐藏星港内置的工具。更新于 {time}。', { time: when });
  if (focus) search.focus({ preventScroll: true });
}

{
  const openButton = $('#open-acp-registry');
  if (openButton) openButton.onclick = () => {
    acpRegistryAdded = null;
    openAcpRegistry();
  };
  $('#settings-dialog')?.addEventListener?.('close', event => {
    if (!event.currentTarget.open) acpRegistryAdded = null;
  });
  // The panel is built from translated strings, so redraw it when the language changes.
  globalThis.addEventListener?.('starport-language-changed', () => {
    if ($('#acp-registry-panel')?.hidden === false) openAcpRegistry({ focus: false });
  });
}

// Used by provider dropdowns: open the registry and hand the new provider id back once added.
globalThis.StarportAddCli = ({ onAdded } = {}) => {
  globalThis.StarportSettings?.open('connections');
  acpRegistryAdded = onAdded || null;
  openAcpRegistry().then(() => $('#acp-registry-panel')?.scrollIntoView({ block: 'start' }));
};
