import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Runner } from '../src/runner.mjs';
import { Store } from '../src/storage.mjs';
import { createHub } from '../src/server.mjs';

const ids = rows => rows.map(row => row.id);

function populate(store, workspace, size, content = () => 'ok') {
  const chat = store.newChat({ title: 'Pagination test', provider: 'codex', workspace });
  const rows = Array.from({ length: size }, (_, index) =>
    store.message(chat.id, index % 2 ? 'assistant' : 'user', 'codex', content(index)));
  return { chat, rows };
}

test('message budget has a default floor and ceiling and clips query overrides', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { chat: light, rows } = populate(store, process.cwd(), 120);
  const { chat: heavy } = populate(store, process.cwd(), 60, () => 'long'.repeat(6000));
  const { chat: small, rows: smallRows } = populate(store, process.cwd(), 2, () => 'x'.repeat(20000));
  assert.deepEqual(ids(store.messagePage(light.id).messages), ids(rows.slice(-24)));
  assert.equal(store.messagePage(heavy.id).messages.length, 4);
  assert.deepEqual(ids(store.messagePage(small.id).messages), ids(smallRows));
  assert.equal(store.messagePage(light.id, { min: -1, max: 1000, budget: 0 }).messages.length, 3);
  assert.equal(store.messagePage(light.id, { min: 1000, max: -1 }).messages.length, 50);
  assert.equal(store.messagePage(light.id, { max: 1000, budget: 400000 }).messages.length, 100);
  const plan = store.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM messages WHERE chat_id=? AND rowid<? ORDER BY rowid DESC LIMIT ?')
    .all(light.id, 120, 24).map(row => row.detail).join('\n');
  assert.match(plan, /messages_chat_order/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test('older cursor pages and include ranges are contiguous and strictly scoped to the chat', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { chat, rows } = populate(store, process.cwd(), 63);
  const { rows: foreign } = populate(store, process.cwd(), 2);
  let page = store.messagePage(chat.id), read = [];
  while (true) {
    read = [...page.messages, ...read];
    assert.equal(page.page.totalCount, rows.length);
    assert.equal(page.page.olderCount, rows.length - read.length);
    assert.equal(page.page.oldestId, read[0].id);
    if (!page.page.hasOlder) break;
    const { oldestId } = page.page;
    page = store.messagePage(chat.id, { before: oldestId });
    assert.equal(page.nextCreated, rows.find(row => row.id === oldestId).created);
  }
  assert.deepEqual(ids(read), ids(rows));
  const tail = store.messagePage(chat.id);
  for (const target of [rows.at(-1), rows.at(-24)]) {
    const result = store.messagePage(chat.id, { include: target.id });
    assert.equal(result.page.includeFound, true);
    assert.deepEqual(result.messages, tail.messages);
  }
  for (const index of [0, 1, 2, 14]) {
    const start = Math.max(0, index - 2);
    for (const end of [39, 63]) {
      const result = store.messagePage(chat.id, { include: rows[index].id, before: rows[end]?.id });
      assert.equal(result.page.includeFound, true);
      assert.equal(result.page.olderCount, start);
      assert.deepEqual(ids(result.messages), ids(rows.slice(start, end)));
    }
  }
  for (const include of ['missing', foreign[0].id]) {
    const result = store.messagePage(chat.id, { include });
    assert.equal(result.page.includeFound, false);
    assert.deepEqual(result.messages, tail.messages);
  }
  for (const before of ['', 'missing', foreign[0].id]) {
    assert.throws(() => store.messagePage(chat.id, { before }), { status: 404 });
  }
  assert.deepEqual(store.messagePage(chat.id, { before: rows[0].id }).page,
    { hasOlder: false, olderCount: 0, totalCount: 63, oldestId: null });
});

test('subagent recovery in an older page ends at the next message outside the slice', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({ title: 'Subagent history', provider: 'antigravity', workspace: process.cwd() });
  const rows = [1, 2, 3].map(day => ({
    id: 'row-' + day, chat_id: chat.id, role: 'assistant', provider: 'antigravity',
    status: 'complete', content: '', details: { sessionId: 'native-thread' },
    created: new Date(Date.UTC(2026, 10, day)).toISOString()
  }));
  for (const row of rows) store.insertMessage(row);
  const runner = new Runner(store, {}, () => {});
  const reads = [];
  runner.subagentReader.snapshot = async (id, range) => { reads.push({ id, ...range }); return []; };
  const page = await runner.messagePage(chat.id, { before: rows[2].id, min: 1, max: 1 });
  assert.deepEqual(ids(page.messages), [rows[1].id]);
  assert.deepEqual(reads, [{ id: 'native-thread', since: Date.parse(rows[1].created), until: Date.parse(rows[2].created) }]);
});

