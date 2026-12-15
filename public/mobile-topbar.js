'use strict';

(() => {
  const more = $('#mobile-topbar-more');
  const menu = $('#mobile-topbar-menu');
  const computer = $('#mobile-computers');
  const actions = $('.topbar .top-actions');
  const breadcrumb = $('.topbar .breadcrumb');
  const drawers = [$('#sidebar'), $('#features')];
  const mobile = matchMedia('(max-width: 650px)');

  function closeMenu(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !more.hidden) more.focus();
  }

  const entries = [
    ['music-player-top-btn', '音乐播放器'],
    ['notify-toggle', '勿扰模式'],
    ['export-chat', '导出对话'],
    ['latex-toggle', 'LaTeX 编辑器']
  ].map(([id, label]) => {
    const source = document.getElementById(id);
    const icons = [...source.querySelectorAll('svg')].map(svg => svg.cloneNode(true));
    const status = el('small', { hidden: true });
    const item = el('button', {
      type: 'button',
      role: id === 'notify-toggle' ? 'menuitemcheckbox' : 'menuitem',
      tabindex: '-1'
    }, [...icons, el('span', { 'data-i18n': label, text: t(label) }), status]);
    item.onclick = () => {
      closeMenu(true);
      source.click();
    };
    menu.append(item);
    return { id, source, item, status, icons };
  });

  function syncMenu() {
    let active = false;
    for (const { id, source, item, status, icons } of entries) {
      item.hidden = source.hidden;
      item.disabled = source.disabled;
      if (id === 'music-player-top-btn') {
        const playing = source.classList.contains('is-playing');
        status.hidden = !playing;
        status.dataset.i18n = '播放中';
        active ||= playing && !source.hidden;
      } else if (id === 'notify-toggle') {
        const quiet = source.getAttribute('aria-pressed') === 'true';
        item.setAttribute('aria-checked', String(quiet));
        icons[0].toggleAttribute('hidden', quiet);
        icons[1].toggleAttribute('hidden', !quiet);
        status.hidden = false;
        status.dataset.i18n = quiet ? '勿扰已开启' : '勿扰已关闭';
        active ||= quiet && !source.hidden;
      }
      if (status.dataset.i18n) status.textContent = t(status.dataset.i18n);
    }
    more.classList.toggle('has-active-action', active);
    more.hidden = !mobile.matches || entries.every(({ item }) => item.hidden);
    if (more.hidden || drawers.some(drawer => drawer.classList.contains('open'))) closeMenu();
  }

  function syncLayout() {
    if (mobile.matches) breadcrumb.append(computer);
    else actions.prepend(computer);
    syncMenu();
  }

  const menuItems = () => entries.map(({ item }) => item).filter(item => !item.hidden && !item.disabled);
  function openMenu(last = false) {
    syncMenu();
    if (more.hidden || drawers.some(drawer => drawer.classList.contains('open'))) return;
    menu.hidden = false;
    more.setAttribute('aria-expanded', 'true');
    menuItems().at(last ? -1 : 0)?.focus();
  }

  more.onclick = () => menu.hidden ? openMenu() : closeMenu(true);
  more.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    openMenu(event.key === 'ArrowUp');
  };
  menu.onkeydown = event => {
    const items = menuItems();
    const index = items.indexOf(document.activeElement);
    const key = event.key;
    if (key === 'Tab') {
      closeMenu(true);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 :
      (index + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  document.addEventListener('click', event => {
    if (!menu.contains(event.target) && !more.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (!menu.hidden && event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    }
  }, true);
  mobile.addEventListener('change', syncLayout);
  const observer = new MutationObserver(syncMenu);
  for (const { source } of entries) {
    observer.observe(source, { attributes: true, attributeFilter: ['hidden', 'class', 'disabled', 'aria-pressed'] });
  }
  for (const drawer of drawers) observer.observe(drawer, { attributes: true, attributeFilter: ['class'] });
  syncLayout();
})();
