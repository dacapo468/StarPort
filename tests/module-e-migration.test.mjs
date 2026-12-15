import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/storage.mjs';
import { MemorySync } from '../src/memory-sync.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'starport-legacy-migration-'));
  const store=new Store(join(dir,'test.sqlite'));
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {store,dir};
}
const input=(project_id,title,content)=>({project_id,kind:'knowledge',title,content});
const copies=(s,id,view='confirmed')=>s.memory.list({projectId:id,view}).items;
const marker=(s,source,mem,id)=>s.db.prepare('SELECT new_memory_id FROM legacy_memory_copies WHERE old_project_id=? AND old_memory_id=? AND new_project_id=?').get(source,mem,id).new_memory_id;
const getHash=(...values)=>createHash('sha256').update(JSON.stringify(values)).digest('hex');

test('two old scopes sharing content keep explicit source mappings and cannot replace a different target',t=>{
  const {store:s,dir}=fixture(t),a=s.addProject('A',join(dir,'a')),b=s.addProject('B',join(dir,'b')),room=s.group('Both');
  s.setRoomFolders(room.id,[a.workspace,b.workspace]);
  const original=s.memory.create(input(a.id,'A title','shared'),{confirmed:true});
  const other=s.memory.create(input(b.id,'B title','shared'),{confirmed:true});
  s.db.prepare("UPDATE shared_memories SET created='1999' WHERE id=?").run(original.id);
  const change=s.memory.create({...input(b.id,'B update','replacement'),supersedes:other.id});
  const sync=new MemorySync(s);
  sync.rememberCandidate(change);
  s.workbench.migrateRooms([room]);
  const id=s.workbench.migratedRoomId(room.id),[base]=copies(s,id),[candidate]=copies(s,id,'candidate');
  assert.equal(base.title,'A title');
  assert.equal(marker(s,a.id,original.id,id),base.id);
  assert.equal(marker(s,b.id,other.id,id),base.id);
  assert.equal(candidate.supersedes,null);
  assert.equal(candidate.target_revision,null);
  assert.equal(s.db.prepare('SELECT hash FROM memory_sync_candidate_bases WHERE id=?').get(candidate.id),undefined);
  s.memory.update(candidate.id,{revision:candidate.revision,confirm:true});
  assert.equal(s.memory.get(base.id).title,'A title');
  assert.equal(copies(s,id).length,2);
});

test('candidate baseline is re-scoped only when the source baseline matches; conflict copies require review',t=>{
  const {store:s,dir}=fixture(t),old=s.addProject('old',dir),p=s.workbench.create({name:'new'});
  const sync=new MemorySync(s),space=randomUUID();
  s.setSetting('memory.sync',{enabled:false,space});
  const target=s.memory.create(input(old.id,'title','old text'),{confirmed:true});
  const valid=s.memory.create({...input(old.id,'valid','valid edit'),supersedes:target.id,target_revision:target.revision});
  const stale=s.memory.create({...input(old.id,'stale','stale edit'),supersedes:target.id,target_revision:target.revision});
  s.db.prepare('UPDATE memory_sync_candidate_bases SET hash=? WHERE id=?').run('0'.repeat(64),stale.id);
  const conflicted=s.memory.create(input(old.id,'conflict','two versions'),{confirmed:true});
  sync.save('memory:'+randomUUID(),conflicted.id,null,[],true,'conflict');
  s.memorySync=null; // Startup upgrades run before the synchronizer exists.
  s.workbench.claim(old.id,p.id);
  const base=s.memory.get(marker(s,old.id,target.id,p.id));
  const validCopy=s.memory.get(marker(s,old.id,valid.id,p.id)),badCopy=s.memory.get(marker(s,old.id,stale.id,p.id));
  assert.equal(validCopy.supersedes,base.id);
  assert.equal(validCopy.target_revision,base.revision);
  assert.equal(s.db.prepare('SELECT hash FROM memory_sync_candidate_bases WHERE id=?').get(validCopy.id).hash,getHash(base.kind,base.title,base.content,p.id));
  assert.equal(badCopy.supersedes,null);
  assert.equal(s.memory.get(marker(s,old.id,conflicted.id,p.id)).status,'candidate');
  assert.ok(!s.memory.eligible(p.id).some(row=>row.content==='two versions'));
});

