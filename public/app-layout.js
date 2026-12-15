'use strict';

// The frame around the conversation: the sidebar's room and chat list, the top bar,
// the theme cover, and the two resizable side panels.

// Unplaced conversations sit above manually ordered ones, newest activity first.
// The server promotes the active conversation to the top and keeps the others in relative order.
function chatsInRoom(groupId) {
  const rank = chat => chat.sort_order ?? -Infinity;
  const recent = (a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0);
  return state.chats
    .filter(c => c.project_id === groupId)
    .sort((a, b) => (rank(a) === rank(b) ? recent(a, b) : rank(a) - rank(b)));
}

const ROOM_CHAT_INITIAL_LIMIT = 5;
const ROOM_CHAT_LOAD_MORE_STEP = 10;
const COLLAPSED_ROOMS_STORAGE_KEY = 'starport-collapsed-rooms';
const UNGROUPED_ROOM_STORAGE_ID = '__ungrouped__';

function loadCollapsedRooms() {
  try {
    const ids = JSON.parse(localStorage.getItem(COLLAPSED_ROOMS_STORAGE_KEY));
    if (Array.isArray(ids)) {
      return new Set(ids.filter(id => typeof id === 'string')
        .map(id => id === UNGROUPED_ROOM_STORAGE_ID ? null : id));
    }
  } catch {}
  return new Set();
}

// window-profile.js has already seeded localStorage, and app-start.js has yet to render.
state.collapsed = loadCollapsedRooms();
state.roomChatLimits = new Map();
let projectsViewOpen = false;
let selectedProjectId = null;
let projectViewSignature = null;

function setGroupCollapsed(groupId, collapsed) {
  if (collapsed) state.roomChatLimits.delete(groupId);
  if (state.collapsed.has(groupId) === collapsed) return;
  if (collapsed) state.collapsed.add(groupId);
  else state.collapsed.delete(groupId);
  try {
    const ids = [...state.collapsed].map(id => id === null ? UNGROUPED_ROOM_STORAGE_ID : id);
    localStorage.setItem(COLLAPSED_ROOMS_STORAGE_KEY, JSON.stringify(ids));
  } catch {}
}

function forgetCollapsedRoom(groupId) {
  state.roomChatLimits.delete(groupId);
  setGroupCollapsed(groupId, false);
}

// A room shows one sign beside its name, the same icons its conversations use, so the heading
// never fills with icons. The one shown is what most needs the user: a question holds a model
// until it is answered, an approval until it is allowed, a finished answer waits only to be read,
// and a running task needs nothing yet. The tooltip counts the rest.
const ROOM_STATUS_ORDER = ['asking', 'awaiting-approval', 'unread', 'running'];
const ROOM_STATUS_TEXT = {
  asking: ['等你回答问题', '{count} 个对话等你回答问题'],
  'awaiting-approval': ['等待批准', '{count} 个对话等待批准'],
  unread: ['有回答完成，待查看', '{count} 个对话回答完成，待查看'],
  running: ['正在执行任务', '{count} 个对话正在执行任务']
};

// chats: every conversation in the room, not only those the search filter shows.
// working: conversations companions are at work for on their hidden desks.
function roomStatus(chats, { active = [], asking = [], awaitingApproval = [], working = [], viewedChatId } = {}) {
  const [askingSet, approvalSet, activeSet, workingSet] = [asking, awaitingApproval, active, working].map(
    list => new Set(list || [])
  );
  const counts = { asking: 0, 'awaiting-approval': 0, unread: 0, running: 0 };
  for (const chat of chats) {
    // Desk rows are hidden, so their signals cannot be cleared from the list.
    if (chat.options?.desk) continue;
    const waiting = askingSet.has(chat.id) || approvalSet.has(chat.id);
    if (askingSet.has(chat.id)) counts.asking++;
    if (approvalSet.has(chat.id)) counts['awaiting-approval']++;
    if (chat.unread && chat.id !== viewedChatId) counts.unread++;
    // A model stopped on a question is still in active, but it is waiting, not working.
    if (!waiting && (activeSet.has(chat.id) || workingSet.has(chat.id))) counts.running++;
  }
  return { status: ROOM_STATUS_ORDER.find(kind => counts[kind]) || '', counts };
}

