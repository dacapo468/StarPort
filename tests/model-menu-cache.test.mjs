import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';
import { ProviderRegistry } from '../src/providers.mjs';
import { Runner } from '../src/runner.mjs';

function fixture(t, provider='codex'){
  const dir=mkdtempSync(join(tmpdir(),'starport-model-menu-'));
  const entry=join(dir,'tool.mjs'),file=join(dir,'model-catalog-cache.json');
  writeFileSync(entry,'one');
  const store=new Store(':memory:');
  store.setSetting('providers',{[provider]:{command:process.execPath,prefixArgs:[entry]}});
  const registries=[];
  const registry=()=>{
    const registry=new ProviderRegistry(dir,dir,store);
    registries.push(registry);
    registry.modelCatalog.loader=async()=>({source:'native',models:[{id:readFileSync(entry,'utf8')} ]});
    return registry;
  };
  t.after(async()=>{
    await Promise.all(registries.map(registry=>registry.menu.writing));
    store.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
  });
  return {dir,entry,file,registry,store};
}

test('menu persists only the allowlist, returns disk hits before probing and measures warm reads',async t=>{
  const f=fixture(t),first=f.registry();
  first.modelCatalog.loader=async()=>({models:[{id:'one',label:'One',env:'SECRET',serviceTiers:[{id:'priority',token:'SECRET'}]}],source:'native',error:'SECRET'});
  await first.models('codex',f.dir);
  await first.menu.writing;
  const json=readFileSync(first.menu.shard(first.menuKey('codex',f.dir)),'utf8');
  assert.ok(!json.includes('SECRET'));
  assert.ok(!json.includes(f.dir.split('starport-model-menu-').pop()));
  const restarted=f.registry();
  let launches=0;
  restarted.modelCatalog.loader=async()=>{launches++;throw Error('unexpected CLI');};
  const begin=performance.now();
  const disk=await restarted.modelsForMenu('codex',f.dir);
  const elapsed=performance.now()-begin;
  assert.deepEqual(disk.models,[{id:'one',label:'One',serviceTiers:[{id:'priority'}]}]);
  assert.equal(disk.stale,undefined);
  assert.equal(disk.refreshing,undefined);
  const samples=[];
  for(let i=0;i<1100;i++){
    const start=performance.now();
    const result=await restarted.modelsForMenu('codex',f.dir);
    if(i>=100)samples.push(performance.now()-start);
    assert.equal(result.stale,undefined);
  }
  samples.sort((a,b)=>a-b);
  t.diagnostic('disk first read '+elapsed.toFixed(3)+' ms; warm n=1000 p50 '+samples[500].toFixed(3)+' ms, p95 '+samples[950].toFixed(3)+' ms, p99 '+samples[990].toFixed(3)+' ms');
  assert.ok(samples[950]<1);
  assert.equal(launches,0);
});

test('upgrade while closed serves the saved runtime and refreshes it once',async t=>{
  const f=fixture(t),oldRegistry=f.registry();
  const old=await oldRegistry.models('codex',f.dir);
  await oldRegistry.menu.writing;
  writeFileSync(f.entry,'replacement');
  const restarted=f.registry();
  let launches=0;
  const load=restarted.modelCatalog.loader;
  restarted.modelCatalog.loader=(...args)=>{launches++;return load(...args);};
  const result=await restarted.modelsForMenu('codex',f.dir);
  assert.equal(result.stale,true);
  assert.equal(result.runtimeId,old.runtimeId);
  assert.equal(launches,0);
  await [...restarted.menu.entries.values()][0].pending;
  const updated=await restarted.modelsForMenu('codex',f.dir);
  assert.equal(updated.models[0].id,'replacement');
  assert.notEqual(updated.runtimeId,old.runtimeId);
  assert.equal(launches,1);
});

