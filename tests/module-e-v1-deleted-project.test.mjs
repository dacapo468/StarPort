import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHub } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';

const checksum=op=>createHash('sha256').update(JSON.stringify(op)).digest('hex');

// A v1 device has no workbench schema or workbench-changes reader. Its local
// deletion is published through the original immutable change-file protocol.
class LegacyPeer {
  constructor(folder,space) {
    this.dir=join(folder,'StarportMemory','changes');
    this.space=space;
    this.device=randomUUID();
    this.db=new DatabaseSync(':memory:');
    this.db.exec('CREATE TABLE entities(key TEXT PRIMARY KEY, head TEXT, payload TEXT)');
  }
  async pullInitial() {
    for(const name of await readdir(this.dir)) {
      const {checksum:expected,...op}=JSON.parse(await readFile(join(this.dir,name),'utf8'));
      assert.equal(op.version,1);
      assert.equal(op.space,this.space);assert.equal(checksum(op),expected);
      this.db.prepare('INSERT OR REPLACE INTO entities VALUES(?,?,?)').run(op.key,op.id,JSON.stringify(op.value));
    }
  }
  async remove(key) {
    const item=this.db.prepare('SELECT * FROM entities WHERE key=?').get(key);
    assert.ok(item);
    const op={version:1,space:this.space,id:randomUUID(),device:this.device,deviceName:'v1 device',created:new Date().toISOString(),key,parents:[item.head],value:null};
    await writeFile(join(this.dir,op.id+'.json'),JSON.stringify({...op,checksum:checksum(op)}),{flag:'wx'});
    this.db.prepare('DELETE FROM entities WHERE key=?').run(key);
  }
}

test('v1 memory then project tombstone survives restart for independent HTTP review in both migrated projects',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-deleted-project-')),dataDir=join(root,'data');
  const shared=join(root,'shared'),folder=join(root,'workspace');await Promise.all([mkdir(shared),mkdir(folder)]);
  const start=async()=>{
    const instance=createHub({port:0,mobilePort:0,dataDir,registry:{list:async()=>[]}});
    const base='http://127.0.0.1:'+await instance.listen()+'/api/';
    return {hub:instance,api:async(path,data,method=data?'POST':'GET')=>{
      const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Hub-Token':instance.token},body:JSON.stringify(data)});
      return {status:r.status,data:await r.json()};
    }};
  };
  let {hub,api}=await start();
  t.after(async()=>{if(hub)await hub.close();await rm(root,{recursive:true,force:true});});
  const store=hub.store,original=store.addProject('Legacy source',folder);
  const item=store.memory.create({kind:'knowledge',title:'Shared note',content:'Keep until reviewed',project_id:original.id},{confirmed:true});
  const rooms=['North','South'].map(name=>{const r=store.group(name);store.setRoomFolders(r.id,[folder]);return r;});
  store.workbench.migrateRooms(rooms);
  const [north,south]=rooms.map(r=>store.workbench.migratedRoomId(r.id));
  const targets=[north,south];
  const copies=targets.map(id=>store.memory.list({projectId:id}).items[0]);
  const {data:configured,status}=await api('memory-sync',{enabled:true,folder:shared},'PATCH');
  assert.equal(status,200);
  const old=new LegacyPeer(shared,configured.space);t.after(()=>old.db.close());
  await old.pullInitial();
  const inspect=async id=>{
    const result=await api('workbench/legacy-projects/'+original.id+'?project_id='+id);
    assert.equal(result.status,200);return result.data;
  };
  const listed=async id=>(await api('workbench/legacy-projects?project_id='+id)).data;
  const sync=async()=>{const r=await api('memory-sync/run',{});assert.equal(r.status,200);assert.equal(r.data.error,'');};
  await old.remove('memory:'+item.id);
  await sync();
  for(const id of targets)assert.equal((await inspect(id)).deleted_copies.length,1);
  await old.remove('project:'+original.id);
  await sync();await sync();
  assert.equal(store.project(original.id),undefined);
  await hub.close();hub=null;
  ({hub,api}=await start());await sync();
  for(const [i,id] of targets.entries()) {
    const list=await listed(id);
    assert.deepEqual(list.map(p=>[p.id,p.source_deleted,p.name,p.deleted_count]),[[original.id,true,'Legacy source',1]]);
    const detail=await inspect(id),[review]=detail.deleted_copies;
    assert.equal(detail.memories.total,0);assert.equal(detail.requirements.content,'');
    assert.equal(review.id,copies[i].id);assert.equal(review.detected_revision,copies[i].revision);assert.equal(review.detected_status,'confirmed');
  }
  const unrelated=hub.store.workbench.create({name:'Unrelated'}).id;
  assert.deepEqual(await listed(unrelated),[]);
  assert.equal((await api('workbench/legacy-projects/'+original.id+'?project_id='+unrelated)).status,404);

  const restored=new Store(join(root,'restore.sqlite'));
  try {
    restored.import(hub.store.export());
    for(const id of restored.workbench.list().filter(p=>p.name==='North'||p.name==='South').map(p=>p.id)){
      const [source]=restored.workbench.legacyProjects(id);
      assert.equal(source.source_deleted,true);
      assert.equal(restored.workbench.deletedCopies(source.id,id).length,1);
    }
  }finally{restored.close();}

  const resolve=(id,review,action)=>api('workbench/legacy-projects/'+original.id+'/resolve-deletion',
    {project_id:id,old_memory_id:review.old_memory_id,id:review.id,revision:review.revision,action});
  const stale=(await inspect(north)).deleted_copies[0];
  hub.store.memory.update(stale.id,{revision:stale.revision,title:'Revised locally'});
  assert.equal((await resolve(north,stale,'delete')).status,409);
  const keep=(await inspect(north)).deleted_copies[0];
  assert.equal(keep.detected_revision,stale.detected_revision);assert.ok(keep.revision>stale.revision);
  assert.deepEqual((await resolve(north,keep,'keep')).data,{ok:true,deleted:false});
  assert.equal((await inspect(north)).deleted_copies.length,0);
  assert.equal((await listed(south))[0].deleted_count,1);
  const remove=(await inspect(south)).deleted_copies[0];
  assert.deepEqual((await resolve(south,remove,'delete')).data,{ok:true,deleted:true});
  assert.equal((await inspect(south)).deleted_copies.length,0);
  await sync();await sync();
  assert.equal(hub.store.memory.get(keep.id).title,'Revised locally');
  assert.throws(()=>hub.store.memory.get(remove.id),e=>e.status===404);
  for(const id of targets)assert.deepEqual(await listed(id),[]);
});

