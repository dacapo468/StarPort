import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const entry = new URL('../src/edge-bridge/ui/slot.js', import.meta.url).href;

test('composer mounts both optional plugin slots and restores the open menu, hooks and styles on unload', async () => {
  let document;
  class Node extends EventTarget {
    constructor(tag, attrs = {}) {
      super();
      Object.assign(this, attrs, { tag, children: [], dataset: {}, style: { removeProperty() {} } });
      const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
      this.classList = {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
      };
    }
    get firstChild() { return this.children[0] || null; }
    setAttribute(name, value) { this[name] = value; }
    append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
    prepend(node) { this.insertBefore(node, this.firstChild); }
    insertBefore(node, anchor) {
      if (node instanceof Node) { node.remove(); node.parent = this; }
      this.children.splice(anchor ? this.children.indexOf(anchor) : this.children.length, 0, node);
    }
    replaceChildren(...nodes) { this.children.length = 0; this.append(...nodes); }
    remove() {
      const at = this.parent?.children.indexOf(this) ?? -1;
      if (at >= 0) this.parent.children.splice(at, 1);
      this.parent = null;
    }
    descendants() { return this.children.flatMap(child => child instanceof Node ? [child, ...child.descendants()] : []); }
    querySelectorAll(selector) {
      return this.descendants().filter(node => selector === 'button:not([disabled])'
        ? node.tag === 'button' && !node.disabled
        : selector === '#'+node.id || selector === '[data-plugin-slot="'+node.dataset.pluginSlot+'"]');
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
    contains(node) { return node === this || this.descendants().includes(node); }
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { left: 10, top: 300 }; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
  }
  const nodes = Object.fromEntries([
    '.composer-input-row', '#prompt', '#composer', '#composer-attachments',
    '#composer-mode', '#action-dialog', '.topbar .top-actions'
  ].map(selector => [selector, selector === '#action-dialog'
    ? new Node('dialog', { class: 'action-dialog sp-dialog' })
    : new Node('div')]));
  nodes['#prompt'].rows = 2;
  document = Object.assign(new EventTarget(), {
    readyState: 'loading', body: new Node('body'), head: new Node('head'), activeElement: null,
    createElement: tag => new Node(tag),
    createElementNS: (namespaceURI, tag) => new Node(tag, { namespaceURI }),
    querySelector: selector => nodes[selector]
  });
  const el = (tag, attrs, children = []) => {
    const node = new Node(tag, attrs);
    node.append(...children);
    return node;
  };
  const browser = {}, noop = () => {};
  const notices = [], calls = [];
  let connected = false;
  const bindings = {
    globalThis: browser, window: new EventTarget(), document, el, $: document.querySelector,
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }), innerWidth: 800,
    localStorage: { getItem: () => null }, resizePrompt: noop, renderComposerAction: noop,
    currentId: () => 'codex', currentProject: () => null, currentProvider: () => ({ id: 'codex' }),
    opts: () => ({}), draftKey: () => 'draft', state: {}, BroadcastChannel: undefined,
    api: async path => {
      calls.push(path);
      assert.equal(path, '/edge/status');
      return { connected, extensionPath: 'test-extension' };
    },
    t: text => text, notice: text => text, toast: text => notices.push(text)
  };
  for (const file of ['composer.js', 'plugin-slots.js']) new Function(...Object.keys(bindings), source(file))(...Object.values(bindings));
  const { StarportComposer: composer, StarportPluginSlots: slots } = browser;
  const menu = document.body.querySelector('#add-menu');
  nodes['.composer-input-row'].querySelector('#add-context').onclick();
  const menuOrder = () => menu.children.map(node => node.role === 'separator' ? 'separator' : node.id);
  const original = ['add-files', 'add-folder', 'add-sketch'];
  assert.deepEqual(menuOrder(), original);
  const send = () => composer.beforeSend('BV0000000000');
  const dialog = nodes['#action-dialog'];
  const button = title => dialog.descendants().find(node => node.tag === 'button' && node.text === title);
  const waitForDialog = async () => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dialog.open, true);
  };
  await send();
  assert.deepEqual(calls, []);
  await slots.receive({ version: 1, plugins: [{
    id: 'edge-bridge', version: 1, slots: ['composer-menu', 'before-send'].map(slot => ({ slot, entry }))
  }] });
  assert.deepEqual(menuOrder(), [...original, 'separator', 'add-edge', 'add-video']);
  assert.ok(document.head.children.length > 0);
  const skipped = send();
  await waitForDialog();
  assert.ok(button('连接 Edge'));
  assert.ok(button('重新检查并读取'));
  assert.ok(button('取消').classList.contains('sp-btn-ghost'));
  button('跳过读字幕，直接发送原链接').onclick();
  await skipped;
  assert.equal(dialog.open, false);
  const cancelled = send();
  await waitForDialog();
  button('取消').onclick();
  await assert.rejects(cancelled, { cancelled: true });
  const interrupted = send();
  await waitForDialog();
  const cancellation = assert.rejects(interrupted, { cancelled: true });
  await slots.receive({ version: 2, plugins: [] });
  await cancellation;
  assert.equal(dialog.open, false);
  assert.equal(menu.hidden, false);
  assert.deepEqual(menuOrder(), original);
  assert.deepEqual(document.head.children, []);
  connected = true;
  await send();
  assert.equal(calls.length, 3);
  assert.deepEqual(notices, []);

  const manifests = [];
  const stop = slots.onChange(manifest => manifests.push(manifest.plugins.map(plugin => plugin.id)));
  assert.deepEqual(manifests, [[]], 'late editor listeners receive the latest manifest immediately');
  await slots.receive({ version: 3, plugins: [{ id: 'latex', version: 3, slots: [] }] });
  assert.deepEqual(manifests, [[], ['latex']], 'built-in plugin UI can subscribe without mounting a dynamic slot');
  stop();
});