test('menu serves the old runtime immediately, coalesces and rejects a superseded upgrade',async t=>{
  const f=fixture(t),r=f.registry(),old=await r.modelsForMenu('codex',f.dir);
  let release,entered,notices=[];
  const blocked=new Promise(resolve=>{entered=resolve;});
  r.onCatalogChange=data=>notices.push(data);
  r.modelCatalog.loader=async()=>{
    const id=readFileSync(f.entry,'utf8');
    if(id==='two'){entered();await new Promise(resolve=>{release=resolve;});}
    return {source:'native',models:[{id}]};
  };
  writeFileSync(f.entry,'two');
  const stale=await r.modelsForMenu('codex',f.dir);
  assert.equal(stale.runtimeId,old.runtimeId);
  assert.equal(stale.refreshing,true);
  assert.equal(stale.models[0].id,'one');
  const entry=[...r.menu.entries.values()][0];
  await blocked;
  writeFileSync(f.entry,'three');
  const latest=await r.models('codex',f.dir);
  assert.equal(latest.models[0].id,'three');
  release();
  await entry.pending;
  await r.menu.writing;
  assert.equal(notices.at(-1).runtimeId,latest.runtimeId);
  assert.equal((await r.modelsForMenu('codex',f.dir)).models[0].id,'three');
  assert.ok(!readFileSync(r.menu.shard(r.menuKey('codex',f.dir)),'utf8').includes('"two"'));
});

test('DeepSeek invalidates on CLI settings and desktop profile patches and rebuilds corrupt disk data',async t=>{
  const f=fixture(t,'deepseek'),oldHome=process.env.DSH_HOME;
  process.env.DSH_HOME=f.dir;
  t.after(()=>{if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;});
  writeFileSync(f.file,'{truncated');
  const r=f.registry(),get=()=>r.modelsForMenu('deepseek',f.dir);
  let calls=0;
  r.modelCatalog.loader=async()=>({source:'configured',models:[{id:String(++calls)}]});
  assert.equal((await get()).models[0].id,'1');
  for(const path of ['settings.yaml','profiles/desktop/cordis.patch.yml','profiles/sdk/cordis.patch.yml']){
    if(path.includes('/'))mkdirSync(join(f.dir,path,'..'),{recursive:true});
    writeFileSync(join(f.dir,path),'changed');
    const stale=await get();
    assert.equal(stale.stale,true);
    await [...r.menu.entries.values()][0].pending;
  }
  assert.equal(calls,4);
  await r.menu.writing;
  assert.equal(JSON.parse(readFileSync(f.file)).version,2);
});

test('DeepSeek known capabilities retain both channels and context limits after reloading the cache',async t=>{
  const f=fixture(t,'deepseek'),first=f.registry();
  const models=[
    {id:'shared',provider:'deepseek-account',contextWindow:310000,effort:{source:'native',choices:[{value:'off'}],defaultLevel:'off'}},
    {id:'shared',provider:'deepseek-official',contextWindow:420000}
  ];
  first.modelCatalog.loader=async()=>({source:'native',models});
  await first.models('deepseek',f.dir);
  await first.menu.writing;
  const reread=f.registry();
  reread.modelCatalog.loader=async()=>assert.fail('Known metadata should load from the cache');
  assert.deepEqual(reread.knownModels('deepseek',reread.resolve('deepseek'),f.dir)?.models,models);
});

