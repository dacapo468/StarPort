'use strict';

// Wires the page up and opens the first view. Loaded last of the app-*.js files.

// Live changes arrive in bursts: a full refresh waits for a quiet moment, and streamed text is
// drawn at most every 80 ms until the run ends. A refresh about other chats only (a companion's
// desk starting, a chat changed elsewhere) rereads the chat list, not the open conversation.
let refreshTimer;
let refreshChat = false;
let renderTimer;

function refreshMessageDatesAtMidnight() {
  const next = new Date();
  next.setHours(24,0,0,0);
  setTimeout(() => {
    renderMessages({stickToBottom:false});
    refreshMessageDatesAtMidnight();
  },next.getTime()-Date.now()+50);
}
runWorkbenchStep('message dates', refreshMessageDatesAtMidnight);

function connectEvents() {
  const mobile = globalThis.StarportMobileOffline;
  let cacheTimer;
  let redrawOnReveal = false;
  let refreshOnReveal = false;
  const mainCovered = () => !!globalThis.StarportWorldDock?.coversMainView;
  const quiet = error => {
    if (!state.loaded) showWorkbenchLoadError(error);
    else if (!error.network && !mobile?.revoked) toast(error.message);
  };
  const sync = async ({current}) => {
    window.StarportMobileBoot?.stage(4);
    const drafts = globalThis.StarportDrafts;
    const [metadata] = await Promise.all([drafts?.configureClock(), (async () => {
      for (let attempt = 0; attempt < 3 && current(); attempt++) {
        const result = await refresh({ reportSuperseded: true });
        if (result === true) return;
        if (result === 'superseded' && state.loaded) {
          // A newer push or view already won. The successful read still confirmed reachability.
          liveSync?.reconcile();
          return;
        }
        await liveSync?.reconcile();
      }
      if (current()) throw Object.assign(new Error('Conversation refresh was superseded'), { syncFailure: true });
    })()]);
    if (!current() || mobile.revoked) return;
    drafts?.followLanguage(metadata?.language);
    if (!workbenchSelectionRestored) {
      await restoreSelection(metadata?.lastChatId, current, true);
      if (!current() || mobile.revoked) return;
      workbenchSelectionRestored = true;
    }
    if (current()) await drafts?.pull(state.chat?.id).catch(error => { if (error.status !== 404) throw error; });
    if (current()) drafts?.flushAll();
  };
  const retry = () => liveSync?.reconnect(true, true);
  mobile?.configure({
    t, api, feedback: toast, dismissFeedback: message => {
      if (lastToast?.text !== message) return;
      clearTimeout(toastTimer);
      $('#toast').hidden = true;
      lastToast = null;
    }, chatId: () => state.chat?.id, hasChat: id => state.chats.some(chat => chat.id === id), retry,
    confirmed: (chatId, submission) => globalThis.StarportWorkRequests?.accepted?.(chatId, submission),
    delivered: (chatId, data) => {
      liveSync?.receive({ chatId, queue: data.queue, queueVersion: data.queueVersion,
        queuePaused: data.queuePaused, queuePauseReason: data.queuePauseReason, message: data.user });
      liveSync?.reconcile();
    }
  });
  if (mobile) window.StarportMobileNetwork = {
    onChange: () => liveSync?.reconnect(),
    restoreChat(id) {
      if (!/^[\w-]{1,100}$/.test(id) || mobile.revoked) return;
      window.StarportStartingChat = id;
      state.selectedId = id;
      localStorage.setItem('hub-chat', id);
      if (state.chat?.id !== id && state.chats.some(chat => chat.id === id)) openChat(id).catch(quiet);
    },
    currentChat: () => state.chat?.id || ''
  };
  const connection = (value, details) => {
    const changed = connected !== value;
    connected = value;
    if (mobile) {
      mobile.connection(value, details);
      if (details?.state === 'reconnecting') window.StarportMobileBoot?.stage(3);
      if (value) {
        mobile.flush();
        window.StarportMobileBoot?.finish(true);
      } else if (['offline', 'revoked'].includes(details?.state)) window.StarportMobileBoot?.finish();
    } else if (value && changed) {
      if (!state.loaded && state.loadError) loadWorkbench();
      globalThis.StarportDrafts?.pull(state.chat?.id).catch(quiet);
      globalThis.StarportDrafts?.flushAll();
    }
    const status = $('#connection-status');
    if (status) status.textContent = t(value ? '记录保存在本机' : '连接中断，正在重连');
  };
  function createEvents() {
    const query = new URLSearchParams({ client: globalThis.StarportNotifications?.client || '' });
    if (globalThis.StarportDrafts) query.set('draftClient', StarportDrafts.clientId);
    const events = new EventSource('/api/events?' + query);
    events.addEventListener('model-catalog', event => globalThis.StarportProviderCatalog?.changed(JSON.parse(event.data)));
    events.addEventListener('mobile-devices', event => globalThis.StarportMobileConnect?.changed(JSON.parse(event.data)));
    globalThis.StarportNotifications?.listen(events);
    globalThis.StarportTheme?.listen(events);
    return events;
  }
  document.addEventListener('starport-world-coverage', () => {
    if (mainCovered()) {
      if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
        redrawOnReveal = true;
      }
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
        refreshOnReveal = true;
      }
      return;
    }
    if (redrawOnReveal) {
      redrawOnReveal = false;
      renderView();
      markViewed();
      globalThis.StarportMemory?.refresh().catch(() => {});
    }
    if (pendingConversationStick && pendingConversationStick === state.chat?.id) stickConversationToBottom();
    if (refreshOnReveal) {
      refreshOnReveal = refreshChat = false;
      refresh().catch(quiet);
    }
  });
  liveSync = StarportLive.create({
    ...(mobile ? { createEvents } : { events: createEvents() }),
    state,
    api,
    viewRevision: () => viewRevision,
    surface: 'workbench',
    onConnection: connection,
    ...(mobile ? { onSync: sync, onProbe: () => api('/workbench/draft-meta') } : {}),
    onAuth: mobileAuthRequired,
    onDraft: ({ chatId, revision }) => {
      if (chatId === state.chat?.id) globalThis.StarportDrafts?.pull(chatId, revision).catch(quiet);
    },
    onRefresh: (data = {}) => {
      const id = state.chat?.id;
      if (data.deletedChatId) forgetChatDraft(data.deletedChatId);
      if (data.truncated && id === data.chatId) {
        state.truncatedChatId = id;
        state.pendingWindowResyncChatId = id;
      }
      if (data.windowResync && id && data.chatId === id) state.pendingWindowResyncChatId = id;
      if (mainCovered()) {
        refreshOnReveal = true;
        return;
      }
      // A room or conversation dragged to a new place changes only the list.
      if (!data.order && (!id || (!data.chatId && !data.deletedChatId) || data.chatId === id || data.deletedChatId === id))
        refreshChat = true;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        const whole = refreshChat;
        refreshChat = false;
        (whole ? refresh() : refreshList()).then(() => {
          if (!mobile) restoreWorkbenchSelection();
        }).catch(quiet);
      }, 120);
    },
    onError: () => { if (!mobile) connection(false); },
    onChange: change => {
      if (!mobile && mainCovered()) {
        redrawOnReveal ||= !!(change.currentChanged || change.chatChanged || change.sidebarChanged ||
          change.activeChanged || change.runChanged || change.providersChanged);
        return;
      }
      if (change.chatChanged && state.chat) {
        const index = state.chats.findIndex(chat => chat.id === state.chat.id);
        if (index >= 0) state.chats[index] = state.chat;
        runWorkbenchStep('header', () => renderHeader());
      }
      if (change.chatChanged || change.sidebarChanged || change.activeChanged) {
        runWorkbenchStep('conversation list', () => renderGroups());
      }
      if (change.chatChanged && !change.currentChanged) markViewed();
      if (change.runChanged) syncMountedFoldersManager();
      if (change.runChanged || change.providersChanged || change.chatChanged) {
        runWorkbenchStep('features', () => renderFeatures());
      }
      if (mobile && (change.chatChanged || change.currentChanged)) {
        clearTimeout(cacheTimer);
        if (change.terminal) mobile.saveChat(state);
        else cacheTimer = setTimeout(() => mobile.saveChat(state), 400);
      }
      if (!change.currentChanged) return;
      if (change.terminal) {
        clearTimeout(renderTimer);
        renderTimer = null;
        renderMessages();
        globalThis.StarportMemory?.refresh().catch(() => {});
      } else if (!renderTimer) {
        renderTimer = setTimeout(() => {
          renderTimer = null;
          renderMessages();
        }, 80);
      }
    }
  });
}

