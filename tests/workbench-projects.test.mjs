import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { MemorySync } from '../src/memory-sync.mjs';
import { createHub } from '../src/server.mjs';
import { contextToolHost } from '../src/context-tools.mjs';

function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'starport-module-e-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const memory={kind:'goal',title:'项目目标',content:'这个项目需要精确结果'};

test('a receipt records actual automatic saves once, including fallback proposals',async()=>{
  const s=new Store(':memory:');
  try{
    const p=s.workbench.create({name:'收据'}),chat=s.newChat({project_id:p.id,project_bound:1,world_visible:0});
    const user=s.message(chat.id,'user','codex','我希望本项目持续记录设备温度。');
    const proposal={...memory,scope:'project',evidence:user.content};
    const saved=[],candidates=[];
    const host=contextToolHost({store:s,chat,messages:()=>[user],onSaved:id=>saved.push(id),onCandidate:id=>candidates.push(id)});
    const first=await host.call('starport_memory_propose',proposal);
    assert.equal(first.status,'confirmed');
    assert.equal((await host.call('starport_memory_propose',proposal)).status,'unchanged');
    assert.deepEqual(saved,[first.id]);assert.deepEqual(candidates,[]);
    const message={content:['答复','```starport-memory',JSON.stringify([{...proposal,title:'设备温度',content:'记录设备温度'}]),'```'].join('\n'),details:{}};
    assert.deepEqual(s.memory.capture(chat,message,[user],id=>saved.push(id)),[]);
    assert.equal(saved.length,2);assert.notEqual(saved[0],saved[1]);
  }finally{s.close();}
});

test('workbench live state and branches from migrated conversations stay on their surface',async t=>{
  const dir=sandbox(t),hub=createHub({port:0,mobilePort:0,dataDir:dir,registry:{list:async()=>[],resolve:()=>({command:process.execPath,prefixArgs:[]})}});
  try{
    const url='http://127.0.0.1:'+await hub.listen()+'/api/',s=hub.store;
    const p=s.workbench.create({name:'工作台'}),room=s.group('星球');
    const source=s.newChat({group_id:room.id,project_id:p.id,project_bound:1,world_visible:1});
    const world=s.newChat({group_id:room.id}),reply=s.message(source.id,'assistant','codex','答复');
    const headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};
    const response=await fetch(url+'workbench/chats/'+source.id+'/branch',{method:'POST',headers,body:JSON.stringify({messageId:reply.id})});
    assert.equal(response.status,201);
    const branch=await response.json();
    assert.equal(branch.group_id,null);assert.equal(branch.world_visible,0);assert.equal(branch.project_id,p.id);
    const live=await (await fetch(url+'live?surface=workbench',{headers})).json();
    assert.deepEqual(new Set(live.chatStatuses.map(row=>row.id)),new Set([source.id,branch.id]));
    assert.equal((await fetch(url+'live?surface=workbench&chatId='+world.id,{headers})).status,404);
    const legacy=await fetch(url+'live?chatId='+world.id,{headers});
    assert.equal(legacy.status,200,await legacy.text());
  }finally{await hub.close();}
});

test('failed project-wide folder change rolls back earlier chat archives and defaults',t=>{
  const dir=sandbox(t),a=join(dir,'a'),b=join(dir,'b');
  const s=new Store(join(dir,'db.sqlite'));
  try{
    for(const path of [a,b])mkdirSync(join(path,'.starport','history'),{recursive:true});
    const p=s.workbench.create({name:'项目',workspaces:[a]});
    const chats=[1,2].map(()=>s.newChat({project_id:p.id,workspace:a,project_bound:1,follow_project:1,world_visible:0}));
    const file=(root,chat)=>join(root,'.starport','history',chat.id+'.md');
    for(const chat of chats)writeFileSync(file(a,chat),chat.id);
    writeFileSync(file(b,chats[0]),'previous');
    mkdirSync(file(b,chats[1]));
    assert.throws(()=>s.workbench.update(p.id,{workspaces:[b]}));
    assert.equal(s.workbench.get(p.id).workspace,a);
    for(const chat of chats){
      assert.equal(s.chat(chat.id).workspace,a);
      assert.equal(readFileSync(file(a,chat),'utf8'),chat.id);
    }
    assert.equal(readFileSync(file(b,chats[0]),'utf8'),'previous');
  }finally{s.close();}
});