function roomStatusText({ status, counts }) {
  if (!status) return { label: '', summary: '' };
  const summary = ROOM_STATUS_ORDER.filter(kind => counts[kind])
    .map(kind => t(ROOM_STATUS_TEXT[kind][1], { count: counts[kind] }))
    .join(' · ');
  return { label: t(ROOM_STATUS_TEXT[status][0]), summary };
}

let sidebarEditor = null;
let sidebarNameTimer = 0;

function cancelSidebarNameClick() {
  if (sidebarNameTimer) clearTimeout(sidebarNameTimer);
  sidebarNameTimer = 0;
}

function sidebarNameAction(button, label, kind, item, activate) {
  button.onclick = event => {
    cancelSidebarNameClick();
    if (!event?.detail || event.target !== label || !item.id) return activate();
    if (event.detail === 1) sidebarNameTimer = setTimeout(() => {
      sidebarNameTimer = 0;
      activate();
    }, 550);
  };
  label.ondblclick = event => {
    if (!item.id) return;
    event.preventDefault();
    event.stopPropagation();
    cancelSidebarNameClick();
    editSidebarName(button, kind, item);
  };
}

function editSidebarName(button, kind, item) {
  if (sidebarEditor) return;
  const chat = kind === 'chat';
  if (chat && (state.active?.includes(item.id) || (state.chat?.id === item.id && state.run))) {
    toast(t('任务运行中：停止后才能重命名、更改工作目录或删除'));
    return;
  }
  const original = chat ? item.title : item.name;
  const input = el('input', { class: 'sidebar-name-input', type: 'text', value: original,
    'aria-label': t(chat ? '对话标题' : '项目名称'), ...(chat ? { maxlength: 300 } : {}) });
  const editor = { kind, id: item.id, input, saving: false };
  sidebarEditor = editor;
  button.replaceWith(input);
  const finish = focus => {
    if (sidebarEditor !== editor) return;
    sidebarEditor = null;
    renderGroups();
    if (focus) {
      const attr = chat ? 'data-chat-id' : 'data-group-id';
      const row = [...$('#groups').querySelectorAll(chat ? '.chat-row' : '.group-heading')]
        .find(node => node.getAttribute(attr) === item.id);
      row?.querySelector(chat ? '.chat-link' : '.group-toggle')?.focus({ preventScroll: true });
    }
  };
  const save = async focus => {
    if (sidebarEditor !== editor || editor.saving) return;
    const value = input.value.trim();
    if (!value || value === original) return finish(focus);
    editor.saving = true;
    input.readOnly = true;
    try {
      await api('/' + (chat ? 'chats' : 'workbench/projects') + '/' + item.id, 'PATCH', chat ? { title: value } : { name: value });
    } catch (error) {
      editor.saving = input.readOnly = false;
      toast(error.message);
      input.focus();
      return;
    }
    const current = (chat ? state.chats : state.projects).find(entry => entry.id === item.id);
    if (current) current[chat ? 'title' : 'name'] = value;
    if (chat && state.chat?.id === item.id) state.chat.title = value;
    finish(focus && document.activeElement === input);
    refreshList().catch(error => toast(error.message));
  };
  input.onkeydown = e => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229 || editor.saving) return;
    if (e.key === 'Escape' || e.key === 'Enter') {
      e.preventDefault();
      if (e.key === 'Escape') finish(true);
      else save(true);
    }
  };
  input.oncontextmenu = e => e.stopPropagation();
  input.onblur = () => save(false);
  input.focus();
  input.select();
}

function sidebarStatusMark(room) {
  if (!room.status) return null;
  const text = roomStatusText(room);
  return el('span', { class: 'chat-status room-status ' + room.status, 'data-status': room.status,
    role: 'img', title: text.summary, 'aria-label': text.summary });
}

function sidebarActionIcon(more) {
  const icon = el('span', { 'aria-hidden': 'true' });
  const shape = more
    ? '<g fill="currentColor"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></g>'
    : '<path d="M8 2v12M2 8h12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
  icon.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16">' + shape + '</svg>';
  return icon;
}

