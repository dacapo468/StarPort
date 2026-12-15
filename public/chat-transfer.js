'use strict';
globalThis.StarportTransfer = (() => {
  const MIN_EXPORT_VERSION = 1;
  const staleExport = '星港后台仍是旧版本。请等待运行中的任务结束、星港自动重载后再导出，或重启星港。';
  const THEMES = [['light', '晴空'], ['sea', '蔚蓝'], ['port', '星港'], ['deep-space', '深空']];
  const FORMATS = {
    html: ['HTML', '独立网页文件，保留公式、代码和主题切换。', '导出 HTML', 'export-html-file'],
    markdown: ['Markdown', '朴素纯文本，适合复制或交给 AI 阅读。', '导出 Markdown', 'export-markdown-file'],
    png: ['PNG', '短对话生成一张高清图片，较长对话自动分页并打包为 ZIP。', '导出 PNG', 'export-png-file'],
    pdf: ['PDF', '保留公式和代码，文字可选中复制。', '导出 PDF', 'export-pdf-file'],
    starport: ['会话文件', '会话文件包含完整消息和附件，可在另一台电脑的星港中导入并继续对话。', '导出会话文件', 'export-conversation-file']
  };
  const dialog = el('dialog', { id: 'chat-transfer-dialog', class: 'chat-transfer-dialog', 'aria-labelledby': 'chat-transfer-title' });
  document.body.append(dialog);
  let busy = false, generation = 0, returnFocus, stopSelecting;
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { generation++; if (!dialog.open && !stopSelecting) returnFocus?.focus(); });

  const button = (text, className = 'secondary-button') => el('button', { type: 'button', class: className, text: t(text) });

  function shell(title, content, buttons, opener = document.activeElement, standard = false) {
    returnFocus = opener;
    dialog.classList.toggle('sp-dialog', standard);
    dialog.classList.toggle('sp-dialog-standard', standard);
    const close = el('button', { type: 'button', class: standard ? 'icon-button sp-close' : 'icon-button', text: standard ? '' : '×', 'aria-label': t('关闭') });
    close.onclick = () => { if (!busy) dialog.close(); };
    dialog.replaceChildren(
      el('div', { class: 'dialog-heading' }, [el('h2', { id: 'chat-transfer-title', text: t(title) }), close]),
      el('div', { class: 'dialog-body' }, content),
      el('div', { class: 'dialog-footer' }, buttons)
    );
    dialog.showModal();
    return close;
  }

  function selectExcerpt(chatId, initial, opener, finish) {
    const root = $('#messages'), conversation = $('#conversation');
    let picks = [...initial];
    const controls = new Map();
    const summary = el('span', { class: 'export-selection-summary', 'aria-live': 'polite' });
    const confirm = button('使用此片段', 'primary-button');
    const clear = button('清除');
    const cancel = button('取消');
    const bar = el('div', { class: 'export-selection-bar', role: 'group', 'aria-label': t('选择片段') }, [
      summary, el('div', { class: 'export-selection-actions' }, [clear, cancel, confirm])
    ]);
    conversation.before(bar);

    function strip(row, control) {
      row.classList.remove('export-row-selected');
      control.remove();
    }

    function update() {
      if (state.chat?.id !== chatId || conversation.hidden) { stop(); return; }
      const rows = [...root.children].filter(row => row.dataset.messageId);
      for (const [row, control] of controls) {
        if (row.parentNode !== root) { strip(row, control); controls.delete(row); }
      }
      const first = rows.findIndex(row => row.dataset.messageId === picks[0]);
      const last = picks.length === 2 ? rows.findIndex(row => row.dataset.messageId === picks[1]) : first;
      const valid = first >= 0 && last >= 0;
      const low = Math.min(first, last), high = Math.max(first, last);
      for (const [index, row] of rows.entries()) {
        const selected = valid && index >= low && index <= high;
        row.classList.toggle('export-row-selected', selected);
        let control = controls.get(row);
        if (!control) {
          control = button('选取此条');
          control.classList.add('export-row-select');
          control.onclick = () => {
            picks = picks.length === 1 ? [picks[0], row.dataset.messageId] : [row.dataset.messageId];
            update();
          };
          controls.set(row, control);
          row.append(control);
        }
        const label = valid && index === low ? (low === high ? '已选单条' : '起点')
          : valid && index === high ? '终点' : '选取此条';
        control.textContent = t(label);
        control.setAttribute('aria-pressed', String(valid && (index === low || index === high)));
      }
      summary.textContent = valid ? t('已选 {count} 条消息', { count: high - low + 1 }) : t('在对话中点选起点和终点，选一条也可导出。');
      confirm.disabled = !valid;
      clear.disabled = !picks.length;
    }

    const observer = new MutationObserver(update);
    const keyboard = event => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        cancel.click();
      }
    };
    function stop() {
      observer.disconnect();
      document.removeEventListener('keydown', keyboard, true);
      for (const [row, control] of controls) strip(row, control);
      bar.remove();
      stopSelecting = null;
    }
    stopSelecting = stop;
    clear.onclick = () => { picks = []; update(); };
    confirm.onclick = () => { stop(); finish(picks); };
    cancel.onclick = () => { stop(); finish(initial); };
    document.addEventListener('keydown', keyboard, true);
    observer.observe(root, { childList: true });
    observer.observe(conversation, { attributes: true, attributeFilter: ['hidden'] });
    update();
    cancel.focus({ preventScroll: true });
    returnFocus = opener;
  }

  async function exportRequest(chatId, action, payload, expected) {
    const response = await fetch('/api/chats/' + encodeURIComponent(chatId) + '/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      let message = response.statusText;
      try { message = (await response.json()).error || message; } catch {}
      throw new Error(message);
    }
    if (!expected.some(type => (response.headers.get('content-type') || '').includes(type))) {
      throw new Error(t(staleExport));
    }
    return response;
  }

  async function copyText(text) {
    globalThis.StarportMessageClipboard?.clear();
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); return; } catch {}
    }
    const previous = document.activeElement;
    const field = el('textarea', { readonly: true });
    field.value = text;
    field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none';
    dialog.append(field);
    field.select();
    try {
      if (!document.execCommand('copy')) throw new Error(t('复制失败'));
    } finally {
      field.remove();
      previous?.focus();
    }
  }

  function openExport(chat = state.chat) {
    if (!chat || dialog.open || busy) return;
    stopSelecting?.();
    const opener = document.activeElement;
    const draft = {
      mode: 'html', title: chat.title || '', intro: '', picks: [],
      theme: THEMES.some(([id]) => id === globalThis.StarportTheme?.theme) ? globalThis.StarportTheme.theme : 'sea'
    };
    showExport(chat, draft, opener);
  }

  function showExport(chat, draft, opener) {
    const tabs = Object.entries(FORMATS).map(([id, [name]]) => el('button', {
      type: 'button', role: 'tab', class: 'export-mode-tab', text: t(name), 'data-export-format': id
    }));
    const description = el('p', { class: 'muted' });
    const rangeStatus = el('span', { 'aria-live': 'polite' });
    const pick = button(draft.picks.length ? '重选片段' : '选择片段');
    const whole = button('整个对话');
    const title = el('input', { maxlength: 120, value: draft.title, id: 'export-file-title' });
    const intro = el('textarea', { maxlength: 600, rows: 2, id: 'export-intro' });
    intro.value = draft.intro;
    const suggest = button('让伙伴拟标题与导语');
    const copyIntro = button('复制导语');
    const theme = el('select', { id: 'export-theme' }, THEMES.map(([id, name]) => el('option', { value: id, text: t(name) })));
    theme.value = draft.theme;
    const label = (text, input) => el('label', { class: 'export-field', text: t(text) }, input);
    const themeField = label('界面主题', theme);
    const editable = el('div', { class: 'export-pane' }, [
      el('div', { class: 'export-options' }, [rangeStatus, pick, whole]),
      label('标题', title), label('导语', intro),
      el('div', { class: 'export-options' }, [suggest, copyIntro]),
      themeField
    ]);
    const error = el('p', { class: 'error-note', role: 'alert', hidden: true });
    const cancel = button('取消'), copyMd = button('复制 Markdown');
    const download = button('导出 HTML', 'primary-button');
    const bundleNotes = el('div', { class: 'export-pane', hidden: true }, [
      el('p', { class: 'muted', text: t('包含消息、时间、已保存的执行过程和上传附件。工作目录中的文件需另行搬迁；文件夹引用需在新电脑重新添加。') }),
      el('p', { class: 'muted', text: t('长期记忆使用单独的记忆同步；账号登录、任务队列和权限设置不随会话迁移。') })
    ]);
    shell('导出对话', [
      el('div', { class: 'export-mode-tabs', role: 'tablist', 'aria-label': t('导出格式') }, tabs),
      description, editable, bundleNotes, error
    ], [cancel, copyMd, download], opener);

    function sync() {
      const [,, action, id] = FORMATS[draft.mode];
      const bundle = draft.mode === 'starport';
      for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.exportFormat === draft.mode));
      description.textContent = t(FORMATS[draft.mode][1]);
      editable.hidden = bundle;
      bundleNotes.hidden = !bundle;
      const canPick = state.chat?.id === chat.id && !$('#conversation').hidden;
      pick.hidden = !canPick;
      pick.textContent = t(draft.picks.length ? '重选片段' : '选择片段');
      whole.hidden = !draft.picks.length;
      rangeStatus.textContent = t(draft.picks.length ? '已选片段' : '整个对话');
      themeField.hidden = draft.mode === 'markdown';
      copyMd.hidden = draft.mode !== 'markdown';
      download.id = id;
      download.textContent = t(action);
      copyIntro.disabled = !intro.value.trim();
    }

    function payload() {
      draft.title = title.value;
      draft.intro = intro.value;
      const [from, to] = draft.picks;
      return {
        format: draft.mode, surface: 'workbench', title: draft.title === chat.title ? undefined : draft.title,
        intro: draft.intro, from, to, theme: draft.theme, lang: i18n.language
      };
    }
    async function run(action, loading, work) {
      if (busy) return;
      busy = true;
      error.hidden = true;
      const controls = [...dialog.querySelectorAll('button,input,textarea,select')];
      controls.forEach(node => { node.disabled = true; });
      const oldText = action.textContent;
      action.textContent = t(loading);
      try { await work(); }
      catch (err) { error.textContent = notice(err.message || '复制失败'); error.hidden = false; }
      finally {
        busy = false;
        controls.forEach(node => { node.disabled = false; });
        action.textContent = oldText;
        sync();
      }
    }

    for (const tab of tabs) tab.onclick = () => { draft.mode = tab.dataset.exportFormat; error.hidden = true; sync(); };
    pick.onclick = () => {
      payload();
      dialog.close();
      selectExcerpt(chat.id, draft.picks, opener, picks => { draft.picks = picks; showExport(chat, draft, opener); });
    };
    whole.onclick = () => { draft.picks = []; error.hidden = true; sync(); };
    theme.onchange = () => { draft.theme = theme.value; };
    intro.oninput = () => { copyIntro.disabled = !intro.value.trim(); };
    cancel.onclick = () => dialog.close();
    copyIntro.onclick = () => run(copyIntro, '正在复制…', async () => {
      await copyText(intro.value.trim());
      toast('已复制导语');
    });
    suggest.onclick = () => run(suggest, '正在拟标题与导语…', async () => {
      const response = await exportRequest(chat.id, 'export-title', payload(), ['application/json']);
      const result = await response.json();
      title.value = result.title;
      intro.value = result.intro;
    });
    copyMd.onclick = () => run(copyMd, '正在复制…', async () => {
      globalThis.StarportMessageClipboard?.clear();
      const text = exportRequest(chat.id, 'export', payload(), ['text/markdown']).then(response => response.text());
      if (navigator.clipboard?.write && globalThis.ClipboardItem) {
        // WebKit waits for the data while retaining the click's clipboard permission.
        const blob = text.then(value => new Blob([value], { type: 'text/plain' }));
        void blob.catch(() => {});
        try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]); }
        catch { await copyText(await text); }
      } else await copyText(await text);
      toast('已复制 Markdown');
    });
    download.onclick = () => run(download, '正在导出…', async () => {
      const options = draft.mode === 'starport' ? { format: draft.mode, surface: 'workbench' } : payload();
      const response = await exportRequest(chat.id, 'export', { ...options, download: true }, ['application/json']);
      const { url, filename, exportVersion } = await response.json();
      if (!Number.isSafeInteger(exportVersion) || exportVersion < MIN_EXPORT_VERSION) {
        throw new Error(t(staleExport));
      }
      if (!/^\/api\/chat-export-download\/[\w-]{32}$/.test(url || '')) throw new Error(t('下载已过期，请重新导出'));
      const link = el('a', { href: url, download: filename });
      document.body.append(link);
      link.click();
      link.remove();
      dialog.close();
      toast('已开始下载');
    });
    sync();
  }
  function openImport() {
    let conversation = null, preview = null;
    const revision = ++generation;
    const choose = el('input', { id: 'conversation-file', type: 'file', accept: '.json,application/json' });
    const summary = el('section', { class: 'transfer-preview', 'aria-live': 'polite' });
    const group = el('select', { id: 'transfer-group' }, [
      el('option', { value: '', text: t('未归属项目') }),
      ...state.projects.map(row => el('option', { value: row.id, text: row.name })),
      el('option', { value: '__new__', text: t('新建项目…') })
    ]);
    group.value = state.chat?.project_id || state.draftGroup || '';
    const name = el('input', { id: 'transfer-group-name', maxlength: '120', placeholder: t('新项目名称'), 'aria-label': t('新项目名称') }); name.hidden = true;
    const workspace = el('input', { id: 'transfer-workspace', maxlength: '2000', placeholder: t('留空时使用项目默认文件夹') });
    const browse = el('button', { type: 'button', class: 'secondary-button', text: t('浏览…') });
    browse.onclick = () => openFolderPicker(workspace.value, path => { workspace.value = path; });
    const error = el('p', { class: 'error-note', role: 'alert' }); error.hidden = true;
    const submit = el('button', { type: 'button', id: 'import-conversation-file', class: 'primary-button', text: t('导入对话'), disabled: true });
    const cancel = el('button', { type: 'button', class: 'secondary-button', text: t('取消') });
    const close = shell('从星港文件导入', [
      el('p', { text: t('选择另一台电脑导出的 .starport.json 会话文件。') }),
      el('label', { for: 'conversation-file', text: t('会话文件') }), choose, summary,
      el('label', { for: 'transfer-group', text: t('导入到项目') }), group, name,
      el('label', { for: 'transfer-workspace', text: t('本机工作目录') }),
      el('div', { class: 'transfer-folder' }, [workspace, browse]),
      el('p', { class: 'muted', text: t('导入后使用本机登录与新会话。不会自动执行任务，也不会沿用原电脑的高权限设置。') }), error
    ], [cancel, submit], document.activeElement, true);
    cancel.onclick = () => { if (!busy) dialog.close(); };
    const update = () => {
      name.hidden = group.value !== '__new__';
      submit.disabled = busy || !conversation || group.value === '__new__' && !name.value.trim();
      submit.textContent = t(preview?.alreadyImportedChatId ? '打开已导入的对话' : '导入对话');
    };
    group.onchange = () => { if (preview) preview.alreadyImportedChatId = null; summary.querySelector('.transfer-duplicate')?.remove(); update(); if (!name.hidden) name.focus(); }; name.oninput = update;
    choose.onchange = async () => {
      const file = choose.files[0]; conversation = preview = null; summary.replaceChildren(); error.hidden = true; update();
      if (!file) return;
      busy = true; [choose, group, name, workspace, browse, close, cancel].forEach(node => node.disabled = true); update();
      try {
        if (file.size > 120 * 1024 * 1024) throw new Error(t('会话文件超过 120 MB'));
        let data; try { data = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); } catch { throw new Error(t('会话文件不是有效的 JSON')); }
        const projectId = group.value === '__new__' ? '' : group.value;
        const result = await api('/workbench/chat-transfer/preview?project_id=' + encodeURIComponent(projectId), 'POST', data);
        if (generation !== revision || !dialog.open) return;
        conversation = data; preview = result;
        summary.append(el('h3', { text: result.title }), el('p', { class: 'muted', text: t('{messages} 条消息 · {attachments} 个附件', result) }),
          el('p', { class: 'muted', text: t('原工作目录') + ' · ' + (result.workspace || '—') }));
        if (result.externalFolders) summary.append(el('p', { class: 'muted', text: t('{count} 个文件夹引用需在本机重新添加', { count: result.externalFolders }) }));
        if (result.interrupted) summary.append(el('p', { class: 'muted', text: t('文件包含未完成的输出，导入后保留为已中断。') }));
        if (result.alreadyImportedChatId) summary.append(el('p', { class: 'transfer-duplicate', text: t('这份会话已经导入，不会重复创建。') }));
        else {
          const matching = state.projects.find(row => row.name === result.groupName);
          if (matching) group.value = matching.id;
          else if (result.groupName) { group.value = '__new__'; name.value = result.groupName; }
        }
        for (const row of result.preview) summary.append(el('article', { class: 'history-preview-message' }, [
          el('b', { text: row.role === 'user' ? t('你') : row.provider || t('助手') }), el('div', { text: row.content })
        ]));
      } catch (e) { error.textContent = notice(e.message); error.hidden = false; }
      finally { busy = false; [choose, group, name, workspace, browse, close, cancel].forEach(node => node.disabled = false); update(); }
    };
    submit.onclick = async () => {
      if (busy || !conversation || submit.disabled) return; busy = true; error.hidden = true;
      [choose, group, name, workspace, browse, close, cancel, submit].forEach(node => node.disabled = true); submit.textContent = t('正在导入…');
      try {
        if(group.value==='__new__'){
          const p=await api('/workbench/projects','POST',{name:name.value.trim()});
          group.add(new Option(p.name,p.id));group.value=p.id;
        }
        const result=await api('/workbench/chat-transfer/import','POST',{conversation,project_id:group.value||null,...workspace.value.trim()?{workspace:workspace.value.trim()}:{}});
        await refresh(); await openChat(result.chatId); dialog.close();
        toast(result.status === 'skipped' ? '已打开此前导入的对话' : '会话已导入，可以继续聊天');
      } catch (e) { error.textContent = notice(e.message); error.hidden = false; }
      finally { busy = false; [choose, group, name, workspace, browse, close, cancel].forEach(node => node.disabled = false); update(); }
    };
  }
  return { openExport, openImport };
})();