test('tail merges preserve the contiguous prefix, read traces and newer live revisions', () => {
  const globals = {};
  runInNewContext(readFileSync(new URL('../public/live.js', import.meta.url), 'utf8'), globals);
  const { mergeMessagePage } = globals.StarportLive;
  const prefix = { id: 'earlier' };
  const traced = { id: 'trace', details: { activity: [{ output: 'full trace' }] } };
  const live = { id: 'live', details: { liveRevision: 3 } };
  const appended = { id: 'new' };
  const page = { olderCount: 2, hasOlder: true, oldestId: traced.id, totalCount: 5 };
  const merge = mergeMessagePage([prefix, traced, live], [
    { id: traced.id, details: {}, deferredTrace: true },
    { id: live.id, details: { liveRevision: 2 } },
    appended
  ], page);
  assert.equal(ids(merge.messages).join(','), 'earlier,trace,live,new');
  assert.equal(merge.messages[1].details.activity[0].output, 'full trace');
  assert.equal(merge.messages[2], live);
  assert.equal(merge.page.oldestId, prefix.id);
  assert.equal(merge.page.olderCount, 1);
  assert.equal(merge.page.totalCount, 5);
  const separate = mergeMessagePage([prefix, traced], [appended], { ...page, oldestId: appended.id });
  assert.equal(ids(separate.messages).join(','), appended.id);
});

test('a prepend anchor compensates placeholder resizes and releases its lock when the user scrolls', () => {
  const frames = new Map();
  let sequence = 0, resize, disconnected = 0;
  const globals = {
    ResizeObserver: class {
      constructor(callback) { resize = callback; }
      observe() {}
      disconnect() { disconnected++; }
    },
    requestAnimationFrame: callback => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: id => frames.delete(id)
  };
  runInNewContext(readFileSync(new URL('../public/live.js', import.meta.url), 'utf8'), globals);
  const box = { scrollTop: 20, scrollTo({ top }) { this.scrollTop = top; } };
  let position = 270;
  const row = { isConnected: true, getBoundingClientRect: () => ({ top: position - box.scrollTop }) };
  row.parentElement = { children: [{}, row] };
  const positions = [];
  let finished = 0;
  const restore = () => globals.StarportLive.restoreMessageAnchor(box, { row, top: 50 },
    top => positions.push(top), () => finished++);
  const cancel = restore();
  assert.equal(box.scrollTop, 220);
  position += 125;
  resize();
  assert.equal(box.scrollTop, 345);
  assert.equal(finished, 0);
  box.scrollTop += 13;
  resize();
  cancel();
  assert.equal(box.scrollTop, 358);
  assert.deepEqual(positions, [220, 345]);
  assert.equal(finished, 1);
  assert.equal(disconnected, 1);

  restore();
  for (let i = 0; i < 3; i++) {
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback();
    assert.equal(finished, i === 2 ? 2 : 1);
  }
  assert.equal(frames.size, 0);
  assert.equal(disconnected, 2);
});

function bottomFixture({ withScrollTo = true, fonts } = {}) {
  const frames = new Map(), timers = new Map(), listeners = new Map(), classes = new Set();
  const observed = [], positions = [], reasons = [], images = [];
  let sequence = 0, observer;
  const schedule = callbacks => callback => { callbacks.set(++sequence, callback); return sequence; };
  const run = callbacks => {
    for (const [id, callback] of [...callbacks]) {
      if (callbacks.delete(id)) callback();
    }
  };
  const context = {
    document: { fonts },
    ResizeObserver: class {
      constructor(callback) { this.resize = callback; observer = this; }
      observe(target) { observed.push(target); }
      disconnect() { this.disconnected = true; }
    },
    requestAnimationFrame: schedule(frames),
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: schedule(timers),
    clearTimeout: id => timers.delete(id),
  };
  const box = {
    scrollTop: 0, scrollHeight: 600, clientHeight: 200, querySelectorAll: () => images,
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    addEventListener(type, callback, options) {
      assert.equal(options.capture, true);
      listeners.set(type, callback);
    },
    removeEventListener(type, callback, capture) {
      assert.equal(capture, true);
      assert.equal(callback, listeners.get(type));
      listeners.delete(type);
    },
  };
  if (withScrollTo) box.scrollTo = ({ top, behavior }) => {
    assert.equal(behavior, 'instant');
    box.scrollTop = top;
  };
  runInNewContext(readFileSync(new URL('../public/live.js', import.meta.url), 'utf8'), context);
  const start = options => context.StarportLive.stickToBottom(box, {
    onScroll: top => positions.push(top), onFinish: reason => reasons.push(reason), ...options
  });
  const cleaned = reason => {
    assert.deepEqual(reasons, [reason]);
    assert.equal(observer.disconnected, true);
    for (const set of [frames, timers, listeners, classes]) assert.equal(set.size, 0);
  };
  return { box, images, positions, observed, start, cleaned, reasons,
    frame: () => run(frames), timeout: () => run(timers),
    resize: () => observer.resize(), emit: (name, event) => listeners.get(name)?.(event) };
}

