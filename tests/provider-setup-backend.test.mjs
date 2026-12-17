import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createProviderSetup } from '../src/provider-setup.mjs';
import { SETUP_RECIPES } from '../src/provider-setup-recipes.mjs';
import { PROVIDER_IDS } from '../src/provider-ids.mjs';
import { createHub } from '../src/server.mjs';
import { ProviderRegistry } from '../src/providers.mjs';

test('first-run probes distinguish explicit logout, supported login status and previous verification', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'starport-login-probe-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const registry = Object.create(ProviderRegistry.prototype);
  const saved = { ok:true, fingerprint:'previous' };
  Object.assign(registry, {dataDir, definition:id=>({id}), configuration:()=>undefined,
    store:{setting:key=>key==='verification'? {codex:saved,deepseek:saved,antigravity:saved}:{} }});
  const fixture = mode => ({command:process.execPath,prefixArgs:['-e',`
    const args=process.argv.slice(1).join(' ');
    if(args==='--version') console.log('1');
    if(args==='help login' && '${mode}'!=='older') console.error('  --status      Check current authentication status');
    if(args.startsWith('login ')) {
      if('${mode}'==='out'){console.error('Not logged in');process.exit(1)}
      console.log('private-account-detail');
    }
  `,'--']});
  for(const id of ['codex','antigravity']){
    const out=await registry.check(id,fixture('out'),'new');
    assert.equal(out.loggedIn,false);
    assert.equal(out.previouslyVerified,undefined);
    const signed=await registry.check(id,fixture('in'),'new');
    assert.equal(signed.loggedIn,true);
    assert.doesNotMatch(JSON.stringify(signed.statusLabel),/private-account-detail/);
  }
  assert.equal((await registry.check('antigravity',fixture('older'),'new')).loggedIn,undefined);
  const upgraded=await registry.check('deepseek',fixture('in'),'new');
  assert.equal(upgraded.previouslyVerified,true);
  assert.equal(upgraded.verification,undefined);
  registry.configuration=()=>({command:'changed'});
  assert.equal((await registry.check('deepseek',fixture('in'),'new')).previouslyVerified,undefined);
  assert.equal((await registry.check('codex',fixture('out'),'new')).loggedIn,false);
});

