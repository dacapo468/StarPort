'use strict';

// The page's core: shared state, calls to the local server, drafts, and moving between chats.
// The other app-*.js files are loaded after this one and share its top-level names; app-start.js
// wires the page up and loads the first view. Other scripts read these globals too (state, api,
// toast, refresh, openChat …), so their names are part of the page's interface.

const i18n = globalThis.StarportI18n;
const t = i18n.t;
const notice = i18n.notice;

let connected = true;
let lastToast = null;

const $ = s => document.querySelector(s);
let token = $('meta[name="hub-token"]').content;
let tokenRefresh = null;

const state = {
  loaded: false,
  loadError: null,
  chats: [],
  projects: [],
  draftGroup: null,
  providers: [],
  chat: null,
  messages: [],
  messagePage: { hasOlder: false },
  pendingWindowResyncChatId: null,
  queue: [],
  queueVersion: -1,
  queuePaused: false,
  queuePauseReason: null,
  run: null,
  // A collaboration at work in this conversation: it runs in desks, so state.run stays empty.
  collabRunning: false,
  // Any non-call collaboration/workflow/dispatch run active in this conversation.
  workflowRunning: false,
  // The composer is in a send mode that waits in the queue while the chat is busy.
  collabQueueing: false,
  // Next-turn model/companion/options chosen while state.run is active, without mutating the running chat.
  queueTarget: null,
  // Chats with a task running right now, from the server.
  active: [],
  // Of those, the ones whose model is waiting for the user to answer a question.
  asking: [],
  awaitingApproval: [],
  selected: null,
  workspace: '',
  defaultWorkspace: '',
  draftFollowsProject:true,
  draftWorkspaces: [],
  options: {},
  providerPermissions: {},
  providerPreferencesReady: false,
  partialProviderPermissions: false,
  filter: '',
  collapsed: new Set(),
  selectedId: localStorage.getItem('hub-chat') || null
};

// Chat edits are saved one after another; a refresh waits for them first.
let saveChain = Promise.resolve();
let preferenceChain = Promise.resolve();
// Bumped whenever the view moves to another chat or changes it, so late answers are dropped.
let viewRevision = 0;
let refreshSequence = 0;
let chatLoadSequence = 0;
// The live event stream (live.js), connected by app-start.js.
let liveSync = null;
// The theme cover hides the chat; app-layout.js opens and closes it.
let coverOpen = false;
let toastTimer;
let editAction;

const el = (tag, attrs = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k === 'checked') node.checked = !!v;
    else if (k === 'disabled') node.disabled = !!v;
    else if (k === 'hidden') node.hidden = v === '' || !!v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child != null) {
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
};

const provider = id => state.providers.find(p => p.id === id);
function unselectedContainer() { return state.chat?.options?.placeholderProvider === true; }
const activeQueueTarget = () =>
  state.chat?.id === state.queueTarget?.chatId ? state.queueTarget : null;
function unselectedComposerTarget() {
  if (!unselectedContainer()) return false;
  const target = activeQueueTarget();
  const p = provider(target?.provider);
  const selected = target?.options?.[p?.id];
  const nonblank = value => typeof value === 'string' && !!value.trim();
  return !p || p.retired || !nonblank(selected?.model) || (p.id === 'deepseek' && !nonblank(selected?.provider));
}
const currentId = () => activeQueueTarget()?.provider || state.chat?.provider || state.selected;
const currentProvider = () => {
  const id = currentId();
  return provider(id) || (id?.startsWith('acp-') ? {
    id, name: id, fields: [], installed: false, retired: true, status: 'missing',
    statusLabel: '自定义 ACP CLI 已删除或尚未添加，请选择可用工具。'
  } : null);
};

function toast(text, values = {}) {
  lastToast = { text, values };
  $('#toast').textContent = notice(t(text, values));
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 6500);
}

