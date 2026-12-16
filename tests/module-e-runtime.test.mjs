import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {createHub} from '../src/server.mjs';
import {Store} from '../src/storage.mjs';
import {contextToolHost} from '../src/context-tools.mjs';
import {resolveSource} from '../src/workflows/exam.mjs';

async function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'starport-runtime-'));
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,registry:{
    list:async()=>[],resolve:()=>({command:process.execPath,prefixArgs:[]})
  }});
  t.after(async()=>{await hub.close();rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen()+'/api/';
  const request=async(path,method='GET',data)=>{
    const res=await fetch(base+path,{method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
    return {status:res.status,data:await res.json()};
  };
  return {hub,dir,request};
}

test('exam paper and knowledge relative paths require an explicit absolute workspace',()=>{
  for(const label of ['试卷','知识库']){
    for(const workspace of ['',undefined,'.'])assert.throws(()=>resolveSource('materials',workspace,label),/绝对路径/);
    if(process.platform==='win32'){
      for(const source of ['D:relative.txt','\\rooted','/rooted','\\\\server']){
        for(const cwd of ['',tmpdir()])assert.throws(()=>resolveSource(source,cwd,label),/绝对路径/);
      }
      assert.equal(resolveSource('\\\\server\\share\\paper','',label),'\\\\server\\share\\paper');
    }
    const absolute=join(tmpdir(),'materials');
    assert.equal(resolveSource(absolute,'',label),absolute);
    assert.equal(resolveSource('materials',tmpdir(),label),absolute);
  }
});

test('project defaults respect queue dispatch and legacy folders retain empty primary with a mount',async t=>{
  const {hub,dir,request}=await fixture(t),mount=join(dir,'mount');
  mkdirSync(mount);
  const project=hub.store.workbench.create({name:'A',workspace:'',workspaces:[mount]});
  const chat=(await request('workbench/chats','POST',{project_id:project.id})).data;
  const path='workbench/projects/'+project.id;
  hub.runner.dispatching.add(chat.id);
  try{
    assert.equal((await request(path,'PATCH',{workspace:dir})).status,409);
    assert.equal(hub.store.workbench.get(project.id).workspace,'');
  }finally{hub.runner.dispatching.delete(chat.id);}
  const got=await request('chats/'+chat.id+'/folders');
  assert.equal(got.status,200);assert.equal(got.data.workspace,'');assert.deepEqual(got.data.folders,[mount]);
  assert.equal((await request(path,'PATCH',{workspace:dir})).status,200);
});

test('global companions can bind and start chats without project roster entries',async t=>{
  const {hub,request}=await fixture(t),{store,workflows}=hub;
  const project=store.workbench.create({name:'Project'}),room=store.group('Planet');
  const partner=workflows.createCompanion({name:'Partner',provider:'codex',model:'test'});
  workflows.addMember(room.id,partner.id);
  assert.deepEqual(workflows.members(project.id),[]);
  const created=await request('workbench/chats','POST',{project_id:project.id,companionId:partner.id});
  assert.equal(created.status,201);
  assert.equal(created.data.boundCompanionId,partner.id);
  const floating=store.newChat({project_bound:1,world_visible:0});
  const bound=await request('workbench/chats/'+floating.id+'/companion','POST',{companionId:partner.id});
  assert.equal(bound.status,200);
  assert.equal(bound.data.companionGears[partner.id],partner.gears[0].id);
  const state=(await request('workbench/workflows/state')).data;
  assert.equal(Object.hasOwn(state,'roomMemory'),false);
  assert.ok(workflows.members(room.id).includes(partner.id));
});

test('floating workbench conversations share history for direct turns and non-isolated desks',async t=>{
  const store=new Store(':memory:');t.after(()=>store.close());
  const make=(args={})=>store.newChat({project_bound:1,world_visible:0,...args});
  const parent=make(),peer=make(),desk=make({options:{desk:{parentChatId:parent.id}}});
  const other=make({project_id:store.workbench.create({name:'Other'}).id}),planet=store.newChat({});
  for(const c of [parent,peer,desk,other,planet])store.message(c.id,'user',null,'runtimeboundary');
  for(const isDesk of [true,false]){
    const host=contextToolHost({store,chat:parent,isDesk,messages:()=>[]});
    const visible=[parent.id,peer.id];
    const results=await host.call('starport_history_search',{query:'runtimeboundary'});
    assert.deepEqual(new Set(results.items.map(r=>r.chat_id)),new Set(visible));
    for(const c of [parent,peer,desk,other,planet]){
      const read=host.call('starport_history_read',{chatId:c.id});
      if(visible.includes(c.id))assert.equal((await read).chatId,c.id);
      else await assert.rejects(read,/范围/);
    }
  }
});

test('pending grants are rechecked when global settings change in a project or a standalone chat',async t=>{
  const {hub}=await fixture(t),{store,workflows}=hub;
  const project=store.workbench.create({name:'Project'});
  const caller=workflows.createCompanion({name:'调用方',provider:'codex'});
  const callee=workflows.createCompanion({name:'档位 A',provider:'codex',model:'test'});
  for(const projectId of [project.id,null]){
    const chat=store.newChat({project_bound:1,project_id:projectId,world_visible:0});
    const task={companion:callee.id,task:'task'};
    const allowed={[callee.id]:callee.gears.map(gear=>gear.id)};
    workflows.saveSettings({companionCallMode:'auto',companionCallAllowlist:allowed});
    const grant=workflows.callGrant(chat,{companionId:caller.id});
    assert.deepEqual(grant.callees.map(c=>c.id),[callee.id]);
    const session=workflows.callSession(grant);
    workflows.saveSettings({companionCallAllowlist:{}});
    await assert.rejects(session.start(task),/当前可调用的伙伴：无/);
    workflows.saveSettings({companionCallAllowlist:allowed});
    workflows.saveSettings({companionCallsEnabled:false});
    await assert.rejects(session.start(task),/本轮没有伙伴调用权限/);
  }
});

test('dynamic revalidation errors translate only the project message, preserving the partner name',()=>{
  const env={localStorage:{getItem:()=>null,setItem(){}}};
  for(const file of ['i18n','workbench-translations'])runInNewContext(readFileSync(new URL('../public/'+file+'.js',import.meta.url),'utf8'),env);
  env.StarportI18n.setLanguage('en');
  for(const [label,en] of [['项目设置已改','Project settings'],['项目成员已变更','Project membership']]){
    const notice=env.StarportWorkbenchNotice(label+'，现在不能调用「房间 A」');
    assert.ok(notice.startsWith(en));assert.ok(notice.includes('房间 A'));
  }
});