function renderGroups(focusGroupId, focusChatIndex) {
  // A drag in progress holds the list still; sidebar-order.js redraws it when the drag ends.
  if (globalThis.StarportSidebarOrder?.holding() || sidebarNameTimer) return;
  let preservedSection;
  if (sidebarEditor) {
    const items = sidebarEditor.kind === 'chat' ? state.chats : state.projects;
    const item = items.find(item => item.id === sidebarEditor.id);
    const section = sidebarEditor.input.closest('.group');
    const groupId = sidebarEditor.kind === 'group' ? item?.id : item?.project_id;
    if (item && section?.firstElementChild.dataset.groupId === (groupId || '')) preservedSection = section;
    else sidebarEditor = null;
  }
  const root = $('#groups');
  if (!state.loaded) {
    root.replaceChildren();
    if (!state.loadError) return;
    const zh = i18n.language === 'zh';
    root.append(el('section', { class: 'workbench-recovery', role: 'alert' }, [
      el('p', { text: zh
        ? '对话列表加载失败。你的本地对话记录仍保存在数据库中，未丢失。'
        : 'Could not load the conversation list. Your local conversations are still in the database.' }),
      el('small', { text: String(state.loadError.message || state.loadError).slice(0, 240) }),
      el('button', { type: 'button', text: zh ? '重试' : 'Retry', onclick: () => loadWorkbench() }),
      el('button', { type: 'button', text: zh ? '刷新界面' : 'Reload workbench', onclick: () => location.reload() })
    ]));
    return;
  }
  const scrollTop = root.scrollTop;
  if (preservedSection) {
    for (const child of [...root.children]) if (child !== preservedSection) child.remove();
  } else root.replaceChildren();
  let beforeSection = preservedSection;
  // Companions at work for a conversation (an exam, a workflow, an @-message) make it running too,
  // like its own model; they work on hidden desks, so state.active alone never lists it.
  const companionsAt = new Set((globalThis.StarportWorkflows?.data?.running || []).map(run => run.chatId));
  const viewedChatId = viewedCompletion()?.chat_id;
  for (const group of [...state.projects, { id: null, name: t('未归属项目') }]) {
    const inRoom = chatsInRoom(group.id);
    const chats = inRoom
      .filter(c => !c.options?.desk)
      .filter(c => !state.filter || String(c.title || '').toLowerCase().includes(state.filter));
    if (group.id === null && !(state.filter ? chats : inRoom).length && state.projects.length) continue;

    const collapsed = state.collapsed.has(group.id);
    const signals = {
      active: state.active,
      asking: state.asking,
      awaitingApproval: state.awaitingApproval,
      working: companionsAt,
      viewedChatId
    };
    const room = roomStatus(inRoom, signals);
    const roomText = roomStatusText(room);
    const heading = el('div', { class: 'group-heading', 'data-group-id': group.id || '' });
    const toggleTitle = [group.name, group.workspace ? t('新对话默认在：{path}', { path: group.workspace }) : '', roomText.summary]
      .filter(Boolean)
      .join('\n');
    const groupName = el('span', { class: 'group-name', text: group.name });
    const chevron = el('span', { class: 'group-chevron', 'aria-hidden': 'true' });
    chevron.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';
    const toggle = el('button', { class: 'group-toggle', title: toggleTitle,
      'aria-expanded': String(!collapsed) }, [groupName, chevron]);
    sidebarNameAction(toggle, groupName, 'group', group, () => {
      setGroupCollapsed(group.id, !state.collapsed.has(group.id));
      renderGroups(group.id);
    });
    heading.append(toggle);

    const add = el('button', {
      class: 'icon-button',
      'aria-label': t('在项目 {name} 中新建对话', { name: group.name })
    }, [sidebarActionIcon(false)]);
    add.onclick = () => newChatIn(group.id);
    const actions = el('span', { class: 'group-actions' }, [add]);
    heading.append(actions);

    if (group.id) {
      const edit = el('button', {
        class: 'icon-button',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-label': t('项目选项：{name}', { name: group.name })
      }, [sidebarActionIcon(true)]);
      edit.onclick = e => {
        e.stopPropagation();
        globalThis.StarportChatActions?.openGroup(group, edit);
      };
      actions.append(edit);
    }
    if (collapsed && room.status) heading.append(sidebarStatusMark(room));
    heading.oncontextmenu = e => {
      if (!group.id || e.target.closest('.group-actions button:not([aria-haspopup])') || StarportFiles.nativeContext(e)) return;
      e.preventDefault();
      globalThis.StarportChatActions?.openGroup(group, toggle, e);
    };

    const section = el('section', { class: 'group' }, [heading]);
    const visibleLimit = state.roomChatLimits.get(group.id) ?? ROOM_CHAT_INITIAL_LIMIT;
    const visibleChats = collapsed ? chats.filter(chat => chat.id === state.chat?.id)
      : state.filter ? chats : chats.slice(0, visibleLimit);
    for (const chat of visibleChats) {
      const active = !projectsViewOpen && state.chat?.id === chat.id;
      const running = state.active?.includes(chat.id) || companionsAt.has(chat.id);
      // A model that stopped to ask a question is still running, but waits on the user.
      const asking = state.asking?.includes(chat.id);
      const awaitingApproval = state.awaitingApproval?.includes(chat.id);
      const status = asking ? 'asking' : awaitingApproval ? 'awaiting-approval' : chat.unread && chat.id !== viewedChatId ? 'unread' : running ? 'running' : '';
      const label = { 'awaiting-approval': t('等待批准'), asking: t('等你回答问题'), running: t('正在执行任务'), unread: t('回答完成，待查看') }[status] || '';
      const chatName = el('span', { class: 'chat-text', text: chat.title });
      const button = el(
        'button',
        {
          class: 'chat-link' + (active ? ' active' : '') + (running ? ' running' : ''),
          title: [chat.title, chat.workspace, label].filter(Boolean).join('\n'),
          ...(active ? { 'aria-current': 'page' } : {})
        },
        [chatName]
      );
      sidebarNameAction(button, chatName, 'chat', chat, () => {
        if (innerWidth <= 650) $('.sidebar').classList.remove('open');
        openChat(chat.id).catch(e => toast(e.message));
      });

      const more = el('button', {
        type: 'button',
        class: 'chat-more',
        'data-chat-id': chat.id,
        'aria-label': t('对话选项：{title}', { title: chat.title }),
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-controls': 'chat-actions-menu'
      }, [sidebarActionIcon(true)]);
      more.onclick = e => {
        e.stopPropagation();
        globalThis.StarportChatActions?.open(chat.id, more);
      };
      more.onkeydown = e => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          globalThis.StarportChatActions?.open(chat.id, more);
        }
      };

      const row = el('div', { class: 'chat-row' + (active ? ' active' : ''), 'data-chat-id': chat.id }, [
        button,
        more,
        status ? el('span', { class: 'chat-status ' + status, role: 'img', title: label, 'aria-label': label }) : null
      ]);
      row.oncontextmenu = e => {
        if (StarportFiles.nativeContext(e)) return;
        e.preventDefault();
        globalThis.StarportChatActions?.open(chat.id, button, e);
      };
      section.append(row);
    }
    if (!collapsed && !state.filter && chats.length > visibleLimit) {
      const showMore = el('button', {
        type: 'button',
        class: 'group-show-more',
        text: t('展开显示'),
        title: t('还有 {count} 条对话', { count: chats.length - visibleLimit })
      });
      const hiddenMark = sidebarStatusMark(roomStatus(chats.slice(visibleLimit), signals));
      if (hiddenMark) showMore.append(hiddenMark);
      showMore.onclick = () => {
        state.roomChatLimits.set(group.id, visibleLimit + ROOM_CHAT_LOAD_MORE_STEP);
        renderGroups(group.id, visibleLimit);
      };
      section.append(showMore);
    }
    if (preservedSection?.firstElementChild?.dataset.groupId === (group.id || '')) {
      // Keep only the focused input and its ancestors mounted. Rebuild the rest, including
      // signals and actions beside the editor as well as every other chat in the selected room.
      const input = sidebarEditor.input;
      const editingRow = input.parentElement;
      const groupEdit = sidebarEditor.kind === 'group';
      const replacement = groupEdit ? heading :
        [...section.querySelectorAll('.chat-row')].find(row => row.dataset.chatId === sidebarEditor.id);
      for (const child of [...preservedSection.children]) if (child !== editingRow) child.remove();
      if (replacement) {
        for (const child of [...editingRow.children]) if (child !== input) child.remove();
        editingRow.className = replacement.className;
        for (const child of [...replacement.children].slice(1)) editingRow.append(child);
      }
      let beforeRow = editingRow;
      for (const row of [...section.children]) {
        if (row === replacement) beforeRow = null;
        else preservedSection.insertBefore(row, beforeRow);
      }
      beforeSection = null;
    } else if (beforeSection) root.insertBefore(section, beforeSection);
    else root.append(section);
    if (group.id === focusGroupId) {
      const target = focusChatIndex === undefined ? toggle : section.querySelectorAll('.chat-link')[focusChatIndex];
      target?.focus({ preventScroll: true });
    }
  }
  if (!state.chats.length) {
    root.append(el('p', { class: 'empty-groups', text: t('还没有对话。\n从第一条消息开始，慢慢积累。') }));
  }
  root.scrollTop = scrollTop;
  globalThis.StarportChatActions?.sync();
  syncMountedFoldersManager();
  // The room (agents-room.js) redraws its part around whatever app.js has just drawn.
  globalThis.StarportAgentsRoom?.scheduleRender();
}

