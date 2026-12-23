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

function fixture(t, {legacy = false} = {}) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const project = legacy ? store.addProject('旧项目', '') : store.workbench.create({name:'新项目'});
  const chat = store.newChat({project_id:project.id, project_bound:1, world_visible:0});
  const user = store.message(chat.id, 'user', 'codex', evidence);
  const {memory} = store;
  const apply = fields => memory.applyProposal(chat, {...input, ...fields}, [user]);
  const create = (fields, options) => memory.create({...input, project_id:project.id, ...fields}, {origin:'assistant', ...options});
  const target = (fields, options) => create({content:'每月核对测量记录', ...fields}, {confirmed:true, ...options});
  const host = () => contextToolHost({store,chat,messages:()=>[user]});
  // A proposal that an earlier version held for review.
  const held = (target, fields) => create({...target && replace(target), ...fields}, {source:{chat,message:user,provider:'codex',evidence}});
  return {store, project, chat, user, memory, apply, create, target, host, held};
}

// replaced: the original record takes the new text. Otherwise both texts are kept.
for (const [name, setup, replaced] of [
  ['新增', () => ({})],
  ['旧项目新增', () => ({}), false, {legacy:true}],
  ['正常更新', f => replace(f.target()), true],
  ['更新人工编辑过的条目', f => replace(f.target({}, {origin:'manual'})), true],
  ['规范化同名', f => {f.target({title:'ＲＥＶＩＥＷ　　ＲＡＴＥ'});return {title:'review rate'};}],
  ['已有旧版待审更新', f => {const target=f.target();f.held(target,{content:'隔日核对'});return replace(target);}, true],
  ['过期版本', f => {const target=f.target();f.memory.update(target.id,{revision:1,content:'每日核对'});return replace(target);}],
  ['缺版本', f => ({supersedes:f.target().id})],
  ['条目同步冲突', f => {const target=f.target();block(f,[target.id]);return replace(target);}],
  ['项目同步冲突', f => {const target=f.target();block(f,[],true);return replace(target);}],
  ['旧版审核开关仍开着', f => {f.store.workbench.update(f.project.id,{manual_review:true});return {};}],
]) test('项目记忆直接保存：'+name, (t) => {
  const f=fixture(t,name.startsWith('旧项目')?{legacy:true}:{}), fields=setup(f);
  const before=f.memory.list({projectId:f.project.id}).total;
  const {row,status}=f.apply(fields);
  assert.deepEqual([status,row.status,row.content],['saved','confirmed',input.content]);
  assert.equal(f.memory.list({projectId:f.project.id}).total,before+(replaced?0:1));
  assert.equal(row.id===fields.supersedes,!!replaced);
});

test('全局记忆仍需用户确认', t => {
  const {row,status}=fixture(t).apply({scope:'global',title:'回复语言',content:'用户偏好中文回复',evidence:'我一直偏好中文回复'});
  assert.deepEqual([status,row.status,row.review_reason],['candidate','candidate','global_scope']);
});

test('工具遇到同名或版本不符时不保存，交回现有条目供模型合并后重交', async t => {
  const f=fixture(t), target=f.target(), host=f.host();
  const same=await host.call('starport_memory_propose',input);
  assert.deepEqual([same.status,same.reason],['revise','same_title']);
  assert.deepEqual(same.current,{id:target.id,revision:1,kind:target.kind,title:target.title,content:target.content});
  assert.equal(f.memory.list({projectId:f.project.id}).total,1);
  const merged=await host.call('starport_memory_propose',{...input,supersedes:same.current.id,target_revision:same.current.revision});
  assert.deepEqual([merged.status,merged.id],['confirmed',target.id]);
  const stale=await host.call('starport_memory_propose',{...input,content:'依据旧版本改写',...replace(target)});
  assert.deepEqual([stale.status,stale.reason,stale.current.revision],['revise','stale_revision',2]);
  assert.equal(f.memory.get(target.id).content,input.content);
});

