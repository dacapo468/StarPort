'use strict';

(() => {
  const slot = document.querySelector('.topbar [data-plugin-slot="chat-toolbar"]');
  const bar = slot.closest('.topbar');
  const music = slot.querySelector('#music-player-top-btn');
  const latex = slot.querySelector('#latex-toggle');
  let plugins = new Map(), order = [];
  // The editor handles saved conversations. The workbench also owns an entry
  // on an unsaved page, including when an older editor hides its toggle there.
  let openingEditor = false;
  function canOpenEditor() {
    return !coverOpen && !projectsViewOpen && !globalThis.StarportWorldDock?.coversMainView &&
      plugins.has('latex') && !!globalThis.StarportLatexDock;
  }
  function syncDraftEditor() {
    if (state.chat) return;
    const hidden = !canOpenEditor();
    if (latex.hidden !== hidden) latex.hidden = hidden;
  }
  new MutationObserver(syncDraftEditor).observe(latex, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('starport-latex-keys-ready', syncDraftEditor);
  document.addEventListener('starport-world-coverage', syncDraftEditor);
  latex.addEventListener('click', async event => {
    if (!openingEditor && (state.chat?.workspace || latex.getAttribute('aria-pressed') === 'true')) return;
    event.stopImmediatePropagation();
    if (openingEditor || !canOpenEditor()) return;
    openingEditor = true;
    const dock = globalThis.StarportLatexDock;
    try {
      if (!(state.chat ? state.chat.workspace : state.workspace)) {
        const revision = viewRevision;
        const chosen = await openChatFoldersManager({ choosePrimary: '为 LaTeX 编辑器选择工作文件夹' });
        if (!chosen || viewRevision !== revision || !canOpenEditor() || globalThis.StarportLatexDock !== dock) return;
      }
      // The editor needs a workspace and a chat id, but never needs a model turn.
      const chat = await StarportWorkflows.ensureChat({ requireModel: false });
      if (chat.id === state.chat?.id && chat.workspace && canOpenEditor() && globalThis.StarportLatexDock === dock) dock.toggle();
    } catch (error) {
      toast(error.message);
    } finally {
      openingEditor = false;
    }
  }, true);
  function syncOrder() {
    const positions = new Map(order.map((id, index) => [id, index]));
    const groups = [...slot.children].sort((a, b) =>
      (positions.get(a.dataset.pluginId) ?? Infinity) - (positions.get(b.dataset.pluginId) ?? Infinity));
    for (const [index, group] of groups.entries()) {
      if (slot.children[index] !== group) slot.insertBefore(group, slot.children[index]);
    }
  }
  new MutationObserver(syncOrder).observe(slot, { childList: true });
  StarportPluginSlots.onChange(manifest => {
    plugins = new Map(manifest.plugins.map(plugin => [plugin.id, plugin]));
    order = manifest.toolbarOrder || [];
    // Older backends still serve the current HTML while waiting for a restart.
    music.hidden = Array.isArray(manifest.toolbarOrder) && !plugins.has(music.dataset.pluginId);
    syncDraftEditor();
    syncOrder();
  });
  if (document.querySelector('meta[name="starport-mobile-channel"]')?.content === '1') return;

  const menuTitle = el('div', { class: 'chat-menu-hint', id: 'chat-toolbar-plugin-menu-title' });
  const disable = el('button', { type: 'button', role: 'menuitem' });
  const menu = el('div', { id: 'chat-toolbar-plugin-menu', class: 'chat-actions-menu sp-menu',
    role: 'menu', 'aria-labelledby': menuTitle.id, hidden: true }, [menuTitle, disable]);
  const marker = el('div', { class: 'chat-toolbar-drop-marker', 'aria-hidden': 'true', hidden: true });
  document.body.append(menu, marker);
  const more = () => document.querySelector('#desktop-topbar-more:not([hidden])');
  let trigger, selected, drag, suppressClick, saving = false;

  function groupOf(button) {
    const group = button?.closest('[data-plugin-id]');
    return group?.parentElement === slot ? group : null;
  }
  function closeMenu(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (restoreFocus) (trigger?.getClientRects().length ? trigger : more())?.focus();
    trigger = selected = null;
  }
  function openMenu(event, button, keyboard) {
    const plugin = plugins.get(groupOf(button?.source || button)?.dataset.pluginId);
    if (!plugin?.optional) return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
    trigger = button;
    selected = plugin;
    menuTitle.textContent = t(plugin.title);
    disable.textContent = t('停用');
    menu.hidden = false;
    const rect = button.getBoundingClientRect();
    const x = keyboard ? rect.left : event.clientX;
    const y = keyboard ? rect.bottom : event.clientY;
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
    disable.focus({ preventScroll: true });
  }
  disable.onclick = async () => {
    const plugin = selected;
    const previous = trigger;
    closeMenu(true);
    try {
      const result = await api('/plugins/' + encodeURIComponent(plugin.id), 'PATCH', { enabled: false });
      await StarportPluginSlots.receive(result.manifest);
      toast('已停用「{name}」，可在设置里重新开启', { name: t(plugin.title) });
      if (document.activeElement === document.body || document.activeElement === previous) {
        (more() || bar.querySelector('#notify-toggle'))?.focus();
      }
    } catch (error) { toast(error.message); }
  };
  const menuTrigger = event => event.target.closest('[data-plugin-slot="chat-toolbar"] button, #desktop-topbar-menu button');
  bar.addEventListener('contextmenu', event => openMenu(event, menuTrigger(event), !event.clientX && !event.clientY));
  document.addEventListener('scroll', () => closeMenu(), true);
  window.addEventListener('resize', () => { cancelDrag(); closeMenu(); });
  window.addEventListener('blur', () => { cancelDrag(); closeMenu(); });
  window.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      openMenu(event, menuTrigger(event), true);
    } else if (event.key === 'Escape' && (drag || !menu.hidden)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelDrag();
      closeMenu(true);
    } else if (event.key === 'Tab' && !menu.hidden) {
      closeMenu(true);
    }
  }, true);

  function visibleBounds(group) {
    const buttons = group.matches('button') ? [group] : [...group.querySelectorAll('button')];
    const bounds = buttons.filter(button => button.getClientRects().length).map(button => button.getBoundingClientRect());
    if (!bounds.length) return null;
    return {
      left: Math.min(...bounds.map(rect => rect.left)),
      right: Math.max(...bounds.map(rect => rect.right)),
      top: Math.min(...bounds.map(rect => rect.top)),
      bottom: Math.max(...bounds.map(rect => rect.bottom))
    };
  }
  function cancelDrag() {
    if (!drag) return;
    const { id, button, group } = drag;
    drag = null;
    group.removeAttribute('data-toolbar-dragging');
    marker.hidden = true;
    if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
  }
  function insideBar({ clientX: x, clientY: y }) {
    const rect = bar.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }
  window.addEventListener('pointerdown', event => {
    if (event.isPrimary) suppressClick = null;
    if (!menu.contains(event.target)) closeMenu();
  }, true);
  slot.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || saving) return;
    const button = event.target.closest('button');
    const group = groupOf(button);
    if (!group || button.disabled || !order.includes(group.dataset.pluginId)) return;
    drag = { id: event.pointerId, button, group, x: event.clientX, y: event.clientY };
  });
  slot.addEventListener('dragstart', event => { if (drag) event.preventDefault(); });
  window.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const { group, button, x, y } = drag;
    if (suppressClick === null && Math.hypot(event.clientX - x, event.clientY - y) < 6) return;
    suppressClick = drag.id;
    const source = visibleBounds(group);
    if (!insideBar(event) || !source) { cancelDrag(); return; }
    if (!group.hasAttribute('data-toolbar-dragging')) {
      button.setPointerCapture(event.pointerId);
      group.setAttribute('data-toolbar-dragging', '');
    }
    const peers = [...slot.children].filter(node => node !== group && order.includes(node.dataset.pluginId))
      .map(node => ({ id: node.dataset.pluginId, rect: visibleBounds(node) })).filter(peer => peer.rect);
    const next = peers.find(({ rect }) => event.clientX < (rect.left + rect.right) / 2);
    const target = next || peers.at(-1);
    if (!target) { marker.hidden = true; drag.move = null; return; }
    drag.move = { id: group.dataset.pluginId, anchor: target.id, side: next ? 'before' : 'after' };
    marker.style.left = (next ? target.rect.left - 2 : target.rect.right + 2) + 'px';
    marker.style.top = source.top + 'px';
    marker.style.height = (source.bottom - source.top) + 'px';
    marker.hidden = false;
  }, true);
  window.addEventListener('pointerup', async event => {
    if (drag?.id !== event.pointerId) return;
    const move = insideBar(event) && drag.move;
    cancelDrag();
    if (!move) return;
    const without = order.filter(id => id !== move.id);
    without.splice(without.indexOf(move.anchor) + Number(move.side === 'after'), 0, move.id);
    if (without.every((id, index) => id === order[index])) return;
    saving = true;
    try {
      const manifest = await api('/plugins/chat-toolbar/order', 'PATCH', move);
      await StarportPluginSlots.receive(manifest);
    } catch (error) { toast(error.message); }
    finally { saving = false; }
  }, true);
  window.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) cancelDrag(); }, true);
  window.addEventListener('lostpointercapture', event => {
    if (drag?.id === event.pointerId && drag.button === event.target) cancelDrag();
  }, true);
  window.addEventListener('click', event => {
    if (!event.detail || suppressClick === null || event.pointerId !== suppressClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
})();
