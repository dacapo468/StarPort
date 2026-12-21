'use strict';

globalThis.StarportProviderCatalog = (() => {
  const entries = new Map();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('starport-provider-catalog') : null;
  const key = (id, workspace) => JSON.stringify([id, workspace || '']);
  const empty = { models: [], source: 'unavailable' };
  const degraded = data => data && !data.loading && data.source !== 'manual' &&
    (!data.models.length || ['unavailable', 'aliases', 'known'].includes(data.source));
  let timer;

  function entryFor(id, workspace, request) {
    const name = key(id, workspace);
    let entry = entries.get(name);
    if (!entry) {
      entry = { id, workspace: workspace || '', request, listeners: new Set(), serial: 0, nextRead: 0 };
      entries.set(name, entry);
      if (entries.size > 64) {
        const idle = [...entries].find(([k, other]) => k !== name && !other.listeners.size && !other.pending);
        if (idle) entries.delete(idle[0]);
      }
    }
    return entry;
  }

  function notify(entry, data) {
    for (const listener of [...entry.listeners]) listener.update(data);
    document.dispatchEvent(new CustomEvent('starport-model-catalog', {
      detail: { provider: entry.id, workspace: entry.workspace, data }
    }));
  }

  function publish(entry, data) {
    if (JSON.stringify(data) === JSON.stringify(entry.data)) return;
    entry.data = data;
    notify(entry, data);
  }

  function endpoint(entry, route, params) {
    const base = '/providers/' + encodeURIComponent(entry.id) + '/' + route;
    return entry.request(base + (params ? '?' + new URLSearchParams(params) : ''));
  }

  function invalidate(entry, runtime) {
    entry.serial++;
    entry.pending = entry.queuedRefresh = null;
    entry.nextRead = 0;
    const loading = entry.data = { ...empty, ...runtime, loading: true };
    queueMicrotask(() => {
      if (entry.data === loading) notify(entry, loading);
    });
  }

  function read(entry, { refresh = false, reopen = false, revalidate = false } = {}) {
    if (entry.pending) {
      if (!refresh || entry.forcing) return entry.pending;
      // Finish the existing probe before bypassing the server cache.
      if (entry.queuedRefresh) return entry.queuedRefresh;
      const queued = entry.pending.then(data => {
        if (entry.queuedRefresh !== queued) return data;
        entry.queuedRefresh = null;
        return read(entry, { refresh: true });
      });
      return entry.queuedRefresh = queued;
    }
    const force = refresh || (reopen && degraded(entry.data));
    if (!force && !reopen && !revalidate && Date.now() < entry.nextRead && entry.data) return Promise.resolve(entry.data);
    if (force || !entry.data) invalidate(entry, { runtimeId: entry.data?.runtimeId, verification: entry.data?.verification });
    const serial = ++entry.serial;
    entry.forcing = force;
    const query = workspace => endpoint(entry, 'models', { workspace, preferCache:'1', ...(force ? { refresh: '1' } : {}) });
    entry.pending = Promise.resolve().then(() => query(entry.workspace))
      .catch(error => entry.workspace && [400, 404].includes(error.status) ? query('') : Promise.reject(error))
      .catch(() => empty)
      .then(result => {
        if (serial !== entry.serial) return entry.pending || empty;
        if (!Array.isArray(result?.models)) result = empty;
        if (entry.id === 'claude' && !result.source) result = { ...result, source: 'aliases' };
        entry.pending = null;
        entry.nextRead = Date.now() + (degraded(result) ? 4000 : 5000);
        publish(entry, result);
        if (force) channel?.postMessage({ provider: entry.id, workspace: entry.workspace, refreshed: true });
        return entry.data;
      });
    return entry.pending;
  }

  async function check(entry) {
    if (entry.checking) return;
    if (![...entry.listeners].some(listener => listener.runtime)) return read(entry);
    entry.checking = true;
    const serial = entry.serial;
    try {
      const runtime = await endpoint(entry, 'runtime', {details:'1'});
      for (const listener of entry.listeners) listener.runtime?.(runtime);
      if (serial === entry.serial && runtime?.runtimeId && entry.data?.runtimeId &&
        entry.data.runtimeId !== runtime.runtimeId) entry.nextRead=0;
    } catch {}
    finally { entry.checking = false; }
    if ([...entry.listeners].some(listener => !listener.runtime)) await read(entry);
  }

  function tick() {
    let watching = false;
    for (const entry of entries.values()) {
      for (const listener of entry.listeners) if (!listener.active()) entry.listeners.delete(listener);
      if (!entry.listeners.size) continue;
      watching = true;
      if (!document.hidden) void check(entry);
    }
    if (!watching) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function refreshProvider(provider) {
    for (const entry of entries.values()) {
      if (provider && provider !== entry.id) continue;
      invalidate(entry);
      if (hasModelWatch(entry) && !document.hidden) void read(entry);
    }
    document.dispatchEvent(new CustomEvent('starport-model-catalog-invalidated', { detail: { provider } }));
  }
  const hasModelWatch = entry => [...entry.listeners].some(listener => !listener.runtime && listener.active());
  channel?.addEventListener('message', ({ data }) => {
    if (!data) return;
    if (!data.refreshed) {
      refreshProvider(data.provider);
      return;
    }
    const entry = entries.get(key(data.provider, data.workspace));
    if (!entry) return;
    entry.nextRead = 0;
    // Keep reads authenticated in this window and reuse the server's primed cache.
    if (hasModelWatch(entry) && !document.hidden) void read(entry, { revalidate: true });
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer) tick(); });
  return {
    fetch(id, workspace, request, refresh = false, reopen = false) {
      return read(entryFor(id, workspace, request), { refresh, reopen });
    },
    peek(id, workspace) { return entries.get(key(id, workspace))?.data || null; },
    watch(id, workspace, request, update, active, runtime) {
      const entry = entryFor(id, workspace, request);
      const listener = { update, active, runtime };
      entry.listeners.add(listener);
      timer ??= setInterval(tick, 5000);
      return () => entry.listeners.delete(listener);
    },
    changed({provider,cwd}) {
      for (const entry of entries.values()) {
        if (entry.id !== provider || (entry.workspace && entry.workspace !== cwd)) continue;
        entry.nextRead = 0;
        if (hasModelWatch(entry)) Promise.resolve(entry.pending).then(() => read(entry,{revalidate:true}));
      }
    },
    invalidate(provider) {
      refreshProvider(provider);
      channel?.postMessage({ provider });
    }
  };
})();
