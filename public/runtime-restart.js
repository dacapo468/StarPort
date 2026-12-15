'use strict';

globalThis.StarportRuntime = (() => {
  if (document.querySelector('meta[name="starport-mobile-channel"]')?.content === '1') return null;
  const row = document.getElementById('settings-runtime-row');
  const statusText = document.getElementById('runtime-service-status');
  const button = document.getElementById('runtime-restart-btn');
  const forceButton = document.getElementById('runtime-force-restart-btn');
  const pill = document.getElementById('runtime-update-pill');
  const label = document.getElementById('runtime-update-label');
  if (!row || !statusText || !button || !forceButton || !pill || !label) return null;

  let status, identity, timer, inFlight, restartAt, timedOut, nextStatusCheck = 0;
  let started = false, unsupported = false, sending = false, requestedHere = false;
  let replacement = false, deferred = false, reloadTimer, revision = 0;
  let desktopReady = false;
  const paused = () => document.hidden || globalThis.StarportWorldDock?.coversMainView || globalThis.StarportWorldDock?.immersive;
  const restarting = () => status?.restart?.state === 'restarting' && status.restart.at !== timedOut;
  const waiting = () => status?.restart?.state === 'waiting-for-idle';

  function render() {
    const count = status?.busyCount || 0;
    const update = status?.updateAvailable;
    const state = restarting() ? 'restarting' : waiting() ? 'waiting' : update ? 'update' : '';
    let action = status?.busy ? '空闲后重启' : update ? '立即重启' : '重启星港';
    let description = unsupported ? '请先手动重启星港以加载新版后台。' :
      status?.restart?.state === 'error' ? '星港重启失败，请重试。' :
      update ? '新版已就绪' : status ? '运行中' : '正在检查星港服务…';
    let short = status?.busy ? '待更新' : '重启更新';
    if (state === 'restarting' || sending) {
      action = '正在重启…';
      description = action;
      short = '重启中…';
    } else if (state === 'waiting') {
      action = '等待空闲重启…';
      description = count ? '还有 {count} 个任务运行中，全部结束后自动重启。' : '等待空闲后自动重启';
      short = count ? '空闲后重启 · {count}' : '空闲后重启';
    }
    button.disabled = pill.disabled = sending || state === 'waiting' || state === 'restarting' || replacement;
    forceButton.disabled = sending || state === 'restarting' || replacement;
    button.textContent = t(action);
    forceButton.textContent = t('强制重启');
    statusText.textContent = t(description, { count });
    pill.hidden = !state || unsupported;
    pill.dataset.state = state;
    label.textContent = t(short, { count });
  }

  function reloadWhenReady() {
    if (!replacement || paused() || reloadTimer || (globalThis.__STARPORT_DESKTOP__?.managesRestart && !desktopReady)) return;
    if (!requestedHere && document.querySelector('dialog[open]')) {
      if (!deferred) {
        deferred = true;
        void refreshLocalToken().catch(() => {});
        toast('星港已更新，关闭弹窗后将自动刷新。');
      }
      return;
    }
    toast('星港已重新上线');
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      if (!paused() && (requestedHere || !document.querySelector('dialog[open]'))) location.reload();
      else reloadWhenReady();
    }, 450);
  }

  function observe(next) {
    if (!next?.startedAt && !next?.pid) return;
    if (identity && ['startedAt', 'pid'].some(key => identity[key] && next[key] && identity[key] !== next[key])) {
      replacement = true;
      clearTimeout(timer);
      render();
      reloadWhenReady();
    }
    identity = { pid: next.pid, startedAt: next.startedAt };
  }

  function apply(next) {
    if (!next?.restart || replacement) return;
    observe(next);
    if (replacement) return;
    const wasRestarting = restarting();
    status = next;
    unsupported = false;
    if (restarting() && !wasRestarting) {
      restartAt = Date.now();
      nextStatusCheck = restartAt + 2500;
    }
    if (next.restart.state === 'error' && requestedHere) {
      requestedHere = false;
      toast('星港重启失败，请重试。');
    }
    render();
  }

  async function health() {
    const response = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(1200) });
    if (!response.ok) return;
    const next = await response.json();
    if (next.app === 'harness-hub') observe(next);
  }

  function schedule() {
    clearTimeout(timer);
    if (!started || paused() || replacement) return;
    timer = setTimeout(refresh, restarting() ? 600 : waiting() ? 2500 : 30000);
  }

  function refresh() {
    clearTimeout(timer);
    if (!started || paused()) return;
    if (replacement) return reloadWhenReady();
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const currentRevision = revision;
      if (restarting()) {
        await health().catch(() => {});
        if (replacement || currentRevision !== revision) return;
        if (Date.now() - restartAt >= 45000) {
          timedOut = status.restart.at;
          requestedHere = false;
          render();
          toast('星港未在 45 秒内恢复，请重试。');
        } else if (Date.now() < nextStatusCheck) return;
        nextStatusCheck = Date.now() + 2500;
      }
      try {
        const next = await api('/runtime/status');
        if (currentRevision === revision) apply(next);
      } catch (error) {
        if (error.status !== 404 || currentRevision !== revision) return;
        unsupported = true;
        status = null;
        render();
        await health().catch(() => {});
      }
    })().finally(() => { inFlight = null; schedule(); });
    return inFlight;
  }

  function receive(next) {
    if (!started) return;
    revision++;
    apply(next);
    schedule();
  }

  async function restart(mode = 'auto') {
    if ((mode === 'force' ? forceButton : button).disabled) return;
    sending = requestedHere = true;
    revision++;
    render();
    try {
      const next = await api('/runtime/restart', 'POST', { mode });
      receive(next);
      if (next.mode === 'scheduled') {
        toast(next.busyCount ? '还有 {count} 个任务运行中，全部结束后自动重启。' : '等待空闲后自动重启', { count: next.busyCount });
      }
    } catch (error) {
      requestedHere = false;
      toast(error.status === 404 ? '请先手动重启星港以加载新版后台。' : '星港重启失败，请重试。');
    } finally {
      sending = false;
      render();
      schedule();
    }
  }

  function confirmForceRestart() {
    if (forceButton.disabled) return;
    if (unsupported) {
      toast('请先手动重启星港以加载新版后台。');
      return;
    }
    const count = status?.busyCount || 0;
    const title = t('强制重启星港？');
    const text = t(count > 0 ? '星港将立即中断 {count} 个运行中的任务并重启。未完成的进度会丢失。' :
      '星港将立即重启。任何正在运行的工作都会中断，未完成的进度会丢失。', { count });
    const ui = globalThis.StarportUI;
    if (ui?.confirmDialog) {
      ui.confirmDialog({
        title, text, confirm: t('强制重启'), danger: true,
        action: () => { ui.closeDialog?.(); return restart('force'); }
      });
    } else if (globalThis.confirm(`${title}\n\n${text}`)) return restart('force');
  }

  function start() {
    if (started) return;
    started = true;
    row.hidden = false;
    render();
    button.addEventListener('click', () => restart());
    pill.addEventListener('click', () => restart());
    forceButton.addEventListener('click', confirmForceRestart);
    document.addEventListener('visibilitychange', refresh);
    document.addEventListener('starport-world-coverage', refresh);
    document.addEventListener('starport-desktop-runtime-ready', () => {
      desktopReady = true;
      void health().then(reloadWhenReady).catch(() => {});
    });
    document.addEventListener('close', reloadWhenReady, true);
    refresh();
  }

  return { start, refresh, receive, render };
})();
