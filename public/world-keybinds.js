'use strict';
// Shared by the classic settings script and the world module.
globalThis.StarportWorldKeybinds = (() => {
  const KEYBIND_STORAGE_KEY = 'starport-world-keybinds';

  const DEFAULT_KEYBINDS = Object.freeze({
    forward: 'ArrowUp',
    back: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    jump: 'KeyC',
    interact: 'KeyF',
    secondary: 'KeyD',
    furniture: 'KeyW',
    cycleTarget: 'KeyQ',
    bond: 'KeyG',
    lightChat: 'KeyS',
    dash: 'ShiftLeft',
    useItem: 'KeyE',
    pocket: 'KeyR',
  });

  const KEYBIND_ACTIONS = Object.freeze([
    { id: 'forward', label: '前进' },
    { id: 'back', label: '后退' },
    { id: 'left', label: '左移' },
    { id: 'right', label: '右移' },
    { id: 'jump', label: '跳跃' },
    { id: 'interact', label: '温柔伸手' },
    { id: 'secondary', label: '调皮捣蛋' },
    { id: 'furniture', label: '家具交互' },
    { id: 'cycleTarget', label: '切换交互目标' },
    { id: 'bond', label: '羁绊手账' },
    { id: 'lightChat', label: '轻聊' },
    { id: 'dash', label: '冲刺' },
    { id: 'useItem', label: '使用道具' },
    { id: 'pocket', label: '随身口袋' },
  ]);

  const RESERVED_KEY_CODES = new Set(['Escape', 'Tab', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

  // Keep track of saved overrides independently of the resolved bindings.
  const overrides = new WeakMap([[DEFAULT_KEYBINDS, {}]]);
  function normalizeKeybinds(raw) {
    const src = raw && typeof raw === 'object' ? overrides.get(raw) ?? raw : {};
    const explicit = {};
    const out = {};
    const used = new Set();
    for (const { id } of KEYBIND_ACTIONS) {
      const cand = typeof src[id] === 'string' ? src[id].trim() : '';
      if (cand && /^[A-Za-z0-9_]{2,28}$/.test(cand) && !RESERVED_KEY_CODES.has(cand) && !used.has(cand)) {
        out[id] = explicit[id] = cand;
        used.add(cand);
      }
    }
    // An older explicit movement binding owns its key before either new action.
    const added = ['furniture', 'cycleTarget', 'secondary', 'lightChat', 'useItem', 'pocket'];
    const defaultOrder = [...KEYBIND_ACTIONS.map(row => row.id).filter(id => !added.includes(id)), ...added];
    for (const id of defaultOrder) {
      // Resolve legacy conflicts first, including who owned E. Migrate furniture
      // only after every existing action has its original physical key.
      if (id === 'useItem' && !explicit.furniture && !used.has('KeyW')) {
        used.delete(out.furniture);
        out.furniture = 'KeyW';
        used.add('KeyW');
      }
      if (out[id]) continue;
      const def = id === 'furniture' ? 'KeyE' : DEFAULT_KEYBINDS[id];
      if (!used.has(def)) {
        out[id] = def;
        used.add(def);
      } else {
        const defaults = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyC', 'KeyF', 'KeyD', 'KeyG', 'KeyS', 'ShiftLeft',
          'KeyZ', 'KeyH', 'KeyB', 'KeyN', 'KeyM', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'KeyJ', 'KeyK', 'KeyL'];
        // Keep the arrow keys available for movement when an older binding already owns left Shift.
        const candidates = id === 'dash'
          ? ['ShiftRight', ...defaults]
          : id === 'useItem' || id === 'pocket' ? ['KeyV','KeyT','KeyB','KeyN','KeyM','KeyU','KeyI','KeyO','KeyP','KeyJ','KeyK','KeyL', ...defaults]
          : id === 'lightChat' ? ['KeyX', 'KeyV', 'KeyT', 'KeyR', ...defaults]
          : id === 'secondary' ? ['KeyR', 'KeyV', 'KeyT', ...defaults]
          : id === 'furniture' ? ['KeyE', 'KeyR', 'KeyV', 'KeyT', ...defaults]
          : id === 'cycleTarget' ? ['KeyR', 'KeyT', 'KeyV', ...defaults]
            : id === 'jump' ? ['Space', 'KeyV', ...defaults] : defaults;
        const fallback = candidates.find(k => !used.has(k)) || def;
        out[id] = fallback;
        used.add(fallback);
      }
    }
    overrides.set(out, explicit);
    return out;
  }

  function bindKeyAction(current, action, newCode) {
    if (!Object.hasOwn(DEFAULT_KEYBINDS, action)) {
      return { ok: false, reason: '未知按键动作', keybinds: normalizeKeybinds(current) };
    }
    const code = typeof newCode === 'string' ? newCode.trim() : '';
    if (!code || !/^[A-Za-z0-9_]{2,28}$/.test(code)) {
      return { ok: false, reason: '不支持该按键', keybinds: normalizeKeybinds(current) };
    }
    if (RESERVED_KEY_CODES.has(code)) {
      return { ok: false, reason: 'ESC / Tab / Alt 为系统保留按键', keybinds: normalizeKeybinds(current) };
    }
    const base = normalizeKeybinds(current);
    const prevCode = base[action];
    const conflictEntry = Object.entries(base).find(([k, v]) => k !== action && v === code);
    const next = { ...base, [action]: code };
    let swappedWith = null;
    if (conflictEntry) {
      next[conflictEntry[0]] = prevCode;
      swappedWith = conflictEntry[0];
    }
    const explicit = { ...overrides.get(base), [action]: code };
    if (swappedWith) explicit[swappedWith] = prevCode;
    overrides.set(next, explicit);
    return { ok: true, keybinds: next, swappedWith };
  }

  function formatKeyCodeLabel(code) {
    const translate = (label, values) => globalThis.StarportI18n?.t(label, values) ?? label.replace('{key}', values?.key ?? '');
    const c = String(code || '').trim();
    if (!c) return '?';
    if (c === 'Space') return translate('空格');
    if (c.startsWith('Key') && c.length === 4) return c.slice(3).toUpperCase();
    if (c.startsWith('Digit') && c.length === 6) return c.slice(5);
    if (c.startsWith('Numpad')) return translate('小键盘 {key}', { key:c.slice(6) });
    const map = {
      ArrowUp: '↑',
      ArrowDown: '↓',
      ArrowLeft: '←',
      ArrowRight: '→',
      ShiftLeft: '左 Shift',
      ShiftRight: '右 Shift',
      ControlLeft: '左 Ctrl',
      ControlRight: '右 Ctrl',
      Enter: 'Enter',
      Backspace: 'Backspace',
      Delete: 'Del',
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      CapsLock: 'Caps',
    };
    return map[c] ? translate(map[c]) : c;
  }

  function parseSavedKeybinds(value) {
    try {
      const saved = JSON.parse(value);
      // Older flat maps never distinguished a preset from a user choosing those keys.
      if (saved && !saved.version && saved.furniture === 'KeyE' && !saved.useItem && !saved.pocket &&
          !Object.values(saved).includes('KeyW')) delete saved.furniture;
      return normalizeKeybinds(saved?.version === 4 ? saved.overrides : saved);
    } catch {
      return normalizeKeybinds();
    }
  }

  function serializeKeybinds(keybinds) {
    return JSON.stringify({ version: 4, overrides: overrides.get(normalizeKeybinds(keybinds)) });
  }

  const arrowActions = Object.freeze({ ArrowUp: 'forward', ArrowDown: 'back', ArrowLeft: 'left', ArrowRight: 'right' });
  function actionForCode(keybinds, code) {
    return KEYBIND_ACTIONS.find(({ id }) => keybinds[id] === code)?.id || arrowActions[code];
  }

  return { KEYBIND_STORAGE_KEY, DEFAULT_KEYBINDS, KEYBIND_ACTIONS, RESERVED_KEY_CODES,
    actionForCode, formatKeyCodeLabel, normalizeKeybinds, bindKeyAction, parseSavedKeybinds, serializeKeybinds };
})();