test('读不到共同记忆时，同名提案另存一条，不交回现有正文', async t => {
  for(const disabled of [true,false]){
    const f=fixture(t);f.target();
    if(disabled)f.memory.configure({enabled:false});
    const host=contextToolHost({store:f.store,chat:f.chat,messages:()=>[f.user],...disabled?{}:{tools:new Set(['starport_memory_propose'])}});
    const result=await host.call('starport_memory_propose',input);
    assert.equal(result.status,'confirmed');assert.equal(result.current,undefined);
    assert.equal(f.memory.list({projectId:f.project.id}).total,2);
  }
});

test('旧版留下的项目候选自动保存，仍需用户决定的条目不动', t => {
  const f=fixture(t);
  const target=f.target({title:'可更新'}), changed=f.target({title:'已改动',content:'原文'});
  const update=f.held(target,{content:'新正文'}), stale=f.held(changed,{content:'依据旧原文的改写'}), plain=f.held(null,{content:'独立候选'});
  f.memory.update(changed.id,{revision:1,content:'用户后来的改写'});
  const manual=f.create({content:'用户手动候选'},{origin:'manual'}), backup=f.create({content:'备份候选'},{origin:'backup'});
  const global=f.memory.create({...input,content:'全局候选'},{origin:'assistant'});
  const legacy=f.held(null,{content:'旧目录的争议副本'}), blocked=f.held(null,{content:'同步冲突中'});
  const legacyId='11111111-1111-8111-a111-111111111111';
  f.store.db.prepare('UPDATE shared_memories SET id=? WHERE id=?').run(legacyId,legacy.id);
  block(f,[blocked.id]);
  assert.equal(f.memory.settleProjectCandidates(),3);
  assert.equal(f.memory.get(target.id).content,'新正文');
  assert.throws(()=>f.memory.get(update.id),{status:404});
  assert.equal(f.memory.get(changed.id).content,'用户后来的改写');
  for(const id of [stale.id,plain.id]){
    const row=f.memory.get(id);
    assert.deepEqual([row.status,row.supersedes,row.review_reason],['confirmed',null,null]);
  }
  for(const id of [manual.id,backup.id,global.id,legacyId,blocked.id])assert.equal(f.memory.get(id).status,'candidate');
  assert.equal(f.memory.settleProjectCandidates(),0);
  block(f,[]);
  assert.equal(f.memory.settleProjectCandidates(),1);
});

function replace(target) {return {supersedes:target.id,target_revision:target.revision};}
function block(f,ids,project=false) {
  f.store.memorySync={blockedMemoryIds:()=>new Set(ids),blockedProjectReview:()=>project,rememberCandidate(){}};
}

test('备份恢复仍需确认，忽略备份自行声明的关联', t => {
  const f=fixture(t);
  f.memory.import({version:1,items:[{...input,content:'恢复内容',status:'confirmed',review_reason:'same_title',review_related_id:'outside'}]});
  const [row]=f.memory.list({view:'candidate',projectId:null}).items;
  assert.equal(row.review_reason,'backup');
  assert.equal(row.review_related_id,null);
});

test('缺失、过期及未来版本无法直接确认。重新核对须提交当前展示的版本', t => {
  const f=fixture(t), target=f.target();
  const sync=new MemorySync(f.store);
  const missing=f.held(null,{supersedes:target.id});
  const future=f.held(null,{supersedes:target.id,target_revision:2,content:'未来版本'});
  const current=f.memory.update(target.id,{revision:1,content:'用户已有改写'});
  const stale=f.held(target,{content:'旧版本'});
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
  const f=fixture(t);
  const sync=new MemorySync(f.store);
  const target=f.target(), row=f.held(target);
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
  const f=fixture(t);
  const target=f.target(), pending=f.held(target);
  assert.throws(()=>f.memory.create({...input,project_id:f.project.id},{confirmed:true}),
    error=>conflict(error)&&error.message==='已有相同内容的待审更新，请在候选里核对');
  assert.equal(f.memory.get(pending.id).status,'candidate');
  const ordinary=f.held(null,{title:'普通候选',content:'保存另一项偏好'});
  assert.equal(f.memory.create(ordinary,{confirmed:true}).status,'confirmed');
});

