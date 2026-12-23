import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/storage.mjs';
import {contextToolHost} from '../src/context-tools.mjs';

function fixture(t){
  const store=new Store(':memory:');t.after(()=>store.close());
  const project=store.workbench.create({name:'实验记录'});
  const chat=store.newChat({project_id:project.id,project_bound:1,world_visible:0});
  const user=store.message(chat.id,'user','codex','本项目每次运行都记录温度。我一直偏好简洁作答。今天把输出改为 CSV。');
  const proposal={kind:'preference',title:'测温',content:'记录室温',evidence:'本项目每次运行都记录温度'};
  const saved=[],candidates=[];
  const host=contextToolHost({store,chat,messages:()=>[user],onSaved:id=>saved.push(id),onCandidate:id=>candidates.push(id)});
  const propose=fields=>host.call('starport_memory_propose',{...proposal,...fields});
  const capture=fields=>{
    const reply={details:{},content:['答复','```starport-memory',JSON.stringify([{...proposal,...fields}]),'```'].join('\n')};
    return store.memory.capture(chat,reply,[user],id=>saved.push(id));
  };
  return {store,project,chat,user,proposal,saved,candidates,propose,capture};
}

test('only actual project writes earn saved receipts; a restored record stays pending when proposed again',async t=>{
  const {store,project,proposal,saved,candidates,propose,capture}=fixture(t),m=store.memory;
  const first=await propose({});
  assert.equal(first.status,'confirmed');
  assert.equal(m.get(first.id).project_id,project.id);
  const epoch=m.epoch;
  assert.equal((await propose({})).status,'unchanged');assert.deepEqual(capture({}),[]);
  assert.equal(m.epoch,epoch);assert.deepEqual(saved,[first.id]);
  const archived=m.create({...proposal,project_id:project.id,content:'旧备份未审核'},{origin:'backup'});
  capture({content:'旧备份未审核'});
  assert.equal(m.get(archived.id).status,'candidate');
  assert.deepEqual(saved,[first.id]);
  assert.deepEqual(capture({title:'  测温　',content:'规范化标题冲突'}),[]);
  assert.equal(saved.length,2);assert.equal(m.get(saved[1]).status,'confirmed');
  assert.equal(m.get(first.id).content,proposal.content);assert.deepEqual(candidates,[]);
});

test('supersedes replaces only the current revision; an outdated or conflicting one is never overwritten',async t=>{
  const {store,project,propose,saved,capture}=fixture(t),m=store.memory;
  const initial=await propose({}),id=initial.id;
  const base={supersedes:id,target_revision:1};
  const update=await propose({...base,content:'记录室外温度'});
  assert.equal(update.id,id);assert.equal(update.status,'confirmed');assert.equal(m.get(id).revision,2);
  assert.deepEqual(saved,[id,id]);
  const stale=await propose({...base,content:'陈旧的提议'});
  assert.equal(stale.status,'revise');assert.deepEqual(saved,[id,id]);
  assert.equal(m.get(id).content,'记录室外温度');
  m.update(id,{revision:2,kind:'fact',title:'人工核对'});
  assert.deepEqual(capture({title:'人工核对',supersedes:id,target_revision:3,content:'修改人工条目'}),[]);
  assert.equal(m.get(id).content,'修改人工条目');assert.equal(m.get(id).user_edited,1);
  const manual=m.create({kind:'fact',title:'手写',content:'用户写的正文',project_id:project.id},{confirmed:true});
  assert.equal((await propose({title:'手写',supersedes:manual.id,target_revision:1,content:'更新手写'})).id,manual.id);
  const ordinary=await propose({title:'另一测点',content:'采集远端'});
  store.memorySync={blockedMemoryIds:()=>new Set([ordinary.id]),rememberCandidate(){}};
  const beside=await propose({title:'另一测点',supersedes:ordinary.id,target_revision:1,content:'条目同步冲突'});
  assert.equal(beside.status,'confirmed');assert.notEqual(beside.id,ordinary.id);assert.equal(m.get(ordinary.id).content,'采集远端');
  store.memorySync.blockedProjectReview=()=>true;
  assert.equal((await propose({title:'第三测点',content:'项目同步冲突'})).status,'confirmed');
  delete store.memorySync;
});

