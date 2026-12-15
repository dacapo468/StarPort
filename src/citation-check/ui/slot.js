export function mount(container, host) {
  const button = document.createElement('button');
  button.type = 'button';
  const updateLabel = () => {
    const label = host.t('引用核查');
    button.title = label;
    button.setAttribute('aria-label', label);
    if (host.slot === 'latex-toolbar') button.textContent = label;
  };
  if (host.slot === 'latex-toolbar') {
    button.className = 'action subtle';
  } else {
    button.className = 'icon-button';
    const build = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
    const icon = build('svg'), path = build('path');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('width', '18');
    icon.setAttribute('height', '18');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('aria-hidden', 'true');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('d', 'M5 3h9l4 4v5m-4-9v5h4M5 3v18h6m-3-9h6m-6 4h2m3 1 2 2 4-5');
    icon.append(path);
    button.append(icon);
  }
  updateLabel();
  const open = () => {
    const { chatId } = host.getContext();
    const path = '/plugins/citation-check/' + (chatId ? '?chat=' + encodeURIComponent(chatId) : '');
    host.openWindow(path, 'noopener');
  };
  window.addEventListener('starport-language-changed', updateLabel);
  button.addEventListener('click', open);
  container.append(button);
  return () => {
    window.removeEventListener('starport-language-changed', updateLabel);
    button.removeEventListener('click', open);
    button.remove();
  };
}
