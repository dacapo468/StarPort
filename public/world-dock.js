'use strict';

// 星港 小星球控制器：
// 默认铺满星港窗口。窗口级全屏由本机后台切换。
globalThis.StarportWorldDock = (() => {
  const PLACE_KEY = 'starport-world-place';
  const WIDTH_KEY = 'starport-world-width';
  const OPEN_KEY = 'starport-world-open';
  const IMMERSIVE_KEY = 'starport-world-immersive';
  const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('starport-world') : null;

  let immersive = false;
  let isOpen = false;
  try {
    immersive = localStorage.getItem(IMMERSIVE_KEY) === '1';
    isOpen = immersive || localStorage.getItem(OPEN_KEY) === '1';
  } catch {}

  let place = ['full', 'split', 'window'].includes(localStorage.getItem(PLACE_KEY))
    ? localStorage.getItem(PLACE_KEY)
    : 'full';

  const newId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const hostId = newId();
  const ATTENTION_KEY = 'starport-world-attention';
  const POPUP_KEY = 'starport-world-detached';
  const POPUP_NAME = 'starport-world-realm';
  const DOCK_SNAPSHOT_TTL = 20_000;
  const SUSPENDED_SNAPSHOT_TTL = 24 * 60 * 60 * 1000;
  let detached;
  try { detached = JSON.parse(sessionStorage.getItem(POPUP_KEY)); } catch {}
  const locked = () => immersive || !!detached?.immersive;
  let approvalChat = immersive ? sessionStorage.getItem(ATTENTION_KEY) : null;
  let warm = false;
  let loadedRoom = null;
  let framePort, popupPort, frameId;
  let frameRelease;
  let syncFrame = null;
  let popupResumePending = false;
  let popupExitPending = false;
  let resizeDrag;
  let hostRoom = null;
  let hostChat = null;
  let coversMainView = false;
  let popupWin = null;
  let pendingSnapshot;
  let suspendedSnapshot;
  let popupVisit;

  const covered = () => typeof coverOpen !== 'undefined' && coverOpen;
  const currentRoomId = () => 'default';
  const currentChatId = () => state.chat?.world_visible ? state.chat.id : '';
  const buildUrl = targetPlace =>
    '/world/?place=' + targetPlace +
    (currentChatId() ? '&chat=' + encodeURIComponent(currentChatId()) : '') +
    (immersive ? '&immersive=1' : '') + '&host=' + encodeURIComponent(targetPlace === 'window' ? detached.id : frameId) +
    (targetPlace === 'window' ? '' : '&embed=1');

  function persistState() {
    try {
      if (isOpen && place !== 'window') localStorage.setItem(OPEN_KEY, '1');
      else localStorage.removeItem(OPEN_KEY);
      if (immersive) localStorage.setItem(IMMERSIVE_KEY, '1');
      else localStorage.removeItem(IMMERSIVE_KEY);
    } catch {}
  }

  function saveDetached() {
    if (detached) sessionStorage.setItem(POPUP_KEY, JSON.stringify(detached));
    else sessionStorage.removeItem(POPUP_KEY);
  }

  function openPopup() {
    const win = window.open('', POPUP_NAME, 'popup=yes,width=1440,height=920');
    if (!win) {
      toast(t('独立窗口被拦截，请允许弹出窗口后重试。'));
      return false;
    }
    popupWin = win;
    if (win.location.href === 'about:blank') {
      detached ||= { id: newId() };
      saveDetached();
      win.location.href = buildUrl('window');
    } else win.postMessage({ type: 'starport-world-reconnect' }, location.origin);
    win.focus();
    return true;
  }

  function takeSnapshot(target) {
    if (pendingSnapshot?.target !== target) return undefined;
    const snapshot = pendingSnapshot.snapshot;
    pendingSnapshot = undefined;
    const age = Date.now() - snapshot.capturedAt;
    return age >= 0 && age <= DOCK_SNAPSHOT_TTL ? snapshot : undefined;
  }

  function takeSuspendedSnapshot() {
    if (!suspendedSnapshot) return undefined;
    const age = Date.now() - suspendedSnapshot.capturedAt;
    if (age < 0 || age > SUSPENDED_SNAPSHOT_TTL) {
      suspendedSnapshot = undefined;
      return undefined;
    }
    const snapshot = suspendedSnapshot;
    suspendedSnapshot = undefined;
    return snapshot;
  }

  function open(preferredPlace = 'full') {
    if (locked()) return false;
    if (approvalChat || detached?.chatId) { resumeRoom(); return false; }
    const next = ['full', 'split', 'window'].includes(preferredPlace) ? preferredPlace : place;
    if (next === 'window' && !openPopup()) return false;
    place = next;
    try { localStorage.setItem(PLACE_KEY, place); } catch {}
    if (place === 'window') {
      close();
      const snapshot = popupPort && takeSnapshot('window', currentRoomId());
      if (snapshot) popupPort.postMessage({ type: 'restore-snapshot', snapshot });
      return true;
    }
    if (covered() && typeof closeThemeCover === 'function') closeThemeCover(false);
    isOpen = true;
    persistState();
    sync();
    $('#world-frame')?.focus({ preventScroll: true });
    const snapshot = framePort && takeSnapshot('embed', currentRoomId());
    if (snapshot) framePort.postMessage({ type: 'restore-snapshot', snapshot });
    return true;
  }

  function close() {
    if (locked()) return;
    showWorkbench({ release: true });
  }

  function showWorkbench({ release = false, chatId, approval = false } = {}) {
    if (approval) {
      approvalChat = chatId;
      if (immersive) sessionStorage.setItem(ATTENTION_KEY, chatId);
    } else {
      isOpen = false;
      approvalChat = null;
      sessionStorage.removeItem(ATTENTION_KEY);
    }
    warm = !release;
    persistState();
    sync();
    if (chatId && (approval || state.chat?.id !== chatId)) openChat(chatId).catch(error => toast(error.message));
    else $('#prompt')?.focus({ preventScroll: true });
  }

  function resumeRoom() {
    if (!approvalChat && detached) {
      if (!popupPort || !popupWin || popupWin.closed) {
        popupResumePending = true;
        if (!openPopup()) popupResumePending = false;
        return;
      }
      detached.chatId = null;
      saveDetached();
      popupPort.postMessage({ type: 'resume' });
      popupWin.focus();
      sync();
      return;
    }
    const resumingApproval = !!approvalChat;
    approvalChat = null;
    sessionStorage.removeItem(ATTENTION_KEY);
    if (resumingApproval) {
      hostRoom = currentRoomId();
      hostChat = currentChatId();
    }
    isOpen = true;
    persistState();
    sync();
    $('#world-frame')?.focus({ preventScroll: true });
    if (resumingApproval) framePort?.postMessage({ type: 'resume' });
  }

  function toggle() {
    if (locked()) return;
    if (approvalChat || detached?.chatId) return resumeRoom();
    if (place === 'window' && popupWin && !popupWin.closed) {
      popupWin.focus();
      return;
    }
    if (isOpen) showWorkbench();
    else open(place);
  }

  async function openForCompanion({ companionId }) {
    if (locked()) return;
    const roomId = currentRoomId();
    const context = { type: 'context', roomId, companionId, chatId: currentChatId() };
    if (approvalChat || detached?.chatId) resumeRoom();
    if (place === 'window') popupVisit = context;
    if (!open(place)) { popupVisit = null; return; }
    if (place === 'window') {
      if (popupPort) { popupPort.postMessage(context); popupVisit = null; }
    } else framePort?.postMessage(context);
  }

  const visibility = (visible, release = false) => ({
    type: 'visibility', visible, suspend: !visible && !release, release,
  });
  function cancelFrameRelease() {
    clearTimeout(frameRelease?.timer);
    frameRelease = null;
  }
  function unloadFrame(frame) {
    cancelFrameRelease();
    framePort?.close();
    framePort = null;
    frameId = null;
    loadedRoom = null;
    frame.src = 'about:blank';
  }
  function releaseFrame(frame) {
    if (!framePort) return unloadFrame(frame);
    if (frameRelease) return;
    const id = newId();
    // Allow the room to dispose GPU/audio state before navigating. Older rooms
    // may leave the release message unacknowledged.
    frameRelease = { id, frame, timer: setTimeout(() => unloadFrame(frame), 250) };
    framePort.postMessage({ ...visibility(false, true), releaseId: id });
  }

  function scheduleSync() {
    if (syncFrame !== null) return;
    syncFrame = requestAnimationFrame(() => {
      syncFrame = null;
      sync();
    });
  }
  function sync() {
    if (syncFrame !== null) cancelAnimationFrame(syncFrame);
    syncFrame = null;
    const button = $('#theme-cover-button') || $('#world-toggle');
    const detachedOpen = !!(popupWin && !popupWin.closed && place === 'window');
    if (button) {
      const pressed = String(isOpen || detachedOpen);
      const label = detachedOpen ? '切回小星球窗口' : isOpen ? '退出小星球' : '小星球';
      const title = detachedOpen ? label : isOpen ? '返回文字版星港视图' : '进入小星球';
      const aria = t(label), tooltip = t(title);
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
      if (button.dataset.i18nAriaLabel !== label) button.dataset.i18nAriaLabel = label;
      if (button.dataset.i18nTitle !== title) button.dataset.i18nTitle = title;
      if (button.getAttribute('aria-label') !== aria) button.setAttribute('aria-label', aria);
      if (button.title !== tooltip) button.title = tooltip;
    }

    const dock = $('#world-dock');
    const area = $('#workarea');
    const frame = $('#world-frame');
    if (!dock || !area || !frame) return;

    const effectivePlace = immersive ? 'full' : place;
    const showEmbed = isOpen && !approvalChat && effectivePlace !== 'window' && !covered();
    const returnButton = $('#world-return-room');
    const hideReturn = !approvalChat && !detached?.chatId && !detached?.immersive;
    if (returnButton && returnButton.hidden !== hideReturn) returnButton.hidden = hideReturn;
    const lockedWorkbench = (immersive && !!approvalChat) || !!detached?.immersive;
    if (button && button.hidden !== lockedWorkbench) button.hidden = lockedWorkbench;
    document.body.classList.toggle('world-approval-immersive', lockedWorkbench);
    const full = showEmbed && effectivePlace === 'full';
    const coverageChanged = coversMainView !== full;
    coversMainView = full;
    globalThis.StarportDesktopFullscreen?.setWorldActive(full || immersive || !!(detached?.immersive && detached.workbench));
    document.body.classList.toggle('world-fullscreen', full);
    const split = showEmbed && effectivePlace === 'split';
    area.classList.toggle('world-split', split);
    const visibilityChanged = dock.hidden === showEmbed;
    if (visibilityChanged) dock.hidden = !showEmbed;
    if (dock.inert !== !showEmbed) dock.inert = !showEmbed;
    if (!split) resizeDrag?.abort();
    if (showEmbed && frameRelease) unloadFrame(frame);
    if (!showEmbed && loadedRoom !== null && !warm && !isOpen) releaseFrame(frame);
    else if (visibilityChanged) framePort?.postMessage(visibility(showEmbed));
    if (coverageChanged || visibilityChanged) document.dispatchEvent(new Event('starport-world-coverage'));

    if (!showEmbed) return;

    const roomId = currentRoomId();
    const chatId = currentChatId();
    const placeChanged = frame.dataset.place !== effectivePlace;
    if (loadedRoom === null) {
      hostRoom = roomId;
      hostChat = chatId;
      frameId = newId();
      frame.src = buildUrl(effectivePlace);
      loadedRoom = roomId;
      frame.dataset.place = effectivePlace;
    } else {
      if (hostRoom !== roomId || hostChat !== chatId) {
        hostRoom = roomId;
        hostChat = chatId;
        framePort?.postMessage({ type: 'context', roomId, chatId });
      }
      if (placeChanged) {
        frame.dataset.place = effectivePlace;
        framePort?.postMessage({ type: 'placed', place: effectivePlace });
      }
    }
    if (split && (visibilityChanged || placeChanged) && !resizeDrag) fitWidth();
  }

  // --- Split Resizer -----------------------------------------------------------------------
  const MIN_W = 380, CHAT_MIN = 340;
  function setWidth(area, val, areaWidth = area.getBoundingClientRect().width) {
    const limit = Math.max(MIN_W, (areaWidth || 900) - CHAT_MIN);
    const w = Math.round(Math.max(MIN_W, Math.min(limit, val)));
    if (area.style.getPropertyValue('--world-width') !== w + 'px') area.style.setProperty('--world-width', w + 'px');
    return w;
  }
  function fitWidth() {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    const area = $('#workarea');
    if (saved && area) setWidth(area, saved);
  }
  function setupResizer() {
    const handle = $('#world-resizer');
    const area = $('#workarea');
    if (!handle || !area) return;
    handle.addEventListener('dblclick', () => {
      $('#workarea')?.style.removeProperty('--world-width');
      try { localStorage.removeItem(WIDTH_KEY); } catch {}
    });
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.isPrimary || innerWidth <= 650 || !area.classList.contains('world-split')) return;
      e.preventDefault();
      resizeDrag?.abort();
      const { pointerId } = e;
      const { right, width } = area.getBoundingClientRect();
      const drag = resizeDrag = new AbortController();
      const { signal } = drag;
      let resizeFrame = null;
      let nextWidth;
      const resize = () => {
        resizeFrame = null;
        return setWidth(area, nextWidth, width);
      };
      signal.addEventListener('abort', () => {
        if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
        if (nextWidth !== undefined) {
          const finalWidth = resize();
          try { localStorage.setItem(WIDTH_KEY, String(finalWidth)); } catch {}
        }
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
        handle.classList.remove('dragging');
        document.body.classList.remove('resizing-panels', 'world-resizing');
        if (resizeDrag === drag) resizeDrag = null;
      }, { once: true });
      // The divider moves with the layout. Finish the drag even if the release lands off it.
      const options = { signal, capture: true };
      window.addEventListener('pointermove', move => {
        if (move.pointerId !== pointerId) return;
        if (!(move.buttons & 1)) return drag.abort();
        nextWidth = right - move.clientX;
        if (resizeFrame === null) resizeFrame = requestAnimationFrame(resize);
      }, options);
      for (const type of ['pointerup', 'pointercancel']) {
        window.addEventListener(type, end => {
          if (end.pointerId !== pointerId) return;
          if (type === 'pointerup' && nextWidth !== undefined) nextWidth = right - end.clientX;
          drag.abort();
        }, options);
      }
      handle.addEventListener('lostpointercapture', end => {
        if (end.pointerId === pointerId && !handle.hasPointerCapture(pointerId)) drag.abort();
      }, { signal });
      window.addEventListener('blur', () => drag.abort(), { signal });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) drag.abort();
      }, { signal });
      handle.classList.add('dragging');
      document.body.classList.add('resizing-panels', 'world-resizing');
      try { handle.setPointerCapture?.(pointerId); } catch {
        // Window listeners still cover the drag if capture fails.
      }
    });
    addEventListener('resize', () => {
      if (isOpen && place === 'split' && !resizeDrag) fitWidth();
    });
  }

  addEventListener('message', event => {
    const { data, origin, source } = event;
    if (origin !== location.origin || data?.type !== 'starport-world-connect') return;
    const frame = $('#world-frame');
    const embedded = !!frameId && data.host === frameId && source === frame?.contentWindow;
    if (!embedded) {
      if (!detached || data.host !== detached.id || !source || source.closed ||
          (popupWin && !popupWin.closed && source !== popupWin)) return;
      try {
        if (source.opener !== window || source.name !== POPUP_NAME || source.location.pathname !== '/world/') return;
      } catch { return; }
      popupWin = source;
    }
    const { port1, port2 } = new MessageChannel();
    if (embedded) {
      framePort?.close();
      framePort = port1;
    } else {
      popupPort?.close();
      popupPort = port1;
    }
    port1.onmessage = ({ data: message }) => {
      if (embedded ? port1 !== framePort || frame.contentWindow !== source :
        port1 !== popupPort || popupWin !== source) return;
      if (!embedded && message?.type === 'popup-pagehide') {
        // A reload also hides the old page. Keep its link if the window is still open.
        setTimeout(() => {
          if (port1 === popupPort && source.closed) receiveWorld({ type: 'unload' }, false, port1);
        }, 250);
        return;
      }
      if (!embedded && source.closed && message?.type !== 'unload') return;
      receiveWorld(message, embedded, port1);
    };
    source.postMessage({ type: 'starport-world-connected', host: data.host,
      visible: embedded ? !$('#world-dock').hidden : !detached.chatId,
      immersive: embedded ? immersive : !!detached.immersive,
      place: embedded ? frame.dataset.place : 'window',
      snapshot: takeSnapshot(embedded ? 'embed' : 'window') ??
        (embedded ? undefined : takeSuspendedSnapshot()) }, origin, [port2]);
    if (embedded && frameRelease) port1.postMessage({ ...visibility(false, true), releaseId: frameRelease.id });
    if (!embedded && popupResumePending) {
      popupResumePending = false;
      resumeRoom();
    }
    if (!embedded && popupVisit) {
      port1.postMessage(popupVisit);
      popupVisit = null;
    }
    if (embedded && hostChat !== data.chatId && !approvalChat) {
      port1.postMessage({ type: 'context', roomId: hostRoom, chatId: hostChat });
    }
  });

  function receiveWorld(data, embedded, port) {
    if (!data) return;
    if (embedded && data.type === 'released') {
      if (frameRelease && data.releaseId === frameRelease.id) unloadFrame(frameRelease.frame);
      return;
    }
    if (embedded && !isEmbedVisible() && !(data.type === 'unimmerse' && approvalChat)) return;
    switch (data.type) {
      case 'immerse':
        if (locked()) return;
        if (!embedded) {
          detached.immersive = true;
          saveDetached();
          sync();
          port.postMessage({ type: 'immersive', immersive: true });
          return;
        }
        immersive = true;
        persistState();
        sync();
        port.postMessage({ type: 'immersive', immersive: true });
        break;
      case 'unimmerse': {
        if (embedded ? !immersive : !detached?.immersive || popupExitPending) return;
        const returning = embedded ? !!approvalChat : !!detached.chatId;
        if (embedded) {
          immersive = false;
          approvalChat = null;
          sessionStorage.removeItem(ATTENTION_KEY);
          if (returning) {
            hostRoom = currentRoomId();
            hostChat = currentChatId();
          }
          persistState();
        } else {
          detached.immersive = false;
          detached.chatId = null;
          delete detached.workbench;
          saveDetached();
        }
        sync();
        port.postMessage({ type: 'immersive', immersive: false });
        if (returning) port.postMessage({ type: 'resume' });
        break;
      }
      case 'workbench':
        if (embedded && !immersive) showWorkbench();
        else if (!embedded && !detached.immersive) {
          const { snapshot } = data;
          const age = Date.now() - snapshot?.capturedAt;
          suspendedSnapshot = snapshot?.version === 1 && Number.isFinite(snapshot.capturedAt) &&
            age >= 0 && age <= DOCK_SNAPSHOT_TTL &&
            Number.isFinite(snapshot.player?.x) &&
            Number.isFinite(snapshot.player?.y) && Array.isArray(snapshot.companions)
            ? { ...snapshot, roomId: currentRoomId(), suspended: true } : undefined;
          popupWin?.close();
          clearPopup();
          window.focus();
          $('#prompt')?.focus({ preventScroll: true });
        }
        break;
      case 'pc':
        if (!embedded) {
          if (detached.immersive) {
            if (detached.chatId || data.physical !== true || popupExitPending) return;
            popupExitPending = true;
            port.postMessage({ type: 'exit' });
          } else window.focus();
          break;
        }
        if (immersive) {
          if (data.physical !== true) return;
          immersive = false;
          showWorkbench({ release: true });
        } else showWorkbench();
        break;
      case 'unload':
        if (locked() && (embedded || !popupExitPending)) return;
        suspendedSnapshot = undefined;
        if (embedded) close();
        else {
          window.focus();
          clearPopup();
        }
        break;
      case 'approval':
        if (typeof data.chatId !== 'string' || !data.chatId || approvalChat) return;
        if (embedded) showWorkbench({ approval: true, chatId: data.chatId });
        else {
          if (detached.chatId) return;
          detached.chatId = data.chatId;
          if (detached.immersive) detached.workbench = true;
          saveDetached();
          port.postMessage(visibility(false));
          window.focus();
          sync();
          openChat(data.chatId).catch(error => toast(error.message));
        }
        break;
      case 'dock':
        if (locked() || !['full', 'split', 'window'].includes(data.place)) return;
        if (embedded === (data.place === 'window') && data.snapshot?.version === 1 &&
            Number.isFinite(data.snapshot.capturedAt)) {
          pendingSnapshot = { target: embedded ? 'window' : 'embed', snapshot: { ...data.snapshot, roomId: currentRoomId() } };
        }
        const hasHandoff = !!pendingSnapshot;
        if (!open(data.place)) { pendingSnapshot = undefined; return; }
        if (hasHandoff) suspendedSnapshot = undefined;
        if (!embedded && data.place !== 'window') {
          popupWin?.close();
          clearPopup();
        }
        break;
    }
  }

  function clearPopup() {
    popupPort?.close();
    popupPort = popupWin = detached = null;
    popupResumePending = popupExitPending = false;
    saveDetached();
    sync();
  }

  let restoringFullscreen = false;
  window.addEventListener('focus', async () => {
    if (!detached?.immersive || !detached.chatId || restoringFullscreen) return;
    const fullscreen = globalThis.StarportDesktopFullscreen;
    if (!fullscreen) return;
    restoringFullscreen = true;
    try {
      await fullscreen.ready();
      if (detached?.immersive && detached.chatId && document.hasFocus() &&
          fullscreen.fullscreen !== true) await fullscreen.enter();
    } finally { restoringFullscreen = false; }
  });

  channel?.addEventListener('message', ({ data }) => {
    if (data?.type === 'sync-workflows') {
      globalThis.StarportWorkflows?.load?.();
      if (typeof refresh === 'function') refresh().catch(() => {});
    }
  });

  const typingEvents = new AbortController();
  const textInputTypes = new Set(['text', 'search', 'email', 'tel', 'url', 'password']);
  let typingAt = -Infinity;
  let typingControl, composing = false, imeTimer, endTimer;
  let compositionEndedAt = -Infinity;
  function sendTyping(state, at = Date.now()) {
    const data = { type: 'host-typing', state, at, ttlMs: 4000 };
    if (frameId && isEmbedVisible()) framePort?.postMessage({ ...data, hostId: frameId });
    channel?.postMessage({ ...data, hostId });
  }
  function endTyping() {
    clearInterval(imeTimer);
    clearTimeout(endTimer);
    composing = false;
    if (typingControl) sendTyping('end');
    typingControl = null;
  }
  function reportTyping(event) {
    const field = document.activeElement;
    if (!field || (event.target !== field && !field.contains(event.target)) || field.disabled || field.readOnly) return;
    if (field.tagName !== 'TEXTAREA' && !(field.tagName === 'INPUT' && textInputTypes.has(field.type)) &&
        !field.isContentEditable) return;
    clearTimeout(endTimer);
    if (event.type === 'compositionstart' || (event.type === 'compositionupdate' && !composing)) {
      composing = true;
      clearInterval(imeTimer);
      imeTimer = setInterval(() => {
        if (!composing || document.hidden || !document.hasFocus() ||
            !typingControl?.isConnected || document.activeElement !== typingControl) {
          endTyping();
          return;
        }
        sendTyping('active');
      }, 2000);
    }
    const at = Date.now();
    if (typingControl === field && event.type === 'input' && !composing && at - typingAt < 500) {
      endTimer = setTimeout(endTyping, 4000);
      return;
    }
    typingAt = at;
    typingControl = field;
    sendTyping('active', at);
  }
  const typingOptions = { capture: true, signal: typingEvents.signal };
  for (const type of ['input', 'compositionstart', 'compositionupdate']) document.addEventListener(type, reportTyping, typingOptions);
  document.addEventListener('compositionend', event => {
    compositionEndedAt = event.timeStamp;
    clearInterval(imeTimer);
    composing = false;
    clearTimeout(endTimer);
    endTimer = setTimeout(endTyping, 350);
  }, typingOptions);
  document.addEventListener('focusout', endTyping, typingOptions);
  window.addEventListener('blur', endTyping, typingOptions);
  document.addEventListener('visibilitychange', () => { if (document.hidden) endTyping(); }, typingOptions);
  window.addEventListener('pagehide', event => {
    endTyping();
    resizeDrag?.abort();
    if (!event.persisted) {
      if (syncFrame !== null) cancelAnimationFrame(syncFrame);
      cancelFrameRelease();
      typingEvents.abort();
      framePort?.close();
      popupPort?.close();
      channel?.close();
    }
  });

  window.addEventListener('keydown', e => {
    if (locked() && e.code === 'F11') {
      const fullscreen = globalThis.StarportDesktopFullscreen;
      if (fullscreen) fullscreen.guardImmersiveKey(e);
      else e.preventDefault();
      return;
    }
    if (!e.isTrusted || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.key === 'Process' || !isEmbedVisible() || !framePort) return;
    const escape = e.code === 'Escape';
    if (place !== 'full' && !escape) return;
    if (document.querySelector('dialog[open]')) return;
    const frame = $('#world-frame');
    const focused = document.activeElement;
    const fromSplitPrompt = escape && place === 'split' && focused === $('#prompt');
    if (focused === frame || e.ctrlKey || e.metaKey || e.altKey ||
        (!fromSplitPrompt && focused?.closest('input,textarea,select,[contenteditable]'))) return;
    if (escape) {
      if (composing || e.timeStamp - compositionEndedAt <= 50 || globalThis.StarportMusic?.isOpen?.() ||
          document.querySelector(':is(:popover-open), #mounted-folders-popover:not([hidden])') ||
          [...document.querySelectorAll('[role="menu"], [role="listbox"]')].some(menu => menu.getClientRects().length)) return;
      if (resizeDrag) {
        resizeDrag.abort();
        e.preventDefault();
        return;
      }
    }
    const bindings = globalThis.StarportWorldKeybinds;
    if (!['Escape', 'Tab'].includes(e.code) &&
        !bindings.actionForCode(bindings.parseSavedKeybinds(localStorage.getItem(bindings.KEYBIND_STORAGE_KEY)), e.code)) return;
    e.preventDefault();
    if (!e.repeat) framePort.postMessage({ type: 'keydown', key: e.key, code: e.code, shiftKey: e.shiftKey,
      pressedAt: performance.timeOrigin + e.timeStamp });
    if (!escape) frame.focus({ preventScroll: true });
  });

  const isEmbedVisible = () => isOpen && place !== 'window' && !approvalChat && !covered() && !$('#world-dock')?.hidden;

  document.addEventListener('DOMContentLoaded', () => {
    $('#world-toggle')?.addEventListener('click', toggle);
    $('#world-return-room')?.addEventListener('click', resumeRoom);
    setupResizer();
    sync();
    if (detached) channel?.postMessage({ type: 'opener-ready' });
    const attentionChat = approvalChat || detached?.chatId;
    if (attentionChat) openChat(attentionChat).catch(error => toast(error.message));
  });

  return { open, openForCompanion, close, toggle, sync: scheduleSync,
    isEmbedVisible,
    get immersive() { return locked(); },
    get coversMainView() { return coversMainView; } };
})();
