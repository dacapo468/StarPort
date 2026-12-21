(() => {
  'use strict';
  const config = /* STARPORT_CONFIG */ null;
  if (!config.origins.includes(location.origin)) return;

  const channel = 'starport-window';
  const topLevel = window === window.top;
  const webview = window.chrome?.webview;
  if (topLevel) {
    if (!webview || window.__STARPORT_DESKTOP__) return;
    // WebView2's top-level WebMessageReceived event does not receive frame messages.
    Object.defineProperty(window, '__STARPORT_ZOOM__', {
      value(action) {
        if (action === 'zoomIn' || action === 'zoomOut' || action === 'resetZoom')
          webview.postMessage({ channel, action });
      }
    });
  } else {
    try {
      for (let ancestor = window.parent; ; ancestor = ancestor.parent) {
        if (ancestor.location.origin !== location.origin) return;
        if (ancestor === window.top) break;
      }
    } catch { return; } // Cross-origin and sandboxed frames cannot use the relay.
    const installed = Symbol.for('starport-window-frame');
    if (window[installed]) return;
    Object.defineProperty(window, installed, { value: true });
  }

  const sendZoom = action => window.top.__STARPORT_ZOOM__?.(action);
  const hasZoomModifiers = event => event.isTrusted && event.ctrlKey && !event.altKey &&
    !event.getModifierState('AltGraph') && !event.metaKey;

  // Key events forwarded directly to the document can bypass the Win32 accelerator callback.
  window.addEventListener('keydown', event => {
    if (!hasZoomModifiers(event)) return;
    let action;
    if (!event.shiftKey && event.key === '0' && (event.code === 'Digit0' || event.code === 'Numpad0')) action = 'resetZoom';
    else if (event.code === 'Equal' || event.code === 'NumpadAdd' || event.key === '+' || event.key === '=') action = 'zoomIn';
    else if (event.code === 'Minus' || event.code === 'NumpadSubtract' || event.key === '-' || event.key === '_') action = 'zoomOut';
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (action !== 'resetZoom' || !event.repeat) sendZoom(action);
  }, { capture: true });

  const wheelThreshold = 40;
  let wheelDelta = 0, lastWheelTime = -Infinity;
  window.addEventListener('wheel', event => {
    if (event.defaultPrevented) return;
    if (!hasZoomModifiers(event) || event.deltaY === 0) return;
    event.preventDefault();
    const delta = event.deltaY;
    if (event.deltaMode !== 0 || Math.abs(delta) >= wheelThreshold) {
      wheelDelta = 0;
    } else {
      if (event.timeStamp - lastWheelTime > 180 || wheelDelta * delta < 0) wheelDelta = 0;
      lastWheelTime = event.timeStamp;
      wheelDelta += delta;
      if (Math.abs(wheelDelta) < wheelThreshold) return;
      wheelDelta %= wheelThreshold;
    }
    sendZoom(delta < 0 ? 'zoomIn' : 'zoomOut');
  }, { passive: false });
  if (!topLevel) return;

  const palette = { sea: '#091220', port: '#06090f', 'deep-space': '#0f1318', light: '#faf9f7' };
  const messages = new Map();
  let serial = 0;
  let state = { fullscreen: config.fullscreen, maximized: false };
  let bar, maximize, root;
  const send = (action, fields) => webview.postMessage({ channel, action, ...fields });
  const request = (action, fields, timeout = 3000, post = send) => new Promise(resolve => {
    const id = `${Date.now()}-${++serial}`;
    const timer = setTimeout(() => {
      messages.delete(id);
      resolve({ ok: false, reason: 'timeout' });
    }, timeout);
    messages.set(id, result => { clearTimeout(timer); resolve(result); });
    post(action, { ...fields, id });
  });
  // Keep the taskbar capability private to the injected top-level script.
  const postTaskbar = config.taskbarToken && location.origin === config.taskbarOrigin &&
    webview.postMessage.bind(webview);
  const desktop = Object.freeze({
    managesRestart: config.managed,
    globalDictation: !!config.voiceHost && ['/', '/index.html'].includes(location.pathname),
    minimize: () => send('minimize'),
    toggleMaximize: () => send('toggleMaximize'),
    close: () => send('close'),
    startDrag: () => send('startDrag'),
    fullscreen: (value, lease = '') => request('fullscreen', { value, lease }),
    openGroup: (url, launchCode, roomId) => request('openGroup', { url, launchCode, roomId }),
    setTheme: (color, theme) => send('setTheme', { color, theme }),
  });
  Object.defineProperty(window, '__STARPORT_DESKTOP__', { value: desktop });

  const updateState = () => {
    if (!root) return;
    root.dataset.starportWindow = state.fullscreen ? 'fullscreen' : 'framed';
    bar.hidden = state.fullscreen;
    maximize.dataset.restored = String(state.maximized);
    const english = /^en\b/i.test(root.lang);
    const label = state.maximized ? (english ? 'Restore' : '还原') : (english ? 'Maximize' : '最大化');
    maximize.title = label;
    maximize.setAttribute('aria-label', label);
  };
  const isImmersive = () => window.StarportWorldDock?.immersive || document.body?.classList.contains('immersive-mode');
  if (config.managed) {
    let previous;
    const report = () => {
      const storage = {};
      for (const key of ['starport-world-detached', 'starport-world-attention',
        'starport-world-window-immersive', 'starport-world-fullscreen-lease']) {
        const value = sessionStorage.getItem(key);
        if (value) storage[key] = value;
      }
      const currentTheme = root?.dataset.theme || window.StarportTheme?.theme || localStorage.getItem('starport-theme') || 'sea';
      const next = { immersive: isImmersive() ? '1' : '0', name: window.name, storage,
        language: window.StarportI18n?.language || localStorage.getItem('starport-language') || 'en',
        theme: root?.dataset.customTheme === 'preview' ? '' :
          Object.prototype.hasOwnProperty.call(palette, currentTheme) ? currentTheme : 'sea' };
      const signature = JSON.stringify(next);
      if (signature !== previous) { previous = signature; send('session', next); }
    };
    document.addEventListener('DOMContentLoaded', report);
    document.addEventListener('starport-world-coverage', report);
    window.addEventListener('starport-language-changed', report);
    setInterval(report, 400);
  }

  let zoomHud, zoomLabel, zoomTimer;
  function showZoom(factor) {
    if (!zoomHud) {
      zoomHud = document.createElement('starport-zoom-hud');
      const shadow = zoomHud.attachShadow({ mode: 'open' });
      const style = new CSSStyleSheet();
      style.replaceSync(`
        :host { all: initial; position: fixed; z-index: 2147483647; pointer-events: none; user-select: none;
          --hud-gap: calc(12px * var(--hud-scale)); top: calc(var(--starport-caption, 0px) + var(--hud-gap)); right: var(--hud-gap);
          transform: scale(var(--hud-scale)); transform-origin: top right;
          --hud-tint: 205 225 244; --hud-accent: #a0d4f3; --hud-panel: 14 27 45;
          opacity: 0; visibility: hidden; transition: opacity .18s ease, visibility 0s .18s; }
        :host-context([data-starport-window=framed][data-starport-fused]) { top: calc(44px + var(--hud-gap)); }
        :host-context([data-theme=port]) { --hud-tint: 197 225 235; --hud-accent: #5fd8ff; --hud-panel: 11 16 24; }
        :host-context([data-theme=deep-space]) { --hud-tint: 232 221 205; --hud-accent: #dfb87d; --hud-panel: 21 26 33; }
        :host([visible]) { opacity: 1; visibility: visible; transition: none; }
        span { display: block; padding: 6px 11px; border-radius: 999px;
          color: rgb(var(--hud-tint)); background: rgb(var(--hud-panel) / 88%); backdrop-filter: blur(12px);
          border: 1px solid color-mix(in srgb, var(--hud-accent) 35%, transparent);
          box-shadow: 0 3px 14px #0004; font: 600 13px/1.2 'Segoe UI', sans-serif; font-variant-numeric: tabular-nums; }
        @media (prefers-reduced-motion: reduce) { :host { transition: none; } }
      `);
      shadow.adoptedStyleSheets = [style];
      zoomLabel = document.createElement('span');
      zoomLabel.setAttribute('role', 'status');
      shadow.append(zoomLabel);
      document.documentElement.append(zoomHud);
    }
    zoomHud.style.setProperty('--hud-scale', 1 / factor);
    zoomLabel.textContent = `${Math.round(factor * 100)}%`;
    zoomHud.setAttribute('visible', '');
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => zoomHud.removeAttribute('visible'), 1000);
  }

  webview.addEventListener('message', event => {
    const data = event.data;
    if (data?.channel !== channel) return;
    if (typeof data.zoom === 'number' && data.zoom >= 0.25 && data.zoom <= 5) showZoom(data.zoom);
    if (data.state) {
      const changed = state.fullscreen !== data.state.fullscreen;
      state = data.state;
      updateState();
      if (changed) window.dispatchEvent(new Event('starport-native-window-state'));
    }
    if (data.command === 'f11' && !isImmersive()) void desktop.fullscreen('toggle');
    if (data.command === 'runtimeReady') document.dispatchEvent(new Event('starport-desktop-runtime-ready'));
    if (data.id && messages.has(data.id)) {
      messages.get(data.id)(data.result);
      messages.delete(data.id);
    }
  });

  async function installTaskbarTip() {
    if (!postTaskbar || location.pathname !== '/' || location.search || location.hash) return;
    const tip = document.getElementById('welcome-taskbar');
    if (!tip) return;
    const pin = document.getElementById('welcome-taskbar-pin');
    const manual = document.getElementById('welcome-taskbar-manual');
    const dismiss = document.getElementById('welcome-taskbar-dismiss');
    const label = pin.querySelector('[data-i18n]');
    const preference = 'starport-taskbar-tip-dismissed';
    try { if (localStorage.getItem(preference) === '1') return; } catch {}

    const updateLabel = busy => {
      label.dataset.i18n = busy ? '等待 Windows 确认…' : '固定到任务栏';
      label.textContent = window.StarportI18n?.t(label.dataset.i18n) ?? label.dataset.i18n;
      if (busy) pin.setAttribute('aria-disabled', 'true');
      else pin.removeAttribute('aria-disabled');
    };
    const render = status => {
      tip.hidden = status === 'pinned';
      pin.hidden = status !== 'ready';
      manual.hidden = status !== 'manual';
    };
    const ask = (action, timeout) => request(action, {}, timeout, (action, fields) =>
      postTaskbar({ channel, action, token: config.taskbarToken, ...fields }));
    let dismissed = false, pending = false;
    dismiss.addEventListener('click', () => {
      dismissed = true;
      tip.hidden = true;
      try { localStorage.setItem(preference, '1'); } catch {}
    });
    pin.addEventListener('click', async event => {
      if (!event.isTrusted || !navigator.userActivation.isActive || pending || dismissed ||
          pin.hidden || tip.hidden || !pin.getClientRects().length) return;
      pending = true;
      updateLabel(true);
      const result = await ask('taskbarPin', 120000);
      pending = false;
      if (dismissed) return;
      const hadFocus = document.activeElement === pin;
      updateLabel(false);
      const status = result?.status ?? 'manual';
      render(status);
      if (status === 'manual' && hadFocus) dismiss.focus();
    });
    const result = await ask('taskbarStatus', 5000);
    if (!dismissed) render(result?.status ?? 'manual');
  }

  function install() {
    root = document.documentElement;
    // Keep app overlays inside the reduced viewport and the caption fixed to the window.
    const layout = new CSSStyleSheet();
    layout.replaceSync(`
      :root[data-starport-window] { --starport-caption: 0px; --starport-height: calc(100dvh - var(--starport-caption)); }
      :root[data-starport-window=framed] { --starport-caption: 32px; height: var(--starport-height); margin-top: var(--starport-caption); }
      :root[data-starport-window=framed] body { contain: layout; height: var(--starport-height); min-height: min(100%, var(--starport-height)); }
      :root[data-starport-window=framed] .app-shell,
      :root[data-starport-window=framed] #viewport-wrap,
      :root[data-starport-window=framed] body.world-fullscreen .world-dock { height: var(--starport-height); }
      :root[data-starport-window=framed] #esc-menu .esc-card { max-height: calc(var(--starport-height) - 48px); }
      @media (max-width: 650px) {
        :root[data-starport-window=framed] #features { max-height: var(--starport-height); }
      }
      :root[data-starport-window=framed][data-starport-fused] {
        --starport-caption: 0px; --starport-window-controls-gap: 104px;
      }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, layout];

    bar = document.createElement('starport-window-caption');
    const shadow = bar.attachShadow({ mode: 'open' });
    const style = new CSSStyleSheet();
    style.replaceSync(`
      :host { all: initial; position: fixed; z-index: 2147483647; inset: 0 0 auto; height: var(--starport-caption);
        display: flex; justify-content: flex-end; padding-inline-end: 10px; box-sizing: border-box;
        left: var(--bar-left, 0px); color-scheme: var(--theme-color-scheme, dark); color: var(--caption-ink);
        background: radial-gradient(ellipse 320px 34px at var(--title-center, 50%) 0,
          color-mix(in srgb, var(--caption-accent) 7.5%, transparent), transparent),
          linear-gradient(90deg, var(--caption-middle) calc(100% - var(--caption-rail-width, 0px)), var(--caption-panel) 0);
        font: 600 11px Archivo, 'Segoe UI', 'Microsoft YaHei UI', sans-serif; user-select: none;
        --caption-ink: #cde1f4; --caption-hover-ink: white; --caption-accent: #a0d4f3; --caption-glint: #b8dfff;
        --caption-panel: #091220; --caption-middle: #0e1b2d; }
      :host-context([data-theme=port]) {
        --caption-ink: #c5e1eb; --caption-accent: #5fd8ff; --caption-glint: #5fd8ff;
        --caption-panel: #06090f; --caption-middle: #0b1018; }
      :host-context([data-theme=deep-space]) {
        --caption-ink: #e8ddcd; --caption-accent: #dfb87d; --caption-glint: #e8cfa6;
        --caption-panel: #0f1318; --caption-middle: #151a21; }
      :host-context([data-theme=light]) {
        --caption-ink: var(--ink, #252724); --caption-hover-ink: var(--caption-ink);
        --caption-accent: var(--accent, #245f92); --caption-glint: var(--caption-accent);
        --caption-panel: var(--surface-rail, #f0efec); --caption-middle: var(--surface-main, #faf9f7); }
      :host([fused]) { height: 44px; left: 0; pointer-events: none; background: transparent; }
      :host([fused]) :is(.drag, .orbit), :host([fused])::before { display: none; }
      :host([fused]) button { pointer-events: auto; }
      :host([hidden]) { display: none; }
      :host::before { content: ''; position: absolute; inset: 0 0 auto; height: 1px; pointer-events: none; }
      :host::before { z-index: 1; background: radial-gradient(ellipse 460px 2px at var(--title-center, 50%) 0,
        color-mix(in srgb, var(--caption-glint) 40%, transparent), transparent 75%); }
      .drag { position: absolute; inset: 0 94px 0 0; }
      .orbit { position: absolute; left: var(--title-center, 50%); top: 50%; transform: translate(-50%, -50%);
        width: var(--title-width, 0px); height: 100%; display: flex; align-items: center; justify-content: center;
        gap: 8px; pointer-events: none; }
      .orbit::before, .orbit::after { content: ''; height: 1px;
        width: clamp(0px, calc((var(--title-width, 0px) - 220px) / 4), 84px);
        background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--caption-ink) 27%, transparent)); }
      .orbit::after { transform: scaleX(-1); }
      .quiet { gap: clamp(0px, calc(var(--title-width) / 2 - 4.5px), 8px); }
      .quiet::before, .quiet::after { width: clamp(0px, calc(var(--title-width) / 2 - 12.5px), 108px);
        background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--caption-ink) 22%, transparent)); }
      .quiet .star { width: 9px; height: 9px; opacity: .9; }
      .title { display: flex; align-items: center; gap: 8px; min-width: 0; color: color-mix(in srgb, var(--caption-ink) 83%, transparent); }
      .title-part { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; letter-spacing: .1em; }
      .label { font-size: 10.5px; letter-spacing: .22em; }
      .brand { letter-spacing: .26em; }
      .suffix { flex: none; }
      .separator { opacity: .66; }
      .star { flex: none; width: 10px; height: 10px; fill: var(--caption-accent);
        filter: drop-shadow(0 0 4px var(--caption-accent)); }
      button { z-index: 1; appearance: none; flex: 0 0 28px; height: 32px; align-self: center; display: grid; place-items: center;
        color: inherit; border: 0; padding: 0; background: transparent; }
      .key { display: grid; place-items: center; box-sizing: border-box; width: 20px; height: 20px;
        border-radius: 50%; border: 0; color: color-mix(in srgb, var(--caption-ink) 78%, transparent);
        background: transparent; transition: background-color .14s, transform .1s; }
      button:hover .key { background: color-mix(in srgb, var(--caption-ink) 17%, transparent); color: var(--caption-hover-ink); }
      .close:hover .key { background: #935963; color: #fff2f4; }
      button:active .key { transform: scale(.93); }
      button:focus-visible { outline: none; }
      button:focus-visible .key { outline: 1px solid var(--caption-accent); outline-offset: 1px; box-shadow: 0 0 5px var(--caption-accent); }
      .key svg { width: 11px; height: 11px; fill: none; stroke: currentColor;
        stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
      .restore, [data-restored=true] .maximize { display: none; }
      [data-restored=true] .restore { display: block; }
      @media (prefers-reduced-motion: reduce) { .key { transition: none; } }
    `);
    shadow.adoptedStyleSheets = [style];

    const drag = document.createElement('div');
    drag.className = 'drag';
    const orbit = document.createElement('div');
    orbit.className = 'orbit';
    const title = document.createElement('span');
    title.className = 'title';
    orbit.append(title);
    const toolbar = document.querySelector('.app-shell > .topbar') || document.querySelector('.app-shell .topbar');
    const desktopWidth = matchMedia('(width > 650px)');
    const interactive = 'button, a, input, select, textarea, label, summary, [role=menu], [role=menuitem], ' +
      '[role=menuitemcheckbox], [role=menuitemradio], [role=separator], .panel-resizer, [role=button], ' +
      '[role=link], [role=tab], [contenteditable]';
    function captionArea(event) {
      if (state.fullscreen) return null;
      const path = event.composedPath().filter(node => node instanceof Element);
      if (path.some(node => node.matches(interactive))) return null;
      const fused = bar.hasAttribute('fused');
      return path.find(node => (fused ? node === toolbar : node === drag) ||
        node.hasAttribute('data-starport-window-bar'));
    }
    const within = (event, press, width, height, space) =>
      Math.abs(event[space + 'X'] - press[space + 'X']) <= width &&
      Math.abs(event[space + 'Y'] - press[space + 'Y']) <= height;
    const doubleClickTime = config.doubleClickTime || 500;
    const doubleWidth = Math.max(config.doubleClickWidth || 4, 6);
    const doubleHeight = Math.max(config.doubleClickHeight || 4, 6);
    const dragWidth = config.dragWidth || 4;
    const dragHeight = config.dragHeight || 4;
    let lastPress, pendingDrag, toggledOnRelease;
    function clearDrag() {
      const pending = pendingDrag;
      pendingDrag = null;
      try {
        if (pending?.area.hasPointerCapture(pending.id)) pending.area.releasePointerCapture(pending.id);
      } catch { /* The active pointer may already have ended. */ }
    }
    function resetCaptionPress() {
      clearDrag();
      lastPress = null;
      toggledOnRelease = false;
    }
    window.addEventListener('pointerdown', event => {
      if (!event.isTrusted) return;
      clearDrag();
      toggledOnRelease = false;
      const area = captionArea(event);
      if (!area || event.button !== 0 || !event.isPrimary) {
        lastPress = null;
        return;
      }
      const elapsed = event.timeStamp - lastPress?.time;
      const double = lastPress?.area === area && elapsed >= 0 && elapsed <= doubleClickTime &&
          (within(event, lastPress, doubleWidth, doubleHeight, 'screen') ||
           within(event, lastPress, doubleWidth, doubleHeight, 'client'));
      const press = { area, time: event.timeStamp, clientX: event.clientX, clientY: event.clientY,
        screenX: event.screenX, screenY: event.screenY };
      lastPress = double ? null : press;
      pendingDrag = { ...press, id: event.pointerId, double };
      try { area.setPointerCapture(event.pointerId); }
      catch { /* The window listeners still track moves inside the document. */ }
    }, true);
    window.addEventListener('pointermove', event => {
      if (!event.isTrusted || !pendingDrag || event.pointerId !== pendingDrag.id) return;
      if (state.fullscreen || !(event.buttons & 1)) {
        resetCaptionPress();
        return;
      }
      if (within(event, pendingDrag, dragWidth, dragHeight, 'client') &&
          within(event, pendingDrag, dragWidth, dragHeight, 'screen')) return;
      resetCaptionPress();
      desktop.startDrag();
    }, true);
    window.addEventListener('pointerup', event => {
      if (!event.isTrusted || event.pointerId !== pendingDrag?.id) return;
      const double = pendingDrag.double;
      clearDrag();
      // Release the captured mouse before changing the native HWND's bounds.
      if (double && !state.fullscreen) {
        toggledOnRelease = true;
        desktop.toggleMaximize();
      }
    }, true);
    window.addEventListener('pointercancel', event => {
      if (event.isTrusted && event.pointerId === pendingDrag?.id) resetCaptionPress();
    }, true);
    // Chromium can drop capture between the press and the first move while the button is still
    // down. The window listeners still see moves in the page; pointerup or a buttonless move ends it.
    window.addEventListener('blur', resetCaptionPress);
    window.addEventListener('starport-native-window-state', resetCaptionPress);
    window.addEventListener('mousedown', event => {
      if (event.isTrusted && event.button === 0 && captionArea(event)) event.preventDefault();
    }, true);
    window.addEventListener('dblclick', event => {
      if (!event.isTrusted || event.button !== 0 || !captionArea(event)) return;
      const alreadyToggled = toggledOnRelease;
      resetCaptionPress();
      if (!alreadyToggled) desktop.toggleMaximize();
    }, true);
    shadow.append(drag, orbit);

    const svg = (d, className) => {
      const ns = 'http://www.w3.org/2000/svg';
      const node = document.createElementNS(ns, 'svg');
      node.setAttribute('viewBox', '0 0 12 12');
      node.setAttribute('aria-hidden', 'true');
      if (className) node.classList.add(className);
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      node.append(path);
      return node;
    };
    const button = (name, label, click, ...icons) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = name;
      control.title = label;
      control.setAttribute('aria-label', label);
      const key = document.createElement('span');
      key.className = 'key';
      key.append(...icons);
      control.append(key);
      control.addEventListener('mousedown', event => {
        if (event.button === 0) event.preventDefault();
      });
      control.addEventListener('click', click);
      shadow.append(control);
      return control;
    };
    const minimize = button('minimize', '', desktop.minimize, svg('M2.5 6h7'));
    maximize = button('size', '', desktop.toggleMaximize,
      svg('M3.5 2.3h5a1.2 1.2 0 0 1 1.2 1.2v5a1.2 1.2 0 0 1-1.2 1.2h-5a1.2 1.2 0 0 1-1.2-1.2v-5a1.2 1.2 0 0 1 1.2-1.2Z', 'maximize'),
      svg('M3 4.3h3.7a1.2 1.2 0 0 1 1.2 1.2v3.7a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2V5.5A1.2 1.2 0 0 1 3 4.3ZM4.3 4.3V2.8a1.2 1.2 0 0 1 1.2-1.2h3.7a1.2 1.2 0 0 1 1.2 1.2v3.7a1.2 1.2 0 0 1-1.2 1.2H7.9', 'restore'));
    const close = button('close', '', desktop.close, svg('M3 3l6 6m0-6L3 9'));
    root.append(bar);

    function renderTitle(name, english) {
      const parts = [];
      const add = (text, classes = '') => {
        const part = document.createElement('span');
        part.className = `title-part ${classes}`;
        part.textContent = text;
        parts.push(part);
      };
      const dot = () => add('·', 'separator suffix');
      const brand = () => add('STARPORT', 'label brand');
      if (/^\/world\/?$/.test(location.pathname)) {
        const room = name.match(/^(.+)\s+·\s+(?:小星球|Little Planet)\s+·\s+StarPort$/i)?.[1];
        if (room) { add(room); dot(); }
        add(english ? 'LITTLE PLANET' : '小星球', english ? 'label' : '');
        dot();
        brand();
      } else if (/^\/latex\/?$/.test(location.pathname)) {
        const chat = name.match(/^(.+)\s+·\s+LaTeX\s+·\s+StarPort$/i)?.[1];
        if (chat) { add(chat); dot(); add('LATEX', 'label suffix'); }
        else { add('LATEX', 'label'); dot(); brand(); }
      } else if (/^(?:星港(?:\s*·\s*StarPort)?|StarPort)$/i.test(name)) {
        if (!document.querySelector('.app-shell')) brand();
      } else {
        add(name);
      }
      orbit.classList.toggle('quiet', parts.length === 0);
      title.replaceChildren(svg('M6 0C6.7 4.1 7.9 5.3 12 6 7.9 6.7 6.7 7.9 6 12 5.3 7.9 4.1 6.7 0 6 4.1 5.3 5.3 4.1 6 0Z', 'star'), ...parts);
    }

    const sidebar = document.querySelector('.app-shell > .sidebar');
    const features = document.querySelector('.app-shell > #features');
    function syncGeometry() {
      const fused = !!toolbar && desktopWidth.matches && !state.fullscreen && !document.body.classList.contains('world-fullscreen');
      bar.toggleAttribute('fused', fused);
      root.toggleAttribute('data-starport-fused', fused);
      if (bar.hidden || fused) return;
      const barLeft = 0;
      const safeLeft = 8;
      const safeRight = minimize.getBoundingClientRect().left - barLeft - 8;
      const half = Math.min(orbit.classList.contains('quiet') ? 4.5 : 70, (safeRight - safeLeft) / 2);
      const center = Math.max(safeLeft + half, Math.min(root.clientWidth / 2 - barLeft, safeRight - half));
      bar.style.setProperty('--title-center', `${center}px`);
      bar.style.setProperty('--title-width', `${2 * Math.min(center - safeLeft, safeRight - center)}px`);
    }
    desktopWidth.addEventListener('change', syncGeometry);
    const resize = new ResizeObserver(syncGeometry);
    resize.observe(root);
    resize.observe(bar);
    if (sidebar) resize.observe(sidebar);
    if (features) resize.observe(features);
    const layoutChanges = new MutationObserver(syncGeometry);
    if (features) layoutChanges.observe(features, { attributes: true, attributeFilter: ['class', 'hidden'] });
    layoutChanges.observe(root, { attributes: true, attributeFilter: ['data-sidebar', 'data-features', 'data-starport-window'] });
    layoutChanges.observe(document.body, { attributes: true, attributeFilter: ['class'] });

      let previousColor, previousTheme, previousTitle, previousLanguage;
      function sync() {
        const isEnglish = /^en\b/i.test(root.lang);
        const languageChanged = previousLanguage !== isEnglish;
        if (languageChanged) {
          previousLanguage = isEnglish;
          minimize.title = isEnglish ? 'Minimize' : '最小化';
          close.title = isEnglish ? 'Close' : '关闭';
          for (const control of [minimize, close]) control.setAttribute('aria-label', control.title);
          updateState();
        }
        const meta = document.querySelector('meta[name="theme-color"]')?.content?.trim();
        const base = Object.prototype.hasOwnProperty.call(palette, root.dataset.theme) ? root.dataset.theme : 'sea';
        const themeName = root.dataset.customTheme === 'preview' ? '' : base;
        const color = root.dataset.customTheme && /^#[\da-f]{6}$/i.test(meta) ? meta : palette[base];
        if (color !== previousColor || (themeName && themeName !== previousTheme)) {
          previousColor = color;
          if (themeName) previousTheme = themeName;
          desktop.setTheme(color, themeName);
        }
      const name = document.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().replace(/\bStarPort\b(?![.-])/g, 'Starport');
      const nextTitle = /^StarPort-fs-/i.test(name) ? previousTitle : name;
      if (languageChanged || nextTitle !== previousTitle) {
        renderTitle(nextTitle || config.title, isEnglish);
        syncGeometry();
      }
      if (nextTitle && nextTitle !== previousTitle) {
        previousTitle = nextTitle;
        send('title', { value: nextTitle });
      }
    }
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-custom-theme', 'data-theme-revision', 'lang'] });
    if (document.head) observer.observe(document.head, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['content'] });
    updateState();
    sync();
    send('state');
    void installTaskbarTip();
  }

  // Install before app scripts consume the bridge, then attach the UI once the parser has a head.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();