function applyLanguage(language = i18n.language, { persist = true } = {}) {
  cancelStickToBottom();
  const answers = [...document.querySelectorAll('#approvals input')].map(input => ({
    name: input.name,
    value: input.value
  }));
  const scroll = $('#conversation').scrollTop;
  if (persist) i18n.setLanguage(language);
  globalThis.StarportActivity?.preference();
  globalThis.StarportNotifications?.render();
  document.documentElement.lang = i18n.language === 'en' ? 'en' : 'zh-CN';
  document.title = t('星港 · StarPort');
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const { i18n: label, i18nContext: context } = node.dataset;
    const contextual = context && i18n.language === 'en' && i18n.english[context + ' · ' + label];
    node.textContent = contextual || t(label);
  }
  for (const attribute of ['placeholder', 'title', 'aria-label']) {
    for (const node of document.querySelectorAll('[data-i18n-' + attribute + ']')) {
      node.setAttribute(attribute, t(node.getAttribute('data-i18n-' + attribute)));
    }
  }
  for (const button of document.querySelectorAll('[data-language]')) {
    button.setAttribute('aria-pressed', String(button.dataset.language === i18n.language));
  }
  const status = $('#connection-status');
  if (status) status.textContent = t(connected ? '记录保存在本机' : '连接中断，正在重连');
  if (lastToast && !$('#toast').hidden) {
    $('#toast').textContent = notice(t(lastToast.text, lastToast.values));
  }
  renderView();
  resizePrompt();
  if ($('#settings-dialog').open && globalThis.StarportSettings?.tab === 'connections') renderConnections();
  globalThis.StarportUsage?.render();
  globalThis.StarportMemory?.translate();
  globalThis.StarportMobileConnect?.languageChanged();
  globalThis.StarportMobileOffline?.render();
  globalThis.StarportRuntime?.render();
  for (const saved of answers) {
    for (const input of document.querySelectorAll('#approvals input')) {
      if (input.name === saved.name) input.value = saved.value;
    }
  }
  $('#conversation').scrollTop = scroll;
}