function newChatIn(groupId) {
  newChat();
  state.draftGroup = groupId;
  // A project can have additional mounts even when its primary directory is empty.
  const room = state.projects.find(g => g.id === groupId);
  const folders = room?.workspaces?.length ? [...room.workspaces] : room?.workspace ? [room.workspace] : [];
  state.workspace = room?.workspace || '';
  state.draftWorkspaces = folders;
  state.draftFollowsProject = true;
  renderHeader();
  renderFeatures();
}

function renameGroup(group) {
  openEditor('重命名项目', [{ name: 'name', label: '项目名称', value: group.name }], async data => {
    await api('/workbench/projects/' + group.id, 'PATCH', data);
    await refresh();
  });
}

let creatingProject = false;
async function openCreateProject() {
  if (creatingProject) return;
  creatingProject = true;
  try {
    if ($('#sidebar').classList.contains('open')) closeMobileDrawers();
    const project = await api('/workbench/projects', 'POST', { name: t('新建项目') });
    // A live update can invalidate a concurrent list refresh. Use the server's
    // creation response so the new row can open for editing immediately.
    if (!state.projects.some(item => item.id === project.id)) state.projects.push(project);
    cancelSidebarNameClick();
    newChatIn(project.id);
    const row = locateInSidebar(project.id);
    if (row) editSidebarName(row, 'group', project);
    refreshList().catch(error => toast(error.message));
  } catch (error) {
    toast(error.message);
  } finally {
    creatingProject = false;
  }
}