test('shared folder copy keeps cross-project sources as plain titles; overflow stays readable without invalidating backups',t=>{
  const {store:s,dir}=fixture(t),a=s.addProject('alpha',join(dir,'a')),b=s.addProject('beta',join(dir,'b'));
  const roomA=s.group('A'),roomB=s.group('B');
  s.setRoomFolders(roomA.id,[a.workspace,b.workspace]);s.setRoomFolders(roomB.id,[a.workspace,b.workspace]);
  const chat=s.newChat({group_id:roomA.id,project_id:a.id,title:'Original chat',workspace:a.workspace});
  const message=s.message(chat.id,'user','codex','memory source');
  const m=s.memory.create(input(a.id,'note','same folder'),{confirmed:true,source:{chat,message}});
  const long='A'.repeat(10000),more='B'.repeat(5000);
  s.instructions.update(a.id,{revision:0,content:long});
  s.instructions.update(b.id,{revision:0,content:more});
  s.workbench.migrateRooms([roomA,roomB]);
  const idA=s.workbench.migratedRoomId(roomA.id),idB=s.workbench.migratedRoomId(roomB.id);
  const local=s.memory.get(marker(s,a.id,m.id,idA)),remote=s.memory.get(marker(s,a.id,m.id,idB));
  assert.equal(local.source_chat,chat.id);assert.equal(local.source_message,message.id);
  assert.equal(remote.source_chat,null);assert.equal(remote.source_message,null);assert.equal(remote.source_title,'Original chat');
  const stored=s.instructions.get(idA),sources=s.workbench.requirementSources(idA);
  assert.ok(stored.content.length<=12000);
  assert.ok([long,more].every(text=>stored.content.includes(text)||sources.some(row=>row.content===text)));
  assert.ok(s.instructions.export().items.every(row=>row.content.length<=12000));
  const additional=s.addProject('third',join(dir,'third'));
  s.instructions.update(additional.id,{revision:0,content:'C'.repeat(12000)});
  s.workbench.claim(additional.id,idA);
  assert.ok(s.workbench.requirementSources(idA).some(item=>item.content==='C'.repeat(12000)));
});

test('new legacy rows and changed sources reappear after claiming; edited destination content survives',t=>{
  const {store:s,dir}=fixture(t),old=s.addProject('old',dir),p=s.workbench.create({name:'new'});
  const m=s.memory.create(input(old.id,'first','version 1'),{confirmed:true});
  s.workbench.claim(old.id,p.id);
  const firstId=marker(s,old.id,m.id,p.id);
  assert.equal(s.workbench.legacyProjects().length,0);
  s.memory.update(m.id,{revision:1,content:'version 2'});
  s.memory.create(input(old.id,'later','another'),{confirmed:true});
  s.instructions.update(old.id,{revision:0,content:'later requirements'});
  assert.equal(s.workbench.legacyProjects()[0].confirmed_count,2);
  s.workbench.claim(old.id,p.id);
  assert.equal(s.memory.get(firstId).content,'version 2');
  assert.equal(s.workbench.legacyProjects().length,0);
  const userEdit=s.memory.update(firstId,{revision:s.memory.get(firstId).revision,content:'my edit'});
  s.memory.update(m.id,{revision:s.memory.get(m.id).revision,content:'version 3'});
  s.workbench.claim(old.id,p.id);
  assert.equal(s.memory.get(userEdit.id).content,'my edit');
  assert.equal(copies(s,p.id,'candidate')[0].content,'version 3');
});

