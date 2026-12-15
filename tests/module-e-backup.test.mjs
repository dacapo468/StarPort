import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { createHub } from '../src/server.mjs';

const memo=(content,project_id)=>({kind:'goal',title:content,content,project_id});
function temporary(t){
  const dir=mkdtempSync(join(tmpdir(),'module-e-backup-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}

test('v4 restores global companions, direct gears, scope provenance and all folder modes while requiring review',async t=>{
  const dir=temporary(t),hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'source'),registry:{list:async()=>[]}});
  const restored=new Store(join(dir,'restore','db.sqlite'));
  try{
    const s=hub.store,project=s.workbench.create({name:'workbench',manual_review:true,workspace:'',workspaces:[dir]});
    const old=s.addProject('legacy',dir);
    s.memory.create(memo('existing memory',old.id),{confirmed:true});
    s.instructions.update(old.id,{revision:0,content:'legacy rules'});
    s.workbench.claim(old.id,project.id);
    const rejected=s.memory.create(memo('rejected memory',project.id));s.memory.remove(rejected.id,rejected.revision);
    const partner=hub.workflows.createCompanion({name:'Reviewer',provider:'codex',model:'local'});
    hub.workflows.updateCompanion(partner.id,{callTargets:[partner.id]});
    hub.workflows.addMember(project.id,partner.id);
    hub.workflows.rememberDirectGear(project.id,partner.id,partner.gears[0].id);
    s.newChat({title:'inherit',project_id:project.id,project_bound:1,world_visible:0,follow_project:1,workspace:'',workspaces:[dir]});
    s.newChat({title:'override',project_id:project.id,project_bound:1,world_visible:0,follow_project:0,workspace:'',workspaces:[dir]});
    const full='旧要求'.repeat(5000),pending='待核对'.repeat(6000);
    s.db.prepare('INSERT INTO legacy_requirement_history VALUES(?,?,?,?,?)').run('historical',project.id,full,pending,'2025');
    const data=s.export();
    assert.equal(data.version,4);
    for(const field of ['projectCompanions','projectDirectGears','rejectedMemoryHashes','legacyProjectLinks'])assert.equal(data[field].length,1,field);
    restored.import({...data, projectCalls:[{group_id:project.id,caller_id:'main',callee_id:partner.id}],roomCalls:{[project.id]:{main:[partner.id]}}});
    const again=restored.export();
    for(const field of ['projectCompanions','projectDirectGears','rejectedMemoryHashes','legacyProjectLinks'])assert.deepEqual(again[field],data[field],field);
    assert.deepEqual(again.chats.map(c=>[c.title,c.folder_mode,c.extra_folders,c.workspace]).sort(),[['inherit','inherit',[dir],''],['override','override',[dir],'']]);
    assert.equal(restored.workbench.get(project.id).manual_review,true);
    assert.deepEqual(again.legacyRequirementHistory.map(r=>[r.new_project_id,r.content,r.pending_content]),[[project.id,full,pending]]);
    assert.equal(restored.instructions.get(project.id).content,'');
    assert.equal(restored.instructions.get(project.id).pending_content,'legacy rules');
    assert.equal(restored.memory.list({view:'confirmed',projectId:project.id}).total,0);
    assert.equal(restored.memory.list({view:'candidate',projectId:project.id}).total,1);
    assert.equal(restored.memory.create(memo('rejected memory',project.id),{respectRejection:true}),null);
    assert.deepEqual(restored.workbench.legacyProjects(),[]);
    const before=restored.export();
    assert.equal(Object.hasOwn(again,'projectCalls'),false);
    assert.equal(restored.db.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('room_calls','project_calls')").get(),undefined);
    const broken=structuredClone(data);broken.projectDirectGears[0].companion_id='unlisted';
    assert.throws(()=>restored.import(broken));
    assert.deepEqual(restored.export().workbenchProjects,before.workbenchProjects);
  }finally{restored.close();await hub.close();}
});

for(const version of [1,2])test('v'+version+' restores into a populated store without importing local-only records from identical directories',t=>{
  const dir=temporary(t),s=new Store(join(dir,'db.sqlite'));
  try{
    const local=s.addProject('local',dir);
    s.memory.create(memo('local only',local.id),{confirmed:true});
    s.instructions.update(local.id,{revision:0,content:'local only rules'});
    const foreign=local.id;
    const data={format:'harness-hub',version,groups:[{id:'foreign-room',name:'imported',workspaces:[dir]}],
      projects:[{id:foreign,name:'foreign project',workspace:dir,group_id:'foreign-room'}],
      chats:[{id:'foreign-chat',title:'imported',provider:'codex',workspace:dir,group_id:'foreign-room',project_id:foreign}],messages:[],
      sharedMemory:{version:1,items:[{...memo('arrived',foreign),id:'foreign-memory',status:'confirmed'}]},
      contextInstructions:{version:1,items:[{scope:'project:'+foreign,content:'foreign rules'}]}};
    s.import(data);
    assert.equal(s.projects().length,2);
    const p=s.workbench.list()[0];
    assert.deepEqual(s.memory.list({projectId:p.id,view:'candidate'}).items.map(r=>r.content),['arrived']);
    assert.equal(s.memory.list({projectId:p.id}).total,0);
    assert.equal(s.instructions.get(p.id).content,'');
    assert.equal(s.instructions.get(p.id).pending_content,'foreign rules');
    assert.equal(s.instructions.get(local.id).content,'local only rules');
    assert.equal(s.memory.list({projectId:local.id}).items[0].content,'local only');
    assert.equal(s.memory.list({projectId:local.id,view:'candidate'}).total,0);
    assert.notEqual(s.db.prepare('SELECT old_project_id FROM legacy_project_links WHERE new_project_id=?').get(p.id).old_project_id,local.id);
  }finally{s.close();}
});

test('before any migration writes, VACUUM captures the exact legacy schema, including committed WAL data, only once',t=>{
  const dir=temporary(t),file=join(dir,'legacy.sqlite');
  const old=new DatabaseSync(file);
  old.exec("PRAGMA journal_mode=WAL; CREATE TABLE groups(id TEXT PRIMARY KEY,name TEXT NOT NULL,created TEXT NOT NULL); INSERT INTO groups VALUES('planet','before','2024')");
  let s;
  try{
    s=new Store(file);
    const files=readdirSync(join(dir,'db-backups')).filter(f=>f.startsWith('hub-before-module-e-'));
    assert.equal(files.length,1);
    const snapshot=new DatabaseSync(join(dir,'db-backups',files[0]),{readOnly:true});
    try{
      assert.equal(snapshot.prepare('PRAGMA quick_check').get().quick_check,'ok');
      assert.deepEqual(snapshot.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name),['groups']);
      assert.equal(snapshot.prepare('SELECT name FROM groups').get().name,'before');
    }finally{snapshot.close();}
    s.close();s=new Store(file);
    assert.equal(readdirSync(join(dir,'db-backups')).filter(f=>f.startsWith('hub-before-module-e-')).length,1);
  }finally{s?.close();old.close();}
});

