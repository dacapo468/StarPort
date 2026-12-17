import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acpCatalog, acpLaunchArgs, acpModels, runAcp } from '../src/adapters/acp.mjs';
import { ModelCatalog } from '../src/models.mjs';
import { discover, ProviderRegistry, validateOptions } from '../src/providers.mjs';
import { intersectCompanionPermissions } from '../src/provider-preferences.mjs';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Workflows } from '../src/workflows.mjs';
import { gearFields, isReadOnlyRoomConfig, memberConfigData } from '../src/workflows/records.mjs';

const root=process.cwd();
const model='deepseek/foo#none-thinking';
const productive='minimax-api/MiniMax-M2#thinking';
const fixture=String.raw`
const assert=require('node:assert/strict');
const {createInterface}=require('node:readline');
const [scenario,launch]=process.argv.slice(1);
const send=body=>console.log(JSON.stringify({jsonrpc:'2.0',...body}));
const models=['deepseek/foo#none-thinking','local/middle','minimax-api/MiniMax-M2#thinking','local/last'];
const options=values=>values.map(value=>({value,name:value}));
let model=models[0],effort='default',permission='bypassPermissions',mode='default',intent,turn,questionRequest;
const meta=value=>scenario==='metadata'
  ? {_meta:{'minimax-code/model':value===models[2]?{thinking:{effortOptions:['default','high'],defaultEffort:'default'}}:{}}}
  : {};
if(scenario==='refusal')permission='default';
const modes=()=>({currentModeId:mode,availableModes:options(scenario==='no-plan'?['default']:['default','plan']).map(({value:id,name})=>({id,name}))});
const configs=()=>[
  {id:'model',currentValue:model,options:options(models).map(row=>({...row,...meta(row.value)}))},
  {id:'permissionMode',category:'_permission',currentValue:permission,options:options(['default','auto','bypassPermissions'])},
  ...(model===models[2]||model===models[3]
    ? [{id:'thinkingEffort',category:'thought_level',currentValue:effort,options:options(model===models[2]?['default','high']:['default','max'])}]
    : [])
];
const actions=[];
const finish=outcome=>{
  send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify({actions,outcome})}}}});
  send({id:turn.id,result:{stopReason:'end_turn'}});
};
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params={},result}=JSON.parse(line);
  const reply=result=>send({id,result});
  const fail=(message,code=-32602)=>send({id,error:{code,message}});
  try{
    assert.equal(launch,'acp');
    if(id===101||id===102){
      if(scenario==='runner-expired'&&id===101){
        assert.equal(result.outcome.outcome,'cancelled');
        return send({...questionRequest,id:102});
      }
      return finish(result.outcome);
    }
    if(method==='initialize')return reply({protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}}});
    if(['session/new','session/resume','session/load'].includes(method)){
      if(scenario==='auth')return fail('Authentication required',-32000);
      if(scenario==='load'&&method==='session/resume')return fail('Unknown method',-32601);
      if(method!=='session/new')assert.equal(params.sessionId,'s1');
      if(scenario==='exit'||scenario==='load')mode='plan';
      actions.push(method);
      return reply({sessionId:'s1',configOptions:configs(),modes:modes()});
    }
    if(method==='session/set_config_option'){
      actions.push([params.configId,params.value]);
      if(params.configId==='permissionMode'){
        if(scenario==='fail-permission')return fail('process permission failed');
        permission=params.value;
      }else if(params.configId==='model'){
        assert.ok(models.includes(params.value));model=params.value;effort='high';
      }else if(params.configId==='thinkingEffort')effort=params.value;
      else throw Error('Unexpected config');
      return reply({configOptions:configs()});
    }
    if(method==='session/set_mode'){
      actions.push(['mode',params.modeId]);
      if(scenario==='fail-mode')return fail('session mode failed');
      intent=params.modeId;
      return reply({_meta:{'minimax-code/transition':'next_prompt'}});
    }
    if(method==='session/cancel')return;
    if(method==='session/prompt'){
      turn={id};
      actions.push(['prompt',intent||mode,permission]);
      if(scenario==='refusal')return reply({stopReason:'refusal'});
      const toolCall={toolCallId:'ask-7',title:'Choose an option'};
      const options=scenario==='tool'?[
        {kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'deny'}
      ]:[
        {kind:'allow_once',optionId:'questionnaire:ask-7:aa',name:'First'},
        {kind:'allow_once',optionId:'questionnaire:ask-7:b7',name:scenario==='ambiguous'?'First':'Second'},
        {kind:'reject_once',optionId:'questionnaire:ask-7:cancel',name:'Cancel'}
      ];
      questionRequest={id:101,method:'session/request_permission',params:{sessionId:'s1',toolCall,options}};
      send(questionRequest);
      if(scenario==='expired'||scenario==='runner-expired')send({method:'$/cancel_request',params:{requestId:101}});
      if(scenario==='runner-question')send({method:'$/cancel_request',params:null});
      return;
    }
    throw Error('Unexpected method '+method);
  }catch(error){fail(error.message);}
});`;

