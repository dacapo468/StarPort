'use strict';

// Each top-level window changes only its own title and owns its own automatic entry.
if (window === window.top) {
  globalThis.StarportDesktopFullscreen = (() => {
    const storageKey = 'starport-world-fullscreen-lease';
    const local = ['localhost', '127.0.0.1'].includes(location.hostname) &&
      !document.querySelector('meta[name="starport-mobile-channel"]');
    const token = document.querySelector('meta[name="hub-token"]')?.content;
    const desktop = window.__STARPORT_DESKTOP__;
    const native = typeof desktop?.fullscreen === 'function';
    let lease = '';
    try { lease = sessionStorage.getItem(storageKey) || ''; } catch {}
    let active = false;
    let pending = Promise.resolve(null);
    let fullscreen = null;
    let runningAction;
    let statusPending;
    let resizeAfterStatus = false;
    let resizeTimer;
    let exitOnFocus = false;
    let allowEntryKey = false;

    function saveLease(value) {
      lease = value;
      try {
        if (lease) sessionStorage.setItem(storageKey, lease);
        else sessionStorage.removeItem(storageKey);
      } catch {}
    }

    async function request(action) {
      if (native) return desktop.fullscreen(action, lease);
      if (!local || !token || token === '__HUB_TOKEN__') return { ok: false, reason: 'unsupported' };
      let marker, oldTitle;
      try {
        marker = 'Starport-fs-' + crypto.randomUUID().replaceAll('-', '');
        oldTitle = document.title;
        document.title = marker;
        const response = await fetch('/api/desktop/fullscreen', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token },
          body: JSON.stringify({ action, marker, lease }),
        });
        return response.ok ? await response.json() : { ok: false };
      } catch {
        return { ok: false };
      } finally {
        // Keep any app title update made while the request was in flight.
        if (marker && document.title === marker) document.title = oldTitle;
      }
    }

    function enqueue(action) {
      if (action === 'status' && statusPending) return statusPending;
      if (action !== 'status') {
        clearTimeout(resizeTimer);
        statusPending = null;
        resizeAfterStatus = false;
      }
      const operation = pending.then(async () => {
        if (action === 'status' && statusPending !== operation) return null;
        if (action === 'exit' && !lease) return { ok: true, changed: false };
        runningAction = action;
        if (action === 'enter' && immersive() && fullscreen === null) {
          const status = await request('status');
          if (typeof status.fullscreen === 'boolean') fullscreen = status.fullscreen;
        }
        // A locked page can let the native helper's first F11 enter the
        // measured window. With fullscreen on, the same key is blocked.
        allowEntryKey = action === 'enter' && fullscreen === false;
        const result = await request(action);
        allowEntryKey = false;
        runningAction = null;
        if (action === 'status' && statusPending !== operation) return null;
        if (result.lease) saveLease(result.lease);
        else if (result.fullscreen === false || (result.ok && ['exit', 'toggle'].includes(action))) saveLease('');
        fullscreen = typeof result.fullscreen === 'boolean' ? result.fullscreen : null;
        window.dispatchEvent(new Event('starport-desktop-fullscreen'));
        return result;
      });
      pending = operation;
      if (action === 'status') {
        statusPending = operation;
        void operation.then(() => {
          if (statusPending !== operation) return;
          statusPending = null;
          if (resizeAfterStatus) {
            resizeAfterStatus = false;
            checkResize();
          }
        });
      }
      return operation;
    }

    const immersive = () => globalThis.StarportWorldDock?.immersive || document.body?.classList.contains('immersive-mode');
    function setWorldActive(next) {
      if (!next && immersive()) return pending;
      if (active === next) return pending;
      active = next;
      exitOnFocus = false;
      if (next) return enqueue('enter');
      return releaseOnFocus();
    }

    function releaseOnFocus() {
      return enqueue('exit').then(result => {
        exitOnFocus = !active && !!lease && result.reason === 'not_foreground';
        return result;
      });
    }

    window.addEventListener('focus', () => {
      if (!exitOnFocus || active || immersive()) return;
      exitOnFocus = false;
      void releaseOnFocus();
    });

    // A manual F11 can end the automatic session. Recheck after the resize
    // settles, and use the native measurement to invalidate the lease.
    function checkResize() {
      if (!active && !lease) return;
      if (statusPending) {
        resizeAfterStatus = true;
        return;
      }
      void enqueue('status').then(result => {
        if (active && immersive() && result?.fullscreen === false) enqueue('enter');
      });
    }
    window.addEventListener('resize', () => {
      if ((!active && !lease) || (runningAction && runningAction !== 'status')) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(checkResize, 200);
    });
    if (native) {
      window.addEventListener('starport-native-window-state', () => { void enqueue('status'); });
      void enqueue('status');
    }

    function guardImmersiveKey(event) {
      if (allowEntryKey && event.isTrusted && !event.repeat) {
        allowEntryKey = false;
        return;
      }
      event.preventDefault();
    }

    return {
      setWorldActive,
      guardImmersiveKey,
      enter: () => enqueue('enter'),
      toggle: () => immersive() ? pending : enqueue('toggle'),
      releaseLease: () => !immersive() && lease ? enqueue('exit') : undefined,
      ready: () => pending,
      get fullscreen() { return fullscreen; },
    };
  })();
}
