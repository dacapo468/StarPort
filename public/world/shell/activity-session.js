import { requestLifetime } from './request-lifetime.js';

export function createActivitySession({ api, identity, beginFields, official, companionId, roomId, signal, retrySettlement = false }) {
  const pendingEdges = [];
  let beginRequest;
  let queue = Promise.resolve();
  let edgeSeq = 0;
  let paused = true;
  let closed = false;
  let result;
  let settlement;
  let settlementConfirmed = false;
  let sessionId;
  let canceled = false;
  let clientSessionKey;
  const post = async (name, data, resumeEdge) => {
    if (name === 'cancel') return api('/intimacy/minigame/cancel', 'POST', data, false, { keepalive: true });
    const lifetime = requestLifetime(4500, name === 'settle' && !retrySettlement ? undefined : signal);
    try {
      lifetime.signal.throwIfAborted();
      const payload = resumeEdge ? { ...data, attempt: ++resumeEdge.attempt } : data;
      return await api('/intimacy/minigame/' + name, 'POST', payload, false, { signal: lifetime.signal });
    } finally {
      lifetime.dispose();
    }
  };
  const send = (name, data, resumeEdge) => post(name, data, resumeEdge).catch(error => {
    if (error.status && error.status < 500) throw error;
    return post(name, data, resumeEdge);
  });
  function beginRound() {
    if (!beginRequest) {
      const request = beginRequest = send('begin', { ...identity, ...beginFields, companionId, roomId, clientSessionKey, paused: true })
        .catch(error => {
          if (error.status === 403) return { eligible: false, reason: 'companion_not_in_room' };
          throw error;
        }).then(receipt => {
          if (receipt?.eligible !== false && !receipt?.sessionId) throw new Error('玩法场次未确认');
          sessionId = receipt?.sessionId;
          return receipt;
        });
      void request.catch(() => { if (beginRequest === request) beginRequest = null; });
    }
    return beginRequest;
  }
  function schedule(work) {
    const task = queue.then(work);
    queue = task.catch(() => {});
    return task;
  }
  async function flushEdges() {
    if (!clientSessionKey || canceled) return null;
    const start = await beginRound();
    if (!start.sessionId) pendingEdges.length = 0;
    while (start.sessionId && !canceled && pendingEdges.length) {
      const edge = pendingEdges[0];
      const data = { sessionId: start.sessionId, edgeSeq: edge.sequence };
      const receipt = edge.paused ? await send('pause', data) : await send('resume', data, edge);
      if (canceled) return null;
      if (receipt?.eligible === false) {
        pendingEdges.length = 0;
        beginRequest = Promise.resolve(receipt);
        return receipt;
      }
      if (receipt?.ok !== true || receipt.edgeSeq !== edge.sequence || receipt.paused !== edge.paused) {
        throw new Error('玩法时钟未确认');
      }
      pendingEdges.shift();
    }
    return canceled ? null : start;
  }
  function cancelByKey() {
    canceled = true;
    pendingEdges.length = 0;
    if (clientSessionKey) void send('cancel', { ...identity, paused: true, clientSessionKey, companionId, roomId }).catch(() => {});
  }
  return {
    open() {
      if (!official || closed) return;
      clientSessionKey ??= globalThis.crypto.randomUUID();
      return beginRound();
    },
    edge(nextPaused) {
      if (!clientSessionKey || closed) return;
      if (paused !== nextPaused) {
        paused = nextPaused;
        pendingEdges.push({ paused, sequence: ++edgeSeq, attempt: 0 });
      } else if (nextPaused) return;
      // A retry of the same resume drains the existing sequence before play.
      return schedule(flushEdges);
    },
    finish(stats) {
      if (closed && (!retrySettlement || !result)) return Promise.resolve(null);
      if (settlement) return settlement;
      result ??= Object.freeze({ completed: true, ...stats });
      closed = true;
      settlement = schedule(async () => {
        const start = await flushEdges();
        if (!start?.sessionId) return start;
        const receipt = await send('settle', { sessionId: start.sessionId, ...identity, ...result });
        settlementConfirmed = true;
        return receipt;
      }).catch(error => {
        if (retrySettlement) settlement = null;
        else cancelByKey();
        throw error;
      });
      return settlement;
    },
    cancel() {
      if (closed) {
        // A completed arena round can outlive the screen's abort signal.
        if (retrySettlement && result && sessionId && !settlementConfirmed) {
          const payload = { sessionId, ...identity, ...result };
          sessionId = undefined;
          void api('/intimacy/minigame/settle', 'POST', payload, false, { keepalive: true }).catch(() => {});
        }
        return;
      }
      closed = true;
      cancelByKey();
    },
  };
}
