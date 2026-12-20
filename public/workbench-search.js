'use strict';

(() => {
  const dialog = $('#workbench-search-dialog');
  const input = $('#workbench-search-input');
  const results = $('#workbench-search-results');
  const menu = $('#workbench-search-menu');
  const trigger = $('#sidebar-search-btn');
  const tabs = [...dialog.querySelectorAll('[data-category]')];
  const actions = [
    { name: '新对话', icon: 'plus', run: newChat },
    { name: '新建项目', icon: 'project', run: openCreateProject },
    { name: '插件', aliases: ['管理插件'], icon: 'plug', run: openWorkbenchPlugins },
    { name: '创意工坊', aliases: ['浏览工坊'], icon: 'workshop', run: openWorkbenchWorkshop }
  ];

  let category = 'all';
  let selected = -1;
  let rows = [];
  let messageItems = [];
  let searching = false;
  let sequence = 0;
  let timer;
  let previousFocus;
  let menuTrigger;

  const query = () => input.value.trim();
  const terms = value => value.match(/[\p{L}\p{N}_]+/gu) || [];
  const includes = (value, ...fields) => fields.some(field => String(field ?? '').toLowerCase().includes(value));
  const formatDate = value => new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'short', timeStyle: 'short' }).format(value);
  const locate = (kind, record) => kind === 'chat' ? locateInSidebar(record.project_id, record.id) : locateInSidebar(record.id);
  const canUseMenu = row => row?.kind === 'chat' || row?.kind === 'project';

  function icon(name, unread) {
    const node = el('span', { class: 'workbench-search-icon' });
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#search-icon-' + name);
    svg.append(use);
    node.append(svg);
    if (unread) node.append(el('span', { class: 'search-unread', role: 'img', 'aria-label': t('回答完成，待查看') }));
    return node;
  }

  function highlight(snippet) {
    const words = [...new Set(terms(query()))].slice(0, 8).sort((a, b) => b.length - a.length);
    if (!words.length) return [document.createTextNode(snippet)];
    const pattern = new RegExp('(' + words.join('|') + ')', 'giu');
    const parts = snippet.split(pattern);
    const leading = [...parts[0]];
    if (parts.length > 1 && leading.length > 32) parts[0] = '…' + leading.slice(-32).join('').trimStart();
    return parts.map((part, index) =>
      index % 2 ? el('mark', { text: part }) : document.createTextNode(part));
  }

  function closeMenu(focus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    menuTrigger?.setAttribute('aria-expanded', 'false');
    menuTrigger = null;
    if (focus) input.focus({ preventScroll: true });
  }

  function closeSearch() {
    closeMenu();
    clearTimeout(timer);
    sequence++;
    dialog.close();
    const fallback = $('#sidebar-toggle');
    (previousFocus?.getClientRects().length ? previousFocus : fallback)?.focus({ preventScroll: true });
    previousFocus = null;
  }

  function execute(run) {
    closeSearch();
    Promise.resolve().then(run).catch(error => toast(error.message));
  }

  function select(index, scroll = false) {
    if (!rows.length) {
      selected = -1;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    const next = (index + rows.length) % rows.length;
    rows[selected]?.node.setAttribute('aria-selected', 'false');
    selected = next;
    const { node } = rows[selected];
    node.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', node.id);
    if (scroll) node.scrollIntoView({ block: 'nearest' });
  }

  function openMenu(row) {
    if (!canUseMenu(row)) return;
    if (!menu.hidden && menuTrigger === row.more) {
      closeMenu(true);
      return;
    }
    closeMenu();
    row.node.scrollIntoView({ block: 'nearest' });
    const entries = globalThis.StarportChatActions.searchActions(row.kind, row.record, () => locate(row.kind, row.record));
    menu.replaceChildren(...entries.map(({ label, run, disabled }) => {
      const item = el('button', { type: 'button', role: 'menuitem', text: t(label) });
      item.disabled = !!disabled;
      item.onclick = () => execute(run);
      return item;
    }));
    menuTrigger = row.more;
    menuTrigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    positionMenu();
    menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  function positionMenu() {
    if (menu.hidden) return;
    const anchor = menuTrigger.getBoundingClientRect();
    const viewport = results.getBoundingClientRect();
    if (anchor.bottom < viewport.top || anchor.top > viewport.bottom) {
      closeMenu(true);
      render(true);
      return;
    }
    const bounds = dialog.getBoundingClientRect();
    // Keep the menu anchored to the result during the dialog's opening transition.
    const originX = bounds.left + dialog.clientLeft;
    const originY = bounds.top + dialog.clientTop;
    const left = Math.max(8, anchor.right - originX - menu.offsetWidth);
    const below = anchor.bottom - originY + 5;
    const top = Math.max(8, below + menu.offsetHeight <= dialog.clientHeight - 8
      ? below : anchor.top - originY - menu.offsetHeight - 5);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function appendGroup(label, items) {
    if (!items.length) return;
    const heading = el('div', { class: 'workbench-search-label', text: t(label), id: 'search-section-' + items[0].kind });
    const group = el('div', { role: 'group', 'aria-labelledby': heading.id }, [heading]);
    for (const item of items) {
      const index = rows.length;
      const title = el('span', { class: 'workbench-search-title', text: item.name });
      if (item.detail) title.append(el('span', { class: 'workbench-search-detail', text: ' · ' + item.detail }));
      const text = el('span', { class: 'workbench-search-text' }, [title]);
      if (item.meta) text.append(el('span', { class: 'workbench-search-meta', text: item.meta }));
      if (item.snippet) text.append(el('span', { class: 'workbench-search-snippet' }, highlight(item.snippet)));
      const controls = el('div', { class: 'workbench-search-controls' });
      const enter = el('button', {
        type: 'button', tabindex: '-1', class: 'workbench-search-enter', text: '↵', 'aria-label': t('打开')
      });
      enter.onclick = event => { event.stopPropagation(); execute(item.run); };
      const row = el('div', { class: 'workbench-search-row', role: 'option', 'aria-selected': 'false',
        id: 'workbench-search-result-' + index }, [icon(item.icon || item.kind, item.unread), text, controls]);
      const entry = { ...item, node: row };
      if (canUseMenu(entry)) {
        const more = el('button', { type: 'button', tabindex: '-1', class: 'workbench-search-more', text: '⋯',
          'aria-label': t('更多'), 'aria-haspopup': 'menu', 'aria-controls': menu.id, 'aria-expanded': 'false' });
        more.onclick = event => { event.stopPropagation(); select(index); openMenu(entry); };
        entry.more = more;
        controls.append(more);
      }
      controls.append(enter);
      row.onpointermove = event => {
        if (event.pointerType === 'mouse' && menu.hidden && selected !== index) select(index);
      };
      row.onclick = () => execute(item.run);
      rows.push(entry);
      group.append(row);
    }
    results.append(group);
  }

  function render(preserve = false) {
    // Keep the active menu and its anchor intact while the remote results are arriving.
    if (!menu.hidden) return;
    const previous = preserve ? rows[selected]?.key : null;
    selected = -1;
    rows = [];
    results.replaceChildren();
    const value = query().toLowerCase();
    const projects = state.projects;
    const projectNames = new Map(projects.map(project => [project.id, project.name]));
    const chats = state.chats.filter(chat => !chat.options?.desk);
    const counts = new Map();
    for (const chat of chats) counts.set(chat.project_id, (counts.get(chat.project_id) || 0) + 1);

    if (category === 'all' || category === 'chat') {
      const matches = chats.filter(chat => includes(value, chat.title, projectNames.get(chat.project_id), chat.workspace, ...(chat.workspaces || [])))
        .sort((a, b) => a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0);
      const chatLabel = i18n.language === 'en' ? '搜索分类 · 对话' : '对话';
      appendGroup(value ? chatLabel : '最近', (value ? matches : matches.slice(0, 8)).map(chat => ({
        key: 'chat:' + chat.id, kind: 'chat', record: chat, name: chat.title,
        detail: projectNames.get(chat.project_id), unread: chat.unread, run: () => openChat(chat.id)
      })));
    }
    if (category === 'project' || (category === 'all' && value)) {
      appendGroup('项目', projects.filter(project => includes(value, project.name, project.workspace, ...(project.workspaces || []))).map(project => ({
        key: 'project:' + project.id, kind: 'project', record: project, name: project.name,
        detail: folderBaseName(project.workspace) || t('{count} 条对话', { count: counts.get(project.id) || 0 }),
        run: () => locate('project', project)
      })));
    }
    if (value && (category === 'all' || category === 'message')) {
      appendGroup('消息', messageItems.map(item => ({
        key: 'message:' + item.id, kind: 'message', name: item.title, detail: projectNames.get(item.project_id),
        meta: [t(item.role === 'user' ? '用户' : '助手'), item.created && Number.isFinite(new Date(item.created).getTime()) ? formatDate(new Date(item.created)) : ''].filter(Boolean).join(' · '),
        snippet: item.snippet, run: () => {
          if ($('#sidebar').classList.contains('open')) closeMobileDrawers();
          return globalThis.StarportSharedContext.openCitation(item.citation);
        }
      })));
    }
    if (category === 'all') {
      appendGroup('操作', actions.filter(action => includes(value, action.name, t(action.name), ...(action.aliases || []).flatMap(alias => [alias, t(alias)]))).map(action => ({
        ...action, key: 'action:' + action.name, kind: 'action', name: t(action.name)
      })));
    }
    if (!rows.length) {
      const hint = category === 'message' && !value ? '输入关键词搜索全部对话消息'
        : searching && (category === 'message' || category === 'all') ? '搜索中…' : '没有搜索结果';
      results.append(el('p', { class: 'workbench-search-empty', role: 'status', text: t(hint) }));
    }
    if (!preserve) results.scrollTop = 0;
    select(Math.max(0, rows.findIndex(row => row.key === previous)));
  }

  function updateQuery() {
    closeMenu();
    clearTimeout(timer);
    const version = ++sequence;
    const value = query();
    messageItems = [];
    searching = terms(value).length > 0 && !value.includes('\0');
    render();
    if (!searching) return;
    timer = setTimeout(async () => {
      try {
        const data = await api('/context/history/search', 'POST', { query: value, all: true, workbenchOnly: true, limit: 12 });
        if (version === sequence) messageItems = data.items || [];
      } catch {
        // Keep the local matches available when history search is offline.
      } finally {
        if (version === sequence && dialog.open) {
          searching = false;
          render(true);
        }
      }
    }, 150);
  }

  function setCategory(index, focusInput = false) {
    closeMenu();
    const tab = tabs[(index + tabs.length) % tabs.length];
    category = tab.dataset.category;
    for (const other of tabs) other.setAttribute('aria-pressed', String(other === tab));
    render();
    if (focusInput) input.focus({ preventScroll: true });
  }

  function openSearch() {
    if (document.querySelector('dialog[open]')) return;
    previousFocus = document.activeElement;
    input.value = '';
    messageItems = [];
    searching = false;
    dialog.showModal();
    setCategory(0, true);
  }

  trigger.onclick = openSearch;
  $('#workbench-search-close').onclick = () => closeSearch();
  input.oninput = updateQuery;
  tabs.forEach((tab, index) => { tab.onclick = () => setCategory(index, true); });
  results.addEventListener('scroll', positionMenu, { passive: true });
  window.addEventListener('resize', positionMenu);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!menu.hidden) {
      closeMenu(true);
      render(true);
    } else closeSearch();
  });
  let pressedBackdrop = false;
  dialog.addEventListener('pointerdown', event => { pressedBackdrop = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (pressedBackdrop && event.target === dialog) closeSearch();
    else if (!menu.hidden && !menu.contains(event.target) && event.target !== menuTrigger) {
      closeMenu(true);
      render(true);
    }
  });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (!menu.hidden) {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Tab') {
        closeMenu(true);
        render(true);
        return;
      }
      const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
      const next = buttons.indexOf(document.activeElement) + (event.key === 'ArrowUp' ? -1 : 1);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (next + buttons.length) % buttons.length]?.focus();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (input.value && !event.altKey) return;
      event.preventDefault();
      setCategory(tabs.findIndex(tab => tab.dataset.category === category) + (event.key === 'ArrowLeft' ? -1 : 1), true);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      select(selected + (event.key === 'ArrowUp' ? -1 : 1), true);
      input.focus({ preventScroll: true });
    } else if (event.key === 'Enter' && (event.target === input || event.altKey) && rows[selected]) {
      event.preventDefault();
      if (event.altKey) openMenu(rows[selected]);
      else execute(rows[selected].run);
    }
  });
  document.addEventListener('keydown', event => {
    if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
        event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      openSearch();
    }
  });
})();

