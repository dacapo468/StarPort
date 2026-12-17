'use strict';
globalThis.StarportImports = (() => {
  const SOURCES = {
    codex: { name: 'Codex', heading: '从 Codex 导入', search: '搜索 Codex 对话标题', archive: true },
    claude: { name: 'Claude Code', heading: '从 Claude Code 导入', search: '搜索对话标题或目录', note: '直接读取本机 Claude Code 历史，无需账号连接。' },
    antigravity: { name: 'Antigravity', heading: '从 Antigravity 导入', search: '搜索对话标题或目录', note: '直接读取本机 Antigravity 历史，无需账号连接。星港里还在的对话和子任务不显示。' },
    deepseek: { name: 'DeepSeek', heading: '从 DeepSeek 导入', search: '搜索对话标题或目录', note: '直接读取本机 DeepSeek 历史，无需账号连接。星港每轮自动开的会话和子任务不显示。' },
    ollama: { name: 'Ollama' },
    grok: { name: 'Grok Build' },
    kimi: { name: 'Kimi Code', archive: 'all' },
    qwen: { name: 'Qwen Code', archive: 'all' },
    codebuddy: { name: 'CodeBuddy Code' },
    qoder: { name: 'Qoder CLI' },
    qodercn: { name: 'Qoder CLI CN' },
    mcode: { name: 'MiniMax Code', archive: 'all', manual: true, note: '优先读取本机记录。需要时，读取列表、预览或导入会启动 MiniMax Code CLI。' },
    opencode: { name: 'OpenCode', archive: true },
    copilot: { name: 'GitHub Copilot CLI' },
    zcode: { name: 'ZCode' }
  };
  let button = $('#import-conversations');
  if (!button) {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({
      viewBox: '0 0 24 24',
      width: '16',
      height: '16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true'
    })) {
      icon.setAttribute(k, v);
    }
    const iconPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    iconPath.setAttribute('d', 'M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2');
    icon.append(iconPath);
    const fallback = el('button', { id: 'import-conversations', type: 'button', class: 'plain-button' }, [
      icon,
      el('b', { class: 'i18n-text', 'data-i18n': '导入对话', text: t('导入对话') })
    ]);
    ($('.sidebar-bottom-actions') || $('.sidebar-bottom'))?.prepend(fallback);
    button = fallback;
  }

  const dialog = el('dialog', { id: 'history-dialog', class: 'history-dialog sp-dialog sp-dialog-standard', 'aria-labelledby': 'history-title' });
  document.body.append(dialog);

  let generation = 0;
  let previewGeneration = 0;
  let busy = false;
  let stop = false;
  let searchTimer;

  button.onclick = open;
  dialog.addEventListener('cancel', e => {
    if (busy) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    generation++;
    previewGeneration++;
    clearTimeout(searchTimer);
    button.focus();
  });

  function open() {
    let rows = [];
    let nextCursor = null;
    let selected = new Map();
    let loading = false;
    let activePreview = null;
    const sources = new Map(Object.entries(SOURCES));
    for (const { id, name, custom } of state.providers || []) {
      if (custom && /^acp-[a-z0-9][a-z0-9-]{0,47}$/.test(id)) {
        sources.set(id, { name, manual: true, note: '读取列表、预览或导入会启动该 CLI。工具需支持 ACP 会话列表和回放。' });
      }
    }
    let sourceId = sources.has(currentId()) ? currentId() : 'codex';

    const close = el('button', { type: 'button', class: 'icon-button sp-close', 'aria-label': t('关闭') });
    close.onclick = () => dialog.close();

    const source = el('select', { id: 'history-source', 'aria-label': t('导入来源') }, [
      ...Array.from(sources, ([id, { name }]) => el('option', { value: id, text: name })),
      el('option', { value: 'starport', text: t('星港会话文件') })
    ]);
    source.value = sourceId;

    const sourceNote = el('p', { class: 'muted history-source-note', hidden: true });
    const heading = el('h2', { id: 'history-title' });

    const search = el('input', { type: 'search', maxlength: '300' });
    const unarchived = el('option', { value: 'false', text: t('未归档') });
    const archive = el('select', { 'aria-label': t('已归档') }, [
      unarchived,
      el('option', { value: 'true', text: t('已归档') })
    ]);
    const reload = el('button', { type: 'submit', class: 'secondary-button', text: t('刷新列表') });
    const searchForm = el('form', { class: 'history-search' }, [search, archive, reload]);
    const list = el('div', { class: 'history-list', 'aria-label': t('本机对话历史') });
    const info = el('p', { class: 'muted history-info', role: 'status' });
    const selectAll = el('input', { type: 'checkbox', 'aria-label': t('选择本页') });
    const count = el('span', { class: 'muted' });
    const more = el('button', { type: 'button', class: 'secondary-button', text: t('加载更多') });
    const preview = el('section', { class: 'history-preview', 'aria-label': t('预览') }, [
      el('p', { class: 'muted', text: t('选择一段对话预览') })
    ]);

    const group = el('select', { id: 'history-group' }, [
      el('option', { value: '', text: t('未归属项目') }),
      ...state.projects.map(g => el('option', { value: g.id, text: g.name })),
      el('option', { value: '__new', text: t('新建项目…') })
    ]);
    group.value = state.chat?.project_id || state.draftGroup || '';

    const groupName = el('input', {
      id: 'history-group-name',
      placeholder: t('新项目名称'),
      'aria-label': t('新项目名称'),
      maxlength: '120'
    });
    groupName.hidden = true;
    group.onchange = () => {
      groupName.hidden = group.value !== '__new';
      if (!groupName.hidden) groupName.focus();
    };

    const submit = el('button', { type: 'button', class: 'primary-button', text: t('导入所选对话'), disabled: true });
    const cancel = el('button', { type: 'button', class: 'secondary-button', text: t('完成当前对话后停止') });
    cancel.hidden = true;
    cancel.onclick = () => {
      stop = true;
      cancel.disabled = true;
      cancel.textContent = t('正在停止…');
    };

    const status = el('p', { class: 'history-result', role: 'status' });
    const errors = el('div', { class: 'history-errors', role: 'status' });
    const memoryScan = globalThis.StarportHistoryMemory?.mount({ sources, dialog });

    dialog.replaceChildren(
      el('div', { class: 'dialog-heading' }, [
        el('div', {}, [el('p', { class: 'eyebrow', text: t('本机对话历史') }), heading]),
        close
      ]),
      el('div', { class: 'history-body' }, [
        el('div', { class: 'history-intro' }, [
          el('p', { text: t('把已有的对话带到星港。') }),
          el('p', { class: 'muted', text: t('复制本机对话的文字到星港，可独立继续。各工具可提供的记录不同，超大或不兼容的记录可能无法导入。工具调用不会重新执行，隐藏思考不复制。') }),
          sourceNote
        ]),
        el('div', { class: 'history-options' }, [
          el('div', { class: 'history-options-row' }, [
            el('div', { class: 'history-source' }, [
              el('label', { for: 'history-source', text: t('导入来源') }),
              source
            ]),
            el('div', { class: 'history-destination' }, [
              el('label', { for: 'history-group', text: t('导入到项目') }),
              group,
              groupName
            ]),
            memoryScan?.actions
          ]),
          memoryScan?.node
        ]),
        searchForm,
        el('div', { class: 'history-columns' }, [
          el('section', { class: 'history-catalog' }, [
            el('div', { class: 'history-selection' }, [el('label', {}, [selectAll, t('选择本页')]), count]),
            info,
            list,
            more
          ]),
          preview
        ]),
        el('div', { class: 'history-feedback' }, [status, errors])
      ]),
      el('div', { class: 'dialog-footer' }, [cancel, submit])
    );
    dialog.showModal();

    function sourceLabels() {
      const labels = sources.get(sourceId);
      heading.textContent = labels.heading ? t(labels.heading) : t('从 {name} 导入', { name: labels.name });
      search.placeholder = t(labels.search || '搜索对话标题或目录');
      search.setAttribute('aria-label', search.placeholder);
      archive.hidden = !labels.archive;
      unarchived.textContent = t(labels.archive === 'all' ? '全部对话' : '未归档');
      reload.textContent = t(labels.manual ? '读取列表' : '刷新列表');
      sourceNote.textContent = labels.note ? t(labels.note) : '';
      sourceNote.hidden = !labels.note;
    }

    function controls() {
      count.textContent = t('已选 {count} 个', { count: selected.size });
      submit.disabled = busy || !selected.size;
      const available = rows.filter(r => !r.importedChatId);
      const checked = available.filter(r => selected.has(r.id)).length;
      selectAll.checked = !!available.length && checked === available.length;
      selectAll.indeterminate = checked > 0 && checked < available.length;
      selectAll.disabled = busy || loading || !available.length;
      more.hidden = !nextCursor;
      more.disabled = loading || busy;
      for (const node of [source, search, archive, reload, group, groupName, close]) {
        node.disabled = busy;
      }
    }

    function renderRows() {
      list.replaceChildren();
      for (const row of rows) {
        const checkbox = el('input', {
          type: 'checkbox',
          checked: selected.has(row.id),
          disabled: busy || !!row.importedChatId,
          'aria-label': row.title
        });
        checkbox.onchange = () => {
          checkbox.checked ? selected.set(row.id, row) : selected.delete(row.id);
          controls();
        };
        const title = el('button', {
          type: 'button',
          class: 'history-row-title',
          text: row.title,
          'aria-label': t('预览') + ': ' + row.title,
          'aria-pressed': String(activePreview === row.id),
          disabled: busy
        });
        title.onclick = () => showPreview(row);
        const meta = el('div', { class: 'history-row-meta' }, [
          el('span', { text: new Date(row.updated).toLocaleDateString(i18n.locale) }),
          row.origin === 'starport'
            ? el('span', { class: 'history-origin', text: t('星港发起'), title: t('这段对话由星港发起，星港里已没有它') })
            : null,
          el('span', { text: row.workspace, title: row.workspace })
        ]);
        const item = el('div', { class: 'history-row' + (activePreview === row.id ? ' selected' : '') }, [
          checkbox,
          el('div', { class: 'history-row-content' }, [title, meta])
        ]);
        if (row.importedChatId) {
          const view = el('button', {
            type: 'button',
            class: 'history-imported',
            text: t('已导入'),
            title: t('打开'),
            disabled: busy
          });
          view.onclick = async () => {
            dialog.close();
            try {
              await refresh();
              await openChat(row.importedChatId);
            } catch (e) {
              toast(e.message);
            }
          };
          item.append(view);
        }
        list.append(item);
      }
      controls();
    }

    async function load(append = false) {
      clearTimeout(searchTimer);
      if (!dialog.open || busy) return;
      const revision = ++generation;
      loading = true;
      if (!append) {
        rows = [];
        nextCursor = null;
        renderRows();
      }
      info.textContent = sourceId === 'claude' && state.packaged
        ? t('正在读取 Claude Code 历史。首次使用需要连接 npm 安装 Claude Agent SDK。')
        : t('读取中…');
      controls();
      try {
        const query = new URLSearchParams({ search: search.value, archived: archive.value });
        if (append && nextCursor) query.set('cursor', nextCursor);
        const result = await api('/workbench/history/' + encodeURIComponent(sourceId) + '?' + query);
        if (revision !== generation || !dialog.open) return;
        const ids = new Set(rows.map(r => r.id));
        rows.push(...result.data.filter(r => !ids.has(r.id)));
        nextCursor = result.nextCursor;
        info.textContent = rows.length ? '' : t('没有找到对话');
        renderRows();
      } catch (e) {
        if (revision === generation) info.textContent = notice(e.message);
      } finally {
        if (revision === generation) {
          loading = false;
          controls();
        }
      }
    }

    async function showPreview(row) {
      if (busy) return;
      const revision = ++previewGeneration;
      activePreview = row.id;
      renderRows();
      preview.replaceChildren(el('p', { class: 'muted', text: t('读取中…') }));
      try {
        const result = await api('/workbench/history/' + encodeURIComponent(sourceId) + '/preview?id=' + encodeURIComponent(row.id));
        if (revision !== previewGeneration || !dialog.open) return;
        preview.replaceChildren(
          el('h3', { text: result.title }),
          el('p', { class: 'muted history-folder', text: t('原工作目录') + ' · ' + result.workspace }),
          el('p', { class: 'history-preview-note', text: t('预览只显示开头部分，导入时会读取全部文字消息。') })
        );
        if (!result.messages.length) {
          preview.append(el('p', { class: 'muted', text: t('这段对话没有可导入的用户或助手消息') }));
        }
        for (const message of result.messages) {
          preview.append(
            el('article', { class: 'history-preview-message' }, [
              el('b', { text: message.role === 'user' ? t('你') : (sources.get(message.provider) || sources.get(sourceId)).name }),
              el('div', { text: message.content })
            ])
          );
        }
      } catch (e) {
        if (revision === previewGeneration) {
          preview.replaceChildren(el('p', { class: 'error-note', text: notice(e.message) }));
        }
      }
    }

    searchForm.onsubmit = e => {
      e.preventDefault();
      if (!busy) load();
    };
    function queryChanged() {
      clearTimeout(searchTimer);
      generation++;
      loading = false;
      nextCursor = null;
      rows = [];
      renderRows();
      if (sources.get(sourceId).manual) {
        info.textContent = t('点击「读取列表」查看对话。');
      } else {
        searchTimer = setTimeout(() => load(), 300);
      }
    }
    function loadSource() {
      if (sources.get(sourceId).manual) queryChanged();
      else load();
    }
    archive.onchange = () => {
      if (sources.get(sourceId).manual) queryChanged();
      else load();
    };
    source.onchange = () => {
      if (busy) return;
      if (source.value === 'starport') { dialog.close(); globalThis.StarportTransfer.openImport(); return; }
      if (!sources.has(source.value)) return;
      sourceId = source.value;
      memoryScan?.reset();
      generation++;
      previewGeneration++;
      selected.clear();
      activePreview = null;
      search.value = '';
      archive.value = 'false';
      status.textContent = '';
      errors.replaceChildren();
      preview.replaceChildren(el('p', { class: 'muted', text: t('选择一段对话预览') }));
      sourceLabels();
      loadSource();
    };
    search.oninput = queryChanged;
    more.onclick = () => load(true);
    selectAll.onchange = () => {
      for (const row of rows.filter(r => !r.importedChatId)) {
        selectAll.checked ? selected.set(row.id, row) : selected.delete(row.id);
      }
      renderRows();
    };
    submit.onclick = async () => {
      if (busy || !selected.size) return;
      if (group.value === '__new' && !groupName.value.trim()) {
        groupName.focus();
        status.textContent = t('请填写新项目名称');
        return;
      }
      const model = memoryScan?.snapshot();
      const importedIds = [];
      busy = true;
      memoryScan?.lock(true);
      stop = false;
      generation++;
      loading = false;
      cancel.hidden = false;
      cancel.disabled = false;
      cancel.textContent = t('完成当前对话后停止');
      errors.replaceChildren();
      renderRows();
      const pending = [...selected.values()];
      let imported = 0;
      let skipped = 0;
      let failed = 0;
      try {
        let groupId = group.value || null;
        if (groupId === '__new') {
          const created = await api('/workbench/projects', 'POST', { name: groupName.value.trim() });
          group.insertBefore(el('option', { value: created.id, text: created.name }), group.lastElementChild);
          group.value = groupId = created.id;
          groupName.hidden = true;
        }
        for (const [index, row] of pending.entries()) {
          if (stop) break;
          status.textContent = t('正在导入 {current}/{total}', { current: index + 1, total: pending.length });
          try {
            const result = await api('/workbench/history/' + encodeURIComponent(sourceId) + '/import', 'POST', { id: row.id, project_id: groupId });
            result.status === 'skipped' ? skipped++ : imported++;
            if (result.status === 'imported') importedIds.push(result.chatId);
            selected.delete(row.id);
            row.importedChatId = result.chatId;
            const visible = rows.find(r => r.id === row.id);
            if (visible) visible.importedChatId = result.chatId;
          } catch (e) {
            failed++;
            errors.append(
              el('p', {
                class: 'error-note',
                text: t('导入失败：{name} — {error}', { name: row.title, error: notice(e.message) })
              })
            );
          }
          renderRows();
        }
        status.textContent = t('完成：导入 {imported} 个，跳过 {skipped} 个，失败 {failed} 个', {
          imported,
          skipped,
          failed
        });
        if (model && importedIds.length && !stop) {
          try { await memoryScan.start(importedIds, model); }
          catch (e) { errors.append(el('p', { class: 'error-note', text: notice(e.message) })); }
        }
      } catch (e) {
        status.textContent = notice(e.message);
      } finally {
        busy = false;
        memoryScan?.lock(false);
        cancel.hidden = true;
        renderRows();
        await refresh().catch(e => toast(e.message));
      }
    };
    sourceLabels();
    loadSource();
  }

  return { open };
})();