function renderProjectsView() {
  const content = $('#project-content'), intro = $('.projects-intro');
  const selected = state.projects.find(project => project.id === selectedProjectId);
  const byProject = new Map(state.projects.map(project => [project.id, { project, chats: [], recent: null }]));
  for (const chat of state.chats) {
    const entry = byProject.get(chat.project_id);
    if (!entry || chat.options?.desk) continue;
    entry.chats.push(chat);
    if (!entry.recent || chat.updated > entry.recent) entry.recent = chat.updated;
  }
  const entries = [...byProject.values()];
  for (const entry of entries) entry.recent ||= entry.project.created;
  entries.sort((a, b) => (b.recent || '').localeCompare(a.recent || ''));
  const chats = selected ? chatsInRoom(selected.id).filter(chat => !chat.options?.desk) : [];
  const signature = JSON.stringify([state.loaded, i18n.language, selected?.id,
    selected ? [selected.name, chats.map(chat => [chat.id, chat.title, chat.updated])]
      : entries.map(({ project, chats, recent }) => [project.id, project.name, chats.length, recent])]);
  if (signature === projectViewSignature) return;
  projectViewSignature = signature;
  intro.hidden = !state.loaded || !!entries.length;
  const heading = $('#projects-view-heading');
  heading.textContent = selected?.name || t('项目');
  content.replaceChildren();
  if (!state.loaded || !entries.length) return;

  const format = new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' });
  const timestamp = value => {
    const date = new Date(value || '');
    return Number.isFinite(date.getTime()) ? el('time', { datetime: value, text: format.format(date) }) : null;
  };
  const row = (label, detail, onClick) => el('li', {}, [
    el('button', { type: 'button', class: 'project-item', onclick: onClick }, [
      el('span', { class: 'project-item-name', text: label }), ...detail.filter(Boolean)
    ])
  ]);
  const showProject = id => {
    selectedProjectId = id;
    renderProjectsView();
    heading.focus({ preventScroll: true });
    $('#projects-view').scrollTop = 0;
  };
  const list = el('ul', { class: 'project-items' });
  if (selected) {
    const back = el('button', { type: 'button', class: 'sp-btn sp-btn-ghost project-back',
      text: t('返回项目列表'), onclick: () => showProject(null) });
    const actions = el('nav', { class: 'project-actions', 'aria-label': t('项目工具') },
      (globalThis.StarportChatActions?.projectActions(selected) || []).map(([label, run]) =>
        el('button', { type: 'button', class: 'sp-btn sp-btn-ghost', text: t(label), onclick: run })));
    content.append(back, actions);
    if (!chats.length) content.append(el('p', { class: 'muted', text: t('此项目暂无对话。') }));
    list.append(...chats.map(chat => row(chat.title, [timestamp(chat.updated)],
      () => openChat(chat.id).catch(error => toast(error.message)))));
  } else {
    list.append(...entries.map(({ project, chats, recent }) => row(project.name, [
      el('span', { class: 'project-item-count', text: t(chats.length === 1 ? '1 个对话' : '{count} 个对话', { count: chats.length }) }),
      timestamp(recent)
    ], () => showProject(project.id))));
  }
  if (list.childElementCount) content.append(list);
}