test('a failed migration backup leaves the legacy schema and values intact',t=>{
  const dir=temporary(t),file=join(dir,'legacy.sqlite');
  const db=new DatabaseSync(file);
  try{
    db.exec("CREATE TABLE groups(id TEXT PRIMARY KEY,name TEXT,created TEXT); INSERT INTO groups VALUES('keep','untouched','')");
    writeFileSync(join(dir,'db-backups'),'occupied');
    assert.throws(()=>new Store(file));
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name),['groups']);
    assert.equal(db.prepare('SELECT name FROM groups').get().name,'untouched');
  }finally{db.close();}
});

for(const hasContent of [false,true])test('HTTP import skips directory discovery, including unrelated local chats, with '+(hasContent?'stored':'no')+' legacy memories or requirements',async t=>{
  const dir=temporary(t),hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),registry:{list:async()=>[]}});
  try{
    const url='http://127.0.0.1:'+await hub.listen()+'/api/import',s=hub.store;
    const declared=join(dir,'declared'),working=join(dir,'working'),untouched=join(dir,'untouched');
    for(const path of [declared,working,untouched])mkdirSync(path);
    const local=s.addProject('local',working);
    s.memory.create(memo('private local fact',local.id),{confirmed:true});
    s.instructions.update(local.id,{revision:0,content:'private local rule'});
    s.newChat({workspace:untouched},{discoverProject:false});
    const data={format:'harness-hub',version:2,groups:[{id:'g',name:'foreign'}],projects:[{id:'p',name:'old p',workspace:declared}],
      chats:[{id:'c',group_id:'g',project_id:'p',workspace:working,title:'chat',provider:'codex'}],messages:[],
      ...(hasContent?{sharedMemory:{version:1,items:[{...memo('foreign fact','p'),id:'m',status:'confirmed'}]},
        contextInstructions:{version:1,items:[{scope:'project:p',content:'foreign rule'}]}}:{})};
    if(hasContent){
      data.projects.push({id:'historical',name:'prior directory',workspace:join(dir,'previous')});
      data.messages.push({id:'source-message',chat_id:'c',role:'user',content:'earlier decision',status:'complete'});
      data.sharedMemory.items.push({...memo('earlier decision','historical'),id:'prior-memory',status:'confirmed',source_chat:'c',source_message:'source-message'});
    }
    const response=await fetch(url,{method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
    assert.equal(response.status,200,await response.text());
    const p=s.workbench.list()[0],chat=s.list('workbench').chats[0];
    assert.equal(chat.project_id,p.id);assert.equal(chat.workspace,working);
    const links=s.db.prepare('SELECT old_project_id FROM legacy_project_links WHERE new_project_id=?').all(p.id);
    assert.deepEqual(links.map(link=>s.project(link.old_project_id).name).sort(),hasContent?['old p','prior directory']:['old p']);
    const imported=s.memory.list({view:'candidate',projectId:p.id}).items;
    assert.deepEqual(imported.map(r=>r.content).sort(),hasContent?['earlier decision','foreign fact']:[]);
    if(hasContent){
      const evidence=imported.find(row=>row.content==='earlier decision');
      assert.equal(evidence.source_chat,chat.id);
      assert.equal(s.messageById(chat.id,evidence.source_message).content,'earlier decision');
    }
    assert.equal(s.instructions.get(p.id).pending_content,hasContent?'foreign rule':null);
    for(const path of [working,declared,untouched])assert.equal(existsSync(join(path,'.starport')),false);
  }finally{await hub.close();}
});
test('v3 scopes rejected hashes to the imported project when its original ID is already in use',t=>{
  const dir=temporary(t),source=new Store(join(dir,'source.sqlite')),host=new Store(join(dir,'host.sqlite')),copy=new Store(join(dir,'copy.sqlite'));
  try{
    const p=source.workbench.create({name:'foreign'});
    const rejection=source.memory.create(memo('same text',p.id));
    source.memory.remove(rejection.id,rejection.revision);
    host.workbench.create({name:'local'},p.id);
    host.import(source.export());
    const imported=host.workbench.list().find(row=>row.name==='foreign').id;
    for(const db of [host,copy]){
      if(db===copy)db.import(host.export());
      assert.equal(db.memory.wasRejected(p.id,'same text'),false);
      assert.equal(db.memory.wasRejected(imported,'same text'),true);
      assert.equal(db.memory.wasRejected(null,'same text'),false);
    }
  }finally{source.close();host.close();copy.close();}
});