test('global workbench order, chat bindings and browser migration stay independent of the planet',async t=>{
  const dir=sandbox(t),hub=createHub({port:0,mobilePort:0,dataDir:dir,registry:{list:async()=>[]}});
  try{
    const base='http://127.0.0.1:'+await hub.listen()+'/api/';
    const request=async(path,body)=>{
      const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.ok(response.ok,await response.clone().text());
      return response.json();
    };
    const a=hub.workflows.createCompanion({provider:'codex',name:'A',model:'gpt-5.5'});
    const b=hub.workflows.createCompanion({provider:'codex',name:'B'});
    const rooms=structuredClone(hub.store.setting('world.layouts'));
    const personal='workbench/roster/members';
    await request(personal,{companionId:a.id});
    await request(personal,{companionId:b.id});
    await request(personal+'/'+b.id+'/move',{before:a.id});
    assert.deepEqual(hub.workflows.workbenchOrder().slice(-2),[b.id,a.id]);
    await request(personal+'/'+a.id+'/remove',{});
    assert.ok(hub.workflows.workbenchOrder().includes(a.id));
    assert.deepEqual(hub.store.setting('world.layouts'),rooms);
    const planet=hub.store.group('Old room');
    const project=hub.store.workbench.create({name:'Project'},hub.store.workbench.migratedRoomId(planet.id));
    const input={companions:[{id:'archived',name:'Archive partner',provider:'codex'}],rooms:{[planet.id]:['archived']}};
    await request('workbench/workflows/migrate',input);
    assert.equal(hub.workflows.companion('archived').name,'Archive partner');
    assert.deepEqual(hub.workflows.members(project.id),[]);
    assert.deepEqual(hub.workflows.members(planet.id),[]);
    assert.equal((await request('workbench/workflows/migrate',input)).skipped,true);
    const privateChat=await request('workbench/chats',{project_id:project.id});
    assert.equal(hub.store.chat(privateChat.id).world_visible,0);
    const worldChat=hub.store.newChat({workspace:dir});
    hub.store.setSetting('world.chatCompanions',{[worldChat.id]:b.id});
    assert.ok(!hub.workflows.members(project.id).includes(a.id));
    const bindings=await request('workbench/chats/'+privateChat.id+'/companion',{companionId:a.id});
    assert.deepEqual(bindings.chatCompanions,{[privateChat.id]:a.id});
    assert.deepEqual((await request('workflows/state?surface=workbench')).chatCompanions,bindings.chatCompanions);
    assert.deepEqual((await request('world/companions')).chatCompanions,{[worldChat.id]:b.id});
  }finally{await hub.close();}
});