function selectWorkbenchLanguage(language) {
  applyLanguage(language);
  globalThis.StarportDrafts?.language(i18n.language);
}

function wire(selector, event, handler) {
  runWorkbenchStep(selector + ' ' + event, () => {
    const node = $(selector);
    if (!node) throw new Error('Missing workbench element: ' + selector);
    node[event] = handler();
  });
}

runWorkbenchStep('visibility listener', () => document.addEventListener('visibilitychange', () => {
  if (!document.hidden) markViewed();
}));
runWorkbenchStep('focus listener', () => window.addEventListener('focus', () => markViewed()));

for (const button of document.querySelectorAll('[data-language]')) {
  runWorkbenchStep('language button', () => { button.onclick = () => selectWorkbenchLanguage(button.dataset.language); });
}

wire('#composer', 'onsubmit', () => e => {
  e.preventDefault();
  sendInput().catch(error => toast(error.message));
});
function renderAboutVersion() {
  const version = document.querySelector('meta[name="starport-version"]')?.content;
  const label = $('#starport-about-version');
  if (label && version) label.textContent = t('Starport {version} · 前端和对话数据独立运行。', { version });
}
window.addEventListener('starport-language-changed', renderAboutVersion);
renderAboutVersion();
wire('#provider-options', 'onsubmit', () => e => e.preventDefault());
wire('#prompt', 'onkeydown', () => e => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.key === 'Process' ||
      globalThis.StarportComposer?.isComposing?.() || globalThis.StarportThemeCommand?.keydown(e) || globalThis.StarportMentionPicker?.keydown(e)) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    const mobileTouch = innerWidth <= 650 && matchMedia('(pointer: coarse)').matches;
    const physicalEnter = ['Enter', 'NumpadEnter'].includes(e.code) &&
      !document.documentElement.style.getPropertyValue('--starport-keyboard-height');
    if (mobileTouch && !physicalEnter && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (e.repeat) return;
    sendInput().catch(error => toast(error.message));
  }
});
wire('#prompt', 'oninput', () => event => {
  if (globalThis.StarportMobileOffline?.revoked) { $('#prompt').value = ''; return; }
  if (event.isComposing || globalThis.StarportComposer?.isComposing?.()) return;
  resizePrompt();
  if (globalThis.StarportDrafts) StarportDrafts.edit(state.chat?.id, $('#prompt').value);
  else localStorage.setItem(draftKey(), $('#prompt').value);
  renderComposerAction();
});
wire('#send', 'onclick', () => event => {
  if (event.currentTarget.dataset.action !== 'stop') return;
  event.preventDefault();
  stopCurrentRun();
});