test('switching between two detected programs rechecks the active path and reloads its model menu', async t => {
  const root = await mkdtemp(join(tmpdir(),'starport-program-paths-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dirs = ['first','second'].map(dir=>join(root,dir));
  const name = process.platform==='win32'?'dsh.exe':'dsh';
  const [first,second]=dirs.map(dir=>join(dir,name));
  await Promise.all(dirs.map(dir=>mkdir(dir)));
  await Promise.all([writeFile(first,'First'),writeFile(second,'Second')]);
  const settings=new Map();
  const store={setting:(key,fallback)=>settings.get(key)??fallback,setSetting:(key,value)=>settings.set(key,value)};
  const registry=new ProviderRegistry(root,root,store,{
    searchPath:{current:()=>[...dirs,dirs[0]].join(delimiter),async refresh(){}}
  });
  registry.check=async (id,runtime,fingerprint)=>({
    id,installed:!!runtime,status:runtime?'installed':'missing',runtimeId:fingerprint,command:runtime?.command
  });
  registry.modelCatalog.loader=async (_id,runtime)=>({
    source:'native',models:[{id:await readFile(runtime.command,'utf8')}]
  });
  const service=createProviderSetup({registry,recipes:SETUP_RECIPES});
  const initial=await service.path({id:'deepseek',command:'',prefixArgs:[]});
  assert.equal(initial.paths.active.command,first);
  assert.equal(initial.paths.programs.filter(program=>program.command===first).length,1);
  await registry.modelsForMenu('deepseek',root);
  registry.record('deepseek',false,'old failure',initial.runtimeId);
  const selected=await service.path({id:'deepseek',command:second,prefixArgs:[]});
  assert.equal(selected.paths.programs.find(program=>program.active).command,second);
  assert.equal(selected.verification,null);
  assert.equal((await registry.modelsForMenu('deepseek',root)).models[0].id,'Second');
  await writeFile(first,'First upgraded');
  const reset=await service.path({id:'deepseek',command:'',prefixArgs:['discard']});
  assert.equal(reset.paths.configured,null);
  assert.equal(reset.paths.active.command,first);
  assert.equal(reset.verification,null);
  assert.equal((await registry.modelsForMenu('deepseek',root)).models[0].id,'First upgraded');
  await assert.rejects(service.path({id:'deepseek',command:second,prefixArgs:[42]}),{status:400});
  const removed=await service.path({id:'deepseek',command:join(root,'removed'),prefixArgs:[]});
  assert.equal(removed.status,'missing');
  assert.match(removed.missingCommand,/removed$/);
  assert.ok(removed.paths.programs.some(program=>program.command===second));
});

function fixture(options) {
  const events = [];
  const provider = {id:'codex', installed:true, loggedIn:true};
  let path = String.raw`C:\old-bin`;
  const registry = {
    searchPath:{
      async refresh(force) {
        events.push(['path',force]);
        path = String.raw`C:\new-bin`;
      },
      current:()=>path
    },
    configuration:()=>({command:String.raw`C:\My Tools\codex.exe`}),
    identity:()=> 'runtime-id',
    async snapshot(id,cwd,options) {
      events.push(['snapshot',id,cwd,options]);
      return {runtime:this.configuration(id),fingerprint:'runtime-id'};
    },
    invalidate:id=>events.push(['invalidate',id]),
    async probe(id,refresh,snapshot) {
      events.push(['probe',id,refresh,snapshot]);
      return provider;
    }
  };
  const service = createProviderSetup({registry,recipes:SETUP_RECIPES,platform:'win32',...options});
  return {service,registry,provider,events};
}

test('concurrent checks probe the saved custom path without accepting a command from the request', async () => {
  const {service,registry,events,provider} = fixture();
  await assert.rejects(service.check({id:'codex',command:'another.exe'}), {status:400});
  const results = await Promise.all([service.check({id:'codex'}),service.check({id:'codex'})]);
  assert.deepEqual(results,[provider,provider]);
  assert.deepEqual(events,[
    ['path',true],['snapshot','codex',undefined,{allowUnreachable:true}],['invalidate','codex'],
    ['probe','codex',true,{runtime:registry.configuration('codex'),fingerprint:'runtime-id'}]
  ]);
});

test('a missing explicit path can be reset without exposing prefix arguments', async () => {
  const {service, registry, provider} = fixture();
  Object.assign(provider,{installed:false,status:'missing'});
  registry.configuration = () => ({command:'moved.exe',prefixArgs:['private']});
  assert.deepEqual(await service.check({id:'codex'}), {...provider,missingCommand:'moved.exe'});
  registry.configuration = () => null;
  assert.deepEqual(await service.check({id:'codex'}), provider);
});

test('check rejects a changed fingerprint before or during the probe and allows a retry', async () => {
  const {service,registry,provider,events} = fixture();
  registry.identity = () => 'changed-runtime-id';
  await assert.rejects(service.check({id:'codex'}), {status:409});
  assert.ok(!events.some(([event]) => event === 'probe'));
  registry.identity = () => 'runtime-id';
  const probe = registry.probe;
  registry.probe = async (...args) => {
    registry.identity = () => 'changed-runtime-id';
    return probe(...args);
  };
  await assert.rejects(service.check({id:'codex'}), {status:409});
  registry.probe = probe;
  registry.identity = () => 'runtime-id';
  assert.deepEqual(await service.check({id:'codex'}), provider);
});

test('HTTP setup routes enforce local origin, token, method and strict JSON on both listeners', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'starport-provider-setup-'));
  const {registry,events,provider} = fixture();
  registry.configure=function (id,config) {
    assert.equal(id,'codex');
    this.configuration=()=>config;
  };
  const hub = createHub({dataDir,port:0,mobilePort:0,registry:{...registry,verifications:()=>({})},
    mobileOptions:{scan:()=>({lan:[{name:'Loopback',ip:'127.0.0.1'}]}),probe:async()=>({})}});
  t.after(async()=>{await hub.close();await rm(dataDir,{recursive:true,force:true});});
  const base = `http://127.0.0.1:${await hub.listen()}`;
  const headers = {'X-Hub-Token':hub.token,Origin:base,'Content-Type':'application/json'};
  const path = '/api/providers/setup';
  const post = (route,body,requestHeaders=headers,host=base) =>
    fetch(host+path+'/'+route,{method:'POST',headers:requestHeaders,body:JSON.stringify(body)});
  const catalog = await (await fetch(base+path,{headers})).json();
  assert.deepEqual(Object.keys(catalog.recipes).sort(),[...PROVIDER_IDS].sort());
  assert.equal(catalog.platform,process.platform);
  assert.equal(catalog.local,true);
  assert.equal((await (await fetch(base+path,{headers:{...headers,Forwarded:'for=198.51.100.2'}})).json()).local,false);
  assert.equal((await post('prepare',{id:'codex',action:'install'})).status,404);
  assert.equal((await post('launch',{ticket:'invalid'})).status,404);
  assert.equal((await post('environment',{id:'codex'})).status,404);
  assert.equal((await fetch(base+path+'/check',{headers})).status,405);
  assert.equal((await post('check?command=anything',{id:'opencode'})).status,400);
  for (const input of [{id:'constructor'},{id:'acp-external'}, {id:'codex',command:'arbitrary'},[],null]) {
    assert.equal((await post('check',input)).status,400);
  }
  for (const requestHeaders of [{...headers,Origin:'https://foreign.example'}, {'X-Hub-Token':hub.token},
    {...headers,Forwarded:'for=198.51.100.2'}, {...headers,'X-Forwarded-For':'127.0.0.1'},
    {...headers,'X-Forwarded-Host':'127.0.0.1'}, {...headers,'Sec-Fetch-Site':'same-site'},
    {Origin:base,Cookie:`hub=${hub.token}`}]) {
    assert.equal((await post('check',{id:'codex'},requestHeaders)).status,403);
  }
  const check = await post('check',{id:'codex'});
  assert.equal(check.status,200);
  assert.deepEqual(await check.json(),provider);
  assert.equal(events.at(-1)[3].runtime.command,registry.configuration('codex').command);
  assert.equal((await post('path',{id:'codex',command:'invalid',prefixArgs:[false]})).status,400);
  assert.equal((await post('path',{id:'codex',command:'invalid',prefixArgs:[]},{...headers,Forwarded:'for=198.51.100.2'})).status,403);
  const switched = await post('path',{id:'codex',command:'replacement',prefixArgs:[]});
  assert.equal(switched.status,200,await switched.text());
  assert.equal(events.at(-1)[3].runtime.command,'replacement');
  const mobileConfig=await fetch(base+'/api/mobile/config',{method:'PATCH',headers,body:JSON.stringify({enabled:true})});
  assert.equal(mobileConfig.status,200);
  const mobile=`http://127.0.0.1:${hub.mobileServer.address().port}`;
  const {code} = await hub.mobileLink.issuePairing();
  const paired = await fetch(mobile+'/api/mobile/pair',{method:'POST',body:JSON.stringify({code})});
  assert.equal(paired.status,200);
  const {deviceToken} = await paired.json();
  const mobileHeaders = {'X-Starport-Device':deviceToken,Origin:mobile,'Content-Type':'application/json'};
  const mobileCatalog = await fetch(mobile+path,{headers:mobileHeaders});
  assert.equal(mobileCatalog.status,200);
  assert.equal((await mobileCatalog.json()).local,false);
  assert.equal((await post('check',{id:'codex'},mobileHeaders,mobile)).status,403);
  assert.equal((await post('path',{id:'codex',command:'invalid',prefixArgs:[]},mobileHeaders,mobile)).status,403);
});