// A backend restart rotates the local CSRF token. Recover only after an explicit
// authentication rejection (before the server executes the request), and retry once.
async function refreshLocalToken() {
  if (tokenRefresh) return tokenRefresh;
  tokenRefresh = (async () => {
    const response = await fetch('/', { cache: 'no-store' });
    if (!response.ok) return false;
    const html = await response.text();
    const next = html.match(/name="hub-token" content="([a-f0-9]{64})"/)?.[1];
    if (!next || next === token) return false;
    token = next;
    $('meta[name="hub-token"]').content = next;
    return true;
  })();
  try {
    return await tokenRefresh;
  } finally {
    tokenRefresh = null;
  }
}

const TOKEN_REJECTED = /^(请从首页重新打开应用|请求令牌无效，请刷新页面)$/;

function mobileAuthRequired(code) {
  if (!['DEVICE_REVOKED', 'DEVICE_AUTH_REQUIRED'].includes(code)) return;
  globalThis.StarportFiles?.closePreview?.();
  const banner = $('#mobile-auth-banner');
  if (banner && banner.hidden) {
    $('#mobile-auth-message').textContent = t(code === 'DEVICE_REVOKED' ? '连接已撤销，请重新配对' : '连接已断开，请重新配对');
    banner.hidden = false;
    banner.dataset.code = code;
    liveSync?.revoke?.();
    window.StarportMobileBoot?.finish();
    const cleared = globalThis.StarportMobileOffline?.clear();
    if (globalThis.StarportMobileOffline) {
      viewRevision++;
      localStorage.removeItem('hub-chat');
      state.openingChat = 0;
      Object.assign(state, { loaded: false, loadError: null, groups: [], chats: [], projects: [], chat: null, messages: [], messagePage: { hasOlder: false }, deferredMessages: null, pendingWindowResyncChatId: null, queue: [], queueVersion: -1, queuePaused: false, queuePauseReason: null, run: null, context: null });
      renderView();
    }
    Promise.resolve(cleared).then(() => window.StarportMobileHost?.onAuthRequired?.(code));
  }
}

