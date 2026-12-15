import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Store} from '../src/storage.mjs';
import {MemorySync} from '../src/memory-sync.mjs';

test('an offline independent memory survives a colliding remote derived v2 copy in the same project',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-v2-id-collision-'));
  const a=new Store(':memory:'),b=new Store(':memory:'),x=new MemorySync(a),y=new MemorySync(b);
  try{
    const old=a.addProject('Legacy',''),project=a.workbench.create({name:'Shared project'});
    await x.configure({enabled:true,folder});await y.configure({enabled:true,folder});
    const note={kind:'knowledge',title:'Procedure',content:'Store the result locally.'};
    // No polling between creating this local row and receiving the project copy.
    const local=b.memory.create({...note,project_id:project.id},{confirmed:true,origin:'assistant'});
    assert.equal(y.state('memory:'+local.id),undefined);
    const original=a.memory.create({...note,project_id:old.id},{confirmed:true,origin:'assistant'});
    a.workbench.claim(old.id,project.id);
    const [copy]=a.memory.list({projectId:project.id}).items;
    assert.notEqual(copy.id,local.id);
    assert.equal((await x.sync()).error,'');
    assert.equal((await y.sync()).error,'');
    const state=y.state('memory:'+copy.id);
    assert.equal(state.conflict,1);
    assert.equal(state.local_id,copy.id);
    assert.equal(y.state('memory:'+local.id).local_id,local.id);
    const meta=b.db.prepare('SELECT * FROM memory_sync_copy_sources WHERE source_entity=?').get(original.id);
    assert.equal(meta.copy_entity,copy.id);
    assert.deepEqual(b.memory.get(local.id),local);
    assert.equal(b.memory.read([local.id],{projectId:project.id}).items[0].content,note.content);
    // Retrying the blocked copy cannot rebind it to the independent row.
    await y.sync();await x.sync();await y.sync();
    assert.equal(y.state('memory:'+copy.id).local_id,copy.id);
    assert.equal(y.state('memory:'+copy.id).conflict,1);
    assert.equal(b.memory.eligible(project.id).some(row=>row.id===local.id),true);
  }finally{await x.close();await y.close();a.close();b.close();await rm(folder,{recursive:true,force:true});}
});