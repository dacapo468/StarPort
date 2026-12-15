'use strict';
// Task-finished notifications, page side. The server decides when to notify
// (src/notifications.mjs). This page tells it whether it is in front and which
// chat it shows, opens the chat a popup was clicked for, and owns the
// do-not-disturb bell and the 通知 settings. Without the native Windows popup
// the page shows a browser notification instead.
globalThis.StarportNotifications = (() => {
  const t = (...args) => globalThis.StarportI18n.t(...args);
  const $ = selector => document.querySelector(selector);
  const client = 'p' + String(crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
  let status = { enabled: true, sound: true, native: true }, sent = '', timer = null, playing = null;
  const pendingSounds = new Set(), seen = new Set(), toneRows = document.querySelectorAll('[data-notify-kind]');

  // app.js owns state, coverOpen and api(); before it has run there is nothing to report.
  function snapshot() {
    return {
      client,
      focused: document.hasFocus(),
      visible: document.visibilityState === 'visible',
      chatId: coverOpen ? null : state.chat?.id || null,
      theme: globalThis.StarportTheme?.theme,
      language: globalThis.StarportI18n.language
    };
  }
  function report(now = false) {
    clearTimeout(timer);
    timer = setTimeout(send, now === true ? 0 : 150);
  }
  async function send() {
    let data;
    try { data = snapshot(); } catch { return; }
    const key = JSON.stringify(data);
    if (key === sent) return;
    sent = key;
    try { await api('/presence', 'POST', data); } catch { sent = ''; }
  }

  function listen(events) {
    events.addEventListener('open', () => { sent = ''; report(true); });
    events.addEventListener('notifications', event => { try { apply(JSON.parse(event.data)); } catch {} });
    events.addEventListener('notification-open', event => { try { show(JSON.parse(event.data).chatId); } catch {} });
    events.addEventListener('notification', event => { try { browser(JSON.parse(event.data)); } catch {} });
  }
  // The chat a popup was clicked for. A chat finished in another window may be new here.
  async function show(chatId) {
    if (!chatId) return;
    try {
      if (!state.chats.some(chat => chat.id === chatId)) await refresh();
      await openChat(chatId);
      report(true);
    } catch (error) {
      toast(error.message);
    }
  }
  // Called once on boot: the saved settings, and a chat to open if this window was started from a popup.
  async function boot() {
    try {
      const data = await api('/notifications');
      apply(data);
      return data.open || null;
    } catch {
      return null;
    }
  }

  function apply(next) {
    status = { ...status, ...next };
    const selected = playing && status.sounds?.tones[playing.kind];
    if (playing && (!status.enabled || !status.sound || selected && selected.revision !== playing.revision)) stopSound();
    render();
  }
  async function update(change) {
    const before = status;
    apply(change);
    try {
      apply(await api('/notifications', 'PUT', change));
      return true;
    } catch (error) {
      apply(before);
      toast(error.message);
      return false;
    }
  }
  async function toggle() {
    const enabled = !status.enabled;
    if (await update({ enabled })) toast(enabled ? '已恢复通知' : '已开启勿扰模式：任务完成时不再提醒');
  }
  async function test() {
    const button = $('#notify-test');
    button.disabled = true;
    try {
      if (!status.native && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
      await api('/notifications/test', 'POST', { chatId: state.chat?.id || null, client });
    } catch (error) {
      toast(error.message);
    } finally {
      setTimeout(() => { button.disabled = false; }, 1200);
    }
  }

  function stopSound() {
    if (!playing) return;
    const { audio } = playing;
    playing = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  async function playSound(kind, revision) {
    stopSound();
    const query = new URLSearchParams({ kind });
    if (revision) query.set('v', revision);
    const audio = new Audio('/api/notifications/sound?' + query);
    playing = { audio, kind, revision };
    const release = () => { if (playing?.audio === audio) stopSound(); };
    audio.addEventListener('ended', release, { once: true });
    try { await audio.play(); }
    catch (error) {
      const current = playing?.audio === audio;
      release();
      if (current) throw error;
    }
  }

  function renderSounds() {
    const quiet = !status.enabled || !status.sound;
    for (const row of toneRows) {
      const kind = row.dataset.notifyKind, tone = status.sounds?.tones[kind], busy = pendingSounds.has(kind);
      const select = row.querySelector('select'), preview = row.querySelector('[data-notify-preview]');
      const custom = row.querySelector('[data-notify-custom]'), filename = row.querySelector('[data-notify-filename]');
      select.disabled = row.querySelector('[data-notify-upload]').disabled = !tone || busy;
      preview.disabled = !tone || busy || quiet;
      preview.title = quiet ? t('开启通知和提示音后可试听') : '';
      row.querySelector('[data-notify-remove]').disabled = busy;
      custom.hidden = !tone?.custom;
      if (!tone) continue;
      const options = status.sounds.presets.map(({ id, label }) => new Option(t(label), id));
      if (tone.custom) options.push(new Option(t('自定义音频'), 'custom'));
      select.replaceChildren(...options);
      select.value = tone.useCustom ? 'custom' : tone.preset;
      filename.textContent = filename.title = tone.custom?.name || '';
    }
  }

  async function changeSound(kind, method, data) {
    if (pendingSounds.has(kind)) return;
    pendingSounds.add(kind);
    renderSounds();
    try {
      const payload = typeof data === 'function' ? await data() : data;
      apply(await api('/notifications/sound/' + kind, method, payload));
    } catch (error) { toast(error.message); }
    finally {
      pendingSounds.delete(kind);
      renderSounds();
    }
  }

  async function previewSound(kind) {
    const revision = status.sounds?.tones[kind]?.revision;
    if (!status.enabled || !status.sound || !revision || pendingSounds.has(kind)) return;
    try {
      if (status.native && !$('meta[name="starport-mobile-channel"]')) {
        const result = await api('/notifications/sound/' + kind + '/preview', 'POST', { revision });
        if (result.native || !status.enabled || !status.sound) return;
      }
      await playSound(kind, revision);
    } catch (error) { toast(error instanceof DOMException ? '无法播放提示音' : error.message); }
  }

  function readAudio(file) {
    if (!file.size) throw new Error('音频文件为空');
    if (file.size > status.sounds.maxBytes) throw new Error('音频文件不能超过 2 MB');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ filename: file.name, dataBase64: String(reader.result).split(',')[1] });
      reader.onerror = () => reject(new Error('无法读取音频文件'));
      reader.readAsDataURL(file);
    });
  }

  function render() {
    const quiet = !status.enabled, bell = $('#notify-toggle');
    if (bell) {
      bell.setAttribute('aria-pressed', String(quiet));
      bell.classList.toggle('quiet', quiet);
      bell.title = t(quiet ? '勿扰模式已开启 · 点一下恢复通知' : '任务完成时提醒你 · 点一下开启勿扰');
    }
    const enabled = $('#notify-enabled'), sound = $('#notify-sound');
    enabled?.setAttribute('aria-checked', String(status.enabled));
    if (sound) {
      sound.setAttribute('aria-checked', String(status.sound));
      sound.disabled = quiet;
      sound.closest('.settings-row')?.classList.toggle('settings-row-off', quiet);
    }
    renderSounds();
    const note = $('#notify-browser');
    if (!note) return;
    note.hidden = status.native;
    if (status.native) return;
    const permission = 'Notification' in window ? Notification.permission : 'unsupported';
    note.textContent = t({
      granted: '这台设备上由浏览器弹出提醒。',
      denied: '浏览器拒绝了通知，只在星港页面里提示。可以在浏览器的网站设置里重新允许。',
      unsupported: '这个浏览器不支持系统通知，只在星港页面里提示。',
      default: '这台设备上由浏览器弹出提醒，第一次需要允许通知。'
    }[permission]);
    if (permission === 'default') {
      const allow = document.createElement('button');
      allow.type = 'button';
      allow.className = 'text-button';
      allow.textContent = t('允许通知');
      allow.onclick = () => Notification.requestPermission().then(render);
      note.append(' ', allow);
    }
  }

  // Off Windows: the same popup content as a browser notification.
  function browser(item) {
    if (!item.id || seen.has(item.id)) return;
    seen.add(item.id);
    if (seen.size > 256) seen.delete(seen.values().next().value);
    if (item.native || !status.enabled) return;
    if (item.sound && status.sound) playSound(item.soundKind || item.tone, item.soundRevision).catch(() => {});
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      if (document.visibilityState === 'visible') toast([item.title, item.state].filter(Boolean).join(' · '));
      return;
    }
    const note = new Notification(item.title || item.source, { body: [item.state, item.body].filter(Boolean).join(' · '), tag: item.id, icon: '/icon.svg', silent: true });
    note.onclick = () => { window.focus(); note.close(); show(item.chatId); };
    setTimeout(() => note.close(), 10000);
  }

  $('#notify-toggle')?.addEventListener('click', toggle);
  $('#notify-enabled')?.addEventListener('click', () => update({ enabled: !status.enabled }));
  $('#notify-sound')?.addEventListener('click', () => update({ sound: !status.sound }));
  $('#notify-test')?.addEventListener('click', test);
  for (const row of toneRows) {
    const kind = row.dataset.notifyKind, input = row.querySelector('[data-notify-file]');
    row.querySelector('select').addEventListener('change', event => changeSound(kind, 'PUT', { preset: event.target.value }));
    row.querySelector('[data-notify-preview]').addEventListener('click', () => previewSound(kind));
    row.querySelector('[data-notify-upload]').addEventListener('click', () => input.click());
    row.querySelector('[data-notify-remove]').addEventListener('click', () => changeSound(kind, 'DELETE'));
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = '';
      if (file) void changeSound(kind, 'POST', () => readAudio(file));
    });
  }
  window.addEventListener('focus', () => report(true));
  window.addEventListener('blur', () => report(true));
  document.addEventListener('visibilitychange', () => report(true));
  // Chat, cover, theme and language changes are picked up here; only changes are sent.
  setInterval(report, 2000);

  return { client, listen, report, boot, render, show, get status() { return status; } };
})();
