import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Store} from '../src/storage.mjs';
import {MemorySync} from '../src/memory-sync.mjs';
import {legacyCopyFingerprint} from '../src/workbench-projects.mjs';

function fixture(t) {
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const source=store.addProject('Legacy',''),target=store.workbench.create({name:'Workbench'});
  const create=(title,content=title)=>store.memory.create({kind:'knowledge',title,content,project_id:source.id},{confirmed:true,origin:'assistant'});
  const claim=()=>store.workbench.claim(source.id,target.id);
  const copies=(view='confirmed')=>store.memory.list({projectId:target.id,view}).items;
  const marker=id=>store.workbench.sourceCopies(source.id,target.id).get(id);
  return {store,source,target,create,claim,copies,marker};
}

test('reclaiming a changed or recreated old row honors target and inherited source rejections',t=>{
  const {store,source,target,create,claim,copies}=fixture(t);
  const old=create('source text');
  claim();
  const copy=copies()[0];
  store.memory.remove(copy.id,copy.revision);
  store.memory.update(old.id,{revision:old.revision,title:'remote title'});
  claim();
  assert.deepEqual(copies(),[]);
  const removed=create('rejected on legacy');
  store.memory.remove(removed.id,removed.revision);
  create('recreated legacy row',removed.content);
  assert.equal(store.memory.wasRejected(target.id,removed.content),true);
  claim();
  assert.deepEqual(copies(),[]);
  assert.deepEqual(copies('candidate'),[]);
  assert.deepEqual(store.memory.eligible(target.id),[]);
  assert.equal(store.memory.list({projectId:source.id}).total,2);
});

test('a late v1 conflict with identical text becomes a reviewable, ineligible candidate',t=>{
  const {store,target,source,create,claim,copies}=fixture(t);
  const old=create('unchanged source');
  const sync=new MemorySync(store);
  store.setSetting('memory.sync',{space:randomUUID(),enabled:false});
  claim();
  const copy=copies()[0];
  sync.save('memory:'+old.id,old.id,null,[],true,'late v1 conflict');
  assert.equal(store.workbench.legacyProjects(target.id).find(p=>p.id===source.id).confirmed_count,1);
  claim();
  assert.deepEqual(copies(),[]);
  const pending=copies('candidate')[0];
  assert.equal(pending.id,copy.id);
  assert.deepEqual(store.memory.eligible(target.id),[]);
  claim();
  assert.equal(store.memory.get(pending.id).revision,pending.revision);
});

test('two successive title and text claims cannot rebase a locally edited destination',t=>{
  const {store,target,source,create,claim,copies,marker}=fixture(t);
  const old=create('remote original','unchanged body');
  claim();
  const copy=copies()[0], initialBaseline=marker(old.id).copied_hash;
  const edited=store.memory.update(copy.id,{title:'my title',revision:copy.revision});
  const rename=store.memory.update(old.id,{title:'remote rename',revision:old.revision});
  claim();
  assert.equal(store.memory.get(edited.id).title,'my title');
  assert.equal(marker(old.id).copied_hash,initialBaseline);
  assert.equal(store.workbench.legacyProjects(target.id).find(p=>p.id===source.id).confirmed_count,1);
  store.memory.update(old.id,{content:'second remote edit',revision:rename.revision});
  claim();claim();
  const preserved=store.memory.get(edited.id);
  assert.equal(preserved.title,'my title');
  assert.equal(preserved.content,'unchanged body');
  assert.equal(preserved.revision,edited.revision);
  assert.deepEqual(copies('candidate').map(m=>m.content),['second remote edit']);
});

test('a previously poisoned copied_hash cannot override the explicit destination edit flag',t=>{
  const {store,source,target,create,claim,copies}=fixture(t);
  const old=create('source title','original body');
  claim();
  const copy=copies()[0];
  const edited=store.memory.update(copy.id,{title:'keep my title',revision:copy.revision});
  store.db.prepare('UPDATE legacy_memory_copies SET copied_hash=? WHERE old_project_id=? AND old_memory_id=? AND new_project_id=?')
    .run(legacyCopyFingerprint(edited),source.id,old.id,target.id);
  store.memory.update(old.id,{content:'changed at source',revision:old.revision});
  claim();
  assert.equal(store.memory.get(copy.id).title,edited.title);
  assert.equal(store.memory.get(copy.id).content,edited.content);
  assert.deepEqual(copies('candidate').map(m=>m.content),['changed at source']);
});