test('obsolete project membership and call APIs are gone, and project deletion keeps planet state',async t=>{
  const dir=sandbox(t),hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),registry:{list:async()=>[]}});
  try{
    const url='http://127.0.0.1:'+await hub.listen()+'/api/';
    const request=async(path,method='GET',data)=>{
      const response=await fetch(url+path,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
      return {status:response.status,data:await response.json()};
    };
    const p=hub.store.workbench.create({name:'项目'});
    const partner=hub.workflows.createCompanion({name:'伙伴',provider:'codex',model:'test'});
    const route='workbench/projects/'+p.id;
    assert.equal((await request(route+'/members','POST',{companionId:partner.id})).status,404);
    assert.equal((await request('rooms/'+p.id+'/members','POST',{companionId:partner.id})).status,404);
    assert.equal((await request(route+'/calls/main','PUT',{callees:[partner.id]})).status,404);
    const state=(await request('workflows/state?surface=workbench')).data;
    assert.equal(Object.hasOwn(state,'rooms'),false);
    assert.equal(Object.hasOwn(state,'roomCalls'),false);
    assert.equal(Object.hasOwn((await request('workflows/state')).data,'sceneCompanions'),false);
    assert.equal((await request('world/default-roster','POST',{companionId:partner.id})).status,200);
    const planet=async()=>{const {updatedAt,...layout}=(await request('world/state')).data.layout;return layout;};
    const before=await planet();
    const c=(await request('workbench/chats','POST',{project_id:p.id})).data;
    const record=(await request(route+'/memories','POST',memory)).data;
    assert.equal((await request('workbench/long-term-memories/'+record.id)).status,404);
    assert.equal((await request(route,'DELETE')).status,200);
    assert.equal(hub.store.chat(c.id).project_id,null);
    assert.deepEqual(await planet(),before);
    assert.equal(hub.store.list().chats.length,0);
  }finally{await hub.close();}
});

test('shared legacy folders copy both memory states, replacement links and requirements exactly once',t=>{
  const dir=sandbox(t),file=join(dir,'legacy.sqlite');
  let store=new Store(file);
  try{
    const folder=store.addProject('folder',dir);
    const original=store.memory.create({...memory,project_id:folder.id},{confirmed:true});
    store.memory.create({...memory,content:'新目标',project_id:folder.id,supersedes:original.id,target_revision:original.revision});
    store.instructions.update(folder.id,{revision:0,content:'要求'});
    const owners=['A','B'].map(name=>{
      const room=store.group(name);
      store.setRoomFolders(room.id,[dir]);
      return store.newChat({group_id:room.id,project_id:folder.id,workspace:dir});
    });
    const floating=store.newChat({workspace:dir,project_id:folder.id});
    store.setSetting('workbench.migrated',false);
    store.close();store=new Store(file);
    const projects=store.workbench.list();
    assert.equal(projects.length,2);
    assert.deepEqual(store.db.prepare('PRAGMA table_info(groups)').all().map(c=>c.name),['id','name','created']);
    assert.equal(store.chat(floating.id).project_id,null);
    for(const chat of owners){
      const migrated=store.chat(chat.id);
      assert.equal(migrated.group_id,chat.group_id);
      assert.equal(migrated.follow_project,1);
      assert.equal(migrated.world_visible,1);
      const id=migrated.project_id;
      const confirmed=store.memory.list({projectId:id}).items[0];
      const candidate=store.memory.list({projectId:id,view:'candidate'}).items[0];
      assert.equal(candidate.supersedes,confirmed.id);
      assert.equal(confirmed.content,original.content);
      assert.equal(store.instructions.get(id).content,'要求');
    }
    assert.equal(store.memory.get(original.id).project_id,folder.id);
    store.close();store=new Store(file);
    assert.deepEqual(store.workbench.list(),projects);
    assert.equal(store.memory.export().items.length,6);
  }finally{store.close();}
});

