'use strict';

// Shared building blocks for Starport's dialogs: DOM helpers, line icons, the one shared dialog,
// anchored menus, segmented controls and the provider / model / effort picker.
// workflows.js, agents-room.js and prompt-snippets.js all draw with these.
globalThis.StarportUI = (() => {
  const PROVIDER_LABELS = {
    codex: 'Codex',
    antigravity: 'Antigravity',
    claude: 'Claude Code',
    deepseek: 'DeepSeek',
    kimi: 'Kimi Code',
    zcode: 'ZCode (GLM)',
    qwen: 'Qwen Code',
    grok: 'Grok Build',
    codebuddy: 'CodeBuddy Code',
    qoder: 'Qoder CLI',
    qodercn: 'Qoder CLI CN',
    mcode: 'MiniMax Code',
    opencode: 'OpenCode',
    copilot: 'GitHub Copilot CLI',
    ollama: 'Ollama'
  };
  function syncProviderLabels(providers) {
    for (const id of Object.keys(PROVIDER_LABELS)) if (id.startsWith('acp-')) delete PROVIDER_LABELS[id];
    for (const provider of providers) if (provider.custom) PROVIDER_LABELS[provider.id] = provider.name;
  }
  const tr = (text, values) => globalThis.StarportI18n?.t(text, values) || text;
  const effortLabels = new Map([
    ['minimal', '最低'], ['low', '低'], ['medium', '中'], ['high', '高'],
    ['xhigh', '极高'], ['max', '最高'], ['ultra', '超高'], ['default', '模型默认']
  ]);
  const effortName = (value, label = value) => tr(effortLabels.get(value) || label);
  // --- small DOM helpers --------------------------------------------------------------------
  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (typeof v === 'function') node[k] = v;
      else if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'value') node.value = v;
      else if (k === 'checked') node.checked = v;
      else if (k === 'disabled') node.disabled = v;
      else if (k === 'hidden') node.hidden = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child != null && child !== false) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  };

  const svg = (body, fill = false) =>
    `<svg viewBox="0 0 24 24" width="14" height="14" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICONS = {
    external: svg('<path d="M7 17 17 7M7 7h10v10"/>'),
    recheck: svg('<path d="M20 10a8.2 8.2 0 1 0-.9 6M20 4v6h-6"/>'),
    star: svg('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>'),
    heart: svg('<path d="M20.8 8.7c0 4.2-8.8 9.8-8.8 9.8s-8.8-5.6-8.8-9.8A4.6 4.6 0 0 1 12 6.8a4.6 4.6 0 0 1 8.8 1.9z"/>'),
    chat: svg('<path d="M20 14a3 3 0 0 1-3 3H9l-5 3V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z"/>'),
    chevronsUpDown: svg('<path d="m7 9 5-5 5 5m-10 6 5 5 5-5"/>'),
    collab: svg('<circle cx="12" cy="6" r="2.4"/><circle cx="5" cy="17" r="2.4"/><circle cx="19" cy="17" r="2.4"/><path d="m10.7 8-4.4 7m7-7 4.4 7M7.5 17h9"/>'),
    flow: svg('<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="12" r="2.2"/><circle cx="6" cy="18" r="2.2"/><path d="M8.2 6.9 15.8 11M8.2 17.1l7.6-4.1"/>'),
    at: svg('<circle cx="12" cy="12" r="3.6"/><path d="M15.6 9v4.4a2.4 2.4 0 0 0 4.8 0V12a8.4 8.4 0 1 0-3.3 6.7"/>'),
    play: svg('<path d="M8 5.8v12.4L18 12z"/>'),
    stop: svg('<rect x="7" y="7" width="10" height="10" rx="1.6"/>'),
    chevron: svg('<path d="m9 6 6 6-6 6"/>'),
    reply: svg('<path d="M9.5 7 4.5 12l5 5"/><path d="M4.5 12H14a6 6 0 0 1 6 6v1"/>'),
    ledger: svg('<path d="M5.5 4.5H16a2.5 2.5 0 0 1 2.5 2.5v13H8a2.5 2.5 0 0 1-2.5-2.5z"/><path d="M5.5 17.5A2.5 2.5 0 0 1 8 15h10.5M9 8.5h6M9 11.5h4"/>'),
    save: svg('<path d="M7 4h10v16l-5-3.6L7 20z"/><path d="M12 7.8v5M9.5 10.3h5"/>'),
    process: svg('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="m7.5 10 2.5 2-2.5 2M12.5 14.5h4"/>'),
    clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
    sliders: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
    plus: svg('<path d="M12 5.5v13M5.5 12h13"/>'),
    more: svg('<circle cx="5.5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18.5" cy="12" r="1.5"/>', true),
    alert: svg('<path d="M12 4.5 3.5 19.5h17z"/><path d="M12 10v4M12 17v.01"/>'),
    check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
    cross: svg('<path d="M7 7l10 10M17 7 7 17"/>'),
    up: svg('<path d="M12 18.5v-13M7 10.5l5-5 5 5"/>'),
    down: svg('<path d="M12 5.5v13M7 13.5l5 5 5-5"/>'),
    pencil: svg('<path d="m4.5 16-.5 4 4-.5L19 8.5 15.5 5 4.5 16ZM13.5 7l3.5 3.5"/>'),
    trash: svg('<path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7"/>'),
    folder: svg('<path d="M3.5 7V5.5a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5v10.5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5z"/>'),
    pause: svg('<path d="M9 6.5v11M15 6.5v11"/>'),
    eyeOff: svg('<path d="M3.5 12S6.5 6.5 12 6.5c1.3 0 2.5.3 3.6.8M20.5 12s-3 5.5-8.5 5.5c-1.3 0-2.5-.3-3.6-.8"/><path d="M10 10.1a2.7 2.7 0 0 0 3.9 3.8M5 5l14 14"/>'),
    exam: svg('<path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h5"/><path d="M8.5 8h6M8.5 11.5h4"/><path d="m14.5 19.5 5-5a1.4 1.4 0 0 0-2-2l-5 5-.7 2.7z"/>'),
    book: svg('<path d="M12 6.5C10.3 5.2 7.9 4.5 4.5 4.5v13c3.4 0 5.8.7 7.5 2 1.7-1.3 4.1-2 7.5-2v-13c-3.4 0-5.8.7-7.5 2z"/><path d="M12 6.5v13"/>')
  };

  function icon(name, className = 'room-icon') {
    const node = el('span', { class: className, 'aria-hidden': 'true' });
    node.innerHTML = ICONS[name] || '';
    return node;
  }

  // A picture can arrive after its placeholder was drawn. The page would reuse that
  // placeholder for the same address, so later requests carry a new version.
  const avatarVersions = new Map();
  const avatarPainters = new WeakMap();
  const avatarRetries = [2000, 8000, 30000];

  function avatarUrl(name) {
    const version = avatarVersions.get(name);
    return `/api/world/companion-avatar?name=${encodeURIComponent(name)}` + (version ? '&v=' + version : '');
  }

  function refreshAvatar(name, version) {
    if (!name || !version || avatarVersions.get(name) === version) return;
    avatarVersions.set(name, version);
    for (const wrap of document.querySelectorAll('[data-avatar-image]')) {
      if (wrap.dataset.avatarImage === name) avatarPainters.get(wrap)?.();
    }
    // Profile pictures and the enlarged view use plain images.
    for (const img of document.querySelectorAll('img[src]')) {
      if (img.closest('[data-avatar-image]')) continue;
      const url = new URL(img.src, location.href);
      if (url.origin !== location.origin) continue;
      const shown = url.pathname === '/api/world/companion-avatar' ? url.searchParams.get('name')
        : url.pathname.startsWith('/world/companion-avatars/') ? url.pathname.split('/').pop() : '';
      if (shown !== name) continue;
      url.searchParams.set('v', version);
      img.src = url.pathname + url.search;
    }
  }

  function avatar(c, className = 'room-avatar') {
    if (!c?.avatarImage) return el('span', { class: className, 'aria-hidden': 'true', text: c?.avatar || '·' });
    let wrap, latest, attempts = 0;
    const picture = extra => el('img', {
      class: 'room-avatar-img', src: avatarUrl(c.avatarImage), alt: '', draggable: 'false', ...extra
    });
    const failed = () => {
      if (!wrap) return;
      wrap.className = className;
      wrap.replaceChildren();
      wrap.textContent = c.avatar || '·';
      if (attempts < avatarRetries.length) {
        const timer = setTimeout(() => { if (wrap.isConnected) load(); }, avatarRetries[attempts++]);
        timer?.unref?.();
      }
    };
    // Keep what is on screen until the new picture is ready.
    const load = () => {
      const img = latest = picture({
        onload: () => {
          if (img !== latest) return;
          wrap.classList.add('has-image');
          wrap.replaceChildren(img);
        },
        onerror: () => { if (img === latest && !wrap.querySelector('img')) failed(); }
      });
    };
    wrap = el('span', { class: className + ' has-image', 'aria-hidden': 'true', 'data-avatar-image': c.avatarImage },
      [picture({ onerror: failed })]);
    avatarPainters.set(wrap, load);
    return wrap;
  }

  function previewAvatars(people, { label = people.map(person => person.name).join(tr('、')), title = label, limit = 3 } = {}) {
    const visible = people.slice(0, limit);
    const more = people.length - visible.length;
    return el('span', { class: 'composer-avatars', title, role: label ? 'img' : null, 'aria-label': label || null }, [
      ...visible.map(person => avatar(person)),
      more ? el('span', { class: 'composer-avatars-more', text: '+' + more, 'aria-hidden': 'true' }) : null
    ]);
  }

  function iconButton(name, label, onclick, className = 'room-tool') {
    return el('button', { type: 'button', class: className, title: label, 'aria-label': label, onclick }, [icon(name)]);
  }

  function replyHeader(author, gear, model) {
    const label = gear || model;
    return el('div', { class: 'message-header companion-reply-header' }, [
      avatar({ ...author, avatar: author.avatar || author.name?.[0] }),
      el('strong', { text: author.name }),
      label ? el('span', {
        class: 'message-model', text: label,
        title: gear && model && gear !== model ? gear + ' · ' + model : label
      }) : null
    ]);
  }

  function textAction(label, onclick, disabled = false) {
    return el('button', { type: 'button', class: 'room-text-action', text: label, disabled, onclick });
  }

  // A picture the user added: hovering its tile shows a small button that deletes it.
  function removableTile(tile, label, onRemove) {
    return el('span', { class: 'sp-removable' }, [tile,
      el('button', { type: 'button', class: 'sp-removable-x', title: label, 'aria-label': label, onclick: onRemove })]);
  }

  function fastModeDescription(provider, models, modelId, { global = false } = {}) {
    const exact = modelId && models?.find(model => model.id === modelId);
    const aliases = !exact && modelId ? models?.filter(model => model.resolvedModel === modelId) : null;
    const current = exact || (aliases?.length === 1 ? aliases[0] : null);
    const unsupported = provider === 'claude' ? current?.supportsFastMode === false :
      provider === 'codex' && Array.isArray(current?.serviceTiers) &&
      !current.serviceTiers.some(tier => (tier?.id ?? tier) === 'priority');
    const description = tr(unsupported ? '当前模型不支持快速模式。' :
      provider === 'claude' ? '仅支持的模型与账户可用，可能增加额度消耗。' : '可能消耗更多额度');
    return global ? tr('全局生效 · {description}', { description }) : description;
  }

  function optionSwitch(label, attrs, description = '') {
    const hintId = attrs.id + '-hint';
    const input = el('input', {
      ...attrs, type: 'checkbox', 'aria-label': tr(label),
      ...(description ? { 'aria-describedby': hintId } : {})
    });
    return el('label', { class: 'harness-option-switch' }, [
      el('span', { class: 'harness-option-copy' }, [
        el('span', { text: tr(label) }),
        description ? el('span', { id: hintId, class: 'harness-option-hint', text: description }) : null
      ]),
      input,
      el('span', { class: 'harness-option-track', 'aria-hidden': 'true' })
    ]);
  }

  function field(label, control, hint = '', action = null) {
    const hintNode = hint ? el('span', { class: 'room-field-hint', text: hint }) : null;
    const single = ['INPUT', 'SELECT', 'TEXTAREA'].includes(String(control?.tagName || control?.tag || '').toUpperCase());
    if (!action && single) return el('label', { class: 'room-field' }, [el('span', { class: 'room-field-label', text: label }), control, hintNode]);
    // A button or a multi-control stack inside a <label> would misdirect clicks onto the first control.
    return el('div', { class: 'room-field' }, [
      action
        ? el('div', { class: 'room-field-head' }, [el('span', { class: 'room-field-label', text: label }), action])
        : el('span', { class: 'room-field-label', text: label }),
      control,
      hintNode
    ]);
  }

  // --- the shared dialog --------------------------------------------------------------------
  let cleanup = null;

  function dialogNode() {
    let dialog = document.getElementById('agent-desk-dialog');
    if (dialog) return dialog;
    dialog = el('dialog', { id: 'agent-desk-dialog', class: 'agent-desk-dialog' });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      cleanup?.();
      cleanup = null;
    });
    document.body.append(dialog);
    return dialog;
  }

  function showDialog({ title, eyebrow = '', lead = null, body = [], footer = null, onsubmit = null, size = '', focus = null, onclose = null, showSubmitError = false }) {
    const dialog = dialogNode();
    cleanup?.();
    cleanup = onclose;
    dialog.className = 'agent-desk-dialog' + (size ? ' ' + size : '');
    dialog.tabIndex = -1;
    const standard = size.split(' ').includes('sp-dialog-standard');
    const close = el('button', { type: 'button', class: standard ? 'icon-button sp-close' : 'icon-button', text: standard ? '' : '×', 'aria-label': tr('关闭'), onclick: () => dialog.close() });
    const errorNotice = showSubmitError ? el('p', { class: 'room-dialog-submit-error', role: 'alert', hidden: true }) : null;
    const parts = [
      el('div', { class: 'dialog-heading' }, [
        el('div', { class: 'room-dialog-title' }, [
          lead,
          el('div', {}, [eyebrow ? el('p', { class: 'eyebrow', text: eyebrow }) : null, el('h2', { text: title })])
        ]),
        close
      ]),
      el('div', { class: 'dialog-body room-dialog-body' }, body),
      errorNotice,
      footer ? el('div', { class: 'dialog-footer' }, footer) : null
    ];
    const shell = el(onsubmit ? 'form' : 'div', { class: 'room-dialog-shell' }, parts);
    if (onsubmit) {
      let busy = false;
      shell.onsubmit = async e => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        const submit = shell.querySelector('.dialog-footer [type=submit]');
        if (submit) submit.disabled = true;
        if (errorNotice) errorNotice.hidden = true;
        try {
          await onsubmit(e);
        } catch (error) {
          if (errorNotice) {
            errorNotice.textContent = error.message;
            errorNotice.hidden = false;
          }
          toast(error.message);
        } finally {
          busy = false;
          if (submit) submit.disabled = false;
        }
      };
    }
    dialog.replaceChildren(shell);
    if (!dialog.open) dialog.showModal();
    // Without this the close button takes focus and wears a focus ring the moment the dialog opens.
    (focus || dialog).focus();
    return { dialog, shell };
  }

  function isCurrentDialog(shell) {
    const dialog = document.getElementById('agent-desk-dialog');
    return !!dialog?.open && dialog.children[0] === shell;
  }

  function closeDialog(expectedShell) {
    const dialog = document.getElementById('agent-desk-dialog');
    if (expectedShell?.className === 'room-dialog-shell' && !isCurrentDialog(expectedShell)) return;
    if (dialog?.open) dialog.close();
  }

  function confirmDialog({ title, eyebrow = '', text, confirm = tr('确定'), danger = false, action, back = null }) {
    const cancel = el('button', { type: 'button', class: 'secondary-button sp-btn sp-btn-ghost', text: tr('取消'), onclick: () => (back ? back() : closeDialog()) });
    const ok = el('button', { type: 'submit', class: danger ? 'danger-button sp-btn sp-btn-danger' : 'primary-button sp-btn', text: confirm });
    showDialog({
      size: 'sp-dialog',
      eyebrow,
      title,
      body: [el('p', { class: 'room-dialog-note', text })],
      footer: [cancel, ok],
      focus: danger ? cancel : ok,
      onsubmit: async () => {
        await action();
      }
    });
  }

  // A small menu anchored to a button, styled like the chat and room menus.
  let menuNode = null;
  let menuAnchor = null;
  let menuAnchorRect = null;

  function closeMenu(focus = false) {
    if (!menuNode) return;
    menuNode.remove();
    menuAnchor?.setAttribute('aria-expanded', 'false');
    if (focus) menuAnchor?.focus({ preventScroll: true });
    menuNode = menuAnchor = menuAnchorRect = null;
  }

  function menuItem(item) {
    const label = String(item.label).replace(/(?:…|\.\.\.)+$/, '');
    const node = el('button', {
      type: 'button',
      role: item.role || 'menuitem',
      'aria-checked': item.checked == null ? null : String(item.checked),
      'data-value': item.value ?? null,
      class: [item.className || (item.danger ? 'delete-action' : ''), item.hint ? 'menu-item-hinted' : ''].filter(Boolean).join(' '),
      text: item.hint || item.lead ? null : label,
      title: item.title || null,
      disabled: !!item.disabled,
      onclick: () => {
        closeMenu(true);
        return item.action();
      }
    });
    // A short muted note on the right, such as a connection state.
    if (item.lead) node.append(item.lead, el('span', { text: label }));
    else if (item.hint) node.append(el('span', { text: label }), el('span', { class: 'menu-hint', text: item.hint }));
    return node;
  }

  function menu(anchor, items, className = '', { heading, above = false, alignStart = false } = {}) {
    const reopen = menuAnchor === anchor;
    closeMenu();
    if (reopen) return;
    menuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    menuNode = el(
      'div',
      { class: 'chat-actions-menu sp-menu wf-menu' + (className ? ' ' + className : ''), role: 'menu', 'aria-label': heading || null },
      [heading ? el('div', { class: 'wf-menu-heading', text: heading, 'aria-hidden': 'true' }) : null, ...items.filter(Boolean).map(item =>
        item === '-'
          ? el('div', { class: 'chat-menu-separator', role: 'separator' })
          : item.heading ? el('div', { class: 'wf-menu-heading', text: item.heading, role: 'presentation' }) : menuItem(item)
      )]
    );
    menuNode.onkeydown = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
        return;
      }
      if (e.key === 'Tab') {
        closeMenu(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const buttons = [...menuNode.querySelectorAll('button:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement);
      buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus({ preventScroll: true });
    };
    // A modal dialog makes nodes outside it inert.
    (anchor.closest('dialog[open]') || document.body).append(menuNode);
    const rect = anchor.getBoundingClientRect();
    menuAnchorRect = rect;
    const left = alignStart ? rect.left : rect.right - menuNode.offsetWidth;
    menuNode.style.left = Math.max(8, Math.min(left, innerWidth - menuNode.offsetWidth - 8)) + 'px';
    // Anchors near the bottom, like the composer's, open the menu upwards instead of covering themselves.
    const below = !above && rect.bottom + 5 + menuNode.offsetHeight <= innerHeight - 8;
    menuNode.style.top = (below ? rect.bottom + 5 : Math.max(8, rect.top - 5 - menuNode.offsetHeight)) + 'px';
    menuNode.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', e => {
    if (menuNode && !menuNode.contains(e.target) && !menuAnchor?.contains(e.target)) closeMenu();
  });
  window.addEventListener('resize', () => closeMenu());
  document.addEventListener('scroll', e => {
    if (!menuNode || menuNode.contains(e.target)) return;
    const rect = menuAnchor.getBoundingClientRect();
    // A scroll event queued before the menu opened can arrive after positioning.
    if (!menuAnchor.isConnected || rect.top !== menuAnchorRect.top || rect.left !== menuAnchorRect.left ||
        rect.bottom !== menuAnchorRect.bottom || rect.right !== menuAnchorRect.right) closeMenu();
  }, true);

  // Segmented control in the style of the theme's language switch.
  function segmented(options, value, onchange, label) {
    const group = el('div', { class: 'language-switch wf-segmented', role: 'group', 'aria-label': label });
    const draw = current => {
      group.replaceChildren(
        ...options.map(option =>
          el('button', {
            type: 'button',
            text: option.label,
            title: option.title || null,
            'aria-pressed': String(option.value === current),
            onclick: () => {
              draw(option.value);
              onchange(option.value);
            }
          })
        )
      );
    };
    draw(value);
    return group;
  }

  // --- model picker: provider, model and effort, loaded from the provider itself -------------
  const sharedCatalog = globalThis.StarportProviderCatalog;
  const invalidateModels = provider => sharedCatalog?.invalidate(provider);
  const modelWorkspace = () => state.chat?.workspace || state.workspace || '';

  const EFFORT_FALLBACK = ['low', 'medium', 'high', 'xhigh'];

  function serviceName(id) {
    return id === 'deepseek-account' ? tr('DeepSeek 账号') : id === 'deepseek-official' ? 'DeepSeek API' : id;
  }

  function hasModel(tuning) {
    return !!tuning?.model?.trim() && (tuning.provider !== 'deepseek' || !!tuning.service?.trim());
  }

  function modelPicker({ provider = '', model = '', effort = '', service = '' } = {},
    { allowNone = false, fixedService, onModels, effortLabel = (value, label = value) => tr(label), refreshLabel = '刷新列表' } = {}) {
    const ADD_CLI = '__add_cli__';
    const installed = id => (typeof state === 'undefined' ? true : (state.providers || []).find(p => p.id === id)?.installed !== false);
    const providerSelect = el('select', {});
    // Rebuilt after a CLI is added from the ACP registry so the new tool shows up in place.
    const fillProviders = (addedId, addedName) => {
      const providerMap = new Map(Object.entries(PROVIDER_LABELS));
      for (const p of (typeof state !== 'undefined' && state.providers) || []) {
        if (p?.id && !providerMap.has(p.id)) providerMap.set(p.id, p.name || p.id);
      }
      // A live refresh can supersede the provider list while the new tool is being added.
      if (addedId && !providerMap.has(addedId)) providerMap.set(addedId, addedName || addedId);
      const selected = providerSelect.value;
      providerSelect.replaceChildren(...[
        allowNone ? el('option', { value: '', text: tr('不用') }) : null,
        ...[...providerMap.entries()].map(([value, label]) =>
          el('option', { value, text: label + (installed(value) ? '' : tr('（未找到）')) })
        ),
        typeof globalThis.StarportAddCli === 'function' ? el('option', { value: ADD_CLI, text: tr('＋ 添加其他 CLI…') }) : null
      ].filter(Boolean));
      if (selected) providerSelect.value = selected;
    };
    fillProviders();
    providerSelect.value = provider || (allowNone ? '' : 'codex');
    let chosenProvider = providerSelect.value;
    const modelSelect = el('select', { 'aria-label': tr('模型') });
    const custom = el('input', { type: 'text', placeholder: tr('模型 ID'), 'aria-label': tr('模型 ID'), hidden: true });
    const channel = el('input', { type: 'text', value: service, maxlength: '200', hidden: true,
      placeholder: tr('模型服务'), 'aria-label': tr('模型服务') });
    const status = el('span', { class: 'room-field-hint', hidden: true });
    const effortSelect = el('select', { 'aria-label': tr('思考强度') });
    let catalog = { models: [] };
    let current = { model, effort, service };
    let stopWatching, watchedKey;
    let requestId = 0;
    let modelEdited = false;
    const refreshButton = textAction(tr(refreshLabel), () => drawModels({ refresh: true }));
    const active = () => modelSelect.isConnected && !modelSelect.closest?.('dialog:not([open])');

    const connection = el('span', {class:'companion-gear-connection'});
    function syncConnection() {
      const id = providerSelect.value;
      const p = typeof state !== 'undefined' && state.providers?.find(item => item.id === id);
      connection.hidden = !p || !globalThis.StarportSetup;
      if (connection.hidden) return;
      connection.replaceChildren(el('small', {class:'room-field-hint',text:providerConnection(p)}),
        StarportSetup.controls(p, (_, changed) => {
          if (!active() || providerSelect.value !== id) return;
          fillProviders();
          syncConnection();
          providerSelect.dispatchEvent(new Event('setup-refreshed'));
          if (changed) drawModels({refresh:true});
        }, () => ({ model: current.model, service: channel.hidden ? current.service : channel.value.trim() })));
    }
    function drawEffort() {
      const selectedId = modelSelect.value === '__custom__' ? custom.value.trim() : modelSelect.value;
      channel.hidden = providerSelect.value !== 'deepseek' || modelSelect.value !== '__custom__';
      const selectedService = modelSelect.value === '__custom__' ? channel.value.trim() : modelSelect.selectedOptions[0]?.dataset.service || '';
      const matchesModel = m => m.id === selectedId && (m.provider || '') === selectedService;
      const chosen = catalog.models?.find(matchesModel) || catalog.hiddenModels?.find(matchesModel);
      const choices =
        (chosen?.effort || (providerSelect.value === 'mcode' && selectedId ? null : catalog.effort))?.choices ??
        (providerSelect.value === 'mcode' ? [] : EFFORT_FALLBACK.map(value => ({ value, label: value })));
      const value = current.effort;
      effortSelect.replaceChildren(
        el('option', { value: '', text: tr(providerSelect.value === 'mcode' ? '跟随工具默认' : '默认思考强度') }),
        ...choices.map(c => el('option', { value: c.value, text: c.value === 'default' ? tr('模型默认') : effortLabel(c.value, c.label) })),
        value && !choices.some(c => c.value === value)
          ? el('option', { value, text: tr('{value}（当前）', { value: effortLabel(value) }), disabled: value === 'default' }) : ''
      );
      effortSelect.value = value || '';
    }

    async function drawModels({ refresh = false } = {}) {
      const id = providerSelect.value;
      syncConnection();
      const seq = ++requestId;
      const none = !id;
      const workspace = modelWorkspace(), key = JSON.stringify([id, workspace]);
      if (watchedKey !== key) {
        stopWatching?.();
        watchedKey = key;
        if (id) stopWatching = sharedCatalog.watch(id, workspace, api, data => {
          if (active()) renderCatalog(data);
        }, active);
      }
      modelSelect.disabled = effortSelect.disabled = none;
      if (none) {
        refreshButton.disabled = true;
        refreshButton.textContent = tr(refreshLabel);
        status.hidden = true;
        modelSelect.replaceChildren(el('option', { value: '', text: '—' }));
        effortSelect.replaceChildren(el('option', { value: '', text: '—' }));
        channel.hidden = custom.hidden = true;
        return;
      }
      refreshButton.disabled = true;
      refreshButton.textContent = tr('正在读取…');
      status.hidden = true;
      const typingCustom = !custom.hidden && modelSelect.value === '__custom__';
      // Until the list arrives, keep the current model selected so an early save keeps it,
      // while still offering manual ID entry if a slow CLI is starting up.
      if (!typingCustom) {
        modelSelect.replaceChildren(
          el('option', {
            value: current.model,
            text: current.model ? tr('{model}（正在读取模型列表…）', { model: current.model }) : tr('正在读取模型列表…'),
            'data-service': current.service
          }),
          el('option', { value: '__custom__', text: tr('手动输入模型 ID…'), 'data-service': '' })
        );
        modelSelect.value = current.model;
      }
      drawEffort();
      const cached = !refresh && sharedCatalog.peek?.(id, workspace);
      if (cached && !cached.loading) renderCatalog(cached, false);
      const loaded = await sharedCatalog.fetch(id, workspace, api, refresh, true);
      if (seq !== requestId || providerSelect.value !== id || modelSelect.closest?.('dialog:not([open])')) return;
      renderCatalog(loaded);
    }

    function renderCatalog(loaded, notifyLayout = true) {
      if(loaded?.loading){
        catalog={models:[]};
        refreshButton.disabled = true;
        refreshButton.textContent = tr('正在读取…');
        status.hidden = true;
        const selected = modelSelect.selectedOptions[0];
        modelSelect.replaceChildren(...[...modelSelect.options].filter(option =>
          option === selected || ['', '__custom__'].includes(option.value)));
        if (selected) {
          if (selected.value && selected.value !== '__custom__') {
            selected.textContent = tr('{model}（正在读取模型列表…）', { model: selected.value });
          }
          selected.selected = true;
        }
        drawEffort();
        return;
      }
      catalog = loaded || { models: [] };
      refreshButton.disabled = false;
      refreshButton.textContent = tr(refreshLabel);
      const models = (catalog.models || []).filter(row => fixedService === undefined || (row.provider || '') === fixedService);
      const stillCustom = !custom.hidden && modelSelect.value === '__custom__';
      const wanted = stillCustom ? custom.value.trim() : current.model;
      const wantedService = stillCustom ? '' : current.service;
      const dsh = providerSelect.value === 'deepseek';
      const matchesService = id => !dsh || (id || '') === wantedService;
      const known = models.some(m => m.id === wanted && matchesService(m.provider));
      modelSelect.replaceChildren(
        el('option', { value: '', text: tr('请选择模型'), disabled: true, 'data-service': '' }),
        ...models.map(m =>
          el('option', {
            value: m.id,
            text: [dsh && serviceName(m.provider), m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id].filter(Boolean).join(' · '),
            'data-service': m.provider || ''
          })
        ),
        wanted && (!dsh || wantedService) && !known && !stillCustom
          ? el('option', { value: wanted, text: tr('{value}（当前）', { value: [serviceName(wantedService), wanted].filter(Boolean).join(' · ') }), 'data-service': wantedService })
          : '',
        el('option', { value: '__custom__', text: tr('手动输入模型 ID…'), 'data-service': '' })
      );
      if (stillCustom) {
        modelSelect.value = '__custom__';
        custom.hidden = false;
      } else {
        const match = [...modelSelect.options].find(
          o => o.value === wanted && o.value !== '__custom__' && matchesService(o.dataset.service)
        );
        if (match) {
          modelSelect.value = match.value;
          match.selected = true;
        } else {
          modelSelect.value = '';
        }
        custom.hidden = true;
      }
      status.textContent = catalog.error ? (globalThis.StarportI18n?.notice(catalog.error) || catalog.error) : (catalog.source === 'manual'
        ? tr('暂未取得模型列表，可刷新重试或手动输入模型 ID。')
        : !models.length
        ? tr('暂未取得模型列表，可刷新重试或手动输入模型 ID。')
        : catalog.source === 'aliases'
          ? tr(refreshLabel === '刷新模型' ? '未取得实际版本，暂显示模型别名；可点「刷新模型」重试。' : '未取得实际版本，暂显示模型别名；可点「刷新列表」重试。')
          : '');
      status.hidden = !status.textContent;
      drawEffort();
      if (notifyLayout) onModels?.(catalog);
    }

    providerSelect.onchange = event => {
      if (providerSelect.value === ADD_CLI) {
        // Keep other change listeners from treating the menu item as a provider switch.
        event?.stopImmediatePropagation?.();
        providerSelect.value = chosenProvider;
        globalThis.StarportAddCli?.({ onAdded: (id, name) => {
          if (!providerSelect.isConnected) return;
          fillProviders(id, name);
          providerSelect.value = id;
          if (providerSelect.value === id) providerSelect.dispatchEvent(new Event('change'));
        } });
        return;
      }
      chosenProvider = providerSelect.value;
      current = { model: '', effort: '', service: '' };
      catalog = { models: [] };
      channel.value = custom.value = '';
      custom.hidden = true;
      effortSelect.replaceChildren();
      drawModels();
    };
    modelSelect.onchange = () => {
      modelEdited = true;
      const isCustom = modelSelect.value === '__custom__';
      custom.hidden = !isCustom;
      if (isCustom) {
        if (!custom.value && current.model) custom.value = current.model;
        channel.value = current.service;
        custom.focus();
      } else {
        const option = modelSelect.selectedOptions[0];
        current.model = modelSelect.value;
        current.service = providerSelect.value === 'deepseek' ? option?.dataset.service || '' : '';
      }
      drawEffort();
    };
    custom.oninput = () => {
      modelEdited = true;
      current.model = custom.value.trim();
      drawEffort();
    };
    channel.oninput = drawEffort;
    effortSelect.onchange = () => {
      current.effort = effortSelect.value;
    };
    drawModels();

    return {
      provider: providerSelect,
      connection,
      model: el('span', { class: 'room-field-stack' }, [modelSelect, custom, status, channel, connection]),
      effort: effortSelect,
      refresh: refreshButton,
      get modelEdited() { return modelEdited; },
      reload: () => drawModels({ refresh: true }),
      dispose() {
        requestId++;
        stopWatching?.();
      },
      value() {
        const option = modelSelect.selectedOptions[0];
        const id = modelSelect.value === '__custom__' ? custom.value.trim() : modelSelect.value;
        return {
          provider: providerSelect.value,
          model: id,
          effort: effortSelect.value,
          service: providerSelect.value !== 'deepseek' ? '' : modelSelect.value === '__custom__' ? channel.value.trim() : option?.dataset.service || ''
        };
      }
    };
  }

  function isImplicitDefaultGear(gear) {
    return !!gear && gear.id === 'default' && gear.name === '默认档' &&
      !(gear.model || '').trim() && !(gear.effort || '').trim() && !(gear.service || '').trim();
  }

  function gearDisplayName(gear) {
    return !hasModel(gear) ? tr('请选择模型') : gear.name;
  }

  const gearUpgradeError = () => new Error(tr('当前星港后台仍是旧版本，请先重启星港'));
  function requireGearSupport(data, { equal = false, crossProvider = false } = {}) {
    if (data?.companionGears !== true ||
      equal && data.equalCompanionGears !== true ||
      crossProvider && data.crossProviderGears !== true) throw gearUpgradeError();
  }

  function providerConnection(provider) {
    if (!provider) return '';
    if (!provider.custom && !provider.retired && globalThis.StarportSetup?.status) return StarportSetup.status(provider);
    if (!provider.installed || provider.loggedIn === false || provider.status === 'check-failed')
      return tr(provider.statusLabel || (provider.installed ? '尚未登录' : '未找到程序'));
    const verification = provider.verification;
    return tr(verification ? verification.ok ? '最近一次对话成功' : '最近一次调用失败'
      : provider.statusLabel || (provider.installed ? '已安装' : '待连接'));
  }

  function gearListMatches(actual, expected, fallbackProvider) {
    return (actual === undefined || Array.isArray(actual)) && (actual || []).length === expected.length &&
      expected.every((gear, i) => {
        const saved = actual[i], target = gear.provider?.trim() || fallbackProvider;
        return (saved?.provider || fallbackProvider) === target &&
          (saved?.service || '') === (target === 'deepseek' ? gear.service?.trim() || '' : '') &&
          ['id', 'name', 'model', 'effort'].every(key =>
            saved?.[key] === (typeof gear[key] === 'string' ? gear[key].trim() : key === 'model' || key === 'effort' ? '' : gear[key]));
      });
  }

  function verifyGearList(saved, expected) {
    if (!saved?.id || !Array.isArray(saved.gears) || !gearListMatches(saved.gears, expected, saved.provider)) throw gearUpgradeError();
  }

  function gearPicker(companion, tuning = companion, { onModels, includeService = false, allowProvider = false } = {}) {
    const provider = tuning.provider || companion.provider;
    const service = provider === 'deepseek' ? (tuning.service ?? '') : '';
    const picker = modelPicker({ provider, service,
      model: tuning.model || '', effort: tuning.effort || '' },
      { fixedService: provider === 'deepseek' && !includeService && !allowProvider ? service : undefined, effortLabel: effortName, onModels });
    return {
      provider: picker.provider,
      connection: picker.connection,
      dispose: picker.dispose,
      node: el('div', { class: 'companion-gear-fields' }, [
        allowProvider ? field(tr('厂商（渠道）'), picker.provider) : null,
        field(tr('模型'), picker.model, '', picker.refresh),
        field(tr('思考强度'), picker.effort)
      ]),
      value() {
        const { provider, model, effort, service } = picker.value();
        return { model, effort, ...(allowProvider ? { provider } : {}),
          ...(includeService || allowProvider ? { service } : {}) };
      }
    };
  }

  return { el, icon, avatar, avatarUrl, refreshAvatar, previewAvatars, replyHeader, iconButton, textAction, removableTile, optionSwitch, fastModeDescription, field, showDialog, closeDialog, isCurrentDialog, confirmDialog, menu, closeMenu, segmented, serviceName, hasModel, modelPicker, gearPicker, effortName, isImplicitDefaultGear, gearDisplayName, requireGearSupport, gearUpgradeError, gearListMatches, verifyGearList, providerConnection, invalidateModels, PROVIDER_LABELS, syncProviderLabels };
})();
