import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createHub} from '../src/server.mjs';
import {Store} from '../src/storage.mjs';

async function publishV1Edit(folder,parent,deviceName,title,content){
  const op={version:1,space:parent.space,id:randomUUID(),device:randomUUID(),deviceName,
    created:new Date().toISOString(),key:parent.key,parents:[parent.id],value:{...parent.value,title,content}};
  op.checksum=createHash('sha256').update(JSON.stringify(op)).digest('hex');
  await writeFile(join(folder,'StarportMemory','changes',op.id+'.json'),JSON.stringify(op),{flag:'wx'});
  return op;
}

test('concurrent v1 files immediately block inherited project recall while preserving separately edited text and both reviewable versions',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-v1-conflict-')),dataDir=join(folder,'hub');
  const hub=createHub({dataDir,port:0,mobilePort:0,registry:{list:async()=>[]}}),s=hub.store,sync=hub.memorySync;
  try{
    const port=await hub.listen();
    const wb=s.workbench,old=s.addProject('Old directory',folder);
    const original=s.memory.create({kind:'knowledge',title:'Legacy recipe',content:'Original text.',project_id:old.id},{confirmed:true,origin:'assistant'});
    const a=wb.create({name:'Inherited'}),b=wb.create({name:'Locally edited'});
    for(const p of [a,b]){
      wb.link(old.id,p.id,'folder');
      wb.claim(old.id,p.id);
    }
    const copy=project=>s.memory.list({projectId:project.id}).items[0];
    const inherited=copy(a),initial=copy(b);
    const edited=s.memory.update(initial.id,{revision:initial.revision,title:'Local title',content:'Local body.'});
    await sync.configure({enabled:true,folder});
    const [parent]=sync.heads('memory:'+original.id);
    const first=await publishV1Edit(folder,parent,'Legacy client A','First title','First disputed body.');
    const second=await publishV1Edit(folder,parent,'Legacy client B','Second title','Second disputed body.');
    const checkReview=(p,destination,isEdited)=>{
      const [detail]=wb.memoryConflicts(old.id,p.id);
      assert.equal(detail.id,destination.id);
      assert.equal(detail.user_edited,Number(isEdited));
      assert.deepEqual(detail.versions.map(v=>v.content).sort(),[first.value.content,second.value.content]);
      assert.equal(wb.legacyProjects(p.id).find(row=>row.id===old.id).conflict_count,1);
    };
    const checkRead=(project,id,readable)=>{
      assert.equal(s.memory.eligible(project.id).some(row=>row.id===id),readable);
      assert.equal(s.memory.search({projectId:project.id}).items.some(row=>row.id===id),readable);
      assert.equal(s.memory.recall('',{projectId:project.id}).index?.some(row=>row.id===id)||false,readable);
      if(readable)assert.equal(s.memory.read([id],{projectId:project.id}).items[0].content,edited.content);
      else assert.throws(()=>s.memory.read([id],{projectId:project.id}),{status:404});
    };
    const status=await sync.sync();
    assert.equal(status.error,'');
    assert.equal(status.conflicts.find(c=>c.key===parent.key).versions.length,2);
    // No claim occurs between the sync pass and these four production recall checks.
    checkRead(a,inherited.id,false);
    checkRead(b,edited.id,true);
    checkReview(a,inherited,false);
    checkReview(b,edited,true);
    const reader=new Store(join(dataDir,'hub.sqlite'));
    try{
      assert.deepEqual(reader.memory.eligible(a.id),[]);
      assert.equal(reader.memory.eligible(b.id)[0].id,edited.id);
    }finally{reader.close();}
    const api=await fetch('http://127.0.0.1:'+port+'/api/workbench/legacy-projects/'+old.id+'?project_id='+b.id,{headers:{'X-Hub-Token':hub.token}});
    assert.equal(api.status,200);
    const review=await api.json();
    assert.equal(review.project.conflict_count,1);
    assert.equal(review.memory_conflicts[0].content,edited.content);
    assert.equal(review.memory_conflicts[0].versions.length,2);
    for(const p of [a,b])wb.claim(old.id,p.id);
    assert.equal(s.memory.get(inherited.id).status,'candidate');
    assert.deepEqual(s.memory.get(edited.id),edited);
    checkRead(a,inherited.id,false);
    checkRead(b,edited.id,true);
    checkReview(a,inherited,false);
    checkReview(b,edited,true);
    await sync.resolve(parent.key,{version:first.id,heads:[first.id,second.id]});
    assert.deepEqual(wb.memoryConflicts(old.id,b.id),[]);
    assert.deepEqual(s.memory.get(edited.id),edited);
  }finally{await hub.close();await rm(folder,{recursive:true,force:true,maxRetries:4});}
});