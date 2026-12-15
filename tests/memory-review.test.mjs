import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/storage.mjs';
import {SharedMemory} from '../src/memory.mjs';
import {MemorySync} from '../src/memory-sync.mjs';
import {contextToolHost, contextToolInstructions} from '../src/context-tools.mjs';

const evidence = '我一直偏好中文回复。本项目每周核对测量记录。';
const input = {kind: 'preference', title: '复核频率', content: '每周核对测量记录', evidence};
const conflict = error => error.status === 409;

function fixture(t, {review = false, legacy = false} = {}) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const project = legacy ? store.addProject('旧项目', '') : store.workbench.create({name:'新项目', manual_review:review});
  const chat = store.newChat({project_id:project.id, project_bound:1, world_visible:0});
  const user = store.message(chat.id, 'user', 'codex', evidence);
  const {memory} = store;
  const apply = fields => memory.applyProposal(chat, {...input, ...fields}, [user]);
  const create = (fields, options) => memory.create({...input, project_id:project.id, ...fields}, {origin:'assistant', ...options});
  const target = (fields, options) => create({content:'每月核对测量记录', ...fields}, {confirmed:true, ...options});
  const host = () => contextToolHost({store,chat,messages:()=>[user]});
  return {store, project, chat, user, memory, apply, create, target, host};
}

for (const review of [false,true]) {
  for (const [name, setup, reason] of [
    ['新增', () => ({}), null],
    ['正常更新', f => replace(f.target()), null],
    ['规范化同名', f => {f.target({title:'ＲＥＶＩＥＷ　　ＲＡＴＥ'});return {title:'review rate'};}, 'same_title'],
    ['同名候选', f => {f.create({content:'候选正文'});return {};}, 'same_title'],
    ['已有待审更新', f => {const target=f.target();f.create({...replace(target), title:'另一个标题', content:'隔日核对'});return replace(target);}, 'pending_update'],
    ['人工编辑', f => replace(f.target({}, {origin:'manual'})), 'user_edited'],
    ['过期版本', f => {const target=f.target();f.apply({...replace(target),content:'每日核对'});if(f.memory.get(target.id).revision===1)f.memory.update(target.id,{revision:1});return replace(target);}, 'stale_revision'],
    ['缺版本', f => ({supersedes:f.target().id}), 'missing_revision'],
    ['条目同步冲突', f => {const target=f.target();block(f,[target.id]);return replace(target);}, 'sync_conflict'],
    ['项目同步冲突', f => {block(f,[],true);return {};}, 'sync_conflict'],
    ['全局记忆', () => ({scope:'global',title:'回复语言',content:'用户偏好中文回复',evidence:'我一直偏好中文回复'}), 'global_scope'],
  ]) {
    test(`审核${review?'开':'关'}：${name}`, t => {
      const f=fixture(t,{review});
      const expected=review&&!['sync_conflict','global_scope'].includes(reason)?'manual_review':reason;
      const result=f.apply(setup(f));
      assert.equal(result.status,expected?'candidate':'saved');
      assert.equal(result.row.review_reason,expected);
      if(expected==='same_title')assert.equal(f.memory.get(result.row.review_related_id).project_id,f.project.id);
    });
  }
}

function replace(target) {return {supersedes:target.id,target_revision:target.revision};}
function block(f,ids,project=false) {
  f.store.memorySync={blockedMemoryIds:()=>new Set(ids),blockedProjectReview:()=>project,rememberCandidate(){}};
}

test('旧项目和备份恢复有各自原因，忽略备份自行声明的关联', t => {
  const f=fixture(t,{legacy:true});
  assert.equal(f.apply({}).row.review_reason,'legacy_project');
  f.memory.import({version:1,items:[{...input,content:'恢复内容',status:'confirmed',review_reason:'same_title',review_related_id:'outside'}]});
  const [row]=f.memory.list({view:'candidate',projectId:null}).items;
  assert.equal(row.review_reason,'backup');
  assert.equal(row.review_related_id,null);
});