test('an import batch copies only its explicitly supplied source projects, memories and requirements',t=>{
  const {store:s,dir}=fixture(t),old=s.addProject('local other',dir),imported=s.addProject('imported',join(dir,'imported'));
  const outside=s.memory.create(input(old.id,'local','local private'),{confirmed:true});
  const inside=s.memory.create(input(imported.id,'imported','allowed'),{confirmed:true});
  s.memory.create(input(imported.id,'not imported','hidden'),{confirmed:true});
  s.instructions.update(imported.id,{revision:0,content:'excluded requirements'});
  const room=s.group('imported room');s.setRoomFolders(room.id,[dir,imported.workspace]);
  s.workbench.migrateRooms([room],{projectIds:new Set([imported.id]),memoryIds:new Set([inside.id,outside.id]),chatIds:new Set(),groupChats:new Map(),groupProjects:new Map(),requirementScopes:new Set()});
  const id=s.workbench.migratedRoomId(room.id);
  assert.deepEqual(copies(s,id).map(row=>row.content),['allowed']);
  assert.equal(s.instructions.get(id).content,'');
  assert.equal(s.db.prepare('SELECT old_project_id FROM legacy_project_links WHERE new_project_id=?').get(id).old_project_id,imported.id);
});

test('an already-upgraded store archives complete oversized active and pending rules once, including UTF-16 boundaries',t=>{
  const dir=mkdtempSync(join(tmpdir(),'starport-old-rules-')),file=join(dir,'test.sqlite');
  let s=new Store(file);
  t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true});});
  const p=s.workbench.create({name:'existing project'});
  const active='A'.repeat(9000)+'\n\n'+'B'.repeat(6000);
  const pending='🌠'.repeat(6001);
  s.db.prepare('INSERT INTO context_instructions VALUES(?,?,?,?,?)').run('project:'+p.id,active,7,pending,'2026-01-01');
  s.db.exec('DROP TABLE legacy_requirement_history');
  assert.equal(s.setting('workbench.legacyLedger'),true);
  s.close();s=new Store(file);
  const repaired=s.instructions.get(p.id);
  assert.equal(repaired.content,'A'.repeat(9000));
  assert.equal(repaired.pending_content,'');
  assert.equal(repaired.revision,8);
  const history=s.workbench.requirementSources(p.id);
  assert.deepEqual(history.map(r=>[r.content,r.pending_content]),[[active,pending]]);
  s.close();s=new Store(file);
  assert.deepEqual(s.workbench.requirementSources(p.id),history);
  assert.equal(s.instructions.get(p.id).revision,8);

  // A running installation might receive an oversized value before a claim.
  // Updating only its pending field must still repair both fields in one transaction.
  const incoming=s.addProject('late source',dir);
  s.db.prepare('INSERT INTO context_instructions VALUES(?,?,?,?,?)').run('project:'+incoming.id,'',1,'new draft','2026-01-02');
  const later=active+'\n\nlate';
  s.db.prepare('UPDATE context_instructions SET content=? WHERE scope=?').run(later,'project:'+p.id);
  s.workbench.claim(incoming.id,p.id);
  assert.equal(s.instructions.get(p.id).content,'A'.repeat(9000));
  assert.equal(s.instructions.get(p.id).pending_content,'new draft');
  assert.ok(s.workbench.requirementSources(p.id).some(row=>row.content===later));
});

test('saving unchanged text on a destination protects it from later legacy edits',t=>{
  const {store:s,dir}=fixture(t),old=s.addProject('legacy',dir),p=s.workbench.create({name:'workbench'});
  const item=s.memory.create(input(old.id,'note','old text'),{confirmed:true,origin:'assistant'});
  s.workbench.claim(old.id,p.id);
  const first=s.memory.get(marker(s,old.id,item.id,p.id));
  const edited=s.memory.update(first.id,{content:first.content,revision:first.revision});
  assert.equal(edited.user_edited,1);
  s.memory.update(item.id,{content:'late text',revision:item.revision});
  s.workbench.claim(old.id,p.id);
  assert.equal(s.memory.get(first.id).content,'old text');
  assert.equal(s.memory.get(first.id).revision,edited.revision);
  assert.equal(copies(s,p.id,'candidate')[0].content,'late text');
});