function openProjectsView() {
  projectsViewOpen = true;
  selectedProjectId = null;
  projectViewSignature = null;
  closeThemeCover(false);
  $('#sidebar').classList.remove('open');
  renderHeader();
  renderGroups();
  $('#projects-view-heading').focus({ preventScroll: true });
}

function closeProjectsView() {
  if (!projectsViewOpen) return;
  projectsViewOpen = false;
  renderHeader();
  renderGroups();
}

function locateInSidebar(groupId, chatId) {
  setGroupCollapsed(groupId, false);
  if (chatId) {
    const index = chatsInRoom(groupId).filter(chat => !chat.options?.desk).findIndex(chat => chat.id === chatId);
    const limit = state.roomChatLimits.get(groupId) ?? ROOM_CHAT_INITIAL_LIMIT;
    if (index >= limit) {
      const extra = Math.ceil((index + 1 - limit) / ROOM_CHAT_LOAD_MORE_STEP) * ROOM_CHAT_LOAD_MORE_STEP;
      state.roomChatLimits.set(groupId, limit + extra);
    }
  }
  if ($('#sidebar-toggle').getAttribute('aria-expanded') === 'false') $('#sidebar-toggle').click();
  renderGroups();
  const row = chatId
    ? [...document.querySelectorAll('#groups .chat-row')].find(node => node.dataset.chatId === chatId)?.querySelector('.chat-link')
    : [...document.querySelectorAll('#groups .group-heading')].find(node => node.dataset.groupId === groupId)?.querySelector('.group-toggle');
  row?.scrollIntoView({ block: 'nearest' });
  row?.focus({ preventScroll: true });
  return row;
}

