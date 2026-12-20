(() => {
  const mounted = new Map();
  const listeners = new Set();
  const eventListeners = new Set();
  let latestVersion = -Infinity, latestManifest = null;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('starport-plugins') : null;
  const tokenMeta = () => document.querySelector('meta[name="hub-token"]');
  const getToken = () => tokenMeta()?.content || '';
  let pendingRefresh, revision = 0;

  function getContext(page) {
    if (page === 'latex') {
      return { page, chatId: new URLSearchParams(location.search).get('chat'),
        workspace: document.querySelector('#tree-title')?.title || null };
    }
    const current = typeof state === 'undefined' ? null : state;
    const chatId=current?.chat?.id||null;
    let target;
    if(chatId&&typeof snapshotChatTarget==='function'){
      try{target=snapshotChatTarget(chatId);}catch{}
    }
    return {page,chatId,workspace:current?.chat?.workspace||current?.workspace||null,provider:target?.provider??current?.chat?.provider??null,
      companionId:target?.companion?.id??(target&&Object.hasOwn(target,'companion')?null:undefined),gearId:target?.companion?.gearId,
      model:target?.options?.model,permissionMode:target?.options?.permissionMode,mode:target?.options?.mode,sandbox:target?.options?.sandbox,
      allowAll:target?.options?.allowAll};
  }

  function invoke(fn) {
    if (typeof fn !== 'function') return;
    try { Promise.resolve(fn()).catch(error => console.warn('Plugin cleanup failed', error)); }
    catch (error) { console.warn('Plugin cleanup failed', error); }
  }

  function dispose(key, item) {
    mounted.delete(key);
    item.disposed = true;
    invoke(item.unmount);
    for (const fn of item.disposers.splice(0).reverse()) invoke(fn);
    for (const style of item.styles) style.remove();
    item.styles.clear();
    item.container.remove();
  }

  async function mount(key, { pluginId, slot, version, entry }, target, page) {
    const container = document.createElement('span');
    container.className = 'plugin-slot-item';
    container.dataset.pluginId = pluginId;
    container.style.display = 'contents';
    const item = { pluginId, version, entry, container, disposers: [], styles: new Set(), disposed: false };
    mounted.set(key, item);
    try {
      const mod = await import(entry + '?v=' + encodeURIComponent(version));
      if (item.disposed) return;
      target?.append(container);
      const composer = page === 'chat' ? globalThis.StarportComposer : null;
      const onDispose = fn => {
        if (typeof fn !== 'function') return;
        if (item.disposed) invoke(fn);
        else item.disposers.push(fn);
      };
      const cleanup = await mod.mount(container, {
        slot, pluginId, getToken, getContext: () => getContext(page),
        addStyle(css) {
          if (item.disposed) return;
          const style = document.createElement('style');
          style.textContent = css;
          document.head.append(style);
          item.styles.add(style);
          return style;
        },
        onDispose,
        onServerEvent(fn) {
          if (typeof fn !== 'function') return () => {};
          eventListeners.add(fn);
          const off = () => eventListeners.delete(fn);
          onDispose(off);
          return off;
        },
        getWorld: () => (page === 'world' ? globalThis.StarportWorldPluginHost || null : null),
        ...(composer && {
          registerMenuItem: item => onDispose(composer.registerMenuItem(item)),
          registerBeforeSend: fn => onDispose(composer.registerBeforeSend(fn)),
          onComposerRender: fn => onDispose(composer.onRender(fn)),
          composer: Object.fromEntries(['draftKey', 'readAttachments', 'attach', 'withBusy', 'openDialog']
            .map(name => [name, composer[name]])),
          api: typeof api === 'function' ? api : undefined,
          toast: typeof toast === 'function' ? toast : undefined,
          notice: typeof notice === 'function' ? notice : undefined,
          el: typeof el === 'function' ? el : undefined
        }),
        t: (text, values) => globalThis.StarportI18n?.t(text, values) ?? text,
        openWindow: (url, features) => window.open(url, '_blank', features)
      });
      let unmount = typeof cleanup === 'function' ? cleanup : null;
      if (!unmount && typeof cleanup?.unmount === 'function') unmount = () => cleanup.unmount();
      if (!unmount && typeof mod.unmount === 'function') unmount = () => mod.unmount(container);
      if (item.disposed) invoke(unmount);
      else item.unmount = unmount;
    } catch (error) {
      if (item.disposed) return;
      dispose(key, item);
      console.warn('Plugin mount failed', pluginId, error);
    }
  }

  // The editor is a separate download. Load its workbench bridge only while
  // installed, without reloading the page or interrupting a chat in progress.
  let editorVersion, editorStyle, editorLoad = Promise.resolve(), editorAttempt = 0;
  async function reconcileEditor() {
    const { latexPackage, plugins } = latestManifest;
    if (editorVersion && editorVersion !== latexPackage) {
      globalThis.StarportLatexDock?.dispose();
      delete globalThis.StarportLatexDock;
      delete globalThis.StarportLatexKeybinds;
      editorStyle?.remove();
      editorVersion = null;
      document.dispatchEvent(new Event('starport-latex-keys-ready'));
    }
    if (!latexPackage || editorVersion || !plugins.some(plugin => plugin.id === 'latex')) return;
    const suffix = '?v=' + encodeURIComponent(latexPackage) + '-' + latestManifest.version + '-' + (++editorAttempt);
    editorStyle = document.createElement('link');
    editorStyle.rel = 'stylesheet';
    editorStyle.href = '/latex-dock.css' + suffix;
    document.head.append(editorStyle);
    try {
      await import('/latex-keybinds.js' + suffix);
      await import('/latex-dock.js' + suffix);
      editorVersion = latexPackage;
      document.dispatchEvent(new Event('starport-latex-keys-ready'));
    } catch (error) {
      editorStyle.remove();
      if (latestManifest.latexPackage === latexPackage) console.warn('LaTeX editor load failed', error);
    }
  }

  function reconcile(manifest) {
    if (!Array.isArray(manifest?.plugins) || manifest.version < latestVersion) return;
    latestVersion = manifest.version ?? latestVersion;
    latestManifest = manifest;
    const toolbar = document.querySelector('.topbar .top-actions');
    const worldToolbar = !toolbar && document.querySelector('#roam-hud .world-quick');
    const parent = toolbar || worldToolbar || document.querySelector('#bar .bar-group:last-child');
    if (!parent) return;
    const page = toolbar ? 'chat' : worldToolbar ? 'world' : 'latex';
    if (page === 'chat' && Object.hasOwn(manifest, 'latexPackage')) {
      editorLoad = editorLoad.then(reconcileEditor).catch(error => console.warn('LaTeX editor unavailable', error));
    }
    const slot = toolbar ? 'chat-toolbar' : worldToolbar ? 'world-toolbar' : 'latex-toolbar';
    let target = parent.querySelector(`[data-plugin-slot="${slot}"]`);
    if (!target) {
      target = document.createElement('div');
      target.className = 'plugin-slot';
      target.dataset.pluginSlot = slot;
      target.style.display = 'contents';
      const anchor = (toolbar && parent.querySelector('#music-player-top-btn')) ||
        (worldToolbar && parent.querySelector('#music-btn')) ||
        parent.firstChild;
      parent.insertBefore(target, anchor);
    }

    const desired = new Map();
    for (const { id, version, slots } of manifest.plugins) {
      for (const item of slots || []) {
        const composerSlot = page === 'chat' && globalThis.StarportComposer &&
          ['composer-menu', 'composer-bar', 'before-send'].includes(item.slot);
        if (item.slot === slot || composerSlot) {
          let composerTarget=null;
          if(item.slot==='composer-bar'){
            const row=document.querySelector('.composer-input-row');
            if(!row)continue;
            composerTarget=row.parentElement.querySelector('[data-plugin-slot="composer-bar"]');
            if(!composerTarget){
              composerTarget=document.createElement('div');
              composerTarget.dataset.pluginSlot='composer-bar';
              row.before(composerTarget);
            }
          }
          desired.set(id + ':' + item.slot, {
            pluginId: id, slot: item.slot, version, entry: item.entry, target: composerSlot ? composerTarget : target
          });
        }
      }
    }
    for (const [key, item] of mounted) {
      const next = desired.get(key);
      if (next?.version !== item.version || next?.entry !== item.entry) dispose(key, item);
    }
    const changes = Promise.all([...desired].map(([key, item]) =>
      mounted.has(key) ? null : mount(key, item, item.target, page)));
    if(![...desired.values()].some(item=>item.slot==='composer-bar'))document.querySelector('[data-plugin-slot="composer-bar"]')?.remove();
    for (const listener of listeners) invoke(() => listener(manifest));
    return changes;
  }

  async function fetchManifest() {
    const request = () => fetch('/api/plugins', { cache: 'no-store', headers: { 'X-Hub-Token': getToken() } });
    let response = await request();
    if (response.status === 401 || response.status === 403) {
      const page = await fetch('/', { cache: 'no-store' });
      if (page.ok) {
        const html = await page.text();
        const fresh = /name="hub-token" content="([a-f0-9]{64})"/.exec(html)?.[1];
        const meta = tokenMeta();
        if (fresh && meta) meta.content = fresh;
      }
      response = await request();
    }
    if (response.ok) return response.json();
  }

  function refresh() {
    if (pendingRefresh) return pendingRefresh;
    const started = revision;
    pendingRefresh = fetchManifest().finally(() => { pendingRefresh = null; })
      .then(manifest => { if (started === revision) return reconcile(manifest); })
      .catch(error => console.warn('Plugin manifest refresh failed', error));
    return pendingRefresh;
  }

  function receive(manifest) {
    if (!Array.isArray(manifest?.plugins)) return;
    revision++;
    channel?.postMessage('refresh');
    return reconcile(manifest);
  }

  function dispatchEvent(packet) {
    if (!packet || typeof packet !== 'object') return;
    for (const listener of eventListeners) invoke(() => listener(packet));
  }

  globalThis.StarportPluginSlots = { refresh, receive, dispatchEvent, onChange(fn) {
    listeners.add(fn);
    if (latestManifest) invoke(() => fn(latestManifest));
    return () => listeners.delete(fn);
  }, activePlugins: () => [...new Set([...mounted.values()].map(item => item.pluginId))] };
  channel?.addEventListener('message', async () => {
    // A toggle can arrive while an earlier fetch is still returning the old manifest.
    await pendingRefresh;
    await refresh();
  });
  window.addEventListener('focus', () => void refresh());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void refresh(), { once: true });
  else void refresh();
})();