wire('#theme-cover-button', 'onclick', () => () => globalThis.StarportWorldDock?.toggle());
wire('#companion-templates-btn', 'onclick', () => () => globalThis.StarportAgentsRoom?.openCompanionTemplatesManager?.());
wire('#collab-templates-btn', 'onclick', () => () => globalThis.StarportWorkflows?.openCollabLibrary?.());
wire('#workflow-templates-btn', 'onclick', () => () => globalThis.StarportWorkflows?.openManager?.());
wire('#return-from-cover', 'onclick', () => () => closeThemeCover());
wire('#new-chat', 'onclick', () => newChat);
wire('#export-chat', 'onclick', () => () => globalThis.StarportTransfer.openExport());
function openWorkbenchPlugins() {
  if ($('#sidebar').classList.contains('open')) closeMobileDrawers();
  globalThis.StarportSettings?.open('plugins', true);
}
function openWorkbenchWorkshop() {
  if ($('#sidebar').classList.contains('open')) closeMobileDrawers();
  globalThis.StarportSettings?.open('plugins', true, 'browse');
}
wire('#add-group', 'onclick', () => openCreateProject);
wire('#projects-create', 'onclick', () => openCreateProject);
wire('#sidebar-projects-btn', 'onclick', () => openProjectsView);
wire('#sidebar-plugins-btn', 'onclick', () => openWorkbenchPlugins);
wire('#sidebar-workshop-btn', 'onclick', () => openWorkbenchWorkshop);
wire('#global-memory', 'onclick', () => () => globalThis.StarportMemory.open());
wire('#connections', 'onclick', () => () => globalThis.StarportSettings.open());
wire('#refresh-connections', 'onclick', () => async () => {
  const button = $('#refresh-connections');
  button.disabled = true;
  button.textContent = t('检查中…');
  try {
    await api('/providers/refresh', 'POST', {});
    globalThis.StarportProviderCatalog.invalidate();
    await refresh();
    renderConnections();
  } catch (e) {
    toast(e.message);
  } finally {
    button.disabled = false;
    button.textContent = t('重新检查工具');
  }
});
wire('#edit-form', 'onsubmit', () => async e => {
  e.preventDefault();
  try {
    await editAction(Object.fromEntries(new FormData(e.target)));
    $('#edit-dialog').close();
  } catch (e) {
    toast(e.message);
  }
});
for (const button of document.querySelectorAll('[data-close]')) {
  runWorkbenchStep('dialog close button', () => { button.onclick = () => button.closest('dialog').close(); });
}
wire('#export-all', 'onclick', () => () => window.open('/api/export', '_blank', 'noopener'));
wire('#import-all', 'onclick', () => () => $('#import-file').click());
wire('#import-file', 'onchange', () => async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const result = await api('/import', 'POST', JSON.parse(await file.text()));
    await refresh();
    if (result.layoutMedia) toast('已恢复布局归档资源');
    else toast('已导入 {count} 个对话', { count: result.chats });
  } catch (error) {
    toast(error.message);
  }
  e.target.value = '';
});
wire('#features-toggle', 'onclick', () => () => {
  globalThis.StarportAgentsRoom?.closeCollabSeats(false);
  if (featuresDrawerMode()) {
    if (innerWidth <= 650) $('.sidebar').classList.remove('open');
    if ($('#features').classList.toggle('open')) $('#features-close').focus({ preventScroll: true });
  } else {
    $('#features').classList.toggle('closed');
    $('.app-shell').classList.toggle('features-closed');
  }
});
runWorkbenchStep('sidebar toggle', () => setupSidebarToggle());
runWorkbenchStep('panel resizers', () => setupPanelResizers());

