'use strict';
globalThis.StarportLatexKeybinds = (() => {
  const KEYBIND_STORAGE_KEY = 'starport-latex-keybinds';
  const DEFAULT_TO_PDF = Object.freeze({ ctrl: true, alt: false, shift: false, meta: false, code: 'KeyD' });
  const modifiers = ['ctrl', 'alt', 'shift', 'meta'];
  const modifierCodes = /^(?:(?:Control|Alt|Shift|Meta|OS)(?:Left|Right)|CapsLock)$/;
  const functionKeys = /^F(?:[1-9]|1[0-2])$/;
  const keyNames = {
    ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    Insert: 'Insert', Delete: 'Delete', Backspace: 'Backspace', Enter: 'Enter', Space: ' ',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Backquote: '`', Comma: ',', Period: '.', Slash: '/'
  };
  const labels = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space' };
  const shiftedSymbols = {
    '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4', '%': 'Digit5', '^': 'Digit6',
    '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0', '_': 'Minus', '+': 'Equal',
    '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon', '"': 'Quote',
    '~': 'Backquote', '<': 'Comma', '>': 'Period', '?': 'Slash'
  };

  function keyName(code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (functionKeys.test(code)) return code;
    return Object.hasOwn(keyNames, code) ? keyNames[code] : '';
  }

  function codeFromKey(key, shift) {
    if (typeof key !== 'string') return '';
    if (/^[a-z]$/i.test(key)) return 'Key' + key.toUpperCase();
    if (/^[0-9]$/.test(key)) return 'Digit' + key;
    if (functionKeys.test(key) || key === 'Escape' || key === 'Tab') return key;
    if (shift && Object.hasOwn(shiftedSymbols, key)) return shiftedSymbols[key];
    return Object.keys(keyNames).find(code => keyNames[code] === key) ?? '';
  }

  function validationError({ ctrl, alt, shift, meta, code }) {
    if (['Tab', 'Escape', 'F5', 'F11', 'F12'].includes(code) || (alt && code === 'F4') ||
        (!alt && (ctrl || meta) && /^Key[WTNQR]$/.test(code))) return '此按键由浏览器或系统保留。';
    if (!keyName(code)) return '无法使用这个按键。';
    if (!ctrl && !alt && !meta && !functionKeys.test(code)) return '请加上 Ctrl、Alt 或 Cmd，或使用功能键。';
    if ((!shift && !alt && (ctrl || meta) && /^Key[SL]$/.test(code)) ||
        (alt && !ctrl && !shift && !meta && code === 'ArrowLeft')) return '此组合键已用于 TeX 编辑器的其他功能。';
    return '';
  }

  function parseSavedKeybinds(raw) {
    try {
      const saved = JSON.parse(raw);
      const binding = saved?.version === 1 ? saved.overrides?.toPdf : null;
      if (typeof binding?.code === 'string' && modifiers.every(name => typeof binding[name] === 'boolean') && !validationError(binding)) {
        const { ctrl, alt, shift, meta, code } = binding;
        return { ctrl, alt, shift, meta, code };
      }
    } catch {}
    return DEFAULT_TO_PDF;
  }

  function serializeKeybinds(binding) {
    return JSON.stringify({ version: 1, overrides: binding ? { toPdf: binding } : {} });
  }

  function readKeybind() {
    try { return parseSavedKeybinds(localStorage.getItem(KEYBIND_STORAGE_KEY)); } catch { return DEFAULT_TO_PDF; }
  }

  function captureShortcut(event) {
    const { repeat, isComposing, key } = event;
    const binding = Object.fromEntries(modifiers.map(name => [name, !!event[name + 'Key']]));
    const code = event.code || codeFromKey(key, binding.shift);
    if (repeat || isComposing || modifierCodes.test(code) || /^(Control|Alt|AltGraph|Shift|Meta|OS|CapsLock)$/.test(key)) {
      return { status: 'waiting' };
    }
    if (code === 'Escape' && !modifiers.some(name => binding[name])) return { status: 'cancelled' };
    binding.code = code;
    const error = validationError(binding);
    return error ? { status: 'invalid', error } : { status: 'saved', binding };
  }

  function formatLatexShortcut(binding) {
    const { ctrl, alt, shift, meta, code } = binding;
    const label = code.startsWith('Key') ? code.slice(3) : labels[code] || keyName(code);
    return [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', meta && 'Cmd', label]
      .filter(Boolean).join('+');
  }

  function toCodeMirrorKey(binding) {
    const { ctrl, alt, shift, meta, code } = binding;
    return [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', meta && 'Cmd', code === 'Space' ? 'Space' : keyName(code)]
      .filter(Boolean).join('-');
  }

  function matchesLatexShortcut(event, binding) {
    return modifiers.every(name => !!event[name + 'Key'] === binding[name]) &&
      (event.code || codeFromKey(event.key, binding.shift)) === binding.code;
  }

  function shortcutConflict({ ctrl, alt, shift, meta, code }) {
    if (ctrl === meta) return '';
    if (alt) return !shift && code === 'KeyG' ? '会覆盖这个组合键原有的编辑功能。' : '';
    if (!shift && code === 'KeyD') return '会覆盖多光标逐个选词，仍可用 {shortcut} 全选匹配项。';
    if (shift ? /^Key[LZ]$/.test(code) : /^Key[FHGZYACVX]$/.test(code)) return '会覆盖这个组合键原有的编辑功能。';
    return '';
  }

  return { KEYBIND_STORAGE_KEY, DEFAULT_TO_PDF, parseSavedKeybinds, serializeKeybinds, readKeybind,
    captureShortcut, formatLatexShortcut, toCodeMirrorKey, matchesLatexShortcut, shortcutConflict };
})();
