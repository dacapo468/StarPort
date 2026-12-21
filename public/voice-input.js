'use strict';

globalThis.StarportVoice = (() => {
  const settings = globalThis.StarportVoiceSettings;
  const { prefs, request, errorText, post } = settings;
  const input = $('#prompt'), mic = $('#voice-mic'), strip = $('#voice-strip');
  const meter = strip.querySelector('.voice-meter'), elapsed = $('#voice-time');
  const preview = $('#voice-preview'), label = $('#voice-state'), close = $('#voice-cancel');
  const revert = $('#voice-revert'), copy = $('#voice-copy'), retry = $('#voice-retry');
  const bars = Array.from({ length: 16 }, () => meter.appendChild(document.createElement('i')));
  const holdMs = 320;
  let session, result, pointer, keyboard, lastNative, retryKey;
  const composing = () => !!globalThis.StarportComposer?.isComposing?.();
  const stamp = () => ({ key: draftKey(), before: input.value, start: input.selectionStart, end: input.selectionEnd });
  const clock = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const toBase64 = pcm => {
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let data = '';
    for (let i = 0; i < bytes.length; i += 4096) data += String.fromCharCode(...bytes.subarray(i, i + 4096));
    return btoa(data);
  };
  const stillHere = s => session === s;
  const sameChat = s => draftKey() === s.key && !state.openingChat && !globalThis.StarportMobileOffline?.revoked;
  const status = text => { if (label.textContent !== text) label.textContent = text; };
  function show(text) {
    preview.hidden = !text;
    preview.textContent = text;
    preview.scrollTop = preview.scrollHeight;
  }
  function dismiss() {
    strip.hidden = true;
    retry.hidden = true;
    retryKey = null;
    strip.removeAttribute('data-permission');
    result = null;
    show('');
    status('');
  }
  function update(s) {
    if (!stillHere(s)) return;
    if (!s.external && !sameChat(s)) { cancel(s); return; }
    const seconds = s.began ? Math.floor(((s.ended || performance.now()) - s.began) / 1000) : 0;
    elapsed.textContent = clock(seconds);
    // The native panel has its own mode field. Keep the composer to a single line of status text.
    const mode = settings.modeLabel(s.mode || prefs);
    const message = !s.began ? settings.stageText(s.stage)
      : s.stopping ? t(s.mode.smart ? '正在整理…' : '正在转写…')
      : !s.online ? t('正在听 · 加载模型中…')
      : t(s.cloud ? '云端识别 · 录音中' : '正在听…');
    status(s.began && s.online && !s.stopping
      ? t(s.cloud ? '云端录音 · {mode}' : '正在听 · {mode}', { mode }) : message);
    if (s.native) post('progress', { id: s.native, text: s.partial.slice(-88), level: String(s.level),
      state: elapsed.textContent + '  ' + message, mode });
    if (s.began && !s.stopping && performance.now() - s.lastSample > 10000) fail(s, Error('voice_device'));
    else if (!s.stopping && seconds >= s.limit) void stop(s);
  }
  function complete(s) {
    if (!stillHere(s)) return;
    session = null;
    clearInterval(s.interval);
    clearTimeout(s.deadline);
    s.capture?.cancel();
    settings.permissionGuide(false);
    s.queue.length = 0;
    mic.setAttribute('aria-pressed', 'false');
    mic.disabled = false;
    settings.summary();
    dismiss();
  }
  function cancel(s, reason) {
    if (!s || !stillHere(s)) return;
    if (s.submitted) void request('cancel', { id: s.id }).catch(() => {});
    if (s.native) post('cancel', { id: s.native, text: reason || '' });
    complete(s);
  }
  function fail(s, error) {
    if (!stillHere(s)) return;
    const message = errorText(error);
    cancel(s, message);
    if (s.external) return;
    if (['voice_setup', 'voice_integrity', 'voice_target'].includes(error?.message)) settings.open(error);
    else if (s.stage || ['voice_device', 'voice_audio'].includes(error?.message)) {
      retryKey = s.key;
      meter.hidden = elapsed.hidden = revert.hidden = copy.hidden = true;
      close.setAttribute('aria-label', t('关闭'));
      strip.hidden = retry.hidden = false;
      status(message);
    } else toast(message);
  }

  // Commit just once. Never rewrite other draft edits, even if the IME or an
  // incoming sync updates the field between key-up and the final result.
  function insert(anchor, text) {
    if (!sameChat(anchor) || composing() || input.disabled || input.readOnly ||
        input.value !== anchor.before || document.querySelector('dialog[open]')) return false;
    const { start, end, before } = anchor;
    if (input.maxLength > 0 && before.length - end + start + text.length > input.maxLength) return false;
    const expected = before.slice(0, start) + text + before.slice(end);
    const focus = document.activeElement;
    const safeFocus = !focus || focus === document.body || focus === input || focus === mic || strip.contains(focus);
    if (safeFocus && !matchMedia('(pointer: coarse)').matches) {
      input.focus({ preventScroll: true });
      if (composing() || input.value !== before || !sameChat(anchor)) return false;
      input.setSelectionRange(start, end);
      // Use the native undo stack where available, like prompt snippets.
      try { document.execCommand('insertText', false, text); } catch {}
    }
    if (input.value === before && expected !== before) {
      input.setRangeText(text, start, end, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (input.value !== expected) return false;
    input.setSelectionRange(start + text.length, start + text.length);
    input.scrollTop = input.scrollHeight;
    return true;
  }
  function review(r) {
    result = r;
    strip.hidden = false;
    meter.hidden = elapsed.hidden = true;
    const original = r.value === r.original;
    revert.hidden = r.text === r.original;
    revert.textContent = t(original ? '使用整理稿' : '恢复原文');
    copy.hidden = r.inserted;
    close.setAttribute('aria-label', t('关闭'));
    status(r.inserted ? t(original ? '已恢复原文' : r.fallback ? '已改用本地整理' : '已整理')
      : r.message || t('草稿已变化，听写结果未插入。'));
    show(r.inserted ? '' : r.value);
  }
  function deliver(s, packet) {
    if (!stillHere(s)) return;
    if (!packet?.text?.trim()) { fail(s, Error('voice_empty')); return; }
    complete(s);
    const { text, original, editor } = packet;
    if (s.native) {
      if (s.external) {
        // Only the desktop host that received the real hotkey knows the target.
        lastNative = { id: s.native, text, original };
        post('result', { id: s.native, text, original });
        return;
      }
      post('cancel', { id: s.native });
    }
    if (!sameChat(s)) return;
    const inserted = !s.changed && insert(s, text);
    if (!inserted || original !== text) {
      const tooLong = input.maxLength > 0 && s.before.length - s.end + s.start + text.length > input.maxLength;
      review({ key: s.key, text, original, value: text, inserted, fallback: editor === 'fallback',
        message: tooLong ? errorText('voice_long') : '', start: s.start, before: input.value });
    } else if (editor === 'fallback') toast(t('模型未返回可用结果，已改用本地整理。'));
  }
  revert.onclick = () => {
    const r = result;
    if (!r || r.key !== draftKey()) { dismiss(); return; }
    const next = r.value === r.original ? r.text : r.original;
    result = null;
    const inserted = r.inserted && insert({ ...r, end: r.start + r.value.length }, next);
    review({ ...r, value: next, inserted, before: input.value });
  };
  copy.onclick = async () => {
    if (!result) return;
    try { await navigator.clipboard.writeText(result.value); toast(t('已复制')); }
    catch { toast(t('请选中文字后手动复制。')); }
  };
  input.addEventListener('input', () => {
    if (session && !session.external) session.changed = true;
    if (result?.inserted) dismiss();
  });

  // One request at a time. If the engine is cold or a mobile link is slow,
  // retain the opening words in RAM and drain up to two seconds per request.
  async function pump(s) {
    if (!stillHere(s) || s.draining || !s.online) return;
    s.draining = true;
    try {
      while (stillHere(s) && (s.queued >= 3200 || s.flushed && s.queued)) {
        const length = Math.min(s.queued, 32000);
        const data = new Int16Array(length);
        let offset = 0;
        while (offset < length) {
          const frame = s.queue[0], count = Math.min(frame.length, length - offset);
          data.set(frame.subarray(0, count), offset);
          if (count === frame.length) s.queue.shift();
          else s.queue[0] = frame.subarray(count);
          offset += count;
        }
        s.queued -= length;
        const { partial } = await request('audio', { id: s.id, seq: s.seq++, pcm: toBase64(data) });
        if (stillHere(s) && partial !== s.partial) {
          s.partial = partial;
          if (!s.external) show(partial);
        }
      }
      if (stillHere(s) && s.flushed) {
        const packet = await request('finish', { id: s.id, seq: s.seq, ...s.mode });
        deliver(s, packet);
      }
    } catch (e) { fail(s, e); }
    finally { s.draining = false; }
  }
  function samples(s, frame) {
    if (!stillHere(s) || s.flushed) return;
    s.lastSample = performance.now();
    if (s.queued > 16000 * 45) { fail(s, Error('voice_slow')); return; }
    const capped = frame.subarray(0, Math.max(0, s.limit * 16000 - s.samples));
    if (capped.length) {
      let sum = 0;
      for (const sample of capped) sum += (sample / 32768) ** 2;
      s.level = Math.min(1, Math.sqrt(sum / capped.length) * 7);
      s.levels.push(s.level);
      s.levels.shift();
      for (let i = 0; i < bars.length; i++) bars[i].style.height = (3 + Math.round(s.levels[i] * 16)) + 'px';
      s.samples += capped.length;
      s.queued += capped.length;
      s.queue.push(capped);
      void pump(s);
    }
    if (s.samples >= s.limit * 16000) void stop(s);
  }
  async function stop(s) {
    if (!s || !stillHere(s) || s.stopping) return;
    if (!s.began) { cancel(s); return; }
    s.stopping = true;
    s.ended = performance.now();
    mic.disabled = true;
    update(s);
    clearTimeout(s.deadline);
    s.deadline = setTimeout(() => fail(s, Error('voice_slow')), 70000);
    try {
      await s.capture.stop();
      s.flushed = true;
      void pump(s);
    } catch (error) { fail(s, error); }
  }
  async function startRecognition(s) {
    if (!stillHere(s)) return;
    clearTimeout(s.deadline);
    settings.permissionGuide(false);
    strip.removeAttribute('data-permission');
    s.stage = '';
    s.lastSample = s.began = performance.now();
    if (!s.external) {
      meter.hidden = elapsed.hidden = false;
      mic.title = t('结束听写');
      mic.setAttribute('aria-label', mic.title);
    }
    update(s);
    if (!stillHere(s)) return;
    // Waiting for a permission decision must not consume the engine's idle
    // timeout. Audio is buffered locally until the model is ready.
    s.submitted = true;
    try {
      await request('start', { id: s.id, source: prefs.source, custom: prefs.custom, cloudConsent: s.cloud });
      if (!stillHere(s)) return;
      s.online = true;
      update(s);
      void pump(s);
    } catch (error) { fail(s, error); }
  }
  async function begin(native = '', external = false) {
    if (session || document.querySelector('dialog[open]') || !external &&
        (composing() || state.openingChat || input.disabled || input.readOnly)) {
      if (native) post('cancel', { id: native });
      if (composing()) toast(errorText('voice_input'));
      return;
    }
    if (!globalThis.isSecureContext || !globalThis.crypto?.randomUUID) {
      if (native) post('cancel', { id: native, text: errorText('voice_insecure') });
      else toast(errorText('voice_insecure'));
      return;
    }
    dismiss();
    const s = session = { ...stamp(), id: crypto.randomUUID(), native, external, seq: 0, queue: [], queued: 0,
      samples: 0, partial: '', levels: Array(bars.length).fill(0), level: 0, limit: 600 };
    if (!external) {
      strip.hidden = false;
      meter.hidden = elapsed.hidden = copy.hidden = revert.hidden = true;
      close.setAttribute('aria-label', t('取消听写'));
      for (const bar of bars) bar.style.height = '';
      mic.title = t('取消听写');
      mic.setAttribute('aria-label', mic.title);
      mic.setAttribute('aria-pressed', 'true');
    }
    update(s);
    s.interval = setInterval(() => update(s), 160);
    s.deadline = setTimeout(() => fail(s, Error('voice_slow')), 15000);
    try {
      // Reuse a known ready configuration to open the device in the gesture
      // itself. The server still checks the current plugin and model on start.
      const data = settings.ready() ? settings.status : await settings.check();
      if (!stillHere(s)) return;
      if (!settings.ready()) {
        cancel(s, errorText('voice_setup'));
        if (!external) settings.open();
        return;
      }
      if (external) {
        // A permission prompt in a minimized window cannot be answered
        // without leaving the field that received the global shortcut.
        const permission = await StarportVoiceCapture.microphonePermission();
        if (!stillHere(s)) return;
        if (permission && permission.state !== 'granted') throw Error('voice_global_permission');
      } else if (!sameChat(s)) { cancel(s); return; }
      s.limit = data.limit;
      s.cloud = prefs.source === 'cloud';
      // A first status check can enable cleanup. Keep the chosen mode and
      // destination fixed once capture starts, including for global shortcuts.
      s.mode = { smart: prefs.smart === true, target: prefs.smart ? prefs.target : '' };
      clearTimeout(s.deadline);
      s.capture = StarportVoiceCapture.record({
        onStage(stage) {
          if (!stillHere(s)) return;
          s.stage = stage;
          const prompt = stage === 'permission' && !s.external;
          strip.toggleAttribute('data-permission', prompt);
          settings.permissionGuide(prompt);
          if (stage === 'audio') s.deadline = setTimeout(() => fail(s, Error('voice_audio')), 8000);
          update(s);
        },
        onReady: () => { void startRecognition(s); },
        onSamples: frame => samples(s, frame),
        onFailure: error => fail(s, error),
      });
    } catch (error) { fail(s, error); }
  }
  function toggle() {
    if (session) void stop(session);
    else void begin();
  }
  function press(time) {
    if (session) { void stop(session); return; }
    void begin();
    if (session) return { time, session };
  }
  function release(press, time) {
    // The audio device can take hundreds of milliseconds to initialize.
    // Use event timestamps, not the time the UI thread gets to run a handler.
    if (press && time - press.time >= holdMs) void stop(press.session);
  }

  mic.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || pointer) return;
    event.preventDefault();
    mic.setPointerCapture(event.pointerId);
    pointer = { id: event.pointerId, press: press(event.timeStamp) };
  });
  mic.addEventListener('pointerup', event => {
    if (pointer?.id !== event.pointerId) return;
    release(pointer.press, event.timeStamp);
    pointer = null;
  });
  const lost = event => {
    if (pointer?.id !== event.pointerId) return;
    cancel(pointer.press?.session);
    pointer = null;
  };
  mic.addEventListener('pointercancel', lost);
  mic.addEventListener('lostpointercapture', lost);
  mic.addEventListener('click', e => { if (!e.detail && !e.pointerType) toggle(); });
  mic.addEventListener('contextmenu', e => { e.preventDefault(); if (!session) settings.open(); });
  window.addEventListener('starport-language-changed', () => { if (session) update(session); });
  retry.onclick = () => { if (retryKey === draftKey()) void begin(); else dismiss(); };
  close.onclick = () => session ? cancel(session) : dismiss();
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || composing() || event.defaultPrevented) return;
    if (event.key === 'Escape' && (session || !retry.hidden && !document.querySelector('dialog[open]'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (session) cancel(session);
      else dismiss();
      return;
    }
    if (event.target === input && event.key === 'Enter' && session && !event.shiftKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (settings.registered || event.metaKey || !event.ctrlKey || event.altKey === event.shiftKey ||
        !/^Key[A-Z]$/.test(event.code) || document.querySelector('dialog[open]')) return;
    if (prefs.shortcut !== 'Ctrl+' + (event.altKey ? 'Alt+' : 'Shift+') + event.code.slice(-1)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat && !keyboard) keyboard = { code: event.code, press: press(event.timeStamp) };
  }, true);
  window.addEventListener('keyup', event => {
    if (keyboard && keyboard.code === event.code) {
      release(keyboard.press, event.timeStamp);
      keyboard = null;
    }
  }, true);
  window.addEventListener('blur', () => {
    if (keyboard?.press) cancel(keyboard.press.session);
    keyboard = null;
  });
  window.addEventListener('pagehide', () => { cancel(session); dismiss(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !session?.external) cancel(session);
  });

  settings.desktop?.addEventListener?.('message', ({ data }) => {
    if (data?.channel !== 'starport-voice') return;
    if (data.type === 'registered') settings.registration(data);
    if (data.type === 'start') {
      if (!settings.registered || session) {
        post('cancel', { id: data.id });
        if (settings.registered && session && !session.native) void stop(session);
      }
      else void begin(data.id, !!data.external);
    }
    if (data.type === 'stop' && session?.native === data.id) void stop(session);
    if (data.type === 'cancel' && session?.native === data.id) cancel(session);
    if (data.type === 'delivered' && lastNative?.id === data.id) {
      if (!session && (!data.ok || lastNative.original !== lastNative.text)) {
        review({ ...lastNative, key: draftKey(), value: lastNative.text, inserted: false,
          message: t(data.ok ? '已向其他窗口输入整理稿，可在这里查看原文。' : '请检查其他窗口，可在这里复制听写结果。') });
      }
      lastNative = null;
    }
  });
  mic.hidden = false;
  settings.init();
  return {
    beginFromSettings() { if (settings.ready() && settings.prefs.source === 'offline') void begin(); },
    get busy() { return !!session && !session.external; },
    get recording() { return !!session; },
    cancel() { cancel(session); },
    onDraftChange(key) {
      if (session && !session.external && session.key !== key) cancel(session);
      if (result && result.key !== key || !retry.hidden && retryKey !== key) dismiss();
    },
  };
})();