runWorkbenchStep('mobile keyboard', () => {
  if (!window.visualViewport) return;
  const viewport = window.visualViewport;
  function fitMobileKeyboard() {
    const focused = document.activeElement;
    const editing = focused?.matches('input, textarea, [contenteditable="true"]');
    const keyboard = editing && viewport.scale === 1 && innerHeight - viewport.height > 100 &&
      matchMedia('(max-width: 1050px) and (pointer: coarse)').matches;
    const style = document.documentElement.style;
    if (keyboard) style.setProperty('--starport-keyboard-height', viewport.height + 'px');
    else style.removeProperty('--starport-keyboard-height');
  }
  viewport.addEventListener('resize', fitMobileKeyboard);
  document.addEventListener('focusout', () => requestAnimationFrame(fitMobileKeyboard));
});

function closeMobileDrawers() {
  const sidebar = $('.sidebar');
  const features = $('#features');
  const focus = sidebar.classList.contains('open') ? $('#sidebar-toggle') : $('#features-toggle');
  sidebar.classList.remove('open');
  features.classList.remove('open');
  focus.focus({ preventScroll: true });
}
function dismissMobileDrawers() {
  if (!globalThis.StarportAgentsRoom?.closeCollabSeats()) closeMobileDrawers();
}
runWorkbenchStep('drawer backdrop', () => {
  const backdrop = document.createElement('button');
  backdrop.type = 'button';
  backdrop.tabIndex = -1;
  backdrop.className = 'drawer-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.onclick = dismissMobileDrawers;
  $('.app-shell').prepend(backdrop);
});
wire('#features-close', 'onclick', () => dismissMobileDrawers);
wire('#features-seat-done', 'onclick', () => () => globalThis.StarportAgentsRoom?.closeCollabSeats());
let previousDrawerMode;
function syncFeaturesMode() {
  const drawer = featuresDrawerMode();
  const panel = $('#features');
  if (drawer !== previousDrawerMode) panel.classList.remove('open');
  previousDrawerMode = drawer;
  const visible = drawer ? panel.classList.contains('open') : !panel.classList.contains('closed');
  $('#features-toggle').setAttribute('aria-expanded', String(visible));
  globalThis.StarportAgentsRoom?.syncCollabSeats(visible);
}
runWorkbenchStep('features observer', () => {
  const update = () => runWorkbenchStep('features mode', syncFeaturesMode);
  const featuresChanges = new MutationObserver(update);
  featuresChanges.observe($('#features'), { attributes: true, attributeFilter: ['class'] });
  featuresChanges.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar'] });
  window.addEventListener('resize', update);
});
runWorkbenchStep('features mode', syncFeaturesMode);

runWorkbenchStep('keyboard listener', () => document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]') &&
      globalThis.StarportAgentsRoom?.closeCollabSeats()) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && featuresDrawerMode() && !document.querySelector('dialog[open]') &&
      ($('.sidebar').classList.contains('open') || $('#features').classList.contains('open'))) {
    e.preventDefault();
    closeMobileDrawers();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'n' && !$('#workbench-search-dialog').open) {
    e.preventDefault();
    newChat();
  } else if (coverOpen && e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    closeThemeCover();
  }
}));

