'use strict';

// Workbench folder picker and persistent working folders.

// Splits an absolute path into clickable address-bar steps; UNC and other roots stay whole.
function folderTrail(path) {
  const drive = /^[a-z]:\\/i.exec(path)?.[0];
  if (!drive && !path.startsWith('/')) return [{ label: path, path }];
  const root = drive || '/';
  const separator = drive ? '\\' : '/';
  const parts = [{ label: drive ? drive.slice(0, 2) : '/', path: root }];
  let at = root;
  for (const part of path.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    at += (at.endsWith(separator) ? '' : separator) + part;
    parts.push({ label: part, path: at });
  }
  return parts;
}

// Windows paths compare case-insensitively, with either slash.
const folderKey = path =>
  String(path || '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
function inFolder(path, folder) {
  const p = folderKey(path);
  const f = folderKey(folder);
  return !!p && !!f && (p === f || p.startsWith(f + '\\'));
}
function currentProject() {
  const projectId = state.chat ? state.chat.project_id : state.draftGroup;
  return state.projects.find(project => project.id === projectId) || null;
}
// After a folder is renamed in Starport, paths the page still holds move with it.
function movedPath(path, from, to) {
  return inFolder(path, from) ? to + String(path).slice(String(from).replace(/[\\/]+$/, '').length) : path;
}

// options.modal: open in the browser's top layer above other overlays;
// options.onRename(from, to): the caller keeps any path it holds in step with a rename;
// options.onClose(chosen): runs whenever the picker closes; chosen is true after a folder was picked.
// Files, images and text dropped onto the picker are saved into the folder under the pointer.
// Over the main window it floats without a backdrop, so things can be dragged in from the chat.
function openFolderPicker(initial, onSelect, title = '选择工作目录', options = {}) {
  const dialog = $('#folder-dialog');
  if (dialog.open) dialog.close();
  dialog.replaceChildren();
  dialog.style.cssText = '';
  let floating = false;
  try {
    floating = !options.modal && !document.querySelector('dialog:modal');
  } catch {}
  dialog.classList.toggle('floating', floating);
  dialog.classList.remove('is-dropping');
  let chosen = false;
  let current = null;
  let request = 0;
  let creating = false;
  let renaming = false;
  const visited = [];
  let recent = [...new Set(state.chats.map(chat => chat.workspace).filter(Boolean))].slice(0, 5);
  const baseName = path => path.split(/[\\/]/).filter(Boolean).pop() || path;

  const back = el('button', {
    type: 'button',
    class: 'icon-button folder-nav',
    text: '←',
    'aria-label': t('后退'),
    title: t('后退') + ' · Alt ←',
    disabled: true
  });
  const up = el('button', {
    type: 'button',
    class: 'icon-button folder-nav',
    text: '↑',
    'aria-label': t('上一级'),
    title: t('上一级') + ' · Alt ↑',
    disabled: true
  });
  const crumbs = el('nav', { class: 'folder-crumbs', 'aria-label': t('当前位置') });
  const pathInput = el('input', {
    id: 'folder-path',
    type: 'text',
    value: initial,
    'aria-label': t('文件夹路径'),
    placeholder: t('输入或粘贴完整路径')
  });
  const go = el('button', { type: 'submit', class: 'secondary-button', text: t('打开') });
  const form = el('form', { class: 'folder-path-form' }, [pathInput, go]);
  form.hidden = true;
  const edit = el('button', {
    type: 'button',
    class: 'icon-button folder-nav',
    text: '✎',
    'aria-label': t('编辑路径'),
    title: t('编辑路径') + ' · Ctrl L'
  });
  const places = el('nav', { class: 'folder-places', 'aria-label': t('常用位置') });
  const search = el('input', {
    id: 'folder-search',
    type: 'search',
    placeholder: t('筛选文件夹'),
    'aria-label': t('筛选文件夹')
  });
  const create = el('button', {
    type: 'button',
    class: 'secondary-button folder-create',
    text: '＋ ' + t('新建文件夹'),
    disabled: true
  });
  const rename = el('button', {
    type: 'button',
    class: 'secondary-button folder-create',
    text: t('重命名'),
    title: t('给当前文件夹改名，星港里用到它的对话和项目会一起更新'),
    disabled: true
  });
  const status = el('p', { class: 'folder-status', role: 'status' });
  const list = el('div', { class: 'folder-list', id: 'folder-list', 'aria-label': t('文件夹') });
  const selected = el('p', { class: 'folder-selection', id: 'folder-selection' });
  const choose = el('button', {
    id: 'folder-choose',
    type: 'button',
    class: 'primary-button',
    text: t('选择此文件夹'),
    disabled: true
  });
  const cancel = el('button', { type: 'button', class: 'secondary-button', text: t('取消') });
  cancel.onclick = () => dialog.close();
  const close = el('button', { type: 'button', class: 'icon-button sp-close', 'aria-label': t('关闭') });
  close.onclick = () => dialog.close();

  function draw() {
    const query = search.value.toLocaleLowerCase();
    const matches = item => item.name.toLocaleLowerCase().includes(query);
    const folders = (current?.folders || []).filter(matches);
    const files = (current?.files || []).filter(matches);
    list.replaceChildren(
      ...folders.map(folder => {
        const button = el(
          'button',
          { type: 'button', class: 'folder-entry', title: folder.path, 'data-drop-path': folder.path },
          [
            folderIcon('folder', 'folder-entry-icon'),
            el('span', { class: 'folder-entry-name', text: folder.name }),
            el('span', { 'aria-hidden': 'true', text: '›' })
          ]
        );
        button.onclick = () => navigate(folder.path);
        return button;
      }),
      // Files are shown, not opened: they tell where something dropped in has landed.
      ...files.map(file =>
        el('div', { class: 'folder-file', title: file.name }, [
          folderIcon('file', 'folder-entry-icon'),
          el('span', { class: 'folder-entry-name', text: file.name })
        ])
      )
    );
    const unlisted = (current?.fileCount || 0) - (current?.files?.length || 0);
    if (unlisted > 0 && !query) list.append(el('p', { class: 'folder-more', text: t('还有 {count} 个文件未列出', { count: unlisted }) }));
    if (!folders.length && !files.length) {
      list.append(el('p', { class: 'muted', text: t(query ? '没有匹配的文件或文件夹' : '这个文件夹是空的') }));
    }
  }

  function drawCrumbs() {
    const parts = folderTrail(current.path);
    crumbs.replaceChildren(
      ...parts.flatMap((part, index) => {
        const button = el('button', {
          type: 'button',
          class: 'folder-crumb',
          text: part.label,
          title: part.path,
          'data-drop-path': part.path
        });
        if (index === parts.length - 1) button.setAttribute('aria-current', 'location');
        button.onclick = () => navigate(part.path);
        return index ? [el('span', { class: 'folder-crumb-gap', 'aria-hidden': 'true', text: '›' }), button] : [button];
      })
    );
    crumbs.scrollLeft = crumbs.scrollWidth;
  }

  function drawPlaces() {
    const roots = current?.roots || [];
    const drive = root => (root.kind ? root.kind === 'drive' : /^(?:[A-Z]:|\/)$/.test(root.label));
    const glyphs = { 桌面: '▭', 文档: '▤', 下载: '↓', 主目录: '⌂', 默认工作目录: '✦' };
    const placeName = root => (root.label === '下载' && i18n.language === 'en' ? 'Downloads' : t(root.label));
    const place = (label, path, glyph) => {
      const button = el('button', { type: 'button', class: 'folder-place', title: path, 'data-drop-path': path }, [
        el('span', { 'aria-hidden': 'true', text: glyph }),
        el('span', { text: label })
      ]);
      if (path === current?.path) button.setAttribute('aria-current', 'location');
      button.onclick = () => navigate(path);
      return button;
    };
    const section = (title, items) => (items.length ? [el('h3', { text: t(title) }), ...items] : []);
    places.replaceChildren(
      ...section(
        '快速访问',
        roots.filter(root => !drive(root)).map(root => place(placeName(root), root.path, glyphs[root.label] || '⌑'))
      ),
      ...section(
        '最近使用',
        recent.map(path => place(baseName(path), path, '◷'))
      ),
      ...section(
        '此电脑',
        roots.filter(drive).map(root => place(root.label, root.path, '◫'))
      )
    );
  }

  function editPath(editing) {
    form.hidden = !editing;
    crumbs.hidden = edit.hidden = editing;
    if (editing) {
      pathInput.value = current?.path || pathInput.value;
      pathInput.focus();
      pathInput.select();
    } else {
      choose.disabled = !current;
    }
  }

  async function navigate(path, remember = true) {
    const revision = ++request;
    const from = current?.path;
    choose.disabled = up.disabled = back.disabled = create.disabled = rename.disabled = true;
    status.textContent = t('正在读取文件夹…');
    list.setAttribute('aria-busy', 'true');
    try {
      const result = await api('/folders?' + new URLSearchParams({ path }));
      if (revision !== request || !dialog.open) return;
      if (remember && from && from !== result.path) visited.push(from);
      const editing = !form.hidden;
      current = result;
      search.value = '';
      status.textContent = t(READY_STATUS);
      selected.textContent = current.path;
      selected.title = current.path;
      draw();
      drawCrumbs();
      drawPlaces();
      editPath(false);
      create.disabled = false;
      rename.disabled = !current.parent;
      if (editing) (list.querySelector('.folder-entry') || search).focus();
    } catch (error) {
      if (revision !== request) return;
      status.textContent = notice(error.message);
      choose.disabled = !current || !form.hidden;
      create.disabled = !current;
      rename.disabled = !current?.parent;
    } finally {
      if (revision === request) {
        list.setAttribute('aria-busy', 'false');
        up.disabled = !current?.parent;
        back.disabled = !visited.length;
      }
    }
  }

  function freshName() {
    const taken = new Set((current?.folders || []).map(folder => folder.name.toLocaleLowerCase()));
    let candidate = t('新建文件夹');
    for (let n = 2; taken.has(candidate.toLocaleLowerCase()); n++) {
      candidate = t('新建文件夹') + ` (${n})`;
    }
    return candidate;
  }

  create.onclick = () => {
    if (!current) return;
    const pending = list.querySelector('.folder-new input');
    if (pending) {
      pending.focus();
      return;
    }
    const parent = current.path;
    const input = el('input', {
      type: 'text',
      value: freshName(),
      maxlength: '255',
      'aria-label': t('新文件夹名称')
    });
    const save = el('button', { type: 'submit', class: 'primary-button', text: t('创建') });
    const dismiss = el('button', { type: 'button', class: 'secondary-button', text: t('取消') });
    const row = el('form', { class: 'folder-new' }, [
      el('span', { 'aria-hidden': 'true', text: '⌑' }),
      input,
      save,
      dismiss
    ]);
    dismiss.onclick = () => {
      row.remove();
      create.focus();
    };
    input.onkeydown = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss.click();
      }
    };
    row.onsubmit = async e => {
      e.preventDefault();
      if (creating) return;
      creating = save.disabled = true;
      try {
        const folder = await api('/folders', 'POST', { parent, name: input.value });
        if (!dialog.open) return;
        toast('已新建文件夹 {name}', { name: folder.name });
        await navigate(folder.path);
      } catch (error) {
        status.textContent = notice(error.message);
        if (row.isConnected) input.focus();
      } finally {
        creating = save.disabled = false;
      }
    };
    list.prepend(row);
    list.scrollTop = 0;
    input.focus();
    input.select();
  };

  function renamed(from, to) {
    for (let i = 0; i < visited.length; i++) visited[i] = movedPath(visited[i], from, to);
    recent = recent.map(path => movedPath(path, from, to));
    if (state.workspace) state.workspace = movedPath(state.workspace, from, to);
    state.draftWorkspaces = (state.draftWorkspaces || []).map(path => movedPath(path, from, to));
    options.onRename?.(from, to);
  }

  // Renames the folder being viewed; the server moves every Starport path inside it along.
  rename.onclick = () => {
    if (!current?.parent) return;
    const pending = list.querySelector('.folder-new input');
    if (pending) {
      pending.focus();
      return;
    }
    const from = current.path;
    const input = el('input', { type: 'text', value: baseName(from), maxlength: '255', 'aria-label': t('新名称') });
    const save = el('button', { type: 'submit', class: 'primary-button', text: t('改名') });
    const dismiss = el('button', { type: 'button', class: 'secondary-button', text: t('取消') });
    const row = el('form', { class: 'folder-new' }, [
      el('span', { 'aria-hidden': 'true', text: '✎' }),
      input,
      save,
      dismiss
    ]);
    dismiss.onclick = () => {
      row.remove();
      rename.focus();
    };
    input.onkeydown = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss.click();
      }
    };
    row.onsubmit = async e => {
      e.preventDefault();
      if (renaming) return;
      if (input.value.trim() === baseName(from)) {
        dismiss.click();
        return;
      }
      renaming = save.disabled = true;
      try {
        const result = await api('/folders/rename', 'POST', { path: from, name: input.value });
        renamed(from, result.path);
        toast(result.chats ? '已改名为 {name}，{count} 个对话的工作目录已一并更新' : '已改名为 {name}', {
          name: baseName(result.path),
          count: result.chats
        });
        await refresh().catch(() => {});
        if (dialog.open) await navigate(result.path, false);
      } catch (error) {
        status.textContent = notice(error.message);
        if (row.isConnected) input.focus();
      } finally {
        renaming = save.disabled = false;
      }
    };
    list.prepend(row);
    list.scrollTop = 0;
    input.focus();
    input.select();
  };

  form.onsubmit = e => {
    e.preventDefault();
    navigate(pathInput.value);
  };
  form.addEventListener('focusout', e => {
    if (current && !form.hidden && !form.contains(e.relatedTarget)) editPath(false);
  });
  pathInput.onkeydown = e => {
    if (e.key === 'Escape' && current) {
      e.preventDefault();
      e.stopPropagation();
      editPath(false);
      edit.focus();
    }
  };
  pathInput.oninput = () => {
    choose.disabled = true;
  };
  edit.onclick = () => editPath(true);
  crumbs.onclick = e => {
    if (e.target === crumbs) editPath(true);
  };
  up.onclick = () => navigate(current.parent);
  back.onclick = () => {
    const path = visited.pop();
    if (path) navigate(path, false);
  };
  search.oninput = draw;
  search.onkeydown = e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list.querySelector('.folder-entry')?.focus();
    }
  };
  list.onkeydown = e => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.target.closest('.folder-new')) return;
    const entries = [...list.querySelectorAll('.folder-entry')];
    const index = entries.indexOf(document.activeElement);
    if (!entries.length) return;
    e.preventDefault();
    entries[
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? entries.length - 1
          : Math.max(0, Math.min(entries.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
    ].focus();
  };
  dialog.onkeydown = e => {
    const typing = !!e.target.closest('input,.folder-new');
    // A floating picker is not modal, so Escape is not handled by the browser.
    if (e.key === 'Escape' && floating) {
      e.preventDefault();
      e.stopPropagation();
      dialog.close();
    } else if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      if (!back.disabled) back.click();
    } else if ((e.altKey && e.key === 'ArrowUp') || (e.key === 'Backspace' && !typing)) {
      e.preventDefault();
      if (!up.disabled) up.click();
    } else if (
      (e.ctrlKey && e.key.toLowerCase() === 'l') ||
      (e.altKey && e.key.toLowerCase() === 'd') ||
      e.key === 'F4'
    ) {
      e.preventDefault();
      editPath(true);
    }
  };
  choose.onclick = async () => {
    if (!current || choose.disabled) return;
    choose.disabled = true;
    try {
      await onSelect(current.path);
      chosen = true;
      dialog.close();
    } catch (error) {
      status.textContent = notice(error.message);
      choose.disabled = false;
    }
  };

  // Dropping: onto a folder, crumb or place puts it there; anywhere else, into the folder being viewed.
  const dropHint = el('div', { class: 'folder-drop-hint', 'aria-hidden': 'true' });
  let draggingOut = false;
  let dropAt = null;
  const dropPath = e => e.target.closest?.('[data-drop-path]')?.dataset.dropPath || current?.path || '';
  const clearDrop = () => {
    dialog.classList.remove('is-dropping');
    dropAt?.classList.remove('drop-target');
    dropAt = null;
  };
  dialog.ondragstart = () => {
    draggingOut = true;
  };
  dialog.ondragend = () => {
    draggingOut = false;
  };
  dialog.ondragover = e => {
    if (draggingOut || !current || !canDropInFolder(e.dataTransfer)) return;
    e.preventDefault();
    // "copy" keeps the source application from deleting anything; Starport moves files itself.
    e.dataTransfer.dropEffect = 'copy';
    const node = e.target.closest?.('[data-drop-path]') || null;
    if (node !== dropAt) {
      dropAt?.classList.remove('drop-target');
      node?.classList.add('drop-target');
      dropAt = node;
    }
    dialog.classList.add('is-dropping');
    dropHint.textContent = t('松开放入「{name}」', { name: folderBaseName(dropPath(e)) });
  };
  dialog.ondragleave = e => {
    if (!dialog.contains(e.relatedTarget)) clearDrop();
  };
  dialog.ondrop = e => {
    if (draggingOut || !current || !canDropInFolder(e.dataTransfer)) return;
    e.preventDefault();
    const target = dropPath(e);
    const dropped = readFolderDrop(e.dataTransfer);
    clearDrop();
    receive(target, dropped);
  };
  async function receive(target, dropped) {
    const name = folderBaseName(target);
    status.textContent = t('正在放入「{name}」…', { name });
    let result;
    try {
      result = await deliverFolderDrop(target, dropped);
    } catch (error) {
      result = { errors: [error.message] };
    }
    for (const message of folderDropMessages(result, name)) toast(message.text, message.values);
    if (!dialog.open) return;
    if (result.errors?.length) status.textContent = notice(result.errors[0]);
    if (current && folderKey(current.path) === folderKey(target)) await navigate(current.path, false);
    else if (!result.errors?.length) status.textContent = t(READY_STATUS);
  }

  const heading = el('div', { class: 'dialog-heading' }, [el('h2', { text: t(title) }), close]);
  // The floating picker moves by its title bar, to uncover what is to be dragged in.
  if (floating) {
    heading.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('button,input,a')) return;
      const box = dialog.getBoundingClientRect();
      const dx = e.clientX - box.left;
      const dy = e.clientY - box.top;
      heading.setPointerCapture(e.pointerId);
      const move = event => {
        const left = Math.min(Math.max(event.clientX - dx, 80 - box.width), window.innerWidth - 80);
        const top = Math.min(Math.max(event.clientY - dy, 0), window.innerHeight - 48);
        Object.assign(dialog.style, { inset: 'auto', margin: '0', left: `${left}px`, top: `${top}px` });
      };
      const stop = () => {
        heading.removeEventListener('pointermove', move);
        heading.removeEventListener('pointerup', stop);
        heading.removeEventListener('pointercancel', stop);
      };
      heading.addEventListener('pointermove', move);
      heading.addEventListener('pointerup', stop);
      heading.addEventListener('pointercancel', stop);
    });
  }

  dialog.setAttribute('aria-label', t(title));
  dialog.append(
    heading,
    el('div', { class: 'folder-toolbar' }, [back, up, el('div', { class: 'folder-address' }, [crumbs, form, edit])]),
    el('div', { class: 'folder-body' }, [
      places,
      el('div', { class: 'folder-main' }, [
        el('div', { class: 'folder-tools' }, [search, rename, create]),
        status,
        list,
        dropHint
      ])
    ]),
    el('div', { class: 'dialog-footer' }, [selected, cancel, choose])
  );
  dialog.onclose = () => {
    // close fires as a later task; one left over from a picker this one replaced finds it open.
    if (dialog.open) return;
    request++;
    clearDrop();
    options.onClose?.(chosen);
  };
  if (floating) dialog.show();
  else dialog.showModal();
  search.focus();
  navigate('').then(() => {
    if (dialog.open && request === 1 && initial && initial !== current?.path) navigate(initial, false);
  });
}

