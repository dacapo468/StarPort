import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {createHub} from '../src/server.mjs';
import {Store} from '../src/storage.mjs';

const note = {kind:'knowledge', title:'Instrument recipe', content:'Keep the reference setting.'};
const branchTexts = ['Historical version one.', 'Historical version two.'];

async function devices(t) {
  const root = await mkdtemp(join(tmpdir(), 'starport-v1-devices-'));
  const folder = join(root, 'exchange');
  const workspace = join(root, 'private-observatory-path');
  await Promise.all([mkdir(folder), mkdir(workspace)]);
  // Close SQLite and the change watchers before removing the temporary stores.
  const hubs = [];
  t.after(async () => {
    for (const hub of hubs) await hub.close();
    await rm(root, {recursive:true, force:true, maxRetries:5});
  });
  async function start(name) {
    const hub = createHub({dataDir:join(root, name), port:0, mobilePort:0, registry:{list:async () => []}});
    hubs.push(hub);
    const port = await hub.listen();
    assert.notEqual(port, 3210);
    const api = async path => {
      const response = await fetch('http://127.0.0.1:' + port + '/api/' + path,
        {headers:{'X-Hub-Token':hub.token}});
      assert.equal(response.status, 200);
      return response.json();
    };
    return {store:hub.store, sync:hub.memorySync, api, database:join(root,name,'hub.sqlite')};
  }
  const a = await start('device-a'), b = await start('device-b');
  assert.notEqual(a.sync.device, b.sync.device);
  return {folder, workspace, a, b};
}

function seed(store, workspace, origin = 'assistant') {
  const old = store.addProject('Old observatory', workspace);
  const source = store.memory.create({...note, project_id:old.id}, {origin, confirmed:true});
  function copy(name) {
    const project = store.workbench.create({name, workspace, workspaces:[workspace]});
    store.workbench.link(old.id, project.id, 'folder');
    store.workbench.claim(old.id, project.id);
    const [row] = store.memory.list({projectId:project.id}).items;
    return {project:project.id, id:row.id};
  }
  const inherited = copy('Inherited recipe');
  const edited = copy('Edited recipe');
  const independent = store.workbench.create({name:'Independent experiment'});
  const other = store.memory.create({...note, project_id:independent.id}, {origin:'assistant', confirmed:true});
  return {old:old.id, source:source.id, inherited, edited, independent:{project:independent.id, id:other.id}};
}

async function connect(device, folder) {
  const result = await device.sync.configure({enabled:true, folder});
  assert.equal(result.error, '');
  return result;
}

async function pull(device) {
  const status = await device.sync.sync();
  assert.equal(status.error, '');
  assert.equal(status.waiting, 0);
}

async function branch(folder, device, source) {
  const [head] = device.sync.heads('memory:' + source);
  assert.equal(head.version, 1);
  for (const [index, content] of branchTexts.entries()) {
    const change = {version:1, space:head.space, id:randomUUID(), device:randomUUID(),
      deviceName:'Legacy device ' + index, created:new Date().toISOString(),
      key:head.key, parents:[head.id], value:{...head.value, content}};
    change.checksum = createHash('sha256').update(JSON.stringify(change)).digest('hex');
    await writeFile(join(folder, 'StarportMemory', 'changes', change.id + '.json'),
      JSON.stringify(change), {flag:'wx'});
  }
}

function edit(store, item, content) {
  store.memory.update(item.id, {revision:store.memory.get(item.id).revision, content});
}

function checkRead(device, item, expected) {
  const {memory} = device.store, options = {projectId:item.project};
  const has = rows => rows.some(row => row.id === item.id);
  const readable = expected !== null;
  assert.equal(has(memory.eligible(item.project)), readable);
  assert.equal(has(memory.search(options).items), readable);
  assert.equal(has(memory.recall('', options).index || []), readable);
  if (readable) assert.equal(memory.read([item.id], options).items[0].content, expected);
  else assert.throws(() => memory.read([item.id], options), {status:404});
}