const runtime=scenario=>({command:process.execPath,prefixArgs:['-e',fixture,'--',scenario]});
async function turn(scenario,{options={},session,answer,unattended,onEvent}={}){
  let control;
  const events=[];
  await runAcp({provider:'mcode',runtime:runtime(scenario),options,session,cwd:root,prompt:'Fixture',unattended,
    setControl(value){control=value;},
    emit(event){
      events.push(event);
      onEvent?.(event,control);
      if(event.type==='approval'&&answer)control.answer(event.request.id,answer);
    }});
  return {events,...JSON.parse(events.find(event=>event.type==='final-answer').text)};
}

test('mcode advertises native ACP options and preserves model variants and explicit effort metadata',async()=>{
  assert.deepEqual(acpLaunchArgs('mcode'),['acp']);
  const catalog=await acpModels('mcode',runtime('metadata'),root);
  assert.deepEqual(catalog.permissionModes,['default','auto','bypassPermissions','plan']);
  assert.deepEqual(catalog.models[0].effort.choices,[]);
  const thinking=catalog.models.find(row=>row.id===productive).effort;
  assert.deepEqual(thinking.choices.map(choice=>choice.value),['default','high']);
  assert.equal(thinking.defaultLevel,'default');
  assert.deepEqual(catalog.effort.choices,[]);
});

test('mcode leaves permission support unknown when neither ACP source advertises modes',()=>{
  assert.equal(acpCatalog({provider:'mcode'}).permissionModes,null);
  assert.equal(acpCatalog({provider:'mcode',configOptions:[],modes:{currentModeId:'default'}}).permissionModes,null);
  assert.deepEqual(acpCatalog({provider:'mcode',modes:{availableModes:[]}}).permissionModes,[]);
});

test('mcode probes unknown models past absent thought pickers',async()=>{
  const {models}=await acpModels('mcode',runtime('legacy-metadata'),root);
  assert.deepEqual(models.map(row=>row.effort.choices.map(choice=>choice.value)),[[],[],['default','high'],['default','max']]);
});

test('mcode applies process default before planning, preserves wire values, and selects the second questionnaire option',async()=>{
  const result=await turn('metadata',{options:validateOptions('mcode',{model:productive,effort:'default',permissionMode:'plan'}),
    answer:{decision:'accept',answers:{choice:'Second'}}});
  assert.deepEqual(result.actions,['session/new',['model',productive],['thinkingEffort','default'],['permissionMode','default'],['mode','plan'],['prompt','plan','default']]);
  assert.deepEqual(result.outcome,{outcome:'selected',optionId:'questionnaire:ask-7:b7'});
  const approval=result.events.find(event=>event.type==='approval').request;
  assert.equal(approval.kind,'question');
  assert.equal(approval.params.questions[0].allowOther,false);
  assert.deepEqual(approval.params.questions[0].options.map(row=>row.label),['First','Second']);
  assert.equal(result.events.find(event=>event.type==='session').model,productive);
  const selected=await turn('metadata',{options:{model,effort:'',permissionMode:'default'},answer:{decision:'skip'}});
  assert.equal(selected.events.find(event=>event.type==='session').model,model);
});

for(const scenario of ['exit','load'])test('mcode exits persisted planning on '+scenario,async()=>{
  const result=await turn(scenario,{session:'s1',options:{permissionMode:'auto'},unattended:true});
  assert.deepEqual(result.actions,[scenario==='load'?'session/load':'session/resume',
    ['permissionMode','auto'],['mode','default'],['prompt','default','auto']]);
});

test('mcode fails before prompting when either permission handoff fails',async()=>{
  for(const [scenario,message] of [['fail-permission',/process permission failed/],['fail-mode',/session mode failed/],['no-plan',/plan/]])
    await assert.rejects(turn(scenario,{options:{permissionMode:'plan'},unattended:true}),message);
});

