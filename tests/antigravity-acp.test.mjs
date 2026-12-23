import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {runAntigravity} from '../src/adapters/antigravity.mjs';
import {acpLaunchArgs} from '../src/adapters/acp.mjs';
import {computeChatPromptCache} from '../src/prompt-cache.mjs';
import {deepseekContext} from '../src/context.mjs';

const fixture=resolve('tests/fixtures/antigravity-acp-rpc.mjs');
const http={name:'starport',type:'http',url:'http://127.0.0.1:9/mcp',headers:[]};
async function run(t,scenario,extra={},onEvent=()=>{}){
  const cwd=await mkdtemp(join(tmpdir(),'starport-agy-acp-test-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const events=[];
  let control;
  await runAntigravity({provider:'antigravity',nativeAcp:true,cwd,
    runtime:{command:process.execPath,prefixArgs:[fixture],env:{STARPORT_AGY_ACP_SCENARIO:scenario}},
    options:{mode:'auto',permissionMode:'configured'},prompt:'hello',signal:new AbortController().signal,
    contextMcp:scenario==='continue'?null:{http},...extra,
    emit(event){events.push(event);onEvent(event,control);},setControl(value){control=value;}});
  return events;
}

test('Antigravity ACP flags preserve native sandbox, agent, extra folders and tool approvals',()=>{
  assert.deepEqual(acpLaunchArgs('antigravity',{permissionMode:'allow-all',sandbox:true,agent:'native',additionalDirs:['a','b']}),
    ['acp','--dangerously-skip-permissions','--sandbox','--agent','native','--add-dir','a','--add-dir','b']);
});

test('Antigravity ACP consumes queued input once, streams usage and reads context before a prompt',async t=>{
  let queued=false;
  const events=await run(t,'queue',{
    options:{model:'new',effort:'high',mode:'accept-edits',permissionMode:'configured'},
    images:[{data:'aW1hZ2U=',mime:'image/png'}]
  },(event,control)=>{
    if(event.type==='delta'&&!queued){
      assert.equal(control.inputMode,'queue');
      assert.deepEqual(control.steer('next',{id:'queued'}),{delivery:'queued'});
      queued=true;
    }
  });
  const context=events.filter(e=>e.type==='context');
  assert.ok(context.length);
  assert.ok(context.every(e=>e.context.usedTokens===4&&e.context.model==='new'&&e.context.basis==='acp-usage'));
  assert.ok(events.indexOf(context[0])<events.findIndex(e=>e.type==='delta'));
  assert.deepEqual(events.filter(e=>e.type==='input-consumed'),[{type:'input-consumed',id:'queued'}]);
  assert.ok(events.findIndex(e=>e.type==='input-consumed')<events.findIndex(e=>e.type==='replace'&&e.text==='turn 2'));
  assert.equal(events.at(-1).text,'turn 2');
  const usage=events.findLast(e=>e.type==='usage').usage;
  const rows=['a','b'].map(id=>({id,sessionId:'agy-native-session',provider:'antigravity',usage,status:'complete'}));
  const {summary}=computeChatPromptCache(rows,'antigravity');
  assert.equal(summary.latest.percent,20);assert.equal(summary.cumulative.turns,2);
});

test('Antigravity ACP restores with load when resume is missing and preserves initial usage',async t=>{
  const events=await run(t,'load',{session:'agy-native-session',options:{mode:'default'}});
  assert.equal(events.find(e=>e.type==='context').context.usedTokens,3);
});

test('Antigravity ACP configures legacy model tiers separately and preserves an exact suffixed model ID',async t=>{
  for(const [model,effort,expectedModel,expectedEffort] of [
    ['gemini-4-neon-xhigh',undefined,'gemini-4-neon','xhigh'],
    ['gemini-4-neon','xhigh','gemini-4-neon','xhigh'],
    ['gemini-4-neon-high',undefined,'gemini-4-neon','high'],
    ['gemini-4-neon-high','xhigh','gemini-4-neon','xhigh'],
    ['gemini-4-neon-high-edition-high',undefined,'gemini-4-neon-high-edition-high','low'],
  ]){
    const events=await run(t,'model-tiers',{options:{model,effort,mode:'default'}});
    assert.equal(events.find(event=>event.type==='session').model,expectedModel);
    assert.equal(events.at(-1).text,expectedModel+' / '+expectedEffort);
  }
});

test('Antigravity ACP acknowledges a queued prompt that completes without updates',async t=>{
  const consumed=[];
  await assert.rejects(run(t,'queue-silent',{},(event,control)=>{
    if(event.type==='delta')control.steer('next',{id:'quiet'});
    if(event.type==='input-consumed')consumed.push(event.id);
  }),/未输出文字/);
  assert.deepEqual(consumed,['quiet']);
});

test('Antigravity ACP starts with no MCP when the capability is absent',async t=>{
  const events=await run(t,'no-http');
  assert.equal(events.at(-1).type,'final-answer');
});

test('Antigravity ACP accepts default auto mode without a native mode selector',async t=>{
  const events=await run(t,'no-mode');
  assert.equal(events.at(-1).type,'final-answer');
});

test('Antigravity ACP switches a resumed auto session to native Default when sandbox is off',async t=>{
  const events=await run(t,'sandbox-off',{
    session:'agy-native-session',options:{mode:'auto',permissionMode:'configured',sandbox:false}
  });
  assert.equal(events.at(-1).type,'final-answer');
});

test('Antigravity ACP routes approvals and carries on after an unattended denial',async t=>{
  const approved=await run(t,'approve',{},(event,control)=>{
    if(event.type!=='approval')return;
    assert.deepEqual(event.request.params.autoReview,{reason:'native reason'});
    control.answer(event.request.id,{decision:'accept'});
  });
  assert.equal(approved.at(-1).text,'approved');
  const denied=await run(t,'deny',{unattended:true});
  assert.ok(denied.some(e=>e.type==='tool'&&e.status==='denied'));
  assert.ok(!denied.some(e=>e.type==='approval'));
  assert.equal(denied.at(-1).text,'turn 2');
});

test('Antigravity ACP continues cut-off unattended work on the same native session',async t=>{
  const events=await run(t,'continue',{unattended:true});
  assert.deepEqual(events.filter(e=>e.type==='session').map(e=>e.id),['agy-native-session','agy-native-session']);
  assert.ok(events.some(e=>e.type==='diagnostic'&&e.kind==='antigravity-continued'));
  assert.equal(events.at(-1).type,'final-answer');
});

test('DeepSeek context uses SDK input and cache counters with a verified model window',()=>{
  const usage={inputTokens:30,cacheReadTokens:60,cacheWriteTokens:10,outputTokens:999};
  assert.equal(deepseekContext(usage,200,'deepseek-pro').percent,50);
  assert.equal(deepseekContext(usage,undefined),null);
});
