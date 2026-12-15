'use strict';

(() => {
  const reloadKey = 'starport-boot-reload-at';
  let started = false;
  let ready = false;
  let fatal = false;
  let graceElapsed = false;
  let firstError = '';
  let timer;

  function reportError(error, { fatal: unrecoverable = false } = {}) {
    if (ready) return;
    const message = String(error?.message || error || '');
    if (unrecoverable || !firstError) firstError = message.slice(0, 240);
    fatal ||= unrecoverable;
    if (graceElapsed) check();
  }

  function onError(event) {
    if (event.target?.tagName === 'SCRIPT') {
      const path = new URL(event.target.src, location.href).pathname;
      reportError('Script failed to load: ' + path);
    } else if (event.error || event.message) reportError(event.error || event.message);
  }
  const onRejection = event => reportError(event.reason);
  window.addEventListener('error', onError, true);
  window.addEventListener('unhandledrejection', onRejection);

  function check() {
    if (ready || (started && !fatal) || globalThis.StarportMobileOffline?.revoked ||
        document.querySelector('#mobile-auth-banner:not([hidden])') ||
        document.getElementById('starport-boot-recovery')) return;
    let reload = false;
    try {
      if (Date.now() - Number(sessionStorage.getItem(reloadKey)) >= 60000) {
        sessionStorage.setItem(reloadKey, String(Date.now()));
        reload = true;
      }
    } catch {
      // Without storage there is no reliable way to bound reloads across navigations.
    }
    if (reload) {
      location.reload();
      return;
    }

    let language;
    try { language = localStorage.getItem('starport-language'); } catch {}
    const zh = /^zh\b/i.test(language || navigator.language || document.documentElement.lang);
    const card = document.createElement('section');
    card.id = 'starport-boot-recovery';
    card.className = 'workbench-recovery';
    card.setAttribute('role', 'alert');
    const message = document.createElement('p');
    message.textContent = zh
      ? '界面脚本启动异常。你的本地对话记录仍在数据库中，未丢失。'
      : 'The workbench could not start. Your local conversations are still in the database.';
    const details = document.createElement('small');
    details.textContent = firstError || (zh ? '工作台未能启动。' : 'Startup did not begin.');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = zh ? '重新加载界面' : 'Reload workbench';
    button.addEventListener('click', () => location.reload());
    card.append(message, details, button);
    const groups = document.getElementById('groups');
    const bounds = groups?.getBoundingClientRect();
    const sidebarVisible = bounds?.width > 0 && bounds.left < innerWidth && bounds.right > 0;
    (sidebarVisible ? groups : document.querySelector('.app-shell') || document.body).prepend(card);
  }

  globalThis.StarportBootGuard = {
    markStarted() { started = true; },
    markReady() {
      ready = true;
      clearTimeout(timer);
      window.removeEventListener('error', onError, true);
      window.removeEventListener('unhandledrejection', onRejection);
      document.getElementById('starport-boot-recovery')?.remove();
    },
    reportError
  };
  document.addEventListener('DOMContentLoaded', () => {
    if (ready) return;
    timer = setTimeout(() => {
      graceElapsed = true;
      check();
    }, 5000);
  }, { once: true });
})();
