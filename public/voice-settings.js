'use strict';

globalThis.StarportVoiceSettings = (() => {
  const storageKey = 'starport-dictation-v1';
  // null means no mode was chosen yet. Saving an unrelated preference during
  // installation must not turn the temporary verbatim state into an opt-out.
  const defaults = { smart: null, source: 'offline', shortcut: 'Ctrl+Alt+M', global: false, custom: '', target: '' };
  const validShortcut = /^Ctrl\+(?:Alt|Shift)\+[A-Z]$/;
  const reserved = new Set(['Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+W', 'Ctrl+Shift+Q']);
  const modal = $('#voice-dialog');
  const mic = $('#voice-mic');
  const host = window === window.top && window.__STARPORT_DESKTOP__ && window.chrome?.webview;
  const desktop = window.__STARPORT_DESKTOP__?.globalDictation && host;
  const read = () => {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    const value = { ...defaults };
    if (!saved || typeof saved !== 'object') return value;
    if (validShortcut.test(saved.shortcut) && !reserved.has(saved.shortcut)) value.shortcut = saved.shortcut;
    if (typeof saved.smart === 'boolean') value.smart = saved.smart;
    value.global = saved.global === true && !!desktop;
    if (typeof saved.custom === 'string') value.custom = saved.custom.slice(0, 3000);
    if (typeof saved.target === 'string' && /^[a-f0-9]{64}$/.test(saved.target)) value.target = saved.target;
    if (saved.source === 'cloud') value.source = 'cloud';
    return value;
  };
  const saved = read();
  const prefs = { ...saved };
  const control = id => $('#voice-' + id);
  const permissionTip = control('permission');
  let status, timer, picking = false, installing = false, revision = 0, removePending = false;
  let permissionCheck, editorsLoaded = false, setupInDialog = false, dialogEpoch = 0;
  let registered = false, pendingRegistration = '';
  const request = (action, data = {}) => api('/voice/' + action, 'POST', data);
  const offlineReady = () => !!(status?.active && status.model?.ready && status.model.supported !== false &&
    !status.model.phase && !status.model.error);
  const ready = () => prefs.source === 'cloud' ? status?.cloud : offlineReady();
  const canBegin = () => setupInDialog && prefs.source === 'offline' && offlineReady() && !installing &&
    !permissionCheck && !status?.recording && !globalThis.StarportVoice?.recording;
  const errorMessages = {
    voice_integrity: '语音文件校验失败，请移除模型后重新安装。',
    voice_setup: '请先安装离线语音输入和识别模型。',
    voice_download: '下载未完成，请检查网络后重试。',
    voice_busy: '另一段听写正在进行，请先结束。',
    voice_engine: '识别进程已停止，请重试或重新安装模型。',
    voice_catalog: '当前工坊目录中没有离线语音输入，请稍后刷新工坊或更新星港。',
    voice_expired: '听写已结束，请重新开始。',
    voice_cloud: '云端识别失败，请检查密钥和网络，或切换到本机识别。',
    voice_target: '整理档位已变更，请重新选择。',
    voice_insecure: '此窗口不能使用麦克风，请使用桌面版或 HTTPS 连接。',
    voice_device: '麦克风不可用，请检查设备和系统权限。',
    voice_permission_timeout: '尚未确认麦克风权限。请重试并在权限提示中点「允许」。',
    voice_global_permission: '请回到星港，点麦克风并允许使用后重试。',
    voice_open: '麦克风未能启动，请检查系统输入设备或关闭占用它的应用。',
    voice_audio: '音频处理失败，请重试。',
    voice_empty: '没有听清，请靠近麦克风再试一次。',
    voice_input: '请先完成输入法组字，再开始听写。',
    voice_frame: '音频未完整传送，请检查连接后重试。',
    voice_desktop: '请在电脑端设置语音输入。',
    voice_limit: '单次听写最长 10 分钟。',
    voice_key: '该快捷键已被占用，全局听写未开启，请换一个组合。',
    voice_slow: '连接中断，请检查网络后重新听写。',
    voice_long: '输入框剩余空间不足，可以复制听写结果。',
    voice_unavailable: '请先在电脑端安装离线语音输入和模型。',
    voice_unsupported: '这台电脑暂不支持离线语音识别。',
  };
  function errorText(error) {
    if (['NotAllowedError', 'SecurityError'].includes(error?.name)) return t('未获麦克风权限，请允许星港使用麦克风后重试。');
    if (error?.name === 'NotFoundError') return t('没有找到麦克风，请连接后重试。');
    if (['NotReadableError', 'AbortError'].includes(error?.name)) return t(errorMessages.voice_open);
    const code = error?.message || error;
    if (['当前代理配置不受支持，请检查代理后重试。', '代理认证失败，请检查代理后重试。',
      '无法连接代理，请检查代理后重试。'].includes(code)) return t(code);
    return t(Object.hasOwn(errorMessages, code) ? errorMessages[code] : '语音输入暂时不可用，请检查连接后重试。');
  }
  function stageText(stage) {
    if (stage === 'permission') return t(host ? '请在窗口左上角点「允许」使用麦克风' : '请在权限提示中点「允许」使用麦克风');
    if (stage === 'opening') return t('正在打开麦克风…');
    if (stage === 'audio') return t('正在启动音频处理…');
    return t('正在检查语音组件…');
  }
  function placePermissionGuide() {
    // WebView2 zooms the page but keeps its permission bubble in window units.
    const scale = window.outerWidth ? window.innerWidth / window.outerWidth : 1;
    permissionTip.style.setProperty('--voice-prompt-edge', Math.round(232 * scale) + 'px');
  }
  function permissionGuide(show) {
    // Only the Windows desktop host has a known location for the prompt.
    if (!host || permissionTip.hidden === !show) return;
    if (show) {
      placePermissionGuide();
      permissionTip.hidden = false;
      permissionTip.showPopover?.();
      window.addEventListener('resize', placePermissionGuide);
    } else {
      window.removeEventListener('resize', placePermissionGuide);
      permissionTip.hidePopover?.();
      permissionTip.hidden = true;
    }
  }
  function alert(message = '') {
    control('alert').textContent = message;
    control('alert').hidden = !message;
  }
  function save(changes = prefs) {
    Object.assign(saved, changes);
    try {
      const stored = { ...saved };
      if (!desktop) delete stored.global;
      localStorage.setItem(storageKey, JSON.stringify(stored));
    }
    catch { alert(t('语音偏好仅在本次打开期间有效。')); }
    summary();
  }
  function enableDefaultCleanup() {
    if (saved.smart !== null || !offlineReady()) return;
    // A second window may have saved a choice while this one was downloading.
    const { smart, target } = read();
    if (smart !== null) {
      Object.assign(saved, { smart, target });
      if (prefs.smart === null) Object.assign(prefs, { smart, target });
      summary();
      return;
    }
    // Installation is independent of the open dialog. Save only the local
    // default, leaving an unconfirmed mode or model in the dialog untouched.
    const local = { smart: true, target: '' };
    if (prefs.smart === null) Object.assign(prefs, local);
    save(local);
  }
  const modeLabel = mode => t(mode.smart ? mode.target ? '智能整理（AI）' : '智能整理' : '原文听写');
  function summary() {
    const name = modeLabel(saved);
    const model = status?.model;
    const engine = !status ? '正在检查语音组件…' :
      saved.source === 'cloud' && status.cloud ? '云端语音识别' :
      model?.error ? '安装失败' : model?.phase === 'download' ? '下载中' : model?.phase ? '校验中' :
      offlineReady() ? '本机识别已就绪' : status.installed && !status.active ? '已停用' : '未安装 · 首次需下载';
    control('summary').textContent = [t(engine), name, saved.shortcut].join(' · ');
    if (!globalThis.StarportVoice?.busy) {
      mic.title = t('点击或按住听写 · {mode} · {key} · 右键设置', { mode: name, key: saved.shortcut });
      mic.setAttribute('aria-label', t('语音输入') + ' · ' + name);
    }
  }
  function post(value, fields) {
    desktop?.postMessage?.({ channel: 'starport-window', action: 'voice', value, ...fields });
  }
  function register() {
    if (!desktop) return;
    registered = false;
    pendingRegistration = crypto.randomUUID();
    post('register', { id: pendingRegistration, key: prefs.global ? prefs.shortcut : '',
      language: i18n.language, theme: document.documentElement.dataset.theme });
  }
  function registration(message) {
    if (message.id !== pendingRegistration) return;
    registered = !!message.ok && prefs.global;
    if (!message.ok && prefs.global) {
      prefs.global = false;
      save({ global: false });
      if (modal.open) alert(errorText('voice_key'));
      else toast(errorText('voice_key'));
    }
    controls();
  }
  function controls() {
    const mobile = status?.mobile || !!window.StarportMobileOffline;
    for (const button of modal.querySelectorAll('[data-voice-kind]')) {
      button.setAttribute('aria-pressed', String((button.dataset.voiceKind === 'smart') === !!prefs.smart));
    }
    control('kind-note').textContent = t(prefs.smart ? '去除明显的口头禅和重复，保留推敲过程和条件。可恢复原文。'
      : prefs.smart === null && !ready() && !mobile ? '离线识别就绪后会自动启用智能整理。手动选择的模式会保留。'
      : '保留原话并补标点。听写完成后只插入文字，由你发送。');
    const editor = control('editor');
    control('editor-row').hidden = mobile;
    editor.disabled = !prefs.smart || !editorsLoaded || editor.options.length < 2;
    editor.title = editor.selectedOptions[0]?.text || '';
    control('editor-note').hidden = !prefs.smart || mobile;
    control('editor-note').textContent = t(prefs.target
      ? '模型只接收本次转写，可能产生费用。校验失败或超时将退回本机整理。'
      : editorsLoaded && editor.options.length < 2 ? '当前使用本机规则。配置支持纯文本处理的伙伴档位后，可在这里选择模型。'
      : '默认在本机整理。也可用伙伴模型调整标点和分段。');
    control('keys').hidden = mobile;
    control('shortcut').textContent = picking ? t('请按组合键') : prefs.shortcut;
    control('key-note').textContent = t(picking ? '按 Ctrl + Alt 或 Ctrl + Shift 加一个字母，Esc 取消。' :
      '短按开始或结束，长按松开完成，Esc 取消。');
    control('global-row').hidden = !desktop || mobile;
    control('global').setAttribute('aria-checked', String(prefs.global));
    control('global-note').hidden = !desktop || mobile;
    control('apply').textContent = t(canBegin() ? '开始听写' : '完成');
    control('global-note').textContent = permissionCheck ? stageText(permissionCheck.stage) : t(prefs.global
      ? '星港最小化时也可使用。请保持光标在原输入框，切换窗口会停止写入。'
      : '开启时会检查麦克风权限。仅在使用快捷键时听写。');
  }
  function enginePanel() {
    const m = status?.model;
    const cloud = prefs.source === 'cloud';
    const running = !!m?.phase;
    const btn = control('install');
    control('engine-label').textContent = t(cloud ? '云端语音识别' : '中英文离线识别');
    control('engine').hidden = !status?.cloud;
    control('engine').value = prefs.source;
    control('engine').disabled = installing || running;
    btn.hidden = !status || !!status.mobile || cloud || !!m?.ready || m?.supported === false;
    btn.disabled = installing;
    btn.className = running ? 'secondary-button' : 'primary-button';
    btn.textContent = t(running ? '取消下载' : m?.error ? '重新下载' : installing ? '准备中' :
      status?.installed && !status?.active ? '启用并安装' : '安装语音识别');
    const remove = control('remove');
    remove.hidden = cloud || !!status?.mobile || !m?.ready && m?.error !== 'voice_integrity';
    remove.textContent = t(removePending ? '确认移除' : '移除模型');
    const progress = control('progress');
    progress.hidden = cloud || !running;
    if (m?.phase === 'download' && m.total > 0 && Number.isFinite(m.received)) {
      const percent = Math.max(0, Math.min(100, 100 * m.received / m.total));
      progress.setAttribute('aria-valuenow', String(Math.floor(percent)));
      progress.style.setProperty('--voice-offset', (percent - 100) + '%');
    } else progress.removeAttribute('aria-valuenow');
    const size = Math.ceil((m?.total || 143216270) / 1048576);
    const formatMiB = bytes => ((bytes || 0) / 1048576).toLocaleString(i18n.language, { maximumFractionDigits: 1 });
    const text = !status ? t('正在检查语音组件…') :
      cloud ? t('结束时将整段录音发送给 OpenAI，可能产生费用。录音期间只显示音量。') :
      m?.error ? [errorText(m.error), globalThis.StarportDownloads?.detail(m, t)].filter(Boolean).join(' ') :
      running ? m.phase === 'download' ? t(m.component === 'runtime' ? '正在下载运行库 · {n} / {size} MiB' : '正在下载模型 · {n} / {size} MiB', { n: formatMiB(m.received), size: formatMiB(m.total) })
        : t('正在解包并校验语音文件…') :
      m?.supported === false ? errorText('voice_unsupported') :
      m?.ready ? t(status.mobile ? '录音发到你配对的电脑识别，手机无需下载模型。' : '已就绪。录音在本机识别，不保存音频。') :
      status.mobile ? errorText('voice_unavailable') :
      t('首次约需 {size} MiB。安装后可离线听写，录音只在本机处理。', { size });
    control('status').textContent = text;
    const archives = status?.archives || m?.archives || [];
    const offline = control('offline');
    offline.hidden = cloud || !!status?.mobile || !archives.length || offlineReady();
    control('offline-path').textContent = t('保留原压缩包名，放入 STARPORT_VOICE_ARCHIVES 指向的目录，或安装目录的 StarPort-Workshop/voice/。源码启动时使用 output/StarPort-Workshop/voice/。');
    const list = control('offline-files');
    if (list.dataset.archives !== archives.join('|')) {
      list.dataset.archives = archives.join('|');
      list.replaceChildren(...archives.map(name => el('li', { text: name })));
    }
  }

  function followDownload() {
    clearTimeout(timer);
    if (!status?.model?.phase) return;
    timer = setTimeout(() => check().catch(error => {
      if (modal.open) showError(error);
      followDownload();
    }), modal.open ? 550 : 1500);
  }
  async function check(targets = false) {
    clearTimeout(timer);
    targets ||= modal.open && !editorsLoaded;
    const my = ++revision;
    const data = await request('status', { targets });
    if (my !== revision) return status;
    status = data;
    if (data.model?.error) setupInDialog = false;
    enableDefaultCleanup();
    summary();
    if (data.mobile) { prefs.target = ''; prefs.source = 'offline'; }
    if (prefs.source === 'cloud' && !data.cloud) prefs.source = 'offline';
    if (targets) {
      const select = control('editor');
      select.replaceChildren(select.options[0]);
      for (const target of data.targets || []) select.add(new Option(target.label, target.id));
      editorsLoaded = true;
      select.value = prefs.target;
      if (select.selectedIndex < 0) {
        prefs.target = '';
        select.value = '';
        alert(errorText('voice_target'));
        save({ target: '' });
      }
    }
    enginePanel();
    controls();
    followDownload();
    return status;
  }
  function pluginChanged() {
    // The Workshop can install or re-enable dictation with a model already on disk.
    // The setup button has its own status checks while installation is in flight.
    if (installing) return;
    status = undefined;
    void check().catch(error => { if (modal.open) showError(error); });
  }
  function showError(error) {
    alert(errorText(error));
    if (!status) control('status').textContent = t('请关闭后重新打开语音设置。');
  }
  function open(error) {
    if (globalThis.StarportVoice?.recording) return;
    picking = removePending = editorsLoaded = false;
    alert(error ? errorText(error) : '');
    control('words').value = prefs.custom;
    controls();
    enginePanel();
    if (!modal.open) {
      dialogEpoch++;
      setupInDialog = false;
      control('apply').textContent = t('完成');
      modal.showModal();
    }
    check(true).catch(showError);
  }
  control('install').onclick = async () => {
    if (installing || !status || status.mobile) return;
    installing = true;
    const epoch = dialogEpoch;
    setupInDialog = false;
    alert();
    enginePanel();
    try {
      if (status.model?.phase) await request('abort-install');
      else {
        if (!status.installed) {
          if (!status.available) {
            await api('/workshop/refresh', 'POST', {});
            if (!(await check()).available) throw Error('voice_catalog');
          }
          await api('/workshop/voice-input/install', 'POST', {});
        }
        if (!(await check()).active) await api('/plugins/voice-input', 'PATCH', { enabled: true });
        await request('install');
        setupInDialog = modal.open && epoch === dialogEpoch;
      }
      await check();
    } catch (error) { setupInDialog = false; if (modal.open && epoch === dialogEpoch) showError(error); }
    finally { installing = false; enginePanel(); controls(); }
  };
  control('remove').onclick = async () => {
    if (!removePending) { removePending = true; enginePanel(); return; }
    removePending = false;
    setupInDialog = false;
    try {
      await request('remove');
      if (prefs.global || registered) { prefs.global = false; register(); save({ global: false }); }
      await check();
    } catch (error) { showError(error); }
  };
  control('engine').onchange = event => {
    prefs.source = event.target.value === 'cloud' && status?.cloud ? 'cloud' : 'offline';
    removePending = false;
    enginePanel();
    controls();
  };
  control('editor').onchange = event => { prefs.target = event.target.value; controls(); };
  for (const button of modal.querySelectorAll('[data-voice-kind]')) {
    button.onclick = () => { prefs.smart = button.dataset.voiceKind === 'smart'; controls(); };
  }
  control('global').onclick = async () => {
    if (prefs.global) prefs.global = false;
    else if (!ready()) { alert(errorText('voice_setup')); return; }
    else {
      // A minimized WebView cannot reliably present a first-time permission prompt.
      const toggle = control('global');
      const controller = new AbortController();
      permissionCheck = { controller };
      toggle.disabled = control('apply').disabled = true;
      alert();
      try {
        const stream = await StarportVoiceCapture.openMicrophone({ signal: controller.signal, onStage(stage) {
          permissionCheck.stage = stage;
          permissionGuide(stage === 'permission');
          control('global-note').textContent = stageText(stage);
        } });
        stream.getTracks().forEach(track => track.stop());
        if (controller.signal.aborted || !modal.open || !ready()) return;
        prefs.global = true;
      } catch (error) {
        if (!controller.signal.aborted && modal.open) showError(error);
        return;
      } finally {
        toggle.disabled = control('apply').disabled = false;
        permissionCheck = null;
        permissionGuide(false);
        controls();
      }
    }
    alert();
    controls();
  };
  control('shortcut').onclick = () => { picking = !picking; controls(); };
  control('shortcut').onblur = () => { if (picking) { picking = false; controls(); } };
  window.addEventListener('keydown', event => {
    if (!modal.open || !picking) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key !== 'Escape') {
      if (!event.ctrlKey || event.metaKey || event.altKey === event.shiftKey || !/^Key[A-Z]$/.test(event.code)) return;
      const key = 'Ctrl+' + (event.altKey ? 'Alt+' : 'Shift+') + event.code.slice(-1);
      if (reserved.has(key)) { alert(errorText('voice_key')); return; }
      prefs.shortcut = key;
    }
    picking = false;
    controls();
  }, true);
  control('apply').onclick = () => {
    const begin = canBegin() && modal.open;
    prefs.custom = control('words').value;
    save();
    modal.close('save');
    if (begin) document.querySelector('#settings-dialog[open]')?.close();
    register();
    if (begin) queueMicrotask(() => globalThis.StarportVoice?.beginFromSettings());
  };
  control('close').onclick = () => modal.close('cancel');
  modal.addEventListener('cancel', () => { modal.returnValue = 'cancel'; });
  modal.addEventListener('close', () => {
    dialogEpoch++;
    setupInDialog = false;
    permissionCheck?.controller.abort();
    if (modal.returnValue !== 'save') Object.assign(prefs, saved);
    modal.returnValue = '';
    picking = false;
    summary();
    followDownload();
    if (!modal.open && !document.querySelector('dialog[open]') && !mic.hidden && !mic.disabled && mic.getClientRects().length) mic.focus();
  });
  control('config').onclick = () => open();
  control('settings-row').hidden = false;
  window.addEventListener('starport-language-changed', () => {
    summary();
    if (modal.open) { controls(); enginePanel(); }
    if (registered && !globalThis.StarportVoice?.recording && !modal.open) register();
  });
  control('apply').textContent = t('完成');
  summary();

  return { prefs, open, ready, check, pluginChanged, summary, modeLabel, request, post, errorText, registration, permissionGuide, stageText,
    desktop, get registered() { return registered; }, get status() { return status; },
    init() {
      if (prefs.global) register();
      const checkOnLoad = () => { if (!revision) void check().catch(() => {}); };
      if (document.readyState === 'complete') checkOnLoad();
      else window.addEventListener('load', checkOnLoad, { once: true });
    } };
})();
