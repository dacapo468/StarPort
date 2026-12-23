import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/storage.mjs';
import {MemorySync} from '../src/memory-sync.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const note={kind:'preference',title:'长期偏好',content:'始终在完成后给出简短结论。'};

// This independent old client understands immutable v1 files and their causal parents only.
// It persists memory edits locally while offline and never opens the workbench stream.
class V1Peer {
  constructor(store,folder,space){
    this.store=store;this.directory=join(folder,'StarportMemory','changes');this.space=space;
    this.device=randomUUID();this.local=new Map();this.heads=new Map();this.outbox=[];
    this.store.setSetting('memory.sync',{enabled:true,folder,space});
    this.store.db.exec(`CREATE TABLE memory_sync_changes(space TEXT,id TEXT,entity TEXT,payload TEXT,published INTEGER,PRIMARY KEY(space,id));
      CREATE TABLE memory_sync_entities(space TEXT,entity TEXT,local_id TEXT,snapshot TEXT,heads TEXT,conflict INTEGER,issue TEXT,PRIMARY KEY(space,entity));`);
  }
  async pull(){
    const ops=await Promise.all((await readdir(this.directory)).map(async file=>JSON.parse(await readFile(join(this.directory,file),'utf8'))));
    const parents=new Set(ops.flatMap(op=>op.parents));
    ops.sort((a,b)=>Number(!a.key.startsWith('project:'))-Number(!b.key.startsWith('project:')));
    for(const op of ops){
      assert.equal(op.version,1);const {checksum,...data}=op;assert.equal(hash(data),checksum);
      this.store.db.prepare('INSERT OR IGNORE INTO memory_sync_changes VALUES(?,?,?,?,1)').run(this.space,op.id,op.key,JSON.stringify(op));
      if(!parents.has(op.id)&&this.heads.get(op.key)?.id===op.id){this.recordHead(op);continue;}
      if(parents.has(op.id)||this.heads.get(op.key)?.id===op.id)continue;
      if(op.key.startsWith('project:')){
        this.store.db.prepare("INSERT OR IGNORE INTO projects(id,name,workspace,created) VALUES(?,?,'',?)").run(op.key.slice(8),op.value.name,op.created);
      }else if(op.key.startsWith('memory:')){
        const old=this.local.get(op.key);
        const row=old?this.store.memory.update(old,{...op.value,revision:this.store.memory.get(old).revision}):
          this.store.memory.create(op.value,{origin:op.value.origin,confirmed:op.value.status==='confirmed'});
        this.local.set(op.key,row.id);
      }
      this.heads.set(op.key,op);
      this.recordHead(op);
    }
  }
  recordHead(op){
    this.store.db.prepare("INSERT OR REPLACE INTO memory_sync_entities VALUES(?,?,?,?,?,0,'')").run(this.space,op.key,this.local.get(op.key)||op.key.slice(8),JSON.stringify(op.value),JSON.stringify([op.id]));
  }
  edit(key,content){
    const previous=this.heads.get(key),id=this.local.get(key);
    this.store.memory.update(id,{content,revision:this.store.memory.get(id).revision});
    const op={version:1,space:this.space,id:randomUUID(),device:this.device,deviceName:'Legacy B',
      created:new Date().toISOString(),key,parents:[previous.id],value:{...previous.value,content}};
    op.checksum=hash(op);this.outbox.push(op);this.heads.set(key,op);
  }
  async publish(){
    for(const op of this.outbox)await writeFile(join(this.directory,op.id+'.json'),JSON.stringify(op),{flag:'wx'});
    this.outbox=[];
  }
}

test('malformed new and tracked local instructions leave unrelated changes publishable and recover on repair',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'wp-sync-')),s=new Store(':memory:'),peer=new Store(':memory:');
  const x=new MemorySync(s),y=new MemorySync(peer);
  t.after(async()=>{await x.close();await y.close();s.close();peer.close();await rm(folder,{recursive:true,force:true});});
  const a=s.workbench.create({name:'tracked'}),b=s.workbench.create({name:'new'});
  s.instructions.update(a.id,{revision:0,content:'valid'});
  await x.configure({enabled:true,folder});await y.configure({enabled:true,folder});
  s.instructions.update(b.id,{revision:0,content:'valid'});
  const bad='长'.repeat(12001);
  s.db.prepare('UPDATE context_instructions SET content=?').run(bad);
  const global=s.memory.create(note,{confirmed:true});
  for(let i=0;i<2;i++){
    const status=await x.sync();assert.equal(status.error,'');assert.equal(status.waiting,2);
    await y.sync();assert.equal(peer.memory.get(global.id).content,note.content);
  }
  assert.equal(peer.instructions.get(a.id).content,'valid');assert.equal(peer.instructions.get(b.id).content,'');
  s.db.prepare('UPDATE context_instructions SET content=?').run('fixed');
  assert.equal((await x.sync()).waiting,0);await y.sync();
  for(const project of [a,b])assert.equal(peer.instructions.get(project.id).content,'fixed');
});

