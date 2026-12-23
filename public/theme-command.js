'use strict';
globalThis.StarportThemeCommand = (() => {
  const quoteHeader = /^> (?:引用|Quoting) \x60[^\r\n]+\x60 .+$/u;
  function describe(text) {
    if (typeof text !== 'string') return null;
    if (quoteHeader.test(text.split(/\r?\n/, 1)[0])) {
      const lines = text.split(/\r?\n/);
      let i = 0;
      while (quoteHeader.test(lines[i] || '')) {
        const fence = /^(\x60{3,})latex$/.exec(lines[i + 2])?.[1];
        if (!fence || lines[i + 1] !== '') return null;
        const end = lines.indexOf(fence, i + 3);
        if (end < 0 || lines[end + 1] !== '') return null;
        i = end + 2;
      }
      text = lines.slice(i).join('\n');
    }
    if (/^\/theme\s*$/u.test(text)) return '';
    return /^\/theme[ \t]+(\S[\s\S]*)$/u.exec(text)?.[1] ?? null;
  }
  function viewport() {
    const layout = {};
    for (const [key, selector] of [['rail', '#sidebar'], ['rightRail', '#features'], ['topbar', '.app-shell > .topbar'],
      ['chat', '#messages'], ['composer', '#composer']]) {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      if (rect) layout[key] = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    return { cssW: window.innerWidth, cssH: window.innerHeight, dpr: window.devicePixelRatio || 1, layout };
  }
  if (typeof document === 'undefined') return { describe };
  const input = document.querySelector('#prompt');
  if (!input) return { describe, viewport };
  const commands = [{ name: '/theme', label: '用描述或参考图创作主题' }];
  const list = document.createElement('div');
  list.id = 'theme-command-picker';
  list.className = 'composer-completion';
  list.setAttribute('role', 'listbox');
  let rows = [], active = 0, held = false, dismissed = null;

  function close() {
    list.remove();
    if (input.getAttribute('aria-controls') === list.id) {
      input.removeAttribute('aria-controls');
      input.removeAttribute('aria-activedescendant');
    }
  }

  function select(index) {
    active = index;
    [...list.children].forEach((node, i) => node.setAttribute('aria-selected', String(i === index)));
    input.setAttribute('aria-activedescendant', list.children[index].id);
  }

  function choose(command) {
    close();
    input.setRangeText(command.name + ' ', 0, input.value.length, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function render() {
    const text = input.value;
    if (document.activeElement !== input || globalThis.StarportComposer?.isComposing?.() ||
        !/^\/[a-z]*$/i.test(text) || input.selectionStart !== text.length ||
        input.selectionEnd !== text.length || dismissed === text) return close();
    rows = commands.filter(command => command.name.startsWith(text.toLowerCase()));
    if (!rows.length) return close();
    const t = globalThis.StarportI18n.t;
    list.setAttribute('aria-label', t('输入命令'));
    list.replaceChildren(...rows.map((command, i) => {
      const row = el('div', { id: list.id + '-' + i, role: 'option' }, [
        el('span', { class: 'sp-mono', text: command.name }),
        el('small', { text: t(command.label) })
      ]);
      row.onpointerdown = event => event.preventDefault();
      row.onclick = () => choose(command);
      return row;
    }));
    if (!list.isConnected) input.form.append(list);
    input.setAttribute('aria-controls', list.id);
    select(0);
  }

  input.addEventListener('input', event => {
    if (dismissed !== input.value) dismissed = null;
    if (event.isComposing) close(); else render();
  });
  input.addEventListener('click', () => { dismissed = null; render(); });
  input.addEventListener('select', render);
  input.addEventListener('compositionstart', close);
  input.addEventListener('compositionend', () => queueMicrotask(render));
  input.addEventListener('blur', () => { held = false; close(); });
  input.addEventListener('keyup', event => {
    if (event.key === 'Enter') held = false;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) render();
  });
  return {
    describe,
    viewport,
    refresh() { if (list.isConnected) render(); },
    keydown(event) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === 'Process' ||
          globalThis.StarportComposer?.isComposing?.()) return false;
      if (event.key === 'Enter' && held) {
        event.preventDefault();
        return true;
      }
      if (!list.isConnected || event.shiftKey ||
          !['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) return false;
      if (event.key === 'Enter' && input.value === '/theme' && globalThis.StarportComposer?.hasImages?.()) {
        held = true;
        close();
        return false;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') { dismissed = input.value; close(); }
      else if (event.key === 'Enter' || event.key === 'Tab') {
        held = event.key === 'Enter';
        choose(rows[active]);
      } else select((active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
      return true;
    }
  };
})();