test('an interrupted migration restarts cleanly and old backups with shared folders restore both projects',t=>{
  const dir=sandbox(t),file=join(dir,'original.sqlite');
  let source=new Store(file);
  const restored=new Store(join(dir,'restore.sqlite'));
  try{
    const legacy=source.addProject('目录',dir);
    source.memory.create({...memory,project_id:legacy.id},{confirmed:true});
    for(const name of ['甲','乙']){
      const r=source.group(name);
      source.newChat({group_id:r.id,workspace:dir,project_id:legacy.id});
    }
    const backup=source.export();
    backup.version=2;
    const original=source.list('backup');
    backup.groups=source.rooms();
    const originalById=new Map(original.chats.map(chat=>[chat.id,chat]));
    delete backup.workbenchProjects;
    for(const chat of backup.chats){
      chat.group_id=originalById.get(chat.id).group_id;
      for(const field of ['project_bound','world_visible','follow_project','workflow_scope'])delete chat[field];
    }
    restored.import(backup);
    assert.equal(restored.workbench.list().length,2);
    for(const p of restored.workbench.list()){
      assert.equal(restored.memory.list({projectId:p.id,view:'candidate'}).items[0].content,memory.content);
    }
    source.setSetting('workbench.migrated',false);
    source.db.exec(`CREATE TRIGGER interrupt_copy BEFORE INSERT ON workbench_projects
      WHEN (SELECT COUNT(*) FROM workbench_projects)>0 BEGIN SELECT RAISE(ABORT,'migration interrupted'); END`);
    // Use the existing connection so the rollback can be inspected before retry.
    const Migration=source.workbench.constructor;
    assert.throws(()=>new Migration(source),/migration interrupted/);
    assert.equal(source.workbench.list().length,0);
    assert.equal(source.memory.export().items.length,1);
    source.db.exec('DROP TRIGGER interrupt_copy');
    source.close();source=new Store(file);
    assert.equal(source.workbench.list().length,2);
    assert.equal(source.memory.export().items.length,3);
  }finally{source.close();restored.close();}
});

test('empty primary supports persistent mounts, real runner dispatch and project-only history tools',async t=>{
  const dir=sandbox(t),extra=join(dir,'extra');mkdirSync(extra);
  const calls=[];
  const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),models:async()=>({models:[]}),record(){},list:async()=>[]};
  const hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),registry,implementations:{codex:async args=>{
    calls.push({cwd:args.cwd,mounts:args.roomDirs});
    args.emit({type:'replace',text:'完成'});args.emit({type:'final-answer',text:'完成'});
  }}});
  try{
    const base='http://127.0.0.1:'+await hub.listen();
    const request=async(path,method,body)=>{
      const response=await fetch(base+'/api/'+path,{method,headers:{'Content-Type':'application/json','X-Hub-Token':hub.token},body:JSON.stringify(body)});
      return {status:response.status,data:await response.json()};
    };
    const make=async(path,value)=>{const r=await request(path,'POST',value);assert.ok(r.status<300,JSON.stringify(r));return r.data;};
    const p=await make('workbench/projects',{name:'空目录',workspace:'',workspaces:[extra]});
    const chat=await make('workbench/chats',{project_id:p.id,provider:'codex',options:{codex:{model:'gpt-5.5'}}});
    const peer=await make('workbench/chats',{project_id:p.id});
    const foreign=await make('workbench/chats',{});
    assert.equal(chat.workspace,'');assert.deepEqual(chat.workspaces,[extra]);
    await hub.runner.start(chat.id,'你好');
    for(let i=0;hub.runner.active.has(chat.id)&&i<200;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(hub.runner.active.has(chat.id),false);
    assert.deepEqual(calls,[{cwd:join(hub.store.dataDir,'workspaces',chat.id),mounts:[extra]}]);
    assert.equal(hub.store.chat(chat.id).workspace,'');
    const message=hub.store.message(peer.id,'user',null,'unique query');
    hub.store.message(foreign.id,'user',null,'unique query');
    const tools=contextToolHost({store:hub.store,chat,messages:()=>[]});
    assert.deepEqual((await tools.call('starport_history_search',{query:'unique'})).items.map(m=>m.id),[message.id]);
    await assert.rejects(tools.call('starport_history_read',{chatId:foreign.id}));
    const moved=await request('workbench/chats/'+chat.id+'/project','PUT',{project_id:null});
    assert.equal(moved.data.project_id,null);
    const floatingTools=contextToolHost({store:hub.store,chat:moved.data,messages:()=>[]});
    assert.equal((await floatingTools.call('starport_history_read',{chatId:foreign.id})).chatId,foreign.id);
    const hidden=await request('world/chat-folders?chatId='+chat.id,'GET');
    assert.equal(hidden.status,404);
  }finally{await hub.close();}
});

