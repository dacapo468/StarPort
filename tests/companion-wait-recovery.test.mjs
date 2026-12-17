import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Workflows } from '../src/workflows.mjs';
import { contextToolHost, contextToolInstructions, CALL_TOOLS } from '../src/context-tools.mjs';

const fixture=fileURLToPath(new URL('./fixtures/antigravity-companion-wait-cli.mjs',import.meta.url));
const runtime={command:process.execPath,prefixArgs:[fixture]};
const registry={resolve:()=>runtime,probe:async()=>({loggedIn:true}),record(){}};
const turns=workspace=>existsSync(join(workspace,'turns.ndjson'))
  ?readFileSync(join(workspace,'turns.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];
const nudges=step=>step.notes.filter(note=>note.includes('已在同一会话提醒'));

async function until(check){
  for(let i=0;i<400;i++){
    const value=check();if(value)return value;
    await delay(20);
  }
  assert.fail('fixture did not reach its expected state');
}

for(const mode of ['stream','exit','running','exhausted','settled','stop']){
  test(`Antigravity companion wait recovery: ${mode}`,{timeout:20000},async t=>{
    const workspace=mkdtempSync(join(tmpdir(),'starport-wait-'));
    writeFileSync(join(workspace,'scenario.json'),JSON.stringify({mode}));
    const store=new Store(':memory:'),release=Promise.withResolvers(),entered=Promise.withResolvers(),finished=[];
    let workerAborted=false;
    const runner=new Runner(store,registry,()=>{},{codex:async({goalObjective,signal,emit})=>{
      if(goalObjective.includes('委派给你的任务\n执行\n')){
        entered.resolve();
        if(mode!=='settled'){
          const abort=()=>{workerAborted=true;};
          signal.addEventListener('abort',abort,{once:true});
          try{await Promise.race([release.promise,delay(18000,null,{signal,ref:false})]);}
          finally{signal.removeEventListener('abort',abort);}
        }
      }
      emit({type:'replace',text:'伙伴交付'});
    }});
    const workflows=new Workflows({store,runner,dataDir:workspace,registry});
    workflows.onFinished=result=>finished.push(result);
    t.after(async()=>{release.resolve();await workflows.close();await runner.close();store.close();rmSync(workspace,{recursive:true,force:true});});
    const room=store.group('协作测试'),chat=store.newChat({group_id:room.id,workspace});
    for(const [id,name,provider] of [['lead','Gemini','antigravity'],['work','Sol','codex'],['audit','Astra','codex']])
      workflows.createCompanion({name,provider,model:'fixture-model'},{id});
    const route=(method,path,data)=>workflows.handle(method,`/api/chats/${chat.id}/collab${path}`,async()=>data);
    const {data:mount}=await route('PUT','',{collabId:'builtin_all_hands',assignments:{commander:'lead',builder:'work',inspector:'audit'}});
    const {data}=await route('POST','/run',{text:'隔离测试'});
    const root=workflows.runs.get(data.run);
    await Promise.race([entered.promise,root.promise.then(()=>assert.fail(JSON.stringify(store.messageById(chat.id,data.message.id).details.workflowRun)))]);
    const worker=[...root.collab.children].find(call=>call.callee.id==='work');
    if(mode==='exhausted'||mode==='settled')assert.equal(root.collab.delegationCollected,true);
    if(mode==='settled'){
      await worker?.promise;
      writeFileSync(join(workspace,'lead-ready'),'');
    }
    if(mode==='stop')workflows.stopRun(root.id,'手动停止测试');
    let queued;
    if(mode==='exhausted'){
      queued=runner.enqueue(chat.id,{text:'后续任务',clientId:'queued-after-failure',collab:{mountId:mount.id}}).queued;
    }
    if(['stream','exit','running'].includes(mode)){
      const resumed=await until(()=>turns(workspace)[1]);
      assert.match(resumed.prompt,new RegExp(`${worker.id} · Sol.*仍在运行`));
      assert.ok(resumed.prompt.includes(`starport_companion_wait --callId "${worker.id}" --seconds 60`));
      assert.equal(root.collab.children.has(worker),true);
      assert.equal(worker.stopped,false);
      if(mode==='stream')await until(()=>{
        const card=store.messageById(chat.id,data.message.id).details.workflowRun;
        return nudges(card.steps.find(step=>step.positionId==='commander')).length;
      });
      release.resolve();
    }
    await root.promise;
    const {workflowRun:card}=store.messageById(chat.id,data.message.id).details;
    const lead=card.steps.find(step=>step.positionId==='commander');
    const workerStep=card.steps.find(step=>step.positionId==='builder');
    const log=turns(workspace);
    assert.match(log[0].prompt,/当前可委派的席位[\s\S]*连续失败 3 次[\s\S]*不会在伙伴完成后自动唤醒/);
    if(['stream','exit','running'].includes(mode)){
      assert.equal(card.status,'done',card.failureReason);
      assert.equal(lead.output,'终稿：伙伴交付');
      assert.equal(workerStep.status,'done');
      assert.equal(workerAborted,false);
      assert.equal(log.length,2);
      assert.equal(log[0].pid===log[1].pid,mode!=='exit');
      assert.equal(log[1].args.includes('--conversation'),mode==='exit');
      assert.equal(nudges(lead).length,1);
      assert.match(nudges(lead)[0],/1\/2/);
    }else if(mode==='stop'){
      assert.equal(card.status,'stopped');
      assert.equal(workerAborted,true);
      assert.equal(log.length,1);
      assert.deepEqual(nudges(lead),[]);
    }else{
      assert.equal(log.length,3);
      assert.deepEqual(nudges(lead).map(note=>note.match(/\d\/2/)[0]),['1/2','2/2']);
      assert.equal(card.status,'failed');
      assert.equal(finished.at(-1).text,card.failureReason);
      assert.equal(finished.at(-1).status,'failed');
      if(mode==='exhausted'){
        assert.match(card.failureReason,/未取回在途伙伴（Sol.*调用已被停止/);
        assert.equal(workerStep.status,'stopped');
        assert.equal(workerAborted,true);
        assert.equal(store.queue.get(chat.id,queued.id).state,'held');
      }else{
        assert.match(log[1].prompt,/Sol.*已结束待取回/);
        assert.match(card.failureReason,/未取回已派发伙伴（Sol/);
        assert.equal(workerStep.status,'done');
      }
    }
  });
}

test('the companion tool host honors abort and explains terminal waits',()=>{
  const controller=new AbortController(),callees=[{name:'Sol',roleId:'builder'}];
  const host=contextToolHost({signal:controller.signal,calls:{callees,collab:true,uncollected:()=>[{callId:'call_1',companion:'Sol',running:true}]}});
  const call=host.definitions.find(row=>row.name==='starport_companion_call');
  assert.match(call.description,/callId immediately.*will not wake you.*starport_companion_wait.*done, failed or stopped.*3 consecutive failures/);
  for(const collab of [false,true]){
    const instructions=contextToolInstructions('antigravity',new Set(CALL_TOOLS),{callees,collab});
    assert.match(instructions,/立即返回 callId.*不会在伙伴完成后自动唤醒.*running.*done、failed 或 stopped.*正在等待/);
  }
  controller.abort();
  assert.equal(host.pendingCallFollowUp(),null);
});
