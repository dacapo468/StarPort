import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const storage = new Map();
const keys = vm.runInNewContext(readFileSync(new URL('../public/latex-keybinds.js', import.meta.url), 'utf8') +
  '\nStarportLatexKeybinds;', { localStorage: { getItem: key => storage.get(key) } });
const { DEFAULT_TO_PDF, KEYBIND_STORAGE_KEY, readKeybind, parseSavedKeybinds, serializeKeybinds,
  captureShortcut, formatLatexShortcut, toCodeMirrorKey, matchesLatexShortcut, shortcutConflict } = keys;
const record = (code, modifiers = {}) => captureShortcut({ code, ...modifiers });

test('defaults to Ctrl+D and safely handles invalid or old preferences', () => {
  assert.equal(readKeybind(), DEFAULT_TO_PDF);
  assert.equal(formatLatexShortcut(DEFAULT_TO_PDF), 'Ctrl+D');
  for (const raw of [null, '{', 'null', '{}', '{"version":2}', serializeKeybinds(),
    serializeKeybinds({ ...DEFAULT_TO_PDF, code: 'F11' }),
    serializeKeybinds({ ...DEFAULT_TO_PDF, code: 'Unsupported' }),
    serializeKeybinds({ ...DEFAULT_TO_PDF, ctrl: 1 })]) {
    assert.equal(parseSavedKeybinds(raw), DEFAULT_TO_PDF, raw);
  }
  const next = record('KeyJ', { altKey: true }).binding;
  storage.set(KEYBIND_STORAGE_KEY, serializeKeybinds(next));
  assert.deepEqual(readKeybind(), next);
});

test('recording waits for a main key, rejects plain typing and accepts unreserved function keys', () => {
  for (const code of ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight',
    'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'CapsLock']) assert.equal(record(code).status, 'waiting', code);
  assert.equal(record('KeyD', { repeat: true }).status, 'waiting');
  assert.equal(record('KeyD', { isComposing: true }).status, 'waiting');
  assert.equal(record('Escape').status, 'cancelled');
  assert.equal(record('KeyJ').status, 'invalid');
  assert.equal(record('KeyJ', { shiftKey: true }).status, 'invalid');
  for (const n of [1, 2, 3, 4, 6, 7, 8, 9, 10]) assert.equal(record('F' + n).status, 'saved');
});

test('rejects browser, system and existing TeX shortcuts', () => {
  for (const code of ['KeyW', 'KeyT', 'KeyN', 'KeyQ', 'KeyR', 'Tab', 'KeyS', 'KeyL']) {
    for (const modifier of ['ctrlKey', 'metaKey']) assert.equal(record(code, { [modifier]: true }).status, 'invalid', code);
  }
  for (const code of ['KeyW', 'KeyT', 'KeyN', 'KeyR', 'Tab']) {
    assert.equal(record(code, { ctrlKey: true, shiftKey: true }).status, 'invalid', code);
  }
  for (const code of ['F5', 'F11', 'F12']) assert.equal(record(code).status, 'invalid', code);
  assert.equal(record('Escape', { ctrlKey: true }).status, 'invalid');
  assert.equal(record('F4', { altKey: true }).status, 'invalid');
  assert.equal(record('ArrowLeft', { altKey: true }).status, 'invalid');
  assert.equal(record('ArrowLeft', { ctrlKey: true, altKey: true }).status, 'saved');
});

test('editor conflicts are allowed and reported without blocking recording', () => {
  for (const code of ['KeyD', 'KeyF', 'KeyH', 'KeyG', 'KeyZ', 'KeyY', 'KeyA', 'KeyC', 'KeyV', 'KeyX']) {
    const result = record(code, { ctrlKey: true });
    assert.equal(result.status, 'saved', code);
    assert.ok(shortcutConflict(result.binding), code);
  }
  for (const code of ['KeyL', 'KeyZ']) assert.ok(shortcutConflict(record(code, { ctrlKey: true, shiftKey: true }).binding));
  assert.match(shortcutConflict(DEFAULT_TO_PDF), /逐个选词.*\{shortcut\}.*全选匹配项/);
  assert.equal(shortcutConflict(record('KeyJ', { altKey: true }).binding), '');
});

test('formats labels and CodeMirror modifier, arrow, function and punctuation names', () => {
  for (const [code, modifiers, label, cmKey] of [
    ['KeyD', { ctrlKey: true }, 'Ctrl+D', 'Ctrl-d'],
    ['ArrowRight', { ctrlKey: true, altKey: true }, 'Ctrl+Alt+→', 'Ctrl-Alt-ArrowRight'],
    ['KeyD', { metaKey: true }, 'Cmd+D', 'Cmd-d'],
    ['F8', {}, 'F8', 'F8'],
    ['Minus', { metaKey: true, shiftKey: true }, 'Shift+Cmd+-', 'Shift-Cmd--'],
    ['Space', { altKey: true }, 'Alt+Space', 'Alt-Space']
  ]) {
    const { binding } = record(code, modifiers);
    assert.equal(formatLatexShortcut(binding), label);
    assert.equal(toCodeMirrorKey(binding), cmKey);
  }
});

test('matches physical code first and otherwise normalized key with exact modifiers', () => {
  assert.ok(matchesLatexShortcut({ code: 'KeyD', key: 'Process', ctrlKey: true }, DEFAULT_TO_PDF));
  assert.ok(matchesLatexShortcut({ code: '', key: 'D', ctrlKey: true }, DEFAULT_TO_PDF));
  assert.equal(matchesLatexShortcut({ code: 'KeyJ', key: 'd', ctrlKey: true }, DEFAULT_TO_PDF), false);
  assert.equal(matchesLatexShortcut({ code: 'Unidentified', key: 'd', ctrlKey: true }, DEFAULT_TO_PDF), false);
  for (const modifiers of [{ ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true },
    { ctrlKey: true, metaKey: true }, { altKey: true }, {}]) {
    assert.equal(matchesLatexShortcut({ code: 'KeyD', ...modifiers }, DEFAULT_TO_PDF), false);
  }
  const punctuation = record('Slash', { ctrlKey: true, shiftKey: true }).binding;
  assert.ok(matchesLatexShortcut({ key: '?', ctrlKey: true, shiftKey: true }, punctuation));
});
