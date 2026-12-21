'use strict';
globalThis.StarportComposer = (() => {
  let busy = 0;
  let menuOpen = false;
  const pluginMenu = new Map();
  const sendHooks = new Set();

  const attachmentKey = key => 'starport-attachments-' + key;
  const read = (key = draftKey()) => {
    try {
      return JSON.parse(localStorage.getItem(attachmentKey(key)) || '[]');
    } catch {
      return [];
    }
  };
  const write = (rows, key = draftKey()) => {
    localStorage.setItem(attachmentKey(key), JSON.stringify(rows));
    render();
  };
  const add = (row, key = draftKey()) => {
    const rows = read(key);
    if (rows.length >= 16) throw new Error(t('每条消息最多添加 16 个附件'));
    write([...rows, row], key);
  };

  const plus = el('button', {
    id: 'add-context',
    type: 'button',
    class: 'add-context',
    'aria-label': t('添加'),
    'aria-haspopup': 'menu',
    'aria-expanded': 'false'
  });
  plus.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>';
  const mobileLayout = matchMedia('(max-width: 650px)');
  const composer = $('#composer');
  const prompt = $('#prompt');
  const region = composer?.parentElement;
  const topbar = $('.topbar');
  let measure;
  let composition;
  const isComposing = (key = draftKey()) => composition?.key === key;

  function finishComposition(session) {
    if (!session || session !== composition) return;
    composition = null;
    if (session.key === draftKey()) prompt.dispatchEvent(new Event('input', { bubbles: true }));
    let changed = false;
    for (const update of session.updates) changed = update() || changed;
    if (changed) prompt.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function beginComposition() {
    finishComposition(composition);
    composition = { key: draftKey(), updates: [] };
  }
  prompt.addEventListener('compositionstart', beginComposition);
  prompt.addEventListener('beforeinput', event => {
    if (event.isComposing && !composition) beginComposition();
  });
  function finishAfterInput() {
    const session = composition;
    // The final input event can follow compositionend. Apply draft changes to committed text.
    if (session) setTimeout(() => finishComposition(session), 0);
  }
  prompt.addEventListener('compositionend', finishAfterInput);
  prompt.addEventListener('blur', finishAfterInput);
  prompt.addEventListener('focus', () => {
    try {
      const texActive = $('#latex-frame')?.contentDocument?.activeElement;
      if (texActive?.closest?.('.cm-panels')) texActive.blur();
    } catch {}
  });

  function viewportHeight() {
    return window.visualViewport?.height ?? window.innerHeight;
  }

  const surroundingHeight = () =>
    (region ? region.offsetHeight - prompt.offsetHeight : 0) + (topbar?.offsetHeight ?? 0);

  function heightBounds() {
    const style = getComputedStyle(prompt);
    const min = parseFloat(style.minHeight) || (mobileLayout.matches ? 32 : 30);
    const viewport = viewportHeight();
    // Leave room for the history or welcome panel above the composer.
    const ceiling = Math.min(viewport * 0.68, viewport - surroundingHeight() - 72,
      parseFloat(style.maxHeight) || Infinity);
    return { min, max: Math.max(min, Math.floor(ceiling)) };
  }

  const clampHeight = (height, { min, max }) => Math.min(max, Math.max(min, Math.round(height)));
  // The probe shares the prompt's border-box sizing, padding, and wrapping rules.
  const promptWidth = () => prompt.getBoundingClientRect().width;

  function resizeInput() {
    if (!measure || isComposing()) return;
    const bounds = heightBounds();
    const baseline = clampHeight(bounds.min, bounds);
    const autoLimit = clampHeight(Math.min(200, viewportHeight() * 0.28), bounds);
    let contentHeight = 0;
    // On small screens the available text width also depends on the toolbar and font.
    const measuredText = prompt.value || (mobileLayout.matches && prompt.hasAttribute('data-new-chat-placeholder') ? prompt.placeholder : '');
    if (measuredText) {
      measure.style.width = promptWidth() + 'px';
      measure.value = measuredText;
      const style = getComputedStyle(measure);
      contentHeight = measure.scrollHeight + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    }
    const height = Math.max(baseline, Math.min(autoLimit, contentHeight));
    prompt.style.height = height + 'px';
    prompt.style.overflowY = contentHeight > height ? 'auto' : 'hidden';
  }

  function enableAutoResize() {
    try { localStorage.removeItem?.('starport-composer-height'); } catch {}
    if (!composer || !prompt || typeof getComputedStyle !== 'function') return;
    measure = el('textarea', { class: 'composer-measure', 'aria-hidden': 'true', tabindex: '-1' });
    composer.append(measure);
    window.addEventListener('resize', resizeInput);
    window.visualViewport?.addEventListener('resize', resizeInput);
    mobileLayout.addEventListener('change', resizeInput);
    if (typeof ResizeObserver === 'function') {
      let width, previousSurroundingHeight;
      const observer = new ResizeObserver(() => {
        const chrome = surroundingHeight();
        const nextWidth = promptWidth();
        if (width === nextWidth && previousSurroundingHeight === chrome) return;
        width = nextWidth;
        previousSurroundingHeight = chrome;
        resizeInput();
      });
      for (const element of [prompt, region, topbar]) {
        if (element) observer.observe(element, { box: 'border-box' });
      }
    }
    resizeInput();
  }

  $('.composer-input-row').prepend(plus);
  enableAutoResize();

  const menu = el('div', { id: 'add-menu', class: 'add-menu sp-menu', role: 'menu', hidden: true });
  document.body.append(menu);

  const fileInput = el('input', { id: 'attachment-files', type: 'file', multiple: '', hidden: true });
  document.body.append(fileInput);

  function closeMenu() {
    menuOpen = false;
    menu.hidden = true;
    plus.setAttribute('aria-expanded', 'false');
  }

  function showMenu() {
    menuOpen = true;
    menu.hidden = false;
    plus.setAttribute('aria-expanded', 'true');
    renderMenu();
    menu.querySelector('button:not([disabled])')?.focus();
  }

  function positionMenu() {
    const rect = plus.getBoundingClientRect();
    menu.style.maxHeight = Math.max(0, rect.top - 18) + 'px';
    menu.style.left = Math.max(10, Math.min(innerWidth - menu.offsetWidth - 10, rect.left)) + 'px';
    menu.style.top = Math.max(10, rect.top - menu.offsetHeight - 8) + 'px';
  }

  plus.onclick = () => (menuOpen ? closeMenu() : showMenu());
  document.addEventListener('click', event => {
    if (!menu.contains(event.target) && !plus.contains(event.target)) closeMenu();
  });
  window.addEventListener('resize', closeMenu);
  menu.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      plus.focus();
    }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const buttons = [...menu.querySelectorAll('button:not([disabled])')];
      const i = buttons.indexOf(document.activeElement);
      buttons[(i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
  };

  const planActive = () => (currentId() === 'claude' ? opts().permissionMode === 'plan' : opts().mode === 'plan');

  function actionIcon(name, size = 18, iconPaths) {
    const paths = {
      files: ['M21 11.5 11.8 20.7a6 6 0 0 1-8.5-8.5L13.2 2.3a4 4 0 0 1 5.7 5.7L9 17.9a2 2 0 0 1-2.8-2.8l9.2-9.2'],
      file: ['M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6'],
      folder: ['M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'],
      web: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z', 'M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z'],
      goal: ['M20.5 7A9 9 0 1 1 17 3.5', 'M16 8a5 5 0 1 0 1 6', 'M12 12 21 3M17 3h4v4'],
      plan: ['M9 18h6M10 21h4M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 2H9s0-1-1-2Z', 'M12 1v1M3 10H1M23 10h-2M4 3l1 1M20 3l-1 1'],
      sketch: ['m3 17-1 5 5-1L21 7a2.1 2.1 0 0 0-4-4L3 17ZM14 6l4 4M4 17l3 3']
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({
      viewBox: '0 0 24 24',
      width: String(size),
      height: String(size),
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      class: 'action-icon'
    })) {
      svg.setAttribute(k, v);
    }
    for (const d of iconPaths || paths[name] || paths.files) {
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  function attachFolder() {
    const key = draftKey();
    openFolderPicker(
      state.chat?.workspace || state.workspace,
      async path => {
        add(await api('/attachments/folder', 'POST', { path }), key);
      },
      undefined,
      { projects: false }
    );
  }

  function renderMenu() {
    const focus = menu.contains(document.activeElement) ? document.activeElement.id : null;
    const p = currentProvider();
    const nativePlan = p?.nativePlan || ['claude', 'antigravity'].includes(p?.id);
    const attachments = [
      { id: 'files', label: '添加文件或图片', description: '添加到这条消息', onClick: () => fileInput.click(), allowDuringRun: true },
      { id: 'folder', label: '添加文件夹', description: '仅附加路径，不改变工作目录', onClick: attachFolder, allowDuringRun: true },
      { id: 'sketch', label: '绘图', description: '绘制草图', onClick: openSketch, allowDuringRun: true }
    ];
    const modes = [
      p?.id === 'codex' && p.nativeGoal && { id: 'goal', label: '目标', description: '设置要持续追求的目标', onClick: openGoal },
      nativePlan && { id: 'plan', label: '计划模式', description: planActive() ? '已开启 · 点击关闭' : '开启计划模式',
        onClick: togglePlan, pressed: planActive() }
    ].filter(Boolean);
    const plugins = [...pluginMenu.values()].filter(item => !item.enabled || item.enabled())
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    menu.replaceChildren(...[attachments, modes, plugins].filter(group => group.length).flatMap((group, index) => [
      ...(index ? [el('div', { class: 'chat-menu-separator', role: 'separator' })] : []),
      ...group.map(({ id, label, description, onClick, allowDuringRun, readOnlyAction, iconPaths, pressed }) => {
        const runLocked = !!state.run && !readOnlyAction && !(state.run.takesAttachments && allowDuringRun);
        const button = el('button', {
          id: 'add-' + id,
          type: 'button',
          role: pressed === undefined ? 'menuitem' : 'menuitemcheckbox',
          ...(pressed === undefined ? {} : { 'aria-checked': String(pressed) }),
          disabled: runLocked,
          title: description ? t(description) : '',
          onclick: () => { closeMenu(); onClick(); }
        }, [actionIcon(id, 18, iconPaths), el('span', { text: t(label).replace(/[.…]+$/, '') })]);
        return button;
      })
    ]));
    if (menuOpen) positionMenu();
    if (focus) {
      const buttons = [...menu.querySelectorAll('button:not([disabled])')];
      (buttons.find(button => button.id === focus) || buttons[0])?.focus();
    }
  }

  function shell(dialog, title, body, actions = []) {
    const standard = dialog.classList.contains('sp-dialog-standard');
    const close = el('button', { type: 'button', class: standard ? 'icon-button sp-close' : 'icon-button', text: standard ? '' : '×', 'aria-label': t('关闭') });
    close.onclick = () => dialog.close();
    const cancel = el('button', { type: 'button', class: 'secondary-button', text: t('取消') });
    cancel.onclick = () => dialog.close();
    if (dialog.classList.contains('sp-dialog')) {
      cancel.classList.add('sp-btn', 'sp-btn-ghost');
      for (const button of actions) button.classList.add('sp-btn');
    }
    dialog.replaceChildren(
      el('div', { class: 'dialog-heading' }, [el('h2', { text: t(title) }), close]),
      el('div', { class: 'dialog-body' }, body),
      el('div', { class: 'dialog-footer' }, [cancel, ...actions])
    );
    dialog.showModal();
    return dialog;
  }

  const imageSource = row => '/api/attachments/' + encodeURIComponent(row.id) + '/preview';
  const isImage = row => row.mime?.startsWith('image/');
  const inEnglish = () => document.documentElement?.lang === 'en';

  function attachmentTitle(row) {
    const name = row.path || row.name;
    if (!Number.isFinite(row.size)) return name;
    const unit = row.size >= 1024 ** 2 ? 'MB' : row.size >= 1024 ? 'KB' : 'B';
    const size = row.size / { MB: 1024 ** 2, KB: 1024, B: 1 }[unit];
    return name + ' · ' + Number(size.toFixed(1)) + ' ' + unit;
  }

  function attachmentList(rows, removable = false, key = draftKey()) {
    const options = typeof removable === 'object' ? removable : null;
    removable = options ? !!options.onRemove : removable;
    const compact = removable || options?.compact;
    const pictures = compact ? rows.filter(isImage) : [];
    return el(
      'div',
      { class: 'attachment-list' },
      rows.map((row, index) => {
        const iconKind = row.kind === 'folder' ? 'folder' : row.kind === 'web' ? 'web' : 'file';
        const image = isImage(row)
          ? el('img', { src: imageSource(row), alt: removable ? '' : row.name })
          : null;
        const open = el(
          'button',
          { type: 'button', class: 'attachment-open', title: removable ? attachmentTitle(row) : row.name },
          [
            image || el('span', { class: 'attachment-icon', 'aria-hidden': 'true' }, [actionIcon(iconKind, removable ? 21 : 15)]),
            ...(image && compact ? [] : [el('span', { class: 'attachment-name', text: row.name })])
          ]
        );
        if (image && compact) open.setAttribute('aria-label', row.name);
        open.onclick = () => image && pictures.length > 1 ? previewGallery(pictures, row) : preview(row, removable);
        const path = row.kind === 'web' || (image && removable) ? null : row.path;
        if (image || path) {
          globalThis.StarportFiles?.bindMenu(open, path && encodeURIComponent(path),
            { path, folder: row.kind === 'folder' }, image);
        }
        const chip = el('div', { class: 'attachment-chip' + (image && compact ? ' is-image' : '') }, [open]);
        if (removable) {
          const remove = el('button', {
            type: 'button',
            class: 'attachment-remove',
            text: '×',
            'aria-label': t('移除附件 {name}', { name: row.name })
          });
          remove.onclick = () => {
            if (options?.onRemove) return options.onRemove(row);
            const restoreFocus = document.activeElement === remove;
            const next = read(key).filter(r => r.id !== row.id);
            write(next, key);
            if (restoreFocus) {
              const adjacent = attachmentStrip.children[Math.min(index, next.length - 1)];
              (adjacent?.querySelector('.attachment-open') ?? prompt).focus();
            }
          };
          chip.append(remove);
        }
        return chip;
      })
    );
  }

  function downloadAttachment(row) {
    return el('a', {
      class: 'primary-button',
      href: '/api/attachments/' + encodeURIComponent(row.id) + '/download',
      download: row.name,
      text: t('下载')
    });
  }

  function previewGallery(pictures, first) {
    const dialog = $('#attachment-dialog');
    let index = pictures.indexOf(first);
    const caption = el('p', { class: 'muted' });
    const image = el('img', { class: 'attachment-preview', tabindex: '0' });
    const count = el('output', { class: 'attachment-gallery-count', 'aria-live': 'polite' });
    const download = downloadAttachment(first);
    const previousLabel = inEnglish() ? 'Previous image' : '上一张';
    const nextLabel = inEnglish() ? 'Next image' : '下一张';
    const previous = el('button', { type: 'button', class: 'sp-btn sp-btn-icon sp-btn-ghost', 'aria-label': previousLabel, title: previousLabel },
      [actionIcon('previous', 16, ['m15 5-7 7 7 7'])]);
    const next = el('button', { type: 'button', class: 'sp-btn sp-btn-icon sp-btn-ghost', 'aria-label': nextLabel, title: nextLabel },
      [actionIcon('next', 16, ['m9 5 7 7-7 7'])]);
    const navigation = el('div', { class: 'attachment-gallery-nav' }, [previous, count, next]);
    function show(offset) {
      index = (index + offset + pictures.length) % pictures.length;
      const row = pictures[index];
      caption.textContent = image.alt = download.download = row.name;
      image.src = imageSource(row);
      download.href = '/api/attachments/' + encodeURIComponent(row.id) + '/download';
      count.textContent = (index + 1) + ' / ' + pictures.length;
    }
    previous.onclick = () => show(-1);
    next.onclick = () => show(1);
    show(0);
    globalThis.StarportFiles?.bindMenu(image, null, {}, image);
    shell(dialog, '附件预览', [caption, image], [navigation, download]);
    const keys = new AbortController();
    dialog.addEventListener('keydown', event => {
      if (!dialog.open || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      show(event.key === 'ArrowLeft' ? -1 : 1);
    }, { signal: keys.signal });
    dialog.addEventListener('close', () => keys.abort(), { once: true });
  }

  async function preview(row, draft = false) {
    const dialog = $('#attachment-dialog');
    const content = [el('p', { class: 'muted', text: row.name })];
    if (isImage(row)) {
      const image = el('img', {
        class: 'attachment-preview',
        src: imageSource(row),
        alt: row.name,
        tabindex: '0'
      });
      const path = draft ? null : row.path;
      globalThis.StarportFiles?.bindMenu(image, path && encodeURIComponent(path), { path }, image);
      content.push(image);
    } else if (row.kind === 'web' || (row.kind === 'file' && row.mime === 'text/plain' && /\.txt$/i.test(row.name || ''))) {
      try {
        const data = await api('/attachments/' + row.id + '/preview');
        content.push(el('p', { class: 'muted', text: data.path }), el('pre', { class: 'web-preview', text: data.text }));
      } catch (error) {
        toast(error.message);
        return;
      }
    } else {
      content.push(el('p', { class: 'path-display', text: row.path }));
    }
    const actions = ['folder', 'web'].includes(row.kind) ? [] : [downloadAttachment(row)];
    shell(dialog, '附件预览', content, actions);
  }

  const attachmentsRoot = $('#composer-attachments');
  const attachmentStrip = el('div', { class: 'composer-attachment-strip' });
  attachmentsRoot.append(attachmentStrip);
  let attachmentTools;
  let renderedDraft;
  let renderedAttachments;

  function updateAttachmentEdges() {
    const { scrollLeft, scrollWidth, clientWidth } = attachmentStrip;
    attachmentStrip.dataset.fadeStart = String(scrollLeft > 1);
    attachmentStrip.dataset.fadeEnd = String(scrollWidth - clientWidth - scrollLeft > 1);
  }

  attachmentStrip.addEventListener('scroll', updateAttachmentEdges, { passive: true });
  attachmentStrip.addEventListener('wheel', event => {
    if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const { scrollLeft, scrollWidth, clientWidth } = attachmentStrip;
    if (event.deltaY < 0 ? scrollLeft <= 0 : scrollLeft + clientWidth >= scrollWidth - 1) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? clientWidth : 1;
    attachmentStrip.scrollBy({
      left: event.deltaY * unit,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    });
  }, { passive: false });
  if (typeof ResizeObserver === 'function') new ResizeObserver(updateAttachmentEdges).observe(attachmentStrip);

  function renderDraftAttachments() {
    const key = draftKey();
    const rows = read(key);
    const signature = JSON.stringify([rows, busy > 0, inEnglish()]);
    if (key === renderedDraft && signature === renderedAttachments) return;
    const scrollLeft = key === renderedDraft ? attachmentStrip.scrollLeft : 0;
    renderedDraft = key;
    renderedAttachments = signature;
    attachmentStrip.replaceChildren(...attachmentList(rows, true, key).children);
    attachmentsRoot.hidden = !rows.length && !busy;
    attachmentTools?.remove();
    attachmentTools = null;
    if (busy) {
      attachmentStrip.append(el('span', { class: 'attachment-loading', role: 'status', text: t('正在添加附件…') }));
    }
    if (rows.length >= 5) {
      const label = inEnglish() ? 'Draft attachments' : '草稿附件';
      const count = el('button', {
        type: 'button', class: 'composer-attachment-count', text: rows.length,
        'aria-label': label + ' · ' + rows.length, 'aria-expanded': 'false', 'aria-controls': 'composer-clear-attachments'
      });
      const clear = el('button', {
        id: 'composer-clear-attachments', type: 'button', class: 'composer-clear-attachments',
        text: t('清空'), disabled: busy > 0
      });
      count.onclick = () => count.setAttribute('aria-expanded', count.getAttribute('aria-expanded') === 'false');
      clear.onclick = () => {
        write([], key);
        prompt.focus();
      };
      attachmentTools = el('div', { class: 'composer-attachment-tools' }, [count, clear]);
      attachmentsRoot.append(attachmentTools);
    }
    attachmentStrip.scrollLeft = scrollLeft;
    updateAttachmentEdges();
  }

  const renderListeners=new Set();
  function render() {
    plus.setAttribute('aria-label', t('添加'));
    renderDraftAttachments();
    renderComposerAction();

    const mode = $('#composer-mode');
    mode.replaceChildren();
    if (opts().mode === 'goal') {
      const button = el(
        'button',
        {
          type: 'button',
          class: 'mode-chip',
          disabled: !!state.run,
          title: opts().objective || t('目标')
        },
        [actionIcon('goal', 13), el('span', { text: t('目标模式') })]
      );
      button.onclick = openGoal;
      mode.append(button);
    } else if (planActive()) {
      const button = el(
        'button',
        {
          type: 'button',
          class: 'mode-chip',
          disabled: !!state.run,
          title: t('已开启 · 点击关闭')
        },
        [actionIcon('plan', 13), el('span', { text: t('计划模式') })]
      );
      button.onclick = togglePlan;
      mode.append(button);
    }

    mode.hidden = !mode.children.length;
    if (menuOpen) renderMenu();
    for(const listener of renderListeners){
      try{listener();}catch(error){console.warn('Composer plugin render failed',error);}
    }
  }

  async function uploadFilesRaw(files, kind) {
    const rows = [];
    for (const file of files) {
      if (file.size > 8 * 1024 * 1024) throw new Error(t('附件无效或超过 8 MB'));
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      rows.push(await api('/attachments', 'POST', { name: file.name, data, kind }));
    }
    return rows;
  }

  async function uploadFiles(files, kind) {
    const key = draftKey();
    busy++;
    render();
    try {
      if (read(key).length + files.length > 16) throw new Error(t('每条消息最多添加 16 个附件'));
      for (const row of await uploadFilesRaw(files, kind)) add(row, key);
    } catch (error) {
      toast(error.message);
    } finally {
      busy--;
      render();
    }
  }

  fileInput.onchange = () => {
    uploadFiles([...fileInput.files]);
    fileInput.value = '';
  };

  $('#composer').addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) {
      event.preventDefault();
      $('#composer').classList.add('drag-over');
    }
  });
  $('#composer').addEventListener('dragleave', () => $('#composer').classList.remove('drag-over'));
  $('#composer').addEventListener('drop', event => {
    event.preventDefault();
    $('#composer').classList.remove('drag-over');
    if (state.run && !state.run.takesAttachments) return;
    const files = [...event.dataTransfer.files];
    if (files.length) uploadFiles(files);
  });
  $('#prompt').addEventListener('paste', event => {
    const clipboard = globalThis.StarportMessageClipboard;
    if (!clipboard) {
      const files = Array.from(event.clipboardData?.files || []);
      if (files.length && (!state.run || state.run.takesAttachments)) {
        event.preventDefault();
        void uploadFiles(files);
      }
      return;
    }
    const key = draftKey();
    clipboard.paste(event, {
      readRows: () => read(key), commit: rows => write(rows, key), busy: withBusy,
      blocked: () => draftKey() === key && state.run && !state.run.takesAttachments ? '当前任务不支持粘贴附件。' : ''
    });
  });

  function togglePlan() {
    if (state.run) return;
    const p = currentProvider();
    if (!p) return;
    const active = planActive();
    const updated = {};
    if (p.id === 'claude') updated.permissionMode = active ? 'dontAsk' : 'plan';
    else if (p.id === 'codex') updated.mode = active ? 'chat' : 'plan';
    else if (p.id === 'antigravity') updated.mode = active ? 'auto' : 'plan';
    else return;
    saveOptions(p, updated);
    renderFeatures();
  }

  function openGoal() {
    if (currentId() !== 'codex' || !currentProvider()?.nativeGoal) return;
    const revision = viewRevision;
    const current = () => revision === viewRevision && currentProvider()?.id === 'codex';
    const dialog = $('#action-dialog');
    const objective = el('textarea', {
      id: 'goal-objective',
      rows: '4',
      maxlength: '4000',
      placeholder: t('你希望完成什么？'),
      value: opts().objective || ''
    });
    const budget = el('input', {
      id: 'goal-budget',
      type: 'number',
      min: '1',
      value: opts().tokenBudget || '',
      placeholder: t('可选；留空不设置预算')
    });
    const save = el('button', { type: 'button', class: 'primary-button', text: t('设置目标') });
    save.onclick = () => {
      if (!current()) return dialog.close();
      if (budget.value && (!Number.isSafeInteger(Number(budget.value)) || Number(budget.value) < 1)) {
        budget.reportValidity();
        return;
      }
      saveOptions(currentProvider(), {
        ...opts(),
        mode: 'goal',
        objective: objective.value.trim(),
        tokenBudget: budget.value ? Number(budget.value) : ''
      });
      renderFeatures();
      dialog.close();
      $('#prompt').focus();
    };
    const off = el('button', { type: 'button', class: 'secondary-button', text: t('关闭目标模式') });
    off.onclick = () => {
      if (!current()) return dialog.close();
      saveOptions(currentProvider(), { ...opts(), mode: 'chat' });
      renderFeatures();
      dialog.close();
    };
    shell(
      dialog,
      '目标',
      [
        el('label', {}, [t('目标'), objective]),
        el('label', {}, [t('目标 Token 预算'), budget]),
        el('p', { class: 'muted', text: t('发送下一条消息时开始推进；可随时暂停。') })
      ],
      [...(opts().mode === 'goal' ? [off] : []), save]
    );
  }

  const sketches = new Map();

  function registerMenuItem(item) {
    if (pluginMenu.has(item.id)) throw new Error('Composer menu item already registered: ' + item.id);
    pluginMenu.set(item.id, item);
    if (menuOpen) renderMenu();
    return () => {
      if (pluginMenu.get(item.id) !== item) return;
      pluginMenu.delete(item.id);
      if (menuOpen) renderMenu();
    };
  }

  function registerBeforeSend(fn) {
    const hook = { fn };
    sendHooks.add(hook);
    return () => sendHooks.delete(hook);
  }

  async function beforeSend(text) {
    for (const hook of [...sendHooks]) {
      if (sendHooks.has(hook)) await hook.fn(text);
    }
  }

  async function withBusy(fn) {
    busy++;
    render();
    try { return await fn(); }
    finally { busy--; render(); }
  }

  function openSketch() {
    const key = draftKey();
    const dialog = $('#sketch-dialog');
    const canvas = el('canvas', { id: 'sketch-canvas', width: '1200', height: '720', 'aria-label': t('草图画布') });
    const ctx = canvas.getContext('2d');
    const drawing = sketches.get(key) || { strokes: [], redo: [] };
    sketches.set(key, drawing);
    let stroke = null;
    let erasing = false;

    const color = el('input', { id: 'sketch-color', type: 'color', value: '#252525', 'aria-label': t('画笔颜色') });
    const width = el('input', { id: 'sketch-width', type: 'range', min: '1', max: '30', value: '4', 'aria-label': t('画笔粗细') });
    const undo = el('button', { type: 'button', class: 'secondary-button', text: t('撤销') });
    const redo = el('button', { type: 'button', class: 'secondary-button', text: t('重做') });
    const eraser = el('button', { id: 'sketch-eraser', type: 'button', class: 'secondary-button', 'aria-pressed': 'false', text: t('橡皮擦') });
    const clear = el('button', { type: 'button', class: 'secondary-button', text: t('清空') });
    const attach = el('button', { id: 'sketch-attach', type: 'button', class: 'primary-button', text: t('附加草图') });

    function draw() {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 1200, 720);
      for (const line of [...drawing.strokes, ...(stroke ? [stroke] : [])]) {
        ctx.strokeStyle = line.color;
        ctx.fillStyle = line.color;
        ctx.lineWidth = line.width;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        line.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        if (line.points.length === 1) {
          ctx.beginPath();
          ctx.arc(...line.points[0], line.width / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      undo.disabled = !drawing.strokes.length;
      redo.disabled = !drawing.redo.length;
      attach.disabled = !drawing.strokes.length;
    }

    const point = event => {
      const rect = canvas.getBoundingClientRect();
      return [
        ((event.clientX - rect.left) * 1200) / rect.width,
        ((event.clientY - rect.top) * 720) / rect.height
      ];
    };
    canvas.onpointerdown = event => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      stroke = {
        color: erasing ? '#fff' : color.value,
        width: Number(width.value) * (erasing ? 4 : 1),
        points: [point(event)]
      };
      draw();
    };
    canvas.onpointermove = event => {
      if (stroke) {
        stroke.points.push(point(event));
        draw();
      }
    };
    const finish = () => {
      if (stroke) {
        drawing.strokes.push(stroke);
        drawing.redo = [];
        stroke = null;
        draw();
      }
    };
    canvas.onpointerup = finish;
    canvas.onpointercancel = finish;
    undo.onclick = () => {
      if (drawing.strokes.length) drawing.redo.push(drawing.strokes.pop());
      draw();
    };
    redo.onclick = () => {
      if (drawing.redo.length) drawing.strokes.push(drawing.redo.pop());
      draw();
    };
    eraser.onclick = () => {
      erasing = !erasing;
      eraser.setAttribute('aria-pressed', String(erasing));
    };
    clear.onclick = () => {
      drawing.strokes = [];
      drawing.redo = [];
      draw();
    };
    attach.onclick = async () => {
      attach.disabled = true;
      busy++;
      render();
      try {
        add(
          await api('/attachments', 'POST', {
            name: t('草图') + '-' + Date.now() + '.png',
            kind: 'sketch',
            data: canvas.toDataURL('image/png').split(',')[1]
          }),
          key
        );
        sketches.delete(key);
        dialog.close();
      } catch (error) {
        toast(error.message);
        attach.disabled = false;
      } finally {
        busy--;
        render();
      }
    };
    shell(
      dialog,
      '绘制草图',
      [el('div', { class: 'sketch-toolbar' }, [color, width, eraser, undo, redo, clear]), canvas],
      [attach]
    );
    draw();
  }

  const result = {
    isComposing,
    cancelComposition() { composition = null; },
    afterComposition(key, update) {
      if (!isComposing(key)) return false;
      composition.updates.push(update);
      return true;
    },
    render,
    resizePrompt: resizeInput,
    attachmentList, uploadFilesRaw,
    registerMenuItem,
    registerBeforeSend,
    onRender(listener) {renderListeners.add(listener);return ()=>renderListeners.delete(listener);},
    beforeSend,
    draftKey: () => draftKey(),
    readAttachments: read,
    withBusy,
    openDialog: (title, body, actions) => shell($('#action-dialog'), title, body, actions),
    ids: () => read().map(row => row.id),
    hasImages: (ids = null) => read().some(row => row.mime?.startsWith('image/') && (!ids || ids.includes(row.id))),
    get busy() {
      return busy > 0;
    },
    clear(key = draftKey()) {
      write([], key);
    },
    // An attachment uploaded elsewhere (a picture taken from the LaTeX PDF). Every Starport tab
    // hears about it and they share the draft, so the same one is added only once.
    attach(row, key = draftKey()) {
      if (!row?.id || read(key).some(item => item.id === row.id)) return false;
      add(row, key);
      return true;
    },
    consume(ids, key = draftKey()) {
      const sent = new Set(ids);
      write(read(key).filter(row => !sent.has(row.id)), key);
    },
    moveDraft(from, to) {
      write(read(from), to);
      localStorage.removeItem(attachmentKey(from));
    }
  };
  render();
  return result;
})();
