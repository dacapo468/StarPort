import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHub } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';
import { contextToolHost } from '../src/context-tools.mjs';
import { Workflows } from '../src/workflows.mjs';

const sandbox=t=>{
  const dir=mkdtempSync(join(tmpdir(),'starport-project-scopes-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
};
const history=['starport_history_search','starport_history_read'];
const workflow={name:'旧模板工作流',stages:[{id:'first',name:'核对',positions:[{id:'check',name:'核对',task:'核对内容'}]}]};

test('history tools share the visible project or standalone scope and ignore legacy scene IDs',async()=>{
  const store=new Store(':memory:');
  try{
    const oldGroup=store.group('legacy');
    const first=store.workbench.create({name:'A'}),second=store.workbench.create({name:'B'});
    const chat=(project,group=null)=>store.newChat({project_id:project?.id||null,project_bound:1,group_id:group});
    const current=chat(first,oldGroup.id),same=chat(first),other=chat(second,oldGroup.id);
    const loose=chat(null,oldGroup.id),another=chat(null);
    const desk=store.newChat({project_id:first.id,project_bound:1,options:{desk:{parentChatId:current.id,companionId:'helper'}}});
    for(const item of [current,same,other,loose,another,desk])store.message(item.id,'user',null,'scope marker');
    const host=(chat,isDesk=false,tools=history)=>contextToolHost({store,chat,isDesk,tools:new Set(tools),messages:()=>[]});
    const ids=async h=>new Set((await h.call('starport_history_search',{query:'scope marker'})).items.map(item=>item.chat_id));
    assert.deepEqual(await ids(host(current)),new Set([current.id,same.id]));
    assert.deepEqual(await ids(host(loose,true)),new Set([loose.id,another.id]));
    assert.match((await host(loose,true).call('starport_history_read',{chatId:another.id})).text,/scope marker/);
    for(const id of [other.id,loose.id,desk.id])await assert.rejects(host(current).call('starport_history_read',{chatId:id}),{status:404});
    await assert.rejects(host(current,true,[]).call('starport_history_search',{query:'scope marker'}),/工具参数/);
  }finally{store.close();}
});

test('upgrading legacy settings keeps project IDs, mounts and gear order, and discards old grants',t=>{
  const dir=sandbox(t),file=join(dir,'hub.sqlite'),reference=mkdirSync(join(dir,'reference'),{recursive:true});
  let store=new Store(file);
  try{
    let workflows=new Workflows({store,runner:{},dataDir:dir,recoverOnInit:false});
    const old=store.group('Legacy'),id=store.workbench.migratedRoomId(old.id);
    const project=store.workbench.create({name:'Current project'},id);
    const chat=store.newChat({project_id:project.id,project_bound:1,group_id:old.id});
    const companion=workflows.createCompanion({name:'A',provider:'codex',gearVersion:2,gears:[{id:'gear',name:'Saved',provider:'codex',model:'demo'}]});
    store.db.exec("ALTER TABLE last_direct_gears RENAME COLUMN scope_id TO room_id; CREATE TABLE project_calls(caller TEXT); INSERT INTO project_calls VALUES ('main')");
    store.db.prepare('INSERT INTO last_direct_gears VALUES(?,?,?)').run(old.id,companion.id,'gear');
    store.db.prepare("INSERT INTO knowledge_folders VALUES('known','room',?,?,?,?,?)").run(old.id,reference,reference,'reference','2025-01-01');
    workflows.addMember(project.id,companion.id);
    workflows.setMemberConfig(project.id,companion.id,{access:'readonly'});
    store.db.prepare('UPDATE project_members SET memory_read=0 WHERE group_id=? AND companion_id=?').run(id,companion.id);
    store.setSetting('world.chatCompanions',{[chat.id]:companion.id});
    const queued=store.queue.add(chat.id,{text:'queued before upgrade',clientId:'legacy-queue',options:{sandbox:'danger-full-access'}});
    store.setSetting('workbench.projectScopesV2',false);
    store.setSetting('workbench.directGearScopesV2',false);
    store.setSetting('workbench.companionScopesV2',false);
    store.setSetting('workbench.companionMemoryScopes',false);
    store.close();store=new Store(file);
    workflows=new Workflows({store,runner:{},dataDir:dir,recoverOnInit:false});
    assert.equal(store.chat(chat.id).project_id,id);
    assert.equal(store.knowledge.list('project',id)[0].id,'known');
    assert.equal(store.queue.get(chat.id,queued.id).details.options.sandbox,'read-only');
    assert.deepEqual(workflows.companionMemoryPolicy(store.chat(chat.id),companion.id),{read:false,propose:false});
    assert.equal(workflows.workbenchGear(workflows.companion(companion.id),null,id).id,'gear');
    assert.equal(store.db.prepare("SELECT name FROM sqlite_master WHERE name='project_calls'").get(),undefined);
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
    store.close();store=new Store(file);
    workflows=new Workflows({store,runner:{},dataDir:dir,recoverOnInit:false});
    assert.equal(store.knowledge.list('project',id).length,1);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM last_direct_gears WHERE scope_id=?').get(id).n,1);
    store.db.prepare('DELETE FROM last_direct_gears WHERE scope_id=?').run(id);
    store.close();store=new Store(file);
    new Workflows({store,runner:{},dataDir:dir,recoverOnInit:false});
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM last_direct_gears WHERE scope_id=?').get(id).n,0);
  }finally{store.close();}
});

test('removed routes are gone; old backups and bundles import into current entities only',async t=>{
  const dir=sandbox(t);
  const hub=createHub({port:0,mobilePort:0,dataDir:dir,muteAlerts:true,registry:{list:async()=>[]}});
  try{
    const base='http://127.0.0.1:'+await hub.listen()+'/api/';
    const request=(endpoint,method='GET',data)=>fetch(base+endpoint,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
    const legacy={format:'harness-hub',version:2,groups:[{id:'legacy',name:'已导入项目'}],
      chats:[{id:'chat',group_id:'legacy',title:'旧对话',provider:'codex',workspace:dir}],
      messages:[{chat_id:'chat',role:'user',content:'保留旧对话',status:'complete'}],
      roomCalls:[{room_id:'legacy',caller_id:'main',callee_id:'unknown'}]};
    const restore=await request('import','POST',legacy);
    assert.equal(restore.status,200,await restore.text());
    const [project]=hub.store.workbench.list();
    for(const [url,verb] of [
      ['groups','POST'],['groups/legacy/folders','GET'],['rooms/legacy/members','POST'],
      ['workbench/projects/'+project.id+'/members','POST'],['templates/rooms','GET'],
    ])assert.equal((await request(url,verb,verb==='POST'?{}:undefined)).status,404,url);
    const chat=hub.store.list('workbench').chats.find(chat=>chat.title==='旧对话');
    assert.equal(chat.project_id,project.id);assert.equal(chat.group_id,null);
    assert.equal(hub.store.messages(chat.id)[0].content,'保留旧对话');
    assert.deepEqual(hub.store.rooms(),[]);
    const bundle={format:'starport-room-template',version:1,template:{
      name:'旧合包',members:[{slotId:'slot_a',config:{name:'只读伙伴',provider:'codex',access:'full'}}],
      workflows:[{definition:workflow,assignments:{check:'slot_a'}}],
      calls:{main:['slot_a']},
      layout:{realm:'floating-isle',residents:[],items:[]},
    }};
    const converted=await request('templates/companions/import','POST',bundle);
    assert.equal(converted.status,201,await converted.clone().text());
    const {bundles:[result]}=await converted.json();
    const companion=hub.workflows.companion(result.companions[0].id);
    assert.equal(companion.access,'readonly');assert.deepEqual(companion.callTargets,[]);
    assert.equal(hub.workflows.deskOptionsFor(companion).sandbox,'read-only');
    assert.equal(result.workflows.length,1);assert.ok(result.layoutId);
    assert.equal(hub.store.setting('templates.rooms',[]).length,0);
    assert.equal((await (await request('templates/layouts')).json()).layouts[0].id,result.layoutId);
    hub.store.db.prepare('INSERT INTO project_companion_memory VALUES(?,?,0,1)').run(project.id,companion.id);
    hub.store.db.prepare('INSERT INTO chat_companion_memory VALUES(?,?,1,0)').run(chat.id,companion.id);
    const backup=await (await request('export')).json();
    assert.equal(backup.version,4);assert.equal(backup.groups,undefined);
    assert.equal(backup.chats.find(row=>row.id===chat.id).group_id,undefined);
    const restored=await request('import','POST',backup);
    assert.equal(restored.status,200,await restored.text());
    const copy=hub.store.list('workbench').chats.find(row=>row.title===chat.title&&row.id!==chat.id);
    assert.deepEqual(hub.workflows.companionMemoryPolicy(copy,companion.id),{read:false,propose:false});
    const oldV3={...backup,version:3,groups:[],projectCompanionMemory:undefined,chatCompanionMemory:undefined,
      projectMembers:[{group_id:project.id,companion_id:companion.id,memory_read:0,memory_propose:0}]};
    const oldResult=await request('import','POST',oldV3);
    assert.equal(oldResult.status,200,await oldResult.text());
    const legacyCopy=hub.store.list('workbench').chats.find(row=>row.title===chat.title&&row.id!==chat.id&&row.id!==copy.id);
    assert.deepEqual(hub.workflows.companionMemoryPolicy(legacyCopy,companion.id),{read:false,propose:false});
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) n FROM project_members').get().n,0);
    const restrictions='workbench/projects/'+project.id+'/companion-memory';
    const rows=await (await request(restrictions)).json();
    assert.deepEqual(rows.map(row=>[row.id,row.read,row.propose]),[[companion.id,false,true]]);
    assert.equal((await request(restrictions+'/'+companion.id,'DELETE')).status,200);
    assert.deepEqual(await (await request(restrictions)).json(),[]);
    assert.deepEqual(hub.workflows.companionMemoryPolicy(copy,companion.id),{read:false,propose:false});

  }finally{await hub.close();}
});

test('Little Planet keeps the recent layout and archives other layouts during an idempotent upgrade',t=>{
  const dir=sandbox(t),file=join(dir,'hub.sqlite');
  const store=new Store(file);
  const former=store.group('Older'),recent=store.group('Recent');
  store.newChat({group_id:former.id,title:'Earlier'});
  const latest=store.newChat({group_id:recent.id,title:'Latest'});
  store.db.prepare("UPDATE chats SET updated='2030-01-01' WHERE id=?").run(latest.id);
  const layouts={[former.id]:{realm:'older',residents:[]},[recent.id]:{realm:'recent',residents:[]}};
  const floorPlans={[former.id]:{version:2,rev:3,items:[]},[recent.id]:{version:2,rev:7,items:[]}};
  store.setSetting('world.layouts',layouts);
  store.setSetting('world.room2dLayouts',floorPlans);
  store.setSetting('world.defaultRoomWelcomedCompanions',['companion-example']);
  store.setSetting('world.sceneMigratedV1',false);
  store.close();

  for(let launch=0;launch<2;launch++){
    const current=new Store(file);
    try {
      assert.deepEqual(current.setting('world.sceneLayout'),layouts[recent.id]);
      assert.deepEqual(current.setting('world.sceneFloorPlan'),floorPlans[recent.id]);
      assert.deepEqual(current.setting('world.welcomedCompanions'),['companion-example']);
      assert.deepEqual(current.setting('world.legacySceneArchive').layouts,layouts);
      assert.deepEqual(current.setting('world.legacySceneArchive').floorPlans,floorPlans);
      assert.equal(current.setting('world.layouts'),null);
      assert.equal(current.setting('world.sceneMigratedV1'),true);
    } finally {current.close();}
  }
});
