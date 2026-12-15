import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/storage.mjs';

test('project memory links follow current source membership in both item and list views',t=>{
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const a=store.workbench.create({name:'甲'}),b=store.workbench.create({name:'乙'});
  const chat=store.newChat({title:'原始决议',project_id:a.id,project_bound:1,world_visible:0});
  const msg=store.message(chat.id,'user','codex','原始决议内容');
  const source={chat,message:msg,evidence:msg.content};
  const {id}=store.memory.create({project_id:a.id,kind:'knowledge',title:'项目决议',content:msg.content},{confirmed:true,source});
  function check(allowed){
    const results=[store.memory.get(id),store.memory.list({projectId:a.id}).items[0],store.memory.list().items[0]];
    for(const row of results){
      assert.equal(row.source_chat,allowed?chat.id:null);
      assert.equal(row.source_message,allowed?msg.id:null);
      assert.equal(row.source_title,chat.title);
      assert.equal(row.project_id,a.id);
    }
  }
  check(true);
  store.workbench.moveChat(chat.id,b.id);check(false);
  store.workbench.moveChat(chat.id,null);check(false);
  store.workbench.moveChat(chat.id,a.id);check(true);
});
