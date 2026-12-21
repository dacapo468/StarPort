'use strict';

(() => {
  if (document.querySelector('meta[name="starport-mobile-channel"]')?.content !== '1') return;
  const computerId = document.querySelector('meta[name="starport-computer-id"]')?.content;
  if (!/^[\w-]{1,64}$/.test(computerId || '')) return;
  const name = 'starport-mobile-' + computerId;
  const stores = ['state', 'chats', 'outbox'];
  const MAX_IMAGES = 40;
  const MAX_IMAGE_REFS = 16;
  const imageQuotaExceeded = Symbol('image quota exceeded');
  let lastImageSeenAt = 0;
  let revoked = false;
  let online = false;
  let connectionDetails = { state: 'offline', reason: 'starting' };
  let manualRetry = false, lastFeedback;
  const reasons = {
    heartbeat: '连接心跳超时',
    network: '手机网络已断开',
    unreachable: '无法连接电脑',
    timeout: '连接超时',
    'sync-timeout': '已连接电脑，同步对话超时',
    sync: '已连接电脑，同步对话失败',
    server: '电脑端服务出错',
    revoked: '连接已撤销，请重新配对'
  };
  let bannerTimer;
  let flushPromise, deliveryTimer, waitingId;
  const deliveryAttempts = new Map();
  // This order only applies to requests started on the current page.
  const submissionOrders = new Map();
  let handingOff = false;
  let activeId;
  let settings;
  const db = new Promise(resolve => {
    try {
      const request = indexedDB.open(name, 2);
      request.onupgradeneeded = event => {
        if (event.oldVersion < 1) {
          for (const store of stores) request.result.createObjectStore(store);
          request.transaction.objectStore('chats').createIndex('seenAt', 'seenAt');
        }
        if (event.oldVersion < 2) {
          const images = request.result.createObjectStore('images', { keyPath: 'path' });
          images.createIndex('seenAt', 'seenAt');
          images.createIndex('refs', 'refs', { multiEntry: true });
        }
      };
      request.onerror = request.onblocked = () => resolve(null);
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        if (revoked) request.result.close();
        resolve(revoked ? null : request.result);
      };
    } catch { resolve(null); }
  });

  async function transaction(store, mode, work, { reportQuota = false } = {}) {
    const connection = await db;
    if (!connection || revoked) return undefined;
    return new Promise(resolve => {
      const fail = error => resolve(reportQuota && !revoked && error?.name === 'QuotaExceededError' ? imageQuotaExceeded : undefined);
      try {
        const tx = connection.transaction(store, mode);
        let result;
        tx.onabort = () => fail(tx.error);
        tx.oncomplete = () => resolve(revoked ? undefined : result);
        work(tx.objectStore(store), value => { result = value; });
      } catch (error) { fail(error); }
    });
  }
  const read = (store, key) => transaction(store, 'readonly', (table, result) => {
    const request = key === undefined ? table.getAll() : table.get(key);
    request.onsuccess = () => result(request.result);
  });
  const write = (store, key, value) => transaction(store, 'readwrite', (table, result) => {
    table.put(value, key);
    result(true);
  });
  const remove = (store, key) => transaction(store, 'readwrite', (table, result) => {
    table.delete(key);
    result(true);
  });
  const imageRefKey = (chatId, reference) => (chatId || '') + '\0' + String(reference || '').trim();
  function touchImage(table, row, done) {
    const latest = table.index('seenAt').openKeyCursor(null, 'prev');
    latest.onsuccess = () => {
      // The index also accounts for writes from other tabs and before a reload.
      lastImageSeenAt = Math.max(Date.now(), lastImageSeenAt + 1, (latest.result?.key ?? 0) + 1);
      const updated = { ...row, seenAt: lastImageSeenAt };
      table.put(updated);
      done(updated);
    };
  }
  async function findImage(key, byPath) {
    if (!key) return null;
    let cached;
    const result = await transaction('images', 'readwrite', (table, done) => {
      const request = (byPath ? table : table.index('refs')).get(key);
      request.onsuccess = () => {
        if (!request.result) return;
        const { refs, ...image } = request.result;
        cached = image;
        touchImage(table, request.result, ({ seenAt }) => done({ ...image, seenAt }));
      };
    }, { reportQuota: true });
    // A full quota can reject the LRU update even when the existing bytes are readable.
    return revoked ? null : (result === imageQuotaExceeded ? cached : result) ?? null;
  }
  function writeImage({ path, name, mime, size, etag, blob, refKey }) {
    return transaction('images', 'readwrite', (table, done) => {
      const existing = table.get(path);
      const previous = refKey && table.index('refs').get(refKey);
      const save = () => {
        const old = previous?.result;
        if (old && old.path !== path) table.put({ ...old, refs: old.refs.filter(ref => ref !== refKey) });
        const refs = (existing.result?.refs || []).filter(ref => ref !== refKey);
        if (refKey) refs.push(refKey);
        touchImage(table, { path, name, mime, size, etag, blob, refs: refs.slice(-MAX_IMAGE_REFS) }, () => {
          const request = table.index('seenAt').openKeyCursor(null, 'prev');
          let remaining = MAX_IMAGES;
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) { done(true); return; }
            if (remaining-- <= 0) table.delete(cursor.primaryKey);
            cursor.continue();
          };
        });
      };
      (previous || existing).onsuccess = save;
    }, { reportQuota: true });
  }
  function pruneImagesForQuota() {
    return transaction('images', 'readwrite', (table, done) => {
      const count = table.count();
      count.onsuccess = () => {
        if (!count.result) { done(true); return; }
        let remaining = Math.max(1, Math.floor(count.result / 2));
        const request = table.index('seenAt').openKeyCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          table.delete(cursor.primaryKey);
          if (--remaining > 0) cursor.continue();
          else done(true);
        };
      };
    });
  }
  async function saveImage(record) {
    if (revoked || !record.path || !record.blob) return false;
    const saved = await writeImage(record);
    // Wait for the failed transaction to roll back before freeing space and retrying once.
    if (saved !== imageQuotaExceeded) return saved === true;
    return Boolean(await pruneImagesForQuota()) && (await writeImage(record)) === true;
  }
  function setFailed(clientId, failed) {
    return transaction('outbox', 'readwrite', (table, done) => {
      const request = table.get(clientId);
      request.onsuccess = () => {
        const row = request.result;
        if (!row) return;
        table.put({ ...row, failed }, clientId);
        done(true);
      };
    });
  }
  function saveState(state) {
    const snapshot = { savedAt: Date.now(), active: [], asking: [], awaitingApproval: [] };
    for (const key of ['chats', 'projects', 'providers', 'providerPermissions', 'defaultWorkspace']) {
      snapshot[key] = state[key];
    }
    render();
    return write('state', 'workbench-snapshot', snapshot);
  }
  function saveChat(data) {
    if (!data.chat?.id) return;
    const page = data.page || data.messagePage;
    const entry = {
      chat: data.chat, messages: data.messages, queue: data.queue,
      queueVersion: data.queueVersion, queuePaused: data.queuePaused, queuePauseReason: data.queuePauseReason,
      context: data.context, seenAt: Date.now(),
      ...(page ? { page: {
        hasOlder: page.hasOlder, olderCount: page.olderCount, totalCount: page.totalCount, oldestId: page.oldestId
      } } : {})
    };
    return transaction('chats', 'readwrite', (table, result) => {
      table.put(entry, data.chat.id);
      const request = table.index('seenAt').openKeyCursor(null, 'prev');
      let remaining = 20;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { result(true); return; }
        if (remaining-- <= 0) table.delete(cursor.primaryKey);
        cursor.continue();
      };
    });
  }
  async function readChat(id) {
    const row = await transaction('chats', 'readwrite', (table, done) => {
      const request = table.get(id);
      request.onsuccess = () => {
        if (request.result) table.put({ ...request.result, seenAt: Date.now() }, id);
        done(request.result);
      };
    });
    return row ? { ...row, run: null } : null;
  }
  const rows = async () => (await read('outbox') || []).sort((a, b) => a.order - b.order || a.clientId.localeCompare(b.clientId));
  let renderSequence = 0;
  async function render() {
    if (!settings || revoked) return;
    const sequence = ++renderSequence;
    const pending = await rows();
    if (revoked || sequence !== renderSequence) return;
    const { t, chatId, hasChat } = settings;
    const currentId = chatId();
    const list = document.getElementById('mobile-outbox');
    renderConnection(pending.length);
    const orphan = row => row.failed && !hasChat(row.chatId);
    list.replaceChildren(...pending.filter(row => row.chatId === currentId || orphan(row)).map(row => {
      const item = document.createElement('div');
      const content = document.createElement('span');
      const cancel = document.createElement('button');
      const status = orphan(row) ? '该对话已不存在' : row.failed ? '发送未完成，消息已保留' : '待网络恢复后发送';
      content.textContent = t(status) + ' · ' + row.text;
      cancel.type = 'button';
      cancel.textContent = t('取消');
      cancel.disabled = row.clientId === activeId;
      cancel.onclick = async () => {
        if (row.clientId === activeId) return;
        if (!await remove('outbox', row.clientId)) return;
        submissionOrders.delete(row.clientId);
        resetDelivery(row.clientId);
        if (row.original) globalThis.StarportDrafts?.recover(row.chatId, row.original, row.draftReceipt?.opId);
        render();
        flush();
      };
      item.append(content);
      if (row.failed && !orphan(row)) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = t('重试');
        retry.onclick = async () => {
          if (!await setFailed(row.clientId, false)) return;
          resetDelivery(row.clientId);
          render();
          flush();
        };
        item.append(retry);
      }
      item.append(cancel);
      return item;
    }));
    list.hidden = !list.childElementCount;
  }
  function renderConnection(count = 0) {
    if (!settings) return;
    const banner = document.getElementById('mobile-sync-banner');
    const { t } = settings;
    const button = banner.querySelector('button');
    const reason = reasons[connectionDetails.reason] || '连接中断，正在重连';
    banner.querySelector('span').textContent = t(manualRetry ? '正在重连…' : reason) +
      (count ? ' · ' + t('{count} 条待发', { count }) : '');
    button.textContent = t(manualRetry ? '正在重连…' : '重连');
    button.disabled = manualRetry;
    button.setAttribute('aria-busy', String(manualRetry));
  }

  function connection(value, details = connectionDetails) {
    if (revoked) return;
    connectionDetails = details;
    const changed = online !== value;
    online = value;
    const banner = document.getElementById('mobile-sync-banner');
    if (value) {
      if (changed) stopDeliveryTimer();
      clearTimeout(bannerTimer);
      bannerTimer = undefined;
      banner.hidden = true;
    } else if (banner.hidden && (changed || !bannerTimer)) bannerTimer = setTimeout(() => {
      bannerTimer = undefined;
      if (!online && !revoked) banner.hidden = false;
    }, 1500);
    renderConnection();
    render();
  }
  // A stable queue clientId makes retries safe even if the server committed before the TCP reset.
  async function submit(chatId, text, target, draftReceipt, original) {
    if (revoked) return false;
    if (text.length > 100000) throw new Error(settings.t('请输入 1–100000 字符的消息'));
    const row = {
      chatId, text, ...(target ? { target } : {}),
      ...(draftReceipt ? { draftReceipt, original } : {}), order: Date.now(),
      clientId: 'mobile-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    };
    const submission = globalThis.StarportWorkRequests?.started?.();
    if (submission !== undefined) submissionOrders.set(row.clientId, submission);
    if (!await write('outbox', row.clientId, row)) {
      submissionOrders.delete(row.clientId);
      return false;
    }
    render();
    flush();
    return true;
  }
  function stopDeliveryTimer() {
    clearTimeout(deliveryTimer);
    deliveryTimer = waitingId = undefined;
  }

  function resetDelivery(clientId) {
    deliveryAttempts.delete(clientId);
    if (waitingId === clientId) stopDeliveryTimer();
  }

  function retryDelivery(clientId) {
    const attempt = deliveryAttempts.get(clientId) || 0;
    if (attempt >= 5) { resetDelivery(clientId); return false; }
    deliveryAttempts.set(clientId, attempt + 1);
    waitingId = clientId;
    deliveryTimer = setTimeout(() => { stopDeliveryTimer(); flush(); }, Math.min(1000 * 2 ** attempt, 15000));
    return true;
  }

  function flush() {
    if (!settings || !online || revoked || handingOff || navigator.onLine === false || flushPromise || deliveryTimer) return flushPromise;
    const send = async () => {
      while (online && !revoked && !handingOff) {
        const row = (await rows()).find(item => !item.failed);
        if (!row || revoked || !online || handingOff) return;
        activeId = row.clientId;
        render();
        try {
          const payload = { text: row.text, clientId: row.clientId,
            ...(row.draftReceipt ? { draftReceipt: row.draftReceipt } : {}) };
          const target = row.target;
          if (target?.provider) {
            payload.provider = target.provider;
            if (Object.hasOwn(target, 'companion')) payload.companion = target.companion?.id
              ? { id: target.companion.id, gearId: target.companion.gearId } : null;
            payload.options = { model: target.options?.model || '', effort: target.options?.effort || '',
              ...(target.provider === 'deepseek' ? { provider: target.options?.provider || '' } : {}) };
          }
          const data = await settings.api('/chats/' + row.chatId + '/queue', 'POST', payload);
          settings.confirmed?.(row.chatId, submissionOrders.get(row.clientId));
          submissionOrders.delete(row.clientId);
          resetDelivery(row.clientId);
          if (!await remove('outbox', row.clientId)) return;
          settings.delivered(row.chatId, data);
          globalThis.StarportDrafts?.pull(row.chatId).catch(() => {});
        } catch (error) {
          if (revoked || handingOff) return;
          if ((error.network || error.status >= 500) && retryDelivery(row.clientId)) return;
          if (!await setFailed(row.clientId, true)) return;
        } finally {
          activeId = undefined;
          render();
        }
      }
    };
    const locks = navigator.locks;
    flushPromise = (locks ? locks.request(name + '-outbox', send) : send())
      .catch(() => {}).finally(() => { flushPromise = null; });
    return flushPromise;
  }
  function exportOutbox() {
    handingOff = true;
    stopDeliveryTimer();
    return rows();
  }
  async function importOutbox(row) {
    if (!row || !/^[\w-]{1,100}$/.test(row.chatId) || !/^mobile-[a-f0-9]{32}$/.test(row.clientId) ||
        !Number.isSafeInteger(row.order) || typeof row.text !== 'string' || !row.text.trim() || row.text.length > 100000) return;
    if (await write('outbox', row.clientId, row)) {
      render();
      flush();
    }
  }
  function clear() {
    if (revoked) return clearPromise;
    revoked = true;
    stopDeliveryTimer();
    deliveryAttempts.clear();
    submissionOrders.clear();
    globalThis.StarportDrafts?.clear();
    localStorage.removeItem('starport-language');
    clearTimeout(bannerTimer);
    document.getElementById('mobile-sync-banner').hidden = false;
    online = false;
    connectionDetails = { state: 'revoked', reason: 'revoked' };
    renderConnection();
    const list = document.getElementById('mobile-outbox');
    list.replaceChildren();
    list.hidden = true;
    clearPromise = db.then(connection => {
      connection?.close();
      return new Promise(resolve => {
        try {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = request.onerror = request.onblocked = resolve;
        } catch { resolve(); }
      });
    });
    return clearPromise;
  }
  let clearPromise;
  globalThis.StarportMobileOffline = {
    configure(options) {
      settings = options;
      document.getElementById('mobile-sync-banner').querySelector('button').onclick = async () => {
        if (manualRetry) return;
        manualRetry = true;
        options.dismissFeedback?.(lastFeedback);
        renderConnection();
        if (/Android/i.test(navigator.userAgent)) navigator.vibrate?.(18);
        try {
          const result = await options.retry();
          lastFeedback = result?.ok ? '已重新连接' : (reasons[result?.reason] || '无法连接电脑');
          options.feedback?.(lastFeedback);
        } finally {
          manualRetry = false;
          renderConnection();
          render();
        }
      };
      connection(online);
    },
    get online() { return online; },
    get revoked() { return revoked; },
    readState: () => read('state', 'workbench-snapshot'),
    saveState, readChat, saveChat, submit, flush, clear, connection, render, exportOutbox, importOutbox,
    imageRefKey, readImage: key => findImage(key, false), readImageByPath: path => findImage(path, true), saveImage,
    imageCount: async () => await transaction('images', 'readonly', (table, done) => {
      const request = table.count();
      request.onsuccess = () => done(request.result);
    }) ?? 0
  };
})();