test('two devices keep workbench changes outside the legacy stream and never share folder paths',async t=>{
  const dir=sandbox(t),folder=join(dir,'cloud');mkdirSync(folder);
  const a=new Store(join(dir,'a','db')),b=new Store(join(dir,'b','db'));
  const x=new MemorySync(a,{dataDir:a.dataDir}),y=new MemorySync(b,{dataDir:b.dataDir});
  try{
    const p=a.workbench.create({name:'A',workspaces:[dir],manual_review:true});
    const m=a.memory.create({...memory,project_id:p.id},{confirmed:true});
    a.instructions.update(p.id,{revision:0,content:'长期验证'});
    a.memory.create({...memory,content:'长期目标'},{confirmed:true});
    assert.equal((await x.configure({enabled:true,folder})).error,'');
    assert.equal((await y.configure({enabled:true,folder})).error,'');
    assert.deepEqual(b.workbench.get(p.id).workspaces,[]);
    assert.equal(b.workbench.get(p.id).manual_review,true);
    assert.equal(b.memory.get(m.id).project_id,p.id);
    assert.equal(b.instructions.get(p.id).content,'长期验证');
    const stream=name=>readdirSync(join(folder,'StarportMemory',name)).map(file=>JSON.parse(readFileSync(join(folder,'StarportMemory',name,file),'utf8')));
    assert.equal(stream('changes').length,1);
    assert.deepEqual(stream('workbench-changes').map(c=>c.version),[2,2,2]);
    assert.ok(!JSON.stringify(stream('workbench-changes')).includes(JSON.stringify(dir).slice(1,-1)));
    b.memory.remove(m.id,b.memory.get(m.id).revision);
    await y.sync();await x.sync();
    assert.throws(()=>a.memory.get(m.id));
  }finally{await x.close();await y.close();a.close();b.close();}
});

