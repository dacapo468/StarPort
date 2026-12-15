import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { Store } from '../src/storage.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'starport-rule-merge-'));
  const store=new Store(join(dir,'hub.sqlite'));
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const source=name=>store.addProject(name,join(dir,name)).id;
  const project=store.workbench.create({name:'Destination'}).id;
  return {store,source,project};
}
const setRule=(s,id,content)=>s.instructions.update(id,{revision:s.instructions.get(id).revision,content});
const value=(s,id)=>s.instructions.get(id).content;
const deltas=(s,id)=>s.workbench.requirementSources(id).filter(r=>r.kind==='change');

test('replacement and clearing act on exactly one source, including identical source and intrinsic texts',t=>{
  const {store:s,project:id,source}=fixture(t);
  const a=source('A'),b=source('B'),c=source('C');
  setRule(s,id,'Local text.');
  for(const [origin,content] of [[a,'Use A.'],[b,'Use A.'],[c,'Local text.']]){
    setRule(s,origin,content);s.workbench.claim(origin,id);
  }
  assert.equal(value(s,id),'Local text.\n\nUse A.');
  setRule(s,a,'Do not use A.');s.workbench.claim(a,id);
  assert.equal(value(s,id),'Local text.\n\nDo not use A.\n\nUse A.');
  setRule(s,b,'');s.workbench.claim(b,id);
  assert.equal(value(s,id),'Local text.\n\nDo not use A.');
  setRule(s,a,'');s.workbench.claim(a,id);
  setRule(s,c,'');s.workbench.claim(c,id);
  assert.equal(value(s,id),'Local text.');
  assert.equal(deltas(s,id).length,0);
  assert.equal(s.workbench.legacyProjects().length,0);
});

test('manual fork remains active until explicit review; stale destination and incoming revisions are rejected',t=>{
  const {store:s,project:id,source}=fixture(t);const old=source('old');
  setRule(s,old,'Use A.');s.workbench.claim(old,id);
  setRule(s,id,'Manually revised.');
  setRule(s,old,'Do not use A.');s.workbench.claim(old,id);
  const [first]=deltas(s,id);
  assert.equal(first.previous_content,'Use A.');assert.equal(first.content,'Do not use A.');
  assert.equal(value(s,id),'Manually revised.');
  const decision={decision:'keep',revision:s.instructions.get(id).revision,change_hash:first.change_hash};
  setRule(s,old,'');assert.throws(()=>s.workbench.resolveRequirementChange(id,old,decision),e=>e.status===409);
  s.workbench.claim(old,id);
  const [cleared]=deltas(s,id);assert.equal(cleared.previous_content,'Use A.');assert.equal(cleared.content,'');
  assert.throws(()=>s.workbench.resolveRequirementChange(id,old,decision),e=>e.status===409);
  setRule(s,id,'Second manual edit.');
  assert.throws(()=>s.workbench.resolveRequirementChange(id,old,{...decision,change_hash:cleared.change_hash}),e=>e.status===409);
  s.workbench.resolveRequirementChange(id,old,{...decision,revision:s.instructions.get(id).revision,change_hash:cleared.change_hash});
  assert.equal(value(s,id),'Second manual edit.');assert.equal(deltas(s,id).length,0);
  setRule(s,old,'New shared policy.');s.workbench.claim(old,id);
  const delta=deltas(s,id)[0];
  s.workbench.resolveRequirementChange(id,old,{decision:'merge',revision:s.instructions.get(id).revision,change_hash:delta.change_hash,content:'New shared policy.'});
  setRule(s,old,'Third version.');s.workbench.claim(old,id);
  assert.equal(value(s,id),'Third version.');assert.equal(deltas(s,id).length,0);
});

test('previous E databases replace fully reconstructed source rules and preserve ambiguous manual documents',t=>{
  const {store:s,project:id,source}=fixture(t);const old=source('old');
  setRule(s,old,'Use A.');s.workbench.claim(old,id);
  s.db.prepare('DELETE FROM legacy_requirement_merges WHERE new_project_id=?').run(id);
  setRule(s,old,'Do not use A.');s.workbench.claim(old,id);
  assert.equal(value(s,id),'Do not use A.');
  s.db.prepare('DELETE FROM legacy_requirement_merges WHERE new_project_id=?').run(id);
  setRule(s,id,'My own document.\n\nDo not use A.');
  setRule(s,old,'');s.workbench.claim(old,id);
  assert.equal(value(s,id),'My own document.\n\nDo not use A.');
  assert.equal(deltas(s,id)[0].previous_content,'Do not use A.');
});

test('v3 round-trip preserves reviewable old and new versions while keeping restored active rules pending',t=>{
  const {store:s,project:id,source}=fixture(t);const old=source('from');
  setRule(s,old,'Use A.');s.workbench.claim(old,id);
  setRule(s,id,'Custom policy.');setRule(s,old,'');s.workbench.claim(old,id);
  const dir=mkdtempSync(join(tmpdir(),'starport-rule-restore-')),r=new Store(join(dir,'backup.sqlite'));
  t.after(()=>{r.close();rmSync(dir,{recursive:true,force:true});});
  r.import(s.export());
  const restored=r.workbench.list().find(p=>p.name==='Destination').id,original=r.projects().find(p=>p.name==='from').id;
  const [delta]=deltas(r,restored);
  assert.equal(delta.old_project_id,original);assert.equal(delta.previous_content,'Use A.');assert.equal(delta.content,'');
  assert.equal(r.instructions.get(restored).content,'');assert.equal(r.instructions.get(restored).pending_content,'Custom policy.');
  r.workbench.resolveRequirementChange(restored,original,{decision:'keep',revision:r.instructions.get(restored).revision,change_hash:delta.change_hash});
  assert.equal(r.instructions.get(restored).content,'');assert.equal(r.instructions.get(restored).pending_content,'Custom policy.');
  assert.deepEqual(deltas(r,restored),[]);
});

test('pending-only source revisions replace or remove only their restored contribution',t=>{
  const {store:s,project:id,source}=fixture(t),a=source('A'),b=source('B');
  setRule(s,id,'Local');setRule(s,a,'Use A.');setRule(s,b,'Use B.');
  s.workbench.claim(a,id);s.workbench.claim(b,id);
  const r=new Store(':memory:');t.after(()=>r.close());
  r.import(s.export());
  const target=r.workbench.list()[0].id,old=r.projects().find(p=>p.name==='A').id;
  assert.equal(r.instructions.get(target).pending_content,'Local\n\nUse A.\n\nUse B.');
  r.db.prepare('UPDATE context_instructions SET pending_content=?,revision=revision+1 WHERE scope=?').run('Do not use A.','project:'+old);
  r.workbench.claim(old,target);
  assert.equal(value(r,target),'');
  assert.equal(r.instructions.get(target).pending_content,'Local\n\nDo not use A.\n\nUse B.');
  r.db.prepare('UPDATE context_instructions SET pending_content=NULL,revision=revision+1 WHERE scope=?').run('project:'+old);
  r.workbench.claim(old,target);
  assert.equal(r.instructions.get(target).pending_content,'Local\n\nUse B.');
  assert.equal(deltas(r,target).length,0);
});
