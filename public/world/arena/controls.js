import { DEFAULT_KEYBINDS, formatKeyCodeLabel, RESERVED_KEY_CODES } from '../keybinds.js';

const choices = {
  up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  jump: [DEFAULT_KEYBINDS.jump], dash: ['ShiftLeft'], attack: ['KeyJ', 'KeyZ'],
  skill: ['KeyU', 'KeyX'], ultimate: ['KeyI', 'KeyC'], dodge: ['KeyK', 'ShiftRight'],
};
const roomActions = { up: 'forward', down: 'back', left: 'left', right: 'right', jump: 'jump', dash: 'dash' };

export function arenaControls(keybinds = {}) {
  const reserved = new Set([...RESERVED_KEY_CODES, 'Escape', 'Tab', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);
  const map = new Map();
  const labels = {};
  const free = code => code && !reserved.has(code) && !map.has(code);
  const add = (action, code) => {
    map.set(code, action);
    (labels[action] ??= []).push(formatKeyCodeLabel(code));
  };
  for (const [action, roomAction] of Object.entries(roomActions)) {
    const code = keybinds[roomAction];
    if (free(code)) add(action, code);
  }
  const fallback = ['KeyH', 'KeyN', 'KeyB', 'KeyM', 'KeyV', 'KeyY', 'KeyT', 'KeyL', 'KeyO', 'KeyP'];
  for (const [action, codes] of Object.entries(choices)) {
    if (action === 'jump' && labels.jump) continue;
    for (const code of codes) if (free(code)) add(action, code);
    if (!labels[action]) add(action, fallback.find(free));
  }
  return { map, labels };
}