test('a retained copy from a deleted source survives another deleted source resolving its own link',t=>{
  const s=new Store(':memory:');t.after(()=>s.close());
  const destination=s.workbench.create({name:'Target'}).id;
  const rows=['A','B'].map(name=>{
    const source=s.addProject(name,'').id;
    const original=s.memory.create({kind:'fact',title:'Fact',content:'Identical text',project_id:source},{confirmed:true});
    s.workbench.claim(source,destination);
    return {source,original};
  });
  const copies=s.memory.list({projectId:destination}).items;assert.equal(copies.length,1);
  const decide=(source,action)=>{
    const row=s.workbench.deletedCopies(source,destination)[0];
    return s.workbench.resolveDeletion(source,{project_id:destination,id:row.id,old_memory_id:row.old_memory_id,revision:row.revision,action});
  };
  for(const [i,{source,original}] of rows.entries()){
    s.memory.remove(original.id,original.revision);
    if(i===0)decide(source,'keep');
    s.memory.atomic(()=>{s.workbench.rememberDeletedProject(source);s.db.prepare('DELETE FROM projects WHERE id=?').run(source);});
  }
  assert.deepEqual(decide(rows[1].source,'delete'),{ok:true,deleted:false});
  assert.equal(s.memory.get(copies[0].id).content,'Identical text');
  assert.deepEqual(s.workbench.legacyProjects(destination),[]);
});

for(const remote of [false,true])test((remote?'v1':'local')+' source deletion never offers an independent same-text note for removal',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-independent-note-'));
  const hub=createHub({dataDir:join(root,'data'),port:0,mobilePort:0,registry:{list:async()=>[]}});
  t.after(async()=>{await hub.close();await rm(root,{recursive:true,force:true});});
  const {store,memorySync}=hub,wb=store.workbench;
  const source=store.addProject('Old notes','').id,target=wb.create({name:'Project'}).id;
  const note={kind:'knowledge',content:'The same observation'};
  const independent=store.memory.create({...note,title:'My own note',project_id:target},{origin:'assistant',confirmed:true});
  const original=store.memory.create({...note,title:'Older title',project_id:source},{confirmed:true});
  wb.claim(source,target);
  const link=wb.sourceCopies(source,target).get(original.id);
  assert.equal(link.new_memory_id,independent.id);
  assert.equal(link.copied_hash,'');
  function check(){
    assert.deepEqual(wb.deletedCopies(source,target),[]);
    assert.deepEqual(wb.legacyProjects(target).filter(row=>row.deleted_count),[]);
    assert.throws(()=>wb.resolveDeletion(source,{project_id:target,old_memory_id:original.id,id:independent.id,
      revision:independent.revision,action:'delete'}),{status:409});
    assert.deepEqual(store.memory.get(independent.id),independent);
  }
  let peer;
  if(remote){
    const folder=join(root,'sync');await mkdir(folder);
    const {space}=await memorySync.configure({enabled:true,folder});
    peer=new LegacyPeer(folder,space);t.after(()=>peer.db.close());
    await peer.pullInitial();
    await peer.remove('memory:'+original.id);
    assert.equal((await memorySync.sync()).error,'');
  }else store.memory.remove(original.id,original.revision);
  assert.throws(()=>store.memory.get(original.id),{status:404});
  check();
  if(remote){
    await peer.remove('project:'+source);
    assert.equal((await memorySync.sync()).error,'');
  }else store.memory.atomic(()=>memorySync.apply('project:'+source,null,source,new Date().toISOString()));
  assert.equal(store.project(source),undefined);
  check();
});