test('bottom guard scrolls synchronously and compensates repeated content and viewport changes', () => {
  const f = bottomFixture();
  const target = {};
  f.start({ stableFrames: 2, targets: () => [f.box, target] });
  assert.equal(f.box.scrollTop, 400);
  assert.deepEqual(f.observed, [f.box, target]);
  f.frame();
  f.box.scrollHeight += 950;
  f.resize();
  f.box.clientHeight -= 50;
  f.frame();
  assert.deepEqual(f.positions, [400, 1350, 1400]);
  f.frame();
  assert.deepEqual(f.reasons, []);
  f.frame();
  f.cleaned('settled');
});

test('bottom guard waits for attachment fetch, image load/error and fonts', async () => {
  let ready;
  const fonts = { status: 'loading', ready: new Promise(resolve => { ready = resolve; }) };
  const f = bottomFixture({ fonts, withScrollTo: false });
  let fetching = true;
  const img = { complete: true, hasAttribute: () => fetching };
  f.images.push(img);
  f.start({ stableFrames: 1 });
  f.frame();
  fetching = false;
  img.complete = false;
  f.frame();
  assert.deepEqual(f.reasons, []);
  f.box.scrollHeight += 400;
  img.complete = true;
  f.emit('load');
  assert.equal(f.box.scrollTop, 800);
  f.box.scrollHeight += 30;
  f.emit('error');
  assert.equal(f.box.scrollTop, 830);
  f.frame();
  assert.deepEqual(f.reasons, []);
  f.box.scrollHeight += 20;
  fonts.status = 'loaded';
  ready();
  await fonts.ready;
  assert.equal(f.box.scrollTop, 850);
  f.frame();
  f.cleaned('settled');
});

test('bottom guard tolerates subpixels and a browser clamp after content shrinks', () => {
  const f = bottomFixture();
  f.start();
  f.box.scrollTop -= 0.8;
  f.emit('scroll');
  f.box.scrollHeight -= 120;
  f.box.scrollTop = 279.6;
  f.emit('scroll');
  assert.equal(f.positions.at(-1), 279.6);
  f.frame();
  assert.deepEqual(f.reasons, []);
  assert.equal(f.box.scrollTop, 280);
});

test('a rejected font load does not interrupt bottom settling', async () => {
  const fonts = { status: 'loading', ready: Promise.reject(new Error('Font load failed')) };
  const f = bottomFixture({ fonts });
  f.start({ stableFrames: 1 });
  await new Promise(resolve => setImmediate(resolve));
  fonts.status = 'loaded';
  f.frame();
  f.cleaned('settled');
});

test('bottom guard yields to upward input and scrollbar movement before reconciling a resize', () => {
  for (const [event, detail] of [
    ['wheel', { deltaY: -1 }], ['touchmove', {}], ['keydown', { key: 'PageUp' }],
    ['scroll', {}], ['frame', {}], ['resize', {}],
  ]) {
    const f = bottomFixture();
    const cancel = f.start();
    f.emit('wheel', { deltaY: 1 });
    assert.deepEqual(f.reasons, []);
    if (['scroll', 'frame', 'resize'].includes(event)) f.box.scrollTop = 220;
    if (event === 'frame' || event === 'resize') f[event]();
    else f.emit(event, detail);
    const top = f.box.scrollTop;
    f.box.scrollHeight += 800;
    f.resize();
    cancel.sync();
    cancel();
    assert.equal(f.box.scrollTop, top);
    f.cleaned('user');
  }
});

test('bottom guard times out while hidden or waiting for an image and cancellation is idempotent', () => {
  for (const hidden of [true, false]) {
    const f = bottomFixture();
    if (hidden) f.box.clientHeight = 0;
    else f.images.push({ complete: false });
    f.start({ stableFrames: 1, maxMs: 40 });
    f.frame();
    assert.deepEqual(f.reasons, []);
    f.timeout();
    f.cleaned('timeout');
  }
  const f = bottomFixture();
  const cancel = f.start();
  cancel();
  cancel();
  f.cleaned('cancelled');
});

