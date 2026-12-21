'use strict';

// The LaTeX editor beside a conversation (the page itself is public/latex). Per conversation it is
// closed, docked left or right of the conversation in a frame, or in its own window; the top bar's
// TeX button opens and closes it. Text selected in the editor becomes a quote card above the
// composer, and the next message carries it in front of what the user wrote; a box dragged over
// the PDF arrives as a picture attachment.
globalThis.StarportLatexDock = (() => {
  const PREFS = 'starport-latex-dock', PLACE = 'starport-latex-place', WIDTH = 'starport-latex-width', KEPT = 'starport-latex-kept:';
  const DOCK_SIDE = 'starport-latex-dock-side';
  const hostId = globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random();
  let docking = false, enabled = false;
  const lifetime = globalThis.AbortController && new AbortController();
  function watch(target, type, handler, options) {
    target?.addEventListener(type, handler, { ...options, signal: lifetime?.signal });
  }
  const MAX_KEPT = 12, MAX_KEPT_CHARS = 60000;
  const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('starport-latex') : null;
  const quotes = new Map();
  const opening = new Set();
  const detachedWindows = new Map();
  let prefs = {}, frameChat = null;
  try { prefs = JSON.parse(localStorage.getItem(PREFS)) || {}; } catch {}
  const save = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch {} };
  const covered = () => !!globalThis.StarportWorldDock?.coversMainView || (typeof coverOpen !== 'undefined' && coverOpen) ||
    (typeof projectsViewOpen !== 'undefined' && projectsViewOpen);
  const chatId = () => enabled && !covered() ? state.chat?.id || null : null;
  const lastPlace = () => (['left', 'right', 'window'].includes(localStorage.getItem(PLACE)) ? localStorage.getItem(PLACE) : 'right');
  const url = (id, place) => '/latex/?chat=' + encodeURIComponent(id) +
    (place === 'window' ? '' : '&embed=1&place=' + place);
  const cursorHash = cursor => cursor?.path ? '#' + new URLSearchParams({
    path: cursor.path, line: cursor.line || 1, column: cursor.column || 0
  }) : '';
  const post = message => channel?.postMessage(message);
  const referenceHash = request => '#' + new URLSearchParams({ open: JSON.stringify(request) });
  const canOpenReference = id => enabled && !!id;

  function setPref(id, value) {
    if (value) prefs[id] = value; else delete prefs[id];
    // Only the most recent conversations keep a remembered editor.
    const ids = Object.keys(prefs);
    if (ids.length > 200) for (const old of ids.slice(0, ids.length - 200)) delete prefs[old];
    save();
  }

  // Ask detached editors first. With noopener, a successful window.open also returns null;
  // a new editor announces itself with 'opened' to update the dock once it is running.
  async function openWindow(id, cursor) {
    if (opening.has(id)) return;
    opening.add(id);
    try {
      const here = channel && await new Promise(resolve => {
        let done = false;
        const finish = found => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          channel.removeEventListener?.('message', listen);
          resolve(found);
        };
        const listen = ({ data }) => {
          if (data?.type === 'here' && data.chatId === id && data.place === 'window') finish(true);
        };
        const timer = setTimeout(() => finish(false), 100);
        channel.addEventListener('message', listen);
        post({ type: 'where', chatId: id });
      });
      if (!enabled) return;
      if (here) {
        post({ type: 'focus-window', chatId: id });
        if (cursor?.path) post({ type: 'reveal', chatId: id, ...cursor, focus: true });
        setPref(id, { open: true, place: 'window' });
        sync();
      } else globalThis.window?.open?.(url(id, 'window') + cursorHash(cursor), '_blank', 'popup=yes,noopener,width=1280,height=860');
    } finally {
      opening.delete(id);
    }
  }

  function toggle() {
    const id = chatId();
    if (!id) return;
    const pref = prefs[id];
    const place = pref?.place || lastPlace();
    if (place === 'window') { openWindow(id); return; }
    setPref(id, { open: !pref?.open, place });
    sync();
  }

  function sync() {
    const id = chatId(), pref = id ? prefs[id] : null, button = $('#latex-toggle');
    if (button) {
      button.hidden = !id;
      button.setAttribute('aria-pressed', String(!!pref?.open));
      const detached = pref?.open && pref.place === 'window';
      const label = detached ? '切回 LaTeX 窗口' : 'LaTeX 编辑器';
      const title = detached ? label : 'LaTeX 编辑器：源码、PDF 预览，选中的源码可以直接引用';
      button.dataset.i18nAriaLabel = label;
      button.dataset.i18nTitle = title;
      button.setAttribute('aria-label', t(label));
      button.title = t(title);
    }
    show(pref?.open && pref.place !== 'window' ? id : null, pref?.place);
    renderQuote();
  }

  function show(id, place, cursor) {
    const dock = $('#latex-dock'), area = $('#workarea'), frame = $('#latex-frame');
    if (!dock || !area || !frame) return;
    area.classList.toggle('latex-left', !!id && place === 'left');
    area.classList.toggle('latex-right', !!id && place !== 'left');
    dock.hidden = !id;
    if (!id) {
      // Keep the current editor suspended so an unsaved draft survives a plugin toggle.
      if (frameChat && (enabled || frameChat !== state.chat?.id)) { frame.src = 'about:blank'; frameChat = null; }
      return;
    }
    if (frameChat !== id || cursor?.path) {
      frame.src = url(id, place === 'left' ? 'left' : 'right') + (cursor?.reference ? referenceHash(cursor) : cursorHash(cursor));
      frameChat = id;
      frame.dataset.place = place;
    }
    else if (frame.dataset.place !== place) { frame.dataset.place = place; post({ type: 'placed', chatId: id, place }); }
    fit();
    return true;
  }

  let choosingReference = false;
  function chooseReferenceFolder(folder) {
    return new Promise(resolve => {
      const previous = document.activeElement;
      const dialog = el('dialog', { class: 'file-choice-dialog sp-dialog sp-dialog-standard', 'aria-labelledby': 'tex-reference-heading' });
      const close = result => {
        dialog.close(); dialog.remove();
        if (previous?.isConnected) previous.focus({ preventScroll: true });
        resolve(result);
      };
      const cancel = el('button', { type: 'button', class: 'secondary-button', text: t('取消'), onclick: () => close(null) });
      dialog.append(
        el('div', { class: 'dialog-heading' }, [el('h2', { id: 'tex-reference-heading', text: t('这个文件位于另一个 TeX 项目文件夹') })]),
        el('div', { class: 'dialog-body' }, [
          el('p', { class: 'file-choice-reference', text: folder }),
          el('p', { class: 'muted', text: t('可以切换此对话的 TeX 项目，也可以另开窗口并保留当前项目。') })
        ]),
        el('div', { class: 'dialog-footer' }, [cancel,
          el('button', { type: 'button', class: 'secondary-button', text: t('新开编辑器'), onclick: () => {
            // Reserve the popup during the click, before the request to create the editor.
            const popup = window.open('about:blank', '_blank', 'popup=yes,width=1280,height=860');
            if (popup) popup.opener = null;
            close({ mode: 'new', popup });
          } }),
          el('button', { type: 'button', class: 'primary-button', text: t('切换到这个文件夹'), onclick: () => close({ mode: 'switch' }) })
        ])
      );
      dialog.addEventListener('cancel', event => { event.preventDefault(); close(null); });
      document.body.append(dialog);
      dialog.showModal(); cancel.focus();
    });
  }

  function referenceWindow(id) {
    if (!channel) return null;
    const requestId = crypto.randomUUID();
    return new Promise(resolve => {
      const finish = value => { clearTimeout(timer); channel.removeEventListener('message', receive); resolve(value); };
      const receive = ({ data }) => {
        if (data?.type === 'here' && data.requestId === requestId && data.chatId === id && data.place === 'window') finish(data.windowId);
      };
      const timer = setTimeout(() => finish(null), 200);
      channel.addEventListener('message', receive);
      post({ type: 'where', chatId: id, requestId });
    });
  }

  async function openReference(id, plan, location) {
    if (chatId() !== id || choosingReference) return;
    choosingReference = true;
    try {
      const choice = plan.choice ? await chooseReferenceFolder(plan.folder) : { mode: 'current' };
      if (!choice || chatId() !== id) { choice?.popup?.close(); return; }
      const request = { mode: choice.mode, expected: plan.expected, target: plan.path,
        reference: encodeURIComponent(plan.path), line: location.line, column: location.column == null ? 0 : location.column - 1 };
      const popupBlocked = '浏览器可能拦截了独立 TeX 窗口，请允许弹窗后重试';
      if (choice.mode === 'new') {
        if (!choice.popup) throw Error(t(popupBlocked));
        try {
          const { editorId } = await api('/latex/open-reference', 'POST', { chatId: id, ...request });
          const path = plan.path.split(/[\\/]/).pop();
          choice.popup.location.replace(url(editorId, 'window') + '&standalone=1' + cursorHash({ ...request, path }));
        } catch (error) { choice.popup.close(); throw error; }
        return;
      }
      const pref = prefs[id];
      const frame = $('#latex-frame');
      if (frameChat === id) {
        const side = frame.dataset.place === 'left' ? 'left' : 'right';
        setPref(id, { open: true, place: side });
        sync();
        const send = () => {
          if (frameChat === id && chatId() === id) frame.contentWindow?.postMessage({ type: 'starport-tex-reference', chatId: id, request }, window.location.origin);
        };
        if (frame.contentDocument?.readyState === 'complete' && frame.contentDocument.URL !== 'about:blank') send();
        else watch(frame, 'load', send, { once: true });
        return;
      }
      const windowId = await referenceWindow(id);
      if (chatId() !== id) return;
      if (windowId) {
        setPref(id, { open: true, place: 'window' });
        sync();
        post({ type: 'open-reference', chatId: id, windowId, request });
        return;
      }
      const preferred = pref?.place || lastPlace();
      if (preferred === 'window') {
        const popup = window.open(url(id, 'window') + referenceHash(request), '_blank', 'popup=yes,width=1280,height=860');
        if (popup) { popup.opener = null; return; }
        toast(popupBlocked);
      }
      const side = preferred === 'left' ? 'left' : 'right';
      setPref(id, { open: true, place: side });
      show(id, side, request);
      sync();
    } finally { choosingReference = false; }
  }

  // --- width -----------------------------------------------------------------------------------
  const MIN = 360, CHAT_MIN = 340;
  function limit() { return Math.max(MIN, $('#workarea').getBoundingClientRect().width - CHAT_MIN); }
  function setWidth(value, remember = true) {
    const width = Math.round(Math.max(MIN, Math.min(limit(), value)));
    $('#workarea').style.setProperty('--latex-width', width + 'px');
    if (remember) localStorage.setItem(WIDTH, String(width));
  }
  function fit() {
    const saved = Number(localStorage.getItem(WIDTH));
    if (saved) setWidth(saved, false);
  }
  function setupResizer() {
    const handle = $('#latex-resizer'), dock = $('#latex-dock');
    if (!handle || !dock) return;
    watch(handle, 'dblclick', () => { $('#workarea').style.removeProperty('--latex-width'); localStorage.removeItem(WIDTH); });
    watch(handle, 'keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const grow = (e.key === 'ArrowLeft') === $('#workarea').classList.contains('latex-right');
      setWidth(dock.getBoundingClientRect().width + (grow ? 24 : -24));
    });
    watch(handle, 'pointerdown', e => {
      if (e.button !== 0 || innerWidth <= 650) return;
      e.preventDefault();
      handle.setPointerCapture?.(e.pointerId);
      handle.classList.add('dragging');
      // The frame would swallow the pointer while it passes over it.
      document.body.classList.add('resizing-panels', 'latex-resizing');
      const box = $('#workarea').getBoundingClientRect(), right = $('#workarea').classList.contains('latex-right');
      const move = m => setWidth(right ? box.right - m.clientX : m.clientX - box.left);
      const up = () => {
        handle.classList.remove('dragging');
        document.body.classList.remove('resizing-panels', 'latex-resizing');
        handle.removeEventListener('pointermove', move);
      };
      watch(handle, 'pointermove', move);
      watch(handle, 'pointerup', up, { once: true });
      watch(handle, 'pointercancel', up, { once: true });
    });
    watch(globalThis, 'resize', () => { if (!$('#latex-dock').hidden) fit(); });
  }

  // --- the quote card --------------------------------------------------------------------------
  function lines(quote) {
    const name = quote.path.split('/').pop();
    return quote.fromLine === quote.toLine
      ? t('{path} 第 {line} 行', { path: name, line: quote.fromLine })
      : t('{path} 第 {from}–{to} 行', { path: name, from: quote.fromLine, to: quote.toLine });
  }
  // A conversation's quotes: the live one follows what is selected in the editor and leaves with the
  // selection; the kept ones stay until they are sent or removed, also across a page reload.
  const sameQuote = (a, b) => a.path === b.path && a.fromLine === b.fromLine && a.toLine === b.toLine && a.text === b.text;
  function quotesOf(id) {
    if (!quotes.has(id)) {
      let pinned = [];
      try { pinned = JSON.parse(localStorage.getItem(KEPT + id)) || []; } catch {}
      quotes.set(id, { live: null, pinned: Array.isArray(pinned) ? pinned.filter(q => typeof q?.path === 'string' && typeof q?.text === 'string') : [] });
    }
    return quotes.get(id);
  }
  function saveKept(id) {
    const { pinned } = quotesOf(id);
    try { if (pinned.length) localStorage.setItem(KEPT + id, JSON.stringify(pinned)); else localStorage.removeItem(KEPT + id); } catch {}
  }
  // The selection is not shown a second time when that very passage is already kept.
  function shown(id) {
    if (!enabled) return { live: null, pinned: [] };
    const { live, pinned } = quotesOf(id);
    return { pinned, live: live && !pinned.some(quote => sameQuote(quote, live)) ? live : null };
  }
  function keep(id, quote) {
    const entry = quotesOf(id);
    if (!entry.pinned.some(item => sameQuote(item, quote))) {
      if (entry.pinned.length >= MAX_KEPT) { toast('最多保留 {count} 段引用', { count: MAX_KEPT }); return; }
      if (entry.pinned.reduce((sum, item) => sum + item.text.length, quote.text.length) > MAX_KEPT_CHARS) { toast('保留的引用太长了，先移除一些'); return; }
      entry.pinned.push(quote);
      saveKept(id);
    }
    if (entry.live && sameQuote(entry.live, quote)) entry.live = null;
    if (id === state.chat?.id) renderQuote();
  }
  const readQuote = data => ({ path: data.path, fromLine: Number(data.fromLine) || 1, toLine: Number(data.toLine) || Number(data.fromLine) || 1, text: data.text.slice(0, 20000) });
  const PIN_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M8 3h8l-1 7 3 4H6l3-4z"/></svg>';
  const keepKey = () => (/Mac/.test(globalThis.navigator?.platform || '') ? '⌘ L' : 'Ctrl L');
  function quoteChip(id, quote, kept) {
    const open = el('button', { type: 'button', class: 'quote-open', title: t('在编辑器里显示') + '\n' + quote.path }, [
      el('span', { class: 'quote-mark', 'aria-hidden': 'true', text: 'TeX' }),
      el('span', { class: 'quote-label', text: lines(quote) }),
      el('span', { class: 'quote-preview', text: quote.text.trim().split('\n')[0].slice(0, 120) })
    ]);
    open.onclick = () => {
      const pref = prefs[id];
      const place = pref?.place || lastPlace();
      const cursor = { path: quote.path, line: quote.fromLine };
      if (place === 'window') { void openWindow(id, cursor); return; }
      if (!pref?.open) {
        setPref(id, { open: true, place });
        show(id, place, cursor);
        sync();
      } else post({ type: 'reveal', chatId: id, ...cursor });
    };
    const remove = el('button', { type: 'button', class: 'attachment-remove', text: '×', 'aria-label': t('移除引用') });
    remove.onclick = () => {
      const entry = quotesOf(id);
      if (kept) { entry.pinned = entry.pinned.filter(item => item !== quote); saveKept(id); } else entry.live = null;
      renderQuote();
      $('#prompt').focus();
    };
    const parts = [open];
    if (!kept) {
      const pin = el('button', { type: 'button', class: 'quote-keep', title: t('保留这段引用，可以继续框选别处 · {key}', { key: keepKey() }), 'aria-label': t('保留这段引用') });
      pin.innerHTML = PIN_ICON;
      pin.append(el('kbd', { text: keepKey() }));
      pin.onclick = () => { keep(id, quote); $('#prompt').focus(); };
      parts.push(pin);
    }
    parts.push(remove);
    return el('div', { class: 'attachment-chip quote-chip' + (kept ? ' kept' : ' live') }, parts);
  }
  function renderQuote() {
    const box = $('#composer-quote');
    if (!box) return;
    const id = state.chat?.id, { live, pinned } = id ? shown(id) : { live: null, pinned: [] };
    box.hidden = !live && !pinned.length;
    box.replaceChildren(...pinned.map(quote => quoteChip(id, quote, true)), ...(live ? [quoteChip(id, live, false)] : []));
  }

  // What the message says in front of the user's own words. A fence longer than any backtick run
  // in the selection keeps it intact.
  function quoteText(quote) {
    const longest = Math.max(2, ...(quote.text.match(/`+/g) || []).map(run => run.length));
    const fence = '`'.repeat(longest + 1);
    const where = quote.fromLine === quote.toLine ? t('第 {line} 行', { line: quote.fromLine }) : t('第 {from}–{to} 行', { from: quote.fromLine, to: quote.toLine });
    return `> ${t('引用')} \`${quote.path}\` ${where}\n\n${fence}latex\n${quote.text.replace(/\n+$/, '')}\n${fence}\n\n`;
  }
  // Called by the senders (app-send.js, workflows.js): the text to send, with the cards in front,
  // the kept ones first and then what is selected now.
  function quoteParts(id) {
    const { live, pinned } = shown(id);
    return (live ? [...pinned, live] : pinned).map(quoteText);
  }
  function withQuote(id, text) {
    const parts = quoteParts(id);
    return parts.length ? parts.join('') + (text.trim() ? text : t(parts.length > 1 ? '请看这几段源码。' : '请看这段源码。')) : text;
  }
  function has(id) { const { live, pinned } = shown(id); return !!live || pinned.length > 0; }
  function sent(id) {
    if (!enabled) return;
    const entry = quotesOf(id), had = !!entry.live || entry.pinned.length > 0;
    entry.live = null; entry.pinned = [];
    saveKept(id);
    if (had) renderQuote();
  }

  async function takeDock({ chatId: id, place, cursor, requestId }) {
    let ok = false;
    if (enabled && !covered() && !docking) {
      docking = true;
      try {
        if (state.chat?.id !== id) await openChat(id);
        if (enabled && !covered() && state.chat?.id === id) {
          if (!show(id, place, cursor)) return;
          localStorage.setItem(PLACE, place);
          localStorage.setItem(DOCK_SIDE, place);
          setPref(id, { open: true, place });
          sync();
          try { globalThis.window?.focus?.(); } catch {}
          ok = true;
        }
      } catch (error) {
        toast(error.message);
      } finally {
        docking = false;
        if (requestId || ok) post({ type: 'docked', requestId, hostId, chatId: id, ok });
      }
    } else if (requestId) post({ type: 'docked', requestId, hostId, chatId: id, ok });
  }

  channel?.addEventListener('message', ({ data }) => {
    const id = data?.chatId;
    if (!enabled || !id || typeof id !== 'string') return;
    if (data.type === 'selection' && typeof data.text === 'string' && typeof data.path === 'string') {
      quotesOf(id).live = readQuote(data);
      if (id === state.chat?.id) renderQuote();
    } else if (data.type === 'selection-clear') {
      quotesOf(id).live = null;
      if (id === state.chat?.id) renderQuote();
    } else if (data.type === 'keep' && typeof data.text === 'string' && typeof data.path === 'string') {
      keep(id, readQuote(data));
    } else if (data.type === 'attachment' && typeof data.attachment?.id === 'string' && data.attachment.kind === 'image') {
      try {
        globalThis.StarportComposer?.attach(data.attachment, draftKey(id));
      } catch (error) { toast(error.message); }
    } else if (data.type === 'dock-probe' && data.requestId && !covered() && !docking) {
      post({ type: 'dock-offer', requestId: data.requestId, chatId: id, hostId,
        hostKind: 'text', visible: !document.hidden, activeChat: state.chat?.id === id });
    } else if (data.type === 'dock-commit' && data.requestId && data.targetHostId === hostId) {
      void takeDock({ ...data, place: data.place === 'left' ? 'left' : 'right' });
    } else if (data.type === 'dock' && ['left', 'right', 'window'].includes(data.place) && !covered()) {
      if (data.place === 'window') {
        localStorage.setItem(PLACE, 'window');
        setPref(id, { open: true, place: 'window' });
        sync();
      } else void takeDock(data);
    } else if (data.type === 'close') {
      if (prefs[id]) setPref(id, { ...prefs[id], open: false });
      sync();
    } else if (data.type === 'opened' && data.place === 'window') {
      detachedWindows.set(id, data.windowId);
      setPref(id, { open: true, place: 'window' });
      sync();
    } else if (data.type === 'closed' && data.place === 'window' && prefs[id]?.place === 'window') {
      if (detachedWindows.has(id) && detachedWindows.get(id) !== data.windowId) return;
      detachedWindows.delete(id);
      setPref(id, { ...prefs[id], open: false });
      sync();
    }
  });

  // Ctrl L from the input box keeps what is selected; inside the editor its page handles the key.
  watch(document, 'keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === 'Process' ||
        !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.getModifierState?.('AltGraph')) return;
    const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    if ((event.code === 'KeyF' || key === 'f') && !$('#latex-dock')?.hidden &&
        $('#latex-dock')?.contains(document.activeElement)) {
      event.preventDefault();
      $('#latex-frame')?.contentWindow?.postMessage({ type: 'starport-latex-search' }, location.origin);
      return;
    }
    if (key !== 'l') return;
    const id = state.chat?.id, live = id ? shown(id).live : null;
    if (!live) return;
    event.preventDefault();
    keep(id, live);
  });
  function mount() {
    watch($('#latex-toggle'), 'click', toggle);
    setupResizer();
    sync();
  }
  if (!document.readyState || document.readyState === 'loading') watch(document, 'DOMContentLoaded', mount, { once: true });
  else queueMicrotask(() => { if (!lifetime?.signal.aborted) mount(); });
  watch(document, 'starport-world-coverage', sync);
  const detach = globalThis.StarportPluginSlots?.onChange(manifest => {
    const active = manifest.plugins.some(plugin => plugin.id === 'latex');
    if (active === enabled) return;
    enabled = active;
    if (!active) for (const entry of quotes.values()) entry.live = null;
    sync();
    renderComposerAction();
  });
  function dispose() {
    enabled = false;
    lifetime?.abort();
    detach?.();
    channel?.close();
    if ($('#latex-resizer')?.classList.contains('dragging')) {
      $('#latex-resizer').classList.remove('dragging');
      document.body.classList.remove('resizing-panels', 'latex-resizing');
    }
    sync();
    if ($('#latex-frame')) $('#latex-frame').src = 'about:blank';
  }
  return { sync, toggle, withQuote, quoteParts, has, sent, quoteText, canOpenReference, openReference, dispose };
})();