async function checkReview(device, ids, editedText) {
  checkRead(device, ids.inherited, null);
  checkRead(device, ids.edited, editedText);
  checkRead(device, ids.independent, note.content);
  for (const item of [ids.inherited, ids.edited]) {
    const detail = await device.api('workbench/legacy-projects/' + ids.old + '?project_id=' + item.project);
    assert.equal(detail.project.conflict_count, 1);
    const [row] = detail.memory_conflicts;
    assert.equal(row.id, item.id);
    assert.deepEqual(row.versions.map(v => v.content).sort(), branchTexts);
  }
  const unrelated = await device.api('workbench/legacy-projects?project_id=' + ids.independent.project);
  assert.ok(!unrelated.some(row => row.id === ids.old && row.conflict_count));
}

async function workbenchFiles(folder) {
  const directory = join(folder, 'StarportMemory', 'workbench-changes');
  const names = (await readdir(directory)).filter(name => name.endsWith('.json'));
  return Promise.all(names.map(async name => JSON.parse(await readFile(join(directory, name), 'utf8'))));
}

function checkWire(change) {
  function inspect(value) {
    if (typeof value === 'string') {
      assert.ok(!isAbsolute(value));
      assert.ok(!value.includes('private-observatory-path'));
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        assert.doesNotMatch(key, /^(?:workspace|workspaces|folders?|path|cwd)$/i);
        inspect(child);
      }
    }
  }
  assert.equal(change.version, 2);
  inspect(change);
}

// These are the original v2 file shapes, before provenance could be published.
const oldFields = {
  project:['name', 'manual_review'],
  instructions:['content'],
  memory:['kind', 'title', 'content', 'status', 'project_id', 'source_provider', 'source_title',
    'evidence', 'origin', 'supersedes', 'target_base', 'user_edited']
};

for (const timing of ['before', 'after']) {
  test('separate devices preserve project recall and both legacy branches when peer joins ' + timing + ' the fork', async t => {
    const {a, b, folder, workspace} = await devices(t);
    const ids = seed(a.store, workspace);
    edit(a.store, ids.edited, 'Edited on device A.');
    await connect(a, folder);
    if (timing === 'before') {
      await connect(b, folder);
      checkRead(b, ids.inherited, note.content);
    }
    await branch(folder, a, ids.source);
    await pull(a);
    if (timing === 'after') await connect(b, folder);
    else await pull(b);
    for (const device of [a, b]) await checkReview(device, ids, 'Edited on device A.');
    edit(b.store, ids.edited, 'Revised on device B.');
    await pull(b);
    await pull(a);
    for (const device of [a, b]) await checkReview(device, ids, 'Revised on device B.');
    const reopened=new Store(b.database);
    try{
      checkRead({store:reopened},ids.inherited,null);
      checkRead({store:reopened},ids.edited,'Revised on device B.');
      assert.deepEqual(reopened.workbench.memoryConflicts(ids.old,ids.inherited.project)[0].versions.map(v=>v.content).sort(),branchTexts);
    }finally{reopened.close();}
    const changes = await workbenchFiles(folder);
    assert.ok(changes.some(change => change.key.startsWith('copy-source:')));
    changes.forEach(checkWire);
  });
}