async function api(path, method = 'GET', data, retried = false, options = {}) {
  const { binary, signal } = options;
  signal?.throwIfAborted();
  const sentToken = token;
  const mobile = globalThis.StarportMobileOffline;
  if (mobile?.revoked) throw Object.assign(new Error(t('连接已撤销，请重新配对')), { code: 'DEVICE_REVOKED' });
  const unavailable = cause => {
    return Object.assign(new Error(t('连接暂时不可用，稍后将自动同步')), { network: true, cause, timeout: cause?.name === 'AbortError' });
  };
  if (mobile && navigator.onLine === false) throw unavailable();
  const seatWrite = ['PATCH','POST','PUT'].includes(method) &&
    /^\/(?:collab-mounts\/[\w-]+|chats\/[\w-]+\/collabs?|workbench\/collab-preferences\/[\w-]+)$/.test(path);
  const workSubmission = method === 'POST' && /^\/(?:chats\/[\w-]+\/(?:queue|collab\/run)|mounts\/[\w-]+\/run)$/.test(path);
  const modelRead = method === 'GET' && (path.startsWith('/runtime/models/') || /^\/providers\/[^/]+\/models(?:\?|$)/.test(path));
  const timed = modelRead || seatWrite || workSubmission || path.startsWith('/workflows/state?surface=workbench') || path === '/state?surface=workbench' ||
    (mobile && (method === 'GET' || /\/queue$/.test(path) || path.startsWith('/workbench/drafts/')));
  const controller = timed ? new AbortController() : null;
  const timer = controller && setTimeout(() => controller.abort(), modelRead ? 22000 : 13000);
  let response, payload;
  try {
    response = await fetch('/api' + path, {
    method,
    headers: {
      'X-Hub-Token': token,
      ...(data !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
      body: data !== undefined ? JSON.stringify(data) : undefined,
      signal: controller && signal ? AbortSignal.any([controller.signal, signal]) : controller?.signal || signal
    });
    if (binary && response.ok) return await response.blob();
    try { payload = await response.json(); }
    catch (error) { if (response.ok) throw error; }
  } catch (error) {
    // Dismissing a preview is intentional, not a lost mobile connection.
    signal?.throwIfAborted();
    if (seatWrite && controller?.signal.aborted) {
      throw Object.assign(new Error(t('席位保存超时，请核对当前席位后重试')), { timeout: true });
    }
    if (!mobile) throw error;
    throw unavailable(error);
  } finally {
    if (controller) clearTimeout(timer);
  }
  if (!response.ok) {
    const error = payload;
    if (mobile && [502, 503, 504].includes(response.status)) {
      throw Object.assign(unavailable(error), { status: response.status });
    }
    if (response.status === 401 && ['DEVICE_REVOKED', 'DEVICE_AUTH_REQUIRED'].includes(error?.code)) {
      mobileAuthRequired(error.code);
      throw Object.assign(new Error(error.error), { status: response.status, code: error.code });
    }
    const rejected = !retried && [401, 403].includes(response.status) && TOKEN_REJECTED.test(error?.error || '');
    // Another request may already have fetched the new token; otherwise fetch it now.
    if (rejected && (sentToken !== token || (await refreshLocalToken().catch(() => false)))) return api(path, method, data, true, options);
    const message = error?.error || `请求失败 (${response.status})`;
    throw Object.assign(new Error(path.startsWith('/workbench/') && globalThis.StarportWorkbenchNotice
      ? StarportWorkbenchNotice(message) : message), { status: response.status, code: error?.code,
        ...(error?.folder ? { folder: error.folder, folderSource: error.folderSource, searchIncomplete: error.searchIncomplete } : {}) });
  }
  return payload;
}

function mark(p) {
  const node = el('span', { class: 'provider-mark', text: p?.initials || 'AI' });
  node.style.setProperty('--provider-color', p?.color || '#315d50');
  return node;
}

function opts(providerId = null) {
  const p = provider(providerId || currentId());
  return providerOptionValues(p, activeQueueTarget()?.options?.[p?.id]);
}

function providerOptionValues(p, queued) {
  if (!p) return {};
  const defaults = state.providerPermissions[p.id] || {};
  const saved = queued || (state.chat
    ? state.chat.options?.[p.id] || (p.id === 'codex' ? {} : defaults)
    : { ...defaults, ...state.options[p.id] });
  const values = Object.fromEntries((p.fields || []).map(f => [f.key, saved[f.key] ?? f.default]));
  if (p.id === 'antigravity' && saved.sandbox == null && typeof defaults.sandbox === 'boolean')
    values.sandbox = defaults.sandbox;
  const fastMode = saved.fastMode ?? defaults.fastMode;
  if (p.fastMode && typeof fastMode === 'boolean') values.fastMode = fastMode;
  if (p.id === 'codex') {
    const legacyReadonly =
      saved.sandbox === 'read-only' || (!queued && state.chat && saved.permissionMode == null && saved.sandbox == null);
    values.permissionMode = saved.permissionMode || 'ask';
    values.sandbox =
      values.permissionMode === 'full-access' ? 'danger-full-access' : legacyReadonly ? 'read-only' : 'workspace-write';
  }
  return values;
}

function draftKey(chatId = state.chat?.id) {
  return 'hub-draft-' + (chatId || 'new');
}

function forgetChatDraft(id) {
  if (typeof forgetQueueTarget === 'function') forgetQueueTarget(id);
  globalThis.StarportMentionPicker?.forget(draftKey(id));
  globalThis.StarportDrafts?.forget(id);
  localStorage.removeItem('hub-draft-' + id);
  localStorage.removeItem('starport-attachments-hub-draft-' + id);
  if (localStorage.getItem('hub-chat') === id) localStorage.removeItem('hub-chat');
}

function restoreDraft() {
  const key = draftKey();
  globalThis.StarportVoice?.onDraftChange(key);
  const recovery = !state.chat && $('#draft-recovery');
  if (recovery) recovery.hidden = true;
  if (!globalThis.StarportComposer?.isComposing?.(key)) {
    const prompt = $('#prompt');
    const value = globalThis.StarportDrafts?.text() ?? (localStorage.getItem(key) || '');
    if (prompt.value !== value) prompt.value = value;
  }
  resizePrompt();
  globalThis.StarportComposer?.render();
}

function queueSave(patch, chat = state.chat) {
  const id = chat?.id;
  if (!id) return Promise.resolve();
  // Capture the tool now: a queued edit must not land on a subsequently selected tool.
  patch = { ...patch, ...(patch.options && !patch.provider ? { provider: chat.provider } : {}) };
  const previous = state.providerPermissions[patch.provider];
  const bound = globalThis.StarportAgentsRoom?.worldMeta?.chatCompanions?.[id];
  const pending = patch.options && patch.rememberPermissions !== false && !bound && !chat.options?.desk
    ? cachePermissions(patch.provider, permissionEdits(patch.provider, patch.options)) : null;
  if (chat === state.chat) viewRevision++;
  saveChain = saveChain.catch(() => {}).then(() => api('/chats/' + id, 'PATCH', patch));
  saveChain.catch(e => {
    if (pending && state.providerPermissions[patch.provider] === pending) state.providerPermissions[patch.provider] = previous;
    toast(e.message);
  });
  return saveChain;
}

function permissionEdits(id, values) {
  const keys = (provider(id)?.fields || []).map(field => field.key).filter(key =>
    ['permissionMode', 'sandbox', 'mode'].includes(key));
  if (id === 'codex') keys.push('sandbox');
  return Object.fromEntries(keys.filter(key => values[key] !== undefined && !(key === 'mode' && values[key] === 'goal'))
    .map(key => [key, values[key]]));
}

function cachePermissions(id, patch) {
  if (!Object.keys(patch).length) return null;
  const permissions = { ...state.providerPermissions[id], ...patch };
  state.providerPermissions[id] = permissions;
  return permissions;
}

function rememberDraftPermissions(id, values) {
  const patch = permissionEdits(id, values);
  if (!state.providerPreferencesReady || !Object.keys(patch).length) return Promise.resolve();
  if (!state.partialProviderPermissions) {
    toast('当前星港后台仍是旧版本，请先重启星港');
    return Promise.resolve();
  }
  const previous = state.providerPermissions[id];
  const permissions = cachePermissions(id, patch);
  preferenceChain = preferenceChain.catch(() => {}).then(() => api('/providers/' + id + '/permissions', 'PATCH', { ...patch, partial: true, applyToChats: false }));
  preferenceChain.catch(error => {
    if (state.providerPermissions[id] === permissions) state.providerPermissions[id] = previous;
    toast(error.message);
  });
  return preferenceChain;
}

// Draws everything that shows the current chat: the sidebar, the top bar, the tool panel and the messages.
function renderView(messageOptions) {
  renderWorkbenchPanels();
  runWorkbenchStep('messages', () => renderMessages(messageOptions));
}

function runWorkbenchStep(label, action) {
  try {
    return action();
  } catch (error) {
    console.warn('Starport workbench: ' + label, error);
    globalThis.StarportBootGuard?.reportError(error);
  }
}

function renderWorkbenchPanels() {
  runWorkbenchStep('conversation list', () => renderGroups());
  runWorkbenchStep('header', () => renderHeader());
  runWorkbenchStep('features', () => renderFeatures());
}

async function refresh({ reportSuperseded = false, retryLiveChange = true } = {}) {
  const revision = viewRevision;
  const request = ++refreshSequence;
  await saveChain.catch(() => {});
  await preferenceChain.catch(() => {});
  const version = liveSync?.revision || 0;
  const bindingEpoch = globalThis.StarportAgentsRoom?.chatCompanionEpoch();
  const id = state.chat?.id;
  const current = () => !state.openingChat && revision === viewRevision &&
    request === refreshSequence && id === state.chat?.id;
  const awaitingTail = () => id && state.pendingWindowResyncChatId === id;
  const valid = () => current() && version === (liveSync?.revision || 0);
  const superseded = () => {
    // A live update invalidates the snapshot. Keep retrying a pending message tail until it is fetched.
    const shouldRetry = () => current() && (retryLiveChange || awaitingTail());
    if (shouldRetry()) setTimeout(() => {
      if (shouldRetry()) return refresh({ retryLiveChange: false }).catch(() => {});
    }, 120);
    return reportSuperseded ? 'superseded' : undefined;
  };
  const pendingChat = globalThis.StarportMobileOffline && id
    ? api('/chats/' + id + '?paged=1').then(result => ({ result }), error => ({ error }))
    : null;
  const data = await api('/state?surface=workbench');
  if (!valid()) {
    if (!state.loaded && !id && current() && !globalThis.StarportMobileOffline?.revoked) {
      // The first list supplies the chats that live packets cannot update until they are known.
      applyStateList({ ...data, active: state.active ?? data.active, asking: state.asking ?? data.asking,
        awaitingApproval: state.awaitingApproval ?? data.awaitingApproval });
      globalThis.StarportMobileOffline?.saveState(state);
      renderView();
      refreshList().catch(() => {});
      return true;
    }
    return superseded();
  }
  let result = null;
  if (state.chat) {
    // A planet chat or approval desk can be opened directly from another surface.
    const outsideList = !!state.chat.options?.desk || (state.chat.world_visible === 1 && state.chat.project_bound === 0);
    if (outsideList || data.chats.some(c => c.id === id)) {
      try {
        if (pendingChat) {
          const fetched = await pendingChat;
          if (fetched.error) throw fetched.error;
          result = fetched.result;
        } else result = await api('/chats/' + id + '?paged=1');
      } catch (error) {
        if (!outsideList || error.status !== 404) throw error;
      }
      if (!valid()) return superseded();
    }
    if (!result) {
      applyStateList(data);
      globalThis.StarportMobileOffline?.saveState(state);
      newChat();
      return true;
    }
  }
  applyStateList(data);
  if (result) {
    applyChatSnapshot(result, true, false, bindingEpoch);
    if (awaitingTail()) state.pendingWindowResyncChatId = null;
  }
  globalThis.StarportMobileOffline?.saveState(state);
  if (result) globalThis.StarportMobileOffline?.saveChat(state);
  renderView();
  globalThis.StarportMemory?.refresh().catch(() => {});
  return true;
}

function applyChatSnapshot({ messages, page, ...data }, merge, cached = false, bindingEpoch) {
  if (!cached) for (const message of messages || []) globalThis.StarportWorkRequests?.retireRevisedQueueMessage?.(message);
  if (state.truncatedChatId === data.chat?.id && state.truncatedChatId) {
    merge = false;
    state.truncatedChatId = null;
  }
  if (merge && page) ({ messages, page } = StarportLive.mergeMessagePage(state.messages, messages, page));
  else state.messagePage = { hasOlder: false };
  if (!merge) {
    state.deferredMessages = null;
    state.pendingWindowResyncChatId = null;
  }
  if (state.deferredMessages?.size) messages = messages.map(row => StarportLive.mergeDeferredMessage(row, state.deferredMessages));
  Object.assign(state, data, { messages });
  state.cachedChat = cached;
  if (!cached) globalThis.StarportAgentsRoom?.syncChatSnapshotBinding(state.chat, bindingEpoch);
  state.queueTarget = typeof queueTargetFor === 'function' ? queueTargetFor(state.chat?.id) : null;
  if (typeof syncChatBusy === 'function') syncChatBusy();
  Object.assign(state.messagePage ||= {}, page || {
    hasOlder: false, olderCount: 0, totalCount: messages.length, oldestId: messages[0]?.id ?? null
  }, { error: false });
}

function workbenchRosterPath(id) {
  return !id || id==='default' ? '/workbench/roster' : '/workbench/projects/'+encodeURIComponent(id);
}

function applyStateList(data, { cached = false } = {}) {
  if (!Array.isArray(data.chats) || !Array.isArray(data.providers)) throw new Error('Invalid workbench state');
  if (!cached && typeof pruneQueueTargets === 'function') pruneQueueTargets(data.chats);
  const next = new Map(data.providers.map(item => [item.id, item]));
  for (const item of state.providers) {
    if (next.get(item.id)?.runtimeId !== item.runtimeId) globalThis.StarportProviderCatalog?.invalidate(item.id);
  }
  globalThis.StarportUI?.syncProviderLabels(data.providers);
  if (state.selected?.startsWith('acp-') && !next.has(state.selected)) state.selected = null;
  const remembered = localStorage.getItem('hub-provider');
  if (remembered?.startsWith('acp-') && !next.has(remembered)) localStorage.removeItem('hub-provider');
  Object.assign(state, {
    chats: data.chats,
    projects: data.projects || [],
    providers: data.providers,
    providerPermissions: data.providerPermissions || {},
    providerPreferencesReady: Object.hasOwn(data, 'providerPermissions'),
    partialProviderPermissions: data.partialProviderPermissions === true,
    active: data.active,
    asking: data.asking || [],
    awaitingApproval: data.awaitingApproval || []
  });
  // The open chat is a separate copy; keep its place in the list in step.
  const listed = state.chat && data.chats.find(c => c.id === state.chat.id);
  if (listed) {
    state.chat.sort_order = listed.sort_order;
    state.chat.updated = listed.updated;
    Object.assign(state.chat,{project_id:listed.project_id,workspace:listed.workspace,follow_project:listed.follow_project});
    if (Array.isArray(listed.workspaces)) state.chat.workspaces = listed.workspaces;
  }
  if (data.defaultWorkspace) state.defaultWorkspace = data.defaultWorkspace;
  if(!state.chat&&state.draftFollowsProject){
    const p=state.projects.find(p=>p.id===state.draftGroup);
    state.workspace=p?.workspace||'';state.draftWorkspaces=p?.workspaces||[];
  }
  state.loaded = true;
  state.loadError = null;
}

// The chat list's half of refresh(): folders, chats, tools and what is running, without
// rereading the open conversation (which can be tens of megabytes).
async function refreshList() {
  const revision = viewRevision;
  const request = refreshSequence;
  await saveChain.catch(() => {});
  await preferenceChain.catch(() => {});
  const version = liveSync?.revision || 0;
  const data = await api('/state?surface=workbench');
  // A full refresh started meanwhile, or a live change arrived: that one is newer.
  if (revision !== viewRevision || request !== refreshSequence || version !== (liveSync?.revision || 0)) return;
  if (state.chat && !data.chats.some(c => c.id === state.chat.id)) return refresh();
  applyStateList(data);
  globalThis.StarportMobileOffline?.saveState(state);
  renderWorkbenchPanels();
  globalThis.StarportAgentsRoom?.scheduleRender();
}

// Each document tracks only conversations actually displayed in this window.
const chatNavigation = {
  entries: [], cursor: -1, pending: null,
  target(direction) {
    const from = this.pending ? this.entries.indexOf(this.pending.entry) : this.cursor;
    const selectedId = this.pending?.entry.id ?? state.chat?.id;
    let i = from + direction;
    if (direction < 0 && !selectedId) i = from;
    for (; i >= 0 && i < this.entries.length; i += direction) {
      const entry = this.entries[i];
      if (entry.id !== selectedId && (entry.desk || state.chats.some(chat => chat.id === entry.id))) return entry;
    }
  },
  displayed(chat, entry) {
    if (entry && this.entries.includes(entry)) this.cursor = this.entries.indexOf(entry);
    else if (chat && this.entries[this.cursor]?.id !== chat.id) {
      this.entries.splice(this.cursor + 1, Infinity, { id: chat.id, desk: !!chat.options?.desk });
      this.cursor = this.entries.length - 1;
    }
    this.sync();
  },
  sync() {
    for (const [id, direction] of [['chat-back', -1], ['chat-forward', 1]]) {
      const button = document.getElementById(id);
      if (button) button.disabled = !(direction < 0 && projectsViewOpen && state.chat) && !this.target(direction);
    }
  },
  async move(direction) {
    if (direction < 0 && projectsViewOpen && state.chat) {
      closeProjectsView();
      markViewed();
      return;
    }
    let entry = this.target(direction);
    while (entry) {
      // Resolve rapid clicks from the requested position. Commit the actual
      // cursor only in showChat after the target has rendered.
      const navigation = this.pending = { entry };
      this.sync();
      try {
        await openChat(entry.id, { historyEntry: entry });
        return;
      } catch (error) {
        if (this.pending !== navigation) return;
        if (error.status !== 404) { toast(error.message); return; }
        const next = this.target(direction);
        const index = this.entries.indexOf(entry);
        if (index >= 0) {
          this.entries.splice(index, 1);
          if (index <= this.cursor) this.cursor--;
        }
        entry = next;
      } finally {
        if (this.pending === navigation) {
          this.pending = null;
          this.sync();
        }
      }
    }
  }
};

async function openChat(id, { includeMessageId, historyEntry, startup = false, requireOnline = false } = {}) {
  closeProjectsView();
  if (!historyEntry && chatNavigation.pending) {
    chatNavigation.pending = null;
    chatNavigation.sync();
  }
  globalThis.StarportAgentsRoom?.clearDraftCompanion?.();
  closeThemeCover(false);
  const revision = ++viewRevision;
  const request = ++chatLoadSequence;
  const valid = () => revision === viewRevision && request === chatLoadSequence;
  state.openingChat = request;
  let needsFill = false;
  try {
    const mobile = globalThis.StarportMobileOffline;
    const cached = await mobile?.readChat(id);
    if (!valid()) return;
    const sameChat = state.chat?.id === id;
    if (cached && !sameChat) showChat(id, cached, { historyEntry, cached: true, stickToBottom: !includeMessageId });
    if (globalThis.navigator?.onLine === false && mobile) {
      if (!cached && !sameChat) toast('此对话尚未保存在手机上，联网后可打开');
      return;
    }
    await saveChain.catch(() => {});
    if (!valid()) return;
    const version = liveSync?.revision || 0;
    const bindingEpoch = globalThis.StarportAgentsRoom?.chatCompanionEpoch();
    const query = new URLSearchParams({ paged: '1' });
    if (includeMessageId) query.set('include', includeMessageId);
    try {
      const data = await api('/chats/' + id + '?' + query);
      if (!valid() || (cached && version !== (liveSync?.revision || 0) && !includeMessageId)) return;
      needsFill = showChat(id, data, { historyEntry, keepScroll: sameChat || !!cached, stickToBottom: !includeMessageId, bindingEpoch });
      if (!includeMessageId && version === (liveSync?.revision || 0) && state.pendingWindowResyncChatId === id)
        state.pendingWindowResyncChatId = null;
      mobile?.saveChat(state);
      if (!startup) globalThis.StarportDrafts?.selection(id);
      liveSync?.reconcile();
    } catch (error) {
      if (!valid()) return;
      if (requireOnline || !mobile || (!error.network && !mobile.revoked)) throw error;
      if (!cached && !mobile.revoked) toast('此对话尚未保存在手机上，联网后可打开');
    }
  } finally {
    if (state.openingChat === request) {
      state.openingChat = 0;
      if (state.chat?.id && state.pendingWindowResyncChatId === state.chat.id) refresh().catch(() => {});
    }
  }
  if (valid() && needsFill && !includeMessageId) await fillMessageViewport();
}

let pendingConversationStick;

function showChat(id, data, { historyEntry, cached = false, keepScroll = false, stickToBottom = true, bindingEpoch } = {}) {
  const container = $('#conversation');
  const covered = document.body.classList.contains('world-fullscreen');
  cancelBottomStick?.sync();
  const stick = stickToBottom && (!keepScroll || pendingConversationStick === id ||
    cancelBottomStick || isConversationAtBottom(container));
  const scroll = container.scrollTop;
  cancelStickToBottom();
  cancelHistoryAnchor?.();
  applyChatSnapshot(data, state.chat?.id === id, cached, bindingEpoch);
  state.selectedId = id;
  globalThis.StarportWorkflows?.chatChanged?.();
  localStorage.setItem('hub-chat', id);
  approvalKey = '';
  chatNavigation.displayed(state.chat, historyEntry);
  renderView({ stickToBottom: false });
  restoreDraft();
  globalThis.StarportDrafts?.opened(id);
  if (stick && covered) pendingConversationStick = id;
  else if (stick && container.clientHeight > 0) stickConversationToBottom();
  else if (keepScroll) {
    container.scrollTo({ top: scroll, behavior: 'instant' });
    historyScrollTop = container.scrollTop;
  }
  $('.sidebar').classList.remove('open');
  globalThis.StarportMobileOffline?.render();
  globalThis.StarportNotifications?.report();
  return !covered && canFillMessageViewport(container);
}

const readRequests = new Set();
function viewedCompletion() {
  if (coverOpen || projectsViewOpen || document.body.classList.contains('world-fullscreen') ||
      document.hidden || !document.hasFocus() || !state.chat?.unread || state.run) return null;
  return state.messages.find(row => row.id === state.chat.last_assistant_id && row.status === 'complete') || null;
}

function markViewed() {
  const message = viewedCompletion();
  if (!message) return;
  const chatId = state.chat.id;
  const key = chatId + ':' + message.id;
  if (readRequests.has(key)) return;
  readRequests.add(key);
  api('/chats/' + chatId + '/read', 'POST', { messageId: message.id })
    .then(chat => {
      liveSync?.receive({ chatId, chat });
      renderGroups();
    })
    .catch(() => liveSync?.reconcile())
    .finally(() => readRequests.delete(key));
}

function newChat() {
  closeProjectsView();
  chatNavigation.pending = null;
  globalThis.StarportAgentsRoom?.clearDraftCompanion?.(true);
  closeThemeCover(false);
  cancelStickToBottom();
  cancelHistoryAnchor?.();
  viewRevision++;
  state.openingChat = 0;
  state.selected = null;
  // Read defaults afresh; a previous chat's goal/model/worktree belongs to that chat.
  state.options = {};
  state.chat = null;
  state.draftGroup = null;
  state.draftFollowsProject=true;
  state.workspace='';
  state.draftWorkspaces = [];
  state.messages = [];
  state.messagePage = { hasOlder: false };
  state.deferredMessages = null;
  state.pendingWindowResyncChatId = null;
  state.queue = [];
  state.queueVersion = -1;
  state.queuePaused = false;
  state.queuePauseReason = null;
  state.run = null;
  state.collabRunning = false;
  state.workflowRunning = false;
  state.collabQueueing = false;
  state.queueTarget = null;
  state.cachedChat = false;
  state.selectedId = null;
  globalThis.StarportMobileOffline?.render();
  approvalKey = '';
  localStorage.removeItem('hub-chat');
  renderView();
  restoreDraft();
  $('#prompt').focus();
  $('.sidebar').classList.remove('open');
}

function openEditor(title, fields, action) {
  editAction = action;
  $('#edit-heading').textContent = t(title);
  const body = $('#edit-fields');
  body.replaceChildren();
  for (const field of fields) {
    const input = el('input', { name: field.name, type: 'text', value: field.value || '' });
    body.append(el('label', {}, [t(field.label), input]));
  }
  $('#edit-dialog').showModal();
}