function savedWorkbenchLanguage() {
  try {
    const saved = localStorage.getItem('starport-language');
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {}
}

const firstLanguageMeta = $('meta[name="starport-first-language"]');
const launchLanguage = firstLanguageMeta && (savedWorkbenchLanguage() || firstLanguageMeta.content);
const pendingFirstLanguage = firstLanguageMeta && !launchLanguage;
// Rendering the default on the first page must not turn it into a saved selection.
runWorkbenchStep('language', () => applyLanguage(launchLanguage || i18n.language, { persist: !pendingFirstLanguage }));
if (!globalThis.StarportMobileOffline) {
  if (!pendingFirstLanguage) globalThis.StarportDrafts?.language(i18n.language, true);
  globalThis.StarportDrafts?.configureClock().catch(() => {});
}
let mobileInteracted = false;
if (globalThis.StarportMobileOffline) {
  const interacted = event => { if (event.isTrusted) mobileInteracted = true; };
  document.addEventListener('pointerdown', interacted, true);
  document.addEventListener('keydown', interacted, true);
}

async function restoreSelection(desktopChatId, current = () => true, requireOnline = false) {
  const notified = await globalThis.StarportNotifications?.boot();
  if (!current()) return;
  const valid = id => id && state.chats.some(c => c.id === id);
  if (valid(notified)) state.selectedId = notified;
  else if (valid(window.StarportStartingChat)) state.selectedId = window.StarportStartingChat;
  else if (globalThis.StarportMobileOffline && !mobileInteracted && valid(desktopChatId)) state.selectedId = desktopChatId;
  else if (globalThis.StarportMobileOffline && mobileInteracted) return;
  if (state.selectedId && state.selectedId !== state.chat?.id && state.chats.some(c => c.id === state.selectedId)) {
    await openChat(state.selectedId, { startup: !notified, requireOnline });
  } else if (!state.chat) restoreDraft();
}

let initialLoad;
let initialRetryTimer;
let initialRetryCount = 0;
let workbenchSelectionRestored = false;
const initialRetryDelays = [1500, 3000, 6000];

function restoreWorkbenchSelection() {
  if (workbenchSelectionRestored || !state.loaded) return;
  workbenchSelectionRestored = true;
  restoreSelection().catch(error => toast(error.message));
}

function scheduleWorkbenchRetry() {
  if (initialRetryTimer || state.loaded || navigator.onLine === false ||
      initialRetryCount >= initialRetryDelays.length) return;
  initialRetryTimer = setTimeout(() => {
    initialRetryTimer = null;
    if (!state.loaded && !globalThis.StarportMobileOffline?.revoked) loadWorkbench();
  }, initialRetryDelays[initialRetryCount++]);
}

function showWorkbenchLoadError(error) {
  if (state.loaded || globalThis.StarportMobileOffline?.revoked) return;
  state.loadError = error;
  runWorkbenchStep('conversation recovery', () => renderGroups());
  scheduleWorkbenchRetry();
}

function loadWorkbench() {
  if (initialLoad) return initialLoad;
  clearTimeout(initialRetryTimer);
  initialRetryTimer = null;
  initialLoad = (async () => {
    try {
      await refresh();
    } catch (error) {
      if (!state.loaded) showWorkbenchLoadError(error);
      else toast(error.message);
    }
    if (state.loaded) restoreWorkbenchSelection();
    else scheduleWorkbenchRetry();
  })().finally(() => { initialLoad = null; });
  return initialLoad;
}

async function startWorkbench() {
  globalThis.StarportBootGuard?.markStarted();
  window.StarportMobileBoot?.stage(2);
  const mobile = globalThis.StarportMobileOffline;
  if (mobile) {
    try {
      const handoff = JSON.parse(window.StarportAndroidBridge?.initialHandoff?.() || 'null');
      if (handoff) {
        window.StarportStartingChat = handoff.chat;
        globalThis.StarportDrafts?.importState(handoff.drafts);
      }
    } catch (error) { console.warn('Starport could not restore the route handoff', error); }
    if (window.StarportStartingChat) state.selectedId = window.StarportStartingChat;
    try {
      const snapshot = await mobile.readState();
      if (snapshot && !mobile.revoked) {
        applyStateList(snapshot, { cached: true });
        renderView();
        const selected = state.selectedId;
        if (selected && state.chats.some(chat => chat.id === selected)) {
          const chat = await mobile.readChat(selected);
          if (chat && !state.chat && !mobile.revoked) showChat(selected, chat, { cached: true });
        }
      }
    } catch (error) {
      console.warn('Starport could not restore the offline snapshot', error);
      globalThis.StarportBootGuard?.reportError(error);
    }
    if (!state.chat && !mobile.revoked) runWorkbenchStep('draft', () => restoreDraft());
    connectEvents();
  } else {
    await loadWorkbench();
    connectEvents();
    const continueOnboarding = () => {
      if ($('meta[name="starport-first-theme"]') && !state.chats.length) showFirstTheme();
    };
    if (pendingFirstLanguage && state.loaded && !state.chats.length &&
        window.top === window && !window.opener && !location.search && !location.hash) {
      showFirstLanguage(continueOnboarding);
    } else continueOnboarding();
  }
  globalThis.StarportBootGuard?.markReady();
}

function showFirstLanguage(onClose) {
  const saved = savedWorkbenchLanguage();
  if (saved) {
    applyLanguage(saved);
    onClose();
    return;
  }
  const dialog = $('#first-language-dialog');
  const languageSavedElsewhere = event => {
    if (event.key !== 'starport-language' || !['zh', 'en'].includes(event.newValue)) return;
    applyLanguage(event.newValue);
    dialog.close();
  };
  dialog.addEventListener('cancel', event => event.preventDefault());
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.preventDefault();
  });
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    selectWorkbenchLanguage(event.submitter.value);
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    window.removeEventListener('storage', languageSavedElsewhere);
    onClose();
  }, { once: true });
  window.addEventListener('storage', languageSavedElsewhere);
  dialog.showModal();
}

