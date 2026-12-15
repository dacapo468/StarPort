'use strict';

// Deleting a project: its chats move to 未归属项目, are exported first, or are deleted with it.
// The server does the work; companions are kept. Part of StarportAgentsRoom (agents-room.js).
(() => {
  const tr = (source, values) => globalThis.StarportI18n.t(source, values);
  const Room = globalThis.StarportAgentsRoom;
  const { el, showDialog } = globalThis.StarportUI;

  async function executeProjectDeletion(group, mode, exportDir) {
    const result = await api('/workbench/projects/' + encodeURIComponent(group.id) + '/delete', 'POST', {
      mode,
      exportDir,
      theme: globalThis.StarportTheme?.theme || 'sea',
      lang: i18n.language
    });
    forgetCollapsedRoom(group.id);
    const exportedCount = result?.exportedCount || 0;
    const exportedPath = result?.exportedPath || '';
    if (mode === 'export' && exportedPath) api('/folders/open', 'POST', { path: exportedPath }).catch(() => {});

    if (state.draftGroup === group.id) {
      state.draftGroup = null;
    }
    if (state.chat && state.chat.project_id === group.id) {
      if (mode === 'move') {
        state.chat.project_id = null;
      } else {
        newChat();
      }
    }

    await refresh();
    Room.renderAll();

    if (mode === 'move') {
      toast(tr('已删除项目「{name}」，原项目内对话已全部移动到「未归属项目」', { name: group.name }));
    } else if (mode === 'export') {
      toast(tr('已导出 {count} 个对话至 {path}，并删除项目「{name}」', { count: exportedCount, path: exportedPath || exportDir, name: group.name }));
    } else {
      toast(tr('已删除项目「{name}」及其中的全部对话', { name: group.name }));
    }
  }

  function openDeleteProjectModal(group) {
    if (!group || !group.id) return;
    const userChats = (state.chats || []).filter(
      c => c.project_id === group.id && !c.options?.desk
    );
    const chatCount = userChats.length;
    let selectedMode = 'move';
    const defaultExportDir = state.chat?.workspace || state.workspace || '';

    const exportDirInput = el('input', { type: 'text', value: defaultExportDir, placeholder: tr('导出到哪个文件夹') });
    const browse = el('button', { type: 'button', class: 'secondary-button', text: tr('浏览…') });
    const folderRow = el('div', { class: 'room-delete-folder', hidden: true }, [
      el('div', { class: 'room-delete-folder-controls' }, [exportDirInput, browse]),
      el('span', {
        class: 'room-field-hint',
        text: tr('会在其中新建「{name}_导出_{date}」，每个对话导出 HTML、Markdown 与 JSON', { name: group.name, date: new Date().toISOString().slice(0, 10) })
      })
    ]);

    const optionsSpec = [
      { mode: 'move', title: '移到「未归属项目」', desc: tr('保留全部 {count} 个对话，只解散项目。', { count: chatCount }) },
      { mode: 'export', title: '导出后删除', desc: tr('先把 {count} 个对话导出到文件夹，再删除项目和对话。', { count: chatCount }) },
      { mode: 'delete', title: '全部删除', desc: tr('{count} 个对话会被永久删除，无法恢复。', { count: chatCount }) }
    ];
    const confirmBtn = el('button', { type: 'submit', class: 'primary-button' });
    const optionCards = optionsSpec.map(opt => {
      const radio = el('input', { type: 'radio', name: 'delete-room-mode', value: opt.mode });
      radio.onchange = () => syncModeUI(opt.mode);
      const card = el('label', { class: 'room-delete-option' + (opt.mode === 'delete' ? ' danger' : '') }, [
        radio,
        el('span', { class: 'room-delete-option-text' }, [
          el('strong', { text: tr(opt.title) }),
          el('span', { text: opt.desc })
        ])
      ]);
      return { mode: opt.mode, card, radio };
    });

    function syncModeUI(mode) {
      selectedMode = mode;
      folderRow.hidden = mode !== 'export';
      for (const item of optionCards) {
        item.card.classList.toggle('selected', item.mode === mode);
        item.radio.checked = item.mode === mode;
      }
      confirmBtn.className = mode === 'delete' ? 'danger-button' : 'primary-button';
      confirmBtn.textContent =
        mode === 'delete' ? tr('删除项目和 {count} 个对话', { count: chatCount }) : tr(mode === 'export' ? '导出并删除' : '删除项目');
    }
    syncModeUI('move');

    const cancel = el('button', { type: 'button', class: 'secondary-button', text: tr('取消') });

    const { dialog } = showDialog({
      size: 'sp-dialog sp-dialog-standard',
      eyebrow: group.name,
      title: tr('删除项目'),
      body: [
        el('p', { class: 'room-dialog-note', text: tr('项目里有 {count} 个对话，要怎么处理？伙伴本身不会被删除。', { count: chatCount }) }),
        el(
          'div',
          { class: 'room-delete-options' },
          optionCards.map(item => item.card)
        ),
        folderRow
      ],
      footer: [cancel, confirmBtn],
      onsubmit: async () => {
        const chosenDir = exportDirInput.value.trim();
        if (selectedMode === 'export' && !chosenDir) {
          toast(tr('先选一个导出文件夹'));
          exportDirInput.focus();
          return;
        }
        confirmBtn.disabled = true;
        confirmBtn.textContent = tr('正在处理…');
        try {
          await executeProjectDeletion(group, selectedMode, chosenDir);
          dialog.close();
        } catch (err) {
          confirmBtn.disabled = false;
          syncModeUI(selectedMode);
          toast(err.message || tr('删除项目失败'));
        }
      }
    });
    cancel.onclick = () => dialog.close();
    browse.onclick = () => {
      dialog.close();
      const folderDialog = document.getElementById('folder-dialog');
      const restoreModal = () => {
        folderDialog?.removeEventListener('close', restoreModal);
        if (!dialog.open) dialog.showModal();
      };
      folderDialog?.addEventListener('close', restoreModal);
      openFolderPicker(
        exportDirInput.value.trim() || defaultExportDir,
        pickedPath => {
          exportDirInput.value = pickedPath;
        },
        tr('选择「{name}」对话导出的目标文件夹', { name: group.name }),
        { projects: false }
      );
    };
  }

  Object.assign(Room, { openDeleteProjectModal });
})();
