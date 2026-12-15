// Desktop toolbar commands retain their original plugin-owned nodes and handlers.
(() => {
  const bar = document.querySelector('.topbar');
  const actions = bar.querySelector('.top-actions');
  const crumb = bar.querySelector('.breadcrumb');
  const desktop = matchMedia('(width > 650px)');
  const planet = document.getElementById('theme-cover-button');
  const left = bar.querySelector('.topbar-left');
  const center = bar.querySelector('.topbar-center');
  function placeNavigation() {
    if (desktop.matches) {
      document.querySelector('.app-shell').prepend(bar);
      left.append(planet);
    } else {
      document.getElementById('main').prepend(bar);
      document.getElementById('mobile-planet-row').append(planet);
    }
  }
  placeNavigation();
  document.getElementById('chat-back').onclick = () => chatNavigation.move(-1);
  document.getElementById('chat-forward').onclick = () => chatNavigation.move(1);
  desktop.addEventListener('change', placeNavigation);
  const more = document.createElement('button');
  more.id = 'desktop-topbar-more';
  more.type = 'button';
  more.className = 'icon-button';
  more.hidden = true;
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-controls', 'desktop-topbar-menu');
  const mobileMore = document.getElementById('mobile-topbar-more');
  more.append(mobileMore.querySelector('svg').cloneNode(true));
  mobileMore.before(more);
  const menu = document.createElement('div');
  menu.id = 'desktop-topbar-menu';
  menu.className = 'sp-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-labelledby', more.id);
  center.append(menu);

  const fixed = new Set(['features-toggle', 'world-return-room', 'runtime-update-pill',
    'mobile-computers', more.id, 'mobile-topbar-more']);
  let overflow = [];
  let frame;
  function close(restore) {
    menu.hidden = true;
    menu.replaceChildren();
    more.setAttribute('aria-expanded', 'false');
    if (restore && !more.hidden) more.focus();
  }
  function syncMenu() {
    const focused = menu.contains(document.activeElement) && document.activeElement.source;
    menu.replaceChildren(...overflow.map(source => {
      const item = document.createElement('button');
      item.source = source;
      item.type = 'button';
      item.tabIndex = -1;
      item.disabled = source.disabled;
      item.title = source.title;
      const pressed = source.getAttribute('aria-pressed');
      item.setAttribute('role', pressed === null ? 'menuitem' : 'menuitemcheckbox');
      if (pressed !== null) item.setAttribute('aria-checked', pressed);
      const label = (source.getAttribute('aria-label') || source.title || source.textContent.trim()).replace(/(?:…|\.\.\.)+$/, '');
      const playing = source.classList.contains('is-playing');
      const text = playing ? label + ' · ' + t('播放中') : label;
      item.setAttribute('aria-label', text);
      for (const icon of source.querySelectorAll('svg, img')) {
        if (getComputedStyle(icon).display === 'none') continue;
        const copy = icon.cloneNode(true);
        copy.removeAttribute('id');
        copy.setAttribute('aria-hidden', 'true');
        item.append(copy);
      }
      item.append(document.createTextNode(text));
      item.onclick = () => { close(true); source.click(); };
      return item;
    }));
    if (focused) (buttons().find(item => item.source === focused) || buttons()[0] || more).focus();
  }
  function sync() {
    frame = 0;
    // Measure intrinsic controls once in their normal flex context, including optional controls.
    const observerOptions = { subtree: true, attributes: true, childList: true, characterData: true };
    const previousFocus = document.activeElement;
    changes.disconnect();
    actions.querySelectorAll('[data-toolbar-folded]').forEach(node => node.removeAttribute('data-toolbar-folded'));
    more.hidden = true;
    overflow = [];
    if (desktop.matches) {
      const sources = [...actions.querySelectorAll(':scope > button, [data-plugin-slot="chat-toolbar"] button')]
        .filter(node => !fixed.has(node.id) && node.getClientRects().length);
      const groups = new Map();
      for (const node of sources) {
        const group = node.closest('[data-plugin-slot="chat-toolbar"] [data-plugin-id]') || node;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(node);
      }
      const entries = [...groups].sort(([a], [b]) =>
        Number(!!a.closest('.plugin-slot')) - Number(!!b.closest('.plugin-slot')));
      // Fold lowest priority first. margin-inline-end on the crumb reserves the reading gap.
      const needsRoom = () => [...crumb.children].some(node => {
        const style = getComputedStyle(node);
        const limit = parseFloat(style.maxWidth);
        const wanted = Number.isFinite(limit) ? Math.min(limit, node.scrollWidth) : node.scrollWidth;
        return style.display !== 'none' && wanted > node.clientWidth + 1;
      });
      while (entries.length && needsRoom()) {
        for (const node of entries.pop()[1]) node.setAttribute('data-toolbar-folded', '');
        more.hidden = false;
      }
      overflow = sources.filter(node => node.hasAttribute('data-toolbar-folded'));
      more.title = t('更多对话操作');
      more.setAttribute('aria-label', more.title);
    }
    if (!overflow.length) close(false);
    else if (!menu.hidden) syncMenu();
    if (previousFocus === more && document.activeElement !== more && menu.hidden) {
      (more.hidden ? document.getElementById('features-toggle') : more).focus();
    }
    changes.observe(actions, observerOptions);
    changes.observe(crumb, observerOptions);
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-theme'] });
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(sync); }
  const changes = new MutationObserver(schedule);
  const resize = new ResizeObserver(schedule);
  resize.observe(center);
  resize.observe(actions);
  desktop.addEventListener('change', schedule);
  document.fonts?.ready.then(schedule);
  const buttons = () => [...menu.querySelectorAll('button:not(:disabled)')];
  function open(last = false) {
    sync();
    if (more.hidden) return;
    syncMenu();
    menu.hidden = false;
    more.setAttribute('aria-expanded', 'true');
    (buttons().at(last ? -1 : 0) || more).focus();
  }
  more.onclick = () => menu.hidden ? open() : close(true);
  more.onkeydown = event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    open(event.key === 'ArrowUp');
  };
  menu.onkeydown = event => {
    if (event.key === 'Tab') { close(true); return; }
    const items = buttons();
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  };
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }, true);
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !menu.contains(event.target) && !more.contains(event.target)) close(false);
  });
  sync();
})();