function showFirstTheme() {
  const cards = document.querySelector('.theme-cards')?.cloneNode(true);
  if (!cards) return;
  const errorNote = el('p', { role: 'alert', class: 'muted', hidden: true });
  const dialog = el('dialog', { class: 'sp-dialog first-theme-dialog', 'aria-labelledby': 'first-theme-title' }, [
    el('header', { class: 'dialog-heading' }, [el('h2', { id: 'first-theme-title', text: t('选择界面主题') })]),
    el('div', { class: 'dialog-body' }, [cards, errorNote])
  ]);
  dialog.addEventListener('cancel', event => event.preventDefault());
  cards.addEventListener('click', async event => {
    const button = event.target.closest('[data-theme-choice]');
    if (!button || button.disabled) return;
    errorNote.hidden = true;
    for (const choice of cards.querySelectorAll('button')) choice.disabled = true;
    try {
      if (!await globalThis.StarportTheme.set(button.dataset.themeChoice, { requireServer: true })) throw new Error('theme_save_failed');
      await api('/workbench/first-theme', 'POST');
      dialog.close();
      dialog.remove();
    } catch {
      for (const choice of cards.querySelectorAll('button')) choice.disabled = false;
      errorNote.hidden = false;
      errorNote.textContent = t('主题保存失败，请重试。');
      button.focus();
    }
  });
  document.body.append(dialog);
  dialog.showModal();
}

runWorkbenchStep('runtime', () => globalThis.StarportRuntime?.start());
startWorkbench().catch(error => {
  console.error('Starport workbench startup failed', error);
  globalThis.StarportBootGuard?.reportError(error, { fatal: true });
});

runWorkbenchStep('sidebar menu', () => {
  const trigger = $('#sidebar-more-trigger'), menu = $('#sidebar-more-menu');
  const items = () => [...menu.querySelectorAll('button:not([hidden]):not(:disabled)')];
  function close(restore = false) {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus();
  }
  function open(last = false) {
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    items().at(last ? -1 : 0)?.focus();
  }
  trigger.onclick = () => menu.hidden ? open() : close(true);
  trigger.onkeydown = event => {
    if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    open(event.key === 'ArrowUp');
  };
  menu.onkeydown = event => {
    if (event.key === 'Tab') { close(true); return; }
    const buttons = items(), index = buttons.indexOf(document.activeElement);
    if (!['Home','End','ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length-1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };
  menu.addEventListener('click', event => { if (event.target.closest('button')) close(true); }, true);
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !menu.contains(event.target) && !trigger.contains(event.target)) close();
  });
  window.addEventListener('resize', () => { if (!menu.hidden) close(menu.contains(document.activeElement)); });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault(); event.stopImmediatePropagation(); close(true);
    } else if (event.ctrlKey && event.key === ',' && !event.altKey && !event.shiftKey && !event.repeat &&
      !document.querySelector('dialog[open]') && !event.target.closest?.('input,textarea,select,[contenteditable=true]')) {
      event.preventDefault(); close(); $('#connections').click();
    }
  }, true);
});