test('v1-only offline peer publishes late legacy and global edits, then upgrades using its existing local rows',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'wp-v1-')),a=new Store(':memory:'),b=new Store(':memory:');
  const x=new MemorySync(a);let y;
  t.after(async()=>{await x.close();await y?.close();a.close();b.close();await rm(folder,{recursive:true,force:true});});
  const p=a.addProject('目录',folder),room=a.group('工作区');a.setRoomFolders(room.id,[folder]);
  const scoped=a.memory.create({...note,project_id:p.id},{confirmed:true}),global=a.memory.create(note,{confirmed:true});
  const status=await x.configure({enabled:true,folder}),old=new V1Peer(b,folder,status.space);
  await old.pull();assert.notEqual(old.local.get('memory:'+scoped.id),scoped.id);
  // A copied room retains its ID on the old device. Its local memory ID differs.
  b.db.prepare('INSERT INTO groups VALUES(?,?,?)').run(room.id,room.name,room.created);
  b.newChat({group_id:room.id,project_id:p.id});
  a.workbench.migrateRooms([room]);const target=a.workbench.list()[0];
  assert.equal(a.memory.list({projectId:target.id}).total,1);
  const globalKey='memory:'+global.id,scopedKey='memory:'+scoped.id;
  old.edit(scopedKey,'旧机离线修改了项目记忆。');old.edit(globalKey,'旧机离线修改了全局偏好。');
  await x.sync();await old.publish();await x.sync();
  assert.equal(a.memory.get(global.id).content,'旧机离线修改了全局偏好。');
  assert.ok(a.workbench.legacyProjects().some(row=>row.id===p.id));
  a.workbench.claim(p.id,target.id);
  assert.ok([...a.memory.list({projectId:target.id}).items,...a.memory.list({projectId:target.id,view:'candidate'}).items].some(row=>row.content==='旧机离线修改了项目记忆。'));
  a.memory.update(global.id,{revision:a.memory.get(global.id).revision,content:'新机回复了全局偏好。'});
  await x.sync();await old.pull();
  assert.equal(b.memory.get(old.local.get(globalKey)).content,'新机回复了全局偏好。');
  assert.equal(b.workbench.list().length,0);
  b.workbench.migrateRooms(b.rooms());
  const migratedA=a.memory.list({projectId:target.id}).items,migratedB=b.memory.list({projectId:target.id}).items;
  assert.deepEqual(migratedB.map(row=>row.id),migratedA.map(row=>row.id));
  y=new MemorySync(b);await y.configure({enabled:true,folder});
  for(let i=0;i<3;i++){await x.sync();await y.sync();}
  assert.equal(y.status().error,'');assert.deepEqual(y.status().conflicts,[]);
  const contents=store=>store.memory.list({projectId:target.id}).items.map(row=>row.content).sort();
  assert.deepEqual(contents(b),contents(a));assert.equal(b.workbench.get(target.id).name,target.name);
  const count=store=>store.db.prepare('SELECT COUNT(*) AS n FROM memory_sync_changes').get().n;
  const settled=count(a);assert.equal(count(b),settled);
  for(let i=0;i<3;i++){await x.sync();await y.sync();}
  assert.equal(count(b),settled);assert.equal(count(a),settled);
});

test('a real concurrent project-policy conflict requires review; synced manual edits protect assistant-created text',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'wp-review-')),a=new Store(':memory:'),b=new Store(':memory:');
  const x=new MemorySync(a),y=new MemorySync(b);
  t.after(async()=>{await x.close();await y.close();a.close();b.close();await rm(folder,{recursive:true,force:true});});
  const p=a.workbench.create({name:'项目'}),chat=a.newChat({project_id:p.id,project_bound:1,world_visible:0});
  const source=a.memory.create({...note,project_id:p.id},{origin:'assistant',confirmed:true});
  await x.configure({enabled:true,folder});await y.configure({enabled:true,folder});
  b.memory.update(source.id,{revision:b.memory.get(source.id).revision,content:'由用户在另一台电脑编辑正文'});
  a.workbench.update(p.id,{name:'新项目名'});b.workbench.update(p.id,{manual_review:true});
  await x.sync();await y.sync();await x.sync();
  assert.equal(a.memory.get(source.id).user_edited,1);
  assert.equal(a.workbench.get(p.id).manual_review,false);assert.equal(x.blockedProjectReview(p.id),true);
  const user=a.message(chat.id,'user','codex','这个项目今后使用统一的坐标系。');
  const saved=[],row=a.memory.propose(chat,{kind:'knowledge',title:'坐标系',scope:'project',content:user.content,evidence:user.content},[user],id=>saved.push(id));
  assert.equal(row.status,'confirmed');assert.deepEqual(saved,[row.id]);
  const conflict=x.status().conflicts.find(row=>row.key==='project:'+p.id);
  const keep=conflict.versions.find(op=>!op.value.manual_review);
  await x.resolve(conflict.key,{version:keep.id,heads:conflict.versions.map(op=>op.id)});
  assert.equal(x.blockedProjectReview(p.id),false);
  // A project proposal still held for review by an earlier version on the other computer.
  const held=b.memory.create({kind:'knowledge',title:'旧版候选',content:'旧版电脑提出的项目记忆',project_id:p.id},{origin:'assistant'});
  const global=b.memory.create({kind:'preference',title:'全局候选',content:'仍需确认的偏好'},{origin:'assistant'});
  b.memory.settleProjectCandidates=()=>0;
  await y.sync();await x.sync();
  assert.equal(a.memory.get(held.id).status,'confirmed');assert.equal(a.memory.get(global.id).status,'candidate');
  await y.sync();
  assert.equal(b.memory.get(held.id).status,'confirmed');assert.deepEqual(x.status().conflicts,[]);assert.deepEqual(y.status().conflicts,[]);
});
