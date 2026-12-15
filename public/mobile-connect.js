'use strict';

(() => {
  const trigger = document.getElementById('mobile-connect');
  const computer = document.getElementById('mobile-computers');
  if (document.querySelector('meta[name="starport-mobile-channel"]')?.content === '1') {
    $('#mobile-computer-name').textContent = document.querySelector('meta[name="starport-computer-name"]').content;
    computer.hidden = false;
    function openComputers() {
      if (typeof window.StarportMobileHost?.openComputers === 'function') window.StarportMobileHost.openComputers();
      else location.assign('/mobile/hub/');
    }
    computer.onclick = openComputers;
    const label = trigger.querySelector('b');
    label.dataset.i18n = '连接';
    label.textContent = t('连接');
    const icon = trigger.querySelector('svg');
    icon.innerHTML = '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v3m-4 0h8"/>';
    trigger.removeAttribute('aria-haspopup');
    trigger.dataset.i18nTitle = '切换电脑';
    trigger.title = t('切换电脑');
    $('#mobile-connect-dot').hidden = true;
    trigger.hidden = false;
    trigger.onclick = () => {
      document.getElementById('sidebar')?.classList.remove('open');
      openComputers();
    };
    return;
  }

  const dialog = $('#mobile-connect-dialog');
  const toggle = $('#mobile-enable');
  const qr = $('#mobile-pair-qr');
  const name = $('#mobile-name');
  const publicUrl = $('#mobile-public-url');
  const start = $('#mobile-funnel-toggle');
  const pairError = $('#mobile-pair-error');
  const warning = $('#mobile-pair-warning-dialog');
  const reveal = $('#mobile-pair-reveal');
  const manual = $('#mobile-manual');
  const manualReveal = $('#mobile-manual-reveal');
  const hideCode = $('#mobile-code-hide');
  const pairedNotice = '新手机已配对，原二维码已失效并自动收起。';
  const pairedHiddenNotice = '新手机已配对，二维码已自动收起。';
  const replacedNotice = '已在其他窗口重新生成配对码，此处二维码已失效并自动收起。';
  const hiddenNotice = '二维码已收起，原码最迟在生成后 60 秒失效。';
  const platforms = ['android','iphone','harmony'];
  const tabs = platforms.map(platform => $('#mobile-tab-'+platform));
  const steps = ['tail','install','scan'];
  let platform = platforms[0], installComplete = false;
  const unrevokedLeases = new Set();
  let config, pairing, timer, pairLease, issuedLease, syncing, pairMessage, pairNotice, setupError;
  let unreadPair = false, expiryTimer;
  try { unreadPair = sessionStorage.getItem('starport-unseen-pair') === '1'; } catch {}
  function markPairUnread(value) {
    unreadPair = value;
    try { sessionStorage.setItem('starport-unseen-pair',value ? '1' : '0'); } catch {}
  }
  let pairState = 'collapsed', confirmation, knownDevices;
  let settingFunnel = false, changingConfig = false, revision = 0, pairEpoch = 0, nextPoll = 0;

  const remoteReady = () => Boolean(config?.running && (config.funnel?.active || config.publicUrl));
  const remoteAddress = () => config?.funnel?.active ? (config.funnelUrl || config.funnel.url) : config?.publicUrl;
  const svgUrl = svg => 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);

  function renderProgress() {
    const ready = remoteReady();
    const count = config?.devices.length || 0;
    const installed = installComplete || count > 0;
    const states = [ready ? 'done' : 'current',
      ready ? (installed ? 'done' : 'current') : 'pending',
      ready ? (count ? 'done' : installed ? 'current' : 'pending') : 'pending'];
    steps.forEach((step,index) => {
      const state = states[index];
      const nav = $('#mobile-progress-'+(index+1));
      const card = $('#mobile-'+step+'-step');
      for (const node of [nav,card]) {
        node.dataset.stepState = state;
        node.querySelector('.mobile-step-number').textContent = state === 'done' ? '✓' : index+1;
      }
      if (state === 'current') nav.setAttribute('aria-current','step');
      else nav.removeAttribute('aria-current');
      if (state === 'done') nav.title = t(index === 2 ? '已绑定 {count} 台手机' : '第 {step} 步，已完成',{count,step:index+1});
      else nav.removeAttribute('title');
    });
    $('#mobile-install-skip').hidden = !count;
    const paired = $('#mobile-paired-status');
    paired.hidden = !count;
    paired.textContent = t('已绑定 {count} 台手机',{count});
  }

  function renderRemote() {
    const funnel = config?.funnel || {};
    const tail = config?.tailscale || {};
    const ready = remoteReady();
    const phase = funnel.phase;
    const auth = !ready && phase === 'waiting-funnel-auth';
    const login = !ready && phase === 'waiting-login';
    const download = !ready && phase === 'download';
    const working = settingFunnel || changingConfig || funnel.busy || tail.busy;
    const custom = Boolean(config?.publicUrl && !config.running);
    const canEnable = tail.state === 'running' || funnel.needsElevation;
    const status = $('#mobile-funnel-status');
    status.hidden = !(ready || auth || login || working);
    status.dataset.online = String(ready);
    status.textContent = t(ready ? (funnel.active ? '已开启 · Tailscale' : '已开启 · 自定义外网') :
      auth ? '等待浏览器授权' : login ? '等待 Tailscale 登录' : '配置中…');
    $('#mobile-remote-setup').hidden = ready || auth || login || download || custom;
    $('#mobile-tail-installed').hidden = !tail.installed;
    $('#mobile-tail-installed').textContent = '✓ '+t('已安装');
    $('#mobile-tail-logged-in').hidden = tail.state !== 'running';
    $('#mobile-tail-logged-in').textContent = '✓ '+t('已登录');
    $('#mobile-install-hint').hidden = !!tail.installed;
    $('#mobile-login-hint').hidden = !tail.installed || canEnable;

    const retry = phase === 'error' || setupError || funnel.command;
    start.textContent = t(working ? '正在配置，请留意弹出的窗口…' : custom ? '开启手机远程连接' :
      download ? '我已装好，继续开启' : retry ? '重试' :
      !tail.installed ? '一键安装并开启远程通道' : !canEnable ? '一键登录并开启远程通道' : '一键开启远程通道');
    start.disabled = working || !config || (!config.funnel && !custom);
    $('#mobile-funnel-actions').hidden = ready || auth;
    start.hidden = login;
    $('#mobile-tail-download').hidden = !download;
    $('#mobile-funnel-login-refresh').hidden = !login;

    const message = $('#mobile-funnel-message');
    const loginHelp = '请切到刚打开的浏览器，完成 Tailscale 登录。登录成功后，星港会自动继续。';
    const downloadHelp = '已打开 Tailscale 官网下载页。装好后回到这里，点「我已装好，继续开启」。';
    const oldServerHelp = '星港刚刚更新过。请重启电脑上的星港，或等对话空闲约 20 秒自动重启，再按 F5 刷新。';
    const detail = funnel.error || (!funnel.active && funnel.message);
    const text = setupError || funnel.error || (ready ? '' :
      !config ? '正在读取连接状态…' : !config.funnel && !custom ? oldServerHelp :
      login ? loginHelp : download ? downloadHelp : detail);
    // Include backend-specific login and install instructions when they are available.
    message.textContent = [text, (login || download) && detail && detail !== text ? detail : '']
      .filter(Boolean).map(line => t(line)).join(' ');
    message.hidden = !message.textContent;

    $('#mobile-funnel-auth').hidden = !auth;
    $('#mobile-funnel-reopen').disabled = !funnel.authUrl || settingFunnel;
    $('#mobile-funnel-finish').disabled = settingFunnel;
    $('#mobile-funnel-cancel').disabled = settingFunnel;
    $('#mobile-funnel-address').hidden = !ready;
    $('#mobile-funnel-url').textContent = remoteAddress() || '';
    $('#mobile-funnel-controls').hidden = !funnel.active;
    $('#mobile-funnel-off').disabled = working;
    $('#mobile-funnel-fallback').hidden = !funnel.command;
    $('#mobile-funnel-command').textContent = funnel.command || '';
  }

  function renderPlatform() {
    tabs.forEach((tab,index) => {
      const selected = platform === platforms[index];
      tab.setAttribute('aria-selected',String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $('#mobile-panel-'+platforms[index]).hidden = !selected;
    });
    const apk = config?.apk;
    const usesCamera = platform === 'iphone';
    $('#mobile-apk').hidden = usesCamera;
    $('#mobile-apk-status').textContent = apk?.available
      ? apk.fileName+' · '+new Intl.NumberFormat(i18n.locale,{maximumFractionDigits:1}).format(apk.sizeBytes/1048576)+' MB'
      : t('从发布页的 Assets 下载 APK。');
    const download = $('#mobile-apk-download');
    const highlight = Boolean(remoteReady() && !config?.devices?.length && !installComplete);
    download.classList.toggle('primary-button',highlight);
    download.classList.toggle('secondary-button',!highlight);
    if (apk?.available) {
      download.setAttribute('href','/api/mobile/apk');
      download.setAttribute('download','StarPort-Mobile.apk');
      download.removeAttribute('target');
      download.removeAttribute('rel');
    } else {
      download.setAttribute('href',apk?.releaseUrl || 'https://github.com/dacapo468/StarPort/releases/latest');
      download.setAttribute('target','_blank');
      download.setAttribute('rel','noreferrer');
      download.removeAttribute('download');
    }
    const next = $('#mobile-install-next');
    next.hidden = !remoteReady();
    next.classList.toggle('primary-button',usesCamera && !installComplete && !config?.devices.length);
    next.classList.toggle('secondary-button',!next.classList.contains('primary-button'));
    next.textContent = t(usesCamera ? '前往第 3 步扫码' : 'App 已装好，去扫码');
  }

  function renderConfig(updateInputs = false) {
    const online = config?.running ? config.devices.filter(device => device.online) : [];
    for (const id of ['mobile-connect-dot','sidebar-mobile-dot']) {
      const dot = document.getElementById(id);
      if (dot) dot.hidden = !online.length && !unreadPair;
    }
    const status = document.getElementById('sidebar-mobile-status');
    if (status) status.textContent = unreadPair ? t('新配对') : online.length ? t('在线 · {count}',{count:online.length}) : t('未连接');
    if (!dialog.open) return;
    renderProgress();
    renderRemote();
    renderPlatform();
    $('#mobile-pair-disabled').hidden = remoteReady();
    $('#mobile-pairing').hidden = !remoteReady();
    toggle.checked = Boolean(config?.running);
    toggle.disabled = !config || settingFunnel || changingConfig || Boolean(config.funnel?.busy);
    $('#mobile-port').textContent = config?.port || '—';
    if (updateInputs && config) {
      name.value = config.computerName;
      publicUrl.value = config.publicUrl || '';
    }
    const devices = config?.devices || [];
    $('#mobile-no-devices').hidden = !!devices.length;
    $('#mobile-devices').replaceChildren(...devices.map(device => {
      const time = new Date(device.lastSeenAt).toLocaleString(i18n.locale,{dateStyle:'medium',timeStyle:'short'});
      const label = el('div',{class:'mobile-device-name'});
      label.append(el('strong',{text:device.name}),el('span',{class:'mobile-tag',text:device.platform}));
      const info = el('div');
      info.append(label,el('small',{class:'muted',text:t(device.online?'在线':'离线')+' · '+time}));
      const disconnect = el('button',{class:'secondary-button',type:'button',text:t('断开')});
      disconnect.onclick = () => run(async () => {
        if (!confirm(t('断开 {name}？此设备需要重新配对。',{name:device.name}))) return;
        await api('/mobile/devices/'+device.id,'DELETE');
        await sync();
      });
      const row = el('li');
      row.append(info,disconnect);
      return row;
    }));
  }

  const canConfirmPair = () => dialog.open && remoteReady() && !settingFunnel && !changingConfig && !document.hidden;
  const canRefreshPair = () => canConfirmPair() && (pairState === 'loading' || pairState === 'revealed');
  const secondsLeft = () => pairing ? Math.max(0,Math.ceil((Date.parse(pairing.expiresAt)-Date.now())/1000)) : 0;

  function renderPairing() {
    const expanded = pairState === 'loading' || pairState === 'revealed';
    const address = remoteAddress();
    const visible = canRefreshPair() && pairState === 'revealed' && secondsLeft() > 0 && pairing.urls.includes(address);
    $('#mobile-pair-locked').hidden = expanded;
    $('#mobile-pair-unlocked').hidden = !expanded;
    $('#mobile-pair-controls').hidden = !expanded;
    $('#mobile-pair-loading').hidden = !expanded || visible || !!pairMessage;
    $('#mobile-manual-locked').hidden = expanded;
    $('#mobile-manual-unlocked').hidden = !visible;
    reveal.disabled = manualReveal.disabled = !canConfirmPair();
    qr.alt = t('配对二维码');
    qr.hidden = !visible;
    $('#mobile-code').textContent = visible ? pairing.code : '';
    $('#mobile-pair-address').textContent = visible ? address : '';
    $('#mobile-code-copy').disabled = !visible;
    $('#mobile-pair-copy').disabled = !visible;
    $('#mobile-code-refresh').disabled = !canRefreshPair() || !!pairLease?.pending;
    pairError.hidden = !expanded || !pairMessage;
    const error = pairMessage ? t(pairMessage) : '';
    if (pairError.textContent !== error) pairError.textContent = error;
    const status = $('#mobile-pair-status');
    const notice = expanded ? '' : t(pairNotice || '准备好扫码后，再显示二维码。');
    if (status.textContent !== notice) status.textContent = notice;
    status.hidden = !notice;
    const origins = $('#mobile-origins');
    $('#mobile-count').textContent = visible ? t('{seconds} 秒后自动刷新',{seconds:secondsLeft()}) : '';
    if (!visible) {
      qr.removeAttribute('src');
      origins.replaceChildren();
      return;
    }
    const tag = el('span',{class:'mobile-tag',title:address,
      text:t(config.funnel?.active ? '跨网连接 · Tailscale' : '自定义 HTTPS')});
    tag.dataset.online = 'true';
    origins.replaceChildren(tag);
    const modules = Number(/viewBox="0 0 (\d+) /.exec(pairing.svg)?.[1]);
    qr.style.width = modules ? (modules * Math.floor(240 / modules)) + 'px' : '';
    const src = svgUrl(pairing.svg);
    if (qr.getAttribute('src') !== src) qr.setAttribute('src',src);
  }

  function revokePair(lease) {
    if (lease.revocation) return lease.revocation;
    const query = new URLSearchParams({requestId:lease.requestId});
    if (lease.id) query.set('id',lease.id);
    lease.revocation = api('/mobile/pair-code?'+query,'DELETE').then(result => {
      const confirmed = result?.ok === true && (result.revoked === true || result.cancelled === true);
      if (confirmed) unrevokedLeases.delete(lease);
      return confirmed;
    }, () => false).finally(() => { lease.revocation = null; });
    return lease.revocation;
  }

  function collapsePairing({notice, invalidId, restoreFocus = false} = {}) {
    // Proof that one code is gone says nothing about earlier requests with lost responses.
    if (invalidId) {
      for (const lease of unrevokedLeases) {
        if (lease.id === invalidId) unrevokedLeases.delete(lease);
      }
    }
    const leases = [...unrevokedLeases];
    const focusTarget = confirmation?.trigger || reveal;
    const awaitingRevocation = leases.length && (notice === pairedNotice || notice === replacedNotice);
    if (pairState !== 'collapsed') {
      ++pairEpoch;
      clearInterval(timer);
      pairState = 'collapsed';
      confirmation = knownDevices = pairing = pairLease = issuedLease = pairMessage = null;
      if (leases.length) pairNotice = null;
      if (warning.open) warning.close();
    }
    if (notice) {
      pairNotice = awaitingRevocation ? (notice === pairedNotice ? pairedHiddenNotice : null) : notice;
    }
    renderPairing();
    if (restoreFocus && canConfirmPair()) focusTarget.focus({preventScroll:true});
    if (!leases.length) return;
    const epoch = pairEpoch;
    void Promise.all(leases.map(revokePair)).then(results => {
      if (pairEpoch !== epoch || pairState !== 'collapsed') return;
      if (!results.every(Boolean)) pairNotice = hiddenNotice;
      else if (awaitingRevocation) pairNotice = notice;
      else if (pairNotice === hiddenNotice) pairNotice = null;
      renderPairing();
    });
  }

  function acceptConfig(next,updateInputs) {
    const wasReady = remoteReady();
    const previousAddress = wasReady && remoteAddress();
    if ((next.funnel?.busy && !config?.funnel?.busy) ||
        next.funnel?.phase !== config?.funnel?.phase) nextPoll = Date.now()+2500;
    if (!dialog.open && config && next.devices.some(device => !config.devices.some(old => old.id === device.id))) markPairUnread(true);
    clearTimeout(expiryTimer);
    const deadlines = next.devices.filter(device => device.online && !device.connected)
      .map(device => Date.parse(device.lastSeenAt) + 90001).filter(Number.isFinite);
    if (deadlines.length) expiryTimer = setTimeout(() => sync().catch(() => {}), Math.max(100, Math.min(...deadlines) - Date.now()));
    config = next;
    const ready = remoteReady();
    if (!wasReady && ready) setupError = null;
    const routeChanged = previousAddress !== (ready && remoteAddress());
    const newDevice = dialog.open && knownDevices && next.devices.some(device => !knownDevices.has(device.id));
    if (newDevice) collapsePairing({notice:pairedNotice,restoreFocus:true});
    else if (pairState !== 'collapsed' && routeChanged) collapsePairing({restoreFocus:true});
    renderConfig(updateInputs);
    if (dialog.open) renderPairing();
    if (dialog.open && config.funnel?.phase === 'waiting-login' &&
        config.tailscale?.state === 'running' && !settingFunnel && !ready) void run(() => configureFunnel(true));
  }

  async function sync(updateInputs = false,force = false) {
    const current = ++revision;
    const next = await api('/mobile/config'+(force?'?refresh=1':''));
    if (revision !== current) return;
    acceptConfig(next,updateInputs);
  }

  function tickPairing() {
    if (!canRefreshPair() || pairState !== 'revealed') return;
    const seconds = secondsLeft();
    if (seconds) {
      const count = $('#mobile-count');
      const label = t('{seconds} 秒后自动刷新',{seconds});
      if (count.textContent !== label) count.textContent = label;
      return;
    }
    // Clear the expired secret and renew only if the server still holds this instance.
    void refreshCode();
  }

  async function refreshCode() {
    if (!canRefreshPair() || pairLease?.pending) return;
    clearInterval(timer);
    pairState = 'loading';
    pairMessage = null;
    pairing = null;
    const previousLease = issuedLease;
    const previousId = previousLease?.id;
    const requestId = crypto.randomUUID();
    const lease = {requestId,pending:true};
    pairLease = lease;
    unrevokedLeases.add(lease);
    const epoch = pairEpoch;
    const current = () => epoch === pairEpoch && pairLease === lease && canRefreshPair();
    renderPairing();
    try {
      const next = await api('/mobile/pair-code','POST',previousId ? {requestId,previousId} : {requestId});
      lease.id = next.id;
      if (!current()) return;
      if (previousLease) unrevokedLeases.delete(previousLease);
      // Another window can replace this code before its POST response reaches us.
      if (lease.replacedIds?.has(next.id)) {
        collapsePairing({notice:replacedNotice,invalidId:next.id,restoreFocus:true});
        return;
      }
      issuedLease = lease;
      for (const unresolved of unrevokedLeases) {
        if (unresolved !== lease) void revokePair(unresolved);
      }
      if (new URL(next.link).origin !== remoteAddress() || !next.urls.includes(remoteAddress())) {
        throw Error('配对二维码的地址与远程通道不一致，请刷新二维码。');
      }
      pairing = next;
      pairState = 'revealed';
    } catch (error) {
      if (!current()) return;
      if (previousId && error.code === 'PAIR_SUPERSEDED') {
        unrevokedLeases.delete(previousLease);
        unrevokedLeases.delete(lease);
        collapsePairing({restoreFocus:true});
        void run(() => sync());
      } else pairMessage = error.message;
    } finally {
      if (current()) {
        lease.pending = false;
        if (pairState === 'revealed') {
          timer = setInterval(tickPairing,250);
          tickPairing();
        }
        renderPairing();
      }
    }
  }

  function requestPairConfirmation(event) {
    if (pairState !== 'collapsed' || !canConfirmPair()) return;
    confirmation = {trigger:event.currentTarget,address:remoteAddress()};
    pairState = 'confirming';
    warning.showModal();
    $('#mobile-pair-warning-cancel').focus();
  }

  async function run(action) {
    try { await action(); }
    catch (error) { toast(t(error.message)); }
  }

  async function update(data) {
    changingConfig = true;
    collapsePairing();
    setupError = null;
    renderConfig();
    try {
      const next = await api('/mobile/config','PATCH',data);
      ++revision;
      acceptConfig(next,true);
    } catch (error) {
      if (data.enabled !== undefined) setupError = error.message;
      throw error;
    } finally {
      changingConfig = false;
      renderConfig();
      renderPairing();
    }
  }

  async function configureFunnel(enabled) {
    if (settingFunnel) return;
    settingFunnel = true;
    collapsePairing();
    setupError = null;
    nextPoll = 0;
    renderConfig();
    try {
      const next = await api('/mobile/tailscale/funnel','POST',{enabled});
      ++revision;
      acceptConfig(next,false);
    } catch (error) {
      setupError = error.message;
    } finally {
      settingFunnel = false;
      renderConfig();
      renderPairing();
    }
  }

  function scrollToSection(section) {
    const height = dialog.querySelector?.('.mobile-progress')?.getBoundingClientRect?.().height;
    if (height) dialog.style.setProperty('--mobile-progress-height', height + 'px');
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({block:'start',behavior:reducedMotion?'instant':'smooth'});
  }

  function goToStep(step,action) {
    const card = $('#mobile-'+step+'-step');
    const title = $('#mobile-'+step+'-title');
    const target = action && !action.hidden && !action.disabled ? action : title;
    target.focus({preventScroll:true});
    scrollToSection(card);
  }

  trigger.hidden = false;
  trigger.onclick = () => run(async () => {
    if (dialog.open) return;
    if (pairState !== 'collapsed') collapsePairing();
    ++pairEpoch;
    pairNotice = null;
    manual.open = false;
    installComplete = false;
    setupError = null;
    dialog.scrollTop = 0;
    markPairUnread(false);
    dialog.showModal();
    const body = dialog.querySelector?.('.mobile-connect-body');
    if (body) body.scrollTop = 0;
    renderConfig(true);
    renderPairing();
    nextPoll = Date.now()+2500;
    await sync(true,true);
  });
  function closeConnection() {
    collapsePairing();
    dialog.close();
  }
  $('#mobile-connect-close').onclick = closeConnection;
  dialog.addEventListener('cancel',event => {
    event.preventDefault();
    closeConnection();
  });
  dialog.addEventListener('close',() => {
    if (!dialog.open && pairState !== 'collapsed') collapsePairing();
  });
  document.addEventListener('visibilitychange',() => {
    if (document.hidden && pairState !== 'collapsed') collapsePairing();
    else if (dialog.open) renderPairing();
  });

  reveal.onclick = manualReveal.onclick = requestPairConfirmation;
  $('#mobile-pair-warning-cancel').onclick = () => collapsePairing({restoreFocus:true});
  warning.addEventListener('cancel',event => {
    event.preventDefault();
    collapsePairing({restoreFocus:true});
  });
  warning.addEventListener('close',() => {
    if (!warning.open && pairState === 'confirming') collapsePairing({restoreFocus:true});
  });
  $('#mobile-pair-warning-confirm').onclick = () => {
    if (pairState !== 'confirming' || !warning.open) return;
    if (!canConfirmPair() || remoteAddress() !== confirmation.address) {
      collapsePairing({restoreFocus:true});
      return;
    }
    if (confirmation.trigger === manualReveal) manual.open = true;
    confirmation = null;
    pairNotice = null;
    knownDevices = new Set(config.devices.map(device => device.id));
    pairState = 'loading';
    warning.close();
    const request = refreshCode();
    hideCode.focus();
    return request;
  };
  hideCode.onclick = () => collapsePairing({notice:'二维码已收起。',restoreFocus:true});
  $('#mobile-jump-devices').onclick = () => {
    const section = $('#mobile-devices-section');
    $('#mobile-devices-title').focus({preventScroll:true});
    scrollToSection(section);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.animate?.([{outlineColor:'var(--accent)'},{outlineColor:'transparent'}],
      {duration:reducedMotion?500:1400});
  };

  steps.forEach((step,index) => {
    $('#mobile-progress-'+(index+1)).onclick = () => goToStep(step);
  });
  $('#mobile-pair-back').onclick = () => goToStep('tail',
    config?.funnel?.phase === 'waiting-funnel-auth' ? $('#mobile-funnel-finish') :
      config?.funnel?.phase === 'waiting-login' ? $('#mobile-funnel-login-refresh') : start);
  $('#mobile-install-next').onclick = () => {
    installComplete = true;
    renderProgress();
    renderPlatform();
    goToStep('scan');
  };
  tabs.forEach((tab,index) => {
    tab.onclick = () => {
      platform = platforms[index];
      renderPlatform();
    };
    tab.onkeydown = event => {
      const next = {ArrowRight:(index+1)%tabs.length,ArrowLeft:(index+tabs.length-1)%tabs.length,
        Home:0,End:tabs.length-1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    };
  });

  start.onclick = () => run(() => config?.publicUrl && !config.running
    ? update({enabled:true}) : configureFunnel(true));
  toggle.onchange = () => run(() => update({enabled:toggle.checked}));
  name.onchange = () => run(() => update({computerName:name.value}));
  $('#mobile-public-form').onsubmit = event => {
    event.preventDefault();
    run(() => update({publicUrl:publicUrl.value.trim()}));
  };
  $('#mobile-code-refresh').onclick = () => run(refreshCode);
  $('#mobile-tail-download').onclick = () => run(() => api('/mobile/tailscale/open-download','POST'));
  $('#mobile-funnel-off').onclick = () => run(() => configureFunnel(false));
  $('#mobile-funnel-refresh').onclick = $('#mobile-funnel-login-refresh').onclick = () => run(async () => {
    setupError = null;
    renderRemote();
    await sync(false,true);
  });
  $('#mobile-funnel-reopen').onclick = () => run(() => api('/mobile/tailscale/open-funnel-auth','POST'));
  $('#mobile-funnel-finish').onclick = () => run(async () => {
    await sync(false,true);
    if (!remoteReady() && !config.funnel?.busy) await configureFunnel(true);
  });
  $('#mobile-funnel-cancel').onclick = () => run(() => configureFunnel(false));
  for (const [id,value,message] of [
    ['mobile-funnel-copy',remoteAddress,() => t('已复制网址')],
    ['mobile-funnel-copy-command',() => config?.funnel?.command,() => t('已复制')],
    ['mobile-pair-copy',() => canRefreshPair() && secondsLeft() && remoteAddress(),() => t('已复制网址')],
    ['mobile-code-copy',() => canRefreshPair() && secondsLeft() && pairing.code,() => t('已复制配对码')]
  ]) {
    $('#'+id).onclick = () => run(async () => {
      const text = value();
      if (!text) return;
      globalThis.StarportMessageClipboard?.clear();
      await navigator.clipboard.writeText(text);
      toast(message());
    });
  }

  globalThis.StarportMobileConnect = {
    languageChanged() {
      renderConfig();
      if (!dialog.open) return;
      renderPairing();
    },
    changed({paired,pairingChanged,pairingReplaced} = {}) {
      if (paired && !dialog.open) { markPairUnread(true); renderConfig(); }
      if (dialog.open) {
        if (paired) {
          const consumed = paired === pairing?.id && !pairLease?.pending;
          const notice = unrevokedLeases.size || pairNotice === pairedNotice ? pairedNotice : pairedHiddenNotice;
          collapsePairing({notice,invalidId:consumed ? paired : undefined,restoreFocus:pairState !== 'collapsed'});
        } else if (pairingChanged && pairState !== 'collapsed') {
          collapsePairing({restoreFocus:true});
        } else if (pairingReplaced) {
          if (pairLease?.pending) (pairLease.replacedIds ??= new Set()).add(pairingReplaced);
          else if (pairing?.id === pairingReplaced) {
            collapsePairing({notice:replacedNotice,invalidId:pairingReplaced,restoreFocus:true});
          }
        }
      }
      run(() => sync());
    }
  };
  // Older desktop servers can continue serving the rest of the workbench during an idle restart.
  sync().catch(() => {});
  setInterval(() => {
    if (!dialog.open || syncing || Date.now() < nextPoll) return;
    const funnel = config?.funnel;
    const fast = settingFunnel || funnel?.busy || ['waiting-funnel-auth','waiting-login'].includes(funnel?.phase);
    nextPoll = Date.now()+(fast ? 2500 : 15000);
    syncing = run(() => sync(false,true)).finally(() => { syncing = null; });
  },2500);
})();