function renderHeader() {
  chatNavigation.displayed(state.chat);
  const covered = coverOpen || projectsViewOpen;
  const projectsButton = $('#sidebar-projects-btn');
  projectsButton.classList.toggle('active', projectsViewOpen);
  if (projectsViewOpen) projectsButton.setAttribute('aria-current', 'page');
  else projectsButton.removeAttribute('aria-current');
  $('#projects-view').hidden = !projectsViewOpen;
  if (projectsViewOpen) renderProjectsView();
  $('#chat-title').textContent = covered ? '' : state.chat?.title || t('新的一页');
  $('#chat-title').hidden = covered;
  $('.breadcrumb .slash').hidden = covered;
  $('#group-label').textContent = projectsViewOpen ? t('项目') : coverOpen
    ? t('星港')
    : state.projects.find(g => g.id === (state.chat ? state.chat.project_id : state.draftGroup))?.name || t('个人工作台');

  globalThis.StarportLatexDock?.sync();
  globalThis.StarportWorldDock?.sync();
  $('#export-chat').hidden = covered || !state.chat;
  $('#features-toggle').hidden = covered;
  $('#welcome').hidden = projectsViewOpen || (!!state.chat && !coverOpen);
  $('#conversation').hidden = covered || !state.chat;
  $('.app-shell').classList.toggle('theme-cover-open', coverOpen);
  $('.app-shell').classList.toggle('projects-view-open', projectsViewOpen);
  $('.composer-region').hidden = covered;
  $('#cover-actions').hidden = projectsViewOpen || !coverOpen;
  $('#return-from-cover').textContent = t(state.chat ? '返回对话' : '返回工作台');
  globalThis.StarportUserProfile?.syncWelcomeHint?.();
  globalThis.StarportAgentsRoom?.scheduleRender();
}

function featuresDrawerMode() {
  return matchMedia('(max-width: 650px)').matches ||
    (matchMedia('(max-width: 950px)').matches && document.documentElement.dataset.sidebar !== 'collapsed');
}

// What the theme cover hid: focus, caret, scroll and panel state, restored when it closes.
let coverReturn = null;

function openThemeCover() {
  if (coverOpen) {
    closeThemeCover();
    return;
  }
  closeProjectsView();
  const conversation = $('#conversation');
  const prompt = $('#prompt');
  coverReturn = {
    focus: document.activeElement,
    featuresOpen: $('#features').classList.contains('open'),
    selection: [prompt.selectionStart, prompt.selectionEnd, prompt.selectionDirection],
    scroll: conversation.scrollTop,
    atBottom: conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 110
  };
  coverOpen = true;
  renderHeader();
  renderRun();
  $('.sidebar').classList.remove('open');
  $('#features').classList.remove('open');
  $('#return-from-cover').focus({ preventScroll: true });
}

function closeThemeCover(restore = true) {
  if (!coverOpen) return;
  coverOpen = false;
  renderHeader();
  const saved = coverReturn;
  coverReturn = null;
  if (!restore || !saved) return;
  const conversation = $('#conversation');
  conversation.scrollTop = saved.atBottom ? conversation.scrollHeight : saved.scroll;
  $('#features').classList.toggle('open', saved.featuresOpen && featuresDrawerMode());
  $('#prompt').setSelectionRange(...saved.selection);
  const previous = saved.focus;
  const focus =
    previous?.isConnected &&
    previous.tabIndex >= 0 &&
    !previous.disabled &&
    previous.getClientRects().length &&
    !(innerWidth <= 650 && previous.closest('.sidebar'))
      ? previous
      : $('#prompt');
  focus.focus({ preventScroll: true });
  markViewed();
}

// One button in the top bar, or Ctrl B, folds the sidebar away on a wide window and slides it in
// as a drawer on a narrow one. The folded state is remembered; theme.js applies it before paint.
function setupSidebarToggle() {
  const button = $('#sidebar-toggle');
  const sidebar = $('.sidebar');
  if (!button || !sidebar) return;
  const root = document.documentElement;
  const narrow = matchMedia('(max-width: 650px)');
  const shown = () => (narrow.matches ? sidebar.classList.contains('open') : root.dataset.sidebar !== 'collapsed');
  const sync = () => {
    const label = shown() ? '收起侧边栏' : '展开侧边栏';
    button.setAttribute('aria-expanded', String(shown()));
    // applyLanguage re-reads these when the language changes.
    button.dataset.i18nAriaLabel = label;
    button.dataset.i18nTitle = label + ' · Ctrl B';
    button.setAttribute('aria-label', t(label));
    button.title = t(label + ' · Ctrl B');
  };
  const toggle = () => {
    if (narrow.matches) {
      $('#features').classList.remove('open');
      sidebar.classList.toggle('open');
    } else {
      const collapse = shown();
      if (collapse) root.dataset.sidebar = 'collapsed';
      else delete root.dataset.sidebar;
      try {
        if (collapse) localStorage.setItem('starport-sidebar-collapsed', '1');
        else localStorage.removeItem('starport-sidebar-collapsed');
      } catch {}
      // A hidden sidebar can't keep the focus.
      if (collapse && sidebar.contains(document.activeElement)) button.focus({ preventScroll: true });
    }
    sync();
  };
  button.onclick = toggle;
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (e.key.toLowerCase() !== 'b' || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    toggle();
  });
  // The drawer also closes from elsewhere (opening a chat, the theme cover).
  new MutationObserver(sync).observe(sidebar, { attributes: true, attributeFilter: ['class'] });
  narrow.addEventListener('change', sync);
  sync();
}