test('omitted scopes stay with the project; global proposals are judged by meaning, not by fixed phrases',async t=>{
  const {store,project,user,propose,capture}=fixture(t);
  for(const kind of ['fact','knowledge','goal','value','preference']){
    const row=await propose({kind,title:kind,content:kind+' 属于项目'});
    assert.equal(store.memory.get(row.id).project_id,project.id);
  }
  const personal={scope:'global',kind:'preference',title:'回答风格',content:'用户喜欢简洁作答',evidence:'我一直偏好简洁作答'};
  for(const [index,evidence] of ['我一直偏好简洁作答','我日常用 Edge 用得最多','我想要看清未来，这是我现在最想做的事情','今天说清楚：别再替我下结论'].entries()){
    if(index)user.content+='\n'+evidence;
    const row=await propose({...personal,title:'第'+index+'条',content:'内容'+index,evidence});
    assert.equal(row.status,'candidate');assert.equal(store.memory.get(row.id).project_id,null);
  }
  for(const fields of [{kind:'knowledge'},{evidence:'用户没有说过的话'},{content:'password: ExampleSecret'}]){
    const before=store.memory.list({view:'candidate'}).total;
    await assert.rejects(propose({...personal,...fields}));
    assert.deepEqual(capture({...personal,...fields}),[]);
    assert.equal(store.memory.list({view:'candidate'}).total,before);
  }
});

test('old rejected digests follow linked projects without spreading new rejections',async t=>{
  const {store,project,proposal,propose,capture}=fixture(t),m=store.memory;
  const old=store.addProject('旧目录',''),peer=store.workbench.create({name:'共用目录'});
  for(const id of [project.id,peer.id])store.db.prepare('INSERT INTO legacy_project_links VALUES(?,?,?,?)').run(old.id,id,'room',new Date().toISOString());
  const oldItem=m.create({...proposal,project_id:old.id});m.remove(oldItem.id,oldItem.revision);
  assert.equal((await propose({})).id,null);assert.deepEqual(capture({}),[]);
  assert.equal(m.create({...proposal,project_id:peer.id},{origin:'assistant',respectRejection:true}),null);
  const local=m.create({...proposal,project_id:project.id,content:'只在本项目拒绝'});
  m.remove(local.id,local.revision);
  assert.ok(m.create({...proposal,project_id:peer.id,content:local.content},{origin:'assistant',respectRejection:true}));
});

test('credentials in title, content or quoted evidence are rejected by create, edit and automatic proposals',async t=>{
  const {store,project,proposal,user,propose}=fixture(t),m=store.memory;
  const sample='api_key=fixtureCredential';
  const entry={...proposal,project_id:project.id};
  for(const field of ['title','content']){
    assert.throws(()=>m.create({...entry,[field]:sample}),/凭据/);
    const row=m.create({...entry,content:'safe '+field});
    assert.throws(()=>m.update(row.id,{revision:row.revision,[field]:sample}),/凭据/);
    await assert.rejects(propose({[field]:sample}),/凭据/);
  }
  assert.throws(()=>m.create(entry,{source:{evidence:sample}}),/凭据/);
  assert.throws(()=>m.create({...entry,evidence:sample}),/凭据/);
  const row=m.create({...entry,content:'safe original'});
  assert.throws(()=>m.update(row.id,{revision:row.revision,evidence:sample}),/凭据/);
  user.content+=' '+sample;
  await assert.rejects(propose({evidence:sample}),/凭据/);
});

test('upgrading an older database protects handwritten and previously revised contents across restarts',t=>{
  const dir=mkdtempSync(join(tmpdir(),'starport-proposal-upgrade-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const file=join(dir,'fixture.sqlite'),initial=new Store(file);
  const project=initial.workbench.create({name:'升级保护'});
  const data={kind:'fact',project_id:project.id,title:'旧记录',content:'手动录入'};
  let manual,edited,untouched;
  try{
    manual=initial.memory.create(data,{confirmed:true});
    edited=initial.memory.create({...data,content:'早期自动提议'},{confirmed:true,origin:'assistant'});
    initial.memory.update(edited.id,{revision:1,content:'用户已经编辑'});
    untouched=initial.memory.create({...data,content:'无人编辑'},{confirmed:true,origin:'assistant'});
    initial.db.exec('ALTER TABLE shared_memories DROP COLUMN user_edited');
  }finally{initial.close();}
  for(let i=0;i<2;i++){
    const reopened=new Store(file);
    try{
      assert.deepEqual([manual,edited,untouched].map(item=>reopened.memory.get(item.id).user_edited),[1,1,0]);
      assert.equal(reopened.memory.get(edited.id).content,'用户已经编辑');
    }finally{reopened.close();}
  }
});
