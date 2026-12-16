import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { saveCustomAcp, removeCustomAcp } from '../src/custom-acp.mjs';
import { HistoryImporter } from '../src/history.mjs';
import { PROVIDER_IDS } from '../src/provider-ids.mjs';
import { Store } from '../src/storage.mjs';

test('worker-backed history imports into a project, and restored provenance points to the copied chat', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'starport-history-worker-'));
  const store = new Store(':memory:'), restored = new Store(':memory:');
  const importer = new HistoryImporter(store, { resolve() { throw new Error('Unexpected CLI lookup'); } }, root,
    undefined, undefined, { agentLogs: { copilotHome: root } });
  t.after(async () => {
    await importer.close();
    store.close();
    restored.close();
    await rm(root, { recursive: true, force: true });
  });
  const record = join(root, 'session-state', 'provider-native-id', 'events.jsonl');
  await mkdir(dirname(record), { recursive: true });
  const events = [
    { type: 'session.start', data: { sessionId: 'provider-native-id', context: { cwd: root } } },
    { type: 'user.message', data: { content: 'Worker question' } },
    { type: 'assistant.message', data: { content: 'Worker answer' } },
  ].map(event => JSON.stringify({ ...event, timestamp: '2026-12-01T00:00:00.000Z' })).join('\n') + '\n';
  await writeFile(record, events);
  const [{ data: [row] }] = await Promise.all([importer.list('copilot'), importer.list('copilot', { search: 'missing' })]);
  assert.match(row.id, /^copilot-[a-f0-9]{64}$/);
  const project = store.workbench.create({ name: 'Imported', workspace: root });
  const first = await importer.import('copilot', { id: row.id, project_id: project.id }, true);
  assert.equal(store.chat(first.chatId).project_id, project.id);
  assert.equal((await importer.import('copilot', { id: row.id, project_id: project.id }, true)).status, 'skipped');
  restored.import(store.export());
  const { chat_id: restoredId } = restored.historyImport('copilot', row.id, true);
  assert.notEqual(restoredId, first.chatId);
  assert.deepEqual(restored.messages(restoredId).map(row => row.content), ['Worker question', 'Worker answer']);
  const native = store.newChat({ title: 'Native', provider: 'copilot' });
  store.message(native.id, 'assistant', 'copilot', 'Managed', 'complete', { sessionId: 'provider-native-id' });
  assert.deepEqual((await importer.list('copilot')).data, []);
  await assert.rejects(importer.read('copilot', row.id));
  assert.equal(await readFile(record, 'utf8'), events);
});

test('custom providers are resolved lazily and revalidated after a registry change', async t => {
  const store = new Store(':memory:');
  const resolved = [];
  const importer = new HistoryImporter(store, { resolve(id) { resolved.push(id); } }, process.cwd());
  t.after(async () => { await importer.close(); store.close(); });
  const { id } = saveCustomAcp(store, { name: 'History fixture', command: 'fixture' });
  assert.deepEqual(resolved, []);
  assert.deepEqual(await importer.list(id), { data: [], nextCursor: null });
  assert.deepEqual(resolved, [id]);
  removeCustomAcp(store, id);
  await assert.rejects(importer.list(id), { status: 404 });
  await assert.rejects(importer.read(id, 'source-id'), { status: 404 });
  assert.deepEqual(resolved, [id]);
});

test('opaque project-log selections are rechecked when their native sessions become managed', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'starport-history-selection-'));
  const store = new Store(':memory:');
  const importer = new HistoryImporter(store, {}, root, undefined, undefined, { projectLogs: { roots: { qoder: root } } });
  t.after(async () => {
    await importer.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const folder = join(root, 'project');
  await mkdir(folder);
  for (const id of ['first-session', 'second-session']) {
    const row = { type: 'user', timestamp: '2026-12-01T00:00:00.000Z', message: { role: 'user', content: id } };
    await writeFile(join(folder, id + '.jsonl'), JSON.stringify(row) + '\n');
  }
  const { data } = await importer.list('qoder');
  const first = data.find(row => row.title === 'first-session');
  assert.equal((await importer.read('qoder', first.id)).messages[0].content, 'first-session');
  const native = store.newChat({ title: 'Native', provider: 'qoder' });
  store.message(native.id, 'assistant', 'qoder', 'Managed', 'complete', { sessionId: 'first-session' });
  await assert.rejects(importer.read('qoder', first.id), /刷新/);
  const { data: [second] } = await importer.list('qoder');
  assert.equal(second.title, 'second-session');
  assert.equal((await importer.read('qoder', second.id)).messages[0].content, 'second-session');
  await assert.rejects(importer.read('qoder', first.id), /刷新/);
});

function element(tag, attrs = {}, children = []) {
  return {
    tag, children: children.filter(Boolean), ...attrs,
    replaceChildren(...next) { this.children = next; },
    append(...next) { this.children.push(...next); },
    setAttribute(key, value) { this[key] = value; },
    addEventListener() {},
    showModal() { this.open = true; },
  };
}

function find(node, match) {
  if (match(node)) return node;
  for (const child of node.children || []) {
    const found = find(child, match);
    if (found) return found;
  }
}

test('the picker starts ACP only from explicit actions and ignores results from a previously selected source', async () => {
  const script = await readFile(new URL('../public/imports.js', import.meta.url), 'utf8');
  const body = element('body'), button = element('button'), calls = [], timers = new Map();
  let selected = 'acp-fixture', timerId = 0;
  const context = {
    $: () => button, el: element, document: { body }, URLSearchParams,
    t: (text, values) => values ? text.replace('{name}', values.name) : text,
    i18n: { locale: 'en-US' }, currentId: () => selected,
    state: { projects: [], providers: [{ id: selected, name: 'Fixture ACP', custom: true }] },
    setTimeout(cb) { timers.set(++timerId, cb); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    api(path) { return new Promise(resolve => calls.push({ path, resolve })); },
  };
  runInNewContext(script, context);
  context.StarportImports.open();
  const source = find(body, node => node.id === 'history-source');
  const form = find(body, node => node.class === 'history-search');
  const [search, archive] = form.children;
  const submit = () => form.onsubmit({ preventDefault() {} });
  const choose = id => { source.value = id; source.onchange(); };
  assert.deepEqual(new Set(source.children.map(option => option.value)), new Set([...PROVIDER_IDS, selected, 'starport']));
  assert.equal(archive.hidden, true);
  search.value = 'query';
  search.oninput();
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, []);
  submit();
  assert.match(calls[0].path, /acp-fixture\?search=query/);
  choose('mcode');
  assert.equal(archive.hidden, false);
  archive.value = 'true';
  archive.onchange();
  assert.equal(calls.length, 1);
  submit();
  assert.match(calls[1].path, /mcode\?search=&archived=true/);
  choose('opencode');
  assert.match(calls[2].path, /opencode\?search=&archived=false/);
  const row = title => ({ data: [{ id: title, title, updated: '2026-12-01', workspace: '' }], nextCursor: null });
  calls[2].resolve(row('OpenCode row'));
  calls[1].resolve(row('MiniMax stale row'));
  calls[0].resolve(row('Custom stale row'));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(find(body, node => node.text === 'OpenCode row'));
  assert.equal(find(body, node => node.text?.includes('stale row')), undefined);
  selected = 'mcode';
  context.StarportImports.open();
  assert.equal(calls.length, 3);
});
