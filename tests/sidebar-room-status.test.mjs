import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const layout = read('app-layout.js');
const source = layout.slice(layout.indexOf('const ROOM_STATUS_ORDER'), layout.indexOf('function renderGroups'));

function load(t = (text, values = {}) => text.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m))) {
  const sandbox = { t };
  runInNewContext(source + ';globalThis.api={roomStatus,roomStatusText};', sandbox);
  return sandbox.api;
}

const chat = (id, extra = {}) => ({ id, title: id, unread: false, ...extra });

test('a room shows one sign: question, then approval, then a finished answer, then a running task', () => {
  const { roomStatus } = load();
  const chats = [chat('q'), chat('p'), chat('u', { unread: true }), chat('r')];
  const all = { active: ['q', 'p', 'r'], asking: ['q'], awaitingApproval: ['p'] };
  assert.equal(roomStatus(chats, all).status, 'asking');
  assert.equal(roomStatus(chats, { ...all, asking: [] }).status, 'awaiting-approval');
  assert.equal(roomStatus(chats, { active: ['r'] }).status, 'unread', 'a finished answer outranks a running task');
  assert.equal(roomStatus([chat('r')], { active: ['r'] }).status, 'running');
  assert.equal(roomStatus([chat('r')], { working: new Set(['r']) }).status, 'running', 'companions at work count');
  assert.equal(roomStatus([chat('idle')], {}).status, '');
  assert.equal(roomStatus([], {}).status, '');
});

test('the tooltip counts every kind in the same order, and a waiting model is not counted as working', () => {
  const { roomStatus, roomStatusText } = load();
  const chats = [chat('a'), chat('b'), chat('c', { unread: true }), chat('d'), chat('e')];
  const room = roomStatus(chats, { active: ['a', 'b', 'd', 'e'], asking: ['a'], awaitingApproval: ['b'], working: ['d'] });
  assert.deepEqual({ ...room.counts }, { asking: 1, 'awaiting-approval': 1, unread: 1, running: 2 });
  const text = roomStatusText(room);
  assert.equal(text.label, '等你回答问题');
  assert.equal(text.summary, '1 个对话等你回答问题 · 1 个对话等待批准 · 1 个对话回答完成，待查看 · 2 个对话正在执行任务');
  assert.deepEqual({ ...roomStatusText(roomStatus([], {})) }, { label: '', summary: '' });
});

test('a hidden desk never leaves an unread sign nobody could clear, and other rooms do not leak in', () => {
  const { roomStatus } = load();
  assert.equal(roomStatus([chat('d', { title: 'Kimi', options: { desk: {} }, unread: true })], {}).status, '');
  assert.equal(roomStatus([chat('d', { title: '[工位] 周会', unread: true })], {}).status, 'unread');
  assert.equal(roomStatus([chat('mine')], { active: ['elsewhere'], asking: ['elsewhere'] }).status, '');
});

test('every room sign has an English label and the heading draws it with the shared chat icons', () => {
  const i18nSandbox = { localStorage: { getItem: () => null } };
  runInNewContext(read('i18n.js'), i18nSandbox);
  const i18n = i18nSandbox.StarportI18n;
  const { roomStatus, roomStatusText } = load(i18n.t);
  const text = roomStatusText(roomStatus([chat('a', { unread: true }), chat('b')], { active: ['b'] }));
  assert.equal(text.label, 'Replies ready, unread');
  assert.equal(text.summary, '1 with unread replies · 1 running a task');
  for (const [, [label, count]] of Object.entries(runInNewContext(source + ';ROOM_STATUS_TEXT', { t: x => x }))) {
    assert.ok(Object.hasOwn(i18n.english, label), `Missing translation: ${label}`);
    assert.ok(Object.hasOwn(i18n.english, count), `Missing translation: ${count}`);
  }
  assert.match(layout, /class: 'chat-status room-status ' \+ room\.status/);
  assert.match(layout, /roomStatus\(inRoom,/, 'the sign covers the whole room, not only what the search shows');
  assert.match(read('style.css'), /\.group-heading \.group-name \{[^}]*text-overflow: ellipsis/);
  assert.match(layout, /const toggleTitle = \[group\.name,/);
  assert.doesNotMatch(read('agents-room.css'), /\.group-heading:has\(\.room-presence\)/, 'hover actions keep the same width at rest');
});