test('isolated HTTP menu returns stale immediately and notifies authenticated SSE clients on replacement',async t=>{
  const f=fixture(t),hub=createHub({dataDir:f.dir,port:0,mobilePort:0});
  hub.registry.configure('codex',{command:process.execPath,prefixArgs:[f.entry]});
  let release;
  hub.registry.modelCatalog.loader=async()=>{
    const id=readFileSync(f.entry,'utf8');
    if(id==='two')await new Promise(resolve=>{release=resolve;});
    return {source:'native',models:[{id}]};
  };
  const port=await hub.listen(),base='http://127.0.0.1:'+port;
  const headers={'X-Hub-Token':hub.token};
  const controller=new AbortController();
  const get=async()=> {
    const response=await fetch(base+'/api/providers/codex/models?preferCache=1&workspace='+encodeURIComponent(f.dir),{headers});
    assert.equal(response.status,200);
    return response.json();
  };
  try{
    const events=await fetch(base+'/api/events',{headers,signal:controller.signal});
    const reader=events.body.getReader();
    await reader.read();
    const warm=await get();
    writeFileSync(f.entry,'two');
    const stale=await get();
    assert.equal(stale.runtimeId,warm.runtimeId);
    assert.equal(stale.stale,true);
    const deadline=Date.now()+5000;
    while(!release&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(release);
    release();
    const timeout=setTimeout(()=>controller.abort(),5000);
    try{
      let body='';
      while(!body.includes('event: model-catalog'))body+=new TextDecoder().decode((await reader.read()).value);
      const notice=JSON.parse(body.match(/event: model-catalog\ndata: ([^\n]+)/)[1]);
      assert.equal(notice.provider,'codex');
      assert.equal(notice.cwd,f.dir);
      const next=await get();
      assert.equal(next.models[0].id,'two');
      assert.equal(next.runtimeId,notice.runtimeId);
      assert.equal(next.stale,undefined);
    }finally{clearTimeout(timeout);}
  }finally{release?.();controller.abort();await hub.close();}
});

test('menu notices an installer taking precedence on an unchanged PATH',async t=>{
  const f=fixture(t),r=f.registry(),before=process.env.PATH;
  const name=process.platform==='win32'?'starport-fixture.exe':'starport-fixture';
  const early=join(f.dir,'early'),late=join(f.dir,'late');
  mkdirSync(early);mkdirSync(late);
  const {delimiter}=await import('node:path');
  process.env.PATH=[early,late].join(delimiter);
  t.after(()=>{process.env.PATH=before;});
  writeFileSync(join(late,name),'A');
  r.configure('codex',{command:name,prefixArgs:[]});
  r.modelCatalog.loader=async(_id,runtime)=>({source:'native',models:[{id:readFileSync(runtime.command,'utf8')}]});
  assert.equal((await r.modelsForMenu('codex',f.dir)).models[0].id,'A');
  writeFileSync(join(early,name),'B');
  const immediate=await r.modelsForMenu('codex',f.dir);
  assert.equal(immediate.stale,true);
  await [...r.menu.entries.values()][0].pending;
  assert.equal((await r.modelsForMenu('codex',f.dir)).models[0].id,'B');
});


test('a persistent EPERM has a stable stamp and unrelated revalidation never sends a catalog notification',async t=>{
  const f=fixture(t),r=f.registry(),denied=join(f.dir,'unreadable'),original=fs.statSync;
  const resolve=r.resolve.bind(r);
  r.resolve=(id,cwd,files)=>{files?.add(denied);return resolve(id,cwd,files);};
  let failures=0,probes=0;
  t.mock.method(fs,'statSync',function(path,...options) {
    if(path!==denied)return original.call(fs,path,...options);
    failures++;
    throw Object.assign(new Error('Access denied'),{code:'EPERM'});
  });
  const load=r.modelCatalog.loader;
  r.modelCatalog.loader=(...args)=>{probes++;return load(...args);};
  const notices=[];
  r.onCatalogChange=notice=>notices.push(notice);
  const read=()=>r.modelsForMenu('codex',f.dir);
  const initial=await read(),entry=[...r.menu.entries.values()][0];
  for(let round=0;round<3;round++){
    assert.equal((await read()).stale,undefined);
    entry.checkAt=0; // Exercise scheduled full verification while EPERM persists.
    assert.equal((await read()).refreshing,true);
    await entry.pending;
    assert.equal((await read()).runtimeId,initial.runtimeId);
    assert.equal((await read()).stale,undefined);
  }
  assert.deepEqual(notices,[]);
  assert.ok(failures>3);
  assert.equal(probes,1);
  writeFileSync(f.entry,'next');
  assert.equal((await read()).stale,true);
  await entry.pending;
  assert.equal((await read()).models[0].id,'next');
  assert.equal(notices.length,1);
});

test('an unavailable forced refresh revokes the durable catalog for both cold read contracts',async t=>{
  const f=fixture(t),r=f.registry(),key=r.menuKey('codex',f.dir);
  const first=await r.models('codex',f.dir);
  assert.equal(first.models[0].id,'one');
  await r.menu.writing;
  r.modelCatalog.loader=async()=>{throw new Error('temporary problem');};
  assert.equal((await r.models('codex',f.dir,true)).source,'unavailable');
  assert.equal(JSON.parse(readFileSync(r.menu.shard(key))).data,null);
  // Both instances are opened before any successful recovery.
  for(const method of ['models','modelsForMenu']){
    const cold=f.registry();
    let probes=0;
    cold.modelCatalog.loader=async()=>{probes++;return {source:'unavailable',models:[]};};
    const result=await cold[method]('codex',f.dir);
    assert.equal(result.source,'unavailable');
    assert.deepEqual(result.models,[]);
    assert.equal(probes,1);
  }
  const recovered=f.registry();
  recovered.modelCatalog.loader=async()=>({source:'native',models:[{id:'recovered'}]});
  assert.equal((await recovered.modelsForMenu('codex',f.dir)).models[0].id,'recovered');
});

test('independent writers retain both scopes after interleaved and concurrent writes',async t=>{
  const f=fixture(t),a=f.registry(),b=f.registry(),aDir=join(f.dir,'a'),bDir=join(f.dir,'b');
  let revision=1;
  a.modelCatalog.loader=async()=>({source:'native',models:[{id:'a'+revision}]});
  b.modelCatalog.loader=async()=>({source:'native',models:[{id:'b'+revision}]});
  await a.models('codex',aDir,true);await a.menu.writing;
  await b.models('codex',bDir,true);await b.menu.writing;
  async function verify(){
    const reader=f.registry();
    let probes=0;
    reader.modelCatalog.loader=async()=>{probes++;return {models:[],source:'unavailable'};};
    for(const [cwd,id] of [[aDir,'a'],[bDir,'b']]){
      const result=await reader.modelsForMenu('codex',cwd);
      assert.equal(result.models[0].id,id+revision);
      assert.equal(result.stale,undefined);
    }
    assert.equal(probes,0);
  }
  await verify();
  revision++;
  await Promise.all([a.models('codex',aDir,true),b.models('codex',bDir,true)]);
  await Promise.all([a.menu.writing,b.menu.writing]);
  await verify();
});

for (const newerSucceeds of [true, false]) {
  const scenario = newerSucceeds ? 'late failure after a published catalog' : 'late success after revocation';
  test('two registries sharing a shard ignore ' + scenario, {timeout:10000}, async t => {
    const f = fixture(t);
    const first = f.registry();
    await first.models('codex', f.dir);
    await first.menu.writing;
    const second = f.registry();
    const shard = first.menu.shard(first.menuKey('codex', f.dir));
    const initial = JSON.parse(readFileSync(shard));
    const blocked = Promise.withResolvers(), release = Promise.withResolvers();
    const unavailable = {source:'unavailable', models:[]};
    const native = id => ({source:'native', models:[{id}]});
    first.modelCatalog.loader = () => { blocked.resolve(); return release.promise; };
    second.modelCatalog.loader = async () => newerSucceeds ? native('new') : unavailable;

    const late = first.models('codex', f.dir, true);
    try {
      await blocked.promise;
      const inFlight = JSON.parse(readFileSync(shard));
      assert.ok(inFlight.epoch > initial.epoch);
      assert.deepEqual(inFlight.data, initial.data);
      const newer = await second.models('codex', f.dir, true);
      assert.equal(newer.source, newerSucceeds ? 'native' : 'unavailable');
      await second.menu.writing;
      const committed = readFileSync(shard, 'utf8');
      const newerShard = JSON.parse(committed);
      assert.ok(newerShard.epoch > inFlight.epoch);
      if (newerSucceeds) assert.deepEqual(newerShard.data.models, [{id:'new'}]);
      else assert.equal(newerShard.data, null);
      release.resolve(newerSucceeds ? unavailable : native('late-old'));
      const result = await late;
      assert.equal(result.source, newerSucceeds ? 'native' : 'unavailable');
      assert.deepEqual(result.models.map(row => row.id), newerSucceeds ? ['new'] : []);
      await first.menu.writing;
      assert.equal(readFileSync(shard, 'utf8'), committed);
    } finally {
      release.resolve(unavailable);
      await late;
    }

    for (const read of ['modelsForMenu', 'models']) {
      const cold = f.registry();
      let probes = 0;
      cold.modelCatalog.loader = async () => { probes++; return unavailable; };
      const result = await cold[read]('codex', f.dir);
      assert.deepEqual(result.models.map(row => row.id), newerSucceeds ? ['new'] : []);
      assert.equal(result.source, newerSucceeds ? 'native' : 'unavailable');
      assert.equal(probes, newerSucceeds ? 0 : 1);
    }
    // The losing registry is still alive. Its next strong read must bypass
    // the completed loader's local TTL before using that result again.
    let liveProbes = 0;
    first.modelCatalog.loader = async () => { liveProbes++; return newerSucceeds ? native('new') : unavailable; };
    const live = await first.models('codex', f.dir);
    assert.deepEqual(live.models.map(row => row.id), newerSucceeds ? ['new'] : []);
    assert.equal(liveProbes, 1);
  });
}

test('a live Runner cannot use a superseded probe or its known capabilities after revocation', {timeout:10000}, async t => {
  const f = fixture(t), a = f.registry(), b = f.registry();
  const unavailable = {source:'unavailable', models:[]};
  const lateModel = {id:'late-old', effort:{choices:[{value:'high', label:'High'}]}};
  const otherCwd = join(f.dir, 'other-workspace');
  a.modelCatalog.loader = async () => ({source:'native', models:[{...lateModel, id:'previous'}]});
  await a.models('codex', f.dir);
  await a.models('codex', otherCwd);
  const started = Promise.withResolvers(), release = Promise.withResolvers(), joined = Promise.withResolvers();
  let probes = 0, launches = 0;
  a.modelCatalog.loader = async () => {
    if (++probes > 1) return unavailable;
    started.resolve();
    return release.promise;
  };
  b.modelCatalog.loader = async () => unavailable;
  a.probe = async () => ({loggedIn:true});
  const runner = new Runner(f.store, a, () => {}, {codex:async () => { launches++; }});
  t.after(() => runner.close());
  const chat = f.store.newChat({provider:'codex', workspace:f.dir, options:{codex:{model:lateModel.id, effort:'high'}}});
  const fingerprint = a.identity('codex');
  const knownAtPublication = [];
  const finish = a.menu.finishProbe.bind(a.menu);
  a.menu.finishProbe = (...args) => {
    const known = a.modelCatalog.knownCatalog('codex', undefined, fingerprint, f.dir);
    knownAtPublication.push(!!known?.models.some(row => row.id === lateModel.id));
    return finish(...args);
  };
  const slow = a.models('codex', f.dir, true);
  try {
    await started.promise;
    assert.equal((await b.models('codex', f.dir, true)).source, 'unavailable');
    assert.equal(JSON.parse(readFileSync(b.menu.shard(b.menuKey('codex', f.dir)))).data, null);
    const models = a.models.bind(a);
    a.models = (...args) => { const result = models(...args); joined.resolve(); return result; };
    const request = async () => {
      try { const run = await runner.start(chat.id, 'check'); await run.done; return 'launched'; }
      catch (error) { return error.message; }
    };
    const first = request();
    await joined.promise;
    await new Promise(setImmediate);
    release.resolve({source:'native', models:[lateModel]});
    const response = await slow;
    const replies = [await first, await request()];
    assert.equal(launches, 0);
    for (const message of replies) assert.match(message, /暂未确认|未找到|不支持|目录|无法验证/);
    assert.equal(response.source, 'unavailable');
    assert.ok(knownAtPublication.length && knownAtPublication.every(seen => !seen));
    assert.deepEqual(a.knownModels('codex', undefined, f.dir)?.models ?? [], []);
    assert.equal(a.knownModels('codex', undefined, otherCwd)?.models[0].id, 'previous');
    assert.deepEqual(f.store.messages(chat.id), []);
  } finally { release.resolve(unavailable); await slow; }
});

test('the next locked write cleans only orphan temporary files of its own shard', async t => {
  const f = fixture(t), r = f.registry();
  await r.models('codex', f.dir);
  const suffix = '.a0670a7b-fe6c-4b23-b737-9549ffbc5471.tmp';
  const orphan = r.menu.shard(r.menuKey('codex', f.dir)) + suffix;
  const other = r.menu.shard(r.menuKey('codex', join(f.dir, 'other'))) + suffix;
  writeFileSync(orphan, 'partial');
  writeFileSync(other, 'other writer');
  await r.models('codex', f.dir, true);
  assert.equal(fs.existsSync(orphan), false);
  assert.equal(readFileSync(other, 'utf8'), 'other writer');
});

test('an ordinary unavailable probe preserves previously verified capabilities after a pending lookup', {timeout:8000}, async t => {
  const f = fixture(t), r = f.registry();
  const model = {id:'verified', effort:{choices:[{value:'high', label:'High'}]}};
  r.modelCatalog.loader = async () => ({source:'native', models:[model]});
  const saved = await r.models('codex', f.dir);
  const key = JSON.stringify(['codex', saved.runtimeId, f.dir]);
  r.modelCatalog.cache.get(key).expires = 0;
  const probing = Promise.withResolvers(), release = Promise.withResolvers();
  r.modelCatalog.loader = () => { probing.resolve(); return release.promise; };
  const ordinary = r.models('codex', f.dir);
  try {
    await probing.promise;
    assert.equal(r.knownModels('codex', undefined, f.dir), null);
  } finally { release.resolve({source:'unavailable', models:[]}); }
  assert.equal((await ordinary).source, 'unavailable');
  assert.deepEqual(r.knownModels('codex', undefined, f.dir)?.models.map(row => row.id), ['verified']);
});

test('a pending replacement epoch cannot validate either the old snapshot or the superseded result', {timeout:10000}, async t => {
  const f = fixture(t), a = f.registry(), b = f.registry();
  await a.models('codex', f.dir);
  const firstStarted = Promise.withResolvers(), secondStarted = Promise.withResolvers();
  const firstResult = Promise.withResolvers(), secondResult = Promise.withResolvers();
  const unavailable = {source:'unavailable', models:[]};
  a.modelCatalog.loader = () => { firstStarted.resolve(); return firstResult.promise; };
  b.modelCatalog.loader = () => { secondStarted.resolve(); return secondResult.promise; };
  const first = a.models('codex', f.dir, true);
  await firstStarted.promise;
  const second = b.models('codex', f.dir, true);
  try {
    await secondStarted.promise;
    a.modelCatalog.loader = async () => unavailable;
    firstResult.resolve({source:'native', models:[{id:'late-old'}]});
    const result = await first;
    assert.equal(result.source, 'unavailable');
    assert.deepEqual(result.models, []);
  } finally {
    firstResult.resolve(unavailable);
    secondResult.resolve(unavailable);
    await Promise.all([first, second]);
  }
});

test('v1 migration sanitizes valid entries and cannot revive a revoked shard',async t=>{
  const f=fixture(t),old=f.registry(),key=old.menuKey('codex',f.dir);
  const data=await old.models('codex',f.dir);
  await old.menu.writing;
  fs.unlinkSync(old.menu.shard(key));
  const v1=JSON.stringify({version:1,entries:{[key]:{scope:old.menuScope('codex'),data:{...data,env:'SECRET'}}}});
  writeFileSync(f.file,v1);
  const migrated=f.registry();
  assert.equal((await migrated.modelsForMenu('codex',f.dir)).models[0].id,'one');
  assert.equal(JSON.parse(readFileSync(f.file)).version,2);
  assert.ok(!readFileSync(old.menu.shard(key),'utf8').includes('SECRET'));
  migrated.modelCatalog.loader=async()=>({source:'unavailable',models:[]});
  await migrated.models('codex',f.dir,true);
  // A process that had already opened the old index must respect the tombstone.
  writeFileSync(f.file,v1);
  const second=f.registry();
  assert.equal(second.menu.disk.has(key),false);
});

test('a forced failure and its ordinary reader both await the same durable revocation',{timeout:8000},async t=>{
  const f=fixture(t),r=f.registry();
  await r.models('codex',f.dir);
  await r.menu.writing;
  const started=Promise.withResolvers(),failure=Promise.withResolvers();
  const discarding=Promise.withResolvers(),allowDiscard=Promise.withResolvers();
  let probes=0,revocations=0;
  r.modelCatalog.loader=async()=>{probes++;started.resolve();return failure.promise;};
  const finish=r.menu.finishProbe.bind(r.menu);
  r.menu.finishProbe=async (key,ticket,data)=>{
    if(data.source==='unavailable'){revocations++;discarding.resolve();await allowDiscard.promise;}
    return finish(key,ticket,data);
  };
  const completed=[];
  const forced=r.models('codex',f.dir,true).then(result=>{completed.push('force');return result;});
  await started.promise;
  const ordinary=r.models('codex',f.dir).then(result=>{completed.push('read');return result;});
  await new Promise(setImmediate);
  failure.resolve({source:'unavailable',models:[]});
  await discarding.promise;
  await new Promise(setImmediate);
  assert.deepEqual(completed,[]);
  allowDiscard.resolve();
  const results=await Promise.all([forced,ordinary]);
  assert.equal(probes,1);
  assert.equal(revocations,1);
  assert.ok(results.every(result=>result.source==='unavailable'));
  for(const method of ['models','modelsForMenu']){
    const cold=f.registry();
    let attempts=0;
    cold.modelCatalog.loader=async()=>{attempts++;return {source:'unavailable',models:[]};};
    const result=await cold[method]('codex',f.dir);
    assert.equal(result.source,'unavailable');
    assert.deepEqual(result.models,[]);
    assert.equal(attempts,1);
  }
});

for(const replacement of ['configuration generation','runtime fingerprint']){
  test('a late forced failure cannot revoke a successful new '+replacement,{timeout:8000},async t=>{
    const f=fixture(t),r=f.registry();
    await r.models('codex',f.dir);
    await r.menu.writing;
    const started=Promise.withResolvers(),oldResult=Promise.withResolvers();
    let probes=0;
    r.modelCatalog.loader=async()=>{
      if(++probes===1){started.resolve();return oldResult.promise;}
      return {source:'native',models:[{id:'current'}]};
    };
    const old=r.models('codex',f.dir,true);
    await started.promise;
    const observer=r.models('codex',f.dir);
    await new Promise(setImmediate);
    if(replacement==='configuration generation'){
      // Same settings hash and executable, but the newly configured registry owns the key.
      r.configure('codex',{command:process.execPath,prefixArgs:[f.entry]});
    }else writeFileSync(f.entry,'upgraded');
    const current=await r.models('codex',f.dir,true);
    assert.equal(current.models[0].id,'current');
    await r.menu.writing;
    const shard=r.menu.shard(r.menuKey('codex',f.dir)),published=readFileSync(shard,'utf8');
    oldResult.resolve({source:'unavailable',models:[]});
    await Promise.all([old,observer]);
    await r.menu.writing;
    assert.equal(readFileSync(shard,'utf8'),published);
    const cold=f.registry();
    const restored=await cold.modelsForMenu('codex',f.dir);
    assert.equal(restored.runtimeId,current.runtimeId);
    assert.equal(restored.stale,undefined);
    assert.equal(restored.models[0].id,'current');
  });
}

for(const replacement of ['configuration generation','runtime fingerprint']){
  test('a failed new '+replacement+' does not protect the stale disk snapshot',{timeout:8000},async t=>{
    const f=fixture(t),r=f.registry(),key=r.menuKey('codex',f.dir);
    await r.models('codex',f.dir);
    await r.menu.writing;
    const started=Promise.withResolvers(),late=Promise.withResolvers();
    let probes=0;
    r.modelCatalog.loader=async()=>{
      if(++probes===1){started.resolve();return late.promise;}
      return {source:'unavailable',models:[]};
    };
    const forced=r.models('codex',f.dir,true);
    await started.promise;
    if(replacement==='configuration generation') r.configure('codex',{command:process.execPath,prefixArgs:[f.entry]});
    else writeFileSync(f.entry,'upgraded');
    const newer=await r.models('codex',f.dir);
    late.resolve({source:'unavailable',models:[]});
    const older=await forced;
    assert.equal(newer.source,'unavailable');
    assert.equal(older.source,'unavailable');
    assert.equal(probes,2);
    assert.equal(JSON.parse(readFileSync(r.menu.shard(key))).data,null);
    for(const method of ['models','modelsForMenu']){
      const cold=f.registry();
      let calls=0;
      cold.modelCatalog.loader=async()=>{calls++;return {source:'unavailable',models:[]};};
      assert.equal((await cold[method]('codex',f.dir)).source,'unavailable');
      assert.equal(calls,1);
    }
  });
}

test('a newly verified identical catalog survives an unrelated late failure',{timeout:8000},async t=>{
  const f=fixture(t),r=f.registry(),key=r.menuKey('codex',f.dir);
  await r.models('codex',f.dir);await r.menu.writing;
  const previous=JSON.parse(readFileSync(r.menu.shard(key)));
  const started=Promise.withResolvers(),late=Promise.withResolvers();
  let probes=0;
  r.modelCatalog.loader=()=>{
    if(++probes===1){started.resolve();return late.promise;}
    return {source:'native',models:[{id:'one'}]};
  };
  const forced=r.models('codex',f.dir,true);
  await started.promise;
  r.configure('codex',{command:process.execPath,prefixArgs:[f.entry]});
  assert.equal((await r.models('codex',f.dir)).models[0].id,'one');
  const published=readFileSync(r.menu.shard(key),'utf8');
  assert.deepEqual(JSON.parse(published).data,previous.data);
  assert.ok(JSON.parse(published).epoch>previous.epoch);
  late.resolve({source:'unavailable',models:[]});
  await forced;
  assert.equal(probes,2);
  assert.equal(readFileSync(r.menu.shard(key),'utf8'),published);
  const cold=f.registry();
  assert.equal((await cold.modelsForMenu('codex',f.dir)).models[0].id,'one');
});