function setupPanelResizers() {
  const shell = $('.app-shell');
  if (!shell) return;
  const clamp = (value, min, max) => Math.round(Math.max(min, Math.min(max, value)));
  const fitters = [];
  const fitPanels = () => {
    if (innerWidth > 650) fitters.forEach(fit => fit());
  };

  const bindResizer = ({ handle, panel, cssVar, storageKey, min, max, computeWidth, arrowSign }) => {
    if (!handle || !panel) return;
    const saved = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(saved) && saved >= min && saved <= max) {
      shell.style.setProperty(cssVar, saved + 'px');
    }

    const widthLimit = () => {
      if (getComputedStyle(panel).position === 'fixed') return Math.min(max, innerWidth - 40);
      const other = panel === $('.sidebar') ? $('#features') : $('.sidebar');
      const style = getComputedStyle(other);
      const otherWidth =
        style.display !== 'none' && style.position !== 'fixed' ? other.getBoundingClientRect().width : 0;
      const mainWidth = innerWidth > 1150 ? 360 : 320;
      return Math.min(max, Math.max(min, innerWidth - mainWidth - otherWidth));
    };
    const applyWidth = raw => {
      const limit = widthLimit();
      const width = clamp(raw, min, limit);
      shell.style.setProperty(cssVar, width + 'px');
      localStorage.setItem(storageKey, String(width));
    };
    fitters.push(() => {
      const width = parseFloat(shell.style.getPropertyValue(cssVar)) || panel.getBoundingClientRect().width;
      if (width && width > widthLimit()) applyWidth(width);
    });

    const resetWidth = () => {
      shell.style.removeProperty(cssVar);
      localStorage.removeItem(storageKey);
      fitPanels();
    };

    handle.addEventListener('dblclick', e => {
      e.preventDefault();
      resetWidth();
    });

    handle.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const delta = (e.key === 'ArrowRight' ? 16 : -16) * arrowSign;
        applyWidth(panel.getBoundingClientRect().width + delta);
      } else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        resetWidth();
      }
    });

    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || innerWidth <= 650) return;
      e.preventDefault();
      handle.setPointerCapture?.(e.pointerId);
      handle.classList.add('dragging');
      document.body.classList.add('resizing-panels');
      const onMove = moveEvent => applyWidth(computeWidth(moveEvent));
      const onUp = upEvent => {
        handle.releasePointerCapture?.(upEvent.pointerId);
        handle.classList.remove('dragging');
        document.body.classList.remove('resizing-panels');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  };

  bindResizer({
    handle: $('#sidebar-resizer'),
    panel: $('.sidebar'),
    cssVar: '--sidebar-width',
    storageKey: 'starport-sidebar-width',
    min: 180,
    max: 520,
    computeWidth: e => e.clientX,
    arrowSign: 1
  });

  bindResizer({
    handle: $('#features-resizer'),
    panel: $('#features'),
    cssVar: '--features-width',
    storageKey: 'starport-features-width',
    min: 220,
    max: 520,
    computeWidth: e => innerWidth - e.clientX,
    arrowSign: -1
  });
  fitPanels();
  window.addEventListener('resize', fitPanels);
  const visibility = new MutationObserver(fitPanels);
  visibility.observe(shell, { attributes: true, attributeFilter: ['class'] });
  visibility.observe($('#features'), { attributes: true, attributeFilter: ['class'] });
  visibility.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar'] });
}
