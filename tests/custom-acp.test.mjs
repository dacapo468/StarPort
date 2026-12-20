import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { discover, runtimeFingerprint, validateOptions } from '../src/providers.mjs';
import { acpLaunchArgs, runAcp } from '../src/adapters/acp.mjs';
import { isCustomAcpProviderId } from '../src/provider-ids.mjs';
import { ChatTransfer } from '../src/chat-transfer.mjs';
import { gearFields } from '../src/workflows/records.mjs';
import { sessionFingerprint } from '../src/context.mjs';

const fixture=fileURLToPath(new URL('./fixtures/custom-acp-cli.mjs',import.meta.url));
const builtins={opencode:['acp'],copilot:['--acp','--stdio']};

async function temporary(t){
  const dir=await mkdtemp(join(tmpdir(),'starport-custom-acp-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return dir;
}

test('replacing a custom ACP script passed after the executable invalidates the runtime fingerprint',async t=>{
  const dir=await temporary(t);
  const script=join(dir,'custom.mjs');
  await writeFile(script,'// build one');
  const runtime={command:process.execPath,acpArgs:[script,'--acp']};
  const before=runtimeFingerprint(runtime);
  assert.equal(runtimeFingerprint(runtime),before);
  await writeFile(script,'// a different build');
  assert.notEqual(runtimeFingerprint(runtime),before);
});

async function isolatedHub(dir){
  for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'])
    process.env[key]=dir;
  const hub=createHub({port:0,dataDir:join(dir,'data')});
  hub.registry.searchPath={current:()=>dirname(process.execPath),refresh:async()=>{}};
  const check=hub.registry.probe.bind(hub.registry);
  hub.registry.probe=(id,...args)=>isCustomAcpProviderId(id)||Object.hasOwn(builtins,id)?check(id,...args):
    Promise.resolve({...hub.registry.definition(id),installed:id==='codex',version:'',statusLabel:'Fixture'});
  const port=await hub.listen();
  assert.notEqual(port,3210);
  return {hub,base:'http://127.0.0.1:'+port};
}

test('new built-in launch flags, modes, login errors and refusals',async()=>{
  for(const [provider,args] of Object.entries(builtins)){
    assert.deepEqual(acpLaunchArgs(provider),args);
    if(provider==='copilot')assert.deepEqual(acpLaunchArgs(provider,{effort:'high'}),[...args,'--effort=high']);
    assert.equal(validateOptions(provider,{permissionMode:'acceptEdits'}).permissionMode,'acceptEdits');
    assert.equal(gearFields({model:'gpt-5.6'},provider).model,'gpt-5.6');
    assert.throws(()=>validateOptions(provider,{permissionMode:'always-run'}),/无效/);
    const run=(scenario,emit=()=>{},session=null)=>runAcp({provider,runtime:{command:process.execPath,prefixArgs:[fixture,scenario]},
      cwd:tmpdir(),options:{model:'bridge-large',effort:'high',permissionMode:'plan'},session,prompt:'fixture',emit,setControl:()=>{}});
    await assert.rejects(run('login'),{code:'ACP_AUTH_REQUIRED'});
    await assert.rejects(run('refusal'),/Fixture refusal/);
    const events=[];
    await run('fixture',event=>events.push(event),'bridge-session');
    assert.match(events.find(event=>event.type==='final-answer').text,/bridge-large\|high\|(?:ask|plan)\|false\|true$/);
  }
});

test('Windows discovers native/npm ACP entries and ignores an unrelated agent command',{skip:process.platform!=='win32'},async t=>{
  const root=await temporary(t);
  const lookup=(id,path)=>discover(root,id,{},{searchPath:path});
  const npm=async(directory,pkg,name,entry,shim)=>{
    const dir=join(root,directory);
    const pkgDir=join(dir,'node_modules',pkg);
    await mkdir(join(pkgDir,'bin'),{recursive:true});
    await writeFile(join(pkgDir,'package.json'),JSON.stringify({name:pkg,bin:{[name]:'bin/'+entry}}));
    const program=join(pkgDir,'bin',entry);
    await writeFile(program,'fixture');
    if(shim)await writeFile(join(dir,name+'.cmd'),shim);
    return {dir,program};
  };
  const a=await npm('first','opencode-ai','opencode','open.exe','@echo off\r\n');
  const b=await npm('second','@opencode/cli','opencode','opencode.exe','"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe" %*\r\n');
  const c=await npm('third','@github/copilot','copilot','cli.js','node "%~dp0\\node_modules\\@github\\copilot\\bin\\cli.js" %*\r\n');
  assert.equal(lookup('opencode',a.dir).command,a.program);
  assert.equal(lookup('opencode',b.dir).command,b.program);
  assert.deepEqual(lookup('copilot',c.dir).prefixArgs,[c.program]);
  await writeFile(join(root,'agent.exe'),'unrelated');
  assert.equal(lookup('cursor',root),null,'Cursor CLI is no longer a built-in provider');
});

test('custom ACP CRUD, request/restore, historical portability and store isolation',{timeout:45000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-custom-acp-api-'));
  let hub,other;
  t.after(async()=>{
    await Promise.all([hub?.close(),other?.close()]);
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  const setup=await isolatedHub(dir);
  hub=setup.hub;
  const {base}=setup;
  const call=async(method,path,data,status=200)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'x-hub-token':hub.token,'Content-Type':'application/json'},
      body:data===undefined?undefined:JSON.stringify(data)});
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result));
    return result;
  };
  const entry={name:'Bridge Lab',command:process.execPath,prefixArgs:[fixture,'local'],args:['--stdio','with space']};
  await call('POST','/providers/custom',{...entry,source:'javascript:alert(1)'},400);
  await call('POST','/providers/custom',{...entry,id:'../../bad'},400);
  await call('POST','/providers/custom',{...entry,env:{AUTH_TOKEN:'never saved'}},400);
  const first=await call('POST','/providers/custom',entry,201);
  const second=await call('POST','/providers/custom',{...entry,args:[]},201);
  assert.deepEqual([first.id,second.id],['acp-bridge-lab','acp-bridge-lab-2']);
  assert.equal(first.version,'bridge---stdio-with space');
  assert.equal(second.version,'bridge-');
  assert.equal(first.statusLabel,'ACP 握手通过');
  assert.deepEqual(first.configuredPrefixArgs,entry.prefixArgs);
  assert.equal(first.configuredCommand,entry.command);
  const listed=(await call('GET','/state')).providers;
  for(const id of [...Object.keys(builtins),first.id,second.id])assert.ok(listed.some(provider=>provider.id===id));
  assert.equal((await call('POST','/providers/refresh',{})).filter(item=>item.custom).length,2);
  const wrong=await call('PUT','/providers/'+second.id,{prefixArgs:[fixture,'v2']});
  assert.equal(wrong.status,'check-failed');
  assert.match(wrong.error,/ACP v1/);
  await call('GET','/providers/acp-not-registered/usage',undefined,404);
  await call('GET','/providers/acp-not-registered/runtime',undefined,404);
  await call('GET','/providers/acp-not-registered/models',undefined,404);
  await call('PATCH','/providers/acp-not-registered/permissions',{},404);
  await call('POST','/chats',{provider:'acp-not-registered',workspace:dir},404);
  const catalog=await call('GET','/providers/'+first.id+'/models?workspace='+encodeURIComponent(dir));
  assert.deepEqual(catalog.models.map(row=>row.id),['bridge-small','bridge-large']);
  assert.ok(catalog.permissionModes.includes('plan'));
  await call('PATCH','/providers/'+first.id+'/permissions',{permissionMode:'plan'});
  const chat=await call('POST','/chats',{provider:first.id,workspace:dir,options:{[first.id]:{model:'bridge-large',effort:'high'}}},201);
  assert.equal(chat.options[first.id].permissionMode,'plan');
  const companion=hub.workflows.createCompanion({name:'Custom Partner',provider:first.id,gears:[
    {id:'local',name:'Local',provider:first.id,model:'bridge-large'},{id:'extra',name:'Other',provider:second.id,model:'gpt-5.6'}
  ],gearVersion:2});
  assert.equal(companion.gears[1].provider,second.id);
  assert.ok(hub.workflows.state().deskFields[first.id].some(field=>field.key==='permissionMode'));
  assert.equal(hub.workflows.state().accessPresets.readonly[first.id].permissionMode,'plan');
  assert.ok(Number.isFinite(hub.compactor.limits(first.id).maxTokens));
  assert.ok(hub.compactor.settings().budgets[first.id]>0);
  await assert.rejects(async()=>hub.workflows.createCompanion({name:'Invalid',provider:'acp-nope'}),{status:404});
  const runtime=hub.registry.resolve(first.id);
  const fp=sessionFingerprint(runtime,chat,{});
  const update=await call('PUT','/providers/'+first.id,{args:['--new'],name:'Bridge Renamed'});
  assert.notEqual(update.runtimeId,first.runtimeId);
  assert.notEqual(sessionFingerprint(hub.registry.resolve(first.id),chat,{}),fp);
  assert.deepEqual(hub.registry.resolve(first.id).sessionBinding.acpArgs,['--new']);
  await hub.runner.start(chat.id,'Try bridge');
  for(let retry=0;hub.runner.active.has(chat.id)&&retry<200;retry++)await delay(25);
  assert.equal(hub.runner.active.has(chat.id),false);
  assert.match(hub.store.messages(chat.id).at(-1).content,/local\|--new\|bridge-large\|high\|plan/);
  await hub.runner.start(chat.id,'HOLD TURN');
  await call('DELETE','/providers/custom/'+first.id,undefined,409);
  await hub.runner.stop(chat.id);
  for(let retry=0;hub.runner.active.has(chat.id)&&retry<200;retry++)await delay(25);
  other=createHub({port:0,dataDir:join(dir,'other')});
  assert.equal(other.registry.resolve(first.id),null);
  await call('DELETE','/providers/custom/'+first.id);
  assert.equal(hub.store.setting('provider.permissions')[first.id],undefined);
  assert.equal(hub.store.setting('verification')[first.id],undefined);
  assert.equal((await call('GET','/chats/'+chat.id)).chat.provider,first.id);
  assert.equal(hub.workflows.companion(companion.id).provider,first.id);
  assert.ok(Number.isFinite(hub.compactor.limits(first.id).maxTokens));
  const transfer=new ChatTransfer(hub.store,hub.attachments).export(chat.id);
  const imported=await new ChatTransfer(other.store,other.attachments).import(transfer,{workspace:dir});
  assert.equal(other.store.chat(imported.chatId).provider,first.id);
  await assert.rejects(hub.runner.start(chat.id,'Deleted'),/已删除/);
  await call('PUT','/providers/'+first.id,{args:[]},404);
  await call('GET','/providers/'+first.id+'/models',undefined,404);
  const next=await call('POST','/providers/custom',entry,201);
  assert.equal(next.id,'acp-bridge-lab-3');
  for(const extension of ['cmd','bat','ps1']){
    const script=join(dir,'unsupported.'+extension);
    await writeFile(script,'this must never run');
    const provider=await call('PUT','/providers/'+second.id,{command:script,prefixArgs:[]});
    assert.equal(provider.installed,false);
    assert.match(provider.error,/node\.exe/);
  }
});
