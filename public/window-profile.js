'use strict';
// StarPort's window runs in its own Edge profile (src/window-launcher.mjs), so that an extension debugging
// the everyday browser never reaches it. Loaded before every other script, this page script
//  - starts a profile that has never opened StarPort from the browser storage the last one saved
//    (theme, language, drafts, layout), and keeps that saved copy current;
//  - on this computer's own StarPort, sends outside links to the everyday browser, where the sign-ins are.
(() => {
  if (document.querySelector?.('meta[name="starport-mobile-channel"]')?.content === '1') return;
  try {
    const seed = document.getElementById('hub-storage-seed');
    if (seed && localStorage.length === 0) {
      const saved = JSON.parse(seed.textContent || 'null');
      for (const [key, value] of Object.entries(saved || {})) {
        // Microphone preferences, global hotkeys and cloud consent are per device/profile.
        if (key === 'starport-dictation-v1') continue;
        if (key.startsWith('starport-draft-') || key.startsWith('hub-draft-') && key !== 'hub-draft-new' &&
            saved['starport-draft-meta:' + key.slice('hub-draft-'.length)]) continue;
        if (typeof value === 'string') localStorage.setItem(key, value);
      }
    }
    document.cookie = 'hub-storage=1; Path=/; Max-Age=315360000; SameSite=Strict';
  } catch {}

  const token = () => document.querySelector('meta[name="hub-token"]')?.content || '';
  const snapshot = () => {
    const entries = {};
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key === 'starport-dictation-v1') continue;
      if (key.startsWith('starport-draft-') || key.startsWith('hub-draft-') && key !== 'hub-draft-new' &&
          localStorage.getItem('starport-draft-meta:' + key.slice('hub-draft-'.length))) continue;
      entries[key] = localStorage.getItem(key);
    }
    return JSON.stringify(entries);
  };
  let saved = null, saving = false;
  async function save() {
    if (saving) return;
    let text;
    try { text = snapshot(); } catch { return; }
    if (text === saved) return;
    saving = true;
    try {
      if (typeof api === 'function') await api('/window-storage', 'PUT', JSON.parse(text));
      else if (!(await fetch('/api/window-storage', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token() }, body: text })).ok) return;
      saved = text;
    } catch {} finally { saving = false; }
  }
  // Closing the window: one last copy, within the size a closing page may still send.
  function saveOnClose() {
    let text;
    try { text = snapshot(); } catch { return; }
    if (text === saved || text.length > 60000) return;
    fetch('/api/window-storage', { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token() }, body: text }).catch(() => {});
    saved = text;
  }
  window.addEventListener('load', () => { setTimeout(save, 2000); setInterval(save, 15000); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
  window.addEventListener('pagehide', saveOnClose);

  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  const outside = href => {
    try {
      const url = new URL(href, location.href);
      return ['http:', 'https:'].includes(url.protocol) && url.origin !== location.origin ? url.href : null;
    } catch { return null; }
  };
  // On window, so a handler of the page that takes over a link click runs first and wins.
  function route(event) {
    if (!local || event.defaultPrevented || event.button !== (event.type === 'click' ? 0 : 1)) return;
    const link = event.target?.closest?.('a[href]');
    if (!link || link.hasAttribute('download')) return;
    const href = outside(link.getAttribute('href'));
    if (!href) return;
    event.preventDefault();
    const opened = typeof api === 'function' ? api('/open-external', 'POST', { url: href }) : Promise.reject(new Error('not ready'));
    opened.catch(() => window.open(href, '_blank', 'noopener'));
  }
  window.addEventListener('click', route);
  window.addEventListener('auxclick', route);
})();