test('workbench HTTP creation, persistence, scoped proposals, restoration and world projection',async t=>{
  const dir=sandbox(t),workspace=join(dir,'folder');mkdirSync(workspace);
  const hub=createHub({dataDir:join(dir,'db'),port:0,mobilePort:0,registry:{list:async()=>[]}});
  try{
    const url='http://127.0.0.1:'+await hub.listen();
    const api=async(path,method='GET',data)=>{
      const r=await fetch(url+'/api/'+path,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
      const result=await r.json();assert.ok(r.ok,JSON.stringify(result));return result;
    };
    const projects=await Promise.all(['一','二'].map(name=>api('workbench/projects','POST',{name,workspaces:[workspace]})));
    const chat=await api('workbench/chats','POST',{project_id:projects[0].id});
    assert.equal(chat.workspace,workspace);
    const clear=await api('workbench/chats/'+chat.id+'/folders','PUT',{folders:[]});
    assert.equal(clear.workspace,'');assert.equal(clear.project_id,projects[0].id);
    assert.ok(hub.store.executionFolder(clear).startsWith(hub.store.dataDir));
    assert.ok(!(await api('state')).chats.some(c=>c.id===chat.id));
    assert.ok((await api('state?surface=workbench')).chats.some(c=>c.id===chat.id));
    const msg=hub.store.message(chat.id,'user',null,'这个项目需要精确结果','complete');
    const proposal={...memory,scope:'project',evidence:msg.content};
    const m=hub.store.memory.propose(clear,proposal,[msg]);
    assert.equal(m.status,'confirmed');
    assert.equal(hub.store.memory.search({query:'精确',projectId:projects[1].id}).total,0);
    await api('workbench/projects/'+chat.project_id,'PATCH',{manual_review:true});
    assert.equal(hub.store.memory.propose(clear,{...proposal,title:'另一目标',content:'无需核对'},[msg]).status,'confirmed');
    const restored=await api('workbench/chats/'+chat.id+'/folders','PUT',{follow_project:true});
    assert.equal(restored.workspace,workspace);assert.equal(restored.follow_project,1);
    assert.equal(existsSync(join(workspace,'.starport','project.json')),false);
    const copy=new Store(join(dir,'restored.sqlite'));
    try{
      copy.import(hub.store.export());
      assert.equal(copy.workbench.list().length,2);
      assert.equal(copy.list().chats.length,0);
      const cloned=copy.list('workbench').chats[0];
      assert.equal(copy.workbench.get(cloned.project_id).name,'一');
      assert.equal(copy.memory.list({projectId:cloned.project_id,view:'candidate'}).items.length,2);
    }finally{copy.close();}
  }finally{await hub.close();}
});

test('project deletion supports move, verified export and deletion while preserving the planet',async t=>{
  const dir=sandbox(t),registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({loggedIn:true}),models:async()=>({models:[]}),record(){},list:async()=>[]};
  const started=Promise.withResolvers();
  const hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),registry,implementations:{codex:async({signal})=>{
    started.resolve();
    if(!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  }}});
  try{
    const url='http://127.0.0.1:'+await hub.listen()+'/api/workbench/projects/';
    const world=hub.store.group('星球客厅'),planet=hub.store.newChat({group_id:world.id});
    const layouts={[world.id]:{residents:[],items:[{id:'desk'}]}};
    hub.store.setSetting('world.layouts',layouts);
    for(const mode of ['move','export','delete']){
      const p=hub.store.workbench.create({name:'项目 '+mode});
      const chat=hub.store.newChat({title:'归档记录',project_id:p.id,project_bound:1,world_visible:0,
        provider:'codex',options:{codex:{model:'gpt-5.5'}}});
      hub.store.message(chat.id,'user',null,'only this chat');
      hub.store.saveSession(chat.id,'codex','native-session',1,'original');
      if(mode==='move'){
        await hub.runner.start(chat.id,'请继续');
        await started.promise;
      }
      const response=await fetch(url+p.id+'/delete',{method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify({mode,exportDir:dir})});
      const result=await response.json();
      assert.equal(response.status,200,JSON.stringify(result));
      assert.equal(hub.store.workbench.get(p.id),null);
      assert.equal(hub.runner.active.has(chat.id),false);
      if(mode==='move'){
        assert.equal(hub.store.chat(chat.id).project_id,null);
        assert.equal(hub.store.session(chat.id,'codex'),undefined);
        assert.equal(hub.store.messages(chat.id)[0].content,'only this chat');
      }else assert.equal(hub.store.chat(chat.id),null);
      if(mode==='export'){
        assert.equal(result.exportedCount,1);
        const files=readdirSync(result.exportedPath);
        for(const suffix of ['.html','.md','.starport.json']){
          assert.ok(readFileSync(join(result.exportedPath,files.find(f=>f.endsWith(suffix))),'utf8').includes('only this chat'));
        }
      }
      assert.deepEqual(hub.store.rooms().map(r=>r.id),[world.id]);
      assert.deepEqual(hub.store.setting('world.layouts'),layouts);
      assert.equal(hub.store.chat(planet.id).group_id,world.id);
    }
    const p=hub.store.workbench.create({name:'回滚'});
    const chat=hub.store.newChat({project_id:p.id,project_bound:1,world_visible:0,workspace:dir});
    const archiveDir=join(dir,'.starport','history'),archive=join(archiveDir,chat.id+'.md');
    mkdirSync(archiveDir,{recursive:true});writeFileSync(archive,'original transcript');
    hub.store.db.exec("CREATE TRIGGER fail_project_delete BEFORE DELETE ON workbench_projects BEGIN SELECT RAISE(ABORT,'test rollback'); END");
    const failed=await fetch(url+p.id+'/delete',{method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify({mode:'delete'})});
    assert.ok(!failed.ok);
    assert.equal(hub.store.chat(chat.id).project_id,p.id);
    assert.equal(readFileSync(archive,'utf8'),'original transcript');
  }finally{await hub.close();}
});