test('v3 backup update candidates survive two restores, require both approvals and reject a changed baseline',t=>{
  const dir=temporary(t),source=new Store(join(dir,'source.sqlite')),first=new Store(join(dir,'first.sqlite')),second=new Store(join(dir,'second.sqlite'));
  try{
    const p=source.workbench.create({name:'Project'});
    for(const name of ['current','already stale','edited at approval']){
      const base=source.memory.create(memo(name,p.id),{confirmed:true});
      source.memory.create({...memo(name+' replacement',p.id),supersedes:base.id,target_revision:base.revision});
      if(name==='already stale')source.memory.update(base.id,{revision:base.revision,title:'changed on source'});
    }
    const file=source.export();file.sharedMemory.items.reverse();
    first.import(file);second.import(first.export());
    const rows=second.memory.list({projectId:p.id,view:'candidate'}).items;
    for(const name of ['current','already stale','edited at approval']){
      const base=rows.find(r=>r.content===name),update=rows.find(r=>r.content===name+' replacement');
      assert.equal(update.supersedes,base.id);
      let reviewedRevision=base.revision;
      const approve=()=>second.memory.update(update.id,{revision:update.revision,confirm:true,base_revision:reviewedRevision});
      assert.throws(approve,e=>e.status===409);
      second.memory.update(base.id,{revision:base.revision,confirm:true,...name==='edited at approval'?{content:'locally amended'}:{}});
      if(name==='current'){
        reviewedRevision=second.memory.get(base.id).revision;
        const accepted=approve();
        assert.equal(accepted.id,base.id);assert.equal(accepted.content,'current replacement');
      }else{
        assert.throws(approve,e=>e.status===409);
        assert.equal(second.memory.get(update.id).status,'candidate');
      }
    }
  }finally{source.close();first.close();second.close();}
});

test('v3 candidate references cannot bind an existing local row or a different scope',t=>{
  const dir=temporary(t),source=new Store(join(dir,'source.sqlite')),restored=new Store(join(dir,'restored.sqlite'));
  try{
    const global=source.memory.create(memo('existing',null),{confirmed:true});
    source.memory.create({...memo('replacement',null),supersedes:global.id});
    const p=source.workbench.create({name:'Other'});
    const other=source.memory.create(memo('separate',p.id),{confirmed:true});
    const unrelated=source.memory.create(memo('out of scope',null));
    const local=restored.memory.create(memo('existing',null),{confirmed:true});
    const backup=source.export(),forged=backup.sharedMemory.items.find(r=>r.id===unrelated.id);
    forged.supersedes=other.id;forged.target_revision=other.revision;
    restored.import(backup);
    for(const row of restored.memory.list({view:'candidate',projectId:null}).items){
      assert.equal(row.supersedes,null);assert.equal(row.target_revision,null);
    }
    assert.equal(restored.memory.get(local.id).revision,local.revision);
    assert.equal(restored.memory.get(local.id).status,'confirmed');
  }finally{source.close();restored.close();}
});