test('tail messages use real layout and citations opt out of bottom sticking', () => {
  const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
  const alwaysVisible = [...read('style.css').matchAll(/([^{}]+)\{[^{}]*content-visibility:\s*visible\b[^{}]*\}/g)]
    .flatMap(match => match[1].split(',').map(selector => selector.trim()));
  assert.ok(alwaysVisible.includes('#messages > .message:nth-last-child(-n+6)'));
  assert.ok(alwaysVisible.includes('#messages > .message:has(.message-edit-form)'));
  assert.match(read('app.js'), /showChat\(id, data, \{ (?:historyEntry, )?keepScroll: sameChat \|\| !!cached, stickToBottom: !includeMessageId, bindingEpoch \}\)/);
  assert.match(read('app.js'), /showChat\(id, cached, \{ historyEntry, cached: true, stickToBottom: !includeMessageId \}\)/);
  assert.match(read('shared-context.js'), /cancelStickToBottom\?\.\(\);\s*target\.scrollIntoView/);
});

test('text conversation follows a downward return but releases on a small upward scroll', () => {
  const source = readFileSync(new URL('../public/app-messages.js', import.meta.url), 'utf8');
  const start = source.indexOf('let historyScrollTop;');
  const end = source.indexOf('function renderMessages(', start);
  assert.ok(start >= 0 && end > start);
  let onScroll;
  const box = {
    scrollHeight: 600, clientHeight: 200, scrollTop: 400,
    addEventListener(type, handler) { if (type === 'scroll') onScroll = handler; },
  };
  const context = {
    $: id => id === '#conversation' ? box : null,
    state: { messagePage: { hasOlder: false } },
    StarportHistoryNavigation: { bind() {} },
  };
  runInNewContext(source.slice(start, end), context);
  runInNewContext('historyScrollTop = 400;', context);
  const scroll = top => {
    box.scrollTop = top;
    onScroll({ currentTarget: box });
    return context.isConversationAtBottom(box);
  };
  assert.equal(scroll(392), false, 'an upward scroll can precede the programmatic scroll event');
  assert.equal(scroll(365), false);
  assert.equal(scroll(371), false);
  assert.equal(scroll(372), true, 'downward motion within 28 pixels restores following');
  assert.equal(scroll(370), false);
  assert.equal(scroll(400), true);
});

test('opt-in HTTP pages prepare only returned rows and full history stays available to backend consumers', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-pagination-'));
  const registry = { resolve: () => ({ command: process.execPath }), list: async () => [], verifications: () => ({}) };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir, registry });
  t.after(async () => { await hub.close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const { store, runner } = hub;
  const { chat, rows } = populate(store, dataDir, 64, index => index === 0 ? 'archivalanchor content' : 'short');
  const path = '/api/chats/' + chat.id;
  const headers = { 'X-Hub-Token': hub.token };
  const get = async suffix => {
    const response = await fetch(base + path + suffix, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const fullRead = store.messages.bind(store);
  let reads = 0;
  store.messages = (...args) => { reads++; return fullRead(...args); };
  const prepareMessages = runner.prepareMessages.bind(runner);
  const prepared = [];
  runner.prepareMessages = (id, messages, opts) => {
    prepared.push({ ids: ids(messages), nextCreated: opts?.nextCreated });
    return prepareMessages(id, messages, opts);
  };
  const full = await get('');
  assert.equal(reads, 1);
  assert.equal('page' in full, false);
  assert.deepEqual(full.messages, rows);
  assert.deepEqual(prepared.shift().ids, ids(rows));

  const tail = await get('?paged=1');
  assert.deepEqual(ids(tail.messages), ids(rows.slice(-24)));
  assert.deepEqual(prepared.shift().ids, ids(tail.messages));
  assert.deepEqual(tail.page, { hasOlder: true, olderCount: 40, totalCount: 64, oldestId: rows[40].id });
  assert.deepEqual(Object.keys(tail).sort(), [...Object.keys(full), 'page'].sort());
  const older = await get('/messages?before=' + rows[40].id);
  assert.equal(older.chatId, chat.id);
  assert.deepEqual(ids(older.messages), ids(rows.slice(16, 40)));
  assert.deepEqual(prepared.shift(), { ids: ids(older.messages), nextCreated: rows[40].created });
  assert.equal(reads, 1);
  assert.equal((await get('?include=missing')).page.includeFound, false);
  assert.deepEqual(ids((await get('?include=' + rows[2].id)).messages), ids(rows));
  assert.equal((await fetch(base + path + '/messages?before=missing', { headers })).status, 404);

  assert.deepEqual(ids(store.messages(chat.id)), ids(rows));
  assert.equal(store.search.search({ query: 'archivalanchor', all: true }).items[0].id, rows[0].id);
  assert.match(store.search.read({ chatId: chat.id }, null, { all: true }).text, /archivalanchor/);
  assert.match(await (await fetch(base + path + '/export', { headers })).text(), /archivalanchor/);
  const branch = store.branchChat(chat.id, rows[49].id);
  assert.equal(store.messages(branch.id).length, 50);
  assert.equal(store.messages(branch.id)[0].content, rows[0].content);
});
