// Keep a submission until its outcome is known, including across manual retries.
globalThis.StarportWorkRequests ??= (() => {
  const pending = new Map();
  const intents = new Map();
  let sequence = 0;
  const started = () => ++sequence;

  function signature(path, body) {
    const { draftReceipt, ...request } = body;
    return path + '\n' + JSON.stringify({ ...request, attachments: body.attachments ?? [] }, (_, value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
  }

  function logicalThemeRequest(path, { viewport, clientId, runId, ...request }) {
    return signature(path, request);
  }
  // The same logical theme retry keeps the original viewport and queue client ID.
  function lookup(path, body) {
    const exact = pending.get(signature(path, body));
    if (exact || !body.viewport) return exact;
    const key = logicalThemeRequest(path, body);
    return [...pending.values()].find(entry => entry.path === path && entry.viewportKey === key);
  }
  const explicitError = error => Number.isInteger(error?.status) && error.status >= 400 && error.status < 600;
  const retryable = error => !explicitError(error) && (error?.network ||
    ['TypeError', 'AbortError', 'TimeoutError', 'SyntaxError'].includes(error?.name));

  async function submit(api, path, payload) {
    try {
      return await api(path, 'POST', payload);
    } catch (error) {
      if (!retryable(error)) throw error;
      return api(path, 'POST', payload);
    }
  }


  function forget(entry) {
    if (pending.get(entry.key) === entry) pending.delete(entry.key);
    if (intents.get(entry.intent) === entry) intents.delete(entry.intent);
  }

  function accepted(chatId, order) {
    if (!chatId || !Number.isSafeInteger(order)) return;
    // A different accepted message ends the earlier retry window for this chat.
    for (const entry of pending.values()) {
      if (entry.chatId === chatId && entry.order < order) forget(entry);
    }
  }

  function retireQueued(chatId, clientId) {
    if (!chatId || !clientId) return;
    for (const entry of pending.values()) {
      if (entry.chatId === chatId && entry.path.endsWith('/queue') && (entry.payload.clientId || entry.payload.requestId) === clientId) {
        entry.retired = true;
        forget(entry);
        return;
      }
    }
  }

  function retireRevisedQueueMessage(message) {
    const receipt = message?.details?.queuedMessage;
    if (receipt?.revised) retireQueued(message.chat_id, receipt.clientId);
  }

  function attempt(entry) {
    return entry.inFlight ??= submit(entry.api, entry.path, entry.payload).then(
      result => {
        if (entry.retired) return result;
        forget(entry);
        accepted(entry.chatId, entry.order);
        entry.onAccepted?.(result);
        return result;
      },
      error => {
        if (entry.retired) return;
        if (explicitError(error)) forget(entry);
        else entry.inFlight = null;
        throw error;
      },
    );
  }

  function retry(intent) {
    const entry = intent && intents.get(intent);
    return entry ? attempt(entry) : null;
  }

  function post(api, path, body, { intent, onAccepted, chatId = /^\/chats\/([\w-]+)\//.exec(path)?.[1] } = {}) {
    const key = signature(path, body);
    let entry = (intent && intents.get(intent)) || lookup(path, body);
    if (!entry) {
      const requestId = globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
      entry = { api, path, key, intent, onAccepted, chatId, order: started(), payload: { ...body, requestId } };
      if (body.viewport) entry.viewportKey = logicalThemeRequest(path, body);
      pending.set(key, entry);
      if (intent) intents.set(intent, entry);
    }
    return attempt(entry);
  }

  return { post, retry, started, accepted, retireQueued, retireRevisedQueueMessage, has: (path, body) => !!lookup(path, body) };
})();