const READY_STATUS = '点击文件夹进入，选好后点「选择此文件夹」。文件、图片和文字可以直接拖进来。';

// Line icons drawn like ui-kit.js, which loads after this file.
const FOLDER_ICONS = {
  folder:
    '<path d="M3.5 7V5.5a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5v10.5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
  file: '<path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z"/><path d="M13.5 3.5v5h5"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  cross: '<path d="M7 7l10 10M17 7 7 17"/>'
};
function folderIcon(name, className = 'wf-icon') {
  const node = el('span', { class: className, 'aria-hidden': 'true' });
  node.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${FOLDER_ICONS[name] || ''}</svg>`;
  return node;
}

// ---- Dropping files, images and text into a folder ---------------------------------------------
// Files dragged out of Explorer or the desktop are moved: the server finds the original by name,
// size and time. Anything it cannot find, or cannot remove, arrives as a copy. Images and links
// become files, plain text a .txt file named after its first line. Nothing is overwritten.

function canDropInFolder(transfer) {
  const types = [...(transfer?.types || [])];
  return ['Files', 'text/plain', 'text/uri-list', 'text/html'].some(type => types.includes(type));
}

// Everything is read while the drop event lasts; the browser empties the DataTransfer afterwards.
function readFolderDrop(transfer) {
  const files = [];
  const folders = [];
  const items = [...(transfer.items || [])].filter(item => item.kind === 'file');
  if (items.length) {
    for (const item of items) {
      const entry = item.webkitGetAsEntry?.();
      const file = item.getAsFile();
      if (entry?.isDirectory) folders.push(entry.name);
      else if (file) files.push(file);
    }
  } else files.push(...(transfer.files || []));
  return {
    files,
    folders,
    html: transfer.getData('text/html') || '',
    uris: (transfer.getData('text/uri-list') || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#')),
    text: transfer.getData('text/plain') || ''
  };
}

async function sendToFolder(folder, name, blob) {
  const post = () =>
    fetch('/api/folders/receive?' + new URLSearchParams({ folder, name }), {
      method: 'POST',
      headers: { 'X-Hub-Token': token, 'Content-Type': 'application/octet-stream' },
      body: blob
    });
  let response = await post();
  if ([401, 403].includes(response.status) && (await refreshLocalToken())) response = await post();
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
  return data;
}

const DROP_IMAGE_TYPES = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
  'image/bmp': '.bmp'
};
const unsafeNameCharacters = /[<>:"/\\|?*\x00-\x1f]/g;
function withExtension(name, type) {
  const ext = DROP_IMAGE_TYPES[String(type || '').split(';')[0]];
  return ext && !/\.[a-z0-9]{1,8}$/i.test(name) ? name + ext : name;
}
function droppedTextName(text) {
  const line = String(text).split(/\r?\n/).map(part => part.trim()).find(Boolean) || '';
  const stem = line.replace(unsafeNameCharacters, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).replace(/[. ]+$/, '');
  return (stem || t('拖入的文字')) + '.txt';
}
function dataUrlBlob(href) {
  const comma = href.indexOf(',');
  const meta = href.slice(5, comma);
  const body = href.slice(comma + 1);
  const type = meta.split(';')[0] || 'text/plain';
  if (!/;base64$/i.test(meta)) return new Blob([decodeURIComponent(body)], { type });
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}
function responseFileName(response, url, type, label) {
  const disposition = response.headers.get('content-disposition') || '';
  let name = '';
  try {
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    name = encoded ? decodeURIComponent(encoded) : /filename="?([^";]+)"?/i.exec(disposition)?.[1] || '';
    if (!name) {
      const last = decodeURIComponent(url.pathname.split('/').pop() || '');
      if (/\.[a-z0-9]{1,8}$/i.test(last)) name = last;
    }
  } catch {}
  return withExtension(name || label || t('图片'), type);
}

// An image or link: the page's own (chat attachments, pasted images) are read here, web images
// are downloaded by Starport, and any other link becomes a Windows internet shortcut.
async function saveLinkToFolder(folder, href, { image = false, label = '' } = {}) {
  const url = new URL(href, location.href);
  const name = String(label).replace(unsafeNameCharacters, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (url.protocol === 'data:') {
    const blob = dataUrlBlob(url.href);
    return sendToFolder(folder, withExtension(name || t('图片'), blob.type), blob);
  }
  if (url.protocol === 'blob:' || url.origin === location.origin) {
    const response = await fetch(url.href);
    if (!response.ok) throw new Error(t('无法读取拖入的内容'));
    const blob = await response.blob();
    return sendToFolder(folder, responseFileName(response, url, blob.type, name), blob);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(t('无法保存这个链接'));
  if (image || /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(url.pathname)) {
    try {
      return await api('/folders/fetch-image', 'POST', { folder, url: url.href });
    } catch (error) {
      if (image) throw error;
    }
  }
  const shortcut = `[InternetShortcut]\r\nURL=${url.href}\r\n`;
  return sendToFolder(folder, (name || url.hostname) + '.url', new Blob([shortcut], { type: 'text/plain' }));
}

async function deliverFolderDrop(folder, dropped) {
  const result = { moved: 0, copied: 0, same: 0, saved: [], folders: dropped.folders.length, errors: [] };
  const attempt = async job => {
    try {
      result.saved.push((await job()).name);
    } catch (error) {
      result.errors.push(error.message);
    }
  };
  const doc = dropped.html ? new DOMParser().parseFromString(dropped.html, 'text/html') : null;
  const htmlText = (doc?.body?.textContent || '').trim();
  const plain = dropped.text.trim();
  const image = doc?.querySelector('img[src]');
  const imageSrc = image?.getAttribute('src') || '';
  const anchor = doc?.querySelector('a[href]');
  const uri = dropped.uris[0] || (/^https?:\/\/\S+$/i.test(plain) ? plain : '');
  const pageOwned = src => {
    try {
      const url = new URL(src, location.href);
      return ['data:', 'blob:'].includes(url.protocol) || url.origin === location.origin;
    } catch {
      return false;
    }
  };
  const imageOnly = image && !htmlText;
  if (imageOnly && pageOwned(imageSrc)) {
    await attempt(() => saveLinkToFolder(folder, imageSrc, { image: true, label: image.getAttribute('alt') || '' }));
  } else if (dropped.files.length) {
    const answers = [];
    for (let i = 0; i < dropped.files.length; i += 200) {
      const batch = dropped.files.slice(i, i + 200);
      try {
        const reply = await api('/folders/move-dropped', 'POST', {
          folder,
          files: batch.map(file => ({ name: file.name, size: file.size, lastModified: file.lastModified }))
        });
        answers.push(...(reply.results || []));
      } catch {
        answers.push(...batch.map(() => null));
      }
    }
    for (const [index, file] of dropped.files.entries()) {
      const status = answers[index]?.status;
      if (status === 'moved') result.moved++;
      else if (status === 'copied') result.copied++;
      else if (status === 'same') result.same++;
      else {
        try {
          await sendToFolder(folder, file.name, file);
          result.copied++;
        } catch (error) {
          result.errors.push(error.message);
        }
      }
    }
  } else if (imageOnly) {
    await attempt(() => saveLinkToFolder(folder, imageSrc, { image: true, label: image.getAttribute('alt') || '' }));
  } else if (uri && (!plain || plain === uri || (anchor && htmlText === anchor.textContent.trim()))) {
    await attempt(() => saveLinkToFolder(folder, uri, { label: anchor?.textContent.trim() || '' }));
  } else if (plain) {
    await attempt(() =>
      sendToFolder(folder, droppedTextName(dropped.text), new Blob([dropped.text], { type: 'text/plain;charset=utf-8' }))
    );
  }
  return result;
}

function folderDropMessages(result, name) {
  const messages = [];
  const { moved = 0, copied = 0, same = 0, saved = [], folders = 0, errors = [] } = result;
  if (moved && copied) messages.push({ text: '已移动 {moved} 个、复制 {copied} 个文件到「{name}」', values: { moved, copied, name } });
  else if (moved) messages.push({ text: '已移动 {count} 个文件到「{name}」', values: { count: moved, name } });
  else if (copied) messages.push({ text: '已复制 {count} 个文件到「{name}」', values: { count: copied, name } });
  if (saved.length) messages.push({ text: '已保存「{file}」到「{name}」', values: { file: saved.join(i18n.language === 'en' ? ', ' : '、'), name } });
  if (same && !moved && !copied) messages.push({ text: '文件已在「{name}」里', values: { name } });
  if (folders) messages.push({ text: '暂不支持拖入文件夹，已跳过 {count} 个', values: { count: folders } });
  if (errors.length) messages.push({ text: notice(errors[0]), values: {} });
  return messages;
}

// ---- Working-folder panel ----------------------------------------------------------------------
// One panel for a conversation's folders (openChatFoldersManager) and a project's default folders
// (openProjectFoldersManager): one row per folder, the primary first. Clicking a folder swaps it for
// one chosen in the picker; 更换主目录 asks which listed folder becomes the primary.
let mountedPopover = null;
function closeMountedFoldersManager() {
  if (mountedPopover) {
    mountedPopover.hidden = true;
    mountedPopover._modeKey = '';
    mountedPopover._cancelPick = null;
    mountedPopover._syncBusy = null;
  }
}

function syncMountedFoldersManager() {
  if (!mountedPopover?.hidden) mountedPopover?._syncBusy?.();
}

function ensureMountedFoldersPopover() {
  if (mountedPopover) return mountedPopover;
  mountedPopover = el('div', {
    id: 'mounted-folders-popover',
    class: 'wf-pop sp-panel',
    role: 'dialog',
    'aria-label': t('工作文件夹'),
    hidden: true
  });
  document.body.append(mountedPopover);
  document.addEventListener('pointerdown', e => {
    if (!mountedPopover || mountedPopover.hidden) return;
    if (mountedPopover.contains(e.target) || (mountedPopover._anchor && mountedPopover._anchor.contains(e.target))) return;
    closeMountedFoldersManager();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !mountedPopover || mountedPopover.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    if (mountedPopover._cancelPick) mountedPopover._cancelPick();
    else closeMountedFoldersManager();
  });
  return mountedPopover;
}

function positionMountedFoldersPopover(anchor) {
  const pop = mountedPopover;
  if (!pop) return;
  pop.classList.toggle('centered', !anchor);
  pop.style.left = pop.style.top = pop.style.bottom = '';
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const width = pop.offsetWidth || 420;
  pop.style.left = `${Math.round(Math.max(12, Math.min(window.innerWidth - width - 12, r.left)))}px`;
  if (r.top > Math.min(pop.offsetHeight + 20, window.innerHeight / 2)) {
    pop.style.bottom = `${Math.round(window.innerHeight - r.top + 8)}px`;
    pop.style.top = 'auto';
  } else {
    pop.style.top = `${Math.round(r.bottom + 8)}px`;
    pop.style.bottom = 'auto';
  }
}

function folderBaseName(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
}

// The folder a path sits in, shown under its name (for example, "/work/projects" for "/work/projects/demo").
function folderParent(p) {
  const trimmed = String(p || '').replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (cut < 0) return String(p || '');
  const parent = trimmed.slice(0, cut);
  return /^[a-z]:$/i.test(parent) ? parent + '\\' : parent || '/';
}

// Long paths keep their drive and last folders: "C:\…\Temp\notes\Desktop".
function shortFolderPath(p, max = 46) {
  const text = String(p || '');
  if (text.length <= max) return text;
  const sep = text.includes('\\') ? '\\' : '/';
  const parts = text.split(/[\\/]/);
  const head = parts[0];
  let tail = '';
  for (let i = parts.length - 1; i > 0; i--) {
    const next = parts[i] + (tail ? sep + tail : '');
    if (`${head}${sep}…${sep}${next}`.length > max) break;
    tail = next;
  }
  return tail ? `${head}${sep}…${sep}${tail}` : '…' + text.slice(1 - max);
}

function dedupFolderList(list = []) {
  const seen = new Set(),
    out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const k = folderKey(item);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

function renderFolderPanel(pop, view, picking = false, tab = 'folders') {
  const modeKey = pop._modeKey;
  const redraw = mode => {
    if (pop._modeKey === modeKey) renderFolderPanel(pop, view, mode);
  };
  const folders = view.folders();
  const workspace = view.primary();
  const blocked = () => {
    const message = view.busy?.();
    if (message) toast(message);
    return !!message;
  };
  pop._cancelPick = picking ? () => redraw(false) : null;
  const primaryLabel = i18n.language === 'en' ? 'Primary' : '主目录';

  const choose = replacing => {
    const seed = replacing || folders[0] || state.defaultWorkspace || '';
    closeMountedFoldersManager();
    openFolderPicker(
      seed,
      async picked => {
        if (view.busy?.()) throw new Error(view.busy());
        const taken = folders.find(folder => folderKey(folder) === folderKey(picked));
        if (taken && replacing && folderKey(taken) === folderKey(replacing)) return;
        if (taken) throw new Error(t('「{name}」已经在工作文件夹里', { name: folderBaseName(picked) }));
        if (replacing) {
          await view.save(folders.map(folder => (folderKey(folder) === folderKey(replacing) ? picked : folder)),
            folderKey(replacing) === folderKey(workspace) ? picked : workspace);
          toast('已换成 {name}', { name: folderBaseName(picked) });
        } else {
          await view.save([...folders, picked], !folders.length ? picked : workspace);
          toast('已新增工作文件夹 {name}', { name: folderBaseName(picked) });
        }
      },
      replacing ? t('更换「{name}」', { name: folderBaseName(replacing) }) : t('新增工作文件夹'),
      { projects: false, onClose: () => view.reopen?.() }
    );
  };

  const rows = folders.map(path => {
    const primary = folderKey(path) === folderKey(workspace);
    const action = picking ? (primary ? '' : t('设为主目录')) : t('更换');
    const main = el(
      'button',
      {
        type: 'button',
        class: 'wf-main',
        'data-folder-mutation': '',
        title: `${path}\n${picking ? t(primary ? '已是主目录' : '设为主目录') : t('点击换成其他文件夹')}`
      },
      [
        folderIcon('folder'),
        el('span', { class: 'wf-text' }, [
          el('span', { class: 'wf-name' }, [
            el('span', { class: 'wf-label', text: folderBaseName(path) }),
            primary ? el('span', { class: 'wf-tag', text: primaryLabel, title: t(view.primaryTag) }) : null
          ]),
          el('span', { class: 'wf-path', text: shortFolderPath(folderParent(path)) })
        ]),
        el('span', { class: 'wf-action', 'aria-hidden': 'true', text: action })
      ]
    );
    main.onclick = async () => {
      if (!picking) {
        if (!blocked()) choose(path);
        return;
      }
      if (primary) return redraw(false);
      if (blocked()) return;
      try {
        await view.save([path, ...folders.filter(folder => folderKey(folder) !== folderKey(path))], path);
        toast(view.primaryDone);
        redraw(false);
      } catch (error) {
        toast(notice(error.message));
      }
    };
    const parts = [main];
    if (!picking) {
      const remove = el('button', {
        type: 'button',
        class: 'wf-remove',
        'data-folder-mutation': '',
        title: t('移除'),
        'aria-label': t('移除 {name}', { name: folderBaseName(path) })
      }, [folderIcon('cross')]);
      remove.onclick = async () => {
        if (blocked()) return;
        try {
          await view.save(folders.filter(folder => folderKey(folder) !== folderKey(path)), primary ? '' : workspace);
          redraw(false);
        } catch (error) {
          toast(notice(error.message));
        }
      };
      const open = el('button', {
        type: 'button', class: 'wf-open', title: t('在资源管理器中打开工作目录'),
        'aria-label': t('在资源管理器中打开工作目录') + ' · ' + folderBaseName(path)
      }, [folderIcon('folder')]);
      open.onclick = () => api('/folders/open', 'POST', { path }).catch(error => toast(notice(error.message)));
      const copy = el('button', {
        type: 'button', class: 'wf-open', title: t('复制路径'),
        'aria-label': t('复制路径') + ' · ' + folderBaseName(path),
        onclick: () => StarportFiles.copyPath(path)
      }, [folderIcon('copy')]);
      parts.push(open, copy, remove);
    }
    return el('li', { class: 'wf-row' + (primary ? ' is-primary' : '') }, parts);
  });
  if (picking && workspace) {
    const clear = el('button', { type: 'button', class: 'wf-link', 'data-folder-mutation': '', text: t('无主目录') });
    clear.onclick = async () => {
      if (blocked()) return;
      clear.disabled = true;
      try {
        await view.save(folders, '');
        redraw(false);
      } catch (error) {
        clear.disabled = false;
        toast(notice(error.message));
      }
    };
    rows.push(el('li', { class: 'wf-row' }, [clear]));
  }

  const close = el('button', { type: 'button', class: 'wf-close icon-button', title: t('关闭'), 'aria-label': t('关闭') }, [
    folderIcon('cross')
  ]);
  close.onclick = closeMountedFoldersManager;

  let footer;
  if (picking) {
    const cancel = el('button', { type: 'button', class: 'wf-link', text: t('取消') });
    cancel.onclick = () => redraw(false);
    footer = el('footer', { class: 'wf-foot is-picking' }, [
      el('p', { class: 'wf-prompt', role: 'status', text: t('点击上方一个文件夹，设为主目录') }),
      cancel
    ]);
  } else {
    const add = el('button', { type: 'button', class: 'wf-add', 'data-folder-mutation': '' }, [folderIcon('plus'), el('span', { text: t('新增工作文件夹') })]);
    add.onclick = () => {
      if (!blocked()) choose(null);
    };
    const parts = [add];
    if (folders.length) {
      const change = el('button', { type: 'button', class: 'wf-link', 'data-folder-mutation': '', text: t('更换主目录') });
      change.onclick = () => {
        if (!blocked()) redraw(true);
      };
      parts.push(change);
    }
    if (view.canRestore?.()) {
      const restore = el('button', { type: 'button', class: 'wf-link wf-restore', 'data-folder-mutation': '', text: t('恢复跟随项目默认') });
      restore.onclick = async () => {
        if (blocked()) return;
        restore.disabled = true;
        try {
          await view.restore();
          redraw(false);
        } catch (error) {
          restore.disabled = false;
          toast(notice(error.message));
        }
      };
      parts.push(restore);
    }
    if (workspace && view.canPromote?.(workspace)) {
      const promote = el('button', {
        type: 'button', class: 'wf-link', 'data-folder-mutation': '', text: t('加入项目默认文件夹')
      });
      promote.onclick = async () => {
        if (blocked()) return;
        promote.dataset.saving = '';
        promote.disabled = true;
        try {
          await view.promote(workspace);
          toast('已加入项目默认工作文件夹');
          redraw(false);
        } catch (error) {
          toast(notice(error.message));
        } finally {
          delete promote.dataset.saving;
          promote.disabled = !!view.busy?.();
        }
      };
      parts.push(promote);
    }
    footer = el('footer', { class: 'wf-foot' }, parts);
  }

  const tabs = el('nav', { class: 'wf-tabs sp-segmented', 'aria-label': view.heading }, [
    ['folders', '工作文件夹'], ['tools', '项目工具']
  ].map(([id, label]) => el('button', {
    type: 'button', class: 'wf-tab', 'data-folder-tab': id, 'aria-pressed': String(id === tab), text: t(label),
    onclick: () => {
      if (id === tab) return;
      renderFolderPanel(pop, view, false, id);
      positionMountedFoldersPopover(pop._anchor);
      pop.querySelector('[data-folder-tab="' + id + '"]')?.focus({ preventScroll: true });
    }
  })));
  const tools = tab === 'tools' ? el('section', { class: 'external-tools-panel wf-project-tools', 'aria-label': t('项目工具') }) : null;
  const hint = el('p', { class: 'wf-prompt wf-busy', role: 'status', hidden: true });
  pop.setAttribute('aria-label', view.heading);
  pop.replaceChildren(
    el('header', { class: 'wf-head dialog-heading' }, [
      el('div', { class: 'wf-title' }, [
        el('strong', { text: view.heading }),
        view.owner ? el('span', { text: view.owner, title: view.owner }) : null
      ]),
      close
    ]),
    tabs,
    tools || (folders.length
      ? el('ul', { class: 'wf-list' + (picking ? ' is-picking' : '') }, rows)
      : el('p', { class: 'wf-empty', text: view.emptyText })),
    ...(tools ? [] : [hint, footer])
  );
  pop._syncBusy = () => {
    const message = view.busy?.() || '';
    if (message && picking) {
      redraw(false);
      return;
    }
    pop.classList.toggle('is-readonly', !!message);
    hint.hidden = !message;
    if (hint.textContent !== message) hint.textContent = message;
    for (const button of pop.querySelectorAll('[data-folder-mutation]')) {
      button.disabled = !!message || button.hasAttribute('data-saving');
    }
  };
  pop._syncBusy();
  if (tools) globalThis.StarportExternalTools?.embed(tools, workspace, view.project());
  if (picking) pop.querySelector('.wf-row:not(.is-primary) .wf-main')?.focus();
}

async function openChatFoldersManager({ chat = null, anchor = null, choosePrimary = '' } = {}) {
  const pop = ensureMountedFoldersPopover();
  const targetChat = chat || state.chat || null;
  const modeKey = 'chat:' + (targetChat ? targetChat.id : 'draft');
  if (!pop.hidden && pop._anchor === anchor && pop._modeKey === modeKey && anchor) {
    closeMountedFoldersManager();
    return;
  }
  pop._anchor = anchor || null;
  pop._modeKey = modeKey;

  const projectId = targetChat ? targetChat.project_id : state.draftGroup;
  const openingRevision = viewRevision;
  const project = () => state.projects.find(item => item.id === projectId);
  const draftCurrent = () => !state.chat && state.draftGroup === projectId && viewRevision === openingRevision;
  let workspace = (targetChat ? targetChat.workspace : state.workspace) || '';
  let folders = dedupFolderList([workspace, ...((targetChat ? targetChat.workspaces : state.draftWorkspaces) || [])]);
  let follows = targetChat ? !!targetChat.follow_project : state.draftFollowsProject;
  const apply = data => {
    workspace = data.workspace || '';
    folders = dedupFolderList([workspace, ...data.workspaces]);
    follows = !!data.follow_project;
    if (targetChat) {
      for (const copy of [targetChat, state.chat, state.chats.find(c => c.id === targetChat.id)]) {
        if (copy?.id === targetChat.id) Object.assign(copy, { workspace, workspaces: [...folders], follow_project: follows });
      }
    } else if (draftCurrent()) {
      state.workspace = workspace;
      state.draftWorkspaces = [...folders];
      state.draftFollowsProject = follows;
    }
    renderHeader();
    renderFeatures();
  };
  const busy = () => targetChat && (
    (state.chat?.id === targetChat.id && (state.run || state.collabRunning || state.workflowRunning)) ||
    state.active?.includes(targetChat.id) || globalThis.StarportWorkflows?.chatBusy?.(targetChat.id)
  ) ? t('请先停止当前执行再修改工作文件夹。') : '';
  const canPromote = path => {
    const defaults = project();
    return !!defaults && !(defaults.workspaces || []).some(folder => folderKey(folder) === folderKey(path));
  };
  const persist = async (next, primary, follow = false) => {
    if (busy()) throw new Error(busy());
    if (targetChat) {
      const payload = follow ? { follow_project: true } : { workspace: primary, folders: next };
      const saved = await api('/workbench/chats/' + targetChat.id + '/folders', 'PUT', payload);
      apply(saved);
      return;
    }
    if (!draftCurrent()) throw new Error(t('发送前对话或输入已改变，请检查草稿后重试'));
    if (follow) {
      const defaults = await api('/workbench/projects/' + projectId);
      apply({ ...defaults, follow_project: true });
    } else {
      apply({ workspace: primary, workspaces: next, follow_project: false });
    }
  };

  // A workspace-based tool can ask for its first folder directly. Use the
  // same busy checks and persistence as the folder manager, including drafts.
  if (choosePrimary) {
    if (busy()) throw new Error(busy());
    return new Promise(resolve => {
      openFolderPicker(folders[0] || '', async path => {
        if (viewRevision !== openingRevision || state.chat?.id !== targetChat?.id) {
          throw new Error(t('对话已切换，草稿已保留。'));
        }
        await persist(dedupFolderList([path, ...folders]), path);
      }, choosePrimary, { modal: true, onClose: resolve });
    });
  }

  renderFolderPanel(pop, {
    heading: t('工作文件夹'),
    owner: targetChat ? targetChat.title : t('新对话'),
    folders: () => folders,
    primary: () => workspace,
    project,
    canRestore: () => {
      const defaults = project();
      if (!defaults) return false;
      return !follows || folderKey(workspace) !== folderKey(defaults.workspace)
        || JSON.stringify(folders.map(folderKey)) !== JSON.stringify((defaults.workspaces || []).map(folderKey));
    },
    restore: () => persist([], '', true),
    busy,
    canPromote: targetChat ? canPromote : null,
    promote: async path => {
      if (busy()) throw new Error(busy());
      if (!canPromote(path)) return;
      const defaults = project();
      await api('/workbench/projects/' + projectId, 'PATCH', {
        workspace: defaults.workspace,
        workspaces: dedupFolderList([...(defaults.workspaces || []), path])
      });
      await refresh();
    },
    save: persist,
    primaryTag: '默认写入这里；其他文件夹同样可读写',
    primaryDone: '已设为主目录',
    emptyText: t('还没有工作文件夹'),
    reopen: () => {
      if (viewRevision !== openingRevision || (!targetChat && !draftCurrent())) return;
      openChatFoldersManager({ chat: targetChat, anchor: anchor?.isConnected ? anchor : null });
    }
  });
  pop.hidden = false;
  positionMountedFoldersPopover(anchor);
}

async function openProjectFoldersManager({ projectId, anchor = null, title = '' } = {}) {
  if (!projectId) return openChatFoldersManager({ anchor });
  const pop = ensureMountedFoldersPopover();
  const modeKey = 'project:' + projectId;
  if (!pop.hidden && pop._anchor === anchor && pop._modeKey === modeKey && anchor) {
    closeMountedFoldersManager();
    return;
  }
  pop._anchor = anchor || null;
  pop._modeKey = modeKey;

  const project = () => state.projects.find(item => item.id === projectId);
  let defaults = project();
  if (!defaults) return;
  renderFolderPanel(pop, {
    heading: title || t('默认工作文件夹'),
    owner: defaults.name,
    folders: () => defaults.workspaces,
    primary: () => defaults.workspace,
    project,
    save: async (workspaces, workspace) => {
      defaults = await api('/workbench/projects/' + projectId, 'PATCH', { workspace, workspaces });
      if (project()) Object.assign(project(), defaults);
      if (!state.chat && state.draftGroup === projectId && state.draftFollowsProject) {
        state.workspace = defaults.workspace;
        state.draftWorkspaces = [...defaults.workspaces];
      }
      await refresh();
    },
    primaryTag: '新对话默认以这里为主目录',
    primaryDone: '已设为默认主目录',
    emptyText: t('还没有默认工作文件夹'),
    reopen: () => {
      if (project()) openProjectFoldersManager({ projectId, anchor: anchor?.isConnected ? anchor : null, title });
    }
  });
  pop.hidden = false;
  positionMountedFoldersPopover(anchor);
}

function openMountedFoldersManager(opts = {}) {
  if (opts && opts.projectId) return openProjectFoldersManager(opts);
  return openChatFoldersManager(opts);
}

globalThis.openChatFoldersManager = openChatFoldersManager;
globalThis.openProjectFoldersManager = openProjectFoldersManager;
globalThis.openMountedFoldersManager = openMountedFoldersManager;
