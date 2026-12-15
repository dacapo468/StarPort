'use strict';
globalThis.StarportDrafts = (() => {
  const prefix = 'starport-draft-meta:';
  const localPrefix = 'starport-draft-pending:';
  const recoveryPrefix = 'starport-draft-recovery:';
  const clockKey = 'starport-draft-clock';
  const languageKey = 'starport-mobile-language-override';
  const storageWarning = '草稿暂存在此窗口，本地存储空间不足';
  const uuid = () => globalThis.crypto?.randomUUID?.() ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  const clientId = uuid();
  const wallTime = () => performance.timeOrigin + performance.now();
  const read = key => {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
  };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const keys = () => Object.keys(localStorage);
  const validId = id => /^[\w-]{1,100}$/.test(id || '') && id !== 'new';
  const mobile = () => globalThis.StarportMobileOffline;
  const visible = id => validId(id) && (state.chat?.id === id
    ? state.chat.project_bound && !state.chat.options?.desk
    : state.chats.some(chat => chat.id === id && chat.project_bound && !chat.options?.desk));
  const rows = new Map(), inFlight = new Map(), timers = new Map();
  const recoveryRows = new Map();
  let clock = read(clockKey), calibrating, handedOff = false, warned = false;
  let ordinal = 0, lastTimestamp = 0, lastStamp = 0, recoveryTimer;

  function storage(action) {
    try { action(); return true; }
    catch {
      if (!warned) {
        warned = true;
        if (typeof toast === 'function') toast(storageWarning);
      }
      return false;
    }
  }

  function calibrated(row) {
    return { ...row, editedAt: row.editedAt ?? Math.max(0, Math.floor(row.localTime + (clock?.offset ?? 0))) };
  }

  function localKey(id, owner) { return localPrefix + id + ':' + owner; }

  function load(id) {
    if (rows.has(id)) return rows.get(id);
    const shared = read(prefix + id);
    const oldText = localStorage.getItem(draftKey(id)) || '';
    const candidates = keys().filter(key => key.startsWith(localPrefix + id + ':')).map(read)
      .filter(row => row && (row.pending || row.sent) && typeof row.text === 'string')
      .sort((a, b) => b.localTime - a.localTime || b.ordinal - a.ordinal);
    const held = candidates[0];
    const baseline = shared && { ...shared, text: shared.text ?? oldText };
    const row = held ?? baseline ?? { text: oldText, baseRevision: 0, legacy: Boolean(oldText) };
    rows.set(id, row);
    return row;
  }

  function text(id = state.chat?.id) {
    if (!id) id = 'new';
    return visible(id) || id === 'new' ? load(id).text : localStorage.getItem(draftKey(id)) || '';
  }

  function forgetPending(id, row) {
    if (!row?.clientId || !row.opId) return;
    const key = localKey(id, row.clientId);
    if (read(key)?.opId === row.opId) storage(() => localStorage.removeItem(key));
  }

  function saveLocal(id, row) {
    rows.set(id, row);
    // One record owns both the operation and the text. Keep the old plain-text key for older readers.
    const saved = storage(() => write(localKey(id, row.clientId), row));
    storage(() => localStorage.setItem(draftKey(id), row.text));
    return saved;
  }

  function saveShared(id, row) {
    const old = read(prefix + id);
    if (old && old.baseRevision > row.baseRevision) return true;
    const saved = storage(() => write(prefix + id, row));
    storage(() => localStorage.setItem(draftKey(id), row.text));
    return saved;
  }

  function configureClock() {
    if (calibrating) return calibrating;
    const start = wallTime();
    calibrating = api('/workbench/draft-meta').then(data => {
      clock = { offset: Math.round(data.serverTime - (start + wallTime()) / 2) };
      storage(() => write(clockKey, clock));
      return data;
    }).finally(() => { calibrating = null; });
    return calibrating;
  }

  function recoveryFor(id) {
    if (!recoveryRows.has(id)) recoveryRows.set(id, read(recoveryPrefix + id) || []);
    return recoveryRows.get(id);
  }

  function hideRecovery() {
    clearTimeout(recoveryTimer);
    const banner = document.getElementById('draft-recovery');
    if (banner) banner.hidden = true;
  }

  function storeRecovery(id, records) {
    let budget = 480000;
    const encoder = new TextEncoder();
    const kept = records.slice(0, 4).filter(row => (budget -= encoder.encode(row.text).length) >= 0);
    recoveryRows.set(id, kept);
    const otherIds = new Set([...recoveryRows.keys(), ...keys().filter(key => key.startsWith(recoveryPrefix))
      .map(key => key.slice(recoveryPrefix.length))]);
    const others = [...otherIds].filter(other => other !== id).map(other => {
      const history = recoveryFor(other);
      return { id: other, count: history.length, bytes: encoder.encode(JSON.stringify(history)).length,
        savedAt: history[0]?.savedAt ?? 0 };
    }).sort((a,b) => a.savedAt - b.savedAt);
    let bytes = encoder.encode(JSON.stringify(kept)).length + others.reduce((sum, row) => sum + row.bytes, 0);
    let count = kept.length + others.reduce((sum, row) => sum + row.count, 0);
    for (const other of others) {
      if (bytes <= 960000 && count <= 24) break;
      recoveryRows.delete(other.id);
      storage(() => localStorage.removeItem(recoveryPrefix + other.id));
      bytes -= other.bytes;
      count -= other.count;
    }
    storage(() => write(recoveryPrefix + id, kept));
  }

  function showRecovery(id) {
    if (state.chat?.id !== id) return;
    hideRecovery();
    const banner = document.getElementById('draft-recovery');
    const records = recoveryFor(id);
    if (!banner || !records.length) return;
    banner.hidden = false;
    banner.querySelector('span').textContent = t('另一份草稿已保留');
    const button = banner.querySelector('button');
    button.textContent = t('恢复');
    button.onclick = () => {
      if (state.chat?.id !== id || globalThis.StarportComposer?.isComposing?.()) return;
      const [restored, ...previous] = recoveryFor(id);
      if (!restored) return;
      const row = load(id);
      if (row.pending && row.text && row.text !== restored.text)
        previous.push({ opId: row.opId, text: row.text, savedAt: Math.floor(wallTime()) });
      storeRecovery(id, previous);
      edit(id, restored.text);
      display(id);
      hideRecovery();
    };
    const dismiss = document.getElementById('draft-recovery-dismiss');
    if (dismiss) dismiss.onclick = hideRecovery;
    recoveryTimer = setTimeout(hideRecovery, 6500);
  }

  function recover(id, value, opId = uuid()) {
    if (!value) return;
    const records = recoveryFor(id);
    if (records.some(row => row.opId === opId || row.text === value)) return;
    storeRecovery(id, [{ text: value, opId, savedAt: Math.floor(wallTime()) }, ...records]);
    showRecovery(id);
  }

  function display(id) {
    if (state.chat?.id !== id) return;
    if ($('#prompt').value !== load(id).text) globalThis.StarportMentionPicker?.forget(draftKey(id));
    restoreDraft();
    renderComposerAction();
  }

  function unschedule(id) {
    const timer = timers.get(id);
    if (!timer) return;
    clearTimeout(timer.idle);
    clearTimeout(timer.maximum);
    timers.delete(id);
  }

  function schedule(id) {
    const run = () => {
      unschedule(id);
      flush(id).catch(error => {
        if (!load(id).pending || !visible(id) || handedOff || mobile() && !mobile().online ||
            !(error.network || error.name === 'TypeError' || error.status >= 500) || timers.has(id)) return;
        const retry = setTimeout(() => { timers.delete(id); schedule(id); }, 4000);
        timers.set(id, { idle: retry });
      });
    };
    const timer = timers.get(id) || {};
    const large = load(id).text.length >= 12000;
    if (!timer.maximum || large && !timer.large) {
      clearTimeout(timer.maximum);
      timer.maximum = setTimeout(run, large ? 850 : 5000);
    }
    timer.large ||= large;
    clearTimeout(timer.idle);
    timer.idle = setTimeout(run, large ? 220 : 1000);
    timers.set(id, timer);
  }

  function edit(id, value, migration = false, adopt = false) {
    id ||= 'new';
    if (handedOff || mobile()?.revoked) return;
    if (!visible(id) && id !== 'new') {
      storage(() => localStorage.setItem(draftKey(id), value));
      return;
    }
    const previous = load(id);
    if (value === previous.text && previous.opId && !migration && !adopt) return;
    const localTime = Math.max(Math.floor(wallTime()), lastTimestamp + 1);
    lastTimestamp = localTime;
    const appending = previous.clientId === clientId && previous.appendId && !previous.sent &&
      !previous.removed && value.startsWith(previous.text);
    const row = { text: value, clientId, opId: uuid(), ordinal: ++ordinal,
      appendId: appending ? previous.appendId : uuid(), baseRevision: previous.baseRevision,
      localTime, ...(clock ? { editedAt: Math.max(0, localTime + clock.offset) } : {}),
      pending: true, ...(migration ? { migration: true } : {}) };
    const saved = saveLocal(id, row);
    if (saved && previous.clientId !== clientId) forgetPending(id, previous);
    if (visible(id)) schedule(id);
  }

  function move(id, value) {
    const previous = load('new');
    if (previous.text !== value || !previous.opId) edit('new', value);
    const draft = load('new');
    if (!draft.opId) return;
    saveLocal(id, { ...draft, baseRevision: 0 });
    forgetPending('new', draft);
    rows.delete('new');
    schedule(id);
  }

  function apply(id, remote, ack = null) {
    if (mobile()?.revoked || handedOff || !visible(id)) return;
    const row = load(id);
    if (row.pending && row.opId !== ack?.opId) return;
    if (remote.revision < row.baseRevision || row.borrowed && remote.revision === row.baseRevision) return;
    if (row.sent && (remote.opId === row.opId || remote.revision <= row.baseRevision)) return;
    if (state.chat?.id === id &&
        globalThis.StarportComposer?.afterComposition?.(draftKey(id), () => apply(id, remote, ack))) return;
    const displaced = !row.pending && !row.borrowed && row.clientId === clientId &&
      remote.conflictRevision === row.baseRevision;
    if ((ack?.status === 'superseded' && row.pending || displaced) && row.text !== remote.text)
      recover(id, row.text, row.opId);
    const next = { ...remote, baseRevision: remote.revision };
    rows.set(id, next);
    if (saveShared(id, next)) forgetPending(id, row);
    display(id);
  }

  async function flush(id, keepalive = false) {
    if (handedOff || mobile()?.revoked || !visible(id) || inFlight.has(id) && !keepalive) return;
    let row = load(id);
    if (!row.pending) return;
    if (mobile() && navigator.onLine === false) return;
    if (!clock && !keepalive) {
      await configureClock();
      if (inFlight.has(id) || handedOff || mobile()?.revoked) return;
      row = load(id);
      if (!row.pending) return;
    }
    if (!clock && row.editedAt == null) return;
    const payload = calibrated(row);
    const path = '/workbench/drafts/' + encodeURIComponent(id);
    if (keepalive) {
      const body = JSON.stringify(payload);
      if (new TextEncoder().encode(body).length <= 60000) {
        fetch('/api' + path, { method: 'PUT', keepalive: true,
          headers: { 'X-Hub-Token': token, 'Content-Type': 'application/json' }, body }).catch(() => {});
        return;
      }
      // Large drafts are journaled locally even if this last normal request is interrupted.
      if (inFlight.has(id)) return;
    }
    inFlight.set(id, row.opId);
    try {
      const response = await api(path, 'PUT', payload);
      const latest = load(id);
      if (latest.sent) return;
      if (latest.opId !== row.opId) {
        if (latest.pending) schedule(id);
        return;
      }
      apply(id, response.draft, { ...row, status: response.status });
      if (!load(id).pending) pull(id).catch(() => {});
    } finally {
      if (inFlight.get(id) === row.opId) inFlight.delete(id);
    }
  }

  async function pull(id, revision = 0) {
    if (!visible(id) || handedOff || mobile()?.revoked) return;
    const before = load(id);
    if (before.pending) return flush(id);
    if (revision && before.baseRevision >= revision) return;
    const { draft, legacy } = await api('/workbench/drafts/' + encodeURIComponent(id));
    if (load(id) !== before || handedOff || mobile()?.revoked) return;
    if (!draft.revision && before.legacy && (before.text || legacy) && !mobile()) {
      edit(id, before.text || legacy, true);
      return flush(id);
    }
    if (!draft.revision && !before.opId && legacy && !mobile()) {
      edit(id, legacy, true);
      return flush(id);
    }
    apply(id, draft);
  }

  function capture(id, value) {
    id ||= 'new';
    if ((!visible(id) && id !== 'new') || !value || handedOff || mobile()?.revoked) return;
    const current = load(id);
    if (current.text === value && current.revision && !current.pending && !current.sent && current.clientId !== clientId) {
      // Give local appends their own lineage without resaving the mirrored text as a new edit.
      rows.set(id, { text: value, baseRevision: current.baseRevision, editedAt: current.editedAt,
        clientId, opId: uuid(), ordinal: ++ordinal, appendId: uuid(), borrowed: true });
    } else if (current.text !== value || !current.opId || current.sent || current.clientId !== clientId) {
      edit(id, value, false, true);
    }
    const row = load(id);
    if (!row.opId) return;
    return { baseRevision: row.baseRevision, clientId: row.clientId, opId: row.opId,
      editedAt: calibrated(row).editedAt || 0, ...(row.ordinal && row.appendId ? {
        ordinal: row.ordinal, appendId: row.appendId, length: value.length + (row.removed || 0)
      } : {}), source: clientId };
  }

  function canClear(id, receipt) {
    const row = load(id);
    return row.opId === receipt.opId || (receipt.clientId === clientId && row.clientId === clientId &&
      receipt.appendId && row.appendId === receipt.appendId && row.ordinal > receipt.ordinal && !row.removed);
  }

  function sent(id, receipt, rest, changed) {
    if (!receipt || !changed) return;
    const row = load(id);
    unschedule(id);
    if (rest) {
      // Removing sent text changes the operation, but the unsent suffix keeps its edit time.
      saveLocal(id, {
        text: rest, clientId, opId: uuid(), ordinal: ++ordinal, appendId: uuid(),
        baseRevision: row.baseRevision, editedAt: row.editedAt,
        localTime: row.localTime ?? row.editedAt - (clock?.offset ?? 0), pending: true, sendSuffix: true
      });
      schedule(id);
    } else {
      saveLocal(id, { ...row, text: '', sent: true, pending: false,
        localTime: row.localTime ?? Math.floor(wallTime()) });
    }
  }

  function forget(id) {
    unschedule(id);
    rows.delete(id);
    recoveryRows.delete(id);
    for (const key of keys()) if (key === prefix + id || key === recoveryPrefix + id ||
        key.startsWith(localPrefix + id + ':')) storage(() => localStorage.removeItem(key));
  }

  function clear() {
    handedOff = true;
    for (const id of timers.keys()) unschedule(id);
    rows.clear();
    recoveryRows.clear();
    globalThis.StarportComposer?.cancelComposition?.();
    const prompt = $('#prompt');
    if (prompt) { prompt.value = ''; prompt.blur?.(); }
    hideRecovery();
    for (const key of keys()) if (transferKey(key) || key.startsWith('starport-attachments-hub-draft-'))
      storage(() => localStorage.removeItem(key));
  }

  function transferKey(key) {
    return key.startsWith('hub-draft-') || key.startsWith(prefix) || key.startsWith(localPrefix) ||
      key.startsWith(recoveryPrefix) || key === clockKey || key === languageKey;
  }

  function exportState() {
    handedOff = true;
    const stored = Object.fromEntries(keys().filter(transferKey).map(key => [key, localStorage.getItem(key)]));
    for (const [id, row] of rows) if (row.pending || row.sent) {
      stored[localKey(id, row.clientId)] = JSON.stringify(row);
      stored[draftKey(id)] = row.text;
    }
    return stored;
  }

  function importState(entries) {
    for (const [key, content] of Object.entries(entries || {})) {
      if (!transferKey(key) || typeof content !== 'string') continue;
      if (key.startsWith(recoveryPrefix)) {
        const id = key.slice(recoveryPrefix.length);
        const combined = [...JSON.parse(content), ...recoveryFor(id)];
        storeRecovery(id, combined.filter((entry, index) => combined.findIndex(row => row.text === entry.text) === index));
      } else if (key.startsWith(localPrefix)) {
        const id = key.slice(localPrefix.length, key.lastIndexOf(':'));
        const old = load(id), incoming = JSON.parse(content);
        if (old.pending && old.opId !== incoming.opId && old.text !== incoming.text) recover(id, old.text, old.opId);
        saveLocal(id, incoming);
        if (old.clientId !== incoming.clientId) forgetPending(id, old);
      } else storage(() => localStorage.setItem(key, content));
    }
    clock = read(clockKey);
    const language = localStorage.getItem(languageKey);
    if (language) applyLanguage(language);
    const id = state.chat?.id;
    if (id && !load(id).pending) rows.delete(id);
    if (id) display(id);
  }

  function flushAll(keepalive = false) {
    for (const key of keys()) if (key.startsWith(localPrefix)) {
      const id = key.slice(localPrefix.length, key.lastIndexOf(':'));
      if (validId(id)) load(id);
    }
    for (const [id, row] of rows) if (row.pending && validId(id)) flush(id, keepalive).catch(() => {});
  }

  window.addEventListener('storage', event => {
    if (!event.key?.startsWith(prefix) || !event.newValue) return;
    const id = event.key.slice(prefix.length);
    if (!visible(id)) return;
    const row = JSON.parse(event.newValue);
    if (typeof row.text === 'string') apply(id, { ...row, revision: row.baseRevision });
  });
  window.addEventListener('pagehide', () => flushAll(true));
  window.addEventListener('blur', () => flushAll());
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(true); });

  function stamp() {
    lastStamp = Math.max(lastStamp + 1, Math.floor(wallTime() * 1000));
    return lastStamp;
  }

  return {
    clientId, text, edit, move, pull, capture, sent, canClear, recover, forget, clear, exportState, importState,
    flushAll, configureClock, hideRecovery,
    opened(id) {
      showRecovery(id);
      pull(id).catch(() => {});
    },
    selection(id) {
      if (!mobile() && visible(id) && !document.hidden && document.hasFocus())
        api('/workbench/draft-meta', 'PUT', { lastChatId: id, stamp: stamp() }).catch(() => {});
    },
    language(language, initialize = false) {
      if (mobile()) storage(() => localStorage.setItem(languageKey, language));
      else api('/workbench/draft-meta', 'PUT', { language, initialize, stamp: stamp() }).catch(() => {});
    },
    followLanguage(language) {
      if (language && !localStorage.getItem(languageKey)) applyLanguage(language);
    }
  };
})();
