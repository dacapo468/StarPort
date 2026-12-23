'use strict';
// Synchronous in the head. The cache contains only a validated committed theme.
globalThis.StarportTheme = (() => {
  const engine = globalThis.StarportThemeEngine;
  const themes = { sea: '#0a1321', port: '#05070c', 'deep-space': '#0c0f13', light: '#faf9f7' };
  const key = 'starport-custom-theme';
  const root = document.documentElement;
  let theme = 'sea', committed = null, draft = null, style, revision = -1, inFlight = 0;
  let chatWallpaper = false;
  const subscribers = new Set();
  const get = name => { try { return localStorage.getItem(name); } catch { return null; } };
  function write(name, value) {
    try { if (value === null) localStorage.removeItem(name); else localStorage.setItem(name, value); } catch {}
  }
  function cache() {
    try {
      const raw = get(key);
      if (raw && raw.length <= engine.limits.configBytes && new TextEncoder().encode(raw).length <= engine.limits.configBytes) {
        const parsed = JSON.parse(raw);
        if (parsed.theme?.schemaVersion === 1 && raw.length >= 6144) return null;
        if (/^(local|workshop)-[a-z0-9-]+$/.test(parsed.activeId) && engine?.validate(parsed.theme)) return parsed;
      }
    } catch {}
    return null;
  }
  const official = value => Object.hasOwn(themes, value) ? value : 'sea';
  const regions = {
    leftRail: '> #sidebar', rightRail: '> #features', topbar: '.topbar',
    homeCard: ':is(.welcome-companion-card, .welcome .provider-card)',
    userMessage: '#messages > .message.user .message-body',
    assistantMessage: '#messages > .message:not(.user)', composer: '.composer-region #composer',
    codeBlock: '#messages > .message:not(.user) .message-body pre:not(:is(.native-approval, .native-question, [role=alert]) *)',
    userCodeBlock: '#messages > .message.user .message-body pre',
    welcomeTitle: '#welcome > h1', welcomeLinks: '#welcome :is(#welcome-profile-hint-btn, #welcome-setup-intro, .welcome-connection-links button, a:not(.welcome-companion-card a))',
    timestamp: '#messages > .message-time-divider', composerFooter: '#composer-toolbar'
  };
  const declarations = vars => Object.entries(vars).map(([name, value]) => name + ':' + value).join(';');
  function apply() {
    const config = draft || committed?.theme;
    const id = draft ? 'preview' : committed?.activeId;
    const resolved = config && engine?.resolve(config);
    theme = resolved ? resolved.polarity : official(committed?.activeId || get('starport-theme'));
    root.dataset.theme = theme;
    if (resolved?.surfaceDetails) root.dataset.themeAdaptiveContrast = '';
    else delete root.dataset.themeAdaptiveContrast;
    if (resolved?.advanced) root.dataset.themeExtended = '';
    else delete root.dataset.themeExtended;
    for (const [key, flag] of [['rail', 'themeSurfaceRail'], ['card', 'themeSurfaceCard'], ['composer', 'themeSurfaceComposer']]) {
      if (resolved?.vars['--theme-surface-' + key]) root.dataset[flag] = '';
      else delete root.dataset[flag];
    }
    if (resolved) {
      root.dataset.customTheme = id;
      root.dataset.themeRevision = String(revision);
      if (!style) {
        style = document.createElement('style');
        style.id = 'starport-custom-theme';
        document.head.append(style);
      }
      const selector = 'html[data-theme][data-custom-theme]';
      const regional = Object.entries(resolved.surfaceDetails || {}).flatMap(([view, details]) =>
        Object.entries(details).map(([key, detail]) => selector + ' .app-shell' +
          (view === 'chat' ? ':has(#welcome[hidden]) ' : ':not(:has(#welcome[hidden])) ') +
          regions[key] + '{' + declarations(detail.vars) + (resolved.advanced ?
            (detail.vars['--theme-region-radius'] ? ';border-radius:var(--theme-region-radius)' : '') +
            (detail.vars['--theme-region-border'] ? ';border-color:var(--theme-region-border)' : '') +
            (detail.vars['--theme-region-decoration'] ? ';box-shadow:var(--theme-region-decoration)' : '') : '') + '}'));
      style.textContent = selector + '{' + declarations(resolved.vars) + '}' + regional.join('');
    } else {
      delete root.dataset.customTheme;
      delete root.dataset.themeRevision;
      if (style) style.textContent = '';
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved?.color || themes[theme]);
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme === 'light' ? 'light' : 'dark');
    const setting = document.querySelector('#chat-wallpaper-setting');
    if (setting) setting.hidden = config ? !engine.hasChatBackground(config) : theme === 'light';
    for (const button of document.querySelectorAll('[data-theme-choice]')) {
      button.setAttribute('aria-pressed', String(!resolved && button.dataset.themeChoice === theme));
    }
    for (const callback of subscribers) callback(config);
  }
  function accept(data, authoritative = false) {
    if (!Number.isSafeInteger(data?.revision) || !authoritative && data.revision < revision) return;
    const config = data.theme ? engine?.validate(data.theme) : null;
    if (data.theme && (!config || !/^(local|workshop)-[a-z0-9-]+$/.test(data.activeId))) return;
    if (!config && data.activeId !== null && !Object.hasOwn(themes, data.activeId)) return;
    if (data.revision === revision && committed?.activeId === data.activeId) return;
    revision = data.revision;
    committed = { revision, activeId: data.activeId, theme: config };
    if (config) write(key, JSON.stringify(committed));
    else {
      write(key, null);
      if (data.activeId) write('starport-theme', data.activeId);
    }
    if (!draft) apply();
  }
  async function pull() {
    const request = ++inFlight;
    const startedAt = revision;
    try {
      const response = await fetch('/api/themes/active', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (inFlight === request) accept(data, startedAt === revision);
    } catch {}
  }
  function listen(events) {
    events.addEventListener('open', pull);
    events.addEventListener('themes', event => {
      try { accept(JSON.parse(event.data)); } catch {}
    });
  }
  async function set(value, { requireServer = false } = {}) {
    if (typeof value !== 'string' || !Object.hasOwn(themes, value)) return false;
    const token = document.querySelector('meta[name="hub-token"]')?.content;
    if (token && typeof fetch === 'function') {
      try {
        let response;
        for (let attempt = 0; attempt < 2; attempt++) {
          response = await fetch('/api/themes', { method: 'PUT', headers: { 'X-Hub-Token': token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ revision: Math.max(0, revision), action: 'activate', id: value }) });
          if (response.status !== 409) break;
          await pull();
        }
        if (!response.ok) return false;
        const data = await response.json();
        if (!Number.isSafeInteger(data?.revision) || data.revision < 0 || data.activeId !== value || data.theme) return false;
        draft = null;
        accept(data);
        apply();
        return true;
      } catch { return false; }
    }
    if (requireServer) return false;
    draft = null;
    committed = null;
    write(key, null);
    write('starport-theme', value);
    apply();
    return true;
  }
  function applyChatWallpaper(value) {
    chatWallpaper = Boolean(value);
    root.dataset.chatWallpaper = chatWallpaper ? 'on' : 'off';
    for (const button of document.querySelectorAll('[data-chat-wallpaper-toggle]')) button.setAttribute('aria-checked', String(chatWallpaper));
  }
  function setChatWallpaper(value) {
    applyChatWallpaper(value);
    write('starport-chat-wallpaper', chatWallpaper ? 'on' : 'off');
  }
  committed = cache();
  revision = committed?.revision ?? -1;
  apply();
  applyChatWallpaper(get('starport-chat-wallpaper') === 'on');
  globalThis.window?.addEventListener?.('storage', event => {
    if (event.storageArea !== localStorage) return;
    if (['starport-theme', key, null].includes(event.key)) {
      const next = cache();
      if (next) accept(next);
      else if (!draft && !committed?.activeId) apply();
      else if (typeof fetch === 'function') void pull();
    }
    if (event.key === 'starport-chat-wallpaper' || event.key === null) applyChatWallpaper(get('starport-chat-wallpaper') === 'on');
  });
  if (get('starport-sidebar-collapsed') === '1') root.dataset.sidebar = 'collapsed';
  document.addEventListener('DOMContentLoaded', () => {
    for (const button of document.querySelectorAll('[data-theme-choice]')) button.addEventListener('click', () => set(button.dataset.themeChoice));
    for (const button of document.querySelectorAll('[data-chat-wallpaper-toggle]')) button.addEventListener('click', () => setChatWallpaper(!chatWallpaper));
    apply();
    applyChatWallpaper(chatWallpaper);
    if (typeof fetch === 'function' && engine && !location.pathname.startsWith('/account')) {
      void pull();
      if (!document.querySelector('#main') && typeof EventSource === 'function') {
        const events = new EventSource('/api/events?client=theme');
        listen(events);
        window.addEventListener('pagehide', () => events.close(), { once: true });
      }
    }
  });
  return {
    get theme() { return theme; }, get chatWallpaper() { return chatWallpaper; }, get revision() { return revision; },
    get activeId() { return committed?.activeId; }, get config() { return draft || committed?.theme; },
    get previewing() { return Boolean(draft); }, set, setChatWallpaper, accept, listen, pull,
    subscribe(callback) { subscribers.add(callback); return () => subscribers.delete(callback); },
    preview(value) { const valid = engine?.validate(value); if (!valid) return false; draft = valid; apply(); return true; },
    cancel() {
      draft = null;
      applyChatWallpaper(get('starport-chat-wallpaper') === 'on');
      apply();
    }
  };
})();