test('mcode reapplies a cancelled pre-prompt transition when opening a new connection',async()=>{
  await assert.rejects(turn('metadata',{session:'s1',options:{permissionMode:'plan'},onEvent(event,control){
    if(event.type==='session')control.stop();
  }}),{canceled:true});
  const result=await turn('metadata',{session:'s1',options:{permissionMode:'plan'},unattended:true});
  assert.deepEqual(result.actions,['session/resume',['permissionMode','default'],['mode','plan'],['prompt','plan','default']]);
});

test('mcode cancels skipped, declined, unattended, expired and ambiguous questionnaires',async()=>{
  const cases=[
    ['metadata',{answer:{decision:'skip'}}],
    ['metadata',{answer:{decision:'decline'}}],
    ['metadata',{unattended:true}],
    ['ambiguous',{}],
    ['expired',{onEvent(event,control){
      if(event.type==='approval-resolved')assert.throws(()=>control.answer(event.id,{decision:'accept',answers:{choice:'Second'}}));
    }}]
  ];
  for(const [scenario,config] of cases){
    const result=await turn(scenario,config);
    assert.deepEqual(result.outcome,{outcome:'cancelled'});
    if(scenario==='expired')assert.ok(result.events.some(event=>event.type==='approval-resolved'));
    if(scenario==='ambiguous'||config.unattended)assert.ok(!result.events.some(event=>event.type==='approval'));
  }
});

test('Runner keeps an invalid MiniMax answer pending and excludes invalid or expired answers from history',{timeout:10000},async t=>{
  const store=new Store(':memory:'),workspace=temp(t);
  let scenario='runner-question';
  const registry={resolve:()=>runtime(scenario),probe:async()=>({installed:true,version:'fixture'}),record(){}};
  const runner=new Runner(store,registry,()=>{});
  t.after(async()=>{await runner.close();store.close();});
  const answer=value=>({decision:'accept',answers:{choice:value}});
  const waitForQuestion=async(chatId,suffix)=>{
    const signal=AbortSignal.timeout(5000);
    for(;;){
      const request=runner.state(chatId)?.approvals.find(item=>item.id.endsWith(suffix));
      if(request)return request;
      await delay(10,undefined,{signal});
    }
  };
  const userHistory=id=>store.messages(id).filter(message=>message.role==='user').map(message=>message.content);

  const chat=store.newChat({provider:'mcode',workspace,options:{mcode:{model}}});
  const run=await runner.start(chat.id,'Initial prompt');
  const question=await waitForQuestion(chat.id,'-101');
  for(const value of ['unlisted','',undefined,[],['First','Second'],'questionnaire:ask-7:b7']){
    await assert.rejects(()=>runner.answer(chat.id,question.id,answer(value)),/请选择一个选项/);
    assert.equal(runner.state(chat.id).approvals[0]?.id,question.id);
    assert.equal(runner.active.get(chat.id).message.details.tools.find(tool=>tool.id==='ask-7').status,'pending');
    assert.deepEqual(userHistory(chat.id),['Initial prompt']);
  }
  await runner.answer(chat.id,question.id,answer(['Second']));
  await run.done;
  assert.deepEqual(userHistory(chat.id),['Initial prompt','Choose an option\nSecond']);
  assert.deepEqual(JSON.parse(store.messageById(chat.id,run.assistant.id).content).outcome,
    {outcome:'selected',optionId:'questionnaire:ask-7:b7'});

  scenario='runner-expired';
  const nextChat=store.newChat({provider:'mcode',workspace,options:{mcode:{model}}});
  const nextRun=await runner.start(nextChat.id,'Next prompt');
  const nextQuestion=await waitForQuestion(nextChat.id,'-102');
  const expiredId=nextQuestion.id.replace(/-102$/,'-101');
  await assert.rejects(()=>runner.answer(nextChat.id,expiredId,answer('First')),/失效/);
  assert.deepEqual(userHistory(nextChat.id),['Next prompt']);
  await runner.answer(nextChat.id,nextQuestion.id,answer('Second'));
  await nextRun.done;
  assert.deepEqual(userHistory(nextChat.id),['Next prompt','Choose an option\nSecond']);
});

test('mcode grants ordinary permissions once and rejects unattended permissions',async()=>{
  const allowed=await turn('tool',{answer:{decision:'accept'}});
  assert.equal(allowed.events.find(event=>event.type==='approval').request.kind,'permission');
  assert.deepEqual(allowed.outcome,{outcome:'selected',optionId:'once'});
  assert.deepEqual((await turn('tool',{unattended:true})).outcome,{outcome:'selected',optionId:'deny'});
});

