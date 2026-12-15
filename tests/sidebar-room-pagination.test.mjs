import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const storageKey = 'starport-collapsed-rooms';
const layout = read('app-layout.js');
const move = read('chat-actions.js').match(/^  function showMove\([\s\S]*?^  }/m)?.[0];
assert.ok(move, 'Expected to find the conversation move handler');

function chats(group, count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${group}-${index}`,
    project_id: group,
    updated: index,
    title: `Find ${index}`
  }));
}

function page({ saved = new Map(), blocked = false, groups = ['A', 'B'], conversations = [] } = {}) {
  let focused;
  const el = (tag, attrs = {}, children = []) => ({
    tag, attrs, children: Array.from(children).filter(Boolean),
    value: attrs.value ?? '',
    classList: { toggle() {} },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren() { this.children = []; this.scrollTop = 0; },
    querySelectorAll(selector) {
      const cls = selector.slice(1);
      return this.children.flatMap(node => [
        ...(node.attrs.class?.split(' ').includes(cls) ? [node] : []),
        ...node.querySelectorAll(selector)
      ]);
    },
    focus() { focused = this; }
  });
  const root = el('div');
  const state = { projects: groups.map(id => ({ id, name: id })), chats: conversations, filter: '' };
  const requests = [];
  let submitMove, moveSelect, deleteDialog;
  const sandbox = {
    el, state, $: () => root, toast() {}, syncMountedFoldersManager() {},
    viewedCompletion: () => state.viewedCompletion,
    localStorage: {
      getItem(key) { if (blocked) throw new Error('Blocked'); return saved.get(key) ?? null; },
      setItem(key, value) { if (blocked) throw new Error('Blocked'); saved.set(key, value); }
    },
    async api(...args) { requests.push(args); return {}; },
    StarportAgentsRoom: { syncComposerLayout() {}, scheduleRender() {}, renderAll() {} },
    StarportUI: {
      el,
      showDialog(options) {
        deleteDialog = options;
        return { dialog: { close() {} } };
      }
    },
    show(_title, _chat, content, _label, action) {
      moveSelect = content.find(node => node.tag === 'select');
      submitMove = action;
      return el('button');
    }
  };
  runInNewContext(read('i18n.js') + '\nconst i18n = StarportI18n; const t = i18n.t;', sandbox);
  runInNewContext('state.loaded = true;\n' + layout + '\nconst refresh = async () => renderGroups();', sandbox);
  runInNewContext(move + '\n' + read('project-delete.js'), sandbox);
  sandbox.renderGroups();
  const section = id => root.children.find(node => node.children[0]?.attrs['data-group-id'] === (id ?? ''));
  const find = (id, selector) => section(id)?.querySelectorAll(selector) ?? [];
  return {
    root, state, saved, requests,
    render: sandbox.renderGroups,
    language(lang) { sandbox.StarportI18n.setLanguage(lang); sandbox.renderGroups(); },
    rows: id => find(id, '.chat-row').map(row => row.attrs['data-chat-id']),
    more: id => find(id, '.group-show-more')[0],
    toggle: id => find(id, '.group-toggle')[0],
    status: id => find(id, '.room-status')[0]?.attrs['data-status'],
    focused: () => focused,
    async move(chat, destination) {
      sandbox.showMove(chat);
      moveSelect.value = destination ?? '';
      await submitMove();
    },
    async delete(id) {
      sandbox.StarportAgentsRoom.openDeleteProjectModal(state.projects.find(group => group.id === id));
      await deleteDialog.onsubmit();
    }
  };
}

test('each room initially shows up to five chats in activity or saved order', () => {
  const a = chats('A', 5);
  const b = chats('B', 6);
  const p = page({ conversations: [...a, ...b] });
  assert.deepEqual(p.rows('A'), a.map(c => c.id).reverse());
  assert.equal(p.more('A'), undefined);
  assert.deepEqual(p.rows('B'), b.map(c => c.id).reverse().slice(0, 5));
  assert.equal(p.more('B').attrs.type, 'button');
  b.forEach((chat, index) => { chat.sort_order = index; });
  p.render();
  assert.deepEqual(p.rows('B'), b.slice(0, 5).map(c => c.id));
});

test('show more adds ten per click per room, retaining scroll position and keyboard focus', () => {
  const p = page({ conversations: [...chats('A', 29), ...chats('B', 19)] });
  p.root.scrollTop = 76;
  p.more('A').onclick();
  assert.equal(p.rows('A').length, 15);
  assert.equal(p.rows('B').length, 5);
  assert.equal(p.root.scrollTop, 76);
  assert.equal(p.focused().children[0].attrs.text, 'Find 23');
  p.render();
  assert.equal(p.rows('A').length, 15);
  p.more('A').onclick();
  assert.equal(p.rows('A').length, 25);
  p.more('A').onclick();
  assert.equal(p.rows('A').length, 29);
  assert.equal(p.more('A'), undefined);
  p.more('B').onclick();
  p.toggle('A').onclick();
  assert.equal(p.rows('A').length, 0);
  p.toggle('A').onclick();
  assert.equal(p.rows('A').length, 5);
  assert.equal(p.rows('B').length, 15);
});

test('hidden desks have no row or status and only paginated conversations signal on show more', () => {
  const desk = { id: 'desk', project_id: 'A', title: '[工位] Find', options: { desk: {} }, updated: 100 };
  const p = page({ conversations: [...chats('A', 5), ...chats('B', 8), desk] });
  p.state.asking = [desk.id];
  p.state.active = ['B-0'];
  p.render();
  assert.equal(p.rows('A').length, 5);
  assert.ok(!p.rows('A').includes(desk.id));
  assert.equal(p.more('A'), undefined);
  assert.equal(p.status('A'), undefined);
  assert.equal(p.status('B'), 'running');
  assert.equal(p.more('B').children[0].attrs['data-status'], 'running');
  p.toggle('B').onclick();
  assert.equal(p.status('B'), 'running');
  assert.equal(p.more('B'), undefined);
  p.state.filter = '[工位]';
  p.render();
  assert.deepEqual(p.rows('A'), []);
  assert.equal(p.status('A'), undefined);
  p.state.chats.push({ id: 'meeting', project_id: 'A', title: '[工位] 周会', updated: 101 });
  p.render();
  assert.deepEqual(p.rows('A'), ['meeting']);
});

test('a visible completion suppresses only its own unread mark while the receipt is in flight', () => {
  const conversations = chats('A', 7);
  conversations[0].unread = true;
  const p = page({ conversations });
  assert.equal(p.status('A'), 'unread');
  p.state.viewedCompletion = { chat_id: conversations[0].id };
  p.render();
  assert.equal(p.status('A'), undefined);
  p.toggle('A').onclick();
  assert.equal(p.status('A'), undefined);
  conversations[1].unread = true;
  p.render();
  assert.equal(p.status('A'), 'unread');
});

test('search bypasses the limit and clearing it restores the previous count', () => {
  const p = page({ conversations: [...chats('A', 26), ...chats('B', 20)] });
  p.more('A').onclick();
  p.toggle('B').onclick();
  p.state.filter = 'find';
  p.render();
  assert.equal(p.rows('A').length, 26);
  assert.equal(p.more('A'), undefined);
  assert.equal(p.rows('B').length, 0);
  p.state.filter = 'find 2';
  p.render();
  assert.equal(p.rows('A').length, 7);
  p.state.filter = '';
  p.render();
  assert.equal(p.rows('A').length, 15);
});

test('only collapse state persists, including the ungrouped room', () => {
  const saved = new Map();
  const conversations = [...chats('A', 20), ...chats('B', 20), ...chats(null, 20)];
  const p = page({ saved, conversations });
  p.more('A').onclick();
  p.toggle('B').onclick();
  p.more(null).onclick();
  p.toggle(null).onclick();
  assert.deepEqual([...saved], [[storageKey, '["B","__ungrouped__"]']]);
  const reopened = page({ saved, conversations });
  assert.equal(reopened.rows('A').length, 5);
  assert.equal(reopened.toggle('B').attrs['aria-expanded'], 'false');
  assert.equal(reopened.toggle(null).attrs['aria-expanded'], 'false');
  reopened.toggle(null).onclick();
  assert.equal(reopened.rows(null).length, 5);
  assert.deepEqual(JSON.parse(saved.get(storageKey)), ['B']);
});

test('malformed, unexpected or inaccessible storage degrades to in-memory state', () => {
  for (const options of [
    { saved: new Map([[storageKey, '{']]) },
    { saved: new Map([[storageKey, '{"rooms":["A"]}']]) },
    { blocked: true }
  ]) {
    const p = page({ conversations: chats('A', 8), ...options });
    assert.equal(p.rows('A').length, 5);
    p.toggle('A').onclick();
    assert.equal(p.rows('A').length, 0);
    p.toggle('A').onclick();
    assert.equal(p.rows('A').length, 5);
  }
});

test('moving a chat opens its destination and deleting a room clears saved and in-memory state', async () => {
  const conversations = [...chats('A', 20), ...chats('B', 20), ...chats(null, 20)];
  const p = page({ conversations });
  p.toggle('B').onclick();
  p.toggle(null).onclick();
  await p.move(conversations[0], null);
  assert.deepEqual(JSON.parse(p.saved.get(storageKey)), ['B']);
  assert.deepEqual(p.requests[0].slice(0, 2), ['/workbench/chats/A-0/project', 'PUT']);
  assert.equal(p.requests[0][2].project_id, null);
  assert.equal(p.rows(null).length, 5);
  p.more('A').onclick();
  await p.delete('A');
  assert.equal(p.state.roomChatLimits.has('A'), false);
  await p.delete('B');
  assert.equal(p.state.collapsed.has('B'), false);
  assert.deepEqual(JSON.parse(p.saved.get(storageKey)), []);
});

test('show more and the remaining count follow the language without resetting the limit', () => {
  const p = page({ conversations: chats('A', 21) });
  assert.equal(p.more('A').attrs.text, 'Show more');
  assert.equal(p.more('A').attrs.title, '16 more conversations');
  p.more('A').onclick();
  p.language('zh');
  assert.equal(p.rows('A').length, 15);
  assert.equal(p.more('A').attrs.text, '展开显示');
  assert.equal(p.more('A').attrs.title, '还有 6 条对话');
});

test('collapsed rooms retain only the current visible chat, respecting search and desk visibility', () => {
  const p = page({conversations: [...chats('A', 9), ...chats('B', 2)]});
  p.state.chat = {id:'A-0'};
  p.toggle('A').onclick();
  assert.deepEqual(p.rows('A'), ['A-0']);
  assert.equal(p.more('A'), undefined);
  p.state.filter = 'find 1';
  p.render();
  assert.deepEqual(p.rows('A'), []);
  p.state.filter = 'find 0';
  p.render();
  assert.deepEqual(p.rows('A'), ['A-0']);
  p.state.chats.find(c=>c.id==='A-0').options = {desk:true};
  p.render();
  assert.deepEqual(p.rows('A'), []);
  p.state.filter = '';
  p.state.chat = {id:'B-0'};
  p.render();
  assert.deepEqual(p.rows('A'), []);
  p.state.chat = null;
  p.render();
  assert.deepEqual(p.rows('A'), []);
});
