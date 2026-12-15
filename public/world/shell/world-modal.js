export function isWorldEnglish() {
  const i18n = globalThis.StarportI18n;
  let saved = null;
  try { saved = globalThis.localStorage?.getItem?.('starport-language') ?? null; } catch {}
  if (saved === 'zh') return false;
  if (saved === 'en') return true;
  return i18n?.language === 'en';
}

export function modalText(text, values = {}) {
  const i18n = globalThis.StarportI18n;
  const english = isWorldEnglish();
  if (english && i18n) {
    if (i18n.language === 'en') return i18n.t(text, values);
    return String(i18n.english?.[text] ?? text ?? '')
      .replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key]) : match);
  }
  return String(text ?? '').replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key]) : match);
}

export function localizeModal(dialog) {
  for (const item of dialog.querySelectorAll('[data-modal-text]')) item.textContent = modalText(item.dataset.modalText);
  for (const item of dialog.querySelectorAll('[data-modal-label]')) item.setAttribute('aria-label', modalText(item.dataset.modalLabel));
}

export function setupWorldModal(dialog, { changed, fallbackFocus, beforeEscape, closed }) {
  let opener, backdropPointer;
  const outside = event => {
    if (event.target !== dialog) return false;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  const close = dialog.querySelector('[data-close]');
  close.classList.add('sp-btn', 'sp-btn-ghost', 'sp-btn-icon');
  close.onclick = () => dialog.close();
  dialog.addEventListener('pointerdown', event => {
    backdropPointer = event.isPrimary && event.button === 0 && outside(event) ? event.pointerId : undefined;
  });
  dialog.addEventListener('pointercancel', () => { backdropPointer = undefined; });
  dialog.addEventListener('click', event => {
    const beganOutside = backdropPointer !== undefined && backdropPointer === event.pointerId;
    backdropPointer = undefined;
    if (beganOutside && outside(event)) dialog.close();
  });
  function dismiss() {
    if (!beforeEscape?.()) dialog.close();
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) dismiss();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    backdropPointer = undefined;
    closed?.();
    if (!document.querySelector('dialog[open]') && document.activeElement === document.body) {
      opener?.focus({ preventScroll: true });
      if (document.activeElement === document.body) fallbackFocus();
    }
    changed();
  });
  return (trigger, focus) => {
    opener = trigger;
    dialog.showModal();
    focus?.focus({ preventScroll: true });
    changed();
  };
}

export function modalElement(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function partnerPortrait({ name, portrait }) {
  const frame = modalElement('span', Array.from(name.trim())[0]?.toLocaleUpperCase() || '·', 'modal-portrait');
  if (!portrait || portrait.startsWith('/world/companion-avatars/') || portrait.startsWith('/api/world/companion-avatar?')) {
    frame.classList.add('is-avatar');
  }
  frame.setAttribute('aria-hidden', 'true');
  if (portrait) {
    const image = modalElement('img');
    image.alt = '';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = portrait;
    frame.append(image);
  }
  return frame;
}