test('legacy knowledge moves once and follows project ownership',t=>{
  const dir=sandbox(t),file=join(dir,'data','db.sqlite'),folder=join(dir,'library');
  mkdirSync(folder);
  let s=new Store(file);
  try{
    const room=s.group('甲');
    const original={id:'legacy-knowledge',path:folder};
    s.db.prepare("INSERT INTO knowledge_folders VALUES(?,'room',?,?,?,?,?)").run(original.id,room.id,folder,folder,'library','2024');
    const oldChat=s.newChat({group_id:room.id});
    s.setSetting('workbench.migrated',false);
    s.setSetting('workbench.knowledgeMigrated',false);
    s.close();s=new Store(file);
    const p=s.workbench.list()[0];
    const copies=s.knowledge.list('project',p.id);
    assert.equal(copies.length,1);
    assert.equal(copies[0].id,original.id);
    assert.equal(copies[0].path,original.path);
    assert.deepEqual(s.knowledge.forRun(s.chat(oldChat.id)).folders.map(k=>k.scope),['project']);
    s.setSetting('workbench.knowledgeMigrated',false);
    s.workbench.migrateKnowledge();
    assert.deepEqual(s.knowledge.list('project',p.id),copies);
    s.workbench.remove(p.id);
    assert.deepEqual(s.knowledge.list('project',p.id),[]);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM knowledge_folders WHERE scope='room'").get().n,0);
  }finally{s.close();}
});

test('claiming unmapped folder records keeps the legacy originals and preserves existing project requirements',t=>{
  const dir=sandbox(t),s=new Store(join(dir,'db.sqlite'));
  try{
    const old=s.addProject('旧目录',dir),p=s.workbench.create({name:'目标'});
    const confirmed=s.memory.create({...memory,project_id:old.id},{confirmed:true});
    s.memory.create({...memory,content:'提议更新',project_id:old.id,supersedes:confirmed.id,target_revision:confirmed.revision});
    s.instructions.update(old.id,{revision:0,content:'旧规范'});
    s.instructions.update(p.id,{revision:0,content:'已有规范'});
    assert.deepEqual(s.workbench.legacyProjects().map(r=>r.id),[old.id]);
    s.workbench.claim(old.id,p.id);
    assert.deepEqual(s.workbench.legacyProjects(),[]);
    assert.equal(s.memory.get(confirmed.id).project_id,old.id);
    assert.equal(s.instructions.get(p.id).content,'已有规范\n\n旧规范');
    const copy=s.memory.list({projectId:p.id}).items[0];
    assert.equal(s.memory.list({projectId:p.id,view:'candidate'}).items[0].supersedes,copy.id);
    const restored=new Store(join(dir,'restored.sqlite'));
    try{
      restored.import(s.export());
      assert.deepEqual(restored.workbench.legacyProjects(),[]);
      assert.ok(restored.memory.list({view:'candidate',projectId:restored.projects()[0].id}).items.length);
    }finally{restored.close();}
  }finally{s.close();}
});

test('moving across projects invalidates native sessions including persistent desks, and retains sessions within the same project',t=>{
  const dir=sandbox(t),s=new Store(join(dir,'db.sqlite'));
  try{
    const [a,b]=['甲','乙'].map(name=>s.workbench.create({name}));
    const parent=s.newChat({project_id:a.id,project_bound:1,world_visible:0});
    const desk=s.newChat({project_id:a.id,project_bound:1,world_visible:0,options:{desk:{parentChatId:parent.id,persistent:true}}});
    for(const {id} of [parent,desk])s.saveSession(id,'codex',id,1,'old');
    s.workbench.moveChat(parent.id,a.id);
    assert.ok(s.session(parent.id,'codex'));
    s.workbench.moveChat(parent.id,b.id);
    assert.equal(s.chat(parent.id).project_id,b.id);
    for(const {id} of [parent,desk])assert.equal(s.session(id,'codex'),undefined);
  }finally{s.close();}
});