test('缺失、过期及未来版本无法直接确认。重新核对须提交当前展示的版本', t => {
  const f=fixture(t), target=f.target();
  const sync=new MemorySync(f.store);
  const missing=f.apply({supersedes:target.id}).row;
  const future=f.apply({supersedes:target.id,target_revision:2,content:'未来版本'}).row;
  const current=f.memory.update(target.id,{revision:1,content:'用户已有改写'});
  const stale=f.apply({...replace(target),content:'旧版本'}).row;
  assert.deepEqual([missing.target_revision,stale.target_revision,future.target_revision],[0,1,2]);
  for(const row of [missing,stale,future]) {
    assert.equal(sync.memoryValue(row).target_base,null);
    assert.throws(()=>f.memory.update(row.id,{revision:row.revision,confirm:true}),conflict);
    assert.throws(()=>f.memory.update(row.id,{revision:row.revision,confirm:true,base_revision:1}),conflict);
  }
  assert.equal(f.memory.get(target.id).content,current.content);
  assert.equal(f.memory.update(stale.id,{revision:stale.revision,confirm:true,base_revision:2}).id,target.id);
});

test('迁移前无法证明来源的基准要求重新核对，已有同步快照不产生变动',t=>{
  const f=fixture(t,{review:true});
  const sync=new MemorySync(f.store);
  const target=f.target(), row=f.apply(replace(target)).row;
  const before=sync.memoryValue(row);
  assert.ok(before.target_base);
  f.store.db.exec('ALTER TABLE shared_memories DROP COLUMN target_revision_verified');
  const upgraded=new SharedMemory(f.store);
  const candidate=upgraded.get(row.id);
  assert.equal(candidate.target_revision,target.revision);
  assert.deepEqual(sync.memoryValue(candidate),before);
  assert.throws(()=>upgraded.update(row.id,{revision:row.revision,confirm:true}),conflict);
  assert.equal(upgraded.update(row.id,{revision:row.revision,confirm:true,base_revision:target.revision}).id,target.id);
});

test('手动创建同正文的待审更新返回 409，普通候选仍可用原流程确认', t => {
  const f=fixture(t,{review:true});
  const target=f.target(), pending=f.apply(replace(target)).row;
  assert.throws(()=>f.memory.create({...input,project_id:f.project.id},{confirmed:true}),
    error=>conflict(error)&&error.message==='已有相同内容的待审更新，请在候选里核对');
  assert.equal(f.memory.get(pending.id).status,'candidate');
  const ordinary=f.apply({title:'普通候选',content:'保存另一项偏好'}).row;
  assert.equal(f.memory.create(ordinary,{confirmed:true}).status,'confirmed');
});

for(const lock of ['candidate','target','project'])test(`确认前拒绝 ${lock} 同步冲突`,t=>{
  const f=fixture(t,{review:true});
  const target=f.target(), row=f.apply(replace(target)).row;
  block(f,lock==='candidate'?[row.id]:lock==='target'?[target.id]:[],lock==='project');
  assert.throws(()=>f.memory.update(row.id,{revision:row.revision,confirm:true,base_revision:target.revision}),
    error=>conflict(error)&&/同步冲突/.test(error.message));
  assert.equal(f.memory.get(row.id).status,'candidate');
});

for(const flag of ['user_edited','source_user_edited'])for(const side of ['candidate','target'])test(`替换保留 ${side} 的 ${flag}`,t=>{
  const f=fixture(t,{review:true});
  const target=f.target(), row=f.apply(replace(target)).row;
  f.store.db.prepare(`UPDATE shared_memories SET ${flag}=1 WHERE id=?`).run(side==='target'?target.id:row.id);
  const saved=f.memory.update(row.id,{revision:row.revision,confirm:true,base_revision:target.revision});
  assert.equal(saved[flag],1);
});

