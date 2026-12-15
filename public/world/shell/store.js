import { mergeBonds, mergeKeepsakeCatalog } from '../engine/bond-pack.js';
import { api, isEmbedded, params } from './api.js';
import { KEYBIND_STORAGE_KEY, MOVEMENT_STORAGE_KEY, DEFAULT_KEYBINDS, parseSavedKeybinds, normalizeMovementStyle, readPlayerSkinId,
  messageHasFileEdit, patchHasFileEdit, resolveWorldChatStatus } from '../catalog.js';

import { liveWorkStatus, sceneWorkflowSteps, mergeBusySnapshot } from './world-activity.js';
import { claimDraftWindow, createLayoutDrafts } from './layout-drafts.js';

import { requestLifetime } from './request-lifetime.js';

export const baseName = path => String(path || '').split(/[\\/]/).filter(Boolean).pop() || path || '';

export function createStore({ changed, toast, allowLayout, request = api, roomTimeout = 10_000 }) {
  function loadSavedKeybinds() {
    try {
      return parseSavedKeybinds(localStorage.getItem(KEYBIND_STORAGE_KEY));
    } catch { return DEFAULT_KEYBINDS; }
  }

  const app = {
    roomId: 'default',
    place: params.get('place') || (isEmbedded ? 'full' : 'window'),
    selectedChatId: params.get('chat') || null,
    immersive: isEmbedded ? params.get('immersive') === '1' : globalThis.sessionStorage?.getItem('starport-world-window-immersive') === '1',
    theme: globalThis.StarportTheme?.theme || 'sea',
    mode: 'roam',               // 'roam' | 'build'
    keybinds: loadSavedKeybinds(),
    movementStyle: normalizeMovementStyle(localStorage.getItem(MOVEMENT_STORAGE_KEY)),
    capturingKeyAction: null,
    hubState: { groups: [], chats: [], active: [], asking: [], awaitingApproval: [], defaultWorkspace: '' },
    bonds: Object.create(null),
    keepsakes: [], keepsakeCatalogVersion: -1,
    busyCompanionIds: new Set(), busyVersion: -1,
    wfState: { companions: [], rooms: {}, running: [], mounts: [] },
    worldState: { playerAvatar: 'preset:nav-male', avatars: [], customProps: [], avatarBindings: {}, activatedProviders: [], defaultCompanionsSeeded: false, avatarsDir: '', propsDir: '', roomFolders: [], mountedFolders: [], deskChats: [], activeWork: [], layout: null },
    layout: null,
    liveFileEdits: new Map(),
  };


  app.playerSkinId = readPlayerSkinId();
  app.lighting = 'day';
  function inferProviderFromHint(nm = '', vf = '') {
    const hay = `${nm || ''} ${vf || ''}`.toLowerCase();
    if (hay.includes('claude') || hay.includes('opus') || hay.includes('sonnet')) return 'claude';
    if (hay.includes('gemini') || hay.includes('antigravity')) return 'antigravity';
    if (hay.includes('gpt') || hay.includes('codex') || hay.includes('openai')) return 'codex';
    if (hay.includes('grok')) return 'grok';
    if (hay.includes('kimi') || hay.includes('moonshot')) return 'kimi';
    if (hay.includes('qwen') || hay.includes('千问') || hay.includes('通义')) return 'qwen';
    if (hay.includes('zcode') || hay.includes('glm') || hay.includes('zhipu') || hay.includes('智谱')) return 'zcode';
    if (hay.includes('codebuddy') || hay.includes('workbuddy') || hay.includes('hunyuan') || hay.includes('混元') || hay.includes('yuanbao') || hay.includes('元宝')) return 'codebuddy';
    if (hay.includes('ollama')) return 'ollama';
    if (hay.includes('minimax') || hay.includes('mcode')) return 'mcode';
    if (hay.includes('deepseek')) return 'deepseek';
    return 'codex';
  }

  function companionById(cid) {
    return (app.wfState.companions || []).find(c => c.id === cid) || null;
  }

  const currentRoomName = () => '小星球';

  function chatRecencyMs(c) {
    if (typeof c?.updated === 'string') {
      const t = Date.parse(c.updated);
      if (Number.isFinite(t)) return t;
    }
    if (typeof c?.created === 'string') {
      const t = Date.parse(c.created);
      if (Number.isFinite(t)) return t;
    }
    return 0;
  }

  function roomChats() {
    return (app.hubState.chats || [])
      .filter(c => !c.options?.desk)
      .sort((a, b) => chatRecencyMs(b) - chatRecencyMs(a) ||
        (Date.parse(b.created || '') || 0) - (Date.parse(a.created || '') || 0) || a.id.localeCompare(b.id));
  }

  function effectiveCompanionInCurrentRoom(companionId) {
    const comp = companionById(companionId);
    if (!comp) return null;
    const ov=app.wfState?.workbenchConfigs?.[companionId];
    if (!ov) return comp;
    return {
      ...comp,
      provider: ov.provider || comp.provider,
      model: typeof ov.model === 'string' ? ov.model : '',
      effort: typeof ov.effort === 'string' ? ov.effort : '',
      service: typeof ov.service === 'string' ? ov.service : '',
      options: ov.options && typeof ov.options === 'object' ? ov.options : comp.options,
    };
  }

  function resolveResidentModelSpec(res) {
    const comp = res?.companionId ? effectiveCompanionInCurrentRoom(res.companionId) : null;
    if (comp) {
      return {
        provider: comp.provider || 'claude',
        model: comp.model || '',
        effort: comp.effort || '',
        service: comp.service || '',
      };
    }
    const fallback = inferProviderFromHint(res?.name, res?.vrm);
    return {
      provider: res?.provider || fallback,
      model: res?.model || '',
      effort: res?.effort || '',
      service: res?.service || '',
    };
  }

  function recordLivePacketFileEdit(pkt) {
    if (!pkt || typeof pkt !== 'object' || !pkt.chatId) return false;
    const cid = pkt.chatId;
    if (Object.hasOwn(pkt, 'run') && !pkt.run) {
      return app.liveFileEdits.delete(cid);
    }
    if (pkt.message) {
      if (pkt.message.status && pkt.message.status !== 'running') {
        return app.liveFileEdits.delete(cid);
      }
      if (messageHasFileEdit(pkt.message)) {
        const had = app.liveFileEdits.has(cid);
        app.liveFileEdits.set(cid, { updatedAt: Date.now() });
        return !had;
      }
    }
    if (pkt.patch) {
      if (pkt.patch.fields?.status && pkt.patch.fields.status !== 'running') {
        return app.liveFileEdits.delete(cid);
      }
      if (patchHasFileEdit(pkt.patch)) {
        const had = app.liveFileEdits.has(cid);
        app.liveFileEdits.set(cid, { updatedAt: Date.now() });
        return !had;
      }
    }
    return false;
  }

  function getWorldStatusContext() {
    return {
      chats: app.hubState.chats || [],
      active: app.hubState.active || [],
      asking: app.hubState.asking || [],
      awaitingApproval: app.hubState.awaitingApproval || [],
      wfRunning: app.wfState.running || [],
      deskChats: app.worldState.deskChats || [],
    };
  }

  function doesResidentOwnChat(res, chat, spec = resolveResidentModelSpec(res)) {
    if (!res || !chat) return false;
    const boundCompId = app.worldState.chatCompanions?.[chat.id];
    if (boundCompId) return res.companionId === boundCompId;
    if (chat.provider === spec.provider) {
      const firstSameProv = (app.layout?.residents || []).find(r => resolveResidentModelSpec(r).provider === chat.provider);
      return !firstSameProv || firstSameProv.id === res.id;
    }
    return false;
  }

  function residentLiveWork(res) {
    if (!res) return null;
    const chats = new Map((app.hubState.chats || []).map(chat => [chat.id, chat]));
    const belongs = chatId => chats.has(chatId);
    const desks = (app.worldState.deskChats || []).filter(row => belongs(row.parentChatId));
    const steps = sceneWorkflowSteps(app.hubState.chats, app.wfState.running, res.companionId);
    const approval = new Set(app.hubState.awaitingApproval || []);
    const asking = new Set(app.hubState.asking || []);
    const live = new Set([...(app.hubState.active || []), ...asking, ...approval]);
    const spec = resolveResidentModelSpec(res);
    let best = null;

    function consider(chatId, parentChatId, { step, deskChatId, runId, collabRunId, editingFiles = false, statusText } = {}) {
      const displayChatId = parentChatId || chatId;
      const run = step || steps.find(row => deskChatId && row.deskChatId === deskChatId) ||
        steps.find(row => runId && row.runId === runId) ||
        steps.find(row => row.parentChatId === displayChatId && !row.queued && !row.deskChatId);
      const status = liveWorkStatus(chatId, { approval, asking,
        step: step || (deskChatId && run?.deskChatId === deskChatId ? run : undefined),
        editingFiles: editingFiles || app.liveFileEdits.has(chatId) });
      const rank = { 'awaiting-approval': 5, asking: 4, editingFiles: 3, running: 2, queued: 1 }[status];
      const labels = { 'awaiting-approval': '等待批准', asking: '等你回答问题', queued: '排队中',
        editingFiles: statusText || '正在处理文件', running: run ? '工作流执行中' : deskChatId ? '协作执行中' : '回复中' };
      const info = { kind: status === 'queued' ? 'queued' : 'running', status, chatId: displayChatId,
        parentChatId: run?.parentChatId || parentChatId || null, runId: run?.runId || runId,
        teamKey: collabRunId || run?.teamKey || parentChatId, deskChatId,
        started: run?.started, editingFiles: status === 'editingFiles', statusText,
        label: labels[status] };
      if (!best || rank > best.rank || (rank === best.rank && info.runId && !best.info.runId)) best = { rank, info };
    }

    for (const id of live) {
      const desk = desks.find(row => row.deskChatId === id);
      if (desk) {
        if (res.companionId && desk.companionId === res.companionId) consider(id, desk.parentChatId, { ...desk, deskChatId: id });
      } else if (belongs(id) && !chats.get(id).options?.desk && doesResidentOwnChat(res, chats.get(id), spec)) {
        const explicitOwner = app.worldState.chatCompanions?.[id];
        if (explicitOwner || !steps.some(row => row.parentChatId === id)) consider(id);
      }
    }
    for (const row of app.worldState.activeWork || []) {
      if (!belongs(row.parentChatId || row.chatId) || (!live.has(row.chatId) && !app.liveFileEdits.has(row.chatId))) continue;
      const direct = row.companionId ? res.companionId === row.companionId
        : doesResidentOwnChat(res, chats.get(row.chatId), spec);
      if (direct) consider(row.chatId, row.parentChatId, {
        ...row, deskChatId: row.parentChatId ? row.chatId : undefined,
      });
    }
    for (const step of steps) {
      if (step.queued || step.started) consider(step.deskChatId, step.parentChatId, { step, deskChatId: step.deskChatId });
    }
    return best?.info ?? null;
  }

  function residentUnreadInfo(res) {
    if (!res) return null;
    const spec = resolveResidentModelSpec(res);
    const ctx = getWorldStatusContext();
    for (const c of roomChats()) {
      if (!c.unread) continue;
      const { status } = resolveWorldChatStatus(c, ctx);
      if (status !== 'unread') continue;
      if (doesResidentOwnChat(res, c, spec)) {
        return {
          kind: 'unread',
          status: 'unread',
          chatId: c.id,
          editingFiles: false,
          label: '回答完成，待查看',
        };
      }
    }
    return null;
  }

  function residentStatusInfo(res) {
    return residentLiveWork(res) || residentUnreadInfo(res);
  }


  let refreshId = 0;
  let refreshRequest;
  let disposed = false;
  const lifecycle = new AbortController();
  let saveTimer = null;


  function residents() {
    return (app.layout?.residents || []).map(row => {
      const id = row.companionId;
      const companion = companionById(id);
      const config = app.wfState.workbenchConfigs?.[id];
      return {
        ...companion, ...row, ...resolveResidentModelSpec(row),
        appearanceProvider: companion?.provider ?? row.provider,
        gears: companion?.gears,
        worldChatProfileId: companion?.worldChatProfileId || '',
        worldChatEffort: companion?.worldChatEffort || '',
        avatarImage: config?.avatarImage ?? row.avatarImage ?? companion?.avatarImage,
        portrait: app.worldState.portraitBindings?.[id] ?? config?.portrait ?? row.portrait ?? companion?.portrait,
        vrm: app.worldState.avatarBindings?.[id] ?? config?.vrm ?? row.vrm ?? companion?.vrm,
      };
    });
  }

  let layouts;
  const draftsReady = claimDraftWindow(sessionStorage, navigator.locks).then(tabId => layouts = createLayoutDrafts({
    tabId, allowed: allowLayout,
    send: snapshot => {
      const lifetime = requestLifetime(roomTimeout);
      return request('/world/layout', 'PUT', snapshot, false, { keepalive: true, signal: lifetime.signal }).finally(lifetime.dispose);
    },
    storage: localStorage,
    changed(roomId) {
      if (app.roomId !== roomId || !app.layout) return;
      app.layout.room2d = layouts.current(roomId);
      const failure = layouts.status(roomId)?.failure;
      if (failure && failure !== lastSaveError) toast(failure.message);
      lastSaveError = failure;
      changed();
    },
  }));
  let lastSaveError = null;

  function getState(signal) {
    return request('/state?surface=planet', 'GET', undefined, false, { signal });
  }

  function fetchRoomDetails(roomId, signal) {
    const get = path => request(path, 'GET', undefined, false, { signal });
    return Promise.all([get('/workflows/state'), get('/world/state'), draftsReady]);
  }
  const retiredBonds = new Set();
  function mergeBondSnapshot(workflows) {
    mergeBonds(app.bonds, workflows.bonds);
    const active = new Set((workflows.companions || []).map(row => row.id));
    for (const id of Object.keys(app.bonds)) if (!active.has(id) || retiredBonds.has(id)) delete app.bonds[id];
  }
  function receiveBonds(bonds, deletedId, snapshot) {
    mergeKeepsakeCatalog(app, snapshot);
    if (deletedId) {
      retiredBonds.add(deletedId);
      delete app.bonds[deletedId];
    }
    mergeBonds(app.bonds, Object.fromEntries(Object.entries(bonds || {}).filter(([id]) => !retiredBonds.has(id))));
    changed();
  }
  function receiveBusy(snapshot) {
    if (mergeBusySnapshot(app, snapshot)) changed();
  }

  function applySnapshot(roomId, hub, workflows, world) {
    mergeBondSnapshot(workflows);
    mergeKeepsakeCatalog(app, workflows);
    mergeKeepsakeCatalog(app, world);
    mergeBusySnapshot(app, workflows);
    mergeBusySnapshot(app, world);
    app.hubState = hub;
    app.wfState = workflows;
    app.worldState = world;
    layouts.receive(roomId, world.room2d, world.legacyDraftScope);
    app.layout = { ...world.layout, room2d: layouts.current(roomId) };
    for (const [chatId] of app.liveFileEdits) {
      if (!hub.active?.includes(chatId)) app.liveFileEdits.delete(chatId);
    }
    for (const work of world.activeWork || []) {
      if (work.editingFiles) app.liveFileEdits.set(work.chatId, { updatedAt: Date.now() });
    }
  }

  async function refreshStates(entrySignal) {
    entrySignal?.throwIfAborted();
    if (disposed) return;
    refreshRequest?.abort();
    const controller = refreshRequest = new AbortController();
    const { signal, dispose: releaseRequest } = requestLifetime(roomTimeout, controller.signal, entrySignal);
    const roomId = app.roomId;
    const id = ++refreshId;
    try {
      const [hub, [workflows, world]] = await Promise.all([getState(signal), fetchRoomDetails(roomId, signal)]);
      signal.throwIfAborted();
      if (id !== refreshId) return;
      applySnapshot(roomId, hub, workflows, world);
      changed();
      return true;
    } catch (error) {
      if (!controller.signal.aborted && !entrySignal?.aborted) throw error;
    } finally {
      releaseRequest();
      if (refreshRequest === controller) refreshRequest = null;
    }
  }

  function editLayout(items) {
    if (layouts.edit(app.roomId, items)) scheduleSave();
  }

  function editHistory(direction) {
    if (layouts.history(app.roomId, direction)) scheduleSave();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushPendingSave, 260);
  }

  function flushPendingSave() {
    clearTimeout(saveTimer);
    return layouts?.flush(app.roomId);
  }

  function retryLayout() {
    clearTimeout(saveTimer);
    return layouts.flush(app.roomId, true);
  }

  window.addEventListener('pagehide', () => flushPendingSave(), { signal: lifecycle.signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushPendingSave();
  }, { signal: lifecycle.signal });
  function dispose() {
    disposed = true;
    lifecycle.abort();
    refreshRequest?.abort();
    clearTimeout(saveTimer);
  }
  return { app, dispose, suspendRefresh: () => refreshRequest?.abort(), residents, receiveBonds, receiveBusy, refreshStates, editLayout, editHistory, retryLayout, flushPendingSave,
    layoutStatus: () => layouts?.status(app.roomId),
    companionById, currentRoomName, roomChats,
    effectiveCompanionInCurrentRoom, resolveResidentModelSpec, doesResidentOwnChat,
    recordLivePacketFileEdit, getWorldStatusContext, residentStatusInfo, residentLiveWork };
}