test('a conversation moved to another project starts at the top there',()=>{
  const s=new Store(':memory:');
  try{
    const [from,to,empty]=['原项目','目标项目','空项目'].map(name=>s.workbench.create({name}));
    const add=(project,title)=>s.newChat({project_id:project?.id??null,project_bound:1,world_visible:0,title});
    const titles=project=>s.db.prepare('SELECT title FROM chats WHERE project_id IS ? ORDER BY sort_order IS NOT NULL,sort_order,updated DESC').all(project?.id??null).map(c=>c.title);
    const [a,b,c]=['a','b','c'].map(title=>add(from,title));
    const [x,y]=['x','y'].map(title=>add(to,title));
    const loose=add(null,'loose');
    // Dragging saves places in the first project; the second has none yet.
    s.moveChat(a.id,b.id,true);s.moveChat(c.id,null,true);
    assert.deepEqual(titles(from),['a','b','c']);
    s.workbench.moveChat(c.id,to.id);
    assert.equal(titles(to)[0],'c','above conversations without a saved place');
    s.moveChat(x.id,null,true);s.moveChat(y.id,x.id,true);
    assert.deepEqual(titles(to),['c','y','x']);
    s.workbench.moveChat(b.id,to.id);
    assert.deepEqual(titles(to),['b','c','y','x'],'above conversations with saved places');
    s.workbench.moveChat(x.id,to.id);
    assert.deepEqual(titles(to),['b','c','y','x'],'choosing the same project keeps the place');
    s.workbench.moveChat(x.id,null);
    assert.deepEqual(titles(null),['x','loose']);
    s.workbench.moveChat(loose.id,from.id);
    assert.deepEqual(titles(from),['loose','a']);
    s.workbench.moveChat(y.id,empty.id);
    assert.deepEqual(titles(empty),['y']);
  }finally{s.close();}
});

test('creating a project ignores retired template options and preserves existing project data',async t=>{
  const dir=sandbox(t),hub=createHub({port:0,mobilePort:0,dataDir:join(dir,'data'),registry:{list:async()=>[]}});
  try{
    const url='http://127.0.0.1:'+await hub.listen()+'/api/';
    const request=async(path,method='GET',data)=>{
      const r=await fetch(url+path,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
      return {status:r.status,result:await r.json()};
    };
    const source=hub.store.workbench.create({name:'已有项目'});
    const chat=hub.store.newChat({project_id:source.id,project_bound:1,world_visible:0,title:'已有对话'});
    const partner=hub.workflows.createCompanion({name:'校对',provider:'codex',model:'test'});
    hub.workflows.addMember(source.id,partner.id);
    const legacy=[{id:'old-template',members:[{companionId:partner.id}]}];
    hub.store.setSetting('templates.projects',legacy);
    const layouts=hub.store.setting('world.layouts');
    const copy=await request('workbench/projects','POST',{name:'新项目',templateId:'old-template',emptyRoster:false});
    assert.equal(copy.status,201,JSON.stringify(copy));
    assert.deepEqual(hub.workflows.members(copy.result.id),[]);
    assert.deepEqual(hub.workflows.members(source.id),[partner.id]);
    assert.equal(hub.store.chat(chat.id).project_id,source.id);
    assert.equal((await request('workbench/projects/'+source.id)).result.name,'已有项目');
    assert.equal((await request('workbench/project-templates')).status,404);
    assert.deepEqual(hub.store.setting('templates.projects'),legacy);
    assert.deepEqual(hub.store.rooms(),[]);
    assert.deepEqual(hub.store.setting('world.layouts'),layouts);
    assert.equal(hub.store.setting('templates.rooms',[]).length,0);
  }finally{await hub.close();}
});