for(const tool of ['read','search'])test(`仅使用当前工具回合 ${tool} 返回的唯一当前版本`,async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  const get=() => host.call('starport_memory_'+tool,tool==='read'?{ids:[target.id],reason:'核对原有记录频率'}:{});
  await get();
  const first=await host.call('starport_memory_propose',{...input,supersedes:target.id});
  assert.deepEqual([first.status,first.scope,first.review_reason],['confirmed','project',null]);
  const stale=await host.call('starport_memory_propose',{...input,supersedes:target.id,content:'只读取过之前的版本'});
  assert.deepEqual([stale.status,stale.review_reason],['candidate','missing_revision']);
  await get();
  const ambiguous=await host.call('starport_memory_propose',{...input,supersedes:target.id,content:'本回合见过两个版本'});
  assert.deepEqual([ambiguous.status,ambiguous.review_reason],['candidate','missing_revision']);
  const next=await f.host().call('starport_memory_propose',{...input,supersedes:target.id,content:'下一回合没有重新读取'});
  assert.deepEqual([next.status,next.review_reason],['candidate','missing_revision']);
});

for(const tool of ['read','search'])test(`并行的 ${tool} 与更新不会共享尚未返回的版本`,async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  const [seen,proposal]=await Promise.all([
    host.call('starport_memory_'+tool,tool==='read'?{ids:[target.id],reason:'检查原记忆记录频率'}:{}),
    host.call('starport_memory_propose',{...input,supersedes:target.id}),
  ]);
  assert.equal(seen.items.find(row=>row.id===target.id).revision,target.revision);
  assert.deepEqual([proposal.status,proposal.review_reason],['candidate','missing_revision']);
  assert.equal(f.memory.get(target.id).revision,target.revision);
});

test('逐个执行同一批工具调用时，提案只用批次开始前已交回模型的版本',async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  host.beginToolBatch();
  try{
    await host.call('starport_memory_read',{ids:[target.id],reason:'检查原记忆记录频率'});
    const proposal=await host.call('starport_memory_propose',{...input,supersedes:target.id});
    assert.deepEqual([proposal.status,proposal.review_reason],['candidate','missing_revision']);
  }finally{host.endToolBatch();}
  assert.equal(f.memory.get(target.id).revision,target.revision);
  const next=await host.call('starport_memory_propose',{...input,supersedes:target.id,content:'下一批次已看到读取结果'});
  // The version is now filled; the batch's own pending update still holds this one for review.
  assert.deepEqual([next.status,next.review_reason],['candidate','pending_update']);
});

test('代码块可使用同一回合确实读取过的版本补齐',async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  await host.call('starport_memory_read',{ids:[target.id],reason:'核对原记忆记录'});
  const assistant={details:{},content:'答复\n```starport-memory\n'+JSON.stringify([{...input,supersedes:target.id}])+'\n```'};
  const saved=[];
  assert.deepEqual(f.memory.capture(f.chat,assistant,[f.user],id=>saved.push(id),{observedRevision:host.observedRevision}),[]);
  assert.deepEqual(saved,[target.id]);
});

test('代码块跳过目标不存在的提案并保存后续合法内容',t=>{
  const f=fixture(t);
  const assistant={details:{},content:'答复\n```starport-memory\n'+JSON.stringify([{...input,supersedes:randomUUID()},{...input,content:'后续合法记录'}])+'\n```'};
  const saved=[];
  assert.deepEqual(f.memory.capture(f.chat,assistant,[f.user],id=>saved.push(id)),[]);
  assert.equal(saved.length,1);
  assert.equal(f.memory.get(saved[0]).content,'后续合法记录');
});

test('正文序列化产生真实跨范围 digest 碰撞，create 和 apply 均拒绝',t=>{
  const f=fixture(t), content=input.content;
  f.memory.create({...input,content:JSON.stringify([f.project.id,content])},{confirmed:true});
  assert.throws(()=>f.create({}),conflict);
  assert.throws(()=>f.apply({}),conflict);
  assert.equal(f.memory.list({projectId:f.project.id}).total,0);
});

test('命令桥提案模板省略 scope，并明确全局范围用途',()=>{
  const prompt=contextToolInstructions('antigravity');
  assert.doesNotMatch(prompt,/--evidence "用户原话" --scope global/);
  assert.match(prompt,/省略即归本项目/);
});