test('mcode login guidance survives model lookup and prompting, and refusals fail the run',async()=>{
  const catalog=await new ModelCatalog(root).get('mcode',runtime('auth'),root);
  assert.equal(catalog.source,'unavailable');
  assert.match(catalog.error,/mcode login/);
  await assert.rejects(turn('auth'),{code:'ACP_AUTH_REQUIRED',message:/mcode login/});
  await assert.rejects(turn('refusal'),/MiniMax Code/);
});

function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'starport-mcode-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return dir;
}
function writePackage(prefix,version='0.8.4',source='',bin={mcode:'./cli.js'},lib=''){
  const directory=join(prefix,lib,'node_modules','@minimax-ai','code');
  mkdirSync(directory,{recursive:true});
  const entry=join(directory,'cli.js');
  writeFileSync(entry,source);
  writeFileSync(join(directory,'package.json'),JSON.stringify({name:'@minimax-ai/code',version,bin}));
  return entry;
}
function managed(t){
  const dir=temp(t),shim=join(dir,'mcode.cmd'),current=join(dir,'current');
  writeFileSync(shim,'@ECHO off');
  return {dir,shim,select:version=>writeFileSync(current,version),
    release:(version,source)=>writePackage(join(dir,'releases',version),version,source)};
}
const find=(command='',searchPath='')=>discover(root,'mcode',command?{command}:{},{searchPath});

test('mcode resolves managed launchers, pinned release overrides and npm global manifests',t=>{
  const installation=managed(t),entry=installation.release('0.8.4');
  installation.select(' 0.8.4\r\n');
  const releaseDir=join(installation.dir,'releases','0.8.4');
  const launcher=join(releaseDir,'.mcode-launcher.cmd');
  writeFileSync(launcher,process.platform==='win32'?'"'+process.execPath+'"'+' "%~dp0node_modules\\@minimax-ai\\code\\cli.js" %*':'#!/bin/sh');
  assert.deepEqual(find(installation.shim),{command:process.execPath,prefixArgs:[entry]});
  assert.deepEqual(find(launcher).prefixArgs,[entry]);
  const posixShim=join(installation.dir,'bin','mcode');
  mkdirSync(join(installation.dir,'bin'));
  writeFileSync(posixShim,'#!/bin/sh');
  assert.deepEqual(find(posixShim).prefixArgs,[entry]);
  const prefix=temp(t),npmShim=join(prefix,process.platform==='win32'?'mcode.cmd':'mcode');
  const npmEntry=writePackage(prefix);
  writeFileSync(npmShim,'fixture');
  assert.deepEqual(find(npmShim).prefixArgs,[npmEntry]);
  assert.deepEqual(find('',prefix).prefixArgs,[npmEntry]);
});

test('mcode discovers the POSIX managed layout from home before PATH is updated',t=>{
  const home=temp(t),managed=join(home,'.minimax-code');
  const release=join(managed,'releases','0.8.4');
  const entry=writePackage(release,'0.8.4','',undefined,'lib');
  writeFileSync(join(managed,'current'),'0.8.4');
  const key=process.platform==='win32'?'USERPROFILE':'HOME';
  const previous=process.env[key];
  process.env[key]=home;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  assert.deepEqual(find(),{command:process.execPath,prefixArgs:[entry]});
});

test('mcode inherits the native permission and continues a native plan when no mode was selected',async()=>{
  const ordinary=await turn('metadata',{unattended:true});
  assert.deepEqual(ordinary.actions,['session/new',['prompt','default','bypassPermissions']]);
  const planning=await turn('exit',{session:'s1',unattended:true});
  assert.deepEqual(planning.actions,['session/resume',['permissionMode','default'],['mode','plan'],['prompt','plan','default']]);
});

test('mcode rejects unsafe current values, escaping release links, and escaping package bins',t=>{
  const installation=managed(t);
  installation.release('valid');
  for(const version of ['.','..','valid/other','valid\\other','valid:other','valid.']){
    installation.select(version);
    assert.equal(find(installation.shim),null,version);
  }
  const outside=temp(t);
  writePackage(outside);
  symlinkSync(outside,join(installation.dir,'releases','escape'),process.platform==='win32'?'junction':'dir');
  installation.select('escape');
  assert.equal(find(installation.shim),null);
  const release=join(installation.dir,'releases','bad-bin');
  writePackage(release,'bad-bin','',{mcode:'../../../foreign.js'});
  writeFileSync(join(release,'foreign.js'),'');
  installation.select('bad-bin');
  assert.equal(find(installation.shim),null);
});

