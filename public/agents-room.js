'use strict';

// Rooms & Companions: unified companion sidebar (upper companion list + model/effort/mode,
// right-middle packed settings button, lower 2D character portrait), 2D <-> 3D room roster sync,
// @mentions and mounted workflows.
globalThis.StarportAgentsRoom = (() => {
  const Room = {};
  const W = globalThis.StarportWorkflows;
  const tr = (text, values) => globalThis.StarportI18n?.t(text, values) || text.replace(/\{(\w+)\}/g, (match, key) => values?.[key] ?? match);
  const { el, icon, avatar, previewAvatars, iconButton, showDialog, isCurrentDialog, closeDialog, confirmDialog, menu, effortName, requireGearSupport, gearUpgradeError, verifyGearList } = globalThis.StarportUI;
  const isImplicitDefaultGear = gear => globalThis.StarportUI?.isImplicitDefaultGear?.(gear);
  const hasModel = (gear, fallback) => !!gear?.model?.trim() && ((gear.provider || fallback) !== 'deepseek' || !!gear.service?.trim());
  const setup = () => globalThis.StarportSetup;
  const readinessLabels = { 'select-model': '请选择模型', login: '去登录', recheck: '重新检测', connect: '去接入' };
  const readinessRank = { ready: 0, 'select-model': 1, login: 2, recheck: 2, connect: 3 };
  const gearDisplayName = gear => globalThis.StarportUI?.gearDisplayName?.(gear) || gear?.name || tr('请选择模型');

  const PREFS_KEY = 'starport-room-ui';
  const prefs = (() => {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY) || 'null') || {};
    } catch {
      return {};
    }
  })();
  prefs.collabRules ||= {};
  prefs.collabMode ||= {};
  prefs.oneWay ||= {};
  if (!prefs.activeTab || prefs.activeTab === 'harness' || !prefs.migratedCompanionTabV1) {
    prefs.activeTab = 'companion';
    prefs.migratedCompanionTabV1 = true;
  }
  const savePrefs = () => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  };

  // --- World metadata, portraits, chat-companion bindings & BroadcastChannel -------------------
  const worldMeta = {
    loaded: false,
    loading: false,
    avatars: [],
    avatarBindings: {},
    portraits: [],
    portraitBindings: {},
    portraitGalleries: {},
    companionAvatars: [],
    companionBehaviors: {},
    templateAvatarBindings: {},
    templatePortraitBindings: {},
    templateCompanionBehaviors: {},
    activatedProviders: [],
    chatCompanions: {},
  };
  let draftCompanionId = null;
  let draftCompanionGroup = null;
  let draftCompanionVersion = 0;
  let draftDetachedProvider = null;
  let worldChannel = null;
  try {
    if (typeof BroadcastChannel === 'function') {
      worldChannel = new BroadcastChannel('starport-world');
    }
  } catch {}

  function broadcastWorldSync(msg) {
    try {
      worldChannel?.postMessage(msg);
    } catch {}
  }

  function applyWorldMetaPayload(meta) {
    if (!meta || typeof meta !== 'object') return;
    worldMeta.loaded = true;
    if (Array.isArray(meta.avatars)) worldMeta.avatars = meta.avatars;
    if (meta.avatarBindings && typeof meta.avatarBindings === 'object') {
      worldMeta.templateAvatarBindings = { ...meta.avatarBindings };
      worldMeta.avatarBindings = { ...(meta.roomAvatarBindings || meta.avatarBindings) };
    }
    if (Array.isArray(meta.portraits)) worldMeta.portraits = meta.portraits;
    if (meta.portraitGalleries) {
      worldMeta.portraitGalleries = meta.portraitGalleries;
      globalThis.StarportWorkshop?.renderPortraitDetails?.();
    }
    if (Object.hasOwn(meta, 'worldArt')) worldMeta.worldArt = meta.worldArt;
    if (meta.portraitBindings && typeof meta.portraitBindings === 'object') {
      worldMeta.templatePortraitBindings = { ...meta.portraitBindings };
      worldMeta.portraitBindings = { ...(meta.roomPortraitBindings || meta.portraitBindings) };
    }
    if (Array.isArray(meta.companionAvatars)) {
      worldMeta.companionAvatars = meta.companionAvatars;
      // A versioned address means the picture arrived after a placeholder was shown.
      for (const { filename, url } of meta.companionAvatars) {
        const version = /[?&]v=(\w+)/.exec(url || '')?.[1];
        if (version) StarportUI.refreshAvatar?.(filename, version);
      }
    }
    if (meta.companionBehaviors && typeof meta.companionBehaviors === 'object') {
      worldMeta.templateCompanionBehaviors = { ...meta.companionBehaviors };
      worldMeta.companionBehaviors = { ...(meta.roomCompanionBehaviors || meta.companionBehaviors) };
    }
    if (Array.isArray(meta.activatedProviders)) worldMeta.activatedProviders = meta.activatedProviders;
    if (meta.chatCompanions && typeof meta.chatCompanions === 'object') {
      worldMeta.chatCompanions = { ...worldMeta.chatCompanions, ...meta.chatCompanions };
      globalThis.refreshReplyAuthorNames?.();
    }
  }

  let worldMetaRefresh;
  let worldMetaRefreshAgain = false;
  function refreshWorldMeta() {
    if (typeof api !== 'function') return Promise.resolve(worldMeta);
    if (worldMetaRefresh) {
      worldMetaRefreshAgain = true;
      return worldMetaRefresh;
    }
    worldMeta.loading = true;
    worldMetaRefresh = (async () => {
      do {
        worldMetaRefreshAgain = false;
        try {
          const { chatCompanions, ...appearance } = await api('/world/companions');
          applyWorldMetaPayload(appearance);
        } catch {
          // Ignore transient load error in standalone unit fixtures
        }
      } while (worldMetaRefreshAgain);
      worldMeta.loading = false;
      worldMetaRefresh = null;
      return worldMeta;
    })();
    return worldMetaRefresh;
  }

  function builtinPortraitUrl(comp) {
    const key = comp?.builtinKey;
    if (!key?.startsWith('default_')) return '';
    const stem = key === 'default_codebuddy' ? 'hunyuan' : key.slice('default_'.length);
    return ['chatgpt', 'gemini', 'claude', 'deepseek', 'kimi', 'glm', 'qwen', 'grok', 'minimax', 'hunyuan'].includes(stem)
      ? '/world/companion-portraits/' + stem + '.png' : '';
  }

  function portraitUrlForCompanion(comp) {
    if (!comp) return '';
    const gallery = worldMeta.portraitGalleries[comp.id];
    if (gallery) return gallery.items.find(item => item.id === gallery.current)?.src || '';
    const filename = comp.portrait ?? worldMeta.portraitBindings?.[comp.id];
    if (!filename && comp.portrait === undefined && worldMeta.loaded) return builtinPortraitUrl(comp);
    if (!filename) return '';
    const meta = (worldMeta.portraits || []).find(pt => pt.filename === filename);
    return meta?.url || `/api/world/portrait?name=${encodeURIComponent(filename)}`;
  }

  function portraitName(item) {
    if (item.id.startsWith('custom:')) return item.name;
    return globalThis.StarportI18n?.language === 'en' && item.nameEn ? item.nameEn : tr(item.name);
  }

  function portraitCredit(item) {
    if (!item?.credit) return null;
    return item.source
      ? el('a', { class: 'companion-portrait-credit', href: item.source, target: '_blank', rel: 'noopener noreferrer',
        onclick: event => event.stopPropagation() }, [tr(item.credit), icon('external')])
      : el('span', { class: 'companion-portrait-credit', text: tr(item.credit) });
  }

  function portraitThumbnails(items, onSelect, onRemove) {
    const buttons = items.map(item => el('button', {
      class: 'companion-portrait-thumbnail', type: 'button', title: portraitName(item),
      onclick: () => onSelect(item.id)
    }, [
      portraitThumbnail(item),
      el('span', { text: portraitName(item) })
    ]));
    const node = el('div', { class: 'companion-portrait-thumbnails', role: 'group', 'aria-label': tr('立绘库') },
      buttons.map((button, index) => onRemove && /^(custom:|draft$)/.test(items[index].id)
        ? globalThis.StarportUI.removableTile(button, tr('删除立绘'), () => onRemove(items[index])) : button));
    return { node, select(id, reveal = false) {
      buttons.forEach((button, index) => {
        const selected = items[index].id === id;
        button.setAttribute('aria-pressed', String(selected));
        if (selected && reveal) {
          const cell = button.getBoundingClientRect();
          const strip = node.getBoundingClientRect();
          if (cell.left < strip.left) node.scrollLeft += cell.left - strip.left;
          else if (cell.right > strip.right) node.scrollLeft += cell.right - strip.right;
        }
      });
    } };
  }

  function portraitThumbnail(item) {
    const source = item.preview || item.src;
    const placeholder = el('span', { 'aria-hidden': 'true', text: '◇' });
    if (!source) return placeholder;
    const image = el('img', { src: source, alt: '', loading: 'lazy', draggable: 'false' });
    image.onerror = () => {
      if (item.src && image.getAttribute('src') !== item.src) image.src = item.src;
      else image.replaceWith(placeholder);
    };
    return image;
  }

  function refreshWorkshopArt(packet) {
    if (packet && packet.action !== 'catalog' && !['portrait', 'world'].includes(packet.item?.type) &&
        !/^(portrait-|planet-character-)/.test(packet.id || '')) return;
    return refreshWorldMeta().finally(() => {
      scheduleRender();
      window.dispatchEvent(new Event('starport-portrait-gallery-changed'));
    });
  }

  function workshopPortrait(packageId, target) {
    const galleries = worldMeta.portraitGalleries;
    const find = gallery => gallery?.items.find(item => item.packageId === packageId && !item.id.startsWith('legacy:'));
    const direct = Object.hasOwn(galleries, target) ? find(galleries[target]) : undefined;
    if (direct) return { companionId: target, portrait: direct, current: galleries[target].current };
    for (const [companionId, gallery] of Object.entries(galleries)) {
      const portrait = find(gallery);
      if (portrait) return { companionId, portrait, current: gallery.current };
    }
  }

  async function savePortraitSelection(companionId, selection, upload, chosen, confirmedDigest) {
    const item = chosen || worldMeta.portraitGalleries[companionId]?.items.find(row => row.id === selection);
    return StarportWorkshopPortrait.operate(item?.packageId, async () => {
      const allowDownload = Boolean(selection && item?.packageId && item.downloadable && !item.src &&
        confirmedDigest && item.sha256 === confirmedDigest);
      let gallery;
      try {
        ({ gallery } = await api('/world/portrait', 'POST', {
          companionId, selection, upload, allowDownload, sha256: allowDownload ? item.sha256 : undefined
        }));
      } catch (error) {
        if (error.status === 409) await refreshWorkshopArt();
        throw error;
      }
      if (!gallery) throw new Error(tr('未能保存立绘'));
      if (allowDownload) StarportWorkshopPortrait.restorePreview(item.packageId);
      return portraitGalleryChanged(companionId, gallery);
    });
  }

  function portraitGalleryChanged(companionId, gallery) {
    if (worldMetaRefresh) worldMetaRefreshAgain = true;
    worldMeta.portraitGalleries[companionId] = gallery;
    globalThis.StarportWorkshop?.renderPortraitDetails?.();
    broadcastWorldSync({ type: 'portrait-changed' });
    scheduleRender();
    window.dispatchEvent(new Event('starport-portrait-gallery-changed'));
    return gallery;
  }

  // Resolves to null when the user keeps the picture.
  async function deletePortraitUpload(companionId, item) {
    if (!window.confirm(tr('删除立绘「{name}」？如果正在使用，会换回默认立绘。', { name: portraitName(item) }))) return null;
    const { gallery } = await api('/world/portrait', 'DELETE', { companionId, selection: item.id });
    return portraitGalleryChanged(companionId, gallery);
  }

  async function removePortraitFiles(id) {
    StarportWorkshopPortrait.suppressPreview(id);
    return StarportWorkshopPortrait.operate(id, async () => {
      try { return await api('/workshop/' + encodeURIComponent(id), 'DELETE'); }
      finally { await refreshWorkshopArt(); }
    });
  }

  // --- Current room & effective companion roster (100% locked with Little Planet) ------------
  function currentGroupId() {
    return state.chat ? state.chat.project_id : state.draftGroup;
  }

  function effectiveCompanionInRoom(id, gid = currentGroupId()) {
    if (!id) return null;
    const companion = W.companion(id);
    return companion && withGear(companion, rememberedGear(companion, gid));
  }

  function workbenchMembers(groupId = currentGroupId()) {
    const all = W.companions();
    if (!all.length) return [];
    const ids = W.data?.workbenchOrder || all.map(c => c.id);
    return ids.map(id => effectiveCompanionInRoom(id, groupId)).filter(Boolean);
  }

  function roomInfo(gid) {
    const group = gid ? (state.projects || []).find(g => g.id === gid) : null;
    return group
      ? { groupId: gid, group, title: group.name, members: workbenchMembers(gid) }
      : { groupId: null, group: null, title: tr('个人工作台'), members: workbenchMembers(null) };
  }

  const currentRoom = () => roomInfo(currentGroupId());
  function mentionMembers() {
    if (W.status !== 'ready') return [];
    const members = workbenchMembers();
    const current = activeCompanion();
    return current && !members.some(c => c.id === current.id) ? [...members, current] : members;
  }
  const roomMounts = gid => W.projectMountsFor?.(gid) || [];

  function companionForProvider(providerId, gid = currentGroupId()) {
    if (!providerId || W.status !== 'ready') return null;
    const matching = roomInfo(gid).members.filter(c => c.provider === providerId);
    return matching.find(c => (c.defaultProvider || c.provider) === providerId) || matching[0] || null;
  }

  function companionUsesProvider(companion, providerId) {
    if (!companion || !providerId) return false;
    const defaultProvider = companion.defaultProvider || companion.provider;
    return companion.provider === providerId || defaultProvider === providerId ||
      (companion.gears || []).some(gear => (gear.provider || defaultProvider) === providerId);
  }

  function replyCompanion(providerId) {
    if (W.status !== 'ready') return null;
    const id = worldMeta.chatCompanions?.[state.chat?.id];
    const bound = effectiveCompanionInRoom(id);
    return companionUsesProvider(bound, providerId) ? bound : companionForProvider(providerId);
  }

  function activeCompanion() {
    if (W.status !== 'ready') return null;
    const qt = typeof activeQueueTarget === 'function' ? activeQueueTarget() : null;
    const pid = typeof currentId === 'function' ? currentId() : null;
    const gid = currentGroupId();
    const chatId = state.chat?.id || null;
    if (qt) {
      if (qt.companionId) {
        const bound = effectiveCompanionInRoom(qt.companionId, gid);
        if (bound) {
          const gear = bound.gears?.find(g => g.id === qt.gearId);
          return gear ? { ...bound, provider: gear.provider || bound.provider, gearId: gear.id,
            model: gear.model, effort: gear.effort, service: gear.service } : bound;
        }
      }
      return Object.hasOwn(qt, 'companionId') ? null : activeCompanionFallback(pid, gid, chatId);
    }
    if (chatId) {
      const boundId = Object.hasOwn(state.chat, 'boundCompanionId') ? state.chat.boundCompanionId : worldMeta.chatCompanions?.[chatId];
      const bound = boundId ? effectiveCompanionInRoom(boundId, gid) : null;
      return bound;
    } else {
      return draftCompanion(gid);
    }
  }

  let fallbackSelection;
  function activeCompanionFallback(providerId, groupId, chatId) {
    const key = JSON.stringify([providerId, groupId, chatId]);
    const previous = fallbackSelection?.key === key && fallbackSelection.id;
    const fromRoom = previous && roomInfo(groupId).members.find(c => c.id === previous && c.provider === providerId);
    const companion = fromRoom || companionForProvider(providerId, groupId);
    fallbackSelection = { key, id: companion?.id };
    return companion;
  }

  function runningChatCompanionId() {
    if (!state.run || !state.chat?.id) return null;
    if (state.run.companionId === null) return null;
    if (typeof state.run.companionId === 'string' && state.run.companionId) return state.run.companionId;
    if (W.status !== 'ready') return null;
    const gid = currentGroupId();
    const pid = state.run.provider || state.chat.provider;
    const boundId = worldMeta.chatCompanions?.[state.chat.id];
    const bound = boundId ? effectiveCompanionInRoom(boundId, gid) : null;
    if (companionUsesProvider(bound, pid)) return bound.id;
    return companionForProvider(pid)?.id || null;
  }

  function activeCompanionPillText(providerObj) {
    if (globalThis.unselectedComposerTarget?.()) return tr('请选择模型');
    const comp = activeCompanion();
    return comp ? comp.name + ' ' + gearDisplayName(composerGear(comp, providerObj)) : providerObj?.name || tr('请选择模型');
  }

  function composerGear(comp, providerObj) {
    const id = providerObj?.id || comp?.provider;
    return resolveComposerGear(comp, id, typeof opts === 'function' && id ? opts(id) : {});
  }

  function resolveComposerGear(comp, providerId, options) {
    if (!comp?.gears?.length) return;
    const queue = typeof activeQueueTarget === 'function' && activeQueueTarget();
    if (queue?.gearId) return globalThis.StarportQueue?.matchingGear?.(comp, providerId, options, queue.gearId);
    if (comp.gearTemporary || (comp.hasRoomOverride && !Object.hasOwn(comp, 'gearId'))) {
      return globalThis.StarportQueue?.matchingGear?.(comp, providerId, options, comp.gearId);
    }
    return comp.gears.find(gear => gear.id === comp.gearId) || comp.gears[0];
  }

  function activeCompanionPillTitle(providerObj) {
    if (globalThis.unselectedComposerTarget?.()) return tr('请选择模型');
    const comp = activeCompanion();
    const gear = composerGear(comp, providerObj);
    const readiness = comp && !state.chat && companionReadiness(comp, currentGroupId(), comp);
    return comp ? [comp.name, gearDisplayName(gear), gear && modelLine(withGear(comp, gear)),
      readiness && readiness.state !== 'ready' && tr(readinessLabels[readiness.state])].filter(Boolean).join(' · ') :
      providerObj?.name || tr('请选择模型');
  }

  function renderComposerProvider(providerObj) {
    globalThis.StarportPermissions?.render();
    const pill = document.getElementById('composer-provider');
    if (!pill) return;
    const comp = activeCompanion();
    delete pill.dataset.i18n;
    if (globalThis.unselectedComposerTarget?.()) {
      delete pill.dataset.readiness;
      pill.title = pill.textContent = tr('请选择模型');
      return;
    }
    if (comp && !state.chat) pill.dataset.readiness = companionReadiness(comp, currentGroupId(), comp).state;
    else delete pill.dataset.readiness;
    pill.title = activeCompanionPillTitle(providerObj);
    pill.replaceChildren(...(comp ? [
      avatar(comp, 'composer-provider-avatar'),
      el('span', { class: 'composer-provider-name', text: comp.name }),
      el('span', { class: 'composer-provider-gear', text: gearDisplayName(composerGear(comp, providerObj)) })
    ] : [providerObj?.name || tr('请选择模型')]));
  }

  let draftGearId = null, inheritedDraft = null;
  const draftChoiceKey = groupId => 'starport-draft-target:' + (groupId ?? '');
  function draftChoice(groupId) {
    if (draftCompanionGroup === (groupId ?? null) && (draftCompanionId || draftDetachedProvider))
      return { id: draftCompanionId, provider: draftDetachedProvider, gearId: draftGearId };
    try { return JSON.parse(sessionStorage.getItem(draftChoiceKey(groupId))); } catch { return null; }
  }

  function draftCompanion(groupId = currentGroupId()) {
    const choice = draftChoice(groupId);
    if (choice?.provider && provider(choice.provider)) return null;
    const selected = choice?.id && W.companion(choice.id);
    if (selected) return withGear(selected, selected.gears?.find(gear => gear.id === choice.gearId) || rememberedGear(selected, groupId, null));
    const inherited = inheritedDraft && inheritedDraft.groupId === groupId && W.companion(inheritedDraft.id);
    const inheritedGear = inherited?.gears?.find(gear => gear.id === inheritedDraft.gearId);
    if (hasModel(inheritedGear, inherited?.provider)) return withGear(inherited, inheritedGear);
    const remembered = W.companion(localStorage.getItem('hub-companion'));
    const rememberedChoice = remembered && rememberedGear(remembered, groupId, null);
    if (hasModel(rememberedChoice, remembered?.provider)) return withGear(remembered, rememberedChoice);
    const candidates = workbenchMembers(groupId).map(c => W.companion(c.id) || c)
      .flatMap(comp => {
        const gear = readyGear(comp, groupId);
        return gear ? [withGear(comp, gear)] : [];
      });
    return candidates.find(comp => setup()?.canSelect(provider(comp.provider))) || candidates[0] || null;
  }

  function readyGear(companion, groupId = currentGroupId()) {
    const chosen = rememberedGear(companion, groupId, null);
    const usable = check => gear => hasModel(gear, companion.provider) && check?.(provider(gear.provider || companion.provider));
    const canRun = usable(setup()?.canRun);
    if (hasModel(chosen, companion.provider)) return canRun(chosen) ? chosen : null;
    return companion.gears?.find(usable(setup()?.canSelect)) || companion.gears?.find(canRun) || null;
  }

  function companionReadiness(companion, groupId = currentGroupId(), selected = activeCompanion()) {
    const base = W.companion(companion.id) || companion;
    const chosen = selected?.id === base.id ? composerGear(selected, null) : rememberedGear(base, groupId);
    const configuredGear = hasModel(chosen, base.provider) ? chosen : null;
    const preferred = configuredGear?.provider || base.provider;
    const gear = configuredGear
      ? (setup()?.canRun(provider(preferred)) ? configuredGear : null)
      : readyGear(base, groupId);
    const readiness = setup()?.readiness(base.provider, preferred, gear, !!configuredGear) ||
      { state: gear ? 'ready' : 'select-model', gear, id: preferred, direct: true };
    return { ...readiness, configuredGear };
  }

  function displayMembers(members, groupId = currentGroupId()) {
    const active = activeCompanion();
    const entries = members.map(comp => [comp, companionReadiness(comp, groupId, active)]);
    return W.data?.workbenchOrderCustom ? entries :
      entries.sort(([, a], [, b]) => readinessRank[a.state] - readinessRank[b.state]);
  }

  function setDraftCompanion(id, detachedProvider = null, gearId = null) {
    inheritedDraft = null;
    draftGearId = gearId;
    draftCompanionId = id;
    draftCompanionGroup = state.draftGroup ?? null;
    draftDetachedProvider = detachedProvider;
    if (id || detachedProvider) {
      try { sessionStorage.setItem(draftChoiceKey(state.draftGroup), JSON.stringify({ id, provider: detachedProvider, gearId })); } catch {}
    }
    return ++draftCompanionVersion;
  }

  function captureDraftCompanion(providerId, groupId) {
    const companion = draftCompanion(groupId);
    return { version: draftCompanionVersion, companion: companion?.provider === providerId ? companion : null };
  }

  function draftCompanionIsCurrent(draft) {
    return draft?.version === draftCompanionVersion;
  }

  async function confirmDraftCompanion(chat, draft, gearId) {
    const id = draft?.companion?.id;
    if (id) {
      if (!Object.hasOwn(chat, 'boundCompanionId')) {
        await bindChatCompanionOnServer(chat.id, id, gearId);
      } else if (chat.boundCompanionId !== id) {
        throw new Error(tr('草稿伙伴的生效厂商已改变，请重新选择伙伴'));
      }
      writeChatCompanion(chat.id, id);
      localStorage.setItem('hub-companion', id);
      if (chat.lastDirectGearIds && W.data) W.data.lastDirectGearIds = chat.lastDirectGearIds;
    }
    return id;
  }

  let chatCompanionEpoch = 0;
  const bindingEpochs = new Map();
  const bindingWrites = new Map();

  function writeChatCompanion(chatId, companionId) {
    bindingEpochs.set(chatId, ++chatCompanionEpoch);
    applyChatCompanion(chatId, companionId);
  }

  function applyChatCompanion(chatId, companionId) {
    if (companionId) worldMeta.chatCompanions[chatId] = companionId;
    else delete worldMeta.chatCompanions[chatId];
    if (state.chat?.id === chatId) state.chat.boundCompanionId = companionId ?? null;
  }

  function syncChatCompanions(bindings, since) {
    const next = { ...bindings };
    for (const [id, epoch] of bindingEpochs) {
      if (epoch <= since && !bindingWrites.has(id)) continue;
      if (Object.hasOwn(worldMeta.chatCompanions, id)) next[id] = worldMeta.chatCompanions[id];
      else delete next[id];
    }
    worldMeta.chatCompanions = next;
    const chat = state.chat;
    if (chat?.project_bound && !chat.options?.desk && !state.cachedChat) applyChatCompanion(chat.id, next[chat.id]);
  }

  function syncChatSnapshotBinding(chat, since) {
    if (!chat || !Object.hasOwn(chat, 'boundCompanionId')) return;
    const { id, boundCompanionId } = chat;
    const previous = worldMeta.chatCompanions[id] ?? null;
    if (bindingWrites.has(id) || bindingEpochs.get(id) > since) applyChatCompanion(id, previous);
    else if (previous !== boundCompanionId) writeChatCompanion(id, boundCompanionId);
  }

  function bindChatCompanionOnServer(chatId, companionId, gearId, options) {
    const preceding = bindingWrites.get(chatId);
    const confirmed = preceding?.confirmed || { id: worldMeta.chatCompanions[chatId] };
    writeChatCompanion(chatId, companionId);
    globalThis.refreshReplyAuthorNames?.();
    const job = Promise.resolve(preceding?.job).catch(() => {}).then(async () => {
      const result = await api('/workbench/chats/'+chatId+'/companion', 'POST', { companionId: companionId || null, gearId, options });
      if ((result?.chatCompanions?.[chatId] ?? null) !== (companionId ?? null)) throw new Error(tr('未能绑定草稿伙伴'));
      confirmed.id = companionId;
      if (result.lastDirectGearIds && W.data) W.data.lastDirectGearIds = result.lastDirectGearIds;
      if (bindingWrites.get(chatId)?.job === job) {
        if (state.chat?.id === chatId && result.chat) Object.assign(state.chat, result.chat);
        applyChatCompanion(chatId, companionId);
      }
      return bindingWrites.get(chatId)?.job === job;
    }).catch(error => {
      if (bindingWrites.get(chatId)?.job === job) writeChatCompanion(chatId, confirmed.id);
      throw error;
    }).finally(() => {
      bindingEpochs.set(chatId, ++chatCompanionEpoch);
      if (bindingWrites.get(chatId)?.job === job) bindingWrites.delete(chatId);
    });
    bindingWrites.set(chatId, { job, confirmed });
    return job;
  }

  function companionPermissions(comp) {
    const values = { ...comp.options };
    if (comp.provider === 'codex') {
      const mode = values.permissionMode;
      values.permissionMode = mode === 'read-only' ? 'ask' : mode || 'ask';
      values.sandbox = mode === 'read-only' ? 'read-only' : mode === 'full-access' ? 'danger-full-access' : values.sandbox || 'workspace-write';
    }
    return values;
  }

  function reconcileActiveCompanionOptions() {
    if (W.status !== 'ready' || state.chat || typeof opts !== 'function') return;
    const companion = draftCompanion();
    const previous = state.selected;
    const detached = draftChoice(state.draftGroup)?.provider;
    state.selected = companion?.provider || (provider(detached) ? detached : null);
    if (companion) {
      if (!draftChoice(state.draftGroup)) inheritedDraft = { groupId: currentGroupId(), id: companion.id, gearId: companion.gearId };
      const current = opts(companion.provider);
      const next = companionTargetOptions(companion, current);
      if (JSON.stringify(state.options[companion.provider]) !== JSON.stringify(next)) {
        state.options[companion.provider] = next;
        if (typeof renderFeatures === 'function') return renderFeatures();
      }
    }
    if (previous !== state.selected && typeof renderFeatures === 'function') renderFeatures();
  }

  function refreshSavedGlobalCompanion(id) {
    if (activeCompanion()?.id !== id) return;
    const effective = effectiveCompanionInRoom(id, currentGroupId());
    if (!effective || effective.gearTemporary || (effective.hasRoomOverride && !Object.hasOwn(effective, 'gearId'))) return;
    return selectCompanion(effective);
  }

  async function applySavedCompanionToActiveChat(savedComp, { switchIfRequested = false } = {}) {
    if (!savedComp) return;
    if (activeCompanion()?.id === savedComp.id || switchIfRequested) await selectCompanion(savedComp);
    else scheduleRender();
  }

  function companionTargetOptions(comp, baseOpts) {
    return {
      ...baseOpts,
      ...companionPermissions(comp),
      ...(['codex', 'claude'].includes(comp.provider) ? { fastMode: comp.options?.fastMode === true } : {}),
      model: comp.model || '',
      effort: comp.effort || '',
      ...(comp.provider === 'deepseek' ? { provider: comp.service || '' } : {})
    };
  }

  async function selectCompanion(comp, isCurrent = () => true) {
    if (!comp || !isCurrent()) return false;
    localStorage.setItem('hub-companion', comp.id);
    const defer = typeof queueTargetShouldDefer === 'function' ? queueTargetShouldDefer() :
      state.chat && (state.run || state.collabRunning || state.workflowRunning);
    if (defer && typeof setQueueTarget === 'function') {
      const p = typeof provider === 'function' ? provider(comp.provider) : null;
      const baseOpts = p && typeof providerSavedOptions === 'function' ? providerSavedOptions(p) : {};
      const nextOpts = companionTargetOptions(comp, baseOpts);
      setQueueTarget(comp.provider, { companionId: comp.id, gearId: comp.gearId || comp.gears?.[0]?.id || null, options: nextOpts, dirty: true });
      if (typeof renderFeatures === 'function') renderFeatures();
      else scheduleRender();
      if (document.getElementById('companion-gears')) renderSidebarGears(comp, currentRoom());
      globalThis.renderRun?.();
      return true;
    }
    if (state.chat && typeof forgetQueueTarget === 'function') forgetQueueTarget(state.chat.id);
    const chat = state.chat;
    const chatId = chat?.id;
    const group = currentGroupId();
    const sameView = () => isCurrent() && chatId === state.chat?.id && group === currentGroupId();
    if (chatId) {
      try {
        if (!await bindChatCompanionOnServer(chatId, comp.id, comp.gearId) || !sameView()) return;
      } catch (error) { toast(error.message); scheduleRender(); return; }
    } else {
      setDraftCompanion(comp.id, null, comp.gearId);
      state.selected = comp.provider;
      state.options[comp.provider] = companionTargetOptions(comp, opts(comp.provider));
      if (comp.gearId) {
        const previous = W.data?.lastDirectGearIds;
        const scopes = group ? ['default', group] : ['default'];
        const remembered = { ...previous };
        for (const scope of scopes) remembered[scope] = { ...previous?.[scope], [comp.id]: comp.gearId };
        if (W.data) W.data.lastDirectGearIds = remembered;
        scheduleRender();
        try {
          const result = await api('/workbench/direct-gear', 'POST', { projectId: group, companionId: comp.id, gearId: comp.gearId });
          if (W.data && result.lastDirectGearIds) W.data.lastDirectGearIds = result.lastDirectGearIds;
        } catch (error) {
          if (W.data?.lastDirectGearIds === remembered) W.data.lastDirectGearIds = previous;
          toast(error.message);
        }
      }
    }
    if (!sameView()) return;
    if (typeof renderFeatures === 'function') renderFeatures();
    else scheduleRender();
    if (document.getElementById('companion-gears')) renderSidebarGears(comp, currentRoom());
    return true;
  }

  async function selectProviderOrCompanion(providerId) {
    const comp = companionForProvider(providerId);
    if (comp) {
      await selectCompanion(comp);
      return;
    }
    const chat = state.chat;
    const chatId = chat?.id;
    if (chatId && (typeof queueTargetShouldDefer === 'function' ? queueTargetShouldDefer() :
      state.run || state.collabRunning || state.workflowRunning)) return switchProvider(providerId);
    if (chatId) {
      if (typeof forgetQueueTarget === 'function') forgetQueueTarget(chatId);
      try { if (!await bindChatCompanionOnServer(chatId, null)) return; }
      catch (error) { toast(error.message); scheduleRender(); return; }
    }
    else setDraftCompanion(null, providerId);
    if (state.chat?.id === chatId && typeof switchProvider === 'function') await switchProvider(providerId);
    else if (chatId && typeof queueSave === 'function') await queueSave({ provider: providerId }, chat);
  }

  // Keep the active companion's model & effort unified when adjusted in the upper sidebar
  function onPrimaryOptionsChanged(providerId, updated) {
    const comp = activeCompanion();
    const p = typeof provider === 'function' ? provider(providerId) : null;
    const pill = document.getElementById('composer-provider');
    if (pill && p) {
      renderComposerProvider(p);
    }
    if (typeof activeQueueTarget === 'function' && activeQueueTarget()) {
      scheduleRender();
      return;
    }
    if (!comp || comp.provider !== providerId || W.status !== 'ready') {
      scheduleRender();
      return;
    }
    const nextModel = typeof updated?.model === 'string' ? updated.model : comp.model || '';
    const nextEffort = typeof updated?.effort === 'string' ? updated.effort : comp.effort || '';
    const nextService = providerId === 'deepseek' && typeof updated?.provider === 'string' ? updated.provider : undefined;
    if (
      nextModel === (comp.model || '') &&
      nextEffort === (comp.effort || '') &&
      (nextService === undefined || nextService === (comp.service || ''))
    ) {
      scheduleRender();
      return;
    }
    const gear = globalThis.StarportQueue?.matchingGear?.(comp, providerId, updated);
    if (gear) chooseRoomGear(W.companion(comp.id), gear.id);
    scheduleRender();
  }

  function modelLine(c) {
    const provider = W.PROVIDER_LABELS[c.provider] || c.provider;
    const parts = [provider, globalThis.StarportUI?.serviceName?.(c.service), c.model || tr('请选择模型')].filter(Boolean);
    if (c.effort) parts.push(tr('思考 {effort}', { effort: effortName(c.effort) }));
    return parts.join(' · ');
  }

  function lastStep(companionId) {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const run = state.messages[i].details?.workflowRun;
      const step = run?.steps?.findLast(s => s.companionId === companionId && s.status !== 'waiting');
      if (step) return { step, message: state.messages[i] };
    }
    return null;
  }

  function memberStatus(c, isActiveChatCompanion = false) {
    const chatId = state.chat?.id;
    const run = chatId ? state.run : null;
    const runningCompId = run ? runningChatCompanionId() : null;
    if (run && (runningCompId ? c.id === runningCompId : isActiveChatCompanion)) {
      return { kind: 'running', text: '对话中' };
    }
    const runs = W.runningForChat(chatId);
    const work = W.companionWork(c.id, runs);
    if (work?.queued) return { kind: 'queued', text: '排队中' };
    if (work) return { kind: 'running', text: '工作中', since: work.started };
    if (W.busyCompanions(runs).has(c.id)) return { kind: 'running', text: '工作中' };
    const last = lastStep(c.id)?.step;
    if (last?.status === 'failed') return { kind: 'failed', text: '上次没完成' };
    if (last?.ended) return { kind: 'done', text: tr('{time} 完成', { time: W.when(last.ended) }) };
    return { kind: 'idle', text: '待命' };
  }

  // --- Mentions in the composer ---------------------------------------------------------------
  const prompt = () => document.getElementById('prompt');

  function setPromptValue(value) {
    const input = prompt();
    if (!input) return;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function toggleMention(c, { focusPrompt = true } = {}) {
    const input = prompt();
    const members = mentionMembers();
    if (!input || !members.length || (!c.main && !members.some(member => member.id === c.id))) return;
    const hits = W.parseMentions(input.value, members, { main: true }).filter(
      hit => hit.companion.id === c.id
    );
    if (hits.length) {
      let text = input.value;
      for (const hit of hits.reverse()) text = text.slice(0, hit.start) + text.slice(hit.end).replace(/^ /, '');
      setPromptValue(text.replace(/^\s+/, ''));
    } else {
      const prefix = input.value && !/\s$/.test(input.value) ? ' ' : '';
      const from = input.value.length + prefix.length;
      input.value += prefix + '@' + c.name + ' ';
      globalThis.StarportMentionPicker?.bind(c, from);
      input.dispatchEvent(new Event('input', { bubbles:true }));
    }
    if (focusPrompt) input.focus();
  }

  // --- 1. Left Sidebar: scheduled workflows ---------------------------------------------------
  function decorateSidebar() {
    const sidebar = document.querySelector('.sidebar');
    const groupsNav = document.getElementById('groups');
    if (!sidebar || !groupsNav) return;

    for (const heading of groupsNav.querySelectorAll('.group-heading')) {
      const gid = heading.getAttribute('data-group-id') || null;
      const current = heading.querySelector('.room-presence-clock');
      const count = gid && W.status === 'ready' ? roomMounts(gid).filter(m => m.enabled && W.scheduled(m)).length : 0;
      if (!count) {
        current?.remove();
        continue;
      }
      const label = tr('{count} 个定时工作流', { count });
      if (current?.title === label) continue;
      const clock = el('button', {
        type: 'button', class: 'room-presence-clock', title: label, 'aria-label': label,
        onclick: event => { event.stopPropagation(); W.openProjectWorkflows(gid); }
      }, [icon('clock')]);
      if (current) current.replaceWith(clock);
      else heading.querySelector('.group-toggle')?.after(clock);
    }

  }

  // --- 2. Right Panel: [伙伴 | 工作流], Upper Companion List + Options, Pack Button, Portrait
  function openActiveCompanionSettings() {
    const active = activeCompanion();
    const gid = currentGroupId();
    if (active) {
      Room.openCompanionConfig?.(active, {
        groupId: gid || 'default',
        scope: 'global',
        worldMeta,
        liveHarness: true
      });
      return;
    }
    const pid = typeof currentId === 'function' ? currentId() : 'codex';
    Room.openCompanionConfig?.(null, {
      groupId: gid,
      defaultProvider: pid,
      worldMeta,
      liveHarness: true
    });
  }

  function ensureRightPanelStructure() {
    const features = document.getElementById('features-body');
    if (!features) return;

    const packBtn = document.getElementById('companion-pack-btn');
    if (packBtn && !packBtn.dataset.wired) {
      packBtn.dataset.wired = '1';
      packBtn.onclick = () => openActiveCompanionSettings();
    }

    if (!sidebarResizeObserver && typeof ResizeObserver === 'function') {
      sidebarResizeObserver = new ResizeObserver(updateSidebarLayout);
      for (const node of [features, document.getElementById('companion-upper-zone'), document.getElementById('companion-bottom-group')]) {
        if (node) sidebarResizeObserver.observe(node);
      }
    }
    if (document.getElementById('features-mode-tabs')) return;
    features.addEventListener('load', updateSidebarLayout, true);
    const upperZone = document.getElementById('companion-upper-zone') || features.firstElementChild;
    const tabCompanion = el('button', {
      type: 'button',
      id: 'tab-btn-companion',
      text: tr('伙伴'),
      onclick: () => switchRightTab('companion')
    });
    const tabRoom = el('button', {
      type: 'button',
      id: 'tab-btn-desks',
      text: tr('协作'),
      onclick: () => switchRightTab('room')
    });
    const tabs = el(
      'div',
      { id: 'features-mode-tabs', class: 'language-switch room-tabs', role: 'group',
        'aria-label': tr('右栏内容'), 'data-i18n-aria-label': '右栏内容' },
      [tabCompanion, tabRoom]
    );
    const panel = el('div', { id: 'agent-desks-panel', class: 'agent-desks-panel', hidden: true });
    document.getElementById('features-header').prepend(tabs);
    features.insertBefore(panel, upperZone);
    applyRightTabVisibility();
    updateSidebarLayout();
  }

  function switchRightTab(tab) {
    prefs.activeTab = tab === 'room' ? 'room' : 'companion';
    savePrefs();
    applyRightTabVisibility();
    renderPanel();
  }

  function applyRightTabVisibility() {
    const features = document.getElementById('features');
    if (!features) return;
    const isCompanion = !collabSeatSession && prefs.activeTab !== 'room';
    const compBtn = document.getElementById('tab-btn-companion');
    if (compBtn) {
      compBtn.setAttribute('aria-pressed', String(isCompanion));
      compBtn.textContent = tr('伙伴');
    }
    document.getElementById('tab-btn-desks')?.setAttribute('aria-pressed', String(!isCompanion));
    const roomBtn = document.getElementById('tab-btn-desks');
    if (roomBtn) roomBtn.textContent = tr('协作');

    const panel = document.getElementById('agent-desks-panel');
    if (panel) panel.hidden = isCompanion;

    for (const id of ['companion-upper-zone', 'companion-bottom-group']) {
      const node = document.getElementById(id);
      if (node) node.hidden = !isCompanion;
    }
    updateSidebarLayout();
  }

  function sidebarCompanionRow(c, readiness, { activeId, mentionedIds }) {
    const isActive = c.id === activeId;
    let status = memberStatus(c, isActive);
    const lastCallFailed = readiness.gear && setup()?.phase(provider(readiness.gear.provider || c.provider)) === 'failed';
    if (lastCallFailed && status.kind === 'idle') status = { kind: 'idle', text: '上次调用失败' };
    const mentioned = mentionedIds.has(c.id);
    const statusLabel = tr(status.text);
    const pick = () => pickCompanion(c, readiness);
    const side = el('span', { class: 'room-member-side' });
    const elapsed = status.since ? W.liveSince(status.since, '', {
      labels: [status.text],
      target: side
    }) : null;
    side.append(
      el('span', { class: 'room-member-status' }, [
        status.kind !== 'done' ? el('i', { class: 'room-dot' }) : null,
        el('span', { text: statusLabel }),
        elapsed
      ]),
      el('span', { class: 'room-member-tools' }, [
        el('button', {
          type: 'button',
          class: 'room-tool',
          text: '@',
          title: tr(mentioned ? '取消点名 {name}' : '在输入框 @{name}', { name: c.name }),
          'aria-pressed': String(mentioned),
          onclick: e => {
            e.stopPropagation();
            toggleMention(c);
          }
        }),
        iconButton('sliders', tr('{name} 的设置', { name: c.name }), () =>
          Room.openCompanionConfig?.(c, {
            groupId: currentGroupId() || 'default',
            scope: 'global',
            worldMeta,
            liveHarness: isActive
          })
        )
      ])
    );

    return el(
      'li',
      {
        class:
          `room-member sidebar-companion-item ${status.kind}` +
          (isActive ? ' active' : '') +
          (mentioned ? ' mentioned' : ''),
        'data-companion-id': c.id
      },
      [
        el(
          'button',
          {
            type: 'button',
            class: 'room-member-main',
            'aria-pressed': String(isActive),
            'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
            title: [[c.name, modelLine(c)].join(' · '), lastCallFailed && tr('上次调用失败，可以直接再试'), tr('点击切换当前对话伙伴')].filter(Boolean).join('\n'),
            onclick: pick
          },
          [
            avatar(c),
            el('span', { class: 'room-member-text' }, [
              el('span', { class: 'room-member-name', text: c.name, title: c.name })
            ])
          ]
        ),
        readiness.gear ? null : el('button', { type: 'button', class: 'room-text-action companion-setup-link',
          text: tr('接入'), title: tr(readinessLabels[readiness.state]), onclick: pick }),
        side
      ]
    );
  }

  let companionDrag = null;
  const companionMoves = new Set();
  const sortableRows = list => [...list.querySelectorAll(':scope > [data-companion-id]')];
  const sortableId = row => row?.dataset.companionId;
  const roomOrderKey = () => 'default';

  function refreshCompanionOrder() {
    renderSidebarCompanionZone();
    renderComposerTools();
    renderWelcomeCompanions(document.getElementById('welcome-providers'));
    sidebarGearChoice?.refreshPeople();
  }

  async function moveSidebarCompanion(groupId, id, before, previous, expectedCustom, keepFocus = false) {
    const data = W.data;
    const ids = previous.filter(other => other !== id);
    const index = before === null ? ids.length : ids.indexOf(before);
    if (!previous.includes(id) || index < 0) {
      toast(tr('列表刚刚有变化，请再拖一次'));
      refreshCompanionOrder();
      return;
    }
    if (index === previous.indexOf(id)) {
      refreshCompanionOrder();
      return;
    }
    if (!data?.companionOrder) {
      refreshCompanionOrder();
      toast(tr('当前星港后台仍是旧版本，请先重启星港'));
      return;
    }
    const oldWorkbenchOrder = data.workbenchOrder;
    const oldCustom = data.workbenchOrderCustom;
    ids.splice(index, 0, id);
    companionMoves.add(groupId);
    data.workbenchOrder = ids;
    data.workbenchOrderCustom = true;
    refreshCompanionOrder();
    if (keepFocus) {
      const list = document.getElementById('sidebar-companion-list');
      const button = sortableRows(list).find(row => sortableId(row) === id)?.querySelector('.room-member-main');
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'nearest' });
    }
    try {
      const result = await api(`${workbenchRosterPath(groupId)}/members/${encodeURIComponent(id)}/move`, 'POST', { before, baseOrder: previous, expectedCustom });
      // A refresh during the write may already include a later move from another window.
      if (W.data?.workbenchOrder === ids) {
        W.data.workbenchOrder = result.members;
        W.data.workbenchOrderCustom = result.workbenchOrderCustom ?? true;
      } else await W.load({ fresh: true });

      refreshCompanionOrder();
    } catch (error) {
      if (W.data?.workbenchOrder === ids) {
        W.data.workbenchOrder = oldWorkbenchOrder;
        W.data.workbenchOrderCustom = oldCustom;
      }
      refreshCompanionOrder();
      const endpointMissing = /没有这个接口|Endpoint not found|\(404\)/.test(error.message);
      if (endpointMissing) toast(tr('当前星港后台仍是旧版本，请先重启星港'));
      else {
        toast(tr(error.message));
        await Promise.all([W.load({ fresh: true }), refreshWorldMeta()]);
        refreshCompanionOrder();
      }
    } finally {
      companionMoves.delete(groupId);
    }
  }

  function installCompanionOrder(list) {
    if (!list) return;
    const indicator = el('li', { class: 'sort-indicator', 'aria-hidden': 'true' });
    const rowOf = target => target instanceof Element && target.closest('[data-companion-id]');
    const canMove = () => !companionDrag && !sidebarResizeDrag && !companionMoves.has(roomOrderKey());
    let scrollFrame = 0;

    function showSpot() {
      const drag = companionDrag;
      const below = drag.slots.find(row => {
        const box = row.getBoundingClientRect();
        return drag.y < box.top + box.height / 2;
      });
      const before = sortableId(below) ?? null;
      drag.spot = before === drag.successor ? null : { before };
      indicator.hidden = !drag.spot;
      if (!drag.spot) return;
      const edge = below ? below.getBoundingClientRect().top - 1 : drag.slots.at(-1).getBoundingClientRect().bottom;
      const top = edge - list.getBoundingClientRect().top + list.scrollTop;
      indicator.style.top = Math.max(0, Math.min(list.scrollHeight - 2, top)) + 'px';
    }

    function autoScroll() {
      if (!companionDrag?.active) return;
      const { top, bottom, height } = list.getBoundingClientRect();
      const zone = Math.min(24, Math.floor(height * 0.22));
      const y = companionDrag.y;
      const over = y < top + zone ? y - top - zone : y > bottom - zone ? y - bottom + zone : 0;
      if (over) {
        const previous = list.scrollTop;
        list.scrollTop += Math.max(-14, Math.min(14, over / 2));
        if (list.scrollTop !== previous) showSpot();
      }
      scrollFrame = requestAnimationFrame(autoScroll);
    }

    function onMove(event) {
      const drag = companionDrag;
      if (event.pointerId !== drag.pointerId) return;
      drag.y = event.clientY;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.startX, drag.y - drag.startY) < 5) return;
        drag.active = true;
        getSelection()?.removeAllRanges();
        drag.row.classList.add('sort-source');
        document.body.classList.add('sorting-companions');
        indicator.hidden = true;
        list.append(indicator);
        scrollFrame = requestAnimationFrame(autoScroll);
      }
      showSpot();
    }

    function clearSwallow() {
      window.removeEventListener('click', swallowClick, true);
      window.removeEventListener('pointerdown', clearSwallow, true);
    }

    function swallowClick(event) {
      if (event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      clearSwallow();
    }

    function suppressReleaseClick() {
      window.addEventListener('click', swallowClick, true);
      window.addEventListener('pointerdown', clearSwallow, { capture: true, once: true });
    }

    function finish() {
      const drag = companionDrag;
      companionDrag = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
      cancelAnimationFrame(scrollFrame);
      drag.row.classList.remove('sort-source');
      document.body.classList.remove('sorting-companions');
      indicator.remove();
      return drag;
    }

    function onUp(event) {
      if (event.pointerId !== companionDrag.pointerId || event.button !== 0) return;
      if (companionDrag.active) {
        companionDrag.y = event.clientY;
        showSpot();
      }
      const drag = finish();
      if (!drag.active) return scheduleRender();
      suppressReleaseClick();
      setTimeout(clearSwallow);
      if (drag.spot && drag.groupId === roomOrderKey()) {
        moveSidebarCompanion(drag.groupId, sortableId(drag.row), drag.spot.before, drag.order, drag.custom);
      } else refreshCompanionOrder();
    }

    function cancel() {
      const drag = finish();
      if (drag.active) {
        list.scrollTop = drag.startScroll;
        suppressReleaseClick();
      }
      scheduleRender();
    }

    function onCancel(event) {
      if (event.pointerId === companionDrag.pointerId) cancel();
    }

    function onKey(event) {
      if (event.key !== 'Escape' || !companionDrag.active) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }

    list.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.pointerType === 'touch' || !canMove()) return;
      const row = rowOf(event.target);
      if (!row || event.target.closest('.room-member-tools, .room-tool, .icon-button')) return;
      const rows = sortableRows(list);
      if (rows.length < 2) return;
      const successor = sortableId(rows[rows.indexOf(row) + 1]) ?? null;
      companionDrag = {
        row, groupId: roomOrderKey(), pointerId: event.pointerId, cancel,
        startX: event.clientX, startY: event.clientY, startScroll: list.scrollTop, y: event.clientY,
        order: rows.map(sortableId), custom: !!W.data?.workbenchOrderCustom,
        slots: rows.filter(other => other !== row), successor, active: false, spot: null
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', cancel);
    });
    list.addEventListener('dragstart', event => event.preventDefault());
    list.addEventListener('scroll', () => {
      if (companionDrag?.active) showSpot();
    }, { passive: true });
    list.addEventListener('keydown', event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !canMove()) return;
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const row = rowOf(event.target);
      if (!row) return;
      event.preventDefault();
      const rows = sortableRows(list);
      const at = rows.indexOf(row);
      const up = event.key === 'ArrowUp';
      if (!rows[at + (up ? -1 : 1)]) return;
      moveSidebarCompanion(roomOrderKey(), sortableId(row), sortableId(rows[at + (up ? -1 : 2)]) ?? null,
        rows.map(sortableId), !!W.data?.workbenchOrderCustom, true);
    });
  }

  const sidebarBondSources = [
    ['cowork', '共事', 'flow', '单聊共事 +8，协作步骤 +10。'],
    ['presence', '陪伴', 'clock', '在小星球同屏陪伴，每满 5 分钟 +3。'],
    ['interaction', '互动', 'heart', '摸头 +5，问候 +3，挪步 +2，轻聊 +1。解锁后，贴贴 +5。各有独立冷却。'],
    ['minigame', '小游戏', 'play', '4K / 6K 音游完赛 +10，中途结算 +5，须达到最低时长和参与度。内置曲目与符合条件的导入谱面均可计羁绊。']
  ];
  const sidebarBondStages = [
    [0, '初识', '摸头、问候与挪步'],
    [100, '熟络', '完工击掌'],
    [400, '默契', '专属摆件与同频听歌'],
    [1000, '亲密', '贴贴与主动反摸头'],
    [2200, '羁绊', '一起听歌、一起玩、沙发邀坐、深夜早睡提醒与满绊专属互动']
  ];
  const sidebarBondMilestones = [
    ['first_cowork', '第一次共事', 15],
    ['first_interaction', '第一次互动', 5],
    ['cowork_10', '累计共事 10 次', 20],
    ['cowork_50', '累计共事 50 次', 40],
    ['late_night_cowork', '深夜共事（00:00–05:00）', 15]
  ];
  const pendingSidebarBonds = new Set();
  let bondDialog = null;

  function refreshSidebarBond(id) {
    if (pendingSidebarBonds.has(id) || typeof api !== 'function') return;
    pendingSidebarBonds.add(id);
    const initial = W.bondOf?.(id);
    api('/intimacy/companions/' + encodeURIComponent(id))
      .then(({ bond }) => {
        if (W.bondOf?.(id) === initial) W.receiveBond?.({ companionId: id, bond });
      })
      .catch(() => {})
      .finally(() => pendingSidebarBonds.delete(id));
  }

  function bondProgress(bond) {
    const { level = 1, points = 0, todayPoints = 0, dailyCap = 70 } = bond || {};
    const start = bond?.levelStartPoints ?? sidebarBondStages[level - 1]?.[0] ?? 0;
    const next = sidebarBondStages[level];
    const end = bond?.nextLevelPoints === null ? null : (bond?.nextLevelPoints ?? next?.[0] ?? null);
    const progress = end === null ? 1 : Math.max(0, Math.min(1, (points - start) / Math.max(1, end - start)));
    const stage = tr(bond?.stageName || sidebarBondStages[level - 1]?.[1] || '初识');
    return { level, points, todayPoints, dailyCap, end, progress, stage, next };
  }

  function renderSidebarBond(id, selected = false, update = null) {
    const view = bondDialog;
    const bond = W.bondOf?.(id);
    if (view?.id === id && isCurrentDialog(view.shell)) {
      if (update?.deleted || bond?.archivedAt) closeDialog(view.shell);
      else {
        const version = update?.keepsakeCatalogVersion;
        if (Array.isArray(update?.keepsakes) && Number.isSafeInteger(version) && version > view.catalogVersion) {
          view.catalogVersion = version;
          view.keepsakes = update.keepsakes.filter(item => item.companionId === id);
        }
        renderBondDialog(view, bond);
      }
    }

    const node = document.getElementById('companion-sidebar-bond');
    if (!node || (!selected && node.dataset.companionId !== id)) return;
    node.hidden = !id || !!update?.deleted || !!bond?.archivedAt;
    if (node.dataset.companionId !== id) {
      node.dataset.companionId = id || '';
      delete node.dataset.bondView;
      delete node.dataset.bondRequested;
      node.replaceChildren(...(id ? [el('button', { type: 'button', class: 'companion-bond-trigger',
        'aria-haspopup': 'dialog', 'aria-controls': 'agent-desk-dialog',
        onclick: event => openSidebarBond(id, event.currentTarget) })] : []));
    }
    if (node.hidden) return;
    const { level, stage, points, end, progress, todayPoints, dailyCap } = bondProgress(bond);
    const title = `Lv.${level} ${stage}`;
    const levelPoints = end === null ? points + ' · ' + tr('已满级') : points + '/' + end;
    const today = tr('今日 {progress}', { progress: todayPoints + '/' + dailyCap });
    const label = tr('羁绊明细');
    const person = effectiveCompanionInRoom(id);
    const name = person?.name || '';
    const key = JSON.stringify([name, title, progress, levelPoints, today, label]);
    if (node.dataset.bondView !== key) {
      node.dataset.bondView = key;
      node.children[0].replaceChildren(
        el('span', { class: 'companion-bond-heading' }, [
          el('span', { class: 'companion-nameplate' }, [
            el('strong', { text: name, title: name })
          ]),
          el('span', { class: 'companion-bond-label' }, [label, icon('chevron', 'room-icon companion-bond-chevron')])
        ]),
        el('span', { class: 'companion-bond-metrics' }, [
          el('span', {}, [el('strong', { text: title }), ' ' + levelPoints]),
          el('span', { class: 'companion-bond-today', text: today })
        ]),
        el('progress', { max: 1, value: progress, 'aria-label': tr('羁绊等级'), 'aria-valuetext': title + ' · ' + levelPoints })
      );
      updateSidebarLayout();
    }
    if (selected && !bond?.todayBuckets && !node.dataset.bondRequested) {
      node.dataset.bondRequested = 'true';
      refreshSidebarBond(id);
    }
  }

  function bondSection(title, body) {
    return el('section', { class: 'companion-bond-section' }, [el('h3', { text: tr(title) }), ...body]);
  }

  function bondMetric(label, value, progress, hint) {
    return el('div', { class: 'companion-bond-stat' }, [
      el('span', { text: tr(label) }),
      el('strong', { text: value }),
      el('progress', { max: 1, value: progress, 'aria-label': tr(label), 'aria-valuetext': value }),
      el('small', { text: hint })
    ]);
  }

  function renderBondDialog(view, bond) {
    const { level, stage, points, end, progress, todayPoints, dailyCap, next } = bondProgress(bond);
    const callUser = level >= 2 && bond?.callUser && bond.callUser !== '你' ? bond.callUser : null;
    const remaining = Math.max(0, dailyCap - todayPoints);
    const levelHint = end === null || !next
      ? tr(points >= 9_999_999 ? '已达最高羁绊阶段 · 点数已达上限' : '已达最高羁绊阶段 · 点数可继续累积')
      : tr('距 Lv.{level} {stage} 还差 {points} 点',
        { level: level + 1, stage: tr(next[1]), points: Math.max(0, end - points) });
    const todayHint = remaining ? tr('今日还可获得 {points} 点', { points: remaining }) : tr('今日已达上限，仍可正常互动');
    const progressValue = end === null ? String(points) : points + ' / ' + end;
    const dailyValue = todayPoints + ' / ' + dailyCap;
    view.hero.replaceChildren(
      el('div', { class: 'companion-bond-stage' }, [
        el('h3', { text: `Lv.${level} ${stage}` }),
        callUser ? el('span', { text: tr('称呼你「{name}」', { name: tr(callUser) }) }) : null
      ]),
      el('div', { class: 'companion-bond-stats' }, [
        bondMetric('累计羁绊', progressValue, progress, levelHint),
        bondMetric('今日成长', dailyValue, Math.min(1, todayPoints / Math.max(1, dailyCap)), todayHint)
      ])
    );

    const scrollPositions = view.panels.map(panel => panel.scrollTop);
    view.details.replaceChildren(
      el('div', { class: 'companion-bond-section-heading' }, [
        el('h3', { text: tr('今日羁绊来源') }),
        el('span', { text: tr('合计 {progress}', { progress: dailyValue }) })
      ]),
      el('dl', { class: 'companion-bond-sources' }, sidebarBondSources.map(([key, label]) =>
        el('div', {}, [el('dt', { text: tr(label) }), el('dd', { text: bond?.todayBuckets?.[key] ?? 0 })]))),
      el('p', { class: 'companion-bond-totals', text: tr('累计共事 {cowork} 次 · 陪伴 {minutes} 分钟 · 互动 {interaction} 次 · 小游戏 {games} 局', {
        cowork: bond?.coWorkCount ?? 0, minutes: bond?.presenceMinutes ?? 0,
        interaction: bond?.interactionCount ?? 0, games: bond?.minigameCount ?? 0
      }) })
    );
    view.rules.textContent = tr('每位伙伴每日最多获得 {cap} 点。任一途径均可拿满，一次性里程碑奖励另计。达上限后仍可正常对话与互动。', { cap: dailyCap });
    view.stages.replaceChildren(...sidebarBondStages.map(([threshold, name, description], index) => {
      const current = index + 1 === level;
      return el('li', { 'aria-current': current ? 'step' : null }, [
        el('span', { class: 'companion-bond-level-number', text: 'Lv.' + (index + 1) }),
        el('div', {}, [el('strong', { text: tr(name) }), el('p', { text: tr(description) })]),
        el('div', { class: 'companion-bond-row-end' }, [
          el('strong', { text: tr('{points} 点', { points: threshold }) }),
          el('small', { text: tr(current ? '当前阶段' : index + 1 < level ? '已达成' : '未解锁') })
        ])
      ]);
    }));
    const unlocks = new Set(bond?.unlocks?.map(unlock => unlock.key));
    view.milestones.replaceChildren(...sidebarBondMilestones.map(([key, name, reward]) =>
      el('li', {}, [
        icon(unlocks.has(key) ? 'check' : 'star'),
        el('span', { text: tr(name) }),
        el('div', { class: 'companion-bond-row-end' }, [
          el('strong', { text: '+' + reward }),
          el('small', { text: tr(unlocks.has(key) ? '已达成' : '未达成') })
        ])
      ])
    ));

    renderBondMemories(view, bond, level);
    view.panels.forEach((panel, index) => { if (!panel.hidden) panel.scrollTop = scrollPositions[index]; });
  }

  function renderBondMemories(view, bond, level) {
    const items = view.keepsakes;
    const note = items?.length ? '' : tr(level < 3
      ? '达到 Lv.3 默契后解锁，可在小星球布置时使用。'
      : view.detailFailed ? '暂时无法读取纪念摆件。' : items ? '暂无纪念摆件。' : '正在读取纪念摆件…');
    const key = JSON.stringify([note, items, tr('专属纪念摆件')]);
    if (view.keepsakeKey !== key) {
      view.keepsakeKey = key;
      view.keepsakeList.replaceChildren(note
        ? el('p', { class: 'companion-bond-note', text: note })
        : el('ul', { class: 'companion-bond-keepsake-list' }, items.map(item => {
          const emblem = '/world/keepsake-emblem.svg';
          const src = item.image?.startsWith('assets/')
            ? '/api/intimacy/asset?file=' + encodeURIComponent(item.image.slice(7)) : emblem;
          return el('li', {}, [el('img', { src, alt: '', loading: 'lazy',
            onerror: event => { if (event.currentTarget.getAttribute('src') !== emblem) event.currentTarget.src = emblem; }
          }), el('div', {}, [
            el('strong', { text: item.builtinFallback && item.companionName
              ? tr('{name}的星光徽章', { name: item.companionName }) : item.name }),
            item.desc ? el('p', { text: item.builtinFallback ? tr(item.desc) : item.desc }) : null
          ])]);
        })));
    }

    const memoryFocused = view.memories.contains(document.activeElement);
    view.memories.replaceChildren(view.memoryRenderer
      ? view.memoryRenderer(bond, {
        t: tr, identity: bond?.identity, personality: bond?.personality, portrait: view.portrait, stageOptions: { resident: view.resident, catalog: worldMeta },
        initialKey: view.memoryKey, onSelect: value => { view.memoryKey = value; },
        collected: (found, total) => {
          view.memoryCount.textContent = found + '/' + total;
          return tr('已收录 {count} / {total}', { count: found, total });
        },
      })
      : bondSection('回忆图鉴', [el('p', { class: 'companion-bond-note', text: tr(view.memoryFailed ? '暂时无法读取回忆图鉴。' : '正在读取回忆图鉴…') })]));
    if (memoryFocused) (view.memories.querySelector('.bond-memory-back') || view.memories.querySelector('.bond-memory-open'))
      ?.focus({ preventScroll: true });
  }

  function openSidebarBond(id, trigger) {
    const comp = W.companion?.(id);
    const controller = new AbortController();
    const hero = el('div', { class: 'companion-bond-hero' });
    const details = el('section', { class: 'companion-bond-section' });
    const rules = el('p', { class: 'companion-bond-rules' });
    const stages = el('ol', { class: 'companion-bond-stages' });
    const milestones = el('ul', { class: 'companion-bond-milestones' });
    const keepsakeList = el('div');
    const memories = el('div');
    const memoryCount = el('span', { class: 'companion-bond-tab-count' });
    const tabs = [];
    const panels = [
      el('div', {}, [
        details,
        bondSection('羁绊说明', [
          rules,
          el('div', { class: 'companion-bond-paths' }, sidebarBondSources.map(([, name, glyph, description]) =>
            el('div', {}, [
              el('h4', {}, [icon(glyph), tr(name)]),
              el('p', { text: tr(description) })
            ])))
        ]),
        bondSection('羁绊等级与解锁', [stages]),
        bondSection('里程碑奖励', [
          el('p', { class: 'companion-bond-note', text: tr('一次性奖励 · 不占每日上限') }), milestones
        ])
      ]),
      el('div', {}, [bondSection('专属纪念摆件', [keepsakeList]), memories])
    ];
    function activateTab(index, focus = false) {
      tabs.forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        panels[i].hidden = i !== index;
      });
      if (focus) tabs[index].focus();
    }
    for (const [index, label] of ['明细与介绍', '回忆与纪念'].entries()) {
      const tabId = 'companion-bond-tab-' + index;
      const panelId = 'companion-bond-panel-' + index;
      tabs.push(el('button', { type: 'button', role: 'tab', id: tabId, 'aria-controls': panelId,
        onclick: () => activateTab(index),
        onkeydown: event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          activateTab(event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : 1 - index, true);
        }
      }, [tr(label), index === 1 ? memoryCount : null]));
      panels[index].id = panelId;
      panels[index].className = 'companion-bond-tabpanel';
      panels[index].setAttribute('role', 'tabpanel');
      panels[index].setAttribute('aria-labelledby', tabId);
      panels[index].tabIndex = 0;
    }
    activateTab(0);

    const title = comp?.name ? tr('{name} · 羁绊明细', { name: comp.name }) : tr('羁绊明细');
    const heart = () => icon('heart', 'companion-bond-avatar companion-bond-heart');
    const lead = comp?.avatarImage ? avatar(comp, 'room-avatar companion-bond-avatar') : heart();
    if (comp?.avatarImage) lead.querySelector('img')?.addEventListener('error', () => lead.replaceWith(heart()), { once: true });
    const cachedBond = W.bondOf?.(id);
    const view = { id, hero, panels, details, rules, stages, milestones, keepsakeList, memories, memoryCount,
      resident: comp, portrait: comp && portraitUrlForCompanion(comp), catalogVersion: -1 };
    renderBondDialog(view, cachedBond);
    let pointerOutside = false;
    const { dialog, shell } = showDialog({
      title, lead, size: 'wide companion-bond-dialog sp-dialog sp-dialog-standard',
      body: [hero, el('div', { class: 'companion-bond-tabs', role: 'tablist', 'aria-label': tr('羁绊明细') }, tabs), ...panels],
      onclose: () => {
        controller.abort();
        dialog.removeAttribute('aria-label');
        if (bondDialog === view) bondDialog = null;
        queueMicrotask(() => {
          if (trigger.isConnected && !trigger.closest('[hidden]') && !dialog.open && dialog.children[0] === shell) {
            trigger.focus({ preventScroll: true });
          }
        });
      }
    });
    dialog.setAttribute('aria-label', title);
    view.shell = shell;
    bondDialog = view;
    const signal = controller.signal;
    const current = () => bondDialog === view && isCurrentDialog(shell);
    function outside(event) {
      const rect = dialog.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom;
    }
    dialog.addEventListener('pointerdown', event => { pointerOutside = event.isPrimary && event.button === 0 && outside(event); }, { signal });
    dialog.addEventListener('pointercancel', () => { pointerOutside = false; }, { signal });
    dialog.addEventListener('click', event => {
      const dismiss = pointerOutside && event.detail > 0 && outside(event);
      pointerOutside = false;
      if (dismiss) closeDialog(shell);
    }, { signal });

    const catalogVersion = view.catalogVersion;
    // The view identity also distinguishes successive openings of the same companion.
    if (typeof api === 'function') api('/intimacy/companions/' + encodeURIComponent(id)).then(({ bond, unlocks, keepsakes }) => {
      if (!current()) return;
      if (bond?.archivedAt) return renderSidebarBond(id, false, { deleted: true });
      if (view.catalogVersion === catalogVersion) view.keepsakes = keepsakes ?? [];
      const latest = W.bondOf?.(id);
      const useResponse = bond && (latest === cachedBond || !latest || bond.revision > latest.revision);
      const summary = useResponse ? { ...bond, unlocks: bond.unlocks ?? unlocks } : latest;
      if (useResponse) W.receiveBond?.({ companionId: id, bond: summary });
      if (current()) renderBondDialog(view, summary);
    }).catch(error => {
      if (!current()) return;
      if (error?.status === 404) return renderSidebarBond(id, false, { deleted: true });
      view.detailFailed = true;
      renderBondDialog(view, W.bondOf?.(id));
    });

    import('/world/shell/bond-guide.js?v=139').then(({ bondMemories }) => {
      if (!current()) return;
      view.memoryRenderer = bondMemories;
      renderBondDialog(view, W.bondOf?.(id));
    }).catch(() => {
      if (!current()) return;
      view.memoryFailed = true;
      renderBondDialog(view, W.bondOf?.(id));
    });
  }



  let sidebarLayoutFrame;
  let sidebarResizeObserver;
  let sidebarRevealPending = false;
  let sidebarGearChoice;
  const sidebarList = { key: 'starport-sidebar-list-height', height: null, kind: 'list' };
  const sidebarPortrait = { key: 'starport-sidebar-portrait-height', height: null, kind: 'portrait' };
  let sidebarResizeDrag = null;

  function sidebarHeight(target) {
    return sidebarResizeDrag?.target === target ? sidebarResizeDrag.height ?? target.height : target.height;
  }

  function sidebarListBounds(panel, list) {
    const first = list.querySelector('.sidebar-companion-item');
    const min = first
      ? Math.max(1, Math.ceil(first.getBoundingClientRect().bottom - list.getBoundingClientRect().top + list.scrollTop))
      : 36;
    const max = Math.max(min, Math.min(Math.floor(panel.clientHeight * 0.72), list.scrollHeight));
    return { min, max };
  }

  function setSidebarListHeight(panel, list, handle, height, { min, max }) {
    const value = height + 'px';
    if (panel.style.getPropertyValue('--sidebar-list-max') !== value) {
      panel.style.setProperty('--sidebar-list-max', value);
    }
    const rendered = Math.round(list.getBoundingClientRect().height);
    handle?.setAttribute('aria-valuemin', min);
    handle?.setAttribute('aria-valuemax', Math.max(max, rendered));
    handle?.setAttribute('aria-valuenow', Math.max(min, rendered));
  }

  function portraitBounds(img) {
    // Limit only the rendered size. A narrow rail must not overwrite the saved height.
    const width = img?.parentElement?.clientWidth;
    const fit = width && img.naturalWidth ? Math.floor(width * img.naturalHeight / img.naturalWidth) : 640;
    const max = Math.max(1, Math.min(640, fit));
    return { min: Math.min(96, max), max };
  }

  function setPortraitHeight(panel, handle, height, { min, max }) {
    const value = Math.max(min, Math.min(max, height));
    if (panel.style.getPropertyValue('--companion-portrait-max') !== value + 'px') {
      panel.style.setProperty('--companion-portrait-max', value + 'px');
    }
    handle?.setAttribute('aria-valuemin', min);
    handle?.setAttribute('aria-valuemax', max);
    handle?.setAttribute('aria-valuenow', value);
  }

  function installSidebarResize(panel, list, handle, target) {
    if (!panel || !list || !handle) return;
    const portrait = target === sidebarPortrait;
    const dragClass = 'resizing-companion-' + target.kind;
    const element = () => portrait ? document.getElementById('companion-portrait-img') : list;
    const limits = () => portrait ? portraitBounds(element()) : sidebarListBounds(panel, list);
    const apply = (value, bounds) => portrait
      ? setPortraitHeight(panel, handle, value, bounds)
      : setSidebarListHeight(panel, list, handle, value, bounds);
    try {
      const stored = Number(localStorage.getItem(target.key));
      if (Number.isSafeInteger(stored) && stored > 0) target.height = stored;
    } catch {}

    function save(height) {
      target.height = height;
      try {
        if (height === null) localStorage.removeItem(target.key);
        else localStorage.setItem(target.key, String(height));
      } catch {}
    }

    function move() {
      const drag = sidebarResizeDrag;
      const distance = drag.y - drag.startY;
      if (drag.height === null && Math.abs(distance) < 2) return;
      const bounds = limits();
      const delta = distance + (portrait ? 0 : panel.scrollTop - drag.startScroll);
      drag.height = Math.round(drag.startHeight + delta);
      apply(Math.max(bounds.min, Math.min(bounds.max, drag.height)), bounds);
    }

    function finish(commit = false) {
      const drag = sidebarResizeDrag;
      if (drag?.target !== target) return;
      if (commit && drag.height !== null) {
        const rendered = Math.round(element().getBoundingClientRect().height);
        if (rendered !== Math.round(drag.startHeight)) save(rendered);
      }
      sidebarResizeDrag = null;
      document.body.classList.remove(dragClass);
      if (handle.hasPointerCapture(drag.id)) handle.releasePointerCapture(drag.id);
      updateSidebarLayout();
    }

    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || companionDrag || sidebarResizeDrag || !element()) return;
      sidebarGearChoice?.close?.();
      handle.setPointerCapture(event.pointerId);
      sidebarResizeDrag = {
        target, id: event.pointerId, startY: event.clientY, y: event.clientY, startScroll: panel.scrollTop,
        startHeight: element().getBoundingClientRect().height, height: null, cancel: () => finish()
      };
      document.body.classList.add(dragClass);
      event.preventDefault();
    });
    handle.addEventListener('pointermove', event => {
      if (sidebarResizeDrag?.target !== target || sidebarResizeDrag.id !== event.pointerId) return;
      sidebarResizeDrag.y = event.clientY;
      move();
    });
    if (!portrait) panel.addEventListener('scroll', () => {
      if (sidebarResizeDrag?.target === target) move();
    }, { passive: true });
    handle.addEventListener('pointerup', event => {
      if (sidebarResizeDrag?.target !== target || sidebarResizeDrag.id !== event.pointerId || event.button !== 0) return;
      sidebarResizeDrag.y = event.clientY;
      move();
      finish(true);
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      handle.addEventListener(type, event => {
        if (sidebarResizeDrag?.id === event.pointerId) finish();
      });
    }
    window.addEventListener('blur', () => finish());
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || sidebarResizeDrag?.target !== target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish();
    }, true);

    function reset() {
      finish();
      save(null);
      updateSidebarLayout();
    }
    handle.addEventListener('dblclick', () => { if (!companionDrag && !sidebarResizeDrag) reset(); });
    handle.addEventListener('keydown', event => {
      if (sidebarResizeDrag || companionDrag || !element()) return;
      if (event.key === 'Home' || event.key === '0') {
        event.preventDefault();
        reset();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const bounds = limits();
        const current = Math.round(element().getBoundingClientRect().height);
        const step = (event.shiftKey ? 36 : 16) * (event.key === 'ArrowUp' ? -1 : 1);
        const next = Math.max(bounds.min, Math.min(bounds.max, current + step));
        if (next === current) return;
        sidebarGearChoice?.close?.();
        save(next);
        apply(next, bounds);
      }
    });
  }

  function updateSidebarLayout() {
    if (sidebarLayoutFrame != null) return;
    const measure = () => {
      sidebarLayoutFrame = null;
      const panel = document.getElementById('features-body');
      const list = document.getElementById('sidebar-companion-list');
      const handle = document.getElementById('companion-list-resizer');
      const bottom = document.getElementById('companion-bottom-group');
      if (!panel?.clientHeight || bottom?.hidden || prefs.activeTab === 'room') {
        sidebarResizeDrag?.cancel();
        if (sidebarGearChoice?.trigger?.id !== 'composer-provider') sidebarGearChoice?.close?.();
        return;
      }
      sidebarGearChoice?.position?.();
      if (!list || !bottom) return;
      const bounds = sidebarListBounds(panel, list);
      const listRect = list.getBoundingClientRect();
      const listTop = listRect.top - list.scrollTop;
      const rows = [...list.querySelectorAll(':scope > :not(.sort-indicator)')].slice(0, 4);
      const rowEnds = rows.map(row => row.getBoundingClientRect().bottom - listTop);
      const fourRows = Math.ceil(rowEnds.at(-1) || 0);
      const autoListMax = Math.max(bounds.min, Math.min(bounds.max, fourRows));
      const manual = sidebarHeight(sidebarList);
      const listMax = manual === null ? autoListMax : Math.max(bounds.min, Math.min(bounds.max, manual));
      // Page zoom shrinks the CSS viewport. Choose the default from the physical
      // window height, then let WebView scale the portrait like the rest of the UI.
      const windowHeight = Math.round(window.innerHeight * window.devicePixelRatio);
      const defaultHeight = Math.max(180, Math.min(316, Math.round(windowHeight * 0.35 / 4) * 4));
      const img = document.getElementById('companion-portrait-img');
      const portraitHandle = document.getElementById('companion-portrait-resizer');
      setPortraitHeight(panel, portraitHandle, sidebarHeight(sidebarPortrait) ?? defaultHeight, portraitBounds(img));
      setSidebarListHeight(panel, list, handle, listMax, bounds);
      if (sidebarRevealPending && !sidebarResizeDrag) {
        sidebarRevealPending = false;
        const active = list.querySelector('.active')?.getBoundingClientRect();
        if (active) {
          const viewport = list.getBoundingClientRect();
          if (active.top < viewport.top) list.scrollTop += active.top - viewport.top;
          else if (active.bottom > viewport.bottom) list.scrollTop += active.bottom - viewport.bottom;
        }
      }
    };
    if (typeof requestAnimationFrame === 'function') sidebarLayoutFrame = requestAnimationFrame(measure);
    else {
      sidebarLayoutFrame = true;
      queueMicrotask(measure);
    }
  }

  function rememberedGear(comp, target = currentGroupId(), chat = state.chat) {
    const gears = comp.gears || [];
    const find = id => gears.find(gear => gear.id === id);
    const pinned = find(chat?.companionGears?.[comp.id]);
    if (pinned) return pinned;
    if (chat && (chat.boundCompanionId ?? worldMeta.chatCompanions?.[chat.id]) === comp.id) {
      const options = chat.options?.[chat.provider] || {};
      const matching = gears.find(gear => (gear.provider || comp.provider) === chat.provider &&
        (gear.model || '') === (options.model || '') && (gear.effort || '') === (options.effort || '') &&
        (chat.provider !== 'deepseek' || (gear.service || '') === (options.provider || '')));
      if (matching) return matching;
    }
    return find(W.data?.lastDirectGearIds?.[target]?.[comp.id]) ||
      find(W.data?.lastDirectGearIds?.default?.[comp.id]) || gears[0];
  }

  function withGear(companion, gear) {
    if (!gear) return { ...companion, gearId: null };
    const provider = gear.provider || companion.provider;
    return { ...companion, ...gear, id: companion.id, name: companion.name, provider, gearId: gear.id,
      defaultProvider: companion.defaultProvider || companion.provider,
      options: provider === companion.provider ? companion.options : W.data?.permissionDefaults?.[provider] };
  }

  let choiceEpoch = 0, pendingChoice = null;
  let draftInputVersion = 0;
  prompt()?.addEventListener('input', () => draftInputVersion++);
  function selectionContext({ protectDraft = false } = {}) {
    const revision = viewRevision, key = draftKey(), group = currentGroupId(), chatId = state.chat?.id;
    const draftSnapshot = () => JSON.stringify([draftInputVersion, prompt()?.value,
      globalThis.StarportComposer?.ids(), globalThis.StarportMentionPicker?.refs(prompt()?.value || '')]);
    const snapshot = protectDraft ? draftSnapshot() : null;
    return () => revision === viewRevision && key === draftKey() && group === currentGroupId() &&
      chatId === state.chat?.id && (!protectDraft || snapshot === draftSnapshot());
  }

  function chooseRoomGear(base, gearId, { isCurrent = selectionContext(), onSelected, preserveRoute = false } = {}) {
    const choice = base.gears?.find(item => item.id === gearId);
    if (!choice || !isCurrent()) return;
    const applyGear = (saved, id) => chooseRoomGear(saved, id, { isCurrent, onSelected, preserveRoute });
    if (!hasModel(choice, base.provider)) return Room.openGearDialog(W.companion(base.id), gearId, applyGear);
    const ticket = ++choiceEpoch;
    const roomId = currentGroupId() || 'default';
    const chatId = state.chat?.id;
    const sameView = () => ticket === choiceEpoch && chatId === state.chat?.id && roomId === (currentGroupId() || 'default');
    const apply = async () => {
      if (!sameView() || !isCurrent()) return false;
      requireGearSupport(W.data, { equal: true });
      const selected = withGear(W.companion(base.id), base.gears.find(gear => gear.id === gearId));
      if (!preserveRoute) setCollabMode(chatId, false);
      if (!await selectCompanion(selected, () => sameView() && isCurrent()) || !sameView() || !isCurrent()) return false;
      prompt()?.focus();
      onSelected?.();
      return true;
    };
    const job = (pendingChoice || Promise.resolve()).then(apply).catch(err => { toast(err.message); return false; });
    pendingChoice = job;
    job.then(() => { if (pendingChoice === job) pendingChoice = null; });
    return job;
  }

  function openCompanionGear(comp, id, options = {}) {
    const base = W.companion(comp.id) || comp;
    const { isCurrent = selectionContext() } = options;
    const placeholder = base.gears?.find(g => (g.provider || base.provider) === id && !hasModel(g, base.provider));
    Room.openGearDialog(base, placeholder?.id || null,
      (saved, gearId) => chooseRoomGear(saved, gearId, { ...options, isCurrent }), { provider: id });
  }

  function pickCompanion(comp, readiness, options) {
    const base = W.companion(comp.id) || comp;
    if (readiness.gear) return chooseRoomGear(base, readiness.gear.id, options);
    if (readiness.direct) return openCompanionGear(base, readiness.id, options);
    return setup()?.open(readiness.id, { ...options, companion: base });
  }

  function openCompanionPicker(options) {
    const trigger = ['composer-provider', 'prompt-enhance', 'composer-participants', 'prompt']
      .map(id => document.getElementById(id)).find(node => node?.getClientRects().length);
    if (!trigger) return false;
    openGearPopup(trigger, null, options);
    return true;
  }

  function requestModel({ origin = 'send', ...options } = {}) {
    const roomOptions = { isCurrent: selectionContext({ protectDraft: true }), preserveRoute: true, origin, ...options };
    const comp = activeCompanion();
    if (comp) {
      const p = currentProvider();
      const readiness = setup()?.readiness(comp.defaultProvider || comp.provider, p?.id || comp.provider, null);
      if (!readiness) return false;
      pickCompanion(comp, readiness, roomOptions);
      return true;
    }
    return openCompanionPicker(roomOptions);
  }

  function startSetupChat(id, name, owner = id, companionId, options = {}) {
    const { isCurrent = selectionContext(), selection, useCurrentModel, onSelected } = options;
    if (!isCurrent()) return;
    const chosen = typeof selection === 'function' ? selection() : selection;
    if (useCurrentModel && chosen?.model?.trim() && (id !== 'deepseek' || (chosen.service || chosen.provider)?.trim())) {
      prompt()?.focus();
      onSelected?.();
      return;
    }
    const members = W.companions();
    const base = companionId ? W.companion(companionId) : members.find(c => c.provider === owner);
    const pickOptions = { ...options, isCurrent };
    if (base) {
      const ready = [rememberedGear(base), ...(base.gears || [])].find(g => g && (g.provider || base.provider) === id && hasModel(g, base.provider));
      if (ready) return chooseRoomGear(base, ready.id, pickOptions);
      return openCompanionGear(base, id, pickOptions);
    }
    if (companionId) return;
    Room.openCompanionConfig(null, { worldMeta, defaultProvider:id, defaultName:name,
      onCreated: saved => {
        if (isCurrent() && saved.gears[0]) return chooseRoomGear(saved, saved.gears[0].id, pickOptions);
      }
    });
  }

  function createWelcomeCompanion(options) {
    if (options?.isCurrent?.() === false) return;
    const providers = state.providers || [];
    const ready = providers.filter(p => setup()?.canSelect(p));
    const current = activeCompanion()?.provider;
    const preferred = ready.find(p => p.id === current) || ready[0] || providers.find(p => p.installed && !p.retired);
    Room.openCompanionConfig(null, {
      worldMeta, defaultProvider: preferred?.id,
      onCreated: options && (saved => saved.gears[0] && chooseRoomGear(saved, saved.gears[0].id, options))
    });
  }

  function extraTools(members) {
    return (state.providers || []).filter(p => !p.retired && (
      p.id === 'ollama' && p.installed ||
      setup()?.canRun(p) && !members.some(([comp]) => companionUsesProvider(comp, p.id))
    ));
  }

  function renderWelcomeCompanions(root) {
    if (!root || state.chat || !state.loaded || W.status !== 'ready') return;
    const connection = setup();
    const groupId = currentGroupId(), active = activeCompanion();
    const providers = state.providers || [];
    const people = displayMembers(workbenchMembers(groupId), groupId);
    const hasReady = people.some(([, readiness]) => readiness.gear);
    const extra = extraTools(people);
    const intro = document.getElementById('welcome-setup-intro');
    if (intro) intro.hidden = people.some(([, readiness]) => ['ready', 'select-model'].includes(readiness.state)) ||
      providers.some(p => connection?.canRun(p));
    const signature = JSON.stringify([groupId, active?.id, active?.gearId, people,
      extra.map(p => [p.id, p.name, connection?.phase(p)]), i18n.language, !!W.data?.workbenchOrderCustom]);
    if (root.dataset.signature === signature) return;
    root.dataset.signature = signature;
    const card = ([comp, readiness]) => {
      const { gear } = readiness;
      const selected = active?.id === comp.id && active.gearId === (gear || readiness.configuredGear)?.id;
      const pick = () => pickCompanion(comp, readiness, { origin: 'welcome' });
      const select = el('button', { type: 'button', class: 'welcome-companion-pick',
        'aria-pressed': gear ? String(selected) : null,
        'aria-haspopup': gear ? null : 'dialog', onclick: pick
      }, [avatar(comp), el('strong', { text: comp.name }), selected && gear ? el('span', { class: 'welcome-companion-check', text: '✓', 'aria-hidden': 'true' }) : null]);
      const name = gearDisplayName(gear);
      const editDirectly = comp.gears?.length === 1 && isImplicitDefaultGear(gear);
      const trigger = gear ? el('button', { type: 'button', class: 'welcome-companion-gear', title: modelLine(withGear(comp, gear)),
        'aria-label': comp.name + ' · ' + tr('档位') + ' · ' + name,
        'aria-haspopup': 'dialog', 'aria-expanded': 'false',
        onclick: () => editDirectly ? Room.openGearDialog(comp, gear.id, chooseRoomGear) : openGearPopup(trigger, comp)
      }, [el('span', { text: [name, gear.effort && effortName(gear.effort)].filter(Boolean).join(' · ') }), icon('chevron')]) :
        el('button', { type: 'button', class: 'welcome-companion-waiting', text: tr(readinessLabels[readiness.state]),
          title: readiness.configuredGear && gearDisplayName(readiness.configuredGear), 'aria-haspopup': 'dialog', onclick: pick });
      return el('div', { class: 'welcome-companion-card' + (selected ? ' selected' : '') +
        (gear ? '' : ' pending') + (readiness.state === 'select-model' ? ' installed' : ''),
        'data-readiness': readiness.state, 'data-companion-id': comp.id }, [select, trigger]);
    };
    const grid = el('div', { class: 'welcome-companion-grid' + (hasReady ? ' ready' : '') }, people.map(card));
    root.replaceChildren(grid,
      el('div', { class: 'welcome-connection-links' }, [
        ...extra.map(p => el('button', { type: 'button', class: 'room-text-action', text: tr('使用 {name}', {name:p.name}),
          onclick: () => connection.canRun(p) ? connection.chat(p.id) : connection.open(p.id, { origin: 'welcome' }) })),
        el('button', { type: 'button', class: 'room-text-action', text: tr('创建新伙伴'), onclick: () => createWelcomeCompanion() }),
        extra.length ? null : el('button', { type: 'button', class: 'room-text-action', text: tr('使用其他工具'),
          onclick: () => StarportSettings.open('connections') })
      ]));
  }

  function gearActionsMenu(base, selectedId, finish, options) {
    const gears = base.gears || [];
    const rows = el('div', { class: 'gear-rows' });
    const node = el('div', { class: 'gear-popup gear-actions-menu sp-menu', role: 'dialog', 'aria-label': tr('档位') }, rows);
    const openEditor = id => {
      finish(true);
      if (options?.isCurrent?.() === false) return;
      Room.openGearDialog(base, id, (saved, gearId) => {
        if (options?.isCurrent?.() === false) return;
        if (gearId !== id || options?.onSelected) return chooseRoomGear(saved, gearId, options);
        const active = activeCompanion();
        if (active?.id === saved.id && composerGear(active, null)?.id === gearId) {
          return options?.preserveRoute ? chooseRoomGear(saved, gearId, options) : refreshSavedGlobalCompanion(saved.id);
        }
      });
    };
    for (const gear of gears) {
      const summary = modelLine({ ...gear, provider: gear.provider || base.provider });
      const name = gearDisplayName(gear);
      const pick = el('button', { class: 'gear-pick', type: 'button', title: name,
        'aria-pressed': String(gear.id === selectedId), onclick: () => { finish(); chooseRoomGear(base, gear.id, options); } }, [
        el('span', { class: 'gear-copy' }, [el('span', { text: name }), el('small', { text: summary, title: summary })]),
        gear.id === selectedId ? icon('check') : null
      ]);
      const edit = iconButton('pencil', tr('编辑档位') + ' · ' + name, () => openEditor(gear.id), 'gear-edit');
      const removeLabel = tr('删除档位「{name}」', { name });
      const remove = iconButton('trash', removeLabel, () => {
        finish(true);
        confirmDialog({ title: removeLabel, text: tr(gears.length === 1
          ? '删除最后一个档位后，此伙伴将显示「请选择模型」。'
          : '删除后，使用该档位的对话、模板与协作席位会改用其他可用档位。'),
          confirm: tr('删除档位'), danger: true, action: async () => {
            const shell = document.getElementById('agent-desk-dialog')?.firstElementChild;
            requireGearSupport(W.data, { equal: true });
            const next = gears.filter(item => item.id !== gear.id);
            const saved = await W.call('/companions/' + base.id, 'PATCH', {
              gears: next, expectedGears: gears, expectedProvider: base.provider, resetRemovedGearTuning: true
            });
            verifyGearList(saved, next, { previous: gears, refreshed: W.companion(base.id) });
            if (!options?.onSelected) await refreshSavedGlobalCompanion(base.id);
            closeDialog(shell);
          } });
      }, 'gear-remove');
      rows.append(el('div', { class: 'gear-action-row', 'data-gear-id': gear.id }, [pick, edit, remove]));
    }
    node.append(el('button', { class: 'gear-add', type: 'button', disabled: gears.length >= 7,
      title: gears.length >= 7 ? tr('每个伙伴最多 7 个档位') : tr('新增档位'),
      onclick: () => openEditor(null) }, [icon('plus'), tr('新增档位')]));
    return node;
  }

  function stepMenuFocus(event, node, selector) {
    const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const items = [...node.querySelectorAll(selector)].filter(item => !item.disabled);
    const active = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  function openGearPopup(trigger, base = null, options = {}) {
    options = { isCurrent: selectionContext(), ...options };
    if (sidebarGearChoice?.trigger === trigger) return sidebarGearChoice.close(true);
    sidebarGearChoice?.close();
    composerPopup?.close();
    participantsPopup?.close();
    const listeners = new AbortController();
    const signal = listeners.signal;
    const key = [state.chat?.id, currentGroupId()].join('/');
    const list = base ? gearActionsMenu(base, activeCompanion()?.id === base.id ? composerGear(activeCompanion(), currentProvider())?.id : rememberedGear(base)?.id, close, options) :
      el('div', { id: 'room-provider-popover', class: 'gear-popup room-provider-popover sp-menu', role: 'dialog', 'aria-label': tr('对话伙伴') });
    let submenu, owner, hoverTimer;
    function closeSub(restore = false) {
      clearTimeout(hoverTimer);
      submenu?.remove();
      submenu = null;
      owner?.querySelector('.gear-person-expand')?.setAttribute('aria-expanded', 'false');
      if (restore) owner?.querySelector('.gear-person-pick')?.focus();
      owner = null;
    }
    function close(restore = false) {
      closeSub();
      listeners.abort();
      list.remove();
      trigger.setAttribute('aria-expanded', 'false');
      sidebarGearChoice = null;
      if (restore) trigger.focus({ preventScroll: true });
    }
    function position() {
      if (!trigger.isConnected || [state.chat?.id, currentGroupId()].join('/') !== key) return close();
      const rect = trigger.getBoundingClientRect(), vp = window.visualViewport;
      const left = (vp?.offsetLeft || 0) + 8, top = (vp?.offsetTop || 0) + 8;
      const right = left + (vp?.width || innerWidth) - 16, bottom = top + (vp?.height || innerHeight) - 16;
      const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
      list.style.maxWidth = Math.min(base ? 370 : 296, right - left) + 'px';
      const width = list.offsetWidth;
      list.style.width = width + 'px';
      const above = rect.top - top - 5, below = bottom - rect.bottom - 5;
      const flip = below < list.scrollHeight && above > below;
      list.style.maxHeight = Math.max(48, flip ? above : below) + 'px';
      list.style.left = clamp(rect.left, left, right - width) + 'px';
      list.style.top = clamp(flip ? rect.top - 5 - list.offsetHeight : rect.bottom + 5, top, bottom - list.offsetHeight) + 'px';
      if (!submenu) return;
      const row = owner.getBoundingClientRect(), panel = list.getBoundingClientRect();
      submenu.style.maxWidth = Math.min(370, right - left) + 'px';
      const subWidth = submenu.offsetWidth;
      const subBottom = flip ? panel.bottom : bottom;
      const x = panel.right + subWidth <= right ? panel.right : panel.left - subWidth >= left ? panel.left - subWidth : right - subWidth;
      const overlap = x < panel.right && x + subWidth > panel.left;
      submenu.style.maxHeight = (bottom - top) + 'px';
      let subHeight = submenu.offsetHeight;
      let y;
      if (overlap) {
        submenu.style.maxHeight = (subBottom - top) + 'px';
        subHeight = submenu.offsetHeight;
        y = panel.top - subHeight >= top ? panel.top - subHeight : subBottom - subHeight;
      } else {
        const style = getComputedStyle(submenu);
        const padTop = parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth);
        const padBottom = parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth);
        const yTop = row.top - padTop;
        const yBottom = row.bottom + padBottom - subHeight;
        if (yTop >= top && yTop + subHeight <= subBottom) y = yTop;
        else if (yBottom >= top && yBottom + subHeight <= subBottom) y = yBottom;
        else y = (subHeight <= subBottom - top ? subBottom : bottom) - subHeight;
      }
      submenu.style.left = x + 'px';
      submenu.style.top = clamp(y, top, bottom - subHeight) + 'px';
    }
    function expand(row, comp, focus = false) {
      clearTimeout(hoverTimer);
      if (!row.querySelector('.gear-person-expand')) return;
      if (row !== owner) {
        closeSub();
        owner = row;
        const current = activeCompanion();
        const selectedId = current?.id === comp.id ? composerGear(current, currentProvider())?.id : rememberedGear(comp)?.id;
        submenu = gearActionsMenu(W.companion(comp.id) || comp, selectedId, close, options);
        submenu.onpointerenter = () => clearTimeout(hoverTimer);
        document.body.append(submenu);
        row.querySelector('.gear-person-expand').setAttribute('aria-expanded', 'true');
        position();
      }
      if (focus) (submenu.querySelector('[aria-pressed="true"]') || submenu.querySelector('button:not(:disabled)'))?.focus();
    }
    let peopleSignature;
    function refreshPeople() {
      if (base) return;
      const members = W.status === 'ready' ? displayMembers(currentRoom().members) : [];
      const signature = JSON.stringify([i18n.language, members.map(([comp, readiness]) =>
        [comp.id, comp.name, comp.avatar, comp.avatarImage, readiness.state, readiness.id, readiness.direct, readiness.gear])]);
      if (peopleSignature === signature) return;
      peopleSignature = signature;
      const focus = document.activeElement.closest('.gear-person') || owner;
      const focusedId = focus?.dataset.companionId;
      const focusExpand = document.activeElement.matches('.gear-person-expand');
      const scroll = list.scrollTop;
      closeSub();
      list.replaceChildren();
      for (const [comp, readiness] of members) {
        const name = readiness.gear ? gearDisplayName(readiness.gear) : tr(readinessLabels[readiness.state]);
        const primary = el('button', { class: 'gear-person-pick', type: 'button', title: comp.name + ' ' + name,
          onclick: () => { close(); pickCompanion(comp, readiness, options); }
        }, [avatar(comp), el('span', { text: comp.name }), el('small', { text: name, title: name })]);
        const arrow = el('button', { class: 'gear-person-expand', type: 'button', 'aria-expanded': 'false',
          'aria-label': comp.name + ' · ' + tr('档位'), onclick: () => expand(row, comp, true) }, icon('chevron'));
        const row = el('div', { class: 'gear-person', 'data-companion-id': comp.id }, [primary, readiness.gear ? arrow : null]);
        row.onpointerenter = event => {
          clearTimeout(hoverTimer);
          if (event.pointerType === 'mouse') hoverTimer = setTimeout(() => expand(row, comp), owner ? 200 : 100);
        };
        row.onpointerleave = () => clearTimeout(hoverTimer);
        row.onkeydown = event => {
          if (event.key === 'ArrowRight') { event.preventDefault(); expand(row, comp, true); }
        };
        list.append(row);
      }
      list.append(el('button', { type: 'button', class: 'gear-add', text: '＋ ' + tr('新建伙伴'),
        onclick: () => { close(); createWelcomeCompanion(options); } }));
      list.scrollTop = scroll;
      if (list.isConnected) {
        position();
        if (focusedId) {
          const row = [...list.children].find(item => item.dataset.companionId === focusedId);
          (row?.querySelector(focusExpand ? '.gear-person-expand' : '.gear-person-pick') ||
            list.querySelector('button'))?.focus({ preventScroll: true });
        }
      }
    }
    refreshPeople();
    document.body.append(list);
    trigger.setAttribute('aria-expanded', 'true');
    position();
    sidebarGearChoice = { close, position, trigger, refreshPeople };
    (list.querySelector('[aria-pressed="true"]') || list.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', event => {
      if (!trigger.contains(event.target) && !list.contains(event.target) && !submenu?.contains(event.target)) close();
    }, { capture: true, signal });
    document.addEventListener('focusin', event => {
      if (!trigger.contains(event.target) && !list.contains(event.target) && !submenu?.contains(event.target)) close();
    }, { signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' || (event.key === 'ArrowLeft' && submenu)) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (submenu) closeSub(true); else close(true);
      } else if (submenu?.contains(event.target)) stepMenuFocus(event, submenu, 'button');
      else if (list.contains(event.target)) stepMenuFocus(event, list, base ? 'button' : '.gear-person-pick, .gear-add');
    }, { capture: true, signal });
    window.addEventListener('resize', position, { signal });
    window.addEventListener('scroll', position, { capture: true, passive: true, signal });
    window.visualViewport?.addEventListener('resize', position, { signal });
  }

  function renderSidebarGears(active, room) {
    const node = document.getElementById('companion-gears');
    if (!node) return;
    const base = active && W.companion(active.id);
    const enabled = base && (!room.groupId || room.members.some(member => member.id === base.id));
    node.hidden = !enabled;
    document.getElementById('provider-options')?.classList.toggle('companion-options-replaced', !!enabled || !state.chat);
    const name = gearDisplayName(composerGear(active, typeof currentProvider === 'function' && currentProvider()));
    const signature = JSON.stringify([enabled && base.id, room.groupId, state.chat?.id, name, base?.gears, tr('档位')]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    if (sidebarGearChoice && node.contains(sidebarGearChoice.trigger)) sidebarGearChoice.close();
    if (!enabled) { node.replaceChildren(); return; }
    const button = el('button', { class: 'companion-gear-list-trigger', type: 'button', title: name,
      'aria-label': tr('档位') + ' · ' + name, 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
      onclick: () => openGearPopup(button, base), onkeydown: event => {
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); openGearPopup(button, base); }
      } }, [el('span', { text: name }), icon('chevron')]);
    node.replaceChildren(el('div', { class: 'gear-field' }, [el('span', { text: tr('档位') }), button]));
  }

  function renderSidebarCompanionZone() {
    const actionsEl = document.getElementById('sidebar-companion-actions');
    const listEl = document.getElementById('sidebar-companion-list');
    const stageEl = document.getElementById('companion-portrait-stage');
    if (!listEl || !stageEl) return;

    const room = currentRoom();
    const orderKey = roomOrderKey();
    if (companionDrag?.groupId === orderKey) return;
    companionDrag?.cancel();
    if (listEl.dataset.roomOrderKey !== orderKey) sidebarResizeDrag?.cancel();
    const focusedId = listEl.dataset.roomOrderKey === orderKey && listEl.contains(document.activeElement) &&
      document.activeElement.matches('.room-member-main') && sortableId(document.activeElement.closest('li'));
    listEl.dataset.roomOrderKey = orderKey;
    if (actionsEl) {
      actionsEl.replaceChildren(
        el('button', {
          type: 'button',
          class: 'sidebar-companion-link',
          text: tr('管理伙伴'),
          onclick: () => Room.openCompanionTemplatesManager()
        })
      );
    }

    if (W.status !== 'ready') {
      listEl.replaceChildren(
        el('li', { class: 'sidebar-companion-empty', text: W.status === 'error' ? tr('读取伙伴失败') : tr('正在加载伙伴…') })
      );
      stageEl.replaceChildren();
      return;
    }

    const active = activeCompanion();
    const activeId = active?.id || '';
    if (listEl.dataset.activeId !== activeId) {
      listEl.dataset.activeId = activeId;
      sidebarRevealPending = true;
    }
    const scrollTop = listEl.scrollTop;
    renderSidebarGears(active, room);
    renderSidebarBond(activeId, true);
    const mentionedIds = new Set(W.mentioned(prompt()?.value || '', mentionMembers()).map(c => c.id));
    const rows = [];
    for (const [c, readiness] of displayMembers(room.members)) {
      rows.push(sidebarCompanionRow(c, readiness, { activeId, mentionedIds }));
    }

    if (rows.length) {
      listEl.replaceChildren(...rows);
      listEl.scrollTop = scrollTop;
      if (focusedId) rows.find(row => sortableId(row) === focusedId)
        ?.querySelector('.room-member-main')?.focus({ preventScroll: true });
    } else {
      listEl.replaceChildren(
        el('li', { class: 'sidebar-companion-empty' }, [
          el('span', { text: tr('工作台还没有伙伴。') }),
          el('button', {
            type: 'button',
            class: 'room-text-action',
            text: tr('新建伙伴'),
            onclick: () => Room.openCompanionConfig(null, { worldMeta })
          })
        ])
      );
    }

    updateSidebarLayout();

    // Update #composer-provider pill with active companion label
    const curProv = typeof currentProvider === 'function' ? currentProvider() : null;
    renderComposerProvider(curProv);

    // Render Lower Half: 2D Portrait Stage
    const gallery = worldMeta.portraitGalleries[activeId];
    const portrait = gallery?.items.find(item => item.id === gallery.current);
    const pUrl = portraitUrlForCompanion(active);
    const sig = JSON.stringify([activeId, active?.name, active?.provider || curProv?.id, pUrl, portrait?.credit,
      portrait?.source, portrait?.status, gallery?.items.length, globalThis.StarportI18n?.language]);
    if (stageEl.dataset.portraitSig === sig) return;
    if (sidebarResizeDrag?.target === sidebarPortrait) sidebarResizeDrag.cancel();
    stageEl.dataset.portraitSig = sig;

    const displayName = active?.name || curProv?.name || tr('伙伴');
    const providerLabel = active
      ? W.PROVIDER_LABELS[active.provider] || active.provider
      : curProv?.name || '';

    const openPreview = () => import('/portrait-preview.js').then(mod => mod.openLargePortraitPreviewModal({
        src: pUrl, companionName: displayName, subtitle: providerLabel,
        gallery: worldMeta.portraitGalleries[activeId],
        readGallery: () => worldMeta.portraitGalleries[activeId],
        saveSelection: (selection, item) => savePortraitSelection(activeId, selection, undefined, item,
          item?.downloadable && !item.src ? item.sha256 : undefined),
        uploadPortrait: upload => savePortraitSelection(activeId, null, upload),
        deleteUpload: item => deletePortraitUpload(activeId, item),
        removePortrait: removePortraitFiles,
        visitWorld: () => globalThis.StarportWorldDock.openForCompanion({ companionId: activeId }).catch(error => toast(error.message))
    })).catch(error => toast(error.message));
    if (pUrl) {
      const label = tr('点击查看「{name}」大图立绘预览', { name: displayName });
      const img = el('img', {
        id: 'companion-portrait-img',
        class: 'companion-portrait-img',
        src: pUrl,
        alt: displayName,
        width: 960,
        height: 1360,
        draggable: 'false'
      });
      img.onload = () => {
        if (img.naturalWidth && img.naturalHeight) {
          img.width = img.naturalWidth;
          img.height = img.naturalHeight;
        }
        updateSidebarLayout();
      };
      img.onerror = () => {
        if (!img.isConnected) return;
        renderPortraitFallback(stageEl, active, gallery?.items.length ? openPreview : null);
        updateSidebarLayout();
      };
      stageEl.replaceChildren(
        el('div', { class: 'companion-portrait-glow', 'aria-hidden': 'true' }),
        el('button', { type: 'button', class: 'companion-portrait-open', 'aria-label': label, title: label, onclick: openPreview }, [img]),
        ...[portraitCredit(portrait)].filter(Boolean)
      );
    } else {
      renderPortraitFallback(stageEl, active, gallery?.items.length ? openPreview : null, portrait?.status);
    }
  }

  function renderPortraitFallback(stageEl, active, openPreview, status) {
    if (sidebarResizeDrag?.target === sidebarPortrait) sidebarResizeDrag.cancel();
    stageEl.replaceChildren(
      el('div', { class: 'companion-portrait-empty' }, [
        active ? avatar(active, 'room-avatar large') : null,
        status === 'downloading' ? el('span', { role: 'status', text: tr('正在下载立绘') }) : null,
        openPreview ? el('button', { type: 'button', class: 'secondary-button small-action',
          text: tr('立绘库'), onclick: openPreview }) : null,
        active ? el('button', {
          type: 'button',
          class: 'secondary-button small-action',
          text: tr('设置立绘与形象'),
          onclick: () => openActiveCompanionSettings()
        }) : null
      ])
    );
  }

  function renderPanel() {
    ensureRightPanelStructure();
    renderSidebarCompanionZone();

    const panel = document.getElementById('agent-desks-panel');
    if (!panel || panel.hidden) return;

    if (W.status === 'unavailable') {
      panel.replaceChildren(
        el('div', { class: 'room-empty' }, [
          el('p', { class: 'room-empty-title', text: tr('星港服务还是旧版本') }),
          el('p', {
            class: 'room-empty-text',
            text: tr('伙伴和工作流由在后台运行的星港服务保存。刷新网页、关掉窗口都不会重启它。')
          })
        ])
      );
      return;
    }
    if (W.status !== 'ready') {
      panel.replaceChildren(
        el('p', { class: 'room-empty-text', text: tr(W.status === 'error' ? '读取伙伴失败，稍后会重试。' : '正在读取…') })
      );
      return;
    }

    const chatId = state.chat?.id;
    const groupId = currentGroupId();
    const selected = selectedCollabMount(chatId)?.collabId;
    const signature = JSON.stringify([chatId, groupId, selected, W.sidebarCollabId?.(), globalThis.StarportI18n?.language,
      W.collabMountsFor(chatId), W.collaborations(), W.data.lastCollabSeats, W.runningForChat(chatId),
      W.data.lastDirectGearIds, W.data.workbenchOrder, W.companions(), state.chat?.companionGears,
      !chatId && prefs.collabRules[collabModeKey(null, groupId)]]);
    if (panel.dataset.collabSignature === signature && panel.firstElementChild?.classList.contains('collab-section')) return;
    panel.dataset.collabSignature = signature;
    const previous = panel.querySelector('.collab-architecture-list');
    const scroll = previous?.scrollTop || 0;
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.collabFocus : null;
    panel.replaceChildren(W.collabSection(chatId, groupId));
    panel.querySelector('.collab-architecture-list').scrollTop = scroll;
    if (focus) panel.querySelector('[data-collab-focus="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
  }

  const collabModeKey = (chatId, groupId = currentGroupId()) => chatId || 'draft:' + (groupId || '');
  const enabledCollabs = (chatId, projectId = currentGroupId()) => W.status === 'ready' ?
    W.collaborations().map(template => W.collabTarget(template.id, chatId, projectId)).filter(Boolean) : [];
  function selectedCollabMount(chatId) {
    const key = collabModeKey(chatId);
    const choice = prefs.collabMode[key];
    if (!choice) return null;
    const mounts = enabledCollabs(chatId);
    const selected = choice === true ? mounts.find(mount => mount.mountId && mount.active) :
      mounts.find(mount => mount.collabId === choice || mount.mountId === choice);
    if (selected && choice !== selected.collabId) {
      prefs.collabMode[key] = selected.collabId;
      savePrefs();
    }
    return selected || null;
  }

  const collabRunTarget = target => target && (W.data.collabInheritance
    ? { collabId: target.collabId } : { mountId: target.mountId });

  function setCollabMode(chatId, target) {
    const key = collabModeKey(chatId);
    if (typeof target === 'string' && target) prefs.collabMode[key] = W.collabMount(target)?.collabId || target;
    else delete prefs.collabMode[key];
    savePrefs();
    renderComposerTools();
    scheduleRender();
    globalThis.renderRun?.();
  }

  function clearCollabMode(chatId, mountId) {
    if (prefs.collabMode[collabModeKey(chatId)] === mountId || selectedCollabMount(chatId)?.mountId === mountId)
      setCollabMode(chatId, false);
  }

  function showCollab(collabId) {
    W.selectSidebarCollab(collabId);
    if (collabSeatSession) {
      renderPanel();
      return;
    }
    const panel = document.getElementById('features');
    if (panel && (globalThis.featuresDrawerMode?.() ? !panel.classList.contains('open') : panel.classList.contains('closed')))
      document.getElementById('features-toggle')?.click();
    switchRightTab('room');
  }

  let collabSeatSession = null;

  function syncCollabSeats(panelVisible = rightPanelVisible()) {
    document.getElementById('features').classList.toggle('features-seat-overlay', !!collabSeatSession && !panelVisible);
  }

  function rightPanelVisible() {
    const panel = document.getElementById('features');
    return !!panel && (globalThis.featuresDrawerMode?.() ? panel.classList.contains('open') : !panel.classList.contains('closed'));
  }

  function closeCollabSeats(restoreFocus = true) {
    if (!collabSeatSession) return false;
    const { selection, listScroll, bodyScroll, trigger } = collabSeatSession;
    collabSeatSession = null;
    if (composerPopup?.trigger.closest('#features')) composerPopup.close();
    if (participantsPopup?.trigger?.closest?.('#features')) participantsPopup.close();
    W.closeSidebarSeatGear?.();
    W.selectSidebarCollab(selection);
    document.getElementById('features').classList.remove('features-seat-session');
    syncCollabSeats();
    applyRightTabVisibility();
    renderPanel();
    const list = document.querySelector('.collab-architecture-list');
    if (list) list.scrollTop = listScroll;
    document.getElementById('features-body').scrollTop = bodyScroll;
    if (restoreFocus)
      (trigger?.isConnected ? trigger : document.querySelector('.room-mode-trigger') || prompt())?.focus({ preventScroll: true });
    return true;
  }

  function jumpToCollabSeats(chatId, collabId, { roleId = null, trigger = null } = {}) {
    const panel = document.getElementById('features');
    collabSeatSession ??= {
      context: collabModeKey(chatId),
      selection: W.sidebarCollabId() || (prefs.activeTab === 'room'
        ? panel.querySelector('.collab-architecture-row.active')?.dataset.collabId : null),
      bodyScroll: document.getElementById('features-body').scrollTop,
      listScroll: panel.querySelector('.collab-architecture-list')?.scrollTop || 0,
      trigger
    };
    setCollabMode(chatId, collabId);
    W.selectSidebarCollab(collabId);
    panel.classList.add('features-seat-session');
    syncCollabSeats();
    applyRightTabVisibility();
    renderPanel();
    const seat = roleId && panel.querySelector('.collab-sidebar-seat[data-role-id="' + CSS.escape(roleId) + '"]');
    if (seat) {
      seat.scrollIntoView({ block: 'nearest' });
      (seat.querySelector('.collab-seat-picker') || seat.querySelector('button'))?.focus({ preventScroll: true });
      return;
    }
    const row = document.querySelector('.collab-architecture-row[data-collab-id="' + CSS.escape(collabId) + '"]');
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector('button')?.focus({ preventScroll: true });
  }

  function collabDraftRules(groupId, collabId, overrides) {
    const key = collabModeKey(null, groupId);
    if (overrides !== undefined) {
      if (Object.keys(overrides).length) (prefs.collabRules[key] ||= {})[collabId] = overrides;
      else if (prefs.collabRules[key]) delete prefs.collabRules[key][collabId];
      savePrefs();
      scheduleRender();
    }
    return prefs.collabRules[key]?.[collabId];
  }

  function composerRoute(text, people) {
    const mentions = W.parseMentions(text, people, { main: true });
    const hits = [...new Map(mentions.map(hit => [hit.companion.id, hit.companion])).values()];
    const main = hits.some(c => c.main);
    const chatId = state.chat?.id;
    if (hits.length) return { mode: 'dispatch', hits, main };
    if (!main && W.status === 'ready') {
      const collab = selectedCollabMount(chatId);
      if (collab) return { mode: 'collab', hits, main, target: collab, template: W.collaboration(collab.collabId) };
    }
    return { mode: 'chat', hits, main };
  }

  const oneWayKey = () => state.chat?.id || 'draft';
  const oneWay = () => !!W.data?.oneWay && !!prefs.oneWay[oneWayKey()];

  function setOneWay(on) {
    if (on) prefs.oneWay[oneWayKey()] = true;
    else delete prefs.oneWay[oneWayKey()];
    savePrefs();
    renderComposerTools();
    prompt()?.focus();
  }

  function composerPlaceholder({ mode, template } = composerRoute(prompt()?.value || '', mentionMembers())) {
    return mode === 'collab' ? tr('以「{name}」协作发送…', { name: W.collabName(template) }) :
      t(state.chat && (state.messages?.length || state.messagePage?.hasOlder) ? '写下你想继续的事…' : '想让伙伴帮你做什么？');
  }

  let composerPopup;
  let participantsPopup;

  function openComposerList(trigger, className, label, groups, { multiple = false, add, below = false } = {}) {
    sidebarGearChoice?.close();
    participantsPopup?.close();
    if (composerPopup?.trigger === trigger) return composerPopup.close();
    composerPopup?.close();
    const list = el('div', {
      id: className, class: 'room-composer-popover sp-menu ' + className, role: 'listbox',
      tabindex: 0, 'aria-label': label, 'aria-multiselectable': multiple ? 'true' : null
    });
    const events = new AbortController();
    const options = [];
    const seatActions = new Map();
    let active = 0;
    let anchorBounds;

    function close(restoreFocus = false) {
      if (events.signal.aborted) return;
      const button = composerPopup.trigger;
      button.setAttribute('aria-expanded', 'false');
      button.removeAttribute('aria-controls');
      composerPopup = null;
      events.abort();
      list.remove();
      if (restoreFocus) (button.isConnected ? button : prompt())?.focus({ preventScroll: true });
    }

    function anchor(button) {
      const last = composerPopup.trigger;
      if (button !== last) last.setAttribute('aria-expanded', 'false');
      composerPopup.trigger = button;
      button.setAttribute('aria-expanded', 'true');
      button.setAttribute('aria-controls', list.id);
      const bounds = anchorBounds = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const margin = 8;
      const x = viewport?.offsetLeft || 0;
      const y = viewport?.offsetTop || 0;
      const width = viewport?.width || window.innerWidth;
      const height = viewport?.height || window.innerHeight;
      const popupWidth = Math.min(290, width - 2 * margin);
      const side = below && button.closest('#features')?.getBoundingClientRect().left - 6 - popupWidth;
      const opensBeside = typeof side === 'number' && side >= x + margin;
      const top = Math.max(y + margin, Math.min(bounds.bottom + 6, y + height - margin));
      const bottom = Math.max(y + margin, Math.min(bounds.top - 6, y + height - margin));
      const opensBelow = below && y + height - top > bottom - y;
      list.style.width = popupWidth + 'px';
      list.style.left = (opensBeside ? side : Math.max(x + margin, Math.min(bounds.right - popupWidth, x + width - popupWidth - margin))) + 'px';
      const start = opensBeside ? Math.max(y + margin, Math.min(bounds.top, y + height - 170)) : opensBelow ? top : bottom;
      list.style.top = start + 'px';
      list.style.transform = opensBeside || opensBelow ? 'none' : '';
      list.style.maxHeight = Math.max(0, Math.min(340, (opensBeside || opensBelow ? y + height - start : start - y) - margin)) + 'px';
    }

    function option(pick, last = false) {
      const row = el('div', {
        id: list.id + '-' + options.length, role: 'option', 'aria-selected': String(!!pick.selected),
        class: 'room-list-option' + (last ? ' room-list-add' : ''), title: pick.title,
        onclick: () => {
          if (!multiple) close();
          pick.choose();
          if (multiple && composerPopup?.close === close) {
            activate(options.indexOf(row));
            list.focus({ preventScroll: true });
          }
        },
        oncontextmenu: pick.context && (event => {
          event.preventDefault();
          close();
          pick.context();
        })
      }, [...pick.content, pick.preview ?? icon('check', 'room-list-check')]);
      row.dataset.choiceId = pick.id || '';
      options.push(row);
      if (!pick.preview) return row;
      const seats = pick.seats ? el('button', { type: 'button', class: 'room-mode-seats', tabindex: -1,
        text: tr('席位') + ' ›', 'aria-label': tr('席位') + ' · ' + pick.title,
        onclick: () => { close(); pick.seats(); }
      }) : null;
      if (seats) seatActions.set(row, seats);
      return el('div', { class: 'room-mode-choice', role: 'presentation' }, [row, seats]);
    }

    for (const group of groups) {
      if (!group.items.length) continue;
      if (!group.label) list.append(...group.items.map(pick => option(pick)));
      else list.append(el('div', { role: 'group', 'aria-label': group.label }, [
        el('div', { class: 'room-list-heading', text: group.label, 'aria-hidden': 'true' }),
        ...group.items.map(pick => option(pick))
      ]));
    }
    if (add) list.append(option(add, true));

    function activate(index) {
      options[active].classList.remove('active');
      active = index;
      const row = options[active];
      row.classList.add('active');
      list.setAttribute('aria-activedescendant', row.id);
      const viewport = list.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (bounds.top < viewport.top) list.scrollTop += bounds.top - viewport.top;
      if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom;
    }

    list.onkeydown = event => {
      if (event.isComposing) return;
      const { key } = event;
      const seats = seatActions.get(options[active]);
      if (event.target.matches('.room-mode-seats') && ['Enter', ' '].includes(key)) {
        event.preventDefault();
        event.stopPropagation();
        event.target.click();
        return;
      }
      if (seats && (key === 'ArrowRight' || (key === 'Tab' && !event.shiftKey && event.target === list))) {
        event.preventDefault();
        seats.focus();
        return;
      }
      if (event.target.matches('.room-mode-seats') && (key === 'ArrowLeft' || (key === 'Tab' && event.shiftKey))) {
        event.preventDefault();
        list.focus();
        return;
      }
      if (key === 'Tab') return close(true);
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'Escape') close(true);
      else if (key === 'Enter' || key === ' ') options[active].click();
      else if (key === 'Home') activate(0);
      else if (key === 'End') activate(options.length - 1);
      else activate((active + (key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    };
    const capture = { capture: true, signal: events.signal };
    document.addEventListener('pointerdown', event => {
      if (!list.contains(event.target) && !composerPopup.trigger.contains(event.target)) close();
    }, capture);
    document.addEventListener('scroll', event => {
      if (list.contains(event.target)) return;
      if (className !== 'collab-seat-popover' || !globalThis.StarportMobileOffline || !globalThis.featuresDrawerMode?.()) return close(true);
      const button = composerPopup.trigger;
      if (!button.isConnected) return close(true);
      if (!event.target?.contains?.(button)) return;
      const bounds = button.getBoundingClientRect();
      if (bounds.x !== anchorBounds.x || bounds.y !== anchorBounds.y ||
          bounds.width !== anchorBounds.width || bounds.height !== anchorBounds.height) anchor(button);
    }, capture);
    window.addEventListener('resize', () => close(true), capture);
    window.visualViewport?.addEventListener('resize', () => close(true), capture);
    window.visualViewport?.addEventListener('scroll', () => close(true), capture);

    composerPopup = { trigger, className, anchor, close, options };
    document.body.append(list);
    anchor(trigger);
    activate(Math.max(0, options.findIndex(row => row.getAttribute('aria-selected') === 'true')));
    list.focus({ preventScroll: true });
  }

  function listTrigger(className, label, content, open) {
    const button = el('button', {
      type: 'button', class: className, title: label, 'aria-label': label, 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
      onclick: () => open(button),
      onkeydown: event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (button.getAttribute('aria-expanded') !== 'true') open(button);
      }
    }, content);
    return button;
  }

  function sendModeTrigger(chatId, mode, target) {
    const context = collabModeKey(chatId);
    const chooseMode = id => {
      if (state.openingChat || context !== collabModeKey(state.chat?.id)) return;
      if (id && (W.status !== 'ready' || !W.collabTarget(id, chatId, currentGroupId()))) return;
      setCollabMode(chatId, id);
      if (id && rightPanelVisible() && !document.getElementById('features-toggle')?.hidden) {
        closeCollabSeats(false);
        W.selectSidebarCollab(id);
        switchRightTab('room');
        document.getElementById('agent-desks-panel')?.querySelector('.collab-sidebar-seats > header')
          ?.scrollIntoView({ block: 'nearest' });
      }
      prompt()?.focus();
    };
    const label = mode === 'collab' ? W.collabName(W.collaboration(target.collabId)) : tr('对话');
    return listTrigger('room-mode-trigger' + (mode === 'collab' ? ' is-active' : ''), tr('发送方式：{name}', { name: label }), [
      icon(mode === 'collab' ? 'collab' : 'chat'), el('span', { class: 'room-mode-name', text: label }), icon('chevronsUpDown', 'room-list-chevron')
    ], button => openComposerList(button, 'room-mode-popover', tr('发送方式'), [
      { items: [{ id: 'chat', selected: mode === 'chat', title: tr('发给当前选中的伙伴'),
        content: [icon('chat'), el('span', { class: 'room-list-name', text: tr('对话') })],
        preview: previewAvatars([activeCompanion()].filter(Boolean)),
        choose: () => chooseMode(false) }] },
      { label: tr('协作'), items: enabledCollabs(chatId).map(mount => ({
        id: mount.collabId,
        selected: target?.collabId === mount.collabId,
        title: W.collabName(W.collaboration(mount.collabId)),
        choose: () => chooseMode(mount.collabId),
        seats: () => jumpToCollabSeats(chatId, mount.collabId),
        preview: previewAvatars(W.collabParticipants(mount).people),
        content: [icon('collab'), el('span', { class: 'room-list-name', text: W.collabName(W.collaboration(mount.collabId)) }),
          mount.runningId ? el('i', { class: 'room-list-dot running', 'aria-label': tr('运行中') }) : null]
      })) }
    ], { add: {
      content: [icon('plus'), el('span', { class: 'room-list-name', text: tr('新建协作架构…') })],
      choose: () => W.newSidebarCollaboration()
    } }));
  }

  const MAX_COMPOSER_AVATARS = 8;
  let lastComposerTools;
  let lastComposerParticipants;
  let currentParticipantsView;
  let observedToolbarNode;
  let observedToolbarWidth = 0;

  function ensureToolbarObserver() {
    const bar = document.getElementById('composer-toolbar');
    if (!bar || observedToolbarNode === bar) return;
    observedToolbarNode = bar;
    observedToolbarWidth = bar.clientWidth || 0;
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        const width = bar.clientWidth || 0;
        if (width === observedToolbarWidth) return;
        observedToolbarWidth = width;
        if (!document.getElementById('composer-participants')?.hidden) renderComposerTools();
      });
      observer.observe(bar);
    }
    window.addEventListener?.('resize', () => {
      const width = bar.clientWidth || 0;
      if (width === observedToolbarWidth) return;
      observedToolbarWidth = width;
      if (!document.getElementById('composer-participants')?.hidden) renderComposerTools();
    });
  }

  function computeParticipantsLimit(total, hasMentions) {
    if (total <= 1) return total;
    const bar = document.getElementById('composer-toolbar');
    const barWidth = bar?.clientWidth || 0;
    if (!barWidth) return Math.min(MAX_COMPOSER_AVATARS, total);
    const inner = barWidth - 4;
    const end = bar.querySelector('.composer-toolbar-end');
    let reserved = 0;
    if (!hasMentions) {
      reserved = (end?.getBoundingClientRect?.().width || end?.offsetWidth || 0) + (inner > 520 ? 24 : 8);
    } else {
      const snippets = document.getElementById('composer-snippets')?.offsetWidth || 28;
      const contextSlot = bar.querySelector('.composer-context-slot')?.offsetWidth || 28;
      const oneWayBtn = bar.querySelector('.room-one-way')?.offsetWidth || 0;
      const mainBtn = bar.querySelector('.room-main-toggle');
      const mainNatural = mainBtn ? Math.max(mainBtn.scrollWidth || 0, mainBtn.offsetWidth || 0) : 0;
      const mainCap = inner <= 460 ? 84 : 160;
      reserved = snippets + contextSlot + (oneWayBtn ? oneWayBtn + 6 : 0) +
        (mainBtn ? Math.min(mainNatural || 76, mainCap) + 6 : 0) + 12;
    }
    const available = Math.max(34, inner - reserved);
    if (total <= MAX_COMPOSER_AVATARS && available >= 7 + 27 * total) return total;
    const moreSlot = total - 1 >= 10 ? 40 : 34;
    return Math.max(1, Math.min(MAX_COMPOSER_AVATARS, total - 1, Math.floor((available - moreSlot) / 27)));
  }

  function mentionGearLabel(comp) {
    if (!comp) return '';
    if (comp.id === 'main') return (typeof currentProvider === 'function' ? currentProvider()?.name : '') || '';
    const active = activeCompanion();
    const base = W.companion(comp.id) || comp;
    if (!base?.gears?.length) return W.PROVIDER_LABELS?.[base.provider] || base.provider || '';
    const gear = active?.id === base.id
      ? composerGear(active, typeof currentProvider === 'function' ? currentProvider() : null) || rememberedGear(base)
      : rememberedGear(base);
    return gearDisplayName(gear);
  }

  function openParticipantsPopup(trigger) {
    if (participantsPopup?.trigger === trigger) return participantsPopup.close(true);
    sidebarGearChoice?.close();
    composerPopup?.close();
    participantsPopup?.close();
    const view = currentParticipantsView;
    if (!view || !view.recipients?.length) return;
    const listeners = new AbortController();
    const signal = listeners.signal;
    const popup = el('div', {
      id: 'composer-participants-popover',
      class: 'composer-participants-popover sp-menu',
      role: 'dialog',
      tabindex: -1,
      'aria-label': tr('参与伙伴')
    });
    const listNode = el('div', { class: 'participants-popover-list' });
    let footerNode = null;
    let removedFromPopover = false;
    let nextFocusIndex = null;

    function close(restore = false, focusInput = false) {
      if (signal.aborted) return;
      listeners.abort();
      popup.remove();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      participantsPopup = null;
      if (focusInput) prompt()?.focus({ preventScroll: true });
      else if (restore && trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
    }

    function position() {
      if (!trigger.isConnected || trigger.disabled) return close(false, removedFromPopover);
      const rect = trigger.getBoundingClientRect(), vp = window.visualViewport;
      const left = (vp?.offsetLeft || 0) + 8, top = (vp?.offsetTop || 0) + 8;
      const right = left + (vp?.width || innerWidth) - 16, bottom = top + (vp?.height || innerHeight) - 16;
      const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
      const width = Math.min(286, Math.max(180, right - left));
      popup.style.width = width + 'px';
      listNode.style.maxHeight = '';
      const natural = popup.scrollHeight || 220;
      const above = rect.top - top - 6, below = bottom - rect.bottom - 6;
      const openAbove = above >= Math.min(natural, 180) || above >= below;
      const maxH = Math.max(72, Math.min(312, openAbove ? above : below));
      const footerH = footerNode ? (footerNode.offsetHeight || 38) : 0;
      listNode.style.maxHeight = Math.max(44, maxH - footerH - 2) + 'px';
      const height = popup.offsetHeight || Math.min(natural, maxH);
      popup.style.left = clamp(rect.left, left, right - width) + 'px';
      popup.style.top = clamp(openAbove ? rect.top - 6 - height : rect.bottom + 6, top, Math.max(top, bottom - height)) + 'px';
    }

    function renderRows() {
      const latest = currentParticipantsView;
      if (!latest || latest.mode !== participantsPopup.mode || latest.contextKey !== participantsPopup.contextKey || !latest.recipients?.length) {
        return close(false, removedFromPopover);
      }
      footerNode?.remove();
      footerNode = null;
      if (latest.mode === 'collab') {
        const seats = (latest.summary?.seats || []).filter(seat => seat.person);
        if (!seats.length) return close();
        listNode.replaceChildren(...seats.map(seat => el('button', {
          type: 'button',
          class: 'participants-popover-row is-action',
          'data-role-id': seat.roleId,
          title: [seat.roleLabel, seat.person.name, seat.gear].filter(Boolean).join(' · '),
          onclick: () => {
            const { chatId: cid, target: tgt } = currentParticipantsView || {};
            close();
            if (tgt) jumpToCollabSeats(cid, tgt.collabId, { roleId: seat.roleId, trigger });
          }
        }, [
          avatar(seat.person),
          el('span', { class: 'participants-popover-main' }, [
            el('span', { class: 'participants-popover-name', text: seat.person.name }),
            seat.gear ? el('span', { class: 'participants-popover-gear', text: seat.gear }) : null
          ]),
          el('span', { class: 'participants-popover-side' }, [
            el('span', { class: 'participants-popover-role', text: seat.roleLabel })
          ])
        ])));
        footerNode = el('div', { class: 'participants-popover-footer' }, [
          el('button', {
            type: 'button',
            class: 'participants-popover-seats',
            onclick: () => {
              const { chatId: cid, target: tgt } = currentParticipantsView || {};
              close();
              if (tgt) jumpToCollabSeats(cid, tgt.collabId, { trigger });
            }
          }, [
            el('span', { text: tr('调整席位') }),
            el('span', { 'aria-hidden': 'true', text: '›' })
          ])
        ]);
        popup.append(footerNode);
      } else {
        listNode.replaceChildren(...latest.hits.map((person, index) => {
          const displayName = person.id === 'main' ? tr(person.name) : person.name;
          const gear = mentionGearLabel(person);
          const removeLabel = tr('移除对 {name} 的点名', { name: displayName });
          return el('div', {
            class: 'participants-popover-row',
            'data-companion-id': person.id,
            title: [displayName, gear].filter(Boolean).join(' · ')
          }, [
            avatar(person),
            el('span', { class: 'participants-popover-main' }, [
              el('span', { class: 'participants-popover-name', text: displayName }),
              gear ? el('span', { class: 'participants-popover-gear', text: gear }) : null
            ]),
            el('span', { class: 'participants-popover-side' }, [
              person.main ? el('span', { class: 'participants-popover-role', text: tr('主对话') }) : null,
              el('button', {
                type: 'button',
                class: 'participants-popover-remove',
                title: removeLabel,
                'aria-label': removeLabel,
                onclick: event => {
                  event.stopPropagation();
                  removedFromPopover = true;
                  nextFocusIndex = index;
                  toggleMention(person, { focusPrompt: false });
                }
              }, [icon('cross')])
            ])
          ]);
        }));
      }
      position();
      if (nextFocusIndex !== null) {
        const buttons = [...popup.querySelectorAll('button:not(:disabled)')];
        const pick = buttons[Math.min(nextFocusIndex, buttons.length - 1)];
        nextFocusIndex = null;
        (pick || popup).focus({ preventScroll: true });
      }
      removedFromPopover = false;
    }

    popup.append(listNode);
    participantsPopup = {
      trigger,
      mode: view.mode,
      contextKey: view.contextKey,
      close,
      position,
      refresh: renderRows
    };
    document.body.append(popup);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', popup.id);
    renderRows();
    (popup.querySelector('button:not(:disabled)') || popup).focus({ preventScroll: true });

    const capture = { capture: true, signal };
    document.addEventListener('pointerdown', event => {
      if (!popup.contains(event.target) && !trigger.contains(event.target)) close();
    }, capture);
    document.addEventListener('keydown', event => {
      if (!popup.contains(event.target) && !trigger.contains(event.target)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close(true);
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && popup.contains(event.target)) {
        stepMenuFocus(event, popup, 'button');
      } else if (event.key === 'Tab') {
        close();
      }
    }, capture);
    window.addEventListener('resize', position, { signal });
    window.addEventListener('scroll', event => {
      if (!popup.contains(event.target)) position();
    }, { capture: true, passive: true, signal });
    window.visualViewport?.addEventListener('resize', position, { signal });
    window.visualViewport?.addEventListener('scroll', position, { signal });
  }

  function composerMode() {
    const people = mentionMembers();
    return composerRoute(prompt()?.value || '', people).mode;
  }

  function wireProviderPill() {
    const pill = document.getElementById('composer-provider');
    if (!pill || pill._starportProviderWired || pill.tagName !== 'BUTTON') return;
    pill._starportProviderWired = true;
    const open = () => openGearPopup(pill);
    pill.setAttribute('aria-haspopup', 'dialog');
    pill.setAttribute('aria-expanded', 'false');
    pill.title = activeCompanionPillTitle(typeof currentProvider === 'function' ? currentProvider() : null);
    pill.onclick = () => open();
    pill.onkeydown = event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      if (pill.getAttribute('aria-expanded') !== 'true') open();
    };
  }

  function ensureParticipantsTrigger(participants) {
    let button = participants.querySelector('.composer-participants-trigger');
    if (!button) {
      button = el('button', {
        type: 'button',
        class: 'composer-participants-trigger',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        onclick: () => openParticipantsPopup(button),
        onkeydown: event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          if (button.getAttribute('aria-expanded') !== 'true') openParticipantsPopup(button);
        }
      });
      participants.replaceChildren(button);
    }
    return button;
  }

  function renderComposerTools() {
    document.getElementById('starport-roundtable-bar')?.remove();
    wireProviderPill();
    ensureToolbarObserver();
    const composer = document.getElementById('composer');
    const tools = document.getElementById('room-composer-tools');
    if (!composer || !tools) return;

    const people = mentionMembers();
    const route = composerRoute(prompt()?.value || '', people);
    const { mode, hits, main, target } = route;
    const chatId = state.chat?.id;
    const groupId = currentGroupId();
    if (collabSeatSession && collabSeatSession.context !== collabModeKey(chatId)) closeCollabSeats(false);
    const pill = document.getElementById('composer-provider');
    pill.hidden = mode !== 'chat';
    if (mode !== 'chat' && sidebarGearChoice?.trigger === pill) sidebarGearChoice.close();
    globalThis.StarportPermissions?.render();

    const collabs = enabledCollabs(chatId);
    const showMode = !hits.length && !main;
    composer.classList.toggle('room-dispatch', mode !== 'chat');
    if ((!state.run && !state.collabQueueing) || mode === 'dispatch') {
      const placeholder = composerPlaceholder(route);
      if (prompt().placeholder !== placeholder) prompt().placeholder = placeholder;
    }

    const current = activeCompanion();
    const toolsSignature = JSON.stringify([chatId, groupId, mode, main, target?.collabId, oneWay(), W.data?.oneWay,
      current?.id, current?.name,
      showMode && collabs.map(m => {
        const template = W.collaboration(m.collabId);
        return [m.collabId, m.runningId, W.collabName(template)];
      }),
      tr('对话')]);
    if (lastComposerTools?.signature !== toolsSignature || lastComposerTools.tools !== tools) {
      if (composerPopup && (lastComposerTools?.chatId !== chatId || lastComposerTools?.groupId !== groupId ||
          composerPopup.className === 'room-mode-popover')) composerPopup.close();
      tools.hidden = !hits.length && !showMode;

      let switcher = null;
      if (hits.length) {
        const isolated = oneWay();
        switcher = el('span', { class: 'room-route-group' }, [
          current &&
            el(
              'button',
              {
                type: 'button',
                class: 'room-main-toggle',
                'aria-pressed': String(main),
                title: tr(main ? '移除对 {name} 的点名' : '添加对 {name} 的点名', { name: current.name }),
                onclick: () => toggleMention(current)
              },
              [el('span', { text: current.name })]
            ),
          W.data?.oneWay &&
            el(
              'button',
              {
                type: 'button',
                class: 'room-one-way',
                'aria-pressed': String(isolated),
                title: tr(isolated ? '允许伙伴查看之前的对话' : '仅让伙伴查看本条消息'),
                onclick: () => setOneWay(!isolated)
              },
              [icon('eyeOff'), el('span', { text: tr('单向可见') })]
            )
        ]);
      } else if (showMode) {
        switcher = sendModeTrigger(chatId, mode, target);
      }

      tools.replaceChildren(...(switcher ? [switcher] : []));
      lastComposerTools = { tools, chatId, groupId, signature: toolsSignature };
    }

    const participants = document.getElementById('composer-participants');
    if (participants) {
      const summary = target && W.collabParticipants(target);
      const recipients = summary?.people ?? hits;
      participants.hidden = mode === 'chat';
      if (participants.hidden) {
        currentParticipantsView = null;
        if (participantsPopup) participantsPopup.close(false, true);
      } else {
        const label = summary?.details ?? hits.map(c => c.id === 'main' ? tr(c.name) : c.name).join(tr('、'));
        const title = summary?.details ?? label;
        const limit = computeParticipantsLimit(recipients.length, hits.length > 0);
        const contextKey = [chatId || '', groupId || '', target?.collabId || ''].join('/');
        currentParticipantsView = { contextKey, chatId, groupId, mode, target, summary, hits, main, recipients };
        const trigger = ensureParticipantsTrigger(participants);
        trigger.disabled = !recipients.length;
        trigger.setAttribute('aria-label', tr('参与伙伴'));
        const partSignature = JSON.stringify([label, title, limit,
          recipients.map(({ id, avatar: av, avatarImage }) => [id, av, avatarImage])]);
        if (lastComposerParticipants !== partSignature || !trigger.firstElementChild) {
          trigger.replaceChildren(previewAvatars(recipients, { label, title, limit }));
          lastComposerParticipants = partSignature;
        }
        if (participantsPopup) participantsPopup.refresh();
      }
    }
  }

  const routing = new Set();

  function routeSend() {
    if (W.status !== 'ready') {
      if (!prefs.collabMode[collabModeKey(state.chat?.id)]) return false;
      toast(tr('暂时无法读取协作配置，草稿已保留。'));
      return true;
    }
    const text = prompt()?.value || '';
    const people = mentionMembers();
    const problem = W.scanMentions?.(text, people, { main: true }).error;
    if (problem) { toast(tr(problem)); return true; }
    const { mode, hits, target } = composerRoute(text, people);
    if (hits.length === 1 && hits[0].main && !oneWay()) return false;
    if (mode === 'chat') {
      if (!prefs.collabMode[collabModeKey(state.chat?.id)]) return false;
      toast(tr('暂时无法读取协作配置，草稿已保留。'));
      return true;
    }
    const targetChatId = state.chat?.id;
    const routeKey = JSON.stringify([targetChatId || currentGroupId(), target?.collabId || mode]);
    if (routing.has(routeKey)) return true;
    const chatBusy = !!state.run || !!W.chatBusy?.(targetChatId) || !!target?.runningId;
    if (globalThis.StarportComposer?.busy) {
      toast(tr('请等待附件添加完成'));
      return true;
    }
    const attachmentIds = globalThis.StarportComposer?.ids() || [];
    let sendText = text;
    if (hits.length) {
      const rest = W.parseMentions(text, people, { main: true })
        .reduceRight((value, hit) => value.slice(0, hit.start) + value.slice(hit.end), text)
        .trim();
      if (!rest && !attachmentIds.length) {
      toast(tr('写下要交给他们的事'));
        return true;
      }
      if (!rest && attachmentIds.length) {
        sendText = `${text.trimEnd()} ${t('请查看这些附件。')}`;
      }
    } else {
      if (!text.trim() && !attachmentIds.length) {
        toast(tr('请输入消息或添加附件'));
        return true;
      }
      sendText = text.trim() || t('请查看这些附件。');
    }
    const collabTarget = collabRunTarget(target);
    routing.add(routeKey);
    const draft = !state.chat;
    const groupId = currentGroupId();
    const isolated = hits.length > 0 && oneWay();
    const snapshot = mode !== 'dispatch' ? W.snapshotComposer?.() : null;
    const sendOptions = snapshot ? { fromComposer: true, snapshot } : { fromComposer: true };
    const overrides = draft && target ? collabDraftRules(groupId, target.collabId) : null;
    const run = mode === 'dispatch' ? W.dispatch(sendText, { isolated }) :
      (targetChatId && W.retryCollab(targetChatId, collabTarget, sendText, attachmentIds)) || W.withCollabSeats(target, async (expected, saved) => {
      let requestTarget = { ...collabTarget, ...expected };
      const blockers = saved ? saved.blockers : target.blockers;
      if (blockers?.length) {
        if (state.chat?.id === targetChatId) showCollab(target.collabId);
        throw new Error(blockers[0]);
      }
      if ((state.chat?.id ?? undefined) !== targetChatId || (!targetChatId && currentGroupId() !== groupId))
        throw new Error(tr('对话已切换，草稿已保留。'));
      const chat = await W.ensureChat({ collaboration: true });
      if (draft) {
        setCollabMode(chat.id, target.collabId);
        delete prefs.collabMode[collabModeKey(null, groupId)];
        savePrefs();
        if (overrides) {
          const rules = W.collabRuleOverrides(W.collaboration(target.collabId), overrides);
          const mount = await W.call('/chats/' + encodeURIComponent(chat.id) + '/collabs', 'POST',
            { collabId: target.collabId, overrides: rules, ...expected });
          requestTarget = { ...collabTarget, ...(mount.configVersion ? { expectedConfig: mount.configVersion } : {}) };
          if (collabDraftRules(groupId, target.collabId) === overrides) collabDraftRules(groupId, target.collabId, {});
        }
      }
      const busyNow = chatBusy || W.chatBusy?.(chat.id) || (state.chat?.id === chat.id && !!state.run);
      if (busyNow) return W.queueCollab(chat.id, requestTarget, sendText, sendOptions);
      return W.runCollab(chat.id, sendText, { ...sendOptions, ...requestTarget });
    });
    run
      .then(result => {
        if (!draft || !isolated || !result?.user?.chat_id) return;
        prefs.oneWay[result.user.chat_id] = true;
        delete prefs.oneWay.draft;
        savePrefs();
      })
      .catch(error => toast(error.message))
      .finally(() => {
        routing.delete(routeKey);
      });
    return true;
  }

  function renderAll() {
    globalThis.syncChatBusy?.();
    globalThis.StarportMentionPicker?.refresh();
    globalThis.StarportThemeCommand?.refresh();
    globalThis.StarportLegacyBrowserImport?.maybeMigrate();
    if (!state.chat && (draftCompanionId || draftDetachedProvider) &&
        draftCompanionGroup !== (state.draftGroup ?? null)) setDraftCompanion(null);

    reconcileActiveCompanionOptions();

    decorateSidebar();
    renderPanel();
    renderWelcomeCompanions(document.getElementById('welcome-providers'));
    renderComposerTools();
    sidebarGearChoice?.refreshPeople();
    // A collaboration starting or finishing changes what the queue offers; it has no run of its own.
    globalThis.renderRun?.();
  }

  let installed = false;
  let scheduled = false;

  function scheduleRender() {
    if (!installed || scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      applyRightTabVisibility();
      renderAll();
    });
  }

  let workingChats = '';
  function syncWorkingChats() {
    const next = [...new Set((W.data?.running || []).map(run => run.chatId))].sort().join(',');
    if (next === workingChats) return;
    workingChats = next;
    renderGroups();
  }

  function installHooks() {
    installed = true;
    const list = document.getElementById('sidebar-companion-list');
    installCompanionOrder(list);
    const panel = document.getElementById('features-body');
    for (const target of [sidebarList, sidebarPortrait]) {
      installSidebarResize(panel, list, document.getElementById('companion-' + target.kind + '-resizer'), target);
    }
    W.subscribe(scheduleRender);
    window.addEventListener('resize', updateSidebarLayout);
    document.fonts?.ready.then(updateSidebarLayout);
    document.fonts?.addEventListener('loadingdone', updateSidebarLayout);
    W.subscribe(syncWorkingChats);
    W.subscribe(() => globalThis.refreshReplyAuthorNames?.());

    if (worldChannel) {
      worldChannel.onmessage = event => {
        const type = event.data?.type;
        if (type === 'roster-changed' || type === 'sync-workflows') {
          Promise.all([W.load(), refreshWorldMeta()]).finally(() => scheduleRender());
        }
        if (type === 'portrait-changed') void refreshWorkshopArt();
      };
    }

    const promptEl = prompt();
    if (promptEl) {
      let signature = '';
      promptEl.addEventListener('input', () => {
        renderComposerTools();
        const next = W.mentioned(promptEl.value, mentionMembers())
          .map(c => c.id)
          .join(',');
        if (next !== signature) {
          signature = next;
          renderPanel();
        }
      });
    }

    Promise.all([W.load(), refreshWorldMeta()]).finally(() => {
      renderAll();
      if (typeof renderWelcome === 'function') renderWelcome();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installHooks);
  else setTimeout(installHooks, 0);

  function safeExportName(raw, fallback = 'template') {
    const clean = String(raw || '')
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
      .trim()
      .slice(0, 64);
    return clean || fallback;
  }

  function downloadTemplateJson(filename, data) {
    const safe = filename.endsWith('.json') ? filename : `${filename}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeExportName(safe.replace(/\.json$/i, '')) + '.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return Object.assign(Room, {
    downloadTemplateJson,
    renderAll,
    scheduleRender,
    routeSend,
    setCollabMode,
    selectedCollabMount,
    selectedCollabRunTarget: chatId => collabRunTarget(selectedCollabMount(chatId)),
    withSelectedCollabSeats: (chatId, action) => {
      const target = selectedCollabMount(chatId);
      if (!target && prefs.collabMode[collabModeKey(chatId)])
        throw new Error(tr('暂时无法读取协作配置，草稿已保留。'));
      return target ? W.withCollabSeats(target, expected => action({ ...collabRunTarget(target), ...expected })) : action(null);
    },
    composerPlaceholder,
    availableCollabs: enabledCollabs,
    openComposerList,
    showCollab,
    closeCollabSeats,
    syncCollabSeats,
    collabDraftRules,
    workflowCompanion: (id, projectId, chat = null) => {
      const person = W.companion(id);
      return person && withGear(person, rememberedGear(person, projectId, chat));
    },
    composerMode,
    clearCollabMode,
    roomInfo,
    currentGroupId,
    currentRoom,
    mentionMembers,
    roomMounts,
    modelLine,
    renderSidebarBond,
    toggleMention,
    worldMeta,
    chatCompanionEpoch: () => chatCompanionEpoch,
    syncChatCompanions,
    syncChatSnapshotBinding,
    bindChatCompanionOnServer,
    refreshWorldMeta,
    refreshWorkshopArt,
    applyWorldMetaPayload,
    broadcastWorldSync,
    builtinPortraitUrl,
    portraitName,
    portraitCredit,
    portraitThumbnails,
    workshopPortrait,
    savePortraitSelection,
    removePortraitFiles,
    deletePortraitUpload,
    activeCompanion,
    runningChatCompanionId,
    captureDraftCompanion,
    confirmDraftCompanion,
    draftCompanionIsCurrent,
    finishDraftCompanion: draft => {
      if (draftCompanionIsCurrent(draft)) {
        try { sessionStorage.removeItem(draftChoiceKey(state.draftGroup)); } catch {}
        setDraftCompanion(null);
      }
    },
    clearDraftCompanion: (reset = false) => {
      if (reset) {
        try { sessionStorage.removeItem(draftChoiceKey(null)); } catch {}
      }
      setDraftCompanion(null);
    },
    selectionContext, openCompanionPicker,
    renderWelcomeCompanions, startSetupChat, requestModel, renderComposerProvider, rememberedGear, withGear,
    activeCompanionPillText, activeCompanionPillTitle, resolveComposerGear, reconcileActiveCompanionOptions, pendingGearChoice: () => pendingChoice,
    replyCompanion,
    selectCompanion,
    selectProviderOrCompanion,
    applySavedCompanionToActiveChat,
    refreshSavedGlobalCompanion,
    onPrimaryOptionsChanged,
    openActiveCompanionSettings
  });
})();