for(const lock of ['candidate','target','project'])test(`确认前拒绝 ${lock} 同步冲突`,t=>{
  const f=fixture(t);
  const target=f.target(), row=f.held(target);
  block(f,lock==='candidate'?[row.id]:lock==='target'?[target.id]:[],lock==='project');
  assert.throws(()=>f.memory.update(row.id,{revision:row.revision,confirm:true,base_revision:target.revision}),
    error=>conflict(error)&&/同步冲突/.test(error.message));
  assert.equal(f.memory.get(row.id).status,'candidate');
});

for(const flag of ['user_edited','source_user_edited'])for(const side of ['candidate','target'])test(`替换保留 ${side} 的 ${flag}`,t=>{
  const f=fixture(t);
  const target=f.target(), row=f.held(target);
  f.store.db.prepare(`UPDATE shared_memories SET ${flag}=1 WHERE id=?`).run(side==='target'?target.id:row.id);
  const saved=f.memory.update(row.id,{revision:row.revision,confirm:true,base_revision:target.revision});
  assert.equal(saved[flag],1);
});

for(const tool of ['read','search'])test(`仅使用当前工具回合 ${tool} 返回的唯一当前版本`,async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  const get=() => host.call('starport_memory_'+tool,tool==='read'?{ids:[target.id],reason:'核对原有记录频率'}:{});
  await get();
  const first=await host.call('starport_memory_propose',{...input,supersedes:target.id});
  assert.deepEqual([first.status,first.scope],['confirmed','project']);
  const stale=await host.call('starport_memory_propose',{...input,supersedes:target.id,content:'只读取过之前的版本'});
  assert.deepEqual([stale.status,stale.reason],['revise','missing_revision']);
  await get();
  const ambiguous=await host.call('starport_memory_propose',{...input,supersedes:target.id,content:'本回合见过两个版本'});
  assert.deepEqual([ambiguous.status,ambiguous.reason],['revise','missing_revision']);
  const next=await f.host().call('starport_memory_propose',{...input,supersedes:target.id,content:'下一回合没有重新读取'});
  assert.deepEqual([next.status,next.reason],['revise','missing_revision']);
});

for(const tool of ['read','search'])test(`并行的 ${tool} 与更新不会共享尚未返回的版本`,async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  const [seen,proposal]=await Promise.all([
    host.call('starport_memory_'+tool,tool==='read'?{ids:[target.id],reason:'检查原记忆记录频率'}:{}),
    host.call('starport_memory_propose',{...input,supersedes:target.id}),
  ]);
  assert.equal(seen.items.find(row=>row.id===target.id).revision,target.revision);
  assert.deepEqual([proposal.status,proposal.reason],['revise','missing_revision']);
  assert.equal(f.memory.get(target.id).revision,target.revision);
});

test('逐个执行同一批工具调用时，提案只用批次开始前已交回模型的版本',async t=>{
  const f=fixture(t), target=f.target(), host=f.host();
  host.beginToolBatch();
  try{
    await host.call('starport_memory_read',{ids:[target.id],reason:'检查原记忆记录频率'});
    const proposal=await host.call('starport_memory_propose',{...input,supersedes:target.id});
    assert.deepEqual([proposal.status,proposal.reason],['revise','missing_revision']);
  }finally{host.endToolBatch();}
  assert.equal(f.memory.get(target.id).revision,target.revision);
  const next=await host.call('starport_memory_propose',{...input,supersedes:target.id,content:'下一批次已看到读取结果'});
  assert.deepEqual([next.status,next.id],['confirmed',target.id]);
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
