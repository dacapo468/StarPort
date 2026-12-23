import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {runAcp} from '../src/adapters/acp.mjs';
import {Runner} from '../src/runner.mjs';
import {Store} from '../src/storage.mjs';

const fixture=fileURLToPath(new URL('./fixtures/steer-acp-cli.mjs',import.meta.url));
const methods={opencode:'_session/steering',codebuddy:'session/steer',grok:'_x.ai/interject'};
const png='iVBORw0KGgo=';
const until=async check=>{for(let index=0;index<500;index++){if(check())return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('Fixture did not reach expected state');};

async function launch(t,provider,scenario,extra={}){
  const dir=await mkdtemp(join(tmpdir(),'starport-steer-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const log=join(dir,'log.jsonl'),events=[],controls=[];
  const run=runAcp({provider,runtime:{command:process.execPath,prefixArgs:[fixture,provider,scenario,log]},cwd:dir,options:{},prompt:'start',
    emit:event=>events.push(event),setControl:control=>controls.push(control),...extra});
  run.catch(()=>{});
  const sent=async method=>(await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.method===method).map(row=>row.params);
  return {run,events,controls,sent,control:()=>controls.at(-1),
    ready:()=>until(()=>controls.at(-1)?.canSend?.()&&events.some(event=>event.type==='delta')),
    consumed:()=>events.filter(event=>event.type==='input-consumed').map(event=>event.id),
    answer:()=>events.find(event=>event.type==='final-answer')?.text,
    shown:()=>events.reduce((text,event)=>event.type==='delta'?text+event.text:event.type==='replace'?event.text:text,'')};
}

for(const provider of Object.keys(methods)){
  test(`${provider} takes guidance into the running turn`,async t=>{
    const f=await launch(t,provider,'running');await f.ready();
    assert.equal(f.control().inputMode,'steer');
    assert.deepEqual(await f.control().steer('turn left',{id:'u1',images:[{mime:'image/png',data:png}]}),{delivery:'queued'});
    await f.run;
    assert.deepEqual(f.consumed(),['u1']);
    assert.equal(f.answer(),'first\n\nguided turn left');assert.equal(f.shown(),f.answer());
    assert.equal((await f.sent('session/prompt')).length,1);
    const [params]=await f.sent(methods[provider]);
    assert.deepEqual(params.prompt||params.contentBlocks||params.content,[{type:'text',text:'turn left'},{type:'image',data:png,mimeType:'image/png'}]);
    assert.equal(params.sessionId,'s1');
    if(provider==='grok')assert.deepEqual([params.text,params.interjectionId],['turn left','u1']);
    assert.equal(f.control().canSend(),false);
    await assert.rejects(()=>f.control().steer('too late',{id:'u2'}),/已结束/);
  });

  test(`${provider} without the guidance method sends the message next and stops offering it`,async t=>{
    const f=await launch(t,provider,'old');await f.ready();
    assert.deepEqual(await f.control().steer('turn left',{id:'u1'}),{delivery:'queued'});
    assert.equal(f.control().inputMode,undefined);assert.equal(f.control().steer,undefined);assert.deepEqual(f.consumed(),[]);
    await f.run;
    assert.deepEqual(f.consumed(),['u1']);
    assert.equal(f.answer(),'first\n\nfollow-up turn left');
    assert.equal((await f.sent(methods[provider])).length,1);
  });

  test(`${provider} reports a failed guidance request`,async t=>{
    const f=await launch(t,provider,'failing');await f.ready();
    await assert.rejects(f.control().steer('turn left',{id:'u1'}),/Fixture failure/);
    assert.deepEqual(f.consumed(),[]);assert.equal(f.control().inputMode,'steer');
    await f.control().stop();
    await assert.rejects(f.run,{canceled:true});
  });

  test(`${provider} stops while a guidance request is unanswered`,async t=>{
    const f=await launch(t,provider,'silent');await f.ready();
    const steering=assert.rejects(f.control().steer('turn left',{id:'u1'}));
    await f.control().stop();
    await steering;
    await assert.rejects(f.run,{canceled:true});
    assert.deepEqual(f.consumed(),[]);
  });
}

for(const provider of ['opencode','codebuddy'])for(const scenario of ['refused','late','unread'])
  test(`${provider} sends guidance as the next prompt when the turn ends first (${scenario})`,async t=>{
    const f=await launch(t,provider,scenario);await f.ready();
    await f.control().steer('turn left',{id:'u1',images:[{mime:'image/png',data:png}]});
    await f.run;
    assert.deepEqual(f.consumed(),['u1']);
    const prompts=await f.sent('session/prompt');
    assert.equal(prompts.length,2);
    assert.deepEqual(prompts[1].prompt,[{type:'text',text:'turn left'},{type:'image',data:png,mimeType:'image/png'}]);
    assert.equal(f.answer(),'first\n\nfollow-up turn left');assert.equal(f.shown(),f.answer());
  });

test('Grok answers late guidance in its own turn, which the run waits for',async t=>{
  const f=await launch(t,'grok','background');await f.ready();
  await f.control().steer('turn left',{id:'u1'});
  await f.run;
  assert.deepEqual(f.consumed(),['u1']);
  assert.equal(f.answer(),'first\n\nbackground turn left');
  assert.equal((await f.sent('session/prompt')).length,1);
  assert.deepEqual(f.events.filter(event=>event.type==='usage').at(-1).usage,{inputTokens:3,outputTokens:4});
});

test('Grok guidance that no turn picks up is sent as the next prompt',async t=>{
  const f=await launch(t,'grok','unread');await f.ready();
  await f.control().steer('turn left',{id:'u1'});
  await f.run;
  assert.deepEqual(f.consumed(),['u1']);
  assert.equal(f.answer(),'first\n\nfollow-up turn left');
});

test('OpenCode offers guidance only when it declares support',async t=>{
  const f=await launch(t,'opencode','undeclared');
  await f.run;
  assert.equal(f.answer(),'first');
  assert.ok(f.controls.every(control=>!control.steer&&!control.inputMode));
});

for(const [scenario,reply] of [['running','guided 靠左'],['late','follow-up 靠左']])
  test(`a queued CodeBuddy message is steered through the runner and marked delivered (${scenario})`,async t=>{
    const store=new Store(':memory:'),registry={resolve:()=>({command:process.execPath,prefixArgs:[fixture,'codebuddy',scenario,'-']}),
      probe:async()=>({loggedIn:true}),list:async()=>[],record:()=>{}};
    const runner=new Runner(store,registry,()=>{},{codebuddy:runAcp});
    t.after(async()=>{await runner.close();store.close();});
    const chat=store.newChat({provider:'codebuddy',workspace:process.cwd(),options:{codebuddy:{model:'fixture-model'}}});
    await runner.start(chat.id,'start');
    await until(()=>runner.state(chat.id)?.inputReady&&store.lastAssistant(chat.id)&&runner.live(chat.id)?.run?.inputMode==='steer');
    const runId=runner.state(chat.id).id;
    const row=runner.enqueue(chat.id,{text:'靠左',clientId:randomUUID(),runId}).queued;
    assert.deepEqual(runner.state(chat.id).steerableQueueIds,[row.id]);
    await runner.steerQueued(chat.id,row.id,{revision:row.revision,runId});
    await until(()=>!runner.active.has(chat.id));
    const guided=store.messages(chat.id).find(message=>message.details.guidance);
    assert.equal(guided.content,'靠左');assert.equal(guided.status,'complete');assert.equal(guided.details.guidance.state,'delivered');
    const answer=store.lastAssistant(chat.id);
    assert.equal(answer.status,'complete');assert.equal(answer.content,'first\n\n'+reply);
    assert.deepEqual(store.queue.list(chat.id),[]);
  });
