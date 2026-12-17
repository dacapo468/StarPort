import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';

const fakeRegistry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({}),record:()=>{},list:async()=>Object.values(PROVIDERS).map(p=>({...p,installed:true,statusLabel:'测试'}))};
const at=(s,table,id,column,value)=>s.db.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`).run(value,id);

test('rooms keep the order they are dragged into; new rooms join at the end',()=>{
  const s=new Store(':memory:'),names=()=>s.list().groups.map(g=>g.name);
  const [a,b,c]=['A','B','C'].map((name,i)=>{const g=s.group(name);at(s,'groups',g.id,'created',`2026-01-0${i+1}T00:00:00.000Z`);return g;});
  assert.deepEqual(names(),['A','B','C']);
  s.moveGroup(c.id,a.id);assert.deepEqual(names(),['C','A','B']);
  s.moveGroup(c.id,null);assert.deepEqual(names(),['A','B','C']);
  s.moveGroup(a.id,c.id);assert.deepEqual(names(),['B','A','C']);
  s.group('D');assert.deepEqual(names(),['B','A','C','D']);
  assert.throws(()=>s.moveGroup(b.id,'gone'),e=>e.status===409);
  assert.throws(()=>s.moveGroup('gone',null),e=>e.status===404);
  assert.throws(()=>s.moveGroup(b.id,7),/目标位置无效/);
  assert.deepEqual(names(),['B','A','C','D']);s.close();
});

test('activity in an untouched room moves a chat to the top without assigning a position',()=>{
  const s=new Store(':memory:'),room=s.group('R');
  const a=s.newChat({group_id:room.id}),b=s.newChat({group_id:room.id});
  at(s,'chats',a.id,'updated','2026-01-01T00:00:00.000Z');
  at(s,'chats',b.id,'updated','2026-01-02T00:00:00.000Z');
  assert.deepEqual(s.roomChatIds(room.id),[b.id,a.id]);
  s.message(a.id,'user','codex','new activity');
  assert.deepEqual(s.roomChatIds(room.id),[a.id,b.id]);
  assert.deepEqual([s.chat(a.id).sort_order,s.chat(b.id).sort_order],[null,null]);
  s.close();
});

test('activity in a rearranged room promotes only the active chat and still allows manual changes',()=>{
  const s=new Store(':memory:'),room=s.group('R'),other=s.group('O');
  const make=(title,group,day)=>{const c=s.newChat({group_id:group.id,title});at(s,'chats',c.id,'updated',`2026-01-${day}T00:00:00.000Z`);return c;};
  const one=make('one',room,'01'),two=make('two',room,'02'),three=make('three',room,'03'),elsewhere=make('elsewhere',other,'04');
  const titles=group=>s.roomChatIds(group.id).map(id=>s.chat(id).title);
  assert.deepEqual(titles(room),['three','two','one']);
  s.moveChat(three.id,null);assert.deepEqual(titles(room),['two','one','three']);
  s.message(one.id,'user','codex','new activity');
  assert.deepEqual(titles(room),['one','two','three']);
  assert.deepEqual([s.chat(two.id).sort_order,s.chat(three.id).sort_order],[0,2]);
  const top=s.chat(one.id).sort_order;
  s.message(one.id,'user','codex','more activity');
  assert.equal(s.chat(one.id).sort_order,top);
  s.message(three.id,'user','codex','elsewhere in this room');
  assert.deepEqual(titles(room),['three','one','two']);
  s.moveChat(three.id,two.id);assert.deepEqual(titles(room),['one','three','two']);
  s.newChat({group_id:room.id,title:'four'});assert.deepEqual(titles(room),['four','one','three','two']);
  s.updateChat(elsewhere.id,{group_id:room.id});assert.deepEqual(titles(room),['elsewhere','four','one','three','two']);
  // A room never rearranged keeps sorting by activity; a chat moved into it is unplaced there.
  s.updateChat(two.id,{group_id:other.id});assert.equal(s.chat(two.id).sort_order,null);
  assert.deepEqual(s.list().chats.filter(c=>c.group_id===room.id).map(c=>c.sort_order).sort((x,y)=>x-y),[-2,-1,0,1],'the sidebar receives the saved places');
  assert.throws(()=>s.moveChat(one.id,two.id),e=>e.status===409,'a conversation cannot be dropped into another room');
  assert.throws(()=>s.moveChat('gone',null),e=>e.status===404);
  assert.deepEqual(titles(room),['elsewhere','four','one','three']);s.close();
});

test('ungrouped activity and drag order ignore hidden desks and leave other rooms alone',t=>{
  const s=new Store(':memory:');t.after(()=>s.close());
  const a=s.newChat({title:'a'}),b=s.newChat({title:'b'}),room=s.group('R'),other=s.newChat({group_id:room.id});
  const desk=s.newChat({options:{desk:{parentChatId:a.id}}});
  at(s,'chats',a.id,'updated','2026-01-01T00:00:00.000Z');at(s,'chats',b.id,'updated','2026-01-02T00:00:00.000Z');
  assert.deepEqual(s.roomChatIds(null),[b.id,a.id]);
  s.moveChat(a.id,b.id);assert.deepEqual(s.roomChatIds(null),[a.id,b.id]);
  assert.equal(s.chat(desk.id).sort_order,null);
  const newDesk=s.newChat({options:{desk:{parentChatId:a.id}}});
  assert.equal(newDesk.sort_order,null);
  at(s,'chats',desk.id,'sort_order',-50); // Older versions could assign positions to desks.
  s.message(b.id,'user','codex','ungrouped activity');
  assert.deepEqual(s.roomChatIds(null),[b.id,a.id]);
  assert.equal(s.chat(b.id).sort_order,-1);
  assert.deepEqual(s.chat(other.id),other);
  assert.equal(s.newChat({title:'new visible chat'}).sort_order,-2);
  assert.throws(()=>s.moveChat(desk.id,a.id),e=>e.status===404);
  const before=s.roomChatIds(null),msg=s.message(desk.id,'assistant','codex','desk activity');
  assert.deepEqual(s.roomChatIds(null),before);
  assert.equal(s.chat(desk.id).sort_order,-50);
  assert.equal(s.chat(desk.id).updated,msg.created);
  s.moveChat(other.id,null);
  assert.equal(s.updateChat(desk.id,{group_id:room.id}).sort_order,null);
  assert.deepEqual(s.roomChatIds(room.id),[other.id]);
});

test('mixed positions after deleting a room allow rapid activity, creation and move-in to reach the top',t=>{
  const s=new Store(':memory:');t.after(()=>s.close());
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-01-01T00:00:00.000Z')});
  const room=s.group('R'),other=s.group('O');
  const unplaced=s.newChat({title:'unplaced'});
  const a=s.newChat({group_id:room.id,title:'a'}),b=s.newChat({group_id:room.id,title:'b'});
  const moved=s.newChat({group_id:other.id,title:'moved'});
  s.moveChat(a.id,b.id);
  s.deleteGroup(room.id,{mode:'move'});
  assert.deepEqual(s.roomChatIds(null),[unplaced.id,a.id,b.id]);
  s.message(b.id,'user','codex','activity in mixed order');
  s.updateChat(b.id,{title:'title from first message'});
  assert.equal(s.chat(b.id).sort_order,null);
  assert.deepEqual(s.roomChatIds(null),[b.id,unplaced.id,a.id]);
  const created=s.newChat({title:'created'});
  assert.equal(created.sort_order,null);
  assert.deepEqual(s.roomChatIds(null),[created.id,b.id,unplaced.id,a.id]);
  assert.equal(s.updateChat(moved.id,{group_id:null}).sort_order,null);
  assert.deepEqual(s.roomChatIds(null),[moved.id,created.id,b.id,unplaced.id,a.id]);
});

test('a new queued message promotes its chat, and retrying the same client ID leaves the order alone',t=>{
  const s=new Store(':memory:');t.after(()=>s.close());
  const a=s.newChat({title:'a'}),b=s.newChat({title:'b'});
  s.moveChat(a.id,b.id);
  const input={text:'queued message',clientId:'queue-order'};
  const entry=s.queue.add(b.id,input);
  assert.equal(s.chat(b.id).updated,entry.created);
  assert.deepEqual(s.roomChatIds(null),[b.id,a.id]);
  s.moveChat(b.id,null);
  const before=s.chat(b.id);
  assert.deepEqual(s.queue.add(b.id,input),entry);
  assert.deepEqual(s.chat(b.id),before);
  assert.deepEqual(s.roomChatIds(null),[a.id,b.id]);
});

test('databases from older builds gain the chat order column; the rooms table keeps its old shape',()=>{
  const file=join(mkdtempSync(join(tmpdir(),'hub-order-')),'db.sqlite');let s=new Store(file);
  const room=s.group('old room'),chat=s.newChat({group_id:room.id,title:'old chat'});
  s.db.exec('ALTER TABLE chats DROP COLUMN sort_order;');s.close();
  s=new Store(file);
  assert.equal(s.chat(chat.id).sort_order,null);
  const next=s.group('new room');s.moveGroup(next.id,room.id);
  assert.deepEqual(s.list().groups.map(g=>g.name),['new room','old room']);
  // An older build inserts rooms positionally; that must keep working after this one ran.
  assert.doesNotThrow(()=>s.db.prepare('INSERT INTO groups VALUES(?,?,?)').run('legacy-id','legacy',new Date().toISOString()));
  assert.deepEqual(s.list().groups.map(g=>g.name),['new room','old room','legacy']);s.close();
});

test('HTTP moves projects and conversations and tells every window to redraw the list only',async t=>{
  const hub=createHub({port:0,dataDir:mkdtempSync(join(tmpdir(),'hub-order-http-')),registry:fakeRegistry});const port=await hub.listen();t.after(()=>hub.close());
  const base='http://127.0.0.1:'+port,headers={'X-Hub-Token':hub.token};
  const post=(path,data)=>fetch(base+'/api'+path,{method:'POST',headers,body:JSON.stringify(data)});
  const first=hub.store.workbench.create({name:'first'}),second=hub.store.workbench.create({name:'second'});
  const a=hub.store.newChat({project_id:first.id,project_bound:1,world_visible:0,title:'a'}),b=hub.store.newChat({project_id:first.id,project_bound:1,world_visible:0,title:'b'});
  const events=await fetch(base+'/api/events',{headers}),reader=events.body.getReader(),seen=[];
  t.after(()=>reader.cancel().catch(()=>{}));
  const refreshes=async()=>{for(let i=0;i<20&&!seen.some(chunk=>/event: refresh/.test(chunk));i++){const {value,done}=await reader.read();if(done)break;seen.push(new TextDecoder().decode(value));}return seen.join('');};
  assert.equal((await post('/workbench/projects/'+second.id+'/move',{before:first.id})).status,200);
  assert.match(await refreshes(),/event: refresh\ndata: \{\}/);
  assert.equal((await post('/workbench/chats/'+a.id+'/move',{before:b.id})).status,200);
  const state=await(await fetch(base+'/api/state?surface=workbench',{headers})).json();
  assert.deepEqual(state.projects.map(g=>g.name),['second','first']);
  assert.deepEqual(state.chats.filter(chat=>chat.project_id===first.id).sort((a,b)=>a.sort_order-b.sort_order).map(chat=>chat.id),[a.id,b.id]);
  assert.equal((await post('/workbench/chats/'+a.id+'/move',{before:'not-in-project'})).status,409);
  assert.equal((await post('/workbench/chats/missing/move',{before:null})).status,404);
  assert.equal((await fetch(base+'/api/workbench/projects/'+first.id+'/move',{method:'DELETE',headers})).status,404);
  assert.ok(hub.store.workbench.list().some(g=>g.id===first.id),'only the delete route removes a project');
});

test('HTTP activity changes sidebar order in state and background live status, then can be dragged again',async t=>{
  const hub=createHub({port:0,dataDir:mkdtempSync(join(tmpdir(),'hub-order-activity-')),registry:fakeRegistry,
    implementations:{codex:async({emit})=>emit({type:'replace',text:'test reply'})}});
  t.after(()=>hub.close());
  const base='http://127.0.0.1:'+(await hub.listen()),headers={'X-Hub-Token':hub.token};
  const get=async path=>{
    const response=await fetch(base+'/api'+path,{headers});
    assert.equal(response.status,200);
    return response.json();
  };
  const post=(path,data)=>fetch(base+'/api'+path,{method:'POST',headers,body:JSON.stringify(data)});
  const room=hub.store.group('activity');
  const [a,b,c]=['a','b','c'].map(title=>hub.store.newChat({group_id:room.id,title,workspace:process.cwd(),options:{codex:{model:'fixture-model'}}}));
  const ranks=rows=>[a,b,c].map(({id})=>rows.find(row=>row.id===id).sort_order);
  assert.equal((await post('/chats/'+a.id+'/move',{before:b.id})).status,200);
  assert.equal((await post('/chats/'+c.id+'/move',{before:null})).status,200);
  assert.deepEqual(ranks((await get('/state')).chats),[0,1,2]);

  const response=await post('/chats/'+c.id+'/messages',{text:'promote this chat'});
  assert.equal(response.status,202);
  await hub.runner.active.get(c.id)?.done;
  const state=await get('/state'),live=await get('/live?chatId='+a.id);
  assert.deepEqual(ranks(state.chats),[0,1,-1]);
  assert.deepEqual(ranks(live.chatStatuses),[0,1,-1]);
  const status=live.chatStatuses.find(row=>row.id===c.id);
  assert.equal(status.updated,state.chats.find(row=>row.id===c.id).updated);
  assert.ok(status.last_assistant_sequence>0);

  assert.equal((await post('/chats/'+c.id+'/move',{before:b.id})).status,200);
  assert.deepEqual(ranks((await get('/state')).chats),[0,2,1]);
  const afterDrag=await get('/live?chatId='+a.id);
  assert.deepEqual(ranks(afterDrag.chatStatuses),[0,2,1]);
  assert.equal(afterDrag.chatStatuses.find(row=>row.id===c.id).last_assistant_sequence,status.last_assistant_sequence);
});