test('an existing v2 space backfills source identity without rewriting old memory operations', async t => {
  const {a, b, folder, workspace} = await devices(t);
  const ids = seed(a.store, workspace, 'manual');
  const savedProject = a.store.workbench.create({name:'Same text explicitly retained'});
  a.store.workbench.link(ids.old, savedProject.id, 'folder');
  a.store.workbench.claim(ids.old, savedProject.id);
  const [savedCopy] = a.store.memory.list({projectId:savedProject.id}).items;
  const resaved = {id:savedCopy.id, project:savedProject.id};
  const editFlags = (device, item) => {
    const row = device.store.memory.get(item.id);
    return [row.user_edited, row.source_user_edited];
  };
  assert.deepEqual(editFlags(a, ids.inherited), [0, 1]);
  edit(a.store, ids.edited, 'Local override.');
  await connect(a, folder);
  // Reconstruct the published state of a v2 writer predating provenance. Its
  // local migration mappings existed; its change history knew only these keys.
  const historical = join(folder, '..', 'older-exchange');
  const from = join(folder, 'StarportMemory'), to = join(historical, 'StarportMemory');
  await mkdir(join(to, 'changes'), {recursive:true});
  await mkdir(join(to, 'workbench-changes'));
  await copyFile(join(from, 'space.json'), join(to, 'space.json'));
  for (const stream of ['changes', 'workbench-changes']) {
    for (const file of await readdir(join(from, stream))) {
      const op = JSON.parse(await readFile(join(from, stream, file), 'utf8'));
      const fields = oldFields[op.key.split(':')[0]];
      if (!fields) continue;
      if (op.version === 2 && op.value) {
        assert.ok(Object.keys(op.value).every(field => fields.includes(field)),
          'historical operations contain only fields supported by the original v2 format');
      }
      await copyFile(join(from, stream, file), join(to, stream, file));
    }
  }
  await a.sync.configure({enabled:false});
  for (const table of ['memory_sync_changes', 'memory_sync_entities']) {
    a.store.db.prepare('DELETE FROM ' + table + " WHERE entity LIKE 'copy-source:%'").run();
  }
  const initial = await workbenchFiles(historical);
  assert.ok(initial.some(op => op.key === 'memory:' + ids.inherited.id));
  assert.ok(initial.every(op => /^(project|memory|instructions):/.test(op.key)));
  await connect(b, historical);
  // Original v2 flattened the two flags on the wire; an old reader cannot
  // distinguish an edited source from a locally maintained destination.
  assert.deepEqual(editFlags(b, ids.inherited), [1, 0]);
  edit(b.store, resaved, note.content);
  checkRead(b, ids.inherited, note.content);
  checkRead(b, ids.independent, note.content);
  assert.ok((await workbenchFiles(historical)).every(op => !op.key.startsWith('copy-source:')),
    'a device without authoritative migration mappings must not infer them from text');

  await connect(a, historical);
  await pull(b);
  assert.deepEqual(editFlags(b, ids.inherited), [0, 1]);
  assert.equal(b.store.memory.get(resaved.id).user_edited, 1);
  const backfilled = await workbenchFiles(historical);
  const provenance = backfilled.filter(op => op.key.startsWith('copy-source:'));
  assert.ok(provenance.length >= 2, 'publish the missing migration relationships without editing the copies');
  assert.deepEqual(backfilled.filter(op => !op.key.startsWith('copy-source:')).map(op => op.id).sort(),
    initial.map(op => op.id).sort());
  backfilled.forEach(checkWire);
  await branch(historical, a, ids.source);
  await pull(a);
  await pull(b);
  for (const device of [a, b]) await checkReview(device, ids, 'Local override.');
  checkRead(b, resaved, note.content);
  const count = (await workbenchFiles(historical)).length;
  const otherSpace = join(folder, '..', 'other-space');
  await mkdir(otherSpace);
  await connect(b, otherSpace);
  checkRead(b, ids.inherited, note.content);
  await connect(b, historical);
  await checkReview(b, ids, 'Local override.');
  checkRead(b, resaved, note.content);
  await pull(a);
  await pull(b);
  assert.equal((await workbenchFiles(historical)).length, count, 'settled provenance backfill is idempotent');
});

test('a second source can dispute a shared copy but not an independently created item with matching text',async t=>{
  const {a,b,folder,workspace}=await devices(t);
  const wb=a.store.workbench;
  // Separate legacy IDs can point to exactly the same note in different directories.
  function legacy(name){
    const p=a.store.addProject(name,'');
    const row=a.store.memory.create({...note,project_id:p.id},{confirmed:true,origin:'assistant'});
    return {p,row};
  }
  const first=legacy('First directory'),second=legacy('Second directory');
  const derived=wb.create({name:'Combined observations',workspace});
  const independent=wb.create({name:'Independent observations'});
  const original=a.store.memory.create({...note,project_id:independent.id},{confirmed:true,origin:'assistant'});
  for(const [source,target] of [[first,derived],[second,derived],[second,independent]]){
    wb.link(source.p.id,target.id,'folder');
    wb.claim(source.p.id,target.id);
  }
  const [merged]=a.store.memory.list({projectId:derived.id}).items;
  await connect(a,folder);
  await connect(b,folder);
  await branch(folder,a,second.row.id);
  await pull(a);
  await pull(b);
  wb.claim(second.p.id,independent.id);
  for(const device of [a,b]){
    checkRead(device,{project:derived.id,id:merged.id},null);
    checkRead(device,{project:independent.id,id:original.id},note.content);
    const conflicts=device.store.workbench.memoryConflicts(second.p.id,derived.id);
    assert.deepEqual(conflicts.map(row=>row.id),[merged.id]);
    assert.deepEqual(device.store.workbench.memoryConflicts(second.p.id,independent.id),[]);
  }
});