test('an assistant update forks a legacy copy, which then stops following its source',t=>{
  const {store,target,create,claim,copies}=fixture(t);
  const old=create('source title');
  const edit=store.memory.update(old.id,{revision:old.revision,content:'manually edited at source'});
  claim();
  const copy=copies()[0];
  assert.equal(copy.user_edited,0);
  assert.equal(copy.source_user_edited,1);
  const chat=store.newChat({project_id:target.id,project_bound:1,world_visible:0});
  const user=store.message(chat.id,'user','codex','Record the new project convention.');
  const updated=store.memory.propose(chat,{kind:'knowledge',scope:'project',title:copy.title,content:'suggested replacement',evidence:user.content,
    supersedes:copy.id,target_revision:copy.revision},[user]);
  assert.equal(updated.id,copy.id);assert.equal(updated.source_user_edited,1);
  store.memory.update(old.id,{content:'revised by original owner',revision:edit.revision});
  claim();
  assert.equal(store.memory.get(copy.id).content,'suggested replacement');
  assert.equal(store.memory.get(old.id).content,'revised by original owner');
});

test('keeping one source contribution preserves a shared copy when a second deleted source is dismissed',t=>{
  const {store,source,target,create,claim,copies}=fixture(t);
  const first=create('first','same text');
  claim();
  const second=store.addProject('second','');
  const other=store.memory.create({project_id:second.id,kind:'knowledge',title:'second',content:first.content},{confirmed:true});
  store.workbench.claim(second.id,target.id);
  store.memory.remove(first.id,first.revision);
  store.memory.remove(other.id,other.revision);
  for(const [project,action] of [[source,'keep'],[second,'delete']]){
    const [diff]=store.workbench.deletedCopies(project.id,target.id);
    assert.deepEqual(store.workbench.resolveDeletion(project.id,{...diff,project_id:target.id,action}),{ok:true,deleted:false});
    assert.deepEqual(store.workbench.deletedCopies(project.id,target.id),[]);
  }
  assert.deepEqual(copies().map(copy=>copy.content),['same text']);
});

test('a real v1 tombstone exposes only the affected project copies and requires a fresh keep or delete decision',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-v1-deletions-'));
  const {store,source,target,create,claim,copies}=fixture(t);
  const old=[create('keep this copy'),create('delete this copy')];
  claim();
  const sibling=store.workbench.create({name:'another project'});
  // Both rooms referenced the same legacy directory during migration.
  store.workbench.link(source.id,sibling.id,'folder');
  store.workbench.claim(source.id,sibling.id);
  const sync=new MemorySync(store);
  try{
    const {space}=await sync.configure({enabled:true,folder});
    for(const row of old){
      const key='memory:'+row.id;
      const op={version:1,space,id:randomUUID(),device:randomUUID(),deviceName:'Legacy client',created:new Date().toISOString(),key,
        parents:sync.heads(key).map(head=>head.id),value:null};
      assert.equal(op.parents.length,1);
      op.checksum=createHash('sha256').update(JSON.stringify(op)).digest('hex');
      await writeFile(join(folder,'StarportMemory','changes',op.id+'.json'),JSON.stringify(op));
    }
    assert.equal((await sync.sync()).error,'');
    const wb=store.workbench;
    assert.deepEqual(wb.legacyMemories(source.id),[]);
    assert.equal(wb.legacyProjects(target.id).find(p=>p.id===source.id).deleted_count,2);
    claim();
    const [drop,keep]=wb.deletedCopies(source.id,target.id);
    assert.equal(drop.content,'delete this copy');
    assert.equal(keep.content,'keep this copy');
    assert.equal(copies().length,2);
    const resolve=(row,action,project=target.id)=>wb.resolveDeletion(source.id,{...row,project_id:project,action});
    assert.throws(()=>resolve(drop,'delete',sibling.id),{status:409});
    store.memory.update(keep.id,{revision:keep.revision,title:'local rename'});
    assert.throws(()=>resolve(keep,'delete'),{status:409});
    const current=wb.deletedCopies(source.id,target.id).find(r=>r.id===keep.id);
    assert.deepEqual(resolve(current,'keep'),{ok:true,deleted:false});
    assert.deepEqual(resolve(drop,'delete'),{ok:true,deleted:true});
    assert.throws(()=>resolve(drop,'delete'),{status:409});
    assert.deepEqual(copies().map(m=>m.title),['local rename']);
    assert.equal(wb.legacyProjects(target.id).some(p=>p.id===source.id),false);
    assert.equal(wb.deletedCopies(source.id,sibling.id).length,2);
    await sync.sync();
    assert.deepEqual(wb.deletedCopies(source.id,target.id),[]);
  }finally{await sync.close();await rm(folder,{recursive:true,force:true});}
});