test('mcode rejects a releases directory link that escapes the managed root',t=>{
  const installation=managed(t),outside=temp(t);
  writePackage(join(outside,'0.8.4'));
  symlinkSync(outside,join(installation.dir,'releases'),process.platform==='win32'?'junction':'dir');
  installation.select('0.8.4');
  assert.equal(find(installation.shim),null);
});

test('mcode resolves a package with a string bin',t=>{
  const prefix=temp(t);
  const entry=writePackage(prefix,'0.8.4','','./cli.js');
  const shim=join(prefix,process.platform==='win32'?'mcode.cmd':'mcode');
  writeFileSync(shim,'fixture');
  assert.deepEqual(find(shim),{command:process.execPath,prefixArgs:[entry]});
});

test('mcode upgrades invalidate an in-flight catalog and coalesce concurrent refreshes without moving sessions',{timeout:5000},async t=>{
  const installation=managed(t),releaseOld=installation.release('0.8.4'),releaseNew=installation.release('0.8.5');
  const settings=(_key,fallback)=>_key==='providers'?{mcode:{command:installation.shim}}:fallback;
  const registry=new ProviderRegistry(root,installation.dir,{setting:settings});
  const loads=[];
  let finishOld,finishNew;
  registry.modelCatalog=new ModelCatalog(root,(_provider,runtime)=>new Promise(resolve=>{
    const entry=runtime.prefixArgs[0];loads.push(entry);
    if(entry===releaseOld)finishOld=resolve;else finishNew=resolve;
  }));
  installation.select('0.8.4');
  const previous=await registry.snapshot('mcode');
  const late=registry.models('mcode',root,true);
  while(!finishOld)await delay(1);
  installation.select('0.8.5');
  const current=await registry.snapshot('mcode');
  assert.notEqual(current.fingerprint,previous.fingerprint);
  assert.deepEqual(current.runtime.sessionBinding,previous.runtime.sessionBinding);
  const tabs=[registry.models('mcode',root,true),registry.models('mcode',root,true)];
  while(!finishNew)await delay(1);
  finishNew({source:'native',models:[{id:'new/model#variant'}]});
  assert.deepEqual((await Promise.all(tabs)).map(result=>result.models[0].id),['new/model#variant','new/model#variant']);
  finishOld({source:'native',models:[{id:'old/model'}]});
  assert.equal((await late).models[0].id,'new/model#variant');
  assert.deepEqual(loads,[releaseOld,releaseNew]);
});

test('mcode gears preserve custom model namespaces, variants, default effort and old-room overrides',async t=>{
  const store=new Store(':memory:');
  const workspace=temp(t);
  const runner=new Runner(store,{},()=>{});
  const workflows=new Workflows({store,runner,dataDir:workspace});
  t.after(async()=>{await workflows.close();await runner.close();store.close();});
  assert.deepEqual(gearFields({model,effort:'default'},'mcode'),{model,effort:'default'});
  assert.throws(()=>gearFields({model:'deepseek/foo'},'codex'));
  assert.deepEqual(intersectCompanionPermissions('mcode',{permissionMode:'bypassPermissions'},{permissionMode:'plan'}),{permissionMode:'plan'});
  const legacy={provider:'mcode',model,effort:'default',options:{permissionMode:'plan'}};
  assert.equal(isReadOnlyRoomConfig({...legacy,readOnlyLocked:true},'mcode'),true);
  assert.equal(isReadOnlyRoomConfig({...legacy,options:{permissionMode:'bypassPermissions'}},'mcode'),false);
  assert.equal(memberConfigData({readOnlyLocked:true},legacy).options.permissionMode,'plan');
  assert.equal(memberConfigData({readOnlyLocked:true},legacy).readOnlyLocked,true);
  assert.equal(memberConfigData({readOnlyLocked:true,options:{mode:'plan',permissionMode:'bypassPermissions'}},legacy).options.permissionMode,'plan');
  const mini=workflows.createCompanion({name:'MiniMax',...legacy});
  const room=store.group('Old MiniMax room');
  workflows.addMember(room.id,mini.id);
  const result=workflows.setMemberConfig(room.id,mini.id,{provider:'mcode',model:productive,effort:'default',options:{permissionMode:'auto'}});
  assert.deepEqual([result.config.model,result.config.effort,result.config.options.permissionMode],[productive,'default','auto']);
});
